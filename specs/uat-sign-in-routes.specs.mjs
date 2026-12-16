// functions/uat-sign-in.mjs: both routes answer 404 unless the backend runs as UAT, and never let a browser cache or
// pass on what they return. The service behind them is covered in uat-sign-in.specs.mjs.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { uatSignInRedeem, uatSignOut } from '../functions/uat-sign-in.mjs';
import { db } from '../src/infra/knex-store.mjs';

const res = () => ({
  statusCode: 200, body: null, headers: {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, set(h) { Object.assign(this.headers, h); return this; },
});
const saved = { FITFLEX_ENV: process.env.FITFLEX_ENV, NODE_ENV: process.env.NODE_ENV };
after(async () => { Object.assign(process.env, saved); if (saved.FITFLEX_ENV === undefined) delete process.env.FITFLEX_ENV; await db.destroy(); });

test('outside UAT both routes answer 404, with no-store headers', async () => {
  delete process.env.FITFLEX_ENV;
  for (const route of [uatSignInRedeem, uatSignOut]) {
    const r = res();
    await route.onRequest({ body: { code: 'A'.repeat(43) }, user: { sub: 'uat_gd_rep' }, headers: {}, ip: '127.0.0.1' }, r);
    assert.equal(r.statusCode, 404, route.path);
    assert.equal(r.headers['Cache-Control'], 'no-store');
    assert.equal(r.headers['Referrer-Policy'], 'no-referrer');
  }
  process.env.FITFLEX_ENV = 'uat'; process.env.NODE_ENV = 'production';
  const r = res();
  await uatSignInRedeem.onRequest({ body: { code: 'A'.repeat(43) }, headers: {}, ip: '127.0.0.1' }, r);
  assert.equal(r.statusCode, 404, 'never with NODE_ENV=production');
});

test('in UAT an unknown code is refused, and sign-out needs a signed-in person (guarded route)', async () => {
  process.env.FITFLEX_ENV = 'uat'; process.env.NODE_ENV = 'development';
  const r = res();
  await uatSignInRedeem.onRequest({ body: { code: 'B'.repeat(43) }, headers: {}, ip: '127.0.0.1' }, r);
  assert.equal(r.statusCode, 401);
  assert.deepEqual(r.body, { error: 'link_used_expired_or_replaced' });
  assert.equal(typeof uatSignOut.onGuard, 'function');
  assert.equal(uatSignInRedeem.onGuard, undefined, 'redeeming needs no session: the code is the proof');
});

// ── The whole session life cycle through the real routes and the real auth guard (requireAuth) ──────────────────
import { requireAuth, signSession, invalidateAccountStatus } from '../src/auth/jwt.mjs';
import { createUatSignInService } from '../src/services/uat-sign-in-service.mjs';
import { uatSignInService } from '../src/bootstrap/services.mjs';

const TESTER = `uat_gd_rep_rt${Math.random().toString(36).slice(2, 7)}`;
const guard = requireAuth();
/** What the auth guard says about a bearer session: 'ok' or the error code. */
const guardSays = async (token) => {
  const r = res(); let passed = false;
  await guard({ headers: { authorization: `Bearer ${token}` } }, r, () => { passed = true; });
  return passed ? 'ok' : r.body?.error;
};
const redeemVia = async (code) => { const r = res(); await uatSignInRedeem.onRequest({ body: { code }, headers: {}, ip: '127.0.0.9' }, r); return r; };

test('life cycle: redeem once, use, sign out on the server (refused at once), a used link stays used', async (t) => {
  process.env.FITFLEX_ENV = 'uat'; process.env.NODE_ENV = 'development';
  await db('User').insert({ id: TESTER, userType: 'admin', displayName: 'UAT RT', email: `${TESTER.replace(/_/g, '-')}@example.test`, portalUser: true, aclPermissions: ['directory'], accountStatus: 'active', approvalStatus: 'approved', updatedAt: new Date() });
  t.after(async () => { await db('VerificationCode').where({ requestedBy: TESTER }).delete(); await db('User').where({ id: TESTER }).delete(); });

  const { code } = await uatSignInService.issueLink(TESTER);
  const first = await redeemVia(code);
  assert.equal(first.statusCode, 200);
  const { token } = first.body;
  assert.equal(await guardSays(token), 'ok');

  // Reuse of an already redeemed link.
  const again = await redeemVia(code);
  assert.equal(again.statusCode, 401);
  assert.deepEqual(again.body, { error: 'link_used_expired_or_replaced' });

  // Successful server-side sign-out: the same session is refused immediately (same backend process).
  const out = res();
  await uatSignOut.onRequest({ user: { sub: TESTER }, headers: {} }, out);
  assert.equal(out.statusCode, 200);
  assert.equal(await guardSays(token), 'session_ended');
});

test('operator revocation: unused links stop at once; sessions end within the 30-second status cache', async (t) => {
  process.env.FITFLEX_ENV = 'uat'; process.env.NODE_ENV = 'development';
  const id = `${TESTER}o`;
  await db('User').insert({ id, userType: 'admin', displayName: 'UAT RT2', email: `${id.replace(/_/g, '-')}@example.test`, portalUser: true, aclPermissions: ['directory'], accountStatus: 'active', approvalStatus: 'approved', updatedAt: new Date() });
  t.after(async () => { await db('VerificationCode').where({ requestedBy: id }).delete(); await db('User').where({ id }).delete(); });
  const { code: used } = await uatSignInService.issueLink(id);
  const { token } = (await redeemVia(used)).body;
  // Issued at least one whole second before the revocation, like a real session.
  await new Promise(r => setTimeout(r, 1100));
  const { code: unused } = await uatSignInService.issueLink(id);
  assert.equal(await guardSays(token), 'ok'); // cached as active in this backend process

  // The operator script runs in ANOTHER process: it cannot clear this process's cache.
  const operator = createUatSignInService({ db, signSession: () => { throw new Error('never'); } });
  assert.equal(await operator.revokeLinks(id), 1);
  assert.deepEqual(await operator.endSessions(id), { ended: true });
  assert.equal((await redeemVia(unused)).statusCode, 401, 'an unused link is dead at once');
  // Until the cache entry expires (at most 30 s) the backend may still accept the session; then it refuses it.
  invalidateAccountStatus(id); // = the 30-second expiry
  assert.equal(await guardSays(token), 'session_ended');
});

test('session expiry: an 8-hour session is refused after it expires', async () => {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: TESTER, userType: 'admin', portalUser: true, aclPermissions: ['directory'] };
  assert.equal(await guardSays(signSession({ ...claims, iat: now - 8 * 3600 - 5 }, 8 * 3600)), 'unauthenticated');
  const live = signSession({ ...claims, iat: now - 8 * 3600 + 60 }, 8 * 3600);
  assert.notEqual(await guardSays(live), 'unauthenticated', 'one minute before expiry it is still a session');
});
