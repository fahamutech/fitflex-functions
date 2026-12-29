// The local UAT operator (scripts/uat/*): addresses, the allow-listed backend environment, local-only binding, the
// HTTPS gateway with a throwaway test CA (real TLS, real openssl), and the operator's refusals. No database, no network
// beyond 127.0.0.1, nothing outside a temporary folder.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_PLACEHOLDER, apiOriginFor, backendEnv, caConfig, certificateFacts, createCa, homePaths, isPrivateIPv4, issueServerCert,
  localAddresses, newUatEnv, readEnvFile, safeStaticPath, serverNames,
} from '../scripts/uat/uat-lib.mjs';
import { withLocalHost } from '../scripts/uat/local-bind.mjs';
import { createGateway } from '../scripts/uat/https-gateway.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fitflex-uat-spec-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('only private IPv4 addresses of this computer are used, Wi-Fi first', () => {
  const list = localAddresses({
    lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    en5: [{ family: 'IPv4', address: '192.168.1.20', internal: false }],
    en0: [{ family: 'IPv4', address: '10.132.216.184', internal: false }, { family: 'IPv6', address: 'fe80::1', internal: false }],
    utun3: [{ family: 'IPv4', address: '8.8.4.4', internal: false }],
  });
  assert.deepEqual(list, ['10.132.216.184', '192.168.1.20']);
  for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.0.1', '100.64.0.1']) assert.equal(isPrivateIPv4(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '1.2.3', 'x']) assert.equal(isPrivateIPv4(ip), false, ip);
  assert.deepEqual(serverNames({ addresses: ['10.0.0.5'], bonjour: 'mac.local' }), { ips: ['10.0.0.5', '127.0.0.1'], dns: ['localhost', 'mac.local'] });
});

test('the backend environment is built from an allow-list: production settings in the shell never reach it', () => {
  const uat = readEnvFile.call(null, (() => { const f = path.join(TMP, 'uat.env'); fs.writeFileSync(f, newUatEnv()); return f; })());
  assert.match(uat.UAT_DB_PASSWORD, /^[\w-]{20,}$/);
  assert.match(uat.JWT_SECRET, /^[\w-]{40,}$/);
  const shell = { PATH: '/bin', HOME: '/home/x', FIREBASE_SERVICE_ACCOUNT: 'x', AZAMPAY_CLIENT_ID: 'x', BEEM_API_KEY: 'x', SMS_PROVIDER: 'beem', DATABASE_URL: 'postgresql://prod/fitflex', FITFLEX_USE_CI_DB: '1', OPS_ALERT_EMAILS: 'a@b' };
  const env = backendEnv({ uat, baseEnv: shell });
  for (const k of Object.keys(env)) assert.doesNotMatch(k, /^(FIREBASE|AZAMPAY|BEEM|SMS_PROVIDER|FITFLEX_USE_CI_DB|OPS_ALERT)/, k);
  assert.equal(env.FITFLEX_ENV, 'uat');
  assert.equal(env.FITFLEX_EXPECTED_DB, 'fitflex_uat_gymdir');
  assert.match(env.DATABASE_URL, /^postgresql:\/\/fitflex_uat_app:[^@]+@127\.0\.0\.1:5432\/fitflex_uat_gymdir$/);
  assert.equal(env.VERIFICATION_SMS_PROVIDER, 'fake');
});

test('the backend is made to listen on 127.0.0.1 when it names no address', async () => {
  assert.deepEqual(withLocalHost([4320]), [4320, '127.0.0.1']);
  assert.deepEqual(withLocalHost([4320, () => {}]).slice(0, 2), [4320, '127.0.0.1']);
  assert.deepEqual(withLocalHost([4320, '0.0.0.0']), [4320, '0.0.0.0'], 'an explicit address is kept');
  assert.deepEqual(withLocalHost([{ port: 1 }]), [{ port: 1, host: '127.0.0.1' }]);
  assert.deepEqual(withLocalHost([{ path: '/tmp/s' }]), [{ path: '/tmp/s' }]);
  const r = spawnSync(process.execPath, ['--import', path.join(ROOT, 'scripts/uat/local-bind.mjs'), '-e',
    "const s=require('http').createServer().listen(0,()=>{console.log(s.address().address);s.close()})"], { env: { ...process.env, FITFLEX_UAT_BIND_LOCAL: '1' }, encoding: 'utf8' });
  assert.equal(r.stdout.trim(), '127.0.0.1');
});

test('static paths cannot leave the portal folder; the backend address follows the address the phone used', () => {
  assert.equal(safeStaticPath('/srv/out', '/admin/'), '/srv/out/admin');
  assert.equal(safeStaticPath('/srv/out', '/../uat.env'), '/srv/out/uat.env', 'normalised inside the folder');
  assert.equal(safeStaticPath('/srv/out', '/%2e%2e/%2e%2e/etc/passwd'), '/srv/out/etc/passwd');
  assert.equal(safeStaticPath('/srv/out', '/a%00b'), null);
  assert.equal(safeStaticPath('/srv/out', '/%E0%A4%A'), null);
  const names = { ips: ['10.0.0.5', '127.0.0.1'], dns: ['localhost', 'mac.local'] };
  assert.equal(apiOriginFor('10.0.0.5:4311', names, '10.0.0.5'), 'https://10.0.0.5:4310');
  assert.equal(apiOriginFor('MAC.local:4311', names, '10.0.0.5'), 'https://mac.local:4310');
  assert.equal(apiOriginFor('evil.example.com', names, '10.0.0.5'), 'https://10.0.0.5:4310', 'unknown hosts are never echoed');
});

// ── Real TLS with a throwaway CA ────────────────────────────────────────────────────────────────────────────
const P = homePaths(path.join(TMP, 'home'));
let gw; let stub; let seen; const ports = {};
const portal = path.join(TMP, 'out');
const get = (url, opts = {}) => new Promise((resolve, reject) => {
  const req = (url.startsWith('https') ? https : http).request(url, opts, res => { let b = ''; res.on('data', d => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); });
  req.on('error', reject); req.end(opts.body);
});

before(async () => {
  createCa(P, { label: 'spec' });
  issueServerCert(P, { ips: ['127.0.0.1'], dns: ['localhost'] });
  fs.mkdirSync(path.join(portal, 'uat-sign-in'), { recursive: true });
  fs.mkdirSync(path.join(portal, '_next'), { recursive: true });
  fs.writeFileSync(path.join(portal, 'index.html'), '<html>home</html>');
  fs.writeFileSync(path.join(portal, '404.html'), '<html>missing</html>');
  fs.writeFileSync(path.join(portal, 'uat-sign-in', 'index.html'), '<html>sign in</html>');
  fs.writeFileSync(path.join(portal, '_next', 'app.js'), `const API="${API_PLACEHOLDER}";`);
  stub = http.createServer((req, res) => { seen = { url: req.url, xff: req.headers['x-forwarded-for'], proto: req.headers['x-forwarded-proto'] }; res.end('{"status":"ok"}'); });
  await new Promise(r => stub.listen(0, '127.0.0.1', r));
  gw = createGateway({
    key: fs.readFileSync(P.serverKey), cert: fs.readFileSync(P.serverCert), caPem: fs.readFileSync(P.caCert), caDer: fs.readFileSync(P.caDer),
    fingerprint: 'AB:CD', portalRoot: portal, names: { ips: ['127.0.0.1'], dns: ['localhost'] }, fallbackIp: '127.0.0.1',
    ports: { api: 0, portal: 0, caDownload: 0 }, host: '127.0.0.1', target: { host: '127.0.0.1', port: stub.address().port },
  });
  await Promise.all([gw.api, gw.portal, gw.ca].map(s => new Promise(r => (s.listening ? r() : s.once('listening', r)))));
  Object.assign(ports, { api: gw.api.address().port, portal: gw.portal.address().port, ca: gw.ca.address().port });
});
after(async () => { await gw?.close(); stub?.close(); });

test('the test CA is limited to private addresses and local names; the server certificate is short-lived', () => {
  assert.match(caConfig({ label: 'x' }), /nameConstraints = critical/);
  assert.match(caConfig({ label: 'x', nameConstraints: false }), /nameConstraints = critical/, 'cannot be switched off');
  const ca = certificateFacts(P.caCert);
  const srv = certificateFacts(P.serverCert);
  assert.ok(+srv.notAfter - Date.now() <= 31 * 86400_000);
  assert.equal(ca.nameConstrained, true);
  assert.equal(srv.nameConstrained, false);
  assert.ok(+ca.notAfter - Date.now() <= 181 * 86400_000);
  assert.deepEqual(srv.ips, ['127.0.0.1']);
  assert.equal((fs.statSync(P.caKey).mode & 0o077), 0, 'CA key readable by its owner only');
  // A certificate for a public address, signed by the same CA, is refused by name constraints.
  const other = homePaths(path.join(TMP, 'other'));
  fs.mkdirSync(path.dirname(other.caKey), { recursive: true });
  for (const k of ['caKey', 'caCert']) fs.copyFileSync(P[k], other[k]);
  issueServerCert(other, { ips: ['8.8.8.8'], dns: ['example.com'] });
  const v = spawnSync('openssl', ['verify', '-CAfile', P.caCert, other.serverCert], { encoding: 'utf8' });
  assert.notEqual(v.status, 0);
  assert.match(`${v.stdout}${v.stderr}`, /subtree|name constraint/i);
  assert.equal(execFileSync('openssl', ['verify', '-CAfile', P.caCert, P.serverCert], { encoding: 'utf8' }).trim().endsWith('OK'), true);
});

test('HTTPS works only for a device that trusts the test CA', async () => {
  const ca = fs.readFileSync(P.caCert);
  assert.equal((await get(`https://127.0.0.1:${ports.portal}/`, { ca })).status, 200);
  await assert.rejects(get(`https://127.0.0.1:${ports.portal}/`), /self.signed|unable to verify|certificate/i);
});

test('the portal gets this Mac\'s HTTPS backend address, pages are not cached, and paths stay inside the build', async () => {
  const ca = fs.readFileSync(P.caCert);
  const js = await get(`https://127.0.0.1:${ports.portal}/_next/app.js`, { ca });
  assert.equal(js.body, 'const API="https://127.0.0.1:4310";');
  const viaName = await get(`https://127.0.0.1:${ports.portal}/_next/app.js`, { ca, headers: { host: 'localhost' }, servername: 'localhost' });
  assert.equal(viaName.body, 'const API="https://localhost:4310";');
  const signIn = await get(`https://127.0.0.1:${ports.portal}/uat-sign-in/`, { ca });
  assert.equal(signIn.headers['cache-control'], 'no-store');
  assert.equal(signIn.headers['referrer-policy'], 'no-referrer');
  assert.equal((await get(`https://127.0.0.1:${ports.portal}/uat-sign-in`, { ca })).status, 308);
  assert.equal((await get(`https://127.0.0.1:${ports.portal}/uat-sign-in?view=list&id=a`, { ca })).headers.location, '/uat-sign-in/?view=list&id=a', 'the query is kept');
  const escape = await get(`https://127.0.0.1:${ports.portal}/../../etc/passwd`, { ca });
  assert.equal(escape.status, 404);
  assert.equal((await get(`https://127.0.0.1:${ports.portal}/`, { ca, method: 'POST' })).status, 405);
});

test('backend calls are forwarded over HTTPS; the caller cannot choose the address the backend sees', async () => {
  const ca = fs.readFileSync(P.caCert);
  const r = await get(`https://127.0.0.1:${ports.api}/health?x=1`, { ca, headers: { 'x-forwarded-for': '6.6.6.6' } });
  assert.equal(r.status, 200);
  assert.deepEqual(seen, { url: '/health?x=1', xff: '127.0.0.1', proto: 'https' });
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
});

test('the plain-HTTP port gives out only the public test certificate', async () => {
  const pem = await get(`http://127.0.0.1:${ports.ca}/fitflex-uat-ca.crt`);
  assert.equal(pem.status, 200);
  assert.equal(pem.headers['content-type'], 'application/x-x509-ca-cert');
  assert.match(pem.body, /BEGIN CERTIFICATE/);
  assert.doesNotMatch(pem.body, /PRIVATE KEY/);
  assert.match((await get(`http://127.0.0.1:${ports.ca}/`)).body, /AB:CD/);
  assert.equal((await get(`http://127.0.0.1:${ports.ca}/ca.key`)).status, 404);
  assert.equal((await get(`http://127.0.0.1:${ports.ca}/uat-sign-in/`)).status, 404);
});

test('the operator refuses links outside a starting session, resets without --yes and unknown commands', () => {
  const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/uat/uat.mjs'), ...a], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, FITFLEX_UAT_HOME: path.join(TMP, 'none') } });
  const links = run('links');
  assert.equal(links.status, 2);
  assert.match(links.stderr, /--session-starting/);
  const reset = run('reset');
  assert.equal(reset.status, 2);
  assert.match(reset.stderr, /--yes/);
  assert.equal(run('deploy').status, 2);
});

// D-R122 (2026-12-24): the optional campaign-management profile sits beside the M6f baseline and changes nothing without its own switch.
test('Rewards campaign UAT profile: off by default, needs the Rewards baseline, adds only campaign switches', async () => {
  const { backendEnv, rewardsPortalEnv, REWARDS_UAT_FLAGS, REWARDS_CAMPAIGNS_UAT_FLAGS } = await import('../scripts/uat/uat-lib.mjs');
  const key = `uat1:${'a'.repeat(64)}`;
  const uat = { UAT_DB_ROLE: 'fitflex_uat_app', UAT_DB_PASSWORD: 'p', FITFLEX_EXPECTED_DB: 'fitflex_uat_gymdir', JWT_SECRET: 'j' };
  const baseline = backendEnv({ uat: { ...uat, UAT_REWARDS: 'true', UAT_LOYALTY_CODE_HMAC_KEYS: key }, baseEnv: { PATH: '/bin' } });
  for (const f of REWARDS_CAMPAIGNS_UAT_FLAGS) assert.equal(baseline[f], undefined, `${f} stays off in the M6f baseline`);
  assert.deepEqual(rewardsPortalEnv({ UAT_REWARDS: 'true' }), { NEXT_PUBLIC_LOYALTY_PARTNER_REDEMPTION: 'true' });
  assert.deepEqual(rewardsPortalEnv({}), {});
  assert.deepEqual(rewardsPortalEnv({ UAT_REWARDS_CAMPAIGNS: 'true' }), {}, 'the portal never gets campaign screens without the Rewards baseline');

  const on = backendEnv({ uat: { ...uat, UAT_REWARDS: 'true', UAT_REWARDS_CAMPAIGNS: 'true', UAT_LOYALTY_CODE_HMAC_KEYS: key }, baseEnv: { PATH: '/bin' } });
  for (const f of [...REWARDS_UAT_FLAGS, ...REWARDS_CAMPAIGNS_UAT_FLAGS]) assert.equal(on[f], 'true', f);
  assert.deepEqual(rewardsPortalEnv({ UAT_REWARDS: 'true', UAT_REWARDS_CAMPAIGNS: 'true' }),
    { NEXT_PUBLIC_LOYALTY_PARTNER_REDEMPTION: 'true', NEXT_PUBLIC_LOYALTY_CAMPAIGNS: 'true' });
  // Everything that makes the environment isolated is identical in both profiles.
  const same = ['FITFLEX_ENV', 'FITFLEX_EXPECTED_DB', 'DATABASE_URL', 'VERIFICATION_EMAIL_PROVIDER', 'VERIFICATION_SMS_PROVIDER', 'ZEBRA_BASE_URL', 'KYC_ENFORCEMENT', 'LOYALTY_CODE_HMAC_KEYS'];
  for (const k of same) assert.equal(on[k], baseline[k], k);
  const added = Object.keys(on).filter(k => !(k in baseline));
  assert.deepEqual(added.sort(), [...REWARDS_CAMPAIGNS_UAT_FLAGS].sort(), 'nothing but the campaign switches is added');
  assert.ok(!Object.keys(on).some(k => /^(FIREBASE_|AZAMPAY_|SELCOM_|BEEM_|WHATSAPP_|SMTP_|MAILGUN_|SENDGRID_)/.test(k)));
  // The campaign profile without the baseline is a mistake, said plainly.
  assert.throws(() => backendEnv({ uat: { ...uat, UAT_REWARDS_CAMPAIGNS: 'true' }, baseEnv: { PATH: '/bin' } }), /needs UAT_REWARDS=true/);
});

// M6f (2026-12-22): Rewards device UAT switches only when the owner turns them on, with a UAT-only code key.
test('Rewards UAT: off by default; on only with UAT_REWARDS=true and a well-formed UAT key', async () => {
  const { backendEnv, rewardsEnv, REWARDS_UAT_FLAGS } = await import('../scripts/uat/uat-lib.mjs');
  const uat = { UAT_DB_ROLE: 'fitflex_uat_app', UAT_DB_PASSWORD: 'p', FITFLEX_EXPECTED_DB: 'fitflex_uat_gymdir', JWT_SECRET: 'j' };
  const off = backendEnv({ uat, baseEnv: { PATH: '/bin' } });
  for (const f of REWARDS_UAT_FLAGS) assert.equal(off[f], undefined, f);
  assert.equal(off.LOYALTY_CODE_HMAC_KEYS, undefined);
  const key = `uat1:${'a'.repeat(64)}`;
  const on = backendEnv({ uat: { ...uat, UAT_REWARDS: 'true', UAT_LOYALTY_CODE_HMAC_KEYS: key }, baseEnv: { PATH: '/bin' } });
  for (const f of REWARDS_UAT_FLAGS) assert.equal(on[f], 'true', f);
  assert.equal(on.LOYALTY_CODE_HMAC_KEYS, key);
  assert.equal(on.FITFLEX_ENV, 'uat');
  for (const bad of [undefined, '', 'prod:abc', `uat1:${'z'.repeat(64)}`]) {
    assert.throws(() => rewardsEnv({ UAT_REWARDS: 'true', UAT_LOYALTY_CODE_HMAC_KEYS: bad }), /UAT-only key/);
  }
  // No production integration ever comes in through this profile.
  assert.ok(!Object.keys(on).some(k => /^(FIREBASE_|AZAMPAY_|SELCOM_|BEEM_|WHATSAPP_|SMTP_|MAILGUN_|SENDGRID_)/.test(k)));
});

// P7.0 §8 (24 Dec 2026): partner commercial UAT switches only when the owner turns them on; the money switches never.
test('Partner commercial UAT: off by default; on only with UAT_PARTNER_COMMERCIAL=true; provider, attestation, notifications, enforcement and auto-issue never', async () => {
  const { backendEnv, PARTNER_COMMERCIAL_UAT_FLAGS, PARTNER_COMMERCIAL_UAT_NEVER } = await import('../scripts/uat/uat-lib.mjs');
  const uat = { UAT_DB_ROLE: 'fitflex_uat_app', UAT_DB_PASSWORD: 'p', FITFLEX_EXPECTED_DB: 'fitflex_uat_pcc', JWT_SECRET: 'j' };
  const off = backendEnv({ uat, baseEnv: { PATH: '/bin' } });
  for (const f of [...PARTNER_COMMERCIAL_UAT_FLAGS, ...PARTNER_COMMERCIAL_UAT_NEVER]) assert.equal(off[f], undefined, f);
  const on = backendEnv({ uat: { ...uat, UAT_PARTNER_COMMERCIAL: 'true', PARTNER_BILLING_PROVIDER_PAYMENTS: 'true', PARTNER_PLANS_ENFORCE: 'true' }, baseEnv: { PATH: '/bin', PARTNER_BILLING_PROVIDER_AMOUNT_ATTESTED: '1' } });
  for (const f of PARTNER_COMMERCIAL_UAT_FLAGS) assert.equal(on[f], 'true', f);
  for (const f of PARTNER_COMMERCIAL_UAT_NEVER) assert.equal(on[f], undefined, `${f} never comes from uat.env or the operator's shell`);
  assert.ok(!Object.keys(on).some(k => /^(FIREBASE_|AZAMPAY_|SELCOM_|BEEM_|WHATSAPP_|SMTP_|MAILGUN_|SENDGRID_)/.test(k)));
});
