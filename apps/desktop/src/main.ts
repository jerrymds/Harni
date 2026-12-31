import { app, BrowserWindow, dialog, Menu, Notification, session, shell, type Event } from 'electron';
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AppInstance } from '@harni/server/dist/types/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let serverApp: AppInstance | null = null;
let mainWindow: BrowserWindow | null = null;
let desktopAuthToken = '';

const SERVER_PORT = 3001;

type DesktopLocale = 'en' | 'zh-TW' | 'zh-CN';

function resolveDesktopLocale(rawLocale?: string): DesktopLocale {
  const normalized = (rawLocale || '').trim().replace(/_/g, '-').toLowerCase();
  if (
    normalized === 'zh-tw' ||
    normalized === 'zh-hk' ||
    normalized === 'zh-mo' ||
    normalized === 'zh-hant' ||
    normalized.startsWith('zh-hant-')
  ) {
    return 'zh-TW';
  }
  if (
    normalized === 'zh-cn' ||
    normalized === 'zh-sg' ||
    normalized === 'zh-hans' ||
    normalized.startsWith('zh-hans-') ||
    normalized === 'zh'
  ) {
    return 'zh-CN';
  }
  return 'en';
}

const DESKTOP_ERROR_MESSAGES: Record<
  DesktopLocale,
  {
    title: string;
    portInUse: (port: number, errMsg: string) => string;
    generic: (errMsg: string) => string;
  }
> = {
  en: {
    title: 'Harni Failed to Start',
    portInUse: (port, errMsg) =>
      `Local port ${port} is already in use by another application. Please close it and restart Harni.\n\n(${errMsg})`,
    generic: (errMsg) => `An error occurred while starting the application:\n\n${errMsg}`,
  },
  'zh-TW': {
    title: 'Harni 啟動失敗',
    portInUse: (port, errMsg) =>
      `本機埠號 ${port} 已被其他程式佔用，請關閉佔用該埠號的程式後再重新啟動 Harni。\n\n(${errMsg})`,
    generic: (errMsg) => `應用程式啟動時發生錯誤：\n\n${errMsg}`,
  },
  'zh-CN': {
    title: 'Harni 启动失败',
    portInUse: (port, errMsg) =>
      `本地端口 ${port} 已被其他程序占用，请关闭占用该端口的程序后再重新启动 Harni。\n\n(${errMsg})`,
    generic: (errMsg) => `应用程序启动时发生错误：\n\n${errMsg}`,
  },
};

function resolveStaticDir(): string {
  // Packaged build: web dist is copied into resources/web-dist
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'web-dist');
  }
  // Development: serve the freshly built web frontend from the monorepo
  return path.resolve(__dirname, '../../web/dist');
}

/**
 * Default workspace for a fresh install.
 *
 * The user's home directory must not be used directly: scanning and watching
 * it indexes millions of unrelated files (AppData, caches, other projects),
 * which is what made the desktop shell balloon to gigabytes of memory. A
 * dedicated, initially empty folder keeps startup cheap; users add their real
 * project folders from the UI.
 */
function resolveDefaultWorkspace(): string {
  if (process.env.WORKSPACE_ROOT) {
    return process.env.WORKSPACE_ROOT;
  }
  const dir = path.join(app.getPath('home'), 'Harni');
  try {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return app.getPath('home');
  }
}

function resolveAppIcon(): string | undefined {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.resolve(__dirname, '../build/icon.png');
  return fs.existsSync(iconPath) ? iconPath : undefined;
}

function createWindow(url: string): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'Harni',
    icon: resolveAppIcon(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // 完全移除視窗頂部的應用程式選單列 (File, Edit, View, Window, Help)
  mainWindow.removeMenu();

  // Open external links (OAuth flows, docs) in the default browser (http/https only)
  mainWindow.webContents.setWindowOpenHandler(({ url: target }: { url: string }) => {
    try {
      const parsed = new URL(target);
      const isLocalBackend =
        parsed.protocol === 'http:' &&
        parsed.port === String(SERVER_PORT) &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
      if (
        isLocalBackend &&
        desktopAuthToken &&
        (parsed.pathname === '/auth/google/login' || parsed.pathname === '/api/auth/google/login')
      ) {
        parsed.searchParams.set('format', 'json');
        void fetch(parsed.toString(), {
          signal: AbortSignal.timeout(10_000),
          headers: {
            Authorization: `Bearer ${desktopAuthToken}`,
            'X-Auth-Token': desktopAuthToken,
          },
        })
          .then(async (res) => {
            if (!res.ok) return;
            const data = (await res.json()) as { url?: unknown };
            if (typeof data.url === 'string') {
              const oauthUrl = new URL(data.url);
              if (oauthUrl.protocol === 'https:' || oauthUrl.protocol === 'http:') {
                void shell.openExternal(oauthUrl.toString());
              }
            }
          })
          .catch(() => {
            // Ignore failed OAuth URL resolution
          });
        return { action: 'deny' };
      }
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        void shell.openExternal(parsed.toString());
      }
    } catch {
      // Ignore invalid URLs
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event: Event, targetUrl: string) => {
    try {
      const parsed = new URL(targetUrl);
      const isAllowedOrigin =
        parsed.protocol === 'http:' &&
        parsed.port === String(SERVER_PORT) &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
      if (!isAllowedOrigin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('will-attach-webview', (event: Event) => {
    event.preventDefault();
  });

  void mainWindow.loadURL(url);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function startBackend(): Promise<void> {
  process.env.HARNI_STATIC_DIR = resolveStaticDir();
  // Database: Use ~/.harni/harni.db by default to share data with Web version
  const targetDbPath = process.env.HARNI_DB_PATH || path.join(app.getPath('home'), '.harni', 'harni.db');
  const legacyDesktopDb = path.join(app.getPath('userData'), 'harni.db');
  if (!fs.existsSync(targetDbPath) && fs.existsSync(legacyDesktopDb)) {
    try {
      fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });
      fs.copyFileSync(legacyDesktopDb, targetDbPath);
      console.log(`[Desktop] Migrated legacy database from ${legacyDesktopDb} to ${targetDbPath}`);
    } catch (err) {
      console.warn(`[Desktop] Failed to migrate database from userData:`, err);
    }
  }
  process.env.HARNI_DB_PATH = targetDbPath;
  process.env.PORT = String(SERVER_PORT);
  process.env.HOST = '127.0.0.1';
  // Keep the file watcher bounded: the default workspace is the user home,
  // which can contain millions of files. A depth cap makes memory usage flat.
  process.env.HARNI_WATCH_DEPTH = process.env.HARNI_WATCH_DEPTH || '2';
  process.env.HARNI_WATCH_MAX_ENTRIES = process.env.HARNI_WATCH_MAX_ENTRIES || '3000';
  // Default workspace: dedicated empty folder (see resolveDefaultWorkspace)
  process.env.WORKSPACE_ROOT = resolveDefaultWorkspace();

  // Generate an ephemeral per-launch auth token so arbitrary local browser tabs cannot call the backend.
  desktopAuthToken =
    process.env.AUTH_TOKEN ||
    process.env.HARNI_AUTH_TOKEN ||
    crypto.randomBytes(32).toString('hex');

  session.defaultSession.webRequest.onBeforeSendHeaders(
    {
      urls: [
        `http://127.0.0.1:${SERVER_PORT}/*`,
        `http://localhost:${SERVER_PORT}/*`,
        `ws://127.0.0.1:${SERVER_PORT}/*`,
        `ws://localhost:${SERVER_PORT}/*`,
      ],
    },
    (details, callback) => {
      const originHeader = details.requestHeaders?.Origin ?? details.requestHeaders?.origin;
      const isSubframe = Boolean(details.frame && details.frame.parent !== null);
      const isOpaqueOrigin =
        typeof originHeader === 'string' && originHeader.trim().toLowerCase() === 'null';
      if (isSubframe || isOpaqueOrigin) {
        callback({ requestHeaders: details.requestHeaders });
        return;
      }
      callback({
        requestHeaders: {
          ...details.requestHeaders,
          Authorization: `Bearer ${desktopAuthToken}`,
          'X-Auth-Token': desktopAuthToken,
        },
      });
    },
  );

  // Import createApp directly so the backend runs inside the Electron main process
  const { createApp } = await import('@harni/server/dist/server.js');
  serverApp = createApp({
    port: SERVER_PORT,
    host: '127.0.0.1',
    authToken: desktopAuthToken,
  });
  serverApp.automationService.on(
    'automation:notification',
    (payload: {
      notification?: {
        title?: string;
        body?: string;
        severity?: 'info' | 'warning' | 'critical';
      };
      desktopEnabled?: boolean;
    }) => {
      if (!payload?.desktopEnabled || !payload.notification?.title) return;
      if (!Notification.isSupported()) return;
      try {
        const osNotif = new Notification({
          title: payload.notification.title,
          body: payload.notification.body || '',
          urgency: payload.notification.severity === 'critical' ? 'critical' : 'normal',
          icon: resolveAppIcon(),
        });
        osNotif.on('click', () => {
          if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
        });
        osNotif.show();
      } catch {
        // Non-fatal: OS notification failure must not crash desktop shell
      }
    },
  );
  await serverApp.start();
}

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      // 全域關閉 Electron 預設選單列
      Menu.setApplicationMenu(null);
      await startBackend();
      createWindow(`http://127.0.0.1:${SERVER_PORT}`);
    } catch (err) {
      console.error('[Harni Desktop] Failed to start:', err);
      const errMsg = err instanceof Error ? err.message : String(err);
      const isPortInUse =
        (err as NodeJS.ErrnoException | undefined)?.code === 'EADDRINUSE' ||
        errMsg.includes('EADDRINUSE');
      const locale = resolveDesktopLocale(app.getLocale());
      const messages = DESKTOP_ERROR_MESSAGES[locale];
      const detail = isPortInUse
        ? messages.portInUse(SERVER_PORT, errMsg)
        : messages.generic(errMsg);
      dialog.showErrorBox(messages.title, detail);
      app.quit();
    }
  });
}

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', async (event: Event) => {
  if (serverApp) {
    event.preventDefault();
    const closing = serverApp;
    serverApp = null;
    try {
      await closing.stop();
    } finally {
      app.quit();
    }
  }
});
