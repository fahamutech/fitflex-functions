// Partner monetisation · P5a Consumption and Financial Integrity (owner instructions 1 to 4 of 2026-12-15;
// decisions P5A-D1..D4; docs/plans/partner-monetisation/p5a-reconciliation-2026-12-15.md).
// - P5A-D1: usage whose month is closed waits for a second person, then is funded with its own month's allowance and
//   rate and invoiced in the open period; rejected usage is an exception without charge; the closed month never changes.
// - P5A-X4: repeated partial disputes never give back more than the event used (netted under the account lock).
// - P5A-X5 / D2: invoiced corrections are credit notes by invoice state (unpaid: lower the balance; paid: account
//   credit), tax included in proportion; a draft is refused; never a cash refund.
// - Account-wide authorisations cap the whole account, meter authorisations their meter; caps are gross by default.
// - Revocation is recorded (who, when, which request) and a revoked authorisation never comes back.
// - Durable capture: a trigger writes the outbox in the source's own transaction; a rolled-back source writes nothing;
//   any number of consumers record each source once; a vanished source is an exception; capture follows the switches.
// - SMS: segments are estimated from the text (GSM-7 / UCS-2) and the text is never stored; message meters cannot be
//   billable while the provider does not confirm quantities; a campaign and its messages are never both billable.
// - Held (unreconciled) usage is released only by two people after its exceptions are resolved.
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
import { partnerBillingService as billing, partnerUsageService as usage, partnerPlanService } from '../src/bootstrap/services.mjs';
import { createPartnerUsageService } from '../src/services/partner-usage-service.mjs';
import { PROPOSED_TEST_POLICY } from '../src/shared/partner-billing.mjs';
import { smsSegments } from '../src/shared/partner-usage.mjs';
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
  'PARTNER_BILLING_NOTIFICATIONS', 'PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE', 'PARTNER_USAGE_ADAPTERS', 'PARTNER_USAGE_SYNTHETIC'];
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
async function meter({ billable = true, implementationStatus = 'implemented', precision = 0, partnerTypes = ['trainer'] } = {}) {
  const key = `spec.pu_${tag()}`;
  const m = ok(await upost('/meters', { key, name: `PU meter ${key}`, partnerTypes, unit: 'unit', sourceSystem: 'spec', sourceEventType: 'unit_used' }, A.cfgMaker), 201).meter;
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
  const puGyms = await db('Gym').where('name', 'like', 'PU gym %').pluck('id');
  if (puGyms.length) await db('PartnerGymBillingOwner').whereIn('gymId', puGyms).del();
  await db('Gym').where('name', 'like', 'PU gym %').del();
  await db('PartnerUsageOutbox').where('sourceId', 'like', 'p5a_%').del();
  await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).update({ enabled: false });
  await new Promise(r => server.close(r));
  await db.destroy();
});

async function addOnPack(meters, partnerTypes = ['trainer']) {
  const a = ok(await api('POST', `${X}/catalogue`, A.cfgMaker, { key: `pu.${tag()}`, name: `PU pack ${tag()}`, family: 'engagement', partnerTypes }), 201).addOn;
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

// ── P5A-D1: late usage ──────────────────────────────────────────────────────
test('P5A-D1: usage for a closed month waits for review, is funded with its own month and invoiced in the open one; the closed month is unchanged', async () => {
  const m = await meter();
  await rate(m, 50); await allowance(m, 3);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 100_000, { meterId: m.id });
  const first = await record(p, m, `late-a-${tag()}`, { quantity: 2 }); // 2 of the 3 allowance units
  const svc = later(40);
  ok(await svc.closePeriod({ periodId: first.event.periodId, actor: A.billing.sub }));
  const closedBefore = await db('PartnerUsagePeriod').where({ id: first.event.periodId }).first();
  // Arrives 40 days later but happened in the closed month.
  const late = await db.transaction(trx => svc.recordEvent(trx, { meterKey: m.key, sourceSystem: 'spec', sourceEventId: `late-b-${tag()}`, subjectType: 'trainer', subjectId: p.subjectId, quantity: 4, occurredAt: new Date(new Date(first.event.occurredAt).getTime() + 1000).toISOString(), actor: 'spec' }));
  assert.equal(late.event.late, true);
  assert.deepEqual(late.allocations, [], 'nothing is funded before review');
  const lr = await db('PartnerUsageLateReview').where({ eventId: late.event.id }).first();
  assert.equal(lr.status, 'pending'); assert.equal(lr.entitlementPeriodId, first.event.periodId);
  const list = ok(await uget(`/late-reviews?billingAccountId=${p.account.id}`));
  assert.equal(list.rows.length, 1); assert.equal(list.rows[0].quantity, 4);
  // Reconciliation does not call it unallocated while it waits.
  ok(await upost('/reconciliation/run', { billingAccountId: p.account.id }));
  assert.equal(await db('PartnerUsageException').where({ eventId: late.event.id, kind: 'unallocated' }).first(), undefined);
  // A second person approves: 1 unit left of ITS month's allowance, 3 overage at the month's rate, in the open period.
  await approved('usage_late_review', { reviewId: lr.id, outcome: 'approve' }, { finance: true });
  assert.deepEqual(await fundingOf(late.event.id), [['allowance', 1], ['overage', 3]]);
  const allocs = await db('PartnerUsageAllocation').where({ eventId: late.event.id });
  assert.ok(allocs.every(a => a.entitlementPeriodId === first.event.periodId && a.periodId === late.event.periodId));
  const [rt] = await liveRatings(late.event.id);
  assert.equal(rt.periodId, late.event.periodId); assert.equal(Number(rt.amountTzs), 150);
  assert.deepEqual(await db('PartnerUsagePeriod').where({ id: first.event.periodId }).first(), closedBefore, 'the closed month is untouched');
  assert.equal(await requestError('usage_late_review', { reviewId: lr.id, outcome: 'approve' }), 'review_decided');
  // Rejected late usage: an exception allocation without charge.
  const late2 = await db.transaction(trx => svc.recordEvent(trx, { meterKey: m.key, sourceSystem: 'spec', sourceEventId: `late-c-${tag()}`, subjectType: 'trainer', subjectId: p.subjectId, quantity: 2, occurredAt: new Date(new Date(first.event.occurredAt).getTime() + 2000).toISOString(), actor: 'spec' }));
  const lr2 = await db('PartnerUsageLateReview').where({ eventId: late2.event.id }).first();
  await approved('usage_late_review', { reviewId: lr2.id, outcome: 'reject', note: 'Spec: not ours' }, { finance: true });
  assert.deepEqual(await fundingOf(late2.event.id), [['exception', 2]]);
  assert.equal((await liveRatings(late2.event.id)).length, 0);
});

// ── P5A-X4 and P5A-D2: corrections ──────────────────────────────────────────
test('P5A-X4: repeated partial disputes never give back more than was used; re-rating voids and replaces, never edits', async () => {
  const m = await meter();
  await rate(m, 100);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const pk = await addOnPack({ [m.key]: 5 });
  await approved('addon_grant', { subjectType: 'trainer', subjectId: p.subjectId, addOnVersionId: pk.versionId, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 10 * DAY).toISOString(), agreementRef: 'PU spec' });
  await authorise(p, 100_000, { meterId: m.id });
  const e = await record(p, m, `x4-${tag()}`, { quantity: 8 }); // 5 pack + 3 overage
  const dispute = async qty => ok(await api('POST', '/partner/usage/disputes', p.claims, { eventId: e.event.id, disputedQty: qty, reason: 'duplicate', note: 'Spec' }), 201).dispute;
  const d1 = await dispute(2);
  await approved('usage_correction', { disputeId: d1.id, outcome: 'accept', correctedQty: 2 }, { finance: true });
  let live = await liveRatings(e.event.id);
  assert.equal(live.length, 1); assert.equal(Number(live[0].billableQty), 1); assert.equal(Number(live[0].amountTzs), 100);
  assert.ok(live[0].supersedesId, 'the replacement points at the voided rating');
  const voided = await db('PartnerUsageRating').where({ id: live[0].supersedesId }).first();
  assert.equal(voided.status, 'void'); assert.equal(Number(voided.billableQty), 3, 'the old rating keeps its figures');
  const d2 = await dispute(3); // 1 overage + 2 pack
  await approved('usage_correction', { disputeId: d2.id, outcome: 'accept', correctedQty: 3 }, { finance: true });
  assert.equal((await liveRatings(e.event.id)).length, 0);
  assert.equal(Number((await db('PartnerUsagePack').where({ billingAccountId: p.account.id }).first()).correctedQty), 2);
  // 5 of 8 corrected: a dispute for 4 is refused, 3 is the most.
  const tooMuch = await api('POST', '/partner/usage/disputes', p.claims, { eventId: e.event.id, disputedQty: 4, reason: 'duplicate' });
  assert.equal(tooMuch.status, 400); assert.equal(tooMuch.body.max, 3);
  // A rating's figures can never be edited, even directly.
  await assert.rejects(db('PartnerUsageRating').where({ id: voided.id }).update({ amountTzs: 1 }), /rating cannot be changed/);
  await assert.rejects(db('PartnerUsageRating').where({ id: voided.id }).update({ status: 'rated' }), /rating cannot be changed|void/i);
});

test('P5A-D2: corrections on a part-paid invoice: credit note up to the unpaid balance, the rest account credit; capped per charge', async () => {
  const m = await meter();
  await rate(m, 100);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 100_000, { meterId: m.id });
  const e = await record(p, m, `d2-${tag()}`, { quantity: 10 }); // 10 overage = 1,000 + 18 % = 1,180
  await later(40).closePeriod({ periodId: e.event.periodId, actor: A.billing.sub });
  const [rt] = await liveRatings(e.event.id);
  const line = await db('PartnerInvoiceLine').where({ chargeId: rt.chargeId }).first();
  const issued = ok(await bill(`/invoices/${line.invoiceId}/issue`)).invoice;
  await payPart(issued.id, Number(issued.totalTzs) - 200); // all but TZS 200 paid
  const inv = await db('PartnerInvoice').where({ id: issued.id }).first();
  assert.equal(inv.status, 'partially_paid');
  const d = ok(await api('POST', '/partner/usage/disputes', p.claims, { eventId: e.event.id, disputedQty: 5, reason: 'duplicate', note: 'Spec' }), 201).dispute;
  await approved('usage_correction', { disputeId: d.id, outcome: 'accept', correctedQty: 5 }, { finance: true });
  const cc = await db('PartnerUsageCorrectionCredit').where({ disputeId: d.id }).orderBy('disposition', 'desc');
  assert.deepEqual(cc.map(c => [c.disposition, Number(c.totalTzs)]), [['reduce_balance', 200], ['account_credit', 390]]);
  const entries = await db('PartnerCreditEntry').where({ billingAccountId: p.account.id, sourceType: 'credit_note' });
  assert.equal(entries.length, 1); assert.equal(Number(entries[0].amountTzs), 390, 'only the paid part becomes (non-cash) credit');
  const notes = await db('PartnerCreditNote').where({ invoiceId: inv.id });
  assert.equal(notes.reduce((s, n) => s + Number(n.totalTzs), 0), 590);
  assert.equal(notes.reduce((s, n) => s + Number(n.taxTzs), 0), 90, 'tax reversed in proportion');
  assert.equal(await db('PartnerFinancialAdjustment').where({ billingAccountId: p.account.id, kind: 'refund_request' }).first(), undefined, 'never a cash refund');
  // The ledger rows are append-only.
  await assert.rejects(db('PartnerUsageCorrectionCredit').where({ id: cc[0].id }).update({ totalTzs: 1 }));
});

// ── Spending authorisation ──────────────────────────────────────────────────
test('an account-wide authorisation caps all meters together; caps are gross unless they say net', async () => {
  const a = await meter(); const b = await meter();
  await rate(a, 10); await rate(b, 10);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 118); // account-wide, gross: TZS 100 before 18 % tax = 10 units across both meters
  await record(p, a, `aw-a-${tag()}`, { quantity: 6 });
  await record(p, b, `aw-b-${tag()}`, { quantity: 6 });
  const over = Number((await db('PartnerUsageAllocation').where({ billingAccountId: p.account.id, funding: 'overage' }).sum({ s: 'quantity' }).first()).s);
  assert.equal(over, 10);
  assert.equal(await total(p, b, 'exception'), 2);
  const x = await db('PartnerUsageException').where({ billingAccountId: p.account.id, kind: 'unfunded_usage' }).first();
  assert.equal(x.detail.obligation, 'none'); assert.equal(x.detail.operationalDecision, 'continue_test_mode');
  // Concurrency across meters never exceeds the account cap.
  const q = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(q, 50, { includesTax: false });
  await waves(16, i => record(q, i % 2 ? a : b, `aw-c-${i}-${tag()}`, { quantity: 1 }));
  assert.equal(Number((await db('PartnerUsageAllocation').where({ billingAccountId: q.account.id, funding: 'overage' }).sum({ s: 'quantity' }).first()).s), 5);
});

test('revoking an authorisation records who, when and which request, and a revoked authorisation never comes back', async () => {
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 1000);
  const auth = await db('PartnerUsageOverageAuthorization').where({ billingAccountId: p.account.id }).first();
  assert.equal(auth.includesTax, true);
  const req = await approved('usage_overage_authorize', { action: 'revoke', authorizationId: auth.id }, { finance: true });
  const r = await db('PartnerUsageOverageAuthorization').where({ id: auth.id }).first();
  assert.equal(r.status, 'revoked'); assert.ok(r.revokedAt); assert.equal(r.revokedBy, A.adjApprover.sub); assert.equal(r.revokeRequestId, req.id);
  await assert.rejects(db('PartnerUsageOverageAuthorization').where({ id: auth.id }).update({ status: 'active', revokedAt: null, revokedBy: null, revokeRequestId: null }));
  await assert.rejects(db('PartnerUsageOverageAuthorization').where({ id: auth.id }).update({ capTzs: 5 }));
});

// ── Held usage ──────────────────────────────────────────────────────────────
test('unreconciled usage is held at close and released to the open period by two people only once its exceptions are resolved', async () => {
  const m = await meter();
  await rate(m, 20);
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 100_000, { meterId: m.id });
  const e = await record(p, m, `held-${tag()}`, { quantity: 2 });
  const [x] = await db('PartnerUsageException').insert({ id: uid('pux'), kind: 'price_mismatch', billingAccountId: p.account.id, meterId: m.id, eventId: e.event.id, periodId: e.event.periodId, status: 'open', dedupeKey: `spec:held:${e.event.id}`, detail: {}, isTest: true }).returning('*');
  const svc = later(40);
  await svc.closePeriod({ periodId: e.event.periodId, actor: A.billing.sub });
  const [rt] = await liveRatings(e.event.id);
  assert.equal(rt.status, 'held'); assert.equal(rt.holdReason, 'unreconciled');
  const early = await bill('/requests', { kind: 'usage_held_release', payload: { ratingId: rt.id }, reason: 'Spec too early' }, A.adjMaker);
  assert.equal(early.status, 409); assert.equal(early.body.error, 'exception_still_open');
  ok(await upost(`/exceptions/${x.id}/resolve`, { resolution: 'Spec: price checked against the rate version' }));
  await approved('usage_held_release', { ratingId: rt.id }, { finance: true });
  const [moved] = await liveRatings(e.event.id);
  assert.equal(moved.supersedesId, rt.id); assert.equal(moved.status, 'rated'); assert.notEqual(moved.periodId, e.event.periodId);
  assert.equal(Number(moved.amountTzs), 40);
  assert.equal((await db('PartnerUsageRating').where({ id: rt.id }).first()).status, 'void');
});

// ── Durable capture ─────────────────────────────────────────────────────────
async function gymWithOwner() {
  const gymId = uid('gym');
  await db('Gym').insert({ id: gymId, name: `PU gym ${gymId.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  const owner = await user('gym_operator', { gymId, gymIds: [gymId] });
  return { gymId, owner };
}
const message = (gymId, member, extra = {}) => ({ id: uid('p5a'), senderType: 'gym', gymId, memberId: member, channel: 'sms', category: 'marketing', status: 'sent', sentAt: new Date(), updatedAt: new Date(), body: 'Habari', ...extra });

test('durable capture: the outbox is written in the source transaction, never for a rolled-back one, and recorded once by competing consumers', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  try {
    assert.equal(await usage.syncCaptureSwitch(), true);
    const { gymId } = await gymWithOwner();
    const member = await user('member');
    // Rolled back: no outbox row.
    const gone = message(gymId, member);
    await assert.rejects(db.transaction(async trx => { await trx('CommunicationMessage').insert(gone); throw new Error('spec rollback'); }));
    assert.equal(await db('PartnerUsageOutbox').where({ sourceId: gone.id }).first(), undefined);
    // Committed: one outbox row, then exactly one ledger row whatever the number of consumers.
    const long = 'x'.repeat(161);
    const rows = [message(gymId, member, { body: long }), message(gymId, member, { body: 'Habari 😀' }), message(gymId, member, { status: 'failed', failedAt: new Date(), sentAt: null })];
    await db('CommunicationMessage').insert(rows);
    assert.equal((await db('PartnerUsageOutbox').whereIn('sourceId', rows.map(r => r.id))).length, 3);
    const other = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, adaptersOn: () => true });
    await Promise.all([usage.drainOutbox({ worker: 'a' }), other.drainOutbox({ worker: 'b' }), usage.drainOutbox({ worker: 'c' })]);
    const ledger = await db('PartnerUsageEvent').whereIn('sourceEventId', rows.map(r => r.id));
    assert.equal(ledger.length, 3);
    const byId = Object.fromEntries(ledger.map(l => [l.sourceEventId, l]));
    assert.deepEqual([Number(byId[rows[0].id].providerUnits), byId[rows[0].id].providerUnitsBasis], [2, 'estimated_gsm7']);
    assert.deepEqual([Number(byId[rows[1].id].providerUnits), byId[rows[1].id].providerUnitsBasis], [1, 'estimated_ucs2']);
    assert.equal(byId[rows[2].id].status, 'non_billable');
    assert.ok(!JSON.stringify(ledger).includes(long) && !JSON.stringify(ledger).includes('Habari'), 'the text is never stored');
    const done = await db('PartnerUsageOutbox').whereIn('sourceId', rows.map(r => r.id));
    assert.ok(done.every(o => o.doneAt && o.outcome === 'recorded'), JSON.stringify(done.map(o => o.outcome)));
    // A later update (delivered) adds a second outbox state and changes no quantity.
    await db('CommunicationMessage').where({ id: rows[0].id }).update({ status: 'delivered', deliveredAt: new Date(), updatedAt: new Date() });
    await usage.drainOutbox({});
    assert.equal((await db('PartnerUsageEvent').whereIn('sourceEventId', rows.map(r => r.id))).length, 3);
    // A source that vanished before it was read: an exception, not a silent loss.
    const vanish = message(gymId, member);
    await db('CommunicationMessage').insert(vanish);
    await db('CommunicationMessage').where({ id: vanish.id }).del();
    await usage.drainOutbox({});
    assert.equal((await db('PartnerUsageOutbox').where({ sourceId: vanish.id }).first()).outcome, 'source_missing');
    assert.ok(await db('PartnerUsageException').where({ kind: 'missing_source', sourceRef: `communication_messages:${vanish.id}` }).first());
    made.messages.push(...rows.map(r => r.id), vanish.id);
    await db('CommunicationMessage').whereIn('id', rows.map(r => r.id)).del();
  } finally {
    delete process.env.PARTNER_USAGE_ADAPTERS;
    assert.equal(await usage.syncCaptureSwitch(), false, 'capture follows the switches');
  }
  // Off: a new message writes nothing to the outbox.
  const { gymId } = await gymWithOwner();
  const quiet = message(gymId, await user('member'));
  await db('CommunicationMessage').insert(quiet);
  assert.equal(await db('PartnerUsageOutbox').where({ sourceId: quiet.id }).first(), undefined);
  await db('CommunicationMessage').where({ id: quiet.id }).del();
});

test('a failed record is retried with back-off and becomes an exception after five attempts; the sweep never skips it', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  try {
    await usage.syncCaptureSwitch();
    // A gym with no billing owner: no account, so the outcome is no_account (recorded once, not retried).
    const gymId = uid('gym');
    await db('Gym').insert({ id: gymId, name: `PU gym ${gymId.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
    const msg = message(gymId, await user('member'));
    await db('CommunicationMessage').insert(msg);
    await usage.drainOutbox({});
    assert.equal((await db('PartnerUsageOutbox').where({ sourceId: msg.id }).first()).outcome, 'no_account');
    // A failure while recording (here: the owner lookup throws): retried with back-off, given up after five attempts
    // with an exception, and the error kept only as a code.
    const broken = createPartnerUsageService({ db, plans: { ...partnerPlanService, billingOwnerOfGym: async () => { throw Object.assign(new Error('owner lookup down for +255700000000'), { code: 'ECONNRESET' }); } }, billing, registerKinds: false, adaptersOn: () => true });
    const { gymId: g2 } = await gymWithOwner();
    const fail = message(g2, await user('member'));
    await db('CommunicationMessage').insert(fail);
    const waits = [];
    for (let i = 1; i <= 5; i += 1) {
      await db('PartnerUsageOutbox').where({ sourceId: fail.id }).update({ nextAttemptAt: new Date(0) });
      const before = Date.now();
      await broken.drainOutbox({});
      const o = await db('PartnerUsageOutbox').where({ sourceId: fail.id }).first();
      assert.equal(o.attempts, i);
      assert.ok(!String(o.lastError).includes('+255'), 'no personal data in the error');
      if (i < 5) { assert.equal(o.doneAt, null); waits.push(Math.round((new Date(o.nextAttemptAt) - before) / 60_000)); } else assert.equal(o.outcome, 'gave_up');
    }
    assert.deepEqual(waits, [1, 5, 30, 120], 'back-off grows (1, 5, 30, 120 minutes), then gives up');
    assert.ok(await db('PartnerUsageException').where({ kind: 'capture_failed', sourceRef: `communication_messages:${fail.id}` }).first());
    assert.equal(await db('PartnerUsageEvent').where({ sourceEventId: fail.id }).first(), undefined);
    // The healthy consumer would have recorded it; the sweep path puts its own failures in the outbox too (never skipped).
    await db('CommunicationMessage').where({ id: fail.id }).del();
    const id = uid('p5a');
    await db('PartnerUsageOutbox').insert({ source: 'no_such_source', sourceId: id, state: 'done', attempts: 0, nextAttemptAt: new Date(0) });
    await usage.drainOutbox({});
    const row = await db('PartnerUsageOutbox').where({ sourceId: id }).first();
    assert.equal(row.outcome, 'source_missing', 'an unknown source is treated as missing, never thrown');
    await db('CommunicationMessage').where({ id: msg.id }).del();
  } finally {
    delete process.env.PARTNER_USAGE_ADAPTERS;
    await usage.syncCaptureSwitch();
  }
});

// ── Meter rules ─────────────────────────────────────────────────────────────
test('message meters cannot become billable while the provider does not confirm quantities', async () => {
  const sms = await db('PartnerUsageMeter').where({ key: 'comms.sms' }).first();
  const v = ok(await upost(`/meters/${sms.id}/versions`, { implementationStatus: 'implemented', billable: true, quantityPrecision: 0, completionRule: 'accepted', reconciliationPolicy: 'internal_record' }, A.cfgMaker), 201).version;
  const r = await bill('/requests', { kind: 'usage_meter_version_publish', payload: { versionId: v.id }, reason: 'Spec billable SMS' }, A.cfgMaker);
  assert.equal(r.status, 409); assert.equal(r.body.error, 'provider_quantities_unverified');
  await db('PartnerUsageMeterVersion').where({ id: v.id }).del();
});

test('SMS segments: GSM-7 160 / 153, UCS-2 70 / 67, extension characters count twice', () => {
  assert.deepEqual(smsSegments('Hello'), { segments: 1, basis: 'estimated_gsm7', length: 5 });
  assert.equal(smsSegments('x'.repeat(160)).segments, 1);
  assert.equal(smsSegments('x'.repeat(161)).segments, 2);
  assert.equal(smsSegments('x'.repeat(306)).segments, 2);
  assert.equal(smsSegments('x'.repeat(307)).segments, 3);
  assert.equal(smsSegments('€'.repeat(80)).segments, 1);
  assert.equal(smsSegments('€'.repeat(81)).segments, 2);
  assert.deepEqual(smsSegments('Habari 😀').basis, 'estimated_ucs2');
  assert.equal(smsSegments('ş'.repeat(70)).segments, 1);
  assert.equal(smsSegments('ş'.repeat(71)).segments, 2);
});

// ── BL-41: one connection per usage transaction ─────────────────────────────
test('BL-41: as many concurrent usage transactions as the pool has connections complete (no second connection per transaction); a failed transaction leaves nothing and a retry records once', async () => {
  const m = await meter();
  const pk = await addOnPack({ [m.key]: 100 });
  const parts = [];
  for (let i = 0; i < 10; i += 1) {
    const p = await trainer({ planVersionId: PLAN.basic.versionId });
    await approved('addon_grant', { subjectType: 'trainer', subjectId: p.subjectId, addOnVersionId: pk.versionId, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 10 * DAY).toISOString(), agreementRef: 'PU spec' });
    parts.push(p);
  }
  partnerPlanService.invalidate(); // every transaction resolves the plan inside itself
  const t0 = Date.now();
  // Width 10 = the pool size (P4c needed width 8: each transaction borrowed a second connection to resolve the plan).
  await waves(40, i => record(parts[i % 10], m, `bl41-${i}-${tag()}`, { quantity: 1 }), 10);
  assert.ok(Date.now() - t0 < 30_000, `no pool starvation (took ${Date.now() - t0} ms)`);
  assert.equal((await db('PartnerUsageEvent').where({ meterId: m.id })).length, 40);
  // A transaction that fails after recording: nothing stays (ledger, allocation, pack). The retry records exactly once.
  const p = parts[0];
  const before = await db('PartnerUsagePack').where({ billingAccountId: p.account.id }).first();
  const key = `bl41-fail-${tag()}`;
  await assert.rejects(db.transaction(async (trx) => { await usage.recordEvent(trx, { meterKey: m.key, sourceSystem: 'spec', sourceEventId: key, subjectType: 'trainer', subjectId: p.subjectId, actor: 'spec' }); throw new Error('spec: the operation failed after recording'); }));
  assert.equal(await db('PartnerUsageEvent').where({ sourceEventId: key }).first(), undefined);
  assert.equal(Number((await db('PartnerUsagePack').where({ id: before.id }).first()).consumedQty), Number(before.consumedQty));
  await record(p, m, key); await record(p, m, key);
  assert.equal((await db('PartnerUsageEvent').where({ sourceEventId: key })).length, 1);
  assert.equal(Number((await db('PartnerUsagePack').where({ id: before.id }).first()).consumedQty), Number(before.consumedQty) + 1);
});

// P5b.1 BL-53: after every flow in this file (allocation, re-rating, disputes, corrections, period close, voids), the
// running overage total kept by the database equals an exact recount, for every authorisation, meter and account-wide.
test('P5b.1 BL-53 the running overage total of every authorisation equals an exact recount after all flows', async () => {
  const drift = await db.raw(`SELECT o.id, o."meterId", u."usedNetTzs", u.ratings, c.used, c.n
    FROM "PartnerUsageOverageAuthorization" o LEFT JOIN "PartnerUsageOverageUse" u ON u."authorizationId" = o.id,
    LATERAL partner_usage_overage_use_count(o) c
    WHERE u."authorizationId" IS NULL OR u."usedNetTzs" <> c.used OR u.ratings <> c.n`);
  assert.deepEqual(drift.rows, []);
  const seen = await db.raw(`SELECT count(*) FILTER (WHERE o."meterId" IS NULL) AS account_wide, count(*) FILTER (WHERE o."meterId" IS NOT NULL) AS per_meter,
    count(*) FILTER (WHERE u.ratings > 0) AS used FROM "PartnerUsageOverageAuthorization" o JOIN "PartnerUsageOverageUse" u ON u."authorizationId" = o.id`);
  assert.ok(Number(seen.rows[0].per_meter) > 0 && Number(seen.rows[0].used) > 0, JSON.stringify(seen.rows[0]));
});

test('R-12 a meter draft under a pending publish request cannot be edited; once decided, editing works again', async () => {
  const key = `spec.pu_${tag()}`;
  const m = ok(await upost('/meters', { key, name: `PU meter ${key}`, partnerTypes: ['trainer'], unit: 'unit', sourceSystem: 'spec', sourceEventType: 'unit_used' }, A.cfgMaker), 201).meter;
  made.meters.push(m.id);
  const body = { implementationStatus: 'implemented', billable: true, quantityPrecision: 0, completionRule: 'completed', reconciliationPolicy: 'internal_record' };
  const v = ok(await upost(`/meters/${m.id}/versions`, body, A.cfgMaker), 201).version;
  const pub = ok(await bill('/requests', { kind: 'usage_meter_version_publish', payload: { versionId: v.id }, reason: 'Spec meter review' }, A.cfgMaker), 201).request;
  const edit = await upost(`/meters/${m.id}/versions`, { ...body, versionId: v.id, quantityPrecision: 2 }, A.cfgMaker);
  assert.deepEqual([edit.status, edit.body.error], [409, 'meter_version_under_review']);
  assert.equal(Number((await db('PartnerUsageMeterVersion').where({ id: v.id }).first()).quantityPrecision), 0);
  ok(await bill(`/requests/${pub.id}/decide`, { decision: 'reject', note: 'not yet' }, A.cfgChecker));
  assert.ok([200, 201].includes((await upost(`/meters/${m.id}/versions`, { ...body, versionId: v.id, quantityPrecision: 2 }, A.cfgMaker)).status));
});

// ── R-16 option B (owner 2026-12-16 §6), tested in isolation: a capture fault never blocks the partner and is never lost ──
test('R-16 capture isolation: fail-closed by default; in isolate mode the operation succeeds, the failure is recorded without content and recovered from the source', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  const fault = `CREATE OR REPLACE FUNCTION spec_r16_fault() RETURNS trigger AS $$ BEGIN
      IF NEW."sourceId" LIKE 'r16f_%' AND NEW.state <> 'retry' THEN RAISE EXCEPTION 'spec outbox fault'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS spec_r16_fault_trg ON "PartnerUsageOutbox";
    CREATE TRIGGER spec_r16_fault_trg BEFORE INSERT ON "PartnerUsageOutbox" FOR EACH ROW EXECUTE FUNCTION spec_r16_fault();`;
  const ids = [];
  try {
    assert.equal(await usage.syncCaptureSwitch(), true);
    await db.raw(fault);
    const { gymId } = await gymWithOwner();
    const member = await user('member');
    const msg = () => { const m = message(gymId, member, { id: `r16f_${uid('m')}` }); ids.push(m.id); return m; };
    // Default: fail-closed, exactly as before.
    assert.equal((await usage.captureStatus()).failureMode, 'fail_closed');
    const blocked = msg();
    await assert.rejects(db('CommunicationMessage').insert(blocked), /spec outbox fault/);
    assert.equal(await db('CommunicationMessage').where({ id: blocked.id }).first(), undefined);
    // Isolate: the gym's message is saved; a content-free failure row is written instead of the outbox row.
    await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).update({ failureMode: 'isolate' });
    const kept = msg(); const vanished = msg();
    await db('CommunicationMessage').insert([kept, vanished]);
    assert.ok(await db('CommunicationMessage').where({ id: kept.id }).first(), 'the partner operation succeeded');
    const failures = await db('PartnerUsageCaptureFailure').whereIn('sourceId', [kept.id, vanished.id]).orderBy('id');
    assert.deepEqual(failures.map(f => [f.source, f.sqlstate, f.recoveredAt]), [['communication_messages', 'P0001', null], ['communication_messages', 'P0001', null]]);
    assert.ok(!JSON.stringify(failures).includes('Habari') && !JSON.stringify(failures).includes(member), 'no content, no person');
    assert.equal((await db('PartnerUsageOutbox').whereIn('sourceId', [kept.id, vanished.id])).length, 0);
    assert.equal((await usage.captureStatus()).captureFailures.waiting >= 2, true);
    // Recovery: the source is re-read. One source vanished meanwhile: recorded as missing, never billed.
    await db('CommunicationMessage').where({ id: vanished.id }).del();
    const [r1, r2] = await Promise.all([usage.recoverCaptureFailures({}), usage.recoverCaptureFailures({})]);
    assert.ok(r1.recovered + r2.recovered >= 2, 'two workers, each failure queued once');
    assert.equal((await db('PartnerUsageOutbox').whereIn('sourceId', [kept.id, vanished.id])).length, 2);
    await usage.drainOutbox({});
    const ledger = await db('PartnerUsageEvent').whereIn('sourceEventId', [kept.id, vanished.id]);
    assert.deepEqual(ledger.map(l => l.sourceEventId), [kept.id], 'only the authoritative, existing source is recorded');
    assert.equal((await db('PartnerUsageOutbox').where({ sourceId: vanished.id }).first()).outcome, 'source_missing');
    assert.ok((await db('PartnerUsageCaptureFailure').whereIn('sourceId', [kept.id, vanished.id])).every(f => f.outcome === 'queued_for_retry'));
    // If even the failure row cannot be written, the operation fails (never a silent loss).
    await db.raw(`CREATE OR REPLACE FUNCTION spec_r16_fault2() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'spec failure-row fault'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER spec_r16_fault2_trg BEFORE INSERT ON "PartnerUsageCaptureFailure" FOR EACH ROW EXECUTE FUNCTION spec_r16_fault2();`);
    try {
      const lost = msg();
      await assert.rejects(db('CommunicationMessage').insert(lost), /spec failure-row fault/);
    } finally { await db.raw('DROP TRIGGER IF EXISTS spec_r16_fault2_trg ON "PartnerUsageCaptureFailure"; DROP FUNCTION IF EXISTS spec_r16_fault2()'); }
  } finally {
    await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).update({ failureMode: 'fail_closed' });
    await db.raw('DROP TRIGGER IF EXISTS spec_r16_fault_trg ON "PartnerUsageOutbox"; DROP FUNCTION IF EXISTS spec_r16_fault()');
    made.messages.push(...ids);
    delete process.env.PARTNER_USAGE_ADAPTERS;
    assert.equal(await usage.syncCaptureSwitch(), false);
  }
});

// ── P7.0 §3 / §4 (owner decisions, 24 Dec 2026) ──────────────────────────────
test('OD-1 / P7.0 §4: a gym\'s usage is funded only while that gym is designated to the funding account; fallback attribution is held (no charge); usage purchases are allowed at the designated scope only', async () => {
  on();
  const m = await meter({ partnerTypes: ['gym'] });
  await rate(m, 50);
  const g1 = uid('gym'); const g2 = uid('gym');
  await db('Gym').insert([g1, g2].map(id => ({ id, name: `PU gym ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() })));
  const o = await user('gym_operator', { gymId: g1, gymIds: [g1, g2] });
  ok(await bill('/accounts/tax-jurisdiction', { subjectType: 'gym_owner', subjectId: o, jurisdiction: 'TZ-PUTEST' }));
  await commercial('billing_owner_set', { gymId: g1, ownerUserId: o, commitmentsReviewed: true });
  partnerPlanService.invalidate();
  const account = await db('PartnerBillingAccount').where({ subjectType: 'gym_owner', subjectId: o }).first();
  const p = { subjectType: 'gym_owner', subjectId: o, account, claims: { sub: o, userType: 'gym_operator', gymIds: [g1, g2] } };
  // Authority: refused for the account-wide products, with a usage-only scope naming the designated gym.
  const a = await partnerPlanService.commercialAuthorityOf({ subjectType: 'gym_owner', subjectId: o, self: true });
  assert.equal(a.authorised, false); assert.equal(a.reason, 'billing_owner_not_designated');
  assert.deepEqual(a.scope, { usageOnly: true, gymIds: [g1], excluded: [{ gymId: g2, reason: 'billing_owner_not_designated' }] });
  // g2 has no designation: billing attribution falls back to o (oldest owner), but that is attribution, not authority.
  assert.deepEqual(await partnerPlanService.billingOwnerOfGym(g2, { detail: true }).then(b => [b.ownerId, b.basis]), [o, 'oldest_owner']);
  await authorise(p, 100_000);
  const at1 = await record(p, m, uid('od1'), { quantity: 2, contextType: 'gym', contextId: g1 });
  const at2 = await record(p, m, uid('od1'), { quantity: 3, contextType: 'gym', contextId: g2 });
  const funded = async id => (await fundingOf(id)).every(([f]) => f !== 'exception');
  assert.ok(await funded(at1.event.id), 'the designated gym is funded by the owner\'s account as usual');
  assert.deepEqual(await fundingOf(at2.event.id), [['exception', 3]], 'the undesignated gym is never funded by the owner\'s account');
  const held = await db('PartnerUsageAllocation').where({ eventId: at2.event.id }).first();
  assert.equal(held.reason, 'billing_owner_not_designated');
  assert.equal((await liveRatings(at2.event.id)).length, 0, 'no rating, so no charge and no obligation');
  const ex = await db('PartnerUsageException').where({ eventId: at2.event.id, kind: 'unfunded_usage' }).first();
  assert.ok(ex); assert.equal(ex.detail.obligation, 'none'); assert.equal(ex.detail.attribution, 'oldest_owner'); assert.equal(ex.detail.gymId, g2);
  // Usage that is not tied to a gym and trainer/vendor usage are unaffected (checked by the rest of this file).
  // Partner routes: a usage-only owner may ask for overage cover and order a usage pack, but not an entitlement add-on.
  for (const f of ['PARTNER_ADDONS_SELF_SERVICE']) process.env[f] = '1';
  try {
    const ov = await api('POST', '/partner/usage/overage-authorizations', p.claims, { capTzs: 5000, expiresAt: new Date(Date.now() + 10 * DAY).toISOString() });
    assert.ok([200, 201].includes(ov.status), JSON.stringify(ov.body));
    const pack = await addOnPack({ [m.key]: 100 }, ['gym']);
    // P7.0 closure §3: the server names the scope the apps show before confirmation (they never decide it).
    process.env.PARTNER_COMMERCIAL_CENTRE = '1'; partnerPlanService.invalidate();
    try {
      const ov2 = ok(await api('GET', '/partner/centre', p.claims));
      assert.equal(ov2.viewer.usagePurchasingOnly, true);
      assert.deepEqual(ov2.viewer.usageScope.eligibleGyms.map(x => x.id), [g1]);
      assert.deepEqual(ov2.viewer.usageScope.excludedGyms.map(x => [x.id, x.reason]), [[g2, 'billing_owner_not_designated']]);
      assert.ok(ov2.viewer.usageScope.eligibleGyms[0].name.startsWith('PU gym'));
    } finally { delete process.env.PARTNER_COMMERCIAL_CENTRE; partnerPlanService.invalidate(); }
    const offers = ok(await api('GET', '/partner/addons', p.claims)).addOns;
    const packOffer = offers.find(x => x.version?.id === pack.versionId);
    assert.ok(packOffer, 'the pack is offered'); assert.equal(packOffer.usageOnly, true, 'a usage pack is marked usage-only');
    const packOrder = await api('POST', '/partner/addons/orders', p.claims, { addOnVersionId: pack.versionId });
    assert.notEqual(packOrder.body.error, 'billing_owner_not_designated', 'authority passed for a usage-only pack');
    assert.equal(packOrder.body.error, 'addon_not_for_sale', 'then the ordinary checks run (this spec pack is complimentary)');
    const cap = ok(await api('POST', `${X}/catalogue`, A.cfgMaker, { key: `pu.${tag()}`, name: `PU cap ${tag()}`, family: 'engagement', partnerTypes: ['gym'] }), 201).addOn;
    made.addOns.push(cap.id);
    const cv = ok(await api('POST', `${X}/catalogue/${cap.id}/versions`, A.cfgMaker, { kind: 'additive_capacity', grants: { limits: { 'gym.staff_seats': 2 } }, mergeMethod: 'add', billingModel: 'complimentary', durationDays: 30 }), 201).version;
    await approved('addon_version_publish', { versionId: cv.id });
    assert.equal((await api('POST', '/partner/addons/orders', p.claims, { addOnVersionId: cv.id })).body.error, 'billing_owner_not_designated', 'an entitlement add-on would reach every gym: refused');
    const capOffer = ok(await api('GET', '/partner/addons', p.claims)).addOns.find(x => x.version?.id === cv.id);
    assert.ok(capOffer, 'the capacity add-on is offered'); assert.equal(capOffer.usageOnly, false, 'an entitlement add-on is account-wide, never usage-only');
  } finally { delete process.env.PARTNER_ADDONS_SELF_SERVICE; }
  // Once g2 is designated to o, its new usage is funded normally; the held event stays held for finance to resolve.
  await commercial('billing_owner_set', { gymId: g2, ownerUserId: o, commitmentsReviewed: true });
  partnerPlanService.invalidate();
  assert.equal((await partnerPlanService.commercialAuthorityOf({ subjectType: 'gym_owner', subjectId: o, self: true })).authorised, true);
  const after2 = await record(p, m, uid('od1'), { quantity: 1, contextType: 'gym', contextId: g2 });
  assert.ok(await funded(after2.event.id));
  assert.deepEqual(await fundingOf(at2.event.id), [['exception', 3]]);
  // Designated to ANOTHER owner: o's account never funds it either.
  const g3 = uid('gym');
  await db('Gym').insert({ id: g3, name: `PU gym ${g3.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  const other = await user('gym_operator', { gymId: g3, gymIds: [g3] });
  await db('User').where({ id: o }).update({ gymIds: [g1, g2, g3] });
  await commercial('billing_owner_set', { gymId: g3, ownerUserId: other, commitmentsReviewed: true });
  partnerPlanService.invalidate();
  const at3 = await record(p, m, uid('od1'), { quantity: 1, contextType: 'gym', contextId: g3 });
  assert.deepEqual(await fundingOf(at3.event.id), [['exception', 1]]);
  assert.equal((await db('PartnerUsageException').where({ eventId: at3.event.id }).first()).detail.attribution, 'designated_to_another_owner');
});
