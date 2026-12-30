import test from 'node:test';
import assert from 'node:assert/strict';
import { topSites } from '../src/main/library';
import {
  clockText,
  dateText,
  fitLabel,
  flipSequence,
  FLAP_CHARS,
  normalizeChar,
  parseTopSites,
  remarkFor,
} from '../src/renderer/flap-logic';

const DAY = 24 * 60 * 60 * 1000;

test('topSites groups by host, ranks by frequency + recency, and drops unsafe URLs', () => {
  const now = 100 * DAY;
  const history = [
    { url: 'https://github.com/a', title: 'A', visitedAt: now - 2 * DAY },
    { url: 'https://www.github.com/b', title: 'B', visitedAt: now - 1 * DAY },
    { url: 'https://github.com/c', title: 'C', visitedAt: now - 30 * DAY },
    { url: 'https://news.ycombinator.com/', title: 'HN', visitedAt: now - 1000 },
    { url: 'javascript:alert(1)', title: 'Bad', visitedAt: now },
    { url: 'file:///etc/passwd', title: 'Bad2', visitedAt: now },
  ];
  const sites = topSites(history, 6, now);
  assert.equal(sites.length, 2);
  assert.equal(sites[0].host, 'github.com');
  assert.equal(sites[0].url, 'https://www.github.com/b', 'uses the most recent page on the host');
  assert.equal(sites[1].host, 'news.ycombinator.com');
  assert.equal(topSites(history, 1, now).length, 1);
  assert.deepEqual(topSites([], 6, now), []);
});

test('flipSequence walks the flap drum forward, wraps, and trims long journeys', () => {
  assert.deepEqual(flipSequence('A', 'A'), []);
  assert.deepEqual(flipSequence('A', 'C'), ['B', 'C']);
  // wrap-around from the last char back to blank then A
  const last = FLAP_CHARS[FLAP_CHARS.length - 1];
  assert.deepEqual(flipSequence(last, 'A'), [' ', 'A']);
  const long = flipSequence(' ', '9', 8);
  assert.equal(long.length, 8);
  assert.equal(long[long.length - 1], '9');
  // unsupported characters become blanks
  assert.equal(normalizeChar('é'), ' ');
  assert.equal(normalizeChar('g'), 'G');
  assert.deepEqual(flipSequence('A', '@'), flipSequence('A', ' '));
});

test('fitLabel uppercases, strips scheme/www, and pads or trims to an exact width', () => {
  assert.equal(fitLabel('https://www.github.com', 10), 'GITHUB.COM');
  assert.equal(fitLabel('hn', 5), 'HN   ');
  assert.equal(fitLabel('news.ycombinator.com', 8), 'NEWS.YCO');
  assert.equal(fitLabel('a—b', 3), 'A B');
});

test('remarkFor, clockText and dateText format departure board fields', () => {
  const now = 50 * DAY;
  assert.equal(remarkFor(now - 1000, now), 'BOARDING');
  assert.equal(remarkFor(now - 3 * DAY, now), 'ON TIME');
  assert.equal(remarkFor(now - 10 * DAY, now), 'DELAYED');
  const d = new Date(2026, 11, 29, 8, 5);
  assert.equal(clockText(d), '08:05');
  assert.equal(dateText(d), 'TUE 29 DEC');
});

test('parseTopSites only accepts well-formed http(s) entries', () => {
  const raw = JSON.stringify([
    { title: 'GH', host: 'github.com', url: 'https://github.com', visitedAt: 1 },
    { title: 'X', host: 'x', url: 'javascript:alert(1)', visitedAt: 1 },
    { title: 'Y', host: 'y', url: 'https://y.com' },
  ]);
  const sites = parseTopSites(raw);
  assert.equal(sites.length, 1);
  assert.equal(sites[0].host, 'github.com');
  assert.deepEqual(parseTopSites('not json'), []);
  assert.deepEqual(parseTopSites(null), []);
});
