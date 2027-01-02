// The weekly statement that pays a gym for its own plans sold in the app (GYM_PLAN_STATEMENTS; docs/gym-plan-statements.md). On the
// CI database: made-up gyms only. The clock is in 2031. Paid and voided statements are final by design, so those rows stay.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { gyms, paymentRequests, subscriptions, users } from '../src/bootstrap/collections.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { createGymCashBookService } from '../src/services/gym-cash-book-service.mjs';
import { createGymPlanSalesService } from '../src/services/gym-plan-sales-service.mjs';
import { createGymPlanStatementService } from '../src/services/gym-plan-statement-service.mjs';
import { monthsAfter, nextLine, owedBy, partsDue, partsOf, payoutState } from '../src/shared/gym-plan-statement.mjs';
import { splitSale } from '../src/shared/gym-plan-sales.mjs';
import * as routes from '../functions/gym-plan-statements.mjs';
import { gymPlanStatementDrafts } from '../functions/jobs.mjs';

const uid = p => `${p}_gst_${randomUUID().slice(0, 8)}`;
const at = () => new Date().toISOString();
const made = { gyms: [], users: [], subs: [], pays: [], purchases: [] };
const ACCOUNT = { kind: 'verified_account', method: 'bank', provider: 'CRDB', accountName: 'Gym Ltd', accountLast4: '1234' };
let clock; let on; let payout; const told = [];
const payoutEligibility = { forGym: async (gymId, { ownerId = null } = {}) => ({ ...payout, asked: ownerId }) };
const svc = createGymPlanStatementService({ db, enabled: () => on, startsOn: () => '2031-01-06', payoutEligibility, onStep: async (s, action) => { told.push([s.gymId, action]); }, now: () => clock });
const sales = createGymPlanSalesService({ db, enabled: () => true, startsOn: () => '2031-01-06', payouts: ids => svc.payoutsOf(ids), now: () => clock });
const book = createGymCashBookService({ db, passSales: {}, enabled: () => true, plansToCome: id => svc.toComeOf(id), now: () => clock });
const clearEnv = () => { for (const k of ['GYM_PLAN_SALES', 'GYM_PLAN_SALES_FROM', 'GYM_PLAN_STATEMENTS']) delete process.env[k]; };
/** Monday 9 AM after the week that starts on `monday`. */
const after9 = monday => new Date(`${new Date(Date.parse(`${monday}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10)}T09:00:00+03:00`);
const W1 = '2031-01-06'; const W2 = '2031-01-13'; const W3 = '2031-01-20'; const W4 = '2031-01-27';
beforeEach(() => { clock = after9(W1); on = true; payout = { ok: true, destination: ACCOUNT }; told.length = 0; });
after(async () => {
  clearEnv();
  await db('GymPlanStatement').whereIn('gymId', made.gyms).where({ status: 'draft' }).del();
  await db('Refund').whereIn('paymentRequestId', made.pays).del();
  await db('GymPassPurchase').whereIn('id', made.purchases).del();
  for (const id of made.pays) await paymentRequests.removeAsync(p => p.id === id);
  for (const id of made.subs) await subscriptions.removeAsync(s => s.id === id);
  for (const id of made.users) await users.removeAsync(u => u.id === id);
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id);
  await db('AuditLog').whereIn('actor', ['maker', 'checker', 'third', 'system:weekly-gym-plan-statements']).where('action', 'like', 'gym_plan_statement_%').del();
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
  await gyms.insertAsync({ id: gymId, name: `Plan statements ${gymId}`, tier: 'standard', status: 'active', location: 'Masaki', coordinates: { lat: -6.75, lng: 39.27 }, commissionRate: 12, ratePerDay: 15000, ratePerWeek: 50000, ratePerMonth: 150000, homepageVisible: true, createdAt: at(), updatedAt: at() });
  return { gymId, owner: await person('gym_operator', { gymIds: [gymId] }) };
}
/** One payment; a subscription, or a custom pass of { name, durationValue, durationUnit }, behind it. */
async function sale(gymId, amountTzs, paidAt, { plan = 'weekly', pass = null, ...over } = {}) {
  const m = await person('member'); const id = uid('pay');
  const row = { id, memberId: m.id, subscriptionId: null, tier: null, plan: null, amountTzs, status: 'approved', provider: 'azampay', requestedAt: paidAt, decidedAt: paidAt, ...over };
  if (pass) {
    row.passPurchaseId = uid('pur'); made.purchases.push(row.passPurchaseId);
    await db('GymPassPurchase').insert({ id: row.passPurchaseId, gymId, purchaserId: m.id, status: 'active', snapshot: JSON.stringify(pass) });
  } else {
    row.subscriptionId = uid('sub'); made.subs.push(row.subscriptionId);
    await subscriptions.insertAsync({ id: row.subscriptionId, memberId: m.id, type: 'direct_sub', plan, tier: null, status: 'active', homeGymId: gymId, startedAt: paidAt, cycleStartedAt: paidAt, renewsAt: paidAt, expiresAt: paidAt });
  }
  made.pays.push(id); await paymentRequests.insertAsync(row);
  return { id, buyer: m };
}
const refund = (s, amountTzs, status = 'approved') => db('Refund').insert({ id: uid('ref'), memberId: s.buyer.id, kind: 'subscription', paymentRequestId: s.id, amountTzs, reasonCode: 'other', status });
const ok = r => { assert.equal(r.error, undefined, JSON.stringify(r)); return r; };
const no = (r, error, status, extra = {}) => assert.deepEqual(r, { error, status, ...extra });
/** Prepares a week as staff on the Monday after it → this gym's statement with its lines, or null. */
async function week(s, monday, { actorId = 'maker' } = {}) {
  clock = after9(monday);
  const r = ok(await svc.prepare({ periodStart: monday, actorId }));
  const mine = r.statements.find(x => x.gymId === s.gymId);
  return { run: r, carried: r.carried.find(c => c.gym.id === s.gymId) ?? null, ...(mine ? ok(await svc.get(mine.id)) : { statement: null, lines: [] }) };
}
async function payOut(id) {
  ok(await svc.submit({ id, actorId: 'maker' })); ok(await svc.approve({ id, actorId: 'checker' })); ok(await svc.markPayable({ id, actorId: 'maker' }));
  return ok(await svc.pay({ id, actorId: 'maker', paymentReference: 'CRDB-1' })).statement;
}
const figures = s => [s.saleCount, s.soldTzs, s.refundedTzs, s.commissionTzs, s.finalNetTzs];
const lineOf = l => [l.kind, l.soldTzs, l.refundedTzs, l.commissionTzs, l.payoutTzs];

test('GST-01 how a sale is split into months, without a database', () => {
  const p = (durationUnit, durationValue) => partsOf({ durationUnit, durationValue });
  assert.deepEqual([partsOf(null), partsOf({}), p('days', 10), p('days', 92), p('weeks', 13), p('months', 3)], [1, 1, 1, 1, 1, 1], 'up to three months: at once');
  assert.deepEqual([p('months', 4), p('months', 12), p('weeks', 26), p('days', 100)], [4, 12, 6, 4]);
  assert.deepEqual([0, 1, 2, 13].map(n => monthsAfter('2031-01-31', n)), ['2031-01-31', '2031-02-28', '2031-03-31', '2032-02-29']);
  assert.deepEqual(['2031-01-09', '2031-01-10', '2031-02-09', '2031-02-10', '2040-01-01'].map(by => partsDue('2031-01-10', 6, by)), [0, 1, 1, 2, 6]);
  // Month by month or at once, the gym is paid the same to the shilling.
  for (const priceTzs of [600_001, 999_999, 7]) for (const refundedTzs of [0, 3, 200_000]) {
    let held = null; const lines = [];
    for (let m = 0; m < 9; m += 1) {
      const line = nextLine(owedBy({ priceTzs, refundedTzs, pct: 17, soldOn: '2031-01-31', parts: 7, by: monthsAfter('2031-01-31', m) }), held, { parts: 7 });
      if (!line) continue;
      lines.push(line); held = Object.fromEntries(['soldTzs', 'refundedTzs', 'commissionTzs', 'payoutTzs'].map(k => [k, (held?.[k] ?? 0) + line[k]]));
      assert.equal(line.payoutTzs, line.soldTzs - line.refundedTzs - line.commissionTzs);
    }
    assert.equal(held?.payoutTzs ?? 0, splitSale({ priceTzs, refundedTzs, pct: 17 }).gymTzs);
  }
  assert.deepEqual([[0, 0], [0, 41_500], [10_000, 31_500], [41_500, 0], [41_500, 1]].map(([paidTzs, inStatementTzs]) => payoutState({ gymTzs: 41_500, paidTzs, inStatementTzs })), ['waiting', 'in_statement', 'part_paid', 'paid', 'paid']);
});

test('GST-02 from the week\'s sales to the money recorded: two people, a ready account, and the owner sees it', async () => {
  const s = await setup();
  const first = await sale(s.gymId, 50_000, '2031-01-06T00:00:00+03:00');
  await sale(s.gymId, 240_000, '2031-01-12T23:59:00+03:00', { pass: { name: 'Couple', durationValue: 1, durationUnit: 'months' } });
  await sale(s.gymId, 15_000, '2031-01-13T00:00:00+03:00', { plan: 'daily' });
  await sale(s.gymId, 50_000, '2031-01-08T10:00:00+03:00', { provider: 'admin_manual' });
  await sale(s.gymId, 50_000, '2031-01-05T23:59:00+03:00');
  const w = await week(s, W1); const { id } = w.statement;
  assert.deepEqual([figures(w.statement), w.statement.status, w.statement.gym.id, w.statement.periodEndDate], [[2, 290_000, 0, 49_300, 240_700], 'draft', s.gymId, '2031-01-12']);
  assert.deepEqual(w.lines.map(l => [l.soldOn, l.plan.kind, l.plan.name, l.buyer, l.commissionPct, l.part, l.parts, ...lineOf(l)]), [
    ['2031-01-06', 'weekly', null, first.buyer.displayName, 17, 1, 1, 'sale', 50_000, 0, 8_500, 41_500],
    ['2031-01-12', 'custom', 'Couple', w.lines[1].buyer, 17, 1, 1, 'sale', 240_000, 0, 40_800, 199_200],
  ]);

  assert.deepEqual(ok(await svc.listForOwner(s)).statements, [], 'a draft is not the owner\'s to see');
  ok(await svc.submit({ id, actorId: 'maker' }));
  no(await svc.approve({ id, actorId: 'maker' }), 'cannot_approve_own_submission', 403);
  assert.deepEqual(told, []);
  ok(await svc.approve({ id, actorId: 'checker' }));
  const month = { ...s, query: { month: '2031-01' } };
  const seen = ok(await sales.month(month));
  assert.deepEqual(seen.sales.map(x => [x.onDate, x.payout, x.paidTzs, x.inStatementTzs, x.parts]), [['2031-01-13', 'waiting', 0, 0, 1], ['2031-01-12', 'in_statement', 0, 199_200, 1], ['2031-01-06', 'in_statement', 0, 41_500, 1]]);
  assert.deepEqual([seen.totals.paidTzs, seen.totals.inStatementTzs], [0, 240_700]);

  payout = { ok: false, reason: 'payout_account_not_verified' };
  no(await svc.markPayable({ id, actorId: 'maker' }), 'not_payable', 409, { reason: 'payout_account_not_verified' });
  const waiting = ok(await svc.listForOwner(s));
  assert.deepEqual([waiting.payoutReady, waiting.payoutBlockedBy, waiting.statements[0].status], [false, 'payout_account_not_verified', 'approved']);
  payout = { ok: true, destination: ACCOUNT };
  ok(await svc.markPayable({ id, actorId: 'maker' }));
  no(await svc.pay({ id, actorId: 'maker' }), 'payment_reference_required', 400);
  ok(await svc.pay({ id, actorId: 'maker', paymentReference: 'CRDB-77' }));
  assert.deepEqual(told, [[s.gymId, 'approved'], [s.gymId, 'paid']]);

  const mine = ok(await svc.getForOwner({ ...s, id }));
  assert.deepEqual(Object.keys(mine.statement).sort(), ['commissionTzs', 'finalNetTzs', 'id', 'onHold', 'paidAt', 'paidTo', 'paymentReference', 'periodEndDate', 'periodStartDate', 'refundedTzs', 'saleCount', 'soldTzs', 'status'], 'no staff, reasons or void requests');
  assert.deepEqual([mine.statement.paymentReference, mine.statement.paidTo], ['CRDB-77', { method: 'bank', provider: 'CRDB', accountLast4: '1234' }]);
  assert.deepEqual(Object.keys(mine.lines[0]).sort(), ['buyer', 'commissionPct', 'commissionTzs', 'id', 'kind', 'part', 'parts', 'payoutTzs', 'plan', 'priceTzs', 'refundedTzs', 'soldOn', 'soldTzs'], 'no payment or member id');
  assert.deepEqual(ok(await sales.month(month)).sales.map(x => x.payout), ['waiting', 'paid', 'paid']);
  const other = await setup();
  no(await svc.getForOwner({ owner: s.owner, gymId: other.gymId, id }), 'not_your_gym', 403);
  no(await svc.getForOwner({ ...other, id }), 'statement_not_found', 404);
});

test('GST-03 running it again pays nothing twice, and a statement sent on is left alone', async () => {
  const s = await setup();
  await sale(s.gymId, 50_000, '2031-01-07T10:00:00+03:00');
  const one = await week(s, W1);
  await sale(s.gymId, 15_000, '2031-01-08T10:00:00+03:00', { plan: 'daily' });
  const two = await week(s, W1);
  assert.equal(two.statement.id, one.statement.id);
  assert.deepEqual(figures(two.statement), [2, 65_000, 0, 11_050, 53_950]);
  ok(await svc.submit({ id: one.statement.id, actorId: 'maker' }));
  await sale(s.gymId, 30_000, '2031-01-09T10:00:00+03:00', { plan: 'daily' });
  assert.equal((await week(s, W1)).statement, null, 'left alone');
  const next = await week(s, W2);
  assert.deepEqual(figures(next.statement), [1, 30_000, 0, 5_100, 24_900], 'the late one goes on the next');
  assert.equal((await week(s, W1)).statement, null, 'an earlier week is closed once a later one exists');
  assert.equal((await db('GymPlanStatementLine').where({ gymId: s.gymId, voided: false })).length, 3);
  // A week that has not ended, a day that is no Monday, no day at all.
  clock = after9(W1);
  assert.equal((await svc.prepare({ periodStart: W2, actorId: 'maker' })).error, 'week_not_ended');
  assert.equal((await svc.prepare({ periodStart: '2031-01-07', actorId: 'maker' })).error, 'period_must_start_on_monday');
  no(await svc.prepare({ periodStart: 'jana', actorId: 'maker' }), 'invalid_field', 400, { field: 'periodStart' });
  no(await svc.prepare({}), 'actor_required', 403);
});

test('GST-04 a refund agreed after the gym was paid comes off the next statement; what is left over waits', async () => {
  const s = await setup();
  const big = await sale(s.gymId, 150_000, '2031-01-07T10:00:00+03:00', { plan: 'monthly' });
  const late = await sale(s.gymId, 50_000, '2031-01-08T10:00:00+03:00');
  await refund(late, 20_000); await refund(big, 150_000, 'requested');
  const w1 = await week(s, W1);
  assert.deepEqual(figures(w1.statement), [2, 200_000, 20_000, 30_600, 149_400], 'agreed before: already off. Only asked for: changes nothing');
  await payOut(w1.statement.id);

  await db('Refund').where({ paymentRequestId: big.id }).update({ status: 'approved' });
  await sale(s.gymId, 50_000, '2031-01-14T10:00:00+03:00');
  const w2 = await week(s, W2);
  assert.deepEqual([w2.statement, w2.carried.netTzs], [null, -83_000], '41,500 earned, 124,500 to give back');
  assert.equal((await db('GymPlanStatementLine').where({ gymId: s.gymId })).length, 2, 'nothing written: the debt is simply still there');
  await sale(s.gymId, 240_000, '2031-01-21T10:00:00+03:00', { plan: 'monthly' });
  const w3 = await week(s, W3);
  assert.deepEqual(w3.lines.map(lineOf), [['refund', 0, 150_000, -25_500, -124_500], ['sale', 50_000, 0, 8_500, 41_500], ['sale', 240_000, 0, 40_800, 199_200]]);
  assert.deepEqual(figures(w3.statement), [2, 290_000, 150_000, 23_800, 116_200]);
  await payOut(w3.statement.id);
  assert.equal((await week(s, W4)).statement, null);
  const [{ sum }] = await db('GymPlanStatementLine').where({ paymentRequestId: big.id, voided: false }).sum({ sum: 'payoutTzs' });
  assert.equal(Number(sum), 0, 'a fully refunded sale leaves the gym nothing');
});

test('GST-05 a pass longer than three months is paid month by month', async () => {
  const s = await setup();
  const long = await sale(s.gymId, 600_001, '2031-01-07T10:00:00+03:00', { pass: { name: 'Nusu mwaka', durationValue: 6, durationUnit: 'months' } });
  const w1 = await week(s, W1);
  assert.deepEqual(w1.lines.map(l => [l.part, l.parts, l.priceTzs, ...lineOf(l)]), [[1, 6, 600_001, 'sale', 100_000, 0, 17_000, 83_000]]);
  await payOut(w1.statement.id);
  for (const w of [W2, W3, W4]) assert.equal((await week(s, w)).statement, null, `${w}: the second month is not due`);
  const of = async () => ok(await sales.month({ ...s, query: { month: '2031-01' } })).sales[0];
  assert.deepEqual([(await of()).payout, (await of()).paidTzs, (await of()).parts], ['part_paid', 83_000, 6]);
  const feb = await week(s, '2031-02-03');
  assert.deepEqual(feb.lines.map(l => [l.part, ...lineOf(l)]), [[2, 'part', 100_000, 0, 17_000, 83_000]]);
  await payOut(feb.statement.id);
  // Half of it is refunded: the two months already paid give back their half, and each month still to come brings half as much.
  await refund(long, 300_001);
  const mar = await week(s, '2031-03-03');
  assert.deepEqual([mar.statement, mar.carried.netTzs], [null, -41_500], 'three months of 41,500 are due and 166,000 was paid');
  const end = await week(s, '2031-06-02');
  assert.deepEqual(end.lines.map(l => [l.part, l.kind, l.payoutTzs]), [[6, 'part', 249_000 - 166_000]]);
  await payOut(end.statement.id);
  assert.deepEqual([(await of()).payout, (await of()).paidTzs, (await of()).gymTzs], ['paid', 249_000, 249_000]);
});

test('GST-06 a void takes two people and frees its sales; an undone payment is taken back', async () => {
  const s = await setup();
  const a = await sale(s.gymId, 50_000, '2031-01-07T10:00:00+03:00');
  await sale(s.gymId, 50_000, '2031-01-08T10:00:00+03:00');
  const w1 = await week(s, W1); const { id } = w1.statement;
  ok(await svc.submit({ id, actorId: 'maker' }));
  ok(await svc.requestVoid({ id, actorId: 'maker', reason: 'wrong' }));
  no(await svc.approve({ id, actorId: 'checker' }), 'void_requested', 409);
  no(await svc.voidStatement({ id, actorId: 'maker' }), 'cannot_void_own_request', 403);
  ok(await svc.voidStatement({ id, actorId: 'checker' }));
  assert.deepEqual(ok(await svc.listForOwner(s)).statements, [], 'a voided one is not shown');
  assert.equal(ok(await svc.get(id)).lines.length, 2, 'staff still see what was on it');
  const again = await week(s, W1);
  assert.notEqual(again.statement.id, id);
  assert.deepEqual(figures(again.statement), [2, 100_000, 0, 17_000, 83_000]);
  await payOut(again.statement.id);

  await paymentRequests.updateByIdAsync(a.id, { status: 'rejected', decidedAt: '2031-01-15T10:00:00+03:00' });
  await sale(s.gymId, 150_000, '2031-01-16T10:00:00+03:00', { plan: 'monthly' });
  const w2 = await week(s, W2);
  assert.deepEqual(w2.lines.map(l => [l.soldOn, ...lineOf(l)]), [['2031-01-07', 'cancelled', -50_000, 0, -8_500, -41_500], ['2031-01-16', 'sale', 150_000, 0, 25_500, 124_500]]);
  assert.deepEqual(figures(w2.statement), [1, 100_000, 0, 17_000, 83_000]);
});

test('GST-07 the database itself refuses to change what was approved or paid, or to pay a sale twice', async () => {
  const s = await setup();
  await sale(s.gymId, 50_000, '2031-01-07T10:00:00+03:00');
  const { statement: { id }, lines: [line] } = await week(s, W1);
  const row = await db('GymPlanStatementLine').where({ id: line.id }).first();
  const st = () => db('GymPlanStatement').where({ id });
  const copy = (over = {}) => db('GymPlanStatementLine').insert({ ...row, plan: JSON.stringify(row.plan), id: randomUUID(), ...over });
  await assert.rejects(st().update({ finalNetTzs: 50_000 }), /gym_plan_statement_ck/);
  await assert.rejects(st().update({ status: 'paid' }), /not an allowed transition/);
  await assert.rejects(copy(), /more than its price|line_sale_unique/);
  ok(await svc.submit({ id, actorId: 'maker' }));
  await assert.rejects(st().update({ soldTzs: 60_000, finalNetTzs: 51_500 }), /amounts are frozen/);
  await assert.rejects(st().update({ status: 'approved', approvedBy: 'maker' }), /gym_plan_statement_ck/);
  await assert.rejects(st().update({ status: 'voided', voidReason: 'x', voidedBy: 'maker' }), /gym_plan_statement_ck/);
  await assert.rejects(copy({ paymentRequestId: uid('pay') }), /lines of a submitted statement are fixed/);
  await assert.rejects(db('GymPlanStatementLine').where({ id: line.id }).update({ payoutTzs: 1, soldTzs: 8_501 }), /only be voided/);
  await assert.rejects(db('GymPlanStatementLine').where({ id: line.id }).del(), /lines of a submitted statement are fixed/);
  await assert.rejects(st().del(), /only a draft/);
  ok(await svc.approve({ id, actorId: 'checker' })); ok(await svc.markPayable({ id, actorId: 'maker' })); ok(await svc.pay({ id, actorId: 'maker', paymentReference: 'x' }));
  await assert.rejects(st().update({ paymentReference: 'y' }), /is final/);
});

const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, set() { return this; }, setHeader() {}, json(b) { this.body = b; return this; } });
async function call(route, as, { params = {}, body = {}, query = {} } = {}) {
  const req = { method: route.method.toUpperCase(), headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params, body, query };
  const out = res();
  for (const g of guardList(route.onGuard)) { let passed = false; await g(req, out, () => { passed = true; }); if (!passed) return out; }
  await route.onRequest(req, out);
  return out;
}
const staff = (...aclPermissions) => ({ sub: uid('adm'), userType: 'admin', portalUser: true, aclPermissions });

test('GST-09 in the owner\'s book of money in and out: to come until the gym is paid, then money in, once', async () => {
  const s = await setup();
  const read = async (month) => { const m = ok(await book.month({ ...s, query: { month } })); return [m.in.plansPaid.totalTzs, m.in.plansPaid.count, m.in.totalTzs, m.appSales.gymToComeTzs]; };
  const first = await sale(s.gymId, 50_000, '2031-01-07T10:00:00+03:00');
  await sale(s.gymId, 600_000, '2031-01-08T10:00:00+03:00', { pass: { name: 'Nusu mwaka', durationValue: 6, durationUnit: 'months' } });
  await sale(s.gymId, 50_000, '2031-01-05T10:00:00+03:00'); // before the first day that counts
  await sale(s.gymId, 50_000, '2031-01-08T10:00:00+03:00', { provider: 'admin_manual' }); // paid at the desk: the gym has it
  assert.deepEqual(await read('2031-01'), [0, 0, 50_000, 539_500], '41,500 and 498,000');

  const w1 = await week(s, W1);
  assert.equal(w1.statement.finalNetTzs, 124_500, 'the long pass: one of its six months');
  assert.deepEqual(await read('2031-01'), [0, 0, 50_000, 539_500], 'a draft changes nothing');
  clock = new Date('2031-01-31T23:30:00+03:00');
  await payOut(w1.statement.id);
  assert.deepEqual(await read('2031-01'), [124_500, 1, 174_500, 415_000]);
  clock = new Date('2031-02-01T00:30:00+03:00');
  assert.deepEqual(await read('2031-02'), [0, 0, 0, 415_000], 'counted in the month it was paid; the rest is still to come');

  // A refund of a sale the gym was paid for comes off what is to come, and never changes a month that is over.
  await refund(first, 50_000);
  assert.deepEqual(await read('2031-02'), [0, 0, 0, 373_500]);
  assert.deepEqual((await read('2031-01')).slice(0, 2), [124_500, 1]);

  const other = await setup(); const undone = await sale(other.gymId, 50_000, '2031-01-07T10:00:00+03:00');
  await payOut((await week(other, W1)).statement.id);
  await db('PaymentRequest').where({ id: undone.id }).update({ status: 'cancelled' });
  assert.equal(ok(await book.month({ ...other, query: { month: '2031-01' } })).appSales.gymToComeTzs, -41_500, 'paid for a sale that was undone: the gym owes it');
  on = false;
  assert.equal('gymToComeTzs' in ok(await book.month({ ...other, query: { month: '2031-01' } })).appSales, false, 'off: as before');
});

test('GST-08 off until all of it is on; then each route for who it is meant for', async () => {
  const s = await setup(); const owner = { sub: s.owner.id, userType: 'gym_operator' };
  const all = Object.values(routes); assert.equal(all.length, 15);
  const off = out => assert.deepEqual([out.statusCode, out.body], [404, { error: 'feature_disabled' }]);
  clearEnv();
  for (const r of all) off(await call(r, null, { params: { gymId: s.gymId, id: 'x' } }));
  assert.equal(await gymPlanStatementDrafts.onJob(), undefined, 'the weekly job does nothing');
  process.env.GYM_PLAN_STATEMENTS = 'true';
  off(await call(routes.ownerPlanStatements, owner, { params: { gymId: s.gymId } }));
  process.env.GYM_PLAN_SALES = 'true';
  off(await call(routes.adminPrepareGymPlanStatements, staff('settlements_prepare')));
  process.env.GYM_PLAN_SALES_FROM = '2026-01-01';

  const scopes = {
    adminPrepareGymPlanStatements: ['settlements_prepare'], adminGymPlanStatements: ['payments'], adminGymPlanStatement: ['payments'],
    adminSubmitGymPlanStatement: ['settlements_prepare'], adminRejectGymPlanStatement: ['settlements_approve'], adminApproveGymPlanStatement: ['settlements_approve'],
    adminHoldGymPlanStatement: ['settlements_prepare'], adminReleaseGymPlanStatement: ['settlements_approve'], adminPayableGymPlanStatement: ['settlements_pay'], adminPayGymPlanStatement: ['settlements_pay'],
    adminVoidRequestGymPlanStatement: ['settlements_prepare', 'settlements_approve'], adminCancelVoidRequestGymPlanStatement: ['settlements_prepare', 'settlements_approve'], adminVoidGymPlanStatement: ['settlements_approve'],
  };
  const ALL = ['payments', 'settlements_prepare', 'settlements_approve', 'settlements_pay'];
  for (const [name, allowed] of Object.entries(scopes)) {
    const go = as => call(routes[name], as, { params: { id: 'none' }, body: { periodStart: '2099-01-05', reason: 'x', paymentReference: 'x' } });
    assert.equal((await go(null)).statusCode, 401, name);
    assert.equal((await go(owner)).statusCode, 403, name);
    for (const scope of ALL) assert.equal((await go(staff(scope))).statusCode === 403, !allowed.includes(scope), `${name} with ${scope}`);
  }
  for (const r of [routes.ownerPlanStatements, routes.ownerPlanStatement]) {
    const go = (as, gymId = s.gymId) => call(r, as, { params: { gymId, id: 'none' } });
    assert.equal((await go(null)).statusCode, 401);
    for (const as of [{ sub: uid('stf'), userType: 'gym_staff', aclPermissions: ['payments'] }, staff('payments'), { sub: uid('mem'), userType: 'member' }]) assert.equal((await go(as)).statusCode, 403, as.userType);
    assert.deepEqual((await go(owner, (await setup()).gymId)).body, { error: 'not_your_gym' });
  }
  const mine = await call(routes.ownerPlanStatements, owner, { params: { gymId: s.gymId } });
  assert.deepEqual([mine.statusCode, mine.body.statements, mine.body.payoutReady], [200, [], false]);

  // Whoever the body names, the person acting is the one signed in.
  await sale(s.gymId, 50_000, '2031-01-07T10:00:00+03:00'); const { statement: { id } } = await week(s, W1);
  const me = staff('settlements_prepare', 'settlements_approve');
  assert.equal((await call(routes.adminSubmitGymPlanStatement, me, { params: { id }, body: { actorId: 'someone', id: 'other' } })).body.statement.submittedBy, me.sub);
  const own = await call(routes.adminApproveGymPlanStatement, me, { params: { id }, body: { actorId: 'someone' } });
  assert.deepEqual([own.statusCode, own.body], [403, { error: 'cannot_approve_own_submission' }]);
  await db('AuditLog').where({ actor: me.sub }).del();
  on = false; no(await svc.list(), 'feature_disabled', 404); assert.equal(await svc.payoutsOf(['x']), null);
});
