type TabMode = 'normal' | 'private' | 'agent';
type SearchEngine = 'duckduckgo' | 'google';

interface TabInfo {
  id: string;
  title: string;
  url: string;
  mode: TabMode;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
}

interface BrowserState {
  tabs: TabInfo[];
  activeTabId: string | null;
  searchEngine: SearchEngine;
}

interface GlanceBridge {
  createTab(mode?: TabMode, url?: string): Promise<string>;
  activateTab(id: string): Promise<void>;
  closeTab(id: string): Promise<void>;
  navigate(input: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  setSearchEngine(engine: SearchEngine): Promise<void>;
  getState(): Promise<BrowserState>;
  onStateChange(listener: (state: BrowserState) => void): () => void;
  onFocusAddressBar(listener: () => void): () => void;
}

declare global {
  interface Window {
    glance: GlanceBridge;
  }
}

const tabList = document.getElementById('tab-list') as HTMLDivElement;
const newTabBtn = document.getElementById('new-tab-btn') as HTMLButtonElement;
const newPrivateBtn = document.getElementById('new-private-btn') as HTMLButtonElement;
const backBtn = document.getElementById('back-btn') as HTMLButtonElement;
const fwdBtn = document.getElementById('fwd-btn') as HTMLButtonElement;
const reloadBtn = document.getElementById('reload-btn') as HTMLButtonElement;
const urlForm = document.getElementById('url-form') as HTMLFormElement;
const urlInput = document.getElementById('url-input') as HTMLInputElement;
const engineSelect = document.getElementById('engine-select') as HTMLSelectElement;
const statusBadge = document.getElementById('status-badge') as HTMLSpanElement;

function focusUrlBar(): void {
  urlInput.focus();
  urlInput.select();
}

function render(state: BrowserState): void {
  tabList.replaceChildren();
  for (const tab of state.tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === state.activeTabId ? ' active' : '') + (tab.mode === 'private' ? ' private' : '');
    el.addEventListener('click', () => void window.glance.activateTab(tab.id));

    if (tab.mode === 'private') {
      const icon = document.createElement('span');
      icon.textContent = '🕶';
      el.appendChild(icon);
    }

    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = tab.isLoading ? `… ${tab.title}` : tab.title;
    el.appendChild(title);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tab-close';
    close.textContent = '×';
    close.title = 'Close tab';
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      void window.glance.closeTab(tab.id);
    });
    el.appendChild(close);

    tabList.appendChild(el);
  }

  const active = state.tabs.find((t) => t.id === state.activeTabId);
  backBtn.disabled = !active?.canGoBack;
  fwdBtn.disabled = !active?.canGoForward;
  reloadBtn.textContent = active?.isLoading ? '…' : '⟳';
  engineSelect.value = state.searchEngine;

  if (active && document.activeElement !== urlInput) {
    urlInput.value = active.url;
  }

  const isPrivate = active?.mode === 'private';
  statusBadge.textContent = isPrivate ? '🕶 Private (RAM only)' : '🛡 Sandboxed';
  statusBadge.className = isPrivate ? 'badge private' : 'badge';
  document.title = active?.title ? `${active.title} — Glance` : 'Glance';
}

newTabBtn.addEventListener('click', () => void window.glance.createTab('normal'));
newPrivateBtn.addEventListener('click', () => void window.glance.createTab('private'));

urlForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void window.glance.navigate(urlInput.value);
  urlInput.blur();
});

engineSelect.addEventListener('change', () => {
  const engine = engineSelect.value === 'google' ? 'google' : 'duckduckgo';
  void window.glance.setSearchEngine(engine);
});

backBtn.addEventListener('click', () => void window.glance.back());
fwdBtn.addEventListener('click', () => void window.glance.forward());
reloadBtn.addEventListener('click', () => void window.glance.reload());

window.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'l') {
    event.preventDefault();
    focusUrlBar();
  }
});

window.glance.onFocusAddressBar(focusUrlBar);
window.glance.onStateChange(render);
void window.glance.getState().then(render);

export {};
