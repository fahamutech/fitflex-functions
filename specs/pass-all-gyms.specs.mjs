// PASS_ALL_GYMS · every FitFlex Pass opens every gym level (docs/pass-all-gyms.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCheckInService } from '../src/services/check-in-service.mjs';
import { createSettingsService } from '../src/services/settings-service.mjs';
import { publicCheckin } from '../src/shared/checkin-status.mjs';
import { validateCheckIn } from '../src/shared/check-in-rules.mjs';
import { calculateMemberSettlement } from '../src/shared/settlement-engine.mjs';
import { PASS_LEVELS, canVisitLevel, cycleUsageOf, higherLevelDrops, passLevelOf, passPlanOf, passVisitSummary, visitsAtGym, visitsByLevel } from '../src/shared/pass-visits.mjs';
import { memoryPlatformSettings } from './fixtures/tier-settings.mjs';

const TIERS = [
  { key: 'basic',     label: 'Basic',     monthlyPrice: 60_000,  visits: 16, gymAccess: 'standard',         allGyms: { budget: 16,  maxVisits: 30, maxLuxury: 1 } },
  { key: 'pro',       label: 'Pro',       monthlyPrice: 150_000, visits: 18, gymAccess: 'midtier',          allGyms: { budget: 40,  maxVisits: 30, maxLuxury: 3 } },
  { key: 'premium',   label: 'Premium',   monthlyPrice: 250_000, visits: 24, gymAccess: 'premium',          allGyms: { budget: 96,  maxVisits: 30, maxLuxury: 6 } },
  { key: 'executive', label: 'Executive', monthlyPrice: 400_000, visits: 28, gymAccess: 'luxury_executive', allGyms: { budget: 224, maxVisits: 30 } },
];
const settings = (allGyms = true, tiers = TIERS) => createSettingsService({
  platformSettings: memoryPlatformSettings(tiers), auditLog: { async insertAsync(r) { return r; } }, allGymsOn: () => allGyms,
});
const col = (rows = []) => ({
  rows,
  find: p => rows.find(p),
  findByIdAsync: async id => rows.find(r => r.id === id) ?? null,
  findAsync: async p => rows.find(p) ?? null,
  filterAsync: async p => rows.filter(p),
  insertAsync: async r => { rows.push(r); return r; },
});
const GYMS = [
  { id: 'std', tier: 'standard', ratePerDay: 5_000 }, { id: 'std2', tier: 'standard' }, { id: 'mid', tier: 'midtier', ratePerDay: 10_000 },
  { id: 'pre', tier: 'premium', ratePerDay: 20_000 }, { id: 'lux', tier: 'luxury_executive', ratePerDay: 30_000 }, { id: 'web', tier: 'online' },
];
const DAY = 86_400_000;
const START = Date.parse('2027-01-01T06:00:00Z');
const at = day => new Date(START + day * DAY);
function world({ tier = 'basic', on = true, type = 'platform_pass', past = [], tiers = TIERS } = {}) {
  const sub = { id: 's1', memberId: 'm1', type, tier, status: 'active', homeGymId: type === 'platform_pass' ? null : 'std', startedAt: at(0).toISOString(), cycleStartedAt: at(0).toISOString(), expiresAt: at(30).toISOString() };
  const checkins = col([...past]);
  const cfg = settings(on, tiers);
  const svc = createCheckInService({ users: col([{ id: 'm1' }]), gyms: col(GYMS.map(g => ({ status: 'active', ...g }))), subscriptions: col([sub]), checkins, getTierConfig: cfg.getTierConfig });
  return { svc, sub, checkins, go: (gymId, day) => svc.perform({ memberId: 'm1', gymId, now: at(day) }), look: (gymId, day) => svc.probe({ memberId: 'm1', gymId, now: at(day) }) };
}
const left = r => Object.fromEntries(r.passVisits.levels.filter(l => l.listed).map(l => [l.level, l.left]));

test('what each pass gives at each level (Standard, Mid-tier, Premium, Luxury)', () => {
  const got = Object.fromEntries(TIERS.map(t => [t.key, visitsByLevel(passPlanOf(t)).map(l => l.visits)]));
  assert.deepEqual(got, { basic: [16, 8, 4, 1], pro: [30, 20, 10, 3], premium: [30, 30, 24, 6], executive: [30, 30, 30, 28] });
});

test('Basic opens a Luxury gym once, and the rest stays for the other levels', async () => {
  const w = world();
  const first = await w.go('lux', 1);
  assert.equal(first.ok, true);
  assert.deepEqual(left(first), { standard: 8, midtier: 4, premium: 2, luxury_executive: 0 });
  assert.deepEqual(left(await w.go('std', 2)), { standard: 7, midtier: 3, premium: 1, luxury_executive: 0 });
  const refused = await w.go('lux', 3);
  assert.equal(refused.ok, false);
  assert.equal(refused.failure, 'visits_exhausted');
  assert.equal(refused.passLevel, 'luxury_executive');
  assert.deepEqual(left(refused), { standard: 7, midtier: 3, premium: 1, luxury_executive: 0 });
});

test('before a check-in the member learns only about higher levels that lose a visit', async () => {
  const w = world();
  const p = await w.look('std', 1);
  assert.equal(p.visitsLeft, 16);
  assert.deepEqual(p.drops, [{ level: 'midtier', from: 8, to: 7 }, { level: 'premium', from: 4, to: 3 }]);
  assert.deepEqual((await w.look('lux', 1)).drops, []);
  await w.go('std', 1);
  // 15 left: another Standard visit takes nothing from Premium or Luxury.
  assert.deepEqual((await w.look('std', 2)).drops, []);
});

test('nothing internal reaches a member: no weight or budget in any answer', async () => {
  const w = world();
  const seen = [await w.look('lux', 1), await w.go('lux', 1)];
  for (const r of seen) assert.doesNotMatch(JSON.stringify({ ...r, checkin: publicCheckin(r.checkin) }), /budget|weight|passVisit"/);
  assert.doesNotMatch(JSON.stringify(settings().publicTiers()), /budget|weight|allGyms/);
});

test('the same gym twice in a day uses one visit; Basic stays at one gym a day', async () => {
  const w = world();
  await w.go('lux', 1);
  const again = await w.go('lux', 1);
  assert.equal(again.idempotent, true);
  assert.deepEqual([left(again).luxury_executive, left(again).standard], [0, 8]);
  assert.equal((await w.go('std', 1)).failure, 'basic_daily_limit');
});

test('no pass opens an online gym, and never more than 30 visits a cycle', async () => {
  assert.equal((await world({ tier: 'executive' }).go('web', 1)).failure, 'tier_not_covered');
  const w = world({ tier: 'executive' });
  for (let d = 0; d < 15; d++) for (const g of ['std', 'std2']) assert.equal((await w.go(g, d)).ok, true);
  assert.equal((await w.go('std', 16)).failure, 'visits_exhausted');
});

test('a gym priced above its level counts as the level its price belongs to', () => {
  const lvl = (tier, ratePerDay) => passLevelOf({ tier, ratePerDay });
  assert.equal(lvl('standard', 5_000), 'standard');
  assert.equal(lvl('standard', 5_001), 'midtier');
  assert.equal(lvl('midtier', 20_000), 'premium');
  assert.equal(lvl('premium', 40_000), 'luxury_executive');
  assert.equal(lvl('luxury_executive', 40_001), 'above_luxury');
  assert.equal(lvl('luxury_executive', 3_000), 'luxury_executive');   // a low price never lowers the level
  for (const none of [undefined, null, '', 0, 'abc']) assert.equal(lvl('standard', none), 'standard');
  assert.equal(lvl('online', 50_000), null);
  assert.equal(visitsAtGym(passPlanOf(TIERS[0]), { tier: 'luxury_executive', ratePerDay: 60_000 }), 1);
});

test('off, or without allGyms in Settings, the older rule holds exactly', async () => {
  const bare = TIERS.map(({ allGyms, ...t }) => t);
  for (const w of [world({ on: false }), world({ tiers: bare })]) {
    assert.equal((await w.go('lux', 1)).failure, 'tier_not_covered');
    const r = await w.go('std', 1);
    assert.equal('passVisits' in r, false);
    assert.equal('passVisit' in r.checkin, false);
    for (let d = 2; d <= 16; d++) assert.equal((await w.go('std', d)).ok, true);
    const end = await w.go('std', 17);
    assert.deepEqual(end, { ok: false, failure: 'visits_exhausted' });
  }
  assert.deepEqual(settings(false).publicTiers(), bare);
  assert.deepEqual(settings(true, bare).publicTiers(), bare);
});

test("a gym's own plan that carries a tier label keeps that tier's older limits", () => {
  const tierConfig = settings().getTierConfig('basic');
  const subscription = { type: 'direct_sub', tier: 'basic', status: 'active', homeGymId: 'std', expiresAt: at(30).toISOString() };
  const run = n => validateCheckIn({ subscription, gym: GYMS[0], todaysCheckins: [], cycleUsage: { visitsUsedInCycle: n, budgetUsedInCycle: n }, now: at(1), tierConfig });
  assert.equal(run(15).ok, true);
  assert.equal('passVisit' in run(15), false);
  assert.equal(run(16).failure, 'visits_exhausted');
});

test('switching over mid-cycle: nobody has fewer visits left than the day before', () => {
  for (const t of TIERS) {
    const open = PASS_LEVELS.slice(0, PASS_LEVELS.indexOf(t.gymAccess) + 1);
    // Every visit so far at the dearest level the pass opened: the hardest case.
    for (let used = 0; used <= t.visits; used++) {
      const usage = cycleUsageOf(Array.from({ length: used }, () => ({ gymTier: open.at(-1) })));
      const now = passVisitSummary(passPlanOf(t), usage).levels.find(l => l.level === open.at(-1)).left;
      assert.ok(now >= t.visits - used, `${t.key}: ${now} left after ${used} visits, was ${t.visits - used}`);
    }
  }
});

test('an upgrade keeps what was used and opens the rest', async () => {
  const w = world();
  await w.go('lux', 1);
  assert.equal((await w.go('lux', 2)).failure, 'visits_exhausted');
  for (let d = 2; d < 10; d++) assert.equal((await w.go('std', d)).ok, true);   // eight Standard visits after the Luxury one
  assert.equal((await w.go('std', 10)).failure, 'visits_exhausted');
  w.sub.tier = 'pro';
  assert.deepEqual(left(await w.look('lux', 11)), { standard: 21, midtier: 12, premium: 6, luxury_executive: 2 });
});

test('with every Luxury visit used, each pass still opens the lower levels', () => {
  const after = Object.fromEntries(TIERS.map((t) => {
    const plan = passPlanOf(t);
    const used = Array(plan.maxLuxury ?? 28).fill({ passVisit: { level: 'luxury_executive' } });
    return [t.key, passVisitSummary(plan, cycleUsageOf(used)).levels.filter(l => l.listed).map(l => l.left)];
  }));
  assert.deepEqual(after, { basic: [8, 4, 2, 0], pro: [16, 8, 4, 0], premium: [24, 24, 12, 0], executive: [0, 0, 0, 0] });
});

test('a pass without a Luxury limit can spend it all there; a gym dearer than Luxury counts towards the limit', async () => {
  const free = world({ tiers: [{ ...TIERS[0], allGyms: { budget: 16, maxVisits: 30 } }] });
  await free.go('lux', 1);
  assert.deepEqual(left(await free.go('lux', 2)), { standard: 0, midtier: 0, premium: 0, luxury_executive: 0 });
  const plan = passPlanOf(TIERS[0]);
  assert.equal(visitsAtGym(plan, { tier: 'standard', ratePerDay: 50_000 }), 1);
  assert.equal(canVisitLevel('luxury_executive', plan, cycleUsageOf([{ gymTier: 'standard', passVisit: { level: 'above_luxury' } }])), false);
});

test('Settings refuses half a plan, and a broken one stored anyway opens nothing', async () => {
  for (const allGyms of [{}, { budget: 7, maxVisits: 30 }, { budget: 16 }, { budget: 16, maxVisits: 0 }, { budget: 16, maxVisits: 32 }, { budget: 16, maxVisits: 30, maxLuxury: 0 }, { budget: 16, maxVisits: 30, maxLuxury: '1' }, { budget: '16', maxVisits: 30 }, true, 'x']) {
    const tiers = [{ ...TIERS[0], allGyms }, ...TIERS.slice(1)];
    const r = await settings().adminUpdate({ body: { subscriptionTiers: tiers, reason: 'Test of a broken plan' }, actorId: 'a1' });
    assert.equal(r.error, 'invalid_subscription_tier');
    assert.equal(r.field, 'allGyms');
    assert.equal(settings(true, tiers).getTierConfig('basic'), null);
  }
  const ok = await settings().adminUpdate({ body: { subscriptionTiers: TIERS, reason: 'Every pass opens every gym' }, actorId: 'a1' });
  assert.deepEqual(ok.subscriptionTiers, TIERS);
});

test('older app builds still read a true number of visits left', () => {
  const pub = settings().publicTiers();
  assert.deepEqual(pub.map(t => [t.key, t.visits, t.gymAccess]), [['basic', 16, 'luxury_executive'], ['pro', 30, 'luxury_executive'], ['premium', 30, 'luxury_executive'], ['executive', 30, 'luxury_executive']]);
});

// ── settlement ──────────────────────────────────────────────────────────────
const rate = (gymId, gymTier, day) => ({
  gymId, gymTier, rateCardId: gymId, rateCardVersion: 1, retailDailyTzs: day, retailWeeklyTzs: day * 5, retailMonthlyTzs: day * 15,
  dailyDiscountBps: 2500, weeklyDiscountBps: 2000, monthlyDiscountBps: 2000, dailyCeilingTzs: 1e9, weeklyCeilingTzs: 1e9, monthlyCeilingTzs: 1e9,
});
const RATES = [rate('std', 'standard', 5_000), rate('mid', 'midtier', 10_000), rate('pre', 'premium', 20_000), rate('lux', 'luxury_executive', 30_000)];
const settle = (rows, { price = 60_000, allowance = 16, tier = 'basic' } = {}) => calculateMemberSettlement({
  cycle: { memberId: 'm1', cycleId: 's1', subscriptionId: 's1', subscriptionType: 'platform_pass', passTier: tier, cycleStart: at(0).toISOString(), cycleEnd: at(30).toISOString(), collectedApprovedAmountTzs: price, networkPayoutBps: 7500, visitAllowance: allowance },
  visits: rows.map(c => ({ ...c, checkinId: c.id, cycleId: 's1' })), gymRates: RATES,
});

test('every visit the door accepted is paid, also above the older allowance', async () => {
  const w = world({ tier: 'pro' });
  for (let d = 0; d < 20; d++) assert.equal((await w.go('mid', d)).ok, true);
  assert.equal((await w.go('mid', 21)).failure, 'visits_exhausted');
  const r = settle(w.checkins.rows, { price: 150_000, allowance: 18, tier: 'pro' });
  assert.equal(r.member.payableVisitCount, 20);
  // The same visits without the record made at the door stop at the older allowance.
  assert.equal(settle(w.checkins.rows.map(({ passVisit, ...c }) => c), { price: 150_000, allowance: 18, tier: 'pro' }).member.payableVisitCount, 18);
});

test('settlement does not pay a visit beyond the limits its check-in carried', () => {
  const visit = (n, level = 'luxury_executive') => ({ id: `c${n}`, memberId: 'm1', gymId: 'lux', gymTier: 'luxury_executive', timestamp: at(n).toISOString(), status: 'valid', visitConsumed: true, subscriptionType: 'platform_pass', passVisit: { level, budget: 16, maxVisits: 30 } });
  const r = settle([visit(1), visit(2), visit(3)]);
  assert.equal(r.member.payableVisitCount, 2);
  assert.equal(r.visits[2].eligibility, 'over_allowance');
});

test('a gym is never paid more than its visits at its daily price, and the 75% limit stays', async () => {
  const w = world({ tier: 'premium' });
  for (let d = 0; d < 4; d++) await w.go('lux', d);
  const r = settle(w.checkins.rows, { price: 250_000, allowance: 20, tier: 'premium' });
  // One discounted week (120,000) would be more than 4 × 22,500.
  assert.equal(r.gyms[0].preliminaryTzs, 90_000);
  assert.equal(r.gyms[0].bracket, 'daily');
  assert.equal(r.gyms[0].monotonicGuardApplied, false);
  assert.equal(r.gyms[0].calculationBasis.dailyLimitApplied, true);
  // The same visits on the older rule keep the older amount.
  assert.equal(settle(w.checkins.rows.map(({ passVisit, ...c }) => c), { price: 250_000, allowance: 20, tier: 'premium' }).gyms[0].preliminaryTzs, 120_000);

  const x = world({ tier: 'executive' });
  for (let d = 0; d < 28; d++) assert.equal((await x.go('lux', d)).ok, true);
  assert.ok(settle(x.checkins.rows, { price: 400_000, allowance: 24, tier: 'executive' }).member.totalFinalTzs <= 300_000);
});

test('more visits at a gym never pay it less', () => {
  let before = 0;
  for (let n = 1; n <= 28; n++) {
    const rows = Array.from({ length: n }, (_, d) => ({ id: `c${String(d).padStart(2, '0')}`, memberId: 'm1', gymId: 'lux', gymTier: 'luxury_executive', timestamp: at(d).toISOString(), status: 'valid', visitConsumed: true, subscriptionType: 'platform_pass', passVisit: { level: 'luxury_executive', budget: 224, maxVisits: 30 } }));
    const pay = settle(rows, { price: 10_000_000, allowance: 24, tier: 'executive' }).gyms[0].preliminaryTzs;
    assert.ok(pay >= before, `${n} visits: ${pay} < ${before}`);
    before = pay;
  }
});

test('drops are computed from what the member sees', () => {
  assert.deepEqual(higherLevelDrops(null, 'standard'), []);
  const s = passVisitSummary(passPlanOf(TIERS[1]), cycleUsageOf([]));
  assert.deepEqual(higherLevelDrops(s, 'midtier'), [{ level: 'premium', from: 10, to: 9 }]);
});
