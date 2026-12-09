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

  it('adapts to gradual thermal gyro bias drift during stationary periods and stops yaw creep', () => {
    const ahrs = new MadgwickAhrs({ beta: 0.04, calibrationDurationSec: 0.5, adaptiveBias: true });
    const dt = 0.005; // 200 Hz
    // Initial stationary calibration with 0.01 rad/s bias
    for (let i = 0; i < 120; i++) {
      ahrs.update(0, 0.01, 0, 0, 9.81, 0, dt);
    }
    expect(ahrs.isCalibrated()).toBe(true);
    expect(ahrs.getGyroBias()[1]).toBeCloseTo(0.01, 3);

    // Simulate thermal drift shifting yaw gyro bias from 0.01 -> 0.025 rad/s while resting
    for (let i = 0; i < 2000; i++) {
      ahrs.update(0, 0.025, 0, 0, 9.81, 0, dt);
    }
    // Bias should have adapted cleanly toward 0.025 rad/s
    expect(ahrs.getGyroBias()[1]).toBeCloseTo(0.025, 3);

    // After adaptation, holding still for another 10s should produce ~0 deg further yaw drift
    const yawBefore = ahrs.getRelativeEulerDeg().yawDeg;
    for (let i = 0; i < 2000; i++) {
      ahrs.update(0, 0.025, 0, 0, 9.81, 0, dt);
    }
    const yawAfter = ahrs.getRelativeEulerDeg().yawDeg;
    expect(Math.abs(yawAfter - yawBefore)).toBeLessThan(0.1);
  });

  it('initializes immediately from tilted gravity vector with zero startup creep', () => {
    const ahrs = new MadgwickAhrs({ beta: 0.04, calibrationDurationSec: 0.5, adaptiveBias: true });
    const dt = 0.001; // 1000 Hz (XREAL Air 2 Pro rate)
    // Stationary glasses tilted ~40 deg (matches live XREAL Air 2 Pro resting accel)
    const ax = -0.01;
    const ay = 7.71;
    const az = 6.50;
    const trueBias: [number, number, number] = [-0.002, 0.007, -0.005];

    for (let i = 0; i < 10000; i++) {
      ahrs.update(trueBias[0], trueBias[1], trueBias[2], ax, ay, az, dt);
    }
    const euler = ahrs.getRelativeEulerDeg();
    expect(Math.abs(euler.yawDeg)).toBeLessThan(0.1);
    expect(Math.abs(euler.pitchDeg)).toBeLessThan(0.1);
    expect(Math.abs(euler.rollDeg)).toBeLessThan(0.1);
  });

  it('recovers large uncalibrated gyro bias via smoothed ZUPT even with 1000 Hz jitter', () => {
    const ahrs = new MadgwickAhrs({ beta: 0.04, calibrationDurationSec: 0, adaptiveBias: true });
    const dt = 0.001;
    // True bias 0.08 rad/s (~4.6 deg/s) > old 0.045 threshold, with alternating MEMS noise
    for (let i = 0; i < 8000; i++) {
      const noise = (i % 2 === 0 ? 1 : -1) * 0.012;
      ahrs.update(noise, 0.08 + noise, -noise, 0, 9.81, 0, dt);
    }
    expect(ahrs.getGyroBias()[1]).toBeCloseTo(0.08, 2);

    const yawBefore = ahrs.getRelativeEulerDeg().yawDeg;
    for (let i = 0; i < 5000; i++) {
      const noise = (i % 2 === 0 ? 1 : -1) * 0.012;
      ahrs.update(noise, 0.08 + noise, -noise, 0, 9.81, 0, dt);
    }
    const yawAfter = ahrs.getRelativeEulerDeg().yawDeg;
    expect(Math.abs(yawAfter - yawBefore)).toBeLessThan(0.15);
  });

  it('produces pure yaw without cross-axis roll when turning horizontally on tilted glasses', () => {
    const ahrs = new MadgwickAhrs({ beta: 0.04, calibrationDurationSec: 0, adaptiveBias: false });
    const dt = 0.002;
    const tiltRad = 30 * (Math.PI / 180); // 30 deg nose-down resting angle
    const ay = 9.81 * Math.cos(tiltRad);
    const az = 9.81 * Math.sin(tiltRad);

    // First sample initializes from tilted gravity and recenters
    ahrs.update(0, 0, 0, 0, ay, az, dt);

    // Rotate around WORLD +Y at +45 deg/s for 1s:
    // In body frame tilted -30 deg around X, world +Y projects to [0, cos(tilt), sin(tilt)]
    const worldYawRate = Math.PI / 4;
    const bodyWy = worldYawRate * Math.cos(tiltRad);
    const bodyWz = worldYawRate * Math.sin(tiltRad);
    for (let i = 0; i < 500; i++) {
      ahrs.update(0, bodyWy, bodyWz, 0, ay, az, dt);
    }
    const euler = ahrs.getRelativeEulerDeg();
    expect(euler.yawDeg).toBeCloseTo(45, 0);
    expect(Math.abs(euler.pitchDeg)).toBeLessThan(1.0);
    expect(Math.abs(euler.rollDeg)).toBeLessThan(1.0);
  });
});
