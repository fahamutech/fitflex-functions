// Shop orders collected at a gym (GYM_PARCELS; docs/gym-parcels.md). Pure rules, then the real routes, guards and shop
// service on the CI database. Made-up people and gyms only, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { gyms, users } from '../src/bootstrap/collections.mjs';
import { gymParcelService, shopService } from '../src/bootstrap/services.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { MAX_WRONG_TRIES, pickupCode, readCode, readName, readOrderRef, shortRef } from '../src/shared/gym-parcels.mjs';
import { gymParcelCheck, gymParcelHandOver, gymParcelProblem, gymParcelReceive, gymParcelSettings, gymParcels } from '../functions/gym-parcels.mjs';
import { myShopOrderDelivery, myShopOrders, shopPickupGyms, vendorOrderDetail, vendorUpdateOrderStatus } from '../functions/shop.mjs';

const uid = p => `${p}_${randomUUID().slice(0, 8)}`;
const made = { users: [], gyms: [], products: [], orders: [] };
beforeEach(() => { process.env.GYM_PARCELS = 'true'; });
after(async () => {
  delete process.env.GYM_PARCELS;
  await db('Notification').whereIn('userId', made.users).del();
  await db('MarketplaceNotification').whereIn('userId', made.users).del();
  await db('ShopStockMovement').whereIn('orderId', made.orders).del();
  await db('AuditLog').whereIn('target', db('Refund').whereIn('memberId', made.users).select('id')).del();
  await db('Refund').whereIn('memberId', made.users).del();
  await db('PaymentRequest').whereIn('orderId', made.orders).del();
  await db('AuditLog').whereIn('target', [...made.orders, ...made.gyms]).del();
  await db('ShopOrder').whereIn('id', made.orders).del();
  await db('Product').whereIn('id', made.products).del();
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id);
  await db('Gym').whereIn('id', made.gyms).del();
  for (const id of made.users) await users.removeAsync(u => u.id === id);
  await db('User').whereIn('id', made.users).del();
  await db.destroy();
});

const at = () => new Date().toISOString();
async function person(userType, extra = {}) {
  const id = uid('usr'); made.users.push(id);
  await users.insertAsync({ id, userType, displayName: 'Mfano Mtu', accountStatus: 'active', approvalStatus: 'approved', createdAt: '2026-08-01T00:00:00.000Z', updatedAt: at(), ...extra });
  return { sub: id, userType, ...(extra.aclPermissions ? { aclPermissions: extra.aclPermissions } : {}) };
}
async function gymWith({ accepts = true } = {}) {
  await gyms.ready; const id = uid('gym'); made.gyms.push(id);
  await gyms.insertAsync({ id, name: `Parcel ${id}`, tier: 'standard', status: 'active', location: 'Masaki', coordinates: { lat: -6.75, lng: 39.27 }, homepageVisible: true, createdAt: at(), updatedAt: at() });
  const owner = await person('gym_operator', { gymId: id, gymIds: [id], displayName: 'Owner Mfano' });
  const desk = await person('gym_staff', { gymId: id, gymIds: [id], displayName: 'Rehema Desk', aclPermissions: ['checkins'] });
  if (accepts) ok(await call(gymParcelSettings, owner, { params: { gymId: id }, body: { accepts: true } }));
  return { id, owner, desk };
}
const seller = async () => {
  const who = await person('vendor', { displayName: 'Duka Mfano' });
  const id = uid('prd'); made.products.push(id);
  await db('Product').insert({ id, vendorId: who.sub, name: `Whey ${id}`, priceTzs: 10_000, stock: 20, status: 'active', approvalStatus: 'approved', updatedAt: new Date() });
  return { who, productId: id };
};
const phoneNo = () => `+2557${String(randomInt(1e7, 9e7)).padStart(8, '0')}`;
async function order(gymId, sellers, { pay = true, buyer = null } = {}) {
  const who = buyer ?? await person('member', { displayName: 'Neema Said', phone: phoneNo() });
  const placed = await shopService.createOrder({ buyerId: who.sub, body: { items: sellers.map(s => ({ productId: s.productId, qty: 1 })), deliveryMethod: 'gym_pickup', pickupGymId: gymId, paymentMethod: 'mpesa' } });
  if (placed.error) return placed;
  made.orders.push(placed.order.id);
  if (pay) await shopService.applyPaymentToOrder(placed.order.id, 'approved');
  return { id: placed.order.id, buyer: who };
}
const res = () => ({ statusCode: 200, body: null, headers: {}, status(c) { this.statusCode = c; return this; }, set(k, v) { this.headers[k] = v; return this; }, setHeader() {}, json(b) { this.body = b; return this; } });
async function call(route, as, { params = {}, body = {}, query = {} } = {}) {
  const req = { method: route.method.toUpperCase(), headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params, body, query };
  const out = res();
  for (const g of guardList(route.onGuard)) { let pass = false; await g(req, out, () => { pass = true; }); if (!pass) return out; }
  await route.onRequest(req, out);
  return out;
}
function ok(out) { assert.equal(out.statusCode, 200, JSON.stringify(out.body)); return out.body; }
const no = (out, status, error) => assert.deepEqual([out.statusCode, out.body?.error], [status, error], JSON.stringify(out.body));
const move = (o, s, status) => call(vendorUpdateOrderStatus, s.who, { params: { id: o.id }, body: { status } });
const desk = async (g, as = g.desk) => ok(await call(gymParcels, as, { params: { gymId: g.id } }));
const receive = (g, parcelId, as = g.desk) => call(gymParcelReceive, as, { params: { gymId: g.id }, body: { parcelId } });
const check = (g, body, as = g.desk) => call(gymParcelCheck, as, { params: { gymId: g.id }, body });
const give = (g, body, as = g.desk) => call(gymParcelHandOver, as, { params: { gymId: g.id }, body });
const pickupOf = async o => ok(await call(myShopOrders, o.buyer)).find(x => x.id === o.id).pickup;
const statusOf = async o => (await db('ShopOrder').where({ id: o.id }).first('status')).status;
const told = async (userId, type) => (await db('Notification').where({ userId, type })).length;
/** A paid order whose parcel(s) are at the gym. */
async function waiting(g, sellers) {
  const o = await order(g.id, sellers);
  for (const s of sellers) { ok(await move(o, s, 'accepted')); ok(await move(o, s, 'dispatched')); }
  for (const p of (await desk(g)).coming.filter(x => x.orderRef === shortRef(o.id))) ok(await receive(g, p.id));
  return o;
}

test('GP-01 pure: the code is six digits, the same each time, different for each order and gym; what staff type is read strictly', () => {
  const code = pickupCode({ secret: 's', orderId: 'ord_1', gymId: 'g1' });
  assert.match(code, /^\d{6}$/);
  assert.equal(pickupCode({ secret: 's', orderId: 'ord_1', gymId: 'g1' }), code);
  const others = [pickupCode({ secret: 't', orderId: 'ord_1', gymId: 'g1' }), pickupCode({ secret: 's', orderId: 'ord_2', gymId: 'g1' }), pickupCode({ secret: 's', orderId: 'ord_1', gymId: 'g2' })];
  assert.ok(others.filter(c => c !== code).length >= 2);
  assert.deepEqual([readCode('482 913'), readCode('48291'), readCode(482913), readCode('48291a')], ['482913', null, null, null]);
  assert.deepEqual([readOrderRef(' 09ce31 '), readOrderRef('09CE3'), readOrderRef("09CE3'")], ['09CE31', null, null]);
  assert.deepEqual([readName('  Juma  Omari '), readName('J'), readName('<b>x</b>'), readName('255712345678')], ['Juma Omari', null, null, null]);
});

test('GP-02 off: no route, and the seller marks a pickup order ready and delivered as before, even one made while it was on', async () => {
  const g = await gymWith(); const s = await seller(); const o = await order(g.id, [s]);
  delete process.env.GYM_PARCELS;
  for (const r of [gymParcels, gymParcelReceive, gymParcelCheck, gymParcelHandOver, gymParcelProblem]) no(await call(r, g.desk, { params: { gymId: g.id } }), 404, 'feature_disabled');
  no(await call(gymParcelSettings, g.owner, { params: { gymId: g.id }, body: { accepts: true } }), 404, 'feature_disabled');
  no(await call(shopPickupGyms, o.buyer), 404, 'feature_disabled');
  assert.equal(await pickupOf(o), undefined);
  for (const status of ['accepted', 'ready_for_pickup', 'delivered']) { const out = ok(await move(o, s, status)); assert.equal(out.status, status); assert.equal(out.gymConfirms, undefined); }
});

test('GP-03 who: the owner and staff with `checkins`, at their own gym; only the owner says whether the gym holds parcels', async () => {
  const g = await gymWith(); const other = await gymWith();
  const noScope = await person('gym_staff', { gymId: g.id, gymIds: [g.id], aclPermissions: ['members'] });
  const member = await person('member');
  assert.equal((await desk(g)).canChange, false); assert.equal((await desk(g, g.owner)).canChange, true);
  for (const r of [gymParcels, gymParcelReceive, gymParcelCheck, gymParcelHandOver, gymParcelProblem]) {
    assert.equal((await call(r, null, { params: { gymId: g.id } })).statusCode, 401);
    assert.equal((await call(r, member, { params: { gymId: g.id } })).statusCode, 403);
    assert.equal((await call(r, noScope, { params: { gymId: g.id } })).statusCode, 403);
    no(await call(r, other.desk, { params: { gymId: g.id }, body: { parcelId: 'x' } }), 403, 'not_your_gym');
  }
  assert.equal((await call(gymParcelSettings, g.desk, { params: { gymId: g.id }, body: { accepts: false } })).statusCode, 403);
  no(await call(gymParcelSettings, other.owner, { params: { gymId: g.id }, body: { accepts: false } }), 403, 'not_your_gym');
  no(await call(gymParcelSettings, g.owner, { params: { gymId: g.id }, body: { accepts: 'yes' } }), 400, 'invalid_field');
});

test('GP-04 checkout: a gym that holds parcels, one that can be asked, and one that said no; agreeing and stopping both count at once', async () => {
  const g = await gymWith({ accepts: false }); const s = await seller(); const buyer = await person('member');
  const offered = async () => ok(await call(shopPickupGyms, buyer)).gyms.find(x => x.id === g.id);
  assert.equal((await offered()).parcels, 'ask', 'a gym nobody has asked can be chosen');
  ok(await call(gymParcelSettings, g.owner, { params: { gymId: g.id }, body: { accepts: true } }));
  assert.deepEqual(Object.keys(await offered()).sort(), ['coordinates', 'id', 'location', 'name', 'parcels']); assert.equal((await offered()).parcels, 'yes');
  const o = await order(g.id, [s], { buyer }); assert.ok(o.id);
  ok(await call(gymParcelSettings, g.owner, { params: { gymId: g.id }, body: { accepts: false } }));
  assert.equal((await offered()).parcels, 'no');
  assert.equal((await order(g.id, [s], { buyer })).error, 'gym_no_parcels');
  assert.equal((await desk(g)).coming.length, 1, 'what was already ordered is still handled here');
  await db('GymParcelSetting').where({ gymId: g.id }).update({ changedAt: new Date(Date.now() - 31 * 86_400_000) });
  assert.equal((await offered()).parcels, 'ask', 'a month after a no, members may ask again');
});

test('GP-05 the whole way: paid, sent, taken in, code shown to the buyer alone, handed over; each told once', async () => {
  const g = await gymWith(); const s = await seller();
  const o = await order(g.id, [s], { pay: false });
  assert.equal((await desk(g)).coming.length, 0, 'an unpaid order is not coming');
  await shopService.applyPaymentToOrder(o.id, 'approved');
  let [p] = (await desk(g)).coming;
  assert.deepEqual([p.orderRef, p.memberName, p.sellerName, p.stage, p.items.length], [shortRef(o.id), 'Neema S.', 'Duka Mfano', 'preparing', 1]);
  no(await receive(g, p.id), 409, 'seller_not_accepted');
  const accepted = ok(await move(o, s, 'accepted'));
  assert.equal(accepted.gymConfirms, true); assert.ok(!accepted.nextStatuses.includes('ready_for_pickup'));
  no(await move(o, s, 'ready_for_pickup'), 409, 'gym_confirms_pickup');
  ok(await move(o, s, 'dispatched'));
  for (const status of ['delivered', 'fulfilled']) no(await move(o, s, status), 409, 'gym_confirms_pickup');
  assert.deepEqual(ok(await call(vendorOrderDetail, s.who, { params: { id: o.id } })).nextStatuses, []);
  assert.deepEqual([await told(g.owner.sub, 'gym_parcel_on_the_way'), await told(g.desk.sub, 'gym_parcel_on_the_way')], [1, 1]);
  assert.equal((await desk(g)).coming[0].stage, 'on_the_way');
  assert.equal((await pickupOf(o)).code, null, 'no code before the gym has it');

  const first = ok(await receive(g, p.id)); assert.equal(first.already, false); assert.equal(first.parcel.receivedBy, 'Rehema Desk');
  assert.equal(ok(await receive(g, p.id)).already, true);
  assert.equal(await statusOf(o), 'ready_for_pickup');
  const mine = await pickupOf(o); assert.match(mine.code, /^\d{6}$/); assert.equal(mine.gym.id, g.id); assert.equal(mine.parcels[0].status, 'at_gym');
  assert.deepEqual([await told(o.buyer.sub, 'shop_parcel_at_gym'), await told(s.who.sub, 'vendor_parcel_at_gym')], [1, 1]);
  const phone = (await db('User').where({ id: o.buyer.sub }).first('phone')).phone;
  for (const [who, text] of [['desk', JSON.stringify(await desk(g, g.owner))], ['seller', JSON.stringify(ok(await call(vendorOrderDetail, s.who, { params: { id: o.id } })))]]) {
    assert.ok(!text.includes(mine.code), `${who} is not sent the code`); assert.ok(!text.includes(o.buyer.sub));
    if (who === 'desk') assert.ok(!text.includes(phone), 'the desk is not sent the phone number');
  }
  const seen = ok(await check(g, { code: mine.code }));
  assert.deepEqual([seen.proof, seen.memberName, seen.orderRef, seen.parcels.length, seen.stillComing], ['code', 'Neema S.', shortRef(o.id), 1, 0]);
  assert.equal(await statusOf(o), 'ready_for_pickup', 'checking changes nothing');
  const body = { parcelIds: [p.id], collector: 'self', code: mine.code };
  const done = ok(await give(g, body)); assert.equal(done.already, false);
  assert.deepEqual([done.parcels[0].handedBy, done.parcels[0].proof, done.parcels[0].collectorName], ['Rehema Desk', 'code', null]);
  assert.equal(ok(await give(g, body)).already, true, 'a lost answer is asked again');
  assert.equal(await statusOf(o), 'delivered');
  assert.deepEqual([await told(o.buyer.sub, 'shop_parcel_collected'), await told(s.who.sub, 'vendor_parcel_collected')], [1, 1]);
  assert.equal((await pickupOf(o)).code, null);
  no(await check(g, { code: mine.code }), 404, 'wrong_code');
  const after_ = await desk(g); assert.deepEqual([after_.atGym.length, after_.coming.length, after_.collected.length], [0, 0, 1]);
  const row = await db('AuditLog').where({ target: o.id, action: 'shop_order_delivered' }).first(); assert.equal(row.actor, g.desk.sub);
});

test('GP-06 someone else collects with the code and their name; without a phone only the buyer, by order number and their own number, with a reason', async () => {
  const g = await gymWith(); const s = await seller();
  const a = await waiting(g, [s]); const [pa] = (await desk(g)).atGym; const code = (await pickupOf(a)).code;
  no(await give(g, { parcelIds: [pa.id], collector: 'other', code }), 400, 'invalid_field');
  assert.equal(ok(await give(g, { parcelIds: [pa.id], collector: 'other', collectorName: 'Juma Omari', code })).parcels[0].collectorName, 'Juma Omari');
  assert.equal((await pickupOf(a)).parcels[0].collectorName, 'Juma Omari', 'the buyer sees who took it');

  const b = await waiting(g, [s]); const [pb] = (await desk(g)).atGym; const orderRef = shortRef(b.id);
  const phone = (await db('User').where({ id: b.buyer.sub }).first('phone')).phone;
  no(await check(g, { orderRef, phone: phoneNo() }), 404, 'no_match');
  no(await check(g, { orderRef: 'ZZZZZZ', phone }), 404, 'no_match');
  no(await check(g, { orderRef }), 400, 'invalid_field');
  const typed = `0${phone.slice(4)}`; // as people say it: 07…
  assert.equal(ok(await check(g, { orderRef, phone: typed })).proof, 'phone');
  no(await give(g, { parcelIds: [pb.id], collector: 'self', orderRef, phone: typed }), 400, 'invalid_field');
  no(await give(g, { parcelIds: [pb.id], collector: 'other', collectorName: 'Juma Omari', orderRef, phone: typed, noCodeReason: 'no_phone' }), 409, 'code_needed_for_other');
  const given = ok(await give(g, { parcelIds: [pb.id], collector: 'self', orderRef, phone: typed, noCodeReason: 'phone_off' })).parcels[0];
  assert.deepEqual([given.proof, given.noCodeReason], ['phone', 'phone_off']);
  assert.ok((await desk(g, g.owner)).collected.some(x => x.proof === 'phone'), 'the owner sees it');
});

test('GP-07 guessing: after too many wrong codes that person waits; someone else at the desk still works; the code alone names one order', async () => {
  const g = await gymWith(); const s = await seller(); const o = await waiting(g, [s]); const code = (await pickupOf(o)).code;
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  for (let i = 0; i < MAX_WRONG_TRIES; i += 1) no(await check(g, { code: wrong }), 404, 'wrong_code');
  const out = await check(g, { code }); no(out, 429, 'too_many_tries'); assert.ok(out.body.retryAfterSeconds > 0); assert.ok(out.headers['Retry-After']);
  assert.equal(ok(await check(g, { code }, g.owner)).orderRef, shortRef(o.id));
  const events = await db('ShopParcelEvent').where({ gymId: g.id });
  assert.ok(!JSON.stringify(events).includes(wrong), 'what was typed is not kept');
});

test('GP-08 two sellers, one code: each parcel arrives and is handed over by itself; the order is delivered when both are', async () => {
  const g = await gymWith(); const [a, b] = [await seller(), await seller()]; const o = await order(g.id, [a, b]);
  for (const s of [a, b]) ok(await move(o, s, 'accepted'));
  const coming = (await desk(g)).coming; assert.equal(coming.length, 2);
  ok(await receive(g, coming[0].id));
  const code = (await pickupOf(o)).code; const seen = ok(await check(g, { code }));
  assert.deepEqual([seen.parcels.length, seen.stillComing], [1, 1]);
  ok(await give(g, { parcelIds: [coming[0].id], collector: 'self', code }));
  assert.notEqual(await statusOf(o), 'delivered'); assert.equal((await pickupOf(o)).code, null);
  ok(await receive(g, coming[1].id)); assert.equal((await pickupOf(o)).code, code);
  ok(await give(g, { parcelIds: [coming[1].id], collector: 'self', code }));
  assert.equal(await statusOf(o), 'delivered');
});

test('GP-08b two sellers, one part cancelled while both are at the gym: only the other parcel is handed over', async () => {
  const g = await gymWith(); const [a, b] = [await seller(), await seller()]; const o = await waiting(g, [a, b]);
  // No route cancels one seller's part today (409 multi_vendor_cancel_requires_admin), so the row is set as one would leave it.
  no(await move(o, b, 'cancelled'), 409, 'multi_vendor_cancel_requires_admin');
  const { fulfilments } = await db('ShopOrder').where({ id: o.id }).first('fulfilments');
  await db('ShopOrder').where({ id: o.id }).update({ fulfilments: JSON.stringify(fulfilments.map(f => (f.vendorId === b.who.sub ? { ...f, status: 'cancelled' } : f))) });
  const code = (await pickupOf(o)).code; const seen = ok(await check(g, { code })); assert.deepEqual(seen.parcels.map(p => p.sellerName).length, 1);
  const here = (await desk(g)).atGym; assert.deepEqual(here.map(p => p.handOver).sort(), [false, true]);
  no(await give(g, { parcelIds: here.map(p => p.id), collector: 'self', code }), 409, 'order_cancelled');
  ok(await give(g, { parcelIds: [seen.parcels[0].id], collector: 'self', code })); assert.equal(await statusOf(o), 'delivered');
});

test('GP-09 another order\'s or gym\'s parcel is never given with this code', async () => {
  const [g, h] = [await gymWith(), await gymWith()]; const s = await seller();
  const a = await waiting(g, [s]); const b = await waiting(g, [s]); const c = await waiting(h, [s]);
  const byRef = async (gym, o) => (await desk(gym)).atGym.find(p => p.orderRef === shortRef(o.id)).id;
  const code = (await pickupOf(a)).code;
  no(await give(g, { parcelIds: [await byRef(g, b)], collector: 'self', code }), 404, 'parcel_not_found');
  no(await give(g, { parcelIds: [await byRef(g, a), await byRef(g, b)], collector: 'self', code }), 404, 'parcel_not_found');
  no(await give(g, { parcelIds: [await byRef(h, c)], collector: 'self', code: (await pickupOf(c)).code }), 404, 'parcel_not_found');
  no(await receive(g, await byRef(h, c)), 404, 'parcel_not_found');
  for (const o of [a, b, c]) assert.equal(await statusOf(o), 'ready_for_pickup');
});

test('GP-10 cancelled while at the gym: it is not handed over, and the desk says it goes back; a problem keeps it here and tells the seller once', async () => {
  const g = await gymWith(); const s = await seller(); const o = await waiting(g, [s]); const [p] = (await desk(g)).atGym; const code = (await pickupOf(o)).code;
  const say = body => call(gymParcelProblem, g.desk, { params: { gymId: g.id }, body: { parcelId: p.id, ...body } });
  no(await say({ reason: 'ugly' }), 400, 'invalid_field'); no(await say({ reason: 'other' }), 400, 'invalid_field');
  assert.equal(ok(await say({ reason: 'damaged', note: 'Kopo limepasuka' })).parcel.problem.reason, 'damaged');
  ok(await say({ reason: 'damaged' })); assert.equal(await told(s.who.sub, 'vendor_parcel_problem'), 1);
  assert.equal(await statusOf(o), 'ready_for_pickup');
  ok(await move(o, s, 'cancelled'));
  assert.equal((await desk(g)).atGym[0].handOver, false); assert.equal((await pickupOf(o)).code, null);
  no(await check(g, { code }), 409, 'order_cancelled');
  no(await give(g, { parcelIds: [p.id], collector: 'self', code }), 409, 'order_cancelled');
});

test('GP-11 two people hand over the same parcel at once: it is given once', async () => {
  const g = await gymWith(); const s = await seller(); const o = await waiting(g, [s]); const [p] = (await desk(g)).atGym; const code = (await pickupOf(o)).code;
  const body = { parcelIds: [p.id], collector: 'self', code };
  const both = (await Promise.all([give(g, body), give(g, body, g.owner)])).map(x => [x.statusCode, x.body]);
  assert.ok(both.some(([c, b]) => c === 200 && b.already === false)); assert.equal(both.filter(([, b]) => b.already === false).length, 1);
  assert.equal(await db('ShopParcelEvent').where({ parcelId: p.id, kind: 'handed_over' }).count({ n: '*' }).first().then(r => Number(r.n)), 1);
  assert.equal(await told(o.buyer.sub, 'shop_parcel_collected'), 1);
});

test('GP-12 FitFlex can still close such an order; an order paid before the gym agreed goes the old way', async () => {
  const g = await gymWith(); const s = await seller(); const o = await waiting(g, [s]);
  assert.equal((await shopService.updateOrderStatus({ orderId: o.id, status: 'delivered', actorId: 'adm_gp', actorRole: 'admin' })).order.status, 'delivered');
  process.env.GYM_PARCELS = 'false';
  const old = await order(g.id, [s]);
  process.env.GYM_PARCELS = 'true';
  ok(await move(old, s, 'accepted')); const ready = ok(await move(old, s, 'ready_for_pickup'));
  assert.equal(ready.gymConfirms, undefined); assert.equal(ok(await move(old, s, 'delivered')).status, 'delivered');
});

const choose = (o, body) => call(myShopOrderDelivery, o.buyer, { params: { id: o.id }, body });
const answer = async (g, accepts) => ok(await call(gymParcelSettings, g.owner, { params: { gymId: g.id }, body: { accepts } }));

test('GP-13 a gym that was never asked: the member pays, its owner is asked without a name, the seller waits; one yes is for everyone', async () => {
  const g = await gymWith({ accepts: false }); const s = await seller(); const o = await order(g.id, [s]);
  assert.deepEqual([await told(g.owner.sub, 'gym_parcel_request'), await told(g.desk.sub, 'gym_parcel_request')], [1, 0], 'only the owner can answer');
  const mine = await pickupOf(o); assert.deepEqual([mine.gymAnswer, mine.canChange, mine.code], ['waiting', true, null]);
  const seen = await desk(g, g.owner); assert.deepEqual([seen.requests.length, seen.coming.length, seen.requests[0].items.length], [1, 0, 1]);
  assert.ok(!JSON.stringify(seen).includes('Neema'), 'who it is comes after the yes'); assert.deepEqual((await desk(g)).requests, []);
  const accepted = ok(await move(o, s, 'accepted')); assert.equal(accepted.gymWaiting, true); assert.ok(!accepted.nextStatuses.includes('dispatched'));
  for (const status of ['dispatched', 'ready_for_pickup', 'delivered', 'fulfilled']) no(await move(o, s, status), 409, 'gym_not_accepted');
  const parcelId = (await db('ShopOrderParcel').where({ orderId: o.id }).first('id')).id;
  no(await receive(g, parcelId), 409, 'gym_not_accepted');
  const second = await order(g.id, [s]);

  assert.equal((await answer(g, true)).answered, 2);
  assert.deepEqual([await told(o.buyer.sub, 'shop_gym_accepted'), await told(second.buyer.sub, 'shop_gym_accepted'), await told(s.who.sub, 'vendor_gym_accepted')], [1, 1, 2]);
  assert.equal((await answer(g, true)).answered, 0); assert.equal(await told(o.buyer.sub, 'shop_gym_accepted'), 1);
  assert.equal((await pickupOf(o)).gymAnswer, undefined); assert.equal((await desk(g)).coming.length, 2);
  no(await choose(o, { deliveryMethod: 'home_delivery', deliveryAddress: 'Masaki' }), 409, 'delivery_settled');
  const sent = ok(await move(o, s, 'dispatched')); assert.equal(sent.gymWaiting, undefined);
  ok(await receive(g, parcelId)); const code = (await pickupOf(o)).code;
  ok(await give(g, { parcelIds: [parcelId], collector: 'self', code })); assert.equal(await statusOf(o), 'delivered');
});

test('GP-14 the gym says no: the member is told and chooses another gym, then a home address; each place is told once, and the price stays', async () => {
  const [g, h] = [await gymWith({ accepts: false }), await gymWith({ accepts: false })]; const s = await seller(); const o = await order(g.id, [s]);
  const total = async () => Number((await db('ShopOrder').where({ id: o.id }).first('totalTzs')).totalTzs); const before = await total();
  await answer(g, false);
  assert.equal(await told(o.buyer.sub, 'shop_gym_declined'), 1); assert.deepEqual([(await pickupOf(o)).gymAnswer, (await pickupOf(o)).canChange], ['no', true]);
  assert.equal((await desk(g, g.owner)).requests.length, 0);
  no(await choose(o, { deliveryMethod: 'gym_pickup', pickupGymId: g.id }), 409, 'gym_no_parcels');
  no(await choose(o, { deliveryMethod: 'gym_pickup', pickupGymId: 'gym_none' }), 409, 'gym_no_parcels');
  no(await choose(o, { deliveryMethod: 'gym_pickup' }), 400, 'pickup_gym_required'); no(await choose(o, { deliveryMethod: 'home_delivery', deliveryAddress: '  ' }), 400, 'delivery_address_required');
  no(await choose(o, { deliveryMethod: 'drone' }), 400, 'invalid_delivery_method'); no(await choose(o, { deliveryMethod: 'home_delivery', deliveryAddress: 'x'.repeat(301) }), 400, 'invalid_field');
  const stranger = await person('member'); no(await call(myShopOrderDelivery, stranger, { params: { id: o.id }, body: { deliveryMethod: 'home_delivery', deliveryAddress: 'Masaki' } }), 404, 'order_not_found');

  assert.equal(ok(await choose(o, { deliveryMethod: 'gym_pickup', pickupGymId: h.id })).waiting, true);
  assert.equal(await told(h.owner.sub, 'gym_parcel_request'), 1); assert.equal((await pickupOf(o)).gym.id, h.id);
  ok(await choose(o, { deliveryMethod: 'gym_pickup', pickupGymId: h.id })); assert.equal(await told(h.owner.sub, 'gym_parcel_request'), 1, 'the same gym again asks nobody twice');
  assert.equal((await answer(g, true)).answered, 0, 'the first gym no longer has it');

  assert.equal(ok(await choose(o, { deliveryMethod: 'home_delivery', deliveryAddress: ' Masaki, Dar ' })).waiting, false);
  assert.equal(await pickupOf(o), undefined); assert.equal(await told(s.who.sub, 'vendor_delivery_home'), 1); assert.equal(await total(), before);
  const view = ok(await call(vendorOrderDetail, s.who, { params: { id: o.id } })); assert.deepEqual([view.deliveryMethod, view.deliveryAddress, view.pickupGymId, view.gymWaiting], ['home_delivery', 'Masaki, Dar', null, undefined]);
  for (const status of ['accepted', 'dispatched', 'delivered']) ok(await move(o, s, status));
  const row = await db('AuditLog').where({ target: o.id, action: 'shop_order_delivery_changed' }); assert.equal(row.length, 2); assert.ok(!JSON.stringify(row).includes('Masaki, Dar'));
});

test('GP-15 to a gym that already holds parcels the seller may send at once; a gym that says no after the order is placed but before it is paid', async () => {
  const [g, h] = [await gymWith({ accepts: false }), await gymWith()]; const s = await seller();
  const o = await order(g.id, [s]); assert.equal(ok(await choose(o, { deliveryMethod: 'gym_pickup', pickupGymId: h.id })).waiting, false);
  assert.equal(await told(s.who.sub, 'vendor_gym_accepted'), 1); assert.equal((await desk(h)).coming.length, 1);
  ok(await move(o, s, 'accepted')); ok(await move(o, s, 'dispatched'));
  const late = await order(g.id, [s], { pay: false }); await answer(g, false); await shopService.applyPaymentToOrder(late.id, 'approved');
  assert.equal((await pickupOf(late)).gymAnswer, 'no'); assert.equal(await told(late.buyer.sub, 'shop_gym_declined'), 1); assert.equal(await told(g.owner.sub, 'gym_parcel_request'), 1);
});

test('GP-16 silence: after two days the buyer is told once that they can choose again; a cancelled order waits for nothing; off, nothing is sent', async () => {
  const g = await gymWith({ accepts: false }); const s = await seller(); const [a, b] = [await order(g.id, [s]), await order(g.id, [s])];
  ok(await move(b, s, 'cancelled'));
  await gymParcelService.remindUnanswered(); assert.equal(await told(a.buyer.sub, 'shop_gym_silent'), 0);
  await db('ShopOrderParcel').whereIn('orderId', [a.id, b.id]).update({ askedAt: new Date(Date.now() - 49 * 3_600_000) });
  delete process.env.GYM_PARCELS; assert.equal(await gymParcelService.remindUnanswered(), 0); no(await choose(a, { deliveryMethod: 'home_delivery', deliveryAddress: 'Masaki' }), 404, 'feature_disabled');
  process.env.GYM_PARCELS = 'true';
  await gymParcelService.remindUnanswered(); await gymParcelService.remindUnanswered();
  assert.deepEqual([await told(a.buyer.sub, 'shop_gym_silent'), await told(b.buyer.sub, 'shop_gym_silent')], [1, 0]);
  assert.equal((await desk(g, g.owner)).requests.length, 1); assert.equal((await answer(g, true)).answered, 1); assert.equal(await told(b.buyer.sub, 'shop_gym_accepted'), 0);
});

test('GP-17 two sellers: the owner is asked once for the order, and no seller sends before the yes', async () => {
  const g = await gymWith({ accepts: false }); const [a, b] = [await seller(), await seller()]; const o = await order(g.id, [a, b]);
  assert.equal(await told(g.owner.sub, 'gym_parcel_request'), 1);
  for (const s of [a, b]) { ok(await move(o, s, 'accepted')); no(await move(o, s, 'dispatched'), 409, 'gym_not_accepted'); }
  const [yes, moved] = await Promise.all([call(gymParcelSettings, g.owner, { params: { gymId: g.id }, body: { accepts: true } }), choose(o, { deliveryMethod: 'home_delivery', deliveryAddress: 'Masaki' })]);
  ok(yes); const parcels = await db('ShopOrderParcel').where({ orderId: o.id });
  assert.ok(moved.statusCode === 200 ? !parcels.length : parcels.length === 2 && parcels.every(p => p.answer === 'yes'), 'the yes and the change at once: one of them holds');
});
