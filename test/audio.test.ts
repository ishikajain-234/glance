import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRms, downsampleTo16k, encodeWav16k, isSpeechPresent } from '../src/shared/audio';
import { selectModelForTask } from '../src/main/ai';
import { routeVoiceTranscript } from '../src/main/voice';

test('VAD skips silence and detects speech cleanly', () => {
  const silence = new Float32Array(1600);
  assert.equal(computeRms(silence), 0);
  assert.equal(isSpeechPresent(silence), false);

  const tone = new Float32Array(1600).fill(0.15);
  assert.equal(isSpeechPresent(tone), true);
});

test('downsampleTo16k and encodeWav16k emit valid 16kHz mono WAV bytes', () => {
  const src48k = new Float32Array(4800).fill(0.5); // 0.1s at 48kHz
  const pcm16 = downsampleTo16k(src48k, 48000);
  assert.equal(pcm16.length, 1600); // 0.1s at 16kHz

  const wav = encodeWav16k(pcm16);
  assert.equal(wav.length, 44 + 1600 * 2);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
});

test('routeVoiceTranscript optimizes tokens by routing deterministic commands locally', () => {
  assert.equal(selectModelForTask('transcribe'), 'gemini-transcribe-1');
  assert.deepEqual(routeVoiceTranscript('Go back.'), { kind: 'browser', command: 'back' });
  assert.deepEqual(routeVoiceTranscript('Open Gmail!'), {
    kind: 'quick_open',
    url: 'https://mail.google.com',
  });
  assert.deepEqual(routeVoiceTranscript('Summarize this page'), { kind: 'summarize' });
  assert.deepEqual(routeVoiceTranscript('Ask what the pricing is'), {
    kind: 'ask',
    question: 'what the pricing is',
  });
  assert.deepEqual(routeVoiceTranscript('Find the cheapest Travel book'), {
    kind: 'agent',
    goal: 'Find the cheapest Travel book',
  });
});
