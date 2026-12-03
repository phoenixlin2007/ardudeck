import type { MissionItem, MissionProgress } from './mission-types.js';
import type { Group } from './mission-group-types.js';

export const TOUCH_LAN_DEFAULT_PORT = 14580;
export const TOUCH_LAN_WS_PATH = '/ws/touch-mission';

export interface TouchLanStatus {
  running: boolean;
  enabled: boolean;
  port: number;
  urls: string[];
  clientCount: number;
  error?: string;
}

export interface TouchLanHostState {
  type: 'state';
  rev: number;
  connection: {
    isConnected: boolean;
    protocol?: string;
    firmware?: string;
    mavType?: number;
    fcVariant?: string;
  };
  telemetry: {
    lat: number;
    lon: number;
    alt: number;
    heading: number;
    mode: string;
    armed: boolean;
    batteryRemaining: number;
    batteryVoltage: number;
    gpsFixType: number;
    gpsSatellites: number;
  };
  mission: {
    items: MissionItem[];
    groups: Group[];
    home: { lat: number; lon: number; alt: number } | null;
    currentSeq: number | null;
    fcSeqOffset: number;
    isLoading: boolean;
    progress: MissionProgress | null;
    error: string | null;
    lastSuccessMessage: string | null;
    canUndo: boolean;
    canRedo: boolean;
  };
}

export interface TouchLanResult {
  type: 'result';
  reqId: string;
  ok: boolean;
  message?: string;
  count?: number;
}

export type TouchLanServerMessage = TouchLanHostState | TouchLanResult;

export type TouchLanCommand =
  | { type: 'addWaypoint'; lat: number; lon: number; alt: number }
  | { type: 'updateWaypoint'; seq: number; updates: Partial<MissionItem> }
  | { type: 'removeWaypoint'; seq: number }
  | { type: 'reorderWaypoints'; fromSeq: number; toSeq: number }
  | { type: 'insertMissionItems'; items: MissionItem[] }
  | { type: 'autoTakeoffRtl'; defaultAltitudeM: number }
  | { type: 'clearMission' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'uploadMission'; reqId: string }
  | { type: 'fetchMission'; reqId: string };

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Runtime guard for incoming WebSocket commands from LAN touch clients.
 */
export function parseTouchLanCommand(raw: string): TouchLanCommand | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object' || typeof obj.type !== 'string') return null;

    switch (obj.type) {
      case 'addWaypoint':
        if (isFiniteNum(obj.lat) && isFiniteNum(obj.lon) && isFiniteNum(obj.alt)) {
          return { type: 'addWaypoint', lat: obj.lat, lon: obj.lon, alt: obj.alt };
        }
        return null;
      case 'updateWaypoint':
        if (isFiniteNum(obj.seq) && obj.updates && typeof obj.updates === 'object') {
          return {
            type: 'updateWaypoint',
            seq: obj.seq,
            updates: obj.updates as Partial<MissionItem>,
          };
        }
        return null;
      case 'removeWaypoint':
        if (isFiniteNum(obj.seq)) {
          return { type: 'removeWaypoint', seq: obj.seq };
        }
        return null;
      case 'reorderWaypoints':
        if (isFiniteNum(obj.fromSeq) && isFiniteNum(obj.toSeq)) {
          return { type: 'reorderWaypoints', fromSeq: obj.fromSeq, toSeq: obj.toSeq };
        }
        return null;
      case 'insertMissionItems':
        if (Array.isArray(obj.items)) {
          return { type: 'insertMissionItems', items: obj.items as MissionItem[] };
        }
        return null;
      case 'autoTakeoffRtl':
        if (isFiniteNum(obj.defaultAltitudeM)) {
          return { type: 'autoTakeoffRtl', defaultAltitudeM: obj.defaultAltitudeM };
        }
        return null;
      case 'clearMission':
        return { type: 'clearMission' };
      case 'undo':
        return { type: 'undo' };
      case 'redo':
        return { type: 'redo' };
      case 'uploadMission':
        if (typeof obj.reqId === 'string' && obj.reqId.length > 0) {
          return { type: 'uploadMission', reqId: obj.reqId };
        }
        return null;
      case 'fetchMission':
        if (typeof obj.reqId === 'string' && obj.reqId.length > 0) {
          return { type: 'fetchMission', reqId: obj.reqId };
        }
        return null;
      default:
        return null;
    }
  } catch {
    return null;
  }
}
