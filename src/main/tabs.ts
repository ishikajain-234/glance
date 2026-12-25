import { BaseWindow, session, WebContentsView } from 'electron';
import { BrowserState, TabInfo, TabMode } from '../shared/types';
import { toUrl } from '../shared/url';
import { hardenSession, webTabPreferences } from './security';

const DEFAULT_HOME_URL = 'https://duckduckgo.com/';

interface ManagedTab {
  id: string;
  mode: TabMode;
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
  private activeTabId: string | null = null;
  private counter = 0;

  constructor(
    private readonly win: BaseWindow,
    private readonly getContentRect: () => Electron.Rectangle,
    private readonly onChanged: () => void
  ) {}

  create(rawUrl?: string, mode: TabMode = 'normal'): string {
    const id = `tab-${++this.counter}`;
    const partition = partitionForTab(id, mode);

    if (!this.hardenedPartitions.has(partition)) {
      hardenSession(session.fromPartition(partition), false);
      this.hardenedPartitions.add(partition);
    }

    const view = new WebContentsView({ webPreferences: webTabPreferences(partition) });
    const tab: ManagedTab = { id, mode, view };
    this.tabs.set(id, tab);
    this.order.push(id);

    const wc = view.webContents;
    wc.on('did-navigate', this.onChanged);
    wc.on('did-navigate-in-page', this.onChanged);
    wc.on('page-title-updated', this.onChanged);
    wc.on('did-start-loading', this.onChanged);
    wc.on('did-stop-loading', this.onChanged);

    this.activate(id);
    const targetUrl = rawUrl ? toUrl(rawUrl) : DEFAULT_HOME_URL;
    void wc.loadURL(targetUrl);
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
      this.create(DEFAULT_HOME_URL, 'normal');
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
    void active.view.webContents.loadURL(toUrl(rawInput));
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

  findModeByWebContentsId(webContentsId: number): TabMode {
    for (const tab of this.tabs.values()) {
      if (tab.view.webContents.id === webContentsId) return tab.mode;
    }
    return 'normal';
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
      tabs.push({
        id: tab.id,
        title: wc.getTitle() || (tab.mode === 'private' ? 'Private Tab' : 'New Tab'),
        url: wc.getURL() || DEFAULT_HOME_URL,
        mode: tab.mode,
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        isLoading: wc.isLoading(),
      });
    }
    return { tabs, activeTabId: this.activeTabId };
  }

  private activeTab(): ManagedTab | undefined {
    return this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
  }
}
