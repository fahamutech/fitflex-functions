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
// P5c.1 §7: a spec-only fingerprint key (random per run, never a real secret). §6: generous limits for the older tests; the
// rate-limit tests set the owner's defaults themselves.
const SPEC_FP_KEY = `s1:${randomUUID()}${randomUUID()}`;
const LIMIT_ENV = ['ACCOUNT_PER_HOUR', 'INVOICE_PER_HOUR', 'DESTINATION_PER_HOUR', 'ACCOUNT_PER_DAY', 'FAILURE_COOLDOWN_SECONDS'].map(k => `PARTNER_CHECKOUT_LIMIT_${k}`);
function looseLimits() { for (const k of LIMIT_ENV) process.env[k] = k.endsWith('COOLDOWN_SECONDS') ? '1' : '10000'; }
process.env.PARTNER_PAYMENT_FINGERPRINT_KEYS = SPEC_FP_KEY;
looseLimits();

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
// P5c.1 §3: the older tests exercise automatic allocation, which needs the (default-off) amount attestation switch; the P5c.1
// tests call on() without it (onHeld) to prove the default holds every success.
const ATTESTED = 'PARTNER_BILLING_PROVIDER_AMOUNT_ATTESTED';
const ALL = [...BASE_FLAGS, ...P5C_FLAGS, ATTESTED, 'PARTNER_BILLING_PROVIDER_ALLOCATION_PAUSED', 'PARTNER_BILLING_JOBS', 'PARTNER_PLANS_ENFORCE', 'AZAMPAY_SANDBOX_UNSIGNED_CALLBACKS'];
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
  return { status: res.status, body: parsed, headers: res.headers };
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
const sleep = ms => new Promise(r => setTimeout(r, ms));
const attemptRow = id => db('PartnerPaymentAttempt').where({ id }).first();
const invoiceRow = id => db('PartnerInvoice').where({ id }).first();
const n = v => Number(v ?? 0);
function on(...extra) {
  for (const f of ALL) delete process.env[f];
  for (const f of [...BASE_FLAGS, ...P5C_FLAGS, ATTESTED, ...extra]) process.env[f] = '1';
  partnerPlanService.invalidate();
}
/** Every switch on EXCEPT amount attestation: the shipped default for P5c.1. */
function onHeld(...extra) { on(...extra); delete process.env[ATTESTED]; }
/** Two people close a case: the reconciler proposes, a finance approver decides. */
async function resolveCase(caseId, { resolution, amountTzs, evidenceRef = 'AzamPay merchant portal entry', providerTransactionId } = {}) {
  const req = ok(await api('POST', `${PV}/cases/${caseId}/resolve`, A.reconciler, { resolution, amountTzs, evidenceRef, providerTransactionId, reason: 'Spec P5c.1 resolution' }), 201);
  return ok(await api('POST', `${B}/requests/${req.request.id}/decide`, A.adjApprover, { decision: 'approve' }));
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
  assert.match(a.verification.amount, /^equals_server_snapshot/);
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
  await sleep(1100); // P5c.1 §6 cooldown after a definitive failure (1 s here)
  const again = ok(await checkout(p), 201); // a new attempt is allowed after a failure
  assert.notEqual(again.attempt.id, r.attempt.id);
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  assert.equal((await attemptRow(r.attempt.id)).status, 'reconciliation_required');
  assert.equal((await db('PartnerProviderCase').where({ attemptId: r.attempt.id })).at(0).kind, 'success_after_failure');
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 0);
});

test('timeout is not a failure (P5c.1 §5): outcome unknown, expiry opens an outcome_unknown case that blocks checkout; a late signed success supersedes it and is accepted', async () => {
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
  const unknown = await db('PartnerProviderCase').where({ attemptId: a.id, kind: 'outcome_unknown' }).first();
  assert.equal(unknown.status, 'open', 'a missing callback does not establish that no money was collected');
  const blocked = await checkout(p);
  assert.equal(blocked.status, 409); assert.equal(blocked.body.error, 'previous_payment_unresolved');
  assert.equal((await api('POST', `/partner/billing/invoices/${p.invoice.id}/payment-notices`, p.claims, { amountTzs: 17700, method: 'mobile_money', reference: `MANUAL${tag()}`, paidOn: '2026-12-23' })).body.error, 'provider_payment_pending');
  const mine = ok(await api('GET', `/partner/billing/payment-attempts/${a.id}`, p.claims));
  assert.equal(mine.attempt.reconciliation, 'outcome_unknown');
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  assert.equal(a.verification.lateAfter, 'expired');
  assert.equal((await invoiceRow(p.invoice.id)).status, 'paid');
  const closed = await db('PartnerProviderCase').where({ id: unknown.id }).first();
  assert.equal(closed.status, 'resolved'); assert.equal(closed.resolution, 'superseded'); assert.equal(closed.resolvedBy, SYSTEM_VERIFIER);
});

test('review P5c.1 M1/L2: an unreadable signed success for an expired attempt supersedes its unknown outcome (one open case, not two); a decision proposed before that is refused', async () => {
  const p = await partnerWithInvoice();
  fake.answer = { code: 503, body: { message: 'busy' } };
  const r = ok(await checkout(p), 201);
  await pay.reconcile({ at: new Date(Date.now() + 11 * 60_000) });
  const unknown = await db('PartnerProviderCase').where({ attemptId: r.attempt.id, kind: 'outcome_unknown', status: 'open' }).first();
  assert.ok(unknown);
  // A maker proposes "no funds" on the unknown outcome; before the checker decides, AzamPay's signed (unreadable) success arrives.
  const stale = ok(await api('POST', `${PV}/cases/${unknown.id}/resolve`, A.reconciler, { resolution: 'no_funds', evidenceRef: 'AzamPay portal: nothing yet', reason: 'Spec stale proposal' }), 201);
  ok(await cb(r.attempt.reference, { amount: '17700.5', transid: 'a.b' }));
  const open = await db('PartnerProviderCase').where({ attemptId: r.attempt.id, status: 'open' });
  assert.deepEqual(open.map(c => c.kind), ['unreadable_success'], 'exactly one open case');
  const closed = await db('PartnerProviderCase').where({ id: unknown.id }).first();
  assert.equal(closed.resolution, 'superseded');
  const d = await api('POST', `${B}/requests/${stale.request.id}/decide`, A.adjApprover, { decision: 'approve' });
  assert.equal(d.status, 409, JSON.stringify(d.body)); assert.equal(d.body.error, 'case_not_open');
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'reconciliation_required'); assert.notEqual(a.failureReason, 'resolved_no_funds', 'not marked as no funds');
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
  // P5c.1 §6: a short cooldown after a DEFINITIVE failure (1 s in this spec; 60 s by default), then the invoice is free.
  const cool = await checkout(p);
  assert.equal(cool.status, 429); assert.equal(cool.body.error, 'checkout_cooldown'); assert.ok(cool.body.retryAfterSeconds >= 1);
  assert.equal(cool.headers.get('retry-after'), String(cool.body.retryAfterSeconds));
  await sleep(1100);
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
test('review H1 (with P5c.1 §5): after two people confirm no funds for an expired attempt a new checkout may go; a late success for the old attempt is then held, not lost', async () => {
  const p = await partnerWithInvoice();
  const first = ok(await checkout(p), 201);
  await pay.reconcile({ at: new Date(Date.now() + 11 * 60_000), force: true });
  assert.equal((await attemptRow(first.attempt.id)).status, 'expired');
  assert.equal((await checkout(p)).body.error, 'previous_payment_unresolved');
  const unknown = await db('PartnerProviderCase').where({ attemptId: first.attempt.id, kind: 'outcome_unknown' }).first();
  await resolveCase(unknown.id, { resolution: 'no_funds', evidenceRef: 'AzamPay portal: no transaction for reference' });
  assert.equal((await attemptRow(first.attempt.id)).status, 'failed', 'confirmed absence of funds is definitive');
  const second = ok(await checkout(p), 201);
  const res = await cb(first.attempt.reference, { amount: 17700 });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((await attemptRow(first.attempt.id)).status, 'reconciliation_required');
  assert.equal((await db('PartnerProviderCase').where({ attemptId: first.attempt.id, status: 'open' }).first()).kind, 'success_after_failure');
  assert.equal((await db('PartnerProviderEvent').where({ attemptId: first.attempt.id, outcome: 'held' })).length, 1, 'recorded, not rolled back');
  assert.equal((await attemptRow(second.attempt.id)).status, 'pending_provider');
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 0, 'nothing applied without two people');
  assert.equal((await checkout(p)).body.error, 'attempt_in_progress');
});

test('P5c.1 §7: the request fingerprint is a keyed HMAC over the material fields; same last three digits ≠ same request; replay kept, conflict refused; rotation', async () => {
  const { requestFingerprint, destinationKey, fingerprintKeys } = await import('../src/shared/partner-payment-fingerprint.mjs');
  const p = await partnerWithInvoice();
  const k = key(); const ph = '0712345678';
  const r = ok(await checkout(p, { k, ph }), 201);
  const a = await attemptRow(r.attempt.id);
  const keys = fingerprintKeys();
  assert.equal(a.fingerprintKeyVersion, 's1');
  assert.equal(a.requestHash, requestFingerprint(keys, { billingAccountId: p.accountId, invoiceId: p.invoice.id, network: a.operator, msisdn: '255712345678' }));
  assert.equal(a.destinationKey, destinationKey(keys, '255712345678'));
  assert.equal(a.phoneLast3, '678');
  const row = JSON.stringify(a);
  assert.ok(!row.includes('712345678') && !row.includes('255712345678'), 'no full number anywhere in the row');
  // Another number ending in the same three digits is a DIFFERENT request.
  assert.notEqual(requestFingerprint(keys, { billingAccountId: p.accountId, invoiceId: p.invoice.id, network: a.operator, msisdn: '255719999678' }), a.requestHash);
  const other = await checkout(p, { k, ph: '0719999678' });
  assert.equal(other.status, 409); assert.equal(other.body.error, 'idempotency_key_conflict');
  assert.equal(ok(await checkout(p, { k, ph })).replayed, true);
  // Rotation: a new current key keeps old replays verifiable; removing the old key refuses (never accepts) the replay.
  const newer = `s2:${randomUUID()}${randomUUID()}`;
  process.env.PARTNER_PAYMENT_FINGERPRINT_KEYS = `${newer},${SPEC_FP_KEY}`;
  try {
    assert.equal(ok(await checkout(p, { k, ph })).replayed, true);
    process.env.PARTNER_PAYMENT_FINGERPRINT_KEYS = newer;
    const gone = await checkout(p, { k, ph });
    assert.equal(gone.status, 409); assert.equal(gone.body.error, 'idempotency_fingerprint_unverifiable');
    delete process.env.PARTNER_PAYMENT_FINGERPRINT_KEYS;
    const none = await checkout(p, { k: key(), ph });
    assert.equal(none.status, 503); assert.equal(none.body.error, 'payment_fingerprint_key_missing');
    process.env.PARTNER_PAYMENT_FINGERPRINT_KEYS = 's3:short';
    assert.equal((await checkout(p, { k: key(), ph })).body.error, 'payment_fingerprint_key_missing', 'a weak key is not accepted');
  } finally { process.env.PARTNER_PAYMENT_FINGERPRINT_KEYS = SPEC_FP_KEY; }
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
  // P5c.1: with the switches off the amount is not attested either, so the money is recorded and HELD for two people (never
  // left behind, never applied without evidence).
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'reconciliation_required', 'money already sent is never left behind by a switch');
  assert.equal((await db('PartnerProviderCase').where({ attemptId: a.id, status: 'open' }).first()).kind, 'amount_not_attested');
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 0);
  assert.deepEqual(await pay.reconcile(), { status: 200, skipped: 'switch_off' }, 'the scheduled run waits for the switch; force is for people');
});

// ── Performance and reliability (Instruction 4 §5). Runs only with P5C_PERF=1: local, isolated, MOCKED provider. ──
// ── P5c.1 ───────────────────────────────────────────────────────────────────
test('P5c.1 §3: by default (amount not attested) a signed exact success is held, not applied; two people with evidence apply it, never above what was reported', async () => {
  onHeld();
  try {
    const p = await partnerWithInvoice();
    const r = ok(await checkout(p), 201);
    ok(await cb(r.attempt.reference, { amount: 17700 }));
    const a = await attemptRow(r.attempt.id);
    assert.equal(a.status, 'reconciliation_required');
    assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 0, 'an unsigned amount is not independent proof of funds');
    const c = await db('PartnerProviderCase').where({ attemptId: a.id, status: 'open' }).first();
    assert.equal(c.kind, 'amount_not_attested'); assert.equal(n(c.reportedAmountTzs), 17700); assert.ok(c.providerTransactionId);
    assert.equal((await checkout(p)).body.error, 'provider_payment_under_review');
    assert.equal(ok(await api('GET', `/partner/billing/payment-attempts/${a.id}`, p.claims)).attempt.reconciliation, 'under_review');
    const above = await api('POST', `${PV}/cases/${c.id}/resolve`, A.reconciler, { resolution: 'allocate', amountTzs: 17701, evidenceRef: 'AzamPay portal entry', reason: 'Spec P5c.1 above reported' });
    assert.equal(above.status, 409); assert.equal(above.body.error, 'amount_above_reported');
    await resolveCase(c.id, { resolution: 'allocate', amountTzs: 17700, evidenceRef: 'AzamPay merchant portal: transaction seen, TZS 17,700' });
    const after = await attemptRow(a.id);
    assert.equal(after.status, 'allocated');
    assert.equal((await invoiceRow(p.invoice.id)).status, 'paid');
    const notice = await db('PartnerPaymentNotice').where({ id: after.noticeId }).first();
    assert.notEqual(notice.verifiedBy, SYSTEM_VERIFIER, 'verified by a person with evidence, not automatically');
    const h = ok(await api('GET', `${PV}/health`, A.view));
    assert.equal(h.switches.amountAttested, false);
  } finally { on(); }
});

test('P5c.1 §5: process interruption (attempt stuck initiating), missing callback, late signed failure, cooldown, then a new checkout', async () => {
  const p = await partnerWithInvoice();
  const { requestFingerprint, destinationKey, fingerprintKeys } = await import('../src/shared/partner-payment-fingerprint.mjs');
  const keys = fingerprintKeys(); const msisdn = '255712111222';
  // A process stopped between recording the attempt and calling AzamPay: the push may or may not have left.
  const id = uid('ppa'); const ref = attemptReference();
  await db('PartnerPaymentAttempt').insert({ id, reference: ref, billingAccountId: p.accountId, invoiceId: p.invoice.id, invoiceNumber: p.invoice.number, amountTzs: 17700,
    environment: 'sandbox', operator: 'Tigo', phoneLast3: '222', initiatedBy: p.id, idempotencyKey: key(), status: 'initiating', expiresAt: new Date(Date.now() + 600_000),
    requestHash: requestFingerprint(keys, { billingAccountId: p.accountId, invoiceId: p.invoice.id, network: 'Tigo', msisdn }), fingerprintKeyVersion: keys.current, destinationKey: destinationKey(keys, msisdn) });
  assert.equal((await checkout(p)).body.error, 'attempt_in_progress');
  await pay.reconcile({ at: new Date(Date.now() + 11 * 60_000), force: true });
  assert.equal((await attemptRow(id)).status, 'expired');
  const c = await db('PartnerProviderCase').where({ attemptId: id, kind: 'outcome_unknown', status: 'open' }).first();
  assert.ok(c, 'interrupted + no callback = unknown, never "no money"');
  assert.equal(n(c.expectedAmountTzs), 17700); assert.equal(c.reportedAmountTzs, null);
  assert.equal((await checkout(p)).body.error, 'previous_payment_unresolved');
  // A second run does not open a second case.
  await pay.reconcile({ at: new Date(Date.now() + 12 * 60_000), force: true });
  assert.equal((await db('PartnerProviderCase').where({ attemptId: id })).length, 1);
  // The case cannot be closed by a direct write claiming it was superseded.
  await assert.rejects(db('PartnerProviderCase').where({ id: c.id }).update({ status: 'resolved', resolution: 'superseded', resolvedBy: SYSTEM_VERIFIER, resolvedAt: new Date() }), /partner_provider_case_superseded/);
  // AzamPay later reports a signed FAILURE: definitive; the invoice is free after the cooldown.
  ok(await cb(ref, { status: 'failure', amount: 17700 }));
  assert.equal((await attemptRow(id)).status, 'failed');
  assert.equal((await db('PartnerProviderCase').where({ id: c.id }).first()).resolution, 'superseded');
  assert.equal((await checkout(p)).body.error, 'checkout_cooldown');
  await sleep(1100);
  ok(await checkout(p), 201);
});

test('P5c.1 §5: an unknown outcome resolved by two people as money received (from the AzamPay portal) is applied once, capped at what was asked', async () => {
  const p = await partnerWithInvoice();
  fake.answer = { code: 503, body: { message: 'busy' } };
  const r = ok(await checkout(p), 201);
  fake.answer = null;
  await pay.reconcile({ at: new Date(Date.now() + 11 * 60_000), force: true });
  const c = await db('PartnerProviderCase').where({ attemptId: r.attempt.id, kind: 'outcome_unknown', status: 'open' }).first();
  const above = await api('POST', `${PV}/cases/${c.id}/resolve`, A.reconciler, { resolution: 'allocate', amountTzs: 17701, providerTransactionId: txn(), evidenceRef: 'AzamPay portal', reason: 'Spec P5c.1 above expected' });
  assert.equal(above.body.error, 'amount_above_expected');
  assert.equal((await api('POST', `${PV}/cases/${c.id}/resolve`, A.reconciler, { resolution: 'allocate', amountTzs: 17700, evidenceRef: 'AzamPay portal', reason: 'Spec P5c.1 no transaction' })).body.error, 'provider_transaction_required');
  const t = txn();
  await resolveCase(c.id, { resolution: 'allocate', amountTzs: 17700, providerTransactionId: t, evidenceRef: 'AzamPay portal: success for our reference' });
  const a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated'); assert.equal(a.providerTransactionId, t);
  assert.equal((await invoiceRow(p.invoice.id)).status, 'paid');
  // The same transaction arriving later by callback cannot pay twice.
  ok(await cb(r.attempt.reference, { amount: 17700, transid: t }));
  assert.equal(n((await invoiceRow(p.invoice.id)).paidTzs), 17700);
});

test('P5c.1 §6: limits are the owner defaults unless configured; account, invoice, destination and daily windows; cooldown; replays and reads are not limited', async () => {
  const { checkoutLimits, CHECKOUT_LIMIT_DEFAULTS } = await import('../src/shared/partner-provider-payments.mjs');
  assert.deepEqual(checkoutLimits({}), { ACCOUNT_PER_HOUR: 5, INVOICE_PER_HOUR: 3, DESTINATION_PER_HOUR: 5, ACCOUNT_PER_DAY: 20, FAILURE_COOLDOWN_SECONDS: 60 });
  assert.deepEqual(checkoutLimits({ PARTNER_CHECKOUT_LIMIT_ACCOUNT_PER_HOUR: '-1', PARTNER_CHECKOUT_LIMIT_INVOICE_PER_HOUR: 'x', PARTNER_CHECKOUT_LIMIT_ACCOUNT_PER_DAY: '7' }), { ...CHECKOUT_LIMIT_DEFAULTS, ACCOUNT_PER_DAY: 7 });
  const refuseNext = () => { fake.answer = { code: 200, body: { success: false, message: 'Declined' } }; };
  const set = o => { looseLimits(); for (const [k, v] of Object.entries(o)) process.env[`PARTNER_CHECKOUT_LIMIT_${k}`] = String(v); };
  try {
    // Invoice: the owner default of 3 an hour.
    set({ INVOICE_PER_HOUR: 3 });
    const p = await partnerWithInvoice();
    const first = key(); const firstPhone = phone();
    for (let i = 0; i < 3; i += 1) { refuseNext(); ok(await checkout(p, i === 0 ? { k: first, ph: firstPhone } : {}), 201); await sleep(1050); }
    fake.answer = null;
    const lim = await checkout(p);
    assert.equal(lim.status, 429); assert.equal(lim.body.error, 'checkout_rate_limited'); assert.equal(lim.body.limit, 'invoice_per_hour'); assert.equal(lim.body.max, 3);
    assert.ok(lim.body.retryAfterSeconds > 3000 && lim.body.retryAfterSeconds <= 3600); assert.equal(lim.headers.get('retry-after'), String(lim.body.retryAfterSeconds));
    assert.equal(ok(await checkout(p, { k: first, ph: firstPhone })).replayed, true, 'an idempotent retry is not counted and not refused');
    ok(await api('GET', `/partner/billing/invoices/${p.invoice.id}/payment-attempts`, p.claims));
    ok(await api('GET', '/partner/billing/payments', p.claims));
    // Account: 2 an hour (configured), across the account's invoices.
    set({ ACCOUNT_PER_HOUR: 2 });
    const q = await partnerWithInvoice();
    refuseNext(); ok(await checkout(q), 201); await sleep(1050);
    refuseNext(); ok(await checkout(q), 201); await sleep(1050);
    fake.answer = null;
    assert.equal((await checkout(q)).body.limit, 'account_per_hour');
    // Day: 2 a day (configured) is checked after the hour.
    set({ ACCOUNT_PER_DAY: 2 });
    assert.equal((await checkout(q)).body.limit, 'account_per_day');
    // Destination: the same number used by different accounts, keyed (never the raw number), concurrency-safe.
    set({ DESTINATION_PER_HOUR: 2 });
    const many = await Promise.all(Array.from({ length: 5 }, () => partnerWithInvoice()));
    const shared = phone();
    const res = await Promise.all(many.map(m => checkout(m, { ph: shared })));
    assert.equal(res.filter(x => x.status === 201).length, 2, JSON.stringify(res.map(x => x.body.error ?? x.status)));
    assert.ok(res.filter(x => x.status === 429).every(x => x.body.limit === 'destination_per_hour'));
    const dk = (await attemptRow(res.find(x => x.status === 201).body.attempt.id)).destinationKey;
    assert.match(dk, /^s1\.[0-9a-f]{64}$/); assert.ok(!dk.includes(shared.slice(1)));
  } finally { fake.answer = null; looseLimits(); }
});

test('P5c.1 §8: figures count each provider transaction once: two successes on one invoice, partial, credit, reversal with consumed credit; books balance', async () => {
  const p = await partnerWithInvoice();
  const scope = async () => ok(await api('GET', `${PV}/summary?billingAccountId=${p.accountId}`, A.view));
  // 1) exact automated success, 2) a second success for the same attempt, resolved by two people → non-cash credit.
  const r = ok(await checkout(p), 201);
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  const second = await db('PartnerProviderCase').where({ attemptId: r.attempt.id, status: 'open' }).first();
  assert.equal(second.kind, 'second_success');
  let f = await scope();
  assert.equal(f.verifiedTzs, 17700); assert.equal(f.heldTzs, 17700); assert.equal(f.booksBalanced, true);
  await resolveCase(second.id, { resolution: 'allocate', amountTzs: 17700, evidenceRef: 'AzamPay portal: second transaction' });
  f = await scope();
  assert.equal(f.verifiedCount, 2); assert.equal(f.verifiedTzs, 35400, 'the resolved second success is counted (the P5c gap)');
  assert.equal(f.automatedVerifiedTzs, 17700); assert.equal(f.twoPersonVerifiedTzs, 17700);
  assert.equal(f.allocatedToInvoicesTzs, 17700); assert.equal(f.creditedTzs, 17700); assert.equal(f.heldTzs, 0);
  assert.equal(f.booksBalanced, true); assert.equal(f.outstandingInvoiceTzs, 0);
  // 3) a second invoice partly settled: part of the credit is used on it, then the credit-creating payment is reversed.
  await approved('one_time_charge', { subjectType: 'trainer', subjectId: p.id, description: 'TEST P5c.1 extra', unitPriceTzs: 10000 });
  const inv2 = ok(await api('POST', `${B}/invoices/${ok(await api('POST', `${B}/invoices`, A.billing, { billingAccountId: p.accountId }), 201).invoice.id}/issue`, A.billing)).invoice;
  ok(await api('POST', `${B}/invoices/${inv2.id}/apply-credit`, A.billing, { amountTzs: 11800 }));
  const creditNotice = (await db('PartnerProviderCase').where({ id: second.id }).first()).noticeId;
  await approved('payment_reversal', { noticeId: creditNotice });
  f = await scope();
  assert.equal(f.verifiedTzs, 35400); assert.equal(f.reversedTzs, 17700); assert.equal(f.reversedCount, 1);
  assert.equal(f.allocatedToInvoicesTzs, 17700); assert.equal(f.creditedTzs, 0);
  assert.equal(f.consumedCreditAfterReversalTzs, 11800, 'used credit is owed, not clawed back');
  assert.equal(f.booksBalanced, true);
  // 4) a partial payment on a fresh invoice: allocated part and outstanding balance.
  const q = await partnerWithInvoice();
  const rq = ok(await checkout(q), 201);
  ok(await cb(rq.attempt.reference, { amount: 10000 }));
  await resolveCase((await db('PartnerProviderCase').where({ attemptId: rq.attempt.id, status: 'open' }).first()).id, { resolution: 'allocate', amountTzs: 10000 });
  const g = ok(await api('GET', `${PV}/summary?billingAccountId=${q.accountId}`, A.view));
  assert.equal(g.verifiedTzs, 10000); assert.equal(g.allocatedToInvoicesTzs, 10000); assert.equal(g.outstandingInvoiceTzs, 7700); assert.equal(g.booksBalanced, true);
  assert.equal(g.initiatedTzs, 17700, 'initiation is not revenue');
  // Whole book across every account in this database.
  assert.equal(ok(await api('GET', `${PV}/summary`, A.view)).booksBalanced, true);
});

test('P5c.1 §10: partner payment methods, payment position and history, receipt after allocation; own account only; no provider internals', async () => {
  const p = await partnerWithInvoice();
  const other = await partnerWithInvoice();
  const m = ok(await api('GET', '/partner/billing/payment-methods', p.claims));
  const push = m.methods.find(x => x.method === 'mobile_money_push');
  assert.equal(push.available, true); assert.deepEqual(push.operators, ['Airtel', 'Tigo', 'Halopesa', 'Azampesa', 'Mpesa']); assert.equal(push.wholeBalanceOnly, true);
  assert.equal(m.methods.find(x => x.method === 'manual_notice').available, true);
  let pos = ok(await api('GET', '/partner/billing/payments', p.claims));
  assert.equal(pos.outstandingTzs, 17700); assert.equal(pos.outstanding[0].invoiceId, p.invoice.id); assert.equal(pos.accountCreditTzs, 0);
  const r = ok(await checkout(p), 201);
  const early = await api('GET', `/partner/billing/payment-attempts/${r.attempt.id}/receipt`, p.claims);
  assert.equal(early.status, 409); assert.equal(early.body.error, 'receipt_not_available');
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  const rc = ok(await api('GET', `/partner/billing/payment-attempts/${r.attempt.id}/receipt`, p.claims));
  assert.equal(rc.fiscalReceipt, false); assert.equal(rc.receipt.paidTzs, 17700); assert.equal(rc.receipt.appliedToInvoiceTzs, 17700); assert.equal(rc.receipt.benefits, 'applied');
  assert.equal((await api('GET', `/partner/billing/payment-attempts/${r.attempt.id}/receipt`, other.claims)).status, 404);
  pos = ok(await api('GET', '/partner/billing/payments', p.claims));
  assert.equal(pos.outstandingTzs, 0); assert.equal(pos.attempts[0].stage, 'fulfilled'); assert.equal(pos.attempts[0].reconciliation, 'none');
  const text = JSON.stringify(pos) + JSON.stringify(rc);
  for (const bad of ['verification', 'signature', 'msisdn', 'requestHash', 'destinationKey', 'clientId', 'providerTransactionId', 'transid', '255712']) assert.ok(!text.includes(bad), bad);
  // Staff cannot use the partner routes; switch off → 404.
  assert.ok([403, 404].includes((await api('GET', '/partner/billing/payments', A.billing)).status), 'staff have no own billing account');
  delete process.env.PARTNER_BILLING_PROVIDER_CHECKOUT;
  try { assert.equal((await api('GET', '/partner/billing/payment-methods', p.claims)).status, 404); } finally { on(); }
});

test('P6 F-1: a late callback that opens a case takes the invoice lock first, so it cannot interleave with a checkout for the same invoice', async () => {
  onHeld();
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  // Someone (here: the test, standing in for a checkout) holds the invoice lock.
  const trx = await db.transaction();
  let done = false;
  try {
    await trx('PartnerInvoice').where({ id: p.invoice.id }).forUpdate().first('id');
    const pending = cb(r.attempt.reference, { amount: 17700 }).then((x) => { done = true; return x; });
    await sleep(400);
    assert.equal(done, false, 'the callback waits for the invoice lock');
    assert.equal(await db('PartnerProviderCase').where({ attemptId: r.attempt.id }).first(), undefined, 'no case opened while the invoice is locked');
    await trx.commit();
    ok(await pending);
  } finally { if (!trx.isCompleted()) await trx.rollback(); }
  assert.equal((await db('PartnerProviderCase').where({ attemptId: r.attempt.id, status: 'open' })).length, 1);
  // And the checkout that follows sees the case: no second push while money is under review.
  assert.equal((await checkout(p)).body.error, 'provider_payment_under_review');
  // Concurrent checkouts and late cases never deadlock and always end consistent.
  const q = await partnerWithInvoice();
  fake.answer = { code: 200, body: { success: false, message: 'Declined' } };
  const r1 = ok(await checkout(q), 201);
  fake.answer = null;
  assert.equal((await attemptRow(r1.attempt.id)).status, 'failed');
  looseLimits(); await sleep(1100);
  const [late, again] = await Promise.all([cb(r1.attempt.reference, { amount: 17700 }), checkout(q)]);
  assert.equal(late.status, 200);
  const caseRow = await db('PartnerProviderCase').where({ attemptId: r1.attempt.id, status: 'open' }).first();
  assert.ok(caseRow, 'the late success is held');
  if (again.status === 201) assert.ok(new Date(caseRow.openedAt) >= new Date((await attemptRow(again.body.attempt.id)).createdAt), 'checkout first: the case came after it');
  else assert.equal(again.body.error, 'provider_payment_under_review', 'case first: the checkout is refused');
});

test('P6 F-2/F-4: the emergency pause stops automated allocation but keeps every verification; reconciliation reports the unallocated money; unpausing allocates once', async () => {
  on('PARTNER_BILLING_PROVIDER_ALLOCATION_PAUSED', 'PARTNER_BILLING_PROVIDER_RECONCILE');
  const p = await partnerWithInvoice();
  const r = ok(await checkout(p), 201);
  ok(await cb(r.attempt.reference, { amount: 17700 }));
  let a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'verification_pending', 'verified and recorded'); assert.equal(a.noticeId, null, 'not allocated while paused');
  assert.equal(a.allocationTries, 0, 'a pause is not a failed try');
  assert.equal((await invoiceRow(p.invoice.id)).status, 'issued');
  const later = new Date(Date.now() + 15 * 60_000);
  const paused = await pay.reconcile({ at: later, force: true });
  assert.equal(paused.status, 200); assert.equal(paused.retried.paused, true); assert.equal(paused.retried.allocated, 0);
  assert.ok(paused.verifiedNotAllocated.count >= 1 && paused.verifiedNotAllocated.tzs >= 17700, JSON.stringify(paused.verifiedNotAllocated));
  assert.equal((await attemptRow(r.attempt.id)).noticeId, null);
  const h = ok(await api('GET', `${PV}/health`, A.view));
  assert.equal(h.switches.allocationPaused, true);
  const f = ok(await api('GET', `${PV}/summary?billingAccountId=${p.accountId}`, A.view));
  assert.equal(f.verifiedNotAllocatedTzs, 17700); assert.equal(f.verifiedTzs, 0); assert.equal(f.booksBalanced, true);
  delete process.env.PARTNER_BILLING_PROVIDER_ALLOCATION_PAUSED;
  const resumed = await pay.reconcile({ at: later, force: true });
  assert.equal(resumed.retried.paused, false); assert.ok(resumed.retried.allocated >= 1);
  a = await attemptRow(r.attempt.id);
  assert.equal(a.status, 'allocated');
  await pay.reconcile({ at: later, force: true });
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: a.noticeId })).length, 1, 'allocated once');
  assert.equal((await invoiceRow(p.invoice.id)).status, 'paid');
});

test('P6 F-3: rotating the fingerprint key keeps the destination limit window (every configured key version is counted)', async () => {
  onHeld();
  const saved = process.env.PARTNER_PAYMENT_FINGERPRINT_KEYS;
  try {
    looseLimits(); process.env.PARTNER_CHECKOUT_LIMIT_DESTINATION_PER_HOUR = '2';
    const shared = phone();
    const [a1, a2] = await Promise.all([partnerWithInvoice(), partnerWithInvoice()]);
    ok(await checkout(a1, { ph: shared }), 201); ok(await checkout(a2, { ph: shared }), 201);
    // Rotation: a new current version first, the old one kept for verification.
    process.env.PARTNER_PAYMENT_FINGERPRINT_KEYS = `s2:${randomUUID()}${randomUUID()},${saved}`;
    const a3 = await partnerWithInvoice();
    const refused = await checkout(a3, { ph: shared });
    assert.equal(refused.status, 429, JSON.stringify(refused.body)); assert.equal(refused.body.limit, 'destination_per_hour');
    // Another number is fine, and is keyed under the new version.
    const fine = ok(await checkout(a3), 201);
    assert.match((await attemptRow(fine.attempt.id)).destinationKey, /^s2\./);
  } finally { process.env.PARTNER_PAYMENT_FINGERPRINT_KEYS = saved; looseLimits(); }
});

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
  // P5c.1 §7: the fingerprint and the keyed destination are fixed, and only keyed HMAC values are accepted (no plain hash or number).
  await assert.rejects(db('PartnerPaymentAttempt').where({ id: r.attempt.id }).update({ destinationKey: `s1.${'c'.repeat(64)}` }), /partner_attempt_fixed/);
  await assert.rejects(db('PartnerPaymentAttempt').insert({ id: uid('pat'), reference: attemptReference(), billingAccountId: p.accountId, invoiceId: p.invoice.id, invoiceNumber: 'X', amountTzs: 1, environment: 'sandbox', operator: 'Tigo', initiatedBy: p.id, idempotencyKey: key(), requestHash: 'h', fingerprintKeyVersion: 's1', destinationKey: '255712345678', status: 'failed' }), /partner_attempt_ck/);
  await assert.rejects(db('PartnerPaymentAttempt').where({ id: r.attempt.id }).update({ status: 'allocated' }), /partner_attempt_status|partner_attempt_ck/);
  await assert.rejects(db('PartnerPaymentAttempt').insert({ id: uid('pat'), reference: attemptReference(), billingAccountId: p.accountId, invoiceId: p.invoice.id, invoiceNumber: 'X', amountTzs: 1, environment: 'sandbox', operator: 'Tigo', initiatedBy: p.id, idempotencyKey: key(), requestHash: `s1.${'a'.repeat(64)}`, fingerprintKeyVersion: 's1', destinationKey: `s1.${'b'.repeat(64)}`, status: 'initiating', isTest: false }), /partner_attempt_ck/);
  await assert.rejects(db('PartnerPaymentAttempt').insert({ id: uid('pat'), reference: attemptReference(), billingAccountId: p.accountId, invoiceId: p.invoice.id, invoiceNumber: 'X', amountTzs: 1, environment: 'sandbox', operator: 'Tigo', initiatedBy: p.id, idempotencyKey: key(), requestHash: `s1.${'a'.repeat(64)}`, fingerprintKeyVersion: 's1', destinationKey: `s1.${'b'.repeat(64)}`, status: 'initiating' }), /partner_attempt_live_uq/);
  const ev = await db('PartnerProviderEvent').insert({ id: uid('ppe'), signed: true, outcome: 'unmatched', reference: 'pbkzzspec' }).returning('id');
  await assert.rejects(db('PartnerProviderEvent').where({ id: ev[0].id }).update({ outcome: 'applied' }), /append-only/);
  const migration = createRequire(import.meta.url)('../db/migrations/20270430091500-partner-provider-payments.cjs');
  await assert.rejects(migration.down(db), /Rollback refused/);
});
