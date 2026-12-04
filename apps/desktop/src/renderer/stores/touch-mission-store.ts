import { create } from 'zustand';

export type TouchTool = 'pan' | 'tap-add' | 'draw-path' | 'crosshair';
export type DrawDensity = 'sparse' | 'balanced' | 'detailed';

export interface LatLonPoint {
  lat: number;
  lon: number;
}

const PREFS_KEY = 'ardudeck-touch-mission-prefs';

interface PersistedPrefs {
  defaultAltitudeM: number;
  useSplineForDraw: boolean;
  drawDensity: DrawDensity;
  safetyMarginM: number;
}

const DEFAULT_PREFS: PersistedPrefs = {
  defaultAltitudeM: 30,
  useSplineForDraw: false,
  drawDensity: 'balanced',
  safetyMarginM: 15,
};

function clampAltitude(alt: number): number {
  if (!Number.isFinite(alt)) return DEFAULT_PREFS.defaultAltitudeM;
  return Math.max(5, Math.min(500, Math.round(alt)));
}

function clampSafetyMarginM(margin: number): number {
  if (!Number.isFinite(margin)) return DEFAULT_PREFS.safetyMarginM;
  return Math.max(5, Math.min(150, Math.round(margin)));
}

function loadPrefs(): PersistedPrefs {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_KEY) : null;
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<PersistedPrefs>;
    const density =
      parsed.drawDensity === 'sparse' || parsed.drawDensity === 'balanced' || parsed.drawDensity === 'detailed'
        ? parsed.drawDensity
        : DEFAULT_PREFS.drawDensity;
    return {
      defaultAltitudeM: typeof parsed.defaultAltitudeM === 'number'
        ? clampAltitude(parsed.defaultAltitudeM)
        : DEFAULT_PREFS.defaultAltitudeM,
      useSplineForDraw: typeof parsed.useSplineForDraw === 'boolean'
        ? parsed.useSplineForDraw
        : DEFAULT_PREFS.useSplineForDraw,
      drawDensity: density,
      safetyMarginM: typeof parsed.safetyMarginM === 'number'
        ? clampSafetyMarginM(parsed.safetyMarginM)
        : DEFAULT_PREFS.safetyMarginM,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function savePrefs(prefs: PersistedPrefs): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    }
  } catch {
    // Ignore storage quota or private mode errors
  }
}

interface TouchMissionStore extends PersistedPrefs {
  isOpen: boolean;
  tool: TouchTool;
  draftStroke: LatLonPoint[] | null;
  open: () => void;
  close: () => void;
  toggle: () => void;
  setTool: (tool: TouchTool) => void;
  setDefaultAltitudeM: (alt: number) => void;
  setUseSplineForDraw: (useSpline: boolean) => void;
  setDrawDensity: (density: DrawDensity) => void;
  setSafetyMarginM: (marginM: number) => void;
  setDraftStroke: (pts: LatLonPoint[] | null) => void;
}

const initialPrefs = loadPrefs();

export const useTouchMissionStore = create<TouchMissionStore>((set, get) => ({
  ...initialPrefs,
  isOpen: false,
  tool: 'tap-add',
  draftStroke: null,

  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false, draftStroke: null }),
  toggle: () => set((s) => ({ isOpen: !s.isOpen, draftStroke: s.isOpen ? null : s.draftStroke })),

  setTool: (tool) => set({ tool }),

  setDefaultAltitudeM: (alt) => {
    const clamped = clampAltitude(alt);
    set({ defaultAltitudeM: clamped });
    const s = get();
    savePrefs({
      defaultAltitudeM: clamped,
      useSplineForDraw: s.useSplineForDraw,
      drawDensity: s.drawDensity,
      safetyMarginM: s.safetyMarginM,
    });
  },

  setUseSplineForDraw: (useSplineForDraw) => {
    set({ useSplineForDraw });
    const s = get();
    savePrefs({
      defaultAltitudeM: s.defaultAltitudeM,
      useSplineForDraw,
      drawDensity: s.drawDensity,
      safetyMarginM: s.safetyMarginM,
    });
  },

  setDrawDensity: (drawDensity) => {
    set({ drawDensity });
    const s = get();
    savePrefs({
      defaultAltitudeM: s.defaultAltitudeM,
      useSplineForDraw: s.useSplineForDraw,
      drawDensity,
      safetyMarginM: s.safetyMarginM,
    });
  },

  setSafetyMarginM: (marginM) => {
    const clamped = clampSafetyMarginM(marginM);
    set({ safetyMarginM: clamped });
    const s = get();
    savePrefs({
      defaultAltitudeM: s.defaultAltitudeM,
      useSplineForDraw: s.useSplineForDraw,
      drawDensity: s.drawDensity,
      safetyMarginM: clamped,
    });
  },

  setDraftStroke: (draftStroke) => set({ draftStroke }),
}));
