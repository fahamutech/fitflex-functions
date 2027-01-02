// Partner monetisation · P4 Billing, invoicing and subscription lifecycle (docs/partner-billing-api.md).
// - Every switch defaults to off; each one gates only its own part; nothing restricts a partner.
// - Money: integer arithmetic, explicit TEST tax configurations, inclusive and exclusive prices, rounding.
// - Charges: one per source key; exemptions, commitments, discounts and conflicts are weighed first.
// - Invoices: numbered once under a lock, never twice for one charge, immutable once issued, TEST only.
// - Payment notices: verified by one person, approved by another, through adminPaymentService.decide.
// - Allocation: exact, partial, overpayment, void / lapsed / already-paid invoices, reversal.
// - Activation exactly once; a failed activation keeps the money records and can be retried.
// - Lifecycle: trial, renewal (early and late), grace, expiry, cancellation, downgrade; idempotent runs.
// - Adjustments need a second person; partners see only their own; books reconcile.
// Routes are mounted the way bfast does, against the real Postgres store (CI database only).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { ensureInit } from '../functions/index.mjs';
import { partnerBillingService as billing, partnerBillingLifecycle as lifecycle, partnerPlanService, adminPaymentService, adminMemberService, mobileMoneyService, subscriptionService, refundService, heldPaymentsService, financeService, paymentRequests } from '../src/bootstrap/services.mjs';
import {
  PROPOSED_TEST_POLICY, taxOn, priceCharge, invoiceTotals, divRound, decideCharge, addMonths, periodEnd, allocatePayment, referenceKey, canTransition,
  SUBSCRIPTION_TRANSITIONS, normalisePolicy, ageingBucket, unusedDays, unusedValue, TEST_DOCUMENT_NOTICE,
} from '../src/shared/partner-billing.mjs';
import { productTypeOfPayment, PRODUCT_TYPES, MEMBER_ACCESS_PRODUCTS } from '../src/shared/payment-product.mjs';
import * as flagFns from '../src/shared/feature-flags.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'partner billing specs run only with FITFLEX_USE_CI_DB=1');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const tag = () => randomUUID().replace(/-/g, '').slice(0, 8);
const DAY = 86_400_000;
const FLAGS = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_PLANS_ENFORCE', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS', 'PARTNER_BILLING_JOBS', 'PARTNER_BILLING_NOTIFICATIONS', 'PARTNER_BILLING_PROVIDER', 'MONEY_SECOND_APPROVER'];
const C = '/admin/partner-commercial';
const B = '/admin/partner-billing';
const today = () => new Date().toISOString().slice(0, 10);

const made = { users: [], plans: [], gyms: [] };
async function user(userType, extra = {}) {
  const id = uid(userType.slice(0, 3));
  await db('User').insert({ id, userType, displayName: `PB ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
const P = {}; const A = {}; const PLAN = {};
let server; let base;

async function api(method, url, claims, body) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await res.arrayBuffer());
  let parsed = buf.toString('utf8');
  try { parsed = JSON.parse(parsed); } catch { /* not JSON */ }
  return { status: res.status, body: parsed, raw: buf, headers: res.headers };
}
const get = (url, claims = A.view) => api('GET', `${B}${url}`, claims);
const post = (url, body, claims = A.billing) => api('POST', `${B}${url}`, claims, body ?? {});
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };

/** A financial request made by the right maker and approved by the right checker. */
async function approved(kind, payload, { reason = 'Spec financial reason', config = false } = {}) {
  const r = ok(await post('/requests', { kind, payload, reason }, config ? A.cfgMaker : A.adjMaker), 201);
  return ok(await post(`/requests/${r.request.id}/decide`, { decision: 'approve' }, config ? A.cfgChecker : A.adjApprover)).request;
}
async function commercial(kind, payload) {
  const r = await api('POST', `${C}/requests`, A.cfgMaker, { kind, payload, reason: 'Spec commercial reason' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const d = await api('POST', `${C}/requests/${r.body.request.id}/decision`, A.cfgChecker, { decision: 'approve' });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  return d.body.request;
}
/** An operational TEST plan with one approved version and TEST prices (the owner's proposed figures). */
async function pricedPlan(partnerType, rank, prices) {
  const created = await api('POST', `${C}/plans`, A.cfgMaker, { partnerType, key: `pb_${tag()}`, name: `PB ${partnerType} r${rank}`, rank });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  made.plans.push(created.body.plan.id);
  const draft = await api('POST', `${C}/plans/${created.body.plan.id}/versions`, A.cfgMaker, { priceTzs: 0, billingPeriod: null, entitlements: { features: {}, limits: {} } });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  await commercial('plan_version_publish', { versionId: draft.body.version.id });
  for (const [billingPeriod, priceTzs] of Object.entries(prices)) await approved('plan_price_set', { planVersionId: draft.body.version.id, billingPeriod, priceTzs }, { config: true });
  return { planId: created.body.plan.id, versionId: draft.body.version.id };
}
/**
 * A partner with its own billing account. P7.0 final integration §2 (30 Dec 2026): an admin may only start a plan, charge or
 * add-on for a gym owner who holds billing authority, so a gym owner here owns one TEST gym and is designated as its billing
 * owner through the approved two-person request (`designated: false` leaves the owner undesignated).
 */
const partner = async (userType, jurisdiction = 'TZ-TEST', { designated = true } = {}) => {
  let gymId = null;
  if (userType === 'gym_operator') {
    gymId = uid('gym');
    await db('Gym').insert({ id: gymId, name: `PB gym ${gymId.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
    made.gyms.push(gymId);
  }
  const id = await user(userType, userType === 'vendor' ? { approvalStatus: 'approved' } : gymId ? { gymId, gymIds: [gymId] } : {});
  if (gymId && designated) { await commercial('billing_owner_set', { gymId, ownerUserId: id, commitmentsReviewed: true }); partnerPlanService.invalidate(); }
  const subjectType = { trainer: 'trainer', vendor: 'vendor', gym_operator: 'gym_owner' }[userType];
  if (jurisdiction) ok(await post('/accounts/tax-jurisdiction', { subjectType, subjectId: id, jurisdiction }));
  return { subjectType, subjectId: id, claims: { sub: id, userType }, ...(gymId ? { gymId } : {}) };
};
const accountId = async p => (await db('PartnerBillingAccount').where({ subjectType: p.subjectType, subjectId: p.subjectId }).first()).id;
const subscribe = (p, versionId, billingPeriod = 'monthly') => post('/subscriptions', { subjectType: p.subjectType, subjectId: p.subjectId, planVersionId: versionId, billingPeriod });
/** Subscribe, issue the invoice → { subscription, invoice }. */
async function invoiced(p, versionId, billingPeriod = 'monthly') {
  const s = ok(await subscribe(p, versionId, billingPeriod), 201);
  const issued = ok(await post(`/invoices/${s.invoice.id}/issue`));
  return { subscription: s.subscription, invoice: issued.invoice, charge: s.charge };
}
let refSeq = 0;
const reference = () => `PBREF${Date.now()}${refSeq += 1}`;
/** A verified, approved payment → the decide response. */
async function pay(invoiceId, amountTzs, { ref = reference(), decide = true } = {}) {
  const n1 = ok(await post(`/invoices/${invoiceId}/payment-notices`, { amountTzs, method: 'bank_transfer', reference: ref, paidOn: today() }, A.verifier), 201);
  ok(await post(`/payment-notices/${n1.notice.id}/verify`, { note: 'seen on statement' }, A.verifier2));
  if (!decide) return n1.notice;
  return ok(await post(`/payment-notices/${n1.notice.id}/decide`, { decision: 'approve' }, A.approver));
}
const subRow = id => db('PartnerSubscription').where({ id }).first();
/** Lifecycle runs in these tests are narrowed to the subscriptions under test, so one test's clock does not move another's. */
const RUN = { ids: [] };
const only = (...ids) => { RUN.ids = ids; };
const run = at => lifecycle.runLifecycle({ at, subscriptionIds: RUN.ids });

before(async () => {
  for (const f of FLAGS) delete process.env[f];
  const admin = async (acl) => { const id = await user('admin', acl ? { portalUser: true, aclPermissions: acl } : {}); return { sub: id, userType: 'admin', ...(acl ? { portalUser: true, aclPermissions: acl } : {}) }; };
  A.view = await admin(['partner_finance_view']);
  A.billing = await admin(['partner_billing']);
  A.verifier = await admin(['partner_billing_verify']);
  A.verifier2 = await admin(['partner_billing_verify']);
  A.approver = await admin(['partner_billing_approve']);
  A.approver2 = await admin(['partner_billing_approve']);
  A.both = await admin(['partner_billing_verify', 'partner_billing_approve']);
  A.adjMaker = await admin(['partner_finance_adjust']);
  A.adjMaker2 = await admin(['partner_finance_adjust']);
  A.adjApprover = await admin(['partner_finance_approve']);
  A.cfgMaker = await admin(['partner_commercial']);
  A.cfgChecker = await admin(['partner_commercial_approve']);
  A.auditor = await admin(['audit']);
  A.payments = await admin(['payments']);
  A.super = await admin(null);
  A.super2 = await admin(null);

  const functionsDir = path.join(root, 'functions');
  const functions = {};
  for (const file of fs.readdirSync(functionsDir).filter(f => f.endsWith('.mjs') && f !== 'index.mjs').sort()) {
    const mod = await import(path.join(functionsDir, file));
    for (const [name, d] of Object.entries(mod)) if (d && typeof d === 'object' && (d.onRequest || d.onGuard)) functions[`${file}:${name}`] = d;
  }
  P.functions = functions;
  const app = express();
  app.use(express.json());
  mountGuards(Object.keys(functions).filter(k => functions[k].onGuard), functions, app);
  mountHttpRoutes(Object.keys(functions).filter(k => functions[k].onRequest), functions, app);
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;

  on();
  // TEST configuration, each approved by a second person: policy, three tax configurations, plans and prices.
  await approved('billing_policy_publish', { rules: PROPOSED_TEST_POLICY }, { config: true });
  await approved('tax_policy_publish', { jurisdiction: 'TZ-TEST', treatment: 'standard', rateBps: 1800, pricesIncludeTax: false, level: 'line', rounding: 'half_up', registration: { legalName: 'TEST ONLY', taxId: 'TEST-000', vatNumber: 'TEST-000' } }, { config: true });
  await approved('tax_policy_publish', { jurisdiction: 'TZ-TESTINC', treatment: 'standard', rateBps: 1800, pricesIncludeTax: true, level: 'invoice', rounding: 'half_even' }, { config: true });
  await approved('tax_policy_publish', { jurisdiction: 'TZ-TESTNONE', treatment: 'not_registered' }, { config: true });
  PLAN.trainerGrowth = await pricedPlan('trainer', 20, { monthly: 15000, quarterly: 42000, annual: 150000 });
  PLAN.trainerPro = await pricedPlan('trainer', 30, { monthly: 35000 });
  PLAN.gymGrowth = await pricedPlan('gym', 20, { monthly: 35000 });
  PLAN.vendorGrowth = await pricedPlan('vendor', 20, { monthly: 25000 });
});

function on() {
  for (const f of FLAGS) delete process.env[f];
  for (const f of ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS', 'PARTNER_BILLING_JOBS', 'PARTNER_BILLING_NOTIFICATIONS']) process.env[f] = '1';
  partnerPlanService.invalidate();
}
beforeEach(on);

after(async () => {
  for (const f of FLAGS) delete process.env[f];
  const staff = made.users;
  const accounts = await db('PartnerBillingAccount').whereIn('subjectId', staff).pluck('id');
  const finReq = await db('PartnerFinancialRequest').whereIn('requestedBy', staff).pluck('id');
  const comReq = await db('PartnerCommercialRequest').whereIn('requestedBy', staff).pluck('id');
  const invoicesOf = await db('PartnerInvoice').whereIn('billingAccountId', accounts).pluck('id');
  await db('PaymentRequest').whereIn('memberId', staff).del();
  await db('PartnerSubscriptionAgreement').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingNotification').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingEvent').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('actorId', staff).orWhereIn('refId', finReq)).del();
  await db('PartnerFinancialAdjustment').whereIn('billingAccountId', accounts).del();
  await db('PartnerCreditEntry').whereIn('billingAccountId', accounts).del();
  await db('PartnerCreditNote').whereIn('billingAccountId', accounts).del();
  await db('PartnerPaymentAllocation').whereIn('billingAccountId', accounts).del();
  await db('PartnerUnappliedCase').whereIn('billingAccountId', accounts).del();
  if (await db.schema.hasTable('PartnerReversalReconciliation')) await db('PartnerReversalReconciliation').whereIn('billingAccountId', accounts).del();
  await db('PartnerPaymentNotice').whereIn('billingAccountId', accounts).del();
  await db('PartnerInvoiceLine').whereIn('invoiceId', invoicesOf).del();
  await db('PartnerCharge').whereIn('billingAccountId', accounts).update({ invoiceId: null });
  await db('PartnerInvoice').whereIn('id', invoicesOf).del();
  await db('PartnerCharge').whereIn('billingAccountId', accounts).del();
  await db('PartnerPlanPrice').whereIn('requestedBy', staff).del();
  await db('PartnerSubscriptionEvent').where(b => b.whereIn('actor', staff).orWhereIn('approver', staff).orWhereIn('requestId', comReq)).del();
  await db('PartnerCommercialArrangement').whereIn('requestedBy', staff).del();
  await db('PartnerSubscription').whereIn('billingAccountId', accounts).del();
  await db('PartnerGymBillingOwner').whereIn('gymId', made.gyms).del();
  await db('PartnerTaxPolicyVersion').whereIn('requestedBy', staff).del();
  await db('PartnerBillingPolicyVersion').whereIn('requestedBy', staff).del();
  await db('PartnerFinancialRequest').whereIn('id', finReq).del();
  await db('PartnerCommercialRequest').whereIn('id', comReq).del();
  if (await db.schema.hasTable('PartnerTaxJurisdictionAssignment')) await db('PartnerTaxJurisdictionAssignment').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingAccount').whereIn('id', accounts).del();
  await db('PartnerPlanVersion').whereIn('planId', made.plans).del();
  await db('PartnerPlan').whereIn('id', made.plans).del();
  await db('AuditLog').whereIn('actor', staff).del();
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await new Promise(resolve => server.close(resolve));
  await db.destroy();
});

// ── Switches ────────────────────────────────────────────────────────────────
test('every billing switch defaults to off, and each one needs the engine switch', () => {
  for (const f of FLAGS) delete process.env[f];
  const fns = ['partnerBillingOn', 'partnerBillingInvoicingOn', 'partnerBillingPaymentsOn', 'partnerBillingJobsOn', 'partnerBillingNotificationsOn', 'partnerBillingProviderOn'];
  for (const f of fns) assert.equal(flagFns[f](), false, `${f} must be off by default`);
  // The engine needs the two earlier switches; the others need the engine.
  process.env.PARTNER_BILLING = '1';
  assert.equal(flagFns.partnerBillingOn(), false);
  process.env.PARTNER_PLANS = '1'; process.env.PARTNER_COMMERCIAL = '1';
  assert.equal(flagFns.partnerBillingOn(), true);
  for (const f of fns.slice(1)) assert.equal(flagFns[f](), false);
  delete process.env.PARTNER_BILLING;
  for (const [env, f] of [['PARTNER_BILLING_INVOICING', 'partnerBillingInvoicingOn'], ['PARTNER_BILLING_PAYMENTS', 'partnerBillingPaymentsOn'], ['PARTNER_BILLING_JOBS', 'partnerBillingJobsOn']]) {
    process.env[env] = '1';
    assert.equal(flagFns[f](), false, `${env} alone does nothing`);
  }
  // Enforcement is a separate switch and stays capped at shadow.
  process.env.PARTNER_PLANS_ENFORCE = 'enforce';
  assert.notEqual(flagFns.partnerPlansEnforceMode(), 'off');
});

test('flag off: every billing route is 404 before sign-in; the job and the run do nothing', async () => {
  delete process.env.PARTNER_BILLING;
  const routes = Object.entries(P.functions).filter(([k, d]) => k.startsWith('partner-billing.mjs:') && d.path);
  assert.ok(routes.length >= 35, `expected the billing routes, found ${routes.length}`);
  for (const [, d] of routes) {
    const url = d.path.replace(/:[A-Za-z]+/g, 'x');
    const r = await api(d.method.toUpperCase(), url, null, d.method === 'get' ? undefined : {});
    assert.equal(r.status, 404, `${d.method} ${d.path}`);
    assert.deepEqual(r.body, { error: 'feature_disabled' });
  }
  assert.deepEqual(await lifecycle.runLifecycle(), { status: 200, ran: false, reason: 'lifecycle_disabled' });
  process.env.PARTNER_BILLING = '1'; delete process.env.PARTNER_BILLING_JOBS;
  assert.equal((await lifecycle.runLifecycle()).ran, false);
  const job = P.functions['partner-billing.mjs:partnerBillingLifecycleJob'] || (await import('../functions/partner-billing.mjs')).partnerBillingLifecycleJob;
  const before = Number((await db('PartnerBillingEvent').count('* as n').first()).n);
  await job.onJob();
  assert.equal(Number((await db('PartnerBillingEvent').count('* as n').first()).n), before);
});

test('each switch gates only its own part: invoices stay drafts, notices are refused, the run is skipped', async () => {
  const p = await partner('trainer');
  delete process.env.PARTNER_BILLING_INVOICING;
  const s = ok(await subscribe(p, PLAN.trainerGrowth.versionId), 201);
  assert.equal(s.invoice.status, 'draft');
  assert.deepEqual((await post(`/invoices/${s.invoice.id}/issue`)).body, { error: 'invoice_issuance_disabled' });
  process.env.PARTNER_BILLING_INVOICING = '1';
  ok(await post(`/invoices/${s.invoice.id}/issue`));
  delete process.env.PARTNER_BILLING_PAYMENTS;
  assert.deepEqual((await post(`/invoices/${s.invoice.id}/payment-notices`, { amountTzs: 1, method: 'other', reference: 'ABCD1', paidOn: today() }, A.verifier)).body, { error: 'payment_verification_disabled' });
  const sw = ok(await get('/configuration')).switches;
  assert.deepEqual({ e: sw.billingEngine, i: sw.invoiceIssuance, p: sw.manualPaymentVerification, f: sw.featureEnforcement, live: sw.liveCharging, cap: sw.enforcementCeiling, cls: sw.documentClass, prov: sw.paymentProvider },
    { e: true, i: true, p: false, f: false, live: false, cap: 'shadow', cls: 'test', prov: false });
});

// ── Permissions ─────────────────────────────────────────────────────────────
test('who may do what: finance is separate from configuration, makers from checkers, partners and members never', async () => {
  const p = await partner('trainer');
  for (const who of [A.view, A.billing, A.verifier, A.approver, A.adjMaker, A.adjApprover, A.super]) assert.equal((await get('/overview', who)).status, 200);
  for (const who of [A.cfgMaker, A.cfgChecker, A.payments, A.auditor]) assert.equal((await get('/overview', who)).status, 403);
  assert.equal((await get('/events', A.auditor)).status, 200);
  assert.equal((await get('/overview', p.claims)).status, 403);
  assert.equal((await get('/overview', { sub: await user('member'), userType: 'member' })).status, 403);
  assert.equal((await api('GET', `${B}/overview`, null)).status, 401);
  // Only the billing administrator runs subscriptions and invoices.
  for (const who of [A.view, A.verifier, A.approver, A.adjMaker, A.adjApprover, A.cfgMaker]) assert.equal((await subscribeAs(who, p)).status, 403);
  // Configuration kinds need the commercial scopes; finance kinds need the finance scopes. Neither can do the other's.
  const policy = { kind: 'billing_policy_publish', payload: { rules: PROPOSED_TEST_POLICY }, reason: 'Spec reason here' };
  const credit = { kind: 'account_credit', payload: { subjectType: p.subjectType, subjectId: p.subjectId, amountTzs: 1000 }, reason: 'Spec reason here' };
  assert.equal((await post('/requests', policy, A.adjMaker)).status, 403);
  assert.equal((await post('/requests', credit, A.cfgMaker)).status, 403);
  assert.equal((await post('/requests', credit, A.adjApprover)).status, 403);
  const made1 = ok(await post('/requests', credit, A.adjMaker), 201).request;
  assert.equal(made1.area, 'finance');
  assert.equal((await post(`/requests/${made1.id}/decide`, { decision: 'approve' }, A.cfgChecker)).status, 403);
  assert.equal((await post(`/requests/${made1.id}/decide`, { decision: 'approve' }, A.adjMaker)).status, 403);
  // A super-admin holds every scope and still cannot decide their own request; the database refuses it too.
  const own = ok(await post('/requests', { ...credit, payload: { ...credit.payload, amountTzs: 1001 } }, A.super), 201).request; // not a duplicate of made1 (R-14)
  assert.deepEqual((await post(`/requests/${own.id}/decide`, { decision: 'approve' }, A.super)).body, { error: 'cannot_decide_own_request' });
  await assert.rejects(db('PartnerFinancialRequest').where({ id: own.id }).update({ status: 'approved', decidedBy: A.super.sub, decidedAt: new Date() }), /partner_fin_request_other_person_ck/);
  ok(await post(`/requests/${own.id}/decide`, { decision: 'approve' }, A.super2));
  // A decided request cannot be rewritten, and a reason is always needed.
  await assert.rejects(db('PartnerFinancialRequest').where({ id: own.id }).update({ reason: 'changed later' }), /decided financial request cannot be changed/);
  assert.deepEqual((await post('/requests', { ...credit, reason: 'x' }, A.adjMaker)).body, { error: 'reason_required' });
  ok(await post(`/requests/${made1.id}/decide`, { decision: 'reject', note: 'not supported by a document' }, A.adjApprover));
});
const subscribeAs = (who, p) => post('/subscriptions', { subjectType: p.subjectType, subjectId: p.subjectId, planVersionId: PLAN.trainerGrowth.versionId, billingPeriod: 'monthly' }, who);

// ── Money ───────────────────────────────────────────────────────────────────
test('money is exact: integer arithmetic, explicit tax configurations, inclusive and exclusive, every rounding rule', () => {
  const excl = { treatment: 'standard', rateBps: 1800, pricesIncludeTax: false, rounding: 'half_up' };
  assert.deepEqual(taxOn(35000, excl), { netTzs: 35000, taxTzs: 6300, grossTzs: 41300, rateBps: 1800, treatment: 'standard' });
  const incl = taxOn(35000, { ...excl, pricesIncludeTax: true });
  assert.deepEqual([incl.netTzs, incl.taxTzs, incl.grossTzs], [29661, 5339, 35000]);
  // No tax is ever assumed: without a standard-rated configuration the tax is nil.
  for (const t of [null, { treatment: 'exempt', rateBps: 0 }, { treatment: 'zero_rated', rateBps: 0 }, { treatment: 'not_registered', rateBps: 0 }]) assert.equal(taxOn(75000, t).taxTzs, 0);
  // Rounding: 0.5 goes up, to even, down or up as configured. 25 × 18% = 4.5.
  assert.deepEqual(['half_up', 'half_even', 'down', 'up'].map(r => taxOn(25, { ...excl, rounding: r }).taxTzs), [5, 4, 4, 5]);
  assert.equal(String(divRound(7n, 2n, 'half_even')), '4');
  // Values a float would get wrong stay exact.
  const big = priceCharge({ quantity: 3, unitPriceTzs: 333_333_333, discountPercent: 33, policy: excl });
  assert.equal(big.subtotalTzs, 999_999_999);
  assert.equal(big.discountTzs, 329_999_999); // 33% rounded down: never more than was promised
  assert.equal(big.netTzs + big.taxTzs, big.grossTzs);
  assert.equal(big.taxTzs, 120_600_000);
  // Invoice-level tax: lines always add up to the invoice total.
  const lines = [1, 2, 3].map(() => ({ quantity: 1, unitPriceTzs: 33, discountTzs: 0, ...(({ netTzs, taxTzs, grossTzs }) => ({ netTzs, taxTzs, grossTzs }))(taxOn(33, excl)) }));
  const t = invoiceTotals(lines, { ...excl, level: 'invoice' });
  assert.equal(t.taxTzs, taxOn(99, excl).taxTzs);
  assert.equal(t.lines.reduce((s, l) => s + l.grossTzs, 0), t.totalTzs);
  assert.equal(t.netTzs + t.taxTzs, t.totalTzs);
  assert.equal(referenceKey(' tx-12 ab '), 'TX12AB');
  assert.equal(normalisePolicy({ ...PROPOSED_TEST_POLICY, proration: 'daily' }).field, 'proration');
  assert.equal(normalisePolicy({ ...PROPOSED_TEST_POLICY, graceDays: 7.5 }).field, 'graceDays');
});

test('calendar: months keep their anchor day across short months, in East Africa Time', () => {
  // Starts on the 31st: February's last day, then the 31st again.
  assert.equal(addMonths('2027-01-31T09:00:00Z', 1).toISOString(), '2027-02-28T09:00:00.000Z');
  assert.equal(addMonths('2027-02-28T09:00:00Z', 1, 31).toISOString(), '2027-03-31T09:00:00.000Z');
  assert.equal(addMonths('2027-03-31T09:00:00Z', 1, 31).toISOString(), '2027-04-30T09:00:00.000Z');
  assert.equal(addMonths('2028-01-30T09:00:00Z', 1).toISOString(), '2028-02-29T09:00:00.000Z'); // leap year
  assert.equal(addMonths('2027-01-29T09:00:00Z', 1).toISOString(), '2027-02-28T09:00:00.000Z');
  // 22:30 UTC on the 30th is already the 31st in Dar es Salaam: the anchor is the local day.
  assert.equal(addMonths('2027-12-30T22:30:00Z', 2).toISOString(), '2028-02-28T22:30:00.000Z');
  assert.equal(periodEnd('2027-01-15T06:00:00Z', 'quarterly').toISOString(), '2027-04-15T06:00:00.000Z');
  assert.equal(periodEnd('2027-01-15T06:00:00Z', 'annual').toISOString(), '2028-01-15T06:00:00.000Z');
  const d = unusedDays('2027-01-01T00:00:00Z', '2027-01-31T00:00:00Z', '2027-01-21T00:00:00Z');
  assert.deepEqual(d, { total: 30, left: 10 });
  assert.equal(unusedValue(35000, d), 11666);
  assert.equal(ageingBucket(new Date(Date.now() - 45 * DAY)), 'd31_60');
  assert.equal(ageingBucket(new Date(Date.now() + DAY)), 'not_due');
});

test('state machine: only the listed transitions exist; allocation never exceeds the payment or the balance', () => {
  assert.ok(canTransition('payment_pending', 'active') && canTransition('grace', 'expired') && canTransition('active', 'past_due'));
  for (const [from, to] of [['expired', 'active'], ['cancelled', 'active'], ['trialing', 'grace'], ['payment_pending', 'grace'], ['grace', 'cancelled']]) assert.equal(canTransition(from, to), false, `${from} → ${to}`);
  assert.deepEqual(Object.keys(SUBSCRIPTION_TRANSITIONS).sort(), ['active', 'cancelled', 'expired', 'grace', 'past_due', 'payment_pending', 'trialing']);
  const inv = { status: 'issued', totalTzs: 41300, paidTzs: 0, creditedTzs: 0, lapsedAt: null };
  assert.deepEqual(allocatePayment(41300, inv), [{ target: 'invoice', amountTzs: 41300, reason: 'exact' }]);
  assert.deepEqual(allocatePayment(20000, inv), [{ target: 'invoice', amountTzs: 20000, reason: 'partial' }]);
  assert.deepEqual(allocatePayment(50000, inv), [{ target: 'invoice', amountTzs: 41300, reason: 'overpayment' }, { target: 'account_credit', amountTzs: 8700, reason: 'overpayment' }]);
  assert.deepEqual(allocatePayment(41300, { ...inv, status: 'void' }), [{ target: 'account_credit', amountTzs: 41300, reason: 'invoice_void' }]);
  assert.deepEqual(allocatePayment(41300, { ...inv, lapsedAt: new Date() }), [{ target: 'account_credit', amountTzs: 41300, reason: 'invoice_lapsed' }]);
  assert.deepEqual(allocatePayment(100, { ...inv, status: 'paid', paidTzs: 41300 }), [{ target: 'account_credit', amountTzs: 100, reason: 'invoice_already_paid' }]);
  // Commercial terms: a commitment, then an exemption, then the single best discount; a conflict holds the charge.
  const disc = (id, percent, extra = {}) => ({ arrangementId: id, kind: 'discount', terms: { percent, charges: ['plan'] }, ...extra });
  assert.equal(decideCharge({ chargeKind: 'plan', terms: [disc('a', 10), disc('b', 25)] }).discountPercent, 25);
  assert.equal(decideCharge({ chargeKind: 'plan', terms: [disc('a', 10), { arrangementId: 'x', kind: 'fee_exemption', terms: { charges: ['plan'] } }] }).outcome, 'waived');
  assert.equal(decideCharge({ chargeKind: 'one_time', terms: [disc('a', 50)] }).discountPercent, 0);
  assert.equal(decideCharge({ chargeKind: 'plan', terms: [], conflicts: [{ any: 1 }] }).outcome, 'held');
  assert.equal(decideCharge({ chargeKind: 'plan', coveredByCommitment: 'arr1' }).reason, 'commitment');
});

// ── Configuration ───────────────────────────────────────────────────────────
test('configuration is versioned, approved and TEST only; the simulation plans can never be priced', async () => {
  const cfg = ok(await get('/configuration'));
  assert.equal(cfg.currentPolicy.rules.trialDays, 30);
  assert.equal(cfg.currentPolicy.rules.graceDays, 7);
  assert.ok(cfg.policies.every(p => p.isTest && p.requestedBy !== p.approvedBy));
  assert.ok(cfg.taxPolicies.some(t => t.jurisdiction === 'TZ-TEST' && t.rateBps === 1800 && t.inForce));
  const mine = cfg.prices.filter(p => p.planVersionId === PLAN.trainerGrowth.versionId && p.inForce).map(p => [p.billingPeriod, p.priceTzs]).sort();
  assert.deepEqual(mine, [['annual', 150000], ['monthly', 15000], ['quarterly', 42000]]);
  // A new price closes the old one; the history stays.
  const plan = await pricedPlan('vendor', 25, { monthly: 60000 });
  await approved('plan_price_set', { planVersionId: plan.versionId, billingPeriod: 'monthly', priceTzs: 55000 }, { config: true });
  const rows = await db('PartnerPlanPrice').where({ planVersionId: plan.versionId }).orderBy('createdAt');
  assert.deepEqual(rows.map(r => [Number(r.priceTzs), r.effectiveTo === null]), [[60000, false], [55000, true]]);
  // The Basic / Growth / Pro proposals are simulation drafts.
  const sim = await db('PartnerPlan as p').join('PartnerPlanVersion as v', 'v.planId', 'p.id').where('p.purpose', 'simulation').first('v.id');
  assert.ok(sim, 'the P3 simulation plans exist');
  const refused = await post('/requests', { kind: 'plan_price_set', payload: { planVersionId: sim.id, billingPeriod: 'monthly', priceTzs: 35000 }, reason: 'Spec reason here' }, A.cfgMaker);
  assert.equal(refused.status, 409);
  assert.ok(['simulation_plan', 'plan_version_not_approved'].includes(refused.body.error));
  const p = await partner('gym_operator');
  assert.equal((await post('/subscriptions', { ...p, planVersionId: sim.id, billingPeriod: 'monthly' })).status, 409);
  // Nothing real can be stored: the database refuses a non-test document of every kind.
  for (const table of ['PartnerInvoice', 'PartnerCharge', 'PartnerPlanPrice', 'PartnerTaxPolicyVersion', 'PartnerBillingPolicyVersion']) {
    const row = await db(table).first('id');
    await assert.rejects(db(table).where({ id: row.id }).update({ isTest: false }), /test_only_ck|cannot be rewritten/, table);
  }
  // No tax is assumed: an account with no tax jurisdiction cannot be charged at all.
  const untaxed = await partner('trainer', null);
  assert.equal((await subscribe(untaxed, PLAN.trainerGrowth.versionId)).body.error, 'tax_configuration_missing');
  assert.equal((await post('/accounts/tax-jurisdiction', { ...untaxed, jurisdiction: 'TZ-NOPE' })).body.error, 'tax_configuration_missing');
});

// ── Charges ─────────────────────────────────────────────────────────────────
test('charges: a subscription charge and an approved one-time charge; one obligation per source, however often it is asked', async () => {
  const p = await partner('gym_operator');
  const s = ok(await subscribe(p, PLAN.gymGrowth.versionId), 201);
  assert.equal(s.subscription.status, 'payment_pending');
  assert.deepEqual([s.charge.sourceType, s.charge.status, s.charge.unitPriceTzs, s.charge.netTzs, s.charge.taxTzs, s.charge.grossTzs, s.charge.taxRateBps, s.charge.currency],
    ['subscription_activation', 'invoiced', 35000, 35000, 6300, 41300, 1800, 'TZS']);
  assert.equal(s.charge.sourceKey, `subscription:${s.subscription.id}:activation`);
  assert.equal(s.charge.commercialSource.outcome, 'charge');
  assert.deepEqual((await subscribe(p, PLAN.gymGrowth.versionId)).body, { error: 'payment_already_pending' });
  await assert.rejects(db('PartnerCharge').insert({ ...(await db('PartnerCharge').where({ id: s.charge.id }).first()), id: uid('pch'), invoiceId: null, commercialSource: '{}' }), /partnercharge_sourcekey_unique/);
  // The ledger call itself is idempotent: the same source key returns the same row.
  const account = await db('PartnerBillingAccount').where({ id: s.charge.billingAccountId }).first();
  const again = await db.transaction(trx => billing.internals.createCharge(trx, { account, sourceType: 'subscription_activation', sourceKey: s.charge.sourceKey, description: 'x', unitPriceTzs: 1, actor: 'spec' }));
  assert.deepEqual([again.created, again.charge.id], [false, s.charge.id]);
  // One-time charge: nothing exists until a second person approves; then exactly one charge.
  const asked = ok(await post('/requests', { kind: 'one_time_charge', payload: { ...p, description: 'TEST onboarding service', unitPriceTzs: 20000, quantity: 2 }, reason: 'Spec one-time service' }, A.adjMaker), 201).request;
  assert.equal((await db('PartnerCharge').where({ sourceKey: `one_time:${asked.id}` })).length, 0);
  const done = ok(await post(`/requests/${asked.id}/decide`, { decision: 'approve' }, A.adjApprover)).request;
  const charge = await db('PartnerCharge').where({ id: done.result.refId }).first();
  assert.deepEqual([charge.sourceType, charge.status, Number(charge.netTzs), Number(charge.taxTzs), Number(charge.grossTzs), charge.requestId], ['one_time', 'pending', 40000, 7200, 47200, asked.id]);
  assert.deepEqual((await post(`/requests/${asked.id}/decide`, { decision: 'approve' }, A.adjApprover)).body, { error: 'already_decided', requestStatus: 'approved' });
  // 'usage' is a charge source, not a request kind.
  assert.equal((await post('/requests', { kind: 'usage', payload: {}, reason: 'Spec reason here' }, A.adjMaker)).status, 400);
  // P4c: usage charges exist now, raised only by closing a usage period (specs/partner-usage.specs.mjs).
  const list = ok(await get(`/charges?subjectId=${p.subjectId}`));
  assert.equal(list.rows.length, 2);
  assert.ok(list.isTestData && list.rows.every(r => r.isTest && r.partner.subjectId === p.subjectId));
});

test('commercial arrangements come first: exemptions and commitments prevent the charge, the best discount applies, conflicts are held', async () => {
  // A fee exemption on plan charges: the subscription starts with nothing to pay and nothing invoiced.
  const exempt = await partner('trainer');
  await commercial('arrangement_create', { scope: 'account', subjectType: exempt.subjectType, subjectId: exempt.subjectId, kind: 'fee_exemption', terms: { charges: ['plan'] }, startsAt: new Date(Date.now() - DAY).toISOString(), title: `PB exempt ${tag()}` });
  partnerPlanService.invalidate();
  const s1 = ok(await subscribe(exempt, PLAN.trainerGrowth.versionId), 201);
  assert.deepEqual([s1.subscription.status, s1.charge.status, s1.charge.statusReason, s1.charge.grossTzs, s1.invoice], ['active', 'waived', 'exemption', 0, null]);
  assert.equal((await db('PartnerInvoice').where({ billingAccountId: s1.charge.billingAccountId })).length, 0);
  // …and a one-time charge is still chargeable: the exemption covers plan charges only.
  const ot = await approved('one_time_charge', { ...exempt, description: 'TEST setup', unitPriceTzs: 5000 });
  assert.equal(ot.result.chargeStatus, 'pending');

  // A protected commitment that already gives the plan: selling it again is refused outright.
  const founder = await partner('trainer');
  await commercial('arrangement_create', { scope: 'account', subjectType: founder.subjectType, subjectId: founder.subjectId, kind: 'plan_grant', terms: { planVersionId: PLAN.trainerPro.versionId }, protected: true, agreementRef: 'TEST-FP-001', startsAt: new Date(Date.now() - DAY).toISOString(), title: `PB founder ${tag()}` });
  partnerPlanService.invalidate();
  const refused = await subscribe(founder, PLAN.trainerGrowth.versionId);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'covered_by_commercial_arrangement');
  assert.equal((await db('PartnerCharge').where({ billingAccountId: await accountId(founder) })).length, 0, 'nothing is left behind by the refusal');
  assert.equal((await db('PartnerSubscription').where({ billingAccountId: await accountId(founder) })).length, 0);

  // Two discounts overlap: the higher one applies, once; both are written on the charge.
  const disc = await partner('trainer');
  for (const percent of [10, 25]) await commercial('arrangement_create', { scope: 'account', subjectType: disc.subjectType, subjectId: disc.subjectId, kind: 'discount', terms: { percent, charges: ['plan'] }, startsAt: new Date(Date.now() - DAY).toISOString(), title: `PB disc ${percent} ${tag()}` });
  partnerPlanService.invalidate();
  const s3 = ok(await subscribe(disc, PLAN.trainerPro.versionId), 201);
  assert.deepEqual([s3.charge.unitPriceTzs, s3.charge.discountTzs, s3.charge.netTzs, s3.charge.taxTzs, s3.charge.grossTzs], [35000, 8750, 26250, 4725, 30975]);
  assert.equal(s3.charge.commercialSource.discountPercent, 25);
  assert.equal(s3.charge.commercialSource.weighed.length, 2);
  assert.deepEqual([s3.invoice.subtotalTzs, s3.invoice.discountTzs, s3.invoice.totalTzs], [35000, 8750, 30975]);
});

// ── Invoices ────────────────────────────────────────────────────────────────
test('invoices: draft and preview, issue once, sequential numbers, immutable afterwards, TEST and never a fiscal receipt', async () => {
  const p = await partner('vendor');
  const s = ok(await subscribe(p, PLAN.vendorGrowth.versionId), 201);
  assert.deepEqual([s.invoice.status, s.invoice.number, s.invoice.totalTzs, s.invoice.balanceTzs, s.invoice.isFiscalReceipt, s.invoice.documentClass], ['draft', null, 29500, 0, false, 'test']);
  const preview = ok(await get(`/invoices/${s.invoice.id}`));
  assert.equal(preview.lines.length, 1);
  assert.deepEqual([preview.lines[0].netTzs, preview.lines[0].taxTzs, preview.lines[0].grossTzs], [25000, 4500, 29500]);
  assert.equal(preview.invoice.billTo.subjectId, p.subjectId);
  assert.equal(preview.invoice.taxSnapshot.testConfiguration, true);
  const pdf = await get(`/invoices/${s.invoice.id}/pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(pdf.raw.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.raw.length > 1500);
  assert.match(TEST_DOCUMENT_NOTICE, /Not a valid fiscal receipt/);

  const issued = ok(await post(`/invoices/${s.invoice.id}/issue`)).invoice;
  assert.match(issued.number, /^TEST-INV-\d{4}-\d{6}$/);
  assert.deepEqual([issued.status, issued.balanceTzs, issued.issuedBy], ['issued', 29500, A.billing.sub]);
  assert.equal(Math.round((new Date(issued.dueAt) - new Date(issued.issuedAt)) / DAY), PROPOSED_TEST_POLICY.invoiceDueDays);
  assert.deepEqual((await post(`/invoices/${s.invoice.id}/issue`)).body, { error: 'invoice_already_issued', number: issued.number });
  assert.deepEqual((await post(`/invoices/${s.invoice.id}/discard`)).body, { error: 'invoice_already_issued' });
  // Issued: neither the invoice nor its lines can be rewritten or removed, by anyone, in the database.
  for (const patch of [{ totalTzs: 1 }, { number: 'TEST-INV-0000-000000' }, { dueAt: new Date() }, { billTo: JSON.stringify({ name: 'someone else' }) }, { status: 'draft', number: null }]) {
    await assert.rejects(db('PartnerInvoice').where({ id: issued.id }).update(patch), /cannot be rewritten|cannot go back to draft|partner_invoice_number_ck/, JSON.stringify(patch));
  }
  await assert.rejects(db('PartnerInvoiceLine').where({ invoiceId: issued.id }).update({ grossTzs: 1 }), /Lines of an issued invoice/);
  await assert.rejects(db('PartnerInvoiceLine').insert({ id: uid('pil'), invoiceId: issued.id, chargeId: (await db('PartnerCharge').whereNull('invoiceId').first('id'))?.id || s.charge.id, position: 2, description: 'x', quantity: 1 }), /Lines of an issued invoice|unique/);
  // A charge is invoiced once: nothing is left to invoice, and the line's charge is unique.
  assert.deepEqual((await post('/invoices', { billingAccountId: issued.billingAccountId })).body, { error: 'nothing_to_invoice' });
  assert.deepEqual((await post('/invoices', { billingAccountId: issued.billingAccountId, chargeIds: [s.charge.id] })).body, { error: 'nothing_to_invoice' });
});

test('invoice numbers are unique and gapless under concurrency; a charge cannot be invoiced twice at once', async () => {
  const partners = await Promise.all(Array.from({ length: 8 }, () => partner('trainer')));
  const drafts = [];
  for (const p of partners) drafts.push(ok(await subscribe(p, PLAN.trainerGrowth.versionId), 201).invoice.id);
  const results = await Promise.all(drafts.map(id => post(`/invoices/${id}/issue`)));
  assert.ok(results.every(r => r.status === 200), JSON.stringify(results.map(r => r.body)));
  const numbers = results.map(r => Number(r.body.invoice.number.slice(-6))).sort((a, b) => a - b);
  assert.equal(new Set(numbers).size, 8, 'every number is different');
  assert.equal(numbers[7] - numbers[0], 7, 'and they are consecutive: no number was skipped or shared');
  // Two people issue the same draft at the same moment: one number is used, one request is refused.
  const one = ok(await subscribe(await partner('trainer'), PLAN.trainerGrowth.versionId), 201).invoice.id;
  const race = await Promise.all([post(`/invoices/${one}/issue`), post(`/invoices/${one}/issue`), post(`/invoices/${one}/issue`)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409, 409]);
  const counter = Number((await db('PartnerInvoiceNumberCounter').where('series', 'like', 'TEST-INV-%').first()).lastNumber);
  assert.equal(counter, numbers[7] + 1, 'the refused attempts took no number');
  // Two drafts for the same pending charge at the same moment: one invoice.
  const p = await partner('gym_operator');
  await approved('one_time_charge', { ...p, description: 'TEST service', unitPriceTzs: 10000 });
  const acc = await accountId(p);
  const both = await Promise.all([post('/invoices', { billingAccountId: acc }), post('/invoices', { billingAccountId: acc }), post('/invoices', { billingAccountId: acc })]);
  assert.deepEqual(both.map(r => r.status).sort(), [201, 409, 409]);
  assert.equal((await db('PartnerInvoice').where({ billingAccountId: acc })).length, 1);
});

// ── Payments ────────────────────────────────────────────────────────────────
test('a payment notice activates nothing; it is verified by one person and approved by another, on the existing payment path', async () => {
  const p = await partner('trainer');
  const { subscription, invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const ref = reference();
  const notice = ok(await post(`/invoices/${invoice.id}/payment-notices`, { amountTzs: invoice.totalTzs, method: 'bank_transfer', reference: ref, paidOn: today(), evidenceRef: 'TEST-SLIP-1' }, A.both), 201).notice;
  assert.deepEqual([notice.status, notice.submittedRole, notice.activationStatus], ['submitted', 'admin', 'none']);
  assert.equal((await subRow(subscription.id)).status, 'payment_pending');
  // It is a pending request of the isolated product on the existing payment table.
  const request = await db('PaymentRequest').where({ id: notice.paymentRequestId }).first();
  assert.deepEqual([request.status, request.provider, request.partnerNoticeId, request.memberId, request.amountTzs], ['pending', 'admin_approved', notice.id, p.subjectId, invoice.totalTzs]);
  assert.equal(productTypeOfPayment(request), PRODUCT_TYPES.PARTNER_BILLING);
  assert.equal(MEMBER_ACCESS_PRODUCTS.includes(PRODUCT_TYPES.PARTNER_BILLING), false);
  // Not approvable before verification; the person who sent it cannot verify it; the verifier cannot approve it.
  assert.equal((await post(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, A.approver)).body.error, 'verification_required');
  assert.deepEqual((await post(`/payment-notices/${notice.id}/verify`, {}, A.both)).body, { error: 'cannot_verify_own_notice' });
  assert.equal((await post(`/payment-notices/${notice.id}/verify`, {}, A.approver)).status, 403);
  ok(await post(`/payment-notices/${notice.id}/verify`, { note: 'on the statement' }, A.verifier));
  assert.equal((await subRow(subscription.id)).status, 'payment_pending', 'verification alone activates nothing');
  assert.deepEqual((await post(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, A.both)).body, { error: 'cannot_approve_own_notice' });
  assert.equal((await post(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, A.verifier)).status, 403);
  const selfCheck = await billing.decideNotice({ id: notice.id, decision: 'approve', actor: A.verifier.sub });
  assert.equal(selfCheck.error, 'cannot_approve_own_verification');
  // A super-admin who verified cannot approve either.
  const p2 = await partner('trainer');
  const second = await invoiced(p2, PLAN.trainerGrowth.versionId);
  const n2 = ok(await post(`/invoices/${second.invoice.id}/payment-notices`, { amountTzs: second.invoice.totalTzs, method: 'cheque', reference: reference(), paidOn: today() }, A.verifier), 201).notice;
  ok(await post(`/payment-notices/${n2.id}/verify`, {}, A.super));
  assert.deepEqual((await post(`/payment-notices/${n2.id}/decide`, { decision: 'approve' }, A.super)).body, { error: 'cannot_approve_own_verification' });
  await assert.rejects(db('PartnerPaymentNotice').where({ id: n2.id }).update({ status: 'approved', decidedBy: A.super.sub }), /partner_notice_people_ck/);

  // The generic payment routes cannot decide, edit, verify or change it: the partner billing module only.
  const generic = `/admin/payment-requests/${notice.paymentRequestId}`;
  assert.deepEqual((await api('POST', `${generic}/decision`, A.payments, { decision: 'approve' })).body, { error: 'use_partner_billing' });
  assert.deepEqual((await api('POST', `${generic}/decision`, A.super, { decision: 'reject', note: 'x' })).body, { error: 'use_partner_billing' });
  assert.equal((await api('POST', generic, A.super, { status: 'approved' })).body.error, 'use_partner_billing');
  for (const call of [adminPaymentService.verify({ id: request.id, actorId: A.super.sub }), adminPaymentService.requestChange({ id: request.id, status: 'approved', reason: 'x', actorId: A.super.sub }), adminPaymentService.confirmChange({ id: request.id, actorId: A.super.sub }), adminPaymentService.update({ id: request.id, status: 'approved', actorId: A.super.sub })]) {
    assert.ok(['use_partner_billing', 'feature_disabled'].includes((await call).error));
  }
  assert.equal((await adminPaymentService.decide({ id: request.id, decision: 'approve', actorId: A.super.sub, automated: true, channel: 'partner_billing' })).error, 'use_partner_billing');
  assert.equal((await db('PaymentRequest').where({ id: request.id }).first()).status, 'pending');
  assert.equal((await subRow(subscription.id)).status, 'payment_pending');
  // The same holds with the two-admin switch of the payment path on.
  process.env.MONEY_SECOND_APPROVER = '1';
  assert.equal((await billing.decideNotice({ id: notice.id, decision: 'approve', actor: A.verifier.sub })).error, 'cannot_approve_own_verification');
  delete process.env.MONEY_SECOND_APPROVER;

  // Approved by a different person: paid, activated, audited — in the admin payments list as PARTNER_BILLING.
  const done = ok(await post(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, A.approver));
  assert.deepEqual([done.notice.status, done.notice.decidedBy, done.notice.activationStatus, done.invoice.status, done.invoice.paidTzs, done.invoice.balanceTzs], ['approved', A.approver.sub, 'done', 'paid', invoice.totalTzs, 0]);
  const active = await subRow(subscription.id);
  assert.equal(active.status, 'active');
  assert.equal(new Date(active.currentPeriodEnd).toISOString(), periodEnd(active.currentPeriodStart, 'monthly', active.anchorDay).toISOString());
  const listed = (await adminPaymentService.list({ productType: PRODUCT_TYPES.PARTNER_BILLING })).find(r => r.id === request.id);
  assert.deepEqual([listed.status, listed.productType, listed.decidedBy], ['approved', 'PARTNER_BILLING', A.approver.sub]);
  const audits = await db('AuditLog').where({ target: notice.id }).pluck('action');
  assert.deepEqual(audits.sort(), ['partner_payment_notice_approved', 'partner_payment_notice_submitted', 'partner_payment_notice_verified']);
  assert.ok((await db('AuditLog').where({ target: request.id, action: 'payment_approved' }).first()), 'the payment path wrote its own audit row too');
  assert.deepEqual((await post(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, A.approver2)).body.error, 'already_decided');
  // It never appears as a member payment, and AzamPay does not offer it.
  assert.equal((await adminMemberService.payments(p.subjectId)).length, 0);
  for (const role of ['member', 'trainer']) assert.equal(mobileMoneyService.payableProducts(role).includes('PARTNER_BILLING'), false);
});

test('duplicate references, partial payments, overpayments and rejections reconcile; nothing is allocated twice', async () => {
  const p = await partner('gym_operator');
  const { subscription, invoice } = await invoiced(p, PLAN.gymGrowth.versionId); // 41,300
  const ref = reference();
  const first = await pay(invoice.id, 20000, { ref });
  assert.deepEqual([first.invoice.status, first.invoice.paidTzs, first.invoice.balanceTzs, first.notice.activationStatus], ['partially_paid', 20000, 21300, 'not_applicable']);
  assert.equal((await subRow(subscription.id)).status, 'payment_pending', 'a part payment activates nothing');
  // The same transaction reference again, however it is typed, is refused while the first notice stands.
  const dup = await post(`/invoices/${invoice.id}/payment-notices`, { amountTzs: 21300, method: 'bank_transfer', reference: ` ${ref.toLowerCase().replace('PBREF'.toLowerCase(), 'pb-ref ')} `, paidOn: today() }, A.verifier);
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error, 'reference_already_used');
  await assert.rejects(db('PartnerPaymentNotice').insert({ ...(await db('PartnerPaymentNotice').where({ invoiceId: invoice.id }).first()), id: uid('ppn'), status: 'submitted', paymentRequestId: null }), /partner_notice_reference_uq/);
  // A rejected notice needs a reason, changes nothing, and frees its reference.
  const badRef = reference();
  const bad = ok(await post(`/invoices/${invoice.id}/payment-notices`, { amountTzs: 21300, method: 'mobile_money', reference: badRef, paidOn: today() }, A.verifier), 201).notice;
  assert.deepEqual((await post(`/payment-notices/${bad.id}/decide`, { decision: 'reject' }, A.approver)).body, { error: 'reason_required' });
  const rejected = ok(await post(`/payment-notices/${bad.id}/decide`, { decision: 'reject', reason: 'not on the bank statement' }, A.approver));
  assert.deepEqual([rejected.notice.status, rejected.notice.rejectionReason, rejected.invoice.paidTzs], ['rejected', 'not on the bank statement', 20000]);
  assert.equal((await db('PaymentRequest').where({ id: bad.paymentRequestId }).first()).status, 'rejected');
  // The balance and more: the invoice takes what it needs, the rest becomes the account's credit.
  const over = await pay(invoice.id, 30000, { ref: badRef });
  assert.deepEqual([over.invoice.status, over.invoice.paidTzs, over.invoice.balanceTzs, over.notice.activationStatus], ['paid', 41300, 0, 'done']);
  assert.equal((await subRow(subscription.id)).status, 'active');
  const acc = await accountId(p);
  const alloc = await db('PartnerPaymentAllocation').where({ billingAccountId: acc }).orderBy('createdAt');
  assert.deepEqual(alloc.map(a => [a.target, Number(a.amountTzs), a.reason]), [['invoice', 20000, 'partial'], ['invoice', 21300, 'overpayment'], ['account_credit', 8700, 'overpayment']]);
  assert.equal(alloc.reduce((s, a) => s + Number(a.amountTzs), 0), 50000, 'every shilling approved is allocated, none twice');
  assert.equal(await billing.internals.creditBalance(acc), 8700);
  // A payment for an invoice that is already paid is recorded in full as credit and flagged for a person.
  const extra = await pay(invoice.id, 5000);
  assert.deepEqual([extra.invoice.paidTzs, extra.notice.activationStatus], [41300, 'not_applicable']);
  assert.equal(await billing.internals.creditBalance(acc), 13700);
  const rec = ok(await get('/reconciliation'));
  assert.ok(rec.paymentsNeedingReview.some(r => r.noticeId === extra.notice.id && r.reason === 'invoice_already_paid' && r.amountTzs === 5000));
  assert.equal(rec.balanced, true);
  assert.deepEqual(rec.invoicesNotMatchingAllocations, []);
  // Allocation rows and the credit ledger are append-only.
  await assert.rejects(db('PartnerPaymentAllocation').where({ id: alloc[0].id }).update({ amountTzs: 1 }), /append-only/);
  await assert.rejects(db('PartnerCreditEntry').where({ billingAccountId: acc }).update({ amountTzs: 1 }), /append-only/);
  await assert.rejects(db('PartnerInvoice').where({ id: invoice.id }).update({ paidTzs: 99999 }), /partner_invoice_amounts_ck/);
  // Credit can pay a later invoice, never more than is held or due.
  await approved('one_time_charge', { ...p, description: 'TEST extra', unitPriceTzs: 10000 }); // 11,800 with tax
  const inv2 = ok(await post(`/invoices/${ok(await post('/invoices', { billingAccountId: acc }), 201).invoice.id}/issue`)).invoice;
  assert.deepEqual((await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 13701 })).body, { error: 'insufficient_credit', creditTzs: 13700 });
  assert.deepEqual((await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 11801 })).body, { error: 'exceeds_balance', balanceTzs: 11800 });
  const applied = ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 11800 }));
  assert.deepEqual([applied.invoice.status, applied.invoice.creditedTzs, applied.creditTzs], ['paid', 11800, 1900]);
});

test('activation happens exactly once, even when two people approve at the same moment', async () => {
  const p = await partner('trainer');
  const { subscription, invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const notice = await pay(invoice.id, invoice.totalTzs, { decide: false });
  const race = await Promise.all([A.approver, A.approver2, A.super, A.super2].map(who => post(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, who)));
  assert.equal(race.filter(r => r.status === 200).length, 1, JSON.stringify(race.map(r => [r.status, r.body.error])));
  assert.ok(race.filter(r => r.status !== 200).every(r => r.status === 409));
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: notice.id })).length, 1);
  assert.equal(Number((await db('PartnerInvoice').where({ id: invoice.id }).first()).paidTzs), invoice.totalTzs);
  assert.equal((await db('PartnerBillingEvent').where({ kind: 'subscription_activated', refId: subscription.id })).length, 1);
  const charge = await db('PartnerCharge').where({ subscriptionId: subscription.id }).first();
  assert.ok(charge.appliedAt);
  const before = await subRow(subscription.id);
  // Asking again does nothing.
  assert.deepEqual(await billing.retryActivation({ invoiceId: invoice.id, actor: A.billing.sub }), { status: 200, activation: 'not_applicable' });
  assert.equal((await subRow(subscription.id)).currentPeriodEnd.toISOString(), before.currentPeriodEnd.toISOString());
});

test('a failed activation keeps every financial record, is shown for reconciliation, and can be finished later', async () => {
  const p = await partner('vendor');
  const { subscription, invoice } = await invoiced(p, PLAN.vendorGrowth.versionId);
  const notice = await pay(invoice.id, invoice.totalTzs, { decide: false });
  // Something goes wrong with the subscription between the payment and its approval.
  await db('PartnerSubscription').where({ id: subscription.id }).update({ status: 'cancelled' });
  const done = ok(await post(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, A.approver));
  assert.deepEqual([done.notice.status, done.notice.activationStatus, done.invoice.status, done.invoice.paidTzs], ['approved', 'failed', 'paid', invoice.totalTzs]);
  // A code, never the error message (P4c slice 0): messages can carry ids, amounts or personal data.
  assert.equal(done.notice.activationError, 'subscription_not_awaiting_payment');
  assert.equal((await db('PartnerPaymentNotice').where({ id: notice.id }).first()).activationReason, 'subscription_not_awaiting_payment');
  assert.equal((await db('PaymentRequest').where({ id: notice.paymentRequestId }).first()).status, 'approved');
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: notice.id })).length, 1);
  const rec = ok(await get('/reconciliation'));
  assert.ok(rec.failedActivations.some(f => f.id === notice.id));
  assert.equal(ok(await get('/overview')).queues.failedActivations >= 1, true);
  // Still failing: nothing is lost, nothing is doubled.
  assert.equal(ok(await post(`/invoices/${invoice.id}/retry-activation`)).activation, 'failed');
  await db('PartnerSubscription').where({ id: subscription.id }).update({ status: 'payment_pending' });
  assert.equal(ok(await post(`/invoices/${invoice.id}/retry-activation`)).activation, 'done');
  assert.equal(ok(await post(`/invoices/${invoice.id}/retry-activation`)).activation, 'not_applicable');
  assert.equal((await subRow(subscription.id)).status, 'active');
  assert.equal((await db('PartnerPaymentNotice').where({ id: notice.id }).first()).activationStatus, 'done');
  assert.equal((await db('PartnerBillingEvent').where({ kind: 'subscription_activated', refId: subscription.id })).length, 1);
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: notice.id })).length, 1);
});

// ── Corrections ─────────────────────────────────────────────────────────────
test('corrections never rewrite history: void, credit note, reversal and refund request each need a second person; nothing is paid out', async () => {
  // Void: only an invoice nothing was settled against; a payment that arrives afterwards becomes credit.
  const p = await partner('trainer');
  const a = await invoiced(p, PLAN.trainerGrowth.versionId);
  const lateNotice = await pay(a.invoice.id, a.invoice.totalTzs, { decide: false });
  const asked = ok(await post('/requests', { kind: 'invoice_void', payload: { invoiceId: a.invoice.id }, reason: 'Raised for the wrong plan' }, A.adjMaker), 201).request;
  assert.equal((await db('PartnerInvoice').where({ id: a.invoice.id }).first()).status, 'issued', 'asking changes nothing');
  ok(await post(`/requests/${asked.id}/decide`, { decision: 'approve' }, A.adjApprover));
  const voided = ok(await get(`/invoices/${a.invoice.id}`)).invoice;
  assert.deepEqual([voided.status, voided.number, voided.totalTzs, voided.voidReason, voided.balanceTzs], ['void', a.invoice.number, a.invoice.totalTzs, 'Raised for the wrong plan', 0]);
  assert.equal((await subRow(a.subscription.id)).status, 'cancelled');
  assert.equal((await db('PartnerCharge').where({ invoiceId: a.invoice.id }).first()).status, 'cancelled');
  await assert.rejects(db('PartnerInvoice').where({ id: a.invoice.id }).update({ status: 'issued' }), /void invoice cannot be changed/);
  const late = ok(await post(`/payment-notices/${lateNotice.id}/decide`, { decision: 'approve' }, A.approver));
  assert.deepEqual([late.notice.status, late.invoice.status, late.invoice.paidTzs], ['approved', 'void', 0]);
  const acc = await accountId(p);
  assert.equal(await billing.internals.creditBalance(acc), a.invoice.totalTzs, 'money for a void invoice is held as credit, not lost');
  assert.ok(ok(await get('/reconciliation')).paymentsNeedingReview.some(r => r.noticeId === lateNotice.id && r.reason === 'invoice_void'));
  // A refund request needs a second person, cannot exceed the credit held, and disburses nothing.
  assert.equal((await post('/requests', { kind: 'refund_request', payload: { billingAccountId: acc, amountTzs: a.invoice.totalTzs + 1 }, reason: 'Spec refund reason' }, A.adjMaker)).body.error, 'insufficient_credit');
  const refund = await approved('refund_request', { billingAccountId: acc, amountTzs: a.invoice.totalTzs });
  assert.equal(refund.result.disbursed, false);
  const adj = await db('PartnerFinancialAdjustment').where({ id: refund.result.refId }).first();
  assert.deepEqual([adj.kind, adj.status, Number(adj.amountTzs)], ['refund_request', 'approved_not_disbursed', a.invoice.totalTzs]);
  assert.equal(await billing.internals.creditBalance(acc), 0);
  assert.deepEqual([ok(await get('/overview')).refundsDisbursedTzs], [0]);

  // A paid invoice cannot be voided; a credit note corrects it and the invoice itself stays as issued.
  const q = await partner('gym_operator');
  const b = await invoiced(q, PLAN.gymGrowth.versionId);
  await pay(b.invoice.id, b.invoice.totalTzs);
  assert.equal((await post('/requests', { kind: 'invoice_void', payload: { invoiceId: b.invoice.id }, reason: 'Spec void reason' }, A.adjMaker)).body.error, 'invoice_has_payments');
  assert.equal((await post('/requests', { kind: 'credit_note', payload: { invoiceId: b.invoice.id, amountTzs: 41301, disposition: 'account_credit' }, reason: 'Spec credit reason' }, A.adjMaker)).body.error, 'exceeds_invoice_total');
  const note = await approved('credit_note', { invoiceId: b.invoice.id, amountTzs: 11800, disposition: 'account_credit' });
  assert.match(note.result.number, /^TEST-CN-\d{4}-\d{6}$/);
  const cn = await db('PartnerCreditNote').where({ id: note.result.refId }).first();
  assert.deepEqual([Number(cn.totalTzs), Number(cn.taxTzs), Number(cn.netTzs)], [11800, 1800, 10000], 'the tax part of the credit is in proportion');
  const after = ok(await get(`/invoices/${b.invoice.id}`));
  assert.deepEqual([after.invoice.totalTzs, after.invoice.paidTzs, after.invoice.status, after.creditNotes.length], [41300, 41300, 'paid', 1]);
  assert.equal(await billing.internals.creditBalance(await accountId(q)), 11800);
  await assert.rejects(db('PartnerCreditNote').where({ id: cn.id }).update({ totalTzs: 1 }), /append-only/);
  // P5b.1 (review R-02): reversing the payment behind that account credit is allowed (a person decides what follows), but the
  // approver is warned that credit-note credit remains, and the review event carries the amount.
  const backing = await db('PartnerPaymentNotice').where({ invoiceId: b.invoice.id, status: 'approved' }).first();
  const warned = ok(await post('/requests', { kind: 'payment_reversal', payload: { noticeId: backing.id }, reason: 'Spec reversal with credit standing' }, A.adjMaker), 201);
  assert.deepEqual(warned.request.summary.warnings, [{ code: 'account_credit_from_credit_notes_remains', amountTzs: 11800 }]);
  ok(await post(`/requests/${warned.request.id}/decide`, { decision: 'reject', note: 'Spec: not reversing' }, A.adjApprover));

  // A reversal undoes the allocation with negative rows; the subscription is left for a person to decide.
  const r = await partner('vendor');
  const c = await invoiced(r, PLAN.vendorGrowth.versionId);
  const paid = await pay(c.invoice.id, c.invoice.totalTzs + 500);
  await approved('payment_reversal', { noticeId: paid.notice.id }, { reason: 'Bank returned the transfer' });
  const inv = ok(await get(`/invoices/${c.invoice.id}`));
  assert.deepEqual([inv.invoice.status, inv.invoice.paidTzs, inv.invoice.balanceTzs, inv.notices[0].status], ['issued', 0, c.invoice.totalTzs, 'reversed']);
  const rows = await db('PartnerPaymentAllocation').where({ noticeId: paid.notice.id });
  assert.equal(rows.reduce((s, x) => s + Number(x.amountTzs), 0), 0);
  assert.equal(await billing.internals.creditBalance(await accountId(r)), 0);
  assert.equal((await subRow(c.subscription.id)).status, 'active', 'the system does not switch a partner off; a person reviews it');
  const rec = ok(await get('/reconciliation'));
  assert.ok(rec.paymentsNeedingReview.some(x => x.noticeId === paid.notice.id && x.reason === 'payment_reversed'));
  assert.equal(rec.balanced, true);
  // Its reference is free again for the real payment.
  ok(await post(`/invoices/${c.invoice.id}/payment-notices`, { amountTzs: 100, method: 'other', reference: paid.notice.reference, paidOn: today() }, A.verifier), 201);
});

// ── Lifecycle ───────────────────────────────────────────────────────────────
test('trial: one per account, no charge, promotional extension by approval, expiry returns the partner to the default plan', async () => {
  const p = await partner('trainer');
  const body = { ...p, planVersionId: PLAN.trainerGrowth.versionId, billingPeriod: 'monthly' };
  const t = ok(await post('/subscriptions/trial', body), 201).subscription;
  assert.equal(t.status, 'trialing');
  assert.equal(Math.round((new Date(t.trialEndsAt) - Date.now()) / DAY), 30);
  only(t.id);
  const acc = await accountId(p);
  assert.equal((await db('PartnerCharge').where({ billingAccountId: acc })).length, 0);
  assert.deepEqual((await post('/subscriptions/trial', body)).body.error, 'trial_already_used');
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.resolve(p.subjectType, p.subjectId)).plan.id, PLAN.trainerGrowth.planId, 'the trial plan applies');
  // Not yet over: nothing happens, however often the run repeats.
  const quiet = await run(new Date(Date.now() + 20 * DAY));
  assert.equal(quiet.trialsEnded, 0);
  // An approved promotional extension.
  const ext = await approved('trial_extension', { subscriptionId: t.id, days: 15 }, { config: true, reason: 'TEST launch promotion' });
  assert.equal(Math.round((new Date(ext.result.trialEndsAt) - Date.now()) / DAY), 45);
  assert.equal((await run(new Date(Date.now() + 43 * DAY))).trialsEnded, 0);
  assert.ok((await db('PartnerBillingNotification').where({ billingAccountId: acc, template: 'trial_ending' })).length >= 1);
  const ended = await run(new Date(Date.now() + 46 * DAY));
  assert.equal(ended.trialsEnded, 1);
  assert.deepEqual([(await subRow(t.id)).status, (await subRow(t.id)).endReason], ['expired', 'trial_ended']);
  assert.equal((await run(new Date(Date.now() + 47 * DAY))).trialsEnded, 0);
  partnerPlanService.invalidate();
  const resolved = await partnerPlanService.resolve(p.subjectType, p.subjectId);
  assert.equal(resolved.isDefaultPlan, true, 'back on the default plan, which still gives everything');
  // The trial cannot be had again, even after it ended.
  assert.deepEqual((await post('/subscriptions/trial', body)).body.error, 'trial_already_used');
  // Paying during a trial starts the paid plan and ends the trial.
  const q = await partner('trainer');
  const trial = ok(await post('/subscriptions/trial', { ...q, planVersionId: PLAN.trainerGrowth.versionId, billingPeriod: 'monthly' }), 201).subscription;
  const paidSub = await invoiced(q, PLAN.trainerGrowth.versionId);
  await pay(paidSub.invoice.id, paidSub.invoice.totalTzs);
  assert.deepEqual([(await subRow(trial.id)).status, (await subRow(trial.id)).endReason, (await subRow(paidSub.subscription.id)).status], ['cancelled', 'replaced', 'active']);
});

test('renewal: prepared before the period ends, paid early it extends from the paid period, and no run repeats it', async () => {
  const p = await partner('trainer');
  const { subscription, invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  await pay(invoice.id, invoice.totalTzs);
  const s0 = await subRow(subscription.id);
  only(subscription.id);
  const end = new Date(s0.currentPeriodEnd);
  // Too early: nothing.
  assert.equal((await run(new Date(end.getTime() - 10 * DAY))).renewalCharges, 0);
  // Inside the lead time: one charge and one issued invoice, for the next period exactly.
  const first = await run(new Date(end.getTime() - 5 * DAY));
  assert.deepEqual([first.renewalCharges, first.renewalInvoices, first.invoicesIssued, first.failures], [1, 1, 1, 0]);
  const charge = await db('PartnerCharge').where({ subscriptionId: subscription.id, sourceType: 'subscription_renewal' }).first();
  assert.equal(charge.sourceKey, `subscription:${subscription.id}:renewal:${end.toISOString()}`);
  assert.equal(new Date(charge.periodStart).toISOString(), end.toISOString());
  assert.equal(new Date(charge.periodEnd).toISOString(), periodEnd(end, 'monthly', s0.anchorDay).toISOString());
  // Again, twice at once, and after a "restart": still one charge, one invoice.
  const repeats = await Promise.all([run(new Date(end.getTime() - 5 * DAY)), run(new Date(end.getTime() - 4 * DAY)), run(new Date(end.getTime() - 3 * DAY))]);
  assert.ok(repeats.every(r => r.renewalCharges === 0 && r.renewalInvoices === 0 && r.failures === 0), JSON.stringify(repeats));
  assert.equal((await db('PartnerCharge').where({ subscriptionId: subscription.id, sourceType: 'subscription_renewal' })).length, 1);
  const renewalInvoices = await db('PartnerInvoice').where({ subscriptionId: subscription.id }).whereNot({ id: invoice.id });
  assert.equal(renewalInvoices.length, 1);
  assert.equal(renewalInvoices[0].status, 'issued');
  assert.equal((await db('PartnerBillingNotification').where({ template: 'renewal_approaching', billingAccountId: s0.billingAccountId })).length, 1);
  // Paid five days early: the running period carries on untouched and the next one is added to its end.
  // No day is lost, none is given away, and the plan applies throughout.
  await pay(renewalInvoices[0].id, Number(renewalInvoices[0].totalTzs));
  const s1 = await subRow(subscription.id);
  assert.deepEqual([s1.status, new Date(s1.currentPeriodStart).toISOString(), new Date(s1.currentPeriodEnd).toISOString()], ['active', new Date(s0.currentPeriodStart).toISOString(), periodEnd(end, 'monthly', s0.anchorDay).toISOString()]);
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.resolve(p.subjectType, p.subjectId)).plan.id, PLAN.trainerGrowth.planId);
  // When that day comes the period turns over, once.
  const turn = await run(new Date(end.getTime() + 3_600_000));
  assert.deepEqual([turn.periodsStarted, turn.renewalCharges, turn.pastDue], [1, 0, 0]);
  assert.equal(new Date((await subRow(subscription.id)).currentPeriodStart).toISOString(), end.toISOString());
  assert.equal((await run(new Date(end.getTime() + 2 * 3_600_000))).periodsStarted, 0);
  // The payment cannot extend it twice.
  assert.equal((await billing.retryActivation({ invoiceId: renewalInvoices[0].id, actor: A.billing.sub })).activation, 'not_applicable');
  assert.equal(new Date((await subRow(subscription.id)).currentPeriodEnd).toISOString(), new Date(s1.currentPeriodEnd).toISOString());
  assert.equal((await db('PartnerBillingEvent').where({ kind: 'subscription_renewed', refId: subscription.id })).length, 1);
  // With invoice issuance switched off the job only prepares a draft for a person.
  delete process.env.PARTNER_BILLING_INVOICING;
  const next = await run(new Date(new Date(s1.currentPeriodEnd).getTime() - DAY));
  assert.deepEqual([next.renewalCharges, next.renewalInvoices, next.invoicesIssued], [1, 1, 0]);
  const draft = await db('PartnerInvoice').where({ subscriptionId: subscription.id, status: 'draft' });
  assert.equal(draft.length, 1);
});

test('unpaid renewal: grace for seven days, then expiry; a run after a long gap catches up; a late payment inside grace keeps the dates', async () => {
  const p = await partner('gym_operator');
  const { subscription, invoice } = await invoiced(p, PLAN.gymGrowth.versionId);
  await pay(invoice.id, invoice.totalTzs);
  only(subscription.id);
  const end = new Date((await subRow(subscription.id)).currentPeriodEnd);
  await run(new Date(end.getTime() - 2 * DAY));
  // The period ends unpaid.
  const due = await run(new Date(end.getTime() + 3_600_000));
  assert.equal(due.pastDue, 1);
  const g = await subRow(subscription.id);
  assert.deepEqual([g.status, new Date(g.graceEndsAt).toISOString()], ['grace', new Date(end.getTime() + 7 * DAY).toISOString()]);
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.resolve(p.subjectType, p.subjectId)).plan.id, PLAN.gymGrowth.planId, 'the plan still applies during grace');
  // Paid on day 3 of grace: active again, and the period still runs from the old end.
  const renewal = await db('PartnerInvoice').where({ subscriptionId: subscription.id, status: 'issued' }).first();
  await pay(renewal.id, Number(renewal.totalTzs));
  const back = await subRow(subscription.id);
  // (The test clock is ahead of the real one, so only the end date is compared: it is counted from the old end, not from the day of payment.)
  assert.deepEqual([back.status, back.graceEndsAt, back.pastDueSince, new Date(back.currentPeriodEnd).toISOString()], ['active', null, null, periodEnd(end, 'monthly', back.anchorDay).toISOString()]);

  // A second partner never pays, and the job does not run for three weeks: one run takes it all the way.
  const q = await partner('gym_operator');
  const b = await invoiced(q, PLAN.gymGrowth.versionId);
  await pay(b.invoice.id, b.invoice.totalTzs);
  only(b.subscription.id);
  const end2 = new Date((await subRow(b.subscription.id)).currentPeriodEnd);
  const late = await run(new Date(end2.getTime() + 21 * DAY));
  assert.equal(late.failures, 0);
  const x = await subRow(b.subscription.id);
  assert.deepEqual([x.status, x.endReason], ['expired', 'unpaid']);
  const steps = (await db('PartnerBillingEvent').where({ refId: b.subscription.id }).whereIn('kind', ['subscription_grace', 'subscription_expired']).orderBy('at')).map(e => e.kind);
  assert.deepEqual(steps, ['subscription_grace', 'subscription_expired']);
  const lapsed = await db('PartnerInvoice').where({ subscriptionId: b.subscription.id }).whereNotNull('lapsedAt');
  assert.equal(lapsed.length, 1, 'the unpaid renewal invoice is kept as issued and marked no longer payable');
  assert.equal(lapsed[0].status, 'issued');
  assert.equal((await run(new Date(end2.getTime() + 22 * DAY))).expired, 0);
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.resolve(q.subjectType, q.subjectId)).isDefaultPlan, true);
  // Expiry deletes nothing: the partner, the account and every record are still there.
  assert.ok(await db('User').where({ id: q.subjectId, accountStatus: 'active' }).first());
  assert.equal((await db('PartnerInvoice').where({ billingAccountId: x.billingAccountId })).length, 2);
  // A partner cannot pay a lapsed invoice; money that arrives anyway is recorded by staff and becomes credit.
  assert.equal((await api('POST', `/partner/billing/invoices/${lapsed[0].id}/payment-notices`, q.claims, { amountTzs: 1000, method: 'other', reference: reference(), paidOn: today() })).body.error, 'invoice_not_payable');
  const stray = await pay(lapsed[0].id, 41300);
  assert.deepEqual([stray.invoice.paidTzs, stray.notice.activationStatus], [0, 'not_applicable']);
  assert.equal((await subRow(b.subscription.id)).status, 'expired');
  assert.equal(await billing.internals.creditBalance(x.billingAccountId), 41300);
});

test('cancellation and downgrade take effect at the period end; resume withdraws it; an upgrade needs a verified payment', async () => {
  const p = await partner('trainer');
  const pro = await invoiced(p, PLAN.trainerPro.versionId);
  await pay(pro.invoice.id, pro.invoice.totalTzs);
  const id = pro.subscription.id;
  only(id);
  const end = new Date((await subRow(id)).currentPeriodEnd);
  // Cancel, then change of mind.
  assert.deepEqual((await post(`/subscriptions/${id}/cancel`, {})).body, { error: 'reason_required' });
  const c = ok(await post(`/subscriptions/${id}/cancel`, { reason: 'TEST closing the studio' })).subscription;
  assert.deepEqual([c.status, c.displayState, c.cancelAtPeriodEnd], ['active', 'scheduled_change', true]);
  assert.equal((await run(new Date(end.getTime() - DAY))).renewalCharges, 0, 'no renewal is raised for a plan that is ending');
  ok(await post(`/subscriptions/${id}/resume`));
  assert.deepEqual((await post(`/subscriptions/${id}/resume`)).body, { error: 'nothing_to_resume' });
  // A lower plan is booked for the period end; a higher or equal one is refused here.
  assert.equal((await post(`/subscriptions/${id}/scheduled-change`, { planVersionId: PLAN.trainerPro.versionId })).body.error, 'not_a_downgrade');
  const d = ok(await post(`/subscriptions/${id}/scheduled-change`, { planVersionId: PLAN.trainerGrowth.versionId })).subscription;
  assert.deepEqual([d.displayState, d.pendingPlanVersionId, d.planVersionId], ['scheduled_change', PLAN.trainerGrowth.versionId, PLAN.trainerPro.versionId]);
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.resolve(p.subjectType, p.subjectId)).plan.id, PLAN.trainerPro.planId, 'the paid plan runs to the end of the period');
  // The renewal is raised at the lower plan's price. Paid early, the higher plan still runs to the period end…
  await run(new Date(end.getTime() - DAY));
  const renewal = await db('PartnerInvoice').where({ subscriptionId: id, status: 'issued' }).first();
  assert.equal(Number(renewal.netTzs), 15000);
  await pay(renewal.id, Number(renewal.totalTzs));
  let after = await subRow(id);
  assert.deepEqual([after.planVersionId, after.pendingPlanVersionId, after.status], [PLAN.trainerPro.versionId, PLAN.trainerGrowth.versionId, 'active']);
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.resolve(p.subjectType, p.subjectId)).plan.id, PLAN.trainerPro.planId);
  // …and the lower plan takes over on that day, once.
  assert.equal((await run(new Date(end.getTime() + 3_600_000))).periodsStarted, 1);
  after = await subRow(id);
  assert.deepEqual([after.planVersionId, after.pendingPlanVersionId, after.status, new Date(after.currentPeriodStart).toISOString()], [PLAN.trainerGrowth.versionId, null, 'active', end.toISOString()]);
  assert.equal((await db('PartnerBillingEvent').where({ kind: 'scheduled_change_applied', refId: id })).length, 1);

  // Upgrade Growth → Pro: nothing changes until the payment is verified and approved; no proration is applied.
  const u = await partner('trainer');
  const growth = await invoiced(u, PLAN.trainerGrowth.versionId);
  await pay(growth.invoice.id, growth.invoice.totalTzs);
  const gid = growth.subscription.id;
  assert.equal((await subscribe(u, PLAN.trainerGrowth.versionId)).body.error, 'already_on_plan');
  const up = ok(await subscribe(u, PLAN.trainerPro.versionId), 201);
  assert.deepEqual([up.subscription.status, up.subscription.replacesSubscriptionId, up.charge.netTzs], ['payment_pending', gid, 35000]);
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.resolve(u.subjectType, u.subjectId)).plan.id, PLAN.trainerGrowth.planId);
  const upInvoice = ok(await post(`/invoices/${up.invoice.id}/issue`)).invoice;
  await pay(upInvoice.id, upInvoice.totalTzs);
  assert.deepEqual([(await subRow(gid)).status, (await subRow(gid)).endReason, (await subRow(up.subscription.id)).status], ['cancelled', 'replaced', 'active']);
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.resolve(u.subjectType, u.subjectId)).plan.id, PLAN.trainerPro.planId);
  // The unused prepaid time is not dropped: it is put in front of a person, and a credit for it needs approval and a cap.
  const review = ok(await get('/reconciliation')).unusedPrepaidReviews.find(r => r.subscriptionId === gid);
  assert.ok(review && review.daysLeft > 0 && review.suggestedCreditTzs > 0 && review.suggestedCreditTzs <= review.paidTzs, JSON.stringify(review));
  assert.equal((await post('/requests', { kind: 'unused_prepaid_credit', payload: { subscriptionId: gid, amountTzs: 10_000_000 }, reason: 'Spec unused time' }, A.adjMaker)).body.error, 'exceeds_amount_paid');
  await approved('unused_prepaid_credit', { subscriptionId: gid, amountTzs: review.suggestedCreditTzs }, { reason: 'Unused Growth days after upgrade' });
  assert.equal(await billing.internals.creditBalance(await accountId(u)), review.suggestedCreditTzs);

  // Cancelled at the period end: the run ends it once, and the partner is on the default plan.
  const q = await partner('vendor');
  const v = await invoiced(q, PLAN.vendorGrowth.versionId);
  await pay(v.invoice.id, v.invoice.totalTzs);
  ok(await post(`/subscriptions/${v.subscription.id}/cancel`, { reason: 'TEST seasonal shop' }));
  only(v.subscription.id);
  const vend = new Date((await subRow(v.subscription.id)).currentPeriodEnd);
  assert.equal((await run(new Date(vend.getTime() + DAY))).cancelled, 1);
  assert.deepEqual([(await subRow(v.subscription.id)).status, (await subRow(v.subscription.id)).endReason], ['cancelled', 'cancelled_at_period_end']);
  assert.equal((await run(new Date(vend.getTime() + 2 * DAY))).cancelled, 0);
  assert.equal((await db('PartnerCharge').where({ subscriptionId: v.subscription.id })).length, 1, 'no renewal was ever raised');
  // An unpaid request can be withdrawn while its invoice is a draft; an issued one must be voided first.
  const w = await partner('vendor');
  const pending = ok(await subscribe(w, PLAN.vendorGrowth.versionId), 201);
  ok(await post(`/invoices/${pending.invoice.id}/issue`));
  assert.equal((await post(`/subscriptions/${pending.subscription.id}/cancel`, { reason: 'TEST changed mind' })).body.error, 'invoice_open');
});

// ── Isolation, reporting, agreement ─────────────────────────────────────────
test('partners see and pay only their own invoices; staff, members and other partners never', async () => {
  const mine = await partner('trainer');
  const theirs = await partner('trainer');
  const a = await invoiced(mine, PLAN.trainerGrowth.versionId);
  const b = await invoiced(theirs, PLAN.trainerGrowth.versionId);
  const draftOnly = await partner('trainer');
  const d = ok(await subscribe(draftOnly, PLAN.trainerGrowth.versionId), 201);
  const own = await api('GET', '/partner/billing/invoices', mine.claims);
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.invoices.map(i => i.id), [a.invoice.id]);
  assert.ok(own.body.isTestData && own.body.invoices[0].isFiscalReceipt === false);
  assert.equal((await api('GET', `/partner/billing/invoices/${a.invoice.id}`, mine.claims)).status, 200);
  // Another partner's invoice, and a draft, read as "not found".
  assert.equal((await api('GET', `/partner/billing/invoices/${b.invoice.id}`, mine.claims)).status, 404);
  assert.equal((await api('GET', `/partner/billing/invoices/${b.invoice.id}/pdf`, mine.claims)).status, 404);
  assert.equal((await api('GET', `/partner/billing/invoices/${d.invoice.id}`, draftOnly.claims)).status, 404);
  assert.deepEqual((await api('GET', '/partner/billing/invoices', draftOnly.claims)).body.invoices, []);
  const pdf = await api('GET', `/partner/billing/invoices/${a.invoice.id}/pdf`, mine.claims);
  assert.equal(pdf.raw.subarray(0, 5).toString(), '%PDF-');
  const notice = { amountTzs: 1000, method: 'mobile_money', reference: reference(), paidOn: today() };
  assert.equal((await api('POST', `/partner/billing/invoices/${b.invoice.id}/payment-notices`, mine.claims, notice)).status, 404);
  const sent = await api('POST', `/partner/billing/invoices/${a.invoice.id}/payment-notices`, mine.claims, notice);
  assert.equal(sent.status, 201);
  assert.deepEqual([sent.body.notice.submittedRole, sent.body.notice.status, 'billingAccountId' in sent.body.notice], ['partner', 'submitted', false]);
  assert.equal((await db('PartnerPaymentNotice').where({ id: sent.body.notice.id }).first()).billingAccountId, a.invoice.billingAccountId);
  assert.equal((await subRow(a.subscription.id)).status, 'payment_pending');
  // Only the sender withdraws it.
  assert.equal((await api('POST', `/partner/billing/payment-notices/${sent.body.notice.id}/withdraw`, theirs.claims)).status, 404);
  assert.equal((await api('POST', `/partner/billing/payment-notices/${sent.body.notice.id}/withdraw`, mine.claims)).body.notice.status, 'withdrawn');
  // Independent re-review M-2: the partner never sees the internal PaymentRequest id; read it from the notice row.
  assert.equal('paymentRequestId' in sent.body.notice, false);
  const sentRow = await db('PartnerPaymentNotice').where({ id: sent.body.notice.id }).first('paymentRequestId');
  assert.equal((await db('PaymentRequest').where({ id: sentRow.paymentRequestId }).first()).status, 'cancelled');
  // Members, staff and the signed-out get nothing.
  assert.equal((await api('GET', '/partner/billing/invoices', { sub: await user('member'), userType: 'member' })).status, 404);
  assert.equal((await api('GET', '/partner/billing/invoices', null)).status, 401);
  const staff = await user('vendor_staff', { vendorId: (await partner('vendor')).subjectId });
  assert.equal((await api('GET', '/partner/billing/invoices', { sub: staff, userType: 'vendor_staff' })).status, 403);
  // Admin lists filtered to one partner hold that partner only.
  for (const list of ['invoices', 'charges', 'subscriptions', 'payment-notices']) {
    const rows = ok(await get(`/${list}?subjectType=trainer&subjectId=${mine.subjectId}`)).rows;
    assert.ok(rows.length >= 1 && rows.every(r => r.billingAccountId === a.invoice.billingAccountId), list);
  }
});

test('reports keep invoiced, collected, outstanding, credits and recurring revenue apart, and add up to the records', async () => {
  const p = await partner('vendor');
  const acc = async () => accountId(p);
  const a = await invoiced(p, PLAN.vendorGrowth.versionId); // 29,500
  const f = `?billingAccountId=${await acc()}`;
  let o = ok(await get(`/overview${f}`));
  assert.deepEqual([o.invoiced.totalTzs, o.invoiced.taxTzs, o.verifiedCollectionsTzs, o.outstandingTzs, o.monthlyRecurringRevenueTzs, o.actualRevenueTzs], [29500, 4500, 0, 29500, 0, 0]);
  assert.ok(o.isTestData && o.documentClass === 'test' && o.switches.liveCharging === false);
  await pay(a.invoice.id, 10000);
  o = ok(await get(`/overview${f}`));
  assert.deepEqual([o.invoiced.totalTzs, o.verifiedCollectionsTzs, o.outstandingTzs, o.accountCreditTzs], [29500, 10000, 19500, 0], 'an invoice is not a collection');
  await pay(a.invoice.id, 20000);
  o = ok(await get(`/overview${f}`));
  assert.deepEqual([o.invoiced.totalTzs, o.verifiedCollectionsTzs, o.outstandingTzs, o.accountCreditTzs, o.monthlyRecurringRevenueTzs, o.annualisedRecurringRevenueTzs, o.payingSubscriptions],
    [29500, 29500, 0, 500, 25000, 300000, 1]);
  // Receivables and ageing for an overdue invoice.
  await approved('one_time_charge', { ...p, description: 'TEST late item', unitPriceTzs: 10000 });
  const inv2 = ok(await post(`/invoices/${ok(await post('/invoices', { billingAccountId: await acc() }), 201).invoice.id}/issue`)).invoice;
  const rcv = ok(await get(`/receivables${f}`));
  assert.deepEqual([rcv.accounts.length, rcv.accounts[0].totalTzs, rcv.accounts[0].not_due, rcv.invoices[0].bucket], [1, 11800, 11800, 'not_due']);
  // The figures equal the stored records.
  const stored = await db('PartnerInvoice').where({ billingAccountId: await acc() }).whereNot({ status: 'void' });
  assert.equal(stored.reduce((s, i) => s + Number(i.totalTzs), 0), 29500 + 11800);
  assert.equal(Number((await db('PartnerPaymentAllocation').where({ billingAccountId: await acc(), target: 'invoice' }).sum({ t: 'amountTzs' }).first()).t), 29500);
  o = ok(await get(`/overview${f}`));
  assert.equal(o.invoiced.totalTzs - o.verifiedCollectionsTzs, o.outstandingTzs);
  // Every financial change has its event and its audit row.
  const events = ok(await get(`/events${f}&limit=200`, A.auditor)).rows.map(e => e.kind);
  for (const kind of ['subscription_requested', 'invoice_drafted', 'invoice_issued', 'payment_notice_submitted', 'payment_notice_verified', 'payment_notice_approved', 'subscription_activated']) assert.ok(events.includes(kind), kind);
  await assert.rejects(db('PartnerBillingEvent').where({ billingAccountId: await acc() }).update({ kind: 'x' }), /append-only/);
  // Exports say TEST on every row.
  const csv = await get(`/export${f}&report=invoices`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /TEST\.csv/);
  const lines = csv.body.trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.ok(lines.slice(1).every(l => l.endsWith('TEST')) && lines.some(l => l.includes(inv2.number)));
  assert.equal((await get('/export?report=secrets')).status, 400);
  // Notifications are prepared once each, and none is ever sent.
  const notes = ok(await get(`/notifications${f}`));
  assert.equal(notes.sending, false);
  assert.ok(notes.rows.length >= 3 && notes.rows.every(n => n.sent === false && n.status === 'prepared'));
  assert.equal(new Set(notes.rows.map(n => `${n.template}:${JSON.stringify(n.payload)}`)).size, notes.rows.length);
  delete process.env.PARTNER_BILLING_NOTIFICATIONS;
  const b = await invoiced(await partner('vendor'), PLAN.vendorGrowth.versionId);
  assert.deepEqual((await db('PartnerBillingNotification').where({ billingAccountId: b.invoice.billingAccountId })).map(n => n.status), ['suppressed']);
});

test('a subscription agreement is recorded by reference; nothing in billing restricts a partner or touches payouts', async () => {
  const p = await partner('trainer');
  const { subscription, invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  await pay(invoice.id, invoice.totalTzs);
  const body = { agreementVersion: 'TEST-0.1', termsRef: 'TEST-DOC/partner-subscription-terms-draft', refundPolicyRef: 'TEST-DOC/refund-policy-draft', acceptedAt: new Date().toISOString(), acceptedBy: 'TEST signatory' };
  const made1 = ok(await post(`/subscriptions/${subscription.id}/agreement`, body), 201).agreement;
  assert.deepEqual([made1.agreementVersion, made1.planVersionId, Boolean(made1.taxPolicyVersionId)], ['TEST-0.1', PLAN.trainerGrowth.versionId, true]);
  assert.deepEqual((await post(`/subscriptions/${subscription.id}/agreement`, body)).body, { error: 'agreement_already_recorded' });
  assert.equal((await post(`/subscriptions/${subscription.id}/agreement`, { ...body, agreementVersion: 'TEST-0.2', termsRef: '' })).body.field, 'termsRef');
  const account = ok(await get(`/accounts/${p.subjectType}/${p.subjectId}`));
  assert.deepEqual([account.agreements.length, account.subscriptions[0].status, account.invoices.length], [1, 'active', 1]);
  // A paid plan is active, and enforcement is still what it was: nothing is restricted.
  process.env.PARTNER_PLANS_ENFORCE = 'enforce';
  const mine = await api('GET', '/me/partner-plan', p.claims);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.restrictionsApplied, false);
  // The billing code reads and writes no payout, settlement or commission table.
  for (const file of ['src/services/partner-billing-service.mjs', 'src/services/partner-billing-lifecycle.mjs', 'src/shared/partner-billing.mjs', 'functions/partner-billing.mjs', 'src/shared/partner-invoice-pdf.mjs']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const table of ['TrainerPayout', 'VendorPayout', 'GymPayout', 'Settlement', 'Commission', 'ShopOrder', 'Checkin', 'azampay', 'Azampay']) {
      assert.equal(new RegExp(`['"\`]${table}`).test(source), false, `${file} must not touch ${table}`);
    }
  }
});

// ── P4 closure: isolation of the shared payment path, the remaining financial workflows ─────────────────────
test('partner billing never appears as a member payment, pending payment, income or refundable member payment', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const open = await pay(invoice.id, 5000, { decide: false }); // a pending (verified) partner billing request
  const other = await invoiced(await partner('trainer'), PLAN.trainerGrowth.versionId);
  const done = await pay(other.invoice.id, other.invoice.totalTzs); // an approved one
  const pendingId = open.paymentRequestId;
  const approvedId = done.paymentRequestId;
  const me = await db('User').where({ id: p.subjectId }).first();
  // The partner's own member-side views: nothing.
  const mine = await subscriptionService.me(me);
  assert.equal(mine.pendingPayment, null);
  assert.deepEqual(mine.pendingPayments, []);
  assert.deepEqual(await subscriptionService.memberPaymentHistory(p.subjectId), []);
  assert.deepEqual(await subscriptionService.trainerPasses({ trainerUserId: p.subjectId }), []);
  assert.deepEqual(await adminMemberService.payments(p.subjectId), []);
  // The Payments page lists member products; partner billing only when that product is asked for.
  const all = await adminPaymentService.list({});
  assert.equal(all.some(r => r.id === pendingId || r.id === approvedId), false);
  assert.equal(all.some(r => r.productType === 'PARTNER_BILLING'), false);
  const asked = await adminPaymentService.list({ productType: 'PARTNER_BILLING' });
  assert.ok(asked.some(r => r.id === pendingId) && asked.every(r => r.productType === 'PARTNER_BILLING'));
  for (const productType of ['FITFLEX_PASS', 'GYM_SUBSCRIPTION', 'TRAINER_SERVICE', 'TRAINER_GYM_PASS', 'SHOP_ORDER']) {
    assert.equal((await adminPaymentService.list({ productType })).some(r => r.id === pendingId || r.id === approvedId), false, productType);
  }
  // Not member income.
  const books = await financeService.bookKeeping({ paymentRequests });
  assert.equal(JSON.stringify(books).includes(approvedId), false, 'an approved partner billing request is not in the member book-keeping');
  // Member refunds, admin refunds and held-payment refunds cannot act on it.
  assert.deepEqual(await refundService.requestForPayment({ memberId: p.subjectId, body: { paymentRequestId: pendingId, reasonCode: 'other', note: 'x' } }).then(r => [r.error, r.status]), ['payment_not_found', 404]);
  const raised = await refundService.adminRaise({ body: { paymentRequestId: approvedId, reasonCode: 'other', note: 'x', amountTzs: 100 }, actorId: A.super.sub });
  assert.ok(['use_partner_billing', 'invalid_reason', 'feature_disabled'].includes(raised.error), JSON.stringify(raised));
  assert.equal((await db('Refund').where({ paymentRequestId: approvedId })).length, 0);
  const held = await heldPaymentsService.raiseRefund({ paymentRequestId: approvedId, body: { transactionId: 'TX1', reasonCode: 'duplicate' }, actorId: A.super.sub });
  assert.ok(['use_partner_billing', 'feature_disabled'].includes(held.error), JSON.stringify(held));
  // No provider path: AzamPay cannot pay it or confirm it.
  const paid = await mobileMoneyService.pay({ memberId: p.subjectId, role: 'trainer', paymentRequestId: pendingId, phone: '255700000001' });
  assert.ok(paid.error, 'paying a partner billing request by mobile money is refused');
  assert.equal((await db('PaymentRequest').where({ id: pendingId }).first()).status, 'pending');
  assert.equal((await db('PaymentRequest').where({ id: pendingId }).first()).provider, 'admin_approved');
  assert.equal((await adminPaymentService.decide({ id: pendingId, decision: 'approve', actorId: 'provider', automated: true })).error, 'use_partner_billing');
});

test('debit adjustment, duplicate-payment credit, held charge release and charge cancellation each work end to end, by two people', async () => {
  const p = await partner('gym_operator');
  const acc = async () => accountId(p);
  // Debit adjustment: nothing until approved; then one charge, invoiced and paid like any other.
  const asked = ok(await post('/requests', { kind: 'debit_adjustment', payload: { ...p, description: 'TEST under-billed service', amountTzs: 10000 }, reason: 'Spec debit adjustment' }, A.adjMaker), 201).request;
  assert.equal((await db('PartnerCharge').where({ sourceKey: `adjustment:${asked.id}` })).length, 0);
  assert.equal((await post(`/requests/${asked.id}/decide`, { decision: 'approve' }, A.adjMaker)).status, 403);
  const debit = ok(await post(`/requests/${asked.id}/decide`, { decision: 'approve' }, A.adjApprover)).request;
  const charge = await db('PartnerCharge').where({ id: debit.result.chargeId }).first();
  assert.deepEqual([charge.sourceType, charge.status, Number(charge.netTzs), Number(charge.grossTzs)], ['adjustment', 'pending', 10000, 11800]);
  const adj = await db('PartnerFinancialAdjustment').where({ id: debit.result.refId }).first();
  assert.deepEqual([adj.kind, adj.status, adj.chargeId, adj.requestedBy !== adj.approvedBy], ['debit_adjustment', 'applied', charge.id, true]);
  const inv = ok(await post(`/invoices/${ok(await post('/invoices', { billingAccountId: await acc() }), 201).invoice.id}/issue`)).invoice;
  assert.equal(inv.totalTzs, 11800);
  const first = await pay(inv.id, 11800);
  assert.equal(first.invoice.status, 'paid');

  // The same money arrives twice (a different reference): the second is held as credit and flagged; an approved
  // duplicate-payment credit can never exceed that payment.
  const second = await pay(inv.id, 11800);
  assert.deepEqual([second.invoice.paidTzs, await billing.internals.creditBalance(await acc())], [11800, 11800]);
  assert.ok(ok(await get('/reconciliation')).paymentsNeedingReview.some(r => r.noticeId === second.notice.id && r.reason === 'invoice_already_paid'));
  assert.equal((await post('/requests', { kind: 'duplicate_payment_credit', payload: { noticeId: second.notice.id, amountTzs: 11801 }, reason: 'Spec duplicate credit' }, A.adjMaker)).body.error, 'exceeds_notice_amount');
  assert.equal((await post('/requests', { kind: 'duplicate_payment_credit', payload: { noticeId: 'nope', amountTzs: 1 }, reason: 'Spec duplicate credit' }, A.adjMaker)).body.error, 'notice_not_found');
  const dup = await approved('duplicate_payment_credit', { noticeId: second.notice.id, amountTzs: 500 }, { reason: 'Bank fee on the duplicate transfer' });
  const dupAdj = await db('PartnerFinancialAdjustment').where({ id: dup.result.refId }).first();
  assert.deepEqual([dupAdj.kind, Number(dupAdj.amountTzs), dupAdj.noticeId], ['duplicate_payment_credit', 500, second.notice.id]);
  assert.equal(await billing.internals.creditBalance(await acc()), 12300);

  // Two plan grants that both apply are a commercial conflict: a new charge is HELD, cannot be invoiced, and is
  // released only by an approved request.
  const q = await partner('trainer');
  for (const v of [PLAN.trainerGrowth.versionId, PLAN.trainerPro.versionId]) await commercial('arrangement_create', { scope: 'account', subjectType: q.subjectType, subjectId: q.subjectId, kind: 'plan_grant', terms: { planVersionId: v }, startsAt: new Date(Date.now() - DAY).toISOString(), title: `PB conflict ${tag()}` });
  partnerPlanService.invalidate();
  const heldReq = await approved('one_time_charge', { ...q, description: 'TEST service during a conflict', unitPriceTzs: 8000 });
  assert.deepEqual([heldReq.result.chargeStatus, heldReq.result.statusReason], ['held', 'commercial_conflict']);
  const heldId = heldReq.result.refId;
  const qAcc = await accountId(q);
  assert.deepEqual((await post('/invoices', { billingAccountId: qAcc })).body, { error: 'nothing_to_invoice' });
  assert.deepEqual((await post('/invoices', { billingAccountId: qAcc, chargeIds: [heldId] })).body, { error: 'nothing_to_invoice' });
  assert.equal((await post('/requests', { kind: 'charge_release', payload: { chargeId: charge.id }, reason: 'Spec release reason' }, A.adjMaker)).body.error, 'charge_not_held');
  const rel = ok(await post('/requests', { kind: 'charge_release', payload: { chargeId: heldId }, reason: 'Conflict reviewed: charge stands' }, A.adjMaker), 201).request;
  assert.equal(rel.summary.heldFor, 'commercial_conflict');
  assert.equal((await db('PartnerCharge').where({ id: heldId }).first()).status, 'held', 'asking releases nothing');
  ok(await post(`/requests/${rel.id}/decide`, { decision: 'approve' }, A.adjApprover));
  assert.deepEqual([(await db('PartnerCharge').where({ id: heldId }).first()).status, (await db('PartnerCharge').where({ id: heldId }).first()).statusReason], ['pending', 'released']);
  const relInv = ok(await post('/invoices', { billingAccountId: qAcc }), 201).invoice;
  assert.equal(relInv.totalTzs, 9440);
  ok(await post(`/invoices/${relInv.id}/discard`));

  // Charge cancellation: a pending charge is cancelled by approval and can never be invoiced; an invoiced one cannot be.
  const can = ok(await post('/requests', { kind: 'charge_cancel', payload: { chargeId: heldId }, reason: 'Raised in error' }, A.adjMaker), 201).request;
  ok(await post(`/requests/${can.id}/decide`, { decision: 'approve' }, A.adjApprover));
  const cancelled = await db('PartnerCharge').where({ id: heldId }).first();
  assert.deepEqual([cancelled.status, cancelled.statusReason, cancelled.invoiceId], ['cancelled', 'cancelled_by_request', null]);
  assert.deepEqual((await post('/invoices', { billingAccountId: qAcc })).body, { error: 'nothing_to_invoice' });
  assert.equal((await post('/requests', { kind: 'charge_cancel', payload: { chargeId: charge.id }, reason: 'Spec cancel reason' }, A.adjMaker)).body.error, 'charge_not_cancellable');
  assert.equal((await post('/requests', { kind: 'charge_cancel', payload: { chargeId: heldId }, reason: 'Spec cancel reason' }, A.adjMaker)).body.error, 'charge_not_cancellable');
  // Cancelling the unpaid activation charge of a subscription request ends that request.
  const r = await partner('vendor');
  delete process.env.PARTNER_BILLING_INVOICING;
  const sub = ok(await subscribe(r, PLAN.vendorGrowth.versionId), 201);
  ok(await post(`/invoices/${sub.invoice.id}/discard`));
  process.env.PARTNER_BILLING_INVOICING = '1';
  await approved('charge_cancel', { chargeId: sub.charge.id }, { reason: 'Request made by mistake' });
  assert.deepEqual([(await subRow(sub.subscription.id)).status, (await subRow(sub.subscription.id)).endReason], ['cancelled', 'charge_cancelled']);
  // The books still balance and every step left its event.
  assert.equal(ok(await get('/reconciliation')).balanced, true);
  const kinds = ok(await get(`/events?billingAccountId=${qAcc}&limit=200`, A.auditor)).rows.map(e => e.kind);
  for (const k of ['charge_held', 'financial_request_created', 'financial_request_approved', 'invoice_drafted', 'invoice_draft_discarded']) assert.ok(kinds.includes(k), k);
});

test('subscription period correction: asked and approved by different people, future dates only, history kept', async () => {
  const p = await partner('trainer');
  const { subscription, invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  assert.equal((await post('/requests', { kind: 'subscription_period_correction', payload: { subscriptionId: subscription.id, currentPeriodEnd: new Date(Date.now() + 40 * DAY).toISOString() }, reason: 'Spec correction' }, A.adjMaker)).body.error, 'subscription_not_live');
  await pay(invoice.id, invoice.totalTzs);
  const before = await subRow(subscription.id);
  assert.equal((await post('/requests', { kind: 'subscription_period_correction', payload: { subscriptionId: subscription.id, currentPeriodEnd: new Date(Date.now() - DAY).toISOString() }, reason: 'Spec correction' }, A.adjMaker)).body.field, 'currentPeriodEnd');
  const target = new Date(new Date(before.currentPeriodEnd).getTime() + 10 * DAY).toISOString();
  const asked = ok(await post('/requests', { kind: 'subscription_period_correction', payload: { subscriptionId: subscription.id, currentPeriodEnd: target }, reason: 'Service outage: ten days added' }, A.adjMaker), 201).request;
  assert.deepEqual([asked.summary.before.currentPeriodEnd, asked.summary.after.currentPeriodEnd], [new Date(before.currentPeriodEnd).toISOString(), target]);
  assert.equal(new Date((await subRow(subscription.id)).currentPeriodEnd).toISOString(), new Date(before.currentPeriodEnd).toISOString(), 'asking changes nothing');
  assert.equal((await post(`/requests/${asked.id}/decide`, { decision: 'approve' }, A.cfgChecker)).status, 403, 'a finance request needs the finance approver');
  ok(await post(`/requests/${asked.id}/decide`, { decision: 'approve' }, A.adjApprover));
  const after = await subRow(subscription.id);
  assert.deepEqual([after.status, new Date(after.currentPeriodEnd).toISOString(), new Date(after.currentPeriodStart).toISOString()], ['active', target, new Date(before.currentPeriodStart).toISOString()]);
  // The invoice, its charge and the payment are exactly as they were; the correction is its own record.
  const inv = ok(await get(`/invoices/${invoice.id}`));
  assert.deepEqual([inv.invoice.status, inv.invoice.totalTzs, inv.invoice.paidTzs], ['paid', invoice.totalTzs, invoice.totalTzs]);
  const stored = await db('PartnerFinancialRequest').where({ id: asked.id }).first();
  assert.deepEqual([stored.status, stored.requestedBy, stored.decidedBy], ['approved', A.adjMaker.sub, A.adjApprover.sub]);
  assert.ok(await db('AuditLog').where({ target: asked.id, action: 'partner_financial_request_approved' }).first());
  // The next renewal follows the corrected date.
  only(subscription.id);
  assert.equal((await run(new Date(new Date(before.currentPeriodEnd).getTime() - DAY))).renewalCharges, 0);
  assert.equal((await run(new Date(new Date(target).getTime() - DAY))).renewalCharges, 1);
  const renewal = await db('PartnerCharge').where({ subscriptionId: subscription.id, sourceType: 'subscription_renewal' }).first();
  assert.equal(new Date(renewal.periodStart).toISOString(), target);
});

test('a reversed payment opens a guided reconciliation: nothing is switched off, and the decision is recorded', async () => {
  const p = await partner('gym_operator');
  const { subscription, invoice } = await invoiced(p, PLAN.gymGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs + 1000);
  assert.deepEqual((await get(`/reconciliation/reversals/${paid.notice.id}`)).body, { error: 'notice_not_reversed', noticeStatus: 'approved' });
  await approved('payment_reversal', { noticeId: paid.notice.id }, { reason: 'Bank recalled the transfer' });
  const open = ok(await get('/reconciliation/reversals')).rows;
  assert.ok(open.some(r => r.noticeId === paid.notice.id && r.state === 'open'));
  const c = ok(await get(`/reconciliation/reversals/${paid.notice.id}`));
  assert.deepEqual([c.state, c.reversedPayment.amountTzs, c.reversedPayment.reason, c.invoice.status, c.outstandingTzs, c.accountCreditTzs], ['open', invoice.totalTzs + 1000, 'Bank recalled the transfer', 'issued', invoice.totalTzs, 0]);
  assert.deepEqual([c.subscription.id, c.subscription.status, c.subscription.accessRemoved], [subscription.id, 'active', false]);
  assert.ok(c.reversedPayment.requestedBy !== c.reversedPayment.approvedBy);
  assert.deepEqual(c.requiredActions.map(a => a.action), ['await_new_payment', 'cancel_at_period_end', 'period_correction_requested']);
  assert.deepEqual(c.addOns, []);
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.resolve(p.subjectType, p.subjectId)).plan.id, PLAN.gymGrowth.planId, 'the partner keeps the plan while a person decides');
  // Recording the decision needs the billing administrator and a note, happens once, and changes no record.
  assert.equal((await post(`/reconciliation/reversals/${paid.notice.id}/resolve`, { decision: 'await_new_payment', note: 'Partner will pay again' }, A.view)).status, 403);
  assert.deepEqual((await post(`/reconciliation/reversals/${paid.notice.id}/resolve`, { decision: 'switch_off', note: 'Partner will pay again' })).body.field, 'decision');
  assert.deepEqual((await post(`/reconciliation/reversals/${paid.notice.id}/resolve`, { decision: 'await_new_payment' })).body, { error: 'reason_required' });
  const before = JSON.stringify([await subRow(subscription.id), await db('PartnerInvoice').where({ id: invoice.id }).first()]);
  ok(await post(`/reconciliation/reversals/${paid.notice.id}/resolve`, { decision: 'await_new_payment', note: 'Partner will pay again this week' }));
  assert.equal(JSON.stringify([await subRow(subscription.id), await db('PartnerInvoice').where({ id: invoice.id }).first()]), before);
  assert.deepEqual((await post(`/reconciliation/reversals/${paid.notice.id}/resolve`, { decision: 'no_action_needed', note: 'second time' })).body, { error: 'already_resolved' });
  const done = ok(await get(`/reconciliation/reversals/${paid.notice.id}`));
  assert.deepEqual([done.state, done.decision.decision, done.decision.by], ['resolved', 'await_new_payment', A.billing.sub]);
  assert.equal(ok(await get('/reconciliation/reversals')).rows.some(r => r.noticeId === paid.notice.id), false);
  assert.ok(ok(await get('/reconciliation/reversals?state=all')).rows.some(r => r.noticeId === paid.notice.id && r.state === 'resolved'));
  // The real payment then settles the invoice as usual; the subscription was active throughout and is not activated twice.
  await pay(invoice.id, invoice.totalTzs);
  assert.equal((await db('PartnerBillingEvent').where({ kind: 'subscription_activated', refId: subscription.id })).length, 1);
  // With a commitment in place the guide says so.
  const f = await partner('trainer');
  const g = await invoiced(f, PLAN.trainerGrowth.versionId);
  const gPaid = await pay(g.invoice.id, g.invoice.totalTzs);
  await commercial('arrangement_create', { scope: 'account', subjectType: f.subjectType, subjectId: f.subjectId, kind: 'plan_grant', terms: { planVersionId: PLAN.trainerPro.versionId }, protected: true, agreementRef: 'TEST-FP-002', startsAt: new Date(Date.now() - DAY).toISOString(), title: `PB commitment ${tag()}` });
  partnerPlanService.invalidate();
  await approved('payment_reversal', { noticeId: gPaid.notice.id }, { reason: 'Spec reversal with a commitment' });
  const withCommitment = ok(await get(`/reconciliation/reversals/${gPaid.notice.id}`));
  assert.ok(withCommitment.requiredActions.some(a => a.action === 'keep_under_commitment'));
  assert.equal(withCommitment.planSource.source, 'arrangement');
});

test('past due, then grace, then expiry: a policy with a past-due window is followed step by step and in one catch-up run', async () => {
  // A new TEST policy version with a three-day past-due window, approved by a second person. Earlier subscriptions keep theirs.
  await approved('billing_policy_publish', { rules: { ...PROPOSED_TEST_POLICY, pastDueDays: 3 } }, { config: true });
  try {
    const p = await partner('vendor');
    const { subscription, invoice } = await invoiced(p, PLAN.vendorGrowth.versionId);
    await pay(invoice.id, invoice.totalTzs);
    only(subscription.id);
    const end = new Date((await subRow(subscription.id)).currentPeriodEnd);
    await run(new Date(end.getTime() - DAY));
    // The period ends unpaid: past due, not yet grace.
    await run(new Date(end.getTime() + 3_600_000));
    let s = await subRow(subscription.id);
    assert.deepEqual([s.status, new Date(s.pastDueSince).toISOString(), s.graceEndsAt], ['past_due', end.toISOString(), null]);
    partnerPlanService.invalidate();
    assert.equal((await partnerPlanService.resolve(p.subjectType, p.subjectId)).plan.id, PLAN.vendorGrowth.planId, 'the plan applies while past due');
    // Still inside the window two days later; nothing repeats.
    await run(new Date(end.getTime() + 2 * DAY));
    assert.equal((await subRow(subscription.id)).status, 'past_due');
    // The window ends: seven days of grace counted from the end of the window.
    await run(new Date(end.getTime() + 3 * DAY + 3_600_000));
    s = await subRow(subscription.id);
    assert.deepEqual([s.status, new Date(s.graceEndsAt).toISOString()], ['grace', new Date(end.getTime() + 10 * DAY).toISOString()]);
    await run(new Date(end.getTime() + 9 * DAY));
    assert.equal((await subRow(subscription.id)).status, 'grace');
    await run(new Date(end.getTime() + 10 * DAY + 3_600_000));
    s = await subRow(subscription.id);
    assert.deepEqual([s.status, s.endReason], ['expired', 'unpaid']);
    const steps = (await db('PartnerBillingEvent').where({ refId: subscription.id }).whereIn('kind', ['subscription_past_due', 'subscription_grace', 'subscription_expired']).orderBy('at')).map(e => e.kind);
    assert.deepEqual(steps, ['subscription_past_due', 'subscription_grace', 'subscription_expired']);
    // Paid while past due: active again, counted from the old period end.
    const q = await partner('vendor');
    const b = await invoiced(q, PLAN.vendorGrowth.versionId);
    await pay(b.invoice.id, b.invoice.totalTzs);
    only(b.subscription.id);
    const end2 = new Date((await subRow(b.subscription.id)).currentPeriodEnd);
    await run(new Date(end2.getTime() - DAY));
    await run(new Date(end2.getTime() + DAY));
    assert.equal((await subRow(b.subscription.id)).status, 'past_due');
    const renewal = await db('PartnerInvoice').where({ subscriptionId: b.subscription.id, status: 'issued' }).first();
    await pay(renewal.id, Number(renewal.totalTzs));
    const back = await subRow(b.subscription.id);
    assert.deepEqual([back.status, back.pastDueSince, new Date(back.currentPeriodEnd).toISOString()], ['active', null, periodEnd(end2, 'monthly', back.anchorDay).toISOString()]);
    // One run long after: past due → grace → expired in a single pass.
    const r = await partner('vendor');
    const c = await invoiced(r, PLAN.vendorGrowth.versionId);
    await pay(c.invoice.id, c.invoice.totalTzs);
    only(c.subscription.id);
    const end3 = new Date((await subRow(c.subscription.id)).currentPeriodEnd);
    const late = await run(new Date(end3.getTime() + 30 * DAY));
    assert.equal(late.failures, 0);
    assert.equal((await subRow(c.subscription.id)).status, 'expired');
    assert.equal((await db('PartnerBillingEvent').where({ refId: c.subscription.id }).whereIn('kind', ['subscription_past_due', 'subscription_grace', 'subscription_expired'])).length, 3);
  } finally {
    await approved('billing_policy_publish', { rules: PROPOSED_TEST_POLICY }, { config: true });
  }
});

// ── P5c entry gate · review R-13: payment reference isolation between products ─────────────────────────────────────
const { createPaymentReferenceStore } = await import('../src/infra/payment-reference-store.mjs');
/** A member's approved provider payment (as mobile money records it), straight into the table the guard protects. */
async function memberPaid(reference) {
  const id = uid('pay');
  await db('PaymentRequest').insert({ id, memberId: await user('member'), amountTzs: 1000, status: 'approved', provider: 'azampay', reference, requestedAt: new Date() });
  return id;
}
async function partnerNotice(invoiceId, amountTzs, method, ref) {
  return ok(await post(`/invoices/${invoiceId}/payment-notices`, { amountTzs, method, reference: ref, paidOn: today() }, A.verifier), 201).notice;
}
const crossProduct = err => err?.code === '23505' && err.constraint === 'paymentrequest_cross_product_reference';

test('R-13 a partner bank, cheque or cash reference never blocks a member transaction with the same letters', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const ref = `MP${tag().toUpperCase()}X1`;
  await pay(invoice.id, invoice.totalTzs, { ref });
  assert.equal((await db('PaymentRequest').where({ partnerNoticeId: (await db('PartnerPaymentNotice').where({ invoiceId: invoice.id }).first()).id }).first()).status, 'approved');
  // A member's provider transaction with the same letters is approved, and the member reference check does not see the partner row.
  const member = await memberPaid(ref.toLowerCase());
  assert.equal((await db('PaymentRequest').where({ id: member }).first()).status, 'approved');
  assert.deepEqual(await createPaymentReferenceStore({ db }).holders(referenceKey(ref), { excludeId: member }), []);
});

test('R-13 a provider transaction pays one product only: partner mobile money and member payments refuse each other, whatever the spelling', async () => {
  const p = await partner('trainer');
  // Member first: a partner notice paid by mobile money naming the same transaction is refused at verification.
  const { invoice: i1 } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const t1 = `MP${tag().toUpperCase()}A1`;
  await memberPaid(`${t1.slice(0, 4)}-${t1.slice(4).toLowerCase()}`);
  const n1 = await partnerNotice(i1.id, i1.totalTzs, 'mobile_money', t1);
  const v1 = await post(`/payment-notices/${n1.id}/verify`, { note: 'seen' }, A.verifier2);
  assert.deepEqual([v1.status, v1.body.error], [409, 'reference_used_by_another_payment']);
  // A member's transaction letters as a partner BANK reference are a different namespace: accepted and approved.
  const t2 = `MP${tag().toUpperCase()}A2`;
  await memberPaid(t2);
  const p2 = await partner('trainer');
  const { invoice: i2 } = await invoiced(p2, PLAN.trainerGrowth.versionId);
  assert.ok(await pay(i2.id, i2.totalTzs, { ref: t2.toLowerCase() }));
  // Partner first: once a partner's mobile money payment is approved, a member payment with that transaction is refused.
  const p3 = await partner('trainer');
  const { invoice: i3 } = await invoiced(p3, PLAN.trainerGrowth.versionId);
  const t3 = `MP${tag().toUpperCase()}B3`;
  const n3 = await partnerNotice(i3.id, i3.totalTzs, 'mobile_money', t3);
  ok(await post(`/payment-notices/${n3.id}/verify`, { note: 'seen' }, A.verifier2));
  ok(await post(`/payment-notices/${n3.id}/decide`, { decision: 'approve' }, A.approver));
  await assert.rejects(memberPaid(t3.toLowerCase()), e => crossProduct(e));
  // Verified first, member approved meanwhile: the partner approval is refused by the database; nothing is allocated.
  const p4 = await partner('trainer');
  const { invoice: i4 } = await invoiced(p4, PLAN.trainerGrowth.versionId);
  const t4 = `MP${tag().toUpperCase()}C4`;
  const n4 = await partnerNotice(i4.id, i4.totalTzs, 'mobile_money', t4);
  ok(await post(`/payment-notices/${n4.id}/verify`, { note: 'seen' }, A.verifier2));
  await memberPaid(t4);
  const d4 = await post(`/payment-notices/${n4.id}/decide`, { decision: 'approve' }, A.approver);
  assert.deepEqual([d4.status, d4.body.error], [409, 'reference_used_by_another_payment']);
  assert.equal((await db('PartnerPaymentNotice').where({ id: n4.id }).first()).status, 'verified');
  assert.equal(await db('PartnerPaymentAllocation').where({ noticeId: n4.id }).first(), undefined);
  assert.equal((await db('PaymentRequest').where({ partnerNoticeId: n4.id }).first()).status, 'pending');
});

test('R-13 concurrent approvals of one transaction by two products: exactly one wins, the other is refused', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const t = `MP${tag().toUpperCase()}D5`;
  const n = await partnerNotice(invoice.id, invoice.totalTzs, 'mobile_money', t);
  ok(await post(`/payment-notices/${n.id}/verify`, { note: 'seen' }, A.verifier2));
  const memberId = await user('member');
  // The member approval holds the transaction's lock (uncommitted) while the partner approval starts.
  let release; const held = new Promise(r => { release = r; });
  let locked; const lockTaken = new Promise(r => { locked = r; });
  const memberTx = db.transaction(async (trx) => {
    await trx('PaymentRequest').insert({ id: uid('pay'), memberId, amountTzs: 1000, status: 'approved', provider: 'azampay', reference: t, requestedAt: new Date() });
    locked(); await held;
  });
  await lockTaken;
  const partnerDecision = post(`/payment-notices/${n.id}/decide`, { decision: 'approve' }, A.approver);
  await new Promise(r => setTimeout(r, 300));
  release(); await memberTx;
  const d = await partnerDecision;
  assert.deepEqual([d.status, d.body.error], [409, 'reference_used_by_another_payment']);
  const approved = await db('PaymentRequest').where({ status: 'approved' }).whereRaw(`regexp_replace(upper(reference), '[^A-Z0-9]', '', 'g') = ?`, [referenceKey(t)]);
  assert.equal(approved.length, 1, 'one approved payment holds the transaction');
  assert.equal(approved[0].partnerNoticeId, null);
});

test('R-13 one partner reference on two accounts: the second is refused without naming the first account', async () => {
  const [a, b] = [await partner('trainer'), await partner('trainer')];
  const [{ invoice: ia }, { invoice: ib }] = [await invoiced(a, PLAN.trainerGrowth.versionId), await invoiced(b, PLAN.trainerGrowth.versionId)];
  const ref = `BANK${tag().toUpperCase()}`;
  await partnerNotice(ia.id, ia.totalTzs, 'bank_transfer', ref);
  const second = await post(`/invoices/${ib.id}/payment-notices`, { amountTzs: ib.totalTzs, method: 'bank_transfer', reference: ref.toLowerCase(), paidOn: today() }, A.verifier);
  assert.deepEqual([second.status, second.body.error], [409, 'reference_already_used']);
});

test('R-13 through adminPaymentService.decide: a member approval of a transaction a partner already holds is refused, not thrown', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const t = `MP${tag().toUpperCase()}E6`;
  const n = await partnerNotice(invoice.id, invoice.totalTzs, 'mobile_money', t);
  ok(await post(`/payment-notices/${n.id}/verify`, { note: 'seen' }, A.verifier2));
  ok(await post(`/payment-notices/${n.id}/decide`, { decision: 'approve' }, A.approver));
  const id = uid('pay');
  await db('PaymentRequest').insert({ id, memberId: await user('member'), amountTzs: 1000, status: 'pending', provider: 'azampay', reference: null, requestedAt: new Date() });
  const out = await adminPaymentService.decide({ id, decision: 'approve', reference: t, actorId: 'provider', amountTzs: 1000, automated: true });
  assert.equal(out.error, 'reference_already_used', JSON.stringify(out));
  assert.equal((await db('PaymentRequest').where({ id }).first()).status, 'pending');
});

// ── P5c entry gate · review R-02: reversal of a payment whose credit was used ───────────────────────────────────────
const credit = async p => billing.internals.creditBalance(await accountId(p));
const obligationOf = noticeId => db('PartnerReversalReconciliation').where({ noticeId }).first();
/** A second issued invoice of 11,800 (10,000 + 18% TEST tax) on the partner's account. */
async function secondInvoice(p) {
  await approved('one_time_charge', { ...p, description: 'TEST extra', unitPriceTzs: 10000 });
  return ok(await post(`/invoices/${ok(await post('/invoices', { billingAccountId: await accountId(p) }), 201).invoice.id}/issue`)).invoice;
}
const reverse = (noticeId, reason = 'Spec: bank recalled the transfer') => approved('payment_reversal', { noticeId }, { reason });
async function reconcile(noticeId, resolution, resolutionRef) {
  return approved('reversal_reconcile', { noticeId, resolution, ...(resolutionRef ? { resolutionRef } : {}) }, { reason: `Spec: ${resolution}` });
}
const numbers = o => [Number(o.paymentCreditTzs), Number(o.reversedCreditTzs), Number(o.consumedCreditTzs), Number(o.creditNoteHoldTzs), Number(o.creditNoteConsumedTzs), o.status, o.resolution];

test('R-02 unused overpayment credit is reversed with the payment; nothing is owed and the case can close', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs + 5000);
  assert.equal(await credit(p), 5000);
  await reverse(paid.notice.id);
  assert.deepEqual(numbers(await obligationOf(paid.notice.id)), [5000, 5000, 0, 0, 0, 'resolved', 'nothing_owed']);
  assert.equal(await credit(p), 0);
  const c = ok(await get(`/reconciliation/reversals/${paid.notice.id}`));
  assert.equal(c.requiredActions.some(a => a.action === 'resolve_credit_obligation'), false);
  ok(await post(`/reconciliation/reversals/${paid.notice.id}/resolve`, { decision: 'await_new_payment', note: 'Partner will pay again' }));
});

test('R-02 partly used credit: the rest is reversed, the used part is owed (never a negative balance, never taken back from the other invoice)', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs + 15000);
  const inv2 = await secondInvoice(p);
  ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 11800 }));
  await reverse(paid.notice.id);
  assert.deepEqual(numbers(await obligationOf(paid.notice.id)), [15000, 3200, 11800, 0, 0, 'open', null]);
  assert.equal(await credit(p), 0, 'the balance is not driven below zero');
  assert.equal((await db('PartnerInvoice').where({ id: inv2.id }).first()).status, 'paid', 'the invoice the credit paid stays paid');
  const c = ok(await get(`/reconciliation/reversals/${paid.notice.id}`));
  assert.deepEqual(c.requiredActions.find(a => a.action === 'resolve_credit_obligation').amountTzs, 11800);
  assert.deepEqual(c.creditObligation.consumedCreditTzs, 11800);
  assert.ok(ok(await get('/reconciliation')).reversalObligations.some(o => o.noticeId === paid.notice.id && o.owedTzs === 11800));
  // A recorded decision cannot close it while money is unaccounted for.
  // Recording the administrator's decision changes no money: the obligation stays open until two people close it.
  ok(await post(`/reconciliation/reversals/${paid.notice.id}/resolve`, { decision: 'await_new_payment', note: 'Partner will pay again' }));
  assert.equal((await obligationOf(paid.notice.id)).status, 'open', 'a recorded decision does not close what is owed');
  // Two people close it against a debit adjustment that covers the amount (smaller or unknown references are refused).
  const untied = await approved('debit_adjustment', { ...p, description: 'TEST not raised for this reversal', amountTzs: 11800 });
  assert.equal((await post('/requests', { kind: 'reversal_reconcile', payload: { noticeId: paid.notice.id, resolution: 'debit_adjustment', resolutionRef: untied.result.refId }, reason: 'Spec untied' }, A.adjMaker)).body.error, 'resolution_ref_not_found', 'review F2: a debit raised for something else does not count');
  const small = await approved('debit_adjustment', { ...p, description: 'TEST small', amountTzs: 100, reversalNoticeId: paid.notice.id });
  assert.equal((await post('/requests', { kind: 'reversal_reconcile', payload: { noticeId: paid.notice.id, resolution: 'debit_adjustment', resolutionRef: small.result.refId }, reason: 'Spec too small' }, A.adjMaker)).body.error, 'resolution_ref_too_small');
  assert.equal((await post('/requests', { kind: 'reversal_reconcile', payload: { noticeId: paid.notice.id, resolution: 'debit_adjustment', resolutionRef: 'pfa_nope' }, reason: 'Spec unknown' }, A.adjMaker)).body.error, 'resolution_ref_not_found');
  const debit = await approved('debit_adjustment', { ...p, description: 'TEST recover used credit', amountTzs: 11800, reversalNoticeId: paid.notice.id });
  await reconcile(paid.notice.id, 'debit_adjustment', debit.result.refId);
  assert.deepEqual(numbers(await obligationOf(paid.notice.id)).slice(5), ['resolved', 'debit_adjustment']);
  // The same debit cannot close a second obligation.
  const q = await partner('trainer');
  const g = await invoiced(q, PLAN.trainerGrowth.versionId);
  const gp = await pay(g.invoice.id, g.invoice.totalTzs + 11800);
  ok(await post(`/invoices/${(await secondInvoice(q)).id}/apply-credit`, { amountTzs: 11800 }));
  await reverse(gp.notice.id);
  assert.equal((await post('/requests', { kind: 'reversal_reconcile', payload: { noticeId: gp.notice.id, resolution: 'debit_adjustment', resolutionRef: debit.result.refId }, reason: 'Spec reuse' }, A.adjMaker)).body.error, 'resolution_ref_not_found', 'another account\'s debit is not found');
});

test('R-02 fully used credit: nothing to reverse, all of it owed; written off by two people', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs + 11800);
  ok(await post(`/invoices/${(await secondInvoice(p)).id}/apply-credit`, { amountTzs: 11800 }));
  await reverse(paid.notice.id);
  assert.deepEqual(numbers(await obligationOf(paid.notice.id)), [11800, 0, 11800, 0, 0, 'open', null]);
  assert.equal(await credit(p), 0);
  await reconcile(paid.notice.id, 'written_off');
  const o = await obligationOf(paid.notice.id);
  assert.deepEqual([o.status, o.resolution], ['resolved', 'written_off']);
  assert.notEqual(o.resolvedBy, (await db('PartnerFinancialRequest').where({ id: o.resolutionRequestId }).first()).requestedBy, 'two people');
  assert.equal((await db('PartnerFinancialAdjustment').where({ billingAccountId: await accountId(p), kind: 'refund_request' })).length, 0, 'no refund was created');
});

test('R-02 credit-note credit left without money is held, not removed; released (kept by the partner) once closed', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs);
  await approved('credit_note', { invoiceId: invoice.id, amountTzs: 11800, disposition: 'account_credit' });
  assert.equal(await credit(p), 11800);
  await reverse(paid.notice.id);
  assert.deepEqual(numbers(await obligationOf(paid.notice.id)), [0, 0, 0, 11800, 0, 'open', null]);
  assert.equal(await credit(p), 11800, 'the credit note is not taken back');
  const inv2 = await secondInvoice(p);
  assert.deepEqual((await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 1 })).body, { error: 'insufficient_credit', creditTzs: 0, heldTzs: 11800 });
  assert.equal((await post('/requests', { kind: 'refund_request', payload: { billingAccountId: await accountId(p), amountTzs: 1 }, reason: 'Spec refund held' }, A.adjMaker)).body.error, 'insufficient_credit');
  // The partner pays again; two people close the case against that payment and the credit can be used again.
  const again = await pay(invoice.id, invoice.totalTzs);
  await reconcile(paid.notice.id, 'repaid', again.notice.id);
  ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 11800 }));
});

test('R-02 several payments reversed in turn: every used shilling is owed exactly once', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const a = await pay(invoice.id, invoice.totalTzs + 4000);
  const b = await pay(invoice.id, 6000); // invoice already paid: all credit
  assert.equal(await credit(p), 10000);
  ok(await post(`/invoices/${(await secondInvoice(p)).id}/apply-credit`, { amountTzs: 7000 }));
  await reverse(b.notice.id);
  assert.deepEqual(numbers(await obligationOf(b.notice.id)), [6000, 3000, 3000, 0, 0, 'open', null]);
  await reverse(a.notice.id);
  assert.deepEqual(numbers(await obligationOf(a.notice.id)), [4000, 0, 4000, 0, 0, 'open', null]);
  assert.equal(await credit(p), 0);
  const all = await db('PartnerReversalReconciliation').where({ billingAccountId: await accountId(p) });
  assert.equal(all.reduce((s, o) => s + Number(o.consumedCreditTzs), 0), 7000, 'owed = the credit that was used');
});

test('R-02 credit used and the payment reversed at the same moment: books stay whole whichever lands first', async () => {
  for (let i = 0; i < 3; i += 1) {
    const p = await partner('trainer');
    const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
    const paid = await pay(invoice.id, invoice.totalTzs + 10000);
    const inv2 = await secondInvoice(p);
    const req = ok(await post('/requests', { kind: 'payment_reversal', payload: { noticeId: paid.notice.id }, reason: 'Spec concurrent reversal' }, A.adjMaker), 201).request;
    const [use, rev] = await Promise.all([post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 10000 }), post(`/requests/${req.id}/decide`, { decision: 'approve' }, A.adjApprover)]);
    assert.equal(rev.status, 200, JSON.stringify(rev.body));
    const o = await obligationOf(paid.notice.id);
    const used = use.status === 200 ? 10000 : 0;
    if (use.status !== 200) assert.equal(use.body.error, 'insufficient_credit');
    assert.equal(Number(o.reversedCreditTzs) + Number(o.consumedCreditTzs), 10000);
    assert.equal(Number(o.consumedCreditTzs), used, 'owed = what was used');
    assert.equal(await credit(p), 0);
  }
});

test('R-02 a reversal that fails part-way leaves nothing behind and can be approved again', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs + 2000);
  const req = ok(await post('/requests', { kind: 'payment_reversal', payload: { noticeId: paid.notice.id }, reason: 'Spec failing reversal' }, A.adjMaker), 201).request;
  const before = JSON.stringify([await db('PartnerCreditEntry').where({ billingAccountId: await accountId(p) }).orderBy('id'), await db('PartnerPaymentAllocation').where({ noticeId: paid.notice.id }).orderBy('id'), await db('PartnerInvoice').where({ id: invoice.id }).first()]);
  // Injected failure at the last write of the reversal (the reconciliation record).
  await db.raw(`CREATE FUNCTION spec_fail_reconciliation() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'spec injected failure'; END $$ LANGUAGE plpgsql`);
  await db.raw(`CREATE TRIGGER spec_fail_reconciliation_trg BEFORE INSERT ON "PartnerReversalReconciliation" FOR EACH ROW WHEN (NEW."noticeId" = '${paid.notice.id}') EXECUTE FUNCTION spec_fail_reconciliation()`);
  try {
    const failed = await post(`/requests/${req.id}/decide`, { decision: 'approve' }, A.adjApprover);
    assert.ok(failed.status >= 500, JSON.stringify(failed.body));
  } finally {
    await db.raw('DROP TRIGGER IF EXISTS spec_fail_reconciliation_trg ON "PartnerReversalReconciliation"');
    await db.raw('DROP FUNCTION IF EXISTS spec_fail_reconciliation()');
  }
  assert.equal((await db('PartnerFinancialRequest').where({ id: req.id }).first()).status, 'pending');
  assert.equal((await db('PartnerPaymentNotice').where({ id: paid.notice.id }).first()).status, 'approved');
  const after = JSON.stringify([await db('PartnerCreditEntry').where({ billingAccountId: await accountId(p) }).orderBy('id'), await db('PartnerPaymentAllocation').where({ noticeId: paid.notice.id }).orderBy('id'), await db('PartnerInvoice').where({ id: invoice.id }).first()]);
  assert.equal(after, before, 'nothing was written');
  ok(await post(`/requests/${req.id}/decide`, { decision: 'approve' }, A.adjApprover));
  assert.deepEqual(numbers(await obligationOf(paid.notice.id)), [2000, 2000, 0, 0, 0, 'resolved', 'nothing_owed']);
});

// ── P5c entry gate · review R-11: database safeguards ───────────────────────────────────────────────────────────────
/** As production would run it: without the CI test bypass. */
const strict = async fn => db.transaction(async (trx) => { await trx.raw("SET LOCAL fitflex.audit_test_bypass = 'off'"); return fn(trx); });

test('R-11 a payment notice cannot be rewritten, moved backwards, re-attributed or deleted, even by a direct database write', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs);
  const id = paid.notice.id;
  for (const patch of [{ amountTzs: 1 }, { reference: 'OTHER-REF' }, { invoiceId: invoice.id + 'x' }, { submittedBy: 'someone' }, { paidOn: '2020-01-01' }]) {
    await assert.rejects(db('PartnerPaymentNotice').where({ id }).update(patch), /partner_notice_fixed|violates foreign key/, JSON.stringify(patch));
  }
  await assert.rejects(db('PartnerPaymentNotice').where({ id }).update({ verifiedBy: A.approver.sub }), /partner_notice_people_fixed/);
  await assert.rejects(db('PartnerPaymentNotice').where({ id }).update({ decidedBy: A.verifier2.sub }), /partner_notice_people_fixed|partner_notice_people_ck/);
  await assert.rejects(db('PartnerPaymentNotice').where({ id }).update({ status: 'submitted' }), /partner_notice_status: approved cannot become submitted/);
  await assert.rejects(strict(trx => trx('PartnerPaymentNotice').where({ id }).del()), /partner_notice_kept/);
  // The submitter can never be recorded as the verifier.
  const n2 = ok(await post(`/invoices/${invoice.id}/payment-notices`, { amountTzs: 100, method: 'bank_transfer', reference: reference(), paidOn: today() }, A.verifier), 201).notice;
  await assert.rejects(db('PartnerPaymentNotice').where({ id: n2.id }).update({ status: 'verified', verifiedBy: A.verifier.sub, verifiedAt: new Date() }), /partner_notice_verifier_not_submitter_ck/);
  // The normal path is untouched: withdraw is still possible.
  assert.equal((await billing.withdrawNotice({ id: n2.id, actor: A.verifier.sub })).notice.status, 'withdrawn');
});

test('R-11 what an issued charge costs cannot be changed, and a charge on an issued invoice cannot be deleted', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const charge = await db('PartnerCharge').where({ invoiceId: invoice.id }).first();
  for (const patch of [{ netTzs: 1, grossTzs: Number(charge.taxTzs) + 1 }, { unitPriceTzs: 1 }, { quantity: 2 }, { billingAccountId: charge.billingAccountId + 'x' }, { sourceKey: 'other' }]) {
    await assert.rejects(db('PartnerCharge').where({ id: charge.id }).update(patch), /partner_charge_fixed|violates foreign key/, JSON.stringify(patch));
  }
  await assert.rejects(strict(trx => trx('PartnerCharge').where({ id: charge.id }).del()), /partner_charge_kept/);
  // Status and application still move as before.
  await db('PartnerCharge').where({ id: charge.id }).update({ updatedAt: new Date() });
});

test('R-11 maker-checker rules are database constraints and are validated', async () => {
  const rows = (await db.raw(`SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('partner_notice_verifier_not_submitter_ck', 'partner_obs_run_approver_not_creator_ck', 'partner_notice_people_ck', 'partner_fin_request_other_person_ck', 'partner_commercial_request_two_people_ck') ORDER BY 1`)).rows;
  assert.deepEqual(rows.map(r => [r.conname, r.convalidated]), [
    ['partner_commercial_request_two_people_ck', true], ['partner_fin_request_other_person_ck', true], ['partner_notice_people_ck', true],
    ['partner_notice_verifier_not_submitter_ck', true], ['partner_obs_run_approver_not_creator_ck', true]]);
});

// ── P5c entry gate · review R-10: tax jurisdiction by two people ───────────────────────────────────────────────────
test('R-10 one person sets only the first jurisdiction; any change needs a second person, a reason and a date, and never re-prices an issued invoice', async () => {
  const p = await partner('trainer'); // first assignment: TZ-TEST, by one person (set-up)
  ok(await post('/accounts/tax-jurisdiction', { subjectType: p.subjectType, subjectId: p.subjectId, jurisdiction: 'TZ-TEST' })); // same value: no change
  for (const j of ['TZ-TESTINC', null]) {
    assert.deepEqual((await post('/accounts/tax-jurisdiction', { subjectType: p.subjectType, subjectId: p.subjectId, jurisdiction: j })).body, { error: 'tax_jurisdiction_needs_approval', requestKind: 'tax_jurisdiction_change' });
  }
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const issuedBefore = await db('PartnerInvoice').where({ id: invoice.id }).first();
  const acc = await accountId(p);
  // Configuration scope, two different people; no past dates; no no-op; unknown jurisdictions refused.
  const ask = body => post('/requests', { kind: 'tax_jurisdiction_change', payload: { billingAccountId: acc, ...body }, reason: 'Spec: partner registered elsewhere' }, A.cfgMaker);
  assert.equal((await post('/requests', { kind: 'tax_jurisdiction_change', payload: { billingAccountId: acc, jurisdiction: 'TZ-TESTINC' }, reason: 'Spec scope' }, A.adjMaker)).status, 403);
  assert.equal((await ask({ jurisdiction: 'TZ-TEST' })).body.error, 'no_change');
  assert.equal((await ask({ jurisdiction: 'TZ-NOPE' })).body.error, 'tax_configuration_missing');
  assert.equal((await ask({ jurisdiction: 'TZ-TESTINC', effectiveFrom: new Date(Date.now() - DAY).toISOString() })).body.error, 'effective_date_in_past');
  const req = ok(await ask({ jurisdiction: 'TZ-TESTINC' }), 201).request;
  assert.deepEqual(req.summary.warnings.map(w => w.code), ['issued_invoices_not_recalculated', 'tax_policy_subject_to_accountant_and_counsel']);
  assert.equal((await post(`/requests/${req.id}/decide`, { decision: 'approve' }, A.cfgMaker)).status, 403, 'not by the person who asked');
  ok(await post(`/requests/${req.id}/decide`, { decision: 'approve' }, A.cfgChecker));
  assert.equal((await db('PartnerBillingAccount').where({ id: acc }).first()).taxJurisdiction, 'TZ-TESTINC');
  const row = await db('PartnerTaxJurisdictionAssignment').where({ billingAccountId: acc, source: 'approved' }).first();
  assert.deepEqual([row.previousJurisdiction, row.jurisdiction, row.requestedBy !== row.approvedBy, row.reason.length >= 5], ['TZ-TEST', 'TZ-TESTINC', true, true]);
  await assert.rejects(db('PartnerTaxJurisdictionAssignment').where({ id: row.id }).update({ jurisdiction: 'TZ-TEST' }), /append-only/);
  assert.equal(JSON.stringify(await db('PartnerInvoice').where({ id: invoice.id }).first()), JSON.stringify(issuedBefore), 'the issued invoice is untouched');
  // A future-dated change applies from its date only; one scheduled change at a time.
  const later = new Date(Date.now() + 10 * DAY);
  await approved('tax_jurisdiction_change', { billingAccountId: acc, jurisdiction: 'TZ-TEST', effectiveFrom: later.toISOString() }, { config: true });
  assert.equal((await ask({ jurisdiction: 'TZ-TESTNONE' })).body.error, 'change_already_scheduled');
  const accRow = await db('PartnerBillingAccount').where({ id: acc }).first();
  assert.equal(accRow.taxJurisdiction, 'TZ-TESTINC', 'not yet');
  assert.equal(await billing.internals.jurisdictionAt(accRow, new Date()), 'TZ-TESTINC');
  assert.equal(await billing.internals.jurisdictionAt(accRow, new Date(+later + 1000)), 'TZ-TEST');
  assert.equal(await billing.internals.jurisdictionAt(accRow, new Date(0)), 'TZ-TEST', 'the initial set-up applies from the start');
  // Review F5: once the date has come the account's own column follows (lookups read it); idempotent.
  assert.ok(await billing.internals.syncDueJurisdictions(new Date(+later + 1000)) >= 1);
  assert.equal((await db('PartnerBillingAccount').where({ id: acc }).first()).taxJurisdiction, 'TZ-TEST');
  // Review F4: a request with no date carries none; it takes effect when approved.
  assert.equal((await db('PartnerFinancialRequest').where({ id: req.id }).first()).payload.effectiveFrom, null);
});

test('§8 once an account has financial activity, even its first jurisdiction needs a second person', async () => {
  const p = await partner('trainer', null);
  // An account with no jurisdiction yet, holding credit (financial activity), as an older account could.
  const acc = `pba_spec8_${Date.now()}`;
  await db('PartnerBillingAccount').insert({ id: acc, subjectType: p.subjectType, subjectId: p.subjectId });
  await db('PartnerCreditEntry').insert({ id: `pce_spec8_${Date.now()}`, billingAccountId: acc, amountTzs: 1000, sourceType: 'adjustment', sourceId: 'spec', createdBy: 'spec', createdAt: new Date() });
  assert.equal((await db('PartnerBillingAccount').where({ id: acc }).first()).taxJurisdiction ?? null, null);
  assert.deepEqual((await post('/accounts/tax-jurisdiction', { subjectType: p.subjectType, subjectId: p.subjectId, jurisdiction: 'TZ-TEST' })).body, { error: 'tax_jurisdiction_needs_approval', requestKind: 'tax_jurisdiction_change' });
  await approved('tax_jurisdiction_change', { billingAccountId: acc, jurisdiction: 'TZ-TEST' }, { config: true });
  assert.equal((await db('PartnerBillingAccount').where({ id: acc }).first()).taxJurisdiction, 'TZ-TEST');
  const row = await db('PartnerTaxJurisdictionAssignment').where({ billingAccountId: acc }).first();
  assert.deepEqual([row.source, row.previousJurisdiction, row.requestedBy !== row.approvedBy], ['approved', null, true]);
});

// ── P5c gate · independent review follow-up (F1–F3) ─────────────────────────────────────────────────────────────────
test('review F1: two payments on one invoice reversed in turn count credit-note credit once', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const a = Math.floor(invoice.totalTzs / 2); const b = invoice.totalTzs - a;
  const pa = await pay(invoice.id, a); const pb = await pay(invoice.id, b);
  await approved('credit_note', { invoiceId: invoice.id, amountTzs: invoice.totalTzs, disposition: 'account_credit' });
  await reverse(pa.notice.id); await reverse(pb.notice.id);
  const rows = await Promise.all([pa, pb].map(x => obligationOf(x.notice.id)));
  const creditNote = rows.reduce((s, o) => s + Number(o.creditNoteHoldTzs) + Number(o.creditNoteConsumedTzs), 0);
  assert.equal(creditNote, invoice.totalTzs, JSON.stringify(rows.map(numbers)));
  assert.deepEqual(rows.map(o => Number(o.creditNoteHoldTzs)), [a, b]);
});

test('review F2/F3: an unrelated payment never closes an obligation; one repayment closes one obligation, even when approved at the same moment', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const a = Math.floor(invoice.totalTzs / 2); const b = invoice.totalTzs - a;
  const pa = await pay(invoice.id, a); const pb = await pay(invoice.id, b);
  await approved('credit_note', { invoiceId: invoice.id, amountTzs: invoice.totalTzs, disposition: 'account_credit' });
  await reverse(pa.notice.id); await reverse(pb.notice.id);
  // A payment of another invoice is not a repayment of this one.
  const inv2 = await secondInvoice(p);
  const other = await pay(inv2.id, inv2.totalTzs);
  assert.equal((await post('/requests', { kind: 'reversal_reconcile', payload: { noticeId: pa.notice.id, resolution: 'repaid', resolutionRef: other.notice.id }, reason: 'Spec unrelated' }, A.adjMaker)).body.error, 'resolution_ref_not_found');
  // The invoice is paid again once; two requests cite that payment for the two obligations and are approved together.
  const again = await pay(invoice.id, invoice.totalTzs);
  const reqs = await Promise.all([pa, pb].map(x => post('/requests', { kind: 'reversal_reconcile', payload: { noticeId: x.notice.id, resolution: 'repaid', resolutionRef: again.notice.id }, reason: 'Spec same repayment' }, A.adjMaker)));
  const decided = await Promise.all(reqs.map(r => post(`/requests/${ok(r, 201).request.id}/decide`, { decision: 'approve' }, A.adjApprover)));
  assert.deepEqual(decided.map(d => d.status).sort(), [200, 409], JSON.stringify(decided.map(d => d.body)));
  assert.equal(decided.find(d => d.status === 409).body.error, 'resolution_ref_already_used');
  assert.equal((await db('PartnerReversalReconciliation').where({ resolutionRef: again.notice.id })).length, 1);
});

// ── R-14 (owner 2026-12-16 §5): request idempotency and business-duplicate detection ─────────────────────────────────
test('R-14 same key and same request returns the original; a different request with that key is refused; per person; concurrent sends make one', async () => {
  const p = await partner('trainer');
  const body = key => ({ kind: 'account_credit', payload: { subjectType: p.subjectType, subjectId: p.subjectId, amountTzs: 1000 }, reason: 'Spec goodwill credit', idempotencyKey: key });
  const key = `spec-${tag()}-r14a`;
  const first = ok(await post('/requests', body(key), A.adjMaker), 201);
  const again = ok(await post('/requests', body(key), A.adjMaker));
  assert.deepEqual([again.replayed, again.request.id], [true, first.request.id]);
  const changed = await post('/requests', { ...body(key), payload: { ...body(key).payload, amountTzs: 2000 } }, A.adjMaker);
  assert.deepEqual([changed.status, changed.body.error, changed.body.requestId], [409, 'idempotency_key_conflict', first.request.id]);
  assert.equal((await post('/requests', body('short'), A.adjMaker)).body.field, 'idempotencyKey');
  // Another person may use the same key text: keys belong to the person who sent them.
  ok(await post('/requests', body(key), A.adjMaker2), 201);
  // Three simultaneous sends with one key: one request.
  const k2 = `spec-${tag()}-r14b`;
  const burst = await Promise.all([1, 2, 3].map(() => post('/requests', body(k2), A.adjMaker)));
  assert.deepEqual(burst.map(r => r.status).sort(), [200, 200, 201]);
  assert.equal(new Set(burst.map(r => r.body.request.id)).size, 1);
  assert.equal((await db('PartnerFinancialRequest').where({ idempotencyKey: k2 })).length, 1);
});

test('R-14 the same business transaction under different keys is flagged, never refused outright; the approver must acknowledge it', async () => {
  const p = await partner('trainer');
  const req = key => post('/requests', { kind: 'account_credit', payload: { subjectType: p.subjectType, subjectId: p.subjectId, amountTzs: 1500 }, reason: 'Spec goodwill credit', idempotencyKey: key }, A.adjMaker);
  const a = ok(await req(`spec-${tag()}-dupA`), 201).request;
  const b = ok(await req(`spec-${tag()}-dupB`), 201).request;
  assert.equal(a.summary.warnings?.some(w => w.code === 'possible_duplicate') ?? false, false);
  assert.deepEqual(b.summary.warnings.find(w => w.code === 'possible_duplicate').requestIds, [a.id]);
  ok(await post(`/requests/${a.id}/decide`, { decision: 'approve' }, A.adjApprover)).request;
  const blocked = await post(`/requests/${b.id}/decide`, { decision: 'approve' }, A.adjApprover);
  assert.deepEqual([blocked.status, blocked.body.error, blocked.body.requestIds], [409, 'possible_duplicate', [a.id]]);
  assert.equal((await db('PartnerFinancialRequest').where({ id: b.id }).first()).status, 'pending', 'still pending, not refused for good');
  ok(await post(`/requests/${b.id}/decide`, { decision: 'approve', acknowledgeDuplicate: true }, A.adjApprover));
  const trail = await db('AuditLog').where({ target: b.id, action: 'partner_financial_request_approved' }).first();
  assert.deepEqual(JSON.parse(typeof trail.after === 'string' ? trail.after : JSON.stringify(trail.after)).acknowledgedDuplicates, [a.id]);
  // A different amount is a different transaction: no flag.
  const c = ok(await post('/requests', { kind: 'account_credit', payload: { subjectType: p.subjectType, subjectId: p.subjectId, amountTzs: 1600 }, reason: 'Spec goodwill credit' }, A.adjMaker), 201).request;
  assert.equal(c.summary.warnings?.some(w => w.code === 'possible_duplicate') ?? false, false);
});

// ── P5c gate · independent re-review follow-up (N1–N5) ─────────────────────────────────────────────────────────────
const ask = (kind, payload, reason = 'Spec re-review') => post('/requests', { kind, payload, reason }, A.adjMaker);
const decide = async r => post(`/requests/${ok(r, 201).request.id}/decide`, { decision: 'approve' }, A.adjApprover);
const spendable = async p => { const id = await accountId(p); return (await billing.internals.creditBalance(id)) - (await billing.internals.heldCredit(id)); };

test('re-review N1: reversing the payment that repaid an obligation reopens it; spent credit becomes owed, never lost or negative', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const T = invoice.totalTzs;
  const n1 = await pay(invoice.id, T);
  await approved('credit_note', { invoiceId: invoice.id, amountTzs: T, disposition: 'account_credit' });
  await reverse(n1.notice.id);
  assert.deepEqual(numbers(await obligationOf(n1.notice.id)).slice(3), [T, 0, 'open', null]);
  const n2 = await pay(invoice.id, T);
  await reconcile(n1.notice.id, 'repaid', n2.notice.id);
  // The partner spends the released credit on another invoice.
  const inv2 = await secondInvoice(p);
  const use = Math.min(T, inv2.totalTzs);
  ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: use }));
  await reverse(n2.notice.id);
  const o = await obligationOf(n1.notice.id);
  assert.deepEqual([o.status, o.resolution, o.resolutionRef], ['open', null, null], 'the repayment is gone: the obligation is open again');
  assert.equal(Number(o.creditNoteHoldTzs) + Number(o.creditNoteConsumedTzs), T, 'all of the credit-note credit is accounted for');
  assert.equal(Number(o.creditNoteConsumedTzs), use, 'what was spent is owed');
  assert.ok((await spendable(p)) >= 0, 'never a negative balance');
  assert.deepEqual(numbers(await obligationOf(n2.notice.id)).slice(5), ['resolved', 'nothing_owed'], 'not counted twice');
  assert.ok(await db('PartnerBillingEvent').where({ kind: 'reversal_obligation_reopened', refId: n1.notice.id }).first());
});

test('re-review N2: "repaid" must cover owed and held; paying the reversed invoice again never covers credit already spent', async () => {
  // A: held credit-note credit; a small payment on the invoice does not release it.
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const n1 = await pay(invoice.id, invoice.totalTzs);
  await approved('credit_note', { invoiceId: invoice.id, amountTzs: invoice.totalTzs, disposition: 'account_credit' });
  await reverse(n1.notice.id);
  const small = await pay(invoice.id, 100);
  const r1 = await ask('reversal_reconcile', { noticeId: n1.notice.id, resolution: 'repaid', resolutionRef: small.notice.id });
  assert.deepEqual([r1.body.error, r1.body.requiredTzs, r1.body.coveredTzs], ['resolution_ref_too_small', invoice.totalTzs, 100]);
  // B: an overpayment whose credit settled another invoice; paying the first invoice exactly is not a repayment of it.
  const q = await partner('trainer');
  const { invoice: i1 } = await invoiced(q, PLAN.trainerGrowth.versionId);
  const over = await pay(i1.id, i1.totalTzs + 11800);
  const inv2 = await secondInvoice(q);
  ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 11800 }));
  await reverse(over.notice.id);
  assert.equal(Number((await obligationOf(over.notice.id)).consumedCreditTzs), 11800);
  const again = await pay(i1.id, i1.totalTzs);
  const r2 = await ask('reversal_reconcile', { noticeId: over.notice.id, resolution: 'repaid', resolutionRef: again.notice.id });
  assert.deepEqual([r2.status, r2.body.error], [409, 'used_credit_needs_debit_adjustment']);
  assert.equal((await obligationOf(over.notice.id)).status, 'open');
});

test('P7.0 §2 re-review M-1: restoring what a reversal left owed needs no new authority, up to that amount; more is a new commitment', async () => {
  const full = await partner('gym_operator');
  const { gymId, ...p } = full;
  const { invoice } = await invoiced(p, PLAN.gymGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs + 11800);
  const inv2 = await secondInvoice(p);
  ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 11800 }));
  await reverse(paid.notice.id);
  // The owner's designation ends with no successor: no new commitment may be made for them.
  await db('PartnerGymBillingOwner').where({ gymId }).whereNull('endsAt').update({ endsAt: new Date() });
  partnerPlanService.invalidate();
  const extra = await post('/requests', { kind: 'debit_adjustment', payload: { ...p, description: 'TEST beyond what is owed', amountTzs: 11801, reversalNoticeId: paid.notice.id }, reason: 'Spec beyond' }, A.adjMaker);
  assert.deepEqual([extra.status, extra.body.error], [409, 'billing_owner_not_designated']);
  assert.deepEqual((await post('/requests', { kind: 'debit_adjustment', payload: { ...p, description: 'TEST new debit', amountTzs: 500 }, reason: 'Spec new' }, A.adjMaker)).body.error, 'billing_owner_not_designated');
  const restored = await approved('debit_adjustment', { ...p, description: 'TEST recover used credit', amountTzs: 11800, reversalNoticeId: paid.notice.id });
  // Once it is restored, a second debit against the same reversal is a new commitment; after the case closes it is refused outright.
  assert.deepEqual((await post('/requests', { kind: 'debit_adjustment', payload: { ...p, description: 'TEST again', amountTzs: 100, reversalNoticeId: paid.notice.id }, reason: 'Spec again' }, A.adjMaker)).body.error, 'billing_owner_not_designated');
  await reconcile(paid.notice.id, 'debit_adjustment', restored.result.refId);
  assert.equal((await post('/requests', { kind: 'debit_adjustment', payload: { ...p, description: 'TEST closed', amountTzs: 100, reversalNoticeId: paid.notice.id }, reason: 'Spec closed' }, A.adjMaker)).status, 400);
});

test('re-review N3: a debit adjustment counts by its live charge; once it closed an obligation that charge cannot be cancelled or voided', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs + 11800);
  const inv2 = await secondInvoice(p);
  ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 11800 }));
  await reverse(paid.notice.id);
  const chargeOf = async adj => (await db('PartnerFinancialAdjustment').where({ id: adj.result.refId }).first()).chargeId;
  // A cancelled charge recovers nothing.
  const first = await approved('debit_adjustment', { ...p, description: 'TEST recover', amountTzs: 11800, reversalNoticeId: paid.notice.id });
  await approved('charge_cancel', { chargeId: await chargeOf(first) });
  const r1 = await ask('reversal_reconcile', { noticeId: paid.notice.id, resolution: 'debit_adjustment', resolutionRef: first.result.refId });
  assert.deepEqual([r1.status, r1.body.error, r1.body.chargeStatus], [409, 'resolution_charge_not_receivable', 'cancelled']);
  // A live charge closes it; afterwards that charge cannot be cancelled.
  const second = await approved('debit_adjustment', { ...p, description: 'TEST recover again', amountTzs: 11800, reversalNoticeId: paid.notice.id });
  await reconcile(paid.notice.id, 'debit_adjustment', second.result.refId);
  const cancel = await decide(await ask('charge_cancel', { chargeId: await chargeOf(second) }));
  assert.deepEqual([cancel.status, cancel.body.error], [409, 'charge_recovers_reversal']);
  assert.equal((await db('PartnerCharge').where({ id: await chargeOf(second) }).first()).status, 'pending');
});

test('re-review N4: a reversed payment\'s unapplied case is closed and can never become credit', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs);
  const caseId = `puc_spec_${Date.now()}`;
  await db('PartnerUnappliedCase').insert({ id: caseId, noticeId: paid.notice.id, invoiceId: invoice.id, billingAccountId: await accountId(p), paidTzs: invoice.totalTzs, reason: 'spec_not_applied', failures: 1, detectedAt: new Date(), lastFailedAt: new Date() });
  // Asked while the payment stood, approved after the reversal: refused at approval.
  const pending = ok(await ask('unapplied_resolve', { noticeId: paid.notice.id, resolution: 'account_credit' }), 201);
  await reverse(paid.notice.id);
  const c = await db('PartnerUnappliedCase').where({ id: caseId }).first();
  assert.deepEqual([c.status, c.resolution], ['resolved', 'payment_reversed']);
  const late = await post(`/requests/${pending.request.id}/decide`, { decision: 'approve' }, A.adjApprover);
  assert.equal(late.status, 409);
  assert.equal(await credit(p), 0, 'no credit from a reversed payment');
});

test('re-review N5: a case with money owed stays in the open list and cannot be marked "no action needed"', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs + 11800);
  const inv2 = await secondInvoice(p);
  ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 11800 }));
  await reverse(paid.notice.id);
  assert.deepEqual((await post(`/reconciliation/reversals/${paid.notice.id}/resolve`, { decision: 'no_action_needed', note: 'Spec: nothing to do' })).body, { error: 'credit_obligation_open', requiredAction: 'resolve_credit_obligation' });
  ok(await post(`/reconciliation/reversals/${paid.notice.id}/resolve`, { decision: 'await_new_payment', note: 'Spec: partner pays again' }));
  const row = ok(await get('/reconciliation/reversals')).rows.find(r => r.noticeId === paid.notice.id);
  assert.deepEqual([row?.state, row?.obligationOpen], ['open', true]);
});

// ── P5c gate · second re-review pass (R1–R4, R6) ───────────────────────────────────────────────────────────────────
/** Issue the pending charges of the account (e.g. a debit adjustment) as an invoice. */
async function invoicePending(p) {
  return ok(await post(`/invoices/${ok(await post('/invoices', { billingAccountId: await accountId(p) }), 201).invoice.id}/issue`)).invoice;
}
/** Approve two requests at the same moment (two different checkers' decisions racing). */
async function together(a, b) {
  const [ra, rb] = await Promise.all([a, b].map(([kind, payload]) => ask(kind, payload, 'Spec race')));
  return Promise.all([ra, rb].map(r => post(`/requests/${ok(r, 201).request.id}/decide`, { decision: 'approve' }, A.adjApprover)));
}

test('re-review R1: closing an obligation with a repayment and reversing that repayment at the same moment never leaves it closed on a reversed payment', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const n1 = await pay(invoice.id, invoice.totalTzs);
  await approved('credit_note', { invoiceId: invoice.id, amountTzs: invoice.totalTzs, disposition: 'account_credit' });
  await reverse(n1.notice.id);
  const n2 = await pay(invoice.id, invoice.totalTzs);
  const out = await together(['reversal_reconcile', { noticeId: n1.notice.id, resolution: 'repaid', resolutionRef: n2.notice.id }], ['payment_reversal', { noticeId: n2.notice.id }]);
  assert.equal(out[1].status, 200, JSON.stringify(out[1].body));
  const o = await obligationOf(n1.notice.id);
  assert.equal(o.status, 'open', `closed against a reversed payment: ${JSON.stringify(out.map(x => x.body?.error ?? x.status))}`);
  assert.equal(Number(o.creditNoteHoldTzs) + Number(o.creditNoteConsumedTzs), invoice.totalTzs);
});

test('re-review R2: an obligation repaid through its debit-adjustment invoice still counts when a later payment on the first invoice is reversed', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const a = Math.floor(invoice.totalTzs / 2); const b = invoice.totalTzs - a;
  const na = await pay(invoice.id, a); const nb = await pay(invoice.id, b);
  await approved('credit_note', { invoiceId: invoice.id, amountTzs: invoice.totalTzs, disposition: 'account_credit' });
  await reverse(na.notice.id);
  await approved('debit_adjustment', { ...p, description: 'TEST recover Na', amountTzs: a, reversalNoticeId: na.notice.id });
  const t = await invoicePending(p);
  const nt = await pay(t.id, t.totalTzs);
  await reconcile(na.notice.id, 'repaid', nt.notice.id);
  await reverse(nb.notice.id);
  const ob = await obligationOf(nb.notice.id);
  assert.equal(Number(ob.creditNoteHoldTzs) + Number(ob.creditNoteConsumedTzs), b, `not ${invoice.totalTzs}: Na's part was already paid for`);
});

test('re-review R4: on the invoice that recovers a reversal, other corrections stay possible but the recovery share cannot be credited away', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs + 11800);
  const inv2 = await secondInvoice(p);
  ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 11800 }));
  await reverse(paid.notice.id);
  const debit = await approved('debit_adjustment', { ...p, description: 'TEST recover', amountTzs: 11800, reversalNoticeId: paid.notice.id });
  await approved('one_time_charge', { ...p, description: 'TEST unrelated line', unitPriceTzs: 10000 });
  const t = await invoicePending(p);
  await reconcile(paid.notice.id, 'debit_adjustment', debit.result.refId);
  const recovery = Number((await db('PartnerCharge').where({ id: (await db('PartnerFinancialAdjustment').where({ id: debit.result.refId }).first()).chargeId }).first()).grossTzs);
  const other = t.totalTzs - recovery;
  assert.ok(other > 0);
  await approved('credit_note', { invoiceId: t.id, amountTzs: other, disposition: 'reduce_balance' }); // the unrelated line: allowed
  const r = await decide(await ask('credit_note', { invoiceId: t.id, amountTzs: 1, disposition: 'reduce_balance' }));
  assert.deepEqual([r.status, r.body.error, r.body.recoveryTzs], [409, 'charge_recovers_reversal', recovery]);
});

test('re-review T1: a credit note issued before the obligation closes cannot leave the recovery charge unbacked', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const paid = await pay(invoice.id, invoice.totalTzs + 11800);
  const inv2 = await secondInvoice(p);
  ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: 11800 }));
  await reverse(paid.notice.id);
  const debit = await approved('debit_adjustment', { ...p, description: 'TEST recover', amountTzs: 11800, reversalNoticeId: paid.notice.id });
  const t = await invoicePending(p);
  // The reconcile request is asked while the charge is fully backed; then, before it is approved, the invoice carrying the
  // recovery charge is credited down to below that charge.
  const pending = await ask('reversal_reconcile', { noticeId: paid.notice.id, resolution: 'debit_adjustment', resolutionRef: debit.result.refId });
  await approved('credit_note', { invoiceId: t.id, amountTzs: t.totalTzs - 1000, disposition: 'reduce_balance' });
  const late = await decide(pending);
  assert.deepEqual([late.status, late.body.error, late.body.backedTzs], [409, 'resolution_charge_not_receivable', 1000], 'refused at approval, under the invoice lock');
  const r = await ask('reversal_reconcile', { noticeId: paid.notice.id, resolution: 'debit_adjustment', resolutionRef: debit.result.refId });
  assert.deepEqual([r.status, r.body.error, r.body.backedTzs], [409, 'resolution_charge_not_receivable', 1000], 'and when asked again');
  assert.equal((await obligationOf(paid.notice.id)).status, 'open', 'the obligation stays open');
});

test('re-review R6: reversing a repayment that overpaid reverses its own unused credit first, then reopens the obligation', async () => {
  const p = await partner('trainer');
  const { invoice } = await invoiced(p, PLAN.trainerGrowth.versionId);
  const T = invoice.totalTzs;
  const n1 = await pay(invoice.id, T);
  await approved('credit_note', { invoiceId: invoice.id, amountTzs: T, disposition: 'account_credit' });
  await reverse(n1.notice.id);
  const n2 = await pay(invoice.id, T + 5000);
  await reconcile(n1.notice.id, 'repaid', n2.notice.id);
  const inv2 = await secondInvoice(p);
  const use = Math.min(T, inv2.totalTzs);
  ok(await post(`/invoices/${inv2.id}/apply-credit`, { amountTzs: use }));
  await reverse(n2.notice.id);
  const own = await obligationOf(n2.notice.id);
  assert.deepEqual([Number(own.reversedCreditTzs), Number(own.consumedCreditTzs)], [5000, 0], 'its own unused 5,000 is reversed, not owed');
  const o = await obligationOf(n1.notice.id);
  assert.deepEqual([o.status, Number(o.creditNoteHoldTzs), Number(o.creditNoteConsumedTzs)], ['open', T - use, use]);
  assert.ok((await spendable(p)) >= 0);
});
