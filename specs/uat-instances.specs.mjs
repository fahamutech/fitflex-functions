// M6f (2026-12-23): more than one local UAT stack on one Mac. The default stack is unchanged; a named instance has its
// own folder, database account, database and ports, and setup refuses anything another instance already uses.
// No database, no network beyond 127.0.0.1, nothing outside a temporary folder. The HOME of every spawned operator is a
// temporary folder, so the real ~/.fitflex-uat* folders are never read or written.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_PLACEHOLDER, DEFAULT_DB, PORTS, UAT_ROLE, apiOriginFor, createCa, defaultDbFor, homePaths, instanceConflict, instanceOf,
  issueServerCert, newUatEnv, otherInstances, overlaps, portsFor, readEnvFile, roleFor, uatHome,
} from '../scripts/uat/uat-lib.mjs';
import { createGateway } from '../scripts/uat/https-gateway.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fitflex-uat-inst-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('without FITFLEX_UAT_INSTANCE nothing changes: same ports, account, database and folder', () => {
  assert.equal(instanceOf({}), '');
  assert.deepEqual({ ...portsFor('', undefined) }, { api: 4310, portal: 4311, caDownload: 4312, member: 4313, backendInternal: 4320 });
  assert.equal(portsFor('', '5000'), PORTS, 'a base is ignored for the default stack');
  assert.equal(roleFor(''), 'fitflex_uat_app');
  assert.equal(UAT_ROLE, 'fitflex_uat_app');
  assert.equal(defaultDbFor(''), 'fitflex_uat_gymdir');
  assert.equal(DEFAULT_DB, 'fitflex_uat_gymdir');
  assert.equal(uatHome({}), path.join(os.homedir(), '.fitflex-uat'));
  assert.equal(uatHome({ FITFLEX_UAT_HOME: '/x/y' }), '/x/y');
  const env = readEnvFile((() => { const f = path.join(TMP, 'default.env'); fs.writeFileSync(f, newUatEnv()); return f; })());
  assert.equal(env.UAT_INSTANCE, undefined);
  assert.equal(env.UAT_PORT_BASE, undefined);
  assert.equal(env.UAT_DB_ROLE, 'fitflex_uat_app');
  assert.equal(env.FITFLEX_EXPECTED_DB, 'fitflex_uat_gymdir');
});

test('a named instance has its own folder, account, database and ports', () => {
  assert.equal(instanceOf({ FITFLEX_UAT_INSTANCE: 'm6f' }), 'm6f');
  for (const bad of ['M6F', '6f', 'm6f-x', 'a'.repeat(13), 'm6f;drop', '../x']) {
    assert.throws(() => instanceOf({ FITFLEX_UAT_INSTANCE: bad }), /FITFLEX_UAT_INSTANCE/, bad);
  }
  assert.equal(roleFor('m6f'), 'fitflex_uat_app_m6f');
  assert.match(roleFor('m6f'), /^fitflex_uat_[a-z0-9_]+$/, 'still a UAT account name for the backend guard');
  assert.equal(defaultDbFor('m6f'), 'fitflex_uat_m6f');
  assert.equal(uatHome({ FITFLEX_UAT_INSTANCE: 'm6f' }), path.join(os.homedir(), '.fitflex-uat-m6f'));
  assert.deepEqual({ ...portsFor('m6f', '4330') }, { api: 4330, portal: 4331, caDownload: 4332, member: 4333, backendInternal: 4340 });
  const env = readEnvFile((() => { const f = path.join(TMP, 'm6f.env'); fs.writeFileSync(f, newUatEnv({ database: 'fitflex_uat_m6f', role: 'fitflex_uat_app_m6f', instance: 'm6f', portBase: 4330 })); return f; })());
  assert.equal(env.UAT_INSTANCE, 'm6f');
  assert.equal(env.UAT_PORT_BASE, '4330');
  assert.equal(env.UAT_DB_ROLE, 'fitflex_uat_app_m6f');
});

test('a named instance can never take a port of the default stack, or a missing / impossible base', () => {
  for (const base of [4300, 4305, 4310, 4315, 4320]) assert.throws(() => portsFor('m6f', base), /default UAT stack/, String(base));
  for (const base of [undefined, '', 'x', 80, 1023, 65530, 4330.5]) assert.throws(() => portsFor('m6f', base), /FITFLEX_UAT_PORT_BASE/, String(base));
  assert.doesNotThrow(() => portsFor('m6f', 4299));
  assert.doesNotThrow(() => portsFor('m6f', 4321));
  assert.equal(overlaps(portsFor('a', 4330), portsFor('b', 4340)), true, 'a range meets at 4340');
  assert.equal(overlaps(portsFor('a', 4330), portsFor('b', 4341)), false);
});

test('setup conflicts: database, served portal checkout or ports of another instance are refused', () => {
  const home = path.join(TMP, 'h1');
  const mk = (dir, text) => { fs.mkdirSync(path.join(home, dir), { recursive: true }); fs.writeFileSync(path.join(home, dir, 'uat.env'), text); };
  mk('.fitflex-uat', `${newUatEnv()}PORTAL_REPO=/repos/portal-a\n`);
  mk('.fitflex-uat-m6f', `${newUatEnv({ database: 'fitflex_uat_m6f', role: 'fitflex_uat_app_m6f', instance: 'm6f', portBase: 4330 })}PORTAL_REPO=/repos/portal-b\n`);
  fs.mkdirSync(path.join(home, '.fitflex-uat-empty'), { recursive: true }); // no settings: ignored
  fs.mkdirSync(path.join(home, 'not-uat'), { recursive: true });
  const self = path.join(home, '.fitflex-uat-qa');
  const others = otherInstances(self, { homeDir: home });
  assert.deepEqual(others.map(o => o.instance).sort(), ['', 'm6f']);
  assert.ok(others.every(o => !('UAT_DB_PASSWORD' in o) && !('JWT_SECRET' in o) && Object.keys(o).sort().join() === 'database,home,instance,portalRepo,ports'), 'no secret is returned');
  const ok = { database: 'fitflex_uat_qa', portalRepo: '/repos/portal-c', ports: portsFor('qa', 4350) };
  assert.equal(instanceConflict(ok, others), null);
  assert.match(instanceConflict({ ...ok, database: 'fitflex_uat_gymdir' }, others), /database fitflex_uat_gymdir belongs to the default UAT stack/);
  assert.match(instanceConflict({ ...ok, database: 'fitflex_uat_m6f' }, others), /instance "m6f"/);
  assert.match(instanceConflict({ ...ok, portalRepo: '/repos/portal-a/' }, others), /portal checkout .* is used by the default UAT stack/);
  assert.match(instanceConflict({ ...ok, ports: portsFor('qa', 4335) }, others), /ports .* overlap instance "m6f"/);
  // An instance is never compared with itself.
  assert.equal(otherInstances(path.join(home, '.fitflex-uat-m6f'), { homeDir: home }).some(o => o.instance === 'm6f'), false);
});

const operator = (env, ...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/uat/uat.mjs'), ...a], {
  encoding: 'utf8', env: { PATH: process.env.PATH, ...env }, timeout: 30_000,
});

test('the operator: bad instance names, a missing port base and a clash stop setup before anything is created', () => {
  const home = path.join(TMP, 'h2');
  fs.mkdirSync(home, { recursive: true });
  const bad = operator({ HOME: home, FITFLEX_UAT_INSTANCE: 'Bad-Name' }, 'health');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /FITFLEX_UAT_INSTANCE/);
  const noBase = operator({ HOME: home, FITFLEX_UAT_INSTANCE: 'm6f' }, 'setup', '--portal-repo=/repos/portal-b', '--skip-portal', '--keep-data');
  assert.equal(noBase.status, 2);
  assert.match(noBase.stderr, /FITFLEX_UAT_PORT_BASE/);
  assert.equal(fs.existsSync(path.join(home, '.fitflex-uat-m6f', 'uat.env')), false);
  const onDefault = operator({ HOME: home, FITFLEX_UAT_INSTANCE: 'm6f', FITFLEX_UAT_PORT_BASE: '4315' }, 'setup', '--portal-repo=/repos/portal-b', '--skip-portal', '--keep-data');
  assert.equal(onDefault.status, 2);
  assert.match(onDefault.stderr, /default UAT stack/);
  // another instance already has this database
  fs.mkdirSync(path.join(home, '.fitflex-uat'), { recursive: true });
  fs.writeFileSync(path.join(home, '.fitflex-uat', 'uat.env'), `${newUatEnv({ database: 'fitflex_uat_m6f' })}PORTAL_REPO=/repos/portal-a\n`);
  const clash = operator({ HOME: home, FITFLEX_UAT_INSTANCE: 'm6f', FITFLEX_UAT_PORT_BASE: '4330' }, 'setup', '--portal-repo=/repos/portal-b', '--skip-portal', '--keep-data');
  assert.equal(clash.status, 2);
  assert.match(clash.stderr, /database fitflex_uat_m6f belongs to the default UAT stack/);
  assert.equal(fs.existsSync(path.join(home, '.fitflex-uat-m6f', 'uat.env')), false, 'nothing written');
  // the same portal checkout as the default stack
  const samePortal = operator({ HOME: home, FITFLEX_UAT_INSTANCE: 'qa', FITFLEX_UAT_PORT_BASE: '4330' }, 'setup', '--portal-repo=/repos/portal-a', '--skip-portal', '--keep-data');
  assert.equal(samePortal.status, 2);
  assert.match(samePortal.stderr, /portal checkout/);
});

test('teardown: never for the default stack, and only with --yes', () => {
  const home = path.join(TMP, 'h4');
  fs.mkdirSync(home, { recursive: true });
  const def = operator({ HOME: home }, 'teardown', '--yes');
  assert.equal(def.status, 2);
  assert.match(def.stderr, /only for a named instance/);
  const noYes = operator({ HOME: home, FITFLEX_UAT_INSTANCE: 'm6f' }, 'teardown');
  assert.equal(noYes.status, 2);
  assert.match(noYes.stderr, /fitflex_uat_app_m6f/);
  assert.match(noYes.stderr, /--yes/);
});

test('the operator refuses settings that belong to another instance (wrong FITFLEX_UAT_HOME or instance)', () => {
  const home = path.join(TMP, 'h3');
  const dir = path.join(home, '.fitflex-uat-m6f');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'uat.env'), `${newUatEnv({ database: 'fitflex_uat_m6f', role: 'fitflex_uat_app_m6f', instance: 'm6f', portBase: 4330 })}PORTAL_REPO=/repos/b\n`, { mode: 0o600 });
  // the default stack pointed at the m6f folder
  const asDefault = operator({ HOME: home, FITFLEX_UAT_HOME: dir }, 'stop');
  assert.equal(asDefault.status, 0, 'stop needs no settings');
  const h = operator({ HOME: home, FITFLEX_UAT_HOME: dir }, 'health');
  assert.equal(h.status, 1);
  assert.match(h.stderr, /UAT_DB_ROLE must be fitflex_uat_app for the default UAT stack/);
  // another instance name pointed at the m6f folder
  const other = operator({ HOME: home, FITFLEX_UAT_HOME: dir, FITFLEX_UAT_INSTANCE: 'qa' }, 'health');
  assert.equal(other.status, 1);
  assert.match(other.stderr, /UAT_DB_ROLE must be fitflex_uat_app_qa/);
});

test('the HTTPS gateway of a named instance serves on its own ports and points the portal at its own backend port', async () => {
  const P = homePaths(path.join(TMP, 'gw'));
  createCa(P, { label: 'spec-instance' });
  issueServerCert(P, { ips: ['127.0.0.1'], dns: ['localhost'] });
  const out = path.join(TMP, 'gw-out');
  fs.mkdirSync(path.join(out, '_next'), { recursive: true });
  fs.writeFileSync(path.join(out, 'index.html'), '<html>home</html>');
  fs.writeFileSync(path.join(out, '_next', 'app.js'), `const API="${API_PLACEHOLDER}";`);
  const backend = http.createServer((req, res) => res.end('{"status":"ok","instance":"m6f"}'));
  await new Promise(r => backend.listen(0, '127.0.0.1', r));
  // Free ports picked by the system, laid out like an instance; the default stack's ports are never touched.
  const free = async () => { const s = http.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };
  const ports = { api: await free(), portal: await free(), caDownload: await free(), backendInternal: backend.address().port };
  for (const p of Object.values(ports)) assert.ok(![4310, 4311, 4312, 4320].includes(p));
  const gw = createGateway({
    key: fs.readFileSync(P.serverKey), cert: fs.readFileSync(P.serverCert), caPem: fs.readFileSync(P.caCert), caDer: fs.readFileSync(P.caDer),
    fingerprint: 'EF:01', portalRoot: out, names: { ips: ['127.0.0.1'], dns: ['localhost'] }, fallbackIp: '127.0.0.1', ports, host: '127.0.0.1',
  });
  try {
    await Promise.all([gw.api, gw.portal, gw.ca].map(s => new Promise(r => (s.listening ? r() : s.once('listening', r)))));
    const ca = fs.readFileSync(P.caCert);
    const get = (url, opts = {}) => new Promise((resolve, reject) => {
      (url.startsWith('https') ? https : http).get(url, opts, res => { let b = ''; res.on('data', d => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); }).on('error', reject);
    });
    const health = await get(`https://127.0.0.1:${ports.api}/health`, { ca });
    assert.equal(health.status, 200);
    assert.match(health.body, /"instance":"m6f"/, 'forwarded to this instance\'s backend (target follows ports.backendInternal)');
    const js = await get(`https://127.0.0.1:${ports.portal}/_next/app.js`, { ca });
    assert.equal(js.body, `const API="https://127.0.0.1:${ports.api}";`);
    assert.match((await get(`http://127.0.0.1:${ports.caDownload}/`)).body, /EF:01/);
    assert.equal(apiOriginFor('10.0.0.5:4331', { ips: ['10.0.0.5'], dns: [] }, '10.0.0.5', 4330), 'https://10.0.0.5:4330');
  } finally { await gw.close(); backend.close(); }
});

test('Safari route: the member web app is served only when configured, over HTTPS, pointed at this instance\'s backend', async () => {
  const P = homePaths(path.join(TMP, 'gw-member'));
  createCa(P, { label: 'spec-member' });
  issueServerCert(P, { ips: ['127.0.0.1'], dns: ['localhost'] });
  const out = path.join(TMP, 'gw-member-out'); const web = path.join(TMP, 'gw-member-web');
  fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(web, { recursive: true });
  fs.writeFileSync(path.join(out, 'index.html'), '<html>portal</html>');
  fs.writeFileSync(path.join(web, 'index.html'), '<html><script src="main.dart.js"></script></html>');
  fs.writeFileSync(path.join(web, 'main.dart.js'), `var apiBase="${API_PLACEHOLDER}";`);
  const free = async () => { const s = http.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };
  const ports = { api: await free(), portal: await free(), caDownload: await free(), member: await free(), backendInternal: 9 };
  const common = { key: fs.readFileSync(P.serverKey), cert: fs.readFileSync(P.serverCert), caPem: fs.readFileSync(P.caCert), caDer: fs.readFileSync(P.caDer),
    fingerprint: 'AA', portalRoot: out, names: { ips: ['127.0.0.1'], dns: ['localhost'] }, fallbackIp: '127.0.0.1', ports, host: '127.0.0.1' };
  const without = createGateway(common);
  assert.equal(without.member, null, 'no member listener unless a build is configured');
  await without.close();
  const gw = createGateway({ ...common, memberRoot: web });
  try {
    await Promise.all([gw.api, gw.portal, gw.ca, gw.member].map(s => new Promise(r => (s.listening ? r() : s.once('listening', r)))));
    const ca = fs.readFileSync(P.caCert);
    const get = (url, opts = {}) => new Promise((resolve, reject) => {
      https.get(url, opts, res => { let b = ''; res.on('data', d => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); }).on('error', reject);
    });
    const page = await get(`https://127.0.0.1:${ports.member}/`, { ca });
    assert.equal(page.status, 200);
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.equal((await get(`https://127.0.0.1:${ports.member}/main.dart.js`, { ca })).body, `var apiBase="https://127.0.0.1:${ports.api}";`);
    assert.equal((await get(`https://127.0.0.1:${ports.member}/../gw-member-out/index.html`, { ca })).status, 404, 'stays inside the build');
    await assert.rejects(get(`https://127.0.0.1:${ports.member}/`), /self.signed|unable to verify|certificate/i, 'only for devices that trust the test CA');
  } finally { await gw.close(); }
});
