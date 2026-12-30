import { describe, expect, it } from 'vitest';
import {
  arDisplayGeometryKey,
  isLikelyArDisplayLabel,
  pickArDisplay,
  pickExternalArDisplay,
  shouldRepositionArForMetricsChange,
} from './ar-display-select';
import type { ArDisplayInfo } from './xreal-types';

function makeDisplay(overrides: Partial<ArDisplayInfo> & { id: number; label: string }): ArDisplayInfo {
  return {
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    scaleFactor: 1,
    isPrimary: false,
    isLikelyArSbs: false,
    isLikelyArBrand: isLikelyArDisplayLabel(overrides.label),
    ...overrides,
  };
}

describe('ar-display-select', () => {
  it('recognizes AR glasses labels without false-matching MacBook Air or regular monitors', () => {
    expect(isLikelyArDisplayLabel('XREAL Air 2 Pro')).toBe(true);
    expect(isLikelyArDisplayLabel('Nreal Air')).toBe(true);
    expect(isLikelyArDisplayLabel('Air 2 Ultra')).toBe(true);
    expect(isLikelyArDisplayLabel('VITURE Pro XR')).toBe(true);
    expect(isLikelyArDisplayLabel('Rokid Max')).toBe(true);
    expect(isLikelyArDisplayLabel('Built-in MacBook Air')).toBe(false);
    expect(isLikelyArDisplayLabel('DELL U2723QE')).toBe(false);
    expect(isLikelyArDisplayLabel('Samsung Odyssey G9')).toBe(false);
  });

  it('picks XREAL in 2D 1080p mode over an earlier external desktop monitor', () => {
    const displays = [
      makeDisplay({ id: 1, label: 'ROG Ally Internal', isPrimary: true }),
      makeDisplay({ id: 2, label: 'DELL U2723QE', bounds: { x: 1920, y: 0, width: 3840, height: 2160 } }),
      makeDisplay({ id: 3, label: 'XREAL Air 2 Pro', bounds: { x: 5760, y: 0, width: 1920, height: 1080 } }),
    ];
    expect(pickArDisplay(displays)?.id).toBe(3);
  });

  it('prefers XREAL over a 32:9 ultrawide desktop monitor even when both are 3840x1080', () => {
    const displays = [
      makeDisplay({ id: 1, label: 'Built-in Retina', isPrimary: true }),
      makeDisplay({
        id: 2,
        label: 'Samsung Odyssey G9',
        bounds: { x: 1920, y: 0, width: 3840, height: 1080 },
        isLikelyArSbs: true,
      }),
      makeDisplay({
        id: 3,
        label: 'XREAL Air 2 Pro',
        bounds: { x: 5760, y: 0, width: 3840, height: 1080 },
        isLikelyArSbs: true,
      }),
    ];
    expect(pickArDisplay(displays)?.id).toBe(3);
  });

  it('respects explicit user displayId and falls back to label after EDID display-ID renumbering', () => {
    const displays = [
      makeDisplay({ id: 1, label: 'MacBook Pro', isPrimary: true }),
      makeDisplay({ id: 20, label: 'LG UltraFine' }),
      makeDisplay({ id: 31, label: 'XREAL Air 2 Pro' }),
    ];
    // Explicit override picks LG UltraFine even though XREAL is connected
    expect(pickArDisplay(displays, { displayId: 20 })?.id).toBe(20);
    // After EDID switch, old id 30 disappeared -> label match recovers new id 31
    expect(pickArDisplay(displays, { displayId: 30, displayLabel: 'XREAL Air 2 Pro' })?.id).toBe(31);
  });

  it('pickExternalArDisplay returns undefined when only the primary display exists', () => {
    const onlyPrimary = [makeDisplay({ id: 1, label: 'ROG Ally Internal', isPrimary: true })];
    expect(pickExternalArDisplay(onlyPrimary)).toBeUndefined();
    expect(pickExternalArDisplay(onlyPrimary, { displayId: 1 })).toBeUndefined();

    const withGlasses = [
      makeDisplay({ id: 1, label: 'ROG Ally Internal', isPrimary: true }),
      makeDisplay({ id: 2, label: 'XREAL Air 2 Pro', isPrimary: false }),
    ];
    expect(pickExternalArDisplay(withGlasses)?.id).toBe(2);
  });

  it('ignores pure workArea metrics changes on macOS simpleFullScreen toggles', () => {
    expect(
      shouldRepositionArForMetricsChange({
        changedMetrics: ['workArea'],
        displayId: 2,
        displayLabel: 'XREAL Air 2 Pro',
        trackedDisplayId: 2,
        targetStillExists: true,
      }),
    ).toBe(false);

    // Real EDID resolution switch (1920x1080 <-> 3840x1080) includes 'bounds'
    expect(
      shouldRepositionArForMetricsChange({
        changedMetrics: ['bounds', 'workArea'],
        displayId: 2,
        displayLabel: 'XREAL Air 2 Pro',
        trackedDisplayId: 2,
        targetStillExists: true,
      }),
    ).toBe(true);

    // Disappearing tracked display still triggers recovery even if metrics only say workArea
    expect(
      shouldRepositionArForMetricsChange({
        changedMetrics: ['workArea'],
        displayId: 1,
        displayLabel: 'Built-in Retina',
        trackedDisplayId: 2,
        targetStillExists: false,
      }),
    ).toBe(true);

    const d = makeDisplay({ id: 2, label: 'XREAL Air 2 Pro', bounds: { x: 1920, y: 0, width: 3840, height: 1080 }, scaleFactor: 1 });
    expect(arDisplayGeometryKey(d)).toBe('2:1920,0,3840x1080@1');
  });
});
