// FitFlex Rewards (internal name Loyalty) · M1 — pure business rules. No I/O; every function is unit-tested in
// specs/loyalty-rules.specs.mjs. Design: docs/loyalty-m1-foundation.md; owner decisions D-R01..D-R16 (2026-12-16).
//
// What lives here, and who uses it when:
//   categories      which member category a check-in belongs to (from the check-in itself, never stored on the member)
//   sources         which ways of recording a visit can earn a stamp (verified QR and browser only in the pilot)
//   graphs          allowed status changes and WHO may make each one (the database enforces the same graphs, not the who)
//   history         "what was true at time T": enablement, campaign status and enrolment periods (§3.2)
//   stampDecision   may this check-in earn a stamp on this enrolment? (used by the M3/4 processor and reconciliation)
//   terms           campaign terms validation, material-change detection (D-R13)
//   inventory       the reservation model and its invariants (D-R08)
//   review          reward review outcomes and how expiry is protected during a review (D-R06)
//   EAT             Africa/Dar_es_Salaam days and months (UTC+3, no daylight saving)
//   capabilities    what owner, manager, staff, admin and member may do (D-R11)
//
// Nothing here creates a subscription, grants access, creates a check-in, payment or payout, or changes settlement.

import { localDay, MEMBER_UTC_OFFSET_MINUTES } from './member-progress.mjs';

// ── Categories (D-R01, D-R02) ─────────────────────────────────────────────────

export const LOYALTY_CATEGORIES = Object.freeze(['direct', 'platform_pass', 'sponsored', 'trainer']);

/** Checkin.subscriptionType → Loyalty category. Unknown types are not a category (never eligible). */
const CATEGORY_OF_TYPE = Object.freeze({
  direct_sub: 'direct',          // a gym's own plan, including custom gym passes (their child subscriptions are direct_sub)
  platform_pass: 'platform_pass',
  roaming_topup: 'platform_pass',
  b2b_benefit: 'sponsored',      // company or insurer funded
  trainer_pass: 'trainer',
  trainer_home: 'trainer',
});

/** The member category of ONE visit, from the check-in row (so it is the category at the time of attendance). */
export function categoryOfCheckin(checkin) {
  return CATEGORY_OF_TYPE[checkin?.subscriptionType] ?? null;
}

/** Categories the platform may allow at all, given the env switches. Trainer is never eligible in the MVP. */
export function platformCategories(env = {}) {
  const out = ['direct'];
  if (env.platformMembers) out.push('platform_pass');
  if (env.sponsoredMembers) out.push('sponsored');
  return out;
}

/**
 * What a campaign may actually use: env ∩ the admin's per-gym allowance ∩ the campaign's terms. A gym can only
 * narrow; it can never widen what FitFlex allows (D-R01).
 */
export function effectiveCategories({ env = {}, allowedCategories = [], eligibleCategories = [] }) {
  const platform = new Set(platformCategories(env));
  const allowed = new Set(allowedCategories);
  return eligibleCategories.filter(c => platform.has(c) && allowed.has(c));
}

// ── Sources (D-R04) ───────────────────────────────────────────────────────────

/** Verified ways a visit is recorded: staff scanned the member, or the member scanned the gym (app or browser). */
export const VERIFIED_SOURCES = Object.freeze(['member_qr_by_staff', 'gym_qr_by_member', 'web_gym_qr_by_member']);
/** Owner/staff typed the visit in by hand: excluded by default, only ever by explicit configuration. */
export const MANUAL_SOURCE = 'owner_manual';
/** admin_backfill (and anything unknown) never earns. */
export const DEFAULT_QUALIFYING_SOURCES = VERIFIED_SOURCES;

// ── Status graphs and who may move them ──────────────────────────────────────

export const ROLES = Object.freeze(['admin', 'owner', 'manager', 'staff', 'member', 'system']);

/** [from, to, roles]. The database copy (migration GRAPHS) has the same pairs. */
export const CAMPAIGN_MOVES = Object.freeze([
  ['draft', 'pending_approval', ['owner', 'manager']],
  ['draft', 'cancelled', ['owner', 'manager', 'admin']],
  ['pending_approval', 'draft', ['owner', 'manager', 'admin']],   // withdraw (partner) or reject (admin)
  ['pending_approval', 'scheduled', ['admin']],                    // FitFlex approval is mandatory (D-R13)
  ['pending_approval', 'cancelled', ['owner', 'admin']],
  ['scheduled', 'active', ['system']],
  ['scheduled', 'paused', ['owner', 'manager', 'admin', 'system']],
  ['scheduled', 'cancelled', ['owner', 'admin']],
  ['active', 'paused', ['owner', 'manager', 'admin', 'system']],
  ['active', 'completed', ['system']],
  ['active', 'cancelled', ['owner', 'admin']],
  ['paused', 'active', ['owner', 'manager', 'admin', 'system']],
  ['paused', 'completed', ['system']],
  ['paused', 'cancelled', ['owner', 'admin']],
]);
export const ENROLMENT_MOVES = Object.freeze([
  ['active', 'left', ['member']],
  ['active', 'removed', ['admin']],
  ['active', 'ended', ['system']],
]);
export const REWARD_MOVES = Object.freeze([
  ['reserved', 'issued', ['system']],
  ['reserved', 'released', ['system', 'member', 'admin']],
  ['issued', 'redeemed', ['owner', 'manager', 'staff']],
  ['issued', 'under_review', ['system', 'admin']],
  ['issued', 'expired', ['system']],
  ['issued', 'voided', ['admin']],
  ['under_review', 'issued', ['admin']],
  ['under_review', 'voided', ['admin']],
]);
export const REVIEW_MOVES = Object.freeze([['open', 'resolved', ['admin']]]);

const moveIn = (moves, from, to) => moves.find(([a, b]) => a === from && b === to) ?? null;

/** Generic: is from → to a move of this graph, and may `role` make it? */
export function checkMove(moves, { from, to, role }) {
  const move = moveIn(moves, from, to);
  if (!move) return { ok: false, error: 'invalid_transition' };
  if (!move[2].includes(role)) return { ok: false, error: 'role_not_allowed' };
  return { ok: true };
}

/** Who holds a paused campaign when `role` pauses it. */
export const holdByOf = role => (role === 'admin' ? 'admin' : role === 'system' ? 'system' : 'owner');

/**
 * Campaign moves, with the hold rules: an admin hold (suspension) is lifted only by an admin; a system hold (gym became
 * ineligible, programme disabled) only by the system or an admin; the partner lifts only their own pause.
 */
export function checkCampaignMove({ from, to, role, holdBy = null }) {
  const base = checkMove(CAMPAIGN_MOVES, { from, to, role });
  if (!base.ok) return base;
  if (from === 'paused' && to === 'active') {
    if (holdBy === 'admin' && role !== 'admin') return { ok: false, error: 'admin_hold' };
    if (holdBy === 'system' && !['system', 'admin'].includes(role)) return { ok: false, error: 'system_hold' };
  }
  return { ok: true };
}

export const checkEnrolmentMove = args => checkMove(ENROLMENT_MOVES, args);
export const checkRewardMove = args => checkMove(REWARD_MOVES, args);
export const checkReviewMove = args => checkMove(REVIEW_MOVES, args);

/** Statuses that hold inventory (D-R08). redeemed stays committed forever. */
export const COMMITTED_REWARD_STATUSES = Object.freeze(['reserved', 'issued', 'under_review', 'redeemed']);
export const LIVE_CAMPAIGN_STATUSES = Object.freeze(['pending_approval', 'scheduled', 'active', 'paused']);

// ── Behaviour of existing rewards under each switch (§3.4) ────────────────────

/**
 * Can this reward be redeemed now? Separate from code expiry (a code is short-lived; the reward has its own expiresAt).
 * `campaign` and `gym` states do NOT block an issued reward: a paused, ended or completed campaign still honours it
 * (D-R05 of M0: earned rewards are never silently removed). Only the redeem switch, review, expiry and status block.
 */
export function redeemable(reward, { now = new Date(), env = {} } = {}) {
  if (!env.loyalty || !env.redeem) return { ok: false, error: 'redemption_disabled' };
  if (!reward) return { ok: false, error: 'not_found' };
  if (reward.status === 'under_review') return { ok: false, error: 'under_review' };
  if (reward.status === 'redeemed') return { ok: false, error: 'already_redeemed' };
  if (reward.status !== 'issued') return { ok: false, error: 'not_issued' };
  if (!reward.expiresAt || +new Date(reward.expiresAt) <= +new Date(now)) return { ok: false, error: 'expired_reward' };
  return { ok: true };
}

/** May the lifecycle job expire this reward now? Never while under review. */
export function expirable(reward, now = new Date()) {
  return reward?.status === 'issued' && Boolean(reward.expiresAt) && +new Date(reward.expiresAt) <= +new Date(now);
}

// ── History: what was true at time T (§3.2) ──────────────────────────────────

const ms = v => +new Date(v);

/**
 * The entity's state at `at` from its LoyaltyEvent rows (any order): the newest event at or before `at`. `initial` is
 * the state before the first event. Returns { state, data }.
 */
export function stateAt(events, at, initial = null) {
  const t = ms(at);
  let best = null;
  for (const e of events || []) {
    if (ms(e.at) <= t && (!best || ms(e.at) > ms(best.at) || (ms(e.at) === ms(best.at) && String(e.id) > String(best.id)))) best = e;
  }
  return best ? { state: best.toState, data: best.data ?? null } : { state: initial, data: null };
}

/** Gym enablement at `at`: { enabled, stampsEnabled, allowedCategories } (all off before the first event). */
export function enablementAt(events, at) {
  const { state, data } = stateAt(events, at, 'disabled');
  return {
    enabled: state === 'enabled',
    stampsEnabled: state === 'enabled' && data?.stampsEnabled !== false,
    allowedCategories: state === 'enabled' && Array.isArray(data?.allowedCategories) ? data.allowedCategories : [],
  };
}

/** Was the campaign 'active' at `at` (from its status events) and inside its window? */
export function campaignActiveAt({ campaign, events, at }) {
  if (!campaign) return false;
  const t = ms(at);
  if (!(t >= ms(campaign.startsAt) && t < ms(campaign.endsAt))) return false;
  return stateAt(events, at, 'draft').state === 'active';
}

/** The member's enrolment PERIOD covering `at`, if any. Each rejoin is its own row, so history survives. */
export function enrolmentAt(enrolments, { userId, campaignId, at }) {
  const t = ms(at);
  return (enrolments || []).find(e => e.userId === userId && e.campaignId === campaignId
    && ms(e.joinedAt) <= t && (e.endedAt == null || t < ms(e.endedAt))) ?? null;
}

// ── Stamp eligibility (FR-03, D-R01, D-R02, D-R04, D-R05) ─────────────────────

/**
 * May `checkin` earn a stamp on `enrolment`? Everything is judged AT THE VISIT TIME (checkin.timestamp), so a visit
 * processed late (a delayed event, downtime, an admin replay) is decided exactly as it would have been at once, and a
 * visit made while the member was not enrolled, the campaign was not active, or the gym's stamps were paused never earns.
 *
 * input: { checkin, campaign, campaignEvents, terms, enrolment, enablementEvents, env, liveEarnDays }
 *   terms           the terms version the enrolment joined under (members keep their terms: D-R13)
 *   liveEarnDays    Set of businessDate strings this enrolment already has a live (unreversed) earn for
 * → { ok: true, category, businessDate } | { ok: false, reason, retry? }
 *   retry: true only for "processing paused" (LOYALTY_STAMPS off): the visit may still earn when processing resumes.
 */
export function stampDecision({ checkin, campaign, campaignEvents = [], terms, enrolment, enablementEvents = [], env = {}, liveEarnDays = new Set() }) {
  if (!env.loyalty || !env.stamps) return { ok: false, reason: 'processing_paused', retry: true };
  if (!checkin?.id || !checkin.timestamp) return { ok: false, reason: 'not_a_visit' };
  if ((checkin.status || 'valid') !== 'valid') return { ok: false, reason: 'checkin_not_valid' };
  if (!campaign || checkin.gymId !== campaign.gymId) return { ok: false, reason: 'wrong_gym' };
  const at = checkin.timestamp;
  const sources = terms?.qualifyingSources || DEFAULT_QUALIFYING_SOURCES;
  if (!checkin.source || !sources.includes(checkin.source)) return { ok: false, reason: 'source_not_qualifying' };
  const category = categoryOfCheckin(checkin);
  if (!category) return { ok: false, reason: 'category_unknown' };
  if (category === 'trainer') return { ok: false, reason: 'trainer_excluded' };
  const enablement = enablementAt(enablementEvents, at);
  if (!enablement.enabled) return { ok: false, reason: 'gym_not_enabled_at_visit' };
  if (!enablement.stampsEnabled) return { ok: false, reason: 'stamps_paused_at_visit' };
  const usable = effectiveCategories({ env, allowedCategories: enablement.allowedCategories, eligibleCategories: terms?.eligibleCategories || [] });
  if (!usable.includes(category)) return { ok: false, reason: 'category_not_eligible' };
  if (!enrolment || enrolment.userId !== checkin.memberId || enrolment.campaignId !== campaign.id
    || !(ms(enrolment.joinedAt) <= ms(at) && (enrolment.endedAt == null || ms(at) < ms(enrolment.endedAt)))) {
    return { ok: false, reason: 'not_enrolled_at_visit' };
  }
  if (!campaignActiveAt({ campaign, events: campaignEvents, at })) return { ok: false, reason: 'campaign_not_active_at_visit' };
  const businessDate = checkin.businessDate || eatDay(at);
  if (liveEarnDays.has(businessDate)) return { ok: false, reason: 'daily_cap' };
  return { ok: true, category, businessDate };
}

/** Live stamp count of an enrolment's ledger (Σ delta; the ledger is the truth, cards are views). */
export const liveStamps = entries => (entries || []).reduce((n, e) => n + Number(e.delta || 0), 0);

/**
 * Positive entries (earn / restore) still standing: not reversed by a later entry. Used for "which days already have a
 * live stamp" (daily cap) and for "what a void reverses".
 */
export function standingEntries(entries) {
  const reversed = new Set((entries || []).filter(e => e.reversesEntryId).map(e => e.reversesEntryId));
  return (entries || []).filter(e => (e.entryType === 'earn' || e.entryType === 'restore') && !reversed.has(e.id));
}

/** The businessDates with a live stamp (earn or restored earn). */
export function liveEarnDaysOf(entries) {
  // Reverse and restore entries carry the check-in id of the earn they follow, so the day comes from that earn.
  const dayOfCheckin = new Map((entries || []).filter(e => e.entryType === 'earn').map(e => [e.checkinId, e.businessDate]));
  return new Set(standingEntries(entries).map(e => dayOfCheckin.get(e.checkinId)).filter(Boolean));
}

/**
 * D-R06: a stamp that counted towards an issued reward was reversed. → the reward status to move to and the review
 * kind to open, or null when nothing changes.
 *   issued and the remaining stamps still meet the threshold → nothing
 *   issued and short → under_review (redemption blocked) with kind stamp_reversed_before_redemption
 *   redeemed → stays redeemed; open stamp_reversed_after_redemption for investigation
 *   reserved / any other → nothing (progress simply goes down)
 */
export function rewardEffectOfReversal({ reward, liveAfter, stampsRequired }) {
  if (!reward) return null;
  if (reward.status === 'issued') return liveAfter >= stampsRequired ? null : { toStatus: 'under_review', reviewKind: 'stamp_reversed_before_redemption' };
  if (reward.status === 'redeemed') return { toStatus: null, reviewKind: 'stamp_reversed_after_redemption' };
  return null;
}

// ── Reviews (D-R06) ───────────────────────────────────────────────────────────

export const REVIEW_DEADLINE_DAYS = 14;
/** The least time a member gets to redeem after a review gives the reward back. */
export const POST_REVIEW_MIN_DAYS = 7;
const DAY_MS = 86_400_000;

export const reviewDeadline = (openedAt, days = REVIEW_DEADLINE_DAYS) => new Date(ms(openedAt) + days * DAY_MS);

/** Which resolutions fit which review, and what each does to the reward. */
const RESOLUTIONS = Object.freeze({
  stamp_reversed_before_redemption: { reinstated: 'issued', kept: 'issued', voided: 'voided' },
  admin_opened: { reinstated: 'issued', kept: 'issued', voided: 'voided' },
  // Redeemed is history: the record stays; the review only documents the investigation. No member is charged (D-R06.5).
  stamp_reversed_after_redemption: { no_action: null },
});

/** → { ok, rewardStatus } | { ok: false, error }. A reason of 3+ characters is required. */
export function checkResolution({ kind, resolution, reason }) {
  const map = RESOLUTIONS[kind];
  if (!map) return { ok: false, error: 'invalid_kind' };
  if (!(resolution in map)) return { ok: false, error: 'resolution_not_allowed' };
  if (typeof reason !== 'string' || reason.trim().length < 3) return { ok: false, error: 'reason_required' };
  return { ok: true, rewardStatus: map[resolution] };
}

/**
 * Expiry protection: a review never eats the member's time. When a reward goes back to issued, it keeps the time it
 * had left when the review opened, counted from the resolution, and never less than POST_REVIEW_MIN_DAYS.
 */
export function expiryAfterReview({ expiresAtOpen, openedAt, resolvedAt, minDays = POST_REVIEW_MIN_DAYS }) {
  const remaining = Math.max(0, ms(expiresAtOpen) - ms(openedAt));
  return new Date(ms(resolvedAt) + Math.max(remaining, minDays * DAY_MS));
}

// ── Terms (FR-01, D-R13, D-R15) ──────────────────────────────────────────────

export const TERMS_LIMITS = Object.freeze({
  stampsRequired: [2, 50], rewardValidityDays: [1, 365], estimatedCostTzs: [0, 10_000_000], inventoryTotal: [1, 100_000],
  maxCampaignDays: 366, nameMax: 80, descriptionMax: 500, termsMax: 2000,
});

const bilingual = (v, max) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'required' };
  const en = typeof v.en === 'string' ? v.en.trim() : '';
  const sw = typeof v.sw === 'string' ? v.sw.trim() : '';
  if (!en || !sw) return { error: 'en_and_sw_required' };
  if (en.length > max || sw.length > max) return { error: 'too_long' };
  return { value: { en, sw } };
};
const intIn = (v, [lo, hi]) => Number.isInteger(v) && v >= lo && v <= hi;

/**
 * Validate a campaign's terms and window. `allowedCategories` is the gym's admin allowance, `env` the switches,
 * `allowManual` whether FitFlex configured manual visits to count (false in the pilot: D-R04).
 * → { values } | { fields: [{ path, code }] }
 */
export function validateTerms(input, { env = {}, allowedCategories = ['direct'], allowManual = false, now = new Date(), isNew = true } = {}) {
  const b = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const fields = []; const values = {};
  const bad = (path, code) => fields.push({ path, code });
  for (const [key, max] of [['name', TERMS_LIMITS.nameMax], ['description', TERMS_LIMITS.descriptionMax], ['rewardName', TERMS_LIMITS.nameMax],
    ['rewardDescription', TERMS_LIMITS.descriptionMax], ['terms', TERMS_LIMITS.termsMax]]) {
    const r = bilingual(b[key], max);
    if (r.error) bad(key, r.error); else values[key] = r.value;
  }
  for (const key of ['stampsRequired', 'rewardValidityDays', 'estimatedCostTzs', 'inventoryTotal']) {
    if (!intIn(b[key], TERMS_LIMITS[key])) bad(key, 'out_of_range'); else values[key] = b[key];
  }
  if (b.rewardType !== undefined && b.rewardType !== 'in_kind') bad('rewardType', 'not_allowed'); // D-R15
  values.rewardType = 'in_kind';
  if (b.visibility !== undefined && !['public', 'members_only'].includes(b.visibility)) bad('visibility', 'invalid');
  values.visibility = b.visibility ?? 'public';
  const sources = b.qualifyingSources ?? [...DEFAULT_QUALIFYING_SOURCES];
  if (!Array.isArray(sources) || !sources.length || sources.some(s => ![...VERIFIED_SOURCES, MANUAL_SOURCE].includes(s))) bad('qualifyingSources', 'invalid');
  else if (sources.includes(MANUAL_SOURCE) && !allowManual) bad('qualifyingSources', 'manual_not_allowed');
  else values.qualifyingSources = [...new Set(sources)];
  const cats = b.eligibleCategories ?? ['direct'];
  if (!Array.isArray(cats) || !cats.length || cats.some(c => !LOYALTY_CATEGORIES.includes(c))) bad('eligibleCategories', 'invalid');
  else if (cats.includes('trainer')) bad('eligibleCategories', 'trainer_excluded');
  else if (effectiveCategories({ env, allowedCategories, eligibleCategories: cats }).length !== new Set(cats).size) bad('eligibleCategories', 'category_not_allowed');
  else values.eligibleCategories = [...new Set(cats)];
  const s = new Date(b.startsAt); const e = new Date(b.endsAt);
  if (Number.isNaN(+s)) bad('startsAt', 'invalid');
  if (Number.isNaN(+e)) bad('endsAt', 'invalid');
  if (!Number.isNaN(+s) && !Number.isNaN(+e)) {
    if (+e <= +s) bad('endsAt', 'before_start');
    else if (+e - +s > TERMS_LIMITS.maxCampaignDays * DAY_MS) bad('endsAt', 'too_long');
    if (isNew && +s < +new Date(now) - 5 * 60_000) bad('startsAt', 'in_past');
    values.startsAt = s; values.endsAt = e;
  }
  return fields.length ? { fields } : { values };
}

/** Changes that need FitFlex to approve again (D-R13). Wording-only changes to name/description do not. */
export const MATERIAL_TERMS_KEYS = Object.freeze(['stampsRequired', 'rewardValidityDays', 'eligibleCategories', 'qualifyingSources',
  'rewardName', 'rewardDescription', 'terms', 'rewardType', 'estimatedCostTzs']);
const same = (a, b) => JSON.stringify(Array.isArray(a) ? [...a].sort() : a) === JSON.stringify(Array.isArray(b) ? [...b].sort() : b);
export function materialChanges(oldTerms, newTerms) {
  return MATERIAL_TERMS_KEYS.filter(k => k in (newTerms || {}) && !same(oldTerms?.[k], newTerms[k]));
}

// ── Inventory (D-R08) ─────────────────────────────────────────────────────────

/**
 * The inventory picture of one campaign from its rewards (each enrolment holds one reservation).
 *   total                configured inventory
 *   committed            reserved + issued + under_review + redeemed (what the database counter holds)
 *   available            total − committed: capacity left for NEW enrolments
 *   reservedProgressing  cards still collecting stamps
 *   issuedOutstanding    earned, not yet redeemed
 *   underReview          earned, blocked by a review
 *   redeemed             handed over; never comes back
 *   released / expired / voided   reservations given back (withdrawal, campaign ended, reward expired, voided)
 * `ok` is the invariant check: committed ≤ total and the counter (when given) equals the recount.
 */
export function inventoryBreakdown({ inventoryTotal, rewards = [], committedCount = null }) {
  const n = s => rewards.filter(r => r.status === s).length;
  const view = {
    total: inventoryTotal, reservedProgressing: n('reserved'), issuedOutstanding: n('issued'), underReview: n('under_review'),
    redeemed: n('redeemed'), released: n('released'), expired: n('expired'), voided: n('voided'),
  };
  view.committed = view.reservedProgressing + view.issuedOutstanding + view.underReview + view.redeemed;
  view.available = Math.max(0, inventoryTotal - view.committed);
  view.ok = view.committed <= inventoryTotal && (committedCount == null || committedCount === view.committed);
  return view;
}

/** May the partner set inventory to `next`? Never below what is already committed (existing commitments stand). */
export function checkInventoryChange({ next, committed }) {
  if (!intIn(next, TERMS_LIMITS.inventoryTotal)) return { ok: false, error: 'out_of_range' };
  if (next < committed) return { ok: false, error: 'below_committed', committed };
  return { ok: true };
}

/** Which reservations are released when, and by whom (the 'reserved' → 'released' reasons). */
export const RELEASE_REASONS = Object.freeze(['member_left', 'member_removed', 'campaign_ended', 'campaign_cancelled']);

// ── EAT dates ─────────────────────────────────────────────────────────────────

export const LOYALTY_TIME_ZONE = 'Africa/Dar_es_Salaam';
const OFFSET_MS = MEMBER_UTC_OFFSET_MINUTES * 60_000;
/** EAT calendar day ("YYYY-MM-DD") of an instant. Check-ins carry it already as businessDate. */
export const eatDay = ts => localDay(ts);
/** EAT calendar month ("YYYY-MM"). */
export const eatMonth = ts => localDay(ts).slice(0, 7);
/** UTC instants bounding an EAT day: [start, end). */
export function eatDayBounds(day) {
  const start = new Date(Date.parse(`${day}T00:00:00Z`) - OFFSET_MS);
  return { start, end: new Date(+start + DAY_MS) };
}
/** UTC instants bounding an EAT month: [start, end). */
export function eatMonthBounds(month) {
  const [y, m] = month.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1) - OFFSET_MS);
  const end = new Date(Date.UTC(y, m, 1) - OFFSET_MS);
  return { start, end };
}

// ── Capabilities (D-R11) ──────────────────────────────────────────────────────

/** Gym staff ACL scopes Loyalty adds (owner-staff-service GYM_STAFF_ACL_SCOPES). */
export const STAFF_SCOPE_REDEEM = 'loyalty_redeem';
export const STAFF_SCOPE_MANAGE = 'loyalty_manage';

/** A gym-side user's Loyalty role: owner, manager (loyalty_manage), staff (loyalty_redeem), or null. */
export function gymLoyaltyRole(user) {
  if (user?.userType === 'gym_operator') return 'owner';
  if (user?.userType !== 'gym_staff') return null;
  const acl = Array.isArray(user.aclPermissions) ? user.aclPermissions : [];
  if (acl.includes(STAFF_SCOPE_MANAGE)) return 'manager';
  if (acl.includes(STAFF_SCOPE_REDEEM)) return 'staff';
  return null;
}

export const CAPABILITIES = Object.freeze({
  'campaign.manage': ['owner', 'manager'],           // create, edit drafts, submit, pause/resume own pause
  'campaign.cancel': ['owner'],
  'campaign.inventory': ['owner', 'manager'],        // raise inventory (never below committed)
  'campaign.approve': ['admin'],
  'campaign.suspend': ['admin'],
  'report.view': ['owner', 'manager', 'admin'],
  'participants.view': ['owner', 'manager', 'admin'], // minimal fields only (D-R10)
  'reward.redeem': ['owner', 'manager', 'staff'],    // staff see only what fulfilment needs
  'stamps.adjust': ['admin'],
  'reward.review': ['admin'],
  'gym.enable': ['admin'],
  'enrolment.self': ['member'],
});
export const can = (role, capability) => Boolean(CAPABILITIES[capability]?.includes(role));
