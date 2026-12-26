import type { BookmarkEntry, HistoryEntry, TabInfo } from '../shared/types';
import type { SearchEngine } from '../shared/url';

export interface OmnibarSuggestion {
  kind: 'tab' | 'bookmark' | 'history' | 'search';
  title: string;
  subtitle: string;
  value: string; // URL for tab/bookmark/history, or query string for search
  tabId?: string;
}

/**
 * Pure helper: ranks local matching open tabs, bookmarks, and history entries for the omnibar.
 */
export function buildLocalSuggestions(
  query: string,
  tabs: TabInfo[],
  bookmarks: BookmarkEntry[],
  history: HistoryEntry[]
): OmnibarSuggestion[] {
  const q = query.trim().toLowerCase();
  const results: OmnibarSuggestion[] = [];
  const seenUrls = new Set<string>();

  if (!q) {
    // When omnibar is focused before typing, surface bookmarks and recent history immediately
    for (const bm of bookmarks) {
      if (seenUrls.has(bm.url)) continue;
      seenUrls.add(bm.url);
      results.push({
        kind: 'bookmark',
        title: bm.title,
        subtitle: `Bookmark · ${bm.url}`,
        value: bm.url,
      });
      if (results.length >= 3) break;
    }
    for (const h of history) {
      if (seenUrls.has(h.url)) continue;
      seenUrls.add(h.url);
      results.push({
        kind: 'history',
        title: h.title,
        subtitle: h.url,
        value: h.url,
      });
      if (results.length >= 6) break;
    }
    return results;
  }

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
    if (results.length >= 3) break;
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
    if (results.length >= 5) break;
  }

  for (const h of history) {
    if (seenUrls.has(h.url)) continue;
    if (h.title.toLowerCase().includes(q) || h.url.toLowerCase().includes(q)) {
      seenUrls.add(h.url);
      results.push({
        kind: 'history',
        title: h.title,
        subtitle: h.url,
        value: h.url,
      });
    }
    if (results.length >= 6) break;
  }

  return results;
}

/**
 * Fetches lightweight search completions for non-private tabs with a strict timeout.
 */
export async function fetchSearchCompletions(
  query: string,
  engine: SearchEngine
): Promise<string[]> {
  const q = query.trim();
  if (!q || /^https?:\/\//i.test(q) || (!/\s/.test(q) && /\./.test(q))) {
    return [];
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    if (engine === 'duckduckgo') {
      const res = await fetch(
        `https://duckduckgo.com/ac/?q=${encodeURIComponent(q)}&type=list`,
        { signal: controller.signal }
      );
      if (!res.ok) return [];
      const data = (await res.json()) as [string, string[]];
      return Array.isArray(data?.[1]) ? data[1].slice(0, 5) : [];
    }

    const endpoint =
      engine === 'google'
        ? `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(q)}`
        : `https://search.brave.com/api/suggest?q=${encodeURIComponent(q)}`;
    const res = await fetch(endpoint, { signal: controller.signal });
    if (!res.ok) return [];
    const data = (await res.json()) as [string, string[]];
    return Array.isArray(data?.[1]) ? data[1].slice(0, 5) : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
