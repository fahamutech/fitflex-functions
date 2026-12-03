// Architectural guard: PaymentRequest is shared by every product, so every piece of code that reads it must be
// CLASSIFIED here. A new reader makes this spec fail until someone has decided how it treats payments that are
// not member products (today: PARTNER_BILLING, a partner's payment for a partner invoice).
//
// The rule (src/shared/payment-product.mjs): a reader that lists, counts, sums or acts on payments BY MEMBER, or
// on ALL payments, goes through isMemberPayment / memberPaymentsOnly / whereMemberPayment / isPartnerBillingPayment.
// A reader that only follows a product's own reference (a subscription, an order, a booking, an event order,
// a custom pass, or a request id it stored itself) can never meet a partner billing request, and says so here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRODUCT_TYPES, MEMBER_ACCESS_PRODUCTS, productTypeOfPayment, isPartnerBillingPayment, isMemberPayment, memberPaymentsOnly,
} from '../src/shared/payment-product.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HELPERS = /\b(isMemberPayment|memberPaymentsOnly|whereMemberPayment|isPartnerBillingPayment)\b/;

/** Every file that touches payment requests, and how it treats products that are not a member's. */
const READERS = {
  // Lists, sums or acts by member or over everything: MUST use the helpers.
  'src/services/subscription-service.mjs': 'helper',          // a person's pending payments and payment history
  'src/services/admin-member-service.mjs': 'helper',          // the admin's view of a member's payments
  'src/services/admin-payment-service.mjs': 'helper',         // the Payments page list and every decision path
  'src/services/finance-service.mjs': 'helper',               // member income (book-keeping)
  'src/services/account-recovery-service.mjs': 'helper',      // "recent payments" shown when recovering an account
  'src/services/held-payments-service.mjs': 'helper',         // refunding money held for a member payment
  'src/services/refund-service.mjs': 'helper',                // member and admin refund requests by payment id
  // Follows a product's own reference only (subscriptionId, orderId, eventOrderId, bookingGroupId, passPurchaseId, or an id it stored).
  'src/services/member-management-service.mjs': 'by_reference',
  'src/services/b2b-billing-service.mjs': 'by_reference',
  'src/services/communication-analytics-service.mjs': 'by_reference',
  'src/services/events-payment-service.mjs': 'by_reference',
  'src/services/events-refund-service.mjs': 'by_reference',
  'src/services/partner-notifier.mjs': 'by_reference',
  'src/services/refund-clawback-service.mjs': 'by_reference',
  'src/services/segment-service.mjs': 'by_reference',
  'src/services/settlement-service.mjs': 'by_reference',
  'src/services/shop-service.mjs': 'by_reference',
  'src/services/shop-order-store-memory.mjs': 'by_reference',
  'src/services/tier-holders.mjs': 'by_reference',            // by tier; a partner billing request has none
  'src/services/trainer-booking-service.mjs': 'by_reference',
  'src/infra/gym-pass-store-pg.mjs': 'by_reference',
  'src/infra/shop-order-store-pg.mjs': 'by_reference',
  'src/infra/trainer-slot-store-pg.mjs': 'by_reference',
  // The payer's own request by id, then a product allow-list (payableProducts): PARTNER_BILLING is on no list.
  'src/services/mobile-money-service.mjs': 'product_allow_list',
  // Deliberately every product: one transaction reference confirms one payment, whatever it pays for.
  'src/infra/payment-reference-store.mjs': 'all_products_on_purpose',
  'src/shared/manual-payment.mjs': 'all_products_on_purpose',
  // Deliberately every row of the account: erasing an account clears the payer's phone on all of them.
  'src/infra/account-erasure-store-pg.mjs': 'all_products_on_purpose',
  // The partner billing module itself.
  'src/services/partner-billing-service.mjs': 'partner_billing',
  // Wiring and definitions; no query of their own.
  'src/bootstrap/collections.mjs': 'infrastructure',
  'src/bootstrap/services.mjs': 'infrastructure',
  'src/infra/knex-store.mjs': 'infrastructure',
  'src/shared/payment-product.mjs': 'infrastructure',
  'functions/admin-finance.mjs': 'infrastructure',            // hands the collection to financeService.bookKeeping
};

function sources() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.mjs')) out.push(p);
    }
  };
  walk(join(root, 'src'));
  walk(join(root, 'functions'));
  return out;
}
const touchesPayments = text => /\bpaymentRequests\b|['"`]PaymentRequest['"`]|\bpayment_requests\b/.test(text);

test('every reader of PaymentRequest is classified; a new one must be decided before it ships', () => {
  const found = sources().filter(f => touchesPayments(readFileSync(f, 'utf8'))).map(f => relative(root, f)).sort();
  const unclassified = found.filter(f => !Object.hasOwn(READERS, f));
  assert.deepEqual(unclassified, [], 'classify these files in specs/payment-reader-isolation.specs.mjs: do they list payments by member or over everything (then use the helpers in src/shared/payment-product.mjs), or only follow a product reference?');
  const gone = Object.keys(READERS).filter(f => !found.includes(f));
  assert.deepEqual(gone, [], 'these files no longer touch payment requests: remove them from the list');
});

test('readers that list by member or over everything use the central helpers', () => {
  for (const [file, kind] of Object.entries(READERS)) {
    if (kind !== 'helper') continue;
    assert.match(readFileSync(join(root, file), 'utf8'), HELPERS, `${file} must use the helpers in src/shared/payment-product.mjs`);
  }
});

test('no reader tests the raw column: partner billing is recognised in one place', () => {
  for (const file of Object.keys(READERS)) {
    if (['src/shared/payment-product.mjs', 'src/services/partner-billing-service.mjs', 'src/infra/knex-store.mjs'].includes(file)) continue;
    const text = readFileSync(join(root, file), 'utf8');
    assert.equal(/\.partnerNoticeId\b/.test(text), false, `${file}: use isPartnerBillingPayment / isMemberPayment instead of reading partnerNoticeId`);
  }
});

test('classification: partner billing is its own product and is checked before every member product', () => {
  const partner = { id: 'p1', partnerNoticeId: 'ppn_1', memberId: 'u1' };
  assert.equal(productTypeOfPayment(partner), PRODUCT_TYPES.PARTNER_BILLING);
  // Even a row that also carried a member product's reference would never be read as that product.
  for (const extra of [{ eventOrderId: 'e' }, { bookingGroupId: 'b' }, { orderId: 'o' }, { passPurchaseId: 'g' }, { tier: 'basic' }, { gymId: 'g', plan: 'monthly' }, { note: 'trainer_pass' }]) {
    assert.equal(productTypeOfPayment({ ...partner, ...extra }, { type: 'platform_pass' }), PRODUCT_TYPES.PARTNER_BILLING);
  }
  // The member products are unchanged.
  assert.equal(productTypeOfPayment({ eventOrderId: 'e' }), PRODUCT_TYPES.EVENT_ORDER);
  assert.equal(productTypeOfPayment({ bookingGroupId: 'b' }), PRODUCT_TYPES.TRAINER_SERVICE);
  assert.equal(productTypeOfPayment({ orderId: 'o' }), PRODUCT_TYPES.SHOP_ORDER);
  assert.equal(productTypeOfPayment({ passPurchaseId: 'g' }), PRODUCT_TYPES.GYM_SUBSCRIPTION);
  assert.equal(productTypeOfPayment({ subscriptionId: 's' }, { type: 'platform_pass' }), PRODUCT_TYPES.FITFLEX_PASS);
  assert.equal(productTypeOfPayment({ subscriptionId: 's' }, { type: 'direct_sub' }), PRODUCT_TYPES.GYM_SUBSCRIPTION);
  assert.equal(productTypeOfPayment({ subscriptionId: 's' }, { type: 'trainer_pass' }), PRODUCT_TYPES.TRAINER_GYM_PASS);
  assert.equal(productTypeOfPayment({ tier: 'basic' }), PRODUCT_TYPES.FITFLEX_PASS);
  assert.equal(MEMBER_ACCESS_PRODUCTS.includes(PRODUCT_TYPES.PARTNER_BILLING), false);
  assert.deepEqual([isPartnerBillingPayment(partner), isMemberPayment(partner), isMemberPayment({ id: 'm' }), isMemberPayment(null), isPartnerBillingPayment(null)], [true, false, true, false, false]);
  assert.deepEqual(memberPaymentsOnly([partner, { id: 'm1' }, { id: 'm2', orderId: 'o' }]).map(r => r.id), ['m1', 'm2']);
  assert.deepEqual(memberPaymentsOnly(null), []);
});
