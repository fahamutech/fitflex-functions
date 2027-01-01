// A gym's own plans sold in the app, as its owner sees them (GYM_PLAN_SALES; docs/gym-plan-sales.md). On the CI database:
// made-up gyms only, removed afterwards. The clock is fixed in 2031, so that the rates a spec adds start after today.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { gyms, paymentRequests, subscriptions, users } from '../src/bootstrap/collections.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { createGymPlanSalesService } from '../src/services/gym-plan-sales-service.mjs';
import { commissionAt, splitSale, totalsOf } from '../src/shared/gym-plan-sales.mjs';
import { ownerPlanSales } from '../functions/gym-plan-sales.mjs';

const uid = p => `${p}_gps_${randomUUID().slice(0, 8)}`;
const at = () => new Date().toISOString();
const made = { gyms: [], users: [], subs: [], pays: [], purchases: [] };
let startsOn = '2031-01-05'; let on = true;
const svc = createGymPlanSalesService({ db, enabled: () => on, startsOn: () => startsOn, now: () => new Date('2031-02-10T09:00:00+03:00') });
const clearEnv = () => { delete process.env.GYM_PLAN_SALES; delete process.env.GYM_PLAN_SALES_FROM; };
beforeEach(() => { startsOn = '2031-01-05'; on = true; });
after(async () => {
  clearEnv();
  await db('Refund').whereIn('paymentRequestId', made.pays).del();
  await db('GymPassPurchase').whereIn('id', made.purchases).del();
  for (const id of made.pays) await paymentRequests.removeAsync(p => p.id === id);
  for (const id of made.subs) await subscriptions.removeAsync(s => s.id === id);
  for (const id of made.users) await users.removeAsync(u => u.id === id);
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id);
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await db.destroy();
});

async function person(userType, extra = {}) {
  const id = uid('usr'); made.users.push(id);
  await users.insertAsync({ id, userType, displayName: `Made Up ${id}`, accountStatus: 'active', approvalStatus: 'approved', createdAt: at(), updatedAt: at(), ...extra });
  return users.findByIdAsync(id);
}
async function setup() {
  await gyms.ready; const gymId = uid('gym'); made.gyms.push(gymId);
  await gyms.insertAsync({ id: gymId, name: `Plan sales ${gymId}`, tier: 'standard', status: 'active', location: 'Masaki', coordinates: { lat: -6.75, lng: 39.27 }, commissionRate: 12, ratePerDay: 15000, ratePerWeek: 50000, ratePerMonth: 150000, homepageVisible: true, createdAt: at(), updatedAt: at() });
  return { gymId, owner: await person('gym_operator', { gymIds: [gymId] }) };
}
/** One payment; a subscription or a custom pass behind it. */
async function sale(gymId, amountTzs, paidAt, { type = 'direct_sub', plan = 'weekly', pass = null, buyer = null, ...over } = {}) {
  const m = buyer ?? await person(type === 'trainer_pass' ? 'trainer' : 'member'); const id = uid('pay');
  const row = { id, memberId: m.id, subscriptionId: null, tier: null, plan: null, amountTzs, status: 'approved', provider: 'azampay', requestedAt: paidAt, decidedAt: paidAt, ...over };
  if (pass) {
    row.passPurchaseId = uid('pur'); made.purchases.push(row.passPurchaseId);
    await db('GymPassPurchase').insert({ id: row.passPurchaseId, gymId, purchaserId: m.id, status: 'active', snapshot: JSON.stringify({ name: pass }) });
  } else {
    row.subscriptionId = uid('sub'); made.subs.push(row.subscriptionId);
    await subscriptions.insertAsync({ id: row.subscriptionId, memberId: m.id, type, plan, tier: null, status: 'active', homeGymId: gymId, startedAt: paidAt, cycleStartedAt: paidAt, renewsAt: paidAt, expiresAt: paidAt });
  }
  made.pays.push(id); await paymentRequests.insertAsync(row);
  return { id, buyer: m };
}
const refund = (s, amountTzs, status) => db('Refund').insert({ id: uid('ref'), memberId: s.buyer.id, kind: 'subscription', paymentRequestId: s.id, amountTzs, reasonCode: 'other', status,
  ...(status === 'rejected' ? { decisionNote: 'spec' } : {}), ...(status === 'paid' ? { paidAt: new Date(), paymentReference: uid('rfr') } : {}) });
const rate = (gymId, pct, effectiveFrom) => db('GymPlanCommission').insert({ id: uid('gpc'), gymId, pct, effectiveFrom, setBy: 'spec' });
const ok = r => { assert.equal(r.error, undefined, JSON.stringify(r)); return r; };
const no = (r, error, status, extra = {}) => assert.deepEqual(r, { error, status, ...extra });
const money = s => [s.priceTzs, s.commissionPct, s.commissionTzs, s.gymTzs, s.state];

test('GPS-01 the split and the rate of a moment, without a database', () => {
  const s = splitSale({ priceTzs: 15_001, pct: 17 });
  assert.deepEqual([s.commissionTzs, s.gymTzs, s.state], [2550, 12_451, 'waiting']);
  for (const priceTzs of [1, 3, 999, 50_000, 149_999]) for (const pct of [0, 12.5, 17, 100]) { const x = splitSale({ priceTzs, pct }); assert.equal(x.commissionTzs + x.gymTzs, priceTzs); }
  assert.deepEqual(splitSale({ priceTzs: 50_000, refundedTzs: 60_000, pct: 17 }), { priceTzs: 50_000, refundedTzs: 50_000, commissionPct: 17, commissionTzs: 0, gymTzs: 0, state: 'refunded' });
  const t = totalsOf([s, splitSale({ priceTzs: 50_000, refundedTzs: 20_000, pct: 17 }), splitSale({ priceTzs: 9_000, refundedTzs: 9_000, pct: 17 })]);
  assert.deepEqual([t.count, t.soldTzs - t.refundedTzs], [2, t.commissionTzs + t.gymTzs]);
  const rates = [{ gymId: null, pct: '17.00', effectiveFrom: '2020-01-01' }, { gymId: 'g', pct: '12.00', effectiveFrom: '2031-01-01' }, { gymId: null, pct: '20.00', effectiveFrom: '2031-03-01' }, { gymId: 'g', pct: '15.00', effectiveFrom: '2031-02-01' }];
  assert.deepEqual(['2030-12-31', '2031-01-01', '2031-02-15', '2031-03-02'].map(d => commissionAt(rates, d)), [17, 12, 15, 15], 'a gym\'s own rate wins from the day it starts');
  assert.equal(commissionAt(rates.slice(0, 1), '2019-12-31'), null);
});

test('GPS-02 every kind of plan sold in the app shows with 17% and the gym\'s share, newest first', async () => {
  const s = await setup();
  const week = await sale(s.gymId, 50_000, '2031-01-10T10:00:00+03:00');
  await sale(s.gymId, 150_000, '2031-01-11T10:00:00+03:00', { plan: 'monthly', provider: 'admin_approved' });
  await sale(s.gymId, 240_000, '2031-01-12T10:00:00+03:00', { pass: 'Couple' });
  await sale(s.gymId, 30_000, '2031-01-13T10:00:00+03:00', { type: 'trainer_pass', plan: 'daily' });
  const m = ok(await svc.month({ ...s, query: { month: '2031-01' } }));
  assert.deepEqual(m.sales.map(x => [x.plan, x.onDate, ...money(x)]), [
    [{ kind: 'daily', name: null, forTrainer: true }, '2031-01-13', 30_000, 17, 5_100, 24_900, 'waiting'],
    [{ kind: 'custom', name: 'Couple', forTrainer: false }, '2031-01-12', 240_000, 17, 40_800, 199_200, 'waiting'],
    [{ kind: 'monthly', name: null, forTrainer: false }, '2031-01-11', 150_000, 17, 25_500, 124_500, 'waiting'],
    [{ kind: 'weekly', name: null, forTrainer: false }, '2031-01-10', 50_000, 17, 8_500, 41_500, 'waiting'],
  ]);
  assert.deepEqual(m.totals, { count: 4, soldTzs: 470_000, refundedTzs: 0, commissionTzs: 79_900, gymTzs: 390_100 });
  assert.deepEqual([m.gym.id, m.startsOn, m.today, m.commissionPct, m.moreSales], [s.gymId, '2031-01-05', '2031-02-10', 17, false], 'not the 12 on the gym\'s record');
  assert.equal(m.sales[3].buyer, week.buyer.displayName);
  assert.deepEqual(Object.keys(m.sales[0]).sort(), ['buyer', 'commissionPct', 'commissionTzs', 'gymTzs', 'id', 'onDate', 'paidAt', 'plan', 'priceTzs', 'refundedTzs', 'state'], 'no contact or payment reference');
});

test('GPS-03 money the gym has already, other gyms, FitFlex Pass and unpaid requests are not in it', async () => {
  const s = await setup(); const other = await setup(); const d = '2031-01-10T10:00:00+03:00';
  await sale(s.gymId, 50_000, d, { provider: 'admin_manual' });
  await sale(s.gymId, 50_000, d, { status: 'pending', decidedAt: null });
  await sale(s.gymId, 50_000, d, { status: 'rejected' });
  await sale(s.gymId, 60_000, d, { type: 'platform_pass', plan: null });
  await sale(other.gymId, 50_000, d); await sale(other.gymId, 90_000, d, { pass: 'Siku 10' });
  const m = ok(await svc.month({ ...s, query: { month: '2031-01' } }));
  assert.deepEqual([m.sales, m.totals], [[], { count: 0, soldTzs: 0, refundedTzs: 0, commissionTzs: 0, gymTzs: 0 }]);
});

test('GPS-04 the first day that counts, and months in East Africa Time', async () => {
  const s = await setup();
  const ids = [];
  for (const d of ['2031-01-04T23:59:59+03:00', '2031-01-05T00:00:00+03:00', '2031-01-31T23:59:59+03:00', '2031-02-01T00:00:00+03:00']) ids.push((await sale(s.gymId, 15_000, d, { plan: 'daily' })).id);
  const of = async month => ok(await svc.month({ ...s, query: { month } })).sales.map(x => x.id);
  assert.deepEqual(await of('2031-01'), [ids[2], ids[1]]);
  assert.deepEqual(await of('2031-02'), [ids[3]]);
  assert.deepEqual(await of(undefined), [ids[3]], 'this month when left out');
  assert.deepEqual(await of('2030-12'), []);
  for (const month of ['2031-03', '2031-13', 'jana']) no(await svc.month({ ...s, query: { month } }), 'invalid_field', 400, { field: 'month' });
});

test('GPS-05 a new rate never reaches a sale already made', async () => {
  const s = await setup(); const query = { month: '2031-01' };
  await sale(s.gymId, 50_000, '2031-01-10T10:00:00+03:00');
  const before = ok(await svc.month({ ...s, query })).sales;
  await rate(s.gymId, 12, '2031-01-20T00:00:00+03:00');
  await sale(s.gymId, 50_000, '2031-01-20T00:00:00+03:00');
  const m = ok(await svc.month({ ...s, query }));
  assert.deepEqual(m.sales[1], before[0]);
  assert.deepEqual([money(m.sales[0]), m.commissionPct], [[50_000, 12, 6_000, 44_000, 'waiting'], 12]);
  await assert.rejects(rate(s.gymId, 30, '2026-01-01T00:00:00+03:00'), /starts_in_the_past/);
  await assert.rejects(db('GymPlanCommission').where({ gymId: s.gymId }).update({ pct: 30 }), /is_fixed/);
  await assert.rejects(db('GymPlanCommission').where({ id: 'gpc_all_gyms' }).update({ effectiveFrom: '2031-01-01' }), /is_fixed/);
  const other = await setup(); await sale(other.gymId, 50_000, '2031-01-21T10:00:00+03:00');
  assert.equal(ok(await svc.month({ ...other, query })).sales[0].commissionPct, 17, 'one gym\'s rate is its own');
});

test('GPS-06 a refund FitFlex agreed to comes off first; one only asked for changes nothing', async () => {
  const s = await setup();
  const [asked, part, full] = [await sale(s.gymId, 50_000, '2031-01-10T10:00:00+03:00'), await sale(s.gymId, 50_000, '2031-01-11T10:00:00+03:00'), await sale(s.gymId, 50_000, '2031-01-12T10:00:00+03:00')];
  await refund(asked, 50_000, 'requested'); await refund(asked, 50_000, 'rejected');
  await refund(part, 20_000, 'approved'); await refund(full, 50_000, 'paid');
  const m = ok(await svc.month({ ...s, query: { month: '2031-01' } }));
  assert.deepEqual(m.sales.map(money), [[50_000, 17, 0, 0, 'refunded'], [50_000, 17, 5_100, 24_900, 'part_refunded'], [50_000, 17, 8_500, 41_500, 'waiting']]);
  assert.deepEqual(m.totals, { count: 2, soldTzs: 150_000, refundedTzs: 70_000, commissionTzs: 13_600, gymTzs: 66_400 });
});

const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, set() { return this; }, setHeader() {}, json(b) { this.body = b; return this; } });
async function call(as, gymId, query = {}) {
  const req = { method: 'GET', headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params: { gymId }, body: {}, query };
  const out = res();
  for (const g of guardList(ownerPlanSales.onGuard)) { let passed = false; await g(req, out, () => { passed = true; }); if (!passed) return out; }
  await ownerPlanSales.onRequest(req, out);
  return out;
}

test('GPS-07 off until it is on and has a first day; then the gym\'s own owner only', async () => {
  const s = await setup(); const other = await setup(); const owner = { sub: s.owner.id, userType: 'gym_operator' };
  const off = { statusCode: 404, body: { error: 'feature_disabled' } };
  for (const [flag, from] of [[undefined, '2026-01-01'], ['false', '2026-01-01'], ['true', undefined], ['true', 'jana'], ['true', '2026-02-30']]) {
    clearEnv();
    if (flag) process.env.GYM_PLAN_SALES = flag;
    if (from) process.env.GYM_PLAN_SALES_FROM = from;
    const out = await call(owner, s.gymId);
    assert.deepEqual({ statusCode: out.statusCode, body: out.body }, off, `${flag} ${from}`);
  }
  process.env.GYM_PLAN_SALES = 'true'; process.env.GYM_PLAN_SALES_FROM = '2026-01-01';
  assert.equal((await call(null, s.gymId)).statusCode, 401);
  const staff = await person('gym_staff', { gymIds: [s.gymId], aclPermissions: ['payments', 'gyms'] });
  for (const as of [{ sub: staff.id, userType: 'gym_staff', aclPermissions: ['payments', 'gyms'] }, { sub: uid('adm'), userType: 'admin', portalUser: true, aclPermissions: ['payments'] }, { sub: uid('mem'), userType: 'member' }]) assert.equal((await call(as, s.gymId)).statusCode, 403, as.userType);
  const theirs = await call({ sub: other.owner.id, userType: 'gym_operator' }, s.gymId);
  assert.deepEqual([theirs.statusCode, theirs.body], [403, { error: 'not_your_gym' }]);
  await sale(s.gymId, 50_000, '2026-01-10T10:00:00+03:00');
  const mine = await call(owner, s.gymId, { month: '2026-01' });
  assert.deepEqual([mine.statusCode, mine.body.startsOn, mine.body.totals.gymTzs], [200, '2026-01-01', 41_500]);
  on = false; no(await svc.month(s), 'feature_disabled', 404); on = true; startsOn = null; no(await svc.month(s), 'feature_disabled', 404);
});
