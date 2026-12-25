import { resolveQuickNavigation } from './agent';

export type VoiceAction =
  | { kind: 'browser'; command: 'back' | 'forward' | 'reload' | 'new_tab' | 'private_tab' | 'close_tab' | 'stop_agent' }
  | { kind: 'quick_open'; url: string }
  | { kind: 'summarize' }
  | { kind: 'ask'; question: string }
  | { kind: 'agent'; goal: string };

/**
 * Pure intent router for Voice Agent transcripts.
 * Handles navigation and browser controls deterministically (0 LLM tokens!)
 * and delegates only reasoning tasks to the appropriate Gemini model.
 */
export function routeVoiceTranscript(transcript: string): VoiceAction {
  const clean = transcript.trim().replace(/[.!?]+$/, '');
  const lower = clean.toLowerCase();

  if (/^(?:go\s+)?back$/.test(lower)) return { kind: 'browser', command: 'back' };
  if (/^(?:go\s+)?forward$/.test(lower)) return { kind: 'browser', command: 'forward' };
  if (/^(?:reload|refresh)(?:\s+(?:this\s+)?(?:page|tab))?$/.test(lower)) {
    return { kind: 'browser', command: 'reload' };
  }
  if (/^(?:open\s+)?new\s+tab$/.test(lower)) return { kind: 'browser', command: 'new_tab' };
  if (/^(?:open\s+)?(?:new\s+)?private\s+tab$/.test(lower)) {
    return { kind: 'browser', command: 'private_tab' };
  }
  if (/^close\s+(?:this\s+)?tab$/.test(lower)) return { kind: 'browser', command: 'close_tab' };
  if (/^stop(?:\s+(?:the\s+)?agent)?$/.test(lower)) {
    return { kind: 'browser', command: 'stop_agent' };
  }

  const quick = resolveQuickNavigation(clean);
  if (quick?.onlyOpen) {
    return { kind: 'quick_open', url: quick.url };
  }

  if (/^summarize(?:\s+(?:this\s+)?page)?$/.test(lower)) {
    return { kind: 'summarize' };
  }

  const askMatch = clean.match(/^(?:ask|explain|what\s+does\s+this\s+page\s+say(?:\s+about)?)\s+(.+)$/i);
  if (askMatch) {
    return { kind: 'ask', question: askMatch[1].trim() };
  }

  return { kind: 'agent', goal: clean };
}
