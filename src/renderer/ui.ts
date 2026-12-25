import { MicVoiceRecorder, TabCaptionSession } from './audio-capture.js';

type TabMode = 'normal' | 'private' | 'agent';
type SearchEngine = 'brave' | 'duckduckgo' | 'google';
type WorkspaceName = 'Work' | 'Study' | 'Personal';

interface TabInfo {
  id: string;
  title: string;
  url: string;
  mode: TabMode;
  workspace: WorkspaceName;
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

interface ConsentPreview {
  title: string;
  url: string;
  estimatedTokens: number;
  redactedCount: number;
  injectionWarning: string | null;
  snippet: string;
}

interface ResearchAnswer {
  model: string;
  answer: string;
  tokens: number;
  redactedCount: number;
  injectionWarning: string | null;
  sources: Array<{ index: number; tabId: string; title: string }>;
}

interface AgentRunState {
  id: string;
  status: string;
  tabId: string;
  goal: string;
  step: number;
  maxSteps: number;
  tokens: number;
  model: string;
  logs: string[];
  pendingApproval: string | null;
  handoffReason: string | null;
  finalAnswer: string | null;
}

interface BookmarkEntry {
  url: string;
  title: string;
  addedAt: number;
}

interface HistoryEntry {
  url: string;
  title: string;
  visitedAt: number;
}

interface BrowserState {
  tabs: TabInfo[];
  activeTabId: string | null;
  activeWorkspace: WorkspaceName | 'All';
  searchEngine: SearchEngine;
  shieldEnabled: boolean;
  activeSiteAllowed: boolean;
  totalBlocked: number;
  hasApiKey: boolean;
  bookmarks: BookmarkEntry[];
  history: HistoryEntry[];
  mcpPort: number | null;
  resources: ResourceSummary;
  agents: {
    runs: AgentRunState[];
    selectedRunId: string | null;
  };
}

interface TranscribeResult {
  model: string;
  text: string;
  tokens: number;
}

interface VoiceCommandResult {
  transcript: string;
  route: string;
  reply: string;
  tokens: number;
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
  toggleSiteShield(): Promise<void>;
  setWorkspace(workspace: WorkspaceName | 'All'): Promise<void>;
  toggleBookmark(): Promise<void>;
  clearHistory(): Promise<void>;
  setSleepMinutes(minutes: number): Promise<void>;
  setSidebarOpen(open: boolean): Promise<void>;
  setPanelOpen(open: boolean): Promise<void>;
  setCaptionsOpen(open: boolean): Promise<void>;
  saveApiKey(apiKey: string, persist: boolean): Promise<{ ok: boolean; model: string | null }>;
  previewPage(): Promise<ConsentPreview>;
  askPage(question: string | null): Promise<ResearchAnswer>;
  researchTabs(tabIds: string[], question: string): Promise<ResearchAnswer>;
  transcribeAudio(wavBase64: string): Promise<TranscribeResult>;
  summarizeTranscript(transcript: string): Promise<ResearchAnswer>;
  runVoiceCommand(wavBase64: string): Promise<VoiceCommandResult>;
  agentStart(goal: string, startUrl?: string): Promise<string>;
  agentSelect(runId: string): Promise<void>;
  agentPause(runId?: string): Promise<void>;
  agentResume(runId?: string): Promise<void>;
  agentStop(runId?: string): Promise<void>;
  agentApprove(allowed: boolean, runId?: string): Promise<void>;
  getState(): Promise<BrowserState>;
  onStateChange(listener: (state: BrowserState) => void): () => void;
  onFocusAddressBar(listener: () => void): () => void;
  onTogglePanel(listener: () => void): () => void;
  onToggleSidebar(listener: () => void): () => void;
}

declare global {
  interface Window {
    glance: GlanceBridge;
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const sidebarToggleBtn = $<HTMLButtonElement>('sidebar-toggle-btn');
const leftSidebar = $<HTMLElement>('left-sidebar');
const titlebarUrlHint = $<HTMLDivElement>('titlebar-url-hint');
const tabList = $<HTMLDivElement>('tab-list');
const sidebarFilter = $<HTMLInputElement>('sidebar-filter');
const libraryList = $<HTMLDivElement>('library-list');
const clearHistoryBtn = $<HTMLButtonElement>('clear-history-btn');
const bookmarkBtn = $<HTMLButtonElement>('bookmark-btn');
const newTabBtn = $<HTMLButtonElement>('new-tab-btn');
const newPrivateBtn = $<HTMLButtonElement>('new-private-btn');
const backBtn = $<HTMLButtonElement>('back-btn');
const fwdBtn = $<HTMLButtonElement>('fwd-btn');
const reloadBtn = $<HTMLButtonElement>('reload-btn');
const urlForm = $<HTMLFormElement>('url-form');
const urlInput = $<HTMLInputElement>('url-input');
const engineSelect = $<HTMLSelectElement>('engine-select');
const shieldBtn = $<HTMLButtonElement>('shield-btn');
const ccToggleBtn = $<HTMLButtonElement>('cc-toggle-btn');
const voiceToggleBtn = $<HTMLButtonElement>('voice-toggle-btn');
const aiToggleBtn = $<HTMLButtonElement>('ai-toggle-btn');
const sidePanel = $<HTMLElement>('side-panel');
const missingKeyBanner = $<HTMLDivElement>('missing-key-banner');
const gotoKeyBtn = $<HTMLButtonElement>('goto-key-btn');
const captionsBar = $<HTMLElement>('captions-bar');
const captionsText = $<HTMLSpanElement>('captions-text');
const captionsStats = $<HTMLSpanElement>('captions-stats');
const captionsSummarizeBtn = $<HTMLButtonElement>('captions-summarize-btn');
const captionsCloseBtn = $<HTMLButtonElement>('captions-close-btn');

const previewBtn = $<HTMLButtonElement>('preview-btn');
const summarizeBtn = $<HTMLButtonElement>('summarize-btn');
const consentBox = $<HTMLDivElement>('consent-box');
const askForm = $<HTMLFormElement>('ask-form');
const askInput = $<HTMLTextAreaElement>('ask-input');
const askOutput = $<HTMLDivElement>('ask-output');

const researchTabList = $<HTMLDivElement>('research-tab-list');
const researchForm = $<HTMLFormElement>('research-form');
const researchInput = $<HTMLTextAreaElement>('research-input');
const researchOutput = $<HTMLDivElement>('research-output');

const agentForm = $<HTMLFormElement>('agent-form');
const agentUrlInput = $<HTMLInputElement>('agent-url-input');
const agentGoalInput = $<HTMLTextAreaElement>('agent-goal-input');
const agentStartBtn = $<HTMLButtonElement>('agent-start-btn');
const agentPauseBtn = $<HTMLButtonElement>('agent-pause-btn');
const agentStopBtn = $<HTMLButtonElement>('agent-stop-btn');
const agentRunsList = $<HTMLDivElement>('agent-runs-list');
const agentMeta = $<HTMLDivElement>('agent-meta');
const agentApprovalCard = $<HTMLDivElement>('agent-approval-card');
const agentApprovalText = $<HTMLDivElement>('agent-approval-text');
const agentAllowBtn = $<HTMLButtonElement>('agent-allow-btn');
const agentDenyBtn = $<HTMLButtonElement>('agent-deny-btn');
const agentHandoffCard = $<HTMLDivElement>('agent-handoff-card');
const agentHandoffText = $<HTMLDivElement>('agent-handoff-text');
const agentContinueBtn = $<HTMLButtonElement>('agent-continue-btn');
const agentAnswer = $<HTMLDivElement>('agent-answer');
const agentLogs = $<HTMLPreElement>('agent-logs');
const panelVoiceBtn = $<HTMLButtonElement>('panel-voice-btn');
const voiceSpeakToggle = $<HTMLInputElement>('voice-speak-toggle');
const voiceStatus = $<HTMLDivElement>('voice-status');

const keyForm = $<HTMLFormElement>('key-form');
const keyInput = $<HTMLInputElement>('key-input');
const keyPersist = $<HTMLInputElement>('key-persist');
const keyStatus = $<HTMLDivElement>('key-status');
const siteShieldBtn = $<HTMLButtonElement>('site-shield-btn');
const mcpStatus = $<HTMLDivElement>('mcp-status');

const statusPrivacy = $<HTMLSpanElement>('status-privacy');
const statusLoad = $<HTMLSpanElement>('status-load');
const statusRam = $<HTMLSpanElement>('status-ram');
const sleepSelect = $<HTMLSelectElement>('sleep-select');

let sidebarOpen = true;
let panelOpen = false;
let activePane = 'ask';
let activeLibTab: 'bookmarks' | 'history' = 'bookmarks';
let filterText = '';
let latestState: BrowserState | null = null;

function selectPane(name: string): void {
  activePane = name;
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('.panel-tab'))) {
    b.classList.toggle('active', b.dataset.panel === name);
  }
  for (const pane of Array.from(document.querySelectorAll<HTMLElement>('.pane'))) {
    pane.classList.toggle('hidden', pane.id !== `pane-${name}`);
  }
  if (latestState) {
    missingKeyBanner.classList.toggle('hidden', latestState.hasApiKey || activePane === 'key');
  }
}

function toggleSidebar(): void {
  sidebarOpen = !sidebarOpen;
  leftSidebar.classList.toggle('hidden', !sidebarOpen);
  void window.glance.setSidebarOpen(sidebarOpen);
}

function togglePanel(): void {
  panelOpen = !panelOpen;
  sidePanel.classList.toggle('hidden', !panelOpen);
  aiToggleBtn.classList.toggle('open', panelOpen);
  if (panelOpen && latestState && !latestState.hasApiKey) {
    selectPane('key');
  }
  void window.glance.setPanelOpen(panelOpen);
}

function requireKeyInUi(reason: string): boolean {
  if (latestState?.hasApiKey) return true;
  if (!panelOpen) togglePanel();
  selectPane('key');
  keyStatus.textContent = `🔑 ${reason}`;
  return false;
}

function renderAnswer(target: HTMLDivElement, res: ResearchAnswer): void {
  target.replaceChildren();
  if (res.injectionWarning) {
    const warn = document.createElement('div');
    warn.className = 'card alert';
    warn.textContent = `⚠️ ${res.injectionWarning}`;
    target.appendChild(warn);
  }
  const meta = document.createElement('div');
  meta.className = 'pane-note';
  meta.textContent = `${res.model} · ${res.tokens} tokens · ${res.redactedCount} PII masked`;
  target.appendChild(meta);

  const body = document.createElement('div');
  body.textContent = res.answer;
  target.appendChild(body);

  if (res.sources.length > 0) {
    const srcRow = document.createElement('div');
    srcRow.className = 'source-row';
    for (const s of res.sources) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cite-btn';
      btn.textContent = `[${s.index}] ${s.title.slice(0, 28)}`;
      btn.addEventListener('click', () => void window.glance.activateTab(s.tabId));
      srcRow.appendChild(btn);
    }
    target.appendChild(srcRow);
  }
}

function renderLibrary(state: BrowserState): void {
  const q = filterText.trim().toLowerCase();
  const items = activeLibTab === 'bookmarks' ? state.bookmarks : state.history;
  const filtered = q
    ? items.filter((i) => i.title.toLowerCase().includes(q) || i.url.toLowerCase().includes(q))
    : items;

  libraryList.replaceChildren();
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pane-note';
    empty.textContent = activeLibTab === 'bookmarks' ? 'No bookmarks yet (click ☆).' : 'No history yet.';
    libraryList.appendChild(empty);
    return;
  }

  for (const item of filtered.slice(0, 40)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lib-item';
    btn.textContent = item.title || item.url;
    btn.title = item.url;
    btn.addEventListener('click', () => void window.glance.createTab('normal', item.url));
    libraryList.appendChild(btn);
  }
}

function render(state: BrowserState): void {
  latestState = state;
  for (const pill of Array.from(document.querySelectorAll<HTMLButtonElement>('.ws-pill'))) {
    pill.classList.toggle('active', pill.dataset.ws === state.activeWorkspace);
  }

  const q = filterText.trim().toLowerCase();
  tabList.replaceChildren();
  for (const tab of state.tabs) {
    const matchesWs = state.activeWorkspace === 'All' || tab.workspace === state.activeWorkspace || tab.id === state.activeTabId;
    const matchesFilter = !q || tab.title.toLowerCase().includes(q) || tab.url.toLowerCase().includes(q);
    if (!matchesWs || !matchesFilter) continue;

    const el = document.createElement('div');
    el.className =
      'tab' +
      (tab.id === state.activeTabId ? ' active' : '') +
      (tab.mode === 'private' ? ' private' : '') +
      (tab.mode === 'agent' ? ' agent' : '') +
      (tab.isSleeping ? ' sleeping' : '');
    el.addEventListener('click', () => void window.glance.activateTab(tab.id));

    if (tab.isSleeping || tab.mode !== 'normal') {
      const icon = document.createElement('span');
      icon.textContent = tab.isSleeping ? '💤' : tab.mode === 'private' ? '🕶' : '🤖';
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

  renderLibrary(state);

  const prevChecked = new Set(
    Array.from(researchTabList.querySelectorAll<HTMLInputElement>('input:checked')).map((i) => i.value)
  );
  researchTabList.replaceChildren();
  for (const tab of state.tabs) {
    if (tab.isSleeping) continue;
    const label = document.createElement('label');
    label.className = 'checkbox-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = tab.id;
    cb.checked = prevChecked.size > 0 ? prevChecked.has(tab.id) : tab.id === state.activeTabId;
    const txt = document.createElement('span');
    txt.textContent = tab.title.slice(0, 38);
    label.append(cb, txt);
    researchTabList.appendChild(label);
  }

  const active = state.tabs.find((t) => t.id === state.activeTabId);
  backBtn.disabled = !active?.canGoBack;
  fwdBtn.disabled = !active?.canGoForward;
  reloadBtn.textContent = active?.isLoading ? '…' : '⟳';
  const bookmarked = Boolean(active?.url && state.bookmarks.some((b) => b.url === active.url));
  bookmarkBtn.textContent = bookmarked ? '★' : '☆';
  engineSelect.value = state.searchEngine;
  sleepSelect.value = String(state.resources.sleepMinutes);
  titlebarUrlHint.textContent = active?.url || active?.title || '';

  if (active && document.activeElement !== urlInput) {
    urlInput.value = active.url;
  }

  const blockedHere = active?.blockedCount ?? 0;
  if (!state.shieldEnabled || state.activeSiteAllowed) {
    shieldBtn.textContent = state.activeSiteAllowed ? '🛡 Site Allowed' : '🛡 Off';
    shieldBtn.className = 'badge off';
  } else if (active?.mode === 'private') {
    shieldBtn.textContent = `🕶 Private · 🛡 ${blockedHere}`;
    shieldBtn.className = 'badge private';
  } else {
    shieldBtn.textContent = `🛡 ${blockedHere}`;
    shieldBtn.className = 'badge';
  }

  siteShieldBtn.textContent = state.activeSiteAllowed
    ? 'Shield bypassed for this site (click to re-enable)'
    : 'Shield active for this site (click to allow site)';

  statusPrivacy.textContent = `🛡 Blocked: ${state.totalBlocked}`;
  statusLoad.textContent = active?.loadMs != null ? `⚡ ${active.loadMs} ms` : '⚡ —';
  const { totalRamMb, savedRamMb, sleepingCount } = state.resources;
  statusRam.textContent =
    sleepingCount > 0
      ? `RAM: ${totalRamMb} MB · 💤 ${sleepingCount} sleeping (~${savedRamMb} MB freed)`
      : `RAM: ${totalRamMb} MB`;

  missingKeyBanner.classList.toggle('hidden', state.hasApiKey || activePane === 'key');
  aiToggleBtn.textContent = state.hasApiKey ? '✨ AI' : '🔑 AI';
  if (!state.hasApiKey && keyStatus.textContent.startsWith('No API key')) {
    keyStatus.textContent = 'No API key saved yet. Paste a free Google AI Studio key above.';
  } else if (state.hasApiKey && !keyStatus.textContent.includes('verified')) {
    keyStatus.textContent = '✅ Gemini API key active (ready for Ask, Research, Agent, CC & Voice).';
  }

  mcpStatus.textContent = state.mcpPort
    ? `Listening on 127.0.0.1:${state.mcpPort} (token in ~/.glance/bridge.json)`
    : 'Bridge inactive';

  // Multi-agent dashboard
  agentRunsList.replaceChildren();
  for (const r of state.agents.runs) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'agent-run-chip' + (r.id === state.agents.selectedRunId ? ' active' : '');
    chip.textContent = `🤖 ${r.status.toUpperCase()} · ${r.goal.slice(0, 32)} (${r.step}/${r.maxSteps})`;
    chip.addEventListener('click', () => void window.glance.agentSelect(r.id));
    agentRunsList.appendChild(chip);
  }

  const ag = state.agents.runs.find((r) => r.id === state.agents.selectedRunId) ?? state.agents.runs[0];
  if (!ag) {
    agentStartBtn.disabled = false;
    agentPauseBtn.disabled = true;
    agentStopBtn.disabled = true;
    agentMeta.textContent = 'Idle · Start one or more concurrent 🤖 agents';
    agentApprovalCard.classList.add('hidden');
    agentHandoffCard.classList.add('hidden');
    agentAnswer.textContent = '';
    agentLogs.textContent = '';
  } else {
    const busy = ['running', 'paused', 'awaiting_approval', 'awaiting_human'].includes(ag.status);
    agentStartBtn.disabled = false; // Allow spawning concurrent independent agents
    agentPauseBtn.textContent = ag.status === 'paused' ? 'Resume' : 'Pause';
    agentPauseBtn.disabled = !['running', 'paused'].includes(ag.status);
    agentStopBtn.disabled = !busy;
    agentMeta.textContent = `${ag.id} · ${ag.status} · Step ${ag.step}/${ag.maxSteps} · ${ag.tokens} tokens (${ag.model})`;
    agentApprovalCard.classList.toggle('hidden', !ag.pendingApproval);
    if (ag.pendingApproval) agentApprovalText.textContent = `⚠️ Confirm risky action: ${ag.pendingApproval}`;
    agentHandoffCard.classList.toggle('hidden', !ag.handoffReason);
    if (ag.handoffReason) agentHandoffText.textContent = `✋ Human needed in 🤖 tab: ${ag.handoffReason}`;
    agentAnswer.textContent = ag.finalAnswer ? `Answer: ${ag.finalAnswer}` : '';
    agentLogs.textContent = ag.logs.join('\n');
    agentLogs.scrollTop = agentLogs.scrollHeight;
  }

  document.title = active?.title ? `${active.title} — Glance` : 'Glance';
}

for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('.panel-tab'))) {
  btn.addEventListener('click', () => {
    if (btn.dataset.panel) selectPane(btn.dataset.panel);
  });
}

for (const pill of Array.from(document.querySelectorAll<HTMLButtonElement>('.ws-pill'))) {
  pill.addEventListener('click', () => {
    const ws = pill.dataset.ws as WorkspaceName | 'All';
    void window.glance.setWorkspace(ws);
  });
}

for (const lbtn of Array.from(document.querySelectorAll<HTMLButtonElement>('.lib-tab'))) {
  lbtn.addEventListener('click', () => {
    activeLibTab = lbtn.dataset.lib === 'history' ? 'history' : 'bookmarks';
    for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('.lib-tab'))) {
      b.classList.toggle('active', b === lbtn);
    }
    if (latestState) renderLibrary(latestState);
  });
}

sidebarFilter.addEventListener('input', () => {
  filterText = sidebarFilter.value;
  if (latestState) render(latestState);
});

gotoKeyBtn.addEventListener('click', () => selectPane('key'));
sidebarToggleBtn.addEventListener('click', toggleSidebar);
newTabBtn.addEventListener('click', () => void window.glance.createTab('normal'));
newPrivateBtn.addEventListener('click', () => void window.glance.createTab('private'));
bookmarkBtn.addEventListener('click', () => {
  const active = latestState?.tabs.find((t) => t.id === latestState?.activeTabId);
  if (!active?.url) {
    titlebarUrlHint.textContent = 'Open a website first to bookmark it';
    return;
  }
  void window.glance.toggleBookmark();
});
clearHistoryBtn.addEventListener('click', () => void window.glance.clearHistory());
siteShieldBtn.addEventListener('click', () => void window.glance.toggleSiteShield());
aiToggleBtn.addEventListener('click', togglePanel);

urlForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void window.glance.navigate(urlInput.value);
  urlInput.blur();
});

engineSelect.addEventListener('change', () => {
  const v = engineSelect.value;
  void window.glance.setSearchEngine(v === 'google' || v === 'duckduckgo' ? v : 'brave');
});

shieldBtn.addEventListener('click', () => void window.glance.toggleShield());
sleepSelect.addEventListener('change', () => {
  const mins = Number(sleepSelect.value);
  if (Number.isFinite(mins)) void window.glance.setSleepMinutes(mins);
});

backBtn.addEventListener('click', () => void window.glance.back());
fwdBtn.addEventListener('click', () => void window.glance.forward());
reloadBtn.addEventListener('click', () => void window.glance.reload());

previewBtn.addEventListener('click', async () => {
  consentBox.classList.remove('hidden');
  consentBox.textContent = 'Reading page snapshot…';
  try {
    const p = await window.glance.previewPage();
    consentBox.textContent =
      `Will send ~${p.estimatedTokens} tokens from "${p.title}" (${p.redactedCount} PII masked)` +
      (p.injectionWarning ? `\n⚠️ ${p.injectionWarning}` : '') +
      `\n\n${p.snippet}`;
  } catch (err) {
    consentBox.textContent = err instanceof Error ? err.message : String(err);
  }
});

summarizeBtn.addEventListener('click', async () => {
  askOutput.textContent = 'Summarizing…';
  try {
    renderAnswer(askOutput, await window.glance.askPage(null));
  } catch (err) {
    askOutput.textContent = err instanceof Error ? err.message : String(err);
  }
});

askForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const q = askInput.value.trim();
  if (!q) return;
  askOutput.textContent = 'Thinking…';
  try {
    renderAnswer(askOutput, await window.glance.askPage(q));
  } catch (err) {
    askOutput.textContent = err instanceof Error ? err.message : String(err);
  }
});

researchForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const ids = Array.from(researchTabList.querySelectorAll<HTMLInputElement>('input:checked')).map((i) => i.value);
  researchOutput.textContent = 'Synthesizing across tabs…';
  try {
    renderAnswer(researchOutput, await window.glance.researchTabs(ids, researchInput.value));
  } catch (err) {
    researchOutput.textContent = err instanceof Error ? err.message : String(err);
  }
});

agentForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void window.glance.agentStart(agentGoalInput.value, agentUrlInput.value || undefined).catch((err) => {
    agentAnswer.textContent = err instanceof Error ? err.message : String(err);
  });
});

agentPauseBtn.addEventListener('click', () => {
  const runId = latestState?.agents.selectedRunId ?? undefined;
  const run = latestState?.agents.runs.find((r) => r.id === runId);
  if (run?.status === 'paused') void window.glance.agentResume(runId);
  else void window.glance.agentPause(runId);
});
agentStopBtn.addEventListener('click', () => {
  void window.glance.agentStop(latestState?.agents.selectedRunId ?? undefined);
});
agentAllowBtn.addEventListener('click', () => {
  void window.glance.agentApprove(true, latestState?.agents.selectedRunId ?? undefined);
});
agentDenyBtn.addEventListener('click', () => {
  void window.glance.agentApprove(false, latestState?.agents.selectedRunId ?? undefined);
});
agentContinueBtn.addEventListener('click', () => {
  void window.glance.agentResume(latestState?.agents.selectedRunId ?? undefined);
});

keyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  keyStatus.textContent = 'Verifying Gemini API key…';
  try {
    const res = await window.glance.saveApiKey(keyInput.value, keyPersist.checked);
    keyInput.value = '';
    keyStatus.textContent = res.model
      ? `✅ Key verified! Ready (active model: ${res.model}).`
      : 'API key cleared.';
  } catch (err) {
    keyStatus.textContent = `❌ ${err instanceof Error ? err.message : String(err)}`;
  }
});

window.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'l') {
    event.preventDefault();
    if (!sidebarOpen) toggleSidebar();
    urlInput.focus();
    urlInput.select();
  }
});

window.glance.onFocusAddressBar(() => {
  if (!sidebarOpen) toggleSidebar();
  urlInput.focus();
  urlInput.select();
});
window.glance.onTogglePanel(togglePanel);
window.glance.onToggleSidebar(toggleSidebar);
window.glance.onStateChange(render);
void window.glance.getState().then(render);

// --- Live Captions & Voice Agent ---
let captionsOn = false;
let captionTokens = 0;
let silentChunksSkipped = 0;
let transcriptLines: string[] = [];

const captionSession = new TabCaptionSession(
  async (wavBase64) => {
    const res = await window.glance.transcribeAudio(wavBase64);
    captionTokens += res.tokens;
    if (res.text) {
      transcriptLines.push(res.text);
      captionsText.textContent = res.text;
    }
    captionsStats.textContent = `${captionTokens} tok · ${silentChunksSkipped} silent skipped`;
  },
  () => {
    silentChunksSkipped += 1;
    captionsStats.textContent = `${captionTokens} tok · ${silentChunksSkipped} silent skipped`;
  },
  (msg) => {
    captionsText.textContent = `Caption error: ${msg}`;
  }
);

async function toggleCaptions(): Promise<void> {
  if (captionsOn) {
    captionsOn = false;
    captionSession.stop();
    captionsBar.classList.add('hidden');
    ccToggleBtn.classList.remove('active');
    await window.glance.setCaptionsOpen(false);
    return;
  }

  if (!requireKeyInUi('Add a Gemini API key to enable Live Captions.')) return;

  captionsOn = true;
  captionTokens = 0;
  silentChunksSkipped = 0;
  transcriptLines = [];
  captionsText.textContent = 'Listening to active tab audio (silence skipped locally)…';
  captionsStats.textContent = '0 tok · 0 silent skipped';
  captionsBar.classList.remove('hidden');
  ccToggleBtn.classList.add('active');
  await window.glance.setCaptionsOpen(true);

  try {
    await captionSession.start();
  } catch (err) {
    captionsText.textContent = err instanceof Error ? err.message : String(err);
  }
}

ccToggleBtn.addEventListener('click', () => void toggleCaptions());
captionsCloseBtn.addEventListener('click', () => {
  if (captionsOn) void toggleCaptions();
});
captionsSummarizeBtn.addEventListener('click', async () => {
  if (!panelOpen) togglePanel();
  selectPane('ask');
  askOutput.textContent = 'Summarizing live captions…';
  try {
    const res = await window.glance.summarizeTranscript(transcriptLines.join(' '));
    renderAnswer(askOutput, res);
  } catch (err) {
    askOutput.textContent = err instanceof Error ? err.message : String(err);
  }
});

function speakReply(text: string): void {
  if (!voiceSpeakToggle.checked || typeof window.speechSynthesis === 'undefined') return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text.slice(0, 260));
  utter.rate = 1.05;
  window.speechSynthesis.speak(utter);
}

const micRecorder = new MicVoiceRecorder(
  (wavBase64) => {
    voiceToggleBtn.classList.remove('listening');
    voiceToggleBtn.textContent = '🎙 Voice';
    panelVoiceBtn.textContent = '🎙 Speak command';

    if (!wavBase64) {
      voiceStatus.textContent = 'No speech detected — skipped API call (0 tokens).';
      return;
    }

    voiceStatus.textContent = 'Transcribing…';
    void window.glance
      .runVoiceCommand(wavBase64)
      .then((res) => {
        voiceStatus.textContent = `"${res.transcript}" → ${res.route} (${res.tokens} tok)`;
        if (res.reply) {
          agentAnswer.textContent = res.reply;
          speakReply(res.reply);
        }
      })
      .catch((err) => {
        voiceStatus.textContent = err instanceof Error ? err.message : String(err);
      });
  },
  (msg) => {
    voiceToggleBtn.classList.remove('listening');
    voiceToggleBtn.textContent = '🎙 Voice';
    panelVoiceBtn.textContent = '🎙 Speak command';
    voiceStatus.textContent = `Mic error: ${msg}`;
  }
);

function toggleVoice(): void {
  if (micRecorder.isRecording()) {
    micRecorder.finish();
    return;
  }
  if (!requireKeyInUi('Add a Gemini API key to enable Voice Agent.')) return;
  voiceToggleBtn.classList.add('listening');
  voiceToggleBtn.textContent = '⏹ Listening';
  panelVoiceBtn.textContent = '⏹ Stop & send';
  voiceStatus.textContent = 'Listening… (auto-sends on 1.2s pause)';
  void micRecorder.start();
}

voiceToggleBtn.addEventListener('click', toggleVoice);
panelVoiceBtn.addEventListener('click', toggleVoice);

export {};
