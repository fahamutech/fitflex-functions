// Acquisition gateway against the CI database: the routes stay closed while ACQUISITION_GATEWAY is off; the public
// config never leaks; the admin change is reasoned, versioned and audited; events are de-duplicated and hold nothing
// about the visitor; a person's own source is first-write-wins and goes with the account; the report adds up; and the
// TestFlight expiry check alerts once per build and threshold.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { createAcquisitionService } from '../src/services/acquisition-service.mjs';
import { createOpsService } from '../src/services/ops-service.mjs';
import { PORTAL_ACL_SCOPES } from '../src/services/portal-user-service.mjs';
import { acquisitionGatewayOn } from '../src/shared/feature-flags.mjs';
import { createRequire } from 'node:module';
import { CONFIG_AUDIT_TARGET, CONFIG_AUDIT_ACTION, DEFAULT_ANDROID_URL, publicDistribution } from '../src/shared/acquisition.mjs';
import { opsService } from '../src/bootstrap/services.mjs';
import * as routes from '../functions/acquisition.mjs';
import * as jobs from '../functions/jobs.mjs';

const migration = createRequire(import.meta.url)('../db/migrations/20270505090000-acquisition-gateway.cjs');

const PLAY = 'https://play.google.com/store/apps/details?id=com.fitflexafrica.mobile';
const TF = 'https://testflight.apple.com/join/AbCd1234';
const STORE = 'https://apps.apple.com/tz/app/fitflex-africa/id6828055385';
const RUN = randomUUID().replace(/-/g, '').slice(0, 10);
const PREFIX = 'usr_acq_spec_';
const uid = tag => `${PREFIX}${tag}_${RUN}`;
const visit = tag => `v${RUN}${tag}`.padEnd(20, '0');
// The report fixture lives in March 2019, where no other spec puts accounts or events.
const AT = new Date('2019-03-10T09:00:00.000Z');
const ACTOR = uid('admin');

let savedConfig;
let savedFlag;
const flag = (value) => { if (value) process.env.ACQUISITION_GATEWAY = 'true'; else delete process.env.ACQUISITION_GATEWAY; };
const service = (opts = {}) => createAcquisitionService({ db, cacheMs: 0, now: () => AT, env: {}, ...opts });

async function wipe() {
  await db('AcquisitionEvent').where('day', '>=', '2019-01-01').andWhere('day', '<=', '2019-12-31').del();
  const ids = await db('User').where('id', 'like', `${PREFIX}%`).pluck('id');
  if (ids.length) {
    await db('Checkin').whereIn('memberId', ids).del();
    await db('PaymentRequest').whereIn('memberId', ids).del();
    await db('User').whereIn('id', ids).del();
  }
  await db('Gym').where('id', 'like', 'gym_acq_spec_%').del();
  await db('OpsException').where({ type: 'testflight_expiry' }).del();
}
async function resetConfig() {
  await db('AppDistributionConfig').where({ id: 'default' }).update({
    androidUrl: null, androidAvailable: false, iosTestflightUrl: null, iosAppStoreUrl: null, iosChannel: 'none', iosAvailable: false,
    maintenanceEn: null, maintenanceSw: null, iosInstructionsEn: null, iosInstructionsSw: null, lastVerifiedAt: null,
    testflightBuildLabel: null, testflightBuildExpiresAt: null, version: 1, updatedBy: null,
  });
}

before(async () => {
  const [{ name }] = (await db.raw('select current_database() as name')).rows;
  assert.match(name, /^fitflex_ci/, 'this spec writes: CI database only');
  savedFlag = process.env.ACQUISITION_GATEWAY;
  savedConfig = await db('AppDistributionConfig').where({ id: 'default' }).first();
  await wipe();
});
after(async () => {
  await wipe();
  if (savedConfig) await db('AppDistributionConfig').where({ id: 'default' }).update(savedConfig);
  await clearAudit();
  if (savedFlag === undefined) delete process.env.ACQUISITION_GATEWAY; else process.env.ACQUISITION_GATEWAY = savedFlag;
});

// AuditLog is append-only; the CI connection alone may clear what a spec wrote.
const clearAudit = () => db('AuditLog').where({ target: CONFIG_AUDIT_TARGET, action: CONFIG_AUDIT_ACTION }).where('actor', 'like', `${PREFIX}%`).del();
const member = (tag, extra = {}) => db('User').insert({ id: uid(tag), userType: 'member', displayName: tag, accountStatus: 'active', createdAt: AT, updatedAt: AT, ...extra });

/** Runs a route as the server would: its guards in order, then the handler. → { status, body, headers }. */
async function call(route, { token, body, query = {}, headers = {} } = {}) {
  const out = { status: 200, body: undefined, headers: {} };
  const res = {
    status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; }, end() { return this; },
    setHeader(k, v) { out.headers[k.toLowerCase()] = v; }, set(k, v) { out.headers[k.toLowerCase()] = v; return this; },
  };
  const req = {
    method: String(route.method).toUpperCase(), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    params: {}, query, body, socket: { remoteAddress: `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
  };
  for (const guard of guardList(route.onGuard)) {
    let advanced = false;
    await guard(req, res, () => { advanced = true; });
    if (!advanced) return out;
  }
  await route.onRequest(req, res);
  return out;
}

// ── Dormant ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('the flag is off by default and `growth` is a portal scope', () => {
  flag(false);
  assert.equal(acquisitionGatewayOn(), false);
  for (const v of ['1', 'true', 'on', 'yes', ' TRUE ']) { process.env.ACQUISITION_GATEWAY = v; assert.equal(acquisitionGatewayOn(), true, v); }
  for (const v of ['', '0', 'false', 'off', 'enabled']) { process.env.ACQUISITION_GATEWAY = v; assert.equal(acquisitionGatewayOn(), false, v); }
  flag(false);
  assert.ok(PORTAL_ACL_SCOPES.includes('growth'));
});

test('flag off: the public config says { enabled: false }; every other route is 404 feature_disabled, before sign-in', async () => {
  flag(false);
  await db('AppDistributionConfig').where({ id: 'default' }).update({ androidUrl: PLAY, androidAvailable: true });
  try {
    const pub = await call(routes.publicAppDistribution);
    assert.deepEqual([pub.status, pub.body], [200, { enabled: false }]);
    assert.equal(pub.headers['cache-control'], 'public, max-age=300');
    assert.ok(pub.headers.etag);
    const superAdmin = sign({ sub: uid('admin'), userType: 'admin' });
    const others = [routes.publicAcquisitionEvent, routes.myAcquisitionSource, routes.saveMyAcquisitionSource, routes.adminAppDistribution, routes.adminUpdateAppDistribution, routes.adminAcquisitionOverview];
    assert.equal(Object.keys(routes).filter(k => routes[k]?.path).length, others.length + 1, 'a new route must be added to this list');
    for (const route of others) {
      for (const token of [undefined, superAdmin]) {
        const out = await call(route, { token, body: {} });
        assert.deepEqual([out.status, out.body], [404, { error: 'feature_disabled' }], `${route.method} ${route.path}`);
      }
    }
    assert.equal(await db('AcquisitionEvent').where({ visitId: visit('off') }).first(), undefined);
  } finally { await resetConfig(); }
});

test('flag off: the expiry job does nothing', async () => {
  flag(false);
  await db('AppDistributionConfig').where({ id: 'default' }).update({ iosTestflightUrl: TF, iosChannel: 'testflight', iosAvailable: true, testflightBuildExpiresAt: new Date(Date.now() + 86_400_000) });
  try {
    const raised = [];
    const svc = createAcquisitionService({ db, enabled: acquisitionGatewayOn });
    assert.deepEqual(await svc.checkTestflightExpiry({ raise: async (e) => { raised.push(e); return { isNew: true }; }, clear: async () => 0 }), { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' });
    assert.equal(raised.length, 0);
    assert.equal(typeof jobs.testflightExpiryCheck.onJob, 'function');
    assert.equal(jobs.testflightExpiryCheck.rule, '10 5 * * *');
    await jobs.testflightExpiryCheck.onJob();
    assert.equal((await db('OpsException').where({ type: 'testflight_expiry' })).length, 0);
  } finally { await resetConfig(); }
});

// ── Public config ─────────────────────────────────────────────────────────────────────────────────────────────────

test('the public config shows the channel in use and never the other address, the expiry or who changed it', async () => {
  flag(true);
  await db('AppDistributionConfig').where({ id: 'default' }).update({
    androidUrl: PLAY, androidAvailable: true, iosTestflightUrl: TF, iosAppStoreUrl: STORE, iosChannel: 'testflight', iosAvailable: true,
    iosInstructionsSw: 'Sakinisha TestFlight kwanza', lastVerifiedAt: AT, testflightBuildLabel: '9.9.9 (99)', testflightBuildExpiresAt: new Date('2031-05-06T00:00:00.000Z'),
    version: 5, updatedBy: 'usr_secret_admin',
  });
  try {
    // (The route uses the wired service, which keeps its answer for 30 s; a fresh one is read here.)
    const svc = service();
    const { body, etag } = await svc.publicConfig();
    assert.deepEqual(body, {
      enabled: true, version: 5, android: { available: true, url: PLAY }, ios: { available: true, channel: 'testflight', url: TF, beta: true },
      maintenance: { en: null, sw: null }, iosInstructions: { en: null, sw: 'Sakinisha TestFlight kwanza' }, verifiedAt: AT.toISOString(),
    });
    const text = JSON.stringify(body);
    for (const secret of [STORE, '9.9.9', '2031-05-06', 'usr_secret_admin', 'updatedBy', 'Expires']) assert.ok(!text.includes(secret), secret);
    assert.match(etag, /^"ad_[0-9a-f]{20}"$/);

    // A row changed behind the service's back to an address that does not pass is not served.
    await db('AppDistributionConfig').where({ id: 'default' }).update({ iosTestflightUrl: 'https://testflight.apple.com.evil.com/join/AbCd1234' });
    const tampered = await svc.publicConfig();
    assert.deepEqual(tampered.body.ios, { available: false, channel: 'testflight', url: null, beta: true });
    assert.notEqual(tampered.etag, etag);

    // Switched off: no address.
    await db('AppDistributionConfig').where({ id: 'default' }).update({ androidAvailable: false, iosAvailable: false, iosTestflightUrl: TF });
    const off = (await svc.publicConfig()).body;
    assert.deepEqual([off.android, off.ios.url, off.ios.available], [{ available: false, url: null }, null, false]);
  } finally { await resetConfig(); }
});

test('GET /public/app-distribution: ETag, five-minute cache, 304 on If-None-Match, no sign-in', async () => {
  flag(true);
  const first = await call(routes.publicAppDistribution);
  assert.equal(first.status, 200);
  assert.equal(first.body.enabled, true);
  assert.deepEqual(Object.keys(first.body).sort(), ['android', 'enabled', 'ios', 'iosInstructions', 'maintenance', 'verifiedAt', 'version']);
  assert.equal(first.headers['cache-control'], 'public, max-age=300');
  assert.equal(first.headers['x-content-type-options'], 'nosniff');
  const again = await call(routes.publicAppDistribution, { headers: { 'if-none-match': `W/${first.headers.etag}, "other"` } });
  assert.deepEqual([again.status, again.body], [304, undefined]);
  assert.equal((await call(routes.publicAppDistribution, { headers: { 'if-none-match': '"stale"' } })).status, 200);
  assert.equal(routes.publicAppDistribution.onGuard, undefined);
});

test('the public answer is kept briefly and dropped when an admin saves', async () => {
  flag(true);
  await resetConfig();
  let clock = AT.getTime();
  const svc = createAcquisitionService({ db, cacheMs: 30_000, now: () => new Date(clock), env: {} });
  try {
    assert.equal((await svc.publicConfig()).body.android.available, false);
    await db('AppDistributionConfig').where({ id: 'default' }).update({ androidUrl: PLAY, androidAvailable: true });
    assert.equal((await svc.publicConfig()).body.android.available, false, 'still the kept answer');
    clock += 31_000;
    assert.equal((await svc.publicConfig()).body.android.available, true);
    const saved = await svc.adminUpdate({ actorId: ACTOR, body: { androidAvailable: false, reason: 'spec', expectedVersion: 1 } });
    assert.equal(saved.androidAvailable, false);
    assert.equal((await svc.publicConfig()).body.android.available, false, 'a save drops the kept answer');
  } finally { await resetConfig(); }
});

// ── The starting row ──────────────────────────────────────────────────────────────────────────────────────────────

const ROLLBACK = new Error('rollback');
/** Runs `fn` in a transaction that is always rolled back, so the tables and their rows are left as they were. */
const rolledBack = async (fn) => {
  await db.transaction(async (trx) => { await fn(trx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
};
const SEEDED = {
  id: 'default', androidUrl: PLAY, androidAvailable: true, iosTestflightUrl: null, iosAppStoreUrl: null, iosChannel: 'none', iosAvailable: false,
  maintenanceEn: null, maintenanceSw: null, iosInstructionsEn: null, iosInstructionsSw: null, lastVerifiedAt: null,
  testflightBuildLabel: null, testflightBuildExpiresAt: null, version: 1, updatedBy: null,
};
const withoutTime = ({ updatedAt, ...row }) => row;

test('the migration seeds Android available on Google Play and no Apple address; down and up both work', async () => {
  assert.equal(DEFAULT_ANDROID_URL, PLAY, 'the address the code starts from is the FitFlex page on Google Play');
  await rolledBack(async (trx) => {
    await migration.down(trx);
    for (const table of ['AppDistributionConfig', 'AcquisitionEvent', 'UserAcquisition']) assert.equal(await trx.schema.hasTable(table), false, `down drops ${table}`);
    await migration.up(trx);
    const rows = await trx('AppDistributionConfig');
    assert.equal(rows.length, 1);
    assert.deepEqual(withoutTime(rows[0]), SEEDED);
    assert.equal(rows[0].androidUrl, DEFAULT_ANDROID_URL, 'the literal in the migration and the constant in the code are the same address');
    // What the /join page is told the moment the flag goes on, before any admin has saved anything.
    const served = publicDistribution(rows[0], {});
    assert.deepEqual(served.android, { available: true, url: PLAY });
    assert.deepEqual(served.ios, { available: false, channel: 'none', url: null, beta: false });
    assert.doesNotMatch(JSON.stringify(rows[0]), /apple\.com/, 'no TestFlight or App Store address is ever seeded');
    // Running it again changes nothing, and never overwrites what an admin saved.
    await trx('AppDistributionConfig').where({ id: 'default' }).update({ androidUrl: null, androidAvailable: false, version: 5 });
    await migration.up(trx);
    const again = await trx('AppDistributionConfig');
    assert.deepEqual([again.length, again[0].androidUrl, again[0].androidAvailable, again[0].version], [1, null, false, 5]);
  });
  assert.equal(await db.schema.hasTable('AppDistributionConfig'), true, 'the real tables are untouched');
});

test('flag on, nothing saved yet: the public route serves the Play link; a missing row is recreated the same way', async () => {
  flag(true);
  await rolledBack(async (trx) => {
    await trx('AppDistributionConfig').del();
    const svc = service({ db: trx });
    const { body } = await svc.publicConfig();
    assert.deepEqual([body.enabled, body.version, body.android, body.ios], [true, 1, { available: true, url: PLAY }, { available: false, channel: 'none', url: null, beta: false }]);
    assert.deepEqual(withoutTime(await trx('AppDistributionConfig').where({ id: 'default' }).first()), SEEDED);
    // The first admin change is made against that row: version 1, and the history shows Android was already on.
    const saved = await svc.adminUpdate({ actorId: ACTOR, body: { maintenanceEn: 'x', reason: 'spec', expectedVersion: 1 } });
    assert.deepEqual([saved.version, saved.androidUrl, saved.androidAvailable, saved.iosAvailable], [2, PLAY, true, false]);
  });
  await clearAudit();
});

// ── Admin config ──────────────────────────────────────────────────────────────────────────────────────────────────

test('admin routes: 401 without a session, 403 for a non-admin and for staff without `growth`, open with it', async () => {
  flag(true);
  await resetConfig();
  const staff = (tag, scopes) => db('User').insert({ id: uid(tag), userType: 'admin', email: `${uid(tag)}@example.com`, displayName: tag, accountStatus: 'active', portalUser: true, aclPermissions: scopes, updatedAt: AT });
  await member('m_guard', { createdAt: new Date('2018-01-01T00:00:00.000Z') });
  await staff('staff_none', ['analytics', 'settings']);
  await staff('staff_growth', ['growth']);
  const memberToken = sign({ sub: uid('m_guard'), userType: 'member' });
  const noScope = sign({ sub: uid('staff_none'), userType: 'admin', portalUser: true, aclPermissions: ['analytics', 'settings'] });
  const growth = sign({ sub: uid('staff_growth'), userType: 'admin', portalUser: true, aclPermissions: ['growth'] });
  const superAdmin = sign({ sub: uid('super'), userType: 'admin' });
  for (const route of [routes.adminAppDistribution, routes.adminUpdateAppDistribution, routes.adminAcquisitionOverview]) {
    const name = `${route.method} ${route.path}`;
    const anon = await call(route, { body: {} });
    assert.deepEqual([anon.status, anon.body.error], [401, 'unauthenticated'], name);
    const asMember = await call(route, { token: memberToken, body: {} });
    assert.deepEqual([asMember.status, asMember.body.error], [403, 'forbidden'], name);
    const without = await call(route, { token: noScope, body: {} });
    assert.deepEqual([without.status, without.body], [403, { error: 'acl_forbidden', requiredScope: 'growth' }], name);
  }
  for (const token of [growth, superAdmin]) {
    const got = await call(routes.adminAppDistribution, { token });
    assert.equal(got.status, 200);
    assert.deepEqual([got.body.version, got.body.iosChannel, got.body.androidAvailable, got.body.expiry], [1, 'none', false, { daysLeft: null, state: 'unknown' }]);
    assert.ok(Array.isArray(got.body.history));
    assert.equal((await call(routes.adminAcquisitionOverview, { token, query: { from: '2019-01-01', to: '2019-01-02' } })).status, 200);
  }
  const put = await call(routes.adminUpdateAppDistribution, { token: growth, body: { maintenanceEn: 'Back at 10:00', maintenanceSw: 'Tunarudi saa 4:00', reason: 'spec', expectedVersion: 1 } });
  assert.deepEqual([put.status, put.body.version, put.body.maintenanceSw, put.body.updatedBy], [200, 2, 'Tunarudi saa 4:00', uid('staff_growth')]);
  const refused = await call(routes.adminUpdateAppDistribution, { token: growth, body: { iosAvailable: true, reason: 'spec', expectedVersion: 2 } });
  assert.deepEqual([refused.status, refused.body], [400, { error: 'channel_url_missing', field: 'iosChannel' }]);
  assert.deepEqual((await call(routes.adminAcquisitionOverview, { token: growth, query: { from: '2019-01-01', to: '2019-06-01' } })).body, { error: 'invalid_range', maxDays: 92 });
  await resetConfig();
});

test('PUT needs a reason and the version the admin saw; it saves and audits together', async () => {
  flag(true);
  await resetConfig();
  await clearAudit();
  const svc = service();
  const was = process.env.ADMIN_REASONS_REQUIRED;
  delete process.env.ADMIN_REASONS_REQUIRED;   // the reason is required here whatever that switch says
  try {
    for (const reason of [undefined, '', '   ', 7]) {
      assert.deepEqual(await svc.adminUpdate({ actorId: ACTOR, body: { androidUrl: PLAY, reason, expectedVersion: 1 } }), { error: 'reason_required', status: 400 });
    }
  } finally { if (was !== undefined) process.env.ADMIN_REASONS_REQUIRED = was; }
  for (const expectedVersion of [undefined, null, '1', 1.5]) {
    assert.deepEqual(await svc.adminUpdate({ actorId: ACTOR, body: { androidUrl: PLAY, reason: 'r', expectedVersion } }), { error: 'expected_version_required', status: 400, field: 'expectedVersion' });
  }
  assert.deepEqual(await svc.adminUpdate({ actorId: ACTOR, body: { reason: 'r', expectedVersion: 1 } }), { error: 'nothing_to_change', status: 400 });
  assert.deepEqual(await svc.adminUpdate({ actorId: ACTOR, body: { iosTestflightUrl: 'https://testflight.apple.com@evil.com/join/AbCd1234', reason: 'r', expectedVersion: 1 } }),
    { error: 'invalid_url', status: 400, field: 'iosTestflightUrl' });
  // Available without its address is refused, whichever way it is asked for.
  const missing = field => ({ error: 'channel_url_missing', status: 400, field });
  assert.deepEqual(await svc.adminUpdate({ actorId: ACTOR, body: { androidAvailable: true, reason: 'r', expectedVersion: 1 } }), missing('androidUrl'));
  assert.deepEqual(await svc.adminUpdate({ actorId: ACTOR, body: { iosAvailable: true, iosChannel: 'testflight', reason: 'r', expectedVersion: 1 } }), missing('iosTestflightUrl'));
  assert.deepEqual(await svc.adminUpdate({ actorId: ACTOR, body: { iosAvailable: true, iosChannel: 'app_store', iosTestflightUrl: TF, reason: 'r', expectedVersion: 1 } }), missing('iosAppStoreUrl'));
  const untouched = await db('AppDistributionConfig').where({ id: 'default' }).first();
  assert.deepEqual([untouched.version, untouched.androidUrl, untouched.iosTestflightUrl, untouched.updatedBy], [1, null, null, null]);
  const auditCount = async () => Number((await db('AuditLog').where({ target: CONFIG_AUDIT_TARGET, actor: ACTOR }).count({ c: '*' }))[0].c);
  assert.equal(await auditCount(), 0, 'a refused change writes no audit row');

  const expires = new Date(AT.getTime() + 10 * 86_400_000).toISOString();
  const saved = await svc.adminUpdate({ actorId: ACTOR, body: {
    androidUrl: PLAY, androidAvailable: true, iosTestflightUrl: TF, iosChannel: 'testflight', iosAvailable: true,
    testflightBuildLabel: '1.0.5 (42)', testflightBuildExpiresAt: expires, reason: '  First public links  ', expectedVersion: 1,
  } });
  assert.deepEqual(
    [saved.version, saved.androidUrl, saved.androidAvailable, saved.iosTestflightUrl, saved.iosChannel, saved.iosAvailable, saved.updatedBy, saved.updatedAt, saved.testflightBuildExpiresAt],
    [2, PLAY, true, TF, 'testflight', true, ACTOR, AT.toISOString(), expires]);
  assert.deepEqual(saved.expiry, { daysLeft: 10, state: 'warn_14' });
  assert.equal(saved.history.length >= 1, true);
  assert.deepEqual(saved.history[0], {
    at: AT.toISOString(), actor: ACTOR, reason: 'First public links',
    before: { androidUrl: null, androidAvailable: false, iosTestflightUrl: null, iosChannel: 'none', iosAvailable: false, testflightBuildLabel: null, testflightBuildExpiresAt: null, version: 1 },
    after: { androidUrl: PLAY, androidAvailable: true, iosTestflightUrl: TF, iosChannel: 'testflight', iosAvailable: true, testflightBuildLabel: '1.0.5 (42)', testflightBuildExpiresAt: expires, version: 2 },
  });
  const audit = await db('AuditLog').where({ target: CONFIG_AUDIT_TARGET, action: 'app_distribution.update', actor: ACTOR }).first();
  assert.equal(audit.reason, 'First public links');
  assert.equal(await auditCount(), 1);

  // The only reason error is reason_required (the portal shows any 400 starting with "reason" on the reason field).
  const viaRoute = await call(routes.adminUpdateAppDistribution, { token: sign({ sub: ACTOR, userType: 'admin' }), body: { maintenanceEn: 'x', expectedVersion: 2 } });
  assert.deepEqual([viaRoute.status, viaRoute.body], [400, { error: 'reason_required' }]);
  assert.deepEqual(await svc.adminUpdate({ actorId: ACTOR, body: { testflightBuildExpiresAt: 'next month', reason: 'r', expectedVersion: 2 } }), { error: 'invalid_date', status: 400, field: 'testflightBuildExpiresAt' });
  // A stale page (someone else saved first) is told so and changes nothing.
  assert.deepEqual(await svc.adminUpdate({ actorId: ACTOR, body: { androidAvailable: false, reason: 'r', expectedVersion: 1 } }), { error: 'version_conflict', status: 409, currentVersion: 2 });
  assert.equal(await auditCount(), 1);
  // Clearing the address of a channel that is on is refused; switching it off with it is fine.
  assert.deepEqual(await svc.adminUpdate({ actorId: ACTOR, body: { iosTestflightUrl: '', reason: 'r', expectedVersion: 2 } }), missing('iosTestflightUrl'));
  const cleared = await svc.adminUpdate({ actorId: ACTOR, body: { iosTestflightUrl: null, iosAvailable: false, iosChannel: 'none', reason: 'TestFlight link withdrawn', expectedVersion: 2 } });
  assert.deepEqual([cleared.version, cleared.iosTestflightUrl, cleared.iosAvailable, cleared.history.length >= 2, cleared.history[0].reason], [3, null, false, true, 'TestFlight link withdrawn']);
  assert.deepEqual((await svc.adminGet()).history.map(h => h.after.version).slice(0, 2), [3, 2]);
  await resetConfig();
});

test('two saves from the same version: one wins, the other is a conflict', async () => {
  flag(true);
  await resetConfig();
  const svc = service();
  const results = await Promise.all([
    svc.adminUpdate({ actorId: ACTOR, body: { maintenanceEn: 'A', reason: 'race', expectedVersion: 1 } }),
    svc.adminUpdate({ actorId: ACTOR, body: { maintenanceEn: 'B', reason: 'race', expectedVersion: 1 } }),
  ]);
  assert.deepEqual(results.map(r => r.error ?? 'saved').sort(), ['saved', 'version_conflict']);
  assert.equal((await db('AppDistributionConfig').where({ id: 'default' }).first()).version, 2);
  await resetConfig();
});

// ── Events ────────────────────────────────────────────────────────────────────────────────────────────────────────

test('an event is stored once per (visit, event), with campaign keys and nothing about the visitor', async () => {
  flag(true);
  const svc = service();
  const visitId = visit('dedupe');
  const body = { event: 'page_view', visitId, platform: 'ios', lang: 'sw', page: '/join?utm_source=ig', attribution: { source: 'Instagram', medium: 'social', campaign: 'Not Valid!', content: 'reel-1', partner: 'gym-msasani', ref: '<script>' }, ip: '41.59.0.1', userAgent: 'Mozilla/5.0 (iPhone)' };
  assert.deepEqual(await svc.recordEvent({ body }), { stored: true });
  assert.deepEqual(await svc.recordEvent({ body }), { stored: false });
  assert.deepEqual(await svc.recordEvent({ body: { ...body, platform: 'android' } }), { stored: false });
  assert.deepEqual(await svc.recordEvent({ body: { ...body, event: 'ios_testflight_click' } }), { stored: true });
  assert.deepEqual(await svc.recordEvent({ body: { ...body, event: 'install' } }), { stored: false });
  assert.deepEqual(await svc.recordEvent({ body: { ...body, visitId: 'short' } }), { stored: false });
  const rows = await db('AcquisitionEvent').where({ visitId }).orderBy('id');
  assert.deepEqual(rows.map(r => r.event), ['page_view', 'ios_testflight_click']);
  const { id, at, day, ...row } = rows[0];
  assert.deepEqual(row, { event: 'page_view', platform: 'ios', lang: 'sw', page: '/join', source: 'instagram', medium: 'social', campaign: null, content: 'reel-1', partner: 'gym-msasani', ref: null, visitId });
  assert.equal(new Date(at).toISOString(), AT.toISOString());
  assert.equal((await db.raw(`select to_char("day", 'YYYY-MM-DD') as d from "AcquisitionEvent" where "id" = ?`, [id])).rows[0].d, '2019-03-10');
  // The table has no column that could hold an address, a device or an account.
  const columns = (await db.raw(`select column_name from information_schema.columns where table_name = 'AcquisitionEvent'`)).rows.map(r => r.column_name).sort();
  assert.deepEqual(columns, ['at', 'campaign', 'content', 'day', 'event', 'id', 'lang', 'medium', 'page', 'partner', 'platform', 'ref', 'source', 'visitId']);
  assert.ok(!JSON.stringify(rows).match(/41\.59|Mozilla|iPhone\)/));
});

test('the day of an event is the East Africa Time day', async () => {
  const svc = service({ now: () => new Date('2019-03-11T21:30:00.000Z') });   // 00:30 on 12 March in Dar es Salaam
  const visitId = visit('eat');
  await svc.recordEvent({ body: { event: 'page_view', visitId } });
  assert.equal((await db.raw(`select to_char("day", 'YYYY-MM-DD') as d from "AcquisitionEvent" where "visitId" = ?`, [visitId])).rows[0].d, '2019-03-12');
  await db('AcquisitionEvent').where({ visitId }).del();
});

test('POST /public/acquisition/events: always 204; foreign origins and bad bodies are dropped; the rate limit holds', async () => {
  flag(true);
  const wasEnv = process.env.NODE_ENV; const wasOrigins = process.env.ACQUISITION_ORIGINS;
  delete process.env.ACQUISITION_ORIGINS;
  const stored = async visitId => (await db('AcquisitionEvent').where({ visitId })).length;
  const post = (visitId, headers, extra = {}) => call(routes.publicAcquisitionEvent, { headers, body: { event: 'page_view', visitId, platform: 'android', lang: 'en', page: '/join', ...extra } });
  try {
    process.env.NODE_ENV = 'production';
    const good = await post(visit('origin_ok'), { origin: 'https://www.fitflex.africa' });
    assert.deepEqual([good.status, good.body, good.headers['cache-control']], [204, undefined, 'no-store']);
    assert.equal(await stored(visit('origin_ok')), 1);
    for (const [tag, headers] of [['foreign', { origin: 'https://evil.example' }], ['lookalike', { origin: 'https://www.fitflex.africa.evil.example' }], ['http', { origin: 'http://www.fitflex.africa' }], ['none', {}]]) {
      assert.equal((await post(visit(tag), headers)).status, 204, tag);
      assert.equal(await stored(visit(tag)), 0, `${tag} must not be stored in production`);
    }
    // Off production a request with no Origin (curl, a local script) is counted; a foreign one still is not.
    process.env.NODE_ENV = 'test';
    assert.equal((await post(visit('local'), {})).status, 204);
    assert.equal(await stored(visit('local')), 1);
    assert.equal((await post(visit('local_foreign'), { origin: 'https://evil.example' })).status, 204);
    assert.equal(await stored(visit('local_foreign')), 0);
    // Bad bodies: 204 and nothing stored.
    for (const body of [null, {}, 'nope', { event: 'install', visitId: visit('bad') }, { event: 'page_view', visitId: 'x' }, { event: 'page_view', visitId: visit('bad'), page: 'x'.repeat(3000) }]) {
      assert.equal((await call(routes.publicAcquisitionEvent, { headers: { origin: 'https://fitflex.africa' }, body })).status, 204);
    }
    assert.equal(await stored(visit('bad')), 0);
    // text/plain (what the page sends, to avoid a preflight) is read from the stream.
    const { Readable } = await import('node:stream');
    const stream = Readable.from([Buffer.from(JSON.stringify({ event: 'android_click', visitId: visit('plain'), platform: 'android' }))]);
    stream.method = 'POST'; stream.headers = { origin: 'https://www.fitflex.africa', 'content-type': 'text/plain' }; stream.body = {}; stream.socket = { remoteAddress: '10.8.0.1' };
    const res = { status(s) { this.code = s; return this; }, end() { return this; }, set() { return this; }, json() { return this; } };
    await routes.publicAcquisitionEvent.onRequest(stream, res);
    assert.equal(res.code, 204);
    assert.equal(await stored(visit('plain')), 1);
    // The same from navigator.sendBeacon when a text parser has already read it: the body is a JSON string.
    assert.equal((await call(routes.publicAcquisitionEvent, { headers: { origin: 'https://www.fitflex.africa', 'content-type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ event: 'page_view', visitId: visit('beacon'), platform: 'ios', lang: 'sw' }) })).status, 204);
    assert.equal(await stored(visit('beacon')), 1);
    assert.equal((await call(routes.publicAcquisitionEvent, { headers: { origin: 'https://www.fitflex.africa' }, body: '{not json' })).status, 204);
    // 60 a minute per address: the 61st is dropped, still 204.
    const address = { 'x-forwarded-for': '203.0.113.77', origin: 'https://www.fitflex.africa' };
    for (let i = 0; i < 60; i += 1) await call(routes.publicAcquisitionEvent, { headers: address, body: { event: 'nope' } });
    assert.equal((await post(visit('limited'), address)).status, 204);
    assert.equal(await stored(visit('limited')), 0);
    assert.equal((await post(visit('other_address'), { ...address, 'x-forwarded-for': '203.0.113.78' })).status, 204);
    assert.equal(await stored(visit('other_address')), 1);
  } finally {
    if (wasEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = wasEnv;
    if (wasOrigins !== undefined) process.env.ACQUISITION_ORIGINS = wasOrigins;
    await db('AcquisitionEvent').where('visitId', 'like', `v${RUN}%`).whereRaw(`"day" > '2019-12-31'`).del();
  }
});

// ── A person's own source ─────────────────────────────────────────────────────────────────────────────────────────

test('/me/acquisition-source: needs a session, first write wins, and the row goes with the account', async () => {
  flag(true);
  await member('m_source', { createdAt: new Date('2018-01-01T00:00:00.000Z') });
  await db('User').insert({ id: uid('t_source'), userType: 'trainer', displayName: 'trainer', accountStatus: 'active', updatedAt: AT });
  const token = sign({ sub: uid('m_source'), userType: 'member' });
  const anon = await call(routes.saveMyAcquisitionSource, { body: { method: 'self_reported', heardVia: 'friend' } });
  assert.deepEqual([anon.status, anon.body.error], [401, 'unauthenticated']);
  assert.equal((await call(routes.myAcquisitionSource)).status, 401);

  assert.deepEqual((await call(routes.myAcquisitionSource, { token })).body, { set: false });
  assert.deepEqual((await call(routes.saveMyAcquisitionSource, { token, body: { heardVia: 'friend' } })).body, { error: 'invalid_method' });
  const nothing = await call(routes.saveMyAcquisitionSource, { token, body: { method: 'self_reported', heardVia: 'telepathy', campaign: 'two words' } });
  assert.deepEqual([nothing.status, nothing.body], [400, { error: 'nothing_to_save' }]);
  assert.deepEqual((await call(routes.myAcquisitionSource, { token })).body, { set: false });

  const first = await call(routes.saveMyAcquisitionSource, { token, body: { method: 'link', heardVia: 'gym', source: 'QR', medium: 'poster', campaign: 'Jan-Launch', partner: 'gym-msasani', ref: 'bad ref' } });
  assert.deepEqual([first.status, first.body], [200, { saved: true }]);
  const second = await call(routes.saveMyAcquisitionSource, { token, body: { method: 'self_reported', heardVia: 'tiktok' } });
  assert.deepEqual([second.status, second.body], [200, { saved: false, reason: 'already_set' }]);
  const { createdAt, ...row } = await db('UserAcquisition').where({ userId: uid('m_source') }).first();
  assert.deepEqual(row, { userId: uid('m_source'), method: 'link', heardVia: 'gym', source: 'qr', medium: 'poster', campaign: 'jan-launch', partner: 'gym-msasani', ref: null });
  assert.ok(createdAt);
  assert.deepEqual((await call(routes.myAcquisitionSource, { token })).body, { set: true });

  // Other kinds of account can answer too.
  const trainer = sign({ sub: uid('t_source'), userType: 'trainer' });
  assert.deepEqual((await call(routes.saveMyAcquisitionSource, { token: trainer, body: { method: 'self_reported', heardVia: 'event' } })).body, { saved: true });
  // A session whose account is gone has nothing to attach to.
  const ghost = await call(routes.saveMyAcquisitionSource, { token: sign({ sub: uid('ghost'), userType: 'member' }), body: { method: 'self_reported', heardVia: 'friend' } });
  assert.deepEqual([ghost.status, ghost.body], [404, { error: 'account_not_found' }]);

  // Deleting the account removes the row (ON DELETE CASCADE).
  await db('User').whereIn('id', [uid('m_source'), uid('t_source')]).del();
  assert.equal((await db('UserAcquisition').whereIn('userId', [uid('m_source'), uid('t_source')])).length, 0);
  const fk = (await db.raw(`select confdeltype from pg_constraint where conrelid = '"UserAcquisition"'::regclass and contype = 'f'`)).rows;
  assert.deepEqual(fk.map(r => r.confdeltype), ['c']);
});

// ── Report ────────────────────────────────────────────────────────────────────────────────────────────────────────

test('the overview adds up on a small fixture', async () => {
  flag(true);
  await db('AcquisitionEvent').where('day', '>=', '2019-01-01').andWhere('day', '<=', '2019-12-31').del();
  const on = day => service({ now: () => new Date(`${day}T09:00:00.000Z`) });
  const ev = (svc, tag, event, platform, attribution = {}) => svc.recordEvent({ body: { event, visitId: visit(tag), platform, lang: 'en', page: '/join', attribution } });
  const jan = { source: 'instagram', medium: 'social', campaign: 'jan-launch' };
  const gym = { partner: 'gym-msasani', ref: 'tr-42' };
  const d10 = on('2019-03-10'); const d11 = on('2019-03-11');
  // 10 March: three visits (2 android on the campaign, 1 ios via the partner); 11 March: one desktop visit, direct.
  await ev(d10, 'a1', 'page_view', 'android', jan); await ev(d10, 'a1', 'platform_detected', 'android', jan); await ev(d10, 'a1', 'android_click', 'android', jan);
  await ev(d10, 'a1', 'android_click', 'android', jan);                                   // a repeat: ignored
  await ev(d10, 'a2', 'page_view', 'android', jan);
  await ev(d10, 'i1', 'page_view', 'ios', gym); await ev(d10, 'i1', 'ios_testflight_click', 'ios', gym); await ev(d10, 'i1', 'partner_click', 'ios', gym);
  await ev(d11, 'd1', 'page_view', 'desktop'); await ev(d11, 'd1', 'ios_app_store_click', 'desktop'); await ev(d11, 'd1', 'lead_submitted', 'desktop');
  await ev(on('2019-04-20'), 'late', 'page_view', 'android', jan);                        // outside the range

  // Five members joined in the range, one before it; a trainer never counts as a registration.
  await member('r1'); await member('r2'); await member('r3', { createdAt: new Date('2019-03-11T10:00:00.000Z') }); await member('r4'); await member('r5');
  await member('old', { createdAt: new Date('2019-01-05T10:00:00.000Z') });
  await db('User').insert({ id: uid('trainer'), userType: 'trainer', displayName: 't', accountStatus: 'active', createdAt: AT, updatedAt: AT });
  await db('UserAcquisition').insert([
    { userId: uid('r1'), method: 'link', ...jan },                                        // attributed, checks in and pays
    { userId: uid('r2'), method: 'link', ...jan },                                        // attributed, only a voided check-in and a rejected payment
    { userId: uid('r3'), method: 'self_reported', heardVia: 'gym', ...gym },              // attributed (names a partner), checks in
    { userId: uid('r4'), method: 'self_reported', heardVia: 'instagram' },                // self-reported
    { userId: uid('old'), method: 'link', ...jan },                                       // joined before the range
    { userId: uid('trainer'), method: 'link', ...jan },                                   // not a member
  ]);                                                                                     // r5 said nothing: unattributed
  const gymId = `gym_acq_spec_${RUN}`;
  await db('Gym').insert({ id: gymId, name: 'Acquisition Spec Gym', tier: 'standard', status: 'active', location: 'Dar', updatedAt: AT });
  const checkin = (tag, status) => db('Checkin').insert({ id: uid(`chk_${tag}`), memberId: uid(tag), gymId, timestamp: AT, method: 'gym_scanned', subscriptionType: 'platform_pass', gymTier: 'standard', creditsDeductedTzs: 0, visitConsumed: true, status, ...(status === 'voided' ? { statusReason: 'spec', voidReason: 'spec', voidedAt: AT, voidedBy: 'spec', statusChangedAt: AT, statusChangedBy: 'spec' } : {}) });
  const payment = (tag, status) => db('PaymentRequest').insert({ id: uid(`pay_${tag}`), memberId: uid(tag), amountTzs: 1000, status, provider: 'admin_approved', requestedAt: AT });
  await checkin('r1', 'valid'); await checkin('r2', 'voided'); await checkin('r3', 'valid'); await checkin('r5', 'valid');
  await payment('r1', 'approved'); await payment('r2', 'rejected'); await payment('r5', 'approved');

  const out = await service().overview({ query: { from: '2019-03-09', to: '2019-03-12' } });
  assert.deepEqual(out.range, { from: '2019-03-09', to: '2019-03-12' });
  assert.deepEqual(out.web, { visits: 4, byPlatform: { android: 2, ios: 1, desktop: 1, other: 0 }, androidClicks: 1, iosTestflightClicks: 1, iosAppStoreClicks: 1, partnerClicks: 1, leads: 1 });
  assert.deepEqual(out.registrations, { total: 5, attributed: 3, selfReported: 1, unattributed: 1 });
  assert.deepEqual(out.attributedFunnel, { registered: 3, checkedIn: 2, paid: 1 });
  assert.deepEqual(out.trend, [
    { day: '2019-03-09', visits: 0, storeClicks: 0, registrations: 0 },
    { day: '2019-03-10', visits: 3, storeClicks: 2, registrations: 4 },
    { day: '2019-03-11', visits: 1, storeClicks: 1, registrations: 1 },
    { day: '2019-03-12', visits: 0, storeClicks: 0, registrations: 0 },
  ]);
  assert.deepEqual(out.campaigns, [
    // No campaign key: the partner and direct visits, and the two people whose answer names no campaign.
    // Fewer than five registered behind a key: how many of them checked in or paid is not said (B6).
    { source: null, medium: null, campaign: null, visits: 2, storeClicks: 2, registered: 2, checkedIn: null, paid: null },
    { source: 'instagram', medium: 'social', campaign: 'jan-launch', visits: 2, storeClicks: 1, registered: 2, checkedIn: null, paid: null },
  ]);
  assert.deepEqual(out.partners, [{ partner: 'gym-msasani', ref: 'tr-42', visits: 1, storeClicks: 1, registered: 1, checkedIn: null, paid: null }]);
  assert.deepEqual([out.attributionTrust, out.smallGroupMin], ['client_asserted', 5]);
  assert.deepEqual(out.heardVia, [{ heardVia: 'gym', count: 1 }, { heardVia: 'instagram', count: 1 }]);

  // One day only; and a campaign that has accounts but no visits in the range still shows.
  const day = await service().overview({ query: { from: '2019-03-11', to: '2019-03-11' } });
  assert.deepEqual([day.web.visits, day.registrations.total, day.trend.length], [1, 1, 1]);
  assert.deepEqual(day.partners, [{ partner: 'gym-msasani', ref: 'tr-42', visits: 0, storeClicks: 0, registered: 1, checkedIn: null, paid: null }]);
  // Default range ends today; bad ranges are refused.
  const dflt = await service().overview({});
  assert.deepEqual([dflt.range, dflt.trend.length], [{ from: '2019-02-09', to: '2019-03-10' }, 30]);
  for (const query of [{ from: '2019-01-01', to: '2019-06-01' }, { from: '2019-03-12', to: '2019-03-09' }, { from: 'x' }]) {
    assert.deepEqual(await service().overview({ query }), { error: 'invalid_range', status: 400, maxDays: 92 });
  }
});

test('B6: a campaign or partner row says how many checked in and paid only from five registered members up', async () => {
  flag(true);
  const JUNE = new Date('2019-06-10T09:00:00.000Z');
  const big = { source: 'tiktok', medium: 'social', campaign: 'june-five' };
  const rows = [];
  for (let i = 1; i <= 5; i += 1) rows.push({ tag: `b${i}`, source: { method: 'link', ...big, partner: 'gym-big', ref: null } });
  for (let i = 1; i <= 4; i += 1) rows.push({ tag: `s${i}`, source: { method: 'link', source: 'tiktok', medium: 'social', campaign: 'june-four', partner: 'gym-small', ref: null } });
  rows.push({ tag: 'u1', source: { method: 'link', partner: null, ref: 'tr-unique' } });
  for (const r of rows) {
    await member(r.tag, { createdAt: JUNE });
    await db('UserAcquisition').insert({ userId: uid(r.tag), ...r.source });
  }
  const payment = tag => db('PaymentRequest').insert({ id: uid(`pay_${tag}`), memberId: uid(tag), amountTzs: 1000, status: 'approved', provider: 'admin_approved', requestedAt: JUNE });
  await payment('b1'); await payment('b2'); await payment('s1'); await payment('u1');

  const out = await service().overview({ query: { from: '2019-06-09', to: '2019-06-11' } });
  const campaign = name => out.campaigns.find(c => c.campaign === name);
  const partner = (name, ref = null) => out.partners.find(p => p.partner === name && p.ref === ref);
  assert.deepEqual([campaign('june-five').registered, campaign('june-five').checkedIn, campaign('june-five').paid], [5, 0, 2]);
  assert.deepEqual([campaign('june-four').registered, campaign('june-four').checkedIn, campaign('june-four').paid], [4, null, null]);
  assert.deepEqual([partner('gym-big').registered, partner('gym-big').checkedIn, partner('gym-big').paid], [5, 0, 2]);
  assert.deepEqual([partner('gym-small').registered, partner('gym-small').paid], [4, null]);
  // The case this is for: one person behind a unique ref. Their payment cannot be read from the row.
  assert.deepEqual(partner(null, 'tr-unique'), { partner: null, ref: 'tr-unique', visits: 0, storeClicks: 0, registered: 1, checkedIn: null, paid: null });
  // The totals are not rows about a few people: unchanged.
  assert.deepEqual(out.attributedFunnel, { registered: 10, checkedIn: 0, paid: 4 });
});

test('a partner row is keyed on the code (ref), else on the partner name, on both sides: a /join visit with partner + ref and an app answer with only that ref are one row', async () => {
  flag(true);
  const AUG = new Date('2019-08-10T09:00:00.000Z');
  const svc = service({ now: () => AUG });
  const visitFrom = async (tag, attribution, click = false) => {
    const send = event => svc.recordEvent({ body: { event, visitId: visit(tag), platform: 'android', lang: 'en', page: '/join', attribution } });
    await send('page_view');
    if (click) await send('android_click');
  };
  // What the website sends: the partner name and the code of the link, whichever the link has.
  await visitFrom('k1', { partner: 'gym-kino', ref: 'kn-7' }, true); await visitFrom('k2', { partner: 'gym-kino', ref: 'kn-7' });
  await visitFrom('h1', { partner: 'hotel-bahari' });                                      // no ref: the page shows HOTEL-BAHARI as the code
  await visitFrom('g1', { partner: 'gym-solo' });
  await visitFrom('x1', { partner: 'gym-one', ref: 'shared-9' }); await visitFrom('x2', { partner: 'gym-two', ref: 'shared-9' });
  await visitFrom('t1', { ref: 'tr-only' });
  await visitFrom('n1', { source: 'instagram', medium: 'social', campaign: 'aug' });       // no partner, no ref: not a partner row

  // What the app sends: only the code the member typed (method self_reported, heardVia, ref).
  const typed = ref => ({ method: 'self_reported', heardVia: 'gym', ref });
  const answers = [
    ...[1, 2, 3, 4, 5].map(i => [`pk${i}`, typed('kn-7')]),
    ['ph1', typed('hotel-bahari')],                                                        // typed the name the page showed as the code
    ['pg1', typed('gs-1')],                                                                // nothing in the data says gs-1 is gym-solo
    ['pl1', { method: 'link', partner: 'gym-kino' }],                                      // a name with no code: nothing says it is kn-7
    ['pn1', { method: 'self_reported', heardVia: 'friend' }],                              // not a partner row
  ];
  for (const [tag, source] of answers) {
    await member(tag, { createdAt: AUG });
    await db('UserAcquisition').insert({ userId: uid(tag), ...source });
  }
  const payment = tag => db('PaymentRequest').insert({ id: uid(`pay_${tag}`), memberId: uid(tag), amountTzs: 1000, status: 'approved', provider: 'admin_approved', requestedAt: AUG });
  await payment('pk1'); await payment('pk2'); await payment('ph1');

  const out = await service().overview({ query: { from: '2019-08-09', to: '2019-08-11' } });
  const row = (partner, ref, visits, storeClicks, registered, checkedIn = null, paid = null) => ({ partner, ref, visits, storeClicks, registered, checkedIn, paid });
  // Most visits first, then most registered, then the key.
  assert.deepEqual(out.partners, [
    row('gym-kino', 'kn-7', 2, 1, 5, 0, 2),                 // THE JOIN: web (partner + ref) and app (ref only) in one row, named
    row(null, 'shared-9', 2, 0, 0),                         // two names behind one code: one row, and no name is picked
    row('hotel-bahari', 'hotel-bahari', 1, 0, 1),           // the name was the code: joined (and too small to say who paid)
    row('gym-solo', null, 1, 0, 0),                         // name only ...
    row(null, 'tr-only', 1, 0, 0),
    row(null, 'gs-1', 0, 0, 1),                             // ... and a code is never turned into a name
    row('gym-kino', null, 0, 0, 1),                         // a name with no code is not put under kn-7 either
  ]);
  // Every partner visit and every partner answer is in exactly one row.
  assert.deepEqual([out.partners.reduce((s, r) => s + r.visits, 0), out.partners.reduce((s, r) => s + r.registered, 0)], [7, 8]);
  assert.equal(out.attributionTrust, 'client_asserted');
  // The totals do not depend on how rows are keyed.
  assert.deepEqual(out.registrations, { total: 9, attributed: 8, selfReported: 1, unattributed: 0 });
  assert.deepEqual(out.attributedFunnel, { registered: 8, checkedIn: 0, paid: 3 });
});

test('B3: no more than the per-server ceiling of events is stored in one minute, whoever sends them; the next minute starts again', async () => {
  flag(true);
  let at = new Date('2019-07-01T09:00:00.000Z');
  const svc = service({ now: () => at, eventsPerMinute: 3 });
  const send = tag => svc.recordEvent({ body: { event: 'page_view', visitId: visit(tag), platform: 'android', lang: 'en', page: '/join' } });
  assert.deepEqual([await send('c1'), await send('c2'), await send('c3')].map(r => r.stored), [true, true, true]);
  assert.deepEqual(await send('c4'), { stored: false, reason: 'server_busy' });
  // What would not be stored anyway does not use the allowance up, and the page is never told.
  assert.deepEqual(await svc.recordEvent({ body: { event: 'nope' } }), { stored: false });
  at = new Date('2019-07-01T09:00:59.999Z');
  assert.equal((await send('c5')).stored, false);
  at = new Date('2019-07-01T09:01:00.000Z');
  assert.equal((await send('c6')).stored, true, 'a new minute');
  assert.equal(Number((await db('AcquisitionEvent').where({ day: '2019-07-01' }).count('id as c').first()).c), 4);
  // The default is the documented 3000; the route still answers 204 past it.
  const tight = service({ now: () => at, eventsPerMinute: 0 });
  assert.deepEqual(await tight.recordEvent({ body: { event: 'page_view', visitId: visit('c7') } }), { stored: false, reason: 'server_busy' });
});

test('B3: the daily purge deletes event rows older than 400 days, only while the flag is on', async () => {
  const NOW = new Date('2019-12-20T09:00:00.000Z');                 // 400 days before: 2018-11-15 (EAT)
  const row = (tag, day) => db('AcquisitionEvent').insert({ event: 'page_view', visitId: visit(tag), platform: 'other', lang: 'en', page: '/join', at: new Date(`${day}T09:00:00.000Z`), day });
  const cleanup = () => db('AcquisitionEvent').whereIn('visitId', ['p1', 'p2', 'p3', 'p4'].map(visit)).del();
  await cleanup();
  await row('p1', '2018-01-05'); await row('p2', '2018-11-14'); await row('p3', '2018-11-15'); await row('p4', '2019-12-19');
  const left = async () => (await db('AcquisitionEvent').whereIn('visitId', ['p1', 'p2', 'p3', 'p4'].map(visit)).orderBy('day').pluck('visitId'));
  try {
    assert.deepEqual(await service({ now: () => NOW, enabled: () => false }).purgeOldEvents(), { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' });
    assert.equal((await left()).length, 4, 'flag off: nothing is deleted');
    const out = await service({ now: () => NOW }).purgeOldEvents();
    assert.deepEqual([out.before, out.retentionDays, out.failed], ['2018-11-15', 400, 0]);
    assert.ok(out.deleted >= 2);
    assert.deepEqual(await left(), [visit('p3'), visit('p4')], 'the row exactly 400 days old stays');
    assert.equal((await service({ now: () => NOW }).purgeOldEvents()).deleted, 0, 'a second run finds nothing');

    // The job: registered with operations, hidden and idle while the flag is off.
    const listed = status => JSON.stringify(status).includes('acquisition-event-purge');
    assert.equal(jobs.acquisitionEventPurge.rule, '40 2 * * *');
    flag(false);
    await jobs.acquisitionEventPurge.onJob();
    assert.equal(listed(await opsService.jobStatus()), false);
    flag(true);
    assert.equal(listed(await opsService.jobStatus()), true);
    assert.notEqual((await opsService.runJob('acquisition-event-purge')).error, 'unknown_job');
  } finally {
    await cleanup();
  }
});

// ── TestFlight expiry ─────────────────────────────────────────────────────────────────────────────────────────────

test('the expiry check alerts once per build and threshold, and closes what no longer applies', async () => {
  flag(true);
  await resetConfig();
  await db('OpsException').where({ type: 'testflight_expiry' }).del();
  let clock = new Date('2027-01-01T05:10:00.000Z');
  const ops = createOpsService({ db, now: () => clock, logger: { warn() {}, error() {}, log() {} } });
  const svc = createAcquisitionService({ db, cacheMs: 0, now: () => clock, env: {} });
  const run = () => svc.checkTestflightExpiry({ raise: e => ops.raise({ job: 'testflight-expiry-check', ...e }), clear: (key, why) => ops.clear(key, { by: 'system:testflight-expiry-check', resolution: why }) });
  const live = async () => (await db('OpsException').where({ type: 'testflight_expiry' }).whereIn('status', ['open', 'investigating', 'retrying', 'permanently_failed']).orderBy('detectedAt')).map(e => [e.dedupeKey, e.severity]);
  const set = patch => db('AppDistributionConfig').where({ id: 'default' }).update(patch);
  const expires = new Date('2027-02-10T05:10:00.000Z');   // 40 days after the first run

  // The job is registered with the job runner (and runs through it).
  assert.notEqual((await opsService.runJob('testflight-expiry-check')).error, 'unknown_job');
  // Not on TestFlight: nothing.
  assert.deepEqual([(await run()).raised, await live()], [0, []]);
  // TestFlight in use, no date recorded: one medium alert.
  await set({ iosTestflightUrl: TF, iosChannel: 'testflight', iosAvailable: true, testflightBuildLabel: '1.0.5 (42)' });
  assert.equal((await run()).raised, 1);
  assert.deepEqual(await live(), [['testflight-expiry:1.0.5 (42):missing', 'medium']]);
  // The date is entered, 40 days out: the missing alert closes, nothing new.
  await set({ testflightBuildExpiresAt: expires });
  const fine = await run();
  assert.deepEqual([fine.raised, fine.cleared, fine.state, await live()], [0, 1, 'ok', []]);

  const at = (daysBefore) => { clock = new Date(expires.getTime() - daysBefore * 86_400_000); };
  at(30); assert.equal((await run()).raised, 1);
  assert.deepEqual(await live(), [['testflight-expiry:1.0.5 (42):30', 'high']]);
  at(29); assert.equal((await run()).raised, 0, 'the same threshold the next day is the same alert');
  assert.equal((await db('OpsException').where({ dedupeKey: 'testflight-expiry:1.0.5 (42):30' })).length, 1);
  at(14); assert.equal((await run()).raised, 1);
  assert.deepEqual(await live(), [['testflight-expiry:1.0.5 (42):14', 'high']]);
  // A person resolves the 14-day alert: it is not raised again the next day.
  await db('OpsException').where({ dedupeKey: 'testflight-expiry:1.0.5 (42):14' }).update({ status: 'resolved', resolvedBy: 'usr_ops_person', resolvedAt: clock, resolution: 'New build is in review.' });
  at(13);
  const handled = await run();
  assert.deepEqual([handled.raised, handled.alreadyHandled, await live()], [0, true, []]);
  at(7); assert.equal((await run()).raised, 1);
  at(-1); assert.equal((await run()).raised, 1);
  assert.deepEqual(await live(), [['testflight-expiry:1.0.5 (42):expired', 'high']]);
  const expired = await db('OpsException').where({ dedupeKey: 'testflight-expiry:1.0.5 (42):expired' }).first();
  assert.match(expired.title, /has expired/);
  assert.deepEqual([expired.entityType, expired.entityId, expired.job], ['app_distribution', 'default', 'testflight-expiry-check']);
  assert.equal((await db('OpsException').where({ type: 'testflight_expiry' })).length, 5, 'missing, 30, 14, 7, expired: one row each');

  // A new build: the old alert closes; 10 days out is a fresh 14-day alert for that build.
  await set({ testflightBuildLabel: '1.0.6 (43)', testflightBuildExpiresAt: new Date(clock.getTime() + 10 * 86_400_000) });
  assert.equal((await run()).raised, 1);
  assert.deepEqual(await live(), [['testflight-expiry:1.0.6 (43):14', 'high']]);
  // Moving to the App Store closes it.
  await set({ iosAppStoreUrl: STORE, iosChannel: 'app_store' });
  const moved = await run();
  assert.deepEqual([moved.raised, moved.cleared, await live()], [0, 1, []]);
  await resetConfig();
});
