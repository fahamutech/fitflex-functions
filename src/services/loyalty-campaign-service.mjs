// FitFlex Rewards (Loyalty) · M2 — campaign management (partner), approval and governance (FitFlex admin).
// docs/loyalty-m2-campaign-management.md. Dormant: reached only through routes behind LOYALTY + LOYALTY_CAMPAIGNS.
//
// Every operation: the caller's gym (partner) or the `loyalty` ACL (admin) is checked by the route and again here
// (actor.gymIds), the status move is checked against loyalty-rules AND the database triggers, the campaign's `version`
// is the optimistic lock (409 version_conflict), and the business change, one LoyaltyEvent per entity changed and one
// AuditLog row commit in ONE transaction. Nothing here touches check-ins, subscriptions, payments, payouts, settlement
// or corporate records (specs/loyalty-m2-*.specs.mjs check the source).
//
// Terms versions (D-R13): the campaign's terms are rows of LoyaltyCampaignTerms. One version may be open (draft or
// pending_approval) and one approved. Members keep the version they joined under; a new approved version applies to
// future enrolments only. Every revision needs FitFlex approval; `material` lists what changed that matters.
import { randomUUID } from 'node:crypto';
import { GYM_PURPOSES } from '../shared/gym-eligibility.mjs';
import * as R from '../shared/loyalty-rules.mjs';

// M7-1A fix: an extra `status` (the campaign's status) used to overwrite the HTTP status, so refusals such as
// invalid_transition answered 503. The campaign's status is now reported as campaignStatus.
const fail = (error, status, { status: campaignStatus, ...extra } = {}) => ({
  error, status, ...extra, ...(campaignStatus !== undefined ? { campaignStatus } : {}),
});
const plain = row => (row ? JSON.parse(JSON.stringify(row)) : null);
const newId = prefix => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
const iso = v => (v == null ? null : new Date(v).toISOString());
const TERMS_FIELDS = ['name', 'description', 'rewardName', 'rewardDescription', 'terms', 'rewardImageUrl', 'qualifyingSources',
  'eligibleCategories', 'stampsRequired', 'rewardValidityDays', 'estimatedCostTzs', 'rewardType', 'visibility',
  'passVisitsRequired', 'passWindowDays', 'welcomeCredits', 'objective'];
const OPEN_TERMS = ['draft', 'pending_approval'];
const REVISABLE = ['scheduled', 'active', 'paused'];
const INVENTORY_STATUSES = ['draft', 'pending_approval', 'scheduled', 'active', 'paused'];
const LIST_MAX = 100;

/** "YYYY-MM-DD" means the EAT day: a start at its first instant, an end at the end of that day. Instants pass through. */
export function normaliseWindow(body) {
  const out = { ...body };
  const day = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (day(body?.startsAt)) out.startsAt = R.eatDayBounds(body.startsAt).start.toISOString();
  if (day(body?.endsAt)) out.endsAt = R.eatDayBounds(body.endsAt).end.toISOString();
  return out;
}

const reasonOf = (b, { required = false } = {}) => {
  const r = typeof b?.reason === 'string' ? b.reason.trim() : '';
  if (!r) return required ? { error: 'required' } : { value: null };
  if (r.length < 3 || r.length > 500) return { error: 'length' };
  return { value: r };
};

export function createLoyaltyCampaignService({ db, gymGate, flags, now = () => new Date(), limits = {} }) {
  // ── reads ────────────────────────────────────────────────────────────────
  const loadTerms = async (q, campaignId) => (await q('LoyaltyCampaignTerms').where({ campaignId }).orderBy('version', 'asc')).map(plain);

  const termsView = t => (t ? {
    id: t.id, version: t.version, status: t.status, name: t.name, description: t.description, rewardName: t.rewardName,
    rewardDescription: t.rewardDescription, terms: t.terms, rewardImageUrl: t.rewardImageUrl, qualifyingActivity: t.qualifyingActivity,
    qualifyingSources: t.qualifyingSources, eligibleCategories: t.eligibleCategories, stampsRequired: t.stampsRequired,
    maxStampsPerDay: t.maxStampsPerDay, rewardsPerMember: t.rewardsPerMember, rewardValidityDays: t.rewardValidityDays,
    estimatedCostTzs: t.estimatedCostTzs, rewardType: t.rewardType, visibility: t.visibility, proposedEndsAt: iso(t.proposedEndsAt),
    passVisitsRequired: t.passVisitsRequired, passWindowDays: t.passWindowDays, welcomeCredits: t.welcomeCredits,
    objective: t.objective ?? null,
    createdBy: t.createdBy, createdAt: iso(t.createdAt), submittedBy: t.submittedBy, submittedAt: iso(t.submittedAt),
    decidedBy: t.decidedBy, decidedAt: iso(t.decidedAt), decisionReason: t.decisionReason, requiredChanges: t.requiredChanges ?? null,
    // FitFlex only (removed by partnerView): reviewer note and the FitFlex Pass exposure review (G2, G11).
    internalNote: t.internalNote ?? null, passExposureAckBy: t.passExposureAckBy ?? null, passExposureAckAt: iso(t.passExposureAckAt),
    passExposureNote: t.passExposureNote ?? null, passExposureScope: t.passExposureScope ?? null,
  } : null);

  function displayStatus(c, terms) {
    if (c.status !== 'draft') return c.status;
    const decided = terms.filter(t => ['approved', 'rejected', 'superseded'].includes(t.status));
    const last = decided[decided.length - 1];
    return last?.status === 'rejected' ? 'rejected' : 'draft';
  }

  function view(c, terms, extra = {}) {
    const approved = terms.find(t => t.status === 'approved') || null;
    const open = terms.find(t => OPEN_TERMS.includes(t.status)) || null;
    return {
      id: c.id, gymId: c.gymId, status: c.status, displayStatus: displayStatus(c, terms),
      holdBy: c.holdBy, holdKind: c.holdKind, holdReason: c.holdReason, holdReasonCategory: c.holdReasonCategory ?? null,
      redemptionWhileHeld: c.holdKind ? R.HOLD_REDEMPTION[c.holdKind] : null,
      endReason: c.endReason, startsAt: iso(c.startsAt), endsAt: iso(c.endsAt), attendanceCutoffAt: iso(c.attendanceCutoffAt),
      finalisedAt: iso(c.finalisedAt), inventoryTotal: c.inventoryTotal, committedCount: c.committedCount, fundedBy: c.fundedBy,
      passExposureReviewedInventory: c.passExposureReviewedInventory ?? null,
      createdBy: c.createdBy, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt), version: c.version,
      currentTerms: termsView(approved), openTerms: termsView(open),
      openChanges: open && approved ? R.materialChanges(approved, { ...open, endsAt: open.proposedEndsAt }) : [],
      ...extra,
    };
  }

  async function inventoryOf(q, c) {
    const rows = await q('LoyaltyReward').where({ campaignId: c.id }).groupBy('status').select('status').count({ n: '*' });
    const rewards = rows.flatMap(r => Array.from({ length: Number(r.n) }, () => ({ status: r.status })));
    const b = R.inventoryBreakdown({ inventoryTotal: c.inventoryTotal, rewards, committedCount: c.committedCount });
    const [{ n: capacityRejected }] = await q('LoyaltyEnrolmentAttempt').where({ campaignId: c.id, outcome: 'capacity_full' }).count({ n: '*' });
    const [{ n: attempts }] = await q('LoyaltyEnrolmentAttempt').where({ campaignId: c.id }).count({ n: '*' });
    const enrolments = (await q('LoyaltyEnrolment').where({ campaignId: c.id }).select('id', 'joinedAt', 'status')).map(plain);
    const stamps = await q('LoyaltyStampEntry').where({ campaignId: c.id, entryType: 'earn' }).groupBy('enrolmentId')
      .select('enrolmentId').min({ first: 'occurredAt' }).max({ last: 'occurredAt' });
    const activity = R.enrolmentActivity({
      enrolments,
      firstStampAt: new Map(stamps.map(s => [s.enrolmentId, s.first])),
      lastStampAt: new Map(stamps.map(s => [s.enrolmentId, s.last])),
      now: now(),
    });
    return {
      ...b, utilisation: c.inventoryTotal ? Math.round((b.committed / c.inventoryTotal) * 1000) / 10 : 0,
      completedCards: b.issuedOutstanding + b.underReview + b.redeemed + b.expired + b.voided,
      enrolmentAttempts: Number(attempts), capacityRejected: Number(capacityRejected), ...activity,
      // D-R20: no reservation is ever forfeited for inactivity; these figures are for reporting only.
      inactivityForfeiture: 'none',
    };
  }

  // ── partner presentation (G2, D-R96) ─────────────────────────────────────
  // Partner payloads are REBUILT from allow-lists (never copied and pruned), so a field added to the admin view can never
  // leak: no reviewer identity, internal note, Pass exposure note, raw actor id, request id or member information.

  /** id → { userType, displayName } for the people named in a payload. */
  async function peopleOf(q, ids) {
    const wanted = [...new Set(ids.filter(x => typeof x === 'string' && x))];
    if (!wanted.length) return new Map();
    const rows = (await q('User').whereIn('id', wanted).select('id', 'userType', 'displayName')).map(plain);
    return new Map(rows.map(r => [r.id, r]));
  }
  /** D-R96: gym staff by display name; FitFlex decision-makers as "FitFlex Team"; automation as "FitFlex System". */
  function actorLabel(people, id, role = null) {
    if (role === 'system' || id === 'system' || (typeof id === 'string' && id.startsWith('system:'))) return { kind: 'fitflex_system', name: 'FitFlex System' };
    const p = people.get(id);
    if (role === 'admin' || p?.userType === 'admin') return { kind: 'fitflex_team', name: 'FitFlex Team' };
    if (role === 'member' || p?.userType === 'member') return { kind: 'member', name: null };
    if (p && ['gym_operator', 'gym_staff'].includes(p.userType)) return { kind: 'gym_user', name: p.displayName ?? null };
    // Unknown or removed account: a gym-side role is shown without a name (former staff keep their place in history).
    return { kind: ['owner', 'manager', 'staff'].includes(role) ? 'gym_user' : 'fitflex_system', name: ['owner', 'manager', 'staff'].includes(role) ? null : 'FitFlex System' };
  }
  const TERMS_PUBLIC = ['id', 'version', 'status', 'name', 'description', 'rewardName', 'rewardDescription', 'terms', 'rewardImageUrl',
    'qualifyingActivity', 'qualifyingSources', 'eligibleCategories', 'stampsRequired', 'maxStampsPerDay', 'rewardsPerMember',
    'rewardValidityDays', 'estimatedCostTzs', 'rewardType', 'visibility', 'proposedEndsAt', 'passVisitsRequired', 'passWindowDays',
    'welcomeCredits', 'objective', 'createdAt', 'submittedAt', 'decidedAt', 'decisionReason', 'requiredChanges'];
  const CAMPAIGN_PUBLIC = ['id', 'gymId', 'status', 'displayStatus', 'holdBy', 'holdKind', 'holdReason', 'holdReasonCategory',
    'redemptionWhileHeld', 'endReason', 'startsAt', 'endsAt', 'attendanceCutoffAt', 'finalisedAt', 'inventoryTotal', 'committedCount',
    'fundedBy', 'passExposureReviewedInventory', 'createdAt', 'updatedAt', 'version', 'openChanges', 'inventory'];
  const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
  function partnerTerms(t, people) {
    if (!t) return null;
    return {
      ...pick(t, TERMS_PUBLIC),
      createdByActor: actorLabel(people, t.createdBy), submittedByActor: t.submittedBy ? actorLabel(people, t.submittedBy) : null,
      decidedBy: t.decidedAt ? { kind: 'fitflex_team', name: 'FitFlex Team' } : null,
    };
  }
  function partnerCampaign(c, people, viewerId) {
    const out = { ...pick(c, CAMPAIGN_PUBLIC), currentTerms: partnerTerms(c.currentTerms, people), openTerms: partnerTerms(c.openTerms, people),
      createdByActor: actorLabel(people, c.createdBy), createdByYou: Boolean(viewerId) && c.createdBy === viewerId };
    if (Array.isArray(c.termsVersions)) out.termsVersions = c.termsVersions.map(t => partnerTerms(t, people));
    if (c.changed !== undefined) out.changed = c.changed;
    return out;
  }
  // Event data a gym may see (everything else in LoyaltyEvent.data stays internal).
  const HISTORY_DATA = ['revision', 'material', 'changed', 'edited', 'reasonCategory', 'ownerReviewRequired', 'inventoryFrom', 'inventoryTo',
    'holdBy', 'holdKind', 'liftedHold', 'endsAtFrom', 'endsAtTo', 'discarded', 'attendanceCutoffAt', 'redemption'];
  const PARTNER_HISTORY_ENTITIES = ['campaign', 'terms', 'interruption'];
  function partnerHistory(rows, people) {
    return rows.filter(e => PARTNER_HISTORY_ENTITIES.includes(e.entityType)).map(e => ({
      at: e.at, entityType: e.entityType, termsId: e.termsId ?? null, from: e.from, to: e.to,
      actor: actorLabel(people, e.actorId, e.actorRole), reason: e.reason ?? null,
      data: e.data && typeof e.data === 'object' ? pick(e.data, HISTORY_DATA) : {},
    }));
  }
  /** Rebuild a partner route's answer from allow-lists. Errors and plain answers pass through. */
  async function partnerize(out, { viewerId = null } = {}) {
    if (!out || out.error) return out;
    const ids = [];
    const collect = c => {
      if (!c) return;
      ids.push(c.createdBy);
      for (const t of [c.currentTerms, c.openTerms, ...(c.termsVersions || [])]) if (t) ids.push(t.createdBy, t.submittedBy, t.decidedBy);
    };
    if (out.campaign) collect(out.campaign);
    if (Array.isArray(out.campaigns)) out.campaigns.forEach(collect);
    if (Array.isArray(out.history)) out.history.forEach(e => ids.push(e.actorId));
    const people = await peopleOf(db, ids);
    const res = { ...out };
    if (out.campaign) res.campaign = partnerCampaign(out.campaign, people, viewerId);
    if (Array.isArray(out.campaigns)) res.campaigns = out.campaigns.map(c => partnerCampaign(c, people, viewerId));
    if (Array.isArray(out.history)) res.history = partnerHistory(out.history, people);
    return res;
  }

  // ── guards ───────────────────────────────────────────────────────────────
  const partnerOk = (actor, gymId) => actor?.role === 'admin' || (Array.isArray(actor?.gymIds) && actor.gymIds.includes(gymId));

  async function gymReady(q, gymId) {
    const gym = plain(await q('Gym').where({ id: gymId }).first('id', 'name'));
    if (!gym) return fail('gym_not_found', 404);
    const en = plain(await q('LoyaltyGymEnablement').where({ gymId }).first());
    if (!en?.enabled) return fail('gym_not_enabled', 409);
    const gate = await gymGate.check(gymId, GYM_PURPOSES.CHECKIN);
    if (!gate?.allowed) return fail('gym_not_eligible', 409, { code: gate?.code ?? 'unavailable' });
    return { gym, enablement: en };
  }

  async function load(q, { actor, gymId, campaignId, lock = false }) {
    if (typeof campaignId !== 'string' || !campaignId || campaignId.length > 100) return fail('campaign_not_found', 404);
    let query = q('LoyaltyCampaign').where({ id: campaignId });
    if (lock) query = query.forUpdate();
    const c = plain(await query.first());
    // A campaign of another gym is reported exactly like a missing one (no cross-gym probing).
    if (!c || (gymId && c.gymId !== gymId) || !partnerOk(actor, c.gymId)) return fail('campaign_not_found', 404);
    return { campaign: c };
  }

  /**
   * M7-1A: who is acting, re-read from the database inside the operation (D-R81, D-R92, D-R93). The token's role is never
   * trusted on its own: a former staff member, a removed gym, a suspended account or a revoked loyalty_manage scope
   * counts at once. `lock` takes FOR SHARE on the user row, so a permission change committed by the owner while this
   * operation runs is either seen here or waits until it commits. FitFlex admins act through the admin API.
   */
  async function partnerActor(q, actor, gymId, { lock = false } = {}) {
    if (actor?.role === 'admin') return { actor };
    if (typeof actor?.id !== 'string' || !actor.id) return fail('acl_forbidden', 403, { requiredScope: R.STAFF_SCOPE_MANAGE });
    let query = q('User').where({ id: actor.id });
    if (lock) query = query.forShare();
    const u = plain(await query.first('id', 'userType', 'accountStatus', 'aclPermissions', 'gymId', 'gymIds'));
    const role = u?.accountStatus === 'active' ? R.gymLoyaltyRole(u) : null;
    const gyms = Array.isArray(u?.gymIds) && u.gymIds.length ? u.gymIds : (u?.gymId ? [u.gymId] : []);
    const tokenGyms = Array.isArray(actor.gymIds) ? actor.gymIds : [];
    // The gym must be granted both by the authoritative user row and by the request's own access check. A gym that is
    // not (or no longer) theirs answers not_your_gym, which campaign routes report as campaign_not_found (no probing).
    if (!gyms.includes(gymId) || !tokenGyms.includes(gymId)) return fail('not_your_gym', 403);
    if (!role || role === 'staff') return fail('acl_forbidden', 403, { requiredScope: R.STAFF_SCOPE_MANAGE });
    return { actor: { ...actor, role, gymIds: [gymId] } };
  }

  /** partnerActor + load: the refreshed actor and the campaign (locked when asked). */
  async function enter(q, { actor, gymId, campaignId, lock = false }) {
    const who = await partnerActor(q, actor, gymId, { lock });
    if (who.error === 'not_your_gym') return fail('campaign_not_found', 404);
    if (who.error) return who;
    const found = await load(q, { actor: who.actor, gymId, campaignId, lock });
    if (found.error) return found;
    return { campaign: found.campaign, actor: who.actor };
  }

  const ownerOnly = (actor, capability) => (R.can(actor.role, capability) ? null : fail('owner_required', 403, { role: actor.role }));

  const versionOk = (c, body) => {
    if (!Number.isInteger(body?.version)) return fail('validation_failed', 422, { fields: [{ path: 'version', code: 'required' }] });
    if (body.version !== c.version) return fail('version_conflict', 409, { version: c.version });
    return null;
  };

  // ── writes ───────────────────────────────────────────────────────────────
  async function record(trx, { actor, at, entityType, entityId, campaign, termsId = null, fromState, toState, reason = null, data = null, action, before = null, after = null }) {
    await trx('LoyaltyEvent').insert({
      id: newId('lev'), entityType, entityId, gymId: campaign.gymId, campaignId: campaign.id, termsId, fromState: fromState ?? null,
      toState, actorId: actor.id, actorRole: actor.role === 'manager' ? 'owner' : actor.role, reason, requestId: actor.requestId ?? null,
      data: data ? JSON.stringify({ ...data, actorRole: actor.role }) : JSON.stringify({ actorRole: actor.role }), at,
    });
    if (action) {
      await trx('AuditLog').insert({
        id: `aud_${randomUUID().slice(0, 12)}`, at, actor: actor.id, action, target: campaign.id,
        before: before ? JSON.stringify(before) : null,
        after: JSON.stringify({ ...(after || {}), gymId: campaign.gymId, termsId, role: actor.role, requestId: actor.requestId ?? null }),
        reason,
      });
    }
  }

  /** Update the campaign under its version; 0 rows = someone else changed it first. */
  async function bump(trx, c, patch, at) {
    const n = await trx('LoyaltyCampaign').where({ id: c.id, version: c.version }).update({ ...patch, version: c.version + 1, updatedAt: at });
    if (!n) throw Object.assign(new Error('version_conflict'), { loyalty: fail('version_conflict', 409) });
    return { ...c, ...patch, version: c.version + 1 };
  }

  /** Map database refusals to API errors; anything unknown is rethrown. */
  function mapDbError(err) {
    if (err?.loyalty) return err.loyalty;
    const text = `${err?.constraint ?? ''} ${err?.message ?? ''}`;
    if (err?.code === '23505' && /one_live_per_gym/.test(text)) return fail('active_campaign_exists', 409);
    if (err?.code === '23505' && /one_open|one_approved/.test(text)) return fail('version_conflict', 409);
    if (err?.code === '23514' && /self_approval/.test(text)) return fail('self_approval', 403);
    if (err?.code === '23514' && /committed_check|inventory/.test(text)) return fail('below_committed', 409);
    if (err?.code === 'P0001') return fail('invalid_transition', 409, { detail: String(err.message).slice(0, 200) });
    if (err?.code === '40P01' || err?.code === '40001') return fail('version_conflict', 409);
    throw err;
  }

  async function tx(fn) {
    try {
      return await db.transaction(fn);
    } catch (err) {
      return mapDbError(err);
    }
  }

  // Full terms input for validation: stored values overlaid with the request.
  const termsInput = (t, c, body) => {
    const base = {};
    if (t) for (const k of TERMS_FIELDS) base[k] = t[k];
    if (c) Object.assign(base, { startsAt: iso(c.startsAt), endsAt: iso(c.endsAt), inventoryTotal: c.inventoryTotal });
    return { ...base, ...normaliseWindow(body || {}) };
  };
  const termsRow = v => ({
    name: v.name, description: v.description, rewardName: v.rewardName, rewardDescription: v.rewardDescription, terms: v.terms,
    rewardImageUrl: v.rewardImageUrl ?? null, qualifyingSources: v.qualifyingSources, eligibleCategories: v.eligibleCategories,
    stampsRequired: v.stampsRequired, rewardValidityDays: v.rewardValidityDays, estimatedCostTzs: v.estimatedCostTzs,
    rewardType: 'in_kind', visibility: v.visibility,
    passVisitsRequired: v.passVisitsRequired, passWindowDays: v.passWindowDays, welcomeCredits: v.welcomeCredits,
    objective: v.objective ?? null,
  });
  const validate = (input, enablement, { isNew }) => R.validateTerms(input, {
    env: flags(), allowedCategories: enablement?.allowedCategories ?? [], allowManual: false, now: now(), isNew, limits,
  });

  // ── partner operations ───────────────────────────────────────────────────

  async function list({ actor, gymId, status }) {
    if (!partnerOk(actor, gymId)) return fail('not_your_gym', 403);
    const who = await partnerActor(db, actor, gymId);
    if (who.error) return who;
    let q = db('LoyaltyCampaign').where({ gymId }).orderBy('createdAt', 'desc').limit(LIST_MAX);
    if (typeof status === 'string' && status) q = q.where({ status });
    const rows = (await q).map(plain);
    const terms = rows.length ? (await db('LoyaltyCampaignTerms').whereIn('campaignId', rows.map(r => r.id)).orderBy('version')).map(plain) : [];
    return { campaigns: rows.map(c => view(c, terms.filter(t => t.campaignId === c.id))) };
  }

  // ── M7-1C reads (G1, G5, G6, G12, D-R103). None of these writes anything. ─────────────────────────────────────

  /** G1: every campaign of the gym in one answer, with its inventory picture and what needs attention. */
  async function overview({ actor, gymId }) {
    if (!partnerOk(actor, gymId)) return fail('not_your_gym', 403);
    const who = await partnerActor(db, actor, gymId);
    if (who.error) return who;
    const at = now();
    const recent = new Date(+at - 90 * 86_400_000);
    const rows = (await db('LoyaltyCampaign').where({ gymId })
      .where(b => b.whereNotIn('status', ['cancelled', 'completed']).orWhere('updatedAt', '>=', recent))
      .orderBy('createdAt', 'desc').limit(LIST_MAX)).map(plain);
    const ids = rows.map(r => r.id);
    const [terms, rewardRows, enrolRows] = ids.length ? await Promise.all([
      db('LoyaltyCampaignTerms').whereIn('campaignId', ids).orderBy('version').then(r => r.map(plain)),
      db('LoyaltyReward').whereIn('campaignId', ids).groupBy('campaignId', 'status').select('campaignId', 'status').count({ n: '*' }),
      db('LoyaltyEnrolment').whereIn('campaignId', ids).where({ status: 'active' }).groupBy('campaignId').select('campaignId').count({ n: '*' }),
    ]) : [[], [], []];
    const totals = { campaigns: rows.length, live: 0, needsAttention: 0, activeMembers: 0, committed: 0, available: 0 };
    const campaigns = rows.map((c) => {
      const mine = terms.filter(t => t.campaignId === c.id);
      const rewards = rewardRows.filter(r => r.campaignId === c.id).flatMap(r => Array.from({ length: Number(r.n) }, () => ({ status: r.status })));
      const inv = R.inventoryBreakdown({ inventoryTotal: c.inventoryTotal, rewards, committedCount: c.committedCount });
      const v = view(c, mine);
      const t = v.openTerms ?? v.currentTerms;
      const open = mine.find(x => OPEN_TERMS.includes(x.status));
      const lastRejected = [...mine].reverse().find(x => x.status === 'rejected');
      // D-R95: judged on the database counter (committedCount), the figure that refuses new reservations at 100%.
      const warning = ['scheduled', 'active', 'paused'].includes(c.status) ? R.inventoryWarningLevel({ committed: c.committedCount, total: c.inventoryTotal }) : null;
      const attention = [];
      if (open?.status === 'draft' && c.status === 'draft' && lastRejected) attention.push('changes_requested');
      else if (open?.status === 'draft') attention.push(c.status === 'draft' ? 'draft_not_submitted' : 'revision_not_submitted');
      if (open?.status === 'pending_approval') attention.push('awaiting_fitflex');
      if (c.status === 'paused') attention.push(c.holdBy === 'owner' ? 'paused_by_gym' : 'held_by_fitflex');
      if (warning) attention.push(`inventory_${warning}`);
      if (c.status === 'closing') attention.push('closing');
      const activeMembers = Number(enrolRows.find(r => r.campaignId === c.id)?.n || 0);
      if (['scheduled', 'active', 'paused', 'pending_approval'].includes(c.status)) totals.live += 1;
      if (attention.length) totals.needsAttention += 1;
      totals.activeMembers += activeMembers; totals.committed += inv.committed;
      if (['scheduled', 'active', 'paused'].includes(c.status)) totals.available += inv.available;
      return { id: c.id, status: c.status, displayStatus: v.displayStatus, name: t?.name ?? null, rewardName: t?.rewardName ?? null, objective: t?.objective ?? null,
        startsAt: v.startsAt, endsAt: v.endsAt, holdBy: c.holdBy ?? null, holdKind: c.holdKind ?? null, holdReasonCategory: c.holdReasonCategory ?? null,
        version: c.version, termsVersion: t?.version ?? null, openChange: open?.status ?? null, activeMembers, inventory: inv, inventoryWarning: warning, attention };
    });
    // Nested (not a top-level `campaigns`): these are summaries already free of people ids, not full campaign views.
    return { overview: { gymId, asOf: at.toISOString(), totals, campaigns } };
  }

  /** G6: what this gym may set, and what the signed-in person may do. Read-only. */
  async function settings({ actor, gymId }) {
    if (!partnerOk(actor, gymId)) return fail('not_your_gym', 403);
    const who = await partnerActor(db, actor, gymId);
    if (who.error) return who;
    const en = plain(await db('LoyaltyGymEnablement').where({ gymId }).first());
    const env = flags();
    const role = who.actor.role;
    return { settings: {
      gymId, enablement: { enabled: Boolean(en?.enabled), stampsEnabled: Boolean(en?.stampsEnabled), allowedCategories: en?.allowedCategories ?? [] },
      availableCategories: R.effectiveCategories({ env, allowedCategories: en?.allowedCategories ?? [], eligibleCategories: R.LOYALTY_CATEGORIES.filter(x => x !== 'trainer') }),
      features: { platformMembers: Boolean(env.platformMembers), sponsoredMembers: Boolean(env.sponsoredMembers), welcomeCredits: Boolean(env.welcomeCredits) },
      limits: { ...R.TERMS_LIMITS, ...limits }, passDefaults: R.PASS_DEFAULTS, passWindows: R.PASS_WINDOWS, welcomeMax: R.WELCOME_MAX,
      objectives: R.CAMPAIGN_OBJECTIVES, pauseReasonCategories: R.PAUSE_REASON_CATEGORIES, qualifyingSources: { default: R.DEFAULT_QUALIFYING_SOURCES, verified: R.VERIFIED_SOURCES },
      rewardTypes: ['in_kind'], fixed: { rewardsPerMember: 1, maxStampsPerDay: 1, fundedBy: 'partner', cashValue: false, transferable: false },
      you: { role, capabilities: Object.keys(R.CAPABILITIES).filter(cap => R.can(role, cap)) },
    } };
  }

  /**
   * G5: what cancelling now would do, under the CURRENT rules (subject to the M7-1E closure decision). The answer
   * carries the campaign version and committed count; cancel accepts { version, previewCommitted } and refuses with
   * version_conflict / preview_stale if either moved. freshUntil is advice for the screen (re-read after it).
   */
  async function cancelPreview({ actor, gymId, campaignId }) {
    const found = await enter(db, { actor, gymId, campaignId });
    if (found.error) return found;
    const c = found.campaign;
    const at = now();
    const inv = await inventoryOf(db, c);
    const eff = R.cancellationEffects(c, inv);
    const approved = (await loadTerms(db, c.id)).find(t => t.status === 'approved');
    const outstanding = inv.reservedProgressing + inv.issuedOutstanding + inv.underReview;
    return { preview: {
      campaignId: c.id, version: c.version, committed: c.committedCount, asOf: at.toISOString(), freshUntil: new Date(+at + 5 * 60_000).toISOString(),
      subjectTo: 'M7-1E', canCancel: R.can(found.actor.role, 'campaign.cancel') && eff.outcome !== 'not_allowed', outcome: eff.outcome, effects: eff.effects,
      inventory: inv, outstandingRewards: outstanding,
      estimatedOutstandingCostTzs: Number.isInteger(approved?.estimatedCostTzs) ? outstanding * approved.estimatedCostTzs : null,
      costBasis: 'partner_estimate_not_a_fitflex_charge',
    } };
  }

  /** G12: the member preview of the open (or current) terms, with the D-R102 worked examples or given scenarios. Writes nothing. */
  async function memberPreview({ actor, gymId, campaignId, body }) {
    const found = await enter(db, { actor, gymId, campaignId });
    if (found.error) return found;
    const c = found.campaign;
    const terms = await loadTerms(db, c.id);
    const t = (body?.terms === 'current' ? null : terms.find(x => OPEN_TERMS.includes(x.status))) ?? terms.find(x => x.status === 'approved');
    if (!t) return fail('no_draft', 409);
    const en = plain(await db('LoyaltyGymEnablement').where({ gymId: c.gymId }).first());
    const given = Array.isArray(body?.scenarios) ? body.scenarios : null;
    if (given && given.length > 20) return fail('validation_failed', 422, { fields: [{ path: 'scenarios', code: 'too_many' }] });
    const p = R.memberPreview({ campaign: c, terms: t, enablement: en, env: flags(), scenarios: given ?? R.standardPreviewScenarios(t), now: now() });
    return { preview: { campaignId: c.id, termsVersion: t.version, termsStatus: t.status, version: c.version, ...p } };
  }

  /** D-R103: the cost picture of an inventory increase before it is made (?inventoryTotal=). Informational. */
  async function inventoryPreview({ actor, gymId, campaignId, query }) {
    const found = await enter(db, { actor, gymId, campaignId });
    if (found.error) return found;
    const c = found.campaign;
    const next = Number(query?.inventoryTotal);
    if (!Number.isInteger(next) || next < 1 || next > R.TERMS_LIMITS.inventoryTotal[1]) return fail('validation_failed', 422, { fields: [{ path: 'inventoryTotal', code: 'out_of_range' }] });
    const approved = (await loadTerms(db, c.id)).find(t => t.status === 'approved') ?? (await loadTerms(db, c.id)).find(t => OPEN_TERMS.includes(t.status));
    const impact = R.inventoryCostImpact({ inventoryTotal: c.inventoryTotal, next, estimatedCostTzs: approved?.estimatedCostTzs });
    const refusal = next <= c.inventoryTotal ? 'not_an_increase'
      : !R.checkExposureCeiling({ approvedTerms: approved?.status === 'approved' ? approved : null, reviewedInventory: c.passExposureReviewedInventory, next }).ok ? 'pass_exposure_review_required'
        : !R.can(found.actor.role, 'campaign.inventory') ? 'owner_required' : null;
    return { preview: { campaignId: c.id, version: c.version, ...impact, allowed: !refusal, refusal } };
  }

  async function detail({ actor, gymId, campaignId }) {
    const found = await enter(db, { actor, gymId, campaignId });
    if (found.error) return found;
    const c = found.campaign;
    const terms = await loadTerms(db, c.id);
    return { campaign: view(c, terms, { termsVersions: terms.map(termsView), inventory: await inventoryOf(db, c) }) };
  }

  async function createDraft({ actor, gymId, body }) {
    if (!partnerOk(actor, gymId)) return fail('not_your_gym', 403);
    const ready = await gymReady(db, gymId);
    if (ready.error) return ready;
    const checked = validate(normaliseWindow(body || {}), ready.enablement, { isNew: true });
    if (checked.fields) return fail('validation_failed', 422, { fields: checked.fields });
    const v = checked.values;
    const at = now();
    return tx(async (trx) => {
      const who = await partnerActor(trx, actor, gymId, { lock: true });
      if (who.error) return who;
      actor = who.actor;
      if (!R.can(actor.role, 'campaign.manage')) return fail('role_not_allowed', 403);
      const c = { id: newId('lcp'), gymId, status: 'draft', startsAt: v.startsAt, endsAt: v.endsAt, inventoryTotal: v.inventoryTotal, createdBy: actor.id, version: 1, createdAt: at, updatedAt: at };
      await trx('LoyaltyCampaign').insert(c);
      const t = { id: newId('lct'), campaignId: c.id, version: 1, status: 'draft', ...termsRow(v), createdBy: actor.id, createdAt: at, updatedAt: at };
      await trx('LoyaltyCampaignTerms').insert(t);
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: c, termsId: t.id, toState: 'draft', action: 'loyalty.campaign_created', after: { status: 'draft' } });
      await record(trx, { actor, at, entityType: 'terms', entityId: t.id, campaign: c, termsId: t.id, toState: 'draft' });
      const saved = plain(await trx('LoyaltyCampaign').where({ id: c.id }).first());
      return { campaign: view(saved, await loadTerms(trx, c.id)) };
    });
  }

  /** Edit the open DRAFT terms (a new campaign, or a revision of a running one). */
  async function editDraft({ actor, gymId, campaignId, body }) {
    const at = now();
    return tx(async (trx) => {
      const found = await enter(trx, { actor, gymId, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      actor = found.actor;
      if (!R.can(actor.role, 'campaign.manage')) return fail('role_not_allowed', 403);
      const stale = versionOk(c, body); if (stale) return stale;
      const terms = await loadTerms(trx, c.id);
      const draft = terms.find(t => t.status === 'draft');
      if (!draft) return fail('no_draft', 409, { status: c.status });
      const ready = await gymReady(trx, c.gymId);
      if (ready.error) return ready;
      const isRevision = c.status !== 'draft';
      const input = termsInput(draft, c, body);
      if (isRevision) {
        // A revision cannot move the start or touch inventory; a later end is a proposal applied on approval.
        input.startsAt = iso(c.startsAt); input.inventoryTotal = c.inventoryTotal;
        input.endsAt = body?.endsAt !== undefined ? normaliseWindow(body).endsAt : iso(draft.proposedEndsAt ?? c.endsAt);
      }
      const checked = validate(input, ready.enablement, { isNew: !isRevision });
      if (checked.fields) return fail('validation_failed', 422, { fields: checked.fields });
      const v = checked.values;
      if (isRevision && +v.endsAt < +new Date(c.endsAt)) return fail('validation_failed', 422, { fields: [{ path: 'endsAt', code: 'cannot_shorten' }] });
      await trx('LoyaltyCampaignTerms').where({ id: draft.id }).update({
        ...termsRow(v), proposedEndsAt: isRevision && +v.endsAt !== +new Date(c.endsAt) ? v.endsAt : null, updatedAt: at,
      });
      const patch = isRevision ? {} : { startsAt: v.startsAt, endsAt: v.endsAt, inventoryTotal: v.inventoryTotal };
      const next = await bump(trx, c, patch, at);
      await record(trx, { actor, at, entityType: 'terms', entityId: draft.id, campaign: next, termsId: draft.id, fromState: 'draft', toState: 'draft',
        data: { edited: Object.keys(body || {}).filter(k => k !== 'version').sort() }, action: 'loyalty.campaign_draft_edited' });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  /** Dry run: would the open draft pass submission now? Writes nothing. */
  async function check({ actor, gymId, campaignId }) {
    const found = await enter(db, { actor, gymId, campaignId });
    if (found.error) return found;
    const c = found.campaign;
    const terms = await loadTerms(db, c.id);
    const draft = terms.find(t => t.status === 'draft');
    if (!draft) return fail('no_draft', 409, { status: c.status });
    const ready = await gymReady(db, c.gymId);
    const isRevision = c.status !== 'draft';
    const input = termsInput(draft, c, {});
    if (isRevision) input.endsAt = iso(draft.proposedEndsAt ?? c.endsAt);
    const checked = validate(input, ready.enablement, { isNew: !isRevision });
    const problems = [...(checked.fields || [])];
    if (ready.error) problems.push({ path: 'gym', code: ready.error });
    return { valid: problems.length === 0, fields: problems };
  }

  async function submit({ actor, gymId, campaignId, body }) {
    const at = now();
    return tx(async (trx) => {
      const found = await enter(trx, { actor, gymId, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      actor = found.actor;
      const denied = ownerOnly(actor, 'campaign.submit'); if (denied) return denied; // D-R81: new campaigns and revisions
      const stale = versionOk(c, body); if (stale) return stale;
      const draft = (await loadTerms(trx, c.id)).find(t => t.status === 'draft');
      if (!draft) return fail('no_draft', 409, { status: c.status });
      if (c.status !== 'draft' && !REVISABLE.includes(c.status)) return fail('invalid_transition', 409, { status: c.status });
      const ready = await gymReady(trx, c.gymId);
      if (ready.error) return ready;
      const isRevision = c.status !== 'draft';
      const input = termsInput(draft, c, {});
      if (isRevision) input.endsAt = iso(draft.proposedEndsAt ?? c.endsAt);
      const checked = validate(input, ready.enablement, { isNew: !isRevision });
      if (checked.fields) return fail('validation_failed', 422, { fields: checked.fields });
      if (!isRevision) {
        const move = R.checkCampaignMove({ from: 'draft', to: 'pending_approval', role: actor.role });
        if (!move.ok) return fail(move.error, 403);
      }
      await trx('LoyaltyCampaignTerms').where({ id: draft.id }).update({ status: 'pending_approval', submittedAt: at, submittedBy: actor.id, updatedAt: at });
      const next = await bump(trx, c, isRevision ? {} : { status: 'pending_approval' }, at);
      await record(trx, { actor, at, entityType: 'terms', entityId: draft.id, campaign: next, termsId: draft.id, fromState: 'draft', toState: 'pending_approval' });
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, termsId: draft.id, fromState: c.status,
        toState: next.status, data: { revision: isRevision }, action: isRevision ? 'loyalty.campaign_revision_submitted' : 'loyalty.campaign_submitted',
        before: { status: c.status }, after: { status: next.status } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  /** A fresh draft copy of `t` (after a withdrawal or rejection of a NEW campaign), so the partner can fix and resubmit. */
  async function redraft(trx, c, t, actor, at) {
    const versions = await trx('LoyaltyCampaignTerms').where({ campaignId: c.id }).max({ v: 'version' }).first();
    const copy = { id: newId('lct'), campaignId: c.id, version: Number(versions.v) + 1, status: 'draft', createdBy: actor.id, createdAt: at, updatedAt: at };
    for (const k of TERMS_FIELDS) copy[k] = t[k];
    for (const k of ['name', 'description', 'rewardName', 'rewardDescription', 'terms']) copy[k] = JSON.stringify(t[k]);
    await trx('LoyaltyCampaignTerms').insert(copy);
    await record(trx, { actor, at, entityType: 'terms', entityId: copy.id, campaign: c, termsId: copy.id, toState: 'draft', data: { copiedFrom: t.id } });
    return copy;
  }

  async function withdraw({ actor, gymId, campaignId, body }) {
    const at = now();
    return tx(async (trx) => {
      const found = await enter(trx, { actor, gymId, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      actor = found.actor;
      const denied = ownerOnly(actor, 'campaign.withdraw'); if (denied) return denied; // D-R92: new campaigns and revisions
      const stale = versionOk(c, body); if (stale) return stale;
      const pending = (await loadTerms(trx, c.id)).find(t => t.status === 'pending_approval');
      if (!pending) return fail('nothing_pending', 409, { status: c.status });
      const isRevision = c.status !== 'pending_approval';
      if (!isRevision) {
        const move = R.checkCampaignMove({ from: 'pending_approval', to: 'draft', role: actor.role });
        if (!move.ok) return fail(move.error, 403);
      }
      await trx('LoyaltyCampaignTerms').where({ id: pending.id }).update({ status: 'withdrawn', updatedAt: at });
      const next = await bump(trx, c, isRevision ? {} : { status: 'draft' }, at);
      await record(trx, { actor, at, entityType: 'terms', entityId: pending.id, campaign: next, termsId: pending.id, fromState: 'pending_approval', toState: 'withdrawn' });
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, termsId: pending.id, fromState: c.status, toState: next.status,
        action: 'loyalty.campaign_withdrawn', before: { status: c.status }, after: { status: next.status } });
      if (!isRevision) await redraft(trx, next, pending, actor, at);
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  /** New terms version for a scheduled/active/paused campaign. Applies to future enrolments only, after approval. */
  async function createRevision({ actor, gymId, campaignId, body }) {
    const at = now();
    return tx(async (trx) => {
      const found = await enter(trx, { actor, gymId, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      actor = found.actor;
      if (!R.can(actor.role, 'campaign.manage')) return fail('role_not_allowed', 403);
      const stale = versionOk(c, body); if (stale) return stale;
      if (!REVISABLE.includes(c.status)) return fail('invalid_transition', 409, { status: c.status });
      const terms = await loadTerms(trx, c.id);
      if (terms.some(t => OPEN_TERMS.includes(t.status))) return fail('revision_open', 409);
      const approved = terms.find(t => t.status === 'approved');
      const ready = await gymReady(trx, c.gymId);
      if (ready.error) return ready;
      const changes = { ...(body || {}) }; delete changes.version;
      for (const k of ['startsAt', 'inventoryTotal', 'gymId', 'rewardType']) {
        if (changes[k] !== undefined && !(k === 'rewardType' && changes[k] === 'in_kind')) {
          return fail('validation_failed', 422, { fields: [{ path: k, code: R.CHANGE_POLICY[k]?.via === 'direct' ? 'use_inventory_operation' : 'not_changeable' }] });
        }
      }
      const input = termsInput(approved, c, changes);
      input.startsAt = iso(c.startsAt); input.inventoryTotal = c.inventoryTotal;
      const checked = validate(input, ready.enablement, { isNew: false });
      if (checked.fields) return fail('validation_failed', 422, { fields: checked.fields });
      const v = checked.values;
      if (+v.endsAt < +new Date(c.endsAt)) return fail('validation_failed', 422, { fields: [{ path: 'endsAt', code: 'cannot_shorten' }] });
      const material = R.materialChanges({ ...approved, endsAt: c.endsAt }, v);
      const allChanged = [...TERMS_FIELDS, 'endsAt'].filter(k => {
        if (k === 'endsAt') return +v.endsAt !== +new Date(c.endsAt);
        return JSON.stringify(approved?.[k] ?? null) !== JSON.stringify(v[k] ?? null);
      });
      if (!allChanged.length) return fail('no_changes', 422);
      const t = {
        id: newId('lct'), campaignId: c.id, version: Math.max(...terms.map(x => x.version)) + 1, status: 'draft', ...termsRow(v),
        proposedEndsAt: +v.endsAt !== +new Date(c.endsAt) ? v.endsAt : null, createdBy: actor.id, createdAt: at, updatedAt: at,
      };
      await trx('LoyaltyCampaignTerms').insert(t);
      const next = await bump(trx, c, {}, at);
      await record(trx, { actor, at, entityType: 'terms', entityId: t.id, campaign: next, termsId: t.id, toState: 'draft',
        data: { revisionOf: approved?.id ?? null, changed: allChanged, material }, action: 'loyalty.campaign_revision_created', after: { changed: allChanged, material } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)), changed: allChanged, material };
    });
  }

  async function pause({ actor, gymId, campaignId, body }) {
    const r = R.checkPauseReason(body); // D-R94: category + explanation 3–500, owners and managers alike
    if (r.fields) return fail('validation_failed', 422, { fields: r.fields });
    const at = now();
    return tx(async (trx) => {
      const found = await enter(trx, { actor, gymId, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      actor = found.actor;
      if (!R.can(actor.role, 'campaign.pause')) return fail('role_not_allowed', 403);
      const stale = versionOk(c, body); if (stale) return stale;
      const move = R.checkCampaignMove({ from: c.status, to: 'paused', role: actor.role });
      if (!move.ok) return fail(move.error, move.error === 'role_not_allowed' ? 403 : 409, { status: c.status });
      const { category, explanation } = r.value;
      const next = await bump(trx, c, { status: 'paused', holdBy: 'owner', holdKind: 'voluntary', holdReason: explanation, holdReasonCategory: category }, at);
      // D-R94: a manager's pause needs the owner's attention (the owner action item itself is M7-1D).
      const ownerReviewRequired = actor.role === 'manager';
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, fromState: c.status, toState: 'paused', reason: explanation,
        data: { holdBy: 'owner', holdKind: 'voluntary', reasonCategory: category, ownerReviewRequired }, action: 'loyalty.campaign_paused',
        before: { status: c.status }, after: { status: 'paused', holdKind: 'voluntary', reasonCategory: category, ownerReviewRequired } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  async function resume({ actor, gymId, campaignId, body }) {
    const at = now();
    return tx(async (trx) => {
      const found = await enter(trx, { actor, gymId, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      actor = found.actor;
      if (!R.can(actor.role, 'campaign.resume')) return fail('role_not_allowed', 403);
      const stale = versionOk(c, body); if (stale) return stale;
      if (c.status !== 'paused') return fail('invalid_transition', 409, { status: c.status });
      const move = R.checkCampaignMove({ from: 'paused', to: 'active', role: actor.role, holdBy: c.holdBy, holdKind: c.holdKind });
      if (!move.ok) return fail(move.error, move.error === 'role_not_allowed' || move.error.endsWith('_hold') ? 403 : 409);
      if (+new Date(c.endsAt) <= +at) return fail('campaign_ended', 409);
      const ready = await gymReady(trx, c.gymId);
      if (ready.error) return ready;
      const next = await bump(trx, c, { status: 'active', holdBy: null, holdKind: null, holdReason: null, holdReasonCategory: null }, at);
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, fromState: 'paused', toState: 'active',
        data: { liftedHold: c.holdKind, liftedReasonCategory: c.holdReasonCategory ?? null }, action: 'loyalty.campaign_resumed', before: { status: 'paused', holdKind: c.holdKind }, after: { status: 'active' } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  async function increaseInventory({ actor, gymId, campaignId, body }) {
    const at = now();
    return tx(async (trx) => {
      const found = await enter(trx, { actor, gymId, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      actor = found.actor;
      const denied = ownerOnly(actor, 'campaign.inventory'); if (denied) return denied; // D-R81
      const stale = versionOk(c, body); if (stale) return stale;
      if (!INVENTORY_STATUSES.includes(c.status)) return fail('invalid_transition', 409, { status: c.status });
      const next = body?.inventoryTotal;
      const ok = R.checkInventoryChange({ next, committed: c.committedCount });
      if (!ok.ok) return fail(ok.error === 'below_committed' ? 'below_committed' : 'validation_failed', ok.error === 'below_committed' ? 409 : 422,
        ok.error === 'below_committed' ? { committed: c.committedCount } : { fields: [{ path: 'inventoryTotal', code: ok.error }] });
      if (next <= c.inventoryTotal) return fail('not_an_increase', 409, { inventoryTotal: c.inventoryTotal });
      // D-R101: beyond what the latest FitFlex Pass exposure review covered needs a renewed review (cumulative ceiling).
      const approvedTerms = (await loadTerms(trx, c.id)).find(t => t.status === 'approved');
      const ceiling = R.checkExposureCeiling({ approvedTerms, reviewedInventory: c.passExposureReviewedInventory, next });
      if (!ceiling.ok) return fail(ceiling.error, 409, { reviewedInventory: ceiling.reviewedInventory, inventoryTotal: c.inventoryTotal });
      const saved = await bump(trx, c, { inventoryTotal: next }, at);
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: saved, fromState: c.status, toState: c.status,
        data: { inventoryFrom: c.inventoryTotal, inventoryTo: next }, action: 'loyalty.campaign_inventory_increased',
        before: { inventoryTotal: c.inventoryTotal }, after: { inventoryTotal: next } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)),
        costImpact: R.inventoryCostImpact({ inventoryTotal: c.inventoryTotal, next, estimatedCostTzs: approvedTerms?.estimatedCostTzs }) }; // D-R103
    });
  }

  /**
   * Cancel (owner or FitFlex admin). Nothing committed yet: cancelled at once. Otherwise the campaign closes (D-R19):
   * attendance ends now, reservations and issued rewards are kept, and it is finalised as cancelled only after the
   * reconciliation of its window.
   */
  async function cancel({ actor, gymId, campaignId, body }) {
    if (!R.can(actor.role, 'campaign.cancel') && actor.role !== 'admin') return fail('role_not_allowed', 403);
    const r = reasonOf(body, { required: true });
    if (r.error) return fail('validation_failed', 422, { fields: [{ path: 'reason', code: r.error }] });
    const at = now();
    return tx(async (trx) => {
      const found = await enter(trx, { actor, gymId, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      actor = found.actor;
      if (actor.role !== 'admin' && !R.can(actor.role, 'campaign.cancel')) return fail('role_not_allowed', 403);
      const stale = versionOk(c, body); if (stale) return stale;
      // G5: a client that showed the commitments preview may send the committed count it showed; if it moved, refuse.
      if (body?.previewCommitted !== undefined && Number(body.previewCommitted) !== Number(c.committedCount)) {
        return fail('preview_stale', 409, { committed: c.committedCount, previewCommitted: body.previewCommitted });
      }
      const direct = ['draft', 'pending_approval'].includes(c.status) || (c.status === 'scheduled' && c.committedCount === 0);
      const to = direct ? 'cancelled' : 'closing';
      const move = R.checkCampaignMove({ from: c.status, to, role: actor.role });
      if (!move.ok) return fail(move.error, move.error === 'role_not_allowed' ? 403 : 409, { status: c.status });
      for (const t of (await loadTerms(trx, c.id)).filter(x => OPEN_TERMS.includes(x.status))) {
        await trx('LoyaltyCampaignTerms').where({ id: t.id }).update({ status: 'withdrawn', updatedAt: at });
        await record(trx, { actor, at, entityType: 'terms', entityId: t.id, campaign: c, termsId: t.id, fromState: t.status, toState: 'withdrawn', reason: 'campaign cancelled' });
      }
      const patch = direct
        ? { status: 'cancelled', endReason: 'cancelled', holdBy: null, holdKind: null, holdReason: null }
        : { status: 'closing', endReason: 'cancelled', attendanceCutoffAt: at, holdBy: null, holdKind: null, holdReason: null };
      const next = await bump(trx, c, patch, at);
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, fromState: c.status, toState: to, reason: r.value,
        data: { attendanceCutoffAt: direct ? null : at.toISOString(), committed: c.committedCount }, action: 'loyalty.campaign_cancelled',
        before: { status: c.status }, after: { status: to } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  /**
   * D-R93: discard an open draft. A new campaign's draft cancels the campaign (endReason 'discarded'); a revision draft is
   * withdrawn and the running campaign is untouched (owner only). Managers may discard only an original draft they created
   * that never reached FitFlex, judged from history (terms rows and events), never from the current status alone. The
   * discarded terms are kept (withdrawn) and snapshotted in the audit row.
   */
  async function discard({ actor, gymId, campaignId, body }) {
    const at = now();
    return tx(async (trx) => {
      const found = await enter(trx, { actor, gymId, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      actor = found.actor;
      const terms = await loadTerms(trx, c.id);
      const draft = terms.find(t => t.status === 'draft');
      const isRevision = c.status !== 'draft';
      if (isRevision && !REVISABLE.includes(c.status)) return fail('invalid_transition', 409, { status: c.status });
      const evidence = await trx('LoyaltyEvent').where({ campaignId: c.id }).whereIn('toState', R.SUBMISSION_EVIDENCE_STATES).first('id');
      const everSubmitted = Boolean(evidence) || terms.some(t => t.submittedAt || t.submittedBy || t.status !== 'draft');
      const ok = R.checkDiscard({ role: actor.role, actorId: actor.id, campaign: c, isRevision, everSubmitted });
      if (!ok.ok) return fail(ok.error, 403, { rule: ok.rule });
      const stale = versionOk(c, body); if (stale) return stale;
      if (!draft) return fail('no_draft', 409, { status: c.status });
      if (!isRevision) {
        const move = R.checkCampaignMove({ from: 'draft', to: 'cancelled', role: actor.role });
        if (!move.ok) return fail(move.error, 403);
      }
      await trx('LoyaltyCampaignTerms').where({ id: draft.id, status: 'draft' }).update({ status: 'withdrawn', updatedAt: at });
      const next = await bump(trx, c, isRevision ? {} : { status: 'cancelled', endReason: 'discarded' }, at);
      await record(trx, { actor, at, entityType: 'terms', entityId: draft.id, campaign: next, termsId: draft.id, fromState: 'draft', toState: 'withdrawn',
        reason: 'draft discarded', data: { discarded: true } });
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, termsId: draft.id, fromState: c.status, toState: next.status,
        reason: 'draft discarded', data: { discarded: true, revision: isRevision }, action: 'loyalty.campaign_draft_discarded',
        before: { status: c.status, terms: termsView(draft), inventoryTotal: c.inventoryTotal, startsAt: iso(c.startsAt), endsAt: iso(c.endsAt) },
        after: { status: next.status, revision: isRevision } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  async function history({ actor, gymId, campaignId }) {
    const found = await enter(db, { actor, gymId, campaignId });
    if (found.error) return found;
    const rows = (await db('LoyaltyEvent').where({ campaignId: found.campaign.id })
      .orderBy([{ column: 'at', order: 'asc' }, { column: 'id', order: 'asc' }]).limit(500)).map(plain);
    return {
      history: rows.map(e => ({
        at: iso(e.at), entityType: e.entityType, entityId: e.entityId, termsId: e.termsId, from: e.fromState, to: e.toState,
        actorId: e.actorId, actorRole: e.data?.actorRole ?? e.actorRole, reason: e.reason, requestId: e.requestId, data: e.data,
      })),
    };
  }

  async function inventory({ actor, gymId, campaignId }) {
    const found = await enter(db, { actor, gymId, campaignId });
    if (found.error) return found;
    return { inventory: await inventoryOf(db, found.campaign) };
  }

  // ── FitFlex admin ────────────────────────────────────────────────────────

  async function adminList({ status, gymId, q, queue, page = 1, pageSize = 25 }) {
    const p = Math.max(1, Number.parseInt(page, 10) || 1);
    const size = Math.min(100, Math.max(1, Number.parseInt(pageSize, 10) || 25));
    const base = db('LoyaltyCampaign as c');
    if (typeof status === 'string' && status) base.where('c.status', status);
    if (typeof gymId === 'string' && gymId) base.where('c.gymId', gymId);
    if (queue === true || queue === 'true' || queue === '1') {
      base.whereExists(db('LoyaltyCampaignTerms as t').whereRaw('t."campaignId" = c.id').where('t.status', 'pending_approval'));
    }
    if (typeof q === 'string' && q.trim()) {
      const like = `%${q.trim().slice(0, 80).replace(/[%_\\]/g, m => `\\${m}`)}%`;
      base.where(b => b.where('c.id', q.trim()).orWhereExists(db('LoyaltyCampaignTerms as t2').whereRaw('t2."campaignId" = c.id')
        .where(w => w.whereRaw(`t2.name->>'en' ILIKE ?`, [like]).orWhereRaw(`t2.name->>'sw' ILIKE ?`, [like]))));
    }
    const [{ n }] = await base.clone().count({ n: '*' });
    const rows = (await base.clone().select('c.*').orderBy('c.updatedAt', 'desc').orderBy('c.id').limit(size).offset((p - 1) * size)).map(plain);
    const terms = rows.length ? (await db('LoyaltyCampaignTerms').whereIn('campaignId', rows.map(r => r.id)).orderBy('version')).map(plain) : [];
    const gyms = rows.length ? (await db('Gym').whereIn('id', [...new Set(rows.map(r => r.gymId))]).select('id', 'name')).map(plain) : [];
    return {
      campaigns: rows.map(c => view(c, terms.filter(t => t.campaignId === c.id), { gymName: gyms.find(g => g.id === c.gymId)?.name ?? null })),
      page: p, pageSize: size, total: Number(n),
    };
  }

  /** Does the approver have a stake in this campaign (same person as its author, or owner/staff of the gym)? */
  async function selfInterest(q, actorId, c, t) {
    const me = plain(await q('User').where({ id: actorId }).first('id', 'personId'));
    const ids = new Set([actorId]);
    if (me?.personId) for (const r of await q('User').where({ personId: me.personId }).select('id')) ids.add(r.id);
    if ([c.createdBy, t?.createdBy, t?.submittedBy].some(x => x && ids.has(x))) return true;
    const rows = (await q('User').whereIn('id', [...ids]).select('gymId', 'gymIds')).map(plain);
    if (rows.some(r => r.gymId === c.gymId || (Array.isArray(r.gymIds) && r.gymIds.includes(c.gymId)))) return true;
    const member = await q('OrgMembership').where({ gymId: c.gymId, status: 'active' })
      .where(b => { b.whereIn('personaId', [...ids]); if (me?.personId) b.orWhere('personId', me.personId); }).first('id');
    return Boolean(member);
  }

  async function approve({ actor, campaignId, body }) {
    const r = reasonOf(body);
    if (r.error) return fail('validation_failed', 422, { fields: [{ path: 'reason', code: r.error }] });
    const review = R.checkReviewInput({ internalNote: body?.internalNote });
    if (review.fields) return fail('validation_failed', 422, { fields: review.fields });
    const at = now();
    return tx(async (trx) => {
      const found = await load(trx, { actor, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      const stale = versionOk(c, body); if (stale) return stale;
      const terms = await loadTerms(trx, c.id);
      const pending = terms.find(t => t.status === 'pending_approval');
      if (!pending) return fail('nothing_pending', 409, { status: c.status });
      if (await selfInterest(trx, actor.id, c, pending)) return fail('self_approval', 403);
      const ready = await gymReady(trx, c.gymId);
      if (ready.error) return ready;
      const first = c.status === 'pending_approval';
      if (!first && !REVISABLE.includes(c.status)) return fail('invalid_transition', 409, { status: c.status });
      if (first && +new Date(c.endsAt) <= +at) return fail('window_passed', 409);
      // G11 / D-R101: terms reaching FitFlex Pass visitors need the reviewer's exposure acknowledgement, every time
      // (first approval and every revision: the revision approval re-reviews audience, window, target and end date).
      const passReach = R.reachesPassVisitors(pending);
      let exposure = null;
      if (passReach) {
        const ack = R.checkPassExposureAck(body);
        if (ack.fields) return fail('pass_exposure_ack_required', 422, { fields: ack.fields });
        exposure = { passExposureAckBy: actor.id, passExposureAckAt: at, passExposureNote: ack.value.note,
          passExposureScope: JSON.stringify(R.passExposureScope(pending, c)) };
      }
      const prior = terms.find(t => t.status === 'approved');
      if (prior) {
        await trx('LoyaltyCampaignTerms').where({ id: prior.id }).update({ status: 'superseded', updatedAt: at });
        await record(trx, { actor, at, entityType: 'terms', entityId: prior.id, campaign: c, termsId: prior.id, fromState: 'approved', toState: 'superseded', data: { supersededBy: pending.id } });
      }
      await trx('LoyaltyCampaignTerms').where({ id: pending.id }).update({ status: 'approved', decidedBy: actor.id, decidedAt: at, decisionReason: r.value,
        internalNote: review.value.internalNote, ...(exposure || {}), updatedAt: at });
      const patch = first ? { status: 'scheduled' } : {};
      // The reviewed inventory is what this approval covered; terms that no longer reach Pass visitors clear it.
      patch.passExposureReviewedInventory = passReach ? c.inventoryTotal : null;
      if (!first && pending.proposedEndsAt && +new Date(pending.proposedEndsAt) > +new Date(c.endsAt)) patch.endsAt = new Date(pending.proposedEndsAt);
      const next = await bump(trx, c, patch, at);
      const material = prior ? R.materialChanges(prior, { ...pending, endsAt: pending.proposedEndsAt }) : [];
      await record(trx, { actor, at, entityType: 'terms', entityId: pending.id, campaign: next, termsId: pending.id, fromState: 'pending_approval', toState: 'approved', reason: r.value, data: { material } });
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, termsId: pending.id, fromState: c.status, toState: next.status, reason: r.value,
        data: { revision: !first, material, endsAtFrom: patch.endsAt ? iso(c.endsAt) : undefined, endsAtTo: patch.endsAt ? iso(patch.endsAt) : undefined, passExposureReviewed: passReach },
        action: first ? 'loyalty.campaign_approved' : 'loyalty.campaign_revision_approved', before: { status: c.status, termsId: prior?.id ?? null },
        after: { status: next.status, internalNote: review.value.internalNote, passExposure: exposure ? { note: exposure.passExposureNote, scope: JSON.parse(exposure.passExposureScope) } : null } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  async function reject({ actor, campaignId, body }) {
    const r = reasonOf(body, { required: true });
    if (r.error) return fail('validation_failed', 422, { fields: [{ path: 'reason', code: r.error }] });
    const review = R.checkReviewInput(body); // G2: partner-visible required changes + FitFlex-only internal note
    if (review.fields) return fail('validation_failed', 422, { fields: review.fields });
    const at = now();
    return tx(async (trx) => {
      const found = await load(trx, { actor, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      const stale = versionOk(c, body); if (stale) return stale;
      const pending = (await loadTerms(trx, c.id)).find(t => t.status === 'pending_approval');
      if (!pending) return fail('nothing_pending', 409, { status: c.status });
      if (await selfInterest(trx, actor.id, c, pending)) return fail('self_approval', 403); // M7-1B: a connected admin decides nothing
      const first = c.status === 'pending_approval';
      await trx('LoyaltyCampaignTerms').where({ id: pending.id }).update({ status: 'rejected', decidedBy: actor.id, decidedAt: at, decisionReason: r.value,
        requiredChanges: review.value.requiredChanges ? JSON.stringify(review.value.requiredChanges) : null, internalNote: review.value.internalNote, updatedAt: at });
      const next = await bump(trx, c, first ? { status: 'draft' } : {}, at);
      await record(trx, { actor, at, entityType: 'terms', entityId: pending.id, campaign: next, termsId: pending.id, fromState: 'pending_approval', toState: 'rejected', reason: r.value });
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, termsId: pending.id, fromState: c.status, toState: next.status, reason: r.value,
        data: { revision: !first, requiredChangesCount: review.value.requiredChanges?.length ?? 0 }, action: first ? 'loyalty.campaign_rejected' : 'loyalty.campaign_revision_rejected',
        before: { status: c.status }, after: { status: next.status, requiredChanges: review.value.requiredChanges, internalNote: review.value.internalNote } });
      if (first) await redraft(trx, next, pending, actor, at);
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  /** FitFlex hold (D-R18). Blocking kinds stop redemption of issued rewards and open a redemption interruption (D-R17). */
  async function suspend({ actor, campaignId, body }) {
    const r = reasonOf(body, { required: true });
    const fields = [];
    if (r.error) fields.push({ path: 'reason', code: r.error });
    const kind = body?.holdKind ?? 'admin_suspension';
    if (!R.ADMIN_HOLD_KINDS.includes(kind)) fields.push({ path: 'holdKind', code: 'invalid' });
    if (fields.length) return fail('validation_failed', 422, { fields });
    const at = now();
    return tx(async (trx) => {
      const found = await load(trx, { actor, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      const stale = versionOk(c, body); if (stale) return stale;
      if (c.status !== 'paused') {
        const move = R.checkCampaignMove({ from: c.status, to: 'paused', role: 'admin' });
        if (!move.ok) return fail(move.error, 409, { status: c.status });
      }
      const next = await bump(trx, c, { status: 'paused', holdBy: 'admin', holdKind: kind, holdReason: r.value }, at);
      if (R.holdBlocksRedemption(kind)) {
        const open = await trx('LoyaltyRedemptionInterruption').where({ scope: 'campaign', campaignId: c.id, cause: 'campaign_hold' }).whereNull('endedAt').first('id');
        if (!open) {
          const iid = newId('lri');
          await trx('LoyaltyRedemptionInterruption').insert({ id: iid, scope: 'campaign', gymId: c.gymId, campaignId: c.id, cause: 'campaign_hold', holdKind: kind, startedAt: at, openedBy: actor.id, reason: r.value });
          await record(trx, { actor, at, entityType: 'interruption', entityId: iid, campaign: next, toState: 'open', reason: r.value, data: { scope: 'campaign', cause: 'campaign_hold', holdKind: kind } });
        }
      }
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, fromState: c.status, toState: 'paused', reason: r.value,
        data: { holdBy: 'admin', holdKind: kind, previousHold: c.holdKind ?? null, redemption: R.HOLD_REDEMPTION[kind] },
        action: 'loyalty.campaign_suspended', before: { status: c.status, holdKind: c.holdKind ?? null }, after: { status: 'paused', holdKind: kind } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  async function liftSuspension({ actor, campaignId, body }) {
    const r = reasonOf(body, { required: true });
    if (r.error) return fail('validation_failed', 422, { fields: [{ path: 'reason', code: r.error }] });
    const at = now();
    return tx(async (trx) => {
      const found = await load(trx, { actor, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      const stale = versionOk(c, body); if (stale) return stale;
      if (c.status !== 'paused' || c.holdBy === 'owner') return fail('not_suspended', 409, { status: c.status, holdBy: c.holdBy });
      if (await selfInterest(trx, actor.id, c, null)) return fail('self_approval', 403); // M7-1B: lifting benefits the gym
      const move = R.checkCampaignMove({ from: 'paused', to: 'active', role: 'admin', holdBy: c.holdBy, holdKind: c.holdKind });
      if (!move.ok) return fail(move.error, 409);
      if (+new Date(c.endsAt) <= +at) return fail('campaign_ended', 409);
      const ready = await gymReady(trx, c.gymId);
      if (ready.error) return ready;
      const next = await bump(trx, c, { status: 'active', holdBy: null, holdKind: null, holdReason: null }, at);
      for (const i of await trx('LoyaltyRedemptionInterruption').where({ scope: 'campaign', campaignId: c.id, cause: 'campaign_hold' }).whereNull('endedAt').select('id')) {
        await trx('LoyaltyRedemptionInterruption').where({ id: i.id }).whereNull('endedAt')
          .update({ endedAt: trx.raw('GREATEST(?::timestamptz, "startedAt")', [at]), closedBy: actor.id, updatedAt: at }); // never before it started (clock skew)
        await record(trx, { actor, at, entityType: 'interruption', entityId: i.id, campaign: next, fromState: 'open', toState: 'closed', reason: r.value });
      }
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, fromState: 'paused', toState: 'active', reason: r.value,
        data: { liftedHold: c.holdKind, liftedHoldBy: c.holdBy }, action: 'loyalty.campaign_suspension_lifted', before: { status: 'paused', holdKind: c.holdKind }, after: { status: 'active' } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  /**
   * D-R101: renewed FitFlex Pass exposure review. Raises the inventory the review covers so the owner may add rewards up
   * to it. Only for campaigns whose approved terms reach Pass visitors; never by an admin connected to the gym; the
   * acknowledgement and note are required; no payout figure is computed. Body { version, inventoryCeiling,
   * passExposureAcknowledged: true, passExposureNote }.
   */
  async function reviewPassExposure({ actor, campaignId, body }) {
    const ack = R.checkPassExposureAck(body);
    const fields = [...(ack.fields || [])];
    const ceilingIn = body?.inventoryCeiling;
    if (!Number.isInteger(ceilingIn) || ceilingIn < 1 || ceilingIn > R.TERMS_LIMITS.inventoryTotal[1]) fields.push({ path: 'inventoryCeiling', code: 'out_of_range' });
    if (fields.length) return fail('validation_failed', 422, { fields });
    const at = now();
    return tx(async (trx) => {
      const found = await load(trx, { actor, campaignId, lock: true });
      if (found.error) return found;
      const c = found.campaign;
      const stale = versionOk(c, body); if (stale) return stale;
      if (!INVENTORY_STATUSES.includes(c.status)) return fail('invalid_transition', 409, { status: c.status });
      const approvedTerms = (await loadTerms(trx, c.id)).find(t => t.status === 'approved');
      if (!R.reachesPassVisitors(approvedTerms)) return fail('not_pass_audience', 409);
      if (await selfInterest(trx, actor.id, c, approvedTerms)) return fail('self_approval', 403);
      if (ceilingIn <= (c.passExposureReviewedInventory ?? 0) || ceilingIn < c.inventoryTotal) return fail('not_an_increase', 409, { reviewedInventory: c.passExposureReviewedInventory, inventoryTotal: c.inventoryTotal });
      const next = await bump(trx, c, { passExposureReviewedInventory: ceilingIn }, at);
      const scope = { ...R.passExposureScope(approvedTerms, c), inventoryTotal: ceilingIn };
      await record(trx, { actor, at, entityType: 'campaign', entityId: c.id, campaign: next, termsId: approvedTerms.id, fromState: c.status, toState: c.status,
        data: { passExposureReviewed: true, reviewedInventoryFrom: c.passExposureReviewedInventory ?? null, reviewedInventoryTo: ceilingIn },
        action: 'loyalty.campaign_pass_exposure_reviewed', before: { reviewedInventory: c.passExposureReviewedInventory ?? null },
        after: { reviewedInventory: ceilingIn, note: ack.value.note, scope } });
      return { campaign: view(plain(await trx('LoyaltyCampaign').where({ id: c.id }).first()), await loadTerms(trx, c.id)) };
    });
  }

  /** Outstanding partner commitments across campaigns that still hold inventory (admin monitoring). */
  async function commitments({ gymId } = {}) {
    const q = db('LoyaltyCampaign').whereIn('status', ['scheduled', 'active', 'paused', 'closing']).orderBy('updatedAt', 'desc').limit(200);
    if (typeof gymId === 'string' && gymId) q.where({ gymId });
    const rows = (await q).map(plain);
    const out = [];
    for (const c of rows) {
      const inv = await inventoryOf(db, c);
      const approved = plain(await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first('estimatedCostTzs'));
      const outstanding = inv.reservedProgressing + inv.issuedOutstanding + inv.underReview;
      out.push({
        campaignId: c.id, gymId: c.gymId, status: c.status, holdKind: c.holdKind, inventoryTotal: c.inventoryTotal, committed: inv.committed,
        reserved: inv.reservedProgressing, issued: inv.issuedOutstanding, underReview: inv.underReview, redeemed: inv.redeemed,
        // Partner-funded, in kind (D-R15): an ESTIMATE of the partner's cost from the approved terms, never a FitFlex liability.
        estimatedPartnerCostOutstandingTzs: approved ? outstanding * approved.estimatedCostTzs : null,
      });
    }
    return { commitments: out };
  }

  return {
    list, detail, createDraft, editDraft, check, submit, withdraw, createRevision, pause, resume, increaseInventory, cancel, discard,
    history, inventory, overview, settings, cancelPreview, memberPreview, inventoryPreview, adminList, approve, reject, suspend, liftSuspension, commitments, reviewPassExposure, partnerize,
  };
}
