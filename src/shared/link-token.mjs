// Link tokens that survive SMS.
//
// Beem sends texts in the GSM 03.38 default alphabet (encoding 0). In that alphabet the byte of "_" shows as "§" on the
// phone, so a base64url token with "_" in it arrives damaged and the link fails (about half of 43-character tokens hold
// at least one "_"; live test 2026-12-15). New tokens use letters and digits only, which every alphabet carries. Tokens
// already sent keep working: repairLinkToken turns the "§" back into "_" before a token is looked up.
import { randomBytes } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** 43 letters and digits ≈ 256 bits, the strength of the 32-byte base64url tokens they replace (same length too). */
export const LINK_TOKEN_LENGTH = 43;

/** A random link token of letters and digits only. Rejection sampling keeps every character equally likely. */
export function newLinkToken(length = LINK_TOKEN_LENGTH) {
  let out = '';
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248) out += ALPHABET[byte % 62]; // 248 = 4 × 62: higher bytes would favour the first characters
      if (out.length === length) break;
    }
  }
  return out;
}

/** A token as it came back from a link sent by SMS: "§" (raw or percent-encoded) was "_". Anything else is left as it is. */
export function repairLinkToken(token) {
  if (typeof token !== 'string') return token;
  return token.replace(/%C2%A7/gi, '_').replace(/§/g, '_');
}

// The GSM 03.38 default alphabet and its escape (extension) table: text made only of these characters is sent as 7-bit
// SMS and reaches the phone unchanged (an extension character takes two places of the 160).
const GSM7 = new Set([
  ...'@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
  ...'^{}\\[~]|€',
]);

/** "_" is in that alphabet, but through Beem it reaches the phone as "§" (seen live 2026-12-15), so it is unsafe too. */
const MANGLED_BY_BEEM = new Set(['_']);

/** Characters of `text` that an SMS would change or drop (an empty list means the text is safe to send). */
export const smsUnsafeCharacters = text => [...new Set([...String(text)].filter(c => !GSM7.has(c) || MANGLED_BY_BEEM.has(c)))];
