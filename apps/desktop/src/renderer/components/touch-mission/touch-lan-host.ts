import { useEffect } from 'react';
import { create } from 'zustand';
import {
  createDefaultWaypoint,
  createTakeoffWaypoint,
  MAV_CMD,
  MAV_FRAME,
  type MissionItem,
} from '../../../shared/mission-types';
import { getVehicleClass } from '../../../shared/telemetry-types';
import {
  TOUCH_LAN_DEFAULT_PORT,
  type TouchLanCommand,
  type TouchLanHostState,
  type TouchLanStatus,
} from '../../../shared/touch-lan-types';
import { useConnectionStore } from '../../stores/connection-store';
import { useMissionStore } from '../../stores/mission-store';
import { useSurveyStore } from '../../stores/survey-store';
import { useTelemetryStore } from '../../stores/telemetry-store';

interface TouchLanHostStore {
  status: TouchLanStatus;
  setStatus: (status: TouchLanStatus) => void;
}

export const useTouchLanHostStore = create<TouchLanHostStore>((set) => ({
  status: {
    running: false,
    enabled: false,
    port: TOUCH_LAN_DEFAULT_PORT,
    urls: [],
    clientCount: 0,
  },
  setStatus: (status) => set({ status }),
}));

let stateRev = 0;

export function buildHostStateSnapshot(): TouchLanHostState {
  const conn = useConnectionStore.getState().connectionState;
  const telem = useTelemetryStore.getState();
  const mission = useMissionStore.getState();

  return {
    type: 'state',
    rev: ++stateRev,
    connection: {
      isConnected: conn.isConnected,
      protocol: conn.protocol,
      firmware: conn.firmware,
      mavType: conn.mavType,
      fcVariant: conn.fcVariant,
    },
    telemetry: {
      lat: telem.position.lat || telem.gps.lat || 0,
      lon: telem.position.lon || telem.gps.lon || 0,
      alt: telem.position.relativeAlt || telem.position.alt || telem.gps.alt || 0,
      heading: telem.vfrHud.heading || 0,
      mode: telem.flight.mode || '',
      armed: telem.flight.armed,
      batteryRemaining: telem.battery.remaining || 0,
      batteryVoltage: telem.battery.voltage || 0,
      gpsFixType: telem.gps.fixType || 0,
      gpsSatellites: telem.gps.satellites || 0,
    },
    mission: {
      items: mission.missionItems,
      groups: mission.groups,
      home: mission.homePosition,
      currentSeq: mission.currentSeq,
      fcSeqOffset: mission.fcSeqOffset,
      isLoading: mission.isLoading,
      progress: mission.progress,
      error: mission.error,
      lastSuccessMessage: mission.lastSuccessMessage,
      canUndo: mission._canUndo,
      canRedo: mission._canRedo,
    },
  };
}

function executeAutoTakeoffRtl(defaultAltitudeM: number): void {
  const mission = useMissionStore.getState();
  const cur = mission.missionItems;
  if (cur.length === 0) return;

  const conn = useConnectionStore.getState().connectionState;
  const vehicleClass = getVehicleClass(conn.mavType);
  const isAirVehicle = !conn.isConnected || (vehicleClass !== 'rover' && vehicleClass !== 'sub');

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

  const groupId = first.groupId ?? mission.groups[0]?.id;

  if (!hasTakeoff) {
    const takeoff = createTakeoffWaypoint(0, 0, 0, defaultAltitudeM, 15, groupId);
    const lenBefore = useMissionStore.getState().missionItems.length;
    mission.insertMissionItems([takeoff]);
    mission.reorderWaypoints(lenBefore, 0);
  }

  if (!hasEnding) {
    const afterTakeoff = useMissionStore.getState().missionItems;
    const rtl: MissionItem = {
      ...createDefaultWaypoint(
        afterTakeoff.length,
        0,
        0,
        0,
        afterTakeoff[afterTakeoff.length - 1]?.groupId ?? groupId,
      ),
      frame: MAV_FRAME.GLOBAL_RELATIVE_ALT,
      command: MAV_CMD.NAV_RETURN_TO_LAUNCH,
      latitude: 0,
      longitude: 0,
      altitude: 0,
    };
    mission.insertMissionItems([rtl]);
  }
}

async function handleIncomingCommand(cmd: TouchLanCommand): Promise<void> {
  const mission = useMissionStore.getState();
  const api = window.electronAPI;

  switch (cmd.type) {
    case 'addWaypoint':
      mission.addWaypoint(cmd.lat, cmd.lon, cmd.alt);
      break;
    case 'updateWaypoint':
      mission.updateWaypoint(cmd.seq, cmd.updates);
      break;
    case 'removeWaypoint':
      mission.removeWaypoint(cmd.seq);
      break;
    case 'reorderWaypoints':
      mission.reorderWaypoints(cmd.fromSeq, cmd.toSeq);
      break;
    case 'insertMissionItems':
      mission.insertMissionItems(cmd.items);
      break;
    case 'autoTakeoffRtl':
      executeAutoTakeoffRtl(cmd.defaultAltitudeM);
      break;
    case 'clearMission':
      mission.clearMission();
      useSurveyStore.getState().deactivateSurvey();
      break;
    case 'undo':
      mission.undo();
      break;
    case 'redo':
      mission.redo();
      break;
    case 'uploadMission': {
      const ok = await mission.uploadMission();
      api?.touchLanPushResult?.({
        type: 'result',
        reqId: cmd.reqId,
        ok,
        message: ok ? undefined : (useMissionStore.getState().error ?? undefined),
      });
      break;
    }
    case 'fetchMission': {
      await mission.fetchMission();
      const err = useMissionStore.getState().error;
      const count = useMissionStore.getState().missionItems.length;
      api?.touchLanPushResult?.({
        type: 'result',
        reqId: cmd.reqId,
        ok: !err,
        count,
        message: err ?? undefined,
      });
      break;
    }
  }
}

/**
 * Mounted once in the Electron main window to keep LAN iPad clients in sync
 * with ArduDeck's live mission, connection, and telemetry stores.
 */
export function useTouchLanHostBridge(): void {
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.touchLanGetStatus || !api?.touchLanPushState) return;

    let activeClients = 0;
    let telemTimer: number | null = null;
    let immediateTimer: number | null = null;

    const pushNow = () => {
      if (immediateTimer !== null) {
        window.clearTimeout(immediateTimer);
        immediateTimer = null;
      }
      api.touchLanPushState(buildHostStateSnapshot());
    };

    const scheduleImmediatePush = () => {
      if (immediateTimer !== null) return;
      immediateTimer = window.setTimeout(() => {
        immediateTimer = null;
        api.touchLanPushState(buildHostStateSnapshot());
      }, 25);
    };

    const scheduleTelemetryPush = () => {
      if (activeClients === 0 || telemTimer !== null) return;
      telemTimer = window.setTimeout(() => {
        telemTimer = null;
        if (activeClients > 0) {
          api.touchLanPushState(buildHostStateSnapshot());
        }
      }, 200);
    };

    const applyStatus = (status: TouchLanStatus) => {
      const prevClients = activeClients;
      activeClients = status.clientCount;
      useTouchLanHostStore.getState().setStatus(status);
      if (status.clientCount > prevClients) {
        pushNow();
      }
    };

    void api.touchLanGetStatus().then((st) => {
      applyStatus(st);
      // Seed main process lastStateJson so the very first connecting iPad gets instant state.
      pushNow();
    }).catch(() => {});

    const unsubStatus = api.onTouchLanStatus(applyStatus);
    const unsubCmd = api.onTouchLanCommand((cmd) => {
      void handleIncomingCommand(cmd).then(() => {
        scheduleImmediatePush();
      });
    });

    const unsubMission = useMissionStore.subscribe(() => scheduleImmediatePush());
    const unsubConn = useConnectionStore.subscribe(() => scheduleImmediatePush());
    const unsubTelem = useTelemetryStore.subscribe(() => scheduleTelemetryPush());

    return () => {
      if (telemTimer !== null) window.clearTimeout(telemTimer);
      if (immediateTimer !== null) window.clearTimeout(immediateTimer);
      unsubStatus();
      unsubCmd();
      unsubMission();
      unsubConn();
      unsubTelem();
    };
  }, []);
}
