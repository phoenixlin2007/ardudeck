import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  computeFpvHeadTrackedQuaternion,
  computeStereoAspect,
  computeStereoPixelRatio,
} from './sim-stereo';

describe('sim-stereo', () => {
  it('computes 16:9 per-eye aspect for Full-SBS 3840x1080 and Half-SBS 1920x1080', () => {
    expect(computeStereoAspect(3840, 1080, 'sbs-full')).toBeCloseTo(16 / 9, 5);
    expect(computeStereoAspect(1920, 1080, 'sbs-half')).toBeCloseTo(16 / 9, 5);
    expect(computeStereoAspect(1920, 1080, 'off')).toBeCloseTo(16 / 9, 5);
  });

  it('caps Full-SBS pixelRatio to native 3840px width across Windows DPI and macOS HiDPI', () => {
    expect(computeStereoPixelRatio(1.5, 'sbs-full', false)).toBe(1);
    expect(computeStereoPixelRatio(2.0, 'sbs-full', true, 3840)).toBe(1);
    // Windows 150% DPI scaling on 3840x1080 -> 2560 CSS px * 1.5 = 3840 px
    expect(computeStereoPixelRatio(1.5, 'sbs-full', false, 2560)).toBeCloseTo(1.5, 5);
    // macOS 2x HiDPI scaling on 3840x1080 -> 1920 CSS px * 2.0 = 3840 px
    expect(computeStereoPixelRatio(2.0, 'sbs-full', false, 1920)).toBeCloseTo(2.0, 5);
    expect(computeStereoPixelRatio(2.0, 'sbs-half', false)).toBe(1.5);
    expect(computeStereoPixelRatio(2.0, 'off', false)).toBe(2);
  });

  it('filters vehicle roll/pitch in horizon-lock mode while preserving yaw + head look', () => {
    // Vehicle rolled 45 deg, pitched 20 deg, yawed 90 deg
    const vehicleEuler = new THREE.Euler(
      THREE.MathUtils.degToRad(20),
      THREE.MathUtils.degToRad(90),
      THREE.MathUtils.degToRad(45),
      'YXZ',
    );
    const vehicleQuat = new THREE.Quaternion().setFromEuler(vehicleEuler);
    const identityHead = { x: 0, y: 0, z: 0, w: 1 };

    const outHorizon = new THREE.Quaternion();
    computeFpvHeadTrackedQuaternion(
      vehicleQuat,
      vehicleEuler.y,
      identityHead,
      'horizon-lock',
      outHorizon,
    );
    const resHorizon = new THREE.Euler().setFromQuaternion(outHorizon, 'YXZ');
    expect(THREE.MathUtils.radToDeg(resHorizon.y)).toBeCloseTo(90, 2);
    expect(THREE.MathUtils.radToDeg(resHorizon.x)).toBeCloseTo(0, 2);
    expect(THREE.MathUtils.radToDeg(resHorizon.z)).toBeCloseTo(0, 2);

    // Full-bank mode preserves the vehicle's roll and pitch
    const outFullBank = new THREE.Quaternion();
    computeFpvHeadTrackedQuaternion(
      vehicleQuat,
      vehicleEuler.y,
      identityHead,
      'full-bank',
      outFullBank,
    );
    const resFullBank = new THREE.Euler().setFromQuaternion(outFullBank, 'YXZ');
    expect(THREE.MathUtils.radToDeg(resFullBank.y)).toBeCloseTo(90, 2);
    expect(THREE.MathUtils.radToDeg(resFullBank.x)).toBeCloseTo(20, 2);
    expect(THREE.MathUtils.radToDeg(resFullBank.z)).toBeCloseTo(45, 2);

    // Fixed mode ignores head rotation and looks straight forward with the vehicle
    const turnedHead = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(THREE.MathUtils.degToRad(35), THREE.MathUtils.degToRad(-60), 0, 'YXZ'),
    );
    const outFixed = new THREE.Quaternion();
    computeFpvHeadTrackedQuaternion(
      vehicleQuat,
      vehicleEuler.y,
      turnedHead,
      'fixed',
      outFixed,
    );
    const resFixed = new THREE.Euler().setFromQuaternion(outFixed, 'YXZ');
    expect(THREE.MathUtils.radToDeg(resFixed.y)).toBeCloseTo(90, 2);
    expect(THREE.MathUtils.radToDeg(resFixed.x)).toBeCloseTo(20, 2);
    expect(THREE.MathUtils.radToDeg(resFixed.z)).toBeCloseTo(45, 2);
  });
});
