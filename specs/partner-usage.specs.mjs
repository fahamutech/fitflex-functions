// Partner monetisation · P4c Usage-Based Monetisation (docs/partner-usage-api.md; owner instructions 1 to 4, 2026-12-12).
// - Off by default: every route 404 while PARTNER_USAGE is off.
// - Meter registry: versioned, never billable merely by existing, an unreliable meter can never be billable, essential
//   operations are never metered, publishing needs a second person.
// - Ledger: append-only, one row per source event (deterministic idempotency key) whatever the retries or concurrency;
//   failed / refused operations are never funded or charged; confirmations move forward only.
// - Allocation: allowance → packs (earliest expiry) → authorised overage → exception without charge; the operational
//   default (Free) plan is unlimited for meters it does not mention (P4C-D1); concurrent use never overdraws a pack.
// - Packs: paid only after a verified payment, complimentary by approval; reserve / confirm / release idempotent.
// - Rating: the rate in force when the usage happened, integer TZS half-up; a new rate never changes rated usage.
// - Periods: closing turns rated overage into one deterministic usage charge per meter and rate on the consolidated
//   draft invoice, once; packs are never charged again; disputed usage is held; late usage goes to the next period.
// - Disputes and corrections: the original is never changed; a correction gives the funding back; invoiced usage
//   becomes one account credit, never a cash refund.
// - Reconciliation finds differences and opens exceptions; partner routes see only the caller's own account.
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
import { PROPOSED_TEST_POLICY, CHARGE_SOURCES } from '../src/shared/partner-billing.mjs';
import { planAllocation, rateAmount, idempotencyKey, usageMonth, monthLabel, closesAt } from '../src/shared/partner-usage.mjs';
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
const made = { users: [], plans: [], addOns: [], meters: [] };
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
  await new Promise(r => server.close(r));
  await db.destroy();
});

// ── Switches, registry and approvals ────────────────────────────────────────
test('off by default: every usage route is 404 and the flags need PARTNER_BILLING', async () => {
  for (const f of FLAGS) delete process.env[f];
  assert.equal(flagFns.partnerUsageOn(), false);
  process.env.PARTNER_USAGE = '1';
  assert.equal(flagFns.partnerUsageOn(), false, 'PARTNER_USAGE alone is not enough');
  for (const url of ['/overview', '/meters', '/events', '/packs', '/periods', '/exceptions', '/report']) assert.equal((await uget(url)).status, 404, url);
  assert.equal((await upost('/jobs/run')).status, 404);
  assert.equal((await api('GET', '/partner/usage', { sub: 'x', userType: 'trainer' })).status, 404);
  assert.equal(CHARGE_SOURCES.includes('usage'), true, 'P4c adds usage as a charge source');
});

test('registry: the twelve assessed meters exist, none billable; an unreliable meter can never be billable; essential operations are refused', async () => {
  const r = ok(await uget('/meters'));
  const seeded = r.meters.filter(m => m.id.startsWith('pum_') && !m.key.startsWith('spec.'));
  assert.equal(seeded.length, 12);
  for (const m of seeded) assert.equal(m.billable, false, `${m.key} is never billable merely by existing`);
  const byKey = Object.fromEntries(seeded.map(m => [m.key, m.currentVersion.implementationStatus]));
  assert.equal(byKey['promo.impressions'], 'unreliable');
  assert.equal(byKey['comms.sms'], 'implemented');
  assert.equal(r.meters.find(m => m.key === 'comms.sms').currentVersion.completionRule, 'accepted', 'P4C-D3: SMS counts when the provider accepts it');
  const sms = seeded.find(m => m.key === 'promo.impressions');
  const bad = await upost(`/meters/${sms.id}/versions`, { implementationStatus: 'unreliable', billable: true }, A.cfgMaker);
  assert.equal(bad.status, 409); assert.equal(bad.body.error, 'meter_not_reliable');
  const ess = await upost('/meters', { key: `spec.pu_${tag()}`, name: 'Check-ins', partnerTypes: ['gym'], unit: 'checkin', sourceSystem: 'checkin', sourceEventType: 'checkin' }, A.cfgMaker);
  assert.equal(ess.status, 409); assert.equal(ess.body.error, 'essential_operation');
  // Permissions: a viewer cannot configure, a commercial maker cannot run periods.
  assert.equal((await upost('/meters', { key: `spec.pu_${tag()}` }, A.view)).status, 403);
  assert.equal((await upost('/reconciliation/run', {}, A.cfgMaker)).status, 403);
});

test('a meter version is published by a second person only, and an approved version never changes', async () => {
  const m = ok(await upost('/meters', { key: `spec.pu_${tag()}`, name: 'PU self', partnerTypes: ['trainer'], unit: 'unit', sourceSystem: 'spec', sourceEventType: 'x' }, A.cfgBoth), 201).meter;
  made.meters.push(m.id);
  const v = ok(await upost(`/meters/${m.id}/versions`, { billable: true }, A.cfgBoth), 201).version;
  const req = ok(await bill('/requests', { kind: 'usage_meter_version_publish', payload: { versionId: v.id }, reason: 'Spec own publish' }, A.cfgBoth), 201).request;
  const own = await bill(`/requests/${req.id}/decide`, { decision: 'approve' }, A.cfgBoth);
  assert.equal(own.status, 403, JSON.stringify(own.body));
  ok(await bill(`/requests/${req.id}/decide`, { decision: 'approve' }, A.cfgChecker));
  const again = await upost(`/meters/${m.id}/versions`, { versionId: v.id, billable: false }, A.cfgBoth);
  assert.equal(again.status, 409); assert.equal(again.body.error, 'meter_version_not_draft');
  await assert.rejects(db('PartnerUsageMeterVersion').where({ id: v.id }).update({ billable: false }), /approved/i);
});

// ── Ledger ──────────────────────────────────────────────────────────────────
test('idempotent: the same source event recorded 20 times (8 at once), and again later, is one ledger row and one allocation', async () => {
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const results = await Promise.all(Array.from({ length: 8 }, () => record(p, M.main, 'dup-1')));
  results.push(...await waves(12, () => record(p, M.main, 'dup-1')));
  assert.equal(results.filter(r => r.created).length, 1);
  await record(p, M.main, 'dup-1');
  const rows = await db('PartnerUsageEvent').where({ billingAccountId: p.account.id, sourceEventId: 'dup-1' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].idempotencyKey, idempotencyKey(M.main.key, 'spec', 'dup-1'));
  assert.deepEqual(await fundingOf(rows[0].id), [['allowance', 1]]);
});

test('failed, refused and pending operations are never funded; a confirmation moves forward once; a contradiction is an exception', async () => {
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const failed = await record(p, M.main, 'f-1', { status: 'non_billable', nonBillableReason: 'provider_refused', providerCostTzs: 12 });
  assert.equal(failed.event.status, 'non_billable');
  assert.deepEqual(await fundingOf(failed.event.id), []);
  const pending = await record(p, M.main, 'p-1', { status: 'pending_confirmation' });
  assert.deepEqual(await fundingOf(pending.event.id), []);
  // The callback arrives (twice).
  ok(await upost('/events/confirm', { idempotencyKey: pending.event.idempotencyKey, status: 'verified' }));
  ok(await upost('/events/confirm', { idempotencyKey: pending.event.idempotencyKey, status: 'verified' }));
  assert.deepEqual(await fundingOf(pending.event.id), [['allowance', 1]]);
  // A late, contradictory callback changes nothing and is put in front of a person.
  ok(await upost('/events/confirm', { idempotencyKey: pending.event.idempotencyKey, status: 'non_billable', reason: 'provider_refused' }));
  assert.equal((await db('PartnerUsageEvent').where({ id: pending.event.id }).first()).status, 'verified');
  assert.ok(await db('PartnerUsageException').where({ eventId: pending.event.id, kind: 'conflicting_confirmation' }).first());
  // Ledger rows are never deleted or changed.
  await assert.rejects(db.transaction(async (trx) => { await trx.raw("SET LOCAL fitflex.audit_test_bypass = 'off'"); await trx('PartnerUsageEvent').where({ id: failed.event.id }).del(); }), /never deleted/);
  await assert.rejects(db('PartnerUsageEvent').where({ id: pending.event.id }).update({ quantity: 5 }), /cannot be changed/);
});

test('the ledger holds no message contents or payloads: only ids, codes and quantities', async () => {
  const cols = Object.keys(await db('PartnerUsageEvent').columnInfo());
  for (const c of ['body', 'title', 'payload', 'content', 'message', 'raw', 'phone', 'email']) assert.equal(cols.includes(c), false, c);
  const p = await trainer();
  await assert.rejects(record(p, M.main, 'bad', { status: 'non_billable', nonBillableReason: 'Provider said: phone +255700000000 invalid' }), e => e?.out?.error === 'invalid_field' || /invalid_field/.test(String(e?.message)));
});

// ── Allocation ──────────────────────────────────────────────────────────────
test('P4C-D1: on the Free default plan a meter the plan does not mention is unlimited, and nothing is rated', async () => {
  const p = await trainer();
  const r = await record(p, M.main, 'free-1', { quantity: 5000 });
  assert.deepEqual(r.allocations.map(a => [a.funding, Number(a.quantity)]), [['unlimited', 5000]]);
  assert.equal(await db('PartnerUsageRating').where({ eventId: r.event.id }).first(), undefined);
});

test('precedence: allowance, then the pack that expires first, then authorised overage, then an exception without charge', async () => {
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  // Two complimentary packs (approved grants): 50 units expiring in 10 days, 30 units expiring in 5 days.
  const pack = await addOnPack({ [M.main.key]: 50 });
  const pack2 = await addOnPack({ [M.main.key]: 30 });
  await approved('addon_grant', { subjectType: 'trainer', subjectId: p.subjectId, addOnVersionId: pack.versionId, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 10 * DAY).toISOString(), agreementRef: 'PU spec' });
  await approved('addon_grant', { subjectType: 'trainer', subjectId: p.subjectId, addOnVersionId: pack2.versionId, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 5 * DAY).toISOString(), agreementRef: 'PU spec' });
  // A complimentary pack is approved, never sold: no charge, invoice or payment request exists for it.
  for (const t of ['PartnerCharge', 'PartnerInvoice', 'PartnerPaymentNotice']) assert.equal(Number((await db(t).where({ billingAccountId: p.account.id }).count({ c: '*' }).first()).c), 0, t);
  const packs = await db('PartnerUsagePack').where({ billingAccountId: p.account.id }).orderBy('expiresAt');
  assert.equal(packs.length, 2);
  await authorise(p, 35 * 10, { includesTax: false }); // ten units of overage at TZS 35 before tax (P5a: caps are gross unless they say net)
  const r = await record(p, M.main, 'big-1', { quantity: 300 });
  assert.deepEqual(r.allocations.map(a => [a.funding, a.fundingId === packs[0].id ? 'first' : a.fundingId === packs[1].id ? 'second' : null, Number(a.quantity)]), [
    ['allowance', null, 200], ['pack', 'first', 30], ['pack', 'second', 50], ['overage', null, 10], ['exception', null, 10],
  ]);
  const rating = await db('PartnerUsageRating').where({ eventId: r.event.id }).first();
  assert.equal(Number(rating.billableQty), 10); assert.equal(Number(rating.amountTzs), 350);
  assert.ok(await db('PartnerUsageException').where({ eventId: r.event.id, kind: 'unfunded_usage' }).first());
  // Preview of one more unit writes nothing: overage cap reached → would be an exception.
  const before = await db('PartnerUsageEvent').count({ c: '*' }).first();
  const pv = ok(await uget(`/preview?billingAccountId=${p.account.id}&meterKey=${M.main.key}&quantity=1`));
  assert.equal(pv.createsObligation, false); assert.equal(pv.verdict, 'unfunded_would_be_exception');
  assert.deepEqual((await db('PartnerUsageEvent').count({ c: '*' }).first()), before);
});

test('concurrency: 25 uses, 8 at a time across two service instances, against a 10-unit pack consume exactly 10 and never overdraw', async () => {
  const meterNoAllowance = await meter();
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const pk = await addOnPack({ [meterNoAllowance.key]: 10 });
  await approved('addon_grant', { subjectType: 'trainer', subjectId: p.subjectId, addOnVersionId: pk.versionId, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 10 * DAY).toISOString(), agreementRef: 'PU spec' });
  // A second service instance stands in for a second application instance on the same database.
  const other = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false });
  await waves(25, i => db.transaction(trx => (i % 2 ? other : usage).recordEvent(trx, { meterKey: meterNoAllowance.key, sourceSystem: 'spec', sourceEventId: `c-${i}`, subjectType: 'trainer', subjectId: p.subjectId, actor: 'spec' })));
  assert.equal((await db('PartnerUsageEvent').where({ meterId: meterNoAllowance.id })).length, 25, 'every event committed');
  assert.equal(await total(p, meterNoAllowance, 'pack'), 10);
  assert.equal(await total(p, meterNoAllowance, 'exception'), 15);
  const row = await db('PartnerUsagePack').where({ billingAccountId: p.account.id }).first();
  assert.equal(Number(row.consumedQty), 10); assert.equal(row.status, 'exhausted');
});

test('packs: reserve / confirm / release are idempotent; a reservation is honoured even if the pack expires meanwhile', async () => {
  const m = await meter();
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const pk = await addOnPack({ [m.key]: 20 });
  await approved('addon_grant', { subjectType: 'trainer', subjectId: p.subjectId, addOnVersionId: pk.versionId, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 10 * DAY).toISOString(), agreementRef: 'PU spec' });
  const key = `res-${tag()}`;
  const [a, b] = await Promise.all([upost('/reservations', { billingAccountId: p.account.id, meterKey: m.key, quantity: 8, reservationKey: key }), upost('/reservations', { billingAccountId: p.account.id, meterKey: m.key, quantity: 8, reservationKey: key })]);
  assert.ok([a.status, b.status].every(s => s === 200 || s === 201), JSON.stringify([a.body, b.body]));
  let pack = await db('PartnerUsagePack').where({ billingAccountId: p.account.id }).first();
  assert.equal(Number(pack.reservedQty), 8);
  assert.equal((await upost('/reservations', { billingAccountId: p.account.id, meterKey: m.key, quantity: 13, reservationKey: `res-${tag()}` })).body.error, 'insufficient_pack_balance');
  // The pack's date passes while the units are held: they are still honoured.
  await db('PartnerUsagePack').where({ id: pack.id }).update({ activatesAt: new Date(Date.now() - 2 * DAY), expiresAt: new Date(Date.now() - 1000) });
  ok(await upost(`/reservations/${key}/confirm`, { sourceEventId: 'op-1' }));
  ok(await upost(`/reservations/${key}/confirm`, { sourceEventId: 'op-1' }));
  pack = await db('PartnerUsagePack').where({ id: pack.id }).first();
  assert.equal(Number(pack.reservedQty), 0); assert.equal(Number(pack.consumedQty), 8);
  // An expired pack cannot fund new usage.
  const r = await record(p, m, 'after-expiry');
  assert.deepEqual(r.allocations.map(x => x.funding), ['exception']);
  // Release is idempotent too.
  await db('PartnerUsagePack').where({ id: pack.id }).update({ expiresAt: new Date(Date.now() + DAY) });
  const k2 = `res-${tag()}`;
  ok(await upost('/reservations', { billingAccountId: p.account.id, meterKey: m.key, quantity: 2, reservationKey: k2 }), 201);
  ok(await upost(`/reservations/${k2}/release`)); ok(await upost(`/reservations/${k2}/release`));
  pack = await db('PartnerUsagePack').where({ id: pack.id }).first();
  assert.equal(Number(pack.reservedQty), 0); assert.equal(Number(pack.consumedQty), 8);
});

test('a paid pack starts only after a verified, approved payment, and its usage is never charged again', async () => {
  const m = await meter();
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  // The owner's fixture pack: 500 units for TZS 15,000 (configuration only).
  const pk = await addOnPack({ [m.key]: 500 }, { priceTzs: 15000 });
  const o = ok(await api('POST', `${X}/orders`, A.billing, { subjectType: 'trainer', subjectId: p.subjectId, addOnVersionId: pk.versionId }), 201);
  assert.equal(await db('PartnerUsagePack').where({ billingAccountId: p.account.id }).first(), undefined, 'no balance before payment');
  await payInvoice(o.invoice.id);
  const pack = await db('PartnerUsagePack').where({ billingAccountId: p.account.id }).first();
  assert.equal(Number(pack.purchasedQty), 500); assert.ok(pack.chargeId);
  await record(p, m, 'pk-1', { quantity: 40 });
  assert.equal(await total(p, m, 'pack'), 40);
  assert.equal(await db('PartnerUsageRating').where({ billingAccountId: p.account.id, meterId: m.id }).first(), undefined, 'pack usage is not rated');
});

// ── Rating, periods, charges ────────────────────────────────────────────────
test('rating: the rate in force when it happened, integer TZS half-up; a new rate never changes rated usage', async () => {
  assert.equal(rateAmount(2.5, 35), 88); assert.equal(rateAmount(0.001, 35), 0); assert.equal(rateAmount(1.5, 3), 5);
  const m = await meter({ precision: 1 });
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 35 });
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 10_000, { meterId: m.id });
  const a = await record(p, m, 'r-1', { quantity: 2.5 });
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 50 });
  const b = await record(p, m, 'r-2', { quantity: 1 });
  const [ra, rb] = await Promise.all([db('PartnerUsageRating').where({ eventId: a.event.id }).first(), db('PartnerUsageRating').where({ eventId: b.event.id }).first()]);
  assert.equal(Number(ra.amountTzs), 88); assert.equal(Number(ra.unitPriceTzs), 35);
  assert.equal(Number(rb.amountTzs), 50);
  await assert.rejects(db('PartnerUsageRateVersion').where({ id: ra.rateVersionId }).update({ unitPriceTzs: 1 }), /rate/i);
  const bad = await bill('/requests', { kind: 'usage_rate_set', payload: { meterId: m.id, unitPriceTzs: 10, effectiveFrom: new Date(Date.now() - 5 * DAY).toISOString() }, reason: 'Spec backdated rate' }, A.cfgMaker);
  assert.equal(bad.status, 400, 'a rate is never backdated');
});

test('period close: one deterministic usage charge per meter and rate on the consolidated draft, once; disputed usage held; late usage goes to the next period', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 35 });
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 100_000, { meterId: m.id });
  const e1 = await record(p, m, 'pc-1', { quantity: 4 });
  const e2 = await record(p, m, 'pc-2', { quantity: 6 });
  const disputed = await record(p, m, 'pc-3', { quantity: 3 });
  ok(await upost('/disputes', { eventId: disputed.event.id, reason: 'not_sent', note: 'Partner says it never went out' }), 201);
  const listed = ok(await uget(`/disputes?billingAccountId=${p.account.id}`));
  assert.deepEqual(listed.rows.map(d => [d.eventId, d.status, d.partner?.billingAccountId]), [[disputed.event.id, 'open', p.account.id]]);
  const later = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, now: () => new Date(Date.now() + 40 * DAY) });
  const period = await db('PartnerUsagePeriod').where({ id: e1.event.periodId }).first();
  assert.equal(new Date(period.startsAt).toISOString(), usageMonth(new Date()).startsAt.toISOString());
  const early = await upost(`/periods/${period.id}/close`);
  assert.equal(early.status, 409); assert.equal(early.body.error, 'period_not_ended');
  const closed = await later.closePeriod({ periodId: period.id, actor: A.billing.sub });
  assert.equal(closed.status, 200, JSON.stringify(closed));
  const again = await later.closePeriod({ periodId: period.id, actor: A.billing.sub });
  assert.equal(again.repeated, true);
  const charges = await db('PartnerCharge').where({ billingAccountId: p.account.id, sourceType: 'usage' });
  assert.equal(charges.length, 1);
  assert.equal(charges[0].quantity, 10); assert.equal(Number(charges[0].unitPriceTzs), 35);
  assert.match(charges[0].sourceKey, new RegExp(`^usage:${period.id}:${m.id}:`));
  assert.ok(charges[0].invoiceId, 'joined the consolidated draft invoice');
  assert.equal((await db('PartnerInvoice').where({ id: charges[0].invoiceId }).first()).status, 'draft', 'nothing is issued automatically');
  assert.equal((await db('PartnerUsageRating').where({ eventId: disputed.event.id }).first()).status, 'held');
  assert.equal((await db('PartnerUsageRating').where({ eventId: e2.event.id }).first()).status, 'invoiced');
  // A late event for the closed month goes to the next open period, marked late, still dated when it happened.
  const late = await record(p, m, 'pc-late', { quantity: 1 });
  assert.notEqual(late.event.periodId, period.id); assert.equal(late.event.late, true);
  assert.ok(late.event.belongsToPeriodStart, 'keeps the month it happened in');
});

// ── Disputes, corrections, reconciliation ───────────────────────────────────
test('an accepted dispute is a correction: the original stays, the pack is restored, invoiced usage becomes a credit note by invoice state (P5A-D2) and never a refund', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 100 });
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const pk = await addOnPack({ [m.key]: 5 });
  await approved('addon_grant', { subjectType: 'trainer', subjectId: p.subjectId, addOnVersionId: pk.versionId, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 10 * DAY).toISOString(), agreementRef: 'PU spec' });
  await authorise(p, 100_000, { meterId: m.id });
  const e = await record(p, m, 'd-1', { quantity: 8 }); // 5 from the pack, 3 overage
  const later = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, now: () => new Date(Date.now() + 40 * DAY) });
  await later.closePeriod({ periodId: e.event.periodId, actor: A.billing.sub });
  const rated = await db('PartnerUsageRating').where({ eventId: e.event.id }).first();
  assert.equal(rated.status, 'invoiced');
  const line = await db('PartnerInvoiceLine').where({ chargeId: rated.chargeId }).first();
  // The partner disputes 4 units of their own event; someone else's event reads as not found.
  const stranger = await trainer();
  assert.equal((await api('POST', '/partner/usage/disputes', stranger.claims, { eventId: e.event.id, reason: 'duplicate' })).status, 404);
  const first = ok(await api('POST', '/partner/usage/disputes', p.claims, { eventId: e.event.id, disputedQty: 4, reason: 'duplicate', note: 'Sent twice' }), 201).dispute;
  assert.equal((await api('POST', '/partner/usage/disputes', p.claims, { eventId: e.event.id, reason: 'duplicate' })).body.error, 'dispute_already_open');
  // P5b: usage on a DRAFT invoice is held while disputed; the draft cannot be issued until the dispute is decided.
  const blocked = await bill(`/invoices/${line.invoiceId}/issue`);
  assert.equal(blocked.status, 409); assert.equal(blocked.body.error, 'invoice_has_disputed_usage', JSON.stringify(blocked.body));
  await approved('usage_correction', { disputeId: first.id, outcome: 'reject', note: 'Spec: decided before issue' }, { finance: true });
  ok(await bill(`/invoices/${line.invoiceId}/issue`));
  // Raised again once issued: the issued, unpaid invoice is corrected by credit note (P5A-D2).
  const d = ok(await api('POST', '/partner/usage/disputes', p.claims, { eventId: e.event.id, disputedQty: 4, reason: 'duplicate', note: 'Sent twice' }), 201).dispute;
  assert.equal(await db('PartnerUsageDraftHold').where({ disputeId: d.id }).first(), undefined, 'no hold on an issued invoice');
  const decided = await approved('usage_correction', { disputeId: d.id, outcome: 'accept', correctedQty: 4 }, { finance: true });
  assert.ok(decided);
  const corrections = await db('PartnerUsageEvent').where({ correctsEventId: e.event.id });
  assert.equal(corrections.length, 1); assert.equal(Number(corrections[0].quantity), -4);
  assert.equal(Number((await db('PartnerUsageEvent').where({ id: e.event.id }).first()).quantity), 8, 'the original is unchanged');
  // 3 overage units (TZS 300 before tax) on an issued, unpaid invoice: one credit note that lowers what is owed, tax
  // included in the line's proportion (18 %), and no spendable credit. 1 pack unit restored.
  const expected = Math.round((300 * Number(line.grossTzs)) / Number(line.netTzs));
  assert.equal(expected, 354);
  const cc = await db('PartnerUsageCorrectionCredit').where({ disputeId: d.id });
  assert.deepEqual(cc.map(c => [c.disposition, Number(c.totalTzs)]), [['reduce_balance', 354]]);
  const note = await db('PartnerCreditNote').where({ id: cc[0].creditNoteId }).first();
  assert.equal(Number(note.totalTzs), 354); assert.equal(Number(note.taxTzs), 54); assert.equal(note.disposition, 'reduce_balance');
  assert.equal(Number((await db('PartnerInvoice').where({ id: line.invoiceId }).first()).creditedTzs), 354);
  assert.equal((await db('PartnerCreditEntry').where({ billingAccountId: p.account.id })).length, 0, 'nothing spendable when the invoice is unpaid');
  const pack = await db('PartnerUsagePack').where({ billingAccountId: p.account.id }).first();
  assert.equal(Number(pack.correctedQty), 1);
  assert.equal(await db('PartnerFinancialAdjustment').where({ billingAccountId: p.account.id, kind: 'refund_request' }).first(), undefined, 'no refund');
  // Deciding it again is refused: one correction, one credit.
  const twice = await bill('/requests', { kind: 'usage_correction', payload: { disputeId: d.id, outcome: 'accept', correctedQty: 1 }, reason: 'Spec twice' }, A.adjMaker);
  assert.equal(twice.status, 409); assert.equal(twice.body.error, 'dispute_closed');
});

test('reconciliation finds what does not add up, opens one exception per difference, and is idempotent', async () => {
  const m = await meter();
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const e = await record(p, m, 'rc-1', { quantity: 2 });
  // Simulate a broken allocation: an extra row that makes the event over-allocated.
  await db('PartnerUsageAllocation').insert({ id: uid('pua'), eventId: e.event.id, billingAccountId: p.account.id, meterId: m.id, periodId: e.event.periodId, funding: 'exception', quantity: 1, reason: 'spec_break', dedupeKey: `spec:${e.event.id}`, isTest: true });
  const r1 = ok(await upost('/reconciliation/run', { billingAccountId: p.account.id }));
  assert.equal(r1.found.quantity_mismatch, 1);
  ok(await upost('/reconciliation/run', { billingAccountId: p.account.id }));
  assert.equal((await db('PartnerUsageException').where({ eventId: e.event.id, kind: 'quantity_mismatch' })).length, 1);
  const list = ok(await uget(`/exceptions?billingAccountId=${p.account.id}`));
  const x = list.rows.find(r => r.kind === 'quantity_mismatch');
  assert.equal((await upost(`/exceptions/${x.id}/resolve`, { resolution: 'no' })).status, 400);
  ok(await upost(`/exceptions/${x.id}/resolve`, { resolution: 'Spec: investigated and recorded' }));
});

// ── Partner contracts and reports ───────────────────────────────────────────
test('partner routes: own account only, staff refused, overage self-service off; the report keeps consumption, rating, invoicing and collection apart', async () => {
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const q = await trainer({ planVersionId: PLAN.basic.versionId });
  await record(p, M.main, 'own-1', { quantity: 3 });
  await record(q, M.main, 'own-2', { quantity: 7 });
  const mine = ok(await api('GET', '/partner/usage/events', p.claims));
  assert.ok(mine.rows.length >= 1 && mine.rows.every(r => !('billingAccountId' in r)), 'P6.1 §4: no account id in the partner answer');
  assert.ok((await db('PartnerUsageEvent').whereIn('id', mine.rows.map(r => r.id))).every(r => r.billingAccountId === p.account.id), 'only their own');
  const summary = ok(await api('GET', '/partner/usage', p.claims));
  const meterRow = summary.meters.find(x => x.meter.id === M.main.id);
  assert.equal(meterRow.allowances[0].remaining, 197);
  assert.equal(summary.selfService, false);
  assert.equal((await api('POST', '/partner/usage/overage-authorizations', p.claims, { capTzs: 1000, expiresAt: new Date(Date.now() + DAY).toISOString() })).body.error, 'self_service_disabled');
  const staffId = await user('gym_staff');
  assert.notEqual((await api('GET', '/partner/usage', { sub: staffId, userType: 'gym_staff' })).status, 200);
  assert.notEqual((await api('GET', '/partner/usage', A.view)).status, 200);
  const rep = ok(await uget(`/report?billingAccountId=${p.account.id}`));
  assert.equal(rep.actualRevenueTzs, 0);
  assert.equal(rep.consumption.verified, 3); assert.equal(rep.funding.includedAllowance, 3);
  for (const k of ['ratedUninvoicedTzs', 'heldTzs', 'invoicedTzs', 'collectedTzs']) assert.equal(typeof rep.money[k], 'number');
  assert.ok(rep.definitions.prepaidPack.includes('NOT new revenue'));
  assert.equal((await uget('/report?from=2026-02-31')).status, 400);
});

test('pure allocation rules: deterministic, earliest expiry first, overage limited by its cap', () => {
  const packs = [{ id: 'b', remaining: 5, expiresAt: '2027-01-10', activatesAt: '2026-01-01' }, { id: 'a', remaining: 5, expiresAt: '2027-01-10', activatesAt: '2026-01-01' }, { id: 'c', remaining: 5, expiresAt: '2027-01-05', activatesAt: '2026-01-01' }];
  const plan1 = planAllocation({ quantity: 20, allowances: [{ id: 'x', remaining: 2, priority: 1 }], packs, overage: { authorizationId: 'o', remainingTzs: 70, unitPriceTzs: 35 } });
  assert.deepEqual(plan1.map(p => [p.funding, p.fundingId, p.quantity]), [['allowance', 'x', 2], ['pack', 'c', 5], ['pack', 'a', 5], ['pack', 'b', 5], ['overage', 'o', 2], ['exception', null, 1]]);
  assert.deepEqual(planAllocation({ quantity: 3, unlimited: true }).map(p => p.funding), ['unlimited']);
});

test('calendar: usage months are East Africa Time calendar months; the reconciliation window follows the month end', () => {
  // 23:59 EAT on 31 December is 20:59 UTC: still December. 00:00 EAT on 1 January is 21:00 UTC on 31 December: January.
  assert.equal(monthLabel('2026-12-31T20:59:59Z'), '2026-12'); assert.equal(monthLabel('2026-12-31T21:00:00Z'), '2027-01');
  assert.deepEqual(Object.values(usageMonth('2026-12-31T20:59:59Z')).map(d => d.toISOString()), ['2026-11-30T21:00:00.000Z', '2026-12-31T21:00:00.000Z']);
  assert.deepEqual(Object.values(usageMonth('2027-02-15T09:00:00Z')).map(d => d.toISOString()), ['2027-01-31T21:00:00.000Z', '2027-02-28T21:00:00.000Z']);
  assert.equal(usageMonth('2028-02-29T12:00:00Z').endsAt.toISOString(), '2028-02-29T21:00:00.000Z', 'leap year');
  assert.equal(closesAt(usageMonth('2026-12-10T00:00:00Z').endsAt, 3).toISOString(), '2027-01-03T21:00:00.000Z');
});

test('periods only move forward: a closed period cannot be reopened or changed, even directly in the database', async () => {
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  const e = await record(p, M.main, `pf-${tag()}`, { quantity: 1 });
  const later = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, now: () => new Date(Date.now() + 40 * DAY) });
  ok(await later.reviewPeriod({ periodId: e.event.periodId, actor: A.billing.sub }));
  await assert.rejects(db('PartnerUsagePeriod').where({ id: e.event.periodId }).update({ status: 'open' }), /only moves forward/);
  assert.equal((await later.closePeriod({ periodId: e.event.periodId, actor: A.billing.sub })).status, 200);
  await assert.rejects(db('PartnerUsagePeriod').where({ id: e.event.periodId }).update({ status: 'review' }), /cannot be changed or reopened/);
  await assert.rejects(db('PartnerUsagePeriod').where({ id: e.event.periodId }).update({ closeSummary: JSON.stringify({}) }), /cannot be changed or reopened/);
  // There is no reopen route: a correction after closure is a new ledger entry in an open period.
  assert.equal((await api('POST', `${U}/periods/${e.event.periodId}/reopen`, A.billing, {})).status, 404);
});

test('commercial terms decide overage at rating time: a fee exemption waives it, a discount reduces it; usage stays in the ledger', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 35 });
  const exempt = await trainer({ planVersionId: PLAN.basic.versionId });
  const discounted = await trainer({ planVersionId: PLAN.basic.versionId });
  const since = new Date(Date.now() - DAY).toISOString();
  await commercial('arrangement_create', { scope: 'account', subjectType: 'trainer', subjectId: exempt.subjectId, kind: 'fee_exemption', terms: { charges: ['usage'] }, startsAt: since, title: `PU exempt ${tag()}` });
  await commercial('arrangement_create', { scope: 'account', subjectType: 'trainer', subjectId: discounted.subjectId, kind: 'discount', terms: { charges: ['usage'], percent: 30 }, startsAt: since, title: `PU discount ${tag()}` });
  partnerPlanService.invalidate();
  for (const p of [exempt, discounted]) await authorise(p, 100_000, { meterId: m.id });
  const a = await record(exempt, m, `ce-${tag()}`, { quantity: 4 });
  const b = await record(discounted, m, `cd-${tag()}`, { quantity: 10 });
  const ra = await db('PartnerUsageRating').where({ eventId: a.event.id }).first();
  const rb = await db('PartnerUsageRating').where({ eventId: b.event.id }).first();
  assert.deepEqual([Number(ra.discountPercent), Number(ra.amountTzs), ra.arrangementId != null], [100, 140, true]);
  assert.deepEqual([Number(rb.discountPercent), Number(rb.amountTzs), rb.status], [30, 350, 'rated']);
  // The preview shows the same decision without writing anything.
  const before = await db('PartnerUsageRating').where({ billingAccountId: exempt.account.id }).count({ c: '*' }).first();
  const pv = ok(await uget(`/preview?billingAccountId=${exempt.account.id}&meterKey=${m.key}&quantity=3`));
  assert.deepEqual([pv.charge.outcome, pv.charge.netTzs], ['waived', 0]);
  assert.equal((await db('PartnerUsageRating').where({ billingAccountId: exempt.account.id }).count({ c: '*' }).first()).c, before.c);
  // P5b.1 BL-53: the cap check sums in the database. Odd amounts at 30 % hit half-unit rounding (105 × 30 % = 31.5);
  // the database sum and the row-by-row sum must agree to the shilling, for every discount the check is asked about.
  for (const qty of [1, 3, 5, 7]) await record(discounted, m, `cr-${tag()}`, { quantity: qty });
  const rows = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, overageSum: 'rows' });
  const sql = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, overageSum: 'sql' });
  const running = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, overageSum: 'running' });
  // A later account-wide authorisation counts what already exists (insert trigger), alongside the meter's own.
  await authorise(discounted, 50_000, { startsAt: since });
  for (const p of [exempt, discounted]) {
    const account = await db('PartnerBillingAccount').where({ id: p.account.id }).first();
    for (const discountPercent of [0, 30, 33, 100]) {
      const [x, y, z] = await Promise.all([rows, sql, running].map(s => s.internals.overageFor(db, account, m.id, new Date(), { discountPercent })));
      assert.deepEqual(y, x, `sql overage for ${p.account.id} at ${discountPercent} %`);
      assert.deepEqual(z, x, `running overage for ${p.account.id} at ${discountPercent} %`);
    }
  }
  const acct = await db('PartnerUsageOverageAuthorization').where({ billingAccountId: discounted.account.id }).whereNull('meterId').first();
  const use = await db('PartnerUsageOverageUse').where({ authorizationId: acct.id }).first();
  assert.equal(Number(use.ratings), 5, 'the account-wide total counts the five earlier ratings');
});

test('budget warnings under concurrency: 16 uses, 8 at a time, cross 50, 80 and 100 per cent and each warning is written once; nothing is blocked', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 10 });
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 100_000, { meterId: m.id });
  await approved('usage_budget_set', { billingAccountId: p.account.id, meterId: m.id, monthlyBudgetTzs: 100 }, { finance: true });
  const out = await waves(16, i => record(p, m, `bw-${i}-${tag()}`, { quantity: 1 }));
  assert.equal(out.filter(r => r.event?.status === 'verified').length, 16, 'over budget is never blocked');
  assert.equal(await total(p, m, 'overage'), 16);
  const warnings = await db('PartnerBillingEvent').where({ billingAccountId: p.account.id, kind: 'usage_budget_warning' });
  assert.deepEqual(warnings.map(w => w.data.threshold).sort((x, y) => x - y), [50, 80, 100]);
});

test('source adapters: a restart, or a cursor lost before it was saved, re-reads messages without a second ledger entry', async () => {
  process.env.PARTNER_USAGE_ADAPTERS = '1';
  const gymId = uid('gym');
  await db('Gym').insert({ id: gymId, name: `PU gym ${gymId.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  const owner = await user('gym_operator', { gymId, gymIds: [gymId] });
  const member = await user('member');
  const ids = [uid('cm'), uid('cm'), uid('cm')];
  const at = new Date(Date.now() - 60_000);
  await db('CommunicationMessage').insert([
    { id: ids[0], senderType: 'gym', gymId, memberId: member, channel: 'sms', category: 'marketing', status: 'sent', sentAt: at, updatedAt: at },
    { id: ids[1], senderType: 'gym', gymId, memberId: member, channel: 'whatsapp', category: 'transactional', status: 'delivered', sentAt: at, deliveredAt: at, updatedAt: at },
    { id: ids[2], senderType: 'gym', gymId, memberId: member, channel: 'sms', category: 'marketing', status: 'failed', failedAt: at, failureReason: 'provider_rejected', updatedAt: at },
  ]);
  try {
    const first = await usage.runAdapters({});
    assert.ok(first.communication_messages.read >= 3);
    const ledger = async () => db('PartnerUsageEvent').whereIn('sourceEventId', ids).orderBy('sourceEventId');
    const rows = await ledger();
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map(r => r.status).sort(), ['non_billable', 'verified', 'verified'], 'a refused message is recorded as not billable, never charged');
    // A second instance that starts again (cursor lost) and the same instance again inside the overlap window: no new rows.
    await db('PartnerUsageSourceCursor').where({ adapter: 'communication_messages' }).del();
    const other = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, adaptersOn: () => true });
    const again = await other.runAdapters({});
    assert.equal(again.communication_messages.recorded, 0);
    await usage.runAdapters({});
    assert.deepEqual((await ledger()).map(r => r.id), rows.map(r => r.id));
    // The owner's account holds them; nothing in the ledger carries the message text.
    const acc = await db('PartnerBillingAccount').where({ subjectType: 'gym_owner', subjectId: owner }).first();
    assert.ok(rows.every(r => r.billingAccountId === acc.id && !JSON.stringify(r).includes('provider_rejected')));
  } finally {
    delete process.env.PARTNER_USAGE_ADAPTERS;
    await db('CommunicationMessage').whereIn('id', ids).del();
  }
});

test('performance (documented workload): 1,000 events ingested and allocated, then one period closed', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 35 });
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 10_000_000, { meterId: m.id });
  const t0 = Date.now();
  await waves(1000, i => record(p, m, `perf-${i}`));
  const ingest = Date.now() - t0;
  const t1 = Date.now();
  const later = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, now: () => new Date(Date.now() + 40 * DAY) });
  const ev = await db('PartnerUsageEvent').where({ billingAccountId: p.account.id }).first();
  const closed = await later.closePeriod({ periodId: ev.periodId, actor: A.billing.sub });
  const close = Date.now() - t1;
  console.log(`[perf] ingest+allocate 1000 events (8 concurrent): ${ingest} ms; period close: ${close} ms`);
  assert.equal(closed.status, 200);
  assert.equal(await total(p, m, 'overage'), 1000);
  const ch = await db('PartnerCharge').where({ billingAccountId: p.account.id, sourceType: 'usage' });
  assert.equal(ch.length, 1); assert.equal(ch[0].quantity, 1000);
});

// ── helpers that need the routes ────────────────────────────────────────────
async function addOnPack(meters, { priceTzs = null } = {}) {
  const a = ok(await api('POST', `${X}/catalogue`, A.cfgMaker, { key: `pu.${tag()}`, name: `PU pack ${tag()}`, family: 'engagement', partnerTypes: ['trainer'] }), 201).addOn;
  made.addOns.push(a.id);
  const billingModel = priceTzs ? 'one_time' : 'complimentary';
  const v = ok(await api('POST', `${X}/catalogue/${a.id}/versions`, A.cfgMaker, { kind: 'consumption_pack', grants: { meters }, mergeMethod: 'none', billingModel, durationDays: 30, maxQuantity: 3 }), 201).version;
  await approved('addon_version_publish', { versionId: v.id });
  if (priceTzs) await approved('addon_price_set', { addOnVersionId: v.id, billingPeriod: 'one_time', priceTzs });
  return { addOnId: a.id, versionId: v.id };
}
let refSeq = 0;
async function payInvoice(invoiceId) {
  const issued = ok(await bill(`/invoices/${invoiceId}/issue`)).invoice;
  const notice = ok(await bill(`/invoices/${invoiceId}/payment-notices`, { amountTzs: issued.totalTzs, method: 'bank_transfer', reference: `PUREF${Date.now()}${refSeq += 1}`, paidOn: today() }, A.verifier), 201).notice;
  ok(await bill(`/payment-notices/${notice.id}/verify`, {}, A.verifier2));
  return ok(await bill(`/payment-notices/${notice.id}/decide`, { decision: 'approve' }, A.approver));
}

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

test('R-14 a reservation key: same request → the original; a different quantity, meter or account → idempotency_key_conflict; nothing extra set aside', async () => {
  const [m, m2] = [await meter(), await meter()];
  const [p, p2] = [await trainer({ planVersionId: PLAN.basic.versionId }), await trainer({ planVersionId: PLAN.basic.versionId })];
  const pk = await addOnPack({ [m.key]: 20, [m2.key]: 20 });
  for (const who of [p, p2]) await approved('addon_grant', { subjectType: 'trainer', subjectId: who.subjectId, addOnVersionId: pk.versionId, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 10 * DAY).toISOString(), agreementRef: 'PU spec' });
  const key = `res-${tag()}`;
  const first = ok(await upost('/reservations', { billingAccountId: p.account.id, meterKey: m.key, quantity: 5, reservationKey: key }), 201).reservation;
  const again = ok(await upost('/reservations', { billingAccountId: p.account.id, meterKey: m.key, quantity: 5, reservationKey: key }));
  assert.equal(again.reservation.id, first.id); assert.equal(again.repeated, true);
  const q = await upost('/reservations', { billingAccountId: p.account.id, meterKey: m.key, quantity: 6, reservationKey: key });
  assert.deepEqual([q.status, q.body], [409, { error: 'idempotency_key_conflict', fields: ['quantity'] }]);
  const mk = await upost('/reservations', { billingAccountId: p.account.id, meterKey: m2.key, quantity: 5, reservationKey: key });
  assert.deepEqual([mk.status, mk.body], [409, { error: 'idempotency_key_conflict', fields: ['meterKey'] }]);
  // Another account's request under this key learns nothing about the first account.
  const acc = await upost('/reservations', { billingAccountId: p2.account.id, meterKey: m.key, quantity: 5, reservationKey: key });
  assert.deepEqual([acc.status, acc.body], [409, { error: 'idempotency_key_conflict' }]);
  const reserved = async who => Number((await db('PartnerUsagePack').where({ billingAccountId: who.account.id }).sum({ s: 'reservedQty' }).first()).s);
  assert.equal(await reserved(p), 5); assert.equal(await reserved(p2), 0);
  // At once, from two accounts, one key: one reservation, the other refused; exactly one account has units set aside.
  const k2 = `res-${tag()}`;
  const both = await Promise.all([p, p2].map(who => upost('/reservations', { billingAccountId: who.account.id, meterKey: m.key, quantity: 3, reservationKey: k2 })));
  assert.deepEqual(both.map(r => r.status).sort(), [201, 409], JSON.stringify(both.map(r => r.body)));
  assert.equal((await reserved(p)) + (await reserved(p2)), 5 + 3);
});

// ── P5c gate · BL-53 follow-up: reconciliation, mismatch alerts, fail-safe and controlled repair ──────────────────────
test('BL-53 a drifted running total is detected, the cap check stops trusting it, and only two people repair it', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 10 });
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 1000, { meterId: m.id });
  for (let i = 0; i < 5; i += 1) await record(p, m, `bl-${i}-${tag()}`, { quantity: 1 });
  const auth = await db('PartnerUsageOverageAuthorization').where({ billingAccountId: p.account.id, meterId: m.id }).first();
  const account = await db('PartnerBillingAccount').where({ id: p.account.id }).first();
  const capLeft = async () => (await usage.internals.overageFor(db, account, m.id, new Date())).capRemainingTzs;
  const honest = await capLeft(); // 50 used, before tax
  assert.ok(honest < 1000 && honest >= 940, String(honest));
  assert.deepEqual(ok(await upost('/overage/reconcile', { billingAccountId: p.account.id })), { isTestData: true, checked: 1, mismatched: 0, opened: 0, changedTotals: 0 });
  // Drift (only possible by a direct write): the running total says nothing was used.
  await db('PartnerUsageOverageUse').where({ authorizationId: auth.id }).update({ usedNetTzs: 0, ratings: 0 });
  assert.equal(await capLeft(), 1000, 'before reconciliation the drift is invisible');
  const found = ok(await upost('/overage/reconcile', { billingAccountId: p.account.id }));
  assert.deepEqual([found.mismatched, found.opened, found.changedTotals], [1, 1, 0]);
  assert.equal(ok(await upost('/overage/reconcile', { billingAccountId: p.account.id })).opened, 0, 'one open alert per authorisation');
  assert.equal(Number((await db('PartnerUsageOverageUse').where({ authorizationId: auth.id }).first()).usedNetTzs), 0, 'reconciliation changes no total');
  assert.equal(await capLeft(), honest, 'fail-safe: with an alert open the exact use counts');
  const alerts = ok(await uget(`/overage/alerts?billingAccountId=${p.account.id}`)).rows;
  assert.deepEqual(alerts.map(a => [a.status, a.runningNetTzs, a.exactNetTzs, a.exactRatings]), [['open', 0, 50, 5]]);
  assert.ok(await db('PartnerBillingEvent').where({ kind: 'usage_overage_total_mismatch', refId: auth.id }).first());
  // Repair: finance scope, a second person; nobody approves their own.
  const req = ok(await bill('/requests', { kind: 'usage_overage_use_repair', payload: { alertId: alerts[0].id }, reason: 'Spec: drift found by reconciliation' }, A.adjMaker), 201).request;
  assert.deepEqual([req.summary.runningNetTzs, req.summary.exactNetTzs], [0, 50]);
  assert.equal((await bill(`/requests/${req.id}/decide`, { decision: 'approve' }, A.adjMaker)).status, 403);
  ok(await bill(`/requests/${req.id}/decide`, { decision: 'approve' }, A.adjApprover));
  const use = await db('PartnerUsageOverageUse').where({ authorizationId: auth.id }).first();
  assert.deepEqual([Number(use.usedNetTzs), use.ratings], [50, 5]);
  assert.equal((await db('PartnerUsageOverageUseAlert').where({ id: alerts[0].id }).first()).status, 'repaired');
  assert.equal(ok(await upost('/overage/reconcile', { billingAccountId: p.account.id })).mismatched, 0);
  assert.equal((await bill('/requests', { kind: 'usage_overage_use_repair', payload: { alertId: alerts[0].id }, reason: 'Spec: twice' }, A.adjMaker)).body.error, 'alert_not_open');
  assert.equal(await capLeft(), honest);
  // A total that drifted UP is not lowered by the fail-safe: the larger figure is used.
  await db('PartnerUsageOverageUse').where({ authorizationId: auth.id }).update({ usedNetTzs: 400 });
  ok(await upost('/overage/reconcile', { billingAccountId: p.account.id }));
  assert.ok(await capLeft() < honest - 300, 'the higher (drifted) figure is used');
  await approved('usage_overage_use_repair', { alertId: ok(await uget(`/overage/alerts?billingAccountId=${p.account.id}`)).rows[0].id }, { finance: true });
  assert.equal(await capLeft(), honest);
});

test('BL-53 reconciliation run alongside concurrent usage, reservations and an accepted correction never raises a false alarm', async () => {
  const m = await meter();
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 7 });
  const p = await trainer({ planVersionId: PLAN.basic.versionId });
  await authorise(p, 100_000, { meterId: m.id });
  await authorise(p, 100_000, { startsAt: new Date(Date.now() - DAY).toISOString() });
  const recons = [];
  const out = await waves(24, i => (i % 4 === 3 ? usage.reconcileOverage({ actor: 'spec', billingAccountId: p.account.id }).then(r => { recons.push(r); return r; }) : record(p, m, `blc-${i}-${tag()}`, { quantity: 1 + (i % 3) })), 6);
  assert.ok(out.filter(r => r.event?.status === 'verified').length >= 18);
  assert.ok(recons.length >= 6 && recons.every(r => r.opened === 0 && r.mismatched === 0), JSON.stringify(recons));
  // A reservation and its release, an accepted correction, and reconciliation at the same time.
  const e = await record(p, m, `blc-d-${tag()}`, { quantity: 6 });
  const d = ok(await api('POST', '/partner/usage/disputes', p.claims, { eventId: e.event.id, disputedQty: 2, reason: 'duplicate', note: 'Spec concurrent correction' }), 201).dispute;
  const [, , r1] = await Promise.all([
    approved('usage_correction', { disputeId: d.id, outcome: 'accept', correctedQty: 2 }, { finance: true }),
    record(p, m, `blc-x-${tag()}`, { quantity: 3 }),
    usage.reconcileOverage({ actor: 'spec', billingAccountId: p.account.id }),
  ]);
  assert.equal(r1.opened, 0);
  const after = await usage.reconcileOverage({ actor: 'spec', billingAccountId: p.account.id });
  assert.deepEqual([after.checked, after.mismatched, after.opened], [2, 0, 0]);
  assert.equal(await db('PartnerUsageOverageUseAlert').where({ billingAccountId: p.account.id }).first(), undefined);
});

test('CIC services.completed is a non-billable metric: no draft or publication can make it billable', async () => {
  const sc = await db('PartnerUsageMeter').where({ key: 'services.completed' }).first();
  assert.ok(sc, 'seeded by the P4c migration');
  const body = { implementationStatus: 'implemented', billable: true, quantityPrecision: 0, completionRule: 'completed', reconciliationPolicy: 'internal_record' };
  assert.deepEqual((await upost(`/meters/${sc.id}/versions`, body, A.cfgMaker)).body, { error: 'meter_never_billable', meterKey: 'services.completed' });
  // A version already in the table (written around the service) still cannot be published as billable.
  const id = `pumv_spec_${tag()}`;
  const last = await db('PartnerUsageMeterVersion').where({ meterId: sc.id }).max({ v: 'version' }).first();
  const base = await db('PartnerUsageMeterVersion').where({ meterId: sc.id }).orderBy('version', 'desc').first();
  await db('PartnerUsageMeterVersion').insert({ ...base, id, version: Number(last.v) + 1, status: 'draft', billable: true, createdBy: A.cfgMaker.sub, effectiveFrom: null, effectiveTo: null, approvedBy: null, approvedAt: null });
  try {
    assert.equal((await bill('/requests', { kind: 'usage_meter_version_publish', payload: { versionId: id }, reason: 'Spec: never billable' }, A.cfgMaker)).body.error, 'meter_never_billable');
  } finally { await db('PartnerUsageMeterVersion').where({ id }).del(); }
  assert.deepEqual(await db('PartnerUsageMeterVersion').where({ meterId: sc.id, billable: true }).select('id'), [], 'no billable version exists');
});

const pick = (o, ks) => Object.fromEntries(ks.map(k => [k, o[k]]));
test('BL-53 every reconciliation run is recorded; the health view says when the last full run finished and flags it stale', async () => {
  const before = ok(await uget('/overage/alerts')).reconciliation;
  assert.equal(typeof before.stale, 'boolean');
  ok(await upost('/overage/reconcile', {}));
  const fresh = ok(await uget('/overage/alerts')).reconciliation;
  assert.deepEqual([fresh.stale, fresh.neverRun, fresh.staleAfterHours], [false, false, 26]);
  const last = await db('PartnerBillingEvent').where({ kind: 'usage_overage_reconciled' }).whereNull('billingAccountId').orderBy('at', 'desc').first();
  const data = typeof last.data === 'string' ? JSON.parse(last.data) : last.data;
  assert.deepEqual([data.scope, typeof data.checked, typeof data.startedAt], ['all', 'number', 'string']);
  // Older than the threshold: stale.
  process.env.PARTNER_USAGE_RECONCILE_STALE_HOURS = '0.00001'; // (the event log is append-only: a tiny threshold ages the run)
  try {
    await new Promise(r => setTimeout(r, 100));
    assert.deepEqual(pick(ok(await uget('/overage/alerts')).reconciliation, ['stale', 'staleAfterHours']), { stale: true, staleAfterHours: 0.00001 });
  } finally { delete process.env.PARTNER_USAGE_RECONCILE_STALE_HOURS; }
});
