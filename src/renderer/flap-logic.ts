/**
 * Pure split-flap helpers (no DOM) so they can be unit tested from Node.
 */

export const FLAP_CHARS = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.:-/·';

export interface TopSite {
  title: string;
  host: string;
  url: string;
  visitedAt: number;
}

/** Upper-cases and maps any unsupported character to a blank flap. */
export function normalizeChar(c: string): string {
  const up = (c || ' ').toUpperCase();
  return FLAP_CHARS.includes(up) ? up : ' ';
}

/**
 * Characters a flap passes through to get from `from` to `to` (wrapping around the drum),
 * excluding `from`, ending with `to`. Long journeys are trimmed to the last `maxSteps`
 * flips so the board always settles quickly.
 */
export function flipSequence(from: string, to: string, maxSteps = 8): string[] {
  const a = FLAP_CHARS.indexOf(normalizeChar(from));
  const b = FLAP_CHARS.indexOf(normalizeChar(to));
  if (a === b) return [];
  const seq: string[] = [];
  let i = a;
  while (i !== b) {
    i = (i + 1) % FLAP_CHARS.length;
    seq.push(FLAP_CHARS[i]);
  }
  return seq.length > maxSteps ? seq.slice(seq.length - maxSteps) : seq;
}

/** Board-friendly label: upper-case, strips scheme/www, trims and pads to exactly `len`. */
export function fitLabel(text: string, len: number): string {
  const clean = text
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .toUpperCase()
    .split('')
    .map(normalizeChar)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > len ? clean.slice(0, len) : clean.padEnd(len, ' ');
}

const DAY = 24 * 60 * 60 * 1000;

/** Departure remark from visit recency. */
export function remarkFor(visitedAt: number, now: number): 'BOARDING' | 'ON TIME' | 'DELAYED' {
  const age = now - visitedAt;
  if (age < DAY) return 'BOARDING';
  if (age < 7 * DAY) return 'ON TIME';
  return 'DELAYED';
}

/** Formats a 24h clock like `18:42`. */
export function clockText(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Formats a date like `TUE 29 DEC`. */
export function dateText(d: Date): string {
  const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  return `${days[d.getDay()]} ${String(d.getDate()).padStart(2, '0')} ${months[d.getMonth()]}`;
}

/** Parses and validates the `sites` query param passed by the main process. */
export function parseTopSites(raw: string | null, max = 6): TopSite[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (s): s is TopSite =>
          !!s &&
          typeof s.url === 'string' &&
          /^https?:\/\//i.test(s.url) &&
          typeof s.host === 'string' &&
          typeof s.title === 'string' &&
          typeof s.visitedAt === 'number'
      )
      .slice(0, max);
  } catch {
    return [];
  }
}
