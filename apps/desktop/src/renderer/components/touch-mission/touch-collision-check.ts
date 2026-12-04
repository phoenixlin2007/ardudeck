/**
 * 3D Terrain & Building Collision Checker for Touch Mission Navigation.
 *
 * Evaluates a planned MAVLink mission against:
 *   1. High-resolution 3D Terrain DEM tiles (Mapzen Terrarium via Electron
 *      `tile-cache://dem` with Locus custom DEMs, or HTTPS Terrarium in browser
 *      LAN companion mode, with Open-Meteo Copernicus DEM fallback).
 *   2. 3D Building footprints & heights (OpenFreeMap z14 vector tiles via
 *      ArduDeck's existing cached building loader).
 *
 * Pure route sampling, altitude frame math, building geometry checks, and
 * collision evaluation are decoupled from network I/O so they are fast and
 * unit-testable.
 */

import {
  commandHasLocation,
  hasValidCoordinates,
  MAV_CMD,
  mavFrameToAltFrame,
  type MissionItem,
} from '../../../shared/mission-types';
import { tileVersionSuffix } from '../../stores/tile-source-store';
import { getElevations } from '../../utils/elevation-api';
import { decodeTerrarium } from '../../utils/terrain-colors';
import { loadTileBuildings, type Building } from '../camera/svt/svt-buildings';

const EARTH_R_M = 6_371_000;
const M_PER_DEG_LAT = 111_320;
const TILE_SIZE = 256;
const DEM_MAX_TILES = 36;
const DEM_TILE_TIMEOUT_MS = 8_000;
const BUILDING_LOAD_TIMEOUT_MS = 6_000;
const BUILDING_HORIZONTAL_PAD_M = 4;
const PUBLIC_TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

export const DEFAULT_SAFETY_MARGIN_M = 15;
export const MIN_SAFETY_MARGIN_M = 5;
export const MAX_SAFETY_MARGIN_M = 150;

export type CollisionHazardKind = 'terrain' | 'building';
export type ElevationDataSource = 'dem-tiles' | 'open-meteo' | 'unavailable';

export interface TouchCollisionHome {
  lat: number;
  lon: number;
  alt?: number;
}

export interface RouteGeometrySample {
  index: number;
  progress: number;
  lat: number;
  lon: number;
  distanceM: number;
  fromSeq: number;
  fromDisplayNum: number;
  toSeq: number;
  toDisplayNum: number;
  legT: number;
  /** True during the intentional final touchdown portion of a NAV_LAND leg. */
  isLandingTouchdown: boolean;
}

export interface CollisionCheckSample extends RouteGeometrySample {
  /** Planned flight altitude in m MSL. */
  flightAltMsl: number;
  /** Terrain ground elevation in m MSL, or null if unavailable. */
  terrainMsl: number | null;
  /** Max 3D building roof height above ground (m AGL) at/near this point. */
  buildingHeightM: number;
  /** Combined 3D obstacle top surface (m MSL) = terrainMsl + buildingHeightM. */
  obstacleTopMsl: number | null;
  /** Vertical clearance = flightAltMsl - obstacleTopMsl (negative = penetrates obstacle). */
  clearanceM: number | null;
  /** True when clearanceM < safetyMarginM (and not intentional landing touchdown). */
  isHazard: boolean;
  /** Primary obstacle type causing the hazard. */
  hazardKind: CollisionHazardKind | null;
  /** Waypoint seq best targeted to resolve this hazard. */
  problemSeq: number;
  /** 1-based map pin number of problemSeq. */
  problemDisplayNum: number;
  /** Coordinates of problemSeq for focusing the map. */
  problemLat: number;
  problemLon: number;
  /** Minimum additional altitude (m) needed to meet safetyMarginM. */
  deficitM: number;
  /** Recommended new altitude for problemSeq in its own MAV_FRAME (clamped to 500m). */
  recommendedAlt: number | null;
}

export interface TerrainSurfaceData {
  /** Returns ground elevation (m MSL) at lat/lon, or null if unavailable. */
  elevationAt: (lat: number, lon: number) => number | null;
  /** Returns max 3D building roof height (m AGL) at lat/lon (0 if none). */
  buildingHeightAt: (lat: number, lon: number) => number;
  elevationSource: ElevationDataSource;
  buildingsLoaded: boolean;
  buildingCount: number;
}

export function clampSafetyMargin(marginM: number): number {
  if (!Number.isFinite(marginM)) return DEFAULT_SAFETY_MARGIN_M;
  return Math.max(MIN_SAFETY_MARGIN_M, Math.min(MAX_SAFETY_MARGIN_M, Math.round(marginM)));
}

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isLandingCommand(cmd: number): boolean {
  return cmd === MAV_CMD.NAV_LAND || cmd === MAV_CMD.NAV_VTOL_LAND;
}

/**
 * Build ordered route geometry samples across all located waypoints.
 * Every waypoint vertex is guaranteed to appear in the sample list, and legs
 * are adaptively subdivided so progress sweeps smoothly across the map.
 */
export function buildRouteSamples(items: MissionItem[]): RouteGeometrySample[] {
  const located: Array<{ item: MissionItem; displayNum: number }> = [];
  let displayNum = 0;
  for (const item of items) {
    if (commandHasLocation(item.command) && hasValidCoordinates(item.latitude, item.longitude)) {
      displayNum++;
      located.push({ item, displayNum });
    }
  }

  if (located.length === 0) return [];

  if (located.length === 1) {
    const only = located[0]!;
    return [
      {
        index: 0,
        progress: 1,
        lat: only.item.latitude,
        lon: only.item.longitude,
        distanceM: 0,
        fromSeq: only.item.seq,
        fromDisplayNum: only.displayNum,
        toSeq: only.item.seq,
        toDisplayNum: only.displayNum,
        legT: 0,
        isLandingTouchdown: isLandingCommand(only.item.command) && only.item.altitude <= 2,
      },
    ];
  }

  const legLengths: number[] = [];
  let totalDistM = 0;
  for (let i = 0; i < located.length - 1; i++) {
    const a = located[i]!.item;
    const b = located[i + 1]!.item;
    const d = haversineMeters(a.latitude, a.longitude, b.latitude, b.longitude);
    legLengths.push(d);
    totalDistM += d;
  }

  // Adaptive sampling: ~12-25m on normal missions, capped around ~160 samples on huge routes
  const stepM = Math.max(12, Math.min(25, totalDistM / 90), totalDistM / 160);
  const samples: RouteGeometrySample[] = [];
  let accumM = 0;

  for (let legIdx = 0; legIdx < located.length - 1; legIdx++) {
    const a = located[legIdx]!;
    const b = located[legIdx + 1]!;
    const legDist = legLengths[legIdx]!;
    const steps = Math.max(1, Math.min(48, Math.ceil(legDist / stepM)));
    const startK = legIdx === 0 ? 0 : 1;
    const targetIsLand = isLandingCommand(b.item.command) && b.item.altitude <= 2;

    for (let k = startK; k <= steps; k++) {
      const t = k / steps;
      const lat = a.item.latitude + (b.item.latitude - a.item.latitude) * t;
      const lon = a.item.longitude + (b.item.longitude - a.item.longitude) * t;
      const dist = accumM + legDist * t;
      samples.push({
        index: samples.length,
        progress: totalDistM > 0 ? Math.min(1, dist / totalDistM) : 1,
        lat,
        lon,
        distanceM: dist,
        fromSeq: a.item.seq,
        fromDisplayNum: a.displayNum,
        toSeq: b.item.seq,
        toDisplayNum: b.displayNum,
        legT: t,
        isLandingTouchdown: targetIsLand && t > 0.85,
      });
    }
    accumM += legDist;
  }

  return samples;
}

function resolveWaypointAltMsl(
  wp: MissionItem,
  groundMsl: number | null,
  homeAltMsl: number,
): number {
  switch (mavFrameToAltFrame(wp.frame)) {
    case 'asl':
      return wp.altitude;
    case 'terrain':
      return (groundMsl ?? homeAltMsl) + wp.altitude;
    default:
      return homeAltMsl + wp.altitude;
  }
}

function mslToWaypointFrameAlt(
  wp: MissionItem,
  targetMsl: number,
  groundMsl: number | null,
  homeAltMsl: number,
): number {
  switch (mavFrameToAltFrame(wp.frame)) {
    case 'asl':
      return targetMsl;
    case 'terrain':
      return targetMsl - (groundMsl ?? homeAltMsl);
    default:
      return targetMsl - homeAltMsl;
  }
}

/**
 * Evaluate every sample along the route against the loaded 3D terrain & building
 * surface using the configured safety margin (meters).
 */
export function evaluateRouteCollisions(
  items: MissionItem[],
  homePosition: TouchCollisionHome | null,
  surface: Pick<TerrainSurfaceData, 'elevationAt' | 'buildingHeightAt'>,
  safetyMarginM: number,
): CollisionCheckSample[] {
  const margin = clampSafetyMargin(safetyMarginM);
  const geometry = buildRouteSamples(items);
  if (geometry.length === 0) return [];

  const bySeq = new Map<number, MissionItem>();
  for (const item of items) bySeq.set(item.seq, item);

  const firstSample = geometry[0]!;
  // Determine home reference elevation in MSL:
  // 1. Explicit non-zero homePosition.alt if available
  // 2. Ground elevation at homePosition
  // 3. Ground elevation at first located waypoint (critical for offline planning)
  let homeAltMsl = 0;
  if (homePosition && typeof homePosition.alt === 'number' && Number.isFinite(homePosition.alt) && homePosition.alt !== 0) {
    homeAltMsl = homePosition.alt;
  } else if (homePosition) {
    homeAltMsl = surface.elevationAt(homePosition.lat, homePosition.lon) ?? surface.elevationAt(firstSample.lat, firstSample.lon) ?? 0;
  } else {
    homeAltMsl = surface.elevationAt(firstSample.lat, firstSample.lon) ?? 0;
  }

  return geometry.map((sample) => {
    const fromWp = bySeq.get(sample.fromSeq)!;
    const toWp = bySeq.get(sample.toSeq)!;

    const fromGround = surface.elevationAt(fromWp.latitude, fromWp.longitude);
    const toGround = surface.elevationAt(toWp.latitude, toWp.longitude);
    const sampleGround = surface.elevationAt(sample.lat, sample.lon);

    const fromAltMsl = resolveWaypointAltMsl(fromWp, fromGround, homeAltMsl);
    const toAltMsl = resolveWaypointAltMsl(toWp, toGround, homeAltMsl);

    const followsTerrain =
      mavFrameToAltFrame(fromWp.frame) === 'terrain' ||
      mavFrameToAltFrame(toWp.frame) === 'terrain';

    let flightAltMsl: number;
    if (followsTerrain && sampleGround !== null) {
      const fromAgl = fromAltMsl - (fromGround ?? homeAltMsl);
      const toAgl = toAltMsl - (toGround ?? homeAltMsl);
      flightAltMsl = sampleGround + fromAgl + (toAgl - fromAgl) * sample.legT;
    } else {
      flightAltMsl = fromAltMsl + (toAltMsl - fromAltMsl) * sample.legT;
    }

    const buildingHeightM = surface.buildingHeightAt(sample.lat, sample.lon);
    const obstacleTopMsl = sampleGround !== null ? sampleGround + buildingHeightM : null;
    const clearanceM = obstacleTopMsl !== null ? flightAltMsl - obstacleTopMsl : null;

    const isHazard =
      !sample.isLandingTouchdown &&
      clearanceM !== null &&
      clearanceM < margin;

    let hazardKind: CollisionHazardKind | null = null;
    if (isHazard && sampleGround !== null) {
      const terrainClearance = flightAltMsl - sampleGround;
      hazardKind = buildingHeightM > 0 && terrainClearance >= margin ? 'building' : 'terrain';
    }

    // Choose the waypoint that best addresses this point on the leg.
    let problemWp = fromWp;
    let problemDisplayNum = sample.fromDisplayNum;
    if (sample.fromSeq !== sample.toSeq) {
      if (sample.legT >= 0.65) {
        problemWp = toWp;
        problemDisplayNum = sample.toDisplayNum;
      } else if (sample.legT > 0.35 && toAltMsl < fromAltMsl) {
        problemWp = toWp;
        problemDisplayNum = sample.toDisplayNum;
      }
    }

    const deficitM = isHazard && clearanceM !== null ? Math.max(1, Math.ceil(margin - clearanceM)) : 0;
    let recommendedAlt: number | null = null;
    if (isHazard && obstacleTopMsl !== null) {
      const problemGround = surface.elevationAt(problemWp.latitude, problemWp.longitude);
      const targetMsl = obstacleTopMsl + margin;
      const inFrame = mslToWaypointFrameAlt(problemWp, targetMsl, problemGround, homeAltMsl);
      recommendedAlt = Math.max(
        5,
        Math.min(500, Math.ceil(Math.max(problemWp.altitude + deficitM, inFrame))),
      );
    }

    return {
      ...sample,
      flightAltMsl,
      terrainMsl: sampleGround,
      buildingHeightM,
      obstacleTopMsl,
      clearanceM,
      isHazard,
      hazardKind,
      problemSeq: problemWp.seq,
      problemDisplayNum,
      problemLat: problemWp.latitude,
      problemLon: problemWp.longitude,
      deficitM,
      recommendedAlt,
    };
  });
}

// ─── Building Footprint Spatial Lookup ───────────────────────────────────────

interface IndexedBuilding {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  heightM: number;
  rings: Array<Array<[number, number]>>;
}

function pointInRingLonLat(lon: number, lat: number, ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersects = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointToSegmentDistSqMeters(
  lon: number,
  lat: number,
  aLon: number,
  aLat: number,
  bLon: number,
  bLat: number,
  mPerDegLon: number,
): number {
  const ax = (aLon - lon) * mPerDegLon;
  const ay = (aLat - lat) * M_PER_DEG_LAT;
  const bx = (bLon - lon) * mPerDegLon;
  const by = (bLat - lat) * M_PER_DEG_LAT;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq)) : 0;
  const px = ax + dx * t;
  const py = ay + dy * t;
  return px * px + py * py;
}

/**
 * Create a fast building height lookup function (m AGL) for a set of 3D building polygons.
 * Includes a small horizontal clearance pad so flights grazing a building wall are also caught.
 */
export function createBuildingHeightLookup(
  buildings: Building[],
  horizontalPadM = BUILDING_HORIZONTAL_PAD_M,
): (lat: number, lon: number) => number {
  if (buildings.length === 0) return () => 0;

  const indexed: IndexedBuilding[] = [];
  for (const b of buildings) {
    const outer = b.rings[0];
    if (!outer || outer.length < 3 || !Number.isFinite(b.heightM) || b.heightM <= 0) continue;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const pt of outer) {
      const lon = pt[0];
      const lat = pt[1];
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    const midLat = (minLat + maxLat) / 2;
    const padLat = horizontalPadM / M_PER_DEG_LAT;
    const cosLat = Math.max(0.1, Math.cos((midLat * Math.PI) / 180));
    const padLon = horizontalPadM / (M_PER_DEG_LAT * cosLat);
    indexed.push({
      minLon: minLon - padLon,
      maxLon: maxLon + padLon,
      minLat: minLat - padLat,
      maxLat: maxLat + padLat,
      heightM: b.heightM,
      rings: b.rings,
    });
  }

  const padSq = horizontalPadM * horizontalPadM;

  return (lat: number, lon: number): number => {
    let maxH = 0;
    const mPerDegLon = M_PER_DEG_LAT * Math.max(0.1, Math.cos((lat * Math.PI) / 180));

    for (const b of indexed) {
      if (b.heightM <= maxH) continue;
      if (lon < b.minLon || lon > b.maxLon || lat < b.minLat || lat > b.maxLat) continue;

      const outer = b.rings[0]!;
      let hits = pointInRingLonLat(lon, lat, outer);
      if (hits && b.rings.length > 1) {
        // Respect courtyard holes
        for (let h = 1; h < b.rings.length; h++) {
          if (pointInRingLonLat(lon, lat, b.rings[h]!)) {
            hits = false;
            break;
          }
        }
      }

      if (!hits && padSq > 0) {
        for (let i = 0; i < outer.length - 1; i++) {
          const p0 = outer[i]!;
          const p1 = outer[i + 1]!;
          if (pointToSegmentDistSqMeters(lon, lat, p0[0], p0[1], p1[0], p1[1], mPerDegLon) <= padSq) {
            hits = true;
            break;
          }
        }
      }

      if (hits) maxH = b.heightM;
    }

    return maxH;
  };
}

// ─── Dual-Runtime DEM Terrarium Heightfield Loader ───────────────────────────

function lonToTileX(lon: number, z: number): number {
  return ((lon + 180) / 360) * 2 ** z;
}

function latToTileY(lat: number, z: number): number {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
}

function hasElectronRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as { electronAPI?: unknown }).electronAPI);
}

function demTileUrl(z: number, x: number, y: number): string {
  if (hasElectronRuntime()) {
    return `tile-cache://dem/${z}/${x}/${y}.png${tileVersionSuffix()}`;
  }
  return PUBLIC_TERRARIUM_URL
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
}

function pickOptimalDemZoom(minLat: number, minLon: number, maxLat: number, maxLon: number): number {
  for (let z = 14; z >= 8; z--) {
    const n = 2 ** z;
    const clamp = (v: number) => Math.max(0, Math.min(n - 1, v));
    const x0 = clamp(Math.floor(lonToTileX(minLon, z)));
    const x1 = clamp(Math.floor(lonToTileX(maxLon, z)));
    const y0 = clamp(Math.floor(latToTileY(maxLat, z)));
    const y1 = clamp(Math.floor(latToTileY(minLat, z)));
    if ((x1 - x0 + 1) * (y1 - y0 + 1) <= DEM_MAX_TILES) {
      return z;
    }
  }
  return 8;
}

function loadTerrariumTilePixels(z: number, x: number, y: number): Promise<Uint8ClampedArray | null> {
  return new Promise<Uint8ClampedArray | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;
    const finish = (data: Uint8ClampedArray | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(data);
    };
    const timer = setTimeout(() => finish(null), DEM_TILE_TIMEOUT_MS);
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = TILE_SIZE;
        canvas.height = TILE_SIZE;
        const ctx = canvas.getContext('2d');
        if (!ctx) return finish(null);
        ctx.drawImage(img, 0, 0, TILE_SIZE, TILE_SIZE);
        finish(ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data);
      } catch {
        finish(null);
      }
    };
    img.onerror = () => finish(null);
    img.src = demTileUrl(z, x, y);
  });
}

interface DemField {
  zoom: number;
  originTileX: number;
  originTileY: number;
  width: number;
  height: number;
  elev: Float32Array;
  loadedTiles: number;
}

async function loadDemField(
  minLat: number,
  minLon: number,
  maxLat: number,
  maxLon: number,
): Promise<DemField> {
  const zoom = pickOptimalDemZoom(minLat, minLon, maxLat, maxLon);
  const n = 2 ** zoom;
  const clamp = (v: number) => Math.max(0, Math.min(n - 1, v));
  const x0 = clamp(Math.floor(lonToTileX(minLon, zoom)));
  const x1 = clamp(Math.floor(lonToTileX(maxLon, zoom)));
  const y0 = clamp(Math.floor(latToTileY(maxLat, zoom)));
  const y1 = clamp(Math.floor(latToTileY(minLat, zoom)));

  const tilesX = x1 - x0 + 1;
  const tilesY = y1 - y0 + 1;
  const width = tilesX * TILE_SIZE;
  const height = tilesY * TILE_SIZE;
  const elev = new Float32Array(width * height);
  elev.fill(Number.NaN);

  let loadedTiles = 0;

  await Promise.all(
    Array.from({ length: tilesX * tilesY }, (_, idx) => {
      const cx = idx % tilesX;
      const cy = Math.floor(idx / tilesX);
      return loadTerrariumTilePixels(zoom, x0 + cx, y0 + cy).then((pixels) => {
        if (!pixels) return;
        let hasOpaque = false;
        for (let py = 0; py < TILE_SIZE; py++) {
          const dstRow = (cy * TILE_SIZE + py) * width + cx * TILE_SIZE;
          const srcRow = py * TILE_SIZE * 4;
          for (let px = 0; px < TILE_SIZE; px++) {
            const s = srcRow + px * 4;
            if (pixels[s + 3]! === 0) continue;
            hasOpaque = true;
            elev[dstRow + px] = decodeTerrarium(pixels[s]!, pixels[s + 1]!, pixels[s + 2]!);
          }
        }
        if (hasOpaque) loadedTiles++;
      });
    }),
  );

  return { zoom, originTileX: x0, originTileY: y0, width, height, elev, loadedTiles };
}

function sampleDemField(field: DemField, lat: number, lon: number): number | null {
  const gx = lonToTileX(lon, field.zoom) * TILE_SIZE - field.originTileX * TILE_SIZE;
  const gy = latToTileY(lat, field.zoom) * TILE_SIZE - field.originTileY * TILE_SIZE;
  const x = Math.min(field.width - 1, Math.max(0, gx));
  const y = Math.min(field.height - 1, Math.max(0, gy));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(field.width - 1, x0 + 1);
  const y1 = Math.min(field.height - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;

  const e00 = field.elev[y0 * field.width + x0]!;
  const e10 = field.elev[y0 * field.width + x1]!;
  const e01 = field.elev[y1 * field.width + x0]!;
  const e11 = field.elev[y1 * field.width + x1]!;

  if (Number.isNaN(e00) || Number.isNaN(e10) || Number.isNaN(e01) || Number.isNaN(e11)) {
    const nearest = field.elev[Math.round(y) * field.width + Math.round(x)]!;
    return Number.isNaN(nearest) ? null : nearest;
  }

  const e0 = e00 + (e10 - e00) * tx;
  const e1 = e01 + (e11 - e01) * tx;
  return e0 + (e1 - e0) * ty;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

/**
 * Load 3D terrain DEM heightfield + 3D building footprints covering a mission route.
 * Falls back cleanly to Open-Meteo elevation API if DEM tiles are unavailable.
 */
export async function loadTouchCollisionSurface(
  items: MissionItem[],
  homePosition: TouchCollisionHome | null,
): Promise<TerrainSurfaceData> {
  const samples = buildRouteSamples(items);
  const coords: Array<{ lat: number; lon: number }> = samples.map((s) => ({ lat: s.lat, lon: s.lon }));
  if (homePosition) coords.push({ lat: homePosition.lat, lon: homePosition.lon });

  if (coords.length === 0) {
    return {
      elevationAt: () => null,
      buildingHeightAt: () => 0,
      elevationSource: 'unavailable',
      buildingsLoaded: false,
      buildingCount: 0,
    };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const c of coords) {
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
    if (c.lon < minLon) minLon = c.lon;
    if (c.lon > maxLon) maxLon = c.lon;
  }

  // Pad bounding box by ~150m for crisp interpolation and edge buildings
  const centerLat = (minLat + maxLat) / 2;
  const centerLon = (minLon + maxLon) / 2;
  const padLat = 150 / M_PER_DEG_LAT;
  const padLon = 150 / (M_PER_DEG_LAT * Math.max(0.1, Math.cos((centerLat * Math.PI) / 180)));

  const halfDiagM = haversineMeters(minLat, minLon, maxLat, maxLon) / 2;
  const buildingRadiusM = Math.min(2_500, Math.max(350, halfDiagM + 150));

  const [demField, buildings] = await Promise.all([
    loadDemField(minLat - padLat, minLon - padLon, maxLat + padLat, maxLon + padLon),
    withTimeout(
      loadTileBuildings('openfreemap', centerLat, centerLon, buildingRadiusM),
      BUILDING_LOAD_TIMEOUT_MS,
      [] as Building[],
    ),
  ]);

  const buildingHeightAt = createBuildingHeightLookup(buildings);

  if (demField.loadedTiles > 0) {
    // Verify at least one route point resolves to a finite elevation
    const hasAnyElevation = coords.some((c) => sampleDemField(demField, c.lat, c.lon) !== null);
    if (hasAnyElevation) {
      return {
        elevationAt: (lat, lon) => sampleDemField(demField, lat, lon),
        buildingHeightAt,
        elevationSource: 'dem-tiles',
        buildingsLoaded: buildings.length > 0,
        buildingCount: buildings.length,
      };
    }
  }

  // Fallback to Open-Meteo Copernicus DEM API if Terrarium tiles failed to load
  const fallbackElevations = await getElevations(coords);
  const fallbackMap = new Map<string, number>();
  coords.forEach((c, i) => {
    const h = fallbackElevations[i];
    if (h !== null && h !== undefined && Number.isFinite(h)) {
      fallbackMap.set(`${c.lat.toFixed(5)},${c.lon.toFixed(5)}`, h);
    }
  });

  if (fallbackMap.size > 0) {
    return {
      elevationAt: (lat, lon) => fallbackMap.get(`${lat.toFixed(5)},${lon.toFixed(5)}`) ?? null,
      buildingHeightAt,
      elevationSource: 'open-meteo',
      buildingsLoaded: buildings.length > 0,
      buildingCount: buildings.length,
    };
  }

  return {
    elevationAt: () => null,
    buildingHeightAt,
    elevationSource: 'unavailable',
    buildingsLoaded: buildings.length > 0,
    buildingCount: buildings.length,
  };
}
