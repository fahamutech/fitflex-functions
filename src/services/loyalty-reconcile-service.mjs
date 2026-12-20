// FitFlex Rewards (Loyalty) · M4 — reconciliation and recovery (M4A), admin investigation (M4B), freshness for
// finalisation (M4C, D-R24) and monitoring (M4D). docs/loyalty-m4-reconciliation-recovery.md.
//
// OFF BY DEFAULT: nothing runs unless LOYALTY + LOYALTY_STAMPS + LOYALTY_RECONCILIATION are on (admin-started runs also
// need LOYALTY_ADMIN_REPLAY). No schedule is registered: `reconcileJobDefinition` is exported, unregistered.
//
// A run compares every check-in at the campaign's gym in the campaign's attendance window (any status, no fixed
// lookback) with the stamp ledger, through the same stamp processor the check-in hooks use (syncCheckin), so a replay
// can never bypass eligibility and nothing can be stamped by hand. Missed stamps are allocated, missed reversals and
// reinstatements applied, uncertain cases become items. A run repeats passes until a pass changes nothing and the
// campaign's fingerprint is the same at its start and end: only then is it "finalisable", and it records that
// fingerprint. The database refuses a finalisation whose fingerprint no longer matches (late attendance, new voids,
// reinstatements, stamps, availability records, items: anything since the run), so a stale result never releases
// inventory.
//
// Runs are idempotent (the ledger's unique keys), safe to interrupt (each check-in is its own transaction; an
// interrupted run is marked failed by the next one after its lease lapses), and batched (keyset pages).
// Writes only Loyalty* tables and AuditLog.
import { randomUUID } from 'node:crypto';
import { COMMITTED_REWARD_STATUSES, FINAL_CAMPAIGN_STATUSES, INVESTIGATION_TARGETS, investigationStatus } from '../shared/loyalty-rules.mjs';
import { newLoyaltyId as newId, openItem } from './loyalty-items.mjs';

const plain = row => (row ? JSON.parse(JSON.stringify(row)) : null);
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const SYSTEM = 'system:loyalty-reconcile';
export const RECONCILE_DEFAULTS = Object.freeze({ batchSize: 200, maxPasses: 4, leaseMs: 10 * 60_000, overdueItemDays: 7, repeatedPeriods: 3,
  investigationTargets: INVESTIGATION_TARGETS });

export function createLoyaltyReconcileService({ db, stamps, flags, now = () => new Date(), options = {}, log = console }) {
  const opt = { ...RECONCILE_DEFAULTS, ...options };

  const fingerprint = async (q, campaignId) => (await q.raw('SELECT loyalty_campaign_fingerprint(?) AS f', [campaignId])).rows[0].f;
  const windowOf = c => ({ from: new Date(c.startsAt), to: new Date(c.attendanceCutoffAt || c.endsAt) });

  async function audit(q, { at, actor, action, target, after, reason }) {
    await q('AuditLog').insert({ id: `aud_${randomUUID().slice(0, 12)}`, at, actor: actor.id, action, target, before: null,
      after: JSON.stringify({ ...after, role: actor.role, requestId: actor.requestId ?? null }), reason: reason ?? null });
  }

  /** Mark runs whose lease lapsed (crashed or interrupted) as failed, so a new run can start. */
  async function expireLeases(at) {
    const cutoff = new Date(+at - opt.leaseMs);
    return db('LoyaltyReconcileRun').where({ status: 'running' })
      .where(b => b.where('heartbeatAt', '<', cutoff).orWhere(w => w.whereNull('heartbeatAt').where('startedAt', '<', cutoff)))
      .update({ status: 'failed', error: 'lease_expired', finishedAt: at }, ['id']);
  }

  async function startRun(row) {
    const at = now();
    await expireLeases(at);
    try {
      await db('LoyaltyReconcileRun').insert({ ...row, status: 'running', startedAt: at, heartbeatAt: at });
      return { ok: true };
    } catch (err) {
      if (err?.code === '23505') return { ok: false, out: fail('run_in_progress', 409) };
      throw err;
    }
  }

  /** Every check-in at a gym in [from, to), in keyset pages (gymId, timestamp, id). */
  async function* checkinPages(gymId, from, to, extra = q => q) {
    let after = null;
    for (;;) {
      let q = db('Checkin').where({ gymId }).where('timestamp', '>=', from).where('timestamp', '<', to);
      q = extra(q);
      if (after) q = q.where(b => b.where('timestamp', '>', after.timestamp).orWhere(w => w.where('timestamp', after.timestamp).where('id', '>', after.id)));
      const rows = await q.orderBy([{ column: 'timestamp' }, { column: 'id' }]).limit(opt.batchSize).select('id', 'timestamp');
      if (!rows.length) return;
      yield rows;
      after = rows[rows.length - 1];
      if (rows.length < opt.batchSize) return;
    }
  }

  /** One pass over a window. Counts only what concerns `campaignId` (when given); any write anywhere marks the pass dirty. */
  async function pass({ runId, gymId, from, to, campaignId, dryRun, via, counts, filter }) {
    let wrote = 0;
    for await (const page of checkinPages(gymId, from, to, filter)) {
      for (const { id } of page) {
        counts.examined += 1;
        try {
          const r = await stamps.syncCheckin(id, { via, runId, dryRun });
          if (r?.skipped === 'processing_paused') throw Object.assign(new Error('stamp processing is off (LOYALTY_STAMPS)'), { code: 'processing_paused' });
          for (const x of r?.results || []) {
            if (campaignId && x.campaignId && x.campaignId !== campaignId) continue;
            if (x.action === 'earn') { counts.allocated += 1; if (!dryRun) wrote += 1; }
            else if (x.action === 'reverse') { counts.reversed += 1; if (!dryRun) wrote += 1; }
            else if (x.action === 'restore') { counts.restored += 1; if (!dryRun) wrote += 1; }
            else if (['already_stamped', 'already_reversed', 'already_restored', 'daily_cap'].includes(x.reason)) counts.duplicatesIgnored += 1;
            if (x.item) { counts.unresolved += 1; }
          }
        } catch (err) {
          if (err?.code === 'processing_paused') throw err;
          counts.failures += 1;
          if (!dryRun) {
            await openItem(db, { kind: 'processing_failure', dedupeKey: `fail:${id}`, gymId, campaignId: campaignId ?? null, checkinId: id,
              detail: { error: String(err?.message || err).slice(0, 300) }, openedBy: SYSTEM, runId }, now());
          }
          log.warn?.('[loyalty-reconcile] a check-in failed; kept as an item:', err?.message);
        }
      }
      await db('LoyaltyReconcileRun').where({ id: runId, status: 'running' }).update({ heartbeatAt: now() });
    }
    return wrote;
  }

  async function inventoryCheck(q, c, runId, dryRun, at) {
    const committed = Number((await q('LoyaltyReward').where({ campaignId: c.id }).whereIn('status', COMMITTED_REWARD_STATUSES).count({ n: '*' }).first()).n);
    const ok = committed === Number(c.committedCount) && committed <= Number(c.inventoryTotal);
    if (!ok && !dryRun) {
      await openItem(q, { kind: 'inventory_mismatch', dedupeKey: `inventory:${c.id}`, campaignId: c.id, gymId: c.gymId,
        detail: { committedRewards: committed, committedCount: c.committedCount, inventoryTotal: c.inventoryTotal }, openedBy: SYSTEM, runId }, at);
    }
    return { committedRewards: committed, committedCount: Number(c.committedCount), inventoryTotal: Number(c.inventoryTotal), consistent: ok };
  }

  /**
   * Reconcile one campaign over its attendance window (or a narrower replay window, which is never finalisable).
   * trigger: 'schedule' | 'lifecycle' | 'admin_replay' | 'admin_preview' (preview = dry run: decides, writes no stamp).
   */
  async function reconcileCampaign({ campaignId, trigger = 'schedule', actor = { id: SYSTEM, role: 'system' }, reason = null, windowFrom = null, windowTo = null }) {
    const env = flags();
    if (!env.reconciliation) return fail('reconciliation_disabled', 409);
    const dryRun = trigger === 'admin_preview';
    const c0 = plain(await db('LoyaltyCampaign').where({ id: campaignId }).first());
    if (!c0) return fail('campaign_not_found', 404);
    if (['draft', 'pending_approval', 'scheduled'].includes(c0.status)) return fail('campaign_not_started', 409);
    const full = windowOf(c0);
    const at0 = now();
    const from = windowFrom ? new Date(windowFrom) : full.from;
    const to = windowTo ? new Date(windowTo) : (c0.status === 'closing' || FINAL_CAMPAIGN_STATUSES.includes(c0.status) ? full.to : new Date(Math.min(+full.to, +at0)));
    if (Number.isNaN(+from) || Number.isNaN(+to) || +to < +from) return fail('validation_failed', 422, { fields: [{ path: 'window', code: 'invalid' }] });
    const runId = newId('lrr');
    const started = await startRun({ id: runId, campaignId, scopeType: 'campaign', trigger, requestedBy: actor.id, windowFrom: from, windowTo: to,
      dryRun, reason, requestId: actor.requestId ?? null });
    if (!started.ok) return started.out;
    const counts = { examined: 0, allocated: 0, reversed: 0, restored: 0, duplicatesIgnored: 0, unresolved: 0, failures: 0 };
    try {
      let clean = false;
      let fp = await fingerprint(db, campaignId);
      let passes = 0;
      while (passes < opt.maxPasses) {
        passes += 1;
        const passCounts = { examined: 0, allocated: 0, reversed: 0, restored: 0, duplicatesIgnored: 0, unresolved: 0, failures: 0 };
        const wrote = await pass({ runId, gymId: c0.gymId, from, to, campaignId, dryRun, via: trigger === 'admin_replay' ? 'admin_replay' : 'reconcile', counts: passCounts });
        // Changes add up across passes; what was examined, ignored or left unresolved is the last (settled) pass's view.
        for (const k of ['allocated', 'reversed', 'restored', 'failures']) counts[k] += passCounts[k];
        for (const k of ['examined', 'duplicatesIgnored', 'unresolved']) counts[k] = passCounts[k];
        const after = await fingerprint(db, campaignId);
        if (dryRun || (!wrote && after === fp && passCounts.failures === 0)) { clean = !dryRun && after === fp; fp = after; break; }
        fp = after;
      }
      const at = now();
      const c = plain(await db('LoyaltyCampaign').where({ id: campaignId }).first());
      const inventory = await inventoryCheck(db, c, runId, dryRun, at);
      const pending = Number((await db('LoyaltyCompletion').where({ campaignId, status: 'pending_issuance' }).count({ n: '*' }).first()).n);
      const openItems = Number((await db('LoyaltyReconcileItem').where({ campaignId, status: 'open' }).count({ n: '*' }).first()).n);
      const finalFp = await fingerprint(db, campaignId);
      const covers = +from <= +new Date(c.startsAt) && c.attendanceCutoffAt && +to >= +new Date(c.attendanceCutoffAt) && +at0 >= +new Date(c.attendanceCutoffAt);
      const finalisable = Boolean(!dryRun && clean && finalFp === fp && c.status === 'closing' && covers && openItems === 0 && counts.failures === 0 && inventory.consistent);
      const blockers = [];
      if (dryRun) blockers.push('preview');
      if (!clean && !dryRun) blockers.push('not_settled');
      if (finalFp !== fp) blockers.push('changed_during_run');
      if (c.status !== 'closing') blockers.push('campaign_not_closing');
      if (!covers) blockers.push('window_not_covered');
      if (openItems) blockers.push('open_items');
      if (counts.failures) blockers.push('processing_failures');
      if (!inventory.consistent) blockers.push('inventory_inconsistent');
      const result = { ...counts, passes, completedAwaitingIssuance: pending, inventory, blockers };
      await db.transaction(async (trx) => {
        await trx('LoyaltyReconcileRun').where({ id: runId }).update({ status: 'finished', finishedAt: at, heartbeatAt: at, counts: JSON.stringify(result),
          finalisable, openItems, passes, sourceFingerprint: dryRun ? null : finalFp, watermarkAt: at });
        if (actor.role === 'admin') await audit(trx, { at, actor, action: dryRun ? 'loyalty.reconcile_previewed' : 'loyalty.reconcile_run', target: runId, reason, after: { campaignId, from, to, finalisable, ...counts } });
      });
      return { run: plain(await db('LoyaltyReconcileRun').where({ id: runId }).first()) };
    } catch (err) {
      await db('LoyaltyReconcileRun').where({ id: runId, status: 'running' }).update({ status: 'failed', error: String(err?.message || err).slice(0, 500), finishedAt: now(), counts: JSON.stringify(counts) });
      if (err?.code === 'processing_paused') return fail('processing_paused', 409, { runId });
      throw err;
    }
  }

  /** Replay a gym over a period (any campaigns there). Never finalisable; preview with dryRun. */
  async function reconcileGym({ gymId, from, to, dryRun = false, actor, reason }) {
    if (!flags().reconciliation) return fail('reconciliation_disabled', 409);
    const f = new Date(from); const t = new Date(to);
    if (Number.isNaN(+f) || Number.isNaN(+t) || +t <= +f || +t > +now() + 60_000) return fail('validation_failed', 422, { fields: [{ path: 'window', code: 'invalid' }] });
    if (!(await db('Gym').where({ id: gymId }).first('id'))) return fail('gym_not_found', 404);
    const runId = newId('lrr');
    const started = await startRun({ id: runId, campaignId: null, gymId, scopeType: 'gym', trigger: dryRun ? 'admin_preview' : 'admin_replay', requestedBy: actor.id,
      windowFrom: f, windowTo: t, dryRun, reason, requestId: actor.requestId ?? null });
    if (!started.ok) return started.out;
    const counts = { examined: 0, allocated: 0, reversed: 0, restored: 0, duplicatesIgnored: 0, unresolved: 0, failures: 0 };
    try {
      await pass({ runId, gymId, from: f, to: t, campaignId: null, dryRun, via: 'admin_replay', counts });
      const at = now();
      await db.transaction(async (trx) => {
        await trx('LoyaltyReconcileRun').where({ id: runId }).update({ status: 'finished', finishedAt: at, heartbeatAt: at, counts: JSON.stringify({ ...counts, passes: 1 }), passes: 1, finalisable: false, watermarkAt: at });
        await audit(trx, { at, actor, action: dryRun ? 'loyalty.reconcile_previewed' : 'loyalty.reconcile_run', target: runId, reason, after: { gymId, from: f, to: t, ...counts } });
      });
      return { run: plain(await db('LoyaltyReconcileRun').where({ id: runId }).first()) };
    } catch (err) {
      await db('LoyaltyReconcileRun').where({ id: runId, status: 'running' }).update({ status: 'failed', error: String(err?.message || err).slice(0, 500), finishedAt: now(), counts: JSON.stringify(counts) });
      if (err?.code === 'processing_paused') return fail('processing_paused', 409, { runId });
      throw err;
    }
  }

  // ── reads (M4B) ───────────────────────────────────────────────────────────
  async function listRuns({ campaignId, gymId, status, page = 1, pageSize = 50 }) {
    const size = Math.min(Math.max(Number(pageSize) || 50, 1), 200);
    const p = Math.max(Number(page) || 1, 1);
    let q = db('LoyaltyReconcileRun');
    if (campaignId) q = q.where({ campaignId });
    if (gymId) q = q.where({ gymId });
    if (status) q = q.where({ status });
    const total = Number((await q.clone().count({ n: '*' }).first()).n);
    const runs = (await q.orderBy('startedAt', 'desc').limit(size).offset((p - 1) * size)).map(plain);
    return { runs, page: p, pageSize: size, total };
  }

  async function getRun(runId) {
    const run = plain(await db('LoyaltyReconcileRun').where({ id: runId }).first());
    if (!run) return fail('run_not_found', 404);
    const items = (await db('LoyaltyReconcileItem').where({ runId }).orderBy('openedAt')).map(plain);
    return { run, items };
  }

  /** What stands between a campaign and finalisation, now. */
  async function finalisationBlockers(campaignId) {
    const c = plain(await db('LoyaltyCampaign').where({ id: campaignId }).first());
    if (!c) return fail('campaign_not_found', 404);
    const blockers = [];
    const at = now();
    if (c.status !== 'closing') blockers.push({ code: FINAL_CAMPAIGN_STATUSES.includes(c.status) ? 'already_finalised' : 'not_closing', status: c.status });
    if (c.attendanceCutoffAt && +at < +new Date(c.attendanceCutoffAt)) blockers.push({ code: 'window_open' });
    const run = plain(await db('LoyaltyReconcileRun').where({ campaignId, status: 'finished', finalisable: true }).orderBy('finishedAt', 'desc').first());
    const current = await fingerprint(db, campaignId);
    if (!run) blockers.push({ code: 'awaiting_reconciliation' });
    else if (run.sourceFingerprint !== current) blockers.push({ code: 'stale_reconciliation', runId: run.id, runFinishedAt: run.finishedAt });
    const openItems = await db('LoyaltyReconcileItem').where({ campaignId, status: 'open' }).groupBy('kind').select('kind').count({ n: '*' });
    for (const r of openItems) blockers.push({ code: 'open_items', kind: r.kind, count: Number(r.n) });
    const running = await db('LoyaltyReconcileRun').where({ campaignId, status: 'running' }).first('id');
    if (running) blockers.push({ code: 'run_in_progress', runId: running.id });
    const inventory = await inventoryCheck(db, c, null, true, at);
    if (!inventory.consistent) blockers.push({ code: 'inventory_inconsistent', ...inventory });
    const pending = Number((await db('LoyaltyCompletion').where({ campaignId, status: 'pending_issuance' }).count({ n: '*' }).first()).n);
    return { campaignId, status: c.status, attendanceCutoffAt: c.attendanceCutoffAt, finalisable: blockers.length === 0, blockers, protected: { completedAwaitingIssuance: pending } };
  }

  /**
   * Investigate a member's possibly-missing stamps at a gym: each visit in the period with the processor's decision now
   * (dry run, nothing written). Data minimised: no other member, no payment or membership data.
   */
  async function investigateMissing({ userId, gymId, from, to }) {
    if (!userId || !gymId) return fail('validation_failed', 422, { fields: [{ path: 'userId', code: 'required' }, { path: 'gymId', code: 'required' }] });
    const f = from ? new Date(from) : new Date(+now() - 90 * 86_400_000);
    const t = to ? new Date(to) : now();
    if (Number.isNaN(+f) || Number.isNaN(+t) || +t <= +f) return fail('validation_failed', 422, { fields: [{ path: 'window', code: 'invalid' }] });
    const visits = await db('Checkin').where({ memberId: userId, gymId }).where('timestamp', '>=', f).where('timestamp', '<', t)
      .orderBy('timestamp').limit(500).select('id', 'timestamp', 'status', 'source', 'subscriptionType', 'businessDate');
    const out = [];
    for (const v of visits) {
      const ledger = await db('LoyaltyStampEntry').where({ checkinId: v.id }).orderBy('createdAt').select('campaignId', 'entryType', 'delta', 'createdAt');
      const decision = await stamps.syncCheckin(v.id, { dryRun: true });
      out.push({ checkinId: v.id, at: v.timestamp, status: v.status || 'valid', source: v.source, subscriptionType: v.subscriptionType, ledger, decision: decision?.results ?? decision });
    }
    return { userId, gymId, from: f, to: t, visits: out };
  }

  /** Monitoring counts (M4D). */
  async function monitoring() {
    const at = now();
    const overdue = new Date(+at - opt.overdueItemDays * 86_400_000);
    const count = async q => Number((await q.count({ n: '*' }).first()).n);
    const itemsByKind = Object.fromEntries((await db('LoyaltyReconcileItem').where({ status: 'open' }).groupBy('kind').select('kind').count({ n: '*' })).map(r => [r.kind, Number(r.n)]));
    const closing = (await db('LoyaltyCampaign').where({ status: 'closing' }).select('id', 'attendanceCutoffAt')).map(plain);
    let stale = 0;
    for (const c of closing) {
      const run = await db('LoyaltyReconcileRun').where({ campaignId: c.id, status: 'finished', finalisable: true }).orderBy('finishedAt', 'desc').first('sourceFingerprint');
      if (run && run.sourceFingerprint !== await fingerprint(db, c.id)) stale += 1;
    }
    const duplicateStamps = Number((await db.raw(`SELECT count(*)::int AS n FROM (
      SELECT s."userId", s."gymId", s."businessDate" FROM "LoyaltyStampEntry" s
      WHERE s."entryType" IN ('earn','restore') AND NOT EXISTS (SELECT 1 FROM "LoyaltyStampEntry" r WHERE r."reversesEntryId" = s.id)
      GROUP BY 1, 2, 3 HAVING count(*) > 1) d`)).rows[0].n);
    const inventoryMismatches = Number((await db.raw(`SELECT count(*)::int AS n FROM "LoyaltyCampaign" c WHERE c."committedCount" <>
      (SELECT count(*) FROM "LoyaltyReward" r WHERE r."campaignId" = c.id AND r.status IN (${COMMITTED_REWARD_STATUSES.map(() => '?').join(',')}))`, COMMITTED_REWARD_STATUSES)).rows[0].n);
    // D-R28: targets are reminders; nothing here releases a reservation or resolves a case.
    const cases = (await db('LoyaltyReconcileItem').where({ status: 'open', kind: 'fraud_investigation' }).orderBy('openedAt').limit(1000)).map(plain)
      .map(i => ({ openedAt: i.openedAt, ...investigationStatus(i, { now: at, targets: opt.investigationTargets }) }));
    const overdueStep = k => cases.filter(x => x.overdue[k]).length;
    // D-R27: members who joined one campaign again and again.
    const repeated = (await db.raw(`SELECT count(*)::int AS pairs, coalesce(max(n), 0)::int AS most FROM (
      SELECT count(*) AS n FROM "LoyaltyEnrolment" WHERE "userId" IS NOT NULL GROUP BY "campaignId", "userId" HAVING count(*) >= ?) x`, [opt.repeatedPeriods])).rows[0];
    return {
      at,
      investigations: { open: cases.length, oldestOpenedAt: cases[0]?.openedAt ?? null, targets: opt.investigationTargets,
        overdue: { start: overdueStep('start'), escalate: overdueStep('escalate'), resolve: overdueStep('resolve'), seniorReview: overdueStep('seniorReview') } },
      repeatedReEnrolments: { threshold: opt.repeatedPeriods, memberCampaignPairs: repeated.pairs, mostPeriods: repeated.most },
      openItems: itemsByKind,
      overdueItems: await count(db('LoyaltyReconcileItem').where({ status: 'open' }).where('openedAt', '<', overdue)),
      reactionFailures: { openItems: itemsByKind.processing_failure || 0, inProcess: stamps.counters?.().failures ?? null },
      uncertainAvailability: { openItems: itemsByKind.uncertain_availability || 0, openUnknownPeriods: await count(db('LoyaltyAvailabilityPeriod').where({ kind: 'availability_unknown' }).whereNull('endedAt').whereNull('voidedAt')) },
      runs: {
        running: await count(db('LoyaltyReconcileRun').where({ status: 'running' })),
        leaseExpired: await count(db('LoyaltyReconcileRun').where({ status: 'running' }).where('heartbeatAt', '<', new Date(+at - opt.leaseMs))),
        failedLast7Days: await count(db('LoyaltyReconcileRun').where({ status: 'failed' }).where('startedAt', '>', new Date(+at - 7 * 86_400_000))),
      },
      pendingFinalisation: { campaigns: closing.length, oldestCutoffAt: closing.map(c => c.attendanceCutoffAt).sort()[0] ?? null, staleResults: stale },
      disputes: await count(db('Checkin').whereIn('status', ['disputed', 'flagged']).whereExists(db('LoyaltyStampEntry as s').whereRaw('s."checkinId" = "Checkin".id'))),
      duplicateStamps,
      inventoryMismatches,
      overdueReviews: await count(db('LoyaltyRewardReview').where({ status: 'open' }).where('deadlineAt', '<', at)),
      completedAwaitingIssuance: await count(db('LoyaltyCompletion').where({ status: 'pending_issuance' })),
    };
  }

  /** The scheduled sweep (unregistered): reconcile running and closing campaigns, whole window each, no lookback cap. */
  async function sweep({ limit = 50 } = {}) {
    if (!flags().reconciliation) return { skipped: 'reconciliation_disabled' };
    const ids = await db('LoyaltyCampaign').whereIn('status', ['active', 'paused', 'closing']).orderBy('updatedAt').limit(limit).pluck('id');
    const out = [];
    for (const id of ids) {
      try { out.push({ campaignId: id, ...(await reconcileCampaign({ campaignId: id, trigger: 'schedule' })) }); }
      catch (err) { out.push({ campaignId: id, error: String(err?.message || err).slice(0, 200) }); }
    }
    return { reconciled: out.length, results: out.map(r => ({ campaignId: r.campaignId, runId: r.run?.id ?? r.runId ?? null, finalisable: r.run?.finalisable ?? false, error: r.error ?? null })) };
  }

  return { reconcileCampaign, reconcileGym, listRuns, getRun, finalisationBlockers, investigateMissing, monitoring, sweep, fingerprint: id => fingerprint(db, id) };
}

/**
 * Prepared, NOT REGISTERED job definition (M4D). Registering it is a separate, owner-approved production step.
 * minutes is configurable; each run is retry-safe (idempotent, leased).
 */
export function reconcileJobDefinition({ reconciler, lifecycle, minutes = 60 }) {
  return {
    name: 'loyalty-reconcile', hidden: true, schedule: { type: 'every', minutes },
    async run() {
      const sweep = await reconciler.sweep();
      const life = lifecycle ? await lifecycle.run() : null;
      return { sweep, lifecycle: life && !life.error ? { finalised: life.finalised, awaitingReconciliation: life.awaitingReconciliation } : life };
    },
  };
}
