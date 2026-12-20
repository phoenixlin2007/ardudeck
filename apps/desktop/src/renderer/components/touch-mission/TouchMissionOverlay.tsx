import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Crosshair,
  Download,
  Gamepad2,
  Hand,
  Layers,
  Loader2,
  MapPinPlus,
  Maximize2,
  Minus,
  Navigation,
  Pencil,
  PlaneTakeoff,
  Plus,
  Redo2,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Trash2,
  Undo2,
  Wifi,
  X,
} from 'lucide-react';
import {
  calculateMissionDistance,
  commandHasLocation,
  createDefaultWaypoint,
  createTakeoffWaypoint,
  estimateMissionTime,
  MAV_CMD,
  MAV_FRAME,
  type MissionItem,
} from '../../../shared/mission-types';
import { getVehicleClass } from '../../../shared/telemetry-types';
import { useConnectionStore } from '../../stores/connection-store';
import { useEditModeStore } from '../../stores/edit-mode-store';
import { useMissionStore } from '../../stores/mission-store';
import { rcFunctionsFromParams, usePseudoTxStore } from '../../stores/pseudo-tx-store';
import { withStickMode, type StickMode } from '../../input/controller-config';
import { useSurveyStore } from '../../stores/survey-store';
import { useTelemetryStore } from '../../stores/telemetry-store';
import {
  useTouchMissionStore,
  type DrawDensity,
  type TouchTool,
} from '../../stores/touch-mission-store';
import { useHandoverCheck } from '../../hooks/useHandoverCheck';
import {
  buildMissionItemsFromStroke,
  processFreehandStroke,
  strokeDistanceMeters,
} from './freehand-path';
import { QrCodeSvg } from './QrCodeSvg';
import { SlideToConfirm } from './SlideToConfirm';
import { useTouchLayoutMode } from './touch-layout';
import {
  sendTouchLanCommand,
  sendTouchLanRequest,
  useTouchLanClientStore,
  useTouchLanRemoteClient,
} from './touch-lan-client';
import { useTouchLanHostStore } from './touch-lan-host';
import {
  buildRouteSamples,
  evaluateRouteCollisions,
  loadTouchCollisionSurface,
  type CollisionCheckSample,
} from './touch-collision-check';
import {
  TOUCH_LAYER_KEYS,
  TouchMissionMap,
  type TouchCollisionMapOverlay,
  type TouchLayerKey,
  type TouchMissionMapHandle,
} from './TouchMissionMap';
import { useTouchStrings } from './touch-strings';

interface TouchMissionOverlayProps {
  standalonePreview?: boolean;
}

function cmdShortBadge(cmd: number, labels: { wp: string; spline: string; loiter: string; takeoff: string; land: string; rtl: string }): string {
  switch (cmd) {
    case MAV_CMD.NAV_TAKEOFF:
    case MAV_CMD.NAV_VTOL_TAKEOFF:
      return labels.takeoff;
    case MAV_CMD.NAV_SPLINE_WAYPOINT:
      return labels.spline;
    case MAV_CMD.NAV_LOITER_UNLIM:
    case MAV_CMD.NAV_LOITER_TIME:
    case MAV_CMD.NAV_LOITER_TURNS:
      return labels.loiter;
    case MAV_CMD.NAV_LAND:
    case MAV_CMD.NAV_VTOL_LAND:
      return labels.land;
    case MAV_CMD.NAV_RETURN_TO_LAUNCH:
      return labels.rtl;
    default:
      return labels.wp;
  }
}

export function TouchMissionOverlay({ standalonePreview = false }: TouchMissionOverlayProps) {
  const s = useTouchStrings();
  const rootRef = useRef<HTMLDivElement>(null);
  const mapHandleRef = useRef<TouchMissionMapHandle>(null);

  const layoutMode = useTouchLayoutMode();
  const isPhonePortrait = layoutMode === 'phone-portrait';
  const isPhoneLandscape = layoutMode === 'phone-landscape';
  const isPhone = isPhonePortrait || isPhoneLandscape;
  const [dockCollapsed, setDockCollapsed] = useState(false);

  useEffect(() => {
    // Auto-collapse dock in cramped phone landscape; auto-expand when returning to tablet/handheld.
    setDockCollapsed(isPhoneLandscape);
  }, [isPhoneLandscape]);

  useTouchLanRemoteClient(standalonePreview);
  const remoteLinkState = useTouchLanClientStore((c) => c.linkState);
  const remoteHostAddr = useTouchLanClientStore((c) => c.hostAddress);
  const isRemoteConnected = standalonePreview && remoteLinkState === 'connected';
  const hostLanStatus = useTouchLanHostStore((h) => h.status);
  const [lanPopoverOpen, setLanPopoverOpen] = useState(false);
  const [rcPopoverOpen, setRcPopoverOpen] = useState(false);
  const [rcControlError, setRcControlError] = useState<string | null>(null);
  const [selectedLanUrl, setSelectedLanUrl] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const activeLanUrl =
    selectedLanUrl && hostLanStatus.urls.includes(selectedLanUrl)
      ? selectedLanUrl
      : (hostLanStatus.urls[0] ?? null);

  const {
    tool,
    defaultAltitudeM,
    useSplineForDraw,
    drawDensity,
    safetyMarginM,
    draftStroke,
    close,
    setTool,
    setDefaultAltitudeM,
    setUseSplineForDraw,
    setDrawDensity,
    setSafetyMarginM,
    setDraftStroke,
  } = useTouchMissionStore();

  const missionItems = useMissionStore((m) => m.missionItems);
  const homePosition = useMissionStore((m) => m.homePosition);
  const selectedSeq = useMissionStore((m) => m.selectedSeq);
  const currentSeq = useMissionStore((m) => m.currentSeq);
  const groups = useMissionStore((m) => m.groups);
  const isLoading = useMissionStore((m) => m.isLoading);
  const progress = useMissionStore((m) => m.progress);
  const missionError = useMissionStore((m) => m.error);
  const canUndo = useMissionStore((m) => m._canUndo);
  const canRedo = useMissionStore((m) => m._canRedo);
  const addWaypoint = useMissionStore((m) => m.addWaypoint);
  const updateWaypoint = useMissionStore((m) => m.updateWaypoint);
  const removeWaypoint = useMissionStore((m) => m.removeWaypoint);
  const reorderWaypoints = useMissionStore((m) => m.reorderWaypoints);
  const insertMissionItems = useMissionStore((m) => m.insertMissionItems);
  const clearMission = useMissionStore((m) => m.clearMission);
  const setSelectedSeq = useMissionStore((m) => m.setSelectedSeq);
  const uploadMission = useMissionStore((m) => m.uploadMission);
  const fetchMission = useMissionStore((m) => m.fetchMission);
  const undo = useMissionStore((m) => m.undo);
  const redo = useMissionStore((m) => m.redo);

  const connectionState = useConnectionStore((c) => c.connectionState);
  const flight = useTelemetryStore((t) => t.flight);
  const battery = useTelemetryStore((t) => t.battery);
  const gps = useTelemetryStore((t) => t.gps);

  const rcEnabled = usePseudoTxStore((p) => p.enabled);
  const rcConnected = usePseudoTxStore((p) => p.connected);
  const rcDeviceName = usePseudoTxStore((p) => p.deviceName);
  const rcDevices = usePseudoTxStore((p) => p.devices);
  const rcActiveKey = usePseudoTxStore((p) => p.activeKey);
  const rcSettings = usePseudoTxStore((p) => p.settings);
  const rcChannels = usePseudoTxStore((p) => p.channels);
  const rcVehicleControl = usePseudoTxStore((p) => p.vehicleControl);
  const rcVehicleFps = usePseudoTxStore((p) => p.vehicleFps);
  const rcEnable = usePseudoTxStore((p) => p.enable);
  const rcDisable = usePseudoTxStore((p) => p.disable);
  const rcPickController = usePseudoTxStore((p) => p.pickController);
  const rcEditController = usePseudoTxStore((p) => p.editController);
  const rcEnableVehicleControl = usePseudoTxStore((p) => p.enableVehicleControl);
  const rcDisableVehicleControl = usePseudoTxStore((p) => p.disableVehicleControl);
  const rcActiveDevice = rcDevices.find((d) => d.key === rcActiveKey) ?? rcDevices[0] ?? null;
  const rcActiveProfile = rcActiveDevice ? rcSettings.controllers[rcActiveDevice.key] : undefined;
  const rcStickMode: StickMode = rcActiveProfile?.stickMode ?? 2;
  const rcSetStickMode = (mode: StickMode) => {
    const key = rcActiveDevice?.key;
    if (key) {
      rcEditController(key, (prof) => withStickMode(prof, mode));
    }
  };
  const rcDetectedKind: 'xbox' | 'steamdeck' | 'other' =
    rcActiveDevice?.layout === 'sd'
      ? 'steamdeck'
      : rcActiveDevice?.layout === 'xb' || /xbox|rog|ally/i.test(rcDeviceName)
        ? 'xbox'
        : 'other';
  const handoverCheck = useHandoverCheck();
  const rcFunctions = rcFunctionsFromParams();
  const mavlinkConnected = connectionState.isConnected && connectionState.protocol === 'mavlink';

  const storedMapLayer = useEditModeStore((e) => e.mapLayer);
  const setStoredMapLayer = useEditModeStore((e) => e.setMapLayer);

  const activeLayer: TouchLayerKey = (TOUCH_LAYER_KEYS as readonly string[]).includes(storedMapLayer)
    ? (storedMapLayer as TouchLayerKey)
    : 'googleSat';

  const vehicleClass = getVehicleClass(connectionState.mavType);
  const supportsSpline =
    connectionState.protocol !== 'msp' &&
    connectionState.firmware !== 'px4' &&
    (!connectionState.isConnected || vehicleClass === 'copter');
  const effectiveSpline = supportsSpline && useSplineForDraw;
  const isAirVehicle = !connectionState.isConnected || (vehicleClass !== 'rover' && vehicleClass !== 'sub');

  const [bearingDeg, setBearingDeg] = useState(0);
  const [confirmClearArmed, setConfirmClearArmed] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' | 'info' } | null>(null);
  const [marginPopoverOpen, setMarginPopoverOpen] = useState(false);

  // ─── 3D Terrain & Building Collision Check State ─────────────────────────
  interface CollisionCheckUiState {
    status: 'idle' | 'loading' | 'scanning' | 'hazard' | 'safe';
    samples: CollisionCheckSample[];
    currentIndex: number;
    hazard: CollisionCheckSample | null;
    problemSeqs: number[];
    minClearanceM: number | null;
    buildingsLoaded: boolean;
    alertDismissed: boolean;
  }

  const [checkState, setCheckState] = useState<CollisionCheckUiState>({
    status: 'idle',
    samples: [],
    currentIndex: -1,
    hazard: null,
    problemSeqs: [],
    minClearanceM: null,
    buildingsLoaded: false,
    alertDismissed: false,
  });

  const checkRunIdRef = useRef(0);
  const checkTimerRef = useRef<number | null>(null);
  const recheckAfterRaiseRef = useRef<{ seq: number; targetAlt: number; expiresAt: number } | null>(null);

  const clearCheckTimer = useCallback(() => {
    if (checkTimerRef.current !== null) {
      window.clearTimeout(checkTimerRef.current);
      checkTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      checkRunIdRef.current++;
      clearCheckTimer();
    };
  }, [clearCheckTimer]);

  const showNotice = useCallback((text: string, tone: 'ok' | 'err' | 'info' = 'info') => {
    setToast({ text, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(id);
  }, [toast]);

  const lastMissionErrorRef = useRef<string | null>(null);
  useEffect(() => {
    if (missionError && missionError !== lastMissionErrorRef.current) {
      showNotice(missionError, 'err');
    }
    lastMissionErrorRef.current = missionError;
  }, [missionError, showNotice]);

  // Expand dock automatically if user taps a waypoint on a phone while dock is collapsed
  useEffect(() => {
    if (selectedSeq !== null && isPhone && dockCollapsed) {
      setDockCollapsed(false);
    }
  }, [selectedSeq, isPhone, dockCollapsed]);

  useEffect(() => {
    if (!confirmClearArmed) return;
    const id = window.setTimeout(() => setConfirmClearArmed(false), 3000);
    return () => window.clearTimeout(id);
  }, [confirmClearArmed]);

  // Prevent Chromium / WebKit from page-pinch zooming the outer overlay UI chrome.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) e.preventDefault();
    };
    const onGesture = (e: Event) => {
      e.preventDefault();
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('gesturestart', onGesture);
    root.addEventListener('gesturechange', onGesture);
    return () => {
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('gesturestart', onGesture);
      root.removeEventListener('gesturechange', onGesture);
    };
  }, []);

  const draftSimplified = useMemo(() => {
    if (!draftStroke || draftStroke.length < 2) return null;
    return processFreehandStroke(draftStroke, drawDensity);
  }, [draftStroke, drawDensity]);

  const draftDistanceM = useMemo(
    () => (draftSimplified ? strokeDistanceMeters(draftSimplified) : 0),
    [draftSimplified],
  );

  const totalDistM = useMemo(() => calculateMissionDistance(missionItems), [missionItems]);
  const estTimeS = useMemo(() => estimateMissionTime(totalDistM, 10), [totalDistM]);

  const selectedItem = useMemo(
    () => (selectedSeq !== null ? missionItems.find((w) => w.seq === selectedSeq) ?? null : null),
    [missionItems, selectedSeq],
  );

  const locatedSeqNumbers = useMemo(() => {
    const map = new Map<number, number>();
    let n = 0;
    for (const it of missionItems) {
      if (commandHasLocation(it.command)) {
        n++;
        map.set(it.seq, n);
      }
    }
    return map;
  }, [missionItems]);

  const handleCycleLayer = useCallback(() => {
    const idx = TOUCH_LAYER_KEYS.indexOf(activeLayer);
    const next = TOUCH_LAYER_KEYS[(idx + 1) % TOUCH_LAYER_KEYS.length] ?? 'googleSat';
    setStoredMapLayer(next);
  }, [activeLayer, setStoredMapLayer]);

  const doAddWaypoint = useCallback(
    (lat: number, lon: number, alt: number) => {
      if (isRemoteConnected) {
        sendTouchLanCommand({ type: 'addWaypoint', lat, lon, alt });
      } else {
        addWaypoint(lat, lon, alt);
      }
    },
    [isRemoteConnected, addWaypoint],
  );

  const doUpdateWaypoint = useCallback(
    (seq: number, updates: Partial<MissionItem>) => {
      if (isRemoteConnected) {
        sendTouchLanCommand({ type: 'updateWaypoint', seq, updates });
      } else {
        updateWaypoint(seq, updates);
      }
    },
    [isRemoteConnected, updateWaypoint],
  );

  const doRemoveWaypoint = useCallback(
    (seq: number) => {
      if (isRemoteConnected) {
        sendTouchLanCommand({ type: 'removeWaypoint', seq });
      } else {
        removeWaypoint(seq);
      }
    },
    [isRemoteConnected, removeWaypoint],
  );

  const doReorderWaypoints = useCallback(
    (fromSeq: number, toSeq: number) => {
      if (isRemoteConnected) {
        sendTouchLanCommand({ type: 'reorderWaypoints', fromSeq, toSeq });
      } else {
        reorderWaypoints(fromSeq, toSeq);
      }
    },
    [isRemoteConnected, reorderWaypoints],
  );

  const doClearMission = useCallback(() => {
    if (isRemoteConnected) {
      sendTouchLanCommand({ type: 'clearMission' });
    } else {
      clearMission();
      useSurveyStore.getState().deactivateSurvey();
    }
  }, [isRemoteConnected, clearMission]);

  const doUndo = useCallback(() => {
    if (isRemoteConnected) sendTouchLanCommand({ type: 'undo' });
    else undo();
  }, [isRemoteConnected, undo]);

  const doRedo = useCallback(() => {
    if (isRemoteConnected) sendTouchLanCommand({ type: 'redo' });
    else redo();
  }, [isRemoteConnected, redo]);

  const handleTapAdd = useCallback(
    (lat: number, lon: number) => {
      doAddWaypoint(lat, lon, defaultAltitudeM);
    },
    [doAddWaypoint, defaultAltitudeM],
  );

  const handleMoveWaypoint = useCallback(
    (seq: number, lat: number, lon: number) => {
      doUpdateWaypoint(seq, { latitude: lat, longitude: lon });
      setSelectedSeq(seq);
    },
    [doUpdateWaypoint, setSelectedSeq],
  );

  const handleDropAtCrosshair = useCallback(() => {
    const center = mapHandleRef.current?.getCenter();
    if (!center) return;
    doAddWaypoint(center.lat, center.lon, defaultAltitudeM);
  }, [doAddWaypoint, defaultAltitudeM]);

  const handleApplyDraftStroke = useCallback(() => {
    if (!draftSimplified || draftSimplified.length < 2) {
      setDraftStroke(null);
      return;
    }
    const items = buildMissionItemsFromStroke(draftSimplified, {
      altitudeM: defaultAltitudeM,
      spline: effectiveSpline,
    });
    if (isRemoteConnected) {
      sendTouchLanCommand({ type: 'insertMissionItems', items });
    } else {
      const prevLen = useMissionStore.getState().missionItems.length;
      insertMissionItems(items);
      setSelectedSeq(prevLen + items.length - 1);
    }
    setDraftStroke(null);
    setTool('pan');
  }, [draftSimplified, defaultAltitudeM, effectiveSpline, isRemoteConnected, insertMissionItems, setSelectedSeq, setDraftStroke, setTool]);

  const handleAutoTakeoffRtl = useCallback(() => {
    const cur = useMissionStore.getState().missionItems;
    if (cur.length === 0) return;

    const first = cur[0]!;
    const last = cur[cur.length - 1]!;
    const hasTakeoff =
      !isAirVehicle ||
      first.command === MAV_CMD.NAV_TAKEOFF ||
      first.command === MAV_CMD.NAV_VTOL_TAKEOFF;
    const hasEnding =
      last.command === MAV_CMD.NAV_RETURN_TO_LAUNCH ||
      last.command === MAV_CMD.NAV_LAND ||
      last.command === MAV_CMD.NAV_VTOL_LAND;

    if (hasTakeoff && hasEnding) {
      showNotice(s.safetyAlreadyComplete, 'info');
      return;
    }

    if (isRemoteConnected) {
      sendTouchLanCommand({ type: 'autoTakeoffRtl', defaultAltitudeM });
      showNotice(s.safetyAddedTakeoffRtl, 'ok');
      return;
    }

    const groupId = first.groupId ?? groups[0]?.id;
    let added = false;

    if (!hasTakeoff) {
      const takeoff = createTakeoffWaypoint(0, 0, 0, defaultAltitudeM, 15, groupId);
      const lenBefore = useMissionStore.getState().missionItems.length;
      insertMissionItems([takeoff]);
      reorderWaypoints(lenBefore, 0);
      added = true;
    }

    if (!hasEnding) {
      const afterTakeoff = useMissionStore.getState().missionItems;
      const rtl: MissionItem = {
        ...createDefaultWaypoint(afterTakeoff.length, 0, 0, 0, afterTakeoff[afterTakeoff.length - 1]?.groupId ?? groupId),
        frame: MAV_FRAME.GLOBAL_RELATIVE_ALT,
        command: MAV_CMD.NAV_RETURN_TO_LAUNCH,
        latitude: 0,
        longitude: 0,
        altitude: 0,
      };
      insertMissionItems([rtl]);
      added = true;
    }

    if (added) {
      showNotice(s.safetyAddedTakeoffRtl, 'ok');
    }
  }, [defaultAltitudeM, groups, insertMissionItems, isAirVehicle, isRemoteConnected, reorderWaypoints, s.safetyAddedTakeoffRtl, s.safetyAlreadyComplete, showNotice]);

  const handleUpload = useCallback(async () => {
    if (isRemoteConnected) {
      const res = await sendTouchLanRequest('uploadMission');
      const ok = Boolean(res?.ok);
      showNotice(ok ? s.uploadSuccess : (res?.message || s.uploadFailed), ok ? 'ok' : 'err');
      return;
    }
    const ok = await uploadMission();
    showNotice(ok ? s.uploadSuccess : s.uploadFailed, ok ? 'ok' : 'err');
  }, [isRemoteConnected, uploadMission, s.uploadSuccess, s.uploadFailed, showNotice]);

  const handleDownload = useCallback(async () => {
    if (isRemoteConnected) {
      const res = await sendTouchLanRequest('fetchMission');
      if (res?.ok) showNotice(s.downloadSuccess(res.count ?? useMissionStore.getState().missionItems.length), 'ok');
      else showNotice(res?.message || s.downloadFailed, 'err');
      return;
    }
    await fetchMission();
    const err = useMissionStore.getState().error;
    const count = useMissionStore.getState().missionItems.length;
    if (err) showNotice(s.downloadFailed, 'err');
    else showNotice(s.downloadSuccess(count), 'ok');
  }, [isRemoteConnected, fetchMission, s.downloadFailed, s.downloadSuccess, showNotice]);

  const handleChangeCommand = useCallback(
    (wp: MissionItem, nextCmd: number) => {
      if (nextCmd === MAV_CMD.NAV_RETURN_TO_LAUNCH) {
        doUpdateWaypoint(wp.seq, {
          command: nextCmd,
          latitude: 0,
          longitude: 0,
          altitude: 0,
        });
      } else if (nextCmd === MAV_CMD.NAV_TAKEOFF) {
        doUpdateWaypoint(wp.seq, {
          command: nextCmd,
          latitude: 0,
          longitude: 0,
          altitude: wp.altitude > 0 ? wp.altitude : defaultAltitudeM,
          param1: 15,
        });
      } else {
        const center = mapHandleRef.current?.getCenter();
        const needsCoords = wp.latitude === 0 && wp.longitude === 0 && center;
        doUpdateWaypoint(wp.seq, {
          command: nextCmd,
          ...(needsCoords ? { latitude: center.lat, longitude: center.lon } : {}),
          altitude: wp.altitude > 0 ? wp.altitude : defaultAltitudeM,
        });
      }
    },
    [defaultAltitudeM, doUpdateWaypoint],
  );

  const adjustSelectedAlt = useCallback(
    (delta: number) => {
      if (!selectedItem) return;
      const next = Math.max(0, Math.min(500, Math.round(selectedItem.altitude + delta)));
      doUpdateWaypoint(selectedItem.seq, { altitude: next });
    },
    [selectedItem, doUpdateWaypoint],
  );

  const handleToggleLanServer = useCallback(async () => {
    const api = window.electronAPI;
    if (!api?.touchLanStart || !api?.touchLanStop) return;
    if (hostLanStatus.running) {
      const st = await api.touchLanStop();
      useTouchLanHostStore.getState().setStatus(st);
    } else {
      const st = await api.touchLanStart();
      useTouchLanHostStore.getState().setStatus(st);
    }
  }, [hostLanStatus.running]);

  const handleCopyUrl = useCallback((url: string) => {
    void navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedUrl(url);
    window.setTimeout(() => setCopiedUrl((cur) => (cur === url ? null : cur)), 1800);
  }, []);

  // ─── 3D Collision Check Actions ──────────────────────────────────────────
  const resetCollisionCheck = useCallback(() => {
    checkRunIdRef.current++;
    clearCheckTimer();
    setCheckState({
      status: 'idle',
      samples: [],
      currentIndex: -1,
      hazard: null,
      problemSeqs: [],
      minClearanceM: null,
      buildingsLoaded: false,
      alertDismissed: false,
    });
  }, [clearCheckTimer]);

  const runProgressiveScan = useCallback(
    (
      samples: CollisionCheckSample[],
      startIdx: number,
      runId: number,
      buildingsLoaded: boolean,
      initialProblemSeqs: number[],
      initialMinClearance: number | null,
    ) => {
      clearCheckTimer();
      if (samples.length === 0 || startIdx >= samples.length) {
        setCheckState({
          status: initialProblemSeqs.length > 0 ? 'idle' : 'safe',
          samples,
          currentIndex: samples.length - 1,
          hazard: null,
          problemSeqs: initialProblemSeqs,
          minClearanceM: initialMinClearance,
          buildingsLoaded,
          alertDismissed: false,
        });
        return;
      }

      // Pace the visual sweep along the route to ~2.4s so progress is clearly legible on the map
      const stepMs = Math.max(18, Math.min(55, Math.round(2400 / Math.max(1, samples.length))));
      let idx = startIdx;
      let minClear = initialMinClearance;
      const problems = [...initialProblemSeqs];

      const tick = () => {
        if (runId !== checkRunIdRef.current) return;
        const sample = samples[idx];
        if (!sample) return;

        if (sample.clearanceM !== null) {
          minClear = minClear === null ? sample.clearanceM : Math.min(minClear, sample.clearanceM);
        }

        if (sample.isHazard) {
          if (!problems.includes(sample.problemSeq)) {
            problems.push(sample.problemSeq);
          }
          clearCheckTimer();
          setCheckState({
            status: 'hazard',
            samples,
            currentIndex: idx,
            hazard: sample,
            problemSeqs: problems,
            minClearanceM: minClear,
            buildingsLoaded,
            alertDismissed: false,
          });
          setSelectedSeq(sample.problemSeq);
          mapHandleRef.current?.focusPoint(sample.problemLat, sample.problemLon, 16);
          try {
            navigator.vibrate?.([120, 60, 120]);
          } catch {
            // Ignore vibration unsupported
          }
          return;
        }

        if (idx >= samples.length - 1) {
          clearCheckTimer();
          setCheckState({
            status: problems.length > 0 ? 'hazard' : 'safe',
            samples,
            currentIndex: idx,
            hazard: null,
            problemSeqs: problems,
            minClearanceM: minClear,
            buildingsLoaded,
            alertDismissed: problems.length > 0,
          });
          return;
        }

        setCheckState({
          status: 'scanning',
          samples,
          currentIndex: idx,
          hazard: null,
          problemSeqs: problems,
          minClearanceM: minClear,
          buildingsLoaded,
          alertDismissed: false,
        });
        idx++;
        checkTimerRef.current = window.setTimeout(tick, stepMs);
      };

      tick();
    },
    [clearCheckTimer, setSelectedSeq],
  );

  const startCollisionCheck = useCallback(async () => {
    setMarginPopoverOpen(false);
    setLanPopoverOpen(false);
    setRcPopoverOpen(false);

    const currentItems = useMissionStore.getState().missionItems;
    const currentHome = useMissionStore.getState().homePosition;
    const marginM = useTouchMissionStore.getState().safetyMarginM;

    if (buildRouteSamples(currentItems).length === 0) {
      showNotice(s.checkNeedWaypoints, 'info');
      return;
    }

    const runId = ++checkRunIdRef.current;
    clearCheckTimer();
    mapHandleRef.current?.fitMission();

    setCheckState({
      status: 'loading',
      samples: [],
      currentIndex: -1,
      hazard: null,
      problemSeqs: [],
      minClearanceM: null,
      buildingsLoaded: false,
      alertDismissed: false,
    });

    const surface = await loadTouchCollisionSurface(currentItems, currentHome);
    if (runId !== checkRunIdRef.current) return;

    if (surface.elevationSource === 'unavailable') {
      resetCollisionCheck();
      showNotice(s.checkElevationUnavailable, 'err');
      return;
    }

    const evaluated = evaluateRouteCollisions(currentItems, currentHome, surface, marginM);
    if (runId !== checkRunIdRef.current) return;
    if (evaluated.length === 0) {
      resetCollisionCheck();
      return;
    }

    runProgressiveScan(evaluated, 0, runId, surface.buildingsLoaded, [], null);
  }, [clearCheckTimer, resetCollisionCheck, runProgressiveScan, s.checkElevationUnavailable, s.checkNeedWaypoints, showNotice]);

  const handleContinueCheck = useCallback(() => {
    if (checkState.status !== 'hazard' || !checkState.hazard) return;
    const { samples, currentIndex, hazard, problemSeqs, minClearanceM, buildingsLoaded } = checkState;
    const runId = ++checkRunIdRef.current;

    // Advance past contiguous hazard samples belonging to the same waypoint so we find the next distinct risk
    let nextIdx = currentIndex + 1;
    while (
      nextIdx < samples.length &&
      samples[nextIdx]!.isHazard &&
      samples[nextIdx]!.problemSeq === hazard.problemSeq
    ) {
      nextIdx++;
    }

    if (nextIdx >= samples.length) {
      setCheckState((prev) => ({
        ...prev,
        currentIndex: samples.length - 1,
        alertDismissed: true,
      }));
      return;
    }

    runProgressiveScan(samples, nextIdx, runId, buildingsLoaded, problemSeqs, minClearanceM);
  }, [checkState, runProgressiveScan]);

  const handleAutoRaiseHazard = useCallback(() => {
    const hazard = checkState.hazard;
    if (!hazard || hazard.recommendedAlt === null) return;
    recheckAfterRaiseRef.current = {
      seq: hazard.problemSeq,
      targetAlt: hazard.recommendedAlt,
      expiresAt: Date.now() + 3000,
    };
    doUpdateWaypoint(hazard.problemSeq, { altitude: hazard.recommendedAlt });
    setSelectedSeq(hazard.problemSeq);
  }, [checkState.hazard, doUpdateWaypoint, setSelectedSeq]);

  // Invalidate stale check overlays if mission geometry/altitudes change; auto re-check after one-tap raise
  const missionGeometrySignature = useMemo(
    () =>
      missionItems
        .map((w) => `${w.seq}:${w.command}:${w.frame}:${w.latitude.toFixed(6)}:${w.longitude.toFixed(6)}:${w.altitude}`)
        .join('|'),
    [missionItems],
  );
  const prevMissionSigRef = useRef(missionGeometrySignature);

  useEffect(() => {
    if (prevMissionSigRef.current === missionGeometrySignature) return;
    prevMissionSigRef.current = missionGeometrySignature;

    const pending = recheckAfterRaiseRef.current;
    if (pending) {
      const updated = missionItems.find((w) => w.seq === pending.seq);
      if (updated && Math.round(updated.altitude) === Math.round(pending.targetAlt)) {
        recheckAfterRaiseRef.current = null;
        void startCollisionCheck();
        return;
      }
      if (Date.now() > pending.expiresAt) {
        recheckAfterRaiseRef.current = null;
      }
    }

    if (checkState.status !== 'idle') {
      resetCollisionCheck();
    }
  }, [missionGeometrySignature, missionItems, checkState.status, resetCollisionCheck, startCollisionCheck]);

  // Build map overlay payload from collision check progress
  const collisionOverlay = useMemo<TouchCollisionMapOverlay | null>(() => {
    if (checkState.status === 'idle' || checkState.samples.length === 0 || checkState.currentIndex < 0) {
      return null;
    }
    const upto = checkState.samples.slice(0, checkState.currentIndex + 1);
    const checkedCoords: Array<[number, number]> = upto.map((p) => [p.lon, p.lat]);
    const hazardSegments: Array<Array<[number, number]>> = [];
    const hazardPoints: Array<[number, number]> = [];
    let currentSeg: Array<[number, number]> = [];

    for (let i = 0; i < upto.length; i++) {
      const pt = upto[i]!;
      if (pt.isHazard) {
        hazardPoints.push([pt.lon, pt.lat]);
        if (currentSeg.length === 0 && i > 0) {
          const prev = upto[i - 1]!;
          currentSeg.push([prev.lon, prev.lat]);
        }
        currentSeg.push([pt.lon, pt.lat]);
      } else if (currentSeg.length > 0) {
        if (currentSeg.length >= 2) hazardSegments.push(currentSeg);
        currentSeg = [];
      }
    }
    if (currentSeg.length >= 2) hazardSegments.push(currentSeg);

    const activeSample = checkState.samples[checkState.currentIndex];
    const showProbe = (checkState.status === 'scanning' || checkState.status === 'hazard') && activeSample;
    const probe = showProbe
      ? {
          lat: activeSample.lat,
          lon: activeSample.lon,
          progressPct: Math.round(activeSample.progress * 100),
          legLabel: s.checkHazardSegment(activeSample.fromDisplayNum, activeSample.toDisplayNum),
          clearanceText:
            activeSample.clearanceM !== null
              ? activeSample.isHazard
                ? s.checkProbeDanger(activeSample.clearanceM)
                : s.checkProbeClearance(activeSample.clearanceM)
              : null,
          isHazard: activeSample.isHazard,
        }
      : null;

    return {
      status: checkState.status,
      checkedCoords,
      hazardSegments,
      hazardPoints,
      probe,
      problemSeqs: checkState.problemSeqs,
      activeProblemSeq: checkState.status === 'hazard' ? (checkState.hazard?.problemSeq ?? null) : null,
    };
  }, [checkState, s]);

  const isCheckingActive = checkState.status === 'loading' || checkState.status === 'scanning';
  const activeScanSample =
    checkState.currentIndex >= 0 ? checkState.samples[checkState.currentIndex] ?? null : null;
  const activeScanPct = activeScanSample ? Math.round(activeScanSample.progress * 100) : 0;

  const isUploading = isLoading && progress?.operation === 'upload';
  const isDownloading = isLoading && progress?.operation === 'download';

  const shortCmdLabels = useMemo(
    () => ({
      wp: s.cmdWp,
      spline: s.cmdSpline,
      loiter: s.cmdLoiter,
      takeoff: s.cmdTakeoff,
      land: s.cmdLand,
      rtl: s.cmdRtl,
    }),
    [s],
  );

  const toolButtons: Array<{ id: TouchTool; label: string; icon: JSX.Element }> = [
    { id: 'pan', label: s.toolPan, icon: <Hand className="w-5 h-5" /> },
    { id: 'tap-add', label: s.toolTapAdd, icon: <MapPinPlus className="w-5 h-5" /> },
    { id: 'draw-path', label: s.toolDrawPath, icon: <Pencil className="w-5 h-5" /> },
    { id: 'crosshair', label: s.toolCrosshair, icon: <Crosshair className="w-5 h-5" /> },
  ];

  const layerLabel = s.layerNames[activeLayer] ?? activeLayer;

  return (
    <div
      ref={rootRef}
      style={{ touchAction: 'none', height: '100dvh' }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed inset-0 z-[1500] bg-[#0a0a0f] text-white select-none overflow-hidden"
    >
      {/* Full-bleed WebGL Touch Map */}
      <TouchMissionMap
        ref={mapHandleRef}
        items={missionItems}
        homePosition={homePosition}
        selectedSeq={selectedSeq}
        currentSeq={currentSeq}
        tool={tool}
        layerKey={activeLayer}
        draftStroke={draftStroke}
        draftSimplified={draftSimplified}
        collisionOverlay={collisionOverlay}
        onBearingChange={setBearingDeg}
        onTapAdd={handleTapAdd}
        onSelectWaypoint={setSelectedSeq}
        onMoveWaypoint={handleMoveWaypoint}
        onCompleteStroke={(pts) => setDraftStroke(pts)}
      />

      {/* Crosshair Reticle when tool === 'crosshair' */}
      {tool === 'crosshair' && draftStroke === null && (
        <div className="pointer-events-none fixed inset-0 z-20 flex items-center justify-center">
          <div className="relative w-14 h-14 flex items-center justify-center">
            <div className="absolute inset-0 rounded-full border-2 border-rose-400/80 shadow-[0_0_16px_rgba(244,63,94,0.45)]" />
            <div className="w-6 h-0.5 bg-rose-400" />
            <div className="absolute w-0.5 h-6 bg-rose-400" />
            <div className="w-2 h-2 rounded-full bg-white border border-rose-500" />
          </div>
        </div>
      )}

      {/* Top Floating Pill Bar (Safe-Area aware for iPhone notch / Dynamic Island & Android) */}
      <div
        className="pointer-events-none fixed inset-x-0 z-30 flex items-center justify-between gap-2"
        style={{
          top: 'calc(0.5rem + env(safe-area-inset-top, 0px))',
          paddingLeft: 'calc(0.75rem + env(safe-area-inset-left, 0px))',
          paddingRight: 'calc(0.75rem + env(safe-area-inset-right, 0px))',
        }}
      >
        {/* Left: Telemetry & Mission Status Pill */}
        <div className="pointer-events-auto flex items-center gap-2.5 px-3.5 py-2 rounded-full bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-xl text-xs min-w-0">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              connectionState.isConnected ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]' : 'bg-slate-500'
            }`}
          />
          <span className="font-semibold truncate">
            {connectionState.isConnected ? flight.mode || s.connectedLabel : s.disconnectedLabel}
          </span>
          {connectionState.isConnected && (
            <>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  flight.armed ? 'bg-rose-500/25 text-rose-300 border border-rose-400/40' : 'bg-white/10 text-slate-300'
                }`}
              >
                {flight.armed ? s.armedLabel : s.disarmedLabel}
              </span>
              <span className="text-slate-300 tabular-nums hidden sm:inline">
                {/* i18n-exempt */}
                {`${Math.round(battery.remaining)}%`}
              </span>
              <span className="text-slate-300 tabular-nums hidden md:inline">
                {/* i18n-exempt */}
                {`GPS ${gps.satellites}`}
              </span>
            </>
          )}
          <div className="w-px h-4 bg-white/15 shrink-0" />
          <span className="text-sky-300 font-medium tabular-nums truncate">
            {s.statsSummary(missionItems.length, totalDistM, estTimeS)}
          </span>
        </div>

        {/* Right: 3D Collision Check + Safety Margin, Map Layer, Download, Wi-Fi, Exit */}
        <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Split 3D Collision Check Button + Adjustable Safety Margin (default 15m) */}
          <div className="relative flex items-center rounded-full bg-slate-950/85 border border-white/15 backdrop-blur-md shadow-lg">
            <button
              type="button"
              onClick={() => {
                if (isCheckingActive) resetCollisionCheck();
                else void startCollisionCheck();
              }}
              style={{ touchAction: 'manipulation' }}
              className={`h-10 pl-3 pr-2.5 rounded-l-full text-xs font-semibold active:scale-95 transition flex items-center gap-1.5 ${
                isCheckingActive
                  ? 'bg-sky-500/25 text-sky-200'
                  : checkState.status === 'hazard'
                  ? 'bg-rose-500/25 text-rose-200 hover:bg-rose-500/35'
                  : checkState.status === 'safe'
                  ? 'bg-emerald-500/25 text-emerald-200 hover:bg-emerald-500/35'
                  : 'text-slate-100 hover:bg-white/10'
              }`}
              aria-label={s.checkButton}
            >
              {isCheckingActive ? (
                <Loader2 className="w-4 h-4 text-sky-300 animate-spin" />
              ) : checkState.status === 'hazard' ? (
                <ShieldAlert className="w-4 h-4 text-rose-400" />
              ) : (
                <ShieldCheck
                  className={`w-4 h-4 ${
                    checkState.status === 'safe' ? 'text-emerald-400' : 'text-emerald-300'
                  }`}
                />
              )}
              <span className="tabular-nums">
                {isCheckingActive
                  ? checkState.status === 'scanning'
                    ? `${activeScanPct}%`
                    : s.checkStop
                  : s.checkButton}
              </span>
            </button>

            <div className="w-px h-5 bg-white/15" />

            <button
              type="button"
              onClick={() => {
                setLanPopoverOpen(false);
                setRcPopoverOpen(false);
                setMarginPopoverOpen((v) => !v);
              }}
              style={{ touchAction: 'manipulation' }}
              className={`h-10 pl-2 pr-2.5 rounded-r-full text-[11px] font-bold tabular-nums active:scale-95 transition flex items-center gap-1 ${
                marginPopoverOpen
                  ? 'bg-sky-500/25 text-sky-200'
                  : 'text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
              aria-label={s.checkSafetyMargin}
            >
              <SlidersHorizontal className="w-3 h-3 text-sky-400" />
              <span>
                {/* i18n-exempt */}
                {`${safetyMarginM}m`}
              </span>
            </button>

            {marginPopoverOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMarginPopoverOpen(false)} />
                <div
                  className="absolute right-0 top-12 z-50 w-[min(300px,calc(100vw-2rem))] rounded-2xl bg-slate-950/95 border border-white/20 backdrop-blur-xl shadow-2xl p-3.5 flex flex-col gap-3 text-left"
                  style={{ touchAction: 'manipulation' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-bold text-white flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-emerald-400" />
                      <span>{s.checkSafetyMarginTitle}</span>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-xs font-bold tabular-nums">
                      {/* i18n-exempt */}
                      {`${safetyMarginM}m`}
                    </span>
                  </div>

                  <p className="text-[11px] text-slate-400 leading-relaxed">{s.checkSafetyMarginDesc}</p>

                  {/* Zero-keyboard steppers */}
                  <div className="flex items-center justify-between gap-1 bg-white/5 p-1 rounded-xl border border-white/10">
                    {[-10, -5, -1].map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setSafetyMarginM(safetyMarginM + d)}
                        style={{ touchAction: 'manipulation' }}
                        className="flex-1 h-9 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white active:scale-95"
                      >
                        {d}
                      </button>
                    ))}
                    {[1, 5, 10].map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setSafetyMarginM(safetyMarginM + d)}
                        style={{ touchAction: 'manipulation' }}
                        className="flex-1 h-9 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white active:scale-95"
                      >
                        {/* i18n-exempt */}
                        {`+${d}`}
                      </button>
                    ))}
                  </div>

                  {/* Quick presets */}
                  <div className="grid grid-cols-4 gap-1.5">
                    {[10, 15, 25, 50].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setSafetyMarginM(preset)}
                        style={{ touchAction: 'manipulation' }}
                        className={`h-8 rounded-xl text-xs font-semibold tabular-nums border active:scale-95 transition ${
                          safetyMarginM === preset
                            ? 'bg-emerald-500 border-emerald-300 text-slate-950'
                            : 'bg-white/5 border-white/10 text-slate-200 hover:bg-white/15'
                        }`}
                      >
                        {/* i18n-exempt */}
                        {`${preset}m`}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => void startCollisionCheck()}
                    style={{ touchAction: 'manipulation' }}
                    className="h-10 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold flex items-center justify-center gap-1.5 active:scale-95 transition"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>{s.checkRunNow}</span>
                  </button>
                </div>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={handleCycleLayer}
            style={{ touchAction: 'manipulation' }}
            className="h-10 px-3 rounded-full bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg text-xs font-medium text-slate-100 hover:bg-slate-900 active:scale-95 transition flex items-center gap-1.5"
            aria-label={s.layerCycleTip}
          >
            <Layers className="w-4 h-4 text-sky-400" />
            <span className="hidden sm:inline">{layerLabel}</span>
          </button>

          {connectionState.isConnected && (
            <button
              type="button"
              disabled={isLoading}
              onClick={() => void handleDownload()}
              style={{ touchAction: 'manipulation' }}
              className="h-10 px-3 rounded-full bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg text-xs font-medium text-slate-100 hover:bg-slate-900 active:scale-95 transition flex items-center gap-1.5 disabled:opacity-50"
            >
              <Download className={`w-4 h-4 text-sky-400 ${isDownloading ? 'animate-bounce' : ''}`} />
              <span className="hidden sm:inline">{isDownloading ? s.downloading : s.downloadFc}</span>
            </button>
          )}

          {!standalonePreview && (
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setMarginPopoverOpen(false);
                  setLanPopoverOpen(false);
                  setRcControlError(null);
                  setRcPopoverOpen((v) => !v);
                }}
                style={{ touchAction: 'manipulation' }}
                className={`h-10 px-3 rounded-full border backdrop-blur-md shadow-lg text-xs font-medium active:scale-95 transition flex items-center gap-1.5 ${
                  rcVehicleControl
                    ? 'bg-amber-950/90 border-amber-400/60 text-amber-200'
                    : rcEnabled && rcConnected
                    ? 'bg-emerald-950/90 border-emerald-400/50 text-emerald-200'
                    : rcEnabled
                    ? 'bg-slate-950/80 border-sky-400/40 text-sky-200 hover:bg-slate-900'
                    : 'bg-slate-950/80 border-white/15 text-slate-300 hover:bg-slate-900'
                }`}
                aria-label={s.rcTitle}
              >
                <Gamepad2
                  className={`w-4 h-4 ${
                    rcVehicleControl
                      ? 'text-amber-400'
                      : rcEnabled && rcConnected
                      ? 'text-emerald-400'
                      : 'text-slate-400'
                  }`}
                />
                <span className="hidden sm:inline">{s.rcButton}</span>
              </button>

              {rcPopoverOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setRcPopoverOpen(false)} />
                  <div
                    className="absolute right-0 top-12 z-50 w-[min(340px,calc(100vw-2rem))] max-h-[calc(100vh-5rem)] overflow-y-auto rounded-2xl bg-slate-950/95 border border-white/20 backdrop-blur-xl shadow-2xl p-4 flex flex-col gap-3 text-left"
                    style={{ touchAction: 'pan-y' }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-white flex items-center gap-1.5">
                          <Gamepad2 className="w-4 h-4 text-sky-400 shrink-0" />
                          <span className="truncate">{s.rcTitle}</span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">{s.rcSubtitle}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => (rcEnabled ? rcDisable() : rcEnable())}
                        style={{ touchAction: 'manipulation' }}
                        className={`shrink-0 h-8 px-3 rounded-full text-xs font-bold border active:scale-95 transition ${
                          rcEnabled
                            ? 'bg-emerald-500 border-emerald-300 text-slate-950'
                            : 'bg-white/10 border-white/15 text-slate-300 hover:bg-white/20'
                        }`}
                      >
                        {rcEnabled ? s.rcInputOn : s.rcInputOff}
                      </button>
                    </div>

                    {rcEnabled && (
                      <div
                        className={`px-2.5 py-1.5 rounded-xl border text-[11px] truncate ${
                          rcConnected
                            ? 'bg-emerald-500/10 border-emerald-400/35 text-emerald-200'
                            : 'bg-white/5 border-white/10 text-slate-300'
                        }`}
                      >
                        {rcConnected ? s.rcConnected(rcDeviceName) : s.rcWaiting}
                      </div>
                    )}

                    {/* Connected Controller Picker (auto-detected by Beta 1.3 Controllers engine) */}
                    {rcDevices.length > 0 && (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-[11px] font-semibold text-slate-300">{s.rcDeviceLabel}</span>
                        <div className="flex flex-wrap gap-1.5">
                          {rcDevices.map((dev) => (
                            <button
                              key={dev.key}
                              type="button"
                              onClick={() => rcPickController(dev.key)}
                              style={{ touchAction: 'manipulation' }}
                              className={`h-8 px-2.5 rounded-xl border text-[11px] font-semibold truncate max-w-full active:scale-95 transition ${
                                rcActiveDevice?.key === dev.key
                                  ? 'bg-sky-500 border-sky-300 text-slate-950'
                                  : 'bg-white/5 border-white/10 text-slate-200 hover:bg-white/15'
                              }`}
                              title={dev.name}
                            >
                              {dev.name}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* DJI Stick Mode Switch (Mode 2 美國手 / Mode 1 日本手) */}
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[11px] font-semibold text-slate-300">{s.rcStickModeLabel}</span>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            [2, s.rcMode2],
                            [1, s.rcMode1],
                          ] as Array<[StickMode, string]>
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => rcSetStickMode(mode)}
                            disabled={!rcActiveDevice}
                            style={{ touchAction: 'manipulation' }}
                            className={`h-9 px-2.5 rounded-xl border text-xs font-bold active:scale-95 transition disabled:opacity-45 ${
                              rcStickMode === mode
                                ? 'bg-emerald-500 border-emerald-300 text-slate-950'
                                : 'bg-white/5 border-white/10 text-slate-200 hover:bg-white/15'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-white/5 border border-white/10 p-2 text-[11px]">
                        <div>
                          <div className="text-[10px] text-slate-400">{s.rcLeftStick}</div>
                          <div className="font-semibold text-white">
                            {rcStickMode === 1 ? s.rcMode1Left : s.rcMode2Left}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-400">{s.rcRightStick}</div>
                          <div className="font-semibold text-white">
                            {rcStickMode === 1 ? s.rcMode1Right : s.rcMode2Right}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Live 4-channel mini PWM bars */}
                    {rcEnabled && (
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            [s.rcThrottle, rcChannels[rcFunctions.throttle - 1] ?? 1500],
                            [s.rcYaw, rcChannels[rcFunctions.yaw - 1] ?? 1500],
                            [s.rcPitch, rcChannels[rcFunctions.pitch - 1] ?? 1500],
                            [s.rcRoll, rcChannels[rcFunctions.roll - 1] ?? 1500],
                          ] as Array<[string, number]>
                        ).map(([label, pwm]) => {
                          const pct = Math.max(0, Math.min(100, ((pwm - 1000) / 1000) * 100));
                          return (
                            <div key={label} className="rounded-xl bg-white/5 border border-white/10 px-2 py-1.5">
                              <div className="flex items-center justify-between text-[10px] text-slate-300 mb-1">
                                <span>{label}</span>
                                <span className="font-mono tabular-nums text-white">{pwm}</span>
                              </div>
                              <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                                <div className="h-full bg-sky-400" style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Device-specific setup tip */}
                    {rcDetectedKind === 'xbox' && (
                      <p className="text-[11px] text-slate-400 leading-relaxed">{s.rcHintXbox}</p>
                    )}
                    {rcDetectedKind === 'steamdeck' && (
                      <p className="text-[11px] text-slate-400 leading-relaxed">{s.rcHintSteamDeck}</p>
                    )}

                    {/* Vehicle RC Control handover CTA */}
                    {mavlinkConnected && rcEnabled && rcConnected && (
                      <div className="pt-2 border-t border-white/10 flex flex-col gap-1.5">
                        {!rcVehicleControl && !handoverCheck.ok && handoverCheck.problems.length > 0 && (
                          <div className="text-[11px] text-amber-300 leading-snug">
                            {handoverCheck.problems[0]}
                          </div>
                        )}
                        {rcControlError && (
                          <div className="text-[11px] text-rose-300 leading-snug">{rcControlError}</div>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (rcVehicleControl) {
                              rcDisableVehicleControl();
                              setRcControlError(null);
                              return;
                            }
                            if (!handoverCheck.ok) {
                              setRcControlError(handoverCheck.problems.join(' · '));
                              return;
                            }
                            const res = rcEnableVehicleControl();
                            setRcControlError(res.ok ? null : (res.reason ?? null));
                          }}
                          style={{ touchAction: 'manipulation' }}
                          className={`h-10 rounded-xl text-xs font-bold active:scale-95 transition ${
                            rcVehicleControl
                              ? 'bg-rose-500/25 border border-rose-400/50 text-rose-100'
                              : 'bg-amber-400 hover:bg-amber-300 text-slate-950'
                          }`}
                        >
                          {rcVehicleControl
                            ? `${s.rcReleaseControl} · ${s.rcControllingFps(rcVehicleFps)}`
                            : s.rcTakeControl}
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {!standalonePreview && (
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setMarginPopoverOpen(false);
                  setRcPopoverOpen(false);
                  setLanPopoverOpen((v) => !v);
                }}
                style={{ touchAction: 'manipulation' }}
                className={`h-10 px-3 rounded-full border backdrop-blur-md shadow-lg text-xs font-medium active:scale-95 transition flex items-center gap-1.5 ${
                  hostLanStatus.clientCount > 0
                    ? 'bg-emerald-950/90 border-emerald-400/50 text-emerald-200'
                    : hostLanStatus.running
                    ? 'bg-slate-950/80 border-sky-400/40 text-sky-200 hover:bg-slate-900'
                    : 'bg-slate-950/80 border-white/15 text-slate-300 hover:bg-slate-900'
                }`}
              >
                <Wifi className={`w-4 h-4 ${hostLanStatus.running ? 'text-emerald-400' : 'text-slate-400'}`} />
                <span className="hidden sm:inline">{s.lanButton}</span>
                {hostLanStatus.clientCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-emerald-500 text-slate-950 text-[10px] font-bold tabular-nums leading-none">
                    {hostLanStatus.clientCount}
                  </span>
                )}
              </button>

              {lanPopoverOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setLanPopoverOpen(false)} />
                  <div
                    className="absolute right-0 top-12 z-50 w-[min(340px,calc(100vw-2rem))] max-h-[calc(100vh-5rem)] overflow-y-auto rounded-2xl bg-slate-950/95 border border-white/20 backdrop-blur-xl shadow-2xl p-4 flex flex-col gap-3 text-left"
                    style={{ touchAction: 'pan-y' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-bold text-white">{s.lanTitle}</div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${
                          hostLanStatus.running
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                            : 'bg-white/10 text-slate-400'
                        }`}
                      >
                        {hostLanStatus.running ? s.lanRunning : s.lanStopped}
                      </span>
                    </div>

                    {hostLanStatus.running && activeLanUrl && (
                      <div className="flex flex-col items-center gap-2 py-1">
                        <QrCodeSvg value={activeLanUrl} label={s.lanScanHint} />
                        <p className="text-[11px] text-slate-300 text-center">{s.lanScanHint}</p>
                      </div>
                    )}

                    <p className="text-xs text-slate-400 leading-relaxed">{s.lanDesc}</p>

                    {hostLanStatus.running && hostLanStatus.urls.length > 0 && (
                      <div className="flex flex-col gap-1.5">
                        {hostLanStatus.urls.map((url) => {
                          const isCurrent = url === activeLanUrl;
                          return (
                            <div
                              key={url}
                              onClick={() => setSelectedLanUrl(url)}
                              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border cursor-pointer transition ${
                                isCurrent
                                  ? 'bg-sky-500/15 border-sky-400/50'
                                  : 'bg-white/5 border-white/10 hover:bg-white/10'
                              }`}
                            >
                              <span className="font-mono text-xs text-sky-300 truncate select-text">{url}</span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleCopyUrl(url);
                                }}
                                style={{ touchAction: 'manipulation' }}
                                className="shrink-0 h-8 px-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium text-white flex items-center gap-1 active:scale-95"
                              >
                                {copiedUrl === url ? (
                                  <>
                                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                                    <span>{s.lanCopied}</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" />
                                    <span>{s.lanCopy}</span>
                                  </>
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/10">
                      <span className="text-xs text-slate-300">{s.lanClients(hostLanStatus.clientCount)}</span>
                      <button
                        type="button"
                        onClick={() => void handleToggleLanServer()}
                        style={{ touchAction: 'manipulation' }}
                        className={`h-9 px-3.5 rounded-xl text-xs font-semibold active:scale-95 transition ${
                          hostLanStatus.running
                            ? 'bg-rose-500/20 border border-rose-400/40 text-rose-200'
                            : 'bg-emerald-500 text-slate-950'
                        }`}
                      >
                        {hostLanStatus.running ? s.lanStop : s.lanStart}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {!standalonePreview && (
            <button
              type="button"
              onClick={close}
              style={{ touchAction: 'manipulation' }}
              className="h-10 px-3.5 rounded-full bg-slate-900/90 border border-white/20 backdrop-blur-md shadow-lg text-xs font-semibold text-white hover:bg-slate-800 active:scale-95 transition flex items-center gap-1.5"
            >
              <X className="w-4 h-4" />
              <span>{s.exitTouchMode}</span>
            </button>
          )}
        </div>
      </div>

      {/* Mode Hint / Standalone Preview / Toast Banner */}
      <div
        className="pointer-events-none fixed inset-x-4 z-30 flex flex-col items-center gap-1"
        style={{ top: 'calc(3.5rem + env(safe-area-inset-top, 0px))' }}
      >
        {standalonePreview && (!isPhoneLandscape || remoteLinkState !== 'connected') && (
          <div
            className={`px-3 py-1 rounded-full border backdrop-blur text-[11px] shadow flex items-center gap-1.5 ${
              remoteLinkState === 'connected'
                ? 'bg-emerald-950/85 border-emerald-400/50 text-emerald-200'
                : remoteLinkState === 'connecting'
                ? 'bg-amber-950/85 border-amber-400/40 text-amber-200'
                : 'bg-indigo-950/85 border-indigo-400/40 text-indigo-200'
            }`}
          >
            <Wifi className="w-3.5 h-3.5" />
            <span className="truncate max-w-[75vw]">
              {remoteLinkState === 'connected'
                ? s.lanRemoteConnected(remoteHostAddr)
                : remoteLinkState === 'connecting'
                ? s.lanRemoteConnecting
                : s.lanRemoteOffline}
            </span>
          </div>
        )}
        {/* 3D Collision Check Live Progress HUD / Alert Card / All-Clear Banner */}
        {isCheckingActive && (
          <div className="pointer-events-auto w-full max-w-md rounded-2xl bg-slate-950/92 border border-sky-400/50 backdrop-blur-xl shadow-2xl px-3.5 py-2.5 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <Loader2 className="w-4 h-4 text-sky-400 animate-spin shrink-0" />
                <span className="font-semibold text-sky-100 truncate">
                  {checkState.status === 'loading'
                    ? s.checkLoadingTerrain
                    : s.checkScanningProgress(
                        activeScanSample
                          ? s.checkHazardSegment(activeScanSample.fromDisplayNum, activeScanSample.toDisplayNum)
                          : '',
                        activeScanPct,
                        safetyMarginM,
                      )}
                </span>
              </div>
              <button
                type="button"
                onClick={resetCollisionCheck}
                style={{ touchAction: 'manipulation' }}
                className="shrink-0 h-7 px-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-slate-200 flex items-center gap-1 active:scale-95"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>{s.checkStop}</span>
              </button>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-150 ${
                  checkState.status === 'loading'
                    ? 'w-1/3 bg-sky-400 animate-pulse'
                    : 'bg-emerald-400'
                }`}
                style={checkState.status === 'scanning' ? { width: `${Math.max(4, activeScanPct)}%` } : undefined}
              />
            </div>
          </div>
        )}

        {checkState.status === 'hazard' && checkState.hazard && !checkState.alertDismissed && (
          <div
            role="alert"
            className="pointer-events-auto w-full max-w-lg rounded-2xl bg-rose-950/95 border-2 border-rose-400/80 backdrop-blur-xl shadow-2xl shadow-rose-950/80 p-3.5 flex flex-col gap-2.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-rose-500/25 border border-rose-400/50 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5 text-rose-300" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-white leading-tight truncate">
                    {s.checkHazardTitle(checkState.hazard.problemDisplayNum)}
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <span className="px-1.5 py-0.5 rounded-md bg-rose-500/30 border border-rose-400/40 text-[10px] font-bold text-rose-100">
                      {checkState.hazard.hazardKind === 'building'
                        ? s.checkHazardKindBuilding
                        : s.checkHazardKindTerrain}
                    </span>
                    <span className="text-[11px] text-rose-200/90 tabular-nums">
                      {s.checkHazardSegment(checkState.hazard.fromDisplayNum, checkState.hazard.toDisplayNum)}
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCheckState((prev) => ({ ...prev, alertDismissed: true }))}
                style={{ touchAction: 'manipulation' }}
                className="w-8 h-8 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-rose-100 shrink-0 active:scale-95"
                aria-label={s.checkDismiss}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-black/30 border border-rose-400/25 p-2 text-[11px]">
              <div className="flex flex-col">
                <span className="text-rose-200/70 text-[10px]">{s.checkMetricFlightAlt}</span>
                <span className="font-bold text-white tabular-nums">
                  {/* i18n-exempt */}
                  {`${Math.round(checkState.hazard.flightAltMsl)}m`}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-rose-200/70 text-[10px]">{s.checkMetricObstacleTop}</span>
                <span className="font-bold text-amber-200 tabular-nums truncate">
                  {checkState.hazard.terrainMsl !== null
                    ? s.checkObstacleDetail(checkState.hazard.terrainMsl, checkState.hazard.buildingHeightM)
                    : '—'}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-rose-200/70 text-[10px]">{s.checkMetricClearance}</span>
                <span className="font-bold text-rose-300 tabular-nums">
                  {checkState.hazard.clearanceM !== null
                    ? s.checkClearanceVsMargin(checkState.hazard.clearanceM, safetyMarginM)
                    : '—'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {checkState.hazard.recommendedAlt !== null && (
                <button
                  type="button"
                  onClick={handleAutoRaiseHazard}
                  style={{ touchAction: 'manipulation' }}
                  className="flex-1 min-w-[160px] h-10 px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-bold shadow-lg active:scale-95 transition"
                >
                  {s.checkAutoRaise(
                    checkState.hazard.problemDisplayNum,
                    checkState.hazard.recommendedAlt,
                    checkState.hazard.deficitM,
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={handleContinueCheck}
                style={{ touchAction: 'manipulation' }}
                className="h-10 px-3 rounded-xl bg-white/15 hover:bg-white/25 border border-white/20 text-white text-xs font-semibold active:scale-95 transition"
              >
                {s.checkContinueScan}
              </button>
              <button
                type="button"
                onClick={() => setCheckState((prev) => ({ ...prev, alertDismissed: true }))}
                style={{ touchAction: 'manipulation' }}
                className="h-10 px-3 rounded-xl bg-rose-500/25 hover:bg-rose-500/35 border border-rose-300/40 text-rose-100 text-xs font-semibold active:scale-95 transition"
              >
                {s.checkEditWp}
              </button>
            </div>
          </div>
        )}

        {checkState.status === 'safe' && (
          <div className="pointer-events-auto w-full max-w-md rounded-2xl bg-emerald-950/92 border border-emerald-400/60 backdrop-blur-xl shadow-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-bold text-emerald-100">{s.checkPassTitle}</div>
                <div className="text-[11px] text-emerald-200/85 truncate">
                  {s.checkPassSummary(
                    checkState.minClearanceM ?? safetyMarginM,
                    safetyMarginM,
                    checkState.buildingsLoaded,
                  )}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void startCollisionCheck()}
                style={{ touchAction: 'manipulation' }}
                className="h-8 px-2.5 rounded-lg bg-emerald-500/25 hover:bg-emerald-500/35 border border-emerald-400/40 text-[11px] font-semibold text-emerald-100 active:scale-95"
              >
                {s.checkRecheck}
              </button>
              <button
                type="button"
                onClick={resetCollisionCheck}
                style={{ touchAction: 'manipulation' }}
                className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center text-emerald-100 active:scale-95"
                aria-label={s.checkDismiss}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {toast ? (
          <div
            className={`px-4 py-2 rounded-full border backdrop-blur-md shadow-xl text-xs font-semibold ${
              toast.tone === 'ok'
                ? 'bg-emerald-950/90 border-emerald-400/50 text-emerald-200'
                : toast.tone === 'err'
                ? 'bg-rose-950/90 border-rose-400/50 text-rose-200'
                : 'bg-slate-950/90 border-sky-400/40 text-sky-200'
            }`}
          >
            {toast.text}
          </div>
        ) : !isPhone && checkState.status === 'idle' ? (
          <div className="px-3 py-1 rounded-full bg-slate-950/65 border border-white/10 backdrop-blur text-[11px] text-slate-300">
            {tool === 'draw-path'
              ? s.drawHint
              : tool === 'crosshair'
              ? s.crosshairHint
              : s.tapAddHint}
          </div>
        ) : null}
      </div>

      {/* Left Thumb Rail:
          - tablet-handheld (Steam Deck / ROG Ally / iPad / Mac): full 54px vertical thumb rail
          - phone-landscape (iPhone / Android landscape): compact 2x3 icon grid (<=140px tall)
          - phone-portrait: hidden here and rendered as a bottom horizontal bar above the dock */}
      {!isPhonePortrait && (
        <div
          className={`fixed top-1/2 -translate-y-1/2 z-30 ${
            isPhoneLandscape ? 'grid grid-cols-2 gap-1.5' : 'flex flex-col gap-2'
          }`}
          style={{ left: 'calc(0.75rem + env(safe-area-inset-left, 0px))' }}
        >
          {toolButtons.map((btn) => {
            const active = tool === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => setTool(btn.id)}
                style={{ touchAction: 'manipulation' }}
                aria-label={btn.label}
                className={`${
                  isPhoneLandscape ? 'w-[42px] h-[42px] rounded-xl' : 'w-[54px] h-[54px] rounded-2xl gap-0.5'
                } border backdrop-blur-md shadow-lg flex flex-col items-center justify-center active:scale-95 transition ${
                  active
                    ? 'bg-sky-500 border-sky-300 text-slate-950 shadow-sky-500/30'
                    : 'bg-slate-950/80 border-white/15 text-slate-100 hover:bg-slate-900'
                }`}
              >
                {btn.icon}
                {!isPhoneLandscape && <span className="text-[10px] font-semibold leading-none">{btn.label}</span>}
              </button>
            );
          })}

          {!isPhoneLandscape && <div className="h-px w-8 mx-auto bg-white/15 my-0.5" />}

          <button
            type="button"
            disabled={!canUndo}
            onClick={doUndo}
            style={{ touchAction: 'manipulation' }}
            aria-label={s.undo}
            className={`${
              isPhoneLandscape ? 'w-[42px] h-[42px] rounded-xl' : 'w-[54px] h-[48px] rounded-2xl gap-0.5'
            } bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex flex-col items-center justify-center text-slate-100 active:scale-95 transition disabled:opacity-35`}
          >
            <Undo2 className="w-4 h-4" />
            {!isPhoneLandscape && <span className="text-[10px] font-medium leading-none">{s.undo}</span>}
          </button>

          <button
            type="button"
            disabled={!canRedo}
            onClick={doRedo}
            style={{ touchAction: 'manipulation' }}
            aria-label={s.redo}
            className={`${
              isPhoneLandscape ? 'w-[42px] h-[42px] rounded-xl' : 'w-[54px] h-[48px] rounded-2xl gap-0.5'
            } bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex flex-col items-center justify-center text-slate-100 active:scale-95 transition disabled:opacity-35`}
          >
            <Redo2 className="w-4 h-4" />
            {!isPhoneLandscape && <span className="text-[10px] font-medium leading-none">{s.redo}</span>}
          </button>
        </div>
      )}

      {/* Right Thumb Rail:
          - phone-portrait: pinned top-right below status bar (compact 44px icon stack, never overlaps dock)
          - phone-landscape: compact 2x3 icon grid on right edge
          - tablet-handheld: full 54px vertical thumb rail */}
      <div
        className={`fixed z-30 ${
          isPhonePortrait
            ? 'flex flex-col gap-1.5'
            : isPhoneLandscape
            ? 'top-1/2 -translate-y-1/2 grid grid-cols-2 gap-1.5'
            : 'top-1/2 -translate-y-1/2 flex flex-col gap-2'
        }`}
        style={{
          right: 'calc(0.75rem + env(safe-area-inset-right, 0px))',
          ...(isPhonePortrait ? { top: 'calc(5.25rem + env(safe-area-inset-top, 0px))' } : {}),
        }}
      >
        <button
          type="button"
          onClick={() => mapHandleRef.current?.resetNorth()}
          style={{ touchAction: 'manipulation' }}
          className={`${
            isPhone ? 'w-[42px] h-[42px] rounded-xl' : 'w-[54px] h-[50px] rounded-2xl gap-0.5'
          } bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex flex-col items-center justify-center text-slate-100 active:scale-95 transition`}
          aria-label={s.resetNorth}
        >
          <Compass
            className="w-5 h-5 text-sky-400 transition-transform"
            style={{ transform: `rotate(${-bearingDeg}deg)` }}
          />
          {!isPhone && <span className="text-[10px] font-medium leading-none">{s.resetNorth}</span>}
        </button>

        {isPhoneLandscape ? (
          <>
            <button
              type="button"
              onClick={() => mapHandleRef.current?.zoomIn()}
              style={{ touchAction: 'manipulation' }}
              className="w-[42px] h-[42px] rounded-xl bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex items-center justify-center text-white active:scale-95"
              aria-label={s.zoomIn}
            >
              <Plus className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => mapHandleRef.current?.zoomOut()}
              style={{ touchAction: 'manipulation' }}
              className="w-[42px] h-[42px] rounded-xl bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex items-center justify-center text-white active:scale-95"
              aria-label={s.zoomOut}
            >
              <Minus className="w-5 h-5" />
            </button>
          </>
        ) : (
          <div className={`flex flex-col overflow-hidden border border-white/15 bg-slate-950/80 backdrop-blur-md shadow-lg ${isPhonePortrait ? 'rounded-xl' : 'rounded-2xl'}`}>
            <button
              type="button"
              onClick={() => mapHandleRef.current?.zoomIn()}
              style={{ touchAction: 'manipulation' }}
              className={`${isPhonePortrait ? 'w-[42px] h-[38px]' : 'w-[54px] h-[46px]'} flex items-center justify-center text-white hover:bg-white/10 active:bg-white/20`}
              aria-label={s.zoomIn}
            >
              <Plus className="w-4 h-4" />
            </button>
            <div className="h-px bg-white/15" />
            <button
              type="button"
              onClick={() => mapHandleRef.current?.zoomOut()}
              style={{ touchAction: 'manipulation' }}
              className={`${isPhonePortrait ? 'w-[42px] h-[38px]' : 'w-[54px] h-[46px]'} flex items-center justify-center text-white hover:bg-white/10 active:bg-white/20`}
              aria-label={s.zoomOut}
            >
              <Minus className="w-4 h-4" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => mapHandleRef.current?.fitMission()}
          style={{ touchAction: 'manipulation' }}
          aria-label={s.fitMission}
          className={`${
            isPhone ? 'w-[42px] h-[42px] rounded-xl' : 'w-[54px] h-[48px] rounded-2xl gap-0.5'
          } bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex flex-col items-center justify-center text-slate-100 active:scale-95 transition`}
        >
          <Maximize2 className="w-4 h-4 text-emerald-400" />
          {!isPhone && <span className="text-[10px] font-medium leading-none">{s.fitMission}</span>}
        </button>

        <button
          type="button"
          onClick={() => mapHandleRef.current?.centerOnVehicle()}
          style={{ touchAction: 'manipulation' }}
          aria-label={s.centerVehicle}
          className={`${
            isPhone ? 'w-[42px] h-[42px] rounded-xl' : 'w-[54px] h-[48px] rounded-2xl gap-0.5'
          } bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex flex-col items-center justify-center text-slate-100 active:scale-95 transition`}
        >
          <Navigation className="w-4 h-4 text-sky-300" />
          {!isPhone && <span className="text-[10px] font-medium leading-none">{s.centerVehicle}</span>}
        </button>

        {missionItems.length > 0 && (
          <button
            type="button"
            onClick={handleAutoTakeoffRtl}
            style={{ touchAction: 'manipulation' }}
            aria-label={s.autoTakeoffRtl}
            className={`${
              isPhone ? 'w-[42px] h-[42px] rounded-xl' : 'w-[54px] h-[52px] rounded-2xl gap-0.5'
            } bg-amber-950/85 border border-amber-400/40 backdrop-blur-md shadow-lg flex flex-col items-center justify-center text-amber-200 active:scale-95 transition`}
          >
            <PlaneTakeoff className="w-4 h-4 text-amber-300" />
            {!isPhone && <span className="text-[10px] font-semibold leading-none">{s.autoTakeoffRtl}</span>}
          </button>
        )}
      </div>

      {/* Bottom Dock: Safe-Area aware + Phone Portrait horizontal tool strip + Collapsible dock */}
      <div
        className="pointer-events-none fixed inset-x-0 z-30 flex flex-col items-center gap-2"
        style={{
          bottom: 'calc(0.5rem + env(safe-area-inset-bottom, 0px))',
          paddingLeft: 'calc(0.75rem + env(safe-area-inset-left, 0px))',
          paddingRight: 'calc(0.75rem + env(safe-area-inset-right, 0px))',
        }}
      >
        {/* Phone Portrait Horizontal Tool Bar (single-hand thumb zone right above bottom dock) */}
        {isPhonePortrait && draftStroke === null && (
          <div className="pointer-events-auto flex items-center gap-1.5 px-2 py-1.5 rounded-2xl bg-slate-950/85 border border-white/15 backdrop-blur-xl shadow-xl">
            {toolButtons.map((btn) => {
              const active = tool === btn.id;
              return (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => setTool(btn.id)}
                  style={{ touchAction: 'manipulation' }}
                  className={`h-11 px-2.5 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold active:scale-95 transition ${
                    active ? 'bg-sky-500 text-slate-950' : 'text-slate-200 hover:bg-white/10'
                  }`}
                >
                  {btn.icon}
                  <span className="leading-none">{btn.label}</span>
                </button>
              );
            })}
            <div className="w-px h-7 bg-white/15 mx-0.5" />
            <button
              type="button"
              disabled={!canUndo}
              onClick={doUndo}
              style={{ touchAction: 'manipulation' }}
              aria-label={s.undo}
              className="w-10 h-11 rounded-xl flex items-center justify-center text-slate-200 disabled:opacity-30 active:scale-95"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!canRedo}
              onClick={doRedo}
              style={{ touchAction: 'manipulation' }}
              aria-label={s.redo}
              className="w-10 h-11 rounded-xl flex items-center justify-center text-slate-200 disabled:opacity-30 active:scale-95"
            >
              <Redo2 className="w-4 h-4" />
            </button>
          </div>
        )}
        {/* Drop at Center CTA when in Crosshair mode */}
        {tool === 'crosshair' && draftStroke === null && (
          <button
            type="button"
            onClick={handleDropAtCrosshair}
            style={{ touchAction: 'manipulation' }}
            className="pointer-events-auto h-12 px-6 rounded-full bg-rose-500 hover:bg-rose-400 text-white font-bold text-sm shadow-xl shadow-rose-900/50 border border-rose-300/50 active:scale-95 transition"
          >
            {s.addAtCrosshair(defaultAltitudeM)}
          </button>
        )}

        {draftStroke !== null && draftSimplified ? (
          /* Freehand Path Preview Panel */
          <div className="pointer-events-auto w-full max-w-2xl rounded-3xl bg-slate-950/90 border border-cyan-400/40 backdrop-blur-xl shadow-2xl p-3.5 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-bold text-cyan-300">
                {s.previewTitle(draftSimplified.length, draftDistanceM)}
              </div>
              <button
                type="button"
                disabled={!supportsSpline}
                onClick={() => setUseSplineForDraw(!useSplineForDraw)}
                style={{ touchAction: 'manipulation' }}
                className={`h-9 px-3.5 rounded-full text-xs font-semibold border transition disabled:opacity-45 disabled:cursor-not-allowed ${
                  effectiveSpline
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                    : 'bg-white/5 border-white/15 text-slate-300'
                }`}
              >
                {effectiveSpline ? s.splineOn : s.splineOff}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              {/* Density Pills */}
              <div className="flex items-center gap-1.5 bg-white/5 p-1 rounded-full border border-white/10">
                {(
                  [
                    ['sparse', s.densitySparse],
                    ['balanced', s.densityBalanced],
                    ['detailed', s.densityDetailed],
                  ] as Array<[DrawDensity, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDrawDensity(key)}
                    style={{ touchAction: 'manipulation' }}
                    className={`h-9 px-3.5 rounded-full text-xs font-semibold transition ${
                      drawDensity === key
                        ? 'bg-cyan-400 text-slate-950'
                        : 'text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Zero-keyboard altitude steppers */}
              <div className="flex items-center gap-1 bg-white/5 p-1 rounded-full border border-white/10">
                <button
                  type="button"
                  onClick={() => setDefaultAltitudeM(defaultAltitudeM - 10)}
                  style={{ touchAction: 'manipulation' }}
                  className="h-9 px-2.5 rounded-full text-xs font-semibold bg-white/10 active:scale-95"
                >
                  {/* i18n-exempt */}-10
                </button>
                <button
                  type="button"
                  onClick={() => setDefaultAltitudeM(defaultAltitudeM - 5)}
                  style={{ touchAction: 'manipulation' }}
                  className="h-9 px-2.5 rounded-full text-xs font-semibold bg-white/10 active:scale-95"
                >
                  {/* i18n-exempt */}-5
                </button>
                <span className="px-2.5 text-xs font-bold tabular-nums text-white">
                  {/* i18n-exempt */}
                  {`${defaultAltitudeM}m`}
                </span>
                <button
                  type="button"
                  onClick={() => setDefaultAltitudeM(defaultAltitudeM + 5)}
                  style={{ touchAction: 'manipulation' }}
                  className="h-9 px-2.5 rounded-full text-xs font-semibold bg-white/10 active:scale-95"
                >
                  {/* i18n-exempt */}+5
                </button>
                <button
                  type="button"
                  onClick={() => setDefaultAltitudeM(defaultAltitudeM + 10)}
                  style={{ touchAction: 'manipulation' }}
                  className="h-9 px-2.5 rounded-full text-xs font-semibold bg-white/10 active:scale-95"
                >
                  {/* i18n-exempt */}+10
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setDraftStroke(null)}
                style={{ touchAction: 'manipulation' }}
                className="flex-1 h-11 rounded-2xl bg-white/10 hover:bg-white/15 border border-white/15 text-sm font-semibold text-white flex items-center justify-center gap-2 active:scale-95 transition"
              >
                <RotateCcw className="w-4 h-4" />
                {s.redraw}
              </button>
              <button
                type="button"
                onClick={handleApplyDraftStroke}
                style={{ touchAction: 'manipulation' }}
                className="flex-[2] h-11 rounded-2xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-sm font-bold shadow-lg shadow-cyan-500/30 active:scale-95 transition"
              >
                {s.applyRoute}
              </button>
            </div>
          </div>
        ) : isPhone && dockCollapsed ? (
          /* Collapsed compact pill on phones to maximize map view */
          <button
            type="button"
            onClick={() => setDockCollapsed(false)}
            style={{ touchAction: 'manipulation' }}
            className="pointer-events-auto h-11 px-4 rounded-full bg-slate-950/90 border border-white/20 backdrop-blur-xl shadow-2xl flex items-center gap-2 text-xs font-semibold text-white active:scale-95 transition"
          >
            <ChevronUp className="w-4 h-4 text-sky-400" />
            <span>{s.expandDock}</span>
            <span className="px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-300 tabular-nums">
              {missionItems.length}
            </span>
          </button>
        ) : (
          /* Standard Touch Mission Dock */
          <div className={`pointer-events-auto w-full ${isPhoneLandscape ? 'max-w-xl' : 'max-w-3xl'} rounded-3xl bg-slate-950/85 border border-white/15 backdrop-blur-xl shadow-2xl p-2.5 sm:p-3 flex flex-col gap-2`}>
            {isPhone && (
              <button
                type="button"
                onClick={() => setDockCollapsed(true)}
                style={{ touchAction: 'manipulation' }}
                className="mx-auto -mt-1 px-4 py-0.5 rounded-full text-[10px] text-slate-400 hover:text-slate-200 flex items-center gap-1"
                aria-label={s.collapseDock}
              >
                <ChevronDown className="w-3.5 h-3.5" />
                <span>{s.collapseDock}</span>
              </button>
            )}
            {/* Selected Waypoint Inspector */}
            {selectedItem && (
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
                {/* Command Switcher Pills */}
                <div className="flex items-center gap-1 overflow-x-auto max-w-full" style={{ touchAction: 'pan-x' }}>
                  {(
                    [
                      [MAV_CMD.NAV_WAYPOINT, s.cmdWp, true],
                      [MAV_CMD.NAV_SPLINE_WAYPOINT, s.cmdSpline, supportsSpline],
                      [MAV_CMD.NAV_LOITER_UNLIM, s.cmdLoiter, true],
                      [MAV_CMD.NAV_TAKEOFF, s.cmdTakeoff, isAirVehicle],
                      [MAV_CMD.NAV_LAND, s.cmdLand, isAirVehicle],
                      [MAV_CMD.NAV_RETURN_TO_LAUNCH, s.cmdRtl, true],
                    ] as Array<[number, string, boolean]>
                  )
                    .filter(([, , enabled]) => enabled)
                    .map(([cmd, label]) => (
                    <button
                      key={cmd}
                      type="button"
                      onClick={() => handleChangeCommand(selectedItem, cmd)}
                      style={{ touchAction: 'manipulation' }}
                      className={`h-9 px-2.5 rounded-xl text-xs font-semibold shrink-0 transition ${
                        selectedItem.command === cmd
                          ? 'bg-sky-500 text-slate-950'
                          : 'bg-white/10 text-slate-200 hover:bg-white/15'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* Altitude steppers + Order + Delete */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  {selectedItem.command !== MAV_CMD.NAV_RETURN_TO_LAUNCH && (
                    <div className="flex items-center gap-1 bg-white/5 px-1.5 py-1 rounded-xl border border-white/10">
                      {[-10, -5, -1].map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => adjustSelectedAlt(d)}
                          style={{ touchAction: 'manipulation' }}
                          className="h-8 px-2 rounded-lg text-xs font-semibold bg-white/10 active:scale-95"
                        >
                          {d}
                        </button>
                      ))}
                      <span className="px-2 text-xs font-bold tabular-nums text-sky-300">
                        {/* i18n-exempt */}
                        {`${Math.round(selectedItem.altitude)}m`}
                      </span>
                      {[1, 5, 10].map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => adjustSelectedAlt(d)}
                          style={{ touchAction: 'manipulation' }}
                          className="h-8 px-2 rounded-lg text-xs font-semibold bg-white/10 active:scale-95"
                        >
                          {/* i18n-exempt */}
                          {`+${d}`}
                        </button>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={selectedItem.seq <= 0}
                    onClick={() => doReorderWaypoints(selectedItem.seq, selectedItem.seq - 1)}
                    style={{ touchAction: 'manipulation' }}
                    className="h-9 px-2.5 rounded-xl bg-white/10 text-slate-100 disabled:opacity-30 flex items-center gap-1 text-xs active:scale-95"
                    aria-label={s.moveEarlier}
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={selectedItem.seq >= missionItems.length - 1}
                    onClick={() => doReorderWaypoints(selectedItem.seq, selectedItem.seq + 1)}
                    style={{ touchAction: 'manipulation' }}
                    className="h-9 px-2.5 rounded-xl bg-white/10 text-slate-100 disabled:opacity-30 flex items-center gap-1 text-xs active:scale-95"
                    aria-label={s.moveLater}
                  >
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => doRemoveWaypoint(selectedItem.seq)}
                    style={{ touchAction: 'manipulation' }}
                    className="h-9 px-3 rounded-xl bg-rose-500/20 border border-rose-400/40 text-rose-200 flex items-center gap-1 text-xs font-semibold active:scale-95"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>{s.deleteWp}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Horizontal Scrollable Waypoint Carousel */}
            <div className="flex items-center gap-2">
              {/* Default Altitude Quick Pill */}
              <div className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-2xl bg-white/5 border border-white/10 h-11">
                <span className="text-[10px] text-slate-400 px-1">{s.defaultAltLabel}</span>
                <button
                  type="button"
                  onClick={() => setDefaultAltitudeM(defaultAltitudeM - 5)}
                  style={{ touchAction: 'manipulation' }}
                  className="w-7 h-7 rounded-lg bg-white/10 flex items-center justify-center active:scale-95"
                  aria-label={s.zoomOut}
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="text-xs font-bold tabular-nums px-1 text-white">
                  {/* i18n-exempt */}
                  {`${defaultAltitudeM}m`}
                </span>
                <button
                  type="button"
                  onClick={() => setDefaultAltitudeM(defaultAltitudeM + 5)}
                  style={{ touchAction: 'manipulation' }}
                  className="w-7 h-7 rounded-lg bg-white/10 flex items-center justify-center active:scale-95"
                  aria-label={s.zoomIn}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>

              <div
                className="flex-1 flex items-center gap-1.5 overflow-x-auto py-0.5"
                style={{ touchAction: 'pan-x' }}
              >
                {missionItems.length === 0 ? (
                  <div className="text-xs text-slate-400 px-2 truncate">{s.emptyMissionHint}</div>
                ) : (
                  missionItems.map((wp) => {
                    const isSel = wp.seq === selectedSeq;
                    const isProblemWp = checkState.problemSeqs.includes(wp.seq);
                    const locNum = locatedSeqNumbers.get(wp.seq);
                    const badge = cmdShortBadge(wp.command, shortCmdLabels);
                    return (
                      <button
                        key={wp.seq}
                        type="button"
                        onClick={() => setSelectedSeq(isSel ? null : wp.seq)}
                        style={{ touchAction: 'manipulation' }}
                        className={`shrink-0 h-11 px-3 rounded-2xl border flex items-center gap-1.5 text-xs font-semibold transition active:scale-95 ${
                          isProblemWp && isSel
                            ? 'bg-rose-500 border-rose-200 text-white shadow-lg shadow-rose-900/50'
                            : isProblemWp
                            ? 'bg-rose-950/90 border-rose-400/70 text-rose-100 hover:bg-rose-900/80'
                            : isSel
                            ? 'bg-sky-500 border-sky-300 text-slate-950'
                            : 'bg-white/10 border-white/10 text-slate-100 hover:bg-white/15'
                        }`}
                      >
                        {isProblemWp && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
                        <span className="font-bold tabular-nums">
                          {locNum !== undefined ? `#${locNum}` : '•'}
                        </span>
                        <span>{badge}</span>
                        {wp.command !== MAV_CMD.NAV_RETURN_TO_LAUNCH && (
                          <span
                            className={`tabular-nums text-[11px] ${
                              isProblemWp ? 'text-rose-100/90' : isSel ? 'text-slate-900' : 'text-slate-300'
                            }`}
                          >
                            {/* i18n-exempt */}
                            {`${Math.round(wp.altitude)}m`}
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>

              {missionItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirmClearArmed) {
                      doClearMission();
                      setConfirmClearArmed(false);
                    } else {
                      setConfirmClearArmed(true);
                    }
                  }}
                  style={{ touchAction: 'manipulation' }}
                  className={`shrink-0 h-11 px-3 rounded-2xl border text-xs font-semibold transition active:scale-95 ${
                    confirmClearArmed
                      ? 'bg-rose-600 border-rose-300 text-white'
                      : 'bg-white/10 border-white/10 text-rose-300 hover:bg-rose-500/20'
                  }`}
                >
                  {confirmClearArmed ? s.confirmClear : s.clearMission}
                </button>
              )}
            </div>

            {/* Slide-to-Upload or Offline Sync Status */}
            {connectionState.isConnected && missionItems.length > 0 ? (
              <SlideToConfirm
                label={s.slideToUpload(missionItems.length)}
                loadingText={s.uploading}
                loading={isUploading}
                disabled={isLoading}
                onConfirm={() => void handleUpload()}
                variant="emerald"
              />
            ) : (
              <div className="h-9 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center px-3 text-[11px] text-slate-400 truncate">
                {s.offlineSyncHint}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
