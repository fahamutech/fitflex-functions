// FitFlex Branded Solutions · FBS-1.1 — tenant isolation suite.
//
// Synthetic data only, on the isolated CI database. "Org A" and "Org B" are
// LOGICAL groupings (no organisation table exists yet; FBS-1.2): Owner A runs
// gyms A1 + A2, Owner B runs B1 + a suspended gym, Owner C runs independent gym C,
// and one directory-only gym has no owner at all.
//
// Every capability is exercised with V2_ORG_AUTHZ off (legacy, today's
// production behaviour), shadow and enforce. Where the result differs by mode
// the test says which is legacy and which is the intended secure behaviour.
// Results that are the same in every mode are asserted in a loop.
//
// What this suite does NOT prove is listed in
// docs/branded-solutions/fbs-1-1-isolation-matrix.md ("Not yet testable").
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { users, subscriptions, checkins, invoices, trainers, gyms } from '../src/bootstrap/services.mjs';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { issue as issueMemberQr } from '../src/auth/qr-token.mjs';
import { resetOrgAuthzStats } from '../src/auth/org-authz.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import {
  ownerListMembers, ownerMemberDetail, ownerMemberCheckins, ownerMemberPayments, ownerCheckInMember,
  ownerRenewMember, ownerUpdateMember, ownerSuspendMember,
} from '../functions/owner-members.mjs';
import { operatorVerifyQr, operatorCheckIn, operatorRecentCheckIns } from '../functions/checkins.mjs';
import {
  ownerGymCheckins, ownerUpdateGym, ownerMyInvoices, ownerMyEarnings, ownerListTrainers, ownerRemoveTrainer, ownerMyGyms,
} from '../functions/owner-gyms.mjs';
import { ownerSettlements } from '../functions/owner-settlements.mjs';
import { ownerAudiencePreview } from '../functions/communications.mjs';
import { ownerListStaff, ownerUpdateStaff } from '../functions/owner-staff.mjs';
import { ownerChallenges, ownerCreateChallenge } from '../functions/challenges.mjs';
import { ownerGroups } from '../functions/social.mjs';
import { operatorGymReviews } from '../functions/gym-reviews.mjs';
import { ownerEngagement, ownerMemberActivity, updateMyGymSharing } from '../functions/gym-sharing.mjs';
import { adminOrgAuthzReport } from '../functions/auth.mjs';

const MODES = ['off', 'shadow', 'enforce'];
const uniq = p => `${p}_${randomUUID().slice(0, 8)}`;
const days = n => new Date(Date.now() + n * 864e5).toISOString();
const iso = () => new Date().toISOString();

function res() {
  return {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    set() { return this; },
  };
}
async function call(route, claims, { params = {}, body = {}, query = {} } = {}) {
  const req = { headers: { authorization: `Bearer ${sign(claims)}` }, params, body, query };
  const out = res();
  for (const guard of guardList(route.onGuard)) {
    let passed = false;
    await guard(req, out, () => { passed = true; });
    if (!passed) return out;
  }
  await route.onRequest(req, out);
  return out;
}
async function withMode(mode, fn) {
  const saved = { a: process.env.IDENTITY_V2, b: process.env.V2_ORG_AUTHZ };
  delete process.env.IDENTITY_V2; delete process.env.V2_ORG_AUTHZ;
  if (mode !== 'off') { process.env.IDENTITY_V2 = 'true'; process.env.V2_ORG_AUTHZ = mode === 'enforce' ? 'true' : 'shadow'; }
  resetOrgAuthzStats();
  try { return await fn(); } finally {
    if (saved.a === undefined) delete process.env.IDENTITY_V2; else process.env.IDENTITY_V2 = saved.a;
    if (saved.b === undefined) delete process.env.V2_ORG_AUTHZ; else process.env.V2_ORG_AUTHZ = saved.b;
  }
}
const forEachMode = async fn => { for (const mode of MODES) await withMode(mode, () => fn(mode)); };

// ── Synthetic world ────────────────────────────────────────────────────────

async function makeGym(label, extra = {}) {
  const id = uniq(`gym_${label}`);
  await gyms.insertAsync({ id, name: `FBS11 ${label} ${id}`, tier: 'standard', location: 'Dar es Salaam', status: 'active', updatedAt: iso(), ...extra });
  return id;
}
async function makeUser(overrides = {}) {
  const row = { id: uniq('usr_fbs11'), userType: 'member', accountStatus: 'active', approvalStatus: 'approved', createdAt: iso(), ...overrides };
  await users.upsertAsync(u => u.id === row.id, row);
  return db('User').where({ id: row.id }).first();
}
async function directSub(memberId, gymId) {
  await subscriptions.insertAsync({
    id: uniq('sub'), memberId, type: 'direct_sub', tier: 'standard', status: 'active', homeGymId: gymId,
    startedAt: iso(), cycleStartedAt: iso(), renewsAt: days(30), expiresAt: days(30),
  });
}
async function visit(memberId, gymId, subscriptionType = 'direct_sub') {
  const id = uniq('chk');
  await checkins.insertAsync({ id, memberId, gymId, timestamp: iso(), method: 'qr', subscriptionType, gymTier: 'standard', visitConsumed: subscriptionType !== 'direct_sub', status: 'valid' });
  return id;
}
const staffClaims = (u, acl = u.aclPermissions || []) => ({ sub: u.id, userType: 'gym_staff', aclPermissions: acl });
const ownerClaims = u => ({ sub: u.id, userType: 'gym_operator' });
const memberClaims = u => ({ sub: u.id, userType: 'member' });
const membership = (personaId, gymId) => db('OrgMembership').where({ personaId, gymId });

const W = {};
before(async () => {
  W.A1 = await makeGym('A1'); W.A2 = await makeGym('A2');
  W.B1 = await makeGym('B1');
  W.BS = await makeGym('B_suspended', { status: 'suspended', commercialStatus: 'suspended' });
  W.C = await makeGym('C');
  W.D = await makeGym('directory', { status: 'listed', commercialStatus: 'none', ownershipStatus: 'unclaimed', origin: 'directory' });

  W.ownerA = await makeUser({ userType: 'gym_operator', gymIds: [W.A1, W.A2], gymId: W.A1, displayName: 'Owner A' });
  W.ownerB = await makeUser({ userType: 'gym_operator', gymIds: [W.B1, W.BS], gymId: W.B1, displayName: 'Owner B' });
  W.ownerC = await makeUser({ userType: 'gym_operator', gymIds: [W.C], gymId: W.C, displayName: 'Owner C' });
  W.managerA1 = await makeUser({ userType: 'gym_staff', gymIds: [W.A1], gymId: W.A1, aclPermissions: ['members', 'checkins', 'payments', 'trainers', 'gyms', 'communications'] });
  W.receptionA1 = await makeUser({ userType: 'gym_staff', gymIds: [W.A1], gymId: W.A1, aclPermissions: ['checkins'] });
  W.receptionB1 = await makeUser({ userType: 'gym_staff', gymIds: [W.B1], gymId: W.B1, aclPermissions: ['checkins'] });
  // Multi-gym staff: `members` at A1 only, `checkins` at both (per-gym ACL on the membership).
  W.multiStaff = await makeUser({ userType: 'gym_staff', gymIds: [W.A1, W.A2], gymId: W.A1, aclPermissions: ['members', 'checkins'] });
  await membership(W.multiStaff.id, W.A2).update({ aclPermissions: ['checkins'] });
  W.admin = await makeUser({ userType: 'admin', displayName: 'Platform admin' });

  W.trainerA1User = await makeUser({ userType: 'trainer' });
  W.trainerB1User = await makeUser({ userType: 'trainer' });
  W.trainerA1 = uniq('trn'); W.trainerB1 = uniq('trn');
  await trainers.insertAsync({ id: W.trainerA1, userId: W.trainerA1User.id, displayName: 'Trainer A1', status: 'active', approvalStatus: 'approved', specialties: [], gymIds: [W.A1] });
  await trainers.insertAsync({ id: W.trainerB1, userId: W.trainerB1User.id, displayName: 'Trainer B1', status: 'active', approvalStatus: 'approved', specialties: [], gymIds: [W.B1] });

  W.memA1 = await makeUser({ displayName: 'Direct A1' }); await directSub(W.memA1.id, W.A1); await visit(W.memA1.id, W.A1);
  W.memA2 = await makeUser({ displayName: 'Direct A2' }); await directSub(W.memA2.id, W.A2); await visit(W.memA2.id, W.A2);
  W.memB1 = await makeUser({ displayName: 'Direct B1' }); await directSub(W.memB1.id, W.B1); W.memB1Visit = await visit(W.memB1.id, W.B1);
  W.memBS = await makeUser({ displayName: 'Direct suspended gym' }); await directSub(W.memBS.id, W.BS);
  W.memMulti = await makeUser({ displayName: 'Direct A1 and B1' });
  await directSub(W.memMulti.id, W.A1); await directSub(W.memMulti.id, W.B1);
  await visit(W.memMulti.id, W.A1); W.memMultiB1Visit = await visit(W.memMulti.id, W.B1);
  W.visitor = await makeUser({ displayName: 'Network visitor' }); await visit(W.visitor.id, W.A1, 'platform_pass');

  W.invA1 = uniq('inv'); W.invB1 = uniq('inv');
  await invoices.insertAsync({ id: W.invA1, gymId: W.A1, gymName: 'A1', ownerId: W.ownerA.id, amount: 1000, status: 'paid', createdBy: W.admin.id, createdAt: iso() });
  await invoices.insertAsync({ id: W.invB1, gymId: W.B1, gymName: 'B1', ownerId: W.ownerB.id, amount: 2000, status: 'paid', createdBy: W.admin.id, createdAt: iso() });
});

const ids = list => (list || []).map(r => r.id);

// ── 1. Member directory and details ───────────────────────────────────────

test('member directory: each org sees only its own members; a network visitor is listed as FitFlex, never direct', async () => {
  await forEachMode(async mode => {
    const a = (await call(ownerListMembers, ownerClaims(W.ownerA))).body.members;
    assert.ok(ids(a).includes(W.memA1.id) && ids(a).includes(W.memMulti.id), mode);
    assert.equal(ids(a).includes(W.memB1.id), false, `${mode}: Org B member leaked to Org A`);
    assert.equal(a.find(r => r.id === W.visitor.id)?.memberType, 'fitflex', mode);
    assert.equal(a.find(r => r.id === W.memA1.id)?.memberType, 'direct', mode);
    const b = (await call(ownerListMembers, ownerClaims(W.ownerB))).body.members;
    assert.ok(ids(b).includes(W.memB1.id) && ids(b).includes(W.memMulti.id), mode);
    for (const leaked of [W.memA1.id, W.memA2.id, W.visitor.id]) assert.equal(ids(b).includes(leaked), false, `${mode}: Org A member leaked to Org B`);
    // A gymId outside the caller's gyms never widens the scope (it falls back to their own gyms).
    const probe = (await call(ownerListMembers, ownerClaims(W.ownerA), { query: { gymId: W.B1 } })).body.members;
    assert.equal(ids(probe).includes(W.memB1.id), false, `${mode}: ?gymId=B1 leaked`);
  });
});

test('member details, visits and payments: another org\'s member is refused; a shared member shows only this org\'s visits', async () => {
  await forEachMode(async mode => {
    for (const route of [ownerMemberDetail, ownerMemberCheckins, ownerMemberPayments]) {
      const got = await call(route, ownerClaims(W.ownerA), { params: { memberId: W.memB1.id } });
      assert.deepEqual([got.statusCode, got.body.error], [403, 'not_your_member'], `${mode}`);
      const staff = await call(route, staffClaims(W.managerA1), { params: { memberId: W.memB1.id } });
      assert.equal(staff.statusCode, 403, mode);
    }
    const shared = await call(ownerMemberCheckins, ownerClaims(W.ownerA), { params: { memberId: W.memMulti.id } });
    assert.equal(shared.statusCode, 200, mode);
    const gymsSeen = new Set(shared.body.items.map(r => r.gymId));
    assert.ok(gymsSeen.has(W.A1), `${mode}: own visit missing`);
    assert.equal(gymsSeen.has(W.B1), false, `${mode}: Org B visit shown to Org A`);
    const detail = await call(ownerMemberDetail, ownerClaims(W.ownerA), { params: { memberId: W.memMulti.id } });
    assert.equal(detail.statusCode, 200, mode);
    assert.equal(JSON.stringify(detail.body).includes(W.memMultiB1Visit), false, `${mode}: Org B visit id in detail`);
  });
});

// ── 2. Memberships, renewals, check-in, QR ─────────────────────────────────

test('renew, edit, suspend and check in another org\'s member: refused, nothing written', async () => {
  const before = { subs: await db('Subscription').where({ memberId: W.memB1.id }).count('* as n').first(), visits: await db('Checkin').where({ memberId: W.memB1.id }).count('* as n').first(), user: await db('User').where({ id: W.memB1.id }).first() };
  await forEachMode(async mode => {
    for (const [route, body] of [[ownerRenewMember, { tier: 'standard', paidAmount: 1 }], [ownerUpdateMember, { displayName: 'Hijacked' }], [ownerSuspendMember, { suspend: true }], [ownerCheckInMember, { gymId: W.B1 }]]) {
      const got = await call(route, ownerClaims(W.ownerA), { params: { memberId: W.memB1.id }, body });
      assert.equal(got.statusCode, 403, `${mode}: ${JSON.stringify(got.body)}`);
    }
  });
  const after = { subs: await db('Subscription').where({ memberId: W.memB1.id }).count('* as n').first(), visits: await db('Checkin').where({ memberId: W.memB1.id }).count('* as n').first(), user: await db('User').where({ id: W.memB1.id }).first() };
  assert.deepEqual(after.subs, before.subs);
  assert.deepEqual(after.visits, before.visits);
  assert.equal(after.user.displayName, before.user.displayName);
  assert.equal(after.user.accountStatus, before.user.accountStatus);
});

test('a network visitor is not a direct member: no manual (direct) check-in, in any mode', async () => {
  await forEachMode(async mode => {
    const got = await call(ownerCheckInMember, ownerClaims(W.ownerA), { params: { memberId: W.visitor.id }, body: { gymId: W.A1 } });
    assert.deepEqual([got.statusCode, got.body.error], [409, 'direct_membership_required'], mode);
  });
});

test('QR validation and desk check-in at another org\'s gym are refused', async () => {
  await forEachMode(async mode => {
    // An invalid token answers 401 before any member data is read. A valid member QR at another org's gym is
    // covered in the enforce/legacy test below.
    const bad = await call(operatorVerifyQr, staffClaims(W.receptionA1), { body: { gymId: W.B1, qrToken: 'not-a-token' } });
    assert.equal(bad.statusCode, 401, mode);
    const desk = await call(operatorCheckIn, staffClaims(W.receptionA1), { body: { gymId: W.B1, qrToken: 'not-a-token' } });
    assert.notEqual(desk.statusCode, 200, mode);
    const list = await call(operatorRecentCheckIns, staffClaims(W.receptionA1));
    assert.equal(list.statusCode, 200, mode);
    assert.ok(Array.isArray(list.body) && list.body.some(c => c.gymId === W.A1), `${mode}: own desk list empty`);
    assert.equal(list.body.some(c => c.gymId === W.B1), false, `${mode}: Org B visit in Org A desk list`);
    const hist = await call(ownerGymCheckins, ownerClaims(W.ownerA), { params: { gymId: W.B1 } });
    assert.deepEqual([hist.statusCode, hist.body.error], [403, 'not_your_gym'], mode);
  });
});

test('a valid member QR scanned for another org\'s gym is refused before anything is recorded', async () => {
  const before = await db('Checkin').where({ memberId: W.memB1.id }).count('* as n').first();
  await forEachMode(async mode => {
    for (const staff of [W.receptionA1, W.managerA1, W.multiStaff]) {
      const verify = await call(operatorVerifyQr, staffClaims(staff), { body: { gymId: W.B1, qrToken: issueMemberQr(W.memB1.id).token } });
      assert.deepEqual([verify.statusCode, verify.body.error], [403, 'not_your_gym'], `${mode} verify`);
      const desk = await call(operatorCheckIn, staffClaims(staff), { body: { gymId: W.B1, qrToken: issueMemberQr(W.memB1.id).token } });
      assert.equal(desk.statusCode, 403, `${mode} desk: ${JSON.stringify(desk.body)}`);
    }
  });
  assert.deepEqual(await db('Checkin').where({ memberId: W.memB1.id }).count('* as n').first(), before);
});

// ── 3. Trainers, plans, activity, consent ──────────────────────────────────

test('trainers: lists stay inside the org; removing another org\'s trainer is refused and changes nothing', async () => {
  await forEachMode(async mode => {
    const list = await call(ownerListTrainers, ownerClaims(W.ownerA), { query: { gymId: W.B1 } });
    assert.equal(ids(list.body).includes(W.trainerB1), false, `${mode}: Org B trainer listed`);
    // KNOWN DEFECT FBS11-D1 (legacy, not changed here): the service only strips the caller's own gyms from the
    // trainer, so another org's trainer is left untouched but the answer is 200 { ok: true } instead of a refusal.
    const rm = await call(ownerRemoveTrainer, ownerClaims(W.ownerA), { params: { trainerId: W.trainerB1 } });
    assert.deepEqual([rm.statusCode, rm.body], [200, { ok: true }], `${mode}: FBS11-D1 behaviour changed — update the defect register`);
    assert.deepEqual((await trainers.findAsync(x => x.id === W.trainerB1)).gymIds, [W.B1], `${mode}: Org B trainer changed`);
  });
  const t = await trainers.findAsync(x => x.id === W.trainerB1);
  assert.deepEqual(t.gymIds, [W.B1]);
});

test('activity and consent: an org sees activity only for its own gyms, and only what the member shares with that gym', async () => {
  // The shared member switches gym-workout sharing off for A1 only.
  const set = await call(updateMyGymSharing, memberClaims(W.memMulti), { params: { gymId: W.A1 }, body: { permissions: { gymWorkouts: false } } });
  assert.equal(set.statusCode, 200, JSON.stringify(set.body));
  await forEachMode(async mode => {
    const a = await call(ownerMemberActivity, ownerClaims(W.ownerA), { params: { memberId: W.memMulti.id } });
    assert.equal(a.statusCode, 200, `${mode}: ${JSON.stringify(a.body)}`);
    const entries = a.body.gyms || a.body.entries || a.body;
    const gymIdsSeen = (Array.isArray(entries) ? entries : []).map(e => e.gym?.id);
    assert.ok(gymIdsSeen.includes(W.A1), mode);
    assert.equal(gymIdsSeen.includes(W.B1), false, `${mode}: Org B gym in Org A activity view`);
    const a1 = entries.find(e => e.gym?.id === W.A1);
    assert.equal(a1.permissions.gymWorkouts, false, `${mode}: consent ignored`);
    const stranger = await call(ownerMemberActivity, ownerClaims(W.ownerA), { params: { memberId: W.memB1.id } });
    assert.equal(stranger.statusCode, 404, mode);
  });
});

// ── 4. Communications and push audiences ───────────────────────────────────

test('communications: audiences never include another org\'s members; a foreign gymId is refused', async () => {
  await forEachMode(async mode => {
    const foreign = await call(ownerAudiencePreview, ownerClaims(W.ownerA), { body: { gymId: W.B1, preset: 'active' } });
    assert.equal(foreign.statusCode, 403, `${mode}: ${JSON.stringify(foreign.body)}`);
    const own = await call(ownerAudiencePreview, ownerClaims(W.ownerA), { body: { preset: 'all' } });
    assert.equal(own.statusCode, 200, `${mode}: ${JSON.stringify(own.body)}`);
    assert.equal((own.body.gymIds || []).includes(W.B1), false, mode);
    assert.equal(JSON.stringify(own.body).includes(W.memB1.id), false, `${mode}: Org B member in Org A audience`);
    const reception = await call(ownerAudiencePreview, staffClaims(W.receptionA1), { body: { preset: 'all' } });
    assert.equal(reception.statusCode, 403, `${mode}: receptionist without communications`);
  });
});

// ── 5. Gym profile, products, transactions, statements, reports ───────────

test('gym profile: editing another org\'s gym or a directory-only gym is refused and changes nothing', async () => {
  const before = await db('Gym').whereIn('id', [W.B1, W.D]).orderBy('id').select('id', 'name', 'status');
  await forEachMode(async mode => {
    for (const gymId of [W.B1, W.D]) {
      const got = await call(ownerUpdateGym, ownerClaims(W.ownerA), { params: { gymId }, body: { name: 'Taken over' } });
      assert.deepEqual([got.statusCode, got.body.error], [403, 'not_your_gym'], `${mode} ${gymId}`);
      const staff = await call(ownerUpdateGym, staffClaims(W.managerA1), { params: { gymId }, body: { name: 'Taken over' } });
      assert.equal(staff.statusCode, 403, mode);
    }
    const mine = (await call(ownerMyGyms, ownerClaims(W.ownerA))).body;
    assert.deepEqual(ids(mine).sort(), [W.A1, W.A2].sort(), `${mode}: my gyms`);
  });
  assert.deepEqual(await db('Gym').whereIn('id', [W.B1, W.D]).orderBy('id').select('id', 'name', 'status'), before);
  assert.equal((await db('OrgMembership').where({ gymId: W.D }).count('* as n').first()).n, '0', 'nobody holds a role at a directory-only gym');
});

test('transactions, earnings and statements stay inside the org; staff without `payments` are refused', async () => {
  await forEachMode(async mode => {
    const inv = (await call(ownerMyInvoices, ownerClaims(W.ownerA))).body;
    assert.ok(ids(inv).includes(W.invA1) && !ids(inv).includes(W.invB1), mode);
    const earn = (await call(ownerMyEarnings, ownerClaims(W.ownerA), { query: { gymId: W.B1 } })).body;
    // ?gymId outside the caller's gyms falls back to their own gyms (never widens): A1's 1000 only.
    assert.deepEqual([earn.totalPaid, earn.paidCount], [1000, 1], `${mode}: earnings ${JSON.stringify(earn)}`);
    const st = await call(ownerSettlements, ownerClaims(W.ownerA), { query: { gymId: W.B1 } });
    assert.deepEqual([st.statusCode, st.body], [200, []], mode);
    for (const route of [ownerMyInvoices, ownerMyEarnings, ownerSettlements]) {
      assert.equal((await call(route, staffClaims(W.receptionA1))).statusCode, 403, mode);
    }
  });
});

test('engagement, reviews, groups and challenges: a foreign gymId is refused; nothing is created', async () => {
  const before = await db('Challenge').count('* as n').first().catch(() => null);
  await forEachMode(async mode => {
    for (const route of [ownerEngagement, operatorGymReviews, ownerChallenges, ownerGroups]) {
      const got = await call(route, ownerClaims(W.ownerA), { query: { gymId: W.B1 } });
      assert.deepEqual([got.statusCode, got.body.error], [403, 'not_your_gym'], `${mode} ${route.path}`);
    }
    const make = await call(ownerCreateChallenge, ownerClaims(W.ownerA), { body: { gymId: W.B1, title: 'Hijack', type: 'checkins', target: 1 } });
    assert.deepEqual([make.statusCode, make.body.error], [403, 'not_your_gym'], mode);
    const noCtx = await call(ownerChallenges, ownerClaims(W.ownerA));
    assert.deepEqual([noCtx.statusCode, noCtx.body.error], [400, 'gymId_required'], `${mode}: two gyms and no gymId`);
  });
  if (before) assert.deepEqual(await db('Challenge').count('* as n').first(), before);
});

// ── 6. Staff administration ────────────────────────────────────────────────

test('staff administration: owners only, and only for their own gyms', async () => {
  const beforeRow = await db('User').where({ id: W.receptionB1.id }).first();
  await forEachMode(async mode => {
    for (const staff of [W.managerA1, W.receptionA1, W.multiStaff]) {
      const got = await call(ownerListStaff, staffClaims(staff));
      assert.deepEqual([got.statusCode, got.body], [403, { error: 'forbidden', requiredRoles: ['gym_operator'] }], mode);
    }
    const listed = ids((await call(ownerListStaff, ownerClaims(W.ownerA))).body);
    assert.equal(listed.includes(W.receptionB1.id), false, mode);
    const edit = await call(ownerUpdateStaff, ownerClaims(W.ownerA), { params: { id: W.receptionB1.id }, body: { aclPermissions: ['members', 'payments'] } });
    assert.equal(edit.statusCode, 403, `${mode}: ${JSON.stringify(edit.body)}`);
  });
  const afterRow = await db('User').where({ id: W.receptionB1.id }).first();
  assert.deepEqual(afterRow.aclPermissions, beforeRow.aclPermissions);
});

// ── 7. Branch staff restriction and multi-gym staff ───────────────────────

test('branch staff: a receptionist (checkins only) reaches nothing else, in every mode', async () => {
  const outside = [ownerListMembers, ownerMyInvoices, ownerListTrainers, ownerAudiencePreview, ownerEngagement, operatorGymReviews, ownerSettlements];
  await forEachMode(async mode => {
    for (const route of outside) {
      const got = await call(route, staffClaims(W.receptionA1));
      assert.deepEqual([got.statusCode, got.body.error], [403, 'acl_forbidden'], `${mode} ${route.path}`);
    }
    assert.equal((await call(operatorRecentCheckIns, staffClaims(W.receptionA1))).statusCode, 200, mode);
  });
});

test('multi-gym staff keep only what each gym granted: legacy applies the token ACL to every listed gym; enforce applies it per gym', async () => {
  const listed = async () => ids((await call(ownerListMembers, staffClaims(W.multiStaff))).body.members);
  await withMode('off', async () => {
    const l = await listed();
    assert.ok(l.includes(W.memA1.id));
    assert.ok(l.includes(W.memA2.id), 'LEGACY: `members` from the token applies at A2 too');
  });
  await withMode('shadow', async () => assert.ok((await listed()).includes(W.memA2.id), 'shadow keeps legacy'));
  await withMode('enforce', async () => {
    const l = await listed();
    assert.ok(l.includes(W.memA1.id));
    assert.equal(l.includes(W.memA2.id), false, 'INTENDED: no `members` at A2');
  });
});

// ── 8. Missing or invalid tenant context ──────────────────────────────────

test('missing or invalid tenant context: unknown gym refused; a gymless staff account sees nothing', async () => {
  const gymless = await makeUser({ userType: 'gym_staff', gymIds: [], aclPermissions: ['members', 'checkins'] });
  await forEachMode(async mode => {
    const unknown = await call(ownerGymCheckins, ownerClaims(W.ownerA), { params: { gymId: 'gym_does_not_exist' } });
    assert.deepEqual([unknown.statusCode, unknown.body.error], [403, 'not_your_gym'], mode);
    const l = await call(ownerListMembers, staffClaims(gymless));
    if (mode === 'enforce') assert.equal(l.statusCode, 403, 'enforce: no membership, no access');
    else assert.deepEqual([l.statusCode, l.body.members], [200, []], `${mode}: legacy guard passes, scope is empty`);
  });
});

// ── 9. Suspended gym and suspended / revoked access ───────────────────────

test('a suspended gym takes no new manual visit; its history stays readable by its owner', async () => {
  await forEachMode(async mode => {
    const got = await call(ownerCheckInMember, ownerClaims(W.ownerB), { params: { memberId: W.memBS.id }, body: { gymId: W.BS } });
    assert.notEqual(got.statusCode, 200, `${mode}: ${JSON.stringify(got.body)}`);
    assert.equal((await call(ownerGymCheckins, ownerClaims(W.ownerB), { params: { gymId: W.BS } })).statusCode, 200, mode);
  });
  assert.equal((await db('Checkin').where({ memberId: W.memBS.id }).count('* as n').first()).n, '0');
});

test('a suspended staff account is refused everywhere at once, in every mode', async () => {
  const s = await makeUser({ userType: 'gym_staff', gymIds: [W.A1], aclPermissions: ['members'], accountStatus: 'suspended' });
  await forEachMode(async mode => {
    const got = await call(ownerListMembers, staffClaims(s));
    assert.deepEqual([got.statusCode, got.body.error], [403, 'account_suspended'], mode);
  });
});

// ── 10. Admin rules ────────────────────────────────────────────────────────

test('platform admin and gym roles do not cross: admin tokens are not gym operators, gym tokens are not admins', async () => {
  await forEachMode(async mode => {
    const a = await call(ownerListMembers, { sub: W.admin.id, userType: 'admin' });
    assert.equal(a.statusCode, 403, mode);
    const o = await call(adminOrgAuthzReport, ownerClaims(W.ownerA));
    assert.equal(o.statusCode, 403, mode);
    const m = await call(ownerListMembers, memberClaims(W.memA1));
    assert.equal(m.statusCode, 403, mode);
    const t = await call(ownerListMembers, { sub: W.trainerA1User.id, userType: 'trainer' });
    assert.equal(t.statusCode, 403, mode);
  });
});
