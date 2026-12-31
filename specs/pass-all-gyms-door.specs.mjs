// PASS_ALL_GYMS · what the gym's scanner shows before a check-in (docs/pass-all-gyms.md).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createCheckInService } from '../src/services/check-in-service.mjs';
import { createOperatorService } from '../src/services/operator-service.mjs';
import { issue } from '../src/auth/qr-token.mjs';
import { settingsWithTiers } from './fixtures/tier-settings.mjs';

const TIERS = [{ key: 'basic', label: 'Basic', monthlyPrice: 60_000, visits: 16, gymAccess: 'standard', allGyms: { budget: 16, maxVisits: 30 } }];
const DAY = 86_400_000;
const ago = d => new Date(Date.now() - d * DAY).toISOString();
const col = rows => ({ rows, find: p => rows.find(p), filter: p => rows.filter(p), findByIdAsync: async id => rows.find(r => r.id === id) ?? null, findAsync: async p => rows.find(p) ?? null, filterAsync: async p => rows.filter(p), insertAsync: async r => { rows.push(r); return r; } });
function door() {
  const settingsService = settingsWithTiers(TIERS);
  const users = col([{ id: 'm1', userType: 'member' }]);
  const gyms = col([{ id: 'std', name: 'S', tier: 'standard', status: 'active' }, { id: 'lux', name: 'L', tier: 'luxury_executive', status: 'active' }]);
  const subscriptions = col([{ id: 's1', memberId: 'm1', type: 'platform_pass', tier: 'basic', status: 'active', startedAt: ago(5), cycleStartedAt: ago(5), expiresAt: ago(-25) }]);
  const checkins = col([]);
  const checkInService = createCheckInService({ users, gyms, subscriptions, checkins, getTierConfig: settingsService.getTierConfig });
  const op = createOperatorService({ users, gyms, subscriptions, checkins, checkInService, settingsService, publicUserId: async () => 'FF-1', memberManagement: null });
  const operator = { id: 'o1', userType: 'gym_operator', gymIds: ['std', 'lux'] };
  return { checkins, verify: gymId => op.verifyQr({ operator, gymId, qrToken: qr() }), checkIn: gymId => op.checkIn({ operator, gymId, qrToken: qr() }) };
}
const qr = () => { const t = issue('m1'); return t?.token ?? t; };
afterEach(() => { delete process.env.PASS_ALL_GYMS; });

test('the scanner says the visits left at this gym and which higher level loses one', async () => {
  process.env.PASS_ALL_GYMS = 'true';
  const d = door();
  const std = (await d.verify('std')).body;
  assert.equal(std.eligible, true);
  assert.equal(std.visitCap - std.visitsUsed, 16);
  assert.deepEqual(std.drops.at(-1), { level: 'luxury_executive', from: 2, to: 1 });
  const lux = (await d.verify('lux')).body;
  assert.equal(lux.eligible, true);
  assert.equal(lux.visitCap - lux.visitsUsed, 2);
  const done = (await d.checkIn('lux')).body;
  assert.equal(done.ok, true);
  assert.equal('passVisit' in done.checkin, false);
  assert.deepEqual(d.checkins.rows[0].passVisit, { level: 'luxury_executive', budget: 16, maxVisits: 30 });
  assert.equal(done.passVisits.levels.find(l => l.level === 'luxury_executive').left, 1);
});

test('switched off, the scanner is as before', async () => {
  const d = door();
  const std = (await d.verify('std')).body;
  assert.deepEqual([std.visitsUsed, std.visitCap, 'drops' in std, 'passVisits' in std], [0, 16, false, false]);
  assert.equal((await d.verify('lux')).body.reason, 'tier_not_covered');
});
