/**
 * Detachable Windows — main process manager.
 *
 * Holds the registry of every BrowserWindow the app has open (main + detached
 * pop-outs), provides a broadcast() helper so IPC pushes go to every window
 * with a single call, and persists the set of open pop-outs across restarts.
 *
 * The renderer addresses detached windows by `id` (typically
 * `${componentId}` for singletons or `${componentId}:${instance}` for
 * multi-instance components like field graphs).
 */

import { app, BrowserWindow, ipcMain, screen } from 'electron';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import Store from 'electron-store';
import type {
  DetachedWindowBounds,
  DetachedWindowInfo,
  OpenDetachedRequest,
  WorkspaceStoreSchema,
} from '../shared/window-types.js';
import { IPC_CHANNELS, type RemoteDeckLayout } from '../shared/ipc-channels.js';
import { remoteDeckServer, getPhoneLayout, setPhoneLayout } from './remote-deck/remote-deck-server.js';
import type { ArDisplayInfo, OpenArDisplayRequest, OpenArDisplayResult } from '../shared/xreal-types.js';
import {
  arDisplayGeometryKey,
  isLikelyArDisplayLabel,
  pickExternalArDisplay,
  shouldRepositionArForMetricsChange,
} from '../shared/ar-display-select.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const workspaceStore = new Store<WorkspaceStoreSchema>({
  name: 'workspace',
  defaults: { detachedWindows: [] },
});

interface RegisteredWindow {
  id: string;
  componentId: string;
  instance?: string;
  title: string;
  props?: Record<string, unknown>;
  win: BrowserWindow;
}

let mainWindow: BrowserWindow | null = null;
const detached = new Map<string, RegisteredWindow>();
let appFocusTracked = false;
let appFocusedState = false;
let appBlurDebounce: ReturnType<typeof setTimeout> | null = null;
let focusTransitionGraceUntil = 0;

function isAnyAppWindowFocused(): boolean {
  if (BrowserWindow.getFocusedWindow() !== null) return true;
  return getAllWindows().some((w) => !w.isDestroyed() && w.isFocused());
}

function notifyAppFocus(focused: boolean, force = false): void {
  if (!force && focused === appFocusedState) return;
  appFocusedState = focused;
  broadcast(IPC_CHANNELS.APP_FOCUS_CHANGED, { focused });
}

function extendFocusGrace(ms = 2500): void {
  focusTransitionGraceUntil = Math.max(focusTransitionGraceUntil, Date.now() + ms);
  if (appBlurDebounce) {
    clearTimeout(appBlurDebounce);
    appBlurDebounce = null;
  }
  notifyAppFocus(true, true);
}

function scheduleBlurCheck(): void {
  if (appBlurDebounce) clearTimeout(appBlurDebounce);
  const remainingGrace = Math.max(0, focusTransitionGraceUntil - Date.now());
  const delay = Math.max(400, remainingGrace + 100);
  appBlurDebounce = setTimeout(() => {
    appBlurDebounce = null;
    if (Date.now() < focusTransitionGraceUntil) {
      scheduleBlurCheck();
      return;
    }
    notifyAppFocus(isAnyAppWindowFocused());
  }, delay);
}

function setupAppFocusTracking(): void {
  if (appFocusTracked) return;
  appFocusTracked = true;
  appFocusedState = isAnyAppWindowFocused();

  app.on('browser-window-focus', () => {
    if (appBlurDebounce) {
      clearTimeout(appBlurDebounce);
      appBlurDebounce = null;
    }
    // Always broadcast true on focus so a renderer that booted behind the splash
    // window never stays stuck with stale appFocused = false.
    notifyAppFocus(true, true);
  });

  app.on('browser-window-blur', () => {
    // Switching between ArduDeck windows or entering fullscreen on an external
    // AR display (XREAL) briefly reports no focused window. Wait out both normal
    // switch jitter and any active AR/detached transition grace window.
    scheduleBlurCheck();
  });
}

/**
 * Secondary windows are BrowserWindows we don't manage directly — typically
 * dockview popouts created via the renderer's `window.open()` call. We still
 * want broadcast IPC (telemetry, status, packets) to reach them, so we
 * register them here. We do NOT serialize/restore these — dockview's own
 * popoutGroups serialization handles that.
 */
const secondaryWindows = new Set<BrowserWindow>();

/** Stored "always on top" preferences keyed by detached-window id. */
const alwaysOnTopStore = new Store<{ ids: string[] }>({
  name: 'window-always-on-top',
  defaults: { ids: [] },
});
function loadPinnedIds(): Set<string> {
  return new Set(alwaysOnTopStore.get('ids', []));
}
function savePinnedIds(set: Set<string>): void {
  alwaysOnTopStore.set('ids', [...set]);
}
let pinnedIds = loadPinnedIds();

/**
 * Initialize the window manager with the main window. Must be called from
 * main/index.ts before opening any detached windows.
 */
export function initWindowManager(main: BrowserWindow): void {
  mainWindow = main;
  setupAppFocusTracking();
  main.webContents.on('did-finish-load', () => {
    if (isWindowSendable(main)) {
      main.webContents.send(IPC_CHANNELS.APP_FOCUS_CHANGED, { focused: isAnyAppWindowFocused() });
    }
  });
  main.on('closed', () => {
    if (appBlurDebounce) {
      clearTimeout(appBlurDebounce);
      appBlurDebounce = null;
    }
    // Tear down every detached window when the main window closes — they
    // don't make sense on their own (no IPC source).
    for (const reg of detached.values()) {
      if (!reg.win.isDestroyed()) reg.win.close();
    }
    detached.clear();
    mainWindow = null;
  });
}

export function getMainFullScreen(): boolean {
  return workspaceStore.get('mainFullScreen', false) === true;
}

export function setMainFullScreen(on: boolean): void {
  workspaceStore.set('mainFullScreen', on);
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

/** True only when a BrowserWindow's renderer mainFrame is alive and ready to receive IPC. */
function isWindowSendable(win: BrowserWindow | null | undefined): win is BrowserWindow {
  if (!win || win.isDestroyed()) return false;
  const wc = win.webContents;
  if (!wc || wc.isDestroyed() || wc.isCrashed() || wc.isLoadingMainFrame()) return false;
  return true;
}

/**
 * Get all live windows (main + detached + dockview popouts). Used by
 * safeSend/broadcast to push IPC events to every window at once.
 */
export function getAllWindows(): BrowserWindow[] {
  const out: BrowserWindow[] = [];
  if (isWindowSendable(mainWindow)) out.push(mainWindow);
  for (const reg of detached.values()) {
    if (isWindowSendable(reg.win)) out.push(reg.win);
  }
  for (const win of secondaryWindows) {
    if (isWindowSendable(win)) out.push(win);
  }
  return out;
}

/**
 * Register a BrowserWindow that we didn't spawn ourselves (e.g. dockview
 * popouts created by the renderer via `window.open`). The window joins the
 * broadcast set so existing telemetry/status/packet IPCs reach it without
 * any per-window subscription rewiring.
 */
export function registerSecondaryWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  secondaryWindows.add(win);
  win.once('closed', () => {
    secondaryWindows.delete(win);
  });
}

/**
 * Broadcast an IPC event to every live window. Use this for telemetry / status
 * pushes that all windows (including pop-outs) need to receive.
 */
type RemoteSink = (channel: string, args: unknown[]) => void;
const remoteSinks = new Set<RemoteSink>();

/** Remote Deck: every window push also reaches devices on the network. */
export function addRemoteSink(sink: RemoteSink): () => void {
  remoteSinks.add(sink);
  return () => remoteSinks.delete(sink);
}

export function emitToRemote(channel: string, args: unknown[]): void {
  for (const sink of remoteSinks) {
    try {
      sink(channel, args);
    } catch {
      // a remote client failing must never break a window push
    }
  }
}

export function getLastMissionMirror(): unknown {
  return lastMissionMirror;
}

export function getLastViewSettingsMirror(): unknown {
  return lastViewSettingsMirror;
}

export function broadcast(channel: string, ...args: unknown[]): void {
  emitToRemote(channel, args);
  for (const win of getAllWindows()) {
    try {
      win.webContents.send(channel, ...args);
    } catch {
      // window may have been destroyed between getAllWindows() and now
    }
  }
}

function buildWindowId(componentId: string, instance?: string): string {
  return instance ? `${componentId}:${instance}` : componentId;
}

function pickDefaultBounds(initial?: DetachedWindowBounds): DetachedWindowBounds {
  if (initial && initial.width > 0 && initial.height > 0) return initial;
  const display = screen.getPrimaryDisplay();
  const w = Math.min(900, display.workArea.width - 100);
  const h = Math.min(640, display.workArea.height - 100);
  return { width: w, height: h };
}

/**
 * Open a detached BrowserWindow that hosts the given renderer component.
 * Returns the assigned window id (componentId or componentId:instance).
 *
 * If a window with the same id already exists it is focused instead of
 * spawning a duplicate — this keeps the UX predictable when the user double-
 * clicks a pop-out button.
 */
/** Load the shared renderer entry with a query (`detached=1&componentId=…`), dev server or packaged file. */
export function loadRendererRoute(win: BrowserWindow, params: URLSearchParams): void {
  const query = `?${params.toString()}`;
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    void win.loadURL(`${devUrl}/${query}`);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { search: query });
  }
}

/** Absolute path of the preload bundle every app window uses. */
export function preloadPath(): string {
  return join(__dirname, '../preload/index.mjs');
}

export function openDetachedWindow(req: OpenDetachedRequest): string {
  extendFocusGrace(2000);
  const id = buildWindowId(req.componentId, req.instance);
  const existing = detached.get(id);
  if (existing && !existing.win.isDestroyed()) {
    existing.win.focus();
    return id;
  }

  const bounds = pickDefaultBounds(req.initialBounds);

  // Preload bundle is one level up from out/main/, same as the main window.
  const preloadPath = join(__dirname, '../preload/index.mjs');

  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x !== undefined ? { x: bounds.x } : {}),
    ...(bounds.y !== undefined ? { y: bounds.y } : {}),
    minWidth: 320,
    minHeight: 240,
    show: false,
    autoHideMenuBar: true,
    title: req.title,
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: preloadPath,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Encode the component id + instance + props in the query string so the
  // shared renderer entry knows what to render. Props are JSON-encoded; keep
  // them small (pop-out targets like field paths or panel ids, not bulk data).
  const params = new URLSearchParams();
  params.set('detached', '1');
  params.set('componentId', req.componentId);
  if (req.instance) params.set('instance', req.instance);
  params.set('title', req.title);
  if (req.props) params.set('props', JSON.stringify(req.props));

  loadRendererRoute(win, params);

  win.on('ready-to-show', () => win.show());

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[WindowManager] Detached window "${id}" renderer exited: reason=${details.reason} exitCode=${details.exitCode}`);
    const isCurrent = detached.get(id)?.win === win;
    if (isCurrent) detached.delete(id);
    if (!win.isDestroyed()) win.destroy();
    if (isCurrent && isWindowSendable(mainWindow)) {
      mainWindow.webContents.send(IPC_CHANNELS.WINDOW_DETACHED_CLOSED, id);
    }
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDesc) => {
    console.error(`[WindowManager] Detached window "${id}" failed to load (${errorCode}): ${errorDesc}`);
  });

  const reg: RegisteredWindow = {
    id,
    componentId: req.componentId,
    ...(req.instance !== undefined ? { instance: req.instance } : {}),
    title: req.title,
    ...(req.props !== undefined ? { props: req.props } : {}),
    win,
  };
  detached.set(id, reg);

  const persist = () => {
    if (win.isDestroyed()) return;
    const b = win.getBounds();
    const list = workspaceStore.get('detachedWindows', []);
    const next = list.filter((w) => w.id !== id);
    const entry: DetachedWindowInfo = {
      id,
      componentId: req.componentId,
      ...(req.instance !== undefined ? { instance: req.instance } : {}),
      title: req.title,
      bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
      ...(req.props !== undefined ? { props: req.props } : {}),
    };
    next.push(entry);
    workspaceStore.set('detachedWindows', next);
  };
  win.on('move', persist);
  win.on('resize', persist);
  // Persist initial bounds too so close-before-move still restores correctly.
  win.once('ready-to-show', persist);

  win.on('closed', () => {
    // Only evict if this window is still the active entry for `id` (prevents a
    // closing normal window from deleting a freshly spawned AR fullscreen window).
    if (detached.get(id)?.win === win) {
      detached.delete(id);
      const list = workspaceStore.get('detachedWindows', []);
      workspaceStore.set('detachedWindows', list.filter((w) => w.id !== id));
      if (isWindowSendable(mainWindow)) {
        mainWindow.webContents.send(IPC_CHANNELS.WINDOW_DETACHED_CLOSED, id);
      }
    }
  });

  if (isWindowSendable(mainWindow)) {
    const info: DetachedWindowInfo = {
      id,
      componentId: req.componentId,
      ...(req.instance !== undefined ? { instance: req.instance } : {}),
      title: req.title,
      bounds,
      ...(req.props !== undefined ? { props: req.props } : {}),
    };
    mainWindow.webContents.send(IPC_CHANNELS.WINDOW_DETACHED_OPENED, info);
  }

  return id;
}

export function listDisplays(): ArDisplayInfo[] {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, idx) => {
    const scale = d.scaleFactor || 1;
    const physW = Math.round(d.bounds.width * scale);
    const physH = Math.round(d.bounds.height * scale);
    const aspect = physW / Math.max(1, physH);
    const label = d.label || `Display ${idx + 1}`;
    // XREAL Full-SBS is 3840x1080 (32:9, aspect ~3.56). Checking physical pixels
    // handles macOS HiDPI scaling (e.g. 1920x540 @ 2x) while aspect >= 3.2 avoids
    // misclassifying standard 16:9 4K monitors (3840x2160).
    const isLikelyArSbs = physW >= 3840 && physH >= 1080 && aspect >= 3.2;
    const isLikelyArBrand = isLikelyArDisplayLabel(label);
    return {
      id: d.id,
      label,
      bounds: { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
      scaleFactor: scale,
      isPrimary: d.id === primaryId,
      isLikelyArSbs,
      isLikelyArBrand,
    };
  });
}

interface ArPlacementState {
  token: number;
  timers: Array<ReturnType<typeof setTimeout>>;
}

const arPlacementStates = new WeakMap<BrowserWindow, ArPlacementState>();

function clearArPlacementTimers(win: BrowserWindow): ArPlacementState {
  const prev = arPlacementStates.get(win);
  if (prev) {
    for (const t of prev.timers) clearTimeout(t);
    prev.timers = [];
    prev.token += 1;
    return prev;
  }
  const next: ArPlacementState = { token: 1, timers: [] };
  arPlacementStates.set(win, next);
  return next;
}

/**
 * Reliably move an AR BrowserWindow onto `target` and make it fullscreen across
 * macOS, Windows (including mixed-DPI setups like ROG Ally 150% + XREAL 100%),
 * and Linux (KWin/X11).
 *
 * If the OS still snaps native/simple fullscreen back onto the primary display,
 * automatically falls back to a frameless always-on-top window sized to exact
 * `target.bounds` so it is guaranteed to stay on the external AR display.
 */
function placeArWindowOnDisplay(win: BrowserWindow, target: ArDisplayInfo): void {
  if (win.isDestroyed()) return;
  const state = clearArPlacementTimers(win);
  const myToken = state.token;
  const b = target.bounds;

  // Leave fullscreen first if moving from another display or resizing bounds,
  // otherwise OS ignores setBounds.
  if (process.platform === 'darwin') {
    if (win.isSimpleFullScreen()) win.setSimpleFullScreen(false);
    if (win.isFullScreen()) win.setFullScreen(false);
  } else if (win.isFullScreen()) {
    win.setFullScreen(false);
  }

  // Place a small rectangle squarely inside target's bounds only when crossing
  // monitors (mixed-DPI Windows / X11); when already on the target display,
  // go directly to `b` to avoid an unnecessary 640x360 shrink-flash.
  const initW = Math.min(640, Math.max(320, b.width));
  const initH = Math.min(360, Math.max(240, b.height));
  const initRect = {
    x: b.x + Math.floor((b.width - initW) / 2),
    y: b.y + Math.floor((b.height - initH) / 2),
    width: initW,
    height: initH,
  };

  const alreadyOnTarget = screen.getDisplayMatching(win.getBounds()).id === target.id;
  if (!alreadyOnTarget) {
    win.setBounds(initRect);
  } else {
    win.setBounds(b);
  }
  if (!win.isVisible()) win.show();
  // Re-apply after show() (X11/KWin and macOS Spaces ignore pre-show moves) and
  // twice for Windows WM_DPICHANGED cross-DPI monitor transitions.
  if (!alreadyOnTarget) {
    win.setBounds(initRect);
  }
  win.setBounds(b);
  if (process.platform === 'win32') {
    win.setBounds(b);
  }

  const t1 = setTimeout(() => {
    if (win.isDestroyed() || arPlacementStates.get(win)?.token !== myToken) return;
    const curDisp = screen.getDisplayMatching(win.getBounds());
    if (curDisp.id !== target.id) {
      win.setBounds(initRect);
      win.setBounds(b);
      win.setBounds(b);
    }

    if (process.platform === 'darwin') {
      if (!win.isSimpleFullScreen()) win.setSimpleFullScreen(true);
    } else if (!win.isFullScreen()) {
      win.setFullScreen(true);
    }

    // Verify after OS fullscreen animation/WM move: if the OS snapped fullscreen
    // back onto the wrong monitor (e.g. primary display), recover with exact
    // borderless target.bounds so the AR glasses always receive the view.
    const t2 = setTimeout(() => {
      if (win.isDestroyed() || arPlacementStates.get(win)?.token !== myToken) return;
      const afterDisp = screen.getDisplayMatching(win.getBounds());
      if (!target.isPrimary && afterDisp.id !== target.id) {
        console.warn(
          `[AR Display] Fullscreen snapped to display ${afterDisp.id} instead of target ${target.id} (${target.label}); using borderless exact bounds`,
        );
        if (process.platform === 'darwin') {
          if (win.isSimpleFullScreen()) win.setSimpleFullScreen(false);
          if (win.isFullScreen()) win.setFullScreen(false);
        } else if (win.isFullScreen()) {
          win.setFullScreen(false);
        }
        win.setBounds(initRect);
        win.setBounds(b);
        win.setBounds(b);
        win.setAlwaysOnTop(true, 'screen-saver');
      }
    }, 200);
    state.timers.push(t2);
  }, 120);
  state.timers.push(t1);
}

/**
 * Open (or relaunch) the 3D Sim World window fullscreen on an external AR
 * display (e.g. XREAL Air 2 Pro in 3840x1080 Full-SBS or 1920x1080 2D mode).
 *
 * Not persisted into workspaceStore.detachedWindows so unplugging the glasses
 * never leaves an orphaned fullscreen window on next app launch.
 */
export function openArDisplayWindow(req: OpenArDisplayRequest = {}): OpenArDisplayResult {
  const displays = listDisplays();
  const target = pickExternalArDisplay(displays, { displayId: req.displayId });
  if (!target) {
    console.warn(`[AR Display] Projection refused: no external AR display detected (total displays=${displays.length})`);
    return {
      windowId: '',
      display: displays[0]!,
      error: '未偵測到外接 AR 眼鏡螢幕（請確認已連接且系統設為延伸顯示器）', // i18n-exempt
    };
  }
  extendFocusGrace(3500);
  console.log(
    `[AR Display] Opening on display id=${target.id} label="${target.label}" primary=${target.isPrimary} bounds=${JSON.stringify(target.bounds)} (total displays=${displays.length}, req.displayId=${req.displayId ?? 'auto'})`,
  );

  // Close any existing detached sim-world so we don't run two heavy WebGL scenes.
  // Delete from map BEFORE closing so its async 'closed' event cannot delete the new window.
  const id = buildWindowId('sim-world');
  const existing = detached.get(id);
  if (existing) {
    detached.delete(id);
    if (!existing.win.isDestroyed()) {
      existing.win.close();
    }
  }

  const preload = preloadPath();
  const win = new BrowserWindow({
    x: target.bounds.x,
    y: target.bounds.y,
    width: target.bounds.width,
    height: target.bounds.height,
    minWidth: 320,
    minHeight: 240,
    show: false,
    frame: false,
    autoHideMenuBar: true,
    title: req.title ?? 'ArduDeck 3D AR FPV',
    backgroundColor: '#000000',
    webPreferences: {
      preload,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const props: Record<string, unknown> = {
    arFullscreen: true,
    initialCameraMode: req.cameraMode ?? 'fpv',
    initialStereoMode: req.stereoMode ?? (target.isLikelyArSbs ? 'sbs-full' : 'sbs-half'),
    ...(req.headSource && req.headSource !== 'off' ? { initialHeadSource: req.headSource } : {}),
  };

  const params = new URLSearchParams();
  params.set('detached', '1');
  params.set('componentId', 'sim-world');
  params.set('title', req.title ?? 'ArduDeck 3D AR FPV');
  params.set('props', JSON.stringify(props));

  loadRendererRoute(win, params);

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    extendFocusGrace(3500);
    placeArWindowOnDisplay(win, target);
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[WindowManager] AR window "${id}" renderer exited: reason=${details.reason} exitCode=${details.exitCode}`);
    const isCurrent = detached.get(id)?.win === win;
    if (isCurrent) detached.delete(id);
    if (!win.isDestroyed()) win.destroy();
    if (isCurrent && isWindowSendable(mainWindow)) {
      mainWindow.webContents.send(IPC_CHANNELS.WINDOW_DETACHED_CLOSED, id);
    }
  });

  const reg: RegisteredWindow = {
    id,
    componentId: 'sim-world',
    title: req.title ?? 'ArduDeck 3D AR FPV',
    props,
    win,
  };
  detached.set(id, reg);

  let trackedDisplayId = target.id;
  let trackedDisplayLabel = target.label;
  let lastAppliedGeoKey = arDisplayGeometryKey(target);
  let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  const syncArBounds = () => {
    if (win.isDestroyed()) return;
    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = null;
    }
    syncDebounceTimer = setTimeout(() => {
      syncDebounceTimer = null;
      if (win.isDestroyed()) return;
      const all = listDisplays();
      const matched = pickExternalArDisplay(all, {
        displayId: trackedDisplayId,
        displayLabel: trackedDisplayLabel,
      });
      if (!matched) return;
      const nextGeoKey = arDisplayGeometryKey(matched);
      const curDisp = screen.getDisplayMatching(win.getBounds());
      const alreadyFullscreen =
        process.platform === 'darwin'
          ? win.isSimpleFullScreen() || win.isFullScreen()
          : win.isFullScreen();
      // Skip redundant re-placement when geometry hasn't changed and the window
      // is already fullscreen on the target display (prevents macOS menu-bar
      // workArea oscillation).
      if (nextGeoKey === lastAppliedGeoKey && curDisp.id === matched.id && alreadyFullscreen) {
        return;
      }
      extendFocusGrace(3000);
      trackedDisplayId = matched.id;
      trackedDisplayLabel = matched.label;
      lastAppliedGeoKey = nextGeoKey;
      placeArWindowOnDisplay(win, matched);
    }, 180);
  };

  const onDisplayMetricsChanged = (
    _event: Electron.Event,
    display: Electron.Display,
    changedMetrics: string[],
  ) => {
    if (win.isDestroyed()) return;
    const all = listDisplays();
    const targetStillExists = all.some((d) => d.id === trackedDisplayId);
    if (
      shouldRepositionArForMetricsChange({
        changedMetrics,
        displayId: display.id,
        displayLabel: display.label,
        trackedDisplayId,
        targetStillExists,
      })
    ) {
      syncArBounds();
    }
  };
  screen.on('display-metrics-changed', onDisplayMetricsChanged);
  screen.on('display-added', syncArBounds);

  win.on('closed', () => {
    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = null;
    }
    clearArPlacementTimers(win);
    screen.removeListener('display-metrics-changed', onDisplayMetricsChanged);
    screen.removeListener('display-added', syncArBounds);
    if (detached.get(id)?.win === win) {
      detached.delete(id);
      if (isWindowSendable(mainWindow)) {
        mainWindow.webContents.send(IPC_CHANNELS.WINDOW_DETACHED_CLOSED, id);
      }
    }
  });

  if (isWindowSendable(mainWindow)) {
    mainWindow.webContents.send(IPC_CHANNELS.WINDOW_DETACHED_OPENED, {
      id,
      componentId: 'sim-world',
      title: reg.title,
      bounds: target.bounds,
      props,
    } satisfies DetachedWindowInfo);
  }

  return { windowId: id, display: target };
}

export function closeDetachedWindow(id: string): void {
  const reg = detached.get(id);
  if (reg && !reg.win.isDestroyed()) {
    if (process.platform === 'darwin' && reg.win.isSimpleFullScreen()) {
      reg.win.setSimpleFullScreen(false);
    }
    reg.win.close();
  }
}

export function listDetachedWindows(): DetachedWindowInfo[] {
  return [...detached.values()].map((reg) => {
    const b = reg.win.isDestroyed() ? { x: 0, y: 0, width: 0, height: 0 } : reg.win.getBounds();
    const info: DetachedWindowInfo = {
      id: reg.id,
      componentId: reg.componentId,
      ...(reg.instance !== undefined ? { instance: reg.instance } : {}),
      title: reg.title,
      bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
      ...(reg.props !== undefined ? { props: reg.props } : {}),
    };
    return info;
  });
}

/**
 * Restore previously-open detached windows. Called after the main window is
 * created so the broadcasts have somewhere to land.
 */
export function restoreDetachedWindows(): void {
  const saved = workspaceStore.get('detachedWindows', []);
  for (const w of saved) {
    openDetachedWindow({
      componentId: w.componentId,
      ...(w.instance !== undefined ? { instance: w.instance } : {}),
      title: w.title,
      initialBounds: w.bounds,
      ...(w.props !== undefined ? { props: w.props } : {}),
    });
  }
}

/** Look up a window's stable id by inspecting the detached registry. */
function findWindowIdFor(win: BrowserWindow): string | undefined {
  for (const [id, reg] of detached) {
    if (reg.win === win) return id;
  }
  return undefined;
}

/**
 * Inspector state sync — renderer toggles pause/clear in one window and main
 * re-broadcasts to every window so the local Zustand stores stay aligned.
 * Sender receives its own echo (idempotent) so we don't have to special-case
 * the caller.
 */
export interface InspectorBroadcast {
  type: 'paused' | 'reset';
  paused?: boolean;
}

/**
 * Last mission snapshot published by the primary window. Cached so a detached
 * window opening AFTER the mission was authored can pull it on mount (the push
 * only reaches windows that already exist).
 */
let lastMissionMirror: unknown = null;
let lastViewSettingsMirror: unknown = null;
let lastMapOverlaysMirror: unknown = null;

export function getLastMapOverlaysMirror(): unknown {
  return lastMapOverlaysMirror;
}

/** Wire renderer→main IPC for the window manager. Idempotent. */
export function setupWindowManagerIpc(): void {
  ipcMain.handle(IPC_CHANNELS.REMOTE_DECK_START, () => remoteDeckServer.start());
  ipcMain.handle(IPC_CHANNELS.REMOTE_DECK_STOP, () => remoteDeckServer.stop());
  ipcMain.handle(IPC_CHANNELS.REMOTE_DECK_STATUS, () => remoteDeckServer.status());
  ipcMain.handle(IPC_CHANNELS.REMOTE_DECK_KICK, (_e, clientId: string) => remoteDeckServer.kick(clientId));
  ipcMain.handle(IPC_CHANNELS.REMOTE_DECK_LAYOUT_GET, () => getPhoneLayout());
  ipcMain.handle(IPC_CHANNELS.REMOTE_DECK_LAYOUT, (_e, layout: RemoteDeckLayout) => {
    if (!setPhoneLayout(layout)) return false;
    emitToRemote(IPC_CHANNELS.REMOTE_DECK_LAYOUT, [layout]);
    return true;
  });
  // Mission mirror: the primary window publishes its authored mission; we cache
  // it and push to every OTHER window (detached pop-outs). We skip echoing to
  // the sender so the primary never re-applies its own snapshot (no loop).
  ipcMain.handle(IPC_CHANNELS.MISSION_MIRROR, async (event, snapshot: unknown) => {
    lastMissionMirror = snapshot;
    emitToRemote(IPC_CHANNELS.MISSION_MIRROR, [snapshot]);
    for (const win of getAllWindows()) {
      if (win.webContents === event.sender) continue;
      try {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.MISSION_MIRROR, snapshot);
        }
      } catch {
        // window destroyed between iteration and send; ignore
      }
    }
  });
  ipcMain.handle(IPC_CHANNELS.MISSION_MIRROR_REQUEST, async () => lastMissionMirror);

  ipcMain.handle(IPC_CHANNELS.MAP_OVERLAYS_MIRROR, async (_event, snapshot: unknown) => {
    lastMapOverlaysMirror = snapshot;
    emitToRemote(IPC_CHANNELS.MAP_OVERLAYS_MIRROR, [snapshot]);
  });
  ipcMain.handle(IPC_CHANNELS.MAP_OVERLAYS_MIRROR_REQUEST, async () => lastMapOverlaysMirror);

  // View-settings mirror: primary window publishes SVT/HUD/instrument/display
  // preferences; main caches the latest snapshot and pushes to Remote Deck clients
  // and any other windows (skipping the sender to avoid echo loops).
  ipcMain.handle(IPC_CHANNELS.VIEW_SETTINGS_MIRROR, async (event, snapshot: unknown) => {
    lastViewSettingsMirror = snapshot;
    emitToRemote(IPC_CHANNELS.VIEW_SETTINGS_MIRROR, [snapshot]);
    for (const win of getAllWindows()) {
      if (win.webContents === event.sender) continue;
      try {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.VIEW_SETTINGS_MIRROR, snapshot);
        }
      } catch {
        // window destroyed between iteration and send; ignore
      }
    }
  });
  ipcMain.handle(IPC_CHANNELS.VIEW_SETTINGS_MIRROR_REQUEST, async () => lastViewSettingsMirror);

  ipcMain.handle(IPC_CHANNELS.INSPECTOR_BROADCAST, async (_, event: InspectorBroadcast) => {
    for (const win of getAllWindows()) {
      try {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.INSPECTOR_BROADCAST, event);
        }
      } catch {
        // window destroyed between iteration and send; ignore
      }
    }
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_OPEN_DETACHED, async (_, req: OpenDetachedRequest) => {
    const id = openDetachedWindow(req);
    // Re-apply pinned "always on top" if this window was previously pinned.
    if (pinnedIds.has(id)) {
      const reg = detached.get(id);
      if (reg && !reg.win.isDestroyed()) {
        reg.win.setAlwaysOnTop(true, 'floating');
      }
    }
    return id;
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE_DETACHED, async (_, id: string) => {
    closeDetachedWindow(id);
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_GET_DETACHED, async () => {
    return listDetachedWindows();
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_FOCUS_MAIN, async () => {
    extendFocusGrace(1500);
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  ipcMain.handle(IPC_CHANNELS.APP_IS_FOCUSED, async () => {
    return isAnyAppWindowFocused();
  });
  ipcMain.on(IPC_CHANNELS.GAMEPAD_RELAY_SEND, (event, pads: unknown) => {
    if (isWindowSendable(mainWindow) && event.sender !== mainWindow.webContents) {
      mainWindow.webContents.send(IPC_CHANNELS.GAMEPAD_RELAY_UPDATE, pads);
    }
  });

  // Always-on-top: toggle for the caller window. Uses 'floating' level so
  // the window stays above ArduDeck's main window but not above other apps
  // (matches what users expect from a pinned inspector — it floats over the
  // primary GCS without being a global HUD).
  ipcMain.handle(IPC_CHANNELS.WINDOW_SET_ALWAYS_ON_TOP_SELF, async (event, on: boolean) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return false;
    win.setAlwaysOnTop(on, 'floating');
    const id = findWindowIdFor(win);
    if (id) {
      if (on) pinnedIds.add(id);
      else pinnedIds.delete(id);
      savePinnedIds(pinnedIds);
    }
    return on;
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_GET_ALWAYS_ON_TOP_SELF, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return false;
    return win.isAlwaysOnTop();
  });

  // External AR display discovery & fullscreen launch (XREAL Air 2 Pro)
  ipcMain.handle(IPC_CHANNELS.DISPLAY_LIST, async () => {
    return listDisplays();
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_OPEN_AR_DISPLAY, async (_, req?: OpenArDisplayRequest) => {
    return openArDisplayWindow(req);
  });
}
