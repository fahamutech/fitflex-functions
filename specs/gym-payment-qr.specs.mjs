// A gym's own payment QR checks members in (GYM_PAYMENT_QR; docs/gym-payment-qr.md). Through the real routes and guards, on
// the CI database. Made-up merchants only, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { gyms, subscriptions, users } from '../src/bootstrap/collections.mjs';
import { issueGymQr } from '../src/auth/qr-token.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { crc16 } from '../src/shared/payment-qr.mjs';
import { memberScanGymQr } from '../functions/checkins.mjs';
import { adminGymPaymentQrLink, adminGymPaymentQrName, adminGymPaymentQrUnlink, adminGymPaymentQrs } from '../functions/gym-payment-qr.mjs';

const uid = p => `${p}_pq_${randomUUID().slice(0, 8)}`;
const made = { gyms: [], users: [], subs: [] };
const STAFF = { sub: uid('adm'), userType: 'admin', portalUser: true, aclPermissions: ['gyms'] };
const OTHER = { sub: uid('oth'), userType: 'admin', portalUser: true, aclPermissions: ['members'] };
beforeEach(() => { process.env.GYM_PAYMENT_QR = 'true'; });
after(async () => {
  delete process.env.GYM_PAYMENT_QR;
  await db('Checkin').whereIn('gymId', made.gyms).del();
  for (const id of made.subs) await subscriptions.removeAsync(s => s.id === id);
  for (const id of made.users) await users.removeAsync(u => u.id === id);
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id);
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await db.destroy();
});

const tag = (id, value) => `${id}${String(value.length).padStart(2, '0')}${value}`;
function paymentQr({ merchant = String(randomInt(1e9, 9e9)), method = '11', acquirer = '01001' } = {}) {
  const open = `${tag('00', '01')}${tag('01', method)}${tag('26', tag('00', 'tz.go.bot.tips') + tag('01', acquirer) + tag('02', merchant))}${tag('52', '7997')}${tag('53', '834')}${tag('58', 'TZ')}${tag('59', 'MADE UP GYM')}6304`;
  return open + crc16(open);
}
const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, set() { return this; }, setHeader() {}, json(b) { this.body = b; return this; } });
async function call(route, as, { params = {}, body = {} } = {}) {
  const req = { method: route.method.toUpperCase(), headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params, body, query: {} };
  const out = res();
  for (const g of guardList(route.onGuard)) { let ok = false; await g(req, out, () => { ok = true; }); if (!ok) return out; }
  await route.onRequest(req, out);
  return out;
}
const must = out => { assert.equal(out.statusCode, 200, JSON.stringify(out.body)); return out.body; };
const at = () => new Date().toISOString();
async function gym(extra = {}) {
  await gyms.ready; const id = uid('gym'); made.gyms.push(id);
  await gyms.insertAsync({ id, name: `Payment QR ${id}`, tier: 'standard', status: 'active', location: 'Masaki', coordinates: { lat: -6.75, lng: 39.27 }, homepageVisible: true, createdAt: at(), updatedAt: at(), ...extra });
  return id;
}
/** A member with a plan of this gym, so that the ordinary rules let them in. */
async function member(gymId) {
  const sub = uid('mem'); made.users.push(sub);
  await users.insertAsync({ id: sub, userType: 'member', displayName: 'Payment QR', accountStatus: 'active', createdAt: at(), updatedAt: at() });
  if (gymId) {
    const id = uid('sub'); made.subs.push(id);
    await subscriptions.insertAsync({ id, memberId: sub, type: 'direct_sub', status: 'active', homeGymId: gymId, startedAt: new Date(Date.now() - 86_400_000).toISOString(), cycleStartedAt: new Date(Date.now() - 86_400_000).toISOString(), renewsAt: new Date(Date.now() + 20 * 86_400_000).toISOString(), expiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString() });
  }
  return { sub, userType: 'member' };
}
const link = (gymId, qr, as = STAFF) => call(adminGymPaymentQrLink, as, { params: { gymId }, body: { qr } });
const scan = (as, body) => call(memberScanGymQr, as, { body });
const visits = async (gymId) => db('Checkin').where({ gymId });

test('GPQ-01 off: the staff routes do not exist and a payment QR is refused as before; on: staff with `gyms` only', async () => {
  const g = await gym(); const as = await member(g); const qr = paymentQr();
  delete process.env.GYM_PAYMENT_QR;
  for (const r of [adminGymPaymentQrs, adminGymPaymentQrLink, adminGymPaymentQrName, adminGymPaymentQrUnlink]) assert.deepEqual([(await call(r, STAFF, { params: { gymId: g, id: 'x' } })).statusCode], [404]);
  assert.deepEqual((await scan(as, { gymQr: qr })).body, { ok: false, failure: 'invalid_gym_qr' });
  process.env.GYM_PAYMENT_QR = 'true';
  for (const r of [adminGymPaymentQrs, adminGymPaymentQrLink, adminGymPaymentQrName, adminGymPaymentQrUnlink]) {
    assert.equal((await call(r, null, { params: { gymId: g } })).statusCode, 401);
    assert.equal((await call(r, as, { params: { gymId: g } })).statusCode, 403);
    assert.equal((await call(r, OTHER, { params: { gymId: g } })).statusCode, 403);
  }
});

test('GPQ-02 one QR, one gym: linked once, refused at a second gym, free again once removed; the text is not stored', async () => {
  const [a, b] = [await gym(), await gym()]; const merchant = '7001234599'; const qr = paymentQr({ merchant });
  const first = must(await link(a, qr));
  assert.deepEqual([first.already, first.code.merchantName, first.code.last4], [false, 'MADE UP GYM', '4599']);
  assert.equal(must(await link(a, qr)).already, true);
  const no = await link(b, qr);
  assert.deepEqual([no.statusCode, no.body.error, no.body.gym.id], [409, 'payment_qr_linked_elsewhere', a]);
  const rows = await db('GymPaymentQr').where({ gymId: a });
  assert.equal(rows.length, 1); assert.equal(JSON.stringify(rows).includes(merchant), false);
  const log = await db('AuditLog').where({ target: a, action: 'gym_payment_qr_linked' });
  assert.equal(log.length, 1); assert.equal(JSON.stringify(log).includes(merchant), false);
  assert.equal(must(await call(adminGymPaymentQrs, STAFF, { params: { gymId: a } })).codes.length, 1);
  // Another gym's page cannot remove it.
  assert.equal((await call(adminGymPaymentQrUnlink, STAFF, { params: { gymId: b, id: first.code.id } })).statusCode, 404);
  must(await call(adminGymPaymentQrUnlink, STAFF, { params: { gymId: a, id: first.code.id } }));
  assert.equal(must(await link(b, qr)).already, false);
});

test('GPQ-03 what cannot be linked: a FitFlex QR, a damaged one, one made for a single payment, an unknown gym', async () => {
  const g = await gym();
  for (const [qr, error] of [[issueGymQr(g), 'not_payment_qr'], [undefined, 'not_payment_qr'], [`${paymentQr().slice(0, -4)}0000`, 'payment_qr_damaged'], [paymentQr({ method: '12' }), 'payment_qr_one_time']]) {
    const out = await link(g, qr); assert.deepEqual([out.statusCode, out.body.error], [400, error]);
  }
  assert.equal((await link('gym_nope', paymentQr())).statusCode, 404);
});

test('GPQ-04 the member sees the gym first; a visit is recorded only for the gym they confirmed', async () => {
  const [g, other] = [await gym(), await gym()]; const as = await member(g); const qr = paymentQr();
  must(await link(g, qr));
  const seen = must(await scan(as, { gymQr: qr, preview: true }));
  assert.deepEqual([seen.preview, seen.gym.id, seen.gym.location, seen.gym.coordinates], [true, g, 'Masaki', { lat: -6.75, lng: 39.27 }]);
  for (const confirmGymId of [undefined, other, true]) {
    const no = await scan(as, { gymQr: qr, confirmGymId });
    assert.deepEqual([no.statusCode, no.body.failure, no.body.gym.id], [409, 'confirm_gym', g]);
  }
  assert.equal((await visits(g)).length, 0);
  const done = must(await scan(as, { gymQr: qr, confirmGymId: g }));
  assert.deepEqual([done.ok, done.gym.id, 'clientMeta' in done.checkin], [true, g, false]);
  // The same day, the FitFlex QR gives the same visit back: both codes are the same door.
  assert.equal(must(await scan(as, { gymQr: issueGymQr(g) })).idempotent, true);
  const [row, ...more] = await visits(g);
  assert.deepEqual([more.length, row.source, row.clientMeta.code], [0, 'gym_qr_by_member', 'payment_qr']);
});

test('GPQ-05 the ordinary rules still decide, and an unknown QR says so', async () => {
  const g = await gym(); const qr = paymentQr(); must(await link(g, qr));
  const none = await member(null);
  for (const body of [{ gymQr: qr, preview: true }, { gymQr: qr, confirmGymId: g }]) assert.deepEqual([(await scan(none, body)).statusCode, (await scan(none, body)).body.ok], [409, false]);
  for (const preview of [true, false]) {
    const out = await scan(none, { gymQr: paymentQr(), preview });
    assert.deepEqual([out.statusCode, out.body], [404, { ok: false, failure: 'payment_qr_unknown' }]);
  }
  assert.equal((await visits(g)).length, 0);
});

test('GPQ-06 whose QR it is: staff name it, and the next QR of the same bank or company gets the name by itself', async () => {
  const [a, b] = [await gym(), await gym()]; const acquirer = String(randomInt(1e9, 9e9)); const other = String(randomInt(1e9, 9e9));
  const name = (gymId, id, provider, as = STAFF) => call(adminGymPaymentQrName, as, { params: { gymId, id }, body: { provider } });
  const first = must(await link(a, paymentQr({ acquirer }))).code;
  assert.equal(first.provider, null);
  for (const bad of [undefined, '', 'x', 42, '<b>M-Pesa</b>', 'https://x.test', 'M'.repeat(41)]) assert.deepEqual([(await name(a, first.id, bad)).statusCode], [400], String(bad));
  assert.equal((await name(b, first.id, 'M-Pesa')).statusCode, 404, 'not from another gym');
  assert.equal(must(await name(a, first.id, '  CRDB   Bank ')).code.provider, 'CRDB Bank');
  must(await name(a, first.id, 'CRDB Bank'));
  assert.equal((await db('AuditLog').where({ target: a, action: 'gym_payment_qr_named' })).length, 1, 'saving the same name again is no change');
  assert.equal(must(await link(b, paymentQr({ acquirer }))).code.provider, 'CRDB Bank');
  assert.equal(must(await link(b, paymentQr({ acquirer: other }))).code.provider, null);
  const codes = must(await call(adminGymPaymentQrs, STAFF, { params: { gymId: b } })).codes;
  assert.deepEqual(codes.map(c => c.provider).sort(), ['CRDB Bank', null].sort());
  assert.equal('acquirer' in codes[0], false);
  assert.equal(must(await name(a, first.id, null)).code.provider, null);
});
