/**
 * LAN HTTP + WebSocket Companion Server for Touch Mission Navigation.
 *
 * Allows an iPad / phone / tablet on the same Wi-Fi to open
 * `http://<host-ip>:14580` in Safari/Chrome and directly view live telemetry,
 * edit waypoints (freehand draw, tap, drag), and upload/download missions
 * through the host ArduDeck Electron instance.
 */
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ipcMain, type BrowserWindow } from 'electron';
import Store from 'electron-store';
import { WebSocketServer, WebSocket } from 'ws';
import { IPC_CHANNELS } from '../shared/ipc-channels.js';
import {
  parseTouchLanCommand,
  TOUCH_LAN_DEFAULT_PORT,
  TOUCH_LAN_WS_PATH,
  type TouchLanHostState,
  type TouchLanResult,
  type TouchLanStatus,
} from '../shared/touch-lan-types.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.map': 'application/json',
};

interface TouchLanPrefs {
  enabled: boolean;
  port: number;
}

const prefs = new Store<TouchLanPrefs>({
  name: 'touch-lan',
  defaults: {
    enabled: true,
    port: TOUCH_LAN_DEFAULT_PORT,
  },
});

let hostWindow: BrowserWindow | null = null;
let httpServer: http.Server | null = null;
let wss: WebSocketServer | null = null;
let activePort = TOUCH_LAN_DEFAULT_PORT;
let lastError: string | undefined;
let lastStateJson: string | null = null;
let ipcRegistered = false;

function ipv4Priority(ip: string): number {
  if (ip.startsWith('192.168.')) return 0;
  if (ip.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return 2;
  if (ip.startsWith('169.254.')) return 9; // link-local last
  return 5;
}

export function getLanIpv4Addresses(): string[] {
  const ifaces = networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal && !ips.includes(info.address)) {
        ips.push(info.address);
      }
    }
  }
  ips.sort((a, b) => ipv4Priority(a) - ipv4Priority(b));
  const nonLinkLocal = ips.filter((ip) => !ip.startsWith('169.254.'));
  return nonLinkLocal.length > 0 ? nonLinkLocal : ips;
}

export function getTouchLanStatus(): TouchLanStatus {
  const running = Boolean(httpServer && httpServer.listening);
  const ips = getLanIpv4Addresses();
  const urls = running
    ? (ips.length > 0 ? ips.map((ip) => `http://${ip}:${activePort}`) : [`http://localhost:${activePort}`])
    : [];
  let clientCount = 0;
  if (wss) {
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) clientCount++;
    }
  }
  return {
    running,
    enabled: prefs.get('enabled', true),
    port: activePort,
    urls,
    clientCount,
    ...(lastError ? { error: lastError } : {}),
  };
}

function broadcastStatusToHost(): void {
  if (!hostWindow || hostWindow.isDestroyed()) return;
  try {
    hostWindow.webContents.send(IPC_CHANNELS.TOUCH_LAN_STATUS, getTouchLanStatus());
  } catch {
    // Window closing
  }
}

function broadcastToClients(payload: string): void {
  if (!wss) return;
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

function resolveRendererDir(): string {
  // Packaged & built output: out/main/index.js -> out/renderer/
  return resolve(__dirname, '../renderer');
}

function handleDevProxy(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  devTargetUrl: string,
): void {
  const target = new URL(req.url || '/', devTargetUrl);
  const proxyReq = http.request(
    {
      hostname: target.hostname,
      port: target.port || 80,
      path: `${target.pathname}${target.search}`,
      method: req.method,
      headers: {
        ...req.headers,
        host: target.host,
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('Renderer dev server unavailable'); // i18n-exempt
  });
  req.pipe(proxyReq);
}

function handleStaticRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  rendererDir: string,
): void {
  const reqUrl = new URL(req.url || '/', 'http://localhost');
  let relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
  if (!relPath) relPath = 'index.html';

  let filePath = resolve(rendererDir, relPath);
  if (!filePath.startsWith(rendererDir)) {
    res.writeHead(403);
    res.end('Forbidden'); // i18n-exempt
    return;
  }

  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    // SPA fallback for route requests; return 404 for missing asset files
    if (extname(relPath)) {
      res.writeHead(404);
      res.end('Not found'); // i18n-exempt
      return;
    }
    filePath = join(rendererDir, 'index.html');
  }

  if (!existsSync(filePath)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Renderer bundle not built yet'); // i18n-exempt
    return;
  }

  const ext = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  try {
    const body = readFileSync(filePath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(body);
  } catch {
    res.writeHead(500);
    res.end('Read error'); // i18n-exempt
  }
}

async function listenWithFallback(server: http.Server, startPort: number): Promise<number> {
  const maxAttempts = 10;
  for (let offset = 0; offset < maxAttempts; offset++) {
    const port = startPort + offset;
    try {
      await new Promise<void>((resolveOk, rejectErr) => {
        const onError = (err: NodeJS.ErrnoException) => {
          server.off('listening', onListening);
          rejectErr(err);
        };
        const onListening = () => {
          server.off('error', onError);
          resolveOk();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '0.0.0.0');
      });
      return port;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EADDRINUSE' || offset === maxAttempts - 1) {
        throw err;
      }
    }
  }
  throw new Error('No available port for Touch LAN server'); // i18n-exempt
}

export async function startTouchLanServer(preferredPort?: number): Promise<TouchLanStatus> {
  if (httpServer && httpServer.listening) {
    return getTouchLanStatus();
  }

  lastError = undefined;
  const rendererDir = resolveRendererDir();
  const devUrl = process.env['ELECTRON_RENDERER_URL'];

  const server = http.createServer((req, res) => {
    if (req.url === '/api/touch-lan/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, clients: getTouchLanStatus().clientCount }));
      return;
    }
    if (devUrl) {
      handleDevProxy(req, res, devUrl);
    } else {
      handleStaticRequest(req, res, rendererDir);
    }
  });

  const wsServer = new WebSocketServer({ noServer: true });

  wsServer.on('connection', (socket) => {
    if (lastStateJson) {
      try {
        socket.send(lastStateJson);
      } catch {
        // Ignore transient write error
      }
    }
    broadcastStatusToHost();

    socket.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      const cmd = parseTouchLanCommand(text);
      if (!cmd) return;
      if (hostWindow && !hostWindow.isDestroyed()) {
        try {
          hostWindow.webContents.send(IPC_CHANNELS.TOUCH_LAN_COMMAND, cmd);
        } catch {
          // Host window shutting down
        }
      }
    });

    socket.on('close', () => {
      broadcastStatusToHost();
    });

    socket.on('error', () => {
      broadcastStatusToHost();
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    if (pathname === TOUCH_LAN_WS_PATH) {
      wsServer.handleUpgrade(req, socket, head, (ws) => {
        wsServer.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  });

  try {
    const startPort = preferredPort ?? prefs.get('port', TOUCH_LAN_DEFAULT_PORT);
    activePort = await listenWithFallback(server, startPort);
    httpServer = server;
    wss = wsServer;
    prefs.set('enabled', true);
    console.log(`[TouchLAN] Listening on http://0.0.0.0:${activePort}`);
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    try {
      wsServer.close();
      server.close();
    } catch {
      // Ignore cleanup errors
    }
    console.error('[TouchLAN] Failed to start server:', lastError);
  }

  const status = getTouchLanStatus();
  broadcastStatusToHost();
  return status;
}

export async function stopTouchLanServer(persistDisabled = false): Promise<TouchLanStatus> {
  if (persistDisabled) {
    prefs.set('enabled', false);
  }
  const currentWss = wss;
  const currentHttp = httpServer;
  wss = null;
  httpServer = null;

  if (currentWss) {
    for (const client of currentWss.clients) {
      try {
        client.terminate();
      } catch {
        // Ignore
      }
    }
    await new Promise<void>((r) => currentWss.close(() => r()));
  }

  if (currentHttp) {
    await new Promise<void>((r) => currentHttp.close(() => r()));
  }

  const status = getTouchLanStatus();
  broadcastStatusToHost();
  return status;
}

export function setupTouchLanServer(mainWindow: BrowserWindow): void {
  hostWindow = mainWindow;

  if (!ipcRegistered) {
    ipcRegistered = true;

    ipcMain.handle(IPC_CHANNELS.TOUCH_LAN_GET_STATUS, async () => getTouchLanStatus());

    ipcMain.handle(IPC_CHANNELS.TOUCH_LAN_START, async (_event, port?: number) => {
      return startTouchLanServer(port);
    });

    ipcMain.handle(IPC_CHANNELS.TOUCH_LAN_STOP, async () => {
      return stopTouchLanServer(true);
    });

    ipcMain.on(IPC_CHANNELS.TOUCH_LAN_PUSH_STATE, (_event, state: TouchLanHostState) => {
      try {
        const json = JSON.stringify(state);
        lastStateJson = json;
        broadcastToClients(json);
      } catch {
        // Ignore non-serializable payload
      }
    });

    ipcMain.on(IPC_CHANNELS.TOUCH_LAN_PUSH_RESULT, (_event, result: TouchLanResult) => {
      try {
        broadcastToClients(JSON.stringify(result));
      } catch {
        // Ignore
      }
    });
  }

  if (prefs.get('enabled', true)) {
    void startTouchLanServer();
  }
}
