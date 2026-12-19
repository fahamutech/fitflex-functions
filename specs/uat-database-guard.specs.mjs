// UAT database isolation (src/infra/uat-database-guard.mjs, wired in src/infra/knex-store.mjs).
// The rules are checked as functions, then for real: throwaway roles and fitflex_uat_spec_* databases on the isolated
// test server (DATABASE_URL_CI), and a backend start-up in a child process. Nothing here connects to production: the
// "production" addresses below are refused before any connection is tried.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { checkUatSettings, judgeConnection, verifyUatAtStartup, verifyUatConnection } from '../src/infra/uat-database-guard.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SECRET = 'uat-only-secret-for-this-spec';
const base = { FITFLEX_ENV: 'uat', NODE_ENV: 'development', FITFLEX_EXPECTED_DB: 'fitflex_uat_gymdir', JWT_SECRET: SECRET };
const URL_OK = 'postgresql://fitflex_uat_app:pw@localhost:5432/fitflex_uat_gymdir';
const check = (env, url = URL_OK) => checkUatSettings({ ...base, ...env }, url);

test('outside UAT nothing is refused; a UAT-named database only gets a warning that the safeguards are off', () => {
  assert.deepEqual(checkUatSettings({}, 'postgresql://u@db.example.com/fitflex'), { ok: true, skipped: true, warning: null });
  const r = checkUatSettings({}, URL_OK);
  assert.equal(r.ok, true);
  assert.match(r.warning, /safeguards are OFF/);
});

test('UAT accepts the expected local database through a fitflex_uat_* account', () => {
  assert.deepEqual(check({}), { ok: true, database: 'fitflex_uat_gymdir', account: 'fitflex_uat_app' });
  assert.equal(check({}, 'postgresql://fitflex_uat_app@127.0.0.1/fitflex_uat_gymdir').ok, true);
  assert.equal(check({}, 'postgres://fitflex_uat_app@[::1]:5432/fitflex_uat_gymdir').ok, true);
});

test('UAT refuses a wrong or missing expected database, and a URL that names another database', () => {
  assert.equal(check({ FITFLEX_EXPECTED_DB: '' }).code, 'expected_db_missing');
  assert.equal(check({ FITFLEX_EXPECTED_DB: 'fitflex' }).code, 'expected_db_not_uat');
  assert.equal(check({ FITFLEX_EXPECTED_DB: 'fitflex_ci_x' }).code, 'expected_db_not_uat');
  assert.equal(check({}, 'postgresql://fitflex_uat_app@localhost/fitflex_uat_other').code, 'database_mismatch');
  assert.equal(check({}, 'not a url').code, 'database_url_invalid');
  assert.equal(check({}, 'mysql://fitflex_uat_app@localhost/fitflex_uat_gymdir').code, 'database_url_invalid');
});

test('UAT refuses production-like credentials before connecting: a hosted address, or a non-UAT account', () => {
  // Made-up hosted addresses: refused on the address alone, so nothing is ever tried.
  assert.equal(check({}, 'postgresql://fitflex_uat_app:pw@db.fitflex-prod.example.com:5432/fitflex_uat_gymdir').code, 'database_not_local');
  assert.equal(check({}, 'postgresql://fitflex_uat_app:pw@10.0.0.9/fitflex_uat_gymdir').code, 'database_not_local');
  assert.equal(check({}, 'postgresql://fitflex_uat_app@localhost/fitflex_uat_gymdir?host=db.example.com').code, 'database_not_local');
  for (const account of ['postgres', 'fitflex', 'fitflex_prod', 'chollo', '']) {
    assert.equal(check({}, `postgresql://${account}${account ? '@' : ''}localhost/fitflex_uat_gymdir`).code, 'database_account_not_uat', account || '(none)');
  }
});

test('UAT refuses production settings: NODE_ENV, the CI switch, the development secret and every production integration', () => {
  assert.equal(check({ NODE_ENV: 'production' }).code, 'production_node_env');
  assert.equal(check({ FITFLEX_USE_CI_DB: '1' }).code, 'ci_database_switch');
  assert.equal(check({ JWT_SECRET: '' }).code, 'jwt_secret');
  assert.equal(check({ JWT_SECRET: 'fitflex-dev-secret-change-me' }).code, 'jwt_secret');
  for (const k of ['FIREBASE_SERVICE_ACCOUNT', 'GOOGLE_APPLICATION_CREDENTIALS', 'SMS_PROVIDER', 'BEEM_API_KEY', 'MAILGUN_API_KEY', 'AZAMPAY_CLIENT_ID',
    'SELCOM_API_KEY', 'WHATSAPP_TOKEN', 'META_APP_SECRET', 'AFRICAS_TALKING_API_KEY', 'OPS_ALERT_EMAILS']) {
    const r = check({ [k]: 'x' });
    assert.equal(r.code, 'production_integration', k);
    assert.match(r.reason, new RegExp(k));
  }
  assert.equal(check({ AZAMPAY_CLIENT_ID: '' }).ok, true, 'an empty setting is not configured');
});

test('a connection is judged on what the database itself says', () => {
  const good = { database: 'fitflex_uat_gymdir', account: 'fitflex_uat_app', super: false, createdb: false, createrole: false, replication: false, bypassrls: false, owner: 'fitflex_uat_app', memberships: 0 };
  assert.deepEqual(judgeConnection(good, 'fitflex_uat_gymdir'), { ok: true });
  assert.equal(judgeConnection({ ...good, database: 'fitflex' }, 'fitflex_uat_gymdir').code, 'connected_database_mismatch');
  assert.equal(judgeConnection({ ...good, account: 'postgres' }, 'fitflex_uat_gymdir').code, 'connected_account_not_uat');
  for (const right of ['super', 'createdb', 'createrole', 'replication', 'bypassrls']) {
    assert.equal(judgeConnection({ ...good, [right]: true }, 'fitflex_uat_gymdir').code, 'account_too_powerful', right);
  }
  assert.equal(judgeConnection({ ...good, memberships: 1 }, 'fitflex_uat_gymdir').code, 'account_inherits_roles');
  assert.equal(judgeConnection({ ...good, owner: 'postgres' }, 'fitflex_uat_gymdir').code, 'database_not_owned');
  assert.equal(judgeConnection(undefined, 'fitflex_uat_gymdir').code, 'connection_unreadable');
});

// ── For real, on throwaway resources of the isolated test server ──────────────────────────────────────────────
const adminUrl = process.env.DATABASE_URL_CI;
const tag = randomBytes(4).toString('hex');
const DB = `fitflex_uat_spec_${tag}`;
const ROLE = `fitflex_uat_spec_${tag}`;
const POWERFUL = `fitflex_uat_spec_${tag}_cdb`;
const PASSWORD = randomBytes(12).toString('hex');
const urlAs = (role, database) => { const u = new URL(adminUrl); u.username = role; u.password = PASSWORD; u.pathname = `/${database}`; return u.toString(); };
const adminDb = () => { const u = new URL(adminUrl); return u.pathname.replace(/^\//, ''); };
let admin;

before(async () => {
  if (!adminUrl) return;
  admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create role "${ROLE}" login password '${PASSWORD}'`);
  await admin.query(`create role "${POWERFUL}" login createdb password '${PASSWORD}'`);
  await admin.query(`create database "${DB}" owner "${ROLE}"`);
});

after(async () => {
  if (!admin) return;
  await admin.query(`drop database if exists "${DB}" with (force)`);
  await admin.query(`drop role if exists "${ROLE}"`);
  await admin.query(`drop role if exists "${POWERFUL}"`);
  await admin.end();
});

const onConnection = async (url, expected) => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return await verifyUatConnection(async sql => (await c.query(sql)).rows, expected); } finally { await c.end(); }
};

test('real connections: the UAT account on its own database passes; others are refused', { skip: !adminUrl && 'needs DATABASE_URL_CI' }, async () => {
  assert.deepEqual(await onConnection(urlAs(ROLE, DB), DB), { ok: true });
  // The test server's own (powerful) account on the UAT database.
  const asAdmin = new URL(adminUrl); asAdmin.pathname = `/${DB}`;
  const r1 = await onConnection(asAdmin.toString(), DB);
  assert.equal(r1.ok, false);
  assert.match(r1.code, /connected_account_not_uat|account_too_powerful/);
  // The UAT account reaching a database that is not the expected one.
  assert.equal((await onConnection(urlAs(ROLE, adminDb()), DB)).code, 'connected_database_mismatch');
  // A fitflex_uat_* account with the right to create databases.
  assert.equal((await onConnection(urlAs(POWERFUL, DB), DB)).code, 'account_too_powerful');
  await assert.rejects(verifyUatAtStartup(urlAs(POWERFUL, DB), DB), /account_too_powerful|rights UAT must not have/);
  await verifyUatAtStartup(urlAs(ROLE, DB), DB);
});

/** Start the backend's database layer in a child process, as the backend does, and report how it ended. */
function startBackend(env) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/infra/knex-store.mjs'); setTimeout(() => process.exit(0), 3000);"], {
    cwd: ROOT, encoding: 'utf8', timeout: 30_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DB_POOL_IDLE_TIMEOUT_MS: '200', ...env },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test('start-up: the backend starts on the right UAT database and stops on a wrong one', { skip: !adminUrl && 'needs DATABASE_URL_CI' }, () => {
  const env = { ...base, FITFLEX_EXPECTED_DB: DB };
  const ok = startBackend({ ...env, DATABASE_URL: urlAs(ROLE, DB) });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, new RegExp(`UAT database verified: ${DB} as ${ROLE}`));

  const powerful = startBackend({ ...env, DATABASE_URL: urlAs(POWERFUL, DB) });
  assert.notEqual(powerful.code, 0);
  assert.match(powerful.out, /FATAL: \[uat-guard\].*rights UAT must not have: createdb/);

  const wrongDb = startBackend({ ...env, DATABASE_URL: urlAs(ROLE, adminDb()) });
  assert.notEqual(wrongDb.code, 0);
  assert.match(wrongDb.out, /FATAL: \[uat-guard\].*FITFLEX_EXPECTED_DB/);

  const hosted = startBackend({ ...env, DATABASE_URL: `postgresql://${ROLE}:x@db.fitflex-prod.example.com:5432/${DB}` });
  assert.notEqual(hosted.code, 0);
  assert.match(hosted.out, /FATAL: \[uat-guard\].*not this computer/);

  const integration = startBackend({ ...env, DATABASE_URL: urlAs(ROLE, DB), AZAMPAY_CLIENT_ID: 'x' });
  assert.notEqual(integration.code, 0);
  assert.match(integration.out, /FATAL: \[uat-guard\].*AZAMPAY_CLIENT_ID/);
});
