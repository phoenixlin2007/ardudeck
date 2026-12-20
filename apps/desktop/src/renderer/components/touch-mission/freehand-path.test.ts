import { describe, it, expect } from 'vitest';
import { MAV_CMD, MAV_FRAME } from '../../../shared/mission-types';
import {
  buildMissionItemsFromStroke,
  DENSITY_PRESETS,
  oneFingerZoomFromDelta,
  processFreehandStroke,
  simplifyStrokeRdp,
  type LatLon,
} from './freehand-path';

function makeNoisyArc(count: number): LatLon[] {
  const pts: LatLon[] = [];
  const baseLat = 25.033;
  const baseLon = 121.5654;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const angle = t * Math.PI;
    const jitter = Math.sin(i * 1.7) * 0.000012;
    pts.push({
      lat: baseLat + Math.sin(angle) * 0.002 + jitter,
      lon: baseLon + (1 - Math.cos(angle)) * 0.002 - jitter,
    });
  }
  return pts;
}

describe('freehand-path utilities', () => {
  it('reduces a noisy 200-point arc within maxPoints while preserving start and end', () => {
    const raw = makeNoisyArc(200);
    const preset = DENSITY_PRESETS.balanced;
    const out = simplifyStrokeRdp(raw, preset.epsilonM, preset.minSpacingM, preset.maxPoints);

    expect(out.length).toBeGreaterThanOrEqual(3);
    expect(out.length).toBeLessThanOrEqual(preset.maxPoints);
    expect(out[0]).toEqual(raw[0]);
    expect(out[out.length - 1]).toEqual(raw[raw.length - 1]);
  });

  it('produces monotonic counts across sparse, balanced, and detailed presets', () => {
    const raw = makeNoisyArc(200);
    const sparse = processFreehandStroke(raw, 'sparse');
    const balanced = processFreehandStroke(raw, 'balanced');
    const detailed = processFreehandStroke(raw, 'detailed');

    expect(sparse.length).toBeLessThanOrEqual(balanced.length);
    expect(balanced.length).toBeLessThanOrEqual(detailed.length);
    expect(sparse.length).toBeLessThanOrEqual(DENSITY_PRESETS.sparse.maxPoints);
    expect(detailed.length).toBeLessThanOrEqual(DENSITY_PRESETS.detailed.maxPoints);
  });

  it('collapses a straight 50-point line down to its two endpoints', () => {
    const straight: LatLon[] = [];
    for (let i = 0; i < 50; i++) {
      const t = i / 49;
      straight.push({
        lat: 25.03 + t * 0.003,
        lon: 121.56 + t * 0.003,
      });
    }
    const simplified = simplifyStrokeRdp(straight, 1.0, 5, 30);
    expect(simplified).toHaveLength(2);
    expect(simplified[0]).toEqual(straight[0]);
    expect(simplified[1]).toEqual(straight[straight.length - 1]);
  });

  it('builds MAVLink MissionItems with spline vs regular waypoint commands', () => {
    const pts: LatLon[] = [
      { lat: 25.033, lon: 121.565 },
      { lat: 25.034, lon: 121.566 },
    ];
    const splineItems = buildMissionItemsFromStroke(pts, { altitudeM: 45, spline: true });
    expect(splineItems).toHaveLength(2);
    expect(splineItems[0]?.command).toBe(MAV_CMD.NAV_SPLINE_WAYPOINT);
    expect(splineItems[0]?.frame).toBe(MAV_FRAME.GLOBAL_RELATIVE_ALT);
    expect(splineItems[0]?.altitude).toBe(45);
    expect(splineItems[1]?.seq).toBe(1);

    const regularItems = buildMissionItemsFromStroke(pts, { altitudeM: 25, spline: false });
    expect(regularItems[0]?.command).toBe(MAV_CMD.NAV_WAYPOINT);
    expect(regularItems[1]?.altitude).toBe(25);
  });

  it('computes one-finger drag zoom deltas and clamps bounds', () => {
    expect(oneFingerZoomFromDelta(15, 140)).toBeCloseTo(16, 5);
    expect(oneFingerZoomFromDelta(15, -140)).toBeCloseTo(14, 5);
    expect(oneFingerZoomFromDelta(20.5, 500, 2, 21)).toBe(21);
    expect(oneFingerZoomFromDelta(2.5, -500, 2, 21)).toBe(2);
  });
});
