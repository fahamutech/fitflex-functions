// Reading a payment QR (GYM_PAYMENT_QR; docs/gym-payment-qr.md). Pure. The sample is the one printed in the Bank of
// Tanzania's TANQR Code Standard 2022; no real merchant's QR is used here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc16, looksLikePaymentQr, readPaymentQr } from '../src/shared/payment-qr.mjs';

const SAMPLE = '00020101021126390014tz.go.bot.tips0105010010208123456785204581453038345802TZ5914YN RESTAURANTS6006DODOMA610541000622103080011234907051100263047D47';
const tag = (id, value) => `${id}${String(value.length).padStart(2, '0')}${value}`;
/** A well-formed QR of a made-up merchant. */
export function paymentQr({ merchant = '12345678', method = '11', name = 'MADE UP GYM', store = null, amount = null, extra = '' } = {}) {
  const open = [
    tag('00', '01'), tag('01', method), tag('26', tag('00', 'tz.go.bot.tips') + tag('01', '01001') + tag('02', merchant)), extra,
    tag('52', '7997'), tag('53', '834'), amount ? tag('54', amount) : '', tag('58', 'TZ'), tag('59', name), tag('60', 'DODOMA'), store ? tag('62', tag('03', store)) : '', '6304',
  ].join('');
  return open + crc16(open);
}
const key = o => { const r = readPaymentQr(paymentQr(o)); assert.equal(r.ok, true); return r.key; };

test('PQ-01 the standard\'s own sample is read, with its checksum', () => {
  const r = readPaymentQr(`  ${SAMPLE}\n`);
  assert.deepEqual([r.ok, r.merchantName, r.last4, r.oneTime, r.acquirer], [true, 'YN RESTAURANTS', '5678', false, '01001']);
  assert.match(r.key, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(r).includes('12345678'), false, 'the merchant number itself is not returned');
});

test('PQ-02 whose QR it is: the merchant and the store count; the name, the amount and the reference do not', () => {
  assert.equal(key({}), key({ name: 'NEW NAME' }));
  assert.equal(key({}), key({ method: '12', amount: '5000' }));
  assert.notEqual(key({}), key({ merchant: '12345679' }));
  assert.notEqual(key({ store: 'MASAKI' }), key({ store: 'MBEZI' }));
  assert.notEqual(key({}), key({ extra: tag('31', tag('00', 'other.network')) }), 'another network on the same QR is another QR');
  assert.equal(readPaymentQr(paymentQr({ extra: tag('31', tag('00', 'other.network')) })).acquirer, null, 'two networks: no single company to name');
});

test('PQ-03 a code made for one payment is marked, by its method or by an amount', () => {
  assert.equal(readPaymentQr(paymentQr({ method: '12' })).oneTime, true);
  assert.equal(readPaymentQr(paymentQr({ amount: '5000' })).oneTime, true);
  assert.equal(readPaymentQr(paymentQr()).oneTime, false);
});

test('PQ-04 anything else is refused, and a damaged one says so', () => {
  for (const no of [null, undefined, 42, {}, '', 'fitflex:gym:g1:sig', 'https://portal.example.test/g/?q=x', '*150*00#', `000201${'9'.repeat(600)}`]) assert.equal(readPaymentQr(no).error, 'not_payment_qr', String(no).slice(0, 30));
  for (const bad of [SAMPLE.slice(0, -1), SAMPLE.replace('7D47', '7D48'), SAMPLE.replace('12345678', '12345679'), SAMPLE.slice(0, 60), '000201', SAMPLE.replace('0102', '0199')]) assert.equal(readPaymentQr(bad).error, 'payment_qr_damaged', bad.slice(-20));
  const none = '0002010102115802TZ6304';
  assert.equal(readPaymentQr(none + crc16(none)).error, 'not_payment_qr', 'no merchant account in it');
  assert.equal(looksLikePaymentQr(SAMPLE), true); assert.equal(looksLikePaymentQr('fitflex:gym:g1:sig'), false);
});
