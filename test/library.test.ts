import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanHistoryUrl, filterLibraryItems, recordHistoryItem, toggleBookmarkItem } from '../src/main/library';
import { isAllowedLocalHost, isAuthorizedBridgeRequest } from '../src/main/mcp-bridge';
import { buildLocalSuggestions } from '../src/main/suggest';
import { parseCliArgs } from '../src/cli/glance-cli';

test('toggleBookmarkItem adds and removes safe http(s) bookmarks only', () => {
  let list = toggleBookmarkItem([], 'https://github.com', 'GitHub', 100);
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'GitHub');

  // Unsafe scheme ignored
  list = toggleBookmarkItem(list, 'javascript:alert(1)', 'Bad', 200);
  assert.equal(list.length, 1);

  // Toggling same URL removes it
  list = toggleBookmarkItem(list, 'https://github.com', 'GitHub', 300);
  assert.equal(list.length, 0);
});

test('recordHistoryItem deduplicates visits and filterLibraryItems matches query', () => {
  let hist = recordHistoryItem([], 'https://wikipedia.org', 'Wikipedia', 1);
  hist = recordHistoryItem(hist, 'https://github.com', 'GitHub', 2);
  hist = recordHistoryItem(hist, 'https://wikipedia.org', 'Wikipedia', 3);
  assert.equal(hist.length, 2);
  assert.equal(hist[0].url, 'https://wikipedia.org');

  // Tracking query params strip cleanly without creating duplicates
  let searchHist = recordHistoryItem([], 'https://search.brave.com/search?q=ai&conversation=abc123', 'ai', 1);
  searchHist = recordHistoryItem(searchHist, 'https://search.brave.com/search?q=ai', 'ai', 2);
  assert.equal(searchHist.length, 1);
  assert.equal(cleanHistoryUrl(searchHist[0].url), 'https://search.brave.com/search?q=ai');

  assert.equal(filterLibraryItems(hist, 'git').length, 1);
  assert.equal(filterLibraryItems(hist, '').length, 2);
});

test('isAuthorizedBridgeRequest enforces exact bearer token', () => {
  assert.equal(isAuthorizedBridgeRequest('Bearer secret123', 'secret123'), true);
  assert.equal(isAuthorizedBridgeRequest('Bearer wrong', 'secret123'), false);
  assert.equal(isAuthorizedBridgeRequest(undefined, 'secret123'), false);
  assert.equal(isAllowedLocalHost('127.0.0.1:4567', 4567), true);
  assert.equal(isAllowedLocalHost('localhost:4567', 4567), true);
  assert.equal(isAllowedLocalHost('evil.com:4567', 4567), false);
});

test('buildLocalSuggestions ranks tabs, bookmarks, and history without duplicates', () => {
  const suggestions = buildLocalSuggestions(
    'git',
    [
      {
        id: 't1',
        title: 'GitHub',
        url: 'https://github.com',
        favicon: null,
        mode: 'normal',
        container: 'default',
        canGoBack: false,
        canGoForward: false,
        isLoading: false,
        isSleeping: false,
        isPinned: false,
        isMuted: false,
        isAudible: false,
        isSplit: false,
        zoomFactor: 1,
        blockedCount: 0,
        blockedDomains: [],
        popupsBlocked: 0,
        permissionsBlocked: [],
        securityState: 'https',
        certError: null,
        loadMs: null,
      },
    ],
    [
      { url: 'https://github.com', title: 'GitHub', addedAt: 1 },
      { url: 'https://git-scm.com', title: 'Git Docs', addedAt: 2 },
    ],
    [{ url: 'https://gist.github.com', title: 'GitHub Gist', visitedAt: 3 }]
  );
  assert.equal(suggestions.length, 3);
  assert.equal(suggestions[0].kind, 'tab');
  assert.equal(suggestions[1].kind, 'bookmark');
  assert.equal(suggestions[2].kind, 'history');

  // Empty query returns no intrusive popup; search-result URLs are filtered out while searching
  assert.equal(
    buildLocalSuggestions('', [], [], [{ url: 'https://example.com', title: 'Ex', visitedAt: 1 }]).length,
    0
  );
  const filteredSearchNoise = buildLocalSuggestions(
    'sony',
    [],
    [],
    [
      { url: 'https://search.brave.com/search?q=sonyliv', title: 'sonyliv - Brave Search', visitedAt: 1 },
      { url: 'https://www.sonyliv.com/', title: 'SonyLIV', visitedAt: 2 },
    ]
  );
  assert.equal(filteredSearchNoise.length, 1);
  assert.equal(filteredSearchNoise[0].value, 'https://www.sonyliv.com/');
});

test('parseCliArgs handles flags and positional values cleanly', () => {
  const parsed = parseCliArgs(['type', '4', 'hello world', '--submit', '--tab', 'tab-2', '--json']);
  assert.equal(parsed.cmd, 'type');
  assert.deepEqual(parsed.positionals, ['4', 'hello world']);
  assert.equal(parsed.submit, true);
  assert.equal(parsed.tabId, 'tab-2');
  assert.equal(parsed.json, true);
});
