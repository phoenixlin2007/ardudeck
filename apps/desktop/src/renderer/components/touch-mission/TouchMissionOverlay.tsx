import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Compass,
  Crosshair,
  Download,
  Hand,
  Layers,
  MapPinPlus,
  Maximize2,
  Minus,
  Navigation,
  Pencil,
  PlaneTakeoff,
  Plus,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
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
import { useSurveyStore } from '../../stores/survey-store';
import { useTelemetryStore } from '../../stores/telemetry-store';
import {
  useTouchMissionStore,
  type DrawDensity,
  type TouchTool,
} from '../../stores/touch-mission-store';
import {
  buildMissionItemsFromStroke,
  processFreehandStroke,
  strokeDistanceMeters,
} from './freehand-path';
import { SlideToConfirm } from './SlideToConfirm';
import {
  TOUCH_LAYER_KEYS,
  TouchMissionMap,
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

  const {
    tool,
    defaultAltitudeM,
    useSplineForDraw,
    drawDensity,
    draftStroke,
    close,
    setTool,
    setDefaultAltitudeM,
    setUseSplineForDraw,
    setDrawDensity,
    setDraftStroke,
  } = useTouchMissionStore();

  const missionItems = useMissionStore((m) => m.missionItems);
  const homePosition = useMissionStore((m) => m.homePosition);
  const selectedSeq = useMissionStore((m) => m.selectedSeq);
  const currentSeq = useMissionStore((m) => m.currentSeq);
  const groups = useMissionStore((m) => m.groups);
  const isLoading = useMissionStore((m) => m.isLoading);
  const progress = useMissionStore((m) => m.progress);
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

  const showNotice = useCallback((text: string, tone: 'ok' | 'err' | 'info' = 'info') => {
    setToast({ text, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(id);
  }, [toast]);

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

  const handleTapAdd = useCallback(
    (lat: number, lon: number) => {
      addWaypoint(lat, lon, defaultAltitudeM);
    },
    [addWaypoint, defaultAltitudeM],
  );

  const handleMoveWaypoint = useCallback(
    (seq: number, lat: number, lon: number) => {
      updateWaypoint(seq, { latitude: lat, longitude: lon });
      setSelectedSeq(seq);
    },
    [updateWaypoint, setSelectedSeq],
  );

  const handleDropAtCrosshair = useCallback(() => {
    const center = mapHandleRef.current?.getCenter();
    if (!center) return;
    addWaypoint(center.lat, center.lon, defaultAltitudeM);
  }, [addWaypoint, defaultAltitudeM]);

  const handleApplyDraftStroke = useCallback(() => {
    if (!draftSimplified || draftSimplified.length < 2) {
      setDraftStroke(null);
      return;
    }
    const items = buildMissionItemsFromStroke(draftSimplified, {
      altitudeM: defaultAltitudeM,
      spline: effectiveSpline,
    });
    const prevLen = useMissionStore.getState().missionItems.length;
    insertMissionItems(items);
    setSelectedSeq(prevLen + items.length - 1);
    setDraftStroke(null);
    setTool('pan');
  }, [draftSimplified, defaultAltitudeM, effectiveSpline, insertMissionItems, setSelectedSeq, setDraftStroke, setTool]);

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
  }, [defaultAltitudeM, groups, insertMissionItems, isAirVehicle, reorderWaypoints, s.safetyAddedTakeoffRtl, s.safetyAlreadyComplete, showNotice]);

  const handleUpload = useCallback(async () => {
    const ok = await uploadMission();
    showNotice(ok ? s.uploadSuccess : s.uploadFailed, ok ? 'ok' : 'err');
  }, [uploadMission, s.uploadSuccess, s.uploadFailed, showNotice]);

  const handleDownload = useCallback(async () => {
    await fetchMission();
    const err = useMissionStore.getState().error;
    const count = useMissionStore.getState().missionItems.length;
    if (err) showNotice(s.downloadFailed, 'err');
    else showNotice(s.downloadSuccess(count), 'ok');
  }, [fetchMission, s.downloadFailed, s.downloadSuccess, showNotice]);

  const handleChangeCommand = useCallback(
    (wp: MissionItem, nextCmd: number) => {
      if (nextCmd === MAV_CMD.NAV_RETURN_TO_LAUNCH) {
        updateWaypoint(wp.seq, {
          command: nextCmd,
          latitude: 0,
          longitude: 0,
          altitude: 0,
        });
      } else if (nextCmd === MAV_CMD.NAV_TAKEOFF) {
        updateWaypoint(wp.seq, {
          command: nextCmd,
          latitude: 0,
          longitude: 0,
          altitude: wp.altitude > 0 ? wp.altitude : defaultAltitudeM,
          param1: 15,
        });
      } else {
        const center = mapHandleRef.current?.getCenter();
        const needsCoords = wp.latitude === 0 && wp.longitude === 0 && center;
        updateWaypoint(wp.seq, {
          command: nextCmd,
          ...(needsCoords ? { latitude: center.lat, longitude: center.lon } : {}),
          altitude: wp.altitude > 0 ? wp.altitude : defaultAltitudeM,
        });
      }
    },
    [defaultAltitudeM, updateWaypoint],
  );

  const adjustSelectedAlt = useCallback(
    (delta: number) => {
      if (!selectedItem) return;
      const next = Math.max(0, Math.min(500, Math.round(selectedItem.altitude + delta)));
      updateWaypoint(selectedItem.seq, { altitude: next });
    },
    [selectedItem, updateWaypoint],
  );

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
      style={{ touchAction: 'none' }}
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

      {/* Top Floating Pill Bar */}
      <div className="pointer-events-none fixed top-3 inset-x-4 z-30 flex items-center justify-between gap-3">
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

        {/* Right: Map Layer, Download, and Exit Button */}
        <div className="pointer-events-auto flex items-center gap-2 shrink-0">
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
      <div className="pointer-events-none fixed top-16 inset-x-4 z-30 flex flex-col items-center gap-1.5">
        {standalonePreview && (
          <div className="px-3 py-1 rounded-full bg-indigo-950/85 border border-indigo-400/40 backdrop-blur text-[11px] text-indigo-200 shadow">
            {s.previewModeBanner}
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
        ) : (
          <div className="px-3 py-1 rounded-full bg-slate-950/65 border border-white/10 backdrop-blur text-[11px] text-slate-300">
            {tool === 'draw-path'
              ? s.drawHint
              : tool === 'crosshair'
              ? s.crosshairHint
              : s.tapAddHint}
          </div>
        )}
      </div>

      {/* Left Thumb Rail: Modes + Undo/Redo (16px safe inset from left edge) */}
      <div className="fixed left-4 top-1/2 -translate-y-1/2 z-30 flex flex-col gap-2">
        {toolButtons.map((btn) => {
          const active = tool === btn.id;
          return (
            <button
              key={btn.id}
              type="button"
              onClick={() => setTool(btn.id)}
              style={{ touchAction: 'manipulation' }}
              className={`w-[54px] h-[54px] rounded-2xl border backdrop-blur-md shadow-lg flex flex-col items-center justify-center gap-0.5 active:scale-95 transition ${
                active
                  ? 'bg-sky-500 border-sky-300 text-slate-950 shadow-sky-500/30'
                  : 'bg-slate-950/80 border-white/15 text-slate-100 hover:bg-slate-900'
              }`}
            >
              {btn.icon}
              <span className="text-[10px] font-semibold leading-none">{btn.label}</span>
            </button>
          );
        })}

        <div className="h-px w-8 mx-auto bg-white/15 my-0.5" />

        <button
          type="button"
          disabled={!canUndo}
          onClick={undo}
          style={{ touchAction: 'manipulation' }}
          className="w-[54px] h-[48px] rounded-2xl bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex flex-col items-center justify-center gap-0.5 text-slate-100 active:scale-95 transition disabled:opacity-35"
        >
          <Undo2 className="w-4 h-4" />
          <span className="text-[10px] font-medium leading-none">{s.undo}</span>
        </button>

        <button
          type="button"
          disabled={!canRedo}
          onClick={redo}
          style={{ touchAction: 'manipulation' }}
          className="w-[54px] h-[48px] rounded-2xl bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex flex-col items-center justify-center gap-0.5 text-slate-100 active:scale-95 transition disabled:opacity-35"
        >
          <Redo2 className="w-4 h-4" />
          <span className="text-[10px] font-medium leading-none">{s.redo}</span>
        </button>
      </div>

      {/* Right Thumb Rail: Compass, Zoom +/-, Fit, Vehicle, Auto Takeoff/RTL (16px safe inset) */}
      <div className="fixed right-4 top-1/2 -translate-y-1/2 z-30 flex flex-col gap-2">
        <button
          type="button"
          onClick={() => mapHandleRef.current?.resetNorth()}
          style={{ touchAction: 'manipulation' }}
          className="w-[54px] h-[50px] rounded-2xl bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex flex-col items-center justify-center gap-0.5 text-slate-100 active:scale-95 transition"
          aria-label={s.resetNorth}
        >
          <Compass
            className="w-5 h-5 text-sky-400 transition-transform"
            style={{ transform: `rotate(${-bearingDeg}deg)` }}
          />
          <span className="text-[10px] font-medium leading-none">{s.resetNorth}</span>
        </button>

        <div className="flex flex-col rounded-2xl overflow-hidden border border-white/15 bg-slate-950/80 backdrop-blur-md shadow-lg">
          <button
            type="button"
            onClick={() => mapHandleRef.current?.zoomIn()}
            style={{ touchAction: 'manipulation' }}
            className="w-[54px] h-[46px] flex items-center justify-center text-white hover:bg-white/10 active:bg-white/20"
            aria-label={s.zoomIn}
          >
            <Plus className="w-5 h-5" />
          </button>
          <div className="h-px bg-white/15" />
          <button
            type="button"
            onClick={() => mapHandleRef.current?.zoomOut()}
            style={{ touchAction: 'manipulation' }}
            className="w-[54px] h-[46px] flex items-center justify-center text-white hover:bg-white/10 active:bg-white/20"
            aria-label={s.zoomOut}
          >
            <Minus className="w-5 h-5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => mapHandleRef.current?.fitMission()}
          style={{ touchAction: 'manipulation' }}
          className="w-[54px] h-[48px] rounded-2xl bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex flex-col items-center justify-center gap-0.5 text-slate-100 active:scale-95 transition"
        >
          <Maximize2 className="w-4 h-4 text-emerald-400" />
          <span className="text-[10px] font-medium leading-none">{s.fitMission}</span>
        </button>

        <button
          type="button"
          onClick={() => mapHandleRef.current?.centerOnVehicle()}
          style={{ touchAction: 'manipulation' }}
          className="w-[54px] h-[48px] rounded-2xl bg-slate-950/80 border border-white/15 backdrop-blur-md shadow-lg flex flex-col items-center justify-center gap-0.5 text-slate-100 active:scale-95 transition"
        >
          <Navigation className="w-4 h-4 text-sky-300" />
          <span className="text-[10px] font-medium leading-none">{s.centerVehicle}</span>
        </button>

        {missionItems.length > 0 && (
          <button
            type="button"
            onClick={handleAutoTakeoffRtl}
            style={{ touchAction: 'manipulation' }}
            className="w-[54px] h-[52px] rounded-2xl bg-amber-950/85 border border-amber-400/40 backdrop-blur-md shadow-lg flex flex-col items-center justify-center gap-0.5 text-amber-200 active:scale-95 transition"
          >
            <PlaneTakeoff className="w-4 h-4 text-amber-300" />
            <span className="text-[10px] font-semibold leading-none">{s.autoTakeoffRtl}</span>
          </button>
        )}
      </div>

      {/* Bottom Dock: Freehand Preview OR Crosshair CTA + Carousel + Slide-to-Upload */}
      <div className="pointer-events-none fixed bottom-3 inset-x-4 z-30 flex flex-col items-center gap-2.5">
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
        ) : (
          /* Standard Touch Mission Dock */
          <div className="pointer-events-auto w-full max-w-3xl rounded-3xl bg-slate-950/85 border border-white/15 backdrop-blur-xl shadow-2xl p-3 flex flex-col gap-2.5">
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
                    onClick={() => reorderWaypoints(selectedItem.seq, selectedItem.seq - 1)}
                    style={{ touchAction: 'manipulation' }}
                    className="h-9 px-2.5 rounded-xl bg-white/10 text-slate-100 disabled:opacity-30 flex items-center gap-1 text-xs active:scale-95"
                    aria-label={s.moveEarlier}
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={selectedItem.seq >= missionItems.length - 1}
                    onClick={() => reorderWaypoints(selectedItem.seq, selectedItem.seq + 1)}
                    style={{ touchAction: 'manipulation' }}
                    className="h-9 px-2.5 rounded-xl bg-white/10 text-slate-100 disabled:opacity-30 flex items-center gap-1 text-xs active:scale-95"
                    aria-label={s.moveLater}
                  >
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeWaypoint(selectedItem.seq)}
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
                    const locNum = locatedSeqNumbers.get(wp.seq);
                    const badge = cmdShortBadge(wp.command, shortCmdLabels);
                    return (
                      <button
                        key={wp.seq}
                        type="button"
                        onClick={() => setSelectedSeq(isSel ? null : wp.seq)}
                        style={{ touchAction: 'manipulation' }}
                        className={`shrink-0 h-11 px-3 rounded-2xl border flex items-center gap-1.5 text-xs font-semibold transition active:scale-95 ${
                          isSel
                            ? 'bg-sky-500 border-sky-300 text-slate-950'
                            : 'bg-white/10 border-white/10 text-slate-100 hover:bg-white/15'
                        }`}
                      >
                        <span className="font-bold tabular-nums">
                          {locNum !== undefined ? `#${locNum}` : '•'}
                        </span>
                        <span>{badge}</span>
                        {wp.command !== MAV_CMD.NAV_RETURN_TO_LAUNCH && (
                          <span className={`tabular-nums text-[11px] ${isSel ? 'text-slate-900' : 'text-slate-300'}`}>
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
                      clearMission();
                      useSurveyStore.getState().deactivateSurvey();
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
