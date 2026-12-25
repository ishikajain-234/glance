import {
  bytesToBase64,
  downsampleTo16k,
  encodeWav16k,
  isSpeechPresent,
} from '../shared/audio.js';

function mergeChunks(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Captures active tab audio via `getDisplayMedia` (routed by main.ts to the active tab's WebFrameMain)
 * and only emits compact 16kHz WAV chunks when client-side VAD detects speech.
 */
export class TabCaptionSession {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private timer: number | null = null;
  private buffers: Float32Array[] = [];
  private active = false;

  constructor(
    private readonly onChunk: (wavBase64: string) => Promise<void>,
    private readonly onSilentSkipped: () => void,
    private readonly onError: (msg: string) => void
  ) {}

  async start(): Promise<void> {
    if (this.active) return;
    this.stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    for (const vt of this.stream.getVideoTracks()) vt.stop();

    if (this.stream.getAudioTracks().length === 0) {
      this.stop();
      throw new Error('No audio track found on the active tab.');
    }

    this.ctx = new AudioContext();
    await this.ctx.resume();
    const source = this.ctx.createMediaStreamSource(this.stream);
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
    const silent = this.ctx.createGain();
    silent.gain.value = 0; // Keep ScriptProcessor active without echoing audio back to speakers
    this.processor.onaudioprocess = (ev) => {
      if (!this.active) return;
      this.buffers.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
    };
    source.connect(this.processor);
    this.processor.connect(silent);
    silent.connect(this.ctx.destination);
    this.active = true;

    this.timer = window.setInterval(() => {
      void this.flush();
    }, 3500);
  }

  private async flush(): Promise<void> {
    if (!this.active || !this.ctx || this.buffers.length === 0) return;
    const chunks = this.buffers;
    this.buffers = [];
    const merged = mergeChunks(chunks);

    // Token optimization: skip silent chunks locally before touching Gemini
    if (!isSpeechPresent(merged, 0.008)) {
      this.onSilentSkipped();
      return;
    }

    const pcm16 = downsampleTo16k(merged, this.ctx.sampleRate);
    const wav = encodeWav16k(pcm16);
    try {
      await this.onChunk(bytesToBase64(wav));
    } catch (err) {
      this.onError(err instanceof Error ? err.message : String(err));
    }
  }

  stop(): void {
    this.active = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.processor?.disconnect();
    this.processor = null;
    void this.ctx?.close();
    this.ctx = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.buffers = [];
  }
}

/**
 * Captures microphone audio for the Voice Agent with local VAD auto-stop on ~1.2s silence.
 * If no speech occurred, stops cleanly with 0 tokens spent.
 */
export class MicVoiceRecorder {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private buffers: Float32Array[] = [];
  private heardSpeech = false;
  private lastSpeechAt = 0;
  private recording = false;

  constructor(
    private readonly onResult: (wavBase64: string | null) => void,
    private readonly onError: (msg: string) => void
  ) {}

  isRecording(): boolean {
    return this.recording;
  }

  async start(): Promise<void> {
    if (this.recording) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.ctx = new AudioContext();
      await this.ctx.resume();
      const source = this.ctx.createMediaStreamSource(this.stream);
      this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
      const silent = this.ctx.createGain();
      silent.gain.value = 0;
      this.buffers = [];
      this.heardSpeech = false;
      this.lastSpeechAt = Date.now();
      this.recording = true;

      this.processor.onaudioprocess = (ev) => {
        if (!this.recording) return;
        const copy = new Float32Array(ev.inputBuffer.getChannelData(0));
        this.buffers.push(copy);

        if (isSpeechPresent(copy, 0.014)) {
          this.heardSpeech = true;
          this.lastSpeechAt = Date.now();
        } else if (this.heardSpeech && Date.now() - this.lastSpeechAt > 1200) {
          this.finish();
        }
      };

      source.connect(this.processor);
      this.processor.connect(silent);
      silent.connect(this.ctx.destination);
    } catch (err) {
      this.cleanup();
      this.onError(err instanceof Error ? err.message : String(err));
    }
  }

  finish(): void {
    if (!this.recording) return;
    const sampleRate = this.ctx?.sampleRate ?? 48000;
    const heard = this.heardSpeech;
    const chunks = this.buffers;
    this.cleanup();

    if (!heard || chunks.length === 0) {
      this.onResult(null);
      return;
    }

    const merged = mergeChunks(chunks);
    const wav = encodeWav16k(downsampleTo16k(merged, sampleRate));
    this.onResult(bytesToBase64(wav));
  }

  private cleanup(): void {
    this.recording = false;
    this.processor?.disconnect();
    this.processor = null;
    void this.ctx?.close();
    this.ctx = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.buffers = [];
  }
}
