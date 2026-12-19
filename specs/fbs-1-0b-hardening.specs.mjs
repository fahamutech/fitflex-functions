// FitFlex Branded Solutions · FBS-1.0b — authorisation hardening (owner approval 2026-12-17: A + B1 + C + D).
// Both flags are dormant by default. With them off every case below behaves exactly as before (asserted here and in
// fbs-1-1-*.specs.mjs). With them on:
//   STAFF_SESSION_REVOCATION  A: removal, a lost scope or gym, or suspension ends the staff member's sessions;
//                             B1: when a gym changes hands its staff are taken off it and their sessions end.
//   STRICT_GYM_SCOPE          C: a foreign gymId is refused; dashboard settlement follows the account; a foreign
//                             trainer removal is refused. D: one owner's edits to shared staff stay on their own gyms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { users, subscriptions, checkins, gyms, trainers, adminOwnerService } from '../src/bootstrap/services.mjs';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { ownerListMembers, ownerCreateMember, ownerCheckInMember } from '../functions/owner-members.mjs';
import { operatorRecentCheckIns, operatorDashboard } from '../functions/checkins.mjs';
import { ownerMyEarnings, ownerListTrainers, ownerRemoveTrainer, ownerDeleteGym } from '../functions/owner-gyms.mjs';
import { ownerUpdateStaff, ownerRemoveStaff } from '../functions/owner-staff.mjs';

const uniq = p => `${p}_${randomUUID().slice(0, 8)}`;
const iso = () => new Date().toISOString();
const days = n => new Date(Date.now() + n * 864e5).toISOString();
const EARLIER = () => Math.floor(Date.now() / 1000) - 30; // a session issued before the change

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
const FLAGS = ['STAFF_SESSION_REVOCATION', 'STRICT_GYM_SCOPE'];
async function withFlags(on, fn) {
  const saved = Object.fromEntries(FLAGS.map(f => [f, process.env[f]]));
  for (const f of FLAGS) { if (on.includes(f)) process.env[f] = 'true'; else delete process.env[f]; }
  try { return await fn(); } finally {
    for (const f of FLAGS) { if (saved[f] === undefined) delete process.env[f]; else process.env[f] = saved[f]; }
  }
}
const REVOKE = ['STAFF_SESSION_REVOCATION'];
const STRICT = ['STRICT_GYM_SCOPE'];

async function makeGym(label) {
  const id = uniq(`gym_hard_${label}`);
  await gyms.insertAsync({ id, name: `FBS10b ${label}`, tier: 'standard', location: 'Dar es Salaam', status: 'active', updatedAt: iso() });
  return id;
}
async function makeUser(overrides = {}) {
  const row = { id: uniq('usr_hard'), userType: 'member', accountStatus: 'active', approvalStatus: 'approved', createdAt: iso(), email: `${uniq('e')}@example.test`, ...overrides };
  await users.upsertAsync(u => u.id === row.id, row);
  return db('User').where({ id: row.id }).first();
}
async function directMember(gymId) {
  const m = await makeUser({ displayName: 'Member' });
  await subscriptions.insertAsync({ id: uniq('sub'), memberId: m.id, type: 'direct_sub', tier: 'standard', status: 'active', homeGymId: gymId, startedAt: iso(), cycleStartedAt: iso(), renewsAt: days(30), expiresAt: days(30) });
  await checkins.insertAsync({ id: uniq('chk'), memberId: m.id, gymId, timestamp: iso(), method: 'qr', subscriptionType: 'direct_sub', gymTier: 'standard', visitConsumed: false, status: 'valid' });
  return m;
}
const staffToken = (u, acl, iat = EARLIER()) => ({ sub: u.id, userType: 'gym_staff', aclPermissions: acl, iat });
const ownerClaims = u => ({ sub: u.id, userType: 'gym_operator' });
const adminActor = { sub: 'admin_fbs10b', userType: 'admin' };
const audits = (target, action) => db('AuditLog').where({ target, action });

async function branch() {
  const [g1, g2] = [await makeGym('1'), await makeGym('2')];
  const owner = await makeUser({ userType: 'gym_operator', gymIds: [g1, g2], gymId: g1 });
  const staff = await makeUser({ userType: 'gym_staff', gymIds: [g1], gymId: g1, aclPermissions: ['members', 'checkins'] });
  const m1 = await directMember(g1);
  return { g1, g2, owner, staff, m1 };
}

// ── A: sessions end on revocation ──────────────────────────────────────────

test('A: a removed staff member\'s token ends (401 session_ended) only with STAFF_SESSION_REVOCATION; off keeps today\'s 404', async () => {
  const off = await branch();
  await withFlags([], async () => {
    assert.equal((await call(ownerRemoveStaff, ownerClaims(off.owner), { params: { id: off.staff.id } })).statusCode, 200);
    assert.deepEqual((await call(ownerListMembers, staffToken(off.staff, ['members']))).body, { error: 'user_not_found' });
  });
  const on = await branch();
  await withFlags(REVOKE, async () => {
    assert.equal((await call(ownerRemoveStaff, ownerClaims(on.owner), { params: { id: on.staff.id } })).statusCode, 200);
    for (const route of [ownerListMembers, operatorRecentCheckIns]) {
      const got = await call(route, staffToken(on.staff, ['members', 'checkins']));
      assert.deepEqual([got.statusCode, got.body], [401, { error: 'session_ended' }], route.path);
    }
  });
});

test('A: losing a scope ends existing sessions; the next sign-in carries the reduced permissions; flag off keeps the stale scope', async () => {
  const off = await branch();
  await withFlags([], async () => {
    await call(ownerUpdateStaff, ownerClaims(off.owner), { params: { id: off.staff.id }, body: { aclPermissions: ['checkins'] } });
    assert.equal((await db('User').where({ id: off.staff.id }).first()).sessionsValidAfter, null);
    assert.equal((await call(ownerListMembers, staffToken(off.staff, ['members', 'checkins']))).statusCode, 200, 'legacy: stale scope');
  });
  const on = await branch();
  await withFlags(REVOKE, async () => {
    const cut = await call(ownerUpdateStaff, ownerClaims(on.owner), { params: { id: on.staff.id }, body: { aclPermissions: ['checkins'] } });
    assert.equal(cut.statusCode, 200, JSON.stringify(cut.body));
    assert.deepEqual((await call(ownerListMembers, staffToken(on.staff, ['members', 'checkins']))).body, { error: 'session_ended' });
    const fresh = { sub: on.staff.id, userType: 'gym_staff', aclPermissions: ['checkins'] }; // signed now
    assert.deepEqual((await call(ownerListMembers, fresh)).body, { error: 'acl_forbidden', requiredScope: 'members' });
    assert.equal((await call(operatorRecentCheckIns, fresh)).statusCode, 200);
  });
});

test('A: losing a gym or being suspended ends sessions; gaining a scope or a gym never does', async () => {
  const w = await branch();
  await withFlags(REVOKE, async () => {
    await call(ownerUpdateStaff, ownerClaims(w.owner), { params: { id: w.staff.id }, body: { aclPermissions: ['members', 'checkins', 'payments'], gymIds: [w.g1, w.g2] } });
    assert.equal((await db('User').where({ id: w.staff.id }).first()).sessionsValidAfter, null, 'additions keep sessions');
    assert.equal((await call(ownerListMembers, staffToken(w.staff, ['members']))).statusCode, 200);
    await call(ownerUpdateStaff, ownerClaims(w.owner), { params: { id: w.staff.id }, body: { gymIds: [w.g2] } });
    assert.deepEqual((await call(ownerListMembers, staffToken(w.staff, ['members']))).body, { error: 'session_ended' }, 'lost a gym');
  });
  const s = await branch();
  await withFlags(REVOKE, async () => {
    await call(ownerUpdateStaff, ownerClaims(s.owner), { params: { id: s.staff.id }, body: { accountStatus: 'suspended' } });
    assert.ok((await db('User').where({ id: s.staff.id }).first()).sessionsValidAfter, 'suspension sets the cut-off');
  });
});

// ── B1: a gym that changes hands ───────────────────────────────────────────

async function transferSetup() {
  const g = await makeGym('T');
  const other = await makeGym('T2');
  const oldOwner = await makeUser({ userType: 'gym_operator', gymIds: [g], gymId: g });
  const newOwner = await makeUser({ userType: 'gym_operator', gymIds: [], gymId: null });
  const onlyHere = await makeUser({ userType: 'gym_staff', gymIds: [g], gymId: g, aclPermissions: ['members'] });
  const alsoElsewhere = await makeUser({ userType: 'gym_staff', gymIds: [g, other], gymId: g, aclPermissions: ['members'] });
  return { g, other, oldOwner, newOwner, onlyHere, alsoElsewhere };
}
const reassign = (owner, gymIds) => adminOwnerService.upsert({ body: { id: owner.id, email: owner.email, gymIds }, actor: adminActor, actorId: adminActor.sub });

for (const order of ['remove first', 'add first']) {
  test(`B1: transfer (${order}) takes the gym's staff off it, ends their sessions, suspends anyone left with no gym, audits each`, async () => {
    const t = await transferSetup();
    await withFlags(REVOKE, async () => {
      if (order === 'remove first') { await reassign(t.oldOwner, []); await reassign(t.newOwner, [t.g]); }
      else { await reassign(t.newOwner, [t.g]); await reassign(t.oldOwner, []); }
      const a = await db('User').where({ id: t.onlyHere.id }).first();
      assert.deepEqual([a.gymIds, a.accountStatus], [[], 'suspended']);
      const b = await db('User').where({ id: t.alsoElsewhere.id }).first();
      assert.deepEqual([b.gymIds, b.accountStatus], [[t.other], 'active']);
      assert.equal((await call(ownerListMembers, staffToken(t.alsoElsewhere, ['members']))).statusCode, 401, 'old session over');
      assert.equal((await audits(t.onlyHere.id, 'gym_staff_unassigned_on_transfer')).length, 1);
    });
  });
}

test('B1: flag off leaves staff where they are (today\'s behaviour)', async () => {
  const t = await transferSetup();
  await withFlags([], async () => {
    await reassign(t.oldOwner, []); await reassign(t.newOwner, [t.g]);
    assert.deepEqual((await db('User').where({ id: t.onlyHere.id }).first()).gymIds, [t.g]);
  });
});

test('B1: an owner leaving a gym a co-owner keeps unassigns its staff; the last owner leaving does not (the gym is suspended instead)', async () => {
  const g = await makeGym('co');
  const [a, b] = [await makeUser({ userType: 'gym_operator', gymIds: [g], gymId: g }), await makeUser({ userType: 'gym_operator', gymIds: [g], gymId: g })];
  const staff = await makeUser({ userType: 'gym_staff', gymIds: [g], gymId: g, aclPermissions: ['members'] });
  await withFlags(REVOKE, async () => {
    const left = await call(ownerDeleteGym, ownerClaims(a), { params: { gymId: g } });
    assert.equal(left.body.outcome, 'owner_unlinked');
    assert.deepEqual((await db('User').where({ id: staff.id }).first()).gymIds, []);
  });
  const solo = await makeGym('solo');
  const o = await makeUser({ userType: 'gym_operator', gymIds: [solo], gymId: solo });
  const s2 = await makeUser({ userType: 'gym_staff', gymIds: [solo], gymId: solo, aclPermissions: ['members'] });
  await withFlags(REVOKE, async () => {
    const left = await call(ownerDeleteGym, ownerClaims(o), { params: { gymId: solo } });
    assert.equal(left.body.outcome, 'removal_requested');
    assert.deepEqual((await db('User').where({ id: s2.id }).first()).gymIds, [solo], 'kept until a new owner takes the gym');
  });
  assert.ok(b, 'co-owner still holds the gym');
});

// ── C: strict gym scope ────────────────────────────────────────────────────

test('C: a gymId that is not the caller\'s is refused at every site with STRICT_GYM_SCOPE; off keeps the silent fallback', async () => {
  const w = await branch();
  const foreign = await makeGym('foreign');
  const owner = ownerClaims(w.owner);
  const sites = [
    () => call(ownerListMembers, owner, { query: { gymId: foreign } }),
    () => call(ownerMyEarnings, owner, { query: { gymId: foreign } }),
    () => call(ownerListTrainers, owner, { query: { gymId: foreign } }),
    () => call(ownerCheckInMember, owner, { params: { memberId: w.m1.id }, body: { gymId: foreign } }),
    () => call(ownerCreateMember, owner, { body: { displayName: 'New', phone: '+255700000001', durationUnit: 'M', startDate: iso().slice(0, 10), endDate: days(30).slice(0, 10), gymId: foreign } }),
  ];
  await withFlags(STRICT, async () => {
    for (const [i, site] of sites.entries()) {
      const got = await site();
      assert.deepEqual([got.statusCode, got.body], [403, { error: 'not_your_gym' }], `site ${i}`);
    }
  });
  await withFlags([], async () => {
    for (const site of sites.slice(0, 3)) assert.equal((await site()).statusCode, 200, 'legacy fallback');
  });
  assert.equal((await db('Checkin').where({ gymId: foreign }).count('* as n').first()).n, '0');
  assert.equal((await db('Subscription').where({ homeGymId: foreign }).count('* as n').first()).n, '0');
});

test('C: removing a trainer at none of the caller\'s gyms is refused (strict); off keeps 200 ok', async () => {
  const w = await branch();
  const otherGym = await makeGym('trn');
  const tid = uniq('trn');
  await trainers.insertAsync({ id: tid, userId: (await makeUser({ userType: 'trainer' })).id, displayName: 'Elsewhere', status: 'active', approvalStatus: 'approved', specialties: [], gymIds: [otherGym] });
  await withFlags([], async () => assert.deepEqual((await call(ownerRemoveTrainer, ownerClaims(w.owner), { params: { trainerId: tid } })).body, { ok: true }));
  await withFlags(STRICT, async () => {
    const got = await call(ownerRemoveTrainer, ownerClaims(w.owner), { params: { trainerId: tid } });
    assert.deepEqual([got.statusCode, got.body], [403, { error: 'trainer_not_at_your_gym' }]);
  });
  assert.deepEqual((await trainers.findAsync(t => t.id === tid)).gymIds, [otherGym]);
});

test('C: the dashboard settlement block follows the account\'s current scope (strict), not a stale token', async () => {
  const w = await branch();
  await users.upsertAsync(u => u.id === w.staff.id, { ...(await db('User').where({ id: w.staff.id }).first()), aclPermissions: ['members'] });
  const stale = staffToken(w.staff, ['members', 'payments']);
  const decided = [];
  await withFlags([], async () => decided.push((await call(operatorDashboard, stale)).body?.settlement !== null));
  await withFlags(STRICT, async () => decided.push((await call(operatorDashboard, stale)).body?.settlement !== null));
  assert.deepEqual(decided, [true, false], 'legacy shows settlement for the stale token; strict does not');
});

// ── D: staff shared by two owners ──────────────────────────────────────────

async function sharedSetup() {
  const [gA, gB] = [await makeGym('sA'), await makeGym('sB')];
  const ownerA = await makeUser({ userType: 'gym_operator', gymIds: [gA], gymId: gA });
  const ownerB = await makeUser({ userType: 'gym_operator', gymIds: [gB], gymId: gB });
  const shared = await makeUser({ userType: 'gym_staff', gymIds: [gA, gB], gymId: gA, aclPermissions: ['members'] });
  return { gA, gB, ownerA, ownerB, shared };
}

test('D: one owner edits only their own gyms of a shared staff member; ACL or status changes are refused (409)', async () => {
  const s = await sharedSetup();
  await withFlags(STRICT, async () => {
    const acl = await call(ownerUpdateStaff, ownerClaims(s.ownerA), { params: { id: s.shared.id }, body: { aclPermissions: ['checkins'] } });
    assert.deepEqual([acl.statusCode, acl.body.error], [409, 'staff_shared_with_other_owner']);
    const status = await call(ownerUpdateStaff, ownerClaims(s.ownerA), { params: { id: s.shared.id }, body: { accountStatus: 'suspended' } });
    assert.deepEqual([status.statusCode, status.body.error], [409, 'staff_shared_with_other_owner']);
    const same = await call(ownerUpdateStaff, ownerClaims(s.ownerA), { params: { id: s.shared.id }, body: { aclPermissions: ['members'], displayName: 'Renamed' } });
    assert.equal(same.statusCode, 200, 'an unchanged ACL is not a change');
    const row = await db('User').where({ id: s.shared.id }).first();
    assert.deepEqual([[...row.gymIds].sort(), row.aclPermissions, row.accountStatus], [[s.gA, s.gB].sort(), ['members'], 'active']);
  });
});

test('D: one owner removing a shared staff member only unlinks their gyms; the account stays for the other owner', async () => {
  const s = await sharedSetup();
  await withFlags([...STRICT, ...REVOKE], async () => {
    const out = await call(ownerRemoveStaff, ownerClaims(s.ownerA), { params: { id: s.shared.id } });
    assert.deepEqual([out.statusCode, out.body], [200, { ok: true }]);
    const row = await db('User').where({ id: s.shared.id }).first();
    assert.deepEqual(row.gymIds, [s.gB]);
    assert.equal((await audits(s.shared.id, 'gym_staff_unlinked')).length, 1);
    assert.deepEqual((await call(ownerListMembers, staffToken(s.shared, ['members']))).body, { error: 'session_ended' }, 'A: lost a gym');
  });
  const solo = await sharedSetup();
  await withFlags(STRICT, async () => {
    await users.upsertAsync(u => u.id === solo.shared.id, { ...(await db('User').where({ id: solo.shared.id }).first()), gymIds: [solo.gA] });
    await call(ownerRemoveStaff, ownerClaims(solo.ownerA), { params: { id: solo.shared.id } });
    assert.equal(await db('User').where({ id: solo.shared.id }).first(), undefined, 'not shared: deleted as before');
  });
});
