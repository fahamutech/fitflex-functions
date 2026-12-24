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

/**
 * [from, to, roles]. The database copy (M2 migration 20270317090000 GRAPHS) has the same pairs.
 * M2 (D-R19): a campaign that ran never jumps straight to completed / cancelled. It goes to `closing` (attendance over,
 * outstanding reservations kept) and is finalised by the system only after a reconciliation run covering its whole
 * window has finished with nothing left to decide. Rejection is pending_approval → draft with the terms `rejected`.
 */
export const CAMPAIGN_MOVES = Object.freeze([
  ['draft', 'pending_approval', ['owner']],                       // D-R81: only the owner submits
  ['draft', 'cancelled', ['owner', 'manager', 'admin']],          // manager: discard of own never-submitted draft only (D-R93, service)
  ['pending_approval', 'draft', ['owner', 'admin']],              // withdraw (owner only, D-R92) or reject (admin)
  ['pending_approval', 'scheduled', ['admin']],                    // FitFlex approval is mandatory (D-R13)
  ['pending_approval', 'cancelled', ['owner', 'admin']],
  ['scheduled', 'active', ['system']],
  ['scheduled', 'paused', ['owner', 'manager', 'admin', 'system']],
  ['scheduled', 'cancelled', ['owner', 'admin']],                  // only while nothing is committed (database check)
  ['scheduled', 'closing', ['owner', 'admin', 'system']],
  ['active', 'paused', ['owner', 'manager', 'admin', 'system']],
  ['active', 'closing', ['owner', 'admin', 'system']],             // end reached (system) or cancelled (owner/admin)
  ['paused', 'active', ['owner', 'manager', 'admin', 'system']],
  ['paused', 'closing', ['owner', 'admin', 'system']],
  ['closing', 'completed', ['system']],
  ['closing', 'cancelled', ['system']],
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
  // M6a (D-R47): only an approved correction (FitFlex admin with loyalty_redemption_admin) restores a redeemed reward.
  ['redeemed', 'issued', ['admin']],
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
 * Why a campaign is paused (D-R18). `voluntary` is the partner's own pause; the rest are FitFlex's. The system uses
 * commercial_restriction when the gym stops passing the gym gate.
 */
export const HOLD_KINDS = Object.freeze(['voluntary', 'commercial_restriction', 'admin_suspension', 'suspected_fraud',
  'safety_compliance', 'permanent_closure']);
export const ADMIN_HOLD_KINDS = Object.freeze(HOLD_KINDS.filter(k => k !== 'voluntary'));
/**
 * Redemption of rewards ALREADY ISSUED while the campaign is held (D-R18). Issued rewards are never removed by a hold.
 *   allowed  the member can still redeem (ordinary voluntary pause)
 *   blocked  redemption stops; the time counts as a redemption interruption, so the reward's validity is protected (D-R17)
 * commercial_restriction and admin_suspension are `blocked` until an administrator resolves the case: the instructions
 * do not say whether they allow redemption, so the safer reading is used and listed for the founder (report §17).
 * Blocking never moves the cost of the reward to FitFlex.
 */
export const HOLD_REDEMPTION = Object.freeze({
  voluntary: 'allowed', commercial_restriction: 'blocked', admin_suspension: 'blocked', suspected_fraud: 'blocked',
  safety_compliance: 'blocked', permanent_closure: 'blocked',
});
export const holdBlocksRedemption = kind => HOLD_REDEMPTION[kind] === 'blocked';

/**
 * Campaign moves, with the hold rules: an admin hold (suspension) is lifted only by an admin; a system hold (gym became
 * ineligible, programme disabled) only by the system or an admin; the partner lifts only their own pause.
 */
export function checkCampaignMove({ from, to, role, holdBy = null, holdKind = null }) {
  const base = checkMove(CAMPAIGN_MOVES, { from, to, role });
  if (!base.ok) return base;
  if (from === 'paused' && to === 'active') {
    if (holdKind === 'permanent_closure') return { ok: false, error: 'closure_permanent' };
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
/** Ended for attendance but not yet finalised: reservations are kept (D-R19). Not "live": the gym may start another. */
export const CLOSING_STATUS = 'closing';
export const FINAL_CAMPAIGN_STATUSES = Object.freeze(['completed', 'cancelled']);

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
  // A cancellation ends attendance at the moment of cancelling (D-R19): later visits never count.
  if (campaign.attendanceCutoffAt && t >= ms(campaign.attendanceCutoffAt)) return false;
  // closing is entered at or after the cut-off; a visit before it was made while the campaign was still running.
  const state = stateAt(events, at, 'draft').state;
  return state === 'active';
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
export function stampDecision({ checkin, campaign, campaignEvents = [], terms, enrolment, enablementEvents = [], env = {}, liveEarnDays = new Set(), platformEvents }) {
  if (!env.loyalty || !env.stamps) return { ok: false, reason: 'processing_paused', retry: true };
  // M2: with the platform history given, the programme and the category switches are read AT THE VISIT. A pause of
  // processing alone (LOYALTY_STAMPS) never disqualifies: only the processing time differs.
  let visitEnv = env;
  if (platformEvents !== undefined && checkin?.timestamp) {
    const p = platformAt(platformEvents, checkin.timestamp);
    if (!p.programme) return { ok: false, reason: 'programme_off_at_visit' };
    visitEnv = p.env;
  }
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
  const usable = effectiveCategories({ env: visitEnv, allowedCategories: enablement.allowedCategories, eligibleCategories: terms?.eligibleCategories || [] });
  if (!usable.includes(category)) return { ok: false, reason: 'category_not_eligible' };
  if (!enrolment || enrolment.userId !== checkin.memberId || enrolment.campaignId !== campaign.id
    || !(ms(enrolment.joinedAt) <= ms(at) && (enrolment.endedAt == null || ms(at) < ms(enrolment.endedAt)))) {
    return { ok: false, reason: 'not_enrolled_at_visit' };
  }
  if (!campaignActiveAt({ campaign, events: campaignEvents, at })) {
    const held = stateAt(campaignEvents, at, 'draft');
    const hold = held.state === 'paused' ? held.data?.holdBy : null;
    return { ok: false, reason: hold === 'system' || hold === 'admin' ? 'gym_restricted_at_visit' : 'campaign_not_active_at_visit' };
  }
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

// ── Redemption interruptions and expiry protection (D-R17) ─────────────────────

/** Minimum time a member gets to redeem after redemption is restored (D-R17: at least 7 days). */
export const RESTORE_MIN_DAYS = 7;

/**
 * Merge interruption periods into disjoint ones. Open periods (endedAt null) run to +∞. Overlapping or touching periods
 * become one, so two causes at once (a global switch and a campaign suspension) never extend a reward twice.
 * → [{ from: Date, to: Date|null }] sorted.
 */
export function mergeInterruptions(periods) {
  const rows = (periods || []).map(p => ({ from: ms(p.startedAt ?? p.from), to: p.endedAt ?? p.to ?? null }))
    .map(p => ({ from: p.from, to: p.to == null ? Infinity : ms(p.to) }))
    .filter(p => Number.isFinite(p.from) && p.to >= p.from)
    .sort((a, b) => a.from - b.from);
  const out = [];
  for (const p of rows) {
    const last = out[out.length - 1];
    if (last && p.from <= last.to) last.to = Math.max(last.to, p.to);
    else out.push({ ...p });
  }
  return out.map(p => ({ from: new Date(p.from), to: Number.isFinite(p.to) ? new Date(p.to) : null }));
}

/**
 * The expiry a reward should have, computed from its ORIGINAL expiry and every interruption that touched it (D-R17).
 * Deterministic: the same inputs always give the same answer, so re-running never extends twice.
 *   - Periods before the reward was issued count only from issuedAt.
 *   - A period that starts at or after the reward's (already adjusted) expiry is ignored: a reward that had legitimately
 *     expired before the interruption is not brought back.
 *   - After each finished period the member gets the time they had left when it started, and never less than minDays.
 *   - While a period is still open the reward cannot expire: { open: true } and expiresAt stays as computed so far.
 * → { expiresAt: Date, open: boolean, applied: [{ from, to, remainingMs, newExpiresAt }] }
 */
export function protectedExpiry({ originalExpiresAt, issuedAt, interruptions = [], minDays = RESTORE_MIN_DAYS, floors = [] }) {
  let expiry = ms(originalExpiresAt);
  const start = issuedAt == null ? -Infinity : ms(issuedAt);
  const applied = [];
  const floorsApplied = [];
  let open = false;
  // D-R67: incident floors join the interruptions in time order, so holds, interruptions and earlier floors are all
  // counted before a later one. A floor only counts if the reward was still valid when it was checked (no revival).
  const steps = [
    ...mergeInterruptions(interruptions).map(p => ({ kind: 'period', t: ms(p.from), p })),
    ...(floors || []).map(f => ({ kind: 'floor', t: ms(f.at), f })),
  ].sort((a, b) => a.t - b.t || (a.kind === 'period' ? -1 : 1));
  for (const s of steps) {
    if (s.kind === 'floor') {
      const at = ms(s.f.at);
      const checked = ms(s.f.validAt ?? s.f.at);
      if (!Number.isFinite(at) || checked < start || checked >= expiry) continue;
      const floor = at + Number(s.f.days) * DAY_MS;
      if (floor > expiry) {
        floorsApplied.push({ id: s.f.id ?? null, at: new Date(at), previousExpiresAt: new Date(expiry), newExpiresAt: new Date(floor) });
        expiry = floor;
      } else floorsApplied.push({ id: s.f.id ?? null, at: new Date(at), previousExpiresAt: new Date(expiry), newExpiresAt: new Date(expiry), longer: true });
      continue;
    }
    const p = s.p;
    const from = Math.max(ms(p.from), start);
    const to = p.to == null ? Infinity : ms(p.to);
    if (to <= from) continue;
    if (from >= expiry) continue;            // it had already expired: nothing to protect
    if (!Number.isFinite(to)) { open = true; break; }
    const remainingMs = expiry - from;
    expiry = to + Math.max(remainingMs, minDays * DAY_MS);
    applied.push({ from: new Date(from), to: new Date(to), remainingMs, newExpiresAt: new Date(expiry) });
  }
  return { expiresAt: new Date(expiry), open, applied, floorsApplied };
}

/** Stable key of the periods an expiry was computed from (LoyaltyRewardExpiryAdjustment.basisKey). */
export function interruptionBasisKey(applied) {
  return (applied || []).map(a => `${ms(a.from)}-${ms(a.to)}`).join('|') || 'none';
}

/** Basis key of an expiry computed from periods and incident floors; unchanged for rewards without floors. */
export function expiryBasisKey(applied, floorsApplied = []) {
  const base = `periods:${interruptionBasisKey(applied)}`;
  const f = (floorsApplied || []).filter(x => !x.longer).map(x => `${ms(x.at)}`);
  return f.length ? `${base}|floors:${f.join('|')}` : base;
}

// ── Platform availability history (M1 follow-up: historical eligibility) ──────

/**
 * Loyalty availability at `at`, from 'platform' LoyaltyEvent rows the lifecycle processor writes whenever it sees the
 * switches change (data = loyaltyFlags()). Before the first record Loyalty was never on.
 * → { programme: boolean, stamps: boolean, redeem: boolean, env }
 */
export function platformAt(events, at) {
  const { state, data } = stateAt(events, at, 'off');
  const env = state === 'on' && data && typeof data === 'object' ? data : {};
  return { programme: state === 'on', stamps: Boolean(env.stamps), redeem: Boolean(env.redeem), env };
}

/**
 * Every reason a visit can fail to qualify, separated (M1 follow-up). Distinguishes what was true AT THE VISIT from what
 * is true NOW, which is what decides "never" versus "later":
 *   programme_off_at_visit        the whole programme (LOYALTY) was off when the visit happened: never earns
 *   processing_paused (retry)     stamp processing (LOYALTY_STAMPS) is off now: the visit is decided when it resumes
 *   gym_not_enabled_at_visit      FitFlex had not enabled the gym
 *   stamps_paused_at_visit        stamping at that gym was switched off
 *   campaign_not_active_at_visit  the campaign was paused (any hold), not started, or over
 *   category_not_eligible         the member's category was not allowed then (env switch, gym allowance or terms)
 *   gym_restricted_at_visit       the partner was under a FitFlex restriction (a system or admin hold on the campaign)
 * Suspended or closed gyms take no check-in at all (check-in service, R-05), so no visit exists to judge.
 */
export const INELIGIBILITY_REASONS = Object.freeze(['processing_paused', 'programme_off_at_visit', 'not_a_visit', 'checkin_not_valid',
  'wrong_gym', 'source_not_qualifying', 'category_unknown', 'trainer_excluded', 'gym_not_enabled_at_visit', 'stamps_paused_at_visit',
  'category_not_eligible', 'not_enrolled_at_visit', 'gym_restricted_at_visit', 'campaign_not_active_at_visit', 'daily_cap']);

// ── Finalisation (D-R19) ───────────────────────────────────────────────────────

/**
 * May a closing campaign be finalised with this reconciliation run? Mirrors the database check (loyalty_campaign_guard):
 * the run belongs to the campaign, has finished, says nothing is left to decide, covers [startsAt, attendanceCutoffAt]
 * and started after the cut-off (so every delayed event for the window had the chance to arrive).
 */
export function finalisationReady({ campaign, run }) {
  if (!campaign || campaign.status !== 'closing') return { ok: false, error: 'not_closing' };
  if (!run) return { ok: false, error: 'awaiting_reconciliation' };
  if (run.campaignId !== campaign.id) return { ok: false, error: 'run_other_campaign' };
  if (run.status !== 'finished') return { ok: false, error: 'run_not_finished' };
  if (!run.finalisable || Number(run.openItems || 0) > 0) return { ok: false, error: 'open_items' };
  if (ms(run.windowFrom) > ms(campaign.startsAt) || ms(run.windowTo) < ms(campaign.attendanceCutoffAt)) return { ok: false, error: 'window_not_covered' };
  if (ms(run.startedAt) < ms(campaign.attendanceCutoffAt)) return { ok: false, error: 'run_before_cutoff' };
  return { ok: true };
}

// ── Inactive reservations (D-R20) ──────────────────────────────────────────────

/**
 * Reporting only: reservations are never forfeited for inactivity (D-R20; a future policy needs founder approval).
 * enrolments: [{ id, joinedAt, status }], firstStampAt: Map(enrolmentId → Date), inactiveDays threshold for "inactive".
 */
export function enrolmentActivity({ enrolments = [], firstStampAt = new Map(), lastStampAt = new Map(), now = new Date(), inactiveDays = 30 }) {
  const active = enrolments.filter(e => e.status === 'active');
  const zero = active.filter(e => !firstStampAt.has(e.id));
  const waits = enrolments.filter(e => firstStampAt.has(e.id)).map(e => ms(firstStampAt.get(e.id)) - ms(e.joinedAt));
  const cutoff = ms(now) - inactiveDays * DAY_MS;
  const inactive = active.filter(e => ms(lastStampAt.get(e.id) ?? e.joinedAt) < cutoff);
  return {
    activeEnrolments: active.length,
    zeroStampEnrolments: zero.length,
    averageDaysToFirstStamp: waits.length ? Math.round((waits.reduce((a, b) => a + b, 0) / waits.length / DAY_MS) * 10) / 10 : null,
    inactiveEnrolments: inactive.length,
    inactiveDays,
  };
}

// ── Terms (FR-01, D-R13, D-R15) ──────────────────────────────────────────────

/** M5B defaults (D-R38): one verified FitFlex Pass visit in the last 30 days. */
export const PASS_DEFAULTS = Object.freeze({ visits: 1, windowDays: 30 });
export const PASS_WINDOWS = Object.freeze([7, 14, 30, 60, 90]);
/** D-R41 pilot ceiling for historical welcome credits. */
export const WELCOME_MAX = 3;

/** Which audiences a campaign actually admits now (D-R39): its categories within FitFlex's ceilings. */
export function audienceOf({ env = {}, enablement, terms }) {
  const cats = effectiveCategories({ env, allowedCategories: enablement?.allowedCategories || [], eligibleCategories: terms?.eligibleCategories || [] });
  return { direct: cats.includes('direct'), pass: cats.includes('platform_pass') };
}

/**
 * O-1 — what the card should tell a member taking part whose FitFlex Pass has ended. Pure.
 * 'pass_ended' when the campaign takes FitFlex Pass members, the member held a FitFlex Pass (or top-up) at some point, none
 * is active now, and they have no active direct membership here that this campaign also takes. New visits then cannot
 * earn stamps (a stamp is judged at the visit, D-R21), but progress and any earned reward are kept and redemption is not
 * affected. Otherwise null (a direct-only card already says membership_expired through its eligibility).
 * memberships: the member's subscriptions with their effective status, as the eligibility facts load them.
 */
export function membershipNoticeOf({ env = {}, enablement, terms, campaign, memberships = [], now = new Date() }) {
  const aud = audienceOf({ env, enablement, terms });
  if (!aud.pass) return null;
  const started = s => !s.startedAt || ms(s.startedAt) <= ms(now);
  const isPass = s => s.type === 'platform_pass' || s.type === 'roaming_topup';
  if (memberships.some(s => isPass(s) && s.status === 'active' && started(s))) return null;
  if (!memberships.some(isPass)) return null;
  // A3 (founder, 2026-12-21): four situations, never implying a membership counts where only Pass visits do.
  //  pass_ended_pass_only          only visits with an active Pass count for this card
  //  pass_ended                    a Pass or a membership at this gym counts; the member has neither now
  //  pass_ended_membership_counts  the member's active membership at this gym keeps counting
  //  pass_ended_reward_kept        (set by the card, not here) a completed card's issued reward stays valid
  // Earned rewards at the gym are also counted on an in-progress card (`heldRewards`): an ended Pass never affects them.
  if (!aud.direct) return 'pass_ended_pass_only';
  if (memberships.some(s => s.type === 'direct_sub' && s.homeGymId === campaign?.gymId && s.status === 'active' && started(s))) return 'pass_ended_membership_counts';
  return 'pass_ended';
}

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
export function validateTerms(input, { env = {}, allowedCategories = ['direct'], allowManual = false, now = new Date(), isNew = true, limits = {} } = {}) {
  const b = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const fields = []; const values = {};
  const bad = (path, code) => fields.push({ path, code });
  // Limits can be narrowed (never widened beyond TERMS_LIMITS, which the database CHECKs also hold).
  const L = { ...TERMS_LIMITS };
  for (const [k, v] of Object.entries(limits || {})) {
    if (Array.isArray(TERMS_LIMITS[k]) && Array.isArray(v)) L[k] = [Math.max(TERMS_LIMITS[k][0], v[0]), Math.min(TERMS_LIMITS[k][1], v[1])];
    else if (typeof TERMS_LIMITS[k] === 'number' && Number.isInteger(v)) L[k] = Math.min(TERMS_LIMITS[k], v);
  }
  // Pilot: partner-funded, in-kind, one per member, not transferable, no cash alternative, no entitlement (D-R15).
  for (const key of ['cashValue', 'cashAlternative', 'transferable', 'entitlement', 'passDays', 'discountPercent', 'points']) {
    if (b[key] !== undefined && b[key] !== null && b[key] !== false) bad(key, 'not_allowed');
  }
  if (b.fundedBy !== undefined && b.fundedBy !== 'partner') bad('fundedBy', 'not_allowed');
  if (b.rewardsPerMember !== undefined && b.rewardsPerMember !== 1) bad('rewardsPerMember', 'not_allowed');
  if (b.maxStampsPerDay !== undefined && b.maxStampsPerDay !== 1) bad('maxStampsPerDay', 'not_allowed');
  if (b.rewardImageUrl !== undefined && b.rewardImageUrl !== null) {
    if (typeof b.rewardImageUrl !== 'string' || b.rewardImageUrl.length > 1000 || !/^https:\/\/[^\s]+$/.test(b.rewardImageUrl)) bad('rewardImageUrl', 'invalid');
    else values.rewardImageUrl = b.rewardImageUrl;
  } else values.rewardImageUrl = null;
  for (const [key, max] of [['name', L.nameMax], ['description', L.descriptionMax], ['rewardName', L.nameMax],
    ['rewardDescription', L.descriptionMax], ['terms', L.termsMax]]) {
    const r = bilingual(b[key], max);
    if (r.error) bad(key, r.error); else values[key] = r.value;
  }
  for (const key of ['stampsRequired', 'rewardValidityDays', 'estimatedCostTzs', 'inventoryTotal']) {
    if (!intIn(b[key], L[key])) bad(key, 'out_of_range'); else values[key] = b[key];
  }
  if (b.rewardType !== undefined && b.rewardType !== 'in_kind') bad('rewardType', 'not_allowed'); // D-R15
  values.rewardType = 'in_kind';
  if (b.visibility !== undefined && !['public', 'members_only'].includes(b.visibility)) bad('visibility', 'invalid');
  values.visibility = b.visibility ?? 'public';
  const sources = b.qualifyingSources ?? [...DEFAULT_QUALIFYING_SOURCES];
  if (!Array.isArray(sources) || !sources.length || sources.some(s => ![...VERIFIED_SOURCES, MANUAL_SOURCE].includes(s))) bad('qualifyingSources', 'invalid');
  else if (sources.includes(MANUAL_SOURCE) && !allowManual) bad('qualifyingSources', 'manual_not_allowed');
  else values.qualifyingSources = [...new Set(sources)];
  // M5B (D-R37, D-R38, D-R41): who may join through recent FitFlex Pass visits, and optional welcome credits.
  const passVisits = b.passVisitsRequired ?? PASS_DEFAULTS.visits;
  if (!Number.isInteger(passVisits) || passVisits < 1 || passVisits > 10) bad('passVisitsRequired', 'out_of_range'); else values.passVisitsRequired = passVisits;
  const passWindow = b.passWindowDays ?? PASS_DEFAULTS.windowDays;
  if (!PASS_WINDOWS.includes(passWindow)) bad('passWindowDays', 'invalid'); else values.passWindowDays = passWindow;
  const welcome = b.welcomeCredits ?? 0;
  if (!Number.isInteger(welcome) || welcome < 0 || welcome > WELCOME_MAX) bad('welcomeCredits', 'out_of_range');
  else if (welcome > 0 && !env.welcomeCredits) bad('welcomeCredits', 'not_allowed');
  else if (Number.isInteger(b.stampsRequired) && welcome >= b.stampsRequired) bad('welcomeCredits', 'not_below_target');
  else values.welcomeCredits = welcome;
  // M7-1B (D-R87, G8): optional campaign objective, for planning and review only; no rule reads it.
  if (b.objective !== undefined && b.objective !== null && !CAMPAIGN_OBJECTIVES.includes(b.objective)) bad('objective', 'invalid');
  else values.objective = b.objective ?? null;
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
    else if (+e - +s > L.maxCampaignDays * DAY_MS) bad('endsAt', 'too_long');
    if (isNew && +s < +new Date(now) - 5 * 60_000) bad('startsAt', 'in_past');
    values.startsAt = s; values.endsAt = e;
  }
  return fields.length ? { fields } : { values };
}

/** Changes that need FitFlex to approve again (D-R13). Wording-only changes to name/description do not. */
export const MATERIAL_TERMS_KEYS = Object.freeze(['stampsRequired', 'rewardValidityDays', 'eligibleCategories', 'qualifyingSources',
  'passVisitsRequired', 'passWindowDays', 'welcomeCredits',
  'rewardName', 'rewardDescription', 'terms', 'rewardType', 'estimatedCostTzs', 'endsAt']);

/**
 * How each change to a running campaign is treated (M2 §6). Every revision of terms needs FitFlex approval; `material`
 * marks what the reviewer must look at. Members already enrolled keep the terms they joined under (enrolment.termsId),
 * so a revision only ever applies to future enrolments: no retrospective disadvantage.
 *   via: 'revision'   new terms version → pending_approval → approved (supersedes the previous approved version)
 *        'direct'     its own audited operation, no approval (it cannot disadvantage anyone)
 *        'never'      refused once submitted (database guard)
 */
export const CHANGE_POLICY = Object.freeze({
  rewardType: { via: 'never', note: 'in_kind only in the pilot (D-R15)' },
  rewardName: { via: 'revision', material: true },
  rewardDescription: { via: 'revision', material: true },
  rewardImageUrl: { via: 'revision', material: false },
  name: { via: 'revision', material: false },
  description: { via: 'revision', material: false },
  stampsRequired: { via: 'revision', material: true },
  startsAt: { via: 'never', note: 'fixed once submitted' },
  endsAt: { via: 'revision', material: true, note: 'extend only; never shortened (cancel instead)' },
  eligibleCategories: { via: 'revision', material: true },
  qualifyingSources: { via: 'revision', material: true },
  rewardValidityDays: { via: 'revision', material: true },
  terms: { via: 'revision', material: true },
  estimatedCostTzs: { via: 'revision', material: true },
  visibility: { via: 'revision', material: false },
  objective: { via: 'revision', material: false, note: 'M7-1B: planning label only; changes no rule' },
  passVisitsRequired: { via: 'revision', material: true },
  passWindowDays: { via: 'revision', material: true },
  welcomeCredits: { via: 'revision', material: true, note: 'needs LOYALTY_WELCOME_CREDITS; never retroactive for members already enrolled' },
  inventoryTotal: { via: 'direct', note: 'increase only; never below what is committed' },
  gymId: { via: 'never', note: 'one gym per campaign (D-R07)' },
});
const same = (a, b) => JSON.stringify(Array.isArray(a) ? [...a].sort() : a) === JSON.stringify(Array.isArray(b) ? [...b].sort() : b);
export function materialChanges(oldTerms, newTerms) {
  const norm = v => (v instanceof Date ? v.toISOString() : v);
  return MATERIAL_TERMS_KEYS.filter(k => k in (newTerms || {}) && newTerms[k] != null && !same(norm(oldTerms?.[k]), norm(newTerms[k])));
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
/** D-R62: why a validated reward could not be handed over at the counter. */
export const FULFILMENT_REASONS = Object.freeze(['out_of_stock', 'item_damaged', 'service_unavailable', 'staff_unavailable', 'other']);
/** D-R62: how long the member sees "the gym could not hand it over" after the last such report. */
export const FULFILMENT_NOTICE_HOURS = 24;
/** D-R68: one distinct unavailability incident per reward and gym within this rolling window (default; see fulfilmentSettings). */
export const FULFILMENT_DUPLICATE_HOURS = 24;
export const STAFF_SCOPE_MANAGE = 'loyalty_manage';

/**
 * A gym-side user's CAMPAIGN role: owner, manager (loyalty_manage), staff (loyalty_redeem only), or null. This role says
 * nothing about redemption for a manager: use gymLoyaltyAccess (D-R119) for that.
 */
export function gymLoyaltyRole(user) {
  if (user?.userType === 'gym_operator') return 'owner';
  if (user?.userType !== 'gym_staff') return null;
  const acl = Array.isArray(user.aclPermissions) ? user.aclPermissions : [];
  if (acl.includes(STAFF_SCOPE_MANAGE)) return 'manager';
  if (acl.includes(STAFF_SCOPE_REDEEM)) return 'staff';
  return null;
}

/**
 * D-R119: campaign management and redemption are two independent permissions. Owners hold both. Staff hold exactly the
 * scopes the owner gave them: loyalty_manage → manage, loyalty_redeem → redeem, both → both, neither → neither. Nothing
 * is implied by the other scope or by any unrelated one.
 * → { role, manage, redeem } (role as gymLoyaltyRole; null when the person has neither).
 */
export function gymLoyaltyAccess(user) {
  if (user?.userType === 'gym_operator') return { role: 'owner', manage: true, redeem: true };
  if (user?.userType !== 'gym_staff') return { role: null, manage: false, redeem: false };
  const acl = Array.isArray(user.aclPermissions) ? user.aclPermissions : [];
  const manage = acl.includes(STAFF_SCOPE_MANAGE);
  const redeem = acl.includes(STAFF_SCOPE_REDEEM);
  return { role: manage ? 'manager' : redeem ? 'staff' : null, manage, redeem };
}

export const CAPABILITIES = Object.freeze({
  'campaign.view': ['owner', 'manager', 'admin'],
  'campaign.manage': ['owner', 'manager'],           // create, edit drafts, validate, prepare revisions (M7-1A)
  'campaign.submit': ['owner'],                      // D-R81: submit a new campaign or a revision
  'campaign.withdraw': ['owner'],                    // D-R92: withdraw a submitted campaign or revision
  'campaign.discard': ['owner', 'manager'],          // D-R93: manager only own, never-submitted original drafts
  'campaign.pause': ['owner', 'manager'],            // D-R94: structured reason required
  'campaign.resume': ['owner', 'manager'],           // own (voluntary) pause only
  'campaign.cancel': ['owner'],                      // M7-1E (D-R104): only campaigns with no member commitments
  'campaign.close_enrolment': ['owner'],             // M7-1E (D-R104, D-R107): irreversible; preview + confirmation
  'campaign.inventory': ['owner'],                   // D-R81: raise inventory (never below committed)
  'campaign.handover': ['manager'],                  // D-R99: a manager sends prepared terms to the owner
  'campaign.handover.return': ['owner'],             // D-R99: the owner returns them to the manager
  'notice.view': ['owner', 'manager'],               // D-R100: visibility re-checked at read time
  'campaign.approve': ['admin'],
  'campaign.suspend': ['admin'],
  'campaign.terminate': ['admin'],                   // M7-1E (D-R106): two independent administrators
  'report.view': ['owner', 'manager', 'admin'],
  'participants.view': ['owner', 'manager', 'admin'], // minimal fields only (D-R10)
  'reward.redeem': ['owner', 'staff'],               // D-R119: 'staff' = holds loyalty_redeem. A manager redeems only when they hold loyalty_redeem too (partnerCapabilities)
  'stamps.adjust': ['admin'],
  'reward.review': ['admin'],
  'gym.enable': ['admin'],
  'enrolment.self': ['member'],
});
export const can = (role, capability) => Boolean(CAPABILITIES[capability]?.includes(role));

/**
 * D-R119: what a gym-side person may do, from their access (gymLoyaltyAccess). Campaign capabilities follow the role and
 * need `manage`; `reward.redeem` follows `redeem` alone. So a manager without loyalty_redeem never reports it, a manager
 * with it does, and redeem-only staff report nothing else.
 */
export function partnerCapabilities(access) {
  const caps = access?.manage ? Object.keys(CAPABILITIES).filter(cap => cap !== 'reward.redeem' && can(access.role, cap)) : [];
  if (access?.redeem) caps.push('reward.redeem');
  return caps;
}

// ── M7-1A partner permissions (D-R92..D-R94) ─────────────────────────────────

/** D-R94: why a partner paused a campaign. */
export const PAUSE_REASON_CATEGORIES = Object.freeze(['reward_unavailable', 'equipment_failure', 'staffing_issue',
  'temporary_closure', 'configuration_issue', 'suspected_misuse', 'other']);

/** D-R94: a pause needs a category and an explanation of 3–500 characters. → { value: { category, explanation } } | { fields }. */
export function checkPauseReason(body) {
  const fields = [];
  const category = body?.reasonCategory;
  if (category == null || category === '') fields.push({ path: 'reasonCategory', code: 'required' });
  else if (!PAUSE_REASON_CATEGORIES.includes(category)) fields.push({ path: 'reasonCategory', code: 'invalid' });
  const text = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (!text) fields.push({ path: 'reason', code: 'required' });
  else if (text.length < 3 || text.length > 500) fields.push({ path: 'reason', code: 'length' });
  return fields.length ? { fields } : { value: { category, explanation: text } };
}

/** Events that prove a campaign's terms were ever sent to FitFlex (D-R93: history, not current status). */
export const SUBMISSION_EVIDENCE_STATES = Object.freeze(['pending_approval', 'withdrawn', 'rejected', 'approved', 'superseded']);

/**
 * D-R93: may `role` (acting as `actorId`) discard this draft? Owners: any draft. Managers: only an ORIGINAL draft (a new
 * campaign, not a revision) they created themselves, that never reached FitFlex. `everSubmitted` must come from history
 * (terms rows and LoyaltyEvent), not the current status.
 * → { ok } | { ok: false, error, rule }.
 */
export function checkDiscard({ role, actorId, campaign, isRevision, everSubmitted }) {
  if (!can(role, 'campaign.discard')) return { ok: false, error: 'role_not_allowed', rule: 'role' };
  if (role === 'owner') return { ok: true };
  if (isRevision) return { ok: false, error: 'owner_required', rule: 'revision' };
  if (campaign?.createdBy !== actorId) return { ok: false, error: 'owner_required', rule: 'not_creator' };
  if (everSubmitted) return { ok: false, error: 'owner_required', rule: 'submission_history' };
  return { ok: true };
}

// ══ M3 — member enrolment and automatic stamps (D-R21..D-R25; docs/loyalty-m3-enrolment-stamps.md) ═══════════════

// ── Historical business availability (D-R23) ───────────────────────────────────

/**
 * Each kind of availability period and what it means for a visit made inside it. The database CHECK mirrors this.
 *   disqualify  FitFlex INTENTIONALLY switched the programme (or one gym's programme) off: visits never qualify
 *   eligible    a technical outage, a stamp-processing interruption or a recovery window: visits still qualify when
 *               processed, judged on everything else as it was at the visit
 *   uncertain   nobody can say whether the programme was available: every visit becomes a reconciliation item
 */
export const AVAILABILITY_KINDS = Object.freeze({
  programme_disabled: 'disqualify', gym_disabled: 'disqualify',
  technical_outage: 'eligible', processing_interruption: 'eligible', operational_recovery: 'eligible',
  availability_unknown: 'uncertain',
});
export const PROGRAMME_KINDS = Object.freeze(['programme_disabled', 'technical_outage', 'processing_interruption', 'operational_recovery', 'availability_unknown']);
export const GYM_KINDS = Object.freeze(['gym_disabled', 'technical_outage', 'processing_interruption', 'operational_recovery', 'availability_unknown']);

/**
 * Business availability for a visit at `at` at `gymId`, from LoyaltyAvailabilityPeriod rows (programme-wide and this
 * gym's). Voided rows are ignored. A disqualifying period wins over an uncertain one, which wins over an eligible one.
 * Nothing recorded = available. → { verdict: 'eligible' | 'disqualify' | 'uncertain', periodIds }
 */
export function availabilityAt(periods, { at, gymId }) {
  const t = ms(at);
  const covering = (periods || []).filter(p => !p.voidedAt && (p.scope === 'programme' || p.gymId === gymId)
    && ms(p.startedAt) <= t && (p.endedAt == null || t < ms(p.endedAt)));
  const effects = covering.map(p => AVAILABILITY_KINDS[p.kind] || 'uncertain');
  const pick = effect => covering.filter((_, i) => effects[i] === effect).map(p => p.id);
  if (effects.includes('disqualify')) return { verdict: 'disqualify', periodIds: pick('disqualify') };
  if (effects.includes('uncertain')) return { verdict: 'uncertain', periodIds: pick('uncertain') };
  return { verdict: 'eligible', periodIds: pick('eligible') };
}

/** LoyaltyEvent (entityType 'availability') id under which the official first activation is recorded (D-R26). */
export const PROGRAMME_ACTIVATION_ID = 'programme:activation';

/**
 * When Rewards was first officially activated. An admin's record wins (the latest recorded one); without one, the first
 * time the lifecycle processor saw the programme on. → { at: Date, source: 'official' | 'observed' } | null (not established)
 */
export function programmeActivation({ official = [], platformOn = [] } = {}) {
  const rec = official.slice().sort((a, b) => ms(b.data?.recordedAt ?? b.at) - ms(a.data?.recordedAt ?? a.at) || String(b.id).localeCompare(String(a.id)))[0];
  if (rec) return { at: new Date(rec.at), source: 'official' };
  const first = platformOn.slice().sort((a, b) => ms(a.at) - ms(b.at))[0];
  return first ? { at: new Date(first.at), source: 'observed' } : null;
}

/** D-R26: before the first activation a visit never qualifies; with no activation on record nobody can say (review). */
export function activationVerdict(activation, at) {
  if (!activation) return 'uncertain';
  return ms(at) < ms(activation.at) ? 'before_activation' : 'activated';
}

// ── Investigation targets (D-R28) ──────────────────────────────────────────────

/** Operational targets for an open fraud investigation. Reminders only: passing one never releases or resolves anything. */
export const INVESTIGATION_TARGETS = Object.freeze({ startWithinHours: 48, escalateAfterDays: 3, resolveWithinDays: 7, seniorReviewAfterDays: 14 });
/** Investigation steps an admin records on an item → the column pair that holds them. */
export const INVESTIGATION_STEPS = Object.freeze({ investigation_started: 'investigationStarted', escalated: 'escalated', senior_reviewed: 'seniorReviewed' });

/** Due dates and what is overdue for one item. */
export function investigationStatus(item, { now = new Date(), targets = INVESTIGATION_TARGETS } = {}) {
  const t0 = ms(item.openedAt);
  const due = {
    start: new Date(t0 + targets.startWithinHours * 3_600_000), escalate: new Date(t0 + targets.escalateAfterDays * 86_400_000),
    resolve: new Date(t0 + targets.resolveWithinDays * 86_400_000), seniorReview: new Date(t0 + targets.seniorReviewAfterDays * 86_400_000),
  };
  const open = item.status === 'open';
  const late = (d, done) => open && !done && ms(now) >= ms(d);
  return { due, overdue: {
    start: late(due.start, item.investigationStartedAt), escalate: late(due.escalate, item.escalatedAt),
    resolve: late(due.resolve, false), seniorReview: late(due.seniorReview, item.seniorReviewedAt) } };
}

/** Validate a new availability period. → { ok, value } | { ok: false, fields } */
export function validateAvailability(body = {}, { now = new Date() } = {}) {
  const fields = [];
  const scope = body.scope;
  if (!['programme', 'gym'].includes(scope)) fields.push({ path: 'scope', code: 'invalid' });
  const kinds = scope === 'gym' ? GYM_KINDS : PROGRAMME_KINDS;
  if (!kinds.includes(body.kind)) fields.push({ path: 'kind', code: 'invalid' });
  if (scope === 'gym' && (typeof body.gymId !== 'string' || !body.gymId.trim())) fields.push({ path: 'gymId', code: 'required' });
  const startedAt = body.startedAt ? new Date(body.startedAt) : now;
  if (Number.isNaN(+startedAt)) fields.push({ path: 'startedAt', code: 'invalid' });
  else if (+startedAt > +now + 60_000) fields.push({ path: 'startedAt', code: 'in_future' });
  const endedAt = body.endedAt ? new Date(body.endedAt) : null;
  if (endedAt && (Number.isNaN(+endedAt) || +endedAt <= +startedAt)) fields.push({ path: 'endedAt', code: 'before_start' });
  if (endedAt && +endedAt > +now + 60_000) fields.push({ path: 'endedAt', code: 'in_future' });
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500) fields.push({ path: 'reason', code: 'required' });
  if (fields.length) return { ok: false, fields };
  return { ok: true, value: { scope, kind: body.kind, gymId: scope === 'gym' ? body.gymId.trim() : null, startedAt, endedAt, reason, effect: AVAILABILITY_KINDS[body.kind] } };
}

// ── Member eligibility to join (M3A) ───────────────────────────────────────────

/** The consent text version members accept on joining. DRAFT: pending Tanzanian counsel (D-R14). */
export const LOYALTY_CONSENT_VERSION = 'loyalty-consent-draft-1';

/** Every answer to "may I join this campaign now?", in the order they are checked. */
export const MEMBER_ELIGIBILITY = Object.freeze(['visits_required', 'programme_unavailable', 'gym_unavailable', 'campaign_unavailable', 'campaign_expired',
  'enrolment_closed', 'campaign_paused', 'administrative_restriction', 'membership_required', 'membership_expired', 'category_excluded', 'already_enrolled',
  'already_rewarded', 'campaign_full', 'eligible']);

/**
 * May this member join this campaign now? Pure; the caller loads the facts.
 * facts: { campaign, terms, enablement, gymAllowed, availability ('eligible'|'disqualify'|'uncertain'), now,
 *          memberships: [{ type, homeGymId, status, startedAt, expiresAt }] (the member's subscriptions; status already
 *          effective), accountRestricted, openEnrolment, rewards: [member's rewards in this campaign], env }
 * → { reason, eligible }
 */
export function memberEligibility(f) {
  const now = f.now || new Date();
  const out = reason => ({ reason, eligible: reason === 'eligible' });
  const c = f.campaign;
  if (!f.env?.loyalty || f.availability === 'disqualify') return out('programme_unavailable');
  if (!f.enablement?.enabled || !f.enablement?.stampsEnabled || !f.gymAllowed) return out('gym_unavailable');
  if (!c || !f.terms || ['draft', 'pending_approval', 'cancelled'].includes(c.status)) return out('campaign_unavailable');
  if (['closing', 'completed'].includes(c.status) || ms(now) >= ms(c.endsAt)) return out('campaign_expired');
  // M7-1E (D-R104, D-R107): enrolment closed for good. Members already in keep their card (already_enrolled below);
  // nobody new joins and nobody who left rejoins. Checked before the pause, which is temporary.
  if (c.enrolmentClosedAt && !f.openEnrolment) return out('enrolment_closed');
  if (c.status === 'paused') return out(c.holdBy === 'owner' ? 'campaign_paused' : 'administrative_restriction');
  if (c.status !== 'active') return out('campaign_unavailable');
  // Also a member FitFlex removed from this campaign, or with an open fraud investigation (D-R27): no way back by rejoining.
  if (f.accountRestricted || f.participationRestricted) return out('administrative_restriction');
  // D-R37: two independent ways in. A direct membership here (as before), or enough recent verified FitFlex Pass visits
  // here (f.passVisits, counted by the caller from valid check-ins in the window). Neither grants access to the gym.
  const aud = audienceOf({ env: f.env, enablement: f.enablement, terms: f.terms });
  const here = (f.memberships || []).filter(s => s.homeGymId === c.gymId && s.type === 'direct_sub');
  const directNow = here.some(s => s.status === 'active' && (!s.startedAt || ms(s.startedAt) <= ms(now)));
  const need = Number(f.terms.passVisitsRequired ?? PASS_DEFAULTS.visits);
  const visitsNow = Number(f.passVisits ?? 0) >= need;
  if (!(aud.direct && directNow) && !(aud.pass && visitsNow)) {
    if (!aud.direct && !aud.pass) return out('category_excluded');
    // D-R38: someone who joined through their visits keeps taking part when those visits age out of the window.
    if (f.openEnrolment && aud.pass) return out('already_enrolled');
    if (aud.direct && here.length && !aud.pass) return out('membership_expired');
    const passHolder = (f.memberships || []).some(s => s.type === 'platform_pass' || s.type === 'roaming_topup');
    if (aud.pass && (Number(f.passVisits ?? 0) > 0 || passHolder || !aud.direct)) return out('visits_required');
    const other = (f.memberships || []).some(s => s.status === 'active' && s.type !== 'direct_sub');
    return out(other ? 'category_excluded' : 'membership_required');
  }
  if (f.openEnrolment) return out('already_enrolled');
  // One reward per member per campaign (D-R08, D-R22): any reward ever issued, or a completed card still waiting.
  if ((f.rewards || []).some(r => r.issuedAt || ['issued', 'under_review', 'redeemed'].includes(r.status))) return out('already_rewarded');
  if ((f.completions || []).some(x => x.status !== 'revoked')) return out('already_rewarded');
  if (Number(c.committedCount) >= Number(c.inventoryTotal)) return out('campaign_full');
  return out('eligible');
}

/** Enrolment-attempt outcome for an eligibility reason (LoyaltyEnrolmentAttempt.outcome). */
export const ATTEMPT_OUTCOME_OF = Object.freeze({
  programme_unavailable: 'programme_unavailable', gym_unavailable: 'gym_unavailable', campaign_unavailable: 'campaign_not_open',
  campaign_expired: 'campaign_expired', enrolment_closed: 'enrolment_closed', campaign_paused: 'campaign_paused', administrative_restriction: 'administrative_restriction',
  membership_required: 'membership_required', membership_expired: 'membership_expired', category_excluded: 'category_excluded',
  visits_required: 'membership_required',
  already_enrolled: 'already_enrolled', already_rewarded: 'already_rewarded', campaign_full: 'capacity_full', eligible: 'enrolled',
});

// ── Withdrawal (D-R22) ─────────────────────────────────────────────────────────

/**
 * What withdrawing does, said to the member before they confirm. A completed card is not withdrawn (its reward is
 * protected until M6 issues it).
 */
export function withdrawalEffect({ enrolment, liveStamps: live = 0, stampsRequired, reward, completion }) {
  if (!enrolment || enrolment.status !== 'active') return { allowed: false, code: 'not_enrolled' };
  if (completion && completion.status === 'pending_issuance') return { allowed: false, code: 'card_completed' };
  return {
    allowed: true,
    stampsKept: live,
    stampsRequired,
    progressResumes: false,
    reservationReleased: reward?.status === 'reserved',
    rejoining: 'needs_capacity_and_fresh_acceptance',
    rejoinStartsAt: 0,
  };
}

// ── Stamp card progress and completion (M3C, D-R25) ────────────────────────────

/**
 * What the completion record should do after the live stamp count changed.
 * → 'create' | 'revoke' | 'reinstate' | null
 */
export function completionChange({ live, required, completion }) {
  if (!completion) return live >= required ? 'create' : null;
  if (completion.status === 'pending_issuance' && live < required) return 'revoke';
  if (completion.status === 'revoked' && live >= required) return 'reinstate';
  return null;
}

/**
 * The ledger action that brings one check-in's stamp on one campaign in line with the check-in's current status:
 *   valid check-in, nothing standing           → earn (no earn yet) or restore (the last entry is a reversal)
 *   not valid (disputed, flagged, voided), standing entry → reverse it
 * entries: this campaign's ledger rows for this check-in. → { action: 'earn'|'restore'|'reverse'|null, target }
 */
export function ledgerActionFor({ checkinStatus, entries }) {
  const rows = (entries || []).slice().sort((a, b) => ms(a.createdAt) - ms(b.createdAt) || String(a.id).localeCompare(String(b.id)));
  const standing = standingEntries(rows);
  const valid = (checkinStatus || 'valid') === 'valid';
  if (!valid) return standing.length ? { action: 'reverse', target: standing[standing.length - 1] } : { action: null };
  if (standing.length) return { action: null };
  if (!rows.some(e => e.entryType === 'earn')) return { action: 'earn' };
  const restored = new Set(rows.filter(e => e.restoresEntryId).map(e => e.restoresEntryId));
  const open = rows.filter(e => e.entryType === 'reverse' && !restored.has(e.id));
  return open.length ? { action: 'restore', target: open[open.length - 1] } : { action: null };
}

/** Why a check-in's status change reverses its stamp (LoyaltyStampEntry.reason). */
export const REVERSAL_REASON = Object.freeze({ disputed: 'checkin_disputed', flagged: 'checkin_flagged', voided: 'checkin_voided' });

// ── Redemption (M6a: D-R31..D-R36, D-R47..D-R51, F-M6-1..F-M6-7) ───────────────

/** Prefix of a reward QR token. Anything else (a membership or check-in QR) is refused as not_a_reward_code. */
export const REWARD_TOKEN_PREFIX = 'ffr1.';
/** Confirmation reference alphabet: no I or O (read aloud at the counter). */
export const REFERENCE_ALPHABET = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const REFERENCE_PATTERN = /^FFR-[0-9A-HJ-NP-Z]{6}$/;
/** FitFlex's own permission for redemption corrections and disputes (F-M6-6). Never granted automatically. */
export const ADMIN_SCOPE_REDEMPTION = 'loyalty_redemption_admin';

/** Longest from/to range the partner history accepts (D-R72). */
export const HISTORY_MAX_RANGE_DAYS = 366;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (d) => {
  if (!DAY_RE.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};
/**
 * D-R72: partner history filters. ?reference exact (FFR-XXXXXX, case and spaces forgiven), ?from / ?to EAT calendar days, both
 * inclusive. → { reference, fromAt, toBefore } (UTC instants: from's EAT midnight, the EAT midnight after `to`) or { error, fields }.
 */
export function parseRedemptionHistoryFilters(query = {}) {
  const fields = {};
  const out = { reference: null, fromAt: null, toBefore: null };
  if (query.reference != null && query.reference !== '') {
    const ref = String(query.reference).replace(/\s+/g, '').toUpperCase();
    if (REFERENCE_PATTERN.test(ref)) out.reference = ref; else fields.reference = 'FFR-XXXXXX';
  }
  const from = query.from == null || query.from === '' ? null : String(query.from);
  const to = query.to == null || query.to === '' ? null : String(query.to);
  if (from && !realDay(from)) fields.from = 'YYYY-MM-DD';
  if (to && !realDay(to)) fields.to = 'YYYY-MM-DD';
  if (from && to && !fields.from && !fields.to) {
    if (from > to) fields.to = 'on or after from';
    else if ((Date.parse(to) - Date.parse(from)) / DAY_MS + 1 > HISTORY_MAX_RANGE_DAYS) fields.to = `at most ${HISTORY_MAX_RANGE_DAYS} days after from`;
  }
  if (Object.keys(fields).length) return { error: 'validation_failed', fields };
  if (from) out.fromAt = eatDayBounds(from).start;
  if (to) out.toBefore = eatDayBounds(to).end;
  return out;
}

/** F-M6-3: staff see the first name and the last name's initial, nothing else about the member. */
export function memberDisplayName(displayName) {
  const parts = String(displayName ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

/** What the staff member typed or scanned. → { kind: 'token'|'code', value } | { error } */
export function parseRedemptionInput(body) {
  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  const code = typeof body?.code === 'string' ? body.code.replace(/\s+/g, '') : '';
  if (token && code) return { error: 'one_of_token_or_code' };
  if (token) return token.startsWith(REWARD_TOKEN_PREFIX) && token.length <= 200 ? { kind: 'token', value: token } : { error: 'not_a_reward_code' };
  if (code) return /^\d{6}$/.test(code) ? { kind: 'code', value: code } : { error: 'invalid_code' };
  return { error: 'token_or_code_required' };
}

/**
 * The periods in which a reward could not be redeemed, for protectedExpiry (D-R50): redemption interruptions (global,
 * the reward's gym, campaign or reward), administrative reviews of the reward, investigation items on its enrolment,
 * and redemptions later corrected (from confirmation to correction). Overlaps merge in mergeInterruptions, so nothing
 * counts twice. → { periods, held, paused }: held = an open review/item or under_review; paused = an open interruption.
 */
export function redemptionPeriods({ reward, interruptions = [], reviews = [], items = [], redemptions = [], investigations = [] }) {
  const periods = [];
  let paused = false;
  let held = reward?.status === 'under_review';
  for (const i of interruptions) { periods.push({ startedAt: i.startedAt, endedAt: i.endedAt ?? null }); if (i.endedAt == null) paused = true; }
  for (const r of reviews) { periods.push({ startedAt: r.openedAt, endedAt: r.resolvedAt ?? null }); if (r.status === 'open') held = true; }
  for (const it of items) { periods.push({ startedAt: it.openedAt, endedAt: it.resolvedAt ?? null }); if (it.status === 'open') held = true; }
  for (const d of redemptions) if (d.status === 'corrected' && d.correctedAt) periods.push({ startedAt: d.confirmedAt, endedAt: d.correctedAt });
  // D-R67: an 'extension_limit' review protects the reward (it cannot expire) without holding redemption.
  for (const v of investigations) periods.push({ startedAt: v.openedAt, endedAt: v.closedAt ?? null });
  return { periods, held, paused };
}

/** A confirmation reference from random bytes (FFR-XXXXXX). */
export function referenceFrom(bytes) {
  let out = '';
  for (let i = 0; i < 6; i += 1) out += REFERENCE_ALPHABET[bytes[i] % REFERENCE_ALPHABET.length];
  return `FFR-${out}`;
}

// ══ M7-1B — governance and terms (G2 reviewer privacy, G8 objective, G11 / D-R101 FitFlex Pass exposure) ═══════════

/** D-R87: what a campaign is mainly for. A label only: no eligibility, stamp, inventory or money rule reads it. */
export const CAMPAIGN_OBJECTIVES = Object.freeze(['new_customers', 'retention', 'attendance', 'pass_conversion',
  'service_discovery', 'member_loyalty']);

/** Fields a reviewer may point a required change at (partner-visible). */
export const REVIEW_FIELDS = Object.freeze(['name', 'description', 'rewardName', 'rewardDescription', 'terms', 'rewardImageUrl',
  'qualifyingSources', 'eligibleCategories', 'stampsRequired', 'rewardValidityDays', 'estimatedCostTzs', 'visibility',
  'passVisitsRequired', 'passWindowDays', 'welcomeCredits', 'objective', 'startsAt', 'endsAt', 'inventoryTotal']);
export const REVIEW_LIMITS = Object.freeze({ requiredChangesMax: 10, messageMin: 3, messageMax: 300, internalNoteMax: 2000, exposureNoteMin: 3, exposureNoteMax: 1000 });

/**
 * G2: a FitFlex decision's partner-facing required changes and its internal note (FitFlex only).
 * → { value: { requiredChanges, internalNote } } | { fields }.
 */
export function checkReviewInput(body) {
  const fields = [];
  const L = REVIEW_LIMITS;
  let requiredChanges = null;
  const rc = body?.requiredChanges;
  if (rc !== undefined && rc !== null) {
    if (!Array.isArray(rc) || rc.length > L.requiredChangesMax) fields.push({ path: 'requiredChanges', code: 'invalid' });
    else {
      requiredChanges = [];
      rc.forEach((item, i) => {
        const msg = typeof item?.message === 'string' ? item.message.trim() : '';
        if (msg.length < L.messageMin || msg.length > L.messageMax) fields.push({ path: `requiredChanges.${i}.message`, code: 'length' });
        if (item?.field != null && !REVIEW_FIELDS.includes(item.field)) fields.push({ path: `requiredChanges.${i}.field`, code: 'invalid' });
        requiredChanges.push({ ...(item?.field != null ? { field: item.field } : {}), message: msg });
      });
      if (!requiredChanges.length) requiredChanges = null;
    }
  }
  let internalNote = null;
  const n = body?.internalNote;
  if (n !== undefined && n !== null) {
    const t = typeof n === 'string' ? n.trim() : null;
    if (t === null || t.length > L.internalNoteMax) fields.push({ path: 'internalNote', code: t === null ? 'invalid' : 'too_long' });
    else internalNote = t || null;
  }
  return fields.length ? { fields } : { value: { requiredChanges, internalNote } };
}

// ── D-R129 (M75-D5): rejection feedback the gym can act on ────────────────────────────────────────────────────────────
/** Why FitFlex sent a campaign back. Draft list pending founder confirmation (see the decision register). */
export const REJECTION_REASON_CATEGORIES = Object.freeze(['information_unclear', 'reward_details', 'eligibility_rules', 'dates_duration',
  'stock_or_cost', 'content_or_image', 'policy_compliance', 'other']);
export const REJECTION_LIMITS = Object.freeze({ explanationMin: 10, explanationMax: 500 });

/**
 * D-R129: a rejection needs a category, a partner-facing explanation (10–500) and at least one required change. A change
 * without a `field` is a general, campaign-level correction. The internal note stays FitFlex-only (checkReviewInput).
 * → { value: { category, explanation, requiredChanges, internalNote } } | { fields }.
 */
export function checkRejectionInput(body) {
  const fields = [];
  const category = body?.reasonCategory;
  if (category == null || category === '') fields.push({ path: 'reasonCategory', code: 'required' });
  else if (!REJECTION_REASON_CATEGORIES.includes(category)) fields.push({ path: 'reasonCategory', code: 'invalid' });
  const explanation = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (!explanation) fields.push({ path: 'reason', code: 'required' });
  else if (explanation.length < REJECTION_LIMITS.explanationMin || explanation.length > REJECTION_LIMITS.explanationMax) fields.push({ path: 'reason', code: 'length' });
  const review = checkReviewInput(body);
  if (review.fields) fields.push(...review.fields);
  else if (!review.value.requiredChanges) fields.push({ path: 'requiredChanges', code: 'required' });
  return fields.length ? { fields } : { value: { category, explanation, requiredChanges: review.value.requiredChanges, internalNote: review.value.internalNote } };
}

/**
 * D-R129: what a gym may read about a rejected terms version. Pure.
 * A reason is shown only when its record says it was written for the gym (`decisionReasonPartnerFacing`); older
 * records whose classification is not confirmed show no free text, only the safe fallback the screens carry.
 * → null (not rejected) | { category, explanation, explanationAvailable, requiredChanges, legacy }
 */
export function partnerRejection(t) {
  if (!t || t.status !== 'rejected') return null;
  const partnerFacing = t.decisionReasonPartnerFacing === true;
  const explanation = partnerFacing && typeof t.decisionReason === 'string' && t.decisionReason.trim() ? t.decisionReason.trim() : null;
  const requiredChanges = Array.isArray(t.requiredChanges) ? t.requiredChanges.map(c => ({ field: c.field ?? null, scope: c.field ? 'field' : 'campaign', message: c.message })) : [];
  return { category: t.rejectionCategory ?? null, explanation, explanationAvailable: Boolean(explanation), requiredChanges, legacy: !t.rejectionCategory };
}

// ── D-R131 / D-R132 / D-R133: one primary business status, from stored state only ─────────────────────────────────────
export const CAMPAIGN_PRIMARY_STATUSES = Object.freeze(['terminated', 'fitflex_restricted', 'termination_review', 'gym_paused', 'enrolment_closed', 'active']);
/**
 * The single primary business status of a running campaign and what each restriction means for joining, earning and
 * redeeming. Precedence (D-R131): terminated > FitFlex suspended or restricted > under termination review > gym paused >
 * enrolment closed > active. Draft, pending, scheduled, rejected, closing (ended), completed and cancelled are not
 * business statuses here (`primary` is null, except a terminated campaign, which stays terminated whatever its state).
 * A termination proposal alone changes nothing a member can do (D-R132). Pure.
 * → { primary, restrictions: [...], operations: { enrolment, earning, redemption } }  (operations values: true | false | null = not applicable)
 */
export function campaignPresentation({ campaign: c, terminationProposed = false }) {
  if (!c) return { primary: null, restrictions: [], operations: { enrolment: null, earning: null, redemption: null } };
  const running = ['active', 'paused'].includes(c.status);
  const terminated = Boolean(c.terminatedAt);
  const heldByFitflex = c.status === 'paused' && c.holdBy && c.holdBy !== 'owner';
  const heldByGym = c.status === 'paused' && c.holdBy === 'owner';
  const closed = Boolean(c.enrolmentClosedAt) && running;
  const review = Boolean(terminationProposed) && !terminated && ['scheduled', 'active', 'paused'].includes(c.status);
  const restrictions = [];
  if (terminated) restrictions.push('terminated');
  if (heldByFitflex) restrictions.push('fitflex_restricted');
  if (review) restrictions.push('termination_review');
  if (heldByGym) restrictions.push('gym_paused');
  if (closed) restrictions.push('enrolment_closed');
  const primary = restrictions[0] ?? (c.status === 'active' ? 'active' : null);
  const final = ['completed', 'cancelled'].includes(c.status);
  const redemptionBlocked = c.status === 'paused' && holdBlocksRedemption(c.holdKind);
  const operations = terminated
    ? { enrolment: false, earning: false, redemption: final ? null : !redemptionBlocked }
    : running || c.status === 'closing'
      ? { enrolment: c.status === 'active' && !c.enrolmentClosedAt, earning: c.status === 'active', redemption: !redemptionBlocked }
      : { enrolment: null, earning: null, redemption: null };
  return { primary, restrictions, operations };
}

/** Does this terms version reach FitFlex Pass visitors? */
export const reachesPassVisitors = terms => Array.isArray(terms?.eligibleCategories) && terms.eligibleCategories.includes('platform_pass');

/**
 * G11 / D-R101: approving terms that reach FitFlex Pass visitors needs the reviewer's acknowledgement and an
 * internal note (3–1000). → { value: { note } } | { fields }.
 */
export function checkPassExposureAck(body) {
  const fields = [];
  if (body?.passExposureAcknowledged !== true) fields.push({ path: 'passExposureAcknowledged', code: 'required' });
  const t = typeof body?.passExposureNote === 'string' ? body.passExposureNote.trim() : '';
  if (t.length < REVIEW_LIMITS.exposureNoteMin || t.length > REVIEW_LIMITS.exposureNoteMax) fields.push({ path: 'passExposureNote', code: t ? 'length' : 'required' });
  return fields.length ? { fields } : { value: { note: t } };
}

/** D-R101: what an exposure review covered (no money figure: payouts are never computed here). */
export function passExposureScope(terms, campaign) {
  return {
    inventoryTotal: campaign.inventoryTotal, eligibleCategories: terms.eligibleCategories, passVisitsRequired: terms.passVisitsRequired,
    passWindowDays: terms.passWindowDays, stampsRequired: terms.stampsRequired, welcomeCredits: terms.welcomeCredits,
    startsAt: campaign.startsAt instanceof Date ? campaign.startsAt.toISOString() : campaign.startsAt,
    endsAt: (terms.proposedEndsAt ?? campaign.endsAt) instanceof Date ? (terms.proposedEndsAt ?? campaign.endsAt).toISOString() : (terms.proposedEndsAt ?? campaign.endsAt),
  };
}

/**
 * D-R101: an inventory increase on a campaign whose approved terms reach Pass visitors may not go beyond the inventory
 * the latest exposure review covered. Compared with the reviewed ceiling (not the previous total), so repeated small
 * increases cannot add up past it. → { ok } | { ok: false, error, reviewedInventory }.
 */
export function checkExposureCeiling({ approvedTerms, reviewedInventory, next }) {
  if (!reachesPassVisitors(approvedTerms)) return { ok: true };
  if (!Number.isInteger(reviewedInventory) || next > reviewedInventory) return { ok: false, error: 'pass_exposure_review_required', reviewedInventory: reviewedInventory ?? null };
  return { ok: true };
}

/** D-R96: how a person appears to the gym in campaign history. Never a raw id, contact or note. */
export const ACTOR_KINDS = Object.freeze(['gym_user', 'fitflex_team', 'fitflex_system', 'member']);

// ══ M7-1C — overview, previews, settings, error contract (G1, G4, G5, G6, G12, D-R95 levels, D-R102, D-R103) ══════════

export const PASS_VISIT_TYPES = Object.freeze(['platform_pass', 'roaming_topup']);

/**
 * D-R37 / D-R102: the member's qualifying FitFlex Pass visit days at this gym. The SAME function the enrolment service
 * uses on the check-ins it loads, and the member preview uses on hypothetical visits. A visit counts when it is valid,
 * made with a pass, from a source the terms accept, and inside [at − windowDays, at]; several visits on one EAT day
 * count once. → { count, days: [EAT day, newest first], picked: [visit] }
 */
export function passVisitDays(visits, { at = new Date(), windowDays = PASS_DEFAULTS.windowDays, sources = VERIFIED_SOURCES, passTypes = PASS_VISIT_TYPES } = {}) {
  const since = ms(at) - Number(windowDays) * 86_400_000;
  const ok = (visits || [])
    .filter(v => (v.status ?? 'valid') === 'valid' && passTypes.includes(v.subscriptionType) && sources.includes(v.source))
    .filter(v => ms(v.timestamp) >= since && ms(v.timestamp) <= ms(at))
    .sort((a, b) => ms(b.timestamp) - ms(a.timestamp));
  const days = new Map();
  for (const v of ok) { const d = v.businessDate || eatDay(v.timestamp); if (!days.has(d)) days.set(d, v); }
  return { count: days.size, days: [...days.keys()], picked: [...days.values()] };
}

/** D-R41/D-R44: the most welcome credits a FIRST enrolment can receive (never on a rejoin; one below the target). */
export function welcomeCreditCap({ terms, env = {} }) {
  if (!env.welcomeCredits) return 0;
  return Math.max(0, Math.min(Number(terms?.welcomeCredits || 0), WELCOME_MAX, Number(terms?.stampsRequired || 0) - 1));
}

/** What a member sees of the terms (no partner cost, no inventory figures). Shared by member discovery and the preview. */
export function memberTermsView(terms) {
  if (!terms) return null;
  return {
    id: terms.id ?? null, version: terms.version ?? null, name: terms.name, description: terms.description, rewardName: terms.rewardName,
    rewardDescription: terms.rewardDescription, rewardImageUrl: terms.rewardImageUrl ?? null, terms: terms.terms, stampsRequired: terms.stampsRequired,
    rewardValidityDays: terms.rewardValidityDays, maxStampsPerDay: terms.maxStampsPerDay ?? 1, rewardsPerMember: terms.rewardsPerMember ?? 1,
    qualifyingSources: terms.qualifyingSources, eligibleCategories: terms.eligibleCategories,
    passVisitsRequired: terms.passVisitsRequired ?? PASS_DEFAULTS.visits, passWindowDays: terms.passWindowDays ?? PASS_DEFAULTS.windowDays,
    welcomeCredits: terms.welcomeCredits ?? 0,
  };
}

/**
 * G12 / D-R89 / D-R102: the bilingual member preview of a campaign's terms, and what given member situations would
 * get, judged by memberEligibility (the join rule) and passVisitDays (the visit counting) as if the campaign were
 * running now with room left. Pure: it reads nothing and writes nothing; no partner cost or inventory figure.
 * scenario: { id, memberships: [{ type, status, homeGymId? }], visits: [{ daysAgo | timestamp, subscriptionType?, source?, status? }],
 *             previouslyEnrolled?, openEnrolment? }
 * → { member: memberTermsView, routes, rules: [codes], scenarios: [{ id, reason, eligible, route, passVisitsCounted,
 *     passVisitsRequired, welcomeCreditsUpTo }] }
 */
export function memberPreview({ campaign, terms, enablement, env = {}, scenarios = [], now = new Date() }) {
  const aud = audienceOf({ env, enablement, terms });
  const need = Number(terms.passVisitsRequired ?? PASS_DEFAULTS.visits);
  const windowDays = Number(terms.passWindowDays ?? PASS_DEFAULTS.windowDays);
  const cap = welcomeCreditCap({ terms, env });
  const rules = ['stamp.one_per_eat_day', 'stamp.verified_visits_only', 'reward.one_per_member', 'reward.no_cash_value',
    `reward.valid_days:${terms.rewardValidityDays}`, `target.stamps:${terms.stampsRequired}`, 'inventory.limited_places'];
  if (aud.direct) rules.push('route.direct_membership_here');
  if (aud.pass) rules.push(`route.pass_visits:${need}_in_${windowDays}_days`, 'route.pass_keeps_place_when_visits_age_out', 'stamp.pass_must_be_active_at_visit');
  if (cap > 0) rules.push(`welcome.up_to:${cap}`, 'welcome.first_enrolment_only', 'welcome.never_completes_card');
  const running = { ...campaign, status: 'active', holdBy: null, committedCount: 0,
    inventoryTotal: Math.max(1, Number(campaign.inventoryTotal) || 1), endsAt: new Date(Math.max(ms(campaign.endsAt), ms(now) + 86_400_000)) };
  const out = scenarios.slice(0, 20).map((s, i) => {
    const visits = (Array.isArray(s.visits) ? s.visits : []).slice(0, 200).map(v => ({
      timestamp: v.timestamp ? new Date(v.timestamp) : new Date(ms(now) - Number(v.daysAgo ?? 0) * 86_400_000),
      subscriptionType: v.subscriptionType ?? 'platform_pass', source: v.source ?? VERIFIED_SOURCES[0], status: v.status ?? 'valid',
    }));
    const counted = passVisitDays(visits, { at: now, windowDays, sources: terms.qualifyingSources || VERIFIED_SOURCES });
    const memberships = (Array.isArray(s.memberships) ? s.memberships : []).map(m => ({ type: m.type, status: m.status ?? 'active',
      homeGymId: m.homeGymId ?? (m.type === 'direct_sub' ? campaign.gymId : null), startedAt: null, expiresAt: null }));
    const verdict = memberEligibility({ campaign: running, terms, enablement, gymAllowed: true, availability: 'eligible', now,
      memberships, passVisits: counted.count, openEnrolment: s.openEnrolment ? { status: 'active' } : null, rewards: [], completions: [],
      env: { ...env, loyalty: true } });
    const directNow = aud.direct && memberships.some(m => m.type === 'direct_sub' && m.status === 'active' && m.homeGymId === campaign.gymId);
    const route = !verdict.eligible ? null : directNow && aud.pass && counted.count >= need ? 'both' : directNow ? 'direct' : 'pass';
    // Welcome credits are worked out at joining from verified visits since the campaign started; the preview gives the ceiling.
    const welcome = verdict.eligible && !s.previouslyEnrolled ? Math.min(cap, counted.count) : 0;
    return { id: typeof s.id === 'string' ? s.id.slice(0, 40) : `s${i + 1}`, reason: verdict.reason, eligible: verdict.eligible, route,
      passVisitsCounted: counted.count, passVisitsRequired: aud.pass ? need : null, welcomeCreditsUpTo: welcome };
  });
  return { member: memberTermsView(terms), routes: { direct: aud.direct, pass: aud.pass, passVisitsRequired: aud.pass ? need : null,
    passWindowDays: aud.pass ? windowDays : null, welcomeCreditsUpTo: cap }, rules, scenarios: out };
}

/** D-R102 worked examples, as preview scenarios for this campaign's own N and window. */
export function standardPreviewScenarios(terms) {
  const n = Number(terms.passVisitsRequired ?? PASS_DEFAULTS.visits);
  const w = Number(terms.passWindowDays ?? PASS_DEFAULTS.windowDays);
  const inWin = k => Array.from({ length: k }, (_, i) => ({ daysAgo: 1 + i }));
  return [
    { id: 'E1_pass_visits_in_window', memberships: [{ type: 'platform_pass', status: 'active' }], visits: inWin(n) },
    { id: 'E2_pass_ended_visits_in_window', memberships: [{ type: 'platform_pass', status: 'expired' }], visits: inWin(n) },
    { id: 'E3_direct_member', memberships: [{ type: 'direct_sub', status: 'active' }], visits: [] },
    { id: 'E4_direct_and_pass', memberships: [{ type: 'direct_sub', status: 'active' }, { type: 'platform_pass', status: 'active' }], visits: inWin(n) },
    { id: 'E5_old_visits_only', memberships: [{ type: 'platform_pass', status: 'active' }], visits: Array.from({ length: n }, (_, i) => ({ daysAgo: w + 15 + i })) },
    { id: 'E5b_old_visits_plus_one_new', memberships: [{ type: 'platform_pass', status: 'active' }], visits: [...Array.from({ length: n }, (_, i) => ({ daysAgo: w + 15 + i })), { daysAgo: 1 }] },
    { id: 'E6_rejoin', memberships: [{ type: 'platform_pass', status: 'active' }], visits: inWin(n), previouslyEnrolled: true },
  ];
}

/**
 * G5 / D-R90: what cancelling NOW does under the CURRENT rules (subject to the M7-1E closure decision). Pure.
 * → { outcome: 'cancelled_now' | 'closing' | 'not_allowed', effects: [codes] }
 */
export function cancellationEffects(c, inv) {
  if (['cancelled', 'completed', 'closing'].includes(c.status)) return { outcome: 'not_allowed', effects: [`already_${c.status}`] };
  const direct = ['draft', 'pending_approval'].includes(c.status) || (c.status === 'scheduled' && Number(c.committedCount) === 0);
  if (direct) return { outcome: 'cancelled_now', effects: ['campaign_ends_now', 'open_terms_withdrawn', 'no_member_affected'] };
  // M7-1E (D-R104): a running campaign with member commitments is never cut short by the gym. The owner closes enrolment
  // instead (members keep earning until the end date); only FitFlex (two administrators, D-R106) can end it early.
  if (hasMemberCommitments(c)) return { outcome: 'use_close_enrolment', effects: ['cancellation_not_available_members_committed', c.enrolmentClosedAt ? 'enrolment_already_closed' : 'close_enrolment_instead'] };
  const effects = ['new_enrolments_stop_now', 'visits_after_now_earn_no_stamp', 'open_terms_withdrawn', 'campaign_closes_after_reconciliation'];
  if (inv.reservedProgressing) effects.push('progressing_cards_keep_reservation_until_finalised');
  if (inv.issuedOutstanding) effects.push('issued_rewards_stay_redeemable_until_expiry');
  if (inv.underReview) effects.push('under_review_rewards_continue_review');
  if (inv.redeemed) effects.push('redeemed_rewards_unchanged');
  effects.push('nothing_released_early');
  return { outcome: 'closing', effects };
}

/** D-R103: cost impact of an inventory increase, from the partner's own estimate. Informational; never a FitFlex charge. */
export function inventoryCostImpact({ inventoryTotal, next, estimatedCostTzs }) {
  const per = Number.isInteger(estimatedCostTzs) ? estimatedCostTzs : null;
  const add = Math.max(0, next - inventoryTotal);
  return { existingInventory: inventoryTotal, additional: add, revisedInventory: next, estimatedCostPerRewardTzs: per,
    existingMaxCostTzs: per === null ? null : inventoryTotal * per, incrementalMaxCostTzs: per === null ? null : add * per,
    revisedMaxCostTzs: per === null ? null : next * per, basis: 'partner_estimate_not_a_fitflex_charge' };
}

/**
 * D-R95: inventory warning level of COMMITTED inventory, exact integer arithmetic (committed × 100 ≥ total × pct), the
 * highest level only. → null | 'low' (80%) | 'critical' (95%) | 'full' (100%)
 */
export const INVENTORY_WARNING_LEVELS = Object.freeze([['full', 100], ['critical', 95], ['low', 80]]);
export function inventoryWarningLevel({ committed, total }) {
  const c = Number(committed); const t = Number(total);
  if (!Number.isInteger(c) || !Number.isInteger(t) || t <= 0) return null;
  for (const [level, pct] of INVENTORY_WARNING_LEVELS) if (c * 100 >= t * pct) return level;
  return null;
}
export const warningRank = level => ({ low: 1, critical: 2, full: 3 })[level] ?? 0;

/**
 * G4: the partner campaign API's error contract — every error code the partner and admin campaign routes answer, with
 * its HTTP status. Clients key their wording on these codes (localisation register). A spec checks the service source
 * against this table and drives each code through the API.
 */
export const CAMPAIGN_ERROR_CODES = Object.freeze({
  validation_failed: 422, no_changes: 422, pass_exposure_ack_required: 422,
  acl_forbidden: 403, owner_required: 403, role_not_allowed: 403, self_approval: 403, not_your_gym: 403,
  campaign_not_found: 404, gym_not_found: 404, feature_disabled: 404,
  version_conflict: 409, invalid_transition: 409, active_campaign_exists: 409, nothing_pending: 409, no_draft: 409,
  revision_open: 409, not_an_increase: 409, below_committed: 409, window_passed: 409, gym_not_eligible: 409, gym_not_enabled: 409,
  notice_not_found: 404, not_acknowledgeable: 409, no_handover: 409, handover_stale: 409, validation_blocked: 409,
  termination_not_found: 404, termination_open: 409, termination_decided: 409, impact_stale: 409, nothing_to_terminate: 409,
  second_approver_required: 403, initiator_only: 403,
  enrolment_closed: 409, use_close_enrolment: 409, use_emergency_termination: 409, confirmation_required: 422, nothing_to_close: 409,
  not_suspended: 409, campaign_ended: 409, closure_permanent: 409, admin_hold: 403, system_hold: 403, pass_exposure_review_required: 409, not_pass_audience: 409, preview_stale: 409,
  loyalty_unavailable: 503,
});

// ══ M7-1D — handover and notices (D-R94, D-R95, D-R99, D-R100) ═══════════════════════════════════════════════════════

/**
 * Notice kinds: who sees them, whether they ask for an action, and which resolutions a reader may give by hand
 * (the others are resolved by what happens: submit, edit, resume, inventory increase…). Reading never resolves.
 */
export const NOTICE_KINDS = Object.freeze({
  handover_ready: { audience: 'owner', action: true, acknowledge: false },      // D-R99: owner submits, edits or returns
  handover_returned: { audience: 'person', action: true, acknowledge: true },   // D-R99: to the manager who prepared it
  manager_pause: { audience: 'owner', action: true, acknowledge: true },        // D-R94: owner reviews a manager's pause
  inventory_low: { audience: 'gym', action: false, acknowledge: false },        // D-R95 80%
  inventory_critical: { audience: 'gym', action: false, acknowledge: false },   // D-R95 95%
  inventory_full: { audience: 'owner', action: true, acknowledge: true },       // D-R95 100%: only the owner can add
  enrolment_closed: { audience: 'gym', action: false, acknowledge: false },     // M7-1E (D-R104): owner closed enrolment
  termination_under_review: { audience: 'gym', action: false, acknowledge: false }, // M7-1E (D-R106): FitFlex proposes ending it
  campaign_terminated: { audience: 'gym', action: false, acknowledge: false },  // M7-1E (D-R106): two administrators ended it
});
export const NOTICE_RESOLUTIONS = Object.freeze(['acknowledged', 'submitted', 'returned', 'invalidated', 'withdrawn', 'resumed', 'rearmed', 'superseded']);

/** May this reader (current gym role, user id) see a notice? */
export function noticeVisibleTo(n, { role, userId }) {
  if (!['owner', 'manager'].includes(role)) return false;
  if (n.audience === 'owner') return role === 'owner';
  if (n.audience === 'person') return n.recipientUserId === userId;
  return n.audience === 'gym';
}

/**
 * D-R95 warning step: from the state (level raised in this epoch) and the level now, what to do. Pure.
 * → { raise: level | null, epoch, level, rearmed: boolean, resolveAbove: rank | null }
 *   - higher than before → raise ONLY the new highest level (several thresholds crossed at once give one notice);
 *   - lower than before (inventory increased or reservations released) → re-arm: a new epoch, open higher warnings
 *     are resolved ('rearmed'), and crossing again later raises again;
 *   - same → nothing (repeated and concurrent runs change nothing twice).
 */
export function inventoryWarningStep({ state, now: level }) {
  const was = state?.level ?? null;
  const epoch = Number(state?.epoch ?? 0);
  if (warningRank(level) > warningRank(was)) return { raise: level, epoch, level, rearmed: false, resolveAbove: null };
  if (warningRank(level) < warningRank(was)) return { raise: null, epoch: epoch + 1, level, rearmed: true, resolveAbove: warningRank(level) };
  return { raise: null, epoch, level: was, rearmed: false, resolveAbove: null };
}

// ══ M7-1E — controlled enrolment closure (D-R104, D-R105, D-R107, D-R108, D-R109) ═════════════════════════════════════

/** Running campaigns whose members hold commitments (a reservation, an issued, under-review or redeemed reward). */
export function hasMemberCommitments(c) {
  return ['active', 'paused'].includes(c?.status) && Number(c?.committedCount) > 0;
}

/**
 * Why an owner closes enrolment (D-R110, founder 2026-12-23). The free-text explanation (3–500) says the rest;
 * `other` needs a meaningful one (at least CLOSURE_OTHER_MIN_EXPLANATION characters and words).
 */
export const CLOSURE_REASON_CATEGORIES = Object.freeze(['reward_supply_ending', 'budget_limit', 'business_change', 'campaign_review',
  'temporary_operational_constraints', 'campaign_objective_achieved', 'other']);
/** D-R110: a temporary constraint is what pause is for; closure with it needs the owner to say pause was considered. */
export const CLOSURE_PAUSE_RECOMMENDED = Object.freeze(['temporary_operational_constraints']);
export const CLOSURE_OTHER_MIN_EXPLANATION = 20;

/** D-R104/D-R107/D-R110: body of close-enrolment → { value: { category, explanation } } | { fields }. Confirmation is explicit. */
export function checkClosureInput(body) {
  const fields = [];
  const category = body?.reasonCategory;
  if (!CLOSURE_REASON_CATEGORIES.includes(category)) fields.push({ path: 'reasonCategory', code: 'invalid' });
  const r = typeof body?.reason === 'string' ? body.reason.trim().replace(/\s+/g, ' ') : '';
  if (!r) fields.push({ path: 'reason', code: 'required' });
  else if (r.length < 3 || r.length > 500) fields.push({ path: 'reason', code: 'length' });
  else if (category === 'other' && (r.length < CLOSURE_OTHER_MIN_EXPLANATION || r.split(' ').filter(x => /\p{L}{2,}/u.test(x)).length < 3)) {
    fields.push({ path: 'reason', code: 'explanation_required' });
  }
  if (CLOSURE_PAUSE_RECOMMENDED.includes(category) && body?.pauseConsidered !== true) fields.push({ path: 'pauseConsidered', code: 'pause_recommended' });
  if (fields.length) return { fields };
  return { value: { category, explanation: r } };
}

/**
 * The members' cards of one campaign, sorted into what closure (or termination) means for each. Pure.
 * cards: [{ status (enrolment), live, welcomeOnly, completion, reward }] for ACTIVE enrolments, plus rewards of the
 * campaign (any enrolment) and open cases. `required` = stamps to complete.
 */
export function cardBuckets({ cards = [], rewards = [], openCases = 0, openCorrections = 0, required }) {
  const need = Number(required);
  const out = { activeEnrolments: 0, zeroProgress: 0, welcomeCreditOnly: 0, partialProgress: 0, nearTarget: 0, completedAwaitingIssue: 0,
    issuedOutstanding: 0, underReview: 0, redeemed: 0, openCases: Number(openCases) || 0, openCorrections: Number(openCorrections) || 0 };
  for (const k of cards) {
    out.activeEnrolments += 1;
    const live = Number(k.live) || 0;
    if (k.completion === 'pending_issuance') out.completedAwaitingIssue += 1;
    else if (live <= 0) out.zeroProgress += 1;
    else if (k.welcomeOnly) out.welcomeCreditOnly += 1;
    else if (Number.isInteger(need) && live >= need - 1) out.nearTarget += 1;
    else out.partialProgress += 1;
  }
  for (const r of rewards) {
    if (r.status === 'issued') out.issuedOutstanding += 1;
    else if (r.status === 'under_review') out.underReview += 1;
    else if (r.status === 'redeemed') out.redeemed += 1;
  }
  return out;
}

/**
 * D-R104/D-R107: what closing enrolment NOW does. Pure. → { allowed, refusal, outcome, effects, earningEndsAt }
 * Nothing is released, removed or cut short: every existing card keeps earning until the agreed end date.
 */
export function closureEffects(c, buckets = {}) {
  const base = { earningEndsAt: c?.endsAt ? new Date(c.endsAt).toISOString() : null };
  if (c?.enrolmentClosedAt) return { ...base, allowed: false, refusal: 'enrolment_closed', outcome: 'already_closed', effects: [] };
  if (!['active', 'paused'].includes(c?.status)) {
    return { ...base, allowed: false, refusal: c?.status === 'scheduled' ? 'use_cancel' : 'invalid_transition', outcome: 'not_allowed', effects: [] };
  }
  const effects = ['new_enrolments_stop_now', 'rejoining_refused', 'existing_cards_keep_earning_until_end_date', 'end_date_cannot_be_extended',
    'inventory_cannot_be_increased', 'open_revisions_withdrawn', 'cannot_be_reopened'];
  if (buckets.zeroProgress) effects.push('zero_progress_cards_protected');
  if (buckets.welcomeCreditOnly) effects.push('welcome_credit_cards_protected');
  if (buckets.partialProgress || buckets.nearTarget) effects.push('partial_cards_protected');
  if (buckets.completedAwaitingIssue || buckets.issuedOutstanding) effects.push('earned_rewards_kept');
  if (buckets.underReview) effects.push('under_review_rewards_continue_review');
  if (buckets.openCases || buckets.openCorrections) effects.push('open_cases_continue');
  if (c.status === 'paused') effects.push(c.holdBy === 'owner' ? 'your_pause_continues' : 'fitflex_hold_continues');
  effects.push('unfinished_reservations_released_only_after_final_reconciliation');
  return { ...base, allowed: true, refusal: null, outcome: 'enrolment_closed', effects };
}

/**
 * D-R109: the campaign situation a member's card shows, from persisted state only (no push needed). Pure.
 * → null | { code, since, earningEndsAt, remainingStamps, rewardKept, support: 'help_centre' }
 * codes: enrolment_closed | emergency_suspension | termination_under_review | terminated
 */
export function memberCampaignStatus({ campaign: c, termination = null, live = null, required = null, reward = null }) {
  if (!c) return null;
  const remaining = Number.isInteger(required) && Number.isFinite(Number(live)) ? Math.max(0, required - Number(live)) : null;
  const rewardKept = ['issued', 'under_review', 'redeemed'].includes(reward?.status) || reward?.completion === 'pending_issuance';
  const out = (code, since, extra = {}) => ({ code, since: since ? new Date(since).toISOString() : null, earningEndsAt: c.endsAt ? new Date(c.endsAt).toISOString() : null,
    remainingStamps: remaining, rewardKept, support: 'help_centre', ...extra });
  if (c.terminatedAt) return out('terminated', c.terminatedAt, { earningEndsAt: c.attendanceCutoffAt ? new Date(c.attendanceCutoffAt).toISOString() : null });
  if (termination?.status === 'proposed') return out('termination_under_review', termination.initiatedAt);
  if (c.status === 'paused' && c.holdBy === 'admin' && holdBlocksRedemption(c.holdKind)) return out('emergency_suspension', c.updatedAt);
  if (c.enrolmentClosedAt && ['active', 'paused'].includes(c.status)) return out('enrolment_closed', c.enrolmentClosedAt);
  return null;
}

// ══ M7-1E-2 — emergency termination (D-R106, D-R109) ══════════════════════════════════════════════════════════════════

/** Why FitFlex ends a campaign early. PROPOSED values (M7-1E report §D): the brief fixes no taxonomy. */
export const TERMINATION_REASON_CATEGORIES = Object.freeze(['suspected_fraud', 'safety_compliance', 'partner_breach', 'gym_permanent_closure',
  'legal_or_regulatory', 'other']);

/** D-R106 proposal body → { value: { category, reason, explanation } } | { fields }. reason 3–200, explanation 20–2000. */
export function checkTerminationInput(body) {
  const fields = [];
  if (!TERMINATION_REASON_CATEGORIES.includes(body?.reasonCategory)) fields.push({ path: 'reasonCategory', code: 'invalid' });
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  const explanation = typeof body?.explanation === 'string' ? body.explanation.trim() : '';
  if (reason.length < 3 || reason.length > 200) fields.push({ path: 'reason', code: reason ? 'length' : 'required' });
  if (explanation.length < 20 || explanation.length > 2000) fields.push({ path: 'explanation', code: explanation ? 'length' : 'required' });
  if (fields.length) return { fields };
  return { value: { category: body.reasonCategory, reason, explanation } };
}

/**
 * The MATERIAL content of an impact assessment: what the members and the partner would lose or keep. A change in any of
 * these makes an assessment stale (D-R106: re-review). Timestamps and the clock are not material.
 */
export function impactMaterial(impact) {
  const k = impact?.cards || {};
  return { status: impact?.status ?? null, holdKind: impact?.holdKind ?? null, enrolmentClosed: Boolean(impact?.enrolmentClosed), committed: Number(impact?.committed) || 0,
    endsAt: impact?.endsAt ?? null, cards: Object.fromEntries(Object.keys(k).sort().map(x => [x, Number(k[x]) || 0])) };
}

/**
 * D-R106/D-R109: what an approved termination means for members, said plainly. Pure. No compensation, cash, replacement
 * reward or payout change is ever part of it.
 */
export function terminationOutcome(impact) {
  const k = impact?.cards || {};
  const unfinished = (k.zeroProgress || 0) + (k.welcomeCreditOnly || 0) + (k.partialProgress || 0) + (k.nearTarget || 0);
  const outcomes = ['visits_after_termination_earn_no_stamp', 'new_enrolments_stop'];
  if (unfinished) outcomes.push('unfinished_cards_end_reservations_released_after_final_reconciliation');
  if (k.completedAwaitingIssue) outcomes.push('completed_cards_keep_their_reward');
  if (k.issuedOutstanding) outcomes.push('issued_rewards_stay_redeemable_under_their_terms');
  if (k.underReview) outcomes.push('rewards_under_review_continue_review');
  if (k.openCases || k.openCorrections) outcomes.push('open_cases_and_disputes_continue');
  outcomes.push('no_compensation_cash_or_replacement_reward', 'support_and_dispute_channels_open');
  return { unfinishedCards: unfinished, keptRewards: (k.completedAwaitingIssue || 0) + (k.issuedOutstanding || 0) + (k.underReview || 0), outcomes };
}

/**
 * Persons behind an account (User.personId and the Person merge links), for "never the same person in both stages"
 * (D-R106). Pure: rows are { userId, personId } and persons { id, mergedIntoId }.
 */
export function personKeys({ userIds = [], users = [], persons = [] }) {
  const keys = new Set(userIds.map(id => `user:${id}`));
  for (const u of users) if (u.personId) keys.add(`person:${u.personId}`);
  for (const p of persons) {
    if (keys.has(`person:${p.id}`) && p.mergedIntoId) keys.add(`person:${p.mergedIntoId}`);
    if (p.mergedIntoId && keys.has(`person:${p.mergedIntoId}`)) keys.add(`person:${p.id}`);
  }
  return keys;
}
