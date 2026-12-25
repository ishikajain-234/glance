import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BaseWindow, ipcMain, Menu, session, WebContentsView } from 'electron';
import { TabMode } from '../shared/types';
import { SearchEngine } from '../shared/url';
import {
  assertTrustedIpc,
  enableGlobalSecurity,
  hardenSession,
  installWebContentsGuards,
  shellPreferences,
} from './security';
import { TabManager } from './tabs';

const CHROME_HEIGHT = 86; // 34px tab strip + 52px navigation bar

// Must run before app is ready so Chromium sandboxes all renderer processes.
enableGlobalSecurity(app);

const shellHtmlPath = path.join(app.getAppPath(), 'src/renderer/index.html');
const homeHtmlPath = path.join(app.getAppPath(), 'src/renderer/home.html');
const shellUrl = pathToFileURL(shellHtmlPath).href;
const preloadPath = path.resolve(__dirname, '../preload/preload.js');

let mainWindow: BaseWindow | null = null;
let shellView: WebContentsView | null = null;
let tabManager: TabManager | null = null;

function getContentRect(): Electron.Rectangle {
  if (!mainWindow) return { x: 0, y: CHROME_HEIGHT, width: 1280, height: 734 };
  const { width, height } = mainWindow.getContentBounds();
  return {
    x: 0,
    y: CHROME_HEIGHT,
    width,
    height: Math.max(0, height - CHROME_HEIGHT),
  };
}

function pushState(): void {
  if (!shellView || shellView.webContents.isDestroyed() || !tabManager) return;
  shellView.webContents.send('tabs:updated', tabManager.getState());
}

function layout(): void {
  if (!mainWindow || !shellView) return;
  const { width } = mainWindow.getContentBounds();
  shellView.setBounds({ x: 0, y: 0, width, height: CHROME_HEIGHT });
  tabManager?.layout();
}

function isTabMode(val: unknown): val is TabMode {
  return val === 'normal' || val === 'private';
}

function isSearchEngine(val: unknown): val is SearchEngine {
  return val === 'duckduckgo' || val === 'google';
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
    tabManager?.setSearchEngine(engine);
  });

  ipcMain.handle('tabs:state', (event) => {
    assertTrustedIpc(event, shellUrl);
    return tabManager?.getState() ?? { tabs: [], activeTabId: null, searchEngine: 'duckduckgo' };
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
  hardenSession(session.defaultSession, true, appName);

  installWebContentsGuards(
    app,
    shellUrl,
    (wcId) => tabManager?.findTabByWebContentsId(wcId).partition ?? 'persist:main',
    (popupUrl, sourceWcId) => {
      // Inherit tab mode so popups inside a Private Tab never leak into normal storage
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

  tabManager = new TabManager(mainWindow, appName, homeHtmlPath, getContentRect, pushState);
  layout();

  await shellView.webContents.loadFile(shellHtmlPath);
  tabManager.create(undefined, 'normal');
}

app.whenReady().then(async () => {
  registerIpc();
  installMenu();
  await createBrowserWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
