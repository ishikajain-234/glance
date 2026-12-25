import test from 'node:test';
import assert from 'node:assert/strict';
import { isThirdPartyRequest, isTrackerDomain, parseTrackerList } from '../src/main/privacy';

test('parseTrackerList ignores comments and blanks and normalizes case', () => {
  const set = parseTrackerList('# comment\n\n  DoubleClick.net \nscorecardresearch.com\n');
  assert.equal(set.size, 2);
  assert.equal(set.has('doubleclick.net'), true);
});

test('isTrackerDomain matches exact domain and subdomains without false positives', () => {
  const set = new Set(['doubleclick.net', 'hotjar.com']);
  assert.equal(isTrackerDomain('doubleclick.net', set), true);
  assert.equal(isTrackerDomain('adclick.g.doubleclick.net', set), true);
  assert.equal(isTrackerDomain('notdoubleclick.net', set), false);
  assert.equal(isTrackerDomain('wikipedia.org', set), false);
});

test('isThirdPartyRequest distinguishes first-party vs third-party hosts', () => {
  assert.equal(isThirdPartyRequest('https://cdn.youtube.com/a.js', 'https://www.youtube.com/watch?v=1'), false);
  assert.equal(isThirdPartyRequest('https://pixel.doubleclick.net/x', 'https://www.youtube.com/'), true);
});
