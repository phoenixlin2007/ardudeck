import { describe, expect, it } from 'vitest';
import {
  MadgwickAhrs,
  applyHeadAxisInversion,
  openTrackEulerToQuaternion,
  quaternionToEulerDeg,
} from './madgwick-ahrs';

describe('MadgwickAhrs', () => {
  it('converges stationary gyroscope zero-rate bias within calibration window', () => {
    const ahrs = new MadgwickAhrs({ beta: 0.04, calibrationDurationSec: 0.5 });
    expect(ahrs.isCalibrated()).toBe(false);

    const dt = 0.005; // 200 Hz
    for (let i = 0; i < 120; i++) {
      ahrs.update(0.02, -0.015, 0.01, 0, 9.81, 0, dt);
    }

    expect(ahrs.isCalibrated()).toBe(true);
    const [bx, by, bz] = ahrs.getGyroBias();
    expect(bx).toBeCloseTo(0.02, 4);
    expect(by).toBeCloseTo(-0.015, 4);
    expect(bz).toBeCloseTo(0.01, 4);
  });

  it('integrates a 90-degree yaw rotation accurately and recenters to identity', () => {
    const ahrs = new MadgwickAhrs({ beta: 0.02, calibrationDurationSec: 0 });
    const dt = 0.002; // 500 Hz
    const yawRate = Math.PI / 2; // 90 deg/s for 1 second -> +90 deg yaw

    for (let i = 0; i < 500; i++) {
      ahrs.update(0, yawRate, 0, 0, 9.81, 0, dt);
    }

    const euler = ahrs.getRelativeEulerDeg();
    expect(euler.yawDeg).toBeCloseTo(90, 0);
    expect(Math.abs(euler.pitchDeg)).toBeLessThan(2);
    expect(Math.abs(euler.rollDeg)).toBeLessThan(2);

    // Recenter should reset relative orientation to identity (0, 0, 0)
    ahrs.recenter();
    const afterRecenter = ahrs.getRelativeEulerDeg();
    expect(afterRecenter.yawDeg).toBeCloseTo(0, 3);
    expect(afterRecenter.pitchDeg).toBeCloseTo(0, 3);
    expect(afterRecenter.rollDeg).toBeCloseTo(0, 3);
  });

  it('converts OpenTrack Euler angles into matching Three.js head quaternion', () => {
    const q = openTrackEulerToQuaternion(30, 15, 0);
    const euler = quaternionToEulerDeg(q);
    // OpenTrack +30 deg right yaw -> -30 deg around Three.js +Y up axis
    expect(euler.yawDeg).toBeCloseTo(-30, 1);
    expect(euler.pitchDeg).toBeCloseTo(15, 1);
    expect(euler.rollDeg).toBeCloseTo(0, 1);
  });

  it('inverts pitch and/or yaw cleanly without disturbing other axes', () => {
    const q = openTrackEulerToQuaternion(-20, 25, 0); // yaw=+20, pitch=+25
    const invPitch = quaternionToEulerDeg(applyHeadAxisInversion(q, true, false));
    expect(invPitch.yawDeg).toBeCloseTo(20, 1);
    expect(invPitch.pitchDeg).toBeCloseTo(-25, 1);

    const invYaw = quaternionToEulerDeg(applyHeadAxisInversion(q, false, true));
    expect(invYaw.yawDeg).toBeCloseTo(-20, 1);
    expect(invYaw.pitchDeg).toBeCloseTo(25, 1);
  });
});
