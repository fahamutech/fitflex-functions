// Partner monetisation · P5c: partner invoice payment through AzamPay (SANDBOX), owner decisions P5C-1..P5C-5.
// Real routes, bootstrap, AzamPay client and webhook, against a LOCAL FAKE AzamPay (AZAMPAY_*_URL, non-production only) and the
// CI database. MOCKED: AzamPay itself (token, MNO checkout, public key; callbacks signed here with a spec key pair). Nothing here
// talks to the real AzamPay sandbox. Covers: switches, server amount, ownership, idempotency and concurrency, signed / unsigned /
// malformed / duplicate / replayed / unmatched callbacks, verification, allocation (exact, partial, overpaid, after manual payment,
// after void, second success), timeouts and late success, held cases and their two-person resolution, crash after verification,
// bounded retries, reconciliation (single instance, books), R-13 cross-product references, generic paths closed, privacy, rollback.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync, createSign, randomUUID } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUB = publicKey.export({ type: 'spki', format: 'pem' });
const CLIENT_ID = 'spec-p5c-client';
const fake = { mno: [], answer: null };
const fakeServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith('/AppRegistration/GenerateToken')) return send(200, { data: { accessToken: 'tok', expire: new Date(Date.now() + 3600_000).toISOString() }, success: true });
    if (req.url.startsWith('/azampay/v1/public-key')) return send(200, { success: true, format: 'Pem', publicKey: PUB });
    if (req.url.startsWith('/azampay/mno/checkout')) {
      const b = JSON.parse(body || '{}');
      fake.mno.push(b);
      if (fake.answer) return send(fake.answer.code, fake.answer.body);
      return send(200, { transactionId: `SPECMNO${fake.mno.length}${Date.now()}`, message: 'ok', success: true });
    }
    return send(404, {});
  });
});
await new Promise(r => fakeServer.listen(0, '127.0.0.1', r));
const HOST = `http://127.0.0.1:${fakeServer.address().port}`;
Object.assign(process.env, { AZAMPAY_APP_NAME: 'spec-app', AZAMPAY_CLIENT_ID: CLIENT_ID, AZAMPAY_CLIENT_SECRET: 'spec-secret-value-xyz', AZAMPAY_AUTH_URL: HOST, AZAMPAY_CHECKOUT_URL: HOST });
delete process.env.AZAMPAY_ENV; delete process.env.NODE_ENV; delete process.env.AZAMPAY_SANDBOX_UNSIGNED_CALLBACKS;

const { ensureInit } = await import('../functions/index.mjs');
await ensureInit();
const { db } = await import('../src/infra/knex-store.mjs');
const { sign } = await import('../src/auth/jwt.mjs');
const S = await import('../src/bootstrap/services.mjs');
const { partnerPlanService, partnerProviderPaymentService: pay, partnerBillingService: billing, adminPaymentService, refundService } = S;
const { callbackSignedText } = await import('../src/integrations/payments/azampay.mjs');
const { createPartnerProviderPaymentService } = await import('../src/services/partner-provider-payment-service.mjs');
const { PROPOSED_TEST_POLICY } = await import('../src/shared/partner-billing.mjs');
const { productTypeOfPayment, PRODUCT_TYPES } = await import('../src/shared/payment-product.mjs');
const { SYSTEM_VERIFIER, SYSTEM_ALLOCATOR, isAttemptReference, attemptReference, stageOf, PROVIDER_NOTIFICATION_TEXT, MAX_ALLOCATION_TRIES } = await import('../src/shared/partner-provider-payments.mjs');
const flagFns = await import('../src/shared/feature-flags.mjs');
const { mountGuards, mountHttpRoutes } = await import('bfast-function/src/controllers/index.mjs');

assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'P5c specs run only with FITFLEX_USE_CI_DB=1');
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const tag = () => randomUUID().replace(/-/g, '').slice(0, 8);
const BASE_FLAGS = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS', 'PARTNER_BILLING_NOTIFICATIONS'];
const P5C_FLAGS = ['PARTNER_BILLING_PROVIDER', 'PARTNER_BILLING_PROVIDER_INITIATION', 'PARTNER_BILLING_PROVIDER_CHECKOUT', 'PARTNER_BILLING_PROVIDER_ADMIN', 'PARTNER_BILLING_PROVIDER_RECONCILE'];
const ALL = [...BASE_FLAGS, ...P5C_FLAGS, 'PARTNER_BILLING_JOBS', 'PARTNER_PLANS_ENFORCE', 'AZAMPAY_SANDBOX_UNSIGNED_CALLBACKS'];
const C = '/admin/partner-commercial'; const B = '/admin/partner-billing'; const PV = '/admin/partner-billing/provider';
const made = { users: [], plans: [], pays: [] };
const A = {}; let PLAN; let server; let base;

async function user(userType, extra = {}) {
  const id = uid(userType.slice(0, 3));
  await db('User').insert({ id, userType, displayName: `P5C ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function api(method, url, claims, body, headers = {}) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed = text; try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
async function approved(kind, payload, { config = false } = {}) {
  const r = ok(await api('POST', `${B}/requests`, config ? A.cfgMaker : A.adjMaker, { kind, payload, reason: 'Spec P5c reason' }), 201);
  return ok(await api('POST', `${B}/requests/${r.request.id}/decide`, config ? A.cfgChecker : A.adjApprover, { decision: 'approve' })).request;
}
async function commercial(kind, payload) {
  const r = ok(await api('POST', `${C}/requests`, A.cfgMaker, { kind, payload, reason: 'Spec P5c commercial' }), 201);
  ok(await api('POST', `${C}/requests/${r.request.id}/decision`, A.cfgChecker, { decision: 'approve' }));
}
async function pricedPlan(partnerType, prices) {
  const created = ok(await api('POST', `${C}/plans`, A.cfgMaker, { partnerType, key: `p5c_${tag()}`, name: `P5C ${partnerType}`, rank: 20 }), 201);
  made.plans.push(created.plan.id);
  const draft = ok(await api('POST', `${C}/plans/${created.plan.id}/versions`, A.cfgMaker, { priceTzs: 0, billingPeriod: null, entitlements: { features: {}, limits: {} } }), 201);
  await commercial('plan_version_publish', { versionId: draft.version.id });
  for (const [billingPeriod, priceTzs] of Object.entries(prices)) await approved('plan_price_set', { planVersionId: draft.version.id, billingPeriod, priceTzs }, { config: true });
  return { versionId: draft.version.id };
}
/** A trainer with an issued TEST invoice (15,000 + 18% TEST tax = 17,700). */
async function partnerWithInvoice() {
  const id = await user('trainer');
  ok(await api('POST', `${B}/accounts/tax-jurisdiction`, A.billing, { subjectType: 'trainer', subjectId: id, jurisdiction: 'TZ-P5C' }));
  const s = ok(await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'trainer', subjectId: id, planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  const issued = ok(await api('POST', `${B}/invoices/${s.invoice.id}/issue`, A.billing));
  const accountId = (await db('PartnerBillingAccount').where({ subjectType: 'trainer', subjectId: id }).first()).id;
  return { claims: { sub: id, userType: 'trainer' }, id, accountId, invoice: issued.invoice, subscription: s.subscription };
}
let phoneSeq = Math.floor(Math.random() * 400000) + 100000;
const phone = () => `0712${String(phoneSeq += 1).padStart(6, '0')}`;
const key = () => `spec-${tag()}-${tag()}`;
const checkout = (p, { k = key(), ph = phone(), body = {} } = {}) => api('POST', `/partner/billing/invoices/${p.invoice.id}/checkout`, p.claims, { phone: ph, operator: 'Tigo', ...body }, { 'idempotency-key': k });
const signedBody = (b) => { const s = createSign('SHA256'); s.update(callbackSignedText(b), 'utf8'); return { ...b, signature: s.sign(privateKey, 'base64') }; };
let txSeq = 0;
const txn = () => `SPECTX${Date.now()}${txSeq += 1}`;
function cb(reference, { status = 'success', amount, transid = txn(), signed = true, extra = {} } = {}) {
  const b = { message: 'ok', user: '', password: '', clientId: CLIENT_ID, transactionstatus: status, operator: 'Tigo', reference: `R${tag()}`, externalreference: `E${tag()}`,
    utilityref: reference, amount: String(amount), transid, msisdn: '255712000999', mnoreference: `M${tag()}`, ...extra };
  return api('POST', '/webhooks/azampay', null, signed ? signedBody(b) : b);
}
const attemptRow = id => db('PartnerPaymentAttempt').where({ id }).first();
const invoiceRow = id => db('PartnerInvoice').where({ id }).first();
const n = v => Number(v ?? 0);
function on(...extra) {
  for (const f of ALL) delete process.env[f];
  for (const f of [...BASE_FLAGS, ...P5C_FLAGS, ...extra]) process.env[f] = '1';
  partnerPlanService.invalidate();
}
async function logged(fn) {
  const lines = []; const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of Object.keys(saved)) console[k] = (...a) => { lines.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  try { await fn(); } finally { Object.assign(console, saved); }
  return lines.join('\n');
}

before(async () => {
  for (const f of ALL) delete process.env[f];
  const admin = async (acl) => { const id = await user('admin', acl ? { portalUser: true, aclPermissions: acl } : {}); return { sub: id, userType: 'admin', ...(acl ? { portalUser: true, aclPermissions: acl } : {}) }; };
  A.view = await admin(['partner_finance_view']);
  A.billing = await admin(['partner_billing']);
  A.verifier = await admin(['partner_billing_verify']);
  A.verifier2 = await admin(['partner_billing_verify']);
  A.approver = await admin(['partner_billing_approve']);
  A.adjMaker = await admin(['partner_finance_adjust']);
  A.adjApprover = await admin(['partner_finance_approve']);
  A.adjApprover2 = await admin(['partner_finance_approve']);
  A.reconciler = await admin(['partner_billing_reconcile']);
  A.reconcilerApprover = await admin(['partner_billing_reconcile', 'partner_finance_approve']);
  A.cfgMaker = await admin(['partner_commercial']);
  A.cfgChecker = await admin(['partner_commercial_approve']);
  A.payments = await admin(['payments']);
  const functionsDir = path.join(root, 'functions');
  const functions = {};
  for (const file of fs.readdirSync(functionsDir).filter(f => f.endsWith('.mjs') && f !== 'index.mjs').sort()) {
    const mod = await import(path.join(functionsDir, file));
    for (const [name, d] of Object.entries(mod)) if (d && typeof d === 'object' && (d.onRequest || d.onGuard)) functions[`${file}:${name}`] = d;
  }
  const app = express();
  app.use(express.json());
  mountGuards(Object.keys(functions).filter(k => functions[k].onGuard), functions, app);
  mountHttpRoutes(Object.keys(functions).filter(k => functions[k].onRequest), functions, app);
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  on();
  await approved('billing_policy_publish', { rules: PROPOSED_TEST_POLICY }, { config: true });
  await approved('tax_policy_publish', { jurisdiction: 'TZ-P5C', treatment: 'standard', rateBps: 1800, pricesIncludeTax: false, level: 'line', rounding: 'half_up' }, { config: true });
  PLAN = await pricedPlan('trainer', { monthly: 15000 });
});
beforeEach(() => { on(); fake.answer = null; });

after(async () => {
  for (const f of ALL) delete process.env[f];
  const staff = made.users;
  const accounts = await db('PartnerBillingAccount').whereIn('subjectId', staff).pluck('id');
  const finReq = await db('PartnerFinancialRequest').where(b => b.whereIn('requestedBy', staff).orWhereIn('billingAccountId', accounts)).pluck('id');
  const comReq = await db('PartnerCommercialRequest').whereIn('requestedBy', staff).pluck('id');
  const invoicesOf = await db('PartnerInvoice').whereIn('billingAccountId', accounts).pluck('id');
  const attempts = await db('PartnerPaymentAttempt').whereIn('billingAccountId', accounts).pluck('id');
  await db('PartnerProviderCase').whereIn('attemptId', attempts).del();
  await db('PartnerProviderEvent').whereIn('attemptId', attempts).del();
  await db('PartnerProviderEvent').where('reference', 'like', 'pbkzz%').del();
  await db('PartnerPaymentAttempt').whereIn('id', attempts).del();
  await db('PaymentRequest').whereIn('memberId', staff).del();
  if (made.pays.length) await db('PaymentRequest').whereIn('id', made.pays).del();
  await db('PartnerSubscriptionAgreement').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingNotification').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingEvent').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('actorId', staff).orWhereIn('refId', finReq).orWhereIn('refId', attempts)).del();
  await db('PartnerFinancialAdjustment').whereIn('billingAccountId', accounts).del();
  await db('PartnerCreditEntry').whereIn('billingAccountId', accounts).del();
  await db('PartnerCreditNote').whereIn('billingAccountId', accounts).del();
  await db('PartnerPaymentAllocation').whereIn('billingAccountId', accounts).del();
  await db('PartnerUnappliedCase').whereIn('billingAccountId', accounts).del();
  if (await db.schema.hasTable('PartnerReversalReconciliation')) await db('PartnerReversalReconciliation').whereIn('billingAccountId', accounts).del();
  await db('PartnerPaymentNotice').whereIn('billingAccountId', accounts).del();
  const addOns = await db('PartnerAddOn').where('key', 'like', 'p5c.%').pluck('id');
  const addOnVersions = await db('PartnerAddOnVersion').whereIn('addOnId', addOns).pluck('id');
  await db('PartnerAddOnEvent').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('addOnId', addOns)).del();
  await db('PartnerAddOnOrder').whereIn('billingAccountId', accounts).del();
  await db('PartnerInvoiceLine').whereIn('invoiceId', invoicesOf).del();
  await db('PartnerCharge').whereIn('billingAccountId', accounts).update({ invoiceId: null });
  await db('PartnerInvoice').whereIn('id', invoicesOf).del();
  await db('PartnerCharge').whereIn('billingAccountId', accounts).del();
  await db('PartnerAddOnInstance').whereIn('billingAccountId', accounts).del();
  await db('PartnerAddOnPrice').whereIn('addOnVersionId', addOnVersions).del();
  await db('PartnerAddOnEligibility').whereIn('addOnVersionId', addOnVersions).del();
  await db('PartnerAddOnDependency').whereIn('addOnVersionId', addOnVersions).del();
  await db('PartnerAddOnVersion').whereIn('id', addOnVersions).del();
  await db('PartnerAddOn').whereIn('id', addOns).del();
  await db('PartnerFeature').where({ key: 'trainer.p5c_slots' }).del();
  await db('PartnerPlanPrice').whereIn('requestedBy', staff).del();
  await db('PartnerSubscriptionEvent').where(b => b.whereIn('actor', staff).orWhereIn('approver', staff).orWhereIn('requestId', comReq)).del();
  await db('PartnerSubscription').whereIn('billingAccountId', accounts).del();
  await db('PartnerTaxPolicyVersion').whereIn('requestedBy', staff).del();
  await db('PartnerBillingPolicyVersion').whereIn('requestedBy', staff).del();
  await db('PartnerFinancialRequest').whereIn('id', finReq).del();
  await db('PartnerCommercialRequest').whereIn('id', comReq).del();
  if (await db.schema.hasTable('PartnerTaxJurisdictionAssignment')) await db('PartnerTaxJurisdictionAssignment').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingAccount').whereIn('id', accounts).del();
  await db('PartnerPlanVersion').whereIn('planId', made.plans).del();
  await db('PartnerPlan').whereIn('id', made.plans).del();
  await db('JobRun').where({ job: 'partner_provider_reconcile' }).del();
  await db('AuditLog').whereIn('actor', staff).del();
  await db('User').whereIn('id', made.users).del();
  await new Promise(r => server.close(r));
  fakeServer.close();
  await db.destroy();
});

// ── Switches and environment ────────────────────────────────────────────────
test('P5c switches default off and each needs PARTNER_BILLING_PROVIDER; routes answer 404 while off', async () => {
  for (const f of ALL) delete process.env[f];
  for (const f of ['partnerProviderInitiationOn', 'partnerProviderCheckoutOn', 'partnerProviderAdminOn', 'partnerProviderReconcileOn']) assert.equal(flagFns[f](), false, f);
  on();
  delete process.env.PARTNER_BILLING_PROVIDER;
  for (const f of ['partnerProviderInitiationOn', 'partnerProviderCheckoutOn', 'partnerProviderAdminOn', 'partnerProviderReconcileOn']) assert.equal(flagFns[f](), false, `${f} without the master switch`);
  on();
  const p = await partnerWithInvoice();
  delete process.env.PARTNER_BILLING_PROVIDER_CHECKOUT;
  assert.equal((await checkout(p)).status, 404);
  delete process.env.PARTNER_BILLING_PROVIDER_ADMIN;
  assert.equal((await api('GET', `${PV}/attempts`, A.view)).status, 404);
  on();
  delete process.env.PARTNER_BILLING_PROVIDER_INITIATION;
  const r = await checkout(p);
  assert.equal(r.status, 409); assert.equal(r.body.error, 'provider_initiation_disabled');
  assert.equal(await db('PartnerPaymentAttempt').where({ invoiceId: p.invoice.id }).first(), undefined, 'nothing recorded');
  delete process.env.PARTNER_BILLING_PROVIDER_RECONCILE;
  assert.deepEqual(await pay.reconcile(), { status: 200, skipped: 'switch_off' });
});

test('P5C-5: a live AzamPay configuration is refused for initiation, and a callback is only accepted in its attempt\'s environment', async () => {
  const live = createPartnerProviderPaymentService({ db, billing, client: { environment: 'live', initiatePayment: async () => { throw new Error('must not be called'); } }, flags: Object.fromEntries(['provider', 'initiation', 'checkout', 'admin', 'reconcile'].map(k => [k, () => true])), registerKinds: false });
  const p = await partnerWithInvoice();
  const r = await live.checkout({ billingAccountId: p.accountId, actor: p.id, invoiceId: p.invoice.id, phone: phone(), operator: 'Tigo', idempotencyKey: key() });
  assert.equal(r.error, 'provider_environment_not_sandbox');
  const started = ok(await checkout(p), 201);
  const res = await live.handleCallback({ utilityref: started.attempt.reference, transactionstatus: 'success', transid: txn(), amount: String(p.invoice.totalTzs), operator: 'Tigo' }, { signed: true });
  assert.equal(res.ignored, 'environment_mismatch');
  assert.equal((await attemptRow(started.attempt.id)).status, 'pending_provider');
  assert.equal((await db('PartnerProviderEvent').where({ attemptId: started.attempt.id, outcome: 'environment_mismatch' })).length, 1);
});

// ── Exact payment, end to end ───────────────────────────────────────────────
test('exact payment: server amount, push sent once, signed callback verifies and allocates once, plan activated, three identities, PARTNER_BILLING product', async () => {
  const p = await partnerWithInvoice();
  assert.equal(n(p.invoice.totalTzs), 17700);
  const before = fake.mno.length;
  const r = ok(await checkout(p, { body: { amountTzs: 1, amount: 1 } }), 201); // a client amount is ignored
  assert.equal(r.attempt.amountTzs, 17700);
  assert.equal(r.attempt.stage, 'pending');
  assert.equal(fake.mno.length, before + 1);
  const sent = fake.mno.at(-1);
  assert.equal(sent.amount, '17700'); assert.equal(sent.externalId, r.attempt.reference); assert.equal(sent.currency, 'TZS');
  assert.ok(isAttemptReference(r.attempt.reference));
  const transid = txn();
  ok(await cb(r.attempt.reference, { amount: 17700, transid }));
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  assert.equal(a.providerTransactionId, transid);
  assert.equal(a.verification.signature, 'valid');
  assert.equal(a.verification.amount, 'equals_server_snapshot');
  const inv = await invoiceRow(p.invoice.id);
  assert.equal(inv.status, 'paid'); assert.equal(n(inv.paidTzs), 17700);
  assert.equal((await db('PartnerSubscription').where({ id: p.subscription.id }).first()).status, 'active');
  const notice = await db('PartnerPaymentNotice').where({ id: a.noticeId }).first();
  assert.equal(notice.status, 'approved'); assert.equal(notice.method, 'mobile_money'); assert.equal(notice.reference, transid);
  assert.equal(notice.submittedBy, p.id); assert.equal(notice.verifiedBy, SYSTEM_VERIFIER); assert.equal(notice.decidedBy, SYSTEM_ALLOCATOR);
  const pr = await db('PaymentRequest').where({ id: a.paymentRequestId }).first();
  assert.equal(pr.status, 'approved'); assert.equal(pr.provider, 'azampay'); assert.equal(pr.reference, transid);
  assert.equal(productTypeOfPayment(pr), PRODUCT_TYPES.PARTNER_BILLING);
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: a.noticeId })).length, 1);
  const own = ok(await api('GET', `/partner/billing/payment-attempts/${r.attempt.id}`, p.claims));
  assert.equal(own.attempt.stage, 'fulfilled');
  assert.equal(own.attempt.providerTransactionId, undefined, 'partners never see provider internals');
  assert.ok(await db('PartnerBillingNotification').where({ billingAccountId: p.accountId, template: 'provider_payment_received' }).first());
});

// ── Ownership (P5C-3) ───────────────────────────────────────────────────────
test('only the billing-account owner pays: staff, admins and another partner cannot; another partner\'s invoice reads as not found', async () => {
  const p = await partnerWithInvoice();
  const other = await partnerWithInvoice();
  const r = await api('POST', `/partner/billing/invoices/${p.invoice.id}/checkout`, other.claims, { phone: phone(), operator: 'Tigo' }, { 'idempotency-key': key() });
  assert.equal(r.status, 404);
  const vendor = await user('vendor', { approvalStatus: 'approved' });
  const staff = await user('vendor_staff', { vendorId: vendor });
  assert.equal((await api('POST', `/partner/billing/invoices/${p.invoice.id}/checkout`, { sub: staff, userType: 'vendor_staff' }, { phone: phone() }, { 'idempotency-key': key() })).status, 403);
  assert.notEqual((await api('POST', `/partner/billing/invoices/${p.invoice.id}/checkout`, A.billing, { phone: phone() }, { 'idempotency-key': key() })).status, 201);
  const started = ok(await checkout(p), 201);
  assert.equal((await api('GET', `/partner/billing/payment-attempts/${started.attempt.id}`, other.claims)).status, 404);
  assert.deepEqual(ok(await api('GET', `/partner/billing/invoices/${p.invoice.id}/payment-attempts`, other.claims)).attempts, []);
});

// ── Idempotency and concurrency (R-14) ──────────────────────────────────────
test('same key + same request replays without a second push; same key + different phone conflicts; another key while live is refused', async () => {
  const p = await partnerWithInvoice();
  const k = key(); const ph = phone();
  const first = ok(await checkout(p, { k, ph }), 201);
  const pushes = fake.mno.length;
  const again = ok(await checkout(p, { k, ph }));
  assert.equal(again.replayed, true); assert.equal(again.attempt.id, first.attempt.id);
  assert.equal(fake.mno.length, pushes, 'no second push');
  const conflict = await checkout(p, { k, ph: phone() });
  assert.equal(conflict.status, 409); assert.equal(conflict.body.error, 'idempotency_key_conflict');
  const second = await checkout(p);
  assert.equal(second.status, 409); assert.equal(second.body.error, 'attempt_in_progress');
});

test('double clicks: ten simultaneous checkouts with one key make one attempt and one push; with ten keys exactly one wins', async () => {
  const p = await partnerWithInvoice();
  const k = key(); const ph = phone(); const pushes = fake.mno.length;
  const same = await Promise.all(Array.from({ length: 10 }, () => checkout(p, { k, ph })));
  assert.equal(same.filter(r => r.status === 201).length, 1);
  assert.ok(same.every(r => [200, 201].includes(r.status)));
  assert.equal(new Set(same.map(r => r.body.attempt.id)).size, 1);
  assert.equal(fake.mno.length, pushes + 1);
  const q = await partnerWithInvoice();
  const many = await Promise.all(Array.from({ length: 10 }, () => checkout(q)));
  assert.equal(many.filter(r => r.status === 201).length, 1);
  assert.ok(many.filter(r => r.status !== 201).every(r => r.body.error === 'attempt_in_progress'));
  assert.equal((await db('PartnerPaymentAttempt').where({ invoiceId: q.invoice.id })).length, 1);
});

// ── Callback authentication and validation ─────────────────────────────────
test('duplicate and replayed signed callbacks change nothing more; an invalid signature is refused; an unsigned one is recorded only', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  const forged = { message: 'ok', clientId: CLIENT_ID, transactionstatus: 'success', operator: 'Tigo', utilityref: r.attempt.reference, externalreference: 'X1', amount: '17700', transid: txn(), signature: Buffer.from('nope').toString('base64') };
  assert.equal((await api('POST', '/webhooks/azampay', null, forged)).status, 403);
  process.env.AZAMPAY_SANDBOX_UNSIGNED_CALLBACKS = '1';
  const unsigned = await cb(r.attempt.reference, { amount: 17700, signed: false, extra: { clientId: undefined } });
  assert.equal(unsigned.status, 200);
  assert.equal((await attemptRow(r.attempt.id)).status, 'pending_provider', 'P5C-1: unsigned changes nothing, sandbox included');
  assert.equal((await db('PartnerProviderEvent').where({ attemptId: r.attempt.id, outcome: 'unsigned_ignored' })).length, 1);
  delete process.env.AZAMPAY_SANDBOX_UNSIGNED_CALLBACKS;
  const transid = txn();
  ok(await cb(r.attempt.reference, { amount: 17700, transid }));
  ok(await cb(r.attempt.reference, { amount: 17700, transid }));
  ok(await cb(r.attempt.reference, { amount: 17700, transid }));
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  assert.equal((await db('PartnerPaymentNotice').where({ invoiceId: p.invoice.id })).length, 1);
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: a.noticeId })).length, 1);
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 17700);
});

test('malformed and unmatched callbacks change nothing; an unknown "pbk" reference never reaches the member flow', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  const bad = await cb(r.attempt.reference, { amount: 17700, status: 'maybe' });
  assert.equal(bad.status, 400);
  assert.equal((await attemptRow(r.attempt.id)).status, 'pending_provider');
  const ghost = `pbkzz${attemptReference().slice(5)}`;
  ok(await cb(ghost, { amount: 1000 }));
  assert.ok(await db('PartnerProviderEvent').where({ reference: ghost, outcome: 'unmatched' }).first());
  assert.equal(await db('PaymentRequest').where({ id: ghost }).first(), undefined);
});

// ── Amount checks and held cases (P5C-2) ────────────────────────────────────
test('underpayment: held (amount not signed), nothing applied; resolved by two people with evidence as a partial payment that activates nothing', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  const transid = txn();
  ok(await cb(r.attempt.reference, { amount: 10000, transid }));
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'reconciliation_required');
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 0);
  const c = await db('PartnerProviderCase').where({ attemptId: a.id, status: 'open' }).first();
  assert.equal(c.kind, 'amount_mismatch'); assert.equal(n(c.reportedAmountTzs), 10000);
  assert.equal(stageOf(a.status), 'under_review');
  // Generic request route: the adjustment maker cannot propose it; the reconciliation maker can, at its own door.
  assert.equal((await api('POST', `${B}/requests`, A.adjMaker, { kind: 'provider_payment_resolve', payload: { caseId: c.id, resolution: 'allocate', amountTzs: 10000, evidenceRef: 'statement line 42' }, reason: 'Spec resolve' })).status, 403);
  assert.equal((await api('POST', `${PV}/cases/${c.id}/resolve`, A.view, { resolution: 'allocate', amountTzs: 10000, evidenceRef: 'x', reason: 'Spec resolve' })).status, 403);
  const req = ok(await api('POST', `${PV}/cases/${c.id}/resolve`, A.reconcilerApprover, { resolution: 'allocate', amountTzs: 10000, evidenceRef: 'AzamPay merchant portal line 42', reason: 'Seen on the AzamPay statement' }), 201);
  const self = await api('POST', `${B}/requests/${req.request.id}/decide`, A.reconcilerApprover, { decision: 'approve' });
  assert.equal(self.status, 403); assert.equal(self.body.error, 'cannot_decide_own_request');
  assert.equal((await api('POST', `${B}/requests/${req.request.id}/decide`, A.reconciler, { decision: 'approve' })).status, 403, 'the checker needs partner_finance_approve');
  ok(await api('POST', `${B}/requests/${req.request.id}/decide`, A.adjApprover, { decision: 'approve' }));
  const after = await attemptRow(a.id);
  assert.equal(after.status, 'allocated');
  const inv = await invoiceRow(p.invoice.id);
  assert.equal(inv.status, 'partially_paid'); assert.equal(n(inv.paidTzs), 10000);
  assert.notEqual((await db('PartnerSubscription').where({ id: p.subscription.id }).first()).status, 'active', 'partial payment activates nothing');
  const notice = await db('PartnerPaymentNotice').where({ id: after.noticeId }).first();
  assert.equal(notice.submittedBy, p.id); assert.equal(notice.verifiedBy, A.reconcilerApprover.sub); assert.equal(notice.decidedBy, A.adjApprover.sub);
  assert.equal((await db('PartnerProviderCase').where({ id: c.id }).first()).status, 'resolved');
});

test('overpayment confirmed by two people: balance paid once, excess becomes non-cash credit exactly once (P5C-4)', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  ok(await cb(r.attempt.reference, { amount: 20000 }));
  const c = await db('PartnerProviderCase').where({ attemptId: r.attempt.id, status: 'open' }).first();
  const req = ok(await api('POST', `${PV}/cases/${c.id}/resolve`, A.reconciler, { resolution: 'allocate', amountTzs: 20000, evidenceRef: 'statement 7', reason: 'Payer sent more' }), 201);
  ok(await api('POST', `${B}/requests/${req.request.id}/decide`, A.adjApprover, { decision: 'approve' }));
  const credit = await db('PartnerCreditEntry').where({ billingAccountId: p.accountId, sourceType: 'overpayment' });
  assert.equal(credit.length, 1); assert.equal(n(credit[0].amountTzs), 2300);
  assert.equal((await invoiceRow(p.invoice.id)).status, 'paid');
  assert.equal((await api('POST', `${B}/requests/${req.request.id}/decide`, A.adjApprover2, { decision: 'approve' })).status, 409, 'decided once');
});

test('no funds: a held attempt closed by two people moves no money', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  ok(await cb(r.attempt.reference, { amount: 1 }));
  const c = await db('PartnerProviderCase').where({ attemptId: r.attempt.id, status: 'open' }).first();
  const req = ok(await api('POST', `${PV}/cases/${c.id}/resolve`, A.reconciler, { resolution: 'no_funds', evidenceRef: 'not on statement', reason: 'AzamPay confirms no collection' }), 201);
  ok(await api('POST', `${B}/requests/${req.request.id}/decide`, A.adjApprover, { decision: 'approve' }));
  assert.equal((await attemptRow(r.attempt.id)).status, 'failed');
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 0);
  assert.equal((await db('PartnerPaymentNotice').where({ invoiceId: p.invoice.id })).length, 0);
});

// ── Failure, timeout, late success ──────────────────────────────────────────
test('a reported failure closes the attempt (no money); a later success for it is held, not applied', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  ok(await cb(r.attempt.reference, { status: 'failure', amount: 17700 }));
  assert.equal((await attemptRow(r.attempt.id)).status, 'failed');
  assert.ok(await db('PartnerBillingNotification').where({ billingAccountId: p.accountId, template: 'provider_payment_failed' }).first());
  const again = ok(await checkout(p), 201); // a new attempt is allowed after a failure
  assert.notEqual(again.attempt.id, r.attempt.id);
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  assert.equal((await attemptRow(r.attempt.id)).status, 'reconciliation_required');
  assert.equal((await db('PartnerProviderCase').where({ attemptId: r.attempt.id })).at(0).kind, 'success_after_failure');
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 0);
});

test('timeout is not a failure: outcome unknown, expired by the job after the wait, a late signed success is still accepted', async () => {
  const p = await partnerWithInvoice();
  fake.answer = { code: 503, body: { message: 'busy' } };
  const r = ok(await checkout(p), 201);
  let a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'pending_provider'); assert.equal(a.initiationOutcome, 'unknown');
  assert.equal((await checkout(p)).body.error, 'attempt_in_progress', 'no silent second payment while the outcome is unknown');
  const out = await pay.reconcile({ at: new Date(Date.now() + 11 * 60_000) });
  assert.equal(out.status, 200); assert.ok(out.expired >= 1);
  a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'expired');
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  assert.equal(a.verification.lateAfter, 'expired');
  assert.equal((await invoiceRow(p.invoice.id)).status, 'paid');
});

test('a definite provider refusal fails the attempt with a safe code and frees the invoice', async () => {
  const p = await partnerWithInvoice();
  fake.answer = { code: 200, body: { success: false, message: 'Invalid number 255712000999' } };
  const r = ok(await checkout(p), 201);
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'failed'); assert.equal(a.initiationOutcome, 'refused');
  assert.match(a.failureReason, /^provider_[a-z0-9_]+$/);
  assert.ok(!JSON.stringify(a).includes('255712000999'));
  fake.answer = null;
  ok(await checkout(p), 201);
});

// ── Allocation edge cases ───────────────────────────────────────────────────
test('paid manually while the push was out: the provider money becomes non-cash credit once and is flagged for review', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  const n1 = ok(await api('POST', `${B}/invoices/${p.invoice.id}/payment-notices`, A.verifier, { amountTzs: 17700, method: 'bank_transfer', reference: `BANK${tag()}`, paidOn: new Date().toISOString().slice(0, 10) }), 201);
  ok(await api('POST', `${B}/payment-notices/${n1.notice.id}/verify`, A.verifier2, { note: 'seen' }));
  ok(await api('POST', `${B}/payment-notices/${n1.notice.id}/decide`, A.approver, { decision: 'approve' }));
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  const parts = await db('PartnerPaymentAllocation').where({ noticeId: a.noticeId });
  assert.equal(parts.length, 1); assert.equal(parts[0].target, 'account_credit'); assert.equal(parts[0].reason, 'invoice_already_paid');
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 17700, 'never paid twice');
  assert.ok(await db('PartnerBillingEvent').where({ refId: a.noticeId, kind: 'payment_needs_review' }).first());
});

test('a manual notice waiting for finance blocks a checkout (no likely double payment)', async () => {
  const p = await partnerWithInvoice();
  ok(await api('POST', `/partner/billing/invoices/${p.invoice.id}/payment-notices`, p.claims, { amountTzs: 17700, method: 'bank_transfer', reference: `BANK${tag()}`, paidOn: new Date().toISOString().slice(0, 10) }), 201);
  const r = await checkout(p);
  assert.equal(r.status, 409); assert.equal(r.body.error, 'manual_payment_pending');
});

test('voided after checkout: the verified money is kept as non-cash credit, not lost and not refunded', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  await approved('invoice_void', { invoiceId: p.invoice.id, reason: 'Spec void' });
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  const parts = await db('PartnerPaymentAllocation').where({ noticeId: a.noticeId });
  assert.deepEqual(parts.map(x => [x.target, x.reason]), [['account_credit', 'invoice_void']]);
});

test('a second success for the same attempt is held; the transaction cannot pay twice', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  const second = txn();
  ok(await cb(r.attempt.reference, { amount: 17700, transid: second }));
  const c = await db('PartnerProviderCase').where({ attemptId: r.attempt.id, providerTransactionId: second }).first();
  assert.equal(c.kind, 'second_success'); assert.equal(c.status, 'open');
  assert.equal((await db('PartnerPaymentNotice').where({ invoiceId: p.invoice.id })).length, 1);
});

test('R-13: a transaction already approved for a member payment cannot pay a partner invoice; it is held', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  const transid = txn();
  const member = await user('member');
  const payId = `pay_${tag()}`; made.pays.push(payId);
  await db('PaymentRequest').insert({ id: payId, memberId: member, amountTzs: 17700, status: 'approved', provider: 'azampay', reference: transid, requestedAt: new Date(), decidedAt: new Date() });
  ok(await cb(r.attempt.reference, { amount: 17700, transid }));
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'reconciliation_required');
  assert.equal((await db('PartnerProviderCase').where({ attemptId: a.id }).first()).kind, 'reference_conflict');
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 0);
});

// ── Recovery ────────────────────────────────────────────────────────────────
test('crash after provider success but before allocation: the recorded verification is allocated by the recovery run, once', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  // What T3 commits, with T4 never run (the process died in between).
  const old = new Date(Date.now() - 5 * 60_000);
  await db('PartnerPaymentAttempt').where({ id: r.attempt.id }).update({ status: 'verification_pending', providerTransactionId: txn(), verifiedAmountTzs: 17700, verification: JSON.stringify({ method: 'azampay_signed_callback', signature: 'valid' }), verifiedAt: old, updatedAt: old });
  const [x, y] = await Promise.all([pay.reconcile({ force: true }), pay.reconcile({ force: true })]);
  assert.ok([x, y].some(o => o.skipped === 'another_instance') || [x, y].every(o => o.status === 200));
  await pay.reconcile({ force: true });
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: a.noticeId })).length, 1);
  assert.equal((await invoiceRow(p.invoice.id)).status, 'paid');
});

test('allocation retries are bounded: after the maximum the attempt becomes a two-person case; nothing is applied twice', async () => {
  const broken = createPartnerProviderPaymentService({ db, billing: { ...billing, internals: { ...billing.internals, allocateNotice: async () => { const e = new Error('boom'); e.code = 'EBROKEN'; throw e; } } }, client: null, flags: {}, registerKinds: false, logger: { error() {}, info() {} } });
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  await db('PartnerPaymentAttempt').where({ id: r.attempt.id }).update({ status: 'verification_pending', providerTransactionId: txn(), verifiedAmountTzs: 17700, verifiedAt: new Date() });
  for (let i = 0; i < MAX_ALLOCATION_TRIES; i += 1) assert.equal((await broken.allocateAttempt(r.attempt.id)).error ?? null, i < MAX_ALLOCATION_TRIES ? 'allocation_failed' : null);
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'reconciliation_required'); assert.equal(a.lastAllocationError, 'sys_EBROKEN');
  assert.equal((await db('PartnerProviderCase').where({ attemptId: a.id }).first()).kind, 'allocation_retries_exhausted');
  assert.equal((await db('PartnerPaymentNotice').where({ invoiceId: p.invoice.id })).length, 0, 'every failed try rolled back');
});

test('reconciliation: one instance at a time, JobRun with last success, books consistent (allocated + credited ≤ verified)', async () => {
  const lock = await db.transaction();
  await lock.raw('select pg_advisory_xact_lock(hashtext(?))', ['partner-provider-reconcile']);
  const skipped = await pay.reconcile({ force: true });
  await lock.rollback();
  assert.equal(skipped.skipped, 'another_instance');
  const out = await pay.reconcile({ force: true });
  assert.equal(out.status, 200);
  assert.deepEqual(out.books.mismatches, []); assert.equal(out.books.totalsConsistent, true);
  const h = ok(await api('GET', `${PV}/health`, A.view));
  assert.equal(h.job.lastStatus, 'ok'); assert.ok(h.job.lastSuccessAt);
  assert.equal(h.provider.environment, 'sandbox'); assert.equal(h.provider.collectionStatusQuery, false);
});

// ── Generic paths stay closed (Instruction 2 §9) ────────────────────────────
test('an automated partner payment cannot be decided, refunded or reversed through the generic member paths', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  const a = await attemptRow(r.attempt.id);
  const d = await adminPaymentService.decide({ id: a.paymentRequestId, decision: 'reject', actorId: A.payments.sub, automated: true });
  assert.equal(d.error, 'use_partner_billing');
  const d2 = await adminPaymentService.decide({ id: a.paymentRequestId, decision: 'approve', actorId: A.payments.sub, channel: 'partner_billing' });
  assert.ok(d2.error, 'already decided');
  const rf = await refundService.request?.({ paymentRequestId: a.paymentRequestId, actorId: A.payments.sub, reason: 'spec' }).catch(() => ({ error: 'refused' }));
  if (rf) assert.ok(rf.error);
  // A reversal goes through the existing two-person partner request (gate controls).
  await approved('payment_reversal', { noticeId: a.noticeId });
  assert.equal((await db('PartnerPaymentNotice').where({ id: a.noticeId }).first()).status, 'reversed');
});

test('out of order: a failure arriving after a verified success changes nothing (late failure recorded, money stays applied)', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  const transid = txn();
  ok(await cb(r.attempt.reference, { amount: 17700, transid }));
  ok(await cb(r.attempt.reference, { status: 'failure', amount: 17700, transid: txn() }));
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  assert.equal((await db('PartnerProviderEvent').where({ attemptId: a.id, outcome: 'late_failure_ignored' })).length, 1);
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 17700);
});

test('wrong merchant: a signed callback naming another clientId is refused and changes nothing', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  const res = await cb(r.attempt.reference, { amount: 17700, extra: { clientId: 'someone-else' } });
  assert.equal(res.status, 403);
  assert.equal((await attemptRow(r.attempt.id)).status, 'pending_provider');
  assert.equal((await db('PartnerProviderEvent').where({ attemptId: r.attempt.id })).length, 0, 'refused before partner billing sees it');
});

test('one transaction claimed for two accounts: the second account\'s attempt is held, the first is untouched; account and invoice come from our row', async () => {
  const p1 = await partnerWithInvoice(); const p2 = await partnerWithInvoice();
  const r1 = ok(await checkout(p1), 201); const r2 = ok(await checkout(p2), 201);
  const transid = txn();
  // Fields a caller might try to steer with (utilityref of the other attempt in externalreference, another invoice number) are ignored.
  ok(await cb(r1.attempt.reference, { amount: 17700, transid, extra: { externalreference: r2.attempt.reference } }));
  ok(await cb(r2.attempt.reference, { amount: 17700, transid }));
  const a1 = await attemptRow(r1.attempt.id); const a2 = await attemptRow(r2.attempt.id);
  assert.equal(a1.status, 'allocated'); assert.equal(a1.billingAccountId, p1.accountId);
  // The claim is held as a case; the second attempt keeps waiting for its own payment (or expires), nothing is applied to it.
  assert.equal(a2.status, 'pending_provider'); assert.equal(a2.providerTransactionId, null);
  assert.equal((await db('PartnerProviderCase').where({ attemptId: a2.id }).first()).kind, 'reference_conflict');
  assert.equal((await db('PartnerProviderEvent').where({ attemptId: a2.id, outcome: 'held' })).length, 1);
  assert.equal(n((await invoiceRow(p2.invoice.id)).paidTzs), 0);
  assert.equal((await db('PartnerPaymentNotice').where({ reference: transid })).length, 1);
});

test('concurrent allocation: the same signed success delivered eight times at once plus two recovery runs allocates exactly once', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  const transid = txn();
  const results = await Promise.all([
    ...Array.from({ length: 8 }, () => cb(r.attempt.reference, { amount: 17700, transid })),
    pay.reconcile({ force: true }), pay.reconcile({ force: true }),
  ]);
  for (const x of results.slice(0, 8)) assert.equal(x.status, 200, JSON.stringify(x.body));
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  assert.equal((await db('PartnerPaymentNotice').where({ invoiceId: p.invoice.id })).length, 1);
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: a.noticeId })).length, 1);
  assert.equal((await db('PaymentRequest').where({ reference: transid })).length, 1);
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 17700);
});

test('paid but not applied: activation fails after verification, money is kept and reported; finished later through P4, the attempt follows once', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  await db('PartnerSubscription').where({ id: p.subscription.id }).update({ status: 'cancelled' }); // something goes wrong before the money lands
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  let a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'paid_unapplied');
  assert.equal((await invoiceRow(p.invoice.id)).status, 'paid');
  assert.equal((await db('PartnerPaymentNotice').where({ id: a.noticeId }).first()).activationStatus, 'failed');
  const fig = ok(await api('GET', `${PV}/summary?billingAccountId=${p.accountId}`, A.view));
  assert.equal(fig.paidNotAppliedCount, 1); assert.equal(fig.paidNotAppliedTzs, 17700);
  await db('PartnerSubscription').where({ id: p.subscription.id }).update({ status: 'payment_pending' });
  assert.equal(ok(await api('POST', `${B}/invoices/${p.invoice.id}/retry-activation`, A.billing)).activation, 'done');
  const out = await pay.reconcile({ force: true });
  assert.ok(out.synced.activated >= 1);
  a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: a.noticeId })).length, 1, 'nothing applied twice');
  assert.equal((await db('PartnerSubscription').where({ id: p.subscription.id }).first()).status, 'active');
});

test('process stops after the financial allocation but before the attempt is marked: the whole step rolls back and the recovery run finishes it once', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  let died = false;
  const dying = createPartnerProviderPaymentService({ db, billing: { ...billing, internals: { ...billing.internals, allocateNotice: async (...args) => { await billing.internals.allocateNotice(...args); died = true; throw Object.assign(new Error('terminated'), { code: 'ETERM' }); } } }, client: null, flags: {}, registerKinds: false, logger: { error() {}, info() {} } });
  const old = new Date(Date.now() - 5 * 60_000);
  await db('PartnerPaymentAttempt').where({ id: r.attempt.id }).update({ status: 'verification_pending', providerTransactionId: txn(), verifiedAmountTzs: 17700, verification: JSON.stringify({ method: 'azampay_signed_callback', signature: 'valid' }), verifiedAt: old, updatedAt: old });
  assert.equal((await dying.allocateAttempt(r.attempt.id)).error, 'allocation_failed');
  assert.ok(died, 'the allocation itself ran');
  assert.equal((await db('PartnerPaymentNotice').where({ invoiceId: p.invoice.id })).length, 0, 'nothing of it survived');
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 0);
  await db('PartnerPaymentAttempt').where({ id: r.attempt.id }).update({ updatedAt: old });
  await pay.reconcile({ force: true });
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: a.noticeId })).length, 1);
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 17700);
});

test('reversal: the existing two-person payment_reversal reverses the provider notice and the next run marks the attempt reversed; reported apart', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  const a = await attemptRow(r.attempt.id);
  await approved('payment_reversal', { noticeId: a.noticeId });
  const out = await pay.reconcile({ force: true });
  assert.ok(out.synced.reversed >= 1);
  assert.equal((await attemptRow(a.id)).status, 'reversed');
  // A reversed attempt cannot be revived by a late callback.
  ok(await cb(r.attempt.reference, { amount: 17700, transid: a.providerTransactionId }));
  assert.equal((await attemptRow(a.id)).status, 'reversed');
});

test('consolidated invoice: one provider payment for a recurring add-on and a one-time service fulfils both once, through the existing add-on lifecycle', async () => {
  on('PARTNER_ADDONS');
  const X = '/admin/partner-addons';
  // A spec-only capability the free plan does not already give in full (as in the add-on spec); removed after the run.
  await db('PartnerFeature').where({ key: 'trainer.p5c_slots' }).del();
  await db('PartnerFeature').insert({ key: 'trainer.p5c_slots', partnerTypes: ['trainer'], category: 'spec', nameEn: 'Spec P5c slots', availability: 'implemented', status: 'active',
    entitlementType: 'limit', limitKind: 'stock', defaultAccess: 'excluded', defaultLimit: 3 });
  partnerPlanService.invalidate();
  const mk = async (body, prices) => {
    const a = ok(await api('POST', `${X}/catalogue`, A.cfgMaker, { key: `p5c.${tag()}`, name: `P5C add-on ${tag()}`, family: body.kind === 'professional_service' ? 'services' : 'capacity', partnerTypes: ['trainer'] }), 201).addOn;
    const v = ok(await api('POST', `${X}/catalogue/${a.id}/versions`, A.cfgMaker, body), 201).version;
    await approved('addon_version_publish', { versionId: v.id }, { config: true });
    for (const [billingPeriod, priceTzs] of Object.entries(prices)) await approved('addon_price_set', { addOnVersionId: v.id, billingPeriod, priceTzs }, { config: true });
    return { addOnId: a.id, versionId: v.id };
  };
  const slots = await mk({ kind: 'additive_capacity', grants: { limits: { 'trainer.p5c_slots': 10 } }, mergeMethod: 'add', billingModel: 'recurring', billingPeriod: 'monthly', maxQuantity: 5 }, { monthly: 4000 });
  const svc = await mk({ kind: 'professional_service', grants: {}, billingModel: 'one_time' }, { one_time: 20000 });
  const id = await user('trainer');
  ok(await api('POST', `${B}/accounts/tax-jurisdiction`, A.billing, { subjectType: 'trainer', subjectId: id, jurisdiction: 'TZ-P5C' }));
  const a = ok(await api('POST', `${X}/orders`, A.billing, { subjectType: 'trainer', subjectId: id, addOnVersionId: slots.versionId }), 201);
  const b = ok(await api('POST', `${X}/orders`, A.billing, { subjectType: 'trainer', subjectId: id, addOnVersionId: svc.versionId }), 201);
  assert.equal(b.invoice.id, a.invoice.id, 'one consolidated draft');
  const issued = ok(await api('POST', `${B}/invoices/${a.invoice.id}/issue`, A.billing)).invoice;
  assert.equal(n(issued.totalTzs), 28320); // (4,000 + 20,000) + 18% TEST tax
  const p = { claims: { sub: id, userType: 'trainer' }, invoice: issued };
  const r = ok(await checkout(p), 201);
  assert.equal(r.attempt.amountTzs, 28320);
  ok(await cb(r.attempt.reference, { amount: 28320 }));
  ok(await cb(r.attempt.reference, { amount: 28320, transid: (await attemptRow(r.attempt.id)).providerTransactionId })); // a repeat changes nothing
  const att = await attemptRow(r.attempt.id);
  assert.equal(att.status, 'allocated');
  assert.equal((await invoiceRow(a.invoice.id)).status, 'paid');
  for (const o of [a, b]) {
    const i = await db('PartnerAddOnInstance').where({ id: o.addOn.id }).first();
    assert.equal(i.status, 'active', `add-on ${o.addOn.id} started`);
    assert.equal((await db('PartnerAddOnEvent').where({ kind: 'addon_activated', refId: i.id })).length, 1, 'started once');
    assert.equal((await db('PartnerAddOnOrder').where({ instanceId: i.id }).first()).status, 'fulfilled');
  }
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: att.noticeId })).length, 1);
});

// ── Independent review fixes (H1, M2–M4, L5–L7, case guard) ──────────────────
test('review H1: a late success for an expired attempt while a newer attempt is waiting is held, not lost; the newer one is untouched', async () => {
  const p = await partnerWithInvoice();
  const first = ok(await checkout(p), 201);
  await pay.reconcile({ at: new Date(Date.now() + 11 * 60_000), force: true });
  assert.equal((await attemptRow(first.attempt.id)).status, 'expired');
  const second = ok(await checkout(p), 201);
  const res = await cb(first.attempt.reference, { amount: 17700 });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((await attemptRow(first.attempt.id)).status, 'reconciliation_required');
  assert.equal((await db('PartnerProviderCase').where({ attemptId: first.attempt.id }).first()).kind, 'success_for_closed_attempt');
  assert.equal((await db('PartnerProviderEvent').where({ attemptId: first.attempt.id, outcome: 'held' })).length, 1, 'recorded, not rolled back');
  assert.equal((await attemptRow(second.attempt.id)).status, 'pending_provider');
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 0, 'nothing applied without two people');
  // While money for the invoice is held, no further push is sent.
  assert.equal((await checkout(p)).body.error, 'attempt_in_progress');
});

test('review M2: the stored request hash carries the network and the last three digits only, never a hash of the whole number', async () => {
  const p = await partnerWithInvoice();
  const k = key(); const ph = '0712345678';
  const r = ok(await checkout(p, { k, ph }), 201);
  const { requestHash } = await import('../src/shared/request-idempotency.mjs');
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.requestHash, requestHash('partner_invoice_checkout', { invoiceId: p.invoice.id, network: a.operator, phoneLast3: '678' }));
  assert.equal(a.phoneLast3, '678');
  const row = JSON.stringify(a);
  assert.ok(!row.includes('712345678') && !row.includes('255712345678'), 'no full number anywhere in the row');
});

test('review M3/M4: a signed success with an unreadable amount or an unusable transaction id is held for two people, never dropped', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  const bad = await cb(r.attempt.reference, { amount: '17700.5', transid: 'a.b' });
  assert.equal(bad.status, 200, JSON.stringify(bad.body));
  const again = await cb(r.attempt.reference, { amount: '17700.5', transid: 'a.b' });
  assert.equal(again.status, 200);
  assert.equal((await db('PartnerProviderEvent').where({ attemptId: r.attempt.id, outcome: 'held' })).length, 1, 'a repeat is deduplicated');
  assert.equal((await attemptRow(r.attempt.id)).status, 'reconciliation_required');
  const cases = await db('PartnerProviderCase').where({ attemptId: r.attempt.id, kind: 'unreadable_success' });
  assert.ok(cases.length >= 1);
  // Closed by two people with the transaction id from the AzamPay portal (single-use) and no more than reported... here unknown.
  const [c] = cases; assert.equal(cases.length, 1); assert.equal(c.providerTransactionId, null, 'an unusable id is not kept as the reference');
  const portalTx = txn();
  const req = ok(await api('POST', `${PV}/cases/${c.id}/resolve`, A.reconciler, { resolution: 'allocate', amountTzs: 17700, evidenceRef: 'AzamPay portal line, spec', reason: 'Spec unreadable success', providerTransactionId: portalTx }), 201);
  ok(await api('POST', `${B}/requests/${req.request.id}/decide`, A.adjApprover, { decision: 'approve' }));
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated'); assert.equal(a.providerTransactionId, portalTx);
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 17700);
});

test('review M4: a refusal inside allocation counts as a failed try and ends in a two-person case', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  await db('PartnerPaymentAttempt').where({ id: r.attempt.id }).update({ status: 'verification_pending', providerTransactionId: 'a.b', verifiedAmountTzs: 17700, verifiedAt: new Date() });
  for (let i = 0; i < MAX_ALLOCATION_TRIES; i += 1) assert.equal((await pay.allocateAttempt(r.attempt.id)).error ?? null, i < MAX_ALLOCATION_TRIES ? 'allocation_failed' : null);
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'reconciliation_required'); assert.equal(a.lastAllocationError, 'sys_REFUSED_REFERENCE_TOO_SHORT');
});

test('review L5–L7: switch also guards the generic route; no checkout while money is held; no partner "I have paid" during a push; never more than reported', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  // L6 (P4 side): the partner's own manual notice waits while the push is out; staff can still record real money.
  const manual = await api('POST', `/partner/billing/invoices/${p.invoice.id}/payment-notices`, p.claims, { amountTzs: 17700, method: 'bank_transfer', reference: `MAN${tag()}`, paidOn: new Date().toISOString().slice(0, 10) });
  assert.equal(manual.status, 409); assert.equal(manual.body.error, 'provider_payment_pending');
  ok(await cb(r.attempt.reference, { amount: 17000 })); // underpayment → held
  const c = await db('PartnerProviderCase').where({ attemptId: r.attempt.id }).first();
  // L6 (P5c side): no new push while that money is under review.
  assert.equal((await checkout(p)).body.error, 'provider_payment_under_review');
  // L7: never more than AzamPay reported.
  const over = await api('POST', `${PV}/cases/${c.id}/resolve`, A.reconciler, { resolution: 'allocate', amountTzs: 17700, evidenceRef: 'Spec evidence', reason: 'Spec over' });
  assert.equal(over.status, 409); assert.equal(over.body.error, 'amount_above_reported');
  // L5: with the provider admin switch off, the generic request route refuses the kind too.
  delete process.env.PARTNER_BILLING_PROVIDER_ADMIN;
  const both = { ...A.reconciler, aclPermissions: ['partner_billing_reconcile', 'partner_finance_adjust'] };
  await db('User').where({ id: both.sub }).update({ aclPermissions: both.aclPermissions });
  const generic = await api('POST', `${B}/requests`, both, { kind: 'provider_payment_resolve', payload: { caseId: c.id, resolution: 'no_funds', evidenceRef: 'Spec evidence' }, reason: 'Spec generic' });
  assert.equal(generic.body.error, 'feature_disabled');
  await db('User').where({ id: both.sub }).update({ aclPermissions: ['partner_billing_reconcile'] });
});

test('case guard: a case cannot be closed by a direct write, and what was reported cannot be changed', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  ok(await cb(r.attempt.reference, { amount: 17000 }));
  const c = await db('PartnerProviderCase').where({ attemptId: r.attempt.id }).first();
  await assert.rejects(db('PartnerProviderCase').where({ id: c.id }).update({ status: 'resolved', resolution: 'no_funds', requestId: 'req_fake', resolvedBy: A.adjApprover.sub, resolvedAt: new Date() }), /partner_provider_case_request/);
  await assert.rejects(db('PartnerProviderCase').where({ id: c.id }).update({ reportedAmountTzs: 17700 }), /partner_provider_case_fixed/);
});

test('switch-off with money in flight: new checkouts stop, but a signed success for an existing attempt is still recorded and applied once', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  for (const f of ALL) delete process.env[f];
  assert.equal((await checkout(p)).status, 404, 'no new payment while off');
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated', 'money already sent is never left behind by a switch');
  assert.equal((await invoiceRow(p.invoice.id)).status, 'paid');
  assert.deepEqual(await pay.reconcile(), { status: 200, skipped: 'switch_off' }, 'the scheduled run waits for the switch; force is for people');
});

// ── Performance and reliability (Instruction 4 §5). Runs only with P5C_PERF=1: local, isolated, MOCKED provider. ──
test('performance: initiation, callbacks, verification, allocation and recovery across many accounts (P5C_PERF=1 only)', { skip: process.env.P5C_PERF !== '1' }, async () => {
  const N = Number(process.env.P5C_PERF_N || 40);
  const pct = (xs, q) => { const v = [...xs].sort((x, y) => x - y); return Math.round(v[Math.min(v.length - 1, Math.floor(q * v.length))]); };
  const stats = xs => ({ n: xs.length, p50: pct(xs, 0.5), p95: pct(xs, 0.95), max: Math.round(Math.max(...xs)) });
  const timed = async fn => { const t = performance.now(); const r = await fn(); return [performance.now() - t, r]; };
  const sampler = () => {
    const peak = { connections: 0, lockWaits: 0 }; let stop = false;
    const loop = (async () => { while (!stop) {
      const { rows: [r] } = await db.raw(`select (select count(*) from pg_stat_activity where datname = current_database()) as c, (select count(*) from pg_locks where not granted) as w`);
      peak.connections = Math.max(peak.connections, Number(r.c)); peak.lockWaits = Math.max(peak.lockWaits, Number(r.w));
      await new Promise(res => setTimeout(res, 20));
    } })();
    return async () => { stop = true; await loop; return peak; };
  };
  const partners = [];
  for (let i = 0; i < N; i += 1) partners.push(await partnerWithInvoice());
  const out = { volume: { accounts: N }, provider: 'local fake AzamPay (mocked)', pool: db.client.pool?.max ?? null };
  // 1. Initiation: N different accounts at once.
  let stopS = sampler();
  const init = await Promise.all(partners.map(p => timed(() => checkout(p))));
  out.initiation = { ...stats(init.map(([t]) => t)), errors: init.filter(([, r]) => r.status !== 201).length, ...(await stopS()) };
  // 2. Callback → verification → allocation: N different accounts at once.
  stopS = sampler();
  const cbs = await Promise.all(init.map(([, r]) => timed(() => cb(r.body.attempt.reference, { amount: 17700 }))));
  out.callbackToAllocation = { ...stats(cbs.map(([t]) => t)), errors: cbs.filter(([, r]) => r.status !== 200).length, ...(await stopS()) };
  const allocated = await db('PartnerPaymentAttempt').whereIn('id', init.map(([, r]) => r.body.attempt.id)).where({ status: 'allocated' }).count({ c: '*' }).first();
  out.callbackToAllocation.allocated = Number(allocated.c);
  // 2b. One at a time (no queueing behind the pool): 10 checkouts and their callbacks in sequence.
  const seqInit = []; const seqCb = [];
  for (let i = 0; i < 10; i += 1) {
    const p = await partnerWithInvoice();
    const [ti, ri] = await timed(() => checkout(p)); seqInit.push(ti);
    const [tc] = await timed(() => cb(ri.body.attempt.reference, { amount: 17700 })); seqCb.push(tc);
  }
  out.sequential = { initiation: stats(seqInit), callbackToAllocation: stats(seqCb) };
  // 3. Repeated events against ONE invoice: 50 identical signed callbacks at once.
  const one = await partnerWithInvoice();
  const r1 = ok(await checkout(one), 201);
  const transid = txn();
  stopS = sampler();
  const dup = await Promise.all(Array.from({ length: 50 }, () => timed(() => cb(r1.attempt.reference, { amount: 17700, transid }))));
  out.repeatedEventsOneInvoice = { ...stats(dup.map(([t]) => t)), errors: dup.filter(([, r]) => r.status !== 200).length, ...(await stopS()),
    notices: (await db('PartnerPaymentNotice').where({ invoiceId: one.invoice.id })).length,
    allocations: (await db('PartnerPaymentAllocation').where({ invoiceId: one.invoice.id })).length,
    eventsRecorded: (await db('PartnerProviderEvent').where({ attemptId: r1.attempt.id })).length };
  // 4. Recovery: a backlog of N recorded verifications (process died before allocation) cleared by one run.
  const backlog = [];
  for (let i = 0; i < N; i += 1) {
    const p = await partnerWithInvoice();
    const r = ok(await checkout(p), 201);
    backlog.push(r.attempt.id);
  }
  const old = new Date(Date.now() - 5 * 60_000);
  for (const id of backlog) await db('PartnerPaymentAttempt').where({ id }).update({ status: 'verification_pending', providerTransactionId: txn(), verifiedAmountTzs: 17700, verification: JSON.stringify({ method: 'azampay_signed_callback', signature: 'valid' }), verifiedAt: old, updatedAt: old });
  stopS = sampler();
  const [recoveryMs, rec] = await timed(() => pay.reconcile({ force: true }));
  out.recovery = { backlog: N, ms: Math.round(recoveryMs), allocated: rec.retried?.allocated, failed: rec.retried?.failed, booksConsistent: rec.books?.totalsConsistent, mismatches: rec.books?.mismatches.length, ...(await stopS()) };
  // 5. An idle reconciliation run (nothing to do) and its duration.
  const [idleMs] = await timed(() => pay.reconcile({ force: true }));
  out.reconcileIdleMs = Math.round(idleMs);
  if (process.env.P5C_PERF_OUT) fs.writeFileSync(process.env.P5C_PERF_OUT, JSON.stringify(out, null, 2));
  console.log('[p5c-perf]', JSON.stringify(out));
  assert.equal(out.initiation.errors, 0); assert.equal(out.callbackToAllocation.errors, 0); assert.equal(out.callbackToAllocation.allocated, N);
  assert.equal(out.repeatedEventsOneInvoice.notices, 1); assert.equal(out.repeatedEventsOneInvoice.allocations, 1);
  assert.equal(out.recovery.allocated, N); assert.equal(out.recovery.mismatches, 0);
});

// ── Revenue Centre, reporting, privacy ──────────────────────────────────────
test('admin views: read scopes only; figures keep initiation, verified receipts and credit apart; no credential, signature or phone anywhere', async () => {
  const p = await partnerWithInvoice();
  const ph = phone();
  let r;
  const lines = await logged(async () => {
    r = ok(await checkout(p, { ph }), 201);
    ok(await cb(r.attempt.reference, { amount: 17700 }));
  });
  const digits = `255${ph.slice(1)}`;
  assert.ok(!lines.includes(digits) && !lines.includes(ph), 'no full phone in logs');
  assert.ok(!lines.includes('spec-secret-value-xyz'));
  assert.equal((await api('GET', `${PV}/attempts`, p.claims)).status, 403);
  assert.equal((await api('GET', `${PV}/attempts`, A.payments)).status, 403);
  const list = ok(await api('GET', `${PV}/attempts?billingAccountId=${p.accountId}`, A.view));
  assert.equal(list.attempts.length, 1); assert.equal(list.attempts[0].phoneLast3, ph.slice(-3));
  const detail = ok(await api('GET', `${PV}/attempts/${r.attempt.id}`, A.reconciler));
  const text = JSON.stringify(detail) + JSON.stringify(await db('PartnerProviderEvent').where({ attemptId: r.attempt.id })) + JSON.stringify(await attemptRow(r.attempt.id));
  for (const secret of [digits, ph, 'spec-secret-value-xyz', '255712000999']) assert.ok(!text.includes(secret), `no ${secret}`);
  assert.ok(!/[A-Za-z0-9+/]{200,}={0,2}/.test(text), 'no signature value (an RSA-2048 signature is 344 base64 characters)');
  const s = ok(await api('GET', `${PV}/summary?billingAccountId=${p.accountId}`, A.view));
  assert.equal(s.initiatedTzs, 17700); assert.equal(s.verifiedTzs, 17700); assert.equal(s.allocatedToInvoicesTzs, 17700); assert.equal(s.creditedTzs, 0);
  ok(await api('GET', `${PV}/cases?status=all`, A.view));
  ok(await api('GET', `${PV}/events/unmatched`, A.view));
  assert.equal((await api('POST', `${PV}/reconcile`, A.view)).status, 403);
  ok(await api('POST', `${PV}/reconcile`, A.reconciler));
});

test('notification texts exist in English and Swahili (placeholder marked for native review) for every P5c template', () => {
  for (const t of ['provider_payment_received', 'provider_payment_failed', 'provider_payment_held', 'provider_payment_credit']) {
    assert.ok(PROVIDER_NOTIFICATION_TEXT[t].en);
    assert.match(PROVIDER_NOTIFICATION_TEXT[t].sw, /^\[SW-PENDING-NATIVE-REVIEW\]/);
  }
});

// ── Database rules ──────────────────────────────────────────────────────────
test('database: test rows only, status forward only, money fields fixed, one live attempt per invoice, rollback refused while rows exist', async () => {
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  await assert.rejects(db('PartnerPaymentAttempt').where({ id: r.attempt.id }).update({ amountTzs: 1 }), /partner_attempt_fixed/);
  await assert.rejects(db('PartnerPaymentAttempt').where({ id: r.attempt.id }).update({ status: 'allocated' }), /partner_attempt_status|partner_attempt_ck/);
  await assert.rejects(db('PartnerPaymentAttempt').insert({ id: uid('pat'), reference: attemptReference(), billingAccountId: p.accountId, invoiceId: p.invoice.id, invoiceNumber: 'X', amountTzs: 1, environment: 'sandbox', operator: 'Tigo', initiatedBy: p.id, idempotencyKey: key(), requestHash: 'h', status: 'initiating', isTest: false }), /partner_attempt_ck/);
  await assert.rejects(db('PartnerPaymentAttempt').insert({ id: uid('pat'), reference: attemptReference(), billingAccountId: p.accountId, invoiceId: p.invoice.id, invoiceNumber: 'X', amountTzs: 1, environment: 'sandbox', operator: 'Tigo', initiatedBy: p.id, idempotencyKey: key(), requestHash: 'h', status: 'initiating' }), /partner_attempt_live_uq/);
  const ev = await db('PartnerProviderEvent').insert({ id: uid('ppe'), signed: true, outcome: 'unmatched', reference: 'pbkzzspec' }).returning('id');
  await assert.rejects(db('PartnerProviderEvent').where({ id: ev[0].id }).update({ outcome: 'applied' }), /append-only/);
  const migration = createRequire(import.meta.url)('../db/migrations/20270430091500-partner-provider-payments.cjs');
  await assert.rejects(migration.down(db), /Rollback refused/);
});
