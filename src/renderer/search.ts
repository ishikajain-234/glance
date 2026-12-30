/**
 * Glance Search results page (zero-preload, zero third-party branding).
 * Communicates with the main process strictly through URL hash actions,
 * and receives fetched results + optional streamed AI overview via window hooks.
 */

interface SearchResultItem {
  title: string;
  url: string;
  host: string;
  displayUrl: string;
  snippet: string;
}

interface ResultsPayload {
  query: string;
  results: SearchResultItem[];
  error?: string;
}

interface AiPayload {
  status: 'loading' | 'streaming' | 'done' | 'error';
  text?: string;
  model?: string;
  message?: string;
}

const AUTO_AI_KEY = 'glance_search_auto_ai';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const searchForm = $<HTMLFormElement>('search-form');
const searchInput = $<HTMLInputElement>('search-input');
const homeBtn = $<HTMLButtonElement>('home-btn');
const aiBtn = $<HTMLButtonElement>('ai-btn');
const autoAiChk = $<HTMLInputElement>('auto-ai-chk');
const aiCard = $<HTMLElement>('ai-card');
const aiModel = $<HTMLSpanElement>('ai-model');
const aiBody = $<HTMLDivElement>('ai-body');
const aiClose = $<HTMLButtonElement>('ai-close');
const statusEl = $<HTMLDivElement>('status');
const resultsEl = $<HTMLOListElement>('results');

const params = new URLSearchParams(window.location.search);
let currentQuery = (params.get('q') ?? '').trim();
let currentResults: SearchResultItem[] = [];
let aiRequested = false;

searchInput.value = currentQuery;
if (currentQuery) document.title = `${currentQuery} — Glance Search`;

function isAutoAiOn(): boolean {
  try {
    return localStorage.getItem(AUTO_AI_KEY) !== 'off';
  } catch {
    return true;
  }
}

autoAiChk.checked = isAutoAiOn();
autoAiChk.addEventListener('change', () => {
  try {
    localStorage.setItem(AUTO_AI_KEY, autoAiChk.checked ? 'on' : 'off');
  } catch {
    // ignore storage errors
  }
  if (autoAiChk.checked && currentQuery && !aiRequested) requestAi();
});

function sendHashAction(action: string): void {
  window.location.hash = `#${action}-${Date.now()}`;
}

function requestAi(): void {
  if (!currentQuery) return;
  aiRequested = true;
  aiCard.classList.remove('hidden');
  aiModel.textContent = 'Thinking…';
  aiBody.textContent = '';
  const p = document.createElement('p');
  p.className = 'ai-muted';
  p.textContent = 'Synthesizing answer with local AI…';
  aiBody.appendChild(p);
  sendHashAction('ai');
}

function renderLoading(): void {
  resultsEl.replaceChildren();
  if (!currentQuery) {
    statusEl.textContent = 'Type anything above to search with Glance.';
    return;
  }
  statusEl.textContent = `Searching for "${currentQuery}"…`;
  for (let i = 0; i < 5; i++) {
    const li = document.createElement('li');
    li.className = 'skel';
    li.innerHTML =
      '<div class="skel-line short"></div><div class="skel-line title"></div><div class="skel-line long"></div>';
    resultsEl.appendChild(li);
  }
}

function renderInlineMarkdown(parent: HTMLElement, text: string): void {
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[\d+\])/g;
  let last = 0;
  for (const m of text.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) parent.appendChild(document.createTextNode(text.slice(last, idx)));
    const tok = m[0];
    if (tok.startsWith('**') && tok.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = tok.slice(2, -2);
      parent.appendChild(strong);
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      const code = document.createElement('code');
      code.textContent = tok.slice(1, -1);
      parent.appendChild(code);
    } else if (tok.startsWith('[') && tok.endsWith(']')) {
      const n = Number(tok.slice(1, -1));
      const target = Number.isInteger(n) && n >= 1 ? currentResults[n - 1] : undefined;
      if (target && /^https?:\/\//i.test(target.url)) {
        const a = document.createElement('a');
        a.className = 'ai-cite';
        a.href = target.url;
        a.textContent = tok;
        a.title = target.title;
        parent.appendChild(a);
      } else {
        parent.appendChild(document.createTextNode(tok));
      }
    }
    last = idx + tok.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

function renderMarkdown(container: HTMLElement, md: string): void {
  container.replaceChildren();
  const lines = md.split(/\r?\n/);
  let ul: HTMLUListElement | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      ul = null;
      continue;
    }
    if (/^[-*•]\s+/.test(line)) {
      if (!ul) {
        ul = document.createElement('ul');
        container.appendChild(ul);
      }
      const li = document.createElement('li');
      renderInlineMarkdown(li, line.replace(/^[-*•]\s+/, ''));
      ul.appendChild(li);
    } else {
      ul = null;
      const p = document.createElement('p');
      renderInlineMarkdown(p, line);
      container.appendChild(p);
    }
  }
}

function renderResults(payload: ResultsPayload): void {
  currentQuery = payload.query;
  currentResults = payload.results;
  searchInput.value = currentQuery;
  document.title = currentQuery ? `${currentQuery} — Glance Search` : 'Glance Search';
  resultsEl.replaceChildren();

  if (payload.error && payload.results.length === 0) {
    statusEl.textContent = '';
    const box = document.createElement('div');
    box.className = 'empty-box';
    box.textContent = payload.error;
    resultsEl.appendChild(box);
    return;
  }

  if (payload.results.length === 0) {
    statusEl.textContent = `No results found for "${currentQuery}".`;
    const box = document.createElement('div');
    box.className = 'empty-box';
    box.textContent = 'Try different keywords, ask Glance AI, or open this query once on Google, Brave, or DuckDuckGo above.';
    resultsEl.appendChild(box);
    return;
  }

  statusEl.textContent = `${payload.results.length} results for "${currentQuery}"`;

  payload.results.forEach((item, idx) => {
    const li = document.createElement('li');
    li.className = 'result-item';

    const meta = document.createElement('div');
    meta.className = 'result-meta';
    const num = document.createElement('span');
    num.className = 'result-index';
    num.textContent = String(idx + 1);
    const host = document.createElement('span');
    host.className = 'result-host';
    host.textContent = item.displayUrl || item.host;
    meta.append(num, host);

    const a = document.createElement('a');
    a.className = 'result-title';
    a.href = /^https?:\/\//i.test(item.url) ? item.url : '#';
    a.textContent = item.title;

    li.append(meta, a);
    if (item.snippet) {
      const sn = document.createElement('p');
      sn.className = 'result-snippet';
      sn.textContent = item.snippet;
      li.appendChild(sn);
    }
    resultsEl.appendChild(li);
  });

  if (isAutoAiOn() && !aiRequested && currentQuery) {
    requestAi();
  }
}

function renderAi(payload: AiPayload): void {
  aiCard.classList.remove('hidden');
  if (payload.status === 'loading') {
    aiModel.textContent = 'Thinking…';
    aiBody.replaceChildren();
    const p = document.createElement('p');
    p.className = 'ai-muted';
    p.textContent = 'Synthesizing answer with local AI…';
    aiBody.appendChild(p);
    return;
  }
  if (payload.status === 'streaming') {
    aiModel.textContent = payload.model ? `${payload.model} · streaming` : 'Streaming…';
    renderMarkdown(aiBody, payload.text ?? '');
    return;
  }
  if (payload.status === 'done') {
    aiModel.textContent = payload.model ? `via ${payload.model}` : 'Local AI';
    renderMarkdown(aiBody, payload.text || '(No answer)');
    return;
  }
  aiModel.textContent = 'Unavailable';
  aiBody.replaceChildren();
  const p = document.createElement('p');
  p.className = 'ai-muted';
  p.textContent =
    payload.message || 'Start local Ollama (or add a Gemini key in Settings) to show instant AI answers here.';
  aiBody.appendChild(p);
}

// Hooks invoked by TabManager in the main process
const win = window as unknown as {
  __glanceSearchResults?: (payload: ResultsPayload) => void;
  __glanceSearchAi?: (payload: AiPayload) => void;
  __glancePendingResults?: ResultsPayload;
  __glancePendingAi?: AiPayload;
};
win.__glanceSearchResults = renderResults;
win.__glanceSearchAi = renderAi;

// UI events
searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = searchInput.value.trim();
  if (!q) return;
  window.location.hash = `#q=${encodeURIComponent(q)}`;
});

homeBtn.addEventListener('click', () => sendHashAction('home'));
aiBtn.addEventListener('click', () => requestAi());
aiClose.addEventListener('click', () => aiCard.classList.add('hidden'));

document.querySelectorAll<HTMLButtonElement>('[data-ext]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const ext = btn.dataset.ext;
    const q = searchInput.value.trim() || currentQuery;
    if (!ext || !q) return;
    window.location.hash = `#ext=${ext}&q=${encodeURIComponent(q)}`;
  });
});

// Press `/` anywhere on the results page to focus the search input
window.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== searchInput && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
});

if (win.__glancePendingResults) {
  renderResults(win.__glancePendingResults);
  delete win.__glancePendingResults;
} else {
  renderLoading();
}
if (win.__glancePendingAi) {
  renderAi(win.__glancePendingAi);
  delete win.__glancePendingAi;
}

export {};
