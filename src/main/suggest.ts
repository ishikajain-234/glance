import type { BookmarkEntry, HistoryEntry, TabInfo } from '../shared/types';
import type { SearchEngine } from '../shared/url';

export interface OmnibarSuggestion {
  kind: 'tab' | 'bookmark' | 'history' | 'search';
  title: string;
  subtitle: string;
  value: string; // URL for tab/bookmark/history, or query string for search
  tabId?: string;
}

export function isSearchResultUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (
      (host.includes('google.') && parsed.pathname === '/search') ||
      (host === 'search.brave.com' && parsed.pathname.startsWith('/search')) ||
      (host === 'duckduckgo.com' && parsed.searchParams.has('q'))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Pure helper: ranks matching open tabs, bookmarks, and visited websites (excluding noisy search-result URLs).
 */
export function buildLocalSuggestions(
  query: string,
  tabs: TabInfo[],
  bookmarks: BookmarkEntry[],
  history: HistoryEntry[]
): OmnibarSuggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const results: OmnibarSuggestion[] = [];
  const seenUrls = new Set<string>();

  for (const tab of tabs) {
    if (!tab.url) continue;
    if (tab.title.toLowerCase().includes(q) || tab.url.toLowerCase().includes(q)) {
      seenUrls.add(tab.url);
      results.push({
        kind: 'tab',
        title: tab.title,
        subtitle: `Switch to tab · ${tab.url}`,
        value: tab.url,
        tabId: tab.id,
      });
    }
    if (results.length >= 2) break;
  }

  for (const bm of bookmarks) {
    if (seenUrls.has(bm.url)) continue;
    if (bm.title.toLowerCase().includes(q) || bm.url.toLowerCase().includes(q)) {
      seenUrls.add(bm.url);
      results.push({
        kind: 'bookmark',
        title: bm.title,
        subtitle: `Bookmark · ${bm.url}`,
        value: bm.url,
      });
    }
    if (results.length >= 3) break;
  }

  for (const h of history) {
    if (seenUrls.has(h.url) || isSearchResultUrl(h.url)) continue;
    if (h.title.toLowerCase().includes(q) || h.url.toLowerCase().includes(q)) {
      seenUrls.add(h.url);
      results.push({
        kind: 'history',
        title: h.title,
        subtitle: h.url,
        value: h.url,
      });
    }
    if (results.length >= 4) break;
  }

  return results;
}

async function fetchCompletionUrl(url: string, timeoutMs = 900): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return [];
    const data = (await res.json()) as [string, string[]];
    return Array.isArray(data?.[1]) ? data[1].slice(0, 6) : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches lightweight search completions for non-private tabs with fallback when Brave 429-blocks.
 */
export async function fetchSearchCompletions(
  query: string,
  engine: SearchEngine
): Promise<string[]> {
  const q = query.trim();
  if (!q || /^https?:\/\//i.test(q) || (!/\s/.test(q) && /\./.test(q))) {
    return [];
  }

  const encoded = encodeURIComponent(q);
  if (engine === 'google') {
    return fetchCompletionUrl(
      `https://suggestqueries.google.com/complete/search?client=firefox&q=${encoded}`
    );
  }
  if (engine === 'duckduckgo') {
    return fetchCompletionUrl(`https://duckduckgo.com/ac/?q=${encoded}&type=list`);
  }

  // Brave Search's /api/suggest frequently returns HTTP 429 HTML challenges; fall back smoothly.
  const brave = await fetchCompletionUrl(`https://search.brave.com/api/suggest?q=${encoded}`, 450);
  if (brave.length > 0) return brave;
  const ddg = await fetchCompletionUrl(`https://duckduckgo.com/ac/?q=${encoded}&type=list`, 700);
  if (ddg.length > 0) return ddg;
  return fetchCompletionUrl(
    `https://suggestqueries.google.com/complete/search?client=firefox&q=${encoded}`,
    700
  );
}
