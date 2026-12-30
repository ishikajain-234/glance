/**
 * Glance Dash — canvas UI for the offline endless runner.
 * Space / ↑ / click / tap to jump (hold for higher), ↓ to duck.
 */
import { blip, isSoundOn, onSoundChange, toggleSound } from './sound.js';
import {
  newRun,
  PLAYER,
  playerHeight,
  scoreOf,
  step,
  WORLD,
  type Obstacle,
  type RunnerState,
} from './runner-engine.js';

const BEST_KEY = 'glance_dash_best';

function loadBest(): number {
  try {
    return Number(localStorage.getItem(BEST_KEY)) || 0;
  } catch {
    return 0;
  }
}
function saveBest(n: number): void {
  try {
    localStorage.setItem(BEST_KEY, String(n));
  } catch {
    // ignore
  }
}

interface Palette {
  sky: [string, string];
  ground: string;
  ink: string;
  hill: string;
  star: number;
}
const DAY: Palette = { sky: ['#dfe9f7', '#f6f8fb'], ground: '#5b6678', ink: '#2b3242', hill: 'rgba(91,102,120,0.14)', star: 0 };
const NIGHT: Palette = { sky: ['#0b1020', '#171d31'], ground: '#8f9bb3', ink: '#dfe6f3', hill: 'rgba(143,155,179,0.12)', star: 1 };

function lerpColor(a: string, b: string, k: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const c = (sh: number) => Math.round(((pa >> sh) & 255) + (((pb >> sh) & 255) - ((pa >> sh) & 255)) * k);
  return `rgb(${c(16)},${c(8)},${c(0)})`;
}

export function mountGame(root: HTMLElement, opts: { compact?: boolean } = {}): void {
  root.textContent = '';
  const wrap = document.createElement('div');
  wrap.className = `dash${opts.compact ? ' dash-compact' : ''}`;

  const head = document.createElement('div');
  head.className = 'dash-head';
  const title = document.createElement('div');
  title.className = 'dash-title';
  title.textContent = 'Glance Dash';
  const sub = document.createElement('span');
  sub.className = 'dash-sub';
  sub.textContent = 'Dodge the trackers';
  title.appendChild(sub);
  const scores = document.createElement('div');
  scores.className = 'dash-scores';
  const soundBtn = document.createElement('button');
  soundBtn.type = 'button';
  soundBtn.className = 'dash-btn';
  soundBtn.title = 'Sound';
  const renderSound = (on: boolean) => (soundBtn.textContent = on ? '🔊' : '🔇');
  renderSound(isSoundOn());
  onSoundChange(renderSound);
  soundBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSound();
    soundBtn.blur();
  });
  head.append(title, scores, soundBtn);

  const canvas = document.createElement('canvas');
  canvas.className = 'dash-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Glance Dash game. Press space to jump, down arrow to duck.');

  const help = document.createElement('div');
  help.className = 'dash-help';
  help.textContent = 'Space / ↑ / tap to jump · hold for higher · ↓ to duck';

  wrap.append(head, canvas, help);
  root.appendChild(wrap);

  const ctx = canvas.getContext('2d')!;
  let scale = 1;
  let dpr = 1;
  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || WORLD.width;
    scale = w / WORLD.width;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(WORLD.height * scale * dpr);
    canvas.style.height = `${WORLD.height * scale}px`;
  };
  resize();
  window.addEventListener('resize', resize);

  let state: RunnerState = newRun();
  let best = loadBest();
  let lastMilestone = 0;
  const input = { jump: false, duck: false };
  let jumpQueued = false; // ensures a quick tap between frames still registers
  let overAt = 0;
  let clouds = Array.from({ length: 5 }, (_, i) => ({ x: i * 190 + Math.random() * 80, y: 30 + Math.random() * 60, s: 0.6 + Math.random() * 0.6 }));
  const stars = Array.from({ length: 40 }, () => ({ x: Math.random() * WORLD.width, y: Math.random() * 130, r: Math.random() * 1.3 + 0.3 }));
  let nightK = 0; // 0 day → 1 night, eased
  let blinkT = 0;

  const renderScores = () => {
    const sc = scoreOf(state);
    scores.textContent = `HI ${String(best).padStart(5, '0')}   ${String(sc).padStart(5, '0')}`;
  };

  const pressJump = () => {
    if (state.status === 'over') {
      if (performance.now() - overAt < 350) return; // avoid instant accidental restart
      state = newRun();
      lastMilestone = 0;
    }
    if (!input.jump) jumpQueued = true;
    input.jump = true;
  };
  const releaseJump = () => {
    input.jump = false;
  };

  const isActive = () => document.body.contains(wrap);
  const onKey = (e: KeyboardEvent, down: boolean) => {
    if (!isActive()) return;
    const k = e.key;
    if (k === ' ' || k === 'ArrowUp' || k === 'w' || k === 'W') {
      e.preventDefault();
      if (down) {
        if (!e.repeat) pressJump();
      } else releaseJump();
    } else if (k === 'ArrowDown' || k === 's' || k === 'S') {
      e.preventDefault();
      input.duck = down;
    }
  };
  document.addEventListener('keydown', (e) => onKey(e, true));
  document.addEventListener('keyup', (e) => onKey(e, false));
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.focus();
    pressJump();
  });
  window.addEventListener('pointerup', releaseJump);
  canvas.focus();

  // ------------------------------------------------------------------ drawing

  const drawEye = (x: number, y: number, w: number, h: number, ink: string, t: number) => {
    const cx = x + w / 2;
    const cy = y + h / 2;
    // almond outline
    ctx.beginPath();
    ctx.moveTo(x, cy);
    ctx.quadraticCurveTo(cx, y - h * 0.35, x + w, cy);
    ctx.quadraticCurveTo(cx, y + h * 1.35, x, cy);
    ctx.closePath();
    ctx.fillStyle = nightK > 0.5 ? '#1a2133' : '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2.6;
    const grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, '#6fa3ff');
    grad.addColorStop(1, '#4ee3be');
    ctx.strokeStyle = grad;
    ctx.stroke();
    // iris (closes when blinking)
    const blink = (t % 3.2) < 0.12 ? 0.15 : 1;
    ctx.save();
    ctx.translate(cx + 3, cy);
    ctx.scale(1, blink);
    ctx.beginPath();
    ctx.arc(0, 0, Math.min(w, h) * 0.32, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(2, -2, Math.min(w, h) * 0.1, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.restore();
    void ink;
  };

  const drawFeet = (x: number, groundY: number, ink: string, t: number, running: boolean, airborne: boolean) => {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    const phase = running && !airborne ? Math.sin(t * 28) * 5 : 0;
    ctx.beginPath();
    ctx.moveTo(x + 15, groundY - 6);
    ctx.lineTo(x + 15 + phase, groundY);
    ctx.moveTo(x + 29, groundY - 6);
    ctx.lineTo(x + 29 - phase, groundY);
    ctx.stroke();
  };

  const drawCookie = (o: Obstacle, ink: string) => {
    const count = o.kind === 'cookie-pair' ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const r = 15;
      const cx = o.x + 15 + i * 32;
      const cy = o.y + o.h - r - 2;
      // bitten cookie
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0.35, Math.PI * 2 - 0.1);
      ctx.arc(cx + r * 0.8, cy - r * 0.55, r * 0.42, Math.PI * 1.6, Math.PI * 0.6, true);
      ctx.closePath();
      ctx.fillStyle = '#d9a35b';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#8a5a22';
      ctx.stroke();
      ctx.fillStyle = '#5a3612';
      [[-6, -4], [4, 3], [-2, 7], [6, -6], [-8, 5]].forEach(([dx, dy]) => {
        ctx.beginPath();
        ctx.arc(cx + dx, cy + dy, 1.8, 0, Math.PI * 2);
        ctx.fill();
      });
      // tracker antenna
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - 2, cy - r);
      ctx.lineTo(cx - 5, cy - r - 8);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx - 5, cy - r - 9, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = '#ff5c7a';
      ctx.fill();
    }
  };

  const drawAd = (o: Obstacle, t: number) => {
    const flap = Math.sin(t * 18 + o.x * 0.05) * 6;
    // wings
    ctx.fillStyle = 'rgba(255,92,122,0.55)';
    ctx.beginPath();
    ctx.moveTo(o.x + 10, o.y + 6);
    ctx.lineTo(o.x - 4, o.y - 6 + flap);
    ctx.lineTo(o.x + 16, o.y + 2);
    ctx.moveTo(o.x + o.w - 10, o.y + 6);
    ctx.lineTo(o.x + o.w + 4, o.y - 6 + flap);
    ctx.lineTo(o.x + o.w - 16, o.y + 2);
    ctx.fill();
    // banner
    ctx.fillStyle = '#ff5c7a';
    ctx.beginPath();
    ctx.roundRect(o.x, o.y, o.w, o.h, 5);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 13px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('AD', o.x + o.w / 2, o.y + o.h / 2 + 1);
  };

  const draw = (t: number) => {
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
    const W = WORLD.width;
    const H = WORLD.height;
    const p = nightK;
    const ink = lerpColor(DAY.ink, NIGHT.ink, p);

    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, lerpColor(DAY.sky[0], NIGHT.sky[0], p));
    sky.addColorStop(1, lerpColor(DAY.sky[1], NIGHT.sky[1], p));
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    if (p > 0.01) {
      ctx.fillStyle = `rgba(255,255,255,${0.8 * p})`;
      for (const s of stars) {
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(W - 90, 46, 14, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(240,244,255,${p})`;
      ctx.fill();
    }

    // parallax hills
    const off = state.distance;
    ctx.fillStyle = p > 0.5 ? NIGHT.hill : DAY.hill;
    ctx.beginPath();
    ctx.moveTo(0, WORLD.groundY);
    for (let x = 0; x <= W; x += 10) {
      ctx.lineTo(x, WORLD.groundY - 26 - Math.sin((x + off * 0.15) / 90) * 14 - Math.sin((x + off * 0.15) / 37) * 5);
    }
    ctx.lineTo(W, WORLD.groundY);
    ctx.fill();

    // clouds
    ctx.fillStyle = p > 0.5 ? 'rgba(200,210,235,0.18)' : 'rgba(255,255,255,0.9)';
    for (const c of clouds) {
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, 26 * c.s, 9 * c.s, 0, 0, Math.PI * 2);
      ctx.ellipse(c.x + 14 * c.s, c.y - 6 * c.s, 16 * c.s, 9 * c.s, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // ground
    ctx.strokeStyle = lerpColor(DAY.ground, NIGHT.ground, p);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, WORLD.groundY + 0.5);
    ctx.lineTo(W, WORLD.groundY + 0.5);
    ctx.stroke();
    ctx.fillStyle = lerpColor(DAY.ground, NIGHT.ground, p);
    for (let i = 0; i < 26; i++) {
      const gx = ((i * 53 - off) % W + W) % W;
      ctx.fillRect(gx, WORLD.groundY + 6 + (i % 3) * 5, 3 + (i % 4) * 2, 1.5);
    }

    // obstacles
    for (const o of state.obstacles) {
      if (o.kind.startsWith('ad')) drawAd(o, t);
      else drawCookie(o, ink);
    }

    // player
    const h = playerHeight(state);
    const airborne = state.y < WORLD.groundY - h - 0.5;
    const eyeH = state.ducking ? h - 4 : h - 8;
    const squash = state.ducking ? 1.12 : 1;
    drawEye(PLAYER.x - (squash - 1) * 20, state.y, PLAYER.w * squash, eyeH, ink, t);
    if (!state.ducking) drawFeet(PLAYER.x, state.y + h, ink, t, state.status === 'running', airborne);

    // overlays
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (state.status === 'ready') {
      ctx.fillStyle = ink;
      ctx.font = '600 18px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('Press Space or tap to start', W / 2, 92);
      ctx.font = '13px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.globalAlpha = 0.7;
      ctx.fillText('Jump the tracker cookies · duck the flying ads', W / 2, 118);
      ctx.globalAlpha = 1;
    } else if (state.status === 'over') {
      ctx.fillStyle = ink;
      ctx.font = '700 22px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('TRACKED!', W / 2, 82);
      ctx.font = '13px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.globalAlpha = 0.75;
      ctx.fillText(`Score ${scoreOf(state)} · Space or tap to run again`, W / 2, 110);
      ctx.globalAlpha = 1;
    }
  };

  // ------------------------------------------------------------------ loop

  let last = performance.now();
  let raf = 0;
  const frame = (now: number) => {
    if (!isActive()) return; // page swapped the game out
    raf = requestAnimationFrame(frame);
    const dt = (now - last) / 1000;
    last = now;
    blinkT += dt;

    const before = state.status;
    const wasGrounded = state.vy === 0;
    state = step(state, dt, { jump: input.jump || jumpQueued, duck: input.duck });
    if (jumpQueued && state.vy < 0 && wasGrounded) blip('select');
    jumpQueued = false;

    if (state.status === 'running') {
      const sc = scoreOf(state);
      if (sc >= lastMilestone + 100) {
        lastMilestone = sc - (sc % 100);
        blip('deal');
      }
      // day/night flips every 700 points, blended smoothly
      const target = Math.floor(sc / 700) % 2;
      nightK += (target - nightK) * Math.min(1, dt * 1.5);
      clouds = clouds.map((c) => ({ ...c, x: c.x - state.speed * 0.08 * c.s * dt < -60 ? WORLD.width + 40 : c.x - state.speed * 0.08 * c.s * dt }));
    }
    if (before === 'running' && state.status === 'over') {
      overAt = now;
      blip('lose');
      const sc = scoreOf(state);
      if (sc > best) {
        best = sc;
        saveBest(best);
      }
      wrap.classList.add('dash-shake');
      window.setTimeout(() => wrap.classList.remove('dash-shake'), 300);
    }
    renderScores();
    draw(blinkT);
  };
  renderScores();
  raf = requestAnimationFrame(frame);
  document.addEventListener('visibilitychange', () => {
    last = performance.now(); // no giant dt after returning
  });
  void raf;
}
