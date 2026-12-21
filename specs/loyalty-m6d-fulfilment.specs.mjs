// FitFlex Rewards · M6d backend support: physical fulfilment at the counter (D-R62), the partner history paging and
// read-only availability (M6D.6, M6D.10), and the validation view (M6D.3). Synthetic data, isolated CI database only.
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
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty M6d specs run only with FITFLEX_USE_CI_DB=1');
assert.match((await db.raw('select current_database() as n')).rows[0].n, /ci/, 'refusing to run outside an isolated CI database');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const m6a = createRequire(import.meta.url)('../db/migrations/20270404090000-loyalty-redemption.cjs');
// M6b builds on these tables: its migration is rolled back first and re-applied after (inside the same rolled-back transaction).
const m6b = createRequire(import.meta.url)('../db/migrations/20270411090000-loyalty-redemption-cases.cjs');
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
  const id = uid('gym_ly6d');
  await db('Gym').insert({ id, name: `Loyalty M6d Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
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
  c = (await svc.approve({ actor: { id: C.adminId, role: 'admin' }, campaignId: c.id, body: { version: c.version } })).campaign;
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
    await trx('LoyaltyFulfilmentException').whereIn('rewardId', rw).del();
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

const m6d = createRequire(import.meta.url)('../db/migrations/20270418090000-loyalty-fulfilment-exceptions.cjs');
const P = gymId => `/owner/loyalty/gyms/${gymId}/redemptions`;
const staffClaims = (id, g, acl = ['loyalty_redeem']) => ({ sub: id, userType: 'gym_staff', gymIds: [g], aclPermissions: acl });

test('rules: reasons in code and in the schema agree', () => {
  assert.deepEqual([...R.FULFILMENT_REASONS], m6d.REASONS);
});

test('D-R62 cancel: nothing consumed, the code still works, the validation can no longer be confirmed; retry is stable', async () => {
  const w = await world({ month: 2 });
  const { u, rewardId } = await ready(w);
  const cred = await codeFor(w, u, rewardId);
  const v = await validated(w, w.staff, { code: cred.code });
  const c1 = await w.red.cancelValidation({ actor: asPerson(w.staff), gymId: w.g, validationId: v.id });
  assert.equal(c1.validation.endReason, 'cancelled');
  const c2 = await w.red.cancelValidation({ actor: asPerson(w.staff), gymId: w.g, validationId: v.id });
  assert.equal(c2.idempotent, true);
  assert.equal((await confirmAs(w, w.staff, v.id)).error, 'validation_ended');
  assert.equal((await reward(rewardId)).status, 'issued');
  assert.equal((await db('LoyaltyRedemptionCredential').where({ id: cred.id }).first()).status, 'active');
  // The same code can be validated again and given.
  const v2 = await validated(w, w.staff, { code: cred.code });
  assert.ok((await confirmAs(w, w.staff, v2.id)).redemption);
  assert.deepEqual((await db('LoyaltyRedemptionAttempt').where({ rewardId }).pluck('outcome')).filter(o => o === 'cancelled'), ['cancelled']);
});

test('D-R62 unavailable: reward, code and inventory untouched; one incident per validation and per reward window; member notice', async () => {
  const w = await world({ month: 3 });
  const { u, rewardId } = await ready(w);
  const before = await committed(w);
  const cred = await codeFor(w, u, rewardId);
  const v = await validated(w, w.staff, { code: cred.code });
  assert.equal((await w.red.reportUnavailable({ actor: asPerson(w.staff), gymId: w.g, validationId: v.id, body: { reason: 'nope' } })).error, 'validation_failed');
  assert.equal((await w.red.reportUnavailable({ actor: asPerson(w.staff), gymId: w.g, validationId: v.id, body: { reason: 'other', note: 'x' } })).error, 'validation_failed');
  const r1 = await w.red.reportUnavailable({ actor: asPerson(w.staff), gymId: w.g, validationId: v.id, body: { reason: 'out_of_stock', note: 'Blender broken (synthetic)' } });
  assert.equal(r1.exception.reason, 'out_of_stock');
  assert.equal(r1.validation.endReason, 'reward_unavailable');
  const r2 = await w.red.reportUnavailable({ actor: asPerson(w.staff), gymId: w.g, validationId: v.id, body: { reason: 'out_of_stock' } });
  assert.equal(r2.idempotent, true);
  assert.equal(r2.exception.id, r1.exception.id);
  assert.equal((await confirmAs(w, w.staff, v.id)).error, 'validation_ended');
  const rw = await reward(rewardId);
  assert.equal(rw.status, 'issued');
  assert.equal(rw.redeemedAt, null);
  assert.equal(await committed(w), before, 'no extra inventory');
  assert.equal((await db('LoyaltyRedemptionCredential').where({ id: cred.id }).first()).status, 'active');
  assert.equal(Number((await db('LoyaltyRedemption').where({ rewardId }).count({ n: '*' }))[0].n), 0);
  // A second validation of the same reward reported again within the window: no second incident.
  const v2 = await validated(w, w.staff2, { code: cred.code });
  const r3 = await w.red.reportUnavailable({ actor: asPerson(w.staff2), gymId: w.g, validationId: v2.id, body: { reason: 'item_damaged' } });
  assert.equal(r3.alreadyReported, true);
  assert.equal(Number((await db('LoyaltyFulfilmentException').where({ rewardId }).count({ n: '*' }))[0].n), 1);
  const x = await db('LoyaltyFulfilmentException').where({ rewardId }).first();
  assert.equal(x.reportedBy, w.staff);
  assert.equal(x.reportedRole, 'staff');
  // Member sees a safe notice; the reward stays redeemable.
  const mine = (await w.red.myReward({ actor: asMember(u), rewardId })).reward;
  assert.equal(mine.fulfilmentIssue.reason, 'out_of_stock');
  assert.equal(mine.redemption.available, true);
  assert.equal(JSON.stringify(mine).includes('Blender'), false, 'the internal note is never shown to the member');
  // After the window the notice is gone.
  w.add(25 * 3_600_000);
  assert.equal((await w.red.myReward({ actor: asMember(u), rewardId })).reward.fulfilmentIssue, null);
  // The exception row is append-only.
  await assert.rejects(db('LoyaltyFulfilmentException').where({ rewardId }).update({ reason: 'other' }));
  // A consumed validation cannot be reported unavailable.
  const v3 = await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code });
  await confirmAs(w, w.staff, v3.id);
  assert.equal((await w.red.reportUnavailable({ actor: asPerson(w.staff), gymId: w.g, validationId: v3.id, body: { reason: 'out_of_stock' } })).error, 'already_redeemed');
  assert.equal((await w.red.cancelValidation({ actor: asPerson(w.staff), gymId: w.g, validationId: v3.id })).error, 'already_redeemed');
});

test('D-R62 permissions: other gym, loyalty_manage only and revoked staff are refused; owner allowed', async () => {
  const w = await world({ month: 4 });
  const other = await world({ month: 4 });
  const { u, rewardId } = await ready(w);
  const v = await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code });
  assert.equal((await w.red.cancelValidation({ actor: asPerson(other.staff), gymId: w.g, validationId: v.id })).error, 'not_allowed');
  assert.equal((await w.red.cancelValidation({ actor: asPerson(other.staff), gymId: other.g, validationId: v.id })).error, 'validation_not_found');
  assert.equal((await w.red.cancelValidation({ actor: asPerson(w.manager), gymId: w.g, validationId: v.id })).error, 'not_allowed');
  await db('User').where({ id: w.staff2 }).update({ aclPermissions: ['checkins'] });
  assert.equal((await w.red.reportUnavailable({ actor: asPerson(w.staff2), gymId: w.g, validationId: v.id, body: { reason: 'out_of_stock' } })).error, 'not_allowed');
  assert.equal((await w.red.cancelValidation({ actor: asPerson(w.owner.id), gymId: w.g, validationId: v.id })).validation.endReason, 'cancelled');
});

test('M6D.3 validation view: conditions and issuing gym id; no contact, price or attendance data', async () => {
  const w = await world({ month: 5 });
  const { u, rewardId } = await ready(w);
  const v = await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code });
  assert.equal(v.reward.issuingGymId, w.g);
  assert.equal(v.ttlSeconds, redemptionSettings(process.env).validationTtlSeconds, 'countdown length from the server, not the device clock');
  assert.deepEqual(v.reward.conditions, bi('One reward per member.'));
  assert.match(v.member.displayName, /^Amina [A-Z]\.$/);
  const json = JSON.stringify(v);
  for (const k of ['phone', 'email', 'price', 'checkin', 'subscription', 'dateOfBirth']) assert.equal(json.toLowerCase().includes(k.toLowerCase()), false, k);
});

test('M6D.5 recovery: a confirm whose answer was lost is replayed with the same key, one redemption, same reference', async () => {
  const w = await world({ month: 6 });
  const { u, rewardId } = await ready(w);
  const v = await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code });
  const key = uid('idem');
  const first = await confirmAs(w, w.staff, v.id, key);
  w.add(10 * MIN); // the validation has expired by now
  const again = await confirmAs(w, w.staff, v.id, key);
  assert.equal(again.idempotent, true);
  assert.equal(again.redemption.reference, first.redemption.reference);
  assert.ok(Date.parse(first.redemption.correctionWindowEndsAt) > Date.parse(first.redemption.confirmedAt), 'the partner app needs the correction window');
  assert.equal(again.redemption.correctionWindowEndsAt, first.redemption.correctionWindowEndsAt);
  assert.equal((await w.red.myReward({ actor: asMember(u), rewardId })).reward.reference, first.redemption.reference);
  assert.equal(Number((await db('LoyaltyRedemption').where({ rewardId }).count({ n: '*' }))[0].n), 1);
});

test('HTTP: routes, history paging and filter, history readable while LOYALTY_REDEEM is off; membership QR refused', async () => {
  const w = await world({ month: 7 });
  const st = staffClaims(w.staff, w.g);
  const refs = [];
  for (let i = 0; i < 3; i += 1) {
    const { u, rewardId } = await ready(w, { from: 4 + i * 4 });
    // Set up on the spec's clock; the routes under test below run on the real clock.
    const v = await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code });
    w.add(1000);
    refs.push((await confirmAs(w, w.staff, v.id)).redemption.reference);
  }
  // A membership (check-in) QR is not a reward code.
  const m = await hit('POST', `${P(w.g)}/validate`, st, { token: 'fitflex-member:usr_123' });
  assert.equal(m.body.error, 'not_a_reward_code');
  // Unavailable over HTTP: 201 then 200 idempotent.
  const { u, rewardId } = await ready(w, { from: 16 });
  const v = { body: { validation: await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code }) } };
  const x1 = await hit('POST', `${P(w.g)}/validations/${v.body.validation.id}/unavailable`, st, { reason: 'service_unavailable' });
  assert.equal(x1.status, 201, JSON.stringify(x1.body));
  const x2 = await hit('POST', `${P(w.g)}/validations/${v.body.validation.id}/unavailable`, st, { reason: 'service_unavailable' });
  assert.equal(x2.status, 200);
  assert.equal((await hit('POST', `${P(w.g)}/validations/${v.body.validation.id}/cancel`, st)).status, 200);
  // Paging.
  const p1 = await hit('GET', `${P(w.g)}?limit=2`, st);
  assert.equal(p1.body.redemptions.length, 2);
  assert.ok(p1.body.nextBefore);
  const p2 = await hit('GET', `${P(w.g)}?limit=2&before=${encodeURIComponent(p1.body.nextBefore)}`, st);
  assert.equal(p2.body.redemptions.length, 1);
  assert.equal(p2.body.nextBefore, null);
  assert.deepEqual([...p1.body.redemptions, ...p2.body.redemptions].map(r => r.reference).sort(), [...refs].sort());
  assert.equal((await hit('GET', `${P(w.g)}?status=corrected`, st)).body.redemptions.length, 0);
  // Read-only history survives LOYALTY_REDEEM off; counter actions do not.
  off('LOYALTY_REDEEM');
  assert.equal((await hit('GET', `${P(w.g)}?limit=5`, st)).status, 200);
  assert.equal((await hit('POST', `${P(w.g)}/validate`, st, { code: '123456' })).status, 404);
  assert.equal((await hit('POST', `${P(w.g)}/validations/x/cancel`, st)).status, 404);
  // Unauthorised gym: never another gym's history.
  const other = await world({ month: 7 });
  flagsOn();
  assert.equal((await hit('GET', P(w.g), staffClaims(other.staff, other.g))).status, 403);
  assert.equal((await hit('GET', P(w.g), staffClaims(w.manager, w.g, ['loyalty_manage']))).status, 403);
});

test('migration: down refuses while fulfilment evidence exists', async () => {
  await assert.rejects(m6d.down(db), /fails closed/);
});
