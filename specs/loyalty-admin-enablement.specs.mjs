// FitFlex Rewards (Loyalty) · M1 — admin gym enablement (GET/PUT /admin/loyalty/gyms/:gymId/enablement), the flags in
// front of it, the ACL scopes, staff-permission backward compatibility and the code-level financial boundary.
// Routes are mounted the way bfast does, against the real Postgres store (isolated CI database only).
// docs/loyalty-m1-foundation.md §6–§9.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign, requireGymAcl, requireAcl } from '../src/auth/jwt.mjs';
import { ensureInit } from '../functions/index.mjs';
import { PORTAL_ACL_SCOPES } from '../src/services/portal-user-service.mjs';
import { GYM_STAFF_ACL_SCOPES } from '../src/services/owner-staff-service.mjs';
import { LOYALTY_FLAGS } from '../src/shared/feature-flags.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty admin specs run only with FITFLEX_USE_CI_DB=1');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const OTHER_FLAGS = ['GYM_COMMERCE_GATE'];
const made = { users: [], gyms: [] };
let server; let base;

async function gym(extra = {}) {
  const id = uid('gym_lya');
  await db('Gym').insert({ id, name: `Loyalty Admin Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date(), ...extra });
  made.gyms.push(id);
  // A commercially active gym (synthetic), as the gym gate needs for turning Loyalty on.
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  return id;
}
async function user(userType, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName: `Loyalty ${userType}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function hit(method, url, claims, body) {
  const headers = { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) };
  const res = await fetch(`${base}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
const url = gymId => `/admin/loyalty/gyms/${gymId}/enablement`;
const C = {};
const enable = (gymId, body = {}, claims = C.admin) => hit('PUT', url(gymId), claims, { enabled: true, reason: 'Technical pilot (test data)', ...body });

before(async () => {
  C.adminId = await user('admin', { portalUser: true, aclPermissions: ['loyalty'] });
  C.admin = { sub: C.adminId, userType: 'admin', portalUser: true, aclPermissions: ['loyalty'] };
  C.superAdmin = { sub: await user('admin'), userType: 'admin' };
  C.adminNoScope = { sub: await user('admin', { portalUser: true, aclPermissions: ['rewards', 'gyms'] }), userType: 'admin', portalUser: true, aclPermissions: ['rewards', 'gyms'] };
  C.member = { sub: await user('member'), userType: 'member' };
  C.gymA = await gym();
  C.owner = { sub: await user('gym_operator', { gymIds: [C.gymA] }), userType: 'gym_operator', gymIds: [C.gymA] };
  C.staffManager = { sub: await user('gym_staff', { gymIds: [C.gymA], aclPermissions: ['loyalty_manage'] }), userType: 'gym_staff', gymIds: [C.gymA], aclPermissions: ['loyalty_manage'] };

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
  for (const f of [...LOYALTY_FLAGS, ...OTHER_FLAGS]) delete process.env[f];
  process.env.LOYALTY = 'true';
});

after(async () => {
  for (const f of [...LOYALTY_FLAGS, ...OTHER_FLAGS]) delete process.env[f];
  // Test teardown only: LoyaltyEvent is append-only; bypassed with session_replication_role in this isolated CI database.
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyEvent').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyGymEnablement').whereIn('gymId', made.gyms).del();
  });
  await db('AuditLog').whereIn('target', made.gyms).where('action', 'loyalty.gym_enablement_changed').del();
  await db('Gym').whereIn('id', made.gyms).del();
  await db('User').whereIn('id', made.users).del();
  await new Promise(resolve => server.close(resolve));
  await db.destroy();
});

// ── Flags ─────────────────────────────────────────────────────────────────────

test('flag off: GET and PUT answer 404 feature_disabled before sign-in, and nothing is written', async () => {
  delete process.env.LOYALTY;
  for (const claims of [null, C.admin, C.superAdmin]) {
    assert.deepEqual(await hit('GET', url(C.gymA), claims), { status: 404, body: { error: 'feature_disabled' } });
    assert.deepEqual(await hit('PUT', url(C.gymA), claims, { enabled: true, reason: 'should not land' }), { status: 404, body: { error: 'feature_disabled' } });
  }
  assert.equal(await db('LoyaltyGymEnablement').where({ gymId: C.gymA }).first(), undefined);
});

test('flag precedence: sub-switches without LOYALTY do not open anything', async () => {
  delete process.env.LOYALTY;
  for (const f of LOYALTY_FLAGS.filter(x => x !== 'LOYALTY')) process.env[f] = 'true';
  assert.equal((await hit('GET', url(C.gymA), C.admin)).status, 404);
  assert.equal((await enable(C.gymA, { allowedCategories: ['direct', 'platform_pass'] })).status, 404);
});

// ── Authorisation ────────────────────────────────────────────────────────────

test('auth: signed-out 401; member, owner and gym staff (even loyalty_manage) 403; admin without `loyalty` 403 acl_forbidden', async () => {
  assert.equal((await hit('GET', url(C.gymA), null)).status, 401);
  for (const claims of [C.member, C.owner, C.staffManager]) {
    assert.equal((await hit('GET', url(C.gymA), claims)).status, 403, claims.userType);
    assert.equal((await enable(C.gymA, {}, claims)).status, 403, claims.userType);
  }
  const r = await hit('GET', url(C.gymA), C.adminNoScope);
  assert.equal(r.status, 403);
  assert.deepEqual(r.body, { error: 'acl_forbidden', requiredScope: 'loyalty' });
  assert.equal((await enable(C.gymA, {}, C.adminNoScope)).status, 403);
  assert.equal(await db('LoyaltyGymEnablement').where({ gymId: C.gymA }).first(), undefined, 'refused calls write nothing');
});

test('auth: an admin with `loyalty` and a super-admin can read', async () => {
  const g = await gym();
  for (const claims of [C.admin, C.superAdmin]) {
    const r = await hit('GET', url(g), claims);
    assert.equal(r.status, 200);
    assert.equal(r.body.enabled, false);
    assert.equal(r.body.version, 0);
    assert.deepEqual(r.body.allowedCategories, []);
    assert.deepEqual(r.body.platformCategories, ['direct']);
    assert.deepEqual(r.body.history, []);
  }
  assert.deepEqual(await hit('GET', url(uid('gym_missing')), C.admin), { status: 404, body: { error: 'gym_not_found' } });
});

test('ACL scopes: admin `loyalty` is grantable; `rewards` (challenge queue) stays separate', () => {
  assert.ok(PORTAL_ACL_SCOPES.includes('loyalty'));
  assert.ok(PORTAL_ACL_SCOPES.includes('rewards'));
});

// ── Enable / change / disable ────────────────────────────────────────────────

test('enable: direct only by default; history, version and audit are written in one go', async () => {
  const g = await gym();
  const r = await enable(g);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.enabled, true);
  assert.equal(r.body.stampsEnabled, true);
  assert.deepEqual(r.body.allowedCategories, ['direct']);
  assert.equal(r.body.version, 1);
  assert.equal(r.body.updatedBy, C.adminId);
  assert.equal(r.body.history.length, 1);
  assert.equal(r.body.history[0].from, null);
  assert.equal(r.body.history[0].to, 'enabled');
  const audit = await db('AuditLog').where({ target: g, action: 'loyalty.gym_enablement_changed' });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor, C.adminId);
  assert.equal(audit[0].before, null);
  assert.deepEqual(audit[0].after, { enabled: true, stampsEnabled: true, allowedCategories: ['direct'] });
  assert.equal(audit[0].reason, 'Technical pilot (test data)');
});

test('change: pause stamps then disable; each change is history; an identical request writes nothing', async () => {
  const g = await gym();
  await enable(g);
  const same = await enable(g);
  assert.equal(same.status, 200);
  assert.equal(same.body.unchanged, true);
  assert.equal(same.body.version, 1);
  const paused = await enable(g, { stampsEnabled: false, reason: 'Pause stamps for checks' });
  assert.equal(paused.body.version, 2);
  assert.equal(paused.body.stampsEnabled, false);
  const off = await hit('PUT', url(g), C.admin, { enabled: false, reason: 'Pilot ended' });
  assert.equal(off.status, 200);
  assert.equal(off.body.enabled, false);
  assert.equal(off.body.version, 3);
  const ev = await db('LoyaltyEvent').where({ entityType: 'enablement', entityId: g }).orderBy('at');
  assert.deepEqual(ev.map(e => [e.fromState, e.toState]), [[null, 'enabled'], ['enabled', 'enabled'], ['enabled', 'disabled']]);
  assert.equal(ev[1].data.stampsEnabled, false, 'the snapshot keeps what changed');
  assert.equal(await db('AuditLog').where({ target: g, action: 'loyalty.gym_enablement_changed' }).count({ n: '*' }).first().then(r => Number(r.n)), 3);
});

test('categories: platform_pass and sponsored need their env switch; trainer is never allowed; a gym cannot widen it', async () => {
  const g = await gym();
  const noEnv = await enable(g, { allowedCategories: ['direct', 'platform_pass'] });
  assert.equal(noEnv.status, 422);
  assert.deepEqual(noEnv.body, { error: 'category_not_available', categories: ['platform_pass'] });
  assert.equal((await enable(g, { allowedCategories: ['sponsored'] })).body.error, 'category_not_available');
  const trainer = await enable(g, { allowedCategories: ['direct', 'trainer'] });
  assert.equal(trainer.status, 422);
  assert.deepEqual(trainer.body.fields, [{ path: 'allowedCategories', code: 'trainer_excluded' }]);
  process.env.LOYALTY_PLATFORM_MEMBERS = 'true';
  const ok = await enable(g, { allowedCategories: ['platform_pass', 'direct'] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.allowedCategories, ['direct', 'platform_pass']);
  assert.deepEqual(ok.body.platformCategories, ['direct', 'platform_pass']);
  assert.equal((await enable(g, { allowedCategories: ['direct', 'sponsored'] })).body.error, 'category_not_available', 'sponsored has its own switch');
  process.env.LOYALTY_SPONSORED_MEMBERS = 'true';
  assert.equal((await enable(g, { allowedCategories: ['direct', 'sponsored'] })).status, 200);
});

test('validation: enabled must be a boolean, a reason of 3–500 characters, known categories only', async () => {
  const g = await gym();
  const codes = async body => (await hit('PUT', url(g), C.admin, body)).body.fields?.map(f => `${f.path}:${f.code}`);
  assert.deepEqual(await codes({ reason: 'ok reason' }), ['enabled:required_boolean']);
  assert.deepEqual(await codes({ enabled: 'yes', reason: 'ok reason' }), ['enabled:required_boolean']);
  assert.deepEqual(await codes({ enabled: true }), ['reason:required']);
  assert.deepEqual(await codes({ enabled: true, reason: 'ab' }), ['reason:length']);
  assert.deepEqual(await codes({ enabled: true, reason: 'x'.repeat(501) }), ['reason:length']);
  assert.deepEqual(await codes({ enabled: true, reason: 'ok reason', allowedCategories: [] }), ['allowedCategories:invalid']);
  assert.deepEqual(await codes({ enabled: true, reason: 'ok reason', allowedCategories: ['vip'] }), ['allowedCategories:invalid']);
  assert.deepEqual(await codes({ enabled: true, reason: 'ok reason', stampsEnabled: 'no' }), ['stampsEnabled:invalid']);
  assert.deepEqual(await codes({ enabled: true, reason: 'ok reason', expectedVersion: -1 }), ['expectedVersion:invalid']);
  assert.equal((await enable(uid('gym_missing'))).body.error, 'gym_not_found');
  assert.equal(await db('LoyaltyGymEnablement').where({ gymId: g }).first(), undefined);
});

test('eligibility: a suspended gym cannot be turned on, but can always be turned off', async () => {
  const g = await gym();
  await enable(g);
  await db('Gym').where({ id: g }).update({ commercialStatus: 'suspended' });
  const r = await enable(g, { stampsEnabled: false, reason: 'try while suspended' });
  assert.equal(r.status, 409);
  assert.deepEqual(r.body, { error: 'gym_not_eligible', code: 'suspended' });
  const off = await hit('PUT', url(g), C.admin, { enabled: false, reason: 'Gym suspended' });
  assert.equal(off.status, 200);
  assert.equal(off.body.enabled, false);
});

test('concurrency: stale expectedVersion is refused; two first-time enables race and one loses', async () => {
  const g = await gym();
  const out = await Promise.all([enable(g, { expectedVersion: 0 }), enable(g, { expectedVersion: 0, reason: 'Second admin at once' })]);
  assert.deepEqual(out.map(r => r.status).sort(), [200, 409]);
  assert.equal(out.find(r => r.status === 409).body.error, 'version_conflict');
  const stale = await enable(g, { expectedVersion: 0, stampsEnabled: false });
  assert.deepEqual(stale.body, { error: 'version_conflict', version: 1 });
  assert.equal((await enable(g, { expectedVersion: 1, stampsEnabled: false })).body.version, 2);
});

test('cross-gym: changing one gym never shows or changes another', async () => {
  const a = await gym();
  const b = await gym();
  await enable(a);
  const rb = await hit('GET', url(b), C.admin);
  assert.equal(rb.body.enabled, false);
  assert.deepEqual(rb.body.history, []);
  await hit('PUT', url(b), C.admin, { enabled: false, reason: 'Record B as off' });
  assert.equal((await hit('GET', url(a), C.admin)).body.enabled, true);
  assert.equal((await hit('GET', url(a), C.admin)).body.history.length, 1);
});

test('client config cannot switch anything on: unknown body fields are ignored', async () => {
  const g = await gym();
  const r = await enable(g, { loyaltyOn: true, LOYALTY_PLATFORM_MEMBERS: true, platformCategories: ['platform_pass'], version: 99 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.allowedCategories, ['direct']);
  assert.deepEqual(r.body.platformCategories, ['direct']);
  assert.equal(r.body.version, 1);
});

// ── Staff permissions: backward compatible (D-R11) ───────────────────────────

function runGuard(guard, user) {
  let code = null; let nextCalled = false;
  guard({ user }, { status(c) { code = c; return this; }, json() { return this; } }, () => { nextCalled = true; });
  return { nextCalled, code };
}

test('staff scopes: existing scopes are unchanged; existing staff gain no Loyalty access; owners keep everything', () => {
  assert.deepEqual(GYM_STAFF_ACL_SCOPES, ['members', 'checkins', 'payments', 'trainers', 'gyms', 'shop', 'communications', 'loyalty_redeem', 'loyalty_manage']);
  const oldStaff = { userType: 'gym_staff', aclPermissions: ['members', 'checkins', 'payments', 'trainers', 'gyms', 'shop', 'communications'] };
  for (const s of ['members', 'checkins', 'payments', 'trainers', 'gyms', 'shop', 'communications']) assert.equal(runGuard(requireGymAcl(s), oldStaff).nextCalled, true, s);
  assert.equal(runGuard(requireGymAcl('loyalty_redeem'), oldStaff).code, 403);
  assert.equal(runGuard(requireGymAcl('loyalty_manage'), oldStaff).code, 403);
  assert.equal(runGuard(requireGymAcl('loyalty_redeem'), { userType: 'gym_staff', aclPermissions: ['loyalty_redeem'] }).nextCalled, true);
  assert.equal(runGuard(requireGymAcl('loyalty_manage'), { userType: 'gym_staff', aclPermissions: ['loyalty_redeem'] }).code, 403, 'redeem does not imply manage');
  assert.equal(runGuard(requireGymAcl('loyalty_manage'), { userType: 'gym_operator' }).nextCalled, true);
  assert.equal(runGuard(requireAcl('loyalty'), { userType: 'admin', portalUser: true, aclPermissions: ['rewards'] }).code, 403);
});

// ── Financial isolation (code boundary, §3.5) ────────────────────────────────

test('financial isolation: Loyalty code writes only Loyalty tables and AuditLog, and never touches check-in, money or settlement code', () => {
  const files = ['src/shared/loyalty-rules.mjs', 'src/services/loyalty-enablement-service.mjs', 'functions/loyalty-admin.mjs'];
  const FORBIDDEN_TABLES = /\b(?:db|trx|q|knex)\(\s*['"](Checkin|Subscription|Payment\w*|\w*Settlement\w*|\w*Payout\w*|GymPass\w*|PassPurchase\w*|B2BBenefitConsumption|PartnerInvoice|PartnerSubscription|Wallet\w*|RewardLedgerEntry|RewardRedemption)['"]/;
  const FORBIDDEN_IMPORTS = /from\s+['"][^'"]*(checkin-service|settlement|payout|payment|azampay|subscription-service|pass-purchase|gym-pass)[^'"]*['"]/i;
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, FORBIDDEN_TABLES, `${f} names a financial or check-in table`);
    assert.doesNotMatch(src, FORBIDDEN_IMPORTS, `${f} imports check-in, payment or settlement code`);
    for (const m of src.matchAll(/\b(?:db|trx|q)\(\s*['"](\w+)['"]\s*\)\s*(?:\.\w+\([^)]*\)\s*)*\.(insert|update|del|delete)\(/g)) {
      assert.ok(m[1].startsWith('Loyalty') || m[1] === 'AuditLog', `${f} writes ${m[1]}`);
    }
  }
  // Nothing outside Loyalty calls into Loyalty yet: no check-in hook, settlement or payment path reaches it in M1.
  const callers = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (rel.endsWith('.mjs') && !/loyalty/.test(e.name) && /loyalty/i.test(fs.readFileSync(path.join(root, rel), 'utf8'))) callers.push(rel);
    }
  };
  walk('src');
  walk('functions');
  assert.deepEqual(callers.sort(), ['src/bootstrap/services.mjs', 'src/services/owner-staff-service.mjs', 'src/services/portal-user-service.mjs', 'src/shared/feature-flags.mjs']);
});
