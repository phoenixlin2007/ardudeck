/**
 * WebHID driver for XREAL Air / Air 2 / Air 2 Pro AR glasses.
 *
 * Uses Chromium/Electron's built-in WebHID API (permission granted for VID 0x3318
 * in main/index.ts), avoiding native C++ node-hid builds and Zadig driver swaps
 * on Windows (ROG Ally).
 */

import { MadgwickAhrs, type HeadEulerDeg, type HeadQuaternion } from './madgwick-ahrs';
import {
  XREAL_VID,
  buildImuStartCommand,
  buildSetDisplayModeCommand,
  getXrealModelName,
  mapXrealImuToThreeFrame,
  parseImuPacket,
  type XrealDisplayMode,
} from './xreal-protocol';

// Minimal structural types for WebHID so we don't require @types/w3c-web-hid
interface WebHidInputReportEvent {
  device: WebHidDevice;
  reportId: number;
  data: DataView;
}

interface WebHidCollectionInfo {
  usagePage?: number;
  usage?: number;
  inputReports?: Array<{ reportId?: number }>;
  outputReports?: Array<{ reportId?: number }>;
}

interface WebHidDevice {
  vendorId: number;
  productId: number;
  productName: string;
  opened: boolean;
  collections: WebHidCollectionInfo[];
  open(): Promise<void>;
  close(): Promise<void>;
  sendReport(reportId: number, data: BufferSource): Promise<void>;
  addEventListener(type: 'inputreport', listener: (ev: WebHidInputReportEvent) => void): void;
  removeEventListener(type: 'inputreport', listener: (ev: WebHidInputReportEvent) => void): void;
}

interface WebHidNavigator {
  hid?: {
    getDevices(): Promise<WebHidDevice[]>;
    requestDevice(options: { filters: Array<{ vendorId: number; productId?: number }> }): Promise<WebHidDevice[]>;
  };
}

function getWebHid(): WebHidNavigator['hid'] | undefined {
  return (navigator as unknown as WebHidNavigator).hid;
}

export function isWebHidSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof getWebHid()?.requestDevice === 'function';
}

export interface XrealWebHidCallbacks {
  onPose: (quat: HeadQuaternion) => void;
  onStats?: (stats: { sampleHz: number; euler: HeadEulerDeg; calibrated: boolean }) => void;
  onDisconnected?: () => void;
}

export interface XrealConnectResult {
  deviceName: string;
  productId: number;
  hasImu: boolean;
  hasMcu: boolean;
}

function getOutputReportId(dev: WebHidDevice): number {
  for (const col of dev.collections) {
    const out = col.outputReports?.[0];
    if (out && typeof out.reportId === 'number') {
      return out.reportId;
    }
  }
  return 0;
}

/**
 * Heuristic to identify MCU vs IMU HID interface on XREAL Air / Air 2 Pro.
 * MCU interface typically has outputReports (for 0xfd command frames) and
 * vendor-defined usagePage 0xff00 / 0x00ff; IMU streams 64-byte input reports.
 */
function classifyXrealInterfaces(devices: WebHidDevice[]): {
  imuDevice: WebHidDevice | null;
  mcuDevice: WebHidDevice | null;
  mcuCandidates: WebHidDevice[];
} {
  const xreal = devices.filter((d) => d.vendorId === XREAL_VID);
  if (xreal.length === 0) return { imuDevice: null, mcuDevice: null, mcuCandidates: [] };
  if (xreal.length === 1) return { imuDevice: xreal[0]!, mcuDevice: xreal[0]!, mcuCandidates: [xreal[0]!] };

  let mcuDevice: WebHidDevice | null = null;
  let imuDevice: WebHidDevice | null = null;
  const mcuCandidates: WebHidDevice[] = [];

  for (const dev of xreal) {
    const hasOut = dev.collections.some((c) => (c.outputReports?.length ?? 0) > 0);
    const hasIn = dev.collections.some((c) => (c.inputReports?.length ?? 0) > 0);
    const isVendor = dev.collections.some(
      (c) => c.usagePage === 0xff00 || c.usagePage === 0xff01 || c.usagePage === 0x00ff,
    );

    if (hasOut) {
      mcuCandidates.push(dev);
    }

    if (!mcuDevice && hasOut && isVendor) {
      mcuDevice = dev;
    } else if (!imuDevice && hasIn) {
      imuDevice = dev;
    }
  }

  if (!imuDevice) imuDevice = xreal[0]!;
  if (!mcuDevice) mcuDevice = mcuCandidates.find((d) => d !== imuDevice) ?? mcuCandidates[0] ?? xreal[xreal.length - 1]!;
  return { imuDevice, mcuDevice, mcuCandidates };
}

export class XrealWebHidClient {
  private imuDevice: WebHidDevice | null = null;
  private mcuDevice: WebHidDevice | null = null;
  private extraDevices: WebHidDevice[] = [];
  private ahrs = new MadgwickAhrs({ beta: 0.04, calibrationDurationSec: 0.5 });
  private prevTimestampNs: bigint | null = null;
  private callbacks: XrealWebHidCallbacks;
  private boundReportHandler: ((ev: WebHidInputReportEvent) => void) | null = null;
  private scratchQuat: HeadQuaternion = { x: 0, y: 0, z: 0, w: 1 };

  // Sample rate tracking (~10 Hz stats callback)
  private sampleCount = 0;
  private lastStatsMs = 0;

  constructor(callbacks: XrealWebHidCallbacks) {
    this.callbacks = callbacks;
  }

  public async connect(opts?: { silentOnly?: boolean }): Promise<XrealConnectResult> {
    const hid = getWebHid();
    if (!hid) {
      throw new Error('WebHID is not supported in this environment'); // i18n-exempt
    }

    await this.disconnect();

    const combined: WebHidDevice[] = [];
    const addUnique = (list: WebHidDevice[]) => {
      let added = 0;
      for (const dev of list) {
        if (dev.vendorId === XREAL_VID && !combined.includes(dev)) {
          combined.push(dev);
          added++;
        }
      }
      return added;
    };

    addUnique(await hid.getDevices());

    // Enumerate all XREAL HID interfaces (IMU + MCU sit on sibling interfaces).
    // Main's select-hid-device cycles through ungranted interfaces per call.
    if (!opts?.silentOnly) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const requested = await hid.requestDevice({ filters: [{ vendorId: XREAL_VID }] });
        const newlyAdded = addUnique(requested) + addUnique(await hid.getDevices());
        if (attempt > 0 && newlyAdded === 0) break;
      }
    }

    const { imuDevice, mcuDevice, mcuCandidates } = classifyXrealInterfaces(combined);
    if (!imuDevice && !mcuDevice) {
      throw new Error('No XREAL glasses detected (VID 0x3318)'); // i18n-exempt
    }

    this.imuDevice = imuDevice;
    this.mcuDevice = mcuDevice;
    this.extraDevices = mcuCandidates.filter((d) => d !== imuDevice && d !== mcuDevice);
    this.ahrs.reset();
    this.prevTimestampNs = null;
    this.sampleCount = 0;
    this.lastStatsMs = performance.now();

    if (imuDevice && !imuDevice.opened) {
      await imuDevice.open();
    }
    if (mcuDevice && mcuDevice !== imuDevice && !mcuDevice.opened) {
      await mcuDevice.open();
    }
    for (const extra of this.extraDevices) {
      if (!extra.opened) {
        await extra.open().catch(() => undefined);
      }
    }

    if (imuDevice) {
      this.boundReportHandler = (ev) => this.handleInputReport(ev);
      imuDevice.addEventListener('inputreport', this.boundReportHandler);
      // Kick off IMU streaming (0x19 enable)
      try {
        const startCmd = buildImuStartCommand(true);
        const outId = getOutputReportId(imuDevice);
        await imuDevice.sendReport(outId, (outId !== 0 ? startCmd.subarray(1) : startCmd) as BufferSource);
      } catch {
        // Some firmware streams IMU automatically once opened; ignore if reportId isn't writable
      }
    }

    const primary = imuDevice ?? mcuDevice!;
    return {
      deviceName: primary.productName || getXrealModelName(primary.productId),
      productId: primary.productId,
      hasImu: imuDevice !== null,
      hasMcu: mcuDevice !== null && (mcuDevice !== imuDevice || mcuCandidates.length > 0),
    };
  }

  public recenter(): void {
    this.ahrs.recenter();
    this.ahrs.getRelativeQuaternion(this.scratchQuat);
    this.callbacks.onPose(this.scratchQuat);
  }

  public async setDisplayMode(mode: XrealDisplayMode): Promise<void> {
    const targets: WebHidDevice[] = [];
    if (this.mcuDevice && this.mcuDevice.opened) targets.push(this.mcuDevice);
    for (const extra of this.extraDevices) {
      if (extra.opened && !targets.includes(extra)) targets.push(extra);
    }
    if (this.imuDevice && this.imuDevice.opened && !targets.includes(this.imuDevice)) {
      targets.push(this.imuDevice);
    }
    if (targets.length === 0) {
      throw new Error('XREAL MCU interface not connected'); // i18n-exempt
    }
    const packet = buildSetDisplayModeCommand(mode);
    let lastErr: unknown = null;
    let sent = false;
    for (const dev of targets) {
      try {
        const outId = getOutputReportId(dev);
        const payload = outId === 0xfd ? packet.subarray(1) : packet;
        await dev.sendReport(outId, payload as BufferSource);
        sent = true;
        // Stop after the dedicated MCU interface succeeds
        if (dev === this.mcuDevice && dev !== this.imuDevice) break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!sent && lastErr) {
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    }
  }

  public async disconnect(): Promise<void> {
    if (this.imuDevice && this.boundReportHandler) {
      this.imuDevice.removeEventListener('inputreport', this.boundReportHandler);
    }
    this.boundReportHandler = null;

    const toClose = new Set<WebHidDevice>();
    if (this.imuDevice) toClose.add(this.imuDevice);
    if (this.mcuDevice) toClose.add(this.mcuDevice);
    for (const extra of this.extraDevices) toClose.add(extra);
    this.imuDevice = null;
    this.mcuDevice = null;
    this.extraDevices = [];

    for (const dev of toClose) {
      if (dev.opened) {
        try {
          await dev.close();
        } catch {
          // ignore close errors on unplugged device
        }
      }
    }
    this.prevTimestampNs = null;
  }

  private handleInputReport(ev: WebHidInputReportEvent): void {
    const sample = parseImuPacket(ev.data, this.prevTimestampNs, ev.reportId);
    if (!sample) return;
    this.prevTimestampNs = sample.timestampNs;

    // Map XREAL IMU axes (180° around +Y from camera frame) to Three.js (+X right, +Y up, -Z forward)
    const mapped = mapXrealImuToThreeFrame(sample.gyroRadS, sample.accelMS2);
    const [gx, gy, gz] = mapped.gyroRadS;
    const [ax, ay, az] = mapped.accelMS2;
    this.ahrs.update(gx, gy, gz, ax, ay, az, sample.dtSec);

    this.ahrs.getRelativeQuaternion(this.scratchQuat);
    this.callbacks.onPose(this.scratchQuat);

    this.sampleCount++;
    const now = performance.now();
    const elapsed = now - this.lastStatsMs;
    if (elapsed >= 150) {
      const hz = Math.round((this.sampleCount * 1000) / elapsed);
      this.sampleCount = 0;
      this.lastStatsMs = now;
      this.callbacks.onStats?.({
        sampleHz: hz,
        euler: this.ahrs.getRelativeEulerDeg(),
        calibrated: this.ahrs.isCalibrated(),
      });
    }
  }
}
