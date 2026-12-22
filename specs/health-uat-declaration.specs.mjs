// D-R76 as amended 2026-12-22 (founder M6f brief, Part B): /health declares "uat" only when the UAT database guard
// proves isolation, never on a label. Pure rules first, then for real: a throwaway fitflex_uat_spec_* role and
// database on the isolated test server (DATABASE_URL_CI) and the backend's /health answered in a child process.
// Nothing here connects to production: hosted addresses are refused before any connection is tried.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { health, healthAnswer, healthBody } from '../functions/health.mjs';
import { NON_SYNTHETIC_ACCOUNTS_SQL, SYNTHETIC_EMAIL, uatDeclaration } from '../src/infra/uat-database-guard.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PROD = { status: 'ok', service: 'fitflex-functions', version: '1.0' };
const SECRET = 'uat-only-secret-for-this-spec';
const ENV = { FITFLEX_ENV: 'uat', NODE_ENV: 'development', FITFLEX_EXPECTED_DB: 'fitflex_uat_gymdir', JWT_SECRET: SECRET };
const URL_OK = 'postgresql://fitflex_uat_app:pw@localhost:5432/fitflex_uat_gymdir';
const GOOD = { database: 'fitflex_uat_gymdir', account: 'fitflex_uat_app', super: false, createdb: false, createrole: false, replication: false, bypassrls: false, owner: 'fitflex_uat_app', memberships: 0 };
const facts = (over = {}) => ({ env: ENV, connectionString: URL_OK, verified: { database: 'fitflex_uat_gymdir' }, connection: GOOD, nonSyntheticAccounts: 0, ...over });

test('production (FITFLEX_ENV unset): the answer is exactly as before, and nothing is loaded or queried', async () => {
  assert.equal(JSON.stringify(healthBody()), JSON.stringify(PROD));
  assert.deepEqual(await healthAnswer({}), PROD);
  let code; let json;
  const saved = process.env.FITFLEX_ENV;
  delete process.env.FITFLEX_ENV;
  try {
    await health.onRequest({}, { status(c) { code = c; return this; }, json(b) { json = b; return this; } });
  } finally { if (saved !== undefined) process.env.FITFLEX_ENV = saved; }
  assert.equal(code, 200);
  assert.deepEqual(json, PROD);
});

test('a label alone is never proof: FITFLEX_ENVIRONMENT_LABEL=uat (or any label) declares nothing', async () => {
  for (const v of ['uat', 'UAT', 'production', '']) assert.deepEqual(await healthAnswer({ FITFLEX_ENVIRONMENT_LABEL: v }), PROD, v);
  assert.deepEqual(uatDeclaration(facts({ env: { FITFLEX_ENVIRONMENT_LABEL: 'uat' } })), { ok: false, code: 'not_uat' });
});

test('every isolation check must pass; each failure is refused with its own code', () => {
  const ok = uatDeclaration(facts());
  assert.deepEqual(ok, { ok: true, declaration: { environment: 'uat', uat: { database: 'fitflex_uat_gymdir', databaseVerified: true, integrations: 'none', data: 'synthetic' } } });
  const cases = [
    // approved destination / isolated database identity
    [{ connectionString: 'postgresql://fitflex_uat_app:pw@db.fitflex-prod.example.com:5432/fitflex_uat_gymdir' }, 'database_not_local'],
    [{ connectionString: 'postgresql://postgres:pw@localhost:5432/fitflex_uat_gymdir' }, 'database_account_not_uat'],
    [{ connectionString: 'postgresql://fitflex_uat_app:pw@localhost:5432/fitflex' }, 'database_mismatch'],
    [{ env: { ...ENV, FITFLEX_EXPECTED_DB: 'fitflex' } }, 'expected_db_not_uat'],
    [{ verified: null }, 'database_not_verified'],
    [{ verified: { database: 'fitflex_uat_other' } }, 'database_not_verified'],
    [{ connection: null }, 'connection_unreadable'],
    [{ connection: { ...GOOD, database: 'fitflex' } }, 'connected_database_mismatch'],
    [{ connection: { ...GOOD, super: true } }, 'account_too_powerful'],
    // no production configuration fallback; no live payment, settlement or notification processing
    [{ env: { ...ENV, NODE_ENV: 'production' } }, 'production_node_env'],
    [{ env: { ...ENV, JWT_SECRET: 'fitflex-dev-secret-change-me' } }, 'jwt_secret'],
    [{ env: { ...ENV, AZAMPAY_CLIENT_ID: 'x' } }, 'production_integration'],
    [{ env: { ...ENV, FIREBASE_SERVICE_ACCOUNT: 'x' } }, 'production_integration'],
    [{ env: { ...ENV, BEEM_API_KEY: 'x' } }, 'production_integration'],
    [{ env: { ...ENV, WHATSAPP_TOKEN: 'x' } }, 'production_integration'],
    // synthetic data
    [{ nonSyntheticAccounts: 1 }, 'non_synthetic_accounts'],
    [{ nonSyntheticAccounts: null }, 'data_unchecked'],
  ];
  for (const [over, code] of cases) assert.deepEqual(uatDeclaration(facts(over)), { ok: false, code }, code);
  assert.deepEqual(healthBody({ ok: false, code: 'non_synthetic_accounts' }), { ...PROD, uatProblem: 'non_synthetic_accounts' });
});

test('synthetic e-mail: reserved test domains only', () => {
  for (const e of ['uat-admin@example.test', 'a@b.invalid', 'x@demo.example', 'x@localhost', 'x@example.com', 'x@mail.example.org']) assert.ok(SYNTHETIC_EMAIL.test(e), e);
  for (const e of ['someone@gmail.com', 'x@fitflexafrica.com', 'x@example.com.evil.tz', 'x@test.co.tz', 'x@notexample.com']) assert.ok(!SYNTHETIC_EMAIL.test(e), e);
});

// ── For real, on throwaway resources of the isolated test server ──────────────────────────────────────────────
const adminUrl = process.env.DATABASE_URL_CI;
const tag = randomBytes(4).toString('hex');
const DB = `fitflex_uat_spec_h${tag}`;
const ROLE = `fitflex_uat_spec_h${tag}`;
const PASSWORD = randomBytes(12).toString('hex');
const urlAs = (role, database) => { const u = new URL(adminUrl); u.username = role; u.password = PASSWORD; u.pathname = `/${database}`; return u.toString(); };
let admin;

before(async () => {
  if (!adminUrl) return;
  admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create role "${ROLE}" login password '${PASSWORD}'`);
  await admin.query(`create database "${DB}" owner "${ROLE}"`);
  const own = new pg.Client({ connectionString: urlAs(ROLE, DB) });
  await own.connect();
  await own.query('create table "User" (id text primary key, email text)');
  await own.query(`insert into "User" values ('u1', 'uat-admin@example.test'), ('u2', null), ('u3', '  ')`);
  await own.end();
});

after(async () => {
  if (!admin) return;
  await admin.query(`drop database if exists "${DB}" with (force)`);
  await admin.query(`drop role if exists "${ROLE}"`);
  await admin.end();
});

test('the SQL check agrees with the e-mail rule', { skip: !adminUrl && 'needs DATABASE_URL_CI' }, async () => {
  const c = new pg.Client({ connectionString: urlAs(ROLE, DB) });
  await c.connect();
  try {
    assert.equal((await c.query(NON_SYNTHETIC_ACCOUNTS_SQL)).rows[0].n, 0);
    await c.query(`insert into "User" values ('u4', 'someone@gmail.com'), ('u5', 'x@example.com.evil.tz')`);
    assert.equal((await c.query(NON_SYNTHETIC_ACCOUNTS_SQL)).rows[0].n, 2);
    await c.query(`delete from "User" where id in ('u4', 'u5')`);
  } finally { await c.end(); }
});

/** Start the backend's database layer as the backend does, wait for the start-up check, then answer /health. */
function healthInChild(env) {
  const script = "await import('./src/infra/knex-store.mjs'); await new Promise(r => setTimeout(r, 2500));"
    + " const { healthAnswer } = await import('./functions/health.mjs'); console.log('HEALTH ' + JSON.stringify(await healthAnswer())); process.exit(0);";
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT, encoding: 'utf8', timeout: 30_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DB_POOL_IDLE_TIMEOUT_MS: '200', ...env },
  });
  const line = `${r.stdout}`.split('\n').find(l => l.startsWith('HEALTH '));
  return { code: r.status, body: line ? JSON.parse(line.slice(7)) : null, out: `${r.stdout}${r.stderr}` };
}

test('for real: a verified UAT database with synthetic accounts is declared; a real-looking account is refused', { skip: !adminUrl && 'needs DATABASE_URL_CI' }, async () => {
  const env = { FITFLEX_ENV: 'uat', NODE_ENV: 'development', FITFLEX_EXPECTED_DB: DB, JWT_SECRET: SECRET, DATABASE_URL: urlAs(ROLE, DB) };
  const ok = healthInChild(env);
  assert.equal(ok.code, 0, ok.out);
  assert.deepEqual(ok.body, { ...PROD, environment: 'uat', uat: { database: DB, databaseVerified: true, integrations: 'none', data: 'synthetic' } }, ok.out);

  const c = new pg.Client({ connectionString: urlAs(ROLE, DB) });
  await c.connect();
  await c.query(`insert into "User" values ('real', 'someone@gmail.com')`);
  await c.end();
  const refused = healthInChild(env);
  assert.deepEqual(refused.body, { ...PROD, uatProblem: 'non_synthetic_accounts' }, refused.out);

  // The production-style answer is unchanged when FITFLEX_ENV is not set, whatever the label says.
  const label = healthInChild({ FITFLEX_ENVIRONMENT_LABEL: 'uat', DATABASE_URL: urlAs(ROLE, DB) });
  assert.deepEqual(label.body, PROD, label.out);
});
