import { create } from 'zustand';
import type { GeminiContent } from '../../shared/ai-gemini';
import type { FirmwareSource } from '../../shared/firmware-types';
import type { ArduPilotVehicleClass } from '../../shared/telemetry-types';

export interface AiToolBadge {
  name: string;
  status: 'running' | 'ok' | 'error';
  summary?: string;
}

export interface AiDisplayMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  tools?: AiToolBadge[];
  model?: string;
}

export interface PendingGotoProposal {
  id: string;
  name: string;
  lat: number;
  lng: number;
  altitudeM: number;
  speedMs?: number;
  reason?: string;
  distanceM: number | null;
  armed: boolean;
  connected: boolean;
}

export type GotoDecision =
  | { action: 'fly'; altitudeM: number; speedMs?: number }
  | { action: 'mission'; altitudeM: number }
  | { action: 'cancel' };

export interface PendingTakeoffProposal {
  id: string;
  altitudeM: number;
  vehicleClass: ArduPilotVehicleClass;
  firmware: FirmwareSource | undefined;
  procedureSummary: string;
  armed: boolean;
  alreadyAirborne: boolean;
  currentRelAltM: number;
  connected: boolean;
  isSitl: boolean;
  forceArm: boolean;
  reason?: string;
}

export type TakeoffDecision =
  | { action: 'takeoff'; altitudeM: number; forceArm: boolean }
  | { action: 'cancel' };

export interface PendingModeProposal {
  id: string;
  modeName: string;
  modeNum: number;
  currentMode: string;
  vehicleClass: ArduPilotVehicleClass;
  firmware: FirmwareSource | undefined;
  armed: boolean;
  isSitl: boolean;
  shouldArm: boolean;
  isTakeoffMode: boolean;
  altitudeM?: number;
  reason?: string;
}

export type ModeDecision =
  | { action: 'switch'; shouldArm: boolean; forceArm: boolean; altitudeM?: number }
  | { action: 'cancel' };

let gotoResolver: ((decision: GotoDecision) => void) | null = null;
let takeoffResolver: ((decision: TakeoffDecision) => void) | null = null;
let modeResolver: ((decision: ModeDecision) => void) | null = null;

interface AiAssistantState {
  isOpen: boolean;
  isBusy: boolean;
  error: string | null;
  messages: AiDisplayMessage[];
  /** Raw Gemini multi-turn history (preserves thoughtSignature & functionCall/functionResponse parts). */
  geminiContents: GeminiContent[];
  /** Active tool badges while an assistant turn is running. */
  activeTools: AiToolBadge[];
  /** Pending pilot confirmation card for Guided Go-To navigation. */
  pendingGoto: PendingGotoProposal | null;
  /** Pending pilot confirmation card for automatic takeoff. */
  pendingTakeoff: PendingTakeoffProposal | null;
  /** Pending pilot confirmation card for flight mode switch. */
  pendingMode: PendingModeProposal | null;
  /** Live step-by-step progress text while an approved takeoff/mode sequence runs. */
  takeoffProgress: string | null;

  open: () => void;
  close: () => void;
  toggle: () => void;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  addMessage: (msg: Omit<AiDisplayMessage, 'id' | 'timestamp'>) => string;
  updateMessage: (id: string, patch: Partial<Omit<AiDisplayMessage, 'id' | 'timestamp'>>) => void;
  setGeminiContents: (contents: GeminiContent[]) => void;
  setActiveTools: (tools: AiToolBadge[]) => void;
  requestGotoConfirmation: (proposal: Omit<PendingGotoProposal, 'id'>) => Promise<GotoDecision>;
  resolvePendingGoto: (decision: GotoDecision) => void;
  requestTakeoffConfirmation: (proposal: Omit<PendingTakeoffProposal, 'id'>) => Promise<TakeoffDecision>;
  resolvePendingTakeoff: (decision: TakeoffDecision) => void;
  requestModeConfirmation: (proposal: Omit<PendingModeProposal, 'id'>) => Promise<ModeDecision>;
  resolvePendingMode: (decision: ModeDecision) => void;
  setTakeoffProgress: (progress: string | null) => void;
  clear: () => void;
}

let msgCounter = 1;

export const useAiAssistantStore = create<AiAssistantState>((set) => ({
  isOpen: false,
  isBusy: false,
  error: null,
  messages: [],
  geminiContents: [],
  activeTools: [],
  pendingGoto: null,
  pendingTakeoff: null,
  pendingMode: null,
  takeoffProgress: null,

  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
  toggle: () => set((s) => ({ isOpen: !s.isOpen })),
  setBusy: (isBusy) => set({ isBusy }),
  setError: (error) => set({ error }),
  addMessage: (msg) => {
    const id = `ai-${Date.now()}-${msgCounter++}`;
    set((s) => ({
      messages: [
        ...s.messages,
        {
          ...msg,
          id,
          timestamp: Date.now(),
        },
      ],
    }));
    return id;
  },
  updateMessage: (id, patch) =>
    set((s) => ({
      messages: s.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)),
    })),
  setGeminiContents: (geminiContents) => set({ geminiContents }),
  setActiveTools: (activeTools) => set({ activeTools }),
  requestGotoConfirmation: (proposal) => {
    if (gotoResolver) {
      gotoResolver({ action: 'cancel' });
      gotoResolver = null;
    }
    return new Promise<GotoDecision>((resolve) => {
      gotoResolver = resolve;
      set({
        isOpen: true,
        pendingGoto: {
          ...proposal,
          id: `goto-${Date.now()}-${msgCounter++}`,
        },
      });
    });
  },
  resolvePendingGoto: (decision) => {
    const r = gotoResolver;
    gotoResolver = null;
    set({ pendingGoto: null });
    r?.(decision);
  },
  requestTakeoffConfirmation: (proposal) => {
    if (takeoffResolver) {
      takeoffResolver({ action: 'cancel' });
      takeoffResolver = null;
    }
    return new Promise<TakeoffDecision>((resolve) => {
      takeoffResolver = resolve;
      set({
        isOpen: true,
        pendingTakeoff: {
          ...proposal,
          id: `takeoff-${Date.now()}-${msgCounter++}`,
        },
      });
    });
  },
  resolvePendingTakeoff: (decision) => {
    const r = takeoffResolver;
    takeoffResolver = null;
    set({ pendingTakeoff: null });
    r?.(decision);
  },
  requestModeConfirmation: (proposal) => {
    if (modeResolver) {
      modeResolver({ action: 'cancel' });
      modeResolver = null;
    }
    return new Promise<ModeDecision>((resolve) => {
      modeResolver = resolve;
      set({
        isOpen: true,
        pendingMode: {
          ...proposal,
          id: `mode-${Date.now()}-${msgCounter++}`,
        },
      });
    });
  },
  resolvePendingMode: (decision) => {
    const r = modeResolver;
    modeResolver = null;
    set({ pendingMode: null });
    r?.(decision);
  },
  setTakeoffProgress: (takeoffProgress) => set({ takeoffProgress }),
  clear: () => {
    if (gotoResolver) {
      gotoResolver({ action: 'cancel' });
      gotoResolver = null;
    }
    if (takeoffResolver) {
      takeoffResolver({ action: 'cancel' });
      takeoffResolver = null;
    }
    if (modeResolver) {
      modeResolver({ action: 'cancel' });
      modeResolver = null;
    }
    set({
      messages: [],
      geminiContents: [],
      activeTools: [],
      pendingGoto: null,
      pendingTakeoff: null,
      pendingMode: null,
      takeoffProgress: null,
      error: null,
    });
  },
}));
