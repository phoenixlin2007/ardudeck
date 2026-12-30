/**
 * XREAL Air / Air 2 / Air 2 Pro / Air 2 Ultra USB HID protocol helpers.
 *
 * Pure TypeScript (no native bindings, no external dependencies):
 *   - VID/PID catalog for XREAL glasses
 *   - IEEE 802.3 CRC-32 checksum for MCU 64-byte HID packets
 *   - MCU command builders (0x0008 Set Display Mode: 2D / Full-SBS 3840x1080 / Half-SBS)
 *   - IMU stream activation packet (0x19)
 *   - Dual-format IMU sensor packet parser (24-bit scaled integer + 32-bit float)
 */

export const XREAL_VID = 0x3318;

export const XREAL_PIDS = {
  AIR: 0x0424,
  AIR_2: 0x0428,
  AIR_2_PRO: 0x0432,
  AIR_2_ULTRA: 0x0426,
} as const;

export const XREAL_KNOWN_PIDS: ReadonlySet<number> = new Set<number>(Object.values(XREAL_PIDS));

export function isXrealDevice(vendorId: number, productId?: number): boolean {
  if (vendorId !== XREAL_VID) return false;
  if (productId === undefined) return true;
  return XREAL_KNOWN_PIDS.has(productId);
}

export function getXrealModelName(productId: number): string {
  switch (productId) {
    case XREAL_PIDS.AIR:
      return 'XREAL Air';
    case XREAL_PIDS.AIR_2:
      return 'XREAL Air 2';
    case XREAL_PIDS.AIR_2_PRO:
      return 'XREAL Air 2 Pro';
    case XREAL_PIDS.AIR_2_ULTRA:
      return 'XREAL Air 2 Ultra';
    default:
      return `XREAL (0x${productId.toString(16).padStart(4, '0')})`;
  }
}

export type XrealDisplayMode =
  | '2d-60'
  | '2d-120'
  | 'sbs-full-60'
  | 'sbs-full-72'
  | 'sbs-full-90'
  | 'sbs-half-60';

/** Display mode IDs accepted by XREAL MCU command 0x0008. */
export const XREAL_DISPLAY_MODE_ID: Record<XrealDisplayMode, number> = {
  '2d-60': 1,
  '2d-120': 11,
  'sbs-full-60': 3,
  'sbs-full-72': 4,
  'sbs-full-90': 9,
  'sbs-half-60': 8,
};

export const XREAL_MCU_CMD = {
  GET_DISPLAY_MODE: 0x0007,
  SET_DISPLAY_MODE: 0x0008,
  GET_FIRMWARE: 0x0026,
} as const;

export const XREAL_MCU_HEADER = 0xfd;
export const XREAL_HID_PACKET_SIZE = 64;

// Precomputed IEEE 802.3 CRC-32 lookup table (polynomial 0xedb88320)
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let bit = 0; bit < 8; bit++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(data: Uint8Array, start = 0, end = data.length): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

let nextRequestId = 1;

/**
 * Build a 64-byte XREAL MCU HID command packet (Little-Endian).
 *
 * Frame layout (matches XREAL Air / Air 2 / Air 2 Pro MCU protocol):
 *   [0]      0xfd header
 *   [1..4]   CRC32 over bytes [5 .. 5 + length)
 *   [5..6]   length = 17 + payload.length (uint16 LE)
 *   [7..10]  requestId (uint32 LE)
 *   [11..14] timestamp (uint32 LE, 0)
 *   [15..16] cmdId (uint16 LE)
 *   [17..21] reserved (5 zero bytes)
 *   [22..]   payload
 */
export function buildMcuCommand(
  cmdId: number,
  payload: Uint8Array = new Uint8Array(0),
  requestId?: number,
): Uint8Array {
  const maxPayload = XREAL_HID_PACKET_SIZE - 22;
  if (payload.length > maxPayload) {
    throw new Error(`XREAL MCU payload too large: ${payload.length} > ${maxPayload}`);
  }

  const pkt = new Uint8Array(XREAL_HID_PACKET_SIZE);
  const view = new DataView(pkt.buffer);
  const length = 17 + payload.length;
  const reqId = (requestId ?? nextRequestId++) >>> 0;

  pkt[0] = XREAL_MCU_HEADER;
  view.setUint16(5, length, true);
  view.setUint32(7, reqId, true);
  // [11..14] timestamp left as 0
  view.setUint16(15, cmdId & 0xffff, true);
  // [17..21] reserved left as 0
  pkt.set(payload, 22);

  const checksum = crc32(pkt, 5, 5 + length);
  view.setUint32(1, checksum, true);

  return pkt;
}

export function buildSetDisplayModeCommand(mode: XrealDisplayMode, requestId?: number): Uint8Array {
  const modeId = XREAL_DISPLAY_MODE_ID[mode];
  return buildMcuCommand(XREAL_MCU_CMD.SET_DISPLAY_MODE, new Uint8Array([modeId]), requestId);
}

export function buildGetDisplayModeCommand(requestId?: number): Uint8Array {
  return buildMcuCommand(XREAL_MCU_CMD.GET_DISPLAY_MODE, new Uint8Array(0), requestId);
}

export interface XrealMcuReply {
  cmdId: number;
  requestId: number;
  status: number;
  payload: Uint8Array;
}

/**
 * Strictly validate and parse an incoming 64-byte XREAL MCU reply packet.
 * Verifies header 0xfd, length bounds (17..59), AND exact IEEE CRC-32 match so
 * unrelated sibling HID streams (e.g. Air 2 Pro Aux counter packets whose first
 * byte periodically rolls over to 0xfd) can never be mistaken for the MCU.
 */
export function parseMcuReply(raw: DataView | Uint8Array): XrealMcuReply | null {
  const bytes =
    raw instanceof DataView
      ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
      : raw;
  if (bytes.byteLength < 22 || bytes[0] !== XREAL_MCU_HEADER) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint16(5, true);
  if (length < 17 || 5 + length > bytes.byteLength) return null;

  const expectedCrc = view.getUint32(1, true);
  const actualCrc = crc32(bytes, 5, 5 + length);
  if (expectedCrc !== actualCrc) return null;

  const requestId = view.getUint32(7, true);
  const cmdId = view.getUint16(15, true);
  const payloadLen = length - 17;
  const payload = bytes.slice(22, 22 + payloadLen);
  const status = payload.length > 0 ? payload[0]! : 0;

  return { cmdId, requestId, status, payload };
}

/**
 * Build the 64-byte IMU stream activation packet (command 0x19, enable = 1/0)
 * with dynamic CRC-32 checksum over bytes [5..9).
 * Compatible with XREAL Air / Air 2 / Air 2 Pro HID IMU interface.
 */
export function buildImuStartCommand(enable = true): Uint8Array {
  const pkt = new Uint8Array(XREAL_HID_PACKET_SIZE);
  const view = new DataView(pkt.buffer);
  pkt[0] = 0xaa;
  pkt[5] = 0x04;
  pkt[6] = 0x00;
  pkt[7] = 0x19;
  pkt[8] = enable ? 0x01 : 0x00;
  const checksum = crc32(pkt, 5, 9);
  view.setUint32(1, checksum, true);
  return pkt;
}

export interface XrealImuSample {
  /** Angular velocity in rad/s [x, y, z]. */
  gyroRadS: [number, number, number];
  /** Linear acceleration in m/s^2 [x, y, z]. */
  accelMS2: [number, number, number];
  /** Sensor hardware timestamp in nanoseconds. */
  timestampNs: bigint;
  /** Clamped delta time in seconds since previous sample. */
  dtSec: number;
  /** Which packet format was decoded. */
  format: 'int24' | 'float32';
}

const DEG_TO_RAD = Math.PI / 180;
const G_TO_MS2 = 9.80665;
const DEFAULT_DT_SEC = 0.001; // 1000 Hz nominal
const MIN_DT_SEC = 0.0005;
const MAX_DT_SEC = 0.05;

function readInt24LE(view: DataView, offset: number): number {
  const b0 = view.getUint8(offset);
  const b1 = view.getUint8(offset + 1);
  const b2 = view.getUint8(offset + 2);
  let val = b0 | (b1 << 8) | (b2 << 16);
  if (val & 0x800000) val |= ~0xffffff;
  return val;
}

function computeDtSec(timestampNs: bigint, prevTimestampNs: bigint | null | undefined): number {
  if (prevTimestampNs === null || prevTimestampNs === undefined || timestampNs <= prevTimestampNs) {
    return DEFAULT_DT_SEC;
  }
  const dt = Number(timestampNs - prevTimestampNs) * 1e-9;
  if (!Number.isFinite(dt) || dt < MIN_DT_SEC || dt > MAX_DT_SEC) {
    return DEFAULT_DT_SEC;
  }
  return dt;
}

/**
 * Parse an XREAL Air / Air 2 / Air 2 Pro IMU HID input report.
 *
 * Handles both:
 *   1. Standard 24-bit signed integer format (header 0x01 0x02 or 0x02 when reportId=1 stripped)
 *   2. 32-bit IEEE-754 float format (marker 0x11 or 0x17)
 */
export function parseImuPacket(
  raw: DataView | Uint8Array,
  prevTimestampNs?: bigint | null,
  reportId?: number,
): XrealImuSample | null {
  const view =
    raw instanceof DataView
      ? raw
      : new DataView(raw.buffer, raw.byteOffset, raw.byteLength);

  if (view.byteLength < 36) return null;

  const b0 = view.getUint8(0);
  const b1 = view.getUint8(1);

  // Format A: Float32 sensor report (marker 0x11 or 0x17)
  // Layout: [0]=marker (0x11/0x17), [4..11]=timestampNs (uint64 LE),
  //         [12..23]=gyro f32x3 (rad/s), [24..35]=accel f32x3 (m/s^2)
  if (b0 === 0x11 || b0 === 0x17) {
    const timestampNs = view.getBigUint64(4, true);
    const gx = view.getFloat32(12, true);
    const gy = view.getFloat32(16, true);
    const gz = view.getFloat32(20, true);
    const ax = view.getFloat32(24, true);
    const ay = view.getFloat32(28, true);
    const az = view.getFloat32(32, true);
    if (
      !Number.isFinite(gx) || !Number.isFinite(gy) || !Number.isFinite(gz) ||
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)
    ) {
      return null;
    }
    // Reject non-IMU sibling packets (e.g. Air 2 Pro Aux counter packets whose
    // byte[0] rolls over to 0x11/0x17) by checking physical MEMS sensor bounds.
    const gyroMag = Math.hypot(gx, gy, gz);
    const accMag = Math.hypot(ax, ay, az);
    if (gyroMag > 45 || accMag < 1.0 || accMag > 80.0) {
      return null;
    }
    return {
      gyroRadS: [gx, gy, gz],
      accelMS2: [ax, ay, az],
      timestampNs,
      dtSec: computeDtSec(timestampNs, prevTimestampNs),
      format: 'float32',
    };
  }

  // Format B: Standard XREAL Air / Air 2 / Air 2 Pro 24-bit integer IMU packet
  // With reportId included in payload: [0]=0x01, [1]=0x02, base offset = 0
  // With WebHID stripping reportId=1:  [0]=0x02, base offset = -1
  let base = -999;
  if (b0 === 0x01 && b1 === 0x02 && view.byteLength >= 44) {
    base = 0;
  } else if (b0 === 0x02 && (reportId === undefined || reportId === 0x01) && view.byteLength >= 43) {
    base = -1;
  }

  if (base === -999) return null;

  const timestampNs = view.getBigUint64(base + 4, true);
  const gyroMul = view.getUint16(base + 12, true);
  const gyroDiv = view.getUint32(base + 14, true);
  const rawGx = readInt24LE(view, base + 18);
  const rawGy = readInt24LE(view, base + 21);
  const rawGz = readInt24LE(view, base + 24);

  const accMul = view.getUint16(base + 27, true);
  const accDiv = view.getUint32(base + 29, true);
  const rawAx = readInt24LE(view, base + 33);
  const rawAy = readInt24LE(view, base + 36);
  const rawAz = readInt24LE(view, base + 39);

  if (gyroDiv === 0 || accDiv === 0) return null;

  const gyroScale = (gyroMul / gyroDiv) * DEG_TO_RAD;
  const accScale = (accMul / accDiv) * G_TO_MS2;

  return {
    gyroRadS: [rawGx * gyroScale, rawGy * gyroScale, rawGz * gyroScale],
    accelMS2: [rawAx * accScale, rawAy * accScale, rawAz * accScale],
    timestampNs,
    dtSec: computeDtSec(timestampNs, prevTimestampNs),
    format: 'int24',
  };
}

/**
 * Transform raw XREAL Air / Air 2 / Air 2 Pro IMU axes into the Three.js
 * right-handed camera frame (+X right, +Y up, -Z forward).
 *
 * Verified against both `badicsalex/ar-drivers-rs` (`nreal_air.rs`) and live
 * XREAL Air 2 Pro (PID 0x0432) hardware telemetry (gravity = +1g on raw +Z):
 *   Three.js +X (right / pitch up) = -raw_x
 *   Three.js +Y (up / yaw left)    = +raw_z
 *   Three.js +Z (back / roll CCW)  = +raw_y
 * Determinant = +1 (proper right-handed rotation; gyro & accel stay aligned).
 */
export function mapXrealImuToThreeFrame(
  gyroRadS: readonly [number, number, number],
  accelMS2: readonly [number, number, number],
): {
  gyroRadS: [number, number, number];
  accelMS2: [number, number, number];
} {
  return {
    gyroRadS: [-gyroRadS[0], gyroRadS[2], gyroRadS[1]],
    accelMS2: [-accelMS2[0], accelMS2[2], accelMS2[1]],
  };
}
