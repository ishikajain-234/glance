import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gapFor,
  newRun,
  nextRandom,
  overlaps,
  pickKind,
  PLAYER,
  playerBox,
  scoreOf,
  step,
  WORLD,
  type RunnerState,
} from '../src/renderer/runner-engine';

const idle = { jump: false, duck: false };
const DT = 1 / 60;

function run(s: RunnerState, frames: number, input = idle): RunnerState {
  for (let i = 0; i < frames; i++) s = step(s, DT, input);
  return s;
}

test('a run starts on the first jump and the player lands back on the ground', () => {
  let s = newRun(1);
  assert.equal(step(s, DT, idle).status, 'ready');
  s = step(s, DT, { jump: true, duck: false });
  assert.equal(s.status, 'running');
  assert.ok(s.vy < 0, 'start press launches a jump');
  s = run(s, 60);
  assert.equal(s.y, WORLD.groundY - PLAYER.h, 'lands on the ground');
  assert.equal(s.vy, 0);
  assert.ok(s.distance > 0 && scoreOf(s) > 0);
});

test('holding jump goes higher than tapping it (variable jump height)', () => {
  const start = step(newRun(2), DT, { jump: true, duck: false });
  let held = start;
  let tapped = start;
  let minHeld = held.y;
  let minTapped = tapped.y;
  for (let i = 0; i < 40; i++) {
    held = step(held, DT, { jump: true, duck: false });
    tapped = step(tapped, DT, idle);
    minHeld = Math.min(minHeld, held.y);
    minTapped = Math.min(minTapped, tapped.y);
  }
  assert.ok(minHeld < minTapped - 20, `held apex ${minHeld} should be well above tapped apex ${minTapped}`);
});

test('ducking shrinks the player so low ads pass overhead, standing gets hit', () => {
  const base: RunnerState = { ...step(newRun(3), DT, { jump: true, duck: false }), y: WORLD.groundY - PLAYER.h, vy: 0, spawnIn: 1e9 };
  const ad = { kind: 'ad-low' as const, x: PLAYER.x + 4, y: WORLD.groundY - 44, w: 52, h: 26 };
  const standing = step({ ...base, obstacles: [ad] }, DT, idle);
  assert.equal(standing.status, 'over');
  const ducking = step({ ...base, obstacles: [ad] }, DT, { jump: false, duck: true });
  assert.equal(ducking.status, 'running');
  assert.ok(ducking.ducking);
});

test('touching a cookie ends the run; jumping over it does not', () => {
  const base: RunnerState = { ...step(newRun(4), DT, { jump: true, duck: false }), y: WORLD.groundY - PLAYER.h, vy: 0, spawnIn: 1e9 };
  const cookie = { kind: 'cookie' as const, x: PLAYER.x + 10, y: WORLD.groundY - 34, w: 30, h: 34 };
  assert.equal(step({ ...base, obstacles: [cookie] }, DT, idle).status, 'over');
  const airborne = { ...base, y: WORLD.groundY - PLAYER.h - 90, vy: -10, obstacles: [cookie] };
  assert.equal(step(airborne, DT, idle).status, 'running');
});

test('overlaps and playerBox behave as axis-aligned hitboxes', () => {
  assert.ok(overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 }));
  assert.ok(!overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 }));
  const box = playerBox(newRun());
  assert.ok(box.w < PLAYER.w && box.h < PLAYER.h, 'hitbox is forgiving');
});

test('obstacle gaps always leave room for a full jump at every speed', () => {
  const airTime = (2 * -WORLD.jumpVelocity) / WORLD.gravity;
  for (let speed = WORLD.startSpeed; speed <= WORLD.maxSpeed; speed += 50) {
    assert.ok(gapFor(0, speed) > speed * airTime * 0.85, `gap at ${speed}px/s`);
  }
  assert.equal(pickKind(0.99, 100), 'cookie-pair', 'no flying ads before warm-up');
  assert.equal(pickKind(0.9, 10_000), 'ad-high');
});

test('same seed produces the same run; speed ramps up but is capped', () => {
  const a = run(step(newRun(42), DT, { jump: true, duck: false }), 600);
  const b = run(step(newRun(42), DT, { jump: true, duck: false }), 600);
  assert.deepEqual(a, b);
  const [r1] = nextRandom(7);
  const [r2] = nextRandom(7);
  assert.equal(r1, r2);
  assert.ok(r1 >= 0 && r1 < 1);
  const long = { ...newRun(5), status: 'running' as const, speed: WORLD.maxSpeed - 1, spawnIn: 1e9 };
  assert.equal(run(long, 120).speed, WORLD.maxSpeed);
});

test('a game over state is frozen until restarted', () => {
  const over: RunnerState = { ...newRun(6), status: 'over', distance: 1234 };
  assert.deepEqual(step(over, DT, { jump: true, duck: false }), over);
});
