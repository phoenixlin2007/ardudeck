/**
 * WebHID fallback driver for Steam's virtual Xbox 360 controller (VID 0x045e, PID 0x028e)
 * on macOS, where Chromium's `navigator.getGamepads()` does not enumerate Steam's
 * DriverKit virtual GamePad-1 device.
 *
 * Used ONLY when `navigator.getGamepads()` returns no devices, so Steam Deck (Linux)
 * and ROG Ally (Windows) continue using their native Gamepad API path untouched.
 */

import type { RawDevice } from './pseudo-tx';

export const XBOX360_VID = 0x045e;
export const XBOX360_PID = 0x028e;

const STALE_TIMEOUT_MS = 1000;
const PROBE_COOLDOWN_MS = 2500;

interface WebHidInputReportEvent {
  data: DataView;
}

interface WebHidDevice {
  vendorId: number;
  productId: number;
  productName: string;
  opened: boolean;
  open(): Promise<void>;
  close(): Promise<void>;
  addEventListener(type: 'inputreport', listener: (ev: WebHidInputReportEvent) => void): void;
  removeEventListener(type: 'inputreport', listener: (ev: WebHidInputReportEvent) => void): void;
}

interface WebHidNavigator {
  hid?: {
    getDevices(): Promise<WebHidDevice[]>;
    requestDevice(options: { filters: Array<{ vendorId: number; productId?: number }> }): Promise<WebHidDevice[]>;
  };
}

function normInt16(v: number): number {
  return v < 0 ? Math.max(-1, v / 32768) : Math.min(1, v / 32767);
}

/**
 * Parse a 14+ byte Xbox 360 / Steam virtual GamePad-1 HID input report
 * into a W3C-standard RawDevice (`axes: [leftX, leftY, rightX, rightY]`, `buttons[0..16]`).
 */
export function parseXbox360HidReport(data: DataView | Uint8Array): RawDevice | null {
  const view =
    data instanceof DataView
      ? data
      : new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.byteLength < 14) return null;

  const b2 = view.getUint8(2);
  const b3 = view.getUint8(3);
  const lt = view.getUint8(4) / 255;
  const rt = view.getUint8(5) / 255;

  const leftX = normInt16(view.getInt16(6, true));
  const leftY = normInt16(view.getInt16(8, true));
  const rightX = normInt16(view.getInt16(10, true));
  const rightY = normInt16(view.getInt16(12, true));

  // Standard W3C 17-button order:
  // 0:A, 1:B, 2:X, 3:Y, 4:LB, 5:RB, 6:LT, 7:RT, 8:Back, 9:Start,
  // 10:LS, 11:RS, 12:Up, 13:Down, 14:Left, 15:Right, 16:Guide
  const buttons: boolean[] = [
    (b3 & 0x10) !== 0, // 0: A (bit 4)
    (b3 & 0x20) !== 0, // 1: B (bit 5)
    (b3 & 0x40) !== 0, // 2: X (bit 6)
    (b3 & 0x80) !== 0, // 3: Y (bit 7)
    (b3 & 0x01) !== 0, // 4: LB (bit 0)
    (b3 & 0x02) !== 0, // 5: RB (bit 1)
    lt > 0.25,         // 6: LT
    rt > 0.25,         // 7: RT
    (b2 & 0x40) !== 0, // 8: Back (bit 6)
    (b2 & 0x80) !== 0, // 9: Start (bit 7)
    (b2 & 0x10) !== 0, // 10: LS (bit 4)
    (b2 & 0x20) !== 0, // 11: RS (bit 5)
    (b2 & 0x01) !== 0, // 12: D-Pad Up (bit 0)
    (b2 & 0x02) !== 0, // 13: D-Pad Down (bit 1)
    (b2 & 0x04) !== 0, // 14: D-Pad Left (bit 2)
    (b2 & 0x08) !== 0, // 15: D-Pad Right (bit 3)
    (b3 & 0x04) !== 0, // 16: Guide (bit 2)
  ];

  return {
    axes: [leftX, leftY, rightX, rightY],
    buttons,
  };
}

export interface WebHidGamepadSnapshot {
  dev: RawDevice;
  id: string;
  index: number;
  mapping: string;
}

class WebHidGamepadFallback {
  private device: WebHidDevice | null = null;
  private listener: ((ev: WebHidInputReportEvent) => void) | null = null;
  private latest: RawDevice | null = null;
  private lastReportAt = 0;
  private lastProbeAt = 0;
  private probing = false;

  public read(): WebHidGamepadSnapshot | null {
    const hid = typeof navigator !== 'undefined' ? (navigator as unknown as WebHidNavigator).hid : undefined;
    if (!hid) return null;

    const now = performance.now();
    if (!this.device && !this.probing && now - this.lastProbeAt >= PROBE_COOLDOWN_MS) {
      this.lastProbeAt = now;
      void this.probe(hid);
    }

    if (!this.device || !this.device.opened || !this.latest) return null;
    if (now - this.lastReportAt > STALE_TIMEOUT_MS && this.lastReportAt > 0) {
      // Virtual device went quiet or disconnected; keep last neutral-safe pose if still opened
      // until close/reopen, or allow re-probe if closed.
    }

    return {
      dev: this.latest,
      id: `${this.device.productName || 'Steam Virtual GamePad'} (WebHID 045e:028e)`, // i18n-exempt
      index: 99,
      mapping: 'standard',
    };
  }

  public stop(): void {
    if (this.device && this.listener) {
      this.device.removeEventListener('inputreport', this.listener);
    }
    const dev = this.device;
    this.device = null;
    this.listener = null;
    this.latest = null;
    this.lastReportAt = 0;
    if (dev?.opened) {
      void dev.close().catch(() => undefined);
    }
  }

  private async probe(hid: NonNullable<WebHidNavigator['hid']>): Promise<void> {
    this.probing = true;
    try {
      const existing = (await hid.getDevices()).filter(
        (d) => d.vendorId === XBOX360_VID && d.productId === XBOX360_PID,
      );
      let target = existing[0];
      if (!target && typeof hid.requestDevice === 'function') {
        const requested = await hid.requestDevice({
          filters: [{ vendorId: XBOX360_VID, productId: XBOX360_PID }],
        });
        target = requested.find((d) => d.vendorId === XBOX360_VID && d.productId === XBOX360_PID);
      }
      if (!target) return;

      if (!target.opened) {
        await target.open();
      }
      const listener = (ev: WebHidInputReportEvent) => {
        const parsed = parseXbox360HidReport(ev.data);
        if (parsed) {
          this.latest = parsed;
          this.lastReportAt = performance.now();
        }
      };
      target.addEventListener('inputreport', listener);
      this.device = target;
      this.listener = listener;
      // Seed neutral state so the UI shows connected immediately while waiting for first stick move
      this.latest = {
        axes: [0, 0, 0, 0],
        buttons: new Array<boolean>(17).fill(false),
      };
      this.lastReportAt = performance.now();
    } catch {
      // No permission or device unavailable; retry on next cooldown
    } finally {
      this.probing = false;
    }
  }
}

export const webHidGamepad = new WebHidGamepadFallback();
