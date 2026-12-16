// scripts/uat-staff.mjs: the checks that keep it on a UAT database, the accounts it plans and the links it prints.
// No database is opened here: the refusals all happen before the script connects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSettings, linkFor, plannedStaff } from '../scripts/uat-staff.mjs';

const env = { FITFLEX_ENV: 'uat', NODE_ENV: 'development', DATABASE_URL: 'postgresql://fitflex_uat_app@localhost:5432/fitflex_uat_gymdir' };
const links = ['links', '--expect-db=fitflex_uat_gymdir', '--portal=https://10.0.0.5:4311'];
const run = (args, patch = {}) => checkSettings({ env: { ...env, ...patch }, args });

test('accepts each command on a UAT database; links need an https portal', () => {
  for (const c of ['accounts', 'revoke', 'list']) assert.equal(run([c, '--expect-db=fitflex_uat_gymdir']).ok, true, c);
  const s = run(links);
  assert.equal(s.ok, true);
  assert.equal(s.portal, 'https://10.0.0.5:4311');
  assert.deepEqual(s.staff.map(p => p.id), ['uat_gd_rep', 'uat_gd_supervisor', 'uat_gd_gyms']);
  assert.equal(run(['links', '--expect-db=fitflex_uat_gymdir', '--portal=http://localhost:4311']).ok, true, 'http only on this computer');
  assert.match(run(['links', '--expect-db=fitflex_uat_gymdir', '--portal=http://10.0.0.5:4311']).reason, /https/);
  assert.match(run(['links', '--expect-db=fitflex_uat_gymdir']).reason, /--portal/);
  assert.match(run(['links', '--expect-db=fitflex_uat_gymdir', '--portal=https://fitflex-af-pilot.web.app']).reason, /Firebase Hosting/);
});

test('refuses outside UAT, production, the CI switch, a non-UAT database and a wrong --expect-db', () => {
  assert.match(run(['nothing']).reason, /what to do/);
  assert.match(run(links, { FITFLEX_ENV: '' }).reason, /FITFLEX_ENV/);
  assert.match(run(links, { NODE_ENV: 'production' }).reason, /production/);
  assert.match(run(links, { FITFLEX_USE_CI_DB: '1' }).reason, /FITFLEX_USE_CI_DB/);
  assert.match(run(links, { DATABASE_URL: '' }).reason, /DATABASE_URL/);
  for (const name of ['fitflex', 'fitflex_ci_gymdir', 'fitflex_e2e_x', 'uat_fitflex', 'fitflex_uat_']) {
    assert.match(run([links[0], `--expect-db=${name}`, links[2]], { DATABASE_URL: `postgresql://u@localhost/${name}` }).reason, /not a UAT database/, name);
  }
  assert.match(run(['links', '--expect-db=fitflex_uat_other', links[2]]).reason, /--expect-db must be "fitflex_uat_gymdir"/);
});

test('testers get their own accounts, so several people can test at once; roles can be chosen', () => {
  const s = run([...links, '--testers=T1,t2', '--only=rep,gyms']);
  assert.deepEqual(s.staff.map(p => p.id), ['uat_gd_rep_t1', 'uat_gd_gyms_t1', 'uat_gd_rep_t2', 'uat_gd_gyms_t2']);
  assert.match(run([...links, '--testers=bad-name']).reason, /--testers/);
  assert.match(run([...links, '--only=admin']).reason, /unknown admin/);
});

test('the accounts are made up, portal staff, one directory role each', () => {
  const all = plannedStaff({ testers: ['t1'] });
  assert.deepEqual(all.map(p => [p.id, p.aclPermissions]), [
    ['uat_gd_rep_t1', ['directory']], ['uat_gd_supervisor_t1', ['directory_manage']], ['uat_gd_gyms_t1', ['gyms']]]);
  for (const p of all) {
    assert.match(p.email, /^uat-[a-z]+-t1@example\.test$/);
    assert.match(p.displayName, /^UAT .+ \(T1\)$/);
  }
});

test('a link carries only a one-time code, after "#", which browsers never send to a server', () => {
  assert.equal(linkFor('https://10.0.0.5:4311', 'abc'), 'https://10.0.0.5:4311/uat-sign-in/#c=abc');
});

test('revoke --all covers every UAT staff account (used when testing ends); only for revoke, never mixed with a selection', () => {
  const all = run(['revoke', '--expect-db=fitflex_uat_gymdir', '--all']);
  assert.equal(all.ok, true);
  assert.equal(all.all, true);
  assert.match(run(['links', '--expect-db=fitflex_uat_gymdir', '--portal=https://10.0.0.5:4311', '--all']).reason, /only for revoke/);
  assert.match(run(['revoke', '--expect-db=fitflex_uat_gymdir', '--all', '--only=rep']).reason, /leave out/);
});
