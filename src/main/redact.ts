/**
 * Pure PII redaction run before any page text leaves the device to an external LLM.
 */

export interface RedactionResult {
  text: string;
  counts: {
    emails: number;
    phones: number;
    cards: number;
  };
}

/**
 * Standard Luhn checksum so normal numbers (dates, prices, IDs) are not misclassified as cards.
 */
export function passesLuhn(digits: string): boolean {
  let sum = 0;
  let doubleIt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (doubleIt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleIt = !doubleIt;
  }
  return sum % 10 === 0;
}

export function redactPii(input: string): RedactionResult {
  const counts = { emails: 0, phones: 0, cards: 0 };

  // 1. Emails
  let text = input.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, () => {
    counts.emails += 1;
    return '[EMAIL]';
  });

  // 2. Card numbers (13-19 digits, optionally grouped by spaces or dashes) that pass Luhn
  text = text.replace(/\b(?:\d[ -]*?){13,19}\b/g, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      counts.cards += 1;
      return '[CARD]';
    }
    return match;
  });

  // 3. Phone numbers (international or local >= 10 digits with separators)
  text = text.replace(/(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]?\d{4}\b/g, () => {
    counts.phones += 1;
    return '[PHONE]';
  });

  return { text, counts };
}
