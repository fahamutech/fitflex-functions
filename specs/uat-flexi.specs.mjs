// AI-3B.3 §7: the Flexi profile of the local UAT host, and the session lead's account.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AI_PROVIDER_SETTING, backendEnv, flexiPortalEnv } from '../scripts/uat/uat-lib.mjs';
import { KB_LEAD_PERMISSIONS, UAT_ACCOUNT, isUatStaff } from '../src/services/uat-sign-in-service.mjs';
import { isKnowledgeTester } from '../src/assistant/knowledge/knowledge-tester-service.mjs';
import { checkSettings } from '../scripts/uat-staff.mjs';

const uat = { UAT_DB_ROLE: 'fitflex_uat_app_flexi', UAT_DB_PASSWORD: 'p', FITFLEX_EXPECTED_DB: 'fitflex_uat_flexi', JWT_SECRET: 'j' };

test('Flexi UAT: off by default; on only with UAT_FLEXI=true; no AI provider setting ever reaches the backend', () => {
  const off = backendEnv({ uat, baseEnv: { PATH: '/bin', AI_KNOWLEDGE_ADMIN: 'true' } });
  assert.equal(off.AI_KNOWLEDGE_ADMIN, undefined);
  assert.deepEqual(flexiPortalEnv(uat), {});
  const secrets = { OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', FLEXI_MODEL_CONNECTOR: 'live', AI_LIVE_INFERENCE: 'true' };
  const on = backendEnv({ uat: { ...uat, UAT_FLEXI: 'true', ...secrets }, baseEnv: { PATH: '/bin', ...secrets } });
  assert.equal(on.AI_KNOWLEDGE_ADMIN, 'true');
  assert.deepEqual(Object.keys(on).filter(k => AI_PROVIDER_SETTING.test(k) || /OPENAI|ANTHROPIC/.test(k)), []);
  assert.deepEqual(flexiPortalEnv({ UAT_FLEXI: 'true' }), { NEXT_PUBLIC_AI_KNOWLEDGE_ADMIN: 'true' });
});

test('the session lead: UAT only, made only by name, never a reviewer, approver, publisher or tester', () => {
  assert.deepEqual([...KB_LEAD_PERMISSIONS], ['knowledge_view', 'knowledge_author']);
  assert.match('uat_kb_lead', UAT_ACCOUNT);
  const env = { FITFLEX_ENV: 'uat', DATABASE_URL: 'postgres://x/fitflex_uat_flexi' };
  assert.ok(!checkSettings({ env, args: ['accounts', '--expect-db=fitflex_uat_flexi'] }).staff.some(p => p.id.startsWith('uat_kb')), 'not one of the default accounts');
  const made = checkSettings({ env, args: ['accounts', '--expect-db=fitflex_uat_flexi', '--only=kb_lead'] });
  assert.deepEqual([made.ok, made.staff[0].id, made.staff[0].email, made.staff[0].aclPermissions], [true, 'uat_kb_lead', 'uat-kb-lead@example.test', ['knowledge_view', 'knowledge_author']]);
  const row = { ...made.staff[0], userType: 'admin', portalUser: true, accountStatus: 'active' };
  assert.equal(isUatStaff(row), true);
  assert.equal(isKnowledgeTester(row), false);
  assert.equal(checkSettings({ env: { ...env, DATABASE_URL: 'postgres://x/fitflex_live' }, args: ['accounts', '--expect-db=fitflex_live', '--only=kb_lead'] }).ok, false);
});

test('the operator loads drafts without printing a link, and ends the lead\'s session afterwards', () => {
  const src = fs.readFileSync(new URL('../scripts/uat/uat.mjs', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async function flexi()'), src.indexOf('// ── portal ──'));
  assert.doesNotMatch(body, /say\([^)]*(code|token)/);
  assert.match(body, /'revoke', db, '--only=kb_lead'/);
});
