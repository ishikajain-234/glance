import type { PageSnapshot } from './page-reader';

export interface AgentToolCall {
  name: string;
  args: Record<string, unknown>;
}

const RISKY_KEYWORDS =
  /\b(buy|purchase|checkout|pay|payment|place\s+order|order\s+now|delete|remove|destroy|confirm|submit|send|transfer|unsubscribe)\b/i;

/**
 * Pure helper: gates actions that spend money, mutate/delete accounts, or enter credentials.
 */
export function isRiskyAction(call: AgentToolCall, snap: PageSnapshot): string | null {
  if (call.name !== 'click' && call.name !== 'type') return null;

  const ref = typeof call.args.ref === 'number' ? call.args.ref : -1;
  const el = snap.elements.find((e) => e.ref === ref);
  if (!el) return null;

  if (call.name === 'type' && el.inputType === 'password') {
    return `Typing into password field "${el.name}"`;
  }

  if (RISKY_KEYWORDS.test(el.name)) {
    return `${call.name === 'click' ? 'Clicking' : 'Typing in'} sensitive element "${el.name}"`;
  }

  return null;
}
