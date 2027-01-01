// PASS_ALL_GYMS · what GET /passes, /me, /me/upgrade-options and a public gym say (docs/pass-all-gyms.md).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createSubscriptionService } from '../src/services/subscription-service.mjs';
import { publicGym } from '../src/services/gym-service.mjs';
import { settingsWithTiers } from './fixtures/tier-settings.mjs';

const TIERS = [
  { key: 'basic', label: 'Basic', monthlyPrice: 60_000, visits: 16, gymAccess: 'standard', allGyms: { budget: 16, maxVisits: 30, maxLuxury: 1 } },
  { key: 'pro', label: 'Pro', monthlyPrice: 150_000, visits: 18, gymAccess: 'midtier', allGyms: { budget: 40, maxVisits: 30, maxLuxury: 3 } },
];
const DAY = 86_400_000;
const ago = d => new Date(Date.now() - d * DAY).toISOString();
const col = rows => ({
  rows, find: p => rows.find(p), findByIdAsync: async id => rows.find(r => r.id === id) ?? null, filterAsync: async p => rows.filter(p), insertAsync: async r => { rows.push(r); return r; },
  updateByIdAsync: async (id, patch) => Object.assign(rows.find(r => r.id === id), patch),
});
const pass = { id: 's1', memberId: 'm1', type: 'platform_pass', tier: 'basic', status: 'active', startedAt: ago(5), cycleStartedAt: ago(5), expiresAt: ago(-25) };
const visit = (id, gymTier, day, extra = {}) => ({ id, memberId: 'm1', gymId: id, gymTier, timestamp: ago(day), visitConsumed: true, status: 'valid', subscriptionId: 's1', subscriptionType: 'platform_pass', ...extra });
const service = (subs = [pass], checkins = []) => createSubscriptionService({
  subscriptions: col(subs.map(s => ({ ...s }))), paymentRequests: col([]), checkins: col(checkins), gyms: [],
  settingsService: settingsWithTiers(TIERS), publicUserId: async () => 'FF-1',
});
const on = () => { process.env.PASS_ALL_GYMS = 'true'; };
afterEach(() => { delete process.env.PASS_ALL_GYMS; });

test('GET /me: visits left at each level, and a count older apps still read right', async () => {
  on();
  const me = await service([pass], [visit('lux', 'luxury_executive', 2, { passVisit: { level: 'luxury_executive', budget: 16, maxVisits: 30 } })]).me({ id: 'm1', userType: 'member' });
  assert.deepEqual(me.passVisits.levels.filter(l => l.listed).map(l => [l.level, l.left, l.max]), [['standard', 8, 16], ['midtier', 4, 8], ['premium', 2, 4], ['luxury_executive', 0, 1]]);
  assert.equal(me.passVisits.visitsMade, 1);
  assert.equal(me.visitsUsed, 1);
  assert.equal(me.visitCap - me.visitsUsed, 8);
  assert.doesNotMatch(JSON.stringify(me), /budget|weight|maxLuxury/);
});

test('GET /me: a newer gym plan does not hide what the FitFlex Pass has left', async () => {
  on();
  const plan = { id: 's2', memberId: 'm1', type: 'direct_sub', plan: 'monthly', status: 'active', homeGymId: 'g9', startedAt: ago(1), cycleStartedAt: ago(1), expiresAt: ago(-29) };
  const me = await service([pass, plan], [visit('std', 'standard', 2)]).me({ id: 'm1', userType: 'member' });
  assert.equal(me.subscription.id, 's2');
  assert.equal(me.visitCap, null);
  assert.equal(me.passVisits.levels[0].left, 15);
});

test('switched off, /me and /passes are what they were', async () => {
  const svc = service([pass], [visit('std', 'standard', 2)]);
  const me = await svc.me({ id: 'm1', userType: 'member' });
  assert.equal('passVisits' in me, false);
  assert.deepEqual([me.visitsUsed, me.visitCap], [1, 16]);
  assert.deepEqual(svc.listPasses().map(p => [p.id, p.visitCap, p.gymAccess, 'visitsByLevel' in p]), [['basic', 16, 'standard', false], ['pro', 18, 'midtier', false]]);
  assert.equal('passLevel' in publicGym({ id: 'g', tier: 'standard' }), false);
});

test('GET /passes and the upgrade options say how many visits each level gets', async () => {
  on();
  const svc = service();
  const basic = svc.listPasses()[0];
  assert.deepEqual(basic.visitsByLevel, [{ level: 'standard', visits: 16 }, { level: 'midtier', visits: 8 }, { level: 'premium', visits: 4 }, { level: 'luxury_executive', visits: 1 }]);
  assert.deepEqual([basic.visitCap, basic.gymAccess], [16, 'luxury_executive']);
  const up = await svc.upgradeOptions('m1');
  assert.deepEqual(up.options[0].visitsByLevel.map(l => l.visits), [30, 20, 10, 3]);
});

test('a public gym carries the level a pass visit counts as', () => {
  on();
  assert.equal(publicGym({ id: 'g', tier: 'standard', ratePerDay: 8_000 }).passLevel, 'midtier');
  assert.equal('passLevel' in publicGym({ id: 'g', tier: 'online' }), false);
});
