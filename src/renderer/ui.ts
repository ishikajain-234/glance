type TabMode = 'normal' | 'private' | 'agent';
type SearchEngine = 'brave' | 'duckduckgo' | 'google';

interface TabInfo {
  id: string;
  title: string;
  url: string;
  mode: TabMode;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  isSleeping: boolean;
  blockedCount: number;
  loadMs: number | null;
}

interface ResourceSummary {
  totalRamMb: number;
  savedRamMb: number;
  sleepingCount: number;
  sleepMinutes: number;
}

interface BrowserState {
  tabs: TabInfo[];
  activeTabId: string | null;
  searchEngine: SearchEngine;
  shieldEnabled: boolean;
  totalBlocked: number;
  resources: ResourceSummary;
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
  toggleShield(): Promise<void>;
  setSleepMinutes(minutes: number): Promise<void>;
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
const shieldBtn = document.getElementById('shield-btn') as HTMLButtonElement;
const statusPrivacy = document.getElementById('status-privacy') as HTMLSpanElement;
const statusLoad = document.getElementById('status-load') as HTMLSpanElement;
const statusRam = document.getElementById('status-ram') as HTMLSpanElement;
const sleepSelect = document.getElementById('sleep-select') as HTMLSelectElement;

function focusUrlBar(): void {
  urlInput.focus();
  urlInput.select();
}

function render(state: BrowserState): void {
  tabList.replaceChildren();
  for (const tab of state.tabs) {
    const el = document.createElement('div');
    el.className =
      'tab' +
      (tab.id === state.activeTabId ? ' active' : '') +
      (tab.mode === 'private' ? ' private' : '') +
      (tab.isSleeping ? ' sleeping' : '');
    el.addEventListener('click', () => void window.glance.activateTab(tab.id));

    if (tab.isSleeping) {
      const zzz = document.createElement('span');
      zzz.textContent = '💤';
      el.appendChild(zzz);
    } else if (tab.mode === 'private') {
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
  sleepSelect.value = String(state.resources.sleepMinutes);

  if (active && document.activeElement !== urlInput) {
    urlInput.value = active.url;
  }

  const isPrivate = active?.mode === 'private';
  const blockedHere = active?.blockedCount ?? 0;
  if (!state.shieldEnabled) {
    shieldBtn.textContent = '🛡 Off';
    shieldBtn.className = 'badge off';
  } else if (isPrivate) {
    shieldBtn.textContent = `🕶 Private · 🛡 ${blockedHere}`;
    shieldBtn.className = 'badge private';
  } else {
    shieldBtn.textContent = `🛡 ${blockedHere}`;
    shieldBtn.className = 'badge';
  }

  statusPrivacy.textContent = `🛡 Blocked: ${state.totalBlocked}`;
  statusLoad.textContent = active?.loadMs != null ? `⚡ ${active.loadMs} ms` : '⚡ —';
  const { totalRamMb, savedRamMb, sleepingCount } = state.resources;
  statusRam.textContent =
    sleepingCount > 0
      ? `RAM: ${totalRamMb} MB · 💤 ${sleepingCount} sleeping (~${savedRamMb} MB freed)`
      : `RAM: ${totalRamMb} MB`;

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
  const val = engineSelect.value;
  const engine: SearchEngine = val === 'google' || val === 'duckduckgo' ? val : 'brave';
  void window.glance.setSearchEngine(engine);
});

shieldBtn.addEventListener('click', () => void window.glance.toggleShield());

sleepSelect.addEventListener('change', () => {
  const mins = Number(sleepSelect.value);
  if (Number.isFinite(mins)) void window.glance.setSleepMinutes(mins);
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
