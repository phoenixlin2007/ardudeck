import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  haversineMeters,
  proposeFlightMode,
  proposeGoto,
  proposeTakeoff,
  searchLocation,
} from './navigation-tools';
import { useAiAssistantStore } from '../stores/ai-assistant-store';
import { useConnectionStore } from '../stores/connection-store';
import { useTelemetryStore } from '../stores/telemetry-store';
import { useMissionStore } from '../stores/mission-store';

describe('navigation-tools', () => {
  beforeEach(() => {
    useAiAssistantStore.getState().clear();
    useConnectionStore.setState({
      connectionState: {
        ...useConnectionStore.getState().connectionState,
        isConnected: true,
        protocol: 'mavlink',
        firmware: 'ardupilot',
      },
    });
    useTelemetryStore.setState({
      position: { lat: 25.0308, lon: 121.564468, alt: 32, relativeAlt: 20, vx: 0, vy: 0, vz: 0 },
      flight: { mode: 'Loiter', modeNum: 5, armed: true, isFlying: true },
    });
  });

  it('computes accurate haversine distance', () => {
    // ~350 m from 25.0308 to Taipei 101 (25.033964)
    const d = haversineMeters(25.0308, 121.564468, 25.033964, 121.564468);
    expect(d).toBeGreaterThan(340);
    expect(d).toBeLessThan(365);
  });

  it('falls back to built-in Taipei 101 coordinates when geocoder is offline', async () => {
    const res = await searchLocation('台北 101');
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.results[0]?.lat).toBeCloseTo(25.033964, 4);
    expect(res.results[0]?.lng).toBeCloseTo(121.564468, 4);
    expect(res.results[0]?.distanceM).toBeGreaterThan(300);
  });

  it('waits for pilot confirmation in proposeGoto and supports add-to-mission or cancel', async () => {
    const addSpy = vi.spyOn(useMissionStore.getState(), 'addWaypoint').mockImplementation(() => {});

    const p1 = proposeGoto({ name: '台北 101', lat: 25.033964, lng: 121.564468, altitudeM: 45 });
    expect(useAiAssistantStore.getState().pendingGoto?.name).toBe('台北 101');
    expect(useAiAssistantStore.getState().pendingGoto?.altitudeM).toBe(45);
    useAiAssistantStore.getState().resolvePendingGoto({ action: 'mission', altitudeM: 60 });
    const r1 = await p1;
    expect(r1.status).toBe('added_to_mission');
    expect(addSpy).toHaveBeenCalledWith(25.033964, 121.564468, 60);

    const p2 = proposeGoto({ name: '台北 101', lat: 25.033964, lng: 121.564468 });
    useAiAssistantStore.getState().resolvePendingGoto({ action: 'cancel' });
    const r2 = await p2;
    expect(r2.status).toBe('cancelled');
    addSpy.mockRestore();
  });

  it('dispatches mavlinkGoto when pilot confirms flying while armed', async () => {
    const mavlinkGoto = vi.fn(async () => true);
    (globalThis as unknown as { window?: unknown }).window = {
      electronAPI: { mavlinkGoto },
    };

    const p = proposeGoto({ name: '台北 101', lat: 25.033964, lng: 121.564468, altitudeM: 50 });
    useAiAssistantStore.getState().resolvePendingGoto({ action: 'fly', altitudeM: 55 });
    const res = await p;

    expect(res.status).toBe('dispatched');
    expect(res.altitudeM).toBe(55);
    expect(mavlinkGoto).toHaveBeenCalledWith(25.033964, 121.564468, 55, 6);
  });

  it('auto-arms and launches a copter to 100m after pilot confirms proposeTakeoff', async () => {
    useConnectionStore.setState({
      connectionState: {
        ...useConnectionStore.getState().connectionState,
        isConnected: true,
        protocol: 'mavlink',
        firmware: 'ardupilot',
        mavType: 2, // MAV_TYPE_QUADROTOR -> copter
        isSitl: true,
      },
    });
    useTelemetryStore.setState({
      gps: { fixType: 3, satellites: 12, hdop: 0.9, vdop: 1.0, lat: 25.03, lon: 121.56, alt: 10 },
      position: { lat: 25.03, lon: 121.56, alt: 10, relativeAlt: 0, vx: 0, vy: 0, vz: 0 },
      flight: { mode: 'Loiter', modeNum: 5, armed: false, isFlying: false },
    });

    const mavlinkSetMode = vi.fn(async (modeNum: number) => {
      useTelemetryStore.setState((s) => ({ flight: { ...s.flight, modeNum } }));
      return true;
    });
    const mavlinkArmDisarm = vi.fn(async (arm: boolean) => {
      useTelemetryStore.setState((s) => ({ flight: { ...s.flight, armed: arm } }));
      return true;
    });
    const mavlinkTakeoff = vi.fn(async () => true);

    (globalThis as unknown as { window?: unknown }).window = {
      electronAPI: { mavlinkSetMode, mavlinkArmDisarm, mavlinkTakeoff },
    };

    const p = proposeTakeoff({ altitudeM: 100, reason: '使用者要求起飛到 100 米' });
    const pending = useAiAssistantStore.getState().pendingTakeoff;
    expect(pending?.vehicleClass).toBe('copter');
    expect(pending?.altitudeM).toBe(100);
    // Must not arm or send takeoff before pilot confirms
    expect(mavlinkArmDisarm).not.toHaveBeenCalled();
    expect(mavlinkTakeoff).not.toHaveBeenCalled();

    useAiAssistantStore.getState().resolvePendingTakeoff({ action: 'takeoff', altitudeM: 100, forceArm: false });
    const res = await p;

    expect(res.status).toBe('takeoff_started');
    expect(res.vehicleClass).toBe('copter');
    expect(res.altitudeM).toBe(100);
    expect(res.behavior).toBe('climb_and_hover');
    expect(mavlinkSetMode).toHaveBeenCalledWith(0); // Stabilize
    expect(mavlinkArmDisarm).toHaveBeenCalledWith(true, false);
    expect(mavlinkSetMode).toHaveBeenCalledWith(4); // Guided
    expect(mavlinkTakeoff).toHaveBeenCalledWith(100);
  });

  it('sets TKOFF_ALT and switches fixed-wing plane to TAKEOFF mode (climb & loiter) after confirmation', async () => {
    useConnectionStore.setState({
      connectionState: {
        ...useConnectionStore.getState().connectionState,
        isConnected: true,
        protocol: 'mavlink',
        firmware: 'ardupilot',
        mavType: 1, // MAV_TYPE_FIXED_WING -> plane
        isSitl: true,
      },
    });
    useTelemetryStore.setState({
      gps: { fixType: 3, satellites: 12, hdop: 0.9, vdop: 1.0, lat: 25.03, lon: 121.56, alt: 10 },
      position: { lat: 25.03, lon: 121.56, alt: 10, relativeAlt: 0, vx: 0, vy: 0, vz: 0 },
      flight: { mode: 'Manual', modeNum: 0, armed: false, isFlying: false },
    });

    const mavlinkSetMode = vi.fn(async (modeNum: number) => {
      useTelemetryStore.setState((s) => ({ flight: { ...s.flight, modeNum } }));
      return true;
    });
    const mavlinkArmDisarm = vi.fn(async (arm: boolean) => {
      useTelemetryStore.setState((s) => ({ flight: { ...s.flight, armed: arm } }));
      return true;
    });
    const mavlinkTakeoff = vi.fn(async () => true);
    const setParameter = vi.fn(async () => true);

    (globalThis as unknown as { window?: unknown }).window = {
      electronAPI: { mavlinkSetMode, mavlinkArmDisarm, mavlinkTakeoff, setParameter },
    };

    const p = proposeTakeoff({ altitudeM: 100 });
    expect(useAiAssistantStore.getState().pendingTakeoff?.vehicleClass).toBe('plane');
    useAiAssistantStore.getState().resolvePendingTakeoff({ action: 'takeoff', altitudeM: 100, forceArm: false });
    const res = await p;

    expect(res.status).toBe('takeoff_started');
    expect(res.vehicleClass).toBe('plane');
    expect(res.mode).toBe('TAKEOFF');
    expect(res.behavior).toBe('climb_and_loiter');
    expect(mavlinkArmDisarm).toHaveBeenCalledWith(true, false);
    expect(setParameter).toHaveBeenCalledWith('TKOFF_ALT', 100, 9);
    expect(mavlinkSetMode).toHaveBeenCalledWith(13); // ArduPlane TAKEOFF mode
  });

  it('refuses takeoff for unsupported surface vehicles (rover) and supports cancellation', async () => {
    useConnectionStore.setState({
      connectionState: {
        ...useConnectionStore.getState().connectionState,
        isConnected: true,
        protocol: 'mavlink',
        firmware: 'ardupilot',
        mavType: 10, // MAV_TYPE_GROUND_ROVER
      },
    });
    const roverRes = await proposeTakeoff({ altitudeM: 20 });
    expect(roverRes.status).toBe('refused');

    useConnectionStore.setState({
      connectionState: {
        ...useConnectionStore.getState().connectionState,
        mavType: 2, // copter
      },
    });
    const p = proposeTakeoff({ altitudeM: 50 });
    useAiAssistantStore.getState().resolvePendingTakeoff({ action: 'cancel' });
    const cancelRes = await p;
    expect(cancelRes.status).toBe('cancelled');
  });

  it('switches fixed-wing plane to TAKEOFF mode after pilot confirmation in proposeFlightMode', async () => {
    useConnectionStore.setState({
      connectionState: {
        ...useConnectionStore.getState().connectionState,
        isConnected: true,
        protocol: 'mavlink',
        firmware: 'ardupilot',
        mavType: 1, // plane
        isSitl: true,
      },
    });
    useTelemetryStore.setState({
      flight: { mode: 'Manual', modeNum: 0, armed: false, isFlying: false },
    });

    const mavlinkSetMode = vi.fn(async (modeNum: number) => {
      useTelemetryStore.setState((s) => ({ flight: { ...s.flight, modeNum, mode: 'Takeoff' } }));
      return true;
    });
    const mavlinkArmDisarm = vi.fn(async (arm: boolean) => {
      useTelemetryStore.setState((s) => ({ flight: { ...s.flight, armed: arm } }));
      return true;
    });
    const setParameter = vi.fn(async () => true);

    (globalThis as unknown as { window?: unknown }).window = {
      electronAPI: { mavlinkSetMode, mavlinkArmDisarm, setParameter },
    };

    const p = proposeFlightMode({ mode: 'TAKEOFF', altitudeM: 80, arm: true, reason: '定翼機切換起飛模式' });
    const pending = useAiAssistantStore.getState().pendingMode;
    expect(pending?.modeName).toBe('Takeoff');
    expect(pending?.modeNum).toBe(13);
    expect(pending?.isTakeoffMode).toBe(true);
    // Must not send mode switch before pilot clicks Confirm
    expect(mavlinkSetMode).not.toHaveBeenCalled();

    useAiAssistantStore.getState().resolvePendingMode({
      action: 'switch',
      shouldArm: true,
      forceArm: false,
      altitudeM: 80,
    });
    const res = await p;

    expect(res.status).toBe('mode_switched');
    expect(res.mode).toBe('Takeoff');
    expect(res.armed).toBe(true);
    expect(setParameter).toHaveBeenCalledWith('TKOFF_ALT', 80, 9);
    expect(mavlinkSetMode).toHaveBeenCalledWith(13);
    expect(mavlinkArmDisarm).toHaveBeenCalledWith(true, false);
  });

  it('delegates copter TAKEOFF mode request to proposeTakeoff confirmation card', async () => {
    useConnectionStore.setState({
      connectionState: {
        ...useConnectionStore.getState().connectionState,
        isConnected: true,
        protocol: 'mavlink',
        firmware: 'ardupilot',
        mavType: 2, // copter
        isSitl: true,
      },
    });
    useTelemetryStore.setState({
      flight: { mode: 'Stabilize', modeNum: 0, armed: false, isFlying: false },
    });

    const p = proposeFlightMode({ mode: '起飛', altitudeM: 60 });
    expect(useAiAssistantStore.getState().pendingTakeoff?.vehicleClass).toBe('copter');
    expect(useAiAssistantStore.getState().pendingTakeoff?.altitudeM).toBe(60);
    useAiAssistantStore.getState().resolvePendingTakeoff({ action: 'cancel' });
    const res = await p;
    expect(res.status).toBe('cancelled');
  });
});
