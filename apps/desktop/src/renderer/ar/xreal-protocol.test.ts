import { describe, expect, it } from 'vitest';
import {
  XREAL_DISPLAY_MODE_ID,
  XREAL_HID_PACKET_SIZE,
  XREAL_MCU_CMD,
  XREAL_MCU_HEADER,
  XREAL_PIDS,
  XREAL_VID,
  buildImuStartCommand,
  buildSetDisplayModeCommand,
  crc32,
  getXrealModelName,
  isXrealDevice,
  mapXrealImuToThreeFrame,
  parseImuPacket,
  parseMcuReply,
} from './xreal-protocol';

function writeInt24LE(view: DataView, offset: number, value: number): void {
  const v = value & 0xffffff;
  view.setUint8(offset, v & 0xff);
  view.setUint8(offset + 1, (v >> 8) & 0xff);
  view.setUint8(offset + 2, (v >> 16) & 0xff);
}

describe('xreal-protocol', () => {
  it('recognizes XREAL Air / Air 2 / Air 2 Pro / Air 2 Ultra VID/PIDs', () => {
    expect(isXrealDevice(XREAL_VID, XREAL_PIDS.AIR)).toBe(true);
    expect(isXrealDevice(XREAL_VID, XREAL_PIDS.AIR_2)).toBe(true);
    expect(isXrealDevice(XREAL_VID, XREAL_PIDS.AIR_2_PRO)).toBe(true);
    expect(isXrealDevice(XREAL_VID, XREAL_PIDS.AIR_2_ULTRA)).toBe(true);
    expect(isXrealDevice(0x1234, XREAL_PIDS.AIR_2_PRO)).toBe(false);
    expect(getXrealModelName(XREAL_PIDS.AIR_2_PRO)).toBe('XREAL Air 2 Pro');
  });

  it('computes standard IEEE 802.3 CRC-32 ("123456789" === 0xcbf43926)', () => {
    const bytes = new TextEncoder().encode('123456789');
    expect(crc32(bytes)).toBe(0xcbf43926);
  });

  it('builds valid 64-byte MCU Set Display Mode packets with CRC-32', () => {
    const pkt = buildSetDisplayModeCommand('sbs-full-60', 42);
    expect(pkt.length).toBe(XREAL_HID_PACKET_SIZE);

    const view = new DataView(pkt.buffer);
    expect(pkt[0]).toBe(XREAL_MCU_HEADER);
    const length = view.getUint16(5, true);
    expect(length).toBe(18); // 17 + 1-byte payload
    expect(view.getUint32(7, true)).toBe(42);
    expect(view.getUint16(15, true)).toBe(XREAL_MCU_CMD.SET_DISPLAY_MODE);
    expect(pkt[22]).toBe(XREAL_DISPLAY_MODE_ID['sbs-full-60']);

    const expectedCrc = crc32(pkt, 5, 5 + length);
    expect(view.getUint32(1, true)).toBe(expectedCrc);

    const pkt120 = buildSetDisplayModeCommand('2d-120', 43);
    expect(pkt120[22]).toBe(11);
    const view120 = new DataView(pkt120.buffer);
    expect(view120.getUint32(1, true)).toBe(crc32(pkt120, 5, 5 + 18));
  });

  it('builds 64-byte IMU stream enable packet (0x19)', () => {
    const pkt = buildImuStartCommand(true);
    expect(pkt.length).toBe(XREAL_HID_PACKET_SIZE);
    expect(pkt[0]).toBe(0xaa);
    expect(pkt[7]).toBe(0x19);
    expect(pkt[8]).toBe(0x01);
  });

  it('parses 24-bit signed integer IMU packets (both with and without reportId byte)', () => {
    const buf = new Uint8Array(64);
    const view = new DataView(buf.buffer);
    buf[0] = 0x01;
    buf[1] = 0x02;
    view.setBigUint64(4, 2_000_000n, true);
    view.setUint16(12, 2000, true); // gyroMul (2000 dps)
    view.setUint32(14, 8388608, true); // gyroDiv (2^23)
    writeInt24LE(view, 18, 419430); // ~100 deg/s
    writeInt24LE(view, 21, -419430); // ~-100 deg/s
    writeInt24LE(view, 24, 0);

    view.setUint16(27, 16, true); // accMul (16 g)
    view.setUint32(29, 8388608, true); // accDiv (2^23)
    writeInt24LE(view, 33, 0);
    writeInt24LE(view, 36, 524288); // 1.0 g
    writeInt24LE(view, 39, 0);

    const parsed = parseImuPacket(buf, 1_000_000n);
    expect(parsed).not.toBeNull();
    expect(parsed!.format).toBe('int24');
    expect(parsed!.dtSec).toBeCloseTo(0.001, 6);
    expect(parsed!.gyroRadS[0]).toBeCloseTo((100 * Math.PI) / 180, 2);
    expect(parsed!.gyroRadS[1]).toBeCloseTo((-100 * Math.PI) / 180, 2);
    expect(parsed!.accelMS2[1]).toBeCloseTo(9.80665, 3);

    // Stripped reportId=1 (as WebHID delivers in event.data)
    const stripped = buf.subarray(1);
    const parsedStripped = parseImuPacket(stripped, 1_000_000n, 1);
    expect(parsedStripped).not.toBeNull();
    expect(parsedStripped!.accelMS2[1]).toBeCloseTo(9.80665, 3);
  });

  it('parses 32-bit float IMU packets (0x11 / 0x17 marker)', () => {
    const buf = new Uint8Array(64);
    const view = new DataView(buf.buffer);
    buf[0] = 0x17;
    view.setBigUint64(4, 10_000_000n, true);
    view.setFloat32(12, 0.25, true);
    view.setFloat32(16, -0.5, true);
    view.setFloat32(20, 0.1, true);
    view.setFloat32(24, 0.0, true);
    view.setFloat32(28, 9.81, true);
    view.setFloat32(32, 0.0, true);

    const parsed = parseImuPacket(buf, 8_000_000n);
    expect(parsed).not.toBeNull();
    expect(parsed!.format).toBe('float32');
    expect(parsed!.dtSec).toBeCloseTo(0.002, 6);
    expect(parsed!.gyroRadS[0]).toBeCloseTo(0.25, 5);
    expect(parsed!.gyroRadS[1]).toBeCloseTo(-0.5, 5);
    expect(parsed!.accelMS2[1]).toBeCloseTo(9.81, 4);

    // Reject bogus Aux counter packet whose byte[0] rolls over to 0x11/0x17
    const fakeAuxFloat = new Uint8Array(64);
    fakeAuxFloat[0] = 0x11;
    fakeAuxFloat[1] = 0x02;
    expect(parseImuPacket(fakeAuxFloat)).toBeNull();
  });

  it('maps XREAL IMU sensor axes (-x, +z, +y) into Three.js camera frame with gravity on +Y', () => {
    // Live XREAL Air 2 Pro upright reading: gravity on raw +Z (~9.81 m/s^2)
    const mapped = mapXrealImuToThreeFrame([-0.8, 0.2, 0.3], [0.1, -0.4, 9.81]);
    expect(mapped.gyroRadS).toEqual([0.8, 0.3, 0.2]);
    expect(mapped.accelMS2).toEqual([-0.1, 9.81, -0.4]);
  });

  it('validates genuine CRC-32 MCU replies and rejects fake 0xfd Aux counter packets', () => {
    // Real XREAL Air 2 Pro GET_DISPLAY_MODE (0x0007) reply captured live: status=0, mode=3
    const realReply = new Uint8Array(64);
    realReply.set([
      0xfd, 0x2d, 0xdd, 0xe6, 0x1f, 0x16, 0x00, 0x0a, 0x00, 0x00, 0x00,
      0x05, 0xa9, 0x9b, 0x79, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x03,
    ]);
    const parsed = parseMcuReply(realReply);
    expect(parsed).not.toBeNull();
    expect(parsed!.cmdId).toBe(XREAL_MCU_CMD.GET_DISPLAY_MODE);
    expect(parsed!.status).toBe(0);
    expect(parsed!.payload[1]).toBe(3);

    // Fake 0xfd packet from Air 2 Pro Aux counter interface (length=0, bad CRC)
    const fakeAux = new Uint8Array(64);
    fakeAux.set([
      0xfd, 0xa6, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0x24, 0xfb,
      0x28, 0xdb, 0x01, 0x00, 0x00, 0x78, 0x51, 0xfe,
    ]);
    expect(parseMcuReply(fakeAux)).toBeNull();
  });
});
