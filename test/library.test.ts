import test from 'node:test';
import assert from 'node:assert/strict';
import { filterLibraryItems, recordHistoryItem, toggleBookmarkItem } from '../src/main/library';
import { isAuthorizedBridgeRequest } from '../src/main/mcp-bridge';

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

  assert.equal(filterLibraryItems(hist, 'git').length, 1);
  assert.equal(filterLibraryItems(hist, '').length, 2);
});

test('isAuthorizedBridgeRequest enforces exact bearer token', () => {
  assert.equal(isAuthorizedBridgeRequest('Bearer secret123', 'secret123'), true);
  assert.equal(isAuthorizedBridgeRequest('Bearer wrong', 'secret123'), false);
  assert.equal(isAuthorizedBridgeRequest(undefined, 'secret123'), false);
});
