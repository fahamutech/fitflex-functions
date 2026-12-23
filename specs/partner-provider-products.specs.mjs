// Partner monetisation · P5c.1 §9: the AzamPay provider path for EVERY partner invoice category, end to end through the real
// routes, the existing P4/P4b/P4c engines and lifecycle jobs: subscription activation, renewal and upgrade; recurring add-on
// activation and renewal; one-time add-on; prepaid usage pack; usage-based charges; professional services; approved debit
// adjustment; consolidated invoices; invoices partly settled by existing credit; and paid-but-not-applied recovery across
// products. MOCKED AzamPay (local fake + spec-signed callbacks, as in partner-provider-payments.specs.mjs); CI database only.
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
const { partnerPlanService, partnerProviderPaymentService: pay, partnerBillingService: billing, partnerBillingLifecycle: lifecycle, partnerUsageService: usage } = S;
const { callbackSignedText } = await import('../src/integrations/payments/azampay.mjs');
const { createPartnerUsageService } = await import('../src/services/partner-usage-service.mjs');
const { periodEnd } = await import('../src/shared/partner-billing.mjs');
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
const PRODUCT_FLAGS = ['PARTNER_ADDONS', 'PARTNER_USAGE', 'PARTNER_USAGE_SYNTHETIC', 'PARTNER_BILLING_JOBS'];
const ALL = [...BASE_FLAGS, ...P5C_FLAGS, ATTESTED, ...PRODUCT_FLAGS, 'PARTNER_PLANS_ENFORCE', 'AZAMPAY_SANDBOX_UNSIGNED_CALLBACKS'];
const C = '/admin/partner-commercial'; const B = '/admin/partner-billing'; const PV = '/admin/partner-billing/provider';
const made = { users: [], plans: [], pays: [], addOns: [], meters: [] };
const DAY = 86_400_000; const X = '/admin/partner-addons'; const U = '/admin/partner-usage';
const A = {}; let PLAN; let PLAN_HI; let server; let base;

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
async function pricedPlan(partnerType, prices, rank = 20) {
  const created = ok(await api('POST', `${C}/plans`, A.cfgMaker, { partnerType, key: `p5c_${tag()}`, name: `P5C ${partnerType} r${rank}`, rank }), 201);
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
  for (const f of [...BASE_FLAGS, ...P5C_FLAGS, ATTESTED, ...PRODUCT_FLAGS, ...extra]) process.env[f] = '1';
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
  PLAN_HI = await pricedPlan('trainer', { monthly: 35000 }, 30);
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
  const meters = made.meters;
  await db('PartnerUsageDraftCorrection').whereIn('invoiceId', invoicesOf).del();
  await db('PartnerUsageDraftHold').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageAlert').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageCorrectionCredit').whereIn('invoiceId', invoicesOf).del();
  await db('PartnerUsageLateReview').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageDispute').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageException').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('meterId', meters)).del();
  await db('PartnerUsageRating').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageAllocation').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageReservation').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsagePackEvent').whereIn('packId', db('PartnerUsagePack').whereIn('billingAccountId', accounts).select('id')).del();
  await db('PartnerUsagePack').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageBudget').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageOverageAuthorization').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageAllowance').whereIn('meterId', meters).del();
  await db('PartnerUsageEvent').whereIn('billingAccountId', accounts).whereNotNull('correctsEventId').del();
  await db('PartnerUsageEvent').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsagePeriod').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageRateVersion').whereIn('meterId', meters).del();
  await db('PartnerUsageMeterVersion').whereIn('meterId', meters).del();
  await db('PartnerUsageMeter').whereIn('id', meters).del();
  const addOns = [...made.addOns, ...await db('PartnerAddOn').where('key', 'like', 'p5c.%').pluck('id')];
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
  await db('PartnerFeature').where({ key: 'trainer.p5c_prod_slots' }).del();
  await db('PartnerPlanPrice').whereIn('requestedBy', staff).del();
  await db('PartnerSubscriptionEvent').where(b => b.whereIn('actor', staff).orWhereIn('approver', staff).orWhereIn('requestId', comReq)).del();
  await db('PartnerCommercialArrangement').whereIn('requestedBy', staff).del();
  await db('PartnerEntitlementOverride').whereIn('billingAccountId', accounts).del();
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

// ── Helpers for the product matrix ─────────────────────────────────────────
const sub = (p) => ({ subjectType: 'trainer', subjectId: p.id });
const run = (at, { subscriptionIds = [], addOnInstanceIds = [] } = {}) => lifecycle.runLifecycle({ at, subscriptionIds, addOnInstanceIds });
const inst = id => db('PartnerAddOnInstance').where({ id }).first();
async function trainerAccount() {
  const id = await user('trainer');
  ok(await api('POST', `${B}/accounts/tax-jurisdiction`, A.billing, { subjectType: 'trainer', subjectId: id, jurisdiction: 'TZ-P5C' }));
  const accountId = (await db('PartnerBillingAccount').where({ subjectType: 'trainer', subjectId: id }).first()).id;
  return { id, accountId, claims: { sub: id, userType: 'trainer' } };
}
async function addOn(body, prices, family = 'capacity') {
  const a = ok(await api('POST', `${X}/catalogue`, A.cfgMaker, { key: `p5c.${tag()}`, name: `P5C prod ${tag()}`, family, partnerTypes: ['trainer'] }), 201).addOn;
  made.addOns.push(a.id);
  const v = ok(await api('POST', `${X}/catalogue/${a.id}/versions`, A.cfgMaker, body), 201).version;
  await approved('addon_version_publish', { versionId: v.id }, { config: true });
  for (const [billingPeriod, priceTzs] of Object.entries(prices)) await approved('addon_price_set', { addOnVersionId: v.id, billingPeriod, priceTzs }, { config: true });
  return { addOnId: a.id, versionId: v.id };
}
const order = (p, versionId, extra = {}) => api('POST', `${X}/orders`, A.billing, { ...sub(p), addOnVersionId: versionId, ...extra });
const issue = async invoiceId => ok(await api('POST', `${B}/invoices/${invoiceId}/issue`, A.billing)).invoice;
/** Draft the account's pending charges into one invoice and issue it. */
const draftAndIssue = async p => issue(ok(await api('POST', `${B}/invoices`, A.billing, { billingAccountId: p.accountId }), 201).invoice.id);
/**
 * The whole provider path for one issued invoice: the owner checks out (server amount = whole balance), AzamPay's signed success
 * arrives (twice: a repeat changes nothing), and the money is allocated once. Returns the attempt row.
 */
async function payByProvider(p, invoice, { expect = 'allocated' } = {}) {
  const r = ok(await checkout({ claims: p.claims, invoice }), 201);
  const bal = n(invoice.totalTzs) - n(invoice.paidTzs) - n(invoice.creditedTzs);
  assert.equal(r.attempt.amountTzs, bal, 'the server sets the amount: the whole balance');
  ok(await cb(r.attempt.reference, { amount: bal }));
  const a = await attemptRow(r.attempt.id);
  ok(await cb(r.attempt.reference, { amount: bal, transid: a.providerTransactionId }));
  const after = await attemptRow(r.attempt.id);
  assert.equal(after.status, expect, JSON.stringify({ status: after.status, error: after.lastAllocationError }));
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: after.noticeId })).length, 1, 'allocated once');
  assert.equal((await db('PaymentRequest').where({ partnerNoticeId: after.noticeId })).length, 1);
  assert.equal((await db('PaymentRequest').where({ partnerNoticeId: after.noticeId }).first()).provider, 'azampay');
  return after;
}
async function books(p) {
  const f = ok(await api('GET', `${PV}/summary?billingAccountId=${p.accountId}`, A.view));
  assert.equal(f.booksBalanced, true, JSON.stringify(f));
  return f;
}
async function meter() {
  const k = `spec.p5c_${tag()}`;
  const m = ok(await api('POST', `${U}/meters`, A.cfgMaker, { key: k, name: `P5C meter ${k}`, partnerTypes: ['trainer'], unit: 'unit', sourceSystem: 'spec', sourceEventType: 'unit_used' }), 201).meter;
  made.meters.push(m.id);
  const v = ok(await api('POST', `${U}/meters/${m.id}/versions`, A.cfgMaker, { implementationStatus: 'implemented', billable: true, quantityPrecision: 0, completionRule: 'completed', reconciliationPolicy: 'internal_record' }), 201).version;
  await approved('usage_meter_version_publish', { versionId: v.id }, { config: true });
  return { ...m, versionId: v.id };
}
const record = (p, m, sourceEventId, extra = {}) => db.transaction(trx => usage.recordEvent(trx, { meterKey: m.key, sourceSystem: 'spec', sourceEventId, ...sub(p), actor: 'spec', ...extra }));

/** A spec-only capability the default plan does not already give in full (removed after the run). */
async function slots() {
  if (await db('PartnerFeature').where({ key: 'trainer.p5c_prod_slots' }).first()) return;
  await db('PartnerFeature').insert({ key: 'trainer.p5c_prod_slots', partnerTypes: ['trainer'], category: 'spec', nameEn: 'Spec P5c.1 slots', availability: 'implemented', status: 'active',
    entitlementType: 'limit', limitKind: 'stock', defaultAccess: 'excluded', defaultLimit: 3 });
  partnerPlanService.invalidate();
}

// ── Subscriptions ───────────────────────────────────────────────────────────
test('subscription activation and renewal paid through AzamPay: activated once, renewed once, the period added to the end', async () => {
  const p = await partnerWithInvoice();
  await payByProvider(p, p.invoice);
  const s0 = await db('PartnerSubscription').where({ id: p.subscription.id }).first();
  assert.equal(s0.status, 'active');
  const end = new Date(s0.currentPeriodEnd);
  await run(new Date(end.getTime() - 5 * DAY), { subscriptionIds: [p.subscription.id] });
  const renewal = await db('PartnerInvoice').where({ subscriptionId: p.subscription.id }).whereNot({ id: p.invoice.id }).first();
  assert.equal(renewal.status, 'issued');
  await payByProvider(p, renewal);
  const s1 = await db('PartnerSubscription').where({ id: p.subscription.id }).first();
  assert.deepEqual([s1.status, new Date(s1.currentPeriodStart).toISOString(), new Date(s1.currentPeriodEnd).toISOString()],
    ['active', new Date(s0.currentPeriodStart).toISOString(), periodEnd(end, 'monthly', s0.anchorDay).toISOString()]);
  assert.equal((await db('PartnerBillingEvent').where({ kind: 'subscription_renewed', refId: p.subscription.id })).length, 1);
  assert.equal((await db('PartnerBillingEvent').where({ kind: 'subscription_activated', refId: p.subscription.id })).length, 1);
  await books(p);
});

test('subscription upgrade paid through AzamPay: nothing changes before the money is verified; then the old plan is replaced once', async () => {
  const p = await partnerWithInvoice();
  await payByProvider(p, p.invoice);
  const up = ok(await api('POST', `${B}/subscriptions`, A.billing, { ...sub(p), planVersionId: PLAN_HI.versionId, billingPeriod: 'monthly' }), 201);
  assert.equal(up.subscription.status, 'payment_pending'); assert.equal(up.subscription.replacesSubscriptionId, p.subscription.id);
  const inv = await issue(up.invoice.id);
  const r = ok(await checkout({ claims: p.claims, invoice: inv }), 201);
  assert.equal((await db('PartnerSubscription').where({ id: p.subscription.id }).first()).status, 'active', 'unchanged while the push is out');
  ok(await cb(r.attempt.reference, { amount: n(inv.totalTzs) }));
  assert.equal((await attemptRow(r.attempt.id)).status, 'allocated');
  const [oldS, newS] = await Promise.all([db('PartnerSubscription').where({ id: p.subscription.id }).first(), db('PartnerSubscription').where({ id: up.subscription.id }).first()]);
  assert.deepEqual([oldS.status, oldS.endReason, newS.status], ['cancelled', 'replaced', 'active']);
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.resolve('trainer', p.id)).plan.versionId ?? (await db('PartnerSubscription').where({ id: up.subscription.id }).first()).planVersionId, PLAN_HI.versionId);
  await books(p);
});

// ── Add-ons and packs ───────────────────────────────────────────────────────
test('recurring add-on activation and renewal through AzamPay, without any subscription: started once, renewed once', async () => {
  await slots();
  const a = await addOn({ kind: 'additive_capacity', grants: { limits: { 'trainer.p5c_prod_slots': 10 } }, mergeMethod: 'add', billingModel: 'recurring', billingPeriod: 'monthly', maxQuantity: 5 }, { monthly: 4000 });
  const p = await trainerAccount();
  const o = ok(await order(p, a.versionId, { quantity: 2 }), 201);
  await payByProvider(p, await issue(o.invoice.id));
  const i0 = await inst(o.addOn.id);
  assert.equal(i0.status, 'active');
  assert.equal((await db('PartnerAddOnEvent').where({ kind: 'addon_activated', refId: i0.id })).length, 1);
  const end = new Date(i0.currentPeriodEnd);
  await run(new Date(end.getTime() - 5 * DAY), { addOnInstanceIds: [i0.id] });
  const charge = await db('PartnerCharge').where({ addOnInstanceId: i0.id, sourceType: 'addon_recurring' }).whereNot({ sourceKey: `addon:${i0.id}:activation` }).first();
  const renewal = await db('PartnerInvoice').where({ id: charge.invoiceId }).first();
  assert.equal(renewal.status, 'issued');
  await payByProvider(p, renewal);
  const i1 = await inst(i0.id);
  assert.equal(new Date(i1.currentPeriodEnd).toISOString(), periodEnd(end, 'monthly', i0.anchorDay).toISOString());
  assert.equal((await db('PartnerAddOnEvent').where({ kind: 'addon_renewed', refId: i0.id })).length, 1);
  assert.equal((await db('PartnerSubscription').where({ billingAccountId: p.accountId })).length, 0);
  await books(p);
});

test('one-time add-on (fixed pack) through AzamPay: starts once for its days, never renewed', async () => {
  await slots();
  const pk = await addOn({ kind: 'fixed_pack', grants: { limits: { 'trainer.p5c_prod_slots': 20 } }, billingModel: 'one_time', durationDays: 30, maxQuantity: 3 }, { one_time: 10000 });
  const p = await trainerAccount();
  const o = ok(await order(p, pk.versionId), 201);
  await payByProvider(p, await issue(o.invoice.id));
  const i = await inst(o.addOn.id);
  assert.equal(i.status, 'active');
  assert.equal(Math.round((new Date(i.currentPeriodEnd) - new Date(i.currentPeriodStart)) / DAY), 30);
  assert.equal((await db('PartnerAddOnEvent').where({ kind: 'addon_activated', refId: i.id })).length, 1);
  assert.equal((await db('PartnerCharge').where({ addOnInstanceId: i.id })).length, 1);
  await books(p);
});

test('prepaid usage pack through AzamPay: the balance exists only after the verified payment, once', async () => {
  const m = await meter();
  const pk = await addOn({ kind: 'consumption_pack', grants: { meters: { [m.key]: 500 } }, mergeMethod: 'none', billingModel: 'one_time', durationDays: 30, maxQuantity: 3 }, { one_time: 15000 }, 'engagement');
  const p = await trainerAccount();
  const o = ok(await order(p, pk.versionId), 201);
  const inv = await issue(o.invoice.id);
  assert.equal(await db('PartnerUsagePack').where({ billingAccountId: p.accountId }).first(), undefined, 'no balance before payment');
  await payByProvider(p, inv);
  const packs = await db('PartnerUsagePack').where({ billingAccountId: p.accountId });
  assert.equal(packs.length, 1); assert.equal(Number(packs[0].purchasedQty), 500);
  await books(p);
});

// ── Usage, services, adjustments ────────────────────────────────────────────
test('usage-based charges through AzamPay: the closed period\'s usage charge is paid once and its ratings stay invoiced', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 35 }, { config: true });
  // The plan includes 10 units a month; the rest is authorised overage at TZS 35 a unit.
  await approved('usage_allowance_set', { meterId: m.id, sourceType: 'plan_version', sourceId: PLAN.versionId, quantity: 10, period: 'usage_period' }, { config: true });
  const p = await partnerWithInvoice();
  await payByProvider(p, p.invoice);
  partnerPlanService.invalidate();
  await approved('usage_overage_authorize', { billingAccountId: p.accountId, capTzs: 100_000, meterId: m.id, expiresAt: new Date(Date.now() + 30 * DAY).toISOString(), partnerReference: 'Signed letter P5C-1' });
  const e1 = await record(p, m, `u-${tag()}`, { quantity: 40 });
  const later = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, now: () => new Date(Date.now() + 40 * DAY) });
  const closed = await later.closePeriod({ periodId: e1.event.periodId, actor: A.billing.sub });
  assert.equal(closed.status, 200, JSON.stringify(closed));
  const charge = await db('PartnerCharge').where({ billingAccountId: p.accountId, sourceType: 'usage' }).first();
  assert.equal(Number(charge.netTzs), 1050, '30 units of overage at 35');
  const inv = await issue(charge.invoiceId);
  await payByProvider(p, inv);
  assert.equal((await invoiceRow(inv.id)).status, 'paid');
  assert.equal((await db('PartnerUsageRating').where({ eventId: e1.event.id }).first()).status, 'invoiced');
  await books(p);
});

test('professional services and an approved debit adjustment through AzamPay, each on its own invoice and together on one consolidated invoice', async () => {
  const p = await trainerAccount();
  await approved('one_time_charge', { ...sub(p), description: 'TEST onboarding service', unitPriceTzs: 20000 });
  const svc = await draftAndIssue(p);
  assert.equal(n(svc.totalTzs), 23600);
  await payByProvider(p, svc);
  const asked = ok(await api('POST', `${B}/requests`, A.adjMaker, { kind: 'debit_adjustment', payload: { ...sub(p), description: 'TEST under-billed service', amountTzs: 10000 }, reason: 'Spec P5c.1 debit adjustment' }), 201).request;
  assert.equal((await api('POST', `${B}/requests/${asked.id}/decide`, A.adjMaker, { decision: 'approve' })).status, 403, 'two people');
  ok(await api('POST', `${B}/requests/${asked.id}/decide`, A.adjApprover, { decision: 'approve' }));
  const debit = await draftAndIssue(p);
  await payByProvider(p, debit);
  // Consolidated: a service and an adjustment on ONE invoice, ONE provider payment.
  await approved('one_time_charge', { ...sub(p), description: 'TEST second service', unitPriceTzs: 5000 });
  await approved('debit_adjustment', { ...sub(p), description: 'TEST second adjustment', amountTzs: 3000 });
  const both = await draftAndIssue(p);
  assert.equal((await db('PartnerInvoiceLine').where({ invoiceId: both.id })).length, 2);
  await payByProvider(p, both);
  const f = await books(p);
  assert.equal(f.verifiedCount, 3); assert.equal(f.allocatedToInvoicesTzs, f.verifiedTzs); assert.equal(f.creditedTzs, 0);
});

test('an invoice partly settled by existing account credit: AzamPay is asked only for the rest, and the books balance', async () => {
  const p = await partnerWithInvoice();
  // Credit from an earlier overpayment confirmed by two people (amount not attested in this run).
  delete process.env[ATTESTED];
  const r = ok(await checkout(p), 201);
  ok(await cb(r.attempt.reference, { amount: 20000 }));
  const c = await db('PartnerProviderCase').where({ attemptId: r.attempt.id, status: 'open' }).first();
  const req = ok(await api('POST', `${PV}/cases/${c.id}/resolve`, A.reconciler, { resolution: 'allocate', amountTzs: 20000, evidenceRef: 'AzamPay portal: TZS 20,000', reason: 'Spec P5c.1 overpayment' }), 201);
  ok(await api('POST', `${B}/requests/${req.request.id}/decide`, A.adjApprover, { decision: 'approve' }));
  on();
  assert.equal(await billing.internals.creditBalance(p.accountId), 2300);
  await approved('one_time_charge', { ...sub(p), description: 'TEST extra', unitPriceTzs: 10000 });
  const inv2 = await draftAndIssue(p);
  ok(await api('POST', `${B}/invoices/${inv2.id}/apply-credit`, A.billing, { amountTzs: 2300 }));
  const partly = await invoiceRow(inv2.id);
  assert.equal(n(partly.totalTzs) - n(partly.paidTzs) - n(partly.creditedTzs), 9500);
  const a = await payByProvider(p, partly);
  assert.equal(n(a.amountTzs), 9500);
  assert.equal((await invoiceRow(inv2.id)).status, 'paid');
  assert.equal(await billing.internals.creditBalance(p.accountId), 0);
  const f = await books(p);
  assert.equal(f.verifiedTzs, 29500); assert.equal(f.creditedTzs, 2300, 'credit created once (then spent through P4, not as revenue)');
});

// ── The shipped default: amount not attested (P5c.1 §3) ─────────────────────
/** Pay through AzamPay with the default (held) path: the signed success opens a case; nothing starts until two people confirm. */
async function payHeld(p, invoice, before) {
  const r = ok(await checkout({ claims: p.claims, invoice }), 201);
  const bal = n(invoice.totalTzs) - n(invoice.paidTzs) - n(invoice.creditedTzs);
  ok(await cb(r.attempt.reference, { amount: bal }));
  const held = await attemptRow(r.attempt.id);
  assert.equal(held.status, 'reconciliation_required'); assert.equal(held.noticeId, null);
  await before();
  const c = await db('PartnerProviderCase').where({ attemptId: r.attempt.id, status: 'open' }).first();
  assert.equal(c.kind, 'amount_not_attested');
  await resolveCase(c.id, { resolution: 'allocate', amountTzs: bal, evidenceRef: 'AzamPay portal: exact amount, TZS' });
  const after = await attemptRow(r.attempt.id);
  assert.equal(after.status, 'allocated');
  assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: after.noticeId })).length, 1, 'allocated once');
  assert.equal((await db('PaymentRequest').where({ partnerNoticeId: after.noticeId }).first()).provider, 'azampay');
  return after;
}

test('default path (amount not attested): subscription, recurring add-on and usage pack start only after two people confirm the held AzamPay payment, once', async () => {
  onHeld();
  // Subscription activation.
  const p = await partnerWithInvoice();
  await payHeld(p, p.invoice, async () => {
    assert.notEqual((await db('PartnerSubscription').where({ id: p.subscription.id }).first()).status, 'active', 'not active while held');
  });
  assert.equal((await db('PartnerSubscription').where({ id: p.subscription.id }).first()).status, 'active');
  assert.equal((await db('PartnerBillingEvent').where({ kind: 'subscription_activated', refId: p.subscription.id })).length, 1);
  // Recurring add-on.
  await slots();
  const a = await addOn({ kind: 'additive_capacity', grants: { limits: { 'trainer.p5c_prod_slots': 10 } }, mergeMethod: 'add', billingModel: 'recurring', billingPeriod: 'monthly', maxQuantity: 5 }, { monthly: 4000 });
  const t = await trainerAccount();
  const o = ok(await order(t, a.versionId), 201);
  await payHeld(t, await issue(o.invoice.id), async () => {
    assert.notEqual((await inst(o.addOn.id))?.status, 'active', 'add-on not started while held');
  });
  assert.equal((await inst(o.addOn.id)).status, 'active');
  // Prepaid usage pack.
  const m = await meter();
  const pk = await addOn({ kind: 'consumption_pack', grants: { meters: { [m.key]: 500 } }, mergeMethod: 'none', billingModel: 'one_time', durationDays: 30, maxQuantity: 3 }, { one_time: 15000 }, 'engagement');
  const u = await trainerAccount();
  const o2 = ok(await order(u, pk.versionId), 201);
  await payHeld(u, await issue(o2.invoice.id), async () => {
    assert.equal(await db('PartnerUsagePack').where({ billingAccountId: u.accountId }).first(), undefined, 'no balance while held');
  });
  assert.equal((await db('PartnerUsagePack').where({ billingAccountId: u.accountId })).length, 1);
  for (const x of [p, t, u]) {
    const f = await books(x);
    assert.equal(f.automatedVerifiedTzs, 0); assert.equal(f.twoPersonVerifiedTzs, f.verifiedTzs);
  }
});

test('P6 F-5 default path (amount not attested) for every other category: upgrade, one-time pack, usage charges, a service, a debit adjustment and a consolidated invoice each wait for two people, then apply once', async () => {
  // Upgrade: the old plan keeps running while the money is held.
  on();
  const p = await partnerWithInvoice();
  await payByProvider(p, p.invoice);
  onHeld();
  const up = ok(await api('POST', `${B}/subscriptions`, A.billing, { ...sub(p), planVersionId: PLAN_HI.versionId, billingPeriod: 'monthly' }), 201);
  await payHeld(p, await issue(up.invoice.id), async () => {
    assert.equal((await db('PartnerSubscription').where({ id: p.subscription.id }).first()).status, 'active', 'old plan unchanged while held');
    assert.equal((await db('PartnerSubscription').where({ id: up.subscription.id }).first()).status, 'payment_pending');
  });
  assert.deepEqual([(await db('PartnerSubscription').where({ id: p.subscription.id }).first()).status, (await db('PartnerSubscription').where({ id: up.subscription.id }).first()).status], ['cancelled', 'active']);
  // One-time (fixed) pack.
  await slots();
  const pk = await addOn({ kind: 'fixed_pack', grants: { limits: { 'trainer.p5c_prod_slots': 20 } }, billingModel: 'one_time', durationDays: 30, maxQuantity: 3 }, { one_time: 10000 });
  const t = await trainerAccount();
  const o = ok(await order(t, pk.versionId), 201);
  await payHeld(t, await issue(o.invoice.id), async () => {
    assert.notEqual((await inst(o.addOn.id))?.status, 'active', 'pack not started while held');
  });
  assert.equal((await inst(o.addOn.id)).status, 'active');
  assert.equal((await db('PartnerAddOnEvent').where({ kind: 'addon_activated', refId: o.addOn.id })).length, 1);
  // Usage charges for a closed period.
  on();
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 35 }, { config: true });
  await approved('usage_allowance_set', { meterId: m.id, sourceType: 'plan_version', sourceId: PLAN.versionId, quantity: 10, period: 'usage_period' }, { config: true });
  const u = await partnerWithInvoice();
  await payByProvider(u, u.invoice);
  partnerPlanService.invalidate();
  await approved('usage_overage_authorize', { billingAccountId: u.accountId, capTzs: 100_000, meterId: m.id, expiresAt: new Date(Date.now() + 30 * DAY).toISOString(), partnerReference: 'Signed letter P6 F-5' });
  const e1 = await record(u, m, `u-${tag()}`, { quantity: 40 });
  const later = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, now: () => new Date(Date.now() + 40 * DAY) });
  assert.equal((await later.closePeriod({ periodId: e1.event.periodId, actor: A.billing.sub })).status, 200);
  const charge = await db('PartnerCharge').where({ billingAccountId: u.accountId, sourceType: 'usage' }).first();
  onHeld();
  const usageInv = await issue(charge.invoiceId);
  await payHeld(u, usageInv, async () => {
    assert.equal((await invoiceRow(usageInv.id)).status, 'issued', 'usage invoice unpaid while held');
  });
  assert.equal((await invoiceRow(usageInv.id)).status, 'paid');
  assert.equal((await db('PartnerUsageRating').where({ eventId: e1.event.id }).first()).status, 'invoiced');
  // A professional service, a debit adjustment, and both together on one consolidated invoice.
  const s = await trainerAccount();
  await approved('one_time_charge', { ...sub(s), description: 'TEST onboarding service', unitPriceTzs: 20000 });
  const svc = await draftAndIssue(s);
  await payHeld(s, svc, async () => { assert.equal((await invoiceRow(svc.id)).status, 'issued'); });
  await approved('debit_adjustment', { ...sub(s), description: 'TEST under-billed service', amountTzs: 10000 });
  const debit = await draftAndIssue(s);
  await payHeld(s, debit, async () => { assert.equal((await invoiceRow(debit.id)).status, 'issued'); });
  await approved('one_time_charge', { ...sub(s), description: 'TEST second service', unitPriceTzs: 5000 });
  await approved('debit_adjustment', { ...sub(s), description: 'TEST second adjustment', amountTzs: 3000 });
  const both = await draftAndIssue(s);
  assert.equal((await db('PartnerInvoiceLine').where({ invoiceId: both.id })).length, 2);
  await payHeld(s, both, async () => { assert.equal((await invoiceRow(both.id)).status, 'issued'); });
  for (const id of [svc.id, debit.id, both.id]) assert.equal((await invoiceRow(id)).status, 'paid');
  for (const x of [t, s]) {
    const f = await books(x);
    assert.equal(f.automatedVerifiedTzs, 0); assert.equal(f.twoPersonVerifiedTzs, f.verifiedTzs);
  }
  await books(p); await books(u);
});

// ── Paid but not applied, across products ───────────────────────────────────
test('paid but not applied across products: money kept and reported for a subscription, a recurring add-on and a usage pack; finished once through P4', async () => {
  const m = await meter();
  const pk = await addOn({ kind: 'consumption_pack', grants: { meters: { [m.key]: 100 } }, mergeMethod: 'none', billingModel: 'one_time', durationDays: 30, maxQuantity: 3 }, { one_time: 5000 }, 'engagement');
  await slots();
  const cap = await addOn({ kind: 'additive_capacity', grants: { limits: { 'trainer.p5c_prod_slots': 5 } }, mergeMethod: 'add', billingModel: 'recurring', billingPeriod: 'monthly', maxQuantity: 5 }, { monthly: 3000 });
  const cases = [];
  { const p = await partnerWithInvoice(); cases.push({ p, invoice: p.invoice, table: 'PartnerSubscription', id: p.subscription.id }); }
  for (const v of [cap, pk]) {
    const p = await trainerAccount();
    const o = ok(await order(p, v.versionId), 201);
    cases.push({ p, invoice: await issue(o.invoice.id), table: 'PartnerAddOnInstance', id: o.addOn.id });
  }
  for (const k of cases) {
    const r = ok(await checkout({ claims: k.p.claims, invoice: k.invoice }), 201);
    const before = (await db(k.table).where({ id: k.id }).first()).status;
    await db(k.table).where({ id: k.id }).update({ status: 'cancelled' }); // something goes wrong before the money lands
    ok(await cb(r.attempt.reference, { amount: r.attempt.amountTzs }));
    const a = await attemptRow(r.attempt.id);
    assert.equal(a.status, 'paid_unapplied', k.table);
    assert.equal((await invoiceRow(k.invoice.id)).status, 'paid');
    assert.equal((await db('PartnerUnappliedCase').where({ noticeId: a.noticeId }).first()).status, 'open');
    assert.equal((await books(k.p)).paidNotAppliedTzs, n(r.attempt.amountTzs));
    await db(k.table).where({ id: k.id }).update({ status: before });
    assert.equal(ok(await api('POST', `${B}/invoices/${k.invoice.id}/retry-activation`, A.billing)).activation, 'done', k.table);
    await pay.reconcile({ force: true });
    const done = await attemptRow(r.attempt.id);
    assert.equal(done.status, 'allocated', k.table);
    assert.equal((await db('PartnerPaymentAllocation').where({ noticeId: done.noticeId })).length, 1, 'nothing applied twice');
    assert.equal((await db(k.table).where({ id: k.id }).first()).status, 'active', k.table);
    assert.equal((await books(k.p)).paidNotAppliedTzs, 0);
  }
  assert.equal((await db('PartnerUsagePack').where({ billingAccountId: cases[2].p.accountId })).length, 1, 'the pack balance exists once');
});
