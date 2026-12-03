// Partner monetisation · P4b Modular add-ons (docs/partner-addons-api.md).
// - Off by default; every route 404 while PARTNER_ADDONS is off; the resolver ignores add-ons then.
// - A version is checked against the feature registry, approved by a second person (never its drafter), and
//   immutable afterwards. Planned and metered add-ons cannot be published.
// - A partner on the FREE default plan can buy an eligible add-on without any paid subscription.
// - No second payment engine: an order is a charge on an invoice, paid by a verified and approved notice,
//   and the add-on starts exactly once.
// - Entitlements merge: a feature is granted, a limit is added to (× quantity) or raised; nothing is taken away.
// - Eligibility, dependencies, incompatibility, quantity rules. Complimentary and promotional grants by approval.
// - Lifecycle: one-time and time-limited expiry, recurring renewal, grace, cancellation, retirement.
// - Nothing is restricted, and nothing is metered: usage charging stays unbuilt.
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
import { partnerBillingService as billing, partnerBillingLifecycle as lifecycle, partnerAddOnService as addOns, partnerPlanService } from '../src/bootstrap/services.mjs';
import { PROPOSED_TEST_POLICY, periodEnd, CHARGE_SOURCES, FUTURE_CHARGE_SOURCES } from '../src/shared/partner-billing.mjs';
import { normaliseAddOnVersion, applyAddOns, checkEligibility, canMoveAddOn, ADDON_KINDS, SELLABLE_ADDON_KINDS, ADDON_TRANSITIONS } from '../src/shared/partner-addons.mjs';
import * as flagFns from '../src/shared/feature-flags.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'partner add-on specs run only with FITFLEX_USE_CI_DB=1');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const tag = () => randomUUID().replace(/-/g, '').slice(0, 8);
const DAY = 86_400_000;
const FLAGS = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_PLANS_ENFORCE', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS', 'PARTNER_BILLING_JOBS', 'PARTNER_BILLING_NOTIFICATIONS', 'PARTNER_ADDONS'];
const C = '/admin/partner-commercial'; const B = '/admin/partner-billing'; const X = '/admin/partner-addons';
const today = () => new Date().toISOString().slice(0, 10);
const made = { users: [], plans: [], addOns: [] };
const A = {}; const P = {}; const PLAN = {};
let server; let base;

async function user(userType, extra = {}) {
  const id = uid(userType.slice(0, 3));
  await db('User').insert({ id, userType, displayName: `PA ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function api(method, url, claims, body) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await res.text();
  let parsed = raw;
  try { parsed = JSON.parse(raw); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
const get = (url, claims = A.view) => api('GET', `${X}${url}`, claims);
const post = (url, body, claims = A.cfgMaker) => api('POST', `${X}${url}`, claims, body ?? {});
const bill = (url, body, claims = A.billing) => api('POST', `${B}${url}`, claims, body ?? {});
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
/** A request on the shared two-person engine: configuration kinds by the commercial maker / approver, finance kinds by finance. */
async function approved(kind, payload, { reason = 'Spec add-on reason', finance = false } = {}) {
  const r = ok(await bill('/requests', { kind, payload, reason }, finance ? A.adjMaker : A.cfgMaker), 201);
  return ok(await bill(`/requests/${r.request.id}/decide`, { decision: 'approve' }, finance ? A.adjApprover : A.cfgChecker)).request;
}
async function commercial(kind, payload) {
  const r = await api('POST', `${C}/requests`, A.cfgMaker, { kind, payload, reason: 'Spec commercial reason' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const d = await api('POST', `${C}/requests/${r.body.request.id}/decision`, A.cfgChecker, { decision: 'approve' });
  assert.equal(d.status, 200, JSON.stringify(d.body));
}
async function plan(partnerType, rank, entitlements) {
  const created = await api('POST', `${C}/plans`, A.cfgMaker, { partnerType, key: `pa_${tag()}`, name: `PA ${partnerType} r${rank}`, rank });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  made.plans.push(created.body.plan.id);
  const draft = await api('POST', `${C}/plans/${created.body.plan.id}/versions`, A.cfgMaker, { priceTzs: 0, billingPeriod: null, entitlements });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  await commercial('plan_version_publish', { versionId: draft.body.version.id });
  return { planId: created.body.plan.id, versionId: draft.body.version.id };
}
const partner = async (userType, { jurisdiction = 'TZ-PATEST', limitedPlan = null } = {}) => {
  const id = await user(userType, userType === 'vendor' ? { approvalStatus: 'approved' } : {});
  const subjectType = { trainer: 'trainer', vendor: 'vendor', gym_operator: 'gym_owner' }[userType];
  if (jurisdiction) ok(await bill('/accounts/tax-jurisdiction', { subjectType, subjectId: id, jurisdiction }));
  // A plan with real limits, given by an arrangement, so that what an add-on adds can be seen. (The free default plan gives everything.)
  if (limitedPlan) await commercial('arrangement_create', { scope: 'account', subjectType, subjectId: id, kind: 'plan_grant', terms: { planVersionId: limitedPlan }, startsAt: new Date(Date.now() - DAY).toISOString(), title: `PA plan ${tag()}` });
  partnerPlanService.invalidate();
  return { subjectType, subjectId: id, claims: { sub: id, userType } };
};
const accountId = async p => (await db('PartnerBillingAccount').where({ subjectType: p.subjectType, subjectId: p.subjectId }).first()).id;
/** A published add-on with prices → { addOnId, versionId }. */
async function addOn(body, { partnerTypes = ['trainer'], prices = {}, family = 'capacity', publish = true } = {}) {
  const a = ok(await post('/catalogue', { key: `pa.${tag()}`, name: `PA add-on ${tag()}`, family, partnerTypes }), 201).addOn;
  made.addOns.push(a.id);
  const v = ok(await post(`/catalogue/${a.id}/versions`, body), 201).version;
  if (publish) {
    await approved('addon_version_publish', { versionId: v.id });
    for (const [billingPeriod, priceTzs] of Object.entries(prices)) await approved('addon_price_set', { addOnVersionId: v.id, billingPeriod, priceTzs });
  }
  return { addOnId: a.id, versionId: v.id, key: a.key };
}
const order = (p, versionId, extra = {}, claims = A.billing) => api('POST', `${X}/orders`, claims, { subjectType: p.subjectType, subjectId: p.subjectId, addOnVersionId: versionId, ...extra });
let refSeq = 0;
/** Issue the invoice and pay it in full: recorded, verified and approved by three different people. */
async function payInvoice(invoiceId, amountTzs = null) {
  const issued = ok(await bill(`/invoices/${invoiceId}/issue`)).invoice;
  const notice = ok(await bill(`/invoices/${invoiceId}/payment-notices`, { amountTzs: amountTzs ?? issued.totalTzs, method: 'bank_transfer', reference: `PAREF${Date.now()}${refSeq += 1}`, paidOn: today() }, A.verifier), 201).notice;
  ok(await bill(`/payment-notices/${notice.id}/verify`, {}, A.verifier2));
  return ok(await bill(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, A.approver));
}
const resolve = async (p) => { partnerPlanService.invalidate(); return partnerPlanService.resolve(p.subjectType, p.subjectId); };
const inst = id => db('PartnerAddOnInstance').where({ id }).first();
const run = (at, ...ids) => lifecycle.runLifecycle({ at, subscriptionIds: [], addOnInstanceIds: ids });

function on() {
  for (const f of FLAGS) delete process.env[f];
  for (const f of FLAGS.filter(x => x !== 'PARTNER_PLANS_ENFORCE')) process.env[f] = '1';
  partnerPlanService.invalidate();
}
before(async () => {
  for (const f of FLAGS) delete process.env[f];
  const admin = async (acl) => { const id = await user('admin', acl ? { portalUser: true, aclPermissions: acl } : {}); return { sub: id, userType: 'admin', ...(acl ? { portalUser: true, aclPermissions: acl } : {}) }; };
  A.view = await admin(['partner_finance_view']);
  A.billing = await admin(['partner_billing']);
  A.verifier = await admin(['partner_billing_verify']);
  A.verifier2 = await admin(['partner_billing_verify']);
  A.approver = await admin(['partner_billing_approve']);
  A.adjMaker = await admin(['partner_finance_adjust']);
  A.adjApprover = await admin(['partner_finance_approve']);
  A.cfgMaker = await admin(['partner_commercial']);
  A.cfgChecker = await admin(['partner_commercial_approve']);
  A.cfgBoth = await admin(['partner_commercial', 'partner_commercial_approve']);
  A.reader = await admin(['partner_plans']);
  A.payments = await admin(['payments']);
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
  await approved('billing_policy_publish', { rules: PROPOSED_TEST_POLICY });
  await approved('tax_policy_publish', { jurisdiction: 'TZ-PATEST', treatment: 'standard', rateBps: 1800, pricesIncludeTax: false });
  // A plan with real limits (5 clients, no plan builder) and a higher one, for trainers.
  PLAN.small = await plan('trainer', 10, { features: { 'trainer.profile': true, 'trainer.schedule': true }, limits: { 'trainer.clients': 5 } });
  PLAN.big = await plan('trainer', 30, { features: { 'trainer.profile': true, 'trainer.schedule': true, 'trainer.plan_builder': true }, limits: { 'trainer.clients': 50 } });
});
beforeEach(on);
after(async () => {
  for (const f of FLAGS) delete process.env[f];
  const staff = made.users;
  const accounts = await db('PartnerBillingAccount').whereIn('subjectId', staff).pluck('id');
  const finReq = await db('PartnerFinancialRequest').whereIn('requestedBy', staff).pluck('id');
  const comReq = await db('PartnerCommercialRequest').whereIn('requestedBy', staff).pluck('id');
  const invoicesOf = await db('PartnerInvoice').whereIn('billingAccountId', accounts).pluck('id');
  const versions = await db('PartnerAddOnVersion').whereIn('addOnId', made.addOns).pluck('id');
  await db('PaymentRequest').whereIn('memberId', staff).del();
  await db('PartnerBillingNotification').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingEvent').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('actorId', staff).orWhereIn('refId', finReq)).del();
  await db('PartnerAddOnEvent').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('addOnId', made.addOns)).del();
  await db('PartnerAddOnOrder').whereIn('billingAccountId', accounts).del();
  await db('PartnerFinancialAdjustment').whereIn('billingAccountId', accounts).del();
  await db('PartnerCreditEntry').whereIn('billingAccountId', accounts).del();
  await db('PartnerPaymentAllocation').whereIn('billingAccountId', accounts).del();
  await db('PartnerPaymentNotice').whereIn('billingAccountId', accounts).del();
  await db('PartnerInvoiceLine').whereIn('invoiceId', invoicesOf).del();
  await db('PartnerCharge').whereIn('billingAccountId', accounts).update({ invoiceId: null });
  await db('PartnerInvoice').whereIn('id', invoicesOf).del();
  await db('PartnerCharge').whereIn('billingAccountId', accounts).del();
  await db('PartnerAddOnInstance').whereIn('billingAccountId', accounts).del();
  await db('PartnerAddOnPrice').whereIn('addOnVersionId', versions).del();
  await db('PartnerAddOnEligibility').whereIn('addOnVersionId', versions).del();
  await db('PartnerAddOnDependency').whereIn('addOnVersionId', versions).del();
  await db('PartnerAddOnVersion').whereIn('id', versions).del();
  await db('PartnerAddOn').whereIn('id', made.addOns).del();
  await db('PartnerSubscriptionEvent').where(b => b.whereIn('actor', staff).orWhereIn('approver', staff).orWhereIn('requestId', comReq)).del();
  await db('PartnerCommercialArrangement').whereIn('requestedBy', staff).del();
  await db('PartnerCohortMember').whereIn('billingAccountId', accounts).del();
  await db('PartnerSubscription').whereIn('billingAccountId', accounts).del();
  await db('PartnerTaxPolicyVersion').whereIn('requestedBy', staff).del();
  await db('PartnerBillingPolicyVersion').whereIn('requestedBy', staff).del();
  await db('PartnerFinancialRequest').whereIn('id', finReq).del();
  await db('PartnerCommercialRequest').whereIn('id', comReq).del();
  await db('PartnerBillingAccount').whereIn('id', accounts).del();
  await db('PartnerPlanVersion').whereIn('planId', made.plans).del();
  await db('PartnerPlan').whereIn('id', made.plans).del();
  await db('AuditLog').whereIn('actor', staff).del();
  await db('User').whereIn('id', made.users).del();
  await new Promise(r => server.close(r));
  await db.destroy();
});

const CAPACITY = { kind: 'additive_capacity', grants: { limits: { 'trainer.clients': 10 } }, mergeMethod: 'add', billingModel: 'recurring', billingPeriod: 'monthly', maxQuantity: 5 };
const BUILDER = { kind: 'boolean_feature', grants: { features: { 'trainer.plan_builder': true } }, mergeMethod: 'grant', billingModel: 'recurring', billingPeriod: 'monthly' };

// ── Switches and permissions ────────────────────────────────────────────────
test('off by default: every add-on route is 404, the add-on kinds cannot be requested, and the resolver ignores add-ons', async () => {
  for (const f of FLAGS) delete process.env[f];
  assert.equal(flagFns.partnerAddOnsOn(), false);
  process.env.PARTNER_ADDONS = '1';
  assert.equal(flagFns.partnerAddOnsOn(), false, 'PARTNER_ADDONS alone does nothing: it needs the billing engine');
  on();
  assert.equal(flagFns.partnerAddOnsOn(), true);
  const p = await partner('trainer', { limitedPlan: PLAN.small.versionId });
  const a = await addOn(BUILDER, { prices: { monthly: 5000 } });
  const o = ok(await order(p, a.versionId), 201);
  await payInvoice(o.invoice.id);
  assert.equal((await resolve(p)).entitlements.features['trainer.plan_builder'], true);
  delete process.env.PARTNER_ADDONS;
  const routes = Object.entries(P.functions).filter(([k, d]) => k.startsWith('partner-addons.mjs:') && d.path);
  assert.ok(routes.length >= 13, `expected the add-on routes, found ${routes.length}`);
  for (const [, d] of routes) {
    const r = await api(d.method.toUpperCase(), d.path.replace(/:[A-Za-z]+/g, 'x'), null, d.method === 'get' ? undefined : {});
    assert.deepEqual([r.status, r.body], [404, { error: 'feature_disabled' }], `${d.method} ${d.path}`);
  }
  assert.equal((await bill('/requests', { kind: 'addon_price_set', payload: { addOnVersionId: a.versionId, billingPeriod: 'monthly', priceTzs: 1 }, reason: 'Spec reason here' }, A.cfgMaker)).body.error, 'feature_disabled');
  const r = await resolve(p);
  assert.notEqual(r.entitlements.features['trainer.plan_builder'], true, 'with the switch off the add-on is not counted');
  assert.deepEqual(r.addOns, []);
  assert.deepEqual(await addOns.advanceAll({ at: new Date(Date.now() + 400 * DAY) }), { addOns: 0, addOnRenewalCharges: 0, addOnsExpired: 0, addOnsEnded: 0, addOnFailures: 0 });
  assert.equal((await inst(o.addOn.id)).status, 'active', 'and the scheduled run leaves add-ons alone');
});

test('who may do what: read, draft, order and approve are separate; partners and members never reach admin routes', async () => {
  const p = await partner('trainer');
  for (const who of [A.view, A.billing, A.cfgMaker, A.cfgChecker, A.reader, A.adjMaker]) assert.equal((await get('/catalogue', who)).status, 200);
  for (const who of [A.payments, p.claims]) assert.equal((await get('/catalogue', who)).status, 403);
  assert.equal((await api('GET', `${X}/catalogue`, null)).status, 401);
  const body = { key: `pa.${tag()}`, name: 'Spec', family: 'capacity', partnerTypes: ['trainer'] };
  for (const who of [A.view, A.billing, A.cfgChecker, A.reader, A.adjMaker]) assert.equal((await post('/catalogue', body, who)).status, 403);
  const a = await addOn(CAPACITY, { prices: { monthly: 4000 } });
  for (const who of [A.view, A.cfgMaker, A.cfgChecker, A.verifier, A.adjMaker]) assert.equal((await order(p, a.versionId, {}, who)).status, 403);
  // Publishing is a configuration request; ending an add-on now is a finance request. Neither side can do the other's.
  const draft = ok(await post(`/catalogue/${a.addOnId}/versions`, { ...CAPACITY, maxQuantity: 3 }), 201).version;
  assert.equal((await bill('/requests', { kind: 'addon_version_publish', payload: { versionId: draft.id }, reason: 'Spec reason here' }, A.adjMaker)).status, 403);
  const pub = ok(await bill('/requests', { kind: 'addon_version_publish', payload: { versionId: draft.id }, reason: 'Spec reason here' }, A.cfgMaker), 201).request;
  assert.equal(pub.area, 'configuration');
  assert.equal((await bill(`/requests/${pub.id}/decide`, { decision: 'approve' }, A.adjApprover)).status, 403);
  assert.deepEqual((await bill(`/requests/${pub.id}/decide`, { decision: 'approve' }, A.cfgMaker)).status, 403);
  ok(await bill(`/requests/${pub.id}/decide`, { decision: 'reject', note: 'not needed yet' }, A.cfgChecker));
  // Someone who holds both scopes still cannot approve their own request, nor a version they drafted themselves.
  const mine = ok(await post(`/catalogue/${a.addOnId}/versions`, { ...CAPACITY, maxQuantity: 4 }, A.cfgBoth), 201).version;
  const own = ok(await bill('/requests', { kind: 'addon_version_publish', payload: { versionId: mine.id }, reason: 'Spec reason here' }, A.cfgBoth), 201).request;
  assert.deepEqual((await bill(`/requests/${own.id}/decide`, { decision: 'approve' }, A.cfgBoth)).body, { error: 'cannot_decide_own_request' });
  ok(await bill(`/requests/${own.id}/withdraw`, {}, A.cfgBoth));
  const byOther = ok(await bill('/requests', { kind: 'addon_version_publish', payload: { versionId: mine.id }, reason: 'Spec reason here' }, A.cfgMaker), 201).request;
  assert.deepEqual((await bill(`/requests/${byOther.id}/decide`, { decision: 'approve' }, A.cfgBoth)).body, { error: 'cannot_approve_own_draft' });
  await assert.rejects(db('PartnerAddOnVersion').where({ id: mine.id }).update({ status: 'approved', approvedBy: A.cfgBoth.sub, effectiveFrom: new Date() }), /partner_addon_version_approved_ck/);
});

// ── Catalogue ───────────────────────────────────────────────────────────────
test('a version is checked against the registry, kind by kind; planned and metered add-ons cannot be published', async () => {
  const registry = await db('PartnerFeature').select('*');
  const check = (body, partnerTypes = ['trainer']) => normaliseAddOnVersion(body, { registry, partnerTypes });
  assert.deepEqual(Object.keys(ADDON_TRANSITIONS).sort(), ['active', 'cancelled', 'expired', 'grace', 'payment_pending']);
  assert.equal(ADDON_KINDS.length, 7);
  assert.deepEqual(ADDON_KINDS.filter(k => !SELLABLE_ADDON_KINDS.includes(k)), ['metered']);
  assert.ok(check(CAPACITY).version && check(BUILDER).version);
  assert.equal(check({ ...BUILDER, mergeMethod: 'add' }).field, 'mergeMethod');
  assert.equal(check({ ...CAPACITY, mergeMethod: 'grant' }).field, 'mergeMethod');
  assert.equal(check({ ...BUILDER, grants: { features: { 'trainer.nope': true } } }).code, 'unknown_feature');
  assert.equal(check({ ...BUILDER, grants: { features: { 'trainer.clients': true } } }).code, 'wrong_entitlement_type');
  assert.equal(check({ ...BUILDER, grants: { features: { 'vendor.reports': true } } }).code, 'feature_not_for_partner_type');
  assert.equal(check(BUILDER, ['trainer', 'vendor']).code, 'feature_not_for_partner_type');
  assert.equal(check({ ...CAPACITY, grants: { limits: { 'trainer.clients': -1 } } }).field, 'grants.limits.trainer.clients', 'unlimited is a plan decision, not sold by the unit');
  assert.equal(check({ ...CAPACITY, grants: { limits: { 'trainer.clients': 0 } } }).field, 'grants.limits.trainer.clients');
  assert.equal(check({ ...BUILDER, maxQuantity: 3 }).field, 'maxQuantity', 'a feature that is simply on cannot be held three times');
  assert.equal(check({ ...CAPACITY, billingPeriod: 'weekly' }).field, 'billingPeriod');
  assert.equal(check({ ...CAPACITY, expiryPolicy: 'never' }).field, 'expiryPolicy');
  assert.equal(check({ kind: 'fixed_pack', grants: { limits: { 'trainer.clients': 20 } }, billingModel: 'one_time' }).field, 'durationDays');
  assert.equal(check({ kind: 'fixed_pack', grants: { limits: { 'trainer.clients': 20 } }, billingModel: 'recurring', billingPeriod: 'monthly', durationDays: 30 }).field, 'billingModel');
  assert.equal(check({ kind: 'professional_service', grants: { features: { 'trainer.photos': true } }, billingModel: 'one_time' }).field, 'grants');
  assert.deepEqual(check({ kind: 'professional_service', grants: {}, billingModel: 'one_time' }).version.mergeMethod, 'none');
  assert.equal(check({ kind: 'time_limited', grants: { features: { 'trainer.plan_builder': true } }, billingModel: 'promotional', durationDays: 14 }).version.activationPolicy, 'immediate');
  assert.equal(check({ ...BUILDER, billingModel: 'complimentary', activationPolicy: 'on_payment' }).field, 'billingModel' in {} ? '' : 'activationPolicy');
  const planned = check({ ...BUILDER, grants: { features: { 'trainer.group_training': true } } });
  assert.deepEqual([planned.version.implementationStatus, planned.planned], ['planned', ['trainer.group_training']]);

  // Through the API: a planned capability can be drafted and never published; a metered add-on likewise.
  const p1 = await addOn({ ...BUILDER, grants: { features: { 'trainer.group_training': true } } }, { publish: false });
  assert.equal((await bill('/requests', { kind: 'addon_version_publish', payload: { versionId: p1.versionId }, reason: 'Spec reason here' }, A.cfgMaker)).body.error, 'addon_not_implemented');
  const m1 = await addOn({ kind: 'metered', grants: { limits: { 'trainer.clients': 1 } }, billingModel: 'recurring', billingPeriod: 'monthly' }, { publish: false });
  assert.equal((await bill('/requests', { kind: 'addon_version_publish', payload: { versionId: m1.versionId }, reason: 'Spec reason here' }, A.cfgMaker)).body.error, 'addon_kind_not_supported');
  await assert.rejects(db('PartnerAddOnVersion').where({ id: m1.versionId }).update({ status: 'approved', approvedBy: 'someone', effectiveFrom: new Date() }), /partner_addon_version_metered_ck/);
  await assert.rejects(db('PartnerAddOnVersion').where({ id: p1.versionId }).update({ status: 'approved', approvedBy: 'someone', effectiveFrom: new Date() }), /partner_addon_version_planned_ck/);
  // Usage charging is still not a charge source.
  assert.deepEqual([CHARGE_SOURCES.includes('usage'), FUTURE_CHARGE_SOURCES], [false, ['usage']]);
  assert.deepEqual((await db.raw("select table_name from information_schema.tables where table_schema = 'public' and table_name ~ '^Partner(Usage|Consumption|Meter)'")).rows, []);
  assert.deepEqual((await post('/catalogue', { key: 'Bad Key', name: 'x', family: 'capacity', partnerTypes: ['trainer'] })).body, { error: 'invalid_field', field: 'key' });
  assert.equal((await post('/catalogue', { key: p1.key, name: 'x', family: 'capacity', partnerTypes: ['trainer'] })).body.error, 'addon_key_taken');
  assert.equal((await post('/catalogue', { key: `pa.${tag()}`, name: 'x', family: 'capacity', partnerTypes: ['organizer'] })).body.field, 'partnerTypes');
});

test('an approved version is immutable; a change is a new version; prices are versioned and approved', async () => {
  const a = await addOn(CAPACITY, { prices: { monthly: 4000, annual: 40000 } });
  const cat = ok(await get('/catalogue')).addOns.find(x => x.id === a.addOnId);
  const v1 = cat.versions[0];
  assert.deepEqual([v1.status, v1.version, v1.inForce, v1.kind, v1.mergeMethod, v1.billingModel, v1.maxQuantity, v1.implementationStatus, v1.isTest], ['approved', 1, true, 'additive_capacity', 'add', 'recurring', 5, 'implemented', true]);
  assert.ok(v1.approvedBy && v1.approvedBy !== v1.createdBy);
  assert.deepEqual(v1.prices.filter(p => p.inForce).map(p => [p.billingPeriod, p.priceTzs]).sort(), [['annual', 40000], ['monthly', 4000]]);
  for (const patch of [{ grants: JSON.stringify({ features: {}, limits: { 'trainer.clients': 99 } }) }, { maxQuantity: 9 }, { mergeMethod: 'max' }, { billingModel: 'one_time' }, { status: 'draft' }]) {
    await assert.rejects(db('PartnerAddOnVersion').where({ id: a.versionId }).update(patch), /cannot be changed|cannot go back to draft|partner_addon_version/, JSON.stringify(patch));
  }
  await assert.rejects(db('PartnerAddOnEligibility').insert({ id: uid('pael'), addOnVersionId: a.versionId, kind: 'min_plan_rank', value: 5, effect: 'allow' }), /rules of an approved add-on version/);
  assert.equal((await post(`/catalogue/${a.addOnId}/versions/${a.versionId}`, CAPACITY)).body.error, 'addon_version_not_draft');
  await assert.rejects(db('PartnerAddOnVersion').where({ id: a.versionId }).update({ isTest: false }), /partner_addon_version/);
  // A new version: drafted, approved, and the old one closes on the same date.
  const v2 = ok(await post(`/catalogue/${a.addOnId}/versions`, { ...CAPACITY, grants: { limits: { 'trainer.clients': 15 } } }), 201).version;
  assert.equal(v2.version, 2);
  ok(await post(`/catalogue/${a.addOnId}/versions/${v2.id}`, { ...CAPACITY, grants: { limits: { 'trainer.clients': 20 } } }));
  await approved('addon_version_publish', { versionId: v2.id });
  const rows = await db('PartnerAddOnVersion').where({ addOnId: a.addOnId }).orderBy('version');
  assert.deepEqual(rows.map(r => [r.version, r.status, r.effectiveTo === null, r.grants.limits['trainer.clients']]), [[1, 'approved', false, 10], [2, 'approved', true, 20]]);
  // Prices: only for sold models, the right period, and a new price closes the old one.
  assert.equal((await bill('/requests', { kind: 'addon_price_set', payload: { addOnVersionId: v2.id, billingPeriod: 'one_time', priceTzs: 1 }, reason: 'Spec reason here' }, A.cfgMaker)).body.field, 'billingPeriod');
  await approved('addon_price_set', { addOnVersionId: v2.id, billingPeriod: 'monthly', priceTzs: 6000 });
  await approved('addon_price_set', { addOnVersionId: v2.id, billingPeriod: 'monthly', priceTzs: 5500 });
  assert.deepEqual((await db('PartnerAddOnPrice').where({ addOnVersionId: v2.id }).orderBy('createdAt')).map(r => [Number(r.priceTzs), r.effectiveTo === null]), [[6000, false], [5500, true]]);
  const free = await addOn({ ...BUILDER, billingModel: 'complimentary' });
  assert.equal((await bill('/requests', { kind: 'addon_price_set', payload: { addOnVersionId: free.versionId, billingPeriod: 'monthly', priceTzs: 1 }, reason: 'Spec reason here' }, A.cfgMaker)).body.error, 'addon_not_priced');
});

// ── Buying ──────────────────────────────────────────────────────────────────
test('a partner on the free default plan buys an add-on without any paid subscription; it starts once, on an approved payment', async () => {
  const p = await partner('trainer'); // free default plan, no subscription
  assert.equal((await resolve(p)).isDefaultPlan, true);
  const a = await addOn(CAPACITY, { prices: { monthly: 4000 } });
  const available = ok(await get(`/available/${p.subjectType}/${p.subjectId}`));
  assert.deepEqual([available.onPlan.isDefault, available.hasPaidSubscription], [true, false]);
  const listed = available.addOns.find(x => x.addOn.id === a.addOnId);
  assert.deepEqual([listed.eligible, listed.forSale, listed.heldQuantity, listed.prices], [true, true, 0, [{ billingPeriod: 'monthly', priceTzs: 4000 }]]);

  const o = ok(await order(p, a.versionId, { quantity: 2 }), 201);
  assert.deepEqual([o.order.status, o.addOn.status, o.addOn.source, o.addOn.quantity, o.charge.sourceType, o.charge.quantity, o.charge.unitPriceTzs, o.charge.netTzs, o.charge.taxTzs, o.charge.grossTzs, o.invoice.status, o.invoice.totalTzs],
    ['pending', 'payment_pending', 'purchase', 2, 'addon_recurring', 2, 4000, 8000, 1440, 9440, 'draft', 9440]);
  assert.equal(o.charge.sourceKey, `addon:${o.addOn.id}:activation`);
  assert.equal((await db('PartnerSubscription').where({ billingAccountId: o.addOn.billingAccountId })).length, 0, 'no subscription was needed or created');
  assert.deepEqual((await resolve(p)).addOns, [], 'nothing counts until it is paid');
  // The existing payment engine: an invoice, a notice, two more people. Nothing else.
  const paid = await payInvoice(o.invoice.id);
  assert.deepEqual([paid.invoice.status, paid.notice.activationStatus], ['paid', 'done']);
  const i = await inst(o.addOn.id);
  assert.deepEqual([i.status, i.invoiceId, new Date(i.currentPeriodEnd).toISOString()], ['active', o.invoice.id, periodEnd(i.currentPeriodStart, 'monthly', i.anchorDay).toISOString()]);
  assert.equal((await db('PartnerAddOnOrder').where({ instanceId: i.id }).first()).status, 'fulfilled');
  assert.equal((await db('PaymentRequest').where({ id: paid.paymentRequestId }).first()).partnerNoticeId, paid.notice.id, 'the same PARTNER_BILLING product on the same payment table');
  assert.equal((await db('PartnerAddOnEvent').where({ kind: 'addon_activated', refId: i.id })).length, 1);
  assert.equal((await billing.retryActivation({ invoiceId: o.invoice.id, actor: A.billing.sub })).activation, 'not_applicable');
  assert.equal((await db('PartnerAddOnEvent').where({ kind: 'addon_activated', refId: i.id })).length, 1, 'never activated twice');
  // The partner is still on the free plan, now holding the add-on.
  const r = await resolve(p);
  assert.deepEqual([r.isDefaultPlan, r.addOns.length, r.addOns[0].quantity], [true, 1, 2]);
  assert.equal(r.entitlements.limits['trainer.clients'], -1, 'the free plan is already unlimited: the add-on takes nothing away');
  // Two people approve the same payment at once on another order: one add-on, one activation.
  const q = await partner('trainer');
  const o2 = ok(await order(q, a.versionId), 201);
  const issued = ok(await bill(`/invoices/${o2.invoice.id}/issue`)).invoice;
  const notice = ok(await bill(`/invoices/${issued.id}/payment-notices`, { amountTzs: issued.totalTzs, method: 'cheque', reference: `PARACE${Date.now()}`, paidOn: today() }, A.verifier), 201).notice;
  ok(await bill(`/payment-notices/${notice.id}/verify`, {}, A.verifier2));
  const race = await Promise.all([A.approver, A.approver, A.approver].map(who => bill(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, who)));
  assert.equal(race.filter(x => x.status === 200).length, 1);
  assert.equal((await db('PartnerAddOnEvent').where({ kind: 'addon_activated', refId: o2.addOn.id })).length, 1);
});

test('entitlements merge: a feature is granted, capacity is added per unit, a maximum raises; nothing is ever taken away', async () => {
  // Pure rules first.
  const baseE = { features: { a: true }, limits: { seats: 5, big: -1 } };
  const merged = applyAddOns(baseE, [
    { id: 'i2', mergeMethod: 'add', quantity: 3, grants: { limits: { seats: 10, big: 10, fresh: 4 } } },
    { id: 'i1', mergeMethod: 'grant', quantity: 1, grants: { features: { b: true } } },
    { id: 'i3', mergeMethod: 'max', quantity: 9, grants: { limits: { seats: 20, top: 7 } } },
  ], k => ({ fresh: 2, top: 30 }[k] ?? 0));
  assert.deepEqual(merged.features, { a: true, b: true });
  assert.deepEqual(merged.limits, { seats: 50, big: -1, fresh: 14, top: 30 }, 'raised to 20 first, then 3×10 added = 50; unlimited stays unlimited; 2 + 3×4; max(30, 7)');
  assert.deepEqual(merged.sources['limit:seats'].instanceIds, ['i3', 'i2']);
  assert.equal(merged.sources['limit:top'], undefined, 'a maximum that raises nothing is not named as the source');
  assert.deepEqual(baseE, { features: { a: true }, limits: { seats: 5, big: -1 } }, 'the input is not changed');
  // Order of purchase does not matter.
  const x = [{ id: 'b', mergeMethod: 'max', quantity: 1, grants: { limits: { seats: 12 } } }, { id: 'a', mergeMethod: 'add', quantity: 1, grants: { limits: { seats: 3 } } }];
  assert.deepEqual(applyAddOns(baseE, x).limits, applyAddOns(baseE, [...x].reverse()).limits);

  // A trainer on a plan with 5 clients and no plan builder.
  const p = await partner('trainer', { limitedPlan: PLAN.small.versionId });
  let r = await resolve(p);
  assert.deepEqual([r.plan.id, r.entitlements.limits['trainer.clients'], r.entitlements.features['trainer.plan_builder'] === true], [PLAN.small.planId, 5, false]);
  const cap = await addOn(CAPACITY, { prices: { monthly: 4000 } });
  const builder = await addOn(BUILDER, { prices: { monthly: 6000 } });
  const top = await addOn({ kind: 'max_value', grants: { limits: { 'trainer.clients': 40 } }, mergeMethod: 'max', billingModel: 'recurring', billingPeriod: 'monthly' }, { prices: { monthly: 9000 } });
  await payInvoice(ok(await order(p, cap.versionId, { quantity: 3 }), 201).invoice.id);
  r = await resolve(p);
  assert.equal(r.entitlements.limits['trainer.clients'], 35, '5 on the plan + 3 packs of 10');
  assert.equal(r.sources['limit:trainer.clients'].source, 'addon');
  assert.equal(r.features.find(f => f.key === 'trainer.clients').source.source, 'addon');
  await payInvoice(ok(await order(p, builder.versionId), 201).invoice.id);
  r = await resolve(p);
  assert.equal(r.entitlements.features['trainer.plan_builder'], true);
  assert.equal(r.features.find(f => f.key === 'trainer.plan_builder').value, true);
  await payInvoice(ok(await order(p, top.versionId), 201).invoice.id);
  assert.equal((await resolve(p)).entitlements.limits['trainer.clients'], 70, 'the plan is raised to 40 first, then the 3 packs of 10 are added: the same whichever was bought first');
  // The plan, the subscription and the commission, settlement and payout code are untouched.
  assert.equal(r.plan.id, PLAN.small.planId);
  assert.equal((await db('PartnerSubscription').where({ billingAccountId: await accountId(p) })).length, 0);
  // An approved override still has the last word (P2), and enforcement is still not applied to anyone.
  process.env.PARTNER_PLANS_ENFORCE = 'enforce';
  const mine = await api('GET', '/me/partner-plan', p.claims);
  assert.deepEqual([mine.status, mine.body.restrictionsApplied], [200, false]);
  // The server setting may say "enforce"; the most any rule or route acts on is shadow (P3), and no route refuses anything.
  assert.equal((await api('GET', `${C}/enforcement-rules`, A.reader)).body.maxMode, 'shadow');
});

test('eligibility: partner type, plan and rank rules, cohorts, dependencies, incompatible add-ons and quantity limits', async () => {
  const vendorOnly = await addOn({ kind: 'additive_capacity', grants: { limits: { 'vendor.products': 100 } }, mergeMethod: 'add', billingModel: 'recurring', billingPeriod: 'monthly' }, { partnerTypes: ['vendor'], prices: { monthly: 3000 } });
  const small = await partner('trainer', { limitedPlan: PLAN.small.versionId });
  const big = await partner('trainer', { limitedPlan: PLAN.big.versionId });
  const free = await partner('trainer');
  assert.equal((await order(small, vendorOnly.versionId)).body.error, 'addon_not_for_partner_type');
  // Only for the small plan; denied to rank 30 and above.
  const forSmall = await addOn({ ...CAPACITY, eligibility: [{ kind: 'plan', refId: PLAN.small.planId, effect: 'allow' }] }, { prices: { monthly: 4000 } });
  assert.equal(ok(await order(small, forSmall.versionId), 201).addOn.status, 'payment_pending');
  const no = await order(big, forSmall.versionId);
  assert.deepEqual([no.status, no.body.error, no.body.needs[0].kind], [409, 'addon_not_eligible', 'plan']);
  assert.equal((await order(free, forSmall.versionId)).body.error, 'addon_not_eligible');
  const notForTop = await addOn({ ...CAPACITY, eligibility: [{ kind: 'min_plan_rank', value: 30, effect: 'deny' }] }, { prices: { monthly: 4000 } });
  assert.equal((await order(big, notForTop.versionId)).body.rule.effect, 'deny');
  assert.equal((await order(free, notForTop.versionId)).status, 201, 'a free partner is allowed unless a rule says otherwise');
  // A cohort rule.
  const cohort = await api('POST', `${C}/cohorts`, A.cfgMaker, { key: `pa_${tag()}`, name: 'PA pilot', kind: 'pilot', partnerTypes: ['trainer'] });
  assert.equal(cohort.status, 201, JSON.stringify(cohort.body));
  const forCohort = await addOn({ ...BUILDER, eligibility: [{ kind: 'cohort', refId: cohort.body.cohort.id, effect: 'allow' }] }, { prices: { monthly: 5000 } });
  assert.equal((await order(free, forCohort.versionId)).body.error, 'addon_not_eligible');
  await commercial('cohort_member_add', { cohortId: cohort.body.cohort.id, subjectType: free.subjectType, subjectId: free.subjectId, startsAt: new Date(Date.now() - DAY).toISOString(), reason: 'Spec pilot member' });
  assert.equal((await order(free, forCohort.versionId)).status, 201);
  // Dependencies and incompatibility are by add-on product, held or awaiting payment.
  const baseA = await addOn(BUILDER, { prices: { monthly: 6000 } });
  const needs = await addOn({ kind: 'max_value', grants: { limits: { 'trainer.clients': 60 } }, mergeMethod: 'max', billingModel: 'recurring', billingPeriod: 'monthly', dependencies: [{ kind: 'requires', otherAddOnId: baseA.addOnId }] }, { prices: { monthly: 2000 } });
  const clash = await addOn({ ...CAPACITY, dependencies: [{ kind: 'incompatible', otherAddOnId: baseA.addOnId }] }, { prices: { monthly: 2000 } });
  const d = await partner('trainer', { limitedPlan: PLAN.small.versionId });
  assert.deepEqual((await order(d, needs.versionId)).body, { error: 'addon_dependency_missing', requires: [baseA.addOnId] });
  await payInvoice(ok(await order(d, baseA.versionId), 201).invoice.id);
  assert.equal((await order(d, needs.versionId)).status, 201);
  assert.deepEqual((await order(d, clash.versionId)).body, { error: 'addon_incompatible', incompatibleWith: [baseA.addOnId] });
  // Quantity: within the version's range, and never more than the maximum held at once (pending orders count).
  const q = await partner('trainer');
  const cap = await addOn({ ...CAPACITY, minQuantity: 2, maxQuantity: 5 }, { prices: { monthly: 4000 } });
  assert.deepEqual((await order(q, cap.versionId, { quantity: 1 })).body, { error: 'invalid_quantity', min: 2, max: 5 });
  assert.equal((await order(q, cap.versionId, { quantity: 6 })).body.error, 'invalid_quantity');
  assert.equal((await order(q, cap.versionId, { quantity: 3 })).status, 201);
  assert.deepEqual((await order(q, cap.versionId, { quantity: 3 })).body, { error: 'addon_quantity_exceeded', held: 3, max: 5 });
  assert.equal((await order(q, cap.versionId, { quantity: 2 })).status, 201);
  // Refusals leave nothing behind.
  assert.equal((await db('PartnerAddOnInstance').where({ billingAccountId: await accountId(q) })).length, 2);
  // Pure rule: a version not yet in force, a retired add-on.
  const ctx = { partnerType: 'trainer', addOn: { id: 'a', partnerTypes: ['trainer'], status: 'active' }, version: { status: 'approved', kind: 'boolean_feature', minQuantity: 1, maxQuantity: 1, effectiveFrom: new Date(Date.now() + DAY) } };
  assert.equal(checkEligibility(ctx).error, 'addon_not_available');
  assert.equal(checkEligibility({ ...ctx, version: { ...ctx.version, effectiveFrom: null }, addOn: { ...ctx.addOn, status: 'retired' } }).error, 'addon_not_available');
  assert.equal(checkEligibility({ ...ctx, version: { ...ctx.version, effectiveFrom: null } }).ok, true);
  // No price approved: it cannot be ordered. A complimentary add-on is never "ordered".
  const unpriced = await addOn(CAPACITY);
  assert.equal((await order(q, unpriced.versionId)).body.error, 'price_not_set');
  const gift = await addOn({ ...BUILDER, billingModel: 'complimentary' });
  assert.equal((await order(q, gift.versionId)).body.error, 'addon_not_for_sale');
  // No tax configuration decided for the account: nothing can be charged.
  const untaxed = await partner('trainer', { jurisdiction: null });
  assert.equal((await order(untaxed, cap.versionId, { quantity: 2 })).body.error, 'tax_configuration_missing');
});

// ── Given, not sold ─────────────────────────────────────────────────────────
test('complimentary and promotional add-ons are granted by a second person, with no charge and no invoice', async () => {
  const p = await partner('trainer', { limitedPlan: PLAN.small.versionId });
  const a = await addOn(BUILDER, { prices: { monthly: 6000 } });
  // Any published version can be given free of charge; a promotion must end.
  assert.equal((await bill('/requests', { kind: 'addon_grant', payload: { ...p, addOnVersionId: a.versionId, source: 'promotional' }, reason: 'Spec promotion' }, A.cfgMaker)).body.field, 'endsAt');
  assert.equal((await bill('/requests', { kind: 'addon_grant', payload: { ...p, addOnVersionId: a.versionId, source: 'purchase' }, reason: 'Spec promotion' }, A.cfgMaker)).body.field, 'source');
  const ends = new Date(Date.now() + 14 * DAY).toISOString();
  const asked = ok(await bill('/requests', { kind: 'addon_grant', payload: { ...p, addOnVersionId: a.versionId, source: 'promotional', endsAt: ends, agreementRef: 'TEST-PROMO-1' }, reason: 'Launch promotion (test)' }, A.cfgMaker), 201).request;
  assert.equal((await resolve(p)).entitlements.features['trainer.plan_builder'] === true, false, 'asking gives nothing');
  const done = ok(await bill(`/requests/${asked.id}/decide`, { decision: 'approve' }, A.cfgChecker)).request;
  const i = await inst(done.result.refId);
  assert.deepEqual([i.status, i.source, i.requestId, i.agreementRef, new Date(i.currentPeriodEnd).toISOString()], ['active', 'promotional', asked.id, 'TEST-PROMO-1', ends]);
  const acc = await accountId(p);
  assert.equal((await db('PartnerCharge').where({ billingAccountId: acc })).length, 0);
  assert.equal((await db('PartnerInvoice').where({ billingAccountId: acc })).length, 0);
  assert.equal((await resolve(p)).entitlements.features['trainer.plan_builder'], true);
  await assert.rejects(db('PartnerAddOnInstance').insert({ ...i, id: uid('pai'), requestId: null }), /partner_addon_instance_ck/, 'a free add-on always names the approval that gave it');
  // It ends on its date, once, and the partner is back to their plan. Nothing else of theirs is touched.
  assert.equal((await run(new Date(Date.now() + 13 * DAY), i.id)).addOnsExpired, 0);
  assert.equal((await run(new Date(Date.now() + 15 * DAY), i.id)).addOnsExpired, 1);
  assert.deepEqual([(await inst(i.id)).status, (await inst(i.id)).endReason], ['expired', 'duration_ended']);
  assert.equal((await run(new Date(Date.now() + 16 * DAY), i.id)).addOnsExpired, 0);
  assert.equal((await resolve(p)).entitlements.features['trainer.plan_builder'] === true, false);
  // Open-ended complimentary access; eligibility rules still apply to a grant.
  const comp = await approved('addon_grant', { ...p, addOnVersionId: a.versionId, source: 'complimentary' }, { reason: 'Founding partner courtesy (test)' });
  const c = await inst(comp.result.refId);
  assert.deepEqual([c.status, c.source, c.currentPeriodEnd], ['active', 'complimentary', null]);
  assert.equal((await run(new Date(Date.now() + 2000 * DAY), c.id)).addOnsExpired, 0, 'no end date: it never expires by itself');
  assert.equal((await bill('/requests', { kind: 'addon_grant', payload: { ...p, addOnVersionId: a.versionId, source: 'complimentary' }, reason: 'Spec second grant' }, A.cfgMaker)).body.error, 'addon_quantity_exceeded');
  // Ending it now is a finance decision by two people.
  const end = ok(await bill('/requests', { kind: 'addon_end', payload: { instanceId: c.id }, reason: 'Courtesy withdrawn by agreement' }, A.adjMaker), 201).request;
  assert.equal((await bill(`/requests/${end.id}/decide`, { decision: 'approve' }, A.cfgChecker)).status, 403);
  ok(await bill(`/requests/${end.id}/decide`, { decision: 'approve' }, A.adjApprover));
  assert.deepEqual([(await inst(c.id)).status, (await inst(c.id)).endReason], ['cancelled', 'ended_by_approval']);
  const ov = ok(await get('/overview'));
  assert.equal(ov.enforcement, false);
});

test('a fee exemption that covers add-on charges gives the add-on with nothing to pay; a held or cancelled charge never activates one', async () => {
  const p = await partner('trainer');
  await commercial('arrangement_create', { scope: 'account', subjectType: p.subjectType, subjectId: p.subjectId, kind: 'fee_exemption', terms: { charges: ['addon'] }, startsAt: new Date(Date.now() - DAY).toISOString(), title: `PA exempt ${tag()}` });
  partnerPlanService.invalidate();
  const a = await addOn(CAPACITY, { prices: { monthly: 4000 } });
  const o = ok(await order(p, a.versionId), 201);
  assert.deepEqual([o.order.status, o.addOn.status, o.charge.status, o.charge.statusReason, o.charge.grossTzs, o.invoice], ['fulfilled', 'active', 'waived', 'exemption', 0, null]);
  // An exemption on plan charges only does not cover an add-on.
  const q = await partner('trainer');
  await commercial('arrangement_create', { scope: 'account', subjectType: q.subjectType, subjectId: q.subjectId, kind: 'fee_exemption', terms: { charges: ['plan'] }, startsAt: new Date(Date.now() - DAY).toISOString(), title: `PA plan-exempt ${tag()}` });
  partnerPlanService.invalidate();
  assert.equal(ok(await order(q, a.versionId), 201).charge.status, 'invoiced');
  // An unpaid order: withdrawn while its invoice is a draft; once issued the invoice must be voided, which ends the order.
  const r = await partner('trainer');
  const w = ok(await order(r, a.versionId), 201);
  assert.deepEqual((await post(`/instances/${w.addOn.id}/cancel`, {}, A.billing)).body, { error: 'reason_required' });
  ok(await post(`/instances/${w.addOn.id}/cancel`, { reason: 'Ordered by mistake' }, A.billing));
  assert.deepEqual([(await inst(w.addOn.id)).status, (await db('PartnerAddOnOrder').where({ instanceId: w.addOn.id }).first()).status, (await db('PartnerInvoice').where({ id: w.invoice.id })).length], ['cancelled', 'cancelled', 0]);
  const v = ok(await order(r, a.versionId), 201);
  ok(await bill(`/invoices/${v.invoice.id}/issue`));
  assert.equal((await post(`/instances/${v.addOn.id}/cancel`, { reason: 'Ordered by mistake' }, A.billing)).body.error, 'invoice_open');
  await approved('invoice_void', { invoiceId: v.invoice.id }, { finance: true, reason: 'Ordered by mistake' });
  assert.deepEqual([(await inst(v.addOn.id)).status, (await inst(v.addOn.id)).endReason], ['cancelled', 'invoice_void']);
  assert.equal((await resolve(r)).addOns.length, 0);
});

// ── Lifecycle ───────────────────────────────────────────────────────────────
test('one-time and time-limited add-ons: a pack lasts its days and expires once; a service has no entitlement and no end', async () => {
  const p = await partner('trainer', { limitedPlan: PLAN.small.versionId });
  const pack = await addOn({ kind: 'fixed_pack', grants: { limits: { 'trainer.clients': 20 } }, billingModel: 'one_time', durationDays: 30, maxQuantity: 3 }, { prices: { one_time: 10000 } });
  const o = ok(await order(p, pack.versionId, { quantity: 2 }), 201);
  assert.deepEqual([o.charge.sourceType, o.charge.billingPeriod, o.order.billingPeriod, o.invoice.totalTzs], ['addon_one_time', null, 'one_time', 23600]);
  await payInvoice(o.invoice.id);
  const i = await inst(o.addOn.id);
  assert.equal(Math.round((new Date(i.currentPeriodEnd) - new Date(i.currentPeriodStart)) / DAY), 30);
  assert.equal((await resolve(p)).entitlements.limits['trainer.clients'], 45, '5 + 2 packs of 20 while the packs are held');
  // Nothing is counted against the pack: there is no consumption record in this phase.
  assert.deepEqual(Object.keys(i).filter(k => /used|consum|remaining/i.test(k)), []);
  assert.equal((await run(new Date(Date.now() + 29 * DAY), i.id)).addOnsExpired, 0);
  const ended = await run(new Date(Date.now() + 31 * DAY), i.id);
  assert.deepEqual([ended.addOnsExpired, ended.addOnRenewalCharges], [1, 0]);
  assert.deepEqual([(await inst(i.id)).status, (await inst(i.id)).endReason], ['expired', 'duration_ended']);
  assert.equal((await run(new Date(Date.now() + 32 * DAY), i.id)).addOnsExpired, 0);
  assert.equal((await resolve(p)).entitlements.limits['trainer.clients'], 5);
  assert.equal((await db('PartnerCharge').where({ addOnInstanceId: i.id })).length, 1, 'a one-time add-on is never renewed');
  // A professional service: charged once, grants nothing, never expires.
  const svc = await addOn({ kind: 'professional_service', grants: {}, billingModel: 'one_time', maxQuantity: 10 }, { family: 'service', prices: { one_time: 50000 } });
  const before = JSON.stringify((await resolve(p)).entitlements);
  const s = ok(await order(p, svc.versionId, { quantity: 2 }), 201);
  await payInvoice(s.invoice.id);
  const si = await inst(s.addOn.id);
  assert.deepEqual([si.status, si.currentPeriodEnd, s.invoice.totalTzs], ['active', null, 118000]);
  assert.equal(JSON.stringify((await resolve(p)).entitlements), before);
  assert.equal((await run(new Date(Date.now() + 900 * DAY), si.id)).addOnsExpired, 0);
  // An order never paid lapses with its invoice, like a subscription request.
  const n = ok(await order(p, pack.versionId), 201);
  ok(await bill(`/invoices/${n.invoice.id}/issue`));
  assert.equal((await run(new Date(Date.now() + 10 * DAY), n.addOn.id)).addOnsExpired, 0);
  assert.equal((await run(new Date(Date.now() + 15 * DAY), n.addOn.id)).addOnsExpired, 1);
  assert.deepEqual([(await inst(n.addOn.id)).status, (await inst(n.addOn.id)).endReason, Boolean((await db('PartnerInvoice').where({ id: n.invoice.id }).first()).lapsedAt)], ['expired', 'never_paid', true]);
});

test('recurring add-ons renew on their own period, independently of any subscription: early payment, grace, expiry, cancellation, retirement', async () => {
  const p = await partner('trainer', { limitedPlan: PLAN.small.versionId });
  const a = await addOn(CAPACITY, { prices: { monthly: 4000 } });
  const o = ok(await order(p, a.versionId, { quantity: 2 }), 201);
  await payInvoice(o.invoice.id);
  const id = o.addOn.id;
  const i0 = await inst(id);
  const end = new Date(i0.currentPeriodEnd);
  assert.equal((await run(new Date(end.getTime() - 10 * DAY), id)).addOnRenewalCharges, 0);
  const first = await run(new Date(end.getTime() - 5 * DAY), id);
  assert.deepEqual([first.addOnRenewalCharges, first.addOnFailures], [1, 0]);
  const repeats = await Promise.all([run(new Date(end.getTime() - 5 * DAY), id), run(new Date(end.getTime() - 4 * DAY), id)]);
  assert.ok(repeats.every(r => r.addOnRenewalCharges === 0 && r.addOnFailures === 0));
  const renewal = await db('PartnerCharge').where({ addOnInstanceId: id, sourceType: 'addon_recurring' }).whereNot({ sourceKey: `addon:${id}:activation` });
  assert.equal(renewal.length, 1);
  assert.deepEqual([renewal[0].sourceKey, renewal[0].quantity, Number(renewal[0].netTzs), new Date(renewal[0].periodStart).toISOString(), new Date(renewal[0].periodEnd).toISOString()],
    [`addon:${id}:renewal:${end.toISOString()}`, 2, 8000, end.toISOString(), periodEnd(end, 'monthly', i0.anchorDay).toISOString()]);
  const inv = await db('PartnerInvoice').where({ id: renewal[0].invoiceId }).first();
  assert.equal(inv.status, 'issued');
  // Paid early: the running period is untouched, the next one is added to its end.
  const issuedTotal = Number(inv.totalTzs);
  const notice = ok(await bill(`/invoices/${inv.id}/payment-notices`, { amountTzs: issuedTotal, method: 'bank_transfer', reference: `PARENEW${Date.now()}`, paidOn: today() }, A.verifier), 201).notice;
  ok(await bill(`/payment-notices/${notice.id}/verify`, {}, A.verifier2));
  ok(await bill(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, A.approver));
  const i1 = await inst(id);
  assert.deepEqual([i1.status, new Date(i1.currentPeriodStart).toISOString(), new Date(i1.currentPeriodEnd).toISOString()], ['active', new Date(i0.currentPeriodStart).toISOString(), periodEnd(end, 'monthly', i0.anchorDay).toISOString()]);
  assert.equal((await db('PartnerAddOnEvent').where({ kind: 'addon_renewed', refId: id })).length, 1);
  assert.equal((await db('PartnerSubscription').where({ billingAccountId: i0.billingAccountId })).length, 0, 'still no subscription: the add-on has its own period');

  // The next renewal is not paid: grace for seven days, the add-on still counts, then it expires once.
  const end2 = new Date(i1.currentPeriodEnd);
  await run(new Date(end2.getTime() - DAY), id);
  await run(new Date(end2.getTime() + 3_600_000), id);
  const g = await inst(id);
  assert.deepEqual([g.status, new Date(g.graceEndsAt).toISOString()], ['grace', new Date(end2.getTime() + 7 * DAY).toISOString()]);
  assert.equal((await resolve(p)).addOns.length, 1, 'kept during grace');
  await run(new Date(end2.getTime() + 8 * DAY), id);
  assert.deepEqual([(await inst(id)).status, (await inst(id)).endReason], ['expired', 'unpaid']);
  assert.equal((await run(new Date(end2.getTime() + 9 * DAY), id)).addOnsExpired, 0);
  assert.equal((await resolve(p)).entitlements.limits['trainer.clients'], 5, 'back to the plan; the partner, account and records are untouched');
  assert.ok(await db('User').where({ id: p.subjectId, accountStatus: 'active' }).first());

  // Cancellation is booked for the period end; resume withdraws it; no renewal is raised for an add-on that is ending.
  const q = await partner('trainer');
  const c = ok(await order(q, a.versionId), 201);
  await payInvoice(c.invoice.id);
  const cEnd = new Date((await inst(c.addOn.id)).currentPeriodEnd);
  ok(await post(`/instances/${c.addOn.id}/cancel`, { reason: 'Not needed next month' }, A.billing));
  assert.equal((await run(new Date(cEnd.getTime() - DAY), c.addOn.id)).addOnRenewalCharges, 0);
  ok(await post(`/instances/${c.addOn.id}/resume`, {}, A.billing));
  assert.deepEqual((await post(`/instances/${c.addOn.id}/resume`, {}, A.billing)).body, { error: 'nothing_to_resume' });
  ok(await post(`/instances/${c.addOn.id}/cancel`, { reason: 'Not needed next month' }, A.billing));
  assert.equal((await run(new Date(cEnd.getTime() + DAY), c.addOn.id)).addOnsEnded, 1);
  assert.deepEqual([(await inst(c.addOn.id)).status, (await inst(c.addOn.id)).endReason], ['cancelled', 'cancelled_at_period_end']);

  // A retired version: no new orders, no renewal; holders keep what they paid for until it ends.
  const t = await partner('trainer');
  const b = await addOn(CAPACITY, { prices: { monthly: 4000 } });
  const h = ok(await order(t, b.versionId), 201);
  await payInvoice(h.invoice.id);
  const retire = ok(await bill('/requests', { kind: 'addon_version_retire', payload: { versionId: b.versionId }, reason: 'Replaced by a new offer' }, A.cfgMaker), 201).request;
  assert.equal(retire.summary.heldBy, 1);
  ok(await bill(`/requests/${retire.id}/decide`, { decision: 'approve' }, A.cfgChecker));
  assert.equal((await order(await partner('trainer'), b.versionId)).body.error, 'addon_not_available');
  assert.equal((await inst(h.addOn.id)).status, 'active');
  const hEnd = new Date((await inst(h.addOn.id)).currentPeriodEnd);
  assert.equal((await run(new Date(hEnd.getTime() - DAY), h.addOn.id)).addOnRenewalCharges, 0);
  await run(new Date(hEnd.getTime() + DAY), h.addOn.id);
  assert.deepEqual([(await inst(h.addOn.id)).status, (await inst(h.addOn.id)).endReason], ['expired', 'nothing_to_renew']);
  assert.ok(canMoveAddOn('grace', 'active') && !canMoveAddOn('expired', 'active') && !canMoveAddOn('cancelled', 'active') && !canMoveAddOn('payment_pending', 'grace'));
});

// ── Corrections, reversal, isolation ────────────────────────────────────────
test('ending a paid add-on early raises an unused-value review; a reversed payment lists the add-ons it paid for and removes nothing', async () => {
  const p = await partner('trainer', { limitedPlan: PLAN.small.versionId });
  const a = await addOn(CAPACITY, { prices: { annual: 40000 } });
  const o = ok(await order(p, a.versionId, { billingPeriod: 'annual' }), 201);
  const paid = await payInvoice(o.invoice.id);
  await approved('addon_end', { instanceId: o.addOn.id }, { finance: true, reason: 'Partner asked to stop the add-on' });
  assert.equal((await inst(o.addOn.id)).status, 'cancelled');
  const review = (await api('GET', `${B}/reconciliation`, A.view)).body.unusedPrepaidReviews.find(r => r.subscriptionId === o.addOn.id);
  assert.ok(review && review.addOn === true && review.daysLeft > 300 && review.suggestedCreditTzs > 0 && review.suggestedCreditTzs <= review.paidTzs, JSON.stringify(review));
  assert.equal(await billing.internals.creditBalance(await accountId(p)), 0, 'nothing is credited or confiscated automatically: a person decides');
  // Reversal of the payment for a live add-on.
  const q = await partner('trainer', { limitedPlan: PLAN.small.versionId });
  const o2 = ok(await order(q, a.versionId, { billingPeriod: 'annual', quantity: 2 }), 201);
  const paid2 = await payInvoice(o2.invoice.id);
  await approved('payment_reversal', { noticeId: paid2.notice.id }, { finance: true, reason: 'Bank recalled the transfer' });
  const c = (await api('GET', `${B}/reconciliation/reversals/${paid2.notice.id}`, A.view)).body;
  assert.deepEqual([c.state, c.outstandingTzs, c.subscription, c.addOns.length, c.addOns[0].id, c.addOns[0].status, c.addOns[0].quantity, c.addOns[0].paidByThisInvoice], ['open', o2.invoice.totalTzs, null, 1, o2.addOn.id, 'active', 2, true]);
  assert.equal((await inst(o2.addOn.id)).status, 'active', 'the add-on is not switched off by the reversal');
  assert.equal((await resolve(q)).entitlements.limits['trainer.clients'], 25);
  assert.ok(paid.notice.id);
});

test('partners order only for themselves and see only their own; the add-on charge is one more line of the same books', async () => {
  const mine = await partner('trainer');
  const theirs = await partner('trainer');
  const vendor = await partner('vendor');
  const a = await addOn(CAPACITY, { prices: { monthly: 4000 } });
  const list = await api('GET', '/partner/addons', mine.claims);
  assert.equal(list.status, 200);
  assert.ok(list.body.isTestData && list.body.addOns.some(x => x.addOn.id === a.addOnId && x.eligible));
  assert.equal((await api('GET', '/partner/addons', vendor.claims)).body.addOns.some(x => x.addOn.id === a.addOnId), false, 'a vendor is not shown a trainer add-on');
  const o = await api('POST', '/partner/addons/orders', mine.claims, { addOnVersionId: a.versionId, subjectType: theirs.subjectType, subjectId: theirs.subjectId, billingAccountId: await accountId(theirs) });
  assert.equal(o.status, 201);
  assert.equal(o.body.addOn.billingAccountId, await accountId(mine), 'whatever the body names, the order is for the caller');
  assert.equal((await db('PartnerAddOnInstance').where({ billingAccountId: await accountId(theirs) })).length, 0);
  assert.equal((await db('PartnerAddOnOrder').where({ instanceId: o.body.addOn.id }).first()).orderedRole, 'partner');
  assert.equal((await api('GET', '/partner/addons', { sub: await user('member'), userType: 'member' })).status, 404);
  assert.equal((await api('GET', '/partner/addons', null)).status, 401);
  const staff = await user('vendor_staff', { vendorId: vendor.subjectId });
  assert.equal((await api('GET', '/partner/addons', { sub: staff, userType: 'vendor_staff' })).status, 403);
  // Paying it: the partner sends "I have paid" on the ordinary invoice route.
  const issued = ok(await bill(`/invoices/${o.body.invoice.id}/issue`)).invoice;
  const notice = await api('POST', `/partner/billing/invoices/${issued.id}/payment-notices`, mine.claims, { amountTzs: issued.totalTzs, method: 'mobile_money', reference: `PAOWN${Date.now()}`, paidOn: today() });
  assert.equal(notice.status, 201);
  assert.equal((await inst(o.body.addOn.id)).status, 'payment_pending');
  ok(await bill(`/payment-notices/${notice.body.notice.id}/verify`, {}, A.verifier));
  ok(await bill(`/payment-notices/${notice.body.notice.id}/decide`, { decision: 'approve' }, A.approver));
  assert.equal((await inst(o.body.addOn.id)).status, 'active');
  // One set of books: the charge, the invoice and the collection are in the billing reports; they reconcile.
  const acc = await accountId(mine);
  const ov = (await api('GET', `${B}/overview?billingAccountId=${acc}`, A.view)).body;
  assert.deepEqual([ov.invoiced.totalTzs, ov.verifiedCollectionsTzs, ov.outstandingTzs, ov.actualRevenueTzs], [4720, 4720, 0, 0]);
  assert.equal((await api('GET', `${B}/reconciliation`, A.view)).body.balanced, true);
  const rows = ok(await get(`/instances?billingAccountId=${acc}`)).rows;
  assert.deepEqual(rows.map(r => [r.status, r.addOn.key, r.partner.subjectId]), [['active', a.key, mine.subjectId]]);
  assert.ok(ok(await get(`/events?billingAccountId=${acc}`)).rows.some(e => e.kind === 'addon_activated'));
  assert.equal(ok(await get(`/orders?billingAccountId=${acc}`)).rows[0].status, 'fulfilled');
  await assert.rejects(db('PartnerAddOnEvent').where({ billingAccountId: acc }).update({ kind: 'x' }), /append-only/);
  await assert.rejects(db('PartnerAddOnInstance').where({ id: o.body.addOn.id }).update({ isTest: false }), /partner_addon_instance_ck/);
  // The add-on code touches no payout, settlement, commission, check-in or AzamPay code, and has no payment code of its own.
  for (const file of ['src/services/partner-addon-service.mjs', 'src/shared/partner-addons.mjs', 'functions/partner-addons.mjs']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const word of ['TrainerPayout', 'VendorPayout', 'GymPayout', 'Settlement', 'Commission', 'Checkin', 'azampay', 'Azampay', "'PaymentRequest'", 'PartnerPaymentNotice', 'PartnerPaymentAllocation']) {
      assert.equal(source.includes(word), false, `${file} must not touch ${word}`);
    }
  }
});
