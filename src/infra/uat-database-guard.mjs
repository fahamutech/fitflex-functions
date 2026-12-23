// UAT database isolation (owner approval 2026-12-16; docs/gym-directory/40-uat-environment-plan.md).
//
// When the backend runs as UAT (FITFLEX_ENV=uat) it checks, by itself, that it is on the UAT database it was told to
// use, through a UAT-only database account, with no production integration configured. Any failure stops it.
// It does not depend on a start script. In production (FITFLEX_ENV unset) nothing here runs; a database named
// fitflex_uat_* used without FITFLEX_ENV=uat only logs a warning that the safeguards are off.
//
//   FITFLEX_ENV=uat
//   FITFLEX_EXPECTED_DB=fitflex_uat_gymdir                                  the one database this UAT backend may use
//   DATABASE_URL=postgresql://fitflex_uat_app@localhost:5432/fitflex_uat_gymdir
//
// Checked before connecting (checkUatSettings):
//   - NODE_ENV is not production, and the CI database switch is off;
//   - FITFLEX_EXPECTED_DB is set and named fitflex_uat_*; DATABASE_URL names exactly that database;
//   - the database host is this computer (localhost, 127.0.0.1, ::1 or a local socket): a hosted (production)
//     address is refused;
//   - the database account is named fitflex_uat_*: the production account, or a personal or superuser account, is
//     refused before it is used;
//   - JWT_SECRET is set and is not the development default;
//   - no production integration is configured (Firebase service account, SMS, email, payments, WhatsApp, alerts).
// Checked on every new database connection, before it is used (verifyUatConnection):
//   - the connected database IS the expected one (current_database(), not the URL);
//   - the account is the fitflex_uat_* one, owns that database, and has no superuser, create-database,
//     create-role, replication or row-security-bypass right, and is a member of no other role.
// A connection that fails is never handed out; the eager check at start-up stops the process.

import pg from 'pg';

export const UAT_ENV = 'uat';
const UAT_NAME = /^fitflex_uat_[a-z0-9_]+$/;
const DEV_JWT_SECRET = 'fitflex-dev-secret-change-me';
const LOCAL_HOSTS = new Set(['', 'localhost', '127.0.0.1', '[::1]', '::1']);

/** Settings that would reach a real outside service. Any of them set in UAT stops the backend. */
export const PRODUCTION_INTEGRATION_SETTINGS = Object.freeze([
  /^FIREBASE_/, /^GOOGLE_APPLICATION_CREDENTIALS$/, /^SMS_PROVIDER$/, /^BEEM_/, /^MAILGUN_/, /^SENDGRID_/, /^SMTP_/,
  /^AZAMPAY_/, /^SELCOM_/, /^WHATSAPP_/, /^META_/, /^AFRICAS_TALKING_/, /^OPS_ALERT_EMAILS$/, /^ZEBRA_API_KEY$/,
]);

export const isUatMode = (env = process.env) => env.FITFLEX_ENV === UAT_ENV;

function parseUrl(url) {
  try {
    const u = new URL(url);
    if (!['postgres:', 'postgresql:'].includes(u.protocol)) return null;
    return {
      host: u.hostname.toLowerCase(),
      // A local socket is given as ?host=/path (libpq style).
      socketHost: u.searchParams.get('host') || '',
      user: decodeURIComponent(u.username || ''),
      database: decodeURIComponent(u.pathname.replace(/^\//, '')),
    };
  } catch {
    return null;
  }
}

/** The database a URL names ('' when it cannot be read). */
export const databaseNameOf = (url) => parseUrl(url ?? '')?.database ?? '';

/**
 * Everything that can be checked before connecting. Returns { ok: true, database } or { ok: false, code, reason }.
 * Outside UAT mode it only refuses a fitflex_uat_* database (the guard must be on for one).
 * @param {Record<string, string | undefined>} env
 * @param {string} connectionString the database address the backend is about to use
 */
export function checkUatSettings(env, connectionString) {
  const no = (code, reason) => ({ ok: false, code, reason: `[uat-guard] ${reason}` });
  const parsed = parseUrl(connectionString ?? '');
  if (!isUatMode(env)) {
    // Not refused (other local set-ups use fitflex_uat_* names), but said loudly: the safeguards are off.
    const warning = parsed && UAT_NAME.test(parsed.database)
      ? `[uat-guard] "${parsed.database}" looks like a UAT database but FITFLEX_ENV is not "uat": the UAT safeguards are OFF.` : null;
    return { ok: true, skipped: true, warning };
  }
  if (env.NODE_ENV === 'production') return no('production_node_env', 'NODE_ENV=production is not allowed in UAT.');
  if (env.FITFLEX_USE_CI_DB === '1') return no('ci_database_switch', 'FITFLEX_USE_CI_DB=1 is not allowed in UAT.');
  const expected = env.FITFLEX_EXPECTED_DB ?? '';
  if (!expected) return no('expected_db_missing', 'FITFLEX_EXPECTED_DB must name the UAT database.');
  if (!UAT_NAME.test(expected)) return no('expected_db_not_uat', `FITFLEX_EXPECTED_DB "${expected}" is not a UAT database (fitflex_uat_*).`);
  if (!parsed) return no('database_url_invalid', 'DATABASE_URL is missing or is not a postgres address.');
  if (parsed.database !== expected) return no('database_mismatch', `DATABASE_URL names "${parsed.database}", but FITFLEX_EXPECTED_DB is "${expected}".`);
  if (!LOCAL_HOSTS.has(parsed.host) && !parsed.host.startsWith('/')) return no('database_not_local', `the database host "${parsed.host}" is not this computer. UAT uses a local database only.`);
  if (parsed.socketHost && !parsed.socketHost.startsWith('/')) return no('database_not_local', `the database host "${parsed.socketHost}" is not a local socket.`);
  if (!UAT_NAME.test(parsed.user)) return no('database_account_not_uat', `the database account "${parsed.user || '(none)'}" is not a UAT account (fitflex_uat_*).`);
  if (!env.JWT_SECRET || env.JWT_SECRET === DEV_JWT_SECRET) return no('jwt_secret', 'JWT_SECRET must be set to a UAT-only value.');
  const integrations = Object.keys(env).filter(k => env[k] && PRODUCTION_INTEGRATION_SETTINGS.some(rx => rx.test(k))).sort();
  if (integrations.length) return no('production_integration', `production integration settings are not allowed in UAT: ${integrations.join(', ')}.`);
  return { ok: true, database: expected, account: parsed.user };
}

const CONNECTION_FACTS = `
  select current_database() as database, current_user as account,
         r.rolsuper as super, r.rolcreatedb as createdb, r.rolcreaterole as createrole,
         r.rolreplication as replication, r.rolbypassrls as bypassrls,
         (select pg_get_userbyid(d.datdba) from pg_database d where d.datname = current_database()) as owner,
         (select count(*)::int from pg_auth_members m where m.member = r.oid) as memberships
    from pg_roles r where r.rolname = current_user`;

/** What a connected session says about itself, judged. `facts` is the CONNECTION_FACTS row. */
export function judgeConnection(facts, expected) {
  const no = (code, reason) => ({ ok: false, code, reason: `[uat-guard] ${reason}` });
  if (!facts) return no('connection_unreadable', 'could not read the connection details.');
  if (facts.database !== expected) return no('connected_database_mismatch', `connected to "${facts.database}", expected "${expected}".`);
  if (!UAT_NAME.test(facts.account)) return no('connected_account_not_uat', `connected as "${facts.account}", not a UAT account.`);
  const rights = ['super', 'createdb', 'createrole', 'replication', 'bypassrls'].filter(k => facts[k] === true);
  if (rights.length) return no('account_too_powerful', `the account "${facts.account}" has rights UAT must not have: ${rights.join(', ')}.`);
  if (Number(facts.memberships) > 0) return no('account_inherits_roles', `the account "${facts.account}" is a member of another role.`);
  if (facts.owner !== facts.account) return no('database_not_owned', `"${facts.database}" belongs to "${facts.owner}", not to the UAT account "${facts.account}".`);
  return { ok: true };
}

/**
 * Check one live connection. `query(sql)` runs SQL on THAT connection and resolves to its rows.
 * @returns {Promise<{ ok: true } | { ok: false, code: string, reason: string }>}
 */
export async function verifyUatConnection(query, expected) {
  const rows = await query(CONNECTION_FACTS);
  return judgeConnection(rows?.[0], expected);
}

/** A pg `afterCreate` hook: a new connection is checked before knex hands it out; a failing one is refused. */
export function uatAfterCreate(expected, next = (conn, done) => done(null, conn)) {
  return (conn, done) => {
    conn.query(CONNECTION_FACTS, (err, res) => {
      if (err) return done(err, conn);
      const verdict = judgeConnection(res?.rows?.[0], expected);
      if (!verdict.ok) return done(new Error(verdict.reason), conn);
      next(conn, done);
    });
  };
}

/** One direct connection at start-up (not through the pool, which would retry): throws when it is not the UAT database. */
export async function verifyUatAtStartup(connectionString, expected) {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const verdict = await verifyUatConnection(async sql => (await client.query(sql)).rows, expected);
    if (!verdict.ok) throw new Error(verdict.reason);
  } finally {
    await client.end().catch(() => {});
  }
}

// ── What /health may declare (D-R76 as amended 2026-12-22, founder M6f brief Part B) ─────────────────────────
// A label alone is never proof. /health says environment "uat" only when ALL of these hold at the moment it answers:
//   1. FITFLEX_ENV=uat, and every pre-connection check above still passes for the running settings (local
//      fitflex_uat_* database through a fitflex_uat_* account, no CI switch, no NODE_ENV=production, a UAT-only
//      JWT secret, and no production integration: Firebase, SMS, email, AzamPay/Selcom, WhatsApp, alerts);
//   2. the start-up verification of the real connection succeeded (markUatVerified);
//   3. a live connection, judged again now, is still that database through that account with no extra rights;
//   4. the data is synthetic: every account e-mail is empty or at a reserved test domain (RFC 2606/6761: .test,
//      .invalid, .example, .localhost, example.com/.net/.org). One real-looking address and nothing is declared.
// Otherwise the answer carries no environment, only `uatProblem: <code>`, and the UAT app refuses to start.
// Outside UAT nothing here runs and the production answer is unchanged.

let startupVerified = null;
/** Called once the start-up connection check has passed (knex-store). */
export function markUatVerified(database) { startupVerified = { database, at: new Date().toISOString() }; }
/** For tests only. */
export function resetUatVerification() { startupVerified = null; }
export const uatStartupVerification = () => startupVerified;

/** Reserved test domains (RFC 2606 / RFC 6761). */
export const SYNTHETIC_EMAIL = /@(?:[a-z0-9-]+\.)*(?:test|invalid|example|localhost)$|@(?:[a-z0-9-]+\.)*example\.(?:com|net|org)$/i;
/** Accounts whose e-mail is not at a reserved test domain (SQL; Postgres regex mirrors SYNTHETIC_EMAIL). */
export const NON_SYNTHETIC_ACCOUNTS_SQL = `
  select count(*)::int as n from "User"
   where coalesce(btrim(email), '') <> ''
     and email !~* '@([a-z0-9-]+\\.)*(test|invalid|example|localhost)$'
     and email !~* '@([a-z0-9-]+\\.)*example\\.(com|net|org)$'`;

/**
 * Pure: may this backend declare itself UAT now? → { ok: true, declaration } | { ok: false, code }.
 * @param {{ env: object, connectionString: string, verified: { database: string } | null,
 *           connection: object | null, nonSyntheticAccounts: number | null }} facts
 */
export function uatDeclaration({ env, connectionString, verified, connection, nonSyntheticAccounts }) {
  if (!isUatMode(env)) return { ok: false, code: 'not_uat' };
  const settings = checkUatSettings(env, connectionString);
  if (!settings.ok) return { ok: false, code: settings.code };
  if (!verified || verified.database !== settings.database) return { ok: false, code: 'database_not_verified' };
  const live = judgeConnection(connection, settings.database);
  if (!live.ok) return { ok: false, code: live.code };
  if (!Number.isInteger(nonSyntheticAccounts)) return { ok: false, code: 'data_unchecked' };
  if (nonSyntheticAccounts > 0) return { ok: false, code: 'non_synthetic_accounts' };
  return {
    ok: true,
    declaration: { environment: UAT_ENV, uat: { database: settings.database, databaseVerified: true, integrations: 'none', data: 'synthetic' } },
  };
}

/** Facts for uatDeclaration from a live database (`query(sql)` → rows). Errors become a refusal, never a declaration. */
export async function readUatFacts(query) {
  try {
    const [facts] = await query(CONNECTION_FACTS);
    const [{ n }] = await query(NON_SYNTHETIC_ACCOUNTS_SQL);
    return { connection: facts ?? null, nonSyntheticAccounts: Number.isInteger(n) ? n : null };
  } catch {
    return { connection: null, nonSyntheticAccounts: null };
  }
}
