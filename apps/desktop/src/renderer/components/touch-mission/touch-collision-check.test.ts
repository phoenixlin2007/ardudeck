import { describe, expect, it } from 'vitest';
import { createDefaultWaypoint, MAV_CMD, MAV_FRAME, type MissionItem } from '../../../shared/mission-types';
import type { Building } from '../camera/svt/svt-buildings';
import {
  buildRouteSamples,
  clampSafetyMargin,
  createBuildingHeightLookup,
  DEFAULT_SAFETY_MARGIN_M,
  evaluateRouteCollisions,
} from './touch-collision-check';

function wp(seq: number, lat: number, lon: number, alt: number, overrides: Partial<MissionItem> = {}): MissionItem {
  return {
    ...createDefaultWaypoint(seq, lat, lon, alt),
    ...overrides,
  };
}

describe('touch-collision-check', () => {
  it('defaults safety margin to 15m and clamps to [5, 150]', () => {
    expect(DEFAULT_SAFETY_MARGIN_M).toBe(15);
    expect(clampSafetyMargin(Number.NaN)).toBe(15);
    expect(clampSafetyMargin(2)).toBe(5);
    expect(clampSafetyMargin(15.4)).toBe(15);
    expect(clampSafetyMargin(300)).toBe(150);
  });

  it('generates monotonic route progress samples across located waypoints only', () => {
    const items: MissionItem[] = [
      wp(0, 0, 0, 30, { command: MAV_CMD.NAV_TAKEOFF }),
      wp(1, 25.033, 121.565, 40),
      wp(2, 25.035, 121.565, 40),
      wp(3, 0, 0, 0, { command: MAV_CMD.NAV_RETURN_TO_LAUNCH }),
    ];

    const samples = buildRouteSamples(items);
    expect(samples.length).toBeGreaterThan(5);
    expect(samples[0]!.progress).toBe(0);
    expect(samples[0]!.fromSeq).toBe(1);
    expect(samples[0]!.fromDisplayNum).toBe(1);
    expect(samples[samples.length - 1]!.progress).toBe(1);
    expect(samples[samples.length - 1]!.toSeq).toBe(2);
    expect(samples[samples.length - 1]!.toDisplayNum).toBe(2);

    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]!.progress).toBeGreaterThanOrEqual(samples[i - 1]!.progress);
    }
  });

  it('passes cleanly when terrain clearance exceeds safety margin', () => {
    const items = [
      wp(0, 25.033, 121.565, 30),
      wp(1, 25.034, 121.565, 30),
    ];
    const samples = evaluateRouteCollisions(
      items,
      { lat: 25.033, lon: 121.565, alt: 100 },
      {
        elevationAt: () => 100,
        buildingHeightAt: () => 0,
      },
      15,
    );

    expect(samples.length).toBeGreaterThan(1);
    expect(samples.every((s) => !s.isHazard)).toBe(true);
    expect(samples.every((s) => Math.round(s.clearanceM!) === 30)).toBe(true);
  });

  it('detects terrain ridge collision and flags problematic waypoint with recommended altitude', () => {
    const items = [
      wp(0, 25.033, 121.565, 30), // 130m MSL (home = 100m)
      wp(1, 25.035, 121.565, 30), // 130m MSL
    ];

    // Hill rises to 122m MSL near WP #2 (clearance = 8m < 15m safety margin)
    const samples = evaluateRouteCollisions(
      items,
      { lat: 25.033, lon: 121.565, alt: 100 },
      {
        elevationAt: (lat) => (lat > 25.0344 ? 122 : 100),
        buildingHeightAt: () => 0,
      },
      15,
    );

    const firstHazard = samples.find((s) => s.isHazard);
    expect(firstHazard).toBeDefined();
    expect(firstHazard!.hazardKind).toBe('terrain');
    expect(firstHazard!.problemSeq).toBe(1);
    expect(firstHazard!.problemDisplayNum).toBe(2);
    expect(firstHazard!.clearanceM).toBeCloseTo(8, 1);
    expect(firstHazard!.deficitM).toBe(7);
    expect(firstHazard!.recommendedAlt).toBe(37); // 122 + 15 - 100 = 37m relative
  });

  it('respects adjustable safety margin (same terrain safe at 10m, hazardous at 25m)', () => {
    const items = [
      wp(0, 25.033, 121.565, 20),
      wp(1, 25.034, 121.565, 20),
    ];
    const surface = {
      elevationAt: () => 50,
      buildingHeightAt: () => 0,
    };
    const home = { lat: 25.033, lon: 121.565, alt: 50 };

    const safeAt10 = evaluateRouteCollisions(items, home, surface, 10);
    expect(safeAt10.some((s) => s.isHazard)).toBe(false);

    const hazardAt25 = evaluateRouteCollisions(items, home, surface, 25);
    expect(hazardAt25.some((s) => s.isHazard)).toBe(true);
    expect(hazardAt25[0]!.deficitM).toBe(5);
  });

  it('detects 3D building collision inside extruded footprint and reports building hazard kind', () => {
    const tower: Building = {
      rings: [[
        [121.5648, 25.0338],
        [121.5652, 25.0338],
        [121.5652, 25.0342],
        [121.5648, 25.0342],
        [121.5648, 25.0338],
      ]],
      heightM: 45,
      minHeightM: 0,
    };

    const buildingHeightAt = createBuildingHeightLookup([tower]);
    expect(buildingHeightAt(25.034, 121.565)).toBe(45);
    expect(buildingHeightAt(25.033, 121.565)).toBe(0);

    const items = [
      wp(0, 25.033, 121.565, 50), // 50m AGL -> clears flat ground (0m), hits 45m tower with only 5m clearance (< 15m)
      wp(1, 25.035, 121.565, 50),
    ];

    const samples = evaluateRouteCollisions(
      items,
      { lat: 25.033, lon: 121.565, alt: 10 },
      {
        elevationAt: () => 10,
        buildingHeightAt,
      },
      15,
    );

    const hit = samples.find((s) => s.isHazard);
    expect(hit).toBeDefined();
    expect(hit!.hazardKind).toBe('building');
    expect(hit!.buildingHeightM).toBe(45);
    expect(hit!.clearanceM).toBeCloseTo(5, 1);
    expect(hit!.recommendedAlt).toBe(60); // 10 + 45 + 15 - 10 = 60m relative
  });

  it('does not false-alarm on intentional NAV_LAND touchdown at 0m', () => {
    const items = [
      wp(0, 25.033, 121.565, 30),
      wp(1, 25.034, 121.565, 0, { command: MAV_CMD.NAV_LAND }),
    ];

    const samples = evaluateRouteCollisions(
      items,
      { lat: 25.033, lon: 121.565, alt: 20 },
      {
        elevationAt: () => 20,
        buildingHeightAt: () => 0,
      },
      15,
    );

    const last = samples[samples.length - 1]!;
    expect(last.isLandingTouchdown).toBe(true);
    expect(last.isHazard).toBe(false);
  });

  it('supports GLOBAL (ASL) altitude frame directly', () => {
    const items = [
      wp(0, 25.033, 121.565, 200, { frame: MAV_FRAME.GLOBAL }),
      wp(1, 25.034, 121.565, 200, { frame: MAV_FRAME.GLOBAL }),
    ];
    const samples = evaluateRouteCollisions(
      items,
      null,
      {
        elevationAt: () => 190,
        buildingHeightAt: () => 0,
      },
      15,
    );
    expect(samples[0]!.isHazard).toBe(true);
    expect(samples[0]!.clearanceM).toBeCloseTo(10, 1);
    expect(samples[0]!.recommendedAlt).toBe(205);
  });
});
