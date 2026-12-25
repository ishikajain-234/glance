/**
 * Pure URL helpers shared between the main process, renderer, and unit tests.
 * Keeping these pure (no Electron imports) lets us test them directly with node:test.
 */

export type SearchEngine = 'duckduckgo' | 'google';

const SEARCH_BASES: Record<SearchEngine, string> = {
  duckduckgo: 'https://duckduckgo.com/?q=',
  google: 'https://www.google.com/search?q=',
};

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
export function toUrl(input: string, engine: SearchEngine = 'duckduckgo'): string {
  const searchBase = SEARCH_BASES[engine];
  const trimmed = input.trim();
  if (!trimmed) return engine === 'google' ? 'https://www.google.com/' : 'https://duckduckgo.com/';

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
