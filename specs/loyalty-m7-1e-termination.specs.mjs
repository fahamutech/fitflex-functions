// FitFlex Rewards (Loyalty) · M7-1E-2 — emergency termination by two independent administrators (D-R106, D-R109).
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
const m71e2 = require('../db/migrations/20270429090000-loyalty-campaign-termination.cjs');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const made = { users: [], gyms: [], checkins: [], persons: [] };
const C = {};
let server; let base;
const silent = { warn: () => {}, error: () => {} };
const TEST_KEYS = `spec1:${randomBytes(32).toString('hex')}`;
const ALL_ON = ['LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_ENROLMENT', 'LOYALTY_STAMPS', 'LOYALTY_RECONCILIATION', 'LOYALTY_ISSUANCE', 'LOYALTY_REDEEM', 'LOYALTY_WELCOME_CREDITS'];
const flagsOn = (list = ALL_ON) => { for (const f of LOYALTY_FLAGS) delete process.env[f]; for (const f of list) process.env[f] = 'true'; };
const bi = en => ({ en, sw: `[SW-PENDING] ${en}` });
const CLOSE = { reasonCategory: 'reward_supply_ending', reason: 'Towel supplier stops next month', confirm: true };

async function gym() {
  const id = uid('gym_ly7t');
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
  await db('Person').whereIn('id', made.persons).whereNotNull('mergedIntoId').del();
  await db('Person').whereIn('id', made.persons).del();
  await db('Gym').whereIn('id', made.gyms).del();
  if (server) await new Promise(resolve => server.close(resolve));
  await db.destroy();
});


const EXPLAIN = 'Investigation found staff-entered visits for members who were not present on several days.';
const PROPOSE = { reasonCategory: 'suspected_fraud', reason: 'Visits recorded for absent members', explanation: EXPLAIN };
async function admin(extra = {}) {
  const id = await user('admin', { portalUser: true, aclPermissions: ['loyalty'], ...extra });
  return { id, actor: { id, role: 'admin' }, claims: { sub: id, userType: 'admin', portalUser: true, aclPermissions: ['loyalty'] } };
}
async function person(mergedIntoId = null) {
  const id = uid('per');
  await db('Person').insert({ id, status: mergedIntoId ? 'merged' : 'active', mergedIntoId });
  made.persons.push(id);
  return id;
}
const version = async w => (await w.row()).version;
const propose = async (w, a, extra = {}) => w.svc.proposeTermination({ actor: a.actor, campaignId: w.c.id, body: { version: await version(w), ...PROPOSE, ...extra } });
const approve = async (w, a, t, extra = {}) => w.svc.approveTermination({ actor: a.actor, campaignId: w.c.id,
  body: { version: await version(w), terminationId: t.id, impactFingerprint: t.impactFingerprint, ...extra } });

// ── Rules ────────────────────────────────────────────────────────────────────

test('rules: structured reason and explanation; the impact fingerprint ignores the clock; the outcome never compensates', () => {
  assert.deepEqual(R.checkTerminationInput({ reasonCategory: 'x', reason: 'a', explanation: 'short' }).fields.map(f => f.path), ['reasonCategory', 'reason', 'explanation']);
  assert.ok(R.checkTerminationInput(PROPOSE).value);
  const a = { asOf: '2026-01-01', status: 'active', committed: 3, cards: { zeroProgress: 1, partialProgress: 2 } };
  assert.deepEqual(R.impactMaterial(a), R.impactMaterial({ ...a, asOf: '2026-02-02' }));
  assert.notDeepEqual(R.impactMaterial(a), R.impactMaterial({ ...a, committed: 4 }));
  const o = R.terminationOutcome({ cards: { zeroProgress: 1, completedAwaitingIssue: 1, issuedOutstanding: 2, underReview: 1, openCases: 1 } });
  assert.equal(o.unfinishedCards, 1);
  assert.equal(o.keptRewards, 4);
  assert.ok(o.outcomes.includes('no_compensation_cash_or_replacement_reward'));
  assert.equal(JSON.stringify(o).match(/payout|cash_out|refund|credit_tzs/i), null);
  const keys = R.personKeys({ userIds: ['u1'], users: [{ id: 'u1', personId: 'p1' }], persons: [{ id: 'p1', mergedIntoId: 'p2' }] });
  assert.ok(keys.has('person:p2'), 'a merged person is the same person');
  assert.equal(R.memberCampaignStatus({ campaign: { status: 'active', endsAt: new Date() }, termination: { status: 'proposed', initiatedAt: new Date() } }).code, 'termination_under_review');
});

// ── 13, 14, 16: two independent administrators; nobody approves their own; owners and managers cannot ─────────────

test('termination needs a second, independent administrator: never the initiator, the same person through another account, or anyone connected to the gym', async () => {
  const w = await world();
  await w.joined(await w.member(), w.at(0, 8));
  w.set(w.at(1, 8));
  const pid = await person();
  const a1 = await admin({ personId: pid });
  const ownerPerson = await person();
  await user('gym_operator', { gymIds: [w.g], personId: ownerPerson });  // this gym's owner…
  const ownerAsAdmin = await admin({ personId: ownerPerson });           // …also holds a FitFlex admin account
  const merged = await person(pid);
  const a1merged = await admin({ personId: merged });                   // an account whose person was merged into a1's
  const linked = await admin({ gymIds: [w.g] });                        // an admin connected to the gym
  const a2 = await admin();
  // an admin connected to the gym can neither propose nor decide
  assert.equal((await propose(w, linked)).error, 'self_approval');
  assert.equal((await propose(w, ownerAsAdmin)).error, 'self_approval', 'the same person through their owner account');
  const p = await propose(w, a1);
  assert.ok(p.termination, JSON.stringify(p));
  const t = p.termination;
  assert.equal(t.status, 'proposed');
  assert.equal(t.impact.cards.activeEnrolments, 1);
  assert.equal(t.impact.costBasis, 'partner_estimate_not_a_fitflex_charge');
  assert.equal((await propose(w, a2)).error, 'termination_open', 'one open proposal per campaign');
  const refusals = {
    self: (await approve(w, a1, t)).error,
    gymOwnerPerson: (await approve(w, ownerAsAdmin, t)).error,
    mergedPerson: (await approve(w, a1merged, t)).error,
    gymLinked: (await approve(w, linked, t)).error,
    selfReject: (await w.svc.rejectTermination({ actor: a1.actor, campaignId: w.c.id, body: { terminationId: t.id, reason: 'Changed my view' } })).error,
    otherWithdraws: (await w.svc.withdrawTermination({ actor: a2.actor, campaignId: w.c.id, body: { terminationId: t.id, reason: 'Not mine to pull' } })).error,
  };
  assert.deepEqual(refusals, { self: 'second_approver_required', gymOwnerPerson: 'self_approval', mergedPerson: 'second_approver_required',
    gymLinked: 'self_approval', selfReject: 'second_approver_required', otherWithdraws: 'initiator_only' });
  assert.equal((await w.row()).status, 'active', 'nothing changed');
  // the database refuses the initiator as approver too
  const dbErr = await pgErr(db('LoyaltyCampaignTermination').where({ id: t.id }).update({ status: 'approved', decidedBy: a1.id, decidedAt: new Date(), memberOutcome: '{}' }));
  assert.match(String(dbErr?.message), /second_person/);
  // owner / manager / redeemer cannot reach the admin routes; the owner's own cancel is refused
  const R1 = `/admin/loyalty/campaigns/${w.c.id}/termination`;
  for (const who of ['owner', 'manager', 'redeemer']) assert.equal((await hit('POST', `${R1}/approve`, w.claims[who], { terminationId: t.id })).status, 403, who);
  assert.equal((await hit('GET', R1, w.claims.manager)).status, 403);
  // the second, independent admin approves through the real route
  const detail = (await hit('GET', R1, a2.claims)).body.termination;
  assert.equal(detail.current.stale, false);
  const ok = await hit('POST', `${R1}/approve`, a2.claims, { version: detail.campaignVersion, terminationId: t.id, impactFingerprint: detail.current.impactFingerprint, note: 'Reviewed the file' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.campaign.status, ok.body.campaign.terminated, ok.body.termination.status, ok.body.termination.decidedBy], ['closing', true, 'approved', a2.id]);
  const row = await w.row();
  assert.deepEqual([row.endReason, row.terminationId], ['cancelled', t.id]);
  for (const action of ['loyalty.campaign_termination_proposed', 'loyalty.campaign_terminated']) assert.ok(await db('AuditLog').where({ action, target: w.c.id }).first(), action);
  const notices = await db('LoyaltyCampaignNotice').where({ campaignId: w.c.id }).pluck('kind');
  assert.ok(notices.includes('termination_under_review') && notices.includes('campaign_terminated'));
  // a decided termination never changes
  assert.ok(await pgErr(db('LoyaltyCampaignTermination').where({ id: t.id }).update({ decisionNote: 'rewrite' })));
  assert.ok(await pgErr(db('LoyaltyCampaign').where({ id: w.c.id }).update({ terminatedAt: null, terminationId: null })));
});

// ── 15: a stale impact assessment must be re-reviewed ────────────────────────

test('a changed impact (a new member joined) makes the proposal stale; only the initiator refreshes; the approver must review the new assessment', async () => {
  const w = await world();
  await w.joined(await w.member(), w.at(0, 8));
  w.set(w.at(1, 8));
  const [a1, a2] = [await admin(), await admin()];
  const t = (await propose(w, a1)).termination;
  await w.joined(await w.member(), w.at(1, 9));
  const stale = await approve(w, a2, t);
  assert.deepEqual([stale.error, stale.reason], ['impact_stale', 'impact_changed']);
  const d = (await w.svc.terminationDetail({ actor: a2.actor, campaignId: w.c.id })).termination;
  assert.equal(d.current.stale, true, 'the reviewer is told it is stale');
  assert.equal(d.impactNow.cards.activeEnrolments, 2);
  assert.equal((await w.svc.refreshTermination({ actor: a2.actor, campaignId: w.c.id, body: { terminationId: t.id } })).error, 'initiator_only');
  const fresh = (await w.svc.refreshTermination({ actor: a1.actor, campaignId: w.c.id, body: { terminationId: t.id } })).termination;
  assert.equal(fresh.refreshCount, 1);
  assert.notEqual(fresh.impactFingerprint, t.impactFingerprint);
  const old = await approve(w, a2, t);
  assert.deepEqual([old.error, old.reason], ['impact_stale', 'reviewed_older_assessment'], 'approving what you did not review is refused');
  const ok = await approve(w, a2, fresh);
  assert.ok(ok.campaign, JSON.stringify(ok));
  assert.equal(ok.termination.memberOutcome.cards.activeEnrolments, 2);
  assert.ok(await db('AuditLog').where({ action: 'loyalty.campaign_termination_refreshed', target: w.c.id }).first());
});

// ── 18: repeated and concurrent termination ──────────────────────────────────

test('concurrent proposals open one; concurrent approvals end the campaign once; later attempts are refused cleanly', async () => {
  const w = await world();
  await w.joined(await w.member(), w.at(0, 8));
  w.set(w.at(1, 8));
  const admins = [await admin(), await admin(), await admin(), await admin()];
  const v = await version(w);
  const props = await Promise.all(admins.slice(0, 2).map(a => w.svc.proposeTermination({ actor: a.actor, campaignId: w.c.id, body: { version: v, ...PROPOSE } })));
  assert.equal(props.filter(p => p.termination).length, 1, JSON.stringify(props));
  assert.ok(props.some(p => ['termination_open', 'version_conflict'].includes(p.error)));
  const t = props.find(p => p.termination).termination;
  const v2 = await version(w);
  const apps = await Promise.all(admins.slice(2).map(a => w.svc.approveTermination({ actor: a.actor, campaignId: w.c.id,
    body: { version: v2, terminationId: t.id, impactFingerprint: t.impactFingerprint } })));
  assert.equal(apps.filter(x => x.campaign).length, 1, JSON.stringify(apps));
  assert.ok(apps.some(x => ['termination_decided', 'version_conflict'].includes(x.error)));
  assert.equal((await db('LoyaltyCampaignTermination').where({ campaignId: w.c.id, status: 'approved' })).length, 1);
  assert.equal((await db('AuditLog').where({ action: 'loyalty.campaign_terminated', target: w.c.id })).length, 1);
  const again = await approve(w, admins[3], t);
  assert.equal(again.error, 'termination_decided');
  assert.equal((await propose(w, admins[0])).error, 'invalid_transition', 'an ended campaign cannot be terminated twice');
  assert.equal((await w.svc.cancel({ actor: admins[0].actor, campaignId: w.c.id, body: { version: await version(w), reason: 'Stop' } })).error ?? null, 'invalid_transition');
});

// ── D-R106/D-R109 end to end; 17 financial isolation ─────────────────────────

test('emergency path: suspend at once, then terminate; members see each stage; visits after it earn nothing; earned rewards stay; no money moves', async () => {
  const w = await world({ stampsRequired: 2, days: 10 });
  const [done, partial, zero] = [await w.member(), await w.member(), await w.member()];
  const eDone = await w.joined(done, w.at(0, 8)); const ePartial = await w.joined(partial, w.at(0, 8)); const eZero = await w.joined(zero, w.at(0, 8));
  await w.stamp(done, w.at(1)); await w.stamp(done, w.at(2));
  assert.equal((await w.red.issueEnrolment(eDone)).issued, true);
  const before = await moneyCounts();
  const [a1, a2] = [await admin(), await admin()];
  const situation = async u => {
    const r = await w.enrol.myCards({ userId: u, campaignId: w.c.id });
    return (r.cards ?? r.items)[0].situation?.code ?? null;
  };
  assert.equal(await situation(partial), null);
  // one admin suspends at once (protective, existing route)
  w.set(w.at(3, 8));
  const sus = await w.svc.suspend({ actor: a1.actor, campaignId: w.c.id, body: { version: await version(w), reason: 'Fraud report received', holdKind: 'suspected_fraud' } });
  assert.ok(sus.campaign, JSON.stringify(sus));
  assert.equal(await situation(partial), 'emergency_suspension');
  const blocked = await w.red.createCredential({ actor: { id: done, role: 'member' }, rewardId: (await rewardOf(eDone)).id });
  assert.ok(blocked.error, 'redemption is blocked during the suspension');
  const t = (await propose(w, a1)).termination;
  assert.equal(await situation(partial), 'termination_under_review');
  // a visit during the suspension, processed after the termination, is judged at visit time (paused: no stamp)
  const duringHold = await visit(partial, w.g, w.at(3, 10));
  w.set(w.at(4, 8));
  const ok = await approve(w, a2, t);
  assert.ok(ok.campaign, JSON.stringify(ok));
  const row = await w.row();
  assert.deepEqual([row.status, row.holdKind, +new Date(row.attendanceCutoffAt)], ['closing', null, +w.at(4, 8)]);
  assert.equal(await situation(partial), 'terminated');
  const cardAfter = (await w.enrol.myCards({ userId: partial, campaignId: w.c.id }));
  const sit = (cardAfter.cards ?? cardAfter.items)[0].situation;
  assert.equal(sit.earningEndsAt, w.at(4, 8).toISOString(), 'the member sees when earning stopped');
  assert.equal(JSON.stringify(sit).includes('fraud'), false, 'the reason is never shown to members');
  // the interruption ends with the termination; the issued reward is redeemable again under its own terms
  assert.equal((await db('LoyaltyRedemptionInterruption').where({ campaignId: w.c.id, cause: 'campaign_hold' }).whereNull('endedAt')).length, 0);
  const after = await visit(partial, w.g, w.at(4, 10));
  w.set(w.at(4, 11));
  await w.stamps.syncCheckin(duringHold); await w.stamps.syncCheckin(after);
  assert.deepEqual([await live(ePartial), await live(eZero)], [0, 0], 'nothing earned after the termination');
  const cred = await w.red.createCredential({ actor: { id: done, role: 'member' }, rewardId: (await rewardOf(eDone)).id });
  assert.ok(cred.credential, JSON.stringify(cred));
  const v = await w.red.validate({ actor: { id: w.staffId }, gymId: w.g, body: { token: cred.credential.token } });
  const red = await w.red.confirm({ actor: { id: w.staffId }, gymId: w.g, body: { validationId: v.validation.validationId ?? v.validation.id, idempotencyKey: uid('idem') } });
  assert.ok(!red.error, JSON.stringify(red));
  // reservations of unfinished cards are released by final reconciliation only
  assert.deepEqual([(await rewardOf(ePartial)).status, (await rewardOf(eZero)).status], ['reserved', 'reserved']);
  process.env.LOYALTY_LIFECYCLE = 'true';
  w.set(w.at(5, 8));
  await w.life.run();
  delete process.env.LOYALTY_LIFECYCLE;
  assert.deepEqual([(await w.row()).status, (await w.row()).endReason], ['cancelled', 'cancelled'], 'a terminated campaign finalises as cancelled');
  assert.deepEqual([(await rewardOf(ePartial)).status, (await rewardOf(eZero)).status, (await rewardOf(eDone)).status], ['released', 'released', 'redeemed']);
  assert.deepEqual(await moneyCounts(), { ...before, Checkin: before.Checkin + 2 }, 'only the two synthetic visits this test recorded; no payment, payout, settlement, subscription or check-in-economics row changed');
  const src = fs.readFileSync(path.join(root, 'src/services/loyalty-campaign-service.mjs'), 'utf8');
  const part = src.slice(src.indexOf('M7-1E-2: emergency termination'), src.indexOf('Outstanding partner commitments across campaigns'));
  assert.doesNotMatch(part, /Payment|Payout|Settlement|Subscription|Invoice|AzamPay|Wallet|compensat\w*:/i);
});

test('nothing committed: use cancel; a scheduled campaign with commitments cannot exist; migration rollback fails closed once used', async () => {
  const w = await world();
  const a = await admin();
  assert.equal((await propose(w, a)).error, 'nothing_to_terminate');
  const err = await pgErr(db.transaction(async (trx) => { await m71e2.down(trx); throw new Error('should not get here'); }));
  assert.match(String(err?.message), /fails closed/);
});

// ── D-R115 (termination part): 9/10, closure, then termination in the interval; visit-time judgement, one reward ─────

test('D-R115: at 9/10 after closure, a visit before the termination cutoff processed after it completes the card once; a visit after the cutoff earns nothing', async () => {
  const w = await world({ stampsRequired: 10, days: 16, inventoryTotal: 5 });
  const [a, b] = [await w.member(), await w.member()];
  const ea = await w.joined(a, w.at(0, 8)); const eb = await w.joined(b, w.at(0, 8));
  for (let d = 1; d <= 9; d += 1) { await w.stamp(a, w.at(d)); await w.stamp(b, w.at(d, 10)); }
  assert.deepEqual([await live(ea), await live(eb)], [9, 9], 'both at 9/10');
  w.set(w.at(10, 8));
  assert.ok((await w.close()).campaign, 'owner closes enrolment');
  const [a1, a2] = [await admin(), await admin()];
  // a's final visit is before the termination cutoff; nothing processes it yet
  const finalA = await visit(a, w.g, w.at(11, 9));
  w.set(w.at(11, 10));
  const t = (await propose(w, a1)).termination;
  assert.ok(t, 'termination proposed while the visit is unprocessed');
  w.set(w.at(11, 12));
  const ok = await approve(w, a2, t);
  assert.ok(ok.campaign, JSON.stringify(ok));
  assert.equal(+new Date((await w.row()).attendanceCutoffAt), +w.at(11, 12), 'earning stops at the approval');
  const finalB = await visit(b, w.g, w.at(11, 13));             // after the cutoff
  const money = await moneyCounts();
  // a reconciliation runs in the interval, then the processor catches up, twice (a duplicate retry)
  w.set(w.at(11, 14));
  await w.rec.reconcileCampaign({ campaignId: w.c.id });
  for (let i = 0; i < 2; i += 1) { await w.stamps.syncCheckin(finalA); await w.stamps.syncCheckin(finalB); }
  assert.deepEqual([await live(ea), await live(eb)], [10, 9], 'judged at visit time: before the cutoff counts once; after it never');
  const i1 = await w.red.issueEnrolment(ea); const i2 = await w.red.issueEnrolment(ea);
  assert.equal(i1.issued, true, JSON.stringify(i1));
  assert.notEqual(i2.issued, true, 'a second issue does nothing');
  assert.equal(await db('LoyaltyReward').where({ enrolmentId: ea }).count({ n: '*' }).first().then(r => Number(r.n)), 1, 'exactly one reward');
  assert.notEqual((await w.red.issueEnrolment(eb)).issued, true);
  // one redemption; a repeated confirmation returns the same one
  const cred = await w.red.createCredential({ actor: { id: a, role: 'member' }, rewardId: (await rewardOf(ea)).id });
  assert.ok(cred.credential, JSON.stringify(cred));
  const v = await w.red.validate({ actor: { id: w.staffId }, gymId: w.g, body: { token: cred.credential.token } });
  const validationId = v.validation.validationId ?? v.validation.id;
  const c1 = await w.red.confirm({ actor: { id: w.staffId }, gymId: w.g, body: { validationId, idempotencyKey: uid('idem') } });
  const c2 = await w.red.confirm({ actor: { id: w.staffId }, gymId: w.g, body: { validationId, idempotencyKey: uid('idem') } });
  assert.ok(!c1.error, JSON.stringify(c1));
  assert.equal(c2.redemption?.reference, c1.redemption.reference, 'never a second redemption');
  assert.equal(await db('LoyaltyRedemption').where({ rewardId: (await rewardOf(ea)).id }).count({ n: '*' }).first().then(r => Number(r.n)), 1);
  // finalisation releases b's unfinished reservation only
  process.env.LOYALTY_LIFECYCLE = 'true';
  w.set(w.at(12, 8));
  await w.life.run();
  delete process.env.LOYALTY_LIFECYCLE;
  assert.deepEqual([(await w.row()).status, (await rewardOf(ea)).status, (await rewardOf(eb)).status], ['cancelled', 'redeemed', 'released']);
  assert.deepEqual(await moneyCounts(), money, 'no payment, subscription, settlement, payout, wallet or check-in row changed');
});

// ── D-R111 (termination part): switching off and on, a restart and a re-deploy keep a termination final ─────────────

test('D-R111: a terminated campaign stays terminated through switch transitions, fresh services and a migration re-run', async () => {
  const w = await world();
  await w.joined(await w.member(), w.at(0, 8));
  const [a1, a2] = [await admin(), await admin()];
  w.set(w.at(1, 8));
  const t = (await propose(w, a1)).termination;
  assert.ok((await approve(w, a2, t)).campaign);
  const ended = await w.row();
  for (const flags of [ALL_ON.filter(f => f !== 'LOYALTY_CAMPAIGNS'), ALL_ON.filter(f => f !== 'LOYALTY'), ALL_ON]) {
    flagsOn(flags);
    const r = await hit('POST', `/admin/loyalty/campaigns/${w.c.id}/termination`, a1.claims, { version: (await w.row()).version, ...PROPOSE });
    if (flags.includes('LOYALTY') && flags.includes('LOYALTY_CAMPAIGNS')) assert.ok(r.status >= 400 && r.status !== 404, JSON.stringify(r.body));
    else assert.equal(r.status, 404, 'switched off: the route is not there');
  }
  flagsOn();
  const fresh = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags, now: w.now });
  const cur = await w.row();
  assert.ok((await fresh.approveTermination({ actor: a2.actor, campaignId: w.c.id, body: { version: cur.version, terminationId: t.id, impactFingerprint: t.impactFingerprint } })).error);
  assert.ok((await fresh.cancel({ actor: w.owner, gymId: w.g, campaignId: w.c.id, body: { version: cur.version, reason: 'After a restart' } })).error);
  await db.migrate.latest({ directory: path.join(root, 'db/migrations'), loadExtensions: ['.cjs'] });
  assert.ok(await pgErr(db('LoyaltyCampaign').where({ id: w.c.id }).update({ terminatedAt: null, terminationId: null })), 'the database refuses undoing a termination');
  const after = await w.row();
  assert.deepEqual([after.status, after.endReason, +after.terminatedAt, +after.attendanceCutoffAt], [ended.status, ended.endReason, +ended.terminatedAt, +ended.attendanceCutoffAt]);
});

// ── F-1 regression (D-R112): two-person termination is unchanged after a reject / correct / same-reviewer approve cycle ──

test('F-1: the reviewer who rejected and then approved the corrected terms may propose termination, never approve it; an independent second admin does', async () => {
  const g = await gym();
  const ownerId = await user('gym_operator', { gymIds: [g] });
  const owner = { id: ownerId, role: 'owner', gymIds: [g] };
  const [x, y] = [await admin(), await admin()];
  const startDay = R.eatDay(new Date(Date.now() + DAY));
  const T0 = R.eatDayBounds(startDay).start;
  let now = new Date();
  const clock = () => now;
  const svc = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const enrol = createLoyaltyEnrolmentService({ db, gymGate, flags: loyaltyFlags, now: clock });
  const rec = createLoyaltyReconcileService({ db, stamps: createLoyaltyStampService({ db, flags: loyaltyFlags, now: clock, log: silent }), flags: loyaltyFlags, now: clock, log: silent });
  const life = createLoyaltyLifecycleService({ db, gymGate, flags: loyaltyFlags, now: clock, reconciler: rec });
  let c = (await svc.createDraft({ actor: owner, gymId: g, body: {
    name: bi('Visit 3 times'), description: bi('A stamp per visit'), rewardName: bi('Gym towel'), rewardDescription: bi('One towel'), terms: bi('One reward per member.'),
    stampsRequired: 3, rewardValidityDays: 30, inventoryTotal: 10, estimatedCostTzs: 15000, startsAt: startDay, endsAt: R.eatDay(new Date(+T0 + 19 * DAY + 12 * HOUR)), welcomeCredits: 0, passWindowDays: 30 } })).campaign;
  c = (await svc.submit({ actor: owner, gymId: g, campaignId: c.id, body: { version: c.version } })).campaign;
  const rj = await svc.reject({ actor: x.actor, campaignId: c.id, body: { version: c.version, reasonCategory: 'reward_details', reason: 'The reward terms need one change',
    requiredChanges: [{ field: 'terms', message: 'State one reward per member' }] } });
  assert.ok(rj.campaign, JSON.stringify(rj));
  const ed = await svc.editDraft({ actor: owner, gymId: g, campaignId: c.id, body: { version: rj.campaign.version, terms: bi('One reward per member. Not transferable.') } });
  assert.ok(ed.campaign, JSON.stringify(ed));
  c = (await svc.submit({ actor: owner, gymId: g, campaignId: c.id, body: { version: ed.campaign.version } })).campaign;
  const ap = await svc.approve({ actor: x.actor, campaignId: c.id, body: { version: c.version } });
  assert.ok(ap.campaign, `the same independent reviewer approves the corrected terms: ${JSON.stringify(ap)}`);
  now = new Date(+T0 + 60_000);
  process.env.LOYALTY_LIFECYCLE = 'true'; await life.run(); delete process.env.LOYALTY_LIFECYCLE;
  const approved = await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first();
  const u = await user('member');
  await db('Subscription').insert({ id: uid('sub'), memberId: u, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: new Date(+T0 - 5 * DAY), cycleStartedAt: new Date(+T0 - 5 * DAY),
    renewsAt: new Date(+T0 + 60 * DAY), expiresAt: new Date(+T0 + 60 * DAY), homeGymId: g, createdAt: new Date(+T0 - 5 * DAY) });
  const j = await enrol.enrol({ actor: { id: u, role: 'member' }, campaignId: c.id, body: { termsId: approved.id, acceptTerms: true, consentVersion: R.LOYALTY_CONSENT_VERSION, idempotencyKey: uid('join') } });
  assert.ok(j.enrolment, JSON.stringify(j));
  const w = { c, svc, row: () => db('LoyaltyCampaign').where({ id: c.id }).first() };
  const t = (await propose(w, x)).termination;
  assert.ok(t, 'the earlier reviewer may propose');
  assert.ok((await approve(w, x, t)).error, 'never approves their own proposal');
  const ok = await approve(w, y, t);
  assert.ok(ok.campaign, JSON.stringify(ok));
  assert.ok((await w.row()).terminatedAt);
  const fin = await db('LoyaltyCampaignTerms').where({ id: approved.id }).first();
  assert.deepEqual([fin.createdBy, fin.submittedBy, fin.decidedBy], [ownerId, ownerId, x.id], 'author, submitter and approving reviewer kept through the termination');
});

test('D-R132 / D-R131: while FitFlex reviews a possible termination the gym sees a neutral note and one primary status, never the allegation', async () => {
  const w = await world();
  await w.joined(await w.member(), w.at(0, 8));
  w.set(w.at(1, 8));
  const a1 = await admin();
  const GYM = `/owner/loyalty/gyms/${w.g}`;
  const before = (await hit('GET', `${GYM}/campaigns/${w.c.id}`, w.claims.owner)).body.campaign;
  assert.deepEqual([before.terminationReview, before.restrictions, before.primaryStatus, before.operations],
    [null, [], 'active', { enrolment: true, earning: true, redemption: true }]);
  const t = (await propose(w, a1)).termination;
  assert.ok(t?.id, 'proposed');
  for (const who of ['owner', 'manager']) {
    const one = await hit('GET', `${GYM}/campaigns/${w.c.id}`, w.claims[who]);
    assert.equal(one.status, 200, JSON.stringify(one.body));
    const c = one.body.campaign;
    assert.deepEqual(Object.keys(c.terminationReview).sort(), ['since', 'underReview']);
    assert.deepEqual([c.terminationReview.underReview, c.restrictions, c.primaryStatus, c.status], [true, ['termination_review'], 'termination_review', 'active'],
      'a proposal alone does not suspend the campaign');
    assert.deepEqual(c.operations, { enrolment: true, earning: true, redemption: true });
    const list = await hit('GET', `${GYM}/campaigns`, w.claims[who]);
    assert.equal(list.body.campaigns.find(x => x.id === w.c.id).terminationReview?.underReview, true);
    const ov = await hit('GET', `${GYM}/campaign-overview`, w.claims[who]);
    const row = ov.body.overview.campaigns.find(x => x.id === w.c.id);
    assert.deepEqual([row.terminationReview?.underReview, row.primaryStatus, row.terminated, row.outstandingCommitments], [true, 'termination_review', false, 1]);
    const notices = await hit('GET', `${GYM}/campaign-notices`, w.claims[who]);
    assert.ok(notices.body.notices.items.some(n => n.kind === 'termination_under_review'), 'the notice is there');
    const history = await hit('GET', `${GYM}/campaigns/${w.c.id}/history`, w.claims[who]);
    for (const [label, body] of [['campaign', one.body], ['list', list.body], ['overview', ov.body], ['notices', notices.body], ['history', history.body]]) {
      const text = JSON.stringify(body);
      for (const secret of ['suspected_fraud', 'absent members', 'staff-entered', a1.id, '"initiatedBy"', '"explanation"', '"impactFingerprint"']) {
        assert.equal(text.includes(secret), false, `${who} ${label} carries ${secret}`);
      }
    }
  }
  // The redeem-only desk account has no campaign management view at all.
  assert.equal((await hit('GET', `${GYM}/campaigns/${w.c.id}`, w.claims.redeemer)).status, 403);
  // Withdrawn by its initiator: the note goes and the campaign is simply active again.
  assert.equal((await w.svc.withdrawTermination({ actor: a1.actor, campaignId: w.c.id, body: { terminationId: t.id, reason: 'Checked, no action needed' } })).termination.status, 'withdrawn');
  const after = (await hit('GET', `${GYM}/campaigns/${w.c.id}`, w.claims.owner)).body.campaign;
  assert.deepEqual([after.terminationReview, after.primaryStatus], [null, 'active']);
});
