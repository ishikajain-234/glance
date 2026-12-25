const params = new URLSearchParams(window.location.search);
const engine = params.get('engine') === 'google' ? 'google' : 'duckduckgo';
const isPrivate = params.get('mode') === 'private';

const modeNote = document.getElementById('mode-note') as HTMLParagraphElement;
const form = document.getElementById('home-search-form') as HTMLFormElement;
const input = document.getElementById('home-search-input') as HTMLInputElement;

if (isPrivate) {
  modeNote.textContent = 'Private Tab — cookies and history stay in RAM and vanish on close';
  modeNote.classList.add('private');
}

function resolveTarget(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!/\s/.test(trimmed) && /^localhost(:\d+)?(\/.*)?$/i.test(trimmed)) return `http://${trimmed}`;
  if (!/\s/.test(trimmed) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(trimmed)) return `https://${trimmed}`;
  const base = engine === 'google' ? 'https://www.google.com/search?q=' : 'https://duckduckgo.com/?q=';
  return `${base}${encodeURIComponent(trimmed)}`;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!input.value.trim()) return;
  window.location.href = resolveTarget(input.value);
});

export {};
