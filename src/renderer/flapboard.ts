/**
 * Ferry-style split-flap departures board, rendered as a full-screen New Tab wallpaper.
 * Inspired by chloeyan.me/ferry. Each cell = static top/bottom halves + two folding flaps
 * animated with the Web Animations API for a smooth, mechanical roll.
 */
import { clack } from './sound.js';
import { clockText, dateText, fitLabel, flipSequence, normalizeChar, remarkFor, type TopSite } from './flap-logic.js';

const HALF_MS = 42; // each half of one flip
const ROW_STAGGER_MS = 110;
const COL_JITTER_MS = 70;

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let lastClack = 0;
function throttledClack(): void {
  const now = performance.now();
  if (now - lastClack > 28) {
    lastClack = now;
    clack(0.07);
  }
}

class FlapCell {
  readonly el: HTMLSpanElement;
  private top: HTMLSpanElement;
  private bottom: HTMLSpanElement;
  private foldTop: HTMLSpanElement;
  private foldBottom: HTMLSpanElement;
  private cur = ' ';
  private target = ' ';
  private busy = false;

  constructor() {
    this.el = document.createElement('span');
    this.el.className = 'flap';
    const half = (cls: string) => {
      const s = document.createElement('span');
      s.className = cls;
      const b = document.createElement('b');
      b.textContent = ' ';
      s.appendChild(b);
      this.el.appendChild(s);
      return s;
    };
    this.top = half('flap-top');
    this.bottom = half('flap-bottom');
    this.foldTop = half('flap-fold flap-fold-top');
    this.foldBottom = half('flap-fold flap-fold-bottom');
  }

  private set(el: HTMLSpanElement, c: string): void {
    (el.firstChild as HTMLElement).textContent = c === ' ' ? '\u00a0' : c;
  }

  setInstant(c: string): void {
    this.cur = this.target = normalizeChar(c);
    [this.top, this.bottom, this.foldTop, this.foldBottom].forEach((e) => this.set(e, this.cur));
  }

  flipTo(c: string, delay = 0): void {
    this.target = normalizeChar(c);
    if (reducedMotion()) {
      this.setInstant(this.target);
      return;
    }
    if (this.busy || this.cur === this.target) return;
    this.busy = true;
    window.setTimeout(() => void this.run(), delay);
  }

  private async run(): Promise<void> {
    let seq = flipSequence(this.cur, this.target);
    while (seq.length) {
      const next = seq[0];
      await this.step(next);
      // Target may have changed mid-roll (e.g. clock tick) — recompute
      seq = flipSequence(this.cur, this.target);
    }
    this.busy = false;
  }

  private async step(next: string): Promise<void> {
    const prev = this.cur;
    this.set(this.top, next);
    this.set(this.foldTop, prev);
    this.set(this.foldBottom, next);
    this.set(this.bottom, prev);
    this.el.classList.add('flipping');
    throttledClack();
    await this.foldTop.animate([{ transform: 'rotateX(0deg)' }, { transform: 'rotateX(-90deg)' }], {
      duration: HALF_MS,
      easing: 'ease-in',
      fill: 'forwards',
    }).finished.catch(() => {});
    await this.foldBottom.animate([{ transform: 'rotateX(90deg)' }, { transform: 'rotateX(0deg)' }], {
      duration: HALF_MS,
      easing: 'ease-out',
      fill: 'forwards',
    }).finished.catch(() => {});
    this.set(this.bottom, next);
    this.set(this.foldTop, next);
    this.foldTop.getAnimations().forEach((a) => a.cancel());
    this.foldBottom.getAnimations().forEach((a) => a.cancel());
    this.el.classList.remove('flipping');
    this.cur = next;
  }
}

class FlapRow {
  readonly el: HTMLElement;
  private cells: FlapCell[] = [];

  constructor(length: number, tag: 'div' | 'a' = 'div') {
    this.el = document.createElement(tag);
    this.el.className = 'flap-row';
    for (let i = 0; i < length; i++) {
      const cell = new FlapCell();
      this.cells.push(cell);
      this.el.appendChild(cell.el);
    }
  }

  show(text: string, rowDelay = 0): void {
    const chars = text.padEnd(this.cells.length, ' ').slice(0, this.cells.length).split('');
    chars.forEach((c, i) => this.cells[i].flipTo(c, rowDelay + Math.random() * COL_JITTER_MS));
  }
}

// Column widths
const DEST = 18;
const GATE = 4;
const REMARK = 9;
const ROW_LEN = DEST + 2 + GATE + 2 + REMARK;

function departureText(site: TopSite, idx: number, now: number): string {
  const dest = fitLabel(site.host || site.title, DEST);
  const gate = String(idx + 1).padStart(2, '0').padEnd(GATE, ' ');
  return `${dest}  ${gate}  ${remarkFor(site.visitedAt, now).padEnd(REMARK, ' ')}`;
}

export class FerryBoard {
  readonly el: HTMLElement;
  private clockRow: FlapRow;
  private rows: FlapRow[] = [];
  private timer = 0;
  private mounted = false;

  constructor(private readonly sites: TopSite[], private readonly isPrivate: boolean) {
    this.el = document.createElement('section');
    this.el.className = 'ferry-board';
    this.el.setAttribute('aria-label', 'Departures board');

    const header = document.createElement('div');
    header.className = 'ferry-header';
    const title = document.createElement('h2');
    title.textContent = isPrivate ? 'Private Departures' : 'Glance Departures';
    header.appendChild(title);
    this.clockRow = new FlapRow(17);
    this.clockRow.el.classList.add('ferry-clock');
    header.appendChild(this.clockRow.el);
    this.el.appendChild(header);

    const cols = document.createElement('div');
    cols.className = 'ferry-cols';
    [['Destination', DEST], ['Gate', GATE], ['Remarks', REMARK]].forEach(([label, w]) => {
      const s = document.createElement('span');
      s.textContent = String(label);
      void w;
      cols.appendChild(s);
    });
    this.el.appendChild(cols);

    const list = document.createElement('div');
    list.className = 'ferry-rows';
    const count = Math.max(5, Math.min(6, sites.length || 5));
    for (let i = 0; i < count; i++) {
      const site = sites[i];
      const row = new FlapRow(ROW_LEN, site ? 'a' : 'div');
      if (site) {
        const a = row.el as HTMLAnchorElement;
        a.href = site.url;
        a.title = site.title || site.host;
        a.classList.add('ferry-link');
      }
      this.rows.push(row);
      list.appendChild(row.el);
    }
    this.el.appendChild(list);
  }

  private rowTexts(now: number): string[] {
    if (this.isPrivate) {
      return ['PRIVATE TAB', 'NOTHING IS LOGGED', '', 'SAFE TRAVELS', ''].map((t) => fitLabel(t, ROW_LEN)).slice(0, this.rows.length);
    }
    if (!this.sites.length) {
      return ['WELCOME ABOARD', 'BROWSE TO FILL', 'THIS BOARD', '', ''].map((t) => fitLabel(t, ROW_LEN)).slice(0, this.rows.length);
    }
    return this.rows.map((_, i) => (this.sites[i] ? departureText(this.sites[i], i, now) : ''.padEnd(ROW_LEN, ' ')));
  }

  /** Attach and roll the board into place. */
  mount(parent: HTMLElement): void {
    if (this.mounted) return;
    this.mounted = true;
    parent.appendChild(this.el);
    requestAnimationFrame(() => this.el.classList.add('visible'));
    const now = new Date();
    this.clockRow.show(`${clockText(now)}  ${dateText(now)}`, 0);
    this.rowTexts(now.getTime()).forEach((t, i) => this.rows[i].show(t, 180 + i * ROW_STAGGER_MS));
    this.scheduleTick();
  }

  private scheduleTick(): void {
    const now = new Date();
    const ms = 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 30;
    this.timer = window.setTimeout(() => {
      const d = new Date();
      this.clockRow.show(`${clockText(d)}  ${dateText(d)}`); // only changed digits flip
      this.scheduleTick();
    }, ms);
  }

  unmount(): void {
    if (!this.mounted) return;
    this.mounted = false;
    clearTimeout(this.timer);
    this.el.classList.remove('visible');
    const el = this.el;
    window.setTimeout(() => el.remove(), 700);
  }
}
