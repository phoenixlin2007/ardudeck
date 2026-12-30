import { ipcMain, session, shell, systemPreferences } from 'electron';
import { IPC_CHANNELS } from '../../shared/ipc-channels.js';

// HID usage pages a flight controller can live on: Generic Desktop (sticks, pads) and Simulation (throttles, pedals).
const GENERIC_DESKTOP = 0x01;
const SIMULATION = 0x02;
const JOYSTICK = 0x04;
const GAMEPAD = 0x05;
const MULTI_AXIS = 0x08;
const CONSUMER_CONTROL = 0x000c;

// XREAL AR glasses (IMU + MCU vendor HID interfaces) and Steam virtual Xbox 360 gamepad on macOS.
const XREAL_VENDOR_ID = 0x3318;
const XBOX360_VENDOR_ID = 0x045e;
const XBOX360_GAMEPAD_PID = 0x028e;

function isOwnPage(origin: string): boolean {
  const dev = process.env['ELECTRON_RENDERER_URL'];
  return origin.startsWith('file://') || (!!dev && new URL(dev).origin === new URL(origin).origin);
}

interface HidCollection { usagePage?: number; usage?: number }

function isGameController(collections: HidCollection[] | undefined): boolean {
  return (collections ?? []).some((c) =>
    c.usagePage === SIMULATION
    || (c.usagePage === GENERIC_DESKTOP && (c.usage === JOYSTICK || c.usage === GAMEPAD || c.usage === MULTI_AXIS)));
}

/** Lets ArduDeck's own pages read controllers & XREAL AR glasses over WebHID without a browser chooser, and see which ones are on USB. */
let micIpcRegistered = false;

export function setupHidPermissions(): void {
  const ses = session.defaultSession;
  const selectedXrealIdsByFrame = new Map<string, Set<string>>();

  if (!micIpcRegistered) {
    micIpcRegistered = true;
    ipcMain.handle(IPC_CHANNELS.AI_ENSURE_MIC_PERMISSION, async () => {
      if (process.platform === 'darwin') {
        const status = systemPreferences.getMediaAccessStatus('microphone');
        console.log(`[AI Mic] macOS microphone access status: ${status}`);
        if (status === 'granted') {
          return { granted: true, status };
        }
        if (status === 'not-determined') {
          const granted = await systemPreferences.askForMediaAccess('microphone');
          console.log(`[AI Mic] macOS askForMediaAccess result: ${granted}`);
          return {
            granted,
            status: granted ? 'granted' : 'denied',
            canOpenSettings: !granted,
          };
        }
        return { granted: false, status, canOpenSettings: true };
      }
      return { granted: true, status: 'granted', canOpenSettings: process.platform === 'win32' };
    });

    ipcMain.handle(IPC_CHANNELS.AI_OPEN_MIC_SETTINGS, async () => {
      try {
        if (process.platform === 'darwin') {
          await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
          return true;
        }
        if (process.platform === 'win32') {
          await shell.openExternal('ms-settings:privacy-microphone');
          return true;
        }
        return false;
      } catch {
        return false;
      }
    });
  }

  // Allow microphone capture (audio-only `media` permission) for ArduDeck's
  // own pages so the AI Assistant push-to-talk voice feature works across
  // macOS, Windows, and Linux/SteamOS without silent rejection.
  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const origin = requestingOrigin || webContents?.getURL() || '';
    if (permission === 'media' && isOwnPage(origin)) {
      const mediaType = (details as { mediaType?: string } | undefined)?.mediaType;
      return !mediaType || mediaType === 'audio';
    }
    return true;
  });
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = details.requestingUrl || webContents?.getURL() || '';
    if (permission === 'media') {
      const mediaTypes = (details as { mediaTypes?: string[] } | undefined)?.mediaTypes;
      const audioOnly = !mediaTypes || mediaTypes.every((m) => m === 'audio');
      callback(isOwnPage(origin) && (audioOnly || mediaTypes.includes('video')));
      return;
    }
    callback(true);
  });

  ses.setDevicePermissionHandler((details) => details.deviceType === 'hid' || (details.deviceType === 'usb' && isOwnPage(details.origin)));
  ses.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();

    // 1. XREAL AR glasses expose multiple vendor HID interfaces (IMU + MCU + Consumer Control).
    // Prefer non-Consumer-Control interfaces and cycle per frame so consecutive requestDevice() calls open both IMU and MCU.
    const xrealAll = details.deviceList.filter((d) => d.vendorId === XREAL_VENDOR_ID);
    if (xrealAll.length > 0) {
      const nonConsumer = xrealAll.filter((d) => {
        const cols = (d as unknown as { collections?: HidCollection[] }).collections;
        if (!cols || cols.length === 0) return true;
        return !cols.every((c) => c.usagePage === CONSUMER_CONTROL);
      });
      const candidates = nonConsumer.length > 0 ? nonConsumer : xrealAll;
      const frameKey = details.frame ? `${details.frame.processId}:${details.frame.routingId}` : 'default';
      let seen = selectedXrealIdsByFrame.get(frameKey);
      if (!seen) {
        seen = new Set<string>();
        selectedXrealIdsByFrame.set(frameKey, seen);
      }
      let next = candidates.find((d) => !seen.has(d.deviceId));
      if (!next) {
        for (const d of candidates) seen.delete(d.deviceId);
        next = candidates[0]!;
      }
      seen.add(next.deviceId);
      callback(next.deviceId);
      return;
    }

    // 2. Game controllers (sticks, pads, throttles, pedals) and Steam virtual Xbox 360 gamepad.
    // Never a keyboard or mouse.
    const pick = details.deviceList.find((d) =>
      (d.vendorId === XBOX360_VENDOR_ID && d.productId === XBOX360_GAMEPAD_PID)
      || isGameController((d as { collections?: HidCollection[] }).collections));
    callback(pick?.deviceId ?? '');
  });
}
