import type { FirmwareSource } from '../../shared/firmware-types';
import {
  COPTER_MODES,
  encodePx4CustomMode,
  getVehicleClass,
  PLANE_MODES,
  PX4_FLIGHT_MODES,
  ROVER_MODES,
  SUB_MODES,
  VEHICLE_CAPABILITIES,
  type ArduPilotVehicleClass,
} from '../../shared/telemetry-types';
import { dispatchMapCommand } from '../components/map/map-command-types';
import { executeTakeoff } from '../components/panels/takeoff-strategies';
import { useAiAssistantStore } from '../stores/ai-assistant-store';
import { useArduPilotSitlStore } from '../stores/ardupilot-sitl-store';
import { commandTargetKey, useCommandTargetStore } from '../stores/command-target-store';
import { useConnectionStore } from '../stores/connection-store';
import { useMessagesStore } from '../stores/messages-store';
import { useMissionStore } from '../stores/mission-store';
import { useParameterStore } from '../stores/parameter-store';
import { usePx4SitlStore } from '../stores/px4-sitl-store';
import { useTelemetryStore } from '../stores/telemetry-store';

const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

interface OfflineLandmark {
  keywords: string[];
  label: string;
  lat: number;
  lon: number;
}

const OFFLINE_LANDMARKS: readonly OfflineLandmark[] = [
  {
    keywords: ['台北101', '台北 101', '臺北101', '臺北 101', 'taipei 101', 'taipei101'],
    label: '台北 101 (Taipei 101), Xinyi District, Taipei, Taiwan', // i18n-exempt
    lat: 25.033964,
    lon: 121.564468,
  },
  {
    keywords: ['中正紀念堂', '自由廣場', 'cks memorial', 'chiang kai-shek memorial'],
    label: '中正紀念堂 (CKS Memorial Hall), Zhongzheng District, Taipei, Taiwan', // i18n-exempt
    lat: 25.034696,
    lon: 121.521867,
  },
  {
    keywords: ['cmac', 'canberra model aircraft club'],
    label: 'Canberra Model Aircraft Club (SITL Default), Australia', // i18n-exempt
    lat: -35.3632621,
    lon: 149.1652374,
  },
];

function currentVehicleCoords(): { lat: number; lon: number } | null {
  const pos = useTelemetryStore.getState().position;
  if (pos && (pos.lat !== 0 || pos.lon !== 0)) {
    return { lat: pos.lat, lon: pos.lon };
  }
  const gps = useTelemetryStore.getState().gps;
  if (gps && (gps.lat !== 0 || gps.lon !== 0)) {
    return { lat: gps.lat, lon: gps.lon };
  }
  return null;
}

export interface LocationSearchResult {
  query: string;
  results: Array<{
    label: string;
    lat: number;
    lng: number;
    distanceM: number | null;
    source: 'nominatim' | 'builtin';
  }>;
  note?: string;
}

export async function searchLocation(query: string): Promise<LocationSearchResult> {
  const q = query.trim();
  if (!q) return { query: q, results: [], note: 'Empty query' }; // i18n-exempt

  const origin = currentVehicleCoords();
  const annotate = (label: string, lat: number, lon: number, source: 'nominatim' | 'builtin') => ({
    label,
    lat,
    lng: lon,
    distanceM: origin ? Math.round(haversineMeters(origin.lat, origin.lon, lat, lon)) : null,
    source,
  });

  let raw: Array<{ label: string; lat: number; lon: number }> = [];
  try {
    raw = (await window.electronAPI?.geocodeSearch?.(q)) ?? [];
  } catch {
    raw = [];
  }

  if (raw.length > 0) {
    return {
      query: q,
      results: raw.map((r) => annotate(r.label, r.lat, r.lon, 'nominatim')),
    };
  }

  // Offline / rate-limit fallback for built-in ArduDeck landmarks
  const lower = q.toLowerCase();
  const matched = OFFLINE_LANDMARKS.filter((lm) =>
    lm.keywords.some((kw) => lower.includes(kw) || kw.includes(lower)),
  );
  if (matched.length > 0) {
    return {
      query: q,
      results: matched.map((lm) => annotate(lm.label, lm.lat, lm.lon, 'builtin')),
      note: 'Returned built-in landmark coordinates (geocoder offline or empty).', // i18n-exempt
    };
  }

  return {
    query: q,
    results: [],
    note: 'No matching location found. Try a more specific name or provide latitude/longitude.', // i18n-exempt
  };
}

export interface ProposeGotoInput {
  name: string;
  lat: number;
  lng: number;
  altitudeM?: number;
  speedMs?: number;
  reason?: string;
}

export async function proposeGoto(input: ProposeGotoInput): Promise<Record<string, unknown>> {
  const { name, lat, lng, speedMs, reason } = input;
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { status: 'refused', reason: 'Invalid latitude/longitude coordinates.' }; // i18n-exempt
  }

  const conn = useConnectionStore.getState().connectionState;
  const tel = useTelemetryStore.getState();
  const origin = currentVehicleCoords();
  const distanceM = origin ? Math.round(haversineMeters(origin.lat, origin.lon, lat, lng)) : null;

  // Choose a sensible default relative altitude: explicit > current relAlt (if >= 5m) > 30m
  const currentRelAlt = Number.isFinite(tel.position.relativeAlt) && tel.position.relativeAlt >= 5
    ? Math.round(tel.position.relativeAlt)
    : 30;
  const requestedAlt = typeof input.altitudeM === 'number' && Number.isFinite(input.altitudeM) && input.altitudeM >= 2
    ? Math.round(input.altitudeM)
    : currentRelAlt;

  const isMavlinkConnected = !!conn.isConnected && conn.protocol === 'mavlink';
  const armed = isMavlinkConnected && !!tel.flight.armed;

  const decision = await useAiAssistantStore.getState().requestGotoConfirmation({
    name,
    lat,
    lng,
    altitudeM: requestedAlt,
    ...(typeof speedMs === 'number' && Number.isFinite(speedMs) && speedMs > 0 ? { speedMs } : {}),
    ...(reason ? { reason } : {}),
    distanceM,
    armed,
    connected: isMavlinkConnected,
  });

  if (decision.action === 'cancel') {
    return { status: 'cancelled', name, lat, lng };
  }

  if (decision.action === 'mission') {
    const missionStore = useMissionStore.getState();
    missionStore.addWaypoint(lat, lng, decision.altitudeM);
    return {
      status: 'added_to_mission',
      name,
      lat,
      lng,
      altitudeM: decision.altitudeM,
      note: 'Added waypoint to the Mission Planner (not yet uploaded to vehicle).', // i18n-exempt
    };
  }

  // Re-check live connection & armed right before sending MAV_CMD_DO_REPOSITION.
  const latestConn = useConnectionStore.getState().connectionState;
  const latestArmed = useTelemetryStore.getState().flight.armed;
  if (!latestConn.isConnected || latestConn.protocol !== 'mavlink') {
    return { status: 'failed', reason: 'Vehicle is no longer connected over MAVLink.' }; // i18n-exempt
  }
  if (!latestArmed) {
    return { status: 'failed', reason: 'Vehicle is disarmed; arm the vehicle first or add as a mission waypoint.' }; // i18n-exempt
  }

  const targetKey = commandTargetKey();
  const prev = useCommandTargetStore.getState().getTarget(targetKey);
  const stopScriptFirst = !!prev && (
    prev.type === 'orbit' ||
    prev.type === 'spiral' ||
    prev.type === 'watchtower' ||
    prev.type === 'climbRtl' ||
    prev.type === 'reveal' ||
    prev.type === 'strafe'
  );

  const result = await dispatchMapCommand(
    {
      type: 'goto',
      lat,
      lon: lng,
      alt: decision.altitudeM,
      frame: 'relative',
      ...(decision.speedMs && decision.speedMs > 0 ? { speed: decision.speedMs } : {}),
    },
    {
      firmware: latestConn.firmware,
      stopScriptFirst,
    },
  );

  if (!result.success) {
    return { status: 'failed', name, lat, lng, altitudeM: decision.altitudeM, reason: 'Autopilot rejected or link failed to send Guided Go-To.' }; // i18n-exempt
  }

  useCommandTargetStore.getState().setTarget(targetKey, {
    type: 'goto',
    lat,
    lon: lng,
    alt: decision.altitudeM,
    px4Amsl: result.px4Amsl,
    frame: 'relative',
  });

  return {
    status: 'dispatched',
    mode: 'GUIDED',
    name,
    lat,
    lng,
    altitudeM: decision.altitudeM,
    distanceM,
  };
}

export interface ProposeTakeoffInput {
  altitudeM?: number;
  forceArm?: boolean;
  reason?: string;
}

export function buildTakeoffProcedureSummary(
  vehicleClass: ArduPilotVehicleClass,
  firmware: FirmwareSource | undefined,
  altitudeM: number,
  isSitl: boolean,
): string {
  if (firmware === 'px4') {
    if (vehicleClass === 'plane') {
      return `設定 MIS_TAKEOFF_ALT = ${altitudeM}m → 自動解鎖 → 切換 AUTO_TAKEOFF 起飛爬升至 ${altitudeM}m 後自動盤旋（Hold/Loiter）`;
    }
    return `設定 MIS_TAKEOFF_ALT = ${altitudeM}m → 自動解鎖 → 切換 AUTO_TAKEOFF 垂直爬升至 ${altitudeM}m 懸停`;
  }
  switch (vehicleClass) {
    case 'copter':
      return `檢查 GPS → 切換 Stabilize → 自動解鎖（Arm）→ 切換 Guided → 垂直起飛爬升至 ${altitudeM}m 懸停`;
    case 'plane':
      return `自動解鎖（Arm）→ 設定 TKOFF_ALT = ${altitudeM}m → 切換 TAKEOFF 模式起飛爬升至 ${altitudeM}m 後自動盤旋（Loiter）`;
    case 'vtol':
      return isSitl
        ? `檢查 GPS → 切換 QStabilize → 自動解鎖 → QHover 垂直爬升至 ${altitudeM}m 懸停（SITL）`
        : `檢查 GPS → 切換 QStabilize → 自動解鎖 → Guided + Q_GUIDED_MODE → 垂直起飛至 ${altitudeM}m 懸停`;
    default:
      return '此載具類型不支援自動起飛';
  }
}

async function waitForTelemetryState(
  check: () => boolean,
  timeoutMs: number,
  intervalMs = 200,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return check();
}

export async function proposeTakeoff(input: ProposeTakeoffInput): Promise<Record<string, unknown>> {
  const conn = useConnectionStore.getState().connectionState;
  const isMavlinkConnected = !!conn.isConnected && conn.protocol === 'mavlink';
  if (!isMavlinkConnected) {
    return {
      status: 'refused',
      reason: '目前沒有連線 MAVLink 載具（請先連接實機或啟動 SITL 後再執行起飛）。', // i18n-exempt
    };
  }

  const arduSitl = useArduPilotSitlStore.getState();
  const px4Sitl = usePx4SitlStore.getState();
  const isSitl = Boolean(conn.isSitl || arduSitl.isRunning || px4Sitl.isRunning);
  const qEnableParam = useParameterStore.getState().parameters.get('Q_ENABLE')?.value;
  const vehicleClass = getVehicleClass(conn.mavType, {
    qEnable: typeof qEnableParam === 'number' ? qEnableParam : undefined,
    sitlFrame: arduSitl.isRunning ? arduSitl.model : undefined,
  });
  const capabilities = VEHICLE_CAPABILITIES[vehicleClass];

  if (!capabilities.takeoff.supported) {
    return {
      status: 'refused',
      vehicleClass,
      reason: `載具類型（${vehicleClass}）不支援自動起飛。`,
    };
  }

  const defaultAlt = vehicleClass === 'plane' ? 50 : 30;
  const requestedAlt =
    typeof input.altitudeM === 'number' && Number.isFinite(input.altitudeM)
      ? Math.round(Math.max(2, Math.min(500, input.altitudeM)))
      : defaultAlt;

  const tel = useTelemetryStore.getState();
  const currentRelAltM = Number.isFinite(tel.position.relativeAlt)
    ? Math.round(tel.position.relativeAlt * 10) / 10
    : 0;
  const alreadyAirborne = Boolean(tel.flight.armed && currentRelAltM >= 3);

  const decision = await useAiAssistantStore.getState().requestTakeoffConfirmation({
    altitudeM: requestedAlt,
    vehicleClass,
    firmware: conn.firmware,
    procedureSummary: buildTakeoffProcedureSummary(vehicleClass, conn.firmware, requestedAlt, isSitl),
    armed: Boolean(tel.flight.armed),
    alreadyAirborne,
    currentRelAltM,
    connected: isMavlinkConnected,
    isSitl,
    forceArm: Boolean(input.forceArm),
    ...(input.reason ? { reason: input.reason } : {}),
  });

  if (decision.action === 'cancel') {
    return { status: 'cancelled', vehicleClass, altitudeM: requestedAlt };
  }

  const latestConn = useConnectionStore.getState().connectionState;
  if (!latestConn.isConnected || latestConn.protocol !== 'mavlink') {
    return { status: 'failed', reason: '載具已中斷 MAVLink 連線。' }; // i18n-exempt
  }

  const api = window.electronAPI;
  if (!api?.mavlinkSetMode || !api?.mavlinkArmDisarm || !api?.mavlinkTakeoff) {
    return { status: 'failed', reason: 'MAVLink 起飛控制介面不可用。' }; // i18n-exempt
  }

  const finalAlt = Math.round(Math.max(2, Math.min(500, decision.altitudeM)));
  const store = useTelemetryStore.getState;
  const aiStore = useAiAssistantStore.getState();

  try {
    const outcome = await executeTakeoff({
      altitudeM: finalAlt,
      formatAltitude: (m) => `${Math.round(m)}m`,
      forceArm: decision.forceArm,
      vehicleClass,
      firmware: latestConn.firmware,
      capabilities,
      isSitl,
      getFlight: () => store().flight,
      getGps: () => store().gps,
      getPosition: () => store().position,
      getParam: (id) => {
        const p = useParameterStore.getState().parameters.get(id);
        return p ? { value: p.value, type: p.type } : undefined;
      },
      api: {
        mavlinkSetMode: api.mavlinkSetMode,
        mavlinkArmDisarm: api.mavlinkArmDisarm,
        mavlinkTakeoff: api.mavlinkTakeoff,
        mavlinkVtolTakeoff: api.mavlinkVtolTakeoff ?? (async () => false),
        setParameter: api.setParameter ?? (async () => undefined),
        sitlRcStart: api.ardupilotSitlRcStart ?? (async () => ({ success: false })),
        sitlRcSend: api.ardupilotSitlRcSend ?? (async () => undefined),
      },
      setStatus: (s) => useAiAssistantStore.getState().setTakeoffProgress(s?.text ?? null),
      waitForState: waitForTelemetryState,
    });

    if (!outcome.ok) {
      return {
        status: 'failed',
        vehicleClass,
        altitudeM: finalAlt,
        reason: outcome.reason,
      };
    }

    const mode = latestConn.firmware === 'px4'
      ? 'AUTO_TAKEOFF'
      : vehicleClass === 'plane'
        ? 'TAKEOFF'
        : vehicleClass === 'vtol' && isSitl
          ? 'QHover'
          : 'GUIDED';

    return {
      status: 'takeoff_started',
      vehicleClass,
      firmware: latestConn.firmware ?? 'ardupilot',
      altitudeM: finalAlt,
      mode,
      behavior: vehicleClass === 'plane' ? 'climb_and_loiter' : 'climb_and_hover',
      note: vehicleClass === 'plane'
        ? `定翼機已進入 ${mode} 模式，爬升至 ${finalAlt}m 後將自動盤旋（Loiter）。`
        : `載具已自動解鎖並開始爬升至 ${finalAlt}m 懸停。`,
    };
  } finally {
    aiStore.setTakeoffProgress(null);
  }
}

function normalizeModeKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

const MODE_ALIASES: Record<string, string[]> = {
  takeoff: ['takeoff', 'autotakeoff', '起飛', '起飞', '自動起飛', '自动起飞'],
  rtl: ['rtl', 'return', 'returntolaunch', 'autortl', '返航', '回家', '自動返航'],
  land: ['land', 'autoland', '降落', '著陸', '着陆', '自動降落'],
  loiter: ['loiter', 'hold', 'autoloiter', '盤旋', '盘旋', '懸停', '悬停', '定點懸停'],
  guided: ['guided', 'offboard', '引導', '引导'],
  auto: ['auto', 'mission', 'automission', '自動', '自动', '自動任務', '任务'],
  stabilize: ['stabilize', 'stabilized', '自穩', '自稳'],
  althold: ['althold', 'altitude', '定高'],
  poshold: ['poshold', 'position', '定點', '定点'],
  manual: ['manual', '手動', '手动'],
  circle: ['circle', '繞圈', '绕圈'],
  qloiter: ['qloiter', '垂直懸停'],
  qhover: ['qhover', '垂直定高'],
  qland: ['qland', '垂直降落'],
  qrtl: ['qrtl', '垂直返航'],
  qstabilize: ['qstabilize', '垂直自穩'],
};

function expandModeCandidates(raw: string): string[] {
  const norm = normalizeModeKey(raw);
  const out = new Set<string>([norm]);
  for (const [canonical, aliases] of Object.entries(MODE_ALIASES)) {
    if (aliases.some((a) => normalizeModeKey(a) === norm)) {
      out.add(canonical);
      for (const a of aliases) out.add(normalizeModeKey(a));
    }
  }
  return [...out];
}

export interface ResolvedFlightMode {
  modeName: string;
  modeNum: number;
  isTakeoffMode: boolean;
}

export function resolveFlightMode(
  query: string,
  vehicleClass: ArduPilotVehicleClass,
  firmware: FirmwareSource | undefined,
): { match: ResolvedFlightMode | null; availableModes: string[] } {
  const candidates = expandModeCandidates(query);

  if (firmware === 'px4') {
    const availableModes = PX4_FLIGHT_MODES.map((m) => m.name);
    for (const m of PX4_FLIGHT_MODES) {
      const key = normalizeModeKey(m.name);
      if (candidates.includes(key)) {
        return {
          match: {
            modeName: m.name,
            modeNum: encodePx4CustomMode(m.mainMode, m.subMode),
            isTakeoffMode: m.mainMode === 4 && m.subMode === 2,
          },
          availableModes,
        };
      }
    }
    return { match: null, availableModes };
  }

  const table: Record<number, string> =
    vehicleClass === 'plane' || vehicleClass === 'vtol'
      ? PLANE_MODES
      : vehicleClass === 'rover'
        ? ROVER_MODES
        : vehicleClass === 'sub'
          ? SUB_MODES
          : COPTER_MODES;

  const entries = Object.entries(table).map(([numStr, name]) => ({
    modeNum: Number(numStr),
    modeName: name,
    key: normalizeModeKey(name),
  }));
  const availableModes = entries.map((e) => e.modeName);

  for (const e of entries) {
    if (candidates.includes(e.key)) {
      return {
        match: {
          modeName: e.modeName,
          modeNum: e.modeNum,
          isTakeoffMode: (vehicleClass === 'plane' || vehicleClass === 'vtol') && e.modeNum === 13,
        },
        availableModes,
      };
    }
  }
  return { match: null, availableModes };
}

export interface ProposeFlightModeInput {
  mode: string;
  arm?: boolean;
  altitudeM?: number;
  reason?: string;
}

export async function proposeFlightMode(input: ProposeFlightModeInput): Promise<Record<string, unknown>> {
  const conn = useConnectionStore.getState().connectionState;
  const isMavlinkConnected = !!conn.isConnected && conn.protocol === 'mavlink';
  if (!isMavlinkConnected) {
    return {
      status: 'refused',
      reason: '目前沒有連線 MAVLink 載具（請先連接實機或啟動 SITL）。', // i18n-exempt
    };
  }

  const arduSitl = useArduPilotSitlStore.getState();
  const px4Sitl = usePx4SitlStore.getState();
  const isSitl = Boolean(conn.isSitl || arduSitl.isRunning || px4Sitl.isRunning);
  const qEnableParam = useParameterStore.getState().parameters.get('Q_ENABLE')?.value;
  const vehicleClass = getVehicleClass(conn.mavType, {
    qEnable: typeof qEnableParam === 'number' ? qEnableParam : undefined,
    sitlFrame: arduSitl.isRunning ? arduSitl.model : undefined,
  });

  // ArduPilot Copter has no TAKEOFF mode in COPTER_MODES, and VTOL must use
  // vertical Q-mode takeoff rather than fixed-wing TAKEOFF (mode 13). Route
  // transparently to proposeTakeoff so the pilot still gets the confirmation card.
  const wantsTakeoff = expandModeCandidates(input.mode).includes('takeoff');
  if (wantsTakeoff && conn.firmware !== 'px4' && (vehicleClass === 'copter' || vehicleClass === 'vtol')) {
    return proposeTakeoff({
      altitudeM: input.altitudeM,
      reason: input.reason ?? '切換起飛流程',
    });
  }

  const { match, availableModes } = resolveFlightMode(input.mode, vehicleClass, conn.firmware);
  if (!match) {
    return {
      status: 'refused',
      vehicleClass,
      requestedMode: input.mode,
      availableModes,
      reason: `找不到適用於 ${vehicleClass}（${conn.firmware ?? 'ardupilot'}）的飛行模式「${input.mode}」。`,
    };
  }

  const tel = useTelemetryStore.getState();
  const requestedAlt =
    match.isTakeoffMode && typeof input.altitudeM === 'number' && Number.isFinite(input.altitudeM)
      ? Math.round(Math.max(2, Math.min(500, input.altitudeM)))
      : undefined;

  const decision = await useAiAssistantStore.getState().requestModeConfirmation({
    modeName: match.modeName,
    modeNum: match.modeNum,
    currentMode: tel.flight.mode || 'Unknown',
    vehicleClass,
    firmware: conn.firmware,
    armed: Boolean(tel.flight.armed),
    isSitl,
    shouldArm: Boolean(input.arm),
    isTakeoffMode: match.isTakeoffMode,
    ...(requestedAlt !== undefined ? { altitudeM: requestedAlt } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
  });

  if (decision.action === 'cancel') {
    return { status: 'cancelled', mode: match.modeName, modeNum: match.modeNum };
  }

  const latestConn = useConnectionStore.getState().connectionState;
  if (!latestConn.isConnected || latestConn.protocol !== 'mavlink') {
    return { status: 'failed', reason: '載具已中斷 MAVLink 連線。' }; // i18n-exempt
  }

  const api = window.electronAPI;
  if (!api?.mavlinkSetMode) {
    return { status: 'failed', reason: 'MAVLink 模式切換介面不可用。' }; // i18n-exempt
  }

  const aiStore = useAiAssistantStore.getState();
  const msgCountBefore = useMessagesStore.getState().messages.length;

  try {
    if (match.isTakeoffMode && typeof decision.altitudeM === 'number' && Number.isFinite(decision.altitudeM) && api.setParameter) {
      const altParam = latestConn.firmware === 'px4' ? 'MIS_TAKEOFF_ALT' : 'TKOFF_ALT';
      const altVal = Math.round(Math.max(2, Math.min(500, decision.altitudeM)));
      aiStore.setTakeoffProgress(`設定 ${altParam} = ${altVal}m…`);
      try {
        await api.setParameter(altParam, altVal, 9);
      } catch {
        // Non-fatal — autopilot keeps its existing takeoff altitude parameter.
      }
    }

    const switchNow = async (): Promise<boolean> => {
      if (useTelemetryStore.getState().flight.modeNum === match.modeNum) return true;
      aiStore.setTakeoffProgress(`切換飛行模式至 ${match.modeName}…`);
      const sent = await api.mavlinkSetMode(match.modeNum);
      if (!sent) return false;
      if (await waitForTelemetryState(() => useTelemetryStore.getState().flight.modeNum === match.modeNum, 2500)) {
        return true;
      }
      // Retry once in case a packet dropped on a busy link.
      await api.mavlinkSetMode(match.modeNum);
      return waitForTelemetryState(() => useTelemetryStore.getState().flight.modeNum === match.modeNum, 2500);
    };

    let switched = await switchNow();
    let armedNow = Boolean(useTelemetryStore.getState().flight.armed);

    // If pilot requested arming too, arm (and retry mode switch if TAKEOFF refused while disarmed).
    if (decision.shouldArm && !armedNow && api.mavlinkArmDisarm) {
      aiStore.setTakeoffProgress('正在解鎖（Arm）…');
      const armSent = await api.mavlinkArmDisarm(true, decision.forceArm);
      if (armSent) {
        armedNow = await waitForTelemetryState(() => useTelemetryStore.getState().flight.armed, 5000);
      }
      if (armedNow && !switched) {
        switched = await switchNow();
      }
    }

    if (!switched) {
      const msgs = useMessagesStore.getState().messages;
      const newCount = Math.max(0, msgs.length - msgCountBefore);
      const latestHint = msgs.slice(0, Math.max(newCount, 3)).find((m) => m.severity <= 4)?.text;
      return {
        status: 'failed',
        mode: match.modeName,
        modeNum: match.modeNum,
        currentMode: useTelemetryStore.getState().flight.mode,
        reason: latestHint
          ? `飛控拒絕切換至 ${match.modeName}：${latestHint}`
          : `無法切換至 ${match.modeName} 模式（請確認 GPS 定位與 Pre-Arm 狀態）。`,
      };
    }

    if (decision.shouldArm && !armedNow) {
      const msgs = useMessagesStore.getState().messages;
      const latestHint = msgs.slice(0, 3).find((m) => m.severity <= 4)?.text;
      return {
        status: 'mode_switched_arm_failed',
        mode: match.modeName,
        modeNum: match.modeNum,
        armed: false,
        reason: latestHint
          ? `已切換至 ${match.modeName}，但解鎖失敗：${latestHint}`
          : `已切換至 ${match.modeName}，但解鎖逾時（請檢查 Pre-Arm 訊息）。`,
      };
    }

    return {
      status: 'mode_switched',
      mode: match.modeName,
      modeNum: match.modeNum,
      armed: armedNow,
      ...(decision.altitudeM !== undefined ? { altitudeM: decision.altitudeM } : {}),
    };
  } finally {
    aiStore.setTakeoffProgress(null);
  }
}
