// A gym owner's own book of money in and out (GYM_CASH_BOOK; docs/gym-cash-book.md). On the CI database: made-up gyms only,
// removed afterwards. The clock is fixed where a month or a day is counted.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { gyms, paymentRequests, subscriptions, users } from '../src/bootstrap/collections.mjs';
import { invitationService, memberManagement } from '../src/bootstrap/services.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { createGymCashBookService } from '../src/services/gym-cash-book-service.mjs';
import { createGymPassSaleService } from '../src/services/gym-pass-sale-service.mjs';
import { missingDays, monthRange, passesOnSale, readBuyer, readEntry } from '../src/shared/gym-cash-book.mjs';
import * as routes from '../functions/gym-cash-book.mjs';

const uid = p => `${p}_gcb_${randomUUID().slice(0, 8)}`;
const made = { gyms: [], users: [], subs: [], pays: [], purchases: [] };
const at = () => new Date().toISOString();
const NOW = '2027-01-15T09:00:00+03:00';
let clock = NOW; let customOn = true; let invitesOn = false; let activated = [];
const passSales = createGymPassSaleService({
  db, registerMember: memberManagement.registerMember, invitations: invitationService, invitesOn: () => invitesOn, onMembershipActivated: async sub => { activated.push(sub.memberId); },
});
const svc = createGymCashBookService({ db, passSales, enabled: () => true, customPassesOn: () => customOn, now: () => new Date(clock) });
beforeEach(() => { process.env.GYM_CASH_BOOK = 'true'; clock = NOW; customOn = true; invitesOn = false; activated = []; });
after(async () => {
  delete process.env.GYM_CASH_BOOK;
  await db('Invoice').whereIn('gymId', made.gyms).del();
  await db('GymPassPurchase').whereIn('id', made.purchases).del();
  await db('Invitation').whereIn('gymId', made.gyms).del();
  await db('OrgLookupLog').whereIn('orgId', made.gyms).del();
  const sold = await db('GymCashEntry as e').join('PaymentRequest as p', 'p.id', 'e.paymentRequestId').whereIn('e.gymId', made.gyms).select('p.id', 'p.memberId');
  await db('PaymentRequest').whereIn('id', sold.map(p => p.id)).del();
  await db('Checkin').whereIn('gymId', made.gyms).del();
  await db('Subscription').whereIn('homeGymId', made.gyms).del();
  made.users.push(...sold.map(p => p.memberId));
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
const plan = async (gymId, name, priceTzs, status = 'active', over = {}) => {
  const id = uid('pln');
  await db('GymPassPlan').insert({ id, gymId, name, category: 'individual', durationValue: 10, durationUnit: 'days', beneficiaryLimit: 1, priceTzs, status, createdBy: 'spec', ...over });
  return id;
};
const ref = () => `ref-${randomUUID()}`;
const spend = { direction: 'out', category: 'electricity', amountTzs: 320000, onDate: '2027-01-10', method: 'mobile_money' };
const phone = () => `+2557${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const someone = (extra = {}) => ({ name: 'Asha Mfano', phone: phone(), ...extra });
const sold = (pass, extra = {}) => ({ direction: 'in', category: 'pass', onDate: '2027-01-10', method: 'cash', pass, member: someone(), ...extra });
const membership = async id => { const s = await db('Subscription').where({ memberId: id }).orderBy('startedAt', 'desc'); return s.map(x => [x.status, new Date(x.expiresAt).toISOString().slice(0, 10)]); };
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

test('GCB-03 a daily, weekly, monthly, custom or unlisted pass: name, price and length come from the rate card', async () => {
  const s = await setup(); const custom = await plan(s.gymId, 'Siku 10', 90000); await plan(s.gymId, 'Ya zamani', 1000, 'inactive');
  const family = await plan(s.gymId, 'Familia', 200000, 'active', { category: 'group', beneficiaryLimit: 4, durationValue: 2, durationUnit: 'weeks' });
  const standard = (kind, priceTzs, durationUnit) => ({ kind, planId: null, name: null, priceTzs, durationValue: 1, durationUnit, people: 1 });
  assert.deepEqual(ok(await svc.month(s)).passes, [standard('daily', 15000, 'days'), standard('weekly', 50000, 'weeks'), standard('monthly', 150000, 'months'),
    { kind: 'custom', planId: custom, name: 'Siku 10', priceTzs: 90000, durationValue: 10, durationUnit: 'days', people: 1 },
    { kind: 'custom', planId: family, name: 'Familia', priceTzs: 200000, durationValue: 2, durationUnit: 'weeks', people: 4 }]);
  const pass = async (p, extra) => { const r = ok(await add(s, sold(p, extra))); return [r.entry.amountTzs, r.entry.pass.kind, r.entry.pass.name, r.entry.pass.unitPriceTzs, r.membershipEndsAt.slice(0, 10)]; };
  assert.deepEqual(await pass({ kind: 'daily' }), [15000, 'daily', null, 15000, '2027-01-11']);
  assert.deepEqual(await pass({ kind: 'weekly' }), [50000, 'weekly', null, 50000, '2027-01-17']);
  assert.deepEqual(await pass({ kind: 'monthly' }, { amountTzs: 140000 }), [140000, 'monthly', null, 150000, '2027-02-10'], 'a discount: what was really paid');
  assert.deepEqual(await pass({ kind: 'custom', planId: custom, name: 'Jina la uongo', unitPriceTzs: 1, durationValue: 700 }), [90000, 'custom', 'Siku 10', 90000, '2027-01-20'], 'never the price or the length the app sends');
  assert.deepEqual(await pass({ kind: 'other', name: 'Pass ya wanafunzi', durationValue: 3, durationUnit: 'weeks' }, { amountTzs: 30000 }), [30000, 'other', 'Pass ya wanafunzi', null, '2027-01-31']);
  const month = ok(await svc.month(s));
  assert.deepEqual([month.in.recorded, month.in.desk, month.in.totalTzs], [[{ category: 'pass', totalTzs: 325000, count: 5 }], { totalTzs: 0, count: 0 }, 325000], 'counted once: here, not again as a desk payment');
});

test('GCB-04 a pass the gym does not sell is refused, and so is another gym\'s', async () => {
  const s = await setup({ ratePerWeek: 0 }); const other = await setup(); const theirs = await plan(other.gymId, 'Yao', 70000); const stopped = await plan(s.gymId, 'Imesimama', 60000, 'inactive');
  for (const p of [{ kind: 'weekly' }, { kind: 'custom', planId: theirs }, { kind: 'custom', planId: stopped }, { kind: 'custom' }]) no(await add(s, sold(p)), 'plan_not_offered', 409);
  customOn = false;
  no(await add(other, sold({ kind: 'custom', planId: theirs })), 'plan_not_offered', 409);
  customOn = true;
  no(await add(s, sold({ kind: 'yearly' })), 'invalid_field', 400, { field: 'pass' });
  no(await add(s, sold(undefined)), 'invalid_field', 400, { field: 'pass' });
  const loose = { kind: 'other', name: 'Ya wanafunzi', durationValue: 2, durationUnit: 'weeks' };
  no(await add(s, sold({ ...loose, name: 'x' }, { amountTzs: 5000 })), 'invalid_field', 400, { field: 'pass.name' });
  no(await add(s, sold({ ...loose, durationUnit: 'years' }, { amountTzs: 5000 })), 'invalid_field', 400, { field: 'pass.durationUnit' });
  no(await add(s, sold({ ...loose, durationValue: 105 }, { amountTzs: 5000 })), 'invalid_field', 400, { field: 'pass.durationValue', max: 104 });
  no(await add(s, sold(loose)), 'invalid_field', 400, { field: 'amountTzs', max: 1_000_000_000 });
});

test('GCB-04b a gym that sells only its own passes is not offered day, week and month', async () => {
  const s = await setup({ ownPassesOnly: true }); const own = await plan(s.gymId, 'Siku 10', 90000);
  const before = process.env.GYM_CUSTOM_PASSES; process.env.GYM_CUSTOM_PASSES = 'true';
  try {
    assert.deepEqual(ok(await svc.month(s)).passes.map(p => p.planId), [own]);
    no(await add(s, sold({ kind: 'daily' })), 'plan_not_offered', 409);
  } finally { if (before === undefined) delete process.env.GYM_CUSTOM_PASSES; else process.env.GYM_CUSTOM_PASSES = before; }
});

test('GCB-05 correcting a sale changes what was paid, on the payment too, and never the pass, the member or the day', async () => {
  const s = await setup(); const e = ok(await add(s, sold({ kind: 'weekly' }))).entry;
  clock = '2027-01-15T10:00:00+03:00';
  await db('Gym').where({ id: s.gymId }).update({ ratePerWeek: 70000 });
  const fixed = ok(await svc.correct({ ...s, id: e.id, body: { amountTzs: 45000, method: 'bank', note: 'Punguzo', category: 'drinks', onDate: '2027-01-02', pass: { kind: 'monthly' }, member: someone() } })).entry;
  assert.deepEqual([fixed.amountTzs, fixed.method, fixed.note, fixed.category, fixed.onDate, fixed.pass, fixed.member, fixed.changed], [45000, 'bank', 'Punguzo', 'pass', '2027-01-10', e.pass, e.member, true]);
  const pay = await db('PaymentRequest').where({ memberId: e.member.id }).first();
  assert.deepEqual([pay.amountTzs, pay.status, pay.provider], [45000, 'approved', 'admin_manual']);
  const drink = ok(await add(s, { direction: 'in', category: 'drinks', amountTzs: 8000, onDate: '2027-01-11', method: 'cash' })).entry;
  no(await svc.correct({ ...s, id: drink.id, body: sold({ kind: 'daily' }) }), 'invalid_field', 400, { field: 'category' });
});

// ── who a pass is sold to ───────────────────────────────────────────────────

test('GCB-12 a pass is never sold to nobody', async () => {
  const s = await setup(); const pass = { kind: 'daily' };
  for (const member of [undefined, null, 'Asha', { id: '' }]) no(await add(s, sold(pass, { member })), 'invalid_field', 400, { field: 'member' });
  no(await add(s, sold(pass, { member: { phone: phone() } })), 'invalid_field', 400, { field: 'member.name' });
  for (const contact of [{}, { phone: '12' }, { email: 'asha' }, { phone: phone(), email: 'a@example.com' }]) no(await add(s, sold(pass, { member: { name: 'Asha', ...contact } })), 'invalid_field', 400, { field: 'member.contact' });
  assert.deepEqual(readBuyer({ name: ' Asha  Mfano ', phone: '0712 345 678' }).buyer, { name: 'Asha Mfano', phone: '+255712345678' });
  const stranger = await person('member'); const other = await setup(); const theirs = ok(await add(other, sold(pass))).entry.member.id;
  for (const id of [stranger.id, theirs, s.owner.id, 'usr_none']) no(await add(s, sold(pass, { member: { id } })), 'not_your_member', 403);
  assert.equal(ok(await svc.month(s)).entries.length, 0);
});

test('GCB-13 someone new becomes a member who can scan, with one payment, however often it is sent', async () => {
  const s = await setup(); const body = { clientRef: ref(), ...sold({ kind: 'weekly' }, { onDate: '2027-01-15' }) };
  const all = await Promise.all([1, 2].map(() => svc.add({ ...s, body }))); all.push(await svc.add({ ...s, body }));
  assert.deepEqual([new Set(all.map(r => ok(r).entry.id)).size, all.filter(r => !r.already).length], [1, 1]);
  const { member } = all[0].entry;
  assert.deepEqual([member.name, member.state], ['Asha Mfano', 'member']);
  assert.deepEqual(await membership(member.id), [['active', '2027-01-22']]);
  assert.equal((await db('PaymentRequest').where({ memberId: member.id })).length, 1);
  assert.deepEqual(activated, [member.id], 'reminders and welcome messages start as for any member');
  const list = await memberManagement.listMembers({ owner: s.owner, query: { search: 'asha' } });
  assert.deepEqual(list.members.map(m => [m.id, m.memberType, m.phone]), [[member.id, 'direct', body.member.phone]]);
  no(await add(s, sold({ kind: 'daily' }, { member: { name: 'Asha tena', phone: body.member.phone } })), 'already_a_member', 409);
});

test('GCB-14 a member\'s days are never lost: a pass sold early is added to the end', async () => {
  const s = await setup(); const id = ok(await add(s, sold({ kind: 'monthly' }))).entry.member.id;
  const sell = (pass, extra = {}) => add(s, sold(pass, { member: { id }, onDate: '2027-01-15', ...extra }));
  ok(await sell({ kind: 'weekly' }));
  assert.deepEqual(await membership(id), [['active', '2027-02-17']]);
  clock = '2027-03-10T09:00:00+03:00'; // ended weeks ago: it starts again on the day it was sold
  ok(await sell({ kind: 'daily' }, { onDate: '2027-03-10' }));
  assert.deepEqual(await membership(id), [['active', '2027-03-11']]);
  await db('User').where({ id }).update({ accountStatus: 'suspended' });
  no(await sell({ kind: 'daily' }, { onDate: '2027-03-10' }), 'member_suspended', 409);
});

test('GCB-14b a pass bought in the app is not touched: the new one waits for it to end', async () => {
  const s = await setup(); const m = await person('member'); const purchaseId = uid('gpp'); made.purchases.push(purchaseId);
  await db('GymPassPurchase').insert({ id: purchaseId, gymId: s.gymId, purchaserId: m.id, status: 'active', snapshot: '{}' });
  const own = { id: uid('sub'), memberId: m.id, type: 'direct_sub', status: 'active', homeGymId: s.gymId, startedAt: '2027-01-05T00:00:00Z', cycleStartedAt: '2027-01-05T00:00:00Z', renewsAt: '2027-01-25T00:00:00Z', expiresAt: '2027-01-25T00:00:00Z', createdAt: at(), passPurchaseId: purchaseId };
  await db('Subscription').insert(own);
  ok(await add(s, sold({ kind: 'weekly' }, { member: { id: m.id } })));
  assert.deepEqual(await membership(m.id), [['scheduled', '2027-02-01'], ['active', '2027-01-25']]);
  assert.deepEqual(activated, [], 'not started yet');
});

test('GCB-15 removing a sale takes back what it did, unless the membership changed since', async () => {
  const s = await setup(); const sell = (member, pass) => add(s, sold(pass, { member, onDate: '2027-01-15' }));
  const first = ok(await sell(someone(), { kind: 'weekly' })).entry; const id = first.member.id;
  const second = ok(await sell({ id }, { kind: 'monthly' })).entry;
  assert.deepEqual(await membership(id), [['active', '2027-02-22']]);
  assert.equal(ok(await svc.remove({ ...s, id: second.id })).membership, 'restored');
  assert.deepEqual(await membership(id), [['active', '2027-01-22']]);
  assert.equal(ok(await svc.remove({ ...s, id: first.id })).membership, 'ended');
  assert.deepEqual(await membership(id), [], 'no visit, so nothing is left of it');
  assert.deepEqual((await db('PaymentRequest').where({ memberId: id })).map(p => p.status), ['cancelled', 'cancelled']);
  const m = ok(await svc.month(s));
  assert.deepEqual([m.in.totalTzs, m.entries.length, m.removed.length], [0, 0, 2]);

  const third = ok(await sell(someone(), { kind: 'weekly' })).entry; const later = ok(await sell({ id: third.member.id }, { kind: 'weekly' })).entry;
  assert.equal(ok(await svc.remove({ ...s, id: third.id })).membership, 'kept', 'another sale is on top of it');
  await db('Checkin').insert({ id: uid('chk'), memberId: third.member.id, gymId: s.gymId, timestamp: new Date(clock), method: 'gym_scanned', subscriptionType: 'direct_sub', gymTier: 'standard', visitConsumed: true, status: 'valid', subscriptionId: (await db('Subscription').where({ memberId: third.member.id }).first()).id });
  assert.equal(ok(await svc.remove({ ...s, id: later.id })).membership, 'restored');
  assert.equal(ok(await svc.remove({ ...s, id: ok(await add(s, { direction: 'in', category: 'drinks', amountTzs: 1, onDate: '2027-01-15', method: 'cash' })).entry.id })).membership, null);
});

test('GCB-16 with invitations on, someone new is invited: the money counts now, the membership starts when they accept', async () => {
  invitesOn = true;
  const s = await setup(); const body = { clientRef: ref(), ...sold({ kind: 'monthly' }, { onDate: '2027-01-15' }) };
  const r = ok(await svc.add({ ...s, body }));
  assert.ok(r.invitation.token, 'a link the owner can share');
  assert.deepEqual([r.entry.member, r.membershipEndsAt], [{ id: null, name: 'Asha Mfano', state: 'invited' }, undefined]);
  assert.equal(ok(await svc.add({ ...s, body })).already, true);
  no(await add(s, { ...body, clientRef: ref() }), 'already_invited', 409);
  ok(await svc.correct({ ...s, id: r.entry.id, body: { amountTzs: 120000, method: 'cash' } }));
  const inv = () => db('Invitation').where({ id: r.invitation.id }).first();
  const { payload } = await inv();
  assert.deepEqual([payload.payment.amountTzs, payload.plan.durationUnit, payload.plan.endDate.slice(0, 10)], [120000, 'M', '2027-02-15']);
  assert.equal(ok(await svc.month(s)).in.totalTzs, 120000);

  // Accepting makes the payment with the id the sale gave it (identity-i6b covers who may accept).
  const m = await person('member');
  await memberManagement.activateDirectMembership({ memberId: m.id, gymId: s.gymId, startDate: payload.plan.startDate, endDate: payload.plan.endDate, paidAmount: payload.payment.amountTzs, paidAt: payload.payment.paidAt, paymentId: payload.payment.id });
  await db('Invitation').where({ id: r.invitation.id }).update({ status: 'accepted' });
  const month = ok(await svc.month(s));
  assert.deepEqual([month.in.totalTzs, month.in.desk.count, month.entries[0].member.id, month.entries[0].member.state], [120000, 0, m.id, 'member'], 'still counted once');
  assert.equal(ok(await svc.remove({ ...s, id: r.entry.id })).membership, 'ended');

  const open = ok(await add(s, sold({ kind: 'daily' })));
  assert.equal(ok(await svc.remove({ ...s, id: open.entry.id })).membership, 'not_started');
  assert.equal((await db('Invitation').where({ id: open.invitation.id }).first()).status, 'cancelled');
  const lapsed = ok(await add(s, sold({ kind: 'daily' })));
  await db('Invitation').where({ id: lapsed.invitation.id }).update({ status: 'expired' });
  assert.equal(ok(await svc.month(s)).entries[0].member.state, 'lapsed');
  ok(await svc.remove({ ...s, id: lapsed.entry.id }));
  assert.equal((await db('Invitation').where({ id: lapsed.invitation.id }).first()).payload.resolution.type, 'refunded', 'the gym is not asked about it again');
});

test('GCB-16b someone new to the gym who is on FitFlex already keeps their one account, once the owner says it is them', async () => {
  const s = await setup(); const elsewhere = await setup(); const number = phone();
  const m = await person('member', { displayName: 'Neema Sampuli', phone: `0${number.slice(4)}` });
  await add(elsewhere, sold({ kind: 'monthly' }, { member: { name: 'Neema', phone: number, existing: true } }));
  const body = extra => ({ clientRef: 'same-sale-0001', ...sold({ kind: 'weekly' }, { onDate: '2027-01-15', member: { name: 'Neema', phone: number, ...extra } }) });
  const asked = await svc.add({ ...s, body: body() });
  assert.deepEqual([asked.error, asked.status], ['on_fitflex', 409]);
  assert.equal(asked.maskedName, 'Neema S.', 'enough to ask "are you Neema?", not their full name');
  assert.equal(ok(await svc.month(s)).entries.length, 0, 'nothing is sold before the owner answers');
  const r = ok(await svc.add({ ...s, body: body({ existing: true }) }));
  assert.deepEqual([r.entry.member.id, r.entry.member.name], [m.id, 'Neema Sampuli'], 'their own account and name');
  const at2 = await db('Subscription').where({ memberId: m.id }).select('homeGymId');
  assert.deepEqual(at2.map(x => x.homeGymId).sort(), [s.gymId, elsewhere.gymId].sort(), 'the other gym\'s membership stays as it was');
  assert.equal((await db('User').where({ userType: 'member' }).whereIn('phone', [number, `0${number.slice(4)}`])).length, 1);
  assert.equal(ok(await svc.remove({ ...s, id: r.entry.id })).membership, 'ended');
  assert.ok(await db('User').where({ id: m.id }).first('id'));

  const mail = `gcb_${randomUUID().slice(0, 8)}@example.com`; const e = await person('member', { email: mail });
  const to = extra => sold({ kind: 'daily' }, { member: { name: 'Email Mfano', email: mail, ...extra } });
  assert.equal((await add(s, to())).error, 'on_fitflex');
  assert.equal(ok(await add(s, to({ existing: true }))).entry.member.id, e.id);
});

test('GCB-16c with invitations on, they are asked about too, and the invitation goes to the person they are', async () => {
  invitesOn = true;
  const s = await setup(); const number = phone(); const personId = uid('per');
  await db('Person').insert({ id: personId, status: 'active' });
  await db('LoginIdentifier').insert({ id: uid('lid'), personId, type: 'phone', value: number, normalizedValue: number, status: 'active', verifiedAt: at() });
  try {
    const sale = extra => sold({ kind: 'weekly' }, { onDate: '2027-01-15', member: { name: 'Neema Sampuli', phone: number, ...extra } });
    assert.equal((await add(s, sale())).error, 'on_fitflex');
    const r = ok(await add(s, sale({ existing: true })));
    assert.equal((await db('Invitation').where({ id: r.invitation.id }).first()).targetPersonId, personId);
  } finally {
    await db('Invitation').where({ gymId: s.gymId }).del();
    await db('LoginIdentifier').where({ personId }).del();
    await db('Person').where({ id: personId }).del();
  }
});

test('GCB-17 a gym that may not sell now sells no pass here either', async () => {
  const s = await setup({ status: 'suspended' });
  const r = await add(s, sold({ kind: 'daily' }));
  assert.deepEqual([r.error, r.status], ['gym_not_available', 409]);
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
  assert.deepEqual(m.in, { totalTzs: 1_408_000, fitflexPaidTzs: 1_240_000, plansPaid: { totalTzs: 0, count: 0 }, desk: { totalTzs: 150_000, count: 1 }, recorded: [{ category: 'drinks', totalTzs: 18_000, count: 1 }] });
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
    const book = createGymCashBookService({ db: trx, passSales, enabled: () => true, now: () => new Date(clock) });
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
