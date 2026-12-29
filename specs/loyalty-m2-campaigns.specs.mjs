// FitFlex Rewards (Loyalty) · M2 — campaign management (partner), approval and governance (admin), lifecycle,
// inventory, audit and financial isolation. Routes are mounted the way bfast does, against the real Postgres store
// (isolated CI database only, synthetic gyms and people). docs/loyalty-m2-campaign-management.md.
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
import { eatDayBounds } from '../src/shared/loyalty-rules.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';
import { markRedeemed } from './support/loyalty-redeemed-fixture.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty M2 specs run only with FITFLEX_USE_CI_DB=1');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const DAY = 86_400_000;
const OTHER_FLAGS = ['GYM_COMMERCE_GATE'];
const made = { users: [], gyms: [], persons: [] };
const C = {};
let server; let base;

// ── fixtures ──────────────────────────────────────────────────────────────────
async function gym({ enabled = true, suspended = false, allowedCategories = ['direct'] } = {}) {
  const id = uid('gym_ly2c');
  await db('Gym').insert({ id, name: `Loyalty M2 Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  if (suspended) await db('Gym').where({ id }).update({ commercialStatus: 'suspended' });
  if (enabled) await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories, version: 1, updatedBy: 'spec_admin', reason: 'spec gym (synthetic)' });
  return id;
}
async function user(userType, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName: `Loyalty M2 ${userType}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function hit(method, url, claims, body, headers = {}) {
  const h = { 'content-type': 'application/json', ...headers, ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) };
  const res = await fetch(`${base}${url}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
const P = gymId => `/owner/loyalty/gyms/${gymId}/campaigns`;
const A = '/admin/loyalty/campaigns';
const bi = en => ({ en, sw: `[SW-PENDING] ${en}` });
const draftBody = (extra = {}) => ({
  name: bi('Visit 10 times'), description: bi('Collect a stamp per visit'), rewardName: bi('Gym towel'), rewardDescription: bi('One FitFlex towel'),
  terms: bi('One reward per member. Not transferable. No cash value.'), startsAt: new Date(Date.now() + DAY).toISOString(),
  endsAt: new Date(Date.now() + 60 * DAY).toISOString(), stampsRequired: 10, rewardValidityDays: 30, inventoryTotal: 20, estimatedCostTzs: 15000, ...extra,
});
const create = async (claims, gymId, extra) => hit('POST', P(gymId), claims, draftBody(extra));
async function submitted(claims, gymId, extra) {
  const c = (await create(claims, gymId, extra)).body.campaign;
  return (await hit('POST', `${P(gymId)}/${c.id}/submit`, claims, { version: c.version })).body.campaign;
}
async function approved(gymId, extra) {
  const c = await submitted(C.ownerA, gymId === C.gymA ? gymId : gymId, extra);
  const r = await hit('POST', `${A}/${c.id}/approve`, C.admin, { version: c.version, reason: 'Pilot rules checked' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.campaign;
}
const row = id => db('LoyaltyCampaign').where({ id }).first();
/** Members with one reward each, moved to the given statuses (synthetic). */
async function seedRewards(campaignId, gymId, termsId, statuses, { joinedAt = new Date() } = {}) {
  const ids = [];
  for (const s of statuses) {
    const u = await user('member');
    const e = uid('len');
    await db('LoyaltyEnrolment').insert({ id: e, campaignId, termsId, userId: u, joinedAt, consentVersion: 'loyalty-consent-draft-1' });
    const r = uid('lrw');
    await db('LoyaltyReward').insert({ id: r, campaignId, enrolmentId: e, userId: u, gymId });
    const issue = () => db('LoyaltyReward').where({ id: r }).update({ status: 'issued', issuedAt: new Date(), expiresAt: new Date(Date.now() + 30 * DAY) });
    if (s === 'released') await db('LoyaltyReward').where({ id: r }).update({ status: 'released', releasedAt: new Date(), releaseReason: 'member_left' });
    if (['issued', 'under_review', 'redeemed', 'expired', 'voided'].includes(s)) await issue();
    if (s === 'under_review') await db('LoyaltyReward').where({ id: r }).update({ status: 'under_review' });
    if (s === 'redeemed') await markRedeemed(db, { id: r });
    if (s === 'expired') await db('LoyaltyReward').where({ id: r }).update({ status: 'expired' });
    if (s === 'voided') await db('LoyaltyReward').where({ id: r }).update({ status: 'voided', voidedBy: 'spec_admin', voidReason: 'spec' });
    ids.push({ r, e, u, s });
  }
  return ids;
}
async function moneyCounts() {
  const { rows } = await db.raw(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
    AND table_name ~* '(checkin|subscription|payment|payout|settlement|invoice|benefitconsumption|passpurchase|wallet)' ORDER BY 1`);
  const out = {};
  for (const { table_name: t } of rows) out[t] = Number((await db(t).count({ n: '*' }).first()).n);
  return out;
}

before(async () => {
  process.env.LOYALTY = 'true'; process.env.LOYALTY_CAMPAIGNS = 'true';
  C.gymA = await gym(); C.gymB = await gym(); C.gymOff = await gym({ enabled: false }); C.gymSusp = await gym({ suspended: true });
  const person = uid('per');
  await db('Person').insert({ id: person }); made.persons.push(person);
  C.ownerAId = await user('gym_operator', { gymIds: [C.gymA], personId: person });
  C.ownerA = { sub: C.ownerAId, userType: 'gym_operator', gymIds: [C.gymA] };
  C.ownerB = { sub: await user('gym_operator', { gymIds: [C.gymB] }), userType: 'gym_operator', gymIds: [C.gymB] };
  C.managerA = { sub: await user('gym_staff', { gymIds: [C.gymA], aclPermissions: ['loyalty_manage'] }), userType: 'gym_staff', gymIds: [C.gymA], aclPermissions: ['loyalty_manage'] };
  C.redeemerA = { sub: await user('gym_staff', { gymIds: [C.gymA], aclPermissions: ['loyalty_redeem'] }), userType: 'gym_staff', gymIds: [C.gymA], aclPermissions: ['loyalty_redeem'] };
  C.staffA = { sub: await user('gym_staff', { gymIds: [C.gymA], aclPermissions: ['members', 'checkins'] }), userType: 'gym_staff', gymIds: [C.gymA], aclPermissions: ['members', 'checkins'] };
  C.ownerOff = { sub: await user('gym_operator', { gymIds: [C.gymOff, C.gymSusp] }), userType: 'gym_operator', gymIds: [C.gymOff, C.gymSusp] };
  C.member = { sub: await user('member'), userType: 'member' };
  C.adminId = await user('admin', { portalUser: true, aclPermissions: ['loyalty'] });
  C.admin = { sub: C.adminId, userType: 'admin', portalUser: true, aclPermissions: ['loyalty'] };
  C.admin2 = { sub: await user('admin', { portalUser: true, aclPermissions: ['loyalty'] }), userType: 'admin', portalUser: true, aclPermissions: ['loyalty'] };
  C.adminNoScope = { sub: await user('admin', { portalUser: true, aclPermissions: ['gyms'] }), userType: 'admin', portalUser: true, aclPermissions: ['gyms'] };
  // The same person as owner A, signed in as an admin: may not approve gym A's campaigns.
  C.adminSamePerson = { sub: await user('admin', { portalUser: true, aclPermissions: ['loyalty'], personId: person }), userType: 'admin', portalUser: true, aclPermissions: ['loyalty'] };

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

beforeEach(() => {
  for (const f of [...LOYALTY_FLAGS, ...OTHER_FLAGS]) delete process.env[f];
  process.env.LOYALTY = 'true'; process.env.LOYALTY_CAMPAIGNS = 'true';
});

after(async () => {
  for (const f of [...LOYALTY_FLAGS, ...OTHER_FLAGS]) delete process.env[f];
  // Test teardown only: append-only and no-delete guards bypassed with session_replication_role (isolated CI database).
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    const c = trx('LoyaltyCampaign').whereIn('gymId', made.gyms).select('id');
    await trx('LoyaltyRewardExpiryAdjustment').whereIn('rewardId', trx('LoyaltyReward').whereIn('gymId', made.gyms).select('id')).del();
    await trx('LoyaltyRedemptionInterruption').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyEnrolmentAttempt').whereIn('campaignId', c).del();
    await trx('LoyaltyStampDayClaim').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyStampEntry').whereIn('gymId', made.gyms).del();
    for (const t of ['LoyaltyRedemptionCorrection', 'LoyaltyRedemption', 'LoyaltyRedemptionValidation', 'LoyaltyRedemptionCredential']) await trx(t).whereIn('rewardId', trx('LoyaltyReward').whereIn('gymId', made.gyms).select('id')).del(); // M6a evidence
    await trx('LoyaltyReward').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyEnrolment').whereIn('campaignId', c).del();
    await trx('LoyaltyCampaignTerms').whereIn('campaignId', c).del();
    await trx('LoyaltyEvent').whereIn('gymId', made.gyms).del();
    const ids = (await c).map(r => r.id);
    await trx('LoyaltyCampaign').whereIn('id', ids).del();
    await trx('LoyaltyReconcileRun').whereIn('campaignId', ids).del();
    await trx('LoyaltyGymEnablement').whereIn('gymId', made.gyms).del();
  });
  await db('AuditLog').where('action', 'like', 'loyalty.campaign%').whereIn('actor', [...made.users, 'system:loyalty-lifecycle']).del();
  await db('User').whereIn('id', made.users).del();
  await db('Person').whereIn('id', made.persons).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await new Promise(resolve => server.close(resolve));
  await db.destroy();
});

// ── Flags ─────────────────────────────────────────────────────────────────────

test('flags: off by default; campaign routes need LOYALTY and LOYALTY_CAMPAIGNS; the processor needs LOYALTY_LIFECYCLE', async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  assert.equal(loyaltyFlags().campaigns, false); assert.equal(loyaltyFlags().lifecycle, false);
  assert.equal((await hit('GET', P(C.gymA), C.ownerA)).status, 404);
  process.env.LOYALTY = 'true';
  for (const [m, u, who] of [['GET', P(C.gymA), C.ownerA], ['POST', P(C.gymA), C.ownerA], ['GET', A, C.admin], ['GET', '/admin/loyalty/commitments', C.admin]]) {
    const r = await hit(m, u, who, m === 'POST' ? draftBody() : undefined);
    assert.deepEqual([r.status, r.body.error], [404, 'feature_disabled'], `${m} ${u}`);
  }
  process.env.LOYALTY_CAMPAIGNS = 'true';
  process.env.LOYALTY_CAMPAIGNS_X = 'true'; delete process.env.LOYALTY_CAMPAIGNS_X;
  assert.equal(loyaltyFlags().campaigns, true);
  const run = await hit('POST', '/admin/loyalty/lifecycle/run', C.admin);
  assert.deepEqual([run.status, run.body.error], [409, 'lifecycle_disabled']);
  // Sub-flags without the umbrella do nothing.
  delete process.env.LOYALTY;
  process.env.LOYALTY_LIFECYCLE = 'true';
  assert.equal(loyaltyFlags().campaigns, false); assert.equal(loyaltyFlags().lifecycle, false);
});

// ── Create / validate ─────────────────────────────────────────────────────────

test('create: a valid draft is saved with terms v1, a history event and an audit row carrying the request id', async () => {
  const r = await hit('POST', P(C.gymA), C.ownerA, draftBody(), { 'x-request-id': 'req-spec-create-1' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const c = r.body.campaign;
  assert.equal(c.status, 'draft'); assert.equal(c.gymId, C.gymA); assert.equal(c.openTerms.version, 1); assert.equal(c.openTerms.status, 'draft');
  assert.equal(c.fundedBy, 'partner'); assert.equal(c.openTerms.rewardType, 'in_kind'); assert.equal(c.openTerms.rewardsPerMember, 1); assert.equal(c.openTerms.maxStampsPerDay, 1);
  assert.deepEqual(c.openTerms.eligibleCategories, ['direct']);
  assert.deepEqual([...c.openTerms.qualifyingSources].sort(), ['gym_qr_by_member', 'member_qr_by_staff', 'web_gym_qr_by_member']);
  const ev = await db('LoyaltyEvent').where({ campaignId: c.id, entityType: 'campaign' }).first();
  assert.equal(ev.requestId, 'req-spec-create-1'); assert.equal(ev.actorId, C.ownerAId); assert.equal(ev.toState, 'draft');
  const au = await db('AuditLog').where({ target: c.id, action: 'loyalty.campaign_created' }).first();
  assert.equal(au.actor, C.ownerAId); assert.equal(au.after.requestId, 'req-spec-create-1'); assert.equal(au.after.gymId, C.gymA);
  // EAT day strings: the whole EAT day.
  const d = await hit('POST', P(C.gymA), C.ownerA, draftBody({ startsAt: '2030-02-01', endsAt: '2030-02-28' }));
  assert.equal(d.body.campaign.startsAt, '2030-01-31T21:00:00.000Z');
  assert.equal(d.body.campaign.endsAt, '2030-02-28T21:00:00.000Z');
});

test('create: bad dates, inventory, missing Swahili terms, unsupported rewards, trainer or disallowed categories and manual visits are refused', async () => {
  const bad = async (extra, pathName, code) => {
    const r = await create(C.ownerA, C.gymA, extra);
    assert.equal(r.status, 422, `${pathName}: ${JSON.stringify(r.body)}`);
    assert.ok(r.body.fields.some(f => f.path === pathName && (!code || f.code === code)), `${pathName}/${code}: ${JSON.stringify(r.body.fields)}`);
  };
  await bad({ endsAt: new Date(Date.now() - DAY).toISOString() }, 'endsAt', 'before_start');
  await bad({ startsAt: new Date(Date.now() - 2 * DAY).toISOString() }, 'startsAt', 'in_past');
  await bad({ endsAt: new Date(Date.now() + 400 * DAY).toISOString() }, 'endsAt', 'too_long');
  await bad({ inventoryTotal: 0 }, 'inventoryTotal', 'out_of_range');
  await bad({ inventoryTotal: 100001 }, 'inventoryTotal', 'out_of_range');
  await bad({ terms: { en: 'English only' } }, 'terms', 'en_and_sw_required');
  await bad({ terms: undefined }, 'terms', 'required');
  await bad({ rewardType: 'voucher' }, 'rewardType', 'not_allowed');
  await bad({ cashValue: 10000 }, 'cashValue', 'not_allowed');
  await bad({ transferable: true }, 'transferable', 'not_allowed');
  await bad({ eligibleCategories: ['trainer'] }, 'eligibleCategories', 'trainer_excluded');
  await bad({ eligibleCategories: ['platform_pass'] }, 'eligibleCategories', 'category_not_allowed');
  await bad({ qualifyingSources: ['owner_manual'] }, 'qualifyingSources', 'manual_not_allowed');
  await bad({ stampsRequired: 1 }, 'stampsRequired', 'out_of_range');
});

test('create: a gym FitFlex has not enabled, or a suspended gym, cannot have campaigns', async () => {
  assert.deepEqual([(await create(C.ownerOff, C.gymOff)).status, (await create(C.ownerOff, C.gymOff)).body.error], [409, 'gym_not_enabled']);
  const s = await create(C.ownerOff, C.gymSusp);
  assert.deepEqual([s.status, s.body.error], [409, 'gym_not_eligible']);
});

// ── Permissions ───────────────────────────────────────────────────────────────

test('permissions: owner and loyalty_manage staff manage; redeem-only, other staff, members and admins on partner routes do not', async () => {
  assert.equal((await create(C.managerA, C.gymA)).status, 201);
  for (const who of [C.redeemerA, C.staffA]) {
    const r = await hit('GET', P(C.gymA), who);
    assert.deepEqual([r.status, r.body.error], [403, 'acl_forbidden'], JSON.stringify(r.body));
    assert.equal((await create(who, C.gymA)).status, 403);
  }
  assert.equal((await hit('GET', P(C.gymA), C.member)).status, 403);
  assert.equal((await hit('GET', P(C.gymA), C.admin)).status, 403);
  assert.equal((await hit('GET', P(C.gymA))).status, 401);
});

test('permissions: no cross-gym access — another gym\'s owner gets 403 on lists and 404 on campaigns', async () => {
  const c = (await create(C.ownerA, C.gymA)).body.campaign;
  assert.deepEqual([(await hit('GET', P(C.gymA), C.ownerB)).status, (await hit('GET', P(C.gymA), C.ownerB)).body.error], [403, 'not_your_gym']);
  assert.equal((await create(C.ownerB, C.gymA)).status, 403);
  for (const [m, suffix, body] of [['GET', '', null], ['GET', '/history', null], ['GET', '/inventory', null], ['POST', '/submit', { version: c.version }], ['POST', '/cancel', { version: c.version, reason: 'not mine' }]]) {
    assert.equal((await hit(m, `${P(C.gymA)}/${c.id}${suffix}`, C.ownerB, body)).status, 404, `gym A path ${suffix}`);
    assert.equal((await hit(m, `${P(C.gymB)}/${c.id}${suffix}`, C.ownerB, body)).status, 404, `own gym path ${suffix}`);
  }
  assert.equal((await row(c.id)).status, 'draft');
});

test('permissions: admin routes need the loyalty ACL; the processor too', async () => {
  for (const [m, u] of [['GET', A], ['GET', '/admin/loyalty/commitments'], ['POST', '/admin/loyalty/lifecycle/run']]) {
    assert.equal((await hit(m, u, C.adminNoScope)).status, 403, u);
    assert.equal((await hit(m, u, C.ownerA)).status, 403, u);
  }
});

// ── Submission, approval, rejection ──────────────────────────────────────────

test('submit and approve: one live campaign per gym; a campaign never becomes active without FitFlex approval', async () => {
  const g = await gym();
  const owner = { sub: await user('gym_operator', { gymIds: [g] }), userType: 'gym_operator', gymIds: [g] };
  const c1 = (await create(owner, g)).body.campaign;
  const c2 = (await create(owner, g)).body.campaign;
  const s1 = await hit('POST', `${P(g)}/${c1.id}/submit`, owner, { version: c1.version });
  assert.equal(s1.body.campaign.status, 'pending_approval');
  assert.equal(s1.body.campaign.openTerms.status, 'pending_approval');
  const s2 = await hit('POST', `${P(g)}/${c2.id}/submit`, owner, { version: c2.version });
  assert.deepEqual([s2.status, s2.body.error], [409, 'active_campaign_exists']);
  // The partner cannot approve or activate.
  assert.equal((await hit('POST', `${A}/${c1.id}/approve`, owner, { version: 2 })).status, 403);
  const ap = await hit('POST', `${A}/${c1.id}/approve`, C.admin, { version: s1.body.campaign.version });
  assert.equal(ap.body.campaign.status, 'scheduled');
  assert.equal(ap.body.campaign.currentTerms.status, 'approved');
  assert.equal(ap.body.campaign.currentTerms.decidedBy, C.adminId);
});

test('submit: concurrent submissions of two drafts for one gym — exactly one wins', async () => {
  const g = await gym();
  const owner = { sub: await user('gym_operator', { gymIds: [g] }), userType: 'gym_operator', gymIds: [g] };
  const a = (await create(owner, g)).body.campaign;
  const b = (await create(owner, g)).body.campaign;
  const rs = await Promise.all([a, b].map(c => hit('POST', `${P(g)}/${c.id}/submit`, owner, { version: c.version })));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409]);
  assert.equal(rs.find(r => r.status === 409).body.error, 'active_campaign_exists');
});

test('approve: concurrent approvals — one succeeds, the other gets version_conflict; no double events', async () => {
  const c = await submitted(C.ownerA, await (async () => C.gymB)().then(() => C.gymA));
  const rs = await Promise.all([C.admin, C.admin2].map(a => hit('POST', `${A}/${c.id}/approve`, a, { version: c.version })));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409]);
  assert.equal(Number((await db('LoyaltyEvent').where({ campaignId: c.id, entityType: 'campaign', toState: 'scheduled' }).count({ n: '*' }).first()).n), 1);
  // Clean up the live slot for later tests on gym A.
  const cur = await row(c.id);
  await hit('POST', `${A}/${c.id}/cancel`, C.admin, { version: cur.version, reason: 'spec cleanup' });
});

test('approve: nobody approves a campaign of a gym they are connected to (same person as the owner)', async () => {
  const c = await submitted(C.ownerA, C.gymA);
  const r = await hit('POST', `${A}/${c.id}/approve`, C.adminSamePerson, { version: c.version });
  assert.deepEqual([r.status, r.body.error], [403, 'self_approval']);
  assert.equal((await row(c.id)).status, 'pending_approval');
  await hit('POST', `${A}/${c.id}/cancel`, C.admin, { version: c.version, reason: 'spec cleanup' });
});

test('reject: needs a reason; the campaign goes back to draft (shown rejected) with an editable copy, and can be resubmitted', async () => {
  const c = await submitted(C.ownerA, C.gymA);
  assert.equal((await hit('POST', `${A}/${c.id}/reject`, C.admin, { version: c.version })).status, 422);
  const r = await hit('POST', `${A}/${c.id}/reject`, C.admin, { version: c.version, reason: 'Reward description unclear', reasonCategory: 'reward_details', requiredChanges: [{ message: 'Describe the reward clearly' }] });
  assert.equal(r.body.campaign.status, 'draft'); assert.equal(r.body.campaign.displayStatus, 'rejected');
  assert.equal(r.body.campaign.openTerms.version, 2); assert.equal(r.body.campaign.openTerms.status, 'draft');
  const v1 = await db('LoyaltyCampaignTerms').where({ campaignId: c.id, version: 1 }).first();
  assert.equal(v1.status, 'rejected'); assert.equal(v1.decisionReason, 'Reward description unclear');
  const e = await hit('PUT', `${P(C.gymA)}/${c.id}/draft`, C.ownerA, { version: r.body.campaign.version, rewardDescription: bi('One FitFlex branded towel') });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  const s = await hit('POST', `${P(C.gymA)}/${c.id}/submit`, C.ownerA, { version: e.body.campaign.version });
  assert.equal(s.body.campaign.status, 'pending_approval');
  await hit('POST', `${A}/${c.id}/cancel`, C.admin, { version: s.body.campaign.version, reason: 'spec cleanup' });
});

test('withdraw, validate and conflicting updates', async () => {
  const c = (await create(C.ownerA, C.gymA)).body.campaign;
  const v = await hit('POST', `${P(C.gymA)}/${c.id}/validate`, C.ownerA);
  assert.deepEqual(v.body, { valid: true, fields: [] });
  const e1 = await hit('PUT', `${P(C.gymA)}/${c.id}/draft`, C.ownerA, { version: c.version, stampsRequired: 8 });
  assert.equal(e1.status, 200);
  const stale = await hit('PUT', `${P(C.gymA)}/${c.id}/draft`, C.managerA, { version: c.version, stampsRequired: 12 });
  assert.deepEqual([stale.status, stale.body.error], [409, 'version_conflict']);
  const rs = await Promise.all([6, 7].map(n => hit('PUT', `${P(C.gymA)}/${c.id}/draft`, C.ownerA, { version: e1.body.campaign.version, stampsRequired: n })));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409]);
  const cur = await row(c.id);
  const s = await hit('POST', `${P(C.gymA)}/${c.id}/submit`, C.ownerA, { version: cur.version });
  // M7-1A (D-R92): only the owner withdraws; the manager is refused and nothing changes.
  const mw = await hit('POST', `${P(C.gymA)}/${c.id}/withdraw`, C.managerA, { version: s.body.campaign.version });
  assert.deepEqual([mw.status, mw.body.error], [403, 'owner_required']);
  const w = await hit('POST', `${P(C.gymA)}/${c.id}/withdraw`, C.ownerA, { version: s.body.campaign.version });
  assert.equal(w.body.campaign.status, 'draft');
  assert.equal((await db('LoyaltyCampaignTerms').where({ campaignId: c.id, version: 1 }).first()).status, 'withdrawn');
  assert.equal(w.body.campaign.openTerms.version, 2);
  assert.equal(w.body.campaign.openTerms.stampsRequired, cur ? (await db('LoyaltyCampaignTerms').where({ campaignId: c.id, version: 1 }).first()).stampsRequired : null);
});

// ── Versioning ────────────────────────────────────────────────────────────────

test('versioning: approved terms stay; a revision needs approval, applies to future enrolments only, and pending changes do not touch the running campaign', async () => {
  const g = await gym();
  const owner = { sub: await user('gym_operator', { gymIds: [g] }), userType: 'gym_operator', gymIds: [g] };
  const c0 = (await create(owner, g)).body.campaign;
  const s0 = (await hit('POST', `${P(g)}/${c0.id}/submit`, owner, { version: c0.version })).body.campaign;
  const c = (await hit('POST', `${A}/${c0.id}/approve`, C.admin, { version: s0.version })).body.campaign;
  const v1 = c.currentTerms;
  const [member] = await seedRewards(c.id, g, v1.id, ['reserved']);
  // Refused changes.
  for (const [body, p, code] of [[{ startsAt: new Date(Date.now() + 3 * DAY).toISOString() }, 'startsAt', 'not_changeable'], [{ inventoryTotal: 99 }, 'inventoryTotal', 'use_inventory_operation'],
    [{ endsAt: new Date(Date.now() + 10 * DAY).toISOString() }, 'endsAt', 'cannot_shorten'], [{ rewardType: 'voucher' }, 'rewardType', 'not_changeable']]) {
    const r = await hit('POST', `${P(g)}/${c.id}/revisions`, owner, { version: c.version, ...body });
    assert.equal(r.status, 422, JSON.stringify(r.body)); assert.ok(r.body.fields.some(f => f.path === p && f.code === code), JSON.stringify(r.body));
  }
  assert.deepEqual([(await hit('POST', `${P(g)}/${c.id}/revisions`, owner, { version: c.version })).body.error], ['no_changes']);
  const later = new Date(Date.now() + 90 * DAY).toISOString();
  const rv = await hit('POST', `${P(g)}/${c.id}/revisions`, owner, { version: c.version, stampsRequired: 12, endsAt: later, name: bi('Visit 12 times') });
  assert.equal(rv.status, 201, JSON.stringify(rv.body));
  assert.deepEqual([...rv.body.material].sort(), ['endsAt', 'stampsRequired']);
  assert.equal(rv.body.campaign.currentTerms.stampsRequired, 10, 'draft revision does not change the running terms');
  assert.equal((await hit('POST', `${P(g)}/${c.id}/revisions`, owner, { version: rv.body.campaign.version, stampsRequired: 14 })).body.error, 'revision_open');
  const sub = await hit('POST', `${P(g)}/${c.id}/submit`, owner, { version: rv.body.campaign.version });
  assert.equal(sub.body.campaign.status, 'scheduled', 'the campaign keeps running while the revision waits');
  assert.equal(sub.body.campaign.currentTerms.id, v1.id);
  assert.equal(sub.body.campaign.endsAt, c.endsAt, 'end date unchanged until approval');
  const ap = await hit('POST', `${A}/${c.id}/approve`, C.admin, { version: sub.body.campaign.version });
  assert.equal(ap.body.campaign.currentTerms.version, 2); assert.equal(ap.body.campaign.currentTerms.stampsRequired, 12);
  assert.equal(ap.body.campaign.endsAt, later);
  assert.equal((await db('LoyaltyCampaignTerms').where({ id: v1.id }).first()).status, 'superseded');
  // The member who joined under v1 keeps v1.
  assert.equal((await db('LoyaltyEnrolment').where({ id: member.e }).first()).termsId, v1.id);
  // Approved terms cannot be edited (database).
  await assert.rejects(db('LoyaltyCampaignTerms').where({ id: ap.body.campaign.currentTerms.id }).update({ stampsRequired: 2 }), /cannot be edited/);
  // A rejected revision leaves the campaign as it was.
  const rv2 = await hit('POST', `${P(g)}/${c.id}/revisions`, owner, { version: ap.body.campaign.version, rewardValidityDays: 10 });
  const sub2 = await hit('POST', `${P(g)}/${c.id}/submit`, owner, { version: rv2.body.campaign.version });
  const rj = await hit('POST', `${A}/${c.id}/reject`, C.admin, { version: sub2.body.campaign.version, reason: 'Shorter validity disadvantages members', reasonCategory: 'reward_details', requiredChanges: [{ message: 'Describe the reward clearly' }] });
  assert.equal(rj.body.campaign.status, 'scheduled'); assert.equal(rj.body.campaign.currentTerms.rewardValidityDays, 30);
  const hist = await hit('GET', `${P(g)}/${c.id}/history`, owner);
  assert.ok(hist.body.history.some(h => h.entityType === 'terms' && h.to === 'superseded'));
  const adminView = await hit('GET', `${A}/${c.id}`, C.admin);
  assert.equal(adminView.body.campaign.termsVersions.length, 3);
});

// ── Pause, suspension ─────────────────────────────────────────────────────────

test('pause and suspension: partner pauses and resumes their own pause; FitFlex holds are lifted only by FitFlex; blocking holds open a redemption interruption', async () => {
  const g = await gym();
  const owner = { sub: await user('gym_operator', { gymIds: [g] }), userType: 'gym_operator', gymIds: [g] };
  const c0 = (await create(owner, g)).body.campaign;
  const s0 = (await hit('POST', `${P(g)}/${c0.id}/submit`, owner, { version: c0.version })).body.campaign;
  let c = (await hit('POST', `${A}/${c0.id}/approve`, C.admin, { version: s0.version })).body.campaign;
  c = (await hit('POST', `${P(g)}/${c.id}/pause`, owner, { version: c.version, reasonCategory: 'temporary_closure', reason: 'Renovation week' })).body.campaign;
  assert.deepEqual([c.status, c.holdKind, c.redemptionWhileHeld, c.holdReasonCategory], ['paused', 'voluntary', 'allowed', 'temporary_closure']);
  c = (await hit('POST', `${P(g)}/${c.id}/resume`, owner, { version: c.version })).body.campaign;
  assert.equal(c.status, 'active');
  const bad = await hit('POST', `${A}/${c.id}/suspend`, C.admin, { version: c.version, reason: 'x', holdKind: 'voluntary' });
  assert.equal(bad.status, 422);
  c = (await hit('POST', `${A}/${c.id}/suspend`, C.admin, { version: c.version, reason: 'Visits look duplicated', holdKind: 'suspected_fraud' })).body.campaign;
  assert.deepEqual([c.status, c.holdBy, c.holdKind, c.redemptionWhileHeld], ['paused', 'admin', 'suspected_fraud', 'blocked']);
  assert.equal(Number((await db('LoyaltyRedemptionInterruption').where({ campaignId: c.id }).whereNull('endedAt').count({ n: '*' }).first()).n), 1);
  const r = await hit('POST', `${P(g)}/${c.id}/resume`, owner, { version: c.version });
  assert.deepEqual([r.status, r.body.error], [403, 'admin_hold']);
  assert.equal((await hit('POST', `${A}/${c.id}/lift-suspension`, C.admin, { version: c.version })).status, 422, 'reason required');
  c = (await hit('POST', `${A}/${c.id}/lift-suspension`, C.admin, { version: c.version, reason: 'Checked: genuine visits' })).body.campaign;
  assert.equal(c.status, 'active');
  assert.equal(Number((await db('LoyaltyRedemptionInterruption').where({ campaignId: c.id }).whereNull('endedAt').count({ n: '*' }).first()).n), 0);
  c = (await hit('POST', `${A}/${c.id}/suspend`, C.admin, { version: c.version, reason: 'Gym closed for good', holdKind: 'permanent_closure' })).body.campaign;
  const lift = await hit('POST', `${A}/${c.id}/lift-suspension`, C.admin, { version: c.version, reason: 'try' });
  assert.deepEqual([lift.status, lift.body.error], [409, 'closure_permanent']);
  const ev = await db('LoyaltyEvent').where({ campaignId: c.id, entityType: 'campaign', toState: 'paused' }).orderBy('at', 'desc').first();
  assert.equal(ev.data.holdKind, 'permanent_closure'); assert.equal(ev.actorRole, 'admin');
});

// ── Inventory ─────────────────────────────────────────────────────────────────

test('inventory: increases only; never below commitments; reserved, issued, under-review and redeemed are counted and preserved', async () => {
  const g = await gym();
  const owner = { sub: await user('gym_operator', { gymIds: [g] }), userType: 'gym_operator', gymIds: [g] };
  const c0 = (await create(owner, g, { inventoryTotal: 8 })).body.campaign;
  const s0 = (await hit('POST', `${P(g)}/${c0.id}/submit`, owner, { version: c0.version })).body.campaign;
  let c = (await hit('POST', `${A}/${c0.id}/approve`, C.admin, { version: s0.version })).body.campaign;
  await seedRewards(c.id, g, c.currentTerms.id, ['reserved', 'reserved', 'issued', 'under_review', 'redeemed', 'released', 'expired', 'voided']);
  await db('LoyaltyEnrolmentAttempt').insert({ id: uid('lea'), campaignId: c.id, userId: (await user('member')), outcome: 'capacity_full' });
  const inv = (await hit('GET', `${P(g)}/${c.id}/inventory`, owner)).body.inventory;
  assert.deepEqual([inv.total, inv.committed, inv.available, inv.reservedProgressing, inv.issuedOutstanding, inv.underReview, inv.redeemed, inv.released, inv.expired, inv.voided],
    [8, 5, 3, 2, 1, 1, 1, 1, 1, 1]);
  assert.equal(inv.ok, true); assert.equal(inv.capacityRejected, 1); assert.equal(inv.zeroStampEnrolments, 8, 'every seeded enrolment is active and unstamped'); assert.equal(inv.inactivityForfeiture, 'none');
  c = await row(c.id);
  assert.deepEqual([(await hit('POST', `${P(g)}/${c.id}/inventory`, owner, { version: c.version, inventoryTotal: 6 })).body.error], ['not_an_increase']);
  assert.deepEqual([(await hit('POST', `${P(g)}/${c.id}/inventory`, owner, { version: c.version, inventoryTotal: 4 })).body.error], ['below_committed']);
  await assert.rejects(db('LoyaltyCampaign').where({ id: c.id }).update({ inventoryTotal: 6 }), /only be increased/);
  const rs = await Promise.all([10, 12].map(n => hit('POST', `${P(g)}/${c.id}/inventory`, C.ownerA.gymIds.includes(g) ? C.ownerA : owner, { version: c.version, inventoryTotal: n })));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409]);
  const after = await row(c.id);
  assert.ok([10, 12].includes(after.inventoryTotal)); assert.equal(after.committedCount, 5);
  assert.equal((await db('AuditLog').where({ target: c.id, action: 'loyalty.campaign_inventory_increased' }).count({ n: '*' }).first()).n, '1');
  // Commitments view.
  const cm = (await hit('GET', `/admin/loyalty/commitments?gymId=${g}`, C.admin)).body.commitments[0];
  assert.deepEqual([cm.committed, cm.reserved, cm.issued, cm.underReview, cm.redeemed, cm.estimatedPartnerCostOutstandingTzs], [5, 2, 1, 1, 1, 4 * 15000]);
});

// ── Cancellation ──────────────────────────────────────────────────────────────

test('cancel: owner only (or FitFlex); nothing committed → cancelled; with reservations → closing, and nothing is released early', async () => {
  const g = await gym();
  const owner = { sub: await user('gym_operator', { gymIds: [g] }), userType: 'gym_operator', gymIds: [g] };
  const manager = { sub: await user('gym_staff', { gymIds: [g], aclPermissions: ['loyalty_manage'] }), userType: 'gym_staff', gymIds: [g], aclPermissions: ['loyalty_manage'] };
  const d = (await create(owner, g)).body.campaign;
  assert.deepEqual([(await hit('POST', `${P(g)}/${d.id}/cancel`, manager, { version: d.version, reason: 'no' })).status], [403]);
  assert.equal((await hit('POST', `${P(g)}/${d.id}/cancel`, owner, { version: d.version })).status, 422);
  assert.equal((await hit('POST', `${P(g)}/${d.id}/cancel`, owner, { version: d.version, reason: 'Changed our mind' })).body.campaign.status, 'cancelled');
  const c0 = (await create(owner, g)).body.campaign;
  const s0 = (await hit('POST', `${P(g)}/${c0.id}/submit`, owner, { version: c0.version })).body.campaign;
  const c = (await hit('POST', `${A}/${c0.id}/approve`, C.admin, { version: s0.version })).body.campaign;
  const seeded = await seedRewards(c.id, g, c.currentTerms.id, ['reserved', 'issued']);
  const x = await hit('POST', `${P(g)}/${c.id}/cancel`, owner, { version: c.version, reason: 'Closing the programme' });
  assert.equal(x.body.campaign.status, 'closing'); assert.equal(x.body.campaign.endReason, 'cancelled'); assert.ok(x.body.campaign.attendanceCutoffAt);
  const statuses = (await db('LoyaltyReward').whereIn('id', seeded.map(s => s.r)).orderBy('id')).map(r => r.status).sort();
  assert.deepEqual(statuses, ['issued', 'reserved']);
  // The gym may start a new campaign while the old one closes.
  assert.equal((await submitted(owner, g)).status, 'pending_approval');
});

// ── Lifecycle processor ───────────────────────────────────────────────────────

test('lifecycle: activation at the EAT start, end → closing, no finalisation without reconciliation, then safe finalisation; repeated and concurrent runs change nothing twice', async () => {
  process.env.LOYALTY_LIFECYCLE = 'true';
  const g = await gym();
  const owner = { id: await user('gym_operator', { gymIds: [g] }), role: 'owner', gymIds: [g] };
  const admin = { id: C.adminId, role: 'admin' };
  // A synthetic campaign in early 2026 (before every other spec campaign), in EAT days.
  const T0 = new Date('2026-03-01T06:00:00Z');
  let clock = T0;
  const svc = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags, now: () => clock });
  const life = createLoyaltyLifecycleService({ db, gymGate, flags: loyaltyFlags, now: () => clock });
  const made1 = await svc.createDraft({ actor: owner, gymId: g, body: draftBody({ startsAt: '2026-03-02', endsAt: '2026-03-31' }) });
  assert.ok(made1.campaign, JSON.stringify(made1));
  let c = made1.campaign;
  c = (await svc.submit({ actor: owner, gymId: g, campaignId: c.id, body: { version: c.version } })).campaign;
  c = (await svc.approve({ actor: admin, campaignId: c.id, body: { version: c.version } })).campaign;
  assert.equal(c.status, 'scheduled');
  const start = eatDayBounds('2026-03-02').start; // 2026-03-01T21:00Z
  clock = new Date(+start - 60_000);
  assert.ok(!(await life.run()).activated.includes(c.id), 'not before 00:00 EAT');
  clock = new Date(+start + 60_000);
  const runs = await Promise.all([life.run(), life.run(), life.run()]);
  assert.equal(runs.filter(r => r.activated.includes(c.id)).length, 1, 'activated exactly once across concurrent runs');
  assert.equal((await row(c.id)).status, 'active');
  assert.equal((await life.run()).activated.includes(c.id), false, 'a repeated run changes nothing');
  const seeded = await seedRewards(c.id, g, (await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first()).id, ['reserved', 'issued', 'under_review', 'redeemed'], { joinedAt: new Date(+start + DAY) });
  // End reached (downtime: the run happens two days later).
  const end = eatDayBounds('2026-03-31').end;
  clock = new Date(+end + 2 * DAY);
  const closingRun = await life.run();
  assert.ok(closingRun.closed.includes(c.id));
  let cur = await row(c.id);
  assert.equal(cur.status, 'closing'); assert.equal(+new Date(cur.attendanceCutoffAt), +end, 'cut-off is the end, not the late run time');
  assert.ok(closingRun.awaitingReconciliation.some(a => a.campaignId === c.id && a.code === 'awaiting_reconciliation'));
  const untouched = async () => (await db('LoyaltyReward').whereIn('id', seeded.map(s => s.r))).map(r => r.status).sort();
  assert.deepEqual(await untouched(), ['issued', 'redeemed', 'reserved', 'under_review']);
  // A partial reconciliation run does not finalise.
  await db('LoyaltyReconcileRun').insert({ id: uid('lrr'), campaignId: c.id, sourceFingerprint: db.raw('loyalty_campaign_fingerprint(?)', [c.id]), trigger: 'admin_replay', requestedBy: 'spec_admin', windowFrom: start, windowTo: new Date(+end - DAY), status: 'finished', finalisable: true, openItems: 0, startedAt: new Date(+end + DAY), finishedAt: new Date(+end + DAY + 1000) });
  assert.ok((await life.run()).awaitingReconciliation.some(a => a.campaignId === c.id));
  assert.deepEqual(await untouched(), ['issued', 'redeemed', 'reserved', 'under_review']);
  // A covering run → finalised once; only the unused reservation is released; issued/under review/redeemed stay.
  await db('LoyaltyReconcileRun').insert({ id: uid('lrr'), campaignId: c.id, sourceFingerprint: db.raw('loyalty_campaign_fingerprint(?)', [c.id]), trigger: 'admin_replay', requestedBy: 'spec_admin', windowFrom: start, windowTo: end, status: 'finished', finalisable: true, openItems: 0, startedAt: new Date(+end + DAY), finishedAt: new Date(+end + DAY + 2000) });
  const fin = await Promise.all([life.run(), life.run()]);
  assert.equal(fin.filter(r => r.finalised.includes(c.id)).length, 1, 'finalised exactly once');
  cur = await row(c.id);
  assert.equal(cur.status, 'completed'); assert.ok(cur.finaliseRunId);
  assert.deepEqual(await untouched(), ['issued', 'redeemed', 'released', 'under_review']);
  assert.equal((await db('LoyaltyReward').where({ id: seeded[0].r }).first()).releaseReason, 'campaign_ended');
  assert.equal((await db('LoyaltyEnrolment').where({ id: seeded[0].e }).first()).status, 'ended');
  assert.equal(Number((await db('LoyaltyEvent').where({ campaignId: c.id, toState: 'completed' }).count({ n: '*' }).first()).n), 1);
  assert.ok(await db('LoyaltyEvent').where({ entityType: 'lifecycle' }).first(), 'runs are logged');
});

test('lifecycle: after long downtime a never-activated campaign closes without activating; restriction pauses and lifts with the gym; off by default', async () => {
  const g = await gym();
  const owner = { id: await user('gym_operator', { gymIds: [g] }), role: 'owner', gymIds: [g] };
  let clock = new Date('2026-04-01T06:00:00Z');
  const svc = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags, now: () => clock });
  const life = createLoyaltyLifecycleService({ db, gymGate, flags: loyaltyFlags, now: () => clock });
  assert.deepEqual(await life.run(), { error: 'lifecycle_disabled', status: 409 });
  process.env.LOYALTY_LIFECYCLE = 'true';
  let c = (await svc.createDraft({ actor: owner, gymId: g, body: draftBody({ startsAt: '2026-04-02', endsAt: '2026-04-10' }) })).campaign;
  c = (await svc.submit({ actor: owner, gymId: g, campaignId: c.id, body: { version: c.version } })).campaign;
  c = (await svc.approve({ actor: { id: C.adminId, role: 'admin' }, campaignId: c.id, body: { version: c.version } })).campaign;
  clock = new Date('2026-05-01T00:00:00Z');
  const out = await life.run();
  assert.ok(out.closed.includes(c.id)); assert.ok(!out.activated.includes(c.id));
  assert.equal((await row(c.id)).status, 'closing');
  // Restriction watch.
  const g2 = await gym();
  const owner2 = { id: await user('gym_operator', { gymIds: [g2] }), role: 'owner', gymIds: [g2] };
  clock = new Date('2026-05-02T06:00:00Z');
  let k = (await svc.createDraft({ actor: owner2, gymId: g2, body: draftBody({ startsAt: '2026-05-03', endsAt: '2026-06-30' }) })).campaign;
  k = (await svc.submit({ actor: owner2, gymId: g2, campaignId: k.id, body: { version: k.version } })).campaign;
  k = (await svc.approve({ actor: { id: C.adminId, role: 'admin' }, campaignId: k.id, body: { version: k.version } })).campaign;
  clock = new Date('2026-05-04T06:00:00Z');
  await life.run();
  assert.equal((await row(k.id)).status, 'active');
  await db('Gym').where({ id: g2 }).update({ commercialStatus: 'suspended' });
  assert.ok((await life.run()).restricted.includes(k.id));
  let kr = await row(k.id);
  assert.deepEqual([kr.status, kr.holdBy, kr.holdKind], ['paused', 'system', 'commercial_restriction']);
  assert.equal(Number((await db('LoyaltyRedemptionInterruption').where({ campaignId: k.id, cause: 'gym_restriction' }).whereNull('endedAt').count({ n: '*' }).first()).n), 1);
  // The partner cannot lift a system restriction.
  const res = await svc.resume({ actor: owner2, gymId: g2, campaignId: k.id, body: { version: kr.version } });
  assert.equal(res.error, 'system_hold');
  await db('Gym').where({ id: g2 }).update({ commercialStatus: 'active' });
  assert.ok((await life.run()).unrestricted.includes(k.id));
  kr = await row(k.id);
  assert.equal(kr.status, 'active');
  assert.equal(Number((await db('LoyaltyRedemptionInterruption').where({ campaignId: k.id }).whereNull('endedAt').count({ n: '*' }).first()).n), 0);
  // Platform history recorded once per change.
  const p1 = await db('LoyaltyEvent').where({ entityType: 'platform' }).count({ n: '*' }).first();
  await life.run();
  const p2 = await db('LoyaltyEvent').where({ entityType: 'platform' }).count({ n: '*' }).first();
  assert.equal(p1.n, p2.n);
});

// ── Financial isolation ───────────────────────────────────────────────────────

test('financial isolation: a full campaign flow writes no check-in, subscription, payment, payout, settlement or invoice row', async () => {
  const before = await moneyCounts();
  assert.ok(Object.keys(before).length >= 5, JSON.stringify(Object.keys(before)));
  const g = await gym();
  const owner = { sub: await user('gym_operator', { gymIds: [g] }), userType: 'gym_operator', gymIds: [g] };
  const c0 = (await create(owner, g)).body.campaign;
  const s0 = (await hit('POST', `${P(g)}/${c0.id}/submit`, owner, { version: c0.version })).body.campaign;
  const c = (await hit('POST', `${A}/${c0.id}/approve`, C.admin, { version: s0.version })).body.campaign;
  const p = (await hit('POST', `${P(g)}/${c.id}/pause`, owner, { version: c.version, reasonCategory: 'other', reason: 'spec pause' })).body.campaign;
  const s = (await hit('POST', `${A}/${c.id}/suspend`, C.admin, { version: p.version, reason: 'spec', holdKind: 'admin_suspension' })).body.campaign;
  await hit('POST', `${A}/${c.id}/cancel`, C.admin, { version: s.version, reason: 'spec' });
  assert.deepEqual(await moneyCounts(), before);
});

test('financial isolation (code): M2 code writes only Loyalty tables and AuditLog and imports no check-in, money or settlement code', () => {
  const files = ['src/services/loyalty-campaign-service.mjs', 'src/services/loyalty-lifecycle-service.mjs', 'functions/loyalty-campaigns.mjs', 'functions/loyalty-admin.mjs', 'src/shared/loyalty-rules.mjs'];
  const FORBIDDEN_IMPORTS = /from\s+['"][^'"]*(checkin-service|settlement|payout|payment|azampay|subscription-service|pass-purchase|gym-pass|b2b|invoice)[^'"]*['"]/i;
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, FORBIDDEN_IMPORTS, `${f} imports check-in, payment or settlement code`);
    for (const m of src.matchAll(/\b(?:db|trx|q)\(\s*['"](\w+)['"]\s*\)\s*(?:\.\w+\([^)]*\)\s*)*\.(insert|update|del|delete)\(/g)) {
      assert.ok(m[1].startsWith('Loyalty') || m[1] === 'AuditLog', `${f} writes ${m[1]}`);
    }
    for (const m of src.matchAll(/\b(?:db|trx|q)\(\s*['"](\w+)['"]/g)) {
      // Person: M7-1E-2 same-person check across accounts (identity only, read-only).
      assert.ok(m[1].startsWith('Loyalty') || ['AuditLog', 'Gym', 'User', 'OrgMembership', 'Person'].includes(m[1]), `${f} reads ${m[1]}`);
    }
  }
});
