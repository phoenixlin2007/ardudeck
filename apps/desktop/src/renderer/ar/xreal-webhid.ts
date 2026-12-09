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

/**
 * Heuristic to identify MCU vs IMU HID interface on XREAL Air / Air 2 Pro.
 * MCU interface typically has outputReports (for 0xfd command frames) and
 * vendor-defined usagePage 0xff00 / 0x00ff; IMU streams 64-byte input reports.
 */
function classifyXrealInterfaces(devices: WebHidDevice[]): {
  imuDevice: WebHidDevice | null;
  mcuDevice: WebHidDevice | null;
} {
  const xreal = devices.filter((d) => d.vendorId === XREAL_VID);
  if (xreal.length === 0) return { imuDevice: null, mcuDevice: null };
  if (xreal.length === 1) return { imuDevice: xreal[0]!, mcuDevice: xreal[0]! };

  // Prefer interface with output reports + vendor usage page for MCU
  let mcuDevice: WebHidDevice | null = null;
  let imuDevice: WebHidDevice | null = null;

  for (const dev of xreal) {
    const hasOut = dev.collections.some((c) => (c.outputReports?.length ?? 0) > 0);
    const hasIn = dev.collections.some((c) => (c.inputReports?.length ?? 0) > 0);
    const isVendorMcu = dev.collections.some((c) => c.usagePage === 0xff00 || c.usagePage === 0xff01);

    if (!mcuDevice && hasOut && isVendorMcu) {
      mcuDevice = dev;
    } else if (!imuDevice && hasIn) {
      imuDevice = dev;
    }
  }

  if (!imuDevice) imuDevice = xreal[0]!;
  if (!mcuDevice) mcuDevice = xreal[xreal.length - 1]!;
  return { imuDevice, mcuDevice };
}

export class XrealWebHidClient {
  private imuDevice: WebHidDevice | null = null;
  private mcuDevice: WebHidDevice | null = null;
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

    // When auto-reconnecting (e.g. seamlessly carrying head tracking into a newly
    // spawned AR fullscreen window), use already-permitted devices without a user gesture.
    const requested = opts?.silentOnly
      ? []
      : await hid.requestDevice({ filters: [{ vendorId: XREAL_VID }] });
    // Also check all granted XREAL interfaces (IMU + MCU live on sibling HID interfaces)
    const granted = await hid.getDevices();
    const combined = [...requested];
    for (const dev of granted) {
      if (dev.vendorId === XREAL_VID && !combined.includes(dev)) {
        combined.push(dev);
      }
    }

    const { imuDevice, mcuDevice } = classifyXrealInterfaces(combined);
    if (!imuDevice && !mcuDevice) {
      throw new Error('No XREAL glasses detected (VID 0x3318)'); // i18n-exempt
    }

    this.imuDevice = imuDevice;
    this.mcuDevice = mcuDevice;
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

    if (imuDevice) {
      this.boundReportHandler = (ev) => this.handleInputReport(ev);
      imuDevice.addEventListener('inputreport', this.boundReportHandler);
      // Kick off IMU streaming (0x19 enable)
      try {
        const startCmd = buildImuStartCommand(true);
        await imuDevice.sendReport(0, startCmd.buffer as ArrayBuffer);
      } catch {
        // Some firmware streams IMU automatically once opened; ignore if reportId 0 isn't writable
      }
    }

    const primary = imuDevice ?? mcuDevice!;
    return {
      deviceName: primary.productName || getXrealModelName(primary.productId),
      productId: primary.productId,
      hasImu: imuDevice !== null,
      hasMcu: mcuDevice !== null,
    };
  }

  public recenter(): void {
    this.ahrs.recenter();
    this.ahrs.getRelativeQuaternion(this.scratchQuat);
    this.callbacks.onPose(this.scratchQuat);
  }

  public async setDisplayMode(mode: XrealDisplayMode): Promise<void> {
    const dev = this.mcuDevice ?? this.imuDevice;
    if (!dev || !dev.opened) {
      throw new Error('XREAL MCU interface not connected'); // i18n-exempt
    }
    const packet = buildSetDisplayModeCommand(mode);
    await dev.sendReport(0, packet.buffer as ArrayBuffer);
  }

  public async disconnect(): Promise<void> {
    if (this.imuDevice && this.boundReportHandler) {
      this.imuDevice.removeEventListener('inputreport', this.boundReportHandler);
    }
    this.boundReportHandler = null;

    const toClose = new Set<WebHidDevice>();
    if (this.imuDevice) toClose.add(this.imuDevice);
    if (this.mcuDevice) toClose.add(this.mcuDevice);
    this.imuDevice = null;
    this.mcuDevice = null;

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
