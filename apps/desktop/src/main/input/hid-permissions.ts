import { session } from 'electron';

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
export function setupHidPermissions(): void {
  const ses = session.defaultSession;
  const selectedXrealIdsByFrame = new Map<string, Set<string>>();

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
