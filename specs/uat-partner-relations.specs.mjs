// Partner relationships P1: the UAT profile (scripts/uat, UAT_PARTNER_RELATIONS), its accounts and its made-up data. No database.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backendEnv, partnerRelationsPortalEnv } from '../scripts/uat/uat-lib.mjs';
import { PR_PERMISSIONS, UAT_ACCOUNT, isUatStaff } from '../src/services/uat-sign-in-service.mjs';
import { checkSettings } from '../scripts/uat-staff.mjs';

const uat = { UAT_DB_ROLE: 'fitflex_uat_app_prel', UAT_DB_PASSWORD: 'p', FITFLEX_EXPECTED_DB: 'fitflex_uat_prel', JWT_SECRET: 'j' };
const SWITCHES = ['PARTNER_RELATIONSHIPS', 'GYM_CLAIMS', 'GYM_ACTIVATION'];
const demo = fileURLToPath(new URL('../scripts/uat/partner-relations-demo.mjs', import.meta.url));

test('switches: none by default, all when asked, and only the relationship area off for the switch-off check', () => {
  const env = v => backendEnv({ uat: { ...uat, ...(v ? { UAT_PARTNER_RELATIONS: v } : {}) }, baseEnv: { PATH: '/bin', PARTNER_RELATIONSHIPS: 'true' } });
  assert.deepEqual([...SWITCHES.map(f => env()[f]), env().KYC_ENFORCEMENT], [undefined, undefined, undefined, 'off']);
  assert.deepEqual([...SWITCHES.map(f => env('true')[f]), env('true').KYC_ENFORCEMENT], ['true', 'true', 'true', 'on']);
  assert.deepEqual([...SWITCHES.map(f => env('off')[f]), env('off').KYC_ENFORCEMENT], [undefined, 'true', 'true', 'on']);
  assert.deepEqual(partnerRelationsPortalEnv({}), {});
  assert.deepEqual(Object.keys(partnerRelationsPortalEnv({ UAT_PARTNER_RELATIONS: 'true' })), [...SWITCHES, 'PARTNER_VERIFICATION'].map(f => `NEXT_PUBLIC_${f}`));
  assert.deepEqual(Object.keys(partnerRelationsPortalEnv({ UAT_PARTNER_RELATIONS: 'off' })), ['NEXT_PUBLIC_GYM_CLAIMS', 'NEXT_PUBLIC_GYM_ACTIVATION', 'NEXT_PUBLIC_PARTNER_VERIFICATION']);
});

test('accounts: made only by name, one permission each, never two duties in one', () => {
  const env = { FITFLEX_ENV: 'uat', DATABASE_URL: 'postgres://x/fitflex_uat_prel' };
  assert.ok(!checkSettings({ env, args: ['accounts', '--expect-db=fitflex_uat_prel'] }).staff.some(p => p.id.startsWith('uat_pr')));
  const { staff } = checkSettings({ env, args: ['accounts', '--expect-db=fitflex_uat_prel', `--only=${Object.keys(PR_PERMISSIONS)}`] });
  assert.deepEqual(staff.map(p => [p.id, p.aclPermissions]), [['uat_pr_officer_a', ['partner_relations']], ['uat_pr_officer_b', ['partner_relations']], ['uat_pr_manager', ['partner_relations_manage']], ['uat_pr_kyc', ['kyc']]]);
  for (const p of staff) assert.ok(isUatStaff({ ...p, userType: 'admin', portalUser: true, accountStatus: 'active' }), p.id);
  for (const id of ['uat_pr_admin', 'uat_pr_officer_c', 'uat_owner_baraka']) assert.doesNotMatch(id, UAT_ACCOUNT);
});

test('the made-up data refuses anything but a UAT stack on this Mac, uses no reachable phone number and prints no PIN', () => {
  const run = env => spawnSync(process.execPath, [demo, '--expect-db=fitflex_uat_prel', '--api=https://api.example.test'], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  for (const env of [{}, { FITFLEX_ENV: 'production' }, { FITFLEX_ENV: 'uat', NODE_ENV: 'production' }, { FITFLEX_ENV: 'uat' }]) { const r = run(env); assert.equal(r.status, 3, r.stderr); assert.match(r.stderr, /refused/); }
  const src = fs.readFileSync(demo, 'utf8');
  assert.doesNotMatch(src, /\+255\d|\b07[1-8]\d (?!000 999)/); assert.match(src, /\+44 7700 900/);
  assert.doesNotMatch(src, /console\.log\([^\n]*\bpin\b/); assert.match(src, /mode: 0o600/);
});
