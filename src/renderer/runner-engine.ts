/**
 * Glance Dash — pure endless-runner engine (no DOM) so it can be unit tested.
 * The Glance eye runs along the ground, jumping over tracker cookies and
 * ducking under flying ad banners. One button to play.
 */

export const WORLD = {
  width: 800,
  height: 240,
  groundY: 200, // y of the ground line (player feet rest here)
  gravity: 2600, // px/s²
  jumpVelocity: -880, // px/s
  fastFall: 3800, // extra gravity while holding duck in the air
  startSpeed: 380, // px/s
  maxSpeed: 980,
  accel: 9, // px/s per second
} as const;

export const PLAYER = { x: 70, w: 44, h: 30, duckH: 18 } as const;

export type ObstacleKind = 'cookie' | 'cookie-pair' | 'ad-low' | 'ad-high';

export interface Obstacle {
  kind: ObstacleKind;
  x: number;
  y: number; // top
  w: number;
  h: number;
}

export interface RunnerState {
  status: 'ready' | 'running' | 'over';
  time: number; // seconds of run time
  distance: number; // px travelled
  speed: number;
  y: number; // player top
  vy: number;
  ducking: boolean;
  obstacles: Obstacle[];
  spawnIn: number; // px until next obstacle
  seed: number;
}

export interface RunnerInput {
  jump: boolean; // held / pressed this frame
  duck: boolean;
}

/** Deterministic PRNG step (mulberry32). Returns [value in 0..1, nextSeed]. */
export function nextRandom(seed: number): [number, number] {
  let t = (seed + 0x6d2b79f5) >>> 0;
  const next = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, next];
}

export function newRun(seed = Date.now() >>> 0): RunnerState {
  return {
    status: 'ready',
    time: 0,
    distance: 0,
    speed: WORLD.startSpeed,
    y: WORLD.groundY - PLAYER.h,
    vy: 0,
    ducking: false,
    obstacles: [],
    spawnIn: 500,
    seed,
  };
}

/** Score shown to the player (10 points ≈ one player length). */
export function scoreOf(s: RunnerState): number {
  return Math.floor(s.distance / 40);
}

export function onGround(s: RunnerState): boolean {
  return s.y >= WORLD.groundY - playerHeight(s) - 0.5;
}

export function playerHeight(s: Pick<RunnerState, 'ducking'>): number {
  return s.ducking ? PLAYER.duckH : PLAYER.h;
}

/** Player hitbox, slightly forgiving so near-misses feel fair. */
export function playerBox(s: RunnerState): { x: number; y: number; w: number; h: number } {
  const h = playerHeight(s);
  const pad = 5;
  return { x: PLAYER.x + pad, y: s.y + pad, w: PLAYER.w - pad * 2, h: h - pad * 2 + 2 };
}

export function overlaps(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function makeObstacle(kind: ObstacleKind, x: number): Obstacle {
  const g = WORLD.groundY;
  switch (kind) {
    case 'cookie':
      return { kind, x, y: g - 34, w: 30, h: 34 };
    case 'cookie-pair':
      return { kind, x, y: g - 34, w: 62, h: 34 };
    case 'ad-low':
      // Head height: must duck (or jump very early)
      return { kind, x, y: g - 44, w: 52, h: 26 };
    case 'ad-high':
      // Above a standing player: harmless unless you jump into it
      return { kind, x, y: g - 92, w: 52, h: 26 };
  }
}

/** Picks the next obstacle kind; flying ads only appear once the run warms up. */
export function pickKind(r: number, distance: number): ObstacleKind {
  const warm = distance > 2500;
  if (!warm) return r < 0.7 ? 'cookie' : 'cookie-pair';
  if (r < 0.42) return 'cookie';
  if (r < 0.64) return 'cookie-pair';
  if (r < 0.84) return 'ad-low';
  return 'ad-high';
}

/** Gap (px) before the next obstacle, growing with speed so it always stays jumpable. */
export function gapFor(r: number, speed: number): number {
  const minGap = speed * 0.62 + 120;
  return minGap + r * speed * 0.9;
}

/**
 * Advances the simulation by dt seconds. Pure: returns a new state.
 * A jump press on 'ready' or 'over' (re)starts the run.
 */
export function step(prev: RunnerState, dt: number, input: RunnerInput): RunnerState {
  const s: RunnerState = { ...prev, obstacles: prev.obstacles.map((o) => ({ ...o })) };
  dt = Math.min(Math.max(dt, 0), 0.05); // clamp big frame gaps (tab switches)

  if (s.status === 'ready') {
    if (input.jump) {
      s.status = 'running';
      s.vy = WORLD.jumpVelocity;
    }
    return s;
  }
  if (s.status === 'over') return s;

  s.time += dt;
  s.speed = Math.min(WORLD.maxSpeed, s.speed + WORLD.accel * dt);
  const dx = s.speed * dt;
  s.distance += dx;

  // Player physics
  const grounded = onGround(s);
  const wantsDuck = input.duck;
  if (grounded) {
    const wasDucking = s.ducking;
    s.ducking = wantsDuck;
    if (wasDucking !== s.ducking) s.y = WORLD.groundY - playerHeight(s);
    if (input.jump && !wantsDuck) {
      s.ducking = false;
      s.y = WORLD.groundY - PLAYER.h;
      s.vy = WORLD.jumpVelocity;
    }
  } else {
    s.ducking = false;
  }
  const g = WORLD.gravity + (wantsDuck && !grounded ? WORLD.fastFall : 0);
  // Variable jump height: releasing early cuts the rise short
  const cut = !input.jump && s.vy < -300 ? 2.2 : 1;
  s.vy += g * cut * dt;
  s.y += s.vy * dt;
  const floor = WORLD.groundY - playerHeight(s);
  if (s.y >= floor) {
    s.y = floor;
    s.vy = 0;
  }

  // Obstacles
  for (const o of s.obstacles) o.x -= dx * (o.kind.startsWith('ad') ? 1.12 : 1);
  s.obstacles = s.obstacles.filter((o) => o.x + o.w > -20);
  s.spawnIn -= dx;
  if (s.spawnIn <= 0) {
    let r: number;
    [r, s.seed] = nextRandom(s.seed);
    const kind = pickKind(r, s.distance);
    s.obstacles.push(makeObstacle(kind, WORLD.width + 20));
    [r, s.seed] = nextRandom(s.seed);
    s.spawnIn = gapFor(r, s.speed);
  }

  // Collision
  const box = playerBox(s);
  if (s.obstacles.some((o) => overlaps(box, { x: o.x + 3, y: o.y + 3, w: o.w - 6, h: o.h - 6 }))) {
    s.status = 'over';
  }
  return s;
}
