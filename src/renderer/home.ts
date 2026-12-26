const params = new URLSearchParams(window.location.search);
const engineParam = params.get('engine');
const engine = engineParam === 'google' || engineParam === 'duckduckgo' ? engineParam : 'brave';
const isPrivate = params.get('mode') === 'private';

const modeNote = document.getElementById('mode-note') as HTMLParagraphElement;
const triggerBtn = document.getElementById('home-search-trigger') as HTMLButtonElement;
const triggerLabel = document.getElementById('trigger-label') as HTMLSpanElement;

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

export {};
