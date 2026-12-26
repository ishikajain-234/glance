const params = new URLSearchParams(window.location.search);
const engineParam = params.get('engine');
const engine = engineParam === 'google' || engineParam === 'duckduckgo' ? engineParam : 'brave';
const isPrivate = params.get('mode') === 'private';

const modeNote = document.getElementById('mode-note') as HTMLParagraphElement;
const form = document.getElementById('home-search-form') as HTMLFormElement;
const input = document.getElementById('home-search-input') as HTMLInputElement;

const engineLabel = engine === 'google' ? 'Google' : engine === 'duckduckgo' ? 'DuckDuckGo' : 'Brave Search';
input.placeholder = `Search with ${engineLabel} or enter website…`;

if (isPrivate) {
  modeNote.textContent = 'Private Tab — cookies and history stay in RAM and vanish on close';
  modeNote.classList.add('private');
}

function resolveTarget(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!/\s/.test(trimmed) && /^localhost(:\d+)?(\/.*)?$/i.test(trimmed)) return `http://${trimmed}`;
  if (!/\s/.test(trimmed) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(trimmed)) return `https://${trimmed}`;

  const bases = {
    brave: 'https://search.brave.com/search?q=',
    duckduckgo: 'https://duckduckgo.com/?q=',
    google: 'https://www.google.com/search?q=',
  };
  return `${bases[engine]}${encodeURIComponent(trimmed)}`;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!input.value.trim()) return;
  window.location.href = resolveTarget(input.value);
});

export {};
