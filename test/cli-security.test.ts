import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  checkAgentNavigationUrl,
  DEFAULT_CLI_POLICY,
  detectSecretInText,
  isNonBrowserOrigin,
  isPrivateOrLoopbackIp,
  matchesDomainAllowlist,
  parseDomainAllowlist,
  scrubSecrets,
  SlidingWindowLimiter,
  verifyBearerTokenConstantTime,
  wrapUntrustedPageOutput,
} from '../src/main/cli-security';
import { McpBridgeServer } from '../src/main/mcp-bridge';

test('Layer 1: constant-time bearer verification and browser-origin rejection', () => {
  assert.equal(verifyBearerTokenConstantTime('Bearer abc123', 'abc123'), true);
  assert.equal(verifyBearerTokenConstantTime('Bearer abc124', 'abc123'), false);
  assert.equal(verifyBearerTokenConstantTime('Bearer abc12', 'abc123'), false);
  assert.equal(verifyBearerTokenConstantTime(undefined, 'abc123'), false);

  assert.equal(isNonBrowserOrigin(undefined, undefined), true);
  assert.equal(isNonBrowserOrigin('https://evil.example', undefined), false);
  assert.equal(isNonBrowserOrigin(undefined, 'https://evil.example/page'), false);
});

test('Layer 2: SSRF firewall blocks cloud metadata, private LAN, localhost by default, protected ports, and creds', () => {
  const blockedPorts = [54321];

  // Public web allowed by default
  assert.equal(checkAgentNavigationUrl('https://github.com/openai', DEFAULT_CLI_POLICY, blockedPorts).allowed, true);

  // Cloud metadata unconditionally blocked even if allowLocalhost=true
  const devPolicy = { ...DEFAULT_CLI_POLICY, allowLocalhost: true };
  assert.equal(checkAgentNavigationUrl('http://169.254.169.254/latest/meta-data/', devPolicy, blockedPorts).allowed, false);
  assert.equal(checkAgentNavigationUrl('http://metadata.google.internal/computeMetadata/v1/', devPolicy, blockedPorts).allowed, false);

  // Protected local services (Ollama 11434 + Glance bridge port) unconditionally blocked
  assert.equal(checkAgentNavigationUrl('http://127.0.0.1:11434/api/tags', devPolicy, blockedPorts).allowed, false);
  assert.equal(checkAgentNavigationUrl('http://localhost:54321/command', devPolicy, blockedPorts).allowed, false);

  // Localhost blocked by default, allowed when user explicitly opts in
  assert.equal(checkAgentNavigationUrl('http://localhost:3000', DEFAULT_CLI_POLICY, blockedPorts).allowed, false);
  assert.equal(checkAgentNavigationUrl('http://localhost:3000', devPolicy, blockedPorts).allowed, true);

  // Private LAN & obfuscated IPs & embedded credentials blocked
  assert.equal(checkAgentNavigationUrl('http://192.168.1.1/admin', devPolicy, blockedPorts).allowed, false);
  assert.equal(checkAgentNavigationUrl('http://10.0.0.5/', devPolicy, blockedPorts).allowed, false);
  assert.equal(checkAgentNavigationUrl('http://172.16.0.2/', devPolicy, blockedPorts).allowed, false);
  assert.equal(checkAgentNavigationUrl('http://router.local/', devPolicy, blockedPorts).allowed, false);
  assert.equal(checkAgentNavigationUrl('http://2130706433/', devPolicy, blockedPorts).allowed, false);
  assert.equal(checkAgentNavigationUrl('https://user:secret@github.com', DEFAULT_CLI_POLICY, blockedPorts).allowed, false);
  assert.equal(checkAgentNavigationUrl('file:///etc/passwd', DEFAULT_CLI_POLICY, blockedPorts).allowed, false);

  // IPv6 private/loopback detection
  assert.equal(isPrivateOrLoopbackIp('::1'), true);
  assert.equal(isPrivateOrLoopbackIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrLoopbackIp('fd00:ec2::254'), true);
  assert.equal(isPrivateOrLoopbackIp('8.8.8.8'), false);
});

test('Layer 2b: Domain allowlist restricts navigation to allowed roots and subdomains', () => {
  const list = parseDomainAllowlist('https://github.com/foo, docs.python.org\nwikipedia.org');
  assert.deepEqual(list, ['github.com', 'docs.python.org', 'wikipedia.org']);
  assert.equal(matchesDomainAllowlist('github.com', list), true);
  assert.equal(matchesDomainAllowlist('api.github.com', list), true);
  assert.equal(matchesDomainAllowlist('evilgithub.com', list), false);

  const restricted = { ...DEFAULT_CLI_POLICY, allowedDomains: list };
  assert.equal(checkAgentNavigationUrl('https://gist.github.com/a', restricted).allowed, true);
  assert.equal(checkAgentNavigationUrl('https://evil.com', restricted).allowed, false);
});

test('Layer 3: Secret scrubber strips API keys, JWTs, PEMs, URL tokens, and detects secret typing', () => {
  const sample = [
    'OpenAI: sk-proj-abcdefghijklmnopqrstuvwxyz123456',
    'GitHub: ghp_1234567890abcdefghijklmnopqrstuvwxyz',
    'Google: AIzaSyD-1234567890abcdefghijklmnopqrstuvwx',
    'AWS: AKIAIOSFODNN7EXAMPLE',
    'URL: https://api.example.com/v1?token=supersecret999&page=1',
    'Safe text: hello world 42',
  ].join('\n');

  const scrubbed = scrubSecrets(sample);
  assert.equal(scrubbed.redactedCount, 5);
  assert.ok(!scrubbed.text.includes('sk-proj-'));
  assert.ok(!scrubbed.text.includes('ghp_'));
  assert.ok(!scrubbed.text.includes('AIzaSyD'));
  assert.ok(!scrubbed.text.includes('AKIAIOSFODNN7EXAMPLE'));
  assert.ok(!scrubbed.text.includes('supersecret999'));
  assert.ok(scrubbed.text.includes('page=1'));
  assert.ok(scrubbed.text.includes('Safe text: hello world 42'));

  assert.ok(detectSecretInText('sk-proj-abcdefghijklmnopqrstuvwxyz123456'));
  assert.equal(detectSecretInText('normal search text'), null);
});

test('Layer 4 & 6: Rate limiter enforces sliding window and untrusted output uses boundary markers', () => {
  const limiter = new SlidingWindowLimiter(3, 10_000);
  assert.equal(limiter.checkAndRecord(1000).allowed, true);
  assert.equal(limiter.checkAndRecord(2000).allowed, true);
  assert.equal(limiter.checkAndRecord(3000).allowed, true);
  const fourth = limiter.checkAndRecord(4000);
  assert.equal(fourth.allowed, false);
  assert.ok(fourth.retryAfterMs >= 6000);
  // After oldest expires, request is allowed again
  assert.equal(limiter.checkAndRecord(11_001).allowed, true);

  const wrapped = wrapUntrustedPageOutput('Hello page', 'Prompt injection detected');
  assert.ok(wrapped.includes('SECURITY WARNING: Prompt injection detected'));
  assert.ok(wrapped.includes('<<<UNTRUSTED_WEBPAGE_CONTENT>>>'));
  assert.ok(wrapped.includes('<<<END_UNTRUSTED_WEBPAGE_CONTENT>>>'));
});

test('Integration: McpBridgeServer enforces Origin block, auth, Content-Type, SSRF block, rate limit, and token rotation', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glance-sec-'));
  const bridgeFile = path.join(tmpDir, 'bridge.json');
  const auditFile = path.join(tmpDir, 'audit.jsonl');

  const bridge = new McpBridgeServer(
    {
      ensureAgentTab: () => {
        throw new Error('should not open tab on blocked calls');
      },
      getAgentTab: () => null,
      closeAgentTab: () => false,
      countAgentTabs: () => 0,
      getConsoleLogs: () => [],
      listTabsSummary: () => [],
    },
    { maxCallsPerMinute: 4 },
    { infoPath: bridgeFile, auditPath: auditFile }
  );

  const port = await bridge.start();
  const readToken = () => (JSON.parse(fs.readFileSync(bridgeFile, 'utf8')) as { token: string }).token;

  const rawReq = (opts: {
    headers?: Record<string, string>;
    body?: string;
    path?: string;
    method?: string;
  }) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: opts.method ?? 'POST',
          path: opts.path ?? '/command',
          headers: opts.headers ?? {},
        },
        (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
        }
      );
      req.on('error', reject);
      if (opts.body !== undefined) req.write(opts.body);
      req.end();
    });

  try {
    const token1 = readToken();

    // 1. Browser cross-origin request rejected with 403
    const originRes = await rawReq({
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: 'https://evil.com',
        Authorization: `Bearer ${token1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'list_tabs', args: {} }),
    });
    assert.equal(originRes.status, 403);

    // 2. Wrong bearer token rejected with 401
    const unauthRes = await rawReq({
      headers: {
        Host: `127.0.0.1:${port}`,
        Authorization: 'Bearer wrong-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'list_tabs', args: {} }),
    });
    assert.equal(unauthRes.status, 401);

    // 3. Wrong Content-Type rejected with 415
    const ctRes = await rawReq({
      headers: {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${token1}`,
        'Content-Type': 'text/plain',
      },
      body: '{}',
    });
    assert.equal(ctRes.status, 415);

    // 4. SSRF attempt blocked with 403 BEFORE touching tab creation
    const ssrfRes = await rawReq({
      headers: {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${token1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'open', args: { url: 'http://169.254.169.254/latest/meta-data/' } }),
    });
    assert.equal(ssrfRes.status, 403);
    assert.ok(ssrfRes.body.includes('metadata'));

    // 5. Token rotation invalidates old token immediately
    bridge.rotateToken();
    const token2 = readToken();
    assert.notEqual(token1, token2);
    const staleRes = await rawReq({
      headers: {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${token1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'list_tabs', args: {} }),
    });
    assert.equal(staleRes.status, 401);

    // 6. Fresh token works and rate limiter triggers 429 after quota
    const ok1 = await rawReq({
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'list_tabs', args: {} }),
    });
    assert.equal(ok1.status, 200);
    await rawReq({
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'list_tabs', args: {} }),
    });
    await rawReq({
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'list_tabs', args: {} }),
    });
    const rateLimited = await rawReq({
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'list_tabs', args: {} }),
    });
    assert.equal(rateLimited.status, 429);
  } finally {
    bridge.stop();
  }
});
