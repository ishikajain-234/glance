import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { ResearchNote } from '../shared/types';
import { isSafeWebUrl } from '../shared/url';

export interface BookmarkItem {
  url: string;
  title: string;
  addedAt: number;
}

export interface HistoryItem {
  url: string;
  title: string;
  visitedAt: number;
}

export interface LibraryData {
  bookmarks: BookmarkItem[];
  history: HistoryItem[];
  notes: ResearchNote[];
}

const MAX_HISTORY = 200;

export interface TopSiteItem {
  title: string;
  host: string;
  url: string;
  visitedAt: number;
}

/**
 * Pure helper: ranks sites (grouped by host) for the New Tab departures board.
 * Score = number of distinct pages visited on the host + a recency bonus that decays over ~a week.
 * Only safe http(s) URLs are returned; the most recent page on each host is used as the link.
 */
export function topSites(history: HistoryItem[], n = 6, now = Date.now()): TopSiteItem[] {
  const byHost = new Map<string, { count: number; latest: HistoryItem }>();
  for (const item of history) {
    if (!isSafeWebUrl(item.url)) continue;
    let host: string;
    try {
      host = new URL(item.url).hostname.replace(/^www\./, '');
    } catch {
      continue;
    }
    if (!host) continue;
    const entry = byHost.get(host);
    if (!entry) byHost.set(host, { count: 1, latest: item });
    else {
      entry.count += 1;
      if (item.visitedAt > entry.latest.visitedAt) entry.latest = item;
    }
  }
  const WEEK = 7 * 24 * 60 * 60 * 1000;
  return [...byHost.entries()]
    .map(([host, { count, latest }]) => ({
      host,
      latest,
      score: count + 3 * Math.exp(-Math.max(0, now - latest.visitedAt) / WEEK),
    }))
    .sort((a, b) => b.score - a.score || b.latest.visitedAt - a.latest.visitedAt)
    .slice(0, Math.max(0, n))
    .map(({ host, latest }) => ({
      title: latest.title || host,
      host,
      url: latest.url,
      visitedAt: latest.visitedAt,
    }));
}

/**
 * Pure helper: toggles a URL in the bookmarks list.
 */
export function toggleBookmarkItem(
  bookmarks: BookmarkItem[],
  url: string,
  title: string,
  now = Date.now()
): BookmarkItem[] {
  if (!isSafeWebUrl(url)) return bookmarks;
  const exists = bookmarks.some((b) => b.url === url);
  if (exists) return bookmarks.filter((b) => b.url !== url);
  return [{ url, title: title || url, addedAt: now }, ...bookmarks];
}

/**
 * Strips noisy search/tracking params (`conversation`, `ved`, `ei`) so repeated searches
 * deduplicate cleanly in History.
 */
export function cleanHistoryUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    let changed = false;
    for (const key of ['conversation', 'source', 'ved', 'ei', 'oq', 'gs_lcrp', 'sclient', 'sca_esv']) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.delete(key);
        changed = true;
      }
    }
    return changed ? parsed.toString() : rawUrl;
  } catch {
    return rawUrl;
  }
}

/**
 * Pure helper: records a visited web URL in history (deduplicating same URL).
 */
export function recordHistoryItem(
  history: HistoryItem[],
  url: string,
  title: string,
  now = Date.now()
): HistoryItem[] {
  if (!isSafeWebUrl(url)) return history;
  const cleanUrl = cleanHistoryUrl(url);
  const filtered = history.filter((h) => cleanHistoryUrl(h.url) !== cleanUrl);
  return [{ url: cleanUrl, title: title || cleanUrl, visitedAt: now }, ...filtered].slice(0, MAX_HISTORY);
}

/**
 * Pure helper: filters bookmarks or history by search query.
 */
export function filterLibraryItems<T extends { url: string; title: string }>(
  items: T[],
  query: string
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter(
    (item) => item.title.toLowerCase().includes(q) || item.url.toLowerCase().includes(q)
  );
}

export class LibraryStore {
  private readonly filePath: string;
  private data: LibraryData;

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'glance-library.json');
    this.data = this.load();
  }

  getData(): LibraryData {
    return {
      bookmarks: [...this.data.bookmarks],
      history: [...this.data.history],
      notes: [...this.data.notes],
    };
  }

  isBookmarked(url: string): boolean {
    return this.data.bookmarks.some((b) => b.url === url);
  }

  toggleBookmark(url: string, title: string): void {
    this.data.bookmarks = toggleBookmarkItem(this.data.bookmarks, url, title);
    this.save();
  }

  removeBookmark(url: string): void {
    this.data.bookmarks = this.data.bookmarks.filter((b) => b.url !== url);
    this.save();
  }

  recordVisit(url: string, title: string): void {
    this.data.history = recordHistoryItem(this.data.history, url, title);
    this.save();
  }

  removeHistoryItem(url: string): void {
    this.data.history = this.data.history.filter((h) => h.url !== url);
    this.save();
  }

  clearHistory(): void {
    this.data.history = [];
    this.save();
  }

  addNote(title: string, content: string, sourceUrl: string): ResearchNote {
    const note: ResearchNote = {
      id: `note-${Date.now()}`,
      title: (title || 'Research Note').slice(0, 80),
      content: content.trim(),
      sourceUrl,
      createdAt: Date.now(),
    };
    this.data.notes = [note, ...this.data.notes].slice(0, 100);
    this.save();
    return note;
  }

  deleteNote(id: string): void {
    this.data.notes = this.data.notes.filter((n) => n.id !== id);
    this.save();
  }

  private load(): LibraryData {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LibraryData>;
      return {
        bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
        notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      };
    } catch {
      return { bookmarks: [], history: [], notes: [] };
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }
}
