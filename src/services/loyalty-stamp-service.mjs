// FitFlex Rewards (Loyalty) · M3 — automatic stamp allocation, reversal and reinstatement (M3C, M3D; D-R21, D-R23,
// D-R25). docs/loyalty-m3-enrolment-stamps.md §5–§7.
//
// OFF BY DEFAULT: does nothing unless LOYALTY and LOYALTY_STAMPS are on. With them off, a visit is simply not processed
// now (a processing pause); the reconciler (M4) processes it later, judged as it was at the visit.
//
// One function, syncCheckin(checkinId), brings the stamp ledger in line with ONE check-in as it is in the Checkin table
// now (the authoritative record; the event payload is never trusted):
//   valid, nothing standing  → restore the campaign's reversed stamp, or earn a new one on the first enrolment that
//                              qualifies (members enrolled in a closing and a new campaign: earliest joined first)
//   disputed/flagged/voided  → reverse every standing stamp of the visit (compensating entries; nothing is deleted)
// It is called by the check-in hook (realtime), the check-in status hook, and the reconciler, and is idempotent: the
// ledger's unique keys (earn once per campaign and check-in, reverse once, restore once) and the day claim (one live stamp
// per member, gym and EAT day across ALL campaigns, D-R25) make a repeat or a concurrent call change nothing twice.
//
// Eligibility is judged AT THE VISIT (D-R21): the check-in row says which membership the visit used (category), the
// LoyaltyEvent history says whether the gym was enabled and the campaign active then, the enrolment period must cover
// the visit, and LoyaltyAvailabilityPeriod (D-R23) says whether FitFlex had intentionally switched the programme off
// (never qualifies), had a technical or processing interruption (still qualifies), or cannot say (→ reconciliation item).
//
// A failure here never touches the check-in: the hooks catch everything (the check-in has already been recorded).
// Writes only Loyalty* tables and AuditLog. Reads Checkin (by id), LoyaltyCampaign*, LoyaltyEvent.
import * as R from '../shared/loyalty-rules.mjs';
import { newLoyaltyId as newId, openItem } from './loyalty-items.mjs';

const plain = row => (row ? JSON.parse(JSON.stringify(row)) : null);
const SYSTEM = 'system:loyalty-stamps';
const isUnique = (err, name) => err?.code === '23505' && (!name || `${err.constraint || ''} ${err.message || ''}`.includes(name));

export function createLoyaltyStampService({ db, flags, now = () => new Date(), log = console, afterCompletion = null }) {
  const counters = { processed: 0, earned: 0, reversed: 0, restored: 0, duplicates: 0, failures: 0, items: 0 };

  /** Run fn inside a savepoint; a unique violation named in `names` rolls back only the savepoint. → { ok, err } */
  async function attempt(trx, fn, names) {
    try {
      const value = await trx.transaction(fn);
      return { ok: true, value };
    } catch (err) {
      if (names.some(n => isUnique(err, n))) return { ok: false, err };
      throw err;
    }
  }

  async function loadHistory(q, { gymId, campaignIds }) {
    const [periods, enablementEvents, campaignEvents, official, platformOn] = await Promise.all([
      q('LoyaltyAvailabilityPeriod').where(b => b.where({ scope: 'programme' }).orWhere({ gymId })),
      q('LoyaltyEvent').where({ entityType: 'enablement', entityId: gymId }),
      campaignIds.length ? q('LoyaltyEvent').where({ entityType: 'campaign' }).whereIn('entityId', campaignIds) : [],
      q('LoyaltyEvent').where({ entityType: 'availability', entityId: R.PROGRAMME_ACTIVATION_ID }),
      q('LoyaltyEvent').where({ entityType: 'platform', toState: 'on' }).orderBy('at').limit(1),
    ]);
    const byCampaign = new Map();
    for (const e of campaignEvents.map(plain)) {
      if (!byCampaign.has(e.entityId)) byCampaign.set(e.entityId, []);
      byCampaign.get(e.entityId).push(e);
    }
    return { activation: R.programmeActivation({ official: official.map(plain), platformOn: platformOn.map(plain) }), periods: periods.map(plain), enablementEvents: enablementEvents.map(plain), campaignEvents: byCampaign };
  }

  async function liveOf(q, enrolmentId) {
    const r = await q('LoyaltyStampEntry').where({ enrolmentId }).sum({ n: 'delta' }).first();
    return Number(r?.n || 0);
  }

  async function event(q, { at, entityType, entityId, c, from, to, reason, data, via, runId }) {
    await q('LoyaltyEvent').insert({
      id: newId('lev'), entityType, entityId, gymId: c?.gymId ?? null, campaignId: c?.id ?? null, fromState: from ?? null, toState: to,
      actorId: SYSTEM, actorRole: 'system', reason: reason ?? null, data: JSON.stringify({ ...(data || {}), via, runId: runId ?? null }), at,
    });
  }

  /** After the live count of `e` changed: create, revoke or reinstate its completion; protect issued/redeemed rewards. */
  async function afterChange(trx, { e, c, terms, at, checkin, via, runId, direction }) {
    const live = await liveOf(trx, e.id);
    const required = Number(terms.stampsRequired);
    const completion = plain(await trx('LoyaltyCompletion').where({ enrolmentId: e.id }).forUpdate().first());
    const change = R.completionChange({ live, required, completion });
    const reward = plain(await trx('LoyaltyReward').where({ enrolmentId: e.id }).forUpdate().first());
    const effects = {};
    if ((change === 'create' || change === 'reinstate') && reward && reward.status !== 'reserved') {
      // The card reached its target only after the member left (or was removed) and its reservation was released: there is
      // nothing left to promise. Never a completion on a released reward; a person decides the claim.
      await openItem(trx, { kind: 'completion_without_reservation', dedupeKey: `noreservation:${e.id}`, campaignId: c.id, gymId: c.gymId, checkinId: checkin.id, enrolmentId: e.id,
        rewardId: reward.id, userId: e.userId, detail: { stamps: live, required, rewardStatus: reward.status, enrolmentStatus: e.status }, openedBy: SYSTEM, runId }, at);
      counters.items += 1;
      effects.item = 'completion_without_reservation';
    } else if (change === 'create') {
      if (!reward) {
        await openItem(trx, { kind: 'processing_failure', dedupeKey: `noreward:${e.id}`, campaignId: c.id, gymId: c.gymId, enrolmentId: e.id, userId: e.userId,
          detail: { code: 'completion_without_reservation' }, openedBy: SYSTEM, runId }, at);
        counters.items += 1;
      } else {
        await trx('LoyaltyCompletion').insert({ enrolmentId: e.id, campaignId: c.id, rewardId: reward.id, userId: e.userId, gymId: c.gymId, termsId: e.termsId,
          stampsRequired: required, stampsAtCompletion: live, completedAt: at, qualifyingVisitAt: new Date(checkin.timestamp), createdAt: at, updatedAt: at });
        await event(trx, { at, entityType: 'completion', entityId: e.id, c, from: null, to: 'pending_issuance', reason: 'stamp target reached', data: { stamps: live, required, rewardId: reward.id }, via, runId });
        effects.completion = 'created';
      }
    } else if (change === 'revoke') {
      await trx('LoyaltyCompletion').where({ enrolmentId: e.id, status: 'pending_issuance' })
        .update({ status: 'revoked', revokedAt: at, revokedReason: `stamp reversed (${checkin.status})`, version: completion.version + 1, updatedAt: at });
      await event(trx, { at, entityType: 'completion', entityId: e.id, c, from: 'pending_issuance', to: 'revoked', reason: 'below target after a reversal', data: { stamps: live, required, checkinId: checkin.id }, via, runId });
      effects.completion = 'revoked';
    } else if (change === 'reinstate') {
      await trx('LoyaltyCompletion').where({ enrolmentId: e.id, status: 'revoked' })
        .update({ status: 'pending_issuance', reinstatedAt: at, version: completion.version + 1, updatedAt: at });
      await event(trx, { at, entityType: 'completion', entityId: e.id, c, from: 'revoked', to: 'pending_issuance', reason: 'target reached again', data: { stamps: live, required }, via, runId });
      effects.completion = 'reinstated';
    }
    // D-R06: a reversal behind an issued or redeemed reward (issuance itself is M6; rewards may already be issued then).
    if (direction === 'down' && reward) {
      const fx = R.rewardEffectOfReversal({ reward, liveAfter: live, stampsRequired: required });
      if (fx) {
        const openReview = await trx('LoyaltyRewardReview').where({ rewardId: reward.id, status: 'open' }).first('id');
        if (!openReview) {
          await trx('LoyaltyRewardReview').insert({ id: newId('lrv'), rewardId: reward.id, kind: fx.reviewKind, sourceCheckinId: checkin.id, openedBy: 'system',
            openReason: `visit ${checkin.status}: stamps ${live}/${required}`, openedAt: at, deadlineAt: R.reviewDeadline(at), rewardExpiresAtOpen: reward.expiresAt ?? null });
        }
        if (fx.toStatus === 'under_review') {
          await trx('LoyaltyReward').where({ id: reward.id, status: 'issued' }).update({ status: 'under_review', version: reward.version + 1, updatedAt: at });
          await event(trx, { at, entityType: 'reward', entityId: reward.id, c, from: 'issued', to: 'under_review', reason: fx.reviewKind, data: { checkinId: checkin.id }, via, runId });
          effects.reward = 'under_review';
        }
        if (fx.reviewKind === 'stamp_reversed_after_redemption') {
          await openItem(trx, { kind: 'redeemed_reward_reversal', dedupeKey: `redeemed:${reward.id}:${checkin.id}`, campaignId: c.id, gymId: c.gymId,
            checkinId: checkin.id, enrolmentId: e.id, rewardId: reward.id, userId: e.userId, detail: { stamps: live, required }, openedBy: SYSTEM, runId }, at);
          counters.items += 1;
          effects.reward = 'investigation';
        }
      }
    }
    return { live, ...effects };
  }

  /**
   * The visit has its stamp: an ordinary missing-stamp request about it is answered. Only that kind; an investigation,
   * a review or any other item stays for a person (D-R28, D-R29).
   */
  async function answerRequest(trx, { checkinId, c, at, via, runId }) {
    const rows = await trx('LoyaltyReconcileItem').where({ checkinId, kind: 'missing_stamp', status: 'open' }).forUpdate().select('id', 'campaignId');
    for (const item of rows) {
      const reason = 'the visit has its stamp';
      await trx('LoyaltyReconcileItem').where({ id: item.id, status: 'open' })
        .update({ status: 'resolved', resolution: 'stamp_allocated', resolvedBy: SYSTEM, resolvedAt: at, resolutionReason: reason, updatedAt: at });
      await event(trx, { at, entityType: 'item', entityId: item.id, c: c ?? { id: item.campaignId }, from: 'open', to: 'resolved', reason, data: { kind: 'missing_stamp', resolution: 'stamp_allocated' }, via, runId });
      await trx('AuditLog').insert({ id: newId('aud'), at, actor: SYSTEM, action: 'loyalty.item_resolved', target: item.id, before: JSON.stringify({ status: 'open', kind: 'missing_stamp' }),
        after: JSON.stringify({ status: 'resolved', resolution: 'stamp_allocated', checkinId, via, runId }), reason });
    }
  }

  /**
   * Bring the ledger in line with one check-in. → { checkinId, status, results: [{ campaignId, enrolmentId, action, reason }] }
   * opts: { via: 'realtime'|'reconcile'|'admin_replay', runId, dryRun } — dryRun decides and reports, writes nothing.
   */
  async function syncCheckin(checkinId, { via = 'realtime', runId = null, dryRun = false } = {}) {
    const env = flags();
    // A dry run writes nothing, so it still answers while stamp processing is off (what will happen once it resumes).
    if (!env.loyalty || (!env.stamps && !dryRun)) return { checkinId, skipped: 'processing_paused' };
    const at = now();
    const work = async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`loyalty:checkin:${checkinId}`]);
      const checkin = plain(await trx('Checkin').where({ id: checkinId }).forShare().first());
      if (!checkin || !checkin.memberId || !checkin.gymId) return { checkinId, skipped: 'not_found' };
      const status = checkin.status || 'valid';
      const visitAt = new Date(checkin.timestamp);
      const entries = (await trx('LoyaltyStampEntry').where({ checkinId })).map(plain);
      const enrolments = (await trx('LoyaltyEnrolment as e').join('LoyaltyCampaign as c', 'c.id', 'e.campaignId')
        .where('e.userId', checkin.memberId).where('c.gymId', checkin.gymId).where('e.joinedAt', '<=', visitAt)
        .where(b => b.whereNull('e.endedAt').orWhere('e.endedAt', '>', visitAt))
        .orderBy([{ column: 'e.joinedAt', order: 'asc' }, { column: 'e.id', order: 'asc' }]).select('e.*')).map(plain);
      const touched = [...new Set([...enrolments.map(e => e.campaignId), ...entries.map(x => x.campaignId)])].sort();
      const campaigns = new Map((touched.length ? await trx('LoyaltyCampaign').whereIn('id', touched).orderBy('id').forShare() : []).map(r => [r.id, plain(r)]));
      const results = [];
      const final = c => R.FINAL_CAMPAIGN_STATUSES.includes(c.status);
      const byCampaign = id => entries.filter(x => x.campaignId === id);

      // 1. Not valid: reverse every standing stamp of this visit.
      if (status !== 'valid') {
        for (const campaignId of touched) {
          const act = R.ledgerActionFor({ checkinStatus: status, entries: byCampaign(campaignId) });
          if (act.action !== 'reverse') continue;
          const c = campaigns.get(campaignId);
          const e = plain(await trx('LoyaltyEnrolment').where({ id: act.target.enrolmentId }).forUpdate().first());
          const terms = plain(await trx('LoyaltyCampaignTerms').where({ id: e.termsId }).first());
          if (dryRun) { results.push({ campaignId, enrolmentId: e.id, action: 'reverse', dryRun: true }); continue; }
          const earn = entries.find(x => x.entryType === 'earn' && x.campaignId === campaignId);
          const done = await attempt(trx, q => q('LoyaltyStampEntry').insert({
            id: newId('lse'), enrolmentId: e.id, campaignId, userId: e.userId, gymId: c.gymId, termsId: act.target.termsId, entryType: 'reverse', delta: -1,
            checkinId, businessDate: earn?.businessDate ?? null, category: earn?.category ?? null, checkinStatusSeen: status, reversesEntryId: act.target.id,
            reason: R.REVERSAL_REASON[status] || 'checkin_not_valid', actorId: SYSTEM, idempotencyKey: `rev:${act.target.id}`, occurredAt: at, via, runId, createdAt: at,
          }), ['loyaltystampentry_reverse_once_uq', 'idempotencykey']);
          if (!done.ok) { counters.duplicates += 1; results.push({ campaignId, enrolmentId: e.id, action: null, reason: 'already_reversed' }); continue; }
          counters.reversed += 1;
          const fx = await afterChange(trx, { e, c, terms, at, checkin, via, runId, direction: 'down' });
          if (final(c)) {
            await openItem(trx, { kind: 'post_final_correction', dedupeKey: `postfinal:${campaignId}:${checkinId}`, campaignId, gymId: c.gymId, checkinId, enrolmentId: e.id,
              userId: e.userId, detail: { change: 'reversed', checkinStatus: status }, openedBy: SYSTEM, runId }, at);
            counters.items += 1;
          }
          results.push({ campaignId, enrolmentId: e.id, action: 'reverse', ...fx });
        }
        return { checkinId, status, results };
      }

      // 2. Valid and a stamp already stands on some campaign: one visit, one stamp (D-R25). Nothing to do.
      const standingAnywhere = touched.filter(id => R.standingEntries(byCampaign(id)).length);
      if (standingAnywhere.length && !dryRun) await answerRequest(trx, { checkinId, c: campaigns.get(standingAnywhere[0]), at, via, runId });
      if (standingAnywhere.length) return { checkinId, status, results: [{ campaignId: standingAnywhere[0], action: null, reason: 'already_stamped' }] };

      // 3. Valid, previously reversed: restore it on the campaign it was earned on (never earn a second one elsewhere).
      for (const campaignId of touched) {
        const act = R.ledgerActionFor({ checkinStatus: 'valid', entries: byCampaign(campaignId) });
        if (act.action !== 'restore') continue;
        const c = campaigns.get(campaignId);
        const e = plain(await trx('LoyaltyEnrolment').where({ id: act.target.enrolmentId }).forUpdate().first());
        const terms = plain(await trx('LoyaltyCampaignTerms').where({ id: e.termsId }).first());
        if (final(c)) {
          if (!dryRun) {
            await openItem(trx, { kind: 'post_final_correction', dedupeKey: `postfinal:${campaignId}:${checkinId}`, campaignId, gymId: c.gymId, checkinId, enrolmentId: e.id,
              userId: e.userId, detail: { change: 'reinstated_after_finalisation' }, openedBy: SYSTEM, runId }, at);
            counters.items += 1;
          }
          return { checkinId, status, results: [{ campaignId, enrolmentId: e.id, action: null, reason: 'campaign_finalised', item: 'post_final_correction' }] };
        }
        if (dryRun) return { checkinId, status, results: [{ campaignId, enrolmentId: e.id, action: 'restore', dryRun: true }] };
        const earn = entries.find(x => x.entryType === 'earn' && x.campaignId === campaignId);
        const done = await attempt(trx, q => q('LoyaltyStampEntry').insert({
          id: newId('lse'), enrolmentId: e.id, campaignId, userId: e.userId, gymId: c.gymId, termsId: act.target.termsId, entryType: 'restore', delta: 1,
          checkinId, businessDate: earn?.businessDate ?? null, category: earn?.category ?? null, checkinStatusSeen: status, restoresEntryId: act.target.id,
          reason: 'checkin_reinstated', actorId: SYSTEM, idempotencyKey: `res:${act.target.id}`, occurredAt: at, via, runId, createdAt: at,
        }), ['loyaltystampentry_restore_once_uq', 'loyaltystampdayclaim_one_per_day_uq', 'idempotencykey']);
        if (!done.ok) {
          if (isUnique(done.err, 'loyaltystampdayclaim_one_per_day_uq')) {
            // D-R25: another visit took this member's day at this gym after the reversal. No duplicate stamp; investigate.
            await openItem(trx, { kind: 'reinstate_conflict', dedupeKey: `reinstate:${campaignId}:${checkinId}`, campaignId, gymId: c.gymId, checkinId, enrolmentId: e.id,
              userId: e.userId, detail: { businessDate: earn?.businessDate ?? null }, openedBy: SYSTEM, runId }, at);
            counters.items += 1;
            return { checkinId, status, results: [{ campaignId, enrolmentId: e.id, action: null, reason: 'day_already_claimed', item: 'reinstate_conflict' }] };
          }
          counters.duplicates += 1;
          return { checkinId, status, results: [{ campaignId, enrolmentId: e.id, action: null, reason: 'already_restored' }] };
        }
        counters.restored += 1;
        const fx = await afterChange(trx, { e, c, terms, at, checkin, via, runId, direction: 'up' });
        await answerRequest(trx, { checkinId, c, at, via, runId });
        return { checkinId, status, results: [{ campaignId, enrolmentId: e.id, action: 'restore', ...fx }] };
      }

      // 4. Valid, never stamped: earn on the first enrolment that qualifies.
      if (!enrolments.length) return { checkinId, status, results: [{ action: null, reason: 'not_enrolled_at_visit' }] };
      const history = await loadHistory(trx, { gymId: checkin.gymId, campaignIds: enrolments.map(e => e.campaignId) });
      const availability = R.availabilityAt(history.periods, { at: visitAt, gymId: checkin.gymId });
      if (availability.verdict === 'disqualify') {
        const kinds = history.periods.filter(p => availability.periodIds.includes(p.id)).map(p => p.kind);
        const reason = kinds.includes('programme_disabled') ? 'programme_disabled_at_visit' : 'gym_disabled_at_visit';
        return { checkinId, status, results: [{ action: null, reason, periodIds: availability.periodIds }] };
      }
      // D-R26: never before the first activation; with no activation on record, a person decides.
      const activation = R.activationVerdict(history.activation, visitAt);
      if (activation === 'before_activation') return { checkinId, status, results: [{ action: null, reason: 'before_programme_activation' }] };
      const uncertain = availability.verdict === 'uncertain' || activation === 'uncertain';
      const visitEnv = { ...env, loyalty: true, stamps: true };
      for (const row of enrolments) {
        const c = campaigns.get(row.campaignId);
        const e = plain(await trx('LoyaltyEnrolment').where({ id: row.id }).forUpdate().first());
        const terms = plain(await trx('LoyaltyCampaignTerms').where({ id: e.termsId }).first());
        const completion = await trx('LoyaltyCompletion').where({ enrolmentId: e.id, status: 'pending_issuance' }).first('enrolmentId');
        if (completion) { results.push({ campaignId: c.id, enrolmentId: e.id, action: null, reason: 'card_complete' }); continue; }
        const own = (await trx('LoyaltyStampEntry').where({ enrolmentId: e.id })).map(plain);
        const decision = R.stampDecision({
          checkin: { ...checkin, timestamp: visitAt }, campaign: c, campaignEvents: history.campaignEvents.get(c.id) || [], terms, enrolment: e,
          enablementEvents: history.enablementEvents, env: visitEnv, liveEarnDays: R.liveEarnDaysOf(own),
        });
        if (!decision.ok) { results.push({ campaignId: c.id, enrolmentId: e.id, action: null, reason: decision.reason }); continue; }
        if (uncertain) {
          // Everything else about the visit qualifies on THIS campaign, so the question (and the block on finalising)
          // belongs to it, not to whichever campaign the member happened to join first.
          if (!dryRun) {
            await openItem(trx, { kind: 'uncertain_availability', dedupeKey: `uncertain:${checkinId}`, campaignId: c.id, gymId: c.gymId, checkinId, enrolmentId: e.id, userId: e.userId,
              detail: { periodIds: availability.periodIds, ...(activation === 'uncertain' ? { cause: 'programme_activation_not_recorded' } : {}) }, openedBy: SYSTEM, runId }, at);
            counters.items += 1;
          }
          results.push({ campaignId: c.id, enrolmentId: e.id, action: null, reason: 'availability_uncertain', item: 'uncertain_availability' });
          break;
        }
        if (final(c)) {
          if (!dryRun) {
            await openItem(trx, { kind: 'post_final_correction', dedupeKey: `postfinal:${c.id}:${checkinId}`, campaignId: c.id, gymId: c.gymId, checkinId, enrolmentId: e.id,
              userId: e.userId, detail: { change: 'qualifying_visit_after_finalisation', businessDate: decision.businessDate }, openedBy: SYSTEM, runId }, at);
            counters.items += 1;
          }
          results.push({ campaignId: c.id, enrolmentId: e.id, action: null, reason: 'campaign_finalised', item: 'post_final_correction' });
          continue;
        }
        if (dryRun) { results.push({ campaignId: c.id, enrolmentId: e.id, action: 'earn', dryRun: true }); break; }
        const done = await attempt(trx, q => q('LoyaltyStampEntry').insert({
          id: newId('lse'), enrolmentId: e.id, campaignId: c.id, userId: e.userId, gymId: c.gymId, termsId: e.termsId, entryType: 'earn', delta: 1, checkinId,
          businessDate: decision.businessDate, category: decision.category, checkinStatusSeen: status, actorId: SYSTEM, idempotencyKey: `earn:${c.id}:${checkinId}`,
          occurredAt: visitAt, via, runId, createdAt: at,
        }), ['loyaltystampentry_earn_once_uq', 'loyaltystampdayclaim_one_per_day_uq', 'idempotencykey']);
        if (!done.ok) {
          const sameDay = isUnique(done.err, 'loyaltystampdayclaim_one_per_day_uq');
          if (!sameDay) counters.duplicates += 1;
          results.push({ campaignId: c.id, enrolmentId: e.id, action: null, reason: sameDay ? 'daily_cap' : 'already_stamped' });
          if (sameDay) break; // the member's day at this gym is taken: no other campaign may stamp it either
          continue;
        }
        counters.earned += 1;
        const fx = await afterChange(trx, { e, c, terms, at, checkin, via, runId, direction: 'up' });
        await answerRequest(trx, { checkinId, c, at, via, runId });
        results.push({ campaignId: c.id, enrolmentId: e.id, action: 'earn', ...fx });
        break;
      }
      return { checkinId, status, results };
    };
    const out = await db.transaction(work);
    counters.processed += 1;
    // M6a: after commit, hand completed cards to issuance (LOYALTY_ISSUANCE). Never affects the stamp or the check-in.
    const done = (out?.results || []).filter(r => r.enrolmentId && (r.completion === 'created' || r.completion === 'reinstated')).map(r => r.enrolmentId);
    if (done.length && afterCompletion && !dryRun) {
      try { await afterCompletion(done); } catch (err) { log.warn?.('[loyalty] issuance hook failed; the issuance run retries it:', err?.message); }
    }
    return out;
  }

  /**
   * The check-in hooks (new visit, status change). Never throw: the check-in already happened and must not be affected
   * (M3C). A failure is logged and counted; the reconciler (M4) processes the visit again later.
   */
  async function react(checkin, source) {
    try {
      if (!checkin?.id) return null;
      const env = flags();
      if (!env.loyalty || !env.stamps) return null;
      return await syncCheckin(checkin.id, { via: 'realtime' });
    } catch (err) {
      counters.failures += 1;
      log.warn?.(`[loyalty] ${source} reaction failed for a check-in; the reconciler will retry it:`, err?.message);
      return null;
    }
  }

  return {
    syncCheckin,
    onCheckin: checkin => react(checkin, 'check-in'),
    onStatusChanged: ({ checkinId, checkin }) => react({ id: checkinId ?? checkin?.id }, 'status-change'),
    counters: () => ({ ...counters }),
  };
}
