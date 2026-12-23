// FitFlex Rewards (Loyalty) · M7-1E-1 — controlled enrolment closure (D-R104, D-R105, D-R107, D-R108, D-R109).
// Real services and routes on the isolated CI database, synthetic gyms, people and visits only. One fake clock drives the
// services; campaigns sit a day in the future so the HTTP routes (real clock) see them running too.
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
import { createLoyaltyReconcileService } from '../src/services/loyalty-reconcile-service.mjs';
import { createLoyaltyRedemptionService } from '../src/services/loyalty-redemption-service.mjs';
import { openItem } from '../src/services/loyalty-items.mjs';
import * as R from '../src/shared/loyalty-rules.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty M7-1E specs run only with FITFLEX_USE_CI_DB=1');
assert.match((await db.raw('select current_database() as n')).rows[0].n, /ci/, 'refusing to run outside an isolated CI database');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const express = createRequire(path.join(root, 'package.json'))('express');
const m71e1 = require('../db/migrations/20270428090000-loyalty-campaign-enrolment-closure.cjs');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const made = { users: [], gyms: [], checkins: [] };
const C = {};
let server; let base;
const silent = { warn: () => {}, error: () => {} };
const TEST_KEYS = `spec1:${randomBytes(32).toString('hex')}`;
const ALL_ON = ['LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_ENROLMENT', 'LOYALTY_STAMPS', 'LOYALTY_RECONCILIATION', 'LOYALTY_ISSUANCE', 'LOYALTY_REDEEM', 'LOYALTY_WELCOME_CREDITS'];
const flagsOn = (list = ALL_ON) => { for (const f of LOYALTY_FLAGS) delete process.env[f]; for (const f of list) process.env[f] = 'true'; };
const bi = en => ({ en, sw: `[SW-PENDING] ${en}` });
const CLOSE = { reasonCategory: 'reward_supply_ending', reason: 'Towel supplier stops next month', confirm: true };

async function gym() {
  const id = uid('gym_ly7e');
  await db('Gym').insert({ id, name: `Loyalty M7-1E Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories: ['direct'], version: 1, updatedBy: 'spec_admin', reason: 'spec gym (synthetic)' });
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'enablement', entityId: id, gymId: id, toState: 'enabled', actorId: 'spec_admin', actorRole: 'admin',
    data: JSON.stringify({ stampsEnabled: true, allowedCategories: ['direct'] }), at: new Date('2024-01-01T00:00:00Z') });
  return id;
}
async function user(userType, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName: `Loyalty M7-1E ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function visit(memberId, gymId, at, { status = 'valid' } = {}) {
  const id = uid('chk');
  await db('Checkin').insert({ id, memberId, gymId, timestamp: at, method: 'gym_scanned', subscriptionType: 'direct_sub', gymTier: 'standard', creditsDeductedTzs: 0,
    visitConsumed: true, status, statusReason: status === 'valid' ? null : 'spec (synthetic)', source: 'member_qr_by_staff', businessDate: R.eatDay(at) });
  made.checkins.push(id);
  return id;
}
const setCheckin = (id, status) => db('Checkin').where({ id }).update({ status, statusReason: 'spec (synthetic)',
  ...(status === 'voided' ? { voidedAt: new Date(), voidedBy: 'spec_admin', voidReason: 'spec (synthetic)' } : {}) });
async function hit(method, url, claims, body) {
  const h = { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) };
  const res = await fetch(`${base}${url}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
async function moneyCounts() {
  const { rows } = await db.raw(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
    AND table_name ~* '(checkin|subscription|payment|payout|settlement|invoice|benefitconsumption|passpurchase|wallet|clawback|statement)' ORDER BY 1`);
  const out = {};
  for (const { table_name: t } of rows) out[t] = Number((await db(t).count({ n: '*' }).first()).n);
  return out;
}

/**
 * A running synthetic campaign: day 0 starts tomorrow (EAT), the last earning day is day `days - 1`. Services share one
 * fake clock. → helpers incl. at(day, hour, minute) in EAT, member(), join(), stamp().
 */
async function world({ stampsRequired = 3, inventoryTotal = 20, welcomeCredits = 0, days = 20 } = {}) {
  const g = await gym();
  const ownerId = await user('gym_operator', { gymIds: [g] });
  const owner = { id: ownerId, role: 'owner', gymIds: [g] };
  const managerId = await user('gym_staff', { gymIds: [g], aclPermissions: ['loyalty_manage'] });
  const staffId = await user('gym_staff', { gymIds: [g], aclPermissions: ['loyalty_redeem'] });
  const startDay = R.eatDay(new Date(Date.now() + DAY));
  const T0 = R.eatDayBounds(startDay).start;
  const lastDay = R.eatDay(new Date(+T0 + (days - 1) * DAY + 12 * HOUR));
  let now = new Date();
  const clock = () => now;
  const svc = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const enrol = createLoyaltyEnrolmentService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const red = createLoyaltyRedemptionService({ db, flags: loyaltyFlags, now: clock, log: silent });
  const stamps = createLoyaltyStampService({ db, flags: loyaltyFlags, now: clock, log: silent });
  const rec = createLoyaltyReconcileService({ db, stamps, flags: loyaltyFlags, now: clock, log: silent, options: { batchSize: 5 } });
  const life = createLoyaltyLifecycleService({ db, gymGate, flags: loyaltyFlags, now: clock, reconciler: rec });
  let c = (await svc.createDraft({ actor: owner, gymId: g, body: {
    name: bi('Visit 3 times'), description: bi('A stamp per visit'), rewardName: bi('Gym towel'), rewardDescription: bi('One towel'), terms: bi('One reward per member.'),
    stampsRequired, rewardValidityDays: 30, inventoryTotal, estimatedCostTzs: 15000, startsAt: startDay, endsAt: lastDay, welcomeCredits, passWindowDays: 30 } })).campaign;
  assert.ok(c, 'draft created');
  c = (await svc.submit({ actor: owner, gymId: g, campaignId: c.id, body: { version: c.version } })).campaign;
  c = (await svc.approve({ actor: { id: C.adminId, role: 'admin' }, campaignId: c.id, body: { version: c.version } })).campaign;
  assert.ok(c, 'approved');
  now = new Date(+T0 + 60_000);
  process.env.LOYALTY_LIFECYCLE = 'true';
  await life.run();
  delete process.env.LOYALTY_LIFECYCLE;
  c = await db('LoyaltyCampaign').where({ id: c.id }).first();
  assert.equal(c.status, 'active');
  const termsId = (await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first()).id;
  const at = (d, h = 9, m = 0) => new Date(+T0 + d * DAY + h * HOUR + m * 60_000);
  const end = R.eatDayBounds(lastDay).end;
  const w = { g, c, termsId, owner, ownerId, managerId, staffId, svc, enrol, red, stamps, rec, life, at, end, T0, startDay, lastDay,
    set: d => { now = new Date(d); }, now: () => now };
  w.claims = {
    owner: { sub: ownerId, userType: 'gym_operator', gymIds: [g] },
    manager: { sub: managerId, userType: 'gym_staff', gymIds: [g], aclPermissions: ['loyalty_manage'] },
    redeemer: { sub: staffId, userType: 'gym_staff', gymIds: [g], aclPermissions: ['loyalty_redeem'] },
  };
  w.manager = { id: managerId, role: 'manager', gymIds: [g] };
  w.member = async () => {
    const u = await user('member');
    await db('Subscription').insert({ id: uid('sub'), memberId: u, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: new Date(+T0 - 5 * DAY), cycleStartedAt: new Date(+T0 - 5 * DAY),
      renewsAt: new Date(+end + 30 * DAY), expiresAt: new Date(+end + 30 * DAY), homeGymId: g, createdAt: new Date(+T0 - 5 * DAY) });
    return u;
  };
  w.join = async (u, when) => {
    if (when) w.set(when);
    return w.enrol.enrol({ actor: { id: u, role: 'member' }, campaignId: c.id, body: { termsId, acceptTerms: true, consentVersion: R.LOYALTY_CONSENT_VERSION, idempotencyKey: uid('join') } });
  };
  w.joined = async (u, when) => { const r = await w.join(u, when); assert.ok(r.enrolment, JSON.stringify(r)); return r.enrolment.enrolmentId; };
  w.stamp = async (u, when) => { const id = await visit(u, g, when); w.set(new Date(+when + 60_000)); await w.stamps.syncCheckin(id); return id; };
  w.close = async (actor = owner, extra = {}) => {
    const p = await svc.closurePreview({ actor, gymId: g, campaignId: c.id });
    const cur = await db('LoyaltyCampaign').where({ id: c.id }).first();
    return svc.closeEnrolment({ actor, gymId: g, campaignId: c.id, body: { version: cur.version, previewCommitted: p.preview?.committed ?? cur.committedCount, ...CLOSE, ...extra } });
  };
  w.row = () => db('LoyaltyCampaign').where({ id: c.id }).first();
  return w;
}
const live = async enrolmentId => Number((await db('LoyaltyStampEntry').where({ enrolmentId }).sum({ n: 'delta' }).first()).n || 0);
const rewardOf = enrolmentId => db('LoyaltyReward').where({ enrolmentId }).first();
const pgErr = async (p) => { try { await p; return null; } catch (e) { return e; } };

before(async () => {
  flagsOn();
  process.env.LOYALTY_CODE_HMAC_KEYS = TEST_KEYS;
  C.platformBefore = await db('LoyaltyEvent').where({ entityType: 'platform' }).pluck('id');
  C.globalBefore = await db('LoyaltyRedemptionInterruption').where({ scope: 'global' }).pluck('id');
  C.switchBefore = await db('LoyaltyEvent').where({ entityType: 'redeem_switch' }).pluck('id');
  C.activation = uid('lev');
  await db('LoyaltyEvent').insert({ id: C.activation, entityType: 'availability', entityId: R.PROGRAMME_ACTIVATION_ID, toState: 'activated', actorId: 'spec_admin', actorRole: 'admin', reason: 'spec',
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
  // Test teardown only: append-only guards bypassed with session_replication_role (isolated CI database).
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    const c = trx('LoyaltyCampaign').whereIn('gymId', made.gyms).select('id');
    const rw = trx('LoyaltyReward').whereIn('gymId', made.gyms).select('id');
    const has = async t => (await trx.raw('SELECT to_regclass(?) AS r', [`"${t}"`])).rows[0].r !== null;
    if (await has('LoyaltyCampaignTermination')) await trx('LoyaltyCampaignTermination').whereIn('campaignId', c).del();
    await trx('LoyaltyCampaignNoticeReceipt').whereIn('noticeId', trx('LoyaltyCampaignNotice').whereIn('gymId', made.gyms).select('id')).del();
    await trx('LoyaltyCampaignNotice').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyCampaignHandover').whereIn('campaignId', c).del();
    await trx('LoyaltyInventoryWarning').whereIn('campaignId', c).del();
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
    await trx('LoyaltyEvent').where({ id: C.activation }).del();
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
  if (server) await new Promise(resolve => server.close(resolve));
  await db.destroy();
});

// ── Rules ────────────────────────────────────────────────────────────────────

test('rules: closure needs a running campaign, an explicit category and explanation; eligibility refuses newcomers and leavers only', () => {
  const c = { status: 'active', endsAt: new Date(Date.now() + DAY), committedCount: 3 };
  assert.equal(R.closureEffects(c).allowed, true);
  assert.equal(R.closureEffects({ ...c, status: 'scheduled' }).refusal, 'use_cancel');
  assert.equal(R.closureEffects({ ...c, enrolmentClosedAt: new Date() }).refusal, 'enrolment_closed');
  assert.equal(R.closureEffects({ ...c, status: 'closing' }).allowed, false);
  assert.deepEqual(R.checkClosureInput({ reasonCategory: 'nope', reason: 'x' }).fields.map(f => f.path), ['reasonCategory', 'reason']);
  assert.ok(R.checkClosureInput({ reasonCategory: 'other', reason: 'Enough members have joined for this season' }).value);
  assert.equal(R.hasMemberCommitments(c), true);
  assert.equal(R.hasMemberCommitments({ ...c, committedCount: 0 }), false);
  assert.equal(R.hasMemberCommitments({ ...c, status: 'scheduled' }), false);
  assert.equal(R.cancellationEffects(c, {}).outcome, 'use_close_enrolment');
  assert.equal(R.cancellationEffects({ ...c, committedCount: 0 }, {}).outcome, 'closing', 'a running campaign with nothing committed keeps the old cancel');
  const b = R.cardBuckets({ required: 3, openCases: 1, openCorrections: 2,
    cards: [{ live: 0 }, { live: 1, welcomeOnly: true }, { live: 1 }, { live: 2 }, { live: 3, completion: 'pending_issuance' }],
    rewards: [{ status: 'issued' }, { status: 'under_review' }, { status: 'redeemed' }] });
  assert.deepEqual(b, { activeEnrolments: 5, zeroProgress: 1, welcomeCreditOnly: 1, partialProgress: 1, nearTarget: 1, completedAwaitingIssue: 1,
    issuedOutstanding: 1, underReview: 1, redeemed: 1, openCases: 1, openCorrections: 2 });
  const closed = { ...c, enrolmentClosedAt: new Date() };
  assert.equal(R.memberCampaignStatus({ campaign: closed, live: 1, required: 3 }).code, 'enrolment_closed');
  assert.equal(R.memberCampaignStatus({ campaign: closed, live: 1, required: 3 }).remainingStamps, 2);
  assert.equal(R.memberCampaignStatus({ campaign: c }), null);
  const elig = facts => R.memberEligibility({ env: { loyalty: true }, enablement: { enabled: true, stampsEnabled: true, allowedCategories: ['direct'] }, gymAllowed: true,
    terms: { eligibleCategories: ['direct'] }, now: new Date(), memberships: [{ type: 'direct_sub', homeGymId: 'g', status: 'active' }], campaign: { ...closed, gymId: 'g', inventoryTotal: 10 }, ...facts });
  assert.equal(elig({}).reason, 'enrolment_closed', 'a newcomer or a member who left is refused');
  assert.equal(elig({ openEnrolment: { id: 'e' } }).reason, 'already_enrolled', 'a member already in keeps their card');
  assert.equal(R.ATTEMPT_OUTCOME_OF.enrolment_closed, 'enrolment_closed');
});

// ── 2, 3, 4, 20: every kind of card is protected; the preview matches what happens ─────────────────────────────────

test('zero-stamp, welcome-credit-only, partial and near-target cards keep earning after closure; newcomers and leavers are refused; the preview matches the outcome', async () => {
  const w = await world({ stampsRequired: 3, welcomeCredits: 1 });
  const [zero, welcome, partial, near, leaver] = [await w.member(), await w.member(), await w.member(), await w.member(), await w.member()];
  // welcome credit: a visit on day 0, joining on day 1 credits it (D-R41/D-R44, flag on)
  await visit(welcome, w.g, w.at(0, 10));
  const eZero = await w.joined(zero, w.at(1, 8)); const eWelcome = await w.joined(welcome, w.at(1, 8));
  const ePartial = await w.joined(partial, w.at(1, 8)); const eNear = await w.joined(near, w.at(1, 8));
  const eLeaver = await w.joined(leaver, w.at(1, 8));
  assert.equal(await live(eWelcome), 1, 'one welcome credit');
  await w.stamp(partial, w.at(2)); await w.stamp(near, w.at(2)); await w.stamp(near, w.at(3));
  // the member who leaves before closure (D-R22 rules unchanged)
  w.set(w.at(3, 12));
  const left = await w.enrol.withdraw({ actor: { id: leaver, role: 'member' }, campaignId: w.c.id, body: { acknowledged: true } });
  assert.ok(!left.error, JSON.stringify(left));
  w.set(w.at(4, 8));
  const pv = (await w.svc.closurePreview({ actor: w.owner, gymId: w.g, campaignId: w.c.id })).preview;
  assert.deepEqual([pv.canClose, pv.outcome, pv.confirmationRequired, pv.reversible], [true, 'enrolment_closed', true, false]);
  assert.deepEqual([pv.cards.activeEnrolments, pv.cards.zeroProgress, pv.cards.welcomeCreditOnly, pv.cards.partialProgress, pv.cards.nearTarget], [4, 1, 1, 1, 1]);
  for (const e of ['zero_progress_cards_protected', 'welcome_credit_cards_protected', 'partial_cards_protected', 'cannot_be_reopened', 'existing_cards_keep_earning_until_end_date']) {
    assert.ok(pv.effects.includes(e), e);
  }
  const before = { committed: (await w.row()).committedCount, rewards: await db('LoyaltyReward').where({ campaignId: w.c.id }).orderBy('id').select('id', 'status') };
  const out = await w.svc.closeEnrolment({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { version: pv.version, previewCommitted: pv.committed, ...CLOSE } });
  assert.ok(out.campaign, JSON.stringify(out));
  assert.deepEqual(out.closure.cards, pv.cards, '20: the preview is exactly what the closure recorded');
  const row = await w.row();
  assert.equal(row.status, 'active', 'still the running, earning campaign (D-R105)');
  assert.ok(row.enrolmentClosedAt);
  assert.deepEqual(row.enrolmentClosePreview.cards, pv.cards, 'the evidence of what the owner saw is stored');
  assert.equal(row.committedCount, before.committed, 'no reservation released or added');
  assert.deepEqual(await db('LoyaltyReward').where({ campaignId: w.c.id }).orderBy('id').select('id', 'status'), before.rewards, 'no reward status changed');
  // every existing card keeps earning
  await w.stamp(zero, w.at(5)); await w.stamp(welcome, w.at(5)); await w.stamp(partial, w.at(5)); await w.stamp(near, w.at(5));
  assert.deepEqual([await live(eZero), await live(eWelcome), await live(ePartial), await live(eNear)], [1, 2, 2, 3]);
  assert.equal((await db('LoyaltyCompletion').where({ enrolmentId: eNear }).first()).status, 'pending_issuance', 'the near-target card completes after closure');
  // newcomers and leavers are refused, and the attempt is recorded
  const newcomer = await w.member();
  const refused = await w.join(newcomer, w.at(5, 12));
  assert.deepEqual([refused.status, refused.error], [409, 'enrolment_closed']);
  const back = await w.join(leaver, w.at(5, 12));
  assert.equal(back.error, 'enrolment_closed', 'a member who left cannot rejoin');
  assert.equal((await db('LoyaltyEnrolmentAttempt').where({ campaignId: w.c.id, outcome: 'enrolment_closed' })).length, 2);
  assert.equal((await rewardOf(eLeaver)).status, 'released', 'the leaver kept the D-R22 outcome from before closure');
  // the member card says so, from stored state (D-R109)
  const card = (await w.enrol.myCards({ userId: partial, campaignId: w.c.id })).cards?.[0] ?? (await w.enrol.myCards({ userId: partial, campaignId: w.c.id })).items?.[0];
  assert.ok(card, 'card found');
  assert.equal(card.situation.code, 'enrolment_closed');
  assert.equal(card.situation.remainingStamps, 1);
  assert.equal(card.situation.earningEndsAt, new Date(row.endsAt).toISOString());
  // partner notice + history + audit
  const notice = await db('LoyaltyCampaignNotice').where({ campaignId: w.c.id, kind: 'enrolment_closed' }).first();
  assert.equal(notice.audience, 'gym');
  assert.ok(await db('AuditLog').where({ action: 'loyalty.campaign_enrolment_closed', target: w.c.id, actor: w.ownerId }).first());
});

// ── 1: enrolment racing closure ──────────────────────────────────────────────

test('enrolment racing closure: every join is either before the closure or refused; never a reservation after it', async () => {
  const w = await world({ inventoryTotal: 50 });
  const people = [];
  for (let i = 0; i < 5; i += 1) people.push(await w.member()); // joins hold a connection and the gym gate takes another: keep under the pool size
  await w.joined(people[0], w.at(1, 8));
  w.set(w.at(1, 9));
  let closed = null;
  const closer = (async () => {
    for (let i = 0; i < 20 && !closed?.campaign; i += 1) {
      closed = await w.close();
      if (closed.error && !['preview_stale', 'version_conflict'].includes(closed.error)) break;
    }
  })();
  const joins = await Promise.all([...people.slice(1).map(u => w.join(u)), closer]);
  assert.ok(closed?.campaign, JSON.stringify(closed));
  const results = joins.slice(0, -1);
  for (const r of results) assert.ok(r.enrolment || r.error === 'enrolment_closed', JSON.stringify(r));
  const row = await w.row();
  const enrolments = await db('LoyaltyEnrolment').where({ campaignId: w.c.id });
  const reserved = await db('LoyaltyReward').where({ campaignId: w.c.id });
  assert.equal(enrolments.length, results.filter(r => r.enrolment).length + 1);
  assert.equal(row.committedCount, reserved.length, 'every reservation counted');
  assert.equal(row.enrolmentClosePreview.committed, reserved.length, 'all reservations existed when the owner closed (nothing joined after)');
  const refusedAttempts = await db('LoyaltyEnrolmentAttempt').where({ campaignId: w.c.id, outcome: 'enrolment_closed' });
  assert.equal(refusedAttempts.length, results.filter(r => r.error === 'enrolment_closed').length);
  // later joins are refused, also for the people who did get in before (already enrolled)
  const late = await w.join(await w.member(), w.at(2));
  assert.equal(late.error, 'enrolment_closed');
});

// ── 5, 6, 7, 10: deadline, late processing, finalisation ─────────────────────────────────────────────────────────────

test('after closure: the 23:55 stamp on the last day counts, 00:15 never does; late processing works; reservations are released only by final reconciliation', async () => {
  const w = await world({ stampsRequired: 2, days: 6 });
  const [a, b, z] = [await w.member(), await w.member(), await w.member()];
  const ea = await w.joined(a, w.at(0, 8)); const eb = await w.joined(b, w.at(0, 8)); const ez = await w.joined(z, w.at(0, 8));
  await w.stamp(a, w.at(1));
  w.set(w.at(2, 8));
  assert.ok((await w.close()).campaign);
  const lastMinute = await visit(a, w.g, w.at(5, 23, 55));       // last earning day, 23:55 EAT
  const afterMidnight = await visit(b, w.g, w.at(6, 0, 15));     // 00:15 EAT the next day
  assert.ok(+w.at(5, 23, 55) < +w.end && +w.at(6, 0, 15) >= +w.end);
  // 6: nothing was processed live; the processor catches up after the deadline (judged at visit time)
  w.set(new Date(+w.end + 30 * 60_000));
  const lateA = await w.stamps.syncCheckin(lastMinute);
  assert.ok(lateA.results.some(r => r.action === 'earn'), JSON.stringify(lateA));
  // 7: the visit after the deadline never earns
  const lateB = await w.stamps.syncCheckin(afterMidnight);
  assert.ok(!lateB.results?.some(r => r.action === 'earn'), JSON.stringify(lateB));
  assert.deepEqual([await live(ea), await live(eb), await live(ez)], [2, 0, 0]);
  assert.equal((await db('LoyaltyCompletion').where({ enrolmentId: ea }).first()).status, 'pending_issuance');
  // 10: still nothing released until the campaign closes and a covering reconciliation finalises it
  assert.deepEqual([(await rewardOf(eb)).status, (await rewardOf(ez)).status], ['reserved', 'reserved']);
  process.env.LOYALTY_LIFECYCLE = 'true';
  w.set(new Date(+w.end + 60 * 60_000));
  const saved = process.env.LOYALTY_RECONCILIATION; delete process.env.LOYALTY_RECONCILIATION;
  await w.life.run();
  process.env.LOYALTY_RECONCILIATION = saved;
  const closing = await w.row();
  assert.deepEqual([closing.status, closing.endReason, new Date(closing.attendanceCutoffAt).toISOString()], ['closing', 'ended', new Date(closing.endsAt).toISOString()],
    'it ends normally at the agreed end date');
  assert.deepEqual([(await rewardOf(eb)).status, (await rewardOf(ez)).status], ['reserved', 'reserved'], 'closing alone releases nothing');
  const released = await pgErr(db('LoyaltyReward').where({ enrolmentId: ez }).update({ status: 'released', releasedAt: new Date(), releaseReason: 'campaign_ended' }));
  assert.match(String(released?.message), /only after the campaign is finalised/, 'the database refuses an early release');
  const fin = await w.life.run();
  assert.ok(fin.finalised.includes(w.c.id), JSON.stringify(fin));
  assert.equal((await w.row()).status, 'completed');
  assert.deepEqual([(await rewardOf(ea)).status, (await rewardOf(eb)).status, (await rewardOf(ez)).status], ['reserved', 'released', 'released'],
    'the completed card keeps its reservation for issuance; unfinished ones are released by finalisation');
  delete process.env.LOYALTY_LIFECYCLE;
});

// ── 8, 9: earned rewards, reviews and corrections ────────────────────────────

test('existing rewards: an issued reward is redeemed after closure; an under-review reward and an open correction case continue untouched', async () => {
  const w = await world({ stampsRequired: 2 });
  const [a, b] = [await w.member(), await w.member()];
  const ea = await w.joined(a, w.at(0, 8)); const eb = await w.joined(b, w.at(0, 8));
  await w.stamp(a, w.at(1)); await w.stamp(a, w.at(2));
  await w.stamp(b, w.at(1)); const bLast = await w.stamp(b, w.at(2));
  assert.equal((await w.red.issueEnrolment(ea)).issued, true);
  assert.equal((await w.red.issueEnrolment(eb)).issued, true);
  // b's reward goes under review: a counted visit is voided after issue (M3/M6 rules)
  await setCheckin(bLast, 'voided'); w.set(w.at(2, 12)); await w.stamps.syncCheckin(bLast);
  assert.equal((await rewardOf(eb)).status, 'under_review');
  const item = await openItem(db, { kind: 'missing_stamp', dedupeKey: uid('spec-item'), campaignId: w.c.id, gymId: w.g, userId: a, openedBy: 'spec' }, w.at(2, 12));
  const reviewsBefore = await db('LoyaltyRewardReview').where({ rewardId: (await rewardOf(eb)).id }).select('id', 'status');
  w.set(w.at(3, 8));
  const pv = (await w.svc.closurePreview({ actor: w.owner, gymId: w.g, campaignId: w.c.id })).preview;
  assert.deepEqual([pv.cards.issuedOutstanding, pv.cards.underReview, pv.cards.openCorrections], [1, 1, 1]);
  assert.ok(pv.effects.includes('earned_rewards_kept') && pv.effects.includes('under_review_rewards_continue_review') && pv.effects.includes('open_cases_continue'));
  assert.ok((await w.close()).campaign);
  assert.equal((await rewardOf(eb)).status, 'under_review', 'the review continues');
  assert.deepEqual(await db('LoyaltyRewardReview').where({ rewardId: (await rewardOf(eb)).id }).select('id', 'status'), reviewsBefore);
  assert.equal((await db('LoyaltyReconcileItem').where({ id: item.id }).first()).status, 'open', 'the correction case stays open');
  // a's issued reward is redeemed normally after closure
  w.set(w.at(4, 10));
  const cred = await w.red.createCredential({ actor: { id: a, role: 'member' }, rewardId: (await rewardOf(ea)).id });
  assert.ok(cred.credential, JSON.stringify(cred));
  const v = await w.red.validate({ actor: { id: w.staffId }, gymId: w.g, body: { token: cred.credential.token } });
  assert.ok(v.validation, JSON.stringify(v));
  const done = await w.red.confirm({ actor: { id: w.staffId }, gymId: w.g, body: { validationId: v.validation.validationId ?? v.validation.id, idempotencyKey: uid('idem') } });
  assert.ok(!done.error, JSON.stringify(done));
  assert.equal((await rewardOf(ea)).status, 'redeemed');
});

// ── 11: no reopening through any route ───────────────────────────────────────

test('a closed campaign cannot be reopened, extended or topped up through any route, by anyone, or in the database', async () => {
  const w = await world({ inventoryTotal: 5 });
  const u = await w.member();
  await w.joined(u, w.at(0, 8));
  // a revision in flight is withdrawn by the closure
  w.set(w.at(1, 8));
  let c = await w.row();
  const rev = await w.svc.createRevision({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { version: c.version, endsAt: R.eatDay(new Date(+w.end + 10 * DAY)) } });
  assert.ok(rev.campaign, JSON.stringify(rev));
  c = await w.row();
  assert.equal((await w.svc.submit({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { version: c.version } })).campaign.openTerms.status, 'pending_approval');
  const closed = await w.close();
  assert.ok(closed.campaign, JSON.stringify(closed));
  assert.equal(closed.campaign.openTerms, null, 'the pending revision was withdrawn');
  c = await w.row();
  const v = { version: c.version };
  const ownerOps = {
    createRevision: () => w.svc.createRevision({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { ...v, endsAt: R.eatDay(new Date(+w.end + 10 * DAY)) } }),
    editDraft: () => w.svc.editDraft({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { ...v, stampsRequired: 2 } }),
    submit: () => w.svc.submit({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: v }),
    increaseInventory: () => w.svc.increaseInventory({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { ...v, inventoryTotal: 9 } }),
    closeAgain: () => w.svc.closeEnrolment({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { ...v, previewCommitted: c.committedCount, ...CLOSE } }),
    cancel: () => w.svc.cancel({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { ...v, reason: 'Stop it now please' } }),
  };
  const got = {};
  for (const [k, fn] of Object.entries(ownerOps)) got[k] = (await fn()).error;
  assert.deepEqual(got, { createRevision: 'enrolment_closed', editDraft: 'enrolment_closed', submit: 'enrolment_closed', increaseInventory: 'enrolment_closed',
    closeAgain: 'enrolment_closed', cancel: 'use_close_enrolment' });
  const admin = { id: C.adminId, role: 'admin' };
  assert.equal((await w.svc.approve({ actor: admin, campaignId: w.c.id, body: v })).error, 'nothing_pending');
  assert.equal((await w.svc.cancel({ actor: admin, gymId: null, campaignId: w.c.id, body: { ...v, reason: 'FitFlex stops it' } })).error, 'use_emergency_termination');
  assert.equal((await w.svc.inventoryPreview({ actor: w.owner, gymId: w.g, campaignId: w.c.id, query: { inventoryTotal: 9 } })).preview.refusal, 'enrolment_closed');
  // pause and resume (temporary, D-R107) and a FitFlex hold and lift never reopen enrolment
  assert.ok((await w.svc.pause({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { ...v, reasonCategory: 'reward_unavailable', reason: 'Towels late' } })).campaign);
  c = await w.row();
  assert.ok((await w.svc.resume({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { version: c.version } })).campaign);
  c = await w.row();
  assert.ok((await w.svc.suspend({ actor: admin, campaignId: w.c.id, body: { version: c.version, reason: 'Checking a complaint', holdKind: 'admin_suspension' } })).campaign);
  c = await w.row();
  assert.ok((await w.svc.liftSuspension({ actor: admin, campaignId: w.c.id, body: { version: c.version, reason: 'Complaint resolved' } })).campaign);
  c = await w.row();
  assert.ok(c.enrolmentClosedAt, 'still closed');
  assert.equal((await w.join(await w.member(), w.at(2))).error, 'enrolment_closed');
  // the database refuses every back door
  const errs = {
    reopen: await pgErr(db('LoyaltyCampaign').where({ id: w.c.id }).update({ enrolmentClosedAt: null, enrolmentClosedBy: null, enrolmentCloseCategory: null, enrolmentCloseReason: null, enrolmentClosePreview: null })),
    extend: await pgErr(db('LoyaltyCampaign').where({ id: w.c.id }).update({ endsAt: new Date(+w.end + 5 * DAY) })),
    topUp: await pgErr(db('LoyaltyCampaign').where({ id: w.c.id }).update({ inventoryTotal: 50 })),
    rewrite: await pgErr(db('LoyaltyCampaign').where({ id: w.c.id }).update({ enrolmentCloseReason: 'changed my mind later' })),
    newTerms: await pgErr(db('LoyaltyCampaignTerms').insert({ ...(await db('LoyaltyCampaignTerms').where({ campaignId: w.c.id, status: 'approved' }).first()), id: uid('lct'), version: 99, status: 'draft',
      name: JSON.stringify(bi('x')), description: JSON.stringify(bi('x')), rewardName: JSON.stringify(bi('x')), rewardDescription: JSON.stringify(bi('x')), terms: JSON.stringify(bi('x')),
      decidedBy: null, decidedAt: null, submittedBy: null, submittedAt: null })),
    approveWithdrawn: await pgErr(db('LoyaltyCampaignTerms').where({ campaignId: w.c.id, status: 'withdrawn' }).update({ status: 'pending_approval' })),
  };
  for (const [k, e] of Object.entries(errs)) assert.ok(e, `${k} must be refused`);
  assert.match(errs.reopen.message, /irreversible/);
  assert.match(errs.extend.message, /end date/);
  assert.match(errs.newTerms.message, /no new terms|closed/);
});

// ── 12: one earning campaign at a time (D-R105) ──────────────────────────────

test('D-R105: a future draft may be prepared while the closed campaign runs; it cannot be submitted until that campaign has ended', async () => {
  const w = await world({ days: 4 });
  await w.joined(await w.member(), w.at(0, 8));
  w.set(w.at(1, 8));
  assert.ok((await w.close()).campaign);
  const startNext = R.eatDay(new Date(+w.end + 2 * DAY));
  const next = (await w.svc.createDraft({ actor: w.owner, gymId: w.g, body: {
    name: bi('Next season'), description: bi('A stamp per visit'), rewardName: bi('Water bottle'), rewardDescription: bi('One bottle'), terms: bi('One reward per member.'),
    stampsRequired: 3, rewardValidityDays: 30, inventoryTotal: 10, estimatedCostTzs: 9000, startsAt: startNext, endsAt: R.eatDay(new Date(+w.end + 30 * DAY)) } })).campaign;
  assert.ok(next, 'the draft is allowed');
  const early = await w.svc.submit({ actor: w.owner, gymId: w.g, campaignId: next.id, body: { version: next.version } });
  assert.equal(early.error, 'active_campaign_exists', 'no overlapping earning campaign');
  process.env.LOYALTY_LIFECYCLE = 'true';
  w.set(new Date(+w.end + 60_000));
  const saved = process.env.LOYALTY_RECONCILIATION; delete process.env.LOYALTY_RECONCILIATION;
  await w.life.run();
  process.env.LOYALTY_RECONCILIATION = saved; delete process.env.LOYALTY_LIFECYCLE;
  assert.equal((await w.row()).status, 'closing');
  const later = await w.svc.submit({ actor: w.owner, gymId: w.g, campaignId: next.id, body: { version: next.version } });
  assert.ok(later.campaign, JSON.stringify(later));
  assert.equal(later.campaign.status, 'pending_approval');
});

// ── 16: owner / manager / redeem-only through the real routes ────────────────

test('routes: owner closes; a manager may preview only; redeem-only staff, another gym and disabled flags are refused', async () => {
  const w = await world();
  await w.joined(await w.member(), w.at(0, 8));
  const U = s => `/owner/loyalty/gyms/${w.g}/campaigns/${w.c.id}${s}`;
  const mp = await hit('GET', U('/closure-preview'), w.claims.manager);
  assert.equal(mp.status, 200, JSON.stringify(mp.body));
  assert.equal(mp.body.preview.canClose, false, 'a manager sees the preview but cannot close');
  assert.equal(JSON.stringify(mp.body).includes('usr_mem'), false, 'counts only, no member ids');
  const body = { version: mp.body.preview.version, previewCommitted: mp.body.preview.committed, ...CLOSE };
  assert.deepEqual([(await hit('POST', U('/close-enrolment'), w.claims.manager, body)).body.error], ['owner_required']);
  assert.equal((await hit('POST', U('/close-enrolment'), w.claims.redeemer, body)).status, 403);
  const other = await gym();
  const stranger = { sub: await user('gym_operator', { gymIds: [other] }), userType: 'gym_operator', gymIds: [other] };
  assert.equal((await hit('POST', `/owner/loyalty/gyms/${other}/campaigns/${w.c.id}/close-enrolment`, stranger, body)).status, 404);
  assert.equal((await hit('POST', U('/close-enrolment'), w.claims.owner, { ...body, confirm: false })).body.error, 'confirmation_required');
  assert.equal((await hit('POST', U('/close-enrolment'), w.claims.owner, { ...body, version: body.version - 1 })).body.error, 'version_conflict');
  assert.equal((await hit('POST', U('/close-enrolment'), w.claims.owner, { ...body, previewCommitted: 99 })).body.error, 'preview_stale');
  delete process.env.LOYALTY_CAMPAIGNS;
  assert.deepEqual([(await hit('POST', U('/close-enrolment'), w.claims.owner, body)).status], [404], 'dormant while LOYALTY_CAMPAIGNS is off');
  flagsOn();
  const ok = await hit('POST', U('/close-enrolment'), w.claims.owner, body);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.campaign.enrolmentClosed, true);
  assert.equal(ok.body.campaign.enrolmentCloseCategory, 'reward_supply_ending');
  assert.equal(ok.body.campaign.enrolmentClosedBy, undefined, 'no raw actor id to the partner');
  assert.equal(ok.body.campaign.enrolmentClosedByActor.kind, 'gym_user');
  const ov = (await hit('GET', `/owner/loyalty/gyms/${w.g}/campaign-overview`, w.claims.manager)).body.overview;
  assert.ok(ov.campaigns.find(x => x.id === w.c.id).attention.includes('enrolment_closed'));
  const cp = (await hit('GET', U('/cancel-preview'), w.claims.owner)).body.preview;
  assert.deepEqual([cp.outcome, cp.canCancel], ['use_close_enrolment', false], 'the cancel preview matches the actual refusal');
  assert.equal((await hit('POST', U('/cancel'), w.claims.owner, { version: ok.body.campaign.version, reason: 'Stop it now' })).body.error, 'use_close_enrolment');
  const notes = (await hit('GET', `/owner/loyalty/gyms/${w.g}/campaign-notices`, w.claims.manager)).body.notices;
  assert.ok(notes.items.some(n => n.kind === 'enrolment_closed'), 'managers see the closure notice');
});

// ── 17: financial isolation; 19: migration compatibility ─────────────────────

test('financial isolation: closure, previews and the normal end change no payment, subscription, settlement, payout or check-in row', async () => {
  const w = await world({ days: 3 });
  await w.joined(await w.member(), w.at(0, 8));
  const before = await moneyCounts();
  w.set(w.at(1, 8));
  await w.svc.closurePreview({ actor: w.owner, gymId: w.g, campaignId: w.c.id });
  assert.ok((await w.close()).campaign);
  process.env.LOYALTY_LIFECYCLE = 'true';
  w.set(new Date(+w.end + 60_000));
  await w.life.run(); await w.life.run();
  delete process.env.LOYALTY_LIFECYCLE;
  assert.deepEqual(await moneyCounts(), before);
  const src = fs.readFileSync(path.join(root, 'src/services/loyalty-campaign-service.mjs'), 'utf8');
  const closureSrc = src.slice(src.indexOf('M7-1E: controlled enrolment closure'), src.indexOf('async function history('));
  assert.doesNotMatch(closureSrc, /Payment|Payout|Settlement|Subscription|Invoice|Checkin|AzamPay|Wallet/i);
});

test('migration: existing campaigns keep working unchanged; rollback fails closed once a closure is recorded', async () => {
  const w = await world();
  // a campaign that never closes behaves as before (nothing committed: the old cancel)
  const fresh = await w.row();
  assert.equal(fresh.enrolmentClosedAt, null);
  const cancelled = await w.svc.cancel({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { version: fresh.version, reason: 'Not needed after all' } });
  assert.equal(cancelled.campaign?.status, 'closing', JSON.stringify(cancelled));
  const w2 = await world();
  await w2.joined(await w2.member(), w2.at(0, 8));
  w2.set(w2.at(1, 8));
  assert.ok((await w2.close()).campaign);
  const err = await pgErr(db.transaction(async (trx) => { await m71e1.down(trx); throw new Error('should not get here'); }));
  assert.match(String(err?.message), /fails closed/);
  assert.ok(await db('LoyaltyCampaign').where({ id: w2.c.id }).whereNotNull('enrolmentClosedAt').first(), 'the record is kept');
});

// ── D-R110: approved categories; pause first for temporary constraints; `other` needs a real explanation ─────────────

test('D-R110: seven closure categories; temporary constraints need pause considered; other needs a meaningful explanation; the preview says so', async () => {
  assert.deepEqual([...R.CLOSURE_REASON_CATEGORIES], ['reward_supply_ending', 'budget_limit', 'business_change', 'campaign_review',
    'temporary_operational_constraints', 'campaign_objective_achieved', 'other']);
  const fieldsOf = b => (R.checkClosureInput(b).fields || []).map(f => `${f.path}:${f.code}`);
  assert.deepEqual(fieldsOf({ reasonCategory: 'campaign_objective_achieved', reason: 'We reached 200 members' }), []);
  assert.deepEqual(fieldsOf({ reasonCategory: 'temporary_operational_constraints', reason: 'Renovation for two weeks' }), ['pauseConsidered:pause_recommended']);
  assert.deepEqual(fieldsOf({ reasonCategory: 'temporary_operational_constraints', reason: 'Renovation for two weeks', pauseConsidered: true }), []);
  for (const weak of ['Enough members', 'x x x x x x x x x x x x', '...................................', 'aa bb']) {
    assert.deepEqual(fieldsOf({ reasonCategory: 'other', reason: weak }), ['reason:explanation_required'], weak);
  }
  assert.deepEqual(fieldsOf({ reasonCategory: 'other', reason: 'The landlord ends our lease at the end of the month' }), []);

  const w = await world();
  await w.joined(await w.member(), w.at(0, 8));
  w.set(w.at(1, 8));
  const pv = (await w.svc.closurePreview({ actor: w.owner, gymId: w.g, campaignId: w.c.id })).preview;
  assert.deepEqual([pv.reasonCategories.length, pv.pauseRecommendedFor, pv.otherExplanationMin, pv.pauseAvailable], [7, ['temporary_operational_constraints'], 20, true]);
  const refused = await w.close(w.owner, { reasonCategory: 'temporary_operational_constraints', reason: 'Pool closed for repairs' });
  assert.equal(refused.error, 'validation_failed');
  assert.equal((await w.row()).enrolmentClosedAt, null, 'nothing closed without pause being considered');
  const ok = await w.close(w.owner, { reasonCategory: 'temporary_operational_constraints', reason: 'Pool closed for repairs', pauseConsidered: true });
  assert.ok(ok.campaign, JSON.stringify(ok));
  assert.equal((await w.row()).enrolmentCloseCategory, 'temporary_operational_constraints', 'the database accepts the new category');
  const w2 = await world();
  await w2.joined(await w2.member(), w2.at(0, 8));
  w2.set(w2.at(1, 8));
  assert.ok((await w2.close(w2.owner, { reasonCategory: 'campaign_objective_achieved', reason: 'Target of 200 members reached' })).campaign);
});

// ── D-R111: protections survive switching off and on, a restart (fresh services) and a re-deploy (migrations re-run) ─

test('D-R111: after closure, switching campaigns off and on, a restart and a migration re-run never bring back cancellation, reopening or new members', async () => {
  const w = await world({ inventoryTotal: 6 });
  const u = await w.member();
  await w.joined(u, w.at(0, 8));
  await w.stamp(u, w.at(1));
  w.set(w.at(2, 8));
  assert.ok((await w.close()).campaign);
  const closedRow = await w.row();
  const U = s => `/owner/loyalty/gyms/${w.g}/campaigns/${w.c.id}${s}`;
  const states = [];
  for (const flags of [ALL_ON.filter(f => f !== 'LOYALTY_CAMPAIGNS'), ALL_ON.filter(f => f !== 'LOYALTY'), ALL_ON]) {
    flagsOn(flags);
    const v = { version: (await w.row()).version };
    const cancel = await hit('POST', U('/cancel'), w.claims.owner, { ...v, reason: 'Stop it now please' });
    const revise = await hit('POST', U('/revisions'), w.claims.owner, { ...v, endsAt: R.eatDay(new Date(+w.end + 10 * DAY)) });
    const inv = await hit('POST', U('/inventory'), w.claims.owner, { ...v, inventoryTotal: 50 });
    states.push([cancel.status, revise.status, inv.status]);
    if (flags.includes('LOYALTY_CAMPAIGNS') && flags.includes('LOYALTY')) {
      assert.equal(cancel.body.error, 'use_close_enrolment', 'cancel is still refused after switching back on');
      for (const r of [revise, inv]) assert.ok(r.status >= 400, JSON.stringify(r.body));
    } else {
      for (const r of [cancel, revise, inv]) assert.equal(r.status, 404, 'switched off: the routes are not there at all');
    }
  }
  // a restart: brand-new service instances read the stored state
  flagsOn();
  const fresh = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags, now: w.now });
  const freshEnrol = createLoyaltyEnrolmentService({ db, gymGate, flags: loyaltyFlags, now: w.now });
  const cur = await w.row();
  assert.equal((await fresh.cancel({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { version: cur.version, reason: 'After a restart' } })).error, 'use_close_enrolment');
  assert.equal((await fresh.cancel({ actor: { id: C.adminId, role: 'admin' }, gymId: null, campaignId: w.c.id, body: { version: cur.version, reason: 'FitFlex after restart' } })).error, 'use_emergency_termination');
  assert.equal((await fresh.closeEnrolment({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { version: cur.version, previewCommitted: cur.committedCount, ...CLOSE } })).error, 'enrolment_closed');
  const newcomer = await w.member();
  const join = await freshEnrol.enrol({ actor: { id: newcomer, role: 'member' }, campaignId: w.c.id, body: { termsId: w.termsId, acceptTerms: true, consentVersion: R.LOYALTY_CONSENT_VERSION, idempotencyKey: uid('join') } });
  assert.ok(join.error, 'a newcomer is still refused');
  // a re-deploy: migrations re-run (latest is a no-op) and the guard triggers are still in place
  await db.migrate.latest({ directory: path.join(root, 'db/migrations'), loadExtensions: ['.cjs'] });
  const { rows } = await db.raw(`SELECT tgname FROM pg_trigger WHERE tgname IN ('loyaltycampaign_closure_guard', 'loyaltyterms_closure_guard') ORDER BY 1`);
  assert.deepEqual(rows.map(r => r.tgname), ['loyaltycampaign_closure_guard', 'loyaltyterms_closure_guard']);
  const reopen = await pgErr(db('LoyaltyCampaign').where({ id: w.c.id }).update({ enrolmentClosedAt: null, enrolmentClosedBy: null, enrolmentCloseCategory: null, enrolmentCloseReason: null }));
  assert.ok(reopen, 'the database still refuses reopening');
  const after = await w.row();
  assert.deepEqual([after.enrolmentClosedAt?.toISOString(), after.endsAt.toISOString(), after.inventoryTotal, after.status],
    [closedRow.enrolmentClosedAt.toISOString(), closedRow.endsAt.toISOString(), closedRow.inventoryTotal, closedRow.status], 'nothing about the closure changed');
});

// ── D-R115 (closure part): 9/10, closure, the final visit before the deadline processed after it, reconciliation in between ─

test('D-R115: a member at 9/10 completes after closure with a visit before the deadline processed after it — exactly one reward, one redemption, no money', async () => {
  const w = await world({ stampsRequired: 10, days: 12, inventoryTotal: 5 });
  const [a, b] = [await w.member(), await w.member()];
  const ea = await w.joined(a, w.at(0, 8)); const eb = await w.joined(b, w.at(0, 8));
  for (let d = 1; d <= 9; d += 1) { await w.stamp(a, w.at(d)); await w.stamp(b, w.at(d, 10)); }
  assert.deepEqual([await live(ea), await live(eb)], [9, 9], 'both at 9/10');
  w.set(w.at(10, 8));
  assert.ok((await w.close()).campaign, 'owner closes enrolment');
  const finalA = await visit(a, w.g, w.at(11, 23, 50));   // before the deadline (last day, 23:50 EAT)
  const finalB = await visit(b, w.g, w.at(12, 0, 10));    // after the cutoff (00:10 EAT the next day)
  const money = await moneyCounts(); // every visit of this test is now in Checkin; from here nothing may change
  // the deadline passes; lifecycle moves the campaign to closing while the visits are still unprocessed
  process.env.LOYALTY_LIFECYCLE = 'true';
  const savedRec = process.env.LOYALTY_RECONCILIATION; delete process.env.LOYALTY_RECONCILIATION;
  w.set(new Date(+w.end + 20 * 60_000));
  await w.life.run();
  process.env.LOYALTY_RECONCILIATION = savedRec;
  assert.equal((await w.row()).status, 'closing');
  // a reconciliation runs in the interval, then the stamp processor catches up — twice (a duplicate retry)
  w.set(new Date(+w.end + 40 * 60_000));
  await w.rec.reconcileCampaign({ campaignId: w.c.id });
  w.set(new Date(+w.end + 50 * 60_000));
  for (let i = 0; i < 2; i += 1) { await w.stamps.syncCheckin(finalA); await w.stamps.syncCheckin(finalB); }
  assert.deepEqual([await live(ea), await live(eb)], [10, 9], 'judged at visit time: 23:50 counts once, 00:10 never');
  assert.equal(await db('LoyaltyStampEntry').where({ enrolmentId: ea, entryType: 'earn' }).count({ n: '*' }).first().then(r => Number(r.n)), 10);
  // issuance: exactly one reward, even when asked twice
  const i1 = await w.red.issueEnrolment(ea); const i2 = await w.red.issueEnrolment(ea);
  assert.equal(i1.issued, true, JSON.stringify(i1));
  assert.notEqual(i2.issued, true, 'a second issue does nothing');
  assert.equal(await db('LoyaltyReward').where({ enrolmentId: ea }).count({ n: '*' }).first().then(r => Number(r.n)), 1);
  assert.equal((await rewardOf(ea)).status, 'issued');
  assert.notEqual((await w.red.issueEnrolment(eb)).issued, true, 'b did not complete: nothing issued');
  // finalisation releases b's unfinished reservation only
  const fin = await w.life.run();
  assert.ok(fin.finalised.includes(w.c.id), JSON.stringify(fin));
  assert.deepEqual([(await rewardOf(ea)).status, (await rewardOf(eb)).status], ['issued', 'released']);
  // one redemption; a duplicate confirm and a second credential are refused
  w.set(new Date(+w.end + 2 * DAY));
  const cred = await w.red.createCredential({ actor: { id: a, role: 'member' }, rewardId: (await rewardOf(ea)).id });
  assert.ok(cred.credential, JSON.stringify(cred));
  const v = await w.red.validate({ actor: { id: w.staffId }, gymId: w.g, body: { token: cred.credential.token } });
  const validationId = v.validation.validationId ?? v.validation.id;
  const key = uid('idem');
  const c1 = await w.red.confirm({ actor: { id: w.staffId }, gymId: w.g, body: { validationId, idempotencyKey: key } });
  assert.ok(!c1.error, JSON.stringify(c1));
  const c2 = await w.red.confirm({ actor: { id: w.staffId }, gymId: w.g, body: { validationId, idempotencyKey: uid('idem') } });
  assert.equal(c2.redemption?.reference, c1.redemption.reference, 'a repeated confirmation returns the same redemption, never a second one');
  assert.ok((await w.red.createCredential({ actor: { id: a, role: 'member' }, rewardId: (await rewardOf(ea)).id })).error, 'a redeemed reward gets no new code');
  assert.equal(await db('LoyaltyRedemption').where({ rewardId: (await rewardOf(ea)).id }).count({ n: '*' }).first().then(r => Number(r.n)), 1);
  assert.equal((await rewardOf(ea)).status, 'redeemed');
  delete process.env.LOYALTY_LIFECYCLE;
  assert.deepEqual(await moneyCounts(), money, 'no payment, subscription, settlement, payout, wallet or check-in row changed');
});
