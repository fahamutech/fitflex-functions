// Partner monetisation · P7.0 final integration §2 (owner instruction, 30 Dec 2026): an ADMIN action that creates or
// increases a partner's commercial commitment is held to the same billing authority the partner would need (OD-1).
// Holding partner_billing / partner_commercial / finance permissions is not commercial ownership.
//
// Covers the eight required cases: a fully designated owner; a partly designated owner (usage-only products only); an
// undesignated owner; trainers and vendors (their own account); admin assignment of paid and complimentary plans (and
// trials, grants, overrides, add-ons, one-time charges, cohort grants); existing protected commitments (kept, reducible,
// not extendable); concurrent designation changes (read inside the transaction under the gym billing-owner locks, at
// filing and again at approval); and authorised historical financial processing (an existing invoice is still paid,
// verified and applied). TEST data on the isolated CI database only.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const { db } = await import('../src/infra/knex-store.mjs');
const { sign } = await import('../src/auth/jwt.mjs');
const { partnerPlanService } = await import('../src/bootstrap/services.mjs');
const { PROPOSED_TEST_POLICY } = await import('../src/shared/partner-billing.mjs');
const { mountGuards, mountHttpRoutes } = await import('bfast-function/src/controllers/index.mjs');

assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'partner specs run only with FITFLEX_USE_CI_DB=1');
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const tag = () => randomUUID().replace(/-/g, '').slice(0, 8);
const FLAGS = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS', 'PARTNER_ADDONS', 'PARTNER_USAGE'];
const C = '/admin/partner-commercial'; const B = '/admin/partner-billing'; const X = '/admin/partner-addons'; const U = '/admin/partner-usage';
const TAX = 'TZ-AU';
const made = { users: [], plans: [], gyms: [], addOns: [], meters: [] };
const A = {}; const K = {}; let server; let base;

async function user(userType, extra = {}) {
  const id = uid(userType.slice(0, 3));
  await db('User').insert({ id, userType, displayName: `AU ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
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
const refused = (r, error = 'billing_owner_not_designated') => { assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.error, error); };
/** A financial request: filed by the right maker → the raw answer (so a refusal can be asserted). */
const fileFinance = (kind, payload, { config = false } = {}) => api('POST', `${B}/requests`, config ? A.cfgMaker : A.adjMaker, { kind, payload, reason: 'Spec P7.0 §2 reason' });
const decideFinance = (id, { config = false } = {}) => api('POST', `${B}/requests/${id}/decide`, config ? A.cfgChecker : A.adjApprover, { decision: 'approve' });
async function finance(kind, payload, opts = {}) {
  const r = ok(await fileFinance(kind, payload, opts), 201);
  return ok(await decideFinance(r.request.id, opts)).request;
}
const fileCommercial = (kind, payload, effectiveFrom) => api('POST', `${C}/requests`, A.cfgMaker, { kind, payload, reason: 'Spec P7.0 §2 commercial', effectiveFrom });
const decideCommercial = id => api('POST', `${C}/requests/${id}/decision`, A.cfgChecker, { decision: 'approve' });
async function commercial(kind, payload) {
  const r = ok(await fileCommercial(kind, payload), 201);
  return ok(await decideCommercial(r.request.id)).request;
}
async function plan(partnerType, prices, rank, limits = {}) {
  const created = ok(await api('POST', `${C}/plans`, A.cfgMaker, { partnerType, key: `au_${tag()}`, name: `AU ${partnerType} ${rank}`, rank }), 201);
  made.plans.push(created.plan.id);
  const draft = ok(await api('POST', `${C}/plans/${created.plan.id}/versions`, A.cfgMaker, { priceTzs: 0, billingPeriod: null, entitlements: { features: {}, limits } }), 201);
  await commercial('plan_version_publish', { versionId: draft.version.id });
  for (const [billingPeriod, priceTzs] of Object.entries(prices)) await finance('plan_price_set', { planVersionId: draft.version.id, billingPeriod, priceTzs }, { config: true });
  return draft.version.id;
}
async function gym() {
  const id = uid('gym');
  await db('Gym').insert({ id, name: `AU gym ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  return id;
}
const designate = async (gymId, ownerUserId) => { await commercial('billing_owner_set', { gymId, ownerUserId, commitmentsReviewed: true }); partnerPlanService.invalidate(); };
/**
 * A gym owner of two TEST gyms. `designated`: 'all' (both gyms designated to them), 'some' (one of two) or 'none'.
 * The TEST tax configuration is set for every one of them, so a refusal is about authority, never about tax.
 */
async function owner(designated) {
  const gA = await gym(); const gB = await gym();
  const id = await user('gym_operator', { gymId: gA, gymIds: [gA, gB] });
  ok(await api('POST', `${B}/accounts/tax-jurisdiction`, A.billing, { subjectType: 'gym_owner', subjectId: id, jurisdiction: TAX }));
  if (designated === 'all' || designated === 'some') await designate(gA, id);
  if (designated === 'all') await designate(gB, id);
  const accountId = (await db('PartnerBillingAccount').where({ subjectType: 'gym_owner', subjectId: id }).first()).id;
  return { subjectType: 'gym_owner', subjectId: id, gA, gB, accountId };
}
const subscribe = (p, planVersionId) => api('POST', `${B}/subscriptions`, A.billing, { subjectType: p.subjectType, subjectId: p.subjectId, planVersionId, billingPeriod: 'monthly' });
const trial = (p, planVersionId) => api('POST', `${B}/subscriptions/trial`, A.billing, { subjectType: p.subjectType, subjectId: p.subjectId, planVersionId, billingPeriod: 'monthly' });
const order = (p, addOnVersionId) => api('POST', `${X}/orders`, A.billing, { subjectType: p.subjectType, subjectId: p.subjectId, addOnVersionId });
const grant = (p, extra = {}) => ({ subjectType: p.subjectType, subjectId: p.subjectId, planVersionId: K.gymPlan, source: 'comp', endsAt: new Date(Date.now() + 30 * 86400000).toISOString(), ...extra });
const subsOf = accountId => db('PartnerSubscription').where({ billingAccountId: accountId });
/** The owner's designation at one gym ends with no successor: that gym is undecided, so account-wide authority is gone. */
const undecide = async gymId => { await db('PartnerGymBillingOwner').where({ gymId }).whereNull('endsAt').update({ endsAt: new Date() }); partnerPlanService.invalidate(); };
/** Issue an invoice and pay it in full: recorded and verified by two TEST verifiers, approved by a third. */
async function payInvoice(invoiceId) {
  const issued = ok(await api('POST', `${B}/invoices/${invoiceId}/issue`, A.billing)).invoice;
  const notice = ok(await api('POST', `${B}/invoices/${invoiceId}/payment-notices`, A.verifier, { amountTzs: issued.totalTzs, method: 'bank_transfer', reference: `AUREF${Date.now()}${tag()}`, paidOn: new Date().toISOString().slice(0, 10) }), 201).notice;
  ok(await api('POST', `${B}/payment-notices/${notice.id}/verify`, A.verifier2, {}));
  ok(await api('POST', `${B}/payment-notices/${notice.id}/decide`, A.approver, { decision: 'approve' }));
}
const settled = p => Promise.race([p.then(() => true, () => true), new Promise(r => setTimeout(() => r(false), 400))]);

function on() {
  for (const f of FLAGS) process.env[f] = '1';
  partnerPlanService.invalidate();
}

before(async () => {
  const admin = async acl => { const id = await user('admin', { portalUser: true, aclPermissions: acl }); return { sub: id, userType: 'admin', portalUser: true, aclPermissions: acl }; };
  A.billing = await admin(['partner_billing']);
  A.verifier = await admin(['partner_billing_verify']);
  A.verifier2 = await admin(['partner_billing_verify']);
  A.approver = await admin(['partner_billing_approve']);
  A.adjMaker = await admin(['partner_finance_adjust']);
  A.adjApprover = await admin(['partner_finance_approve']);
  A.cfgMaker = await admin(['partner_commercial']);
  A.cfgChecker = await admin(['partner_commercial_approve']);
  // Finance staff holding every commercial and billing permission at once: still not a commercial owner.
  A.allPowers = await admin(['partner_billing', 'partner_commercial', 'partner_finance_adjust', 'partner_billing_verify']);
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
  await finance('billing_policy_publish', { rules: PROPOSED_TEST_POLICY }, { config: true });
  await finance('tax_policy_publish', { jurisdiction: TAX, treatment: 'standard', rateBps: 1800, pricesIncludeTax: false, level: 'line', rounding: 'half_up' }, { config: true });
  // TEST plans and products (not real prices).
  K.gymPlan = await plan('gym', { monthly: 20000 }, 45, { 'gym.locations': 1 });
  K.trainerPlan = await plan('trainer', { monthly: 15000 }, 45);
  // An entitlement add-on (one more location: account-wide capacity).
  const cap = ok(await api('POST', `${X}/catalogue`, A.cfgMaker, { key: `au.cap_${tag()}`, name: `AU capacity ${tag()}`, family: 'capacity', partnerTypes: ['gym'] }), 201).addOn;
  made.addOns.push(cap.id);
  K.capacity = ok(await api('POST', `${X}/catalogue/${cap.id}/versions`, A.cfgMaker, { kind: 'additive_capacity', grants: { limits: { 'gym.locations': 1 } }, mergeMethod: 'add', billingModel: 'recurring', billingPeriod: 'monthly' }), 201).version.id;
  await finance('addon_version_publish', { versionId: K.capacity }, { config: true });
  await finance('addon_price_set', { addOnVersionId: K.capacity, billingPeriod: 'monthly', priceTzs: 3000 }, { config: true });
  // A usage-only product: a prepaid pack of a TEST meter, granting no entitlement.
  const key = `au.meter_${tag()}`;
  const m = ok(await api('POST', `${U}/meters`, A.cfgMaker, { key, name: `AU meter ${tag()}`, partnerTypes: ['gym'], unit: 'unit', sourceSystem: 'spec', sourceEventType: 'unit_used' }), 201).meter;
  made.meters.push(m.id); K.meter = m.id;
  const mv = ok(await api('POST', `${U}/meters/${m.id}/versions`, A.cfgMaker, { implementationStatus: 'implemented', billable: true, quantityPrecision: 0, completionRule: 'completed', reconciliationPolicy: 'internal_record' }), 201).version;
  await finance('usage_meter_version_publish', { versionId: mv.id }, { config: true });
  const pack = ok(await api('POST', `${X}/catalogue`, A.cfgMaker, { key: `au.pack_${tag()}`, name: `AU pack ${tag()}`, family: 'engagement', partnerTypes: ['gym'] }), 201).addOn;
  made.addOns.push(pack.id);
  K.pack = ok(await api('POST', `${X}/catalogue/${pack.id}/versions`, A.cfgMaker, { kind: 'consumption_pack', grants: { meters: { [key]: 100 } }, mergeMethod: 'none', billingModel: 'one_time', durationDays: 30, maxQuantity: 3 }), 201).version.id;
  await finance('addon_version_publish', { versionId: K.pack }, { config: true });
  await finance('addon_price_set', { addOnVersionId: K.pack, billingPeriod: 'one_time', priceTzs: 5000 }, { config: true });
});
beforeEach(() => on());

after(async () => {
  for (const f of FLAGS) delete process.env[f];
  // An isolated CI database: this file's TEST rows are removed (newest dependants first) so later specs that count plans,
  // meters or policies see only their own. Each step is tolerant: a table a module does not have is skipped.
  const staff = made.users;
  const accounts = await db('PartnerBillingAccount').whereIn('subjectId', staff).pluck('id');
  const finReq = await db('PartnerFinancialRequest').whereIn('requestedBy', staff).pluck('id');
  const comReq = await db('PartnerCommercialRequest').whereIn('requestedBy', staff).pluck('id');
  const addOnVersions = await db('PartnerAddOnVersion').whereIn('addOnId', made.addOns).pluck('id');
  const planVersions = await db('PartnerPlanVersion').whereIn('planId', made.plans).pluck('id');
  const invoices = db('PartnerInvoice').whereIn('billingAccountId', accounts).select('id');
  const steps = [
    () => db('PartnerAddOnEvent').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('addOnId', made.addOns).orWhereIn('actorId', staff)).del(),
    () => db('PartnerAddOnOrder').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerUsagePackEvent').whereIn('packId', db('PartnerUsagePack').whereIn('addOnInstanceId', db('PartnerAddOnInstance').whereIn('billingAccountId', accounts).select('id')).select('id')).del(),
    () => db('PartnerUsagePack').whereIn('addOnInstanceId', db('PartnerAddOnInstance').whereIn('billingAccountId', accounts).select('id')).del(),
    () => db('PartnerBillingEvent').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('actorId', staff).orWhereIn('refId', finReq)).del(),
    () => db('PartnerBillingNotification').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerCreditEntry').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerPaymentAllocation').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerPaymentNotice').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerInvoiceLine').whereIn('invoiceId', invoices).del(),
    () => db('PartnerCharge').whereIn('billingAccountId', accounts).update({ invoiceId: null }),
    () => db('PartnerInvoice').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerCharge').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerAddOnInstance').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerEntitlementOverride').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerCohortMember').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerCommercialArrangement').whereIn('requestedBy', staff).del(),
    () => db('PartnerCohort').whereIn('createdBy', staff).del(),
    () => db('PartnerSubscriptionEvent').where(b => b.whereIn('actor', staff).orWhereIn('approver', staff).orWhereIn('requestId', comReq)).del(),
    () => db('PartnerSubscription').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerGymBillingOwner').whereIn('gymId', made.gyms).del(),
    () => db('PartnerAddOnPrice').whereIn('addOnVersionId', addOnVersions).del(),
    () => db('PartnerAddOnVersion').whereIn('id', addOnVersions).del(),
    () => db('PartnerAddOn').whereIn('id', made.addOns).del(),
    () => db('PartnerUsageRateVersion').whereIn('meterId', made.meters).del(),
    () => db('PartnerUsageMeterVersion').whereIn('meterId', made.meters).del(),
    () => db('PartnerUsageMeter').whereIn('id', made.meters).del(),
    () => db('PartnerPlanPrice').whereIn('planVersionId', planVersions).del(),
    () => db('PartnerPlanVersion').whereIn('id', planVersions).del(),
    () => db('PartnerPlan').whereIn('id', made.plans).del(),
    () => db('PartnerTaxPolicyVersion').whereIn('requestedBy', staff).del(),
    () => db('PartnerBillingPolicyVersion').whereIn('requestedBy', staff).del(),
    () => db('PartnerFinancialRequest').whereIn('id', finReq).del(),
    () => db('PartnerCommercialRequest').whereIn('id', comReq).del(),
    () => db('PartnerTaxJurisdictionAssignment').whereIn('billingAccountId', accounts).del(),
    () => db('PartnerBillingAccount').whereIn('id', accounts).del(),
    () => db('AuditLog').whereIn('actor', staff).del(),
    () => db('User').whereIn('id', staff).del(),
    () => db('Gym').whereIn('id', made.gyms).del(),
  ];
  const left = [];
  for (const [n, step] of steps.entries()) { try { await step(); } catch (err) { left.push(`${n}: ${err.message.split('\n')[0].slice(-140)}`); } }
  if (left.length) console.log(`[spec cleanup] skipped: ${left.join(' | ')}`);
  await new Promise(r => server.close(r));
  await db.destroy();
});

// ── 1. Fully designated owner ───────────────────────────────────────────────
test('P7.0 §2 (1): an owner designated at every gym may be given a paid plan, a trial, a grant and an entitlement add-on by an admin', async () => {
  const paid = await owner('all');
  const s = ok(await subscribe(paid, K.gymPlan), 201);
  assert.equal(s.subscription.status, 'payment_pending');
  const tried = await owner('all');
  assert.equal(ok(await trial(tried, K.gymPlan), 201).subscription.status, 'trialing');
  const granted = await owner('all');
  await commercial('subscription_grant', grant(granted));
  assert.equal((await subsOf(granted.accountId).first()).status, 'active');
  ok(await order(granted, K.capacity), 201);
  await commercial('override_grant', { subjectType: 'gym_owner', subjectId: granted.subjectId, key: 'limit:gym.locations', value: 5 });
  await finance('one_time_charge', { subjectType: 'gym_owner', subjectId: granted.subjectId, description: 'TEST onboarding service', unitPriceTzs: 10000 });
});

// ── 2. Partly designated owner ──────────────────────────────────────────────
test('P7.0 §2 (2): an owner designated at only some gyms gets usage-only products, never an account-wide plan, grant, override, add-on or charge', async () => {
  const p = await owner('some');
  refused(await subscribe(p, K.gymPlan));
  refused(await trial(p, K.gymPlan));
  refused(await order(p, K.capacity));
  refused(await fileCommercial('subscription_grant', grant(p)));
  refused(await fileCommercial('override_grant', { subjectType: 'gym_owner', subjectId: p.subjectId, key: 'feature:gym.member_messaging', value: true }));
  refused(await fileCommercial('arrangement_create', { scope: 'account', subjectType: 'gym_owner', subjectId: p.subjectId, kind: 'feature_grant', title: 'Spec grant', terms: { limits: { 'gym.locations': 3 } }, startBasis: 'fixed', startsAt: new Date().toISOString() }));
  refused(await fileFinance('one_time_charge', { subjectType: 'gym_owner', subjectId: p.subjectId, description: 'TEST service', unitPriceTzs: 10000 }));
  // The same refusal for a finance user who holds every commercial and billing permission at once.
  refused(await api('POST', `${B}/subscriptions`, A.allPowers, { subjectType: 'gym_owner', subjectId: p.subjectId, planVersionId: K.gymPlan, billingPeriod: 'monthly' }));
  assert.equal((await subsOf(p.accountId)).length, 0, 'no subscription was created');
  // Usage-only products (OD-1): a prepaid pack, ordered or granted. Usage is funded only at the designated gym.
  ok(await order(p, K.pack), 201);
  await finance('addon_grant', { subjectType: 'gym_owner', subjectId: p.subjectId, addOnVersionId: K.pack, source: 'complimentary' }, { config: true });
  // Taking something away is not a commitment: an override that switches a feature off can still be asked for.
  ok(await fileCommercial('override_grant', { subjectType: 'gym_owner', subjectId: p.subjectId, key: 'feature:gym.member_messaging', value: false }), 201);
});

// ── 3. Undesignated owner ───────────────────────────────────────────────────
test('P7.0 §2 (3): an owner designated at no gym gets nothing new from an admin, not even a usage pack; joining a granting cohort is refused', async () => {
  const p = await owner('none');
  refused(await subscribe(p, K.gymPlan));
  refused(await trial(p, K.gymPlan));
  refused(await order(p, K.pack));
  refused(await fileFinance('addon_grant', { subjectType: 'gym_owner', subjectId: p.subjectId, addOnVersionId: K.pack, source: 'complimentary' }, { config: true }));
  refused(await fileCommercial('arrangement_create', { scope: 'account', subjectType: 'gym_owner', subjectId: p.subjectId, kind: 'plan_grant', title: 'Spec plan grant', terms: { planVersionId: K.gymPlan }, startBasis: 'fixed', startsAt: new Date().toISOString() }));
  // A cohort carrying a plan grant: an undesignated owner may not join it, and a new grant to a cohort that already has
  // an undesignated member is refused too.
  const cohort = ok(await api('POST', `${C}/cohorts`, A.cfgMaker, { key: `au_${tag()}`, name: 'AU cohort', partnerTypes: ['gym'] }), 201).cohort;
  const member = await owner('all');
  await commercial('cohort_member_add', { cohortId: cohort.id, subjectType: 'gym_owner', subjectId: member.subjectId });
  await commercial('arrangement_create', { scope: 'cohort', cohortId: cohort.id, kind: 'plan_grant', title: 'Spec cohort grant', terms: { planVersionId: K.gymPlan }, startBasis: 'fixed', startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 30 * 86400000).toISOString() });
  refused(await fileCommercial('cohort_member_add', { cohortId: cohort.id, subjectType: 'gym_owner', subjectId: p.subjectId }));
  const plain = ok(await api('POST', `${C}/cohorts`, A.cfgMaker, { key: `au_${tag()}`, name: 'AU plain cohort', partnerTypes: ['gym'] }), 201).cohort;
  await commercial('cohort_member_add', { cohortId: plain.id, subjectType: 'gym_owner', subjectId: p.subjectId }); // grants nothing: allowed
  const r = await fileCommercial('arrangement_create', { scope: 'cohort', cohortId: plain.id, kind: 'feature_grant', title: 'Spec cohort features', terms: { limits: { 'gym.locations': 2 } }, startBasis: 'fixed', startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 30 * 86400000).toISOString() });
  refused(r); assert.equal(r.body.cohortMembersRefused, true);
  assert.equal((await subsOf(p.accountId)).length, 0);
  assert.equal(await db('PartnerAddOnInstance').where({ billingAccountId: p.accountId }).first(), undefined);
});

// ── 4. Trainers and vendors ─────────────────────────────────────────────────
test('P7.0 §2 (4): a trainer or vendor is their own billing account: admin plans, grants and charges are unaffected', async () => {
  const t = await user('trainer');
  ok(await api('POST', `${B}/accounts/tax-jurisdiction`, A.billing, { subjectType: 'trainer', subjectId: t, jurisdiction: TAX }));
  ok(await subscribe({ subjectType: 'trainer', subjectId: t }, K.trainerPlan), 201);
  const t2 = await user('trainer');
  await commercial('subscription_grant', { subjectType: 'trainer', subjectId: t2, planVersionId: K.trainerPlan, source: 'comp', endsAt: new Date(Date.now() + 30 * 86400000).toISOString() });
  const v = await user('vendor', { approvalStatus: 'approved' });
  ok(await api('POST', `${B}/accounts/tax-jurisdiction`, A.billing, { subjectType: 'vendor', subjectId: v, jurisdiction: TAX }));
  await finance('one_time_charge', { subjectType: 'vendor', subjectId: v, description: 'TEST vendor service', unitPriceTzs: 8000 });
});

// ── 5. Paid and complimentary plans by an admin ─────────────────────────────
test('P7.0 §2 (5): paid and complimentary plans follow one rule: a complimentary or promotional grant needs the same authority as a paid one', async () => {
  const p = await owner('some');
  for (const source of ['comp', 'promo']) refused(await fileCommercial('subscription_grant', grant(p, { source })));
  refused(await subscribe(p, K.gymPlan));
  // Once every gym is designated, both are possible (one at a time: one live subscription per account).
  await designate(p.gB, p.subjectId);
  await commercial('subscription_grant', grant(p, { source: 'promo' }));
  const live = await subsOf(p.accountId).whereIn('status', ['active', 'trialing']).first();
  assert.equal(live.source, 'promo');
});

// ── 6. Existing protected commitments ───────────────────────────────────────
test('P7.0 §2 (6): when designation is lost, existing subscriptions and protected promises stay; they can be reduced or ended, not extended', async () => {
  const p = await owner('all');
  const sub = await commercial('subscription_grant', grant(p));
  const arr = await commercial('arrangement_create', { scope: 'account', subjectType: 'gym_owner', subjectId: p.subjectId, kind: 'feature_grant', title: 'Spec founding promise', terms: { limits: { 'gym.locations': 4 } }, startBasis: 'fixed', startsAt: new Date().toISOString(), protected: true, agreementRef: 'SPEC-AGR-1' });
  // The designation at gym B ends with no successor (gym B is undecided). A gym billed to ANOTHER owner would not remove
  // the owner's authority over their own account (P6.1 §3); an undecided gym does.
  await undecide(p.gB);
  assert.equal((await db('PartnerSubscription').where({ id: sub.targetId }).first()).status, 'active', 'the existing subscription is kept');
  assert.equal((await db('PartnerCommercialArrangement').where({ id: arr.targetId }).first()).status, 'approved', 'the protected promise is kept');
  // An increase is refused…
  refused(await fileCommercial('subscription_extend', { subscriptionId: sub.targetId, endsAt: new Date(Date.now() + 90 * 86400000).toISOString() }));
  refused(await order(p, K.capacity));
  refused(await fileFinance('addon_grant', { subjectType: 'gym_owner', subjectId: p.subjectId, addOnVersionId: K.capacity, source: 'complimentary' }, { config: true }));
  refused(await fileCommercial('arrangement_amend', { arrangementId: arr.targetId, changes: { terms: { limits: { 'gym.locations': 6 } } }, documentRef: 'SPEC-DOC-2' }, new Date(Date.now() + 86400000).toISOString()));
  // …a reduction or an end is not a commitment (protected promises still need their document).
  ok(await fileCommercial('arrangement_end', { arrangementId: arr.targetId, endsAt: new Date(Date.now() + 86400000).toISOString(), documentRef: 'SPEC-DOC-3' }), 201);
  ok(await fileCommercial('subscription_cancel', { subscriptionId: sub.targetId }), 201);
});

// ── 7. Concurrent designation changes ───────────────────────────────────────
test('P7.0 §2 (7): a designation change in flight makes an admin action wait, then it is refused; an approval re-reads authority under the locks', async () => {
  const p = await owner('all');
  const trx = await db.transaction();
  let pending;
  try {
    await partnerPlanService.lockGymBillingOwner(trx, p.gB);
    pending = subscribe(p, K.gymPlan);
    assert.equal(await settled(pending), false, 'the admin subscription waits for the designation change');
    await trx('PartnerGymBillingOwner').where({ gymId: p.gB }).whereNull('endsAt').update({ endsAt: new Date() });
    await trx.commit();
  } catch (err) { await trx.rollback(); throw err; }
  refused(await pending);
  assert.equal((await subsOf(p.accountId)).length, 0, 'nothing was created');
  // Filed while authorised; at approval the owner is no longer designated everywhere: refused, still pending, nothing made.
  await designate(p.gB, p.subjectId);
  const filed = ok(await fileCommercial('subscription_grant', grant(p)), 201).request;
  const filedCharge = ok(await fileFinance('one_time_charge', { subjectType: 'gym_owner', subjectId: p.subjectId, description: 'TEST service', unitPriceTzs: 10000 }), 201).request;
  await db('PartnerGymBillingOwner').where({ gymId: p.gA }).whereNull('endsAt').update({ endsAt: new Date() });
  refused(await decideCommercial(filed.id));
  assert.equal((await db('PartnerCommercialRequest').where({ id: filed.id }).first()).status, 'pending');
  refused(await decideFinance(filedCharge.id));
  assert.equal((await db('PartnerFinancialRequest').where({ id: filedCharge.id }).first()).status, 'pending');
  assert.equal((await subsOf(p.accountId)).length, 0);
  assert.equal(await db('PartnerCharge').where({ billingAccountId: p.accountId, sourceType: 'one_time' }).first(), undefined);
  // Designated again, the same approvals go through.
  await designate(p.gA, p.subjectId);
  ok(await decideCommercial(filed.id));
  ok(await decideFinance(filedCharge.id));
});

// ── 8. Authorised historical financial processing ───────────────────────────
test('P7.0 §2 (8): an existing invoice of an owner who has since lost designation is still issued, paid, verified and applied', async () => {
  const p = await owner('all');
  const s = ok(await subscribe(p, K.gymPlan), 201);
  const invoiceId = s.invoice?.id ?? (await db('PartnerInvoice').where({ billingAccountId: p.accountId }).first()).id;
  await undecide(p.gA); // the owner no longer holds account-wide authority
  refused(await subscribe(p, K.gymPlan)); // a new commitment is refused on authority first
  refused(await order(p, K.capacity));
  const issued = ok(await api('POST', `${B}/invoices/${invoiceId}/issue`, A.billing)).invoice;
  const notice = ok(await api('POST', `${B}/invoices/${invoiceId}/payment-notices`, A.verifier, { amountTzs: issued.totalTzs, method: 'bank_transfer', reference: `AUREF${Date.now()}`, paidOn: new Date().toISOString().slice(0, 10) }), 201).notice;
  ok(await api('POST', `${B}/payment-notices/${notice.id}/verify`, A.verifier2, {}));
  ok(await api('POST', `${B}/payment-notices/${notice.id}/decide`, A.approver, { decision: 'approve' }));
  assert.equal((await db('PartnerInvoice').where({ id: invoiceId }).first()).status, 'paid');
  assert.equal((await db('PartnerSubscription').where({ id: s.subscription.id }).first()).status, 'active', 'the obligation it paid for is applied');
});

// ── Independent re-review (30 Dec 2026): H-1, M-1, M-2, M-3, L-1, L-2 ──────────
test('P7.0 §2 re-review: no request field switches the check off; debits, resumes, cleared downgrades, restarting amendments, later period ends and account allowances are held to authority', async () => {
  // H-1: a body field named `authorize` never replaces the check.
  const some = await owner('some');
  for (const authorize of [true, {}, 'yes', 1]) {
    refused(await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'gym_owner', subjectId: some.subjectId, planVersionId: K.gymPlan, billingPeriod: 'monthly', authorize }));
    refused(await api('POST', `${B}/subscriptions/trial`, A.billing, { subjectType: 'gym_owner', subjectId: some.subjectId, planVersionId: K.gymPlan, billingPeriod: 'monthly', authorize }));
    refused(await api('POST', `${X}/orders`, A.billing, { subjectType: 'gym_owner', subjectId: some.subjectId, addOnVersionId: K.capacity, authorize }));
  }
  assert.equal((await subsOf(some.accountId)).length, 0);
  // M-1: a new debit adjustment is a new commitment (one restoring what a reversed payment left owed is not; P5c specs).
  const none = await owner('none');
  refused(await fileFinance('debit_adjustment', { subjectType: 'gym_owner', subjectId: none.subjectId, description: 'TEST debit', amountTzs: 5000 }));
  // L-2: free usage given to one account needs usage-scoped authority; a partly designated owner has it (OD-1).
  refused(await fileFinance('usage_allowance_set', { meterId: K.meter, sourceType: 'account', sourceId: none.accountId, quantity: 50 }, { config: true }));
  ok(await fileFinance('usage_allowance_set', { meterId: K.meter, sourceType: 'account', sourceId: some.accountId, quantity: 50 }, { config: true }), 201);

  // A fully designated owner with a paid, active plan and a paid, recurring add-on.
  const p = await owner('all');
  const s = ok(await subscribe(p, K.gymPlan), 201);
  await payInvoice(s.invoice?.id ?? (await db('PartnerInvoice').where({ billingAccountId: p.accountId }).first()).id);
  assert.equal((await db('PartnerSubscription').where({ id: s.subscription.id }).first()).status, 'active');
  const o = ok(await order(p, K.capacity), 201);
  await payInvoice(o.invoice.id);
  const instanceId = o.instance?.id ?? o.addOn?.id ?? (await db('PartnerAddOnInstance').where({ billingAccountId: p.accountId }).first()).id;
  ok(await api('POST', `${B}/subscriptions/${s.subscription.id}/cancel`, A.billing, { reason: 'Spec: partner asked to stop' }));
  ok(await api('POST', `${X}/instances/${instanceId}/cancel`, A.billing, { reason: 'Spec: partner asked to stop' }));
  // Grants for the amendment checks: one waits for the partner's activation date, one has started on fixed dates.
  const waiting = await commercial('arrangement_create', { scope: 'account', subjectType: 'gym_owner', subjectId: p.subjectId, kind: 'feature_grant', title: 'Spec waiting grant', terms: { limits: { 'gym.locations': 3 } }, startBasis: 'activation', durationDays: 90 });
  const running = await commercial('arrangement_create', { scope: 'account', subjectType: 'gym_owner', subjectId: p.subjectId, kind: 'feature_grant', title: 'Spec running grant', terms: { limits: { 'gym.locations': 2 } }, startBasis: 'fixed', startsAt: new Date(Date.now() - 86400000).toISOString(), endsAt: new Date(Date.now() + 60 * 86400000).toISOString() });
  await undecide(p.gB);
  // M-2: withdrawing a booked cancellation renews the commitment: refused for an admin as it is for the partner.
  refused(await api('POST', `${B}/subscriptions/${s.subscription.id}/resume`, A.billing, {}));
  refused(await api('POST', `${X}/instances/${instanceId}/resume`, A.billing, {}));
  assert.equal((await db('PartnerSubscription').where({ id: s.subscription.id }).first()).cancelAtPeriodEnd, true, 'still ends at the period end');
  // L-1: a later period end is more time on the plan; an earlier one is a correction.
  const end = new Date((await db('PartnerSubscription').where({ id: s.subscription.id }).first()).currentPeriodEnd);
  refused(await fileFinance('subscription_period_correction', { subscriptionId: s.subscription.id, currentPeriodEnd: new Date(+end + 30 * 86400000).toISOString() }));
  ok(await fileFinance('subscription_period_correction', { subscriptionId: s.subscription.id, currentPeriodEnd: new Date(+end - 86400000).toISOString() }), 201);
  // M-3: an amendment restarts the grant from its effective date, so even a title change to a grant that has not started
  // is held to authority; bringing forward the known end of a grant that has started is not.
  const soon = new Date(Date.now() + 86400000).toISOString();
  refused(await fileCommercial('arrangement_amend', { arrangementId: waiting.targetId, changes: { title: 'Spec renamed' }, documentRef: 'SPEC-DOC-4' }, soon));
  ok(await fileCommercial('arrangement_amend', { arrangementId: running.targetId, changes: { endsAt: new Date(Date.now() + 10 * 86400000).toISOString() }, documentRef: 'SPEC-DOC-5' }, soon), 201);
  // Clearing a booked downgrade keeps the higher price: refused for an admin without the owner's authority.
  await designate(p.gB, p.subjectId);
  ok(await api('POST', `${B}/subscriptions/${s.subscription.id}/resume`, A.billing, {}));
  const low = await plan('gym', { monthly: 10000 }, 30, { 'gym.locations': 1 });
  ok(await api('POST', `${B}/subscriptions/${s.subscription.id}/scheduled-change`, A.billing, { planVersionId: low }));
  await undecide(p.gB);
  refused(await api('POST', `${B}/subscriptions/${s.subscription.id}/scheduled-change`, A.billing, { planVersionId: null }));
  assert.equal((await db('PartnerSubscription').where({ id: s.subscription.id }).first()).pendingPlanVersionId, low, 'the booked downgrade stands');
});
