import { ATMOSPHERES, AtmosphereRenderer, type AtmosphereId } from './atmosphere.js';
import { FerryBoard } from './flapboard.js';
import { parseTopSites } from './flap-logic.js';
import { isSoundOn, onSoundChange, setAmbience, setSoundOn, toggleSound } from './sound.js';
import { hourOf, rgbaCss, skyAt } from './time-of-day.js';

// ---------------------------------------------------------------------------
// Wallpaper catalogue (Brave-style: every option is a background you pick)
// ---------------------------------------------------------------------------

type WallKind = 'gradient' | 'atmosphere' | 'live';
interface Wallpaper {
  key: string; // persisted id, e.g. g:aurora, a:ocean, l:ferry
  kind: WallKind;
  id: string;
  label: string;
}

const GRADIENTS: Wallpaper[] = [
  { key: 'g:auto', kind: 'gradient', id: 'auto', label: 'Auto · time of day' },
  { key: 'g:aurora', kind: 'gradient', id: 'aurora', label: 'Aurora' },
  { key: 'g:ocean', kind: 'gradient', id: 'ocean', label: 'Ocean' },
  { key: 'g:dune', kind: 'gradient', id: 'dune', label: 'Ember' },
  { key: 'g:emerald', kind: 'gradient', id: 'emerald', label: 'Emerald' },
  { key: 'g:violet', kind: 'gradient', id: 'violet', label: 'Violet' },
  { key: 'g:obsidian', kind: 'gradient', id: 'obsidian', label: 'Obsidian' },
];
const ATMOS: Wallpaper[] = ATMOSPHERES.map((a) => ({ key: `a:${a.id}`, kind: 'atmosphere', id: a.id, label: a.label }));
const LIVE: Wallpaper[] = [{ key: 'l:ferry', kind: 'live', id: 'ferry', label: 'Ferry departures' }];
const ALL = [...GRADIENTS, ...ATMOS, ...LIVE];

const KEY_BACKDROP = 'glance_home_backdrop';
const KEY_PICKED = 'glance_home_backdrop_picked';
const KEY_LEGACY_THEME = 'glance_home_theme';

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}
function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Reads the saved wallpaper. Until the user explicitly picks one, the default is Auto (time of day). */
function savedWallpaperKey(): string {
  const saved = load(KEY_BACKDROP);
  if (load(KEY_PICKED) === '1' && saved && ALL.some((w) => w.key === saved)) return saved;
  void KEY_LEGACY_THEME;
  return 'g:auto';
}

// ---------------------------------------------------------------------------
// Auto gradient: colours follow the local time of day, blending continuously
// ---------------------------------------------------------------------------

let skyTimer = 0;
function paintSky(): void {
  const sky = skyAt(hourOf(new Date()));
  const root = document.documentElement.style;
  root.setProperty('--tod-base', rgbaCss(sky.base));
  root.setProperty('--tod-1', rgbaCss(sky.glow[0]));
  root.setProperty('--tod-2', rgbaCss(sky.glow[1]));
  root.setProperty('--tod-3', rgbaCss(sky.glow[2]));
  const label = document.querySelector<HTMLElement>('.thumb-gradient-auto .thumb-label');
  if (label) label.textContent = `Auto · ${sky.name}`;
}
function startSky(): void {
  paintSky();
  if (!skyTimer) skyTimer = window.setInterval(paintSky, 30_000);
}
function stopSky(): void {
  clearInterval(skyTimer);
  skyTimer = 0;
}

// ---------------------------------------------------------------------------
// Page params
// ---------------------------------------------------------------------------

const params = new URLSearchParams(window.location.search);
const isPrivate = params.get('mode') === 'private';
const topSites = isPrivate ? [] : parseTopSites(params.get('sites'));

// ---------------------------------------------------------------------------
// Wallpaper application
// ---------------------------------------------------------------------------

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('atmosphere-canvas');
const ferryMount = $<HTMLDivElement>('ferry-mount');
const atmoQuick = $<HTMLButtonElement>('atmo-quick');
const atmoQuickLabel = $<HTMLSpanElement>('atmo-quick-label');
const atmoMenu = $<HTMLDivElement>('atmo-menu');

let atmosphere: AtmosphereRenderer | null = null;
let ferry: FerryBoard | null = null;
let currentKey = '';

function getAtmosphere(): AtmosphereRenderer | null {
  if (!atmosphere) {
    try {
      atmosphere = new AtmosphereRenderer(canvas);
    } catch {
      atmosphere = null;
    }
  }
  return atmosphere;
}

function applyWallpaper(key: string, persist = true): void {
  const wp = ALL.find((w) => w.key === key) ?? GRADIENTS[0];
  currentKey = wp.key;
  if (persist) store(KEY_BACKDROP, wp.key);

  document.body.dataset.wallpaper = wp.kind;
  document.body.dataset.theme = wp.kind === 'gradient' ? wp.id : 'none';
  if (wp.key === 'g:auto') startSky();
  else stopSky();

  // Atmospheres
  if (wp.kind === 'atmosphere') {
    getAtmosphere()?.show(wp.id as AtmosphereId);
    setAmbience(wp.id as AtmosphereId);
    atmoQuick.classList.remove('hidden');
    atmoQuickLabel.textContent = wp.label;
  } else {
    atmosphere?.hide();
    setAmbience(null);
    atmoQuick.classList.add('hidden');
    closeAtmoMenu();
  }

  // Live: Ferry departures board
  if (wp.kind === 'live') {
    if (!ferry) {
      ferry = new FerryBoard(topSites, isPrivate);
      ferry.mount(ferryMount);
    }
  } else if (ferry) {
    ferry.unmount();
    ferry = null;
  }

  syncSelection();
}

// ---------------------------------------------------------------------------
// Customize panel (Brave-style backgrounds gallery)
// ---------------------------------------------------------------------------

const panel = $<HTMLElement>('customize-panel');
const panelSections = $<HTMLDivElement>('panel-sections');
const customizeBtn = $<HTMLButtonElement>('customize-btn');
const optSound = $<HTMLInputElement>('opt-sound');
const soundBtn = $<HTMLButtonElement>('sound-btn');

function buildThumb(wp: Wallpaper): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `thumb thumb-${wp.kind} thumb-${wp.kind}-${wp.id}`;
  btn.dataset.key = wp.key;
  btn.setAttribute('aria-label', `${wp.label} background`);
  const art = document.createElement('span');
  art.className = 'thumb-art';
  if (wp.kind === 'live') {
    art.textContent = 'DEP 18:42';
  }
  const label = document.createElement('span');
  label.className = 'thumb-label';
  label.textContent = wp.label;
  btn.append(art, label);
  btn.addEventListener('click', () => {
    store(KEY_PICKED, '1');
    applyWallpaper(wp.key);
  });
  return btn;
}

function buildPanel(): void {
  const groups: Array<[string, Wallpaper[]]> = [
    ['Gradients', GRADIENTS],
    ['Atmospheres', ATMOS],
    ['Live', LIVE],
  ];
  for (const [title, items] of groups) {
    const section = document.createElement('section');
    section.className = 'panel-section';
    const h = document.createElement('h3');
    h.textContent = title;
    const grid = document.createElement('div');
    grid.className = 'thumb-grid';
    items.forEach((wp) => grid.appendChild(buildThumb(wp)));
    section.append(h, grid);
    panelSections.appendChild(section);
  }
}

function syncSelection(): void {
  panelSections.querySelectorAll<HTMLButtonElement>('.thumb').forEach((t) => {
    const on = t.dataset.key === currentKey;
    t.classList.toggle('selected', on);
    t.setAttribute('aria-pressed', String(on));
  });
  atmoMenu.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    b.classList.toggle('selected', b.dataset.key === currentKey);
  });
}

function setPanel(open: boolean): void {
  panel.classList.toggle('open', open);
  panel.setAttribute('aria-hidden', String(!open));
  customizeBtn.setAttribute('aria-expanded', String(open));
}

customizeBtn.addEventListener('click', () => setPanel(!panel.classList.contains('open')));
$<HTMLButtonElement>('panel-close').addEventListener('click', () => setPanel(false));
document.addEventListener('click', (e) => {
  const target = e.target as Node;
  if (panel.classList.contains('open') && !panel.contains(target) && !customizeBtn.contains(target)) setPanel(false);
  if (!atmoMenu.classList.contains('hidden') && !atmoMenu.contains(target) && !atmoQuick.contains(target)) closeAtmoMenu();
});

// Quick atmosphere switcher (atmos.earth-style footer control)
function closeAtmoMenu(): void {
  atmoMenu.classList.add('hidden');
  atmoQuick.setAttribute('aria-expanded', 'false');
}
ATMOS.forEach((wp) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.role = 'menuitem';
  b.dataset.key = wp.key;
  b.className = `atmo-item atmo-item-${wp.id}`;
  b.textContent = wp.label;
  b.addEventListener('click', () => {
    store(KEY_PICKED, '1');
    applyWallpaper(wp.key);
    closeAtmoMenu();
  });
  atmoMenu.appendChild(b);
});
atmoQuick.addEventListener('click', () => {
  const open = atmoMenu.classList.toggle('hidden') === false;
  atmoQuick.setAttribute('aria-expanded', String(open));
});

// Sound
function renderSound(on: boolean): void {
  soundBtn.textContent = on ? '🔊' : '🔇';
  soundBtn.classList.toggle('active', on);
  optSound.checked = on;
}
soundBtn.addEventListener('click', () => toggleSound());
optSound.addEventListener('change', () => setSoundOn(optSound.checked));
onSoundChange(renderSound);
renderSound(isSoundOn());


// Offline game shortcut — handled by the main process via an in-page hash change
$<HTMLButtonElement>('game-btn').addEventListener('click', () => {
  window.location.hash = `#play-game-${Date.now()}`;
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

buildPanel();
paintSky(); // keeps the Auto thumbnail live even when another wallpaper is chosen
applyWallpaper(savedWallpaperKey(), false);

// ---------------------------------------------------------------------------
// Search trigger / omnibar hand-off (unchanged behaviour)
// ---------------------------------------------------------------------------

const modeNote = $<HTMLParagraphElement>('mode-note');
const triggerBtn = $<HTMLButtonElement>('home-search-trigger');
const triggerLabel = $<HTMLSpanElement>('trigger-label');

triggerLabel.textContent = 'Search, ask AI, or enter website…';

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
  if (event.key === 'Escape') {
    setPanel(false);
    closeAtmoMenu();
    return;
  }
  if (panel.contains(document.activeElement)) return;
  if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.length === 1) {
    jumpToOmnibar();
  }
});

export {};
