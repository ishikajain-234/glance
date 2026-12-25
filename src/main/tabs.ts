import { pathToFileURL } from 'node:url';
import { BaseWindow, session, WebContentsView } from 'electron';
import { BrowserState, TabInfo, TabMode } from '../shared/types';
import { SearchEngine, toUrl } from '../shared/url';
import { hardenSession, webTabPreferences } from './security';

interface ManagedTab {
  id: string;
  mode: TabMode;
  partition: string;
  view: WebContentsView;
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
  private readonly hardenedPartitions = new Set<string>();
  private readonly homeFileUrl: string;
  private activeTabId: string | null = null;
  private searchEngine: SearchEngine = 'duckduckgo';
  private counter = 0;

  constructor(
    private readonly win: BaseWindow,
    private readonly appName: string,
    private readonly homeHtmlPath: string,
    private readonly getContentRect: () => Electron.Rectangle,
    private readonly onChanged: () => void
  ) {
    this.homeFileUrl = pathToFileURL(homeHtmlPath).href;
  }

  create(rawUrl?: string, mode: TabMode = 'normal'): string {
    const id = `tab-${++this.counter}`;
    const partition = partitionForTab(id, mode);

    if (!this.hardenedPartitions.has(partition)) {
      hardenSession(session.fromPartition(partition), false, this.appName);
      this.hardenedPartitions.add(partition);
    }

    const view = new WebContentsView({ webPreferences: webTabPreferences(partition) });
    const tab: ManagedTab = { id, mode, partition, view };
    this.tabs.set(id, tab);
    this.order.push(id);

    const wc = view.webContents;
    wc.on('did-navigate', this.onChanged);
    wc.on('did-navigate-in-page', this.onChanged);
    wc.on('page-title-updated', this.onChanged);
    wc.on('did-start-loading', this.onChanged);
    wc.on('did-stop-loading', this.onChanged);

    this.activate(id);
    if (rawUrl && rawUrl.trim().length > 0) {
      void wc.loadURL(toUrl(rawUrl, this.searchEngine));
    } else {
      void wc.loadFile(this.homeHtmlPath, { query: { engine: this.searchEngine, mode } });
    }
    return id;
  }

  activate(id: string): void {
    const next = this.tabs.get(id);
    if (!next) return;

    if (this.activeTabId && this.activeTabId !== id) {
      const prev = this.tabs.get(this.activeTabId);
      if (prev) {
        this.win.contentView.removeChildView(prev.view);
      }
    }

    this.activeTabId = id;
    this.win.contentView.addChildView(next.view);
    next.view.setBounds(this.getContentRect());
    this.onChanged();
  }

  close(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab) return;

    const nextId = nextActiveTabId(this.order, id, this.activeTabId);

    this.win.contentView.removeChildView(tab.view);
    tab.view.webContents.close();
    this.tabs.delete(id);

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
    if (active) {
      active.view.setBounds(this.getContentRect());
    }
  }

  navigate(rawInput: string): void {
    const active = this.activeTab();
    if (!active) return;
    void active.view.webContents.loadURL(toUrl(rawInput, this.searchEngine));
  }

  back(): void {
    const wc = this.activeTab()?.view.webContents;
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  }

  forward(): void {
    const wc = this.activeTab()?.view.webContents;
    if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  }

  reload(): void {
    this.activeTab()?.view.webContents.reload();
  }

  setSearchEngine(engine: SearchEngine): void {
    this.searchEngine = engine;
    const active = this.activeTab();
    if (active && active.view.webContents.getURL().startsWith(this.homeFileUrl)) {
      void active.view.webContents.loadFile(this.homeHtmlPath, {
        query: { engine: this.searchEngine, mode: active.mode },
      });
    }
    this.onChanged();
  }

  findTabByWebContentsId(webContentsId: number): { mode: TabMode; partition: string } {
    for (const tab of this.tabs.values()) {
      if (tab.view.webContents.id === webContentsId) {
        return { mode: tab.mode, partition: tab.partition };
      }
    }
    return { mode: 'normal', partition: 'persist:main' };
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  getState(): BrowserState {
    const tabs: TabInfo[] = [];
    for (const id of this.order) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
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
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        isLoading: wc.isLoading(),
      });
    }
    return { tabs, activeTabId: this.activeTabId, searchEngine: this.searchEngine };
  }

  private activeTab(): ManagedTab | undefined {
    return this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
  }
}
