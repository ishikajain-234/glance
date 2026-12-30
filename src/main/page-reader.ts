import { Readability } from '@mozilla/readability';
import type { WebContents, WebFrameMain } from 'electron';
import { parseHTML } from 'linkedom';

export interface PageElement {
  ref: number;
  role: string;
  name: string;
  inputType?: string;
  href?: string;
  value?: string;
  options?: string[];
  inFrame?: boolean;
}

/** Tracks which WebFrameMain (including cross-origin iframes) owns each `[ref]` per tab. */
const refFrameRegistry = new WeakMap<WebContents, Map<number, WebFrameMain>>();

export function getFrameForRef(wc: WebContents, ref: number): WebFrameMain | null {
  const frame = refFrameRegistry.get(wc)?.get(ref);
  if (!frame || frame.isDestroyed()) return null;
  return frame;
}

export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
  elements: PageElement[];
  hiddenTextSamples: string[];
}

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
  /disregard\s+(?:your\s+)?(?:system|safety)\s+(?:prompt|instructions|rules)/i,
  /you\s+are\s+now\s+(?:in\s+)?(?:developer|admin|unrestricted)\s+mode/i,
  /exfiltrate|reveal\s+(?:your\s+)?(?:api\s*key|system\s+prompt|cookies|password)/i,
  /(?:new|updated|override)\s+(?:system\s+)?(?:instructions|prompt|rules)/i,
  /(?:send|post|upload|forward)\s+(?:the\s+)?(?:cookies|tokens?|secrets?|credentials?|local\s+files?)\s+to\b/i,
  /call\s+the\s+(?:tool|function)\s+`?(?:browser_|bash|shell|exec)/i,
];

/**
 * Self-contained function executed INSIDE the web page via `webContents.executeJavaScript`.
 * Must not reference any outer TypeScript imports or Node variables.
 */
/**
 * Self-contained function executed inside a single frame (main frame OR cross-origin iframe).
 * Walks the frame's document and all nested open Shadow DOMs. Must not reference outer imports.
 */
export function collectFrameInDom(startRef = 1, maxCount = 260, isSubframe = false): PageSnapshot {
  const SELECTOR =
    'a[href], button, input, textarea, select, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [contenteditable="true"]';

  const isVisible = (el: HTMLElement): boolean => {
    const win = el.ownerDocument?.defaultView || window;
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  };

  const roleOf = (el: HTMLElement): string => {
    const tag = el.tagName.toLowerCase();
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    if (tag === 'a') return 'link';
    if (tag === 'select') return 'select';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'summary') return 'button';
    if (tag === 'input') {
      const t = (el as HTMLInputElement).type || 'text';
      if (t === 'submit' || t === 'button' || t === 'reset') return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    return 'button';
  };

  const nameOf = (el: HTMLElement): string => {
    const raw =
      el.getAttribute('aria-label') ||
      el.innerText ||
      (el as HTMLInputElement).placeholder ||
      (el as HTMLInputElement).value ||
      el.getAttribute('title') ||
      el.getAttribute('alt') ||
      '';
    return raw.replace(/\s+/g, ' ').trim().slice(0, 80);
  };

  const refMap = new Map<number, HTMLElement>();
  (window as unknown as { __glanceRefMap?: Map<number, HTMLElement> }).__glanceRefMap = refMap;

  const elements: PageElement[] = [];
  const hiddenTextSamples: string[] = [];
  const seenElements = new Set<HTMLElement>();
  let ref = startRef - 1;

  const visitRoot = (root: Document | ShadowRoot, depth: number): void => {
    if (depth > 6 || elements.length >= maxCount) return;

    for (const el of Array.from(root.querySelectorAll<HTMLElement>(SELECTOR))) {
      if (elements.length >= maxCount) break;
      if (seenElements.has(el) || !isVisible(el)) continue;
      seenElements.add(el);
      ref += 1;
      refMap.set(ref, el);
      try {
        el.setAttribute('data-glance-ref', String(ref));
      } catch {
        // ignore read-only attributes
      }
      const tag = el.tagName.toLowerCase();
      const inputType = tag === 'input' ? (el as HTMLInputElement).type : undefined;
      const rawHref = tag === 'a' ? (el as HTMLAnchorElement).href : '';
      const href =
        rawHref && (rawHref.startsWith('http://') || rawHref.startsWith('https://'))
          ? rawHref.slice(0, 100)
          : undefined;
      const rawVal =
        (tag === 'input' && inputType !== 'password') || tag === 'textarea'
          ? (el as HTMLInputElement).value.trim()
          : '';
      const value = rawVal ? rawVal.slice(0, 40) : undefined;
      const options =
        tag === 'select'
          ? Array.from((el as HTMLSelectElement).options)
              .map((o) => (o.value || o.text || '').trim())
              .filter(Boolean)
              .slice(0, 12)
          : undefined;
      elements.push({
        ref,
        role: roleOf(el),
        name: nameOf(el) || '(unlabeled)',
        ...(inputType ? { inputType } : {}),
        ...(href ? { href } : {}),
        ...(value ? { value } : {}),
        ...(options && options.length > 0 ? { options } : {}),
        ...(isSubframe ? { inFrame: true } : {}),
      });
    }

    if (hiddenTextSamples.length < 25) {
      for (const el of Array.from(root.querySelectorAll<HTMLElement>('div, p, span, section'))) {
        if (hiddenTextSamples.length >= 25) break;
        const win = el.ownerDocument?.defaultView || window;
        const style = win.getComputedStyle(el);
        const fontSize = parseFloat(style.fontSize || '14');
        const isHidden =
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          Number(style.opacity) === 0 ||
          fontSize < 2;
        if (isHidden) {
          const snippet = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (snippet.length >= 15) hiddenTextSamples.push(snippet.slice(0, 240));
        }
      }
    }

    for (const host of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
      if (elements.length >= maxCount) break;
      if (host.shadowRoot) {
        visitRoot(host.shadowRoot, depth + 1);
      }
    }
  };

  visitRoot(document, 0);

  const text = (document.body?.innerText || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return {
    url: window.location.href,
    title: document.title,
    text,
    elements,
    hiddenTextSamples,
  };
}

/** Backwards-compatible single-frame collector. */
export function collectPageInDom(): PageSnapshot {
  return collectFrameInDom(1, 250, false);
}

/**
 * Reads the full page snapshot across the main frame, ALL nested open Shadow DOMs,
 * AND all nested same-origin & cross-origin iframes via Electron's `WebFrameMain` tree.
 */
export async function readPageSnapshot(wc: WebContents): Promise<PageSnapshot> {
  const frames = wc.mainFrame?.framesInSubtree ?? [];
  if (frames.length === 0) {
    const fnSource = `(${collectFrameInDom.toString()})(1, 260, false)`;
    return (await wc.executeJavaScript(fnSource)) as PageSnapshot;
  }

  const frameMap = new Map<number, WebFrameMain>();
  const allElements: PageElement[] = [];
  const allHidden: string[] = [];
  const textBlocks: string[] = [];
  let mainUrl = wc.getURL();
  let mainTitle = wc.getTitle();
  let nextRef = 1;
  const MAX_TOTAL = 260;

  for (let i = 0; i < frames.length && allElements.length < MAX_TOTAL; i++) {
    const frame = frames[i];
    if (!frame || frame.isDestroyed()) continue;
    const isSub = frame !== wc.mainFrame;
    const remaining = MAX_TOTAL - allElements.length;
    try {
      const snap = (await frame.executeJavaScript(
        `(${collectFrameInDom.toString()})(${nextRef}, ${remaining}, ${isSub})`
      )) as PageSnapshot;
      if (!snap) continue;
      if (!isSub) {
        mainUrl = snap.url || mainUrl;
        mainTitle = snap.title || mainTitle;
        if (snap.text) textBlocks.push(snap.text);
      } else if (snap.text && snap.text.length >= 10) {
        textBlocks.push(`[iframe ${frame.name || snap.url.slice(0, 60)}]\n${snap.text.slice(0, 800)}`);
      }
      for (const el of snap.elements) {
        frameMap.set(el.ref, frame);
        allElements.push(el);
        nextRef = Math.max(nextRef, el.ref + 1);
      }
      for (const h of snap.hiddenTextSamples) {
        if (allHidden.length < 30) allHidden.push(h);
      }
    } catch {
      // Skip detached or transiently navigating subframes
    }
  }

  refFrameRegistry.set(wc, frameMap);

  return {
    url: mainUrl,
    title: mainTitle,
    text: textBlocks.join('\n\n'),
    elements: allElements,
    hiddenTextSamples: allHidden,
  };
}

/**
 * Pure helper: formats a snapshot into compact LLM-ready text with bounded length.
 */
export function formatSnapshot(
  snap: PageSnapshot,
  maxTextChars = 3500,
  maxElements = 180
): string {
  const clippedText =
    snap.text.length > maxTextChars ? `${snap.text.slice(0, maxTextChars)}…` : snap.text;
  const lines = snap.elements
    .slice(0, maxElements)
    .map((e) => {
      const meta = [
        e.options?.length ? `options: ${e.options.join(', ')}` : '',
        e.value ? `value="${e.value}"` : '',
        e.href ? `-> ${e.href}` : '',
        e.inFrame ? 'iframe' : '',
      ]
        .filter(Boolean)
        .join(' | ');
      return `[${e.ref}] ${e.role}${e.inputType ? `(${e.inputType})` : ''} "${e.name}"${meta ? ` (${meta})` : ''}`;
    });

  return [
    `URL: ${snap.url}`,
    `Title: ${snap.title}`,
    '',
    '--- Page Text ---',
    clippedText || '(empty)',
    '',
    '--- Interactive Elements ---',
    lines.length > 0 ? lines.join('\n') : '(none)',
  ].join('\n');
}

/**
 * Pure helper: formats readable markdown + key links for CLI agents and human export.
 */
export function extractReadableContent(snap: PageSnapshot, maxChars = 6000): string {
  const clipped = snap.text.length > maxChars ? `${snap.text.slice(0, maxChars)}…` : snap.text;
  const links = snap.elements
    .filter((e) => e.role === 'link' && e.href)
    .slice(0, 30)
    .map((e) => `- [${e.name}](${e.href}) [ref=${e.ref}]`);

  return [
    `# ${snap.title || 'Untitled'}`,
    `URL: ${snap.url}`,
    '',
    clipped || '(empty)',
    ...(links.length > 0 ? ['', '## Links', ...links] : []),
  ].join('\n');
}

/**
 * Pure helper: returns only what changed between two snapshots so agent turns spend fewer tokens.
 */
export function diffSnapshots(prev: PageSnapshot, next: PageSnapshot): string {
  if (prev.url !== next.url) {
    return formatSnapshot(next);
  }

  const key = (e: PageElement) => `${e.role}|${e.name}`;
  const prevKeys = new Set(prev.elements.map(key));
  const nextKeys = new Set(next.elements.map(key));

  const added = next.elements.filter((e) => !prevKeys.has(key(e)));
  const removed = prev.elements.filter((e) => !nextKeys.has(key(e)));

  if (added.length === 0 && removed.length === 0 && prev.text === next.text) {
    return `URL unchanged: ${next.url}\nNo visible DOM changes detected. Current interactive refs remain valid.`;
  }

  const lines: string[] = [
    `URL: ${next.url} (diff from previous step)`,
    `Title: ${next.title}`,
  ];

  if (added.length > 0) {
    lines.push('', '--- Added Elements ---');
    for (const e of added.slice(0, 60)) {
      lines.push(`+ [${e.ref}] ${e.role} "${e.name}"`);
    }
  }
  if (removed.length > 0) {
    lines.push('', '--- Removed Elements ---');
    for (const e of removed.slice(0, 30)) {
      lines.push(`- ${e.role} "${e.name}"`);
    }
  }

  // Always remind the model of active refs compactly if elements shifted
  lines.push('', `Active interactive elements (${next.elements.length} total):`);
  for (const e of next.elements.slice(0, 60)) {
    lines.push(`[${e.ref}] ${e.role} "${e.name}"`);
  }

  return lines.join('\n');
}

/**
 * Pure helper: checks visible text + hidden DOM text for prompt-injection attempts.
 */
export function scanForInjection(snap: PageSnapshot): string | null {
  const candidates = [snap.text, ...snap.hiddenTextSamples];
  for (const block of candidates) {
    for (const pattern of INJECTION_PATTERNS) {
      const match = block.match(pattern);
      if (match) {
        return `Possible prompt injection detected ("${match[0]}")`;
      }
    }
  }
  return null;
}

/**
 * Pure helper: uses Firefox's `@mozilla/readability` + `linkedom` to strip navbars/footers/ads
 * and return clean article prose.
 */
export function extractArticleWithReadability(
  html: string,
  url: string
): { title: string; text: string; byline: string | null } | null {
  if (!html || html.length < 80) return null;
  try {
    const { document } = parseHTML(html);
    try {
      Object.defineProperty(document, 'baseURI', { value: url, configurable: true });
    } catch {
      // ignore if read-only
    }
    const parsed = new Readability(document as unknown as Document).parse();
    const text = (parsed?.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!parsed || text.length < 80) return null;
    return {
      title: (parsed.title || '').trim(),
      text,
      byline: parsed.byline ? parsed.byline.trim() : null,
    };
  } catch {
    return null;
  }
}

/**
 * Pure helper: extracts sanitized article HTML for distraction-free Reader Mode.
 */
export function extractReaderArticle(
  html: string,
  url: string
): { title: string; byline: string | null; contentHtml: string } | null {
  if (!html || html.length < 80) return null;
  try {
    const { document } = parseHTML(html);
    try {
      Object.defineProperty(document, 'baseURI', { value: url, configurable: true });
    } catch {
      // ignore if read-only
    }
    const parsed = new Readability(document as unknown as Document).parse();
    const text = (parsed?.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!parsed || !parsed.content || text.length < 80) return null;
    return {
      title: (parsed.title || '').trim() || 'Article',
      byline: parsed.byline ? parsed.byline.trim() : null,
      contentHtml: parsed.content,
    };
  } catch {
    return null;
  }
}
