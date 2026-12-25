import test from 'node:test';
import assert from 'node:assert/strict';
import { nextActiveTabId, partitionForTab } from '../src/main/tabs';

test('partitionForTab isolates private and agent tabs in memory', () => {
  assert.equal(partitionForTab('tab-1', 'normal'), 'persist:main');
  assert.equal(partitionForTab('tab-2', 'private'), 'private-tab-2');
  assert.equal(partitionForTab('tab-3', 'agent'), 'agent-tab-3');
});

test('nextActiveTabId picks adjacent tab when closing active tab', () => {
  const order = ['t1', 't2', 't3'];
  assert.equal(nextActiveTabId(order, 't2', 't2'), 't3');
  assert.equal(nextActiveTabId(order, 't3', 't3'), 't2');
  assert.equal(nextActiveTabId(order, 't1', 't2'), 't2');
  assert.equal(nextActiveTabId(['t1'], 't1', 't1'), null);
});
