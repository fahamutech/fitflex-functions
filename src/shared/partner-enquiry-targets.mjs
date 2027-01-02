// Partner monetisation · P7.0 closure §6 (24 Dec 2026): INTERNAL response targets for partner billing enquiries.
//
// Owner decision: one working day is the initial target for a financial enquiry. Duplicate charges, potentially
// unauthorised charges and purchases paid but not applied get their own, configurable targets. Their values are an
// owner decision: until one is set they use the standard target (no figure is invented here). Targets are internal
// to FitFlex: never shown to partners, never a contractual service level, and they send nothing to anyone.
//
// Configuration (environment, each optional):
//   PARTNER_ENQUIRY_TARGET_STANDARD               default 1d
//   PARTNER_ENQUIRY_TARGET_DUPLICATE_CHARGE       default: the standard target
//   PARTNER_ENQUIRY_TARGET_UNAUTHORISED_CHARGE    default: the standard target
//   PARTNER_ENQUIRY_TARGET_PAID_NOT_APPLIED       default: the standard target
//   PARTNER_SUPPORT_HOLIDAYS                      non-working dates, YYYY-MM-DD,YYYY-MM-DD (default none)
// A target is "<n>d" (working days: Monday to Friday in Africa/Dar_es_Salaam, minus the holidays) or "<n>h" (elapsed hours),
// n a whole number 1..30 (days) or 1..240 (hours). Anything else falls back to the default.

export const ENQUIRY_PRIORITY_CLASSES = Object.freeze(['duplicate_charge', 'unauthorised_charge', 'paid_not_applied']);
export const ENQUIRY_PRIORITY_VALUES = Object.freeze(['standard', ...ENQUIRY_PRIORITY_CLASSES]);
export const STANDARD_TARGET = Object.freeze({ amount: 1, unit: 'working_days' });
const ENV = Object.freeze({
  standard: 'PARTNER_ENQUIRY_TARGET_STANDARD',
  duplicate_charge: 'PARTNER_ENQUIRY_TARGET_DUPLICATE_CHARGE',
  unauthorised_charge: 'PARTNER_ENQUIRY_TARGET_UNAUTHORISED_CHARGE',
  paid_not_applied: 'PARTNER_ENQUIRY_TARGET_PAID_NOT_APPLIED',
});
const TZ = 'Africa/Dar_es_Salaam';

/** "2d" → { amount: 2, unit: 'working_days' }; "4h" → { amount: 4, unit: 'hours' }; anything else → null. */
export function parseTarget(v) {
  const m = /^\s*(\d{1,3})\s*([dh])\s*$/i.exec(String(v ?? ''));
  if (!m) return null;
  const amount = Number(m[1]);
  const unit = m[2].toLowerCase() === 'd' ? 'working_days' : 'hours';
  if (amount < 1 || amount > (unit === 'hours' ? 240 : 30)) return null;
  return { amount, unit };
}

/** The configured target of every class. Priority classes fall back to the standard target, never to an invented one. */
export function enquiryTargets(env = process.env) {
  const standard = parseTarget(env?.[ENV.standard]) ?? STANDARD_TARGET;
  const out = { standard: { ...standard, configured: Boolean(parseTarget(env?.[ENV.standard])) } };
  for (const c of ENQUIRY_PRIORITY_CLASSES) {
    const t = parseTarget(env?.[ENV[c]]);
    out[c] = t ? { ...t, configured: true } : { ...standard, configured: false };
  }
  return out;
}

export function supportHolidays(env = process.env) {
  return new Set(String(env?.PARTNER_SUPPORT_HOLIDAYS ?? '').split(',').map(s => s.trim()).filter(s => /^\d{4}-\d{2}-\d{2}$/.test(s)));
}

const localDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const localWeekday = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short' }).format(d);
export const isWorkingDay = (d, holidays = new Set()) => !['Sat', 'Sun'].includes(localWeekday(d)) && !holidays.has(localDay(d));

/** When a target falls due, counted from `from`: n working days later at the same clock time, or n elapsed hours. */
export function dueAt(from, target, holidays = new Set()) {
  const start = new Date(from);
  if (target.unit === 'hours') return new Date(start.getTime() + target.amount * 3600_000);
  let cursor = start; let counted = 0;
  for (let guard = 0; counted < target.amount && guard < 400; guard += 1) {
    cursor = new Date(cursor.getTime() + 86_400_000);
    if (isWorkingDay(cursor, holidays)) counted += 1;
  }
  return cursor;
}

/**
 * The class FitFlex staff set, or else the class the partner's category suggests: an unrecognised payment may be an
 * unauthorised charge; a payment not confirmed may be a purchase paid but not applied. A duplicate charge is only ever
 * set by staff (no category says it).
 */
export function enquiryPriority(e) {
  if (e.internalPriority) return { priority: e.internalPriority, source: 'staff' };
  const inferred = { unrecognised_payment: 'unauthorised_charge', payment_not_confirmed: 'paid_not_applied' }[e.category];
  return inferred ? { priority: inferred, source: 'category' } : { priority: 'standard', source: 'default' };
}

/** The internal target view for FitFlex staff. `respondedAt` is FitFlex's first reply (null if none). */
export function enquiryTarget(e, respondedAt, { env = process.env, now = new Date() } = {}) {
  const { priority, source } = enquiryPriority(e);
  const t = enquiryTargets(env)[priority];
  const due = dueAt(e.createdAt, t, supportHolidays(env));
  const answered = respondedAt ? new Date(respondedAt) : null;
  const state = answered ? (answered <= due ? 'met' : 'missed') : (e.status === 'closed' ? 'closed_without_reply' : (now > due ? 'overdue' : 'due'));
  return { priority, source, target: { amount: t.amount, unit: t.unit, configured: t.configured }, dueAt: due.toISOString(), respondedAt: answered ? answered.toISOString() : null, state, internalOnly: true };
}
