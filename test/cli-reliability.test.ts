import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCliArgs } from '../src/cli/glance-cli';
import {
  checkReadOnlyEvalExpression,
  checkUploadFilePath,
  validateAgentProfileName,
} from '../src/main/cli-security';
import { McpBridgeServer } from '../src/main/mcp-bridge';
import { isRiskyAction } from '../src/main/risk';
import { buildCommandSuggestions } from '../src/main/suggest';
import { partitionForTab } from '../src/main/tabs';

test('parseCliArgs parses new reliability flags (--diff, --failed, --selector)', () => {
  const snap = parseCliArgs(['snapshot', '--diff', '--tab', 'tab-3', '--json']);
  assert.equal(snap.cmd, 'snapshot');
  assert.equal(snap.diff, true);
  assert.equal(snap.tabId, 'tab-3');
  assert.equal(snap.json, true);

  const net = parseCliArgs(['network', '--failed']);
  assert.equal(net.cmd, 'network');
  assert.equal(net.failed, true);

  const sel = parseCliArgs(['find-click', '--selector', 'button.cta']);
  assert.equal(sel.cmd, 'find-click');
  assert.equal(sel.selector, 'button.cta');

  const prof = parseCliArgs(['new', 'https://example.com', '--profile', 'staging', '--no-autostart']);
  assert.equal(prof.profile, 'staging');
  assert.equal(prof.noAutoStart, true);

  const cmds = buildCommandSuggestions('reader');
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].value, 'cmd:reader');
  assert.equal(buildCommandSuggestions('').length, 8);
});

test('named dev profiles are isolated from persist:main and block reserved names', () => {
  assert.equal(validateAgentProfileName('Dev_1'), 'dev_1');
  assert.equal(validateAgentProfileName(''), undefined);
  assert.throws(() => validateAgentProfileName('main'));
  assert.throws(() => validateAgentProfileName('default'));
  assert.throws(() => validateAgentProfileName('../escape'));

  assert.equal(partitionForTab('tab-2', 'agent'), 'agent-tab-2');
  assert.equal(partitionForTab('tab-2', 'agent', 'default', 'staging'), 'persist:agent-profile-staging');
  assert.equal(partitionForTab('tab-2', 'normal', 'default', 'staging'), 'persist:main');
});

test('checkUploadFilePath blocks SSH keys, .env, /etc, and allows safe regular temp files', () => {
  assert.equal(checkUploadFilePath('~/.ssh/id_rsa').allowed, false);
  assert.equal(checkUploadFilePath('/etc/passwd').allowed, false);
  assert.equal(checkUploadFilePath('/tmp/.env.production').allowed, false);
  assert.equal(checkUploadFilePath('/tmp/secret.pem').allowed, false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glance-up-'));
  const okFile = path.join(tmpDir, 'report.txt');
  fs.writeFileSync(okFile, 'hello upload');
  const res = checkUploadFilePath(okFile);
  assert.equal(res.allowed, true);
  assert.ok(res.resolvedPath?.endsWith('report.txt'));
});

test('checkReadOnlyEvalExpression allows safe DOM reads and blocks cookies, storage, and network calls', () => {
  assert.equal(checkReadOnlyEvalExpression('document.querySelectorAll(".card").length').allowed, true);
  assert.equal(checkReadOnlyEvalExpression('window.scrollY').allowed, true);
  assert.equal(checkReadOnlyEvalExpression('document.cookie').allowed, false);
  assert.equal(checkReadOnlyEvalExpression('localStorage.getItem("jwt")').allowed, false);
  assert.equal(checkReadOnlyEvalExpression('fetch("https://evil.com")').allowed, false);
  assert.equal(checkReadOnlyEvalExpression('eval("alert(1)")').allowed, false);
});

test('McpBridgeServer refuses /shutdown on GUI instances and allows it only on headless daemon', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glance-sd-'));
  const bridgeFile = path.join(tmpDir, 'bridge.json');
  const auditFile = path.join(tmpDir, 'audit.jsonl');
  const baseTarget = {
    ensureAgentTab: () => { throw new Error('unused'); },
    getAgentTab: () => null,
    closeAgentTab: () => false,
    getConsoleLogs: () => [],
    listTabsSummary: () => [],
  };

  const guiBridge = new McpBridgeServer(baseTarget, undefined, { infoPath: bridgeFile, auditPath: auditFile, headless: false });
  const guiPort = await guiBridge.start();
  const guiToken = (JSON.parse(fs.readFileSync(bridgeFile, 'utf8')) as { token: string }).token;
  try {
    const res = await fetch(`http://127.0.0.1:${guiPort}/shutdown`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${guiToken}` },
    });
    assert.equal(res.status, 409);
  } finally {
    guiBridge.stop();
  }

  let shutdownCalled = false;
  const headlessBridge = new McpBridgeServer(
    { ...baseTarget, onShutdownRequested: () => { shutdownCalled = true; } },
    undefined,
    { infoPath: bridgeFile, auditPath: auditFile, headless: true }
  );
  const hPort = await headlessBridge.start();
  const hToken = (JSON.parse(fs.readFileSync(bridgeFile, 'utf8')) as { token: string }).token;
  try {
    const res = await fetch(`http://127.0.0.1:${hPort}/shutdown`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${hToken}` },
    });
    assert.equal(res.status, 200);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(shutdownCalled, true);
  } finally {
    headlessBridge.stop();
  }
});

test('isRiskyAction gates OAuth authorize/revoke, select, and password fields', () => {
  const snap = {
    url: 'https://app.example.com',
    title: 'OAuth',
    text: '',
    hiddenTextSamples: [],
    elements: [
      { ref: 1, role: 'button', name: 'Authorize application' },
      { ref: 2, role: 'select', name: 'Delete account action' },
      { ref: 3, role: 'button', name: 'Next page' },
    ],
  };
  assert.ok(isRiskyAction({ name: 'click', args: { ref: 1 } }, snap));
  assert.ok(isRiskyAction({ name: 'select', args: { ref: 2, value: 'yes' } }, snap));
  assert.equal(isRiskyAction({ name: 'click', args: { ref: 3 } }, snap), null);
});

test('McpBridgeServer network command scrubs secret query params and filters failed requests', async () => {
  const fakeWc = {} as Electron.WebContents;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glance-net-'));
  const bridgeFile = path.join(tmpDir, 'bridge.json');
  const auditFile = path.join(tmpDir, 'audit.jsonl');

  const bridge = new McpBridgeServer(
    {
      ensureAgentTab: () => ({ tabId: 'tab-9', wc: fakeWc }),
      getAgentTab: () => ({ tabId: 'tab-9', wc: fakeWc }),
      closeAgentTab: () => true,
      countAgentTabs: () => 1,
      getConsoleLogs: () => [],
      getNetworkLogs: () => [
        { time: 1, method: 'GET', statusCode: 200, resourceType: 'xhr', url: 'https://api.example.com/me?token=secret123456' },
        { time: 2, method: 'POST', statusCode: 500, resourceType: 'xhr', url: 'https://api.example.com/orders?api_key=abc999999' },
        { time: 3, method: 'GET', statusCode: 0, resourceType: 'xhr', url: 'https://api.example.com/down', error: 'ERR_CONNECTION_REFUSED' },
      ],
      listTabsSummary: () => [],
    },
    undefined,
    { infoPath: bridgeFile, auditPath: auditFile }
  );

  const port = await bridge.start();
  const token = (JSON.parse(fs.readFileSync(bridgeFile, 'utf8')) as { token: string }).token;

  const call = (args: Record<string, unknown>) =>
    new Promise<{ status: number; data: { ok?: boolean; text?: string } }>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/command',
          headers: {
            Host: `127.0.0.1:${port}`,
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      req.write(JSON.stringify({ name: 'network', args }));
      req.end();
    });

  try {
    const all = await call({});
    assert.equal(all.status, 200);
    assert.ok(all.data.text?.includes('200 GET [xhr]'));
    assert.ok(all.data.text?.includes('[REDACTED_SECRET]'));
    assert.ok(!all.data.text?.includes('secret123456'));
    assert.ok(!all.data.text?.includes('abc999999'));

    const failed = await call({ onlyFailed: true });
    assert.equal(failed.status, 200);
    assert.ok(!failed.data.text?.includes('200 GET'));
    assert.ok(failed.data.text?.includes('500 POST'));
    assert.ok(failed.data.text?.includes('ERR(ERR_CONNECTION_REFUSED)'));
  } finally {
    bridge.stop();
  }
});
