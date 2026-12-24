// FitFlex Rewards (internal name Loyalty) · M6a — issuing and redeeming rewards (docs/loyalty-m6a-issuance-redemption.md).
//
// Reuses the M1 reward (the entitlement and the only inventory unit: issuing, redeeming and expiring never create a second
// one), the M2 completion, the M3 interruptions and expiry adjustments. Nothing here touches payments, payouts,
// subscriptions, gym access, check-ins, settlement or corporate benefits.
//
//   issuance    LoyaltyCompletion pending_issuance → reward issued; validity starts at issuance from the terms snapshot
//               (D-R35). Held while an investigation item or review touches the card. Idempotent under retries,
//               concurrency and reconciliation (row locks + status-guarded updates).
//   credential  one dynamic QR token + one 6-digit code per reward at a time; HMAC hashes only (F-M6-7).
//   validate    the gym's owner or staff with loyalty_redeem checks a credential; consumes nothing (D-R51).
//   confirm     one transaction re-checks everything and writes the redemption, the reward, the credential and an
//               FFR- reference; the same idempotency key or validation answers the same result (D-R51, F-M6-4).
//   expiry      expires an issued reward only when its protected expiry (D-R50) has passed, nothing is open and nothing
//               was handed over; the M1 inventory trigger then frees its slot (F-M6-1).
import { randomBytes, randomInt } from 'node:crypto';
import * as R from '../shared/loyalty-rules.mjs';
import { codeHasher, checkRedemptionConfig, redemptionSettings, fulfilmentSettings } from '../shared/loyalty-redemption-config.mjs';
import { newLoyaltyId as newId } from './loyalty-items.mjs';

const DAY_MS = 86_400_000;
const SYSTEM = 'system:loyalty-redemption';
const FAILURES = ['invalid_code', 'not_a_reward_code', 'wrong_gym', 'expired_code', 'locked', 'not_found'];
const plain = r => (r ? { ...r } : r);
const ms = v => (v == null ? null : new Date(v).getTime());
const iso = v => (v == null ? null : new Date(v).toISOString());
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const isUnique = (err, name) => err?.code === '23505' && (!name || String(err?.constraint ?? err?.message ?? '').includes(name));

export function createLoyaltyRedemptionService({ db, flags, now = () => new Date(), env = process.env, log = console, hooks = {} }) {
  const settings = () => redemptionSettings(env);
  const fset = () => fulfilmentSettings(env);

  async function event(q, { at, entityType, entityId, gymId = null, campaignId = null, from = null, to, actor = null, reason = null, data = {} }) {
    await q('LoyaltyEvent').insert({
      id: newId('lev'), entityType, entityId, gymId, campaignId, fromState: from, toState: to,
      actorId: actor?.id ?? SYSTEM, actorRole: actor?.role ?? 'system', reason, data: JSON.stringify(data), at, requestId: actor?.requestId ?? null,
    });
  }
  async function audit(q, { at, actor, action, target, before = null, after = null, reason = null }) {
    await q('AuditLog').insert({ id: newId('aud'), at, actor: actor?.id ?? SYSTEM, action, target, before: before == null ? null : JSON.stringify(before),
      after: after == null ? null : JSON.stringify(after), reason });
  }
  /** M9 prepares delivery from these; nothing is sent in M6a and no SMS is ever used for rewards (F-M6-4). */
  async function notice(q, { at, kind, reward, data = {} }) {
    await event(q, { at, entityType: 'reward', entityId: reward.id, gymId: reward.gymId, campaignId: reward.campaignId, from: reward.status, to: reward.status,
      reason: 'notification_prepared', data: { notification: { kind, userId: reward.userId, rewardId: reward.id, ...data }, delivered: false } });
  }

  // ── Protection: holds, interruptions and the effective expiry (D-R50) ───────
  async function protection(q, reward, at) {
    const [interruptions, reviews, items, redemptions] = await Promise.all([
      q('LoyaltyRedemptionInterruption').where(b => b.where({ scope: 'global' })
        .orWhere(g => g.where({ scope: 'gym', gymId: reward.gymId }))
        .orWhere(c => c.where({ scope: 'campaign', campaignId: reward.campaignId }))
        .orWhere(r => r.where({ scope: 'reward', rewardId: reward.id }))).select('startedAt', 'endedAt'),
      q('LoyaltyRewardReview').where({ rewardId: reward.id }).select('status', 'openedAt', 'resolvedAt'),
      q('LoyaltyReconcileItem').where(b => b.where({ rewardId: reward.id }).orWhere({ enrolmentId: reward.enrolmentId })).select('status', 'openedAt', 'resolvedAt'),
      q('LoyaltyRedemption').where({ rewardId: reward.id }).select('status', 'confirmedAt', 'correctedAt'),
    ]);
    // D-R67: distinct unavailability incidents (first protectMax) set floors; an 'extension_limit' review protects beyond.
    const fs = fset();
    const [incidents, investigations] = await Promise.all([
      q('LoyaltyFulfilmentException').where({ rewardId: reward.id }).whereNull('duplicateOf').orderBy('at').orderBy('id').select('id', 'at', 'validatedAt'),
      q('LoyaltyFulfilmentSignal').where({ rewardId: reward.id, kind: 'extension_limit' }).select('openedAt', 'closedAt'),
    ]);
    const floors = incidents.slice(0, fs.protectMax).map(x => ({ id: x.id, at: x.at, validAt: x.validatedAt, days: fs.protectDays }));
    const p = R.redemptionPeriods({ reward, interruptions, reviews, items, redemptions, investigations });
    if (!reward.issuedAt) return { ...p, expiresAt: null, open: p.paused, applied: [], floorsApplied: [], expired: false, incidents: incidents.length };
    const out = R.protectedExpiry({ originalExpiresAt: reward.originalExpiresAt ?? reward.expiresAt, issuedAt: reward.issuedAt, interruptions: p.periods, floors });
    const expired = !out.open && !p.held && !p.paused && +out.expiresAt <= +at;
    return { ...p, expiresAt: out.expiresAt, open: out.open, applied: out.applied, floorsApplied: out.floorsApplied, expired, incidents: incidents.length,
      investigating: investigations.some(v => v.closedAt == null) };
  }

  /**
   * A2 — the redemption switch as an authoritative record (D-R49/D-R50). While LOYALTY_REDEEM is off one global
   * interruption stays open, so issued rewards cannot lose time. The switch is read and recorded:
   *   - when the server starts (src/bootstrap/services.mjs): an environment change only takes effect through a restart or
   *     redeploy, so every flip is seen at the moment it becomes effective, even if no job runs for days;
   *   - by every issuance, expiry and lifecycle run, and when a reward is issued.
   * Each observed change is also written as a `redeem_switch` event (on/off, source). One advisory lock serialises
   * concurrent observers. FitFlex can also record a past interruption directly (recordInterruption below).
   */
  async function recordRedeemSwitch(q, at, source = 'run') {
    const on = Boolean(flags().redeem);
    await q.raw('SELECT pg_advisory_xact_lock(hashtext(?))', ['loyalty:redeem_switch']);
    const open = await q('LoyaltyRedemptionInterruption').where({ scope: 'global', cause: 'redeem_switch_off' }).whereNull('endedAt').first('id');
    const last = await q('LoyaltyEvent').where({ entityType: 'redeem_switch', entityId: 'LOYALTY_REDEEM' }).orderBy([{ column: 'at', order: 'desc' }, { column: 'id', order: 'desc' }]).first('toState');
    let changed = false;
    if (!on && !open) {
      // ON CONFLICT DO NOTHING: the lifecycle run may have opened the same period a moment earlier.
      const r = await q.raw(`INSERT INTO "LoyaltyRedemptionInterruption" (id, scope, cause, "startedAt", "openedBy", reason) VALUES (?, 'global', 'redeem_switch_off', ?, ?, ?) ON CONFLICT DO NOTHING`,
        [newId('lri'), at, SYSTEM, `LOYALTY_REDEEM off (seen at ${source})`]);
      changed = (r.rowCount ?? 0) > 0;
    } else if (on && open) {
      // Never before it started: another server's clock may be slightly behind the one that opened it, and closing must
      // not fail (it runs inside issuance). The period then ends where it began instead of being refused.
      await q('LoyaltyRedemptionInterruption').where({ id: open.id }).whereNull('endedAt')
        .update({ endedAt: q.raw('GREATEST(?::timestamptz, "startedAt")', [at]), closedBy: SYSTEM, updatedAt: at });
      changed = true;
    }
    const state = on ? 'on' : 'off';
    if (changed || last?.toState !== state) {
      await event(q, { at, entityType: 'redeem_switch', entityId: 'LOYALTY_REDEEM', from: last?.toState ?? null, to: state, reason: `observed at ${source}`,
        data: { source, interruption: changed ? (on ? 'closed' : 'opened') : 'unchanged' } });
    }
    return { on, changed };
  }

  /** Server start: record the switch as it is now. Never throws (start-up must not fail because of Rewards). */
  async function recordSwitchAtStart() {
    try {
      return await db.transaction(trx => recordRedeemSwitch(trx, now(), 'startup'));
    } catch (err) {
      log.warn?.('[loyalty] could not record the redemption switch at start; the next run records it:', err?.message);
      return null;
    }
  }

  /**
   * A2 — FitFlex records an intentional redemption interruption directly (global, one gym or one campaign), including one
   * that already happened (backdated start and end). It protects rewards that are still issued when the next expiry run
   * reads it; a reward already expired by an earlier run is not brought back (D-R50).
   */
  async function recordInterruption({ actor, body = {} }) {
    const at = now();
    const scope = body.scope;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const startedAt = new Date(body.startedAt ?? NaN);
    const endedAt = body.endedAt == null || body.endedAt === '' ? null : new Date(body.endedAt);
    const fields = [];
    if (!['global', 'gym', 'campaign'].includes(scope)) fields.push({ path: 'scope', code: 'invalid' });
    if (scope === 'gym' && (typeof body.gymId !== 'string' || !body.gymId)) fields.push({ path: 'gymId', code: 'required' });
    if (scope === 'campaign' && (typeof body.campaignId !== 'string' || !body.campaignId)) fields.push({ path: 'campaignId', code: 'required' });
    if (Number.isNaN(+startedAt)) fields.push({ path: 'startedAt', code: 'invalid' });
    else if (+startedAt > +at + 60_000) fields.push({ path: 'startedAt', code: 'in_future' });
    if (endedAt && (Number.isNaN(+endedAt) || +endedAt <= +startedAt || +endedAt > +at + 60_000)) fields.push({ path: 'endedAt', code: 'invalid' });
    if (reason.length < 3 || reason.length > 500) fields.push({ path: 'reason', code: 'required' });
    if (fields.length) return fail('validation_failed', 422, { fields });
    let gymId = null; let campaignId = null;
    if (scope === 'gym') { if (!(await db('Gym').where({ id: body.gymId }).first('id'))) return fail('gym_not_found', 404); gymId = body.gymId; }
    if (scope === 'campaign') {
      const c = await db('LoyaltyCampaign').where({ id: body.campaignId }).first('id', 'gymId');
      if (!c) return fail('campaign_not_found', 404);
      campaignId = c.id; gymId = c.gymId;
    }
    try {
      return await db.transaction(async (trx) => {
        const row = { id: newId('lri'), scope, gymId, campaignId, cause: 'admin', startedAt, endedAt, openedBy: actor.id, closedBy: endedAt ? actor.id : null, reason, createdAt: at, updatedAt: at };
        await trx('LoyaltyRedemptionInterruption').insert(row);
        await event(trx, { at, entityType: 'interruption', entityId: row.id, gymId, campaignId, to: endedAt ? 'closed' : 'open', actor, reason,
          data: { scope, startedAt: startedAt.toISOString(), endedAt: iso(endedAt), backdated: +startedAt < +at - 60_000 } });
        await audit(trx, { at, actor, action: 'loyalty.redemption_interruption_recorded', target: row.id, after: { scope, gymId, campaignId, startedAt, endedAt }, reason });
        return { interruption: plain(await trx('LoyaltyRedemptionInterruption').where({ id: row.id }).first()) };
      });
    } catch (err) {
      if (isUnique(err)) return fail('interruption_already_open', 409);
      throw err;
    }
  }

  async function closeInterruption({ actor, interruptionId, body = {} }) {
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3 || reason.length > 500) return fail('validation_failed', 422, { fields: [{ path: 'reason', code: 'required' }] });
    return db.transaction(async (trx) => {
      const at = now();
      const i = plain(await trx('LoyaltyRedemptionInterruption').where({ id: interruptionId }).forUpdate().first());
      if (!i || i.cause !== 'admin') return fail('interruption_not_found', 404);
      if (i.endedAt) return fail('interruption_closed', 409);
      const endedAt = body.endedAt ? new Date(body.endedAt) : at;
      if (Number.isNaN(+endedAt) || +endedAt <= +new Date(i.startedAt) || +endedAt > +at + 60_000) return fail('validation_failed', 422, { fields: [{ path: 'endedAt', code: 'invalid' }] });
      await trx('LoyaltyRedemptionInterruption').where({ id: i.id }).whereNull('endedAt').update({ endedAt, closedBy: actor.id, updatedAt: at });
      await event(trx, { at, entityType: 'interruption', entityId: i.id, gymId: i.gymId, campaignId: i.campaignId, from: 'open', to: 'closed', actor, reason });
      await audit(trx, { at, actor, action: 'loyalty.redemption_interruption_closed', target: i.id, before: { endedAt: null }, after: { endedAt }, reason });
      return { interruption: plain(await trx('LoyaltyRedemptionInterruption').where({ id: i.id }).first()) };
    });
  }

  async function listInterruptions({ query = {} }) {
    const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 100, 1), 500);
    let q = db('LoyaltyRedemptionInterruption').orderBy('startedAt', 'desc').limit(limit);
    if (query.open === 'true') q = q.whereNull('endedAt');
    if (typeof query.gymId === 'string' && query.gymId) q = q.where({ gymId: query.gymId });
    return { interruptions: (await q).map(plain) };
  }

  // ── A1: keyset walk with a durable cursor ───────────────────────────────────
  // Pages through every candidate in a stable order ((time, id) keyset). The position after each page is saved in
  // LoyaltyProcessorCursor, so a run stopped by its record budget, a crash or a deploy continues where it stopped, and the
  // next pass wraps round to the start. Held or protected rows therefore never block the rows behind them.
  const cmpKey = (a, b) => (ms(a[0]) - ms(b[0])) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
  async function saveCursor(processor, position, runId, at, passStartedAt = undefined) {
    const row = { processor, position: position == null ? null : JSON.stringify(position), runId, updatedAt: at, ...(passStartedAt !== undefined ? { passStartedAt } : {}) };
    await db('LoyaltyProcessorCursor').insert(row).onConflict('processor').merge();
  }
  async function walk({ processor, runId, at, pageSize, maxRecords, page, handle }) {
    const saved = await db('LoyaltyProcessorCursor').where({ processor }).first('position');
    const start = Array.isArray(saved?.position) ? saved.position : null;
    let after = start; let wrapped = false; let examined = 0; let complete = false; let budgetHit = false;
    if (!start) await saveCursor(processor, null, runId, at, at);
    for (;;) {
      const rows = await page(after, pageSize);
      if (!rows.length) {
        if (start && !wrapped) { wrapped = true; after = null; continue; }
        complete = true; break;
      }
      let stop = false;
      for (const row of rows) {
        const key = row.key;
        if (wrapped && start && cmpKey(key, start) > 0) { complete = true; stop = true; break; }
        await handle(row);
        examined += 1;
        after = key;
        if (examined >= maxRecords) { budgetHit = true; stop = true; break; }
      }
      await saveCursor(processor, complete ? null : after, runId, at);
      if (stop) break;
    }
    if (complete) await saveCursor(processor, null, runId, at);
    return { examined, complete: complete && !budgetHit, cursor: complete ? null : after };
  }
  const keysetPage = (base, timeCol, idCol, select) => async (after, size) => {
    let q = base().orderBy([{ column: timeCol }, { column: idCol }]).limit(size).select(...select);
    if (after) q = q.whereRaw(`("${timeCol}", "${idCol}") > (?::timestamptz, ?)`, [after[0], after[1]]);
    return (await q).map(r => ({ ...r, key: [iso(r[timeCol]), r[idCol]] }));
  };

  // ── Issuance (D-R35) ───────────────────────────────────────────────────────
  async function holdsFor(q, completion, reward) {
    const item = await q('LoyaltyReconcileItem').where({ status: 'open' })
      .where(b => b.where({ enrolmentId: completion.enrolmentId }).orWhere({ rewardId: reward.id })).first('id', 'kind');
    if (item) return { reason: 'investigation_open', itemId: item.id, kind: item.kind };
    const review = await q('LoyaltyRewardReview').where({ rewardId: reward.id, status: 'open' }).first('id');
    if (review) return { reason: 'review_open', reviewId: review.id };
    const c = await q('LoyaltyCampaign').where({ id: completion.campaignId }).first('holdKind');
    if (c?.holdKind === 'suspected_fraud') return { reason: 'campaign_held_for_fraud' };
    return null;
  }

  /** Issue one card's reward. → { rewardId, issued } | { skipped } | { held }. Safe to call any number of times. */
  async function issueEnrolment(enrolmentId, { actor = null, runId = null } = {}) {
    return db.transaction(async (trx) => {
      const at = now();
      const completion = plain(await trx('LoyaltyCompletion').where({ enrolmentId }).forUpdate().first());
      if (!completion || completion.status !== 'pending_issuance') return { enrolmentId, skipped: completion ? `completion_${completion.status}` : 'no_completion' };
      const reward = plain(await trx('LoyaltyReward').where({ id: completion.rewardId }).forUpdate().first());
      if (!reward || reward.status !== 'reserved') return { enrolmentId, skipped: reward ? `reward_${reward.status}` : 'no_reward' };
      const hold = await holdsFor(trx, completion, reward);
      if (hold) return { enrolmentId, rewardId: reward.id, held: hold.reason };
      const terms = plain(await trx('LoyaltyCampaignTerms').where({ id: completion.termsId }).first());
      if (!terms) return { enrolmentId, skipped: 'terms_missing' };
      // Issued while redemption is unavailable: the interruption opens now, so the validity clock is protected (D-R49).
      await recordRedeemSwitch(trx, at, 'issuance');
      const expiresAt = new Date(+at + Number(terms.rewardValidityDays) * DAY_MS);
      const snapshot = {
        termsId: terms.id, termsVersion: terms.version, campaignName: terms.name, rewardName: terms.rewardName,
        rewardDescription: terms.rewardDescription, rewardImageUrl: terms.rewardImageUrl ?? null, rewardType: terms.rewardType ?? null,
        rewardValidityDays: terms.rewardValidityDays, stampsRequired: terms.stampsRequired, terms: terms.terms ?? null,
      };
      const n = await trx('LoyaltyReward').where({ id: reward.id, status: 'reserved', version: reward.version })
        .update({ status: 'issued', issuedAt: at, expiresAt, rewardSnapshot: JSON.stringify(snapshot), version: reward.version + 1, updatedAt: at });
      if (!n) return { enrolmentId, skipped: 'reward_changed' };
      await trx('LoyaltyCompletion').where({ enrolmentId, status: 'pending_issuance', version: completion.version })
        .update({ status: 'issued', issuedAt: at, version: completion.version + 1, updatedAt: at });
      const c = { gymId: reward.gymId, campaignId: reward.campaignId };
      await event(trx, { at, entityType: 'completion', entityId: enrolmentId, ...c, from: 'pending_issuance', to: 'issued', actor, reason: 'reward issued', data: { rewardId: reward.id, runId } });
      await event(trx, { at, entityType: 'reward', entityId: reward.id, ...c, from: 'reserved', to: 'issued', actor, reason: 'card completed',
        data: { expiresAt: expiresAt.toISOString(), validityDays: terms.rewardValidityDays, completedAt: iso(completion.completedAt), runId } });
      await notice(trx, { at, kind: 'reward_issued', reward: { ...reward, status: 'issued' }, data: { expiresAt: expiresAt.toISOString() } });
      return { enrolmentId, rewardId: reward.id, issued: true, expiresAt: expiresAt.toISOString() };
    });
  }

  /**
   * Process every completed card waiting for its reward (oldest first), including cards completed before M6 (A1). Walks
   * all of them in pages of `limit` with a durable cursor; at most `maxRecords` per run, the next run continues.
   * Each card is its own transaction; a failure is counted and the run moves on.
   */
  async function issuePending({ actor = null, runId = newId('lis'), limit = 500, maxRecords = 5000 } = {}) {
    if (!flags().issuance) return fail('issuance_disabled', 409);
    const at = now();
    await db.transaction(trx => recordRedeemSwitch(trx, at, 'issuance_run'));
    const out = { runId, issued: [], held: [], skipped: [], failed: [] };
    const page = keysetPage(() => db('LoyaltyCompletion').where({ status: 'pending_issuance' }), 'completedAt', 'enrolmentId', ['enrolmentId', 'completedAt']);
    const w = await walk({ processor: 'issuance', runId, at, pageSize: limit, maxRecords, page, handle: async ({ enrolmentId: id }) => {
      try {
        await hooks.beforeIssue?.(id);
        const r = await issueEnrolment(id, { actor, runId });
        if (r.issued) out.issued.push(r.rewardId); else if (r.held) out.held.push({ rewardId: r.rewardId, reason: r.held }); else out.skipped.push({ enrolmentId: id, reason: r.skipped });
      } catch (err) {
        if (err?.fatal) throw err;
        log.warn?.('[loyalty] issuance failed for one card; it is retried next run:', err?.message);
        out.failed.push({ enrolmentId: id, error: 'issuance_failed' });
      }
    } });
    out.counts = { examined: w.examined, issued: out.issued.length, held: out.held.length, skipped: out.skipped.length, failed: out.failed.length };
    out.complete = w.complete;
    return out;
  }

  /** Stamp-processor hook: issue straight after a card completes. Never throws (the check-in already happened). */
  async function afterCompletion(enrolmentIds) {
    if (!flags().issuance) return [];
    const out = [];
    for (const id of enrolmentIds) {
      try { out.push(await issueEnrolment(id)); } catch (err) { log.warn?.('[loyalty] immediate issuance failed; the issuance run retries it:', err?.message); }
    }
    return out;
  }

  // ── Member: rewards and codes ──────────────────────────────────────────────
  async function rewardView(q, reward, at) {
    const p = await protection(q, reward, at);
    const snap = typeof reward.rewardSnapshot === 'string' ? JSON.parse(reward.rewardSnapshot) : (reward.rewardSnapshot ?? {});
    const gym = await q('Gym').where({ id: reward.gymId }).first('id', 'name');
    const history = (await q('LoyaltyRedemption').where({ rewardId: reward.id }).orderBy('confirmedAt'))
      .map(d => ({ reference: d.reference, confirmedAt: iso(d.confirmedAt), status: d.status, correctedAt: iso(d.correctedAt) }));
    const redeemOn = Boolean(flags().redeem);
    let state = reward.status;
    if (reward.status === 'issued' && p.expired) state = 'expired';
    else if (reward.status === 'issued' && p.held) state = 'being_checked';
    else if (reward.status === 'issued' && (p.paused || !redeemOn)) state = 'paused';
    // A4: read-only history stays visible while redemption is off; only codes, validation and confirmation stop.
    let unavailable = null;
    if (reward.status === 'issued' && state === 'paused') unavailable = redeemOn ? 'redemption_paused' : 'redemption_temporarily_unavailable';
    else if (reward.status === 'issued' && state === 'being_checked') unavailable = 'reward_held';
    // D-R62: the gym could not hand the reward over recently; the reward is untouched and still valid.
    // D-R68: the notice is a display window; the incident itself stays (history) until redeemed or resolved by FitFlex.
    const incidents = (await q('LoyaltyFulfilmentException as x').leftJoin('LoyaltyFulfilmentResolution as r', 'r.exceptionId', 'x.id')
      .leftJoin('Gym as g', 'g.id', 'x.gymId').where('x.rewardId', reward.id).whereNull('x.duplicateOf').orderBy('x.at', 'desc').limit(20)
      .select('x.id', 'x.at', 'x.reason', 'x.gymId', 'g.name as gymName', 'r.resolution', 'r.at as resolvedAt'))
      .map(x => ({ at: iso(x.at), reason: x.reason, gym: { id: x.gymId, name: x.gymName ?? null }, resolved: x.resolution != null,
        resolution: x.resolution ?? null, resolvedAt: iso(x.resolvedAt) }));
    let fulfilmentIssue = null;
    if (reward.status === 'issued' && incidents.length && !incidents[0].resolved && +new Date(incidents[0].at) > +at - fset().noticeHours * 3_600_000) {
      const told = await q('LoyaltyEvent').where({ entityType: 'reward', entityId: reward.id, reason: 'member_reported_unavailable' })
        .where('at', '>=', new Date(incidents[0].at)).orderBy('at', 'desc').first('at');
      fulfilmentIssue = { at: incidents[0].at, reason: incidents[0].reason, gym: incidents[0].gym, protectedUntil: iso(p.expiresAt),
        underReview: Boolean(p.investigating), memberReportedAt: iso(told?.at) };
    }
    // The member can tell FitFlex while the latest incident is unresolved (after the notice window too).
    const openIncident = reward.status === 'issued' && incidents.length && !incidents[0].resolved;
    const lastFloor = (p.floorsApplied || []).filter(f => !f.longer).at(-1);
    return {
      fulfilmentIssue,
      fulfilmentHistory: incidents,
      canReportUnavailable: Boolean(openIncident),
      // D-R67: the expiry was moved later because the gym could not hand the reward over; the original is kept.
      expiryAdjustment: lastFloor ? { reason: 'reward_unavailable_at_gym', originalExpiresAt: iso(reward.originalExpiresAt ?? null), incidentAt: iso(lastFloor.at) } : null,
      id: reward.id, campaignId: reward.campaignId, gym: gym ? { id: gym.id, name: gym.name } : { id: reward.gymId, name: null },
      rewardName: snap.rewardName ?? null, rewardDescription: snap.rewardDescription ?? null, rewardImageUrl: snap.rewardImageUrl ?? null,
      status: reward.status, state, issuedAt: iso(reward.issuedAt), expiresAt: iso(p.expiresAt ?? reward.expiresAt), expiryProtected: p.open || p.applied.length > 0,
      redeemedAt: iso(reward.redeemedAt), reference: history.find(h => h.status === 'effective')?.reference ?? null, history,
      redemption: { available: reward.status === 'issued' && state === 'issued' && redeemOn, unavailableReason: unavailable },
    };
  }

  /** The member's issued, redeemed, expired and voided rewards (persistent history, F-M6-4). */
  async function myRewards({ actor }) {
    const at = now();
    const rows = (await db('LoyaltyReward').where({ userId: actor.id }).whereNotNull('issuedAt').orderBy('issuedAt', 'desc').limit(100)).map(plain);
    const rewards = [];
    for (const r of rows) rewards.push(await rewardView(db, r, at));
    return { rewards };
  }

  async function myReward({ actor, rewardId }) {
    const r = plain(await db('LoyaltyReward').where({ id: rewardId, userId: actor.id }).whereNotNull('issuedAt').first());
    if (!r) return fail('reward_not_found', 404);
    return { reward: await rewardView(db, r, now()) };
  }

  const refusal = (reward, p) => {
    if (reward.status === 'redeemed') return fail('already_redeemed', 409);
    if (reward.status === 'under_review' || p.held) return fail('reward_held', 409);
    if (reward.status === 'expired' || p.expired) return fail('reward_expired', 409);
    if (reward.status !== 'issued') return fail('reward_not_available', 409, { rewardStatus: reward.status });
    if (p.paused) return fail('redemption_paused', 409);
    return null;
  };

  /** Make (or remake) the member's code. The previous one stops working at once. Plain values are returned once. */
  async function createCredential({ actor, rewardId }) {
    if (!checkRedemptionConfig(env).ok) return fail('redemption_not_configured', 503);
    const s = settings();
    const at = now();
    const reward = plain(await db('LoyaltyReward').where({ id: rewardId, userId: actor.id }).first());
    if (!reward || !reward.issuedAt) return fail('reward_not_found', 404);
    const refused = refusal(reward, await protection(db, reward, at));
    if (refused) return refused;
    const recent = Number((await db('LoyaltyRedemptionCredential').where({ rewardId }).where('issuedAt', '>', new Date(+at - 3_600_000)).count({ n: '*' }))[0].n);
    if (recent >= s.credentialsPerHour) return fail('rate_limited', 429);
    const h = codeHasher(env);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const token = `${R.REWARD_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const id = newId('lrc');
      const expiresAt = new Date(+at + s.codeTtlMinutes * 60_000);
      try {
        await db.transaction(async (trx) => {
          const locked = plain(await trx('LoyaltyReward').where({ id: rewardId }).forUpdate().first());
          if (locked.status !== 'issued') { const e = new Error('state'); e.refusal = refusal(locked, { held: false, paused: false, expired: false }); throw e; }
          await trx('LoyaltyRedemptionCredential').where({ rewardId, status: 'active' }).update({ status: 'superseded', endedAt: at, supersededBy: id, updatedAt: at });
          await trx('LoyaltyRedemptionCredential').insert({ id, rewardId, gymId: reward.gymId, userId: reward.userId, tokenHash: h.tokenHash(h.currentId, token),
            codeHash: h.codeHash(h.currentId, reward.gymId, code), codeKeyId: h.currentId, issuedAt: at, expiresAt, createdAt: at, updatedAt: at });
          await event(trx, { at, entityType: 'credential', entityId: id, gymId: reward.gymId, campaignId: reward.campaignId, to: 'active', actor, reason: 'code created',
            data: { rewardId, expiresAt: expiresAt.toISOString(), keyId: h.currentId } });
        });
        return { credential: { id, token, code, expiresAt: expiresAt.toISOString(), ttlSeconds: s.codeTtlMinutes * 60 } };
      } catch (err) {
        if (err.refusal) return err.refusal;
        if (isUnique(err, 'loyaltycredential_gym_code_uq') || isUnique(err, 'loyaltycredential_one_active_uq') || isUnique(err, 'tokenhash')) continue;
        throw err;
      }
    }
    return fail('loyalty_unavailable', 503);
  }

  // ── Partner: validate, confirm, recent ─────────────────────────────────────
  /** Who is acting, re-read from the database (a removed permission or gym counts at once). */
  async function operator(q, actorId, gymId) {
    const u = plain(await q('User').where({ id: actorId }).first('id', 'userType', 'accountStatus', 'aclPermissions', 'gymId', 'gymIds', 'displayName'));
    if (!u || u.accountStatus !== 'active') return null;
    const gyms = Array.isArray(u.gymIds) && u.gymIds.length ? u.gymIds : (u.gymId ? [u.gymId] : []);
    // D-R119: redemption follows the redeem permission alone (owner, or staff holding loyalty_redeem). loyalty_manage
    // neither grants it nor takes it away: staff holding both scopes redeem as 'staff'.
    const access = R.gymLoyaltyAccess(u);
    const role = access.redeem && gyms.includes(gymId) ? (access.role === 'owner' ? 'owner' : 'staff') : null;
    return role ? { id: u.id, role, displayName: u.displayName } : null;
  }

  async function attempt(q, { rewardId = null, gymId, staffId, outcome, idempotencyKey = null, at }) {
    await q('LoyaltyRedemptionAttempt').insert({ id: newId('lra'), rewardId, gymId, staffId, outcome, idempotencyKey, at });
  }

  async function blocked(q, { gymId, staffId, at }) {
    const s = settings();
    const since = new Date(+at - s.failureWindowMinutes * 60_000);
    const count = async where => Number((await q('LoyaltyRedemptionAttempt').where(where).whereIn('outcome', FAILURES).where('at', '>', since).count({ n: '*' }))[0].n);
    if (await count({ gymId, staffId }) >= s.staffFailureLimit) return true;
    return (await count({ gymId })) >= s.gymFailureLimit;
  }

  /** Check a code at the counter. Consumes nothing. Never says whether a code exists at another gym. */
  async function validate({ actor, gymId, body }) {
    if (!checkRedemptionConfig(env).ok) return fail('redemption_not_configured', 503);
    const at = now();
    const who = await operator(db, actor.id, gymId);
    if (!who) return fail('not_allowed', 403);
    if (await blocked(db, { gymId, staffId: who.id, at })) {
      await attempt(db, { gymId, staffId: who.id, outcome: 'rate_limited', at });
      return fail('rate_limited', 429);
    }
    const input = R.parseRedemptionInput(body);
    if (input.error) {
      const outcome = input.error === 'not_a_reward_code' ? 'not_a_reward_code' : 'invalid_code';
      await attempt(db, { gymId, staffId: who.id, outcome, at });
      return fail(input.error, 422);
    }
    const h = codeHasher(env);
    const cred = plain(input.kind === 'token'
      ? await db('LoyaltyRedemptionCredential').whereIn('tokenHash', h.allTokenHashes(input.value)).first()
      : await db('LoyaltyRedemptionCredential').where({ gymId, status: 'active' }).whereIn('codeHash', h.allCodeHashes(gymId, input.value)).first());
    if (!cred) { await attempt(db, { gymId, staffId: who.id, outcome: 'invalid_code', at }); return fail('invalid_code', 422); }
    const s = settings();
    if (cred.gymId !== gymId) {
      // Counts against that code; the answer is the same as for a code that does not exist (D-R32).
      await db.transaction(async (trx) => {
        const [row] = await trx('LoyaltyRedemptionCredential').where({ id: cred.id, status: 'active' }).increment('failedAttempts', 1).returning(['failedAttempts']);
        if (row && row.failedAttempts >= s.maxCodeAttempts) await trx('LoyaltyRedemptionCredential').where({ id: cred.id, status: 'active' }).update({ status: 'locked', endedAt: at, updatedAt: at });
        await attempt(trx, { rewardId: cred.rewardId, gymId, staffId: who.id, outcome: 'wrong_gym', at });
      });
      return fail('invalid_code', 422);
    }
    const reward = plain(await db('LoyaltyReward').where({ id: cred.rewardId }).first());
    if (cred.status === 'consumed' || reward.status === 'redeemed') {
      await attempt(db, { rewardId: reward.id, gymId, staffId: who.id, outcome: 'already_redeemed', at });
      return fail('already_redeemed', 409, await redeemedSummary(db, reward));
    }
    if (cred.status === 'locked') { await attempt(db, { rewardId: reward.id, gymId, staffId: who.id, outcome: 'locked', at }); return fail('code_locked', 409); }
    if (cred.status !== 'active' || +new Date(cred.expiresAt) <= +at) {
      await attempt(db, { rewardId: reward.id, gymId, staffId: who.id, outcome: 'expired_code', at });
      return fail('code_expired', 409);
    }
    const p = await protection(db, reward, at);
    const refused = refusal(reward, p);
    if (refused) {
      const outcome = { reward_held: 'held', redemption_paused: 'paused', reward_expired: 'expired_reward', already_redeemed: 'already_redeemed' }[refused.error] ?? 'not_issued';
      await attempt(db, { rewardId: reward.id, gymId, staffId: who.id, outcome, at });
      return refused;
    }
    const validationId = newId('lrv');
    const expiresAt = new Date(+at + s.validationTtlSeconds * 1000);
    await db.transaction(async (trx) => {
      await trx('LoyaltyRedemptionValidation').insert({ id: validationId, rewardId: reward.id, credentialId: cred.id, gymId, staffId: who.id, staffRole: who.role,
        validatedAt: at, expiresAt, createdAt: at });
      await attempt(trx, { rewardId: reward.id, gymId, staffId: who.id, outcome: 'validated', at });
    });
    return { validation: { id: validationId, expiresAt: expiresAt.toISOString(), ttlSeconds: Math.round((+expiresAt - +at) / 1000), ...(await staffView(db, reward, p)) } };
  }

  /** F-M6-3: what staff may see. No photo, phone, email, price, attendance or health data. */
  async function staffView(q, reward, p) {
    const snap = typeof reward.rewardSnapshot === 'string' ? JSON.parse(reward.rewardSnapshot) : (reward.rewardSnapshot ?? {});
    const member = await q('User').where({ id: reward.userId }).first('displayName');
    const gym = await q('Gym').where({ id: reward.gymId }).first('name');
    return {
      reward: { id: reward.id, name: snap.rewardName ?? null, description: snap.rewardDescription ?? null, imageUrl: snap.rewardImageUrl ?? null,
        validUntil: iso(p?.expiresAt ?? reward.expiresAt), issuingGym: gym?.name ?? null, issuingGymId: reward.gymId, status: reward.status, campaignName: snap.campaignName ?? null,
        conditions: snap.terms ?? null },
      member: { displayName: R.memberDisplayName(member?.displayName) },
    };
  }

  async function redeemedSummary(q, reward) {
    const d = await q('LoyaltyRedemption').where({ rewardId: reward.id, status: 'effective' }).first('reference', 'confirmedAt');
    return d ? { reference: d.reference, redeemedAt: iso(d.confirmedAt) } : {};
  }

  function answerOf(d, view, idempotent = false) {
    return { redemption: { reference: d.reference, confirmedAt: iso(d.confirmedAt), status: d.status, correctionWindowEndsAt: iso(d.correctionWindowEndsAt), ...view }, ...(idempotent ? { idempotent: true } : {}) };
  }

  /** Give the reward. One transaction; re-checks everything; safe to retry with the same key or validation. */
  async function confirm({ actor, gymId, body }) {
    if (!checkRedemptionConfig(env).ok) return fail('redemption_not_configured', 503);
    const key = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    const validationId = typeof body?.validationId === 'string' ? body.validationId.trim() : '';
    if (!/^[\w.:-]{8,100}$/.test(key)) return fail('validation_failed', 422, { fields: { idempotencyKey: 'required (8–100 characters)' } });
    if (!validationId) return fail('validation_failed', 422, { fields: { validationId: 'required' } });

    const replay = async (d) => {
      if (d.gymId !== gymId || d.validationId !== validationId) return fail('idempotency_conflict', 409);
      const reward = plain(await db('LoyaltyReward').where({ id: d.rewardId }).first());
      return answerOf(d, await staffView(db, reward, null), true);
    };
    const prior = plain(await db('LoyaltyRedemption').where({ idempotencyKey: key }).first());
    if (prior) return replay(prior);

    const s = settings();
    try {
      return await db.transaction(async (trx) => {
        const at = now();
        const v = plain(await trx('LoyaltyRedemptionValidation').where({ id: validationId }).forUpdate().first());
        if (!v || v.gymId !== gymId) return fail('validation_not_found', 404);
        if (v.consumedAt) {
          const done = plain(await trx('LoyaltyRedemption').where({ validationId }).first());
          if (done) return answerOf(done, await staffView(trx, plain(await trx('LoyaltyReward').where({ id: done.rewardId }).first()), null), true);
        }
        const who = await operator(trx, actor.id, gymId);
        if (!who || who.id !== v.staffId) {
          await attempt(trx, { rewardId: v.rewardId, gymId, staffId: actor.id, outcome: 'not_allowed', at });
          return fail('not_allowed', 403);
        }
        if (v.endedAt) return fail('validation_ended', 409, { endReason: v.endReason });
        if (+new Date(v.expiresAt) <= +at) { await attempt(trx, { rewardId: v.rewardId, gymId, staffId: who.id, outcome: 'validation_expired', at }); return fail('validation_expired', 409); }
        const reward = plain(await trx('LoyaltyReward').where({ id: v.rewardId }).forUpdate().first());
        const cred = plain(await trx('LoyaltyRedemptionCredential').where({ id: v.credentialId }).forUpdate().first());
        if (reward.gymId !== gymId) return fail('not_allowed', 403);
        if (reward.status === 'redeemed') {
          await attempt(trx, { rewardId: reward.id, gymId, staffId: who.id, outcome: 'already_redeemed', at });
          return fail('already_redeemed', 409, await redeemedSummary(trx, reward));
        }
        if (cred.status !== 'active' || +new Date(cred.expiresAt) <= +at) {
          await attempt(trx, { rewardId: reward.id, gymId, staffId: who.id, outcome: 'expired_code', at });
          return fail('code_expired', 409);
        }
        const p = await protection(trx, reward, at);
        const refused = refusal(reward, p);
        if (refused) {
          const outcome = { reward_held: 'held', redemption_paused: 'paused', reward_expired: 'expired_reward' }[refused.error] ?? 'not_issued';
          await attempt(trx, { rewardId: reward.id, gymId, staffId: who.id, outcome, at });
          return refused;
        }
        const snap = typeof reward.rewardSnapshot === 'string' ? JSON.parse(reward.rewardSnapshot) : (reward.rewardSnapshot ?? {});
        let d = null;
        for (let i = 0; i < 8 && !d; i += 1) {
          const row = { id: newId('lrd'), rewardId: reward.id, credentialId: cred.id, validationId, campaignId: reward.campaignId, gymId, userId: reward.userId,
            confirmedBy: who.id, confirmedRole: who.role, reference: R.referenceFrom(randomBytes(6)), idempotencyKey: key, rewardSnapshot: JSON.stringify(snap),
            confirmedAt: at, correctionWindowEndsAt: new Date(+at + s.correctionWindowMinutes * 60_000), createdAt: at, updatedAt: at };
          await trx.raw('SAVEPOINT ffr_ref');
          try { await trx('LoyaltyRedemption').insert(row); d = row; await trx.raw('RELEASE SAVEPOINT ffr_ref'); } catch (err) {
            await trx.raw('ROLLBACK TO SAVEPOINT ffr_ref');
            if (isUnique(err, 'reference')) continue;
            throw err;
          }
        }
        if (!d) throw new Error('could not allocate a reference');
        await trx('LoyaltyReward').where({ id: reward.id, status: 'issued', version: reward.version })
          .update({ status: 'redeemed', redeemedAt: at, redeemedBy: who.id, version: reward.version + 1, updatedAt: at });
        await trx('LoyaltyRedemptionCredential').where({ id: cred.id, status: 'active' }).update({ status: 'consumed', endedAt: at, updatedAt: at });
        await trx('LoyaltyRedemptionValidation').where({ id: validationId }).update({ consumedAt: at });
        await attempt(trx, { rewardId: reward.id, gymId, staffId: who.id, outcome: 'redeemed', idempotencyKey: `confirm:${key}`, at });
        // D-R68: the reward was physically given, so its outstanding unavailability incidents are resolved.
        const outstanding = await trx('LoyaltyFulfilmentException as x').leftJoin('LoyaltyFulfilmentResolution as r', 'r.exceptionId', 'x.id')
          .where('x.rewardId', reward.id).whereNull('x.duplicateOf').whereNull('r.id').select('x.id');
        for (const o of outstanding) {
          await trx('LoyaltyFulfilmentResolution').insert({ id: newId('lfr'), exceptionId: o.id, resolution: 'redeemed', resolvedBy: who.id, redemptionId: d.id, at });
        }
        const c = { gymId, campaignId: reward.campaignId };
        await event(trx, { at, entityType: 'reward', entityId: reward.id, ...c, from: 'issued', to: 'redeemed', actor: { ...actor, id: who.id, role: who.role }, reason: 'reward given',
          data: { reference: d.reference, redemptionId: d.id } });
        await event(trx, { at, entityType: 'redemption', entityId: d.id, ...c, to: 'effective', actor: { ...actor, id: who.id, role: who.role }, reason: 'reward given', data: { reference: d.reference, rewardId: reward.id } });
        await audit(trx, { at, actor: { id: who.id }, action: 'loyalty.reward_redeemed', target: reward.id, before: { status: 'issued' },
          after: { status: 'redeemed', reference: d.reference, gymId, role: who.role, requestId: actor.requestId ?? null } });
        await notice(trx, { at, kind: 'reward_redeemed', reward: { ...reward, status: 'redeemed' }, data: { reference: d.reference } });
        return answerOf({ ...d, status: 'effective' }, await staffView(trx, { ...reward, status: 'redeemed' }, p));
      });
    } catch (err) {
      // Two people confirming at once: the loser sees the winner's result, never a second fulfilment.
      if (isUnique(err, 'loyaltyredemption_one_effective_uq') || isUnique(err, 'validationid') || isUnique(err, 'idempotencykey')) {
        const again = plain(await db('LoyaltyRedemption').where({ idempotencyKey: key }).first());
        if (again) return replay(again);
        return fail('already_redeemed', 409);
      }
      throw err;
    }
  }

  /** Recent redemptions at the gym (D-R48). Member shown as first name + initial only. */
  async function recent({ actor, gymId, query = {} }) {
    const who = await operator(db, actor.id, gymId);
    if (!who) return fail('not_allowed', 403);
    const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 50, 1), 100);
    // D-R72: exact reference search and EAT from/to dates, on the server over this gym's whole history.
    const f = R.parseRedemptionHistoryFilters(query);
    if (f.error) return fail('validation_failed', 422, { fields: f.fields });
    // Keyset paging (M6d): ?before=<confirmedAt ISO>|<reference> from the previous page's nextBefore.
    let base = db('LoyaltyRedemption as d').leftJoin('User as u', 'u.id', 'd.userId').leftJoin('User as s', 's.id', 'd.confirmedBy').where('d.gymId', gymId);
    if (f.reference) base = base.where('d.reference', f.reference);
    if (f.fromAt) base = base.where('d.confirmedAt', '>=', f.fromAt);
    if (f.toBefore) base = base.where('d.confirmedAt', '<', f.toBefore);
    const [bAt, bRef] = typeof query.before === 'string' ? query.before.split('|') : [];
    if (bAt && bRef && !Number.isNaN(Date.parse(bAt))) {
      base = base.where(w => w.where('d.confirmedAt', '<', new Date(bAt)).orWhere(x => x.where('d.confirmedAt', '=', new Date(bAt)).where('d.reference', '<', bRef)));
    }
    if (query.status === 'effective' || query.status === 'corrected') base = base.where('d.status', query.status);
    const rows = (await base.orderBy([{ column: 'd.confirmedAt', order: 'desc' }, { column: 'd.reference', order: 'desc' }]).limit(limit + 1)
      .select('d.reference', 'd.confirmedAt', 'd.status', 'd.correctedAt', 'd.confirmedRole', 'd.rewardSnapshot', 'd.correctionWindowEndsAt', 'u.displayName as member', 's.displayName as staff')).map(plain);
    const more = rows.length > limit;
    if (more) rows.pop();
    const last = rows[rows.length - 1];
    return {
      nextBefore: more && last ? `${iso(last.confirmedAt)}|${last.reference}` : null,
      redemptions: rows.map(r => {
        const snap = typeof r.rewardSnapshot === 'string' ? JSON.parse(r.rewardSnapshot) : (r.rewardSnapshot ?? {});
        return { reference: r.reference, confirmedAt: iso(r.confirmedAt), status: r.status, correctedAt: iso(r.correctedAt), rewardName: snap.rewardName ?? null,
          member: R.memberDisplayName(r.member), confirmedBy: R.memberDisplayName(r.staff), confirmedRole: r.confirmedRole, correctionWindowEndsAt: iso(r.correctionWindowEndsAt) };
      }),
    };
  }

  /**
   * D-R75: what happened to a confirmation, without changing anything. Never creates, consumes, ends or records.
   * Only the person who checked the code (or the gym owner) may ask; anyone else gets 404 like an unknown id.
   * outcome: confirmed | processing | not_recorded | validation_expired | refused; a removed permission → 403 not_allowed.
   */
  async function confirmationStatus({ actor, gymId, validationId }) {
    const who = await operator(db, actor.id, gymId);
    if (!who) return fail('not_allowed', 403);
    const id = typeof validationId === 'string' ? validationId.trim() : '';
    const v = id ? plain(await db('LoyaltyRedemptionValidation').where({ id }).first()) : null;
    if (!v || v.gymId !== gymId || (who.role !== 'owner' && who.id !== v.staffId)) return fail('validation_not_found', 404);
    const at = now();
    const done = plain(await db('LoyaltyRedemption').where({ validationId: id }).first());
    if (done) {
      const reward = plain(await db('LoyaltyReward').where({ id: done.rewardId }).first());
      return { outcome: 'confirmed', checkedAt: iso(at), ...answerOf(done, await staffView(db, reward, null)) };
    }
    // A confirmation still running holds this row (FOR UPDATE). FOR SHARE NOWAIT fails at once in that case and otherwise
    // takes a share lock for an instant; nothing is written and the transaction ends immediately.
    let busy = false;
    try {
      await db.transaction(async (trx) => {
        await trx('LoyaltyRedemptionValidation').where({ id }).forShare().noWait().first('id');
      });
    } catch (err) {
      if (err?.code === '55P03') busy = true; else throw err;
    }
    if (busy) return { outcome: 'processing', checkedAt: iso(at), validation: { id } };
    const again = plain(await db('LoyaltyRedemption').where({ validationId: id }).first());
    if (again) {
      const reward = plain(await db('LoyaltyReward').where({ id: again.rewardId }).first());
      return { outcome: 'confirmed', checkedAt: iso(at), ...answerOf(again, await staffView(db, reward, null)) };
    }
    const base = { checkedAt: iso(at), validation: { id, expiresAt: iso(v.expiresAt), endedAt: iso(v.endedAt), endReason: v.endReason ?? null } };
    if (v.endedAt) return { outcome: 'refused', reason: 'validation_ended', ...base };
    const reward = plain(await db('LoyaltyReward').where({ id: v.rewardId }).first());
    if (reward.status === 'redeemed') return { outcome: 'refused', reason: 'already_redeemed', ...base };
    if (+new Date(v.expiresAt) <= +at) return { outcome: 'validation_expired', ...base };
    const cred = plain(await db('LoyaltyRedemptionCredential').where({ id: v.credentialId }).first('status', 'expiresAt'));
    if (!cred || cred.status !== 'active' || +new Date(cred.expiresAt) <= +at) return { outcome: 'refused', reason: 'code_expired', ...base };
    const refused = refusal(reward, await protection(db, reward, at));
    if (refused) return { outcome: 'refused', reason: refused.error, ...base };
    return { outcome: 'not_recorded', ...base };
  }

  // ── Counter outcomes without a handover (D-R62) ───────────────────────────
  /** Loads a validation of this gym for ending; the answer for an ended or consumed one is stable (safe to retry). */
  async function endable(trx, { actor, gymId, validationId }) {
    const who = await operator(trx, actor.id, gymId);
    if (!who) return { out: fail('not_allowed', 403) };
    const v = plain(await trx('LoyaltyRedemptionValidation').where({ id: validationId }).forUpdate().first());
    if (!v || v.gymId !== gymId) return { out: fail('validation_not_found', 404) };
    if (v.consumedAt) {
      const reward = plain(await trx('LoyaltyReward').where({ id: v.rewardId }).first());
      return { out: fail('already_redeemed', 409, await redeemedSummary(trx, reward)) };
    }
    return { who, v };
  }

  const endedView = v => ({ validation: { id: v.id, endedAt: iso(v.endedAt), endReason: v.endReason } });

  /** Staff cancel a validation: nothing is given, nothing is consumed; the member's code works until its own end. */
  async function cancelValidation({ actor, gymId, validationId }) {
    return db.transaction(async (trx) => {
      const at = now();
      const { out, who, v } = await endable(trx, { actor, gymId, validationId });
      if (out) return out;
      if (v.endedAt) return { ...endedView(v), idempotent: true };
      await trx('LoyaltyRedemptionValidation').where({ id: v.id }).whereNull('endedAt').whereNull('consumedAt')
        .update({ endedAt: at, endReason: 'cancelled', endedBy: who.id });
      await attempt(trx, { rewardId: v.rewardId, gymId, staffId: who.id, outcome: 'cancelled', at });
      return endedView({ ...v, endedAt: at, endReason: 'cancelled' });
    });
  }

  /**
   * D-R62: the reward is not physically available. Ends the validation and records one fulfilment exception (structured
   * reason, who, role). The reward stays issued, the code is not consumed, inventory is untouched, nothing is compensated.
   * One exception per validation; a second report for the same reward at the same gym within the notice window returns the
   * first one instead of recording another incident.
   */
  async function reportUnavailable({ actor, gymId, validationId, body }) {
    const reason = typeof body?.reason === 'string' ? body.reason : '';
    const note = typeof body?.note === 'string' ? body.note.trim() : '';
    if (!R.FULFILMENT_REASONS.includes(reason)) return fail('validation_failed', 422, { fields: { reason: `one of ${R.FULFILMENT_REASONS.join(', ')}` } });
    if (note.length > 500) return fail('validation_failed', 422, { fields: { note: 'at most 500 characters' } });
    if (reason === 'other' && note.length < 3) return fail('validation_failed', 422, { fields: { note: 'required for other (3–500 characters)' } });
    return db.transaction(async (trx) => {
      const at = now();
      const { out, who, v } = await endable(trx, { actor, gymId, validationId });
      if (out) return out;
      const view = x => ({ exception: { id: x.id, reason: x.reason, at: iso(x.at) }, ...endedView({ ...v, endedAt: v.endedAt ?? at, endReason: v.endReason ?? 'reward_unavailable' }) });
      const mine = plain(await trx('LoyaltyFulfilmentException').where({ validationId: v.id }).first());
      if (mine) return { ...view(mine), idempotent: true, ...(mine.duplicateOf ? { alreadyReported: true } : {}) };
      if (v.endedAt) return fail('validation_ended', 409, { endReason: v.endReason });
      const fs = fset();
      // D-R68: one distinct incident per reward and gym in a rolling window; later reports are kept, linked to it.
      const since = new Date(+at - fs.duplicateHours * 3_600_000);
      const recent = plain(await trx('LoyaltyFulfilmentException').where({ rewardId: v.rewardId, gymId }).whereNull('duplicateOf')
        .where('at', '>', since).orderBy('at', 'desc').first());
      await trx('LoyaltyRedemptionValidation').where({ id: v.id }).whereNull('endedAt').whereNull('consumedAt')
        .update({ endedAt: at, endReason: 'reward_unavailable', endedBy: who.id });
      const reward = plain(await trx('LoyaltyReward').where({ id: v.rewardId }).forUpdate().first());
      const row = { id: newId('lfx'), validationId: v.id, rewardId: v.rewardId, campaignId: reward.campaignId, gymId, reportedBy: who.id, reportedRole: who.role,
        reason, note: note || null, validatedAt: v.validatedAt, at, duplicateOf: recent?.id ?? null };
      await trx('LoyaltyFulfilmentException').insert(row);
      await attempt(trx, { rewardId: v.rewardId, gymId, staffId: who.id, outcome: 'unavailable', at });
      if (recent) {
        // Audited, but no second incident, no second expiry adjustment and no second notice.
        await audit(trx, { at, actor: { id: who.id }, action: 'loyalty.reward_unavailable_repeat', target: v.rewardId, before: null,
          after: { duplicateOf: recent.id, reason, gymId, role: who.role, validationId: v.id, requestId: actor.requestId ?? null } });
        return { ...view(recent), idempotent: true, alreadyReported: true };
      }
      await audit(trx, { at, actor: { id: who.id }, action: 'loyalty.reward_unavailable_at_counter', target: v.rewardId, before: { status: reward.status },
        after: { status: reward.status, reason, gymId, role: who.role, validationId: v.id, requestId: actor.requestId ?? null } });
      await event(trx, { at, entityType: 'reward', entityId: reward.id, gymId, campaignId: reward.campaignId, from: reward.status, to: reward.status,
        actor: { ...actor, id: who.id, role: who.role }, reason: 'reward_unavailable_at_counter', data: { exceptionId: row.id, reason } });
      const protectedExpiry = await protectAfterIncident(trx, { reward, row, at });
      const signals = await evaluateSignals(trx, { reward, gymId, at, fs });
      await notice(trx, { at, kind: 'reward_unavailable', reward, data: { exceptionId: row.id, gymId, expiresAt: protectedExpiry.expiresAt } });
      return { ...view(row), protectedExpiry, signals };
    });
  }

  /**
   * D-R67/D-R68: the member tells FitFlex the reward is still not available after the gym reported it. One report per
   * open incident; it raises a high-priority reward investigation. Nothing about the reward changes here.
   */
  async function memberReportUnavailable({ actor, rewardId, body = {} }) {
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > 500) return fail('validation_failed', 422, { fields: { note: 'at most 500 characters' } });
    return db.transaction(async (trx) => {
      const at = now();
      const reward = plain(await trx('LoyaltyReward').where({ id: rewardId, userId: actor.id }).forUpdate().first());
      if (!reward) return fail('reward_not_found', 404);
      if (reward.status !== 'issued') return fail('no_open_incident', 409);
      const x = plain(await trx('LoyaltyFulfilmentException as x').leftJoin('LoyaltyFulfilmentResolution as r', 'r.exceptionId', 'x.id')
        .where('x.rewardId', reward.id).whereNull('x.duplicateOf').orderBy('x.at', 'desc').first('x.id', 'x.at', 'x.gymId', 'r.id as resolutionId'));
      if (!x || x.resolutionId) return fail('no_open_incident', 409);
      const told = await trx('LoyaltyEvent').where({ entityType: 'reward', entityId: reward.id, reason: 'member_reported_unavailable' }).where('at', '>=', x.at).first('at');
      if (told) return { report: { rewardId: reward.id, incidentAt: iso(x.at), reportedAt: iso(told.at) }, alreadyReported: true };
      await event(trx, { at, entityType: 'reward', entityId: reward.id, gymId: x.gymId, campaignId: reward.campaignId, from: reward.status, to: reward.status,
        actor: { ...actor, role: 'member' }, reason: 'member_reported_unavailable', data: { exceptionId: x.id, ...(note ? { note } : {}) } });
      await audit(trx, { at, actor, action: 'loyalty.member_reported_unavailable', target: reward.id, after: { exceptionId: x.id } });
      const distinct = Number((await trx('LoyaltyFulfilmentException').where({ rewardId: reward.id }).whereNull('duplicateOf').count('* as n').first()).n);
      await openSignal(trx, { kind: 'reward_investigation', subjectKey: `reward:${reward.id}`, gymId: x.gymId, campaignId: reward.campaignId, rewardId: reward.id,
        count: distinct, threshold: { memberReported: true }, windowFrom: reward.issuedAt, windowTo: at, priority: 'high', at });
      return { report: { rewardId: reward.id, incidentAt: iso(x.at), reportedAt: iso(at) } };
    });
  }

  /**
   * D-R67: protectedExpiry = max(currentEffectiveExpiry, incident + protectDays), applied through protection() so holds,
   * interruptions and earlier adjustments count in time order. Never shortens; never revives; one adjustment per incident
   * (basisKey incident:<id>). Past protectMax a reward-scoped 'extension_limit' review opens instead, which keeps the reward
   * from expiring until FitFlex closes it.
   */
  async function protectAfterIncident(trx, { reward, row, at }) {
    const fs = fset();
    const distinct = Number((await trx('LoyaltyFulfilmentException').where({ rewardId: reward.id }).whereNull('duplicateOf').count('* as n').first()).n);
    if (distinct > fs.protectMax) {
      await openSignal(trx, { kind: 'extension_limit', subjectKey: `reward:${reward.id}`, gymId: row.gymId, campaignId: reward.campaignId, rewardId: reward.id,
        count: distinct, threshold: { protectMax: fs.protectMax }, windowFrom: reward.issuedAt, windowTo: at, priority: 'high', at });
    }
    const p = await protection(trx, reward, at);
    const before = new Date(reward.expiresAt);
    const adjusted = +p.expiresAt > +before;
    if (adjusted) {
      const ins = await trx.raw(`INSERT INTO "LoyaltyRewardExpiryAdjustment" (id, "rewardId", "previousExpiresAt", "newExpiresAt", basis, "basisKey", "actorId", reason, at)
        VALUES (?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?) ON CONFLICT ("rewardId", "basisKey") DO NOTHING RETURNING id`,
      [newId('lre'), reward.id, before, p.expiresAt, JSON.stringify({ incidentId: row.id, incidentAt: iso(row.at), protectDays: fs.protectDays,
        originalExpiresAt: iso(reward.originalExpiresAt), rule: 'max(currentEffectiveExpiry, incident + protectDays)' }), `incident:${row.id}`,
      row.reportedBy, 'reward unavailable at the gym: validity protected (D-R67)', at]);
      if (ins.rows?.length) {
        await trx('LoyaltyReward').where({ id: reward.id }).update({ expiresAt: p.expiresAt, version: reward.version + 1, updatedAt: at });
        await event(trx, { at, entityType: 'reward', entityId: reward.id, gymId: row.gymId, campaignId: reward.campaignId, from: reward.status, to: reward.status,
          reason: 'expiry_protected_after_unavailable', data: { exceptionId: row.id, previousExpiresAt: iso(before), expiresAt: iso(p.expiresAt) } });
      }
    }
    return { previousExpiresAt: iso(before), expiresAt: iso(p.expiresAt), originalExpiresAt: iso(reward.originalExpiresAt), adjusted,
      underReview: distinct > fs.protectMax, open: p.open };
  }

  async function openSignal(trx, s) {
    const existing = plain(await trx('LoyaltyFulfilmentSignal').where({ kind: s.kind, subjectKey: s.subjectKey, status: 'open' }).forUpdate().first());
    if (existing) {
      await trx('LoyaltyFulfilmentSignal').where({ id: existing.id }).update({ count: s.count, attempts: s.attempts ?? null, windowTo: s.windowTo, updatedAt: s.at });
      return { id: existing.id, kind: s.kind, opened: false };
    }
    const id = newId('lfs');
    await trx('LoyaltyFulfilmentSignal').insert({ id, kind: s.kind, subjectKey: s.subjectKey, gymId: s.gymId ?? null, campaignId: s.campaignId ?? null,
      rewardId: s.rewardId ?? null, count: s.count, attempts: s.attempts ?? null, threshold: JSON.stringify(s.threshold), windowFrom: s.windowFrom, windowTo: s.windowTo,
      priority: s.priority ?? 'normal', status: 'open', openedAt: s.at, updatedAt: s.at });
    await audit(trx, { at: s.at, actor: null, action: 'loyalty.fulfilment_signal_opened', target: id, after: { kind: s.kind, subjectKey: s.subjectKey, count: s.count } });
    return { id, kind: s.kind, opened: true };
  }

  /** D-R69 pilot thresholds. Signals are information for FitFlex operations: nothing is penalised or switched off. */
  async function evaluateSignals(trx, { reward, gymId, at, fs }) {
    const out = [];
    const distinct = (q, days) => {
      let b = trx('LoyaltyFulfilmentException').whereNull('duplicateOf').where(q);
      if (days) b = b.where('at', '>', new Date(+at - days * DAY_MS));
      return b.count('* as n').first().then(r => Number(r.n));
    };
    const ops = await distinct({ gymId }, fs.gymOpsDays);
    if (ops >= fs.gymOpsCount) out.push(await openSignal(trx, { kind: 'gym_operations_review', subjectKey: `gym:${gymId}`, gymId, count: ops,
      threshold: { count: fs.gymOpsCount, days: fs.gymOpsDays }, windowFrom: new Date(+at - fs.gymOpsDays * DAY_MS), windowTo: at, at }));
    const perf = await distinct({ gymId }, fs.gymPerfDays);
    if (perf >= fs.gymPerfCount) out.push(await openSignal(trx, { kind: 'gym_performance_review', subjectKey: `gym:${gymId}`, gymId, count: perf,
      threshold: { count: fs.gymPerfCount, days: fs.gymPerfDays }, windowFrom: new Date(+at - fs.gymPerfDays * DAY_MS), windowTo: at, at }));
    const same = await distinct({ rewardId: reward.id });
    if (same >= fs.rewardInvestigateCount) out.push(await openSignal(trx, { kind: 'reward_investigation', subjectKey: `reward:${reward.id}`, gymId,
      campaignId: reward.campaignId, rewardId: reward.id, count: same, threshold: { count: fs.rewardInvestigateCount }, windowFrom: reward.issuedAt, windowTo: at,
      priority: 'high', at }));
    const c = await campaignRate(trx, { campaignId: reward.campaignId, at, days: fs.campaignDays });
    if (c.attempts >= fs.campaignMinAttempts && c.incidents * 100 > fs.campaignRatePct * c.attempts) {
      out.push(await openSignal(trx, { kind: 'campaign_unavailability', subjectKey: `campaign:${reward.campaignId}`, campaignId: reward.campaignId,
        count: c.incidents, attempts: c.attempts, threshold: { ratePct: fs.campaignRatePct, minAttempts: fs.campaignMinAttempts, days: fs.campaignDays },
        windowFrom: new Date(+at - fs.campaignDays * DAY_MS), windowTo: at, at }));
    }
    return out;
  }

  /** Qualifying fulfilment attempts = effective-or-corrected confirmations + distinct unavailability incidents in the window. */
  async function campaignRate(q, { campaignId, at, days }) {
    const from = new Date(+at - days * DAY_MS);
    const [r, x] = await Promise.all([
      q('LoyaltyRedemption').where({ campaignId }).where('confirmedAt', '>', from).count('* as n').first(),
      q('LoyaltyFulfilmentException').where({ campaignId }).whereNull('duplicateOf').where('at', '>', from).count('* as n').first(),
    ]);
    const incidents = Number(x.n);
    return { incidents, redeemed: Number(r.n), attempts: incidents + Number(r.n) };
  }

  // ── Admin: fulfilment incidents, signals and indicators (D-R68/D-R69; dashboards are M8) ────────────────
  async function adminIncidents({ query = {} }) {
    const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 50, 1), 200);
    let b = db('LoyaltyFulfilmentException as x').leftJoin('LoyaltyFulfilmentResolution as r', 'r.exceptionId', 'x.id');
    if (query.gymId) b = b.where('x.gymId', String(query.gymId));
    if (query.campaignId) b = b.where('x.campaignId', String(query.campaignId));
    if (query.rewardId) b = b.where('x.rewardId', String(query.rewardId));
    if (query.status === 'open') b = b.whereNull('r.id').whereNull('x.duplicateOf');
    else if (query.status === 'resolved') b = b.whereNotNull('r.id');
    else if (query.status === 'duplicate') b = b.whereNotNull('x.duplicateOf');
    const rows = await b.orderBy('x.at', 'desc').limit(limit).select('x.*', 'r.resolution', 'r.resolvedBy', 'r.at as resolvedAt', 'r.note as resolutionNote');
    return { incidents: rows.map(x => ({ id: x.id, rewardId: x.rewardId, campaignId: x.campaignId, gymId: x.gymId, reason: x.reason, note: x.note,
      reportedBy: x.reportedBy, reportedRole: x.reportedRole, at: iso(x.at), validatedAt: iso(x.validatedAt), duplicateOf: x.duplicateOf ?? null,
      status: x.duplicateOf ? 'duplicate' : x.resolution ? 'resolved' : 'open', resolution: x.resolution ?? null, resolvedBy: x.resolvedBy ?? null,
      resolvedAt: iso(x.resolvedAt), resolutionNote: x.resolutionNote ?? null })) };
  }

  async function resolveIncident({ actor, incidentId, body = {} }) {
    const resolution = body.resolution;
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (!['admin_resolved', 'admin_dismissed'].includes(resolution)) return fail('validation_failed', 422, { fields: { resolution: 'admin_resolved or admin_dismissed' } });
    if (note.length < 3 || note.length > 500) return fail('validation_failed', 422, { fields: { note: '3–500 characters' } });
    return db.transaction(async (trx) => {
      const at = now();
      const x = plain(await trx('LoyaltyFulfilmentException').where({ id: incidentId }).forUpdate().first());
      if (!x) return fail('not_found', 404);
      if (x.duplicateOf) return fail('duplicate_incident', 409, { duplicateOf: x.duplicateOf });
      const done = plain(await trx('LoyaltyFulfilmentResolution').where({ exceptionId: x.id }).first());
      if (done) return { incident: { id: x.id, status: 'resolved', resolution: done.resolution, resolvedAt: iso(done.at) }, idempotent: true };
      await trx('LoyaltyFulfilmentResolution').insert({ id: newId('lfr'), exceptionId: x.id, resolution, resolvedBy: actor.id, note, at });
      await audit(trx, { at, actor, action: 'loyalty.fulfilment_incident_resolved', target: x.id, before: { status: 'open' }, after: { resolution }, reason: note });
      return { incident: { id: x.id, status: 'resolved', resolution, resolvedAt: iso(at) } };
    });
  }

  async function adminSignals({ query = {} }) {
    let b = db('LoyaltyFulfilmentSignal');
    if (query.status === 'open' || query.status === 'closed') b = b.where({ status: query.status });
    if (query.kind) b = b.where({ kind: String(query.kind) });
    if (query.gymId) b = b.where({ gymId: String(query.gymId) });
    const rows = (await b.orderByRaw(`CASE WHEN priority = 'high' THEN 0 ELSE 1 END`).orderBy('openedAt', 'desc').limit(200)).map(plain);
    return { signals: rows.map(x => ({ ...x, threshold: typeof x.threshold === 'string' ? JSON.parse(x.threshold) : x.threshold,
      windowFrom: iso(x.windowFrom), windowTo: iso(x.windowTo), openedAt: iso(x.openedAt), updatedAt: iso(x.updatedAt), closedAt: iso(x.closedAt) })) };
  }

  /** Closing an 'extension_limit' review ends its protection period: the time it was open is given back (≥ 7 days, D-R50). */
  async function closeSignal({ actor, signalId, body = {} }) {
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length < 3 || note.length > 500) return fail('validation_failed', 422, { fields: { note: '3–500 characters' } });
    return db.transaction(async (trx) => {
      const at = now();
      const g = plain(await trx('LoyaltyFulfilmentSignal').where({ id: signalId }).forUpdate().first());
      if (!g) return fail('not_found', 404);
      if (g.status === 'closed') return { signal: { id: g.id, status: 'closed', closedAt: iso(g.closedAt) }, idempotent: true };
      await trx('LoyaltyFulfilmentSignal').where({ id: g.id }).update({ status: 'closed', closedAt: at, closedBy: actor.id, closeNote: note, updatedAt: at });
      await audit(trx, { at, actor, action: 'loyalty.fulfilment_signal_closed', target: g.id, before: { status: 'open' }, after: { status: 'closed', kind: g.kind }, reason: note });
      let expiresAt = null;
      if (g.kind === 'extension_limit' && g.rewardId) {
        const reward = plain(await trx('LoyaltyReward').where({ id: g.rewardId }).forUpdate().first());
        if (reward?.status === 'issued') {
          const p = await protection(trx, reward, at);
          expiresAt = iso(p.expiresAt);
          if (!p.open && +p.expiresAt !== +new Date(reward.expiresAt)) {
            await trx('LoyaltyRewardExpiryAdjustment').insert({ id: newId('lre'), rewardId: reward.id, previousExpiresAt: reward.expiresAt, newExpiresAt: p.expiresAt,
              basis: JSON.stringify({ signalId: g.id, openedAt: iso(g.openedAt), closedAt: iso(at) }), basisKey: `signal:${g.id}`, actorId: actor.id,
              reason: 'fulfilment review closed: protected time given back (D-R67)', at });
            await trx('LoyaltyReward').where({ id: reward.id }).update({ expiresAt: p.expiresAt, version: reward.version + 1, updatedAt: at });
          }
        }
      }
      return { signal: { id: g.id, status: 'closed', closedAt: iso(at), kind: g.kind }, ...(expiresAt ? { rewardExpiresAt: expiresAt } : {}) };
    });
  }

  /** Monitoring indicators for one gym or campaign (numbers only; M8 builds the dashboard). */
  async function indicators({ query = {} }) {
    const at = now();
    const fs = fset();
    const out = { at: iso(at), settings: fs };
    if (query.gymId) {
      const gymId = String(query.gymId);
      const n = async days => Number((await db('LoyaltyFulfilmentException').where({ gymId }).whereNull('duplicateOf').where('at', '>', new Date(+at - days * DAY_MS)).count('* as n').first()).n);
      const open = Number((await db('LoyaltyFulfilmentException as x').leftJoin('LoyaltyFulfilmentResolution as r', 'r.exceptionId', 'x.id')
        .where('x.gymId', gymId).whereNull('x.duplicateOf').whereNull('r.id').count('* as n').first()).n);
      const byReason = await db('LoyaltyFulfilmentException').where({ gymId }).whereNull('duplicateOf').where('at', '>', new Date(+at - fs.gymPerfDays * DAY_MS))
        .groupBy('reason').select('reason').count('* as n');
      out.gym = { gymId, incidents7d: await n(fs.gymOpsDays), incidents30d: await n(fs.gymPerfDays), openIncidents: open,
        byReason: Object.fromEntries(byReason.map(r => [r.reason, Number(r.n)])) };
    }
    if (query.campaignId) {
      const c = await campaignRate(db, { campaignId: String(query.campaignId), at, days: fs.campaignDays });
      out.campaign = { campaignId: String(query.campaignId), ...c, ratePct: c.attempts ? Math.round((c.incidents * 1000) / c.attempts) / 10 : null };
    }
    return out;
  }

  // ── Expiry (D-R50, F-M6-1) ─────────────────────────────────────────────────
  /**
   * Extend protected expiries and expire rewards whose validity truly ended (D-R50, F-M6-1). Walks every due reward in
   * (expiresAt, id) order with a durable cursor (A1): held, paused or still-protected rewards stay due but never block the
   * ones behind them. Each reward is its own transaction; a failure is counted and the run moves on.
   */
  async function runExpiry({ actor = null, runId = newId('lex'), limit = 500, maxRecords = 5000 } = {}) {
    if (!flags().loyalty) return fail('loyalty_disabled', 409);
    const at = now();
    await db.transaction(trx => recordRedeemSwitch(trx, at, 'expiry_run'));
    const out = { runId, at: at.toISOString(), extended: [], expired: [], protected: [], skipped: [], failed: [] };
    const page = keysetPage(() => db('LoyaltyReward').where({ status: 'issued' }).where('expiresAt', '<=', at), 'expiresAt', 'id', ['id', 'expiresAt']);
    const w = await walk({ processor: 'expiry', runId, at, pageSize: limit, maxRecords, page, handle: async ({ id }) => {
      try {
        await hooks.beforeExpire?.(id);
        await expireOne(id, { at, actor, runId, out });
      } catch (err) {
        if (err?.fatal) throw err;
        log.warn?.('[loyalty] expiry failed for one reward; it is retried next run:', err?.message);
        out.failed.push({ rewardId: id, error: 'expiry_failed' });
      }
    } });
    out.counts = { examined: w.examined, expired: out.expired.length, extended: out.extended.length, protected: out.protected.length,
      held: out.protected.filter(x => x.held).length, paused: out.protected.filter(x => x.paused || x.open).length, skipped: out.skipped.length, failed: out.failed.length };
    out.complete = w.complete;
    return out;
  }

  async function expireOne(id, { at, actor, runId, out }) {
    await db.transaction(async (trx) => {
      const reward = plain(await trx('LoyaltyReward').where({ id }).forUpdate().first());
      if (reward.status !== 'issued') { out.skipped.push({ rewardId: id, reason: `reward_${reward.status}` }); return; }
      const p = await protection(trx, reward, at);
      if (+p.expiresAt !== +new Date(reward.expiresAt)) {
        const basisKey = R.expiryBasisKey(p.applied, p.floorsApplied);
        await trx.raw(`INSERT INTO "LoyaltyRewardExpiryAdjustment" (id, "rewardId", "previousExpiresAt", "newExpiresAt", basis, "basisKey", "actorId", reason, at)
          VALUES (?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?) ON CONFLICT ("rewardId", "basisKey") DO NOTHING`,
        [newId('lre'), id, reward.expiresAt, p.expiresAt, JSON.stringify([...p.applied.map(a => ({ from: iso(a.from), to: iso(a.to), remainingMs: a.remainingMs })),
          ...(p.floorsApplied || []).filter(f => !f.longer).map(f => ({ incidentId: f.id, incidentAt: iso(f.at), floor: iso(f.newExpiresAt) }))]), basisKey,
          actor?.id ?? SYSTEM, 'redemption unavailable: validity protected (D-R50)', at]);
        await trx('LoyaltyReward').where({ id }).update({ expiresAt: p.expiresAt, version: reward.version + 1, updatedAt: at });
        out.extended.push({ rewardId: id, from: iso(reward.expiresAt), to: iso(p.expiresAt) });
        reward.version += 1;
      }
      if (!p.expired) { out.protected.push({ rewardId: id, open: p.open, held: p.held, paused: p.paused }); return; }
      await trx('LoyaltyRedemptionCredential').where({ rewardId: id, status: 'active' }).update({ status: 'expired', endedAt: at, updatedAt: at });
      await trx('LoyaltyReward').where({ id, status: 'issued' }).update({ status: 'expired', version: reward.version + 1, updatedAt: at });
      const c = await trx('LoyaltyCampaign').where({ id: reward.campaignId }).first('status');
      await event(trx, { at, entityType: 'reward', entityId: id, gymId: reward.gymId, campaignId: reward.campaignId, from: 'issued', to: 'expired', actor, reason: 'validity ended',
        data: { expiresAt: iso(p.expiresAt), runId, inventory: 'released', campaignStatus: c?.status ?? null } });
      await notice(trx, { at, kind: 'reward_expired', reward: { ...reward, status: 'expired' } });
      out.expired.push({ rewardId: id, campaignId: reward.campaignId });
    });
  }

  // ── M6b readiness: applying a correction FitFlex approved (no route in M6a) ─
  /**
   * Restore a redeemed reward after an APPROVED correction: the redemption becomes history (corrected), the reward goes
   * back to issued (same row, same inventory slot) and its validity is recomputed with the redeemed time protected.
   * Only an admin holding loyalty_redemption_admin who neither requested the correction nor works for the issuing gym.
   */
  async function applyApprovedCorrection({ actor, correctionId }) {
    if (!Array.isArray(actor?.acl) || !actor.acl.includes(R.ADMIN_SCOPE_REDEMPTION)) return fail('acl_forbidden', 403, { requiredScope: R.ADMIN_SCOPE_REDEMPTION });
    return db.transaction(async (trx) => {
      const at = now();
      const k = plain(await trx('LoyaltyRedemptionCorrection').where({ id: correctionId }).forUpdate().first());
      if (!k) return fail('correction_not_found', 404);
      if (k.status !== 'approved') return fail('correction_not_approved', 409, { correctionStatus: k.status });
      if (k.requestedBy === actor.id || k.decidedBy === null) return fail('separation_of_duties', 403);
      const d = plain(await trx('LoyaltyRedemption').where({ id: k.redemptionId }).forUpdate().first());
      const reward = plain(await trx('LoyaltyReward').where({ id: k.rewardId }).forUpdate().first());
      if ((actor.gymIds || []).includes(reward.gymId)) return fail('separation_of_duties', 403);
      if (d.status !== 'effective' || reward.status !== 'redeemed') return fail('nothing_to_restore', 409);
      const out = await restoreInTx(trx, { correction: k, redemption: d, reward, actor, at });
      return { reward: { id: reward.id, status: 'issued', expiresAt: out.expiresAt }, correction: { id: k.id, status: 'applied' } };
    });
  }

  /**
   * The restore itself, inside the caller's transaction (M6a applyApprovedCorrection and the M6b case decision, D-R53).
   * The caller has locked the correction, redemption and reward and checked them. Same reward row → same inventory slot;
   * the old credential stays consumed; the time between confirmation and correction is protected (≥ 7 days, D-R50).
   */
  async function restoreInTx(trx, { correction: k, redemption: d, reward, actor, at }) {
    await trx('LoyaltyRedemption').where({ id: d.id, status: 'effective' }).update({ status: 'corrected', correctedAt: at, correctionId: k.id, updatedAt: at });
    const n = await trx('LoyaltyReward').where({ id: reward.id, status: 'redeemed' })
      .update({ status: 'issued', redeemedAt: null, redeemedBy: null, version: reward.version + 1, updatedAt: at });
    if (!n) throw Object.assign(new Error('reward changed during restore'), { code: 'restore_conflict' });
    const restored = { ...reward, status: 'issued' };
    const p = await protection(trx, restored, at);
    const adjusted = +p.expiresAt !== +new Date(reward.expiresAt);
    if (adjusted) {
      await trx('LoyaltyRewardExpiryAdjustment').insert({ id: newId('lre'), rewardId: reward.id, previousExpiresAt: reward.expiresAt, newExpiresAt: p.expiresAt,
        basis: JSON.stringify({ correctionId: k.id, periods: p.applied.map(a => ({ from: iso(a.from), to: iso(a.to) })) }), basisKey: `correction:${k.id}`,
        actorId: actor.id, reason: 'redemption corrected: validity restored (D-R47/D-R50)', at });
      await trx('LoyaltyReward').where({ id: reward.id }).update({ expiresAt: p.expiresAt, updatedAt: at });
    }
    await trx('LoyaltyRedemptionCorrection').where({ id: k.id, status: 'approved' }).update({ status: 'applied', appliedAt: at, updatedAt: at });
    await event(trx, { at, entityType: 'correction', entityId: k.id, gymId: reward.gymId, campaignId: reward.campaignId, from: 'approved', to: 'applied', actor: { ...actor, role: 'admin' },
      reason: k.reason, data: { redemptionId: d.id, reference: d.reference, rewardId: reward.id, caseId: k.caseId ?? null } });
    await event(trx, { at, entityType: 'reward', entityId: reward.id, gymId: reward.gymId, campaignId: reward.campaignId, from: 'redeemed', to: 'issued', actor: { ...actor, role: 'admin' },
      reason: 'correction applied', data: { correctionId: k.id, expiresAt: iso(p.expiresAt) } });
    await audit(trx, { at, actor, action: 'loyalty.redemption_corrected', target: reward.id, before: { status: 'redeemed', reference: d.reference, expiresAt: iso(reward.expiresAt) },
      after: { status: 'issued', correctionId: k.id, caseId: k.caseId ?? null, expiresAt: iso(p.expiresAt) }, reason: k.decisionReason });
    await notice(trx, { at, kind: 'reward_restored', reward: restored, data: { reference: d.reference, expiresAt: iso(p.expiresAt) } });
    return { expiresAt: iso(p.expiresAt), previousExpiresAt: iso(reward.expiresAt), adjusted, periods: p.applied.map(a => ({ from: iso(a.from), to: iso(a.to) })), paused: p.paused, held: p.held };
  }

  // ── Admin: operations and evidence ─────────────────────────────────────────
  async function adminHistory({ rewardId }) {
    const reward = plain(await db('LoyaltyReward').where({ id: rewardId }).first());
    if (!reward) return fail('reward_not_found', 404);
    const [credentials, validations, redemptions, corrections, adjustments, attempts, events] = await Promise.all([
      db('LoyaltyRedemptionCredential').where({ rewardId }).orderBy('issuedAt').select('id', 'gymId', 'codeKeyId', 'status', 'failedAttempts', 'issuedAt', 'expiresAt', 'endedAt', 'supersededBy'),
      db('LoyaltyRedemptionValidation').where({ rewardId }).orderBy('validatedAt'),
      db('LoyaltyRedemption').where({ rewardId }).orderBy('confirmedAt'),
      db('LoyaltyRedemptionCorrection').where({ rewardId }).orderBy('requestedAt'),
      db('LoyaltyRewardExpiryAdjustment').where({ rewardId }).orderBy('at'),
      db('LoyaltyRedemptionAttempt').where({ rewardId }).orderBy('at').limit(500),
      db('LoyaltyEvent').where({ entityId: rewardId }).orderBy('at').limit(500),
    ]);
    return { reward, credentials, validations, redemptions, corrections, adjustments, attempts, events, protection: await protection(db, reward, now()) };
  }

  async function adminList({ query = {} }) {
    const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 100, 1), 500);
    let q = db('LoyaltyRedemption').orderBy('confirmedAt', 'desc').limit(limit)
      .select('id', 'reference', 'rewardId', 'campaignId', 'gymId', 'userId', 'confirmedBy', 'confirmedRole', 'status', 'confirmedAt', 'correctedAt', 'correctionId');
    if (typeof query.gymId === 'string' && query.gymId) q = q.where({ gymId: query.gymId });
    if (typeof query.status === 'string' && query.status) q = q.where({ status: query.status });
    return { redemptions: (await q).map(plain) };
  }

  return { issueEnrolment, issuePending, afterCompletion, myRewards, myReward, createCredential, validate, confirm, recent, confirmationStatus, cancelValidation, reportUnavailable, runExpiry,
    adminIncidents, resolveIncident, adminSignals, closeSignal, indicators, memberReportUnavailable,
    applyApprovedCorrection, restoreInTx, adminHistory, adminList, recordSwitchAtStart, recordInterruption, closeInterruption, listInterruptions,
    protection: (reward, at = now()) => protection(db, reward, at) };
}
