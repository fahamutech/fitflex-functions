// Partner monetisation · P4 billing rules that need no database (docs/partner-billing-api.md).
// Money is whole Tanzanian shillings held as integers; every calculation here is done in BigInt.
// No floating-point value ever becomes an amount.

export const BILLING_PERIODS = Object.freeze(['monthly', 'quarterly', 'annual']);
export const PERIOD_MONTHS = Object.freeze({ monthly: 1, quarterly: 3, annual: 12 });
/** Charge sources the ledger accepts in P4. The table also allows the future ones; the service refuses them. */
export const CHARGE_SOURCES = Object.freeze(['subscription_activation', 'subscription_renewal', 'one_time', 'adjustment', 'addon_recurring', 'addon_one_time', 'usage']);
/** Usage-based charges need their own consumption ledger (P4c). Shadow observations are never a source. */
export const FUTURE_CHARGE_SOURCES = Object.freeze([]);
/** Which commercial "charge kind" (P2 arrangements) a source counts as, for exemptions and discounts. */
export const CHARGE_KIND_OF_SOURCE = Object.freeze({ subscription_activation: 'plan', subscription_renewal: 'plan', one_time: 'one_time', adjustment: 'one_time', addon_recurring: 'addon', addon_one_time: 'addon', usage: 'usage' });
export const TAX_TREATMENTS = Object.freeze(['standard', 'exempt', 'zero_rated', 'not_registered']);
export const TAX_ROUNDINGS = Object.freeze(['half_up', 'half_even', 'down', 'up']);
export const PAYMENT_METHODS = Object.freeze(['bank_transfer', 'mobile_money', 'cash_deposit', 'cheque', 'other']);
export const FINANCIAL_REQUEST_KINDS = Object.freeze(['billing_policy_publish', 'tax_policy_publish', 'plan_price_set', 'one_time_charge', 'charge_release', 'charge_cancel',
  'invoice_void', 'credit_note', 'account_credit', 'debit_adjustment', 'unused_prepaid_credit', 'duplicate_payment_credit',
  'refund_request', 'payment_reversal', 'trial_extension', 'subscription_period_correction',
  'addon_version_publish', 'addon_version_retire', 'addon_price_set', 'addon_grant', 'addon_end', 'addon_extend', 'unapplied_resolve', 'reversal_reconcile', 'tax_jurisdiction_change', 'usage_meter_version_publish', 'usage_meter_version_retire', 'usage_rate_set', 'usage_allowance_set', 'usage_allowance_end', 'usage_overage_authorize', 'usage_budget_set', 'usage_correction', 'usage_late_review', 'usage_held_release', 'usage_overage_use_repair', 'cost_rate_publish', 'cost_rate_retire', 'cost_reconciliation_resolve',
  // P5b: capture resume, dead-letter replay, retention (two-person; financial-adjustment scopes)
  // P5c: closing a held provider payment (two people; maker partner_billing_reconcile, checker partner_finance_approve)
  'provider_payment_resolve',
  'usage_capture_resume', 'usage_outbox_replay', 'retention_policy_set', 'legal_hold_place', 'legal_hold_release', 'retention_archive_approve',
  // P5b: observation runs (two-person approval and resume)
  'observation_run_approve', 'observation_run_resume', 'observation_removal']);
/** Which request kinds are commercial configuration, and which are financial adjustments. Decides the scope needed. */
export const CONFIG_REQUEST_KINDS = Object.freeze(['billing_policy_publish', 'tax_policy_publish', 'tax_jurisdiction_change', 'plan_price_set', 'trial_extension', 'addon_version_publish', 'addon_version_retire', 'addon_price_set', 'addon_grant', 'addon_extend', 'usage_meter_version_publish', 'usage_meter_version_retire', 'usage_rate_set', 'usage_allowance_set', 'usage_allowance_end', 'cost_rate_publish', 'cost_rate_retire', 'observation_run_approve', 'observation_run_resume', 'observation_removal']);
export const MAX_AMOUNT_TZS = 1_000_000_000;
/** P4 ceiling, the pattern of MAX_ENFORCEMENT_MODE: every document is a test document. */
export const DOCUMENT_CLASS = 'test';
export const TEST_DOCUMENT_NOTICE = 'TEST DOCUMENT. Not a tax invoice. Not a valid fiscal receipt. No payment is due.';
export const BILLING_TIMEZONE = 'Africa/Dar_es_Salaam';
const EAT_OFFSET_MS = 3 * 3_600_000; // East Africa Time has no daylight saving
const DAY_MS = 86_400_000;

// ── Money ────────────────────────────────────────────────────────────────────
/** A whole, non-negative shilling amount within bounds, or null. Strings of digits are accepted (bigint columns). */
export function tzs(v, { min = 0, max = MAX_AMOUNT_TZS } = {}) {
  if (typeof v === 'string' && /^-?\d{1,12}$/.test(v)) v = Number(v);
  return Number.isSafeInteger(v) && v >= min && v <= max ? v : null;
}
const big = v => BigInt(v);
/** n / d rounded to a whole number by the named rule. All BigInt; n ≥ 0, d > 0. */
export function divRound(n, d, rounding = 'half_up') {
  const q = n / d;
  const r = n % d;
  if (r === 0n) return q;
  if (rounding === 'down') return q;
  if (rounding === 'up') return q + 1n;
  const twice = r * 2n;
  if (twice > d) return q + 1n;
  if (twice < d) return q;
  if (rounding === 'half_even') return q % 2n === 0n ? q : q + 1n;
  return q + 1n; // half_up
}
/** A percentage of an amount, rounded down (a discount never exceeds what was promised by rounding up… and never the price). */
export function percentOf(amount, percent) {
  return Number((big(amount) * big(percent)) / 100n);
}

/**
 * Tax on one amount. `policy` is an approved PartnerTaxPolicyVersion (or null: no tax configuration, so
 * the caller must refuse to invoice). Exclusive prices: tax is added. Inclusive prices: tax is inside.
 * → { netTzs, taxTzs, grossTzs, rateBps, treatment }
 */
export function taxOn(amountAfterDiscount, policy) {
  const amount = big(amountAfterDiscount);
  const treatment = policy?.treatment || 'not_registered';
  const rate = treatment === 'standard' ? big(policy.rateBps || 0) : 0n;
  if (rate === 0n) return { netTzs: Number(amount), taxTzs: 0, grossTzs: Number(amount), rateBps: 0, treatment };
  const rounding = policy.rounding || 'half_up';
  if (policy.pricesIncludeTax) {
    const net = divRound(amount * 10000n, 10000n + rate, rounding);
    return { netTzs: Number(net), taxTzs: Number(amount - net), grossTzs: Number(amount), rateBps: Number(rate), treatment };
  }
  const tax = divRound(amount * rate, 10000n, rounding);
  return { netTzs: Number(amount), taxTzs: Number(tax), grossTzs: Number(amount + tax), rateBps: Number(rate), treatment };
}

/**
 * Price one charge: quantity × unit price, less the discount, then tax.
 * → { subtotalTzs, discountTzs, netTzs, taxTzs, grossTzs, taxRateBps, taxTreatment }
 */
export function priceCharge({ quantity = 1, unitPriceTzs, discountPercent = 0, policy }) {
  const subtotal = Number(big(quantity) * big(unitPriceTzs));
  const discount = Math.min(subtotal, percentOf(subtotal, discountPercent));
  const t = taxOn(subtotal - discount, policy);
  return { subtotalTzs: subtotal, discountTzs: discount, netTzs: t.netTzs, taxTzs: t.taxTzs, grossTzs: t.grossTzs, taxRateBps: t.rateBps, taxTreatment: t.treatment };
}

/**
 * Invoice totals from its lines. With an invoice-level policy the tax is worked out once on the sum and
 * the difference from the line taxes is put on the last taxable line, so lines always add up to the total.
 */
export function invoiceTotals(lines, policy) {
  const out = lines.map(l => ({ ...l }));
  if (policy?.level === 'invoice' && policy.treatment === 'standard' && policy.rateBps > 0 && out.length) {
    const base = out.reduce((s, l) => s + big(policy.pricesIncludeTax ? l.grossTzs : l.netTzs), 0n);
    const whole = taxOn(base, policy);
    const lineTax = out.reduce((s, l) => s + l.taxTzs, 0);
    const diff = whole.taxTzs - lineTax;
    if (diff !== 0) {
      const last = out[out.length - 1];
      last.taxTzs += diff;
      if (policy.pricesIncludeTax) last.netTzs -= diff; else last.grossTzs += diff;
    }
  }
  const sum = k => out.reduce((s, l) => s + l[k], 0);
  return {
    lines: out,
    subtotalTzs: out.reduce((s, l) => s + l.quantity * l.unitPriceTzs, 0),
    discountTzs: sum('discountTzs'), netTzs: sum('netTzs'), taxTzs: sum('taxTzs'), totalTzs: sum('grossTzs'),
  };
}

// ── Commercial terms → what may be charged ───────────────────────────────────
/**
 * Decide one charge against the partner's live commercial terms (resolveCommercial().commercialTerms)
 * and plan source. Order, always the same:
 *   1. A protected commitment that already gives this plan (or a higher one) → nothing is charged.
 *   2. A fee exemption that covers this kind of charge → nothing is charged. An exemption beats any discount.
 *   3. Discounts that cover it → the single highest percentage applies. Discounts never add together.
 *   4. Unresolved commercial conflicts on the account → the charge is HELD for a person to release.
 * → { outcome: 'charge' | 'waived' | 'held', reason, discountPercent, decidedBy, weighed }
 */
export function decideCharge({ chargeKind, terms = [], conflicts = [], coveredByCommitment = null }) {
  const covering = terms.filter(t => (t.terms?.charges || []).includes(chargeKind));
  const weighed = covering.map(t => ({ arrangementId: t.arrangementId, kind: t.kind, percent: t.terms?.percent ?? null, protected: t.protected === true, scope: t.scope, cohortId: t.cohortId ?? null }));
  if (coveredByCommitment) return { outcome: 'waived', reason: 'commitment', discountPercent: 100, decidedBy: coveredByCommitment, weighed };
  const exemption = covering.find(t => t.kind === 'fee_exemption' && t.protected) || covering.find(t => t.kind === 'fee_exemption');
  if (exemption) return { outcome: 'waived', reason: 'exemption', discountPercent: 100, decidedBy: exemption.arrangementId, weighed };
  const discounts = covering.filter(t => t.kind === 'discount').sort((a, b) => (b.terms.percent - a.terms.percent) || String(a.arrangementId).localeCompare(String(b.arrangementId)));
  const best = discounts[0] || null;
  if (best && best.terms.percent >= 100) return { outcome: 'waived', reason: 'full_discount', discountPercent: 100, decidedBy: best.arrangementId, weighed };
  if (conflicts.length) return { outcome: 'held', reason: 'commercial_conflict', discountPercent: best ? best.terms.percent : 0, decidedBy: best?.arrangementId ?? null, weighed };
  return { outcome: 'charge', reason: best ? 'discount' : 'standard', discountPercent: best ? best.terms.percent : 0, decidedBy: best?.arrangementId ?? null, weighed };
}

// ── Calendar ─────────────────────────────────────────────────────────────────
const date = v => (v instanceof Date ? v : new Date(v));
const daysInMonth = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
/** Day of the month (1–31) of an instant, in East Africa Time. */
export function eatDayOfMonth(at) { return new Date(date(at).getTime() + EAT_OFFSET_MS).getUTCDate(); }
/**
 * `months` calendar months after `at`, keeping the time of day in East Africa Time and landing on
 * `anchorDay` or, in a shorter month, on that month's last day. A subscription that starts on the 31st
 * renews on 28/29 February, then on 31 March again: the anchor is kept, never the shortened day.
 */
export function addMonths(at, months, anchorDay = null) {
  const local = new Date(date(at).getTime() + EAT_OFFSET_MS);
  const anchor = anchorDay || local.getUTCDate();
  const total = local.getUTCFullYear() * 12 + local.getUTCMonth() + months;
  const y = Math.floor(total / 12);
  const m = total % 12;
  const day = Math.min(anchor, daysInMonth(y, m));
  const out = Date.UTC(y, m, day, local.getUTCHours(), local.getUTCMinutes(), local.getUTCSeconds(), local.getUTCMilliseconds());
  return new Date(out - EAT_OFFSET_MS);
}
/** The end of the period that starts at `start`. */
export const periodEnd = (start, billingPeriod, anchorDay = null) => addMonths(start, PERIOD_MONTHS[billingPeriod], anchorDay);
export const addDays = (at, days) => new Date(date(at).getTime() + days * DAY_MS);
/** The calendar day of an instant in East Africa Time, YYYY-MM-DD. */
export const eatDate = at => new Date(date(at).getTime() + EAT_OFFSET_MS).toISOString().slice(0, 10);
/** Whole days of a period still unused at `at`, and the period's length in days (for an unused-value review). */
export function unusedDays(periodStart, periodEndAt, at) {
  const total = Math.max(1, Math.round((date(periodEndAt) - date(periodStart)) / DAY_MS));
  const left = Math.max(0, Math.min(total, Math.floor((date(periodEndAt) - date(at)) / DAY_MS)));
  return { total, left };
}
/** A suggested value for the unused part of a prepaid period (rounded down). A person approves any credit. */
export const unusedValue = (paidTzs, { total, left }) => Number((big(paidTzs) * big(left)) / big(total));

// ── Billing policy ───────────────────────────────────────────────────────────
/** The owner's proposed TEST policy (authorisation 2026-12-01 §4). Used by tests and as the form's starting values; never stored by itself. */
export const PROPOSED_TEST_POLICY = Object.freeze({
  trialDays: 30, graceDays: 7, pastDueDays: 0, trialsPerAccount: 1, renewalLeadDays: 7, invoiceDueDays: 7,
  reminderDaysBefore: [3, 1], earlyRenewal: 'extend_from_period_end', downgrade: 'at_period_end', cancellation: 'at_period_end',
  upgrade: 'after_verified_payment', proration: 'none', timezone: BILLING_TIMEZONE, initialBillingPeriod: 'monthly',
  redundantAddOnRenewal: 'stop_at_period_end',
  // P4c: usage periods are EAT calendar months; a period may close this many days after it ends (late events go to the next).
  usagePeriod: 'calendar_month', usageReconciliationWindowDays: 3,
});
const intIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
/** → { rules } or { error, field }. Only the documented options are accepted; nothing is guessed. */
export function normalisePolicy(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const need = (field, ok) => (ok ? null : { error: 'invalid_policy', field });
  const reminders = Array.isArray(r.reminderDaysBefore) ? [...new Set(r.reminderDaysBefore)].sort((a, b) => b - a) : null;
  const bad = need('trialDays', intIn(r.trialDays, 0, 365)) || need('graceDays', intIn(r.graceDays, 0, 90)) || need('pastDueDays', intIn(r.pastDueDays ?? 0, 0, 90))
    || need('trialsPerAccount', r.trialsPerAccount === 1) || need('renewalLeadDays', intIn(r.renewalLeadDays, 1, 60))
    || need('invoiceDueDays', intIn(r.invoiceDueDays, 0, 90)) || need('reminderDaysBefore', reminders && reminders.length <= 5 && reminders.every(d => intIn(d, 0, 60)))
    || need('earlyRenewal', r.earlyRenewal === 'extend_from_period_end') || need('downgrade', r.downgrade === 'at_period_end')
    || need('cancellation', r.cancellation === 'at_period_end') || need('upgrade', r.upgrade === 'after_verified_payment')
    || need('proration', r.proration === 'none') || need('timezone', r.timezone === BILLING_TIMEZONE)
    || need('initialBillingPeriod', BILLING_PERIODS.includes(r.initialBillingPeriod))
    // P4b.1: an add-on made redundant by an upgrade stops renewing at its period end (the paid period is kept), or is left alone.
    || need('redundantAddOnRenewal', ['stop_at_period_end', 'keep'].includes(r.redundantAddOnRenewal ?? 'stop_at_period_end'))
    || need('usagePeriod', ['calendar_month'].includes(r.usagePeriod ?? 'calendar_month'))
    || need('usageReconciliationWindowDays', intIn(r.usageReconciliationWindowDays ?? 3, 0, 31));
  if (bad) return bad;
  return { rules: {
    trialDays: r.trialDays, graceDays: r.graceDays, pastDueDays: r.pastDueDays ?? 0, trialsPerAccount: 1, renewalLeadDays: r.renewalLeadDays,
    invoiceDueDays: r.invoiceDueDays, reminderDaysBefore: reminders, earlyRenewal: r.earlyRenewal, downgrade: r.downgrade, cancellation: r.cancellation,
    upgrade: r.upgrade, proration: r.proration, timezone: r.timezone, initialBillingPeriod: r.initialBillingPeriod,
    redundantAddOnRenewal: r.redundantAddOnRenewal ?? 'stop_at_period_end',
    usagePeriod: r.usagePeriod ?? 'calendar_month', usageReconciliationWindowDays: r.usageReconciliationWindowDays ?? 3,
  } };
}

// ── Subscription state machine ───────────────────────────────────────────────
export const SUBSCRIPTION_STATES = Object.freeze(['trialing', 'payment_pending', 'active', 'past_due', 'grace', 'cancelled', 'expired']);
/** from → { to: what causes it }. Anything not listed is refused. "scheduled_change" is a view of `active`/`trialing`, not a stored state. */
export const SUBSCRIPTION_TRANSITIONS = Object.freeze({
  trialing: { active: 'verified payment', expired: 'trial ended unpaid', cancelled: 'cancelled at trial end, or replaced by a paid plan' },
  payment_pending: { active: 'verified payment', cancelled: 'request withdrawn or its invoice voided', expired: 'invoice lapsed unpaid' },
  active: { active: 'renewal paid (period extended)', past_due: 'period ended, renewal unpaid', grace: 'period ended, renewal unpaid, no past-due window', cancelled: 'period ended with cancellation scheduled, or replaced by an upgrade', expired: 'period ended on a plan with nothing to renew' },
  past_due: { active: 'renewal paid', grace: 'past-due window ended', cancelled: 'cancelled by an approved request' },
  grace: { active: 'renewal paid', expired: 'grace ended unpaid' },
  cancelled: {},
  expired: {},
});
export const canTransition = (from, to) => Boolean(SUBSCRIPTION_TRANSITIONS[from] && Object.hasOwn(SUBSCRIPTION_TRANSITIONS[from], to));
/** What an admin sees: the stored state, or `scheduled_change` while a cancellation or plan change is booked for the period end. */
export const displayState = s => ((s.status === 'active' || s.status === 'trialing') && (s.cancelAtPeriodEnd || s.pendingPlanVersionId) ? 'scheduled_change' : s.status);

// ── Invoices and payments ────────────────────────────────────────────────────
export const INVOICE_STATES = Object.freeze(['draft', 'issued', 'partially_paid', 'paid', 'void']);
export const invoiceBalance = i => Number(i.totalTzs) - Number(i.paidTzs) - Number(i.creditedTzs);
/** The status an issued invoice has for what has been settled against it. */
export function settledStatus(invoice) {
  const settled = Number(invoice.paidTzs) + Number(invoice.creditedTzs);
  if (settled >= Number(invoice.totalTzs)) return 'paid';
  return settled > 0 ? 'partially_paid' : 'issued';
}
/**
 * Split an approved payment. The invoice takes what it still needs; the rest is the account's credit.
 * A void, lapsed or already-paid invoice takes nothing: the whole amount becomes credit and is flagged.
 * → [{ target, amountTzs, reason }]
 */
export function allocatePayment(amountTzs, invoice) {
  const payable = invoice.status === 'issued' || invoice.status === 'partially_paid';
  if (!payable || invoice.lapsedAt) {
    const reason = invoice.status === 'void' ? 'invoice_void' : invoice.lapsedAt ? 'invoice_lapsed' : invoice.status === 'paid' ? 'invoice_already_paid' : 'invoice_not_payable';
    return [{ target: 'account_credit', amountTzs, reason }];
  }
  const due = invoiceBalance(invoice);
  const toInvoice = Math.min(amountTzs, due);
  const out = [{ target: 'invoice', amountTzs: toInvoice, reason: amountTzs === due ? 'exact' : amountTzs < due ? 'partial' : 'overpayment' }];
  if (amountTzs > due) out.push({ target: 'account_credit', amountTzs: amountTzs - due, reason: 'overpayment' });
  return out;
}
/** The letters and digits of a transaction reference, upper case: "tx-12 ab" and "TX12AB" are the same payment. */
export const referenceKey = v => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/** Invoice number in a series: TEST-INV-2026-000001. The series names the document class and the year (EAT). */
export const invoiceSeries = (at, kind = 'INV') => `TEST-${kind}-${eatDate(at).slice(0, 4)}`;
export const formatNumber = (series, n) => `${series}-${String(n).padStart(6, '0')}`;

/** Days overdue → ageing bucket. */
export function ageingBucket(dueAt, at = new Date()) {
  if (!dueAt) return 'not_due';
  const days = Math.floor((date(at) - date(dueAt)) / DAY_MS);
  if (days < 0) return 'not_due';
  if (days <= 30) return 'd1_30';
  if (days <= 60) return 'd31_60';
  if (days <= 90) return 'd61_90';
  return 'd90_plus';
}

export const NOTIFICATION_TEMPLATES = Object.freeze(['trial_ending', 'renewal_approaching', 'invoice_issued', 'payment_notice_received', 'payment_verified',
  'payment_rejected', 'payment_due', 'grace_ending', 'subscription_expired', 'subscription_changed',
  // P5a BL-42: prepared (or suppressed), deduplicated, never sent in this phase.
  'usage_budget_warning', 'usage_pack_warning',
  // P5c provider payments: prepared (or suppressed), deduplicated, never sent in this phase.
  'provider_payment_received', 'provider_payment_failed', 'provider_payment_held', 'provider_payment_credit']);

/** P4c slice 0 (BL-38): how a paid-but-unapplied case can be closed. Never a refund. */
export const UNAPPLIED_RESOLUTIONS = Object.freeze(['retry_activation', 'alternative_fulfilment', 'account_credit']);
/** P5c gate (review R-02): how two people close what a reversed payment left owed. Never a refund or a removal of credit. */
export const REVERSAL_RESOLUTIONS = Object.freeze(['debit_adjustment', 'repaid', 'written_off']);

/** An activation failure with a reason code that can be stored and shown (never the message). */
export function activationError(reason, message) {
  const err = new Error(message);
  err.reason = reason;
  return err;
}
