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
  'src/services/acquisition-service.mjs': 'helper',           // acquisition report: "has an approved member payment" per new member (a count, no amounts)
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
  'src/services/gym-cash-book-service.mjs': 'by_reference',     // a gym's sales: JOIN Subscription ON p.subscriptionId / GymPassPurchase ON p.passPurchaseId
  'src/services/gym-plan-sales-service.mjs': 'by_reference',    // a gym's plans sold in the app: the same two joins
  'src/services/gym-pass-sale-service.mjs': 'by_reference',     // a pass sold in the owner's book: the one payment whose id it made itself
  'src/infra/gym-pass-store-pg.mjs': 'by_reference',
  'src/infra/shop-order-store-pg.mjs': 'by_reference',
  'src/infra/trainer-slot-store-pg.mjs': 'by_reference',
  // P5c gate (R-15): found by the wider detector (aliased query builders). Each joins a product table on its own key.
  'src/services/automation-service.mjs': 'by_reference',            // failed direct-gym-plan payments: JOIN Subscription ON p.subscriptionId
  'src/services/shop-reconciliation-service.mjs': 'by_reference',   // shop orders: JOIN ShopOrder ON p.orderId / p."orderId" = o.id
  'src/services/trainer-outcome-reconciliation.mjs': 'by_reference', // trainer bookings: JOIN ON b.paymentRequestId
  // The payer's own request by id, then a product allow-list (payableProducts): PARTNER_BILLING is on no list.
  'src/services/mobile-money-service.mjs': 'product_allow_list',
  'src/services/lipa-namba-service.mjs': 'product_allow_list',   // LIPA_NAMBA_PRODUCTS: a FitFlex Pass and a gym's own plans
  // Member transaction references (R-13): every member product, never a partner billing row (separate namespace).
  // One provider transaction paying two products is refused by the database (payment_reference_cross_product_guard).
  'src/infra/payment-reference-store.mjs': 'helper',
  'src/shared/manual-payment.mjs': 'helper',
  // Deliberately every row of the account: erasing an account clears the payer's phone on all of them.
  'src/infra/account-erasure-store-pg.mjs': 'all_products_on_purpose',
  // The partner billing module itself.
  'src/services/partner-billing-service.mjs': 'partner_billing',
  // P5c: writes the decided PARTNER_BILLING request of a provider-verified notice (partnerNoticeId set); reads none.
  'src/services/partner-provider-payment-service.mjs': 'partner_billing',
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
/** Comments removed, so a mention in prose is not a reader. */
const code = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
// P5c gate (R-15): also aliased query builders ('PaymentRequest as p'), quoted identifiers in raw SQL ("PaymentRequest")
// and SQL text that names the table after FROM / JOIN / UPDATE / INTO.
const READER_PATTERNS = [
  /\bpaymentRequests\b/, /['"`]PaymentRequest['"`]/, /\bpayment_requests\b/,
  /['"`]PaymentRequest\s+(as\s+)?\w+['"`]/i, /"PaymentRequest"/, /['"`][^'"`\n]*\b(from|join|update|into)\s+"?PaymentRequest"?\b/i,
];
const touchesPayments = text => READER_PATTERNS.slice(0, 3).some(r => r.test(text)) || READER_PATTERNS.some(r => r.test(code(text)));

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

test('R-15 the detector sees aliases, raw SQL and quoted identifiers', () => {
  for (const sample of [
    "db('PaymentRequest as p').join('Subscription as s', 's.id', 'p.subscriptionId')",
    "db('TrainerBooking as b').join('PaymentRequest as p', 'p.id', 'b.paymentRequestId')",
    'db.raw(`select 1 from "PaymentRequest" p where p.status = ?`)',
    "trx.raw('UPDATE \"PaymentRequest\" SET note = ?')",
    "knex.from('PaymentRequest')",
  ]) assert.equal(touchesPayments(sample), true, sample);
  assert.equal(touchesPayments('// PaymentRequest as p is mentioned in a comment only'), false);
});

// Every aliased or raw query in a by_reference reader must FILTER or JOIN on the product key it follows (a key that is
// only selected does not count): a join/where call whose own arguments name the key, or SQL ON/WHERE naming it.
const KEY = '(subscriptionId|orderId|eventOrderId|bookingGroupId|passPurchaseId|paymentRequestId|partnerNoticeId)';
const FOLLOWS_KEY = [
  new RegExp(`\\b(join|leftJoin|innerJoin|where|andWhere|whereIn|whereRaw|whereNotNull)\\(\\s*[^()]*${KEY}`),
  new RegExp(`\\b(ON|on|WHERE|where|AND|and)\\b[^;()\\n]*${KEY}`),
  /\b(whereIn|where)\(\s*['"`](p\.)?id['"`]/, /\bwhere\(\s*\{\s*(['"`]p\.id['"`]|id)\b/,
];
test('R-15 every aliased or raw PaymentRequest query in a by_reference reader filters or joins on a product key', () => {
  let inspected = 0;
  for (const [file, kind] of Object.entries(READERS)) {
    if (kind !== 'by_reference') continue;
    const text = code(readFileSync(join(root, file), 'utf8'));
    for (const m of text.matchAll(/['"`]PaymentRequest\s+(as\s+)?\w+['"`]|"PaymentRequest"/gi)) {
      const end = text.indexOf(';', m.index);
      const stmt = text.slice(Math.max(0, text.lastIndexOf(';', m.index) + 1), end < 0 ? m.index + 600 : end);
      inspected += 1;
      assert.ok(FOLLOWS_KEY.some(r => r.test(stmt)), `${file}: a PaymentRequest query does not filter or join on a product key:\n${stmt.trim().slice(0, 300)}`);
    }
  }
  assert.ok(inspected >= 13, `expected to inspect at least 13 queries, inspected ${inspected}`);
});

// Database objects that read PaymentRequest (triggers, functions, views) are classified too: they run for every product.
const DB_OBJECTS = {
  'partner_observation_guard_trg': 'observation test guard; refuses writes while observation is on, every product alike',
  'zz_paymentrequest_gym_must_be_commercial': 'gym-bound member payments only (gymId); a partner billing row has no gymId',
  'payment_reference_cross_product_trg': 'R-13: one provider transaction approves one payment across products, on purpose',
};
const DB_FUNCTIONS = {
  payment_reference_cross_product_guard: 'R-13 trigger function: one provider transaction approves one payment across products, on purpose',
};
test('R-15 every trigger on PaymentRequest is classified', async () => {
  if (process.env.FITFLEX_USE_CI_DB !== '1') return;
  const { db } = await import('../src/infra/knex-store.mjs');
  const { rows } = await db.raw(`select tgname from pg_trigger where tgrelid = '"PaymentRequest"'::regclass and not tgisinternal order by 1`);
  assert.deepEqual(rows.map(r => r.tgname).sort(), Object.keys(DB_OBJECTS).sort(), 'classify every trigger on PaymentRequest in DB_OBJECTS');
  const views = await db.raw(`select schemaname || '.' || viewname as v from pg_views where definition ilike '%paymentrequest%'`);
  assert.deepEqual(views.rows, [], 'a view over PaymentRequest must be classified here before it ships');
  // Review F9: materialized views and database functions (on any table) that read PaymentRequest are classified too.
  const mviews = await db.raw(`select matviewname from pg_matviews where definition ilike '%paymentrequest%'`);
  assert.deepEqual(mviews.rows, [], 'a materialized view over PaymentRequest must be classified here before it ships');
  const fns = await db.raw(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosrc ilike '%"PaymentRequest"%' order by 1`);
  assert.deepEqual(fns.rows.map(r => r.proname), Object.keys(DB_FUNCTIONS).sort(), 'classify every database function that reads PaymentRequest in DB_FUNCTIONS');
});
