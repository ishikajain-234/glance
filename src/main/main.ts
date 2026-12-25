import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BaseWindow, ipcMain, Menu, session, WebContentsView } from 'electron';
import { TabMode, WorkspaceName } from '../shared/types';
import { SearchEngine } from '../shared/url';
import { AgentController } from './agent';
import { runGeminiTurn, transcribeAudioWav, verifyApiKey } from './ai';
import { LibraryStore } from './library';
import { McpBridgeServer } from './mcp-bridge';
import { PrivacyShield } from './privacy';
import { redactPii } from './redact';
import { askOrSummarizePage, buildConsentPreview, researchAcrossTabs } from './research';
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
import { routeVoiceTranscript } from './voice';

const TITLEBAR_HEIGHT = 42; // macOS traffic lights + Glance title/controls
const SIDEBAR_WIDTH = 256;  // Arc-style collapsible left tab & URL sidebar
const STATUS_HEIGHT = 28;   // bottom status bar
const CAPTION_HEIGHT = 54;  // live captions strip when enabled
const PANEL_WIDTH = 360;    // collapsible right AI side panel
const FRAME_GAP = 8;        // outer inset around rounded web viewport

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
let library: LibraryStore | null = null;
let shield: PrivacyShield | null = null;
let resources: ResourceMonitor | null = null;
let agent: AgentController | null = null;
let mcpBridge: McpBridgeServer | null = null;
let sidebarOpen = true;
let panelOpen = false;
let captionsOpen = false;

function getContentRect(): Electron.Rectangle {
  if (!mainWindow) return { x: SIDEBAR_WIDTH + FRAME_GAP, y: TITLEBAR_HEIGHT, width: 1000, height: 740 };
  const { width, height } = mainWindow.getContentBounds();
  const left = sidebarOpen ? SIDEBAR_WIDTH + FRAME_GAP : FRAME_GAP;
  const right = panelOpen ? PANEL_WIDTH + FRAME_GAP : FRAME_GAP;
  const bottomReserved = STATUS_HEIGHT + (captionsOpen ? CAPTION_HEIGHT : 0) + FRAME_GAP;
  return {
    x: left,
    y: TITLEBAR_HEIGHT,
    width: Math.max(260, width - left - right),
    height: Math.max(120, height - TITLEBAR_HEIGHT - bottomReserved),
  };
}

function pushState(): void {
  if (!shellView || shellView.webContents.isDestroyed() || !tabManager) return;
  shellView.webContents.send('tabs:updated', tabManager.getState());
}

function layout(): void {
  if (!mainWindow || !shellView) return;
  const { width, height } = mainWindow.getContentBounds();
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

  ipcMain.handle('privacy:toggle-site', (event) => {
    assertTrustedIpc(event, shellUrl);
    const active = tabManager?.getActiveWebContents();
    if (!active || !shield) return;
    shield.toggleSiteAllowed(active.wc.getURL());
    settings?.update({ allowedSites: shield.getAllowedSites() });
    pushState();
  });

  ipcMain.handle('tabs:set-workspace', (event, ws: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const valid = ws === 'All' || ws === 'Work' || ws === 'Study' || ws === 'Personal';
    if (!valid) throw new Error('Expected workspace name');
    tabManager?.setWorkspaceFilter(ws as WorkspaceName | 'All');
  });

  ipcMain.handle('library:toggle-bookmark', (event) => {
    assertTrustedIpc(event, shellUrl);
    const active = tabManager?.getActiveWebContents();
    if (!active || !library) return;
    library.toggleBookmark(active.wc.getURL(), active.wc.getTitle());
    pushState();
  });

  ipcMain.handle('library:clear-history', (event) => {
    assertTrustedIpc(event, shellUrl);
    library?.clearHistory();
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

  ipcMain.handle('ui:set-sidebar', (event, open: unknown) => {
    assertTrustedIpc(event, shellUrl);
    sidebarOpen = Boolean(open);
    layout();
  });

  ipcMain.handle('ui:set-panel', (event, open: unknown) => {
    assertTrustedIpc(event, shellUrl);
    panelOpen = Boolean(open);
    layout();
  });

  ipcMain.handle('ui:set-captions', (event, open: unknown) => {
    assertTrustedIpc(event, shellUrl);
    captionsOpen = Boolean(open);
    layout();
  });

  ipcMain.handle('ai:transcribe', async (event, wavBase64: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof wavBase64 !== 'string' || wavBase64.length === 0 || wavBase64.length > 10_000_000) {
      throw new Error('Invalid audio payload');
    }
    return transcribeAudioWav({
      apiKey: settings?.getApiKey() ?? '',
      wavBase64,
    });
  });

  ipcMain.handle('ai:summarize-transcript', async (event, transcript: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof transcript !== 'string' || !transcript.trim()) {
      throw new Error('No caption transcript to summarize yet.');
    }
    const clean = redactPii(transcript.slice(0, 8000));
    const res = await runGeminiTurn({
      apiKey: settings?.getApiKey() ?? '',
      task: 'summarize',
      systemInstruction: 'Summarize this live audio transcript into 4 concise bullet points.',
      input: clean.text,
      maxOutputTokens: 500,
    });
    return {
      model: res.model,
      answer: res.text || '(No summary)',
      tokens: res.tokens,
      redactedCount: clean.counts.emails + clean.counts.phones + clean.counts.cards,
      injectionWarning: null,
      sources: [],
    };
  });

  ipcMain.handle('voice:command', async (event, wavBase64: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof wavBase64 !== 'string' || wavBase64.length === 0 || wavBase64.length > 10_000_000) {
      throw new Error('Invalid voice audio payload');
    }

    const stt = await transcribeAudioWav({
      apiKey: settings?.getApiKey() ?? '',
      wavBase64,
    });
    const transcript = stt.text.trim();
    if (!transcript) {
      return {
        transcript: '',
        route: 'silence',
        reply: 'No speech detected.',
        tokens: stt.tokens,
      };
    }

    const action = routeVoiceTranscript(transcript);
    if (action.kind === 'browser') {
      if (action.command === 'back') tabManager?.back();
      else if (action.command === 'forward') tabManager?.forward();
      else if (action.command === 'reload') tabManager?.reload();
      else if (action.command === 'new_tab') tabManager?.create(undefined, 'normal');
      else if (action.command === 'private_tab') tabManager?.create(undefined, 'private');
      else if (action.command === 'close_tab') {
        const id = tabManager?.getActiveTabId();
        if (id) tabManager?.close(id);
      } else if (action.command === 'stop_agent') {
        agent?.stop();
      }
      return {
        transcript,
        route: `browser:${action.command} (0 LLM tokens)`,
        reply: `Done: ${action.command.replace('_', ' ')}`,
        tokens: stt.tokens,
      };
    }

    if (action.kind === 'quick_open') {
      tabManager?.navigate(action.url);
      return {
        transcript,
        route: 'quick_open (0 LLM tokens)',
        reply: `Opening ${action.url}`,
        tokens: stt.tokens,
      };
    }

    if (action.kind === 'summarize' || action.kind === 'ask') {
      const active = tabManager?.getActiveWebContents();
      if (!active) throw new Error('No active tab');
      const res = await askOrSummarizePage({
        wc: active.wc,
        tabId: active.tabId,
        apiKey: settings?.getApiKey() ?? '',
        question: action.kind === 'ask' ? action.question : null,
      });
      return {
        transcript,
        route: `${res.model} (${action.kind})`,
        reply: res.answer,
        tokens: stt.tokens + res.tokens,
      };
    }

    agent?.start(action.goal);
    return {
      transcript,
      route: 'agent (gemini-4-hydrogen)',
      reply: `Started agent for: "${action.goal}"`,
      tokens: stt.tokens,
    };
  });

  ipcMain.handle('settings:set-api-key', async (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    if (typeof obj.apiKey !== 'string') throw new Error('Expected apiKey string');
    const clean = obj.apiKey.trim();
    const persist = obj.persist !== false;
    if (!clean) {
      settings?.setApiKey('', persist);
      pushState();
      return { ok: true, model: null };
    }
    const model = await verifyApiKey(clean);
    settings?.setApiKey(clean, persist);
    pushState();
    return { ok: true, model };
  });

  ipcMain.handle('ai:preview', async (event) => {
    assertTrustedIpc(event, shellUrl);
    const active = tabManager?.getActiveWebContents();
    if (!active) throw new Error('No active tab');
    return buildConsentPreview(active.wc);
  });

  ipcMain.handle('ai:ask', async (event, question: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const active = tabManager?.getActiveWebContents();
    if (!active) throw new Error('No active tab');
    const q = typeof question === 'string' && question.trim() ? question.trim() : null;
    return askOrSummarizePage({
      wc: active.wc,
      tabId: active.tabId,
      apiKey: settings?.getApiKey() ?? '',
      question: q,
    });
  });

  ipcMain.handle('ai:research', async (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    const rawIds = Array.isArray(obj.tabIds) ? obj.tabIds.filter((x): x is string => typeof x === 'string') : [];
    const question = typeof obj.question === 'string' ? obj.question.trim() : '';
    if (!question) throw new Error('Enter a research question.');

    const state = tabManager?.getState();
    const tabs = rawIds
      .map((id) => {
        const wc = tabManager?.getWebContents(id);
        const info = state?.tabs.find((t) => t.id === id);
        return wc && info ? { tabId: id, title: info.title, wc } : null;
      })
      .filter((x): x is { tabId: string; title: string; wc: Electron.WebContents } => x !== null);

    return researchAcrossTabs({
      tabs,
      apiKey: settings?.getApiKey() ?? '',
      question,
    });
  });

  ipcMain.handle('agent:start', (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    const goal = typeof obj.goal === 'string' ? obj.goal : '';
    const startUrl = typeof obj.startUrl === 'string' && obj.startUrl.trim() ? obj.startUrl.trim() : undefined;
    return agent?.start(goal, startUrl) ?? '';
  });

  ipcMain.handle('agent:select', (event, runId: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof runId === 'string') agent?.selectRun(runId);
  });

  ipcMain.handle('agent:pause', (event, runId: unknown) => {
    assertTrustedIpc(event, shellUrl);
    agent?.pause(typeof runId === 'string' ? runId : undefined);
  });

  ipcMain.handle('agent:resume', (event, runId: unknown) => {
    assertTrustedIpc(event, shellUrl);
    agent?.resume(typeof runId === 'string' ? runId : undefined);
  });

  ipcMain.handle('agent:stop', (event, runId: unknown) => {
    assertTrustedIpc(event, shellUrl);
    agent?.stop(typeof runId === 'string' ? runId : undefined);
  });

  ipcMain.handle('agent:approve', (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    const allowed = typeof payload === 'boolean' ? payload : Boolean(obj.allowed);
    const runId = typeof obj.runId === 'string' ? obj.runId : undefined;
    agent?.resolveApproval(allowed, runId);
  });

  ipcMain.handle('tabs:state', (event) => {
    assertTrustedIpc(event, shellUrl);
    return tabManager!.getState();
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
      label: 'View',
      submenu: [
        {
          label: 'Toggle Sidebar',
          accelerator: 'CmdOrCtrl+S',
          click: () => shellView?.webContents.send('ui:toggle-sidebar'),
        },
        {
          label: 'Toggle AI Panel',
          accelerator: 'CmdOrCtrl+J',
          click: () => shellView?.webContents.send('ui:toggle-panel'),
        },
      ],
    },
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
  library = new LibraryStore();
  const saved = settings.getAll();

  shield = new PrivacyShield(
    trackersPath,
    (wcId) => {
      tabManager?.incrementBlockedCount(wcId);
    },
    saved.allowedSites
  );
  shield.setEnabled(saved.shieldEnabled);

  hardenSession(
    session.defaultSession,
    true,
    appName,
    shellUrl,
    () => tabManager?.getActiveWebContents()?.wc.mainFrame ?? null
  );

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
    width: 1340,
    height: 850,
    minWidth: 820,
    minHeight: 560,
    title: 'Glance',
    backgroundColor: '#0c0f15',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 13 },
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
    (closedId) => resources?.clearSavedForTab(closedId),
    (url, title) => library?.recordVisit(url, title)
  );

  resources = new ResourceMonitor(
    saved.sleepMinutes,
    () => tabManager?.getSleepCandidates() ?? [],
    (id) => tabManager?.sleep(id),
    pushState
  );

  agent = new AgentController(
    () => settings?.getApiKey() ?? '',
    (initialUrl) => {
      const tabId = tabManager!.create(initialUrl, 'agent');
      const wc = tabManager!.getWebContents(tabId)!;
      return { tabId, wc };
    },
    (id) => tabManager?.getWebContents(id) ?? null,
    pushState
  );

  mcpBridge = new McpBridgeServer({
    ensureAgentTab: () => {
      const tabId = tabManager!.create(undefined, 'agent');
      const wc = tabManager!.getWebContents(tabId)!;
      return { tabId, wc };
    },
    getActiveAgentTab: () => tabManager?.getActiveAgentTab() ?? null,
    listTabsSummary: () =>
      tabManager?.getState().tabs.map((t) => ({ id: t.id, title: t.title, url: t.url, mode: t.mode })) ?? [],
  });
  await mcpBridge.start();

  tabManager.setResourceSummaryProvider(() => resources!.getSummary());
  tabManager.setExtraStateProvider(() => {
    const lib = library?.getData() ?? { bookmarks: [], history: [] };
    return {
      hasApiKey: (settings?.getApiKey().length ?? 0) > 0,
      agents: agent!.getDashboardState(),
      bookmarks: lib.bookmarks,
      history: lib.history,
      mcpPort: mcpBridge?.getPort() ?? null,
    };
  });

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
  agent?.stopAll();
  resources?.stop();
  mcpBridge?.stop();
  if (process.platform !== 'darwin') app.quit();
});
