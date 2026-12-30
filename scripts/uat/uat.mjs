#!/usr/bin/env node
// FitFlex local UAT operator (owner approval 2026-12-16, option B2: local HTTPS on the owner's Mac, no cost, no tunnel).
// Procedure: docs/gym-directory/46-uat-operator-procedure.md. Phones: docs/gym-directory/47-uat-device-connection.md.
//
//   node scripts/uat/uat.mjs setup --portal-repo=<fitflex-portal RC checkout>   first time: keys, test CA, database account, data, portal
//   node scripts/uat/uat.mjs start            start (or restart) backend + HTTPS gateway, then run every health check
//   node scripts/uat/uat.mjs health           the checks only (database, isolation, backend, portal, certificate, address)
//   node scripts/uat/uat.mjs links --session-starting [--testers=t1,t2] [--only=rep]   one-time links (15 min, single use)
//   node scripts/uat/uat.mjs revoke [--testers=..] [--only=..] | --all   revoke unused links and end sessions on the server
//                                        (--all: every UAT test account; use when testing ends)
//   node scripts/uat/uat.mjs list             the test staff, unused links, last cut-off
//   node scripts/uat/uat.mjs reset --yes      wipe and rebuild the made-up UAT data (stops the backend first)
//   node scripts/uat/uat.mjs build-portal     rebuild the UAT portal (only after the portal code changes)
//   node scripts/uat/uat.mjs ca               show the test certificate's fingerprint and where phones download it
//   node scripts/uat/uat.mjs flexi --testers=mac,android   Flexi UAT (UAT_FLEXI=true): test accounts and draft articles
//   node scripts/uat/uat.mjs relations            Partner relationships UAT (UAT_PARTNER_RELATIONS=true): test accounts and made-up gyms
//   node scripts/uat/uat.mjs relations --suspend="UAT Mwamba Gym"   pause one of them, as gyms staff would
//   node scripts/uat/uat.mjs relations-switch --to=off|on   rebuild and restart with the relationship area off (or on again); data stays
//   node scripts/uat/uat.mjs stop             stop the backend and the gateway
//   node scripts/uat/uat.mjs teardown --yes   named instance only: stop, drop its database and account, delete its folder
//
// A second, independent stack on the same Mac (M6f, 2026-12-23): give every command FITFLEX_UAT_INSTANCE=<name>, and
// at setup also FITFLEX_UAT_PORT_BASE=<port> and its own portal checkout. See uat-lib.mjs "Instances". Without
// FITFLEX_UAT_INSTANCE nothing changes.
//
// Everything private (CA key, server key, signing secret, database password, logs) lives in ~/.fitflex-uat
// (FITFLEX_UAT_HOME), never in a repository. The backend gets an environment built from an allow-list (uat-lib
// backendEnv), listens on 127.0.0.1 only, and checks its own database at start-up (src/infra/uat-database-guard.mjs).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  API_PLACEHOLDER, PARTNER_COMMERCIAL_UAT_FLAGS, PARTNER_COMMERCIAL_UAT_NEVER, PORTS, UAT_DB, backendEnv, bonjourName, certificateFacts, createCa, defaultDbFor, homePaths, insideRepository,
  instanceConflict, instanceOf, issueServerCert, localAddresses, newUatEnv, otherInstances, portsFor, readEnvFile, roleFor, serverNames, uatHome,
  rewardsPortalEnv, rewardsCampaignsOn, REWARDS_CAMPAIGNS_UAT_FLAGS,
  AI_PROVIDER_SETTING, flexiOn, flexiPortalEnv,
  PARTNER_RELATIONS_UAT_FLAGS, partnerRelationsEnv, partnerRelationsPortalEnv, partnerRelationsUat,
} from './uat-lib.mjs';

const FUNCTIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const command = args[0];
const opt = (k) => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const flag = (k) => args.includes(`--${k}`);
const say = (s = '') => console.log(s);
const fail = (s, code = 1) => { console.error(`✗ ${s}`); process.exit(code); };
let INSTANCE = '';
try { INSTANCE = instanceOf(); } catch (e) { fail(e.message, 2); }
const P = homePaths(uatHome());
const ROLE = roleFor(INSTANCE);
const WHO = INSTANCE ? `UAT instance "${INSTANCE}"` : 'the default UAT stack';
/** This instance's ports: PORTS for the default stack, the saved base for a named one (set by loadSettings). */
let PT = PORTS;

// ── settings ───────────────────────────────────────────────────────────────────────────────────────────────
function loadSettings() {
  if (!fs.existsSync(P.env)) fail(`No UAT settings at ${P.env}. Run: node scripts/uat/uat.mjs setup --portal-repo=<portal checkout>`);
  const s = readEnvFile(P.env);
  if (!UAT_DB.test(s.FITFLEX_EXPECTED_DB || '')) fail(`${P.env}: FITFLEX_EXPECTED_DB must be a fitflex_uat_* database.`);
  if (s.UAT_DB_ROLE !== ROLE) fail(`${P.env}: UAT_DB_ROLE must be ${ROLE} for ${WHO}.`);
  if ((s.UAT_INSTANCE || '') !== INSTANCE) fail(`${P.env} belongs to ${s.UAT_INSTANCE ? `instance "${s.UAT_INSTANCE}"` : 'the default UAT stack'}, not ${WHO}. Check FITFLEX_UAT_INSTANCE and FITFLEX_UAT_HOME.`);
  try { PT = portsFor(INSTANCE, s.UAT_PORT_BASE); } catch (e) { fail(`${P.env}: ${e.message}`); }
  const clash = instanceConflict({ database: s.FITFLEX_EXPECTED_DB, portalRepo: s.PORTAL_REPO, ports: PT }, otherInstances(P.home));
  if (clash) fail(`${WHO} cannot run: ${clash}.`);
  return s;
}
const readState = () => { try { return JSON.parse(fs.readFileSync(P.state, 'utf8')); } catch { return {}; } };
const writeState = (s) => fs.writeFileSync(P.state, JSON.stringify(s, null, 2), { mode: 0o600 });
const alive = (pid) => { try { return !!pid && process.kill(pid, 0); } catch { return false; } };
const adminUrl = () => process.env.FITFLEX_UAT_ADMIN_URL || 'postgresql://127.0.0.1:5432/postgres';
const portalOut = (s) => path.join(s.PORTAL_REPO, 'out');
/** The member web build (Safari route), when configured with setup --member-web=<build/web>; else null. */
const memberOut = (s) => (s.MEMBER_WEB_OUT ? path.resolve(s.MEMBER_WEB_OUT) : null);
const currentNames = () => serverNames({ addresses: localAddresses(), bonjour: bonjourName() });
const primaryIp = () => localAddresses()[0] || '127.0.0.1';

function requireGuardInBackend() {
  for (const f of ['src/infra/uat-database-guard.mjs', 'src/services/uat-sign-in-service.mjs']) {
    if (!fs.existsSync(path.join(FUNCTIONS, f))) fail(`${FUNCTIONS} has no ${f}. Use a fitflex-functions release-candidate checkout that includes the UAT database guard and one-time links.`);
  }
}

// ── certificates ───────────────────────────────────────────────────────────────────────────────────────────
function ensureCertificates({ quiet = false } = {}) {
  if (!fs.existsSync(P.caCert)) fail('No test CA. Run setup first.');
  const names = currentNames();
  const have = fs.existsSync(P.serverCert) ? certificateFacts(P.serverCert) : null;
  const soon = have?.notAfter && +have.notAfter - Date.now() < 3 * 86400_000;
  const missing = !have || names.ips.some(ip => !have.ips.includes(ip)) || names.dns.some(d => !have.dns.includes(d));
  if (missing || soon) {
    issueServerCert(P, names);
    if (!quiet) say(`• New server certificate for ${[...names.ips, ...names.dns].join(', ')} (same test CA: phones need nothing new).`);
  }
  return names;
}

// ── processes ──────────────────────────────────────────────────────────────────────────────────────────────
async function portFree(port, host = '127.0.0.1') {
  return new Promise(resolve => {
    const s = net.connect({ port, host }, () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(true));
  });
}

function stopAll({ quiet = false } = {}) {
  const st = readState();
  for (const k of ['gateway', 'backend']) {
    if (alive(st[k]?.pid)) {
      try { process.kill(-st[k].pid, 'SIGTERM'); } catch { try { process.kill(st[k].pid, 'SIGTERM'); } catch { /* gone */ } }
      if (!quiet) say(`• Stopped ${k} (pid ${st[k].pid}).`);
    }
  }
  writeState({});
}

function spawnLogged(name, cmd, cmdArgs, { env, cwd }) {
  fs.mkdirSync(P.logs, { recursive: true, mode: 0o700 });
  const log = path.join(P.logs, `${name}.log`);
  const fd = fs.openSync(log, 'w', 0o600);
  const child = spawn(cmd, cmdArgs, { env, cwd, detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  return { pid: child.pid, log };
}

const tail = (file, n = 15) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(-n).join('\n') : '');

async function waitFor(check, { seconds = 90, pid, log }) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if (await check()) return true;
    if (pid && !alive(pid)) { console.error(tail(log)); return false; }
    await new Promise(r => setTimeout(r, 1000));
  }
  console.error(tail(log));
  return false;
}

function localGet(url, { ca } = {}) {
  return new Promise(resolve => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(url, { ca, timeout: 8000, servername: net.isIP(u.hostname) ? undefined : u.hostname }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', d => { if (body.length < 400_000) body += d; }); res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    // body is always a string, so a page that cannot be reached fails its check instead of crashing health (UAT 17 Dec).
    req.on('error', e => resolve({ status: 0, body: '', error: e.code || e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '', error: 'timeout' }); });
  });
}

async function start() {
  requireGuardInBackend();
  const s = loadSettings();
  if (!fs.existsSync(path.join(portalOut(s), 'index.html'))) fail('The UAT portal is not built. Run: node scripts/uat/uat.mjs build-portal');
  const marker = path.join(portalOut(s), '.fitflex-uat-build.json');
  if (!fs.existsSync(marker) || !fs.readFileSync(marker, 'utf8').includes(API_PLACEHOLDER)) fail('The portal in out/ was not built for this UAT gateway. Run: node scripts/uat/uat.mjs build-portal');
  stopAll({ quiet: true });
  if (memberOut(s)) {
    const main = path.join(memberOut(s), 'main.dart.js');
    if (!fs.existsSync(main) || !fs.readFileSync(main, 'utf8').includes(API_PLACEHOLDER)) fail(`The member web build in ${memberOut(s)} was not made for this UAT gateway (no ${API_PLACEHOLDER} in main.dart.js). See docs: Safari member web.`);
  }
  for (const port of [PT.api, PT.portal, PT.caDownload, ...(memberOut(s) ? [PT.member] : []), PT.backendInternal]) {
    // A stack that was just stopped can hold its port for a moment (AI-3B.3): wait up to 10 seconds, then say who has it.
    for (let i = 0; i < 20 && !(await portFree(port)); i += 1) await new Promise(r => setTimeout(r, 500));
    if (!(await portFree(port))) fail(`Port ${port} is in use by another program. Stop it first (lsof -nP -iTCP:${port} -sTCP:LISTEN).`);
  }
  const names = ensureCertificates();
  const env = backendEnv({ uat: s, extra: { PORT: String(PT.backendInternal), FITFLEX_UAT_BIND_LOCAL: '1', NODE_OPTIONS: `--import=${pathToFileURL(path.join(FUNCTIONS, 'scripts/uat/local-bind.mjs')).href}` } });
  const backend = spawnLogged('backend', 'bfast', ['fs', 'serve', '--port', String(PT.backendInternal), '--static'], { env, cwd: FUNCTIONS });
  say(`• Backend starting (pid ${backend.pid}), log ${backend.log}`);
  const up = await waitFor(async () => (await localGet(`http://127.0.0.1:${PT.backendInternal}/health`)).status === 200, { pid: backend.pid, log: backend.log });
  if (!up) { stopAll({ quiet: true }); fail('The backend did not start (its last log lines are above). Nothing is running.'); }
  const fingerprint = certificateFacts(P.caCert).fingerprint;
  const gateway = spawnLogged('gateway', process.execPath, [path.join(FUNCTIONS, 'scripts/uat/https-gateway.mjs')], {
    cwd: FUNCTIONS, env: { PATH: process.env.PATH, HOME: process.env.HOME, FITFLEX_UAT_HOME: P.home, FITFLEX_UAT_PORTAL_OUT: portalOut(s), FITFLEX_UAT_CA_FINGERPRINT: fingerprint,
      FITFLEX_UAT_PORTS: [PT.api, PT.portal, PT.caDownload, PT.member, PT.backendInternal].join(','), ...(memberOut(s) ? { FITFLEX_UAT_MEMBER_OUT: memberOut(s) } : {}) },
  });
  writeState({ backend, gateway, names, startedAt: new Date().toISOString(), functions: FUNCTIONS });
  const gwUp = await waitFor(async () => (await localGet(`https://127.0.0.1:${PT.api}/health`, { ca: fs.readFileSync(P.caCert) })).status === 200, { seconds: 20, pid: gateway.pid, log: gateway.log });
  if (!gwUp) { stopAll({ quiet: true }); fail('The HTTPS gateway did not start (log above). Nothing is running.'); }
  const ok = await health();
  say('');
  say(`Phones on the same Wi-Fi open:  https://${names.ips[0]}:${PT.portal}/`);
  if (names.dns[1]) say(`  (iPhone may also use https://${names.dns[1]}:${PT.portal}/)`);
  if (memberOut(s)) say(`Member web app (iPhone Safari):  https://${names.ips[0]}:${PT.member}/`);
  say(`Certificate for phones:          http://${names.ips[0]}:${PT.caDownload}/   fingerprint ${fingerprint}`);
  say(`Sign-in links: only when the session is starting:  ${INSTANCE ? `FITFLEX_UAT_INSTANCE=${INSTANCE} ` : ''}node scripts/uat/uat.mjs links --session-starting`);
  process.exitCode = ok ? 0 : 1;
}

// ── health ─────────────────────────────────────────────────────────────────────────────────────────────────
async function health() {
  const s = loadSettings();
  const results = [];
  const check = (name, pass, detail = '') => { results.push({ name, pass }); say(`${pass ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`); };
  const st = readState();
  const names = currentNames();

  check('Private files outside every repository', !insideRepository(P.home) && (fs.statSync(P.env).mode & 0o077) === 0 && (fs.statSync(P.caKey).mode & 0o077) === 0, P.home);
  const ca = certificateFacts(P.caCert);
  check('Test CA is name-constrained (private addresses, localhost, *.local only)', ca.nameConstrained === true);
  check('Test CA valid for 7+ days', !!ca.notAfter && +ca.notAfter - Date.now() > 7 * 86400_000, `until ${ca.notAfter?.toISOString().slice(0, 10)}, fingerprint ${ca.fingerprint}`);
  const sc = fs.existsSync(P.serverCert) ? certificateFacts(P.serverCert) : { ips: [], dns: [] };
  const covered = names.ips.every(ip => sc.ips.includes(ip));
  check('Server certificate covers this Mac\'s current address', covered, covered ? names.ips.join(', ') : `address now ${names.ips.join(', ')}; certificate has ${sc.ips.join(', ')}: run start`);

  // The database, checked here independently of the backend.
  const uatUrl = backendEnv({ uat: s }).DATABASE_URL;
  const c = new pg.Client({ connectionString: uatUrl, connectionTimeoutMillis: 5000 });
  try {
    await c.connect();
    const f = (await c.query(`select current_database() db, current_user acct, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls,
      (select pg_get_userbyid(datdba) from pg_database where datname = current_database()) owner,
      (select count(*)::int from pg_auth_members m where m.member = r.oid) memberships from pg_roles r where rolname = current_user`)).rows[0];
    check('Connected database is the expected UAT database', f.db === s.FITFLEX_EXPECTED_DB, `${f.db} as ${f.acct}`);
    check('UAT database account has no extra rights and owns only its database', !f.rolsuper && !f.rolcreatedb && !f.rolcreaterole && !f.rolreplication && !f.rolbypassrls && f.memberships === 0 && f.owner === f.acct);
    const people = (await c.query(`select count(*)::int n, count(*) filter (where email is not null and email not like '%@example.test' and email not like '%@fitflex.test')::int other from "User"`)).rows[0];
    check('Accounts are made up (no addresses outside example.test / fitflex.test)', people.other === 0, `${people.n} accounts, ${people.other} other`);
  } catch (e) {
    check('UAT database reachable with the UAT account', false, e.code || e.message);
  } finally { await c.end().catch(() => {}); }

  check('Backend running', alive(st.backend?.pid), st.backend?.pid ? `pid ${st.backend.pid}` : 'not started');
  const log = st.backend?.log && fs.existsSync(st.backend.log) ? fs.readFileSync(st.backend.log, 'utf8') : '';
  check('Backend verified its own database at start-up (guard)', log.includes(`[uat-guard] UAT database verified: ${s.FITFLEX_EXPECTED_DB} as ${ROLE}`));
  if (alive(st.backend?.pid)) {
    const envKeys = String(spawnSync('ps', ['eww', '-o', 'command=', '-p', String(st.backend.pid)], { encoding: 'utf8' }).stdout || '').match(/\b[A-Z][A-Z0-9_]+(?==)/g) || [];
    const bad = envKeys.filter(k => /^(FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS|SMS_PROVIDER|BEEM_|MAILGUN_|SENDGRID_|SMTP_|AZAMPAY_|SELCOM_|WHATSAPP_|META_|AFRICAS_TALKING_|OPS_ALERT_EMAILS|FITFLEX_USE_CI_DB|DATABASE_URL_CI)/.test(k));
    check('No production integration settings in the backend', bad.length === 0, bad.length ? `found ${[...new Set(bad)].join(', ')}` : 'allow-listed environment');
  }
  check('Backend answers on this Mac', (await localGet(`http://127.0.0.1:${PT.backendInternal}/health`)).status === 200);
  const lan = names.ips.find(ip => ip !== '127.0.0.1');
  if (lan) check('Plain-HTTP backend NOT reachable from the network', await portFree(PT.backendInternal, lan), `${lan}:${PT.backendInternal}`);
  const caPem = fs.readFileSync(P.caCert);
  const host = lan || '127.0.0.1';
  const viaGateway = await localGet(`https://${host}:${PT.api}/health`, { ca: caPem });
  check('HTTPS backend through the gateway', viaGateway.status === 200, `https://${host}:${PT.api}`);
  // D-R76 (amended): what the UAT apps check before they start — the backend's own proof of isolation, not a label.
  let declared = {}; try { declared = JSON.parse(viaGateway.body || '{}'); } catch { /* reported below */ }
  check('Backend proves it is an isolated UAT backend (/health)', declared.environment === 'uat' && declared.uat?.databaseVerified === true
    && declared.uat?.integrations === 'none' && declared.uat?.data === 'synthetic', declared.uatProblem ? `uatProblem: ${declared.uatProblem}` : JSON.stringify(declared.uat ?? null));
  if (s.UAT_REWARDS === 'true') {
    const flags = String(spawnSync('ps', ['eww', '-o', 'command=', '-p', String(st.backend?.pid ?? 0)], { encoding: 'utf8' }).stdout || '');
    check('Rewards UAT switches on in the backend', ['LOYALTY', 'LOYALTY_REDEEM', 'LOYALTY_ISSUANCE'].every(f => flags.includes(` ${f}=true`)), 'UAT_REWARDS=true');
    if (rewardsCampaignsOn(s)) check('Rewards campaign-management profile on in the backend (D-R122)', REWARDS_CAMPAIGNS_UAT_FLAGS.every(f => flags.includes(` ${f}=true`)), 'UAT_REWARDS_CAMPAIGNS=true');
  }
  {
    // P7.0 §8: the partner commercial switches are exactly the runbook's, and the money switches are never on.
    const flags = String(spawnSync('ps', ['eww', '-o', 'command=', '-p', String(st.backend?.pid ?? 0)], { encoding: 'utf8' }).stdout || '');
    const never = PARTNER_COMMERCIAL_UAT_NEVER.filter(f => flags.includes(` ${f}=`));
    check('Partner money switches off (provider, attestation, notifications, enforcement, auto-issue)', never.length === 0, never.length ? `found ${never.join(', ')}` : 'none set');
    if (s.UAT_PARTNER_COMMERCIAL === 'true') check('Partner commercial UAT switches on in the backend', PARTNER_COMMERCIAL_UAT_FLAGS.every(f => flags.includes(` ${f}=true`)), 'UAT_PARTNER_COMMERCIAL=true');
  }
  if (flexiOn(s)) {
    const text = String(spawnSync('ps', ['eww', '-o', 'command=', '-p', String(st.backend?.pid ?? 0)], { encoding: 'utf8' }).stdout || '');
    check('Flexi test switch on in the backend', text.includes(' AI_KNOWLEDGE_ADMIN=true'), 'UAT_FLEXI=true');
    const ai = [...new Set((text.match(/\b[A-Z][A-Z0-9_]+(?==)/g) || []).filter(k => AI_PROVIDER_SETTING.test(k)))];
    check('No AI provider setting in the backend (nothing can be sent or spent)', alive(st.backend?.pid) && ai.length === 0, ai.length ? `found ${ai.join(', ')}` : 'none set');
  }
  if (partnerRelationsUat(s)) {
    const text = String(spawnSync('ps', ['eww', '-o', 'command=', '-p', String(st.backend?.pid ?? 0)], { encoding: 'utf8' }).stdout || '');
    const want = partnerRelationsEnv(s);
    check('Partner relationships switches as asked in the backend', PARTNER_RELATIONS_UAT_FLAGS.every(f => text.includes(` ${f}=true`) === (want[f] === 'true')) && text.includes(' KYC_ENFORCEMENT=on'), `UAT_PARTNER_RELATIONS=${s.UAT_PARTNER_RELATIONS}`);
    const answer = await localGet(`https://${host}:${PT.api}/admin/partner-relationships/records`, { ca: caPem });
    const expected = want.PARTNER_RELATIONSHIPS ? 401 : 404;
    check('Relationship area answers as asked', answer.status === expected, `${answer.status} without signing in (${expected === 401 ? 'sign-in needed' : 'switched off'})`);
    const built = path.join(portalOut(s), '.fitflex-uat-build.json');
    const made = fs.existsSync(built) ? JSON.parse(fs.readFileSync(built, 'utf8')).partnerRelations : undefined;
    check('Portal was built with the same switch', made === s.UAT_PARTNER_RELATIONS, `portal: ${made ?? 'unknown'}`);
  }
  const page = await localGet(`https://${host}:${PT.portal}/uat-sign-in/`, { ca: caPem });
  check('HTTPS portal sign-in page', page.status === 200, `https://${host}:${PT.portal}/uat-sign-in/`);
  const redeem = await new Promise(resolve => {
    const r = https.request(`https://${host}:${PT.api}/auth/uat/redeem`, { method: 'POST', ca: caPem, headers: { 'content-type': 'application/json' } }, res => { res.resume(); resolve(res.statusCode); });
    r.on('error', () => resolve(0)); r.end('{"code":"x"}');
  });
  check('Test sign-in available on this UAT backend', redeem === 400, `redeem answered ${redeem} to a malformed code (404 would mean not UAT)`);
  const chunks = (page.body.match(/\/_next\/static\/[^"']+\.js/g) || []).slice(0, 40);
  let placeholder = false; let pointsHere = false;
  for (const ch of chunks) {
    const r = await localGet(`https://${host}:${PT.portal}${ch}`, { ca: caPem });
    if (r.body.includes('fitflex.invalid')) placeholder = true;
    if (r.body.includes(`https://${host}:${PT.api}`)) pointsHere = true;
  }
  check('Portal points at this Mac\'s HTTPS backend (no mixed content)', !placeholder && pointsHere, `https://${host}:${PT.api}`);
  if (memberOut(s)) {
    const m = await localGet(`https://${host}:${PT.member}/`, { ca: caPem });
    check('HTTPS member web app (Safari route)', m.status === 200, `https://${host}:${PT.member}/`);
    const js = await localGet(`https://${host}:${PT.member}/main.dart.js`, { ca: caPem });
    check('Member web app points at this Mac\'s HTTPS backend', js.status === 200 && !js.body.includes('fitflex.invalid') && js.body.includes(`https://${host}:${PT.api}`), `https://${host}:${PT.api}`);
  }
  const failed = results.filter(r => !r.pass).length;
  say(failed ? `\n${failed} check(s) FAILED. Do not start testing.` : '\nAll checks passed.');
  return failed === 0;
}

// ── data ───────────────────────────────────────────────────────────────────────────────────────────────────
function runAsUat(s, script, scriptArgs) {
  const r = spawnSync(process.execPath, [script, ...scriptArgs], { cwd: FUNCTIONS, env: backendEnv({ uat: s }), stdio: 'inherit' });
  if (r.status !== 0) fail(`${script} ${scriptArgs[0] ?? ''} failed (exit ${r.status}).`);
}

async function ensureRole(s) {
  const c = new pg.Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    if (!/^fitflex_uat_[a-z0-9_]+$/.test(ROLE)) fail(`refused: ${ROLE} is not a UAT account name.`);
    const exists = (await c.query('select 1 from pg_roles where rolname = $1', [ROLE])).rowCount;
    const pw = s.UAT_DB_PASSWORD.replace(/'/g, "''");
    await c.query(`${exists ? 'alter' : 'create'} role ${ROLE} login nosuperuser nocreatedb nocreaterole noreplication nobypassrls noinherit password '${pw}'`);
    say(`• Database account ${ROLE} ${exists ? 'checked' : 'created'} (no superuser, no create-database, no create-role).`);
  } finally { await c.end(); }
}

async function reset() {
  if (!flag('yes')) fail('reset wipes the UAT database and rebuilds the made-up data. Run again with --yes.', 2);
  requireGuardInBackend();
  const s = loadSettings();
  const db = s.FITFLEX_EXPECTED_DB;
  if (!UAT_DB.test(db)) fail('refused: not a UAT database name.');
  stopAll();
  await ensureRole(s);
  const c = new pg.Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    await c.query(`drop database if exists "${db}" with (force)`);
    await c.query(`create database "${db}" owner ${ROLE}`);
    say(`• ${db} recreated, owned by ${ROLE}.`);
  } finally { await c.end(); }
  runAsUat(s, 'scripts/migrate.mjs', []);
  runAsUat(s, 'scripts/seed.mjs', []);
  runAsUat(s, 'scripts/import-admin-areas.mjs', ['--file=db/data/zanzibar-shehia-nbs-2022.csv', `--expect-db=${db}`, '--apply']);
  runAsUat(s, 'scripts/uat-staff.mjs', ['accounts', `--expect-db=${db}`]);
  say('• Made-up data rebuilt. No sign-in links were made. Start with: node scripts/uat/uat.mjs start');
}

function staff(sub) {
  if (sub === 'links' && !flag('session-starting')) fail('Links are made only when a testing session is starting (each works once, for 15 minutes). Add --session-starting.', 2);
  requireGuardInBackend();
  const s = loadSettings();
  const pass = args.slice(1).filter(a => /^--(testers|only)=/.test(a) || (sub === 'revoke' && a === '--all'));
  if (sub === 'links') {
    const ip = primaryIp();
    const st = readState();
    if (!alive(st.gateway?.pid)) fail('The gateway is not running. Run start first.');
    pass.push(`--portal=https://${ip}:${PT.portal}`);
  }
  runAsUat(s, 'scripts/uat-staff.mjs', [sub, `--expect-db=${s.FITFLEX_EXPECTED_DB}`, ...pass]);
}

/**
 * Flexi (AI-3B.3): the session lead, the testers and the draft articles, on a running UAT_FLEXI stack.
 * Drafts go in through the ordinary staff API as drafts; nothing is approved or published. Prints no link.
 */
async function flexi() {
  const s = loadSettings();
  if (!flexiOn(s)) fail(`Flexi is not on for ${WHO}: add UAT_FLEXI=true to ${P.env}, then build-portal and start.`, 2);
  if (!alive(readState().backend?.pid)) fail('The backend is not running. Run start first.');
  const testers = opt('testers');
  if (!testers) fail('Say who is testing: --testers=mac,android,iphone (made-up tags, never real names).', 2);
  const db = `--expect-db=${s.FITFLEX_EXPECTED_DB}`;
  runAsUat(s, 'scripts/uat-staff.mjs', ['accounts', db, '--only=kb_lead']);
  runAsUat(s, 'scripts/uat-staff.mjs', ['accounts', db, '--only=kb_tester', `--testers=${testers}`, ...(opt('scenarios') ? [`--scenarios=${opt('scenarios')}`] : [])]);
  // The importer needs the lead's session: a one-time link is made and used here at once, never printed, then ended.
  const out = spawnSync(process.execPath, ['scripts/uat-staff.mjs', 'links', db, '--only=kb_lead', '--portal=http://127.0.0.1:1'], { cwd: FUNCTIONS, env: backendEnv({ uat: s }), encoding: 'utf8' });
  const code = /#c=([A-Za-z0-9_-]{43})/.exec(out.stdout || '')?.[1];
  if (!code) fail('Could not prepare the session lead.');
  const base = `http://127.0.0.1:${PT.backendInternal}`;
  const session = await (await fetch(`${base}/auth/uat/redeem`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json();
  if (!session.token) fail(`The backend refused the session lead: ${session.error}`);
  const r = spawnSync(process.execPath, ['scripts/assistant/import-knowledge-drafts.mjs', '--base', base], { cwd: FUNCTIONS, env: { PATH: process.env.PATH, HOME: process.env.HOME, FLEXI_STAFF_TOKEN: session.token }, stdio: 'inherit' });
  runAsUat(s, 'scripts/uat-staff.mjs', ['revoke', db, '--only=kb_lead']);
  if (r.status !== 0) fail('Some draft articles were not loaded.');
  say('• Flexi is ready. When each person is ready to start: links --session-starting --only=kb_tester --testers=<tag>');
}

/** Partner relationships P1: the people and the made-up gyms, through the running backend's own routes. Prints no link and no PIN. */
function relations() {
  const s = loadSettings();
  if (s.UAT_PARTNER_RELATIONS !== 'true') fail(`Partner relationships are not on for ${WHO}: add UAT_PARTNER_RELATIONS=true to ${P.env}, then build-portal and start.`, 2);
  if (!alive(readState().backend?.pid)) fail('The backend is not running. Run start first.');
  const at = [`--expect-db=${s.FITFLEX_EXPECTED_DB}`, `--api=http://127.0.0.1:${PT.backendInternal}`];
  if (opt('suspend')) { runAsUat(s, 'scripts/uat/partner-relations-demo.mjs', [...at, `--suspend=${opt('suspend')}`]); return; }
  runAsUat(s, 'scripts/uat-staff.mjs', ['accounts', at[0], '--only=pr_officer_a,pr_officer_b,pr_manager,pr_kyc,supervisor,gyms']);
  runAsUat(s, 'scripts/uat/partner-relations-demo.mjs', [...at, `--owners=${path.join(P.home, 'owner-sign-in.txt')}`]);
}
async function relationsSwitch() {
  const s = loadSettings(); const to = opt('to');
  if (!partnerRelationsUat(s)) fail(`Partner relationships are not set up for ${WHO}.`, 2);
  if (!['on', 'off'].includes(to)) fail('Say which: --to=off or --to=on.', 2);
  fs.writeFileSync(P.env, fs.readFileSync(P.env, 'utf8').replace(/^UAT_PARTNER_RELATIONS=.*$/m, `UAT_PARTNER_RELATIONS=${to === 'on' ? 'true' : 'off'}`), { mode: 0o600 });
  buildPortal();
  await start();
}

// ── portal ─────────────────────────────────────────────────────────────────────────────────────────────────
function buildPortal() {
  const s = loadSettings();
  const repo = s.PORTAL_REPO;
  if (!repo || !fs.existsSync(path.join(repo, 'app', 'uat-sign-in', 'page.tsx'))) fail(`PORTAL_REPO (${repo}) is not a fitflex-portal checkout with the UAT sign-in page.`);
  const src = fs.readFileSync(path.join(repo, 'src/lib/uat-sign-in.ts'), 'utf8');
  if (!src.includes('/auth/uat/sign-out')) fail('That portal checkout predates the one-time links. Use release-candidate with them merged.');
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_API_BASE: API_PLACEHOLDER, NEXT_PUBLIC_FITFLEX_ENV: 'uat', NEXT_PUBLIC_GYM_DIRECTORY: 'true',
    // M6f: the partner Rewards screens (M6e) only in a Rewards UAT build; production builds never read uat.env.
    // D-R122: the campaign screens (M7) only in the optional campaign profile (UAT_REWARDS_CAMPAIGNS=true).
    ...rewardsPortalEnv(s),
    // P7.0 §8: the partner Plans & billing screens only in a partner commercial UAT build.
    // AI-3B.3: the Flexi staff and tester screens only in a Flexi UAT build.
    ...flexiPortalEnv(s),
    ...partnerRelationsPortalEnv(s),
    ...(s.UAT_PARTNER_COMMERCIAL === 'true' ? { NEXT_PUBLIC_PARTNER_COMMERCIAL: 'true', NEXT_PUBLIC_PARTNER_COMMERCIAL_CENTRE: 'true' } : {}),
  };
  say(`• Building the UAT portal in ${repo} (a few minutes)…`);
  const r = spawnSync('npx', ['next', 'build'], { cwd: repo, env, stdio: 'inherit' });
  if (r.status !== 0) fail('Portal build failed.');
  const head = String(spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout).trim();
  fs.writeFileSync(path.join(repo, 'out', '.fitflex-uat-build.json'), JSON.stringify({ apiPlaceholder: API_PLACEHOLDER, env: 'uat', commit: head, partnerRelations: s.UAT_PARTNER_RELATIONS, builtAt: new Date().toISOString() }));
  say(`• Portal built from ${head} for UAT. Restart with: node scripts/uat/uat.mjs start`);
}

// ── setup ──────────────────────────────────────────────────────────────────────────────────────────────────
async function setup() {
  requireGuardInBackend();
  const repo = opt('portal-repo') && path.resolve(opt('portal-repo'));
  if (insideRepository(P.home)) fail(`${P.home} is inside a git repository. Keys must stay outside repositories (set FITFLEX_UAT_HOME).`);
  fs.mkdirSync(P.home, { recursive: true, mode: 0o700 });
  fs.chmodSync(P.home, 0o700);
  if (!fs.existsSync(P.env)) {
    if (!repo) fail('First setup needs --portal-repo=<fitflex-portal release-candidate checkout>.');
    const database = opt('database') || defaultDbFor(INSTANCE);
    if (!UAT_DB.test(database)) fail('--database must be a fitflex_uat_* name (lower-case letters, digits, _).', 2);
    let portBase = null; let ports = PORTS;
    if (INSTANCE) {
      portBase = process.env.FITFLEX_UAT_PORT_BASE;
      if (!portBase) fail(`${WHO} needs FITFLEX_UAT_PORT_BASE at setup (for example 4330: api 4330, portal 4331, certificate 4332, backend 4340).`, 2);
      try { ports = portsFor(INSTANCE, portBase); } catch (e) { fail(e.message, 2); }
    }
    // Before anything is written: never share a database, a served portal folder or a port with another instance.
    const clash = instanceConflict({ database, portalRepo: repo, ports }, otherInstances(P.home));
    if (clash) { try { fs.rmdirSync(P.home); } catch { /* not empty: keep it */ } fail(`refused: ${clash}.`, 2); }
    fs.writeFileSync(P.env, `${newUatEnv({ database, role: ROLE, instance: INSTANCE, portBase })}PORTAL_REPO=${repo}\n`, { mode: 0o600 });
    say(`• UAT settings created for ${WHO}: ${P.env} (private; the secret and password are never printed).`);
  }
  if (opt('member-web')) {
    const dir = path.resolve(opt('member-web'));
    if (!fs.existsSync(path.join(dir, 'index.html'))) fail(`--member-web=${dir} is not a Flutter web build (no index.html).`, 2);
    const text = fs.readFileSync(P.env, 'utf8').replace(/^MEMBER_WEB_OUT=.*\n?/m, '');
    fs.writeFileSync(P.env, `${text}${text.endsWith('\n') ? '' : '\n'}MEMBER_WEB_OUT=${dir}\n`, { mode: 0o600 });
    say(`• Member web app (Safari route) will be served from ${dir}.`);
  }
  if (repo && fs.existsSync(P.env) && readEnvFile(P.env).PORTAL_REPO !== repo) {
    const clash = instanceConflict({ portalRepo: repo }, otherInstances(P.home));
    if (clash) fail(`refused: ${clash}.`, 2);
    const text = fs.readFileSync(P.env, 'utf8').replace(/^PORTAL_REPO=.*$/m, `PORTAL_REPO=${repo}`);
    fs.writeFileSync(P.env, text.includes('PORTAL_REPO=') ? text : `${text}PORTAL_REPO=${repo}\n`, { mode: 0o600 });
  }
  if (!fs.existsSync(P.caCert) || flag('new-ca')) {
    const label = `${bonjourName() || 'mac'} ${new Date().toISOString().slice(0, 10)}`;
    // Always name-constrained (owner, 16 Dec 2026): never an unrestricted CA. If a phone refuses it, stop and review options.
    createCa(P, { label });
    say(`• Test CA created (${P.caCert}); key stays in ${path.dirname(P.caKey)}.`);
  }
  ensureCertificates();
  if (!flag('keep-data')) { args.push('--yes'); await reset(); }
  if (!flag('skip-portal')) buildPortal();
  caInfo();
  say('\nSetup done. Next: trust the test CA on this Mac and the phones (doc 47), then: node scripts/uat/uat.mjs start');
}

function caInfo() {
  if (fs.existsSync(P.env)) loadSettings();
  const f = certificateFacts(P.caCert);
  const ip = primaryIp();
  say(`Test CA: ${P.caCert}\n  SHA-256 fingerprint: ${f.fingerprint}\n  valid until ${f.notAfter?.toISOString().slice(0, 10)}\n  phones download it (while started) from http://${ip}:${PT.caDownload}/`);
}

// ── teardown (named instances only) ───────────────────────────────────────────────────────────────────────────
// Stops this instance, drops its database and its database account, and deletes its private folder. Never for the
// default stack (another session may be using it); never anything another instance uses (loadSettings checks).
async function teardown() {
  if (!INSTANCE) fail('teardown is only for a named instance (FITFLEX_UAT_INSTANCE). The default stack is stopped with: stop.', 2);
  if (!flag('yes')) fail(`teardown deletes ${WHO}: its database, its database account ${ROLE} and ${P.home}. Run again with --yes.`, 2);
  const s = loadSettings();
  const db = s.FITFLEX_EXPECTED_DB;
  if (!UAT_DB.test(db) || !/^fitflex_uat_app_[a-z][a-z0-9]{0,11}$/.test(ROLE)) fail('refused: not a UAT instance database or account.');
  stopAll();
  const c = new pg.Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    await c.query(`drop database if exists "${db}" with (force)`);
    say(`• Database ${db} dropped.`);
    await c.query(`drop role if exists ${ROLE}`);
    say(`• Database account ${ROLE} dropped.`);
  } finally { await c.end(); }
  if (path.basename(P.home) === `.fitflex-uat-${INSTANCE}` && !insideRepository(P.home)) {
    fs.rmSync(P.home, { recursive: true, force: true });
    say(`• ${P.home} deleted (keys, certificates, settings, logs). Phones that trusted this test CA can remove it now.`);
  } else say(`• ${P.home} kept: it is not the instance's own folder (FITFLEX_UAT_HOME). Delete it by hand if it holds nothing else.`);
}

const COMMANDS = { setup, start, teardown, health: async () => { process.exitCode = (await health()) ? 0 : 1; }, flexi, relations, 'relations-switch': relationsSwitch, links: () => staff('links'), revoke: () => staff('revoke'), list: () => staff('list'), reset, 'build-portal': buildPortal, ca: caInfo, stop: () => { stopAll(); say('Stopped.'); } };
if (!COMMANDS[command]) fail(`Say what to do: ${Object.keys(COMMANDS).join(', ')}.`, 2);
await COMMANDS[command]();
