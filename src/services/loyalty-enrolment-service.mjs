// FitFlex Rewards (Loyalty) · M3 — member discovery, eligibility, joining, withdrawal and stamp cards (M3A, M3B; D-R21,
// D-R22), plus the FitFlex admin side of M3: business availability records (D-R23), enrolment removal and the
// reconciliation item queue. docs/loyalty-m3-enrolment-stamps.md §3–§4, §8.
//
// OFF BY DEFAULT: routes answer 404 feature_disabled unless LOYALTY and LOYALTY_ENROLMENT are on.
//
// Members see only their own participation, and only what they need: no other member, no partner cost, no inventory
// figure (only whether the campaign is full). Joining is one transaction: eligibility, the terms the member accepted
// (must be the campaign's current approved terms, else 409 terms_changed), capacity, one reservation (the database
// counter refuses an overcommit), the enrolment period, consent, history and audit. A refusal writes only an attempt
// record (D-R20) — never a partial enrolment or reservation. A repeated request with the same idempotency key returns
// the same enrolment.
// Writes only Loyalty* tables and AuditLog. Reads Subscription, User, Gym (and Loyalty tables).
import { randomUUID } from 'node:crypto';
import { GYM_PURPOSES } from '../shared/gym-eligibility.mjs';
import { effectiveSubscriptionStatus } from '../shared/subscription-status.mjs';
import * as R from '../shared/loyalty-rules.mjs';
import { newLoyaltyId as newId, openItem } from './loyalty-items.mjs';

const plain = row => (row ? JSON.parse(JSON.stringify(row)) : null);
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const KEY_RE = /^[\w.:-]{8,100}$/;
/** Check-in subscription types that are FitFlex Pass visits (categoryOfCheckin → platform_pass). */
const PASS_TYPES = Object.freeze(['platform_pass', 'roaming_topup']);
/** The gym's own first public photo (already shown to every member on the gym page), when small enough to send inline. */
const MAX_INLINE_PHOTO = 200_000;
const gymPhoto = g => { const t = Array.isArray(g?.thumbnails) ? g.thumbnails[0] : null; return typeof t === 'string' && t.length <= MAX_INLINE_PHOTO ? t : null; };
/** Keyset cursor "<ISO time>|<id>" for newest-first lists. */
const encodeCursor = (at, id) => Buffer.from(`${new Date(at).toISOString()}|${id}`).toString('base64url');
export function decodeCursor(c) {
  if (typeof c !== 'string' || c.length > 200) return null;
  const [t, id] = Buffer.from(c, 'base64url').toString('utf8').split('|');
  const at = new Date(t);
  return Number.isNaN(+at) || !id ? null : { at, id };
}
export { encodeCursor };

/** What a member is told about a correction; the processor's own reason (disputed, flagged, …) stays internal. */
const MEMBER_STAMP_REASON = Object.freeze({ reverse: 'visit_not_valid', restore: 'visit_confirmed', adjust: 'corrected' });

export function createLoyaltyEnrolmentService({ db, gymGate, flags, now = () => new Date(), targets = R.INVESTIGATION_TARGETS }) {
  async function audit(q, { at, actor, action, target, before = null, after = null, reason = null }) {
    await q('AuditLog').insert({
      id: `aud_${randomUUID().slice(0, 12)}`, at, actor: actor.id, action, target,
      before: before ? JSON.stringify(before) : null, after: JSON.stringify({ ...(after || {}), role: actor.role, requestId: actor.requestId ?? null }), reason,
    });
  }
  async function event(q, { at, actor, entityType, entityId, c, termsId = null, from = null, to, reason = null, data = null }) {
    await q('LoyaltyEvent').insert({
      id: newId('lev'), entityType, entityId, gymId: c?.gymId ?? null, campaignId: c?.id ?? null, termsId, fromState: from, toState: to,
      actorId: actor.id, actorRole: actor.role === 'admin' ? 'admin' : actor.role === 'system' ? 'system' : 'member', reason, requestId: actor.requestId ?? null,
      data: JSON.stringify(data || {}), at,
    });
  }

  // ── facts ─────────────────────────────────────────────────────────────────
  async function facts(q, { userId, c, at }) {
    const [terms, enablement, periods, subs, user, open, rewards, completions, removed, investigation] = await Promise.all([
      q('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first(),
      q('LoyaltyGymEnablement').where({ gymId: c.gymId }).first(),
      q('LoyaltyAvailabilityPeriod').where(b => b.where({ scope: 'programme' }).orWhere({ gymId: c.gymId })),
      q('Subscription').where({ memberId: userId }).select('id', 'type', 'homeGymId', 'status', 'startedAt', 'expiresAt'),
      q('User').where({ id: userId }).first('accountStatus'),
      q('LoyaltyEnrolment').where({ campaignId: c.id, userId, status: 'active' }).first(),
      q('LoyaltyReward').where({ campaignId: c.id, userId }),
      q('LoyaltyCompletion').where({ campaignId: c.id, userId }),
      q('LoyaltyEnrolment').where({ campaignId: c.id, userId, status: 'removed' }).first('id'),
      q('LoyaltyReconcileItem').where({ userId, kind: 'fraud_investigation', status: 'open' }).first('id'),
    ]);
    const gate = await gymGate.check(c.gymId, GYM_PURPOSES.CHECKIN);
    const pass = await passVisitsOf(q, { userId, gymId: c.gymId, terms: plain(terms), at });
    const memberships = subs.map(s => ({ ...plain(s), status: effectiveSubscriptionStatus(s, at) }));
    const availability = R.availabilityAt(periods.map(plain), { at, gymId: c.gymId }).verdict;
    const env = flags();
    const verdict = R.memberEligibility({
      campaign: c, terms: plain(terms), enablement: plain(enablement), gymAllowed: Boolean(gate?.allowed), availability, now: at, memberships,
      accountRestricted: user?.accountStatus === 'suspended', participationRestricted: Boolean(removed || investigation), passVisits: pass.count, openEnrolment: plain(open), rewards: rewards.map(plain), completions: completions.map(plain), env,
    });
    return { terms: plain(terms), enablement: plain(enablement), verdict, open: plain(open), pass, memberships };
  }

  /**
   * D-R37/D-R38: the member's recent verified FitFlex Pass visits at this gym: valid check-ins, made with a pass
   * (platform_pass or roaming top-up), from a source the terms accept, within the terms' window. Counted per EAT day.
   */
  async function passVisitsOf(q, { userId, gymId, terms, at }) {
    if (!terms) return { count: 0, checkinIds: [], lastVisitAt: null, windowDays: null };
    const windowDays = Number(terms.passWindowDays ?? R.PASS_DEFAULTS.windowDays);
    const since = new Date(+at - windowDays * 86_400_000);
    const rows = await q('Checkin').where({ memberId: userId, gymId, status: 'valid' }).whereIn('subscriptionType', PASS_TYPES)
      .whereIn('source', terms.qualifyingSources || R.VERIFIED_SOURCES).where('timestamp', '>=', since).where('timestamp', '<=', at)
      .orderBy('timestamp', 'desc').limit(200).select('id', 'timestamp', 'businessDate', 'status', 'subscriptionType', 'source');
    // M7-1C: counted by the same pure rule the partner's member preview uses (D-R102); the query narrows, the rule decides.
    const { picked } = R.passVisitDays(rows.map(plain), { at, windowDays, sources: terms.qualifyingSources || R.VERIFIED_SOURCES, passTypes: PASS_TYPES });
    return { count: picked.length, checkinIds: picked.slice(0, 10).map(r => r.id), lastVisitAt: picked[0]?.timestamp ?? null, windowDays };
  }

  /** What a member may see of a campaign (no partner cost, no inventory figures). */
  function memberView(c, terms, gymName, gymImage = null) {
    return {
      id: c.id, gymId: c.gymId, gymName: gymName ?? null, gymImage, status: c.status, startsAt: c.startsAt, endsAt: c.endsAt,
      full: Number(c.committedCount) >= Number(c.inventoryTotal),
      terms: R.memberTermsView(terms), // M7-1C: shared with the partner's member preview (G12)
      enrolmentClosed: Boolean(c.enrolmentClosedAt), // M7-1E: nobody new can join
      situation: R.memberCampaignStatus({ campaign: c }),
      consentVersion: R.LOYALTY_CONSENT_VERSION,
    };
  }
  const gymNames = async (q, ids) => new Map((ids.length ? await q('Gym').whereIn('id', [...new Set(ids)]).select('id', 'name') : []).map(g => [g.id, g.name]));
  const gymPhotos = async (q, ids) => new Map((ids.length ? await q('Gym').whereIn('id', [...new Set(ids)]).select('id', 'thumbnails') : []).map(g => [g.id, gymPhoto(g)]));
  async function liveOf(q, enrolmentId) {
    const r = await q('LoyaltyStampEntry').where({ enrolmentId }).sum({ n: 'delta' }).first();
    return Number(r?.n || 0);
  }

  // ── member: discovery ─────────────────────────────────────────────────────
  /** Campaigns at the member's direct-membership gyms (or ?gymId=), each with the member's eligibility. */
  async function discover({ userId, gymId = null }) {
    const at = now();
    let gymIds;
    if (gymId) gymIds = [String(gymId)];
    else {
      // My gym memberships, and the gyms I visited with a FitFlex Pass in the longest window a campaign can use (D-R37).
      const since = new Date(+at - Math.max(...R.PASS_WINDOWS) * 86_400_000);
      const [direct, visited] = await Promise.all([
        db('Subscription').where({ memberId: userId, type: 'direct_sub' }).whereNotNull('homeGymId').distinct('homeGymId').pluck('homeGymId'),
        db('Checkin').where({ memberId: userId, status: 'valid' }).whereIn('subscriptionType', PASS_TYPES).where('timestamp', '>=', since).distinct('gymId').pluck('gymId'),
      ]);
      gymIds = [...new Set([...direct, ...visited])];
    }
    if (!gymIds.length) return { campaigns: [] };
    const rows = (await db('LoyaltyCampaign').whereIn('gymId', gymIds).whereIn('status', ['active', 'paused']).where('endsAt', '>', at)
      .orderBy('startsAt', 'desc').limit(50)).map(plain);
    const names = await gymNames(db, rows.map(r => r.gymId));
    const photos = await gymPhotos(db, rows.map(r => r.gymId));
    const out = [];
    for (const c of rows) {
      const f = await facts(db, { userId, c, at });
      if (!f.terms || hiddenFrom(f)) continue;
      out.push({ ...memberView(c, f.terms, names.get(c.gymId), photos.get(c.gymId)), eligibility: f.verdict.reason });
    }
    return { campaigns: out };
  }

  /** A members-only campaign is not shown to someone who was never a gym member here. */
  const hiddenFrom = f => f.terms?.visibility === 'members_only' && !['membership_expired', 'eligible', 'already_enrolled', 'already_rewarded', 'campaign_full'].includes(f.verdict.reason);

  async function loadVisible(q, campaignId) {
    if (typeof campaignId !== 'string' || campaignId.length > 100) return fail('campaign_not_found', 404);
    const c = plain(await q('LoyaltyCampaign').where({ id: campaignId }).first());
    if (!c || ['draft', 'pending_approval', 'scheduled'].includes(c.status)) return fail('campaign_not_found', 404);
    return { campaign: c };
  }

  async function detail({ userId, campaignId }) {
    const got = await loadVisible(db, campaignId);
    if (got.error) return got;
    const c = got.campaign;
    const f = await facts(db, { userId, c, at: now() });
    const names = await gymNames(db, [c.gymId]);
    const photos = await gymPhotos(db, [c.gymId]);
    const mine = await myCards({ userId, campaignId: c.id });
    if (!mine.cards.length && (!f.terms || hiddenFrom(f))) return fail('campaign_not_found', 404);
    return { campaign: { ...memberView(c, f.terms, names.get(c.gymId), photos.get(c.gymId)), eligibility: f.verdict.reason }, cards: mine.cards };
  }

  async function eligibility({ userId, campaignId }) {
    const got = await loadVisible(db, campaignId);
    if (got.error) return got;
    const f = await facts(db, { userId, c: got.campaign, at: now() });
    return { campaignId, eligibility: f.verdict.reason, eligible: f.verdict.eligible, termsId: f.terms?.id ?? null, consentVersion: R.LOYALTY_CONSENT_VERSION };
  }

  // ── member: joining (M3B) ─────────────────────────────────────────────────
  async function recordAttempt({ c, userId, outcome, reason, key }) {
    try {
      await db('LoyaltyEnrolmentAttempt').insert({ id: newId('lea'), campaignId: c.id, userId, outcome, reason: reason ?? null, idempotencyKey: key ? `${key}:${outcome}:${randomUUID().slice(0, 8)}` : null, at: now() });
    } catch { /* an attempt record is reporting only; never fail the answer for it */ }
  }

  async function enrol({ actor, campaignId, body = {} }) {
    const userId = actor.id;
    const key = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    const fields = [];
    if (!KEY_RE.test(key)) fields.push({ path: 'idempotencyKey', code: 'required' });
    if (body.acceptTerms !== true) fields.push({ path: 'acceptTerms', code: 'must_accept' });
    if (body.consentVersion !== R.LOYALTY_CONSENT_VERSION) fields.push({ path: 'consentVersion', code: 'unknown_version', expected: R.LOYALTY_CONSENT_VERSION });
    if (typeof body.termsId !== 'string' || !body.termsId) fields.push({ path: 'termsId', code: 'required' });
    if (fields.length) return fail('validation_failed', 422, { fields });

    // Idempotency: the same key from the same member is the same enrolment.
    const again = plain(await db('LoyaltyEnrolment').where({ idempotencyKey: key }).first());
    if (again) {
      if (again.userId !== userId || again.campaignId !== campaignId) return fail('idempotency_key_reused', 409);
      return { enrolment: await cardOf(db, again), idempotent: true };
    }
    const got = await loadVisible(db, campaignId);
    if (got.error) return got;
    let refused = null;
    try {
      const out = await db.transaction(async (trx) => {
        const at = now();
        // The campaign row lock serialises joins on one campaign (capacity), and finalisation, with this join.
        const c = plain(await trx('LoyaltyCampaign').where({ id: campaignId }).forUpdate().first());
        const f = await facts(trx, { userId, c, at });
        if (!f.verdict.eligible) { refused = { c, outcome: R.ATTEMPT_OUTCOME_OF[f.verdict.reason], reason: f.verdict.reason }; return fail(f.verdict.reason, 409, { eligibility: f.verdict.reason }); }
        if (f.terms.id !== body.termsId) {
          refused = { c, outcome: 'terms_changed', reason: 'terms_changed' };
          return fail('terms_changed', 409, { termsId: f.terms.id, termsVersion: f.terms.version });
        }
        const previous = await trx('LoyaltyEnrolment').where({ campaignId: c.id, userId }).orderBy('periodNo', 'desc').first('id');
        // Why this member could join (D-R42, D-R43): a direct membership here, else their recent pass visits.
        const aud = R.audienceOf({ env: flags(), enablement: await trx('LoyaltyGymEnablement').where({ gymId: c.gymId }).first(), terms: f.terms });
        const directSub = aud.direct ? f.memberships.find(m => m.type === 'direct_sub' && m.homeGymId === c.gymId && m.status === 'active') : null;
        const joinedVia = directSub ? 'direct_membership' : 'pass_visits';
        const joinEvidence = directSub ? { subscriptionId: directSub.id }
          : { passVisits: f.pass.count, windowDays: f.pass.windowDays, required: f.terms.passVisitsRequired, checkinIds: f.pass.checkinIds, lastVisitAt: f.pass.lastVisitAt };
        const e = {
          id: newId('len'), campaignId: c.id, userId, termsId: f.terms.id, joinedAt: at, consentVersion: R.LOYALTY_CONSENT_VERSION,
          termsAcceptedAt: at, consentAcceptedAt: at, idempotencyKey: key, previousEnrolmentId: previous?.id ?? null, createdAt: at, updatedAt: at,
          joinedVia, joinEvidence: JSON.stringify(joinEvidence),
        };
        await trx('LoyaltyEnrolment').insert(e);
        const rewardId = newId('lrw');
        await trx('LoyaltyReward').insert({ id: rewardId, campaignId: c.id, enrolmentId: e.id, userId, gymId: c.gymId, reservedAt: at, createdAt: at, updatedAt: at });
        // D-R41: optional welcome credits for recent qualifying visits, never more than the approved number.
        // D-R44: only on the member's first enrolment in this campaign; rejoining always starts at zero.
        const credited = previous ? [] : await welcomeCredits(trx, { c, e: { ...e, status: 'active' }, terms: f.terms, at });
        await trx('LoyaltyEnrolmentAttempt').insert({ id: newId('lea'), campaignId: c.id, userId, outcome: 'enrolled', enrolmentId: e.id, idempotencyKey: `${key}:enrolled`, at });
        await event(trx, { at, actor, entityType: 'enrolment', entityId: e.id, c, termsId: f.terms.id, to: 'active', reason: 'member joined',
          data: { periodNo: null, consentVersion: e.consentVersion, rewardId, previousEnrolmentId: e.previousEnrolmentId, joinedVia, welcomeCredits: credited.length } });
        await event(trx, { at, actor, entityType: 'reward', entityId: rewardId, c, to: 'reserved', reason: 'reservation on joining' });
        await audit(trx, { at, actor, action: 'loyalty.enrolment_joined', target: e.id, after: { campaignId: c.id, gymId: c.gymId, termsId: f.terms.id, rewardId } });
        const row = plain(await trx('LoyaltyEnrolment').where({ id: e.id }).first());
        return { enrolment: await cardOf(trx, row) };
      });
      if (refused) await recordAttempt({ c: refused.c, userId, outcome: refused.outcome, reason: refused.reason, key });
      return out;
    } catch (err) {
      const text = `${err?.constraint ?? ''} ${err?.message ?? ''}`;
      const c = got.campaign;
      if (err?.code === '23505' && /idempotencykey/i.test(text)) return enrol({ actor, campaignId, body }); // a concurrent twin won: answer as it
      if (err?.code === '23505' && /one_open/.test(text)) { await recordAttempt({ c, userId, outcome: 'already_enrolled', reason: 'concurrent', key }); return fail('already_enrolled', 409, { eligibility: 'already_enrolled' }); }
      if (err?.code === '23505' && /one_committed_per_member/.test(text)) { await recordAttempt({ c, userId, outcome: 'already_rewarded', key }); return fail('already_rewarded', 409, { eligibility: 'already_rewarded' }); }
      if (err?.code === '23514' && /committed_check/.test(text)) { await recordAttempt({ c, userId, outcome: 'capacity_full', reason: 'inventory', key }); return fail('campaign_full', 409, { eligibility: 'campaign_full' }); }
      throw err;
    }
  }

  /**
   * D-R41/D-R44/D-R45 (flag LOYALTY_WELCOME_CREDITS, off). Runs once, at the member's FIRST enrolment in the campaign
   * (the caller skips it on any rejoin), so leaving and rejoining can never turn old visits into credits. It stamps up to
   * `terms.welcomeCredits` of the member's own visits, newest first, that fall inside ALL of:
   *   - the approved look-back window (`passWindowDays` before joining) and the campaign's own dates;
   *   - the campaign being live (not paused or restricted) and the gym enabled, per their event history (stampDecision);
   *   - the programme's recorded availability (no shutdown or gym restriction period) and its first official activation;
   *   - the campaign's categories and accepted verification sources (stampDecision), valid status only.
   * Nothing is forced on: the visit is judged on the history that applied at the time. When that history cannot settle
   * it (uncertain availability, no activation on record) the visit is not credited and an investigation item is opened,
   * as for any stamp (M4 policy). Ledger keys are the normal ones, so a visit is never credited twice. Credits are capped
   * one below the target, so they can never complete a card on their own.
   */
  async function welcomeCredits(trx, { c, e, terms, at }) {
    const cap = Math.min(Number(terms.welcomeCredits || 0), R.WELCOME_MAX, Number(terms.stampsRequired) - 1);
    if (cap <= 0 || !flags().welcomeCredits) return [];
    const windowDays = Number(terms.passWindowDays || R.PASS_DEFAULTS.windowDays);
    const from = new Date(Math.max(new Date(c.startsAt).getTime(), new Date(e.joinedAt).getTime() - windowDays * 86400000));
    const visits = (await trx('Checkin').where({ memberId: e.userId, gymId: c.gymId, status: 'valid' })
      .where('timestamp', '>=', from).where('timestamp', '<', e.joinedAt).where('timestamp', '<', c.endsAt)
      .orderBy('timestamp', 'desc').limit(60)).map(plain);
    if (!visits.length) return [];
    const [campaignEvents, enablementEvents, periods, official, platformOn] = await Promise.all([
      trx('LoyaltyEvent').where({ entityType: 'campaign', entityId: c.id }),
      trx('LoyaltyEvent').where({ entityType: 'enablement', entityId: c.gymId }),
      trx('LoyaltyAvailabilityPeriod').where(b => b.where({ scope: 'programme' }).orWhere({ gymId: c.gymId })),
      trx('LoyaltyEvent').where({ entityType: 'availability', entityId: R.PROGRAMME_ACTIVATION_ID }),
      trx('LoyaltyEvent').where({ entityType: 'platform', toState: 'on' }).orderBy('at').limit(1)]);
    const activation = R.programmeActivation({ official: official.map(plain), platformOn: platformOn.map(plain) });
    const asIfEnrolled = { ...e, joinedAt: c.startsAt };
    const days = new Set();
    const out = [];
    for (const v of visits) {
      if (out.length >= cap) break;
      const visitAt = new Date(v.timestamp);
      const availability = R.availabilityAt(periods.map(plain), { at: visitAt, gymId: c.gymId });
      if (availability.verdict === 'disqualify') continue;            // shutdown or gym restriction at the time
      const act = R.activationVerdict(activation, visitAt);
      if (act === 'before_activation') continue;
      // The same rules as a live stamp, judged on the history of the time; platform switches are not forced on here,
      // they are answered by the availability periods above (as the stamp service does).
      const d = R.stampDecision({ checkin: { ...v, timestamp: visitAt }, campaign: c, campaignEvents: campaignEvents.map(plain), terms,
        enrolment: asIfEnrolled, enablementEvents: enablementEvents.map(plain), env: { ...flags(), loyalty: true, stamps: true }, liveEarnDays: days });
      if (!d.ok) continue;
      if (availability.verdict === 'uncertain' || act === 'uncertain') {
        await openItem(trx, { kind: 'uncertain_availability', dedupeKey: `welcome:${e.id}:${v.id}`, campaignId: c.id, gymId: c.gymId, checkinId: v.id,
          enrolmentId: e.id, userId: e.userId, detail: { purpose: 'welcome_credit', periodIds: availability.periodIds,
            ...(act === 'uncertain' ? { cause: 'programme_activation_not_recorded' } : {}) }, openedBy: 'system:loyalty-welcome' }, at);
        continue;                                                     // not credited unless a person decides otherwise
      }
      try {
        await trx.transaction(q => q('LoyaltyStampEntry').insert({ id: newId('lse'), enrolmentId: e.id, campaignId: c.id, userId: e.userId, gymId: c.gymId,
          termsId: e.termsId, entryType: 'earn', delta: 1, checkinId: v.id, businessDate: d.businessDate, category: d.category, checkinStatusSeen: 'valid',
          actorId: 'system:loyalty-welcome', idempotencyKey: `earn:${c.id}:${v.id}`, occurredAt: visitAt, via: 'welcome_credit', createdAt: at }));
      } catch (err) {
        if (err?.code === '23505') continue; // already stamped on this campaign, or the day is taken: never twice
        throw err;
      }
      days.add(d.businessDate);
      out.push(v.id);
    }
    return out;
  }

  // ── member: withdrawal (D-R22) ────────────────────────────────────────────
  async function ownOpen(q, { userId, campaignId, lock = false }) {
    let query = q('LoyaltyEnrolment').where({ campaignId, userId, status: 'active' });
    if (lock) query = query.forUpdate();
    return plain(await query.first());
  }

  async function withdrawalPreview({ userId, campaignId }) {
    const e = await ownOpen(db, { userId, campaignId });
    if (!e) return fail('not_enrolled', 404);
    const [terms, reward, completion] = await Promise.all([
      db('LoyaltyCampaignTerms').where({ id: e.termsId }).first('stampsRequired'),
      db('LoyaltyReward').where({ enrolmentId: e.id }).first(), db('LoyaltyCompletion').where({ enrolmentId: e.id }).first()]);
    const effect = R.withdrawalEffect({ enrolment: e, liveStamps: await liveOf(db, e.id), stampsRequired: terms.stampsRequired, reward: plain(reward), completion: plain(completion) });
    return { enrolmentId: e.id, effect };
  }

  async function withdraw({ actor, campaignId, body = {} }) {
    if (body.acknowledged !== true) return fail('validation_failed', 422, { fields: [{ path: 'acknowledged', code: 'must_acknowledge' }] });
    try {
      return await db.transaction(async (trx) => {
        const at = now();
        const c = plain(await trx('LoyaltyCampaign').where({ id: campaignId }).forUpdate().first());
        if (!c) return fail('not_enrolled', 404);
        const e = await ownOpen(trx, { userId: actor.id, campaignId, lock: true });
        if (!e) return fail('not_enrolled', 404);
        if (body.enrolmentId && body.enrolmentId !== e.id) return fail('version_conflict', 409, { enrolmentId: e.id });
        const terms = await trx('LoyaltyCampaignTerms').where({ id: e.termsId }).first('stampsRequired');
        const reward = plain(await trx('LoyaltyReward').where({ enrolmentId: e.id }).forUpdate().first());
        const completion = plain(await trx('LoyaltyCompletion').where({ enrolmentId: e.id }).first());
        const live = await liveOf(trx, e.id);
        const effect = R.withdrawalEffect({ enrolment: e, liveStamps: live, stampsRequired: terms.stampsRequired, reward, completion });
        if (!effect.allowed) return fail(effect.code, 409);
        await trx('LoyaltyEnrolment').where({ id: e.id, status: 'active' })
          .update({ status: 'left', endedAt: at, endReason: 'member_left', withdrawalAcknowledgedAt: at, updatedAt: at });
        if (reward?.status === 'reserved') {
          await trx('LoyaltyReward').where({ id: reward.id, status: 'reserved' }).update({ status: 'released', releasedAt: at, releaseReason: 'member_left', version: reward.version + 1, updatedAt: at });
          await event(trx, { at, actor, entityType: 'reward', entityId: reward.id, c, from: 'reserved', to: 'released', reason: 'member_left' });
        }
        await event(trx, { at, actor, entityType: 'enrolment', entityId: e.id, c, termsId: e.termsId, from: 'active', to: 'left', reason: 'member withdrew',
          data: { stampsKept: live, acknowledgedAt: at } });
        await audit(trx, { at, actor, action: 'loyalty.enrolment_withdrawn', target: e.id, before: { status: 'active', stamps: live }, after: { status: 'left', campaignId: c.id, gymId: c.gymId, released: reward?.status === 'reserved' } });
        return { enrolment: await cardOf(trx, plain(await trx('LoyaltyEnrolment').where({ id: e.id }).first())), effect };
      });
    } catch (err) {
      if (err?.code === 'P0001') return fail('invalid_transition', 409);
      throw err;
    }
  }

  // ── member: cards, stamps, history ────────────────────────────────────────
  /** A member's view of one participation period. */
  async function cardOf(q, e) {
    const [terms, reward, completion, c] = await Promise.all([
      q('LoyaltyCampaignTerms').where({ id: e.termsId }).first(), q('LoyaltyReward').where({ enrolmentId: e.id }).first(),
      q('LoyaltyCompletion').where({ enrolmentId: e.id }).first(), q('LoyaltyCampaign').where({ id: e.campaignId }).first()]);
    const gym = c ? await q('Gym').where({ id: c.gymId }).first('name', 'thumbnails') : null;
    // What the member could do now, for a card still in progress (e.g. membership_expired): saves the app a second call.
    const f = e.status === 'active' && c ? await facts(q, { userId: e.userId, c: plain(c), at: now() }) : null;
    const eligibility = f ? f.verdict.reason : null;
    // O-1: a card still in progress whose FitFlex Pass has ended says so (stamps and rewards kept; redemption unaffected).
    const done = completion?.status === 'pending_issuance' || completion?.status === 'issued';
    const passNotice = f && f.terms ? R.membershipNoticeOf({ env: flags(), enablement: f.enablement, terms: f.terms, campaign: plain(c), memberships: f.memberships, now: now() }) : null;
    // A3: a completed card only speaks up to reassure: its issued reward stays valid after the Pass ended.
    const membershipNotice = !done ? passNotice : (passNotice && reward?.status === 'issued' ? 'pass_ended_reward_kept' : null);
    // A3: rewards already earned at this gym and still to use. Said alongside the notice: an ended Pass never cancels them.
    const heldRewards = membershipNotice
      ? Number((await q('LoyaltyReward').where({ userId: e.userId, gymId: c.gymId, status: 'issued' }).where(b => b.whereNull('expiresAt').orWhere('expiresAt', '>', now())).count({ n: '*' }).first()).n) : 0;
    // The latest visit whose stamp still stands (a reversed visit is not a qualifying one).
    const last = R.standingEntries((await q('LoyaltyStampEntry').where({ enrolmentId: e.id })).map(plain)).map(x => x.checkinId).filter(Boolean);
    const lastEarn = last.length ? await q('LoyaltyStampEntry').where({ enrolmentId: e.id, entryType: 'earn' }).whereIn('checkinId', last).orderBy('occurredAt', 'desc').first('occurredAt') : null;
    const live = await liveOf(q, e.id);
    const required = Number(terms?.stampsRequired || 0);
    // M7-1E-2 (D-R109): an open termination proposal is said as "under review" (never who proposed it or why).
    const termination = c && !c.terminatedAt && ['scheduled', 'active', 'paused'].includes(c.status)
      ? await q('LoyaltyCampaignTermination').where({ campaignId: c.id, status: 'proposed' }).first('status', 'initiatedAt') : null;
    return {
      enrolmentId: e.id, campaignId: e.campaignId, gymId: c?.gymId ?? null, gymName: gym?.name ?? null, gymImage: gymPhoto(gym), eligibility, membershipNotice, heldRewards, campaignStatus: c?.status ?? null,
      campaignStartsAt: c?.startsAt ?? null, campaignEndsAt: c?.endsAt ?? null,
      name: terms?.name ?? null, rewardName: terms?.rewardName ?? null, rewardDescription: terms?.rewardDescription ?? null, rewardImageUrl: terms?.rewardImageUrl ?? null,
      terms: terms?.terms ?? null, termsVersion: terms?.version ?? null, maxStampsPerDay: terms?.maxStampsPerDay ?? null, rewardValidityDays: terms?.rewardValidityDays ?? null,
      status: e.status, periodNo: e.periodNo, joinedAt: e.joinedAt, endedAt: e.endedAt ?? null, // Why FitFlex removed someone is never shown here (D-R28: investigations are confidential).
      endReason: e.status === 'removed' ? 'removed_by_fitflex' : e.endReason ?? null,
      stamps: live, stampsRequired: required, remaining: Math.max(0, required - live), lastQualifyingVisitAt: lastEarn?.occurredAt ?? null,
      completed: completion?.status === 'pending_issuance' || completion?.status === 'issued', completedAt: completion?.completedAt ?? null,
      reward: reward ? { status: reward.status, issuedAt: reward.issuedAt ?? null, expiresAt: reward.expiresAt ?? null } : null,
      // M7-1E (D-R109): the campaign's situation (enrolment closed, suspension, termination), from stored state only.
      situation: R.memberCampaignStatus({ campaign: plain(c), termination: termination ? plain(termination) : null, live, required,
        reward: reward ? { status: reward.status, completion: completion?.status ?? null } : null }),
    };
  }

  async function myCards({ userId, campaignId = null, all = false, cursor = null, limit = 50 }) {
    let q = db('LoyaltyEnrolment').where({ userId });
    if (campaignId) q = q.where({ campaignId });
    if (!all && !campaignId) {
      q = q.where(b => b.where({ status: 'active' }).orWhereExists(db('LoyaltyCompletion as x').whereRaw('x."enrolmentId" = "LoyaltyEnrolment".id').where('x.status', 'pending_issuance')));
    }
    const after = decodeCursor(cursor);
    if (after) q = q.where(b => b.where('joinedAt', '<', after.at).orWhere(w => w.where('joinedAt', after.at).where('id', '<', after.id)));
    const size = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const rows = (await q.orderBy([{ column: 'joinedAt', order: 'desc' }, { column: 'id', order: 'desc' }]).limit(size + 1)).map(plain);
    const page = rows.slice(0, size);
    const cards = [];
    for (const e of page) cards.push(await cardOf(db, e));
    const last = page[page.length - 1];
    return { cards, next: rows.length > size ? encodeCursor(last.joinedAt, last.id) : null };
  }

  async function cardById({ userId, enrolmentId }) {
    const e = plain(await db('LoyaltyEnrolment').where({ id: enrolmentId, userId }).first());
    return e ? cardOf(db, e) : null;
  }

  async function stampHistory({ userId, enrolmentId }) {
    const e = plain(await db('LoyaltyEnrolment').where({ id: enrolmentId, userId }).first());
    if (!e) return fail('card_not_found', 404);
    const rows = await db('LoyaltyStampEntry').where({ enrolmentId }).orderBy([{ column: 'createdAt', order: 'asc' }, { column: 'id', order: 'asc' }])
      .select('entryType', 'delta', 'businessDate', 'occurredAt', 'reason', 'createdAt');
    return { enrolmentId, stamps: rows.map(r => ({ type: r.entryType, delta: r.delta, businessDate: r.businessDate, visitAt: r.entryType === 'earn' ? r.occurredAt : null, reason: MEMBER_STAMP_REASON[r.entryType] ?? null, recordedAt: r.createdAt })) };
  }

  // ── admin: business availability (D-R23) ─────────────────────────────────
  async function listAvailability({ scope, gymId, limit = 100 }) {
    let q = db('LoyaltyAvailabilityPeriod').orderBy('startedAt', 'desc').limit(Math.min(Number(limit) || 100, 500));
    if (scope) q = q.where({ scope });
    if (gymId) q = q.where({ gymId });
    return { periods: (await q).map(plain), activation: await activation() };
  }

  async function activation() {
    const [official, platformOn] = await Promise.all([
      db('LoyaltyEvent').where({ entityType: 'availability', entityId: R.PROGRAMME_ACTIVATION_ID }),
      db('LoyaltyEvent').where({ entityType: 'platform', toState: 'on' }).orderBy('at').limit(1)]);
    return R.programmeActivation({ official: official.map(plain), platformOn: platformOn.map(plain) });
  }

  /** D-R26: record when Rewards was officially activated for the first time. History: a correction is a new record. */
  async function recordActivation({ actor, body = {} }) {
    const at = now();
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const activatedAt = new Date(body.activatedAt ?? NaN);
    const fields = [];
    if (Number.isNaN(+activatedAt)) fields.push({ path: 'activatedAt', code: 'invalid' });
    else if (+activatedAt > +at + 60_000) fields.push({ path: 'activatedAt', code: 'in_future' });
    if (reason.length < 3 || reason.length > 500) fields.push({ path: 'reason', code: 'required' });
    if (fields.length) return fail('validation_failed', 422, { fields });
    const before = await activation();
    await db.transaction(async (trx) => {
      await event(trx, { at: activatedAt, actor, entityType: 'availability', entityId: R.PROGRAMME_ACTIVATION_ID, c: null, to: 'activated', reason, data: { recordedAt: at.toISOString() } });
      await audit(trx, { at, actor, action: 'loyalty.programme_activation_recorded', target: R.PROGRAMME_ACTIVATION_ID, before, after: { activatedAt }, reason });
    });
    return { activation: await activation() };
  }

  async function recordAvailability({ actor, body = {} }) {
    const at = now();
    const v = R.validateAvailability(body, { now: at });
    if (!v.ok) return fail('validation_failed', 422, { fields: v.fields });
    if (v.value.gymId && !(await db('Gym').where({ id: v.value.gymId }).first('id'))) return fail('gym_not_found', 404);
    try {
      return await db.transaction(async (trx) => {
        const row = { id: newId('lap'), ...v.value, endedAt: v.value.endedAt, closedBy: v.value.endedAt ? actor.id : null, recordedAt: at, openedBy: actor.id,
          requestId: actor.requestId ?? null, createdAt: at, updatedAt: at };
        await trx('LoyaltyAvailabilityPeriod').insert(row);
        await event(trx, { at, actor, entityType: 'availability', entityId: row.id, c: { gymId: row.gymId }, to: row.endedAt ? 'closed' : 'open', reason: row.reason,
          data: { scope: row.scope, kind: row.kind, effect: row.effect, startedAt: row.startedAt, endedAt: row.endedAt, backdated: +row.startedAt < +at - 60_000 } });
        await audit(trx, { at, actor, action: 'loyalty.availability_recorded', target: row.id, after: { scope: row.scope, gymId: row.gymId, kind: row.kind, effect: row.effect, startedAt: row.startedAt, endedAt: row.endedAt }, reason: row.reason });
        return { period: plain(await trx('LoyaltyAvailabilityPeriod').where({ id: row.id }).first()) };
      });
    } catch (err) {
      if (err?.code === '23505') return fail('period_already_open', 409);
      throw err;
    }
  }

  async function changeAvailability({ actor, periodId, body = {}, mode }) {
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3 || reason.length > 500) return fail('validation_failed', 422, { fields: [{ path: 'reason', code: 'required' }] });
    return db.transaction(async (trx) => {
      const at = now();
      const p = plain(await trx('LoyaltyAvailabilityPeriod').where({ id: periodId }).forUpdate().first());
      if (!p) return fail('period_not_found', 404);
      if (p.voidedAt) return fail('period_voided', 409);
      let patch;
      if (mode === 'close') {
        if (p.endedAt) return fail('period_closed', 409);
        const endedAt = body.endedAt ? new Date(body.endedAt) : at;
        if (Number.isNaN(+endedAt) || +endedAt <= +new Date(p.startedAt) || +endedAt > +at + 60_000) return fail('validation_failed', 422, { fields: [{ path: 'endedAt', code: 'invalid' }] });
        patch = { endedAt, closedBy: actor.id, updatedAt: at };
      } else {
        patch = { voidedAt: at, voidedBy: actor.id, voidReason: reason, updatedAt: at };
      }
      await trx('LoyaltyAvailabilityPeriod').where({ id: p.id }).update(patch);
      await event(trx, { at, actor, entityType: 'availability', entityId: p.id, c: { gymId: p.gymId }, from: p.endedAt ? 'closed' : 'open', to: mode === 'close' ? 'closed' : 'voided', reason });
      await audit(trx, { at, actor, action: `loyalty.availability_${mode === 'close' ? 'closed' : 'voided'}`, target: p.id, before: { endedAt: p.endedAt }, after: patch, reason });
      return { period: plain(await trx('LoyaltyAvailabilityPeriod').where({ id: p.id }).first()) };
    });
  }

  // ── admin: enrolment removal (D-R22) ──────────────────────────────────────
  async function removeEnrolment({ actor, enrolmentId, body = {} }) {
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const kind = body.kind;
    const fields = [];
    if (!['administrative', 'suspected_fraud'].includes(kind)) fields.push({ path: 'kind', code: 'invalid' });
    if (reason.length < 3 || reason.length > 500) fields.push({ path: 'reason', code: 'required' });
    if (fields.length) return fail('validation_failed', 422, { fields });
    return db.transaction(async (trx) => {
      const at = now();
      const e0 = plain(await trx('LoyaltyEnrolment').where({ id: enrolmentId }).first());
      if (!e0) return fail('enrolment_not_found', 404);
      const c = plain(await trx('LoyaltyCampaign').where({ id: e0.campaignId }).forUpdate().first());
      const e = plain(await trx('LoyaltyEnrolment').where({ id: enrolmentId }).forUpdate().first());
      if (e.status !== 'active') return fail('not_active', 409, { status: e.status });
      const reward = plain(await trx('LoyaltyReward').where({ enrolmentId: e.id }).forUpdate().first());
      const completion = plain(await trx('LoyaltyCompletion').where({ enrolmentId: e.id }).first());
      if (kind === 'administrative' && completion?.status === 'pending_issuance') return fail('card_completed', 409);
      const entries = (await trx('LoyaltyStampEntry').where({ enrolmentId: e.id }).select('id', 'entryType', 'delta', 'checkinId', 'businessDate', 'createdAt')).map(plain);
      await trx('LoyaltyEnrolment').where({ id: e.id, status: 'active' })
        .update({ status: 'removed', endedAt: at, endReason: kind === 'suspected_fraud' ? 'removed_suspected_fraud' : 'removed_by_fitflex', removalKind: kind, removedBy: actor.id, updatedAt: at });
      let released = false;
      let itemId = null;
      if (kind === 'administrative' && reward?.status === 'reserved') {
        await trx('LoyaltyReward').where({ id: reward.id, status: 'reserved' }).update({ status: 'released', releasedAt: at, releaseReason: 'member_removed', version: reward.version + 1, updatedAt: at });
        released = true;
      }
      if (kind === 'suspected_fraud') {
        // Evidence is kept: the reservation stays until the investigation is resolved; the ledger and history never change.
        const item = await openItem(trx, { kind: 'fraud_investigation', dedupeKey: `fraud:${e.id}`, campaignId: c.id, gymId: c.gymId, enrolmentId: e.id, rewardId: reward?.id ?? null,
          userId: e.userId, detail: { reason, entries: entries.length, liveStamps: entries.reduce((n, x) => n + Number(x.delta), 0), checkinIds: entries.map(x => x.checkinId).filter(Boolean).slice(0, 200),
            rewardStatus: reward?.status ?? null, completion: completion?.status ?? null }, openedBy: actor.id }, at);
        itemId = item.id;
      }
      await event(trx, { at, actor, entityType: 'enrolment', entityId: e.id, c, termsId: e.termsId, from: 'active', to: 'removed', reason, data: { kind, released, itemId } });
      await audit(trx, { at, actor, action: 'loyalty.enrolment_removed', target: e.id, before: { status: 'active' }, after: { status: 'removed', kind, campaignId: c.id, gymId: c.gymId, released, itemId }, reason });
      return { enrolmentId: e.id, status: 'removed', kind, reservationReleased: released, investigationItemId: itemId };
    });
  }

  // ── admin: reconciliation items ───────────────────────────────────────────
  async function listItems({ status = 'open', kind, campaignId, gymId, page = 1, pageSize = 50 }) {
    const size = Math.min(Math.max(Number(pageSize) || 50, 1), 200);
    const p = Math.max(Number(page) || 1, 1);
    let q = db('LoyaltyReconcileItem');
    if (status) q = q.where({ status });
    if (kind) q = q.where({ kind });
    if (campaignId) q = q.where({ campaignId });
    if (gymId) q = q.where({ gymId });
    const total = Number((await q.clone().count({ n: '*' }).first()).n);
    const items = (await q.orderBy('openedAt', 'asc').limit(size).offset((p - 1) * size)).map(plain)
      .map(i => (i.kind === 'fraud_investigation' ? { ...i, investigation: R.investigationStatus(i, { now: now(), targets }) } : i));
    return { items, page: p, pageSize: size, total };
  }

  /** D-R28: record that an investigation started, was escalated, or had its senior review. Never resolves or releases. */
  async function recordItemStep({ actor, itemId, body = {} }) {
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const col = Object.hasOwn(R.INVESTIGATION_STEPS, body.step) ? R.INVESTIGATION_STEPS[body.step] : null;
    const fields = [];
    if (!col) fields.push({ path: 'step', code: 'invalid', allowed: Object.keys(R.INVESTIGATION_STEPS) });
    if (reason.length < 3 || reason.length > 500) fields.push({ path: 'reason', code: 'required' });
    if (fields.length) return fail('validation_failed', 422, { fields });
    return db.transaction(async (trx) => {
      const at = now();
      const item = plain(await trx('LoyaltyReconcileItem').where({ id: itemId }).forUpdate().first());
      if (!item) return fail('item_not_found', 404);
      if (item.status !== 'open') return fail('item_resolved', 409);
      if (item[`${col}At`]) return fail('step_already_recorded', 409, { at: item[`${col}At`] });
      await trx('LoyaltyReconcileItem').where({ id: item.id }).update({ [`${col}At`]: at, [`${col}By`]: actor.id, updatedAt: at });
      await event(trx, { at, actor, entityType: 'item', entityId: item.id, c: { id: item.campaignId, gymId: item.gymId }, from: 'open', to: body.step, reason, data: { kind: item.kind } });
      await audit(trx, { at, actor, action: 'loyalty.item_step_recorded', target: item.id, after: { step: body.step }, reason });
      const row = plain(await trx('LoyaltyReconcileItem').where({ id: item.id }).first());
      return { item: { ...row, investigation: R.investigationStatus(row, { now: at, targets }) } };
    });
  }

  const ITEM_RESOLUTIONS = Object.freeze({
    fraud_investigation: ['release_reservation', 'keep_reservation', 'dismissed'],
    default: ['stamp_allocated', 'no_stamp', 'dismissed', 'member_claim_upheld', 'corrected'],
  });

  async function resolveItem({ actor, itemId, body = {} }) {
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    return db.transaction(async (trx) => {
      const at = now();
      const item = plain(await trx('LoyaltyReconcileItem').where({ id: itemId }).forUpdate().first());
      if (!item) return fail('item_not_found', 404);
      if (item.status !== 'open') return fail('item_resolved', 409);
      const allowed = ITEM_RESOLUTIONS[item.kind] || ITEM_RESOLUTIONS.default;
      const fields = [];
      if (!allowed.includes(body.resolution)) fields.push({ path: 'resolution', code: 'invalid', allowed });
      if (reason.length < 3 || reason.length > 500) fields.push({ path: 'reason', code: 'required' });
      if (fields.length) return fail('validation_failed', 422, { fields });
      // Resolving never writes a stamp: a missing stamp is allocated only by the processor or the reconciler (M4), which
      // re-check eligibility at the visit. 'stamp_allocated' records that this happened.
      if (item.kind === 'fraud_investigation' && body.resolution === 'release_reservation' && item.rewardId) {
        const reward = plain(await trx('LoyaltyReward').where({ id: item.rewardId }).forUpdate().first());
        if (reward?.status === 'reserved') {
          await trx('LoyaltyReward').where({ id: reward.id, status: 'reserved' }).update({ status: 'released', releasedAt: at, releaseReason: 'member_removed', version: reward.version + 1, updatedAt: at });
        }
      }
      await trx('LoyaltyReconcileItem').where({ id: item.id, status: 'open' })
        .update({ status: 'resolved', resolution: body.resolution, resolvedBy: actor.id, resolvedAt: at, resolutionReason: reason, updatedAt: at });
      await event(trx, { at, actor, entityType: 'item', entityId: item.id, c: { id: item.campaignId, gymId: item.gymId }, from: 'open', to: 'resolved', reason, data: { kind: item.kind, resolution: body.resolution } });
      await audit(trx, { at, actor, action: 'loyalty.item_resolved', target: item.id, before: { status: 'open', kind: item.kind }, after: { status: 'resolved', resolution: body.resolution }, reason });
      return { item: plain(await trx('LoyaltyReconcileItem').where({ id: item.id }).first()) };
    });
  }

  return {
    discover, detail, eligibility, enrol, withdrawalPreview, withdraw, myCards, cardById, stampHistory,
    listAvailability, recordAvailability, closeAvailability: a => changeAvailability({ ...a, mode: 'close' }), voidAvailability: a => changeAvailability({ ...a, mode: 'void' }),
    recordActivation, removeEnrolment, listItems, recordItemStep, resolveItem,
  };
}
