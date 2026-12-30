/**
 * Shared, fully local WebAudio sound engine for Glance local pages (New Tab, game, offline).
 * No network assets: every sound is synthesised from noise / oscillators.
 * Sound is OFF by default and persisted under `glance_sound`.
 */

export type AmbienceKind = 'ocean' | 'desert' | 'forest' | 'rain';
export type BlipKind = 'deal' | 'play' | 'win' | 'lose' | 'select';

const STORAGE_KEY = 'glance_sound';
const AMBIENCE_FADE_S = 1.2;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let enabled = readEnabled();
const listeners = new Set<(on: boolean) => void>();

interface AmbienceVoice {
  kind: AmbienceKind;
  gain: GainNode;
  stop: () => void;
}
let currentAmbience: AmbienceVoice | null = null;
let wantedAmbience: AmbienceKind | null = null;

function readEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

function ensureContext(): AudioContext | null {
  if (!enabled) return null;
  if (!ctx) {
    try {
      ctx = new AudioContext();
      master = ctx.createGain();
      master.gain.value = 0.55;
      master.connect(ctx.destination);
    } catch {
      ctx = null;
      return null;
    }
  }
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  return ctx;
}

export function isSoundOn(): boolean {
  return enabled;
}

export function onSoundChange(fn: (on: boolean) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setSoundOn(on: boolean): void {
  enabled = on;
  try {
    localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off');
  } catch {
    // ignore storage errors
  }
  if (on) {
    ensureContext();
    if (wantedAmbience) startAmbience(wantedAmbience);
  } else {
    fadeOutAmbience();
    if (ctx) {
      const c = ctx;
      setTimeout(() => {
        if (!enabled) void c.suspend().catch(() => {});
      }, AMBIENCE_FADE_S * 1000 + 100);
    }
  }
  listeners.forEach((fn) => fn(on));
}

export function toggleSound(): boolean {
  setSoundOn(!enabled);
  return enabled;
}

/** Creates a looping noise buffer. colour: white / pink / brown. */
function noiseBuffer(c: AudioContext, colour: 'white' | 'pink' | 'brown', seconds = 4): AudioBuffer {
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      if (colour === 'white') {
        data[i] = white * 0.5;
      } else if (colour === 'pink') {
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.969 * b2 + white * 0.153852;
        b3 = 0.8665 * b3 + white * 0.3104856;
        b4 = 0.55 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.016898;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
        b6 = white * 0.115926;
      } else {
        last = (last + 0.02 * white) / 1.02;
        data[i] = last * 3.5;
      }
    }
  }
  return buf;
}

function loopSource(c: AudioContext, buf: AudioBuffer): AudioBufferSourceNode {
  const src = c.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  return src;
}

function lfo(c: AudioContext, freq: number, depth: number, target: AudioParam): OscillatorNode {
  const osc = c.createOscillator();
  osc.frequency.value = freq;
  const g = c.createGain();
  g.gain.value = depth;
  osc.connect(g).connect(target);
  osc.start();
  return osc;
}

function buildAmbience(c: AudioContext, kind: AmbienceKind, out: GainNode): () => void {
  const nodes: AudioScheduledSourceNode[] = [];
  const timers: number[] = [];

  if (kind === 'ocean') {
    const src = loopSource(c, noiseBuffer(c, 'brown', 6));
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 500;
    const swell = c.createGain();
    swell.gain.value = 0.55;
    src.connect(lp).connect(swell).connect(out);
    nodes.push(src, lfo(c, 0.09, 260, lp.frequency), lfo(c, 0.11, 0.35, swell.gain));
    src.start();
  } else if (kind === 'desert') {
    const src = loopSource(c, noiseBuffer(c, 'pink', 5));
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 700;
    bp.Q.value = 0.9;
    const g = c.createGain();
    g.gain.value = 0.45;
    src.connect(bp).connect(g).connect(out);
    nodes.push(src, lfo(c, 0.05, 380, bp.frequency), lfo(c, 0.07, 0.25, g.gain));
    src.start();
  } else if (kind === 'forest') {
    const src = loopSource(c, noiseBuffer(c, 'pink', 5));
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1400;
    const g = c.createGain();
    g.gain.value = 0.22;
    src.connect(lp).connect(g).connect(out);
    nodes.push(src, lfo(c, 0.06, 0.08, g.gain));
    src.start();
    // Occasional soft bird chirps
    const chirp = () => {
      const t = c.currentTime;
      const osc = c.createOscillator();
      const eg = c.createGain();
      const base = 2200 + Math.random() * 1600;
      osc.frequency.setValueAtTime(base, t);
      osc.frequency.exponentialRampToValueAtTime(base * 1.35, t + 0.08);
      osc.frequency.exponentialRampToValueAtTime(base * 0.9, t + 0.16);
      eg.gain.setValueAtTime(0, t);
      eg.gain.linearRampToValueAtTime(0.05, t + 0.02);
      eg.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      osc.connect(eg).connect(out);
      osc.start(t);
      osc.stop(t + 0.2);
      timers.push(window.setTimeout(chirp, 1800 + Math.random() * 5200));
    };
    timers.push(window.setTimeout(chirp, 1200));
  } else {
    const src = loopSource(c, noiseBuffer(c, 'white', 4));
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 900;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 7000;
    const g = c.createGain();
    g.gain.value = 0.32;
    src.connect(hp).connect(lp).connect(g).connect(out);
    nodes.push(src, lfo(c, 0.13, 0.06, g.gain));
    src.start();
    const rumble = loopSource(c, noiseBuffer(c, 'brown', 6));
    const rg = c.createGain();
    rg.gain.value = 0.18;
    rumble.connect(rg).connect(out);
    rumble.start();
    nodes.push(rumble);
  }

  return () => {
    timers.forEach((t) => clearTimeout(t));
    nodes.forEach((n) => {
      try {
        n.stop();
      } catch {
        // already stopped
      }
    });
  };
}

function fadeOutAmbience(): void {
  if (!currentAmbience || !ctx) return;
  const voice = currentAmbience;
  currentAmbience = null;
  const t = ctx.currentTime;
  voice.gain.gain.cancelScheduledValues(t);
  voice.gain.gain.setValueAtTime(voice.gain.gain.value, t);
  voice.gain.gain.linearRampToValueAtTime(0, t + AMBIENCE_FADE_S);
  setTimeout(() => voice.stop(), AMBIENCE_FADE_S * 1000 + 80);
}

function startAmbience(kind: AmbienceKind): void {
  const c = ensureContext();
  if (!c || !master) return;
  if (currentAmbience?.kind === kind) return;
  fadeOutAmbience();
  const gain = c.createGain();
  gain.gain.value = 0;
  gain.connect(master);
  const stop = buildAmbience(c, kind, gain);
  const t = c.currentTime;
  gain.gain.linearRampToValueAtTime(1, t + AMBIENCE_FADE_S);
  currentAmbience = { kind, gain, stop };
}

/** Sets the wanted ambience (or null for silence). Crossfades when sound is on. */
export function setAmbience(kind: AmbienceKind | null): void {
  wantedAmbience = kind;
  if (!enabled) return;
  if (kind) startAmbience(kind);
  else fadeOutAmbience();
}

/** Short mechanical split-flap clack. */
export function clack(volume = 0.12): void {
  const c = ensureContext();
  if (!c || !master) return;
  const t = c.currentTime;
  const len = Math.floor(c.sampleRate * 0.018);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
  const src = c.createBufferSource();
  src.buffer = buf;
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 2400 + Math.random() * 900;
  bp.Q.value = 1.4;
  const g = c.createGain();
  g.gain.value = volume;
  src.connect(bp).connect(g).connect(master);
  src.start(t);
}

/** Small UI/game blips. */
export function blip(kind: BlipKind): void {
  const c = ensureContext();
  if (!c || !master) return;
  const t = c.currentTime;
  const notes: Record<BlipKind, number[]> = {
    deal: [520],
    select: [660],
    play: [440, 660],
    win: [523, 659, 784, 1047],
    lose: [392, 330, 262],
  };
  notes[kind].forEach((freq, i) => {
    const osc = c.createOscillator();
    osc.type = kind === 'deal' ? 'triangle' : 'sine';
    const g = c.createGain();
    const start = t + i * 0.09;
    osc.frequency.setValueAtTime(freq, start);
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(0.12, start + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
    osc.connect(g).connect(master!);
    osc.start(start);
    osc.stop(start + 0.18);
  });
}
