/**
 * Pure multi-monitor display selection helpers for AR glasses projection.
 *
 * Shared by Electron main (`window-manager.ts`) and renderer (`SimArGlassesControl.tsx`)
 * so both pick the exact same target display in 2- and 3-monitor setups (e.g. handheld/Mac
 * primary display + external monitor + XREAL Air 2 Pro in either 2D 1080p or 3D 3840x1080).
 */

import type { ArDisplayInfo } from './xreal-types.js';

// Matches known AR glasses EDID names while avoiding bare "Air" (e.g. "MacBook Air").
const AR_BRAND_LABEL_RE =
  /\b(xreal|nreal|rokid|viture|rayneo|tcl\s*nxt)\b|\bair\s*2(\s*pro|\s*ultra)?\b/i;

export function isLikelyArDisplayLabel(label: string | undefined | null): boolean {
  if (!label) return false;
  return AR_BRAND_LABEL_RE.test(label);
}

export interface ArDisplayPreference {
  displayId?: number | null;
  displayLabel?: string | null;
}

/**
 * Select the best target display for AR fullscreen projection across Windows,
 * macOS, and Linux multi-monitor setups.
 *
 * Priority:
 *   1. Explicit `displayId` match
 *   2. Exact non-primary `displayLabel` match (survives OS display-ID renumbering on 2D<->3D EDID switch)
 *   3. Non-primary AR-brand display in 3D Full-SBS
 *   4. Non-primary AR-brand display (works in 2D 1080p / 120Hz floating-screen mode too)
 *   5. Non-primary 32:9 Full-SBS display
 *   6. Any AR-brand display
 *   7. Any 32:9 Full-SBS display
 *   8. First non-primary display
 *   9. Primary / first available display
 */
export function pickArDisplay(
  displays: readonly ArDisplayInfo[],
  preferred?: ArDisplayPreference,
): ArDisplayInfo | undefined {
  if (displays.length === 0) return undefined;

  if (preferred?.displayId != null) {
    const byId = displays.find((d) => d.id === preferred.displayId);
    if (byId) return byId;
  }

  if (preferred?.displayLabel) {
    const wanted = preferred.displayLabel.trim().toLowerCase();
    if (wanted) {
      const byLabelNonPrimary = displays.find(
        (d) => !d.isPrimary && d.label.trim().toLowerCase() === wanted,
      );
      if (byLabelNonPrimary) return byLabelNonPrimary;
      const byLabelAny = displays.find((d) => d.label.trim().toLowerCase() === wanted);
      if (byLabelAny) return byLabelAny;
    }
  }

  const isArBrand = (d: ArDisplayInfo) => d.isLikelyArBrand === true || isLikelyArDisplayLabel(d.label);

  return (
    displays.find((d) => isArBrand(d) && d.isLikelyArSbs && !d.isPrimary) ??
    displays.find((d) => isArBrand(d) && !d.isPrimary) ??
    displays.find((d) => d.isLikelyArSbs && !d.isPrimary) ??
    displays.find((d) => isArBrand(d)) ??
    displays.find((d) => d.isLikelyArSbs) ??
    displays.find((d) => !d.isPrimary) ??
    displays[0]
  );
}

/**
 * Select an external (non-primary) target display for AR glasses projection.
 * Returns `undefined` when no external display is connected (or OS is mirroring),
 * so AR projection never hijacks the primary GCS display by mistake.
 */
export function pickExternalArDisplay(
  displays: readonly ArDisplayInfo[],
  preferred?: ArDisplayPreference,
): ArDisplayInfo | undefined {
  const external = displays.filter((d) => !d.isPrimary);
  if (external.length === 0) return undefined;
  return pickArDisplay(external, preferred);
}

/**
 * Stable geometry key for a display's physical placement and resolution.
 * Deliberately excludes `workArea` (which macOS mutates every time menu bar /
 * Dock / simpleFullScreen visibility changes).
 */
export function arDisplayGeometryKey(display: Pick<ArDisplayInfo, 'id' | 'bounds' | 'scaleFactor'>): string {
  const b = display.bounds;
  return `${display.id}:${b.x},${b.y},${b.width}x${b.height}@${display.scaleFactor}`;
}

/**
 * Decide whether an Electron `display-metrics-changed` event requires
 * repositioning the AR fullscreen window.
 *
 * On macOS, calling `setSimpleFullScreen(true/false)` toggles menu-bar
 * visibility and fires `display-metrics-changed` with `changedMetrics = ['workArea']`.
 * Reacting to pure `workArea` updates causes an infinite exit/re-enter fullscreen
 * oscillation (visible vertical bobbing and window flashes on the AR glasses).
 */
export function shouldRepositionArForMetricsChange(opts: {
  changedMetrics?: readonly string[];
  displayId: number;
  displayLabel?: string;
  trackedDisplayId: number;
  targetStillExists: boolean;
}): boolean {
  const metrics = opts.changedMetrics;
  if (metrics && metrics.length > 0) {
    const geometryChanged = metrics.some(
      (m) => m === 'bounds' || m === 'scaleFactor' || m === 'rotation',
    );
    if (!geometryChanged && opts.targetStillExists) {
      return false;
    }
  }
  return (
    opts.displayId === opts.trackedDisplayId ||
    !opts.targetStillExists ||
    isLikelyArDisplayLabel(opts.displayLabel)
  );
}
