import test from 'node:test';
import assert from 'node:assert/strict';
import { nextActiveTabId, partitionForTab, sanitizeDownloadFilename } from '../src/main/tabs';

test('partitionForTab isolates private, agent, and named containers', () => {
  assert.equal(partitionForTab('tab-1', 'normal'), 'persist:main');
  assert.equal(partitionForTab('tab-1', 'normal', 'work'), 'persist:container-work');
  assert.equal(partitionForTab('tab-1', 'normal', 'shopping'), 'persist:container-shopping');
  assert.equal(partitionForTab('tab-2', 'private', 'work'), 'private-tab-2');
  assert.equal(partitionForTab('tab-3', 'agent', 'work'), 'agent-tab-3');
});

test('nextActiveTabId picks adjacent tab when closing active tab', () => {
  const order = ['t1', 't2', 't3'];
  assert.equal(nextActiveTabId(order, 't2', 't2'), 't3');
  assert.equal(nextActiveTabId(order, 't3', 't3'), 't2');
  assert.equal(nextActiveTabId(order, 't1', 't2'), 't2');
  assert.equal(nextActiveTabId(['t1'], 't1', 't1'), null);
});

test('sanitizeDownloadFilename strips directory traversal paths cleanly', () => {
  assert.equal(sanitizeDownloadFilename('../../.ssh/authorized_keys'), 'authorized_keys');
  assert.equal(sanitizeDownloadFilename('..\\..\\evil.sh'), 'evil.sh');
  assert.equal(sanitizeDownloadFilename('..'), 'download');
  assert.equal(sanitizeDownloadFilename('report.pdf'), 'report.pdf');
});
