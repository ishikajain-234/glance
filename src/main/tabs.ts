import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BaseWindow, clipboard, Menu, session, WebContents, WebContentsView } from 'electron';
import {
  AgentRunState,
  AiProviderMode,
  BookmarkEntry,
  BrowserState,
  CliBridgeStatus,
  DownloadItemInfo,
  FindState,
  HistoryEntry,
  ResearchNote,
  ResourceSummary,
  TabContainer,
  TabInfo,
  TabMode,
  VoiceStatus,
} from '../shared/types';
import {
  classifyOmnibarInput,
  externalSearchUrl,
  inspectUrlSecurity,
  isRiskyDownloadFilename,
  isSafeWebUrl,
  SearchEngine,
  searchOrigin,
  toUrl,
} from '../shared/url';
import type { PrivacyShield } from './privacy';
import { extractReaderArticle } from './page-reader';
import { applyProxyToSession } from './proxy';
import type { SleepCandidate } from './resources';
import { generateSearchAiAnswer, runGlanceSearch, type GlanceSearchResult } from './search';
import { hardenSession, webTabPreferences } from './security';

export interface AgentNetworkEntry {
  time: number;
  method: string;
  statusCode: number;
  resourceType: string;
  url: string;
  error?: string;
}

interface ManagedTab {
  id: string;
  mode: TabMode;
  container: TabContainer;
  partition: string;
  view: WebContentsView | null;
  savedUrl: string;
  savedTitle: string;
  favicon: string | null;
  isSleeping: boolean;
  isPinned: boolean;
  lastActiveAt: number;
  blockedCount: number;
  blockedDomains: string[];
  popupsBlocked: number;
  permissionsBlocked: string[];
  certError: string | null;
  loadStartedAt: number | null;
  loadMs: number | null;
  consoleLogs: string[];
  networkLogs: AgentNetworkEntry[];
  readerSourceUrl?: string;
  searchRunId?: number;
  lastSearchQuery?: string;
  lastSearchResults?: GlanceSearchResult[];
  deliveredSearchRunId?: number;
}

export function sanitizeDownloadFilename(rawName: string): string {
  const base = path.basename(rawName.replace(/\\/g, '/').trim());
  if (!base || base === '.' || base === '..') return 'download';
  return base;
}

/**
 * Pure helper: generates a non-colliding file path in `dir` by appending ` (1)`, ` (2)`, etc.
 */
export function uniqueDownloadPath(dir: string, filename: string): string {
  const ext = path.extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  let candidate = path.join(dir, filename);
  let idx = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem} (${idx})${ext}`);
    idx += 1;
  }
  return candidate;
}

export function partitionForTab(
  id: string,
  mode: TabMode,
  container: TabContainer = 'default',
  agentProfile?: string
): string {
  if (mode === 'private') return `private-${id}`;
  if (mode === 'agent') {
    return agentProfile ? `persist:agent-profile-${agentProfile}` : `agent-${id}`;
  }
  if (container !== 'default') return `persist:container-${container}`;
  return 'persist:main';
}

export function nextActiveTabId(
  order: string[],
  closedId: string,
  currentActiveId: string | null
): string | null {
  if (currentActiveId !== closedId) return currentActiveId;
  const idx = order.indexOf(closedId);
  if (idx === -1) return order[0] ?? null;
  if (idx + 1 < order.length) return order[idx + 1];
  if (idx - 1 >= 0) return order[idx - 1];
  return null;
}

/** Chromium net errors that mean "no connectivity" rather than a broken site. */
const OFFLINE_ERROR_CODES = new Set([-106 /* INTERNET_DISCONNECTED */, -105 /* NAME_NOT_RESOLVED */, -21 /* NETWORK_CHANGED */, -109 /* ADDRESS_UNREACHABLE */]);

export class TabManager {
  private readonly tabs = new Map<string, ManagedTab>();
  private readonly order: string[] = [];
  private readonly preparedPartitions = new Set<string>();
  private readonly closedUrls: string[] = [];
  private readonly downloads: DownloadItemInfo[] = [];
  private readonly homeFileUrl: string;
  private readonly gameHtmlPath: string;
  private readonly offlineHtmlPath: string;
  private readonly searchHtmlPath: string;
  private readonly gameFileUrl: string;
  private readonly offlineFileUrl: string;
  private readonly searchFileUrl: string;
  private getTopSites: () => Array<{ title: string; host: string; url: string; visitedAt: number }> = () => [];
  private getSearchAiConfig: () => { apiKey: string; provider: AiProviderMode } = () => ({
    apiKey: '',
    provider: 'local',
  });
  private agentUrlGuard: ((url: string) => { allowed: boolean; reason?: string }) | null = null;
  private activeTabId: string | null = null;
  private splitTabIds: string[] = [];
  private sessionTimer: NodeJS.Timeout | null = null;
  private searchEngine: SearchEngine;
  private findState: FindState = { active: false, matches: 0, activeMatch: 0 };
  private htmlFullscreen = false;
  private counter = 0;
  private dlCounter = 0;

  private fingerprintShield: boolean;
  private proxyRule: string;

  private getResourcesSummary: () => ResourceSummary = () => ({
    totalRamMb: 0,
    savedRamMb: 0,
    sleepingCount: 0,
    sleepMinutes: 10,
  });
  private getExtraState: () => {
    hasApiKey: boolean;
    localAiModel: string | null;
    smartAiSearch: boolean;
    aiProvider: AiProviderMode;
    lowDataMode: boolean;
    fingerprintShield: boolean;
    proxyRule: string;
    agents: { runs: AgentRunState[]; selectedRunId: string | null };
    bookmarks: BookmarkEntry[];
    history: HistoryEntry[];
    notes: ResearchNote[];
    mcpPort: number | null;
    cli: CliBridgeStatus;
    voice: VoiceStatus;
  } = () => ({
    hasApiKey: false,
    localAiModel: null,
    smartAiSearch: true,
    aiProvider: 'local',
    lowDataMode: false,
    fingerprintShield: true,
    proxyRule: 'direct',
    agents: { runs: [], selectedRunId: null },
    bookmarks: [],
    history: [],
    notes: [],
    mcpPort: null,
    cli: {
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
    voice: { isSpeaking: false, whisperAvailable: false, captionsOn: false, lastCaption: '', lastResponse: '' },
  });

  constructor(
    private readonly win: BaseWindow,
    private readonly appName: string,
    private readonly homeHtmlPath: string,
    initialEngine: SearchEngine,
    private readonly shield: PrivacyShield,
    private readonly getContentRect: () => Electron.Rectangle,
    private readonly onChanged: () => void,
    private readonly onTabClosed: (id: string) => void,
    private readonly onVisit?: (url: string, title: string) => void,
    private readonly onFocusOmnibar?: () => void,
    private readonly fpPreloadPath?: string,
    initialFingerprintShield = true,
    initialProxyRule = 'direct'
  ) {
    this.homeFileUrl = pathToFileURL(homeHtmlPath).href;
    this.gameHtmlPath = path.join(path.dirname(homeHtmlPath), 'game.html');
    this.offlineHtmlPath = path.join(path.dirname(homeHtmlPath), 'offline.html');
    this.searchHtmlPath = path.join(path.dirname(homeHtmlPath), 'search.html');
    this.gameFileUrl = pathToFileURL(this.gameHtmlPath).href;
    this.offlineFileUrl = pathToFileURL(this.offlineHtmlPath).href;
    this.searchFileUrl = pathToFileURL(this.searchHtmlPath).href;
    this.searchEngine = initialEngine;
    this.fingerprintShield = initialFingerprintShield;
    this.proxyRule = initialProxyRule;
  }

  setTopSitesProvider(fn: () => Array<{ title: string; host: string; url: string; visitedAt: number }>): void {
    this.getTopSites = fn;
  }

  setSearchAiConfigProvider(fn: () => { apiKey: string; provider: AiProviderMode }): void {
    this.getSearchAiConfig = fn;
  }

  /** Registers an SSRF / domain-allowlist navigation guard for isolated agent tabs. */
  setAgentUrlGuard(fn: (url: string) => { allowed: boolean; reason?: string }): void {
    this.agentUrlGuard = fn;
  }

  /** Opens the offline runner game (Glance Dash) in a new foreground tab. */
  openGame(): void {
    const id = this.create(undefined, 'normal');
    const tab = this.tabs.get(id);
    if (tab?.view) void tab.view.webContents.loadFile(this.gameHtmlPath);
  }

  setResourceSummaryProvider(fn: () => ResourceSummary): void {
    this.getResourcesSummary = fn;
  }

  setExtraStateProvider(
    fn: () => {
      hasApiKey: boolean;
      localAiModel: string | null;
      smartAiSearch: boolean;
      aiProvider: AiProviderMode;
      lowDataMode: boolean;
      fingerprintShield: boolean;
      proxyRule: string;
      agents: { runs: AgentRunState[]; selectedRunId: string | null };
      bookmarks: BookmarkEntry[];
      history: HistoryEntry[];
      notes: ResearchNote[];
      mcpPort: number | null;
      cli: CliBridgeStatus;
      voice: VoiceStatus;
    }
  ): void {
    this.getExtraState = fn;
  }

  create(
    rawUrl?: string,
    mode: TabMode = 'normal',
    container: TabContainer = 'default',
    agentProfile?: string
  ): string {
    const id = `tab-${++this.counter}`;
    const safeContainer: TabContainer = mode === 'normal' ? container : 'default';
    const partition = partitionForTab(id, mode, safeContainer, mode === 'agent' ? agentProfile : undefined);

    const tab: ManagedTab = {
      id,
      mode,
      container: safeContainer,
      partition,
      view: null,
      savedUrl: rawUrl && rawUrl.trim().length > 0 ? toUrl(rawUrl, this.searchEngine) : '',
      savedTitle:
        mode === 'private'
          ? 'Private Tab'
          : mode === 'agent'
            ? agentProfile
              ? `Agent [${agentProfile}]`
              : 'Agent Tab'
            : 'New Tab',
      favicon: null,
      isSleeping: false,
      isPinned: false,
      lastActiveAt: Date.now(),
      blockedCount: 0,
      blockedDomains: [],
      popupsBlocked: 0,
      permissionsBlocked: [],
      certError: null,
      loadStartedAt: null,
      loadMs: null,
      consoleLogs: [],
      networkLogs: [],
    };

    this.tabs.set(id, tab);
    this.order.push(id);
    tab.view = this.createViewForTab(tab);

    this.activate(id);
    this.loadInitialContent(tab);
    return id;
  }

  activate(id: string): void {
    const next = this.tabs.get(id);
    if (!next) return;

    if (this.activeTabId && this.activeTabId !== id) {
      const prev = this.tabs.get(this.activeTabId);
      if (prev) {
        prev.lastActiveAt = Date.now();
        if (this.splitTabIds.includes(id)) {
          // Clicking a tab that is already in the split group swaps it with activeTabId so the group stays visible
          this.splitTabIds = this.splitTabIds.map((sid) => (sid === id ? this.activeTabId! : sid));
        } else if (prev.view && !this.splitTabIds.includes(prev.id)) {
          if (prev.mode === 'agent') {
            // Keep background agent views attached behind opaque shellView so layout, JS, and capturePage() never break
            this.win.contentView.addChildView(prev.view, 0);
          } else {
            this.win.contentView.removeChildView(prev.view);
          }
        }
      }
    }

    if (next.isSleeping || !next.view) {
      next.isSleeping = false;
      next.view = this.createViewForTab(next);
      this.loadInitialContent(next);
    }

    next.lastActiveAt = Date.now();
    this.activeTabId = id;
    this.splitTabIds = this.splitTabIds.filter((sid) => sid !== id);
    this.findState = { active: false, matches: 0, activeMatch: 0 };
    this.win.contentView.addChildView(next.view);
    this.layout();
    this.scheduleSaveSession();
    this.onChanged();
  }

  togglePin(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.mode !== 'normal') return;
    tab.isPinned = !tab.isPinned;
    // Keep pinned tabs grouped on the left
    this.order.sort((a, b) => Number(Boolean(this.tabs.get(b)?.isPinned)) - Number(Boolean(this.tabs.get(a)?.isPinned)));
    this.scheduleSaveSession();
    this.onChanged();
  }

  toggleMute(id: string): void {
    const wc = this.getWebContents(id);
    if (!wc) return;
    wc.setAudioMuted(!wc.isAudioMuted());
    this.onChanged();
  }

  duplicateTab(id: string): string {
    const tab = this.tabs.get(id);
    if (!tab) return '';
    const url = tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents.getURL() : tab.savedUrl;
    const targetUrl = url && !url.startsWith(this.homeFileUrl) ? url : undefined;
    return this.create(targetUrl, tab.mode === 'agent' ? 'normal' : tab.mode, tab.container);
  }

  setSplitTab(id: string | null): void {
    if (!id) {
      for (const sid of this.splitTabIds) {
        const oldSplit = this.tabs.get(sid);
        if (oldSplit?.view && oldSplit.id !== this.activeTabId) {
          this.win.contentView.removeChildView(oldSplit.view);
        }
      }
      this.splitTabIds = [];
      this.layout();
      this.onChanged();
      return;
    }

    if (id === this.activeTabId) {
      this.layout();
      this.onChanged();
      return;
    }

    if (this.splitTabIds.includes(id)) {
      const removed = this.tabs.get(id);
      if (removed?.view) this.win.contentView.removeChildView(removed.view);
      this.splitTabIds = this.splitTabIds.filter((sid) => sid !== id);
      this.layout();
      this.onChanged();
      return;
    }

    const target = this.tabs.get(id);
    if (!target) return;
    if (target.isSleeping || !target.view) {
      target.isSleeping = false;
      target.view = this.createViewForTab(target);
      this.loadInitialContent(target);
    }
    if (this.splitTabIds.length >= 3) {
      const evictedId = this.splitTabIds.shift();
      const evicted = evictedId ? this.tabs.get(evictedId) : undefined;
      if (evicted?.view && evicted.id !== this.activeTabId) {
        this.win.contentView.removeChildView(evicted.view);
      }
    }
    this.splitTabIds.push(id);
    this.win.contentView.addChildView(target.view);
    this.layout();
    this.onChanged();
  }

  async saveActivePageOffline(): Promise<string> {
    const active = this.activeTab();
    if (!active?.view || active.view.webContents.isDestroyed()) {
      throw new Error('No active tab to save.');
    }
    const wc = active.view.webContents;
    const rawTitle = (wc.getTitle() || 'glance-page').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 48);
    const filename = sanitizeDownloadFilename(`${rawTitle || 'page'}.mhtml`);
    const savePath = path.join(app.getPath('downloads'), filename);
    await wc.savePage(savePath, 'MHTML');
    const id = `dl-${++this.dlCounter}`;
    this.downloads.unshift({
      id,
      filename,
      savePath,
      receivedBytes: fs.existsSync(savePath) ? fs.statSync(savePath).size : 0,
      totalBytes: fs.existsSync(savePath) ? fs.statSync(savePath).size : 0,
      state: 'completed',
      isRisky: false,
    });
    this.onChanged();
    return savePath;
  }

  private scheduleSaveSession(): void {
    if (this.sessionTimer) clearTimeout(this.sessionTimer);
    this.sessionTimer = setTimeout(() => this.saveSessionNow(), 400);
  }

  saveSessionNow(): void {
    try {
      const items = this.order
        .map((id) => this.tabs.get(id))
        .filter((t): t is ManagedTab => Boolean(t && t.mode === 'normal'))
        .map((t) => {
          const rawUrl = t.view && !t.view.webContents.isDestroyed() ? t.view.webContents.getURL() : t.savedUrl;
          const url = rawUrl && !rawUrl.startsWith(this.homeFileUrl) && isSafeWebUrl(rawUrl) ? rawUrl : '';
          const title = t.view && !t.view.webContents.isDestroyed() ? t.view.webContents.getTitle() || t.savedTitle : t.savedTitle;
          return { url, title, container: t.container, isPinned: t.isPinned, isActive: t.id === this.activeTabId };
        });
      if (items.length === 0) return;
      const filePath = path.join(app.getPath('userData'), 'glance-session.json');
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(items, null, 2), 'utf8');
    } catch {
      // ignore session write failure
    }
  }

  restoreSession(): boolean {
    try {
      const filePath = path.join(app.getPath('userData'), 'glance-session.json');
      if (!fs.existsSync(filePath)) return false;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Array<{
        url?: string;
        title?: string;
        container?: TabContainer;
        isPinned?: boolean;
        isActive?: boolean;
      }>;
      if (!Array.isArray(parsed) || parsed.length === 0) return false;
      const slice = parsed.slice(0, 12);
      const activeIdx = Math.max(0, slice.findIndex((item) => item.isActive));
      let activeToSelect: string | null = null;

      slice.forEach((item, idx) => {
        const container: TabContainer =
          item.container === 'work' || item.container === 'shopping' || item.container === 'research'
            ? item.container
            : 'default';
        const isTargetActive = idx === activeIdx;
        if (isTargetActive || !item.url) {
          const id = this.create(item.url || undefined, 'normal', container);
          const t = this.tabs.get(id);
          if (t && item.isPinned) t.isPinned = true;
          if (isTargetActive) activeToSelect = id;
        } else {
          // Restore background tabs as sleeping to keep startup fast and RAM low
          const id = `tab-${++this.counter}`;
          const tab: ManagedTab = {
            id,
            mode: 'normal',
            container,
            partition: partitionForTab(id, 'normal', container),
            view: null,
            savedUrl: item.url,
            savedTitle: item.title || item.url,
            favicon: null,
            isSleeping: true,
            isPinned: Boolean(item.isPinned),
            lastActiveAt: Date.now() - 600_000,
            blockedCount: 0,
            blockedDomains: [],
            popupsBlocked: 0,
            permissionsBlocked: [],
            certError: null,
            loadStartedAt: null,
            loadMs: null,
            consoleLogs: [],
            networkLogs: [],
          };
          this.tabs.set(id, tab);
          this.order.push(id);
        }
      });

      // Keep pinned tabs grouped on the left
      this.order.sort((a, b) => Number(Boolean(this.tabs.get(b)?.isPinned)) - Number(Boolean(this.tabs.get(a)?.isPinned)));
      if (activeToSelect) this.activate(activeToSelect);
      else this.onChanged();
      return true;
    } catch {
      return false;
    }
  }

  sleep(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.isSleeping || !tab.view || id === this.activeTabId || this.splitTabIds.includes(id)) return;

    const wc = tab.view.webContents;
    const currentUrl = wc.getURL();
    tab.savedUrl =
      currentUrl.startsWith(this.homeFileUrl) ||
      currentUrl.startsWith(this.searchFileUrl) ||
      currentUrl.startsWith(this.gameFileUrl) ||
      currentUrl.startsWith(this.offlineFileUrl)
        ? ''
        : currentUrl;
    tab.savedTitle = tab.savedUrl ? wc.getTitle() || tab.savedTitle : tab.savedTitle;
    tab.isSleeping = true;
    tab.loadStartedAt = null;

    this.win.contentView.removeChildView(tab.view);
    wc.close();
    tab.view = null;
  }

  close(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab) return;

    if (tab.mode === 'normal' && tab.view && !tab.view.webContents.isDestroyed()) {
      const url = tab.view.webContents.getURL();
      if (isSafeWebUrl(url)) this.closedUrls.push(url);
    }

    const nextId = nextActiveTabId(this.order, id, this.activeTabId);

    this.splitTabIds = this.splitTabIds.filter((sid) => sid !== id);
    if (tab.view) {
      this.win.contentView.removeChildView(tab.view);
      tab.view.webContents.close();
    }
    this.tabs.delete(id);
    this.onTabClosed(id);

    const idx = this.order.indexOf(id);
    if (idx !== -1) this.order.splice(idx, 1);

    if (nextId) {
      this.activeTabId = null;
      this.activate(nextId);
    } else {
      this.activeTabId = null;
      this.create(undefined, 'normal');
    }
    this.scheduleSaveSession();
  }

  reopenClosedTab(): void {
    const url = this.closedUrls.pop();
    if (url) this.create(url, 'normal');
  }

  layout(): void {
    const active = this.activeTab();
    if (this.htmlFullscreen && active?.view) {
      const { width, height } = this.win.getContentBounds();
      active.view.setBounds({ x: 0, y: 0, width, height });
      return;
    }
    const rect = this.getContentRect();
    // Keep background agent tabs sized to full viewport bounds behind opaque shellView
    for (const tab of this.tabs.values()) {
      if (
        tab.mode === 'agent' &&
        tab.view &&
        tab.id !== this.activeTabId &&
        !this.splitTabIds.includes(tab.id)
      ) {
        this.win.contentView.addChildView(tab.view, 0);
        tab.view.setBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
      }
    }
    const panes: WebContentsView[] = [];
    if (active?.view) panes.push(active.view);
    for (const sid of this.splitTabIds) {
      const t = this.tabs.get(sid);
      if (t?.view && t.id !== active?.id) panes.push(t.view);
    }

    if (panes.length === 0) return;
    if (panes.length === 1) {
      panes[0].setBounds(rect);
      return;
    }

    const gap = 6;
    if (panes.length === 4) {
      // 2x2 grid for 4-tab split view
      const colW = Math.max(200, Math.floor((rect.width - gap) / 2));
      const colW2 = Math.max(200, rect.width - gap - colW);
      const rowH = Math.max(140, Math.floor((rect.height - gap) / 2));
      const rowH2 = Math.max(140, rect.height - gap - rowH);
      panes[0].setBounds({ x: rect.x, y: rect.y, width: colW, height: rowH });
      panes[1].setBounds({ x: rect.x + colW + gap, y: rect.y, width: colW2, height: rowH });
      panes[2].setBounds({ x: rect.x, y: rect.y + rowH + gap, width: colW, height: rowH2 });
      panes[3].setBounds({ x: rect.x + colW + gap, y: rect.y + rowH + gap, width: colW2, height: rowH2 });
      return;
    }

    // 2 or 3 side-by-side columns
    const count = panes.length;
    const totalGap = gap * (count - 1);
    const colW = Math.max(180, Math.floor((rect.width - totalGap) / count));
    let x = rect.x;
    for (let i = 0; i < count; i++) {
      const w = i === count - 1 ? Math.max(180, rect.x + rect.width - x) : colW;
      panes[i].setBounds({ x, y: rect.y, width: w, height: rect.height });
      x += w + gap;
    }
  }

  navigateUrl(url: string): void {
    const active = this.activeTab();
    if (!active?.view || !isSafeWebUrl(url)) return;
    active.blockedCount = 0;
    active.favicon = null;
    active.searchRunId = (active.searchRunId ?? 0) + 1;
    void active.view.webContents.loadURL(url);
    active.view.webContents.focus();
  }

  /** Opens Glance's own unbranded search results page in the active tab. */
  openSearch(rawQuery: string): void {
    const active = this.activeTab();
    if (!active?.view) return;
    const query = rawQuery.trim();
    if (!query) {
      this.loadHomeForTab(active);
      return;
    }
    active.blockedCount = 0;
    active.favicon = null;
    this.startGlanceSearchInTab(active, query);
    active.view.webContents.focus();
  }

  navigate(rawInput: string): void {
    const active = this.activeTab();
    if (!active?.view) return;
    const intent = classifyOmnibarInput(rawInput);
    if (intent.kind === 'url') {
      this.navigateUrl(intent.url);
    } else {
      this.openSearch(intent.query);
    }
  }

  private pushSearchResultsToPage(wc: WebContents, response: unknown): void {
    const serialized = JSON.stringify(JSON.stringify(response));
    void wc
      .executeJavaScript(
        `(() => { const d = JSON.parse(${serialized}); if (window.__glanceSearchResults) window.__glanceSearchResults(d); else window.__glancePendingResults = d; })()`
      )
      .catch(() => {});
  }

  private pushSearchAiToPage(wc: WebContents, payload: Record<string, unknown>): void {
    const serialized = JSON.stringify(JSON.stringify(payload));
    void wc
      .executeJavaScript(
        `(() => { const d = JSON.parse(${serialized}); if (window.__glanceSearchAi) window.__glanceSearchAi(d); else window.__glancePendingAi = d; })()`
      )
      .catch(() => {});
  }

  private startGlanceSearchInTab(tab: ManagedTab, query: string): void {
    const wc = tab.view?.webContents;
    if (!wc || wc.isDestroyed()) return;
    const runId = (tab.searchRunId ?? 0) + 1;
    tab.searchRunId = runId;
    tab.deliveredSearchRunId = runId;
    tab.lastSearchQuery = query;
    tab.lastSearchResults = [];

    const resultsPromise = runGlanceSearch(query);
    const loadPromise = wc.loadFile(this.searchHtmlPath, { query: { q: query } }).catch(() => {});

    void Promise.all([loadPromise, resultsPromise]).then(([, response]) => {
      if (wc.isDestroyed() || tab.searchRunId !== runId) return;
      if (!wc.getURL().startsWith(this.searchFileUrl)) return;
      tab.lastSearchResults = response.results;
      this.pushSearchResultsToPage(wc, response);
    });
  }

  private startSearchAiInTab(tab: ManagedTab, wc: WebContents): void {
    const query = tab.lastSearchQuery?.trim();
    if (!query) return;
    const runId = tab.searchRunId ?? 0;
    const results = tab.lastSearchResults ?? [];
    const { apiKey, provider } = this.getSearchAiConfig();

    const pushAi = (payload: Record<string, unknown>) => {
      if (wc.isDestroyed() || tab.searchRunId !== runId) return;
      if (!wc.getURL().startsWith(this.searchFileUrl)) return;
      this.pushSearchAiToPage(wc, payload);
    };

    pushAi({ status: 'loading' });
    let lastPush = 0;
    void generateSearchAiAnswer({
      query,
      results,
      apiKey,
      provider,
      onChunk: (partial) => {
        const now = Date.now();
        if (now - lastPush < 60) return;
        lastPush = now;
        pushAi({ status: 'streaming', text: partial });
      },
    })
      .then((res) => {
        pushAi({ status: 'done', model: res.model, text: res.text });
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        pushAi({
          status: 'error',
          message:
            /ollama|api key|fetch failed|econnrefused/i.test(msg)
              ? 'Start local Ollama (or add a Gemini key in Settings) to show instant AI answers here.'
              : msg,
        });
      });
  }

  back(): void {
    const wc = this.activeTab()?.view?.webContents;
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  }

  forward(): void {
    const wc = this.activeTab()?.view?.webContents;
    if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  }

  reload(): void {
    const active = this.activeTab();
    if (!active?.view) return;
    active.blockedCount = 0;
    active.view.webContents.reload();
  }

  stop(): void {
    const wc = this.activeTab()?.view?.webContents;
    if (wc && wc.isLoading()) {
      wc.stop();
      this.onChanged();
    }
  }

  printActiveTab(): void {
    const wc = this.activeTab()?.view?.webContents;
    if (wc) wc.print();
  }

  async toggleReaderMode(): Promise<boolean> {
    const tab = this.activeTab();
    const wc = tab?.view?.webContents;
    if (!tab || !wc) return false;

    if (tab.readerSourceUrl) {
      const original = tab.readerSourceUrl;
      tab.readerSourceUrl = undefined;
      await wc.loadURL(original);
      this.onChanged();
      return false;
    }

    const url = wc.getURL();
    if (!isSafeWebUrl(url)) return false;

    const html = (await wc.executeJavaScript('document.documentElement.outerHTML').catch(() => '')) as string;
    const article = extractReaderArticle(html, url);
    if (!article) return false;

    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const bylineHtml = article.byline ? `<p class="byline">${esc(article.byline)}</p>` : '';
    const readerHtml = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:;">
<title>${esc(article.title)} — Reader</title>
<style>
  body{margin:0;padding:48px 24px 80px;background:#14161d;color:#e5e9f2;font-family:-apple-system,BlinkMacSystemFont,'Georgia',serif;line-height:1.72;font-size:18px}
  main{max-width:680px;margin:0 auto}
  h1{font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:32px;line-height:1.25;margin:0 0 10px;color:#fff}
  .byline{color:#8f9bb3;font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:14px;margin:0 0 28px}
  .source{font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:12px;color:#6c7890;margin-bottom:24px;word-break:break-all}
  img{max-width:100%;height:auto;border-radius:8px;margin:16px 0}
  a{color:#7aa6ff}
  pre,code{background:rgba(255,255,255,.07);border-radius:6px;padding:2px 6px;font-size:14px}
  pre{padding:14px;overflow-x:auto}
  blockquote{border-left:3px solid #4c82f7;margin:16px 0;padding:4px 16px;color:#b8c1d4}
</style></head>
<body><main><div class="source">Reader Mode · ${esc(url)}</div><h1>${esc(article.title)}</h1>${bylineHtml}${article.contentHtml}</main></body></html>`;

    tab.readerSourceUrl = url;
    await wc.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(readerHtml)}`);
    this.onChanged();
    return true;
  }

  activateRelative(delta: number): void {
    if (this.order.length <= 1 || !this.activeTabId) return;
    const idx = this.order.indexOf(this.activeTabId);
    if (idx === -1) return;
    const nextIdx = (idx + delta + this.order.length) % this.order.length;
    this.activate(this.order[nextIdx]);
  }

  activateByIndex(oneBasedIndex: number): void {
    if (this.order.length === 0) return;
    const idx = oneBasedIndex === 9 ? this.order.length - 1 : oneBasedIndex - 1;
    if (idx >= 0 && idx < this.order.length) {
      this.activate(this.order[idx]);
    }
  }

  closeOtherTabs(keepId: string): void {
    const toClose = this.order.filter((id) => id !== keepId);
    for (const id of toClose) this.close(id);
  }

  closeTabsToRight(anchorId: string): void {
    const idx = this.order.indexOf(anchorId);
    if (idx === -1) return;
    const toClose = this.order.slice(idx + 1);
    for (const id of toClose) this.close(id);
  }

  showTabContextMenu(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const wc = tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
    const isMuted = wc ? wc.isAudioMuted() : false;
    const idx = this.order.indexOf(id);
    const hasRight = idx !== -1 && idx < this.order.length - 1;

    const menu = Menu.buildFromTemplate([
      {
        label: 'Reload Tab',
        enabled: Boolean(wc),
        click: () => wc?.reload(),
      },
      {
        label: 'Duplicate Tab',
        click: () => this.duplicateTab(id),
      },
      { type: 'separator' },
      {
        label: tab.isPinned ? 'Unpin Tab' : 'Pin Tab',
        click: () => this.togglePin(id),
      },
      {
        label: isMuted ? 'Unmute Tab' : 'Mute Tab',
        enabled: Boolean(wc),
        click: () => this.toggleMute(id),
      },
      {
        label: this.splitTabIds.includes(id) ? 'Remove from Split Screen' : 'Add to Split Screen',
        enabled: id !== this.activeTabId,
        click: () => this.setSplitTab(id),
      },
      { type: 'separator' },
      {
        label: 'Close Tab',
        click: () => this.close(id),
      },
      {
        label: 'Close Other Tabs',
        enabled: this.order.length > 1,
        click: () => this.closeOtherTabs(id),
      },
      {
        label: 'Close Tabs to the Right',
        enabled: hasRight,
        click: () => this.closeTabsToRight(id),
      },
    ]);
    menu.popup();
  }

  showSiteInfoMenu(): void {
    const active = this.activeTab();
    const wc = active?.view && !active.view.webContents.isDestroyed() ? active.view.webContents : null;
    const rawUrl = wc?.getURL() ?? '';
    const isHome = !rawUrl || rawUrl.startsWith(this.homeFileUrl);
    const sec = isHome ? 'internal' : inspectUrlSecurity(rawUrl);
    const statusLabel =
      sec === 'https'
        ? 'Connection is secure (HTTPS)'
        : sec === 'http'
          ? 'Not secure (Unencrypted HTTP)'
          : 'Internal Glance page';

    const menu = Menu.buildFromTemplate([
      { label: statusLabel, enabled: false },
      { label: `Trackers blocked: ${active?.blockedCount ?? 0}`, enabled: false },
      { label: `Permissions blocked: ${active?.permissionsBlocked.length ?? 0}`, enabled: false },
      ...(active?.certError ? [{ label: `Cert error: ${active.certError}`, enabled: false }] : []),
      { type: 'separator' },
      {
        label: this.shield.isSiteAllowed(rawUrl) ? 'Enable Tracker Shield on this site' : 'Allow trackers on this site',
        enabled: isSafeWebUrl(rawUrl),
        click: () => {
          if (rawUrl) {
            this.shield.toggleSiteAllowed(rawUrl);
            this.onChanged();
          }
        },
      },
      {
        label: 'Clear Site Cookies & Storage',
        enabled: isSafeWebUrl(rawUrl),
        click: () => void this.clearActiveSiteData(),
      },
    ]);
    menu.popup();
  }

  zoom(delta: number): void {
    const wc = this.activeTab()?.view?.webContents;
    if (!wc) return;
    if (delta === 0) {
      wc.setZoomLevel(0);
    } else {
      const next = Math.max(-3, Math.min(4, wc.getZoomLevel() + delta));
      wc.setZoomLevel(next);
    }
    this.onChanged();
  }

  toggleDevTools(): void {
    const wc = this.activeTab()?.view?.webContents;
    if (!wc) return;
    if (wc.isDevToolsOpened()) wc.closeDevTools();
    else wc.openDevTools({ mode: 'detach' });
  }

  findInPage(query: string, forward = true, findNext = false): void {
    const wc = this.activeTab()?.view?.webContents;
    if (!wc) return;
    const clean = query.trim();
    if (!clean) {
      this.stopFindInPage();
      return;
    }
    this.findState.active = true;
    wc.findInPage(clean, { forward, findNext });
  }

  stopFindInPage(): void {
    const wc = this.activeTab()?.view?.webContents;
    if (wc && !wc.isDestroyed()) {
      wc.stopFindInPage('clearSelection');
    }
    this.findState = { active: false, matches: 0, activeMatch: 0 };
    this.onChanged();
  }

  setSearchEngine(engine: SearchEngine): void {
    this.searchEngine = engine;
    for (const partition of this.preparedPartitions) {
      this.preconnectSearch(session.fromPartition(partition));
    }
    for (const tab of this.tabs.values()) {
      if (tab.view && !tab.view.webContents.isDestroyed() && tab.view.webContents.getURL().startsWith(this.homeFileUrl)) {
        this.loadHomeForTab(tab);
      }
    }
    this.onChanged();
  }

  incrementBlockedCount(webContentsId: number, blockedHost = ''): void {
    for (const tab of this.tabs.values()) {
      if (tab.view && tab.view.webContents.id === webContentsId) {
        tab.blockedCount += 1;
        if (blockedHost && !tab.blockedDomains.includes(blockedHost) && tab.blockedDomains.length < 25) {
          tab.blockedDomains.push(blockedHost);
        }
        this.onChanged();
        return;
      }
    }
  }

  recordPopupBlocked(webContentsId: number): void {
    for (const tab of this.tabs.values()) {
      if (tab.view && tab.view.webContents.id === webContentsId) {
        tab.popupsBlocked += 1;
        this.onChanged();
        return;
      }
    }
  }

  recordPermissionBlocked(webContentsId: number, permission: string): void {
    for (const tab of this.tabs.values()) {
      if (tab.view && tab.view.webContents.id === webContentsId) {
        if (!tab.permissionsBlocked.includes(permission) && tab.permissionsBlocked.length < 15) {
          tab.permissionsBlocked.push(permission);
        }
        this.onChanged();
        return;
      }
    }
  }

  recordCertError(webContentsId: number, error: string): void {
    for (const tab of this.tabs.values()) {
      if (tab.view && tab.view.webContents.id === webContentsId) {
        tab.certError = error;
        this.onChanged();
        return;
      }
    }
  }

  async clearActiveSiteData(): Promise<string> {
    const active = this.activeTab();
    if (!active?.view) return '';
    const url = active.view.webContents.getURL();
    if (!isSafeWebUrl(url)) return '';
    const origin = new URL(url).origin;
    await active.view.webContents.session.clearStorageData({ origin });
    this.onChanged();
    return origin;
  }

  getPageUrlByWebContentsId(webContentsId: number): string | undefined {
    for (const tab of this.tabs.values()) {
      if (tab.view && tab.view.webContents.id === webContentsId) {
        return tab.view.webContents.getURL();
      }
    }
    return undefined;
  }

  setFingerprintShield(enabled: boolean): void {
    this.fingerprintShield = enabled;
    this.onChanged();
  }

  async setProxyRule(rule: string): Promise<string> {
    const partitions = new Set(['persist:main', ...this.preparedPartitions]);
    let label = rule;
    for (const part of partitions) {
      const cfg = await applyProxyToSession(session.fromPartition(part), rule);
      label = cfg.label;
    }
    this.proxyRule = rule;
    this.onChanged();
    return label;
  }

  findTabByWebContentsId(webContentsId: number): { mode: TabMode; partition: string; container: TabContainer } {
    for (const tab of this.tabs.values()) {
      if (tab.view && tab.view.webContents.id === webContentsId) {
        return { mode: tab.mode, partition: tab.partition, container: tab.container };
      }
    }
    return { mode: 'normal', partition: 'persist:main', container: 'default' };
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  getWebContents(id: string): WebContents | null {
    const tab = this.tabs.get(id);
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return null;
    return tab.view.webContents;
  }

  getActiveWebContents(): { tabId: string; wc: WebContents } | null {
    if (!this.activeTabId) return null;
    const wc = this.getWebContents(this.activeTabId);
    return wc ? { tabId: this.activeTabId, wc } : null;
  }

  getActiveAgentTab(): { tabId: string; wc: WebContents } | null {
    const active = this.activeTab();
    if (active && active.mode === 'agent' && active.view && !active.view.webContents.isDestroyed()) {
      return { tabId: active.id, wc: active.view.webContents };
    }
    for (const tab of this.tabs.values()) {
      if (tab.mode === 'agent' && tab.view && !tab.view.webContents.isDestroyed()) {
        return { tabId: tab.id, wc: tab.view.webContents };
      }
    }
    return null;
  }

  getAgentTab(tabId?: string): { tabId: string; wc: WebContents } | null {
    if (tabId) {
      const target = this.tabs.get(tabId);
      if (
        target &&
        target.mode === 'agent' &&
        target.view &&
        !target.view.webContents.isDestroyed()
      ) {
        return { tabId: target.id, wc: target.view.webContents };
      }
      return null;
    }
    return this.getActiveAgentTab();
  }

  closeAgentTab(tabId: string): boolean {
    const target = this.tabs.get(tabId);
    if (!target || target.mode !== 'agent') return false;
    this.close(tabId);
    return true;
  }

  countAgentTabs(): number {
    let count = 0;
    for (const tab of this.tabs.values()) {
      if (tab.mode === 'agent') count += 1;
    }
    return count;
  }

  getConsoleLogs(tabId: string): string[] {
    return [...(this.tabs.get(tabId)?.consoleLogs ?? [])];
  }

  getNetworkLogs(tabId: string): AgentNetworkEntry[] {
    return [...(this.tabs.get(tabId)?.networkLogs ?? [])];
  }

  getSleepCandidates(): SleepCandidate[] {
    const list: SleepCandidate[] = [];
    for (const id of this.order) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      const wc = tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
      list.push({
        id: tab.id,
        isActive: tab.id === this.activeTabId || this.splitTabIds.includes(tab.id) || tab.isPinned,
        isAgent: tab.mode === 'agent',
        isAudible: wc ? wc.isCurrentlyAudible() : false,
        isSleeping: tab.isSleeping,
        lastActiveAt: tab.lastActiveAt,
        pid: wc ? wc.getOSProcessId() : null,
      });
    }
    return list;
  }

  getState(): BrowserState {
    const tabs: TabInfo[] = [];
    for (const id of this.order) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      if (tab.isSleeping || !tab.view) {
        tabs.push({
          id: tab.id,
          title: tab.savedTitle,
          url: tab.savedUrl,
          favicon: tab.favicon,
          mode: tab.mode,
          container: tab.container,
          canGoBack: false,
          canGoForward: false,
          isLoading: false,
          isSleeping: true,
          isPinned: tab.isPinned,
          isMuted: false,
          isAudible: false,
          isSplit: this.splitTabIds.includes(tab.id),
          zoomFactor: 1,
          blockedCount: tab.blockedCount,
          blockedDomains: [...tab.blockedDomains],
          popupsBlocked: tab.popupsBlocked,
          permissionsBlocked: [...tab.permissionsBlocked],
          securityState: inspectUrlSecurity(tab.savedUrl),
          certError: tab.certError,
          loadMs: tab.loadMs,
        });
        continue;
      }

      const wc = tab.view.webContents;
      const rawUrl = wc.getURL();
      const isHome = rawUrl.startsWith(this.homeFileUrl);
      const isSearch = rawUrl.startsWith(this.searchFileUrl);
      const isLocalPage = rawUrl.startsWith(this.gameFileUrl) || rawUrl.startsWith(this.offlineFileUrl);
      let searchQuery = '';
      if (isSearch) {
        try {
          searchQuery = (new URL(rawUrl).searchParams.get('q') ?? '').trim();
        } catch {
          searchQuery = '';
        }
      }
      tabs.push({
        id: tab.id,
        title: isHome
          ? tab.mode === 'private'
            ? 'Private Tab'
            : 'New Tab'
          : isSearch
            ? searchQuery
              ? `${searchQuery} — Glance Search`
              : 'Glance Search'
            : wc.getTitle() || 'Loading…',
        url: isHome || isLocalPage ? '' : isSearch ? searchQuery : rawUrl,
        favicon: isHome || isLocalPage || isSearch ? null : tab.favicon,
        mode: tab.mode,
        container: tab.container,
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        isLoading: wc.isLoading(),
        isSleeping: false,
        isPinned: tab.isPinned,
        isMuted: wc.isAudioMuted(),
        isAudible: wc.isCurrentlyAudible(),
        isSplit: this.splitTabIds.includes(tab.id),
        zoomFactor: wc.getZoomFactor(),
        blockedCount: tab.blockedCount,
        blockedDomains: [...tab.blockedDomains],
        popupsBlocked: tab.popupsBlocked,
        permissionsBlocked: [...tab.permissionsBlocked],
        securityState: isHome ? 'internal' : inspectUrlSecurity(rawUrl),
        certError: tab.certError,
        loadMs: tab.loadMs,
      });
    }
    const extra = this.getExtraState();
    const activeUrl = this.activeTab()?.view?.webContents.getURL();
    return {
      tabs,
      activeTabId: this.activeTabId,
      splitTabId: this.splitTabIds[0] ?? null,
      searchEngine: this.searchEngine,
      smartAiSearch: extra.smartAiSearch,
      aiProvider: extra.aiProvider,
      shieldEnabled: this.shield.isEnabled(),
      lowDataMode: extra.lowDataMode,
      fingerprintShield: extra.fingerprintShield,
      proxyRule: extra.proxyRule,
      activeSiteAllowed: this.shield.isSiteAllowed(activeUrl),
      totalBlocked: this.shield.getTotalBlocked(),
      hasApiKey: extra.hasApiKey,
      localAiModel: extra.localAiModel,
      bookmarks: extra.bookmarks,
      history: extra.history,
      notes: extra.notes,
      downloads: this.downloads.slice(0, 6),
      find: { ...this.findState },
      mcpPort: extra.mcpPort,
      cli: extra.cli,
      voice: extra.voice,
      resources: this.getResourcesSummary(),
      agents: extra.agents,
    };
  }

  private createViewForTab(tab: ManagedTab): WebContentsView {
    const ses = session.fromPartition(tab.partition);
    if (!this.preparedPartitions.has(tab.partition)) {
      hardenSession(ses, false, this.appName, (wcId, perm) => this.recordPermissionBlocked(wcId, perm));
      this.shield.attachToSession(ses, (wcId) => this.getPageUrlByWebContentsId(wcId));
      this.installDownloads(ses);
      this.preconnectSearch(ses);
      void applyProxyToSession(ses, this.proxyRule).catch(() => {});
      this.preparedPartitions.add(tab.partition);
    }

    const view = new WebContentsView({
      webPreferences: webTabPreferences(
        tab.partition,
        this.fingerprintShield ? this.fpPreloadPath : undefined,
        tab.mode === 'agent'
      ),
    });
    view.setBorderRadius(10);
    const wc = view.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');

    // Network-level SSRF & redirect firewall + XHR/network capture for isolated AI/CLI agent tabs
    if (tab.mode === 'agent') {
      const guardAgentNav = (event: Electron.Event, targetUrl: string) => {
        if (!this.agentUrlGuard || targetUrl === 'about:blank' || targetUrl.startsWith(this.homeFileUrl)) return;
        const check = this.agentUrlGuard(targetUrl);
        if (!check.allowed) {
          event.preventDefault();
          tab.consoleLogs.push(`[security-blocked] ${check.reason || targetUrl}`);
          if (tab.consoleLogs.length > 40) tab.consoleLogs.shift();
          this.onChanged();
        }
      };
      wc.on('will-navigate', guardAgentNav);
      wc.on('will-redirect', guardAgentNav);

      const pushNet = (entry: AgentNetworkEntry) => {
        tab.networkLogs.push(entry);
        if (tab.networkLogs.length > 60) tab.networkLogs.shift();
      };
      ses.webRequest.onCompleted((details) => {
        if (details.webContentsId !== wc.id) return;
        pushNet({
          time: Date.now(),
          method: details.method,
          statusCode: details.statusCode,
          resourceType: details.resourceType,
          url: details.url,
        });
      });
      ses.webRequest.onErrorOccurred((details) => {
        if (details.webContentsId !== wc.id) return;
        pushNet({
          time: Date.now(),
          method: details.method,
          statusCode: 0,
          resourceType: details.resourceType,
          url: details.url,
          error: details.error,
        });
      });
    }

    wc.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        tab.blockedCount = 0;
        tab.blockedDomains = [];
        tab.popupsBlocked = 0;
        tab.permissionsBlocked = [];
        tab.certError = null;
        tab.favicon = null;
      }
    });
    wc.on('page-favicon-updated', (_event, favicons) => {
      tab.favicon = favicons[0] ?? null;
      this.onChanged();
    });
    wc.on('did-start-loading', () => {
      tab.loadStartedAt = Date.now();
      this.onChanged();
    });
    wc.on('did-stop-loading', () => {
      if (tab.loadStartedAt !== null) {
        tab.loadMs = Date.now() - tab.loadStartedAt;
        tab.loadStartedAt = null;
      }
      const visitedUrl = wc.getURL();
      if (tab.mode === 'normal' && isSafeWebUrl(visitedUrl) && this.onVisit) {
        this.onVisit(visitedUrl, wc.getTitle() || visitedUrl);
      }
      this.onChanged();
    });
    wc.on('did-navigate', (_event, url) => {
      if (tab.mode === 'normal' && isSafeWebUrl(url) && this.onVisit) {
        this.onVisit(url, wc.getTitle() || url);
      }
      this.scheduleSaveSession();
      this.onChanged();
    });
    wc.on('did-finish-load', () => {
      const url = wc.getURL();
      if (url.startsWith(this.searchFileUrl) && tab.deliveredSearchRunId !== tab.searchRunId) {
        try {
          const q = (new URL(url).searchParams.get('q') ?? '').trim();
          if (q) {
            const runId = (tab.searchRunId ?? 0) + 1;
            tab.searchRunId = runId;
            tab.deliveredSearchRunId = runId;
            tab.lastSearchQuery = q;
            tab.lastSearchResults = [];
            void runGlanceSearch(q).then((response) => {
              if (wc.isDestroyed() || tab.searchRunId !== runId) return;
              if (!wc.getURL().startsWith(this.searchFileUrl)) return;
              tab.lastSearchResults = response.results;
              this.pushSearchResultsToPage(wc, response);
            });
          }
        } catch {
          // ignore malformed local search URL
        }
      }
    });
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (url.startsWith(this.homeFileUrl) && url.includes('#focus-')) {
        this.onFocusOmnibar?.();
        return;
      }
      if (url.startsWith(this.homeFileUrl) && url.includes('#play-game-')) {
        void wc.loadFile(this.gameHtmlPath);
        return;
      }
      if (url.startsWith(this.searchFileUrl)) {
        const hashIdx = url.indexOf('#');
        const hash = hashIdx >= 0 ? url.slice(hashIdx + 1) : '';
        if (hash.startsWith('home-')) {
          this.loadHomeForTab(tab);
          return;
        }
        if (hash.startsWith('ai-')) {
          this.startSearchAiInTab(tab, wc);
          return;
        }
        if (hash.startsWith('q=')) {
          const nextQ = decodeURIComponent(hash.slice(2)).trim();
          if (nextQ) this.startGlanceSearchInTab(tab, nextQ);
          return;
        }
        const extMatch = hash.match(/^ext=(google|brave|duckduckgo)&q=(.*)$/);
        if (extMatch) {
          const eng = extMatch[1] as SearchEngine;
          const q = decodeURIComponent(extMatch[2] || '').trim();
          if (q) {
            tab.searchRunId = (tab.searchRunId ?? 0) + 1;
            void wc.loadURL(externalSearchUrl(q, eng));
          }
          return;
        }
        return;
      }
      if (isMainFrame && tab.mode === 'normal' && isSafeWebUrl(url) && this.onVisit) {
        this.onVisit(url, wc.getTitle() || url);
      }
      this.onChanged();
    });
    wc.on('page-title-updated', (_event, title) => {
      const currentUrl = wc.getURL();
      if (tab.mode === 'normal' && isSafeWebUrl(currentUrl) && title && this.onVisit) {
        this.onVisit(currentUrl, title);
      }
      this.onChanged();
    });
    wc.on('console-message', (details) => {
      const entry = `[${details.level}] ${details.message}`;
      tab.consoleLogs.push(entry);
      if (tab.consoleLogs.length > 40) tab.consoleLogs.shift();
    });
    wc.on('found-in-page', (_event, result) => {
      this.findState = {
        active: true,
        matches: result.matches,
        activeMatch: result.activeMatchOrdinal,
      };
      this.onChanged();
    });
    wc.on('media-started-playing', () => this.onChanged());
    wc.on('media-paused', () => this.onChanged());
    wc.on('enter-html-full-screen', () => {
      this.htmlFullscreen = true;
      if (!this.win.isFullScreen()) this.win.setFullScreen(true);
      this.layout();
    });
    wc.on('leave-html-full-screen', () => {
      this.htmlFullscreen = false;
      if (this.win.isFullScreen()) this.win.setFullScreen(false);
      this.layout();
    });
    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || validatedURL.startsWith('data:')) return;
      // Offline-style failures get the local offline page (with the Glance Dash runner game)
      if (OFFLINE_ERROR_CODES.has(errorCode) && isSafeWebUrl(validatedURL)) {
        void wc.loadFile(this.offlineHtmlPath, {
          query: { url: validatedURL, code: String(errorCode), desc: errorDescription },
        });
        return;
      }
      const safeUrl = validatedURL
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
      const safeDesc = errorDescription
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>Page failed to load</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111318;color:#eceff5;font-family:-apple-system,BlinkMacSystemFont,sans-serif}
.card{max-width:480px;padding:28px;border-radius:14px;background:#1b1f29;border:1px solid rgba(255,255,255,.1)}
h1{margin:0 0 8px;font-size:18px}p{margin:0 0 12px;color:#9ba5ba;font-size:13px;word-break:break-word}
code{display:block;padding:8px 10px;border-radius:8px;background:rgba(0,0,0,.25);color:#f28b82;font-size:12px;margin-bottom:16px}
button{padding:8px 16px;border-radius:8px;border:none;background:#4c82f7;color:#fff;font-weight:600;cursor:pointer}</style></head>
<body><div class="card"><h1>This site can’t be reached</h1><p>${safeUrl}</p><code>${safeDesc} (${errorCode})</code>
<button onclick="location.href='${safeUrl}'">Try Again</button></div></body></html>`;
      void wc.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    });
    wc.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return;
      const safeReason = details.reason.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>Tab Crashed</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111318;color:#eceff5;font-family:-apple-system,BlinkMacSystemFont,sans-serif}
.card{max-width:460px;padding:28px;border-radius:14px;background:#1b1f29;border:1px solid rgba(255,255,255,.1)}
h1{margin:0 0 8px;font-size:18px}p{margin:0 0 16px;color:#9ba5ba;font-size:13px}
button{padding:8px 16px;border-radius:8px;border:none;background:#4c82f7;color:#fff;font-weight:600;cursor:pointer}</style></head>
<body><div class="card"><h1>Aw, Snap! This tab stopped responding</h1><p>Reason: ${safeReason}</p>
<button onclick="history.back()">Go Back</button></div></body></html>`;
      void wc.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    });
    wc.on('context-menu', (_event, params) => this.showContextMenu(tab, wc, params));
    return view;
  }

  private installDownloads(ses: Electron.Session): void {
    ses.on('will-download', (_event, item) => {
      const id = `dl-${++this.dlCounter}`;
      const filename = sanitizeDownloadFilename(item.getFilename());
      const savePath = uniqueDownloadPath(app.getPath('downloads'), filename);
      item.setSavePath(savePath);

      const entry: DownloadItemInfo = {
        id,
        filename,
        savePath,
        receivedBytes: 0,
        totalBytes: item.getTotalBytes(),
        state: 'progressing',
        isRisky: isRiskyDownloadFilename(filename),
      };
      this.downloads.unshift(entry);
      this.onChanged();

      item.on('updated', () => {
        entry.receivedBytes = item.getReceivedBytes();
        entry.totalBytes = item.getTotalBytes();
        this.onChanged();
      });
      item.once('done', (_e, state) => {
        entry.state = state;
        entry.receivedBytes = item.getReceivedBytes();
        this.onChanged();
      });
    });
  }

  private showContextMenu(
    tab: ManagedTab,
    wc: WebContents,
    params: Electron.ContextMenuParams
  ): void {
    const template: Electron.MenuItemConstructorOptions[] = [];

    if (params.linkURL && isSafeWebUrl(params.linkURL)) {
      template.push(
        {
          label: 'Open Link in New Tab',
          click: () => this.create(params.linkURL, tab.mode === 'private' ? 'private' : 'normal', tab.container),
        },
        {
          label: 'Open Link in Private Tab',
          click: () => this.create(params.linkURL, 'private'),
        },
        {
          label: 'Save Link As…',
          click: () => wc.downloadURL(params.linkURL),
        },
        {
          label: 'Copy Link Address',
          click: () => clipboard.writeText(params.linkURL),
        },
        { type: 'separator' }
      );
    }

    if (params.mediaType === 'image' && params.srcURL && isSafeWebUrl(params.srcURL)) {
      template.push(
        {
          label: 'Open Image in New Tab',
          click: () => this.create(params.srcURL, tab.mode === 'private' ? 'private' : 'normal', tab.container),
        },
        {
          label: 'Save Image As…',
          click: () => wc.downloadURL(params.srcURL),
        },
        {
          label: 'Copy Image Address',
          click: () => clipboard.writeText(params.srcURL),
        },
        { type: 'separator' }
      );
    }

    if (params.selectionText) {
      const snippet = params.selectionText.trim().replace(/\s+/g, ' ');
      const preview = snippet.length > 26 ? `${snippet.slice(0, 26)}…` : snippet;
      const engineName =
        this.searchEngine === 'google'
          ? 'Google'
          : this.searchEngine === 'duckduckgo'
            ? 'DuckDuckGo'
            : 'Brave';
      template.push(
        { role: 'copy' },
        {
          label: `Search ${engineName} for “${preview}”`,
          click: () => this.create(snippet, tab.mode === 'private' ? 'private' : 'normal', tab.container),
        },
        { type: 'separator' }
      );
    }
    if (params.isEditable) {
      template.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' });
    }

    const currentUrl = wc.getURL();
    template.push(
      { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', click: () => wc.reload() },
      { label: 'Print…', click: () => wc.print() },
      {
        label: 'View Page Source',
        enabled: isSafeWebUrl(currentUrl),
        click: () => this.create(`view-source:${currentUrl}`, tab.mode === 'private' ? 'private' : 'normal'),
      },
      { type: 'separator' },
      { label: 'Inspect Element', click: () => wc.inspectElement(params.x, params.y) }
    );

    Menu.buildFromTemplate(template).popup();
  }

  private loadHomeForTab(tab: ManagedTab): void {
    if (!tab.view) return;
    void tab.view.webContents.loadFile(this.homeHtmlPath, {
      query: {
        engine: this.searchEngine,
        mode: tab.mode,
        ...(tab.mode === 'normal' ? { sites: JSON.stringify(this.safeTopSites()) } : {}),
      },
    });
  }

  private safeTopSites(): Array<{ title: string; host: string; url: string; visitedAt: number }> {
    try {
      return this.getTopSites().slice(0, 6);
    } catch {
      return [];
    }
  }

  private loadInitialContent(tab: ManagedTab): void {
    if (!tab.view) return;
    if (tab.savedUrl) {
      void tab.view.webContents.loadURL(tab.savedUrl);
    } else {
      this.loadHomeForTab(tab);
    }
  }

  private preconnectSearch(ses: Electron.Session): void {
    if (this.proxyRule && this.proxyRule !== 'direct') return;
    try {
      ses.preconnect({ url: searchOrigin(this.searchEngine), numSockets: 2 });
    } catch {
      // ignore if session isn't ready
    }
  }

  private activeTab(): ManagedTab | undefined {
    return this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
  }
}
