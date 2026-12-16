// scripts/uat-staff.mjs: the checks that keep it on a UAT database, and the sign-in links it prints.
// No database is opened here: the refusals all happen before the script connects.
import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { checkSettings, signLink, UAT_STAFF } from '../scripts/uat-staff.mjs';

const SECRET = 'uat-only-secret-for-this-spec';
const ok = {
  env: { NODE_ENV: 'development', DATABASE_URL: 'postgresql://localhost:5432/fitflex_uat_gymdir', JWT_SECRET: SECRET },
  args: ['--expect-db=fitflex_uat_gymdir', '--portal=http://10.0.0.5:4311'],
};
const refused = (patch, args = ok.args) => checkSettings({ env: { ...ok.env, ...patch }, args });

test('accepts a UAT database, its name and a UAT portal; all three people by default, 12 hours', () => {
  const s = checkSettings(ok);
  assert.equal(s.ok, true);
  assert.equal(s.dbName, 'fitflex_uat_gymdir');
  assert.equal(s.portal, 'http://10.0.0.5:4311');
  assert.equal(s.hours, 12);
  assert.deepEqual(s.staff.map(p => p.key), ['rep', 'supervisor', 'gyms']);
});

test('refuses anything that is not a UAT database', () => {
  for (const name of ['fitflex', 'fitflex_prod', 'fitflex_ci_gymdir', 'fitflex_e2e_x', 'uat_fitflex', 'fitflex_uat_']) {
    const s = refused({ DATABASE_URL: `postgresql://localhost:5432/${name}` }, [`--expect-db=${name}`, '--portal=http://10.0.0.5:4311']);
    assert.equal(s.ok, false, name);
    assert.match(s.reason, /not a UAT database/);
  }
});

test('refuses production, the CI switch, a missing URL, a wrong --expect-db and the development secret', () => {
  assert.match(refused({ NODE_ENV: 'production' }).reason, /production/);
  assert.match(refused({ FITFLEX_USE_CI_DB: '1' }).reason, /FITFLEX_USE_CI_DB/);
  assert.match(refused({ DATABASE_URL: '' }).reason, /DATABASE_URL is not set/);
  assert.match(checkSettings({ env: ok.env, args: ['--expect-db=fitflex_uat_other', '--portal=http://10.0.0.5:4311'] }).reason, /--expect-db must be "fitflex_uat_gymdir"/);
  assert.match(refused({ JWT_SECRET: '' }).reason, /JWT_SECRET/);
  assert.match(refused({ JWT_SECRET: 'fitflex-dev-secret-change-me' }).reason, /JWT_SECRET/);
});

test('refuses a missing or Firebase Hosting portal, bad hours and unknown people', () => {
  const withArgs = (...extra) => checkSettings({ env: ok.env, args: ['--expect-db=fitflex_uat_gymdir', ...extra] });
  assert.match(withArgs().reason, /--portal/);
  assert.match(withArgs('--portal=ftp://x').reason, /http\(s\)/);
  assert.match(withArgs('--portal=https://fitflex-af-pilot.web.app').reason, /Firebase Hosting/);
  assert.match(withArgs('--portal=https://fitflex-af-pilot.firebaseapp.com').reason, /Firebase Hosting/);
  assert.match(withArgs('--portal=http://10.0.0.5:4311', '--hours=0').reason, /--hours/);
  assert.match(withArgs('--portal=http://10.0.0.5:4311', '--hours=25').reason, /--hours/);
  assert.match(withArgs('--portal=http://10.0.0.5:4311', '--only=rep,admin').reason, /unknown admin/);
  assert.deepEqual(withArgs('--portal=http://10.0.0.5:4311', '--only=gyms').staff.map(p => p.id), ['uat_gd_gyms']);
});

test('the test people are made up, portal staff, one directory role each', () => {
  assert.deepEqual(UAT_STAFF.map(p => p.aclPermissions), [['directory'], ['directory_manage'], ['gyms']]);
  for (const p of UAT_STAFF) {
    assert.match(p.id, /^uat_gd_/);
    assert.match(p.email, /@example\.test$/);
    assert.match(p.displayName, /^UAT /);
  }
});

test('a link carries a normal portal staff session, signed with the UAT secret, for the hours asked', () => {
  const issuedAtSeconds = 1_800_000_000;
  const link = signLink({ person: UAT_STAFF[0], personId: 'per_1', secret: SECRET, portal: 'http://10.0.0.5:4311', hours: 4, issuedAtSeconds });
  assert.match(link, /^http:\/\/10\.0\.0\.5:4311\/uat-sign-in\/#t=/);
  const token = link.split('#t=')[1];
  const claims = jwt.verify(token, SECRET, { issuer: 'fitflex', clockTimestamp: issuedAtSeconds + 60 });
  assert.equal(claims.sub, 'uat_gd_rep');
  assert.equal(claims.userType, 'admin');
  assert.equal(claims.portalUser, true);
  assert.deepEqual(claims.aclPermissions, ['directory']);
  assert.equal(claims.pid, 'per_1');
  assert.equal(claims.iat, issuedAtSeconds);
  assert.equal(claims.exp - claims.iat, 4 * 3600);
  assert.equal(claims.purpose, undefined, 'a session, not a one-step token');
  assert.throws(() => jwt.verify(token, 'another-secret', { issuer: 'fitflex', clockTimestamp: issuedAtSeconds + 60 }), /invalid signature/,
    'a backend with any other secret (the live one) refuses it');
});
