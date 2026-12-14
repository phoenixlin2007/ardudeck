import { describe, expect, it } from 'vitest';
import { parseXbox360HidReport } from './webhid-gamepad';

describe('parseXbox360HidReport', () => {
  it('returns null for truncated reports', () => {
    expect(parseXbox360HidReport(new Uint8Array(10))).toBeNull();
  });

  it('decodes centered axes and released buttons', () => {
    const buf = new Uint8Array(14);
    const res = parseXbox360HidReport(buf)!;
    expect(res).not.toBeNull();
    expect(res.axes).toEqual([0, 0, 0, 0]);
    expect(res.buttons).toHaveLength(17);
    expect(res.buttons.every((b) => b === false)).toBe(true);
  });

  it('decodes full stick deflections and A/B/LB/D-Pad buttons', () => {
    const buf = new Uint8Array(14);
    const view = new DataView(buf.buffer);
    // D-Pad Up (bit 0) + Start (bit 7)
    buf[2] = 0x01 | 0x80;
    // LB (bit 0) + A (bit 4) + Y (bit 7)
    buf[3] = 0x01 | 0x10 | 0x80;
    // Left Trigger pressed, Right Trigger released
    buf[4] = 255;
    buf[5] = 0;
    // LeftX = +32767, LeftY = -32768, RightX = -16384, RightY = +16384
    view.setInt16(6, 32767, true);
    view.setInt16(8, -32768, true);
    view.setInt16(10, -16384, true);
    view.setInt16(12, 16384, true);

    const res = parseXbox360HidReport(view)!;
    expect(res.axes[0]).toBeCloseTo(1, 3);
    expect(res.axes[1]).toBeCloseTo(-1, 3);
    expect(res.axes[2]).toBeCloseTo(-0.5, 2);
    expect(res.axes[3]).toBeCloseTo(0.5, 2);
    expect(res.buttons[0]).toBe(true);  // A
    expect(res.buttons[1]).toBe(false); // B
    expect(res.buttons[3]).toBe(true);  // Y
    expect(res.buttons[4]).toBe(true);  // LB
    expect(res.buttons[6]).toBe(true);  // LT
    expect(res.buttons[7]).toBe(false); // RT
    expect(res.buttons[9]).toBe(true);  // Start
    expect(res.buttons[12]).toBe(true); // D-Pad Up
  });
});
