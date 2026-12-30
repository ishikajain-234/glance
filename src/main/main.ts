import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BaseWindow, ipcMain, Menu, session, shell, WebContentsView } from 'electron';
import { AiProviderMode, SeoReport, TabContainer, TabMode } from '../shared/types';
import { classifyOmnibarInput, externalSearchUrl, isQuestionQuery, SearchEngine } from '../shared/url';
import { AgentController } from './agent';
import { detectOllamaModel, runGeminiTurn, verifyApiKey } from './ai';
import { LibraryStore, topSites } from './library';
import { McpBridgeServer } from './mcp-bridge';
import { parseDomainAllowlist } from './cli-security';
import { PrivacyShield } from './privacy';
import { parseProxyConfig } from './proxy';
import { askOrSummarizePage, buildConsentPreview, type ChatTurn, researchAcrossTabs } from './research';
import { ResourceMonitor } from './resources';
import {
  assertTrustedIpc,
  enableGlobalSecurity,
  hardenSession,
  installCertificateGuard,
  installWebContentsGuards,
  shellPreferences,
} from './security';
import { analyzePageSeo, suggestSeoImprovements } from './seo';
import { SettingsStore } from './settings';
import {
  buildCommandSuggestions,
  buildLocalSuggestions,
  fetchSearchCompletions,
  type OmnibarSuggestion,
} from './suggest';
import { TabManager } from './tabs';
import { parseVoiceCommand, VoiceController } from './voice';

const TOP_CHROME_HEIGHT = 86; // 40px tab strip + 46px omnibar
const FIND_BAR_HEIGHT = 40;   // shown only when Cmd+F Find bar is open
const CAPTION_BAR_HEIGHT = 44; // shown at bottom when Live Captions are active
const PANEL_WIDTH = 380;      // collapsible right AI drawer
const FRAME_GAP = 8;          // clean outer inset around rounded web viewport

const IS_HEADLESS = process.argv.includes('--headless') || process.env.GLANCE_HEADLESS === '1';

enableGlobalSecurity(app);

const appRoot = app.getAppPath();
const shellHtmlPath = path.join(appRoot, 'src/renderer/index.html');
const suggestHtmlPath = path.join(appRoot, 'src/renderer/suggest.html');
const homeHtmlPath = path.join(appRoot, 'src/renderer/home.html');
const trackersPath = path.join(appRoot, 'data/trackers.txt');
const shellUrl = pathToFileURL(shellHtmlPath).href;
const suggestUrl = pathToFileURL(suggestHtmlPath).href;
const trustedShellUrls = [shellUrl, suggestUrl];
const preloadPath = path.resolve(__dirname, '../preload/preload.js');
const fpPreloadPath = path.resolve(__dirname, '../preload/fingerprint-preload.js');

let mainWindow: BaseWindow | null = null;
let shellView: WebContentsView | null = null;
let suggestView: WebContentsView | null = null;
let tabManager: TabManager | null = null;
let settings: SettingsStore | null = null;
let library: LibraryStore | null = null;
let shield: PrivacyShield | null = null;
let resources: ResourceMonitor | null = null;
let agent: AgentController | null = null;
let mcpBridge: McpBridgeServer | null = null;
let voice: VoiceController | null = null;
let panelOpen = false;
let findOpen = false;
let captionsOpen = false;
let currentSuggestions: OmnibarSuggestion[] = [];
let currentSuggestQuery = '';
let selectedSuggestIndex = -1;
let suggestSeq = 0;
let cachedLocalAiModel: string | null = null;

async function refreshLocalAiModel(): Promise<void> {
  const detected = await detectOllamaModel('ask');
  if (detected !== cachedLocalAiModel) {
    cachedLocalAiModel = detected;
    pushState();
  }
}

function focusOmnibar(): void {
  if (!shellView || shellView.webContents.isDestroyed()) return;
  shellView.webContents.focus();
  shellView.webContents.send('ui:focus-url');
}

function getContentRect(): Electron.Rectangle {
  if (!mainWindow) return { x: FRAME_GAP, y: TOP_CHROME_HEIGHT, width: 1264, height: 740 };
  const { width, height } = mainWindow.getContentBounds();
  const top = TOP_CHROME_HEIGHT + (findOpen ? FIND_BAR_HEIGHT : 0);
  const bottom = FRAME_GAP + (captionsOpen ? CAPTION_BAR_HEIGHT : 0);
  const right = panelOpen ? PANEL_WIDTH + FRAME_GAP : FRAME_GAP;
  return {
    x: FRAME_GAP,
    y: top,
    width: Math.max(300, width - FRAME_GAP - right),
    height: Math.max(160, height - top - bottom),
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

function hideSuggestOverlay(): void {
  currentSuggestions = [];
  currentSuggestQuery = '';
  selectedSuggestIndex = -1;
  if (mainWindow && suggestView) {
    mainWindow.contentView.removeChildView(suggestView);
  }
}

function showSuggestOverlay(rect: { x: number; y: number; width: number }, queryForOnceBar = ''): void {
  if (!mainWindow || !suggestView) return;
  currentSuggestQuery = queryForOnceBar;
  const showOnce = Boolean(queryForOnceBar);
  if (currentSuggestions.length === 0 && !showOnce) {
    hideSuggestOverlay();
    return;
  }
  const listHeight = currentSuggestions.length * 38;
  const onceHeight = showOnce ? (currentSuggestions.length > 0 ? 42 : 38) : 0;
  const height = listHeight + onceHeight + 16;
  mainWindow.contentView.addChildView(suggestView);
  suggestView.setBounds({
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(320, Math.round(rect.width)),
    height,
  });
  suggestView.webContents.send('suggest:updated', {
    items: currentSuggestions,
    selectedIndex: selectedSuggestIndex,
    query: queryForOnceBar,
  });
}

function askAiFromOmnibar(question: string): void {
  const q = question.trim();
  if (!q) return;
  panelOpen = true;
  layout();
  shellView?.webContents.send('ui:ask-question', q);
}

function executePaletteCommand(cmdId: string): void {
  const openSidePane = (pane: string) => {
    panelOpen = true;
    layout();
    shellView?.webContents.send('ui:open-pane', pane);
  };
  switch (cmdId) {
    case 'cmd:new':
      tabManager?.create(undefined, 'normal');
      focusOmnibar();
      break;
    case 'cmd:ask-ai':
      openSidePane('chat');
      break;
    case 'cmd:agent':
      openSidePane('agent');
      break;
    case 'cmd:seo':
      openSidePane('seo');
      break;
    case 'cmd:voice':
      openSidePane('voice');
      break;
    case 'cmd:library':
      openSidePane('library');
      break;
    case 'cmd:settings':
      openSidePane('settings');
      break;
    case 'cmd:reader':
      void tabManager?.toggleReaderMode();
      break;
    case 'cmd:split': {
      const st = tabManager?.getState();
      if (st?.splitTabId) tabManager?.setSplitTab(null);
      else {
        const other = st?.tabs.find((t) => t.id !== st.activeTabId);
        if (other) tabManager?.setSplitTab(other.id);
      }
      break;
    }
    case 'cmd:private':
      tabManager?.create(undefined, 'private');
      focusOmnibar();
      break;
    case 'cmd:container-work':
      tabManager?.create(undefined, 'normal', 'work');
      focusOmnibar();
      break;
    case 'cmd:container-shopping':
      tabManager?.create(undefined, 'normal', 'shopping');
      focusOmnibar();
      break;
    case 'cmd:container-research':
      tabManager?.create(undefined, 'normal', 'research');
      focusOmnibar();
      break;
    case 'cmd:captions': {
      const next = !(voice?.getStatus().captionsOn ?? false);
      captionsOpen = next;
      voice?.setCaptionsEnabled(captionsOpen, () => tabManager?.getActiveWebContents()?.wc ?? null);
      layout();
      break;
    }
    case 'cmd:save-offline':
      void tabManager?.saveActivePageOffline().catch(() => {});
      break;
    case 'cmd:game':
      tabManager?.openGame();
      break;
  }
}

function applySuggestion(item: OmnibarSuggestion): void {
  hideSuggestOverlay();
  if (item.kind === 'command') {
    executePaletteCommand(item.value);
    return;
  }
  if (item.kind === 'tab' && item.tabId) {
    tabManager?.activate(item.tabId);
    return;
  }
  if (item.kind === 'ai') {
    askAiFromOmnibar(item.value);
    return;
  }
  if (item.kind === 'engine-once') {
    const q = item.value.trim();
    if (!q) return;
    if (item.engine === 'ai') {
      askAiFromOmnibar(q);
    } else if (item.engine === 'google' || item.engine === 'brave' || item.engine === 'duckduckgo') {
      tabManager?.navigateUrl(externalSearchUrl(q, item.engine));
    } else {
      tabManager?.openSearch(q);
    }
    return;
  }
  if (item.kind === 'search') {
    tabManager?.openSearch(item.value);
    return;
  }
  tabManager?.navigateUrl(item.value);
}

function isTabMode(val: unknown): val is TabMode {
  return val === 'normal' || val === 'private';
}

function isSearchEngine(val: unknown): val is SearchEngine {
  return val === 'brave' || val === 'duckduckgo' || val === 'google';
}

function isTabContainer(val: unknown): val is TabContainer {
  return val === 'default' || val === 'work' || val === 'shopping' || val === 'research';
}

function registerIpc(): void {
  ipcMain.handle('tabs:create', (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    const mode: TabMode = isTabMode(obj.mode) ? obj.mode : 'normal';
    const container: TabContainer = isTabContainer(obj.container) ? obj.container : 'default';
    const url = typeof obj.url === 'string' ? obj.url : undefined;
    const id = tabManager?.create(url, mode, container) ?? '';
    if (!url || !url.trim()) focusOmnibar();
    return id;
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

  ipcMain.handle('tabs:pin', (event, id: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof id === 'string') tabManager?.togglePin(id);
  });

  ipcMain.handle('tabs:mute', (event, id: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof id === 'string') tabManager?.toggleMute(id);
  });

  ipcMain.handle('tabs:duplicate', (event, id: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof id !== 'string') return '';
    return tabManager?.duplicateTab(id) ?? '';
  });

  ipcMain.handle('tabs:context-menu', (event, id: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof id === 'string') tabManager?.showTabContextMenu(id);
  });

  ipcMain.handle('tabs:split', (event, id: unknown) => {
    assertTrustedIpc(event, shellUrl);
    tabManager?.setSplitTab(typeof id === 'string' && id ? id : null);
  });

  ipcMain.handle('page:save-offline', async (event) => {
    assertTrustedIpc(event, shellUrl);
    return (await tabManager?.saveActivePageOffline()) ?? '';
  });

  ipcMain.handle('tabs:reopen', (event) => {
    assertTrustedIpc(event, shellUrl);
    tabManager?.reopenClosedTab();
  });

  ipcMain.handle('nav:go', (event, rawInput: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof rawInput !== 'string') throw new Error('Expected string URL or query');
    const trimmed = rawInput.trim();
    const agentMatch = trimmed.match(/^(?:@agent|\/agent)\s+(.+)$/i);
    if (agentMatch) {
      agent?.start(agentMatch[1].trim());
      panelOpen = true;
      layout();
      shellView?.webContents.send('ui:open-pane', 'agent');
      return;
    }
    const intent = classifyOmnibarInput(trimmed);
    if (intent.kind === 'url') {
      tabManager?.navigateUrl(intent.url);
    } else if (intent.kind === 'question' && (settings?.getAll().smartAiSearch ?? true)) {
      askAiFromOmnibar(intent.query);
    } else {
      tabManager?.openSearch(intent.query);
    }
  });

  ipcMain.handle('nav:search-web', (event, rawQuery: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof rawQuery !== 'string') throw new Error('Expected string query');
    tabManager?.openSearch(rawQuery);
  });

  ipcMain.handle('nav:set-smart-ai', (event, enabled: unknown) => {
    assertTrustedIpc(event, shellUrl);
    settings?.update({ smartAiSearch: Boolean(enabled) });
    pushState();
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

  ipcMain.handle('nav:stop', (event) => {
    assertTrustedIpc(event, shellUrl);
    tabManager?.stop();
  });

  ipcMain.handle('nav:zoom-reset', (event) => {
    assertTrustedIpc(event, shellUrl);
    tabManager?.zoom(0);
  });

  ipcMain.handle('page:print', (event) => {
    assertTrustedIpc(event, shellUrl);
    tabManager?.printActiveTab();
  });

  ipcMain.handle('page:reader-mode', async (event) => {
    assertTrustedIpc(event, shellUrl);
    return (await tabManager?.toggleReaderMode()) ?? false;
  });

  ipcMain.handle('site:info-menu', (event) => {
    assertTrustedIpc(event, shellUrl);
    tabManager?.showSiteInfoMenu();
  });

  ipcMain.handle('ui:show-new-tab-menu', (event) => {
    assertTrustedIpc(event, shellUrl);
    const menu = Menu.buildFromTemplate([
      { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => executePaletteCommand('cmd:new') },
      { label: 'New Private Tab', accelerator: 'CmdOrCtrl+Shift+N', click: () => executePaletteCommand('cmd:private') },
      { type: 'separator' },
      { label: 'Work Container (Isolated Cookies)', click: () => executePaletteCommand('cmd:container-work') },
      { label: 'Shopping Container (Isolated Cookies)', click: () => executePaletteCommand('cmd:container-shopping') },
      { label: 'Research Container (Isolated Cookies)', click: () => executePaletteCommand('cmd:container-research') },
    ]);
    menu.popup();
  });

  ipcMain.handle('ui:show-tools-menu', (event) => {
    assertTrustedIpc(event, shellUrl);
    const st = tabManager?.getState();
    const menu = Menu.buildFromTemplate([
      { label: 'Command Palette…', accelerator: 'CmdOrCtrl+K', click: () => shellView?.webContents.send('ui:open-palette') },
      { type: 'separator' },
      { label: 'Reader Mode', accelerator: 'CmdOrCtrl+Shift+R', click: () => executePaletteCommand('cmd:reader') },
      {
        label: st?.splitTabId ? 'Exit Split Screen' : 'Split Screen with Next Tab',
        enabled: Boolean(st && (st.splitTabId || st.tabs.length > 1)),
        click: () => executePaletteCommand('cmd:split'),
      },
      { label: 'Save Page Offline (MHTML)', accelerator: 'CmdOrCtrl+S', click: () => executePaletteCommand('cmd:save-offline') },
      { type: 'separator' },
      {
        label: 'Live Video Captions',
        type: 'checkbox',
        checked: Boolean(voice?.getStatus().captionsOn),
        click: () => executePaletteCommand('cmd:captions'),
      },
      { label: 'Voice Agent', click: () => executePaletteCommand('cmd:voice') },
      { label: 'On-Page SEO Audit', click: () => executePaletteCommand('cmd:seo') },
      { type: 'separator' },
      { label: 'Play Glance Dash', accelerator: 'CmdOrCtrl+Shift+G', click: () => executePaletteCommand('cmd:game') },
      { label: 'Settings & Privacy', click: () => executePaletteCommand('cmd:settings') },
    ]);
    menu.popup();
  });

  ipcMain.handle('nav:set-engine', (event, engine: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (!isSearchEngine(engine)) throw new Error('Expected valid search engine');
    settings?.update({ searchEngine: engine });
    tabManager?.setSearchEngine(engine);
  });

  ipcMain.handle('page:find', (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    const query = typeof obj.query === 'string' ? obj.query : '';
    tabManager?.findInPage(query, obj.forward !== false, Boolean(obj.findNext));
  });

  ipcMain.handle('page:stop-find', (event) => {
    assertTrustedIpc(event, shellUrl);
    findOpen = false;
    tabManager?.stopFindInPage();
    layout();
  });

  ipcMain.handle('downloads:show', (event, savePath: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof savePath === 'string' && savePath) {
      shell.showItemInFolder(savePath);
    }
  });

  ipcMain.handle('privacy:toggle-shield', (event) => {
    assertTrustedIpc(event, shellUrl);
    if (!shield) return;
    const next = !shield.isEnabled();
    shield.setEnabled(next);
    settings?.update({ shieldEnabled: next });
    pushState();
  });

  ipcMain.handle('privacy:toggle-low-data', (event) => {
    assertTrustedIpc(event, shellUrl);
    if (!shield) return;
    const next = !shield.isLowDataMode();
    shield.setLowDataMode(next);
    settings?.update({ lowDataMode: next });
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

  ipcMain.handle('privacy:clear-site-data', async (event) => {
    assertTrustedIpc(event, shellUrl);
    return (await tabManager?.clearActiveSiteData()) ?? '';
  });

  ipcMain.handle('privacy:toggle-fingerprint', (event) => {
    assertTrustedIpc(event, shellUrl);
    const next = !(settings?.getAll().fingerprintShield ?? true);
    settings?.update({ fingerprintShield: next });
    tabManager?.setFingerprintShield(next);
  });

  ipcMain.handle('privacy:set-proxy', async (event, rawRule: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const rule = typeof rawRule === 'string' ? rawRule.trim() : 'direct';
    const cfg = parseProxyConfig(rule);
    const stored = cfg.mode === 'direct' ? 'direct' : cfg.proxyRules;
    settings?.update({ proxyRule: stored });
    const label = (await tabManager?.setProxyRule(stored)) ?? cfg.label;
    return { rule: stored, label };
  });

  ipcMain.handle('library:toggle-bookmark', (event) => {
    assertTrustedIpc(event, shellUrl);
    const active = tabManager?.getActiveWebContents();
    if (!active || !library) return;
    library.toggleBookmark(active.wc.getURL(), active.wc.getTitle());
    pushState();
  });

  ipcMain.handle('library:remove-bookmark', (event, url: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof url === 'string') library?.removeBookmark(url);
    pushState();
  });

  ipcMain.handle('library:remove-history', (event, url: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof url === 'string') library?.removeHistoryItem(url);
    pushState();
  });

  ipcMain.handle('library:clear-history', (event) => {
    assertTrustedIpc(event, shellUrl);
    library?.clearHistory();
    pushState();
  });

  ipcMain.handle('notes:add', (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    const note = library?.addNote(
      String(obj.title ?? 'Note'),
      String(obj.content ?? ''),
      String(obj.sourceUrl ?? '')
    );
    pushState();
    return note;
  });

  ipcMain.handle('notes:delete', (event, id: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof id === 'string') library?.deleteNote(id);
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

  ipcMain.handle('ui:set-panel', (event, open: unknown) => {
    assertTrustedIpc(event, shellUrl);
    panelOpen = Boolean(open);
    layout();
    if (panelOpen) void refreshLocalAiModel();
  });

  ipcMain.handle('ui:set-find', (event, open: unknown) => {
    assertTrustedIpc(event, shellUrl);
    findOpen = Boolean(open);
    if (!findOpen) tabManager?.stopFindInPage();
    layout();
  });

  ipcMain.handle('settings:set-api-key', async (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    if (typeof obj.apiKey !== 'string') throw new Error('Expected apiKey string');
    const clean = obj.apiKey.trim();
    const persist = obj.persist !== false;
    if (!clean) {
      await settings?.setApiKey('', persist);
      pushState();
      return { ok: true, model: null };
    }
    const model = await verifyApiKey(clean);
    await settings?.setApiKey(clean, persist);
    pushState();
    return { ok: true, model };
  });

  ipcMain.handle('settings:set-ai-provider', (event, mode: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (mode !== 'local' && mode !== 'ccr' && mode !== 'auto' && mode !== 'gemini') {
      throw new Error('Expected valid aiProvider mode');
    }
    settings?.update({ aiProvider: mode });
    void refreshLocalAiModel();
    pushState();
  });

  ipcMain.handle('ai:preview', async (event) => {
    assertTrustedIpc(event, shellUrl);
    const active = tabManager?.getActiveWebContents();
    if (!active) throw new Error('No active tab');
    return buildConsentPreview(active.wc);
  });

  ipcMain.handle('ai:ask', async (event, payload: unknown) => {
    assertTrustedIpc(event, trustedShellUrls);
    const active = tabManager?.getActiveWebContents();
    if (!active) throw new Error('No active tab');

    let q: string | null = null;
    let includePage: boolean | undefined;
    let history: ChatTurn[] = [];
    if (typeof payload === 'string') {
      q = payload.trim() || null;
    } else if (typeof payload === 'object' && payload !== null) {
      const obj = payload as Record<string, unknown>;
      q = typeof obj.question === 'string' && obj.question.trim() ? obj.question.trim() : null;
      if (typeof obj.includePage === 'boolean') includePage = obj.includePage;
      if (Array.isArray(obj.history)) {
        history = obj.history
          .filter(
            (m): m is ChatTurn =>
              typeof m === 'object' &&
              m !== null &&
              ((m as ChatTurn).role === 'user' || (m as ChatTurn).role === 'assistant') &&
              typeof (m as ChatTurn).text === 'string'
          )
          .slice(-6);
      }
    }

    if (!cachedLocalAiModel) void refreshLocalAiModel();
    return askOrSummarizePage({
      wc: active.wc,
      tabId: active.tabId,
      apiKey: settings?.getApiKey() ?? '',
      provider: settings?.getAll().aiProvider ?? 'local',
      question: q,
      includePage,
      history,
      onChunk: (partial) => shellView?.webContents.send('ai:stream', partial),
    });
  });

  ipcMain.handle('suggest:update', async (event, payload: unknown) => {
    assertTrustedIpc(event, trustedShellUrls);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    const query = typeof obj.query === 'string' ? obj.query : '';
    const rect = (typeof obj.rect === 'object' && obj.rect !== null
      ? obj.rect
      : { x: 180, y: 84, width: 600 }) as { x: number; y: number; width: number };

    const seq = ++suggestSeq;
    const trimmed = query.trim();
    if (!trimmed || !tabManager || !library) {
      hideSuggestOverlay();
      return;
    }

    // Command Palette mode (`⌘K` or typing `> ...`)
    if (trimmed.startsWith('>')) {
      currentSuggestions = buildCommandSuggestions(trimmed.slice(1));
      selectedSuggestIndex = currentSuggestions.length > 0 ? 0 : -1;
      showSuggestOverlay(rect, '');
      return;
    }

    const st = tabManager.getState();
    const lib = library.getData();
    const local = buildLocalSuggestions(trimmed, st.tabs, lib.bookmarks, lib.history);
    const activeTab = st.tabs.find((t) => t.id === st.activeTabId);

    const looksLikeUrl =
      /^https?:\/\//i.test(trimmed) ||
      (!/\s/.test(trimmed) && (/^localhost(:\d+)?(\/.*)?$/i.test(trimmed) || /\./.test(trimmed)));
    const looksLikeQuestion = !looksLikeUrl && isQuestionQuery(trimmed);
    const onceQuery = looksLikeUrl ? '' : trimmed;

    const leadItems: OmnibarSuggestion[] = looksLikeQuestion
      ? [
          { kind: 'ai', title: trimmed, subtitle: 'Ask Glance AI', value: trimmed },
          { kind: 'search', title: trimmed, subtitle: 'Glance Search', value: trimmed },
        ]
      : [];

    currentSuggestions = [...leadItems, ...local].slice(0, 7);
    selectedSuggestIndex = -1;
    if (currentSuggestions.length > 0 || onceQuery) showSuggestOverlay(rect, onceQuery);

    // Privacy: in Private tabs, do NOT leak keystrokes to remote autocomplete APIs
    if (activeTab?.mode === 'private' || looksLikeUrl) return;

    const remoteQueries = await fetchSearchCompletions(trimmed);
    if (seq !== suggestSeq) return; // Stale keystroke

    const seenQueries = new Set(leadItems.map((i) => i.value.toLowerCase()));
    const searchItems: OmnibarSuggestion[] = remoteQueries
      .filter((qText) => !seenQueries.has(qText.toLowerCase()))
      .map((qText) => ({
        kind: 'search',
        title: qText,
        subtitle: 'Glance',
        value: qText,
      }));

    const combined: OmnibarSuggestion[] = [...leadItems, ...searchItems, ...local];

    currentSuggestions = combined.slice(0, 7);
    showSuggestOverlay(rect, onceQuery);
  });

  ipcMain.handle('suggest:move', (event, delta: unknown) => {
    assertTrustedIpc(event, trustedShellUrls);
    if (currentSuggestions.length === 0) return;
    const step = typeof delta === 'number' && delta < 0 ? -1 : 1;
    if (selectedSuggestIndex === -1) {
      selectedSuggestIndex = step > 0 ? 0 : currentSuggestions.length - 1;
    } else {
      selectedSuggestIndex =
        (selectedSuggestIndex + step + currentSuggestions.length) % currentSuggestions.length;
    }
    suggestView?.webContents.send('suggest:updated', {
      items: currentSuggestions,
      selectedIndex: selectedSuggestIndex,
      query: currentSuggestQuery,
    });
  });

  ipcMain.handle('suggest:confirm', (event) => {
    assertTrustedIpc(event, trustedShellUrls);
    if (selectedSuggestIndex >= 0 && currentSuggestions[selectedSuggestIndex]) {
      applySuggestion(currentSuggestions[selectedSuggestIndex]);
      return true;
    }
    hideSuggestOverlay();
    return false;
  });

  ipcMain.handle('suggest:hide', (event) => {
    assertTrustedIpc(event, trustedShellUrls);
    hideSuggestOverlay();
  });

  ipcMain.handle('suggest:pick', (event, item: unknown) => {
    assertTrustedIpc(event, trustedShellUrls);
    if (typeof item === 'object' && item !== null && typeof (item as OmnibarSuggestion).value === 'string') {
      applySuggestion(item as OmnibarSuggestion);
    }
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
      provider: settings?.getAll().aiProvider ?? 'local',
      question,
      onChunk: (partial) => shellView?.webContents.send('ai:stream', partial),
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

  ipcMain.handle('cli:set-paused', (event, paused: unknown) => {
    assertTrustedIpc(event, shellUrl);
    mcpBridge?.setPaused(Boolean(paused));
  });

  ipcMain.handle('cli:approve', (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    return mcpBridge?.resolveApproval(Boolean(obj.allowed), typeof obj.id === 'string' ? obj.id : undefined) ?? false;
  });

  ipcMain.handle('cli:rotate-token', (event) => {
    assertTrustedIpc(event, shellUrl);
    mcpBridge?.rotateToken();
  });

  ipcMain.handle('cli:update-policy', (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    const patch: {
      allowLocalhost?: boolean;
      allowedDomains?: string[];
      requireApprovalOnRisky?: boolean;
    } = {};
    if (typeof obj.allowLocalhost === 'boolean') {
      patch.allowLocalhost = obj.allowLocalhost;
      settings?.update({ cliAllowLocalhost: obj.allowLocalhost });
    }
    if (typeof obj.allowedDomainsText === 'string') {
      const list = parseDomainAllowlist(obj.allowedDomainsText);
      patch.allowedDomains = list;
      settings?.update({ cliAllowedDomains: list });
    } else if (Array.isArray(obj.allowedDomains)) {
      const list = parseDomainAllowlist(obj.allowedDomains.map(String).join(','));
      patch.allowedDomains = list;
      settings?.update({ cliAllowedDomains: list });
    }
    if (typeof obj.requireApprovalOnRisky === 'boolean') {
      patch.requireApprovalOnRisky = obj.requireApprovalOnRisky;
      settings?.update({ cliRequireApproval: obj.requireApprovalOnRisky });
    }
    mcpBridge?.updatePolicy(patch);
  });

  ipcMain.handle('seo:analyze', async (event) => {
    assertTrustedIpc(event, shellUrl);
    const active = tabManager?.getActiveWebContents();
    if (!active) throw new Error('No active tab');
    return analyzePageSeo(active.wc);
  });

  ipcMain.handle('seo:suggest', async (event, report: unknown) => {
    assertTrustedIpc(event, shellUrl);
    return suggestSeoImprovements(
      report as SeoReport,
      settings?.getApiKey() ?? '',
      settings?.getAll().aiProvider ?? 'local'
    );
  });

  ipcMain.handle('voice:run', async (event, payload: unknown) => {
    assertTrustedIpc(event, shellUrl);
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
    const transcript = typeof obj.transcript === 'string' ? obj.transcript.trim() : '';
    const speakReply = obj.speak !== false;
    if (!transcript) throw new Error('Say or type a voice command.');

    const intent = parseVoiceCommand(transcript, settings?.getAll().searchEngine ?? 'google');
    let reply = '';
    let openPaneName: string | undefined;

    switch (intent.kind) {
      case 'stop_speaking':
        voice?.stopSpeaking();
        reply = 'Stopped speaking.';
        break;
      case 'new_tab':
        tabManager?.create(undefined, intent.mode);
        focusOmnibar();
        reply = `Opened a new ${intent.mode} tab.`;
        break;
      case 'close_tab': {
        const id = tabManager?.getActiveTabId();
        if (id) tabManager?.close(id);
        reply = 'Closed current tab.';
        break;
      }
      case 'nav_back':
        tabManager?.back();
        reply = 'Navigated back.';
        break;
      case 'nav_forward':
        tabManager?.forward();
        reply = 'Navigated forward.';
        break;
      case 'reload':
        tabManager?.reload();
        reply = 'Reloaded tab.';
        break;
      case 'scroll': {
        const active = tabManager?.getActiveWebContents();
        if (active) {
          await active.wc.executeJavaScript(`window.scrollBy(0, ${intent.direction === 'down' ? 520 : -520})`);
        }
        reply = `Scrolled ${intent.direction}.`;
        break;
      }
      case 'seo':
        openPaneName = 'seo';
        reply = 'Opened SEO audit pane.';
        break;
      case 'captions':
        captionsOpen = intent.enabled;
        voice?.setCaptionsEnabled(intent.enabled, () => tabManager?.getActiveWebContents()?.wc ?? null);
        layout();
        reply = intent.enabled ? 'Live captions enabled.' : 'Live captions disabled.';
        break;
      case 'open':
        tabManager?.navigate(intent.url);
        reply = `Opening ${intent.url}.`;
        break;
      case 'summarize': {
        const active = tabManager?.getActiveWebContents();
        if (!active) throw new Error('No active tab');
        const ans = await askOrSummarizePage({
          wc: active.wc,
          tabId: active.tabId,
          apiKey: settings?.getApiKey() ?? '',
          provider: settings?.getAll().aiProvider ?? 'local',
          question: null,
        });
        reply = ans.answer;
        break;
      }
      case 'agent': {
        agent?.start(intent.goal);
        openPaneName = 'agent';
        reply = `Started isolated agent for: ${intent.goal}.`;
        break;
      }
      case 'ask': {
        const active = tabManager?.getActiveWebContents();
        if (!active) throw new Error('No active tab');
        const ans = await askOrSummarizePage({
          wc: active.wc,
          tabId: active.tabId,
          apiKey: settings?.getApiKey() ?? '',
          provider: settings?.getAll().aiProvider ?? 'local',
          question: intent.question,
        });
        reply = ans.answer;
        break;
      }
    }

    voice?.setLastResponse(reply);
    if (speakReply && intent.kind !== 'stop_speaking') voice?.speak(reply);
    return { reply, openPane: openPaneName };
  });

  ipcMain.handle('voice:speak', (event, text: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (typeof text === 'string' && text.trim()) voice?.speak(text);
  });

  ipcMain.handle('voice:stop', (event) => {
    assertTrustedIpc(event, shellUrl);
    voice?.stopSpeaking();
  });

  ipcMain.handle('voice:transcribe', async (event, wavBytes: unknown) => {
    assertTrustedIpc(event, shellUrl);
    if (!(wavBytes instanceof Uint8Array)) throw new Error('Expected WAV byte array');
    return (await voice?.transcribeWavLocal(wavBytes)) ?? '';
  });

  ipcMain.handle('voice:set-captions', (event, enabled: unknown) => {
    assertTrustedIpc(event, shellUrl);
    captionsOpen = Boolean(enabled);
    voice?.setCaptionsEnabled(captionsOpen, () => tabManager?.getActiveWebContents()?.wc ?? null);
    layout();
  });

  ipcMain.handle('voice:summarize-captions', async (event) => {
    assertTrustedIpc(event, shellUrl);
    const transcript = voice?.getCaptionTranscript() ?? '';
    if (!transcript.trim()) throw new Error('No captions captured yet.');
    const res = await runGeminiTurn({
      apiKey: settings?.getApiKey() ?? '',
      provider: settings?.getAll().aiProvider ?? 'local',
      task: 'summarize',
      systemInstruction: 'Summarize these live video captions in 3-5 clear bullet points.',
      input: transcript,
      maxOutputTokens: 500,
    });
    return res.text;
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
          click: () => {
            tabManager?.create(undefined, 'normal');
            focusOmnibar();
          },
        },
        {
          label: 'New Private Tab',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => {
            tabManager?.create(undefined, 'private');
            focusOmnibar();
          },
        },
        {
          label: 'New Work Container Tab',
          click: () => {
            tabManager?.create(undefined, 'normal', 'work');
            focusOmnibar();
          },
        },
        {
          label: 'New Shopping Container Tab',
          click: () => {
            tabManager?.create(undefined, 'normal', 'shopping');
            focusOmnibar();
          },
        },
        {
          label: 'New Research Container Tab',
          click: () => {
            tabManager?.create(undefined, 'normal', 'research');
            focusOmnibar();
          },
        },
        { label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T', click: () => tabManager?.reopenClosedTab() },
        {
          label: 'Save Page Offline (MHTML)',
          accelerator: 'CmdOrCtrl+S',
          click: () => void tabManager?.saveActivePageOffline().catch(() => {}),
        },
        {
          label: 'Print…',
          accelerator: 'CmdOrCtrl+P',
          click: () => tabManager?.printActiveTab(),
        },
        {
          label: 'Close Tab',
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            const activeId = tabManager?.getActiveTabId();
            if (activeId) tabManager?.close(activeId);
          },
        },
        { type: 'separator' },
        { label: 'Play Glance Dash', accelerator: 'CmdOrCtrl+Shift+G', click: () => tabManager?.openGame() },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        {
          label: 'Find in Page',
          accelerator: 'CmdOrCtrl+F',
          click: () => {
            findOpen = true;
            layout();
            shellView?.webContents.send('ui:open-find');
          },
        },
        {
          label: 'Toggle AI Panel',
          accelerator: 'CmdOrCtrl+J',
          click: () => shellView?.webContents.send('ui:toggle-panel'),
        },
        {
          label: 'History & Bookmarks',
          accelerator: 'CmdOrCtrl+Y',
          click: () => shellView?.webContents.send('ui:open-history'),
        },
        {
          label: 'Toggle Reader Mode',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => void tabManager?.toggleReaderMode(),
        },
        { type: 'separator' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => tabManager?.zoom(0.5) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => tabManager?.zoom(-0.5) },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => tabManager?.zoom(0) },
        { type: 'separator' },
        { label: 'Developer Tools', accelerator: 'CmdOrCtrl+Alt+I', click: () => tabManager?.toggleDevTools() },
      ],
    },
    {
      label: 'Navigation',
      submenu: [
        { label: 'Focus Address Bar', accelerator: 'CmdOrCtrl+L', click: () => shellView?.webContents.send('ui:focus-url') },
        { label: 'Command Palette', accelerator: 'CmdOrCtrl+K', click: () => shellView?.webContents.send('ui:open-palette') },
        { label: 'Reload Tab', accelerator: 'CmdOrCtrl+R', click: () => tabManager?.reload() },
        { label: 'Back', accelerator: 'CmdOrCtrl+[', click: () => tabManager?.back() },
        { label: 'Forward', accelerator: 'CmdOrCtrl+]', click: () => tabManager?.forward() },
        { type: 'separator' },
        { label: 'Next Tab', accelerator: 'Ctrl+Tab', click: () => tabManager?.activateRelative(1) },
        { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: () => tabManager?.activateRelative(-1) },
        ...Array.from({ length: 9 }, (_, i) => ({
          label: i === 8 ? 'Last Tab' : `Tab ${i + 1}`,
          accelerator: `CmdOrCtrl+${i + 1}`,
          click: () => tabManager?.activateByIndex(i + 1),
        })),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createBrowserWindow(): Promise<void> {
  const appName = app.getName();
  settings = new SettingsStore();
  await settings.init();
  library = new LibraryStore();
  const saved = settings.getAll();

  shield = new PrivacyShield(
    trackersPath,
    (wcId, host) => {
      tabManager?.incrementBlockedCount(wcId, host);
    },
    saved.allowedSites
  );
  shield.setEnabled(saved.shieldEnabled);
  shield.setLowDataMode(saved.lowDataMode);
  void shield.initFullAdblocker(app.getPath('userData'));

  hardenSession(session.defaultSession, true, appName);

  installCertificateGuard(app, (wcId, _url, error) => {
    tabManager?.recordCertError(wcId, error);
  });

  installWebContentsGuards(
    app,
    trustedShellUrls,
    (wcId) => tabManager?.findTabByWebContentsId(wcId).partition ?? 'persist:main',
    (popupUrl, sourceWcId) => {
      const { mode, container } = tabManager?.findTabByWebContentsId(sourceWcId) ?? {
        mode: 'normal' as TabMode,
        container: 'default' as TabContainer,
      };
      tabManager?.create(popupUrl, mode, container);
    },
    (sourceWcId) => {
      tabManager?.recordPopupBlocked(sourceWcId);
    },
    () => (settings?.getAll().fingerprintShield ? fpPreloadPath : undefined)
  );

  const bounds = saved.windowBounds;
  if (IS_HEADLESS && process.platform === 'darwin') {
    app.dock?.hide();
  }
  mainWindow = new BaseWindow({
    x: bounds?.x,
    y: bounds?.y,
    width: bounds?.width ?? 1360,
    height: bounds?.height ?? 860,
    minWidth: 820,
    minHeight: 560,
    show: !IS_HEADLESS,
    title: 'Glance',
    backgroundColor: '#111318',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 12 },
  });

  let boundsTimer: NodeJS.Timeout | null = null;
  const saveBounds = () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isFullScreen()) return;
      settings?.update({ windowBounds: mainWindow.getBounds() });
    }, 350);
  };
  mainWindow.on('resize', saveBounds);
  mainWindow.on('move', saveBounds);

  shellView = new WebContentsView({ webPreferences: shellPreferences(preloadPath) });
  suggestView = new WebContentsView({ webPreferences: shellPreferences(preloadPath) });
  suggestView.setBackgroundColor('#00000000');
  mainWindow.contentView.addChildView(shellView);
  mainWindow.on('resize', () => {
    hideSuggestOverlay();
    layout();
  });

  tabManager = new TabManager(
    mainWindow,
    appName,
    homeHtmlPath,
    saved.searchEngine,
    shield,
    getContentRect,
    pushState,
    (closedId) => resources?.clearSavedForTab(closedId),
    (url, title) => library?.recordVisit(url, title),
    focusOmnibar,
    fpPreloadPath,
    saved.fingerprintShield,
    saved.proxyRule
  );

  voice = new VoiceController(pushState);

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
    pushState,
    () => settings?.getAll().aiProvider ?? 'local',
    () => settings?.getAll().searchEngine ?? 'google'
  );

  mcpBridge = new McpBridgeServer(
    {
      ensureAgentTab: (url, profile) => {
        const tabId = tabManager!.create(url, 'agent', 'default', profile);
        const wc = tabManager!.getWebContents(tabId)!;
        return { tabId, wc };
      },
      getAgentTab: (tabId) => tabManager?.getAgentTab(tabId) ?? null,
      closeAgentTab: (tabId) => tabManager?.closeAgentTab(tabId) ?? false,
      countAgentTabs: () => tabManager?.countAgentTabs() ?? 0,
      getConsoleLogs: (tabId) => tabManager?.getConsoleLogs(tabId) ?? [],
      getNetworkLogs: (tabId) => tabManager?.getNetworkLogs(tabId) ?? [],
      listTabsSummary: () => {
        const st = tabManager?.getState();
        return (
          st?.tabs.map((t) => ({
            id: t.id,
            title: t.title,
            url: t.url,
            mode: t.mode,
            active: t.id === st.activeTabId,
          })) ?? []
        );
      },
      onStateChanged: pushState,
      onApprovalRequested: () => {
        panelOpen = true;
        layout();
        shellView?.webContents.send('ui:open-pane', 'agent');
      },
      onShutdownRequested: () => {
        mcpBridge?.stop();
        app.quit();
      },
    },
    {
      allowLocalhost: saved.cliAllowLocalhost || process.env.GLANCE_ALLOW_LOCALHOST === '1',
      allowedDomains: saved.cliAllowedDomains,
      requireApprovalOnRisky: saved.cliRequireApproval,
    },
    { headless: IS_HEADLESS }
  );
  await mcpBridge.start();
  tabManager.setAgentUrlGuard((url) =>
    mcpBridge ? mcpBridge.checkNavigationUrl(url) : { allowed: true }
  );

  tabManager.setResourceSummaryProvider(() => resources!.getSummary());
  tabManager.setTopSitesProvider(() => (library ? topSites(library.getData().history, 6) : []));
  tabManager.setSearchAiConfigProvider(() => ({
    apiKey: settings?.getApiKey() ?? '',
    provider: settings?.getAll().aiProvider ?? 'local',
  }));
  tabManager.setExtraStateProvider(() => {
    const lib = library?.getData() ?? { bookmarks: [], history: [], notes: [] };
    return {
      hasApiKey: (settings?.getApiKey().length ?? 0) > 0,
      localAiModel: cachedLocalAiModel,
      smartAiSearch: settings?.getAll().smartAiSearch ?? true,
      aiProvider: settings?.getAll().aiProvider ?? 'local',
      lowDataMode: settings?.getAll().lowDataMode ?? false,
      fingerprintShield: settings?.getAll().fingerprintShield ?? true,
      proxyRule: settings?.getAll().proxyRule ?? 'direct',
      agents: agent!.getDashboardState(),
      bookmarks: lib.bookmarks,
      history: lib.history,
      notes: lib.notes,
      mcpPort: mcpBridge?.getPort() ?? null,
      cli: mcpBridge?.getStatus() ?? {
        port: null,
        paused: false,
        totalCalls: 0,
        blockedCalls: 0,
        activeTabId: null,
        pendingApproval: null,
        policy: {
          allowLocalhost: false,
          allowedDomains: [],
          requireApprovalOnRisky: true,
          maxAgentTabs: 5,
          maxCallsPerMinute: 45,
        },
        auditLogPath: '',
        recentEvents: [],
      },
      voice: voice?.getStatus() ?? {
        isSpeaking: false,
        whisperAvailable: false,
        captionsOn: false,
        lastCaption: '',
        lastResponse: '',
      },
    };
  });

  layout();
  if (!IS_HEADLESS) {
    await shellView.webContents.loadFile(shellHtmlPath);
    await suggestView.webContents.loadFile(suggestHtmlPath);
    if (!tabManager.restoreSession()) {
      tabManager.create(undefined, 'normal');
      focusOmnibar();
    }
    resources.start();
    void refreshLocalAiModel();
  }
}

app.whenReady().then(async () => {
  if (!IS_HEADLESS) {
    registerIpc();
    installMenu();
  }
  await createBrowserWindow();
});

app.on('window-all-closed', () => {
  tabManager?.saveSessionNow();
  agent?.stopAll();
  voice?.stopAll();
  resources?.stop();
  mcpBridge?.stop();
  if (process.platform !== 'darwin') app.quit();
});
