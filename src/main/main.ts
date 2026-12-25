import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BaseWindow, ipcMain, Menu, session, WebContentsView } from 'electron';
import { TabMode } from '../shared/types';
import { SearchEngine } from '../shared/url';
import { PrivacyShield } from './privacy';
import { ResourceMonitor } from './resources';
import {
  assertTrustedIpc,
  enableGlobalSecurity,
  hardenSession,
  installWebContentsGuards,
  shellPreferences,
} from './security';
import { SettingsStore } from './settings';
import { TabManager } from './tabs';

const CHROME_HEIGHT = 86; // 34px tab strip + 52px navigation bar
const STATUS_HEIGHT = 26; // bottom status bar (RAM, sleep, shield stats)

// Must run before app is ready so Chromium sandboxes all renderer processes.
enableGlobalSecurity(app);

const appRoot = app.getAppPath();
const shellHtmlPath = path.join(appRoot, 'src/renderer/index.html');
const homeHtmlPath = path.join(appRoot, 'src/renderer/home.html');
const trackersPath = path.join(appRoot, 'data/trackers.txt');
const shellUrl = pathToFileURL(shellHtmlPath).href;
const preloadPath = path.resolve(__dirname, '../preload/preload.js');

let mainWindow: BaseWindow | null = null;
let shellView: WebContentsView | null = null;
let tabManager: TabManager | null = null;
let settings: SettingsStore | null = null;
let shield: PrivacyShield | null = null;
let resources: ResourceMonitor | null = null;

function getContentRect(): Electron.Rectangle {
  if (!mainWindow) return { x: 0, y: CHROME_HEIGHT, width: 1280, height: 708 };
  const { width, height } = mainWindow.getContentBounds();
  return {
    x: 0,
    y: CHROME_HEIGHT,
    width,
    height: Math.max(0, height - CHROME_HEIGHT - STATUS_HEIGHT),
  };
}

function pushState(): void {
  if (!shellView || shellView.webContents.isDestroyed() || !tabManager) return;
  shellView.webContents.send('tabs:updated', tabManager.getState());
}

function layout(): void {
  if (!mainWindow || !shellView) return;
  const { width, height } = mainWindow.getContentBounds();
  // Shell fills the entire window underneath; the active web tab sits in the middle rectangle.
  shellView.setBounds({ x: 0, y: 0, width, height });
  tabManager?.layout();
}

function isTabMode(val: unknown): val is TabMode {
  return val === 'normal' || val === 'private';
}

function isSearchEngine(val: unknown): val is SearchEngine {
  return val === 'brave' || val === 'duckduckgo' || val === 'google';
}

function registerIpc(): void {
  ipcMain.handle('tabs:create', (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    const mode: TabMode = isTabMode(obj.mode) ? obj.mode : 'normal';
    const url = typeof obj.url === 'string' ? obj.url : undefined;
    return tabManager?.create(url, mode) ?? '';
  });

  ipcMain.handle('tabs:activate', (event, id: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof id !== 'string') throw new Error('Expected tab id string');
    tabManager?.activate(id);
  });

  ipcMain.handle('tabs:close', (event, id: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof id !== 'string') throw new Error('Expected tab id string');
    tabManager?.close(id);
  });

  ipcMain.handle('nav:go', (event, rawInput: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof rawInput !== 'string') throw new Error('Expected string URL or query');
    tabManager?.navigate(rawInput);
  });

  ipcMain.handle('nav:back', (event) => {
    assertTrustedIpc(event, shellUrl);
    tabManager?.back();
  });

  ipcMain.handle('nav:forward', (event) => {
    assertTrustedIpc(event, shellUrl);
    tabManager?.forward();
  });

  ipcMain.handle('nav:reload', (event) => {
    assertTrustedIpc(event, shellUrl);
    tabManager?.reload();
  });

  ipcMain.handle('nav:set-engine', (event, engine: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (!isSearchEngine(engine)) throw new Error('Expected valid search engine');
    settings?.update({ searchEngine: engine });
    tabManager?.setSearchEngine(engine);
  });

  ipcMain.handle('privacy:toggle-shield', (event) => {
    assertTrustedIpc(event, shellUrl);
    if (!shield) return;
    const next = !shield.isEnabled();
    shield.setEnabled(next);
    settings?.update({ shieldEnabled: next });
    pushState();
  });

  ipcMain.handle('resources:set-sleep', (event, minutes: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) {
      throw new Error('Expected non-negative number of minutes');
    }
    settings?.update({ sleepMinutes: minutes });
    resources?.setSleepMinutes(minutes);
  });

  ipcMain.handle('tabs:state', (event) => {
    assertTrustedIpc(event, shellUrl);
    return tabManager?.getState() ?? {
      tabs: [],
      activeTabId: null,
      searchEngine: 'brave',
      shieldEnabled: true,
      totalBlocked: 0,
      resources: { totalRamMb: 0, savedRamMb: 0, sleepingCount: 0, sleepMinutes: 10 },
    };
  });
}

function installMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Tab',
          accelerator: 'CmdOrCtrl+T',
          click: () => tabManager?.create(undefined, 'normal'),
        },
        {
          label: 'New Private Tab',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => tabManager?.create(undefined, 'private'),
        },
        {
          label: 'Close Tab',
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            const activeId = tabManager?.getActiveTabId();
            if (activeId) tabManager?.close(activeId);
          },
        },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'Navigation',
      submenu: [
        {
          label: 'Focus Address Bar',
          accelerator: 'CmdOrCtrl+L',
          click: () => shellView?.webContents.send('ui:focus-url'),
        },
        {
          label: 'Reload Tab',
          accelerator: 'CmdOrCtrl+R',
          click: () => tabManager?.reload(),
        },
        {
          label: 'Back',
          accelerator: 'CmdOrCtrl+[',
          click: () => tabManager?.back(),
        },
        {
          label: 'Forward',
          accelerator: 'CmdOrCtrl+]',
          click: () => tabManager?.forward(),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createBrowserWindow(): Promise<void> {
  const appName = app.getName();
  settings = new SettingsStore();
  const saved = settings.getAll();

  shield = new PrivacyShield(trackersPath, (wcId) => {
    tabManager?.incrementBlockedCount(wcId);
  });
  shield.setEnabled(saved.shieldEnabled);

  hardenSession(session.defaultSession, true, appName);

  installWebContentsGuards(
    app,
    shellUrl,
    (wcId) => tabManager?.findTabByWebContentsId(wcId).partition ?? 'persist:main',
    (popupUrl, sourceWcId) => {
      const { mode } = tabManager?.findTabByWebContentsId(sourceWcId) ?? { mode: 'normal' as TabMode };
      tabManager?.create(popupUrl, mode);
    }
  );

  mainWindow = new BaseWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 500,
    title: 'Glance',
  });

  shellView = new WebContentsView({ webPreferences: shellPreferences(preloadPath) });
  mainWindow.contentView.addChildView(shellView);
  mainWindow.on('resize', layout);

  tabManager = new TabManager(
    mainWindow,
    appName,
    homeHtmlPath,
    saved.searchEngine,
    shield,
    getContentRect,
    pushState,
    (closedId) => resources?.clearSavedForTab(closedId)
  );

  resources = new ResourceMonitor(
    saved.sleepMinutes,
    () => tabManager?.getSleepCandidates() ?? [],
    (id) => tabManager?.sleep(id),
    pushState
  );
  tabManager.setResourceSummaryProvider(() => resources!.getSummary());

  layout();
  await shellView.webContents.loadFile(shellHtmlPath);
  tabManager.create(undefined, 'normal');
  resources.start();
}

app.whenReady().then(async () => {
  registerIpc();
  installMenu();
  await createBrowserWindow();
});

app.on('window-all-closed', () => {
  resources?.stop();
  if (process.platform !== 'darwin') app.quit();
});
