// FitFlex Branded Solutions · FBS-1.0b follow-up — staff released when a gym changes hands (B1) can be added back by
// the gym's new owner: from the Staff screen (POST /owner/staff) or by invitation. Behind STAFF_SESSION_REVOCATION.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { users, gyms, adminOwnerService, portalFirebaseAdmin } from '../src/bootstrap/services.mjs';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { ownerCreateStaff, ownerListStaff, ownerUpdateStaff } from '../functions/owner-staff.mjs';
import { ownerListMembers } from '../functions/owner-members.mjs';
import { gymCreateInvitation, acceptMyInvitation } from '../functions/invitations.mjs';

// Firebase must not be touched when an existing account is added back.
const original = { ...portalFirebaseAdmin };
const firebaseCalls = [];
portalFirebaseAdmin.init = () => {};
portalFirebaseAdmin.auth = () => new Proxy({}, { get: (_, name) => async () => { firebaseCalls.push(name); throw new Error('unexpected Firebase call'); } });
after(() => { Object.assign(portalFirebaseAdmin, original); });

const uniq = p => `${p}_${randomUUID().slice(0, 8)}`;
const iso = () => new Date().toISOString();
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
const NAMES = ['STAFF_SESSION_REVOCATION', 'IDENTITY_V2', 'V2_INVITES'];
async function withFlags(on, fn) {
  const saved = Object.fromEntries(NAMES.map(n => [n, process.env[n]]));
  for (const n of NAMES) { if (on.includes(n)) process.env[n] = 'true'; else delete process.env[n]; }
  try { return await fn(); } finally {
    for (const n of NAMES) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; }
  }
}
const REVOKE = ['STAFF_SESSION_REVOCATION'];
const INVITES = ['IDENTITY_V2', 'V2_INVITES'];

async function makeGym() {
  const id = uniq('gym_back');
  await gyms.insertAsync({ id, name: 'FBS10c', tier: 'standard', location: 'Dar es Salaam', status: 'active', updatedAt: iso() });
  return id;
}
async function makeUser(overrides = {}) {
  const row = { id: uniq('usr_back'), userType: 'member', accountStatus: 'active', approvalStatus: 'approved', createdAt: iso(), email: `${uniq('e')}@example.test`, ...overrides };
  await users.upsertAsync(u => u.id === row.id, row);
  return db('User').where({ id: row.id }).first();
}
const row = u => db('User').where({ id: u.id }).first();
const claimsOf = u => ({ sub: u.id, userType: u.userType });
const reassign = (owner, gymIds) => adminOwnerService.upsert({ body: { id: owner.id, email: owner.email, gymIds }, actor: { sub: 'admin_back', userType: 'admin' }, actorId: 'admin_back' });

/** A gym moved from one owner to another; its only staff member had `members` and `payments`. */
async function transferred({ staffStatus = 'active', alsoAt = [] } = {}) {
  const g = await makeGym();
  const oldOwner = await makeUser({ userType: 'gym_operator', gymIds: [g], gymId: g });
  const newOwner = await makeUser({ userType: 'gym_operator', gymIds: [], gymId: null });
  const staff = await makeUser({
    userType: 'gym_staff', displayName: 'Asha', firebaseUid: uniq('fb'), gymIds: [g, ...alsoAt], gymId: g,
    aclPermissions: ['members', 'payments'], accountStatus: staffStatus,
  });
  await withFlags(REVOKE, async () => { await reassign(oldOwner, []); await reassign(newOwner, [g]); });
  return { g, oldOwner, newOwner, staff };
}
const add = (owner, staff, gymIds, aclPermissions = ['members']) => call(ownerCreateStaff, claimsOf(owner), {
  body: { displayName: 'Asha J', email: staff.email.toUpperCase(), password: 'fitflex-pin:9999', gymIds, aclPermissions },
});

test('the new owner adds a released staff member back: same account, only the permissions given now, old sessions stay over', async () => {
  const t = await transferred();
  await withFlags(REVOKE, async () => {
    const released = await row(t.staff);
    assert.deepEqual([released.gymIds, released.accountStatus], [[], 'suspended']);
    firebaseCalls.length = 0;
    const got = await add(t.newOwner, t.staff, [t.g]);
    assert.equal(got.statusCode, 201, JSON.stringify(got.body));
    assert.deepEqual([got.body.id, got.body.reinstated, got.body.gymIds], [t.staff.id, true, [t.g]]);
    const now = await row(t.staff);
    assert.deepEqual([now.accountStatus, now.gymId, now.aclPermissions], ['active', t.g, ['members']], 'the old owner\'s payments scope is gone');
    assert.equal(now.firebaseUid, t.staff.firebaseUid);
    assert.deepEqual(firebaseCalls, [], 'the owner\'s PIN is never set on an account that already exists');
    assert.equal(+now.sessionsValidAfter, +released.sessionsValidAfter);
    const base = { ...claimsOf(t.staff), aclPermissions: ['members'] };
    assert.deepEqual((await call(ownerListMembers, { ...base, iat: Math.floor(Date.now() / 1000) - 60 })).body, { error: 'session_ended' });
    assert.equal((await call(ownerListMembers, base)).statusCode, 200, 'a new sign-in works at once');
    assert.deepEqual((await call(ownerListStaff, claimsOf(t.newOwner))).body.map(s => s.id), [t.staff.id]);
    const membership = await db('OrgMembership').where({ personaId: t.staff.id, gymId: t.g, role: 'staff', status: 'active' }).first();
    assert.deepEqual(membership?.aclPermissions, ['members'], 'the Identity V2 membership follows');
    const [audit] = await db('AuditLog').where({ target: t.staff.id, action: 'gym_staff_reinstated' });
    assert.equal(audit.actor, t.newOwner.id);
  });
});

test('flag off: adding the email again is refused as before', async () => {
  const t = await transferred();
  await withFlags([], async () => {
    assert.deepEqual([(await add(t.newOwner, t.staff, [t.g])).body, (await row(t.staff)).accountStatus], [{ error: 'email_already_in_use' }, 'suspended']);
  });
});

test('not released, not added: suspended by an owner, still at another gym, or suspended without a transfer', async () => {
  const before = await transferred({ staffStatus: 'suspended' });
  const elsewhere = await transferred({ alsoAt: [await makeGym()] });
  const plain = await makeUser({ userType: 'gym_staff', gymIds: [], gymId: null, accountStatus: 'suspended' });
  await withFlags(REVOKE, async () => {
    for (const [owner, staff, g] of [[before.newOwner, before.staff, before.g], [elsewhere.newOwner, elsewhere.staff, elsewhere.g], [before.newOwner, plain, before.g]]) {
      const kept = await row(staff);
      assert.deepEqual((await add(owner, staff, [g])).body, { error: 'email_already_in_use' });
      const now = await row(staff);
      assert.deepEqual([now.accountStatus, now.gymIds], [kept.accountStatus, kept.gymIds]);
    }
  });
});

test('an owner cannot use it for a gym that is not theirs, and a later suspension holds through the next transfer', async () => {
  const t = await transferred();
  await withFlags(REVOKE, async () => {
    assert.equal((await add(t.oldOwner, t.staff, [t.g])).body.error, 'must_assign_to_at_least_one_owned_gym');
    assert.equal((await add(t.newOwner, t.staff, [t.g])).statusCode, 201);
    await call(ownerUpdateStaff, claimsOf(t.newOwner), { params: { id: t.staff.id }, body: { accountStatus: 'suspended' } });
    const third = await makeUser({ userType: 'gym_operator', gymIds: [], gymId: null });
    await reassign(t.newOwner, []); await reassign(third, [t.g]);
    assert.deepEqual((await add(third, t.staff, [t.g])).body, { error: 'email_already_in_use' });
  });
});

test('two owners adding the same person at once: exactly one wins', async () => {
  const t = await transferred();
  const g2 = await makeGym();
  const other = await makeUser({ userType: 'gym_operator', gymIds: [g2], gymId: g2 });
  await withFlags(REVOKE, async () => {
    const codes = (await Promise.all([add(t.newOwner, t.staff, [t.g]), add(other, t.staff, [g2])])).map(r => r.statusCode).sort();
    assert.deepEqual(codes, [201, 409]);
    assert.equal((await row(t.staff)).gymIds.length, 1);
    assert.equal((await db('AuditLog').where({ target: t.staff.id, action: 'gym_staff_reinstated' })).length, 1);
  });
});

test('by invitation: a released staff member accepts and works again with the invitation\'s permissions; off keeps the refusal', async () => {
  for (const on of [false, true]) {
    const t = await transferred();
    // The person signs in with their member profile: a suspended staff profile cannot open a session.
    const member = { id: uniq('usr_back'), userType: 'member' };
    await db('User').insert({ ...member, personId: t.staff.personId, firebaseUid: t.staff.firebaseUid, email: t.staff.email, accountStatus: 'active', approvalStatus: 'approved', createdAt: new Date(), updatedAt: new Date() });
    await db('LoginIdentifier').insert({ id: uniq('lid'), personId: t.staff.personId, type: 'email', value: t.staff.email, normalizedValue: t.staff.email.toLowerCase(), verifiedAt: new Date(), status: 'active' });
    assert.equal((await row(member)).personId, t.staff.personId);
    await withFlags(on ? [...INVITES, ...REVOKE] : INVITES, async () => {
      const sent = await call(gymCreateInvitation, claimsOf(t.newOwner), { params: { gymId: t.g }, body: { role: 'staff', email: t.staff.email, aclPermissions: ['checkins'] } });
      assert.equal(sent.statusCode, 201, JSON.stringify(sent.body));
      assert.equal((await row(t.staff)).accountStatus, 'suspended', 'nothing changes until they accept');
      const got = await call(acceptMyInvitation, claimsOf(member), { params: { invitationId: sent.body.invitation.id } });
      const now = await row(t.staff);
      if (!on) { assert.equal(got.body.error, 'already_staff_elsewhere'); return; }
      assert.equal(got.statusCode, 200, JSON.stringify(got.body));
      assert.deepEqual([now.accountStatus, now.gymIds, now.aclPermissions], ['active', [t.g], ['checkins']]);
      const membership = await db('OrgMembership').where({ personaId: t.staff.id, gymId: t.g, role: 'staff', status: 'active' }).first();
      assert.deepEqual([membership?.aclPermissions, membership?.source], [['checkins'], 'invite']);
    });
  }
});
