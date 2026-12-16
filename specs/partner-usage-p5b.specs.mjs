// Partner monetisation · P5b remediation (owner instructions P5b 1 to 4 of 2026-12-15; decisions P5B-D1..D4;
// docs/plans/partner-monetisation/p5b-reconciliation-2026-12-15.md).
// - P5B-D1 draft disputes: a disputed charge on a draft is held; the draft cannot be issued while it is; an accepted
//   correction cancels the charge (usage_corrected) and puts a replacement for the remainder on the same draft, totals
//   recalculated, the original event, rating and charge kept; issued invoices stay immutable (P5A-D2 credit notes).
// - Kill switch: one person stops capture at once (logged boundary); the server switches can never undo it; two resume.
// - Outbox: acknowledgements are fenced by the claim; given-up rows are replayed only by two people.
// - BL-51 late-review age alerts: configurable thresholds, deduplicated, closed when decided, never sent.
// - BL-52 retention: categories, policies, legal holds, read-only preview, archival manifests (P5B-D2); nothing deleted.
// - BL-50 finance-only lookup: scope partner_billing_lookup, allowlisted fields incl. billing email (P5B-D4), not audited.
// Routes are mounted the way bfast does, against the real Postgres store (CI database only).
// Routes are mounted the way bfast does, against the real Postgres store (CI database only).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { ensureInit } from '../functions/index.mjs';
import { partnerBillingService as billing, partnerUsageService as usage, partnerPlanService } from '../src/bootstrap/services.mjs';
import { createPartnerUsageService } from '../src/services/partner-usage-service.mjs';
import { PROPOSED_TEST_POLICY } from '../src/shared/partner-billing.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'partner usage specs run only with FITFLEX_USE_CI_DB=1');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const tag = () => randomUUID().replace(/-/g, '').slice(0, 8);
const DAY = 86_400_000;
const FLAGS = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_PLANS_ENFORCE', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS', 'PARTNER_BILLING_JOBS',
  'PARTNER_BILLING_NOTIFICATIONS', 'PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE', 'PARTNER_USAGE_ADAPTERS', 'PARTNER_USAGE_SYNTHETIC', 'PARTNER_USAGE_RETENTION', 'PARTNER_BILLING_LOOKUP'];
const C = '/admin/partner-commercial'; const B = '/admin/partner-billing'; const X = '/admin/partner-addons'; const U = '/admin/partner-usage';
const today = () => new Date().toISOString().slice(0, 10);
const made = { users: [], plans: [], addOns: [], meters: [], messages: [] };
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
  A.lookup = await admin(['partner_billing_lookup']);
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
  await db('PartnerRetentionManifest').whereIn('requestId', finReq).del();
  await db('PartnerLegalHold').whereIn('requestId', finReq).del();
  await db('PartnerRetentionPolicy').whereIn('requestId', finReq).del();
  await db('PartnerUsageOutboxReplay').whereIn('requestId', finReq).del();
  await db('PartnerUsageMonitorSetting').whereIn('updatedBy', staff).del();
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
  await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).update({ enabled: false, killed: false, killedBy: null, killReason: null });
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
async function gymWithOwner() {
  const gymId = uid('gym');
  await db('Gym').insert({ id: gymId, name: `PU gym ${gymId.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  const owner = await user('gym_operator', { gymId, gymIds: [gymId] });
  return { gymId, owner };
}
const message = (gymId, member, extra = {}) => ({ id: uid('p5a'), senderType: 'gym', gymId, memberId: member, channel: 'sms', category: 'marketing', status: 'sent', sentAt: new Date(), updatedAt: new Date(), body: 'Habari', ...extra });

// ── P5B-D1: disputes on a draft invoice ─────────────────────────────────────
const dispute = (p, eventId, qty) => api('POST', '/partner/usage/disputes', p.claims, { eventId, disputedQty: qty, reason: 'duplicate', note: 'Spec P5b' });
const invoiceOf = async chargeId => db('PartnerInvoice').where({ id: (await db('PartnerCharge').where({ id: chargeId }).first()).invoiceId }).first();

test('P5B-D1: a disputed charge on a draft is held and blocks issue; an accepted correction replaces it on the same draft and recalculates totals', async () => {
  const m = await meter();
  await rate(m, 100);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 100_000, { meterId: m.id });
  const e = await record(p, m, `d1-${tag()}`, { quantity: 10 }); // 10 overage = 1,000 + 18 % = 1,180
  await later(40).closePeriod({ periodId: e.event.periodId, actor: A.billing.sub });
  const [rt] = await liveRatings(e.event.id);
  const original = await db('PartnerCharge').where({ id: rt.chargeId }).first();
  const draft = await invoiceOf(original.id);
  assert.equal(draft.status, 'draft'); assert.equal(Number(draft.totalTzs), 1180);
  // Raised: the charge is held and the draft cannot be issued.
  const d1 = ok(await dispute(p, e.event.id, 4), 201).dispute;
  const hold = await db('PartnerUsageDraftHold').where({ disputeId: d1.id }).first();
  assert.equal(hold.chargeId, original.id); assert.equal(hold.status, 'open');
  const blocked = await bill(`/invoices/${draft.id}/issue`);
  assert.equal(blocked.status, 409); assert.equal(blocked.body.error, 'invoice_has_disputed_usage'); assert.deepEqual(blocked.body.disputeIds, [d1.id]);
  // The database refuses it too, whatever path tries.
  await assert.rejects(db('PartnerInvoice').where({ id: draft.id }).update({ status: 'issued', issuedAt: new Date() }), /dispute|held|hold/i);
  // Accepted (two people): the original is cancelled and leaves the draft; a replacement for the remaining 6 joins it.
  await approved('usage_correction', { disputeId: d1.id, outcome: 'accept', correctedQty: 4 }, { finance: true });
  const cancelled = await db('PartnerCharge').where({ id: original.id }).first();
  assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.statusReason, 'usage_corrected'); assert.equal(cancelled.invoiceId, null);
  assert.equal(Number(cancelled.quantity), 10, 'the original keeps its figures');
  const c1 = await db('PartnerUsageDraftCorrection').where({ disputeId: d1.id }).first();
  assert.deepEqual([c1.quantityBefore, c1.quantityAfter, Number(c1.chargeGrossBefore), Number(c1.chargeGrossAfter), Number(c1.invoiceTotalBefore), Number(c1.invoiceTotalAfter)], [10, 6, 1180, 708, 1180, 708]);
  const r1 = await db('PartnerCharge').where({ id: c1.replacementChargeId }).first();
  assert.equal(r1.invoiceId, draft.id); assert.equal(Number(r1.quantity), 6); assert.equal(r1.status, 'invoiced');
  let inv = await db('PartnerInvoice').where({ id: draft.id }).first();
  assert.equal(inv.status, 'draft'); assert.equal(Number(inv.totalTzs), 708); assert.equal(Number(inv.taxTzs), 108);
  assert.equal((await db('PartnerUsageDraftHold').where({ disputeId: d1.id }).first()).resolution, 'corrected');
  assert.equal(Number((await db('PartnerUsageEvent').where({ id: e.event.id }).first()).quantity), 10, 'the original event is unchanged');
  assert.equal((await db('PartnerUsageRating').where({ id: rt.id }).first()).chargeId, original.id, 'the rating keeps its history');
  // A second dispute follows the replacement.
  const d2 = ok(await dispute(p, e.event.id, 2), 201).dispute;
  assert.equal((await db('PartnerUsageDraftHold').where({ disputeId: d2.id }).first()).chargeId, r1.id);
  await approved('usage_correction', { disputeId: d2.id, outcome: 'accept', correctedQty: 2 }, { finance: true });
  inv = await db('PartnerInvoice').where({ id: draft.id }).first();
  assert.equal(Number(inv.totalTzs), 472);
  // Deciding the same dispute again is refused: one correction per dispute (and the database refuses a second row).
  const twice = await bill('/requests', { kind: 'usage_correction', payload: { disputeId: d2.id, outcome: 'accept', correctedQty: 1 }, reason: 'Spec twice' }, A.adjMaker);
  assert.equal(twice.status, 409);
  await assert.rejects(db('PartnerUsageDraftCorrection').where({ disputeId: d1.id }).update({ quantityAfter: 1 }));
  // Nothing open: the draft issues, and issued invoices are never edited: a later correction is a credit note (P5A-D2).
  const issued = ok(await bill(`/invoices/${draft.id}/issue`)).invoice;
  assert.equal(Number(issued.totalTzs), 472);
  const d3 = ok(await dispute(p, e.event.id, 1), 201).dispute;
  assert.equal(await db('PartnerUsageDraftHold').where({ disputeId: d3.id }).first(), undefined);
  await approved('usage_correction', { disputeId: d3.id, outcome: 'accept', correctedQty: 1 }, { finance: true });
  const cc = await db('PartnerUsageCorrectionCredit').where({ disputeId: d3.id });
  assert.deepEqual(cc.map(c => [c.disposition, Number(c.totalTzs), c.chargeId]), [['reduce_balance', 118, (await db('PartnerUsageDraftCorrection').where({ disputeId: d2.id }).first()).replacementChargeId]]);
  assert.equal(Number((await db('PartnerInvoice').where({ id: draft.id }).first()).totalTzs), 472, 'the issued total never changes');
});

test('P5B-D1: a rejected dispute releases the draft; correcting all usage leaves no replacement; a paid invoice gives account credit', async () => {
  const m = await meter();
  await rate(m, 100);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 100_000, { meterId: m.id });
  const a = await record(p, m, `d1r-a-${tag()}`, { quantity: 3 });
  const b = await record(p, m, `d1r-b-${tag()}`, { quantity: 3 });
  await later(40).closePeriod({ periodId: a.event.periodId, actor: A.billing.sub });
  const [ra] = await liveRatings(a.event.id);
  const draft = await invoiceOf(ra.chargeId);
  assert.equal(Number(draft.totalTzs), 708, 'both events on one charge: 6 × 100 + 18 %');
  const da = ok(await dispute(p, a.event.id, 3), 201).dispute;
  await approved('usage_correction', { disputeId: da.id, outcome: 'reject', note: 'Spec: usage was real' }, { finance: true });
  assert.equal((await db('PartnerUsageDraftHold').where({ disputeId: da.id }).first()).resolution, 'rejected');
  // All of b, then all of a: the second correction leaves nothing, so there is no replacement and the draft is empty.
  const db1 = ok(await dispute(p, b.event.id, 3), 201).dispute;
  await approved('usage_correction', { disputeId: db1.id, outcome: 'accept', correctedQty: 3 }, { finance: true });
  const da2 = ok(await dispute(p, a.event.id, 3), 201).dispute;
  await approved('usage_correction', { disputeId: da2.id, outcome: 'accept', correctedQty: 3 }, { finance: true });
  const last = await db('PartnerUsageDraftCorrection').where({ disputeId: da2.id }).first();
  assert.equal(last.replacementChargeId, null); assert.equal(last.quantityAfter, 0);
  assert.equal(Number((await db('PartnerInvoice').where({ id: draft.id }).first()).totalTzs), 0);
  assert.equal((await db('PartnerInvoiceLine').where({ invoiceId: draft.id })).length, 0);
  // Paid in full, then corrected: non-cash account credit, never a refund (another partner: this month is closed).
  const q = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(q, 100_000, { meterId: m.id });
  const c = await record(q, m, `d1r-c-${tag()}`, { quantity: 3 });
  await later(80).closePeriod({ periodId: c.event.periodId, actor: A.billing.sub });
  const [rc] = await liveRatings(c.event.id);
  const inv = await invoiceOf(rc.chargeId);
  const issued = ok(await bill(`/invoices/${inv.id}/issue`)).invoice;
  await payPart(issued.id, Number(issued.totalTzs));
  assert.equal((await db('PartnerInvoice').where({ id: issued.id }).first()).status, 'paid');
  const dc = ok(await dispute(q, c.event.id, 1), 201).dispute;
  await approved('usage_correction', { disputeId: dc.id, outcome: 'accept', correctedQty: 1 }, { finance: true });
  const cc = await db('PartnerUsageCorrectionCredit').where({ disputeId: dc.id });
  assert.deepEqual(cc.map(x => [x.disposition, Number(x.totalTzs)]), [['account_credit', 118]]);
  assert.equal(await db('PartnerFinancialAdjustment').where({ billingAccountId: q.account.id, kind: 'refund_request' }).first(), undefined);
});

// ── Kill switch, fenced acknowledgements, replay ────────────────────────────
test('kill switch: one person stops capture at once with a logged boundary; the server switches never undo it; two people resume', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  try {
    assert.equal(await usage.syncCaptureSwitch(), true);
    const { gymId } = await gymWithOwner();
    const member = await user('member');
    assert.equal((await upost('/capture/kill', { reason: 'x' })).status, 400);
    assert.equal((await upost('/capture/kill', { reason: 'Spec stop' }, A.view)).status, 403);
    const k = ok(await upost('/capture/kill', { reason: 'Spec stop' }));
    assert.equal(k.capture.killed, true); assert.ok(k.capture.boundaryAt);
    const log = await db('PartnerUsageCaptureSwitchLog').orderBy('id', 'desc').first();
    assert.equal(log.killed, true); assert.equal(log.changedBy, A.billing.sub);
    // After the boundary: nothing captured, whatever the server switches say, and the drain records nothing.
    const after = message(gymId, member);
    await db('CommunicationMessage').insert(after);
    assert.equal(await db('PartnerUsageOutbox').where({ sourceId: after.id }).first(), undefined);
    assert.equal(await usage.syncCaptureSwitch(), false, 'the sync never re-enables a killed capture');
    assert.deepEqual(await usage.drainOutbox({}), { skipped: 'capture_killed' });
    const st = ok(await uget('/capture'));
    assert.equal(st.captureEnabled, false); assert.equal(st.killed, true); assert.equal(st.serverSwitchesOn, true);
    await assert.rejects(db('PartnerUsageCaptureSwitchLog').where({ id: log.id }).update({ killed: false }));
    // Resuming is a request for two people.
    await approved('usage_capture_resume', { note: 'Spec resume' }, { finance: true });
    assert.equal(await usage.syncCaptureSwitch(), true);
    const resumed = message(gymId, member);
    await db('CommunicationMessage').insert(resumed);
    assert.ok(await db('PartnerUsageOutbox').where({ sourceId: resumed.id }).first());
    assert.equal(await requestError('usage_capture_resume', {}), 'capture_not_killed');
    await db('CommunicationMessage').whereIn('id', [after.id, resumed.id]).del();
  } finally {
    delete process.env.PARTNER_USAGE_ADAPTERS;
    await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).update({ killed: false });
    await usage.syncCaptureSwitch();
  }
});

test('outbox: a worker whose lease ran out cannot acknowledge; the reclaiming worker records once; given-up rows are replayed only by two people', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  try {
    await usage.syncCaptureSwitch();
    const { gymId } = await gymWithOwner();
    const msg = message(gymId, await user('member'));
    await db('CommunicationMessage').insert(msg);
    const row = await db('PartnerUsageOutbox').where({ sourceId: msg.id }).first();
    // Worker A claims, then stalls past its lease; worker B (6 minutes later) reclaims and records; A then finishes.
    const b = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, adaptersOn: () => true, now: () => new Date(Date.now() + 6 * 60_000) });
    let bOut;
    const aOut = await usage.drainOutbox({ worker: 'spec-a', onClaimed: async (rows) => {
      if (rows.some(r => Number(r.id) === Number(row.id))) bOut = await b.drainOutbox({ worker: 'spec-b' });
    } });
    // Other rows may be waiting in the shared outbox; what matters is this row: B recorded it, A lost its lease.
    assert.ok(bOut.recorded >= 1, JSON.stringify(bOut));
    assert.ok(aOut.lease_lost >= 1, JSON.stringify(aOut));
    const done = await db('PartnerUsageOutbox').where({ id: row.id }).first();
    assert.equal(done.claimedBy, 'spec-b'); assert.equal(done.outcome, 'recorded');
    assert.equal((await db('PartnerUsageEvent').where({ sourceEventId: msg.id })).length, 1, 'recorded once');
    // A given-up row: listed as a dead letter, replayed by two people, then recorded.
    const dead = message(gymId, await user('member'));
    await db('CommunicationMessage').insert(dead);
    await db('PartnerUsageOutbox').where({ sourceId: dead.id }).update({ doneAt: new Date(), outcome: 'gave_up', attempts: 5, lastError: 'ECONNRESET' });
    const deadRow = await db('PartnerUsageOutbox').where({ sourceId: dead.id }).first();
    assert.ok(ok(await uget('/capture')).deadLetters.some(x => x.id === Number(deadRow.id)));
    assert.equal(await requestError('usage_outbox_replay', { outboxIds: [Number(row.id)] }), 'not_dead_letters');
    const req = await approved('usage_outbox_replay', { outboxIds: [Number(deadRow.id)] }, { finance: true });
    const replay = await db('PartnerUsageOutboxReplay').where({ requestId: req.id }).first();
    assert.deepEqual(replay.outboxIds.map(Number), [Number(deadRow.id)]); assert.notEqual(replay.requestedBy, replay.approvedBy);
    await usage.drainOutbox({});
    assert.equal((await db('PartnerUsageOutbox').where({ id: deadRow.id }).first()).outcome, 'recorded');
    assert.equal((await db('PartnerUsageEvent').where({ sourceEventId: dead.id })).length, 1);
    await db('CommunicationMessage').whereIn('id', [msg.id, dead.id]).del();
  } finally {
    delete process.env.PARTNER_USAGE_ADAPTERS;
    await usage.syncCaptureSwitch();
  }
});

// ── BL-51 late-review age ───────────────────────────────────────────────────
test('BL-51: late reviews older than each threshold raise one alert each, deduplicated, closed when decided, never sent', async () => {
  const m = await meter();
  await rate(m, 50);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 100_000, { meterId: m.id });
  const e = await record(p, m, `bl51-${tag()}`, { quantity: 1 });
  await later(40).closePeriod({ periodId: e.event.periodId, actor: A.billing.sub });
  const late = await db.transaction(trx => later(40).recordEvent(trx, { meterKey: m.key, sourceSystem: 'spec', sourceEventId: `bl51-late-${tag()}`, subjectType: p.subjectType, subjectId: p.subjectId, quantity: 1, actor: 'spec', occurredAt: new Date(new Date(e.event.occurredAt).getTime() + 1000).toISOString() }));
  const lr = await db('PartnerUsageLateReview').where({ billingAccountId: p.account.id }).first();
  assert.ok(lr, JSON.stringify(late));
  // No thresholds by default: nothing is raised.
  await db('PartnerUsageMonitorSetting').where({ key: 'late_review_age' }).del();
  assert.deepEqual(await later(50).checkLateReviews(), { thresholds: [], raised: 0, closed: 0 });
  assert.equal((await upost('/monitor', { key: 'late_review_age', thresholdDays: [0] })).status, 400);
  ok(await upost('/monitor', { key: 'late_review_age', thresholdDays: [7, 3] }));
  const age = Math.floor((Date.now() + 8 * DAY - new Date(lr.createdAt)) / DAY);
  const r1 = await later(8).checkLateReviews();
  assert.ok(age >= 7);
  const mine = () => db('PartnerUsageAlert').where({ refId: lr.id });
  assert.equal((await mine()).length, 2, JSON.stringify(r1));
  await later(9).checkLateReviews();
  assert.equal((await mine()).length, 2, 'deduplicated');
  const list = ok(await uget('/alerts'));
  assert.equal(list.sent, false);
  const a = list.rows.find(x => x.refId === lr.id);
  assert.ok(a && a.partner);
  ok(await upost(`/alerts/${a.id}/acknowledge`));
  assert.equal((await upost(`/alerts/${a.id}/acknowledge`)).status, 404);
  await approved('usage_late_review', { reviewId: lr.id, outcome: 'reject', note: 'Spec' }, { finance: true });
  await later(10).checkLateReviews();
  assert.ok((await mine()).every(x => x.closedAt && x.closedReason === 'review_decided'));
  assert.equal(await db('PartnerBillingNotification').where({ billingAccountId: p.account.id }).where('template', 'like', '%late%').first(), undefined, 'nothing prepared for sending');
});

// ── BL-52 retention ─────────────────────────────────────────────────────────
test('BL-52: financial categories keep everything; a period, legal holds and an archival manifest need two people; nothing is deleted', async () => {
  const cats = ok(await api('GET', '/admin/partner-retention', A.view));
  assert.deepEqual(cats.categories.filter(c => c.financial).map(c => c.key).sort(), ['disputes', 'provider_cost_records', 'usage_events']);
  assert.equal(await requestError('retention_policy_set', { category: 'usage_events', retainDays: 400, legalBasisRef: 'Spec' }), 'financial_records_preserved');
  assert.equal(await requestError('retention_policy_set', { category: 'outbox_records', retainDays: 10, legalBasisRef: 'Spec' }), 'invalid_field');
  assert.equal(await requestError('retention_policy_set', { category: 'outbox_records', retainDays: 90 }), 'invalid_field', 'a period needs its approval reference');
  await assert.rejects(db('PartnerRetentionPolicy').insert({ id: uid('prp'), category: 'disputes', version: 99, retainDays: 100, requestId: (await db('PartnerFinancialRequest').first()).id, approvedBy: 'x' }));
  // Outbox rows older than 90 days: three finished, one open (never eligible); then a legal hold on everything.
  const old = new Date(Date.now() - 200 * DAY);
  const ids = [];
  for (let i = 0; i < 4; i += 1) {
    const [r] = await db('PartnerUsageOutbox').insert({ source: 'no_such_source', sourceId: uid('p5a'), state: 'done', attempts: 1, nextAttemptAt: old, capturedAt: old, ...(i < 3 ? { doneAt: old, outcome: 'recorded' } : {}) }).returning('id');
    ids.push(Number(r.id ?? r));
  }
  await approved('retention_policy_set', { category: 'outbox_records', retainDays: 90, archiveAfterDays: 60, legalBasisRef: 'Spec counsel ref (TEST)' }, { finance: true });
  let pv = ok(await api('GET', '/admin/partner-retention/preview', A.view));
  assert.equal(pv.deletes, false); assert.equal(pv.automatedDeletion, false);
  const ob = () => pv.categories.find(c => c.category === 'outbox_records');
  assert.ok(ob().eligible >= 3); const eligibleBefore = ob().eligible;
  assert.equal(pv.categories.find(c => c.category === 'usage_events').reason, 'financial_preserved');
  assert.equal(pv.categories.find(c => c.category === 'observation_records').reason, 'no_period_approved');
  const hold = await approved('legal_hold_place', { category: 'outbox_records', reasonCode: 'audit', reference: 'SPEC-AUD-1' }, { finance: true });
  pv = ok(await api('GET', '/admin/partner-retention/preview', A.view));
  assert.equal(ob().eligible, 0); assert.equal(ob().underLegalHold, ob().olderThanCutoff);
  const holdId = (await db('PartnerLegalHold').where({ requestId: hold.id }).first()).id;
  await approved('legal_hold_release', { holdId }, { finance: true });
  assert.equal(await requestError('legal_hold_release', { holdId }), 'hold_released');
  // P5B-D2: the archival manifest records counts and a checksum; nothing moves.
  const m = await approved('retention_archive_approve', { category: 'outbox_records' }, { finance: true });
  const man = await db('PartnerRetentionManifest').where({ requestId: m.id }).first();
  assert.equal(man.eligibleCount, eligibleBefore); assert.match(man.checksum, /^[0-9a-f]{64}$/);
  assert.equal((await db('PartnerUsageOutbox').whereIn('id', ids)).length, 4, 'nothing deleted');
  await assert.rejects(db('PartnerRetentionManifest').where({ id: man.id }).update({ eligibleCount: 0 }));
  // Mass deletion protection: a single statement removing more than 100 monitored rows is refused outside CI teardown.
  const fn = await db.raw(`SELECT pg_get_functiondef('partner_mass_delete_guard'::regproc) AS d`);
  assert.match(fn.rows[0].d, /100/);
  // Off: 404.
  delete process.env.PARTNER_USAGE_RETENTION;
  assert.equal((await api('GET', '/admin/partner-retention', A.view)).status, 404);
  await db('PartnerUsageOutbox').whereIn('id', ids).del();
});

test('R-08: finance lookup limits per administrator (minute and hour), 429 with an audit row, other admin work untouched', async () => {
  const p = await trainer();
  const name = (await db('User').where({ id: p.subjectId }).first()).displayName;
  const L = '/admin/partner-billing-lookup';
  const admin = async () => { const acl = ['partner_billing_lookup']; const id = await user('admin', { portalUser: true, aclPermissions: acl }); return { sub: id, userType: 'admin', portalUser: true, aclPermissions: acl }; };
  const who = await admin();
  const other = await admin();
  process.env.PARTNER_LOOKUP_PER_MINUTE = '3'; process.env.PARTNER_LOOKUP_PER_HOUR = '5';
  try {
    for (let i = 0; i < 3; i += 1) ok(await api('GET', `${L}?q=${encodeURIComponent(name)}`, who));
    const blocked = await api('GET', `${L}/${p.account.id}`, who);
    assert.equal(blocked.status, 429);
    assert.deepEqual([blocked.body.error, blocked.body.window, blocked.body.limit], ['rate_limited', 'minute', 3]);
    assert.equal((await db('AuditLog').where({ actor: who.sub, action: 'partner_billing_lookup_rate_limited' })).length, 1);
    ok(await api('GET', `${L}?q=${encodeURIComponent(name)}`, other)); // per person
    assert.equal((await api('GET', `${L}?q=ab`, who)).status, 400, 'minimum 3 characters, checked first');
    // Hour limit: move this person's lookups back past the minute window.
    await db('AuditLog').where({ actor: who.sub }).whereIn('action', ['partner_billing_lookup_search', 'partner_billing_lookup_view']).update({ at: new Date(Date.now() - 5 * 60_000) });
    ok(await api('GET', `${L}/${p.account.id}`, who)); ok(await api('GET', `${L}/${p.account.id}`, who));
    const hour = await api('GET', `${L}/${p.account.id}`, who);
    assert.deepEqual([hour.status, hour.body.window, hour.body.limit], [429, 'hour', 5]);
    // Concurrent requests cannot pass together.
    const fresh = await admin();
    const burst = await Promise.all(Array.from({ length: 6 }, () => api('GET', `${L}/${p.account.id}`, fresh)));
    assert.deepEqual(burst.map(r => r.status).sort(), [200, 200, 200, 429, 429, 429]);
  } finally {
    delete process.env.PARTNER_LOOKUP_PER_MINUTE; delete process.env.PARTNER_LOOKUP_PER_HOUR;
  }
});

// ── BL-50 finance-only lookup ───────────────────────────────────────────────
test('BL-50: only partner_billing_lookup finds billing accounts, sees allowlisted fields with the billing email, and the email is never audited', async () => {
  const p = await trainer();
  const name = (await db('User').where({ id: p.subjectId }).first()).displayName;
  await db('User').where({ id: p.subjectId }).update({ email: `${p.subjectId}@example.test`, phoneNumber: '+255700000001' }).catch(() => db('User').where({ id: p.subjectId }).update({ email: `${p.subjectId}@example.test` }));
  const L = '/admin/partner-billing-lookup';
  for (const who of [A.view, A.billing, A.adjApprover, A.other]) assert.equal((await api('GET', `${L}?q=${encodeURIComponent(name)}`, who)).status, 403);
  assert.equal((await api('GET', `${L}?q=ab`, A.lookup)).status, 400);
  const found = ok(await api('GET', `${L}?q=${encodeURIComponent(name)}`, A.lookup));
  assert.equal(found.rows.length, 1);
  assert.deepEqual(Object.keys(found.rows[0]).sort(), ['billingAccountId', 'billingEmail', 'businessName', 'currency', 'partnerType', 'status', 'taxJurisdiction']);
  assert.equal(found.rows[0].billingEmail, `${p.subjectId}@example.test`);
  assert.ok(!JSON.stringify(found).includes('+255'), 'no phone number');
  const one = ok(await api('GET', `${L}/${p.account.id}`, A.lookup));
  assert.equal(one.account.billingAccountId, p.account.id);
  assert.equal((await api('GET', `${L}/nope`, A.lookup)).status, 404);
  const trail = await db('AuditLog').where({ actor: A.lookup.sub });
  assert.ok(trail.length >= 2);
  assert.ok(!JSON.stringify(trail).includes('@example.test'), 'the email is never written to the audit log');
  // The lookup grants nothing else.
  assert.equal((await api('GET', `${B}/invoices`, A.lookup)).status, 403);
  assert.equal((await uget('/overview', A.lookup)).status, 403);
  delete process.env.PARTNER_BILLING_LOOKUP;
  assert.equal((await api('GET', `${L}?q=${encodeURIComponent(name)}`, A.lookup)).status, 404);
});

// ── Outbox resilience with real worker processes (P5b I2 §3) ────────────────
const WORKER = path.join(root, 'specs', 'support', 'outbox-worker.mjs');
/** Start a worker process. Resolves `ready` with its first line; `exit` with its exit code / signal and all lines. */
function workerProcess(name, mode) {
  const env = { ...process.env, PARTNER_USAGE_ADAPTERS: '1', PGAPPNAME: `p5b_${name}` };
  const child = spawn(process.execPath, [WORKER, name, mode], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = []; let buf = ''; let first;
  const ready = new Promise((res) => { first = res; });
  child.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.startsWith('{')) { const j = JSON.parse(l); lines.push(j); first(j); } }
  });
  const exit = new Promise(res => child.on('exit', (code, signal) => res({ code, signal, lines })));
  return { child, ready, exit };
}
const outboxOf = ids => db('PartnerUsageOutbox').whereIn('sourceId', ids).orderBy('id');
const ledgerOf = ids => db('PartnerUsageEvent').whereIn('sourceEventId', ids);
const sixMinutesOn = () => createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, adaptersOn: () => true, now: () => new Date(Date.now() + 6 * 60_000) });

test('resilience: a worker killed while holding claims leaves them claimed until the lease ends; then another records each once', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  try {
    await usage.syncCaptureSwitch();
    await usage.drainOutbox({}); // start from an empty backlog
    const { gymId } = await gymWithOwner();
    const member = await user('member');
    const rows = Array.from({ length: 5 }, () => message(gymId, member));
    await db('CommunicationMessage').insert(rows);
    const w = workerProcess('killed', 'stall-after-claim');
    const claimed = await w.ready;
    const ours = (await outboxOf(rows.map(r => r.id))).map(o => Number(o.id));
    assert.ok(ours.every(id => claimed.claimed.includes(id)), JSON.stringify(claimed));
    w.child.kill('SIGKILL');
    assert.equal((await w.exit).signal, 'SIGKILL');
    // Inside the lease: nobody else takes them, nothing is lost or recorded.
    const early = await usage.drainOutbox({ worker: 'early' });
    assert.ok((await outboxOf(rows.map(r => r.id))).every(o => !o.doneAt && o.claimedBy === 'killed'), JSON.stringify(early));
    assert.equal((await ledgerOf(rows.map(r => r.id))).length, 0);
    // After the lease: reclaimed and recorded exactly once.
    await sixMinutesOn().drainOutbox({ worker: 'reclaimer' });
    const after = await outboxOf(rows.map(r => r.id));
    assert.ok(after.every(o => o.doneAt && o.outcome === 'recorded' && o.claimedBy === 'reclaimer'), JSON.stringify(after.map(o => [o.outcome, o.claimedBy])));
    assert.equal((await ledgerOf(rows.map(r => r.id))).length, 5);
    await db('CommunicationMessage').whereIn('id', rows.map(r => r.id)).del();
  } finally { delete process.env.PARTNER_USAGE_ADAPTERS; await usage.syncCaptureSwitch(); }
});

test('resilience: a crash after the ledger commit but before the acknowledgement is recovered as a repeat, never a second record', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  try {
    await usage.syncCaptureSwitch();
    await usage.drainOutbox({});
    const { gymId } = await gymWithOwner();
    const msg = message(gymId, await user('member'));
    await db('CommunicationMessage').insert(msg);
    const w = workerProcess('crash', 'crash-after-record');
    const said = await w.ready;
    assert.equal(said.outcome, 'recorded');
    assert.equal((await w.exit).signal, 'SIGKILL');
    const o = (await outboxOf([msg.id]))[0];
    assert.equal(o.doneAt, null, 'not acknowledged');
    assert.equal((await ledgerOf([msg.id])).length, 1, 'the ledger record committed');
    const out = await sixMinutesOn().drainOutbox({ worker: 'recover' });
    assert.ok(out.repeat >= 1, JSON.stringify(out));
    const done = (await outboxOf([msg.id]))[0];
    assert.equal(done.outcome, 'repeat'); assert.ok(done.doneAt);
    assert.equal((await ledgerOf([msg.id])).length, 1, 'still one record');
    await db('CommunicationMessage').where({ id: msg.id }).del();
  } finally { delete process.env.PARTNER_USAGE_ADAPTERS; await usage.syncCaptureSwitch(); }
});

test('resilience: a database disconnect mid-batch loses nothing and records nothing twice', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  try {
    await usage.syncCaptureSwitch();
    await usage.drainOutbox({});
    const { gymId } = await gymWithOwner();
    const member = await user('member');
    const rows = Array.from({ length: 8 }, () => message(gymId, member));
    await db('CommunicationMessage').insert(rows);
    const w = workerProcess('disconnect', 'disconnect-after-record');
    const { lines } = await w.exit;
    assert.ok(lines.some(l => 'terminated' in l), JSON.stringify(lines));
    await sixMinutesOn().drainOutbox({ worker: 'after-disconnect' });
    await usage.drainOutbox({ worker: 'after-disconnect-2' });
    const after = await outboxOf(rows.map(r => r.id));
    assert.ok(after.every(o => o.doneAt && ['recorded', 'repeat'].includes(o.outcome)), JSON.stringify(after.map(o => o.outcome)));
    assert.equal((await ledgerOf(rows.map(r => r.id))).length, 8);
    await db('CommunicationMessage').whereIn('id', rows.map(r => r.id)).del();
  } finally { delete process.env.PARTNER_USAGE_ADAPTERS; await usage.syncCaptureSwitch(); }
});

test('resilience: four worker processes at once record 40 rows exactly once each', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  try {
    await usage.syncCaptureSwitch();
    await usage.drainOutbox({});
    const { gymId } = await gymWithOwner();
    const member = await user('member');
    const rows = Array.from({ length: 40 }, () => message(gymId, member));
    await db('CommunicationMessage').insert(rows);
    const ws = ['c1', 'c2', 'c3', 'c4'].map(n => workerProcess(n, 'drain'));
    const ends = await Promise.all(ws.map(w => w.exit));
    assert.ok(ends.every(e => e.code === 0), JSON.stringify(ends));
    const after = await outboxOf(rows.map(r => r.id));
    assert.ok(after.every(o => o.doneAt && o.outcome === 'recorded'), JSON.stringify(after.map(o => o.outcome)));
    assert.equal((await ledgerOf(rows.map(r => r.id))).length, 40);
    assert.ok(new Set(after.map(o => o.claimedBy)).size >= 1);
    await db('CommunicationMessage').whereIn('id', rows.map(r => r.id)).del();
  } finally { delete process.env.PARTNER_USAGE_ADAPTERS; await usage.syncCaptureSwitch(); }
});

test('backfill boundary: the sweep never reads usage from a killed window back in after the resume', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  try {
    await usage.syncCaptureSwitch();
    await usage.drainOutbox({});
    const { gymId } = await gymWithOwner();
    const member = await user('member');
    ok(await upost('/capture/kill', { reason: 'Spec boundary' }));
    const during = message(gymId, member);
    await db('CommunicationMessage').insert(during);
    assert.deepEqual(await usage.runAdapters({}), { skipped: 'capture_killed' });
    await approved('usage_capture_resume', { note: 'Spec boundary resume' }, { finance: true });
    const afterMsg = message(gymId, member, { sentAt: new Date(Date.now() + 1000), updatedAt: new Date(Date.now() + 1000) });
    await db('CommunicationMessage').insert(afterMsg);
    await usage.runAdapters({ at: new Date(Date.now() + 5000) });
    await usage.drainOutbox({});
    assert.equal((await ledgerOf([during.id])).length, 0, 'usage inside the killed window is never captured');
    assert.equal((await ledgerOf([afterMsg.id])).length, 1, 'usage after the resume is captured once');
    await db('CommunicationMessage').whereIn('id', [during.id, afterMsg.id]).del();
  } finally {
    delete process.env.PARTNER_USAGE_ADAPTERS;
    await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).update({ killed: false });
    await usage.syncCaptureSwitch();
  }
});
