import type { WebContents, WebFrameMain } from 'electron';
import { isSafeWebUrl } from '../shared/url';
import { getFrameForRef } from './page-reader';

interface ElementRect {
  found: boolean;
  x: number;
  y: number;
  isTextInput: boolean;
  frame: WebFrameMain | null;
  occludedBy?: string;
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

/**
 * Runs a CDP callback on `wc.debugger` safely — works on BACKGROUND / UNFOCUSED / HEADLESS
 * Chromium WebContents WITHOUT stealing window or tab focus from the user!
 */
async function withDebugger<T>(wc: WebContents, fn: () => Promise<T>): Promise<T> {
  const alreadyAttached = wc.debugger.isAttached();
  try {
    if (!alreadyAttached) wc.debugger.attach('1.3');
    return await fn();
  } finally {
    if (!alreadyAttached && !wc.isDestroyed() && wc.debugger.isAttached()) {
      try {
        wc.debugger.detach();
      } catch {
        // ignore detach error
      }
    }
  }
}

/**
 * Computes the cumulative top-viewport `(left, top)` offset of any `WebFrameMain`
 * (including nested CROSS-ORIGIN `<iframe>`s!) by querying each parent frame's `<iframe>` rect.
 */
async function computeFrameViewportOffset(
  wc: WebContents,
  frame: WebFrameMain
): Promise<{ x: number; y: number }> {
  let offsetX = 0;
  let offsetY = 0;
  let cur: WebFrameMain | null = frame;
  let guard = 0;

  while (cur && cur !== wc.mainFrame && cur.parent && guard++ < 8) {
    const parent: WebFrameMain = cur.parent;
    const childUrl = cur.url || '';
    const childName = cur.name || '';
    try {
      const rect = (await parent.executeJavaScript(`(() => {
        const targetUrl = ${JSON.stringify(childUrl)};
        const targetName = ${JSON.stringify(childName)};
        const collectIframes = (root, d) => {
          if (!root || d > 5) return [];
          const list = Array.from(root.querySelectorAll('iframe'));
          for (const el of Array.from(root.querySelectorAll('*'))) {
            if (el.shadowRoot) list.push(...collectIframes(el.shadowRoot, d + 1));
          }
          return list;
        };
        const iframes = collectIframes(document, 0);
        let match = null;
        if (targetName) {
          match = iframes.find((f) => f.name === targetName || f.id === targetName) || null;
        }
        if (!match && targetUrl && targetUrl !== 'about:blank' && !targetUrl.startsWith('about:srcdoc')) {
          match = iframes.find((f) => f.src === targetUrl || f.getAttribute('src') === targetUrl) || null;
        }
        if (!match && targetUrl.startsWith('about:srcdoc')) {
          match = iframes.find((f) => f.hasAttribute('srcdoc')) || null;
        }
        if (!match && iframes.length === 1) match = iframes[0];
        if (!match) return { x: 0, y: 0 };
        match.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        const r = match.getBoundingClientRect();
        const st = window.getComputedStyle(match);
        const bl = parseFloat(st.borderLeftWidth || '0') || 0;
        const bt = parseFloat(st.borderTopWidth || '0') || 0;
        return { x: r.left + bl, y: r.top + bt };
      })()`)) as { x: number; y: number };
      offsetX += rect.x;
      offsetY += rect.y;
    } catch {
      // ignore if parent frame navigated
    }
    cur = parent;
  }

  return { x: Math.round(offsetX), y: Math.round(offsetY) };
}

/**
 * Resolves `[ref]` across the main frame, open Shadow DOMs, AND same-origin + cross-origin iframes,
 * computes top-viewport coordinates, and checks whether another element occludes the click point.
 */
async function locateRef(wc: WebContents, ref: number): Promise<ElementRect> {
  if (!Number.isInteger(ref) || ref <= 0) {
    return { found: false, x: 0, y: 0, isTextInput: false, frame: null };
  }

  const knownFrame = getFrameForRef(wc, ref);
  const candidateFrames: WebFrameMain[] = knownFrame
    ? [knownFrame]
    : (wc.mainFrame?.framesInSubtree ?? []).filter((f) => f && !f.isDestroyed());

  const findScript = `(() => {
    const findInRoot = (root, depth) => {
      if (!root || depth > 6) return null;
      const direct = root.querySelector('[data-glance-ref="${ref}"]');
      if (direct) return direct;
      for (const host of Array.from(root.querySelectorAll('*'))) {
        if (host.shadowRoot) {
          const hit = findInRoot(host.shadowRoot, depth + 1);
          if (hit) return hit;
        }
      }
      return null;
    };

    const mapHit = window.__glanceRefMap?.get(${ref});
    const el = (mapHit && mapHit.isConnected) ? mapHit : findInRoot(document, 0);
    if (!el) return { found: false, x: 0, y: 0, isTextInput: false };

    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const localX = Math.round(r.left + r.width / 2);
    const localY = Math.round(r.top + r.height / 2);

    let occludedBy;
    try {
      const rootNode = el.getRootNode();
      const hitEl =
        (rootNode && typeof rootNode.elementFromPoint === 'function'
          ? rootNode.elementFromPoint(localX, localY)
          : document.elementFromPoint(localX, localY)) || null;
      if (hitEl && hitEl !== el && !el.contains(hitEl) && !hitEl.contains(el)) {
        const label = (hitEl.getAttribute?.('aria-label') || hitEl.id || hitEl.className || '').toString().slice(0, 32);
        occludedBy = '<' + hitEl.tagName.toLowerCase() + (label ? ' ' + label : '') + '>';
      }
    } catch {}

    const tag = el.tagName.toLowerCase();
    const isTextInput = tag === 'input' || tag === 'textarea' || el.isContentEditable;
    return { found: true, x: localX, y: localY, isTextInput, ...(occludedBy ? { occludedBy } : {}) };
  })()`;

  for (const frame of candidateFrames) {
    try {
      const local = (await frame.executeJavaScript(findScript)) as Omit<ElementRect, 'frame'>;
      if (local.found) {
        const offset =
          frame === wc.mainFrame ? { x: 0, y: 0 } : await computeFrameViewportOffset(wc, frame);
        return {
          ...local,
          x: local.x + offset.x,
          y: local.y + offset.y,
          frame,
        };
      }
    } catch {
      // try next frame
    }
  }

  return { found: false, x: 0, y: 0, isTextInput: false, frame: null };
}

/** Dispatches trusted mouse click/move events — uses CDP Input on background tabs so focus is NEVER stolen. */
async function dispatchMouseClick(wc: WebContents, x: number, y: number, clickCount = 1): Promise<void> {
  if (wc.isFocused()) {
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    for (let c = 1; c <= clickCount; c++) {
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: c });
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: c });
      if (c < clickCount) await sleep(35);
    }
    return;
  }

  await withDebugger(wc, async () => {
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (let c = 1; c <= clickCount; c++) {
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        buttons: 1,
        clickCount: c,
      });
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        buttons: 0,
        clickCount: c,
      });
      if (c < clickCount) await sleep(35);
    }
  });
}

/**
 * Clicks an element reliably on BOTH focused tabs and occluded/headless background tabs.
 * - Focused tab: dispatches trusted OS/Chromium mouse events via `wc.sendInputEvent`.
 * - Unfocused / background / headless tab: dispatches full pointer+mouse+focus+native click
 *   directly inside the element's owning `WebFrameMain` (main frame, open Shadow DOM, or
 *   cross-origin `<iframe>`) in <15ms — never steals OS focus and never stalls on an
 *   occluded Chromium compositor waiting for a CDP mouse ACK.
 */
async function dispatchClickOnElement(
  wc: WebContents,
  frame: WebFrameMain | null,
  resolveExpr: string,
  x: number,
  y: number,
  clickCount = 1
): Promise<void> {
  if (wc.isFocused() || !frame || frame.isDestroyed()) {
    await dispatchMouseClick(wc, x, y, clickCount);
    return;
  }

  await frame
    .executeJavaScript(`(() => {
      const el = ${resolveExpr};
      if (!el || !el.isConnected) return false;
      const r = el.getBoundingClientRect();
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);
      const base = {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: cx,
        clientY: cy,
        button: 0,
        detail: ${clickCount},
      };
      el.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
      el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
      if (typeof el.focus === 'function') el.focus();
      el.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerType: 'mouse', isPrimary: true, buttons: 0 }));
      el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
      if (${clickCount} >= 2) {
        el.dispatchEvent(new MouseEvent('dblclick', { ...base, detail: 2 }));
      } else if (typeof el.click === 'function') {
        el.click();
      } else {
        el.dispatchEvent(new MouseEvent('click', { ...base, detail: 1 }));
      }
      return true;
    })()`)
    .catch(() => {});
}

async function dispatchMouseMove(wc: WebContents, x: number, y: number, buttons = 0): Promise<void> {
  if (wc.isFocused()) {
    wc.sendInputEvent({
      type: 'mouseMove',
      x,
      y,
      ...(buttons === 1 ? { modifiers: ['leftbuttondown'] } : {}),
    });
    return;
  }
  await withDebugger(wc, async () => {
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      buttons,
    });
  });
}

async function dispatchTextInsert(wc: WebContents, text: string): Promise<void> {
  if (wc.isFocused()) {
    await wc.insertText(text);
    return;
  }
  await withDebugger(wc, async () => {
    await wc.debugger.sendCommand('Input.insertText', { text });
  });
}

async function dispatchKeyPress(wc: WebContents, keyCode: string): Promise<void> {
  if (wc.isFocused()) {
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Return') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    if (keyCode === 'Space') wc.sendInputEvent({ type: 'char', keyCode: ' ' });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
    return;
  }

  const cdpKeyMap: Record<string, { key: string; code: string; vk: number; text?: string }> = {
    Return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
    Escape: { key: 'Escape', code: 'Escape', vk: 27 },
    Tab: { key: 'Tab', code: 'Tab', vk: 9 },
    Down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
    Up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
    Left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
    Right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
    Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
    Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  };
  const info = cdpKeyMap[keyCode] ?? { key: keyCode, code: keyCode, vk: 0 };
  await withDebugger(wc, async () => {
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: info.key,
      code: info.code,
      windowsVirtualKeyCode: info.vk,
      ...(info.text ? { text: info.text, unmodifiedText: info.text } : {}),
    });
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: info.key,
      code: info.code,
      windowsVirtualKeyCode: info.vk,
    });
  });
}

export async function clickRef(wc: WebContents, ref: number): Promise<string> {
  const pos = await locateRef(wc, ref);
  if (!pos.found) {
    return `Element [${ref}] not found; page may have re-rendered.`;
  }

  const resolveExpr = `window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]')`;
  await dispatchClickOnElement(wc, pos.frame, resolveExpr, pos.x, pos.y, 1);
  await waitForSettle(wc);
  return pos.occludedBy
    ? `Clicked [${ref}] (warning: covered by ${pos.occludedBy} — dismiss overlay or scroll if click had no effect)`
    : `Clicked [${ref}]`;
}

export async function dblClickRef(wc: WebContents, ref: number): Promise<string> {
  const pos = await locateRef(wc, ref);
  if (!pos.found) {
    return `Element [${ref}] not found; page may have re-rendered.`;
  }

  const resolveExpr = `window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]')`;
  await dispatchClickOnElement(wc, pos.frame, resolveExpr, pos.x, pos.y, 2);
  await waitForSettle(wc, 1500);
  return `Double-clicked [${ref}]`;
}

export async function dragRefToRef(wc: WebContents, fromRef: number, toRef: number): Promise<string> {
  const src = await locateRef(wc, fromRef);
  if (!src.found) return `Source element [${fromRef}] not found.`;
  const dst = await locateRef(wc, toRef);
  if (!dst.found) return `Target element [${toRef}] not found.`;

  const steps = 6;
  if (wc.isFocused()) {
    wc.sendInputEvent({ type: 'mouseMove', x: src.x, y: src.y });
    wc.sendInputEvent({ type: 'mouseDown', x: src.x, y: src.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      const x = Math.round(src.x + ((dst.x - src.x) * i) / steps);
      const y = Math.round(src.y + ((dst.y - src.y) * i) / steps);
      await sleep(30);
      wc.sendInputEvent({ type: 'mouseMove', x, y, modifiers: ['leftbuttondown'] });
    }
    await sleep(30);
    wc.sendInputEvent({ type: 'mouseUp', x: dst.x, y: dst.y, button: 'left', clickCount: 1 });
  } else {
    await withDebugger(wc, async () => {
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: src.x, y: src.y });
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: src.x,
        y: src.y,
        button: 'left',
        clickCount: 1,
      });
      for (let i = 1; i <= steps; i++) {
        const x = Math.round(src.x + ((dst.x - src.x) * i) / steps);
        const y = Math.round(src.y + ((dst.y - src.y) * i) / steps);
        await sleep(30);
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x,
          y,
          buttons: 1,
        });
      }
      await sleep(30);
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: dst.x,
        y: dst.y,
        button: 'left',
        clickCount: 1,
      });
    });
  }

  // HTML5 DragEvent fallback when both elements share the same frame
  if (src.frame && src.frame === dst.frame) {
    await src.frame
      .executeJavaScript(`(() => {
        const a = window.__glanceRefMap?.get(${fromRef}) || document.querySelector('[data-glance-ref="${fromRef}"]');
        const b = window.__glanceRefMap?.get(${toRef}) || document.querySelector('[data-glance-ref="${toRef}"]');
        if (!a || !b || !a.draggable) return;
        const dt = new DataTransfer();
        a.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        b.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
        b.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        b.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        a.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      })()`)
      .catch(() => {});
  }

  await waitForSettle(wc, 1500);
  return `Dragged [${fromRef}] to [${toRef}]`;
}

export async function uploadFileToRef(
  wc: WebContents,
  ref: number,
  resolvedFilePath: string
): Promise<string> {
  if (!Number.isInteger(ref) || ref <= 0) {
    return `Invalid element ref [${ref}].`;
  }
  const targetFrame = getFrameForRef(wc, ref) ?? wc.mainFrame;
  const isFileInput = (await targetFrame.executeJavaScript(`(() => {
    const el = window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]');
    return Boolean(el && el.tagName === 'INPUT' && el.type === 'file');
  })()`)) as boolean;
  if (!isFileInput) {
    return `Element [${ref}] is not an <input type="file"> element.`;
  }

  await withDebugger(wc, async () => {
    const evalRes = (await wc.debugger.sendCommand('Runtime.evaluate', {
      expression: `window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]')`,
      returnByValue: false,
    })) as { result?: { objectId?: string } };
    const objectId = evalRes.result?.objectId;
    if (!objectId) throw new Error(`Could not resolve DOM handle for [${ref}].`);

    await wc.debugger.sendCommand('DOM.setFileInputFiles', {
      objectId,
      files: [resolvedFilePath],
    });
  });

  await targetFrame
    .executeJavaScript(`(() => {
      const el = window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]');
      if (el) {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    })()`)
    .catch(() => {});
  await waitForSettle(wc, 1500);
  return `Uploaded file to [${ref}]`;
}

export async function evalReadOnlyExpression(wc: WebContents, expr: string): Promise<string> {
  const result = (await wc.executeJavaScript(`(() => {
    "use strict";
    const val = (${expr});
    if (val === undefined) return 'undefined';
    if (val === null) return 'null';
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val);
    try { return JSON.stringify(val, null, 2); } catch { return String(val); }
  })()`)) as string;
  const text = String(result ?? '');
  return text.length > 4000 ? `${text.slice(0, 4000)}… (truncated)` : text;
}

export async function exportPagePdf(wc: WebContents): Promise<string> {
  const buf = await wc.printToPDF({ printBackground: true, preferCSSPageSize: true });
  return buf.toString('base64');
}

/**
 * Captures a PNG screenshot (base64) of any tab — works on visible tabs AND
 * background / hidden / headless views via CDP `Page.captureScreenshot` fallback.
 */
export async function captureTabScreenshot(wc: WebContents): Promise<string> {
  try {
    const img = await wc.capturePage();
    const png = img.toPNG();
    if (png.length > 0) return png.toString('base64');
  } catch {
    // Hidden/headless display surface unavailable — fall back to CDP compositor capture
  }
  return withDebugger(wc, async () => {
    const res = (await wc.debugger.sendCommand('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
    })) as { data?: string };
    if (!res.data) throw new Error('Screenshot capture returned empty data');
    return res.data;
  });
}

export async function hoverRef(wc: WebContents, ref: number): Promise<string> {
  const pos = await locateRef(wc, ref);
  if (!pos.found) {
    return `Element [${ref}] not found; page may have re-rendered.`;
  }
  await dispatchMouseMove(wc, pos.x, pos.y);
  const frame = pos.frame ?? wc.mainFrame;
  await frame
    .executeJavaScript(`(() => {
      const el = window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]');
      if (el) {
        el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      }
    })()`)
    .catch(() => {});
  await sleep(220);
  return `Hovered [${ref}]`;
}

/**
 * Clicks an element directly by CSS selector or visible text across ALL frames
 * (main frame, open Shadow DOMs, and cross-origin iframes) without needing a `[ref]`.
 */
export async function clickByQuery(
  wc: WebContents,
  opts: { selector?: string; text?: string }
): Promise<string> {
  const selector = (opts.selector ?? '').trim();
  const text = (opts.text ?? '').trim();
  if (!selector && !text) {
    return 'Provide either a CSS selector or visible text to click.';
  }

  const frames = (wc.mainFrame?.framesInSubtree ?? []).filter((f) => f && !f.isDestroyed());
  const searchScript = `(() => {
    const sel = ${JSON.stringify(selector)};
    const needle = ${JSON.stringify(text.toLowerCase())};
    const isVis = (el) => {
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const search = (root, depth) => {
      if (!root || depth > 6) return null;
      if (sel) {
        try {
          const hit = root.querySelector(sel);
          if (hit && isVis(hit)) return hit;
        } catch {}
      } else if (needle) {
        const candidates = root.querySelectorAll('a, button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], label, summary');
        for (const el of Array.from(candidates)) {
          if (!isVis(el)) continue;
          const t = (el.getAttribute('aria-label') || el.innerText || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          if (t === needle || t.includes(needle)) return el;
        }
      }
      for (const host of Array.from(root.querySelectorAll('*'))) {
        if (host.shadowRoot) {
          const hit = search(host.shadowRoot, depth + 1);
          if (hit) return hit;
        }
      }
      return null;
    };
    const el = search(document, 0);
    if (!el) return { found: false, x: 0, y: 0, label: '' };
    window.__glanceQueryEl = el;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const label = (el.getAttribute('aria-label') || el.innerText || el.tagName).replace(/\\s+/g, ' ').trim().slice(0, 50);
    return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label };
  })()`;

  for (const frame of frames) {
    try {
      const found = (await frame.executeJavaScript(searchScript)) as {
        found: boolean;
        x: number;
        y: number;
        label: string;
      };
      if (found.found) {
        const off = frame === wc.mainFrame ? { x: 0, y: 0 } : await computeFrameViewportOffset(wc, frame);
        await dispatchClickOnElement(wc, frame, 'window.__glanceQueryEl', found.x + off.x, found.y + off.y, 1);
        await waitForSettle(wc);
        return `Clicked "${found.label}"`;
      }
    } catch {
      // try next frame
    }
  }

  return `No visible element matched ${selector ? `selector "${selector}"` : `text "${text}"`}`;
}

/**
 * Focuses `[ref]` inside its owning frame (Shadow DOM / cross-origin iframe safe),
 * clears ONLY that input, inserts text without stealing focus on background tabs,
 * and falls back to React/Vue native setter if needed.
 */
export async function typeIntoRef(
  wc: WebContents,
  ref: number,
  text: string,
  submit = false
): Promise<string> {
  const pos = await locateRef(wc, ref);
  if (!pos.found || !pos.frame) {
    return `Element [${ref}] not found; page may have re-rendered.`;
  }

  const frame = pos.frame;
  const focused = wc.isFocused();

  if (focused) {
    await dispatchMouseClick(wc, pos.x, pos.y, 1);
    await sleep(70);
  }

  const prepared = (await frame.executeJavaScript(`(() => {
    const el = window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]');
    if (!el) return { ok: false, mode: 'none' };
    el.focus();
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
      if (typeof el.select === 'function') el.select();
      return { ok: true, mode: 'input' };
    }
    if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      return { ok: true, mode: 'editable' };
    }
    return { ok: true, mode: 'other' };
  })()`)) as { ok: boolean; mode: string };

  if (!prepared.ok) {
    return `Element [${ref}] disappeared before typing.`;
  }

  if (focused) {
    await dispatchTextInsert(wc, text);
  } else {
    // Background / occluded / headless tab: set value directly in the owning frame
    // (works cleanly inside Shadow DOM & cross-origin iframes without stalling CDP or stealing focus)
    await frame
      .executeJavaScript(`(() => {
        const el = window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]');
        if (!el) return;
        const val = ${JSON.stringify(text)};
        const tag = el.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea') {
          const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, val);
          else el.value = val;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: val }));
          el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        } else if (el.isContentEditable) {
          if (!document.execCommand || !document.execCommand('insertText', false, val)) {
            el.textContent = val;
          }
          el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: val }));
        }
      })()`)
      .catch(() => {});
  }

  if (focused && prepared.mode === 'input') {
    await frame
      .executeJavaScript(`(() => {
        const el = window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]');
        if (!el) return;
        const expected = ${JSON.stringify(text)};
        if (el.value !== expected) {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, expected);
          else el.value = expected;
          el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        }
      })()`)
      .catch(() => {});
  }

  if (submit) {
    if (focused) {
      await dispatchKeyPress(wc, 'Return');
    } else {
      await frame
        .executeJavaScript(`(() => {
          const el = window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]');
          if (!el) return;
          const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, composed: true, cancelable: true };
          const notCancelled = el.dispatchEvent(new KeyboardEvent('keydown', opts));
          el.dispatchEvent(new KeyboardEvent('keypress', opts));
          el.dispatchEvent(new KeyboardEvent('keyup', opts));
          if (notCancelled && el.form) {
            if (typeof el.form.requestSubmit === 'function') el.form.requestSubmit();
            else el.form.submit();
          }
        })()`)
        .catch(() => {});
    }
    await waitForSettle(wc);
  } else {
    await sleep(120);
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
  const frame = getFrameForRef(wc, ref) ?? wc.mainFrame;
  const safeVal = JSON.stringify(value);
  const ok = (await frame.executeJavaScript(`(() => {
    const el = window.__glanceRefMap?.get(${ref}) || document.querySelector('[data-glance-ref="${ref}"]');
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
  ['arrowleft', 'Left'],
  ['left', 'Left'],
  ['arrowright', 'Right'],
  ['right', 'Right'],
  ['backspace', 'Backspace'],
  ['space', 'Space'],
]);

export async function pressKey(wc: WebContents, rawKey: string): Promise<string> {
  const keyCode = ALLOWED_KEYS.get(rawKey.trim().toLowerCase());
  if (!keyCode) {
    return `Unsupported key "${rawKey}". Allowed: Enter, Escape, Tab, ArrowDown, ArrowUp, ArrowLeft, ArrowRight, Backspace, Space.`;
  }
  await dispatchKeyPress(wc, keyCode);
  await waitForSettle(wc, 1500);
  return `Pressed ${rawKey}`;
}

export async function waitForPage(
  wc: WebContents,
  opts: { ms?: number; text?: string; selector?: string }
): Promise<string> {
  const maxMs = Math.max(100, Math.min(15_000, Number(opts.ms ?? 1500)));
  const target = (opts.text ?? '').trim();
  const selector = (opts.selector ?? '').trim();

  if (!target && !selector) {
    await sleep(maxMs);
    return `Waited ${maxMs} ms`;
  }

  const deadline = Date.now() + maxMs;
  const escapedText = JSON.stringify(target.toLowerCase());
  const escapedSel = JSON.stringify(selector);
  const checkScript = `(() => {
    const sel = ${escapedSel};
    const needle = ${escapedText};
    const matchIn = (root, d) => {
      if (!root || d > 5) return false;
      if (sel) {
        try { if (root.querySelector(sel)) return true; } catch {}
      }
      if (needle && (root.textContent || '').toLowerCase().includes(needle)) return true;
      for (const el of Array.from(root.querySelectorAll('*'))) {
        if (el.shadowRoot && matchIn(el.shadowRoot, d + 1)) return true;
      }
      return false;
    };
    if (sel) return matchIn(document, 0);
    if ((document.body?.innerText || '').toLowerCase().includes(needle)) return true;
    return matchIn(document, 0);
  })()`;

  while (Date.now() < deadline && !wc.isDestroyed()) {
    const frames = (wc.mainFrame?.framesInSubtree ?? []).filter((f) => f && !f.isDestroyed());
    for (const frame of frames) {
      const found = (await frame.executeJavaScript(checkScript).catch(() => false)) as boolean;
      if (found) return selector ? `Found selector "${selector}"` : `Found text "${target}"`;
    }
    await sleep(200);
  }
  return `Timed out waiting ${maxMs} ms for ${selector ? `selector "${selector}"` : `"${target}"`}`;
}

export function setViewportEmulation(
  wc: WebContents,
  opts: { width?: number; height?: number; mobile?: boolean; reset?: boolean }
): string {
  if (opts.reset) {
    wc.disableDeviceEmulation();
    return 'Reset viewport to native window size';
  }
  const width = Math.max(320, Math.min(2560, Math.round(Number(opts.width ?? 1280))));
  const height = Math.max(320, Math.min(2000, Math.round(Number(opts.height ?? 800))));
  const mobile = Boolean(opts.mobile ?? width <= 500);
  wc.enableDeviceEmulation({
    screenPosition: mobile ? 'mobile' : 'desktop',
    screenSize: { width, height },
    viewPosition: { x: 0, y: 0 },
    deviceScaleFactor: mobile ? 2 : 1,
    viewSize: { width, height },
    scale: 1,
  });
  return `Set viewport to ${width}x${height} (${mobile ? 'mobile' : 'desktop'})`;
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
