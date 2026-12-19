// Partner monetisation · P4c Usage-Based Monetisation: the pure rules (no I/O). docs/partner-usage-api.md.
//
// TEST ONLY AND NON-ENFORCING. Nothing here restricts a partner or charges anyone: these functions decide how a
// verified unit of consumption is funded and what it would cost, and every number they produce is a test number.

import { formatTsh } from './money-display.mjs';

export const METER_IMPLEMENTATION = Object.freeze(['implemented', 'synthetic', 'unreliable', 'planned']);
export const COMPLETION_RULES = Object.freeze(['accepted', 'delivered', 'completed']);
export const RECONCILIATION_POLICIES = Object.freeze(['provider_confirmation', 'internal_record', 'none']);
export const EVENT_STATUSES = Object.freeze(['attempted', 'pending_confirmation', 'verified', 'non_billable']);
/** The lifecycle a person sees: the ledger status, then what allocation, rating, disputes and invoices made of it. */
export const EVENT_LIFECYCLE = Object.freeze(['attempted', 'pending_confirmation', 'verified', 'non_billable', 'eligible', 'rated', 'disputed', 'corrected', 'invoiced']);
/** Funding, in the order it is used (owner instruction P4c 2 §8). `unlimited` is the operational Free plan (P4C-D1). */
export const FUNDING_ORDER = Object.freeze(['unlimited', 'allowance', 'pack', 'overage', 'exception']);
export const ALLOWANCE_SOURCES = Object.freeze(['plan_version', 'addon_version', 'arrangement', 'cohort', 'account']);
export const ALLOWANCE_PERIODS = Object.freeze(['usage_period', 'one_time']);
/** Rating models: built and tested, or designed for (P4c 3 §1). Only `per_unit` exists in the database. */
export const RATING_MODELS = Object.freeze({
  built: ['per_unit', 'allowance_overage', 'prepaid_pack'],
  designed: ['graduated', 'volume', 'minimum_commitment', 'channel', 'time_of_day', 'bundled_allowance', 'contracted_rate'],
});
export const USAGE_REQUEST_KINDS = Object.freeze(['usage_meter_version_publish', 'usage_meter_version_retire', 'usage_rate_set', 'usage_allowance_set',
  'usage_allowance_end', 'usage_overage_authorize', 'usage_budget_set', 'usage_correction', 'usage_late_review', 'usage_held_release',
  'usage_overage_use_repair']);
/** Configuration (commercial approvers) versus finance (finance approvers). */
export const USAGE_CONFIG_KINDS = Object.freeze(['usage_meter_version_publish', 'usage_meter_version_retire', 'usage_rate_set', 'usage_allowance_set', 'usage_allowance_end']);
export const DISPUTE_REASONS = Object.freeze(['not_sent', 'not_received', 'duplicate', 'wrong_account', 'wrong_quantity', 'not_authorised', 'other']);
export const DEFAULT_WARN_AT = Object.freeze([50, 80, 100]);
export const UNLIMITED = -1;
const CODE = /^[A-Za-z0-9_]{1,60}$/;
const METER_KEY = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;
const DAY_MS = 86_400_000;
const EAT_MS = 3 * 3_600_000;

/** A stable, deterministic identity for one source event (retries, callbacks and restarts all give the same key). */
export function idempotencyKey(meterKey, sourceSystem, sourceEventId, suffix = null) {
  for (const [name, v] of [['meterKey', meterKey], ['sourceSystem', sourceSystem], ['sourceEventId', sourceEventId]]) {
    if (typeof v !== 'string' || !v || v.length > 200 || /[\s:]/.test(name === 'sourceEventId' ? '' : v)) throw new Error(`idempotencyKey: invalid ${name}`);
  }
  return [meterKey, sourceSystem, sourceEventId, suffix].filter(Boolean).join(':');
}

// ── Periods: calendar months in Africa/Dar_es_Salaam (UTC+3, no daylight saving) ──
/** The calendar month (EAT) that contains `at` → { startsAt, endsAt } as Dates (UTC instants). */
export function usageMonth(at) {
  const local = new Date(new Date(at).getTime() + EAT_MS);
  const y = local.getUTCFullYear(); const m = local.getUTCMonth();
  return { startsAt: new Date(Date.UTC(y, m, 1) - EAT_MS), endsAt: new Date(Date.UTC(y, m + 1, 1) - EAT_MS) };
}
/** yyyy-mm of the EAT month that contains `at`. */
export const monthLabel = at => new Date(new Date(at).getTime() + EAT_MS).toISOString().slice(0, 7);
/** When a period may close: its end plus the reconciliation window (days). */
export const closesAt = (endsAt, windowDays) => new Date(new Date(endsAt).getTime() + windowDays * DAY_MS);

// ── Quantities and money: exact ──
/** Quantities are kept in thousandths (BigInt) so that sums never drift; every seeded meter counts whole units. */
export const toMilli = (q) => { const s = String(q); if (!/^-?\d+(\.\d{1,3})?$/.test(s)) throw new Error(`quantity ${s}`); const [i, f = ''] = s.split('.'); return BigInt(i) * 1000n + (i.startsWith('-') ? -1n : 1n) * BigInt((f + '000').slice(0, 3)); };
export const fromMilli = (m) => Number(m) / 1000;
/** quantity × unit price, rounded half up to whole shillings. Exact for whole quantities. */
export function rateAmount(quantity, unitPriceTzs) {
  const milli = toMilli(quantity); const price = BigInt(unitPriceTzs);
  if (milli < 0n || price < 0n) throw new Error('rateAmount: negative');
  return Number((milli * price + 500n) / 1000n);
}
/** A percentage of an amount, rounded half up (the P4 rule). */
export const percentOf = (amount, percent) => Number((BigInt(amount) * BigInt(percent) + 50n) / 100n);

/**
 * How one verified unit of consumption is funded. Pure and deterministic.
 * @param quantity   the event's quantity (> 0)
 * @param unlimited  true when an unlimited allowance applies (the operational Free plan, P4C-D1, or an unlimited allowance)
 * @param allowances [{ id, remaining, priority, effectiveFrom }] — remaining this period; used by priority, then oldest, then id
 * @param packs      [{ id, remaining, expiresAt, activatesAt }] — usable now; earliest expiry first, never-expiring last,
 *                   then earliest activation, then id (equal expiries resolve the same way every time)
 * @param overage    null, or { authorizationId, remainingTzs, unitPriceTzs } — explicitly authorised postpaid usage
 * → [{ funding, fundingId, quantity, reason }] adding up to `quantity`. What nothing funds is an exception: no charge.
 */
export function planAllocation({ quantity, unlimited = false, allowances = [], packs = [], overage = null }) {
  let left = toMilli(quantity);
  if (left <= 0n) throw new Error('planAllocation: quantity must be positive');
  const out = [];
  const take = (funding, fundingId, milli, reason = null) => { if (milli > 0n) { out.push({ funding, fundingId, quantity: fromMilli(milli), reason }); left -= milli; } };
  if (unlimited) { take('unlimited', 'unlimited', left); return out; }
  const byPriority = [...allowances].sort((a, b) => (a.priority - b.priority) || (+new Date(a.effectiveFrom || 0) - +new Date(b.effectiveFrom || 0)) || String(a.id).localeCompare(String(b.id)));
  for (const a of byPriority) {
    if (left <= 0n) break;
    if (a.remaining === UNLIMITED) { take('allowance', a.id, left); break; }
    const room = toMilli(Math.max(0, a.remaining));
    take('allowance', a.id, room < left ? room : left);
  }
  const byExpiry = [...packs].sort((a, b) => {
    const ea = a.expiresAt ? +new Date(a.expiresAt) : Infinity; const eb = b.expiresAt ? +new Date(b.expiresAt) : Infinity;
    return (ea - eb) || (+new Date(a.activatesAt || 0) - +new Date(b.activatesAt || 0)) || String(a.id).localeCompare(String(b.id));
  });
  for (const p of byExpiry) {
    if (left <= 0n) break;
    const room = toMilli(Math.max(0, p.remaining));
    take('pack', p.id, room < left ? room : left);
  }
  if (left > 0n && overage && overage.unitPriceTzs >= 0) {
    // Only as many units as the authorisation still covers; the rest is an exception, never a charge.
    const price = BigInt(overage.unitPriceTzs);
    const affordable = price === 0n ? left : (BigInt(Math.max(0, overage.remainingTzs)) * 1000n) / price;
    take('overage', overage.authorizationId, affordable < left ? affordable : left);
    if (left > 0n) take('exception', null, left, 'overage_cap_reached');
  }
  if (left > 0n) take('exception', null, left, overage ? 'overage_cap_reached' : 'unfunded_usage');
  return out;
}

/** Budget position: spent (rated) + reserved against a budget → percent used and the warning thresholds crossed. */
export function budgetPosition({ spentTzs, reservedTzs = 0, budgetTzs, warnAt = DEFAULT_WARN_AT }) {
  if (budgetTzs == null) return { percent: null, crossed: [], exhausted: false };
  const used = spentTzs + reservedTzs;
  const percent = budgetTzs === 0 ? (used > 0 ? 100 : 0) : Math.floor((used * 100) / budgetTzs);
  return { percent, crossed: [...warnAt].sort((a, b) => a - b).filter(t => percent >= t), exhausted: used >= budgetTzs };
}

// ── Validation of what administrators send ──
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const intIn = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;

/** A draft meter version. → { version } or { error, field }. */
export function normaliseMeterVersion(raw, { registry = [], meter }) {
  const r = isObject(raw) ? raw : {};
  const bad = field => ({ error: 'invalid_meter_version', field });
  const implementationStatus = r.implementationStatus ?? 'implemented';
  if (!METER_IMPLEMENTATION.includes(implementationStatus)) return bad('implementationStatus');
  const completionRule = r.completionRule ?? 'completed';
  if (!COMPLETION_RULES.includes(completionRule)) return bad('completionRule');
  const reconciliationPolicy = r.reconciliationPolicy ?? 'internal_record';
  if (!RECONCILIATION_POLICIES.includes(reconciliationPolicy)) return bad('reconciliationPolicy');
  const quantityPrecision = r.quantityPrecision ?? 0;
  if (!intIn(quantityPrecision, 0, 3)) return bad('quantityPrecision');
  const aggregation = r.aggregation ?? 'sum';
  if (!['sum', 'count'].includes(aggregation)) return bad('aggregation');
  const billable = r.billable === true;
  // Only something measured reliably can ever be charged (P4c 2 §1 and acceptance criterion 6).
  if (billable && implementationStatus !== 'implemented') return { error: 'meter_not_reliable', field: 'billable', implementationStatus };
  let requiresFeature = null;
  if (r.requiresFeature != null && r.requiresFeature !== '') {
    const f = registry.find(x => x.key === r.requiresFeature);
    if (!f || f.entitlementType !== 'boolean' || !meter.partnerTypes.every(t => f.partnerTypes.includes(t))) return bad('requiresFeature');
    requiresFeature = f.key;
  }
  const reservationMinutes = r.reservationMinutes ?? 15;
  if (!intIn(reservationMinutes, 1, 1440)) return bad('reservationMinutes');
  const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  return { version: { implementationStatus, completionRule, reconciliationPolicy, quantityPrecision, aggregation, billable, requiresFeature,
    operationalCapKey: text(r.operationalCapKey, 80), reservationMinutes, decisionRef: text(r.decisionRef, 300) } };
}
export const validMeterKey = k => typeof k === 'string' && METER_KEY.test(k) && k.length <= 80;
export const validCode = v => typeof v === 'string' && CODE.test(v);

// ── P5a: SMS measurement (Instruction 2 §5) ───────────────────────────────────
// One logical SMS is not always one billed unit. The provider bills segments: GSM-7 text up to 160 characters is one
// segment, longer text 153 per segment (the extension characters ^{}\[~]|€ count twice); any character outside GSM-7
// makes the whole message UCS-2: 70 code units, longer text 67 per segment. Beem's send answer reports neither segments
// nor cost, so this is an ESTIMATE from the text at send time. Only the count is stored, never the text.
const GSM7_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXT = '^{}\\[~]|€\f';
export function smsSegments(text) {
  const s = String(text ?? '');
  let septets = 0; let gsm = true;
  for (const ch of s) {
    if (GSM7_BASIC.includes(ch)) septets += 1;
    else if (GSM7_EXT.includes(ch)) septets += 2;
    else { gsm = false; break; }
  }
  if (gsm) return { segments: septets <= 160 ? 1 : Math.ceil(septets / 153), basis: 'estimated_gsm7', length: septets };
  const units = s.length; // UTF-16 code units, as the network counts UCS-2
  return { segments: units <= 70 ? 1 : Math.ceil(units / 67), basis: 'estimated_ucs2', length: units };
}

/**
 * P5b.1: the same estimate from a length the database computed (partner_observation_src.obs_comms_message), so the
 * observation identity never reads message text. `units` is GSM-7 septets or UCS-2 code units, as `encoding` says.
 */
export function smsSegmentsFromUnits({ units, encoding }) {
  const u = Number(units);
  if (!Number.isInteger(u) || u < 0 || !['gsm7', 'ucs2'].includes(encoding)) return null;
  if (encoding === 'gsm7') return { segments: u <= 160 ? 1 : Math.ceil(u / 153), basis: 'estimated_gsm7', length: u };
  return { segments: u <= 70 ? 1 : Math.ceil(u / 67), basis: 'estimated_ucs2', length: u };
}

// ── P5a: spending in a budget's or an authorisation's own basis (Instruction 2 §3) ──
/** Net of discount; plus tax when the basis is gross and tax is added on top of prices. Integer TZS, half-up. */
export function spendInBasis({ amountTzs, discountPercent = 0, includesTax = true, taxRateBps = 0, taxAddedOnTop = false }) {
  const net = amountTzs - Math.round((amountTzs * discountPercent) / 100);
  return includesTax && taxAddedOnTop ? net + Math.round((net * taxRateBps) / 10000) : net;
}
/**
 * What a remaining cap (in its own basis) is worth in list-price TZS, so the allocation planner can count units at the
 * list unit price. A fully waived charge costs nothing, so any cap covers it.
 */
export function capAtListPrice({ remainingTzs, discountPercent = 0, includesTax = true, taxRateBps = 0, taxAddedOnTop = false }) {
  if (remainingTzs <= 0) return 0;
  if (discountPercent >= 100) return Number.MAX_SAFE_INTEGER;
  const taxFactor = includesTax && taxAddedOnTop ? 10000 + taxRateBps : 10000;
  return Math.floor((remainingTzs * 100 * 10000) / ((100 - discountPercent) * taxFactor));
}

/**
 * P5a BL-42: wording of the usage warnings a partner would receive. Templates and deduplication only: nothing is sent in
 * P5a. Swahili is a PLACEHOLDER (the English text) until a native speaker reviews it; no new Swahili is written here.
 */
export const USAGE_NOTIFICATION_TEXT = Object.freeze({
  usage_budget_warning: {
    en: { title: 'Usage budget: {percent}% used', body: 'Your usage this month has reached {percent}% of the monthly budget you set ({spent} of {budget}). Usage is not blocked.' },
    sw: { title: 'Usage budget: {percent}% used', body: 'Your usage this month has reached {percent}% of the monthly budget you set ({spent} of {budget}). Usage is not blocked.' },
    swReview: 'pending_native_review',
  },
  usage_pack_warning: {
    en: { title: 'Pack: {usedPercent}% used', body: 'You have used {usedPercent}% of a usage pack. {remainingQty} units are left.' },
    sw: { title: 'Pack: {usedPercent}% used', body: 'You have used {usedPercent}% of a usage pack. {remainingQty} units are left.' },
    swReview: 'pending_native_review',
  },
});
/** Fill a template's {placeholders} from a payload (missing values stay visible as {name}). */
export const renderUsageNotification = (template, lang, payload = {}) => {
  const t = USAGE_NOTIFICATION_TEXT[template]?.[lang === 'sw' ? 'sw' : 'en'];
  if (!t) return null;
  // Amounts are shown with the shared money formatter (never a hand-written currency label).
  const values = { ...payload, ...(payload.spentTzs != null ? { spent: formatTsh(payload.spentTzs) } : {}), ...(payload.budgetTzs != null ? { budget: formatTsh(payload.budgetTzs) } : {}) };
  const fill = s => s.replace(/\{(\w+)\}/g, (m, k) => (values[k] === undefined || values[k] === null ? m : String(values[k])));
  return { title: fill(t.title), body: fill(t.body) };
};
