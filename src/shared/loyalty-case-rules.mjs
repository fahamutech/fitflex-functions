// FitFlex Rewards (Loyalty) · M6b — redemption case rules (pure; docs/loyalty-m6b-redemption-cases.md).
// Reasons, windows, service-level targets, input checks and what each party may see. No database access here.

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** D-R52: the standard member dispute reasons. */
export const MEMBER_REASONS = Object.freeze(['reward_not_received', 'incorrect_reward', 'partial_fulfilment', 'unrecognised_redemption',
  'partner_refusal_after_confirmation', 'other_fulfilment_problem']);
/** M6B.1: the partner's structured correction reasons (proposed list; the owner may rename or add to it). */
export const PARTNER_REASONS = Object.freeze(['confirmed_by_mistake', 'wrong_member', 'reward_not_handed_over', 'duplicate_confirmation',
  'technical_problem', 'other']);
/** FitFlex staff logging a case for someone (support) or on their own finding. */
export const FITFLEX_REASONS = Object.freeze([...new Set([...MEMBER_REASONS, ...PARTNER_REASONS, 'fitflex_finding'])]);

export const CASE_STATUSES = Object.freeze(['open', 'in_review', 'awaiting_information', 'escalated', 'resolved']);
export const OPEN_STATUSES = Object.freeze(['open', 'in_review', 'awaiting_information', 'escalated']);
export const STANDARD_OUTCOMES = Object.freeze(['correction_approved', 'correction_rejected', 'redemption_upheld']);
export const APPEAL_OUTCOMES = Object.freeze(['appeal_approved', 'appeal_rejected']);
export const RESTORING_OUTCOMES = Object.freeze(['correction_approved', 'appeal_approved']);
export const FAULTS = Object.freeze(['partner', 'member', 'fitflex', 'none', 'undetermined']);
/** D-R54: the only permission that decides a case. Never granted automatically (not to super-admins either). */
export const DECIDE_SCOPE = 'loyalty_redemption_admin';

const int = (v, def, lo, hi) => {
  const n = Number.parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : def;
};

/** D-R52, D-R55, D-R57: platform settings (never partner-editable). Out-of-range values fall back to the defaults. */
export function caseSettings(env = process.env) {
  return {
    disputeWindowDays: int(env.LOYALTY_DISPUTE_WINDOW_DAYS, 30, 1, 365),
    appealWindowDays: int(env.LOYALTY_APPEAL_WINDOW_DAYS, 7, 1, 90),
    firstReviewHours: int(env.LOYALTY_CASE_FIRST_REVIEW_HOURS, 24, 1, 720),
    resolutionHours: int(env.LOYALTY_CASE_RESOLUTION_HOURS, 72, 1, 2160),
    escalationDays: int(env.LOYALTY_CASE_ESCALATION_DAYS, 3, 1, 90),
    complexDays: int(env.LOYALTY_CASE_COMPLEX_DAYS, 7, 1, 180),
    seniorReviewDays: int(env.LOYALTY_CASE_SENIOR_REVIEW_DAYS, 14, 1, 365),
    // D-R60: an unanswered information request is followed up once a day after this many hours.
    infoFollowUpHours: int(env.LOYALTY_CASE_INFO_FOLLOWUP_HOURS, 24, 1, 720),
  };
}

/** The due times of a case opened at `at` (D-R57). Missing one never decides anything. */
export function dueTimes(at, s) {
  const t = +new Date(at);
  return {
    acknowledgedAt: new Date(t),
    firstReviewDueAt: new Date(t + s.firstReviewHours * HOUR_MS),
    resolutionDueAt: new Date(t + s.resolutionHours * HOUR_MS),
    escalationDueAt: new Date(t + s.escalationDays * DAY_MS),
    complexDueAt: new Date(t + s.complexDays * DAY_MS),
    seniorReviewDueAt: new Date(t + s.seniorReviewDays * DAY_MS),
  };
}

/** Which targets an open case has missed at `at`. */
export function overdue(c, at) {
  const now = +new Date(at);
  if (c.status === 'resolved') return { firstReview: false, resolution: false, escalation: false, complex: false, seniorReview: false, any: false };
  const past = v => v != null && now > +new Date(v);
  const o = {
    firstReview: !c.firstReviewedAt && past(c.firstReviewDueAt),
    resolution: past(c.resolutionDueAt),
    escalation: past(c.escalationDueAt),
    complex: past(c.complexDueAt),
    seniorReview: past(c.seniorReviewDueAt),
  };
  return { ...o, any: Object.values(o).some(Boolean) };
}

/** Free-text references to evidence the party holds (receipt numbers, photo names): never files, links or data. */
export function evidenceRefs(value) {
  if (value == null) return { ok: true, value: [] };
  if (!Array.isArray(value) || value.length > 5) return { ok: false };
  const out = [];
  for (const v of value) {
    if (typeof v !== 'string') return { ok: false };
    const s = v.trim();
    if (!s || s.length > 200 || /^(data|javascript|blob|file):/i.test(s) || /[<>]/.test(s)) return { ok: false };
    out.push(s);
  }
  return { ok: true, value: out };
}

/** A submission's body. → { ok, value: { reason, explanation, evidenceRefs, idempotencyKey } } | { ok: false, fields } */
export function readSubmission(body, { reasons = null, minExplanation = 3, needKey = true } = {}) {
  const fields = [];
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  const explanation = typeof body?.explanation === 'string' ? body.explanation.trim() : '';
  const key = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  if (reasons && !reasons.includes(reason)) fields.push({ path: 'reason', code: reason ? 'invalid' : 'required' });
  if (explanation.length < minExplanation || explanation.length > 2000) fields.push({ path: 'explanation', code: explanation ? 'length' : 'required' });
  const ev = evidenceRefs(body?.evidenceRefs);
  if (!ev.ok) fields.push({ path: 'evidenceRefs', code: 'invalid' });
  if (needKey && !/^[\w.:-]{8,100}$/.test(key)) fields.push({ path: 'idempotencyKey', code: 'required' });
  if (fields.length) return { ok: false, fields };
  return { ok: true, value: { reason: reasons ? reason : (reason || null), explanation, evidenceRefs: ev.value, idempotencyKey: key } };
}

/** D-R52: a member dispute is standard within the window (inclusive), late after it (escalation pathway). */
export function memberWindow(confirmedAt, at, s) {
  const endsAt = new Date(+new Date(confirmedAt) + s.disputeWindowDays * DAY_MS);
  return { endsAt, within: +new Date(at) <= +endsAt };
}
/** F-M6-5: the partner's expedited window ends at the redemption's correctionWindowEndsAt (inclusive). */
export const partnerWithin = (redemption, at) => +new Date(at) <= +new Date(redemption.correctionWindowEndsAt);
/** D-R55: one appeal within the window after a rejection (inclusive). */
export function appealWindow(decidedAt, s) {
  return new Date(+new Date(decidedAt) + s.appealWindowDays * DAY_MS);
}

/** What a member or partner sees of a case status: never FitFlex's internal stages. */
export function partyStatus(c, party) {
  if (c.status === 'resolved') return 'resolved';
  // A4: an outstanding request to this party shows whatever the internal status (also while escalated).
  if (c.infoRequestedFrom === party) return 'information_needed';
  if (c.status === 'awaiting_information') return 'in_review';
  if (c.status === 'open') return 'received';
  return 'in_review';
}
/** What a member or partner sees of an outcome. */
export function partyOutcome(outcome) {
  if (!outcome) return null;
  return RESTORING_OUTCOMES.includes(outcome) ? 'reward_restored' : 'redemption_stands';
}
