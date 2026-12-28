import type { WebContents } from 'electron';
import { isSafeWebUrl } from '../shared/url';

interface ElementRect {
  found: boolean;
  x: number;
  y: number;
  isTextInput: boolean;
}

async function locateRef(wc: WebContents, ref: number): Promise<ElementRect> {
  if (!Number.isInteger(ref) || ref <= 0) {
    return { found: false, x: 0, y: 0, isTextInput: false };
  }
  const script = `(() => {
    const el = document.querySelector('[data-glance-ref="${ref}"]');
    if (!el) return { found: false, x: 0, y: 0, isTextInput: false };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    const isTextInput = tag === 'input' || tag === 'textarea' || el.isContentEditable;
    return {
      found: true,
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      isTextInput
    };
  })()`;
  return (await wc.executeJavaScript(script)) as ElementRect;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForSettle(wc: WebContents, maxMs = 3000): Promise<void> {
  await sleep(250);
  const steps = Math.ceil(maxMs / 200);
  for (let i = 0; i < steps && !wc.isDestroyed() && wc.isLoading(); i++) {
    await sleep(200);
  }
}

export async function clickRef(wc: WebContents, ref: number): Promise<string> {
  const pos = await locateRef(wc, ref);
  if (!pos.found) {
    return `Element [${ref}] not found; page may have re-rendered.`;
  }

  wc.focus();
  wc.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y });
  wc.sendInputEvent({ type: 'mouseDown', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  await waitForSettle(wc);
  return `Clicked [${ref}]`;
}

export async function typeIntoRef(
  wc: WebContents,
  ref: number,
  text: string,
  submit = false
): Promise<string> {
  const pos = await locateRef(wc, ref);
  if (!pos.found) {
    return `Element [${ref}] not found; page may have re-rendered.`;
  }

  // Focus the WebContentsView before clicking/typing so input doesn't stay trapped in the side panel
  wc.focus();
  wc.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y });
  wc.sendInputEvent({ type: 'mouseDown', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  await sleep(100);
  wc.selectAll();
  await wc.insertText(text);

  if (submit) {
    // Chromium requires keyDown + char('\r') + keyUp to reliably trigger HTML form submission
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await waitForSettle(wc);
  } else {
    await sleep(180);
  }

  return `Typed "${text.slice(0, 40)}" into [${ref}]${submit ? ' + Enter' : ''}`;
}

export async function selectOptionRef(
  wc: WebContents,
  ref: number,
  value: string
): Promise<string> {
  if (!Number.isInteger(ref) || ref <= 0) {
    return `Invalid element ref [${ref}].`;
  }
  const safeVal = JSON.stringify(value);
  const ok = (await wc.executeJavaScript(`(() => {
    const el = document.querySelector('[data-glance-ref="${ref}"]');
    if (!el || el.tagName.toLowerCase() !== 'select') return false;
    for (const opt of Array.from(el.options)) {
      if (opt.value === ${safeVal} || opt.text.trim().toLowerCase() === ${safeVal}.toLowerCase()) {
        el.value = opt.value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
    }
    return false;
  })()`)) as boolean;

  return ok ? `Selected "${value}" on [${ref}]` : `Option "${value}" not found on [${ref}]`;
}

const ALLOWED_KEYS = new Map<string, string>([
  ['enter', 'Return'],
  ['return', 'Return'],
  ['escape', 'Escape'],
  ['esc', 'Escape'],
  ['tab', 'Tab'],
  ['arrowdown', 'Down'],
  ['down', 'Down'],
  ['arrowup', 'Up'],
  ['up', 'Up'],
  ['backspace', 'Backspace'],
]);

export async function pressKey(wc: WebContents, rawKey: string): Promise<string> {
  const keyCode = ALLOWED_KEYS.get(rawKey.trim().toLowerCase());
  if (!keyCode) {
    return `Unsupported key "${rawKey}". Allowed: Enter, Escape, Tab, ArrowDown, ArrowUp, Backspace.`;
  }
  wc.focus();
  wc.sendInputEvent({ type: 'keyDown', keyCode });
  if (keyCode === 'Return') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
  wc.sendInputEvent({ type: 'keyUp', keyCode });
  await waitForSettle(wc, 1500);
  return `Pressed ${rawKey}`;
}

export async function waitForPage(
  wc: WebContents,
  opts: { ms?: number; text?: string }
): Promise<string> {
  const maxMs = Math.max(100, Math.min(5000, Number(opts.ms ?? 1500)));
  const target = (opts.text ?? '').trim();

  if (!target) {
    await sleep(maxMs);
    return `Waited ${maxMs} ms`;
  }

  const deadline = Date.now() + maxMs;
  const escaped = JSON.stringify(target.toLowerCase());
  while (Date.now() < deadline && !wc.isDestroyed()) {
    const found = (await wc
      .executeJavaScript(`(document.body?.innerText || '').toLowerCase().includes(${escaped})`)
      .catch(() => false)) as boolean;
    if (found) return `Found text "${target}"`;
    await sleep(200);
  }
  return `Timed out waiting ${maxMs} ms for "${target}"`;
}

export async function scrollPage(
  wc: WebContents,
  direction: 'up' | 'down' | 'top' | 'bottom'
): Promise<string> {
  if (direction === 'top') {
    await wc.executeJavaScript('window.scrollTo(0, 0)');
  } else if (direction === 'bottom') {
    await wc.executeJavaScript('window.scrollTo(0, document.body?.scrollHeight || 0)');
  } else {
    const deltaY = direction === 'down' ? 520 : -520;
    await wc.executeJavaScript(`window.scrollBy(0, ${deltaY})`);
  }
  await sleep(200);
  return `Scrolled ${direction}`;
}

export async function openSafeUrl(wc: WebContents, url: string): Promise<string> {
  if (!isSafeWebUrl(url)) {
    return `Blocked unsafe URL: ${url}`;
  }
  try {
    await wc.loadURL(url);
  } catch (err) {
    const code = (err as { errno?: number })?.errno;
    if (code !== -3) throw err;
  }
  await waitForSettle(wc);
  return `Opened ${url}`;
}

export async function goBack(wc: WebContents): Promise<string> {
  if (!wc.navigationHistory.canGoBack()) return 'No previous page in history';
  wc.navigationHistory.goBack();
  await waitForSettle(wc);
  return 'Navigated back';
}
