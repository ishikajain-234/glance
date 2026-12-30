import type { BookmarkEntry, HistoryEntry, TabInfo } from '../shared/types';
import type { SearchEngine } from '../shared/url';

export interface OmnibarSuggestion {
  kind: 'tab' | 'bookmark' | 'history' | 'search' | 'ai' | 'engine-once' | 'command';
  title: string;
  subtitle: string;
  value: string; // URL for tab/bookmark/history, query string for search/ai, or command id
  tabId?: string;
  engine?: 'glance' | 'ai' | SearchEngine;
}

export interface GlanceCommandItem {
  id: string;
  title: string;
  shortcut: string;
  keywords: string;
}

export const GLANCE_COMMANDS: readonly GlanceCommandItem[] = [
  { id: 'cmd:ask-ai', title: 'Ask Glance AI', shortcut: '⌘J', keywords: 'chat assistant summarize' },
  { id: 'cmd:agent', title: 'Run AI Agent', shortcut: 'Agent', keywords: 'automate task cli mcp' },
  { id: 'cmd:reader', title: 'Toggle Reader Mode', shortcut: '⌘⇧R', keywords: 'clean article reading' },
  { id: 'cmd:split', title: 'Toggle Split Screen', shortcut: 'Split', keywords: 'side by side two tabs' },
  { id: 'cmd:private', title: 'New Private Tab', shortcut: '⌘⇧N', keywords: 'incognito ram' },
  { id: 'cmd:container-work', title: 'New Work Container Tab', shortcut: 'Work', keywords: 'isolated cookies container' },
  { id: 'cmd:container-shopping', title: 'New Shopping Container Tab', shortcut: 'Shop', keywords: 'isolated cookies container' },
  { id: 'cmd:container-research', title: 'New Research Container Tab', shortcut: 'Research', keywords: 'isolated cookies container' },
  { id: 'cmd:seo', title: 'Run On-Page SEO Audit', shortcut: 'SEO', keywords: 'meta score headings schema' },
  { id: 'cmd:voice', title: 'Open Voice Agent', shortcut: 'Voice', keywords: 'mic speak tts dictation' },
  { id: 'cmd:captions', title: 'Toggle Live Video Captions', shortcut: 'CC', keywords: 'subtitles transcript' },
  { id: 'cmd:save-offline', title: 'Save Page Offline (MHTML)', shortcut: '⌘S', keywords: 'download archive' },
  { id: 'cmd:library', title: 'Library — Bookmarks & History', shortcut: '⌘Y', keywords: 'downloads notes' },
  { id: 'cmd:game', title: 'Play Glance Dash (Offline Game)', shortcut: '⌘⇧G', keywords: 'runner dino play' },
  { id: 'cmd:settings', title: 'Settings & Privacy', shortcut: 'Prefs', keywords: 'shield tor proxy ollama key' },
];

/** Pure helper: filters Command Palette actions for `> query` input. */
export function buildCommandSuggestions(rawAfterCaret: string): OmnibarSuggestion[] {
  const q = rawAfterCaret.trim().toLowerCase();
  const hits = q
    ? GLANCE_COMMANDS.filter(
        (c) =>
          c.title.toLowerCase().includes(q) ||
          c.keywords.includes(q) ||
          c.shortcut.toLowerCase().includes(q)
      )
    : [...GLANCE_COMMANDS];
  return hits.slice(0, 8).map((c) => ({
    kind: 'command',
    title: c.title,
    subtitle: c.shortcut,
    value: c.id,
  }));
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
 * Fetches lightweight search completions for non-private tabs (engine-neutral, no sticky default).
 */
export async function fetchSearchCompletions(
  query: string,
  _engine?: SearchEngine
): Promise<string[]> {
  const q = query.trim();
  if (!q || /^https?:\/\//i.test(q) || (!/\s/.test(q) && /\./.test(q))) {
    return [];
  }

  const encoded = encodeURIComponent(q);
  const ddg = await fetchCompletionUrl(`https://duckduckgo.com/ac/?q=${encoded}&type=list`, 700);
  if (ddg.length > 0) return ddg;
  return fetchCompletionUrl(
    `https://suggestqueries.google.com/complete/search?client=firefox&q=${encoded}`,
    700
  );
}
