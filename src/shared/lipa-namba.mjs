// Paying FitFlex's own Lipa Namba by hand until AzamPay is live (LIPA_NAMBA_PAYMENTS; docs/lipa-namba-payments.md).
// Pure rules, no I/O: the details staff save in Settings, and reading the confirmation SMS a member pastes.
import { readPaymentQr } from './payment-qr.mjs';
import { normalizePaymentReference } from './manual-payment.mjs';

export const PROOF_KINDS = Object.freeze({ SMS: 'sms', RECEIPT: 'receipt', TRANSACTION_ID: 'transaction_id' });
export const SMS_MAX = 1000;
const LIMITS = Object.freeze({ accountName: 160, network: 60 });

/**
 * The `manualPayment` settings an admin saves; null clears them. → { value } | { error, field }
 *   lipaNamba required, 4 to 20 digits (spaces and dashes dropped) · accountName required, 2 to 160 characters
 *   network optional ("M-Pesa") · qr optional: the text of the Lipa Namba's own QR (TANQR), the lasting kind only
 */
export function validateLipaNambaSettings(input) {
  const bad = (field, extra = {}) => ({ error: 'manual_payment_invalid', field, ...extra });
  if (input === null) return { value: null };
  if (typeof input !== 'object' || Array.isArray(input)) return bad('manualPayment');
  const lipaNamba = ['string', 'number'].includes(typeof input.lipaNamba) ? String(input.lipaNamba).replace(/[\s-]/g, '') : '';
  if (!/^\d{4,20}$/.test(lipaNamba)) return bad('lipaNamba');
  const accountName = typeof input.accountName === 'string' ? input.accountName.trim() : '';
  if (accountName.length < 2 || accountName.length > LIMITS.accountName) return bad('accountName');
  if (input.network != null && (typeof input.network !== 'string' || input.network.trim().length > LIMITS.network)) return bad('network');
  let qr = null;
  if (input.qr != null && input.qr !== '') {
    const read = readPaymentQr(input.qr);
    if (!read.ok) return bad('qr', { reason: read.error });
    if (read.oneTime) return bad('qr', { reason: 'payment_qr_one_time' });
    qr = input.qr.trim();
  }
  return { value: { lipaNamba, accountName, network: input.network?.trim() || null, qr } };
}

/** Do the saved details hold what a member needs to pay? */
export const lipaNambaConfigured = s => Boolean(s?.lipaNamba && s?.accountName);

// ── the pasted SMS ─────────────────────────────────────────────────────────
// Each network words its message its own way, in Swahili or English, and changes it without notice. So nothing here
// depends on one template, and what it finds is only a help: staff look for the ID on the Lipa Namba's own statement.

const PHONE = /^(?:\+?255|0)[67]\d{8}$/;
const LABEL = 'trans(?:action)?\\s*(?:id|no|number)|txn\\s*(?:id|no)?|tid|(?:namba\\s+ya\\s+|utambulisho\\s+wa\\s+)?muamala(?:\\s+(?:no|na|namba|id))?'
  + '|(?:namba\\s+ya\\s+)?kumbukumbu(?:\\s+(?:no|na|namba))?|(?:namba\\s+ya\\s+)?risiti(?:\\s+(?:no|na|namba))?|receipt(?:\\s+(?:no|number))?|ref(?:erence)?(?:\\s+(?:no|number|id))?';
const LABELLED = new RegExp(`\\b(?:${LABEL})\\b[\\s.:#-]*([A-Z0-9][A-Z0-9._-]{5,39})`, 'gi');
/** An ID with no label: capitals and digits together, as M-Pesa opens its messages. */
const BARE = /(?<![A-Za-z0-9])(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{8,14}(?![A-Za-z0-9])/g;
const MONEY = /(?:T\s?Shs?|TZS)\.?\s*(\d[\d,]*)(?:\.\d{1,2})?|(\d[\d,]*)(?:\.\d{1,2})?\s*(?:T\s?Shs?|TZS)\b/i;

/** The member's own balance is none of FitFlex's business: it is taken out before anything is kept. */
export const withoutBalance = text => text.replace(/\b(?:salio|balance)\b[^\n]{0,60}?\d[\d,]*(?:\.\d{1,2})?(?:\s*(?:T\s?Shs?|TZS)\b)?/gi, '[…]');

/**
 * → { ok: true, text, reference, key, amountTzs } | { ok: false, error: 'sms_required' | 'sms_too_long' | 'sms_not_recognised' }
 * `reference` / `key` are null when no transaction ID was found but an amount was. `ignore` holds numbers that are never
 * the transaction (the Lipa Namba itself).
 */
export function readPaymentSms(raw, { ignore = [] } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, error: 'sms_required' };
  if (raw.length > SMS_MAX) return { ok: false, error: 'sms_too_long' };
  const text = withoutBalance(raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim());
  const skip = new Set(ignore.filter(Boolean).map(String));
  const usable = (candidate) => {
    const id = candidate.replace(/[._-]+$/, '');
    if (skip.has(id) || PHONE.test(id) || /^(?:TSHS?|TZS)\d+$/i.test(id)) return null;
    const read = normalizePaymentReference(id);
    return read.error ? null : read;
  };
  const bare = [...text.matchAll(BARE)].filter(m => usable(m[0]));
  const labelled = [...text.matchAll(LABELLED)].map(m => usable(m[1])).filter(Boolean);
  const opening = bare.find(m => m.index === 0);
  const found = (opening && usable(opening[0])) ?? labelled[0] ?? (bare[0] && usable(bare[0][0])) ?? null;
  const money = MONEY.exec(text);
  const amountTzs = money ? Number((money[1] ?? money[2]).replace(/,/g, '')) : null;
  if (!found && !amountTzs) return { ok: false, error: 'sms_not_recognised' };
  return { ok: true, text, reference: found?.reference ?? null, key: found?.key ?? null, amountTzs: Number.isSafeInteger(amountTzs) && amountTzs > 0 ? amountTzs : null };
}
