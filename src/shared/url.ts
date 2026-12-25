/**
 * Pure URL helpers shared between the main process, renderer, and unit tests.
 * Keeping these pure (no Electron imports) lets us test them directly with node:test.
 */

const SEARCH_ENGINE = 'https://duckduckgo.com/?q=';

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
 * - Bare domains like `wikipedia.org` or `localhost:3000` get `https://` (or `http://` for localhost).
 * - Everything else becomes a DuckDuckGo privacy search query.
 */
export function toUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return 'https://duckduckgo.com/';

  if (/^https?:\/\//i.test(trimmed)) {
    return isSafeWebUrl(trimmed) ? trimmed : `${SEARCH_ENGINE}${encodeURIComponent(trimmed)}`;
  }

  // Allow localhost(:port)(/path) before checking scheme:, because "localhost:3000" matches "scheme:"
  if (!/\s/.test(trimmed) && /^localhost(:\d+)?(\/.*)?$/i.test(trimmed)) {
    const candidate = `http://${trimmed}`;
    if (isSafeWebUrl(candidate)) return candidate;
  }

  // Reject any non-http scheme like file:// or javascript: by searching instead of executing
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return `${SEARCH_ENGINE}${encodeURIComponent(trimmed)}`;
  }

  // Match domain.tld(:port)(/path) without spaces
  if (!/\s/.test(trimmed) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(trimmed)) {
    const candidate = `https://${trimmed}`;
    if (isSafeWebUrl(candidate)) return candidate;
  }

  return `${SEARCH_ENGINE}${encodeURIComponent(trimmed)}`;
}
