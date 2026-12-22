// FitFlex Rewards (Loyalty) · M6a — issuance, reward codes, validation, confirmation, expiry protection, inventory and
// correction readiness. Real Postgres store (isolated CI database only), synthetic data, an isolated test secret and a
// fake clock in 2025 (each test its own month). docs/loyalty-m6a-issuance-redemption.md.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { ensureInit } from '../functions/index.mjs';
import { LOYALTY_FLAGS, loyaltyFlags } from '../src/shared/feature-flags.mjs';
import { gymGate, loyaltyRedemptionService as liveSvc } from '../src/bootstrap/services.mjs';
import { createLoyaltyCampaignService } from '../src/services/loyalty-campaign-service.mjs';
import { createLoyaltyLifecycleService } from '../src/services/loyalty-lifecycle-service.mjs';
import { createLoyaltyEnrolmentService } from '../src/services/loyalty-enrolment-service.mjs';
import { createLoyaltyStampService } from '../src/services/loyalty-stamp-service.mjs';
import { createLoyaltyRedemptionService } from '../src/services/loyalty-redemption-service.mjs';
import { openItem } from '../src/services/loyalty-items.mjs';
import * as R from '../src/shared/loyalty-rules.mjs';
import { checkRedemptionConfig, parseCodeKeys, redemptionSettings } from '../src/shared/loyalty-redemption-config.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty M6a specs run only with FITFLEX_USE_CI_DB=1');
assert.match((await db.raw('select current_database() as n')).rows[0].n, /ci/, 'refusing to run outside an isolated CI database');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const m6a = createRequire(import.meta.url)('../db/migrations/20270404090000-loyalty-redemption.cjs');
// M6b builds on these tables: its migration is rolled back first and re-applied after (inside the same rolled-back transaction).
const m6b = createRequire(import.meta.url)('../db/migrations/20270411090000-loyalty-redemption-cases.cjs');
const m6d = createRequire(import.meta.url)('../db/migrations/20270418090000-loyalty-fulfilment-exceptions.cjs');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const DAY = 86_400_000;
const MIN = 60_000;
const made = { users: [], gyms: [], checkins: [] };
const C = {};
let server; let base;
const silent = { warn: () => {}, error: () => {} };
// An isolated, throw-away test secret (never a production key).
const TEST_KEYS = `spec1:${randomBytes(32).toString('hex')}`;

// ── fixtures ──────────────────────────────────────────────────────────────────
async function gym() {
  const id = uid('gym_ly6a');
  await db('Gym').insert({ id, name: `Loyalty M6a Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories: ['direct', 'platform_pass'], version: 1, updatedBy: 'spec_admin', reason: 'spec gym (synthetic)' });
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'enablement', entityId: id, gymId: id, toState: 'enabled', actorId: 'spec_admin', actorRole: 'admin',
    data: JSON.stringify({ stampsEnabled: true, allowedCategories: ['direct', 'platform_pass'] }), at: new Date('2024-01-01T00:00:00Z') });
  return id;
}
async function user(userType, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName: `Amina Spec${id.slice(-4)} Kweka`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function visit(memberId, gymId, at, { type = 'direct_sub' } = {}) {
  const id = uid('chk');
  await db('Checkin').insert({ id, memberId, gymId, timestamp: at, method: 'gym_scanned', subscriptionType: type, gymTier: 'standard', creditsDeductedTzs: 0,
    visitConsumed: true, status: 'valid', source: 'member_qr_by_staff', businessDate: R.eatDay(at) });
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
const ALL_ON = ['LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_ENROLMENT', 'LOYALTY_STAMPS', 'LOYALTY_RECONCILIATION', 'LOYALTY_PLATFORM_MEMBERS', 'LOYALTY_ISSUANCE', 'LOYALTY_REDEEM'];
const flagsOn = (list = ALL_ON) => { for (const f of LOYALTY_FLAGS) delete process.env[f]; for (const f of list) process.env[f] = 'true'; };
const off = f => { delete process.env[f]; };

/** A synthetic campaign in `month` of 2025 with every service on one fake clock. */
async function world({ month, stampsRequired = 3, inventoryTotal = 20, hook = false, welcomeCredits = 0 }) {
  const g = await gym();
  const owner = { id: await user('gym_operator', { gymIds: [g] }), role: 'owner', gymIds: [g] };
  const staff = await user('gym_staff', { gymIds: [g], aclPermissions: ['loyalty_redeem'] });
  const staff2 = await user('gym_staff', { gymIds: [g], aclPermissions: ['loyalty_redeem', 'checkins'] });
  const manager = await user('gym_staff', { gymIds: [g], aclPermissions: ['loyalty_manage'] });
  const mm = String(month).padStart(2, '0');
  let now = new Date(`2025-${mm}-01T06:00:00Z`);
  const clock = () => now;
  const svc = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const enrol = createLoyaltyEnrolmentService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const red = createLoyaltyRedemptionService({ db, flags: loyaltyFlags, now: clock, log: silent });
  const stamps = createLoyaltyStampService({ db, flags: loyaltyFlags, now: clock, log: silent, ...(hook ? { afterCompletion: ids => red.afterCompletion(ids) } : {}) });
  const life = createLoyaltyLifecycleService({ db, gymGate, flags: loyaltyFlags, now: clock });
  let c = (await svc.createDraft({ actor: owner, gymId: g, body: {
    name: bi('Visit 3 times'), description: bi('A stamp per visit'), rewardName: bi('Gym towel'), rewardDescription: bi('One towel'), terms: bi('One reward per member.'),
    stampsRequired, rewardValidityDays: 30, inventoryTotal, estimatedCostTzs: 15000, startsAt: `2025-${mm}-02`, endsAt: `2025-${mm}-27`, welcomeCredits } })).campaign;
  c = (await svc.submit({ actor: owner, gymId: g, campaignId: c.id, body: { version: c.version } })).campaign;
  c = (await svc.approve({ actor: { id: C.adminId, role: 'admin' }, campaignId: c.id, body: { version: c.version, passExposureAcknowledged: true, passExposureNote: 'Spec: Pass exposure checked (M7-1B G11)' } })).campaign;
  now = new Date(+R.eatDayBounds(`2025-${mm}-02`).start + 60_000);
  process.env.LOYALTY_LIFECYCLE = 'true';
  await life.run();
  off('LOYALTY_LIFECYCLE');
  c = await db('LoyaltyCampaign').where({ id: c.id }).first();
  assert.equal(c.status, 'active');
  const termsId = (await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first()).id;
  return { g, c, termsId, mm, clock, now: () => now, set: d => { now = new Date(d); }, add: msAhead => { now = new Date(+now + msAhead); }, enrol, stamps, red, life, svc, owner, staff, staff2, manager };
}
const day = (w, d, hour = 9, minute = 0) => new Date(Date.UTC(2025, Number(w.mm) - 1, d, hour - 3, minute)); // EAT
async function member(w, { home = true } = {}) {
  const u = await user('member');
  await db('Subscription').insert({ id: uid('sub'), memberId: u, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: day(w, 1, 4), cycleStartedAt: day(w, 1, 4),
    renewsAt: day(w, 28, 4), expiresAt: day(w, 28, 4), ...(home ? { homeGymId: w.g } : {}), createdAt: day(w, 1, 4) });
  return u;
}
async function join(w, u, at) {
  w.set(at);
  const r = await w.enrol.enrol({ actor: { id: u, role: 'member' }, campaignId: w.c.id, body: { termsId: w.termsId, acceptTerms: true, consentVersion: R.LOYALTY_CONSENT_VERSION, idempotencyKey: uid('join') } });
  assert.ok(r.enrolment, JSON.stringify(r));
  return r.enrolment.enrolmentId;
}
/** A member who joins on day 3 and completes the 3-stamp card on days 4–6. → { u, e, rewardId } */
async function earn(w, { from = 4 } = {}) {
  const u = await member(w);
  const e = await join(w, u, day(w, 3, 8));
  for (let d = from; d < from + 3; d += 1) {
    const id = await visit(u, w.g, day(w, d));
    w.set(day(w, d, 9, 1));
    await w.stamps.syncCheckin(id);
  }
  const reward = await db('LoyaltyReward').where({ enrolmentId: e }).first();
  return { u, e, rewardId: reward.id };
}
const reward = id => db('LoyaltyReward').where({ id }).first();
const committed = async w => Number((await db('LoyaltyCampaign').where({ id: w.c.id }).first('committedCount')).committedCount);
const asMember = u => ({ id: u, role: 'member' });
const asPerson = id => ({ id });
async function ready(w, opts) {
  const r = await earn(w, opts);
  const out = await w.red.issueEnrolment(r.e);
  assert.equal(out.issued, true, JSON.stringify(out));
  return r;
}
async function codeFor(w, u, rewardId) {
  const out = await w.red.createCredential({ actor: asMember(u), rewardId });
  assert.ok(out.credential, JSON.stringify(out));
  return out.credential;
}
async function validated(w, staffId, input) {
  const v = await w.red.validate({ actor: asPerson(staffId), gymId: w.g, body: input });
  assert.ok(v.validation, JSON.stringify(v));
  return v.validation;
}
const confirmAs = (w, staffId, validationId, key = uid('idem')) => w.red.confirm({ actor: asPerson(staffId), gymId: w.g, body: { validationId, idempotencyKey: key } });

before(async () => {
  flagsOn();
  process.env.LOYALTY_CODE_HMAC_KEYS = TEST_KEYS;
  C.platformBefore = await db('LoyaltyEvent').where({ entityType: 'platform' }).pluck('id');
  C.globalBefore = await db('LoyaltyRedemptionInterruption').where({ scope: 'global' }).pluck('id');
  C.switchBefore = await db('LoyaltyEvent').where({ entityType: 'redeem_switch' }).pluck('id');
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'availability', entityId: R.PROGRAMME_ACTIVATION_ID, toState: 'activated', actorId: 'spec_admin', actorRole: 'admin', reason: 'spec',
    data: JSON.stringify({ recordedAt: '2024-01-01T00:00:00Z' }), at: new Date('2024-01-01T00:00:00Z') });
  C.adminId = await user('admin', { portalUser: true, aclPermissions: ['loyalty'] });
  C.admin = { sub: C.adminId, userType: 'admin', portalUser: true, aclPermissions: ['loyalty'] };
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

beforeEach(() => { flagsOn(); process.env.LOYALTY_CODE_HMAC_KEYS = TEST_KEYS; });

after(async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  delete process.env.LOYALTY_CODE_HMAC_KEYS;
  // Test teardown only: append-only and no-delete guards bypassed with session_replication_role (isolated CI database).
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    const c = trx('LoyaltyCampaign').whereIn('gymId', made.gyms).select('id');
    const rw = trx('LoyaltyReward').whereIn('gymId', made.gyms).select('id');
    await trx('LoyaltyRedemptionCorrection').whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemption').whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemptionValidation').whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemptionCredential').whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemptionAttempt').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyRewardExpiryAdjustment').whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemptionInterruption').whereIn('gymId', made.gyms).orWhereIn('campaignId', c).orWhereIn('rewardId', rw).del();
    await trx('LoyaltyRedemptionInterruption').where({ scope: 'global' }).whereNotIn('id', C.globalBefore).del();
    await trx('LoyaltyReconcileItem').whereIn('gymId', made.gyms).orWhereIn('userId', made.users).del();
    await trx('LoyaltyCompletion').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyRewardReview').whereIn('rewardId', rw).del();
    await trx('LoyaltyEnrolmentAttempt').whereIn('campaignId', c).del();
    await trx('LoyaltyStampDayClaim').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyStampEntry').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyReward').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyEnrolment').whereIn('campaignId', c).del();
    await trx('LoyaltyCampaignTerms').whereIn('campaignId', c).del();
    await trx('LoyaltyEvent').where({ entityType: 'platform' }).whereNotIn('id', C.platformBefore).del();
    await trx('LoyaltyEvent').where({ entityType: 'redeem_switch' }).whereNotIn('id', C.switchBefore).del();
    await trx('LoyaltyProcessorCursor').del();
    await trx('LoyaltyEvent').where({ entityId: R.PROGRAMME_ACTIVATION_ID }).del();
    await trx('LoyaltyEvent').whereIn('gymId', made.gyms).del();
    const ids = (await c).map(r => r.id);
    await trx('LoyaltyCampaign').whereIn('id', ids).update({ finaliseRunId: null, finalisedAt: null });
    await trx('LoyaltyReconcileRun').whereIn('campaignId', ids).orWhereIn('gymId', made.gyms).del();
    await trx('LoyaltyCampaign').whereIn('id', ids).del();
    await trx('LoyaltyGymEnablement').whereIn('gymId', made.gyms).del();
    await trx('Checkin').whereIn('id', made.checkins).orWhereIn('gymId', made.gyms).del();
    await trx('Subscription').whereIn('memberId', made.users).del();
  });
  await db('AuditLog').where('action', 'like', 'loyalty.%').where(b => b.whereIn('actor', made.users).orWhere('actor', 'like', 'system:loyalty%')).del();
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await new Promise(resolve => server.close(resolve));
  await db.destroy();
});

// ── Rules and configuration ──────────────────────────────────────────────────

test('rules: display name, input parsing, references and the platform settings', () => {
  assert.equal(R.memberDisplayName('Amina Hassani Kweka'), 'Amina K.');
  assert.equal(R.memberDisplayName('Juma'), 'Juma');
  assert.equal(R.memberDisplayName(''), null);
  assert.deepEqual(R.parseRedemptionInput({ code: '12 34 56' }), { kind: 'code', value: '123456' });
  assert.equal(R.parseRedemptionInput({ code: '12345' }).error, 'invalid_code');
  assert.equal(R.parseRedemptionInput({ token: 'fitflex-member:usr_1' }).error, 'not_a_reward_code');
  assert.equal(R.parseRedemptionInput({ token: 'ffr1.abc', code: '123456' }).error, 'one_of_token_or_code');
  assert.equal(R.parseRedemptionInput({}).error, 'token_or_code_required');
  for (let i = 0; i < 50; i += 1) assert.match(R.referenceFrom(randomBytes(6)), R.REFERENCE_PATTERN);
  assert.deepEqual(redemptionSettings({}).codeTtlMinutes, 5);
  assert.deepEqual(redemptionSettings({ LOYALTY_CODE_TTL_MINUTES: '99' }).codeTtlMinutes, 5, 'out of range falls back');
  assert.equal(redemptionSettings({}).maxCodeAttempts, 5);
  assert.equal(redemptionSettings({}).correctionWindowMinutes, 15);
});

test('F-M6-7: start-up validation of the code keys never reveals a secret', () => {
  assert.equal(checkRedemptionConfig({}).ok, false);
  const short = checkRedemptionConfig({ LOYALTY_CODE_HMAC_KEYS: 'k1:tooshort' });
  assert.equal(short.ok, false);
  assert.ok(!short.problems.join(' ').includes('tooshort'), 'the secret is never echoed');
  const two = parseCodeKeys({ LOYALTY_CODE_HMAC_KEYS: `a:${'x'.repeat(32)},b:${'y'.repeat(40)}`, LOYALTY_CODE_KEY_ID: 'b' });
  assert.equal(two.currentId, 'b');
  assert.equal(checkRedemptionConfig({ LOYALTY_CODE_HMAC_KEYS: `a:${'x'.repeat(32)}`, LOYALTY_CODE_KEY_ID: 'zz' }).ok, false);
  assert.equal(checkRedemptionConfig({ LOYALTY_CODE_HMAC_KEYS: TEST_KEYS }).ok, true);
});

test('D-R49: four independent switches, all off by default', () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  const f0 = loyaltyFlags();
  assert.equal(f0.issuance, false); assert.equal(f0.redeem, false); assert.equal(f0.corrections, false); assert.equal(f0.notifications, false);
  process.env.LOYALTY = 'true'; process.env.LOYALTY_ISSUANCE = 'true';
  assert.equal(loyaltyFlags().issuance, true); assert.equal(loyaltyFlags().redeem, false);
  process.env.LOYALTY_REDEMPTION_CORRECTIONS = 'true';
  assert.equal(loyaltyFlags().corrections, true, 'A3: corrections need LOYALTY only, not LOYALTY_REDEEM');
  process.env.LOYALTY_REDEEM = 'true';
  assert.equal(loyaltyFlags().corrections, true);
  delete process.env.LOYALTY;
  assert.equal(loyaltyFlags().corrections, false, 'corrections still need LOYALTY');
  process.env.LOYALTY = 'true';
  off('LOYALTY_ISSUANCE');
  assert.equal(loyaltyFlags().redeem, true, 'redemption does not need issuance');
});

// ── Issuance ─────────────────────────────────────────────────────────────────

test('issuance: a completed card is issued once, validity starts at issuance from the terms snapshot', async () => {
  const w = await world({ month: 1 });
  const { e, rewardId } = await earn(w);
  assert.equal((await reward(rewardId)).status, 'reserved');
  assert.equal((await db('LoyaltyCompletion').where({ enrolmentId: e }).first()).status, 'pending_issuance');
  w.set(day(w, 7, 10));
  const out = await w.red.issueEnrolment(e);
  assert.equal(out.issued, true);
  const r = await reward(rewardId);
  assert.equal(r.status, 'issued');
  assert.equal(+r.issuedAt, +day(w, 7, 10));
  assert.equal(+r.expiresAt, +day(w, 7, 10) + 30 * DAY, 'rewardValidityDays from the approved terms, counted from issuance');
  assert.equal(r.rewardSnapshot.rewardName.en, 'Gym towel');
  assert.equal(r.rewardSnapshot.termsId, w.termsId);
  assert.equal((await db('LoyaltyCompletion').where({ enrolmentId: e }).first()).status, 'issued');
  assert.equal((await w.red.issueEnrolment(e)).skipped, 'completion_issued', 'a second run changes nothing');
  assert.equal((await w.red.issuePending()).issued.includes(rewardId), false);
  assert.equal((await reward(rewardId)).version, r.version);
  const notes = await db('LoyaltyEvent').where({ entityId: rewardId, reason: 'notification_prepared' });
  assert.equal(notes.length, 1);
  assert.equal(notes[0].data.notification.kind, 'reward_issued');
  assert.equal(notes[0].data.delivered, false, 'M9 sends; M6a only prepares');
});

test('issuance: cards completed before M6 are issued when it goes live, validity from then; issuance off leaves them waiting', async () => {
  const w = await world({ month: 2 });
  off('LOYALTY_ISSUANCE');
  const a = await earn(w);
  const b = await earn(w, { from: 7 });
  assert.equal((await w.red.issuePending()).error, 'issuance_disabled');
  assert.equal((await reward(a.rewardId)).status, 'reserved');
  process.env.LOYALTY_ISSUANCE = 'true';
  w.set(day(w, 20, 12));
  const run = await w.red.issuePending();
  assert.ok(run.issued.includes(a.rewardId) && run.issued.includes(b.rewardId));
  assert.equal(+(await reward(a.rewardId)).issuedAt, +day(w, 20, 12), 'validity starts at issuance, not completion');
  assert.equal((await w.red.issuePending()).issued.length, 0, 'idempotent');
});

test('issuance: concurrent runs and retries issue exactly once', async () => {
  const w = await world({ month: 3 });
  const { e, rewardId } = await earn(w);
  const before = (await reward(rewardId)).version;
  const outs = await Promise.all(Array.from({ length: 6 }, () => w.red.issueEnrolment(e)));
  assert.equal(outs.filter(o => o.issued).length, 1, JSON.stringify(outs));
  assert.equal((await reward(rewardId)).version, before + 1);
  assert.equal((await db('LoyaltyEvent').where({ entityId: rewardId, toState: 'issued', entityType: 'reward', fromState: 'reserved' })).length, 1);
});

test('issuance: the stamp that completes the card issues straight away when LOYALTY_ISSUANCE is on (hook never throws)', async () => {
  const w = await world({ month: 4, hook: true });
  const { rewardId } = await earn(w);
  assert.equal((await reward(rewardId)).status, 'issued');
  off('LOYALTY_ISSUANCE');
  const later = await earn(w, { from: 8 });
  assert.equal((await reward(later.rewardId)).status, 'reserved', 'off: waits for the issuance run');
});

test('issuance: open investigations hold the card; resolving them releases it; welcome-credited and transitioned members issue the same way', async () => {
  const w = await world({ month: 5 });
  const { e, rewardId, u } = await earn(w);
  const item = await openItem(db, { kind: 'fraud_investigation', dedupeKey: uid('fi'), campaignId: w.c.id, gymId: w.g, enrolmentId: e, userId: u, openedBy: 'spec' }, w.now());
  const held = await w.red.issueEnrolment(e);
  assert.equal(held.held, 'investigation_open');
  assert.equal((await reward(rewardId)).status, 'reserved');
  await db('LoyaltyReconcileItem').where({ id: item.id }).update({ status: 'resolved', resolution: 'dismissed', resolvedBy: 'spec', resolvedAt: w.now(), resolutionReason: 'synthetic check' });
  assert.equal((await w.red.issueEnrolment(e)).issued, true);
  // A member whose membership then ends (or who changes category) keeps the earned reward (F-M6-2).
  await db('Subscription').where({ memberId: u }).update({ status: 'expired', expiresAt: day(w, 7) });
  w.set(day(w, 8, 10));
  const code = await codeFor(w, u, rewardId);
  const v = await validated(w, w.staff, { code: code.code });
  const done = await confirmAs(w, w.staff, v.id);
  assert.match(done.redemption.reference, R.REFERENCE_PATTERN);
  assert.equal(await db('Subscription').where({ memberId: u, status: 'active' }).first(), undefined, 'redemption never grants or renews access');
});

test('issuance: a card completed before the campaign closed is still issued after closure', async () => {
  const w = await world({ month: 6 });
  const { e, rewardId } = await earn(w);
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyCampaign').where({ id: w.c.id }).update({ status: 'completed', finalisedAt: day(w, 28), finaliseRunId: uid('run') });
  });
  w.set(day(w, 29, 10));
  assert.equal((await w.red.issueEnrolment(e)).issued, true);
  assert.equal((await reward(rewardId)).status, 'issued');
});

test('D-R49: issued while redemption is off — the validity clock is protected until redemption returns (≥ 7 days after)', async () => {
  const w = await world({ month: 12 });
  off('LOYALTY_REDEEM');
  const { e, rewardId, u } = await earn(w);
  w.set(day(w, 7, 10));
  assert.equal((await w.red.issueEnrolment(e)).issued, true);
  const open = await db('LoyaltyRedemptionInterruption').where({ scope: 'global', cause: 'redeem_switch_off' }).whereNull('endedAt').first();
  assert.ok(open, 'a global interruption is open while redemption is off');
  const route = await hit('post', `/me/loyalty/rewards/${rewardId}/code`, { sub: u, userType: 'member' });
  assert.deepEqual([route.status, route.body.error], [404, 'feature_disabled']);
  w.set(+day(w, 7, 10) + 45 * DAY);
  const run = await w.red.runExpiry();
  assert.equal(run.expired.filter(x => x.campaignId === w.c.id).length, 0, 'never expires while redemption is unavailable');
  assert.equal((await reward(rewardId)).status, 'issued');
  process.env.LOYALTY_REDEEM = 'true';
  const back = w.now();
  await w.red.runExpiry();
  assert.ok((await db('LoyaltyRedemptionInterruption').where({ id: open.id }).first()).endedAt, 'closed when redemption returns');
  const p = await w.red.protection(await reward(rewardId), back);
  assert.ok(+p.expiresAt >= +back + 7 * DAY, 'at least 7 days after redemption is restored');
  assert.equal(+p.expiresAt, +back + 30 * DAY, 'here the member keeps the full 30 days they had when it went off');
});

// ── Credentials and validation ───────────────────────────────────────────────

test('credentials: QR token + 6-digit code, hashes only, 5 minutes, regeneration invalidates the previous one', async () => {
  const w = await world({ month: 1 });
  const { u, rewardId } = await ready(w, { from: 10 });
  const first = await codeFor(w, u, rewardId);
  assert.ok(first.token.startsWith(R.REWARD_TOKEN_PREFIX));
  assert.match(first.code, /^\d{6}$/);
  assert.equal(first.ttlSeconds, 300);
  const row = await db('LoyaltyRedemptionCredential').where({ id: first.id }).first();
  assert.ok(!JSON.stringify(row).includes(first.code) && !JSON.stringify(row).includes(first.token), 'only hashes are stored');
  assert.equal(row.codeKeyId, 'spec1');
  w.add(MIN);
  const second = await codeFor(w, u, rewardId);
  assert.equal((await db('LoyaltyRedemptionCredential').where({ id: first.id }).first()).status, 'superseded');
  assert.equal((await db('LoyaltyRedemptionCredential').where({ rewardId, status: 'active' })).length, 1);
  assert.equal((await w.red.validate({ actor: asPerson(w.staff), gymId: w.g, body: { token: first.token } })).error, 'code_expired');
  assert.equal((await w.red.validate({ actor: asPerson(w.staff), gymId: w.g, body: { code: first.code } })).error, first.code === second.code ? undefined : 'invalid_code');
  assert.ok((await w.red.validate({ actor: asPerson(w.staff), gymId: w.g, body: { token: second.token } })).validation);
  w.add(6 * MIN);
  assert.equal((await w.red.validate({ actor: asPerson(w.staff), gymId: w.g, body: { token: second.token } })).error, 'code_expired', 'expired after 5 minutes');
  assert.equal((await w.red.createCredential({ actor: asMember(await user('member')), rewardId })).error, 'reward_not_found', 'another member cannot make a code');
});

test('validation: cross-gym codes look like unknown codes and lock after the attempt limit; membership QR refused', async () => {
  const w = await world({ month: 2 });
  const other = await world({ month: 2 });
  const { u, rewardId } = await ready(w, { from: 10 });
  const cred = await codeFor(w, u, rewardId);
  const elsewhere = await w.red.validate({ actor: asPerson(other.staff), gymId: other.g, body: { token: cred.token } });
  assert.equal(elsewhere.error, 'invalid_code', 'never says the code exists at another gym');
  assert.equal((await w.red.validate({ actor: asPerson(other.staff), gymId: other.g, body: { code: cred.code } })).error, 'invalid_code');
  assert.equal((await w.red.validate({ actor: asPerson(w.staff), gymId: other.g, body: { code: cred.code } })).error, 'not_allowed', 'staff of gym A cannot act for gym B');
  for (let i = 0; i < 4; i += 1) await w.red.validate({ actor: asPerson(other.owner.id), gymId: other.g, body: { token: cred.token } });
  assert.equal((await db('LoyaltyRedemptionCredential').where({ id: cred.id }).first()).status, 'locked');
  assert.equal((await w.red.validate({ actor: asPerson(w.staff), gymId: w.g, body: { token: cred.token } })).error, 'code_locked');
  assert.ok((await codeFor(w, u, rewardId)).code, 'the member simply makes a new code');
  const qr = await w.red.validate({ actor: asPerson(w.staff), gymId: w.g, body: { token: `fitflex:member:${u}` } });
  assert.equal(qr.error, 'not_a_reward_code', 'a membership or check-in QR is never a reward code');
  assert.equal((await db('LoyaltyRedemptionAttempt').where({ gymId: other.g, outcome: 'wrong_gym' })).length, 5);
});

test('validation: permissions — owner and loyalty_redeem staff only; loyalty_manage alone refused; HTTP guards', async () => {
  const w = await world({ month: 3 });
  const { u, rewardId } = await ready(w, { from: 10 });
  const cred = await codeFor(w, u, rewardId);
  assert.ok((await w.red.validate({ actor: asPerson(w.owner.id), gymId: w.g, body: { code: cred.code } })).validation);
  assert.ok((await w.red.validate({ actor: asPerson(w.staff), gymId: w.g, body: { code: cred.code } })).validation);
  assert.equal((await w.red.validate({ actor: asPerson(w.manager), gymId: w.g, body: { code: cred.code } })).error, 'not_allowed');
  const claims = (id, acl) => ({ sub: id, userType: 'gym_staff', gymIds: [w.g], aclPermissions: acl });
  const asManager = await hit('post', `/owner/loyalty/gyms/${w.g}/redemptions/validate`, claims(w.manager, ['loyalty_manage']), { code: cred.code });
  assert.equal(asManager.status, 403);
  const asMemberHttp = await hit('post', `/owner/loyalty/gyms/${w.g}/redemptions/validate`, { sub: u, userType: 'member' }, { code: cred.code });
  assert.equal(asMemberHttp.status, 403);
  assert.equal((await db('LoyaltyReward').where({ id: rewardId }).first()).status, 'issued', 'validation consumes nothing');
});

test('validation: invalid-attempt limit blocks the person at that gym; held and expired rewards refused', async () => {
  const w = await world({ month: 4 });
  const a = await ready(w, { from: 10 });
  for (let i = 0; i < 10; i += 1) await w.red.validate({ actor: asPerson(w.staff2), gymId: w.g, body: { code: String(100000 + i) } });
  const cred = await codeFor(w, a.u, a.rewardId);
  assert.equal((await w.red.validate({ actor: asPerson(w.staff2), gymId: w.g, body: { code: cred.code } })).error, 'rate_limited');
  assert.ok((await w.red.validate({ actor: asPerson(w.staff), gymId: w.g, body: { code: cred.code } })).validation, 'others at the gym are not blocked');
  w.add(16 * MIN);
  const cred2 = await codeFor(w, a.u, a.rewardId);
  assert.ok((await w.red.validate({ actor: asPerson(w.staff2), gymId: w.g, body: { code: cred2.code } })).validation, 'the block clears');
  await openItem(db, { kind: 'fraud_investigation', dedupeKey: uid('fi'), campaignId: w.c.id, gymId: w.g, rewardId: a.rewardId, userId: a.u, openedBy: 'spec' }, w.now());
  assert.equal((await w.red.validate({ actor: asPerson(w.staff), gymId: w.g, body: { code: cred2.code } })).error, 'reward_held');
  assert.equal((await w.red.createCredential({ actor: asMember(a.u), rewardId: a.rewardId })).error, 'reward_held');
  const b = await ready(w, { from: 14 });
  w.set(+(await reward(b.rewardId)).expiresAt + MIN);
  assert.equal((await w.red.createCredential({ actor: asMember(b.u), rewardId: b.rewardId })).error, 'reward_expired');
});

test('flags off: member and partner routes answer 404 feature_disabled before sign-in', async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  for (const [m, p] of [['get', '/me/loyalty/rewards'], ['post', '/me/loyalty/rewards/x/code'], ['post', '/owner/loyalty/gyms/g/redemptions/validate'],
    ['post', '/owner/loyalty/gyms/g/redemptions/confirm'], ['get', '/owner/loyalty/gyms/g/redemptions'], ['post', '/admin/loyalty/rewards/issue-run'], ['post', '/admin/loyalty/rewards/expiry-run']]) {
    const r = await hit(m, p, null, m === 'get' ? undefined : {});
    assert.deepEqual([r.status, r.body.error], [404, 'feature_disabled'], `${m} ${p}`);
  }
  process.env.LOYALTY = 'true';
  const r = await hit('post', '/owner/loyalty/gyms/g/redemptions/validate', null, {});
  assert.deepEqual([r.status, r.body.error], [404, 'feature_disabled'], 'LOYALTY_REDEEM is required too');
  process.env.LOYALTY_REDEEM = 'true';
  assert.deepEqual((await hit('post', '/admin/loyalty/rewards/issue-run', C.admin, {})).status, 404, 'issuance run needs LOYALTY_ISSUANCE');
});

// ── Confirmation ─────────────────────────────────────────────────────────────

test('confirmation: one explicit confirm redeems with an FFR reference; shown to member and staff; audit and notice prepared', async () => {
  const w = await world({ month: 5 });
  const { u, rewardId } = await ready(w, { from: 10 });
  const cred = await codeFor(w, u, rewardId);
  const v = await validated(w, w.staff, { code: cred.code });
  assert.equal(v.member.displayName.endsWith(' K.'), true, 'first name + last initial only');
  assert.deepEqual(Object.keys(v.member), ['displayName'], 'no photo, phone or email');
  assert.equal(v.reward.name.en, 'Gym towel');
  await validated(w, w.staff, { code: cred.code });
  assert.equal((await reward(rewardId)).status, 'issued', 'validating twice changes nothing');
  const done = await confirmAs(w, w.staff, v.id);
  assert.match(done.redemption.reference, R.REFERENCE_PATTERN);
  const r = await reward(rewardId);
  assert.equal(r.status, 'redeemed');
  assert.equal(r.redeemedBy, w.staff);
  assert.equal((await db('LoyaltyRedemptionCredential').where({ id: cred.id }).first()).status, 'consumed');
  const mine = await w.red.myReward({ actor: asMember(u), rewardId });
  assert.equal(mine.reward.reference, done.redemption.reference, 'the member sees the same reference');
  const list = await w.red.recent({ actor: asPerson(w.owner.id), gymId: w.g });
  assert.equal(list.redemptions[0].reference, done.redemption.reference);
  assert.ok(list.redemptions[0].member.endsWith('K.'));
  assert.ok(await db('AuditLog').where({ action: 'loyalty.reward_redeemed', target: rewardId }).first());
  assert.ok((await db('LoyaltyEvent').where({ entityId: rewardId, reason: 'notification_prepared' })).some(n => n.data.notification.kind === 'reward_redeemed'));
  assert.equal((await validated(w, w.staff, { code: cred.code }).catch(() => null)), null);
  const again = await w.red.validate({ actor: asPerson(w.staff), gymId: w.g, body: { token: cred.token } });
  assert.deepEqual([again.error, again.reference], ['already_redeemed', done.redemption.reference]);
});

test('confirmation: concurrent confirms fulfil once; retries return the same answer; a lost key still finds the reference', async () => {
  const w = await world({ month: 6 });
  const { u, rewardId } = await ready(w, { from: 10 });
  const cred = await codeFor(w, u, rewardId);
  const v1 = await validated(w, w.staff, { code: cred.code });
  const v2 = await validated(w, w.staff2, { code: cred.code });
  const [a, b] = await Promise.all([confirmAs(w, w.staff, v1.id, 'key-a-12345'), confirmAs(w, w.staff2, v2.id, 'key-b-12345')]);
  const wins = [a, b].filter(x => x.redemption);
  assert.equal(wins.length, 1, JSON.stringify([a, b]));
  assert.equal([a, b].find(x => !x.redemption).error, 'already_redeemed');
  assert.equal((await db('LoyaltyRedemption').where({ rewardId })).length, 1);
  const winnerKey = a.redemption ? 'key-a-12345' : 'key-b-12345';
  const winnerV = a.redemption ? v1 : v2;
  const winnerStaff = a.redemption ? w.staff : w.staff2;
  const retry = await confirmAs(w, winnerStaff, winnerV.id, winnerKey);
  assert.equal(retry.idempotent, true);
  assert.equal(retry.redemption.reference, wins[0].redemption.reference);
  const newKey = await confirmAs(w, winnerStaff, winnerV.id, 'key-c-12345');
  assert.equal(newKey.redemption.reference, wins[0].redemption.reference, 'the same validation answers the same result');
  const loserV = a.redemption ? v2 : v1;
  assert.equal((await confirmAs(w, winnerStaff, loserV.id, winnerKey)).error, 'idempotency_conflict');
  assert.equal(new Set((await db('LoyaltyRedemption').pluck('reference'))).size, (await db('LoyaltyRedemption').count({ n: '*' }).first()).n * 1, 'references are unique');
});

test('confirmation re-checks: credential expired, permission revoked, reward suspended or paused after validation', async () => {
  const w = await world({ month: 7 });
  const a = await ready(w, { from: 10 });
  let cred = await codeFor(w, a.u, a.rewardId);
  let v = await validated(w, w.staff, { code: cred.code });
  w.add(119_000);
  w.add(4 * MIN);
  assert.equal((await confirmAs(w, w.staff, v.id)).error, 'validation_expired');
  cred = await codeFor(w, a.u, a.rewardId);
  w.add(4 * MIN + 30_000);
  v = await validated(w, w.staff, { code: cred.code });
  w.add(60_000);
  assert.equal((await confirmAs(w, w.staff, v.id)).error, 'code_expired', 'confirm after the code expired');
  cred = await codeFor(w, a.u, a.rewardId);
  v = await validated(w, w.staff, { code: cred.code });
  assert.equal((await confirmAs(w, w.staff2, v.id)).error, 'not_allowed', 'only the person who checked it confirms it');
  await db('User').where({ id: w.staff }).update({ aclPermissions: ['checkins'] });
  assert.equal((await confirmAs(w, w.staff, v.id)).error, 'not_allowed', 'permission removed after validation');
  await db('User').where({ id: w.staff }).update({ aclPermissions: ['loyalty_redeem'] });
  v = await validated(w, w.staff, { code: cred.code });
  await db('LoyaltyRedemptionInterruption').insert({ id: uid('lri'), scope: 'campaign', gymId: w.g, campaignId: w.c.id, cause: 'campaign_hold', holdKind: 'admin_suspension', startedAt: w.now(), openedBy: 'spec' });
  assert.equal((await confirmAs(w, w.staff, v.id)).error, 'redemption_paused', 'campaign suspended after validation');
  await db('LoyaltyRedemptionInterruption').where({ campaignId: w.c.id }).whereNull('endedAt').update({ endedAt: w.now(), closedBy: 'spec' });
  v = await validated(w, w.staff, { code: cred.code });
  await db('LoyaltyRewardReview').insert({ id: uid('lrr'), rewardId: a.rewardId, kind: 'admin_opened', openedBy: 'spec', openReason: 'synthetic hold', openedAt: w.now(), deadlineAt: new Date(+w.now() + DAY) });
  assert.equal((await confirmAs(w, w.staff, v.id)).error, 'reward_held', 'reward put under review after validation');
  assert.equal((await reward(a.rewardId)).status, 'issued');
  assert.equal((await db('LoyaltyRedemption').where({ rewardId: a.rewardId })).length, 0);
});

test('HTTP journey: member code → partner validate → confirm → retry → recent → admin evidence (real clock, test secret)', async () => {
  const w = await world({ month: 8 });
  const { u, e, rewardId } = await earn(w, { from: 10 });
  assert.equal((await liveSvc.issueEnrolment(e)).issued, true);
  const m = { sub: u, userType: 'member' };
  const list = await hit('get', '/me/loyalty/rewards', m);
  assert.equal(list.status, 200);
  assert.equal(list.body.rewards.find(r => r.id === rewardId).state, 'issued');
  const made1 = await hit('post', `/me/loyalty/rewards/${rewardId}/code`, m);
  assert.equal(made1.status, 201, JSON.stringify(made1.body));
  const staff = { sub: w.staff, userType: 'gym_staff', gymIds: [w.g], aclPermissions: ['loyalty_redeem'] };
  const v = await hit('post', `/owner/loyalty/gyms/${w.g}/redemptions/validate`, staff, { code: made1.body.credential.code });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  const body = { validationId: v.body.validation.id, idempotencyKey: 'device-key-0001' };
  const c1 = await hit('post', `/owner/loyalty/gyms/${w.g}/redemptions/confirm`, staff, body);
  assert.equal(c1.status, 201, JSON.stringify(c1.body));
  const c2 = await hit('post', `/owner/loyalty/gyms/${w.g}/redemptions/confirm`, staff, body);
  assert.deepEqual([c2.status, c2.body.redemption.reference, c2.body.idempotent], [200, c1.body.redemption.reference, true], 'network retry');
  const recent = await hit('get', `/owner/loyalty/gyms/${w.g}/redemptions`, staff);
  assert.equal(recent.body.redemptions[0].reference, c1.body.redemption.reference);
  const ev = await hit('get', `/admin/loyalty/rewards/${rewardId}/redemption-history`, C.admin);
  assert.equal(ev.status, 200);
  assert.ok(ev.body.credentials.every(cr => !('tokenHash' in cr) && !('codeHash' in cr)), 'no hashes in the evidence view');
  assert.equal(ev.body.redemptions.length, 1);
  const noScope = await hit('get', '/admin/loyalty/redemptions', { sub: C.adminId, userType: 'admin', portalUser: true, aclPermissions: ['gyms'] });
  assert.equal(noScope.status, 403);
});

// ── Expiry, inventory and correction readiness ───────────────────────────────

test('D-R50 expiry: overlapping interruptions count once, 7-day minimum, reruns never extend twice, holds never expire, expired stays expired', async () => {
  const w = await world({ month: 9 });
  const a = await ready(w, { from: 4 });                        // issued day 6 → expires day 36 (+30)
  const r0 = await reward(a.rewardId);
  const issued = +r0.issuedAt;
  // gym restriction day 30–33 and campaign hold day 32–35 overlap: one period 30–35 (5 days)
  await db('LoyaltyRedemptionInterruption').insert({ id: uid('lri'), scope: 'gym', gymId: w.g, cause: 'gym_restriction', startedAt: new Date(issued + 24 * DAY), endedAt: new Date(issued + 27 * DAY), openedBy: 'spec', closedBy: 'spec' });
  await db('LoyaltyRedemptionInterruption').insert({ id: uid('lri'), scope: 'campaign', gymId: w.g, campaignId: w.c.id, cause: 'campaign_hold', holdKind: 'admin_suspension', startedAt: new Date(issued + 26 * DAY), endedAt: new Date(issued + 29 * DAY), openedBy: 'spec', closedBy: 'spec' });
  w.set(issued + 31 * DAY);
  const mine = run => run.expired.filter(x => x.campaignId === w.c.id).map(x => x.rewardId);
  const run1 = await w.red.runExpiry();
  assert.deepEqual(mine(run1), []);
  const r1 = await reward(a.rewardId);
  // remaining at start = 6 days → after the merged period (ends day 29) the member gets max(6, 7) = 7 days
  assert.equal(+r1.expiresAt, issued + 29 * DAY + 7 * DAY);
  assert.equal(+r1.originalExpiresAt, +r0.expiresAt, 'the original expiry is kept as history');
  await w.red.runExpiry();
  assert.equal((await db('LoyaltyRewardExpiryAdjustment').where({ rewardId: a.rewardId })).length, 1, 'a rerun never extends twice');
  // A hold (open review) stops expiry entirely.
  const b = await ready(w, { from: 8 });
  await db('LoyaltyRewardReview').insert({ id: uid('lrr'), rewardId: b.rewardId, kind: 'admin_opened', openedBy: 'spec', openReason: 'synthetic hold', openedAt: w.now(), deadlineAt: new Date(+w.now() + DAY) });
  w.set(+(await reward(b.rewardId)).expiresAt + 90 * DAY);
  const run2 = await w.red.runExpiry();
  assert.ok(!mine(run2).includes(b.rewardId), 'never expires while a hold is unresolved');
  assert.ok(mine(run2).includes(a.rewardId), 'the protected reward expires only after its extended date');
  // An interruption that starts after a reward already expired never brings it back.
  await db('LoyaltyRedemptionInterruption').insert({ id: uid('lri'), scope: 'gym', gymId: w.g, cause: 'gym_restriction', startedAt: w.now(), openedBy: 'spec' });
  await w.red.runExpiry();
  assert.equal((await reward(a.rewardId)).status, 'expired');
  await db('LoyaltyRedemptionInterruption').where({ gymId: w.g }).whereNull('endedAt').update({ endedAt: w.now(), closedBy: 'spec' });
});

test('D-R50: a reward issued during an interruption keeps its full validity after the interruption ends', async () => {
  const w = await world({ month: 10 });
  await db('LoyaltyRedemptionInterruption').insert({ id: uid('lri'), scope: 'gym', gymId: w.g, cause: 'gym_restriction', startedAt: day(w, 5), openedBy: 'spec' });
  const a = await ready(w, { from: 4 });
  const issued = +(await reward(a.rewardId)).issuedAt;
  assert.equal((await w.red.createCredential({ actor: asMember(a.u), rewardId: a.rewardId })).error, 'redemption_paused');
  await db('LoyaltyRedemptionInterruption').where({ gymId: w.g }).whereNull('endedAt').update({ endedAt: day(w, 20), closedBy: 'spec' });
  const p = await w.red.protection(await reward(a.rewardId), day(w, 21));
  assert.equal(+p.expiresAt, +day(w, 20) + 30 * DAY, 'the whole 30 days after the interruption');
  assert.ok(issued > +day(w, 5));
});

test('F-M6-1 inventory: an expired unredeemed reward frees its slot; issued, redeemed and under-review stay committed; an ended campaign never reopens', async () => {
  const w = await world({ month: 11, inventoryTotal: 3 });
  const a = await ready(w, { from: 4 });
  const b = await ready(w, { from: 4 });
  const c3 = await ready(w, { from: 4 });
  assert.equal(await committed(w), 3);
  const cred = await codeFor(w, b.u, b.rewardId);
  await confirmAs(w, w.staff, (await validated(w, w.staff, { code: cred.code })).id);
  await db('LoyaltyReward').where({ id: c3.rewardId }).update({ status: 'under_review', version: (await reward(c3.rewardId)).version + 1 });
  const full = await w.enrol.enrol({ actor: asMember(await member(w)), campaignId: w.c.id, body: { termsId: w.termsId, acceptTerms: true, consentVersion: R.LOYALTY_CONSENT_VERSION, idempotencyKey: uid('join') } });
  assert.ok(full.error, 'campaign full while all three are committed');
  w.set(+(await reward(a.rewardId)).expiresAt + MIN);
  const run = await w.red.runExpiry();
  assert.deepEqual(run.expired.filter(x => x.campaignId === w.c.id).map(x => x.rewardId), [a.rewardId], 'only the issued, unredeemed, unheld reward expires');
  assert.equal(await committed(w), 2, 'its slot is free again');
  assert.equal((await reward(b.rewardId)).status, 'redeemed');
  assert.equal((await reward(c3.rewardId)).status, 'under_review');
  // The campaign has ended by now: the freed slot is not usable — joining is refused because the campaign is over.
  const late = await w.enrol.enrol({ actor: asMember(await member(w)), campaignId: w.c.id, body: { termsId: w.termsId, acceptTerms: true, consentVersion: R.LOYALTY_CONSENT_VERSION, idempotencyKey: uid('join') } });
  assert.ok(late.error, JSON.stringify(late));
  assert.equal((await db('LoyaltyCampaign').where({ id: w.c.id }).first()).status, 'active', 'expiry never changes the campaign');
});

test('F-M6-1: a slot freed while the campaign is still open can be used by a new member', async () => {
  const w = await world({ month: 1, inventoryTotal: 1 });
  await db('LoyaltyCampaignTerms').where({ id: w.termsId }).update({ rewardValidityDays: 1 }).catch(() => null);
  const a = await ready(w, { from: 4 });
  // Fast-forward only past this reward's expiry; the campaign is still open (ends day 27).
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyReward').where({ id: a.rewardId }).update({ expiresAt: day(w, 8), originalExpiresAt: day(w, 8) });
  });
  w.set(day(w, 9, 10));
  assert.equal((await w.red.runExpiry()).expired.filter(x => x.campaignId === w.c.id).length, 1);
  assert.equal(await committed(w), 0);
  const u = await member(w);
  const e = await join(w, u, day(w, 10, 8));
  assert.ok(e, 'the released slot is reused while the campaign is open');
  assert.equal(await committed(w), 1);
});

test('D-R47: issued → redeemed → correction requested → approved → restored → redeemed again; one effective redemption, one inventory slot', async () => {
  const w = await world({ month: 2 });
  const { u, rewardId } = await ready(w, { from: 10 });
  const slots = await committed(w);
  const first = await confirmAs(w, w.staff, (await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code })).id);
  const d1 = await db('LoyaltyRedemption').where({ reference: first.redemption.reference }).first();
  // The database refuses a restore without an approved correction.
  await assert.rejects(db('LoyaltyReward').where({ id: rewardId }).update({ status: 'issued', redeemedAt: null, redeemedBy: null }), /approved correction/);
  const k = uid('lrk');
  await db('LoyaltyRedemptionCorrection').insert({ id: k, redemptionId: d1.id, rewardId, kind: 'partner_request', reason: 'wrong member given the towel', requestedBy: w.staff,
    requestedRole: 'staff', requestedAt: w.now(), withinExpeditedWindow: true });
  await assert.rejects(db('LoyaltyRedemptionCorrection').where({ id: k }).update({ status: 'approved', decidedBy: w.staff, decidedAt: w.now(), decisionReason: 'self approval' }), /separation/);
  const admin2 = await user('admin', { portalUser: true, aclPermissions: ['loyalty', 'loyalty_redemption_admin'] });
  await db('LoyaltyRedemptionCorrection').where({ id: k }).update({ status: 'approved', decidedBy: admin2, decidedAt: w.now(), decisionReason: 'checked with the gym' });
  assert.equal((await w.red.applyApprovedCorrection({ actor: { id: C.adminId, acl: ['loyalty'] }, correctionId: k })).error, 'acl_forbidden', 'the general loyalty permission is not enough');
  assert.equal((await w.red.applyApprovedCorrection({ actor: { id: w.staff, acl: ['loyalty_redemption_admin'] }, correctionId: k })).error, 'separation_of_duties');
  assert.equal((await w.red.applyApprovedCorrection({ actor: { id: admin2, acl: ['loyalty_redemption_admin'], gymIds: [w.g] }, correctionId: k })).error, 'separation_of_duties', 'an admin linked to the issuing gym cannot decide');
  w.add(10 * MIN);
  const applied = await w.red.applyApprovedCorrection({ actor: { id: admin2, acl: ['loyalty_redemption_admin'] }, correctionId: k });
  assert.equal(applied.reward.status, 'issued', JSON.stringify(applied));
  assert.equal(await committed(w), slots, 'the same slot; no second inventory unit');
  assert.equal((await db('LoyaltyRedemption').where({ id: d1.id }).first()).status, 'corrected', 'the original evidence is kept');
  w.add(MIN);
  const second = await confirmAs(w, w.staff, (await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code })).id);
  assert.match(second.redemption.reference, R.REFERENCE_PATTERN);
  assert.notEqual(second.redemption.reference, first.redemption.reference);
  const rows = await db('LoyaltyRedemption').where({ rewardId }).orderBy('confirmedAt');
  assert.deepEqual(rows.map(r => r.status), ['corrected', 'effective']);
  await assert.rejects(db('LoyaltyRedemption').where({ id: d1.id }).update({ status: 'effective', correctedAt: null, correctionId: null }), /history|effective/);
  await assert.rejects(db('LoyaltyRedemption').where({ id: rows[1].id }).update({ gymId: 'gym_other' }), /evidence never changes/);
  await assert.rejects(db('LoyaltyRedemption').where({ id: rows[1].id }).del(), /never deleted/);
  assert.equal(await committed(w), slots);
});

// ── Financial isolation and migration ────────────────────────────────────────

async function money() {
  const { rows } = await db.raw(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
    AND table_name ~* '(subscription|payment|payout|settlement|invoice|benefitconsumption|passpurchase|wallet|clawback|statement|checkin)' ORDER BY 1`);
  const out = {};
  for (const { table_name: t } of rows) out[t] = (await db.raw(`SELECT count(*)::int AS n, coalesce(md5(string_agg(t::text, '' ORDER BY t::text)), '') AS h FROM "${t}" t`)).rows[0];
  return out;
}

test('financial isolation: issuance, codes, validation, confirmation, expiry and correction change no money, membership, access, check-in or settlement row', async () => {
  const w = await world({ month: 3 });
  const a = await earn(w, { from: 10 });
  const b = await earn(w, { from: 14 });
  const before1 = await money();
  await w.red.issuePending();
  const cred = await codeFor(w, a.u, a.rewardId);
  const v = await validated(w, w.staff, { code: cred.code });
  await confirmAs(w, w.staff, v.id);
  w.set(+(await reward(b.rewardId)).expiresAt + MIN);
  await w.red.runExpiry();
  assert.equal((await reward(b.rewardId)).status, 'expired');
  assert.deepEqual(await money(), before1);
});

// ── A1: batches never starve; A2: interruptions between runs; A3/A4: corrections and history while redemption is off ──

/** n synthetic completed cards in w's campaign, completed one second apart from `from`. Bulk inserts (synthetic only). */
async function bulkCards(w, n, from) {
  const users = Array.from({ length: n }, (_, i) => ({ id: uid('usr_blk'), userType: 'member', displayName: `Bulk Spec${i} Kweka`, accountStatus: 'active', updatedAt: new Date() }));
  await db.batchInsert('User', users, 250);
  made.users.push(...users.map(x => x.id));
  const rows = users.map((x, i) => ({ u: x.id, e: uid('len_blk'), r: uid('lrw_blk'), at: new Date(+new Date(from) + i * 1000) }));
  await db.batchInsert('LoyaltyEnrolment', rows.map(x => ({ id: x.e, campaignId: w.c.id, userId: x.u, termsId: w.termsId, status: 'active', joinedAt: x.at,
    consentVersion: R.LOYALTY_CONSENT_VERSION, periodNo: 1 })), 250);
  await db.batchInsert('LoyaltyReward', rows.map(x => ({ id: x.r, campaignId: w.c.id, enrolmentId: x.e, userId: x.u, gymId: w.g, status: 'reserved' })), 250);
  await db.batchInsert('LoyaltyCompletion', rows.map(x => ({ enrolmentId: x.e, campaignId: w.c.id, rewardId: x.r, userId: x.u, gymId: w.g, termsId: w.termsId,
    stampsRequired: 3, stampsAtCompletion: 3, status: 'pending_issuance', completedAt: x.at, qualifyingVisitAt: x.at })), 250);
  return rows;
}
/** Open an administrative review on each reward (holds issuance and expiry). */
async function holdAll(rows, at) {
  await db.batchInsert('LoyaltyRewardReview', rows.map(x => ({ id: uid('lrr_blk'), rewardId: x.r, kind: 'admin_opened', status: 'open', openedBy: 'spec_admin',
    openReason: 'spec hold (synthetic)', openedAt: at, deadlineAt: new Date(+at + 365 * DAY) })), 250);
}
const ours = (list, rows, field = 'rewardId') => { const set = new Set(rows.map(x => x.r)); return list.filter(x => set.has(typeof x === 'string' ? x : x[field])); };
const transitions = async (id, from, to) => Number((await db('LoyaltyEvent').where({ entityType: 'reward', entityId: id, fromState: from, toState: to }).count({ n: '*' }))[0].n);

test('A1 issuance: >500 waiting with the oldest 500 held — later cards are still issued; resumes after an interrupted run; repeated and concurrent runs issue once; failures are isolated', async () => {
  const w = await world({ month: 2, inventoryTotal: 700 });
  await db('LoyaltyProcessorCursor').where({ processor: 'issuance' }).del();
  const old = await bulkCards(w, 500, '2019-01-01T00:00:00Z');
  await holdAll(old, new Date('2019-01-01T00:00:00Z'));
  const later = await bulkCards(w, 20, '2019-06-01T00:00:00Z');
  w.set(day(w, 20));
  // What the single 500-row batch did: every row examined is held. The cursor now remembers where the run stopped.
  const first = await w.red.issuePending({ limit: 500, maxRecords: 500 });
  assert.equal(ours(first.issued, later).length, 0);
  assert.equal(ours(first.held, old).length, 500, 'the 500 oldest stay held');
  assert.equal(first.complete, false);
  assert.ok((await db('LoyaltyProcessorCursor').where({ processor: 'issuance' }).first()).position, 'position saved durably');
  // The next run (e.g. after a crash or deploy) continues from there: the later cards are issued while the old ones stay held.
  const second = await w.red.issuePending({ limit: 500, maxRecords: 100 });
  assert.equal(ours(second.issued, later).length, 20, JSON.stringify(second.counts));
  assert.ok(second.counts.examined <= 100, 'the budget is respected; the pass then wraps round to the front');
  // A full default run: everything examined, nothing issued twice, the held ones counted as held.
  const third = await w.red.issuePending();
  assert.equal(ours(third.issued, later).length, 0, 'repeated run issues nothing twice');
  assert.equal(ours(third.held, old).length, 500);
  assert.equal(third.complete, true);
  assert.ok(third.counts.examined >= 500 && third.counts.held >= 500 && third.counts.failed === 0, JSON.stringify(third.counts));
  for (const k of ['examined', 'issued', 'held', 'skipped', 'failed']) assert.equal(typeof third.counts[k], 'number', k);
  // Concurrent runs over 40 new cards: each issued exactly once.
  const more = await bulkCards(w, 40, '2019-09-01T00:00:00Z');
  const [a, b] = await Promise.all([w.red.issuePending({ limit: 7 }), w.red.issuePending({ limit: 11 })]);
  assert.equal(ours(a.issued, more).length + ours(b.issued, more).length, 40, 'concurrent runs share the work');
  for (const x of more) {
    assert.equal((await reward(x.r)).status, 'issued');
    assert.equal(await transitions(x.r, 'reserved', 'issued'), 1, 'one issue transition per reward');
  }
  // A failure on one card is counted and the run carries on; the next run issues it.
  const flaky = await bulkCards(w, 3, '2019-10-01T00:00:00Z');
  const red = createLoyaltyRedemptionService({ db, flags: loyaltyFlags, now: w.clock, log: silent, hooks: { beforeIssue: id => { if (id === flaky[1].e) throw new Error('boom'); } } });
  const f = await red.issuePending();
  assert.deepEqual(f.failed.filter(x => flaky.some(y => y.e === x.enrolmentId)).map(x => x.enrolmentId), [flaky[1].e]);
  assert.equal(ours(f.issued, flaky).length, 2);
  assert.equal((await w.red.issuePending()).issued.filter(id => id === flaky[1].r).length, 1);
  assert.equal(await committed(w), 563, 'inventory: one committed slot per card, never two');
});

test('A1 expiry: >500 due with the oldest 500 protected — later rewards still expire; resumes after an interrupted run; repeated and concurrent runs expire once', async () => {
  const w = await world({ month: 3, inventoryTotal: 700 });
  await db('LoyaltyProcessorCursor').where({ processor: 'expiry' }).del();
  const issue = async (rows) => {
    for (const x of rows) {
      await db('LoyaltyReward').where({ id: x.r }).update({ status: 'issued', issuedAt: new Date(+x.at - 30 * DAY), expiresAt: x.at, originalExpiresAt: x.at });
      await db('LoyaltyCompletion').where({ enrolmentId: x.e }).update({ status: 'issued', issuedAt: new Date(+x.at - 30 * DAY) });
    }
  };
  const old = await bulkCards(w, 500, '2018-01-01T00:00:00Z');
  await issue(old);
  await holdAll(old, new Date('2017-12-15T00:00:00Z'));
  const later = await bulkCards(w, 20, '2018-06-01T00:00:00Z');
  await issue(later);
  w.set(day(w, 20));
  const first = await w.red.runExpiry({ limit: 500, maxRecords: 500 });
  assert.equal(ours(first.expired, later).length, 0);
  assert.equal(ours(first.protected, old).length, 500, 'older held rewards stay protected');
  assert.equal(first.complete, false);
  const second = await w.red.runExpiry({ limit: 500, maxRecords: 100 });
  assert.equal(ours(second.expired, later).length, 20, JSON.stringify(second.counts));
  const third = await w.red.runExpiry();
  assert.equal(ours(third.expired, [...old, ...later]).length, 0, 'repeated run expires nothing twice; protected ones stay');
  assert.ok(third.complete && third.counts.held >= 500 && third.counts.failed === 0, JSON.stringify(third.counts));
  for (const k of ['examined', 'expired', 'extended', 'protected', 'held', 'paused', 'skipped', 'failed']) assert.equal(typeof third.counts[k], 'number', k);
  for (const x of old.slice(0, 3)) assert.equal((await reward(x.r)).status, 'issued');
  const more = await bulkCards(w, 30, '2018-09-01T00:00:00Z');
  await issue(more);
  const before = await committed(w);
  const [a, b] = await Promise.all([w.red.runExpiry({ limit: 4 }), w.red.runExpiry({ limit: 9 })]);
  assert.equal(ours(a.expired, more).length + ours(b.expired, more).length, 30);
  assert.equal(await committed(w), before - 30, 'each expired reward frees exactly one slot');
  for (const x of more) assert.equal(await transitions(x.r, 'issued', 'expired'), 1);
  // A failure on one reward is counted and the run carries on.
  const flaky = await bulkCards(w, 3, '2018-10-01T00:00:00Z');
  await issue(flaky);
  const red = createLoyaltyRedemptionService({ db, flags: loyaltyFlags, now: w.clock, log: silent, hooks: { beforeExpire: id => { if (id === flaky[0].r) throw new Error('boom'); } } });
  const f = await red.runExpiry();
  assert.deepEqual(f.failed.filter(x => flaky.some(y => y.r === x.rewardId)).map(x => x.rewardId), [flaky[0].r]);
  assert.equal(ours(f.expired, flaky).length, 2);
  assert.equal(ours((await w.red.runExpiry()).expired, flaky).length, 1, 'retried by the next run');
});

test('A2: a redemption outage entirely between runs is recorded when the server starts and protects the reward (≥ 7 days after it returns)', async () => {
  const w = await world({ month: 4 });
  const { rewardId } = await ready(w);
  const r0 = await reward(rewardId);
  const monday = new Date(+new Date(r0.expiresAt) - 2 * DAY);
  const thursday = new Date(+new Date(r0.expiresAt) + 1 * DAY);
  // Monday: LOYALTY_REDEEM is switched off; the server restarts with the new environment. No job runs.
  w.set(monday); off('LOYALTY_REDEEM');
  await w.red.recordSwitchAtStart();
  // Thursday: switched back on; the server restarts. The reward would have expired on Wednesday.
  w.set(thursday); process.env.LOYALTY_REDEEM = 'true';
  await w.red.recordSwitchAtStart();
  const gap = await db('LoyaltyRedemptionInterruption').where({ scope: 'global', cause: 'redeem_switch_off' }).where('startedAt', monday).first();
  assert.ok(gap && +new Date(gap.endedAt) === +thursday, 'the outage is a closed period from Monday to Thursday');
  const sw = await db('LoyaltyEvent').where({ entityType: 'redeem_switch' }).where('at', '>=', monday).orderBy('at').pluck('toState');
  assert.deepEqual(sw.slice(-2), ['off', 'on'], 'each flip recorded with its source');
  const run = await w.red.runExpiry();
  assert.equal(run.expired.filter(x => x.rewardId === rewardId).length, 0, 'not expired on Thursday');
  const r1 = await reward(rewardId);
  assert.equal(r1.status, 'issued');
  assert.equal(+new Date(r1.expiresAt), +thursday + 7 * DAY, 'two days were left on Monday → the 7-day minimum after Thursday');
  await w.red.runExpiry();
  assert.equal(Number((await db('LoyaltyRewardExpiryAdjustment').where({ rewardId }).count({ n: '*' }))[0].n), 1, 'idempotent adjustment');
  // Recording at start never throws, even when the database is unavailable.
  const broken = createLoyaltyRedemptionService({ db: { transaction: async () => { throw new Error('db down'); } }, flags: loyaltyFlags, now: w.clock, log: silent });
  assert.equal(await broken.recordSwitchAtStart(), null);
});

test('A2: a server whose clock is slightly behind closes the outage at its start instead of failing issuance (clock skew)', async () => {
  const w = await world({ month: 9 });
  const { e } = await earn(w, { from: 10 });
  const opened = day(w, 20);
  w.set(opened); off('LOYALTY_REDEEM');
  await w.red.recordSwitchAtStart();
  // Another server, one minute behind, issues with LOYALTY_REDEEM back on: the close happens inside the issuance transaction.
  w.set(+opened - MIN); process.env.LOYALTY_REDEEM = 'true';
  const out = await w.red.issueEnrolment(e);
  assert.equal(out.issued, true, JSON.stringify(out));
  const gap = await db('LoyaltyRedemptionInterruption').where({ scope: 'global', cause: 'redeem_switch_off' }).where('startedAt', opened).first();
  assert.equal(+new Date(gap.endedAt), +opened, 'ends where it began, never before');
  // The lifecycle run closes the same period the same way when it is the one that sees the switch back on.
  const reopened = day(w, 22);
  w.set(reopened); off('LOYALTY_REDEEM'); process.env.LOYALTY_LIFECYCLE = 'true';
  await w.red.recordSwitchAtStart();
  await w.life.run(); // the lifecycle sees the switch off
  w.set(+reopened - MIN); process.env.LOYALTY_REDEEM = 'true';
  const life = await w.life.run(); // …and back on, on a server one minute behind
  off('LOYALTY_LIFECYCLE');
  assert.ok(!life.error, JSON.stringify(life));
  const gap2 = await db('LoyaltyRedemptionInterruption').where({ scope: 'global', cause: 'redeem_switch_off' }).where('startedAt', reopened).first();
  assert.equal(+new Date(gap2.endedAt), +reopened);
});

test('A2: FitFlex records a past interruption directly — backdated and overlapping records protect once; an already-expired reward stays expired; HTTP route', async () => {
  const w = await world({ month: 5 });
  const b = await ready(w);            // issued first: already expired before anyone records the outage
  const a = await ready(w, { from: 8 }); // issued four days later: still issued when the record is made
  const aExp = new Date((await reward(a.rewardId)).expiresAt);
  const start = new Date(+aExp - 3 * DAY);
  const end = new Date(+aExp + 2 * DAY);
  assert.ok(+new Date((await reward(b.rewardId)).expiresAt) < +start);
  w.set(+start + DAY / 2);
  await w.red.runExpiry();
  assert.equal((await reward(b.rewardId)).status, 'expired');
  w.set(+end + DAY);
  const adminActor = { id: C.adminId, role: 'admin' };
  const bad = await w.red.recordInterruption({ actor: adminActor, body: { scope: 'campaign', campaignId: w.c.id, startedAt: end, endedAt: start, reason: 'x' } });
  assert.equal(bad.status, 422);
  const rec = await w.red.recordInterruption({ actor: adminActor, body: { scope: 'campaign', campaignId: w.c.id, startedAt: start, endedAt: end, reason: 'Redemption switched off for maintenance (spec)' } });
  assert.ok(rec.interruption?.endedAt, JSON.stringify(rec));
  const overlap = await w.red.recordInterruption({ actor: adminActor, body: { scope: 'gym', gymId: w.g, startedAt: +start + DAY, endedAt: +end - DAY, reason: 'Gym outage inside the same period (spec)' } });
  assert.ok(overlap.interruption);
  await w.red.runExpiry();
  const r1 = await reward(a.rewardId);
  assert.equal(r1.status, 'issued');
  assert.equal(+new Date(r1.expiresAt), +end + 7 * DAY, '3 days left when it started → 7-day minimum after it ended; the overlap counts once');
  assert.equal((await reward(b.rewardId)).status, 'expired', 'expired before the record: not brought back');
  await w.red.runExpiry();
  assert.equal(Number((await db('LoyaltyRewardExpiryAdjustment').where({ rewardId: a.rewardId }).count({ n: '*' }))[0].n), 1);
  assert.ok(await db('AuditLog').where({ action: 'loyalty.redemption_interruption_recorded', target: rec.interruption.id }).first());
  // HTTP: admin with `loyalty`, available while LOYALTY_REDEEM is off; an open record can be closed once.
  off('LOYALTY_REDEEM');
  const open = await hit('post', '/admin/loyalty/redemption-interruptions', C.admin, { scope: 'gym', gymId: w.g, startedAt: new Date(Date.now() - DAY).toISOString(), reason: 'Open outage (spec)' });
  assert.equal(open.status, 201, JSON.stringify(open.body));
  assert.equal((await hit('post', '/admin/loyalty/redemption-interruptions', C.admin, { scope: 'gym', gymId: w.g, startedAt: new Date(Date.now() - DAY).toISOString(), reason: 'Again (spec)' })).status, 409);
  const closed = await hit('post', `/admin/loyalty/redemption-interruptions/${open.body.interruption.id}/close`, C.admin, { reason: 'Back (spec)' });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal((await hit('post', `/admin/loyalty/redemption-interruptions/${open.body.interruption.id}/close`, C.admin, { reason: 'Back (spec)' })).status, 409);
  assert.equal((await hit('get', '/admin/loyalty/redemption-interruptions?gymId=' + w.g, C.admin)).body.interruptions.length >= 2, true);
  assert.equal((await hit('post', '/admin/loyalty/redemption-interruptions', { sub: a.u, userType: 'member' }, {})).status, 403);
});

test('A3/A4: during a redemption interruption members still read their rewards; codes, validation and confirmation stay refused', async () => {
  const w = await world({ month: 6 });
  const { u, rewardId } = await ready(w);
  const done = await ready(w, { from: 8 });
  const cred = await codeFor(w, done.u, done.rewardId);
  const v = await validated(w, w.staff, { code: cred.code });
  assert.ok((await confirmAs(w, w.staff, v.id)).redemption);
  off('LOYALTY_REDEEM');
  const tok = { sub: u, userType: 'member' };
  const list = await hit('get', '/me/loyalty/rewards', tok);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.ok(list.body.rewards.some(x => x.id === rewardId), 'listed over HTTP while redemption is off');
  const mine = (await w.red.myRewards({ actor: asMember(u) })).rewards.find(x => x.id === rewardId);
  assert.equal(mine.state, 'paused');
  assert.deepEqual(mine.redemption, { available: false, unavailableReason: 'redemption_temporarily_unavailable' });
  const one = await hit('get', `/me/loyalty/rewards/${done.rewardId}`, { sub: done.u, userType: 'member' });
  assert.equal(one.status, 200);
  assert.equal(one.body.reward.status, 'redeemed');
  assert.match(one.body.reward.reference, /^FFR-/, 'redeemed history and reference stay visible');
  assert.equal((await hit('post', `/me/loyalty/rewards/${rewardId}/code`, tok, {})).status, 404);
  assert.equal((await hit('post', `/owner/loyalty/gyms/${w.g}/redemptions/validate`, { sub: w.staff, userType: 'gym_staff', gymIds: [w.g], aclPermissions: ['loyalty_redeem'] }, { code: '123456' })).status, 404);
  assert.equal((await hit('post', `/owner/loyalty/gyms/${w.g}/redemptions/confirm`, { sub: w.staff, userType: 'gym_staff', gymIds: [w.g], aclPermissions: ['loyalty_redeem'] }, {})).status, 404);
  process.env.LOYALTY_REDEEM = 'true';
  const back = (await w.red.myReward({ actor: asMember(u), rewardId })).reward;
  assert.deepEqual([back.state, back.redemption.available], ['issued', true]);
  delete process.env.LOYALTY;
  assert.equal((await hit('get', '/me/loyalty/rewards', tok)).status, 404, 'still needs LOYALTY');
});

test('migration: down fails closed while M6a data exists; on empty tables it rolls back and re-applies (rolled back)', async () => {
  const ROLLBACK = new Error('rollback');
  const inRollback = async fn => { try { await db.transaction(async (trx) => { await fn(trx); throw ROLLBACK; }); } catch (e) { if (e !== ROLLBACK) throw e; } };
  await inRollback(async (trx) => { await assert.rejects(m6a.down(trx), /fails closed/); });
  await inRollback(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    for (const t of ['LoyaltyRedemptionCaseAction', 'LoyaltyRedemptionCaseNote', 'LoyaltyRedemptionCaseSubmission']) await trx(t).del();
    await trx('LoyaltyRedemptionCorrection').update({ caseId: null });
    await trx('LoyaltyRedemptionCase').where({ kind: 'appeal' }).del();
    await trx('LoyaltyRedemptionCase').del();
    await trx('LoyaltyEvent').where({ entityType: 'case' }).del();
    await trx('LoyaltyFulfilmentException').del();
    for (const t of ['LoyaltyRedemptionCorrection', 'LoyaltyRedemption', 'LoyaltyRedemptionValidation', 'LoyaltyRedemptionCredential']) await trx(t).del();
    await trx('LoyaltyRedemptionAttempt').whereNotIn('outcome', ['redeemed', 'wrong_gym', 'expired_code', 'expired_reward', 'already_redeemed', 'under_review', 'not_issued', 'not_found', 'rate_limited', 'disabled']).del();
    await trx('LoyaltyEvent').whereIn('entityType', ['redemption', 'credential', 'correction', 'redeem_switch']).del();
    await trx('LoyaltyReward').where({ status: 'redeemed' }).update({ status: 'issued', redeemedAt: null, redeemedBy: null });
    await trx.raw('SET LOCAL session_replication_role = origin');
    await m6d.down(trx);
    await m6b.down(trx);
    await m6a.down(trx);
    assert.equal(await trx.schema.hasTable('LoyaltyRedemption'), false);
    await m6a.up(trx);
    assert.equal(await trx.schema.hasTable('LoyaltyRedemptionCorrection'), true);
    await m6b.up(trx);
    await m6d.up(trx);
  });
});
