// The payment QR a gym already has on its counter (GYM_PAYMENT_QR; docs/gym-payment-qr.md). Pure, no I/O.
//
// Tanzanian merchant QRs follow the Bank of Tanzania's TANQR Code Standard 2022, built on EMVCo merchant-presented QR: a
// string of <2-digit tag><2-digit length><value>, closed by a CRC (tag 63). Read here only to recognise whose QR it is:
//   01      '11' the same code for every payment (what hangs on a wall) · '12' made for one payment
//   02..51  the merchant's account with each network (26 is TIPS: domain, acquirer, merchant number)
//   54      an amount, present only when the code was made for one payment
//   59      the merchant's name · 62 extra data, of which 03 is the store label
// Nothing here pays, and FitFlex never keeps the scanned text: only a one-way key, the name and the last 4 digits.
import { createHash } from 'node:crypto';

const MAX_LENGTH = 512; // the EMVCo limit for this kind of code

/** CRC-16/CCITT-FALSE over UTF-8 bytes, as 4 upper-case hex digits (ISO/IEC 13239 as the standard asks). */
export function crc16(text) {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Tag → value, or null when the text is not a clean run of tags (a repeated tag included). */
function fields(text) {
  const out = new Map();
  for (let i = 0; i < text.length;) {
    const head = /^(\d{2})(\d{2})/.exec(text.slice(i, i + 4));
    if (!head) return null;
    const value = text.slice(i + 4, i + 4 + Number(head[2]));
    if (value.length !== Number(head[2]) || out.has(head[1])) return null;
    out.set(head[1], value);
    i += 4 + value.length;
  }
  return out;
}

/** Cheap test: does this look like a payment QR at all? (Every one opens with the payload format "000201".) */
export const looksLikePaymentQr = text => typeof text === 'string' && text.trim().startsWith('000201');

/**
 * → { ok: true, key, oneTime, merchantName, last4, acquirer } | { ok: false, error: 'not_payment_qr' | 'payment_qr_damaged' }
 * `key` says whose QR it is: every merchant account in it plus the store label, so two branches with their own store label
 * are told apart and the amount, the reference or the printed name can change without a new link. `acquirer` is TIPS' code for
 * the bank or mobile money company behind the QR, when that is the only network on it. No public list gives the codes' names.
 */
export function readPaymentQr(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!looksLikePaymentQr(text) || text.length > MAX_LENGTH) return { ok: false, error: 'not_payment_qr' };
  const all = fields(text);
  if (!all) return { ok: false, error: 'payment_qr_damaged' };
  if (!/^[0-9A-F]{4}$/i.test(all.get('63') ?? '') || !/6304.{4}$/.test(text)) return { ok: false, error: 'payment_qr_damaged' };
  if (crc16(text.slice(0, -4)) !== text.slice(-4).toUpperCase()) return { ok: false, error: 'payment_qr_damaged' };
  const accounts = [...all].filter(([tag]) => tag >= '02' && tag <= '51').map(([tag, value]) => `${tag}=${value}`).sort();
  if (!accounts.length) return { ok: false, error: 'not_payment_qr' };
  const store = fields(all.get('62') ?? '')?.get('03') ?? '';
  const tips = fields(all.get('26') ?? '');
  const acquirer = accounts.length === 1 ? tips?.get('01') ?? '' : '';
  const digits = (tips?.get('02') ?? accounts[0].split('=')[1]).replace(/\D/g, '');
  return {
    ok: true,
    key: createHash('sha256').update(JSON.stringify([accounts, store])).digest('hex'),
    oneTime: all.get('01') === '12' || all.has('54'),
    merchantName: (all.get('59') ?? '').trim().slice(0, 60) || null,
    last4: digits.slice(-4) || null,
    acquirer: /^\d{2,11}$/.test(acquirer) ? acquirer : null,
  };
}
