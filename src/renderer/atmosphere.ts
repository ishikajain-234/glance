/**
 * Atmospheres: live, fully local canvas wallpapers inspired by atmos.earth
 * (Ocean / Desert / Forest / Rain). Smooth crossfades between scenes,
 * ~30fps cap, paused when hidden, static frame under prefers-reduced-motion.
 */

export type AtmosphereId = 'ocean' | 'desert' | 'forest' | 'rain';

export interface AtmosphereDef {
  id: AtmosphereId;
  label: string;
  color: string;
}

export const ATMOSPHERES: readonly AtmosphereDef[] = [
  { id: 'ocean', label: 'Ocean', color: '#08192f' },
  { id: 'desert', label: 'Desert', color: '#877b6a' },
  { id: 'forest', label: 'Forest', color: '#465a33' },
  { id: 'rain', label: 'Rain', color: '#075476' },
];

const FADE_MS = 900;
const FRAME_MS = 1000 / 30;

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  r: number;
  phase: number;
}

interface Scene {
  id: AtmosphereId;
  particles: Particle[];
}

const easeInOut = (k: number) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
const rand = (a: number, b: number) => a + Math.random() * (b - a);

function makeParticles(id: AtmosphereId, w: number, h: number): Particle[] {
  const count = id === 'rain' ? 220 : id === 'ocean' ? 40 : id === 'desert' ? 90 : 70;
  const out: Particle[] = [];
  for (let i = 0; i < count; i++) {
    const z = rand(0.3, 1);
    out.push({
      x: rand(0, w),
      y: rand(0, h),
      z,
      vx: id === 'rain' ? -1.6 * z : id === 'desert' ? rand(0.4, 1.2) * z : rand(-0.15, 0.15),
      vy: id === 'rain' ? rand(14, 20) * z : id === 'desert' ? rand(-0.1, 0.1) : id === 'forest' ? rand(-0.25, -0.05) : rand(-0.2, -0.05),
      r: id === 'rain' ? rand(10, 22) * z : rand(0.6, 2.2) * z,
      phase: rand(0, Math.PI * 2),
    });
  }
  return out;
}

/** Pure helper (tested): blend two #rrggbb colours by k∈[0,1]. */
export function mixHex(a: string, b: string, k: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (shift: number) => {
    const x = (pa >> shift) & 255;
    const y = (pb >> shift) & 255;
    return Math.round(x + (y - x) * Math.min(1, Math.max(0, k)));
  };
  return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`;
}

export class AtmosphereRenderer {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private current: Scene | null = null;
  private previous: Scene | null = null;
  private fadeStart = 0;
  private raf = 0;
  private lastFrame = 0;
  private running = false;
  private readonly reduced: boolean;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    this.ctx = ctx;
    this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.resize();
    window.addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pause();
      else if (this.current) this.resume();
    });
  }

  private resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.floor(this.w * this.dpr);
    this.canvas.height = Math.floor(this.h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.current) this.current.particles = makeParticles(this.current.id, this.w, this.h);
    if (this.reduced && this.current) this.draw(performance.now());
  }

  /** Switch to an atmosphere with a smooth crossfade. */
  show(id: AtmosphereId): void {
    if (this.current?.id === id) return;
    this.previous = this.current;
    this.current = { id, particles: makeParticles(id, this.w, this.h) };
    this.fadeStart = performance.now();
    this.canvas.classList.add('visible');
    if (this.reduced) {
      this.previous = null;
      this.draw(performance.now());
      return;
    }
    this.resume();
  }

  /** Fade the canvas out entirely (when switching to a non-atmosphere wallpaper). */
  hide(): void {
    this.canvas.classList.remove('visible');
    window.setTimeout(() => {
      if (!this.canvas.classList.contains('visible')) {
        this.pause();
        this.current = null;
        this.previous = null;
      }
    }, FADE_MS);
  }

  private resume(): void {
    if (this.running || this.reduced) return;
    this.running = true;
    const loop = (t: number) => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      if (t - this.lastFrame < FRAME_MS) return;
      this.lastFrame = t;
      this.draw(t);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private pause(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private draw(t: number): void {
    if (!this.current) return;
    const k = this.previous ? easeInOut(Math.min(1, (t - this.fadeStart) / FADE_MS)) : 1;
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    if (this.previous && k < 1) {
      this.drawScene(this.previous, t, 1);
      ctx.globalAlpha = k;
      this.drawScene(this.current, t, k);
      ctx.globalAlpha = 1;
    } else {
      this.previous = null;
      this.drawScene(this.current, t, 1);
    }
  }

  private drawScene(scene: Scene, t: number, alpha: number): void {
    const def = ATMOSPHERES.find((a) => a.id === scene.id)!;
    const { ctx, w, h } = this;
    const s = t / 1000;

    // Base sky
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    if (scene.id === 'ocean') {
      sky.addColorStop(0, '#03101f');
      sky.addColorStop(0.55, def.color);
      sky.addColorStop(1, '#0c2c4d');
    } else if (scene.id === 'desert') {
      sky.addColorStop(0, '#c9b79a');
      sky.addColorStop(0.5, def.color);
      sky.addColorStop(1, '#4b3f33');
    } else if (scene.id === 'forest') {
      sky.addColorStop(0, '#1c2614');
      sky.addColorStop(0.45, def.color);
      sky.addColorStop(1, '#141c0e');
    } else {
      sky.addColorStop(0, '#031c2b');
      sky.addColorStop(0.5, def.color);
      sky.addColorStop(1, '#02131f');
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    if (scene.id === 'ocean') this.drawOcean(scene, s);
    else if (scene.id === 'desert') this.drawDesert(scene, s);
    else if (scene.id === 'forest') this.drawForest(scene, s);
    else this.drawRain(scene, s);

    // Soft vignette for legibility of the centred UI
    const vig = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.2, w / 2, h / 2, Math.max(w, h) * 0.75);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, `rgba(0,0,0,${0.45 * alpha})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
  }

  private drawOcean(scene: Scene, s: number): void {
    const { ctx, w, h } = this;
    const glow = ctx.createRadialGradient(w * 0.7, h * 0.18, 0, w * 0.7, h * 0.18, h * 0.55);
    glow.addColorStop(0, 'rgba(120,180,255,0.22)');
    glow.addColorStop(1, 'rgba(120,180,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    const layers = 4;
    for (let i = 0; i < layers; i++) {
      const baseY = h * (0.52 + i * 0.12);
      const amp = 10 + i * 7;
      const len = 260 + i * 120;
      const speed = 0.25 + i * 0.12;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w + 20; x += 16) {
        const y = baseY + Math.sin(x / len + s * speed + i) * amp + Math.sin(x / (len * 0.43) - s * speed * 1.7) * amp * 0.35;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = `rgba(${20 + i * 8}, ${60 + i * 18}, ${110 + i * 22}, ${0.18 + i * 0.07})`;
      ctx.fill();
    }
    for (const p of scene.particles) {
      p.y += p.vy;
      p.x += p.vx;
      if (p.y < h * 0.45) p.y = h;
      const tw = 0.4 + 0.6 * Math.abs(Math.sin(s * 1.5 + p.phase));
      ctx.fillStyle = `rgba(200,230,255,${0.35 * tw * p.z})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawDesert(scene: Scene, s: number): void {
    const { ctx, w, h } = this;
    const sun = ctx.createRadialGradient(w * 0.25, h * 0.28, 0, w * 0.25, h * 0.28, h * 0.6);
    sun.addColorStop(0, 'rgba(255,226,170,0.45)');
    sun.addColorStop(1, 'rgba(255,226,170,0)');
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, w, h);

    // Dunes with heat shimmer
    for (let i = 0; i < 3; i++) {
      const baseY = h * (0.62 + i * 0.12);
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w + 20; x += 18) {
        const shimmer = Math.sin(x / 40 + s * 2.2) * (1.2 - i * 0.3);
        const y = baseY + Math.sin(x / (420 + i * 160) + i * 1.7) * (34 - i * 6) + shimmer;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = ['rgba(150,126,98,0.55)', 'rgba(112,92,70,0.7)', 'rgba(74,60,46,0.85)'][i];
      ctx.fill();
    }
    for (const p of scene.particles) {
      p.x += p.vx;
      p.y += p.vy + Math.sin(s + p.phase) * 0.15;
      if (p.x > w + 5) p.x = -5;
      ctx.fillStyle = `rgba(255,235,200,${0.35 * p.z})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawForest(scene: Scene, s: number): void {
    const { ctx, w, h } = this;
    // Light shafts
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 5; i++) {
      const x = w * (0.15 + i * 0.18) + Math.sin(s * 0.2 + i) * 30;
      const a = 0.05 + 0.04 * Math.sin(s * 0.5 + i * 1.3);
      const g = ctx.createLinearGradient(x, 0, x - 220, h);
      g.addColorStop(0, `rgba(230,255,190,${a})`);
      g.addColorStop(1, 'rgba(230,255,190,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x - 30, 0);
      ctx.lineTo(x + 50, 0);
      ctx.lineTo(x - 160, h);
      ctx.lineTo(x - 320, h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    // Tree silhouettes
    ctx.fillStyle = 'rgba(12,18,8,0.55)';
    for (let i = 0; i < 9; i++) {
      const x = (i / 8) * w + Math.sin(i * 3.1) * 40;
      const tw = 18 + (i % 3) * 10;
      ctx.fillRect(x - tw / 2, 0, tw, h);
    }
    for (const p of scene.particles) {
      p.y += p.vy;
      p.x += Math.sin(s * 0.8 + p.phase) * 0.3;
      if (p.y < -5) p.y = h + 5;
      const tw = 0.5 + 0.5 * Math.sin(s * 2 + p.phase);
      ctx.fillStyle = `rgba(240,255,190,${0.5 * tw * p.z})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawRain(scene: Scene, s: number): void {
    const { ctx, w, h } = this;
    const flash = Math.max(0, Math.sin(s * 0.13) - 0.985) * 25;
    if (flash > 0) {
      ctx.fillStyle = `rgba(200,230,255,${flash * 0.25})`;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.lineCap = 'round';
    for (const p of scene.particles) {
      p.x += p.vx;
      p.y += p.vy;
      if (p.y > h) {
        p.y = rand(-40, 0);
        p.x = rand(0, w + 60);
      }
      ctx.strokeStyle = `rgba(190,225,245,${0.22 + 0.3 * p.z})`;
      ctx.lineWidth = 0.6 + p.z;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + p.vx * 2, p.y - p.r);
      ctx.stroke();
    }
    // Splashes
    ctx.fillStyle = 'rgba(190,225,245,0.25)';
    for (let i = 0; i < 12; i++) {
      const x = (Math.sin(i * 12.9898 + Math.floor(s * 6)) * 0.5 + 0.5) * w;
      ctx.beginPath();
      ctx.ellipse(x, h - 6, 6, 1.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
