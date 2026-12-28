/**
 * Pure local Voice Activity Detection (RMS loudness) helper for renderer audio capture.
 * Runs in WebAudio on the client with zero network calls or API keys.
 */
export function computeAudioRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples.length);
}

export function isSpeechRms(rms: number, threshold = 0.02): boolean {
  return rms >= threshold;
}
