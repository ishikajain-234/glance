import test from 'node:test';
import assert from 'node:assert/strict';
import { hourOf, rgbaCss, SKY_FRAMES, skyAt } from '../src/renderer/time-of-day';

test('skyAt returns exact keyframe colours on the hour marks', () => {
  for (const f of SKY_FRAMES) {
    const s = skyAt(f.hour);
    assert.deepEqual(s.base, f.base, `${f.name} base`);
    assert.equal(s.name, f.name);
  }
});

test('skyAt blends continuously (no jumps) across the whole day, including midnight wrap', () => {
  let prev = skyAt(0);
  for (let m = 1; m <= 24 * 60; m++) {
    const cur = skyAt(m / 60);
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(cur.base[c] - prev.base[c]) < 1.5, `base channel jump at minute ${m}`);
      for (let g = 0; g < 3; g++) {
        assert.ok(Math.abs(cur.glow[g][c] - prev.glow[g][c]) < 5, `glow jump at minute ${m}`);
      }
    }
    prev = cur;
  }
});

test('skyAt reads as warm at sunset and dark at night', () => {
  const sunset = skyAt(18);
  const night = skyAt(2);
  assert.ok(sunset.glow[0][0] > sunset.glow[0][2], 'sunset glow is red-dominant');
  assert.ok(night.base[0] + night.base[1] + night.base[2] < 60, 'night base is dark');
  assert.deepEqual(skyAt(-1), skyAt(23));
  assert.deepEqual(skyAt(25), skyAt(1));
});

test('hourOf and rgbaCss format correctly', () => {
  assert.equal(hourOf(new Date(2026, 0, 1, 18, 30)), 18.5);
  assert.equal(rgbaCss([10.4, 20.6, 30, 0.5]), 'rgba(10, 21, 30, 0.500)');
});
