// FitFlex Rewards (Loyalty) · M2 — campaign lifecycle processor. docs/loyalty-m2-campaign-management.md §7.
//
// OFF BY DEFAULT: runs only while LOYALTY + LOYALTY_LIFECYCLE are on, and only when called (the admin route
// POST /admin/loyalty/lifecycle/run). M2 registers NO schedule; a schedule is a separate, owner-approved step.
//
// One run, in this order (so a run after a long downtime does everything that became due, in the right order):
//   1. platform   records the Loyalty switches when they differ from the last record (historical availability)
//   2. close      scheduled / active / paused campaigns whose end has passed → closing (cut-off = endsAt). Attendance
//                 after the cut-off never counts; reservations are kept (D-R19)
//   3. activate   scheduled campaigns whose start has passed → active, if the gym is enabled and passes the gym gate
//   4. restrict   active campaigns whose gym stops being enabled or eligible → paused under a system hold
//                 (commercial_restriction; opens a redemption interruption, D-R17/D-R18); lifted by the system when the
//                 gym is fine again
//   5. finalise   closing campaigns → completed / cancelled ONLY with a finished, finalisable reconciliation run that
//                 covers the whole window and started after the cut-off. Then: unused reservations released, active
//                 enrolments ended. Issued, under-review and redeemed rewards are untouched. Until M3/M4 exists no such
//                 run exists, so nothing is finalised and nothing is released.
// Every change is per campaign, in its own transaction, under the campaign's row lock and re-checked after locking, so
// a repeated or concurrent run changes nothing twice. Each run is logged as one 'lifecycle' LoyaltyEvent.
import { randomUUID } from 'node:crypto';
import { GYM_PURPOSES } from '../shared/gym-eligibility.mjs';
import * as R from '../shared/loyalty-rules.mjs';

const plain = row => (row ? JSON.parse(JSON.stringify(row)) : null);
const newId = prefix => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
const SYSTEM = { id: 'system:loyalty-lifecycle', role: 'system' };
const BATCH = 500;

export function createLoyaltyLifecycleService({ db, gymGate, flags, now = () => new Date(), reconciler = null }) {
  async function event(trx, { at, c, entityType = 'campaign', entityId, from, to, reason, data, runId, requestId }) {
    await trx('LoyaltyEvent').insert({
      id: newId('lev'), entityType, entityId: entityId ?? c?.id, gymId: c?.gymId ?? null, campaignId: c?.id ?? null, fromState: from ?? null,
      toState: to, actorId: SYSTEM.id, actorRole: 'system', reason: reason ?? null, requestId: requestId ?? null,
      data: JSON.stringify({ ...(data || {}), runId }), at,
    });
  }
  async function audit(trx, { at, c, action, before, after, reason, runId }) {
    await trx('AuditLog').insert({
      id: `aud_${randomUUID().slice(0, 12)}`, at, actor: SYSTEM.id, action, target: c.id,
      before: before ? JSON.stringify(before) : null, after: JSON.stringify({ ...(after || {}), gymId: c.gymId, runId }), reason: reason ?? null,
    });
  }

  async function gymOk(q, gymId) {
    const en = await q('LoyaltyGymEnablement').where({ gymId }).first('enabled');
    if (!en?.enabled) return { ok: false, code: 'gym_not_enabled' };
    const gate = await gymGate.check(gymId, GYM_PURPOSES.CHECKIN);
    return gate?.allowed ? { ok: true } : { ok: false, code: gate?.code ?? 'unavailable' };
  }

  /** Lock, re-read, and apply `fn(c, trx)` only if `still(c)` holds. → result of fn | null (skipped). */
  async function onCampaign(id, still, fn) {
    return db.transaction(async (trx) => {
      const c = plain(await trx('LoyaltyCampaign').where({ id }).forUpdate().first());
      if (!c || !still(c)) return null;
      return fn(c, trx);
    });
  }
  const step = async (c, trx, at, patch) => {
    await trx('LoyaltyCampaign').where({ id: c.id, version: c.version }).update({ ...patch, version: c.version + 1, updatedAt: at });
    return { ...c, ...patch, version: c.version + 1 };
  };

  async function recordPlatform(env, at, runId) {
    const snapshot = { loyalty: Boolean(env.loyalty), stamps: Boolean(env.stamps), redeem: Boolean(env.redeem), notifications: Boolean(env.notifications),
      platformMembers: Boolean(env.platformMembers), sponsoredMembers: Boolean(env.sponsoredMembers) };
    return db.transaction(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', ['loyalty:platform']);
      const last = plain(await trx('LoyaltyEvent').where({ entityType: 'platform' }).orderBy([{ column: 'at', order: 'desc' }, { column: 'id', order: 'desc' }]).first());
      const to = snapshot.loyalty ? 'on' : 'off';
      const lastSnap = last?.data || null;
      // Field by field: jsonb does not keep key order, so a string comparison would see a change on every run.
      const same = lastSnap && Object.keys(snapshot).every(k => Boolean(lastSnap[k]) === snapshot[k]);
      if (last && last.toState === to && same) return false;
      await trx('LoyaltyEvent').insert({
        id: newId('lev'), entityType: 'platform', entityId: 'loyalty', fromState: last?.toState ?? null, toState: to, actorId: SYSTEM.id,
        actorRole: 'system', data: JSON.stringify({ ...snapshot, runId }), at,
      });
      // The redemption switch is a global interruption (D-R17): opened when redemption goes off, closed when it returns.
      const open = await trx('LoyaltyRedemptionInterruption').where({ scope: 'global', cause: 'redeem_switch_off' }).whereNull('endedAt').first('id');
      if (last && !snapshot.redeem && !open && lastSnap?.redeem) {
        await trx('LoyaltyRedemptionInterruption').insert({ id: newId('lri'), scope: 'global', cause: 'redeem_switch_off', startedAt: at, openedBy: SYSTEM.id, reason: 'LOYALTY_REDEEM off' });
      } else if (snapshot.redeem && open) {
        // Never before it started (another server's clock may be slightly behind the opener's): see M6a doc, clock skew.
        await trx('LoyaltyRedemptionInterruption').where({ id: open.id }).whereNull('endedAt').update({ endedAt: trx.raw('GREATEST(?::timestamptz, "startedAt")', [at]), closedBy: SYSTEM.id, updatedAt: at });
      }
      return true;
    });
  }

  async function run({ requestId = null } = {}) {
    const env = flags();
    if (!env.loyalty || !env.lifecycle) return { error: 'lifecycle_disabled', status: 409 };
    const at = now();
    const runId = newId('llr');
    const out = { runId, at: at.toISOString(), platformRecorded: false, closed: [], activated: [], restricted: [], unrestricted: [], finalised: [], awaitingReconciliation: [], notActivated: [] };

    out.platformRecorded = await recordPlatform(env, at, runId);

    // 2. close what has ended (includes campaigns overdue after downtime).
    const ended = await db('LoyaltyCampaign').whereIn('status', ['scheduled', 'active', 'paused']).where('endsAt', '<=', at).orderBy('endsAt').limit(BATCH).pluck('id');
    for (const id of ended) {
      const done = await onCampaign(id, c => ['scheduled', 'active', 'paused'].includes(c.status) && +new Date(c.endsAt) <= +at, async (c, trx) => {
        const next = await step(c, trx, at, { status: 'closing', endReason: 'ended', attendanceCutoffAt: new Date(c.endsAt), holdBy: null, holdKind: null, holdReason: null });
        await event(trx, { at, c: next, from: c.status, to: 'closing', reason: 'end date reached', data: { attendanceCutoffAt: c.endsAt, heldBefore: c.holdKind }, runId, requestId });
        await audit(trx, { at, c, action: 'loyalty.campaign_closing', before: { status: c.status }, after: { status: 'closing', endReason: 'ended' }, runId });
        return id;
      });
      if (done) out.closed.push(done);
    }

    // 3. activate what has started.
    const due = await db('LoyaltyCampaign').where({ status: 'scheduled' }).where('startsAt', '<=', at).where('endsAt', '>', at).orderBy('startsAt').limit(BATCH).select('id', 'gymId');
    for (const { id, gymId } of due) {
      const ok = await gymOk(db, gymId);
      if (!ok.ok) { out.notActivated.push({ campaignId: id, code: ok.code }); continue; }
      const done = await onCampaign(id, c => c.status === 'scheduled' && +new Date(c.startsAt) <= +at && +new Date(c.endsAt) > +at, async (c, trx) => {
        const next = await step(c, trx, at, { status: 'active' });
        await event(trx, { at, c: next, from: 'scheduled', to: 'active', reason: 'start date reached', runId, requestId });
        await audit(trx, { at, c, action: 'loyalty.campaign_activated', before: { status: 'scheduled' }, after: { status: 'active' }, runId });
        return id;
      });
      if (done) out.activated.push(done);
    }

    // 4. partner restriction watch.
    const live = await db('LoyaltyCampaign').where(b => b.where({ status: 'active' }).orWhere(w => w.where({ status: 'paused', holdBy: 'system' })))
      .where('endsAt', '>', at).limit(BATCH).select('id', 'gymId', 'status');
    for (const row of live) {
      const ok = await gymOk(db, row.gymId);
      if (row.status === 'active' && !ok.ok) {
        const done = await onCampaign(row.id, c => c.status === 'active', async (c, trx) => {
          const next = await step(c, trx, at, { status: 'paused', holdBy: 'system', holdKind: 'commercial_restriction', holdReason: `gym: ${ok.code}` });
          const iid = newId('lri');
          const open = await trx('LoyaltyRedemptionInterruption').where({ scope: 'campaign', campaignId: c.id, cause: 'gym_restriction' }).whereNull('endedAt').first('id');
          if (!open) await trx('LoyaltyRedemptionInterruption').insert({ id: iid, scope: 'campaign', gymId: c.gymId, campaignId: c.id, cause: 'gym_restriction', holdKind: 'commercial_restriction', startedAt: at, openedBy: SYSTEM.id, reason: ok.code });
          await event(trx, { at, c: next, from: 'active', to: 'paused', reason: `gym ${ok.code}`, data: { holdBy: 'system', holdKind: 'commercial_restriction' }, runId, requestId });
          await audit(trx, { at, c, action: 'loyalty.campaign_restricted', before: { status: 'active' }, after: { status: 'paused', holdKind: 'commercial_restriction' }, reason: ok.code, runId });
          return row.id;
        });
        if (done) out.restricted.push(done);
      } else if (row.status === 'paused' && ok.ok) {
        const done = await onCampaign(row.id, c => c.status === 'paused' && c.holdBy === 'system', async (c, trx) => {
          const next = await step(c, trx, at, { status: 'active', holdBy: null, holdKind: null, holdReason: null });
          await trx('LoyaltyRedemptionInterruption').where({ scope: 'campaign', campaignId: c.id, cause: 'gym_restriction' }).whereNull('endedAt')
            .update({ endedAt: trx.raw('GREATEST(?::timestamptz, "startedAt")', [at]), closedBy: SYSTEM.id, updatedAt: at }); // never before it started (clock skew)
          await event(trx, { at, c: next, from: 'paused', to: 'active', reason: 'gym eligible again', runId, requestId });
          await audit(trx, { at, c, action: 'loyalty.campaign_unrestricted', before: { status: 'paused' }, after: { status: 'active' }, runId });
          return row.id;
        });
        if (done) out.unrestricted.push(done);
      }
    }

    // 5. finalise closing campaigns that have a covering reconciliation run.
    const closing = await db('LoyaltyCampaign').where({ status: 'closing' }).orderBy('attendanceCutoffAt').limit(BATCH).pluck('id');
    out.reconciled = [];
    for (const id of closing) {
      // M4: with LOYALTY_RECONCILIATION on, a closing campaign is reconciled first (late attendance and status changes
      // are processed before anything is released). A run that cannot settle simply leaves the campaign waiting.
      if (reconciler && env.reconciliation) {
        try {
          const r = await reconciler.reconcileCampaign({ campaignId: id, trigger: 'lifecycle' });
          out.reconciled.push({ campaignId: id, runId: r.run?.id ?? null, finalisable: r.run?.finalisable ?? false, error: r.error ?? null });
        } catch (err) {
          out.reconciled.push({ campaignId: id, runId: null, finalisable: false, error: String(err?.message || err).slice(0, 200) });
        }
      }
      const done = await onCampaign(id, c => c.status === 'closing', async (c, trx) => {
        const runRow = plain(await trx('LoyaltyReconcileRun').where({ campaignId: c.id, status: 'finished', finalisable: true })
          .where('windowFrom', '<=', c.startsAt).where('windowTo', '>=', c.attendanceCutoffAt).where('startedAt', '>=', c.attendanceCutoffAt)
          .orderBy([{ column: 'finishedAt', order: 'desc' }, { column: 'startedAt', order: 'desc' }, { column: 'id', order: 'desc' }]).first());
        const ready = R.finalisationReady({ campaign: c, run: runRow });
        if (!ready.ok) return { waiting: { campaignId: c.id, code: ready.error } };
        // M4 (D-R24): the run must still be current, checked under the campaign lock right before release. Stamping
        // takes this campaign's row FOR SHARE, so no stamp can land between this check and the release below; the
        // database guard repeats the check on the status update.
        const current = (await trx.raw('SELECT loyalty_campaign_fingerprint(?) AS f', [c.id])).rows[0].f;
        if (runRow.dryRun || !runRow.sourceFingerprint || runRow.sourceFingerprint !== current) return { waiting: { campaignId: c.id, code: 'stale_reconciliation', runId: runRow.id } };
        if (await trx('LoyaltyReconcileItem').where({ campaignId: c.id, status: 'open' }).first('id')) return { waiting: { campaignId: c.id, code: 'open_items' } };
        const final = c.endReason === 'cancelled' ? 'cancelled' : 'completed';
        const next = await step(c, trx, at, { status: final, finaliseRunId: runRow.id, finalisedAt: at });
        const reason = final === 'cancelled' ? 'campaign_cancelled' : 'campaign_ended';
        // M3C: a member who reached the target keeps the reservation until M6 issues the reward (the database refuses too).
        const released = await trx('LoyaltyReward').where({ campaignId: c.id, status: 'reserved' })
          .whereNotExists(trx('LoyaltyCompletion as x').whereRaw('x."rewardId" = "LoyaltyReward".id').where('x.status', 'pending_issuance'))
          .update({ status: 'released', releasedAt: at, releaseReason: reason, updatedAt: at }, ['id']);
        const ended = await trx('LoyaltyEnrolment').where({ campaignId: c.id, status: 'active' })
          .update({ status: 'ended', endedAt: at, endReason: reason, updatedAt: at }, ['id']);
        await event(trx, { at, c: next, from: 'closing', to: final, reason: `reconciled by ${runRow.id}`, data: { released: released.length, enrolmentsEnded: ended.length, reconcileRunId: runRow.id }, runId, requestId });
        await audit(trx, { at, c, action: 'loyalty.campaign_finalised', before: { status: 'closing' }, after: { status: final, released: released.length, reconcileRunId: runRow.id }, runId });
        return { done: c.id };
      });
      if (done?.done) out.finalised.push(done.done);
      if (done?.waiting) out.awaitingReconciliation.push(done.waiting);
    }

    await db.transaction(async (trx) => {
      await trx('LoyaltyEvent').insert({
        id: newId('lev'), entityType: 'lifecycle', entityId: runId, actorId: SYSTEM.id, actorRole: 'system', fromState: null, toState: 'finished',
        requestId, data: JSON.stringify({
          closed: out.closed.length, activated: out.activated.length, restricted: out.restricted.length, unrestricted: out.unrestricted.length,
          finalised: out.finalised.length, awaitingReconciliation: out.awaitingReconciliation.length, notActivated: out.notActivated.length,
          reconciled: out.reconciled.length,
        }), at,
      });
    });
    return out;
  }

  return { run, recordPlatform };
}
