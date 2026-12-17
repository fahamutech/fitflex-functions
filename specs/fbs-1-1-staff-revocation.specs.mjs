// FitFlex Branded Solutions · FBS-1.1 — staff revocation and sessions.
//
// Documents, with synthetic data on the isolated CI database, what happens to a
// gym staff member's EXISTING session (a FitFlex JWT carrying aclPermissions,
// valid 7 days in production) when they are terminated, their permissions are
// reduced, they move branch, their gym is suspended, or the gym changes owner.
//
// Each test asserts today's behaviour per V2_ORG_AUTHZ mode and names it LEGACY
// (off: production today) or INTENDED (enforce). Several legacy results are
// known gaps, recorded in docs/branded-solutions/fbs-1-1-revocation-findings.md;
// they are asserted as they are so a later fix shows up as a deliberate change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { users, subscriptions, checkins, gyms } from '../src/bootstrap/services.mjs';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { resetOrgAuthzStats, orgAuthzStats } from '../src/auth/org-authz.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { ownerListMembers, ownerMemberDetail } from '../functions/owner-members.mjs';
import { operatorRecentCheckIns } from '../functions/checkins.mjs';
import { ownerUpdateStaff, ownerRemoveStaff } from '../functions/owner-staff.mjs';

const uniq = p => `${p}_${randomUUID().slice(0, 8)}`;
const iso = () => new Date().toISOString();
const days = n => new Date(Date.now() + n * 864e5).toISOString();

function res() {
  return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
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

async function makeGym(label) {
  const id = uniq(`gym_rev_${label}`);
  await gyms.insertAsync({ id, name: `FBS11 rev ${label}`, tier: 'standard', location: 'Dar es Salaam', status: 'active', updatedAt: iso() });
  return id;
}
async function makeUser(overrides = {}) {
  const row = { id: uniq('usr_rev'), userType: 'member', accountStatus: 'active', approvalStatus: 'approved', createdAt: iso(), ...overrides };
  await users.upsertAsync(u => u.id === row.id, row);
  return db('User').where({ id: row.id }).first();
}
async function directMember(gymId) {
  const m = await makeUser({ displayName: 'Member' });
  await subscriptions.insertAsync({ id: uniq('sub'), memberId: m.id, type: 'direct_sub', tier: 'standard', status: 'active', homeGymId: gymId, startedAt: iso(), cycleStartedAt: iso(), renewsAt: days(30), expiresAt: days(30) });
  await checkins.insertAsync({ id: uniq('chk'), memberId: m.id, gymId, timestamp: iso(), method: 'qr', subscriptionType: 'direct_sub', gymTier: 'standard', visitConsumed: false, status: 'valid' });
  return m;
}
const staffClaims = (u, acl) => ({ sub: u.id, userType: 'gym_staff', aclPermissions: acl });
const ownerClaims = u => ({ sub: u.id, userType: 'gym_operator' });
const memberIds = out => (out.body?.members || []).map(r => r.id);

/** Owner with two branches, a member at each, and one staff member at A1 holding `members` + `checkins`. */
async function setup() {
  const [a1, a2] = [await makeGym('A1'), await makeGym('A2')];
  const owner = await makeUser({ userType: 'gym_operator', gymIds: [a1, a2], gymId: a1 });
  const staff = await makeUser({ userType: 'gym_staff', gymIds: [a1], gymId: a1, aclPermissions: ['members', 'checkins'] });
  const [m1, m2] = [await directMember(a1), await directMember(a2)];
  return { a1, a2, owner, staff, m1, m2, token: staffClaims(staff, ['members', 'checkins']) };
}

// ── Termination ────────────────────────────────────────────────────────────

test('termination (owner removes the staff member): legacy keeps the token valid but every gym-scoped read comes back empty or refused; enforce refuses', async () => {
  const w = await setup();
  const removed = await call(ownerRemoveStaff, ownerClaims(w.owner), { params: { id: w.staff.id } });
  assert.equal(removed.statusCode, 200, JSON.stringify(removed.body));
  assert.equal(await db('User').where({ id: w.staff.id }).first(), undefined, 'the account is deleted');

  await withMode('off', async () => {
    // LEGACY: the guard reads the token only, so it passes; the handler finds no account.
    const list = await call(ownerListMembers, w.token);
    assert.deepEqual([list.statusCode, list.body], [404, { error: 'user_not_found' }]);
    const desk = await call(operatorRecentCheckIns, w.token);
    assert.deepEqual([desk.statusCode, desk.body], [200, []], 'LEGACY: 200 with an empty list, not 401');
  });
  await withMode('enforce', async () => {
    const list = await call(ownerListMembers, w.token);
    assert.equal(list.statusCode, 403, `INTENDED: no active membership: ${JSON.stringify(list.body)}`);
  });
});

// ── Permission reduction and role change ───────────────────────────────────

test('permission reduction: LEGACY keeps the old scope until the token expires (7 days in production); INTENDED refuses on the next request', async () => {
  const w = await setup();
  const cut = await call(ownerUpdateStaff, ownerClaims(w.owner), { params: { id: w.staff.id }, body: { aclPermissions: ['checkins'] } });
  assert.equal(cut.statusCode, 200, JSON.stringify(cut.body));
  assert.deepEqual((await db('User').where({ id: w.staff.id }).first()).aclPermissions, ['checkins']);

  await withMode('off', async () => {
    const list = await call(ownerListMembers, w.token);
    assert.equal(list.statusCode, 200, 'LEGACY GAP: stale `members` in the token still works');
    assert.ok(memberIds(list).includes(w.m1.id));
  });
  await withMode('shadow', async () => {
    assert.equal((await call(ownerListMembers, w.token)).statusCode, 200);
    assert.ok(orgAuthzStats().byRoute['GET /owner/members'] >= 1, 'shadow records the disagreement');
  });
  await withMode('enforce', async () => {
    assert.equal((await call(ownerListMembers, w.token)).statusCode, 403, 'INTENDED');
    assert.equal((await call(operatorRecentCheckIns, w.token)).statusCode, 200, 'the scope still granted keeps working');
  });
});

test('role change to a fuller role: a new scope works at once only under enforce (legacy needs a new token)', async () => {
  const w = await setup();
  await call(ownerUpdateStaff, ownerClaims(w.owner), { params: { id: w.staff.id }, body: { aclPermissions: ['members', 'checkins', 'payments'] } });
  const { ownerMyInvoices } = await import('../functions/owner-gyms.mjs');
  await withMode('off', async () => assert.equal((await call(ownerMyInvoices, w.token)).statusCode, 403, 'LEGACY: old token lacks payments'));
  await withMode('enforce', async () => assert.equal((await call(ownerMyInvoices, w.token)).statusCode, 200, 'INTENDED'));
});

// ── Branch reassignment ────────────────────────────────────────────────────

test('branch reassignment: the gym set follows the account row at once, in every mode', async () => {
  const w = await setup();
  const moved = await call(ownerUpdateStaff, ownerClaims(w.owner), { params: { id: w.staff.id }, body: { gymIds: [w.a2] } });
  assert.equal(moved.statusCode, 200, JSON.stringify(moved.body));
  for (const mode of ['off', 'shadow', 'enforce']) {
    await withMode(mode, async () => {
      const list = await call(ownerListMembers, w.token);
      assert.equal(list.statusCode, 200, mode);
      assert.equal(memberIds(list).includes(w.m1.id), false, `${mode}: old branch still visible`);
      assert.ok(memberIds(list).includes(w.m2.id), `${mode}: new branch missing`);
      const old = await call(ownerMemberDetail, w.token, { params: { memberId: w.m1.id } });
      assert.equal(old.statusCode, 403, mode);
    });
  }
});

// ── Account suspension ─────────────────────────────────────────────────────

test('account suspension by the owner: refused in every mode (after the 30-second account-status cache)', async () => {
  const w = await setup();
  // No request before the suspension, so nothing is cached for this account.
  await call(ownerUpdateStaff, ownerClaims(w.owner), { params: { id: w.staff.id }, body: { accountStatus: 'suspended' } });
  for (const mode of ['off', 'shadow', 'enforce']) {
    await withMode(mode, async () => {
      const got = await call(ownerListMembers, w.token);
      assert.deepEqual([got.statusCode, got.body.error], [403, 'account_suspended'], mode);
    });
  }
});

// ── Gym suspension ─────────────────────────────────────────────────────────

test('gym suspension: management access to the suspended gym stays, in every mode (suspension stops sales and visits, not reads)', async () => {
  const w = await setup();
  await gyms.updateAsync(g => g.id === w.a1, { status: 'suspended', commercialStatus: 'suspended' });
  for (const mode of ['off', 'shadow', 'enforce']) {
    await withMode(mode, async () => {
      const list = await call(ownerListMembers, w.token);
      assert.equal(list.statusCode, 200, mode);
      assert.ok(memberIds(list).includes(w.m1.id), `${mode}: staff still read the suspended gym's members`);
    });
  }
  assert.equal((await db('OrgMembership').where({ personaId: w.staff.id, gymId: w.a1 }).first()).status, 'active', 'membership is not ended by a gym suspension');
});

// ── Ownership transfer ─────────────────────────────────────────────────────

test('ownership transfer: the old owner loses the gym at once; staff the old owner appointed keep working for the new owner', async () => {
  const w = await setup();
  const newOwner = await makeUser({ userType: 'gym_operator', gymIds: [], gymId: null });
  // A transfer as FitFlex staff do it today: the gym leaves one owner row and joins another.
  await users.upsertAsync(u => u.id === w.owner.id, { ...(await db('User').where({ id: w.owner.id }).first()), gymIds: [w.a2], gymId: w.a2 });
  await users.upsertAsync(u => u.id === newOwner.id, { ...(await db('User').where({ id: newOwner.id }).first()), gymIds: [w.a1], gymId: w.a1 });
  for (const mode of ['off', 'shadow', 'enforce']) {
    await withMode(mode, async () => {
      const old = await call(ownerMemberDetail, ownerClaims(w.owner), { params: { memberId: w.m1.id } });
      assert.equal(old.statusCode, 403, `${mode}: old owner keeps the gym`);
      const staff = await call(ownerListMembers, w.token);
      assert.ok(memberIds(staff).includes(w.m1.id), `${mode}: GAP — the old owner's appointee keeps access without the new owner confirming them`);
    });
  }
});

// ── Staff shared between two owners ───────────────────────────────────────

test('staff shared by two owners: one owner\'s edit or removal also applies at the other owner\'s gym (legacy defect, all modes)', async () => {
  const [gA, gB] = [await makeGym('shareA'), await makeGym('shareB')];
  const ownerA = await makeUser({ userType: 'gym_operator', gymIds: [gA], gymId: gA });
  const ownerB = await makeUser({ userType: 'gym_operator', gymIds: [gB], gymId: gB });
  const shared = await makeUser({ userType: 'gym_staff', gymIds: [gA, gB], gymId: gA, aclPermissions: ['members'] });
  // Owner A narrows the staff member's gyms to its own: the row loses Gym B too.
  const edit = await call(ownerUpdateStaff, ownerClaims(ownerA), { params: { id: shared.id }, body: { gymIds: [gA], aclPermissions: ['checkins'] } });
  assert.equal(edit.statusCode, 200, JSON.stringify(edit.body));
  const row = await db('User').where({ id: shared.id }).first();
  assert.deepEqual(row.gymIds, [gA], 'FBS11-D2: Owner A removed the staff member from Owner B\'s gym');
  assert.deepEqual(row.aclPermissions, ['checkins'], 'FBS11-D2: Owner A changed what they may do at Owner B\'s gym');
  // Owner A removes the staff member: the account is deleted for Owner B as well.
  await users.upsertAsync(u => u.id === shared.id, { ...row, gymIds: [gA, gB] });
  const gone = await call(ownerRemoveStaff, ownerClaims(ownerA), { params: { id: shared.id } });
  assert.equal(gone.statusCode, 200);
  assert.equal(await db('User').where({ id: shared.id }).first(), undefined, 'FBS11-D3: deleted for Owner B too');
  assert.ok(ownerB);
});
