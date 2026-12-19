// Gym directory — what happens to ONE gym record when a partnership does not start, stops or changes hands, now that
// the database never lets a gym that was commercial go back to commercialStatus 'none' (M8a).
// docs/gym-directory/19-gym-lifecycle-after-m8a.md. CI database, synthetic data, removed afterwards.
//
// In every case: the same id and history, nothing sold or admitted, the listing may still be published where allowed,
// and a later owner takes over the SAME record.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { users, gyms } from '../src/bootstrap/collections.mjs';
import { gymService, gymGate, gymStateService, adminOwnerService, accountService, memberManagement } from '../src/bootstrap/services.mjs';
import { ALL_GYM_PURPOSES, HISTORICAL_PURPOSES, GYM_PURPOSES } from '../src/shared/gym-eligibility.mjs';

// These specs test the states, not the publication policy: the policy that accepts a public source is set on purpose here.
// The default (owner permission only) is tested in gym-directory-p2-corrections.specs.mjs.
process.env.GYM_DIRECTORY_PUBLICATION_BASES = 'public_source,admin_decision';

const uid = p => `${p}_m8l_${randomUUID().slice(0, 8)}`;
const now = () => new Date().toISOString();
const ADMIN = 'admin_m8l';
const made = { gyms: [], users: [] };
process.env.GYM_DIRECTORY = 'true';
const TERMS = { tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 };

after(async () => {
  delete process.env.GYM_DIRECTORY;
  for (const [t, c] of [['Checkin', 'gymId'], ['Invoice', 'gymId'], ['Subscription', 'homeGymId'], ['OrgMembership', 'gymId']]) await db(t).whereIn(c, made.gyms).del().catch(() => {});
  await db('PartnerKycCase').whereIn('userId', made.users).del().catch(() => {});
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made.gyms).del();
  await db('Subscription').whereIn('memberId', made.users).del().catch(() => {});
  await db('User').whereIn('id', made.users).del();
});

const fresh = id => db('Gym').where({ id }).first();
const state = async id => { const g = await fresh(id); return [g.ownershipStatus, g.commercialStatus, g.listingVisibility, g.operatingStatus]; };
const set = (gymId, changes) => gymStateService.transition({ gymId, changes, reason: 'synthetic test', actor: { sub: ADMIN, userType: 'admin' } });
async function account(userType, extra = {}) {
  const id = uid('usr');
  await users.insertAsync({ id, userType, displayName: 'M8L', email: `${id}@m8l.test`, accountStatus: 'active', approvalStatus: 'approved', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: now(), ...extra });
  made.users.push(id);
  return id;
}
const owner = gymId => account('gym_operator', gymId ? { gymId, gymIds: [gymId] } : {});
const kyc = (userId, status) => db('PartnerKycCase').insert({ id: uid('kyc'), partnerType: 'gym_owner', userId, status, ...(status === 'rejected' ? { reasonCode: 'other', reasonNote: 'synthetic' } : {}), tier: 2, createdAt: new Date(), updatedAt: new Date() });
async function listing() {
  const out = await gymStateService.createDirectoryRecord({ body: { name: uid('M8L Listing'), infoSource: 'synthetic' }, actorId: ADMIN });
  assert.ok(!out.error, JSON.stringify(out));
  made.gyms.push(out.gym.id);
  return out.gym.id;
}
/** A listing whose owner was linked and whose partnership was started but not approved. */
async function onboarding() {
  const id = await listing();
  const ownerId = await owner(id);
  await db('Gym').where({ id }).update(TERMS);
  assert.equal((await set(id, { commercialStatus: 'onboarding' })).gym.commercialStatus, 'onboarding');
  return { id, ownerId };
}
async function partner() {
  await gyms.ready;
  const id = uid('gym');
  await gyms.insertAsync({ id, name: uid('M8L Partner'), location: 'Dar es Salaam', status: 'active', venueType: 'physical', accessMode: 'paid_visit', ...TERMS, createdAt: now(), updatedAt: now() });
  made.gyms.push(id);
  const ownerId = await owner(id);
  const memberId = await account('member');
  await memberManagement.activateDirectMembership({ memberId, gymId: id, tier: 'standard', startDate: now(), endDate: new Date(Date.now() + 30 * 864e5).toISOString(), paidAmount: 0 });
  return { id, ownerId };
}
const NEW = ALL_GYM_PURPOSES.filter(p => !HISTORICAL_PURPOSES.has(p) && p !== GYM_PURPOSES.REVIEW);
/** Restricted: every sale and visit refused with the flags off, history allowed, and no way back to 'none'. */
async function restricted(id, code, label) {
  assert.ok(!process.env.GYM_COMMERCE_GATE);
  for (const p of NEW) assert.deepEqual([(await gymGate.check(id, p)).allowed, (await gymGate.check(id, p)).code], [false, code], `${label}: ${p}`);
  for (const p of HISTORICAL_PURPOSES) assert.equal((await gymGate.check(id, p)).allowed, true, `${label}: ${p}`);
  assert.equal((await set(id, { commercialStatus: 'none' })).error, 'partner_cannot_become_listing', label);
  await assert.rejects(db('Gym').where({ id }).update({ commercialStatus: 'none' }), /turned back into a directory listing/, label);
  assert.ok(!(await gymService.listActiveAsync()).some(g => g.id === id), `${label}: not in the partner list`);
}
/** The same record can still be shown as information, with the basis for showing it on record. */
async function canBeShown(id, label) {
  const out = await set(id, { listingVisibility: 'published', publicationBasis: 'public_source', publicationBasisNote: 'synthetic' });
  assert.ok(!out.error, `${label}: ${JSON.stringify(out)}`);
  assert.equal((await fresh(id)).listingVisibility, 'published', label);
}
/** A new owner takes over this very record: same id, no second gym, and no trading until it is activated. */
async function reclaim(id, { code }) {
  const { name } = await fresh(id);
  const next = await owner();
  const out = await adminOwnerService.upsert({ body: { id: next, gymIds: [id] }, actorId: ADMIN });
  assert.ok(!out.error, JSON.stringify(out));
  assert.equal((await fresh(id)).ownershipStatus, 'claimed');
  assert.equal((await gymGate.check(id, GYM_PURPOSES.CHECKIN)).code, code, 'a new owner alone changes nothing commercial');
  assert.equal(Number((await db('Gym').where({ name }).count({ n: '*' }))[0].n), 1, 'no duplicate record');
  return next;
}

test('L-1 abandoned onboarding: the owner goes away before approval', async () => {
  const { id, ownerId } = await onboarding();
  await adminOwnerService.upsert({ body: { id: ownerId, gymIds: [] }, actorId: ADMIN });
  assert.deepEqual((await state(id)).slice(0, 2), ['unclaimed', 'onboarding']);
  await restricted(id, 'onboarding', 'abandoned');
  await canBeShown(id, 'abandoned');
  await restricted(id, 'onboarding', 'abandoned and shown');
  const next = await reclaim(id, { code: 'onboarding' });
  await kyc(next, 'approved');
  assert.equal((await set(id, { commercialStatus: 'active' })).gym.status, 'active');
  assert.equal((await gymGate.check(id, GYM_PURPOSES.CHECKIN)).allowed, true);
});

test('L-2 rejected onboarding: a rejected owner can never activate the gym; it can be parked as suspended', async () => {
  const { id, ownerId } = await onboarding();
  await kyc(ownerId, 'rejected');
  assert.deepEqual(await set(id, { commercialStatus: 'active' }), { error: 'activation_needs_approved_owner', status: 409 });
  await restricted(id, 'onboarding', 'rejected');
  assert.equal((await set(id, { commercialStatus: 'suspended' })).gym.status, 'suspended');
  await restricted(id, 'suspended', 'rejected, parked');
  await canBeShown(id, 'rejected');
});

test('L-3 / L-5 revoked ownership and owner account deletion: the gym stops trading, keeps its plan, and can be shown and reclaimed', async () => {
  for (const how of ['revoked', 'account deleted']) {
    const { id, ownerId } = await partner();
    if (how === 'revoked') assert.ok(!(await adminOwnerService.upsert({ body: { id: ownerId, gymIds: [] }, actorId: ADMIN })).error);
    else assert.ok((await accountService.deleteMyAccount(await users.findByIdAsync(ownerId)))?.ok);
    assert.deepEqual(await state(id), ['unclaimed', 'suspended', 'unlisted', 'open'], how);
    await restricted(id, 'suspended', how);
    await canBeShown(id, how);
    await restricted(id, 'suspended', `${how}, shown`);
    await reclaim(id, { code: 'suspended' });
    assert.equal(Number((await db('Subscription').where({ homeGymId: id }).count({ n: '*' }))[0].n), 1, `${how}: member plan kept on the same gym`);
  }
});

test('L-4 ownership dispute: the partner keeps trading; if its last owner goes while disputed, it stops and stays disputed', async () => {
  for (const how of ['disputed', 'claim_pending']) {
    const { id, ownerId } = await partner();
    await db('Gym').where({ id }).update({ ownershipStatus: how });
    assert.equal((await gymGate.check(id, GYM_PURPOSES.CHECKIN)).allowed, true, 'a dispute alone never interrupts');
    await assert.rejects(db('Gym').where({ id }).update({ commercialStatus: 'none' }), /turned back into a directory listing/);
    await adminOwnerService.upsert({ body: { id: ownerId, gymIds: [] }, actorId: ADMIN });
    assert.deepEqual(await state(id), [how, 'suspended', 'unlisted', 'open'], how);
    assert.equal((await fresh(id)).ownerReviewRequired, true);
    await restricted(id, 'suspended', how);
    assert.equal(Number((await db('AuditLog').where({ target: id, action: 'gym_suspended_last_owner_left' }).count({ n: '*' }))[0].n), 1);
  }
});

test('L-4b a co-owner leaving a disputed gym changes nothing', async () => {
  const { id, ownerId } = await partner();
  await owner(id);
  await db('Gym').where({ id }).update({ ownershipStatus: 'disputed' });
  await adminOwnerService.upsert({ body: { id: ownerId, gymIds: [] }, actorId: ADMIN });
  assert.deepEqual((await state(id)).slice(0, 2), ['disputed', 'active']);
});

test('L-6 permanently closed: kept, never sold at, never published; an admin can reopen the same record', async () => {
  const { id } = await partner();
  await set(id, { operatingStatus: 'permanently_closed' });
  await restricted(id, 'permanently_closed', 'closed');
  assert.deepEqual(await set(id, { listingVisibility: 'published', publicationBasis: 'public_source', publicationBasisNote: 'synthetic' }), { error: 'gym_state_invalid', status: 409, reason: 'closed_gym_cannot_be_published' });
  await assert.rejects(db('Gym').where({ id }).update({ listingVisibility: 'published' }), e => e.code === '23514');
  assert.equal((await set(id, { operatingStatus: 'open' })).gym.status, 'active');
  assert.ok(await db('Subscription').where({ homeGymId: id }).first());
});

test('L-7 reclaiming: a former partner keeps its id and history through suspension, a new owner and reactivation', async () => {
  const { id, ownerId } = await partner();
  const created = (await fresh(id)).createdAt;
  await adminOwnerService.upsert({ body: { id: ownerId, gymIds: [] }, actorId: ADMIN });
  const next = await reclaim(id, { code: 'suspended' });
  await kyc(next, 'approved');
  assert.equal((await set(id, { commercialStatus: 'active' })).gym.status, 'active');
  assert.equal((await gymGate.check(id, GYM_PURPOSES.CHECKIN)).allowed, true);
  assert.deepEqual((await fresh(id)).createdAt, created);
  assert.equal(Number((await db('Subscription').where({ homeGymId: id }).count({ n: '*' }))[0].n), 1);
});

test('L-8 failed activation: nothing changes, the gym stays restricted, and it can be tried again', async () => {
  const id = await listing();
  const ownerId = await owner(id);
  // Before any partnership step, a claimed listing is still 'none': a claim that fails here leaves nothing behind.
  assert.deepEqual(await set(id, { commercialStatus: 'active' }), { error: 'activation_needs_approved_owner', status: 409 });
  assert.deepEqual(await set(id, { commercialStatus: 'onboarding' }), { error: 'gym_state_invalid', status: 409, reason: 'commercial_gym_needs_terms' });
  assert.equal((await fresh(id)).commercialStatus, 'none');
  await db('Gym').where({ id }).update(TERMS);
  await set(id, { commercialStatus: 'onboarding' });
  const before = await state(id);
  assert.equal((await set(id, { commercialStatus: 'active' })).error, 'activation_needs_approved_owner');
  assert.deepEqual(await state(id), before);
  await restricted(id, 'onboarding', 'failed activation');
  await kyc(ownerId, 'approved');
  assert.equal((await set(id, { commercialStatus: 'active' })).gym.status, 'active');
});

test('M8a guards fire before insert and before a change of the gym, on every guarded table', async () => {
  const { rows } = await db.raw(`SELECT event_object_table AS t, array_agg(event_manipulation::text ORDER BY event_manipulation::text) AS e, min(action_timing) AS w
    FROM information_schema.triggers WHERE trigger_name LIKE 'zz_%_gym_must_be_commercial' GROUP BY 1`);
  assert.equal(rows.length, 14);
  for (const r of rows) assert.deepEqual([r.e, r.w], [['INSERT', 'UPDATE'], 'BEFORE'], r.t);
});
