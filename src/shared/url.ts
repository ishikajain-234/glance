/**
 * Pure URL helpers shared between the main process, renderer, and unit tests.
 * Keeping these pure (no Electron imports) lets us test them directly with node:test.
 */

export type SearchEngine = 'brave' | 'duckduckgo' | 'google';

const SEARCH_BASES: Record<SearchEngine, string> = {
  brave: 'https://search.brave.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  google: 'https://www.google.com/search?q=',
};

const SEARCH_ORIGINS: Record<SearchEngine, string> = {
  brave: 'https://search.brave.com',
  duckduckgo: 'https://duckduckgo.com',
  google: 'https://www.google.com',
};

export function searchOrigin(engine: SearchEngine): string {
  return SEARCH_ORIGINS[engine];
}

/**
 * Builds a one-shot external search URL for Google, Brave, or DuckDuckGo.
 * Used only when the user explicitly clicks a per-search button.
 */
export function externalSearchUrl(query: string, engine: SearchEngine): string {
  const trimmed = query.trim();
  if (!trimmed) return `${SEARCH_ORIGINS[engine]}/`;
  return `${SEARCH_BASES[engine]}${encodeURIComponent(trimmed)}`;
}

export type OmnibarIntent =
  | { kind: 'url'; url: string }
  | { kind: 'question'; query: string }
  | { kind: 'search'; query: string };

const QUESTION_LEAD_RE =
  /^(what|why|how|who|when|where|which|explain|define|compare|difference\s+between|summarize|write|help\s+me|can\s+you|could\s+you|should\s+i|is\s+it|is\s+there|are\s+there|does|do|did|will|would|tell\s+me|give\s+me|list|convert|calculate)\b/i;

/**
 * Detects whether a plain-text omnibar query looks like a natural-language question
 * or AI task (routed to local AI) rather than a short keyword search or website URL.
 */
export function isQuestionQuery(rawQuery: string): boolean {
  const q = rawQuery.trim();
  if (!q) return false;
  if (/^(?:@ai|\/ai|\?)\s+\S/i.test(q)) return true;
  const words = q.split(/\s+/).filter(Boolean);
  if (q.endsWith('?') && words.length >= 2) return true;
  if (words.length >= 3 && QUESTION_LEAD_RE.test(q)) return true;
  return false;
}

/**
 * Classifies omnibar input into:
 * - `url`: safe explicit http(s), localhost, or bare domain
 * - `question`: natural-language question or explicit `@ai`/`/ai`/`?` prompt
 * - `search`: keyword query for Glance's own results page
 */
export function classifyOmnibarInput(rawInput: string): OmnibarIntent {
  const trimmed = rawInput.trim();
  if (!trimmed) return { kind: 'search', query: '' };

  const explicitAi = trimmed.match(/^(?:@ai|\/ai|\?)\s+(.+)$/i);
  if (explicitAi) {
    return { kind: 'question', query: explicitAi[1].trim() };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return isSafeWebUrl(trimmed) ? { kind: 'url', url: trimmed } : { kind: 'search', query: trimmed };
  }

  if (!/\s/.test(trimmed) && /^localhost(:\d+)?(\/.*)?$/i.test(trimmed)) {
    const candidate = `http://${trimmed}`;
    if (isSafeWebUrl(candidate)) return { kind: 'url', url: candidate };
  }

  // Non-http schemes (javascript:, file:, data:) never execute — treat as plain search text.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return { kind: 'search', query: trimmed };
  }

  if (!/\s/.test(trimmed) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(trimmed)) {
    const candidate = `https://${trimmed}`;
    if (isSafeWebUrl(candidate)) return { kind: 'url', url: candidate };
  }

  if (isQuestionQuery(trimmed)) {
    return { kind: 'question', query: trimmed };
  }

  return { kind: 'search', query: trimmed };
}

/**
 * Checks whether a URL uses an allowed web protocol (`http:` or `https:`).
 * Blocks dangerous schemes like `javascript:`, `file:`, `data:`, or `vbscript:`.
 */
export function isSafeWebUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Converts address-bar input into a safe URL:
 * - Explicit `http://` or `https://` URLs pass through if valid.
 * - `localhost` (with optional port/path) gets `http://`.
 * - Bare domains like `wikipedia.org` get `https://`.
 * - Everything else becomes a search query on the chosen engine.
 */
export function toUrl(input: string, engine: SearchEngine = 'google'): string {
  const searchBase = SEARCH_BASES[engine];
  const trimmed = input.trim();
  if (!trimmed) return `${SEARCH_ORIGINS[engine]}/`;

  if (/^https?:\/\//i.test(trimmed)) {
    return isSafeWebUrl(trimmed) ? trimmed : `${searchBase}${encodeURIComponent(trimmed)}`;
  }

  // Allow localhost(:port)(/path) before checking scheme:, because "localhost:3000" matches "scheme:"
  if (!/\s/.test(trimmed) && /^localhost(:\d+)?(\/.*)?$/i.test(trimmed)) {
    const candidate = `http://${trimmed}`;
    if (isSafeWebUrl(candidate)) return candidate;
  }

  // Reject any non-http scheme like file:// or javascript: by searching instead of executing
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return `${searchBase}${encodeURIComponent(trimmed)}`;
  }

  // Match domain.tld(:port)(/path) without spaces
  if (!/\s/.test(trimmed) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(trimmed)) {
    const candidate = `https://${trimmed}`;
    if (isSafeWebUrl(candidate)) return candidate;
  }

  return `${searchBase}${encodeURIComponent(trimmed)}`;
}

/**
 * Classifies a tab URL for Omnibar connection security indicators.
 */
export function inspectUrlSecurity(rawUrl: string): 'https' | 'http' | 'internal' {
  if (!rawUrl || rawUrl.startsWith('file:')) return 'internal';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') return 'https';
    if (parsed.protocol === 'http:') return 'http';
    return 'internal';
  } catch {
    return 'internal';
  }
}

const RISKY_DOWNLOAD_EXT = /\.(dmg|pkg|app|sh|command|exe|bat|cmd|msi|scr|vbs|jar)$/i;

export function isRiskyDownloadFilename(filename: string): boolean {
  return RISKY_DOWNLOAD_EXT.test(filename.trim());
}
