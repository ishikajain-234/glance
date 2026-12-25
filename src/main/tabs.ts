import { pathToFileURL } from 'node:url';
import { BaseWindow, session, WebContents, WebContentsView } from 'electron';
import {
  AgentDashboardState,
  BookmarkEntry,
  BrowserState,
  HistoryEntry,
  ResourceSummary,
  TabInfo,
  TabMode,
  WorkspaceName,
} from '../shared/types';
import { isSafeWebUrl, SearchEngine, searchOrigin, toUrl } from '../shared/url';
import type { PrivacyShield } from './privacy';
import type { SleepCandidate } from './resources';
import { hardenSession, webTabPreferences } from './security';

interface ManagedTab {
  id: string;
  mode: TabMode;
  workspace: WorkspaceName;
  partition: string;
  view: WebContentsView | null;
  savedUrl: string;
  savedTitle: string;
  isSleeping: boolean;
  lastActiveAt: number;
  blockedCount: number;
  loadStartedAt: number | null;
  loadMs: number | null;
}

/**
 * Pure helper: returns the Electron session partition for a tab mode.
 * Notice: no `persist:` prefix on private/agent partitions means memory-only storage.
 */
export function partitionForTab(id: string, mode: TabMode): string {
  if (mode === 'private') return `private-${id}`;
  if (mode === 'agent') return `agent-${id}`;
  return 'persist:main';
}

/**
 * Pure helper: decides which tab becomes active after closing `closedId`.
 */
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
  private readonly homeFileUrl: string;
  private activeTabId: string | null = null;
  private activeWorkspace: WorkspaceName | 'All' = 'All';
  private searchEngine: SearchEngine;
  private counter = 0;
  private getResourcesSummary: () => ResourceSummary = () => ({
    totalRamMb: 0,
    savedRamMb: 0,
    sleepingCount: 0,
    sleepMinutes: 10,
  });
  private getExtraState: () => {
    hasApiKey: boolean;
    agents: AgentDashboardState;
    bookmarks: BookmarkEntry[];
    history: HistoryEntry[];
    mcpPort: number | null;
  } = () => ({
    hasApiKey: false,
    agents: { runs: [], selectedRunId: null },
    bookmarks: [],
    history: [],
    mcpPort: null,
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
    private readonly onVisit?: (url: string, title: string) => void
  ) {
    this.homeFileUrl = pathToFileURL(homeHtmlPath).href;
    this.searchEngine = initialEngine;
  }

  setResourceSummaryProvider(fn: () => ResourceSummary): void {
    this.getResourcesSummary = fn;
  }

  setExtraStateProvider(
    fn: () => {
      hasApiKey: boolean;
      agents: AgentDashboardState;
      bookmarks: BookmarkEntry[];
      history: HistoryEntry[];
      mcpPort: number | null;
    }
  ): void {
    this.getExtraState = fn;
  }

  setWorkspaceFilter(ws: WorkspaceName | 'All'): void {
    this.activeWorkspace = ws;
    this.onChanged();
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

  create(rawUrl?: string, mode: TabMode = 'normal'): string {
    const id = `tab-${++this.counter}`;
    const partition = partitionForTab(id, mode);

    const workspace: WorkspaceName =
      this.activeWorkspace === 'All' ? 'Work' : this.activeWorkspace;

    const tab: ManagedTab = {
      id,
      mode,
      workspace,
      partition,
      view: null,
      savedUrl: rawUrl && rawUrl.trim().length > 0 ? toUrl(rawUrl, this.searchEngine) : '',
      savedTitle: mode === 'private' ? 'Private Tab' : 'New Tab',
      isSleeping: false,
      lastActiveAt: Date.now(),
      blockedCount: 0,
      loadStartedAt: null,
      loadMs: null,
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
        if (prev.view) this.win.contentView.removeChildView(prev.view);
      }
    }

    if (next.isSleeping || !next.view) {
      next.isSleeping = false;
      next.view = this.createViewForTab(next);
      this.loadInitialContent(next);
    }

    next.lastActiveAt = Date.now();
    this.activeTabId = id;
    this.win.contentView.addChildView(next.view);
    next.view.setBounds(this.getContentRect());
    this.onChanged();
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

    const nextId = nextActiveTabId(this.order, id, this.activeTabId);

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
  }

  layout(): void {
    const active = this.activeTab();
    if (active?.view) {
      active.view.setBounds(this.getContentRect());
    }
  }

  navigate(rawInput: string): void {
    const active = this.activeTab();
    if (!active?.view) return;
    active.blockedCount = 0;
    void active.view.webContents.loadURL(toUrl(rawInput, this.searchEngine));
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

  setSearchEngine(engine: SearchEngine): void {
    this.searchEngine = engine;
    for (const partition of this.preparedPartitions) {
      this.preconnectSearch(session.fromPartition(partition));
    }
    const active = this.activeTab();
    if (active?.view && active.view.webContents.getURL().startsWith(this.homeFileUrl)) {
      void active.view.webContents.loadFile(this.homeHtmlPath, {
        query: { engine: this.searchEngine, mode: active.mode },
      });
    }
    this.onChanged();
  }

  incrementBlockedCount(webContentsId: number): void {
    for (const tab of this.tabs.values()) {
      if (tab.view && tab.view.webContents.id === webContentsId) {
        tab.blockedCount += 1;
        this.onChanged();
        return;
      }
    }
  }

  getPageUrlByWebContentsId(webContentsId: number): string | undefined {
    for (const tab of this.tabs.values()) {
      if (tab.view && tab.view.webContents.id === webContentsId) {
        return tab.view.webContents.getURL();
      }
    }
    return undefined;
  }

  findTabByWebContentsId(webContentsId: number): { mode: TabMode; partition: string } {
    for (const tab of this.tabs.values()) {
      if (tab.view && tab.view.webContents.id === webContentsId) {
        return { mode: tab.mode, partition: tab.partition };
      }
    }
    return { mode: 'normal', partition: 'persist:main' };
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  getSleepCandidates(): SleepCandidate[] {
    const list: SleepCandidate[] = [];
    for (const id of this.order) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      const wc = tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
      list.push({
        id: tab.id,
        isActive: tab.id === this.activeTabId,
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
          mode: tab.mode,
          workspace: tab.workspace,
          canGoBack: false,
          canGoForward: false,
          isLoading: false,
          isSleeping: true,
          blockedCount: tab.blockedCount,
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
        mode: tab.mode,
        workspace: tab.workspace,
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        isLoading: wc.isLoading(),
        isSleeping: false,
        blockedCount: tab.blockedCount,
        loadMs: tab.loadMs,
      });
    }
    const extra = this.getExtraState();
    const activeUrl = this.activeTab()?.view?.webContents.getURL();
    return {
      tabs,
      activeTabId: this.activeTabId,
      activeWorkspace: this.activeWorkspace,
      searchEngine: this.searchEngine,
      shieldEnabled: this.shield.isEnabled(),
      activeSiteAllowed: this.shield.isSiteAllowed(activeUrl),
      totalBlocked: this.shield.getTotalBlocked(),
      hasApiKey: extra.hasApiKey,
      bookmarks: extra.bookmarks,
      history: extra.history,
      mcpPort: extra.mcpPort,
      resources: this.getResourcesSummary(),
      agents: extra.agents,
    };
  }

  private createViewForTab(tab: ManagedTab): WebContentsView {
    const ses = session.fromPartition(tab.partition);
    if (!this.preparedPartitions.has(tab.partition)) {
      hardenSession(ses, false, this.appName);
      this.shield.attachToSession(ses, (wcId) => this.getPageUrlByWebContentsId(wcId));
      this.preconnectSearch(ses);
      this.preparedPartitions.add(tab.partition);
    }

    const view = new WebContentsView({ webPreferences: webTabPreferences(tab.partition) });
    view.setBorderRadius(12);
    const wc = view.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');

    wc.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        tab.blockedCount = 0;
      }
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
    wc.on('did-navigate', this.onChanged);
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame && tab.mode === 'normal' && isSafeWebUrl(url) && this.onVisit) {
        this.onVisit(url, wc.getTitle() || url);
      }
      this.onChanged();
    });
    wc.on('page-title-updated', this.onChanged);
    return view;
  }

  private loadInitialContent(tab: ManagedTab): void {
    if (!tab.view) return;
    if (tab.savedUrl) {
      void tab.view.webContents.loadURL(tab.savedUrl);
    } else {
      void tab.view.webContents.loadFile(this.homeHtmlPath, {
        query: { engine: this.searchEngine, mode: tab.mode },
      });
    }
  }

  private preconnectSearch(ses: Electron.Session): void {
    try {
      ses.preconnect({ url: searchOrigin(this.searchEngine), numSockets: 2 });
    } catch {
      // Preconnect is an optimization; ignore if session is not ready
    }
  }

  private activeTab(): ManagedTab | undefined {
    return this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
  }
}
