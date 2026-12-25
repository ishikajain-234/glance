import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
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
}

const MAX_HISTORY = 200;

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
 * Pure helper: records a visited web URL in history (deduplicating consecutive same URL).
 */
export function recordHistoryItem(
  history: HistoryItem[],
  url: string,
  title: string,
  now = Date.now()
): HistoryItem[] {
  if (!isSafeWebUrl(url)) return history;
  const filtered = history.filter((h) => h.url !== url);
  return [{ url, title: title || url, visitedAt: now }, ...filtered].slice(0, MAX_HISTORY);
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
    };
  }

  isBookmarked(url: string): boolean {
    return this.data.bookmarks.some((b) => b.url === url);
  }

  toggleBookmark(url: string, title: string): void {
    this.data.bookmarks = toggleBookmarkItem(this.data.bookmarks, url, title);
    this.save();
  }

  recordVisit(url: string, title: string): void {
    this.data.history = recordHistoryItem(this.data.history, url, title);
    this.save();
  }

  clearHistory(): void {
    this.data.history = [];
    this.save();
  }

  private load(): LibraryData {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LibraryData>;
      return {
        bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
      };
    } catch {
      return { bookmarks: [], history: [] };
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }
}
