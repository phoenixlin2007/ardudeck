/**
 * Shared types for XREAL Air 2 Pro AR glasses integration, OpenTrack UDP
 * head-tracking fallback, and external AR display management.
 */

export type SimStereoMode = 'off' | 'sbs-full' | 'sbs-half';

export type SimHeadTrackMode = 'fixed' | 'horizon-lock' | 'full-bank';

export interface ArDisplayInfo {
  id: number;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  isPrimary: boolean;
  /** True when display resolution looks like Full-SBS AR glasses (e.g. 3840x1080). */
  isLikelyArSbs: boolean;
  /** True when display EDID label matches known AR glasses brands (XREAL, Nreal, Rokid, VITURE, RayNeo). */
  isLikelyArBrand?: boolean;
}

export interface OpenArDisplayRequest {
  /** Target Electron display ID; omitted to auto-pick SBS or first external display. */
  displayId?: number;
  /** Initial stereo mode for the fullscreen AR window (defaults to 'sbs-full'). */
  stereoMode?: SimStereoMode;
  /** Initial camera mode for the fullscreen AR window (defaults to 'fpv'). */
  cameraMode?: 'fpv' | 'chase' | 'orbit';
  /** Active head-tracking source to seamlessly carry into the AR fullscreen window. */
  headSource?: 'off' | 'webhid' | 'opentrack';
  /** Window title (localized by caller). */
  title?: string;
}

export interface OpenArDisplayResult {
  windowId: string;
  display: ArDisplayInfo;
  error?: string;
}

/** Head pose pushed from main process (OpenTrack UDP 4242) to all windows. */
export interface XrealOpenTrackPose {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  x: number;
  y: number;
  z: number;
  timestampMs: number;
}

export interface XrealOpenTrackStatus {
  running: boolean;
  port: number;
  error?: string;
}
