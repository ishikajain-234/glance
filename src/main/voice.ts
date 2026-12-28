import { execFile, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebContents } from 'electron';
import type { VoiceStatus } from '../shared/types';
import { type SearchEngine, toUrl } from '../shared/url';

export type VoiceIntent =
  | { kind: 'stop_speaking' }
  | { kind: 'new_tab'; mode: 'normal' | 'private' }
  | { kind: 'close_tab' }
  | { kind: 'nav_back' }
  | { kind: 'nav_forward' }
  | { kind: 'reload' }
  | { kind: 'scroll'; direction: 'up' | 'down' }
  | { kind: 'seo' }
  | { kind: 'captions'; enabled: boolean }
  | { kind: 'open'; url: string }
  | { kind: 'summarize'; speak: boolean }
  | { kind: 'agent'; goal: string }
  | { kind: 'ask'; question: string };

/**
 * Pure helper: strips Markdown syntax so macOS `/usr/bin/say` reads natural prose.
 */
export function stripMarkdownForSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' code snippet omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>-]{1,3}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1200);
}

/**
 * Pure zero-token router: handles deterministic voice browser commands locally before hitting any LLM.
 */
export function parseVoiceCommand(
  rawTranscript: string,
  searchEngine: SearchEngine = 'google'
): VoiceIntent {
  const clean = rawTranscript.trim();
  const lower = clean.toLowerCase().replace(/[.!?]+$/, '').trim();

  if (/^(stop speaking|stop talking|quiet|shut up|mute|silence)$/.test(lower)) {
    return { kind: 'stop_speaking' };
  }
  if (/^(new private tab|open private tab|incognito tab)$/.test(lower)) {
    return { kind: 'new_tab', mode: 'private' };
  }
  if (/^(new tab|open new tab)$/.test(lower)) {
    return { kind: 'new_tab', mode: 'normal' };
  }
  if (/^(close tab|close this tab)$/.test(lower)) {
    return { kind: 'close_tab' };
  }
  if (/^(go back|back|previous page)$/.test(lower)) {
    return { kind: 'nav_back' };
  }
  if (/^(go forward|forward|next page)$/.test(lower)) {
    return { kind: 'nav_forward' };
  }
  if (/^(reload|refresh|reload page|refresh page)$/.test(lower)) {
    return { kind: 'reload' };
  }
  if (/^(scroll down|page down)$/.test(lower)) {
    return { kind: 'scroll', direction: 'down' };
  }
  if (/^(scroll up|page up)$/.test(lower)) {
    return { kind: 'scroll', direction: 'up' };
  }
  if (/^(check seo|seo audit|run seo|audit seo)$/.test(lower)) {
    return { kind: 'seo' };
  }
  if (/^(turn on captions|start captions|live captions on|enable captions)$/.test(lower)) {
    return { kind: 'captions', enabled: true };
  }
  if (/^(turn off captions|stop captions|live captions off|disable captions)$/.test(lower)) {
    return { kind: 'captions', enabled: false };
  }
  if (/^(summarize|summarize page|summarize this page|read page|read this page|read aloud)$/.test(lower)) {
    return { kind: 'summarize', speak: true };
  }

  const navMatch = clean.match(/^(?:open|go\s+to|visit|navigate\s+to)\s+(.+)$/i);
  if (navMatch) {
    const target = navMatch[1].trim().replace(/[.!?]+$/, '');
    const shortcuts: Record<string, string> = {
      gmail: 'https://mail.google.com',
      youtube: 'https://www.youtube.com',
      github: 'https://github.com',
      google: 'https://www.google.com',
      wikipedia: 'https://en.wikipedia.org',
    };
    const known = shortcuts[target.toLowerCase()];
    if (known) return { kind: 'open', url: known };
    if (/^[\w-]+(\.[\w-]+)+/.test(target) || /^https?:\/\//i.test(target)) {
      return { kind: 'open', url: toUrl(target, searchEngine) };
    }
    if (!/\s/.test(target)) {
      return { kind: 'open', url: `https://${target}.com` };
    }
    return { kind: 'open', url: toUrl(target, searchEngine) };
  }

  const searchMatch = clean.match(/^(?:search(?:\s+for)?|look\s+up|google)\s+(.+)$/i);
  if (searchMatch) {
    return { kind: 'open', url: toUrl(searchMatch[1].trim(), searchEngine) };
  }

  if (/^(?:click|fill|type|buy|find on page|book|order|log in)\b/i.test(lower)) {
    return { kind: 'agent', goal: clean };
  }

  return { kind: 'ask', question: clean };
}

/**
 * Self-contained DOM script extracting active HTML5/YouTube captions without any API key.
 */
export function collectLiveCaptionInDom(): string {
  // 1. YouTube player active subtitle segments
  const ytSegments = Array.from(
    document.querySelectorAll<HTMLElement>('.ytp-caption-segment')
  )
    .map((s) => (s.textContent || '').trim())
    .filter(Boolean);
  if (ytSegments.length > 0) {
    return ytSegments.join(' ').replace(/\s+/g, ' ').trim();
  }

  // 2. Standard HTML5 <video>/<audio> TextTrack active cues
  for (const media of Array.from(document.querySelectorAll<HTMLMediaElement>('video, audio'))) {
    const tracks = media.textTracks;
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if ((t.kind === 'captions' || t.kind === 'subtitles') && t.activeCues && t.activeCues.length > 0) {
        const lines: string[] = [];
        for (let c = 0; c < t.activeCues.length; c++) {
          const cue = t.activeCues[c] as VTTCue;
          if (cue?.text) lines.push(cue.text.replace(/<[^>]+>/g, '').trim());
        }
        const joined = lines.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        if (joined) return joined;
      }
    }
  }

  return '';
}

function findWhisperBinary(): string | null {
  for (const bin of ['whisper-cli', '/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli', 'whisper']) {
    try {
      const out = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (out) return out;
    } catch {
      // keep searching
    }
  }
  return null;
}

function findWhisperModel(): string | null {
  const modelDir = path.join(os.homedir(), '.glance', 'models');
  for (const name of ['ggml-tiny.en.bin', 'ggml-base.en.bin', 'ggml-small.en.bin', 'ggml-tiny.bin']) {
    const p = path.join(modelDir, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export class VoiceController {
  private sayProc: ChildProcess | null = null;
  private readonly whisperBin: string | null;
  private readonly whisperModel: string | null;
  private captionsOn = false;
  private captionTimer: NodeJS.Timeout | null = null;
  private lastCaption = '';
  private lastResponse = '';
  private readonly captionHistory: string[] = [];

  constructor(private readonly onChanged: () => void) {
    this.whisperBin = findWhisperBinary();
    this.whisperModel = findWhisperModel();
  }

  getStatus(): VoiceStatus {
    return {
      isSpeaking: this.sayProc !== null,
      whisperAvailable: this.whisperBin !== null && this.whisperModel !== null,
      captionsOn: this.captionsOn,
      lastCaption: this.lastCaption,
      lastResponse: this.lastResponse,
    };
  }

  getCaptionTranscript(): string {
    return this.captionHistory.join('\n');
  }

  setLastResponse(text: string): void {
    this.lastResponse = text;
    this.onChanged();
  }

  speak(text: string): void {
    const clean = stripMarkdownForSpeech(text);
    if (!clean) return;
    this.stopSpeaking();

    try {
      const child = execFile('/usr/bin/say', ['-r', '195', clean], () => {
        if (this.sayProc === child) {
          this.sayProc = null;
          this.onChanged();
        }
      });
      this.sayProc = child;
      this.onChanged();
    } catch {
      this.sayProc = null;
    }
  }

  stopSpeaking(): void {
    if (this.sayProc) {
      this.sayProc.kill('SIGTERM');
      this.sayProc = null;
      this.onChanged();
    }
  }

  setCaptionsEnabled(enabled: boolean, getActiveWc: () => WebContents | null): void {
    this.captionsOn = enabled;
    if (this.captionTimer) {
      clearInterval(this.captionTimer);
      this.captionTimer = null;
    }
    if (!enabled) {
      this.lastCaption = '';
      this.onChanged();
      return;
    }

    this.onChanged();
    this.captionTimer = setInterval(() => {
      const wc = getActiveWc();
      if (!wc || wc.isDestroyed()) return;
      void wc
        .executeJavaScript(`(${collectLiveCaptionInDom.toString()})()`)
        .then((raw: unknown) => {
          const line = typeof raw === 'string' ? raw.trim() : '';
          if (line && line !== this.lastCaption) {
            this.lastCaption = line;
            if (this.captionHistory[this.captionHistory.length - 1] !== line) {
              this.captionHistory.push(line);
              if (this.captionHistory.length > 40) this.captionHistory.shift();
            }
            this.onChanged();
          }
        })
        .catch(() => {
          // ignore cross-frame / loading errors
        });
    }, 450);
  }

  async transcribeWavLocal(wavBytes: Uint8Array): Promise<string> {
    if (!this.whisperBin || !this.whisperModel) {
      throw new Error(
        'Offline whisper-cli or model (~/.glance/models/ggml-tiny.en.bin) not found. Type or use macOS Dictation.'
      );
    }
    const tmpFile = path.join(os.tmpdir(), `glance-voice-${Date.now()}.wav`);
    fs.writeFileSync(tmpFile, wavBytes);
    try {
      const text = await new Promise<string>((resolve, reject) => {
        execFile(
          this.whisperBin!,
          ['-m', this.whisperModel!, '--no-timestamps', '-nt', '-f', tmpFile],
          { timeout: 15000 },
          (err, stdout) => {
            if (err) reject(err);
            else resolve(stdout.replace(/\[BLANK_AUDIO\]/gi, '').trim());
          }
        );
      });
      return text;
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        // ignore cleanup
      }
    }
  }

  stopAll(): void {
    this.stopSpeaking();
    if (this.captionTimer) {
      clearInterval(this.captionTimer);
      this.captionTimer = null;
    }
  }
}
