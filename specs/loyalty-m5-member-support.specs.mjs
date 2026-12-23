// FitFlex Rewards (Loyalty) · M5 support — a member's own visits, card details and missing-stamp requests. Real Postgres
// store (isolated CI database only), synthetic data, a fake clock in 2025. docs/loyalty-m5-member-support.md.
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
import { createLoyaltyReconcileService } from '../src/services/loyalty-reconcile-service.mjs';
import { createLoyaltyVisitService, MEMBER_VISIT_REASON } from '../src/services/loyalty-visit-service.mjs';
import { eatDay, eatDayBounds, LOYALTY_CONSENT_VERSION, PROGRAMME_ACTIVATION_ID } from '../src/shared/loyalty-rules.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty M5 specs run only with FITFLEX_USE_CI_DB=1');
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
  const id = uid('gym_ly5');
  await db('Gym').insert({ id, name: `Loyalty M5 Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories: ['direct'], version: 1, updatedBy: 'spec_admin', reason: 'spec gym (synthetic)' });
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'enablement', entityId: id, gymId: id, toState: 'enabled', actorId: 'spec_admin', actorRole: 'admin', data: JSON.stringify({ stampsEnabled: true, allowedCategories: ['direct'] }), at: new Date('2024-01-01T00:00:00Z') });
  return id;
}
async function user(userType, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName: `Loyalty M5 ${userType}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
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
  const visits = createLoyaltyVisitService({ db, stamps, cards: enrol, now: clock });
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
  return { g, c, termsId, mm, clock, set: d => { now = new Date(d); }, enrol, stamps, rec, life, visits, end: eatDayBounds(`2025-${mm}-27`).end };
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


test('visits: pending → stamped → reversed → stamped; the card comes with it; only my own visits', async () => {
  const w = await world({ month: 10, stampsRequired: 3 });
  const a = await joined(w, day(w, 2, 8)); const b = await joined(w, day(w, 2, 8));
  const id = await visit(a.u, w.g, day(w, 3, 9));
  w.set(day(w, 3, 9, 1));
  let r = await w.visits.visit({ userId: a.u, checkinId: id });
  assert.equal(r.visit.status, 'pending'); assert.equal(r.visit.canReport, false, 'a minute later is not "missing"');
  assert.equal(r.card.enrolmentId, a.e); assert.equal(r.card.stamps, 0, 'never shown as earned before it is');
  assert.equal((await w.visits.report({ actor: { id: a.u }, checkinId: id })).error, 'visit_still_processing');
  assert.equal((await db('LoyaltyStampEntry').where({ checkinId: id })).length, 0, 'asking never stamps');
  // Processing switched off: still pending, nothing lost.
  delete process.env.LOYALTY_STAMPS;
  assert.equal((await w.visits.visit({ userId: a.u, checkinId: id })).visit.status, 'pending');
  process.env.LOYALTY_STAMPS = 'true';
  await w.stamps.syncCheckin(id);
  r = await w.visits.visit({ userId: a.u, checkinId: id });
  assert.equal(r.visit.status, 'stamped'); assert.equal(r.card.stamps, 1); assert.equal(+new Date(r.card.lastQualifyingVisitAt), +day(w, 3, 9));
  assert.match(r.card.gymName, /Loyalty M5 Spec/); assert.equal(r.card.rewardName.en, 'Gym towel'); assert.ok(r.card.terms.en);
  await setCheckin(id, 'disputed'); w.set(day(w, 4, 9)); await w.stamps.syncCheckin(id);
  r = await w.visits.visit({ userId: a.u, checkinId: id });
  assert.equal(r.visit.status, 'reversed'); assert.equal(r.card.stamps, 0); assert.equal(r.card.lastQualifyingVisitAt, null);
  await setCheckin(id, 'valid'); w.set(day(w, 5, 9)); await w.stamps.syncCheckin(id);
  assert.equal((await w.visits.visit({ userId: a.u, checkinId: id })).visit.status, 'stamped');
  assert.equal((await w.visits.visit({ userId: b.u, checkinId: id })).error, 'visit_not_found', "another member's visit");
  assert.equal((await w.visits.report({ actor: { id: b.u }, checkinId: id })).error, 'visit_not_found');
  for (const path of [`/me/loyalty/visits/${id}`, '/me/loyalty/visits']) assert.equal((await hit('GET', path)).status, 401);
});

test('missing stamp: one open request per visit, audited, never a stamp; the reconciler settles it; ineligible visits are explained', async () => {
  const w = await world({ month: 11, stampsRequired: 5 });
  const a = await joined(w, day(w, 2, 8));
  const missed = await visit(a.u, w.g, day(w, 3, 9));
  const manual = await visit(a.u, w.g, day(w, 4, 9), { source: 'owner_manual' });
  w.set(day(w, 5, 9));
  const list = (await w.visits.visits({ userId: a.u })).visits;
  assert.deepEqual(list.map(v => [v.checkinId, v.status, v.reason, v.canReport]), [[manual, 'not_counted', 'visit_type', false], [missed, 'pending', null, true]]);
  const actor = { id: a.u, requestId: 'req-1' };
  assert.equal((await w.visits.report({ actor, checkinId: manual })).error, 'visit_not_eligible');
  const both = await Promise.all([w.visits.report({ actor, checkinId: missed }), w.visits.report({ actor, checkinId: missed })]);
  assert.equal(both[0].reference, both[1].reference); assert.equal(both[0].status, 'under_review');
  const items = await db('LoyaltyReconcileItem').where({ checkinId: missed });
  assert.equal(items.length, 1); assert.equal(items[0].kind, 'missing_stamp'); assert.equal(items[0].campaignId, w.c.id);
  assert.equal((await db('AuditLog').where({ action: 'loyalty.missing_stamp_requested', target: items[0].id })).length, 1);
  assert.equal(await live(a.e), 0, 'a request never creates a stamp');
  const r = await w.visits.visit({ userId: a.u, checkinId: missed });
  assert.equal(r.visit.status, 'under_review'); assert.equal(r.visit.reference, items[0].id);
  await w.rec.reconcileCampaign({ campaignId: w.c.id });
  assert.equal((await w.visits.visit({ userId: a.u, checkinId: missed })).visit.status, 'stamped');
  assert.equal((await w.visits.report({ actor, checkinId: missed })).error, 'already_stamped');
});

test('privacy: a removed member sees a neutral reason, and a held visit says nothing about why', async () => {
  const w = await world({ month: 12 });
  const a = await joined(w, day(w, 2, 8));
  await w.enrol.removeEnrolment({ actor: { id: C.adminId, role: 'admin' }, enrolmentId: a.e, body: { kind: 'suspected_fraud', reason: 'Shared QR suspected' } });
  const cards = (await w.enrol.myCards({ userId: a.u, all: true })).cards;
  assert.equal(cards[0].endReason, 'removed_by_fitflex'); assert.ok(!/fraud|investigat/i.test(JSON.stringify(cards)));
  // Every mapped reason is a real processor reason, so a renamed one cannot silently fall back.
  const src = ['src/shared/loyalty-rules.mjs', 'src/services/loyalty-stamp-service.mjs'].map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('');
  for (const k of Object.keys(MEMBER_VISIT_REASON)) assert.ok(src.includes(`'${k}'`), k);
});

test('asked while the stamp is being written: says stamped, never "does not count"', async () => {
  const w = await world({ month: 9 });
  const a = await joined(w, day(w, 2, 8));
  const id = await visit(a.u, w.g, day(w, 3, 9));
  w.set(day(w, 3, 10));
  // The stamp lands between reading the ledger and the dry run (what the check-in hook does in real life).
  const racing = { syncCheckin: async (c, o) => { await w.stamps.syncCheckin(c); return w.stamps.syncCheckin(c, o); } };
  const svc = createLoyaltyVisitService({ db, stamps: racing, cards: w.enrol, now: w.clock });
  const r = await svc.visit({ userId: a.u, checkinId: id });
  assert.equal(r.visit.status, 'stamped'); assert.equal(r.card.stamps, 1);
});

test('contract check: a reinstated visit not restored yet is pending and reportable; with stamping off an ineligible visit is still explained', async () => {
  const w = await world({ month: 8 });
  const a = await joined(w, day(w, 2, 8));
  const id = await visit(a.u, w.g, day(w, 3, 9));
  w.set(day(w, 3, 12)); await w.stamps.syncCheckin(id);
  await setCheckin(id, 'flagged'); w.set(day(w, 4, 9)); await w.stamps.syncCheckin(id);
  assert.equal((await w.visits.visit({ userId: a.u, checkinId: id })).visit.status, 'reversed');
  const log = await w.enrol.stampHistory({ userId: a.u, enrolmentId: a.e });
  assert.deepEqual(log.stamps.map(s => s.reason), [null, 'visit_not_valid'], 'the internal reason stays internal');
  await setCheckin(id, 'valid'); // the restore hook never ran
  const r = await w.visits.visit({ userId: a.u, checkinId: id });
  assert.equal(r.visit.status, 'pending'); assert.equal(r.visit.canReport, true); assert.equal(r.card.enrolmentId, a.e);
  const manual = await visit(a.u, w.g, day(w, 5, 9), { source: 'owner_manual' });
  const real = await visit(a.u, w.g, day(w, 6, 9));
  delete process.env.LOYALTY_STAMPS;
  assert.equal((await w.visits.visit({ userId: a.u, checkinId: manual })).visit.reason, 'visit_type', 'no false promise');
  assert.equal((await w.visits.visit({ userId: a.u, checkinId: real })).visit.status, 'pending');
  assert.equal((await db('LoyaltyStampEntry').where({ checkinId: real })).length, 0, 'a dry run never writes');
  assert.equal((await w.stamps.syncCheckin(real)).skipped, 'processing_paused');
});

// ── A member's claim and finalisation (founder review of M5, Part A) ──────────

async function closeNow(w, at) {
  w.set(at);
  delete process.env.LOYALTY_RECONCILIATION;
  await w.life.run();
  process.env.LOYALTY_RECONCILIATION = 'true';
  assert.equal((await db('LoyaltyCampaign').where({ id: w.c.id }).first()).status, 'closing');
}
const admin = () => ({ id: C.adminId, role: 'admin' });
const period = (w, kind, d) => w.enrol.recordAvailability({ actor: admin(), body: { scope: 'gym', gymId: w.g, kind, startedAt: day(w, d, 0).toISOString(), endedAt: day(w, d, 23).toISOString(), reason: 'spec (synthetic)' } });

test('claim on an uncertain visit belongs to its campaign and blocks that campaign until a person resolves it', async () => {
  const w = await world({ month: 1 });
  const a = await joined(w, day(w, 2, 8));
  const id = await visit(a.u, w.g, day(w, 6, 9));
  w.set(day(w, 20, 9));
  const p = await period(w, 'availability_unknown', 6);
  const claim = await w.visits.report({ actor: { id: a.u }, checkinId: id });
  assert.equal(claim.status, 'under_review');
  const item = await db('LoyaltyReconcileItem').where({ id: claim.reference }).first();
  assert.equal(item.campaignId, w.c.id, 'the claim names its campaign'); assert.equal(item.enrolmentId, a.e);
  // FitFlex establishes the gym was shut on purpose: the visit does not count, but nobody has answered the member yet.
  await w.enrol.voidAvailability({ actor: admin(), periodId: p.period.id, body: { reason: 'facts found' } });
  await period(w, 'gym_disabled', 6);
  await closeNow(w, new Date(+w.end + 60_000));
  assert.equal((await w.life.run()).finalised.includes(w.c.id), false, 'an unanswered claim holds its campaign open');
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: a.e }).first()).status, 'reserved');
  for (const i of await db('LoyaltyReconcileItem').where({ campaignId: w.c.id, status: 'open' })) {
    await w.enrol.resolveItem({ actor: admin(), itemId: i.id, body: { resolution: 'no_stamp', reason: 'gym was closed that day' } });
  }
  assert.ok((await w.life.run()).finalised.includes(w.c.id), 'answered: the campaign can close');
});

test('a claim never holds up another campaign, and goes to the campaign the visit belongs to', async () => {
  const w = await world({ month: 2 }); const other = await world({ month: 2 });
  const a = await joined(w, day(w, 2, 8));
  const id = await visit(a.u, w.g, day(w, 6, 9));
  w.set(day(w, 8, 9));
  await w.visits.report({ actor: { id: a.u }, checkinId: id });
  await closeNow(other, new Date(+other.end + 60_000));
  assert.ok((await other.life.run()).finalised.includes(other.c.id));
});

test('a stamp allocated later answers the ordinary request; a fraud investigation is never closed by it', async () => {
  const w = await world({ month: 3, stampsRequired: 5 });
  const a = await joined(w, day(w, 2, 8));
  const id = await visit(a.u, w.g, day(w, 6, 9));
  w.set(day(w, 7, 9));
  const claim = await w.visits.report({ actor: { id: a.u }, checkinId: id });
  const { investigationItemId } = await w.enrol.removeEnrolment({ actor: admin(), enrolmentId: a.e, body: { kind: 'suspected_fraud', reason: 'spec' } });
  await w.rec.reconcileCampaign({ campaignId: w.c.id });
  const item = await db('LoyaltyReconcileItem').where({ id: claim.reference }).first();
  assert.equal(item.status, 'resolved'); assert.equal(item.resolution, 'stamp_allocated'); assert.match(item.resolvedBy, /^system:/);
  assert.equal((await db('LoyaltyReconcileItem').where({ id: investigationItemId }).first()).status, 'open');
  assert.ok(await db('LoyaltyEvent').where({ entityType: 'item', entityId: claim.reference, toState: 'resolved' }).first());
});

test('claiming, stamping and finalising at once: a claim waits for the finaliser and becomes a correction, never a lost request', async () => {
  const w = await world({ month: 4 });
  const a = await joined(w, day(w, 2, 8));
  await closeNow(w, new Date(+w.end + 60_000));
  const run = (await w.rec.reconcileCampaign({ campaignId: w.c.id })).run;
  assert.equal(run.finalisable, true);
  const late = await visit(a.u, w.g, day(w, 27, 20)); // written late, after the run
  w.set(new Date(+w.clock() + 3 * 3_600_000));
  // The finaliser holds the campaign row; the claim must not slip in between its check and its release.
  let claim; let settled = false;
  await db.transaction(async (trx) => {
    await trx('LoyaltyCampaign').where({ id: w.c.id }).forUpdate().first();
    claim = w.visits.report({ actor: { id: a.u }, checkinId: late }).then(r => { settled = true; return r; });
    await new Promise(r => setTimeout(r, 400));
    assert.equal(settled, false, 'waits for the campaign');
    assert.equal((await db('LoyaltyReconcileItem').where({ checkinId: late })).length, 0);
  });
  const r = await claim;
  assert.equal(r.status, 'under_review');
  // Many at once: one stamp at most, one request at most, and never both left open.
  await Promise.all([w.stamps.syncCheckin(late), w.visits.report({ actor: { id: a.u }, checkinId: late }), w.stamps.syncCheckin(late), w.life.run()]);
  await w.stamps.syncCheckin(late);
  assert.equal((await db('LoyaltyStampEntry').where({ checkinId: late, entryType: 'earn' })).length, 1);
  assert.equal((await db('LoyaltyReconcileItem').where({ checkinId: late, kind: 'missing_stamp', status: 'open' })).length, 0);
});

test('a legitimate visit found after finalisation can still be claimed, as a correction', async () => {
  const w = await world({ month: 5 });
  const a = await joined(w, day(w, 2, 8));
  await closeNow(w, new Date(+w.end + 60_000));
  assert.ok((await w.life.run()).finalised.includes(w.c.id));
  const late = await visit(a.u, w.g, day(w, 20, 9));
  const v = (await w.visits.visit({ userId: a.u, checkinId: late })).visit;
  assert.equal(v.status, 'pending'); assert.equal(v.canReport, true);
  const r = await w.visits.report({ actor: { id: a.u }, checkinId: late });
  assert.equal((await db('LoyaltyReconcileItem').where({ id: r.reference }).first()).kind, 'post_final_correction');
  assert.equal(await live(a.e), 0, 'the closed ledger is unchanged');
});

test('a removed member FitFlex later cleared stays out of that campaign (reinstating is M8) but may join another', async () => {
  const w = await world({ month: 6 }); const w2 = await world({ month: 6 });
  const a = await joined(w, day(w, 2, 8));
  const { investigationItemId } = await w.enrol.removeEnrolment({ actor: admin(), enrolmentId: a.e, body: { kind: 'suspected_fraud', reason: 'spec' } });
  await db('Subscription').insert({ id: uid('sub'), memberId: a.u, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: day(w2, 1, 4), cycleStartedAt: day(w2, 1, 4), renewsAt: day(w2, 28, 4), expiresAt: day(w2, 28, 4), homeGymId: w2.g, createdAt: day(w2, 1, 4) });
  w2.set(day(w2, 5, 8));
  const why = async x => (await x.enrol.eligibility({ userId: a.u, campaignId: x.c.id })).eligibility;
  assert.equal(await why(w2), 'administrative_restriction', 'while the investigation is open');
  await w.enrol.resolveItem({ actor: admin(), itemId: investigationItemId, body: { resolution: 'dismissed', reason: 'cleared' } });
  assert.equal(await why(w2), 'eligible'); assert.equal(await why(w), 'administrative_restriction');
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: a.e }).first()).status, 'reserved', 'kept for the M8 decision');
});

// ── M5 refinements ─────────────────────────────────────────────────────────────

test('refinements: cards carry the gym photo and what the member can do now; pages have no gaps or repeats', async () => {
  const w = await world({ month: 7, inventoryTotal: 20 });
  const small = 'data:image/webp;base64,' + 'A'.repeat(100);
  await db('Gym').where({ id: w.g }).update({ thumbnails: [small] });
  const u = await user('member');
  await db('Subscription').insert({ id: uid('sub'), memberId: u, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: day(w, 1, 4), cycleStartedAt: day(w, 1, 4), renewsAt: day(w, 6, 4), expiresAt: day(w, 6, 4), homeGymId: w.g, createdAt: day(w, 1, 4) });
  w.set(day(w, 2, 8));
  for (let n = 0; n < 5; n += 1) {
    w.set(day(w, 2 + Math.floor(n / 2), 8 + n));
    const r = await w.enrol.enrol({ actor: { id: u, role: 'member' }, campaignId: w.c.id, body: { termsId: w.termsId, acceptTerms: true, consentVersion: LOYALTY_CONSENT_VERSION, idempotencyKey: uid('join') } });
    assert.ok(r.enrolment, JSON.stringify(r));
    if (n < 4) await w.enrol.withdraw({ actor: { id: u, role: 'member' }, campaignId: w.c.id, body: { acknowledged: true } });
  }
  let page = await w.enrol.myCards({ userId: u, all: true, limit: 2 }); const seen = [...page.cards];
  while (page.next) { page = await w.enrol.myCards({ userId: u, all: true, limit: 2, cursor: page.next }); seen.push(...page.cards); }
  assert.equal(seen.length, 5); assert.equal(new Set(seen.map(c => c.enrolmentId)).size, 5);
  const active = seen.find(c => c.status === 'active');
  assert.equal(active.gymImage, small); assert.equal(active.eligibility, 'already_enrolled');
  assert.equal(seen.find(c => c.status === 'left').eligibility, null, 'only cards in progress');
  w.set(day(w, 10, 9));
  assert.equal((await w.enrol.myCards({ userId: u })).cards[0].eligibility, 'membership_expired');
  await db('Gym').where({ id: w.g }).update({ thumbnails: ['x'.repeat(300_000)] });
  assert.equal((await w.enrol.myCards({ userId: u })).cards[0].gymImage, null, 'a heavy photo is not inlined');
});

test('refinements: report timing and the answer to a request are told in member terms', async () => {
  const w = await world({ month: 8, stampsRequired: 5 });
  const a = await joined(w, day(w, 2, 8));
  const ids = [];
  for (const d of [3, 4, 5, 6, 7]) ids.push(await visit(a.u, w.g, day(w, d, 9)));
  w.set(day(w, 7, 9, 20));
  const fresh = (await w.visits.visit({ userId: a.u, checkinId: ids[4] })).visit;
  assert.equal(fresh.canReport, false); assert.equal(fresh.reportableFrom, new Date(+day(w, 7, 10)).toISOString());
  let page = await w.visits.visits({ userId: a.u, limit: 2 }); const seen = [...page.visits];
  while (page.next) { page = await w.visits.visits({ userId: a.u, limit: 2, cursor: page.next }); seen.push(...page.visits); }
  assert.deepEqual(seen.map(v => v.checkinId), [...ids].reverse());
  w.set(day(w, 9, 9));
  const r1 = await w.visits.report({ actor: { id: a.u }, checkinId: ids[0] });
  const r2 = await w.visits.report({ actor: { id: a.u }, checkinId: ids[1] });
  assert.deepEqual((await w.visits.visit({ userId: a.u, checkinId: ids[0] })).visit.request, { reference: r1.reference, status: 'open', outcome: null,
    requestedAt: (await db('LoyaltyReconcileItem').where({ id: r1.reference }).first()).openedAt.toISOString(), answeredAt: null });
  await w.enrol.resolveItem({ actor: { id: C.adminId, role: 'admin' }, itemId: r2.reference, body: { resolution: 'no_stamp', reason: 'checked: the visit was a staff entry' } });
  await w.stamps.syncCheckin(ids[0]);
  const v0 = (await w.visits.visit({ userId: a.u, checkinId: ids[0] })).visit;
  const v1 = (await w.visits.visit({ userId: a.u, checkinId: ids[1] })).visit;
  assert.equal(v0.status, 'stamped'); assert.equal(v0.request.status, 'answered'); assert.equal(v0.request.outcome, 'stamp_added');
  assert.equal(v1.request.outcome, 'no_stamp');
  assert.ok(!JSON.stringify(v1).includes('staff entry'), "the reviewer's note stays internal");
});
