// A gym owner's own book of money in and out (GYM_CASH_BOOK; docs/gym-cash-book.md). On the CI database: made-up gyms only,
// removed afterwards. The clock is fixed where a month or a day is counted.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { gyms, paymentRequests, subscriptions, users } from '../src/bootstrap/collections.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { createGymCashBookService } from '../src/services/gym-cash-book-service.mjs';
import { missingDays, monthRange, passesOnSale, readEntry } from '../src/shared/gym-cash-book.mjs';
import * as routes from '../functions/gym-cash-book.mjs';

const uid = p => `${p}_gcb_${randomUUID().slice(0, 8)}`;
const made = { gyms: [], users: [], subs: [], pays: [], purchases: [] };
const at = () => new Date().toISOString();
const NOW = '2027-01-15T09:00:00+03:00';
let clock = NOW; let customOn = true;
const svc = createGymCashBookService({ db, enabled: () => true, customPassesOn: () => customOn, now: () => new Date(clock) });
beforeEach(() => { process.env.GYM_CASH_BOOK = 'true'; clock = NOW; customOn = true; });
after(async () => {
  delete process.env.GYM_CASH_BOOK;
  await db('Invoice').whereIn('gymId', made.gyms).del();
  await db('GymPassPurchase').whereIn('id', made.purchases).del();
  for (const id of made.pays) await paymentRequests.removeAsync(p => p.id === id);
  for (const id of made.subs) await subscriptions.removeAsync(s => s.id === id);
  for (const id of made.users) await users.removeAsync(u => u.id === id);
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id);
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await db.destroy();
});

async function gym(extra = {}) {
  await gyms.ready; const id = uid('gym'); made.gyms.push(id);
  await gyms.insertAsync({ id, name: `Cash book ${id}`, tier: 'standard', status: 'active', location: 'Masaki', coordinates: { lat: -6.75, lng: 39.27 }, ratePerDay: 15000, ratePerWeek: 50000, ratePerMonth: 150000, homepageVisible: true, createdAt: at(), updatedAt: at(), ...extra });
  return id;
}
async function person(userType, extra = {}) {
  const id = uid('usr'); made.users.push(id);
  await users.insertAsync({ id, userType, displayName: `Made Up ${id}`, accountStatus: 'active', approvalStatus: 'approved', createdAt: at(), updatedAt: at(), ...extra });
  return users.findByIdAsync(id);
}
async function setup(extra) {
  const gymId = await gym(extra);
  const owner = await person('gym_operator', { gymIds: [gymId] });
  return { gymId, owner, actor: { sub: owner.id } };
}
const plan = async (gymId, name, priceTzs, status = 'active') => {
  const id = uid('pln');
  await db('GymPassPlan').insert({ id, gymId, name, category: 'individual', durationValue: 10, durationUnit: 'days', beneficiaryLimit: 1, priceTzs, status, createdBy: 'spec' });
  return id;
};
const ref = () => `ref-${randomUUID()}`;
const spend = { direction: 'out', category: 'electricity', amountTzs: 320000, onDate: '2027-01-10', method: 'mobile_money' };
const sold = (pass, extra = {}) => ({ direction: 'in', category: 'pass', onDate: '2027-01-10', method: 'cash', pass, ...extra });
const add = (s, body) => svc.add({ ...s, body: { clientRef: ref(), ...body } });
const ok = r => { assert.equal(r.error, undefined, JSON.stringify(r)); return r; };
const no = (r, error, status, extra = {}) => assert.deepEqual(r, { error, status, ...extra });

// ── pure rules ──────────────────────────────────────────────────────────────

test('GCB-01 months, missing days and the rate card, without a database', () => {
  const dec = monthRange('2026-12');
  assert.deepEqual([dec.from, dec.to, dec.previous, dec.start.toISOString(), dec.end.toISOString()], ['2026-12-01', '2027-01-01', '2026-11', '2026-11-30T21:00:00.000Z', '2026-12-31T21:00:00.000Z']);
  const span = { from: '2027-01-01', to: '2027-02-01', today: '2027-01-06' };
  assert.deepEqual(missingDays({ ...span, startedOn: '2027-01-03', known: ['2027-01-04'] }), ['2027-01-03', '2027-01-05']);
  assert.deepEqual(missingDays({ ...span, startedOn: null, known: [] }), [], 'a gym that never wrote anything is asked nothing');
  const own = [{ id: 'p1', name: 'Siku 10', priceTzs: 90000 }];
  assert.deepEqual(passesOnSale({ daily: 15000, weekly: 0, monthly: 150000 }, own).map(p => [p.kind, p.priceTzs]), [['daily', 15000], ['monthly', 150000], ['custom', 90000]]);
  assert.deepEqual(passesOnSale({ daily: 15000 }).map(p => p.kind), ['daily'], 'a gym with no passes of its own');
});

test('GCB-02 what may be written: every field is checked', () => {
  const opts = { direction: 'out', today: '2027-01-15' };
  const bad = (body, o = opts) => { const r = readEntry(body, o); return [r.error, r.field]; };
  assert.deepEqual(bad({ ...spend, category: 'pass' }), ['invalid_field', 'category'], 'a pass is never an expense');
  assert.deepEqual(bad({ ...spend, category: 'salaries' }, { ...opts, direction: 'in' }), ['invalid_field', 'category']);
  assert.deepEqual(bad({ ...spend, method: 'card' }), ['invalid_field', 'method']);
  for (const amountTzs of [0, -5, 10.5, '5000', null, 1_000_000_001]) assert.deepEqual(bad({ ...spend, amountTzs }), ['invalid_field', 'amountTzs'], String(amountTzs));
  for (const onDate of ['2027-01-16', '2027-02-30', '15/01/2027', '2019-12-31', undefined]) assert.deepEqual(bad({ ...spend, onDate }), ['invalid_field', 'onDate'], String(onDate));
  assert.deepEqual(bad({ ...spend, note: 'x'.repeat(201) }), ['invalid_field', 'note']);
  assert.deepEqual(bad({ ...spend, direction: 'up' }, { ...opts, direction: 'up' }), ['invalid_field', 'direction']);
  assert.equal(readEntry({ ...spend, note: '  LUKU \n ya Januari ' }, opts).fields.note, 'LUKU ya Januari');
});

// ── passes ──────────────────────────────────────────────────────────────────

test('GCB-03 a daily, weekly, monthly, custom or unlisted pass: name and price come from the rate card', async () => {
  const s = await setup(); const custom = await plan(s.gymId, 'Siku 10', 90000); await plan(s.gymId, 'Ya zamani', 1000, 'inactive');
  const offered = ok(await svc.month(s)).passes;
  assert.deepEqual(offered, [
    { kind: 'daily', planId: null, name: null, priceTzs: 15000 }, { kind: 'weekly', planId: null, name: null, priceTzs: 50000 },
    { kind: 'monthly', planId: null, name: null, priceTzs: 150000 }, { kind: 'custom', planId: custom, name: 'Siku 10', priceTzs: 90000 }]);
  const pass = async (p, extra) => { const e = ok(await add(s, sold(p, extra))).entry; return [e.amountTzs, e.pass.kind, e.pass.name, e.pass.unitPriceTzs, e.pass.quantity]; };
  assert.deepEqual(await pass({ kind: 'daily', quantity: 3 }), [45000, 'daily', null, 15000, 3]);
  assert.deepEqual(await pass({ kind: 'weekly' }), [50000, 'weekly', null, 50000, 1]);
  assert.deepEqual(await pass({ kind: 'monthly', quantity: 2 }, { amountTzs: 280000 }), [280000, 'monthly', null, 150000, 2], 'a discount: what was really paid');
  assert.deepEqual(await pass({ kind: 'custom', planId: custom, quantity: 2, name: 'Jina la uongo', unitPriceTzs: 1 }), [180000, 'custom', 'Siku 10', 90000, 2], 'never the price the app sends');
  assert.deepEqual(await pass({ kind: 'other', name: 'Pass ya wanafunzi' }, { amountTzs: 30000 }), [30000, 'other', 'Pass ya wanafunzi', null, 1]);
  const month = ok(await svc.month(s));
  assert.deepEqual(month.in.recorded, [{ category: 'pass', totalTzs: 585000, count: 5 }]);
});

test('GCB-04 a pass the gym does not sell is refused, and so is another gym\'s', async () => {
  const s = await setup({ ratePerWeek: 0 }); const other = await setup(); const theirs = await plan(other.gymId, 'Yao', 70000); const stopped = await plan(s.gymId, 'Imesimama', 60000, 'inactive');
  for (const p of [{ kind: 'weekly' }, { kind: 'custom', planId: theirs }, { kind: 'custom', planId: stopped }, { kind: 'custom' }]) no(await add(s, sold(p)), 'plan_not_offered', 409);
  customOn = false;
  no(await add(other, sold({ kind: 'custom', planId: theirs })), 'plan_not_offered', 409);
  customOn = true;
  no(await add(s, sold({ kind: 'yearly' })), 'invalid_field', 400, { field: 'pass' });
  no(await add(s, sold(undefined)), 'invalid_field', 400, { field: 'pass' });
  no(await add(s, sold({ kind: 'daily', quantity: 0 })), 'invalid_field', 400, { field: 'pass.quantity', max: 1000 });
  no(await add(s, sold({ kind: 'other', name: 'x' }, { amountTzs: 5000 })), 'invalid_field', 400, { field: 'pass.name' });
  no(await add(s, sold({ kind: 'other', name: 'Bila bei' })), 'invalid_field', 400, { field: 'amountTzs', max: 1_000_000_000 });
});

test('GCB-04b a gym that sells only its own passes is not offered day, week and month', async () => {
  const s = await setup({ ownPassesOnly: true }); const own = await plan(s.gymId, 'Siku 10', 90000);
  const before = process.env.GYM_CUSTOM_PASSES; process.env.GYM_CUSTOM_PASSES = 'true';
  try {
    assert.deepEqual(ok(await svc.month(s)).passes.map(p => p.planId), [own]);
    no(await add(s, sold({ kind: 'daily' })), 'plan_not_offered', 409);
  } finally { if (before === undefined) delete process.env.GYM_CUSTOM_PASSES; else process.env.GYM_CUSTOM_PASSES = before; }
});

test('GCB-05 correcting a sale keeps the price of that day, also after the rate card changed or the pass stopped', async () => {
  const s = await setup(); const custom = await plan(s.gymId, 'Siku 10', 90000);
  const daily = ok(await add(s, sold({ kind: 'daily', quantity: 3 }))).entry; const mine = ok(await add(s, sold({ kind: 'custom', planId: custom }))).entry;
  clock = '2027-01-15T10:00:00+03:00';
  await db('Gym').where({ id: s.gymId }).update({ ratePerDay: 20000 }); await db('GymPassPlan').where({ id: custom }).update({ status: 'inactive', priceTzs: 99000 });
  const fixed = ok(await svc.correct({ ...s, id: daily.id, body: sold({ kind: 'daily', quantity: 2 }) })).entry;
  assert.deepEqual([fixed.amountTzs, fixed.pass.unitPriceTzs, fixed.changed], [30000, 15000, true]);
  assert.equal(ok(await svc.correct({ ...s, id: mine.id, body: sold({ kind: 'custom', planId: custom, quantity: 2 }) })).entry.amountTzs, 180000);
  assert.equal(ok(await add(s, sold({ kind: 'daily' }))).entry.amountTzs, 20000, 'a new sale takes the new price');
  const drinks = ok(await svc.correct({ ...s, id: daily.id, body: { category: 'drinks', amountTzs: 8000, onDate: '2027-01-11', method: 'cash' } })).entry;
  assert.deepEqual([drinks.category, drinks.pass, drinks.onDate], ['drinks', null, '2027-01-11']);
});

// ── the month ───────────────────────────────────────────────────────────────

async function desk(gymId, amountTzs, decidedAt, over = {}, subOver = {}) {
  const m = await person('member'); const subId = uid('sub'); const payId = uid('pay'); made.subs.push(subId); made.pays.push(payId);
  await subscriptions.insertAsync({ id: subId, memberId: m.id, type: 'direct_sub', status: 'active', homeGymId: gymId, startedAt: decidedAt, cycleStartedAt: decidedAt, renewsAt: '2027-03-01T00:00:00Z', expiresAt: '2027-03-01T00:00:00Z', createdAt: at(), ...subOver });
  await paymentRequests.insertAsync({ id: payId, memberId: m.id, subscriptionId: subId, tier: 'basic', amountTzs, status: 'approved', provider: 'admin_manual', requestedAt: decidedAt, decidedAt, ...over });
}
const invoice = (gymId, amount, status, paidAt = null) => db('Invoice').insert({ id: uid('inv'), gymId, gymName: 'Made up', amount, status, paidAt, createdBy: 'spec' });

test('GCB-06 what FitFlex knows fills itself in; app sales and unpaid money are shown but never counted', async () => {
  const s = await setup(); const other = await setup();
  await invoice(s.gymId, 1_240_000, 'paid', '2027-01-05T10:00:00+03:00');
  await invoice(s.gymId, 777, 'paid', '2026-12-31T23:59:00+03:00'); // the month before, in EAT
  await invoice(s.gymId, 300_000, 'unpaid');
  await desk(s.gymId, 150_000, '2027-01-01T00:30:00+03:00'); // 31 December in UTC
  await desk(s.gymId, 50_000, '2027-01-12T10:00:00+03:00', { status: 'rejected' });
  await desk(other.gymId, 88_000, '2027-01-12T10:00:00+03:00');
  await desk(s.gymId, 60_000, '2027-01-12T10:00:00+03:00', { provider: 'admin_approved' }); // bought in the app
  await desk(s.gymId, 40_000, '2027-01-12T10:00:00+03:00', { provider: 'admin_approved' }, { type: 'platform_pass' }); // a FitFlex Pass is not the gym's sale
  // A custom pass: one payment, whoever it covers, found through its purchase.
  const purchaseId = uid('gpp'); made.purchases.push(purchaseId);
  await db('GymPassPurchase').insert({ id: purchaseId, gymId: s.gymId, purchaserId: 'x', status: 'active', snapshot: '{}' });
  await desk(s.gymId, 90_000, '2027-01-13T10:00:00+03:00', { provider: 'admin_approved', passPurchaseId: purchaseId });
  ok(await add(s, { direction: 'in', category: 'drinks', amountTzs: 18_000, onDate: '2027-01-14', method: 'cash' }));
  ok(await add(s, spend)); ok(await add(s, { ...spend, category: 'rent', amountTzs: 1_200_000 })); ok(await add(s, { ...spend, onDate: '2026-12-20', amountTzs: 500 }));

  const m = ok(await svc.month(s));
  assert.deepEqual(m.in, { totalTzs: 1_408_000, fitflexPaidTzs: 1_240_000, desk: { totalTzs: 150_000, count: 1 }, recorded: [{ category: 'drinks', totalTzs: 18_000, count: 1 }] });
  assert.deepEqual(m.out, { totalTzs: 1_520_000, recorded: [{ category: 'rent', totalTzs: 1_200_000, count: 1 }, { category: 'electricity', totalTzs: 320_000, count: 1 }] });
  assert.deepEqual([m.leftTzs, m.waitingTzs, m.appSales], [-112_000, 300_000, { count: 2, paidByMembersTzs: 150_000 }]);
  assert.deepEqual(m.previous, { month: '2026-12', inTzs: 777, outTzs: 500 });
  assert.deepEqual(m.entries.map(e => e.onDate), ['2027-01-14', '2027-01-10', '2027-01-10']);
  const dec = ok(await svc.month({ ...s, query: { month: '2026-12' } }));
  assert.deepEqual([dec.month, dec.in.fitflexPaidTzs, dec.out.totalTzs], ['2026-12', 777, 500]);
  for (const month of ['2027-02', '2027-13', '2019-12', 'x']) no(await svc.month({ ...s, query: { month } }), 'invalid_field', 400, { field: 'month' });
});

test('GCB-07 a live statement waits while it is approved and counts once it is paid; a shadow one never does', async () => {
  const s = await setup(); const undo = Symbol('undo');
  // A paid statement can never be deleted, so this one is never committed.
  await db.transaction(async (trx) => {
    const book = createGymCashBookService({ db: trx, enabled: () => true, now: () => new Date(clock) });
    const read = async () => { const m = ok(await book.month(s)); return [m.in.fitflexPaidTzs, m.waitingTzs]; };
    const make = async (mode, period, tzs) => {
      const runId = uid('run'); const id = uid('gs'); const [periodStartDate, periodEndDate] = period;
      await trx('SettlementRun').insert({ id: runId, mode, periodStartDate, periodEndDate, status: 'draft', engineVersion: 'settlement-engine/1', createdBy: 'system' });
      await trx('GymSettlement').insert({ id, runId, mode, gymId: s.gymId, periodStartDate, periodEndDate, preliminaryTzs: tzs, finalNetTzs: tzs });
      return patch => trx('GymSettlement').where({ id }).update(patch);
    };
    const live = await make('live', ['2021-03-01', '2021-04-01'], 30_000);
    const shadow = await make('shadow', ['2021-03-01', '2021-04-01'], 999_999);
    for (const move of [live, shadow]) await move({ status: 'submitted', submittedBy: 'maker', submittedAt: new Date() });
    assert.deepEqual(await read(), [0, 0], 'not checked yet, so not promised');
    for (const move of [live, shadow]) await move({ status: 'approved', approvedBy: 'checker', approvedAt: new Date() });
    assert.deepEqual(await read(), [0, 30_000]);
    await live({ status: 'payable', payableAt: new Date(), destinationSnapshot: JSON.stringify({ kind: 'verified_account', accountLast4: '5678', accountId: 'acc-1' }) });
    assert.deepEqual(await read(), [0, 30_000]);
    await live({ status: 'paid', paidBy: 'payer', paidAt: new Date('2027-01-08T10:00:00+03:00'), paymentReference: 'made-up' });
    assert.deepEqual(await read(), [30_000, 0]);
    throw undo;
  }).catch((err) => { if (err !== undo) throw err; });
});

test('GCB-08 missing days start when the book does, end yesterday, and can be answered "none"', async () => {
  const s = await setup();
  assert.deepEqual(ok(await svc.month(s)).missingDays, []);
  clock = '2027-01-11T22:30:00+03:00';
  ok(await add(s, { ...spend, onDate: '2026-12-02' })); // an old bill does not make every day since then missing
  clock = NOW;
  ok(await add(s, { direction: 'in', category: 'parking', amountTzs: 4000, onDate: '2027-01-12', method: 'cash' }));
  assert.deepEqual(ok(await svc.month(s)).missingDays, ['2027-01-11', '2027-01-13', '2027-01-14']);
  assert.deepEqual(ok(await svc.noneDay({ ...s, date: '2027-01-13', none: true })), { date: '2027-01-13', none: true });
  ok(await svc.noneDay({ ...s, date: '2027-01-13', none: true }));
  assert.deepEqual(ok(await svc.month(s)).missingDays, ['2027-01-11', '2027-01-14']);
  ok(await svc.noneDay({ ...s, date: '2027-01-13', none: false }));
  assert.equal(ok(await svc.month(s)).missingDays.length, 3);
  assert.deepEqual(ok(await svc.month({ ...s, query: { month: '2026-12' } })).missingDays, []);
  for (const date of ['2027-01-16', 'jana']) no(await svc.noneDay({ ...s, date, none: true }), 'invalid_field', 400, { field: 'date' });
});

// ── entries ─────────────────────────────────────────────────────────────────

test('GCB-09 the same tap twice is one entry, also at the same moment', async () => {
  const s = await setup(); const clientRef = ref();
  const both = await Promise.all([add(s, { ...spend, clientRef }), add(s, { ...spend, clientRef })]);
  assert.equal(both[0].entry.id, both[1].entry.id);
  assert.deepEqual(both.map(b => b.already).sort(), [false, true]);
  assert.equal(ok(await svc.month(s)).out.totalTzs, 320_000);
  no(await add(s, { ...spend, clientRef: 'short' }), 'invalid_field', 400, { field: 'clientRef' });
  const other = await setup();
  assert.equal(ok(await add(other, { ...spend, clientRef })).already, false, 'another gym\'s reference is its own');
});

test('GCB-10 a correction and a removal keep what was there before', async () => {
  const s = await setup(); const e = ok(await add(s, { ...spend, note: 'LUKU' })).entry;
  assert.deepEqual(ok(await svc.correct({ ...s, id: e.id, body: { ...spend, note: 'LUKU' } })).entry.changed, false, 'nothing changed, nothing kept');
  clock = '2027-01-15T10:00:00+03:00';
  ok(await svc.correct({ ...s, id: e.id, body: { ...spend, amountTzs: 230_000, note: '' } }));
  clock = '2027-01-15T11:00:00+03:00';
  ok(await svc.remove({ ...s, id: e.id }));
  const h = ok(await svc.history({ ...s, id: e.id }));
  assert.deepEqual(h.changes.map(c => [c.action, c.before?.amountTzs ?? null, c.after?.amountTzs ?? null]), [['removed', 230_000, null], ['corrected', 320_000, 230_000], ['added', null, 320_000]]);
  assert.deepEqual([h.changes[1].before.note, h.changes[1].after.note, h.changes[0].by], ['LUKU', null, s.owner.displayName]);
  const m = ok(await svc.month(s));
  assert.deepEqual([m.out.totalTzs, m.entries.length, m.removed.map(r => r.id)], [0, 0, [e.id]]);
  no(await svc.remove({ ...s, id: e.id }), 'entry_not_found', 404);
  no(await svc.correct({ ...s, id: e.id, body: spend }), 'entry_not_found', 404);
  assert.equal(await db('AuditLog').where({ target: s.gymId }).first('id'), undefined, 'not in the log FitFlex staff read');
});

// ── who ─────────────────────────────────────────────────────────────────────

const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, set() { return this; }, setHeader() {}, json(b) { this.body = b; return this; } });
async function call(route, as, { params = {}, body = {}, query = {} } = {}) {
  const req = { method: route.method.toUpperCase(), headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params, body, query };
  const out = res();
  for (const g of guardList(route.onGuard)) { let passed = false; await g(req, out, () => { passed = true; }); if (!passed) return out; }
  await route.onRequest(req, out);
  return out;
}

test('GCB-11 off: no route exists. On: the gym\'s own owner only, never staff, an admin or another gym\'s owner', async () => {
  const s = await setup(); const other = await setup(); const e = ok(await add(s, spend)).entry;
  const owner = { sub: s.owner.id, userType: 'gym_operator' };
  const all = Object.values(routes); const params = { gymId: s.gymId, id: e.id, date: '2026-01-02' };
  assert.equal(all.length, 7);
  delete process.env.GYM_CASH_BOOK;
  for (const r of all) { const out = await call(r, owner, { params }); assert.deepEqual([out.statusCode, out.body], [404, { error: 'feature_disabled' }], r.path); }
  process.env.GYM_CASH_BOOK = 'true';
  const staff = await person('gym_staff', { gymIds: [s.gymId], aclPermissions: ['payments', 'members', 'gyms'] });
  const outsiders = [{ sub: staff.id, userType: 'gym_staff', aclPermissions: ['payments', 'members', 'gyms'] }, { sub: uid('adm'), userType: 'admin', portalUser: true, aclPermissions: ['gyms', 'payments'] }, { sub: uid('mem'), userType: 'member' }];
  for (const r of all) {
    assert.equal((await call(r, null, { params })).statusCode, 401, r.path);
    for (const as of outsiders) assert.equal((await call(r, as, { params })).statusCode, 403, `${r.path} ${as.userType}`);
    const theirs = await call(r, { sub: other.owner.id, userType: 'gym_operator' }, { params, body: { clientRef: ref(), ...spend } });
    assert.deepEqual([theirs.statusCode, theirs.body], [403, { error: 'not_your_gym' }], r.path);
    // Their own gym in the path does not open this gym's entry.
    if (r.path.includes(':id')) assert.equal((await call(r, { sub: other.owner.id, userType: 'gym_operator' }, { params: { gymId: other.gymId, id: e.id }, body: spend })).statusCode, 404, r.path);
  }
  assert.equal((await db('GymCashEntry').where({ id: e.id }).first()).amountTzs, 320_000);
  const day = '2026-01-02'; const body = { clientRef: ref(), ...spend, onDate: day };
  const added = await call(routes.ownerCashBookAdd, owner, { params, body });
  assert.deepEqual([added.statusCode, added.body.entry.onDate, added.body.already], [200, day, false]);
  const month = await call(routes.ownerCashBook, owner, { params, query: { month: '2026-01' } });
  assert.deepEqual([month.statusCode, month.body.out.totalTzs, month.body.gym.id], [200, 320_000, s.gymId]);
  assert.equal((await call(routes.ownerCashBookNoneDay, owner, { params })).body.none, true);
  assert.equal((await call(routes.ownerCashBookRemove, owner, { params: { ...params, id: added.body.entry.id } })).body.ok, true);
  assert.deepEqual((await call(routes.ownerCashBookAdd, owner, { params, body: { ...body, clientRef: ref(), amountTzs: 1.5 } })).body, { error: 'invalid_field', field: 'amountTzs', max: 1_000_000_000 });
});
