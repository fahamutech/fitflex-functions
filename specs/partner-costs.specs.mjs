// Partner monetisation · P5a service costs, provider reconciliation, margin and the simulator (BL-43, BL-42; owner
// instruction 3 of 4, 2026-12-15).
// - Off unless PARTNER_USAGE_COSTS is on; the registry starts empty (no real tariff is assumed).
// - Cost rates: drafted by one person, published by another; an approved rate never changes.
// - Estimates follow the usage ledger by funding (included, complimentary, pack, overage, non-billable), in provider units.
// - Statements are test fixtures with references only; reconciliation finds each kind of difference once; a difference is
//   resolved by two people and a correction is a new cost event.
// - Margin keeps invoiced, collected and recognised apart and never shows an estimate as an expense.
// - The simulator writes nothing and approves no exception.
// - Usage warnings are prepared once (deduplicated) and never sent.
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
import { partnerBillingService as billing, partnerUsageService as usage, partnerPlanService, partnerCostService as costs } from '../src/bootstrap/services.mjs';
import { createPartnerUsageService } from '../src/services/partner-usage-service.mjs';
import { PROPOSED_TEST_POLICY } from '../src/shared/partner-billing.mjs';
import { USAGE_NOTIFICATION_TEXT, renderUsageNotification } from '../src/shared/partner-usage.mjs';
import { simulate, MARGIN_DEFINITIONS } from '../src/shared/partner-costs.mjs';
import * as flagFns from '../src/shared/feature-flags.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'partner usage specs run only with FITFLEX_USE_CI_DB=1');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const tag = () => randomUUID().replace(/-/g, '').slice(0, 8);
const DAY = 86_400_000;
const FLAGS = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_PLANS_ENFORCE', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS', 'PARTNER_BILLING_JOBS',
  'PARTNER_BILLING_NOTIFICATIONS', 'PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE', 'PARTNER_USAGE_ADAPTERS', 'PARTNER_USAGE_SYNTHETIC', 'PARTNER_USAGE_COSTS'];
const C = '/admin/partner-commercial'; const B = '/admin/partner-billing'; const X = '/admin/partner-addons'; const U = '/admin/partner-usage';
const today = () => new Date().toISOString().slice(0, 10);
const made = { users: [], plans: [], addOns: [], meters: [], messages: [], providers: [] };
const A = {}; const M = {}; const PLAN = {};
let server; let base;

async function user(userType, extra = {}) {
  const id = uid(userType.slice(0, 3));
  await db('User').insert({ id, userType, displayName: `PU ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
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
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const bill = (url, body, claims = A.billing) => api('POST', `${B}${url}`, claims, body ?? {});
const uget = (url, claims = A.view) => api('GET', `${U}${url}`, claims);
const upost = (url, body, claims = A.billing) => api('POST', `${U}${url}`, claims, body ?? {});
async function approved(kind, payload, { finance = false, reason = 'Spec usage reason' } = {}) {
  const r = ok(await bill('/requests', { kind, payload, reason }, finance ? A.adjMaker : A.cfgMaker), 201);
  return ok(await bill(`/requests/${r.request.id}/decide`, { decision: 'approve' }, finance ? A.adjApprover : A.cfgChecker)).request;
}
async function commercial(kind, payload) {
  const r = ok(await api('POST', `${C}/requests`, A.cfgMaker, { kind, payload, reason: 'Spec commercial reason' }), 201);
  ok(await api('POST', `${C}/requests/${r.request.id}/decision`, A.cfgChecker, { decision: 'approve' }));
}
async function plan(partnerType, rank, entitlements) {
  const created = ok(await api('POST', `${C}/plans`, A.cfgMaker, { partnerType, key: `pu_${tag()}`, name: `PU ${partnerType} r${rank}`, rank }), 201);
  made.plans.push(created.plan.id);
  const draft = ok(await api('POST', `${C}/plans/${created.plan.id}/versions`, A.cfgMaker, { priceTzs: 0, billingPeriod: null, entitlements }), 201);
  await commercial('plan_version_publish', { versionId: draft.version.id });
  return { planId: created.plan.id, versionId: draft.version.id };
}
/** A trainer, on the free default plan unless `planVersionId` is given (by arrangement). */
async function trainer({ planVersionId = null } = {}) {
  const id = await user('trainer');
  ok(await bill('/accounts/tax-jurisdiction', { subjectType: 'trainer', subjectId: id, jurisdiction: 'TZ-PUTEST' }));
  if (planVersionId) await commercial('arrangement_create', { scope: 'account', subjectType: 'trainer', subjectId: id, kind: 'plan_grant', terms: { planVersionId }, startsAt: new Date(Date.now() - DAY).toISOString(), title: `PU plan ${id.slice(-4)}` });
  partnerPlanService.invalidate();
  const account = await db('PartnerBillingAccount').where({ subjectType: 'trainer', subjectId: id }).first();
  return { subjectType: 'trainer', subjectId: id, account, claims: { sub: id, userType: 'trainer' } };
}
/** A meter for these specs with one approved, implemented version. */
async function meter({ billable = true, implementationStatus = 'implemented', precision = 0 } = {}) {
  const key = `spec.pu_${tag()}`;
  const m = ok(await upost('/meters', { key, name: `PU meter ${key}`, partnerTypes: ['trainer'], unit: 'unit', sourceSystem: 'spec', sourceEventType: 'unit_used' }, A.cfgMaker), 201).meter;
  made.meters.push(m.id);
  const v = ok(await upost(`/meters/${m.id}/versions`, { implementationStatus, billable, quantityPrecision: precision, completionRule: 'completed', reconciliationPolicy: 'internal_record' }, A.cfgMaker), 201).version;
  await approved('usage_meter_version_publish', { versionId: v.id });
  return { ...m, versionId: v.id };
}
/** Record usage through the service (the same call the adapters make). */
const record = (p, m, sourceEventId, extra = {}) => db.transaction(trx => usage.recordEvent(trx, { meterKey: m.key, sourceSystem: 'spec', sourceEventId, subjectType: p.subjectType, subjectId: p.subjectId, actor: 'spec', ...extra }));
/** At most `width` transactions at once: each usage transaction may need one more pooled connection (pool max 10) to resolve the plan. */
async function waves(count, fn, width = 8) { const out = []; for (let i = 0; i < count; i += width) out.push(...await Promise.all(Array.from({ length: Math.min(width, count - i) }, (_, j) => fn(i + j)))); return out; }
const fundingOf = async eventId => (await db('PartnerUsageAllocation').where({ eventId }).orderBy('createdAt').orderBy('dedupeKey')).map(a => [a.funding, Number(a.quantity)]);
const total = async (p, m, funding) => Number((await db('PartnerUsageAllocation').where({ billingAccountId: p.account.id, meterId: m.id, funding }).sum({ s: 'quantity' }).first()).s || 0);
const authorise = (p, capTzs, extra = {}) => approved('usage_overage_authorize', { billingAccountId: p.account.id, capTzs, expiresAt: new Date(Date.now() + 30 * DAY).toISOString(), partnerReference: 'Signed letter PU-001', ...extra }, { finance: true });

function on() {
  for (const f of FLAGS) delete process.env[f];
  for (const f of FLAGS.filter(x => !['PARTNER_PLANS_ENFORCE', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE_ADAPTERS'].includes(x))) process.env[f] = '1';
  partnerPlanService.invalidate();
}
before(async () => {
  for (const f of FLAGS) delete process.env[f];
  const admin = async (acl) => { const id = await user('admin', { portalUser: true, aclPermissions: acl }); return { sub: id, userType: 'admin', portalUser: true, aclPermissions: acl }; };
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
  A.other = await admin(['partner_plans']);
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
  await approved('billing_policy_publish', { rules: PROPOSED_TEST_POLICY });
  await approved('tax_policy_publish', { jurisdiction: 'TZ-PUTEST', treatment: 'standard', rateBps: 1800, pricesIncludeTax: false });
  PLAN.basic = await plan('trainer', 10, { features: { 'trainer.profile': true, 'trainer.schedule': true }, limits: { 'trainer.clients': 5 } });
  // The owner's fixture (configuration only, TEST): 200 units a month included, overage TZS 35 a unit.
  M.main = await meter();
  await approved('usage_allowance_set', { meterId: M.main.id, sourceType: 'plan_version', sourceId: PLAN.basic.versionId, quantity: 200, period: 'usage_period' });
  await approved('usage_rate_set', { meterId: M.main.id, unitPriceTzs: 35 });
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
  const meters = made.meters;
  await db('PartnerCostReconciliationItem').whereIn('reconciliationId', db('PartnerCostReconciliation').whereIn('providerId', made.providers).select('id')).del();
  await db('PartnerCostReconciliation').whereIn('providerId', made.providers).del();
  await db('PartnerCostEvent').whereNotNull('correctsId').whereIn('serviceId', db('PartnerCostService').whereIn('providerId', made.providers).select('id')).del();
  await db('PartnerCostEvent').whereIn('serviceId', db('PartnerCostService').whereIn('providerId', made.providers).select('id')).del();
  await db('PartnerCostStatementLine').whereIn('statementId', db('PartnerCostStatement').whereIn('providerId', made.providers).select('id')).del();
  await db('PartnerCostStatement').whereIn('providerId', made.providers).del();
  await db('PartnerCostRateVersion').whereIn('serviceId', db('PartnerCostService').whereIn('providerId', made.providers).select('id')).del();
  await db('PartnerCostService').whereIn('providerId', made.providers).del();
  await db('PartnerCostProvider').whereIn('id', made.providers).del();
  await db('PartnerUsageDraftCorrection').whereIn('invoiceId', invoicesOf).del();
  await db('PartnerUsageDraftHold').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageAlert').whereIn('billingAccountId', accounts).del();
  await db('PartnerUsageCorrectionCredit').whereIn('invoiceId', invoicesOf).del();
  await db('PartnerCreditNote').whereIn('invoiceId', invoicesOf).del();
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
  await db('PaymentRequest').whereIn('memberId', staff).del();
  await db('PartnerBillingNotification').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingEvent').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('actorId', staff).orWhereIn('refId', finReq)).del();
  await db('PartnerAddOnEvent').where(b => b.whereIn('billingAccountId', accounts).orWhereIn('addOnId', made.addOns).orWhereIn('actorId', staff)).del();
  await db('PartnerAddOnOrder').whereIn('billingAccountId', accounts).del();
  await db('PartnerFinancialAdjustment').whereIn('billingAccountId', accounts).del();
  await db('PartnerCreditEntry').whereIn('billingAccountId', accounts).del();
  await db('PartnerPaymentAllocation').whereIn('billingAccountId', accounts).del();
  await db('PartnerUnappliedCase').whereIn('billingAccountId', accounts).del();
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
  await db('PartnerEntitlementOverride').whereIn('billingAccountId', accounts).del();
  await db('PartnerCommercialRequest').whereIn('id', comReq).del();
  if (await db.schema.hasTable('PartnerTaxJurisdictionAssignment')) await db('PartnerTaxJurisdictionAssignment').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingAccount').whereIn('id', accounts).del();
  await db('PartnerPlanVersion').whereIn('planId', made.plans).del();
  await db('PartnerPlan').whereIn('id', made.plans).del();
  await db('AuditLog').whereIn('actor', staff).del();
  await db('User').whereIn('id', made.users).del();
  await db('Gym').where('name', 'like', 'PU gym %').del();
  await db('PartnerUsageOutbox').where('sourceId', 'like', 'p5a_%').del();
  await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).update({ enabled: false });
  await new Promise(r => server.close(r));
  await db.destroy();
});

async function addOnPack(meters) {
  const a = ok(await api('POST', `${X}/catalogue`, A.cfgMaker, { key: `pu.${tag()}`, name: `PU pack ${tag()}`, family: 'engagement', partnerTypes: ['trainer'] }), 201).addOn;
  made.addOns.push(a.id);
  const v = ok(await api('POST', `${X}/catalogue/${a.id}/versions`, A.cfgMaker, { kind: 'consumption_pack', grants: { meters }, mergeMethod: 'none', billingModel: 'complimentary', durationDays: 30, maxQuantity: 3 }), 201).version;
  await approved('addon_version_publish', { versionId: v.id });
  return { addOnId: a.id, versionId: v.id };
}
let refSeq = 0;
/** Pay part of an issued invoice through P4's own notice, verification and approval flow. */
async function payPart(invoiceId, amountTzs) {
  const notice = ok(await bill(`/invoices/${invoiceId}/payment-notices`, { amountTzs, method: 'bank_transfer', reference: `P5AREF${Date.now()}${refSeq += 1}`, paidOn: today() }, A.verifier), 201).notice;
  ok(await bill(`/payment-notices/${notice.id}/verify`, {}, A.verifier2));
  return ok(await bill(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, A.approver));
}
const rate = (m, unitPriceTzs) => approved('usage_rate_set', { meterId: m.id, unitPriceTzs });
const allowance = (m, quantity) => approved('usage_allowance_set', { meterId: m.id, sourceType: 'plan_version', sourceId: PLAN.basic.versionId, quantity, period: 'usage_period' });
const later = days => createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, now: () => new Date(Date.now() + days * DAY) });
const liveRatings = eventId => db('PartnerUsageRating').where({ eventId }).whereNot('status', 'void').orderBy('ratedAt');
async function requestError(kind, payload) {
  const made = await bill('/requests', { kind, payload, reason: 'Spec P5a refusal' }, A.adjMaker);
  if (made.status !== 201) return made.body.error; // refused when asked
  const r = made.body;
  const d = await bill(`/requests/${r.request.id}/decide`, { decision: 'approve' }, A.adjApprover);
  ok(await bill(`/requests/${r.request.id}/decide`, { decision: 'reject', note: 'Spec: refused as expected' }, A.adjApprover));
  return d.body.error;
}


const CO = '/admin/partner-costs';
const cget = (url, claims = A.view) => api('GET', `${CO}${url}`, claims);
const cpost = (url, body, claims = A.billing) => api('POST', `${CO}${url}`, claims, body ?? {});
/** A provider with one service tied to meter `m` and one approved fixture rate. */
async function provider(m, unitCost, { tariffVerified = false, basis = 'fixture' } = {}) {
  const p = ok(await cpost('/providers', { key: `spec.prov_${tag()}`, name: 'Spec provider', channel: 'sms' }, A.cfgMaker), 201).provider;
  made.providers.push(p.id);
  const s = ok(await cpost('/services', { providerId: p.id, key: `spec.svc_${tag()}`, name: 'Spec service', meterId: m.id, unit: 'segment', pricingCategory: 'per_segment' }, A.cfgMaker), 201).service;
  const r = ok(await cpost('/rates', { serviceId: s.id, unitCost, basis, tariffVerified }, A.cfgMaker), 201).rate;
  const req = ok(await bill('/requests', { kind: 'cost_rate_publish', payload: { rateVersionId: r.id, effectiveFrom: new Date(Date.now() - 30 * DAY).toISOString() }, reason: 'Spec cost rate' }, A.cfgMaker), 201);
  ok(await bill(`/requests/${req.request.id}/decide`, { decision: 'approve' }, A.cfgChecker));
  return { provider: p, service: s, rate: await db('PartnerCostRateVersion').where({ id: r.id }).first() };
}
const tableCounts = async () => Object.fromEntries(await Promise.all(['PartnerCostEvent', 'PartnerCostStatement', 'PartnerCostReconciliationItem', 'PartnerCharge', 'PartnerInvoice', 'PartnerFinancialRequest', 'PartnerUsageEvent'].map(async t => [t, Number((await db(t).count({ c: '*' }).first()).c)])));

test('off unless PARTNER_USAGE_COSTS is on; the registry starts empty: no tariff is assumed', async () => {
  assert.equal(Number((await db('PartnerCostRateVersion').count({ c: '*' }).first()).c), 0, 'no rate is shipped');
  assert.equal(Number((await db('PartnerCostProvider').count({ c: '*' }).first()).c), 0, 'no provider is shipped');
  delete process.env.PARTNER_USAGE_COSTS;
  for (const url of ['/overview', '/providers', '/rates', '/ledger', '/margin']) assert.equal((await cget(url)).status, 404, url);
  assert.equal((await cpost('/simulate', { unitCostTzs: 1, expectedUses: 1 })).status, 404);
  process.env.PARTNER_USAGE_COSTS = '1';
  const o = ok(await cget('/overview'));
  assert.equal(o.switches.costs, true); assert.equal(o.isTestData, true);
  // Partners and other staff are refused.
  const t = await trainer();
  assert.equal((await cget('/overview', t.claims)).status, 403);
  assert.equal((await cget('/overview', A.other)).status, 403);
});

test('cost rates: drafted by one person, published by another; an approved rate never changes; a new version ends the old one', async () => {
  const m = await meter();
  const { service, rate } = await provider(m, 12.5);
  assert.equal(rate.status, 'approved'); assert.equal(Number(rate.unitCost), 12.5); assert.equal(rate.tariffVerified, false);
  // Outside the CI teardown bypass (as on any real database): neither an edit nor a delete.
  const strict = async fn => { const trx = await db.transaction(); try { await trx.raw("SET LOCAL fitflex.audit_test_bypass = 'off'"); return await fn(trx); } finally { await trx.rollback(); } };
  await assert.rejects(strict(trx => trx('PartnerCostRateVersion').where({ id: rate.id }).update({ unitCost: 1 })), /partner_cost_rate_immutable/);
  await assert.rejects(strict(trx => trx('PartnerCostRateVersion').where({ id: rate.id }).del()), /partner_cost_rate_immutable/);
  // A fixture can never be marked as a verified tariff.
  assert.equal((await cpost('/rates', { serviceId: service.id, unitCost: 3, basis: 'fixture', tariffVerified: true }, A.cfgMaker)).body.error, 'fixture_cannot_be_verified');
  // The maker cannot publish their own draft, even holding both scopes.
  const own = ok(await cpost('/rates', { serviceId: service.id, unitCost: 14, basis: 'quote', reference: 'Q-2026-12' }, A.cfgBoth), 201).rate;
  const req = ok(await bill('/requests', { kind: 'cost_rate_publish', payload: { rateVersionId: own.id }, reason: 'Spec own rate' }, A.cfgBoth), 201);
  assert.notEqual((await bill(`/requests/${req.request.id}/decide`, { decision: 'approve' }, A.cfgBoth)).status, 200);
  ok(await bill(`/requests/${req.request.id}/decide`, { decision: 'approve' }, A.cfgChecker));
  const v1 = await db('PartnerCostRateVersion').where({ id: rate.id }).first();
  assert.ok(v1.effectiveTo, 'the older version now ends'); assert.equal(Number(v1.unitCost), 12.5);
  assert.equal(Number((await costs.rateAt(service.id, new Date(Date.now() - 2 * DAY))).unitCost), 12.5, 'history keeps its rate');
  assert.equal(Number((await costs.rateAt(service.id, new Date(Date.now() + 1000))).unitCost), 14);
  // Finance staff cannot publish a commercial rate.
  assert.equal((await bill('/requests', { kind: 'cost_rate_publish', payload: { rateVersionId: own.id }, reason: 'Spec wrong scope' }, A.adjMaker)).status, 403);
});

test('estimates follow the ledger: included, complimentary, overage and non-billable usage, in provider units; corrections give cost back; idempotent', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 40 });
  await approved('usage_allowance_set', { meterId: m.id, sourceType: 'plan_version', sourceId: PLAN.basic.versionId, quantity: 2, period: 'usage_period' });
  const { service } = await provider(m, 10);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const pk = await addOnPack({ [m.key]: 2 });
  await approved('addon_grant', { subjectType: 'trainer', subjectId: p.subjectId, addOnVersionId: pk.versionId, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 10 * DAY).toISOString(), agreementRef: 'PU spec' });
  await authorise(p, 100_000, { meterId: m.id });
  // 5 messages of 2 segments each (provider confirmed): 2 included, 2 complimentary, 1 overage.
  const e = await record(p, m, `est-${tag()}`, { quantity: 5, providerUnits: 10, providerUnitsBasis: 'provider_confirmed' });
  const refused = await record(p, m, `est-nb-${tag()}`, { quantity: 1, status: 'non_billable', nonBillableReason: 'provider_refused', providerUnits: 1, providerUnitsBasis: 'provider_confirmed' });
  const run1 = ok(await cpost('/estimates/run', {}));
  assert.ok(run1.created >= 4);
  const mine = async () => (await db('PartnerCostEvent').where({ serviceId: service.id, kind: 'estimate' })).reduce((acc, c) => ({ ...acc, [c.category]: (acc[c.category] || 0) + Number(c.amount) }), {});
  assert.deepEqual(await mine(), { included: 40, complimentary: 40, overage: 20, non_billable: 10 });
  assert.equal(ok(await cpost('/estimates/run', {})).created, 0, 'idempotent');
  // A correction of 1 unit (overage first) gives 2 segments of cost back.
  const d = ok(await api('POST', '/partner/usage/disputes', p.claims, { eventId: e.event.id, disputedQty: 1, reason: 'duplicate', note: 'Spec' }), 201).dispute;
  await approved('usage_correction', { disputeId: d.id, outcome: 'accept', correctedQty: 1 }, { finance: true });
  ok(await cpost('/estimates/run', {}));
  assert.equal((await mine()).overage, 0);
  assert.ok(refused.event);
  // The ledger is append-only.
  const any = await db('PartnerCostEvent').where({ serviceId: service.id }).first();
  await assert.rejects(db('PartnerCostEvent').where({ id: any.id }).update({ amount: 1 }), /append-only/);
});

test('provider reconciliation: each kind of difference once, actual costs recorded, resolution by two people with a new correction event', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 40 });
  const { provider: prov, service } = await provider(m, 10);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 1_000_000, { meterId: m.id });
  const ids = Array.from({ length: 6 }, () => `rc-${tag()}`);
  for (const id of ids.slice(0, 5)) await record(p, m, id, { quantity: 1, providerUnits: 1, providerUnitsBasis: 'provider_confirmed' });
  await record(p, m, ids[5], { quantity: 1, status: 'non_billable', nonBillableReason: 'provider_refused', providerUnits: 1, providerUnitsBasis: 'provider_confirmed' });
  ok(await cpost('/estimates/run', {}));
  const start = new Date(Date.now() - 2 * DAY).toISOString(); const end = new Date(Date.now() + DAY).toISOString();
  const line = (sourceRef, quantity, amount, extra = {}) => ({ serviceKey: service.key, sourceRef, quantity, amount, providerReference: `PR${tag()}`, ...extra });
  // Raw payloads and personal data are refused.
  assert.equal((await cpost('/statements', { providerId: prov.id, reference: `ST-${tag()}`, periodStart: start, periodEnd: end, lines: [{ ...line(ids[0], 1, 10), phone: '+255700000000' }] })).body.error, 'raw_payload_refused');
  assert.equal((await cpost('/statements', { providerId: prov.id, reference: `ST-${tag()}`, periodStart: start, periodEnd: end, lines: [line(ids[0], 1, 10, { providerReference: '+255700000000' })] })).status, 400);
  const st = ok(await cpost('/statements', { providerId: prov.id, reference: `ST-${tag()}`, periodStart: start, periodEnd: end, lines: [
    line(ids[0], 1, 10),            // matches
    line(ids[1], 3, 30),            // quantity mismatch and cost difference
    line(ids[1], 3, 30),            // duplicate
    line('not_ours_123', 1, 10),    // missing source event
    line(null, 1, 10),              // unexpected charge (no source)
    line(ids[5], 1, 10),            // failed but billed
    // ids[2..4] have no line: missing provider cost
  ] }), 201).statement;
  const r1 = ok(await cpost(`/statements/${st.id}/reconcile`));
  assert.deepEqual(Object.fromEntries(Object.entries(r1.found).filter(([, v]) => v)), { quantity_mismatch: 1, cost_difference: 1, duplicate_charge: 1, missing_source_event: 1, unexpected_charge: 1, failed_but_billed: 1, unverified_tariff: 3, missing_provider_cost: 3 });
  assert.equal(ok(await cpost(`/statements/${st.id}/reconcile`)).opened, 0, 'idempotent');
  const actual = await db('PartnerCostEvent').where({ serviceId: service.id, kind: 'actual' });
  assert.equal(actual.length, 6); assert.equal(actual.reduce((s, c) => s + Number(c.amount), 0), 100, 'what the provider charged is recorded as cost, even when it is wrong');
  // Resolve the cost difference with a correction of −20 (provider credit): two people, a new event, item closed once.
  const items = ok(await cget('/reconciliation/items?kind=cost_difference'));
  const it = items.rows.find(x => x.statementLineId && x.usageEventId);
  const req = ok(await bill('/requests', { kind: 'cost_reconciliation_resolve', payload: { itemId: it.id, resolution: 'Provider credited the extra segments', correctionAmount: -20 }, reason: 'Spec cost correction' }, A.adjMaker), 201);
  ok(await bill(`/requests/${req.request.id}/decide`, { decision: 'approve' }, A.adjApprover));
  const corr = await db('PartnerCostEvent').where({ kind: 'correction', correctsId: it.costEventId }).first();
  assert.equal(Number(corr.amount), -20); assert.equal(corr.requestId, req.request.id);
  assert.equal((await bill('/requests', { kind: 'cost_reconciliation_resolve', payload: { itemId: it.id, resolution: 'again please' }, reason: 'Spec twice' }, A.adjMaker)).body.error, 'item_resolved');
  await assert.rejects(db('PartnerCostReconciliationItem').where({ id: it.id }).update({ status: 'open' }), /partner_cost_item_immutable/);
});

test('margin: invoiced, collected and recognised kept apart; pack consumption is not revenue; estimates are not expenses; each figure defined', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 100 });
  const { provider: prov, service } = await provider(m, 30);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const pk = await addOnPack({ [m.key]: 3 });
  await approved('addon_grant', { subjectType: 'trainer', subjectId: p.subjectId, addOnVersionId: pk.versionId, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 10 * DAY).toISOString(), agreementRef: 'PU spec' });
  await authorise(p, 1_000_000, { meterId: m.id });
  const e = await record(p, m, `mg-${tag()}`, { quantity: 5 }); // 3 complimentary + 2 overage (TZS 200 net)
  ok(await cpost('/estimates/run', {}));
  const month = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 7);
  let r = ok(await cget(`/margin?month=${month}&billingAccountId=${p.account.id}`));
  const v = (list, key) => r[list].find(x => x.key === key);
  assert.equal(v('revenue', 'overageRatedNet').value, 200);
  assert.equal(v('revenue', 'packSalesInvoicedNet').value, 0, 'a complimentary pack is never revenue');
  assert.equal(v('revenue', 'revenueRecognised').status, 'not_computed');
  assert.equal(v('costs', 'estimatedProviderCost').value, 150);
  assert.equal(v('costs', 'actualProviderCost').value, 0, 'an estimate is not an expense');
  assert.equal(v('costs', 'complimentaryCost').value, 90);
  for (const row of [...r.revenue, ...r.costs, ...r.result]) assert.ok(row.definition, row.key);
  assert.deepEqual(Object.keys(MARGIN_DEFINITIONS).sort(), [...new Set([...r.revenue, ...r.costs, ...r.result].map(x => x.key).filter(k => MARGIN_DEFINITIONS[k]))].sort());
  // Invoice the usage and reconcile one actual cost line.
  await createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, now: () => new Date(Date.now() + 40 * DAY) }).closePeriod({ periodId: e.event.periodId, actor: A.billing.sub });
  const [rt] = await db('PartnerUsageRating').where({ eventId: e.event.id }).whereNot('status', 'void');
  const line = await db('PartnerInvoiceLine').where({ chargeId: rt.chargeId }).first();
  ok(await bill(`/invoices/${line.invoiceId}/issue`));
  const st = ok(await cpost('/statements', { providerId: prov.id, reference: `MG-${tag()}`, periodStart: new Date(Date.now() - 2 * DAY).toISOString(), periodEnd: new Date(Date.now() + DAY).toISOString(), lines: [{ serviceKey: service.key, sourceRef: e.event.sourceEventId, quantity: 5, amount: 160 }] }), 201).statement;
  ok(await cpost(`/statements/${st.id}/reconcile`));
  r = ok(await cget(`/margin?month=${month}&billingAccountId=${p.account.id}`));
  assert.equal(v('revenue', 'usageInvoicedNet').value, 200);
  assert.equal(v('revenue', 'collectionsVerified').value, 0, 'invoiced is not collected');
  assert.equal(v('costs', 'actualProviderCost').value, 160);
  const best = Object.values(r.costByCategory).reduce((s, c) => s + c.best, 0);
  assert.equal(best, 160, 'the actual replaces the estimate for the same usage');
  assert.equal(v('result', 'grossContribution').value, 40);
  assert.equal(v('result', 'contributionMarginPercent').value, 20);
  // BL-49: the same report for a partner picked by subject; a partner with no account gets an empty report (none is created).
  const bySubject = ok(await cget(`/margin?month=${month}&subjectType=trainer&subjectId=${p.subjectId}`));
  assert.equal(bySubject.result.find(x => x.key === 'grossContribution').value, 40);
  const accountsBefore = Number((await db('PartnerBillingAccount').count({ c: '*' }).first()).c);
  assert.equal(ok(await cget(`/margin?month=${month}&subjectType=trainer&subjectId=nobody_${Date.now()}`)).noBillingAccount, true);
  assert.equal(Number((await db('PartnerBillingAccount').count({ c: '*' }).first()).c), accountsBefore);
  assert.equal((await cget('/margin?month=2026-13x')).status, 400);
});

test('the simulator writes nothing, obliges nobody, warns below delivery cost and on uneconomic allowances, and approves no exception', async () => {
  const before = await tableCounts();
  const out = ok(await cpost('/simulate', { subscriptionPriceTzs: 10_000, includedAllowance: 1000, packQuantity: 100, packPriceTzs: 1_000, packsBought: 1, overageRateTzs: 8, unitCostTzs: 12, expectedUses: 1300, deliveryFailureRatePercent: 5, nonBillableUses: 10, testTaxRateBps: 1800 }, A.view));
  assert.deepEqual(await tableCounts(), before, 'nothing written');
  assert.equal(out.createsObligation, false); assert.equal(out.simulationOnly, true);
  const codes = out.warnings.map(w => w.code).sort();
  assert.deepEqual(codes, ['allowance_uneconomic', 'margin_below_threshold', 'overage_below_delivery_cost', 'pack_below_delivery_cost']);
  assert.equal(out.commercialException.required, true); assert.equal(out.commercialException.approved, false);
  assert.equal(out.perPartner.usage.fromAllowance, 1000); assert.equal(out.perPartner.usage.fromPacks, 100); assert.equal(out.perPartner.usage.overageUnits, 200);
  assert.equal(out.perPartner.cost.includedTzs, 12_000);
  assert.equal(out.perPartner.revenue.testTaxTzs, 2_268); assert.equal(out.perPartner.revenue.totalNetTzs, 12_600);
  // Healthy inputs: no warning, no exception.
  const ok2 = simulate({ subscriptionPriceTzs: 10_000, includedAllowance: 100, overageRateTzs: 50, unitCostTzs: 10, expectedUses: 150 });
  assert.deepEqual(ok2.warnings, []); assert.equal(ok2.commercialException.required, false);
  assert.equal((await cpost('/simulate', { expectedUses: 'lots' }, A.view)).status, 400);
});

test('BL-42: a usage warning is prepared once per threshold (suppressed while notifications are off) and never sent; Swahili is a marked placeholder', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 10 });
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 100_000, { meterId: m.id });
  await approved('usage_budget_set', { billingAccountId: p.account.id, meterId: m.id, monthlyBudgetTzs: 100 }, { finance: true });
  delete process.env.PARTNER_BILLING_NOTIFICATIONS;
  for (let i = 0; i < 5; i += 1) await record(p, m, `bl42-${i}-${tag()}`, { quantity: 1 }); // 50 % net (59 % gross): one threshold either way
  const rows = await db('PartnerBillingNotification').where({ billingAccountId: p.account.id, template: 'usage_budget_warning' });
  assert.equal(rows.length, 1, JSON.stringify(rows.map(r => r.dedupeKey)));
  assert.equal(rows[0].status, 'suppressed');
  await record(p, m, `bl42-x-${tag()}`, { quantity: 1 });
  assert.equal((await db('PartnerBillingNotification').where({ billingAccountId: p.account.id, template: 'usage_budget_warning' })).length, 1, 'deduplicated');
  for (const t of Object.values(USAGE_NOTIFICATION_TEXT)) assert.equal(t.swReview, 'pending_native_review');
  assert.equal(renderUsageNotification('usage_budget_warning', 'en', { percent: 80, spentTzs: 80, budgetTzs: 100 }).title, 'Usage budget: 80% used');
  assert.match(renderUsageNotification('usage_budget_warning', 'en', { percent: 80, spentTzs: 80000, budgetTzs: 100000 }).body, /\(TSh 80,000 of TSh 100,000\)/);

});
