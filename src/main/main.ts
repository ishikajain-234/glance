import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BaseWindow, ipcMain, session, WebContentsView } from 'electron';
import { toUrl } from '../shared/url';
import {
  assertTrustedIpc,
  enableGlobalSecurity,
  hardenSession,
  installWebContentsGuards,
  shellPreferences,
  webTabPreferences,
} from './security';

const TOOLBAR_HEIGHT = 52;
const INITIAL_URL = 'https://duckduckgo.com/';

// Must run before app is ready so Chromium sandboxes all renderer processes.
enableGlobalSecurity(app);

const shellHtmlPath = path.resolve(__dirname, '../../src/renderer/index.html');
const shellUrl = pathToFileURL(shellHtmlPath).href;
const preloadPath = path.resolve(__dirname, '../preload/preload.js');

let mainWindow: BaseWindow | null = null;
let shellView: WebContentsView | null = null;
let pageView: WebContentsView | null = null;

function getNavState() {
  const wc = pageView?.webContents;
  return {
    url: wc?.getURL() || INITIAL_URL,
    title: wc?.getTitle() || 'Glance',
    canGoBack: wc ? wc.navigationHistory.canGoBack() : false,
    canGoForward: wc ? wc.navigationHistory.canGoForward() : false,
    isLoading: wc ? wc.isLoading() : false,
  };
}

function pushNavState(): void {
  if (!shellView || shellView.webContents.isDestroyed()) return;
  shellView.webContents.send('nav:updated', getNavState());
}

function layout(): void {
  if (!mainWindow || !shellView || !pageView) return;
  const { width, height } = mainWindow.getContentBounds();
  shellView.setBounds({ x: 0, y: 0, width, height: TOOLBAR_HEIGHT });
  pageView.setBounds({
    x: 0,
    y: TOOLBAR_HEIGHT,
    width,
    height: Math.max(0, height - TOOLBAR_HEIGHT),
  });
}

function registerIpc(): void {
  ipcMain.handle('nav:go', (event, rawInput: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof rawInput !== 'string') throw new Error('Expected string URL or query');
    const url = toUrl(rawInput);
    void pageView?.webContents.loadURL(url);
  });

  ipcMain.handle('nav:back', (event) => {
    assertTrustedIpc(event, shellUrl);
    if (pageView?.webContents.navigationHistory.canGoBack()) {
      pageView.webContents.navigationHistory.goBack();
    }
  });

  ipcMain.handle('nav:forward', (event) => {
    assertTrustedIpc(event, shellUrl);
    if (pageView?.webContents.navigationHistory.canGoForward()) {
      pageView.webContents.navigationHistory.goForward();
    }
  });

  ipcMain.handle('nav:reload', (event) => {
    assertTrustedIpc(event, shellUrl);
    pageView?.webContents.reload();
  });

  ipcMain.handle('nav:state', (event) => {
    assertTrustedIpc(event, shellUrl);
    return getNavState();
  });
}

async function createBrowserWindow(): Promise<void> {
  // Harden both the default shell session and our persistent browsing partition.
  hardenSession(session.defaultSession, true);
  hardenSession(session.fromPartition('persist:main'), false);

  installWebContentsGuards(app, shellUrl, (popupUrl) => {
    void pageView?.webContents.loadURL(popupUrl);
  });

  mainWindow = new BaseWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 500,
    title: 'Glance',
  });

  shellView = new WebContentsView({ webPreferences: shellPreferences(preloadPath) });
  pageView = new WebContentsView({ webPreferences: webTabPreferences('persist:main') });

  mainWindow.contentView.addChildView(shellView);
  mainWindow.contentView.addChildView(pageView);
  mainWindow.on('resize', layout);
  layout();

  const wc = pageView.webContents;
  wc.on('did-navigate', pushNavState);
  wc.on('did-navigate-in-page', pushNavState);
  wc.on('page-title-updated', pushNavState);
  wc.on('did-start-loading', pushNavState);
  wc.on('did-stop-loading', pushNavState);

  await shellView.webContents.loadFile(shellHtmlPath);
  void pageView.webContents.loadURL(INITIAL_URL);
}

app.whenReady().then(async () => {
  registerIpc();
  await createBrowserWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
