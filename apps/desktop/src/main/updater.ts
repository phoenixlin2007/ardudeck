/**
 * Auto-Update Module
 *
 * Uses electron-updater for real in-app auto-updates:
 * check -> download with progress -> automatic restart to install.
 *
 * Also includes a GitHub Releases API fallback (native fetch) so newer
 * releases on phoenixlin2007/ardudeck are still detected when running
 * unsigned macOS builds, portable binaries, or dev builds.
 *
 * All state changes are pushed to the renderer via APP_UPDATE_STATUS.
 */

import { app, BrowserWindow } from 'electron';
import { execFile } from 'node:child_process';
import pkg from 'electron-updater';
const { autoUpdater } = pkg;
import { IPC_CHANNELS, type AppUpdateInfo } from '../shared/ipc-channels.js';
import { isNewerVersion, normalizeVersionTag } from './updater-version.js';

const GITHUB_OWNER = 'phoenixlin2007';
const GITHUB_REPO = 'ardudeck';
const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const GITHUB_RELEASE_TAG_URL = (tag: string) =>
  `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tag/${tag}`;

let mainWindow: BrowserWindow | null = null;
let canAutoUpdate = true;
let autoInstallOnDownloaded = false;
let fallbackFoundUpdate = false;

/**
 * Check if the app supports in-app auto-update on the current platform.
 * - macOS: requires valid code signature
 * - Linux: AppImage supports in-app replacement; other packages open release page
 * - Windows: NSIS supports in-app auto-update
 */
function checkCanAutoUpdate(): Promise<boolean> {
  if (!app.isPackaged) return Promise.resolve(false);
  if (process.platform === 'linux') {
    return Promise.resolve(Boolean(process.env['APPIMAGE']));
  }
  if (process.platform !== 'darwin') return Promise.resolve(true);

  return new Promise((resolve) => {
    const appPath = app.getPath('exe').replace(/\/Contents\/MacOS\/.*$/, '');
    execFile('codesign', ['--verify', '--deep', '--strict', appPath], (error) => {
      resolve(!error);
    });
  });
}

function sendStatus(info: Partial<AppUpdateInfo>) {
  const payload: AppUpdateInfo = {
    status: 'idle',
    currentVersion: app.getVersion(),
    canAutoUpdate,
    ...info,
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IPC_CHANNELS.APP_UPDATE_STATUS, payload);
  }
}

interface GitHubLatestRelease {
  tag_name?: string;
  name?: string;
  html_url?: string;
  published_at?: string;
}

async function checkGitHubReleasesFallback(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(GITHUB_RELEASES_API, {
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `ArduDeck/${app.getVersion()}`,
      },
    });
    if (!res.ok) return false;
    const data = (await res.json()) as GitHubLatestRelease;
    const tag = data.tag_name;
    if (!tag) return false;

    const latestVersion = normalizeVersionTag(tag);
    if (!isNewerVersion(latestVersion, app.getVersion())) {
      return false;
    }

    fallbackFoundUpdate = true;
    sendStatus({
      status: 'available',
      canAutoUpdate: false,
      latestVersion,
      releaseName: data.name || tag,
      releaseUrl: data.html_url || GITHUB_RELEASE_TAG_URL(tag),
      publishedAt: data.published_at || '',
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Initialize auto-updater. Must be called once after mainWindow is created.
 */
export async function initAutoUpdater(win: BrowserWindow): Promise<void> {
  mainWindow = win;
  canAutoUpdate = await checkCanAutoUpdate();

  if (app.isPackaged) {
    if (!canAutoUpdate) {
      console.log('[Updater] Auto-download disabled on this build (will open release page instead)');
    }

    autoUpdater.setFeedURL({
      provider: 'github',
      owner: GITHUB_OWNER,
      repo: GITHUB_REPO,
    });
    autoUpdater.allowPrerelease = true;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('checking-for-update', () => {
      fallbackFoundUpdate = false;
      sendStatus({ status: 'checking' });
    });

    autoUpdater.on('update-available', (info) => {
      const tag = info.version.startsWith('v') ? info.version : `v${info.version}`;
      sendStatus({
        status: 'available',
        latestVersion: info.version,
        releaseName: info.releaseName ?? tag,
        releaseUrl: GITHUB_RELEASE_TAG_URL(tag),
        publishedAt: info.releaseDate ?? '',
      });
    });

    autoUpdater.on('update-not-available', () => {
      void checkGitHubReleasesFallback().then((found) => {
        if (!found) sendStatus({ status: 'not-available' });
      });
    });

    autoUpdater.on('download-progress', (progress) => {
      sendStatus({
        status: 'downloading',
        downloadProgress: progress.percent,
        bytesDownloaded: progress.transferred,
        totalBytes: progress.total,
        downloadSpeed: progress.bytesPerSecond,
      });
    });

    autoUpdater.on('update-downloaded', (info) => {
      const tag = info.version.startsWith('v') ? info.version : `v${info.version}`;
      sendStatus({
        status: 'downloaded',
        latestVersion: info.version,
        releaseName: info.releaseName ?? tag,
        releaseUrl: GITHUB_RELEASE_TAG_URL(tag),
        publishedAt: info.releaseDate ?? '',
      });

      if (autoInstallOnDownloaded && canAutoUpdate) {
        autoInstallOnDownloaded = false;
        setTimeout(() => {
          autoUpdater.quitAndInstall();
        }, 800);
      }
    });

    autoUpdater.on('error', (err) => {
      void checkGitHubReleasesFallback().then((found) => {
        if (!found) {
          sendStatus({
            status: 'error',
            error: err.message,
          });
        }
      });
    });
  }

  // Auto-check 3s after launch so users get notified promptly
  setTimeout(() => {
    checkForUpdates();
  }, 3_000);
}

/**
 * Check for updates. Results arrive via APP_UPDATE_STATUS events.
 */
export function checkForUpdates(): void {
  fallbackFoundUpdate = false;
  if (!app.isPackaged) {
    sendStatus({ status: 'checking' });
    void checkGitHubReleasesFallback().then((found) => {
      if (!found) sendStatus({ status: 'not-available' });
    });
    return;
  }
  autoUpdater.checkForUpdates().catch(() => {
    // Error already handled by 'error' event + GitHub fallback
  });
}

/**
 * Start downloading the available update and auto-install once finished.
 */
export function downloadUpdate(): void {
  if (!app.isPackaged || !canAutoUpdate || fallbackFoundUpdate) return;
  autoInstallOnDownloaded = true;
  autoUpdater.downloadUpdate().catch(() => {
    autoInstallOnDownloaded = false;
    // Error already handled by 'error' event
  });
}

/**
 * Quit and install the downloaded update.
 */
export function installUpdate(): void {
  if (!app.isPackaged || !canAutoUpdate) return;
  autoUpdater.quitAndInstall();
}
