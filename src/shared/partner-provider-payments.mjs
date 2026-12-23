// Partner monetisation · P5c: partner invoice payment through AzamPay (SANDBOX only). Rules shared by the service, the routes
// and the specs. Owner decisions P5C-1..P5C-5 (2026-12-23); design in docs/plans/partner-monetisation/p5c-reconciliation-and-design-2026-12-23.md.
import { randomBytes } from 'node:crypto';

/** Every state of an attempt (Instruction 2 §2). Moves forward only (database trigger partner_attempt_guard). */
export const ATTEMPT_STATUSES = Object.freeze(['created', 'initiating', 'pending_provider', 'verification_pending', 'verified', 'allocated', 'paid_unapplied',
  'failed', 'cancelled', 'expired', 'reconciliation_required', 'reversed']);
/** At most one of these per invoice (unique index): no silent second payment. */
export const LIVE_ATTEMPT_STATUSES = Object.freeze(['created', 'initiating', 'pending_provider', 'verification_pending', 'verified']);
/** Closed without money. A later SIGNED success is still accepted (a timeout is not a failure); after a reported failure it is held. */
export const CLOSED_NO_MONEY = Object.freeze(['failed', 'expired', 'cancelled']);
export const PROVIDER_CASE_KINDS = Object.freeze(['amount_mismatch', 'second_success', 'reference_conflict', 'allocation_retries_exhausted', 'success_after_failure', 'success_for_closed_attempt', 'unreadable_success',
  // P5c.1 §3: a signed success whose amount AzamPay does not attest (default until written provider confirmation).
  'amount_not_attested',
  // P5c.1 §5: no definitive answer by the deadline. Funds may still have been collected: blocks new checkout until a signed
  // callback arrives (superseded) or two people confirm, with evidence, that money arrived (allocate) or did not (no_funds).
  'outcome_unknown']);
/** Two-person resolutions. 'superseded' is not one: the system closes an outcome_unknown case when a signed callback arrives. */
export const PROVIDER_CASE_RESOLUTIONS = Object.freeze(['allocate', 'no_funds']);
export const SYSTEM_CASE_RESOLUTION = 'superseded';

/**
 * P5c.1 §6: checkout rate limits (owner's initial test defaults, 2026-12-23). AzamPay documents no rate limit for MNO checkout
 * (developer docs read 2026-12-23), so these are FitFlex limits. Each may be overridden by an environment setting of the same
 * name prefixed PARTNER_CHECKOUT_LIMIT_ (positive integers only; anything else keeps the default).
 */
export const CHECKOUT_LIMIT_DEFAULTS = Object.freeze({
  ACCOUNT_PER_HOUR: 5, INVOICE_PER_HOUR: 3, DESTINATION_PER_HOUR: 5, ACCOUNT_PER_DAY: 20, FAILURE_COOLDOWN_SECONDS: 60,
});
export function checkoutLimits(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(CHECKOUT_LIMIT_DEFAULTS)) {
    const raw = env[`PARTNER_CHECKOUT_LIMIT_${k}`];
    const x = raw == null || raw === '' ? NaN : Number(raw);
    out[k] = Number.isInteger(x) && x > 0 && x <= 100_000 ? x : v;
  }
  return out;
}

/** ASSUMPTION A-4 (the member flow's PROMPT_TTL_MS): an MNO prompt is answered within 10 minutes. */
export const PROMPT_WAIT_MS = 10 * 60_000;
/** The recovery job retries a recorded verification this many times before it becomes a two-person case. */
export const MAX_ALLOCATION_TRIES = 5;
/** A verification older than this with no allocation is picked up by the recovery job. */
export const ALLOCATION_RETRY_AFTER_MS = 60_000;
/** AzamPay MNO checkout accepts amounts up to 5,000,000 (developer docs, checked 2026-12-23). */
export const PROVIDER_MAX_AMOUNT_TZS = 5_000_000;
/** An open case older than this is reported as stale. */
export const STALE_CASE_MS = 24 * 3_600_000;

/** The system identities that verify and decide an automated notice (P5C-1). Never a person, never the payer. */
export const SYSTEM_VERIFIER = 'system:azampay-verifier';
export const SYSTEM_ALLOCATOR = 'system:partner-billing-allocator';

/** Our reference for one attempt: "pbk" + 27 lower-case letters and digits (30 in all: fits MNO's 128 and the page's exactly-30). */
export function attemptReference(bytes = randomBytes(24)) {
  let out = '';
  for (const b of bytes) { out += (b % 36).toString(36); if (out.length === 27) break; }
  return `pbk${out.padEnd(27, '0')}`;
}
/** A P5c reference. Never collides with member references ("pay_…" + ".n") or page references (start "f"). */
export const isAttemptReference = ref => typeof ref === 'string' && /^pbk[0-9a-z]{27}$/.test(ref);

/** A provider transaction id we will store: 1–100 of letters, digits and . _ : - */
export const validTransactionId = v => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,100}$/.test(v);
/** The callback amount: whole shillings as a string or number, nothing else (ASSUMPTION A-3). */
export function callbackAmount(v) {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  if (!/^\d{1,12}(\.0+)?$/.test(s)) return null;
  return Number(s.split('.')[0]);
}

/**
 * Where an attempt stands for the partner (Instruction 2 §6: checkout accepted, pending, success reported, verified,
 * allocated, fulfilled are different things). Never says "paid" before the money is allocated.
 */
export function stageOf(status) {
  return ({
    created: 'accepted', initiating: 'accepted', pending_provider: 'pending', verification_pending: 'success_reported', verified: 'verified',
    allocated: 'fulfilled', paid_unapplied: 'paid_not_applied', failed: 'failed', cancelled: 'cancelled', expired: 'expired',
    reconciliation_required: 'under_review', reversed: 'reversed',
  })[status] ?? 'unknown';
}

/**
 * Notification text (Instruction 3 §9). Prepared and deduplicated, NEVER sent in P5c. Swahili is a placeholder (= English) until
 * native review (Engineering Rule 11: no generated Swahili).
 */
const SW_PENDING = '[SW-PENDING-NATIVE-REVIEW] ';
export const PROVIDER_NOTIFICATION_TEXT = Object.freeze({
  provider_payment_received: { en: 'We received your payment of TZS {amount} for invoice {invoice}.', sw: `${SW_PENDING}We received your payment of TZS {amount} for invoice {invoice}.` },
  provider_payment_failed: { en: 'Your payment for invoice {invoice} did not go through. Nothing was taken. You can try again.', sw: `${SW_PENDING}Your payment for invoice {invoice} did not go through. Nothing was taken. You can try again.` },
  provider_payment_held: { en: 'We are checking a payment for invoice {invoice}. Our finance team will confirm it.', sw: `${SW_PENDING}We are checking a payment for invoice {invoice}. Our finance team will confirm it.` },
  provider_payment_credit: { en: 'TZS {amount} more than the invoice was paid. It is kept as credit on your account (not cash).', sw: `${SW_PENDING}TZS {amount} more than the invoice was paid. It is kept as credit on your account (not cash).` },
});

/** The last three digits of a phone number, the only part kept (Instruction 3 §10). */
export const phoneLast3 = msisdn => (typeof msisdn === 'string' && /\d{3}$/.test(msisdn) ? msisdn.slice(-3) : null);
