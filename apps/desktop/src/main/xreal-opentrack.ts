/**
 * OpenTrack UDP receiver (default port 4242) for XREAL Air 2 Pro / generic
 * 3DoF/6DoF head trackers.
 *
 * OpenTrack UDP protocol: 6 little-endian IEEE-754 float64 values (48 bytes):
 *   [x, y, z, yawDeg, pitchDeg, rollDeg]
 *
 * Broadcasts throttled poses (up to ~120 Hz) to every BrowserWindow (including
 * detached fullscreen AR SimWorld windows) via window-manager.broadcast().
 */

import dgram from 'node:dgram';
import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '../shared/ipc-channels.js';
import type { XrealOpenTrackPose, XrealOpenTrackStatus } from '../shared/xreal-types.js';
import { broadcast } from './window-manager.js';

const DEFAULT_OPENTRACK_PORT = 4242;
const MIN_BROADCAST_INTERVAL_MS = 8; // ~125 Hz cap

let socket: dgram.Socket | null = null;
let currentPort = DEFAULT_OPENTRACK_PORT;
let lastBroadcastMs = 0;

export function parseOpenTrackPacket(buf: Buffer): XrealOpenTrackPose | null {
  if (buf.length < 48) return null;
  const x = buf.readDoubleLE(0);
  const y = buf.readDoubleLE(8);
  const z = buf.readDoubleLE(16);
  const yawDeg = buf.readDoubleLE(24);
  const pitchDeg = buf.readDoubleLE(32);
  const rollDeg = buf.readDoubleLE(40);
  if (
    !Number.isFinite(yawDeg) ||
    !Number.isFinite(pitchDeg) ||
    !Number.isFinite(rollDeg)
  ) {
    return null;
  }
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    z: Number.isFinite(z) ? z : 0,
    yawDeg,
    pitchDeg,
    rollDeg,
    timestampMs: Date.now(),
  };
}

export async function startXrealOpenTrack(port = DEFAULT_OPENTRACK_PORT): Promise<XrealOpenTrackStatus> {
  await stopXrealOpenTrack();

  const targetPort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_OPENTRACK_PORT;

  return new Promise<XrealOpenTrackStatus>((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let settled = false;

    sock.on('error', (err) => {
      console.warn('[XREAL OpenTrack] UDP socket error:', err.message);
      if (!settled) {
        settled = true;
        try {
          sock.close();
        } catch {
          // ignore
        }
        if (socket === sock) socket = null;
        resolve({ running: false, port: targetPort, error: err.message });
      }
    });

    sock.on('message', (msg) => {
      const now = Date.now();
      if (now - lastBroadcastMs < MIN_BROADCAST_INTERVAL_MS) return;
      const pose = parseOpenTrackPacket(msg);
      if (!pose) return;
      lastBroadcastMs = now;
      broadcast(IPC_CHANNELS.XREAL_HEAD_POSE, pose);
    });

    sock.bind(targetPort, '127.0.0.1', () => {
      if (settled) return;
      settled = true;
      socket = sock;
      currentPort = targetPort;
      console.log(`[XREAL OpenTrack] Listening on udp://127.0.0.1:${targetPort}`);
      resolve({ running: true, port: targetPort });
    });
  });
}

export async function stopXrealOpenTrack(): Promise<XrealOpenTrackStatus> {
  const sock = socket;
  socket = null;
  if (!sock) {
    return { running: false, port: currentPort };
  }
  return new Promise<XrealOpenTrackStatus>((resolve) => {
    try {
      sock.close(() => resolve({ running: false, port: currentPort }));
    } catch {
      resolve({ running: false, port: currentPort });
    }
  });
}

export function setupXrealOpenTrackIpc(): void {
  ipcMain.handle(IPC_CHANNELS.XREAL_OPENTRACK_START, async (_event, port?: number) => {
    return startXrealOpenTrack(port);
  });
  ipcMain.handle(IPC_CHANNELS.XREAL_OPENTRACK_STOP, async () => {
    return stopXrealOpenTrack();
  });
}
