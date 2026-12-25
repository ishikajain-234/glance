import test from 'node:test';
import assert from 'node:assert/strict';
import { isSafeWebUrl, toUrl } from '../src/shared/url';
import { isTrustedShellSender } from '../src/main/security';

test('isSafeWebUrl allows only http and https', () => {
  assert.equal(isSafeWebUrl('https://wikipedia.org'), true);
  assert.equal(isSafeWebUrl('http://localhost:3000'), true);
  assert.equal(isSafeWebUrl('javascript:alert(1)'), false);
  assert.equal(isSafeWebUrl('file:///etc/passwd'), false);
  assert.equal(isSafeWebUrl('not a url'), false);
});

test('toUrl normalizes domains, localhost, and search queries safely', () => {
  assert.equal(toUrl('wikipedia.org'), 'https://wikipedia.org');
  assert.equal(toUrl('localhost:3000/test'), 'http://localhost:3000/test');
  assert.equal(toUrl('https://github.com/trending'), 'https://github.com/trending');
  assert.equal(
    toUrl('how browsers isolate tabs'),
    'https://duckduckgo.com/?q=how%20browsers%20isolate%20tabs'
  );
  // Dangerous schemes must be downgraded to search, never returned as executable URLs
  assert.equal(
    toUrl('javascript:alert(1)'),
    'https://duckduckgo.com/?q=javascript%3Aalert(1)'
  );
});

test('isTrustedShellSender allows only our local shell HTML path', () => {
  const shell = 'file:///Users/test/glance/src/renderer/index.html';
  assert.equal(isTrustedShellSender(shell, shell), true);
  assert.equal(isTrustedShellSender('https://evil.com', shell), false);
  assert.equal(isTrustedShellSender('file:///etc/passwd', shell), false);
  assert.equal(isTrustedShellSender(undefined, shell), false);
});
