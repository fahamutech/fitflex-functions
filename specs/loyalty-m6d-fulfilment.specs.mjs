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
async function world({ month, stampsRequired = 3, inventoryTotal = 20, hook = false, welcomeCredits = 0, validityDays = 30 }) {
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
    stampsRequired, rewardValidityDays: validityDays, inventoryTotal, estimatedCostTzs: 15000, startsAt: `2025-${mm}-02`, endsAt: `2025-${mm}-27`, welcomeCredits } })).campaign;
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
    await trx('LoyaltyFulfilmentResolution').whereIn('exceptionId', trx('LoyaltyFulfilmentException').whereIn('rewardId', rw).select('id')).del();
    await trx('LoyaltyFulfilmentSignal').whereIn('gymId', made.gyms).orWhereIn('rewardId', rw).orWhereIn('campaignId', c).del();
    await trx('LoyaltyFulfilmentException').whereIn('rewardId', rw).whereNotNull('duplicateOf').del();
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
  // D-R68: the repeat is kept as evidence, linked to the first; it is not a second incident.
  assert.equal(Number((await db('LoyaltyFulfilmentException').where({ rewardId }).whereNull('duplicateOf').count({ n: '*' }))[0].n), 1);
  const dup = await db('LoyaltyFulfilmentException').where({ rewardId }).whereNotNull('duplicateOf').first();
  assert.equal(dup.duplicateOf, r1.exception.id);
  assert.equal(dup.reason, 'item_damaged');
  assert.equal(dup.reportedBy, w.staff2);
  const x = await db('LoyaltyFulfilmentException').where({ rewardId }).whereNull('duplicateOf').first();
  assert.equal(x.reportedBy, w.staff);
  assert.equal(x.reportedRole, 'staff');
  // Member sees a safe notice; the reward stays redeemable.
  const mine = (await w.red.myReward({ actor: asMember(u), rewardId })).reward;
  assert.equal(mine.fulfilmentIssue.reason, 'out_of_stock');
  assert.equal(mine.redemption.available, true);
  assert.equal(JSON.stringify(mine).includes('Blender'), false, 'the internal note is never shown to the member');
  assert.equal(mine.fulfilmentHistory.length, 1, 'the duplicate is not a second history entry');
  // After the window the notice is gone, but the incident stays in the history and stays open (D-R68).
  w.add(25 * 3_600_000);
  const later = (await w.red.myReward({ actor: asMember(u), rewardId })).reward;
  assert.equal(later.fulfilmentIssue, null);
  assert.equal(later.fulfilmentHistory.length, 1);
  assert.equal(later.fulfilmentHistory[0].resolved, false);
  // The exception row is append-only.
  await assert.rejects(db('LoyaltyFulfilmentException').where({ rewardId }).update({ reason: 'other' }));
  // A consumed validation cannot be reported unavailable.
  const v3 = await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code });
  await confirmAs(w, w.staff, v3.id);
  // D-R68: giving the reward resolves its outstanding incident.
  const res = await db('LoyaltyFulfilmentResolution').where({ exceptionId: r1.exception.id }).first();
  assert.equal(res.resolution, 'redeemed');
  assert.ok(res.redemptionId);
  const gone = (await w.red.myReward({ actor: asMember(u), rewardId })).reward;
  assert.equal(gone.fulfilmentHistory[0].resolved, true);
  assert.equal(gone.fulfilmentIssue, null);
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

// ── D-R67 / D-R68 / D-R69 (M6d closure) ────────────────────────────────────
const report = (w, staffId, validationId, reason = 'out_of_stock') => w.red.reportUnavailable({ actor: asPerson(staffId), gymId: w.g, validationId, body: { reason } });
async function unavailableOnce(w, u, rewardId, staffId = w.staff) {
  const v = await validated(w, staffId, { code: (await codeFor(w, u, rewardId)).code });
  const r = await report(w, staffId, v.id);
  assert.ok(r.exception, JSON.stringify(r));
  return r;
}

test('rules: incident floors join interruptions in time order; never shorten, never revive', () => {
  const D = t => new Date(t);
  const base = { originalExpiresAt: D('2027-01-10T00:00:00Z'), issuedAt: D('2027-01-01T00:00:00Z') };
  assert.equal(+R.protectedExpiry({ ...base, floors: [{ at: '2027-01-08T00:00:00Z', days: 7 }] }).expiresAt, +D('2027-01-15T00:00:00Z'));
  // A longer validity is kept.
  const long = R.protectedExpiry({ ...base, floors: [{ at: '2027-01-02T00:00:00Z', days: 7 }] });
  assert.equal(+long.expiresAt, +base.originalExpiresAt);
  assert.equal(long.floorsApplied[0].longer, true);
  // Checked after it had expired: no revival.
  assert.equal(+R.protectedExpiry({ ...base, floors: [{ at: '2027-01-11T00:00:00Z', validAt: '2027-01-10T00:00:01Z', days: 7 }] }).expiresAt, +base.originalExpiresAt);
  // An interruption before the incident is counted first (remaining 2 days → max(4 Jan+…)), then the floor.
  const both = R.protectedExpiry({ ...base, interruptions: [{ startedAt: '2027-01-08T00:00:00Z', endedAt: '2027-01-09T00:00:00Z' }],
    floors: [{ at: '2027-01-12T00:00:00Z', days: 7 }] });
  assert.equal(+both.expiresAt, +D('2027-01-19T00:00:00Z'), JSON.stringify(both));
  // Without floors the basis key is unchanged (existing adjustments stay idempotent).
  assert.equal(R.expiryBasisKey([], []), 'periods:none');
  assert.match(R.expiryBasisKey([], both.floorsApplied), /floors:/);
});

test('D-R67 protected expiry: max(current, incident + 7 days); original kept; one adjustment per incident; limit opens a review that stops expiry', async () => {
  const w = await world({ month: 8, validityDays: 3 });
  const { u, rewardId } = await ready(w);
  const issued = await reward(rewardId);
  const original = new Date(issued.originalExpiresAt);
  // Two days before it ends the gym cannot hand it over.
  w.set(new Date(+original - 2 * DAY));
  const r1 = await unavailableOnce(w, u, rewardId);
  const at1 = +w.now();
  assert.equal(r1.protectedExpiry.adjusted, true);
  assert.equal(+new Date(r1.protectedExpiry.expiresAt), at1 + 7 * DAY);
  const after1 = await reward(rewardId);
  assert.equal(+new Date(after1.expiresAt), at1 + 7 * DAY);
  assert.equal(+new Date(after1.originalExpiresAt), +original, 'the original expiry is preserved');
  const adj = await db('LoyaltyRewardExpiryAdjustment').where({ rewardId, basisKey: `incident:${r1.exception.id}` });
  assert.equal(adj.length, 1);
  assert.equal(adj[0].basis.rule, 'max(currentEffectiveExpiry, incident + protectDays)');
  // A duplicate within 24 h: no second adjustment.
  w.add(2 * 3_600_000);
  const dup = await unavailableOnce(w, u, rewardId, w.staff2);
  assert.equal(dup.alreadyReported, true);
  assert.equal(Number((await db('LoyaltyRewardExpiryAdjustment').where({ rewardId }).count({ n: '*' }))[0].n), 1);
  // Member: notice, protected date, original date, member-safe.
  const mine = (await w.red.myReward({ actor: asMember(u), rewardId })).reward;
  assert.equal(+new Date(mine.expiresAt), at1 + 7 * DAY);
  assert.equal(mine.expiryAdjustment.reason, 'reward_unavailable_at_gym');
  assert.equal(+new Date(mine.expiryAdjustment.originalExpiresAt), +original);
  assert.equal(+new Date(mine.fulfilmentIssue.protectedUntil), at1 + 7 * DAY);
  // Second distinct incident (next day, still inside protection): new floor, and a prioritised investigation (D-R69).
  w.set(at1 + 6 * DAY);
  const r2 = await unavailableOnce(w, u, rewardId);
  const at2 = +w.now();
  assert.equal(+new Date((await reward(rewardId)).expiresAt), at2 + 7 * DAY);
  const inv = await db('LoyaltyFulfilmentSignal').where({ rewardId, kind: 'reward_investigation', status: 'open' }).first();
  assert.ok(inv, 'two incidents on one reward open a reward investigation');
  assert.equal(inv.priority, 'high');
  assert.ok(r2.signals.some(x => x.kind === 'reward_investigation'));
  // Third distinct incident: past the automatic limit (2) → extension_limit review; the reward cannot expire while it is open.
  w.set(at2 + 6 * DAY);
  const r3 = await unavailableOnce(w, u, rewardId);
  assert.equal(r3.protectedExpiry.underReview, true);
  const lim = await db('LoyaltyFulfilmentSignal').where({ rewardId, kind: 'extension_limit', status: 'open' }).first();
  assert.ok(lim);
  w.set(at2 + 60 * DAY);
  const run = await w.red.runExpiry({ actor: { id: C.adminId, role: 'admin' } });
  assert.equal(run.expired.some(x => x.rewardId === rewardId), false, 'never silently lost while FitFlex reviews it');
  assert.equal((await reward(rewardId)).status, 'issued');
  const held = (await w.red.myReward({ actor: asMember(u), rewardId })).reward;
  assert.notEqual(held.state, 'expired');
  // FitFlex closes the review: the time it was open is given back (at least 7 days from closing).
  const closed = await w.red.closeSignal({ actor: { id: C.adminId, role: 'admin' }, signalId: lim.id, body: { note: 'Reviewed with the gym (synthetic)' } });
  assert.equal(closed.signal.status, 'closed');
  assert.ok(+new Date(closed.rewardExpiresAt) >= +w.now() + 7 * DAY - 1000, JSON.stringify(closed));
  // The member tells FitFlex it is still not sorted: once per open incident, over HTTP too.
  const told = await hit('POST', `/me/loyalty/rewards/${rewardId}/fulfilment-report`, { sub: u, userType: 'member' }, { note: 'Still not available (synthetic)' });
  assert.equal(told.status, 200, JSON.stringify(told.body));
  assert.ok(told.body.report.reportedAt);
  assert.equal((await w.red.memberReportUnavailable({ actor: asMember(u), rewardId })).alreadyReported, true);
  assert.equal((await hit('POST', `/me/loyalty/rewards/${rewardId}/fulfilment-report`, { sub: await user('member'), userType: 'member' })).status, 404);
  // Inventory: one reward, nothing extra committed, no redemption.
  assert.equal(Number((await db('LoyaltyReward').where({ enrolmentId: issued.enrolmentId }).count({ n: '*' }))[0].n), 1);
  assert.equal(Number((await db('LoyaltyRedemption').where({ rewardId }).count({ n: '*' }))[0].n), 0);
});

test('D-R67 an early incident keeps a longer validity unchanged', async () => {
  const w = await world({ month: 9 });
  const { u, rewardId } = await ready(w);
  const before = new Date((await reward(rewardId)).expiresAt);
  const r = await unavailableOnce(w, u, rewardId);
  assert.equal(r.protectedExpiry.adjusted, false);
  assert.equal(+new Date((await reward(rewardId)).expiresAt), +before);
  assert.equal(Number((await db('LoyaltyRewardExpiryAdjustment').where({ rewardId }).count({ n: '*' }))[0].n), 0);
  assert.equal((await w.red.myReward({ actor: asMember(u), rewardId })).reward.expiryAdjustment, null);
});

test('D-R69 thresholds: gym operations review at 3 incidents in 7 days; campaign rate; admin resolve; nothing penalised', async () => {
  process.env.LOYALTY_FULFIL_CAMPAIGN_MIN_ATTEMPTS = '3';
  try {
    const w = await world({ month: 10 });
    const people = [];
    for (let i = 0; i < 3; i += 1) people.push(await ready(w, { from: 4 }));
    w.set(day(w, 10));
    const results = [];
    for (const m of people) { results.push(await unavailableOnce(w, m.u, m.rewardId)); w.add(MIN); }
    const ops = await db('LoyaltyFulfilmentSignal').where({ gymId: w.g, kind: 'gym_operations_review', status: 'open' }).first();
    assert.ok(ops, 'three distinct incidents at one gym in 7 days');
    assert.equal(ops.count, 3);
    // 3 incidents, 0 redemptions → 100 % of 3 attempts ≥ 10 %.
    assert.ok(await db('LoyaltyFulfilmentSignal').where({ campaignId: w.c.id, kind: 'campaign_unavailability', status: 'open' }).first());
    // Only one open signal per kind and subject.
    const extra = await ready(w, { from: 4 });
    w.set(day(w, 10, 12));
    await unavailableOnce(w, extra.u, extra.rewardId);
    assert.equal(Number((await db('LoyaltyFulfilmentSignal').where({ gymId: w.g, kind: 'gym_operations_review' }).count({ n: '*' }))[0].n), 1);
    assert.equal((await db('LoyaltyFulfilmentSignal').where({ id: ops.id }).first()).count, 4);
    // Nothing penalised: the campaign is still active and the rewards still redeemable.
    assert.equal((await db('LoyaltyCampaign').where({ id: w.c.id }).first()).status, 'active');
    const v = await validated(w, w.staff, { code: (await codeFor(w, people[0].u, people[0].rewardId)).code });
    assert.equal((await confirmAs(w, w.staff, v.id)).redemption.status, 'effective');
    // Admin resolves another incident; repeating is idempotent; a duplicate cannot be resolved.
    const ad = { id: C.adminId, role: 'admin' };
    assert.equal((await w.red.resolveIncident({ actor: ad, incidentId: results[1].exception.id, body: { resolution: 'x', note: 'abc' } })).error, 'validation_failed');
    const ok = await w.red.resolveIncident({ actor: ad, incidentId: results[1].exception.id, body: { resolution: 'admin_resolved', note: 'Restocked (synthetic)' } });
    assert.equal(ok.incident.status, 'resolved');
    assert.equal((await w.red.resolveIncident({ actor: ad, incidentId: results[1].exception.id, body: { resolution: 'admin_dismissed', note: 'again' } })).idempotent, true);
    const ind = await w.red.indicators({ query: { gymId: w.g, campaignId: w.c.id } });
    assert.equal(ind.gym.incidents7d, 4);
    assert.equal(ind.gym.openIncidents, 2, 'one redeemed, one resolved by FitFlex');
    assert.equal(ind.campaign.redeemed, 1);
    assert.equal(ind.campaign.attempts, 5);
    assert.equal(ind.settings.protectDays, 7);
  } finally { delete process.env.LOYALTY_FULFIL_CAMPAIGN_MIN_ATTEMPTS; }
});

test('HTTP: admin fulfilment routes need the loyalty admin scope', async () => {
  const w = await world({ month: 11 });
  const { u, rewardId } = await ready(w);
  const r = await unavailableOnce(w, u, rewardId);
  const list = await hit('GET', `/admin/loyalty/fulfilment/incidents?gymId=${w.g}&status=open`, C.admin);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.incidents[0].id, r.exception.id);
  assert.equal((await hit('GET', '/admin/loyalty/fulfilment/signals?status=open', C.admin)).status, 200);
  assert.equal((await hit('GET', `/admin/loyalty/fulfilment/indicators?gymId=${w.g}`, C.admin)).body.gym.openIncidents, 1); // windows use the real clock here
  const res = await hit('POST', `/admin/loyalty/fulfilment/incidents/${r.exception.id}/resolve`, C.admin, { resolution: 'admin_dismissed', note: 'Test incident (synthetic)' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((await hit('GET', '/admin/loyalty/fulfilment/incidents', staffClaims(w.staff, w.g))).status, 403);
  assert.equal((await hit('GET', '/admin/loyalty/fulfilment/signals', { sub: C.adminId, userType: 'admin', portalUser: true, aclPermissions: ['users'] })).status, 403);
});

test('migration: down refuses while fulfilment evidence exists', async () => {
  await assert.rejects(m6d.down(db), /fails closed/);
});

// ── M6e closure: D-R72 history search, D-R75 read-only confirmation status ──────
const recentOf = (w, query, who = w.staff) => w.red.recent({ actor: asPerson(who), gymId: w.g, query });
const statusOf = (w, validationId, who = w.staff) => w.red.confirmationStatus({ actor: asPerson(who), gymId: w.g, validationId });
/** Everything a status enquiry could possibly change, for a before/after comparison. */
async function snapshot(w, rewardId, validationId) {
  const strip = r => JSON.parse(JSON.stringify(r ?? null));
  return {
    reward: strip(await db('LoyaltyReward').where({ id: rewardId }).first()),
    validation: strip(await db('LoyaltyRedemptionValidation').where({ id: validationId }).first()),
    creds: strip(await db('LoyaltyRedemptionCredential').where({ rewardId }).orderBy('id')),
    redemptions: Number((await db('LoyaltyRedemption').where({ rewardId }).count({ n: '*' }))[0].n),
    attempts: Number((await db('LoyaltyRedemptionAttempt').where({ gymId: w.g }).count({ n: '*' }))[0].n),
    events: Number((await db('LoyaltyEvent').where({ gymId: w.g }).count({ n: '*' }))[0].n),
    campaign: strip(await db('LoyaltyCampaign').where({ id: w.c.id }).first('committedCount', 'version', 'status')),
  };
}

test('D-R72 rules: reference exact (case and spaces forgiven), EAT days inclusive, bad input refused', () => {
  assert.deepEqual(R.parseRedemptionHistoryFilters({}), { reference: null, fromAt: null, toBefore: null });
  assert.equal(R.parseRedemptionHistoryFilters({ reference: ' ffr-ab12cd ' }).reference, 'FFR-AB12CD');
  assert.equal(R.parseRedemptionHistoryFilters({ reference: 'FFR-AB12' }).fields.reference, 'FFR-XXXXXX', 'no partial match');
  assert.equal(R.parseRedemptionHistoryFilters({ reference: "FFR-AB12C' OR 1=1" }).error, 'validation_failed');
  const f = R.parseRedemptionHistoryFilters({ from: '2025-03-01', to: '2025-03-01' });
  assert.equal(f.fromAt.toISOString(), '2025-02-28T21:00:00.000Z', 'EAT midnight');
  assert.equal(f.toBefore.toISOString(), '2025-03-01T21:00:00.000Z', 'the EAT midnight after `to` (exclusive)');
  assert.equal(R.parseRedemptionHistoryFilters({ from: '2025-02-30' }).fields.from, 'YYYY-MM-DD');
  assert.equal(R.parseRedemptionHistoryFilters({ to: '01/03/2025' }).fields.to, 'YYYY-MM-DD');
  assert.equal(R.parseRedemptionHistoryFilters({ from: '2025-03-02', to: '2025-03-01' }).error, 'validation_failed');
  assert.equal(R.parseRedemptionHistoryFilters({ from: '2024-01-01', to: '2025-03-01' }).error, 'validation_failed', 'at most 366 days');
  assert.equal(R.parseRedemptionHistoryFilters({ from: '2024-03-01', to: '2025-02-28' }).error, undefined);
});

test('D-R72 search: exact reference found beyond the first page; EAT day boundaries; filters combine; no other gym', async () => {
  const w = await world({ month: 8 });
  const refs = [];
  // Three handovers: 23:59:30 EAT on the 20th, 00:00:00 EAT on the 21st, 12:00 EAT on the 22nd.
  const at = [day(w, 20, 23, 59), day(w, 21, 0, 0), day(w, 22, 12, 0)];
  at[0] = new Date(+at[0] + 30_000);
  for (let i = 0; i < 3; i += 1) {
    const { u, rewardId } = await ready(w, { from: 4 + i * 4 });
    w.set(at[i]);
    const v = await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code });
    refs.push((await confirmAs(w, w.staff, v.id)).redemption.reference);
  }
  // Page 1 holds only the newest; the oldest is still found by reference.
  const p1 = await recentOf(w, { limit: '1' });
  assert.deepEqual(p1.redemptions.map(r => r.reference), [refs[2]]);
  const found = await recentOf(w, { limit: '1', reference: refs[0].toLowerCase() });
  assert.deepEqual(found.redemptions.map(r => r.reference), [refs[0]]);
  assert.equal(found.nextBefore, null);
  assert.equal((await recentOf(w, { reference: 'FFR-000000' })).redemptions.length, 0);
  // EAT boundaries.
  const daysOf = async q => (await recentOf(w, q)).redemptions.map(r => r.reference);
  assert.deepEqual(await daysOf({ from: `2025-${w.mm}-20`, to: `2025-${w.mm}-20` }), [refs[0]], '23:59:30 EAT belongs to the 20th');
  assert.deepEqual(await daysOf({ from: `2025-${w.mm}-21`, to: `2025-${w.mm}-21` }), [refs[1]], '00:00 EAT belongs to the 21st');
  assert.deepEqual(await daysOf({ from: `2025-${w.mm}-21` }), [refs[2], refs[1]]);
  assert.deepEqual(await daysOf({ to: `2025-${w.mm}-21` }), [refs[1], refs[0]]);
  // Paging inside a range.
  const r1 = await recentOf(w, { from: `2025-${w.mm}-20`, to: `2025-${w.mm}-22`, limit: '2' });
  const r2 = await recentOf(w, { from: `2025-${w.mm}-20`, to: `2025-${w.mm}-22`, limit: '2', before: r1.nextBefore });
  assert.deepEqual([...r1.redemptions, ...r2.redemptions].map(r => r.reference), [refs[2], refs[1], refs[0]]);
  // Filters combine (AND).
  assert.equal((await recentOf(w, { reference: refs[0], from: `2025-${w.mm}-21` })).redemptions.length, 0);
  assert.equal((await recentOf(w, { reference: refs[0], status: 'corrected' })).redemptions.length, 0);
  assert.equal((await recentOf(w, { reference: refs[0], status: 'effective' })).redemptions.length, 1);
  // Bad input.
  assert.equal((await recentOf(w, { from: `2025-${w.mm}-22`, to: `2025-${w.mm}-20` })).status, 422);
  // Another gym: its own (empty) history, never this gym's redemption; no access to this gym at all.
  const other = await world({ month: 8 });
  assert.equal((await other.red.recent({ actor: asPerson(other.staff), gymId: other.g, query: { reference: refs[0] } })).redemptions.length, 0);
  assert.equal((await w.red.recent({ actor: asPerson(other.staff), gymId: w.g, query: { reference: refs[0] } })).status, 403);
  // Over HTTP (real clock for the route; data from above).
  flagsOn();
  const st = staffClaims(w.staff, w.g);
  const h = await hit('GET', `${P(w.g)}?limit=1&reference=${refs[0]}`, st);
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.deepEqual(h.body.redemptions.map(r => r.reference), [refs[0]]);
  assert.equal((await hit('GET', `${P(w.g)}?reference=${refs[0]}`, staffClaims(other.staff, other.g))).status, 403, 'search against an unauthorised gym');
  assert.equal((await hit('GET', `${P(w.g)}?from=2025-13-01`, st)).status, 422);
  const json = JSON.stringify(h.body);
  for (const k of ['phone', 'email', 'userId', 'credential', 'token', 'codeHash']) assert.equal(json.includes(k), false, k);
});

test('D-R75 status: read-only; not_recorded → confirmed with the original reference; repeats change nothing', async () => {
  const w = await world({ month: 9 });
  const { u, rewardId } = await ready(w);
  const v = await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code });
  // First request never reached the server.
  const before = await snapshot(w, rewardId, v.id);
  for (let i = 0; i < 5; i += 1) assert.equal((await statusOf(w, v.id)).outcome, 'not_recorded');
  assert.deepEqual(await snapshot(w, rewardId, v.id), before, 'five enquiries changed nothing');
  // A deliberate retry with the original key gives the reward once.
  const key = uid('idem');
  const c = await confirmAs(w, w.staff, v.id, key);
  // Server committed, answer lost: the enquiry returns the original reference.
  const s1 = await statusOf(w, v.id);
  assert.equal(s1.outcome, 'confirmed');
  assert.equal(s1.redemption.reference, c.redemption.reference);
  assert.equal(s1.redemption.correctionWindowEndsAt, c.redemption.correctionWindowEndsAt);
  const after1 = await snapshot(w, rewardId, v.id);
  for (let i = 0; i < 5; i += 1) assert.equal((await statusOf(w, v.id)).redemption.reference, c.redemption.reference);
  w.add(30 * MIN); // past the validation's end: still confirmed
  assert.equal((await statusOf(w, v.id)).outcome, 'confirmed');
  assert.deepEqual(await snapshot(w, rewardId, v.id), after1);
  assert.equal(after1.redemptions, 1);
  // The view carries no member contact or credential data.
  const json = JSON.stringify(s1);
  for (const k of ['phone', 'email', 'token', 'codeHash', 'userId']) assert.equal(json.includes(k), false, k);
});

test('D-R75 status: expired, refused (cancelled, redeemed elsewhere), who may ask, revoked permission', async () => {
  const w = await world({ month: 10 });
  const a = await ready(w);
  const v1 = await validated(w, w.staff, { code: (await codeFor(w, a.u, a.rewardId)).code });
  // Other staff at the same gym: as if the id did not exist. The owner may ask.
  assert.equal((await statusOf(w, v1.id, w.staff2)).status, 404);
  assert.equal((await statusOf(w, v1.id, w.owner.id)).outcome, 'not_recorded');
  assert.equal((await statusOf(w, 'lrv_nothing')).status, 404);
  // Another gym's staff: no access.
  const other = await world({ month: 10 });
  assert.equal((await w.red.confirmationStatus({ actor: asPerson(other.staff), gymId: w.g, validationId: v1.id })).status, 403);
  assert.equal((await other.red.confirmationStatus({ actor: asPerson(other.staff), gymId: other.g, validationId: v1.id })).status, 404);
  // Expired validation.
  w.add(10 * MIN);
  assert.equal((await statusOf(w, v1.id)).outcome, 'validation_expired');
  // Cancelled.
  const v2 = await validated(w, w.staff, { code: (await codeFor(w, a.u, a.rewardId)).code });
  await w.red.cancelValidation({ actor: asPerson(w.staff), gymId: w.g, validationId: v2.id });
  const s2 = await statusOf(w, v2.id);
  assert.deepEqual([s2.outcome, s2.reason, s2.validation.endReason], ['refused', 'validation_ended', 'cancelled']);
  // Redeemed through another validation (e.g. a second receptionist).
  const v3 = await validated(w, w.staff, { code: (await codeFor(w, a.u, a.rewardId)).code });
  const credB = await codeFor(w, a.u, a.rewardId);
  const v4 = await validated(w, w.staff2, { code: credB.code });
  await confirmAs(w, w.staff2, v4.id);
  const s3 = await statusOf(w, v3.id);
  assert.deepEqual([s3.outcome, s3.reason], ['refused', 'already_redeemed']);
  // Permission removed while recovering.
  const b = await ready(w, { from: 8 });
  const v5 = await validated(w, w.staff, { code: (await codeFor(w, b.u, b.rewardId)).code });
  await db('User').where({ id: w.staff }).update({ aclPermissions: ['checkins'] });
  assert.equal((await statusOf(w, v5.id)).status, 403);
  await db('User').where({ id: w.staff }).update({ aclPermissions: ['loyalty_redeem'] });
  assert.equal((await statusOf(w, v5.id)).outcome, 'not_recorded');
});

test('D-R75 status: processing while a confirmation holds the validation; concurrent confirms give one redemption', async () => {
  const w = await world({ month: 11 });
  const { u, rewardId } = await ready(w);
  const v = await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code });
  // Hold the row the way confirm does, then ask.
  let release;
  const held = new Promise((res) => { release = res; });
  let locked;
  const isLocked = new Promise((res) => { locked = res; });
  const holder = db.transaction(async (trx) => {
    await trx('LoyaltyRedemptionValidation').where({ id: v.id }).forUpdate().first();
    locked();
    await held;
  });
  await isLocked;
  let during;
  try { during = await statusOf(w, v.id); } finally { release(); await holder; }
  assert.equal(during.outcome, 'processing', JSON.stringify(during));
  assert.equal((await statusOf(w, v.id)).outcome, 'not_recorded');
  // Two devices confirm at once with different keys: one redemption, both see the same reference.
  const [x, y] = await Promise.all([confirmAs(w, w.staff, v.id, uid('k1')), confirmAs(w, w.staff, v.id, uid('k2'))]);
  const refs = [x, y].map(r => r.redemption?.reference).filter(Boolean);
  assert.ok(refs.length >= 1, JSON.stringify([x, y]));
  assert.equal(new Set(refs).size, 1);
  assert.equal(Number((await db('LoyaltyRedemption').where({ rewardId }).count({ n: '*' }))[0].n), 1);
  assert.equal((await statusOf(w, v.id)).redemption.reference, refs[0]);
});

test('HTTP D-R75 status: route answers, other staff 404, manager-only 403, readable while LOYALTY_REDEEM is off', async () => {
  const w = await world({ month: 12 });
  const { u, rewardId } = await ready(w);
  const v = await validated(w, w.staff, { code: (await codeFor(w, u, rewardId)).code });
  flagsOn();
  const url = `${P(w.g)}/validations/${v.id}/status`;
  const r1 = await hit('GET', url, staffClaims(w.staff, w.g));
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.ok(['not_recorded', 'validation_expired'].includes(r1.body.outcome), r1.body.outcome); // real clock on the route
  assert.equal((await hit('GET', url, staffClaims(w.staff2, w.g, ['loyalty_redeem', 'checkins']))).status, 404);
  assert.equal((await hit('GET', url, staffClaims(w.manager, w.g, ['loyalty_manage']))).status, 403);
  assert.equal((await hit('POST', url, staffClaims(w.staff, w.g))).status, 404, 'GET only');
  off('LOYALTY_REDEEM');
  assert.equal((await hit('GET', url, staffClaims(w.staff, w.g))).status, 200);
  off('LOYALTY');
  assert.equal((await hit('GET', url, staffClaims(w.staff, w.g))).status, 404);
});
