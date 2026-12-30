/**
 * Time-of-day sky for the "Auto" New Tab gradient. Pure (no DOM) so it can be unit tested.
 * Colours blend continuously between keyframes as the clock moves.
 */

export type Rgba = [number, number, number, number];

export interface SkyFrame {
  hour: number;
  name: string;
  base: Rgba;
  glow: [Rgba, Rgba, Rgba];
}

export const SKY_FRAMES: readonly SkyFrame[] = [
  { hour: 0, name: 'Night', base: [7, 10, 20, 1], glow: [[60, 70, 160, 0.24], [30, 40, 90, 0.3], [120, 90, 200, 0.12]] },
  { hour: 5, name: 'Before dawn', base: [13, 16, 32, 1], glow: [[110, 80, 170, 0.26], [40, 60, 130, 0.3], [200, 110, 140, 0.16]] },
  { hour: 6.5, name: 'Dawn', base: [26, 20, 32, 1], glow: [[255, 140, 110, 0.3], [255, 190, 120, 0.22], [120, 110, 200, 0.2]] },
  { hour: 9, name: 'Morning', base: [19, 32, 46, 1], glow: [[110, 190, 255, 0.3], [160, 220, 255, 0.22], [255, 220, 150, 0.15]] },
  { hour: 13, name: 'Midday', base: [20, 37, 54, 1], glow: [[90, 180, 255, 0.34], [120, 230, 220, 0.22], [255, 255, 255, 0.08]] },
  { hour: 17, name: 'Golden hour', base: [34, 26, 26, 1], glow: [[255, 170, 80, 0.32], [255, 120, 90, 0.25], [140, 110, 200, 0.15]] },
  { hour: 19, name: 'Sunset', base: [28, 18, 34, 1], glow: [[255, 100, 120, 0.3], [180, 80, 200, 0.25], [255, 160, 90, 0.18]] },
  { hour: 21, name: 'Dusk', base: [14, 15, 34, 1], glow: [[90, 80, 200, 0.28], [50, 60, 140, 0.3], [200, 90, 160, 0.12]] },
];

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const smooth = (k: number) => k * k * (3 - 2 * k);

function mix(a: Rgba, b: Rgba, k: number): Rgba {
  return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k), lerp(a[3], b[3], k)];
}

/** Sky colours for a fractional hour in [0, 24). Wraps from Dusk back to Night smoothly. */
export function skyAt(hour: number): { name: string; base: Rgba; glow: [Rgba, Rgba, Rgba] } {
  const h = ((hour % 24) + 24) % 24;
  let i = SKY_FRAMES.length - 1;
  for (let j = 0; j < SKY_FRAMES.length; j++) if (SKY_FRAMES[j].hour <= h) i = j;
  const from = SKY_FRAMES[i];
  const to = SKY_FRAMES[(i + 1) % SKY_FRAMES.length];
  const span = (to.hour <= from.hour ? to.hour + 24 : to.hour) - from.hour;
  const k = smooth(Math.min(1, Math.max(0, (h - from.hour) / span)));
  return {
    name: k < 0.5 ? from.name : to.name,
    base: mix(from.base, to.base, k),
    glow: [mix(from.glow[0], to.glow[0], k), mix(from.glow[1], to.glow[1], k), mix(from.glow[2], to.glow[2], k)],
  };
}

export function rgbaCss(c: Rgba): string {
  return `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${c[3].toFixed(3)})`;
}

/** Fractional local hour for a Date, e.g. 18:30 → 18.5. */
export function hourOf(d: Date): number {
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
}
