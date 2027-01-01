// A gym that sells only its own passes (Gym.ownPassesOnly; docs/custom-gym-passes-api.md, "Rate card"): its standard
// plans are not for sale anywhere, and its day price still values a FitFlex Pass visit.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createSubscriptionService } from '../src/services/subscription-service.mjs';
import { createGymService, publicGym } from '../src/services/gym-service.mjs';
import { createWebGymProfileService } from '../src/services/web-gym-profile-service.mjs';
import { trainerGymAccess } from '../src/shared/trainer-access.mjs';
import { gymRateCardGaps } from '../src/shared/gym-profile.mjs';
import { gymVisitValueTzs } from '../src/shared/b2b-programs.mjs';
import { passLevelOf } from '../src/shared/pass-visits.mjs';
import { issueGymQr } from '../src/auth/qr-token.mjs';
import { settingsWithTiers } from './fixtures/tier-settings.mjs';

const GYM = Object.freeze({
  id: 'gym_own', name: 'Workout Place', tier: 'premium', status: 'active', location: 'Dar es Salaam',
  perVisitRate: 20_000, ratePerDay: 20_000, ratePerWeek: 150_000, ratePerMonth: 400_000,
});
const OWN = Object.freeze({ ...GYM, ownPassesOnly: true });

const on = () => { process.env.GYM_CUSTOM_PASSES = 'true'; };
afterEach(() => { delete process.env.GYM_CUSTOM_PASSES; });

const col = rows => ({
  rows, find: p => rows.find(p), filterAsync: async p => rows.filter(p), insertAsync: async r => { rows.push(r); return r; },
});
function subscriptionsAt(gym) {
  const subscriptions = col([]); const paymentRequests = col([]);
  const service = createSubscriptionService({
    subscriptions, paymentRequests, checkins: col([]), gyms: [gym], settingsService: settingsWithTiers([]), publicUserId: async () => 'FF-1',
  });
  return { subscriptions, paymentRequests, buy: plan => service.subscribe({ memberId: 'm1', type: 'direct_sub', homeGymId: gym.id, plan }) };
}

test('own passes only: no standard plan can be bought, and nothing is created', async () => {
  on();
  const k = subscriptionsAt(OWN);
  for (const plan of ['daily', 'weekly', 'monthly']) assert.deepEqual(await k.buy(plan), { error: 'plan_not_offered', status: 400 });
  assert.equal(k.subscriptions.rows.length + k.paymentRequests.rows.length, 0);
});

test('a gym that did not choose it sells its standard plans as before; so does every gym while custom passes are off', async () => {
  on();
  assert.equal((await subscriptionsAt(GYM).buy('monthly')).paymentRequest.amountTzs, 400_000);
  delete process.env.GYM_CUSTOM_PASSES;
  assert.equal((await subscriptionsAt(OWN).buy('monthly')).paymentRequest.amountTzs, 400_000);
});

test('the public gym: says so and shows no standard price; the stored gym keeps its prices', () => {
  on();
  const shown = publicGym(OWN);
  assert.deepEqual([shown.ownPassesOnly, shown.ratePerDay, shown.ratePerWeek, shown.ratePerMonth], [true, 0, 0, 0]);
  assert.equal(OWN.ratePerDay, 20_000);
  for (const gym of [GYM, { ...GYM, ownPassesOnly: false }]) {
    const other = publicGym(gym);
    assert.equal('ownPassesOnly' in other, false);
    assert.equal(other.ratePerMonth, 400_000);
  }
  delete process.env.GYM_CUSTOM_PASSES;
  assert.equal('ownPassesOnly' in publicGym(OWN), false);
  assert.equal(publicGym(OWN).ratePerMonth, 400_000);
});

test('the public gym page lists its own passes and no standard plan', async () => {
  on();
  const page = gym => createWebGymProfileService({
    gymService: { findById: () => gym },
    settingsService: { publicTiers: () => [], getTierConfig: () => null },
    trainerService: { listPublic: async () => [], publicTrainer: t => t },
    moderationGate: { blocked: async () => new Set() },
    partnerGate: { isGymOperational: async () => true, badgeGyms: async g => g },
    gymPasses: async () => [{ id: 'gpp_1', name: '1 month couple', category: 'couples', durationValue: 1, durationUnit: 'months', beneficiaryLimit: 2, priceTzs: 768_000, termsVersion: 1 }],
  }).resolve({ q: issueGymQr(gym.id), lang: 'en' });
  const own = await page(OWN);
  assert.deepEqual(own.membership.gymPlans, []);
  assert.deepEqual(own.membership.gymPasses.map(p => p.name), ['1 month couple']);
  assert.deepEqual((await page(GYM)).membership.gymPlans.map(p => [p.plan, p.priceTzs, p.days]), [['daily', 20_000, 1], ['weekly', 150_000, 7], ['monthly', 400_000, 30]]);
});

test('a trainer is not offered member plans the gym does not sell; its trainer pass is untouched', () => {
  on();
  assert.deepEqual(trainerGymAccess({ trainer: null, gym: OWN }), { access: 'unavailable', options: [] });
  assert.equal(trainerGymAccess({ trainer: null, gym: GYM }).access, 'member_plan');
  const selling = { ...OWN, trainerPass: { enabled: true, options: { monthly: 90_000 } } };
  assert.deepEqual(trainerGymAccess({ trainer: null, gym: selling }).options.map(o => o.feeTzs), [90_000]);
});

test('the day price still values a visit: FitFlex Pass level, company visit, rate card check', () => {
  on();
  assert.equal(passLevelOf({ ...OWN, ratePerDay: 30_000 }), 'luxury_executive');
  assert.equal(gymVisitValueTzs(OWN), 20_000);
  assert.deepEqual(gymRateCardGaps(OWN), []);
  assert.deepEqual(gymRateCardGaps({ ...OWN, ratePerDay: 0, perVisitRate: 0 }), ['day_rate']);
});

test('saving a gym: the choice is stored, kept when it is not sent, and only a boolean changes it', () => {
  const { normalizeGymPayload } = createGymService({ gyms: [], users: [], checkins: [], auditLog: [] });
  assert.equal(normalizeGymPayload({ name: 'A' }, {}).ownPassesOnly, false);
  assert.equal(normalizeGymPayload({ name: 'A', ownPassesOnly: true }, {}).ownPassesOnly, true);
  // The switch alone: every price and detail stays.
  const row = normalizeGymPayload({ ownPassesOnly: true }, GYM);
  assert.deepEqual([row.ownPassesOnly, row.ratePerDay, row.ratePerWeek, row.ratePerMonth, row.name], [true, 20_000, 150_000, 400_000, 'Workout Place']);
  assert.equal(normalizeGymPayload({ ratePerDay: 25_000 }, OWN).ownPassesOnly, true);
  assert.equal(normalizeGymPayload({ ownPassesOnly: 'no' }, OWN).ownPassesOnly, true);
  assert.equal(normalizeGymPayload({ ownPassesOnly: false }, OWN).ownPassesOnly, false);
});
