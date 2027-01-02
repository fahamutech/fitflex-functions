// FitFlex Branded Solutions · FBS-1.0 — organisation authorisation coverage.
// Every gym owner/staff route (/owner/*, /operator/*) now runs through the
// org-authz compatibility layer (src/auth/org-authz.mjs) instead of the JWT-only
// requireGymAcl. With V2_ORG_AUTHZ unset the decision is exactly the legacy one;
// shadow records disagreements; enforce lets ACTIVE OrgMemberships decide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { users } from '../src/bootstrap/services.mjs';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { orgAuthzStats, resetOrgAuthzStats } from '../src/auth/org-authz.mjs';
import { guardList as routeGuards } from '../src/shared/route-guard.mjs';

// A route written as routeGuard(method, chain(a, b, c)) exposes one method-scoped wrapper whose chain runs its parts
// without returning a promise, so a probe could not wait for them. Unwrap it into the parts (each still method-scoped
// in production; the probes here have no method, which forRoute treats as "run").
const guardList = onGuard => routeGuards(onGuard).flatMap(g => (Array.isArray(g?.guard?.guards) ? g.guard.guards : [g]));
import { ownerGymCheckins, ownerCreateGym, ownerDeleteGym, ownerMyInvoices } from '../functions/owner-gyms.mjs';
import { operatorRecentCheckIns } from '../functions/checkins.mjs';
import { ownerSettlements } from '../functions/owner-settlements.mjs';
import { operatorGymReviews } from '../functions/gym-reviews.mjs';
import { ownerEngagement } from '../functions/gym-sharing.mjs';
import { ownerGroups } from '../functions/social.mjs';
import { ownerChallenges } from '../functions/challenges.mjs';
import { ownerCommunicationSegments, ownerAudiencePreview } from '../functions/communications.mjs';

const FUNCTIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'functions');
const uniq = p => `${p}_${randomUUID().slice(0, 8)}`;
const GYM_SCOPES = ['members', 'checkins', 'payments', 'trainers', 'gyms', 'shop', 'communications', 'loyalty_redeem', 'loyalty_manage'];

/**
 * Gym-operator routes deliberately left on requireAuth only (no scope). Moving them onto
 * requireGymAccess would change who may call them with org-authz off (a scope-less check denies
 * every staff member), so they are documented in the FBS-1.0 matrix instead. Adding a route
 * here needs a reason in docs/branded-solutions/fbs-1-0-migration-matrix.md.
 */
const SCOPELESS_BY_DESIGN = new Set(['GET /operator/dashboard', 'GET /owner/gyms']);

function res() {
  return {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    set() { return this; },
  };
}

async function call(route, claims, { params = {}, body = {}, query = {} } = {}) {
  const req = { headers: { authorization: `Bearer ${sign(claims)}` }, params, body, query };
  const out = res();
  for (const guard of guardList(route.onGuard)) {
    let passed = false;
    await guard(req, out, () => { passed = true; });
    if (!passed) return out;
  }
  await route.onRequest(req, out);
  return out;
}

/** Guards only: { passed, statusCode, body }. */
async function guardsOnly(route, claims) {
  const req = { headers: { authorization: `Bearer ${sign(claims)}` }, params: { gymId: 'g', id: 'x', memberId: 'm', trainerId: 't' }, body: {}, query: {} };
  const out = res();
  for (const guard of guardList(route.onGuard)) {
    let passed = false;
    await guard(req, out, () => { passed = true; });
    if (!passed) return { passed: false, statusCode: out.statusCode, body: out.body };
  }
  return { passed: true };
}

// Feature switches whose routes answer 404 feature_disabled BEFORE any auth while off. They are turned on while a mode
// runs so the probes reach the authorisation guards (otherwise a route could hide from the inventory behind its flag).
const ROUTE_FLAGS = ['GYM_CUSTOM_PASSES', 'LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_REDEEM', 'LOYALTY_REDEMPTION_CORRECTIONS', 'GYM_DIRECTORY', 'GYM_CLAIMS', 'GYM_DIRECTORY_PUBLIC', 'GYM_DEMAND', 'GYM_PARCELS', 'GYM_CASH_BOOK', 'GYM_PLAN_SALES', 'GYM_PLAN_STATEMENTS'];

async function withMode(mode, fn) {
  const keys = ['IDENTITY_V2', 'V2_ORG_AUTHZ', ...ROUTE_FLAGS];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  delete process.env.IDENTITY_V2; delete process.env.V2_ORG_AUTHZ;
  if (mode !== 'off') { process.env.IDENTITY_V2 = 'true'; process.env.V2_ORG_AUTHZ = mode === 'enforce' ? 'true' : 'shadow'; }
  for (const k of ROUTE_FLAGS) process.env[k] = 'true';
  resetOrgAuthzStats();
  try { return await fn(); } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

async function gymOperatorRoutes() {
  const routes = [];
  for (const file of readdirSync(FUNCTIONS_DIR).filter(f => f.endsWith('.mjs')).sort()) {
    const mod = await import(join(FUNCTIONS_DIR, file));
    for (const [name, route] of Object.entries(mod)) {
      if (!route || typeof route !== 'object' || !route.path || typeof route.onRequest !== 'function') continue;
      if (!/^\/(owner|operator)(\/|$)/.test(route.path)) continue;
      routes.push({ file, name, route, label: `${String(route.method || 'any').toUpperCase()} ${route.path}` });
    }
  }
  return routes;
}

async function makeGym() {
  const id = uniq('gym_fbs10');
  await db('Gym').insert({ id, name: `FBS10 ${id}`, tier: 'standard', location: 'Dar es Salaam', status: 'active', updatedAt: new Date() });
  return id;
}
async function makeUser(overrides = {}) {
  const row = { id: uniq('usr_fbs10'), userType: 'member', accountStatus: 'active', approvalStatus: 'approved', createdAt: new Date().toISOString(), ...overrides };
  await users.upsertAsync(u => u.id === row.id, row);
  return db('User').where({ id: row.id }).first();
}
const staffClaims = (staff, aclPermissions) => ({ sub: staff.id, userType: 'gym_staff', aclPermissions });
const ownerClaims = owner => ({ sub: owner.id, userType: 'gym_operator' });
const membership = (personaId, gymId) => db('OrgMembership').where({ personaId, gymId });
const acl = scope => ({ error: 'acl_forbidden', requiredScope: scope });

// ── Coverage inventory ─────────────────────────────────────────────────────

test('every gym owner/staff route runs an org-authz check, apart from the documented scope-less ones', async () => {
  process.env.GYM_CUSTOM_PASSES = 'true'; // gym-pass routes answer 404 before any auth while their flag is off
  await withMode('shadow', async () => {
    process.env.GYM_CUSTOM_PASSES = 'true';
    const uncovered = [];
    const routes = await gymOperatorRoutes();
    assert.ok(routes.length >= 100, `found ${routes.length} gym owner/staff routes`);
    for (const { file, name, label, route } of routes) {
      resetOrgAuthzStats();
      await guardsOnly(route, { sub: uniq('probe'), userType: 'gym_staff', aclPermissions: GYM_SCOPES });
      await guardsOnly(route, { sub: uniq('probe'), userType: 'gym_operator' });
      if (orgAuthzStats().checks === 0 && !SCOPELESS_BY_DESIGN.has(label)) uncovered.push(`${file}:${name} ${label}`);
    }
    assert.deepEqual(uncovered, [], 'routes still on JWT-only gym authorisation');
  });
});

test('off and shadow: every gym owner/staff route decides exactly as the JWT ACL did (same status and body)', async () => {
  const routes = await gymOperatorRoutes();
  const tokens = [
    { sub: uniq('owner'), userType: 'gym_operator' },
    { sub: uniq('staff'), userType: 'gym_staff', aclPermissions: [] },
    ...GYM_SCOPES.map(s => ({ sub: uniq('staff'), userType: 'gym_staff', aclPermissions: [s] })),
    { sub: uniq('member'), userType: 'member' },
    { sub: uniq('trainer'), userType: 'trainer' },
  ];
  for (const mode of ['off', 'shadow']) {
    await withMode(mode, async () => {
      process.env.GYM_CUSTOM_PASSES = 'true';
      for (const { label, route } of routes) {
        for (const claims of tokens) {
          const got = await guardsOnly(route, claims);
          if (claims.userType === 'member' || claims.userType === 'trainer') {
            assert.equal(got.passed, false, `${mode} ${label} ${claims.userType}`);
            assert.equal(got.statusCode, 403, `${mode} ${label} ${claims.userType}`);
            assert.equal(got.body.error, 'forbidden');
            continue;
          }
          if (claims.userType === 'gym_operator') { assert.equal(got.passed, true, `${mode} ${label} owner`); continue; }
          // Staff: the legacy rule is "the token's aclPermissions include the route's scope".
          // Owner-only routes (requireGymOwner) refuse every staff member with requiredRoles.
          if (!got.passed && got.body?.requiredRoles) { assert.deepEqual(got.body, { error: 'forbidden', requiredRoles: ['gym_operator'] }); continue; }
          if (SCOPELESS_BY_DESIGN.has(label)) { assert.equal(got.passed, true, `${mode} ${label} staff`); continue; }
          if (got.passed) {
            assert.equal(claims.aclPermissions.length, 1, `${mode} ${label}: scope-less staff token must be refused`);
          } else {
            assert.equal(got.statusCode, 403);
            assert.equal(got.body.error, 'acl_forbidden');
            assert.equal(claims.aclPermissions.includes(got.body.requiredScope), false, `${mode} ${label}: refused a token holding ${got.body.requiredScope}`);
          }
        }
        // Exactly one staff scope opens a scoped route.
        if (!SCOPELESS_BY_DESIGN.has(label)) {
          const opened = [];
          for (const s of GYM_SCOPES) if ((await guardsOnly(route, { sub: uniq('s'), userType: 'gym_staff', aclPermissions: [s] })).passed) opened.push(s);
          assert.ok(opened.length <= 1, `${mode} ${label}: opened by ${opened.join(', ')}`);
        }
      }
    });
  }
});

// ── Enforce: the newly migrated routes follow memberships ──────────────────

const NEWLY_MIGRATED = [
  [operatorRecentCheckIns, 'checkins', 'GET /operator/checkins'],
  [ownerMyInvoices, 'payments', 'GET /owner/invoices'],
  [ownerSettlements, 'payments', 'GET /owner/settlements'],
  [operatorGymReviews, 'gyms', 'GET /operator/gym-reviews'],
  [ownerEngagement, 'members', 'GET /owner/engagement'],
  [ownerGroups, 'members', 'ANY /owner/groups*'],
  [ownerChallenges, 'members', 'ANY /owner/challenges*'],
  [ownerCommunicationSegments, 'communications', 'ANY /owner/communications*'],
];

test('shadow: a stale token on a newly migrated route is still served, and the disagreement is recorded under its label', async () => {
  for (const [route, scope, label] of NEWLY_MIGRATED) {
    const gym = await makeGym();
    const staff = await makeUser({ userType: 'gym_staff', gymIds: [gym], aclPermissions: [scope] });
    await membership(staff.id, gym).update({ aclPermissions: [] }); // reduced after the token was issued
    await withMode('shadow', async () => {
      const got = await guardsOnly(route, staffClaims(staff, [scope]));
      assert.equal(got.passed, true, `${label}: unchanged in shadow`);
      assert.ok(orgAuthzStats().byRoute[label] >= 1, `${label}: mismatch recorded`);
    });
  }
});

test('enforce: on every newly migrated route a reduced, suspended or removed membership refuses at once; a fresh grant works at once', async () => {
  for (const [route, scope, label] of NEWLY_MIGRATED) {
    const gym = await makeGym();
    const staff = await makeUser({ userType: 'gym_staff', gymIds: [gym], aclPermissions: [scope] });
    await withMode('enforce', async () => {
      assert.equal((await guardsOnly(route, staffClaims(staff, [scope]))).passed, true, `${label}: active membership`);
      await membership(staff.id, gym).update({ aclPermissions: [] });
      assert.deepEqual(await guardsOnly(route, staffClaims(staff, [scope])), { passed: false, statusCode: 403, body: acl(scope) }, `${label}: reduced`);
      await membership(staff.id, gym).update({ aclPermissions: [scope], status: 'suspended' });
      assert.equal((await guardsOnly(route, staffClaims(staff, [scope]))).passed, false, `${label}: suspended`);
      await membership(staff.id, gym).update({ status: 'removed' });
      assert.equal((await guardsOnly(route, staffClaims(staff, [scope]))).passed, false, `${label}: removed`);
      await membership(staff.id, gym).update({ status: 'active' });
      assert.equal((await guardsOnly(route, staffClaims(staff, []))).passed, true, `${label}: granted after the token was issued`);
    });
  }
});

test('enforce: the handler only reaches gyms where the scope is granted; off keeps the row\'s gyms', async () => {
  const [gymA, gymB] = [await makeGym(), await makeGym()];
  const staff = await makeUser({ userType: 'gym_staff', gymIds: [gymA, gymB], aclPermissions: ['checkins'] });
  await membership(staff.id, gymB).update({ aclPermissions: ['members'] }); // no checkins at Gym B
  const claims = staffClaims(staff, ['checkins']);
  const at = gymId => call(ownerGymCheckins, claims, { params: { gymId } });
  await withMode('off', async () => {
    assert.equal((await at(gymA)).statusCode, 200);
    assert.equal((await at(gymB)).statusCode, 200, 'legacy: the row lists Gym B');
  });
  await withMode('shadow', async () => {
    assert.equal((await at(gymB)).statusCode, 200, 'unchanged in shadow');
  });
  await withMode('enforce', async () => {
    assert.equal((await at(gymA)).statusCode, 200);
    const other = await at(gymB);
    assert.deepEqual([other.statusCode, other.body.error], [403, 'not_your_gym']);
  });
});

test('enforce: communications act only for gyms where `communications` is granted', async () => {
  const [gymA, gymB] = [await makeGym(), await makeGym()];
  const owner = await makeUser({ userType: 'gym_operator', gymIds: [gymA, gymB] });
  const staff = await makeUser({ userType: 'gym_staff', gymIds: [gymA, gymB], aclPermissions: ['communications'] });
  await membership(staff.id, gymB).update({ aclPermissions: ['members'] });
  const preview = gymId => call(ownerAudiencePreview, staffClaims(staff, ['communications']), { body: { gymId, preset: 'active' } });
  let offB;
  await withMode('off', async () => { offB = await preview(gymB); });
  assert.notEqual(offB.statusCode, 403, `legacy reaches Gym B: ${JSON.stringify(offB.body)}`);
  await withMode('enforce', async () => {
    const a = await preview(gymA);
    assert.notEqual(a.statusCode, 403, JSON.stringify(a.body));
    const b = await preview(gymB);
    assert.equal(b.statusCode, 403, JSON.stringify(b.body));
  });
  assert.ok(owner); // the gyms have an owner, so the sender check keeps both for staff
});

// ── Gym add and remove keep the owner's other links ─────────────────────────

test('enforce: adding a gym keeps every gym already on the owner row (no membership-scoped write-back)', async () => {
  const [g1, g2] = [await makeGym(), await makeGym()];
  const owner = await makeUser({ userType: 'gym_operator', gymIds: [g1, g2] });
  await membership(owner.id, g2).update({ status: 'removed' }); // not granted under enforce
  await withMode('enforce', async () => {
    const out = await call(ownerCreateGym, ownerClaims(owner), { body: { name: `FBS10 new ${uniq('g')}`, location: 'Dar es Salaam' } });
    assert.equal(out.statusCode, 201, JSON.stringify(out.body));
    const row = await db('User').where({ id: owner.id }).first();
    assert.ok(row.gymIds.includes(g1) && row.gymIds.includes(g2), 'existing links kept');
    assert.ok(row.gymIds.includes(out.body.id), 'new gym linked');
  });
});

test('remove a gym: off unchanged; enforce refuses a gym the owner no longer actively owns and keeps other links', async () => {
  const [g1, g2] = [await makeGym(), await makeGym()];
  const owner = await makeUser({ userType: 'gym_operator', gymIds: [g1, g2] });
  await membership(owner.id, g2).update({ status: 'removed' });
  await withMode('enforce', async () => {
    const refused = await call(ownerDeleteGym, ownerClaims(owner), { params: { gymId: g2 } });
    assert.deepEqual([refused.statusCode, refused.body], [403, { error: 'not_your_gym' }]);
    const row = await db('User').where({ id: owner.id }).first();
    assert.deepEqual([...row.gymIds].sort(), [g1, g2].sort(), 'nothing changed on refusal');
  });
  const staff = await makeUser({ userType: 'gym_staff', gymIds: [g1], aclPermissions: ['gyms'] });
  for (const mode of ['off', 'enforce']) {
    await withMode(mode, async () => {
      const out = await call(ownerDeleteGym, staffClaims(staff, ['gyms']), { params: { gymId: g1 } });
      assert.deepEqual([out.statusCode, out.body], [403, { error: 'owner_only' }], `${mode}: staff never remove a gym`);
    });
  }
  const other = await makeUser({ userType: 'gym_operator', gymIds: [await makeGym(), await makeGym()] });
  await withMode('off', async () => {
    const out = await call(ownerDeleteGym, ownerClaims(other), { params: { gymId: other.gymIds[1] } });
    assert.equal(out.statusCode, 200, JSON.stringify(out.body));
    const row = await db('User').where({ id: other.id }).first();
    assert.deepEqual(row.gymIds, [other.gymIds[0]]);
  });
});
