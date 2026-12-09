/**
 * WebHID driver for XREAL Air / Air 2 / Air 2 Pro AR glasses.
 *
 * Real XREAL Air 2 Pro (VID 0x3318, PID 0x0432) exposes 4 HID interfaces:
 *   - Interface 3, 4, 5: usagePage 0x0041 (65), 64-byte input & output reports,
 *     reportId 0 (IMU sensor stream + MCU control + aux).
 *   - Interface 6: usagePage 0x000c (12), 3-byte Consumer Control (volume keys,
 *     OS-protected on macOS — MUST be excluded).
 *
 * Reliability features:
 *   - Dynamic role locking: opens all 0x0041 interfaces, probes IMU (0x19) and
 *     MCU (0xfd / 0x0007), locks `imuDevice` & `mcuDevice` from real replies,
 *     and closes unneeded sibling interfaces (e.g. Aux) to reduce noise.
 *   - IMU stream watchdog: every 1.5s verifies IMU packets are still flowing;
 *     if stalled (e.g. after 2D<->3D mode switch or proximity wake), resets
 *     with 0x19(0)->0x19(1), and after 3.5s auto-reopens all XREAL interfaces.
 *   - USB hotplug recovery: listens to `navigator.hid` connect events to
 *     auto-reattach if the glasses USB controller re-enumerates mid-session.
 */

import { MadgwickAhrs, type HeadEulerDeg, type HeadQuaternion } from './madgwick-ahrs';
import {
  XREAL_MCU_CMD,
  XREAL_MCU_HEADER,
  XREAL_VID,
  buildGetDisplayModeCommand,
  buildImuStartCommand,
  buildSetDisplayModeCommand,
  getXrealModelName,
  mapXrealImuToThreeFrame,
  parseImuPacket,
  parseMcuReply,
  type XrealDisplayMode,
} from './xreal-protocol';

// Minimal structural types for WebHID so we don't require @types/w3c-web-hid
interface WebHidInputReportEvent {
  device: WebHidDevice;
  reportId: number;
  data: DataView;
}

interface WebHidConnectionEvent {
  device: WebHidDevice;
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

interface WebHidFilter {
  vendorId: number;
  productId?: number;
  usagePage?: number;
  usage?: number;
}

interface WebHidNavigator {
  hid?: {
    getDevices(): Promise<WebHidDevice[]>;
    requestDevice(options: { filters: WebHidFilter[] }): Promise<WebHidDevice[]>;
    addEventListener?: (type: 'connect' | 'disconnect', listener: (ev: WebHidConnectionEvent) => void) => void;
    removeEventListener?: (type: 'connect' | 'disconnect', listener: (ev: WebHidConnectionEvent) => void) => void;
  };
}

// Target XREAL data/control interfaces only — explicitly excludes Consumer Control (0x000c)
const XREAL_HID_FILTERS: WebHidFilter[] = [
  { vendorId: XREAL_VID, usagePage: 0x0041 }, // XREAL Air / Air 2 / Air 2 Pro 64B IMU + MCU
  { vendorId: XREAL_VID, usagePage: 0xff00 }, // Vendor-defined fallback
  { vendorId: XREAL_VID, usagePage: 0xff01 },
];

const CONSUMER_CONTROL_USAGE_PAGE = 0x000c;
const WATCHDOG_INTERVAL_MS = 1500;
const IMU_STALL_KICK_MS = 1500;
const IMU_STALL_REOPEN_MS = 3500;

function getWebHid(): WebHidNavigator['hid'] | undefined {
  return (navigator as unknown as WebHidNavigator).hid;
}

export function isWebHidSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof getWebHid()?.requestDevice === 'function';
}

function isXrealDataInterface(dev: WebHidDevice): boolean {
  if (dev.vendorId !== XREAL_VID) return false;
  if (
    dev.collections.length > 0 &&
    dev.collections.every((c) => c.usagePage === CONSUMER_CONTROL_USAGE_PAGE)
  ) {
    return false;
  }
  return true;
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

export interface XrealWebHidCallbacks {
  onPose: (quat: HeadQuaternion) => void;
  onStats?: (stats: { sampleHz: number; euler: HeadEulerDeg; calibrated: boolean }) => void;
  onInterfacesChanged?: (info: { hasImu: boolean; hasMcu: boolean; hardwareModeId?: number | null }) => void;
  onDisconnected?: () => void;
}

export interface XrealConnectResult {
  deviceName: string;
  productId: number;
  hasImu: boolean;
  hasMcu: boolean;
}

export class XrealWebHidClient {
  private openedDevices: WebHidDevice[] = [];
  private imuDevice: WebHidDevice | null = null;
  private mcuDevice: WebHidDevice | null = null;
  private hardwareModeId: number | null = null;
  private reportListeners = new Map<WebHidDevice, (ev: WebHidInputReportEvent) => void>();

  private ahrs = new MadgwickAhrs({ beta: 0.04, calibrationDurationSec: 0.5 });
  private prevTimestampNs: bigint | null = null;
  private callbacks: XrealWebHidCallbacks;
  private scratchQuat: HeadQuaternion = { x: 0, y: 0, z: 0, w: 1 };

  // Sample rate tracking & watchdog
  private sampleCount = 0;
  private lastStatsMs = 0;
  private lastImuAtMs = 0;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private recovering = false;
  private activeSession = false;
  private hidConnectListener: ((ev: WebHidConnectionEvent) => void) | null = null;

  constructor(callbacks: XrealWebHidCallbacks) {
    this.callbacks = callbacks;
  }

  public async connect(opts?: { silentOnly?: boolean }): Promise<XrealConnectResult> {
    const hid = getWebHid();
    if (!hid) {
      throw new Error('WebHID is not supported in this environment'); // i18n-exempt
    }

    await this.closeDevicesOnly();
    this.activeSession = true;

    const candidates = await this.discoverCandidates(hid, opts?.silentOnly === true);
    if (candidates.length === 0) {
      this.activeSession = false;
      throw new Error('No XREAL glasses detected (VID 0x3318)'); // i18n-exempt
    }

    this.ahrs.reset();
    this.prevTimestampNs = null;
    this.sampleCount = 0;
    const now = performance.now();
    this.lastStatsMs = now;
    this.lastImuAtMs = now;

    const opened = await this.openAndProbe(candidates);
    if (opened.length === 0) {
      this.activeSession = false;
      throw new Error('Failed to open XREAL HID interface (close Nebula or check OS HID permissions)'); // i18n-exempt
    }

    this.startWatchdog();
    this.attachHotplugListener(hid);

    const primary = opened[0]!;
    return {
      deviceName: primary.productName || getXrealModelName(primary.productId),
      productId: primary.productId,
      hasImu: this.imuDevice !== null,
      hasMcu: this.mcuDevice !== null || opened.length >= 2,
    };
  }

  public recenter(): void {
    this.ahrs.recenter();
    this.ahrs.getRelativeQuaternion(this.scratchQuat);
    this.callbacks.onPose(this.scratchQuat);
  }

  public async setDisplayMode(mode: XrealDisplayMode): Promise<void> {
    if (this.openedDevices.length === 0) {
      throw new Error('XREAL MCU interface not connected'); // i18n-exempt
    }

    const targets: WebHidDevice[] =
      this.mcuDevice && this.mcuDevice.opened
        ? [this.mcuDevice]
        : this.openedDevices.filter((d) => d.opened && d !== this.imuDevice);

    if (targets.length === 0) {
      targets.push(...this.openedDevices.filter((d) => d.opened));
    }

    const packet = buildSetDisplayModeCommand(mode);
    let lastErr: unknown = null;
    let sent = false;
    for (const dev of targets) {
      try {
        const outId = getOutputReportId(dev);
        const payload = outId === XREAL_MCU_HEADER ? packet.subarray(1) : packet;
        await dev.sendReport(outId, payload as BufferSource);
        sent = true;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!sent && lastErr) {
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    }
    // Display mode transitions can briefly pause the IMU stream; schedule a
    // gentle IMU re-kick after the glasses finish switching DisplayPort mode.
    setTimeout(() => {
      if (this.activeSession && performance.now() - this.lastImuAtMs > 800) {
        void this.kickImuStream();
      }
    }, 1400);
  }

  public async disconnect(): Promise<void> {
    this.activeSession = false;
    this.stopWatchdog();
    this.detachHotplugListener();
    await this.closeDevicesOnly();
  }

  private async discoverCandidates(
    hid: NonNullable<WebHidNavigator['hid']>,
    silentOnly: boolean,
  ): Promise<WebHidDevice[]> {
    const candidates: WebHidDevice[] = [];
    const addUnique = (list: WebHidDevice[]) => {
      let added = 0;
      for (const dev of list) {
        if (isXrealDataInterface(dev) && !candidates.includes(dev)) {
          candidates.push(dev);
          added++;
        }
      }
      return added;
    };

    addUnique(await hid.getDevices());

    if (!silentOnly && candidates.length < 2) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const requested = await hid.requestDevice({ filters: XREAL_HID_FILTERS });
        const newlyAdded = addUnique(requested) + addUnique(await hid.getDevices());
        if (candidates.length >= 3 || (attempt > 0 && newlyAdded === 0)) break;
      }
      if (candidates.length === 0) {
        const requested = await hid.requestDevice({ filters: [{ vendorId: XREAL_VID }] });
        addUnique(requested);
        addUnique(await hid.getDevices());
      }
    }

    return candidates;
  }

  private async openAndProbe(candidates: WebHidDevice[]): Promise<WebHidDevice[]> {
    const opened: WebHidDevice[] = [];
    for (const dev of candidates) {
      try {
        if (!dev.opened) {
          await dev.open();
        }
        opened.push(dev);
      } catch {
        // Skip restricted or busy sibling interface
      }
    }

    this.openedDevices = opened;
    const imuStartCmd = buildImuStartCommand(true);
    const mcuProbeCmd = buildGetDisplayModeCommand();

    // Attach listeners to all opened 0x0041 interfaces first, then fire probes
    // in parallel WITHOUT awaiting slow sibling timeouts (on XREAL Air 2 Pro the
    // Aux interface blocks sendReport for ~5s before throwing NotAllowedError).
    for (const dev of opened) {
      const listener = (ev: WebHidInputReportEvent) => this.handleInputReport(dev, ev);
      this.reportListeners.set(dev, listener);
      dev.addEventListener('inputreport', listener);
    }

    for (const dev of opened) {
      const outId = getOutputReportId(dev);
      const imuPayload = (outId !== 0 ? imuStartCmd.subarray(1) : imuStartCmd) as BufferSource;
      const mcuPayload = (outId === XREAL_MCU_HEADER ? mcuProbeCmd.subarray(1) : mcuProbeCmd) as BufferSource;
      // Fire IMU start and MCU probe concurrently without stalling connect()
      void dev
        .sendReport(outId, imuPayload)
        .catch(() => undefined)
        .then(() => {
          if (!this.activeSession || !dev.opened || this.imuDevice === dev) return;
          return dev.sendReport(outId, mcuPayload).catch(() => undefined);
        });
    }

    // Brief settle window (~150ms) so IMU & MCU replies arrive and lock immediately
    await new Promise((r) => setTimeout(r, 150));

    return opened;
  }

  private async kickImuStream(): Promise<void> {
    const targets =
      this.imuDevice && this.imuDevice.opened
        ? [this.imuDevice]
        : this.openedDevices.filter((d) => d.opened && d !== this.mcuDevice);
    if (targets.length === 0) return;

    const startCmd = buildImuStartCommand(true);
    for (const dev of targets) {
      const outId = getOutputReportId(dev);
      // Fire non-blocking so a read-only Aux interface can never stall the watchdog
      void dev.sendReport(outId, (outId !== 0 ? startCmd.subarray(1) : startCmd) as BufferSource).catch(() => undefined);
    }
  }

  private async recoverConnection(): Promise<void> {
    if (!this.activeSession || this.recovering) return;
    const hid = getWebHid();
    if (!hid) return;
    this.recovering = true;
    try {
      await this.closeDevicesOnly();
      const candidates = await this.discoverCandidates(hid, false);
      if (!this.activeSession || candidates.length === 0) return;
      this.prevTimestampNs = null;
      this.lastImuAtMs = performance.now();
      await this.openAndProbe(candidates);
    } catch {
      // keep watchdog alive to retry next cycle
    } finally {
      this.recovering = false;
    }
  }

  private startWatchdog(): void {
    this.stopWatchdog();
    this.watchdogTimer = setInterval(() => {
      if (!this.activeSession || this.recovering) return;
      const silentMs = performance.now() - this.lastImuAtMs;
      if (silentMs >= IMU_STALL_REOPEN_MS) {
        this.callbacks.onStats?.({
          sampleHz: 0,
          euler: this.ahrs.getRelativeEulerDeg(),
          calibrated: this.ahrs.isCalibrated(),
        });
        void this.recoverConnection();
      } else if (silentMs >= IMU_STALL_KICK_MS) {
        void this.kickImuStream();
      }
    }, WATCHDOG_INTERVAL_MS);
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private attachHotplugListener(hid: NonNullable<WebHidNavigator['hid']>): void {
    this.detachHotplugListener();
    if (!hid.addEventListener) return;
    this.hidConnectListener = (ev) => {
      if (!this.activeSession || ev.device.vendorId !== XREAL_VID) return;
      setTimeout(() => {
        if (this.activeSession && performance.now() - this.lastImuAtMs > 500) {
          void this.recoverConnection();
        }
      }, 400);
    };
    hid.addEventListener('connect', this.hidConnectListener);
  }

  private detachHotplugListener(): void {
    const hid = getWebHid();
    if (hid?.removeEventListener && this.hidConnectListener) {
      hid.removeEventListener('connect', this.hidConnectListener);
    }
    this.hidConnectListener = null;
  }

  private closeUnusedAuxDevices(): void {
    if (!this.imuDevice || !this.mcuDevice) return;
    const keep = new Set<WebHidDevice>([this.imuDevice, this.mcuDevice]);
    const remaining: WebHidDevice[] = [];
    for (const dev of this.openedDevices) {
      if (keep.has(dev)) {
        remaining.push(dev);
      } else {
        const listener = this.reportListeners.get(dev);
        if (listener) {
          dev.removeEventListener('inputreport', listener);
          this.reportListeners.delete(dev);
        }
        if (dev.opened) {
          void dev.close().catch(() => undefined);
        }
      }
    }
    this.openedDevices = remaining;
  }

  private async closeDevicesOnly(): Promise<void> {
    for (const [dev, listener] of this.reportListeners.entries()) {
      dev.removeEventListener('inputreport', listener);
    }
    this.reportListeners.clear();

    const toClose = [...this.openedDevices];
    this.openedDevices = [];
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

  private handleInputReport(dev: WebHidDevice, ev: WebHidInputReportEvent): void {
    // 1. Identify MCU interface strictly via CRC-32 validated 0xfd control reply
    //    (prevents Air 2 Pro Aux counter interface whose byte[0] rolls over to 0xfd from hijacking MCU!)
    const mcuReply = parseMcuReply(ev.data);
    if (mcuReply) {
      if (
        mcuReply.cmdId === XREAL_MCU_CMD.GET_DISPLAY_MODE &&
        mcuReply.status === 0 &&
        mcuReply.payload.length >= 2
      ) {
        this.hardwareModeId = mcuReply.payload[1]!;
      }
      if (this.mcuDevice !== dev || mcuReply.cmdId === XREAL_MCU_CMD.GET_DISPLAY_MODE) {
        this.mcuDevice = dev;
        this.closeUnusedAuxDevices();
        this.callbacks.onInterfacesChanged?.({
          hasImu: this.imuDevice !== null,
          hasMcu: true,
          hardwareModeId: this.hardwareModeId,
        });
      }
      return;
    }

    // 2. Ignore non-IMU sibling devices once the real IMU device is locked
    if (this.imuDevice !== null && this.imuDevice !== dev) {
      return;
    }

    const sample = parseImuPacket(ev.data, this.prevTimestampNs, ev.reportId);
    if (!sample) return;

    if (this.imuDevice !== dev) {
      this.imuDevice = dev;
      this.closeUnusedAuxDevices();
      this.callbacks.onInterfacesChanged?.({
        hasImu: true,
        hasMcu: this.mcuDevice !== null || this.openedDevices.length >= 2,
      });
    }

    const now = performance.now();
    this.lastImuAtMs = now;
    this.prevTimestampNs = sample.timestampNs;

    // Map XREAL IMU axes (-x, +z, +y) to Three.js (+X right, +Y up, -Z forward)
    const mapped = mapXrealImuToThreeFrame(sample.gyroRadS, sample.accelMS2);
    const [gx, gy, gz] = mapped.gyroRadS;
    const [ax, ay, az] = mapped.accelMS2;
    this.ahrs.update(gx, gy, gz, ax, ay, az, sample.dtSec);

    this.ahrs.getRelativeQuaternion(this.scratchQuat);
    this.callbacks.onPose(this.scratchQuat);

    this.sampleCount++;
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
