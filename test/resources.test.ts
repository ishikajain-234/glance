import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMemoryStats, pickTabsToSleep } from '../src/main/resources';

test('pickTabsToSleep sleeps only idle normal/private tabs past threshold', () => {
  const now = 1_000_000;
  const due = pickTabsToSleep(
    [
      { id: 'active', isActive: true, isAgent: false, isAudible: false, isSleeping: false, lastActiveAt: 0, pid: 1 },
      { id: 'agent', isActive: false, isAgent: true, isAudible: false, isSleeping: false, lastActiveAt: 0, pid: 2 },
      { id: 'music', isActive: false, isAgent: false, isAudible: true, isSleeping: false, lastActiveAt: 0, pid: 3 },
      { id: 'already', isActive: false, isAgent: false, isAudible: false, isSleeping: true, lastActiveAt: 0, pid: null },
      { id: 'recent', isActive: false, isAgent: false, isAudible: false, isSleeping: false, lastActiveAt: now - 30_000, pid: 4 },
      { id: 'idle', isActive: false, isAgent: false, isAudible: false, isSleeping: false, lastActiveAt: now - 120_000, pid: 5 },
    ],
    now,
    1
  );
  assert.deepEqual(due, ['idle']);
  assert.deepEqual(pickTabsToSleep([{ id: 'idle', isActive: false, isAgent: false, isAudible: false, isSleeping: false, lastActiveAt: 0, pid: 5 }], now, 0), []);
});

test('computeMemoryStats converts KiB metrics to MB and maps PIDs', () => {
  const { summary, ramByPidMb } = computeMemoryStats(
    [
      { pid: 10, memory: { workingSetSize: 102_400 } },
      { pid: 20, memory: { workingSetSize: 204_800 } },
    ],
    128,
    1,
    10
  );
  assert.equal(summary.totalRamMb, 300);
  assert.equal(summary.savedRamMb, 128);
  assert.equal(summary.sleepingCount, 1);
  assert.equal(ramByPidMb.get(10), 100);
  assert.equal(ramByPidMb.get(20), 200);
});
