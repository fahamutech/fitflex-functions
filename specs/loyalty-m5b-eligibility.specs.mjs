// FitFlex Rewards (Loyalty) · M5B — joining through recent FitFlex Pass visits, audiences, welcome credits, attribution. Real Postgres
// store (isolated CI database only), synthetic data, a fake clock in 2025. docs/loyalty-m5b-eligibility-expansion.md.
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
import { createLoyaltyVisitService } from '../src/services/loyalty-visit-service.mjs';
import { createLoyaltyAttributionService } from '../src/services/loyalty-attribution-service.mjs';
import { eatDay, eatDayBounds, LOYALTY_CONSENT_VERSION, PROGRAMME_ACTIVATION_ID } from '../src/shared/loyalty-rules.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty M5B specs run only with FITFLEX_USE_CI_DB=1');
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
async function gym(allowed = ['direct', 'platform_pass']) {
  const id = uid('gym_ly5b');
  await db('Gym').insert({ id, name: `Loyalty M5B Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories: allowed, version: 1, updatedBy: 'spec_admin', reason: 'spec gym (synthetic)' });
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'enablement', entityId: id, gymId: id, toState: 'enabled', actorId: 'spec_admin', actorRole: 'admin', data: JSON.stringify({ stampsEnabled: true, allowedCategories: allowed }), at: new Date('2024-01-01T00:00:00Z') });
  return id;
}
async function user(userType, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName: `Loyalty M5B ${userType}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function visit(memberId, gymId, at, { source = 'member_qr_by_staff', status = 'valid', type = 'direct_sub' } = {}) {
  const id = uid('chk');
  await db('Checkin').insert({ id, memberId, gymId, timestamp: at, method: 'gym_scanned', subscriptionType: type, gymTier: 'standard', creditsDeductedTzs: 0,
    visitConsumed: true, status, statusReason: status === 'valid' ? null : 'spec (synthetic)', source,
    ...(status === 'voided' ? { voidedAt: at, voidedBy: 'spec_admin', voidReason: 'spec (synthetic)' } : {}), businessDate: eatDay(at) });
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
const ALL_ON = ['LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_ENROLMENT', 'LOYALTY_STAMPS', 'LOYALTY_RECONCILIATION', 'LOYALTY_ADMIN_REPLAY', 'LOYALTY_PLATFORM_MEMBERS'];
const flagsOn = (list = ALL_ON) => { for (const f of LOYALTY_FLAGS) delete process.env[f]; for (const f of list) process.env[f] = 'true'; };

/** A synthetic campaign in `month` of 2025 (each test its own month), with services on one fake clock. */
async function world({ month, stampsRequired = 3, inventoryTotal = 20, audience = ['direct', 'platform_pass'], allowed, pass = {}, welcomeCredits = 0 }) {
  const g = await gym(allowed);
  const owner = { id: await user('gym_operator', { gymIds: [g] }), role: 'owner', gymIds: [g] };
  const mm = String(month).padStart(2, '0');
  let now = new Date(`2025-${mm}-01T06:00:00Z`);
  const clock = () => now;
  const svc = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const enrol = createLoyaltyEnrolmentService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const stamps = createLoyaltyStampService({ db, flags: loyaltyFlags, now: clock, log: silent });
  const rec = createLoyaltyReconcileService({ db, stamps, flags: loyaltyFlags, now: clock, log: silent, options: { batchSize: 3 } });
  const visits = createLoyaltyVisitService({ db, stamps, cards: enrol, now: clock });
  const attribution = createLoyaltyAttributionService({ db, now: clock });
  const life = createLoyaltyLifecycleService({ db, gymGate, flags: loyaltyFlags, now: clock, reconciler: rec });
  const made1 = (await svc.createDraft({ actor: owner, gymId: g, body: {
    name: bi('Visit 3 times'), description: bi('A stamp per visit'), rewardName: bi('Gym towel'), rewardDescription: bi('One towel'), terms: bi('One reward per member.'),
    stampsRequired, rewardValidityDays: 30, inventoryTotal, estimatedCostTzs: 15000, startsAt: `2025-${mm}-02`, endsAt: `2025-${mm}-27`,
    ...(audience ? { eligibleCategories: audience } : {}), ...pass, welcomeCredits } }));
  let c = made1.campaign;
  assert.ok(c, 'draft created: ' + JSON.stringify(made1));
  c = (await svc.submit({ actor: owner, gymId: g, campaignId: c.id, body: { version: c.version } })).campaign;
  c = (await svc.approve({ actor: { id: C.adminId, role: 'admin' }, campaignId: c.id, body: { version: c.version } })).campaign;
  now = new Date(+eatDayBounds(`2025-${mm}-02`).start + 60_000);
  process.env.LOYALTY_LIFECYCLE = 'true';
  await life.run();
  c = await db('LoyaltyCampaign').where({ id: c.id }).first();
  assert.equal(c.status, 'active');
  const termsId = (await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first()).id;
  return { g, c, termsId, mm, clock, set: d => { now = new Date(d); }, enrol, stamps, rec, life, visits, attribution, svc, owner, end: eatDayBounds(`2025-${mm}-27`).end };
}
const day = (w, d, hour = 9, minute = 0) => new Date(Date.UTC(2025, Number(w.mm) - 1, d, hour - 3, minute)); // EAT
async function person(w, { direct = false, passFrom, passTo } = {}) {
  const u = await user('member');
  if (direct) await db('Subscription').insert({ id: uid('sub'), memberId: u, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: day(w, 1, 4), cycleStartedAt: day(w, 1, 4), renewsAt: day(w, 28, 4), expiresAt: day(w, 28, 4), homeGymId: w.g, createdAt: day(w, 1, 4) });
  if (passFrom) await db('Subscription').insert({ id: uid('sub'), memberId: u, type: 'platform_pass', tier: 'pro', status: 'active', startedAt: passFrom, cycleStartedAt: passFrom, renewsAt: passTo, expiresAt: passTo, createdAt: passFrom });
  return u;
}
const join = (w, u, at) => { w.set(at); return w.enrol.enrol({ actor: { id: u, role: 'member' }, campaignId: w.c.id, body: { termsId: w.termsId, acceptTerms: true, consentVersion: LOYALTY_CONSENT_VERSION, idempotencyKey: uid('join') } }); };
const why = async (w, u, at) => { w.set(at); return (await w.enrol.eligibility({ userId: u, campaignId: w.c.id })).eligibility; };
const passVisit = (w, u, d, opts = {}) => visit(u, w.g, day(w, d, 9), { type: 'platform_pass', ...opts });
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


// ── D-R37 / D-R38: two ways in ───────────────────────────────────────────────

test('direct members join as before; a FitFlex Pass visitor joins on recent verified visits, even after the pass expired', async () => {
  const w = await world({ month: 1 });
  const d = await person(w, { direct: true });
  const r1 = await join(w, d, day(w, 3, 8));
  assert.ok(r1.enrolment, JSON.stringify(r1));
  const e1 = await db('LoyaltyEnrolment').where({ id: r1.enrolment.enrolmentId }).first();
  assert.equal(e1.joinedVia, 'direct_membership'); assert.ok(e1.joinEvidence.subscriptionId);
  const p = await person(w, { passFrom: day(w, 1, 4), passTo: day(w, 5, 4) });
  assert.equal(await why(w, p, day(w, 3, 8)), 'visits_required', 'a pass alone is not a visit');
  const v = await passVisit(w, p, 4);
  assert.equal(await why(w, p, day(w, 10, 8)), 'eligible', 'the pass has expired; the visit still counts');
  const r2 = await join(w, p, day(w, 10, 8));
  assert.ok(r2.enrolment, JSON.stringify(r2));
  const e2 = await db('LoyaltyEnrolment').where({ id: r2.enrolment.enrolmentId }).first();
  assert.equal(e2.joinedVia, 'pass_visits'); assert.deepEqual(e2.joinEvidence.checkinIds, [v]); assert.equal(e2.joinEvidence.windowDays, 30);
  assert.equal(await db('Subscription').where({ memberId: p }).where('startedAt', '>', day(w, 9, 0)).first(), undefined, 'joining creates no subscription');
});

test('the window, the minimum and the visit itself are checked: outside the window, another gym, voided, disputed or hand-entered visits never count', async () => {
  const w = await world({ month: 2, pass: { passVisitsRequired: 2, passWindowDays: 7 } });
  const other = await world({ month: 2 });
  const p = await person(w, { passFrom: day(w, 1, 4), passTo: day(w, 28, 4) });
  await passVisit(w, p, 2);                                   // older than 7 days at the check below
  await visit(p, other.g, day(w, 10, 9), { type: 'platform_pass' }); // another gym
  await passVisit(w, p, 11, { status: 'voided' });
  await passVisit(w, p, 12, { status: 'disputed' });
  await passVisit(w, p, 13, { source: 'owner_manual' });
  await passVisit(w, p, 13, { type: 'b2b_benefit' }).catch(() => null);
  assert.equal(await why(w, p, day(w, 14, 8)), 'visits_required');
  await passVisit(w, p, 14);
  assert.equal(await why(w, p, day(w, 14, 10)), 'visits_required', 'one of the two needed');
  await passVisit(w, p, 15);
  assert.equal(await why(w, p, day(w, 15, 10)), 'eligible');
  assert.equal(await why(w, p, day(w, 23, 10)), 'visits_required', 'the visits aged out of the 7-day window');
});

// ── D-R39: audiences, and FitFlex's ceilings over them ────────────────────────

test('audiences: direct only, FitFlex Pass only, or both; platform and gym ceilings always win over the partner', async () => {
  const directOnly = await world({ month: 3, audience: ['direct'] });
  const passOnly = await world({ month: 3, audience: ['platform_pass'] });
  const both = await world({ month: 3 });
  const visitor = await person(directOnly); const member = await person(passOnly, { direct: true });
  for (const w of [directOnly, passOnly, both]) {
    await visit(visitor, w.g, day(w, 4, 9), { type: 'platform_pass' });
    await db('Subscription').insert({ id: uid('sub'), memberId: member, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: day(w, 1, 4), cycleStartedAt: day(w, 1, 4), renewsAt: day(w, 28, 4), expiresAt: day(w, 28, 4), homeGymId: w.g, createdAt: day(w, 1, 4) });
  }
  const at = day(directOnly, 6, 8);
  assert.equal(await why(directOnly, visitor, at), 'membership_required');
  assert.equal(await why(directOnly, member, at), 'eligible');
  assert.equal(await why(passOnly, visitor, at), 'eligible');
  assert.equal(await why(passOnly, member, at), 'visits_required', 'a direct member without pass visits is not a pass visitor');
  assert.equal(await why(both, visitor, at), 'eligible'); assert.equal(await why(both, member, at), 'eligible');
  // FitFlex's platform switch off: pass visitors are out, whatever the terms say.
  delete process.env.LOYALTY_PLATFORM_MEMBERS;
  assert.equal(await why(passOnly, visitor, at), 'category_excluded');
  assert.equal(await why(both, visitor, at), 'membership_required');
  process.env.LOYALTY_PLATFORM_MEMBERS = 'true';
  // A gym FitFlex allows for direct members only cannot be given a pass audience by its partner.
  const g = await gym(['direct']);
  const owner = { id: await user('gym_operator', { gymIds: [g] }), role: 'owner', gymIds: [g] };
  const r = await both.svc.createDraft({ actor: owner, gymId: g, body: { name: bi('x'), description: bi('x'), rewardName: bi('x'), rewardDescription: bi('x'), terms: bi('x'),
    stampsRequired: 3, rewardValidityDays: 30, inventoryTotal: 5, estimatedCostTzs: 1, startsAt: '2025-03-10', endsAt: '2025-03-20', eligibleCategories: ['platform_pass'] } });
  assert.equal(r.error, 'validation_failed'); assert.ok(r.fields.some(f => f.path === 'eligibleCategories' && f.code === 'category_not_allowed'));
  for (const [k, v, code] of [['passWindowDays', 45, 'invalid'], ['passVisitsRequired', 0, 'out_of_range'], ['welcomeCredits', 1, 'not_allowed']]) {
    const x = await both.svc.createDraft({ actor: both.owner, gymId: both.g, body: { name: bi('x'), description: bi('x'), rewardName: bi('x'), rewardDescription: bi('x'), terms: bi('x'),
      stampsRequired: 3, rewardValidityDays: 30, inventoryTotal: 5, estimatedCostTzs: 1, startsAt: '2025-03-10', endsAt: '2025-03-20', [k]: v } });
    assert.ok(x.fields?.some(f => f.path === k && f.code === code), `${k}: ${JSON.stringify(x)}`);
  }
});

test('existing campaigns are unchanged: defaults are direct only, one visit in 30 days, no credits', async () => {
  const w = await world({ month: 4, audience: null });
  const t = await db('LoyaltyCampaignTerms').where({ id: w.termsId }).first();
  assert.deepEqual(t.eligibleCategories, ['direct']); assert.equal(t.passVisitsRequired, 1); assert.equal(t.passWindowDays, 30); assert.equal(t.welcomeCredits, 0);
  const p = await person(w); await passVisit(w, p, 3);
  assert.equal(await why(w, p, day(w, 5, 8)), 'membership_required');
});

// ── D-R40: one relationship across membership changes ─────────────────────────

test('progress follows the member across membership changes; one enrolment and one reservation however they qualify', async () => {
  const w = await world({ month: 5, stampsRequired: 5 });
  const p = await person(w, { passFrom: day(w, 1, 4), passTo: day(w, 28, 4) });
  await passVisit(w, p, 3);
  const r = await join(w, p, day(w, 4, 8));
  const e = r.enrolment.enrolmentId;
  w.set(day(w, 6, 12));
  await w.stamps.syncCheckin(await passVisit(w, p, 6));
  await db('Subscription').insert({ id: uid('sub'), memberId: p, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: day(w, 7, 4), cycleStartedAt: day(w, 7, 4), renewsAt: day(w, 28, 4), expiresAt: day(w, 28, 4), homeGymId: w.g, createdAt: day(w, 7, 4) });
  w.set(day(w, 8, 12));
  await w.stamps.syncCheckin(await visit(p, w.g, day(w, 8, 9)));
  assert.equal(await live(e), 2, 'pass visit then direct visit, same card');
  assert.deepEqual((await db('LoyaltyStampEntry').where({ enrolmentId: e }).orderBy('occurredAt')).map(x => x.category), ['platform_pass', 'direct']);
  assert.equal(await why(w, p, day(w, 9, 8)), 'already_enrolled');
  const again = await Promise.all([join(w, p, day(w, 9, 9)), join(w, p, day(w, 9, 9))]);
  assert.ok(again.every(x => x.error === 'already_enrolled'));
  assert.equal((await db('LoyaltyReward').where({ campaignId: w.c.id, userId: p })).length, 1);
  // A direct-only campaign: a pass visit by a member who joined as a direct member earns nothing (the source decides).
  const directOnly = await world({ month: 5, audience: ['direct'] });
  const m = await person(directOnly, { direct: true });
  const rm = await join(directOnly, m, day(directOnly, 3, 8));
  directOnly.set(day(directOnly, 5, 12));
  const res = await directOnly.stamps.syncCheckin(await visit(m, directOnly.g, day(directOnly, 5, 9), { type: 'platform_pass' }));
  assert.equal(res.results[0].reason, 'category_not_eligible'); assert.equal(await live(rm.enrolment.enrolmentId), 0);
});

test('a pass visitor whose visits age out keeps taking part and keeps their stamps', async () => {
  const w = await world({ month: 6, pass: { passWindowDays: 7 } });
  const p = await person(w);
  await passVisit(w, p, 2);
  const r = await join(w, p, day(w, 3, 8));
  w.set(day(w, 3, 12)); await w.stamps.syncCheckin(await passVisit(w, p, 3));
  assert.equal(await why(w, p, day(w, 25, 8)), 'already_enrolled');
  assert.equal((await w.enrol.myCards({ userId: p })).cards[0].stamps, 1);
  assert.equal((await w.enrol.myCards({ userId: p })).cards[0].eligibility, 'already_enrolled');
  void r;
});

// ── D-R41: welcome credits, off by default ────────────────────────────────────

test('welcome credits: refused while the switch is off; when approved, up to N earlier qualifying visits, never twice, reversible', async () => {
  process.env.LOYALTY_WELCOME_CREDITS = 'true';
  const w = await world({ month: 7, stampsRequired: 5, welcomeCredits: 2 });
  delete process.env.LOYALTY_WELCOME_CREDITS;
  const p = await person(w);
  const before = await passVisit(w, p, 1, {});              // before the campaign started: never credited
  const v3 = await passVisit(w, p, 3); const v4 = await passVisit(w, p, 4); const v5 = await passVisit(w, p, 5);
  await passVisit(w, p, 6, { status: 'disputed' }); await passVisit(w, p, 7, { source: 'owner_manual' });
  const off = await join(w, p, day(w, 8, 8));
  assert.equal(await live(off.enrolment.enrolmentId), 0, 'switch off at joining: nothing credited (D-R05 stays the default)');
  await w.enrol.withdraw({ actor: { id: p, role: 'member' }, campaignId: w.c.id, body: { acknowledged: true } });
  process.env.LOYALTY_WELCOME_CREDITS = 'true';
  const on = await join(w, p, day(w, 9, 8));
  const e = on.enrolment.enrolmentId;
  const credits = await db('LoyaltyStampEntry').where({ enrolmentId: e }).orderBy('occurredAt');
  assert.deepEqual(credits.map(x => [x.checkinId, x.via]), [[v4, 'welcome_credit'], [v5, 'welcome_credit']], 'the two most recent qualifying visits');
  assert.ok(!credits.some(x => x.checkinId === before || x.checkinId === v3));
  assert.equal(await db('LoyaltyCompletion').where({ enrolmentId: e }).first(), undefined, 'credits never complete a card');
  // Leave and rejoin: the same visits are never credited again.
  await w.enrol.withdraw({ actor: { id: p, role: 'member' }, campaignId: w.c.id, body: { acknowledged: true } });
  const third = await join(w, p, day(w, 10, 8));
  assert.deepEqual((await db('LoyaltyStampEntry').where({ enrolmentId: third.enrolment.enrolmentId })).map(x => x.checkinId), [v3], 'only a visit not credited before');
  // A credited visit disputed later is reversed like any stamp.
  await setCheckin(v5, 'disputed'); w.set(day(w, 11, 8)); await w.stamps.syncCheckin(v5);
  assert.equal(await live(e), 1);
  delete process.env.LOYALTY_WELCOME_CREDITS;
});

// ── D-R37: discovery and the invitation after a visit ─────────────────────────

test('discovery reaches gyms a member visited with a pass; after an unenrolled visit they are invited, never enrolled', async () => {
  const w = await world({ month: 8 });
  const p = await person(w);
  const v = await passVisit(w, p, 4);
  w.set(day(w, 4, 12));
  const list = (await w.enrol.discover({ userId: p })).campaigns;
  assert.equal(list.find(c => c.id === w.c.id)?.eligibility, 'eligible');
  const r = await w.visits.visit({ userId: p, checkinId: v });
  assert.equal(r.visit.status, 'not_counted'); assert.equal(r.invitation.campaignId, w.c.id);
  assert.equal((await db('LoyaltyEnrolment').where({ userId: p })).length, 0, 'never enrolled for them');
});

// ── D-R42 / D-R43 and isolation ───────────────────────────────────────────────

async function money() {
  const { rows } = await db.raw(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
    AND table_name ~* '(subscription|payment|payout|settlement|invoice|benefitconsumption|passpurchase|wallet|clawback|statement|checkin)' ORDER BY 1`);
  const out = {};
  for (const { table_name: t } of rows) out[t] = Number((await db(t).count({ n: '*' }).first()).n);
  return out;
}

test('attribution aggregates and financial isolation: joining by visits, credits and stamping change no money, membership or settlement record', async () => {
  process.env.LOYALTY_WELCOME_CREDITS = 'true';
  const w = await world({ month: 9, stampsRequired: 5, welcomeCredits: 1 });
  const p = await person(w); const d = await person(w, { direct: true });
  await passVisit(w, p, 3); await passVisit(w, p, 4);
  const before = await money();
  await join(w, p, day(w, 5, 8)); await join(w, d, day(w, 5, 8));
  assert.deepEqual(await money(), before);
  delete process.env.LOYALTY_WELCOME_CREDITS;
  await db('Subscription').insert({ id: uid('sub'), memberId: p, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: day(w, 12, 4), cycleStartedAt: day(w, 12, 4), renewsAt: new Date('2030-01-01'), expiresAt: new Date('2030-01-01'), homeGymId: w.g, createdAt: day(w, 12, 4) });
  w.set(new Date('2025-12-01T00:00:00Z'));
  const r = (await w.attribution.campaignReport({ campaignId: w.c.id })).report;
  assert.equal(r.participants.pass_visits.enrolments, 1); assert.equal(r.participants.direct_membership.enrolments, 1);
  assert.equal(r.attendance.pass_visits.visitsBefore, 2);
  assert.deepEqual(r.conversion, { passVisitors: 1, converted: 1, medianDaysToConvert: 7, stillDirectMembers: 1 });
  assert.ok(!JSON.stringify(r).includes(p), 'no member identifiers');
  assert.equal((await hit('GET', `/admin/loyalty/campaigns/${w.c.id}/attribution`, { sub: C.adminId, userType: 'admin', portalUser: true, aclPermissions: ['loyalty'] })).status, 200);
});

test('migration: down fails closed while M5B data exists; on empty values it rolls back and re-applies (rolled back)', async () => {
  const m5b = createRequire(import.meta.url)('../db/migrations/20270327090000-loyalty-visit-eligibility.cjs');
  const ROLLBACK = new Error('rollback');
  const inRollback = async fn => { try { await db.transaction(async (trx) => { await fn(trx); throw ROLLBACK; }); } catch (e) { if (e !== ROLLBACK) throw e; } };
  await inRollback(async (trx) => { await assert.rejects(m5b.down(trx), /fails closed/); });
  await inRollback(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyStampEntry').where({ via: 'welcome_credit' }).del();
    await trx('LoyaltyEnrolment').update({ joinedVia: null, joinEvidence: null });
    await trx('LoyaltyCampaignTerms').update({ passVisitsRequired: 1, passWindowDays: 30, welcomeCredits: 0 });
    await trx.raw('SET LOCAL session_replication_role = origin');
    await m5b.down(trx);
    assert.equal(await trx.schema.hasColumn('LoyaltyEnrolment', 'joinedVia'), false);
    await m5b.up(trx);
    assert.equal(await trx.schema.hasColumn('LoyaltyCampaignTerms', 'welcomeCredits'), true);
  });
});
