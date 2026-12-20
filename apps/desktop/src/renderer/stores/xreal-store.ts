/**
 * Zustand store for XREAL Air 2 Pro AR glasses state & 3D stereo settings.
 *
 * Performance note:
 *   High-frequency head pose updates (60-1000 Hz) write directly to the
 *   module-level mutable `xrealHeadPoseRef` without calling Zustand `set()`.
 *   The Three.js render loop in `sim-world-scene.ts` reads `xrealHeadPoseRef`
 *   every frame with zero React re-renders or GC churn.
 */

import { create } from 'zustand';
import type { SimHeadTrackMode, SimStereoMode } from '../../shared/xreal-types';
import { applyHeadAxisInversion, openTrackEulerToQuaternion, type HeadQuaternion } from '../ar/madgwick-ahrs';
import type { XrealDisplayMode } from '../ar/xreal-protocol';
import { XrealWebHidClient } from '../ar/xreal-webhid';

export type XrealSource = 'off' | 'webhid' | 'opentrack';

/**
 * Mutable head pose ref read directly inside Three.js animation loop.
 * Avoids triggering React renders at IMU/OpenTrack frequencies.
 */
export const xrealHeadPoseRef = {
  x: 0,
  y: 0,
  z: 0,
  w: 1,
  active: false,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
};

const STORAGE_KEY = 'ardudeck-xreal-settings';
const REMOTE_CMD_KEY = 'ardudeck-xreal-cmd';

export type XrealRemoteCommand = 'recenter' | 'exit-2d' | 'exit-only' | 'floating-on' | 'floating-off';

/** Broadcast a one-shot command from the main window to the AR fullscreen window. */
export function sendXrealRemoteCommand(cmd: XrealRemoteCommand): void {
  try {
    localStorage.setItem(REMOTE_CMD_KEY, JSON.stringify({ cmd, ts: Date.now() }));
  } catch {
    // ignore storage errors
  }
}

let activeArWindowExitHandler: ((switchTo2d: boolean) => Promise<void>) | null = null;

/** Register the AR fullscreen window's clean exit handler (switch 2D + disconnect + close). */
export function registerArWindowExitHandler(
  handler: ((switchTo2d: boolean) => Promise<void>) | null,
): void {
  activeArWindowExitHandler = handler;
}

interface PersistedXrealSettings {
  stereoMode: SimStereoMode;
  eyeSepM: number;
  headTrackMode: SimHeadTrackMode;
  floatingScreen: boolean;
  invertPitch: boolean;
  invertYaw: boolean;
  preferredDisplayId: number | null;
  preferredDisplayLabel: string | null;
}

const DEFAULT_SETTINGS: PersistedXrealSettings = {
  stereoMode: 'off',
  eyeSepM: 0.25,
  headTrackMode: 'horizon-lock',
  floatingScreen: false,
  invertPitch: false,
  invertYaw: false,
  preferredDisplayId: null,
  preferredDisplayLabel: null,
};

function loadPersisted(): PersistedXrealSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<PersistedXrealSettings>;
    return {
      stereoMode:
        parsed.stereoMode === 'sbs-full' || parsed.stereoMode === 'sbs-half' || parsed.stereoMode === 'off'
          ? parsed.stereoMode
          : DEFAULT_SETTINGS.stereoMode,
      eyeSepM:
        typeof parsed.eyeSepM === 'number' && Number.isFinite(parsed.eyeSepM)
          ? Math.max(0.06, Math.min(1.5, parsed.eyeSepM))
          : DEFAULT_SETTINGS.eyeSepM,
      headTrackMode:
        parsed.headTrackMode === 'fixed' ||
        parsed.headTrackMode === 'full-bank' ||
        parsed.headTrackMode === 'horizon-lock'
          ? parsed.headTrackMode
          : DEFAULT_SETTINGS.headTrackMode,
      floatingScreen: parsed.floatingScreen === true,
      invertPitch: parsed.invertPitch === true,
      invertYaw: parsed.invertYaw === true,
      preferredDisplayId:
        typeof parsed.preferredDisplayId === 'number' && Number.isFinite(parsed.preferredDisplayId)
          ? parsed.preferredDisplayId
          : null,
      preferredDisplayLabel:
        typeof parsed.preferredDisplayLabel === 'string' && parsed.preferredDisplayLabel.length > 0
          ? parsed.preferredDisplayLabel
          : null,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function savePersisted(settings: PersistedXrealSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export interface XrealStoreState {
  source: XrealSource;
  connected: boolean;
  connecting: boolean;
  deviceName: string;
  hasImu: boolean;
  hasMcu: boolean;
  hardwareModeId: number | null;
  sampleHz: number;
  calibrated: boolean;
  error: string | null;

  // Low-frequency telemetry readout for UI badge (~6 Hz)
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;

  // Persisted 3D & head-tracking preferences
  stereoMode: SimStereoMode;
  eyeSepM: number;
  headTrackMode: SimHeadTrackMode;
  floatingScreen: boolean;
  invertPitch: boolean;
  invertYaw: boolean;
  preferredDisplayId: number | null;
  preferredDisplayLabel: string | null;

  connectWebHid: (opts?: { silentOnly?: boolean }) => Promise<void>;
  startOpenTrack: (port?: number) => Promise<void>;
  disconnect: () => Promise<void>;
  recenter: () => void;
  setGlassesDisplayMode: (mode: XrealDisplayMode) => Promise<void>;
  setStereoMode: (mode: SimStereoMode) => void;
  setEyeSepM: (eyeSepM: number) => void;
  setHeadTrackMode: (mode: SimHeadTrackMode) => void;
  setFloatingScreen: (enabled: boolean) => Promise<void>;
  toggleFixedView: () => void;
  setInvertPitch: (invert: boolean) => void;
  setInvertYaw: (invert: boolean) => void;
  setPreferredDisplay: (id: number | null, label: string | null) => void;
}

// Singleton WebHID client & OpenTrack subscription outside React state
let webHidClient: XrealWebHidClient | null = null;
let openTrackUnsub: (() => void) | null = null;
let openTrackRefYaw = 0;
let openTrackRefPitch = 0;
let openTrackRefRoll = 0;
let openTrackLastYaw = 0;
let openTrackLastPitch = 0;
let openTrackLastRoll = 0;
let openTrackCount = 0;
let openTrackStatsMs = 0;
const scratchQuat: HeadQuaternion = { x: 0, y: 0, z: 0, w: 1 };
const scratchAdjustedQuat: HeadQuaternion = { x: 0, y: 0, z: 0, w: 1 };
let cachedInvertPitch = false;
let cachedInvertYaw = false;
let lastTrackingMode: 'horizon-lock' | 'full-bank' = 'horizon-lock';

function clearHeadPoseRef(): void {
  xrealHeadPoseRef.x = 0;
  xrealHeadPoseRef.y = 0;
  xrealHeadPoseRef.z = 0;
  xrealHeadPoseRef.w = 1;
  xrealHeadPoseRef.active = false;
  xrealHeadPoseRef.yawDeg = 0;
  xrealHeadPoseRef.pitchDeg = 0;
  xrealHeadPoseRef.rollDeg = 0;
}

const initial = loadPersisted();
cachedInvertPitch = initial.invertPitch;
cachedInvertYaw = initial.invertYaw;

export const useXrealStore = create<XrealStoreState>((set, get) => ({
  source: 'off',
  connected: false,
  connecting: false,
  deviceName: '',
  hasImu: false,
  hasMcu: false,
  hardwareModeId: null,
  sampleHz: 0,
  calibrated: false,
  error: null,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,

  stereoMode: initial.stereoMode,
  eyeSepM: initial.eyeSepM,
  headTrackMode: initial.headTrackMode,
  floatingScreen: initial.floatingScreen,
  invertPitch: initial.invertPitch,
  invertYaw: initial.invertYaw,
  preferredDisplayId: initial.preferredDisplayId,
  preferredDisplayLabel: initial.preferredDisplayLabel,

  connectWebHid: async (opts) => {
    set({ connecting: true, error: null });
    try {
      await get().disconnect();
      const client = new XrealWebHidClient({
        onPose: (q) => {
          const adj = applyHeadAxisInversion(q, cachedInvertPitch, cachedInvertYaw, scratchAdjustedQuat);
          xrealHeadPoseRef.x = adj.x;
          xrealHeadPoseRef.y = adj.y;
          xrealHeadPoseRef.z = adj.z;
          xrealHeadPoseRef.w = adj.w;
          xrealHeadPoseRef.active = true;
        },
        onStats: ({ sampleHz, euler, calibrated }) => {
          const yaw = cachedInvertYaw ? -euler.yawDeg : euler.yawDeg;
          const pitch = cachedInvertPitch ? -euler.pitchDeg : euler.pitchDeg;
          xrealHeadPoseRef.yawDeg = yaw;
          xrealHeadPoseRef.pitchDeg = pitch;
          xrealHeadPoseRef.rollDeg = euler.rollDeg;
          set({
            sampleHz,
            calibrated,
            yawDeg: Math.round(yaw),
            pitchDeg: Math.round(pitch),
            rollDeg: Math.round(euler.rollDeg),
          });
        },
        onInterfacesChanged: ({ hasImu, hasMcu, hardwareModeId }) => {
          set((prev) => ({
            hasImu,
            hasMcu,
            hardwareModeId: hardwareModeId !== undefined ? hardwareModeId : prev.hardwareModeId,
          }));
        },
        onDisconnected: () => {
          clearHeadPoseRef();
          set({ source: 'off', connected: false, sampleHz: 0 });
        },
      });
      const res = await client.connect(opts);
      webHidClient = client;
      set({
        source: 'webhid',
        connected: true,
        connecting: false,
        deviceName: res.deviceName,
        hasImu: res.hasImu,
        hasMcu: res.hasMcu,
        calibrated: false,
        error: null,
      });
    } catch (err) {
      clearHeadPoseRef();
      set({
        source: 'off',
        connected: false,
        connecting: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  startOpenTrack: async (port = 4242) => {
    set({ connecting: true, error: null });
    try {
      await get().disconnect();
      const api = window.electronAPI;
      if (!api?.xrealOpenTrackStart || !api?.onXrealHeadPose) {
        throw new Error('OpenTrack IPC not available'); // i18n-exempt
      }
      const status = await api.xrealOpenTrackStart(port);
      if (!status.running) {
        throw new Error(status.error || 'Failed to start OpenTrack UDP receiver'); // i18n-exempt
      }

      openTrackRefYaw = 0;
      openTrackRefPitch = 0;
      openTrackRefRoll = 0;
      openTrackCount = 0;
      openTrackStatsMs = performance.now();

      openTrackUnsub = api.onXrealHeadPose((pose) => {
        openTrackLastYaw = pose.yawDeg;
        openTrackLastPitch = pose.pitchDeg;
        openTrackLastRoll = pose.rollDeg;

        const relYaw = (pose.yawDeg - openTrackRefYaw) * (cachedInvertYaw ? -1 : 1);
        const relPitch = (pose.pitchDeg - openTrackRefPitch) * (cachedInvertPitch ? -1 : 1);
        const relRoll = pose.rollDeg - openTrackRefRoll;

        openTrackEulerToQuaternion(relYaw, relPitch, relRoll, scratchQuat);
        xrealHeadPoseRef.x = scratchQuat.x;
        xrealHeadPoseRef.y = scratchQuat.y;
        xrealHeadPoseRef.z = scratchQuat.z;
        xrealHeadPoseRef.w = scratchQuat.w;
        xrealHeadPoseRef.active = true;
        xrealHeadPoseRef.yawDeg = relYaw;
        xrealHeadPoseRef.pitchDeg = relPitch;
        xrealHeadPoseRef.rollDeg = relRoll;

        openTrackCount++;
        const now = performance.now();
        const elapsed = now - openTrackStatsMs;
        if (elapsed >= 150) {
          const hz = Math.round((openTrackCount * 1000) / elapsed);
          openTrackCount = 0;
          openTrackStatsMs = now;
          set({
            sampleHz: hz,
            yawDeg: Math.round(relYaw),
            pitchDeg: Math.round(relPitch),
            rollDeg: Math.round(relRoll),
          });
        }
      });

      set({
        source: 'opentrack',
        connected: true,
        connecting: false,
        deviceName: `OpenTrack UDP :${status.port}`,
        calibrated: true,
        error: null,
      });
    } catch (err) {
      clearHeadPoseRef();
      set({
        source: 'off',
        connected: false,
        connecting: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  disconnect: async () => {
    if (webHidClient) {
      const c = webHidClient;
      webHidClient = null;
      await c.disconnect();
    }
    if (openTrackUnsub) {
      openTrackUnsub();
      openTrackUnsub = null;
      await window.electronAPI?.xrealOpenTrackStop?.().catch(() => undefined);
    }
    clearHeadPoseRef();
    set({
      source: 'off',
      connected: false,
      connecting: false,
      deviceName: '',
      hasImu: false,
      hasMcu: false,
      hardwareModeId: null,
      sampleHz: 0,
      calibrated: false,
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
      error: null,
    });
  },

  recenter: () => {
    const src = get().source;
    if (src === 'webhid' && webHidClient) {
      webHidClient.recenter();
    } else if (src === 'opentrack') {
      openTrackRefYaw = openTrackLastYaw;
      openTrackRefPitch = openTrackLastPitch;
      openTrackRefRoll = openTrackLastRoll;
      xrealHeadPoseRef.x = 0;
      xrealHeadPoseRef.y = 0;
      xrealHeadPoseRef.z = 0;
      xrealHeadPoseRef.w = 1;
      set({ yawDeg: 0, pitchDeg: 0, rollDeg: 0 });
    }
  },

  setGlassesDisplayMode: async (mode: XrealDisplayMode) => {
    if (!webHidClient) {
      set({ error: 'Connect XREAL glasses via WebHID first' }); // i18n-exempt
      return;
    }
    try {
      await webHidClient.setDisplayMode(mode);
      const modeMap: Record<XrealDisplayMode, number> = {
        '2d-60': 1,
        '2d-120': 11,
        'sbs-full-60': 3,
        'sbs-full-72': 4,
        'sbs-full-90': 9,
        'sbs-half-60': 8,
      };
      set({ hardwareModeId: modeMap[mode], error: null });
      // Automatically align renderer stereo mode with requested glasses mode
      if (mode === '2d-60' || mode === '2d-120') {
        get().setStereoMode('off');
      } else if (mode === 'sbs-half-60') {
        get().setStereoMode('sbs-half');
      } else {
        get().setStereoMode('sbs-full');
      }
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  setStereoMode: (stereoMode: SimStereoMode) => {
    set({ stereoMode });
    const s = get();
    savePersisted({
      stereoMode,
      eyeSepM: s.eyeSepM,
      headTrackMode: s.headTrackMode,
      floatingScreen: s.floatingScreen,
      invertPitch: s.invertPitch,
      invertYaw: s.invertYaw,
      preferredDisplayId: s.preferredDisplayId,
      preferredDisplayLabel: s.preferredDisplayLabel,
    });
  },

  setEyeSepM: (raw: number) => {
    const eyeSepM = Math.max(0.06, Math.min(1.5, Math.round(raw * 100) / 100));
    set({ eyeSepM });
    const s = get();
    savePersisted({
      stereoMode: s.stereoMode,
      eyeSepM,
      headTrackMode: s.headTrackMode,
      floatingScreen: s.floatingScreen,
      invertPitch: s.invertPitch,
      invertYaw: s.invertYaw,
      preferredDisplayId: s.preferredDisplayId,
      preferredDisplayLabel: s.preferredDisplayLabel,
    });
  },

  setHeadTrackMode: (headTrackMode: SimHeadTrackMode) => {
    if (headTrackMode !== 'fixed') {
      lastTrackingMode = headTrackMode;
    }
    set({ headTrackMode });
    const s = get();
    savePersisted({
      stereoMode: s.stereoMode,
      eyeSepM: s.eyeSepM,
      headTrackMode,
      floatingScreen: s.floatingScreen,
      invertPitch: s.invertPitch,
      invertYaw: s.invertYaw,
      preferredDisplayId: s.preferredDisplayId,
      preferredDisplayLabel: s.preferredDisplayLabel,
    });
  },

  setFloatingScreen: async (floatingScreen: boolean) => {
    const prev = get();
    const nextStereo: SimStereoMode = floatingScreen ? 'off' : prev.stereoMode;
    set({ floatingScreen, stereoMode: nextStereo });
    savePersisted({
      stereoMode: nextStereo,
      eyeSepM: prev.eyeSepM,
      headTrackMode: prev.headTrackMode,
      floatingScreen,
      invertPitch: prev.invertPitch,
      invertYaw: prev.invertYaw,
      preferredDisplayId: prev.preferredDisplayId,
      preferredDisplayLabel: prev.preferredDisplayLabel,
    });
    if (floatingScreen) {
      let switchedHw = false;
      if (webHidClient && prev.source === 'webhid' && prev.hasMcu && prev.hardwareModeId !== 11) {
        await get().setGlassesDisplayMode('2d-120').catch(() => undefined);
        switchedHw = true;
      }
      get().recenter();
      if (switchedHw) {
        // Re-anchor once more after DisplayPort 3D -> 2D 120Hz transition settles
        setTimeout(() => {
          if (get().floatingScreen && get().connected) {
            get().recenter();
          }
        }, 1600);
      }
    }
  },

  toggleFixedView: () => {
    const cur = get().headTrackMode;
    get().setHeadTrackMode(cur === 'fixed' ? lastTrackingMode : 'fixed');
  },

  setInvertPitch: (invertPitch: boolean) => {
    cachedInvertPitch = invertPitch;
    set({ invertPitch });
    const s = get();
    savePersisted({
      stereoMode: s.stereoMode,
      eyeSepM: s.eyeSepM,
      headTrackMode: s.headTrackMode,
      floatingScreen: s.floatingScreen,
      invertPitch,
      invertYaw: s.invertYaw,
      preferredDisplayId: s.preferredDisplayId,
      preferredDisplayLabel: s.preferredDisplayLabel,
    });
  },

  setInvertYaw: (invertYaw: boolean) => {
    cachedInvertYaw = invertYaw;
    set({ invertYaw });
    const s = get();
    savePersisted({
      stereoMode: s.stereoMode,
      eyeSepM: s.eyeSepM,
      headTrackMode: s.headTrackMode,
      floatingScreen: s.floatingScreen,
      invertPitch: s.invertPitch,
      invertYaw,
      preferredDisplayId: s.preferredDisplayId,
      preferredDisplayLabel: s.preferredDisplayLabel,
    });
  },

  setPreferredDisplay: (preferredDisplayId: number | null, preferredDisplayLabel: string | null) => {
    set({ preferredDisplayId, preferredDisplayLabel });
    const s = get();
    savePersisted({
      stereoMode: s.stereoMode,
      eyeSepM: s.eyeSepM,
      headTrackMode: s.headTrackMode,
      floatingScreen: s.floatingScreen,
      invertPitch: s.invertPitch,
      invertYaw: s.invertYaw,
      preferredDisplayId,
      preferredDisplayLabel,
    });
  },
}));

// Keep persisted 3D/head-tracking settings & remote commands synced across windows
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key === STORAGE_KEY) {
      const next = loadPersisted();
      cachedInvertPitch = next.invertPitch;
      cachedInvertYaw = next.invertYaw;
      useXrealStore.setState({
        stereoMode: next.stereoMode,
        eyeSepM: next.eyeSepM,
        headTrackMode: next.headTrackMode,
        floatingScreen: next.floatingScreen,
        invertPitch: next.invertPitch,
        invertYaw: next.invertYaw,
        preferredDisplayId: next.preferredDisplayId,
        preferredDisplayLabel: next.preferredDisplayLabel,
      });
    } else if (ev.key === REMOTE_CMD_KEY && ev.newValue) {
      try {
        const parsed = JSON.parse(ev.newValue) as { cmd?: XrealRemoteCommand };
        if (parsed.cmd === 'recenter') {
          useXrealStore.getState().recenter();
        } else if (parsed.cmd === 'floating-on') {
          void useXrealStore.getState().setFloatingScreen(true);
        } else if (parsed.cmd === 'floating-off') {
          void useXrealStore.getState().setFloatingScreen(false);
        } else if (parsed.cmd === 'exit-2d' && activeArWindowExitHandler) {
          void activeArWindowExitHandler(true);
        } else if (parsed.cmd === 'exit-only' && activeArWindowExitHandler) {
          void activeArWindowExitHandler(false);
        }
      } catch {
        // ignore malformed payload
      }
    }
  });
}
