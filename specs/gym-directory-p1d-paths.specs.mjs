// Gym directory Phase 1 closure (C) — one test per commercial path, each run against every gym state, on the CI
// database. Feeds the T1–T13 traceability matrix (docs/gym-directory/12). Synthetic data only; removed afterwards.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { users, gyms, trainers } from '../src/bootstrap/collections.mjs';
import {
  gymStateService, subscriptionService, trainerBookingService, trainerService, gymPassService, gymReviewService, gymService, gymGate, shopService,
} from '../src/bootstrap/services.mjs';
import { entityEligibility } from '../src/shared/promotion-rules.mjs';
import { GYM_PURPOSES, HISTORICAL_PURPOSES } from '../src/shared/gym-eligibility.mjs';

process.env.GYM_DIRECTORY = 'true';
const uid = p => `${p}_${randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const made = { users: [], gyms: [], trainers: [] };
const ADMIN = 'admin_p1d';

after(async () => {
  delete process.env.GYM_DIRECTORY;
  await db('PaymentRequest').whereIn('memberId', made.users).del().catch(() => {});
  await db('Subscription').whereIn('memberId', made.users).del().catch(() => {});
  await db('GymReview').whereIn('gymId', made.gyms).del().catch(() => {});
  for (const id of made.trainers) await trainers.removeAsync(t => t.id === id).catch(() => {});
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made.gyms).del().catch(() => {});
  await db('User').whereIn('id', made.users).del();
});

async function makeUser(userType, extra = {}) {
  const id = uid('usr');
  await users.insertAsync({ id, userType, displayName: 'P1D Tester', accountStatus: 'active', approvalStatus: 'approved', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: nowIso(), ...extra });
  made.users.push(id);
  return id;
}
async function partner() {
  const id = uid('gym');
  await gyms.insertAsync({
    id, name: `P1D Gym ${id}`, tier: 'standard', location: 'Dar es Salaam', status: 'active', venueType: 'physical', accessMode: 'paid_visit',
    ratePerDay: 5000, perVisitRate: 5000, ratePerWeek: 25000, ratePerMonth: 80000, createdAt: nowIso(), updatedAt: nowIso(),
  });
  made.gyms.push(id);
  await makeUser('gym_operator', { gymId: id, gymIds: [id] });
  return id;
}
const setState = (gymId, changes) => gymStateService.transition({ gymId, changes, reason: 'synthetic test', actor: { sub: ADMIN, userType: 'admin' } });
/** A gym in the named state. Every state but 'active' must refuse new sales and visits. */
async function inState(state) {
  if (['directory_only', 'claim_pending'].includes(state)) {
    const out = await gymStateService.createDirectoryRecord({ body: { name: `P1D Listing ${uid('l')}`, infoSource: 'synthetic test record' }, actorId: ADMIN });
    made.gyms.push(out.gym.id);
    if (state === 'claim_pending') await db('Gym').where({ id: out.gym.id }).update({ ownershipStatus: 'claim_pending' });
    return out.gym.id;
  }
  const id = await partner();
  const changes = {
    suspended: { commercialStatus: 'suspended' },
    temporarily_closed: { operatingStatus: 'temporarily_closed' },
    permanently_closed: { operatingStatus: 'permanently_closed' },
  }[state];
  if (changes) assert.ok((await setState(id, changes)).gym, state);
  return id;
}
const BLOCKED = ['directory_only', 'claim_pending', 'suspended', 'temporarily_closed', 'permanently_closed'];
const CODE = { directory_only: 'directory_only', claim_pending: 'directory_only', suspended: 'suspended', temporarily_closed: 'temporarily_closed', permanently_closed: 'permanently_closed' };
const refusedWith = (out, state, label) => {
  assert.equal(out.error, 'gym_not_available', `${label} ${state}: ${JSON.stringify(out)}`);
  assert.equal(out.gymEligibility?.code, CODE[state], `${label} ${state}`);
  assert.ok(out.copy?.en && out.copy?.sw, `${label} ${state} bilingual copy`);
};

test('T5 direct gym plan (subscribe direct_sub): active sells; every other state refuses before any row is written', async () => {
  const memberId = await makeUser('member');
  const ok = await subscriptionService.subscribe({ memberId, type: 'direct_sub', homeGymId: await inState('active'), plan: 'monthly' });
  assert.equal(ok.status, 202, JSON.stringify(ok));
  for (const state of BLOCKED) {
    const gymId = await inState(state);
    // A listing is not in this server's sellable cache at all for older code paths; either way nothing is sold.
    const out = await subscriptionService.subscribe({ memberId, type: 'direct_sub', homeGymId: gymId, plan: 'monthly' });
    if (out.error === 'gym_not_found') assert.ok(['directory_only', 'claim_pending'].includes(state));
    else refusedWith(out, state, 'direct plan');
    assert.equal(await db('Subscription').where({ memberId, homeGymId: gymId }).first(), undefined, `${state}: no plan row`);
  }
});

test('T8 trainer pass and trainer member plan: refused at every non-active gym (before Phase 1 nothing checked the gym)', async () => {
  const trainerUserId = await makeUser('trainer');
  for (const state of BLOCKED) {
    const gymId = await inState(state);
    const pass = await subscriptionService.trainerPassPurchase({ trainerUserId, gymId, period: 'daily' });
    const plan = await subscriptionService.trainerMemberPlanPurchase({ trainerUserId, gymId, plan: 'monthly' });
    for (const [label, out] of [['trainer pass', pass], ['trainer member plan', plan]]) {
      if (out.error === 'gym_not_found') assert.ok(['directory_only', 'claim_pending'].includes(state), label);
      else refusedWith(out, state, label);
    }
  }
  const active = await inState('active');
  const pass = await subscriptionService.trainerPassPurchase({ trainerUserId, gymId: active, period: 'daily' });
  assert.notEqual(pass.error, 'gym_not_available', 'an active gym is not refused by the gate');
});

test('T7/T8 trainer bookings and trainer applications: refused at every non-active gym', async () => {
  const memberId = await makeUser('member');
  for (const state of [...BLOCKED, 'active']) {
    const gymId = await inState(state);
    const trainerUserId = await makeUser('trainer');
    const trainerId = uid('trn');
    await trainers.insertAsync({ id: trainerId, userId: trainerUserId, displayName: 'P1D Coach', status: 'active', gymIds: [gymId] });
    made.trainers.push(trainerId);
    const quote = await trainerBookingService.quoteBooking({ memberId, body: { trainerId, gymId, date: '2027-01-05', slot: '09:00' } });
    if (state === 'active') assert.notEqual(quote.error, 'gym_not_available', JSON.stringify(quote));
    else refusedWith(quote, state, 'trainer booking');

    const applicantId = await makeUser('trainer');
    const profileId = uid('trn');
    await trainers.insertAsync({ id: profileId, userId: applicantId, displayName: 'P1D Applicant', status: 'active', gymIds: [] });
    made.trainers.push(profileId);
    const applied = await trainerService.applyToGym({ userId: applicantId, gymId });
    if (state === 'active') assert.notEqual(applied.error, 'gym_not_found', JSON.stringify(applied));
    else assert.deepEqual([applied.error, applied.status], ['gym_not_found', 404], `apply ${state}`);
  }
});

test('T6 custom gym pass: plans are not offered (404) at any non-active gym', async () => {
  for (const state of BLOCKED) assert.deepEqual(await gymPassService.publicPlans(await inState(state)), { error: 'gym_not_found', status: 404 }, state);
  const ok = await gymPassService.publicPlans(await inState('active'));
  assert.ok(Array.isArray(ok.plans), JSON.stringify(ok));
});

test('T10 pass coverage and T12 promotions: only active partners are listed or promotable', async () => {
  const active = await inState('active');
  const blocked = {};
  for (const state of BLOCKED) blocked[state] = await inState(state);
  const listed = new Set((await gymService.listActiveAsync()).map(g => g.id));
  assert.ok(listed.has(active));
  for (const [state, id] of Object.entries(blocked)) assert.ok(!listed.has(id), `pass coverage ${state}`);
  assert.equal(entityEligibility('gym', await db('Gym').where({ id: active }).first(), 'approved').ok, true);
  for (const [state, id] of Object.entries(blocked)) {
    const e = entityEligibility('gym', await db('Gym').where({ id }).first(), 'approved');
    assert.deepEqual([e.ok, e.reasons.includes('gym_not_active')], [false, true], `promotion ${state}`);
  }
});

test('T11 reviews: a directory listing takes none; suspended and closed partners still do (members may review a gym they used)', async () => {
  const memberId = await makeUser('member');
  for (const state of ['directory_only', 'claim_pending']) {
    assert.deepEqual(await gymReviewService.submit({ memberId, gymId: await inState(state), rating: 4, text: 'synthetic' }), { error: 'gym_not_found', status: 404 }, state);
  }
  for (const state of ['suspended', 'temporarily_closed', 'permanently_closed', 'active']) {
    const out = await gymReviewService.submit({ memberId, gymId: await inState(state), rating: 4, text: 'synthetic' });
    assert.notEqual(out.error, 'gym_not_found', `${state}: ${JSON.stringify(out)}`);   // refused only for lack of a visit
  }
});

test('T13 settlement, refunds, reconciliation and admin corrections are allowed at every gym in every state', async () => {
  for (const state of [...BLOCKED, 'active']) {
    const gymId = await inState(state);
    for (const p of HISTORICAL_PURPOSES) assert.equal((await gymGate.check(gymId, p)).allowed, true, `${state} ${p}`);
    for (const p of [GYM_PURPOSES.PAYMENT_INITIATION, GYM_PURPOSES.PAYMENT_FULFILMENT]) {
      assert.equal((await gymGate.check(gymId, p)).allowed, state === 'active', `${state} ${p}`);
    }
  }
});

test('T14 shop pickup: an order to collect at a listing or a gym that is not trading is refused in every mode; a partner, an unknown id and home delivery go on as before', async () => {
  const buyerId = await makeUser('member');
  // A product that does not exist: whatever passes the gym check stops at product_not_found, so nothing is written.
  const order = body => shopService.createOrder({ buyerId, body: { items: [{ productId: uid('prd_none'), qty: 1 }], paymentMethod: 'mpesa', ...body } });
  for (const mode of ['off', 'shadow', 'enforce']) {
    process.env.GYM_COMMERCE_GATE = mode;
    try {
      for (const state of BLOCKED) refusedWith(await order({ deliveryMethod: 'gym_pickup', pickupGymId: await inState(state) }), state, `T14 ${mode}`);
      assert.equal((await order({ deliveryMethod: 'gym_pickup', pickupGymId: await inState('active') })).error, 'product_not_found');
    } finally { delete process.env.GYM_COMMERCE_GATE; }
  }
  assert.equal((await order({ deliveryMethod: 'gym_pickup', pickupGymId: uid('gym_unknown') })).error, 'product_not_found');
  assert.equal((await order({ deliveryMethod: 'home_delivery', deliveryAddress: 'Mikocheni' })).error, 'product_not_found');
  assert.equal(Number((await db('ShopOrder').where({ buyerId }).count({ n: '*' }))[0].n), 0);
});
