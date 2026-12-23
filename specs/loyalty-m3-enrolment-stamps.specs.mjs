// FitFlex Rewards (Loyalty) · M3 — member enrolment and withdrawal (E1), automatic stamps (E2), reversals and
// reinstatement (E3), availability history (D-R23), one visit one stamp (D-R25), financial isolation (E5) and member
// isolation. Real Postgres store (isolated CI database only), synthetic gyms and people, a fake clock in 2026.
// docs/loyalty-m3-enrolment-stamps.md.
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
import { createCheckinStatusService } from '../src/services/checkin-status-service.mjs';
import { eatDay, eatDayBounds, LOYALTY_CONSENT_VERSION, PROGRAMME_ACTIVATION_ID } from '../src/shared/loyalty-rules.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';
import { markRedeemed } from './support/loyalty-redeemed-fixture.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty M3 specs run only with FITFLEX_USE_CI_DB=1');
const dbName = (await db.raw('select current_database() as n')).rows[0].n;
assert.match(dbName, /ci/, 'refusing to run outside an isolated CI database');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const made = { users: [], gyms: [], checkins: [], periods: [] };
const C = {};
let server; let base;
const silent = { warn: () => {} };

// ── fixtures ──────────────────────────────────────────────────────────────────
async function gym({ allowedCategories = ['direct'] } = {}) {
  const id = uid('gym_ly3');
  await db('Gym').insert({ id, name: `Loyalty M3 Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories, version: 1, updatedBy: 'spec_admin', reason: 'spec gym (synthetic)' });
  // The enablement history the stamp processor reads (enabled long before every spec visit).
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'enablement', entityId: id, gymId: id, toState: 'enabled', actorId: 'spec_admin', actorRole: 'admin', data: JSON.stringify({ stampsEnabled: true, allowedCategories }), at: new Date('2025-01-01T00:00:00Z') });
  return id;
}
async function user(userType, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName: `Loyalty M3 ${userType}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function membership(memberId, gymId, { type = 'direct_sub', from, to, status = 'active' } = {}) {
  const id = uid('sub');
  await db('Subscription').insert({ id, memberId, type, tier: 'standard', status, startedAt: from, cycleStartedAt: from, renewsAt: to, expiresAt: to, homeGymId: type === 'direct_sub' ? gymId : null, createdAt: from });
  return id;
}
const SUB_TYPE = { direct: 'direct_sub', platform_pass: 'platform_pass', sponsored: 'b2b_benefit', trainer: 'trainer_pass' };
/** A recorded visit (the check-in service is the only real source; this mimics its row). */
async function visit(memberId, gymId, at, { source = 'member_qr_by_staff', category = 'direct', status = 'valid', businessDate } = {}) {
  const id = uid('chk');
  await db('Checkin').insert({ id, memberId, gymId, timestamp: at, method: 'gym_scanned', subscriptionType: SUB_TYPE[category], gymTier: 'standard', creditsDeductedTzs: 0, visitConsumed: true, status, statusReason: status === 'valid' ? null : 'spec (synthetic)', source, businessDate: businessDate === undefined ? eatDay(at) : businessDate });
  made.checkins.push(id);
  return id;
}
async function hit(method, url, claims, body) {
  const h = { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) };
  const res = await fetch(`${base}${url}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
const bi = en => ({ en, sw: `[SW-PENDING] ${en}` });
const draftBody = extra => ({
  name: bi('Visit 3 times'), description: bi('Collect a stamp per visit'), rewardName: bi('Gym towel'), rewardDescription: bi('One towel'),
  terms: bi('One reward per member. No cash value.'), stampsRequired: 3, rewardValidityDays: 30, inventoryTotal: 20, estimatedCostTzs: 15000, ...extra,
});
/** Change a check-in's status the way the admin status service records it (synthetic). */
const setCheckin = (id, status) => db('Checkin').where({ id }).update({ status, statusReason: status === 'valid' ? 'reinstated (spec)' : 'spec (synthetic)',
  ...(status === 'voided' ? { voidedAt: new Date(), voidedBy: 'spec_admin', voidReason: 'spec (synthetic)' } : {}) });
const live = async enrolmentId => Number((await db('LoyaltyStampEntry').where({ enrolmentId }).sum({ n: 'delta' }).first()).n || 0);
const flagsOn = (...more) => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  for (const f of ['LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_ENROLMENT', 'LOYALTY_STAMPS', ...more]) process.env[f] = 'true';
};

/**
 * An active synthetic campaign with its own clock. Each world uses its own month of 2026 so worlds never overlap.
 * → { g, c, termsId, clock(), set(d), svc, life, enrol, stamps, admin, owner }
 */
async function world({ month, stampsRequired = 3, inventoryTotal = 20, allowedCategories, eligibleCategories } = {}) {
  const g = await gym({ allowedCategories });
  const owner = { id: await user('gym_operator', { gymIds: [g] }), role: 'owner', gymIds: [g] };
  const admin = { id: C.adminId, role: 'admin' };
  const mm = String(month).padStart(2, '0');
  let now = new Date(`2026-${mm}-01T06:00:00Z`);
  const clock = () => now;
  const svc = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const life = createLoyaltyLifecycleService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const enrol = createLoyaltyEnrolmentService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const stamps = createLoyaltyStampService({ db, flags: loyaltyFlags, now: clock, log: silent });
  const body = draftBody({ stampsRequired, inventoryTotal, startsAt: `2026-${mm}-02`, endsAt: `2026-${mm}-27`, ...(eligibleCategories ? { eligibleCategories } : {}) });
  let c = (await svc.createDraft({ actor: owner, gymId: g, body })).campaign;
  assert.ok(c, 'draft created');
  c = (await svc.submit({ actor: owner, gymId: g, campaignId: c.id, body: { version: c.version } })).campaign;
  c = (await svc.approve({ actor: admin, campaignId: c.id, body: { version: c.version, passExposureAcknowledged: true, passExposureNote: 'Spec: Pass exposure checked (M7-1B G11)' } })).campaign;
  now = new Date(+eatDayBounds(`2026-${mm}-02`).start + 60_000);
  process.env.LOYALTY_LIFECYCLE = 'true';
  await life.run();
  delete process.env.LOYALTY_LIFECYCLE;
  c = await db('LoyaltyCampaign').where({ id: c.id }).first();
  assert.equal(c.status, 'active');
  const termsId = (await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first()).id;
  return { g, c, termsId, mm, clock, set: d => { now = new Date(d); }, svc, life, enrol, stamps, admin, owner };
}
const day = (w, d, hour = 9) => new Date(Date.UTC(2026, Number(w.mm) - 1, d, hour - 3)); // d at `hour` EAT (UTC+3)
async function member(w, { from, to } = {}) {
  const id = await user('member');
  await membership(id, w.g, { from: from || new Date(`2026-${w.mm}-01T00:00:00Z`), to: to || new Date(`2026-${w.mm}-28T00:00:00Z`) });
  return id;
}
const joinBody = (w, extra = {}) => ({ termsId: w.termsId, acceptTerms: true, consentVersion: LOYALTY_CONSENT_VERSION, idempotencyKey: uid('join'), ...extra });
async function joined(w, userId, at) {
  if (at) w.set(at);
  const r = await w.enrol.enrol({ actor: { id: userId, role: 'member' }, campaignId: w.c.id, body: joinBody(w) });
  assert.ok(r.enrolment, JSON.stringify(r));
  return r.enrolment;
}

before(async () => {
  flagsOn();
  // Platform-history events have no gym; remember which existed so teardown removes only the ones this file's runs made.
  C.platformBefore = await db('LoyaltyEvent').where({ entityType: 'platform' }).pluck('id');
  // D-R26: Rewards counts as first activated before every spec world (removed in teardown).
  C.activationId = uid('lev');
  await db('LoyaltyEvent').insert({ id: C.activationId, entityType: 'availability', entityId: PROGRAMME_ACTIVATION_ID, toState: 'activated', actorId: 'spec_admin', actorRole: 'admin', reason: 'spec',
    data: JSON.stringify({ recordedAt: '2025-12-01T00:00:00Z' }), at: new Date('2025-12-01T00:00:00Z') });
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
    for (const t of ['LoyaltyRedemptionCorrection', 'LoyaltyRedemption', 'LoyaltyRedemptionValidation', 'LoyaltyRedemptionCredential']) await trx(t).whereIn('rewardId', trx('LoyaltyReward').whereIn('gymId', made.gyms).select('id')).del(); // M6a evidence
    await trx('LoyaltyReward').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyEnrolment').whereIn('campaignId', c).del();
    await trx('LoyaltyCampaignTerms').whereIn('campaignId', c).del();
    await trx('LoyaltyEvent').where({ entityType: 'platform' }).whereNotIn('id', C.platformBefore).del();
    await trx('LoyaltyEvent').where({ entityId: PROGRAMME_ACTIVATION_ID }).del();
    await trx('LoyaltyEvent').whereIn('gymId', made.gyms).orWhereIn('entityId', made.periods).del();
    const ids = (await c).map(r => r.id);
    await trx('LoyaltyCampaign').whereIn('id', ids).del();
    await trx('LoyaltyReconcileRun').whereIn('campaignId', ids).del();
    await trx('LoyaltyAvailabilityPeriod').whereIn('id', made.periods).orWhereIn('gymId', made.gyms).del();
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

test('flags: member and M3 admin routes answer 404 feature_disabled unless LOYALTY and LOYALTY_ENROLMENT; stamping is a no-op without LOYALTY_STAMPS', async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  assert.equal(loyaltyFlags().enrolment, false, 'off by default');
  const m = { sub: 'usr_nobody', userType: 'member' };
  for (const [method, url, who] of [['GET', '/me/loyalty/campaigns', m], ['GET', '/me/loyalty/cards', m], ['GET', '/admin/loyalty/availability', C.admin], ['GET', '/admin/loyalty/items', C.admin]]) {
    assert.equal((await hit(method, url, who)).status, 404, url);
  }
  process.env.LOYALTY = 'true';
  assert.equal((await hit('GET', '/me/loyalty/cards', m)).body.error, 'feature_disabled', 'umbrella alone is not enough');
  process.env.LOYALTY_ENROLMENT = 'true';
  assert.equal((await hit('GET', '/me/loyalty/cards', m)).status, 200);
  assert.equal((await hit('GET', '/me/loyalty/cards')).status, 401, 'signed-in members only');
  assert.equal((await hit('GET', '/admin/loyalty/items', C.adminNoScope)).status, 403, 'admin ACL loyalty');
  const svc = createLoyaltyStampService({ db, flags: loyaltyFlags, log: silent });
  assert.deepEqual(await svc.syncCheckin('chk_anything'), { checkinId: 'chk_anything', skipped: 'processing_paused' });
  assert.equal(await svc.onCheckin({ id: 'chk_anything' }), null);
});

// ── E1: enrolment ─────────────────────────────────────────────────────────────

test('E1 enrolment: one atomic join reserves one unit, records period, consent, history and audit; a repeat is idempotent', async () => {
  const w = await world({ month: 5 });
  const u = await member(w);
  const actor = { id: u, role: 'member' };
  assert.equal((await w.enrol.eligibility({ userId: u, campaignId: w.c.id })).eligibility, 'eligible');
  const body = joinBody(w);
  const r = await w.enrol.enrol({ actor, campaignId: w.c.id, body });
  assert.ok(r.enrolment, JSON.stringify(r));
  assert.equal(r.enrolment.periodNo, 1); assert.equal(r.enrolment.stamps, 0); assert.equal(r.enrolment.stampsRequired, 3);
  const e = await db('LoyaltyEnrolment').where({ id: r.enrolment.enrolmentId }).first();
  assert.equal(e.consentVersion, LOYALTY_CONSENT_VERSION); assert.ok(e.termsAcceptedAt && e.consentAcceptedAt); assert.equal(e.termsId, w.termsId);
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: e.id }).first()).status, 'reserved');
  assert.equal((await db('LoyaltyCampaign').where({ id: w.c.id }).first()).committedCount, 1);
  const again = await w.enrol.enrol({ actor, campaignId: w.c.id, body });
  assert.equal(again.idempotent, true); assert.equal(again.enrolment.enrolmentId, e.id);
  assert.equal(Number((await db('LoyaltyReward').where({ campaignId: w.c.id }).count({ n: '*' }).first()).n), 1, 'no duplicate reservation');
  assert.equal((await w.enrol.enrol({ actor, campaignId: w.c.id, body: joinBody(w) })).error, 'already_enrolled');
  assert.ok(await db('LoyaltyEvent').where({ entityType: 'enrolment', entityId: e.id, toState: 'active' }).first());
  assert.ok(await db('AuditLog').where({ action: 'loyalty.enrolment_joined', target: e.id }).first());
  const outcomes = (await db('LoyaltyEnrolmentAttempt').where({ campaignId: w.c.id, userId: u })).map(a => a.outcome).sort();
  assert.deepEqual(outcomes, ['already_enrolled', 'enrolled']);
  // Someone else with the same key gets a refusal, never the first member's enrolment.
  const other = await member(w);
  assert.equal((await w.enrol.enrol({ actor: { id: other, role: 'member' }, campaignId: w.c.id, body })).error, 'idempotency_key_reused');
});

test('E1 enrolment: validation, changed terms, membership checks and failed attempts are recorded without partial enrolment', async () => {
  const w = await world({ month: 6 });
  const u = await member(w);
  const actor = { id: u, role: 'member' };
  const v = await w.enrol.enrol({ actor, campaignId: w.c.id, body: { termsId: w.termsId } });
  assert.equal(v.error, 'validation_failed');
  assert.deepEqual(v.fields.map(f => f.path).sort(), ['acceptTerms', 'consentVersion', 'idempotencyKey']);
  const t = await w.enrol.enrol({ actor, campaignId: w.c.id, body: joinBody(w, { termsId: 'lct_an_older_version' }) });
  assert.equal(t.error, 'terms_changed'); assert.equal(t.termsId, w.termsId, 'the current terms are returned to show again');
  const noSub = await user('member');
  assert.equal((await w.enrol.enrol({ actor: { id: noSub, role: 'member' }, campaignId: w.c.id, body: joinBody(w) })).error, 'membership_required');
  const expired = await user('member');
  await membership(expired, w.g, { from: new Date('2026-01-01'), to: new Date('2026-02-01') });
  assert.equal((await w.enrol.enrol({ actor: { id: expired, role: 'member' }, campaignId: w.c.id, body: joinBody(w) })).error, 'membership_expired');
  const pass = await user('member');
  await membership(pass, w.g, { type: 'platform_pass', from: new Date('2026-06-01'), to: new Date('2026-07-01') });
  assert.equal((await w.enrol.enrol({ actor: { id: pass, role: 'member' }, campaignId: w.c.id, body: joinBody(w) })).error, 'category_excluded');
  const suspended = await member(w);
  await db('User').where({ id: suspended }).update({ accountStatus: 'suspended' });
  assert.equal((await w.enrol.enrol({ actor: { id: suspended, role: 'member' }, campaignId: w.c.id, body: joinBody(w) })).error, 'administrative_restriction');
  for (const id of [u, noSub, expired, pass, suspended]) assert.equal(Number((await db('LoyaltyEnrolment').where({ userId: id }).count({ n: '*' }).first()).n), 0, 'no partial enrolment');
  assert.equal((await db('LoyaltyCampaign').where({ id: w.c.id }).first()).committedCount, 0, 'no reservation');
  const outcomes = (await db('LoyaltyEnrolmentAttempt').where({ campaignId: w.c.id })).map(a => a.outcome).sort();
  assert.deepEqual(outcomes, ['administrative_restriction', 'category_excluded', 'membership_expired', 'membership_required', 'terms_changed']);
});

test('E1 capacity: the last unit goes to exactly one of several concurrent joins; the rest are refused campaign_full and recorded', async () => {
  const w = await world({ month: 7, inventoryTotal: 2 });
  const first = await member(w);
  await joined(w, first);
  const racers = await Promise.all([1, 2, 3, 4, 5].map(() => member(w)));
  const results = await Promise.all(racers.map(id => w.enrol.enrol({ actor: { id, role: 'member' }, campaignId: w.c.id, body: joinBody(w) })));
  assert.equal(results.filter(r => r.enrolment).length, 1, JSON.stringify(results.map(r => r.error || 'ok')));
  assert.equal(results.filter(r => r.error === 'campaign_full').length, 4);
  const c = await db('LoyaltyCampaign').where({ id: w.c.id }).first();
  assert.equal(c.committedCount, 2); assert.equal(c.inventoryTotal, 2);
  assert.equal(Number((await db('LoyaltyReward').where({ campaignId: w.c.id, status: 'reserved' }).count({ n: '*' }).first()).n), 2);
  assert.equal(Number((await db('LoyaltyEnrolmentAttempt').where({ campaignId: w.c.id, outcome: 'capacity_full' }).count({ n: '*' }).first()).n), 4);
});

test('E1 withdrawal and re-enrolment (D-R22): preview first; release the unused reservation; stamps kept but never resumed; rejoin starts a new period', async () => {
  const w = await world({ month: 8, inventoryTotal: 1 });
  const u = await member(w);
  const actor = { id: u, role: 'member' };
  const e1 = await joined(w, u, day(w, 3, 8));
  w.set(day(w, 3, 10));
  await w.stamps.syncCheckin(await visit(u, w.g, day(w, 3, 9)));
  w.set(day(w, 4, 10));
  await w.stamps.syncCheckin(await visit(u, w.g, day(w, 4, 9)));
  assert.equal(await live(e1.enrolmentId), 2);
  const preview = await w.enrol.withdrawalPreview({ userId: u, campaignId: w.c.id });
  assert.deepEqual(preview.effect, { allowed: true, stampsKept: 2, stampsRequired: 3, progressResumes: false, reservationReleased: true, rejoining: 'needs_capacity_and_fresh_acceptance', rejoinStartsAt: 0 });
  assert.equal((await w.enrol.withdraw({ actor, campaignId: w.c.id, body: {} })).error, 'validation_failed', 'the member must acknowledge the effect');
  w.set(day(w, 5, 8));
  const out = await w.enrol.withdraw({ actor, campaignId: w.c.id, body: { acknowledged: true } });
  assert.equal(out.enrolment.status, 'left');
  const e1row = await db('LoyaltyEnrolment').where({ id: e1.enrolmentId }).first();
  assert.ok(e1row.withdrawalAcknowledgedAt); assert.equal(e1row.endReason, 'member_left');
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: e1.enrolmentId }).first()).releaseReason, 'member_left');
  assert.equal(await live(e1.enrolmentId), 2, 'stamps preserved in history');
  // The freed unit can go to someone else first: then the member cannot rejoin (capacity).
  const other = await member(w);
  await joined(w, other);
  assert.equal((await w.enrol.enrol({ actor, campaignId: w.c.id, body: joinBody(w) })).error, 'campaign_full');
  await w.enrol.withdraw({ actor: { id: other, role: 'member' }, campaignId: w.c.id, body: { acknowledged: true } });
  const e2 = await joined(w, u, day(w, 6, 8));
  assert.equal(e2.periodNo, 2); assert.equal(e2.stamps, 0, 'forfeited progress does not resume');
  assert.equal((await db('LoyaltyEnrolment').where({ id: e2.enrolmentId }).first()).previousEnrolmentId, e1.enrolmentId);
  // A visit in the first period never counts towards the second.
  w.set(day(w, 6, 12));
  const before = await w.stamps.syncCheckin((await db('Checkin').where({ memberId: u, gymId: w.g }).orderBy('timestamp').first()).id);
  assert.equal(before.results[0].reason, 'already_stamped');
  assert.equal(await live(e2.enrolmentId), 0);
  assert.equal((await db('LoyaltyEnrolment').where({ campaignId: w.c.id, userId: u })).length, 2, 'history never destroyed');
});

// ── E2: automatic stamps ──────────────────────────────────────────────────────

test('E2 stamps: a verified direct visit earns one stamp once; replays and concurrent runs never duplicate; excluded visits never earn', async () => {
  const w = await world({ month: 9 });
  const u = await member(w);
  const e = await joined(w, u, day(w, 3, 7));
  w.set(day(w, 3, 12));
  const v1 = await visit(u, w.g, day(w, 3, 9));
  const runs = await Promise.all([w.stamps.syncCheckin(v1), w.stamps.syncCheckin(v1), w.stamps.syncCheckin(v1, { via: 'reconcile' })]);
  assert.equal(runs.filter(r => r.results.some(x => x.action === 'earn')).length, 1, 'exactly one earn across concurrent calls');
  assert.equal(await live(e.enrolmentId), 1);
  const earn = await db('LoyaltyStampEntry').where({ checkinId: v1 }).first();
  assert.equal(earn.businessDate, `2026-${w.mm}-03`); assert.equal(earn.category, 'direct'); assert.equal(+new Date(earn.occurredAt), +day(w, 3, 9));
  const cases = [
    ['owner manual', { source: 'owner_manual' }, 'source_not_qualifying'],
    ['admin backfill', { source: 'admin_backfill' }, 'source_not_qualifying'],
    ['platform pass', { category: 'platform_pass' }, 'category_not_eligible'],
    ['sponsored (B2B)', { category: 'sponsored' }, 'category_not_eligible'],
    ['trainer', { category: 'trainer' }, 'trainer_excluded'],
  ];
  let d = 4;
  for (const [label, opts, reason] of cases) {
    const id = await visit(u, w.g, day(w, d, 9), opts);
    const r = await w.stamps.syncCheckin(id);
    assert.equal(r.results[0].reason, reason, label);
    d += 1;
  }
  const disputed = await visit(u, w.g, day(w, d, 9), { status: 'disputed' });
  assert.deepEqual((await w.stamps.syncCheckin(disputed)).results, [], 'a not-valid visit with nothing standing changes nothing');
  // Before enrolment: another member visits first, joins later.
  const late = await member(w);
  const early = await visit(late, w.g, day(w, 3, 6));
  await joined(w, late, day(w, 3, 10));
  assert.equal((await w.stamps.syncCheckin(early)).results[0].reason, 'not_enrolled_at_visit');
  assert.equal(await live(e.enrolmentId), 1);
  assert.equal(Number((await db('LoyaltyStampEntry').where({ campaignId: w.c.id }).count({ n: '*' }).first()).n), 1);
});

test('E2 D-R21: a visit under a membership that has expired since still earns; progress is kept while expired and resumes after renewal', async () => {
  const w = await world({ month: 10, stampsRequired: 4 });
  const u = await user('member');
  await membership(u, w.g, { from: day(w, 1, 1), to: day(w, 6, 23) });
  const e = await joined(w, u, day(w, 3, 7));
  const v1 = await visit(u, w.g, day(w, 3, 9));
  const v2 = await visit(u, w.g, day(w, 4, 9));
  w.set(day(w, 10, 9)); // processed late: the membership is expired NOW, but was valid at both visits
  await w.stamps.syncCheckin(v1); await w.stamps.syncCheckin(v2);
  assert.equal(await live(e.enrolmentId), 2);
  assert.equal((await w.enrol.myCards({ userId: u })).cards[0].stamps, 2, 'progress kept while expired');
  await membership(u, w.g, { from: day(w, 12, 1), to: day(w, 28, 1) }); // renewed five days later, no FitFlex-funded subscription
  const v3 = await visit(u, w.g, day(w, 13, 9));
  w.set(day(w, 13, 10));
  await w.stamps.syncCheckin(v3);
  const card = (await w.enrol.myCards({ userId: u })).cards[0];
  assert.equal(card.stamps, 3); assert.equal(card.remaining, 1);
  assert.equal(+new Date((await db('LoyaltyCampaign').where({ id: w.c.id }).first()).endsAt), +new Date(w.c.endsAt), 'no automatic extension');
});

test('E2 availability (D-R23): intentional disablement never qualifies; technical and processing interruptions do; unknown goes to reconciliation; delayed processing judges the visit time', async () => {
  const w = await world({ month: 11, stampsRequired: 10 });
  const u = await member(w);
  const e = await joined(w, u, day(w, 2, 8));
  const rec = async body => {
    w.set(day(w, 20, 12));
    const r = await w.enrol.recordAvailability({ actor: { id: C.adminId, role: 'admin' }, body: { scope: 'gym', gymId: w.g, reason: 'spec (synthetic)', ...body } });
    assert.ok(r.period, JSON.stringify(r));
    made.periods.push(r.period.id);
    return r.period;
  };
  await rec({ kind: 'gym_disabled', startedAt: day(w, 3, 0).toISOString(), endedAt: day(w, 3, 23).toISOString() });
  await rec({ kind: 'technical_outage', startedAt: day(w, 4, 0).toISOString(), endedAt: day(w, 4, 23).toISOString() });
  await rec({ kind: 'processing_interruption', startedAt: day(w, 5, 0).toISOString(), endedAt: day(w, 5, 23).toISOString() });
  const unknown = await rec({ kind: 'availability_unknown', startedAt: day(w, 6, 0).toISOString(), endedAt: day(w, 6, 23).toISOString() });
  const voided = await rec({ kind: 'gym_disabled', startedAt: day(w, 7, 0).toISOString(), endedAt: day(w, 7, 23).toISOString() });
  await w.enrol.voidAvailability({ actor: { id: C.adminId, role: 'admin' }, periodId: voided.id, body: { reason: 'entered in error' } });
  const ids = {};
  for (const d of [3, 4, 5, 6, 7]) ids[d] = await visit(u, w.g, day(w, d, 9));
  // LOYALTY_STAMPS was off while the visits happened: nothing is lost, they are processed later (delayed processing).
  delete process.env.LOYALTY_STAMPS;
  assert.equal((await w.stamps.syncCheckin(ids[4])).skipped, 'processing_paused');
  process.env.LOYALTY_STAMPS = 'true';
  const reasons = {};
  for (const d of [3, 4, 5, 6, 7]) reasons[d] = (await w.stamps.syncCheckin(ids[d])).results[0];
  assert.equal(reasons[3].reason, 'gym_disabled_at_visit');
  assert.equal(reasons[4].action, 'earn', 'technical outage: still eligible');
  assert.equal(reasons[5].action, 'earn', 'processing interruption: still eligible');
  assert.equal(reasons[6].reason, 'availability_uncertain'); assert.equal(reasons[6].item, 'uncertain_availability');
  assert.equal(reasons[7].action, 'earn', 'a voided period no longer counts');
  assert.equal(await live(e.enrolmentId), 3);
  const item = await db('LoyaltyReconcileItem').where({ checkinId: ids[6], status: 'open' }).first();
  assert.equal(item.kind, 'uncertain_availability'); assert.deepEqual(item.detail.periodIds, [unknown.id]);
  await w.stamps.syncCheckin(ids[6]);
  assert.equal(Number((await db('LoyaltyReconcileItem').where({ checkinId: ids[6] }).count({ n: '*' }).first()).n), 1, 'never a duplicate item');
  // The period history is append-only: a closed period cannot be reopened or deleted.
  await assert.rejects(db('LoyaltyAvailabilityPeriod').where({ id: unknown.id }).del(), /never deleted|delete/i);
  await assert.rejects(db('LoyaltyAvailabilityPeriod').where({ id: unknown.id }).update({ kind: 'technical_outage' }));
  // Programme-wide intentional disablement (synthetic dates in this world only, removed in teardown).
  w.set(day(w, 20, 12));
  const prog = await w.enrol.recordAvailability({ actor: { id: C.adminId, role: 'admin' }, body: { scope: 'programme', kind: 'programme_disabled', startedAt: day(w, 8, 0).toISOString(), endedAt: day(w, 8, 23).toISOString(), reason: 'spec (synthetic)' } });
  made.periods.push(prog.period.id);
  assert.equal((await w.stamps.syncCheckin(await visit(u, w.g, day(w, 8, 9)))).results[0].reason, 'programme_disabled_at_visit');
});

test('E2 campaign paused at the visit never qualifies; a later resume does not make it qualify', async () => {
  const w = await world({ month: 12 });
  const u = await member(w);
  const e = await joined(w, u, day(w, 2, 8));
  w.set(day(w, 3, 8));
  let c = await db('LoyaltyCampaign').where({ id: w.c.id }).first();
  const p = await w.svc.pause({ actor: w.owner, gymId: w.g, campaignId: c.id, body: { version: c.version, reasonCategory: 'temporary_closure', reason: 'Renovation week' } });
  assert.ok(p.campaign, JSON.stringify(p));
  const paused = await visit(u, w.g, day(w, 3, 10));
  w.set(day(w, 4, 8));
  c = await db('LoyaltyCampaign').where({ id: w.c.id }).first();
  assert.ok((await w.svc.resume({ actor: w.owner, gymId: w.g, campaignId: c.id, body: { version: c.version } })).campaign);
  const ok = await visit(u, w.g, day(w, 4, 10));
  w.set(day(w, 5, 8));
  assert.equal((await w.stamps.syncCheckin(paused)).results[0].reason, 'campaign_not_active_at_visit');
  assert.equal((await w.stamps.syncCheckin(ok)).results[0].action, 'earn');
  assert.equal(await live(e.enrolmentId), 1);
});

test('E2 completion: the target is recorded once; the reservation is protected from release and finalisation; extra visits add nothing', async () => {
  const w = await world({ month: 1, stampsRequired: 2 });
  const u = await member(w);
  const e = await joined(w, u, day(w, 2, 8));
  w.set(day(w, 5, 8));
  await w.stamps.syncCheckin(await visit(u, w.g, day(w, 3, 9)));
  const r2 = await w.stamps.syncCheckin(await visit(u, w.g, day(w, 4, 9)));
  assert.equal(r2.results[0].completion, 'created');
  const done = await db('LoyaltyCompletion').where({ enrolmentId: e.enrolmentId }).first();
  assert.equal(done.status, 'pending_issuance'); assert.equal(done.stampsAtCompletion, 2); assert.equal(+new Date(done.qualifyingVisitAt), +day(w, 4, 9));
  const r3 = await w.stamps.syncCheckin(await visit(u, w.g, day(w, 5, 9)));
  assert.equal(r3.results[0].reason, 'card_complete');
  assert.equal(await live(e.enrolmentId), 2, 'no unneeded extra stamp');
  assert.equal((await w.enrol.withdraw({ actor: { id: u, role: 'member' }, campaignId: w.c.id, body: { acknowledged: true } })).error, 'card_completed');
  assert.equal((await w.enrol.eligibility({ userId: u, campaignId: w.c.id })).eligibility, 'already_enrolled');
  const reward = await db('LoyaltyReward').where({ enrolmentId: e.enrolmentId }).first();
  await assert.rejects(db('LoyaltyReward').where({ id: reward.id }).update({ status: 'released', releasedAt: new Date(), releaseReason: 'member_left' }), /completed card/);
  // Another member's unused reservation, for comparison.
  const other = await member(w);
  const oe = await joined(w, other, day(w, 6, 8));
  // Close and finalise (M2 path, with a covering run): the completed card keeps its reservation.
  process.env.LOYALTY_LIFECYCLE = 'true';
  w.set(new Date(+eatDayBounds(`2026-${w.mm}-27`).end + DAY));
  await w.life.run();
  await db('LoyaltyReconcileRun').insert({ id: uid('lrr'), campaignId: w.c.id, sourceFingerprint: db.raw('loyalty_campaign_fingerprint(?)', [w.c.id]), trigger: 'admin_replay', requestedBy: 'spec_admin', windowFrom: w.c.startsAt, windowTo: eatDayBounds(`2026-${w.mm}-27`).end, status: 'finished', finalisable: true, openItems: 0, startedAt: new Date(+w.clock() + 1000), finishedAt: new Date(+w.clock() + 2000) });
  w.set(new Date(+w.clock() + 5000));
  const fin = await w.life.run();
  assert.ok(fin.finalised.includes(w.c.id), JSON.stringify(fin));
  assert.equal((await db('LoyaltyReward').where({ id: reward.id }).first()).status, 'reserved', 'completed card keeps its reservation for M6');
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: oe.enrolmentId }).first()).status, 'released');
  // A late correction after finalisation never changes the ledger silently.
  const lateVisit = await visit(other, w.g, day(w, 20, 9));
  const lr = await w.stamps.syncCheckin(lateVisit);
  assert.equal(lr.results[0].item, 'post_final_correction');
  assert.equal(await live(oe.enrolmentId), 0);
});

// ── E3: reversals ─────────────────────────────────────────────────────────────

test('E3 reversal and reinstatement through the real check-in status service: compensating entries, completion revoked and restored, nothing twice', async () => {
  const w = await world({ month: 2, stampsRequired: 2 });
  const u = await member(w);
  const e = await joined(w, u, day(w, 2, 8));
  w.set(day(w, 5, 8));
  const v1 = await visit(u, w.g, day(w, 3, 9));
  const v2 = await visit(u, w.g, day(w, 4, 9));
  await w.stamps.syncCheckin(v1); await w.stamps.syncCheckin(v2);
  assert.equal((await db('LoyaltyCompletion').where({ enrolmentId: e.enrolmentId }).first()).status, 'pending_issuance');
  const store = await import('../src/bootstrap/services.mjs');
  const setStatus = (checkinId, status, reason) => store.checkinStatusService.setStatus({ checkinId, status, reason, actorId: C.adminId, now: w.clock() });
  const hooked = createLoyaltyStampService({ db, flags: loyaltyFlags, now: w.clock, log: silent });
  // The bootstrapped hook uses the real clock; call our clocked service with the same payload shape.
  const change = async (id, status, reason) => {
    // The bootstrapped hook runs on the real clock; keep it quiet so every ledger entry here uses this world's clock.
    delete process.env.LOYALTY_STAMPS;
    const r = await setStatus(id, status, reason);
    process.env.LOYALTY_STAMPS = 'true';
    assert.ok(r.checkin, JSON.stringify(r));
    await hooked.onStatusChanged({ checkinId: id, checkin: r.checkin, from: null, to: status });
  };
  await change(v2, 'disputed', 'Member says wrong gym');
  assert.equal(await live(e.enrolmentId), 1);
  let comp = await db('LoyaltyCompletion').where({ enrolmentId: e.enrolmentId }).first();
  assert.equal(comp.status, 'revoked');
  const rev = await db('LoyaltyStampEntry').where({ checkinId: v2, entryType: 'reverse' }).first();
  assert.equal(rev.reason, 'checkin_disputed'); assert.equal(rev.delta, -1);
  await hooked.syncCheckin(v2); await hooked.syncCheckin(v2);
  assert.equal(Number((await db('LoyaltyStampEntry').where({ checkinId: v2, entryType: 'reverse' }).count({ n: '*' }).first()).n), 1, 'no duplicate reversal');
  await change(v2, 'valid', 'Checked: correct gym');
  assert.equal(await live(e.enrolmentId), 2);
  comp = await db('LoyaltyCompletion').where({ enrolmentId: e.enrolmentId }).first();
  assert.equal(comp.status, 'pending_issuance'); assert.ok(comp.reinstatedAt);
  await hooked.syncCheckin(v2);
  assert.equal(Number((await db('LoyaltyStampEntry').where({ checkinId: v2, entryType: 'restore' }).count({ n: '*' }).first()).n), 1, 'no duplicate restoration');
  // Repeated changes: flagged → valid → voided (final).
  await change(v2, 'flagged', 'Unusual pattern');
  await change(v2, 'valid', 'Pattern explained');
  await change(v2, 'voided', 'Confirmed duplicate scan');
  const entries = (await db('LoyaltyStampEntry').where({ checkinId: v2 }).orderBy('createdAt')).map(x => `${x.entryType}:${x.delta}`);
  assert.deepEqual(entries, ['earn:1', 'reverse:-1', 'restore:1', 'reverse:-1', 'restore:1', 'reverse:-1']);
  assert.equal(await live(e.enrolmentId), 1);
  assert.equal((await db('LoyaltyCompletion').where({ enrolmentId: e.enrolmentId }).first()).status, 'revoked');
  await assert.rejects(db('LoyaltyStampEntry').where({ checkinId: v2 }).del(), 'the ledger is append-only');
  assert.equal((await db('LoyaltyStampDayClaim').where({ userId: u, gymId: w.g, businessDate: `2026-${w.mm}-04`, active: true }).first()), undefined, 'the day is free again');
});

test('E3 D-R06: a reversal behind an issued reward puts it under review; behind a redeemed reward keeps it as evidence and opens an investigation', async () => {
  const w = await world({ month: 3, stampsRequired: 2 });
  const a = await member(w); const b = await member(w);
  const ea = await joined(w, a, day(w, 2, 8)); const eb = await joined(w, b, day(w, 2, 8));
  w.set(day(w, 5, 8));
  const av = [await visit(a, w.g, day(w, 3, 9)), await visit(a, w.g, day(w, 4, 9))];
  const bv = [await visit(b, w.g, day(w, 3, 9)), await visit(b, w.g, day(w, 4, 9))];
  for (const id of [...av, ...bv]) await w.stamps.syncCheckin(id);
  // M6 does issuance; simulate it for these synthetic rewards (completion → issued, reward → issued / redeemed).
  for (const [e, redeem] of [[ea, false], [eb, true]]) {
    await db('LoyaltyCompletion').where({ enrolmentId: e.enrolmentId }).update({ status: 'issued', issuedAt: w.clock(), version: 2 });
    await db('LoyaltyReward').where({ enrolmentId: e.enrolmentId }).update({ status: 'issued', issuedAt: w.clock(), expiresAt: new Date(+w.clock() + 30 * DAY) });
    if (redeem) await markRedeemed(db, { enrolmentId: e.enrolmentId }, { at: w.clock() });
  }
  await setCheckin(av[1], 'disputed');
  await setCheckin(bv[1], 'voided');
  const ra = await w.stamps.syncCheckin(av[1]);
  const rb = await w.stamps.syncCheckin(bv[1]);
  assert.equal(ra.results[0].reward, 'under_review');
  const rwA = await db('LoyaltyReward').where({ enrolmentId: ea.enrolmentId }).first();
  assert.equal(rwA.status, 'under_review');
  const reviewA = await db('LoyaltyRewardReview').where({ rewardId: rwA.id, status: 'open' }).first();
  assert.equal(reviewA.kind, 'stamp_reversed_before_redemption'); assert.equal(reviewA.sourceCheckinId, av[1]);
  assert.equal(rb.results[0].reward, 'investigation');
  const rwB = await db('LoyaltyReward').where({ enrolmentId: eb.enrolmentId }).first();
  assert.equal(rwB.status, 'redeemed', 'a redeemed reward is kept as evidence');
  assert.equal((await db('LoyaltyRewardReview').where({ rewardId: rwB.id }).first()).kind, 'stamp_reversed_after_redemption');
  assert.equal((await db('LoyaltyReconcileItem').where({ rewardId: rwB.id }).first()).kind, 'redeemed_reward_reversal');
  // Reinstatement restores the stamp; the review stays open for an admin to decide (never auto-resolved).
  await setCheckin(av[1], 'valid');
  assert.equal((await w.stamps.syncCheckin(av[1])).results[0].action, 'restore');
  assert.equal(await live(ea.enrolmentId), 2);
  assert.equal((await db('LoyaltyRewardReview').where({ rewardId: rwA.id }).first()).status, 'open');
});

test('E3 D-R25: a reinstated visit whose day was taken by another stamp is not stamped twice; the conflict is kept for investigation', async () => {
  const w = await world({ month: 4 });
  const u = await member(w);
  const e = await joined(w, u, day(w, 2, 8));
  w.set(day(w, 5, 8));
  // Two check-in rows on one EAT day at one gym (possible when a row carries no business date): only one may stamp.
  const a = await visit(u, w.g, day(w, 3, 9));
  const b = await visit(u, w.g, day(w, 3, 18), { businessDate: null });
  assert.equal((await w.stamps.syncCheckin(a)).results[0].action, 'earn');
  assert.equal((await w.stamps.syncCheckin(b)).results[0].reason, 'daily_cap');
  await setCheckin(a, 'disputed');
  await w.stamps.syncCheckin(a);
  assert.equal((await w.stamps.syncCheckin(b)).results[0].action, 'earn', 'the freed day can be used by the other visit');
  await setCheckin(a, 'valid');
  const r = await w.stamps.syncCheckin(a);
  assert.equal(r.results[0].reason, 'day_already_claimed'); assert.equal(r.results[0].item, 'reinstate_conflict');
  assert.equal(await live(e.enrolmentId), 1, 'one visit, one stamp per day');
  assert.equal((await db('LoyaltyReconcileItem').where({ checkinId: a, kind: 'reinstate_conflict' }).first()).status, 'open');
});

// ── Admin: removal and items ──────────────────────────────────────────────────

test('admin removal (D-R22): administrative releases the reservation; suspected fraud keeps the evidence and opens an investigation; resolution is audited', async () => {
  const w = await world({ month: 5 });
  const a = await member(w); const b = await member(w);
  const ea = await joined(w, a, day(w, 20, 8)); const eb = await joined(w, b, day(w, 20, 8));
  const admin = { id: C.adminId, role: 'admin' };
  assert.equal((await w.enrol.removeEnrolment({ actor: admin, enrolmentId: ea.enrolmentId, body: { kind: 'oops', reason: '' } })).error, 'validation_failed');
  const ra = await w.enrol.removeEnrolment({ actor: admin, enrolmentId: ea.enrolmentId, body: { kind: 'administrative', reason: 'Member asked by phone' } });
  assert.equal(ra.reservationReleased, true);
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: ea.enrolmentId }).first()).releaseReason, 'member_removed');
  const rb = await w.enrol.removeEnrolment({ actor: admin, enrolmentId: eb.enrolmentId, body: { kind: 'suspected_fraud', reason: 'Shared QR suspected' } });
  assert.equal(rb.reservationReleased, false); assert.ok(rb.investigationItemId);
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: eb.enrolmentId }).first()).status, 'reserved');
  const row = await db('LoyaltyEnrolment').where({ id: eb.enrolmentId }).first();
  assert.equal(row.removalKind, 'suspected_fraud'); assert.equal(row.removedBy, C.adminId);
  assert.equal((await w.enrol.removeEnrolment({ actor: admin, enrolmentId: eb.enrolmentId, body: { kind: 'administrative', reason: 'again' } })).error, 'not_active');
  const res = await hit('POST', `/admin/loyalty/items/${rb.investigationItemId}/resolve`, C.admin, { resolution: 'stamp_allocated', reason: 'x' });
  assert.equal(res.status, 422, 'resolution must fit the item kind');
  const ok = await hit('POST', `/admin/loyalty/items/${rb.investigationItemId}/resolve`, C.admin, { resolution: 'release_reservation', reason: 'Investigation finished: misuse confirmed' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: eb.enrolmentId }).first()).status, 'released');
  assert.equal((await hit('POST', `/admin/loyalty/items/${rb.investigationItemId}/resolve`, C.admin, { resolution: 'dismissed', reason: 'again' })).body.error, 'item_resolved');
  assert.ok(await db('AuditLog').where({ action: 'loyalty.item_resolved', target: rb.investigationItemId }).first());
  await assert.rejects(db('LoyaltyReconcileItem').where({ id: rb.investigationItemId }).update({ resolution: 'dismissed' }), 'a resolved item never changes');
});

// ── Member routes and isolation ───────────────────────────────────────────────

test('member routes: discovery hides partner cost and inventory; a member sees only their own cards and stamps', async () => {
  const w = await world({ month: 6 });
  const a = await member(w); const b = await member(w);
  const ea = await joined(w, a, day(w, 20, 8));
  const ma = { sub: a, userType: 'member' }; const mb = { sub: b, userType: 'member' };
  const list = await hit('GET', `/me/loyalty/campaigns?gymId=${w.g}`, ma);
  assert.equal(list.status, 200);
  const text = JSON.stringify(list.body);
  for (const secret of ['estimatedCostTzs', 'inventoryTotal', 'committedCount', 'fundedBy', 'createdBy']) assert.ok(!text.includes(secret), secret);
  const mine = (await hit('GET', '/me/loyalty/cards', ma)).body.cards;
  assert.equal(mine.length, 1); assert.equal(mine[0].enrolmentId, ea.enrolmentId);
  assert.deepEqual((await hit('GET', '/me/loyalty/cards', mb)).body.cards, []);
  assert.equal((await hit('GET', `/me/loyalty/cards/${ea.enrolmentId}/stamps`, mb)).status, 404, "another member's card is not found");
  assert.equal((await hit('GET', `/me/loyalty/cards/${ea.enrolmentId}/stamps`, ma)).status, 200);
  assert.equal((await hit('GET', `/me/loyalty/cards`, { sub: C.adminId, userType: 'admin' })).status, 403, 'members only');
  const draft = await hit('GET', '/me/loyalty/campaigns/lcp_does_not_exist', ma);
  assert.equal(draft.status, 404);
  const join = await hit('POST', `/me/loyalty/campaigns/${w.c.id}/enrol`, mb, joinBody(w));
  // The real clock is far past this 2026 world's end date: the route answers with an eligibility refusal, not a 500.
  assert.equal(join.status, 409); assert.equal(join.body.eligibility, 'campaign_expired');
});

// ── E5: financial and check-in isolation ──────────────────────────────────────

async function moneyCounts() {
  const { rows } = await db.raw(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
    AND table_name ~* '(subscription|payment|payout|settlement|invoice|benefitconsumption|passpurchase|wallet|clawback|statement)' ORDER BY 1`);
  const out = {};
  for (const { table_name: t } of rows) out[t] = Number((await db(t).count({ n: '*' }).first()).n);
  return out;
}

test('E5 financial isolation: enrolment, stamps, reversals, removal and withdrawal change no payment, subscription, settlement or payout record, and no check-in', async () => {
  const w = await world({ month: 7, stampsRequired: 2 });
  const u = await member(w);
  const v1 = await visit(u, w.g, day(w, 3, 9)); const v2 = await visit(u, w.g, day(w, 4, 9));
  const checkinsBefore = await db('Checkin').whereIn('id', [v1, v2]).orderBy('id');
  const before = await moneyCounts();
  await joined(w, u, day(w, 2, 8));
  w.set(day(w, 5, 8));
  await w.stamps.syncCheckin(v1); await w.stamps.syncCheckin(v2);
  await setCheckin(v2, 'disputed');
  await w.stamps.syncCheckin(v2);
  await setCheckin(v2, 'valid');
  await w.stamps.syncCheckin(v2);
  await setCheckin(v2, 'disputed');
  await w.stamps.syncCheckin(v2);
  await w.enrol.withdraw({ actor: { id: u, role: 'member' }, campaignId: w.c.id, body: { acknowledged: true } });
  assert.deepEqual(await moneyCounts(), before, 'no money, membership, settlement or payout row created or removed');
  // Every check-in field Loyalty could touch is as it was (the status fields are the ones this spec itself changed).
  const strip = ({ status, statusReason, statusChangedBy, statusChangedAt, ...rest }) => rest;
  const after = await db('Checkin').whereIn('id', [v1, v2]).orderBy('id');
  assert.deepEqual(after.map(strip), checkinsBefore.map(strip), 'Loyalty never writes a check-in');
  // Static boundary: no Loyalty M3 module writes outside Loyalty tables and AuditLog.
  for (const f of ['src/services/loyalty-stamp-service.mjs', 'src/services/loyalty-enrolment-service.mjs', 'src/services/loyalty-items.mjs']) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    const writes = [...src.matchAll(/(?:trx|q|db)\('([A-Za-z]+)'\)[^;\n]*\.(?:insert|update|del)\(/g)].map(m => m[1]);
    const raw = [...src.matchAll(/INSERT INTO "([A-Za-z]+)"/g)].map(m => m[1]);
    for (const t of [...writes, ...raw]) assert.ok(t.startsWith('Loyalty') || t === 'AuditLog', `${f} writes ${t}`);
  }
});

test('E5 a Loyalty failure never blocks a check-in or a status change: the hooks swallow errors', async () => {
  const broken = { transaction: async () => { throw new Error('database down'); } };
  const svc = createLoyaltyStampService({ db: broken, flags: () => ({ loyalty: true, stamps: true }), log: silent });
  assert.equal(await svc.onCheckin({ id: 'chk_x' }), null);
  assert.equal(await svc.onStatusChanged({ checkinId: 'chk_x' }), null);
  assert.equal(svc.counters().failures, 2);
  const rows = new Map([['chk_1', { id: 'chk_1', status: 'valid' }]]);
  const statusSvc = createCheckinStatusService({
    checkins: { findByIdAsync: async id => rows.get(id), updateByIdAsync: async (id, patch) => { rows.set(id, { ...rows.get(id), ...patch }); return rows.get(id); } },
    auditLog: { insertAsync: async () => {} },
    onStatusChanged: async () => { throw new Error('loyalty exploded'); },
  });
  const warn = console.warn; console.warn = () => {};
  try {
    const r = await statusSvc.setStatus({ checkinId: 'chk_1', status: 'disputed', reason: 'Member says wrong gym', actorId: 'adm' });
    assert.equal(r.checkin.status, 'disputed');
  } finally { console.warn = warn; }
  // And the real check-in hook list includes the Loyalty reaction without awaiting a failure.
  const services = fs.readFileSync(path.join(root, 'src/bootstrap/services.mjs'), 'utf8');
  assert.match(services, /Promise\.allSettled\(\[[\s\S]*loyaltyStampService\.onCheckin\(checkin\)/);
  assert.match(services, /onStatusChanged: change => loyaltyStampService\.onStatusChanged\(change\)/);
});

// ── Founder decisions D-R26..D-R30 ────────────────────────────────────────────

test('D-R26: an intentional shutdown and the first activation are recorded with LOYALTY off; visits before the first activation never qualify', async () => {
  const w = await world({ month: 8 });
  const u = await member(w);
  const e = await joined(w, u, day(w, 2, 8));
  w.set(day(w, 10, 8));
  const early = await visit(u, w.g, day(w, 3, 9)); const later = await visit(u, w.g, day(w, 5, 9)); const off = await visit(u, w.g, day(w, 6, 9));
  // Everything Loyalty is off; only the independent control is on.
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  const shutdown = { scope: 'programme', kind: 'programme_disabled', startedAt: day(w, 6, 0).toISOString(), endedAt: day(w, 6, 23).toISOString(), reason: 'Planned stop (synthetic)' };
  assert.equal((await hit('POST', '/admin/loyalty/availability', C.admin, shutdown)).status, 404, 'off by default');
  process.env.LOYALTY_AVAILABILITY_CONTROL = 'true';
  assert.equal(loyaltyFlags().loyalty, false);
  assert.equal((await hit('POST', '/admin/loyalty/availability', C.adminNoScope, shutdown)).status, 403);
  const rec = await hit('POST', '/admin/loyalty/availability', C.admin, shutdown);
  assert.equal(rec.status, 201, JSON.stringify(rec.body)); made.periods.push(rec.body.period.id);
  assert.equal((await hit('GET', '/admin/loyalty/items', C.admin)).status, 404, 'the control opens nothing else');
  assert.equal((await hit('POST', '/admin/loyalty/availability/activation', C.admin, { activatedAt: new Date(Date.now() + DAY).toISOString(), reason: 'future' })).status, 422);
  const act = await hit('POST', '/admin/loyalty/availability/activation', C.admin, { activatedAt: day(w, 4, 0).toISOString(), reason: 'Official start (synthetic)' });
  assert.equal(act.status, 201, JSON.stringify(act.body)); assert.equal(act.body.activation.source, 'official');
  assert.ok(await db('AuditLog').where({ action: 'loyalty.programme_activation_recorded', actor: C.adminId }).first());
  flagsOn();
  assert.equal((await w.stamps.syncCheckin(early)).results[0].reason, 'before_programme_activation');
  assert.equal((await w.stamps.syncCheckin(later)).results[0].action, 'earn', 'an unrecorded switch-off after activation is a processing interruption');
  assert.equal((await w.stamps.syncCheckin(off)).results[0].reason, 'programme_disabled_at_visit');
  assert.equal(await live(e.enrolmentId), 1);
  // A correction is a new record (history is append-only); the latest applies. Put the spec baseline back for later tests.
  assert.equal((await hit('POST', '/admin/loyalty/availability/activation', C.admin, { activatedAt: '2025-12-01T00:00:00Z', reason: 'Corrected date (synthetic)' })).status, 201);
  assert.equal((await w.stamps.syncCheckin(early)).results[0].action, 'earn');
});

test('D-R27: rejoining is unlimited for a member who left, and impossible for one FitFlex removed or is investigating; join/leave requests are limited', async () => {
  const w = await world({ month: 9 });
  const u = await member(w); const actor = { id: u, role: 'member' };
  for (let n = 1; n <= 4; n += 1) {
    const e = await joined(w, u, day(w, 2 + n, 8));
    assert.equal(e.periodNo, n); assert.equal(e.stamps, 0);
    w.set(day(w, 2 + n, 10));
    assert.ok((await w.enrol.withdraw({ actor, campaignId: w.c.id, body: { acknowledged: true } })).enrolment);
  }
  assert.equal((await db('LoyaltyEnrolment').where({ campaignId: w.c.id, userId: u })).length, 4);
  const admin = { id: C.adminId, role: 'admin' };
  for (const kind of ['administrative', 'suspected_fraud']) {
    const id = await member(w);
    const e = await joined(w, id);
    await w.enrol.removeEnrolment({ actor: admin, enrolmentId: e.enrolmentId, body: { kind, reason: 'spec removal' } });
    const again = await w.enrol.enrol({ actor: { id, role: 'member' }, campaignId: w.c.id, body: joinBody(w) });
    assert.equal(again.error, 'administrative_restriction', kind);
    assert.ok(!/fraud|investigat/i.test(JSON.stringify(again)), 'the member is not told about an investigation');
  }
  // An open investigation also blocks other campaigns.
  const w2 = await world({ month: 9 });
  const suspect = await member(w);
  const se = await joined(w, suspect);
  await w.enrol.removeEnrolment({ actor: admin, enrolmentId: se.enrolmentId, body: { kind: 'suspected_fraud', reason: 'spec removal' } });
  await membership(suspect, w2.g, { from: day(w2, 1, 4), to: day(w2, 28, 4) });
  assert.equal((await w2.enrol.eligibility({ userId: suspect, campaignId: w2.c.id })).eligibility, 'administrative_restriction');
  const claims = { sub: u, userType: 'member' };
  const codes = [];
  for (let i = 0; i < 11; i += 1) codes.push((await hit('POST', `/me/loyalty/campaigns/${w.c.id}/withdraw`, claims, {})).status);
  assert.deepEqual([...new Set(codes.slice(0, 10))], [422]); assert.equal(codes[10], 429);
});

test('D-R28: investigation targets are computed and steps recorded once; passing a target releases and resolves nothing', async () => {
  const w = await world({ month: 10 });
  const u = await member(w);
  const e = await joined(w, u, day(w, 3, 8));
  const admin = { id: C.adminId, role: 'admin' };
  const { investigationItemId: id } = await w.enrol.removeEnrolment({ actor: admin, enrolmentId: e.enrolmentId, body: { kind: 'suspected_fraud', reason: 'Shared QR suspected' } });
  const get = async () => (await w.enrol.listItems({ gymId: w.g, kind: 'fraud_investigation' })).items.find(i => i.id === id);
  assert.deepEqual((await get()).investigation.overdue, { start: false, escalate: false, resolve: false, seniorReview: false });
  w.set(day(w, 20, 8));
  assert.deepEqual((await get()).investigation.overdue, { start: true, escalate: true, resolve: true, seniorReview: true });
  assert.equal((await get()).status, 'open');
  assert.equal((await db('LoyaltyReward').where({ enrolmentId: e.enrolmentId }).first()).status, 'reserved');
  assert.equal((await w.enrol.recordItemStep({ actor: admin, itemId: id, body: { step: 'nope', reason: 'abc' } })).error, 'validation_failed');
  const r = await w.enrol.recordItemStep({ actor: admin, itemId: id, body: { step: 'investigation_started', reason: 'Reviewing scans' } });
  assert.equal(r.item.investigationStartedBy, C.adminId); assert.equal(r.item.investigation.overdue.start, false); assert.equal(r.item.status, 'open');
  assert.equal((await w.enrol.recordItemStep({ actor: admin, itemId: id, body: { step: 'investigation_started', reason: 'again' } })).error, 'step_already_recorded');
  await assert.rejects(db('LoyaltyReconcileItem').where({ id }).update({ investigationStartedAt: new Date() }), /never changes/);
});

test('D-R30: a closing campaign never takes a visit that belongs to the newer campaign; a delayed visit still goes to the old one', async () => {
  const w = await world({ month: 10 });
  const u = await member(w, { to: new Date('2026-11-20T00:00:00Z') });
  const a = await joined(w, u, day(w, 2, 8));
  process.env.LOYALTY_LIFECYCLE = 'true';
  w.set(day(w, 28, 1));
  await w.life.run();
  let b = (await w.svc.createDraft({ actor: w.owner, gymId: w.g, body: draftBody({ startsAt: '2026-10-29', endsAt: '2026-11-15' }) })).campaign;
  b = (await w.svc.submit({ actor: w.owner, gymId: w.g, campaignId: b.id, body: { version: b.version } })).campaign;
  b = (await w.svc.approve({ actor: w.admin, campaignId: b.id, body: { version: b.version, passExposureAcknowledged: true, passExposureNote: 'Spec: Pass exposure checked (M7-1B G11)' } })).campaign;
  w.set(day(w, 29, 1));
  await w.life.run();
  assert.equal((await db('LoyaltyCampaign').where({ id: w.c.id }).first()).status, 'closing');
  const bTerms = (await db('LoyaltyCampaignTerms').where({ campaignId: b.id, status: 'approved' }).first()).id;
  w.set(day(w, 29, 8));
  const eb = (await w.enrol.enrol({ actor: { id: u, role: 'member' }, campaignId: b.id, body: joinBody(w, { termsId: bTerms }) })).enrolment;
  assert.ok(eb);
  const delayed = await visit(u, w.g, day(w, 26, 9));  // old campaign, processed only now
  const gap = await visit(u, w.g, day(w, 28, 9));      // between the two
  const current = await visit(u, w.g, day(w, 30, 9));  // both enrolments are still active; only the new campaign is valid
  w.set(day(w, 31, 8));
  const one = async id => (await w.stamps.syncCheckin(id)).results.filter(r => r.action === 'earn').map(r => r.enrolmentId);
  assert.deepEqual(await one(current), [eb.enrolmentId]);
  assert.deepEqual(await one(delayed), [a.enrolmentId]);
  assert.deepEqual(await one(gap), []);
  assert.equal(await live(a.enrolmentId), 1); assert.equal(await live(eb.enrolmentId), 1);
});

test('a card that reaches its target only after the member left has no reservation: an item for a person, never a completion', async () => {
  const w = await world({ month: 11, stampsRequired: 2 });
  const u = await member(w);
  const e = await joined(w, u, day(w, 2, 8));
  w.set(day(w, 5, 8));
  await w.stamps.syncCheckin(await visit(u, w.g, day(w, 3, 9)));
  const late = await visit(u, w.g, day(w, 4, 9)); // not processed before the member leaves
  await w.enrol.withdraw({ actor: { id: u, role: 'member' }, campaignId: w.c.id, body: { acknowledged: true } });
  const r = await w.stamps.syncCheckin(late);
  assert.equal(r.results[0].action, 'earn'); assert.equal(r.results[0].item, 'completion_without_reservation');
  assert.equal(await db('LoyaltyCompletion').where({ enrolmentId: e.enrolmentId }).first(), undefined);
  assert.equal((await db('LoyaltyReconcileItem').where({ enrolmentId: e.enrolmentId }).first()).kind, 'completion_without_reservation');
});
