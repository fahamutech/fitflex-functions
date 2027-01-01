// Members pay FitFlex's own Lipa Namba by hand and send a proof (LIPA_NAMBA_PAYMENTS; docs/lipa-namba-payments.md). Through the
// real routes and guards, on the CI database. Every message, number and name here is made up, and removed afterwards.
import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { db } from '../src/infra/knex-store.mjs';
import { adminPaymentService, mobileMoneyService, settingsService } from '../src/bootstrap/services.mjs';
import { platformSettings, users } from '../src/bootstrap/collections.mjs';
import { ensureInit } from '../functions/index.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { crc16 } from '../src/shared/payment-qr.mjs';
import { readPaymentSms, validateLipaNambaSettings, withoutBalance } from '../src/shared/lipa-namba.mjs';
import { paymentOptions } from '../functions/mobile-money.mjs';
import { adminPaymentProof, adminPaymentProofFile, memberPaymentProof, memberPaymentProofReceipt } from '../functions/lipa-namba.mjs';

await ensureInit();

const uid = p => `${p}_ln_${randomUUID().slice(0, 8)}`;
const txn = () => `Q${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}7`;
const made = [];
const STAFF = { sub: uid('adm'), userType: 'admin', portalUser: true, aclPermissions: ['payments'] };
const OTHER = { sub: uid('oth'), userType: 'admin', portalUser: true, aclPermissions: ['gyms'] };
const NUMBER = '5123456';
let savedBefore;
before(async () => { savedBefore = settingsService.adminGet().manualPayment ?? null; await setNumber({ lipaNamba: NUMBER, accountName: 'FITFLEX AFRICA', network: 'M-Pesa' }); });
beforeEach(() => { process.env.LIPA_NAMBA_PAYMENTS = 'true'; });
after(async () => {
  delete process.env.LIPA_NAMBA_PAYMENTS;
  await platformSettings.updateAsync(s => s.id === 'platform', { manualPayment: savedBefore });
  await db('AuditLog').whereIn('actor', [...made, STAFF.sub]).del();
  await db('PaymentRequest').whereIn('memberId', made).del();
  await db('Subscription').whereIn('memberId', made).del();
  await db('User').whereIn('id', made).del();
  await db.destroy();
});
function setNumber(manualPayment) { return settingsService.adminUpdate({ body: { manualPayment, reason: 'spec: the Lipa Namba members pay' }, actorId: STAFF.sub }); }

const tag = (id, value) => `${id}${String(value.length).padStart(2, '0')}${value}`;
function paymentQr(method = '11') {
  const open = `${tag('00', '01')}${tag('01', method)}${tag('26', tag('00', 'tz.go.bot.tips') + tag('01', '01001') + tag('02', NUMBER))}${tag('52', '7997')}${tag('53', '834')}${tag('58', 'TZ')}${tag('59', 'FITFLEX AFRICA')}6304`;
  return open + crc16(open);
}
const res = () => ({ statusCode: 200, body: null, headers: {}, status(c) { this.statusCode = c; return this; }, setHeader(k, v) { this.headers[k] = v; }, json(b) { this.body = b; return this; }, end(b) { this.body = b; return this; } });
async function call(route, as, { params = {}, body = {}, file = null } = {}) {
  const headers = as ? { authorization: `Bearer ${sign(as)}` } : {};
  let req = { body };
  if (file) {
    const b = 'ln-boundary';
    req = Readable.from([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), file.data, Buffer.from(`\r\n--${b}--\r\n`)]);
    headers['content-type'] = `multipart/form-data; boundary=${b}`;
  }
  Object.assign(req, { method: route.method.toUpperCase(), headers, params, query: {} });
  const out = res();
  for (const g of guardList(route.onGuard)) { let ok = false; await g(req, out, () => { ok = true; }); if (!ok) return out; }
  await route.onRequest(req, out);
  return out;
}
const must = out => { assert.equal(out.statusCode, 200, JSON.stringify(out.body)); return out.body; };
const at = () => new Date();
/** A member with one unpaid FitFlex Pass of TSh 60,000. */
async function unpaid(over = {}) {
  const sub = uid('mem'); made.push(sub);
  await users.insertAsync({ id: sub, userType: 'member', displayName: 'Lipa Namba', accountStatus: 'active', createdAt: at().toISOString(), updatedAt: at().toISOString() });
  return { as: { sub, userType: 'member' }, id: await request(sub, over) };
}
async function request(memberId, over = {}) {
  const subscriptionId = uid('sub'); const id = uid('pay');
  await db('Subscription').insert({ id: subscriptionId, memberId, type: 'platform_pass', tier: 'basic', status: 'payment_pending', startedAt: at(), cycleStartedAt: at(), renewsAt: at(), expiresAt: at() });
  await db('PaymentRequest').insert({ id, memberId, subscriptionId, tier: 'basic', amountTzs: 60_000, currency: 'TZS', status: 'pending', provider: 'admin_approved', reference: null, requestedAt: at(), ...over });
  return id;
}
const sms = (id, amount = '60,000.00') => `${id} Imethibitishwa. TSh ${amount} imelipwa kwa FITFLEX AFRICA ${NUMBER} tarehe 1/1/27 saa 5:08 PM. Salio lako jipya la M-Pesa ni TSh 812,345.00.`;
const prove = (p, body) => call(memberPaymentProof, p.as, { params: { id: p.id }, body });
const photo = (r = 200) => sharp({ create: { width: 60, height: 90, channels: 3, background: { r, g: Math.floor(Math.random() * 255), b: Math.floor(Math.random() * 255) } } }).jpeg().toBuffer();
const receipt = (p, data, name = 'risiti yangu.jpg') => call(memberPaymentProofReceipt, p.as, { params: { id: p.id }, file: { name, data } });
const row = id => db('PaymentRequest').where({ id }).first();
const approve = (id, reference) => adminPaymentService.decide({ id, decision: 'approve', reference, actorId: STAFF.sub });

// ── reading the SMS ────────────────────────────────────────────────────────

test('LN-01 the transaction ID and the amount are found in messages worded in different ways', () => {
  const cases = [
    ['QGH7XK2L9P Imethibitishwa. TSh 60,000.00 imelipwa kwa FITFLEX AFRICA 5123456 tarehe 1/1/27 saa 5:08 PM.', 'QGH7XK2L9P', 60_000],
    ['QGH7XK2L9PA Confirmed. Tsh60,000.00 paid to FITFLEX AFRICA on 1/1/27. New M-Pesa balance is Tsh4,000.00.', 'QGH7XK2L9PA', 60_000],
    ['Umelipa TSh 60,000 kwa FITFLEX AFRICA. Kumbukumbu Na: 45878712345. Makato TSh 0.', '45878712345', 60_000],
    ['Malipo yamekamilika. Muamala No. MP270101.1708.A12345. Umelipa TZS 60,000 kwa 5123456', 'MP270101.1708.A12345', 60_000],
    ['You have paid 60,000.00 TZS to FITFLEX. TxnID: 99887766554', '99887766554', 60_000],
    ['Namba ya muamala: qgh7xk2l9p', 'QGH7XK2L9P', null],
    ['Transaction ID QGH7XK2L9P, amount Tshs. 60,000', 'QGH7XK2L9P', 60_000],
  ];
  for (const [text, reference, amountTzs] of cases) {
    const read = readPaymentSms(text, { ignore: [NUMBER] });
    assert.deepEqual([read.ok, read.reference, read.amountTzs], [true, reference, amountTzs], text);
  }
});

test('LN-02 a phone number, the Lipa Namba and the amount are never taken for the transaction; a message with neither ID nor amount is refused', () => {
  const read = readPaymentSms('Umelipa TSH60000 kwa 5123456 kutoka 0712345678. Muamala wako umekamilika.', { ignore: [NUMBER] });
  assert.deepEqual([read.ok, read.reference, read.amountTzs], [true, null, 60_000]);
  for (const [text, error] of [['', 'sms_required'], [undefined, 'sms_required'], [{ a: 1 }, 'sms_required'], ['habari yako', 'sms_not_recognised'], ['x'.repeat(1001), 'sms_too_long']]) assert.equal(readPaymentSms(text).error, error);
});

test('LN-03 the balance is taken out before the message is kept, and is never read as the amount', () => {
  for (const text of ['Salio lako jipya la M-Pesa ni TSh 812,345.00.', 'New M-Pesa balance is Tsh812,345.00.', 'Salio: 812,345 TZS']) assert.equal(/812/.test(withoutBalance(text)), false, text);
  assert.equal(readPaymentSms('Salio lako ni TSh 812,345.00. Namba ya muamala QGH7XK2L9P').amountTzs, null);
});

test('LN-04 the details staff save: digits, a name, and a lasting TANQR or none', async () => {
  assert.deepEqual(validateLipaNambaSettings({ lipaNamba: '512-34 56', accountName: ' FitFlex ', network: '', qr: paymentQr() }).value, { lipaNamba: '5123456', accountName: 'FitFlex', network: null, qr: paymentQr() });
  for (const [input, field] of [[{ accountName: 'FitFlex' }, 'lipaNamba'], [{ lipaNamba: 'M-PESA', accountName: 'FitFlex' }, 'lipaNamba'], [{ lipaNamba: NUMBER }, 'accountName'], [{ lipaNamba: NUMBER, accountName: 'FitFlex', qr: 'https://example.com' }, 'qr'], [{ lipaNamba: NUMBER, accountName: 'FitFlex', qr: paymentQr('12') }, 'qr'], ['5123456', 'manualPayment']]) {
    assert.equal(validateLipaNambaSettings(input).field, field, JSON.stringify(input));
  }
  // It always needs a reason: members' money goes there.
  assert.equal((await settingsService.adminUpdate({ body: { manualPayment: null }, actorId: STAFF.sub })).error, 'reason_required');
  assert.equal(settingsService.adminGet().manualPayment.lipaNamba, NUMBER);
});

// ── the routes ─────────────────────────────────────────────────────────────

test('LN-05 off: nothing is offered and nothing is taken; on: a member (and an admin, for the portal) sees the number, nobody else does', async () => {
  const p = await unpaid();
  delete process.env.LIPA_NAMBA_PAYMENTS;
  assert.equal('lipaNamba' in must(await call(paymentOptions, p.as)), false);
  for (const r of [memberPaymentProof, memberPaymentProofReceipt]) assert.equal((await call(r, p.as, { params: { id: p.id } })).statusCode, 404);
  process.env.LIPA_NAMBA_PAYMENTS = 'true';
  const shown = must(await call(paymentOptions, p.as)).lipaNamba;
  assert.deepEqual([shown.number, shown.accountName, shown.network, shown.qr, shown.products], [NUMBER, 'FITFLEX AFRICA', 'M-Pesa', null, ['FITFLEX_PASS', 'GYM_SUBSCRIPTION']]);
  assert.equal('lipaNamba' in must(await call(paymentOptions, { sub: 'x', userType: 'trainer' })), false);
  assert.equal(must(await call(paymentOptions, STAFF)).lipaNamba.number, NUMBER);
  for (const r of [memberPaymentProof, memberPaymentProofReceipt]) assert.equal((await call(r, null, { params: { id: p.id } })).statusCode, 401);
  for (const r of [adminPaymentProof, adminPaymentProofFile]) for (const as of [null, p.as, OTHER]) assert.ok([401, 403].includes((await call(r, as, { params: { id: p.id } })).statusCode));
});

test('LN-06 a pasted SMS: nothing is activated, staff see it without the balance, and approving records its transaction', async () => {
  const p = await unpaid(); const id = txn();
  const out = must(await prove(p, { kind: 'sms', text: sms(id) }));
  assert.deepEqual([out.paymentRequest.status, out.found], ['pending', { reference: id, amountTzs: 60_000, amountMatches: true }]);
  assert.equal((await db('Subscription').where({ memberId: p.as.sub }).first()).status, 'payment_pending');
  const { proof } = must(await call(adminPaymentProof, STAFF, { params: { id: p.id } }));
  assert.deepEqual([proof.kind, proof.reference, proof.amountTzs, proof.expectedTzs, proof.amountMatches, proof.hasFile], ['sms', id, 60_000, 60_000, true, false]);
  assert.equal(proof.smsText.includes('812'), false);
  const listed = (await adminPaymentService.list({ status: 'pending' })).find(r => r.id === p.id);
  assert.deepEqual([listed.memberReference, listed.proofKind, Boolean(listed.proofAt), 'smsText' in listed], [id, 'sms', true, false]);
  const done = await approve(p.id);
  assert.deepEqual([done.paymentRequest?.status, done.paymentRequest?.reference], ['approved', id], JSON.stringify(done));
  assert.equal((await db('Subscription').where({ memberId: p.as.sub }).first()).status, 'active');
  // The SMS and the ID are in no audit row of the member's own.
  const log = JSON.stringify(await db('AuditLog').where({ actor: p.as.sub, target: p.id }));
  assert.equal(log.includes('payment_proof_submitted'), true); assert.equal(log.includes(id), false);
});

test('LN-07 a receipt: cleaned, private, and approved only with the transaction staff found', async () => {
  const p = await unpaid(); const data = await photo();
  const out = must(await receipt(p, data));
  assert.deepEqual([out.paymentRequest.proofKind, out.paymentRequest.memberReference, out.found.amountMatches], ['receipt', null, null]);
  const file = await call(adminPaymentProofFile, STAFF, { params: { id: p.id } });
  assert.deepEqual([file.statusCode, file.headers['Content-Type'], file.headers['Cache-Control'], Buffer.isBuffer(file.body)], [200, 'image/jpeg', 'no-store, private', true]);
  assert.deepEqual(await approve(p.id), { error: 'reference_required', status: 400 });
  assert.equal((await approve(p.id, txn())).paymentRequest.status, 'approved');
  const other = await unpaid();
  for (const [bad, error] of [[Buffer.from('not a picture at all'), 'unsupported_file_type'], [Buffer.from('%PDF-1.4 /JavaScript (x)'), 'pdf_with_active_content']]) assert.deepEqual([(await receipt(other, bad)).body.error], [error]);
  // The same file for another payment.
  const again = await receipt(other, data);
  assert.deepEqual([again.statusCode, again.body.error], [409, 'payment_proof_used']);
});

test('LN-08 one transaction pays one request, however it is sent', async () => {
  const [a, b] = [await unpaid(), await unpaid()]; const id = txn();
  must(await prove(a, { kind: 'transaction_id', transactionId: id.toLowerCase() }));
  for (const body of [{ kind: 'sms', text: sms(id) }, { kind: 'transaction_id', transactionId: `${id.slice(0, 4)}-${id.slice(4)}` }]) {
    const no = await prove(b, body); assert.deepEqual([no.statusCode, no.body], [409, { error: 'payment_proof_used' }]);
  }
  assert.equal((await row(b.id)).proofAt, null);
  // An SMS with no ID in it is the same SMS too.
  const noId = `Umelipa TSh 60,000 kwa FITFLEX AFRICA saa ${randomUUID().replace(/[^a-f]/g, '')}.`;
  const c = await unpaid();
  must(await prove(b, { kind: 'sms', text: noId }));
  assert.equal((await prove(c, { kind: 'sms', text: noId.toUpperCase().replace(/ /g, '  ') })).body.error, 'payment_proof_used');
  // Rejected: the transaction is free again.
  await adminPaymentService.decide({ id: a.id, decision: 'reject', actorId: STAFF.sub });
  must(await prove(c, { kind: 'transaction_id', transactionId: id }));
});

test('LN-09 two members send the same transaction at the same moment: one is taken', async () => {
  const people = await Promise.all([unpaid(), unpaid(), unpaid()]); const id = txn();
  const outs = await Promise.all(people.map(p => prove(p, { kind: 'sms', text: sms(id) })));
  assert.deepEqual(outs.map(o => o.statusCode).sort(), [200, 409, 409]);
});

test('LN-10 a wrong proof can be corrected until staff verify or decide', async () => {
  const p = await unpaid(); const [wrong, right] = [txn(), txn()];
  must(await prove(p, { kind: 'transaction_id', transactionId: wrong }));
  must(await receipt(p, await photo()));
  assert.deepEqual([(await row(p.id)).memberReference, (await row(p.id)).proofKind], [null, 'receipt']);
  must(await prove(p, { kind: 'sms', text: sms(right, '50,000') }));
  const { proof } = must(await call(adminPaymentProof, STAFF, { params: { id: p.id } }));
  assert.deepEqual([proof.kind, proof.hasFile, proof.reference, proof.amountMatches], ['sms', false, right, false]);
  assert.equal((await call(adminPaymentProofFile, STAFF, { params: { id: p.id } })).statusCode, 404);
  await db('PaymentRequest').where({ id: p.id }).update({ verifiedBy: STAFF.sub, verifiedAt: at() });
  assert.equal((await prove(p, { kind: 'sms', text: sms(txn()) })).body.error, 'payment_already_verified');
  await db('PaymentRequest').where({ id: p.id }).update({ status: 'rejected' });
  assert.equal((await prove(p, { kind: 'sms', text: sms(txn()) })).body.error, 'payment_not_pending');
});

test('LN-11 only the member\'s own pass or gym payment, and not while a phone prompt is out', async () => {
  const [a, b] = [await unpaid(), await unpaid()];
  assert.equal((await call(memberPaymentProof, b.as, { params: { id: a.id }, body: { kind: 'sms', text: sms(txn()) } })).statusCode, 404);
  const shop = await request(a.as.sub, { subscriptionId: null, tier: null, orderId: uid('ord') });
  assert.equal((await call(memberPaymentProof, a.as, { params: { id: shop }, body: { kind: 'sms', text: sms(txn()) } })).body.error, 'not_payable_this_way');
  for (const body of [{}, { kind: 'cash' }, { kind: 'receipt' }, { kind: 'transaction_id' }, { kind: 'transaction_id', transactionId: 'abc' }]) assert.equal((await prove(a, body)).statusCode, 400);
  const old = txn();
  await db('PaymentRequest').where({ id: a.id }).update({ provider: 'azampay', reference: old, promptedAt: at() });
  assert.equal((await prove(a, { kind: 'sms', text: sms(txn()) })).body.error, 'payment_in_progress');
  // Given up: staff now confirm it by hand, and the old prompt's transaction is not forgotten.
  await db('PaymentRequest').where({ id: a.id }).update({ promptedAt: new Date(Date.now() - 60 * 60_000) });
  must(await prove(a, { kind: 'sms', text: sms(txn()) }));
  const now = await row(a.id);
  assert.deepEqual([now.provider, now.reference, now.supersededReferences], ['admin_approved', null, [old]]);
});

test('LN-12 after a proof the phone is not asked to pay again, whatever was sent', async () => {
  const p = await unpaid(); must(await receipt(p, await photo()));
  const out = await mobileMoneyService.pay({ memberId: p.as.sub, paymentRequestId: p.id, phone: '0712345678' });
  assert.ok(['manual_payment_submitted', 'feature_disabled'].includes(out.error), JSON.stringify(out));
});

test('LN-13 guessing is stopped: five refused duplicates, or ten proofs, in an hour', async () => {
  const [a, b] = [await unpaid(), await unpaid()]; const id = txn();
  must(await prove(a, { kind: 'transaction_id', transactionId: id }));
  for (let i = 0; i < 5; i += 1) assert.equal((await prove(b, { kind: 'transaction_id', transactionId: id })).statusCode, 409);
  assert.deepEqual([(await prove(b, { kind: 'sms', text: sms(txn()) })).statusCode], [429]);
  for (let i = 0; i < 9; i += 1) must(await prove(a, { kind: 'transaction_id', transactionId: txn() }));
  assert.equal((await prove(a, { kind: 'transaction_id', transactionId: txn() })).statusCode, 429);
});
