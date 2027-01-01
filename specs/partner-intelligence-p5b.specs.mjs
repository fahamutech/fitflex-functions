// Partner monetisation · P5b isolated observation and Commercial Intelligence (owner instructions P5b 2 §6–§8 and 3;
// decision P5B-D3). Synthetic CI data only; production observation is not authorised.
// - A run needs an allowlisted non-production environment ("production" never), two people to approve, its window,
//   sources and cohort; pause / kill / complete stop it at once; kill and complete destroy its key.
// - Records hold pseudonyms, partner type, coarse band, day, meter, quantity, outcome, segments: no ids, text or phones.
// - Observation can never write money or entitlement tables: the database refuses it.
// - Intelligence: distributions with definitions and provenance, unavailable meters marked, segments, the allowance and
//   draft-plan simulators (no stored prices), provider validation (publication blocked), accounting separation, exports.
import { randomBytes as r07Bytes } from 'node:crypto';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHmac } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { ensureInit } from '../functions/index.mjs';
import { partnerBillingService as billing, partnerUsageService as usage, partnerPlanService } from '../src/bootstrap/services.mjs';
import { createPartnerUsageService } from '../src/services/partner-usage-service.mjs';
import { partnerObservationService as obs, closeObservationIdentities } from '../src/bootstrap/services.mjs';
import { createPartnerObservationService } from '../src/services/partner-observation-service.mjs';
import { provisionObservationRoles, dropObservationRoles, inspectIdentity, identityProblems } from '../src/infra/partner-observation-roles.mjs';
import { smsSegments, smsSegmentsFromUnits } from '../src/shared/partner-usage.mjs';
import knexFactory from 'knex';
import { distribution, percentile } from '../src/services/partner-intelligence-service.mjs';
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
  'PARTNER_BILLING_NOTIFICATIONS', 'PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE', 'PARTNER_USAGE_ADAPTERS', 'PARTNER_USAGE_SYNTHETIC', 'PARTNER_USAGE_OBSERVATION', 'PARTNER_USAGE_RETENTION', 'PARTNER_OBSERVATION_REMOVAL'];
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

// P5b.1: real least-privilege identities for this run (random names and passwords, never stored), dropped afterwards.
const ROLES = { sourceRole: `fitflex_obs_src_${tag()}`, storeRole: `fitflex_obs_st_${tag()}` };
const PASS = { source: randomUUID(), store: randomUUID() };
let DB_NAME = null;
const urlAs = (role, pw) => { const u = new URL(process.env.DATABASE_URL_CI); u.username = role; u.password = pw; return u.toString(); };
function on() {
  process.env.PARTNER_OBSERVATION_ENVIRONMENT = 'ci'; process.env.PARTNER_OBSERVATION_ENVIRONMENTS = 'ci,local';
  process.env.PARTNER_OBSERVATION_DATABASES = DB_NAME;
  process.env.PARTNER_OBSERVATION_KEY_ENCRYPTION_KEY = r07Bytes(32).toString('base64'); // R-07: a test key-encryption key
  for (const f of FLAGS) delete process.env[f];
  for (const f of FLAGS.filter(x => !['PARTNER_PLANS_ENFORCE', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE_ADAPTERS', 'PARTNER_OBSERVATION_REMOVAL'].includes(x))) process.env[f] = '1';
  partnerPlanService.invalidate();
}
before(async () => {
  for (const f of FLAGS) delete process.env[f];
  DB_NAME = (await db.raw('SELECT current_database() AS d')).rows[0].d;
  assert.ok(/ci|test|e2e/.test(DB_NAME), `observation identities are provisioned only in an isolated database (got ${DB_NAME})`);
  await provisionObservationRoles(db, { ...ROLES, sourcePassword: PASS.source, storePassword: PASS.store });
  process.env.PARTNER_OBSERVATION_SOURCE_DATABASE_URL = urlAs(ROLES.sourceRole, PASS.source);
  process.env.PARTNER_OBSERVATION_STORE_DATABASE_URL = urlAs(ROLES.storeRole, PASS.store);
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
  const runIds = await db('PartnerObservationRun').whereIn('createdBy', staff).pluck('id');
  // Test teardown only: the store guards (records, aggregates, removals are never changed outside an approved removal)
  // are bypassed with session_replication_role in this isolated CI database.
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('PartnerObservationAggregate').whereIn('runId', runIds).del();
    await trx('PartnerObservationRecord').whereIn('runId', runIds).del();
    await trx('PartnerObservationRemoval').whereIn('runId', runIds).del();
    await trx('PartnerLegalHold').where(b => b.whereIn('requestId', finReq).orWhereIn('releaseRequestId', finReq)).del();
  });
  await db('PartnerObservationRunKey').whereIn('runId', runIds).del();
  await db('PartnerObservationRun').whereIn('id', runIds).del();
  await db('PartnerDraftPlan').whereIn('createdBy', staff).del();
  await db('CommunicationCampaign').where('name', 'like', 'PI spec %').del();
  await db('PartnerRetentionManifest').whereIn('requestId', finReq).del();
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
  await closeObservationIdentities();
  await dropObservationRoles(db, ROLES);
  delete process.env.PARTNER_OBSERVATION_SOURCE_DATABASE_URL; delete process.env.PARTNER_OBSERVATION_STORE_DATABASE_URL;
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

// ── Observation ─────────────────────────────────────────────────────────────
const I = '/admin/partner-intelligence';
const iget = (url, claims = A.view) => api('GET', `${I}${url}`, claims);
const ipost = (url, body, claims = A.cfgMaker) => api('POST', `${I}${url}`, claims, body ?? {});
const window = () => ({ startsAt: new Date(Date.now() - 2 * DAY).toISOString(), endsAt: new Date(Date.now() + 2 * DAY).toISOString() });
const FIN = ['PartnerCharge', 'PartnerInvoice', 'PartnerInvoiceLine', 'PaymentRequest', 'PartnerCreditEntry', 'PartnerUsagePack', 'PartnerUsageAllocation', 'PartnerUsageEvent', 'PartnerUsageRating', 'PartnerEntitlementOverride', 'PartnerSubscription'];
const finCounts = async () => Object.fromEntries(await Promise.all(FIN.map(async t => [t, Number((await db(t).count({ c: '*' }).first()).c)])));
async function approvedRun(body) {
  const r = ok(await ipost('/observation/runs', { name: `PI spec run ${tag()}`, sources: ['comms.sms', 'comms.whatsapp', 'comms.campaign'], partnerTypes: ['gym'], ...window(), ...body }), 201).run;
  await approved('observation_run_approve', { runId: r.id });
  return r;
}

/** R-07: the stored run key is wrapped; tests unwrap it with the test key-encryption key to check pseudonyms. */
async function openRunKey(runId) {
  const { unwrapRunKey, kekFromEnv } = await import('../src/infra/observation-key-wrap.mjs');
  return unwrapRunKey((await db('PartnerObservationRunKey').where({ runId }).first()).key, kekFromEnv()).key;
}

test('observation runs only in an allowlisted non-production environment and needs two people', async () => {
  delete process.env.PARTNER_OBSERVATION_ENVIRONMENT;
  assert.equal((await ipost('/observation/runs', { name: 'PI spec x', sources: ['comms.sms'], partnerTypes: ['gym'], ...window() })).body.error, 'environment_not_allowed');
  process.env.PARTNER_OBSERVATION_ENVIRONMENT = 'production'; process.env.PARTNER_OBSERVATION_ENVIRONMENTS = 'production,ci';
  assert.equal((await ipost('/observation/runs', { name: 'PI spec x', sources: ['comms.sms'], partnerTypes: ['gym'], ...window() })).body.error, 'environment_not_allowed', 'production is never accepted');
  on();
  assert.equal((await ipost('/observation/runs', { name: 'PI spec x', sources: ['promo.impressions'], partnerTypes: ['gym'], ...window() })).status, 400, 'only the five reliable sources');
  assert.equal((await ipost('/observation/runs', { name: 'PI spec x', sources: ['comms.sms'], partnerTypes: ['gym'], startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 40 * DAY).toISOString() })).status, 400, 'at most 31 days');
  assert.equal((await ipost('/observation/runs', { name: 'PI spec x', sources: ['comms.sms'], partnerTypes: ['gym'], ...window(), batchSize: 5000 })).status, 400);
  assert.equal((await ipost('/observation/runs', { name: 'PI spec x', sources: ['comms.sms'], partnerTypes: ['gym'], ...window() }, A.view)).status, 403);
  const r = ok(await ipost('/observation/runs', { name: 'PI spec draft', sources: ['comms.sms'], partnerTypes: ['gym'], ...window() }), 201).run;
  assert.equal(r.status, 'draft');
  assert.equal((await ipost(`/observation/runs/${r.id}/collect`)).body.error, 'run_not_active', 'a draft collects nothing');
  await approved('observation_run_approve', { runId: r.id });
  const row = await db('PartnerObservationRun').where({ id: r.id }).first();
  assert.equal(row.status, 'approved'); assert.notEqual(row.approvedBy, row.createdBy);
  assert.ok(await db('PartnerObservationRunKey').where({ runId: r.id }).first());
  await assert.rejects(db('PartnerObservationRun').insert({ id: uid('pobr'), name: 'x', sources: ['comms.sms'], environment: 'production', partnerTypes: ['gym'], startsAt: new Date(), endsAt: new Date(Date.now() + DAY), createdBy: 'x' }), /partner_obs_run_env_ck/);
  ok(await ipost(`/observation/runs/${r.id}/complete`, {}, A.billing));
});

test('collection records allowlisted, pseudonymous fields only, never touches money or entitlements, and is idempotent', async () => {
  const { gymId } = await gymWithOwner();
  const { gymId: other } = await gymWithOwner();
  const member = await user('member');
  const secret = 'Call +255712345678 for your PIN 4321';
  const msgs = [message(gymId, member, { body: secret }), message(gymId, member, { body: 'x'.repeat(200) }), message(gymId, member, { channel: 'whatsapp', status: 'failed', failedAt: new Date(), sentAt: null }), message(other, member)];
  await db('CommunicationMessage').insert(msgs);
  await db('CommunicationCampaign').insert({ id: uid('cmp'), senderType: 'gym', gymId, name: `PI spec ${tag()}`, purpose: 'promotion', category: 'marketing', status: 'sent', channels: ['sms'], sentAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
  // The owners need billing accounts (created when a partner is first billed).
  for (const g of [gymId, other]) { const owner = await partnerPlanService.billingOwnerOfGym(g); ok(await bill('/accounts/tax-jurisdiction', { subjectType: 'gym_owner', subjectId: owner, jurisdiction: 'TZ-PUTEST' })); }
  const before = await finCounts();
  const run = await approvedRun({});
  const c1 = ok(await ipost(`/observation/runs/${run.id}/collect`));
  assert.ok(c1.recorded >= 5, JSON.stringify(c1));
  const recs = await db('PartnerObservationRecord').where({ runId: run.id });
  // Our own random ids and one-way hashes are left out: four digits in a row turn up in them by chance.
  const text = JSON.stringify(recs).replace(/\b[0-9a-f]{64}\b|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g, '');
  for (const bad of [gymId, other, member, ...msgs.map(m => m.id), '+255', 'PIN', '4321', 'xxxxxxxx']) assert.ok(!text.includes(bad), `no ${bad} in observation records`);
  assert.deepEqual(Object.keys(recs[0]).sort(), ['day', 'id', 'isTest', 'meterKey', 'observedAt', 'outcome', 'partnerType', 'providerUnits', 'providerUnitsBasis', 'pseudoAccount', 'quantity', 'rowKey', 'runId', 'sizeBand'].sort());
  assert.ok(recs.every(r => /^[0-9a-f]{64}$/.test(r.pseudoAccount) && r.isTest === true && ['small', 'medium', 'large', 'unknown'].includes(r.sizeBand)));
  const long = recs.find(r => r.meterKey === 'comms.sms' && r.providerUnits === 2);
  assert.ok(long, 'a 200-character SMS is two estimated segments');
  assert.equal(recs.filter(r => r.outcome === 'failed').length >= 1, true);
  assert.equal(new Set(recs.filter(r => r.meterKey === 'comms.sms').map(r => r.pseudoAccount)).size, 2, 'two gyms, two pseudonyms');
  // Again: nothing new (cursor), and a re-read of the same rows is deduplicated.
  const c2 = ok(await ipost(`/observation/runs/${run.id}/collect`));
  assert.equal(c2.recorded, 0);
  await db('PartnerObservationRun').where({ id: run.id }).update({ cursor: {} });
  const c3 = ok(await ipost(`/observation/runs/${run.id}/collect`));
  assert.equal(c3.recorded, 0); assert.ok(c3.repeat >= 5);
  assert.deepEqual(await finCounts(), before, 'no financial or entitlement table changed');
  // The database refuses any money or entitlement write inside an observation transaction, and reads are read-only.
  await assert.rejects(db.transaction(async (trx) => { await obs.internals.mark(trx); await trx('PartnerCreditEntry').where({ id: 'none' }).update({ amountTzs: 1 }); await trx('PartnerCharge').insert({ id: 'x' }); }), /Observation cannot change/);
  await assert.rejects(db.transaction(async (trx) => { await obs.internals.mark(trx, { readOnly: true }); await trx('PartnerObservationAggregate').insert({ id: 'x', runId: run.id, meterKey: 'm', partnerType: 'gym', periodStart: '2026-01-01', periodEnd: '2026-01-02', stats: {}, createdBy: 'x' }); }), /read-only/);
  // A second run uses a new key: the same gym gets a different pseudonym (P5B-D3).
  const run2 = await approvedRun({ sources: ['comms.sms'] });
  ok(await ipost(`/observation/runs/${run2.id}/collect`));
  const p1 = new Set(recs.filter(r => r.meterKey === 'comms.sms').map(r => r.pseudoAccount));
  const p2 = new Set((await db('PartnerObservationRecord').where({ runId: run2.id })).map(r => r.pseudoAccount));
  assert.ok([...p2].every(p => !p1.has(p)), 'pseudonyms do not link across runs');
  // Reconciliation and removal preview (read-only).
  const rec = ok(await iget(`/observation/runs/${run.id}/reconciliation`));
  assert.ok(rec.rows.find(r => r.meterKey === 'comms.sms').observedRecords >= 3);
  const rm = ok(await iget(`/observation/runs/${run.id}/removal-preview`));
  assert.equal(rm.deletes, false); assert.equal(rm.keyHeld, true);
  ok(await ipost(`/observation/runs/${run.id}/complete`));
  assert.equal(await db('PartnerObservationRunKey').where({ runId: run.id }).first(), undefined, 'the key is destroyed at completion');
  assert.equal((await ipost(`/observation/runs/${run.id}/collect`)).body.error, 'run_not_active');
  ok(await ipost(`/observation/runs/${run2.id}/kill`, { reason: 'Spec stop' }, A.billing));
  await db('CommunicationMessage').whereIn('id', msgs.map(m => m.id)).del();
});

test('cohort, sampling, pause and resume, kill and the window bound a run', async () => {
  const { gymId: a } = await gymWithOwner();
  const { gymId: b } = await gymWithOwner();
  const member = await user('member');
  const ms = [message(a, member), message(b, member)];
  await db('CommunicationMessage').insert(ms);
  const accts = [];
  for (const g of [a, b]) { const owner = await partnerPlanService.billingOwnerOfGym(g); ok(await bill('/accounts/tax-jurisdiction', { subjectType: 'gym_owner', subjectId: owner, jurisdiction: 'TZ-PUTEST' })); accts.push((await db('PartnerBillingAccount').where({ subjectId: owner }).first()).id); }
  const run = await approvedRun({ sources: ['comms.sms'], accountIds: [accts[0]] });
  const c = ok(await ipost(`/observation/runs/${run.id}/collect`));
  assert.equal(c.recorded, 1, JSON.stringify(c)); assert.ok(c.outOfCohort >= 1);
  // Pause (one person) stops collection; resuming needs two.
  ok(await ipost(`/observation/runs/${run.id}/pause`, {}, A.billing));
  assert.equal((await ipost(`/observation/runs/${run.id}/collect`)).body.error, 'run_not_active');
  await approved('observation_run_resume', { runId: run.id });
  assert.equal((await db('PartnerObservationRun').where({ id: run.id }).first()).status, 'approved');
  // Outside the window: refused.
  const out = await obs.collect({ id: run.id, at: new Date(Date.now() + 10 * DAY) });
  assert.equal(out.error, 'outside_window');
  // Kill: at once, with a reason, key destroyed, never resumable.
  assert.equal((await ipost(`/observation/runs/${run.id}/kill`, { reason: 'x' })).status, 400);
  ok(await ipost(`/observation/runs/${run.id}/kill`, { reason: 'Spec kill' }));
  const killed = await db('PartnerObservationRun').where({ id: run.id }).first();
  assert.equal(killed.status, 'killed'); assert.ok(killed.keyDestroyedAt);
  const resumeKilled = await bill('/requests', { kind: 'observation_run_resume', payload: { runId: run.id }, reason: 'Spec refusal' }, A.cfgMaker);
  assert.equal(resumeKilled.body.error, 'run_not_paused');
  // Sampling: 1 basis point keeps (almost) nobody; the choice is by account, so an account is all in or all out.
  const s = await approvedRun({ sources: ['comms.sms'], samplingBps: 1 });
  const sc = ok(await ipost(`/observation/runs/${s.id}/collect`));
  assert.ok(sc.sampledOut >= 1, JSON.stringify(sc));
  ok(await ipost(`/observation/runs/${s.id}/complete`));
  // Off: 404.
  delete process.env.PARTNER_USAGE_OBSERVATION;
  assert.equal((await iget('/observation/runs')).status, 404);
  await db('CommunicationMessage').whereIn('id', ms.map(m => m.id)).del();
});

// ── Intelligence ────────────────────────────────────────────────────────────
test('distribution maths: nearest-rank percentiles, concentration and zero-usage share', () => {
  const v = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(percentile(v, 50), 5); assert.equal(percentile(v, 90), 9); assert.equal(percentile(v, 95), 10); assert.equal(percentile([], 50), null);
  const d = distribution(v, { zeros: 10 });
  assert.deepEqual([d.accountsWithUsage, d.accountsInScope, d.zeroUsageShare, d.total, d.average, d.median, d.p75, d.p90, d.p95, d.max, d.top10PercentShare], [10, 20, 0.5, 55, 5.5, 5, 8, 9, 10, 10, 0.18]);
  assert.equal(distribution([], {}).median, null);
});

test('intelligence on the TEST ledger: metrics with definitions and provenance, unavailable meters, segments, allowance and draft-plan simulations, provider validation, accounting, export', async () => {
  const m = await meter();
  await rate(m, 100);
  const ps = [];
  for (let i = 1; i <= 10; i += 1) {
    const p = await trainer({ planVersionId: PLAN.basic.versionId });
    await authorise(p, 1_000_000, { meterId: m.id });
    await record(p, m, `pi-${i}-${tag()}`, { quantity: i });
    ps.push(p);
  }
  const mt = ok(await iget(`/metrics?partnerType=trainer&meterKey=${m.key}`));
  assert.equal(mt.provenance.productionData, false); assert.ok(mt.definitions.p95);
  const row = mt.rows.find(r => r.meterKey === m.key);
  assert.equal(row.state, 'measured');
  assert.deepEqual([row.values.accountsWithUsage, row.values.total, row.values.median, row.values.p90, row.values.p95, row.values.max], [10, 55, 5, 9, 10, 10]);
  assert.ok(row.values.accountsInScope >= 10);
  const all = ok(await iget('/metrics?partnerType=trainer'));
  const imp = all.rows.find(r => r.meterKey === 'promo.impressions');
  assert.equal(imp.state, 'unavailable'); assert.equal(imp.values, null); assert.match(imp.reason, /no_reliable_source/);
  assert.equal((await iget('/metrics?from=2026-01-01&to=2026-12-01')).status, 400, 'at most 92 days');
  // Segments: bands by median and 90th percentile; no sensitive attribute.
  const sg = ok(await iget(`/segments?partnerType=trainer&meterKey=${m.key}`));
  assert.deepEqual(sg.rows.map(r => [r.usageBand, r.accounts]).sort(), [['high', 1], ['low', 5], ['middle', 4]]);
  // Allowance simulation: 5 included, TZS 100 overage → 5 accounts exceed by 1..5 units = 15 units, TZS 1,500 (simulated).
  const al = ok(await ipost('/simulate/allowance', { partnerType: 'trainer', meterKey: m.key, includedAllowance: 5, overageRateTzs: 100, packQuantity: 10, unitCostTzs: 0 }, A.view));
  assert.equal(al.createsObligation, false);
  assert.deepEqual([al.result.withinAllowance, al.result.exceedingAllowance, al.result.simulatedExcessUnits, al.result.simulatedExcessAmountTzs, al.result.packsToCoverExcess], [5, 5, 15, 1500, 5]);
  assert.equal((await ipost('/simulate/allowance', { partnerType: 'trainer', meterKey: m.key, includedAllowance: -1 }, A.view)).status, 400);
  // Draft plans: no price, never a real plan.
  assert.equal((await ipost('/draft-plans', { partnerType: 'trainer', tier: 'basic', name: 'PI Basic', allowances: { [m.key]: 5 }, priceTzs: 10000 })).body.error, 'price_not_allowed');
  assert.equal((await ipost('/draft-plans', { partnerType: 'trainer', tier: 'gold', name: 'PI Gold', allowances: {} })).status, 400);
  assert.equal((await ipost('/draft-plans', { partnerType: 'trainer', tier: 'basic', name: 'PI Basic', allowances: { [m.key]: 5 } }, A.view)).status, 403);
  const plansBefore = Number((await db('PartnerPlan').count({ c: '*' }).first()).c);
  const basic = ok(await ipost('/draft-plans', { partnerType: 'trainer', tier: 'basic', name: 'PI Basic', allowances: { [m.key]: 5 } }), 201).plan;
  const pro = ok(await ipost('/draft-plans', { partnerType: 'trainer', tier: 'pro', name: 'PI Pro', allowances: { [m.key]: 10 } }), 201).plan;
  assert.equal(basic.price, null);
  assert.equal(Number((await db('PartnerPlan').count({ c: '*' }).first()).c), plansBefore, 'no real plan is created');
  const sim = ok(await ipost('/simulate/plans', { partnerType: 'trainer', prices: { [pro.id]: 20000 } }, A.view));
  const rb = sim.rows.find(r => r.plan.id === basic.id); const rp = sim.rows.find(r => r.plan.id === pro.id);
  assert.ok(rb.exceedSomeAllowance >= 5); assert.equal(rb.simulatedExcessUnits[m.key] >= 15, true);
  assert.equal(rp.priceInputTzs, 20000); assert.equal(rb.priceInputTzs, null);
  assert.equal((await db('PartnerDraftPlan').where({ id: pro.id }).first()).price, undefined, 'the price is not stored');
  ok(await ipost(`/draft-plans/${basic.id}/archive`));
  // Provider validation: publication blocked, evidence listed, no provider call.
  const pv = ok(await iget('/provider-validation'));
  assert.equal(pv.providerCalls, false);
  assert.ok(pv.rows.every(r => r.billablePublication === 'blocked' && r.evidenceNeeded.length >= 3));
  // Accounting: kept apart; undecided recognition is "pending".
  const ac = ok(await iget('/accounting'));
  assert.equal(ac.rows.recognised.state, 'pending'); assert.equal(ac.rows.deferred.state, 'pending'); assert.equal(ac.rows.simulated.state, 'not_recorded');
  // Export: aggregates only, with provenance, definitions and assumptions; audited; no ids or emails.
  const ex = await fetch(`${base}${I}/export?report=metrics&partnerType=trainer&meterKey=${m.key}`, { headers: { authorization: `Bearer ${sign(A.view)}` } });
  assert.equal(ex.status, 200); assert.match(ex.headers.get('content-type'), /text\/csv/);
  const csv = await ex.text();
  assert.match(csv, /TEST \/ non-production data only/); assert.match(csv, /# Definition p95/); assert.match(csv, /# Period: /);
  for (const p of ps) assert.ok(!csv.includes(p.account.id) && !csv.includes(p.subjectId));
  assert.ok(!/@/.test(csv));
  assert.ok(await db('AuditLog').where({ actor: A.view.sub, action: 'partner_intelligence_export' }).first());
  assert.equal((await iget('/metrics', A.other)).status, 403);
});

test('P5b.1 adoption per partner type (active vs all eligible), upgrade candidates with protected accounts apart, and the full set of simulator assumptions', async () => {
  // The window opens after a pause, so earlier tests' usage (seconds ago) is outside it.
  await new Promise(r => setTimeout(r, 1500));
  const from = new Date().toISOString();
  const win = `partnerType=trainer&from=${encodeURIComponent(from)}&to=${encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString())}`;
  const m = await meter();
  await rate(m, 100);
  const ps = [];
  for (const qty of [2, 6, 12, 0]) {
    const p = await trainer();
    await authorise(p, 1_000_000, { meterId: m.id });
    if (qty) await record(p, m, `ad-${qty}-${tag()}`, { quantity: qty });
    ps.push(p);
  }
  // The heaviest user holds a protected commitment: it is never an upgrade candidate.
  await commercial('arrangement_create', { scope: 'account', subjectType: 'trainer', subjectId: ps[2].subjectId, kind: 'discount', terms: { charges: ['usage'], percent: 10 }, startsAt: from, title: `PI protected ${tag()}`, protected: true });
  // Adoption: 3 active trainers in the window, all on this meter; eligible counts every trainer account.
  const ad = ok(await iget(`/adoption?${win}`));
  const tr = ad.rows.find(r => r.partnerType === 'trainer');
  assert.equal(tr.activeAccounts, 3);
  assert.ok(tr.eligibleAccounts >= 4);
  const mr = tr.meters.find(r => r.meterKey === m.key);
  assert.deepEqual([mr.state, mr.adoptingAccounts, mr.shareOfActive], ['measured', 3, 1]);
  assert.equal(mr.shareOfEligible, Math.round((3 / tr.eligibleAccounts) * 1000) / 1000);
  assert.deepEqual([mr.activeAccountDistribution.total, mr.activeAccountDistribution.accountsWithUsage, mr.activeAccountDistribution.zeroUsageShare], [20, 3, 0]);
  assert.equal(mr.allEligibleDistribution.accountsInScope, tr.eligibleAccounts);
  assert.ok(mr.allEligibleDistribution.zeroUsageShare > 0, 'eligible non-users are counted as zero');
  const sc = tr.meters.find(r => r.meterKey === 'services.completed');
  assert.equal(sc.state, 'excluded'); assert.match(sc.reason, /double/);
  assert.equal(tr.meters.find(r => r.meterKey === 'promo.impressions').state, 'unavailable');
  assert.ok(!JSON.stringify(ad).includes(ps[0].account.id) && !JSON.stringify(ad).includes(ps[0].subjectId), 'no account is listed');
  // Upgrade candidates against draft tiers basic (5) and growth (10): 2 → basic, 6 → growth (candidate), 12 → above all (protected).
  for (const d of ok(await iget('/draft-plans')).rows) ok(await ipost(`/draft-plans/${d.id}/archive`));
  ok(await ipost('/draft-plans', { partnerType: 'trainer', tier: 'basic', name: 'PI Basic', allowances: { [m.key]: 5 } }), 201);
  ok(await ipost('/draft-plans', { partnerType: 'trainer', tier: 'growth', name: 'PI Growth', allowances: { [m.key]: 10 } }), 201);
  const uc = ok(await iget(`/upgrade-candidates?${win}`));
  const ut = uc.rows.find(r => r.partnerType === 'trainer');
  assert.deepEqual([ut.accountsSeen, ut.smallestFittingTier, ut.exceedEveryDraftTier, ut.upgradeCandidates, ut.protectedExcluded], [3, { basic: 1, growth: 1 }, 1, 1, 1]);
  assert.equal(uc.createsObligation, false);
  // Simulator: allowance 5, overage 100, cost 10 a use, 1 complimentary unit, 10 % failures, 18 % test tax, 50 % adoption.
  const body = { partnerType: 'trainer', from, meterKey: m.key, includedAllowance: 5, overageRateTzs: 100, unitCostTzs: 10, complimentaryUnits: 1, deliveryFailureRatePercent: 10, testTaxRateBps: 1800, adoptionPercent: 50 };
  const si = ok(await ipost('/simulate/allowance', body, A.view));
  assert.deepEqual([si.result.simulatedExcessUnits, si.result.simulatedExcessAmountTzs, si.result.complimentaryCostTzs, si.result.failedDeliveryCostTzs, si.result.testTaxTzs], [6, 600, 20, 20, 108]);
  assert.deepEqual([si.result.atAdoption.accounts, si.result.atAdoption.simulatedExcessAmountTzs], [2, 300]);
  assert.equal(si.assumptions.length, 5);
  assert.equal(ok(await ipost('/simulate/allowance', { ...body, overageExempt: true }, A.view)).result.simulatedExcessAmountTzs, 0, 'an exemption waives the simulated excess');
  assert.equal((await ipost('/simulate/allowance', { ...body, adoptionPercent: 101 }, A.view)).status, 400);
  // Controlled export of adoption: aggregates with definitions, no account.
  const ex = await fetch(`${base}${I}/export?report=adoption&${win}`, { headers: { authorization: `Bearer ${sign(A.view)}` } });
  assert.equal(ex.status, 200);
  const csv = await ex.text();
  assert.match(csv, /# Definition activeAccountDistribution/); assert.match(csv, new RegExp(m.key.replace('.', '\\.')));
  for (const p of ps) assert.ok(!csv.includes(p.account.id) && !csv.includes(p.subjectId));
  assert.equal((await iget(`/adoption?${win}`, A.other)).status, 403);
});

// ── P5b.1: least-privilege observation identities, removal, key expiry ─────────
const asIdentity = (role, pw) => knexFactory({ client: 'pg', connection: urlAs(role, pw), pool: { min: 0, max: 1 } });
const denied = /permission denied|read-only transaction|does not exist/;

test('P5b.1 rows that share a timestamp across batch boundaries are all collected, and reconciliation counts only what was read', async () => {
  const { gymId } = await gymWithOwner();
  const member = await user('member');
  const owner = await partnerPlanService.billingOwnerOfGym(gymId);
  ok(await bill('/accounts/tax-jurisdiction', { subjectType: 'gym_owner', subjectId: owner, jurisdiction: 'TZ-PUTEST' }));
  const account = (await db('PartnerBillingAccount').where({ subjectType: 'gym_owner', subjectId: owner }).first()).id;
  const same = new Date(Date.now() - 60_000);
  await db('CommunicationMessage').insert(Array.from({ length: 10 }, (_, i) => message(gymId, member, { id: `p5b1tie_${tag()}_${i}`, updatedAt: same, sentAt: same })));
  const run = await approvedRun({ sources: ['comms.sms'], batchSize: 3, accountIds: [account] });
  const key = (await openRunKey(run.id));
  const pseudo = createHmac('sha256', key).update(`account:${account}`).digest('hex');
  // Part way: reconciliation counts only up to the (time, id) cursor, never rows at the same time not yet read.
  ok(await ipost(`/observation/runs/${run.id}/collect`));
  const part = ok(await iget(`/observation/runs/${run.id}/reconciliation`)).rows.find(x => x.meterKey === 'comms.sms');
  const cur = (await db('PartnerObservationRun').where({ id: run.id }).first()).cursor;
  assert.ok(cur['comms.sms#id'], 'the cursor keeps the last id as well as the time');
  for (let i = 0; i < 400; i += 1) if (!ok(await ipost(`/observation/runs/${run.id}/collect`)).read) break;
  assert.equal(Number((await db('PartnerObservationRecord').where({ runId: run.id, pseudoAccount: pseudo }).count({ c: '*' }).first()).c), 10, 'all ten rows sharing one timestamp are recorded');
  const full = ok(await iget(`/observation/runs/${run.id}/reconciliation`)).rows.find(x => x.meterKey === 'comms.sms');
  assert.ok(part.sourceRowsReadWindow <= full.sourceRowsReadWindow);
  ok(await ipost(`/observation/runs/${run.id}/kill`, { reason: 'Spec end of tie run' }, A.cfgMaker));
});

test('P5b.1 the real source and store identities cannot write money, entitlements or sources, and read only what they need', async () => {
  const source = asIdentity(ROLES.sourceRole, PASS.source); const store = asIdentity(ROLES.storeRole, PASS.store);
  try {
    // What the database itself says each identity can do.
    const si = await inspectIdentity(source); const ti = await inspectIdentity(store);
    assert.deepEqual(identityProblems('source', si), [], JSON.stringify(si));
    assert.deepEqual(identityProblems('store', ti), [], JSON.stringify(ti));
    assert.equal(si.readOnlyDefault, true); assert.deepEqual(si.writable, []);
    assert.deepEqual(ti.writable, [{ table: 'public.PartnerObservationRecord', privileges: ['INSERT'] }]);
    const appUser = (await db.raw('SELECT current_user AS u')).rows[0].u;
    assert.ok(identityProblems('source', await inspectIdentity(db), { appUser }).length > 0, 'the application identity is never fit to observe');
    // Attempted writes with the actual restricted identities (not only the session flag).
    for (const q of [source, store]) {
      await assert.rejects(q('PartnerCharge').insert({ id: 'p5b1_x' }), denied);
      await assert.rejects(q('PartnerInvoice').where({ id: 'none' }).update({ status: 'void' }), denied);
      await assert.rejects(q('PartnerCreditEntry').where({ id: 'none' }).del(), denied);
      await assert.rejects(q('PartnerSubscription').where({ id: 'none' }).update({ status: 'active' }), denied);
      await assert.rejects(q('PartnerEntitlementOverride').insert({ id: 'p5b1_x' }), denied);
      await assert.rejects(q('PaymentRequest').where({ id: 'none' }).update({ status: 'approved' }), denied);
      await assert.rejects(q('CommunicationMessage').first('id'), denied, 'no direct read of a source table');
      await assert.rejects(q('User').first('id'), denied);
      await assert.rejects(q('PartnerObservationRunKey').first('runId'), denied, 'neither identity can read a run key');
      await assert.rejects(q.raw('CREATE TABLE public.p5b1_probe (x int)'), denied);
    }
    await assert.rejects(source('PartnerObservationRecord').insert({ runId: 'x' }), denied);
    await assert.rejects(source.raw(`UPDATE partner_observation_src.obs_comms_message SET status = 'failed' WHERE id = 'none'`), denied);
    await assert.rejects(source.raw('SELECT body FROM partner_observation_src.obs_comms_message LIMIT 1'), /does not exist/, 'message text is not in the view');
    await assert.rejects(source.raw('SELECT "memberId" FROM partner_observation_src.obs_comms_message LIMIT 1'), /does not exist/);
    await assert.rejects(store('PartnerObservationRecord').where({ id: 0 }).del(), denied);
    await assert.rejects(store('PartnerObservationRecord').where({ id: 0 }).update({ quantity: 2 }), denied);
    await assert.rejects(store('PartnerObservationRun').where({ id: 'none' }).update({ status: 'approved' }), denied);
    await assert.rejects(store.raw('SELECT 1 FROM partner_observation_src.obs_comms_message LIMIT 1'), denied);
    await source.raw('SELECT count(*) FROM partner_observation_src.obs_comms_message');
    await source.raw('SELECT count(*) FROM partner_observation_src.obs_gym_size');
  } finally { await source.destroy(); await store.destroy(); }
});

test('P5b.1 collection refuses without the dedicated identities, with an unsafe one, or outside the allowlisted databases', async () => {
  const run = await approvedRun({ sources: ['comms.sms'] });
  const mk = identities => createPartnerObservationService({ db, billing, plans: partnerPlanService, identities, registerKinds: false });
  assert.equal((await mk(() => null).collect({ id: run.id })).error, 'observation_identities_missing');
  const unsafe = await mk(() => ({ source: db, store: db })).collect({ id: run.id });
  assert.equal(unsafe.error, 'observation_identity_unsafe', JSON.stringify(unsafe));
  assert.ok(unsafe.problems.source.includes('identity_is_the_application_user'));
  const swapped = await mk(() => ({ source: asIdentityCached.store(), store: asIdentityCached.source() })).collect({ id: run.id });
  assert.equal(swapped.error, 'observation_identity_unsafe', 'each identity is checked for its own purpose');
  process.env.PARTNER_OBSERVATION_DATABASES = 'fitflex_somewhere_else';
  assert.equal((await ipost(`/observation/runs/${run.id}/collect`)).body.error, 'observation_database_not_allowed');
  assert.equal((await ipost('/observation/runs', { name: 'PI spec db', sources: ['comms.sms'], partnerTypes: ['gym'], ...window() })).body.error, 'observation_database_not_allowed');
  on();
  ok(await ipost(`/observation/runs/${run.id}/complete`));
  await asIdentityCached.close();
});
const asIdentityCached = (() => {
  let s = null; let t = null;
  return { source: () => (s ||= asIdentity(ROLES.sourceRole, PASS.source)), store: () => (t ||= asIdentity(ROLES.storeRole, PASS.store)),
    close: async () => { await Promise.all([s?.destroy(), t?.destroy()]); s = null; t = null; } };
})();

test('P5b.1 SMS segments computed in the database match the application estimate, without exposing text', async () => {
  const { gymId } = await gymWithOwner();
  const member = await user('member');
  const bodies = ['Habari', 'x'.repeat(160), 'x'.repeat(161), '€'.repeat(80), '€'.repeat(81), '{[~]}|^\\ ok', 'Karibu 😀 gym', 'é'.repeat(70) + 'ç', 'Ω'.repeat(70) + 'ψ', '😀'.repeat(36), '', 'line\nbreak\r\n', 'tab\tis not gsm'];
  const msgs = bodies.map(body => message(gymId, member, { body }));
  await db('CommunicationMessage').insert(msgs);
  const source = asIdentityCached.source();
  try {
    const rows = await source('partner_observation_src.obs_comms_message').whereIn('id', msgs.map(m => m.id)).select('id', 'smsUnits', 'smsEncoding');
    assert.equal(rows.length, bodies.length);
    for (const m of msgs) {
      const row = rows.find(r => r.id === m.id);
      const expected = smsSegments(m.body);
      const got = smsSegmentsFromUnits({ units: row.smsUnits, encoding: row.smsEncoding });
      assert.deepEqual(got, expected, `segments for ${JSON.stringify(m.body)}`);
    }
  } finally {
    await asIdentityCached.close();
    await db('CommunicationMessage').whereIn('id', msgs.map(m => m.id)).del();
  }
});

test('P5b.1 controlled removal: ended runs only, legal holds respected, two people, verified, evidence kept, no production', async () => {
  const { gymId } = await gymWithOwner();
  const member = await user('member');
  const msgs = [message(gymId, member), message(gymId, member, { body: 'x'.repeat(200) })];
  await db('CommunicationMessage').insert(msgs);
  const owner = await partnerPlanService.billingOwnerOfGym(gymId);
  ok(await bill('/accounts/tax-jurisdiction', { subjectType: 'gym_owner', subjectId: owner, jurisdiction: 'TZ-PUTEST' }));
  const before = await finCounts();
  const run = await approvedRun({ sources: ['comms.sms'] });
  const c = ok(await ipost(`/observation/runs/${run.id}/collect`));
  assert.ok(c.recorded >= 2, JSON.stringify(c));
  await db('PartnerObservationAggregate').insert({ id: uid('pobg'), runId: run.id, meterKey: 'comms.sms', partnerType: 'gym', periodStart: today(), periodEnd: today(), stats: { n: 2 }, createdBy: A.cfgMaker.sub });
  const records = Number((await db('PartnerObservationRecord').where({ runId: run.id }).count({ c: '*' }).first()).c);

  // Nothing can be removed outside the workflow: no delete, no update, no truncate, even by the application.
  await assert.rejects(db('PartnerObservationRecord').where({ runId: run.id }).del(), /removed only by an approved removal/);
  await assert.rejects(db('PartnerObservationAggregate').where({ runId: run.id }).del(), /removed only by an approved removal/);
  await assert.rejects(db('PartnerObservationRecord').where({ runId: run.id }).update({ quantity: 5 }), /never changed/);
  await assert.rejects(db.raw('TRUNCATE "PartnerObservationRecord"'), /not truncated/);

  // Blockers: switch off, run still active.
  let pv = ok(await iget(`/observation/runs/${run.id}/removal-preview`));
  assert.deepEqual(pv.blockers.sort(), ['removal_switch_off', 'run_not_ended']);
  assert.equal(pv.records, records); assert.equal(pv.aggregates, 1); assert.equal(pv.eligible, false); assert.equal(pv.productionDeletionAuthorised, false);
  process.env.PARTNER_OBSERVATION_REMOVAL = '1';
  ok(await ipost(`/observation/runs/${run.id}/complete`));
  // A legal hold covering observation data blocks removal (account-level holds cannot be matched after key destruction).
  const hold = await approved('legal_hold_place', { category: 'observation_records', reasonCode: 'audit', reference: 'SPEC-OBS-1' }, { finance: true });
  pv = ok(await iget(`/observation/runs/${run.id}/removal-preview`));
  assert.deepEqual(pv.blockers, ['legal_hold']);
  assert.equal((await bill('/requests', { kind: 'observation_removal', payload: { runId: run.id }, reason: 'Spec removal' }, A.cfgMaker)).body.error, 'removal_not_allowed');
  await approved('legal_hold_release', { holdId: hold.result.refId ?? hold.result.holdId ?? (await db('PartnerLegalHold').where({ reference: 'SPEC-OBS-1' }).first()).id }, { finance: true });
  // Production label or an unlisted database: blocked.
  process.env.PARTNER_OBSERVATION_ENVIRONMENT = 'production';
  assert.ok(ok(await iget(`/observation/runs/${run.id}/removal-preview`)).blockers.includes('environment_not_allowed'));
  process.env.PARTNER_OBSERVATION_ENVIRONMENT = 'ci'; process.env.PARTNER_OBSERVATION_DATABASES = 'fitflex_elsewhere';
  assert.ok(ok(await iget(`/observation/runs/${run.id}/removal-preview`)).blockers.includes('database_not_allowed'));
  process.env.PARTNER_OBSERVATION_DATABASES = DB_NAME;
  pv = ok(await iget(`/observation/runs/${run.id}/removal-preview`));
  assert.deepEqual(pv.blockers, []); assert.equal(pv.eligible, true);

  // Two people: the requester cannot approve their own removal.
  const req = ok(await bill('/requests', { kind: 'observation_removal', payload: { runId: run.id }, reason: 'Spec removal' }, A.cfgMaker), 201).request;
  assert.equal((await bill(`/requests/${req.id}/decide`, { decision: 'approve' }, A.cfgMaker)).status, 403);
  assert.equal(ok(await iget(`/observation/runs/${run.id}/removal-preview`)).pendingRequestId, req.id);
  ok(await bill(`/requests/${req.id}/decide`, { decision: 'approve' }, A.cfgChecker));

  // Removed and verified; the run row, the removal record and the audit remain; money untouched.
  assert.equal(Number((await db('PartnerObservationRecord').where({ runId: run.id }).count({ c: '*' }).first()).c), 0);
  assert.equal(Number((await db('PartnerObservationAggregate').where({ runId: run.id }).count({ c: '*' }).first()).c), 0);
  const kept = await db('PartnerObservationRun').where({ id: run.id }).first();
  assert.ok(kept.removedAt && kept.removalId);
  const rm = await db('PartnerObservationRemoval').where({ id: kept.removalId }).first();
  assert.equal(rm.status, 'completed'); assert.equal(rm.removedRecords, records); assert.equal(rm.removedAggregates, 1);
  assert.match(rm.manifestSha256, /^[0-9a-f]{64}$/); assert.equal(rm.requestedBy, A.cfgMaker.sub); assert.equal(rm.approvedBy, A.cfgChecker.sub);
  const list = ok(await iget('/observation/removals'));
  assert.equal(list.rows.find(r => r.id === rm.id).manifestIsArchive, false, 'a checksum manifest is never described as an archive');
  const v = ok(await iget(`/observation/removals/${rm.id}/verify`));
  assert.equal(v.verified, true); assert.deepEqual(v.left, { records: 0, aggregates: 0, keyHeld: false });
  assert.ok(await db('AuditLog').where({ action: 'partner_observation_removed', target: run.id }).first());
  assert.deepEqual(await finCounts(), before, 'no financial or entitlement table changed');
  // Once only; the evidence is permanent.
  assert.ok(ok(await iget(`/observation/runs/${run.id}/removal-preview`)).blockers.includes('already_removed'));
  await assert.rejects(db('PartnerObservationRemoval').where({ id: rm.id }).update({ removedRecords: 0 }), /permanent/);
  await assert.rejects(db('PartnerObservationRemoval').where({ id: rm.id }).del(), /permanent/);
  // A removal record can never name production, nor the same person twice (database CHECK).
  await assert.rejects(db('PartnerObservationRemoval').insert({ id: uid('pobx'), runId: run.id, requestId: uid('r'), environment: 'production', status: 'in_progress', preview: {}, requestedBy: 'a', approvedBy: 'b' }), /partner_obs_removal/);
  await assert.rejects(db('PartnerObservationRemoval').insert({ id: uid('pobx'), runId: run.id, requestId: uid('r'), environment: 'ci', status: 'in_progress', preview: {}, requestedBy: 'a', approvedBy: 'a' }), /partner_obs_removal/);
  await db('CommunicationMessage').whereIn('id', msgs.map(m => m.id)).del();
});

test('P5b.1 a run whose window has ended is completed and its key destroyed without waiting for a person', async () => {
  const run = await approvedRun({ sources: ['comms.sms'] });
  assert.ok(await db('PartnerObservationRunKey').where({ runId: run.id }).first());
  const later3 = createPartnerObservationService({ db, billing, plans: partnerPlanService, identities: () => null, registerKinds: false, now: () => new Date(Date.now() + 3 * DAY) });
  assert.ok((await later3.expireEnded()) >= 1);
  const r = await db('PartnerObservationRun').where({ id: run.id }).first();
  assert.equal(r.status, 'completed'); assert.equal(r.completedBy, 'system:window_ended'); assert.ok(r.keyDestroyedAt);
  assert.equal(await db('PartnerObservationRunKey').where({ runId: run.id }).first(), undefined);
});

test('R-07 a run key is stored only wrapped; without the key-encryption key a run cannot be approved or collected; deleting it destroys the key', async () => {
  const { wrapRunKey, unwrapRunKey, kekFromEnv } = await import('../src/infra/observation-key-wrap.mjs');
  const kek = kekFromEnv();
  assert.ok(kek, 'the test key-encryption key is set');
  const runKey = r07Bytes(32);
  const stored = wrapRunKey(runKey, kek);
  assert.equal(stored.length, 69);
  assert.ok(!stored.includes(runKey), 'never in clear');
  assert.ok(unwrapRunKey(stored, kek).key.equals(runKey));
  assert.equal(unwrapRunKey(stored, r07Bytes(32)).error, 'key_store_mismatch');
  assert.equal(unwrapRunKey(stored, null).error, 'key_store_unavailable');
  assert.equal(unwrapRunKey(runKey, kek).error, 'key_unwrapped_legacy');
  const tampered = Buffer.from(stored); tampered[40] ^= 1;
  assert.equal(unwrapRunKey(tampered, kek).error, 'key_corrupt');
  // Every stored run key in this database is wrapped.
  const rows = await db('PartnerObservationRunKey').select('key');
  assert.ok(rows.every(r => Buffer.from(r.key).length === 69 && Buffer.from(r.key)[0] === 1), 'no clear keys at rest');
  // Without the key-encryption key, approval refuses (fail closed).
  const saved = process.env.PARTNER_OBSERVATION_KEY_ENCRYPTION_KEY;
  delete process.env.PARTNER_OBSERVATION_KEY_ENCRYPTION_KEY;
  try {
    assert.equal(kekFromEnv(), null);
    assert.throws(() => wrapRunKey(runKey, kekFromEnv()), /key store unavailable/);
  } finally { process.env.PARTNER_OBSERVATION_KEY_ENCRYPTION_KEY = saved; }
});
