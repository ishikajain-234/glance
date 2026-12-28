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
  inspectUrlSecurity,
  isRiskyDownloadFilename,
  isSafeWebUrl,
  SearchEngine,
  searchOrigin,
  toUrl,
} from '../shared/url';
import type { PrivacyShield } from './privacy';
import { applyProxyToSession } from './proxy';
import type { SleepCandidate } from './resources';
import { hardenSession, webTabPreferences } from './security';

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
}

export function sanitizeDownloadFilename(rawName: string): string {
  const base = path.basename(rawName.replace(/\\/g, '/').trim());
  if (!base || base === '.' || base === '..') return 'download';
  return base;
}

export function partitionForTab(
  id: string,
  mode: TabMode,
  container: TabContainer = 'default'
): string {
  if (mode === 'private') return `private-${id}`;
  if (mode === 'agent') return `agent-${id}`;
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

export class TabManager {
  private readonly tabs = new Map<string, ManagedTab>();
  private readonly order: string[] = [];
  private readonly preparedPartitions = new Set<string>();
  private readonly closedUrls: string[] = [];
  private readonly downloads: DownloadItemInfo[] = [];
  private readonly homeFileUrl: string;
  private activeTabId: string | null = null;
  private splitTabId: string | null = null;
  private sessionTimer: NodeJS.Timeout | null = null;
  private searchEngine: SearchEngine;
  private findState: FindState = { active: false, matches: 0, activeMatch: 0 };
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
    aiProvider: 'local',
    lowDataMode: false,
    fingerprintShield: true,
    proxyRule: 'direct',
    agents: { runs: [], selectedRunId: null },
    bookmarks: [],
    history: [],
    notes: [],
    mcpPort: null,
    cli: { port: null, paused: false, totalCalls: 0, activeTabId: null, recentEvents: [] },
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
    this.searchEngine = initialEngine;
    this.fingerprintShield = initialFingerprintShield;
    this.proxyRule = initialProxyRule;
  }

  setResourceSummaryProvider(fn: () => ResourceSummary): void {
    this.getResourcesSummary = fn;
  }

  setExtraStateProvider(
    fn: () => {
      hasApiKey: boolean;
      localAiModel: string | null;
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

  create(rawUrl?: string, mode: TabMode = 'normal', container: TabContainer = 'default'): string {
    const id = `tab-${++this.counter}`;
    const safeContainer: TabContainer = mode === 'normal' ? container : 'default';
    const partition = partitionForTab(id, mode, safeContainer);

    const tab: ManagedTab = {
      id,
      mode,
      container: safeContainer,
      partition,
      view: null,
      savedUrl: rawUrl && rawUrl.trim().length > 0 ? toUrl(rawUrl, this.searchEngine) : '',
      savedTitle: mode === 'private' ? 'Private Tab' : mode === 'agent' ? 'Agent Tab' : 'New Tab',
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
        if (prev.view && prev.id !== this.splitTabId) {
          this.win.contentView.removeChildView(prev.view);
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
    if (this.splitTabId === id) this.splitTabId = null;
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
    if (this.splitTabId) {
      const oldSplit = this.tabs.get(this.splitTabId);
      if (oldSplit?.view && oldSplit.id !== this.activeTabId) {
        this.win.contentView.removeChildView(oldSplit.view);
      }
    }

    if (!id || id === this.splitTabId || id === this.activeTabId) {
      this.splitTabId = null;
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
    this.splitTabId = id;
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
          return { url, container: t.container, isPinned: t.isPinned, isActive: t.id === this.activeTabId };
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
        container?: TabContainer;
        isPinned?: boolean;
        isActive?: boolean;
      }>;
      if (!Array.isArray(parsed) || parsed.length === 0) return false;
      let activeToSelect: string | null = null;
      for (const item of parsed.slice(0, 12)) {
        const container: TabContainer =
          item.container === 'work' || item.container === 'shopping' || item.container === 'research'
            ? item.container
            : 'default';
        const id = this.create(item.url || undefined, 'normal', container);
        const t = this.tabs.get(id);
        if (t && item.isPinned) t.isPinned = true;
        if (item.isActive) activeToSelect = id;
      }
      if (activeToSelect) this.activate(activeToSelect);
      return true;
    } catch {
      return false;
    }
  }

  sleep(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.isSleeping || !tab.view || id === this.activeTabId) return;

    const wc = tab.view.webContents;
    const currentUrl = wc.getURL();
    tab.savedUrl = currentUrl.startsWith(this.homeFileUrl) ? '' : currentUrl;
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

    if (this.splitTabId === id) this.splitTabId = null;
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
    const rect = this.getContentRect();
    const active = this.activeTab();
    const split = this.splitTabId ? this.tabs.get(this.splitTabId) : undefined;

    if (active?.view && split?.view && split.id !== active.id) {
      const gap = 6;
      const leftW = Math.max(200, Math.floor((rect.width - gap) / 2));
      const rightW = Math.max(200, rect.width - gap - leftW);
      active.view.setBounds({ x: rect.x, y: rect.y, width: leftW, height: rect.height });
      split.view.setBounds({ x: rect.x + leftW + gap, y: rect.y, width: rightW, height: rect.height });
      return;
    }

    if (active?.view) {
      active.view.setBounds(rect);
    }
  }

  navigate(rawInput: string): void {
    const active = this.activeTab();
    if (!active?.view) return;
    active.blockedCount = 0;
    active.favicon = null;
    void active.view.webContents.loadURL(toUrl(rawInput, this.searchEngine));
    active.view.webContents.focus();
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

  zoom(delta: number): void {
    const wc = this.activeTab()?.view?.webContents;
    if (!wc) return;
    if (delta === 0) {
      wc.setZoomLevel(0);
    } else {
      const next = Math.max(-3, Math.min(4, wc.getZoomLevel() + delta));
      wc.setZoomLevel(next);
    }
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

  getConsoleLogs(tabId: string): string[] {
    return [...(this.tabs.get(tabId)?.consoleLogs ?? [])];
  }

  getSleepCandidates(): SleepCandidate[] {
    const list: SleepCandidate[] = [];
    for (const id of this.order) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      const wc = tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
      list.push({
        id: tab.id,
        isActive: tab.id === this.activeTabId || tab.id === this.splitTabId || tab.isPinned,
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
          isSplit: tab.id === this.splitTabId,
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
      tabs.push({
        id: tab.id,
        title: isHome
          ? tab.mode === 'private'
            ? 'Private Tab'
            : 'New Tab'
          : wc.getTitle() || 'Loading…',
        url: isHome ? '' : rawUrl,
        favicon: isHome ? null : tab.favicon,
        mode: tab.mode,
        container: tab.container,
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        isLoading: wc.isLoading(),
        isSleeping: false,
        isPinned: tab.isPinned,
        isMuted: wc.isAudioMuted(),
        isSplit: tab.id === this.splitTabId,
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
      splitTabId: this.splitTabId,
      searchEngine: this.searchEngine,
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
        this.fingerprintShield ? this.fpPreloadPath : undefined
      ),
    });
    view.setBorderRadius(10);
    const wc = view.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');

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
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (url.startsWith(this.homeFileUrl) && url.includes('#focus-')) {
        this.onFocusOmnibar?.();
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
    wc.on('context-menu', (_event, params) => this.showContextMenu(tab, wc, params));
    return view;
  }

  private installDownloads(ses: Electron.Session): void {
    ses.on('will-download', (_event, item) => {
      const id = `dl-${++this.dlCounter}`;
      const filename = sanitizeDownloadFilename(item.getFilename());
      const savePath = path.join(app.getPath('downloads'), filename);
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
          click: () => this.create(params.linkURL, tab.mode === 'private' ? 'private' : 'normal'),
        },
        {
          label: 'Copy Link Address',
          click: () => clipboard.writeText(params.linkURL),
        },
        { type: 'separator' }
      );
    }

    if (params.selectionText) {
      template.push({ role: 'copy' }, { type: 'separator' });
    }
    if (params.isEditable) {
      template.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' });
    }

    template.push(
      { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', click: () => wc.reload() },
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
      },
    });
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
