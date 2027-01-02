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
const made = { users: [], plans: [], gyms: [] };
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
async function gym(extra = {}) {
  const id = uid('gym');
  await db('Gym').insert({ id, name: `P6.1 gym ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date(), ...extra });
  made.gyms.push(id);
  return id;
}
/** P6.1 §3: designate a gym's billing owner through the existing two-person request (the only way authority is given). */
async function designate(gymId, ownerUserId) {
  await commercial('billing_owner_set', { gymId, ownerUserId, commitmentsReviewed: true });
  // The TEST tax configuration for that owner's account (first assignment; a later call is a no-op for the spec).
  await api('POST', `${B}/accounts/tax-jurisdiction`, A.billing, { subjectType: 'gym_owner', subjectId: ownerUserId, jurisdiction: 'TZ-P6' });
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
  A.billingCfg = await admin(['partner_billing', 'partner_commercial']);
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
  if (await db.schema.hasTable('PartnerBillingSetup')) await db('PartnerBillingSetup').whereIn('billingAccountId', accounts).del();
  await db('PartnerGymBillingOwner').whereIn('gymId', made.gyms).del();
  await db('PartnerCommercialArrangement').whereIn('requestedBy', staff).del();
  await db('PartnerBillingAccount').whereIn('id', accounts).del();
  await db('PartnerPlanVersion').whereIn('planId', made.plans).del();
  await db('PartnerPlan').whereIn('id', made.plans).del();
  await db('AuditLog').whereIn('actor', staff).del();
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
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
  // At most five ordinary enquiries open at once (P6.1 §7: the same question about the same record is a duplicate).
  for (const category of ['usage_dispute', 'missing_benefit', 'account_credit', 'subscription_change', 'cancellation']) ok(await api('POST', `${PC}/enquiries`, p.claims, { category, message: `A question about ${category}` }), 201);
  const sixth = await api('POST', `${PC}/enquiries`, p.claims, { category: 'account_credit', message: 'Credit question about this invoice', relatedType: 'invoice', relatedId: inv.id });
  assert.equal(sixth.body.error, 'too_many_open_enquiries'); assert.equal(sixth.body.max, 5);
  // A payment problem is never stopped by the ordinary limit.
  ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'payment_not_confirmed', message: 'I paid this invoice yesterday.', relatedType: 'invoice', relatedId: inv.id }), 201);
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

test('review M-4 / P6.1 §3: a gym owner buys only when explicitly designated; a co-owner of a gym billed to another owner sees their own account but cannot start or change a plan', async () => {
  const gymId = await gym();
  const first = await user('gym_operator', { gymId, gymIds: [gymId], createdAt: new Date('2026-01-01T00:00:00Z') });
  const second = await user('gym_operator', { gymId, gymIds: [gymId], createdAt: new Date('2026-06-01T00:00:00Z') });
  const billed = { sub: first, userType: 'gym_operator' }; const co = { sub: second, userType: 'gym_operator' };
  assert.equal(await partnerPlanService.billingOwnerOfGym(gymId), first, 'the oldest owner is still whose plan the gym\'s staff read');
  // No designation: neither owner may buy; both keep their own account view.
  for (const who of [billed, co]) {
    const o = ok(await api('GET', PC, who));
    assert.equal(o.viewer.billingOwnerNotDesignated, true); assert.equal(o.sections.subscriptionActions, false);
    const r = await api('POST', `${PC}/subscription/subscribe`, who, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'billing_owner_not_designated');
  }
  await designate(gymId, first);
  const o = ok(await api('GET', PC, co));
  assert.equal(o.viewer.role, 'billing_owner'); assert.equal(o.viewer.gymBilledToAnotherOwner, true); assert.equal(o.sections.subscriptionActions, false);
  const pv = ok(await api('POST', `${PC}/subscription/preview`, co, { action: 'subscribe', planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' }));
  assert.equal(pv.allowed, false); assert.equal(pv.reason, 'billed_to_another_owner');
  const r = await api('POST', `${PC}/subscription/subscribe`, co, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'billed_to_another_owner');
  const b = ok(await api('GET', PC, billed));
  assert.equal(b.viewer.gymBilledToAnotherOwner, undefined); assert.equal(b.viewer.billingAuthority, 'designated'); assert.equal(b.sections.subscriptionActions, true);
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

// ── P6.1 §3: explicit billing ownership ─────────────────────────────────────
test('P6.1 §3: billing authority is explicit; payout ownership, age, co-ownership and staff never grant it; a change moves no subscription', async () => {
  const gymId = await gym();
  const payout = await user('gym_operator', { gymId, gymIds: [gymId], createdAt: new Date('2025-01-01T00:00:00Z') });
  const other = await user('gym_operator', { gymId, gymIds: [gymId], createdAt: new Date('2026-03-01T00:00:00Z') });
  const staffId = await user('gym_staff', { gymId, gymIds: [gymId], aclPermissions: ['checkins'] });
  await db('Gym').where({ id: gymId }).update({ payoutOwnerId: payout });
  const P = { sub: payout, userType: 'gym_operator' }; const O = { sub: other, userType: 'gym_operator' }; const S = { sub: staffId, userType: 'gym_staff' };
  // The payout owner (also the oldest) is not the billing owner until designated.
  assert.equal(ok(await api('GET', PC, P)).viewer.billingOwnerNotDesignated, true);
  assert.equal((await api('POST', `${PC}/subscription/subscribe`, P, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' })).body.error, 'billing_owner_not_designated');
  // Designate the OTHER owner: billing and payout differ; payout routing is untouched.
  await designate(gymId, other);
  assert.equal((await db('Gym').where({ id: gymId }).first('payoutOwnerId')).payoutOwnerId, payout, 'payout owner unchanged');
  assert.equal((await api('POST', `${PC}/subscription/subscribe`, P, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' })).body.error, 'billed_to_another_owner');
  const sub = ok(await api('POST', `${PC}/subscription/subscribe`, O, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' }), 201);
  assert.equal(sub.subscription.status, 'payment_pending');
  // Staff never buy and never see money, whoever is designated.
  const st = await api('POST', `${PC}/subscription/subscribe`, S, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' });
  assert.equal(st.status, 403);
  // The co-owner (payout owner) keeps a read-only view of their own account and can still raise a payment enquiry.
  ok(await api('GET', `${PC}/entitlements`, P));
  ok(await api('POST', `${PC}/enquiries`, P, { category: 'payment_not_confirmed', message: 'Which owner pays for this gym now?' }), 201);
  // Ownership change: designate back to the payout owner. The pending request stays with the account that made it.
  const otherAccount = (await db('PartnerBillingAccount').where({ subjectType: 'gym_owner', subjectId: other }).first()).id;
  await designate(gymId, payout);
  assert.equal((await subRow(otherAccount)).status, 'payment_pending', 'no subscription is moved');
  assert.equal((await api('POST', `${PC}/subscription/subscribe`, O, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' })).body.error, 'billed_to_another_owner');
  assert.equal(ok(await api('GET', PC, P)).viewer.billingAuthority, 'designated');
  // A designation only counts while that person is still an owner of the gym.
  await db('User').where({ id: payout }).update({ gymIds: [], gymId: null });
  partnerPlanService.invalidate();
  assert.equal((await api('POST', `${PC}/subscription/subscribe`, P, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' })).body.error, 'billing_owner_not_designated');
  // Trainers and vendors are their own billing account: unchanged.
  const t = await trainer();
  ok(await api('POST', `${PC}/subscription/subscribe`, t.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
});

test('P6.1 §3: an undesignated gym owner keeps operational access and pays their own issued invoices; cross-account reads are refused', async () => {
  const gymId = await gym();
  const owner = await user('gym_operator', { gymId, gymIds: [gymId] });
  const W = { sub: owner, userType: 'gym_operator' };
  await designate(gymId, owner);
  ok(await api('POST', `${PC}/subscription/subscribe`, W, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' }), 201);
  const accountId = (await db('PartnerBillingAccount').where({ subjectType: 'gym_owner', subjectId: owner }).first()).id;
  const inv = await db('PartnerInvoice').where({ billingAccountId: accountId }).first();
  ok(await api('POST', `${B}/invoices/${inv.id}/issue`, A.billing));
  // The designation ends (moved to a new co-owner): the owner's own debt and records stay visible to them.
  const newer = await user('gym_operator', { gymId, gymIds: [gymId] });
  await designate(gymId, newer);
  const o = ok(await api('GET', PC, W));
  assert.equal(o.viewer.gymBilledToAnotherOwner, true);
  assert.equal(o.subscription.status, 'payment_pending', 'their own pending request is still shown');
  const invoices = ok(await api('GET', '/partner/billing/invoices', W));
  assert.ok((invoices.invoices || invoices.items || []).some(i => i.id === inv.id), 'their own invoice is still listed');
  // Another partner cannot read it.
  const t = await trainer();
  assert.equal((await api('GET', `/partner/billing/invoices/${inv.id}`, t.claims)).status, 404);
});

// ── P6.1 §4: partner response contracts ─────────────────────────────────────
const { PARTNER_INTERNAL_KEYS } = await import('../src/shared/partner-response-contract.mjs');
function internalKeysIn(value, at = '$', found = []) {
  if (Array.isArray(value)) value.forEach((v, i) => internalKeysIn(v, `${at}[${i}]`, found));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { if (PARTNER_INTERNAL_KEYS.has(k)) found.push(`${at}.${k}`); internalKeysIn(v, `${at}.${k}`, found); }
  return found;
}
test('P6.1 §4: no partner response carries staff ids, internal references, finance notes, provider references or evidence, at any depth', async () => {
  on('PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE');
  const p = await trainer();
  ok(await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  const inv = await db('PartnerInvoice').where({ billingAccountId: p.accountId }).first();
  ok(await api('POST', `${B}/invoices/${inv.id}/issue`, A.billing));
  const e = ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'invoice_discrepancy', message: 'Please explain the tax line.', relatedType: 'invoice', relatedId: inv.id }), 201).enquiry;
  ok(await api('POST', `${B}/enquiries/${e.id}/reply`, A.billing, { message: 'It is the TEST tax configuration.' }));
  ok(await api('POST', `${PC}/billing-setup`, p.claims, { legalName: 'Spec Trainer Ltd', addressLine: 'Plot 1, Test Street', region: 'Dar es Salaam' }), 201);
  const reads = [PC, `${PC}/entitlements`, `${PC}/plans`, `${PC}/notifications`, `${PC}/terms`, `${PC}/enquiries`, `${PC}/enquiries/${e.id}`, `${PC}/billing-setup`,
    '/partner/plans', '/me/partner-plan', '/partner/billing/invoices', `/partner/billing/invoices/${inv.id}`, '/partner/addons', '/partner/addons/mine', '/partner/usage'];
  const seen = [];
  for (const u of reads) {
    const r = await api('GET', u, p.claims);
    if (r.status === 404 && r.body?.error === 'not_found') continue; // a route that does not exist in this build
    seen.push(u);
    assert.deepEqual(internalKeysIn(r.body), [], `GET ${u}`);
  }
  const pv = ok(await api('POST', `${PC}/subscription/preview`, p.claims, { action: 'subscribe', planVersionId: PLAN_LOW.versionId, billingPeriod: 'monthly' }));
  assert.deepEqual(internalKeysIn(pv), [], 'preview');
  assert.ok(seen.length >= 10, `routes checked: ${seen.join(', ')}`);
  // Admin answers keep what audit needs.
  const adminView = ok(await api('GET', `${B}/enquiries/${e.id}`, A.view));
  assert.ok(JSON.stringify(adminView).includes(p.accountId), 'admin auditability is unchanged');
});

// ── P6.1 §6: billing-account setup ──────────────────────────────────────────
test('P6.1 §6: setup → pending review → correction → resubmit → approved; nothing inferred, no tax change without the second person, Free access unchanged', async () => {
  const t = await user('trainer');
  const T = { sub: t, userType: 'trainer' };
  const s0 = ok(await api('GET', `${PC}/billing-setup`, T));
  assert.equal(s0.state, 'not_started'); assert.equal(s0.operationalAccess, 'unchanged'); assert.equal(s0.taxConfigured, false);
  assert.ok(s0.jurisdictions.includes('TZ-P6'), 'only approved tax configurations are offered');
  const o0 = ok(await api('GET', PC, T));
  assert.equal(o0.isDefaultPlan, true); assert.equal(o0.billingSetup.state, 'not_started');
  // Validation: a made-up jurisdiction, a bad TIN, a missing name.
  assert.equal((await api('POST', `${PC}/billing-setup`, T, { legalName: 'X Ltd', addressLine: 'Plot 2', region: 'Arusha', requestedJurisdiction: 'TZ-GPS' })).body.field, 'requestedJurisdiction');
  assert.equal((await api('POST', `${PC}/billing-setup`, T, { legalName: 'X Ltd', addressLine: 'Plot 2', region: 'Arusha', tin: '12-34' })).body.field, 'tin');
  assert.equal((await api('POST', `${PC}/billing-setup`, T, { addressLine: 'Plot 2', region: 'Arusha' })).body.field, 'legalName');
  const first = ok(await api('POST', `${PC}/billing-setup`, T, { legalName: 'Spec Coaching Ltd', tin: '123456789', addressLine: 'Plot 2, Test Road', region: 'Arusha', requestedJurisdiction: 'TZ-P6' }), 201).setup;
  assert.equal(first.state, 'pending_review'); assert.match(first.reference, /^SET-[A-Z0-9]{7}$/);
  assert.equal((await api('POST', `${PC}/billing-setup`, T, { legalName: 'Again Ltd', addressLine: 'Plot 3', region: 'Arusha' })).body.error, 'setup_under_review');
  // Staff never submit; another partner never sees it.
  const vendorId = await user('vendor'); const vs = await user('vendor_staff', { vendorId });
  assert.equal((await api('POST', `${PC}/billing-setup`, { sub: vs, userType: 'vendor_staff' }, { legalName: 'Staff Ltd', addressLine: 'Plot 4', region: 'Mwanza' })).status, 403);
  assert.equal(ok(await api('GET', `${PC}/billing-setup`, { sub: vendorId, userType: 'vendor' })).current, null);
  // Finance: list, ask for a correction (reason shown to the partner).
  assert.equal((await api('GET', `${B}/setups`, A.other)).status, 403);
  assert.ok(ok(await api('GET', `${B}/setups`, A.view)).setups.some(x => x.id === first.id));
  assert.equal((await api('POST', `${B}/setups/${first.id}/correction`, A.view, { reason: 'Please add the TIN certificate name.' })).status, 403);
  ok(await api('POST', `${B}/setups/${first.id}/correction`, A.billing, { reason: 'The legal name must match the TIN certificate.' }));
  const c = ok(await api('GET', `${PC}/billing-setup`, T));
  assert.equal(c.state, 'correction_required'); assert.equal(c.current.correctionReason, 'The legal name must match the TIN certificate.');
  assert.equal('reviewedBy' in c.current, false);
  const second = ok(await api('POST', `${PC}/billing-setup`, T, { legalName: 'Spec Coaching Limited', tin: '123456789', addressLine: 'Plot 2, Test Road', region: 'Arusha', requestedJurisdiction: 'TZ-P6' }), 201).setup;
  assert.equal(second.state, 'pending_review');
  assert.equal((await db('PartnerBillingSetup').where({ id: first.id }).first()).status, 'superseded', 'the earlier submission stays in the history');
  // Approval files the existing two-person jurisdiction request; the account's tax setting does not change yet.
  const accountId = (await db('PartnerBillingAccount').where({ subjectType: 'trainer', subjectId: t }).first()).id;
  // Security re-review M-1: a reviewer without partner_commercial approves the details but does not file the tax request.
  const noCfg = await api('POST', `${B}/setups/${second.id}/approve`, A.billing);
  assert.equal(noCfg.status, 200, JSON.stringify(noCfg.body)); assert.equal(noCfg.body.jurisdiction.filed, false); assert.equal(noCfg.body.jurisdiction.reason, 'commercial_maker_required');
  // M-2: a later resubmission and a second approval keep the earlier approved row in the history.
  const third = ok(await api('POST', `${PC}/billing-setup`, T, { legalName: 'Spec Coaching Limited', tin: '123456789', addressLine: 'Plot 9, Test Road', region: 'Arusha', requestedJurisdiction: 'TZ-P6' }), 201).setup;
  assert.equal(third.state, 'pending_review');
  const ap = ok(await api('POST', `${B}/setups/${third.id}/approve`, A.billingCfg));
  const hist = await db('PartnerBillingSetup').where({ id: second.id }).first();
  assert.equal(hist.status, 'superseded'); assert.ok(hist.reviewedAt, 'the earlier approval keeps its review history');
  assert.equal(ap.jurisdiction.filed, true); assert.equal(ap.jurisdiction.needsSecondApprover, true);
  const req = await db('PartnerFinancialRequest').where({ id: ap.jurisdiction.requestId }).first();
  assert.equal(req.kind, 'tax_jurisdiction_change'); assert.equal(req.status, 'pending'); assert.equal(req.requestedBy, A.billingCfg.sub);
  assert.equal(await db('PartnerTaxJurisdictionAssignment').where({ billingAccountId: accountId }).first(), undefined, 'no tax setting until a second person approves');
  const done = ok(await api('GET', `${PC}/billing-setup`, T));
  assert.equal(done.state, 'approved'); assert.equal(done.taxConfigured, false);
  assert.equal((await api('POST', `${B}/setups/${third.id}/approve`, A.billing)).body.error, 'setup_not_under_review');
  // Operational access never changed.
  assert.equal(ok(await api('GET', PC, T)).isDefaultPlan, true);
});

// ── P6.1 §7: support limits ─────────────────────────────────────────────────
test('P6.1 §7: limits are configurable; duplicates point to the open case; payment problems escalate past the ordinary limit and lead the finance queue', async () => {
  const p = await trainer();
  ok(await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'trainer', subjectId: p.id, planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  const inv = await db('PartnerInvoice').where({ billingAccountId: p.accountId }).first();
  const one = ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'payment_not_confirmed', message: 'I paid but it shows unpaid.', relatedType: 'invoice', relatedId: inv.id }), 201).enquiry;
  assert.equal(one.queue, 'finance');
  const dup = await api('POST', `${PC}/enquiries`, p.claims, { category: 'payment_not_confirmed', message: 'Same payment again please check.', relatedType: 'invoice', relatedId: inv.id });
  assert.equal(dup.status, 409); assert.equal(dup.body.error, 'duplicate_enquiry'); assert.equal(dup.body.enquiryId, one.id); assert.equal(dup.body.reference, one.reference);
  // A smaller configured ordinary limit; financial enquiries still go through.
  process.env.PARTNER_ENQUIRY_MAX_OPEN = '1';
  process.env.PARTNER_ENQUIRY_MAX_MESSAGES = '2';
  try {
    const ord = ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'missing_benefit', message: 'My benefit is not showing.' }), 201).enquiry;
    assert.equal(ord.queue, 'support');
    const blocked = await api('POST', `${PC}/enquiries`, p.claims, { category: 'usage_dispute', message: 'This usage count looks wrong.' });
    assert.equal(blocked.body.error, 'too_many_open_enquiries'); assert.equal(blocked.body.max, 1);
    assert.deepEqual(blocked.body.financialCategoriesStillOpen, ['unrecognised_payment', 'payment_not_confirmed', 'invoice_discrepancy']);
    ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'unrecognised_payment', message: 'There is a payment I do not recognise.' }), 201);
    ok(await api('POST', `${PC}/enquiries/${ord.id}/messages`, p.claims, { message: 'Second message here.' }));
    assert.equal((await api('POST', `${PC}/enquiries/${ord.id}/messages`, p.claims, { message: 'Third message here.' })).body.error, 'enquiry_message_limit');
  } finally { delete process.env.PARTNER_ENQUIRY_MAX_OPEN; delete process.env.PARTNER_ENQUIRY_MAX_MESSAGES; }
  // Invalid configuration falls back to the approved default.
  const { supportLimits, SUPPORT_LIMIT_DEFAULTS } = await import('../src/services/partner-centre-service.mjs');
  assert.deepEqual(supportLimits({ PARTNER_ENQUIRY_MAX_OPEN: 'many', PARTNER_ENQUIRY_MAX_CONSECUTIVE: '0' }), SUPPORT_LIMIT_DEFAULTS);
  assert.deepEqual([SUPPORT_LIMIT_DEFAULTS.consecutivePartnerMessages, SUPPORT_LIMIT_DEFAULTS.messagesPerEnquiry, SUPPORT_LIMIT_DEFAULTS.openOrdinaryEnquiries, SUPPORT_LIMIT_DEFAULTS.planRequestsPerDay], [3, 50, 5, 10]);
  // The finance queue lists open payment problems first.
  const queue = ok(await api('GET', `${B}/enquiries?status=open`, A.view)).enquiries.filter(x => x.partner?.billingAccountId === p.accountId || x.billingAccountId === p.accountId);
  const firstOrdinary = queue.findIndex(x => x.queue === 'support');
  const lastFinancial = queue.map(x => x.queue).lastIndexOf('finance');
  assert.ok(firstOrdinary === -1 || lastFinancial < firstOrdinary, `finance first: ${queue.map(x => x.queue).join(',')}`);
});

// ── P6.1 §5: dormant standard auto-issue ────────────────────────────────────
test('P6.1 §5: a standard self-service request is issued automatically only with PARTNER_BILLING_STANDARD_AUTO_ISSUE; off by default; admin and discounted requests stay drafts', async () => {
  const p = await trainer();
  const off1 = ok(await api('POST', `${PC}/subscription/subscribe`, p.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  assert.equal(off1.awaiting, 'invoice_issue'); assert.equal(off1.invoice, undefined); assert.equal(off1.autoIssue.reason, 'switched_off');
  ok(await api('POST', `${PC}/subscription/withdraw`, p.claims, {}));
  process.env.PARTNER_BILLING_STANDARD_AUTO_ISSUE = '1';
  try {
    const q = await trainer();
    const r = ok(await api('POST', `${PC}/subscription/subscribe`, q.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
    assert.equal(r.autoIssue.autoIssued, true); assert.equal(r.awaiting, 'payment'); assert.equal(r.invoice.status, 'issued'); assert.ok(r.invoice.number, 'numbered by the existing series');
    const issued = await db('PartnerInvoice').where({ id: r.invoice.id }).first();
    assert.equal(issued.issuedBy, 'system:partner-billing'); assert.equal(issued.isTest, true);
    // An admin-made subscription stays a draft for a person.
    const s = await trainer();
    const adm = ok(await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'trainer', subjectId: s.id, planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
    assert.equal(adm.invoice.status, 'draft');
    // Security re-review H-1: a draft the partner did not make (or one their charge joined) is never issued automatically.
    const { issueIfStandard } = S.partnerBillingService.internals;
    const admDraft = await db('PartnerInvoice').where({ id: adm.invoice.id }).first();
    assert.equal((await db.transaction(trx => issueIfStandard(trx, admDraft, { actor: s.id }))).reason, 'not_own_draft');
    assert.equal((await db.transaction(trx => issueIfStandard(trx, admDraft, { actor: admDraft.createdBy, joined: true }))).reason, 'not_own_draft');
    assert.equal((await db('PartnerInvoice').where({ id: adm.invoice.id }).first()).status, 'draft');
    // A discounted request (an approved arrangement) stays a draft.
    const d = await trainer();
    await commercial('arrangement_create', { scope: 'account', subjectType: 'trainer', subjectId: d.id, kind: 'discount', terms: { percent: 20, charges: ['plan'] }, startsAt: new Date(Date.now() - 86400000).toISOString(), title: 'Spec discount' });
    const disc = ok(await api('POST', `${PC}/subscription/subscribe`, d.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
    assert.equal(disc.awaiting, 'invoice_issue'); assert.equal(disc.autoIssue.reason, 'not_standard');
    // Needs invoicing itself: without PARTNER_BILLING_INVOICING nothing is issued.
    delete process.env.PARTNER_BILLING_INVOICING;
    const e = await trainer();
    const noInv = ok(await api('POST', `${PC}/subscription/subscribe`, e.claims, { planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
    assert.equal(noInv.awaiting, 'invoice_issue'); assert.equal(noInv.autoIssue.reason, 'switched_off');
  } finally { delete process.env.PARTNER_BILLING_STANDARD_AUTO_ISSUE; process.env.PARTNER_BILLING_INVOICING = '1'; }
});

test('security re-review H-2 / M-3: an overage request is always for the caller\'s own account; a gym with no billing owner blocks the owner\'s purchases', async () => {
  for (const f of ['PARTNER_USAGE', 'PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE']) process.env[f] = '1';
  partnerPlanService.invalidate();
  try {
    const p = await trainer(); const q = await trainer();
    const r = await api('POST', '/partner/usage/overage-authorizations', p.claims, { account: { id: q.accountId }, billingAccountId: q.accountId, capTzs: 1000, expiresAt: new Date(Date.now() + 86400000).toISOString() });
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
    const rows = await db('PartnerFinancialRequest').where({ kind: 'usage_overage_authorize' }).whereIn('billingAccountId', [p.accountId, q.accountId]);
    assert.equal(rows.length, 1); assert.equal(rows[0].billingAccountId, p.accountId, 'never another partner\'s account');
  } finally { for (const f of ['PARTNER_USAGE', 'PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE']) delete process.env[f]; partnerPlanService.invalidate(); }
  // M-3 (OD-1): designated at one gym, nobody designated at the other: the owner's account buys nothing until finance decides.
  const g1 = await gym(); const g2 = await gym();
  const o = await user('gym_operator', { gymId: g1, gymIds: [g1, g2] });
  await designate(g1, o);
  const claims = { sub: o, userType: 'gym_operator', gymIds: [g1, g2] };
  assert.equal((await api('POST', `${PC}/subscription/subscribe`, claims, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' })).body.error, 'billing_owner_not_designated');
  await commercial('billing_owner_set', { gymId: g2, ownerUserId: o, commitmentsReviewed: true });
  partnerPlanService.invalidate();
  ok(await api('POST', `${PC}/subscription/subscribe`, claims, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' }), 201);
});

test('P6.1 §3: the ownership impact script is read-only and counts undesignated, multi-owner and payout-differs gyms (isolated CI database only)', async () => {
  const { execFileSync } = await import('node:child_process');
  const single = await gym();
  const shared = await gym();
  const designated = await gym();
  const a = await user('gym_operator', { gymId: single, gymIds: [single] });
  const b = await user('gym_operator', { gymIds: [shared] });
  const c = await user('gym_operator', { gymIds: [shared, designated] });
  const d = await user('gym_operator', { gymIds: [designated] });
  await db('Gym').where({ id: designated }).update({ payoutOwnerId: c });
  await designate(designated, d);
  const before = await db('PartnerGymBillingOwner').count({ c: '*' }).first();
  const out = JSON.parse(execFileSync(process.execPath, [path.join(root, 'scripts/partner-billing-ownership-impact.mjs'), '--json'], { cwd: root, env: { ...process.env }, encoding: 'utf8' }));
  assert.ok(out.gymIdsNeedingDecision.includes(single) && out.gymIdsNeedingDecision.includes(shared));
  assert.ok(!out.gymIdsNeedingDecision.includes(designated));
  assert.ok(out.designation.notDesignatedMultiOwner >= 1 && out.designation.payoutOwnerDiffersFromDesignated >= 1);
  assert.ok(out.ownerAccounts.loseSelfServicePurchase >= 2, 'a and b cannot buy; c buys nowhere either');
  assert.equal(JSON.stringify(out).includes(a), false, 'no person ids in the report');
  assert.deepEqual(await db('PartnerGymBillingOwner').count({ c: '*' }).first(), before, 'nothing written');
  // A database that does not look like a test one is refused.
  assert.throws(() => execFileSync(process.execPath, [path.join(root, 'scripts/partner-billing-ownership-impact.mjs')], { cwd: root, env: { ...process.env, FITFLEX_USE_CI_DB: '1', DATABASE_URL_CI: 'postgres://x@127.0.0.1:1/fitflex_live' }, stdio: 'pipe' }), /status 3|Command failed/);
  void b;
});

test('P7.0 §4: an entitlement source names its kind, never the internal arrangement, override or cohort record behind it', async () => {
  const { partnerContract } = await import('../src/shared/partner-response-contract.mjs');
  const out = partnerContract({ addOns: [{ eligibility: { ok: false, error: 'addon_already_included', includedBy: [
    { key: 'gym.web_page', source: 'arrangement', id: 'parr_internal', protected: true },
    { key: 'gym.photos', source: 'override', overrideId: 'pov_internal' },
    { key: 'gym.promotions', source: 'cohort', id: 'pco_internal', cohortId: 'pco_internal' },
    { key: 'gym.staff_seats', source: 'addon', id: 'pai_own', instanceIds: ['pai_own'] },
  ] } }] });
  const s = JSON.stringify(out);
  for (const internal of ['parr_internal', 'pov_internal', 'pco_internal']) assert.ok(!s.includes(internal), internal);
  assert.ok(s.includes('"source":"arrangement"') && s.includes('"protected":true'), 'the kind and the protection stay');
  assert.ok(s.includes('pai_own'), 'the partner\'s own add-on holding is theirs to see');
});

test('P7.0 §5: at the financial enquiry limit a new discrepancy about a named record is accepted as an escalation; anything else points to the open cases, whose history stays readable', async () => {
  const p = await trainer();
  const sub = ok(await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'trainer', subjectId: p.id, planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  const inv = await db('PartnerInvoice').where({ billingAccountId: p.accountId }).first();
  process.env.PARTNER_ENQUIRY_MAX_OPEN_FINANCIAL = '1';
  try {
    const first = ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'payment_not_confirmed', message: 'I paid but it shows unpaid.', relatedType: 'invoice', relatedId: inv.id }), 201).enquiry;
    // At the limit, a general payment question (no record named) is pointed to the open case.
    const general = await api('POST', `${PC}/enquiries`, p.claims, { category: 'unrecognised_payment', message: 'There is a payment I do not recognise.' });
    assert.equal(general.status, 409); assert.equal(general.body.error, 'too_many_open_financial_enquiries');
    assert.deepEqual(general.body.openFinancialEnquiries, [{ enquiryId: first.id, reference: first.reference }]);
    assert.equal(general.body.escalation, 'name_the_invoice_or_payment');
    // A new discrepancy about another record of their own is accepted as an escalation, in the finance queue.
    const esc = ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'invoice_discrepancy', message: 'The subscription charge differs from the quote.', relatedType: 'subscription', relatedId: sub.subscription.id }), 201);
    assert.equal(esc.escalated, true); assert.equal(esc.enquiry.queue, 'finance');
    const ev = await db('PartnerBillingEvent').where({ refType: 'billing_enquiry', refId: esc.enquiry.id, kind: 'billing_enquiry_opened' }).first();
    assert.equal(ev.data.escalatedOverLimit, true);
    // The same record again is still a duplicate (one case per record), and another partner's record is not theirs.
    assert.equal((await api('POST', `${PC}/enquiries`, p.claims, { category: 'invoice_discrepancy', message: 'Again about the same subscription.', relatedType: 'subscription', relatedId: sub.subscription.id })).body.error, 'duplicate_enquiry');
    const q = await trainer();
    const qs = ok(await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'trainer', subjectId: q.id, planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
    assert.equal((await api('POST', `${PC}/enquiries`, p.claims, { category: 'invoice_discrepancy', message: 'Somebody else\'s subscription here.', relatedType: 'subscription', relatedId: qs.subscription.id })).status, 404);
    // History stays readable and open to follow-ups.
    const mine = ok(await api('GET', `${PC}/enquiries`, p.claims)).enquiries.map(e => e.id);
    assert.ok(mine.includes(first.id) && mine.includes(esc.enquiry.id));
    ok(await api('GET', `${PC}/enquiries/${first.id}`, p.claims));
    ok(await api('POST', `${PC}/enquiries/${first.id}/messages`, p.claims, { message: 'Adding the receipt number from my bank.' }));
  } finally { delete process.env.PARTNER_ENQUIRY_MAX_OPEN_FINANCIAL; }
});

test('P7.0 closure §6: internal priority targets: suggested by category, set by staff with a reason and history, first in the queue, never shown to the partner', async () => {
  const p = await trainer();
  ok(await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'trainer', subjectId: p.id, planVersionId: PLAN.versionId, billingPeriod: 'monthly' }), 201);
  const inv = await db('PartnerInvoice').where({ billingAccountId: p.accountId }).first();
  process.env.PARTNER_ENQUIRY_TARGET_PAID_NOT_APPLIED = '4h';
  try {
    const paid = ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'payment_not_confirmed', message: 'I paid but the plan did not start.', relatedType: 'invoice', relatedId: inv.id }), 201).enquiry;
    const plain = ok(await api('POST', `${PC}/enquiries`, p.claims, { category: 'subscription_change', message: 'How do I change my plan?' }), 201).enquiry;
    // Staff see the suggested class and its configured target; the standard class keeps one working day.
    const a = ok(await api('GET', `${B}/enquiries/${paid.id}`, A.view)).enquiry.internal;
    assert.equal(a.priority, 'paid_not_applied'); assert.equal(a.source, 'category');
    assert.deepEqual(a.target, { amount: 4, unit: 'hours', configured: true }); assert.equal(a.state, 'due'); assert.equal(a.internalOnly, true);
    assert.equal(new Date(a.dueAt).getTime(), new Date(paid.createdAt).getTime() + 4 * 3600_000);
    const b = ok(await api('GET', `${B}/enquiries/${plain.id}`, A.view)).enquiry.internal;
    assert.equal(b.priority, 'standard'); assert.deepEqual(b.target, { amount: 1, unit: 'working_days', configured: false });
    // Staff mark the ordinary one a duplicate charge (reason required; reading staff cannot), with history.
    assert.equal((await api('POST', `${B}/enquiries/${plain.id}/priority`, A.view, { priority: 'duplicate_charge', reason: 'Charged twice per bank slip' })).status, 403);
    assert.equal((await api('POST', `${B}/enquiries/${plain.id}/priority`, A.billing, { priority: 'urgent', reason: 'Charged twice per bank slip' })).body.error, 'invalid_priority');
    assert.equal((await api('POST', `${B}/enquiries/${plain.id}/priority`, A.billing, { priority: 'duplicate_charge' })).body.error, 'reason_required');
    const set = ok(await api('POST', `${B}/enquiries/${plain.id}/priority`, A.billing, { priority: 'duplicate_charge', reason: 'Charged twice per bank slip' })).enquiry.internal;
    assert.equal(set.priority, 'duplicate_charge'); assert.equal(set.source, 'staff'); assert.ok(set.prioritySetBy);
    const ev = await db('PartnerBillingEvent').where({ refType: 'billing_enquiry', refId: plain.id, kind: 'billing_enquiry_priority_set' }).first();
    assert.deepEqual({ from: ev.data.from, to: ev.data.to }, { from: 'standard', to: 'duplicate_charge' });
    // Both priority cases come before any non-priority open case in the queue.
    const queue = ok(await api('GET', `${B}/enquiries?status=open`, A.view)).enquiries;
    const firstOrdinary = queue.findIndex(e => e.internal.priority === 'standard');
    for (const id of [paid.id, plain.id]) { const i = queue.findIndex(e => e.id === id); assert.ok(i >= 0 && (firstOrdinary < 0 || i < firstOrdinary)); }
    // A FitFlex reply meets the target.
    ok(await api('POST', `${B}/enquiries/${paid.id}/reply`, A.billing, { message: 'We are checking the payment now.' }));
    assert.equal(ok(await api('GET', `${B}/enquiries/${paid.id}`, A.view)).enquiry.internal.state, 'met');
    // The partner sees none of it.
    for (const e of [ok(await api('GET', `${PC}/enquiries/${plain.id}`, p.claims)).enquiry, ...ok(await api('GET', `${PC}/enquiries`, p.claims)).enquiries]) {
      assert.equal(JSON.stringify(e).includes('internal'), false); assert.equal(JSON.stringify(e).includes('duplicate_charge'), false);
    }
    // Closed cases cannot be re-classed; history is unchanged.
    ok(await api('POST', `${B}/enquiries/${plain.id}/close`, A.billing));
    assert.equal((await api('POST', `${B}/enquiries/${plain.id}/priority`, A.billing, { priority: 'standard', reason: 'Not a duplicate after all' })).status, 409);
  } finally { delete process.env.PARTNER_ENQUIRY_TARGET_PAID_NOT_APPLIED; }
});

// ── P7.0 closure: L-1, L-2, L-3 ─────────────────────────────────────────────
const settled = p => Promise.race([p.then(() => true, () => true), new Promise(r => setTimeout(() => r(false), 400))]);

test('P7.0 L-2: a purchase re-reads billing authority inside its transaction; a designation change in flight makes it wait, then it is refused', async () => {
  const g = await gym();
  const o = await user('gym_operator', { gymId: g, gymIds: [g] });
  await designate(g, o);
  const claims = { sub: o, userType: 'gym_operator', gymIds: [g] };
  const accountId = (await db('PartnerBillingAccount').where({ subjectType: 'gym_owner', subjectId: o }).first()).id;
  // A designation change for this gym is being applied (it holds the gym's billing-owner lock, exclusively).
  const trx = await db.transaction();
  let pending;
  try {
    await partnerPlanService.lockGymBillingOwner(trx, g);
    // The owner is still designated when the request is checked before its transaction, so the old check alone would pass.
    pending = api('POST', `${PC}/subscription/subscribe`, claims, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' });
    assert.equal(await settled(pending), false, 'the purchase waits for the designation change');
    await trx('PartnerGymBillingOwner').where({ gymId: g }).whereNull('endsAt').update({ endsAt: new Date() });
    await trx.commit();
  } catch (err) { await trx.rollback(); throw err; }
  const r = await pending;
  assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.error, 'billing_owner_not_designated');
  assert.equal(await subRow(accountId), undefined, 'nothing was bought');
  // Once designated again, the same purchase goes through (the lock never blocks an unchanged designation).
  await commercial('billing_owner_set', { gymId: g, ownerUserId: o, commitmentsReviewed: true });
  partnerPlanService.invalidate();
  ok(await api('POST', `${PC}/subscription/subscribe`, claims, { planVersionId: PLAN_GYM.versionId, billingPeriod: 'monthly' }), 201);
});

test('P7.0 L-2: an overage authorisation for a gym owner is refused at the second approval if the owner has lost every designation since it was filed', async () => {
  process.env.PARTNER_USAGE = '1'; partnerPlanService.invalidate();
  try {
    const g = await gym();
    const o = await user('gym_operator', { gymId: g, gymIds: [g] });
    await designate(g, o);
    const accountId = (await db('PartnerBillingAccount').where({ subjectType: 'gym_owner', subjectId: o }).first()).id;
    const payload = { billingAccountId: accountId, capTzs: 5000, expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(), partnerReference: 'Spec P7.0 written authorisation' };
    const filed = ok(await api('POST', `${B}/requests`, A.adjMaker, { kind: 'usage_overage_authorize', payload, reason: 'Spec P7.0 overage' }), 201).request;
    await db('PartnerGymBillingOwner').where({ gymId: g }).whereNull('endsAt').update({ endsAt: new Date() });
    const d = await api('POST', `${B}/requests/${filed.id}/decide`, A.adjApprover, { decision: 'approve' });
    assert.equal(d.status, 409, JSON.stringify(d.body)); assert.equal(d.body.error, 'billing_owner_not_designated');
    assert.equal(await db('PartnerUsageOverageAuthorization').where({ billingAccountId: accountId }).first(), undefined, 'no obligation was created');
  } finally { delete process.env.PARTNER_USAGE; partnerPlanService.invalidate(); }
});

test('P7.0 L-1: an undesignated gym owner may send billing details, but finance cannot approve them (or file a tax configuration) until the owner is designated', async () => {
  const g = await gym();
  const o = await user('gym_operator', { gymId: g, gymIds: [g] });
  const claims = { sub: o, userType: 'gym_operator', gymIds: [g] };
  const s = ok(await api('POST', `${PC}/billing-setup`, claims, { legalName: 'Spec Gym Ltd', addressLine: 'Plot 7, Test Road', region: 'Dodoma', requestedJurisdiction: 'TZ-P6' }), 201).setup;
  assert.equal(s.state, 'pending_review', 'preliminary collection is allowed');
  const r = await api('POST', `${B}/setups/${s.id}/approve`, A.billingCfg);
  assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.error, 'billing_authority_required'); assert.equal(r.body.reason, 'billing_owner_not_designated');
  const row = await db('PartnerBillingSetup').where({ id: s.id }).first();
  assert.equal(row.status, 'submitted', 'the details stay waiting for review'); assert.equal(row.jurisdictionRequestId, null);
  const accountId = row.billingAccountId;
  assert.equal(await db('PartnerFinancialRequest').where({ kind: 'tax_jurisdiction_change', billingAccountId: accountId }).first(), undefined, 'no tax request was filed');
  // Finance can still ask for a correction (it grants nothing).
  ok(await api('POST', `${B}/setups/${s.id}/correction`, A.billing, { reason: 'Spec: please confirm the region.' }));
  const again = ok(await api('POST', `${PC}/billing-setup`, claims, { legalName: 'Spec Gym Ltd', addressLine: 'Plot 7, Test Road', region: 'Dodoma', requestedJurisdiction: 'TZ-P6' }), 201).setup;
  await commercial('billing_owner_set', { gymId: g, ownerUserId: o, commitmentsReviewed: true });
  partnerPlanService.invalidate();
  const ap = ok(await api('POST', `${B}/setups/${again.id}/approve`, A.billingCfg));
  assert.equal(ap.setup.state, 'approved'); assert.equal(ap.jurisdiction.filed, true);
});

test('P7.0 final acceptance (independent re-review M-3, L-a): recovery files a new tax request only with billing authority now; a rejected filing returns to the reconciliation list', async () => {
  // M-3: approved while designated (by a reviewer who may not file), then the designation moves to a co-owner.
  const g = await gym();
  const o = await user('gym_operator', { gymId: g, gymIds: [g] });
  const co = await user('gym_operator', { gymId: g, gymIds: [g] });
  const claims = { sub: o, userType: 'gym_operator', gymIds: [g] };
  await commercial('billing_owner_set', { gymId: g, ownerUserId: o, commitmentsReviewed: true });
  partnerPlanService.invalidate();
  const s = ok(await api('POST', `${PC}/billing-setup`, claims, { legalName: 'Spec Gym M3 Ltd', addressLine: 'Plot 9, Test Road', region: 'Dodoma', requestedJurisdiction: 'TZ-P6' }), 201).setup;
  const a = ok(await api('POST', `${B}/setups/${s.id}/approve`, A.billing));
  assert.equal(a.jurisdiction.reason, 'commercial_maker_required');
  await commercial('billing_owner_set', { gymId: g, ownerUserId: co, commitmentsReviewed: true });
  partnerPlanService.invalidate();
  const refused = ok(await api('POST', `${B}/setups/${s.id}/file-jurisdiction`, A.billingCfg));
  assert.equal(refused.jurisdiction.filed, false); assert.equal(refused.jurisdiction.reason, 'billing_authority_required');
  const accountId = (await db('PartnerBillingSetup').where({ id: s.id }).first()).billingAccountId;
  assert.equal(await db('PartnerFinancialRequest').where({ kind: 'tax_jurisdiction_change', billingAccountId: accountId }).first(), undefined, 'no tax request was filed');

  // L-a: a trainer's filing that the second person rejects puts the setup back on the "Tax filing missing" list.
  const t = await user('trainer'); const T = { sub: t, userType: 'trainer' };
  const ts = ok(await api('POST', `${PC}/billing-setup`, T, { legalName: `Spec Coach La ${t.slice(-4)}`, addressLine: 'Plot 5, Test Road', region: 'Mbeya', requestedJurisdiction: 'TZ-P6' }), 201).setup;
  ok(await api('POST', `${B}/setups/${ts.id}/approve`, A.billing));
  const filed = ok(await api('POST', `${B}/setups/${ts.id}/file-jurisdiction`, A.billingCfg)).jurisdiction;
  assert.equal(filed.filed, true);
  const missing = async () => ok(await api('GET', `${B}/setups?status=needs_filing`, A.view)).setups.some(x => x.id === ts.id);
  assert.equal(await missing(), false);
  ok(await api('POST', `${B}/requests/${filed.requestId}/decide`, A.cfgChecker, { decision: 'reject', note: 'Spec: rejected' }));
  assert.equal(await missing(), true, 'nothing is filed any more, so it is listed again');
  const again = ok(await api('POST', `${B}/setups/${ts.id}/file-jurisdiction`, A.billingCfg)).jurisdiction;
  assert.equal(again.filed, true); assert.notEqual(again.requestId, filed.requestId);
});

test('P7.0 L-3: a tax configuration an approved setup asked for is filed once: recovery, reconciliation list, repeat and concurrent presses, and a request filed another way is linked', async () => {
  const submit = async () => {
    const t = await user('trainer'); const T = { sub: t, userType: 'trainer' };
    const s = ok(await api('POST', `${PC}/billing-setup`, T, { legalName: `Spec Coach ${t.slice(-4)}`, addressLine: 'Plot 5, Test Road', region: 'Mbeya', requestedJurisdiction: 'TZ-P6' }), 201).setup;
    // Approved by a reviewer who may not file commercial configuration: approved, nothing filed (the gap L-3 recovers).
    const a = ok(await api('POST', `${B}/setups/${s.id}/approve`, A.billing));
    assert.equal(a.jurisdiction.filed, false); assert.equal(a.jurisdiction.reason, 'commercial_maker_required');
    const accountId = (await db('PartnerBillingSetup').where({ id: s.id }).first()).billingAccountId;
    return { id: s.id, accountId };
  };
  const taxRequests = accountId => db('PartnerFinancialRequest').where({ kind: 'tax_jurisdiction_change', billingAccountId: accountId }).pluck('id');

  const one = await submit();
  assert.ok(ok(await api('GET', `${B}/setups?status=needs_filing`, A.view)).setups.some(x => x.id === one.id), 'the reconciliation list shows it');
  assert.equal((await api('POST', `${B}/setups/${one.id}/file-jurisdiction`, A.view)).status, 403);
  const noCfg = ok(await api('POST', `${B}/setups/${one.id}/file-jurisdiction`, A.billing));
  assert.equal(noCfg.jurisdiction.filed, false); assert.equal(noCfg.jurisdiction.reason, 'commercial_maker_required');
  const f1 = ok(await api('POST', `${B}/setups/${one.id}/file-jurisdiction`, A.billingCfg));
  assert.equal(f1.jurisdiction.filed, true); assert.equal(f1.jurisdiction.needsSecondApprover, true);
  const f2 = ok(await api('POST', `${B}/setups/${one.id}/file-jurisdiction`, A.billingCfg));
  assert.equal(f2.jurisdiction.alreadyFiled, true); assert.equal(f2.jurisdiction.requestId, f1.jurisdiction.requestId);
  assert.deepEqual(await taxRequests(one.accountId), [f1.jurisdiction.requestId], 'one request, never a second');
  assert.equal(ok(await api('GET', `${B}/setups?status=needs_filing`, A.view)).setups.some(x => x.id === one.id), false);
  assert.equal(await db('PartnerTaxJurisdictionAssignment').where({ billingAccountId: one.accountId }).first(), undefined, 'nothing changes before the second person approves');

  // Two finance people press at the same moment: one request.
  const two = await submit();
  const both = await Promise.all([1, 2].map(() => api('POST', `${B}/setups/${two.id}/file-jurisdiction`, A.billingCfg)));
  for (const b of both) assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal((await taxRequests(two.accountId)).length, 1);
  assert.equal(new Set(both.map(b => b.body.jurisdiction.requestId)).size, 1);

  // A pending request for the same account and configuration, filed the ordinary way, is linked rather than duplicated.
  const three = await submit();
  const other = ok(await api('POST', `${B}/requests`, A.cfgMaker, { kind: 'tax_jurisdiction_change', payload: { billingAccountId: three.accountId, jurisdiction: 'TZ-P6' }, reason: 'Spec P7.0 filed by hand' }), 201).request;
  const linked = ok(await api('POST', `${B}/setups/${three.id}/file-jurisdiction`, A.billingCfg));
  assert.equal(linked.jurisdiction.linked, true); assert.equal(linked.jurisdiction.requestId, other.id);
  assert.deepEqual(await taxRequests(three.accountId), [other.id]);

  // A setup that is not approved cannot be filed; an unknown one is 404.
  assert.equal((await api('POST', `${B}/setups/pset_nope/file-jurisdiction`, A.billingCfg)).status, 404);
});
