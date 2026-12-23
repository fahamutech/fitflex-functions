// FitFlex Rewards (Loyalty) · M4 — reconciliation and recovery (E4), finalisation freshness (D-R24), admin replay and
// investigation, monitoring, financial isolation. Real Postgres store (isolated CI database only), synthetic gyms and
// people, a fake clock in 2025 (no overlap with the M2/M3 spec worlds). docs/loyalty-m4-reconciliation-recovery.md.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { ensureInit } from '../functions/index.mjs';
import { LOYALTY_FLAGS, loyaltyFlags } from '../src/shared/feature-flags.mjs';
import { gymGate } from '../src/bootstrap/services.mjs';
import { createLoyaltyCampaignService } from '../src/services/loyalty-campaign-service.mjs';
import { createLoyaltyLifecycleService } from '../src/services/loyalty-lifecycle-service.mjs';
import { createLoyaltyEnrolmentService } from '../src/services/loyalty-enrolment-service.mjs';
import { createLoyaltyStampService } from '../src/services/loyalty-stamp-service.mjs';
import { createLoyaltyReconcileService, reconcileJobDefinition } from '../src/services/loyalty-reconcile-service.mjs';
import { eatDay, eatDayBounds, LOYALTY_CONSENT_VERSION, PROGRAMME_ACTIVATION_ID } from '../src/shared/loyalty-rules.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty M4 specs run only with FITFLEX_USE_CI_DB=1');
assert.match((await db.raw('select current_database() as n')).rows[0].n, /ci/, 'refusing to run outside an isolated CI database');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const DAY = 86_400_000;
const made = { users: [], gyms: [], checkins: [] };
const C = {};
let server; let base;
const silent = { warn: () => {} };

// ── fixtures (as in the M3 specs) ─────────────────────────────────────────────
async function gym() {
  const id = uid('gym_ly4');
  await db('Gym').insert({ id, name: `Loyalty M4 Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories: ['direct'], version: 1, updatedBy: 'spec_admin', reason: 'spec gym (synthetic)' });
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'enablement', entityId: id, gymId: id, toState: 'enabled', actorId: 'spec_admin', actorRole: 'admin', data: JSON.stringify({ stampsEnabled: true, allowedCategories: ['direct'] }), at: new Date('2024-01-01T00:00:00Z') });
  return id;
}
async function user(userType, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName: `Loyalty M4 ${userType}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function visit(memberId, gymId, at, { source = 'member_qr_by_staff', status = 'valid' } = {}) {
  const id = uid('chk');
  await db('Checkin').insert({ id, memberId, gymId, timestamp: at, method: 'gym_scanned', subscriptionType: 'direct_sub', gymTier: 'standard', creditsDeductedTzs: 0,
    visitConsumed: true, status, statusReason: status === 'valid' ? null : 'spec (synthetic)', source, businessDate: eatDay(at) });
  made.checkins.push(id);
  return id;
}
const setCheckin = (id, status) => db('Checkin').where({ id }).update({ status, statusReason: status === 'valid' ? 'reinstated (spec)' : 'spec (synthetic)',
  ...(status === 'voided' ? { voidedAt: new Date(), voidedBy: 'spec_admin', voidReason: 'spec (synthetic)' } : {}) });
async function hit(method, url, claims, body) {
  const h = { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) };
  const res = await fetch(`${base}${url}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
const bi = en => ({ en, sw: `[SW-PENDING] ${en}` });
const live = async enrolmentId => Number((await db('LoyaltyStampEntry').where({ enrolmentId }).sum({ n: 'delta' }).first()).n || 0);
const ALL_ON = ['LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_ENROLMENT', 'LOYALTY_STAMPS', 'LOYALTY_RECONCILIATION', 'LOYALTY_ADMIN_REPLAY'];
const flagsOn = (list = ALL_ON) => { for (const f of LOYALTY_FLAGS) delete process.env[f]; for (const f of list) process.env[f] = 'true'; };

/** A synthetic campaign in `month` of 2025 (each test its own month), with services on one fake clock. */
async function world({ month, stampsRequired = 3, inventoryTotal = 20 }) {
  const g = await gym();
  const owner = { id: await user('gym_operator', { gymIds: [g] }), role: 'owner', gymIds: [g] };
  const mm = String(month).padStart(2, '0');
  let now = new Date(`2025-${mm}-01T06:00:00Z`);
  const clock = () => now;
  const svc = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const enrol = createLoyaltyEnrolmentService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const stamps = createLoyaltyStampService({ db, flags: loyaltyFlags, now: clock, log: silent });
  const rec = createLoyaltyReconcileService({ db, stamps, flags: loyaltyFlags, now: clock, log: silent, options: { batchSize: 3 } });
  const life = createLoyaltyLifecycleService({ db, gymGate, flags: loyaltyFlags, now: clock, reconciler: rec });
  let c = (await svc.createDraft({ actor: owner, gymId: g, body: {
    name: bi('Visit 3 times'), description: bi('A stamp per visit'), rewardName: bi('Gym towel'), rewardDescription: bi('One towel'), terms: bi('One reward per member.'),
    stampsRequired, rewardValidityDays: 30, inventoryTotal, estimatedCostTzs: 15000, startsAt: `2025-${mm}-02`, endsAt: `2025-${mm}-27` } })).campaign;
  assert.ok(c, 'draft created');
  c = (await svc.submit({ actor: owner, gymId: g, campaignId: c.id, body: { version: c.version } })).campaign;
  c = (await svc.approve({ actor: { id: C.adminId, role: 'admin' }, campaignId: c.id, body: { version: c.version, passExposureAcknowledged: true, passExposureNote: 'Spec: Pass exposure checked (M7-1B G11)' } })).campaign;
  now = new Date(+eatDayBounds(`2025-${mm}-02`).start + 60_000);
  process.env.LOYALTY_LIFECYCLE = 'true';
  await life.run();
  c = await db('LoyaltyCampaign').where({ id: c.id }).first();
  assert.equal(c.status, 'active');
  const termsId = (await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first()).id;
  return { g, c, termsId, mm, clock, set: d => { now = new Date(d); }, enrol, stamps, rec, life, end: eatDayBounds(`2025-${mm}-27`).end };
}
const day = (w, d, hour = 9, minute = 0) => new Date(Date.UTC(2025, Number(w.mm) - 1, d, hour - 3, minute)); // EAT
async function joined(w, at) {
  const u = await user('member');
  await db('Subscription').insert({ id: uid('sub'), memberId: u, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: day(w, 1, 4), cycleStartedAt: day(w, 1, 4),
    renewsAt: day(w, 28, 4), expiresAt: day(w, 28, 4), homeGymId: w.g, createdAt: day(w, 1, 4) });
  w.set(at);
  const r = await w.enrol.enrol({ actor: { id: u, role: 'member' }, campaignId: w.c.id, body: { termsId: w.termsId, acceptTerms: true, consentVersion: LOYALTY_CONSENT_VERSION, idempotencyKey: uid('join') } });
  assert.ok(r.enrolment, JSON.stringify(r));
  return { u, e: r.enrolment.enrolmentId };
}
/** Close the campaign at its end (lifecycle), with the clock after the cut-off. */
async function closeAt(w, at) {
  w.set(at);
  const saved = process.env.LOYALTY_RECONCILIATION;
  delete process.env.LOYALTY_RECONCILIATION; // close only; reconciliation is driven by each test
  await w.life.run();
  if (saved) process.env.LOYALTY_RECONCILIATION = saved;
  assert.equal((await db('LoyaltyCampaign').where({ id: w.c.id }).first()).status, 'closing');
}
async function moneyCounts() {
  const { rows } = await db.raw(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
    AND table_name ~* '(checkin|subscription|payment|payout|settlement|invoice|benefitconsumption|passpurchase|wallet|clawback|statement)' ORDER BY 1`);
  const out = {};
  for (const { table_name: t } of rows) out[t] = Number((await db(t).count({ n: '*' }).first()).n);
  return out;
}

before(async () => {
  flagsOn();
  // Platform-history events have no gym; remember which existed so teardown removes only the ones this file's runs made.
  C.platformBefore = await db('LoyaltyEvent').where({ entityType: 'platform' }).pluck('id');
  // D-R26: Rewards counts as first activated before every spec world (removed in teardown).
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'availability', entityId: PROGRAMME_ACTIVATION_ID, toState: 'activated', actorId: 'spec_admin', actorRole: 'admin', reason: 'spec',
    data: JSON.stringify({ recordedAt: '2024-01-01T00:00:00Z' }), at: new Date('2024-01-01T00:00:00Z') });
  C.adminId = await user('admin', { portalUser: true, aclPermissions: ['loyalty'] });
  C.admin = { sub: C.adminId, userType: 'admin', portalUser: true, aclPermissions: ['loyalty'] };
  C.adminNoScope = { sub: await user('admin', { portalUser: true, aclPermissions: ['gyms'] }), userType: 'admin', portalUser: true, aclPermissions: ['gyms'] };
  const functionsDir = path.join(root, 'functions');
  const functions = {};
  for (const file of fs.readdirSync(functionsDir).filter(f => f.endsWith('.mjs') && f !== 'index.mjs').sort()) {
    const mod = await import(path.join(functionsDir, file));
    for (const [name, d] of Object.entries(mod)) if (d && typeof d === 'object' && (d.onRequest || d.onGuard)) functions[name] = d;
  }
  const app = express();
  app.use(express.json());
  mountGuards(Object.keys(functions).filter(k => functions[k].onGuard), functions, app);
  mountHttpRoutes(Object.keys(functions).filter(k => functions[k].onRequest), functions, app);
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => flagsOn());

after(async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  // Test teardown only: append-only and no-delete guards bypassed with session_replication_role (isolated CI database).
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    const c = trx('LoyaltyCampaign').whereIn('gymId', made.gyms).select('id');
    await trx('LoyaltyReconcileItem').whereIn('gymId', made.gyms).orWhereIn('userId', made.users).del();
    await trx('LoyaltyCompletion').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyRewardReview').whereIn('rewardId', trx('LoyaltyReward').whereIn('gymId', made.gyms).select('id')).del();
    await trx('LoyaltyEnrolmentAttempt').whereIn('campaignId', c).del();
    await trx('LoyaltyStampDayClaim').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyStampEntry').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyReward').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyEnrolment').whereIn('campaignId', c).del();
    await trx('LoyaltyCampaignTerms').whereIn('campaignId', c).del();
    await trx('LoyaltyEvent').where({ entityType: 'platform' }).whereNotIn('id', C.platformBefore).del();
    await trx('LoyaltyEvent').where({ entityId: PROGRAMME_ACTIVATION_ID }).del();
    await trx('LoyaltyEvent').whereIn('gymId', made.gyms).del();
    const ids = (await c).map(r => r.id);
    await trx('LoyaltyCampaign').whereIn('id', ids).update({ finaliseRunId: null, finalisedAt: null });
    await trx('LoyaltyReconcileRun').whereIn('campaignId', ids).orWhereIn('gymId', made.gyms).del();
    await trx('LoyaltyCampaign').whereIn('id', ids).del();
    await trx('LoyaltyAvailabilityPeriod').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyGymEnablement').whereIn('gymId', made.gyms).del();
    await trx('Checkin').whereIn('id', made.checkins).orWhereIn('gymId', made.gyms).del();
    await trx('Subscription').whereIn('memberId', made.users).del();
  });
  await db('AuditLog').where('action', 'like', 'loyalty.%').whereIn('actor', made.users).del();
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await new Promise(resolve => server.close(resolve));
  await db.destroy();
});

// ── Flags ─────────────────────────────────────────────────────────────────────

test('flags: reconciliation needs LOYALTY + LOYALTY_STAMPS + LOYALTY_RECONCILIATION; admin runs also LOYALTY_ADMIN_REPLAY; all off by default', async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  const f = loyaltyFlags();
  assert.equal(f.reconciliation, false); assert.equal(f.adminReplay, false);
  assert.equal((await hit('GET', '/admin/loyalty/monitoring', C.admin)).status, 404);
  flagsOn(['LOYALTY', 'LOYALTY_RECONCILIATION']);
  assert.equal(loyaltyFlags().reconciliation, false, 'needs LOYALTY_STAMPS');
  flagsOn(['LOYALTY', 'LOYALTY_STAMPS', 'LOYALTY_RECONCILIATION']);
  assert.equal((await hit('GET', '/admin/loyalty/monitoring', C.admin)).status, 200);
  assert.equal((await hit('POST', '/admin/loyalty/campaigns/lcp_x/reconcile', C.admin, { reason: 'test run' })).body.error, 'feature_disabled', 'writes need LOYALTY_ADMIN_REPLAY');
  flagsOn();
  assert.equal((await hit('GET', '/admin/loyalty/monitoring', C.adminNoScope)).status, 403, 'admin ACL loyalty');
  assert.equal((await hit('GET', '/admin/loyalty/monitoring')).status, 401);
  const rec = createLoyaltyReconcileService({ db, stamps: null, flags: () => ({ reconciliation: false }), log: silent });
  assert.equal((await rec.reconcileCampaign({ campaignId: 'x' })).error, 'reconciliation_disabled');
  assert.deepEqual(await rec.sweep(), { skipped: 'reconciliation_disabled' });
});

// ── E4: recovery ──────────────────────────────────────────────────────────────

test('E4 recovery: visits missed while the processor was off are stamped later; repeats change nothing; missed status changes are applied however late', async () => {
  const w = await world({ month: 1, stampsRequired: 10 });
  const a = await joined(w, day(w, 2, 8));
  // The visits happen with no realtime processing (rows inserted directly: no hook, as if the hook had failed).
  const v = [];
  for (const d of [3, 4, 5, 6, 7, 8, 9]) v.push(await visit(a.u, w.g, day(w, d, 9)));
  const excluded = await visit(a.u, w.g, day(w, 10, 9), { source: 'owner_manual' });
  w.set(day(w, 12, 9));
  const r1 = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(r1.status, 'finished'); assert.equal(r1.counts.allocated, 7); assert.equal(r1.counts.examined, 8, 'every check-in at the gym in the window, in batches of 3');
  assert.equal(r1.finalisable, false, 'an active campaign is never finalisable');
  assert.equal(await live(a.e), 7);
  assert.equal((await db('LoyaltyStampEntry').where({ checkinId: v[0] }).first()).via, 'reconcile');
  assert.equal((await db('LoyaltyStampEntry').where({ checkinId: excluded })).length, 0, 'a replay never bypasses eligibility');
  const r2 = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(r2.counts.allocated, 0); assert.equal(r2.counts.duplicatesIgnored, 7); assert.equal(r2.passes, 1);
  // A status change whose hook never ran, long after the visit (no fixed lookback): reversed; then reinstated.
  await setCheckin(v[0], 'voided');
  await setCheckin(v[1], 'disputed');
  w.set(day(w, 26, 9));
  const r3 = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(r3.counts.reversed, 2); assert.equal(await live(a.e), 5);
  await setCheckin(v[1], 'valid');
  const r4 = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(r4.counts.restored, 1); assert.equal(await live(a.e), 6);
  assert.equal(Number((await db('LoyaltyStampEntry').where({ enrolmentId: a.e }).count({ n: '*' }).first()).n), 7 + 2 + 1, 'append-only: earns, reversals, one restore');
});

test('E4 preview, leases and concurrency: a preview writes nothing; one run per campaign at a time; an abandoned run is failed after its lease', async () => {
  const w = await world({ month: 2 });
  const a = await joined(w, day(w, 2, 8));
  await visit(a.u, w.g, day(w, 3, 9));
  w.set(day(w, 4, 9));
  const p = (await w.rec.reconcileCampaign({ campaignId: w.c.id, trigger: 'admin_preview', actor: { id: C.adminId, role: 'admin' }, reason: 'look first' })).run;
  assert.equal(p.dryRun, true); assert.equal(p.counts.allocated, 1, 'the preview says what would be stamped'); assert.equal(p.finalisable, false);
  assert.equal(await live(a.e), 0, 'nothing written by a preview');
  assert.ok(await db('AuditLog').where({ action: 'loyalty.reconcile_previewed', target: p.id }).first());
  // Concurrent runs: one runs, the others are told a run is in progress (or run after it); never two at once.
  const results = await Promise.all([1, 2, 3].map(() => w.rec.reconcileCampaign({ campaignId: w.c.id })));
  assert.ok(results.some(r => r.run?.status === 'finished'));
  for (const r of results) assert.ok(r.run || r.error === 'run_in_progress', JSON.stringify(r));
  assert.equal(await live(a.e), 1, 'one stamp whatever the concurrency');
  // An interrupted run (no heartbeat for longer than the lease) is marked failed when the next run starts.
  const ghost = uid('lrr');
  await db('LoyaltyReconcileRun').insert({ id: ghost, campaignId: w.c.id, trigger: 'schedule', requestedBy: 'spec', windowFrom: w.c.startsAt, windowTo: w.c.endsAt, status: 'running',
    startedAt: new Date(+w.clock() - 60 * 60_000), heartbeatAt: new Date(+w.clock() - 30 * 60_000) });
  const after = await w.rec.reconcileCampaign({ campaignId: w.c.id });
  assert.equal(after.run.status, 'finished');
  const g = await db('LoyaltyReconcileRun').where({ id: ghost }).first();
  assert.equal(g.status, 'failed'); assert.equal(g.error, 'lease_expired');
  await assert.rejects(db('LoyaltyReconcileRun').insert({ id: uid('lrr'), campaignId: w.c.id, trigger: 'admin_preview', dryRun: false, requestedBy: 's', windowFrom: w.c.startsAt, windowTo: w.c.endsAt }), /preview_check/);
});

// ── M4C: finalisation ─────────────────────────────────────────────────────────

test('M4C 23:55 / midnight / 00:15: the last-minute visit counts, the after-midnight one never does; finalised only after a fresh covering run', async () => {
  const w = await world({ month: 3, stampsRequired: 2 });
  const a = await joined(w, day(w, 2, 8));
  const b = await joined(w, day(w, 2, 8));
  await visit(a.u, w.g, day(w, 20, 9));
  const lastMinute = await visit(a.u, w.g, day(w, 27, 23, 55));   // 23:55 EAT on the end date
  const afterMidnight = await visit(b.u, w.g, day(w, 28, 0, 15)); // 00:15 EAT the next day
  assert.ok(+new Date(day(w, 27, 23, 55)) < +w.end && +new Date(day(w, 28, 0, 15)) >= +w.end);
  await closeAt(w, new Date(+w.end + 60_000)); // 00:01 EAT: closing, cut-off = midnight
  const early = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(early.finalisable, true, 'started after the cut-off, covering, settled');
  assert.equal(await live(a.e), 2, 'the 23:55 visit was stamped by the reconciler');
  assert.equal((await db('LoyaltyStampEntry').where({ checkinId: afterMidnight })).length, 0, 'the 00:15 visit is outside the window');
  assert.equal((await db('LoyaltyCompletion').where({ enrolmentId: a.e }).first()).status, 'pending_issuance');
  const fin = await w.life.run();
  assert.ok(fin.finalised.includes(w.c.id), JSON.stringify(fin));
  const c = await db('LoyaltyCampaign').where({ id: w.c.id }).first();
  assert.equal(c.status, 'completed');
  // With reconciliation on, the lifecycle reconciles again right before finalising and finalises on that fresh run.
  const used = await db('LoyaltyReconcileRun').where({ id: c.finaliseRunId }).first();
  assert.equal(used.status, 'finished'); assert.equal(used.finalisable, true); assert.ok(+new Date(used.startedAt) >= +w.end);
  assert.ok(used.sourceFingerprint, 'the run carries the fingerprint the database checked when finalising');
  const lifeRun = await db('LoyaltyReconcileRun').where({ campaignId: w.c.id, trigger: 'lifecycle' }).first();
  assert.ok(lifeRun, 'the lifecycle reconciled before finalising'); assert.equal(lifeRun.counts.allocated, 0, 'nothing left to do after the first run');
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: a.e }).first()).status, 'reserved', 'the completed card keeps its reservation for M6');
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: b.e }).first()).status, 'released');
  // After finalisation: a correction never changes the ledger or releases anything again; it becomes an exception item.
  await setCheckin(lastMinute, 'disputed');
  const r = await w.stamps.syncCheckin(lastMinute);
  assert.equal(r.results[0].action, 'reverse', 'the stamp is reversed (evidence kept)');
  assert.ok(await db('LoyaltyReconcileItem').where({ checkinId: lastMinute, kind: 'post_final_correction', status: 'open' }).first());
  assert.equal((await db('LoyaltyCompletion').where({ enrolmentId: a.e }).first()).status, 'revoked');
});

test('M4C D-R24: a late qualifying visit after a successful run makes the run stale; finalisation is refused until the visit is processed first', async () => {
  const w = await world({ month: 4, stampsRequired: 2 });
  const a = await joined(w, day(w, 2, 8));
  await visit(a.u, w.g, day(w, 10, 9));
  await closeAt(w, new Date(+w.end + 60_000));
  const ok = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(ok.finalisable, true);
  assert.equal(await live(a.e), 1);
  // The delayed check-in arrives (recorded late, visit at 23:50 on the last day) after the successful run.
  await visit(a.u, w.g, day(w, 27, 23, 50));
  // The finaliser with reconciliation off: stale, nothing released.
  delete process.env.LOYALTY_RECONCILIATION;
  w.set(new Date(+w.clock() + 60_000));
  const waiting = await w.life.run();
  assert.deepEqual(waiting.awaitingReconciliation.find(x => x.campaignId === w.c.id), { campaignId: w.c.id, code: 'stale_reconciliation', runId: ok.id });
  // And the database refuses a direct finalisation on the stale run.
  await assert.rejects(db('LoyaltyCampaign').where({ id: w.c.id }).update({ status: 'completed', finaliseRunId: ok.id, finalisedAt: new Date() }), /stale/);
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: a.e }).first()).status, 'reserved');
  // With reconciliation on, the lifecycle reconciles first: the late visit is stamped (card completes), then it finalises.
  process.env.LOYALTY_RECONCILIATION = 'true';
  const done = await w.life.run();
  assert.ok(done.finalised.includes(w.c.id), JSON.stringify(done));
  assert.equal(await live(a.e), 2);
  assert.equal((await db('LoyaltyCompletion').where({ enrolmentId: a.e }).first()).status, 'pending_issuance');
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: a.e }).first()).status, 'reserved', 'attendance processed before any release');
  const stamped = await db('LoyaltyStampEntry').where({ enrolmentId: a.e, entryType: 'earn' }).max({ t: 'createdAt' }).first();
  const finalisedAt = (await db('LoyaltyCampaign').where({ id: w.c.id }).first()).finalisedAt;
  assert.ok(+new Date(stamped.t) <= +new Date(finalisedAt));
});

test('M4C blockers: open items, failed or partial runs, previews and changed availability all prevent finalisation; resolving and re-running clears them', async () => {
  const w = await world({ month: 5 });
  const a = await joined(w, day(w, 2, 8));
  await visit(a.u, w.g, day(w, 6, 9));
  // An "unknown" availability record makes that visit uncertain: an item, no stamp.
  w.set(day(w, 20, 9));
  const p = await w.enrol.recordAvailability({ actor: { id: C.adminId, role: 'admin' }, body: { scope: 'gym', gymId: w.g, kind: 'availability_unknown', startedAt: day(w, 6, 0).toISOString(), endedAt: day(w, 6, 23).toISOString(), reason: 'logs lost (synthetic)' } });
  assert.ok(p.period);
  await closeAt(w, new Date(+w.end + 60_000));
  let run = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(run.finalisable, false); assert.ok(run.counts.blockers.includes('open_items'));
  let blockers = await w.rec.finalisationBlockers(w.c.id);
  assert.equal(blockers.finalisable, false);
  assert.ok(blockers.blockers.some(x => x.code === 'open_items' && x.kind === 'uncertain_availability'));
  // A partial replay window is never finalisable, nor is a preview.
  const partial = (await w.rec.reconcileCampaign({ campaignId: w.c.id, trigger: 'admin_replay', actor: { id: C.adminId, role: 'admin' }, reason: 'one day', windowFrom: day(w, 6, 0), windowTo: day(w, 7, 0) })).run;
  assert.equal(partial.finalisable, false); assert.ok(partial.counts.blockers.includes('window_not_covered'));
  // FitFlex establishes what happened (a technical outage, so the visit qualifies) and resolves the item.
  await w.enrol.voidAvailability({ actor: { id: C.adminId, role: 'admin' }, periodId: p.period.id, body: { reason: 'logs recovered: it was an outage' } });
  await w.enrol.recordAvailability({ actor: { id: C.adminId, role: 'admin' }, body: { scope: 'gym', gymId: w.g, kind: 'technical_outage', startedAt: day(w, 6, 0).toISOString(), endedAt: day(w, 6, 23).toISOString(), reason: 'outage (synthetic)' } });
  const item = await db('LoyaltyReconcileItem').where({ campaignId: w.c.id, kind: 'uncertain_availability', status: 'open' }).first();
  await w.enrol.resolveItem({ actor: { id: C.adminId, role: 'admin' }, itemId: item.id, body: { resolution: 'stamp_allocated', reason: 'eligible after the outage was confirmed' } });
  // The earlier run is now stale (availability and items changed): the database refuses it.
  await assert.rejects(db('LoyaltyCampaign').where({ id: w.c.id }).update({ status: 'completed', finaliseRunId: run.id, finalisedAt: new Date() }), /stale|finalisation needs/);
  run = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(run.finalisable, true, JSON.stringify(run.counts));
  assert.equal(await live(a.e), 1, 'the stamp came from the reconciler, after the eligibility re-check');
  blockers = await w.rec.finalisationBlockers(w.c.id);
  assert.deepEqual(blockers.blockers, []);
  assert.ok((await w.life.run()).finalised.includes(w.c.id));
});

test('M4C inventory: a counter that disagrees with the reservations is reported and blocks finalisation', async () => {
  const w = await world({ month: 6 });
  await joined(w, day(w, 2, 8));
  await closeAt(w, new Date(+w.end + 60_000));
  // Synthetic corruption (database triggers bypassed): the counter says 2, one reservation exists.
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyCampaign').where({ id: w.c.id }).update({ committedCount: 2 });
  });
  const run = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(run.finalisable, false); assert.equal(run.counts.inventory.consistent, false);
  assert.ok(await db('LoyaltyReconcileItem').where({ campaignId: w.c.id, kind: 'inventory_mismatch', status: 'open' }).first());
  assert.ok((await w.rec.monitoring()).inventoryMismatches >= 1);
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyCampaign').where({ id: w.c.id }).update({ committedCount: 1 });
  });
});

// ── M4B: admin routes ─────────────────────────────────────────────────────────

test('M4B admin routes: campaign run with reason and audit, preview, gym replay, history, blockers, missing-stamp investigation, monitoring', async () => {
  const w = await world({ month: 7 });
  const a = await joined(w, day(w, 2, 8));
  const v1 = await visit(a.u, w.g, day(w, 3, 9));
  await visit(a.u, w.g, day(w, 4, 9), { source: 'owner_manual' });
  const url = `/admin/loyalty/campaigns/${w.c.id}/reconcile`;
  assert.equal((await hit('POST', url, C.admin, {})).status, 422, 'a reason is required');
  const pv = await hit('POST', url, C.admin, { reason: 'Member says a stamp is missing', dryRun: true });
  assert.equal(pv.status, 201, JSON.stringify(pv.body)); assert.equal(pv.body.run.dryRun, true);
  assert.equal(await live(a.e), 0);
  const inv = await hit('GET', `/admin/loyalty/investigations/missing-stamps?userId=${a.u}&gymId=${w.g}&from=${day(w, 1).toISOString()}&to=${day(w, 27).toISOString()}`, C.admin);
  assert.equal(inv.status, 200);
  assert.equal(inv.body.visits.length, 2);
  assert.equal(inv.body.visits[0].decision[0].action, 'earn'); assert.equal(inv.body.visits[1].decision[0].reason, 'source_not_qualifying');
  const text = JSON.stringify(inv.body);
  for (const secret of ['estimatedCostTzs', 'paymentRef', 'creditsDeductedTzs', 'displayName']) assert.ok(!text.includes(secret), secret);
  const run = await hit('POST', url, { ...C.admin }, { reason: 'Recover the missing stamp' });
  assert.equal(run.status, 201); assert.equal(run.body.run.counts.allocated, 1);
  assert.equal((await db('LoyaltyStampEntry').where({ checkinId: v1 }).first()).runId, run.body.run.id);
  const audit = await db('AuditLog').where({ action: 'loyalty.reconcile_run', target: run.body.run.id }).first();
  assert.equal(audit.actor, C.adminId); assert.equal(audit.reason, 'Recover the missing stamp');
  const gymRun = await hit('POST', `/admin/loyalty/gyms/${w.g}/reconcile`, C.admin, { reason: 'Outage replay', from: day(w, 1).toISOString(), to: day(w, 27).toISOString() });
  assert.equal(gymRun.status, 201, JSON.stringify(gymRun.body)); assert.equal(gymRun.body.run.scopeType, 'gym'); assert.equal(gymRun.body.run.finalisable, false);
  assert.equal(await live(a.e), 1, 'a gym replay changes nothing twice');
  const hist = await hit('GET', `/admin/loyalty/reconcile/runs?campaignId=${w.c.id}`, C.admin);
  assert.equal(hist.status, 200); assert.equal(hist.body.total, 2);
  assert.equal((await hit('GET', `/admin/loyalty/reconcile/runs/${run.body.run.id}`, C.admin)).body.run.id, run.body.run.id);
  const bl = await hit('GET', `/admin/loyalty/campaigns/${w.c.id}/finalisation-blockers`, C.admin);
  assert.ok(bl.body.blockers.some(x => x.code === 'not_closing'));
  const mon = await hit('GET', '/admin/loyalty/monitoring', C.admin);
  assert.equal(mon.status, 200);
  for (const k of ['openItems', 'overdueItems', 'reactionFailures', 'uncertainAvailability', 'runs', 'pendingFinalisation', 'disputes', 'duplicateStamps', 'inventoryMismatches', 'overdueReviews', 'completedAwaitingIssuance']) assert.ok(k in mon.body, k);
  assert.equal(mon.body.duplicateStamps, 0, 'never two live stamps for one member, gym and day');
});

// ── E5 / job ──────────────────────────────────────────────────────────────────

test('E5 financial isolation: reconciliation, replay and finalisation change no payment, subscription, settlement, payout or check-in record', async () => {
  const w = await world({ month: 8, stampsRequired: 2 });
  const a = await joined(w, day(w, 2, 8));
  const v = [await visit(a.u, w.g, day(w, 3, 9)), await visit(a.u, w.g, day(w, 4, 9))];
  const rows = await db('Checkin').whereIn('id', v).orderBy('id');
  const before = await moneyCounts();
  await closeAt(w, new Date(+w.end + 60_000));
  await w.rec.reconcileCampaign({ campaignId: w.c.id });
  await w.rec.reconcileGym({ gymId: w.g, from: day(w, 1), to: day(w, 28), actor: { id: C.adminId, role: 'admin' }, reason: 'spec' });
  assert.ok((await w.life.run()).finalised.includes(w.c.id));
  assert.deepEqual(await moneyCounts(), before);
  assert.deepEqual(await db('Checkin').whereIn('id', v).orderBy('id'), rows, 'check-ins untouched');
  const src = fs.readFileSync(path.join(root, 'src/services/loyalty-reconcile-service.mjs'), 'utf8');
  const writes = [...src.matchAll(/(?:trx|q|db)\('([A-Za-z]+)'\)[^;\n]*\.(?:insert|update|del)\(/g)].map(m => m[1]);
  for (const t of writes) assert.ok(t.startsWith('Loyalty') || t === 'AuditLog', `reconciler writes ${t}`);
});

test('job: a prepared reconciliation job definition exists and is NOT registered; it is retry-safe', async () => {
  const services = fs.readFileSync(path.join(root, 'src/bootstrap/services.mjs'), 'utf8');
  assert.ok(!/reconcileJobDefinition\(/.test(services), 'not registered in services.mjs');
  assert.ok(!/['"]loyalty-reconcile['"]/.test(services));
  const calls = [];
  const job = reconcileJobDefinition({ reconciler: { sweep: async () => { calls.push('sweep'); return { reconciled: 0 }; } }, lifecycle: { run: async () => { calls.push('life'); return { finalised: [], awaitingReconciliation: [] }; } }, minutes: 30 });
  assert.equal(job.name, 'loyalty-reconcile'); assert.deepEqual(job.schedule, { type: 'every', minutes: 30 }); assert.equal(job.hidden, true);
  await job.run(); await job.run();
  assert.deepEqual(calls, ['sweep', 'life', 'sweep', 'life']);
});

// ── Founder decisions D-R26..D-R30 in reconciliation ──────────────────────────

test('D-R26/27/28: a corrected first activation makes a run stale; overdue investigations and repeated joins are counted, and never released', async () => {
  const w = await world({ month: 9 });
  const a = await joined(w, day(w, 2, 8));
  await closeAt(w, new Date(+w.end + 60_000));
  const ok = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(ok.finalisable, true);
  const admin = { id: C.adminId, role: 'admin' };
  assert.ok((await w.enrol.recordActivation({ actor: admin, body: { activatedAt: '2024-01-01T00:00:00Z', reason: 'Re-confirmed (synthetic)' } })).activation);
  assert.ok((await w.rec.finalisationBlockers(w.c.id)).blockers.some(b => b.code === 'stale_reconciliation'));
  const before = await w.rec.monitoring();
  await w.enrol.removeEnrolment({ actor: admin, enrolmentId: a.e, body: { kind: 'suspected_fraud', reason: 'Shared QR suspected' } });
  w.set(new Date(+w.clock() + 15 * DAY));
  const m = await w.rec.monitoring();
  assert.equal(m.investigations.open, before.investigations.open + 1);
  for (const k of ['start', 'escalate', 'resolve', 'seniorReview']) assert.equal(m.investigations.overdue[k], before.investigations.overdue[k] + 1, k);
  assert.equal(m.repeatedReEnrolments.threshold, 3);
  const run = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(run.finalisable, false); assert.ok(run.counts.blockers.includes('open_items'));
  assert.equal((await w.life.run()).finalised.includes(w.c.id), false, 'an overdue investigation still blocks');
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: a.e }).first()).status, 'reserved');
});
