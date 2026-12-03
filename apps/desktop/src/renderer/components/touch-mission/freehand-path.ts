import {
  calculateDistance,
  MAV_CMD,
  MAV_FRAME,
  type MissionItem,
} from '../../../shared/mission-types';
import type { DrawDensity, LatLonPoint } from '../../stores/touch-mission-store';

export type LatLon = LatLonPoint;

export interface DensityPreset {
  epsilonM: number;
  minSpacingM: number;
  maxPoints: number;
}

export const DENSITY_PRESETS: Record<DrawDensity, DensityPreset> = {
  sparse: { epsilonM: 14, minSpacingM: 25, maxPoints: 20 },
  balanced: { epsilonM: 6, minSpacingM: 12, maxPoints: 30 },
  detailed: { epsilonM: 2.5, minSpacingM: 6, maxPoints: 45 },
};

const METERS_PER_DEG_LAT = 111_320;

interface LocalXY {
  x: number;
  y: number;
}

function projectToLocalMeters(points: LatLon[]): LocalXY[] {
  const origin = points[0]!;
  const cosLat = Math.max(0.05, Math.cos((origin.lat * Math.PI) / 180));
  return points.map((p) => ({
    x: (p.lon - origin.lon) * METERS_PER_DEG_LAT * cosLat,
    y: (p.lat - origin.lat) * METERS_PER_DEG_LAT,
  }));
}

function perpendicularDistance(p: LocalXY, a: LocalXY, b: LocalXY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

function rdpIndices(xy: LocalXY[], epsilon: number): number[] {
  if (xy.length <= 2) return xy.map((_, idx) => idx);
  const keep = new Uint8Array(xy.length);
  keep[0] = 1;
  keep[xy.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, xy.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    let maxDist = -1;
    let splitIdx = -1;
    const a = xy[start]!;
    const b = xy[end]!;
    for (let i = start + 1; i < end; i++) {
      const d = perpendicularDistance(xy[i]!, a, b);
      if (d > maxDist) {
        maxDist = d;
        splitIdx = i;
      }
    }
    if (maxDist > epsilon && splitIdx > start && splitIdx < end) {
      keep[splitIdx] = 1;
      stack.push([start, splitIdx], [splitIdx, end]);
    }
  }

  const out: number[] = [];
  for (let i = 0; i < keep.length; i++) {
    if (keep[i]) out.push(i);
  }
  return out;
}

/**
 * Moving-average smoothing in geographic space while preserving endpoints.
 */
export function smoothLatLonStroke(points: LatLon[], radius = 2): LatLon[] {
  if (points.length <= 2 || radius <= 0) return points.map((p) => ({ ...p }));
  const n = points.length;
  return points.map((pt, i) => {
    if (i === 0 || i === n - 1) return { ...pt };
    const start = Math.max(0, i - radius);
    const end = Math.min(n - 1, i + radius);
    let sumLat = 0;
    let sumLon = 0;
    let count = 0;
    for (let j = start; j <= end; j++) {
      sumLat += points[j]!.lat;
      sumLon += points[j]!.lon;
      count++;
    }
    return { lat: sumLat / count, lon: sumLon / count };
  });
}

function filterMinSpacing(points: LatLon[], minSpacingM: number): LatLon[] {
  if (points.length <= 2 || minSpacingM <= 0) return points;
  const kept: LatLon[] = [points[0]!];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = kept[kept.length - 1]!;
    const curr = points[i]!;
    if (calculateDistance(prev.lat, prev.lon, curr.lat, curr.lon) >= minSpacingM) {
      kept.push(curr);
    }
  }
  const last = points[points.length - 1]!;
  const tail = kept[kept.length - 1]!;
  const distToEnd = calculateDistance(tail.lat, tail.lon, last.lat, last.lon);
  if (kept.length === 1) {
    if (distToEnd >= minSpacingM * 0.25) kept.push(last);
  } else if (distToEnd < minSpacingM * 0.5) {
    // Snap the final kept vertex to the true stroke endpoint so the end isn't clipped short.
    kept[kept.length - 1] = last;
  } else {
    kept.push(last);
  }
  return kept;
}

function downsampleToMax(points: LatLon[], maxPoints: number): LatLon[] {
  if (points.length <= maxPoints || maxPoints < 2) return points;
  const out: LatLon[] = [];
  const lastIdx = points.length - 1;
  for (let i = 0; i < maxPoints; i++) {
    const idx = Math.round((i * lastIdx) / (maxPoints - 1));
    out.push(points[idx]!);
  }
  return out;
}

/**
 * Simplify a freehand touch/pen stroke into clean waypoints bounded by density & maxPoints.
 */
export function simplifyStrokeRdp(
  points: LatLon[],
  epsilonM: number,
  minSpacingM: number,
  maxPoints = 35,
): LatLon[] {
  if (points.length === 0) return [];
  if (points.length === 1) return [{ ...points[0]! }];

  const xy = projectToLocalMeters(points);
  let currentEps = Math.max(0.5, epsilonM);
  let currentSpacing = Math.max(0, minSpacingM);
  let simplified: LatLon[] = [];

  for (let pass = 0; pass < 12; pass++) {
    const idxs = rdpIndices(xy, currentEps);
    const rdpPts = idxs.map((i) => points[i]!);
    simplified = filterMinSpacing(rdpPts, currentSpacing);
    if (simplified.length <= maxPoints) return simplified;
    currentEps *= 1.35;
    currentSpacing *= 1.15;
  }

  return downsampleToMax(simplified, maxPoints);
}

/**
 * Smooth and simplify a raw freehand stroke using a named density preset.
 */
export function processFreehandStroke(raw: LatLon[], density: DrawDensity): LatLon[] {
  if (raw.length < 2) return raw.map((p) => ({ ...p }));
  const smoothed = smoothLatLonStroke(raw, 2);
  const preset = DENSITY_PRESETS[density];
  return simplifyStrokeRdp(smoothed, preset.epsilonM, preset.minSpacingM, preset.maxPoints);
}

/** Total Haversine path length of a point sequence in meters. */
export function strokeDistanceMeters(points: LatLon[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    total += calculateDistance(prev.lat, prev.lon, curr.lat, curr.lon);
  }
  return total;
}

/**
 * Convert simplified path points into MAVLink MissionItems ready for missionStore.insertMissionItems.
 */
export function buildMissionItemsFromStroke(
  points: LatLon[],
  opts: { altitudeM: number; spline: boolean },
): MissionItem[] {
  const command = opts.spline ? MAV_CMD.NAV_SPLINE_WAYPOINT : MAV_CMD.NAV_WAYPOINT;
  return points.map((p, i) => ({
    seq: i,
    frame: MAV_FRAME.GLOBAL_RELATIVE_ALT,
    command,
    current: false,
    autocontinue: true,
    param1: 0,
    param2: 0,
    param3: 0,
    param4: 0,
    latitude: p.lat,
    longitude: p.lon,
    altitude: opts.altitudeM,
  }));
}

/**
 * Compute zoom level for Google-Maps-style one-finger double-tap-and-drag zoom.
 * Dragging down (+dyPx) zooms in; dragging up (-dyPx) zooms out.
 */
export function oneFingerZoomFromDelta(
  startZoom: number,
  dyPx: number,
  minZoom = 2,
  maxZoom = 21,
): number {
  const next = startZoom + dyPx / 140;
  return Math.max(minZoom, Math.min(maxZoom, next));
}
