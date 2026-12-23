// Partner monetisation · P6 Partner Commercial Centre (docs/partner-centre-api.md). TEST data on the isolated CI database only.
//
// Covers: switches (dormant by default; a client switch is never authority), owner vs staff vs another partner, the overview money
// strip (credit is never cash), entitlements with their origin, the plan catalogue from the server (simulation and unpriced plans
// are never sold), the pre-confirmation preview (writes nothing), every self-service lifecycle action through the existing engine
// (draft invoice until finance issues it; nothing before a verified payment), notices with safe fields only, the policy/terms
// read (legal texts are drafts), and billing enquiries (own records only; no financial effect; staff identities never shown).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const { db } = await import('../src/infra/knex-store.mjs');
const { sign } = await import('../src/auth/jwt.mjs');
const S = await import('../src/bootstrap/services.mjs');
const { partnerPlanService } = S;
const { PROPOSED_TEST_POLICY } = await import('../src/shared/partner-billing.mjs');
const { mountGuards, mountHttpRoutes } = await import('bfast-function/src/controllers/index.mjs');

assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'P6 specs run only with FITFLEX_USE_CI_DB=1');
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const tag = () => randomUUID().replace(/-/g, '').slice(0, 8);
const BASE_FLAGS = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS', 'PARTNER_BILLING_NOTIFICATIONS'];
const CENTRE = 'PARTNER_COMMERCIAL_CENTRE'; const SELF = 'PARTNER_SUBSCRIPTION_SELF_SERVICE';
const ALL = [...BASE_FLAGS, CENTRE, SELF, 'PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE', 'PARTNER_PLANS_ENFORCE'];
const C = '/admin/partner-commercial'; const B = '/admin/partner-billing'; const PC = '/partner/centre';
const made = { users: [], plans: [] };
const A = {}; let PLAN; let PLAN_GYM; let PLAN_LOW; let PLAN_FREEISH; let PLAN_UNPRICED; let server; let base;

async function user(userType, extra = {}) {
  const id = uid(userType.slice(0, 3));
  await db('User').insert({ id, userType, displayName: `P6 ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function api(method, url, claims, body) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed = text; try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
async function approved(kind, payload, { config = false } = {}) {
  const r = ok(await api('POST', `${B}/requests`, config ? A.cfgMaker : A.adjMaker, { kind, payload, reason: 'Spec P6 reason' }), 201);
  return ok(await api('POST', `${B}/requests/${r.request.id}/decide`, config ? A.cfgChecker : A.adjApprover, { decision: 'approve' })).request;
}
async function commercial(kind, payload) {
  const r = ok(await api('POST', `${C}/requests`, A.cfgMaker, { kind, payload, reason: 'Spec P6 commercial' }), 201);
  ok(await api('POST', `${C}/requests/${r.request.id}/decision`, A.cfgChecker, { decision: 'approve' }));
}
async function plan(partnerType, prices, rank, entitlements = { features: {}, limits: {} }) {
  const created = ok(await api('POST', `${C}/plans`, A.cfgMaker, { partnerType, key: `p6_${tag()}`, name: `P6 ${partnerType} ${rank}`, rank }), 201);
  made.plans.push(created.plan.id);
  const draft = ok(await api('POST', `${C}/plans/${created.plan.id}/versions`, A.cfgMaker, { priceTzs: 0, billingPeriod: null, entitlements }), 201);
  await commercial('plan_version_publish', { versionId: draft.version.id });
  for (const [billingPeriod, priceTzs] of Object.entries(prices)) await approved('plan_price_set', { planVersionId: draft.version.id, billingPeriod, priceTzs }, { config: true });
  return { versionId: draft.version.id, planId: created.plan.id };
}
/** A trainer (the billing owner) with the TEST tax jurisdiction, so prices carry the 18% TEST tax. */
async function trainer() {
  const id = await user('trainer');
  ok(await api('POST', `${B}/accounts/tax-jurisdiction`, A.billing, { subjectType: 'trainer', subjectId: id, jurisdiction: 'TZ-P6' }));
  const accountId = (await db('PartnerBillingAccount').where({ subjectType: 'trainer', subjectId: id }).first()).id;
  return { claims: { sub: id, userType: 'trainer' }, id, accountId };
}
function on(...extra) {
  for (const f of ALL) delete process.env[f];
  for (const f of [...BASE_FLAGS, CENTRE, SELF, ...extra]) process.env[f] = '1';
  partnerPlanService.invalidate();
}
const subRow = accountId => db('PartnerSubscription').where({ billingAccountId: accountId }).orderBy('createdAt', 'desc').first();

before(async () => {
  for (const f of ALL) delete process.env[f];
  const admin = async acl => { const id = await user('admin', { portalUser: true, aclPermissions: acl }); return { sub: id, userType: 'admin', portalUser: true, aclPermissions: acl }; };
  A.view = await admin(['partner_finance_view']);
  A.billing = await admin(['partner_billing']);
  A.adjMaker = await admin(['partner_finance_adjust']);
  A.adjApprover = await admin(['partner_finance_approve']);
  A.cfgMaker = await admin(['partner_commercial']);
  A.cfgChecker = await admin(['partner_commercial_approve']);
  A.other = await admin(['members']);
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
  await approved('tax_policy_publish', { jurisdiction: 'TZ-P6', treatment: 'standard', rateBps: 1800, pricesIncludeTax: false, level: 'line', rounding: 'half_up' }, { config: true });
  // TEST plans (not real prices): a paid plan, a lower plan, a zero-priced plan (no payment needed), and one never priced.
  PLAN = await plan('trainer', { monthly: 15000 }, 40, { features: { 'trainer.profile': true }, limits: { 'trainer.clients': 25 } });
  PLAN_LOW = await plan('trainer', { monthly: 0 }, 30, { features: { 'trainer.profile': true }, limits: { 'trainer.clients': 5 } });
  PLAN_FREEISH = await plan('trainer', { monthly: 0 }, 50, { features: { '*': true }, limits: { '*': -1 } });
  PLAN_UNPRICED = await plan('trainer', {}, 60);
  PLAN_GYM = await plan('gym', { monthly: 20000 }, 40);
});
beforeEach(() => on());

after(async () => {
  for (const f of ALL) delete process.env[f];
  const staff = made.users;
  const accounts = await db('PartnerBillingAccount').whereIn('subjectId', staff).pluck('id');
  const finReq = await db('PartnerFinancialRequest').where(b => b.whereIn('requestedBy', staff).orWhereIn('billingAccountId', accounts)).pluck('id');
  const comReq = await db('PartnerCommercialRequest').whereIn('requestedBy', staff).pluck('id');
  const invoicesOf = await db('PartnerInvoice').whereIn('billingAccountId', accounts).pluck('id');
  const enq = await db('PartnerBillingEnquiry').whereIn('billingAccountId', accounts).pluck('id');
  await db('PartnerBillingEnquiryMessage').whereIn('enquiryId', enq).del();
  await db('PartnerBillingEnquiry').whereIn('id', enq).del();
  await db('PartnerSubscriptionAgreement').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingNotification').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingEvent').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('actorId', staff).orWhereIn('refId', finReq)).del();
  await db('PartnerPaymentNotice').whereIn('billingAccountId', accounts).del();
  await db('PartnerInvoiceLine').whereIn('invoiceId', invoicesOf).del();
  await db('PartnerCharge').whereIn('billingAccountId', accounts).update({ invoiceId: null });
  await db('PartnerInvoice').whereIn('id', invoicesOf).del();
  await db('PartnerCharge').whereIn('billingAccountId', accounts).del();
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
  await db('AuditLog').whereIn('actor', staff).del();
  await db('User').whereIn('id', made.users).del();
  await new Promise(r => server.close(r));
  await db.destroy();
});

// ── Switches ────────────────────────────────────────────────────────────────
test('dormant by default: every centre route answers 404 feature_disabled while PARTNER_COMMERCIAL_CENTRE (or PARTNER_PLANS) is off; actions need self-service', async () => {
  const p = await trainer();
  for (const f of ALL) delete process.env[f];
  for (const [m, u] of [['GET', PC], ['GET', `${PC}/entitlements`], ['GET', `${PC}/plans`], ['POST', `${PC}/subscription/preview`], ['POST', `${PC}/subscription/subscribe`], ['GET', `${PC}/notifications`], ['GET', `${PC}/terms`], ['GET', `${PC}/enquiries`], ['POST', `${PC}/enquiries`], ['GET', `${B}/enquiries`]]) {
    const r = await api(m, u, u.startsWith('/admin') ? A.billing : p.claims, m === 'POST' ? {} : undefined);
    assert.equal(r.status, 404, `${m} ${u}`); assert.equal(r.body.error, 'feature_disabled');
  }
  process.env[CENTRE] = '1';
  assert.equal((await api('GET', PC, p.claims)).status, 404, 'the centre needs PARTNER_PLANS too');
  on(); delete process.env[SELF];
  ok(await api('GET', PC, p.claims));
  const r = await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'self_service_disabled');
  assert.equal(await subRow(p.accountId), undefined, 'nothing created while self-service is off');
  assert.equal((await api('GET', PC, null)).status, 401);
  assert.equal((await api('GET', PC, A.billing)).status, 403, 'not a partner');
});

// ── Who sees what ───────────────────────────────────────────────────────────
test('the billing owner sees everything for their own account; staff see only the plan and what it allows; prices, money, actions and enquiries are refused to staff', async () => {
  const vendorId = await user('vendor');
  const staffId = await user('vendor_staff', { vendorId });
  const owner = { sub: vendorId, userType: 'vendor' }; const staff = { sub: staffId, userType: 'vendor_staff' };
  const o = ok(await api('GET', PC, owner));
  assert.equal(o.viewer.role, 'billing_owner'); assert.equal(o.isDefaultPlan, true); assert.equal(o.restrictionsApplied, false);
  assert.equal(o.sections.subscriptionActions, true);
  const s = ok(await api('GET', PC, staff));
  assert.equal(s.viewer.role, 'staff'); assert.equal(s.plan.key, o.plan.key, 'staff inherit their vendor\'s plan');
  assert.equal(s.money, undefined); assert.equal(s.subscription, undefined); assert.deepEqual(Object.keys(s.sections), ['entitlements']);
  const se = ok(await api('GET', `${PC}/entitlements`, staff));
  assert.equal(se.viewer.role, 'staff'); assert.deepEqual(se.protectedTerms, []);
  for (const [m, u, b] of [['GET', `${PC}/plans`], ['POST', `${PC}/subscription/preview`, { action: 'cancel' }], ['POST', `${PC}/subscription/cancel`, { reason: 'staff tries' }], ['GET', `${PC}/notifications`], ['GET', `${PC}/enquiries`], ['POST', `${PC}/enquiries`, { category: 'account_credit', message: 'Staff asking about credit' }]]) {
    const r = await api(m, u, staff, b);
    assert.equal(r.status, 403, `${m} ${u} ${JSON.stringify(r.body)}`); assert.equal(r.body.error, 'acl_forbidden');
  }
  // A token for a role the account no longer has is refused.
  assert.equal((await api('GET', PC, { sub: staffId, userType: 'vendor' })).status, 403);
});

test('overview money strip: payable, open invoices, non-cash credit, under review; never another account', async () => {
  const p = await trainer();
  const q = await trainer();
  ok(await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'trainer', subjectId: p.id, planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  const inv = await db('PartnerInvoice').where({ billingAccountId: p.accountId }).first();
  ok(await api('POST', `${B}/invoices/${inv.id}/issue`, A.billing));
  const o = ok(await api('GET', PC, p.claims));
  assert.equal(o.money.payableNowTzs, 17700, '15,000 + 18% TEST tax');
  assert.equal(o.money.openInvoices, 1); assert.equal(o.money.creditIsCash, false); assert.equal(o.money.accountCreditTzs, 0);
  assert.equal(o.subscription.status, 'payment_pending'); assert.equal(o.subscription.invoice.status, 'issued'); assert.equal(o.subscription.invoice.id, inv.id);
  assert.equal(o.subscription.plan.versionId, PLAN.versionId);
  // A manual "I have paid" waiting for finance is under review.
  const paidRef = `P6REF${tag()}`;
  ok(await api('POST', `/partner/billing/invoices/${inv.id}/payment-notices`, p.claims, { amountTzs: 17700, method: 'mobile_money', reference: paidRef, paidOn: '2026-12-23' }), 201);
  const o2 = ok(await api('GET', PC, p.claims));
  assert.equal(o2.money.underReview.count, 1); assert.equal(o2.money.underReview.tzs, 17700);
  const other = ok(await api('GET', PC, q.claims));
  assert.equal(other.money.payableNowTzs, 0, 'another partner sees none of it'); assert.equal(other.subscription, null);
  assert.ok(o2.recentNotices.some(x => x.template === 'invoice_issued'));
  assert.ok(!JSON.stringify(o2).includes(A.billing.sub), 'no staff identity');
  // Security review H-1: the partner's invoice list and detail carry no staff ids, provider or finance-case identifiers.
  // (A provider-confirmed notice stores the provider transaction id as its reference; the reference never leaves.)
  await db('PartnerPaymentNotice').where({ invoiceId: inv.id }).update({ verifiedBy: A.billing.sub, verificationNote: 'request req_internal' });
  const list = ok(await api('GET', '/partner/billing/invoices', p.claims));
  const detail = ok(await api('GET', `/partner/billing/invoices/${inv.id}`, p.claims));
  assert.equal(detail.invoice.totalTzs, 17700); assert.equal(detail.lines.length, 1); assert.equal(detail.notices.length, 1);
  assert.equal(detail.notices[0].amountTzs, 17700); assert.equal(detail.notices[0].status, 'submitted');
  for (const body of [list, detail]) {
    const text = JSON.stringify(body);
    for (const hidden of [A.billing.sub, paidRef, 'req_internal', '"createdBy"', '"issuedBy"', '"chargeId"', '"verifiedBy"', '"decidedBy"', '"paymentRequestId"', '"billingAccountId"']) {
      assert.ok(!text.includes(hidden), `partner invoice response leaks ${hidden}`);
    }
  }
});

// ── Entitlements and catalogue ──────────────────────────────────────────────
test('entitlements: every capability with its status (included, unlimited, planned) and origin; the Free default gives everything built', async () => {
  const p = await trainer();
  const e = ok(await api('GET', `${PC}/entitlements`, p.claims));
  assert.equal(e.isDefaultPlan, true); assert.equal(e.restrictionsApplied, false);
  const by = k => e.features.find(f => f.key === k);
  assert.equal(by('trainer.profile').status, 'included'); assert.equal(by('trainer.profile').origin, 'plan');
  assert.equal(by('trainer.clients').status, 'unlimited'); assert.equal(by('trainer.clients').unlimited, true);
  assert.equal(by('trainer.client_insights').status, 'planned', 'a planned feature is never shown as available');
  for (const f of e.features) assert.deepEqual(Object.keys(f).filter(k => ['id', 'requestId', 'reason', 'title', 'cohortId', 'agreementRef'].includes(k)), [], 'no internal fields');
});

test('plan catalogue from the server: current plan, prices with TEST tax, the action each plan offers; simulation and unpriced plans are never sold', async () => {
  const p = await trainer();
  const c = ok(await api('GET', `${PC}/plans`, p.claims));
  assert.equal(c.proration, 'none'); assert.equal(c.trialAvailable, true); assert.deepEqual(c.testTax, { rateBps: 1800, pricesIncludeTax: false });
  const by = id => c.plans.find(x => x.versionId === id);
  assert.equal(c.plans.find(x => x.isDefault).action, 'current');
  assert.deepEqual(by(PLAN.versionId).prices, [{ billingPeriod: 'monthly', priceTzs: 15000, taxTzs: 2700, totalTzs: 17700 }]);
  assert.equal(by(PLAN.versionId).action, 'subscribe'); assert.equal(by(PLAN.versionId).sellable, true);
  assert.equal(by(PLAN.versionId).trialDays, 30);
  assert.equal(by(PLAN_UNPRICED.versionId).sellable, false); assert.equal(by(PLAN_UNPRICED.versionId).reason, 'not_priced'); assert.equal(by(PLAN_UNPRICED.versionId).action, 'none');
  assert.ok(!c.plans.some(x => /^sim_/.test(x.key)), 'simulation plans are not listed');
  const pf = by(PLAN.versionId).features;
  assert.equal(pf.find(f => f.key === 'trainer.clients').value, 25); assert.equal(pf.find(f => f.key === 'trainer.clients').status, 'limited');
  assert.equal(pf.find(f => f.key === 'trainer.schedule').status, 'not_included');
});

// ── Preview and self-service lifecycle ──────────────────────────────────────
test('preview discloses the change before confirming and writes nothing; a simulation or another type\'s plan is refused', async () => {
  const p = await trainer();
  const before = await db('PartnerSubscription').count({ c: '*' }).first();
  const pv = ok(await api('POST', `${PC}/subscription/preview`, p.claims, { action: 'subscribe', planVersionId: PLAN.versionId, billingPeriod: 'monthly' }));
  assert.equal(pv.createsObligation, false); assert.equal(pv.effective, 'after_verified_payment');
  assert.equal(pv.pricing.totalTzs, 17700); assert.equal(pv.pricing.taxTzs, 2700); assert.equal(pv.pricing.estimatedPayableTzs, 17700);
  assert.equal(pv.rules.proration, 'none'); assert.equal(pv.rules.benefitsBeforeVerifiedPayment, false);
  assert.ok(pv.changes.some(x => x.key === 'trainer.clients' && x.before === -1 && x.after === 25), 'the Free plan is unlimited: the change is shown');
  assert.equal(Number((await db('PartnerSubscription').count({ c: '*' }).first()).c), Number(before.c), 'nothing written');
  const sim = await db('PartnerPlan as p').join('PartnerPlanVersion as v', 'v.planId', 'p.id').where({ 'p.partnerType': 'trainer', 'p.purpose': 'simulation' }).first('v.id');
  const r = await api('POST', `${PC}/subscription/preview`, p.claims, { action: 'subscribe', planVersionId: sim.id });
  assert.ok([409].includes(r.status)); assert.ok(['simulation_plan', 'plan_version_not_approved'].includes(r.body.error));
  const gymPlan = await db('PartnerPlan as p').join('PartnerPlanVersion as v', 'v.planId', 'p.id').where({ 'p.partnerType': 'gym', 'p.isDefault': true }).first('v.id');
  assert.equal((await api('POST', `${PC}/subscription/preview`, p.claims, { action: 'subscribe', planVersionId: gymPlan.id })).status, 404);
  assert.equal((await api('POST', `${PC}/subscription/preview`, p.claims, { action: 'refund' })).status, 400);
  // No tax configuration on the account yet (FitFlex finance sets it): no estimate, and the preview says it cannot go ahead.
  const bare = await user('trainer');
  const pb = ok(await api('POST', `${PC}/subscription/preview`, { sub: bare, userType: 'trainer' }, { action: 'subscribe', planVersionId: PLAN.versionId, billingPeriod: 'monthly' }));
  assert.equal(pb.allowed, false); assert.equal(pb.effective, 'not_possible'); assert.equal(pb.reason, 'account_setup_needed'); assert.equal(pb.pricing, undefined);
});

test('subscribe by self-service: a request with a DRAFT invoice for finance to issue; nothing active, nothing payable; withdraw before issue; once issued it cannot be withdrawn', async () => {
  const p = await trainer();
  const s = ok(await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  assert.equal(s.subscription.status, 'payment_pending'); assert.equal(s.subscription.source, 'self'); assert.equal(s.awaiting, 'invoice_issue');
  assert.deepEqual(s.subscription.invoice, { id: null, status: 'awaiting_issue' });
  assert.equal(ok(await api('GET', '/partner/billing/invoices', p.claims)).invoices.length, 0, 'a draft is not shown or payable');
  assert.equal((await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' })).body.error, 'payment_already_pending');
  const ev = await db('PartnerBillingEvent').where({ kind: 'subscription_requested', refId: s.subscription.id }).first();
  assert.equal(ev.actorId ?? ev.actor, p.id, 'the partner is the recorded actor');
  ok(await api('POST', `${PC}/subscription/withdraw`, p.claims, {}));
  assert.equal((await subRow(p.accountId)).status, 'cancelled');
  assert.equal((await db('PartnerInvoice').where({ billingAccountId: p.accountId }).whereNot({ status: 'void' })).length, 0, 'the draft is gone');
  // Again, and this time finance issues the invoice: it is payable and cannot be withdrawn by the partner.
  ok(await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  const draft = await db('PartnerInvoice').where({ billingAccountId: p.accountId, status: 'draft' }).first();
  ok(await api('POST', `${B}/invoices/${draft.id}/issue`, A.billing));
  assert.equal((await api('POST', `${PC}/subscription/withdraw`, p.claims, {})).body.error, 'invoice_already_issued');
  assert.equal(ok(await api('GET', '/partner/billing/invoices', p.claims)).invoices.length, 1);
  assert.equal((await partnerPlanService.resolve('trainer', p.id)).isDefaultPlan, true, 'still on the default plan until a verified payment');
});

test('trial, downgrade at period end, clear, cancel at period end, resume: each through the existing lifecycle, with its rules', async () => {
  // Trial: once per account.
  const t = await trainer();
  const tr = ok(await api('POST', `${PC}/subscription/trial`, t.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  assert.equal(tr.subscription.status, 'trialing'); assert.equal(tr.subscription.source, 'self'); assert.ok(tr.subscription.trialEndsAt);
  assert.equal((await db('PartnerCharge').where({ billingAccountId: t.accountId })).length, 0, 'a trial charges nothing');
  ok(await api('POST', `${PC}/subscription/cancel`, t.claims, { reason: 'Trying the cancel path' }));
  assert.equal((await api('POST', `${PC}/subscription/trial`, t.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' })).body.error, 'trial_already_used');
  // A zero-priced plan activates at once (nothing to pay); then the lifecycle actions.
  const p = await trainer();
  const s = ok(await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN_FREEISH.versionId, billingPeriod: 'monthly' }), 201);
  assert.equal(s.subscription.status, 'active');
  assert.equal((await api('POST', `${PC}/subscription/schedule-change`, p.claims, { planVersionId: PLAN_FREEISH.versionId })).body.error, 'not_a_downgrade');
  const pd = ok(await api('POST', `${PC}/subscription/preview`, p.claims, { action: 'schedule_change', planVersionId: PLAN_LOW.versionId, billingPeriod: 'monthly' }));
  assert.equal(pd.effective, 'period_end'); assert.equal(pd.effectiveAt, s.subscription.currentPeriodEnd);
  const d = ok(await api('POST', `${PC}/subscription/schedule-change`, p.claims, { planVersionId: PLAN_LOW.versionId }));
  assert.equal(d.subscription.scheduledPlan.versionId, PLAN_LOW.versionId); assert.equal(d.subscription.displayState, 'scheduled_change');
  assert.equal((await subRow(p.accountId)).planVersionId, PLAN_FREEISH.versionId, 'nothing changes before the period end');
  ok(await api('POST', `${PC}/subscription/clear-scheduled-change`, p.claims, {}));
  assert.equal((await subRow(p.accountId)).pendingPlanVersionId, null);
  assert.equal((await api('POST', `${PC}/subscription/cancel`, p.claims, { reason: 'no' })).body.error, 'reason_required');
  const pc = ok(await api('POST', `${PC}/subscription/preview`, p.claims, { action: 'cancel' }));
  assert.equal(pc.effective, 'period_end'); assert.deepEqual(pc.afterwards, { plan: 'default', paidPeriodKept: true, refund: 'none' });
  const c = ok(await api('POST', `${PC}/subscription/cancel`, p.claims, { reason: 'Moving to another plan later' }));
  assert.equal(c.subscription.cancelAtPeriodEnd, true); assert.equal(c.subscription.status, 'active', 'kept until the period end');
  assert.equal((await api('POST', `${PC}/subscription/cancel`, p.claims, { reason: 'Moving to another plan later' })).body.error, 'already_scheduled');
  const r = ok(await api('POST', `${PC}/subscription/resume`, p.claims, {}));
  assert.equal(r.subscription.cancelAtPeriodEnd, false);
  assert.equal((await api('POST', `${PC}/subscription/resume`, p.claims, {})).body.error, 'nothing_to_resume');
  assert.equal((await api('POST', `${PC}/subscription/bogus`, p.claims, {})).status, 404);
});

// ── Notices, terms, enquiries ───────────────────────────────────────────────
test('notices show only safe fields (delivery off); terms are explanations and drafts, nothing to accept', async () => {
  const p = await trainer();
  ok(await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  const draft = await db('PartnerInvoice').where({ billingAccountId: p.accountId, status: 'draft' }).first();
  ok(await api('POST', `${B}/invoices/${draft.id}/issue`, A.billing));
  const n = ok(await api('GET', `${PC}/notifications`, p.claims));
  assert.equal(n.delivery, 'off');
  const issued = n.notifications.find(x => x.template === 'invoice_issued');
  assert.ok(issued); assert.deepEqual(Object.keys(issued.data), ['invoiceId']);
  const t = ok(await api('GET', `${PC}/terms`, p.claims));
  assert.equal(t.legalStatus, 'draft_pending_counsel'); assert.equal(t.acceptanceRequired, false);
  assert.equal(t.policy.trialDays, 30); assert.equal(t.policy.proration, 'none'); assert.equal(t.credit.cash, false); assert.equal(t.credit.withdrawable, false);
  assert.equal(t.documents.fiscalReceipts, 'not_issued');
});

test('enquiries: own records only, contextual references, FitFlex replies without staff names, close; no financial record changes', async () => {
  const p = await trainer();
  const q = await trainer();
  ok(await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'trainer', subjectId: p.id, planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  const inv = await db('PartnerInvoice').where({ billingAccountId: p.accountId }).first();
  ok(await api('POST', `${B}/invoices/${inv.id}/issue`, A.billing));
  const before = await db('PartnerInvoice').where({ id: inv.id }).first();
  assert.equal((await api('POST', `${PC}/enquiries`, p.claims, { category: 'refund_now', message: 'Please refund me right away' })).status, 400);
  assert.equal((await api('POST', `${PC}/enquiries`, p.claims, { category: 'invoice_discrepancy', message: 'short' })).status, 400);
  assert.equal((await api('POST', `${PC}/enquiries`, q.claims, { category: 'invoice_discrepancy', message: 'This invoice is not mine?', relatedType: 'invoice', relatedId: inv.id })).status, 404, 'another account\'s invoice reads as not found');
  const e = ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'invoice_discrepancy', message: 'The tax line looks different from what I expected.', relatedType: 'invoice', relatedId: inv.id }), 201).enquiry;
  assert.match(e.reference, /^ENQ-[A-Z0-9]{7}$/); assert.equal(e.status, 'open'); assert.equal(e.messages.length, 1);
  assert.equal((await api('GET', `${PC}/enquiries/${e.id}`, q.claims)).status, 404);
  assert.equal(ok(await api('GET', `${PC}/enquiries`, q.claims)).enquiries.length, 0);
  // FitFlex replies (partner_billing); a read-only finance viewer can read but not reply.
  assert.equal((await api('POST', `${B}/enquiries/${e.id}/reply`, A.view, { message: 'Looking into it' })).status, 403);
  assert.equal((await api('GET', `${B}/enquiries`, A.other)).status, 403);
  ok(await api('GET', `${B}/enquiries/${e.id}`, A.view));
  ok(await api('POST', `${B}/enquiries/${e.id}/reply`, A.billing, { message: 'The 18% line is the TEST tax configuration.' }));
  const mine = ok(await api('GET', `${PC}/enquiries/${e.id}`, p.claims)).enquiry;
  assert.equal(mine.status, 'answered'); assert.deepEqual(mine.messages.map(m => m.author), ['partner', 'fitflex']);
  assert.ok(!JSON.stringify(mine).includes(A.billing.sub), 'no staff identity');
  ok(await api('POST', `${PC}/enquiries/${e.id}/messages`, p.claims, { message: 'Thanks, understood.' }));
  ok(await api('POST', `${B}/enquiries/${e.id}/close`, A.billing));
  assert.equal((await api('POST', `${PC}/enquiries/${e.id}/messages`, p.claims, { message: 'One more thing' })).body.error, 'enquiry_closed');
  const after = await db('PartnerInvoice').where({ id: inv.id }).first();
  assert.deepEqual([after.status, after.totalTzs, after.paidTzs, after.creditedTzs], [before.status, before.totalTzs, before.paidTzs, before.creditedTzs], 'no financial effect');
  // At most five open at once.
  for (let i = 0; i < 5; i += 1) ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'account_credit', message: `Credit question number ${i}` }), 201);
  assert.equal((await api('POST', `${PC}/enquiries`, p.claims, { category: 'account_credit', message: 'Credit question number six' })).body.error, 'too_many_open_enquiries');
});

// ── Independent security review (P6 Instruction 4 §7) ───────────────────────
test('review M-3: no trial while a paid request waits for payment (it would leave a payment applied to nothing)', async () => {
  const p = await trainer();
  ok(await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  assert.equal(ok(await api('GET', `${PC}/plans`, p.claims)).trialAvailable, false);
  const t = await api('POST', `${PC}/subscription/trial`, p.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' });
  assert.equal(t.status, 409); assert.equal(t.body.error, 'payment_already_pending');
  assert.equal((await db('PartnerSubscription').where({ billingAccountId: p.accountId, status: 'trialing' })).length, 0);
});

test('review M-4: a gym co-owner whose gym is billed to another owner sees their own account but cannot start or change a plan', async () => {
  const gymId = uid('gym');
  const first = await user('gym_operator', { gymId, gymIds: [gymId], createdAt: new Date('2026-01-01T00:00:00Z') });
  const second = await user('gym_operator', { gymId, gymIds: [gymId], createdAt: new Date('2026-06-01T00:00:00Z') });
  const billed = { sub: first, userType: 'gym_operator' }; const co = { sub: second, userType: 'gym_operator' };
  assert.equal(await partnerPlanService.billingOwnerOfGym(gymId), first, 'the oldest owner is billed for the gym');
  const o = ok(await api('GET', PC, co));
  assert.equal(o.viewer.role, 'billing_owner'); assert.equal(o.viewer.gymBilledToAnotherOwner, true); assert.equal(o.sections.subscriptionActions, false);
  const pv = ok(await api('POST', `${PC}/subscription/preview`, co, { action: 'subscribe', planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' }));
  assert.equal(pv.allowed, false); assert.equal(pv.reason, 'billed_to_another_owner');
  const r = await api('POST', `${PC}/subscription/subscribe`, co, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'billed_to_another_owner');
  const b = ok(await api('GET', PC, billed));
  assert.equal(b.viewer.gymBilledToAnotherOwner, undefined); assert.equal(b.sections.subscriptionActions, true);
});

test('review L-1/L-2: staff see no commercial origin; enquiry follow-ups and plan requests are bounded; no account rows while billing is off', async () => {
  const vendorId = await user('vendor');
  const staffId = await user('vendor_staff', { vendorId });
  const se = ok(await api('GET', `${PC}/entitlements`, { sub: staffId, userType: 'vendor_staff' }));
  for (const f of se.features) {
    assert.ok(['plan', 'default', 'other'].includes(f.origin), `staff origin ${f.origin}`);
    assert.equal('endsAt' in f, false); assert.equal('protected' in f, false);
  }
  assert.equal(ok(await api('GET', PC, { sub: staffId, userType: 'vendor_staff' })).protectedBenefits, false);
  // Follow-ups: at most 3 partner messages in a row before FitFlex answers.
  const p = await trainer();
  const e = ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'subscription_change', message: 'Which plan suits a new trainer?' }), 201);
  ok(await api('POST', `${PC}/enquiries/${e.enquiry.id}/messages`, p.claims, { message: 'Also, monthly or yearly?' }));
  ok(await api('POST', `${PC}/enquiries/${e.enquiry.id}/messages`, p.claims, { message: 'Thank you.' }));
  const third = await api('POST', `${PC}/enquiries/${e.enquiry.id}/messages`, p.claims, { message: 'Hello again?' });
  assert.equal(third.status, 409); assert.equal(third.body.error, 'awaiting_fitflex_reply');
  ok(await api('POST', `${B}/enquiries/${e.enquiry.id}/reply`, A.billing, { message: 'FitFlex answers here.' }));
  ok(await api('POST', `${PC}/enquiries/${e.enquiry.id}/messages`, p.claims, { message: 'Thanks, understood.' }));
  // Plan requests: 10 a day per account, then 429 with Retry-After.
  const q = await trainer();
  for (let i = 0; i < 10; i += 1) {
    ok(await api('POST', `${PC}/subscription/subscribe`, q.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
    ok(await api('POST', `${PC}/subscription/withdraw`, q.claims, {}));
  }
  const limited = await api('POST', `${PC}/subscription/subscribe`, q.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' });
  assert.equal(limited.status, 429); assert.equal(limited.body.error, 'self_service_rate_limited'); assert.ok(limited.body.retryAfterSeconds > 0);
  // With PARTNER_BILLING off an enquiry does not create a billing account.
  const fresh = await user('trainer');
  delete process.env.PARTNER_BILLING; partnerPlanService.invalidate();
  try {
    const r = await api('POST', `${PC}/enquiries`, { sub: fresh, userType: 'trainer' }, { category: 'subscription_change', message: 'Is there a paid plan yet?' });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'billing_not_available');
    assert.equal(await db('PartnerBillingAccount').where({ subjectType: 'trainer', subjectId: fresh }).first(), undefined);
  } finally { process.env.PARTNER_BILLING = '1'; partnerPlanService.invalidate(); }
});

test('upgrade from a live plan: a request for the higher plan; the current plan stays until the verified payment; expired plans can be chosen again', async () => {
  const p = await trainer();
  ok(await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN_LOW.versionId, billingPeriod: 'monthly' }), 201);
  const live = await subRow(p.accountId);
  assert.equal(live.status, 'active');
  const cat = ok(await api('GET', `${PC}/plans`, p.claims));
  assert.equal(cat.plans.find(x => x.versionId === PLAN.versionId)?.action, 'subscribe', 'a higher plan is offered as an upgrade');
  const pv = ok(await api('POST', `${PC}/subscription/preview`, p.claims, { action: 'subscribe', planVersionId: PLAN.versionId, billingPeriod: 'monthly' }));
  assert.equal(pv.effective, 'after_verified_payment'); assert.equal(pv.pricing.totalTzs, 17700);
  const up = ok(await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  assert.equal(up.subscription.status, 'payment_pending');
  assert.equal((await db('PartnerSubscription').where({ id: live.id }).first()).status, 'active', 'the current plan is kept until the upgrade is paid');
  assert.equal((await db('PartnerSubscription').where({ id: up.subscription.id }).first()).replacesSubscriptionId, live.id);
  // Expired: nothing live, so plans are offered again and a new request can be made.
  const q = await trainer();
  ok(await api('POST', `${PC}/subscription/subscribe`, q.claims, { planVersionId: PLAN_LOW.versionId, billingPeriod: 'monthly' }), 201);
  await db('PartnerSubscription').where({ billingAccountId: q.accountId }).update({ status: 'expired', endReason: 'unpaid' });
  partnerPlanService.invalidate();
  const cq = ok(await api('GET', `${PC}/plans`, q.claims));
  assert.ok(cq.plans.some(x => x.action === 'subscribe'));
  ok(await api('POST', `${PC}/subscription/subscribe`, q.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
});
