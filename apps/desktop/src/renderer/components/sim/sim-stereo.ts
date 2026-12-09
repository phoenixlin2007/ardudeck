/**
 * Pure Three.js math helpers for Stereoscopic 3D (Full-SBS 3840x1080 & Half-SBS)
 * and 3DoF AR head-tracked FPV camera orientation.
 *
 * Kept pure (no WebGL context required) so unit tests can verify aspect ratios,
 * pixel-ratio capping, and horizon-lock vs full-bank quaternion composition.
 */

import * as THREE from 'three';
import type { SimHeadTrackMode, SimStereoMode } from '../../../shared/xreal-types';

const UP_AXIS = new THREE.Vector3(0, 1, 0);
const tmpHeadQuat = new THREE.Quaternion();
const tmpBaseQuat = new THREE.Quaternion();

/**
 * Compute perspective camera aspect ratio for the active stereo mode.
 *
 * - `sbs-full` (e.g. 3840x1080): each eye occupies half the canvas width (1920x1080),
 *   so camera.aspect is `(width / 2) / height` (16:9).
 * - `sbs-half` (e.g. 1920x1080): each eye is horizontally squashed into 960x1080 and
 *   stretched back to 16:9 by the AR glasses, so camera.aspect stays `width / height`.
 */
export function computeStereoAspect(
  width: number,
  height: number,
  stereoMode: SimStereoMode,
): number {
  const safeH = Math.max(1, height);
  const safeW = Math.max(1, width);
  if (stereoMode === 'sbs-full') {
    return (safeW * 0.5) / safeH;
  }
  return safeW / safeH;
}

/**
 * Compute optimal renderer pixel ratio for the active stereo mode.
 *
 * Full-SBS targets native 3840px width without oversampling:
 *   - 100% scale (3840 CSS px, dpr=1) -> 1.0  (3840 px)
 *   - Windows 150% DPI (2560 CSS px, dpr=1.5) -> 1.5 (3840 px)
 *   - macOS 2x HiDPI (1920 CSS px, dpr=2.0) -> 2.0 (3840 px)
 *   - Never exceeds 3840px framebuffer width even if dpr is high at 3840 CSS px.
 */
export function computeStereoPixelRatio(
  devicePixelRatio: number,
  stereoMode: SimStereoMode,
  google3dEnabled: boolean,
  cssWidth?: number,
): number {
  const dpr = Math.max(1, devicePixelRatio || 1);
  if (stereoMode === 'sbs-full') {
    if (cssWidth && cssWidth > 0) {
      return Math.max(1, Math.min(dpr, 3840 / cssWidth));
    }
    return 1;
  }
  if (stereoMode === 'sbs-half') return Math.min(dpr, google3dEnabled ? 1.25 : 1.5);
  return Math.min(dpr, google3dEnabled ? 1.25 : 2);
}

/**
 * Compose the FPV camera target quaternion from vehicle attitude + AR head pose.
 *
 * - `fixed`: ignores head tracking completely — rigid forward nose-cam like
 *   standard fixed-lens FPV (still supports 3D SBS stereo rendering).
 * - `horizon-lock` (default, anti-nausea): follows vehicle heading (yaw) only,
 *   filtering out aircraft roll/pitch so the AR glasses control all head tilt.
 * - `full-bank` (cockpit realism): follows full vehicle roll/pitch/yaw, then
 *   applies relative head rotation on top.
 */
export function computeFpvHeadTrackedQuaternion(
  vehicleQuat: THREE.Quaternion,
  vehicleYawRad: number,
  headQuat: { x: number; y: number; z: number; w: number },
  mode: SimHeadTrackMode,
  out: THREE.Quaternion,
): THREE.Quaternion {
  if (mode === 'fixed') {
    return out.copy(vehicleQuat);
  }
  tmpHeadQuat.set(headQuat.x, headQuat.y, headQuat.z, headQuat.w).normalize();
  if (mode === 'horizon-lock') {
    tmpBaseQuat.setFromAxisAngle(UP_AXIS, vehicleYawRad);
    return out.copy(tmpBaseQuat).multiply(tmpHeadQuat);
  }
  return out.copy(vehicleQuat).multiply(tmpHeadQuat);
}
