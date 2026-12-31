import { describe, expect, it, vi } from 'vitest';
import type { GeminiContent } from '../../shared/ai-gemini';
import { formatLiveStatusBrief, runGeminiChat, type LiveStatusSnapshot } from './gemini-agent';

describe('gemini-agent', () => {
  it('runs a multi-turn function-calling loop and preserves thoughtSignature', async () => {
    const seenCalls: unknown[] = [];
    const call = vi.fn(async (body: { contents: unknown[] }) => {
      seenCalls.push(structuredClone(body.contents));
      if (seenCalls.length === 1) {
        return {
          success: true,
          parts: [
            { text: 'checking status', thought: true },
            {
              functionCall: { id: 'fc-1', name: 'get_vehicle_snapshot', args: {} },
              thoughtSignature: 'sig-abc-123',
            },
          ],
          finishReason: 'STOP',
        };
      }
      return {
        success: true,
        parts: [{ text: '目前電量 15.8V，Loiter 模式，已就緒。' }],
        finishReason: 'STOP',
      };
    });

    const executeTool = vi.fn(async (name: string) => {
      expect(name).toBe('get_vehicle_snapshot');
      return { source: 'sitl', battery: { voltage: 15.8 } };
    });

    const res = await runGeminiChat({
      system: 'test system',
      contents: [] as GeminiContent[],
      userText: '回報目前狀態',
      tools: [{ name: 'get_vehicle_snapshot', description: 'snapshot', inputSchema: { type: 'object', properties: {} } }],
      executeTool,
      call,
      model: 'gemini-4-neon',
    });

    expect(res.error).toBeUndefined();
    expect(res.text).toBe('目前電量 15.8V，Loiter 模式，已就緒。');
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(res.executedTools).toEqual([{ name: 'get_vehicle_snapshot', status: 'ok' }]);

    // Verify thoughtSignature survived into the second API call
    const secondCallContents = seenCalls[1] as GeminiContent[];
    expect(secondCallContents).toHaveLength(3);
    expect(secondCallContents[1]?.role).toBe('model');
    expect(secondCallContents[1]?.parts[1]?.thoughtSignature).toBe('sig-abc-123');
    expect(secondCallContents[2]?.role).toBe('user');
    expect(secondCallContents[2]?.parts[0]?.functionResponse?.name).toBe('get_vehicle_snapshot');
    expect(secondCallContents[2]?.parts[0]?.functionResponse?.response).toEqual({
      source: 'sitl',
      battery: { voltage: 15.8 },
    });
  });

  it('formats SITL and real-vehicle status briefs clearly', () => {
    const snap: LiveStatusSnapshot = {
      source: 'sitl',
      connection: {
        connected: true,
        protocol: 'mavlink',
        firmware: 'ardupilot',
        vehicleType: 'copter',
        mavType: 2,
        systemId: 1,
        isStale: false,
        transportType: 'tcp',
      },
      sitl: {
        ardupilotRunning: true,
        ardupilotStarting: false,
        vehicleType: 'copter',
        model: 'quad',
        releaseTrack: 'stable',
        useArduDeckSim: true,
        speedup: 1,
        home: { lat: 25.03, lng: 121.56, alt: 12, heading: 0 },
        px4Running: false,
        px4Starting: false,
        simEngineVehicles: 1,
        recentOutputTail: [],
      },
      flight: { mode: 'Loiter', armed: true, isFlying: true },
      attitude: { roll: 1.2, pitch: -0.5, yaw: 180 },
      position: { lat: 25.03, lon: 121.56, alt: 32, relativeAlt: 20, vx: 0, vy: 0, vz: 0 },
      gps: { fixType: 3, satellites: 18, hdop: 0.7 },
      battery: { voltage: 15.8, current: 12.3, remaining: 82 },
      vfrHud: { airspeed: 0, groundspeed: 0.4, heading: 180, throttle: 42, alt: 20, climb: 0.1 },
      wind: { direction: 0, speed: 0, speedZ: 0 },
      ekf: null,
      rc: { chancount: 8, rssi: 100 },
      recentMessages: [{ severityLabel: 'WARNING', text: 'PreArm: Compass not calibrated', count: 2 }],
      missionItems: 5,
      fleetCount: 1,
      activeVehicleKey: 't1:1.1',
      currentView: 'sitl',
      openLogName: null,
      capturedAtIso: '2026-12-28T01:55:00.000Z',
    };

    const brief = formatLiveStatusBrief(snap);
    expect(brief).toContain('Source: sitl');
    expect(brief).toContain('SITL: ardupilot=running (copter/quad');
    expect(brief).toContain('mode=Loiter, armed=true');
    expect(brief).toContain('15.8V');
    expect(brief).toContain('PreArm: Compass not calibrated (x2)');
  });

  it('forwards streamId and defaults maxOutputTokens to 2048 for low-latency chat', async () => {
    const call = vi.fn(async () => ({
      success: true,
      parts: [{ text: 'OK' }],
      finishReason: 'STOP',
    }));

    const res = await runGeminiChat({
      system: 'sys',
      contents: [],
      userText: 'hi',
      call,
      model: 'gemini-helium',
      streamId: 'stream-123',
    });

    expect(res.text).toBe('OK');
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemini-helium',
        streamId: 'stream-123',
        maxOutputTokens: 2048,
      }),
    );
  });
});
