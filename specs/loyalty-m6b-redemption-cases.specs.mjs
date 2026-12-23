// FitFlex Rewards (Loyalty) · M6b — partner correction requests, member disputes, FitFlex decisions, appeals, service
// levels and the evidence trail. Real Postgres store (isolated CI database only), synthetic data, an isolated test secret
// and a fake clock in 2025 (each test its own month). docs/loyalty-m6b-redemption-cases.md.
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
import { gymGate } from '../src/bootstrap/services.mjs';
import { createLoyaltyCampaignService } from '../src/services/loyalty-campaign-service.mjs';
import { createLoyaltyLifecycleService } from '../src/services/loyalty-lifecycle-service.mjs';
import { createLoyaltyEnrolmentService } from '../src/services/loyalty-enrolment-service.mjs';
import { createLoyaltyStampService } from '../src/services/loyalty-stamp-service.mjs';
import { createLoyaltyRedemptionService } from '../src/services/loyalty-redemption-service.mjs';
import { createLoyaltyRedemptionCaseService } from '../src/services/loyalty-redemption-case-service.mjs';
import * as K from '../src/shared/loyalty-case-rules.mjs';
import * as R from '../src/shared/loyalty-rules.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty M6b specs run only with FITFLEX_USE_CI_DB=1');
assert.match((await db.raw('select current_database() as n')).rows[0].n, /ci/, 'refusing to run outside an isolated CI database');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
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
  const id = uid('gym_ly6b');
  await db('Gym').insert({ id, name: `Loyalty M6b Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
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
const ALL_ON = ['LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_ENROLMENT', 'LOYALTY_STAMPS', 'LOYALTY_RECONCILIATION', 'LOYALTY_PLATFORM_MEMBERS', 'LOYALTY_ISSUANCE', 'LOYALTY_REDEEM', 'LOYALTY_REDEMPTION_CORRECTIONS'];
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
  const hooks = {};
  const cases = createLoyaltyRedemptionCaseService({ db, flags: loyaltyFlags, redemption: red, now: clock, log: silent, hooks });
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
  return { g, c, termsId, mm, clock, now: () => now, set: d => { now = new Date(d); }, add: msAhead => { now = new Date(+now + msAhead); }, enrol, stamps, red, life, svc, cases, hooks, owner, staff, staff2, manager };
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
    const ks = trx('LoyaltyRedemptionCase').whereIn('rewardId', rw).select('id');
    await trx('LoyaltyRedemptionCaseAction').whereIn('caseId', ks).del();
    await trx('LoyaltyRedemptionCaseNote').whereIn('caseId', ks).del();
    await trx('LoyaltyRedemptionCaseSubmission').whereIn('caseId', ks).del();
    await trx('LoyaltyRedemptionCorrection').whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemptionCase').whereIn('rewardId', rw).where({ kind: 'appeal' }).del();
    await trx('LoyaltyRedemptionCase').whereIn('rewardId', rw).del();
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
  await db('AuditLog').where('action', 'loyalty.redemption_case_decided').whereIn('actor', made.users).del();
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await new Promise(resolve => server.close(resolve));
  await db.destroy();
});

async function money() {
  const { rows } = await db.raw(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
    AND table_name ~* '(subscription|payment|payout|settlement|invoice|benefitconsumption|passpurchase|wallet|clawback|statement|checkin)' ORDER BY 1`);
  const out = {};
  for (const { table_name: t } of rows) out[t] = (await db.raw(`SELECT count(*)::int AS n, coalesce(md5(string_agg(t::text, '' ORDER BY t::text)), '') AS h FROM "${t}" t`)).rows[0];
  return out;
}

// ── M6b fixtures ──────────────────────────────────────────────────────────────
/** A redeemed reward at the partner, confirmed by w.staff now. → { u, e, rewardId, reference, redemptionId } */
async function redeemed(w, opts) {
  const r = await ready(w, opts);
  const cred = await codeFor(w, r.u, r.rewardId);
  const v = await validated(w, w.staff, { code: cred.code });
  const out = await confirmAs(w, w.staff, v.id);
  assert.ok(out.redemption, JSON.stringify(out));
  const d = await db('LoyaltyRedemption').where({ reference: out.redemption.reference }).first();
  return { ...r, reference: out.redemption.reference, redemptionId: d.id };
}
const decider = () => user('admin', { portalUser: true, aclPermissions: ['loyalty', K.DECIDE_SCOPE] });
const asAdmin = id => ({ id, role: 'admin' });
const sub = (reason, explanation = 'Something went wrong at the desk', extra = {}) => ({ reason, explanation, idempotencyKey: uid('idem'), ...extra });
const decision = (c, outcome, extra = {}) => ({ outcome, reason: 'Checked the desk log and the member account', fault: 'partner', version: c.version, idempotencyKey: uid('dec'), ...extra });
const caseRow = id => db('LoyaltyRedemptionCase').where({ id }).first();
const fresh = async (w, id, admin = C.adminId) => (await w.cases.adminCase({ actor: asAdmin(admin), caseId: id })).case;

// ── Rules ─────────────────────────────────────────────────────────────────────

test('rules: windows inclusive at the edge, configurable settings, party-facing statuses', () => {
  const s = K.caseSettings({});
  assert.deepEqual([s.disputeWindowDays, s.appealWindowDays, s.firstReviewHours, s.resolutionHours, s.escalationDays, s.complexDays, s.seniorReviewDays], [30, 7, 24, 72, 3, 7, 14]);
  assert.equal(K.caseSettings({ LOYALTY_DISPUTE_WINDOW_DAYS: '45' }).disputeWindowDays, 45, 'D-R52: configurable');
  const at = new Date('2025-01-01T00:00:00Z');
  assert.equal(K.memberWindow(at, new Date(+at + 30 * DAY), s).within, true, 'day 30 exactly is inside');
  assert.equal(K.memberWindow(at, new Date(+at + 30 * DAY + 1), s).within, false);
  assert.equal(K.partnerWithin({ correctionWindowEndsAt: at }, at), true);
  assert.equal(K.partnerWithin({ correctionWindowEndsAt: at }, new Date(+at + 1)), false);
  assert.equal(+K.appealWindow(at, s), +at + 7 * DAY);
  assert.equal(K.partyStatus({ status: 'escalated' }, 'member'), 'in_review', 'internal stages are never shown');
  assert.equal(K.partyStatus({ status: 'awaiting_information', infoRequestedFrom: 'partner' }, 'member'), 'in_review');
  assert.equal(K.partyStatus({ status: 'awaiting_information', infoRequestedFrom: 'member' }, 'member'), 'information_needed');
  assert.equal(K.partyOutcome('appeal_approved'), 'reward_restored');
  assert.equal(K.partyOutcome('correction_rejected'), 'redemption_stands');
  assert.equal(K.readSubmission({ reason: 'x', explanation: 'ok ok', idempotencyKey: 'abcdefgh' }, { reasons: K.MEMBER_REASONS }).ok, false);
  assert.equal(K.readSubmission({ reason: 'other_fulfilment_problem', explanation: 'ok ok', idempotencyKey: 'abcdefgh', evidenceRefs: ['a', 'b', 'c', 'd', 'e', 'f'] }, { reasons: K.MEMBER_REASONS }).ok, false, 'at most 5 references');
});

// ── Switches (A3) ─────────────────────────────────────────────────────────────

test('A3: every case route is 404 while LOYALTY_REDEMPTION_CORRECTIONS is off; with it on, LOYALTY_REDEEM off does not stop cases', async () => {
  const w = await world({ month: 1 });
  const r = await redeemed(w, { from: 10 });
  const routes = [['post', `/me/loyalty/redemptions/${r.reference}/dispute`], ['get', '/me/loyalty/redemption-cases'], ['get', '/me/loyalty/redemption-cases/x'],
    ['post', '/me/loyalty/redemption-cases/x/appeal'], ['post', '/me/loyalty/redemption-cases/x/information'],
    ['post', `/owner/loyalty/gyms/${w.g}/redemptions/${r.reference}/correction-request`], ['get', `/owner/loyalty/gyms/${w.g}/redemption-cases`],
    ['get', `/owner/loyalty/gyms/${w.g}/redemption-cases/x`], ['post', `/owner/loyalty/gyms/${w.g}/redemption-cases/x/appeal`], ['post', `/owner/loyalty/gyms/${w.g}/redemption-cases/x/information`],
    ['get', '/admin/loyalty/redemption-cases'], ['post', '/admin/loyalty/redemption-cases'], ['get', '/admin/loyalty/redemption-cases/x'], ['post', '/admin/loyalty/redemption-cases/x/assign'],
    ['post', '/admin/loyalty/redemption-cases/x/notes'], ['post', '/admin/loyalty/redemption-cases/x/request-information'], ['post', '/admin/loyalty/redemption-cases/x/escalate'],
    ['post', '/admin/loyalty/redemption-cases/x/decide'], ['post', '/admin/loyalty/redemption-cases/x/appeal'], ['post', '/admin/loyalty/redemption-cases/sla-run'],
    ['get', '/admin/loyalty/redemption-case-summary']];
  assert.equal(routes.length, 21);
  off('LOYALTY_REDEMPTION_CORRECTIONS');
  for (const [m, p] of routes) {
    const res = await hit(m, p, null, m === 'get' ? undefined : {});
    assert.equal(res.status, 404, `${m} ${p}`);
    assert.equal(res.body.error, 'feature_disabled', `${m} ${p}`);
  }
  assert.equal((await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('reward_not_received') })).error, 'feature_disabled');
  flagsOn(ALL_ON.filter(f => f !== 'LOYALTY_REDEEM'));
  assert.equal(loyaltyFlags().corrections, true, 'A3: corrections depend on LOYALTY, not LOYALTY_REDEEM');
  const opened = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('reward_not_received') });
  assert.equal(opened.case.status, 'received', JSON.stringify(opened));
  flagsOn(ALL_ON.filter(f => f !== 'LOYALTY'));
  assert.equal(loyaltyFlags().corrections, false, 'nothing without LOYALTY');
});

// ── M6B.1 partner correction requests ────────────────────────────────────────

test('M6B.1: partner request inside the window opens a case and reverses nothing; outside the window, duplicates, wrong roles and bad input are refused', async () => {
  const w = await world({ month: 2 });
  const r = await redeemed(w, { from: 10 });
  const slots = await committed(w);
  const body = sub('confirmed_by_mistake', 'Pressed Give reward for the wrong member', { evidenceRefs: ['Desk log p.14'] });
  assert.equal((await w.cases.partnerRequest({ actor: asPerson(w.manager), gymId: w.g, reference: r.reference, body })).error, 'not_allowed', 'loyalty_manage is not loyalty_redeem');
  assert.equal((await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r.reference, body: { ...body, reason: 'made_up' } })).error, 'validation_failed');
  assert.equal((await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: 'FFR-ZZZZZZ', body })).error, 'redemption_not_found');
  w.add(5 * MIN);
  const out = await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r.reference.toLowerCase(), body });
  assert.equal(out.case.status, 'received', JSON.stringify(out));
  assert.equal(out.case.submissions[0].reason, 'confirmed_by_mistake');
  assert.deepEqual(out.case.submissions[0].evidenceRefs, ['Desk log p.14']);
  assert.equal(out.case.submissions[0].submittedRole, 'staff');
  const row = await caseRow(out.case.id);
  assert.equal(row.origin, 'partner');
  assert.equal(+row.firstReviewDueAt, +w.now() + 24 * 3_600_000, 'D-R57: first review in 24 hours');
  assert.equal(+row.resolutionDueAt, +w.now() + 72 * 3_600_000);
  assert.equal((await reward(r.rewardId)).status, 'redeemed', 'a request never reverses');
  assert.equal((await db('LoyaltyRedemption').where({ id: r.redemptionId }).first()).status, 'effective');
  assert.equal((await db('LoyaltyRedemptionCorrection').where({ rewardId: r.rewardId })).length, 0, 'no correction until FitFlex decides');
  assert.equal(await committed(w), slots);
  const again = await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r.reference, body });
  assert.equal(again.idempotent, true, 'same key → same answer');
  assert.equal(again.case.id, out.case.id);
  assert.equal((await w.cases.partnerRequest({ actor: w.owner, gymId: w.g, reference: r.reference, body: sub('other', 'Owner also reporting this') })).error, 'duplicate_submission', 'one request per party');
  // Window: 15 minutes from confirmation, inclusive.
  const r2 = await redeemed(w, { from: 14 });
  w.add(15 * MIN + 1);
  assert.equal((await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r2.reference, body: sub('wrong_member') })).error, 'correction_window_closed');
  // Another gym's staff cannot see this redemption.
  const w2 = await world({ month: 2 });
  assert.equal((await w.cases.partnerRequest({ actor: asPerson(w2.staff), gymId: w.g, reference: r.reference, body: sub('other') })).error, 'not_allowed');
  assert.equal((await w2.cases.partnerRequest({ actor: asPerson(w2.staff), gymId: w2.g, reference: r.reference, body: sub('other') })).error, 'redemption_not_found');
});

// ── M6B.2 member disputes ────────────────────────────────────────────────────

test('M6B.2: member disputes own redemptions only; joins the partner case (one active case, D-R56); evidence never crosses parties', async () => {
  const w = await world({ month: 3 });
  const r = await redeemed(w, { from: 10 });
  const stranger = await member(w);
  assert.equal((await w.cases.memberDispute({ actor: asMember(stranger), reference: r.reference, body: sub('unrecognised_redemption') })).error, 'redemption_not_found', 'another member’s redemption is invisible');
  const p = await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r.reference, body: sub('reward_not_handed_over', 'Towels ran out; staff confirmed anyway', { evidenceRefs: ['Stock sheet 3'] }) });
  w.add(HOUR());
  const m = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('reward_not_received', 'I never got the towel', { evidenceRefs: ['Photo of empty shelf, kept by me'] }) });
  assert.equal(m.linked, true, JSON.stringify(m));
  assert.equal(m.case.id, p.case.id, 'one active case per redemption');
  assert.equal((await db('LoyaltyRedemptionCase').where({ redemptionId: r.redemptionId })).length, 1);
  assert.equal((await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('other_fulfilment_problem') })).error, 'duplicate_submission');
  const mine = (await w.cases.myCase({ actor: asMember(r.u), caseId: m.case.id })).case;
  assert.deepEqual(mine.submissions.map(s => s.explanation), ['I never got the towel'], 'member sees only their own submissions');
  assert.ok(!JSON.stringify(mine).includes('Towels ran out'), 'no partner evidence');
  const theirs = (await w.cases.partnerCase({ actor: asPerson(w.staff), gymId: w.g, caseId: p.case.id })).case;
  assert.deepEqual(theirs.submissions.map(s => s.explanation), ['Towels ran out; staff confirmed anyway']);
  assert.ok(!JSON.stringify(theirs).includes('I never got the towel'), 'no member evidence');
  assert.match(theirs.member.displayName, /^Amina K\.$/, 'partner sees first name + initial');
  assert.equal((await w.cases.myCase({ actor: asMember(stranger), caseId: m.case.id })).error, 'case_not_found');
  const admin = (await w.cases.adminCase({ actor: asAdmin(C.adminId), caseId: m.case.id })).case;
  assert.deepEqual(admin.submissions.map(s => s.source).sort(), ['member', 'partner'], 'FitFlex sees both, each with its source');
  assert.ok(!/hash|secret|codeHmac|tokenHash/i.test(JSON.stringify(admin)), 'no credential hashes or secrets in the evidence');
  assert.equal(admin.can.decide, false, 'general loyalty scope cannot decide');
});

function HOUR() { return 3_600_000; }

test('D-R52: a dispute after 30 days is accepted on the escalation pathway (late, escalated), never refused and never restoring anything', async () => {
  const w = await world({ month: 4 });
  const r = await redeemed(w, { from: 10 });
  w.add(30 * DAY);
  const inside = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('incorrect_reward') });
  assert.equal((await caseRow(inside.case.id)).late, false, 'day 30 is inside');
  const r2 = await redeemed(w, { from: 14 });
  w.add(31 * DAY);
  const late = await w.cases.memberDispute({ actor: asMember(r2.u), reference: r2.reference, body: sub('partial_fulfilment') });
  const row = await caseRow(late.case.id);
  assert.equal(row.late, true);
  assert.equal(row.status, 'escalated');
  assert.equal((await reward(r2.rewardId)).status, 'redeemed', 'never restored automatically');
});

// ── Decisions (D-R53, D-R54) ─────────────────────────────────────────────────

test('D-R54: who may decide — explicit scope from the database, never a super-admin by default, never a requester, gym-linked, partner or fulfilment person', async () => {
  const w = await world({ month: 5 });
  const r = await redeemed(w, { from: 10 });
  const logger = await decider();
  const opened = await w.cases.adminOpen({ actor: asAdmin(logger), body: { ...sub('reward_not_received', 'Member phoned support'), source: 'member', reference: r.reference } });
  assert.equal(opened.case.origin, 'member');
  let c = await caseRow(opened.case.id);
  const tryAs = async id => (await w.cases.decide({ actor: asAdmin(id), caseId: c.id, body: decision(c, 'correction_approved') }));
  const superAdmin = await user('admin', { portalUser: false, aclPermissions: [] });
  assert.deepEqual(await tryAs(superAdmin).then(x => [x.error, x.rule]), ['acl_forbidden', 'missing_scope'], 'a super-admin is not granted the scope automatically');
  assert.deepEqual(await tryAs(C.adminId).then(x => [x.error, x.rule]), ['acl_forbidden', 'missing_scope']);
  assert.deepEqual(await tryAs(logger).then(x => [x.error, x.rule]), ['separation_of_duties', 'requester']);
  const linked = await user('admin', { portalUser: true, aclPermissions: [K.DECIDE_SCOPE], gymIds: [w.g] });
  assert.deepEqual(await tryAs(linked).then(x => [x.error, x.rule]), ['separation_of_duties', 'gym_linked']);
  const ownerAdmin = await user('admin', { portalUser: true, aclPermissions: [K.DECIDE_SCOPE] });
  await db('Gym').where({ id: w.g }).update({ payoutOwnerId: ownerAdmin });
  assert.deepEqual(await tryAs(ownerAdmin).then(x => [x.error, x.rule]), ['separation_of_duties', 'gym_linked'], 'the gym’s owner');
  await db('Gym').where({ id: w.g }).update({ payoutOwnerId: null });
  const vendorAdmin = await user('admin', { portalUser: true, aclPermissions: [K.DECIDE_SCOPE], vendorId: 'vendor_spec_x' });
  assert.deepEqual(await tryAs(vendorAdmin).then(x => [x.error, x.rule]), ['separation_of_duties', 'partner_role']);
  const suspended = await user('admin', { portalUser: true, aclPermissions: [K.DECIDE_SCOPE], accountStatus: 'suspended' });
  assert.deepEqual(await tryAs(suspended).then(x => [x.error, x.rule]), ['acl_forbidden', 'not_an_active_admin']);
  // The permission is read now: removing it takes effect at once.
  const ok = await decider();
  await db('User').where({ id: ok }).update({ aclPermissions: ['loyalty'] });
  assert.equal((await tryAs(ok)).rule, 'missing_scope', 'the token does not matter; the record does');
  await db('User').where({ id: ok }).update({ aclPermissions: ['loyalty', K.DECIDE_SCOPE] });
  assert.equal((await caseRow(c.id)).status, 'escalated' === c.status ? 'escalated' : c.status, 'refusals change nothing');
  const view = await fresh(w, c.id, ok);
  assert.equal(view.can.decide, true);
  assert.equal((await fresh(w, c.id, logger)).can.decideBlockedBy, 'requester');
  const done = await tryAs(ok);
  assert.equal(done.case.outcome, 'correction_approved', JSON.stringify(done));
});

test('D-R53: approval is one transaction — correction, restore on the same slot, ≥ 7 days, audit, prepared notices; replay is idempotent; then history is final', async () => {
  const w = await world({ month: 6 });
  const r = await redeemed(w, { from: 10 });
  const slots = await committed(w);
  const before0 = await reward(r.rewardId);
  const p = await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r.reference, body: sub('wrong_member', 'Gave the towel to the wrong Amina') });
  const m = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('unrecognised_redemption', 'I was not at the gym that day') });
  assert.equal(m.case.id, p.case.id);
  const admin = await decider();
  await w.cases.assign({ actor: asAdmin(admin), caseId: p.case.id, body: { assigneeId: 'me', version: (await caseRow(p.case.id)).version } });
  await w.cases.addNote({ actor: asAdmin(admin), caseId: p.case.id, body: { note: 'Called the manager; confirms wrong member.' } });
  w.add(26 * DAY); // close to the original expiry: the restore must still give at least 7 days
  const c = await caseRow(p.case.id);
  assert.equal(c.status, 'in_review');
  const stale = await w.cases.decide({ actor: asAdmin(admin), caseId: c.id, body: decision({ version: c.version - 1 }, 'correction_approved') });
  assert.equal(stale.error, 'version_conflict', 'concurrent-update protection');
  assert.equal((await w.cases.decide({ actor: asAdmin(admin), caseId: c.id, body: decision(c, 'appeal_approved') })).error, 'outcome_not_allowed');
  const body = decision(c, 'correction_approved', { memberMessage: 'We restored your towel reward.', partnerMessage: 'The reward is restored; please hand it over next visit.' });
  const out = await w.cases.decide({ actor: asAdmin(admin), caseId: c.id, body });
  assert.equal(out.case.status, 'resolved', JSON.stringify(out));
  const after = await reward(r.rewardId);
  assert.equal(after.status, 'issued', 'entitlement restored');
  assert.equal(after.id, before0.id, 'the same reward row: same inventory slot');
  assert.equal(await committed(w), slots, 'no second inventory unit');
  assert.ok(+after.expiresAt >= +w.now() + 7 * DAY, 'at least 7 days to use it');
  assert.equal(+after.originalExpiresAt, +before0.originalExpiresAt, 'original expiry kept as evidence');
  const d = await db('LoyaltyRedemption').where({ id: r.redemptionId }).first();
  assert.equal(d.status, 'corrected', 'original redemption kept as corrected evidence');
  const k = await db('LoyaltyRedemptionCorrection').where({ rewardId: r.rewardId }).first();
  assert.deepEqual([k.status, k.caseId, k.kind, k.requestedBy, k.decidedBy], ['applied', c.id, 'partner_request', w.staff, admin]);
  assert.equal((await db('LoyaltyRedemptionCredential').where({ id: d.credentialId }).first()).status, 'consumed', 'the old code stays used');
  const adj = await db('LoyaltyRewardExpiryAdjustment').where({ rewardId: r.rewardId });
  assert.equal(adj.length, 1);
  const decided = await db('LoyaltyRedemptionCaseAction').where({ caseId: c.id, action: 'decided' }).first();
  assert.equal(decided.data.inventory.before, decided.data.inventory.after, 'inventory evidence recorded');
  assert.equal((await db('AuditLog').where({ action: 'loyalty.redemption_case_decided', target: c.id })).length, 1);
  const notices = (await db('LoyaltyEvent').where({ entityType: 'case', entityId: c.id, reason: 'notification_prepared' })).map(e => e.data.notification);
  assert.deepEqual(notices.filter(n => n.kind === 'case_decided').map(n => n.audience).sort(), ['member', 'partner']);
  assert.ok(notices.every(n => !n.code && !n.token), 'notices never carry codes');
  const replay = await w.cases.decide({ actor: asAdmin(admin), caseId: c.id, body });
  assert.equal(replay.idempotent, true, 'same key → same answer, nothing applied twice');
  assert.equal((await db('LoyaltyRedemptionCorrection').where({ rewardId: r.rewardId })).length, 1);
  assert.equal((await w.cases.decide({ actor: asAdmin(await decider()), caseId: c.id, body: decision(c, 'correction_rejected') })).error, 'case_already_decided');
  await assert.rejects(db('LoyaltyRedemptionCase').where({ id: c.id }).update({ outcome: 'correction_rejected', version: c.version + 2 }), /history/);
  await assert.rejects(db('LoyaltyRedemptionCaseSubmission').where({ caseId: c.id }).update({ explanation: 'changed' }), /never changes/);
  await assert.rejects(db('LoyaltyRedemptionCaseNote').where({ caseId: c.id }).del(), /never/);
  const memberView = (await w.cases.myCase({ actor: asMember(r.u), caseId: c.id })).case;
  assert.deepEqual([memberView.status, memberView.outcome, memberView.message], ['resolved', 'reward_restored', 'We restored your towel reward.']);
  assert.ok(!JSON.stringify(memberView).includes('Called the manager'), 'internal notes never reach the member');
  assert.ok(!JSON.stringify(memberView).includes('Checked the desk log'), 'the internal decision reason is not shown');
  // The restored reward can be redeemed again with a new code and a new reference.
  const again = await confirmAs(w, w.staff, (await validated(w, w.staff, { code: (await codeFor(w, r.u, r.rewardId)).code })).id);
  assert.notEqual(again.redemption.reference, r.reference);
});

test('D-R53: a failure before commit leaves nothing — no decision, no correction, no restore, no adjustment, no audit', async () => {
  const w = await world({ month: 7 });
  const r = await redeemed(w, { from: 10 });
  const p = await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r.reference, body: sub('duplicate_confirmation') });
  const admin = await decider();
  const c = await caseRow(p.case.id);
  w.hooks.beforeDecisionCommit = () => { throw new Error('simulated crash before commit'); };
  await assert.rejects(w.cases.decide({ actor: asAdmin(admin), caseId: c.id, body: decision(c, 'correction_approved') }), /simulated crash/);
  delete w.hooks.beforeDecisionCommit;
  assert.equal((await caseRow(c.id)).status, 'open', 'no approved-but-unapplied state');
  assert.equal((await reward(r.rewardId)).status, 'redeemed');
  assert.equal((await db('LoyaltyRedemption').where({ id: r.redemptionId }).first()).status, 'effective');
  assert.equal((await db('LoyaltyRedemptionCorrection').where({ rewardId: r.rewardId })).length, 0);
  assert.equal((await db('LoyaltyRewardExpiryAdjustment').where({ rewardId: r.rewardId })).length, 0);
  assert.equal((await db('AuditLog').where({ target: c.id })).length, 0);
  const ok = await w.cases.decide({ actor: asAdmin(admin), caseId: c.id, body: decision(c, 'correction_approved') });
  assert.equal(ok.case.outcome, 'correction_approved', 'the retry succeeds cleanly');
});

test('D-R53: two reviewers deciding at once — exactly one decision, one correction, one restore', async () => {
  const w = await world({ month: 8 });
  const r = await redeemed(w, { from: 10 });
  const p = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('reward_not_received') });
  const c = await caseRow(p.case.id);
  const [a1, a2] = [await decider(), await decider()];
  const results = await Promise.all([
    w.cases.decide({ actor: asAdmin(a1), caseId: c.id, body: decision(c, 'correction_approved') }),
    w.cases.decide({ actor: asAdmin(a2), caseId: c.id, body: decision(c, 'correction_rejected', { fault: 'none' }) }),
  ]);
  assert.equal(results.filter(x => x.case).length, 1, JSON.stringify(results.map(x => x.error ?? x.case.outcome)));
  assert.ok(results.some(x => ['case_already_decided', 'version_conflict'].includes(x.error)));
  assert.ok((await db('LoyaltyRedemptionCorrection').where({ rewardId: r.rewardId })).length <= 1);
  assert.equal((await db('LoyaltyRedemptionCaseAction').where({ caseId: c.id, action: 'decided' })).length, 1);
});

// ── Appeals (D-R55) and rejected partner requests ────────────────────────────

test('D-R55: rejection is final history; one appeal within 7 days by a party; independent reviewer; exceptional appeal by FitFlex', async () => {
  const w = await world({ month: 9 });
  const r = await redeemed(w, { from: 10 });
  const m = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('reward_not_received') });
  const first = await decider();
  let c = await caseRow(m.case.id);
  await w.cases.decide({ actor: asAdmin(first), caseId: c.id, body: decision(c, 'correction_rejected', { fault: 'none', memberMessage: 'The gym shows a signed handover.' }) });
  const view = (await w.cases.myCase({ actor: asMember(r.u), caseId: c.id })).case;
  assert.deepEqual([view.outcome, view.appeal.allowed], ['redemption_stands', true]);
  assert.equal((await w.cases.memberAppeal({ actor: asMember(r.u), caseId: c.id, body: { explanation: 'short', idempotencyKey: uid('ap') } })).error, 'validation_failed', 'more justification needed');
  w.add(7 * DAY);
  const ap = await w.cases.memberAppeal({ actor: asMember(r.u), caseId: c.id, body: { explanation: 'The handover signature is not mine; here is my ID card number reference', idempotencyKey: uid('ap'), evidenceRefs: ['Signature comparison'] } });
  assert.equal(ap.case.kind, 'appeal', JSON.stringify(ap));
  assert.equal(ap.case.appealOf, c.id);
  assert.equal((await w.cases.memberAppeal({ actor: asMember(r.u), caseId: c.id, body: { explanation: 'Another appeal with more text', idempotencyKey: uid('ap') } })).error, 'appeal_exists');
  assert.equal((await w.cases.partnerAppeal({ actor: asPerson(w.staff), gymId: w.g, caseId: c.id, body: { explanation: 'Partner appeal text here', idempotencyKey: uid('ap') } })).error, 'case_not_found', 'the partner was not a party');
  const a = await caseRow(ap.case.id);
  assert.equal((await w.cases.decide({ actor: asAdmin(first), caseId: a.id, body: decision(a, 'appeal_approved') })).rule, 'independent_reviewer');
  const second = await decider();
  const done = await w.cases.decide({ actor: asAdmin(second), caseId: a.id, body: decision(a, 'appeal_approved', { fault: 'partner' }) });
  assert.equal(done.case.outcome, 'appeal_approved', JSON.stringify(done));
  assert.equal((await reward(r.rewardId)).status, 'issued');
  assert.equal((await db('LoyaltyRedemptionCorrection').where({ rewardId: r.rewardId }).first()).kind, 'member_dispute', 'the correction names the original requester');
  assert.equal((await caseRow(c.id)).outcome, 'correction_rejected', 'the original rejection stays as history');
  // Window closed and the FitFlex exceptional pathway.
  const r2 = await redeemed(w, { from: 14 });
  const m2 = await w.cases.memberDispute({ actor: asMember(r2.u), reference: r2.reference, body: sub('incorrect_reward') });
  let c2 = await caseRow(m2.case.id);
  await w.cases.decide({ actor: asAdmin(first), caseId: c2.id, body: decision(c2, 'redemption_upheld', { fault: 'member' }) });
  w.add(7 * DAY + 1);
  assert.equal((await w.cases.memberAppeal({ actor: asMember(r2.u), caseId: c2.id, body: { explanation: 'Late appeal with more text', idempotencyKey: uid('ap') } })).error, 'appeal_window_closed');
  const ex = await w.cases.adminAppeal({ actor: asAdmin(C.adminId), caseId: c2.id, body: { explanation: 'Member wrote to the CEO; reviewing again', idempotencyKey: uid('ap') } });
  assert.equal(ex.case.exceptional, true, JSON.stringify(ex));
  assert.equal((await w.cases.adminAppeal({ actor: asAdmin(C.adminId), caseId: c2.id, body: { explanation: 'And again for good measure', idempotencyKey: uid('ap') } })).error, 'appeal_exists');
  c2 = await caseRow(ex.case.id);
  const rej = await w.cases.decide({ actor: asAdmin(second), caseId: c2.id, body: decision(c2, 'appeal_rejected', { fault: 'member' }) });
  assert.equal(rej.case.outcome, 'appeal_rejected');
  assert.equal((await reward(r2.rewardId)).status, 'redeemed');
  assert.equal((await w.cases.memberAppeal({ actor: asMember(r2.u), caseId: ex.case.id, body: { explanation: 'Appeal of an appeal text', idempotencyKey: uid('ap') } })).error, 'case_not_found', 'no appeal of an appeal');
});

test('D-R55/D-R56: a rejected partner request does not block an eligible member dispute; the partner cannot simply re-file', async () => {
  const w = await world({ month: 10 });
  const r = await redeemed(w, { from: 10 });
  const p = await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r.reference, body: sub('technical_problem') });
  const c = await caseRow(p.case.id);
  await w.cases.decide({ actor: asAdmin(await decider()), caseId: c.id, body: decision(c, 'correction_rejected', { fault: 'none' }) });
  assert.equal((await w.cases.partnerRequest({ actor: w.owner, gymId: w.g, reference: r.reference, body: sub('technical_problem') })).error, 'already_decided');
  const m = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('reward_not_received', 'I still do not have it') });
  assert.ok(m.case, JSON.stringify(m));
  assert.notEqual(m.case.id, c.id, 'a new case for the member');
  const list = (await w.cases.myCases({ actor: asMember(r.u) })).cases;
  assert.deepEqual(list.map(x => x.id), [m.case.id], 'the member does not see the partner’s case');
});

// ── Information requests, escalation and service levels (D-R57) ─────────────

test('more information: asked from one party, answered by that party only; escalation; SLA flags but never decides', async () => {
  const w = await world({ month: 11 });
  const r = await redeemed(w, { from: 10 });
  const m = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('partial_fulfilment', 'Only got half the shake') });
  let c = await caseRow(m.case.id);
  assert.equal((await w.cases.memberInformation({ actor: asMember(r.u), caseId: c.id, body: sub(null, 'Unasked info here') })).error, 'information_not_requested');
  const asked = await w.cases.requestInformation({ actor: asAdmin(C.adminId), caseId: c.id, body: { from: 'member', message: 'Which flavour did you order?', version: c.version } });
  assert.equal(asked.case.status, 'awaiting_information', JSON.stringify(asked));
  const mv = (await w.cases.myCase({ actor: asMember(r.u), caseId: c.id })).case;
  assert.deepEqual([mv.status, mv.informationRequest.message], ['information_needed', 'Which flavour did you order?']);
  const ans = await w.cases.memberInformation({ actor: asMember(r.u), caseId: c.id, body: { explanation: 'Chocolate, large', idempotencyKey: uid('inf') } });
  assert.equal(ans.case.status, 'in_review', JSON.stringify(ans));
  c = await caseRow(c.id);
  assert.equal((await w.cases.escalate({ actor: asAdmin(C.adminId), caseId: c.id, body: { reason: 'x', version: c.version } })).error, 'validation_failed');
  // SLA: escalation after 3 days, senior review after 14; nothing is decided.
  const r2 = await redeemed(w, { from: 14 });
  const m2 = await w.cases.memberDispute({ actor: asMember(r2.u), reference: r2.reference, body: sub('reward_not_received') });
  w.add(3 * DAY + MIN);
  const run1 = await w.cases.slaRun({});
  assert.ok(run1.escalated.includes(m2.case.id), JSON.stringify(run1));
  const list = await w.cases.adminList({ actor: asAdmin(C.adminId), query: { overdue: 'true', gymId: w.g } });
  assert.ok(list.items.some(i => i.id === m2.case.id && i.overdue.resolution), 'overdue is tracked');
  w.add(11 * DAY);
  const run2 = await w.cases.slaRun({});
  assert.ok(run2.seniorReview.includes(m2.case.id));
  const row = await caseRow(m2.case.id);
  assert.deepEqual([row.status, row.outcome], ['escalated', null], 'a missed target never approves or rejects');
  assert.ok(row.seniorReviewRequiredAt);
  const run3 = await w.cases.slaRun({});
  assert.ok(!run3.escalated.includes(m2.case.id) && !run3.seniorReview.includes(m2.case.id), 'idempotent');
  assert.equal((await reward(r2.rewardId)).status, 'redeemed');
});

test('admin queue: filters, search, pagination, counts; partner fulfilment summary has no penalties (D-R58)', async () => {
  const w = await world({ month: 12 });
  const ids = [];
  for (const from of [5, 9, 13]) {
    const r = await redeemed(w, { from });
    ids.push((await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub(from === 5 ? 'incorrect_reward' : 'reward_not_received') })).case.id);
    w.add(MIN);
  }
  const all = await w.cases.adminList({ actor: asAdmin(C.adminId), query: { gymId: w.g, limit: '2' } });
  assert.equal(all.total, 3);
  assert.equal(all.items.length, 2);
  assert.deepEqual(all.items.map(i => i.id), ids.slice(0, 2), 'oldest first');
  assert.equal((await w.cases.adminList({ actor: asAdmin(C.adminId), query: { gymId: w.g, limit: '2', page: '2' } })).items[0].id, ids[2]);
  const ref = (await caseRow(ids[1])).reference;
  assert.deepEqual((await w.cases.adminList({ actor: asAdmin(C.adminId), query: { q: ref.toLowerCase() } })).items.map(i => i.id), [ids[1]]);
  const a = await decider();
  const c0 = await caseRow(ids[0]);
  await w.cases.assign({ actor: asAdmin(a), caseId: ids[0], body: { assigneeId: 'me', version: c0.version } });
  assert.deepEqual((await w.cases.adminList({ actor: asAdmin(a), query: { assigned: 'me' } })).items.map(i => i.id), [ids[0]]);
  assert.equal((await w.cases.adminList({ actor: asAdmin(a), query: {} })).can.decide, true);
  const c1 = await caseRow(ids[0]);
  await w.cases.decide({ actor: asAdmin(a), caseId: ids[0], body: decision(c1, 'correction_approved', { fault: 'partner' }) });
  assert.equal((await w.cases.adminList({ actor: asAdmin(a), query: { gymId: w.g, status: 'active' } })).total, 2);
  assert.equal((await w.cases.adminList({ actor: asAdmin(a), query: { gymId: w.g, status: 'resolved' } })).total, 1);
  const s = await w.cases.partnerSummary({ query: { gymId: w.g } });
  assert.deepEqual([s.redemptions, s.incorrectRewardComplaints, s.missingRewardComplaints, s.confirmedPartnerFault, s.outstandingCases], [3, 1, 2, 1, 2]);
  assert.match(s.note, /never penalise/);
});

// ── Financial isolation, HTTP and migration ──────────────────────────────────

test('financial isolation: requests, disputes, approvals, rejections and appeals change no money, membership, access, check-in or settlement row', async () => {
  const w = await world({ month: 1 });
  const r2 = await redeemed(w, { from: 10 });
  const r = await redeemed(w, { from: 14 });
  const before1 = await money();
  const p = await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r.reference, body: sub('wrong_member') });
  let c = await caseRow(p.case.id);
  await w.cases.decide({ actor: asAdmin(await decider()), caseId: c.id, body: decision(c, 'correction_approved') });
  const m = await w.cases.memberDispute({ actor: asMember(r2.u), reference: r2.reference, body: sub('reward_not_received') });
  c = await caseRow(m.case.id);
  await w.cases.decide({ actor: asAdmin(await decider()), caseId: c.id, body: decision(c, 'correction_rejected', { fault: 'none' }) });
  await w.cases.memberAppeal({ actor: asMember(r2.u), caseId: c.id, body: { explanation: 'Appealing with more evidence', idempotencyKey: uid('ap') } });
  await w.cases.slaRun({});
  assert.deepEqual(await money(), before1);
});

test('HTTP: member, partner and FitFlex routes end to end; the decision re-checks the database, not the token', async () => {
  const w = await world({ month: 2 });
  const r = await redeemed(w, { from: 20 });
  const mem = { sub: r.u, userType: 'member' };
  const staff = { sub: w.staff, userType: 'gym_staff', gymIds: [w.g], aclPermissions: ['loyalty_redeem'] };
  // The routes run on the real clock: this 2025 redemption is long past the partner window and the 30-day member window.
  const pr = await hit('post', `/owner/loyalty/gyms/${w.g}/redemptions/${r.reference}/correction-request`, staff, sub('confirmed_by_mistake'));
  assert.deepEqual([pr.status, pr.body.error], [409, 'correction_window_closed']);
  const dm = await hit('post', `/me/loyalty/redemptions/${r.reference}/dispute`, mem, sub('reward_not_received'));
  assert.equal(dm.status, 201, JSON.stringify(dm.body));
  assert.equal(dm.body.case.status, 'in_review', 'late → escalated inside FitFlex, shown to the member as in review');
  assert.equal((await hit('get', '/me/loyalty/redemption-cases', mem)).body.cases.length, 1);
  assert.equal((await hit('get', `/owner/loyalty/gyms/${w.g}/redemption-cases`, staff)).body.cases.length, 0, 'the partner is not a party yet');
  const v0 = (await caseRow(dm.body.case.id)).version;
  const ask = await hit('post', `/admin/loyalty/redemption-cases/${dm.body.case.id}/request-information`, C.admin, { from: 'partner', message: 'Who handed this reward over?', version: v0 });
  assert.equal(ask.status, 200, JSON.stringify(ask.body));
  const seen = await hit('get', `/owner/loyalty/gyms/${w.g}/redemption-cases`, staff);
  assert.deepEqual([seen.body.cases.length, seen.body.cases[0].status, seen.body.cases[0].submissions.length], [1, 'information_needed', 0]);
  const info = await hit('post', `/owner/loyalty/gyms/${w.g}/redemption-cases/${dm.body.case.id}/information`, staff, { explanation: 'Juma at the desk; no towel in stock', idempotencyKey: uid('inf') });
  assert.equal(info.status, 200, JSON.stringify(info.body));
  assert.equal((await hit('get', '/admin/loyalty/redemption-cases', mem)).status, 403);
  const tokenOnly = await user('admin', { portalUser: true, aclPermissions: ['loyalty'] });
  const claimsScope = { sub: tokenOnly, userType: 'admin', portalUser: true, aclPermissions: ['loyalty', K.DECIDE_SCOPE] };
  const q = await hit('get', `/admin/loyalty/redemption-cases?gymId=${w.g}`, claimsScope);
  assert.equal(q.status, 200);
  const id = q.body.items[0].id;
  const c = await caseRow(id);
  const refused = await hit('post', `/admin/loyalty/redemption-cases/${id}/decide`, claimsScope, decision(c, 'correction_approved'));
  assert.deepEqual([refused.status, refused.body.error], [403, 'acl_forbidden'], 'a scope in the token alone is not enough');
  const real = await decider();
  const ok = await hit('post', `/admin/loyalty/redemption-cases/${id}/decide`, { sub: real, userType: 'admin', portalUser: true, aclPermissions: ['loyalty', K.DECIDE_SCOPE] }, decision(c, 'correction_approved'));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.case.outcome, 'correction_approved');
  const sum = await hit('get', `/admin/loyalty/redemption-case-summary?gymId=${w.g}`, C.admin);
  assert.equal(sum.status, 200);
});

test('migration: down fails closed while case data exists; on empty case tables it rolls back and re-applies (rolled back)', async () => {
  const ROLLBACK = new Error('rollback');
  const inRollback = async fn => { try { await db.transaction(async (trx) => { await fn(trx); throw ROLLBACK; }); } catch (e) { if (e !== ROLLBACK) throw e; } };
  await inRollback(async (trx) => { await assert.rejects(m6b.down(trx), /fails closed/); });
  await inRollback(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    for (const t of ['LoyaltyRedemptionCaseAction', 'LoyaltyRedemptionCaseNote', 'LoyaltyRedemptionCaseSubmission']) await trx(t).del();
    await trx('LoyaltyRedemptionCorrection').update({ caseId: null });
    await trx('LoyaltyRedemptionCase').where({ kind: 'appeal' }).del();
    await trx('LoyaltyRedemptionCase').del();
    await trx('LoyaltyEvent').where({ entityType: 'case' }).del();
    await trx.raw('SET LOCAL session_replication_role = origin');
    await m6b.down(trx);
    assert.equal(await trx.schema.hasTable('LoyaltyRedemptionCase'), false);
    assert.equal(await trx.schema.hasColumn('LoyaltyRedemptionCorrection', 'caseId'), false);
    await m6b.up(trx);
    assert.equal(await trx.schema.hasTable('LoyaltyRedemptionCaseAction'), true);
  });
});

// ── A4 (founder, 2026-12-21): escalation never clears an outstanding information request ─────────────

test('A4 manual escalation keeps the member request; the member still sees and answers it; the case stays escalated', async () => {
  const w = await world({ month: 1 });
  const r = await redeemed(w, { from: 10 });
  const m = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('partial_fulfilment', 'Only part of the reward was given') });
  let c = await caseRow(m.case.id);
  await w.cases.requestInformation({ actor: asAdmin(C.adminId), caseId: c.id, body: { from: 'member', message: 'Which staff member served you?', version: c.version } });
  c = await caseRow(c.id);
  const asked = { at: +new Date(c.infoRequestedAt), by: c.infoRequestedBy };
  const esc = await w.cases.escalate({ actor: asAdmin(C.adminId), caseId: c.id, body: { reason: 'Needs a supervisor', version: c.version } });
  assert.equal(esc.case.status, 'escalated', JSON.stringify(esc));
  c = await caseRow(c.id);
  assert.deepEqual([c.status, c.infoRequestedFrom, +new Date(c.infoRequestedAt), c.infoRequestedBy], ['escalated', 'member', asked.at, asked.by], 'request, time and requester kept');
  assert.equal(esc.case.infoRequestedFrom, 'member');
  const mv = (await w.cases.myCase({ actor: asMember(r.u), caseId: c.id })).case;
  assert.deepEqual([mv.status, mv.informationRequest?.message], ['information_needed', 'Which staff member served you?']);
  const waiting = await w.cases.adminList({ actor: asAdmin(C.adminId), query: { status: 'awaiting_information', gymId: w.g } });
  assert.ok(waiting.items.some(i => i.id === c.id), 'the "waiting for information" queue includes it');
  const ans = await w.cases.memberInformation({ actor: asMember(r.u), caseId: c.id, body: { explanation: 'The man at the front desk', idempotencyKey: uid('inf') } });
  assert.ok(ans.case, JSON.stringify(ans));
  c = await caseRow(c.id);
  assert.deepEqual([c.status, c.infoRequestedFrom, c.infoRequestedBy], ['escalated', null, null], 'answered; escalation stays');
  assert.equal((await db('LoyaltyRedemptionCaseSubmission').where({ caseId: c.id, kind: 'information', source: 'member' })).length, 1, 'answer kept as evidence');
});

test('A4 automated (SLA) escalation and senior review keep a partner request; the partner answers afterwards; only one party is asked at a time', async () => {
  const w = await world({ month: 2 });
  const r = await redeemed(w, { from: 10 });
  const p = await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r.reference, body: sub('technical_problem') });
  await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('reward_not_received', 'I never got the shake') });
  let c = await caseRow(p.case.id);
  await w.cases.requestInformation({ actor: asAdmin(C.adminId), caseId: c.id, body: { from: 'partner', message: 'Please share the till slip number', version: c.version } });
  c = await caseRow(c.id);
  assert.equal((await w.cases.requestInformation({ actor: asAdmin(C.adminId), caseId: c.id, body: { from: 'member', message: 'And from the member too please', version: c.version } })).error, 'information_request_open');
  w.add(3 * DAY + MIN);
  assert.ok((await w.cases.slaRun({})).escalated.includes(c.id));
  c = await caseRow(c.id);
  assert.deepEqual([c.status, c.infoRequestedFrom], ['escalated', 'partner'], 'automated escalation keeps it');
  w.add(11 * DAY);
  assert.ok((await w.cases.slaRun({})).seniorReview.includes(c.id));
  c = await caseRow(c.id);
  assert.deepEqual([c.status, c.infoRequestedFrom, !!c.seniorReviewRequiredAt], ['escalated', 'partner', true], 'senior review keeps it');
  const pv = (await w.cases.partnerCase({ actor: asPerson(w.staff), gymId: w.g, caseId: c.id })).case;
  assert.deepEqual([pv.status, pv.informationRequest?.message], ['information_needed', 'Please share the till slip number']);
  const mv = (await w.cases.myCase({ actor: asMember(r.u), caseId: c.id })).case;
  assert.deepEqual([mv.status, mv.informationRequest], ['in_review', null], 'the member is not asked');
  assert.equal((await w.cases.memberInformation({ actor: asMember(r.u), caseId: c.id, body: { explanation: 'Unasked answer', idempotencyKey: uid('inf') } })).error, 'information_not_requested');
  const ans = await w.cases.partnerInformation({ actor: asPerson(w.staff), gymId: w.g, caseId: c.id, body: { explanation: 'Till slip 4471', idempotencyKey: uid('inf') } });
  assert.ok(ans.case, JSON.stringify(ans));
  c = await caseRow(c.id);
  assert.deepEqual([c.status, c.infoRequestedFrom], ['escalated', null]);
  // Now the member may be asked; a decision closes an unanswered request and records it.
  await w.cases.requestInformation({ actor: asAdmin(C.adminId), caseId: c.id, body: { from: 'member', message: 'What time did you arrive?', version: c.version } });
  c = await caseRow(c.id);
  assert.deepEqual([c.status, c.infoRequestedFrom], ['escalated', 'member'], 'asking during escalation does not de-escalate');
  const done = await w.cases.decide({ actor: asAdmin(await decider()), caseId: c.id, body: decision(c, 'correction_rejected', { fault: 'none' }) });
  assert.equal(done.case.status, 'resolved', JSON.stringify(done));
  const rec = await db('LoyaltyRedemptionCaseAction').where({ caseId: c.id, action: 'decided' }).first('data');
  assert.equal(rec.data.closedInformationRequest, 'member');
  assert.equal((await caseRow(c.id)).infoRequestedFrom, null);
});

// ── A5 (founder, 2026-12-21): appeals when both a member and a partner filed ─────────────

async function bothParties(w) {
  const r = await redeemed(w, { from: 10 });
  const p = await w.cases.partnerRequest({ actor: asPerson(w.staff), gymId: w.g, reference: r.reference, body: sub('technical_problem', 'The tablet froze at confirm') });
  const m = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('reward_not_received', 'Nothing was handed over') });
  assert.equal(m.case.id, p.case.id, 'one case, two submissions');
  const first = await decider();
  const c = await caseRow(p.case.id);
  await w.cases.decide({ actor: asAdmin(first), caseId: c.id, body: decision(c, 'correction_rejected', { fault: 'none' }) });
  return { r, orig: c.id, first };
}
const appealBody = (t = 'I have new evidence for the review team') => ({ explanation: t, idempotencyKey: uid('ap') });

test('A5 both parties appeal one decision: one investigation, separate evidence, one appeal each, one restoration', async () => {
  const w = await world({ month: 3 });
  const { r, orig, first } = await bothParties(w);
  const ma = await w.cases.memberAppeal({ actor: asMember(r.u), caseId: orig, body: appealBody('Member: the desk log shows no handover') });
  assert.equal(ma.case.kind, 'appeal', JSON.stringify(ma));
  const pv0 = (await w.cases.partnerCase({ actor: asPerson(w.staff), gymId: w.g, caseId: orig })).case;
  assert.deepEqual([pv0.appeal.allowed, pv0.appeal.joinCaseId], [true, ma.case.id], 'the partner keeps its opportunity and would join');
  const pa = await w.cases.partnerAppeal({ actor: asPerson(w.staff), gymId: w.g, caseId: orig, body: appealBody('Partner: the system crashed mid-confirm') });
  assert.equal(pa.case.id, ma.case.id, 'joins the active appeal: one coordinated investigation');
  assert.equal((await db('LoyaltyRedemptionCase').where({ appealOfCaseId: orig })).length, 1);
  const subs = await db('LoyaltyRedemptionCaseSubmission').where({ caseId: ma.case.id, kind: 'appeal' }).orderBy('at');
  assert.deepEqual(subs.map(s => s.source), ['member', 'partner'], 'independent evidence per party');
  const mv = (await w.cases.myCase({ actor: asMember(r.u), caseId: ma.case.id })).case;
  assert.ok(mv.submissions.every(s => !/Partner:/.test(s.explanation)), 'the member never sees partner evidence');
  const pv = (await w.cases.partnerCase({ actor: asPerson(w.staff), gymId: w.g, caseId: ma.case.id })).case;
  assert.ok(pv.submissions.every(s => !/Member:/.test(s.explanation)), 'the partner never sees member evidence');
  assert.equal((await w.cases.memberAppeal({ actor: asMember(r.u), caseId: orig, body: appealBody() })).error, 'appeal_exists', 'one appeal per party');
  assert.equal((await w.cases.partnerAppeal({ actor: asPerson(w.staff), gymId: w.g, caseId: orig, body: appealBody() })).error, 'appeal_exists');
  assert.equal((await w.cases.adminAppeal({ actor: asAdmin(C.adminId), caseId: orig, body: appealBody('Exceptional while one is open') })).error, 'appeal_exists');
  let a = await caseRow(ma.case.id);
  assert.equal((await w.cases.decide({ actor: asAdmin(first), caseId: a.id, body: decision(a, 'appeal_approved') })).rule, 'independent_reviewer');
  const done = await w.cases.decide({ actor: asAdmin(await decider()), caseId: a.id, body: decision(a, 'appeal_approved', { fault: 'partner' }) });
  assert.equal(done.case.outcome, 'appeal_approved', JSON.stringify(done));
  assert.equal((await reward(r.rewardId)).status, 'issued');
  assert.equal((await caseRow(orig)).outcome, 'correction_rejected', 'original decision preserved');
  assert.equal((await db('LoyaltyRedemptionCorrection').where({ rewardId: r.rewardId })).length, 1, 'restored once');
  const notices = await db('LoyaltyRedemptionCaseAction').where({ caseId: a.id, action: 'decided' });
  assert.equal(notices.length, 1);
  const after = (await w.cases.myCase({ actor: asMember(r.u), caseId: orig })).case.appeal;
  assert.deepEqual([after.allowed, after.reason], [false, 'already_restored']);
  assert.equal((await w.cases.adminAppeal({ actor: asAdmin(C.adminId), caseId: orig, body: appealBody('Exceptional after restore') })).error, 'appeal_not_allowed', 'no duplicate restoration');
});

test('A5 after a rejected appeal, the party that has not appealed may still appeal in its window; a new independent reviewer decides', async () => {
  const w = await world({ month: 4 });
  const { r, orig, first } = await bothParties(w);
  const ma = await w.cases.memberAppeal({ actor: asMember(r.u), caseId: orig, body: appealBody('Member appeal text here') });
  let a = await caseRow(ma.case.id);
  const second = await decider();
  await w.cases.decide({ actor: asAdmin(second), caseId: a.id, body: decision(a, 'appeal_rejected', { fault: 'none' }) });
  assert.equal((await w.cases.memberAppeal({ actor: asMember(r.u), caseId: orig, body: appealBody() })).error, 'appeal_exists', 'the member has used theirs');
  w.add(3 * DAY);
  const pa = await w.cases.partnerAppeal({ actor: asPerson(w.staff), gymId: w.g, caseId: orig, body: appealBody('Partner appeal with logs') });
  assert.ok(pa.case && pa.case.id !== ma.case.id, JSON.stringify(pa));
  const b = await caseRow(pa.case.id);
  for (const who of [first, second]) {
    assert.equal((await w.cases.decide({ actor: asAdmin(who), caseId: b.id, body: decision(b, 'appeal_approved') })).rule, 'independent_reviewer', 'neither earlier decider may review');
  }
  const ok = await w.cases.decide({ actor: asAdmin(await decider()), caseId: b.id, body: decision(b, 'appeal_approved', { fault: 'partner' }) });
  assert.equal(ok.case.outcome, 'appeal_approved', JSON.stringify(ok));
  assert.equal((await reward(r.rewardId)).status, 'issued');
  assert.deepEqual((await db('LoyaltyRedemptionCase').where({ appealOfCaseId: orig }).orderBy('openedAt')).map(x => x.outcome), ['appeal_rejected', 'appeal_approved'], 'history kept');
  const av = await fresh(w, orig);
  assert.deepEqual(av.appeals.map(x => x.outcome), ['appeal_rejected', 'appeal_approved'], 'admin sees every appeal');
  assert.equal(av.appeal.outcome, 'appeal_approved', 'latest');
  assert.equal(av.canOpenExceptionalAppeal, false, 'restored: nothing left to appeal');
  // The 7-day window is from the ORIGINAL decision.
  const w2 = await world({ month: 5 });
  const s2 = await bothParties(w2);
  const m2 = await w2.cases.memberAppeal({ actor: asMember(s2.r.u), caseId: s2.orig, body: appealBody() });
  const a2 = await caseRow(m2.case.id);
  await w2.cases.decide({ actor: asAdmin(await decider()), caseId: a2.id, body: decision(a2, 'appeal_rejected', { fault: 'none' }) });
  w2.add(7 * DAY + MIN);
  assert.equal((await w2.cases.partnerAppeal({ actor: asPerson(w2.staff), gymId: w2.g, caseId: s2.orig, body: appealBody() })).error, 'appeal_window_closed');
});

// ── D-R60 (founder, 2026-12-21): automated SLA monitoring, prepared but not registered ─────────────

test('D-R60 jobs: each independently switched (off by default) and scheduled; prepared, not registered; never decides', async () => {
  const { buildLoyaltyCaseSlaJobs, SLA_JOB_SPECS } = await import('../src/jobs/loyalty-case-sla-jobs-core.mjs');
  const w = await world({ month: 6 });
  const r = await redeemed(w, { from: 10 });
  const m = await w.cases.memberDispute({ actor: asMember(r.u), reference: r.reference, body: sub('reward_not_received') });
  let c = await caseRow(m.case.id);
  await w.cases.requestInformation({ actor: asAdmin(C.adminId), caseId: c.id, body: { from: 'member', message: 'Which day were you at the desk?', version: c.version } });
  const env = {};
  const jobs = buildLoyaltyCaseSlaJobs({ cases: w.cases, env, log: { log() {} } });
  assert.deepEqual(Object.values(jobs).map(j => j.rule), ['*/30 * * * *', '0 6 * * *', '30 5 * * *'], 'the proposed intervals');
  assert.equal(buildLoyaltyCaseSlaJobs({ cases: w.cases, env: { LOYALTY_CASE_SLA_ESCALATION_RULE: '*/10 * * * *', LOYALTY_CASE_SLA_INFO_FOLLOWUP_RULE: 'nonsense' } }).loyaltyCaseEscalationMonitor.rule, '*/10 * * * *');
  assert.equal(buildLoyaltyCaseSlaJobs({ cases: w.cases, env: { LOYALTY_CASE_SLA_INFO_FOLLOWUP_RULE: 'nonsense' } }).loyaltyCaseInfoFollowUp.rule, '0 6 * * *', 'malformed → default');
  // Not registered: nothing under functions/ exports these jobs.
  const fs = await import('node:fs');
  for (const f of fs.readdirSync(path.join(root, 'functions'))) {
    const src = fs.readFileSync(path.join(root, 'functions', f), 'utf8');
    assert.ok(!/loyalty-case-sla-jobs/.test(src), `${f} must not register the SLA jobs`);
  }
  w.add(15 * DAY);
  for (const j of Object.values(jobs)) assert.equal((await j.onJob()).skipped, 'switched_off');
  c = await caseRow(c.id);
  assert.deepEqual([c.status, c.seniorReviewRequiredAt, (await db('LoyaltyRedemptionCaseAction').where({ caseId: c.id, action: 'information_reminded' })).length], ['awaiting_information', null, 0], 'switched off: nothing happens');
  // Each switch on its own does only its own check.
  env.LOYALTY_CASE_SLA_INFO_FOLLOWUP_JOB = 'true';
  const f1 = await jobs.loyaltyCaseInfoFollowUp.onJob();
  assert.deepEqual([f1.informationReminded, f1.escalated, f1.seniorReview], [[c.id], [], []]);
  assert.equal((await jobs.loyaltyCaseInfoFollowUp.onJob()).informationReminded.length, 0, 'once a day');
  c = await caseRow(c.id);
  assert.deepEqual([c.status, c.infoRequestedFrom], ['awaiting_information', 'member'], 'the reminder changes nothing on the case');
  const prepared = await db('LoyaltyEvent').where({ entityId: c.id }).whereRaw(`data->'notification'->>'kind' = 'case_information_reminder'`);
  assert.equal(prepared.length, 1, 'one reminder prepared for M9, not delivered');
  assert.equal(prepared[0].data.delivered, false);
  env.LOYALTY_CASE_SLA_ESCALATION_JOB = 'true';
  const e1 = await jobs.loyaltyCaseEscalationMonitor.onJob();
  assert.deepEqual([e1.escalated, e1.seniorReview], [[c.id], []]);
  const told = await db('LoyaltyEvent').where({ entityId: c.id }).whereRaw(`data->'notification'->>'kind' = 'case_escalated'`);
  assert.deepEqual(told.map(x => x.data.notification.audience), ['member'], 'the member is told (wording D-R61); never delivered here');
  c = await caseRow(c.id);
  assert.deepEqual([c.status, c.infoRequestedFrom, c.seniorReviewRequiredAt], ['escalated', 'member', null], 'escalated; request kept; senior review is the other job');
  env.LOYALTY_CASE_SLA_SENIOR_REVIEW_JOB = 'true';
  assert.deepEqual((await jobs.loyaltyCaseSeniorReviewMonitor.onJob()).seniorReview, [c.id]);
  for (const j of Object.values(jobs)) {
    const again = await j.onJob();
    assert.equal(again.escalated.length + again.seniorReview.length + again.informationReminded.length, 0, 'idempotent');
  }
  w.add(DAY);
  assert.deepEqual((await jobs.loyaltyCaseInfoFollowUp.onJob()).informationReminded, [c.id], 'next day: one more reminder');
  c = await caseRow(c.id);
  assert.deepEqual([c.status, c.outcome, (await reward(r.rewardId)).status], ['escalated', null, 'redeemed'], 'never decides, restores or reverses');
  // An answered request is never followed up; the case module switched off makes every job a no-op.
  await w.cases.memberInformation({ actor: asMember(r.u), caseId: c.id, body: { explanation: 'Tuesday morning', idempotencyKey: uid('inf') } });
  w.add(DAY);
  assert.equal((await jobs.loyaltyCaseInfoFollowUp.onJob()).informationReminded.length, 0);
  off('LOYALTY_REDEMPTION_CORRECTIONS');
  try { assert.equal((await jobs.loyaltyCaseEscalationMonitor.onJob()).skipped, 'feature_disabled'); } finally { flagsOn(); }
  assert.equal(SLA_JOB_SPECS.length, 3);
});

test('D-R59 readiness: counts independent active deciders (no partner role), needs two, names nobody', async () => {
  const w = await world({ month: 7 });
  const base = (await w.cases.adminList({ actor: asAdmin(C.adminId), query: {} })).deciders;
  assert.equal(base.required, 2);
  const a = await decider();
  const linked = await user('admin', { portalUser: true, aclPermissions: ['loyalty', K.DECIDE_SCOPE], gymId: w.g });
  const suspended = await user('admin', { portalUser: true, aclPermissions: ['loyalty', K.DECIDE_SCOPE], accountStatus: 'suspended' });
  const plainAdmin = await user('admin', { portalUser: true, aclPermissions: ['loyalty'] });
  const now1 = (await w.cases.adminList({ actor: asAdmin(C.adminId), query: {} })).deciders;
  assert.equal(now1.count, base.count + 1, 'gym-linked, suspended and scope-less admins do not count');
  assert.deepEqual(Object.keys(now1).sort(), ['count', 'ready', 'required'], 'no names or IDs');
  await decider();
  const now2 = (await w.cases.adminList({ actor: asAdmin(C.adminId), query: {} })).deciders;
  assert.equal(now2.count, base.count + 2);
  assert.equal(now2.ready, now2.count >= 2);
  void a; void linked; void suspended; void plainAdmin;
});

test('D-R61 customer messages: nine situations in English and Swahili, customer-safe placeholders only', async () => {
  const M = await import('../src/shared/loyalty-case-messages.mjs');
  const required = ['acknowledgement', 'information_request', 'escalation', 'resolution', 'correction_approved', 'reward_restored', 'rejection', 'appeal_available', 'appeal_resolution'];
  for (const k of required) assert.ok(M.CASE_MESSAGES[k], k);
  for (const [k, { en, sw }] of Object.entries(M.CASE_MESSAGES)) {
    assert.ok(en && sw && en !== sw, k);
    assert.doesNotMatch(sw, /\[SW|pending/i, k);
    const holes = t => [...t.matchAll(/\{(\w+)\}/g)].map(x => x[1]).sort();
    assert.deepEqual(holes(sw), holes(en), `${k}: same placeholders`);
    for (const h of holes(en)) assert.ok(M.CASE_MESSAGE_PLACEHOLDERS.includes(h), `${k}: {${h}} is not customer-safe`);
    assert.doesNotMatch(en, /note|fault|reason|admin|decided by/i, `${k}: no internal wording`);
  }
  assert.deepEqual(M.caseMessagesFor({ kind: 'case_decided', outcome: 'redemption_stands', appealOpen: true }), ['rejection', 'appeal_available']);
  assert.deepEqual(M.caseMessagesFor({ kind: 'case_decided', outcome: 'reward_restored' }), ['correction_approved', 'reward_restored']);
  assert.deepEqual(M.caseMessagesFor({ kind: 'case_decided', caseKind: 'appeal', outcome: 'reward_restored' }), ['appeal_resolution', 'reward_restored']);
  assert.equal(M.renderCaseMessage('reward_restored', 'sw', { reward: 'Taulo ya gym', gym: 'Gym ya Majaribio', date: '10 Feb 2027', note: 'internal' }),
    'Zawadi yako Taulo ya gym katika Gym ya Majaribio inapatikana tena. Unaweza kuitumia hadi 10 Feb 2027.');
  assert.match(M.renderCaseMessage('acknowledgement', 'en', {}), /reward — at —/, 'missing values never leak anything');
  // Every notice kind the service prepares has wording.
  const src = (await import('node:fs')).readFileSync(path.join(root, 'src/services/loyalty-redemption-case-service.mjs'), 'utf8');
  for (const [, kind] of src.matchAll(/kind: '(case_[a-z_]+|appeal_[a-z_]+)'/g)) assert.notDeepEqual(M.caseMessagesFor({ kind }), ['resolution'], `${kind} has its own message`);
});
