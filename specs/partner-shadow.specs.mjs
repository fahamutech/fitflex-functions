// Partner monetisation · P3 Shadow Enforcement and Commercial Intelligence (docs/partner-shadow-api.md).
// - Every watched key is in the registry; every watched route exists; every watcher is mounted.
// - Watching changes no response: same status and body with the module off and on; 401/403 stay 401/403.
// - Outcomes: within plan, would restrict, would exceed limit, protected, never gated, unresolved.
// - Retries and concurrent repeats are one observation; a broken evaluation never reaches the partner.
// - Enforcement rules: precedence, shadow at most (API and database), "off" stops recording.
// - Commercial dates: registration, verification, activation, launch; an unknown date is never substituted.
// - Default plans: explicit lists that lose nothing; proposals are simulation only.
// - Cache: reuse, invalidation on approval, never past a start or end date.
// - Insights reconcile with the observations; the revenue figure is an estimate and counts each partner once.
// - Nothing is charged, restricted or made billable.
// Routes are mounted the way bfast does, against the real Postgres store (CI database only).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign, verify } from '../src/auth/jwt.mjs';
import { ensureInit } from '../functions/index.mjs';
import * as shadowRoutes from '../functions/partner-shadow.mjs';
import { partnerShadowService, partnerPlanService } from '../src/bootstrap/services.mjs';
import { createPartnerPlanService, RESOLVE_CACHE_MS } from '../src/services/partner-plan-service.mjs';
import { createPartnerShadowService, SHADOW_RETENTION_DAYS } from '../src/services/partner-shadow-service.mjs';
import { SHADOW_MAP, SHADOW_FEATURE_KEYS } from '../src/shared/partner-shadow-map.mjs';
import { effectiveMode, evaluateShadow, arrangementWindow, NEW_START_BASES, MAX_ENFORCEMENT_MODE, eatDay } from '../src/shared/partner-commercial.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'partner shadow specs run only with FITFLEX_USE_CI_DB=1');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const DAY = 86_400_000;
const inDays = n => new Date(Date.now() + n * DAY).toISOString();
const FLAGS = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_PLANS_ENFORCE', 'IDENTITY_V2', 'V2_ORG_AUTHZ'];
const B = '/admin/partner-commercial';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const made = { users: [], gyms: [], trainers: [], cohorts: [], plans: [] };
async function user(userType, extra = {}) {
  const id = uid(userType.slice(0, 3));
  await db('User').insert({ id, userType, displayName: `PS ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function gym(name) {
  const id = uid('gym');
  await db('Gym').insert({ id, name, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  return id;
}
/** A trainer with `n` active clients. */
async function trainerWithClients(n) {
  const id = await user('trainer');
  const profile = uid('trn');
  await db('TrainerProfile').insert({ id: profile, userId: id, displayName: 'PS coach', updatedAt: new Date() });
  made.trainers.push(profile);
  for (let i = 0; i < n; i += 1) {
    const member = await user('member');
    await db('TrainerMemberRelationship').insert({ id: uid('tmr'), trainerId: profile, memberId: member, status: 'active', requestedAt: new Date(), updatedAt: new Date() });
  }
  return id;
}

const P = {};
const A = {};
const claimsOf = (id, userType, extra = {}) => ({ sub: id, userType, ...extra });
let server; let base; let paymentRequestsBefore;

async function api(method, url, claims, body, headers = {}) {
  const res = await fetch(`${base}${url}`, {
    method, headers: { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  let parsed = raw;
  try { parsed = JSON.parse(raw); } catch { /* not JSON */ }
  return { status: res.status, body: parsed, headers: res.headers };
}
const get = (url, claims = A.reader) => api('GET', `${B}${url}`, claims);
const post = (url, body, claims = A.maker) => api('POST', `${B}${url}`, claims, body);
async function approved(kind, payload, { reason = 'Spec reason', effectiveFrom } = {}) {
  const r = await post('/requests', { kind, payload, reason, effectiveFrom });
  assert.equal(r.status, 201, `${kind}: ${JSON.stringify(r.body)}`);
  const d = await post(`/requests/${r.body.request.id}/decision`, { decision: 'approve' }, A.checker);
  assert.equal(d.status, 200, `${kind} approval: ${JSON.stringify(d.body)}`);
  return d.body.request;
}
const rowsFor = subjectId => db('PartnerShadowObservation').where({ subjectId }).orderBy('at');
/** Observations are written after the response: wait until `n` are there for this partner and feature. */
async function waitFor(subjectId, featureKey, n = 1) {
  for (let i = 0; i < 60; i += 1) {
    const rows = await db('PartnerShadowObservation').where({ subjectId, featureKey });
    if (rows.length >= n) return rows;
    await sleep(50);
  }
  return db('PartnerShadowObservation').where({ subjectId, featureKey });
}
const observe = (claims, featureKey, extra = {}) => partnerShadowService.observe({ claims, featureKey, ...extra });

before(async () => {
  for (const f of FLAGS) delete process.env[f];
  P.trainerSmall = await trainerWithClients(3);
  P.trainerBig = await trainerWithClients(7);
  P.vendor = await user('vendor', { approvalStatus: 'approved' });
  P.gymA = await gym('PS Arena');
  P.gymB = await gym('PS Other');
  P.ownerA = await user('gym_operator', { gymIds: [P.gymA] });
  P.ownerB = await user('gym_operator', { gymIds: [P.gymB] });
  P.staffBoth = await user('gym_staff', { gymIds: [P.gymA, P.gymB], aclPermissions: ['checkins'] });
  P.member = await user('member');
  const admin = async (acl) => { const id = await user('admin', acl ? { portalUser: true, aclPermissions: acl } : {}); return { sub: id, userType: 'admin', ...(acl ? { portalUser: true, aclPermissions: acl } : {}) }; };
  A.reader = await admin(['partner_plans']);
  A.maker = await admin(['partner_commercial']);
  A.checker = await admin(['partner_commercial_approve']);
  A.other = await admin(['payments']);
  paymentRequestsBefore = Number((await db('PaymentRequest').count('* as n').first()).n);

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
});

beforeEach(() => {
  for (const f of FLAGS) delete process.env[f];
  process.env.PARTNER_PLANS = '1';
  process.env.PARTNER_COMMERCIAL = '1';
  process.env.PARTNER_PLANS_ENFORCE = 'shadow';
  partnerPlanService.invalidate();
});

after(async () => {
  for (const f of FLAGS) delete process.env[f];
  const staff = made.users;
  const accounts = await db('PartnerBillingAccount').whereIn('subjectId', staff).pluck('id');
  const requests = await db('PartnerCommercialRequest').whereIn('requestedBy', staff).pluck('id');
  await db('PartnerShadowObservation').where(b => b.whereIn('subjectId', staff).orWhere('subjectId', 'like', 'unresolved:%')).del();
  await db('PartnerShadowDaily').where(b => b.whereIn('subjectId', staff).orWhere('subjectId', 'like', 'unresolved:%')).del();
  await db('PartnerEnforcementRule').whereIn('requestedBy', staff).del();
  await db('PartnerCommercialDate').whereIn('subjectId', staff).del();
  await db('PartnerSubscriptionEvent').where(b => b.whereIn('actor', staff).orWhereIn('approver', staff).orWhereIn('requestId', requests)).del();
  await db('PartnerCommercialRequest').whereIn('id', requests).del();
  await db('PartnerCommercialArrangement').whereIn('requestedBy', staff).del();
  await db('PartnerEntitlementOverride').whereIn('billingAccountId', accounts).del();
  await db('PartnerCohortMember').whereIn('billingAccountId', accounts).del();
  await db('PartnerSubscription').whereIn('billingAccountId', accounts).del();
  await db('PartnerCohort').whereIn('id', made.cohorts).del();
  if (await db.schema.hasTable('PartnerTaxJurisdictionAssignment')) await db('PartnerTaxJurisdictionAssignment').whereIn('billingAccountId', accounts).del();
  await db('PartnerBillingAccount').whereIn('id', accounts).del();
  await db('PartnerPlanVersion').whereIn('planId', made.plans).del();
  await db('PartnerPlan').whereIn('id', made.plans).del();
  await db('PartnerKycCase').whereIn('userId', staff).del();
  await db('AuditLog').whereIn('actor', staff).del();
  await db('TrainerMemberRelationship').whereIn('trainerId', made.trainers).del();
  await db('TrainerProfile').whereIn('id', made.trainers).del();
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await new Promise(resolve => server.close(resolve));
  await db.destroy();
});

// ── What is watched ─────────────────────────────────────────────────────────

test('every watched key is registered, every watched route exists, and every watcher is mounted', async () => {
  const registry = new Map((await db('PartnerFeature').select('*')).map(f => [f.key, f]));
  for (const key of SHADOW_FEATURE_KEYS) {
    assert.ok(registry.has(key), `${key} is in the feature registry`);
    assert.equal(registry.get(key).availability, 'implemented', `${key} exists (a planned feature has nothing to watch)`);
  }
  const routes = new Set(Object.values(P.functions).filter(d => d.onRequest && d.path).map(d => `${d.method} ${d.path}`));
  for (const e of SHADOW_MAP) assert.ok(routes.has(`${e.method} ${e.path}`), `${e.method.toUpperCase()} ${e.path} is a real route`);
  const watchers = Object.entries(shadowRoutes).filter(([name]) => name.startsWith('partnerShadowWatch'));
  assert.equal(watchers.length, SHADOW_MAP.length, 'one mounted watcher per line of the map');
  assert.equal(shadowRoutes.SHADOW_WATCHERS_EXPORTED, SHADOW_MAP.length);
  assert.ok(watchers.every(([, d]) => typeof d.onGuard === 'function' && !d.onRequest), 'a watcher is never a route of its own');
  // Limits say what they count, and never-gated capabilities are marked.
  for (const f of registry.values()) if (f.entitlementType === 'limit') assert.ok(['stock', 'flow'].includes(f.limitKind), `${f.key} limit kind`);
  for (const key of ['gym.qr_checkin', 'gym.settlement_history', 'trainer.settlement_history', 'vendor.orders', 'vendor.settlement_history']) assert.equal(registry.get(key).neverGated, true, key);
  // Nothing that does not exist is registered as built.
  for (const key of ['gym.analytics_advanced', 'gym.multi_branch_reporting', 'gym.promo_campaigns', 'trainer.group_training', 'trainer.client_insights', 'trainer.business_analytics', 'vendor.promo_allowance', 'gym.promotions', 'trainer.promotions', 'vendor.promotions']) {
    // P4b.1: featured placements exist only in part (admin-run placements, no partner self-service): 'partial', never 'implemented'.
    assert.equal(registry.get(key).availability, key.endsWith('.promotions') ? 'partial' : 'planned', key);
    assert.equal(registry.get(key).defaultAccess, 'excluded', key);
  }
});

test('watching changes no response: same answers with the module off and on; refusals stay refusals', async () => {
  const calls = [
    ['GET', '/trainer/schedule', claimsOf(P.trainerSmall, 'trainer')],
    ['GET', '/trainer/bookings', claimsOf(P.trainerSmall, 'trainer')],
    ['GET', '/vendor/orders', claimsOf(P.vendor, 'vendor')],
    ['GET', '/operator/dashboard', claimsOf(P.ownerA, 'gym_operator')],
    ['GET', '/trainer/schedule', null],                                  // signed out
    ['GET', '/trainer/schedule', claimsOf(P.member, 'member')],          // wrong role
    ['GET', '/vendor/orders', claimsOf(P.trainerSmall, 'trainer')],      // wrong role
    ['POST', '/owner/staff', claimsOf(P.member, 'member'), {}],          // wrong role, on a watched write
    ['POST', '/trainer/plans', claimsOf(P.trainerSmall, 'trainer'), {}], // a refused write (invalid body)
  ];
  const run = async () => { const out = []; for (const [m, u, c, b] of calls) { const r = await api(m, u, c, b); out.push([r.status, JSON.stringify(r.body)]); } return out; };
  delete process.env.PARTNER_PLANS;
  const off = await run();
  assert.equal(await db('PartnerShadowObservation').whereIn('subjectId', made.users).count('* as n').first().then(r => Number(r.n)), 0, 'module off: nothing is recorded');
  process.env.PARTNER_PLANS = '1';
  process.env.PARTNER_PLANS_ENFORCE = 'off';
  assert.deepEqual(await run(), off);
  await sleep(150);
  assert.equal(await db('PartnerShadowObservation').whereIn('subjectId', made.users).count('* as n').first().then(r => Number(r.n)), 0, 'mode off: nothing is recorded');
  for (const mode of ['shadow', 'enforce']) {
    process.env.PARTNER_PLANS_ENFORCE = mode;
    assert.deepEqual(await run(), off, `${mode}: every status and body is exactly what it was`);
  }
  assert.deepEqual(off.map(r => r[0]).slice(4, 8), [401, 403, 403, 403], 'sign-in and role checks are untouched');
  // Used = the route answered 2xx. A refused or failed request is an attempt, never a use.
  const watched = [['trainer.schedule', P.trainerSmall, 0], ['trainer.session_bookings', P.trainerSmall, 1], ['vendor.orders', P.vendor, 2], ['gym.attendance_reports', P.ownerA, 3], ['trainer.plan_templates', P.trainerSmall, 8]];
  assert.ok(watched.some(([, , i]) => off[i][0] === 200), 'at least one of these routes answers 200 for a fresh partner');
  for (const [featureKey, subjectId, i] of watched) {
    const rows = await waitFor(subjectId, featureKey);
    const ok = off[i][0] >= 200 && off[i][0] < 300;
    assert.ok(rows.length >= 1 && rows.every(o => o.kind === (ok ? 'usage' : 'attempt') && o.mode === 'shadow'), `${featureKey}: ${ok ? 'used' : 'attempted'} (the route answered ${off[i][0]})`);
  }
  assert.notEqual(off[8][0], 200, 'an empty template is refused by the route, as before');
  // A member is not a partner; a signed-out request is nobody: neither is observed.
  assert.equal((await rowsFor(P.member)).length, 0);
  // "enforce" on the server is treated as shadow in this phase: recorded, nothing refused.
  assert.equal(MAX_ENFORCEMENT_MODE, 'shadow');
});

// ── Outcomes ────────────────────────────────────────────────────────────────

test('hypothetical outcomes against the proposed Basic plan: within plan, would restrict, over a limit, never gated', async () => {
  const small = claimsOf(P.trainerSmall, 'trainer');
  const big = claimsOf(P.trainerBig, 'trainer');
  const o1 = await observe(small, 'trainer.clients', { dedupe: 'a' });
  assert.deepEqual({ outcome: o1.outcome, quantity: o1.quantity, limit: o1.limitValue, plan: o1.planKey, kind: o1.kind, subject: o1.subjectId }, { outcome: 'within_plan', quantity: 3, limit: 5, plan: 'sim_basic', kind: 'usage', subject: P.trainerSmall });
  const o2 = await observe(big, 'trainer.clients', { dedupe: 'a' });
  assert.deepEqual({ outcome: o2.outcome, reason: o2.reason, quantity: o2.quantity, limit: o2.limitValue }, { outcome: 'would_exceed_limit', reason: 'over_limit', quantity: 7, limit: 5 }, 'counted from what they hold, not from events');
  const o3 = await observe(small, 'trainer.plan_builder', { dedupe: 'a' });
  assert.deepEqual({ outcome: o3.outcome, reason: o3.reason }, { outcome: 'would_restrict', reason: 'not_in_plan' }, 'Growth in the proposal, not Basic');
  const o4 = await observe(small, 'trainer.session_bookings', { dedupe: 'a' });
  assert.equal(o4.outcome, 'within_plan');
  const o5 = await observe(small, 'trainer.settlement_history', { dedupe: 'a' });
  assert.deepEqual({ outcome: o5.outcome, reason: o5.reason }, { outcome: 'never_gated', reason: 'never_gated' }, 'statements are never restricted, whatever a plan says');
  // The partner's REAL access is untouched: still everything, on the operational default.
  const mine = await api('GET', '/me/partner-plan', small);
  assert.deepEqual([mine.body.plan.key, mine.body.isDefaultPlan, mine.body.restrictionsApplied, mine.body.entitlements.features['trainer.plan_builder']], ['free', true, false, true]);
  // What is stored: ids, the feature, numbers and the verdict. No request content.
  const stored = await db('PartnerShadowObservation').where({ id: o2.id }).first();
  assert.deepEqual(Object.keys(stored).sort(), ['at', 'correlationId', 'day', 'dedupeKey', 'featureKey', 'gymId', 'id', 'kind', 'limitValue', 'mode', 'outcome', 'partnerType', 'planKey', 'planVersion', 'quantity', 'reason', 'ruleId', 'subjectId', 'subjectType']);
  assert.equal(stored.day instanceof Date ? eatDay(stored.day) : String(stored.day).slice(0, 10), eatDay(new Date()));
  // An unregistered key and a non-partner are skipped, not guessed.
  assert.deepEqual(await observe(small, 'trainer.not_a_feature'), { skipped: 'feature_not_registered' });
  assert.deepEqual(await observe(claimsOf(P.member, 'member'), 'trainer.clients'), { skipped: 'not_a_partner' });
});

test('a partner with their own plan is measured against it; a protected commitment shows as protected, not restricted', async () => {
  // Their own plan (a commitment): builder included, 50 clients.
  const plan = await post('/plans', { partnerType: 'trainer', key: `ps_own_${uid('k').slice(-6)}`, name: 'PS own plan', rank: 30 });
  made.plans.push(plan.body.plan.id);
  const draft = await post(`/plans/${plan.body.plan.id}/versions`, { entitlements: { features: { 'trainer.profile': true, 'trainer.plan_builder': true }, limits: { 'trainer.clients': 50 } } });
  await approved('plan_version_publish', { versionId: draft.body.version.id });
  await approved('subscription_grant', { subjectType: 'trainer', subjectId: P.trainerBig, planVersionId: draft.body.version.id, source: 'comp', endsAt: inDays(60) });
  const big = claimsOf(P.trainerBig, 'trainer');
  const own = await observe(big, 'trainer.clients', { dedupe: 'own' });
  assert.deepEqual({ outcome: own.outcome, limit: own.limitValue, plan: own.planKey }, { outcome: 'within_plan', limit: 50, plan: plan.body.plan.key }, '7 clients against their own 50, not against Basic\'s 5');
  assert.equal((await observe(big, 'trainer.plan_builder', { dedupe: 'own' })).outcome, 'within_plan');
  assert.equal((await observe(big, 'trainer.schedule', { dedupe: 'own' })).outcome, 'would_restrict', 'their plan does not list it');

  // A protected promise on top of the proposed Basic: the builder, by arrangement.
  await approved('arrangement_create', { scope: 'account', subjectType: 'trainer', subjectId: P.trainerSmall, kind: 'feature_grant', title: 'PS promised builder', terms: { features: { 'trainer.plan_builder': true } }, startsAt: new Date().toISOString(), protected: true, agreementRef: 'PS-MOU-1' });
  const small = claimsOf(P.trainerSmall, 'trainer');
  const prot = await observe(small, 'trainer.plan_builder', { dedupe: 'prot' });
  assert.deepEqual({ outcome: prot.outcome, reason: prot.reason }, { outcome: 'protected', reason: 'granted_by_arrangement' });
});

test('gym context: staff of gyms billed to different owners are unresolved without a gym, and resolve to the right owner with one', async () => {
  const staff = claimsOf(P.staffBoth, 'gym_staff', { aclPermissions: ['checkins'] });
  const none = await observe(staff, 'gym.attendance_reports', { dedupe: 'g0' });
  assert.deepEqual({ outcome: none.outcome, reason: none.reason, subject: none.subjectId }, { outcome: 'unresolved', reason: 'gym_context_required', subject: `unresolved:${P.staffBoth}` }, 'no gym is picked for them, and no owner is charged with the use');
  const a = await observe(staff, 'gym.attendance_reports', { gymId: P.gymA, dedupe: 'g1' });
  const b = await observe(staff, 'gym.attendance_reports', { gymId: P.gymB, dedupe: 'g2' });
  assert.deepEqual([a.subjectId, a.gymId, b.subjectId, b.gymId], [P.ownerA, P.gymA, P.ownerB, P.gymB]);
  assert.equal((await observe(staff, 'gym.attendance_reports', { gymId: 'gym_not_theirs', dedupe: 'g3' })).skipped, 'not_found', 'a gym that is not theirs is never attributed');
  // Through the real route: the gym in the query is the context.
  const r = await api('GET', `/operator/dashboard?gymId=${P.gymB}`, claimsOf(P.ownerB, 'gym_operator'));
  assert.equal(r.status, 200);
  const seen = await waitFor(P.ownerB, 'gym.attendance_reports', 2);
  assert.ok(seen.some(o => o.gymId === P.gymB && o.kind === 'usage'));
  // One owner's observations never appear under another.
  assert.ok((await rowsFor(P.ownerA)).every(o => o.subjectId === P.ownerA));
  // Stock is the owner's own: one gym each.
  const loc = await observe(claimsOf(P.ownerA, 'gym_operator'), 'gym.locations', { dedupe: 'loc' });
  assert.deepEqual({ outcome: loc.outcome, quantity: loc.quantity, limit: loc.limitValue }, { outcome: 'within_plan', quantity: 1, limit: 1 });
  await db('User').where({ id: P.ownerA }).update({ gymIds: [P.gymA, P.gymB] });
  partnerPlanService.invalidate();
  const two = await observe(claimsOf(P.ownerA, 'gym_operator'), 'gym.locations', { dedupe: 'loc2' });
  assert.deepEqual({ outcome: two.outcome, quantity: two.quantity }, { outcome: 'would_exceed_limit', quantity: 2 }, 'adding a gym changes the owner\'s location use');
  await db('User').where({ id: P.ownerA }).update({ gymIds: [P.gymA] });
  const back = await observe(claimsOf(P.ownerA, 'gym_operator'), 'gym.locations', { dedupe: 'loc3' });
  assert.equal(back.quantity, 1, 'removing it recalculates');
});

// ── Retries, concurrency, failures ──────────────────────────────────────────

test('a retried or repeated request is one observation; concurrent repeats do not inflate use', async () => {
  const c = claimsOf(P.vendor, 'vendor');
  const first = await observe(c, 'vendor.pos_sales', { dedupe: 'k:retry-1' });
  assert.ok(first.id);
  assert.deepEqual(await observe(c, 'vendor.pos_sales', { dedupe: 'k:retry-1' }).then(r => r.duplicate), true);
  const burst = await Promise.all(Array.from({ length: 12 }, () => observe(c, 'vendor.pos_sales', { dedupe: 'k:burst' })));
  assert.equal(burst.filter(r => r.id).length, 1, 'twelve at once with one request key: one is stored');
  assert.equal(burst.filter(r => r.duplicate).length, 11);
  const distinct = await Promise.all(Array.from({ length: 5 }, (_, i) => observe(c, 'vendor.pos_sales', { dedupe: `k:sale-${i}` })));
  assert.equal(distinct.filter(r => r.id).length, 5, 'five different requests: five');
  const rows = await db('PartnerShadowObservation').where({ subjectId: P.vendor, featureKey: 'vendor.pos_sales' });
  assert.equal(rows.length, 7);
  const daily = await db('PartnerShadowDaily').where({ subjectId: P.vendor, featureKey: 'vendor.pos_sales', kind: 'usage' });
  assert.equal(daily.reduce((n, d) => n + d.events, 0), 7, 'the daily total counts what was stored, not what was sent');
  // Through HTTP with an idempotency key: the same key twice is one observation.
  const before = (await db('PartnerShadowObservation').where({ subjectId: P.vendor, featureKey: 'vendor.orders' })).length;
  await api('GET', '/vendor/orders', c, undefined, { 'idempotency-key': 'ps-key-1' });
  await api('GET', '/vendor/orders', c, undefined, { 'idempotency-key': 'ps-key-1' });
  await sleep(300);
  assert.equal((await db('PartnerShadowObservation').where({ subjectId: P.vendor, featureKey: 'vendor.orders' })).length, before + 1);
  // Flow limits count a month of stored use.
  const owner = claimsOf(P.ownerB, 'gym_operator');
  const m1 = await observe(owner, 'gym.message_campaigns', { quantityOf: 'flow_month', dedupe: 'c1' });
  const m2 = await observe(owner, 'gym.message_campaigns', { quantityOf: 'flow_month', dedupe: 'c2' });
  await observe(owner, 'gym.message_campaigns', { quantityOf: 'flow_month', dedupe: 'c2' });
  const m3 = await observe(owner, 'gym.message_campaigns', { quantityOf: 'flow_month', dedupe: 'c3' });
  assert.deepEqual([m1.quantity, m2.quantity, m3.quantity], [1, 2, 3], 'the retry of the second campaign did not count');
});

test('a broken commercial evaluation never reaches the partner: the route answers as usual and the failure is counted', async () => {
  const warnings = [];
  const broken = createPartnerShadowService({
    db, verifyToken: verify, logger: { warn: m => warnings.push(m) },
    plans: { ...partnerPlanService, resolveCached: async () => { throw new Error('resolver down'); } },
  });
  const out = await broken.observe({ claims: claimsOf(P.trainerSmall, 'trainer'), featureKey: 'trainer.clients' });
  assert.deepEqual(out, { error: 'observation_failed' }, 'it reports, it does not throw');
  assert.equal(broken.stats().failures, 1);
  // P4c slice 0: the feature and a short error code only. Not the user, not the message (it can carry personal data).
  assert.equal(warnings[0], '[partner-shadow] observation failed feature=trainer.clients code=Error');
  assert.ok(!warnings[0].includes('resolver down') && !warnings[0].includes(P.trainerSmall), 'no message, no user');
  // A watcher whose service throws synchronously still lets the request through.
  let nexted = 0;
  const exploding = createPartnerShadowService({ db, plans: partnerPlanService, verifyToken: () => { throw new Error('boom'); }, logger: { warn() {} } });
  const handlers = {};
  exploding.watcher({ method: 'get', path: '/x', feature: 'trainer.schedule' })({ headers: { authorization: 'Bearer x' }, method: 'GET', get: () => null }, { on: (e, fn) => { handlers[e] = fn; }, statusCode: 200 }, () => { nexted += 1; });
  assert.equal(nexted, 1, 'next() is called before anything else can fail');
  assert.doesNotThrow(() => { try { handlers.finish(); } catch { /* the response is long gone; nothing to disturb */ } });
  // And through HTTP: with the real routes mounted, a database error inside an observation cannot change an answer.
  delete process.env.PARTNER_PLANS;
  const plain = await api('GET', '/vendor/orders', claimsOf(P.vendor, 'vendor'));
  process.env.PARTNER_PLANS = '1';
  const real = await api('GET', '/vendor/orders', claimsOf(P.vendor, 'vendor'));
  assert.deepEqual([real.status, JSON.stringify(real.body)], [plain.status, JSON.stringify(plain.body)]);
});

// ── Enforcement rules ───────────────────────────────────────────────────────

test('enforcement rules: most specific wins, the server setting is a ceiling, and the answer is never more than shadow', () => {
  const now = new Date('2026-12-10T00:00:00Z');
  const rule = (id, scope, mode, extra = {}) => ({ id, scope, mode, startsAt: '2026-12-01T00:00:00Z', endsAt: null, approvedAt: '2026-12-01T00:00:00Z', ...extra });
  const ask = (rules, extra = {}) => effectiveMode({ ceiling: 'shadow', rules, partnerType: 'gym', featureKey: 'gym.locations', billingAccountId: 'acc1', cohorts: [{ id: 'c1', priority: 5 }, { id: 'c2', priority: 9 }], now, ...extra });
  assert.deepEqual(ask([]), { mode: 'shadow', ruleId: null, ceiling: 'shadow' }, 'no rule: the server setting applies');
  assert.equal(ask([rule('g', 'global', 'off')]).mode, 'off');
  assert.equal(ask([rule('g', 'global', 'off'), rule('t', 'partner_type', 'shadow', { partnerType: 'gym' })]).ruleId, 't');
  assert.equal(ask([rule('t', 'partner_type', 'shadow', { partnerType: 'gym' }), rule('f', 'feature', 'off', { featureKey: 'gym.locations' })]).ruleId, 'f');
  assert.equal(ask([rule('f', 'feature', 'off', { featureKey: 'gym.locations' }), rule('c', 'cohort', 'shadow', { cohortId: 'c1' })]).ruleId, 'c');
  assert.equal(ask([rule('c1', 'cohort', 'off', { cohortId: 'c1' }), rule('c2', 'cohort', 'shadow', { cohortId: 'c2' })]).ruleId, 'c2', 'the higher-priority cohort');
  assert.equal(ask([rule('c', 'cohort', 'shadow', { cohortId: 'c2' }), rule('a', 'account', 'off', { billingAccountId: 'acc1' })]).ruleId, 'a', 'a partner\'s own rule is the most specific');
  assert.equal(ask([rule('t2', 'partner_type', 'off', { partnerType: 'trainer' })]).ruleId, null, 'another partner type\'s rule does not match');
  assert.equal(ask([rule('f2', 'feature', 'off', { featureKey: 'gym.staff_seats' })]).ruleId, null);
  assert.equal(ask([rule('old', 'global', 'off', { endsAt: '2026-12-05T00:00:00Z' })]).ruleId, null, 'an ended rule');
  assert.equal(ask([rule('later', 'global', 'off', { startsAt: '2026-12-20T00:00:00Z' })]).ruleId, null, 'a rule that has not started');
  assert.equal(ask([rule('a', 'global', 'off', { approvedAt: '2026-12-01T00:00:00Z' }), rule('b', 'global', 'shadow', { approvedAt: '2026-12-02T00:00:00Z' })]).ruleId, 'b', 'same scope: the later approval');
  const same = [rule('x', 'feature', 'off', { featureKey: 'gym.locations' }), rule('y', 'partner_type', 'shadow', { partnerType: 'gym' }), rule('z', 'global', 'shadow')];
  assert.equal(ask(same).ruleId, ask([...same].reverse()).ruleId, 'the order they are read in does not matter');
  // The ceiling: off wins over everything; "enforce" is capped.
  assert.equal(effectiveMode({ ceiling: 'off', rules: [rule('g', 'global', 'shadow')], partnerType: 'gym', featureKey: 'gym.locations', now }).mode, 'off');
  assert.equal(effectiveMode({ ceiling: 'enforce', rules: [], partnerType: 'gym', featureKey: 'gym.locations', now }).mode, 'shadow');
  assert.equal(effectiveMode({ ceiling: 'enforce', rules: [rule('g', 'global', 'enforce')], partnerType: 'gym', featureKey: 'gym.locations', now }).mode, 'shadow', 'even a rule that somehow said "enforce"');
  // Outcomes are plain facts about a plan row.
  const row = (type, value, source = 'preview') => ({ type, value, source: { source } });
  assert.equal(evaluateShadow(row('boolean', true)).outcome, 'within_plan');
  assert.equal(evaluateShadow(row('boolean', true, 'override')).outcome, 'protected');
  assert.equal(evaluateShadow(row('limit', -1), { quantity: 9999 }).outcome, 'within_plan');
  assert.equal(evaluateShadow(row('limit', 5), { quantity: 5 }).outcome, 'within_plan', 'at the limit is within it');
  assert.equal(evaluateShadow(row('limit', 5), { quantity: 6 }).outcome, 'would_exceed_limit');
  assert.equal(evaluateShadow(row('limit', 0), { quantity: 0 }).outcome, 'would_restrict');
  assert.equal(evaluateShadow(null).outcome, 'unresolved');
  assert.equal(evaluateShadow(row('boolean', false), { neverGated: true }).outcome, 'never_gated');
});

test('rules are approved requests; live enforcement cannot be asked for or stored; an "off" rule stops recording', async () => {
  const live = await post('/requests', { kind: 'enforcement_rule_set', payload: { scope: 'global', mode: 'enforce' }, reason: 'Try to enforce' });
  assert.deepEqual([live.status, live.body], [409, { error: 'live_enforcement_not_available' }]);
  await assert.rejects(db('PartnerEnforcementRule').insert({ id: uid('per'), scope: 'global', mode: 'enforce', startsAt: new Date(), reason: 'direct', requestedBy: 'a', approvedBy: 'b', approvedAt: new Date() }), /partner_enforcement_rule_mode_ck/, 'the database refuses it too');
  await assert.rejects(db('PartnerEnforcementRule').insert({ id: uid('per'), scope: 'global', mode: 'shadow', startsAt: new Date(), reason: 'one person', requestedBy: 'a', approvedBy: 'a', approvedAt: new Date() }), /partner_enforcement_rule_two_people_ck/);
  await assert.rejects(db('PartnerShadowObservation').insert({ id: uid('pso'), at: new Date(), day: '2026-12-01', subjectType: 'trainer', subjectId: 'x', partnerType: 'trainer', featureKey: 'trainer.clients', kind: 'usage', outcome: 'within_plan', mode: 'enforce', dedupeKey: uid('d') }), /partner_shadow_observation_mode_ck/, 'an observation is never anything but shadow');
  for (const [payload, field] of [[{ scope: 'feature', mode: 'off' }, 'featureKey'], [{ scope: 'partner_type', mode: 'off' }, 'partnerType'], [{ scope: 'planet', mode: 'off' }, 'scope'], [{ scope: 'global', mode: 'loud' }, 'mode']]) {
    assert.deepEqual((await post('/requests', { kind: 'enforcement_rule_set', payload, reason: 'Bad rule' })).body, { error: 'invalid_request', field });
  }
  assert.equal((await post('/requests', { kind: 'enforcement_rule_set', payload: { scope: 'feature', mode: 'off', featureKey: 'vendor.nope' }, reason: 'Unknown key' })).body.error, 'feature_unknown');

  // Stop recording one feature for vendors; everything else carries on.
  const c = claimsOf(P.vendor, 'vendor');
  assert.ok((await observe(c, 'vendor.customers', { dedupe: 'r0' })).id);
  const req = await post('/requests', { kind: 'enforcement_rule_set', payload: { scope: 'feature', mode: 'off', featureKey: 'vendor.customers' }, reason: 'Pause this feature' });
  assert.equal(req.status, 201);
  assert.equal((await post(`/requests/${req.body.request.id}/decision`, { decision: 'approve' }, A.maker)).status, 403, 'the maker has no approve permission');
  assert.ok((await observe(c, 'vendor.customers', { dedupe: 'r1' })).id, 'asking changes nothing');
  const done = await post(`/requests/${req.body.request.id}/decision`, { decision: 'approve' }, A.checker);
  assert.equal(done.status, 200);
  assert.deepEqual(await observe(c, 'vendor.customers', { dedupe: 'r2' }), { skipped: 'mode_off' });
  assert.ok((await observe(c, 'vendor.stock', { dedupe: 'r2' })).id, 'another feature is still observed');
  // A partner's own rule beats the feature rule.
  const own = await approved('enforcement_rule_set', { scope: 'account', mode: 'shadow', subjectType: 'vendor', subjectId: P.vendor, featureKey: 'vendor.customers' }, { reason: 'Keep observing this vendor' });
  const again = await observe(c, 'vendor.customers', { dedupe: 'r3' });
  assert.equal(again.ruleId, own.targetId, 'and the observation says which rule decided');
  const list = await get('/enforcement-rules');
  assert.deepEqual({ ceiling: list.body.ceiling, max: list.body.maxMode, precedence: list.body.precedence }, { ceiling: 'shadow', max: 'shadow', precedence: ['account', 'cohort', 'feature', 'partner_type', 'global'] });
  assert.ok(list.body.items.filter(r => r.requestedBy === A.maker.sub).every(r => r.approvedBy === A.checker.sub && r.reason && r.state === 'in_force'));
  await approved('enforcement_rule_end', { ruleId: done.body.request.targetId }, { reason: 'Resume' });
  await approved('enforcement_rule_end', { ruleId: own.targetId }, { reason: 'Tidy' });
  assert.ok((await observe(claimsOf(await user('vendor'), 'vendor'), 'vendor.customers', { dedupe: 'r4' })).id);
  const events = await db('PartnerSubscriptionEvent').whereIn('kind', ['enforcement_rule_set', 'enforcement_rule_ended']).whereIn('actor', made.users);
  assert.equal(events.length, 4, 'every rule change is in the commercial history');
  assert.ok(events.every(e => e.approver && e.approver !== e.actor && e.reason));
});

// ── Commercial dates ────────────────────────────────────────────────────────

test('commercial dates: registration, verification, activation and launch are different dates, and an unknown one is never replaced', async () => {
  const registered = new Date('2026-08-10T00:00:00Z');
  const t = await user('trainer', { createdAt: registered });
  const subject = { subjectType: 'trainer', subjectId: t };
  const arr = (startBasis, title) => approved('arrangement_create', { scope: 'account', ...subject, kind: 'fee_exemption', title, terms: { charges: ['plan'] }, startBasis, durationDays: 90, agreementRef: 'PS-DATES' }, { reason: `Counted from ${startBasis}` });
  const refused = await post('/requests', { kind: 'arrangement_create', payload: { scope: 'account', ...subject, kind: 'fee_exemption', title: 'Old word', terms: {}, startBasis: 'onboarding', durationDays: 30 }, reason: 'P2 word' });
  assert.deepEqual(refused.body, { error: 'invalid_request', field: 'startBasis' }, 'new arrangements name the date they mean');
  assert.deepEqual(NEW_START_BASES, ['fixed', 'registration', 'verification', 'activation', 'commercial_launch']);
  const byReg = await arr('registration', 'From registration');
  const byVer = await post('/requests', { kind: 'arrangement_create', payload: { scope: 'account', ...subject, kind: 'fee_exemption', title: 'From verification', terms: { charges: ['plan'] }, startBasis: 'verification', durationDays: 90 }, reason: 'Counted from verification' });
  assert.ok(byVer.body.request.warnings.some(w => w.code === 'waits_for_verification_date'), 'the approver is told it will wait');
  await post(`/requests/${byVer.body.request.id}/decision`, { decision: 'approve' }, A.checker);
  const byAct = await post('/requests', { kind: 'arrangement_create', payload: { scope: 'account', ...subject, kind: 'fee_exemption', title: 'From activation', terms: { charges: ['plan'] }, startBasis: 'activation', durationDays: 90 }, reason: 'Counted from activation' });
  assert.ok(byAct.body.request.warnings.some(w => w.code === 'waits_for_activation_date'));
  await post(`/requests/${byAct.body.request.id}/decision`, { decision: 'approve' }, A.checker);

  const view = async () => (await get(`/partners/trainer/${t}`)).body;
  let s = await view();
  assert.deepEqual(s.dates, { registration: registered.toISOString(), verification: null, activation: null, commercialStart: null, commercialLaunch: null });
  const state = title => s.arrangements.find(a => a.title === title);
  assert.equal(state('From registration').window.startsAt, registered.toISOString());
  assert.deepEqual([state('From verification').state, state('From verification').window.waitingFor, state('From verification').window.startsAt], ['waiting', 'verification_date', null], 'not started, and NOT started from the registration date instead');
  assert.deepEqual([state('From activation').state, state('From activation').window.waitingFor], ['waiting', 'activation_date']);

  // Verification is the day their KYC case was approved.
  // Relative, so the 90-day window from verification is still running whenever the suite runs
  // (a fixed 2026-09-05 date made this fail from 2026-12-04 09:00Z).
  const verified = new Date(Date.now() - 30 * DAY);
  await db('PartnerKycCase').insert({ id: uid('kyc'), partnerType: 'trainer', userId: t, status: 'approved', tier: 2, decidedAt: verified, updatedAt: new Date() });
  partnerPlanService.invalidate();
  s = await view();
  assert.equal(s.dates.verification, verified.toISOString());
  assert.equal(state('From verification').window.startsAt, verified.toISOString());
  assert.equal(state('From activation').state, 'waiting', 'verified is not activated');

  // Activation is an approved date (no field in the system says it), never before the account existed.
  assert.deepEqual((await post('/requests', { kind: 'commercial_date_set', payload: { ...subject, kind: 'activation', date: '2026-01-01T00:00:00Z' }, reason: 'Too early' })).body, { error: 'date_before_registration' });
  assert.deepEqual((await post('/requests', { kind: 'commercial_date_set', payload: { ...subject, kind: 'birthday', date: inDays(-1) }, reason: 'Bad kind' })).body, { error: 'invalid_request', field: 'kind' });
  const activated = new Date(Date.now() - 20 * DAY);
  const set = await post('/requests', { kind: 'commercial_date_set', payload: { ...subject, kind: 'activation', date: activated.toISOString(), evidenceRef: 'First paid session' }, reason: 'First paid session recorded' });
  assert.equal(set.status, 201);
  assert.equal((await view()).dates.activation, null, 'asking changes nothing');
  await post(`/requests/${set.body.request.id}/decision`, { decision: 'approve' }, A.checker);
  s = await view();
  assert.equal(s.dates.activation, activated.toISOString());
  assert.deepEqual([state('From activation').state, state('From activation').window.startsAt, Date.parse(state('From activation').window.endsAt) - Date.parse(state('From activation').window.startsAt)], ['in_force', activated.toISOString(), 90 * DAY]);
  assert.equal(s.commercialTerms.filter(x => x.kind === 'fee_exemption').length, 2, 'the registration one ended after its 90 days; verification and activation ones run');
  // Changing an approved date is another approved request; the earlier one is kept.
  const moved = await approved('commercial_date_set', { ...subject, kind: 'activation', date: new Date(Date.now() - 10 * DAY).toISOString() }, { reason: 'Corrected after review' });
  assert.equal(moved.before.date, activated.toISOString());
  assert.equal((await db('PartnerCommercialDate').where({ subjectId: t, kind: 'activation' })).length, 2);
  assert.equal((await db('PartnerCommercialDate').where({ subjectId: t, kind: 'activation' }).whereNull('supersededAt')).length, 1);
  // An arrangement approved under the P2 word keeps its meaning: the registration date.
  const legacy = arrangementWindow({ startBasis: 'onboarding', startOffsetDays: 0, durationDays: 30 }, { registeredAt: registered });
  assert.equal(legacy.startsAt.toISOString(), registered.toISOString());
  for (const basis of ['verification', 'activation', 'commercial_launch', 'registration']) assert.equal(arrangementWindow({ startBasis: basis, durationDays: 30 }, {}).startsAt, null, `${basis} with no date does not start`);
  void byReg;
});

// ── Default plans and proposals ─────────────────────────────────────────────

test('default plans are explicit lists that lose nothing; the proposed plans are simulation only', async () => {
  const cmp = await get('/insights/default-plans');
  assert.equal(cmp.status, 200);
  assert.equal(cmp.body.preserved, true);
  for (const c of cmp.body.comparisons) {
    assert.deepEqual({ before: c.beforeVersion, after: c.afterVersion, wildcard: c.usesWildcard, lost: c.lost }, { before: 1, after: 2, wildcard: false, lost: [] }, c.partnerType);
    assert.deepEqual(c.gained, [], 'and nothing was added either');
    const built = c.features.filter(f => f.availability === 'implemented');
    assert.ok(built.length >= 7 && built.every(f => f.after === true || f.after === -1), `${c.partnerType}: everything that exists is still there`);
    assert.ok(built.every(f => JSON.stringify(f.before) === JSON.stringify(f.after)), 'the same value as under "everything"');
    assert.ok(c.features.filter(f => f.availability === 'planned').every(f => f.after === false || f.after === 0), 'what does not exist is not granted');
  }
  // A feature registered from now on is not inherited by the default plan.
  const key = `trainer.ps_new_${uid('k').slice(-6)}`;
  assert.equal((await post('/features', { key, partnerTypes: ['trainer'], category: 'insight', entitlementType: 'boolean', nameEn: 'PS new premium' })).status, 201);
  const fresh = await user('trainer');
  const sim = await get(`/partners/trainer/${fresh}`);
  assert.deepEqual({ v: sim.body.features.find(f => f.key === key).value, plan: sim.body.plan.key, version: sim.body.plan.version }, { v: false, plan: 'free', version: 2 });
  await db('PartnerFeature').where({ key }).del();

  // The proposals: nine drafts, no price, never offered, never publishable, never a default.
  const plans = (await get('/plans')).body.plans;
  const sims = plans.filter(p => p.purpose === 'simulation');
  assert.deepEqual(sims.map(p => `${p.partnerType}:${p.key}`).sort(), ['gym', 'trainer', 'vendor'].flatMap(t => ['sim_basic', 'sim_growth', 'sim_pro'].map(k => `${t}:${k}`)).sort());
  assert.ok(sims.every(p => p.currentVersion === null && p.versions.length === 1 && p.versions[0].status === 'draft' && p.versions[0].priceTzs === 0));
  const gymBasic = sims.find(p => p.partnerType === 'gym' && p.key === 'sim_basic').versions[0];
  assert.deepEqual(gymBasic.entitlements.limits, { 'gym.locations': 1, 'gym.staff_seats': 2, 'gym.gallery_photos': 5 });
  const vendorPro = sims.find(p => p.partnerType === 'vendor' && p.key === 'sim_pro').versions[0];
  assert.deepEqual([vendorPro.entitlements.limits['vendor.products'], vendorPro.entitlements.features['vendor.purchases'], vendorPro.entitlements.features['vendor.pos_sales']], [500, true, true], 'each tier includes the one below');
  const offered = await api('GET', '/partner/plans', claimsOf(P.vendor, 'vendor'));
  assert.deepEqual(offered.body.plans.map(p => p.key), ['free'], 'partners are never shown a proposal');
  assert.deepEqual((await post('/requests', { kind: 'plan_version_publish', payload: { versionId: gymBasic.id }, reason: 'Publish a proposal' })).body, { error: 'simulation_plan' });
  assert.deepEqual((await post('/requests', { kind: 'default_plan_set', payload: { planId: sims[0].id }, reason: 'Default a proposal' })).body, { error: 'simulation_plan' });
  await assert.rejects(db('PartnerPlan').where({ id: sims[0].id }).update({ isDefault: true }), /partner_plan_(simulation_not_default_ck|default_uq)/);
});

// ── Cache ───────────────────────────────────────────────────────────────────

test('cache: answers are reused briefly, dropped on any approved change, and never kept past a start or end date', async () => {
  const t = await user('trainer');
  let clock = Date.now();
  const svc = createPartnerPlanService({ db, now: () => new Date(clock) });
  const a = await svc.resolveCached('trainer', t);
  const b = await svc.resolveCached('trainer', t);
  assert.equal(a, b, 'the second read is the same object: no query was made');
  assert.deepEqual({ hits: svc.cacheStats().hits, misses: svc.cacheStats().misses, ttl: svc.cacheStats().ttlMs }, { hits: 1, misses: 1, ttl: RESOLVE_CACHE_MS });
  assert.equal(RESOLVE_CACHE_MS, 30_000, 'the longest another server process can serve an old answer');
  // A draft preview is cached separately from the real plan.
  const sim = await db('PartnerPlanVersion').where({ id: 'pplan_trainer_sim_basic_v1' }).first('id');
  const p = await svc.resolveCached('trainer', t, { previewVersionId: sim.id });
  assert.notEqual(p, a);
  assert.equal(p.preview.planKey, 'sim_basic');
  // After the time limit the answer is read again.
  clock += RESOLVE_CACHE_MS + 1;
  assert.notEqual(await svc.resolveCached('trainer', t), a);
  // invalidate() drops everything in this process.
  const c = await svc.resolveCached('trainer', t);
  svc.invalidate();
  assert.notEqual(await svc.resolveCached('trainer', t), c);

  // An approval through the API invalidates the shared service's cache: the next read sees the change at once.
  const first = await partnerPlanService.resolveCached('trainer', t);
  assert.equal(first.plan.key, 'free');
  const own = await db('PartnerPlanVersion as v').join('PartnerPlan as pl', 'pl.id', 'v.planId').where('pl.key', 'like', 'ps_own_%').where('v.status', 'approved').first('v.id');
  await approved('subscription_grant', { subjectType: 'trainer', subjectId: t, planVersionId: own.id, source: 'promo', endsAt: new Date(Date.now() + 10_000).toISOString() }, { reason: 'Ten-second promotion' });
  const second = await partnerPlanService.resolveCached('trainer', t);
  assert.notEqual(second.plan.key, 'free', 'no waiting for the cache to run out');
  // …and it is not kept past the promotion's end, although the time limit is longer.
  assert.ok(second.nextChangeAt && new Date(second.nextChangeAt).getTime() - Date.now() <= 10_000);
  const timed = createPartnerPlanService({ db, now: () => new Date(clock) });
  clock = Date.now();
  const during = await timed.resolveCached('trainer', t);
  assert.notEqual(during.plan.key, 'free');
  clock += 11_000; // past the end, well inside the 30-second limit
  const afterEnd = await timed.resolveCached('trainer', t);
  assert.equal(afterEnd.plan.key, 'free', 'expired access is not served from the cache');
  // Each kind of approved change clears the cache (counted).
  const before = partnerPlanService.cacheStats().invalidations;
  await approved('override_grant', { subjectType: 'trainer', subjectId: t, key: 'limit:trainer.clients', value: 9, expiresAt: inDays(5) }, { reason: 'Override' });
  await approved('launch_date_set', { date: null }, { reason: 'No change, still clears' });
  assert.ok(partnerPlanService.cacheStats().invalidations >= before + 2);
});

// ── Insights ────────────────────────────────────────────────────────────────

test('insights reconcile with the observations they are made from; who may read them', async () => {
  const today = eatDay(new Date());
  for (const url of ['/insights/overview', '/insights/adoption', '/insights/default-plans', '/insights/observations', '/enforcement-rules']) {
    assert.equal((await api('GET', `${B}${url}`, null)).status, 401, url);
    assert.equal((await api('GET', `${B}${url}`, A.other)).status, 403, url);
    assert.equal((await api('GET', `${B}${url}`, claimsOf(P.vendor, 'vendor'))).status, 403, url);
    assert.equal((await get(url)).status, 200, url);
  }
  delete process.env.PARTNER_COMMERCIAL;
  assert.deepEqual((await get('/insights/overview')).body, { error: 'feature_disabled' });
  process.env.PARTNER_COMMERCIAL = '1';

  const mine = await db('PartnerShadowObservation').whereIn('subjectId', made.users);
  const usage = mine.filter(o => o.kind === 'usage');
  const o = (await get(`/insights/overview?from=${today}&to=${today}&partnerType=trainer`)).body;
  const trainers = usage.filter(x => x.partnerType === 'trainer');
  const allTrainers = await db('PartnerShadowObservation').where({ partnerType: 'trainer', kind: 'usage' }).whereRaw('day = ?', [today]);
  const distinct = rows => new Set(rows.map(r => r.subjectId)).size;
  assert.equal(o.totals.activePartners, distinct(allTrainers), 'active partners = distinct partners with a recorded use');
  assert.equal(o.totals.hypotheticalRestrictions, allTrainers.filter(x => ['would_restrict', 'would_exceed_limit'].includes(x.outcome)).length, 'every hypothetical restriction is a stored observation');
  assert.equal(o.totals.partnersOverBasicLimits, distinct(allTrainers.filter(x => x.outcome === 'would_exceed_limit')));
  assert.equal(o.totals.actualRestrictions, 0);
  assert.deepEqual([o.mode, o.maxMode], ['shadow', 'shadow']);
  assert.ok(o.totals.partnersProtected >= 1 && trainers.length >= 5);
  assert.equal(o.byPartnerType.length, 1);

  const ad = (await get(`/insights/adoption?from=${today}&to=${today}`)).body;
  const pos = ad.features.find(f => f.key === 'vendor.pos_sales');
  const posRows = await db('PartnerShadowObservation').where({ featureKey: 'vendor.pos_sales', kind: 'usage' }).whereRaw('day = ?', [today]);
  assert.deepEqual({ uses: pos.uses, partners: pos.partners }, { uses: posRows.length, partners: distinct(posRows) });
  assert.ok(pos.repeatPartners >= 1, 'the vendor used it more than once');
  const clients = ad.features.find(f => f.key === 'trainer.clients');
  assert.ok(clients.limit.partnersOver >= 1 && clients.limit.highestUsePct >= 140, '7 clients against 5');
  assert.equal(ad.features.find(f => f.key === 'gym.analytics_advanced').uses, 0, 'a planned feature has no use to show');
  assert.equal((await get('/insights/adoption?from=2026-13-40')).body.field, 'from');
  assert.equal((await get('/insights/overview?partnerType=organizer')).body.field, 'partnerType');

  // The detailed rows, filtered, are what the totals were made from.
  const obs = (await get(`/insights/observations?featureKey=trainer.clients&subjectId=${P.trainerBig}`)).body.items;
  assert.ok(obs.length >= 2 && obs.every(x => x.subjectId === P.trainerBig && x.featureKey === 'trainer.clients'));
  assert.ok(obs.every(x => !('body' in x) && !('payload' in x)));

  const csv = await api('GET', `${B}/insights/export?report=adoption&from=${today}&to=${today}`, A.reader);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  assert.match(csv.headers.get('content-disposition'), /fitflex-feature-adoption_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv/);
  assert.ok(String(csv.body).includes('vendor.pos_sales'));
  assert.equal((await get('/insights/export?report=secrets')).body.field, 'report');
});

test('impact simulation and the revenue illustration: nobody\'s plan changes, each partner is counted once, and it says it is an estimate', async () => {
  const counts = async () => Object.fromEntries(await Promise.all(['PartnerSubscription', 'PartnerBillingAccount', 'PartnerSubscriptionEvent', 'PartnerCommercialRequest', 'PaymentRequest', 'AuditLog'].map(async t => [t, Number((await db(t).count('* as n').first()).n)])));
  const before = await counts();
  const basic = await get('/insights/impact?versionId=pplan_trainer_sim_basic_v1');
  assert.equal(basic.status, 200);
  assert.deepEqual({ sim: basic.body.simulationOnly, type: basic.body.version.partnerType, purpose: basic.body.version.purpose, status: basic.body.version.status }, { sim: true, type: 'trainer', purpose: 'simulation', status: 'draft' });
  const row = id => basic.body.partners.find(p => p.subjectId === id);
  assert.deepEqual(row(P.trainerBig).affected.find(a => a.key === 'trainer.clients'), { key: 'trainer.clients', nameEn: 'Active clients', outcome: 'would_exceed_limit', quantity: 7, limit: 5 });
  assert.equal(row(P.trainerBig).status, 'needs_upgrade');
  // The small trainer used the builder (not in Basic) but holds it by a protected arrangement: kept, and shown as protected.
  assert.deepEqual({ status: row(P.trainerSmall).status, prot: row(P.trainerSmall).hasProtectedCommitment, n: row(P.trainerSmall).protectedFeatures >= 1 }, { status: 'keeps_access', prot: true, n: true }, 'the builder is not in Basic, but it was promised: kept, and shown as protected. A refused attempt is not use.');
  assert.ok(!row(P.trainerSmall).affected.some(a => a.key === 'trainer.plan_builder'));
  const t = basic.body.totals;
  assert.equal(t.partners, t.keepAccess + t.needUpgrade);
  assert.equal(t.needUpgrade, basic.body.partners.filter(p => p.status === 'needs_upgrade').length);
  assert.ok(t.protectedCommitments >= 1 && t.overLimits >= 1);
  assert.ok(basic.body.featuresAffected.some(f => f.key === 'trainer.clients' && f.partners >= 1));
  const pro = await get('/insights/impact?versionId=pplan_trainer_sim_pro_v1');
  assert.ok(pro.body.totals.keepAccess >= basic.body.totals.keepAccess, 'a larger plan never fits fewer partners');
  assert.equal(pro.body.partners.find(p => p.subjectId === P.trainerBig).affected.some(a => a.key === 'trainer.clients'), false, '7 clients fit in 100');
  assert.equal((await get('/insights/impact')).body.field, 'versionId');
  assert.equal((await get('/insights/impact?versionId=ppv_nope')).body.field, 'versionId');
  const csv = await api('GET', `${B}/insights/export?report=impact&versionId=pplan_trainer_sim_basic_v1`, A.reader);
  assert.ok(String(csv.body).includes('needs_upgrade') && String(csv.body).includes('trainer.clients (7/5)'));

  // The illustration: prices typed for this calculation only. [TEST FIGURES, not FitFlex prices.]
  const ask = body => api('POST', `${B}/insights/revenue`, A.reader, body);
  const tiers = [{ versionId: 'pplan_trainer_sim_basic_v1', monthlyPriceTzs: 0 }, { versionId: 'pplan_trainer_sim_growth_v1', monthlyPriceTzs: 20_000 }, { versionId: 'pplan_trainer_sim_pro_v1', monthlyPriceTzs: 50_000 }];
  const r = await ask({ tiers, conversionPct: 25 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual({ est: r.body.estimateOnly, actual: r.body.actualRevenueTzs, pct: r.body.conversionPct }, { est: true, actual: 0, pct: 25 });
  const tr = r.body.byPartnerType.find(x => x.partnerType === 'trainer');
  assert.equal(tr.tiers.reduce((n, x) => n + x.partnersFitting, 0) + tr.beyondEveryTier, tr.partners, 'every partner is in exactly one place');
  assert.equal(tr.tiers[0].prospects, 0, 'a free tier is nobody\'s subscription');
  assert.equal(tr.estimatedMonthlyTzs, Math.round((tr.tiers[1].prospects * 20_000 + tr.tiers[2].prospects * 50_000) * 0.25));
  assert.equal(tr.estimatedAnnualTzs, tr.estimatedMonthlyTzs * 12);
  assert.ok(r.body.notes.includes('usage_is_not_willingness_to_pay') && r.body.notes.includes('each_partner_counted_once'));
  assert.equal((await ask({ tiers, conversionPct: 0 })).body.estimatedMonthlyTzs, 0);
  assert.equal((await ask({ tiers, conversionPct: 140 })).body.field, 'conversionPct');
  assert.equal((await ask({ tiers: [], conversionPct: 10 })).body.field, 'tiers');
  assert.equal((await ask({ tiers: [{ versionId: 'pplan_trainer_sim_basic_v1', monthlyPriceTzs: -5 }], conversionPct: 10 })).body.field, 'monthlyPriceTzs');
  // Nothing was written by any of it, and no price was kept.
  assert.deepEqual(await counts(), before);
  assert.equal((await db('PartnerPlanVersion').where({ id: 'pplan_trainer_sim_growth_v1' }).first()).priceTzs, 0, 'the typed price was stored nowhere');
  assert.equal((await api('GET', '/me/partner-plan', claimsOf(P.trainerBig, 'trainer'))).body.restrictionsApplied, false);
});

// ── Ownership, retention, and what never happens ────────────────────────────

test('an owner who has left every gym keeps their account and history and is listed for review; detailed rows are cleared after the retention period', async () => {
  const g = await gym('PS Leaving Gym');
  const leaver = await user('gym_operator', { gymIds: [g] });
  const plan = await db('PartnerPlanVersion as v').join('PartnerPlan as pl', 'pl.id', 'v.planId').where('pl.partnerType', 'gym').where('pl.isDefault', true).whereNull('v.effectiveTo').first('v.id');
  await approved('billing_owner_set', { gymId: g, ownerUserId: leaver }, { reason: 'Sole owner' }); // P7.0 §2: a grant needs a designated owner
  const grant = await approved('subscription_grant', { subjectType: 'gym_owner', subjectId: leaver, planVersionId: plan.id, source: 'comp', endsAt: inDays(30) }, { reason: 'Owner agreement' });
  let o = (await get('/overview')).body;
  const check = () => o.beforeEnforcement.find(c => c.check === 'owner_accounts_without_gyms');
  assert.ok(!check().detail.accounts.some(a => a.subjectId === leaver));
  await db('User').where({ id: leaver }).update({ gymIds: [] });
  o = (await get('/overview')).body;
  assert.equal(check().ok, false);
  assert.ok(check().detail.accounts.some(a => a.subjectId === leaver), 'identified for administrative review');
  // Nothing was moved or removed: the subscription, the account and the history are where they were.
  assert.equal((await db('PartnerSubscription').where({ id: grant.targetId }).first()).status, 'active');
  assert.ok((await db('PartnerSubscriptionEvent').where({ subjectId: leaver })).length >= 2);
  const view = (await get(`/partners/gym_owner/${leaver}`)).body;
  assert.deepEqual([view.gyms.length, view.subscriptions.length], [0, 1]);
  const used = await observe(claimsOf(leaver, 'gym_operator'), 'gym.locations', { dedupe: 'left' });
  assert.equal(used.quantity, 0, 'location use follows the gyms they have now');

  // Retention: detailed rows older than the period go; the daily totals stay.
  const old = eatDay(new Date(Date.now() - (SHADOW_RETENTION_DAYS + 5) * DAY));
  await db('PartnerShadowObservation').insert({ id: uid('pso'), at: new Date(Date.now() - (SHADOW_RETENTION_DAYS + 5) * DAY), day: old, subjectType: 'vendor', subjectId: P.vendor, partnerType: 'vendor', featureKey: 'vendor.stock', kind: 'usage', outcome: 'within_plan', mode: 'shadow', dedupeKey: uid('old') });
  await db('PartnerShadowDaily').insert({ day: old, subjectType: 'vendor', subjectId: P.vendor, partnerType: 'vendor', featureKey: 'vendor.stock', kind: 'usage', outcome: 'within_plan', events: 1 });
  const kept = (await db('PartnerShadowObservation').where({ subjectId: P.vendor })).length;
  const r = await partnerShadowService.retention();
  assert.ok(r.removed >= 1);
  assert.equal((await db('PartnerShadowObservation').where({ subjectId: P.vendor })).length, kept - 1, 'only the old row went');
  assert.equal((await db('PartnerShadowDaily').where({ subjectId: P.vendor, day: old })).length, 1, 'the total for that day is kept');
  assert.equal(SHADOW_RETENTION_DAYS, 90);
});

test('nothing was charged, restricted or made billable', async () => {
  assert.equal(Number((await db('PaymentRequest').count('* as n').first()).n), paymentRequestsBefore, 'no payment request was created');
  // P4 added the billing tables (all switches off here). Nothing in this module writes to them: no charge, invoice or
  // payment notice exists for any partner of this file.
  const accountsHere = await db('PartnerBillingAccount').whereIn('subjectId', made.users).pluck('id');
  for (const table of ['PartnerCharge', 'PartnerInvoice', 'PartnerPaymentNotice', 'PartnerCreditEntry']) {
    assert.equal(Number((await db(table).whereIn('billingAccountId', accountsHere.length ? accountsHere : ['-']).count('* as n').first()).n), 0, `${table} has no row for these partners`);
  }
  // P4c added the usage ledger (PARTNER_USAGE off here). A shadow observation is never a consumption record: no usage
  // entry exists for these partners and none anywhere comes from the shadow observer.
  assert.equal(Number((await db('PartnerUsageEvent').whereIn('billingAccountId', accountsHere.length ? accountsHere : ['-']).count('* as n').first()).n), 0, 'no usage entry for these partners');
  assert.equal(Number((await db('PartnerUsageEvent').where('sourceSystem', 'ilike', '%shadow%').count('* as n').first()).n), 0, 'shadow observations are never consumption');
  const modes = await db('PartnerShadowObservation').distinct('mode');
  assert.deepEqual(modes.map(m => m.mode), ['shadow']);
  assert.equal((await get('/insights/overview')).body.totals.actualRestrictions, 0);
  // Every partner in this file can still do everything they could: the operational default, or more.
  for (const [id, type] of [[P.ownerA, 'gym_operator'], [P.ownerB, 'gym_operator'], [P.vendor, 'vendor'], [P.trainerSmall, 'trainer']]) {
    const r = await api('GET', '/me/partner-plan', claimsOf(id, type));
    assert.equal(r.status, 200);
    assert.equal(r.body.restrictionsApplied, false);
    assert.ok(Object.values(r.body.entitlements.features).filter(v => v === true).length >= 5);
  }
  const cols = (await db.raw("select column_name from information_schema.columns where table_name = 'PartnerShadowObservation'")).rows.map(r => r.column_name);
  assert.ok(!cols.some(c => /body|payload|member|customer|phone|email|name|amount|price/i.test(c)), 'the observation table has nowhere to put personal or payment data');
});

test('P4c: a failed observation keeps only a short code — never the message, a payload, credentials or personal data', async () => {
  const { safeErrorCode } = await import('../src/shared/safe-error.mjs');
  const leaky = [
    Object.assign(new Error('duplicate key value violates unique constraint: Key (email)=(asha@example.test) already exists'), { code: '23505' }),
    Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2'), { code: 'ECONNREFUSED' }),
    new TypeError("Cannot read properties of undefined (reading 'phone') for +255700000001"),
    new Error('Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig'),
    Object.assign(new Error('x'), { code: 'not a code; DROP TABLE' }),
    'plain string with token=abc',
    null,
  ];
  assert.deepEqual(leaky.map(safeErrorCode), ['pg_23505', 'sys_ECONNREFUSED', 'TypeError', 'Error', 'Error', 'unknown', 'unknown']);
  const warnings = [];
  await db('PartnerShadowFailureDaily').where({ featureKey: 'trainer.schedule' }).del();
  for (const err of leaky.slice(0, 4)) {
    const svc = createPartnerShadowService({ db, verifyToken: verify, logger: { warn: m => warnings.push(m) }, plans: { ...partnerPlanService, resolveCached: async () => { throw err; } } });
    await svc.observe({ claims: claimsOf(P.trainerSmall, 'trainer'), featureKey: 'trainer.schedule' });
  }
  // observe() counts a failure without waiting for it. Wait for all four here: one landing after the cleanup below
  // would be counted by the next test.
  const counted = async () => Number((await db('PartnerShadowFailureDaily').where({ featureKey: 'trainer.schedule' }).sum('count as n').first()).n);
  for (let i = 0; i < 100 && (await counted()) < 4; i += 1) await sleep(20);
  assert.equal(await counted(), 4);
  const stored = await db('PartnerShadowFailureDaily').where({ featureKey: 'trainer.schedule' }).pluck('lastError');
  const everything = JSON.stringify([warnings, stored]);
  for (const secret of ['asha@example.test', 'hunter2', '+255700000001', 'eyJhbGci', '10.0.0.5', P.trainerSmall]) assert.equal(everything.includes(secret), false, secret);
  assert.ok(stored.every(v => /^[A-Za-z0-9_]{1,60}$/.test(v)));
  // The database itself refuses anything that is not a code.
  await assert.rejects(db('PartnerShadowFailureDaily').insert({ day: '2026-01-01', featureKey: 'trainer.schedule', count: 1, lastError: 'Key (email)=(asha@example.test)' }), /partner_shadow_failure_code_ck/);
  await db('PartnerShadowFailureDaily').where({ featureKey: 'trainer.schedule' }).del();
});

test('P4c BL-34: failed observations at the alert level raise one operations exception a day (emailed by the staff alerts); below it, earlier ones are cleared', async () => {
  const raised = []; const cleared = [];
  const ops = { raise: async e => raised.push(e), clear: async k => cleared.push(k), liveKeys: async () => ['partner_shadow_failures:2026-01-01'] };
  await db('PartnerShadowFailureDaily').where({ featureKey: 'trainer.profile' }).del();
  // Other tests in this file count failures today too: the level is set three above what is already there.
  const level = ((await partnerShadowService.failureHealth()).failedToday ?? 0) + 3;
  process.env.PARTNER_SHADOW_FAILURE_ALERT = String(level);
  try {
    for (let i = 0; i < 2; i += 1) await partnerShadowService.countFailure('trainer.profile', 'pg_57014');
    let r = await partnerShadowService.healthCheck(ops);
    assert.deepEqual([r.alert, raised.length, cleared], [false, 0, ['partner_shadow_failures:2026-01-01']]);
    await partnerShadowService.countFailure('trainer.profile', 'pg_57014');
    r = await partnerShadowService.healthCheck({ ...ops, liveKeys: async () => [] });
    assert.equal(r.alert, true);
    assert.equal(raised.length, 1);
    const e = raised[0];
    assert.deepEqual([e.type, e.severity, e.dedupeKey.startsWith('partner_shadow_failures:'), e.detail.alertThreshold], ['partner_shadow_failures', 'high', true, level]);
    assert.ok(e.detail.features.some(f => f.featureKey === 'trainer.profile' && f.lastError === 'pg_57014'));
    assert.ok(/^[\w .()]+$/.test(e.title), 'counts and words only');
  } finally {
    delete process.env.PARTNER_SHADOW_FAILURE_ALERT;
    await db('PartnerShadowFailureDaily').where({ featureKey: 'trainer.profile' }).del();
  }
  // Registered with operations, and asleep while the module is off.
  const { opsService } = await import('../src/bootstrap/services.mjs');
  const status = await opsService.jobStatus();
  assert.ok(JSON.stringify(status).includes('partner-shadow-health'));
});
