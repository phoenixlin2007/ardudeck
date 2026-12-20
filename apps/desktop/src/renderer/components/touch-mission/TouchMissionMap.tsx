import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  commandHasLocation,
  hasValidCoordinates,
  MAV_CMD,
  type MissionItem,
} from '../../../shared/mission-types';
import { MAP_LAYERS, type LayerKey, type MapLayer } from '../../../shared/map-layers';
import { useEditModeStore } from '../../stores/edit-mode-store';
import { useTelemetryStore } from '../../stores/telemetry-store';
import type { TouchTool } from '../../stores/touch-mission-store';
import { oneFingerZoomFromDelta, strokeDistanceMeters, type LatLon } from './freehand-path';
import { fitBoundsPaddingForViewport } from './touch-layout';
import { useTouchStrings } from './touch-strings';

// Use pre-built CSP worker to match Mission3DPanel / Electron packaged builds.
maplibregl.setWorkerUrl(new URL('maplibre-worker.js', document.baseURI).href);

export const TOUCH_LAYER_KEYS = ['googleSat', 'satellite', 'osm', 'dark', 'terrain'] as const;
export type TouchLayerKey = (typeof TOUCH_LAYER_KEYS)[number];

export interface TouchCollisionMapOverlay {
  status: 'idle' | 'loading' | 'scanning' | 'hazard' | 'safe';
  /** Checked route polyline coordinates [lon, lat][] up to current scanner head */
  checkedCoords: Array<[number, number]>;
  /** Highlighted hazard polyline segments [lon, lat][][] */
  hazardSegments: Array<Array<[number, number]>>;
  /** Highlighted exact hazard points [lon, lat][] */
  hazardPoints: Array<[number, number]>;
  /** Active scanner probe sitting directly on the route */
  probe: {
    lat: number;
    lon: number;
    progressPct: number;
    legLabel: string;
    clearanceText: string | null;
    isHazard: boolean;
  } | null;
  /** Waypoint seqs flagged with collision risk */
  problemSeqs: number[];
  /** Currently stopped / focused problematic waypoint seq */
  activeProblemSeq: number | null;
}

export interface TouchMissionMapHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  resetNorth: () => void;
  fitMission: () => void;
  centerOnVehicle: () => void;
  focusPoint: (lat: number, lon: number, minZoom?: number) => void;
  getCenter: () => LatLon | null;
}

interface TouchHomePosition {
  lat: number;
  lon: number;
  alt?: number;
}

interface TouchMissionMapProps {
  items: MissionItem[];
  homePosition: TouchHomePosition | null;
  selectedSeq: number | null;
  currentSeq: number | null;
  tool: TouchTool;
  layerKey: TouchLayerKey;
  draftStroke: LatLon[] | null;
  draftSimplified: LatLon[] | null;
  collisionOverlay?: TouchCollisionMapOverlay | null;
  onBearingChange: (bearingDeg: number) => void;
  onTapAdd: (lat: number, lon: number) => void;
  onSelectWaypoint: (seq: number) => void;
  onMoveWaypoint: (seq: number, lat: number, lon: number) => void;
  onCompleteStroke: (rawPoints: LatLon[]) => void;
}

const DRAG_START_PX = 8;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_PX = 32;
const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function hasElectronRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as { electronAPI?: unknown }).electronAPI);
}

/**
 * Resolve raster tile URLs for either Electron offline tile-cache or browser HTTPS fallback (iPad Safari preview).
 */
export function resolveTouchMapTiles(layerKey: TouchLayerKey): { tiles: string[]; maxzoom: number } {
  const layer = MAP_LAYERS[layerKey as LayerKey] as MapLayer | undefined;
  const fallback = MAP_LAYERS.satellite as MapLayer;
  const chosen = layer ?? fallback;

  if (hasElectronRuntime()) {
    return {
      tiles: [`tile-cache://${layerKey}/{z}/{x}/{y}.png`],
      maxzoom: chosen.maxNativeZoom ?? chosen.maxZoom,
    };
  }

  // Browser preview fallback: skip quadkey-only layers and expand {s} subdomains.
  const webLayer = chosen.url.includes('{q}') ? fallback : chosen;
  const subs = webLayer.subdomains;
  const tiles = subs.length > 0
    ? subs.map((s) => webLayer.url.replace('{s}', s))
    : [webLayer.url];
  return {
    tiles,
    maxzoom: webLayer.maxNativeZoom ?? webLayer.maxZoom,
  };
}

function buildTouchMapStyle(layerKey: TouchLayerKey): maplibregl.StyleSpecification {
  const { tiles, maxzoom } = resolveTouchMapTiles(layerKey);
  return {
    version: 8,
    sources: {
      'touch-raster': {
        type: 'raster',
        tiles,
        tileSize: 256,
        maxzoom,
      },
    },
    layers: [
      {
        id: 'touch-raster-layer',
        type: 'raster',
        source: 'touch-raster',
      },
    ],
  };
}

function lockMapGesturesLocal(map: maplibregl.Map): () => void {
  const was = {
    dragPan: map.dragPan.isEnabled(),
    scrollZoom: map.scrollZoom.isEnabled(),
    dragRotate: map.dragRotate.isEnabled(),
    touchZoomRotate: map.touchZoomRotate.isEnabled(),
    doubleClickZoom: map.doubleClickZoom.isEnabled(),
  };
  map.dragPan.disable();
  map.scrollZoom.disable();
  map.dragRotate.disable();
  map.touchZoomRotate.disable();
  map.doubleClickZoom.disable();
  return () => {
    if (was.dragPan) map.dragPan.enable();
    if (was.scrollZoom) map.scrollZoom.enable();
    if (was.dragRotate) map.dragRotate.enable();
    if (was.touchZoomRotate) map.touchZoomRotate.enable();
    if (was.doubleClickZoom) map.doubleClickZoom.enable();
  };
}

function ensureOverlayLayers(map: maplibregl.Map): void {
  if (!map.getSource('touch-mission-route')) {
    map.addSource('touch-mission-route', { type: 'geojson', data: EMPTY_FC });
  }
  if (!map.getSource('touch-mission-rtl')) {
    map.addSource('touch-mission-rtl', { type: 'geojson', data: EMPTY_FC });
  }
  if (!map.getSource('touch-draft-route')) {
    map.addSource('touch-draft-route', { type: 'geojson', data: EMPTY_FC });
  }
  if (!map.getSource('touch-check-safe')) {
    map.addSource('touch-check-safe', { type: 'geojson', data: EMPTY_FC });
  }
  if (!map.getSource('touch-check-hazard')) {
    map.addSource('touch-check-hazard', { type: 'geojson', data: EMPTY_FC });
  }

  if (!map.getLayer('touch-mission-rtl-line')) {
    map.addLayer({
      id: 'touch-mission-rtl-line',
      type: 'line',
      source: 'touch-mission-rtl',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#f59e0b',
        'line-width': 3,
        'line-opacity': 0.85,
        'line-dasharray': [2, 2],
      },
    });
  }

  if (!map.getLayer('touch-mission-route-casing')) {
    map.addLayer({
      id: 'touch-mission-route-casing',
      type: 'line',
      source: 'touch-mission-route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#0f172a',
        'line-width': 7,
        'line-opacity': 0.65,
      },
    });
  }

  if (!map.getLayer('touch-mission-route-line')) {
    map.addLayer({
      id: 'touch-mission-route-line',
      type: 'line',
      source: 'touch-mission-route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#38bdf8',
        'line-width': 4,
        'line-opacity': 0.95,
      },
    });
  }

  if (!map.getLayer('touch-check-safe-line')) {
    map.addLayer({
      id: 'touch-check-safe-line',
      type: 'line',
      source: 'touch-check-safe',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#10b981',
        'line-width': 5.5,
        'line-opacity': 0.96,
      },
    });
  }

  if (!map.getLayer('touch-check-hazard-line')) {
    map.addLayer({
      id: 'touch-check-hazard-line',
      type: 'line',
      source: 'touch-check-hazard',
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#ef4444',
        'line-width': 7,
        'line-opacity': 1,
      },
    });
  }

  if (!map.getLayer('touch-check-hazard-points')) {
    map.addLayer({
      id: 'touch-check-hazard-points',
      type: 'circle',
      source: 'touch-check-hazard',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 6,
        'circle-color': '#ef4444',
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2,
      },
    });
  }

  if (!map.getLayer('touch-draft-line')) {
    map.addLayer({
      id: 'touch-draft-line',
      type: 'line',
      source: 'touch-draft-route',
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#22d3ee',
        'line-width': 4.5,
        'line-dasharray': [2, 1.5],
        'line-opacity': 0.95,
      },
    });
  }

  if (!map.getLayer('touch-draft-points')) {
    map.addLayer({
      id: 'touch-draft-points',
      type: 'circle',
      source: 'touch-draft-route',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 7,
        'circle-color': '#22d3ee',
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2,
      },
    });
  }
}

function pinBadgeStyle(
  cmd: number,
  isSelected: boolean,
  isCurrent: boolean,
  isProblem = false,
): { bg: string; ring: string; tag?: string } {
  if (isProblem) return { bg: '#dc2626', ring: 'rgba(239, 68, 68, 0.7)', tag: '!' }; // i18n-exempt
  if (isCurrent) return { bg: '#f97316', ring: 'rgba(249, 115, 22, 0.45)' };
  if (isSelected) return { bg: '#3b82f6', ring: 'rgba(59, 130, 246, 0.5)' };
  switch (cmd) {
    case MAV_CMD.NAV_SPLINE_WAYPOINT:
      return { bg: '#06b6d4', ring: 'rgba(6, 182, 212, 0.3)', tag: 'S' }; // i18n-exempt
    case MAV_CMD.NAV_LOITER_UNLIM:
    case MAV_CMD.NAV_LOITER_TIME:
    case MAV_CMD.NAV_LOITER_TURNS:
      return { bg: '#a855f7', ring: 'rgba(168, 85, 247, 0.35)', tag: 'L' }; // i18n-exempt
    case MAV_CMD.NAV_LAND:
    case MAV_CMD.NAV_VTOL_LAND:
      return { bg: '#ef4444', ring: 'rgba(239, 68, 68, 0.35)', tag: '▼' }; // i18n-exempt
    default:
      return { bg: '#0ea5e9', ring: 'rgba(14, 165, 233, 0.3)' };
  }
}

export const TouchMissionMap = forwardRef<TouchMissionMapHandle, TouchMissionMapProps>(
  function TouchMissionMap(
    {
      items,
      homePosition,
      selectedSeq,
      currentSeq,
      tool,
      layerKey,
      draftStroke,
      draftSimplified,
      collisionOverlay = null,
      onBearingChange,
      onTapAdd,
      onSelectWaypoint,
      onMoveWaypoint,
      onCompleteStroke,
    },
    ref,
  ) {
    const s = useTouchStrings();
    const containerRef = useRef<HTMLDivElement>(null);
    const drawCanvasRef = useRef<HTMLCanvasElement>(null);
    const mapRef = useRef<maplibregl.Map | null>(null);
    const [mapReady, setMapReady] = useState(false);

    // Pin DOM refs for 60fps imperative projection without React re-render overhead.
    const pinElsRef = useRef<Map<number, HTMLButtonElement>>(new Map());
    const homeElRef = useRef<HTMLDivElement | null>(null);
    const vehicleElRef = useRef<HTMLDivElement | null>(null);
    const probeElRef = useRef<HTMLDivElement | null>(null);
    const collisionOverlayRef = useRef(collisionOverlay);
    collisionOverlayRef.current = collisionOverlay;

    const [dragPreview, setDragPreview] = useState<{
      seq: number;
      num: number;
      lat: number;
      lon: number;
      x: number;
      y: number;
    } | null>(null);
    const dragPreviewRef = useRef(dragPreview);
    dragPreviewRef.current = dragPreview;

    const toolRef = useRef(tool);
    toolRef.current = tool;
    const onTapAddRef = useRef(onTapAdd);
    onTapAddRef.current = onTapAdd;
    const onSelectRef = useRef(onSelectWaypoint);
    onSelectRef.current = onSelectWaypoint;
    const onMoveRef = useRef(onMoveWaypoint);
    onMoveRef.current = onMoveWaypoint;
    const onBearingRef = useRef(onBearingChange);
    onBearingRef.current = onBearingChange;
    const onCompleteStrokeRef = useRef(onCompleteStroke);
    onCompleteStrokeRef.current = onCompleteStroke;

    // Live telemetry subscription for vehicle icon (lat, lon, heading, armed).
    const position = useTelemetryStore((t) => t.position);
    const gps = useTelemetryStore((t) => t.gps);
    const vfrHud = useTelemetryStore((t) => t.vfrHud);
    const flight = useTelemetryStore((t) => t.flight);

    const vehiclePos = useMemo<LatLon | null>(() => {
      if (hasValidCoordinates(position.lat, position.lon)) {
        return { lat: position.lat, lon: position.lon };
      }
      if (gps.fixType >= 2 && hasValidCoordinates(gps.lat, gps.lon)) {
        return { lat: gps.lat, lon: gps.lon };
      }
      return null;
    }, [position.lat, position.lon, gps.fixType, gps.lat, gps.lon]);

    const locatedWaypoints = useMemo(
      () =>
        items.filter(
          (wp) => commandHasLocation(wp.command) && hasValidCoordinates(wp.latitude, wp.longitude),
        ),
      [items],
    );

    const hasRtlTail = useMemo(
      () => items.some((wp) => wp.command === MAV_CMD.NAV_RETURN_TO_LAUNCH),
      [items],
    );

    const locatedRef = useRef(locatedWaypoints);
    locatedRef.current = locatedWaypoints;
    const homeRef = useRef(homePosition);
    homeRef.current = homePosition;
    const vehiclePosRef = useRef(vehiclePos);
    vehiclePosRef.current = vehiclePos;
    const vehicleHeadingRef = useRef(vfrHud.heading);
    vehicleHeadingRef.current = vfrHud.heading;

    // 60fps pin & marker projection helper
    const syncDomMarkers = useCallback(() => {
      const map = mapRef.current;
      if (!map) return;

      const preview = dragPreviewRef.current;
      for (const wp of locatedRef.current) {
        const el = pinElsRef.current.get(wp.seq);
        if (!el) continue;
        const lon = preview && preview.seq === wp.seq ? preview.lon : wp.longitude;
        const lat = preview && preview.seq === wp.seq ? preview.lat : wp.latitude;
        const p = map.project([lon, lat]);
        el.style.transform = `translate3d(${p.x - 24}px, ${p.y - 24}px, 0)`;
      }

      if (homeElRef.current && homeRef.current) {
        const p = map.project([homeRef.current.lon, homeRef.current.lat]);
        homeElRef.current.style.transform = `translate3d(${p.x - 16}px, ${p.y - 16}px, 0)`;
      }

      if (vehicleElRef.current && vehiclePosRef.current) {
        const p = map.project([vehiclePosRef.current.lon, vehiclePosRef.current.lat]);
        vehicleElRef.current.style.transform = `translate3d(${p.x - 20}px, ${p.y - 20}px, 0) rotate(${vehicleHeadingRef.current}deg)`;
      }

      const probe = collisionOverlayRef.current?.probe;
      if (probeElRef.current && probe) {
        const p = map.project([probe.lon, probe.lat]);
        probeElRef.current.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
      }
    }, []);

    // Push route & draft GeoJSON updates to MapLibre sources
    const syncGeoJson = useCallback(() => {
      const map = mapRef.current;
      if (!map || !map.isStyleLoaded()) return;

      const preview = dragPreviewRef.current;
      const coords = locatedRef.current.map((wp): [number, number] =>
        preview && preview.seq === wp.seq
          ? [preview.lon, preview.lat]
          : [wp.longitude, wp.latitude],
      );

      const routeSrc = map.getSource('touch-mission-route') as maplibregl.GeoJSONSource | undefined;
      if (routeSrc) {
        routeSrc.setData(
          coords.length >= 2
            ? {
                type: 'FeatureCollection',
                features: [
                  {
                    type: 'Feature',
                    properties: {},
                    geometry: { type: 'LineString', coordinates: coords },
                  },
                ],
              }
            : EMPTY_FC,
        );
      }

      const rtlSrc = map.getSource('touch-mission-rtl') as maplibregl.GeoJSONSource | undefined;
      if (rtlSrc) {
        const lastCoord = coords[coords.length - 1];
        const target = homeRef.current
          ? ([homeRef.current.lon, homeRef.current.lat] as [number, number])
          : coords[0];
        if (hasRtlTail && lastCoord && target && coords.length >= 1) {
          rtlSrc.setData({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                properties: {},
                geometry: { type: 'LineString', coordinates: [lastCoord, target] },
              },
            ],
          });
        } else {
          rtlSrc.setData(EMPTY_FC);
        }
      }

      const draftSrc = map.getSource('touch-draft-route') as maplibregl.GeoJSONSource | undefined;
      if (draftSrc) {
        const pts = draftSimplified ?? draftStroke;
        if (pts && pts.length >= 2) {
          const lineCoords = pts.map((p): [number, number] => [p.lon, p.lat]);
          const features: GeoJSON.Feature[] = [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'LineString', coordinates: lineCoords },
            },
            ...(draftSimplified ?? []).map(
              (p): GeoJSON.Feature => ({
                type: 'Feature',
                properties: {},
                geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
              }),
            ),
          ];
          draftSrc.setData({ type: 'FeatureCollection', features });
        } else {
          draftSrc.setData(EMPTY_FC);
        }
      }

      const ov = collisionOverlayRef.current;
      const safeSrc = map.getSource('touch-check-safe') as maplibregl.GeoJSONSource | undefined;
      if (safeSrc) {
        if (ov && ov.checkedCoords.length >= 2) {
          safeSrc.setData({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                properties: {},
                geometry: { type: 'LineString', coordinates: ov.checkedCoords },
              },
            ],
          });
        } else {
          safeSrc.setData(EMPTY_FC);
        }
      }

      const hazardSrc = map.getSource('touch-check-hazard') as maplibregl.GeoJSONSource | undefined;
      if (hazardSrc) {
        if (ov && (ov.hazardSegments.length > 0 || ov.hazardPoints.length > 0)) {
          const features: GeoJSON.Feature[] = [
            ...ov.hazardSegments
              .filter((seg) => seg.length >= 2)
              .map(
                (seg): GeoJSON.Feature => ({
                  type: 'Feature',
                  properties: {},
                  geometry: { type: 'LineString', coordinates: seg },
                }),
              ),
            ...ov.hazardPoints.map(
              (pt): GeoJSON.Feature => ({
                type: 'Feature',
                properties: {},
                geometry: { type: 'Point', coordinates: pt },
              }),
            ),
          ];
          hazardSrc.setData({ type: 'FeatureCollection', features });
        } else {
          hazardSrc.setData(EMPTY_FC);
        }
      }
    }, [draftStroke, draftSimplified, hasRtlTail]);

    // Initialize MapLibre once
    useEffect(() => {
      if (!containerRef.current || mapRef.current) return;

      const storedVp = useEditModeStore.getState().mapViewport;
      let initialCenter: [number, number] = [121.5654, 25.033];
      let initialZoom = 15;

      if (storedVp) {
        initialCenter = storedVp.center;
        initialZoom = storedVp.zoom;
      } else if (locatedRef.current.length > 0) {
        const first = locatedRef.current[0]!;
        initialCenter = [first.longitude, first.latitude];
        initialZoom = 16;
      } else if (vehiclePosRef.current) {
        initialCenter = [vehiclePosRef.current.lon, vehiclePosRef.current.lat];
        initialZoom = 16;
      } else if (homeRef.current) {
        initialCenter = [homeRef.current.lon, homeRef.current.lat];
        initialZoom = 16;
      }

      const map = new maplibregl.Map({
        container: containerRef.current,
        style: buildTouchMapStyle(layerKey),
        center: initialCenter,
        zoom: initialZoom,
        pitch: 0,
        bearing: storedVp?.bearing ?? 0,
        maxPitch: 60,
        attributionControl: false,
        doubleClickZoom: false,
      });

      // Use our custom smooth trackpad + pinch wheel handler instead of stock scrollZoom.
      map.scrollZoom.disable();

      const onStyleReady = () => {
        ensureOverlayLayers(map);
        syncGeoJson();
        syncDomMarkers();
        setMapReady(true);
      };

      map.on('load', onStyleReady);
      map.on('style.load', onStyleReady);
      map.on('render', syncDomMarkers);
      map.on('move', () => {
        syncDomMarkers();
        onBearingRef.current(map.getBearing());
      });
      map.on('moveend', () => {
        const c = map.getCenter();
        useEditModeStore.getState().setMapViewport({
          center: [c.lng, c.lat],
          zoom: map.getZoom(),
          pitch: map.getPitch(),
          bearing: map.getBearing(),
        });
        onBearingRef.current(map.getBearing());
      });

      mapRef.current = map;
      onBearingRef.current(map.getBearing());

      // Trackpad pinch (wheel + ctrlKey) and regular wheel zoom
      const canvasContainer = map.getCanvasContainer();
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = map.getCanvas().getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const around = map.unproject([x, y]);
        const px = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
        const divisor = e.ctrlKey ? 85 : 220;
        const nextZoom = Math.max(2, Math.min(21, map.getZoom() - px / divisor));
        map.zoomTo(nextZoom, { duration: 0, around });
      };
      canvasContainer.addEventListener('wheel', onWheel, { passive: false });

      // Tap-to-add & One-finger Double-Tap-and-Drag zoom on map canvas
      const activeCanvasPointers = new Map<number, { x: number; y: number }>();
      let gestureHadMultiTouch = false;
      let tapCandidate: { pointerId: number; x0: number; y0: number; downAt: number; moved: boolean } | null = null;
      let lastTap: { x: number; y: number; at: number } | null = null;
      let oneFingerZoom: {
        pointerId: number;
        startY: number;
        startZoom: number;
        around: maplibregl.LngLat;
        moved: boolean;
        unlock: () => void;
      } | null = null;

      const onCanvasPointerDown = (e: PointerEvent) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('[data-touch-pin]')) return;

        const rect = map.getCanvas().getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        activeCanvasPointers.set(e.pointerId, { x, y });

        if (activeCanvasPointers.size > 1) {
          gestureHadMultiTouch = true;
          tapCandidate = null;
          if (oneFingerZoom) {
            oneFingerZoom.unlock();
            oneFingerZoom = null;
          }
          return;
        }

        const currentTool = toolRef.current;
        const now = performance.now();

        // In pan / crosshair mode, check for double-tap (tap + drag zoom)
        if (
          (currentTool === 'pan' || currentTool === 'crosshair') &&
          lastTap &&
          now - lastTap.at <= DOUBLE_TAP_MS &&
          Math.hypot(x - lastTap.x, y - lastTap.y) <= DOUBLE_TAP_PX
        ) {
          lastTap = null;
          e.preventDefault();
          e.stopPropagation();
          try {
            canvasContainer.setPointerCapture(e.pointerId);
          } catch {
            // Ignore capture errors on synthetic events
          }
          oneFingerZoom = {
            pointerId: e.pointerId,
            startY: y,
            startZoom: map.getZoom(),
            around: map.unproject([x, y]),
            moved: false,
            unlock: lockMapGesturesLocal(map),
          };
          return;
        }

        tapCandidate = { pointerId: e.pointerId, x0: x, y0: y, downAt: now, moved: false };
      };

      const onCanvasPointerMove = (e: PointerEvent) => {
        const rect = map.getCanvas().getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        if (oneFingerZoom && e.pointerId === oneFingerZoom.pointerId) {
          const dy = y - oneFingerZoom.startY;
          if (Math.abs(dy) > 6) oneFingerZoom.moved = true;
          if (oneFingerZoom.moved) {
            const next = oneFingerZoomFromDelta(oneFingerZoom.startZoom, dy, 2, 21);
            map.zoomTo(next, { duration: 0, around: oneFingerZoom.around });
          }
          return;
        }

        if (tapCandidate && tapCandidate.pointerId === e.pointerId) {
          if (Math.hypot(x - tapCandidate.x0, y - tapCandidate.y0) > DRAG_START_PX) {
            tapCandidate.moved = true;
          }
        }
      };

      const onCanvasPointerUp = (e: PointerEvent) => {
        activeCanvasPointers.delete(e.pointerId);
        const rect = map.getCanvas().getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        if (oneFingerZoom && e.pointerId === oneFingerZoom.pointerId) {
          try {
            if (canvasContainer.hasPointerCapture(e.pointerId)) {
              canvasContainer.releasePointerCapture(e.pointerId);
            }
          } catch {
            // Ignore
          }
          const z = oneFingerZoom;
          oneFingerZoom = null;
          z.unlock();
          if (!z.moved) {
            map.easeTo({ zoom: Math.min(21, map.getZoom() + 1), around: z.around, duration: 220 });
          }
          return;
        }

        if (tapCandidate && tapCandidate.pointerId === e.pointerId) {
          const c = tapCandidate;
          tapCandidate = null;
          if (!c.moved && !gestureHadMultiTouch) {
            const currentTool = toolRef.current;
            if (currentTool === 'tap-add') {
              const lngLat = map.unproject([x, y]);
              onTapAddRef.current(lngLat.lat, lngLat.lng);
            } else if (currentTool === 'pan' || currentTool === 'crosshair') {
              lastTap = { x, y, at: performance.now() };
            }
          }
        }

        if (activeCanvasPointers.size === 0) {
          gestureHadMultiTouch = false;
        }
      };

      const onCanvasPointerCancel = (e: PointerEvent) => {
        activeCanvasPointers.delete(e.pointerId);
        if (oneFingerZoom && e.pointerId === oneFingerZoom.pointerId) {
          oneFingerZoom.unlock();
          oneFingerZoom = null;
        }
        if (tapCandidate?.pointerId === e.pointerId) tapCandidate = null;
        if (activeCanvasPointers.size === 0) gestureHadMultiTouch = false;
      };

      canvasContainer.addEventListener('pointerdown', onCanvasPointerDown, { capture: true });
      canvasContainer.addEventListener('pointermove', onCanvasPointerMove);
      canvasContainer.addEventListener('pointerup', onCanvasPointerUp);
      canvasContainer.addEventListener('pointercancel', onCanvasPointerCancel);

      return () => {
        canvasContainer.removeEventListener('wheel', onWheel);
        canvasContainer.removeEventListener('pointerdown', onCanvasPointerDown, { capture: true });
        canvasContainer.removeEventListener('pointermove', onCanvasPointerMove);
        canvasContainer.removeEventListener('pointerup', onCanvasPointerUp);
        canvasContainer.removeEventListener('pointercancel', onCanvasPointerCancel);
        map.remove();
        mapRef.current = null;
        setMapReady(false);
      };
      // layerKey changes are handled separately below so map isn't destroyed
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Switch base map layer without recreating the MapLibre instance
    const prevLayerRef = useRef<TouchLayerKey>(layerKey);
    useEffect(() => {
      const map = mapRef.current;
      if (!map || prevLayerRef.current === layerKey) return;
      prevLayerRef.current = layerKey;
      map.setStyle(buildTouchMapStyle(layerKey));
    }, [layerKey]);

    // Sync GeoJSON & DOM pins when mission items, home, selection, draft, or collision overlay change
    useEffect(() => {
      if (!mapReady) return;
      syncGeoJson();
      syncDomMarkers();
    }, [mapReady, items, homePosition, vehiclePos, vfrHud.heading, draftStroke, draftSimplified, dragPreview, collisionOverlay, syncGeoJson, syncDomMarkers]);

    // Imperative methods for thumb rail controls
    useImperativeHandle(
      ref,
      () => ({
        zoomIn: () => {
          const map = mapRef.current;
          if (!map) return;
          map.easeTo({ zoom: Math.min(21, map.getZoom() + 1.2), duration: 200 });
        },
        zoomOut: () => {
          const map = mapRef.current;
          if (!map) return;
          map.easeTo({ zoom: Math.max(2, map.getZoom() - 1.2), duration: 200 });
        },
        resetNorth: () => {
          const map = mapRef.current;
          if (!map) return;
          map.easeTo({ bearing: 0, pitch: 0, duration: 280 });
        },
        fitMission: () => {
          const map = mapRef.current;
          if (!map) return;
          const pts: Array<[number, number]> = locatedRef.current.map((w) => [w.longitude, w.latitude]);
          if (homeRef.current) pts.push([homeRef.current.lon, homeRef.current.lat]);
          if (pts.length === 0) {
            if (vehiclePosRef.current) {
              map.flyTo({ center: [vehiclePosRef.current.lon, vehiclePosRef.current.lat], zoom: 16, duration: 500 });
            }
            return;
          }
          if (pts.length === 1) {
            map.flyTo({ center: pts[0]!, zoom: 16, duration: 500 });
            return;
          }
          const bounds = new maplibregl.LngLatBounds(pts[0]!, pts[0]!);
          for (const p of pts) bounds.extend(p);
          const padding = fitBoundsPaddingForViewport(window.innerWidth, window.innerHeight);
          map.fitBounds(bounds, { padding, duration: 550 });
        },
        centerOnVehicle: () => {
          const map = mapRef.current;
          if (!map) return;
          const target = vehiclePosRef.current ?? (homeRef.current ? { lat: homeRef.current.lat, lon: homeRef.current.lon } : null);
          if (target) {
            map.flyTo({ center: [target.lon, target.lat], zoom: Math.max(map.getZoom(), 16), duration: 500 });
          }
        },
        focusPoint: (lat: number, lon: number, minZoom = 16) => {
          const map = mapRef.current;
          if (!map) return;
          map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), minZoom), duration: 550 });
        },
        getCenter: () => {
          const map = mapRef.current;
          if (!map) return null;
          const c = map.getCenter();
          return { lat: c.lat, lon: c.lng };
        },
      }),
      [],
    );

    // Waypoint Pin Pointer Dragging with anti-occlusion HUD callout
    const startPinPointerDown = useCallback(
      (e: React.PointerEvent<HTMLButtonElement>, wp: MissionItem, displayNum: number) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const map = mapRef.current;
        if (!map) return;
        e.preventDefault();
        e.stopPropagation();

        const targetEl = e.currentTarget;
        try {
          targetEl.setPointerCapture(e.pointerId);
        } catch {
          // Ignore
        }

        const unlock = lockMapGesturesLocal(map);
        const startClientX = e.clientX;
        const startClientY = e.clientY;
        const pointerId = e.pointerId;
        let started = false;

        const rectOfMap = () => map.getCanvas().getBoundingClientRect();

        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          const dx = ev.clientX - startClientX;
          const dy = ev.clientY - startClientY;
          if (!started && Math.hypot(dx, dy) < DRAG_START_PX) return;
          started = true;

          const r = rectOfMap();
          const px = ev.clientX - r.left;
          const py = ev.clientY - r.top;
          const lngLat = map.unproject([px, py]);
          setDragPreview({
            seq: wp.seq,
            num: displayNum,
            lat: lngLat.lat,
            lon: lngLat.lng,
            x: px,
            y: py,
          });
        };

        const cleanup = (ev: PointerEvent, commit: boolean) => {
          if (ev.pointerId !== pointerId) return;
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          try {
            if (targetEl.hasPointerCapture(pointerId)) targetEl.releasePointerCapture(pointerId);
          } catch {
            // Ignore
          }
          unlock();

          const currentDrag = dragPreviewRef.current;
          setDragPreview(null);

          if (commit && started && currentDrag && currentDrag.seq === wp.seq) {
            onMoveRef.current(wp.seq, currentDrag.lat, currentDrag.lon);
          } else if (!started && commit) {
            onSelectRef.current(wp.seq);
          }
        };

        const onUp = (ev: PointerEvent) => cleanup(ev, true);
        const onCancel = (ev: PointerEvent) => cleanup(ev, false);

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      },
      [],
    );

    // ─── Freehand Finger-Draw Canvas ────────────────────────────────────────
    const showDrawCanvas = tool === 'draw-path' && draftStroke === null;

    useEffect(() => {
      const canvas = drawCanvasRef.current;
      if (!canvas || !showDrawCanvas) return;

      const syncCanvasSize = () => {
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }
      };
      syncCanvasSize();
      const ro = new ResizeObserver(syncCanvasSize);
      ro.observe(canvas);

      let drawingPointerId: number | null = null;
      const screenPts: Array<{ x: number; y: number }> = [];
      const geoPts: LatLon[] = [];
      const activePointers = new Set<number>();

      const redraw = () => {
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (screenPts.length >= 2) {
          ctx.scale(dpr, dpr);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          // Outer cyan glow
          ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
          ctx.lineWidth = 7;
          ctx.shadowColor = '#06b6d4';
          ctx.shadowBlur = 14;
          ctx.beginPath();
          ctx.moveTo(screenPts[0]!.x, screenPts[0]!.y);
          for (let i = 1; i < screenPts.length; i++) {
            ctx.lineTo(screenPts[i]!.x, screenPts[i]!.y);
          }
          ctx.stroke();

          // Crisp inner core
          ctx.shadowBlur = 0;
          ctx.strokeStyle = '#ecfeff';
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
        ctx.restore();
      };

      const onDown = (e: PointerEvent) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const map = mapRef.current;
        if (!map) return;

        activePointers.add(e.pointerId);
        if (activePointers.size > 1 && screenPts.length < 6) {
          // Cancel accidental stroke if two fingers touched down immediately
          drawingPointerId = null;
          screenPts.length = 0;
          geoPts.length = 0;
          redraw();
          return;
        }
        if (drawingPointerId !== null) return;

        e.preventDefault();
        e.stopPropagation();
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore
        }

        const r = canvas.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        const ll = map.unproject([x, y]);

        drawingPointerId = e.pointerId;
        screenPts.length = 0;
        geoPts.length = 0;
        screenPts.push({ x, y });
        geoPts.push({ lat: ll.lat, lon: ll.lng });
        redraw();
      };

      const onMove = (e: PointerEvent) => {
        if (e.pointerId !== drawingPointerId) return;
        const map = mapRef.current;
        if (!map) return;

        const r = canvas.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        const prev = screenPts[screenPts.length - 1];
        if (prev && Math.hypot(x - prev.x, y - prev.y) < 4) return;

        const ll = map.unproject([x, y]);
        screenPts.push({ x, y });
        geoPts.push({ lat: ll.lat, lon: ll.lng });
        redraw();
      };

      const finishStroke = (e: PointerEvent, commit: boolean) => {
        activePointers.delete(e.pointerId);
        if (e.pointerId !== drawingPointerId) return;
        drawingPointerId = null;
        try {
          if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
        const captured = [...geoPts];
        screenPts.length = 0;
        geoPts.length = 0;
        redraw();

        if (commit && captured.length >= 2 && strokeDistanceMeters(captured) >= 5) {
          onCompleteStrokeRef.current(captured);
        }
      };

      const onUp = (e: PointerEvent) => finishStroke(e, true);
      const onCancel = (e: PointerEvent) => finishStroke(e, false);

      canvas.addEventListener('pointerdown', onDown);
      canvas.addEventListener('pointermove', onMove);
      canvas.addEventListener('pointerup', onUp);
      canvas.addEventListener('pointercancel', onCancel);

      return () => {
        ro.disconnect();
        canvas.removeEventListener('pointerdown', onDown);
        canvas.removeEventListener('pointermove', onMove);
        canvas.removeEventListener('pointerup', onUp);
        canvas.removeEventListener('pointercancel', onCancel);
      };
    }, [showDrawCanvas]);

    // Sequential display number (1..N across located waypoints)
    const displayNumBySeq = useMemo(() => {
      const m = new Map<number, number>();
      locatedWaypoints.forEach((wp, i) => m.set(wp.seq, i + 1));
      return m;
    }, [locatedWaypoints]);

    return (
      <div className="relative w-full h-full overflow-hidden">
        <div ref={containerRef} className="w-full h-full" />

        {/* Projected DOM overlays for Home, Vehicle, and Draggable Touch Pins */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden z-[5]">
          {homePosition && (
            <div
              ref={homeElRef}
              className="absolute top-0 left-0 w-8 h-8 rounded-full bg-emerald-600 border-2 border-white shadow-lg flex items-center justify-center text-xs font-bold text-white"
            >
              {/* i18n-exempt */}H
            </div>
          )}

          {vehiclePos && (
            <div
              ref={vehicleElRef}
              className="absolute top-0 left-0 w-10 h-10 flex items-center justify-center"
            >
              <svg
                className={`w-8 h-8 drop-shadow-lg ${flight.armed ? 'text-rose-400' : 'text-sky-300'}`}
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path d="M12 2L4.5 20.3l.7.7L12 18l6.8 3 .7-.7z" />
              </svg>
            </div>
          )}

          {locatedWaypoints.map((wp) => {
            const num = displayNumBySeq.get(wp.seq) ?? wp.seq + 1;
            const isSelected = wp.seq === selectedSeq;
            const isCurrent = wp.seq === currentSeq;
            const isActiveProblem = collisionOverlay?.activeProblemSeq === wp.seq;
            const isProblem =
              isActiveProblem || (collisionOverlay?.problemSeqs.includes(wp.seq) ?? false);
            const style = pinBadgeStyle(wp.command, isSelected, isCurrent, isProblem);
            return (
              <button
                key={wp.seq}
                type="button"
                data-touch-pin="1"
                ref={(el) => {
                  if (el) pinElsRef.current.set(wp.seq, el);
                  else pinElsRef.current.delete(wp.seq);
                }}
                onPointerDown={(e) => startPinPointerDown(e, wp, num)}
                style={{ touchAction: 'none' }}
                className="pointer-events-auto absolute top-0 left-0 w-12 h-12 flex items-center justify-center focus:outline-none"
                aria-label={s.dragWaypointLabel(num)}
              >
                {isActiveProblem && (
                  <span className="pointer-events-none absolute w-12 h-12 rounded-full bg-rose-500/45 animate-ping" />
                )}
                <span
                  className={`relative w-[34px] h-[34px] rounded-full flex items-center justify-center text-xs font-bold text-white border-2 transition-transform shadow-lg ${
                    isSelected || isActiveProblem ? 'scale-110 border-white' : 'border-white/90'
                  }`}
                  style={{
                    backgroundColor: style.bg,
                    boxShadow: `0 0 0 ${isSelected || isActiveProblem ? 5 : 2}px ${style.ring}, 0 4px 10px rgba(0,0,0,0.45)`,
                  }}
                >
                  {style.tag ? `${num}${style.tag}` : num}
                </span>
              </button>
            );
          })}

          {/* On-route 3D collision scanner probe & live progress badge */}
          {collisionOverlay?.probe && (
            <div
              ref={probeElRef}
              className="pointer-events-none absolute top-0 left-0 z-20"
            >
              {/* Centered glowing scanner dot directly on the route line */}
              <div className="relative -translate-x-1/2 -translate-y-1/2 flex items-center justify-center">
                <span
                  className={`absolute w-9 h-9 rounded-full animate-ping ${
                    collisionOverlay.probe.isHazard ? 'bg-rose-500/55' : 'bg-emerald-400/50'
                  }`}
                />
                <span
                  className={`relative w-4 h-4 rounded-full border-2 border-white shadow-lg ${
                    collisionOverlay.probe.isHazard
                      ? 'bg-rose-500 shadow-rose-500/70'
                      : 'bg-emerald-400 shadow-emerald-400/70'
                  }`}
                />
              </div>

              {/* Floating route-progress pill right above the scanner probe */}
              <div className="absolute left-0 -top-11 -translate-x-1/2 flex flex-col items-center">
                <div
                  className={`px-2.5 py-1 rounded-full border backdrop-blur-md shadow-xl text-[11px] font-bold whitespace-nowrap flex items-center gap-1.5 ${
                    collisionOverlay.probe.isHazard
                      ? 'bg-rose-950/95 border-rose-400 text-rose-100'
                      : 'bg-slate-950/90 border-emerald-400/70 text-emerald-100'
                  }`}
                >
                  <span>{collisionOverlay.probe.legLabel}</span>
                  <span className="tabular-nums opacity-90">
                    {/* i18n-exempt */}
                    {`${collisionOverlay.probe.progressPct}%`}
                  </span>
                  {collisionOverlay.probe.clearanceText && (
                    <>
                      <span className="opacity-40">·</span>
                      <span className={collisionOverlay.probe.isHazard ? 'text-rose-200' : 'text-emerald-300'}>
                        {collisionOverlay.probe.clearanceText}
                      </span>
                    </>
                  )}
                </div>
                <div
                  className={`w-0.5 h-3 ${
                    collisionOverlay.probe.isHazard ? 'bg-rose-400' : 'bg-emerald-400'
                  }`}
                />
              </div>
            </div>
          )}
        </div>

        {/* Anti-occlusion floating callout while dragging a waypoint (-56px above fingertip) */}
        {dragPreview && (
          <div
            className="pointer-events-none absolute z-30 -translate-x-1/2"
            style={{
              left: dragPreview.x,
              top: Math.max(58, dragPreview.y - 56),
            }}
          >
            <div className="px-3 py-1.5 rounded-full bg-slate-950/90 border border-sky-400/70 shadow-xl backdrop-blur-md text-xs font-medium text-white whitespace-nowrap flex items-center gap-2">
              <span className="font-bold text-sky-300">{s.dragWaypointLabel(dragPreview.num)}</span>
              <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                {dragPreview.lat.toFixed(5)}, {dragPreview.lon.toFixed(5)}
              </span>
            </div>
            <div className="mx-auto w-0.5 h-6 bg-sky-400/80" />
          </div>
        )}

        {/* Freehand finger-draw overlay canvas (enabled only in draw-path before preview) */}
        {showDrawCanvas && (
          <canvas
            ref={drawCanvasRef}
            style={{ touchAction: 'none' }}
            className="absolute inset-0 z-10 w-full h-full cursor-crosshair"
          />
        )}
      </div>
    );
  },
);
