// A suspended account gets no gym visit by any route. The check-in used to look only at plans, so a
// suspended member still got in on a sponsor's benefit, on a plan that became active after the suspension,
// as a repeat of a visit made earlier the same day, or as the gym's home trainer. The scanner preview
// (POST /operator/verify-qr) says the same as the check-in. Refused with the code every client already
// shows: subscription_inactive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCheckInService } from '../src/services/check-in-service.mjs';
import { createOperatorService } from '../src/services/operator-service.mjs';
import { issue as issueQr } from '../src/auth/qr-token.mjs';

const col = (rows = []) => ({
  rows,
  find: (fn) => rows.find(fn),
  findByIdAsync: async (id) => rows.find((r) => r.id === id) ?? null,
  filterAsync: async (fn) => rows.filter(fn),
  insertAsync: async (row) => { rows.push(row); return row; },
});

const TIERS = { pro: { price: 60_000, visitCap: 30, gymAccess: 'midtier', multiGymPerDay: true } };
const FAR = '2099-01-01T00:00:00Z';
const START = '2026-01-01T00:00:00Z';
const pass = (memberId) => ({ id: `s_${memberId}`, memberId, type: 'platform_pass', tier: 'pro', status: 'active', startedAt: START, cycleStartedAt: START, expiresAt: FAR });

function setup({ sponsor = false, accountSuspended } = {}) {
  const users = col([
    { id: 'ok_m', accountStatus: 'active' },
    { id: 'susp_m', accountStatus: 'suspended' },
    { id: 'susp_t', accountStatus: 'suspended' },
    { id: 'person_m', accountStatus: 'active', personId: 'per_1' },
  ]);
  const gyms = col([{ id: 'g1', name: 'Gym One', tier: 'standard' }]);
  // susp_m holds an ACTIVE pass: e.g. a payment approved after the account was suspended.
  const subscriptions = col([pass('ok_m'), pass('susp_m'), pass('person_m')]);
  const checkins = col();
  const trainers = col([{ id: 'susp_t', userId: 'susp_t', status: 'active', gymIds: ['g1'] }]);
  const sponsorCalls = [];
  const b2bFunding = sponsor ? {
    wouldCoverGymVisit: async (a) => { sponsorCalls.push(['would', a.memberId]); return true; },
    holdGymVisit: async (a) => { sponsorCalls.push(['hold', a.memberId]); return { consumption: { id: 'c1', sponsorTzs: 1000 }, sponsor: { id: 'o1', name: 'Org' } }; },
    confirm: async () => {}, cancel: async () => {},
  } : null;
  const getTierConfig = (t) => TIERS[t] ?? null;
  const extra = accountSuspended ? { accountSuspended } : {};
  const checkInService = createCheckInService({ users, gyms, subscriptions, checkins, trainers, getTierConfig, b2bFunding, ...extra });
  const operator = createOperatorService({
    users, gyms, subscriptions, checkins, checkInService, b2bFunding,
    publicUserId: async (u) => `FF-${typeof u === 'string' ? u : u.id}`,
    settingsService: { getTierConfig, visitCapForTier: (t) => TIERS[t]?.visitCap ?? null },
    ...extra,
  });
  const scanner = { gymIds: ['g1'] };
  const preview = async (memberId) => (await operator.verifyQr({ operator: scanner, gymId: 'g1', qrToken: issueQr(memberId).token })).body;
  const staffScan = async (memberId) => (await operator.checkIn({ operator: scanner, gymId: 'g1', qrToken: issueQr(memberId).token })).body;
  return { users, checkins, checkInService, preview, staffScan, sponsorCalls };
}

test('an active member is let in as before', async () => {
  const w = setup();
  assert.deepEqual([(await w.preview('ok_m')).eligible, (await w.preview('ok_m')).reason], [true, 'pass_valid']);
  assert.equal((await w.checkInService.probe({ memberId: 'ok_m', gymId: 'g1' })).ok, true);
  assert.equal((await w.staffScan('ok_m')).ok, true);
  assert.equal(w.checkins.rows.length, 1);
});

test('a suspended account with an active pass is refused: preview, staff scan, own scan and browser probe', async () => {
  const w = setup();
  const p = await w.preview('susp_m');
  assert.deepEqual([p.eligible, p.reason], [false, 'subscription_inactive']);
  const scanned = await w.staffScan('susp_m');
  assert.deepEqual([scanned.ok, scanned.failure], [false, 'subscription_inactive']);
  assert.deepEqual(await w.checkInService.perform({ memberId: 'susp_m', gymId: 'g1', method: 'member_scan' }), { ok: false, failure: 'subscription_inactive' });
  assert.deepEqual(await w.checkInService.probe({ memberId: 'susp_m', gymId: 'g1' }), { ok: false, failure: 'subscription_inactive' });
  assert.equal(w.checkins.rows.length, 0, 'no visit recorded');
});

test('a sponsor is never charged for a suspended account', async () => {
  const w = setup({ sponsor: true });
  assert.equal((await w.preview('susp_m')).reason, 'subscription_inactive');
  assert.equal((await w.staffScan('susp_m')).failure, 'subscription_inactive');
  assert.equal((await w.checkInService.probe({ memberId: 'susp_m', gymId: 'g1' })).failure, 'subscription_inactive');
  assert.deepEqual(w.sponsorCalls, [], 'the benefit is not even looked at');
  assert.equal(w.checkins.rows.length, 0);
  // the same world lets an active member in on the benefit
  assert.equal((await w.staffScan('ok_m')).ok, true);
  assert.ok(w.sponsorCalls.some(([step, id]) => step === 'hold' && id === 'ok_m'));
});

test('suspended after checking in today: the repeat scan is refused, not answered with the earlier visit', async () => {
  const w = setup();
  assert.equal((await w.staffScan('ok_m')).ok, true);
  w.users.rows.find((u) => u.id === 'ok_m').accountStatus = 'suspended';
  assert.equal((await w.staffScan('ok_m')).failure, 'subscription_inactive');
  assert.equal((await w.checkInService.probe({ memberId: 'ok_m', gymId: 'g1' })).failure, 'subscription_inactive');
  assert.equal(w.checkins.rows.length, 1);
  // reactivated: the same day's visit is found again
  w.users.rows.find((u) => u.id === 'ok_m').accountStatus = 'active';
  const again = await w.staffScan('ok_m');
  assert.deepEqual([again.ok, w.checkins.rows.length], [true, 1]);
});

test('a suspended trainer does not get the home-gym free entry', async () => {
  const w = setup();
  assert.deepEqual([(await w.preview('susp_t')).eligible, (await w.preview('susp_t')).reason], [false, 'subscription_inactive']);
  assert.equal((await w.staffScan('susp_t')).failure, 'subscription_inactive');
  assert.equal(w.checkins.rows.length, 0);
});

test('the account test is the injected one (sign-in parity: a suspended Person suspends its personas)', async () => {
  const accountSuspended = async (user) => user?.accountStatus === 'suspended' || user?.personId === 'per_1';
  const w = setup({ accountSuspended });
  assert.equal((await w.preview('person_m')).reason, 'subscription_inactive');
  assert.equal((await w.staffScan('person_m')).failure, 'subscription_inactive');
  assert.equal((await w.staffScan('ok_m')).ok, true);
});
