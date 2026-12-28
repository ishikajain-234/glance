import { computeAudioRms, encodeWav16k, isSpeechRms } from './voice-vad.js';

type TabMode = 'normal' | 'private' | 'agent';
type TabContainer = 'default' | 'work' | 'shopping' | 'research';
type SearchEngine = 'brave' | 'duckduckgo' | 'google';
type AiProviderMode = 'local' | 'auto' | 'gemini';

interface TabInfo {
  id: string;
  title: string;
  url: string;
  favicon: string | null;
  mode: TabMode;
  container: TabContainer;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  isSleeping: boolean;
  isPinned: boolean;
  isMuted: boolean;
  isSplit: boolean;
  blockedCount: number;
  blockedDomains: string[];
  popupsBlocked: number;
  permissionsBlocked: string[];
  securityState: 'https' | 'http' | 'internal';
  certError: string | null;
  loadMs: number | null;
}

interface ResourceSummary {
  totalRamMb: number;
  savedRamMb: number;
  sleepingCount: number;
  sleepMinutes: number;
}

interface DownloadItemInfo {
  id: string;
  filename: string;
  savePath: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  isRisky?: boolean;
}

interface SeoCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

interface SeoReport {
  url: string;
  score: number;
  h1Count: number;
  h2Count: number;
  totalImages: number;
  missingAltImages: number;
  internalLinks: number;
  externalLinks: number;
  wordCount: number;
  structuredDataTypes: string[];
  checks: SeoCheckItem[];
}

interface VoiceStatus {
  isSpeaking: boolean;
  whisperAvailable: boolean;
  captionsOn: boolean;
  lastCaption: string;
  lastResponse: string;
}

interface FindState {
  active: boolean;
  matches: number;
  activeMatch: number;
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

interface ResearchNote {
  id: string;
  title: string;
  content: string;
  sourceUrl: string;
  createdAt: number;
}

interface CliEvent {
  time: number;
  tool: string;
  tabId: string;
  summary: string;
  status: 'done' | 'error';
}

interface CliBridgeStatus {
  port: number | null;
  paused: boolean;
  totalCalls: number;
  activeTabId: string | null;
  recentEvents: CliEvent[];
}

interface BrowserState {
  tabs: TabInfo[];
  activeTabId: string | null;
  splitTabId: string | null;
  searchEngine: SearchEngine;
  aiProvider: AiProviderMode;
  shieldEnabled: boolean;
  lowDataMode: boolean;
  fingerprintShield: boolean;
  proxyRule: string;
  activeSiteAllowed: boolean;
  totalBlocked: number;
  hasApiKey: boolean;
  localAiModel: string | null;
  bookmarks: BookmarkEntry[];
  history: HistoryEntry[];
  notes: ResearchNote[];
  downloads: DownloadItemInfo[];
  find: FindState;
  mcpPort: number | null;
  cli: CliBridgeStatus;
  voice: VoiceStatus;
  resources: ResourceSummary;
  agents: {
    runs: AgentRunState[];
    selectedRunId: string | null;
  };
}

interface GlanceBridge {
  createTab(mode?: TabMode, url?: string, container?: TabContainer): Promise<string>;
  activateTab(id: string): Promise<void>;
  closeTab(id: string): Promise<void>;
  pinTab(id: string): Promise<void>;
  muteTab(id: string): Promise<void>;
  duplicateTab(id: string): Promise<string>;
  setSplitTab(id: string | null): Promise<void>;
  savePageOffline(): Promise<string>;
  reopenTab(): Promise<void>;
  navigate(input: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  setSearchEngine(engine: SearchEngine): Promise<void>;
  findInPage(query: string, forward?: boolean, findNext?: boolean): Promise<void>;
  stopFind(): Promise<void>;
  showInFinder(savePath: string): Promise<void>;
  toggleShield(): Promise<void>;
  toggleLowDataMode(): Promise<void>;
  toggleSiteShield(): Promise<void>;
  clearSiteData(): Promise<string>;
  toggleFingerprintShield(): Promise<void>;
  setProxyRule(rule: string): Promise<{ rule: string; label: string }>;
  analyzeSeo(): Promise<SeoReport>;
  suggestSeo(report: SeoReport): Promise<{ model: string; text: string }>;
  voiceCommand(transcript: string, speak?: boolean): Promise<{ reply: string; openPane?: string }>;
  voiceSpeak(text: string): Promise<void>;
  voiceStop(): Promise<void>;
  voiceTranscribeWav(wavBytes: Uint8Array): Promise<string>;
  setCaptionsEnabled(enabled: boolean): Promise<void>;
  summarizeCaptions(): Promise<string>;
  toggleBookmark(): Promise<void>;
  removeBookmark(url: string): Promise<void>;
  removeHistoryItem(url: string): Promise<void>;
  clearHistory(): Promise<void>;
  addNote(title: string, content: string, sourceUrl: string): Promise<ResearchNote>;
  deleteNote(id: string): Promise<void>;
  setSleepMinutes(minutes: number): Promise<void>;
  setPanelOpen(open: boolean): Promise<void>;
  setFindOpen(open: boolean): Promise<void>;
  saveApiKey(apiKey: string, persist: boolean): Promise<{ ok: boolean; model: string | null }>;
  setAiProvider(mode: AiProviderMode): Promise<void>;
  previewPage(): Promise<ConsentPreview>;
  askPage(
    question: string | null,
    history?: Array<{ role: 'user' | 'assistant'; text: string }>,
    includePage?: boolean
  ): Promise<ResearchAnswer>;
  researchTabs(tabIds: string[], question: string): Promise<ResearchAnswer>;
  updateSuggest(query: string, rect: { x: number; y: number; width: number }): Promise<void>;
  moveSuggest(delta: number): Promise<void>;
  confirmSuggest(): Promise<boolean>;
  hideSuggest(): Promise<void>;
  agentStart(goal: string, startUrl?: string): Promise<string>;
  agentSelect(runId: string): Promise<void>;
  agentPause(runId?: string): Promise<void>;
  agentResume(runId?: string): Promise<void>;
  agentStop(runId?: string): Promise<void>;
  agentApprove(allowed: boolean, runId?: string): Promise<void>;
  setCliPaused(paused: boolean): Promise<void>;
  getState(): Promise<BrowserState>;
  onStateChange(listener: (state: BrowserState) => void): () => void;
  onFocusAddressBar(listener: () => void): () => void;
  onTogglePanel(listener: () => void): () => void;
  onOpenFind(listener: () => void): () => void;
  onOpenHistory(listener: () => void): () => void;
  onAiStream(listener: (partialText: string) => void): () => void;
}

declare global {
  interface Window {
    glance: GlanceBridge;
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const tabList = $<HTMLDivElement>('tab-list');
const newTabBtn = $<HTMLButtonElement>('new-tab-btn');
const newPrivateBtn = $<HTMLButtonElement>('new-private-btn');
const newContainerSelect = $<HTMLSelectElement>('new-container-select');
const backBtn = $<HTMLButtonElement>('back-btn');
const fwdBtn = $<HTMLButtonElement>('fwd-btn');
const reloadBtn = $<HTMLButtonElement>('reload-btn');
const urlForm = $<HTMLFormElement>('url-form');
const omnibarModeIcon = $<HTMLSpanElement>('omnibar-mode-icon');
const enginePill = $<HTMLButtonElement>('engine-pill');
const urlInput = $<HTMLInputElement>('url-input');
const shieldBtn = $<HTMLButtonElement>('shield-btn');
const shieldCount = $<HTMLSpanElement>('shield-count');
const bookmarkBtn = $<HTMLButtonElement>('bookmark-btn');
const splitBtn = $<HTMLButtonElement>('split-btn');
const saveOfflineBtn = $<HTMLButtonElement>('save-offline-btn');
const captionsBtn = $<HTMLButtonElement>('captions-btn');
const voiceBtn = $<HTMLButtonElement>('voice-btn');
const historyBtn = $<HTMLButtonElement>('history-btn');
const libraryBtn = $<HTMLButtonElement>('library-btn');
const dlDot = $<HTMLSpanElement>('dl-dot');
const aiToggleBtn = $<HTMLButtonElement>('ai-toggle-btn');
const aiBtnLabel = $<HTMLSpanElement>('ai-btn-label');

const findBar = $<HTMLDivElement>('find-bar');
const findInput = $<HTMLInputElement>('find-input');
const findCount = $<HTMLSpanElement>('find-count');
const findPrevBtn = $<HTMLButtonElement>('find-prev-btn');
const findNextBtn = $<HTMLButtonElement>('find-next-btn');
const findCloseBtn = $<HTMLButtonElement>('find-close-btn');

const sidePanel = $<HTMLElement>('side-panel');
const settingsNavBtn = $<HTMLButtonElement>('settings-nav-btn');
const missingKeyBanner = $<HTMLDivElement>('missing-key-banner');
const gotoSettingsBtn = $<HTMLButtonElement>('goto-settings-btn');

const chatContextLabel = $<HTMLSpanElement>('chat-context-label');
const multiTabToggle = $<HTMLButtonElement>('multi-tab-toggle');
const multiTabPicker = $<HTMLDivElement>('multi-tab-picker');
const previewBtn = $<HTMLButtonElement>('preview-btn');
const consentBox = $<HTMLDivElement>('consent-box');
const chatMessages = $<HTMLDivElement>('chat-messages');
const summarizeBtn = $<HTMLButtonElement>('summarize-btn');
const takeawaysBtn = $<HTMLButtonElement>('takeaways-btn');
const linksBtn = $<HTMLButtonElement>('links-btn');
const chatForm = $<HTMLFormElement>('chat-form');
const chatInput = $<HTMLTextAreaElement>('chat-input');

const cliBridgeBadge = $<HTMLSpanElement>('cli-bridge-badge');
const cliCopyMcpBtn = $<HTMLButtonElement>('cli-copy-mcp-btn');
const cliCopyCliBtn = $<HTMLButtonElement>('cli-copy-cli-btn');
const cliPauseBtn = $<HTMLButtonElement>('cli-pause-btn');
const cliEventsList = $<HTMLDivElement>('cli-events-list');

const agentForm = $<HTMLFormElement>('agent-form');
const agentUrlInput = $<HTMLInputElement>('agent-url-input');
const agentGoalInput = $<HTMLTextAreaElement>('agent-goal-input');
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
const agentLogs = $<HTMLDivElement>('agent-logs');

const libraryFilter = $<HTMLInputElement>('library-filter');
const bookmarksList = $<HTMLDivElement>('bookmarks-list');
const historyList = $<HTMLDivElement>('history-list');
const clearHistoryBtn = $<HTMLButtonElement>('clear-history-btn');
const downloadsHeader = $<HTMLDivElement>('downloads-header');
const downloadsList = $<HTMLDivElement>('downloads-list');
const notesList = $<HTMLDivElement>('notes-list');

const aiProviderSelect = $<HTMLSelectElement>('ai-provider-select');
const keyForm = $<HTMLFormElement>('key-form');
const keyInput = $<HTMLInputElement>('key-input');
const keyPersist = $<HTMLInputElement>('key-persist');
const clearKeyBtn = $<HTMLButtonElement>('clear-key-btn');
const keyStatus = $<HTMLDivElement>('key-status');
const engineSelect = $<HTMLSelectElement>('engine-select');
const globalShieldBtn = $<HTMLButtonElement>('global-shield-btn');
const lowDataBtn = $<HTMLButtonElement>('low-data-btn');
const fpShieldBtn = $<HTMLButtonElement>('fp-shield-btn');
const siteShieldBtn = $<HTMLButtonElement>('site-shield-btn');
const clearSiteBtn = $<HTMLButtonElement>('clear-site-btn');
const privacyStats = $<HTMLDivElement>('privacy-stats');
const siteSecurityInfo = $<HTMLDivElement>('site-security-info');
const proxyForm = $<HTMLFormElement>('proxy-form');
const proxyInput = $<HTMLInputElement>('proxy-input');
const proxyDirectBtn = $<HTMLButtonElement>('proxy-direct-btn');
const proxyTorBtn = $<HTMLButtonElement>('proxy-tor-btn');
const proxyStatus = $<HTMLDivElement>('proxy-status');
const sleepSelect = $<HTMLSelectElement>('sleep-select');
const resourceStats = $<HTMLDivElement>('resource-stats');
const mcpStatus = $<HTMLDivElement>('mcp-status');

const seoScoreBadge = $<HTMLDivElement>('seo-score-badge');
const seoRunBtn = $<HTMLButtonElement>('seo-run-btn');
const seoAiBtn = $<HTMLButtonElement>('seo-ai-btn');
const seoMetrics = $<HTMLDivElement>('seo-metrics');
const seoChecksList = $<HTMLDivElement>('seo-checks-list');
const seoAiAdvice = $<HTMLDivElement>('seo-ai-advice');

const voiceStatusBadge = $<HTMLSpanElement>('voice-status-badge');
const voiceStopBtn = $<HTMLButtonElement>('voice-stop-btn');
const voiceMicBtn = $<HTMLButtonElement>('voice-mic-btn');
const voiceSpeakCheck = $<HTMLInputElement>('voice-speak-check');
const voiceVadFill = $<HTMLDivElement>('voice-vad-fill');
const voiceForm = $<HTMLFormElement>('voice-form');
const voiceInput = $<HTMLTextAreaElement>('voice-input');
const voiceReply = $<HTMLDivElement>('voice-reply');

const captionBar = $<HTMLDivElement>('caption-bar');
const captionText = $<HTMLSpanElement>('caption-text');
const captionSummarizeBtn = $<HTMLButtonElement>('caption-summarize-btn');
const captionCloseBtn = $<HTMLButtonElement>('caption-close-btn');

let panelOpen = false;
let activePane = 'chat';
let compareTabsMode = false;
let latestState: BrowserState | null = null;
const chatHistory: Array<{ role: 'user' | 'assistant'; text: string }> = [];

function openPane(name: string): void {
  activePane = name;
  if (!panelOpen) {
    panelOpen = true;
    sidePanel.classList.remove('hidden');
    aiToggleBtn.classList.add('open');
    void window.glance.setPanelOpen(true);
  }
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('.seg-btn'))) {
    b.classList.toggle('active', b.dataset.pane === name);
  }
  settingsNavBtn.classList.toggle('active', name === 'settings');
  for (const pane of Array.from(document.querySelectorAll<HTMLElement>('.pane'))) {
    pane.classList.toggle('hidden', pane.id !== `pane-${name}`);
  }
  if (latestState) {
    const ready = latestState.hasApiKey || Boolean(latestState.localAiModel);
    missingKeyBanner.classList.toggle('hidden', ready || name === 'settings' || name === 'library');
  }
}

function togglePanel(): void {
  panelOpen = !panelOpen;
  sidePanel.classList.toggle('hidden', !panelOpen);
  aiToggleBtn.classList.toggle('open', panelOpen);
  void window.glance.setPanelOpen(panelOpen);
  if (panelOpen) openPane(activePane);
}

/**
 * Safely renders simple markdown (`**bold**`, `` `code` ``, bullet lists) using DOM nodes only.
 */
function appendInlineFormatted(parent: HTMLElement, text: string): void {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  for (const part of parts) {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      const strong = document.createElement('strong');
      strong.textContent = part.slice(2, -2);
      parent.appendChild(strong);
    } else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      const code = document.createElement('code');
      code.textContent = part.slice(1, -1);
      parent.appendChild(code);
    } else if (part) {
      parent.appendChild(document.createTextNode(part));
    }
  }
}

function renderMarkdownInto(container: HTMLElement, markdown: string): void {
  const lines = markdown.split(/\r?\n/);
  let ul: HTMLUListElement | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      ul = null;
      continue;
    }
    const bullet = line.match(/^[-*•]\s+(.+)$/);
    if (bullet) {
      if (!ul) {
        ul = document.createElement('ul');
        container.appendChild(ul);
      }
      const li = document.createElement('li');
      appendInlineFormatted(li, bullet[1]);
      ul.appendChild(li);
      continue;
    }
    ul = null;
    const p = document.createElement('p');
    appendInlineFormatted(p, line.replace(/^#{1,3}\s+/, ''));
    container.appendChild(p);
  }
}

function addUserBubble(text: string): void {
  chatMessages.querySelector('.empty-state')?.remove();
  const b = document.createElement('div');
  b.className = 'chat-bubble user';
  b.textContent = text;
  chatMessages.appendChild(b);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function addAssistantPlaceholder(label: string): HTMLDivElement {
  chatMessages.querySelector('.empty-state')?.remove();
  const b = document.createElement('div');
  b.className = 'chat-bubble assistant';
  b.textContent = label;
  chatMessages.appendChild(b);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return b;
}

function fillAssistantBubble(bubble: HTMLDivElement, res: ResearchAnswer): void {
  bubble.replaceChildren();
  if (res.injectionWarning) {
    const warn = document.createElement('div');
    warn.className = 'notice alert';
    warn.textContent = `Warning: ${res.injectionWarning}`;
    bubble.appendChild(warn);
  }

  const meta = document.createElement('div');
  meta.className = 'bubble-meta row-between';
  const metaText = document.createElement('span');
  metaText.textContent = `${res.model} · ${res.tokens} tokens · ${res.redactedCount} PII masked`;
  const btnGroup = document.createElement('div');
  btnGroup.className = 'row-actions';
  const saveNoteBtn = document.createElement('button');
  saveNoteBtn.type = 'button';
  saveNoteBtn.className = 'copy-btn';
  saveNoteBtn.textContent = 'Save Note';
  saveNoteBtn.addEventListener('click', async () => {
    const activeUrl = latestState?.tabs.find((t) => t.id === latestState?.activeTabId)?.url ?? '';
    const title = res.sources[0]?.title || 'AI Research Note';
    await window.glance.addNote(title, res.answer, activeUrl);
    saveNoteBtn.textContent = 'Saved';
  });
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'copy-btn';
  copyBtn.textContent = 'Copy';
  copyBtn.addEventListener('click', () => {
    void navigator.clipboard.writeText(res.answer);
    copyBtn.textContent = 'Copied';
    setTimeout(() => {
      copyBtn.textContent = 'Copy';
    }, 1200);
  });
  btnGroup.append(saveNoteBtn, copyBtn);
  meta.append(metaText, btnGroup);
  bubble.appendChild(meta);

  renderMarkdownInto(bubble, res.answer);

  if (res.sources.length > 0) {
    const srcRow = document.createElement('div');
    srcRow.className = 'source-row';
    for (const s of res.sources) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cite-btn';
      btn.textContent = `[${s.index}] ${s.title.slice(0, 26)}`;
      btn.addEventListener('click', () => void window.glance.activateTab(s.tabId));
      srcRow.appendChild(btn);
    }
    bubble.appendChild(srcRow);
  }
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function createTabBadgeSvg(mode: TabMode, isSleeping: boolean): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.classList.add('tab-badge');

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  if (isSleeping) {
    path.setAttribute('d', 'M11.5 9.8A4.8 4.8 0 0 1 6.2 4.5 4.8 4.8 0 1 0 11.5 9.8Z');
  } else if (mode === 'private') {
    path.setAttribute('d', 'M2 8.5h12M4.2 8.5l1-3h5.6l1 3M5.2 11a1.6 1.6 0 1 0 0 .1M10.8 11a1.6 1.6 0 1 0 0 .1');
  } else if (mode === 'agent') {
    path.setAttribute('d', 'M8 2.2l1.2 3.4 3.4 1.2-3.4 1.2L8 11.4 6.8 8 3.4 6.8l3.4-1.2L8 2.2Z');
  } else {
    path.setAttribute('d', 'M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11Z');
  }
  svg.appendChild(path);
  return svg;
}

function renderLibrary(state: BrowserState): void {
  const q = libraryFilter.value.trim().toLowerCase();
  const bm = q
    ? state.bookmarks.filter((b) => b.title.toLowerCase().includes(q) || b.url.toLowerCase().includes(q))
    : state.bookmarks;
  const hist = q
    ? state.history.filter((h) => h.title.toLowerCase().includes(q) || h.url.toLowerCase().includes(q))
    : state.history;

  bookmarksList.replaceChildren();
  if (bm.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No bookmarks yet — click the star in the address bar.';
    bookmarksList.appendChild(empty);
  } else {
    for (const item of bm) {
      const row = document.createElement('div');
      row.className = 'lib-row';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lib-item';
      btn.textContent = item.title || item.url;
      btn.title = item.url;
      btn.addEventListener('click', () => void window.glance.createTab('normal', item.url));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'lib-del';
      del.textContent = '×';
      del.title = 'Remove bookmark';
      del.addEventListener('click', () => void window.glance.removeBookmark(item.url));
      row.append(btn, del);
      bookmarksList.appendChild(row);
    }
  }

  historyList.replaceChildren();
  if (hist.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No history yet (Private & Agent tabs are never recorded).';
    historyList.appendChild(empty);
  } else {
    for (const item of hist.slice(0, 35)) {
      const row = document.createElement('div');
      row.className = 'lib-row';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lib-item';
      btn.textContent = item.title || item.url;
      btn.title = item.url;
      btn.addEventListener('click', () => void window.glance.createTab('normal', item.url));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'lib-del';
      del.textContent = '×';
      del.title = 'Delete from history';
      del.addEventListener('click', () => void window.glance.removeHistoryItem(item.url));
      row.append(btn, del);
      historyList.appendChild(row);
    }
  }

  notesList.replaceChildren();
  if (state.notes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No saved notes yet — click "Save Note" on any AI answer.';
    notesList.appendChild(empty);
  } else {
    for (const note of state.notes.slice(0, 20)) {
      const row = document.createElement('div');
      row.className = 'lib-row';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lib-item';
      btn.textContent = `${note.title}: ${note.content.slice(0, 50)}`;
      btn.title = note.content;
      btn.addEventListener('click', () => {
        if (note.sourceUrl) void window.glance.createTab('normal', note.sourceUrl);
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'lib-del';
      del.textContent = '×';
      del.addEventListener('click', () => void window.glance.deleteNote(note.id));
      row.append(btn, del);
      notesList.appendChild(row);
    }
  }

  downloadsHeader.classList.toggle('hidden', state.downloads.length === 0);
  downloadsList.replaceChildren();
  for (const dl of state.downloads) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lib-item';
    const mb = (dl.receivedBytes / (1024 * 1024)).toFixed(1);
    const riskTag = dl.isRisky ? ' [Executable — Verify]' : '';
    btn.textContent =
      dl.state === 'completed'
        ? `${dl.filename}${riskTag} — Show in Finder`
        : `${dl.filename}${riskTag} (${mb} MB)`;
    btn.addEventListener('click', () => void window.glance.showInFinder(dl.savePath));
    downloadsList.appendChild(btn);
  }
}

function render(state: BrowserState): void {
  latestState = state;
  tabList.replaceChildren();

  for (const tab of state.tabs) {
    const el = document.createElement('div');
    el.className =
      'tab' +
      (tab.id === state.activeTabId ? ' active' : '') +
      (tab.mode === 'private' ? ' private' : '') +
      (tab.mode === 'agent' ? ' agent' : '') +
      (tab.isPinned ? ' pinned' : '') +
      (tab.isSplit ? ' split' : '') +
      (tab.isSleeping ? ' sleeping' : '');
    el.title = `${tab.title} (Double-click to ${tab.isPinned ? 'unpin' : 'pin'})`;
    el.addEventListener('click', () => void window.glance.activateTab(tab.id));
    el.addEventListener('dblclick', () => void window.glance.pinTab(tab.id));

    if (tab.favicon && !tab.isSleeping && tab.mode === 'normal') {
      const img = document.createElement('img');
      img.className = 'tab-favicon';
      img.src = tab.favicon;
      img.alt = '';
      el.appendChild(img);
    } else {
      el.appendChild(createTabBadgeSvg(tab.mode, tab.isSleeping));
    }

    const title = document.createElement('span');
    title.className = 'tab-title';
    const prefix = `${tab.isPinned ? '📌 ' : ''}${tab.isMuted ? '🔇 ' : ''}`;
    title.textContent = prefix + (tab.isLoading ? `Loading…` : tab.title);
    if (tab.mode === 'normal' && tab.container !== 'default') {
      const dot = document.createElement('span');
      dot.className = `container-badge container-${tab.container}`;
      dot.title = `${tab.container} container (isolated cookies)`;
      el.appendChild(dot);
    }
    el.appendChild(title);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tab-close';
    close.textContent = '×';
    close.title = 'Close tab (⌘W)';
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
  if (active && document.activeElement !== urlInput) {
    urlInput.value = active.url;
  }
  const engineName =
    state.searchEngine === 'google'
      ? 'Google'
      : state.searchEngine === 'duckduckgo'
        ? 'DuckDuckGo'
        : 'Brave Search';
  enginePill.textContent = state.searchEngine === 'duckduckgo' ? 'DDG' : engineName.split(' ')[0];
  urlInput.placeholder = `Search with ${engineName} or enter website…`;

  const isShieldActive = state.shieldEnabled && !state.activeSiteAllowed;
  shieldBtn.classList.toggle('off', !isShieldActive);
  shieldCount.textContent = isShieldActive ? String(active?.blockedCount ?? 0) : 'Off';

  const isBookmarked = Boolean(active?.url && state.bookmarks.some((b) => b.url === active.url));
  bookmarkBtn.classList.toggle('active', isBookmarked);

  const sec = active?.securityState ?? 'internal';
  omnibarModeIcon.classList.toggle('https', sec === 'https');
  omnibarModeIcon.classList.toggle('http', sec === 'http');
  omnibarModeIcon.title =
    sec === 'https'
      ? 'HTTPS encrypted (TLS verified)'
      : sec === 'http'
        ? 'Not secure (unencrypted HTTP)'
        : 'Internal Glance page';

  splitBtn.classList.toggle('active', Boolean(state.splitTabId));
  captionsBtn.classList.toggle('active', state.voice.captionsOn);
  captionBar.classList.toggle('hidden', !state.voice.captionsOn);
  if (state.voice.lastCaption) captionText.textContent = state.voice.lastCaption;
  voiceStatusBadge.textContent = state.voice.isSpeaking
    ? 'Speaking aloud (offline macOS voice)…'
    : state.voice.whisperAvailable
      ? 'Voice ready (offline whisper + macOS say)'
      : 'Voice ready (macOS Dictation / text + say TTS)';
  if (state.voice.lastResponse) {
    voiceReply.classList.remove('hidden');
    voiceReply.replaceChildren();
    renderMarkdownInto(voiceReply, state.voice.lastResponse);
  }

  dlDot.classList.toggle('hidden', !state.downloads.some((d) => d.state === 'progressing'));

  findBar.classList.toggle('hidden', !state.find.active);
  findCount.textContent = state.find.matches > 0 ? `${state.find.activeMatch}/${state.find.matches}` : '0/0';

  chatContextLabel.textContent = active?.url ? `Context: ${active.title.slice(0, 26)}` : 'Context: New Tab';

  // Multi-tab checkboxes
  const prevChecked = new Set(
    Array.from(multiTabPicker.querySelectorAll<HTMLInputElement>('input:checked')).map((i) => i.value)
  );
  multiTabPicker.replaceChildren();
  for (const tab of state.tabs) {
    if (tab.isSleeping) continue;
    const label = document.createElement('label');
    label.className = 'checkbox-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = tab.id;
    cb.checked = prevChecked.size > 0 ? prevChecked.has(tab.id) : tab.id === state.activeTabId;
    const txt = document.createElement('span');
    txt.textContent = tab.title.slice(0, 36);
    label.append(cb, txt);
    multiTabPicker.appendChild(label);
  }

  const aiReady = Boolean(state.localAiModel) || (state.aiProvider !== 'local' && state.hasApiKey);
  aiBtnLabel.textContent = aiReady ? 'Ask AI' : 'Setup AI';
  missingKeyBanner.classList.toggle('hidden', aiReady || activePane === 'settings' || activePane === 'library');

  // Agent & CLI pane
  const cli = state.cli;
  cliBridgeBadge.textContent = cli.paused
    ? 'CLI Bridge: Paused'
    : cli.port
      ? `CLI Bridge :${cli.port} (${cli.totalCalls} calls)`
      : 'CLI Bridge: Starting';
  cliPauseBtn.textContent = cli.paused ? 'Resume CLI' : 'Pause CLI';
  cliEventsList.replaceChildren();
  if (cli.recentEvents.length === 0) {
    cliEventsList.textContent = 'Waiting for Claude Code, Gemini CLI, or glance-cli…';
  } else {
    for (const ev of cli.recentEvents.slice(0, 6)) {
      const row = document.createElement('div');
      row.className = ev.status === 'error' ? 'cli-event err' : 'cli-event';
      const t = new Date(ev.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      row.textContent = `${t} · ${ev.tool} (${ev.tabId}) — ${ev.summary}`;
      cliEventsList.appendChild(row);
    }
  }

  agentRunsList.replaceChildren();
  for (const r of state.agents.runs) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'agent-run-chip' + (r.id === state.agents.selectedRunId ? ' active' : '');
    chip.textContent = `${r.status.toUpperCase()} · ${r.goal.slice(0, 34)} (${r.step}/${r.maxSteps})`;
    chip.addEventListener('click', () => void window.glance.agentSelect(r.id));
    agentRunsList.appendChild(chip);
  }

  const ag = state.agents.runs.find((r) => r.id === state.agents.selectedRunId) ?? state.agents.runs[0];
  if (!ag) {
    agentPauseBtn.disabled = true;
    agentStopBtn.disabled = true;
    agentMeta.textContent = 'Runs in an isolated tab with no access to your cookies.';
    agentApprovalCard.classList.add('hidden');
    agentHandoffCard.classList.add('hidden');
    agentAnswer.classList.add('hidden');
    agentLogs.replaceChildren();
  } else {
    const busy = ['running', 'paused', 'awaiting_approval', 'awaiting_human'].includes(ag.status);
    agentPauseBtn.textContent = ag.status === 'paused' ? 'Resume' : 'Pause';
    agentPauseBtn.disabled = !['running', 'paused'].includes(ag.status);
    agentStopBtn.disabled = !busy;
    agentMeta.textContent = `${ag.status} · Step ${ag.step}/${ag.maxSteps} · ${ag.tokens} tokens (${ag.model})`;
    agentApprovalCard.classList.toggle('hidden', !ag.pendingApproval);
    if (ag.pendingApproval) agentApprovalText.textContent = `Confirm risky action: ${ag.pendingApproval}`;
    agentHandoffCard.classList.toggle('hidden', !ag.handoffReason);
    if (ag.handoffReason) agentHandoffText.textContent = `Human action needed: ${ag.handoffReason}`;
    agentAnswer.classList.toggle('hidden', !ag.finalAnswer);
    if (ag.finalAnswer) {
      agentAnswer.replaceChildren();
      renderMarkdownInto(agentAnswer, ag.finalAnswer);
    }
    agentLogs.replaceChildren();
    for (const line of ag.logs) {
      const row = document.createElement('div');
      row.className = 'step-item';
      row.textContent = line;
      agentLogs.appendChild(row);
    }
    agentLogs.scrollTop = agentLogs.scrollHeight;
  }

  renderLibrary(state);

  // Settings pane
  aiProviderSelect.value = state.aiProvider;
  engineSelect.value = state.searchEngine;
  sleepSelect.value = String(state.resources.sleepMinutes);
  globalShieldBtn.textContent = state.shieldEnabled ? 'Global Shield: On' : 'Global Shield: Off';
  lowDataBtn.textContent = state.lowDataMode ? 'Low-Data: On' : 'Low-Data: Off';
  fpShieldBtn.textContent = state.fingerprintShield ? 'Fingerprint Shield: On' : 'Fingerprint Shield: Off';
  siteShieldBtn.textContent = state.activeSiteAllowed ? 'This site: Allowed' : 'This site: Protected';
  if (document.activeElement !== proxyInput) {
    proxyInput.value = state.proxyRule === 'direct' ? '' : state.proxyRule;
  }
  proxyStatus.textContent =
    state.proxyRule === 'direct'
      ? 'Active route: Direct (No proxy)'
      : `Active route: ${state.proxyRule} (localhost direct)`;
  const blockedDomainsText =
    active && active.blockedDomains.length > 0
      ? ` (${active.blockedDomains.slice(0, 4).join(', ')})`
      : '';
  privacyStats.textContent = `Trackers blocked this session: ${state.totalBlocked}${blockedDomainsText}`;
  siteSecurityInfo.textContent = active
    ? `${sec.toUpperCase()} · Pop-ups blocked: ${active.popupsBlocked} · Denied perms: ${active.permissionsBlocked.join(', ') || 'none'}${active.certError ? ` · Cert blocked: ${active.certError}` : ''}`
    : 'Connection: New Tab';
  const { totalRamMb, savedRamMb, sleepingCount } = state.resources;
  resourceStats.textContent =
    sleepingCount > 0
      ? `RAM: ${totalRamMb} MB · ${sleepingCount} sleeping (~${savedRamMb} MB freed)`
      : `RAM: ${totalRamMb} MB · Load: ${active?.loadMs != null ? `${active.loadMs} ms` : '—'}`;
  mcpStatus.textContent = state.mcpPort
    ? `Listening on 127.0.0.1:${state.mcpPort} (token in ~/.glance/bridge.json)`
    : 'Bridge inactive';

  if (state.aiProvider === 'local') {
    keyStatus.textContent = state.localAiModel
      ? `Local Ollama active (${state.localAiModel}) — zero API key required.`
      : 'Local mode selected — start Ollama to chat offline.';
  } else if (state.hasApiKey) {
    keyStatus.textContent = state.localAiModel
      ? `Gemini key active (fallback: Ollama ${state.localAiModel}).`
      : 'Gemini API key active (stored via macOS Keychain).';
  } else if (state.localAiModel) {
    keyStatus.textContent = `Local AI active via Ollama (${state.localAiModel}) — no API key needed.`;
  } else {
    keyStatus.textContent = 'No key configured (start Ollama for free local AI, or add an optional Gemini key).';
  }

  document.title = active?.title ? `${active.title} — Glance` : 'Glance';
}

// Navigation & Toolbar events
newTabBtn.addEventListener('click', () => void window.glance.createTab('normal'));
newPrivateBtn.addEventListener('click', () => void window.glance.createTab('private'));
newContainerSelect.addEventListener('change', () => {
  const v = newContainerSelect.value;
  if (v === 'work' || v === 'shopping' || v === 'research') {
    void window.glance.createTab('normal', undefined, v);
  }
  newContainerSelect.value = '';
});
backBtn.addEventListener('click', () => void window.glance.back());
fwdBtn.addEventListener('click', () => void window.glance.forward());
reloadBtn.addEventListener('click', () => void window.glance.reload());
shieldBtn.addEventListener('click', () => void window.glance.toggleSiteShield());
bookmarkBtn.addEventListener('click', () => void window.glance.toggleBookmark());
splitBtn.addEventListener('click', () => {
  if (!latestState) return;
  if (latestState.splitTabId) {
    void window.glance.setSplitTab(null);
    return;
  }
  const other = latestState.tabs.find((t) => t.id !== latestState?.activeTabId);
  if (other) {
    void window.glance.setSplitTab(other.id);
  }
});
saveOfflineBtn.addEventListener('click', async () => {
  saveOfflineBtn.textContent = 'Saving…';
  try {
    await window.glance.savePageOffline();
    saveOfflineBtn.textContent = 'Saved';
  } catch {
    saveOfflineBtn.textContent = 'Failed';
  }
  setTimeout(() => {
    saveOfflineBtn.textContent = 'Save';
  }, 1500);
});
captionsBtn.addEventListener('click', () => {
  void window.glance.setCaptionsEnabled(!(latestState?.voice.captionsOn ?? false));
});
voiceBtn.addEventListener('click', () => openPane('voice'));
captionCloseBtn.addEventListener('click', () => void window.glance.setCaptionsEnabled(false));
captionSummarizeBtn.addEventListener('click', async () => {
  openPane('chat');
  const b = addAssistantPlaceholder('Summarizing captured captions…');
  try {
    const summary = await window.glance.summarizeCaptions();
    b.replaceChildren();
    renderMarkdownInto(b, summary);
  } catch (err) {
    b.textContent = err instanceof Error ? err.message : String(err);
  }
});
historyBtn.addEventListener('click', () => {
  if (panelOpen && activePane === 'library') togglePanel();
  else openPane('library');
});
libraryBtn.addEventListener('click', () => {
  if (panelOpen && activePane === 'library') togglePanel();
  else openPane('library');
});
enginePill.addEventListener('click', () => {
  const order: SearchEngine[] = ['google', 'brave', 'duckduckgo'];
  const cur = latestState?.searchEngine ?? 'google';
  const next = order[(order.indexOf(cur) + 1) % order.length];
  void window.glance.setSearchEngine(next);
});
aiToggleBtn.addEventListener('click', togglePanel);

urlForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const picked = await window.glance.confirmSuggest();
  if (!picked) {
    void window.glance.navigate(urlInput.value);
  }
  urlInput.blur();
});

function sendSuggestUpdate(overrideQuery?: string): void {
  const rect = urlForm.getBoundingClientRect();
  void window.glance.updateSuggest(overrideQuery ?? urlInput.value, {
    x: rect.left,
    y: rect.bottom + 4,
    width: rect.width,
  });
}

let selectUrlOnMouseUp = false;
urlInput.addEventListener('mousedown', () => {
  selectUrlOnMouseUp = document.activeElement !== urlInput;
});
urlInput.addEventListener('mouseup', (event) => {
  if (selectUrlOnMouseUp) {
    selectUrlOnMouseUp = false;
    event.preventDefault();
    urlInput.select();
  }
});

urlInput.addEventListener('input', () => {
  sendSuggestUpdate();
});

urlInput.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    void window.glance.moveSuggest(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    void window.glance.moveSuggest(-1);
  } else if (event.key === 'Escape') {
    void window.glance.hideSuggest();
    urlInput.blur();
  }
});

urlInput.addEventListener('blur', () => {
  setTimeout(() => void window.glance.hideSuggest(), 240);
});

// Find in Page
findInput.addEventListener('input', () => void window.glance.findInPage(findInput.value, true, false));
findInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void window.glance.findInPage(findInput.value, !event.shiftKey, true);
  } else if (event.key === 'Escape') {
    void window.glance.stopFind();
  }
});
findNextBtn.addEventListener('click', () => void window.glance.findInPage(findInput.value, true, true));
findPrevBtn.addEventListener('click', () => void window.glance.findInPage(findInput.value, false, true));
findCloseBtn.addEventListener('click', () => void window.glance.stopFind());

// Drawer navigation
for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('.seg-btn'))) {
  btn.addEventListener('click', () => {
    if (btn.dataset.pane) openPane(btn.dataset.pane);
  });
}
settingsNavBtn.addEventListener('click', () => openPane('settings'));
gotoSettingsBtn.addEventListener('click', () => openPane('settings'));

// Chat & Research
multiTabToggle.addEventListener('click', () => {
  compareTabsMode = !compareTabsMode;
  multiTabPicker.classList.toggle('hidden', !compareTabsMode);
  multiTabToggle.textContent = compareTabsMode ? '− Single tab' : '+ Compare tabs';
});

previewBtn.addEventListener('click', async () => {
  consentBox.classList.toggle('hidden', false);
  consentBox.textContent = 'Reading page snapshot…';
  try {
    const p = await window.glance.previewPage();
    consentBox.textContent =
      `~${p.estimatedTokens} tokens from "${p.title}" (${p.redactedCount} PII masked)` +
      (p.injectionWarning ? ` · Warning: ${p.injectionWarning}` : '') +
      `\n\n${p.snippet}`;
  } catch (err) {
    consentBox.textContent = err instanceof Error ? err.message : String(err);
  }
});

let activeStreamBubble: HTMLDivElement | null = null;

async function runChatQuery(question: string | null): Promise<void> {
  const display = question ?? 'Summarize this page';
  addUserBubble(display);
  const bubble = addAssistantPlaceholder('Thinking…');
  activeStreamBubble = bubble;
  try {
    let res: ResearchAnswer;
    if (compareTabsMode && question) {
      const ids = Array.from(multiTabPicker.querySelectorAll<HTMLInputElement>('input:checked')).map((i) => i.value);
      res = await window.glance.researchTabs(ids, question);
    } else {
      res = await window.glance.askPage(question, chatHistory);
    }
    activeStreamBubble = null;
    fillAssistantBubble(bubble, res);
    chatHistory.push({ role: 'user', text: display }, { role: 'assistant', text: res.answer });
    if (chatHistory.length > 12) chatHistory.splice(0, chatHistory.length - 12);
  } catch (err) {
    activeStreamBubble = null;
    bubble.textContent = err instanceof Error ? err.message : String(err);
  }
}

summarizeBtn.addEventListener('click', () => void runChatQuery(null));
takeawaysBtn.addEventListener('click', () =>
  void runChatQuery('List the 5 most important key takeaways cleanly with bullet points.')
);
linksBtn.addEventListener('click', () =>
  void runChatQuery('Extract all key facts, figures, dates, and main links from this page.')
);

function flashCopied(btn: HTMLButtonElement, label: string, orig: string): void {
  btn.textContent = label;
  setTimeout(() => {
    btn.textContent = orig;
  }, 1400);
}

cliCopyMcpBtn.addEventListener('click', () => {
  void navigator.clipboard.writeText(
    'claude mcp add glance -- node /Users/ishikajain/Projects/glance/dist/src/mcp/server.js'
  );
  flashCopied(cliCopyMcpBtn, 'Copied!', 'Copy MCP');
});
cliCopyCliBtn.addEventListener('click', () => {
  void navigator.clipboard.writeText(
    'node /Users/ishikajain/Projects/glance/dist/src/cli/glance-cli.js'
  );
  flashCopied(cliCopyCliBtn, 'Copied!', 'Copy CLI');
});
cliPauseBtn.addEventListener('click', () => {
  void window.glance.setCliPaused(!latestState?.cli.paused);
});
chatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const q = chatInput.value.trim();
  if (!q) return;
  chatInput.value = '';
  void runChatQuery(q);
});
chatInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    chatForm.requestSubmit();
  }
});

// Agent
agentForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void window.glance.agentStart(agentGoalInput.value, agentUrlInput.value || undefined).catch((err) => {
    agentAnswer.classList.remove('hidden');
    agentAnswer.textContent = err instanceof Error ? err.message : String(err);
  });
});
agentPauseBtn.addEventListener('click', () => {
  const runId = latestState?.agents.selectedRunId ?? undefined;
  const run = latestState?.agents.runs.find((r) => r.id === runId);
  if (run?.status === 'paused') void window.glance.agentResume(runId);
  else void window.glance.agentPause(runId);
});
agentStopBtn.addEventListener('click', () => void window.glance.agentStop(latestState?.agents.selectedRunId ?? undefined));
agentAllowBtn.addEventListener('click', () => void window.glance.agentApprove(true, latestState?.agents.selectedRunId ?? undefined));
agentDenyBtn.addEventListener('click', () => void window.glance.agentApprove(false, latestState?.agents.selectedRunId ?? undefined));
agentContinueBtn.addEventListener('click', () => void window.glance.agentResume(latestState?.agents.selectedRunId ?? undefined));

// Library & Settings
libraryFilter.addEventListener('input', () => {
  if (latestState) renderLibrary(latestState);
});
clearHistoryBtn.addEventListener('click', () => void window.glance.clearHistory());

aiProviderSelect.addEventListener('change', () => {
  const v = aiProviderSelect.value;
  void window.glance.setAiProvider(v === 'gemini' || v === 'auto' ? v : 'local');
});

clearKeyBtn.addEventListener('click', async () => {
  await window.glance.saveApiKey('', true);
  keyInput.value = '';
});

keyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  keyStatus.textContent = 'Verifying Gemini API key…';
  try {
    const res = await window.glance.saveApiKey(keyInput.value, keyPersist.checked);
    keyInput.value = '';
    keyStatus.textContent = res.model
      ? `Verified! Active model: ${res.model}.`
      : 'API key cleared.';
  } catch (err) {
    keyStatus.textContent = err instanceof Error ? err.message : String(err);
  }
});

engineSelect.addEventListener('change', () => {
  const v = engineSelect.value;
  void window.glance.setSearchEngine(v === 'google' || v === 'duckduckgo' ? v : 'brave');
});
globalShieldBtn.addEventListener('click', () => void window.glance.toggleShield());
lowDataBtn.addEventListener('click', () => void window.glance.toggleLowDataMode());
fpShieldBtn.addEventListener('click', () => void window.glance.toggleFingerprintShield());
siteShieldBtn.addEventListener('click', () => void window.glance.toggleSiteShield());
clearSiteBtn.addEventListener('click', async () => {
  const cleared = await window.glance.clearSiteData();
  siteSecurityInfo.textContent = cleared ? `Cleared cookies & storage for ${cleared}` : 'Open an http(s) site first.';
});

async function applyProxyInput(rule: string): Promise<void> {
  try {
    const res = await window.glance.setProxyRule(rule);
    proxyStatus.textContent = `Active route: ${res.label}`;
  } catch (err) {
    proxyStatus.textContent = err instanceof Error ? err.message : String(err);
  }
}

proxyForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void applyProxyInput(proxyInput.value || 'direct');
});
proxyDirectBtn.addEventListener('click', () => void applyProxyInput('direct'));
proxyTorBtn.addEventListener('click', () => void applyProxyInput('tor'));

// SEO Audit
let latestSeoReport: SeoReport | null = null;
seoRunBtn.addEventListener('click', async () => {
  seoMetrics.textContent = 'Auditing active page…';
  seoChecksList.replaceChildren();
  seoAiAdvice.classList.add('hidden');
  try {
    const report = await window.glance.analyzeSeo();
    latestSeoReport = report;
    seoAiBtn.disabled = false;
    seoScoreBadge.textContent = `Score: ${report.score}/100`;
    seoMetrics.textContent = `${report.wordCount} words · H1:${report.h1Count} H2:${report.h2Count} · Img missing alt:${report.missingAltImages}/${report.totalImages} · Schema:${report.structuredDataTypes.join(', ') || 'none'}`;
    for (const c of report.checks) {
      const row = document.createElement('div');
      row.className = `seo-row ${c.status}`;
      row.textContent = `[${c.status.toUpperCase()}] ${c.label}: ${c.detail}`;
      seoChecksList.appendChild(row);
    }
  } catch (err) {
    seoScoreBadge.textContent = 'Score: —';
    seoMetrics.textContent = err instanceof Error ? err.message : String(err);
  }
});

seoAiBtn.addEventListener('click', async () => {
  if (!latestSeoReport) return;
  seoAiAdvice.classList.remove('hidden');
  seoAiAdvice.textContent = 'Generating local SEO suggestions…';
  try {
    const res = await window.glance.suggestSeo(latestSeoReport);
    seoAiAdvice.replaceChildren();
    renderMarkdownInto(seoAiAdvice, `**${res.model}**\n\n${res.text}`);
  } catch (err) {
    seoAiAdvice.textContent = err instanceof Error ? err.message : String(err);
  }
});

// Voice Agent & Local Mic VAD
async function runVoiceText(cmd: string): Promise<void> {
  const clean = cmd.trim();
  if (!clean) return;
  voiceReply.classList.remove('hidden');
  voiceReply.textContent = `Running "${clean}"…`;
  try {
    const res = await window.glance.voiceCommand(clean, voiceSpeakCheck.checked);
    voiceReply.replaceChildren();
    renderMarkdownInto(voiceReply, res.reply);
    if (res.openPane) openPane(res.openPane);
  } catch (err) {
    voiceReply.textContent = err instanceof Error ? err.message : String(err);
  }
}

voiceForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const cmd = voiceInput.value.trim();
  if (!cmd) return;
  voiceInput.value = '';
  void runVoiceText(cmd);
});
voiceStopBtn.addEventListener('click', () => void window.glance.voiceStop());
for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('.voice-quick'))) {
  btn.addEventListener('click', () => {
    if (btn.dataset.cmd) void runVoiceText(btn.dataset.cmd);
  });
}

let micStream: MediaStream | null = null;
let micCtx: AudioContext | null = null;
let micProc: ScriptProcessorNode | null = null;
let recordedChunks: Float32Array[] = [];
let speechDetected = false;
let lastSpeechTime = 0;

function stopMicMonitor(): void {
  micProc?.disconnect();
  micProc = null;
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
  void micCtx?.close();
  micCtx = null;
  voiceVadFill.style.width = '0%';
  voiceMicBtn.textContent = 'Mic Listen';
}

async function finalizeVoiceCapture(sampleRate: number): Promise<void> {
  const chunks = recordedChunks;
  recordedChunks = [];
  stopMicMonitor();
  if (chunks.length === 0) return;

  voiceStatusBadge.textContent = 'Transcribing offline (whisper-cli)…';
  try {
    const wav = encodeWav16k(chunks, sampleRate);
    const transcript = await window.glance.voiceTranscribeWav(wav);
    if (!transcript) {
      voiceStatusBadge.textContent = 'No speech recognized — try speaking clearly.';
      return;
    }
    voiceInput.value = transcript;
    await runVoiceText(transcript);
  } catch (err) {
    voiceReply.classList.remove('hidden');
    voiceReply.textContent = err instanceof Error ? err.message : String(err);
  }
}

voiceMicBtn.addEventListener('click', async () => {
  if (micStream && micCtx) {
    const rate = micCtx.sampleRate;
    if (speechDetected) {
      await finalizeVoiceCapture(rate);
    } else {
      recordedChunks = [];
      stopMicMonitor();
    }
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    micCtx = new AudioContext();
    const src = micCtx.createMediaStreamSource(micStream);
    micProc = micCtx.createScriptProcessor(4096, 1, 1);
    recordedChunks = [];
    speechDetected = false;
    lastSpeechTime = Date.now();
    const rate = micCtx.sampleRate;

    micProc.onaudioprocess = (e) => {
      const data = e.inputBuffer.getChannelData(0);
      const rms = computeAudioRms(data);
      voiceVadFill.style.width = `${Math.min(100, Math.round(rms * 420))}%`;
      recordedChunks.push(new Float32Array(data));
      if (recordedChunks.length > 180) recordedChunks.shift(); // cap ~45s buffer

      if (isSpeechRms(rms)) {
        speechDetected = true;
        lastSpeechTime = Date.now();
        voiceStatusBadge.textContent = 'Listening… (pause 1s to send)';
      } else if (speechDetected && Date.now() - lastSpeechTime > 950) {
        speechDetected = false;
        void finalizeVoiceCapture(rate);
      }
    };

    src.connect(micProc);
    micProc.connect(micCtx.destination);
    voiceMicBtn.textContent = 'Stop Mic';
    voiceStatusBadge.textContent = 'Listening… speak a command';
  } catch (err) {
    voiceReply.classList.remove('hidden');
    voiceReply.textContent = err instanceof Error ? err.message : 'Microphone unavailable';
    stopMicMonitor();
  }
});
sleepSelect.addEventListener('change', () => {
  const mins = Number(sleepSelect.value);
  if (Number.isFinite(mins)) void window.glance.setSleepMinutes(mins);
});

window.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'l') {
    event.preventDefault();
    urlInput.focus();
    urlInput.select();
  }
});

window.glance.onFocusAddressBar(() => {
  urlInput.focus();
  urlInput.select();
});
window.glance.onTogglePanel(togglePanel);
window.glance.onOpenFind(() => {
  findBar.classList.remove('hidden');
  findInput.focus();
  findInput.select();
});
window.glance.onOpenHistory(() => openPane('library'));
window.glance.onAiStream((partialText) => {
  if (!activeStreamBubble) return;
  activeStreamBubble.replaceChildren();
  renderMarkdownInto(activeStreamBubble, partialText);
  chatMessages.scrollTop = chatMessages.scrollHeight;
});
window.glance.onStateChange(render);
void window.glance.getState().then(render);

export {};
