import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectUrlSecurity, isRiskyDownloadFilename, isSafeWebUrl, searchOrigin, toUrl } from '../src/shared/url';
import { buildFingerprintDefenseScript } from '../src/main/fingerprint';
import { parseProxyConfig } from '../src/main/proxy';
import { cleanUserAgent, isTrustedShellSender } from '../src/main/security';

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
    'https://www.google.com/search?q=how%20browsers%20isolate%20tabs'
  );
  assert.equal(
    toUrl('how browsers isolate tabs', 'brave'),
    'https://search.brave.com/search?q=how%20browsers%20isolate%20tabs'
  );
  assert.equal(
    toUrl('how browsers isolate tabs', 'duckduckgo'),
    'https://duckduckgo.com/?q=how%20browsers%20isolate%20tabs'
  );
  assert.equal(
    toUrl('how browsers isolate tabs', 'google'),
    'https://www.google.com/search?q=how%20browsers%20isolate%20tabs'
  );
  assert.equal(searchOrigin('brave'), 'https://search.brave.com');
  // Dangerous schemes must be downgraded to search, never returned as executable URLs
  assert.equal(
    toUrl('javascript:alert(1)'),
    'https://www.google.com/search?q=javascript%3Aalert(1)'
  );
});

test('isTrustedShellSender allows only our local shell HTML path', () => {
  const shell = 'file:///Users/test/glance/src/renderer/index.html';
  assert.equal(isTrustedShellSender(shell, shell), true);
  assert.equal(isTrustedShellSender('https://evil.com', shell), false);
  assert.equal(isTrustedShellSender('file:///Users/test/glance/src/renderer/home.html', shell), false);
  assert.equal(isTrustedShellSender('file:///etc/passwd', shell), false);
  assert.equal(isTrustedShellSender(undefined, shell), false);
});

test('cleanUserAgent strips Electron and app tokens while keeping Chrome UA intact', () => {
  const raw =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) glance/0.1.0 Chrome/156.0.8078.159 Electron/45.8.2 Safari/537.36';
  assert.equal(
    cleanUserAgent(raw, 'glance'),
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.159 Safari/537.36'
  );
});

test('inspectUrlSecurity and risky download filename checks catch insecure states', () => {
  assert.equal(inspectUrlSecurity('https://github.com'), 'https');
  assert.equal(inspectUrlSecurity('http://example.com'), 'http');
  assert.equal(inspectUrlSecurity('file:///index.html'), 'internal');

  assert.equal(isRiskyDownloadFilename('installer.dmg'), true);
  assert.equal(isRiskyDownloadFilename('script.sh'), true);
  assert.equal(isRiskyDownloadFilename('notes.pdf'), false);
});

test('parseProxyConfig validates direct, tor, and proxy URLs safely', () => {
  assert.equal(parseProxyConfig('direct').mode, 'direct');
  assert.equal(parseProxyConfig('tor').proxyRules, 'socks5://127.0.0.1:9050');
  assert.equal(parseProxyConfig('http://127.0.0.1:8080').proxyRules, 'http://127.0.0.1:8080');
  assert.throws(() => parseProxyConfig('javascript:alert(1)'));
  assert.throws(() => parseProxyConfig('not a valid proxy'));
});

test('buildFingerprintDefenseScript emits deterministic canvas, WebGL, iframe, and CPU/RAM normalization', () => {
  const script = buildFingerprintDefenseScript(2);
  assert.equal(script.includes('hardwareConcurrency'), true);
  assert.equal(script.includes('0x9245'), true);
  assert.equal(script.includes('toDataURL'), true);
  assert.equal(script.includes('HTMLIFrameElement'), true);
});
