// Suspending a member pauses the plans that are running, and reactivating gives back exactly those.
// Before: the member's newest plan of ANY status was marked 'suspended' and later 'active', so an
// unpaid plan came back active without payment while the running pass was never paused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { users as dbUsers, subscriptions as dbSubscriptions, paymentRequests as dbPaymentRequests, auditLog as dbAuditLog } from '../src/bootstrap/services.mjs';
import { createAdminMemberService } from '../src/services/admin-member-service.mjs';
import { promoteStartedSubscriptions } from '../src/shared/subscription-status.mjs';

const DAY = 86_400_000;
const at = (days) => new Date(Date.now() + days * DAY).toISOString();

function store(rows = []) {
  return {
    rows,
    async findAsync(p) { return rows.find(p) || null; },
    async findByIdAsync(id) { return rows.find((r) => r.id === id) || null; },
    async filterAsync(p) { return rows.filter(p); },
    async filterByColumnAsync(col, v) { return rows.filter((r) => r[col] === v); },
    async updateByIdAsync(id, patch) { const i = rows.findIndex((r) => r.id === id); rows[i] = { ...rows[i], ...patch }; return rows[i]; },
    async insertAsync(row) { rows.push(row); return row; },
  };
}

const pass = () => ({ id: 'pass', memberId: 'm1', type: 'platform_pass', tier: 'executive', status: 'active', paymentRef: 'TXN1', startedAt: at(-20), expiresAt: at(10) });
const gymPlan = () => ({ id: 'gym', memberId: 'm1', type: 'direct_sub', plan: 'monthly', homeGymId: 'g1', status: 'active', paymentRef: 'TXN2', startedAt: at(-5), expiresAt: at(25) });
const unpaid = () => ({ id: 'unpaid', memberId: 'm1', type: 'direct_sub', plan: 'daily', homeGymId: 'g2', status: 'payment_pending', paymentRef: null, startedAt: at(-1), expiresAt: at(1) });
const refused = () => ({ id: 'refused', memberId: 'm1', type: 'platform_pass', tier: 'basic', status: 'payment_rejected', paymentRef: null, startedAt: at(-2), expiresAt: at(28) });
const queued = () => ({ id: 'queued', memberId: 'm1', type: 'platform_pass', tier: 'basic', status: 'scheduled', paymentRef: 'TXN3', startedAt: at(10), expiresAt: at(40) });
const ended = () => ({ id: 'ended', memberId: 'm1', type: 'direct_sub', plan: 'daily', homeGymId: 'g3', status: 'active', paymentRef: 'TXN4', startedAt: at(-9), expiresAt: at(-8) });

function setup(subs, { pays = [], audit = store(), accountStatus = 'active' } = {}) {
  const users = store([{ id: 'm1', userType: 'member', displayName: 'M', accountStatus }]);
  const subscriptions = store(subs);
  const svc = createAdminMemberService({ users, subscriptions, paymentRequests: store(pays), checkins: store(), gyms: [], auditLog: audit });
  const statuses = () => Object.fromEntries(subscriptions.rows.map((s) => [s.id, s.status]));
  const set = (status) => svc.setStatus({ memberId: 'm1', status, actorId: 'adm', reason: 'spec' });
  return { users, subscriptions, audit, statuses, set };
}

test('suspend pauses every running plan and no other; activate gives back exactly those', async () => {
  const { users, audit, statuses, set } = setup([pass(), gymPlan(), unpaid(), refused(), queued(), ended()]);
  assert.equal((await set('suspended')).error, undefined);
  assert.deepEqual(statuses(), { pass: 'suspended', gym: 'suspended', unpaid: 'payment_pending', refused: 'payment_rejected', queued: 'suspended', ended: 'active' });
  assert.equal(users.rows[0].accountStatus, 'suspended');
  assert.deepEqual([...audit.rows[0].after.suspendedPlanIds].sort(), ['gym', 'pass', 'queued']);
  assert.deepEqual(audit.rows[0].after.suspendedQueuedPlanIds, ['queued']);

  assert.equal((await set('active')).error, undefined);
  assert.deepEqual(statuses(), { pass: 'active', gym: 'active', unpaid: 'payment_pending', refused: 'payment_rejected', queued: 'scheduled', ended: 'active' });
  assert.equal(users.rows[0].accountStatus, 'active');
  assert.deepEqual([...audit.rows[1].after.restoredPlanIds].sort(), ['gym', 'pass', 'queued']);
});

test('a held renewal is not started by the promotion while suspended, and goes back to the queue on reactivation', async () => {
  const { subscriptions, statuses, set } = setup([pass(), queued()]);
  await set('suspended');
  // its start date comes while the account is suspended: the job / check-in promotion only starts 'scheduled' plans
  subscriptions.rows.find((s) => s.id === 'queued').startedAt = at(-1);
  const promoted = await promoteStartedSubscriptions(subscriptions, subscriptions.rows, { now: new Date() });
  assert.equal(promoted.find((s) => s.id === 'queued').status, 'suspended');
  assert.equal(statuses().queued, 'suspended');
  await set('active');
  assert.deepEqual(statuses(), { pass: 'active', queued: 'scheduled' });
  // back in the queue with its date passed: the next promotion starts it the usual way
  const started = [];
  await promoteStartedSubscriptions(subscriptions, subscriptions.rows, { now: new Date(), onStarted: (s) => started.push(s.id) });
  assert.deepEqual([statuses().queued, started], ['active', ['queued']]);
});

test('suspending twice keeps a held renewal marked as a renewal', async () => {
  const { audit, statuses, set } = setup([pass(), queued()]);
  await set('suspended');
  await new Promise((r) => setTimeout(r, 5));
  await set('suspended');
  assert.deepEqual(audit.rows[1].after.suspendedQueuedPlanIds, ['queued']);
  await new Promise((r) => setTimeout(r, 5));
  await set('active');
  assert.deepEqual(statuses(), { pass: 'active', queued: 'scheduled' });
});

test('an unpaid newest plan is never made active by suspend then activate', async () => {
  const { statuses, set } = setup([pass(), unpaid()]);
  await set('suspended');
  assert.deepEqual(statuses(), { pass: 'suspended', unpaid: 'payment_pending' });
  await set('active');
  assert.deepEqual(statuses(), { pass: 'active', unpaid: 'payment_pending' });
});

test('a plan paused by someone else (a gym) stays paused when the account is reactivated', async () => {
  const { statuses, set } = setup([pass(), { ...gymPlan(), status: 'suspended' }]);
  await set('suspended');
  await set('active');
  assert.deepEqual(statuses(), { pass: 'active', gym: 'suspended' });
});

test('suspending twice keeps the first list of paused plans', async () => {
  const { audit, statuses, set } = setup([pass(), gymPlan()]);
  await set('suspended');
  await new Promise((r) => setTimeout(r, 5));
  await set('suspended');
  assert.deepEqual([...audit.rows[1].after.suspendedPlanIds].sort(), ['gym', 'pass']);
  await new Promise((r) => setTimeout(r, 5));
  await set('active');
  assert.deepEqual(statuses(), { pass: 'active', gym: 'active' });
});

test('a member with no plans: only the account changes', async () => {
  const { users, audit, set } = setup([]);
  assert.equal((await set('suspended')).error, undefined);
  assert.deepEqual(audit.rows[0].after.suspendedPlanIds, []);
  assert.equal((await set('active')).error, undefined);
  assert.equal(users.rows[0].accountStatus, 'active');
});

// Suspensions made before plans were recorded (no suspendedPlanIds in the audit row).
const oldSuspension = () => store([{ id: 'a0', at: at(-3), action: 'member_suspended', target: 'm1', after: { accountStatus: 'suspended' } }]);

test('older suspension: the newest suspended plan comes back if it was paid for', async () => {
  const { statuses, set } = setup([{ ...pass(), status: 'suspended' }], { audit: oldSuspension(), accountStatus: 'suspended' });
  await set('active');
  assert.deepEqual(statuses(), { pass: 'active' });
});

test('older suspension: a newest plan that was never paid stays suspended, not active', async () => {
  const pays = [{ id: 'p1', memberId: 'm1', subscriptionId: 'unpaid', status: 'pending' }];
  const { statuses, set } = setup([pass(), { ...unpaid(), status: 'suspended' }], { pays, audit: oldSuspension(), accountStatus: 'suspended' });
  await set('active');
  assert.deepEqual(statuses(), { pass: 'active', unpaid: 'suspended' });
});

test('older suspension: a sponsored or admin-made plan (no payment request) comes back', async () => {
  const { statuses, set } = setup([{ ...pass(), paymentRef: null, status: 'suspended' }], { audit: oldSuspension(), accountStatus: 'suspended' });
  await set('active');
  assert.deepEqual(statuses(), { pass: 'active' });
});

test('the audit row is read back when it is stored as text', async () => {
  const { audit, statuses, set } = setup([pass()]);
  await set('suspended');
  audit.rows[0].after = JSON.stringify(audit.rows[0].after);
  await set('active');
  assert.deepEqual(statuses(), { pass: 'active' });
});

// The real stores and a real transaction: the paused plans are written to AuditLog and read back from it.
test('database: suspend then activate pauses and restores the running plan only; the audit rows say which', async () => {
  const run = randomUUID().slice(0, 8);
  const memberId = `usr_susp_${run}`;
  const passId = `sub_susp_pass_${run}`;
  const unpaidId = `sub_susp_unpaid_${run}`;
  await db('User').insert({ id: memberId, userType: 'member', displayName: 'Suspend Spec', accountStatus: 'active', updatedAt: new Date() });
  await db('Subscription').insert([
    { id: passId, memberId, type: 'platform_pass', tier: 'basic', status: 'active', paymentRef: 'TXN', startedAt: new Date(Date.now() - 5 * DAY), cycleStartedAt: new Date(Date.now() - 5 * DAY), expiresAt: new Date(Date.now() + 25 * DAY), renewsAt: new Date(Date.now() + 25 * DAY) },
    { id: unpaidId, memberId, type: 'direct_sub', plan: 'daily', status: 'payment_pending', startedAt: new Date(Date.now() - DAY), cycleStartedAt: new Date(Date.now() - DAY), expiresAt: new Date(Date.now() + DAY), renewsAt: new Date(Date.now() + DAY) },
  ]);
  const svc = createAdminMemberService({
    users: dbUsers, subscriptions: dbSubscriptions, paymentRequests: dbPaymentRequests, checkins: store(), gyms: [], auditLog: dbAuditLog,
    transaction: (fn) => db.transaction(fn),
  });
  const statusOf = async (id) => (await db('Subscription').where({ id }).first()).status;
  try {
    assert.equal((await svc.setStatus({ memberId, status: 'suspended', actorId: `spec_${run}`, reason: 'spec' })).error, undefined);
    assert.deepEqual([await statusOf(passId), await statusOf(unpaidId)], ['suspended', 'payment_pending']);
    const suspended = await db('AuditLog').where({ target: memberId, action: 'member_suspended' }).first();
    const afterOf = (row) => (typeof row.after === 'string' ? JSON.parse(row.after) : row.after);
    assert.deepEqual(afterOf(suspended).suspendedPlanIds, [passId]);

    assert.equal((await svc.setStatus({ memberId, status: 'active', actorId: `spec_${run}` })).error, undefined);
    assert.deepEqual([await statusOf(passId), await statusOf(unpaidId)], ['active', 'payment_pending']);
    const activated = await db('AuditLog').where({ target: memberId, action: 'member_active' }).first();
    assert.deepEqual(afterOf(activated).restoredPlanIds, [passId]);
    assert.equal((await db('User').where({ id: memberId }).first()).accountStatus, 'active');
  } finally {
    await db('AuditLog').where({ target: memberId }).del();   // test bypass (CI database only)
    await db('Subscription').whereIn('id', [passId, unpaidId]).del();
    await db('User').where({ id: memberId }).del();
  }
});
