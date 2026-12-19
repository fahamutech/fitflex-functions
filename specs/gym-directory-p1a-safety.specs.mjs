// Gym directory Phase 1A — the four safety fixes, against the CI database.
//   R-01 new gym ids cannot collide and a create never overwrites a gym
//   R-03 removing a gym never deletes it or anything that refers to it
//   R-04 GET /gyms/:id hides gyms that are not on the public list from strangers
//   R-05 a suspended (or otherwise unusable) gym takes no visit by any route
// Synthetic data only; every row made here is removed afterwards.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { users, gyms, checkins, auditLog, invoices } from '../src/bootstrap/collections.mjs';
import {
  gymService, ownerGymService, checkInService, operatorService, memberManagement, adminOwnerService, accountService,
} from '../src/bootstrap/services.mjs';
import { createGymService } from '../src/services/gym-service.mjs';
import { getGym, adminDeleteGym, adminUpsertGym } from '../functions/gyms.mjs';
import { adminGymEntranceQr } from '../functions/checkins.mjs';
import { issue as issueMemberQr, issueGymQr } from '../src/auth/qr-token.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

const uid = (p) => `${p}_${randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const made = { users: [], gyms: [] };
const ADMIN = { sub: 'admin_p1a', userType: 'admin', portalUser: false };

after(async () => {
  const ids = made.gyms;
  if (ids.length) {
    for (const t of ['Checkin', 'Invoice', 'Subscription', 'PaymentRequest']) {
      const col = t === 'Subscription' ? 'homeGymId' : 'gymId';
      await db(t).whereIn(col, ids).del().catch(() => {});
    }
    await db('OrgMembership').whereIn('gymId', ids).del().catch(() => {});
    for (const id of ids) await gyms.removeAsync(g => g.id === id).catch(() => {});
    await db('Gym').whereIn('id', ids).del();
  }
  if (made.users.length) {
    await db('Subscription').whereIn('memberId', made.users).del().catch(() => {});
    await db('User').whereIn('id', made.users).del();
  }
});

async function makeGym(extra = {}) {
  await gyms.ready;
  const id = extra.id || uid('gym');
  await gyms.insertAsync({
    id, name: `P1A Gym ${id}`, tier: 'standard', location: 'Dar es Salaam', status: 'active',
    venueType: 'physical', accessMode: 'paid_visit', ratePerDay: 5000, perVisitRate: 5000,
    createdAt: nowIso(), updatedAt: nowIso(), ...extra,
  });
  made.gyms.push(id);
  return id;
}
async function makeUser(userType, extra = {}) {
  const id = uid('usr');
  await users.insertAsync({ id, userType, displayName: 'P1A Tester', accountStatus: 'active', approvalStatus: 'approved', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: nowIso(), ...extra });
  made.users.push(id);
  return id;
}
async function directMember(gymId) {
  const memberId = await makeUser('member');
  const start = new Date();
  await memberManagement.activateDirectMembership({
    memberId, gymId, tier: 'standard', startDate: start.toISOString(), endDate: new Date(+start + 30 * 86400e3).toISOString(), paidAmount: 0,
  });
  return memberId;
}
const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
async function call(route, { claims, params = {}, body = {}, query = {} } = {}) {
  const req = { headers: claims ? { authorization: `Bearer ${sign(claims)}` } : {}, params, body, query };
  const out = res();
  for (const guard of guardList(route.onGuard)) {
    let passed = false;
    await guard(req, out, () => { passed = true; });
    if (!passed) return out;
  }
  await route.onRequest(req, out);
  return out;
}
const suspend = async (gymId) => {
  await gyms.updateAsync(g => g.id === gymId, { status: 'suspended' });
};

// ── R-01 ────────────────────────────────────────────────────────────────────

test('R-01: an admin-created gym gets a long random id and is inserted, never upserted', async () => {
  const out = await call(adminUpsertGym, { claims: ADMIN, body: { name: 'P1A New Gym', tier: 'standard', location: 'Arusha' } });
  assert.equal(out.statusCode, 200, JSON.stringify(out.body));
  made.gyms.push(out.body.id);
  assert.match(out.body.id, /^gym_[0-9a-f]{32}$/);
  assert.ok(await db('Gym').where({ id: out.body.id }).first());
});

test('R-01: a drawn id that is already taken is drawn again; the existing gym is untouched', async () => {
  const existing = await makeGym({ name: 'P1A Existing' });
  const fresh = `gym_${randomUUID().replace(/-/g, '')}`;
  const draws = [existing, fresh];
  const svc = createGymService({ gyms, users, checkins, auditLog, makeGymId: () => draws.shift() });
  const out = await svc.upsert({ body: { name: 'P1A Colliding', tier: 'standard' }, actorId: 'admin_p1a' });
  made.gyms.push(out.gym.id);
  assert.equal(out.gym.id, fresh);
  assert.equal((await db('Gym').where({ id: existing }).first()).name, 'P1A Existing');
});

test('R-01: the database refusing a taken id leaves no phantom row in the in-memory copy, and the gym is untouched', async () => {
  const existing = await makeGym({ name: 'P1A Kept' });
  const svc = createGymService({ gyms, users, checkins, auditLog, makeGymId: () => existing });
  // Bypass the pre-check: every draw is the taken id, so the insert itself is refused each time.
  const realFind = gyms.findByIdAsync;
  gyms.findByIdAsync = async () => null;
  let out;
  try {
    out = await svc.insertNewGym({ ...svc.normalizeGymPayload({ name: 'P1A Intruder', tier: 'standard' }, null) });
  } finally {
    gyms.findByIdAsync = realFind;
  }
  assert.deepEqual(out, { error: 'gym_id_unavailable', status: 503 });
  assert.equal(gyms.filter(g => g.id === existing).length, 1, 'one cached row only');
  assert.equal(gyms.find(g => g.id === existing).name, 'P1A Kept');
  assert.equal((await db('Gym').where({ id: existing }).first()).name, 'P1A Kept');
  const chosen = await svc.insertNewGym({ ...svc.normalizeGymPayload({ name: 'P1A Intruder', tier: 'standard' }, null), id: existing }, { idChosen: true });
  assert.deepEqual(chosen, { error: 'gym_id_taken', status: 409 });
});

test('R-01: 25 gyms created at once all get distinct ids and all are saved', async () => {
  const outs = await Promise.all(Array.from({ length: 25 }, (_, i) => gymService.upsert({ body: { name: `P1A Burst ${i}`, tier: 'standard' }, actorId: 'admin_p1a' })));
  const ids = outs.map(o => o.gym.id);
  made.gyms.push(...ids);
  assert.equal(new Set(ids).size, 25);
  assert.equal(Number((await db('Gym').whereIn('id', ids).count('* as n'))[0].n), 25);
});

test('R-01: editing a gym by id still updates it in place', async () => {
  const id = await makeGym({ name: 'P1A Before' });
  const out = await call(adminUpsertGym, { claims: ADMIN, body: { id, name: 'P1A After', tier: 'standard' } });
  assert.equal(out.statusCode, 200);
  assert.equal(out.body.id, id);
  assert.equal((await db('Gym').where({ id }).first()).name, 'P1A After');
});

test('R-01: owner sign-up and owner "add gym" use new ids, insert only', async () => {
  const ownerId = await makeUser('gym_operator', { email: `${uid('o')}@p1a.test` });
  const owner = await users.findByIdAsync(ownerId);
  const reg = await ownerGymService.registerOwner({ user: owner, body: { gyms: [{ name: 'P1A Owner Gym', tier: 'standard', location: 'Mwanza', id: 'gym_somebody_elses' }] } });
  assert.ok(!reg.error, JSON.stringify(reg));
  made.gyms.push(...reg.gymIds);
  assert.match(reg.gymIds[0], /^gym_[0-9a-f]{32}$/);
  const added = await ownerGymService.createGym({ owner: await users.findByIdAsync(ownerId), body: { name: 'P1A Second', id: reg.gymIds[0] } });
  made.gyms.push(added.gym.id);
  assert.notEqual(added.gym.id, reg.gymIds[0]);
  assert.equal((await db('Gym').where({ id: reg.gymIds[0] }).first()).name, 'P1A Owner Gym');
});

// ── R-03 ────────────────────────────────────────────────────────────────────

test('R-03: the last owner removing a gym keeps the gym, its visits and invoices; the gym stops trading', async () => {
  const gymId = await makeGym();
  const ownerId = await makeUser('gym_operator', { gymId, gymIds: [gymId] });
  const memberId = await directMember(gymId);
  const visit = await checkInService.perform({ memberId, gymId });
  assert.equal(visit.ok, true, JSON.stringify(visit));
  const invoiceId = uid('inv');
  await invoices.insertAsync({ id: invoiceId, gymId, gymName: 'P1A', ownerId, amount: 1000, status: 'unpaid', createdBy: 'admin_p1a', createdAt: nowIso() });

  const out = await ownerGymService.deleteGym({ owner: await users.findByIdAsync(ownerId), gymId });
  assert.deepEqual(out, { ok: true, outcome: 'removal_requested' });
  const gym = await db('Gym').where({ id: gymId }).first();
  assert.ok(gym, 'gym row kept');
  assert.notEqual(gym.status, 'active', 'no longer trading');
  assert.ok(await db('Checkin').where({ gymId }).first(), 'visit kept');
  assert.ok(await db('Invoice').where({ id: invoiceId }).first(), 'invoice kept');
  assert.ok(await db('Subscription').where({ homeGymId: gymId }).first(), 'paid membership kept');
  const owner = await db('User').where({ id: ownerId }).first();
  assert.deepEqual(owner.gymIds || [], []);
  const audit = await db('AuditLog').where({ target: gymId, action: 'gym_owner_removal_requested' }).first();
  assert.ok(audit, 'audited');
});

test('R-03: the last owner removed by an admin, by deleting the account or by unassigning the gym, suspends the gym and keeps its history', async () => {
  for (const how of ['delete_owner', 'unassign', 'delete_own_account']) {
    const gymId = await makeGym();
    const ownerId = await makeUser('gym_operator', { gymId, gymIds: [gymId], email: `${uid('o')}@p1a.test` });
    const memberId = await directMember(gymId);
    if (how === 'delete_owner') {
      const out = await adminOwnerService.remove({ id: ownerId, actorId: 'admin_p1a', reason: 'synthetic test' });
      assert.ok(!out.error, JSON.stringify(out));
    } else if (how === 'unassign') {
      const out = await adminOwnerService.upsert({ body: { id: ownerId, gymIds: [] }, actorId: 'admin_p1a' });
      assert.ok(!out.error, JSON.stringify(out));
    } else {
      const out = await accountService.deleteMyAccount(await users.findByIdAsync(ownerId));
      assert.ok(out?.ok, JSON.stringify(out));
    }
    const g = await db('Gym').where({ id: gymId }).first();
    assert.deepEqual([g.ownershipStatus, g.commercialStatus, g.listingVisibility, g.status, g.ownerReviewRequired, g.commercialStatusReason],
      ['unclaimed', 'suspended', 'unlisted', 'suspended', true, 'owner_removed_pending_admin_review'], how);
    assert.ok(await db('Subscription').where({ homeGymId: gymId, memberId }).first(), `${how}: plan kept`);
    assert.equal(Number((await db('AuditLog').where({ target: gymId, action: 'gym_suspended_last_owner_left' }).count({ n: '*' }))[0].n), 1, how);
  }
});

test('R-03: handing a gym to a new owner before the old one leaves never interrupts it', async () => {
  const gymId = await makeGym();
  const old = await makeUser('gym_operator', { gymId, gymIds: [gymId], email: `${uid('o')}@p1a.test` });
  const next = await makeUser('gym_operator', { email: `${uid('o')}@p1a.test` });
  await adminOwnerService.upsert({ body: { id: next, gymIds: [gymId] }, actorId: 'admin_p1a' });
  await adminOwnerService.upsert({ body: { id: old, gymIds: [] }, actorId: 'admin_p1a' });
  const g = await db('Gym').where({ id: gymId }).first();
  assert.deepEqual([g.ownershipStatus, g.commercialStatus, g.status], ['claimed', 'active', 'active']);
});

test('R-03: a co-owner leaving only unlinks them; the gym keeps trading', async () => {
  const gymId = await makeGym();
  const a = await makeUser('gym_operator', { gymId, gymIds: [gymId] });
  await makeUser('gym_operator', { gymId, gymIds: [gymId] });
  const out = await ownerGymService.deleteGym({ owner: await users.findByIdAsync(a), gymId });
  assert.deepEqual(out, { ok: true, outcome: 'owner_unlinked' });
  assert.equal((await db('Gym').where({ id: gymId }).first()).status, 'active');
});

test('R-03: staff cannot remove a gym from anyone', async () => {
  const gymId = await makeGym();
  const staff = await makeUser('gym_staff', { gymId, gymIds: [gymId] });
  const out = await ownerGymService.deleteGym({ owner: await users.findByIdAsync(staff), gymId });
  assert.deepEqual(out, { error: 'owner_only', status: 403 });
  assert.ok(await db('Gym').where({ id: gymId }).first());
});

test('R-03: admin delete refuses a gym any record refers to, and names the tables', async () => {
  const gymId = await makeGym();
  await invoices.insertAsync({ id: uid('inv'), gymId, gymName: 'P1A', amount: 500, status: 'paid', createdBy: 'admin_p1a', createdAt: nowIso() });
  const out = await call(adminDeleteGym, { claims: ADMIN, params: { id: gymId } });
  assert.equal(out.statusCode, 409);
  assert.equal(out.body.error, 'gym_has_activity_or_operator');
  assert.ok(out.body.referencedBy.includes('Invoice'), JSON.stringify(out.body));
  assert.ok(await db('Gym').where({ id: gymId }).first());
});

test('R-03: admin delete still removes a gym created by mistake that nothing refers to', async () => {
  const gymId = await makeGym();
  const out = await call(adminDeleteGym, { claims: ADMIN, params: { id: gymId } });
  assert.equal(out.statusCode, 200, JSON.stringify(out.body));
  assert.equal(await db('Gym').where({ id: gymId }).first(), undefined);
});

// ── R-04 ────────────────────────────────────────────────────────────────────

test('R-04: a suspended gym is hidden from strangers but opens for admins, its owner and members with history', async () => {
  const gymId = await makeGym();
  const ownerId = await makeUser('gym_operator', { gymId, gymIds: [gymId] });
  const memberWithHistory = await directMember(gymId);
  const stranger = await makeUser('member');
  const active = await call(getGym, { params: { id: gymId } });
  assert.equal(active.statusCode, 200, 'an active gym is public, as before');
  await suspend(gymId);
  assert.equal((await call(getGym, { params: { id: gymId } })).statusCode, 404, 'anonymous');
  assert.equal((await call(getGym, { claims: { sub: stranger, userType: 'member' }, params: { id: gymId } })).statusCode, 404, 'stranger');
  assert.equal((await call(getGym, { claims: ADMIN, params: { id: gymId } })).statusCode, 200, 'admin');
  assert.equal((await call(getGym, { claims: { sub: ownerId, userType: 'gym_operator' }, params: { id: gymId } })).statusCode, 200, 'owner');
  const hist = await call(getGym, { claims: { sub: memberWithHistory, userType: 'member' }, params: { id: gymId } });
  assert.equal(hist.statusCode, 200, 'member with a plan there');
  assert.ok(!('commissionRate' in hist.body), 'still public fields only');
});

// ── R-05 ────────────────────────────────────────────────────────────────────

test('R-05: a suspended gym refuses visits by every route, QR printed before included', async () => {
  const gymId = await makeGym();
  const ownerId = await makeUser('gym_operator', { gymId, gymIds: [gymId] });
  const memberId = await directMember(gymId);
  const printedBefore = issueGymQr(gymId);
  const qrBefore = await call(adminGymEntranceQr, { claims: ADMIN, params: { gymId } });
  assert.equal(qrBefore.statusCode, 200);
  await suspend(gymId);

  const scan = await checkInService.perform({ memberId, gymId });
  assert.equal(scan.ok, false);
  assert.equal(scan.failure, 'gym_not_available');
  assert.equal(scan.gymEligibility.code, 'suspended');
  assert.equal(scan.copy.swReview, 'pending_native_review');

  const memberScan = await operatorService.memberScanGym({ memberId, gymQr: printedBefore });
  assert.equal(memberScan.status, 409);
  assert.equal(memberScan.body.failure, 'gym_not_available');

  const preview = await operatorService.verifyQr({ operator: { gymIds: [gymId] }, gymId, qrToken: issueMemberQr(memberId).token });
  assert.equal(preview.body.eligible, false);
  assert.equal(preview.body.reason, 'gym_not_available');

  const staffScan = await operatorService.checkIn({ operator: await users.findByIdAsync(ownerId), gymId, qrToken: issueMemberQr(memberId).token });
  assert.notEqual(staffScan.status, 200, JSON.stringify(staffScan));

  const manual = await memberManagement.checkInMember({ owner: await users.findByIdAsync(ownerId), memberId, gymId });
  assert.equal(manual.error, 'gym_not_available');

  const adminQr = await call(adminGymEntranceQr, { claims: ADMIN, params: { gymId } });
  assert.equal(adminQr.statusCode, 409);
  assert.equal(adminQr.body.error, 'gym_not_available');
  const ownerQr = await operatorService.gymEntranceQr({ operator: await users.findByIdAsync(ownerId), gymId });
  assert.equal(ownerQr.status, 409);

  const desk = await memberManagement.createMember({ owner: await users.findByIdAsync(ownerId), body: {
    displayName: 'P1A Walk-in', phone: `+2557${String(Date.now()).slice(-8)}`, durationUnit: 'M', startDate: '2026-12-01', endDate: '2026-12-31', gymId,
  } });
  assert.equal(desk.error, 'gym_not_available');

  assert.equal(await db('Checkin').where({ gymId }).first(), undefined, 'no visit recorded');
});
