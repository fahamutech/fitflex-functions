// The gym-tier ceilings end (migration 20270521090000), against the CI
// database, in transactions that are rolled back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { resolveGymRateSnapshot } from '../src/shared/settlement-config.mjs';
import { calculateWholesaleRates, calculateMemberSettlement } from '../src/shared/settlement-engine.mjs';
import { createSettlementConfigService } from '../src/services/settlement-config-service.mjs';
import { cycleFor, dailyVisits } from './fixtures/settlement-dar.mjs';
import migration from '../db/migrations/20270521090000-pass-no-tier-ceilings.cjs';

const ROLLBACK = Symbol('rollback');
const uid = (p) => `${p}_${randomUUID().slice(0, 8)}`;
const day = (n) => new Date(Date.now() + (3 + 24 * n) * 3_600_000).toISOString().slice(0, 10);
const CEILINGS = ['dailyCeilingTzs', 'weeklyCeilingTzs', 'monthlyCeilingTzs'];
const src = (scopeType, scopeId) => ({ ruleId: 'r', version: 1, scopeType, scopeId });

async function inRollback(fn) {
  try {
    await db.transaction(async (trx) => { await fn(trx); throw ROLLBACK; });
  } catch (err) { if (err !== ROLLBACK) throw err; }
}

/** A standard gym at 5,000 / 25,000 / 80,000 on a card with the old ceilings. */
async function gymWithCard(trx, { own = [], ...card } = {}) {
  const gymId = uid('gym');
  await trx('Gym').insert({ id: gymId, name: 'Ceiling Gym', tier: 'standard', status: 'active', location: 'Dar', updatedAt: new Date() });
  await trx('GymRateCard').insert({
    id: uid('rc'), gymId, version: 1, gymTier: 'standard', retailDailyTzs: 5000, retailWeeklyTzs: 25000, retailMonthlyTzs: 80000,
    dailyDiscountBps: 2500, weeklyDiscountBps: 2000, monthlyDiscountBps: 2000, dailyCeilingTzs: 3500, weeklyCeilingTzs: 12000, monthlyCeilingTzs: 42000,
    ruleSources: JSON.stringify(Object.fromEntries(CEILINGS.map((f) => [f, own.includes(f) ? src('gym', gymId) : src('gym_tier', 'standard')]))),
    status: 'active', effectiveFrom: '2026-06-01', createdBy: 'maker', approvedBy: 'checker', approvedAt: new Date(), ...card,
  });
  return gymId;
}
const cardsOf = (trx, gymId) => trx('GymRateCard').where({ gymId }).orderBy('version');

test('from tomorrow a gym is paid its rate less the discount; today still uses the old card', () => inRollback(async (trx) => {
  const gymId = await gymWithCard(trx);
  await migration.up(trx);
  await migration.up(trx);   // harmless to run again
  const cards = await cardsOf(trx, gymId);
  assert.deepEqual(cards.map((c) => [c.version, c.status, c.effectiveFrom, c.effectiveTo]), [[1, 'active', '2026-06-01', day(1)], [2, 'active', day(1), null]]);
  assert.notEqual(cards[1].createdBy, cards[1].approvedBy);
  const rates = (date) => calculateWholesaleRates(resolveGymRateSnapshot({ rateCards: cards, gymId, date }).snapshot);
  assert.deepEqual(rates(day(0)), { dailyTzs: 3500, weeklyTzs: 12000, monthlyTzs: 42000 });
  assert.deepEqual(rates(day(1)), { dailyTzs: 3750, weeklyTzs: 20000, monthlyTzs: 64000 });
}));

test('a ceiling agreed for one gym stays, field by field', () => inRollback(async (trx) => {
  const gymId = await gymWithCard(trx, { own: ['monthlyCeilingTzs'] });
  await migration.up(trx);
  const [, next] = await cardsOf(trx, gymId);
  assert.deepEqual(CEILINGS.map((f) => next[f]), [null, null, 42000]);
  assert.deepEqual(Object.keys(next.ruleSources), ['monthlyCeilingTzs']);
  const all = await gymWithCard(trx, { own: CEILINGS });
  await migration.up(trx);
  assert.equal((await cardsOf(trx, all)).length, 1, 'only its own ceilings: nothing to change');
}));

test('no gym-tier ceiling is in force any more, a tier discount carries on, and a new card needs no ceiling', () => inRollback(async (trx) => {
  const tier = uid('tier');
  await trx('SettlementRule').insert({ id: uid('r'), version: 1, scopeType: 'gym_tier', scopeId: tier, dailyDiscountBps: 1500, dailyCeilingTzs: 7500,
    status: 'active', effectiveFrom: '2026-06-01', createdBy: 'maker', approvedBy: 'checker', approvedAt: new Date() });
  await migration.up(trx);
  const open = await trx('SettlementRule').where({ scopeType: 'gym_tier', status: 'active' }).whereNull('effectiveTo');
  assert.deepEqual(open.map((r) => [r.scopeId, r.version, r.dailyDiscountBps, r.dailyCeilingTzs]), [[tier, 2, 1500, null]]);

  const service = createSettlementConfigService({ db: trx });
  const gymId = uid('gym');
  await trx('Gym').insert({ id: gymId, name: 'New Gym', tier: 'standard', status: 'active', location: 'Dar', updatedAt: new Date() });
  const { rateCard } = await service.createRateCard({ gymId, retailDailyTzs: 5000, retailWeeklyTzs: 25000, retailMonthlyTzs: 80000, actorId: 'maker' }, { trx });
  const { rateCard: live } = await service.activate({ kind: 'rate_card', id: rateCard.id, effectiveFrom: day(1), actorId: 'checker' }, { trx });
  assert.deepEqual([live.status, live.weeklyDiscountBps, ...CEILINGS.map((f) => live[f])], ['active', 2000, null, null, null]);
}));

test('the network share still limits what all gyms together get from one member', () => {
  const snapshot = { gymId: 'gym-A', gymTier: 'standard', rateCardId: 'rc', rateCardVersion: 2, retailDailyTzs: 5000, retailWeeklyTzs: 25000, retailMonthlyTzs: 80000,
    dailyDiscountBps: 2500, weeklyDiscountBps: 2000, monthlyDiscountBps: 2000, dailyCeilingTzs: null, weeklyCeilingTzs: null, monthlyCeilingTzs: null };
  const { member } = calculateMemberSettlement({ cycle: cycleFor('basic', { collectedApprovedAmountTzs: 30000 }), visits: dailyVisits('gym-A', 8), gymRates: [snapshot] });
  // Two weekly rates come to 40,000, but 75% of the 30,000 the member paid is the most.
  assert.deepEqual([member.totalPreliminaryTzs, member.networkCapTzs, member.totalFinalTzs, member.capApplied], [40000, 22500, 22500, true]);
});
