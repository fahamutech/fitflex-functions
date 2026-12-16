// UAT test sign-in (src/services/uat-sign-in-service.mjs, functions/uat-sign-in.mjs) on the isolated CI database.
// Links work once, for 15 minutes; a newer link revokes older unused ones; sessions last 8 hours; sign-out ends them
// on the server; nothing works outside UAT or for anyone but the made-up uat_gd_* staff.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { db } from '../src/infra/knex-store.mjs';
import { createUatSignInService, uatSignInAvailable } from '../src/services/uat-sign-in-service.mjs';

const SECRET_FREE_SIGN = (claims, ttl) => jwt.sign(claims, 'spec-secret', { expiresIn: ttl, issuer: 'fitflex' });
const run = Math.random().toString(36).slice(2, 8);
const REP = `uat_gd_rep_s${run}`.slice(0, 22);
const GYMS = `uat_gd_gyms_s${run}`.slice(0, 23);
const OUTSIDER = `usr_spec_uat_${run}`;
const UAT = { FITFLEX_ENV: 'uat', NODE_ENV: 'development' };
let clock = new Date('2026-12-16T10:00:00Z');
const svc = (env = UAT) => createUatSignInService({ db, signSession: SECRET_FREE_SIGN, now: () => clock, env });
const staffRow = (id, acl, extra = {}) => ({
  id, userType: 'admin', displayName: `UAT ${id}`, email: `${id.replace(/_/g, '-')}@example.test`, portalUser: true,
  aclPermissions: acl, accountStatus: 'active', approvalStatus: 'approved', updatedAt: new Date(), ...extra,
});

before(async () => {
  await db('User').insert([staffRow(REP, ['directory']), staffRow(GYMS, ['gyms']), staffRow(OUTSIDER, ['directory'])]);
});
after(async () => {
  await db('VerificationCode').whereIn('requestedBy', [REP, GYMS, OUTSIDER]).delete();
  await db('User').whereIn('id', [REP, GYMS, OUTSIDER]).delete();
  await db.destroy();
});

test('only a UAT backend offers test sign-in', () => {
  assert.equal(uatSignInAvailable(UAT), true);
  assert.equal(uatSignInAvailable({ FITFLEX_ENV: 'uat', NODE_ENV: 'production' }), false);
  assert.equal(uatSignInAvailable({}), false);
  assert.equal(uatSignInAvailable({ FITFLEX_ENV: 'staging' }), false);
});

test('a link works once and opens an 8-hour staff session; only the code hash is stored', async () => {
  const s = svc();
  const { code, expiresAt } = await s.issueLink(REP);
  assert.equal(+expiresAt - +clock, 15 * 60_000);
  const stored = await db('VerificationCode').where({ requestedBy: REP, purpose: 'uat_sign_in' }).orderBy('createdAt', 'desc').first();
  assert.notEqual(stored.codeHash, code);
  assert.equal(JSON.stringify(stored).includes(code), false, 'the code itself is never stored');

  const first = await s.redeem(code);
  assert.ok(first.token);
  const claims = jwt.verify(first.token, 'spec-secret', { issuer: 'fitflex', clockTimestamp: Math.floor(+clock / 1000) + 60 });
  assert.equal(claims.sub, REP);
  assert.equal(claims.portalUser, true);
  assert.deepEqual(claims.aclPermissions, ['directory']);
  assert.equal(claims.exp - claims.iat, 8 * 3600);
  assert.equal(claims.purpose, undefined);
  assert.equal(first.user.displayName, `UAT ${REP}`);

  assert.deepEqual(await s.redeem(code), { error: 'link_used_expired_or_replaced', status: 401 }, 'a second use is refused');
});

test('a link expires after 15 minutes', async () => {
  const s = svc();
  const { code } = await s.issueLink(REP);
  clock = new Date(+clock + 15 * 60_000 + 1000);
  assert.equal((await s.redeem(code)).status, 401);
});

test('a newer link revokes the unused older one at once; other people are not affected', async () => {
  const s = svc();
  const older = await s.issueLink(REP);
  const other = await s.issueLink(GYMS);
  const newer = await s.issueLink(REP);
  assert.equal((await s.redeem(older.code)).status, 401);
  assert.ok((await s.redeem(newer.code)).token);
  assert.ok((await s.redeem(other.code)).token);
});

test('only made-up UAT staff can get a link; malformed codes are refused without a lookup', async () => {
  const s = svc();
  await assert.rejects(s.issueLink(OUTSIDER), /not a UAT staff account/);
  await assert.rejects(s.issueLink('uat_gd_nobody'), /not a UAT staff account/);
  assert.equal((await s.redeem('short')).status, 400);
  assert.equal((await s.redeem(undefined)).status, 400);
  assert.equal((await s.redeem('A'.repeat(43))).status, 401);
});

test('a suspended UAT account cannot use a link it was given before', async () => {
  const s = svc();
  const { code } = await s.issueLink(GYMS);
  await db('User').where({ id: GYMS }).update({ accountStatus: 'suspended' });
  try {
    assert.equal((await s.redeem(code)).status, 401);
  } finally {
    await db('User').where({ id: GYMS }).update({ accountStatus: 'active' });
  }
});

test('outside UAT nothing works: no links, no redemption, no sign-out', async () => {
  const s = svc({ FITFLEX_ENV: '', NODE_ENV: 'development' });
  await assert.rejects(s.issueLink(REP), /not available/);
  assert.equal((await s.redeem('A'.repeat(43))).status, 404);
  assert.equal((await s.endSessions(REP)).status, 404);
  const prod = svc({ FITFLEX_ENV: 'uat', NODE_ENV: 'production' });
  assert.equal((await prod.redeem('A'.repeat(43))).status, 404);
});

test('signing out ends that test person\'s sessions on the server, and only test people can be signed out this way', async () => {
  const s = svc();
  clock = new Date();
  const before = Date.now();
  assert.deepEqual(await s.endSessions(REP), { ended: true });
  const row = await db('User').where({ id: REP }).first('sessionsValidAfter');
  assert.ok(+row.sessionsValidAfter > before);
  assert.equal((await s.endSessions(OUTSIDER)).status, 403);
  assert.equal((await db('User').where({ id: OUTSIDER }).first('sessionsValidAfter')).sessionsValidAfter, null);
});

test('signing out ends a session issued earlier in the same second (whole-second cut-off, fail-safe)', async () => {
  clock = new Date('2026-12-16T12:00:00.400Z');
  const s = svc();
  const { code } = await s.issueLink(REP);
  const { token } = await s.redeem(code);
  const { iat } = jwt.decode(token);
  assert.equal(iat, Math.floor(+clock / 1000));
  clock = new Date('2026-12-16T12:00:00.900Z');
  await s.endSessions(REP);
  const { sessionsValidAfter } = await db('User').where({ id: REP }).first('sessionsValidAfter');
  assert.equal(sessionsValidAfter.toISOString(), '2026-12-16T12:00:01.000Z');
  assert.ok(iat * 1000 < +sessionsValidAfter, 'the backend refuses it as session_ended');
  // A session from a link redeemed after that second is valid again.
  clock = new Date('2026-12-16T12:00:02.000Z');
  const next = await s.issueLink(REP);
  assert.ok(jwt.decode((await s.redeem(next.code)).token).iat * 1000 >= +sessionsValidAfter);
});
