// Gym directory Phase 1 closure (E) — payments against gym states with MOCKED AzamPay events, on the CI database.
// A local fake stands in for AzamPay (token, public key, bank checkout); callbacks are signed with a test key, exactly
// as specs/azampay-methods-routes.specs.mjs does. No live or sandbox AzamPay system is contacted.
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPairSync, createSign, randomUUID } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUB = publicKey.export({ type: 'spki', format: 'pem' });
const CLIENT_ID = 'spec-client-p1e';
const seen = { bank: [] };
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith('/AppRegistration/GenerateToken')) return send(200, { data: { accessToken: 'tok', expire: new Date(Date.now() + 3600_000).toISOString() }, success: true });
    if (req.url.startsWith('/azampay/v1/public-key')) return send(200, { success: true, format: 'Pem', publicKey: PUB });
    if (req.url.startsWith('/azampay/bank/checkout')) {
      seen.bank.push(JSON.parse(body || '{}'));
      return send(200, { transactionId: `P1EBANK_${seen.bank.length}_${Date.now()}`, message: 'ok', success: true });
    }
    return send(404, {});
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const HOST = `http://127.0.0.1:${server.address().port}`;
Object.assign(process.env, {
  AZAMPAY_APP_NAME: 'spec-app', AZAMPAY_CLIENT_ID: CLIENT_ID, AZAMPAY_CLIENT_SECRET: 'spec-secret',
  AZAMPAY_AUTH_URL: HOST, AZAMPAY_CHECKOUT_URL: HOST, AZAMPAY_DISBURSE_URL: HOST,
  AZAMPAY_VENDOR_ID: 'e9b57fab-1850-44d4-8499-71fd15c845a0', AZAMPAY_VENDOR_NAME: 'FitFlex Africa', AZAMPAY_PAGE_HOSTS: '127.0.0.1',
  GYM_DIRECTORY: 'true',
});
delete process.env.AZAMPAY_ENV;
delete process.env.NODE_ENV;

const { ensureInit } = await import('../functions/index.mjs');
await ensureInit();
const { db } = await import('../src/infra/knex-store.mjs');
const { payByBank } = await import('../functions/mobile-money.mjs');
const { azampayWebhook } = await import('../functions/webhooks.mjs');
const { callbackSignedText } = await import('../src/integrations/payments/azampay.mjs');
const { users, gyms, trainers } = await import('../src/bootstrap/collections.mjs');
const { subscriptionService, gymStateService, refundService, gymGate, financeService, checkInService, gymPassService, trainerBookingService, adminPaymentService } = await import('../src/bootstrap/services.mjs');
const { GYM_PURPOSES } = await import('../src/shared/gym-eligibility.mjs');

const FLAGS = ['AZAMPAY_PAYMENTS', 'AZAMPAY_SANDBOX_SETTLES', 'AZAMPAY_BANK_CHECKOUT', 'GYM_CUSTOM_PASSES'];
const on = () => { for (const k of FLAGS) process.env[k] = '1'; };
const made = { users: [], gyms: [], trainers: [] };
afterEach(() => { for (const k of FLAGS) delete process.env[k]; });
after(async () => {
  delete process.env.GYM_DIRECTORY;
  const pays = await db('PaymentRequest').whereIn('memberId', made.users).pluck('id');
  const subs = await db('Subscription').whereIn('memberId', made.users).pluck('id');
  const purchases = await db('GymPassPurchase').whereIn('gymId', made.gyms).pluck('id');
  const groups = await db('TrainerBooking').whereIn('memberId', made.users).pluck('groupId');
  await db('AuditLog').whereIn('target', [...purchases, ...groups]).del();
  await db('AuditLog').whereIn('target', made.gyms).del();
  await db('TrainerBooking').whereIn('memberId', made.users).del();
  await db('OpsException').whereIn('entityId', pays).del().catch(() => {});
  await db('AuditLog').whereIn('target', [...pays, ...subs]).del();
  await db('AuditLog').whereIn('target', db('Refund').whereIn('memberId', made.users).select('id')).del();
  await db('Refund').whereIn('memberId', made.users).del();
  await db('Checkin').whereIn('memberId', made.users).del();
  await db('GymPassBeneficiary').whereIn('purchaseId', purchases).del();
  await db('GymPassPurchase').whereIn('id', purchases).del();
  await db('GymPassPlan').whereIn('gymId', made.gyms).del();
  await db('PaymentRequest').whereIn('id', pays).del();
  for (const id of made.trainers) await trainers.removeAsync(t => t.id === id).catch(() => {});
  await db('Subscription').whereIn('id', subs).del();
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made.gyms).del().catch(() => {});
  await db('User').whereIn('id', made.users).del();
  server.close();
});

const hex = n => randomUUID().replace(/-/g, '').slice(0, n);
let phoneSeq = Math.floor(Math.random() * 500000) + 100000;
const phone = () => `0713${String(phoneSeq += 1).padStart(6, '0')}`;
async function makeUser(userType, extra = {}) {
  const id = `usr_${hex(12)}`;
  await users.insertAsync({ id, userType, displayName: 'P1E Tester', accountStatus: 'active', approvalStatus: 'approved', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...extra });
  made.users.push(id);
  return id;
}
async function partner() {
  const id = `gym_${hex(12)}`;
  await gyms.insertAsync({ id, name: `P1E Gym ${id}`, tier: 'standard', location: 'Dar es Salaam', status: 'active', venueType: 'physical', accessMode: 'paid_visit',
    ratePerDay: 5000, perVisitRate: 5000, ratePerWeek: 25000, ratePerMonth: 80000, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  made.gyms.push(id);
  await makeUser('gym_operator', { gymId: id, gymIds: [id] });
  return id;
}
const suspend = gymId => gymStateService.transition({ gymId, changes: { commercialStatus: 'suspended' }, reason: 'synthetic test', actor: { sub: 'admin_p1e', userType: 'admin' } });
const reactivate = gymId => gymStateService.transition({ gymId, changes: { commercialStatus: 'active' }, reason: 'synthetic test', actor: { sub: 'admin_p1e', userType: 'admin' } });

const res = () => ({ statusCode: 200, body: null, headers: {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, type() { return this; }, set() { return this; }, send(b) { this.body = b; return this; } });
const call = async (route, memberId, { id, body = {} } = {}) => { const out = res(); await route.onRequest({ user: { sub: memberId, userType: 'member' }, params: { id }, body, query: {} }, out); return out; };
const signed = p => { const s = createSign('SHA256'); s.update(callbackSignedText(p), 'utf8'); return { ...p, signature: s.sign(privateKey, 'base64') }; };
const callback = async p => { const out = res(); await azampayWebhook.onRequest({ headers: {}, body: signed({ message: 'ok', user: '', password: '', clientId: CLIENT_ID, transactionstatus: 'success', operator: 'CRDB', reference: null, externalreference: `EXT_${hex(8)}`, mnoreference: null, ...p }) }, out); return out; };
const BANK = { bank: 'CRDB', accountNumber: '0150-4433-2211', otp: '739105' };

/** A member asks for the gym's monthly plan and starts paying by bank: the request is with AzamPay (mocked). */
async function startPayment(gymId) {
  on();
  const memberId = await makeUser('member');
  const sub = await subscriptionService.subscribe({ memberId, type: 'direct_sub', homeGymId: gymId, plan: 'monthly' });
  assert.equal(sub.status, 202, JSON.stringify(sub));
  const payId = sub.paymentRequest.id;
  const out = await call(payByBank, memberId, { id: payId, body: { ...BANK, phone: phone() } });
  assert.equal(out.statusCode, 202, JSON.stringify(out.body));
  const sent = seen.bank.at(-1);
  const row = await db('PaymentRequest').where({ id: payId }).first();
  return { memberId, subId: sub.subscription.id, payId, utilityref: sent.referenceId, transid: row.reference, amount: String(row.amountTzs) };
}
const settle = p => callback({ utilityref: p.utilityref, transid: p.transid, amount: p.amount });
/** Every money-shaped row the payment produced. */
async function ledgerOf(p) {
  const count = async (table, where) => Number((await db(table).where(where).count({ n: '*' }))[0].n);
  return {
    approvedPayments: await count('PaymentRequest', { subscriptionId: p.subId, status: 'approved' }),
    refunds: await count('Refund', { subscriptionId: p.subId }),
    cycleSettlements: await count('MemberCycleSettlement', { subscriptionId: p.subId }),
    heldAudits: await count('AuditLog', { target: p.subId, action: 'subscription_fulfilment_held' }),
  };
}
const statusOf = async p => [(await db('PaymentRequest').where({ id: p.payId }).first()).status, (await db('Subscription').where({ id: p.subId }).first()).status];

test('E-1 a successful payment at an eligible gym: approved once, the plan starts; duplicate callbacks change nothing', async () => {
  const p = await startPayment(await partner());
  for (let i = 0; i < 3; i += 1) assert.equal((await settle(p)).statusCode, 200);
  assert.deepEqual(await statusOf(p), ['approved', 'active']);
  assert.deepEqual(await ledgerOf(p), { approvedPayments: 1, refunds: 0, cycleSettlements: 0, heldAudits: 0 });
});

test('E-2 payment received after suspension (a delayed callback): payment stands, no plan, refund due recorded ONCE across duplicate and concurrent callbacks', async () => {
  const gymId = await partner();
  const p = await startPayment(gymId);
  await suspend(gymId);
  assert.equal((await settle(p)).statusCode, 200);
  assert.deepEqual(await statusOf(p), ['approved', 'fulfilment_held']);
  // The same callback again, three times in a row and three at once.
  for (let i = 0; i < 3; i += 1) await settle(p);
  await Promise.all([1, 2, 3].map(() => settle(p)));
  assert.deepEqual(await statusOf(p), ['approved', 'fulfilment_held']);
  assert.deepEqual(await ledgerOf(p), { approvedPayments: 1, refunds: 0, cycleSettlements: 0, heldAudits: 1 });
  const held = await db('AuditLog').where({ target: p.subId, action: 'subscription_fulfilment_held' }).first();
  const after = typeof held.after === 'string' ? JSON.parse(held.after) : held.after;
  assert.deepEqual([after.refundDue, after.gymEligibility, after.paymentRequestId], [true, 'suspended', p.payId]);
  // No visit on the held plan.
  assert.equal((await checkInService.perform({ memberId: p.memberId, gymId })).ok, false);
});

test('E-3 the gym reactivated before the delayed callback is replayed: the held plan stays held (never activated by a callback alone)', async () => {
  const gymId = await partner();
  const p = await startPayment(gymId);
  await suspend(gymId);
  await settle(p);
  await reactivate(gymId);
  for (let i = 0; i < 2; i += 1) await settle(p);
  assert.deepEqual(await statusOf(p), ['approved', 'fulfilment_held']);
  assert.deepEqual(await ledgerOf(p), { approvedPayments: 1, refunds: 0, cycleSettlements: 0, heldAudits: 1 });
});

test('E-4 manual refund of a held payment (Finance/Operations): one refund per payment; a repeated refund request is refused', async () => {
  const gymId = await partner();
  const p = await startPayment(gymId);
  await suspend(gymId);
  await settle(p);
  const first = await refundService.adminRaise({ body: { paymentRequestId: p.payId, reasonCode: 'payment_error', note: 'gym suspended before the plan could start' }, actorId: 'admin_p1e' });
  assert.ok(first.refund, JSON.stringify(first));
  assert.equal(first.refund.amountTzs, Number(p.amount));
  const again = await refundService.adminRaise({ body: { paymentRequestId: p.payId, reasonCode: 'payment_error' }, actorId: 'admin_p1e' });
  assert.equal(again.error, 'refund_already_requested');
  assert.equal((await ledgerOf(p)).refunds, 1);
});

test('E-5 payment start refused at a suspended gym: AzamPay is never asked', async () => {
  const gymId = await partner();
  on();
  const memberId = await makeUser('member');
  const sub = await subscriptionService.subscribe({ memberId, type: 'direct_sub', homeGymId: gymId, plan: 'monthly' });
  await suspend(gymId);
  const before = seen.bank.length;
  const out = await call(payByBank, memberId, { id: sub.paymentRequest.id, body: { ...BANK, phone: phone() } });
  assert.equal(out.statusCode, 409, JSON.stringify(out.body));
  assert.equal(out.body.error, 'gym_not_available');
  assert.equal(seen.bank.length, before);
  assert.equal((await db('PaymentRequest').where({ id: sub.paymentRequest.id }).first()).status, 'pending');
});

test('E-6 valid historical obligations survive a suspension: the paid plan, its visit and the gym\'s place in settlement and finance', async () => {
  const gymId = await partner();
  const p = await startPayment(gymId);
  await settle(p);
  assert.deepEqual(await statusOf(p), ['approved', 'active']);
  const visit = await checkInService.perform({ memberId: p.memberId, gymId });
  assert.equal(visit.ok, true, JSON.stringify(visit));
  await suspend(gymId);
  // Nothing already paid for is cancelled or rewritten.
  assert.deepEqual(await statusOf(p), ['approved', 'active']);
  assert.equal((await db('Checkin').where({ id: visit.checkin.id }).first()).status, 'valid');
  for (const purpose of [GYM_PURPOSES.SETTLEMENT, GYM_PURPOSES.REFUND, GYM_PURPOSES.RECONCILIATION, GYM_PURPOSES.ADMIN_CORRECTION]) {
    assert.equal((await gymGate.check(gymId, purpose)).allowed, true, purpose);
  }
  assert.ok(JSON.stringify(await financeService.computeGymUsageSummaries()).includes(gymId), 'still in the finance usage figures');
  // A refund of the valid payment can still be raised.
  const refund = await refundService.adminRaise({ body: { paymentRequestId: p.payId, reasonCode: 'payment_error' }, actorId: 'admin_p1e' });
  assert.ok(refund.refund, JSON.stringify(refund));
});

// ── The two gym-bound products with no plan of their own: a custom gym pass and a trainer session ──────────────────

const ownerOf = async gymId => (await users.filterByColumnAsync('userType', 'gym_operator')).find(u => (u.gymIds || []).includes(gymId));
/** A member buys a custom pass; → { payId, target: purchase id, state() }. */
async function passSale(gymId) {
  on();
  const owner = await ownerOf(gymId);
  const plan = await gymPassService.createPlan({ owner, gymId, actorId: owner.id, body: { name: 'P1E Pass', category: 'individual', durationValue: 30, durationUnit: 'days', priceTzs: 50_000 } });
  assert.equal(plan.status, 201, JSON.stringify(plan));
  const memberId = await makeUser('member');
  const out = await gymPassService.purchase({ memberId, planId: plan.plan.id });
  assert.equal(out.status, 202, JSON.stringify(out));
  return { memberId, payId: out.paymentRequest.id, target: out.purchase.id, action: 'gym_pass_purchase_fulfilment_held', waiting: 'pending_payment', live: 'active',
    state: async () => (await db('GymPassPurchase').where({ id: out.purchase.id }).first()).status };
}
/** A member books a trainer session at the gym; same shape. */
async function sessionSale(gymId) {
  on();
  const trainerId = `trn_${hex(8)}`;
  await trainers.insertAsync({ id: trainerId, userId: await makeUser('trainer'), displayName: 'P1E Coach', status: 'active', approvalStatus: 'approved', gymIds: [gymId], hourlyRateTzs: 20000 });
  made.trainers.push(trainerId);
  const memberId = await makeUser('member');
  const day = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  const slots = await trainerBookingService.quoteBooking({ memberId, body: { trainerId, gymId, date: day, slot: '09:00' } });
  assert.ok(!slots.error, JSON.stringify(slots));
  const out = await trainerBookingService.createBooking({ memberId, body: { trainerId, gymId, date: day, slot: '09:00' } });
  assert.ok(out.paymentRequest, JSON.stringify(out));
  return { memberId, payId: out.paymentRequest.id, target: out.bookingGroupId, action: 'trainer_booking_fulfilment_held', waiting: 'payment_pending', live: 'confirmed',
    state: async () => (await db('TrainerBooking').where({ groupId: out.bookingGroupId }).first()).status };
}
const SALES = [['custom gym pass', passSale], ['trainer session', sessionSale]];
const approve = p => adminPaymentService.decide({ id: p.payId, decision: 'approve', actorId: 'admin_p1e', reference: `AN${hex(10).toUpperCase()}` });
const heldCount = async p => Number((await db('AuditLog').where({ target: p.target, action: p.action }).count({ n: '*' }))[0].n);

for (const [label, sale] of SALES) {
  test(`E-7 ${label}: paid at an eligible gym it starts; no hold is recorded`, async () => {
    const p = await sale(await partner());
    const out = await approve(p);
    assert.ok(!out.error, JSON.stringify(out));
    assert.deepEqual([await p.state(), await heldCount(p)], [p.live, 0]);
    // Only a held payment may be refunded directly; one that started is still refunded by its own rules.
    assert.equal((await refundService.adminRaise({ body: { paymentRequestId: p.payId, reasonCode: 'payment_error' }, actorId: 'admin_p1e' })).error, 'cancel_instead');
  });

  test(`E-8 ${label}: payment start refused at a suspended gym; AzamPay is never asked`, async () => {
    const gymId = await partner();
    const p = await sale(gymId);
    await suspend(gymId);
    const before = seen.bank.length;
    process.env.AZAMPAY_TRAINER_PRODUCTS = '1';
    const out = await call(payByBank, p.memberId, { id: p.payId, body: { ...BANK, phone: phone() } });
    delete process.env.AZAMPAY_TRAINER_PRODUCTS;
    assert.deepEqual([out.statusCode, out.body.error], [409, 'gym_not_available'], JSON.stringify(out.body));
    assert.equal(seen.bank.length, before);
  });

  test(`E-9 ${label}: money confirmed after the suspension is held once, stays held after reactivation and repeated decisions, and is refunded once`, async () => {
    const gymId = await partner();
    const p = await sale(gymId);
    await suspend(gymId);
    const out = await approve(p);
    assert.ok(!out.error, JSON.stringify(out));
    assert.equal((await db('PaymentRequest').where({ id: p.payId }).first()).status, 'approved', 'the payment stands');
    assert.deepEqual([await p.state(), await heldCount(p)], [p.waiting, 1]);
    const request = await db('PaymentRequest').where({ id: p.payId }).first();
    // The decision applied again, before and after the gym is reactivated (a late callback, an edit of the payment).
    await adminPaymentService.applyPaymentStatusToSubscription(request, 'approved', request.reference);
    await reactivate(gymId);
    for (let i = 0; i < 2; i += 1) await adminPaymentService.applyPaymentStatusToSubscription(request, 'approved', request.reference);
    assert.deepEqual([await p.state(), await heldCount(p)], [p.waiting, 1]);
    const first = await refundService.adminRaise({ body: { paymentRequestId: p.payId, reasonCode: 'payment_error' }, actorId: 'admin_p1e' });
    assert.ok(first.refund, JSON.stringify(first));
    assert.equal(first.refund.amountTzs, request.amountTzs);
    assert.equal((await refundService.adminRaise({ body: { paymentRequestId: p.payId, reasonCode: 'payment_error' }, actorId: 'admin_p1e' })).error, 'refund_already_requested');
  });
}
