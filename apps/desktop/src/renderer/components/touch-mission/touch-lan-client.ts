import { useEffect } from 'react';
import { create } from 'zustand';
import type { ConnectionState } from '../../../shared/ipc-channels';
import {
  TOUCH_LAN_WS_PATH,
  type TouchLanCommand,
  type TouchLanHostState,
  type TouchLanResult,
  type TouchLanServerMessage,
} from '../../../shared/touch-lan-types';
import { useConnectionStore } from '../../stores/connection-store';
import { useMissionStore } from '../../stores/mission-store';
import { useTelemetryStore } from '../../stores/telemetry-store';

export type TouchLanClientLinkState = 'idle' | 'connecting' | 'connected' | 'offline';

interface TouchLanClientStore {
  linkState: TouchLanClientLinkState;
  hostAddress: string;
  setLinkState: (linkState: TouchLanClientLinkState) => void;
  setHostAddress: (hostAddress: string) => void;
}

export const useTouchLanClientStore = create<TouchLanClientStore>((set) => ({
  linkState: 'idle',
  hostAddress: '',
  setLinkState: (linkState) => set({ linkState }),
  setHostAddress: (hostAddress) => set({ hostAddress }),
}));

let activeSocket: WebSocket | null = null;
const pendingResults = new Map<string, (res: TouchLanResult) => void>();
let reqCounter = 0;

function applyRemoteHostState(msg: TouchLanHostState): void {
  // 1. Sync connection state
  useConnectionStore.setState((prev) => ({
    connectionState: {
      ...prev.connectionState,
      isConnected: msg.connection.isConnected,
      protocol: msg.connection.protocol as ConnectionState['protocol'],
      firmware: msg.connection.firmware as ConnectionState['firmware'],
      mavType: msg.connection.mavType,
      fcVariant: msg.connection.fcVariant,
    },
  }));

  // 2. Sync telemetry state
  useTelemetryStore.setState((prev) => ({
    position: {
      ...prev.position,
      lat: msg.telemetry.lat,
      lon: msg.telemetry.lon,
      alt: msg.telemetry.alt,
      relativeAlt: msg.telemetry.alt,
    },
    gps: {
      ...prev.gps,
      fixType: msg.telemetry.gpsFixType,
      satellites: msg.telemetry.gpsSatellites,
      lat: msg.telemetry.lat,
      lon: msg.telemetry.lon,
      alt: msg.telemetry.alt,
    },
    vfrHud: {
      ...prev.vfrHud,
      heading: msg.telemetry.heading,
    },
    battery: {
      ...prev.battery,
      remaining: msg.telemetry.batteryRemaining,
      voltage: msg.telemetry.batteryVoltage,
    },
    flight: {
      ...prev.flight,
      mode: msg.telemetry.mode,
      armed: msg.telemetry.armed,
    },
  }));

  // 3. Sync mission state via existing applyMissionMirror + UI progress flags
  const missionStore = useMissionStore.getState();
  missionStore.applyMissionMirror({
    items: msg.mission.items,
    groups: msg.mission.groups,
    home: msg.mission.home,
    fcSeqOffset: msg.mission.fcSeqOffset,
  });
  useMissionStore.setState((prev) => {
    const validSelection =
      prev.selectedSeq !== null && prev.selectedSeq < msg.mission.items.length
        ? prev.selectedSeq
        : null;
    return {
      selectedSeq: validSelection,
      currentSeq: msg.mission.currentSeq,
      isLoading: msg.mission.isLoading,
      progress: msg.mission.progress,
      error: msg.mission.error,
      lastSuccessMessage: msg.mission.lastSuccessMessage,
      _canUndo: msg.mission.canUndo,
      _canRedo: msg.mission.canRedo,
    };
  });
}

export function sendTouchLanCommand(cmd: TouchLanCommand): boolean {
  if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN) return false;
  try {
    activeSocket.send(JSON.stringify(cmd));
    return true;
  } catch {
    return false;
  }
}

export function sendTouchLanRequest(
  type: 'uploadMission' | 'fetchMission',
  timeoutMs = 15000,
): Promise<TouchLanResult | null> {
  const reqId = `req-${Date.now()}-${++reqCounter}`;
  if (!sendTouchLanCommand({ type, reqId })) {
    return Promise.resolve(null);
  }
  return new Promise<TouchLanResult | null>((resolve) => {
    const timer = window.setTimeout(() => {
      pendingResults.delete(reqId);
      resolve(null);
    }, timeoutMs);
    pendingResults.set(reqId, (res) => {
      window.clearTimeout(timer);
      resolve(res);
    });
  });
}

/**
 * Connects a remote browser (e.g. iPad Safari over Wi-Fi) to the host ArduDeck
 * WebSocket companion bridge with automatic reconnection.
 */
export function useTouchLanRemoteClient(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProto}//${window.location.host}${TOUCH_LAN_WS_PATH}`;
    useTouchLanClientStore.getState().setHostAddress(window.location.host);

    let disposed = false;
    let reconnectDelay = 1200;
    let reconnectTimer: number | null = null;
    let ws: WebSocket | null = null;

    const connect = () => {
      if (disposed) return;
      useTouchLanClientStore.getState().setLinkState('connecting');
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        useTouchLanClientStore.getState().setLinkState('offline');
        return;
      }

      ws.onopen = () => {
        if (disposed) {
          ws?.close();
          return;
        }
        activeSocket = ws;
        reconnectDelay = 1200;
        useTouchLanClientStore.getState().setLinkState('connected');
      };

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data) as TouchLanServerMessage;
          if (msg.type === 'state') {
            applyRemoteHostState(msg);
          } else if (msg.type === 'result') {
            const resolver = pendingResults.get(msg.reqId);
            if (resolver) {
              pendingResults.delete(msg.reqId);
              resolver(msg);
            }
          }
        } catch {
          // Ignore malformed server payload
        }
      };

      ws.onclose = () => {
        if (activeSocket === ws) activeSocket = null;
        if (disposed) return;
        useTouchLanClientStore.getState().setLinkState('offline');
        reconnectTimer = window.setTimeout(() => {
          reconnectDelay = Math.min(4000, Math.round(reconnectDelay * 1.4));
          connect();
        }, reconnectDelay);
      };

      ws.onerror = () => {
        // onclose follows and triggers reconnect
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (activeSocket === ws) activeSocket = null;
      try {
        ws?.close();
      } catch {
        // Ignore
      }
      pendingResults.clear();
      useTouchLanClientStore.getState().setLinkState('idle');
    };
  }, [enabled]);
}
