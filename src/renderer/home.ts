const params = new URLSearchParams(window.location.search);
const engineParam = params.get('engine');
const engine = engineParam === 'google' || engineParam === 'duckduckgo' ? engineParam : 'brave';
const isPrivate = params.get('mode') === 'private';
const rawRecent = params.get('recent');

const modeNote = document.getElementById('mode-note') as HTMLParagraphElement;
const triggerBtn = document.getElementById('home-search-trigger') as HTMLButtonElement;
const triggerLabel = document.getElementById('trigger-label') as HTMLSpanElement;
const recentWrap = document.getElementById('recent-wrap') as HTMLDivElement;
const recentList = document.getElementById('recent-list') as HTMLDivElement;

const engineLabel = engine === 'google' ? 'Google' : engine === 'duckduckgo' ? 'DuckDuckGo' : 'Brave Search';
triggerLabel.textContent = `Search with ${engineLabel} or enter website…`;

if (isPrivate) {
  modeNote.textContent = 'Private Tab — cookies and history stay in RAM and vanish on close';
  modeNote.classList.add('private');
}

function jumpToOmnibar(): void {
  window.location.hash = `#focus-${Date.now()}`;
}

triggerBtn.addEventListener('click', jumpToOmnibar);

// Typing while the New Tab canvas has focus transfers focus straight into the autocomplete Omnibar
window.addEventListener('keydown', (event) => {
  if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.length === 1) {
    jumpToOmnibar();
  }
});

if (!isPrivate && rawRecent) {
  try {
    const items = JSON.parse(rawRecent) as Array<{ url?: string; title?: string }>;
    const safeItems = Array.isArray(items)
      ? items.filter((i) => typeof i.url === 'string' && /^https?:\/\//i.test(i.url))
      : [];
    if (safeItems.length > 0) {
      recentWrap.classList.remove('hidden');
      for (const item of safeItems.slice(0, 6)) {
        const a = document.createElement('a');
        a.className = 'recent-card';
        a.href = item.url!;
        const title = document.createElement('div');
        title.className = 'recent-title';
        title.textContent = item.title || item.url!;
        const host = document.createElement('div');
        host.className = 'recent-host';
        try {
          host.textContent = new URL(item.url!).hostname.replace(/^www\./, '');
        } catch {
          host.textContent = item.url!;
        }
        a.append(title, host);
        recentList.appendChild(a);
      }
    }
  } catch {
    // ignore malformed recent query
  }
}

export {};
