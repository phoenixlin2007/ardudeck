/**
 * Lightweight 6-axis Madgwick AHRS quaternion sensor fusion for 3DoF AR glasses.
 *
 * Features:
 *   - Pure TypeScript, zero allocations in hot update() path
 *   - Automatic stationary gyroscope bias calibration (~0.5 s after start)
 *   - Recenter reference quaternion so the user can zero their view at any angle
 *   - Helper to convert OpenTrack Euler angles (deg) to the same quaternion frame
 */

export interface HeadQuaternion {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface HeadEulerDeg {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

export interface MadgwickOptions {
  /** Gradient descent gain (higher = faster accel correction, lower = smoother). Default 0.04. */
  beta?: number;
  /** Seconds of stationary gyro samples to estimate zero-rate bias. Default 0.5 (0 disables). */
  calibrationDurationSec?: number;
  /** Maximum total elapsed seconds before finalizing calibration even if moving. Default 2.0. */
  maxCalibrationWindowSec?: number;
  /** Maximum |gyro| (rad/s) considered stationary during bias calibration. Default 0.35. */
  stationaryThresholdRadS?: number;
  /** Enable continuous stationary thermal-drift bias adaptation & micro-deadband. Default true. */
  adaptiveBias?: boolean;
  /** Stationary gyro micro-noise deadband (rad/s) when resting. Default 0.006 (~0.34 deg/s). */
  deadbandRadS?: number;
}

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

export class MadgwickAhrs {
  // Current orientation quaternion (w, x, y, z)
  private q0 = 1;
  private q1 = 0;
  private q2 = 0;
  private q3 = 0;

  // Recenter reference split into world-yaw left factor and local-tilt right factor:
  //   qRel = qLeftRef * qCurr * qRightRef
  // Keeping world-yaw on the left ensures turning the head horizontally around
  // gravity (+Y) produces pure yaw with zero cross-axis roll even when the glasses
  // sit at a non-zero nosepad/temple pitch angle.
  private leftRefW = 1;
  private leftRefY = 0;
  private rightRefW = 1;
  private rightRefX = 0;
  private rightRefY = 0;
  private rightRefZ = 0;

  private initializedFromAccel = false;

  private beta: number;
  private calibrationDurationSec: number;
  private maxCalibrationWindowSec: number;
  private stationaryThresholdRadS: number;
  private adaptiveBias: boolean;
  private deadbandRadS: number;

  // Auto stationary gyro bias estimation
  private calibElapsedSec = 0;
  private calibTotalElapsedSec = 0;
  private calibSamples = 0;
  private biasSumX = 0;
  private biasSumY = 0;
  private biasSumZ = 0;
  private biasX = 0;
  private biasY = 0;
  private biasZ = 0;
  private calibrated = false;

  // Continuous stationary thermal-drift tracking (noise-resilient smoothed ZUPT)
  private stillElapsedSec = 0;
  private emaGx = 0;
  private emaGy = 0;
  private emaGz = 0;
  private emaJitter = 0;
  private hasEmaGyro = false;

  constructor(options: MadgwickOptions = {}) {
    this.beta = options.beta ?? 0.04;
    this.calibrationDurationSec = options.calibrationDurationSec ?? 0.5;
    this.maxCalibrationWindowSec = options.maxCalibrationWindowSec ?? 2.0;
    this.stationaryThresholdRadS = options.stationaryThresholdRadS ?? 0.35;
    this.adaptiveBias = options.adaptiveBias ?? true;
    this.deadbandRadS = options.deadbandRadS ?? 0.008;
    if (this.calibrationDurationSec <= 0) {
      this.calibrated = true;
    }
  }

  public isCalibrated(): boolean {
    return this.calibrated;
  }

  public getGyroBias(): [number, number, number] {
    return [this.biasX, this.biasY, this.biasZ];
  }

  public reset(): void {
    this.q0 = 1;
    this.q1 = 0;
    this.q2 = 0;
    this.q3 = 0;
    this.leftRefW = 1;
    this.leftRefY = 0;
    this.rightRefW = 1;
    this.rightRefX = 0;
    this.rightRefY = 0;
    this.rightRefZ = 0;
    this.initializedFromAccel = false;
    this.calibElapsedSec = 0;
    this.calibTotalElapsedSec = 0;
    this.calibSamples = 0;
    this.biasSumX = 0;
    this.biasSumY = 0;
    this.biasSumZ = 0;
    this.biasX = 0;
    this.biasY = 0;
    this.biasZ = 0;
    this.calibrated = this.calibrationDurationSec <= 0;
    this.stillElapsedSec = 0;
    this.emaGx = 0;
    this.emaGy = 0;
    this.emaGz = 0;
    this.emaJitter = 0;
    this.hasEmaGyro = false;
  }

  /**
   * Capture current orientation as the forward reference so subsequent
   * getRelativeQuaternion() calls report identity when facing this direction.
   *
   * Also snaps gyro bias to the smoothed resting rate if the user is holding
   * their head steady while recentering, immediately stopping any residual drift.
   */
  public recenter(): void {
    // If head is currently steady while recentering, lock current zero-rate bias immediately
    if (
      this.adaptiveBias &&
      this.hasEmaGyro &&
      this.emaJitter < 0.035 &&
      Math.hypot(this.emaGx, this.emaGy, this.emaGz) < 0.12
    ) {
      this.biasX = this.emaGx;
      this.biasY = this.emaGy;
      this.biasZ = this.emaGz;
    }

    // Decompose current quaternion into world yaw (left) and local pitch/roll (right):
    //   qLeftRef  = qY(-yawRef)
    //   qRightRef = conj(qY(-yawRef) * qCurr)
    const yaw = Math.atan2(
      2 * (this.q0 * this.q2 + this.q1 * this.q3),
      1 - 2 * (this.q1 * this.q1 + this.q2 * this.q2),
    );
    const halfNegYaw = -yaw * 0.5;
    const lw = Math.cos(halfNegYaw);
    const ly = Math.sin(halfNegYaw);
    this.leftRefW = lw;
    this.leftRefY = ly;

    // qMid = qLeftRef * qCurr (where lx = lz = 0)
    const mw = lw * this.q0 - ly * this.q2;
    const mx = lw * this.q1 + ly * this.q3;
    const my = lw * this.q2 + ly * this.q0;
    const mz = lw * this.q3 - ly * this.q1;

    // qRightRef = conj(qMid)
    this.rightRefW = mw;
    this.rightRefX = -mx;
    this.rightRefY = -my;
    this.rightRefZ = -mz;
  }

  /**
   * Update filter with one IMU sample.
   * @param gx, gy, gz Angular velocity in rad/s (Three.js frame: +X right, +Y up, -Z forward)
   * @param ax, ay, az Linear acceleration in m/s^2 (gravity along +Y when level)
   * @param dtSec Time delta in seconds
   */
  public update(
    gx: number,
    gy: number,
    gz: number,
    ax: number,
    ay: number,
    az: number,
    dtSec: number,
  ): void {
    if (!(dtSec > 0) || !Number.isFinite(dtSec)) return;

    const accNorm = Math.hypot(ax, ay, az);

    // 1. Align quaternion directly to measured gravity on the very first valid sample.
    //    Without this, starting at [1,0,0,0] while the glasses rest at a 20-40 deg
    //    angle causes Madgwick (beta=0.04) to creep at ~4.5 deg/s for 10+ seconds!
    if (!this.initializedFromAccel && accNorm > 1.0) {
      const invAcc = 1 / accNorm;
      const nax = ax * invAcc;
      const nay = ay * invAcc;
      const naz = az * invAcc;
      if (nay > -0.9999) {
        const s = Math.sqrt((1 + nay) * 2);
        this.q0 = s * 0.5;
        this.q1 = -naz / s;
        this.q2 = 0;
        this.q3 = nax / s;
      } else {
        this.q0 = 0;
        this.q1 = 1;
        this.q2 = 0;
        this.q3 = 0;
      }
      this.initializedFromAccel = true;
      this.recenter();
    }

    // 2. Track low-pass smoothed raw gyro & smoothed jitter (resilient to 1000 Hz spikes
    //    and tiny human-head micro-tremors; independent of current bias accuracy).
    if (!this.hasEmaGyro) {
      this.emaGx = gx;
      this.emaGy = gy;
      this.emaGz = gz;
      this.emaJitter = 0;
      this.hasEmaGyro = true;
    } else {
      const aG = 1 - Math.exp(-dtSec / 0.08);
      this.emaGx += (gx - this.emaGx) * aG;
      this.emaGy += (gy - this.emaGy) * aG;
      this.emaGz += (gz - this.emaGz) * aG;
      const dev = Math.hypot(gx - this.emaGx, gy - this.emaGy, gz - this.emaGz);
      const aJ = 1 - Math.exp(-dtSec / 0.1);
      this.emaJitter += (dev - this.emaJitter) * aJ;
    }

    // 3. Stationary gyro bias calibration during startup (capped by maxCalibrationWindowSec
    //    so wearing/moving the glasses on your head never leaves calibration stuck).
    if (!this.calibrated) {
      this.calibTotalElapsedSec += dtSec;
      const gMag = Math.hypot(gx, gy, gz);
      if (gMag <= this.stationaryThresholdRadS) {
        this.biasSumX += gx;
        this.biasSumY += gy;
        this.biasSumZ += gz;
        this.calibSamples++;
        this.calibElapsedSec += dtSec;
      }
      if (
        (this.calibElapsedSec >= this.calibrationDurationSec && this.calibSamples > 0) ||
        this.calibTotalElapsedSec >= this.maxCalibrationWindowSec
      ) {
        if (this.calibSamples > 0) {
          this.biasX = this.biasSumX / this.calibSamples;
          this.biasY = this.biasSumY / this.calibSamples;
          this.biasZ = this.biasSumZ / this.calibSamples;
        }
        this.calibrated = true;
        // Re-zero reference once calibration completes so startup motion leaves zero offset
        this.recenter();
      }
    }

    let wx = gx - this.biasX;
    let wy = gy - this.biasY;
    let wz = gz - this.biasZ;

    // 4. Continuous stationary thermal-drift adaptation (ZUPT) + micro-noise deadband.
    //    Uses smoothed jitter & smoothed raw rate so it still recovers cleanly even if
    //    initial bias was off or 1000 Hz MEMS samples have single-frame noise spikes.
    if (this.calibrated && this.adaptiveBias) {
      const emaMag = Math.hypot(this.emaGx, this.emaGy, this.emaGz);
      if (this.emaJitter < 0.035 && emaMag < 0.15) {
        this.stillElapsedSec += dtSec;
        if (this.stillElapsedSec >= 0.35) {
          const alpha = 1 - Math.exp(-dtSec / 1.2);
          this.biasX += (this.emaGx - this.biasX) * alpha;
          this.biasY += (this.emaGy - this.biasY) * alpha;
          this.biasZ += (this.emaGz - this.biasZ) * alpha;
          wx = gx - this.biasX;
          wy = gy - this.biasY;
          wz = gz - this.biasZ;
        }
        if (this.stillElapsedSec >= 0.15 && Math.hypot(wx, wy, wz) < this.deadbandRadS) {
          wx = 0;
          wy = 0;
          wz = 0;
        }
      } else {
        this.stillElapsedSec = 0;
      }
    }

    let q0 = this.q0;
    let q1 = this.q1;
    let q2 = this.q2;
    let q3 = this.q3;

    // Rate of change of quaternion from gyroscope
    let qDot1 = 0.5 * (-q1 * wx - q2 * wy - q3 * wz);
    let qDot2 = 0.5 * (q0 * wx + q2 * wz - q3 * wy);
    let qDot3 = 0.5 * (q0 * wy - q1 * wz + q3 * wx);
    let qDot4 = 0.5 * (q0 * wz + q1 * wy - q2 * wx);

    // Compute feedback only if accelerometer measurement valid (avoids NaN)
    if (accNorm > 1e-3 && this.beta > 0) {
      const invAcc = 1 / accNorm;
      const nax = ax * invAcc;
      const nay = ay * invAcc;
      const naz = az * invAcc;

      // Objective function aligning world +Y gravity vector [0, 1, 0] with measured accel
      // R^T * [0, 1, 0] = [2(q1*q2 + q0*q3), 1 - 2(q1^2 + q3^2), 2(q2*q3 - q0*q1)]
      const f1 = 2 * (q1 * q2 + q0 * q3) - nax;
      const f2 = 1 - 2 * (q1 * q1 + q3 * q3) - nay;
      const f3 = 2 * (q2 * q3 - q0 * q1) - naz;

      // Gradient step J^T * f
      let s0 = 2 * q3 * f1 - 2 * q1 * f3;
      let s1 = 2 * q2 * f1 - 4 * q1 * f2 - 2 * q0 * f3;
      let s2 = 2 * q1 * f1 + 2 * q3 * f3;
      let s3 = 2 * q0 * f1 - 4 * q3 * f2 + 2 * q2 * f3;

      const sNorm = Math.hypot(s0, s1, s2, s3);
      if (sNorm > 1e-6) {
        const invS = 1 / sNorm;
        s0 *= invS;
        s1 *= invS;
        s2 *= invS;
        s3 *= invS;

        qDot1 -= this.beta * s0;
        qDot2 -= this.beta * s1;
        qDot3 -= this.beta * s2;
        qDot4 -= this.beta * s3;
      }
    }

    // Integrate rate of change of quaternion
    q0 += qDot1 * dtSec;
    q1 += qDot2 * dtSec;
    q2 += qDot3 * dtSec;
    q3 += qDot4 * dtSec;

    // Normalize quaternion
    const qNorm = Math.hypot(q0, q1, q2, q3);
    if (qNorm > 1e-9) {
      const invQ = 1 / qNorm;
      this.q0 = q0 * invQ;
      this.q1 = q1 * invQ;
      this.q2 = q2 * invQ;
      this.q3 = q3 * invQ;
    }
  }

  /** Absolute orientation quaternion. */
  public getQuaternion(): HeadQuaternion {
    return { x: this.q1, y: this.q2, z: this.q3, w: this.q0 };
  }

  /** Relative orientation quaternion since last recenter(): qRel = qLeftRef * qCurr * qRightRef. */
  public getRelativeQuaternion(out?: HeadQuaternion): HeadQuaternion {
    // t = qLeftRef * qCurr (where leftRefX = leftRefZ = 0)
    const lw = this.leftRefW;
    const ly = this.leftRefY;
    const tw = lw * this.q0 - ly * this.q2;
    const tx = lw * this.q1 + ly * this.q3;
    const ty = lw * this.q2 + ly * this.q0;
    const tz = lw * this.q3 - ly * this.q1;

    // qRel = t * qRightRef
    const rw = this.rightRefW;
    const rx = this.rightRefX;
    const ry = this.rightRefY;
    const rz = this.rightRefZ;

    const w = tw * rw - tx * rx - ty * ry - tz * rz;
    const x = tw * rx + tx * rw + ty * rz - tz * ry;
    const y = tw * ry - tx * rz + ty * rw + tz * rx;
    const z = tw * rz + tx * ry - ty * rx + tz * rw;

    if (out) {
      out.x = x;
      out.y = y;
      out.z = z;
      out.w = w;
      return out;
    }
    return { x, y, z, w };
  }

  /** Relative Euler angles in degrees (YXZ intrinsic order: yaw, pitch, roll). */
  public getRelativeEulerDeg(): HeadEulerDeg {
    return quaternionToEulerDeg(this.getRelativeQuaternion());
  }
}

/**
 * Convert a Three.js quaternion into intuitive head-tracking Euler angles (deg):
 *   yawDeg   (+left / -right around +Y)
 *   pitchDeg (+up / -down around +X)
 *   rollDeg  (+CCW / -CW around -Z)
 */
export function quaternionToEulerDeg(q: HeadQuaternion): HeadEulerDeg {
  const { x, y, z, w } = q;
  // YXZ Euler extraction
  const sinPitch = Math.max(-1, Math.min(1, 2 * (w * x - y * z)));
  const pitch = Math.asin(sinPitch);
  const yaw = Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y));
  const roll = Math.atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z));
  return {
    yawDeg: yaw * RAD_TO_DEG,
    pitchDeg: pitch * RAD_TO_DEG,
    rollDeg: roll * RAD_TO_DEG,
  };
}

/**
 * Convert OpenTrack Euler angles (degrees) into a Three.js head quaternion.
 * OpenTrack convention: yaw (+right -> negated for Three.js +Y left), pitch (+up), roll (+right tilt).
 */
export function openTrackEulerToQuaternion(
  yawDeg: number,
  pitchDeg: number,
  rollDeg: number,
  out?: HeadQuaternion,
): HeadQuaternion {
  // YXZ intrinsic composition: q = qY(yaw) * qX(pitch) * qZ(roll)
  const hy = (-yawDeg * DEG_TO_RAD) * 0.5;
  const hx = (pitchDeg * DEG_TO_RAD) * 0.5;
  const hz = (-rollDeg * DEG_TO_RAD) * 0.5;

  const cy = Math.cos(hy);
  const sy = Math.sin(hy);
  const cx = Math.cos(hx);
  const sx = Math.sin(hx);
  const cz = Math.cos(hz);
  const sz = Math.sin(hz);

  const w = cy * cx * cz + sy * sx * sz;
  const x = cy * sx * cz + sy * cx * sz;
  const y = sy * cx * cz - cy * sx * sz;
  const z = cy * cx * sz - sy * sx * cz;

  if (out) {
    out.x = x;
    out.y = y;
    out.z = z;
    out.w = w;
    return out;
  }
  return { x, y, z, w };
}

/**
 * Optionally invert pitch and/or yaw on a relative Three.js head quaternion
 * without cross-coupling axes (uses YXZ intrinsic Euler decomposition).
 * Zero-cost pass-through when both flags are false.
 */
export function applyHeadAxisInversion(
  q: HeadQuaternion,
  invertPitch: boolean,
  invertYaw: boolean,
  out?: HeadQuaternion,
): HeadQuaternion {
  if (!invertPitch && !invertYaw) {
    if (out) {
      out.x = q.x;
      out.y = q.y;
      out.z = q.z;
      out.w = q.w;
      return out;
    }
    return { x: q.x, y: q.y, z: q.z, w: q.w };
  }
  const e = quaternionToEulerDeg(q);
  const yaw = (invertYaw ? -e.yawDeg : e.yawDeg) * DEG_TO_RAD * 0.5;
  const pitch = (invertPitch ? -e.pitchDeg : e.pitchDeg) * DEG_TO_RAD * 0.5;
  const roll = e.rollDeg * DEG_TO_RAD * 0.5;

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const cz = Math.cos(roll);
  const sz = Math.sin(roll);

  const w = cy * cx * cz + sy * sx * sz;
  const x = cy * sx * cz + sy * cx * sz;
  const y = sy * cx * cz - cy * sx * sz;
  const z = cy * cx * sz - sy * sx * cz;

  if (out) {
    out.x = x;
    out.y = y;
    out.z = z;
    out.w = w;
    return out;
  }
  return { x, y, z, w };
}
