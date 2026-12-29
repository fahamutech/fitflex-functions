// Partner monetisation · P2 Commercial Management Centre (PARTNER_PLANS + PARTNER_COMMERCIAL;
// docs/partner-commercial-api.md; parent repo docs/plans/partner-monetisation-assessment-2026-11-29.md §8B).
// - Flag off: every route 404s before sign-in. Scopes: read / prepare / approve / audit are separate.
// - Two people: nobody approves their own request (super-admins included); the database agrees.
// - Feature registry, arbitrary plans, draft → publish, immutable approved versions, no overlapping versions,
//   a default plan that cannot be lost.
// - Complimentary subscriptions that start and END on their dates with no job; extend, cancel, grandfather.
// - Cohorts, arrangements (plan grants, feature grants, exemptions, relative periods), overrides, and the
//   deterministic order between them; protected commitments are flagged.
// - Simulator: sources of every entitlement, previews and other dates, changing nothing.
// - Gym billing owner separate from payout owner; staff of gyms with different owners must name the gym.
// - Every approved change: one transaction with an append-only event and an audit row.
// - Nothing is charged, nothing is refused, no PaymentRequest is touched.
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
import * as commercialRoutes from '../functions/partner-commercial.mjs';
import { createPartnerPlanService } from '../src/services/partner-plan-service.mjs';
import { createPartnerCommercialService } from '../src/services/partner-commercial-service.mjs';
import { PORTAL_ACL_SCOPES } from '../src/services/portal-user-service.mjs';
import { partnerCommercialOn } from '../src/shared/feature-flags.mjs';
import {
  validateEntitlements, arrangementWindow, subscriptionApplies, normaliseArrangementTerms, resolveCommercial, REQUEST_KINDS,
} from '../src/shared/partner-commercial.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'partner commercial specs run only with FITFLEX_USE_CI_DB=1');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const tag = () => randomUUID().replace(/-/g, '').slice(0, 6);
const DAY = 86_400_000;
const inDays = n => new Date(Date.now() + n * DAY).toISOString();
const FLAGS = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_PLANS_ENFORCE', 'IDENTITY_V2', 'V2_ORG_AUTHZ'];
const B = '/admin/partner-commercial';

const made = { users: [], gyms: [], plans: [], features: [], cohorts: [] };
async function user(userType, extra = {}) {
  const id = uid(userType.slice(0, 3));
  await db('User').insert({ id, userType, displayName: `PC ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function gym(name, extra = {}) {
  const id = uid('gym');
  await db('Gym').insert({ id, name, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date(), ...extra });
  made.gyms.push(id);
  return id;
}

const P = {};
const A = {}; // admin claims
// The default plan of each partner type: since P3 an explicit list of what exists, read from the database.
const DEFAULTS = {};
async function loadDefaults() {
  for (const type of ['gym', 'trainer', 'vendor']) {
    const v = await db('PartnerPlanVersion').where({ planId: `pplan_${type}_free`, status: 'approved' }).whereNull('effectiveTo').first();
    DEFAULTS[type] = typeof v.entitlements === 'string' ? JSON.parse(v.entitlements) : v.entitlements;
  }
}
const claimsOf = (id, userType, extra = {}) => ({ sub: id, userType, ...extra });
let server; let base; let paymentRequestsBefore;

async function api(method, url, claims, body) {
  const res = await fetch(`${base}${url}`, {
    method, headers: { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  let parsed = raw;
  try { parsed = JSON.parse(raw); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
const get = (url, claims = A.reader) => api('GET', `${B}${url}`, claims);
const post = (url, body, claims = A.maker) => api('POST', `${B}${url}`, claims, body);
const put = (url, body, claims = A.maker) => api('PUT', `${B}${url}`, claims, body);
const myPlan = (id, userType, query = '') => api('GET', `/me/partner-plan${query}`, claimsOf(id, userType));

/** Ask for a change as the maker; → the request (asserts 201). */
async function ask(kind, payload, { reason = 'Spec reason', effectiveFrom, claims = A.maker } = {}) {
  const r = await post('/requests', { kind, payload, reason, effectiveFrom }, claims);
  assert.equal(r.status, 201, `${kind}: ${JSON.stringify(r.body)}`);
  return r.body.request;
}
const decide = (id, decision = 'approve', claims = A.checker, note = decision === 'reject' ? 'No' : undefined) => post(`/requests/${id}/decision`, { decision, note }, claims);
/** Ask and have the checker approve; → the approved request. */
async function approved(kind, payload, opts) {
  const req = await ask(kind, payload, opts);
  const d = await decide(req.id);
  assert.equal(d.status, 200, `${kind} approval: ${JSON.stringify(d.body)}`);
  return d.body.request;
}
/** A plan with one approved version. */
async function publishedPlan(partnerType, { rank = 20, entitlements, priceTzs = 0, billingPeriod = null } = {}) {
  const created = await post('/plans', { partnerType, key: `spec_${tag()}`, name: `Spec plan ${tag()}`, rank });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  made.plans.push(created.body.plan.id);
  const draft = await post(`/plans/${created.body.plan.id}/versions`, { priceTzs, billingPeriod, entitlements: entitlements ?? { features: {}, limits: {} } });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  await approved('plan_version_publish', { versionId: draft.body.version.id });
  return { plan: created.body.plan, versionId: draft.body.version.id };
}
const sim = (subjectType, subjectId, query = '') => get(`/partners/${subjectType}/${subjectId}${query}`);
const feature = (body, key) => body.features.find(f => f.key === key);

before(async () => {
  await loadDefaults();
  for (const f of FLAGS) delete process.env[f];
  P.trainer1 = await user('trainer', { createdAt: new Date('2026-09-01T00:00:00Z') });
  P.trainer2 = await user('trainer');
  P.trainer3 = await user('trainer');
  P.vendor1 = await user('vendor', { approvalStatus: 'approved' });
  P.gymA = await gym('PC Arena');
  P.gymB = await gym('PC Other');
  P.ownerA = await user('gym_operator', { gymIds: [P.gymA] });
  P.ownerB = await user('gym_operator', { gymIds: [P.gymB] });
  P.member = await user('member');
  const admin = async (acl) => { const id = await user('admin', acl ? { portalUser: true, aclPermissions: acl } : {}); return { sub: id, userType: 'admin', ...(acl ? { portalUser: true, aclPermissions: acl } : {}) }; };
  A.reader = await admin(['partner_plans']);
  A.maker = await admin(['partner_commercial']);
  A.checker = await admin(['partner_commercial_approve']);
  A.checker2 = await admin(['partner_commercial_approve']);
  A.both = await admin(['partner_commercial', 'partner_commercial_approve']);
  A.auditor = await admin(['audit']);
  A.other = await admin(['payments', 'settings']);
  A.super1 = await admin(null);
  A.super2 = await admin(null);
  paymentRequestsBefore = Number((await db('PaymentRequest').count('* as n').first()).n);

  const functionsDir = path.join(root, 'functions');
  const functions = {};
  for (const file of fs.readdirSync(functionsDir).filter(f => f.endsWith('.mjs') && f !== 'index.mjs').sort()) {
    const mod = await import(path.join(functionsDir, file));
    for (const [name, d] of Object.entries(mod)) if (d && typeof d === 'object' && (d.onRequest || d.onGuard)) functions[name] = d;
  }
  const app = express();
  app.use(express.json());
  mountGuards(Object.keys(functions).filter(k => functions[k].onGuard), functions, app);
  mountHttpRoutes(Object.keys(functions).filter(k => functions[k].onRequest), functions, app);
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  for (const f of FLAGS) delete process.env[f];
  process.env.PARTNER_PLANS = '1';
  process.env.PARTNER_COMMERCIAL = '1';
});

after(async () => {
  for (const f of FLAGS) delete process.env[f];
  const staff = made.users;
  const accounts = await db('PartnerBillingAccount').whereIn('subjectId', staff).pluck('id');
  const requests = await db('PartnerCommercialRequest').whereIn('requestedBy', staff).pluck('id');
  await db('PartnerSubscriptionEvent').where(b => b.whereIn('actor', staff).orWhereIn('approver', staff).orWhereIn('requestId', requests).orWhereIn('billingAccountId', accounts)).del();
  await db('PartnerCommercialRequest').whereIn('id', requests).del();
  await db('PartnerGymBillingOwner').whereIn('gymId', made.gyms).del();
  await db('PartnerCommercialArrangement').whereIn('requestedBy', staff).del();
  await db('PartnerEntitlementOverride').whereIn('billingAccountId', accounts).del();
  await db('PartnerCohortMember').whereIn('billingAccountId', accounts).del();
  await db('PartnerSubscription').whereIn('billingAccountId', accounts).del();
  await db('PartnerCohort').whereIn('id', made.cohorts).del();
  if (await db.schema.hasTable('PartnerTaxJurisdictionAssignment')) await db('PartnerTaxJurisdictionAssignment').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingAccount').whereIn('id', accounts).del();
  await db('PartnerPlanVersion').whereIn('planId', made.plans).del();
  await db('PartnerPlan').whereIn('id', made.plans).del();
  await db('PartnerFeature').whereIn('key', made.features).del();
  await db('PartnerCommercialSetting').where({ key: 'commercial_launch_date' }).update({ value: JSON.stringify(null), requestId: null, approvedBy: null });
  await db('AuditLog').whereIn('actor', staff).del();
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await new Promise(resolve => server.close(resolve));
  await db.destroy();
});

// ── Flag and permissions ────────────────────────────────────────────────────

const ROUTES = Object.values(commercialRoutes).filter(d => d?.path).map(d => ({ method: d.method.toUpperCase(), url: d.path.replace(/:[a-zA-Z]+/g, 'x') }));

test('flag off: every commercial route is 404 before sign-in, even with PARTNER_PLANS on; both flags are needed', async () => {
  assert.ok(ROUTES.length >= 20);
  delete process.env.PARTNER_COMMERCIAL;
  assert.equal(partnerCommercialOn(), false);
  for (const r of ROUTES) {
    for (const claims of [null, A.super1, A.both]) {
      const res = await api(r.method, r.url, claims, r.method === 'GET' ? undefined : {});
      assert.deepEqual([res.status, res.body], [404, { error: 'feature_disabled' }], `${r.method} ${r.url}`);
    }
  }
  process.env.PARTNER_COMMERCIAL = '1';
  delete process.env.PARTNER_PLANS;
  assert.equal(partnerCommercialOn(), false);
  assert.equal((await api('GET', `${B}/overview`, A.super1)).status, 404);
});

test('who may do what: reading, preparing, approving and audit are separate grants; partners and members never', async () => {
  for (const s of ['partner_plans', 'partner_commercial', 'partner_commercial_approve', 'audit']) assert.ok(PORTAL_ACL_SCOPES.includes(s), s);
  for (const r of ROUTES) {
    assert.equal((await api(r.method, r.url, null, r.method === 'GET' ? undefined : {})).status, 401, `${r.method} ${r.url} signed out`);
    for (const [id, type] of [[P.ownerA, 'gym_operator'], [P.trainer1, 'trainer'], [P.vendor1, 'vendor'], [P.member, 'member']]) {
      assert.equal((await api(r.method, r.url, claimsOf(id, type), r.method === 'GET' ? undefined : {})).status, 403, `${r.method} ${r.url} as ${type}`);
    }
    assert.equal((await api(r.method, r.url, A.other, r.method === 'GET' ? undefined : {})).status, 403, `${r.method} ${r.url} without a commercial scope`);
  }
  const reads = ROUTES.filter(r => r.method === 'GET');
  const writes = ROUTES.filter(r => r.method !== 'GET');
  for (const r of reads) {
    for (const who of [A.reader, A.maker, A.checker]) assert.notEqual((await api('GET', r.url, who)).status, 403, `${r.url} read`);
    // The auditor reads the history and nothing else.
    assert.equal((await api('GET', r.url, A.auditor)).status === 403, !r.url.endsWith('/events'), `${r.url} as auditor`);
  }
  for (const r of writes) {
    assert.equal((await api(r.method, r.url, A.reader, {})).status, 403, `${r.method} ${r.url} read-only`);
    assert.equal((await api(r.method, r.url, A.auditor, {})).status, 403, `${r.method} ${r.url} auditor`);
    const isDecision = r.url.endsWith('/decision');
    assert.equal((await api(r.method, r.url, A.maker, {})).status === 403, isDecision, `${r.method} ${r.url} maker`);
    assert.equal((await api(r.method, r.url, A.checker, {})).status === 403, !isDecision, `${r.method} ${r.url} checker`);
  }
});

// ── Feature registry ────────────────────────────────────────────────────────

test('feature registry: existing capabilities are seeded as implemented and included; new ones are excluded and planned', async () => {
  const list = await get('/features');
  assert.equal(list.status, 200);
  const seeded = list.body.features.filter(f => !made.features.includes(f.key));
  assert.ok(seeded.length >= 25);
  for (const f of seeded.filter(x => x.updatedBy === null || x.updatedBy === 'migration' || true).slice(0, 25)) {
    assert.ok(['boolean', 'limit'].includes(f.entitlementType));
    assert.ok(f.nameSw.startsWith('[SW-PENDING] '), 'Swahili is a marked placeholder');
  }
  const locations = seeded.find(f => f.key === 'gym.locations');
  assert.deepEqual({ t: locations.entitlementType, a: locations.defaultAccess, l: locations.defaultLimit, v: locations.availability, p: locations.partnerTypes }, { t: 'limit', a: 'included', l: -1, v: 'implemented', p: ['gym'] });
  const pos = seeded.find(f => f.key === 'vendor.pos_sales');
  assert.equal(pos.releaseFlag, 'VENDOR_TOOLS');
  assert.equal(pos.availableNow, false, 'built, but its own switch is off here');

  const key = `trainer.spec_insights_${tag()}`;
  const made1 = await post('/features', { key, partnerTypes: ['trainer'], category: 'insight', entitlementType: 'boolean', nameEn: 'Spec insights', nameSw: '[SW-PENDING] Spec insights' });
  assert.equal(made1.status, 201, JSON.stringify(made1.body));
  made.features.push(key);
  assert.deepEqual({ a: made1.body.feature.defaultAccess, v: made1.body.feature.availability, s: made1.body.feature.status }, { a: 'excluded', v: 'planned', s: 'active' });
  assert.deepEqual((await post('/features', { key, partnerTypes: ['trainer'], category: 'insight', entitlementType: 'boolean', nameEn: 'Again' })).body, { error: 'feature_key_taken' });
  for (const [body, field] of [
    [{ key: 'NoDots', partnerTypes: ['gym'], category: 'insight', entitlementType: 'boolean', nameEn: 'x' }, 'key'],
    [{ key: `gym.x_${tag()}`, partnerTypes: ['organizer'], category: 'insight', entitlementType: 'boolean', nameEn: 'x' }, 'partnerTypes'],
    [{ key: `gym.x_${tag()}`, partnerTypes: ['gym'], category: 'insight', entitlementType: 'meter', nameEn: 'x' }, 'entitlementType'],
    [{ key: `gym.x_${tag()}`, partnerTypes: ['gym'], category: 'insight', entitlementType: 'boolean', nameEn: 'x', defaultLimit: 3 }, 'defaultLimit'],
    [{ key: `gym.x_${tag()}`, partnerTypes: ['gym'], category: 'insight', entitlementType: 'boolean', nameEn: 'x', dependsOn: ['gym.does_not_exist'] }, 'dependsOn'],
  ]) {
    assert.deepEqual((await post('/features', body)).body, { error: 'invalid_feature', field }, field);
  }
  assert.deepEqual((await put(`/features/${key}`, { entitlementType: 'limit' })).body, { error: 'invalid_feature', field: 'entitlementType' }, 'the type is fixed');
  // What a feature GRANTS is never changed by one person: not when it is made, not afterwards.
  assert.deepEqual((await put(`/features/${key}`, { defaultAccess: 'included' })).body, { error: 'feature_change_needs_approval', fields: ['defaultAccess'] });
  assert.deepEqual((await put(`/features/${key}`, { availability: 'implemented', status: 'retired', nameEn: 'x' })).body, { error: 'feature_change_needs_approval', fields: ['availability', 'status'] });
  assert.deepEqual((await post('/features', { key: `trainer.early_${tag()}`, partnerTypes: ['trainer'], category: 'insight', entitlementType: 'boolean', nameEn: 'Early', defaultAccess: 'included', availability: 'implemented' })).body,
    { error: 'feature_change_needs_approval', fields: ['defaultAccess', 'availability'] });
  assert.equal((await db('PartnerFeature').where({ key }).first()).defaultAccess, 'excluded');
  // No circles between features.
  const key2 = `trainer.spec_reports_${tag()}`;
  assert.equal((await post('/features', { key: key2, partnerTypes: ['trainer'], category: 'insight', entitlementType: 'boolean', nameEn: 'Spec reports', dependsOn: [key] })).status, 201);
  made.features.push(key2);
  assert.deepEqual((await put(`/features/${key}`, { dependsOn: [key2] })).body, { error: 'invalid_feature', field: 'dependsOn' });
  const upd = await put(`/features/${key}`, { nameEn: 'Spec insights (renamed)', description: 'Only how it is described' });
  assert.equal(upd.body.feature.nameEn, 'Spec insights (renamed)', 'descriptions are edited directly');
  // "Built" is a commercial fact: asked for by one person, approved by another (never by the same one, whoever they are).
  const built = await ask('feature_change', { key, changes: { availability: 'implemented', nameEn: 'ignored here' } }, { reason: 'Shipped in the test build' });
  assert.deepEqual(built.payload, { key, changes: { availability: 'implemented' } });
  assert.equal((await db('PartnerFeature').where({ key }).first()).availability, 'planned', 'asking changes nothing');
  const ownAsk = await ask('feature_change', { key: key2, changes: { availability: 'implemented' } }, { claims: A.super1, reason: 'Super-admin asks' });
  assert.deepEqual((await decide(ownAsk.id, 'approve', A.super1)).body, { error: 'own_request' });
  assert.equal((await decide(ownAsk.id, 'approve', A.super2)).status, 200);
  const builtDone = (await decide(built.id)).body.request;
  assert.deepEqual([builtDone.before.availability, builtDone.after.availability], ['planned', 'implemented']);
  assert.deepEqual((await post('/requests', { kind: 'feature_change', payload: { key, changes: { availability: 'implemented' } }, reason: 'Nothing new' })).body, { error: 'nothing_to_change' });
  // Covering a feature with "everything" tells the approver which plans it reaches.
  const widen = await ask('feature_change', { key: key2, changes: { defaultAccess: 'included' } }, { reason: 'Would reach every default plan' });
  assert.deepEqual(widen.warnings, [], 'no plan in force grants "everything" any more, so covering a feature with it reaches nobody');
  assert.equal((await decide(widen.id, 'reject', A.checker, 'Premium features are named, not covered')).body.request.status, 'rejected');
  const audit = await db('AuditLog').where({ target: key }).orderBy('at');
  assert.deepEqual(audit.map(a => a.action), ['partner_feature_created', 'partner_feature_updated', 'partner_commercial_feature_changed']);
  assert.equal(audit[0].actor, A.maker.sub);
  assert.equal(audit[2].actor, A.checker.sub);
  P.featExcluded = key; P.featDependent = key2;
});

test('entitlements are checked against the registry: unknown, wrong type, wrong partner type, dependencies, unavailable', () => {
  const reg = [
    { key: 'gym.a', partnerTypes: ['gym'], entitlementType: 'boolean', defaultAccess: 'included', availability: 'implemented', status: 'active', dependsOn: [] },
    { key: 'gym.b', partnerTypes: ['gym'], entitlementType: 'boolean', defaultAccess: 'excluded', availability: 'implemented', status: 'active', dependsOn: ['gym.a'] },
    { key: 'gym.n', partnerTypes: ['gym'], entitlementType: 'limit', defaultAccess: 'included', availability: 'implemented', status: 'active', dependsOn: [] },
    { key: 'gym.soon', partnerTypes: ['gym'], entitlementType: 'boolean', defaultAccess: 'excluded', availability: 'planned', status: 'active', dependsOn: [] },
    { key: 'gym.old', partnerTypes: ['gym'], entitlementType: 'boolean', defaultAccess: 'excluded', availability: 'implemented', status: 'retired', dependsOn: [] },
    { key: 'vendor.x', partnerTypes: ['vendor'], entitlementType: 'boolean', defaultAccess: 'included', availability: 'implemented', status: 'active', dependsOn: [] },
  ];
  const codes = (e, opts) => validateEntitlements(e, reg, 'gym', opts).errors.map(x => `${x.code}:${x.key}`);
  assert.deepEqual(codes({ features: { 'gym.a': true, 'gym.b': true }, limits: { 'gym.n': 5 } }), []);
  assert.deepEqual(codes({ features: { 'gym.zzz': true } }), ['feature_unknown:gym.zzz']);
  assert.deepEqual(codes({ features: { 'gym.n': true } }), ['feature_is_a_limit:gym.n']);
  assert.deepEqual(codes({ limits: { 'gym.a': 3 } }), ['feature_is_not_a_limit:gym.a']);
  assert.deepEqual(codes({ features: { 'vendor.x': true } }), ['feature_not_for_partner_type:vendor.x']);
  assert.deepEqual(codes({ limits: { 'gym.n': -2 } }), ['limit_value_invalid:gym.n']);
  assert.deepEqual(codes({ features: { 'gym.old': true } }), ['feature_retired:gym.old']);
  assert.deepEqual(codes({ features: { 'gym.old': false } }), [], 'a retired feature may be listed as off');
  assert.deepEqual(codes({ features: { 'gym.a': false, 'gym.b': true } }), ['dependency_missing:gym.b']);
  assert.deepEqual(codes({ features: { 'gym.soon': true } }), [], 'a draft may hold a planned feature…');
  assert.deepEqual(codes({ features: { 'gym.soon': true } }, { forPublish: true }), ['feature_not_available:gym.soon'], '…but it cannot be published');
  assert.deepEqual(codes('not json'), ['entitlements_invalid:null']);
  const wild = validateEntitlements({ features: { '*': true }, limits: { '*': -1 } }, reg, 'gym');
  assert.deepEqual(wild.errors, []);
  assert.deepEqual(wild.warnings.map(w => w.code), ['wildcard_in_use', 'wildcard_in_use']);
  assert.deepEqual(codes({ features: { '*': false } }), ['wildcard_value_invalid:*']);
});

// ── Plans, versions and two-person approval ─────────────────────────────────

test('plans: any key, drafts are checked, publication needs a second person, approved versions are immutable and never overlap', async () => {
  const key = `studio_plus_${tag()}`;
  const plan = await post('/plans', { partnerType: 'gym', key, name: 'Studio Plus', nameSw: '[SW-PENDING] Studio Plus', rank: 20 });
  assert.equal(plan.status, 201);
  const planId = plan.body.plan.id;
  made.plans.push(planId);
  assert.deepEqual((await post('/plans', { partnerType: 'gym', key, name: 'Again' })).body, { error: 'plan_key_taken' });
  assert.deepEqual((await post('/plans', { partnerType: 'gym', key: 'Has Spaces', name: 'x' })).body, { error: 'invalid_plan', field: 'key' });
  assert.deepEqual((await post('/plans', { partnerType: 'organizer', key: `k_${tag()}`, name: 'x' })).body, { error: 'invalid_plan', field: 'partnerType' });

  const v = `/plans/${planId}/versions`;
  assert.deepEqual((await post(v, { priceTzs: 50_000 })).body, { error: 'invalid_plan_version', field: 'billingPeriod' }, 'a price is a price per period');
  assert.deepEqual((await post(v, { priceTzs: -1 })).body, { error: 'invalid_plan_version', field: 'priceTzs' });
  assert.deepEqual((await post(v, { billingPeriod: 'weekly' })).body, { error: 'invalid_plan_version', field: 'billingPeriod' });
  const badEnt = await post(v, { entitlements: { features: { 'gym.unknown': true, 'vendor.reports': true }, limits: { 'gym.member_messaging': 3 } } });
  assert.equal(badEnt.status, 400);
  assert.equal(badEnt.body.error, 'invalid_entitlements');
  assert.deepEqual(badEnt.body.issues.errors.map(e => e.code).sort(), ['feature_is_not_a_limit', 'feature_not_for_partner_type', 'feature_unknown']);

  // [TEST CONFIGURATION] prices and limits below are fixtures, not FitFlex prices.
  const d1 = await post(v, { priceTzs: 50_000, billingPeriod: 'monthly', trialDays: 14, graceDays: 7, entitlements: { features: { 'gym.member_management': true, 'gym.member_messaging': true }, limits: { 'gym.locations': 2, 'gym.staff_seats': 5 } } });
  assert.equal(d1.status, 201, JSON.stringify(d1.body));
  const v1 = d1.body.version;
  assert.deepEqual({ version: v1.version, status: v1.status, createdBy: v1.createdBy, approvedBy: v1.approvedBy }, { version: 1, status: 'draft', createdBy: A.maker.sub, approvedBy: null });
  const edited = await put(`/plan-versions/${v1.id}`, { priceTzs: 60_000 });
  assert.equal(edited.body.version.priceTzs, 60_000);
  assert.equal(edited.body.version.billingPeriod, 'monthly', 'fields not sent are kept');

  // Publication: asked for by one person, approved by another.
  assert.deepEqual((await post('/requests', { kind: 'plan_version_publish', payload: { versionId: v1.id } })).body, { error: 'reason_required' });
  const req = await ask('plan_version_publish', { versionId: v1.id }, { reason: 'Launch Studio Plus' });
  assert.equal(req.status, 'pending');
  assert.equal((await db('PartnerPlanVersion').where({ id: v1.id }).first()).status, 'draft', 'asking changes nothing');
  assert.deepEqual((await post('/requests', { kind: 'plan_version_publish', payload: { versionId: v1.id }, reason: 'Twice' })).body.error, 'request_already_pending');
  assert.deepEqual((await put(`/plan-versions/${v1.id}`, { priceTzs: 1 })).body, { error: 'plan_version_under_review' }, 'what the approver reads does not move');

  // The maker holds no approve scope; someone with both scopes still cannot approve their own.
  assert.equal((await decide(req.id, 'approve', A.maker)).status, 403);
  const own = await ask('plan_retire', { planId }, { claims: A.both, reason: 'Own request' });
  assert.deepEqual((await decide(own.id, 'approve', A.both)).body, { error: 'own_request' });
  assert.deepEqual((await decide(own.id, 'reject', A.both)).body, { error: 'own_request' });
  assert.ok(await db('AuditLog').where({ action: 'partner_commercial_self_decision_refused', target: own.id, actor: A.both.sub }).first(), 'the attempt is recorded');
  assert.equal((await post(`/requests/${own.id}/withdraw`, {}, A.maker)).status, 403, 'only the person who asked can withdraw');
  assert.equal((await post(`/requests/${own.id}/withdraw`, { note: 'Not needed' }, A.both)).body.request.status, 'withdrawn');
  // A super-admin is held to the same rule.
  const superOwn = await ask('plan_retire', { planId }, { claims: A.super1, reason: 'Super own' });
  assert.deepEqual((await decide(superOwn.id, 'approve', A.super1)).body, { error: 'own_request' });
  assert.deepEqual((await decide(superOwn.id, 'reject', A.super2)).body.request.status, 'rejected');
  assert.deepEqual((await decide(superOwn.id, 'approve', A.super2)).body, { error: 'request_not_pending', requestStatus: 'rejected' });
  assert.deepEqual((await decide(req.id, 'reject', A.checker, '')).body, { error: 'reason_required' }, 'a rejection says why');

  // Two approvers at the same moment: exactly one decision is made.
  const both = await Promise.all([decide(req.id, 'approve', A.checker), decide(req.id, 'approve', A.checker2)]);
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
  const done = both.find(r => r.status === 200).body.request;
  assert.equal(done.status, 'approved');
  assert.ok([A.checker.sub, A.checker2.sub].includes(done.decidedBy));
  const saved = await db('PartnerPlanVersion').where({ id: v1.id }).first();
  assert.deepEqual({ status: saved.status, approvedBy: saved.approvedBy, price: saved.priceTzs, open: saved.effectiveTo }, { status: 'approved', approvedBy: done.decidedBy, price: 60_000, open: null });
  assert.equal(await db('PartnerSubscriptionEvent').where({ requestId: req.id }).count('* as n').first().then(r => Number(r.n)), 1, 'one event, not two');

  // Approved = immutable, through the API and in the database.
  assert.deepEqual((await put(`/plan-versions/${v1.id}`, { priceTzs: 1 })).body, { error: 'plan_version_immutable' });
  await assert.rejects(db('PartnerPlanVersion').where({ id: v1.id }).update({ priceTzs: 1 }), /partner_plan_version_immutable/);
  await assert.rejects(db('PartnerPlanVersion').where({ id: v1.id }).update({ entitlements: '{}' }), /partner_plan_version_immutable/);
  await assert.rejects(db('PartnerPlanVersion').where({ id: v1.id }).update({ status: 'draft' }), /partner_plan_version_immutable/);
  await assert.rejects(db.transaction(async (trx) => {
    await trx.raw("SET LOCAL fitflex.audit_test_bypass = 'off'");
    await trx('PartnerPlanVersion').where({ id: v1.id }).del();
  }), /partner_plan_version_immutable/, 'never deleted outside test cleanup');

  // A change is a new version. Publishing it closes the old one at the same instant.
  const d2 = await post(v, { copyFromVersionId: v1.id, priceTzs: 75_000 });
  assert.equal(d2.body.version.version, 2);
  assert.deepEqual(d2.body.version.entitlements, v1.entitlements, 'copied from version 1');
  const pub2 = await ask('plan_version_publish', { versionId: d2.body.version.id }, { reason: 'Price change' });
  assert.deepEqual(pub2.warnings.find(w => w.code === 'price_change'), { code: 'price_change', from: { priceTzs: 60_000, billingPeriod: 'monthly' }, to: { priceTzs: 75_000, billingPeriod: 'monthly' } });
  assert.equal((await decide(pub2.id)).status, 200);
  const [r1, r2] = await db('PartnerPlanVersion').where({ planId }).whereIn('version', [1, 2]).orderBy('version');
  assert.equal(new Date(r1.effectiveTo).getTime(), new Date(r2.effectiveFrom).getTime(), 'no gap and no overlap');
  assert.equal(r2.effectiveTo, null);
  // Scheduled for later: the current version runs until then.
  const d3 = await post(v, { copyFromVersionId: d2.body.version.id, priceTzs: 80_000 });
  const pub3 = await approved('plan_version_publish', { versionId: d3.body.version.id }, { effectiveFrom: inDays(30), reason: 'Next month' });
  assert.equal(pub3.after.effectiveFrom, new Date(pub3.effectiveFrom).toISOString());
  const plans = await get('/plans');
  assert.equal(plans.body.plans.find(p => p.id === planId).currentVersion, 2, 'version 3 has not started');
  // Something already approved for later cannot be overtaken by an earlier start.
  const d4 = await post(v, { copyFromVersionId: d2.body.version.id, priceTzs: 70_000 });
  const pub4 = await ask('plan_version_publish', { versionId: d4.body.version.id }, { effectiveFrom: inDays(10), reason: 'Would overtake' });
  const refused = await decide(pub4.id);
  assert.deepEqual([refused.status, refused.body], [409, { error: 'later_version_exists', stillPending: true }]);
  assert.equal((await db('PartnerCommercialRequest').where({ id: pub4.id }).first()).status, 'pending', 'a refused approval leaves the request as it was');
  assert.equal((await db('PartnerPlanVersion').where({ id: d4.body.version.id }).first()).status, 'draft');
  // The database refuses an overlap whoever tries.
  await assert.rejects(db('PartnerPlanVersion').insert({ id: uid('ppv'), planId, version: 50, entitlements: '{}', status: 'approved', effectiveFrom: new Date(), approvedBy: 'x', approvedAt: new Date() }), /partner_plan_version_overlap/);

  const cmp = await get(`/plan-versions/compare?a=${v1.id}&b=${d2.body.version.id}`);
  assert.deepEqual(cmp.body.fields, [{ field: 'priceTzs', a: 60_000, b: 75_000 }]);
  assert.deepEqual(cmp.body.entitlements, []);
  P.gymPlan = { id: planId, v2: d2.body.version.id, v1: v1.id };
});

test('a planned feature can sit in a draft but cannot be published; dependencies must be met', async () => {
  const plan = await post('/plans', { partnerType: 'trainer', key: `spec_${tag()}`, name: 'Spec trainer plan' });
  made.plans.push(plan.body.plan.id);
  await approved('feature_change', { key: P.featExcluded, changes: { availability: 'planned' } }, { reason: 'Back to planned for this test' });
  const draft = await post(`/plans/${plan.body.plan.id}/versions`, { entitlements: { features: { [P.featExcluded]: true } } });
  assert.equal(draft.status, 201);
  assert.deepEqual(draft.body.issues.warnings.map(w => w.code), ['feature_not_available']);
  const pub = await post('/requests', { kind: 'plan_version_publish', payload: { versionId: draft.body.version.id }, reason: 'Too early' });
  assert.equal(pub.status, 409);
  assert.equal(pub.body.error, 'invalid_entitlements');
  const dep = await post(`/plans/${plan.body.plan.id}/versions`, { entitlements: { features: { [P.featDependent]: true } } });
  assert.deepEqual(dep.body.issues.errors.map(e => e.code), ['dependency_missing'], 'a feature needs what it depends on');
  await approved('feature_change', { key: P.featExcluded, changes: { availability: 'implemented' } }, { reason: 'Built again' });
});

test('the database keeps a usable default plan for every partner type and an append-only history', async () => {
  await assert.rejects(db('PartnerPlan').where({ id: 'pplan_trainer_free' }).update({ isDefault: false }), /partner_plan_default_required/);
  await assert.rejects(db('PartnerPlanVersion').where({ id: 'pplan_trainer_free_v2' }).update({ status: 'retired' }), /partner_plan_default_required/);
  await assert.rejects(db('PartnerPlanVersion').where({ id: 'pplan_vendor_free_v2' }).update({ effectiveTo: new Date(Date.now() + DAY) }), /partner_plan_default_required/, 'an open-ended version must remain');
  await assert.rejects(db('PartnerPlan').where({ id: 'pplan_gym_free' }).del());
  assert.deepEqual((await post('/requests', { kind: 'plan_retire', payload: { planId: 'pplan_gym_free' }, reason: 'Not allowed' })).body, { error: 'default_plan_cannot_be_retired' });
  assert.deepEqual((await post('/requests', { kind: 'plan_version_retire', payload: { versionId: 'pplan_gym_free_v2' }, reason: 'Not allowed' })).body, { error: 'default_plan_needs_a_version' });
  assert.equal((await db('PartnerPlan').where({ isDefault: true, status: 'active' })).length, 3);

  const ev = await db('PartnerSubscriptionEvent').first();
  assert.ok(ev, 'earlier approvals wrote events');
  await assert.rejects(db('PartnerSubscriptionEvent').where({ id: ev.id }).update({ reason: 'rewritten' }), /append-only/);
  await assert.rejects(db.transaction(async (trx) => {
    await trx.raw("SET LOCAL fitflex.audit_test_bypass = 'off'");
    await trx('PartnerSubscriptionEvent').where({ id: ev.id }).del();
  }), /append-only/);
  const decided = await db('PartnerCommercialRequest').where({ status: 'approved' }).whereIn('requestedBy', made.users).first();
  await assert.rejects(db('PartnerCommercialRequest').where({ id: decided.id }).update({ reason: 'changed afterwards' }), /partner_commercial_request_decided/);
  const pending = await db('PartnerCommercialRequest').where({ status: 'pending' }).whereIn('requestedBy', made.users).first();
  await assert.rejects(db('PartnerCommercialRequest').where({ id: pending.id }).update({ payload: '{}' }), /partner_commercial_request_fixed/);
  await assert.rejects(db('PartnerCommercialRequest').where({ id: pending.id }).update({ status: 'approved', decidedBy: pending.requestedBy, decidedAt: new Date() }), /partner_commercial_request_two_people_ck/);
});

// ── Complimentary and promotional subscriptions ─────────────────────────────

test('a complimentary subscription starts when approved, ends on its date without any job, and is fully recorded', async () => {
  const pro = await publishedPlan('trainer', { entitlements: { features: { 'trainer.session_bookings': true, 'trainer.plan_builder': true }, limits: { 'trainer.clients': 25 } } });
  const subject = { subjectType: 'trainer', subjectId: P.trainer1 };
  assert.deepEqual((await post('/requests', { kind: 'subscription_grant', payload: { ...subject, planVersionId: pro.versionId, source: 'self' }, reason: 'x y z' })).body, { error: 'invalid_request', field: 'source' }, 'only granted access in this phase');
  assert.deepEqual((await post('/requests', { kind: 'subscription_grant', payload: { ...subject, planVersionId: pro.versionId, source: 'promo' }, reason: 'x y z' })).body, { error: 'invalid_request', field: 'endsAt' }, 'a promotion always ends');
  assert.deepEqual((await post('/requests', { kind: 'subscription_grant', payload: { ...subject, planVersionId: pro.versionId, source: 'comp', endsAt: inDays(-1) }, reason: 'x y z' })).body, { error: 'invalid_request', field: 'endsAt' });
  assert.equal((await post('/requests', { kind: 'subscription_grant', payload: { subjectType: 'vendor', subjectId: P.trainer1, planVersionId: pro.versionId, source: 'comp' }, reason: 'x y z' })).body.error, 'subject_not_found');
  assert.equal((await post('/requests', { kind: 'subscription_grant', payload: { subjectType: 'vendor', subjectId: P.vendor1, planVersionId: pro.versionId, source: 'comp' }, reason: 'x y z' })).body.error, 'plan_for_other_partner_type');

  const ends = inDays(60);
  const req = await ask('subscription_grant', { ...subject, planVersionId: pro.versionId, source: 'comp', endsAt: ends, agreementRef: 'LOI-SPEC-001' }, { reason: 'Pilot trainer agreement' });
  assert.equal((await myPlan(P.trainer1, 'trainer')).body.plan.key, 'free', 'a request alone changes nothing');
  assert.equal(await db('PartnerBillingAccount').where(subject).first(), undefined, 'no billing account before approval');

  const done = (await decide(req.id)).body.request;
  const account = await db('PartnerBillingAccount').where(subject).first();
  assert.ok(account, 'the billing account is made by the first approved action');
  const mine = await myPlan(P.trainer1, 'trainer');
  assert.equal(mine.body.plan.key, pro.plan.key);
  assert.equal(mine.body.subscription.source, 'comp');
  assert.deepEqual(mine.body.entitlements.limits, { 'trainer.clients': 25 });
  assert.equal(mine.body.restrictionsApplied, false);
  assert.equal((await myPlan(P.trainer2, 'trainer')).body.plan.key, 'free', 'another trainer is untouched');

  // Who asked, who approved, why, from when, before and after: in the event and the audit log, written together.
  const events = await db('PartnerSubscriptionEvent').where({ requestId: req.id }).orderBy('kind');
  assert.deepEqual(events.map(e => e.kind), ['billing_account_created', 'subscription_granted']);
  const e = events[1];
  assert.deepEqual({ actor: e.actor, approver: e.approver, reason: e.reason, subject: e.subjectId, account: e.billingAccountId, before: e.before }, { actor: A.maker.sub, approver: A.checker.sub, reason: 'Pilot trainer agreement', subject: P.trainer1, account: account.id, before: null });
  assert.equal(e.after.endsAt, ends);
  assert.equal(e.after.agreementRef, 'LOI-SPEC-001');
  assert.ok(e.effectiveAt);
  const audit = await db('AuditLog').where({ action: 'partner_commercial_subscription_granted', target: done.targetId }).first();
  assert.deepEqual({ actor: audit.actor, reason: audit.reason, by: audit.after.requestedBy, approvedBy: audit.after.approvedBy }, { actor: A.checker.sub, reason: 'Pilot trainer agreement', by: A.maker.sub, approvedBy: A.checker.sub });

  // The end date is binding with no job: the day after, the partner is back on the default plan.
  const later = createPartnerPlanService({ db, now: () => new Date(Date.parse(ends) + 1000) });
  const after = await later.resolve('trainer', P.trainer1);
  assert.equal(after.plan.key, 'free');
  assert.equal(after.isDefaultPlan, true);
  assert.equal((await db('PartnerSubscription').where({ id: done.targetId }).first()).status, 'active', 'the row is not what decides: its dates are');
  const justBefore = createPartnerPlanService({ db, now: () => new Date(Date.parse(ends) - 1000) });
  assert.equal((await justBefore.resolve('trainer', P.trainer1)).plan.key, pro.plan.key);

  // One at a time; extend and cancel are requests too.
  assert.equal((await post('/requests', { kind: 'subscription_grant', payload: { ...subject, planVersionId: pro.versionId, source: 'comp', endsAt: inDays(90) }, reason: 'Second' })).body.error, 'subscription_exists');
  assert.equal((await post('/requests', { kind: 'subscription_extend', payload: { subscriptionId: done.targetId, endsAt: inDays(30) }, reason: 'Shorter' })).body.error, 'not_an_extension');
  const longer = inDays(120);
  const ext = await approved('subscription_extend', { subscriptionId: done.targetId, endsAt: longer }, { reason: 'Pilot extended' });
  assert.equal(ext.before.endsAt, ends);
  assert.equal(ext.after.endsAt, longer);
  assert.equal((await later.resolve('trainer', P.trainer1)).plan.key, pro.plan.key, 'the extension holds past the old end');
  const cancel = await approved('subscription_cancel', { subscriptionId: done.targetId }, { reason: 'Agreement ended' });
  assert.equal(cancel.after.status, 'cancelled');
  assert.equal((await myPlan(P.trainer1, 'trainer')).body.plan.key, 'free');
  assert.equal((await post('/requests', { kind: 'subscription_cancel', payload: { subscriptionId: done.targetId }, reason: 'Again' })).body.error, 'subscription_ended');
  P.trainerPlan = pro;
});

test('scheduled, lapsed and grandfathered subscriptions', async () => {
  const pro = P.trainerPlan;
  const subject = { subjectType: 'trainer', subjectId: P.trainer2 };
  const start = inDays(10);
  const sched = await approved('subscription_grant', { ...subject, planVersionId: pro.versionId, source: 'promo', startsAt: start, endsAt: inDays(20) }, { reason: 'Launch promotion' });
  assert.equal(sched.after.state, 'scheduled');
  assert.equal((await myPlan(P.trainer2, 'trainer')).body.plan.key, 'free', 'not before it starts');
  const during = createPartnerPlanService({ db, now: () => new Date(Date.parse(start) + DAY) });
  assert.equal((await during.resolve('trainer', P.trainer2)).plan.key, pro.plan.key);
  assert.equal((await post('/requests', { kind: 'subscription_grant', payload: { ...subject, planVersionId: pro.versionId, source: 'comp' }, reason: 'While one is scheduled' })).body.error, 'subscription_exists');

  // A lapsed grant does not block a new one: approving the new one closes the old row.
  await db('PartnerSubscription').where({ id: sched.targetId }).update({ currentPeriodStart: new Date(Date.now() - 20 * DAY), currentPeriodEnd: new Date(Date.now() - DAY) });
  const again = await approved('subscription_grant', { ...subject, planVersionId: pro.versionId, source: 'comp', endsAt: inDays(15) }, { reason: 'New pilot' });
  assert.equal((await db('PartnerSubscription').where({ id: sched.targetId }).first()).status, 'expired');
  assert.ok(await db('PartnerSubscriptionEvent').where({ kind: 'subscription_expired', entityId: sched.targetId }).first());
  assert.equal(again.after.state, 'in_force');

  // Grandfathering: the partner keeps a version after it is retired; nobody new can be put on it as a comp.
  const old = await publishedPlan('vendor', { entitlements: { features: { 'vendor.reports': true }, limits: { 'vendor.products': 50 } } });
  const keep = await approved('subscription_grant', { subjectType: 'vendor', subjectId: P.vendor1, planVersionId: old.versionId, source: 'comp', endsAt: inDays(200) }, { reason: 'Early vendor' });
  const retire = await ask('plan_version_retire', { versionId: old.versionId }, { reason: 'Withdrawn from sale' });
  assert.deepEqual(retire.warnings, [{ code: 'subscribers_keep_this_version', count: 1 }]);
  assert.equal((await decide(retire.id)).status, 200);
  const stays = await myPlan(P.vendor1, 'vendor');
  assert.equal(stays.body.plan.key, old.plan.key, 'retiring a version moves nobody');
  assert.deepEqual(stays.body.entitlements.limits, { 'vendor.products': 50 });
  assert.equal((await get('/plans')).body.plans.find(p => p.id === old.plan.id).currentVersion, null, 'no longer offered');
  assert.ok(!(await api('GET', '/partner/plans', claimsOf(P.vendor1, 'vendor'))).body.plans.some(p => p.key === old.plan.key));
  const v2 = await user('vendor');
  assert.equal((await post('/requests', { kind: 'subscription_grant', payload: { subjectType: 'vendor', subjectId: v2, planVersionId: old.versionId, source: 'comp', endsAt: inDays(5) }, reason: 'On retired' })).body.error, 'plan_version_not_approved');
  assert.equal((await post('/requests', { kind: 'subscription_grant', payload: { subjectType: 'vendor', subjectId: v2, planVersionId: old.versionId, source: 'grandfathered', endsAt: inDays(5) }, reason: 'Recorded commitment' })).status, 201);
  void keep;
});

// ── Cohorts, arrangements and their order ───────────────────────────────────

test('cohorts and arrangements: approved membership, highest plan wins, grants add, exemptions are recorded, order is deterministic', async () => {
  const low = await publishedPlan('trainer', { rank: 15, entitlements: { features: { 'trainer.session_bookings': true }, limits: { 'trainer.clients': 10 } } });
  const high = await publishedPlan('trainer', { rank: 40, entitlements: { features: { 'trainer.session_bookings': true, 'trainer.plan_builder': true }, limits: { 'trainer.clients': 40 } } });
  const mk = async (body) => { const r = await post('/cohorts', body); assert.equal(r.status, 201, JSON.stringify(r.body)); made.cohorts.push(r.body.cohort.id); return r.body.cohort; };
  const founding = await mk({ key: `founding_${tag()}`, name: 'Founding trainers (spec)', kind: 'founding', partnerTypes: ['trainer'], protected: true, priority: 50 });
  const pilot = await mk({ key: `pilot_${tag()}`, name: 'Pilot trainers (spec)', kind: 'pilot', partnerTypes: ['trainer'], priority: 10 });
  assert.deepEqual((await post('/cohorts', { key: founding.key, name: 'Again', partnerTypes: ['trainer'] })).body, { error: 'cohort_key_taken' });
  assert.deepEqual((await post('/cohorts', { key: `k_${tag()}`, name: 'x', kind: 'vip', partnerTypes: ['trainer'] })).body, { error: 'invalid_cohort', field: 'kind' });
  assert.deepEqual((await put(`/cohorts/${founding.id}`, { protected: false })).body, { error: 'invalid_cohort', field: 'protected' }, 'a protected cohort stays protected');
  assert.deepEqual((await put(`/cohorts/${founding.id}`, { priority: 60 })).body, { error: 'reason_required' });

  const subject = { subjectType: 'trainer', subjectId: P.trainer3 };
  assert.equal((await post('/requests', { kind: 'cohort_member_add', payload: { cohortId: founding.id, subjectType: 'vendor', subjectId: P.vendor1 }, reason: 'Wrong kind' })).body.error, 'cohort_for_other_partner_type');
  const noRecord = await ask('cohort_member_add', { cohortId: founding.id, ...subject }, { reason: 'Founding partner' });
  assert.deepEqual(noRecord.warnings, [{ code: 'no_supporting_record' }], 'nobody is called a founding partner without a record');
  assert.equal((await decide(noRecord.id, 'reject', A.checker, 'No signed offer on file')).body.request.status, 'rejected');
  assert.equal((await sim('trainer', P.trainer3)).body.cohorts.length, 0, 'a rejected request adds nobody');
  await approved('cohort_member_add', { cohortId: founding.id, ...subject, evidenceRef: 'FPO-SPEC-007' }, { reason: 'Signed founding offer' });
  await approved('cohort_member_add', { cohortId: pilot.id, ...subject }, { reason: 'Pilot group' });
  assert.equal((await post('/requests', { kind: 'cohort_member_add', payload: { cohortId: pilot.id, ...subject }, reason: 'Twice' })).body.error, 'already_a_member');

  // Cohort plan grants: two apply; the higher-ranked plan wins and the clash is shown.
  const arr = (payload, reason = 'Spec arrangement') => approved('arrangement_create', { startsAt: new Date().toISOString(), title: 'Spec', ...payload }, { reason });
  await arr({ scope: 'cohort', cohortId: pilot.id, kind: 'plan_grant', terms: { planVersionId: low.versionId }, title: 'Pilot plan', endsAt: inDays(90) });
  let s = (await sim('trainer', P.trainer3)).body;
  assert.equal(s.plan.key, low.plan.key);
  assert.deepEqual(s.plan.source.source, 'arrangement');
  const foundingGrant = await arr({ scope: 'cohort', cohortId: founding.id, kind: 'plan_grant', terms: { planVersionId: high.versionId }, title: 'Founding plan', agreementRef: 'FPO-SPEC-007', protected: true });
  s = (await sim('trainer', P.trainer3)).body;
  assert.equal(s.plan.key, high.plan.key, 'the more generous commitment wins');
  assert.equal(s.conflicts[0].code, 'several_plans_apply');
  assert.equal(s.conflicts[0].chosen.id, foundingGrant.targetId);
  assert.equal((await myPlan(P.trainer3, 'trainer')).body.plan.key, high.plan.key, 'the partner route agrees with the simulator');
  // A lesser complimentary subscription does not undercut the cohort commitment.
  const lesser = await approved('subscription_grant', { ...subject, planVersionId: low.versionId, source: 'comp', endsAt: inDays(30) }, { reason: 'Lesser grant' });
  s = (await sim('trainer', P.trainer3)).body;
  assert.equal(s.plan.key, high.plan.key);
  assert.equal(s.subscriptions[0].state, 'in_force');
  await approved('subscription_cancel', { subscriptionId: lesser.targetId }, { reason: 'Tidy up' });

  // Feature grants add to the plan; a limit takes the larger value; exemptions are recorded for later billing.
  assert.equal((await post('/requests', { kind: 'arrangement_create', payload: { scope: 'account', ...subject, kind: 'feature_grant', title: 'x', startsAt: new Date().toISOString(), terms: { features: { 'vendor.reports': true } } }, reason: 'Wrong type' })).body.error, 'invalid_terms');
  assert.equal((await post('/requests', { kind: 'arrangement_create', payload: { scope: 'account', ...subject, kind: 'discount', title: 'x', startsAt: new Date().toISOString(), terms: { percent: 150 } }, reason: 'Too much' })).body.field, 'percent');
  assert.equal((await post('/requests', { kind: 'arrangement_create', payload: { scope: 'account', ...subject, kind: 'fee_exemption', title: 'x', terms: {} }, reason: 'No start' })).body.field, 'startsAt');
  await arr({ scope: 'account', ...subject, kind: 'feature_grant', terms: { features: { [P.featExcluded]: true }, limits: { 'trainer.clients': 100 } }, title: 'Special access', protected: true, agreementRef: 'MOU-SPEC-3' });
  await arr({ scope: 'cohort', cohortId: pilot.id, kind: 'feature_grant', terms: { limits: { 'trainer.clients': 60 } }, title: 'Pilot capacity' });
  const exempt = await arr({ scope: 'cohort', cohortId: founding.id, kind: 'fee_exemption', terms: { charges: ['plan'] }, title: 'No plan fees', startBasis: 'registration', startsAt: null, durationDays: 365, agreementRef: 'FPO-SPEC-007', protected: true });
  s = (await sim('trainer', P.trainer3)).body;
  assert.equal(feature(s, 'trainer.clients').value, 100, 'the larger of the plan (40) and the grants (60, 100)');
  assert.equal(feature(s, 'trainer.clients').source.source, 'arrangement');
  assert.equal(feature(s, P.featExcluded).value, true);
  assert.equal(feature(s, 'trainer.plan_builder').source.via, 'listed');
  assert.equal(feature(s, 'trainer.promotions').value, false, 'not in this plan: a plan without "*" grants only what it lists');
  assert.equal(s.commercialTerms.length, 1);
  assert.deepEqual({ kind: s.commercialTerms[0].kind, terms: s.commercialTerms[0].terms, protected: s.commercialTerms[0].protected }, { kind: 'fee_exemption', terms: { charges: ['plan'] }, protected: true });
  // A period relative to onboarding runs from the partner's own start date.
  const onboarded = (await db('User').where({ id: P.trainer3 }).first('createdAt')).createdAt;
  assert.equal(s.commercialTerms[0].startsAt, new Date(onboarded).toISOString());
  assert.equal(Date.parse(s.commercialTerms[0].endsAt) - Date.parse(s.commercialTerms[0].startsAt), 365 * DAY);
  assert.equal(s.charging, false);
  assert.equal(s.restrictionsApplied, false);

  // Relative to commercial launch: waits until a launch date is approved.
  const launchArr = await arr({ scope: 'account', ...subject, kind: 'discount', terms: { percent: 50, charges: ['plan'] }, title: 'Half price after launch', startBasis: 'commercial_launch', startsAt: null, durationDays: 180 });
  s = (await sim('trainer', P.trainer3)).body;
  assert.equal(s.arrangements.find(a => a.id === launchArr.targetId).state, 'waiting');
  assert.equal(s.commercialTerms.length, 1);
  await approved('launch_date_set', { date: new Date(Date.now() - DAY).toISOString() }, { reason: 'Spec launch date' });
  s = (await sim('trainer', P.trainer3)).body;
  assert.equal(s.arrangements.find(a => a.id === launchArr.targetId).state, 'in_force');
  assert.equal(s.commercialTerms.length, 2);
  await approved('launch_date_set', { date: null }, { reason: 'Spec reset' });

  // Leaving a cohort ends what the cohort gave; ending an arrangement ends that arrangement.
  const membership = s.cohorts.find(c => c.key === founding.key);
  assert.deepEqual((await post('/requests', { kind: 'cohort_member_remove', payload: { memberId: membership.id }, reason: 'No paper' })).body, { error: 'supporting_document_required', cohort: founding.key }, 'leaving a protected cohort needs the document that allows it');
  const leave = await ask('cohort_member_remove', { memberId: membership.id, documentRef: 'FPO-SPEC-007-EXIT' }, { reason: 'Spec removal' });
  assert.deepEqual(leave.warnings, [{ code: 'leaves_protected_cohort', cohort: founding.key, documentRef: 'FPO-SPEC-007-EXIT' }], 'the approver is told a commitment is being taken away, and on what paper');
  assert.equal((await decide(leave.id)).status, 200);
  s = (await sim('trainer', P.trainer3)).body;
  assert.equal(s.plan.key, low.plan.key, 'only the pilot cohort plan is left');
  assert.equal(s.conflicts.length, 0);
  assert.equal(s.cohorts.find(c => c.key === founding.key).state, 'ended', 'membership history is kept');
  const noPaper = await post('/requests', { kind: 'arrangement_end', payload: { arrangementId: exempt.targetId, endsAt: inDays(30) }, reason: 'No paper' });
  assert.deepEqual([noPaper.status, noPaper.body.error, noPaper.body.arrangementTitle], [409, 'supporting_document_required', 'No plan fees']);
  assert.deepEqual((await post('/requests', { kind: 'arrangement_end', payload: { arrangementId: exempt.targetId, documentRef: 'FPO-SPEC-007-A1' }, reason: 'No date' })).body, { error: 'invalid_request', field: 'endsAt' });
  const endReq = await ask('arrangement_end', { arrangementId: exempt.targetId, endsAt: inDays(30), documentRef: 'FPO-SPEC-007-A1' }, { reason: 'Spec end' });
  assert.deepEqual(endReq.warnings.map(w => w.code), ['ends_protected_commitment', 'affected_partners']);
  assert.equal(endReq.warnings[0].documentRef, 'FPO-SPEC-007-A1');
  const cohortView = await get(`/cohorts/${founding.id}`);
  assert.equal(cohortView.body.members.length, 1);
  assert.equal(cohortView.body.members[0].state, 'ended');
  assert.equal(cohortView.body.arrangements.length, 2);
  assert.ok((await get('/arrangements?scope=cohort')).body.items.some(a => a.id === exempt.targetId && a.cohortKey === founding.key));
  P.cohortSubject = subject; P.pilot = pilot; P.low = low; P.high = high;
});

test('the order between sources is fixed: same inputs, same answer', () => {
  const plan = (key, rank) => ({ plan: { key, rank, partnerType: 'trainer' }, version: { id: `v_${key}`, entitlements: { features: {}, limits: {} } } });
  const now = new Date('2026-12-01T00:00:00Z');
  const win = { startsAt: new Date('2026-11-01T00:00:00Z'), endsAt: null, waitingFor: null };
  const arrangement = (id, scope, p, extra = {}) => ({ row: { id, scope, kind: 'plan_grant', status: 'approved', approvedAt: extra.approvedAt ?? '2026-11-02T00:00:00Z', cohortId: extra.cohort ? `c_${id}` : null }, window: win, cohort: extra.cohort ?? null, ...p });
  const run = (arrangements, subscription = null) => resolveCommercial({ partnerType: 'trainer', defaultPlan: plan('free', 0), subscription, arrangements, registry: [], now });
  const sub = p => ({ row: { id: 'sub', status: 'active', source: 'comp' }, ...p });
  assert.equal(run([]).plan.key, 'free');
  assert.equal(run([arrangement('a', 'cohort', plan('x', 10), { cohort: { priority: 1 } })], sub(plan('y', 20))).plan.key, 'y', 'higher rank');
  assert.equal(run([arrangement('a', 'cohort', plan('x', 30), { cohort: { priority: 1 } })], sub(plan('y', 20))).plan.key, 'x', 'higher rank, whatever the source');
  assert.equal(run([arrangement('a', 'account', plan('x', 20))], sub(plan('y', 20))).planSource.source, 'subscription', 'same rank: own subscription first');
  assert.equal(run([arrangement('c', 'cohort', plan('x', 20), { cohort: { priority: 9 } }), arrangement('a', 'account', plan('z', 20))]).plan.key, 'z', 'then an account arrangement');
  const two = [arrangement('c1', 'cohort', plan('x', 20), { cohort: { priority: 1 } }), arrangement('c2', 'cohort', plan('z', 20), { cohort: { priority: 5 } })];
  assert.equal(run(two).plan.key, 'z', 'then cohort priority');
  assert.equal(run([...two].reverse()).plan.key, 'z', 'the order they are read in does not matter');
  const sameP = [arrangement('b', 'cohort', plan('x', 20), { cohort: { priority: 5 }, approvedAt: '2026-11-05T00:00:00Z' }), arrangement('a', 'cohort', plan('z', 20), { cohort: { priority: 5 }, approvedAt: '2026-11-03T00:00:00Z' })];
  assert.equal(run(sameP).plan.key, 'z', 'then the earlier approval');
  assert.equal(run(sameP).conflicts[0].code, 'several_plans_apply');

  assert.equal(subscriptionApplies({ status: 'active', source: 'comp', currentPeriodEnd: '2026-11-30T00:00:00Z' }, now), false);
  assert.equal(subscriptionApplies({ status: 'active', source: 'promo', currentPeriodStart: '2026-12-05T00:00:00Z' }, now), false);
  assert.equal(subscriptionApplies({ status: 'cancelled', source: 'comp' }, now), false);
  assert.equal(subscriptionApplies({ status: 'active', source: 'comp', currentPeriodEnd: '2026-12-02T00:00:00Z' }, now), true);
  const w = arrangementWindow({ startBasis: 'onboarding', startOffsetDays: 30, durationDays: 90, endsAt: '2027-01-15T00:00:00Z' }, { onboardedAt: '2026-10-01T00:00:00Z' });
  assert.deepEqual([w.startsAt.toISOString(), w.endsAt.toISOString()], ['2026-10-31T00:00:00.000Z', '2027-01-15T00:00:00.000Z'], 'the earlier of the fixed end and the duration');
  assert.equal(arrangementWindow({ startBasis: 'commercial_launch', durationDays: 30 }, {}).waitingFor, 'commercial_launch_date');
  assert.deepEqual(normaliseArrangementTerms('fee_exemption', {}), { terms: { charges: ['plan', 'addon', 'usage', 'one_time'] } });
  assert.equal(normaliseArrangementTerms('feature_grant', { features: { 'a.b': false } }).error, 'invalid_terms', 'a grant only grants');
  assert.equal(REQUEST_KINDS.length, 20);
});

// ── Overrides ───────────────────────────────────────────────────────────────

test('overrides: asked for, approved by someone else, scheduled, expiring by date, revoked; conflicts refused and flagged', async () => {
  const subject = P.cohortSubject;
  const bad = (payload, extra = {}) => post('/requests', { kind: 'override_grant', payload: { ...subject, ...payload }, reason: 'Spec override', ...extra });
  assert.deepEqual((await bad({ key: 'limit:trainer.clients', value: 5 }, { reason: '' })).body, { error: 'reason_required' });
  assert.deepEqual((await bad({ key: 'Trainer Clients', value: 5 })).body, { error: 'invalid_request', field: 'key' });
  assert.deepEqual((await bad({ key: 'feature:trainer.clients', value: true })).body, { error: 'invalid_request', field: 'key' }, 'a limit is not switched on and off');
  assert.deepEqual((await bad({ key: 'limit:trainer.clients', value: 'many' })).body, { error: 'invalid_request', field: 'value' });
  assert.equal((await bad({ key: 'feature:vendor.reports', value: true })).body.error, 'feature_unknown');

  // A protected commitment (the "Special access" grant: 100 clients) is not undone by an override.
  let s0 = (await sim('trainer', P.trainer3)).body;
  const special = s0.arrangements.find(a => a.title === 'Special access');
  const blocked = await bad({ key: 'limit:trainer.clients', value: 3, expiresAt: inDays(30) });
  assert.equal(blocked.status, 409);
  assert.deepEqual(blocked.body, { error: 'protected_commitment', key: 'trainer.clients', committed: 100, requested: 3, arrangementId: special.id, arrangementTitle: 'Special access' }, 'refused, and it says what was promised and where');
  assert.equal((await bad({ key: `feature:${P.featExcluded}`, value: false })).body.error, 'protected_commitment');
  assert.equal((await bad({ key: 'limit:trainer.clients', value: 100 })).status, 201, 'the promised value itself is not a reduction');
  await db('PartnerCommercialRequest').where({ kind: 'override_grant', subjectId: P.trainer3, status: 'pending' }).update({ status: 'withdrawn' });
  // Changing the promise is its own request: a document, an effective date, a second person.
  const amend = (payload, extra = {}) => post('/requests', { kind: 'arrangement_amend', payload: { arrangementId: special.id, ...payload }, reason: 'Agreed new terms', effectiveFrom: new Date().toISOString(), ...extra });
  const terms = { features: { [P.featExcluded]: true }, limits: { 'trainer.clients': 20 } };
  assert.equal((await amend({ terms })).body.error, 'supporting_document_required');
  assert.deepEqual((await amend({ terms, documentRef: 'MOU-SPEC-3-A1' }, { effectiveFrom: undefined })).body, { error: 'invalid_request', field: 'effectiveFrom' });
  assert.equal((await amend({ documentRef: 'MOU-SPEC-3-A1', terms: special.terms })).body.error, 'nothing_to_change');
  const amendReq = await amend({ terms, documentRef: 'MOU-SPEC-3-A1' });
  assert.equal(amendReq.status, 201, JSON.stringify(amendReq.body));
  assert.deepEqual(amendReq.body.request.warnings.map(w => w.code), ['amends_protected_commitment', 'affected_partners']);
  assert.equal((await decide(amendReq.body.request.id, 'approve', A.maker)).status, 403);
  const amendDecision = await decide(amendReq.body.request.id);
  assert.equal(amendDecision.status, 200, JSON.stringify(amendDecision.body));
  const amended = amendDecision.body.request;
  assert.deepEqual([amended.before.terms.limits['trainer.clients'], amended.after.terms.limits['trainer.clients'], amended.after.supersedesId, amended.after.documentRef, amended.after.protected], [100, 20, special.id, 'MOU-SPEC-3-A1', true]);
  s0 = (await sim('trainer', P.trainer3)).body;
  assert.equal(s0.arrangements.find(a => a.id === special.id).state, 'ended', 'the earlier terms are kept as history');
  assert.equal(feature(s0, 'trainer.clients').value, 60, 'now the pilot cohort grant (60) is the largest; 20 is what is promised');
  assert.equal((await bad({ key: 'limit:trainer.clients', value: 3 })).body.committed, 20, 'still nothing below the amended promise');

  const req = await ask('override_grant', { ...subject, key: 'limit:trainer.clients', value: 25, expiresAt: inDays(30) }, { reason: 'Temporary cap after a complaint' });
  assert.deepEqual(req.warnings.map(w => w.code), ['reduces_current_access'], 'above the promise, below what they have: the approver is told');
  assert.equal(feature((await sim('trainer', P.trainer3)).body, 'trainer.clients').value, 60, 'not applied before approval');
  const done = (await decide(req.id)).body.request;
  let s = (await sim('trainer', P.trainer3)).body;
  assert.equal(feature(s, 'trainer.clients').value, 25);
  assert.deepEqual(feature(s, 'trainer.clients').source, { source: 'override', id: done.targetId });
  assert.equal(s.conflicts.some(c => c.code === 'override_below_protected_commitment'), false);
  assert.equal(s.overrides.find(o => o.id === done.targetId).state, 'in_force');
  assert.equal((await myPlan(P.trainer3, 'trainer')).body.entitlements.limits['trainer.clients'], 25);
  assert.equal((await bad({ key: 'limit:trainer.clients', value: 30 })).body.error, 'override_conflict', 'one answer per key at a time');

  const past = createPartnerPlanService({ db, now: () => new Date(Date.now() + 31 * DAY) });
  assert.equal((await past.resolve('trainer', P.trainer3)).features.find(f => f.key === 'trainer.clients').value, 60, 'an expired override is not applied');
  const sched = await approved('override_grant', { ...subject, key: 'feature:trainer.session_bookings', value: false, startsAt: inDays(5), expiresAt: inDays(8) }, { reason: 'Planned pause' });
  s = (await sim('trainer', P.trainer3)).body;
  assert.equal(s.overrides.find(o => o.id === sched.targetId).state, 'scheduled');
  assert.equal(feature(s, 'trainer.session_bookings').value, true);
  assert.equal(feature((await sim('trainer', P.trainer3, `?at=${encodeURIComponent(inDays(6))}`)).body, 'trainer.session_bookings').value, false, 'the simulator can look at another day');

  const revoke = await approved('override_revoke', { overrideId: done.targetId }, { reason: 'Complaint resolved' });
  assert.equal(revoke.after.state, 'revoked');
  assert.equal(revoke.after.revokedBy, A.checker.sub);
  s = (await sim('trainer', P.trainer3)).body;
  assert.equal(feature(s, 'trainer.clients').value, 60, 'a revoked override is not applied');
  assert.equal(s.overrides.find(o => o.id === done.targetId).state, 'revoked', 'and stays in the history');
  assert.equal((await post('/requests', { kind: 'override_revoke', payload: { overrideId: done.targetId }, reason: 'Again' })).body.error, 'override_revoked');
  assert.ok((await get('/overrides?state=revoked')).body.items.some(o => o.id === done.targetId));
  assert.deepEqual((await myPlan(P.trainer1, 'trainer')).body.entitlements, DEFAULTS.trainer, 'another trainer never saw it');
});

// ── Simulator ───────────────────────────────────────────────────────────────

test('simulator: explains every entitlement, previews a draft without changing anything, and keeps new features out of the wildcard', async () => {
  const fresh = await user('trainer');
  let s = await sim('trainer', fresh);
  assert.equal(s.status, 200);
  assert.deepEqual({ plan: s.body.plan.key, source: s.body.plan.source.source, account: s.body.billingAccountId, charging: s.body.charging, enforcement: s.body.enforcement, restricted: s.body.restrictionsApplied },
    { plan: 'free', source: 'default_plan', account: null, charging: false, enforcement: 'off', restricted: false });
  // The wildcard covers what partners could already do…
  const seeded = s.body.features.filter(f => !made.features.includes(f.key) && f.availability === 'implemented');
  assert.ok(seeded.length >= 5);
  assert.ok(seeded.every(f => f.type === 'boolean' ? f.value === true : f.unlimited === true), 'everything a trainer can do today');
  assert.ok(seeded.every(f => f.source.via === 'listed'), 'named in the default plan, not covered by "everything"');
  // What does not exist yet is granted to nobody.
  const planned = s.body.features.filter(f => !made.features.includes(f.key) && f.availability === 'planned');
  assert.ok(planned.length >= 3 && planned.every(f => f.value === false || f.value === 0));
  // …and not a feature registered since: it must be named to be granted.
  assert.deepEqual({ value: feature(s.body, P.featDependent).value, source: feature(s.body, P.featDependent).source.source }, { value: false, source: 'not_included' });
  assert.ok(s.body.features.every(f => !f.key.startsWith('gym.') && !f.key.startsWith('vendor.')), 'only this partner type\'s features');

  // Preview a draft: the page shows it, the partner is untouched, nothing is written.
  const plan = await post('/plans', { partnerType: 'trainer', key: `preview_${tag()}`, name: 'Preview plan' });
  made.plans.push(plan.body.plan.id);
  const draft = await post(`/plans/${plan.body.plan.id}/versions`, { entitlements: { features: { 'trainer.plan_builder': true }, limits: { 'trainer.clients': 7 } } });
  const counts = async () => Object.fromEntries(await Promise.all(['PartnerBillingAccount', 'PartnerSubscription', 'PartnerSubscriptionEvent', 'PartnerCommercialRequest', 'AuditLog'].map(async t => [t, Number((await db(t).count('* as n').first()).n)])));
  const before = await counts();
  const p = await sim('trainer', fresh, `?previewVersionId=${draft.body.version.id}`);
  assert.deepEqual(p.body.preview, { planKey: plan.body.plan.key, version: 1, versionId: draft.body.version.id });
  assert.equal(p.body.plan.key, 'free', 'the partner\'s real plan is still named');
  assert.deepEqual({ v: feature(p.body, 'trainer.clients').value, s: feature(p.body, 'trainer.clients').source.source }, { v: 7, s: 'preview' });
  assert.equal(feature(p.body, 'trainer.session_bookings').value, false);
  assert.deepEqual(await counts(), before, 'a preview writes nothing');
  assert.deepEqual((await myPlan(fresh, 'trainer')).body.entitlements, DEFAULTS.trainer);
  assert.equal((await sim('trainer', fresh, '?previewVersionId=ppv_nope')).body.error, 'preview_version_not_found');
  assert.equal((await sim('trainer', fresh, `?previewVersionId=${P.gymPlan.v2}`)).body.error, 'preview_version_not_found', 'a gym plan is not previewed on a trainer');
  assert.equal((await sim('trainer', fresh, '?at=yesterday-ish')).body.field, 'at');

  assert.equal((await sim('trainer', 'usr_never_existed')).status, 404);
  assert.equal((await sim('vendor', fresh)).status, 404, 'a trainer is not a vendor');
  assert.equal((await sim('organizer', fresh)).status, 404);

  const found = await get(`/partners?q=${encodeURIComponent('PC trainer')}&partnerType=trainer`);
  assert.equal(found.status, 200);
  const row = found.body.items.find(i => i.subjectId === P.trainer3);
  assert.deepEqual({ type: row.subjectType, plan: row.plan.key, cohorts: row.cohorts }, { type: 'trainer', plan: P.low.plan.key, cohorts: [P.pilot.key] });
  assert.ok(!found.body.items.some(i => i.subjectType !== 'trainer'));
  assert.ok(!(await get('/partners?q=PC%20member')).body.items.length, 'members are not partners');
  assert.equal((await get('/partners?partnerType=organizer')).body.field, 'partnerType');
});

// ── Gyms: billing owner and staff context ───────────────────────────────────

test('a gym\'s billing owner is designated separately from its payout owner, with history, and nothing moves by itself', async () => {
  const shared = await gym('PC Shared Gym');
  const older = await user('gym_operator', { gymIds: [shared], createdAt: new Date('2026-01-01T00:00:00Z') });
  const newer = await user('gym_operator', { gymIds: [shared], createdAt: new Date('2026-06-01T00:00:00Z') });
  const outsider = await user('gym_operator', { gymIds: [] });
  const staff = await user('gym_staff', { gymIds: [shared], aclPermissions: ['checkins'] });
  await db('Gym').where({ id: shared }).update({ payoutOwnerId: older });
  const pro = await publishedPlan('gym', { entitlements: { features: { 'gym.member_management': true }, limits: { 'gym.locations': 3 } } });
  // A grant `older` has held since before explicit designation existed (P6.1): created here under a temporary designation,
  // which is then removed so the gym starts with no designation history. P7.0 §2 refuses a NEW grant to an undesignated
  // owner (tested in "P7.0 final integration §2"); a grant that already exists is kept, which is what this test is about.
  const legacy = { id: uid('pgbo'), gymId: shared, ownerUserId: older, startsAt: new Date(Date.now() - 60_000), reason: 'Spec: pre-P6.1 grant', requestId: null, requestedBy: A.maker.sub, approvedBy: A.checker.sub };
  await db('PartnerGymBillingOwner').insert(legacy);
  const olderSub = await approved('subscription_grant', { subjectType: 'gym_owner', subjectId: older, planVersionId: pro.versionId, source: 'comp', endsAt: inDays(100) }, { reason: 'Owner agreement' });
  await db('PartnerGymBillingOwner').where({ id: legacy.id }).del();

  let view = await get(`/gyms/${shared}/billing-owner`);
  assert.deepEqual({ owner: view.body.billingOwnerId, basis: view.body.basis, payout: view.body.payoutOwnerId, owners: view.body.owners.map(o => o.id).sort(), history: view.body.history.length },
    { owner: older, basis: 'payout_owner', payout: older, owners: [newer, older].sort(), history: 0 });
  assert.equal((await myPlan(staff, 'gym_staff')).body.plan.key, pro.plan.key);

  assert.deepEqual((await post('/requests', { kind: 'billing_owner_set', payload: { gymId: shared, ownerUserId: outsider }, reason: 'Not an owner' })).body, { error: 'not_an_owner_of_gym' });
  assert.equal((await post('/requests', { kind: 'billing_owner_set', payload: { gymId: 'gym_nope', ownerUserId: newer }, reason: 'No gym' })).body.error, 'gym_not_found');
  // The owner billed until now holds granted access: someone must have looked at it before the gym's billing moves.
  const unreviewed = await post('/requests', { kind: 'billing_owner_set', payload: { gymId: shared, ownerUserId: newer }, reason: 'Partners agreed in writing' });
  assert.deepEqual([unreviewed.status, unreviewed.body.error, unreviewed.body.commitments.map(c => c.kind)], [409, 'commitments_need_review', ['subscription']]);
  const req = await ask('billing_owner_set', { gymId: shared, ownerUserId: newer, commitmentsReviewed: true }, { reason: 'Partners agreed in writing' });
  assert.deepEqual(req.warnings.map(w => w.code), ['subscriptions_do_not_move', 'differs_from_payout_owner', 'previous_owner_keeps_commitments']);
  assert.equal((await myPlan(staff, 'gym_staff')).body.plan.key, pro.plan.key, 'not before approval');
  assert.equal((await decide(req.id)).status, 200);

  view = await get(`/gyms/${shared}/billing-owner`);
  assert.deepEqual({ owner: view.body.billingOwnerId, basis: view.body.basis, payout: view.body.payoutOwnerId }, { owner: newer, basis: 'designated', payout: older });
  assert.equal((await db('Gym').where({ id: shared }).first('payoutOwnerId')).payoutOwnerId, older, 'the payout owner is never touched');
  // Staff now inherit the new billing owner's plan; the previous owner keeps their own subscription.
  assert.equal((await myPlan(staff, 'gym_staff')).body.plan.key, 'free');
  assert.equal((await myPlan(older, 'gym_operator')).body.plan.key, pro.plan.key, 'the subscription stayed with the owner it was given to');
  assert.equal((await db('PartnerSubscription').where({ id: olderSub.targetId }).first()).status, 'active');
  // A change of payout owner changes nothing about billing.
  await db('Gym').where({ id: shared }).update({ payoutOwnerId: null });
  assert.equal((await get(`/gyms/${shared}/billing-owner`)).body.billingOwnerId, newer);
  assert.equal((await post('/requests', { kind: 'billing_owner_set', payload: { gymId: shared, ownerUserId: newer }, reason: 'Same again' })).body.error, 'already_billing_owner');

  // A transfer back: the earlier designation is closed, not erased.
  await approved('billing_owner_set', { gymId: shared, ownerUserId: older }, { reason: 'Agreed to move back' });
  view = await get(`/gyms/${shared}/billing-owner`);
  assert.equal(view.body.billingOwnerId, older);
  assert.equal(view.body.history.length, 2);
  assert.deepEqual(view.body.history.map(h => [h.ownerUserId, h.endsAt === null]), [[older, true], [newer, false]]);
  assert.ok(view.body.history.every(h => h.requestedBy === A.maker.sub && h.approvedBy === A.checker.sub && h.reason));
  // A designated owner who leaves the gym no longer counts; the fallback answers.
  await db('User').where({ id: older }).update({ gymIds: [] });
  assert.deepEqual({ o: (await get(`/gyms/${shared}/billing-owner`)).body.billingOwnerId, b: (await get(`/gyms/${shared}/billing-owner`)).body.basis }, { o: newer, b: 'oldest_owner' });
  const ownerSim = await sim('gym_owner', newer);
  assert.deepEqual(ownerSim.body.gyms.map(g => ({ id: g.gymId, mine: g.billedToThisOwner })), [{ id: shared, mine: true }]);
});

test('gym staff at gyms billed to different owners must name the gym; nothing is picked for them', async () => {
  const g1 = await gym('PC Multi One');
  const g2 = await gym('PC Multi Two');
  const g3 = await gym('PC Multi Three');
  const o1 = await user('gym_operator', { gymIds: [g1, g3] });
  const o2 = await user('gym_operator', { gymIds: [g2] });
  const pro = await publishedPlan('gym', { entitlements: { features: { 'gym.member_management': true }, limits: { 'gym.locations': 9 } } });
  await approved('billing_owner_set', { gymId: g2, ownerUserId: o2 }, { reason: 'Sole owner of gym two' }); // P7.0 §2: a grant needs a designated owner
  await approved('subscription_grant', { subjectType: 'gym_owner', subjectId: o2, planVersionId: pro.versionId, source: 'comp', endsAt: inDays(50) }, { reason: 'Owner two' });
  const staffBoth = await user('gym_staff', { gymIds: [g1, g2], aclPermissions: ['checkins'] });
  const staffSame = await user('gym_staff', { gymIds: [g1, g3], aclPermissions: ['checkins'] });

  const noContext = await myPlan(staffBoth, 'gym_staff');
  assert.equal(noContext.status, 409);
  assert.deepEqual(noContext.body, { error: 'gym_context_required', gymIds: [g1, g2].sort() });
  assert.equal((await myPlan(staffBoth, 'gym_staff', `?gymId=${g1}`)).body.plan.key, 'free');
  const atTwo = await myPlan(staffBoth, 'gym_staff', `?gymId=${g2}`);
  assert.equal(atTwo.body.plan.key, pro.plan.key);
  assert.deepEqual(atTwo.body.billingSubject, { type: 'gym_owner', self: false, gymId: g2 });
  assert.deepEqual((await myPlan(staffBoth, 'gym_staff', `?gymId=${g3}`)).body, { error: 'not_found' }, 'a gym of the same owner that is not theirs');
  assert.deepEqual((await myPlan(staffBoth, 'gym_staff', `?gymId=${P.gymB}`)).body, { error: 'not_found' });
  // Several gyms, one owner: no question to ask.
  const same = await myPlan(staffSame, 'gym_staff');
  assert.equal(same.status, 200);
  assert.deepEqual(same.body.billingSubject, { type: 'gym_owner', self: false });
  // The plan gives staff nothing their ACL does not: admin routes stay closed.
  assert.equal((await api('GET', `${B}/overview`, claimsOf(staffBoth, 'gym_staff', { aclPermissions: ['checkins'] }))).status, 403);
  const svc = createPartnerPlanService({ db });
  assert.deepEqual(await svc.entitlementsFor({ sub: staffBoth, userType: 'gym_staff' }), { error: 'gym_context_required', status: 409, gymIds: [g1, g2].sort() }, 'future guards get the same refusal, never a guess');
});

test('changing a partner type\'s default plan is an approved request, and a usable default always remains', async () => {
  const next = await publishedPlan('vendor', { rank: 1, entitlements: { features: { 'vendor.reports': true, 'vendor.storefront': true }, limits: { 'vendor.products': -1, 'vendor.staff_seats': -1 } } });
  const shell = await post('/plans', { partnerType: 'vendor', key: `spec_${tag()}`, name: 'No version yet' });
  made.plans.push(shell.body.plan.id);
  assert.deepEqual((await post('/requests', { kind: 'default_plan_set', payload: { planId: shell.body.plan.id }, reason: 'Nothing to fall back on' })).body, { error: 'default_plan_needs_a_version' });
  assert.deepEqual((await post('/requests', { kind: 'default_plan_set', payload: { planId: 'pplan_vendor_free' }, reason: 'Already is' })).body, { error: 'already_default' });
  const fresh = await user('vendor');
  try {
    const req = await ask('default_plan_set', { planId: next.plan.id }, { reason: 'Explicit operational default' });
    assert.deepEqual(req.warnings.map(w => w.code), ['default_plan_change', 'affected_partners']);
    assert.ok(req.warnings[1].count >= 2, 'the approver sees how many partners it reaches');
    assert.equal((await myPlan(fresh, 'vendor')).body.plan.key, 'free');
    const done = (await decide(req.id)).body.request;
    assert.deepEqual([done.before.defaultPlan, done.after.defaultPlan], ['free', next.plan.key]);
    const mine = await myPlan(fresh, 'vendor');
    assert.deepEqual([mine.body.plan.key, mine.body.isDefaultPlan, mine.body.plan.isDefault], [next.plan.key, true, true]);
    assert.equal((await db('PartnerPlan').where({ partnerType: 'vendor', isDefault: true })).length, 1);
    assert.deepEqual((await post('/requests', { kind: 'plan_retire', payload: { planId: next.plan.id }, reason: 'It is the default now' })).body, { error: 'default_plan_cannot_be_retired' });
    await approved('default_plan_set', { planId: 'pplan_vendor_free' }, { reason: 'Back to the seeded default' });
    assert.equal((await myPlan(fresh, 'vendor')).body.plan.key, 'free');
  } finally {
    // Whatever happened above, other specs find the seeded default in place.
    await db.transaction(async (trx) => {
      await trx('PartnerPlan').where({ partnerType: 'vendor' }).whereNot({ id: 'pplan_vendor_free' }).update({ isDefault: false });
      await trx('PartnerPlan').where({ id: 'pplan_vendor_free' }).update({ isDefault: true });
    });
  }
});

// ── History, overview, and what never happens ───────────────────────────────

test('approval centre, history and overview; an approval that can no longer be made changes nothing', async () => {
  const pendingList = await get('/requests?status=pending');
  assert.equal(pendingList.status, 200);
  assert.ok(pendingList.body.items.every(r => r.status === 'pending'));
  assert.ok(pendingList.body.items[0].requestedByName);
  assert.equal((await get('/requests?status=maybe')).body.field, 'status');
  assert.equal((await get('/requests?kind=charge_partner')).body.field, 'kind');
  const page = await get('/requests?limit=2');
  assert.equal(page.body.items.length, 2);
  assert.ok(page.body.nextCursor);
  assert.notEqual((await get(`/requests?limit=2&cursor=${page.body.nextCursor}`)).body.items[0].id, page.body.items[0].id);
  const mine = await get(`/requests?subjectType=trainer&subjectId=${P.trainer3}`);
  assert.ok(mine.body.items.length >= 8 && mine.body.items.every(r => r.subjectId === P.trainer3));

  // Asked for while possible, impossible by the time it is approved: refused, and nothing is half-done.
  const t = await user('trainer');
  const first = await ask('subscription_grant', { subjectType: 'trainer', subjectId: t, planVersionId: P.trainerPlan.versionId, source: 'comp', endsAt: inDays(10) }, { reason: 'First' });
  const second = await ask('override_grant', { subjectType: 'trainer', subjectId: t, key: 'limit:trainer.clients', value: 4 }, { reason: 'Will clash' });
  await db('PartnerCommercialRequest').where({ id: first.id }).update({ status: 'withdrawn' });
  const racing = await ask('subscription_grant', { subjectType: 'trainer', subjectId: t, planVersionId: P.low.versionId, source: 'comp', endsAt: inDays(10) }, { reason: 'Second ask' });
  await db('PartnerBillingAccount').insert({ id: uid('pba'), subjectType: 'trainer', subjectId: t });
  const acc = await db('PartnerBillingAccount').where({ subjectId: t }).first();
  await db('PartnerSubscription').insert({ id: uid('psub'), billingAccountId: acc.id, planVersionId: P.trainerPlan.versionId, status: 'active', source: 'comp', currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + DAY) });
  const eventsBefore = Number((await db('PartnerSubscriptionEvent').count('* as n').first()).n);
  const refused = await decide(racing.id);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'subscription_exists');
  assert.equal(refused.body.stillPending, true);
  assert.equal((await db('PartnerCommercialRequest').where({ id: racing.id }).first()).status, 'pending');
  assert.equal(Number((await db('PartnerSubscriptionEvent').count('* as n').first()).n), eventsBefore, 'no event without a change');
  assert.equal(await db('AuditLog').where({ action: 'partner_commercial_subscription_granted' }).whereRaw("after->>'requestId' = ?", [racing.id]).first(), undefined);
  void second;

  const events = await get(`/events?subjectType=trainer&subjectId=${P.trainer3}`, A.auditor);
  assert.equal(events.status, 200, 'the auditor reads the history');
  assert.ok(events.body.items.length >= 8);
  assert.ok(events.body.items.every(e => e.subjectId === P.trainer3 && e.actor && e.kind));
  const approvedEvents = events.body.items.filter(e => e.kind !== 'billing_account_created');
  assert.ok(approvedEvents.every(e => e.approver && e.approver !== e.actor && e.reason && e.requestId), 'every change names two different people and a reason');
  assert.ok(approvedEvents[0].actorName && approvedEvents[0].approverName);
  const kinds = new Set((await get('/events?limit=200')).body.items.map(e => e.kind));
  for (const k of ['plan_version_published', 'plan_version_retired', 'subscription_granted', 'subscription_extended', 'subscription_cancelled', 'arrangement_approved', 'override_approved', 'override_revoked', 'cohort_member_added', 'cohort_member_removed', 'gym_billing_owner_set', 'commercial_launch_date_set', 'feature_changed', 'arrangement_amended', 'default_plan_set']) {
    assert.ok(kinds.has(k), `history has ${k}`);
  }
  // Each approved request has exactly one audit row of its own, by the approver.
  const approvedIds = (await db('PartnerCommercialRequest').where({ status: 'approved' }).whereIn('requestedBy', made.users)).map(r => r.id);
  for (const id of approvedIds.slice(0, 12)) {
    const rows = await db('AuditLog').whereRaw("after->>'requestId' = ?", [id]).where('action', 'like', 'partner_commercial_%');
    assert.equal(rows.length, 1, id);
    assert.notEqual(rows[0].actor, rows[0].after.requestedBy);
  }

  const o = await get('/overview');
  assert.equal(o.status, 200);
  assert.deepEqual({ charging: o.body.charging, enforcement: o.body.enforcement, restricted: o.body.restrictionsApplied, launch: o.body.commercialLaunchDate }, { charging: false, enforcement: 'off', restricted: false, launch: null });
  assert.ok(o.body.counts.pendingRequests >= 1 && o.body.counts.features >= 25 && o.body.counts.cohorts >= 2);
  const checks = Object.fromEntries(o.body.beforeEnforcement.map(c => [c.check, c]));
  assert.equal(checks.wildcard_plans.ok, true, 'since P3 the default plans are explicit lists: no plan in force grants "everything"');
  assert.deepEqual(checks.wildcard_plans.detail, []);
  assert.equal(checks.commercial_launch_date_set.ok, false);
  process.env.PARTNER_PLANS_ENFORCE = 'enforce';
  assert.equal((await get('/overview')).body.restrictionsApplied, false, 'whatever the mode says, this phase restricts nothing');
});

test('P5b.1 (review R-03): whoever drafted a plan version cannot approve its publication, even if someone else asked', async () => {
  const created = await post('/plans', { partnerType: 'vendor', key: `spec_${tag()}`, name: `Spec R03 ${tag()}`, rank: 25 });
  made.plans.push(created.body.plan.id);
  const draft = await post(`/plans/${created.body.plan.id}/versions`, { priceTzs: 0, billingPeriod: null, entitlements: { features: {}, limits: {} } }, A.both);
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  const req = await ask('plan_version_publish', { versionId: draft.body.version.id }, { reason: 'R-03 spec' });
  const d = await decide(req.id, 'approve', A.both);
  assert.equal(d.body.error, 'cannot_approve_own_draft', JSON.stringify(d.body));
  assert.equal((await db('PartnerPlanVersion').where({ id: draft.body.version.id }).first()).status, 'draft');
  assert.equal((await decide(req.id, 'approve', A.checker)).status, 200);
});

test('nothing was charged and nobody lost anything', async () => {
  assert.equal(Number((await db('PaymentRequest').count('* as n').first()).n), paymentRequestsBefore, 'no payment request was created');
  // P4 added the billing tables (all switches off here). Nothing in this module writes to them: no charge, invoice or
  // payment notice exists for any partner of this file.
  const accountsHere = await db('PartnerBillingAccount').whereIn('subjectId', made.users).pluck('id');
  for (const table of ['PartnerCharge', 'PartnerInvoice', 'PartnerPaymentNotice', 'PartnerCreditEntry']) {
    assert.equal(Number((await db(table).whereIn('billingAccountId', accountsHere.length ? accountsHere : ['-']).count('* as n').first()).n), 0, `${table} has no row for these partners`);
  }
  // P4c added the usage tables (PARTNER_USAGE off here). Nothing in this module writes to them: no usage entry or rating
  // exists for these partners, and no meter is billable by default.
  for (const table of ['PartnerUsageEvent', 'PartnerUsageRating']) {
    assert.equal(Number((await db(table).whereIn('billingAccountId', accountsHere.length ? accountsHere : ['-']).count('* as n').first()).n), 0, `${table} has no row for these partners`);
  }
  assert.equal(Number((await db('PartnerUsageMeterVersion').where({ billable: true, approvedBy: 'migration_review' }).count('* as n').first()).n), 0, 'no seeded meter is billable');
  for (const mode of ['', 'shadow', 'enforce']) {
    process.env.PARTNER_PLANS_ENFORCE = mode;
    for (const [id, type] of [[P.ownerA, 'gym_operator'], [P.ownerB, 'gym_operator'], [P.trainer1, 'trainer']]) {
      const r = await myPlan(id, type);
      assert.equal(r.body.plan.key, 'free');
      assert.deepEqual(r.body.entitlements, DEFAULTS[type === 'trainer' ? 'trainer' : 'gym'], 'an untouched partner still has everything that exists');
      assert.equal(r.body.restrictionsApplied, false);
    }
  }
  const svc = createPartnerCommercialService({ db, plans: createPartnerPlanService({ db }) });
  assert.equal((await svc.overview()).charging, false);
});

// ── P5c entry gate · review R-12: re-checked inside the transaction ──────────────────────────────────────────────
test('R-12 a draft edit that passed the "no review pending" check before a publish request landed is refused, not written', async () => {
  const created = await post('/plans', { partnerType: 'trainer', key: `spec_${tag()}`, name: `Spec plan ${tag()}`, rank: 20 });
  made.plans.push(created.body.plan.id);
  const draft = (await post(`/plans/${created.body.plan.id}/versions`, { priceTzs: 1000, billingPeriod: 'monthly', entitlements: { features: {}, limits: {} } })).body.version;
  // A publish request is being filed: it holds the version's lock and has inserted its pending row, not yet committed.
  let release; const held = new Promise(r => { release = r; });
  let locked; const lockTaken = new Promise(r => { locked = r; });
  const filing = db.transaction(async (trx) => {
    await trx('PartnerPlanVersion').where({ id: draft.id }).forUpdate().first('id');
    await trx('PartnerCommercialRequest').insert({ id: uid('pcr'), kind: 'plan_version_publish', status: 'pending', targetType: 'plan_version', targetId: draft.id, payload: JSON.stringify({ versionId: draft.id }), reason: 'Spec race', warnings: '[]', requestedBy: A.maker.sub, requestedAt: new Date() });
    locked(); await held;
  });
  await lockTaken;
  // The edit's early check sees no pending request (uncommitted); it then waits for the lock.
  const edit = put(`/plan-versions/${draft.id}`, { priceTzs: 999_999 });
  await new Promise(r => setTimeout(r, 300));
  release(); await filing;
  const out = await edit;
  assert.deepEqual([out.status, out.body.error], [409, 'plan_version_under_review']);
  assert.equal(Number((await db('PartnerPlanVersion').where({ id: draft.id }).first()).priceTzs), 1000, 'what the approver reads did not move');
});

test('R-12 the same publish request filed twice at once: one is accepted, the other is refused as already pending', async () => {
  const created = await post('/plans', { partnerType: 'trainer', key: `spec_${tag()}`, name: `Spec plan ${tag()}`, rank: 20 });
  made.plans.push(created.body.plan.id);
  const draft = (await post(`/plans/${created.body.plan.id}/versions`, { priceTzs: 0, entitlements: { features: {}, limits: {} } })).body.version;
  const both = await Promise.all([1, 2].map(() => post('/requests', { kind: 'plan_version_publish', payload: { versionId: draft.id }, reason: 'Spec twice' })));
  assert.deepEqual(both.map(r => r.status).sort(), [201, 409], JSON.stringify(both.map(r => r.body)));
  assert.equal(both.find(r => r.status === 409).body.error, 'request_already_pending');
  assert.equal((await db('PartnerCommercialRequest').where({ kind: 'plan_version_publish', targetId: draft.id, status: 'pending' })).length, 1);
});

test('R-12 concurrent draft edits and a publish request: the approved version is exactly what was under review', async () => {
  const created = await post('/plans', { partnerType: 'trainer', key: `spec_${tag()}`, name: `Spec plan ${tag()}`, rank: 20 });
  made.plans.push(created.body.plan.id);
  const draft = (await post(`/plans/${created.body.plan.id}/versions`, { priceTzs: 100, billingPeriod: 'monthly', entitlements: { features: {}, limits: {} } })).body.version;
  const results = await Promise.all([
    ...[200, 300, 400].map(priceTzs => put(`/plan-versions/${draft.id}`, { priceTzs })),
    post('/requests', { kind: 'plan_version_publish', payload: { versionId: draft.id }, reason: 'Spec mixed' }),
    ...[500, 600].map(priceTzs => put(`/plan-versions/${draft.id}`, { priceTzs })),
  ]);
  const req = results[3];
  assert.equal(req.status, 201, JSON.stringify(req.body));
  const underReview = Number((await db('PartnerPlanVersion').where({ id: draft.id }).first()).priceTzs);
  for (const r of results.filter((_, i) => i !== 3)) assert.ok([200, 409].includes(r.status), JSON.stringify(r.body));
  assert.equal((await decide(req.body.request.id)).status, 200);
  const published = await db('PartnerPlanVersion').where({ id: draft.id }).first();
  assert.equal(published.status, 'approved');
  assert.equal(Number(published.priceTzs), underReview, 'no edit landed after the request was filed');
});

test('R-12 one request approved by two checkers at once: approved once, the other is told it is no longer pending', async () => {
  const created = await post('/plans', { partnerType: 'trainer', key: `spec_${tag()}`, name: `Spec plan ${tag()}`, rank: 20 });
  made.plans.push(created.body.plan.id);
  const draft = (await post(`/plans/${created.body.plan.id}/versions`, { priceTzs: 0, entitlements: { features: {}, limits: {} } })).body.version;
  const req = await ask('plan_version_publish', { versionId: draft.id });
  const both = await Promise.all([decide(req.id), decide(req.id)]);
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
  assert.equal(both.find(r => r.status === 409).body.error, 'request_not_pending');
  assert.equal((await db('PartnerPlanVersion').where({ id: draft.id }).first()).status, 'approved');
});
