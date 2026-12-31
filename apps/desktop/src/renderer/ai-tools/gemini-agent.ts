import {
  DEFAULT_GEMINI_CHAT_MAX_OUTPUT_TOKENS,
  buildGeminiFunctionDeclarations,
  pruneGeminiHistory,
  type GeminiContent,
  type GeminiFunctionDeclaration,
  type GeminiPart,
  type GeminiThinkingLevel,
} from '../../shared/ai-gemini';
import { useActiveVehicleStore } from '../stores/active-vehicle-store';
import { useArduPilotSitlStore } from '../stores/ardupilot-sitl-store';
import { useConnectionStore } from '../stores/connection-store';
import { useLogStore } from '../stores/log-store';
import { useMessagesStore } from '../stores/messages-store';
import { useMissionStore } from '../stores/mission-store';
import { useNavigationStore } from '../stores/navigation-store';
import { usePx4SitlStore } from '../stores/px4-sitl-store';
import { useSimStateStore } from '../stores/sim-state-store';
import { useTelemetryStore } from '../stores/telemetry-store';

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function pick(obj: Rec | undefined, keys: string[]): Record<string, unknown> | null {
  if (!obj) return null;
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = obj[k] ?? null;
  return out;
}

function roundNum(v: unknown, digits = 2): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

export interface LiveStatusSnapshot {
  source: 'sitl' | 'vehicle' | 'disconnected';
  connection: {
    connected: boolean;
    protocol: string | null;
    firmware: string | null;
    vehicleType: string | null;
    mavType: number | null;
    systemId: number | null;
    isStale: boolean;
    transportType: string | null;
  };
  sitl: {
    ardupilotRunning: boolean;
    ardupilotStarting: boolean;
    vehicleType: string;
    model: string;
    releaseTrack: string;
    useArduDeckSim: boolean;
    speedup: number;
    home: { lat: number; lng: number; alt: number; heading: number } | null;
    px4Running: boolean;
    px4Starting: boolean;
    simEngineVehicles: number;
    recentOutputTail: string[];
  };
  flight: Record<string, unknown> | null;
  attitude: Record<string, unknown> | null;
  position: Record<string, unknown> | null;
  gps: Record<string, unknown> | null;
  battery: Record<string, unknown> | null;
  vfrHud: Record<string, unknown> | null;
  wind: Record<string, unknown> | null;
  ekf: Record<string, unknown> | null;
  rc: { chancount: number; rssi: number } | null;
  recentMessages: Array<{ severityLabel: string; text: string; count: number }>;
  missionItems: number;
  fleetCount: number;
  activeVehicleKey: string | null;
  currentView: string;
  openLogName: string | null;
  capturedAtIso: string;
}

/**
 * Capture a rich, compact snapshot of the current ArduDeck state — covering
 * both SITL (ArduPilot / PX4 / ArduDeck Sim Engine) and real connected aircraft.
 */
export function buildLiveStatusSnapshot(): LiveStatusSnapshot {
  const c = useConnectionStore.getState().connectionState;
  const t = useTelemetryStore.getState() as unknown as Record<string, Rec | undefined>;
  const sitl = useArduPilotSitlStore.getState();
  const px4 = usePx4SitlStore.getState();
  const simVehicles = useSimStateStore.getState().vehicles;
  const msgs = useMessagesStore.getState().messages;
  const active = useActiveVehicleStore.getState();
  const logPath = useLogStore.getState().currentLogPath;
  const missionCount = useMissionStore.getState().missionItems?.length ?? 0;

  const isSitlActive = !!(sitl.isRunning || sitl.isStarting || px4.isRunning || px4.isStarting || simVehicles.size > 0);
  const source: LiveStatusSnapshot['source'] = c.isConnected
    ? isSitlActive
      ? 'sitl'
      : 'vehicle'
    : isSitlActive
      ? 'sitl'
      : 'disconnected';

  const rcObj = t.rcChannels;
  const rawAtt = pick(t.attitude, ['roll', 'pitch', 'yaw']);
  const att = rawAtt
    ? {
        roll: roundNum(rawAtt.roll, 1),
        pitch: roundNum(rawAtt.pitch, 1),
        yaw: roundNum(rawAtt.yaw, 1),
      }
    : null;
  const rawPos = pick(t.position, ['lat', 'lon', 'alt', 'relativeAlt', 'vx', 'vy', 'vz']);
  const pos = rawPos
    ? {
        lat: roundNum(rawPos.lat, 6),
        lon: roundNum(rawPos.lon, 6),
        alt: roundNum(rawPos.alt, 1),
        relativeAlt: roundNum(rawPos.relativeAlt, 1),
        vx: roundNum(rawPos.vx, 2),
        vy: roundNum(rawPos.vy, 2),
        vz: roundNum(rawPos.vz, 2),
      }
    : null;
  const rawGps = pick(t.gps, ['fixType', 'satellites', 'hdop']);
  const gps = rawGps
    ? {
        fixType: rawGps.fixType,
        satellites: rawGps.satellites,
        hdop: roundNum(rawGps.hdop, 2),
      }
    : null;
  const rawBatt = pick(t.battery, ['voltage', 'current', 'remaining']);
  const battery = rawBatt
    ? {
        voltage: roundNum(rawBatt.voltage, 2),
        current: roundNum(rawBatt.current, 2),
        remaining: rawBatt.remaining,
      }
    : null;
  const rawHud = pick(t.vfrHud, ['airspeed', 'groundspeed', 'heading', 'throttle', 'alt', 'climb']);
  const vfrHud = rawHud
    ? {
        airspeed: roundNum(rawHud.airspeed, 1),
        groundspeed: roundNum(rawHud.groundspeed, 1),
        heading: roundNum(rawHud.heading, 0),
        throttle: roundNum(rawHud.throttle, 0),
        alt: roundNum(rawHud.alt, 1),
        climb: roundNum(rawHud.climb, 2),
      }
    : null;

  return {
    source,
    connection: {
      connected: !!c.isConnected,
      protocol: c.protocol ?? null,
      firmware: c.firmware ?? null,
      vehicleType: c.vehicleType ?? null,
      mavType: typeof c.mavType === 'number' ? c.mavType : null,
      systemId: typeof c.systemId === 'number' ? c.systemId : null,
      isStale: !!c.isStale,
      transportType: (c as unknown as Rec).transportType ?? null,
    },
    sitl: {
      ardupilotRunning: !!sitl.isRunning,
      ardupilotStarting: !!sitl.isStarting,
      vehicleType: sitl.vehicleType,
      model: sitl.model,
      releaseTrack: sitl.releaseTrack,
      useArduDeckSim: !!sitl.useArduDeckSim,
      speedup: sitl.speedup,
      home: sitl.runningHome ?? sitl.homeLocation ?? null,
      px4Running: !!px4.isRunning,
      px4Starting: !!px4.isStarting,
      simEngineVehicles: simVehicles.size,
      recentOutputTail: sitl.isRunning || sitl.isStarting ? sitl.output.slice(-12) : [],
    },
    flight: pick(t.flight, ['mode', 'armed', 'isFlying']),
    attitude: att,
    position: pos,
    gps,
    battery,
    vfrHud,
    wind: pick(t.wind, ['direction', 'speed', 'speedZ']),
    ekf: t.ekf ? { ...t.ekf } : null,
    rc: rcObj
      ? {
          chancount: Number(rcObj.chancount ?? 0),
          rssi: Number(rcObj.rssi ?? 0),
        }
      : null,
    // useMessagesStore keeps newest first; expose up to 15 latest items.
    recentMessages: msgs.slice(0, 15).map((m) => ({
      severityLabel: m.severityLabel,
      text: m.text,
      count: m.count,
    })),
    missionItems: missionCount,
    fleetCount: Object.keys(active.knownVehicles).length,
    activeVehicleKey: active.activeVehicleKey ?? null,
    currentView: useNavigationStore.getState().currentView,
    openLogName: logPath ? (logPath.split(/[\\/]/).pop() ?? 'log') : null,
    capturedAtIso: new Date().toISOString(),
  };
}

/** Concise real-time context block appended to the AI assistant system prompt. */
export function formatLiveStatusBrief(snap: LiveStatusSnapshot): string {
  const lines: string[] = [
    `[LIVE ARDUDECK STATUS @ ${snap.capturedAtIso}]`,
    `Source: ${snap.source} | View: ${snap.currentView} | Connected: ${snap.connection.connected}`,
  ];
  if (snap.connection.connected) {
    lines.push(
      `Vehicle: ${snap.connection.firmware ?? 'unknown'} ${snap.connection.vehicleType ?? ''} (sysid ${snap.connection.systemId ?? '?'}, stale=${snap.connection.isStale})`,
      `Flight: mode=${snap.flight?.mode ?? 'Unknown'}, armed=${snap.flight?.armed ?? false}, flying=${snap.flight?.isFlying ?? false}`,
      `Battery: ${snap.battery?.voltage ?? '?'}V / ${snap.battery?.current ?? '?'}A / ${snap.battery?.remaining ?? '?'}%`,
      `GPS: fix=${snap.gps?.fixType ?? 0}, sats=${snap.gps?.satellites ?? 0}, hdop=${snap.gps?.hdop ?? '?'}`,
      `Position: lat=${snap.position?.lat ?? 0}, lon=${snap.position?.lon ?? 0}, relAlt=${snap.position?.relativeAlt ?? 0}m, msl=${snap.position?.alt ?? 0}m`,
      `Attitude: roll=${snap.attitude?.roll ?? 0}°, pitch=${snap.attitude?.pitch ?? 0}°, yaw=${snap.attitude?.yaw ?? 0}°`,
      `HUD: gs=${snap.vfrHud?.groundspeed ?? 0}m/s, as=${snap.vfrHud?.airspeed ?? 0}m/s, climb=${snap.vfrHud?.climb ?? 0}m/s, thr=${snap.vfrHud?.throttle ?? 0}%`,
    );
  }
  if (snap.sitl.ardupilotRunning || snap.sitl.ardupilotStarting || snap.sitl.px4Running || snap.sitl.px4Starting) {
    lines.push(
      `SITL: ardupilot=${snap.sitl.ardupilotRunning ? 'running' : snap.sitl.ardupilotStarting ? 'starting' : 'stopped'} (${snap.sitl.vehicleType}/${snap.sitl.model}, track=${snap.sitl.releaseTrack}, speedup=${snap.sitl.speedup}x, simEngine=${snap.sitl.useArduDeckSim}), px4=${snap.sitl.px4Running ? 'running' : snap.sitl.px4Starting ? 'starting' : 'stopped'}`,
    );
  } else {
    lines.push('SITL: stopped');
  }
  lines.push(
    `Mission items: ${snap.missionItems} | Fleet count: ${snap.fleetCount} | Open log: ${snap.openLogName ?? 'none'}`,
  );
  if (snap.recentMessages.length > 0) {
    lines.push('Latest MAVLink messages:'); // i18n-exempt
    for (const m of snap.recentMessages.slice(0, 8)) {
      lines.push(`  [${m.severityLabel}] ${m.text}${m.count > 1 ? ` (x${m.count})` : ''}`);
    }
  }
  return lines.join('\n');
}

export type GeminiProxyCall = (body: {
  model?: string;
  thinkingLevel?: GeminiThinkingLevel;
  system: string;
  contents: unknown[];
  tools?: unknown[];
  maxOutputTokens?: number;
  streamId?: string;
}) => Promise<{ success: boolean; parts?: unknown[]; finishReason?: string; error?: string }>;

/**
 * Run a multi-turn Gemini 4 function-calling loop.
 * Preserves raw model parts (including `thought` and `thoughtSignature`) so
 * Gemini 4 thinking + tool calling works reliably across turns, while pruning
 * older completed history turns to keep latency low.
 */
export async function runGeminiChat(opts: {
  system: string;
  contents: GeminiContent[];
  userText: string;
  tools?: ReadonlyArray<{ name: string; description: string; input_schema?: unknown; inputSchema?: unknown }>;
  executeTool?: (name: string, args: Record<string, unknown>) => unknown | Promise<unknown>;
  call: GeminiProxyCall;
  model?: string;
  thinkingLevel?: GeminiThinkingLevel;
  maxIterations?: number;
  maxOutputTokens?: number;
  maxHistoryTurns?: number;
  streamId?: string;
  onToolUpdate?: (tools: Array<{ name: string; status: 'running' | 'ok' | 'error'; summary?: string }>) => void;
  isCancelled?: () => boolean;
}): Promise<{ text: string; contents: GeminiContent[]; executedTools: Array<{ name: string; status: 'ok' | 'error'; summary?: string }>; error?: string }> {
  const prunedHistory = pruneGeminiHistory(opts.contents, opts.maxHistoryTurns ?? 8);
  const contents: GeminiContent[] = [
    ...prunedHistory,
    { role: 'user', parts: [{ text: opts.userText }] },
  ];
  const toolDecls: GeminiFunctionDeclaration[] = opts.tools ? buildGeminiFunctionDeclarations(opts.tools) : [];
  const maxIter = opts.maxIterations ?? 8;
  const executedTools: Array<{ name: string; status: 'ok' | 'error'; summary?: string }> = [];

  for (let i = 0; i < maxIter; i++) {
    if (opts.isCancelled?.()) {
      return { text: '', contents, executedTools, error: '已停止' };
    }

    const res = await opts.call({
      model: opts.model,
      thinkingLevel: opts.thinkingLevel,
      system: opts.system,
      contents,
      ...(toolDecls.length > 0 ? { tools: toolDecls } : {}),
      maxOutputTokens: opts.maxOutputTokens ?? DEFAULT_GEMINI_CHAT_MAX_OUTPUT_TOKENS,
      ...(opts.streamId ? { streamId: opts.streamId } : {}),
    });

    if (opts.isCancelled?.()) {
      return { text: '', contents, executedTools, error: '已停止' };
    }

    if (!res.success) {
      return { text: '', contents, executedTools, error: res.error ?? 'Gemini request failed' }; // i18n-exempt
    }

    const parts = (Array.isArray(res.parts) ? res.parts : []) as GeminiPart[];
    const functionCalls = parts.filter((p) => p.functionCall && typeof p.functionCall.name === 'string');

    if (functionCalls.length > 0 && opts.executeTool) {
      // Push exact model turn (preserving thought / thoughtSignature on every part).
      contents.push({ role: 'model', parts });

      const responseParts: GeminiPart[] = [];
      for (const p of functionCalls) {
        const fc = p.functionCall!;
        const name = fc.name;
        const args = (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, unknown>;

        const badgeIdx = executedTools.length;
        const runningList = [
          ...executedTools,
          { name, status: 'running' as const },
        ];
        opts.onToolUpdate?.(runningList);

        let result: unknown;
        let ok = true;
        try {
          result = await opts.executeTool(name, args);
        } catch (err) {
          ok = false;
          result = { error: err instanceof Error ? err.message : String(err) };
        }

        const summary = ok ? undefined : String((result as Rec)?.error ?? 'error').slice(0, 80);
        executedTools[badgeIdx] = { name, status: ok ? 'ok' : 'error', ...(summary ? { summary } : {}) };
        opts.onToolUpdate?.([...executedTools]);

        // Gemini expects `response` to be a JSON object.
        const responseObj: Record<string, unknown> =
          result && typeof result === 'object' && !Array.isArray(result)
            ? (result as Record<string, unknown>)
            : { result: result ?? null };

        responseParts.push({
          functionResponse: {
            ...(fc.id ? { id: fc.id } : {}),
            name,
            response: responseObj,
          },
        });
      }

      contents.push({ role: 'user', parts: responseParts });
      continue;
    }

    const text = parts
      .filter((p) => !p.thought && typeof p.text === 'string')
      .map((p) => p.text!)
      .join('');
    if (parts.length > 0) {
      contents.push({ role: 'model', parts });
    }
    return { text, contents, executedTools };
  }

  return {
    text: '',
    contents,
    executedTools,
    error: `已達到工具查詢上限 (${maxIter} 輪)，請縮小問題範圍再試一次。`,
  };
}
