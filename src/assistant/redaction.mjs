// Flexi (AI-1) · what is taken out of a message before a provider or a log sees it, and what a log line may hold.
// Pure. The rule for logs is an allowlist: a diagnostic event is built from named fields only, so message text,
// tool results and session contents cannot reach it by accident.

const PATTERNS = [
  // A secret said out loud: "PIN yangu ni 4821", "otp: 993311", "password hunter2".
  { tag: 'secret', re: /\b(pin|otp|password|passcode|nenosiri|neno la siri|namba ya siri|msimbo)\b(\s*(yangu|yako|is|ni|ya|:|=|-))*\s*\S+/gi },
  { tag: 'token', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g },      // a JWT
  { tag: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { tag: 'phone', re: /(?:\+?255|0)[\s-]?[67]\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/g },                 // Tanzanian mobile
  { tag: 'number', re: /\b\d[\d\s-]{6,}\d\b/g },                                                // cards, NIDA, account numbers
];
const ASKED_FOR_SECRET = /\b(pin|otp|password|passcode|nenosiri|neno la siri|namba ya siri)\b/i;

/** → { text, redactions: ['phone', …] }. Each match becomes `[tag]`. */
export function redactText(input) {
  let text = String(input ?? '');
  const redactions = [];
  for (const { tag, re } of PATTERNS) {
    text = text.replace(re, (match) => {
      redactions.push(tag);
      // Keep the word that named the secret so intent matching still works; drop the value.
      if (tag === 'secret') return `${match.split(/\s+/)[0]} [secret]`;
      return `[${tag}]`;
    });
  }
  return { text, redactions: [...new Set(redactions)] };
}

/** True when the person typed (or named) a PIN, OTP or password: the answer then carries a "never share" notice. */
export const mentionsSecret = text => ASKED_FOR_SECRET.test(String(text ?? ''));

const EVENT_FIELDS = ['requestId', 'channel', 'audience', 'intent', 'outcome', 'fallbackReason', 'detectedLanguage',
  'responseLocale', 'provider', 'model', 'tools', 'toolsDenied', 'articleIds', 'redactions', 'latencyMs', 'tokensIn',
  'tokensOut', 'estimatedCostUsd', 'cardCount', 'contextReset'];
const SAFE_VALUE = /^[A-Za-z0-9_.:-]{0,80}$/;

/**
 * The only shape that is ever logged. Unknown keys are dropped; strings must look like codes (so free text cannot
 * ride along); arrays are lists of such codes. No message text, subject id, token, card or tool result.
 */
export function usageEvent(fields) {
  const event = {};
  for (const key of EVENT_FIELDS) {
    const value = fields?.[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'number' && Number.isFinite(value)) event[key] = value;
    else if (typeof value === 'boolean') event[key] = value;
    else if (typeof value === 'string' && SAFE_VALUE.test(value)) event[key] = value;
    else if (Array.isArray(value)) event[key] = value.filter(v => typeof v === 'string' && SAFE_VALUE.test(v)).slice(0, 10);
  }
  return event;
}
