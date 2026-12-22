// Shared helpers for the local UAT operator (scripts/uat/uat.mjs) and its HTTPS gateway (scripts/uat/https-gateway.mjs).
// Test tooling only: nothing in the app imports this. No new dependency: Node's own modules and the openssl command.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Ports: phones use 4310 (backend) and 4311 (portal) over HTTPS; 4312 only hands out the public test certificate. */
export const PORTS = Object.freeze({ api: 4310, portal: 4311, caDownload: 4312, backendInternal: 4320 });
/** The portal is built once against this address; the gateway swaps in the address each phone actually used. */
export const API_PLACEHOLDER = 'https://uat-backend.fitflex.invalid:4310';
export const UAT_DB = /^fitflex_uat_[a-z0-9_]+$/;
export const UAT_ROLE = 'fitflex_uat_app';
export const CA_DAYS = 180;
export const SERVER_DAYS = 30;

/** Where keys, certificates, secrets and logs live: outside every repository. */
export const uatHome = (env = process.env) => path.resolve(env.FITFLEX_UAT_HOME || path.join(os.homedir(), '.fitflex-uat'));
export const homePaths = (home) => ({
  home,
  caKey: path.join(home, 'ca', 'ca.key'), caCert: path.join(home, 'ca', 'ca.crt'), caDer: path.join(home, 'ca', 'ca.cer'),
  serverKey: path.join(home, 'tls', 'server.key'), serverCert: path.join(home, 'tls', 'server.crt'), serverNames: path.join(home, 'tls', 'names.json'),
  env: path.join(home, 'uat.env'), state: path.join(home, 'state.json'), logs: path.join(home, 'logs'),
});

/** The repositories a path must never be inside (keys stay out of git). */
export function insideRepository(p) {
  let dir = path.resolve(p);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** This Mac's private IPv4 addresses (Wi-Fi first). Only private ranges: the gateway is for the local network. */
export function localAddresses(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || !isPrivateIPv4(a.address)) continue;
      out.push({ name, address: a.address });
    }
  }
  out.sort((x, y) => (x.name === 'en0' ? -1 : y.name === 'en0' ? 1 : x.name.localeCompare(y.name)));
  return out.map(a => a.address);
}

export function isPrivateIPv4(ip) {
  const p = String(ip).split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
}

/** The Mac's Bonjour name (iPhones can use it instead of the address), or null. */
export function bonjourName(run = execFileSync) {
  try {
    const n = String(run('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).trim();
    return /^[A-Za-z0-9-]{1,63}$/.test(n) ? `${n}.local` : null;
  } catch { return null; }
}

/** The names the server certificate must cover. */
export const serverNames = ({ addresses, bonjour }) => ({
  ips: [...new Set([...addresses, '127.0.0.1'])],
  dns: [...new Set(['localhost', ...(bonjour ? [bonjour] : [])])],
});

/** openssl configuration of the test CA. Name constraints: it can vouch only for private addresses, localhost and *.local. */
export function caConfig({ label }) {
  const nameConstraints = true; // never optional: the test CA must not be able to vouch for public sites
  return [
    '[req]', 'distinguished_name = dn', 'x509_extensions = v3_ca', 'prompt = no', '',
    '[dn]', `CN = FitFlex UAT test CA - ${label}`, 'O = FitFlex UAT (test only, not for production)', '',
    '[v3_ca]', 'basicConstraints = critical, CA:TRUE, pathlen:0', 'keyUsage = critical, keyCertSign, cRLSign',
    'subjectKeyIdentifier = hash', ...(nameConstraints ? ['nameConstraints = critical, @nc'] : []), '',
    ...(nameConstraints ? ['[nc]',
      'permitted;IP.1 = 10.0.0.0/255.0.0.0', 'permitted;IP.2 = 172.16.0.0/255.240.0.0', 'permitted;IP.3 = 192.168.0.0/255.255.0.0',
      'permitted;IP.4 = 100.64.0.0/255.192.0.0', 'permitted;IP.5 = 127.0.0.0/255.0.0.0', 'permitted;DNS.1 = localhost', 'permitted;DNS.2 = local', ''] : []),
  ].join('\n');
}

/** openssl extensions of the server certificate (signed by the test CA). */
export function serverExtensions(names) {
  return [
    'basicConstraints = critical, CA:FALSE', 'keyUsage = critical, digitalSignature, keyEncipherment', 'extendedKeyUsage = serverAuth',
    'subjectKeyIdentifier = hash', 'authorityKeyIdentifier = keyid', 'subjectAltName = @alt', '', '[alt]',
    ...names.ips.map((ip, i) => `IP.${i + 1} = ${ip}`), ...names.dns.map((d, i) => `DNS.${i + 1} = ${d}`), '',
  ].join('\n');
}

const openssl = (args, opts = {}) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
const writePrivate = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, text, { mode: 0o600 }); };

/** Create the test CA (once). Its key never leaves the Mac; phones get only ca.crt. */
export function createCa(paths, { label }) {
  fs.mkdirSync(path.dirname(paths.caKey), { recursive: true, mode: 0o700 });
  const cnf = path.join(path.dirname(paths.caKey), 'ca.cnf');
  writePrivate(cnf, caConfig({ label }));
  openssl(['req', '-x509', '-newkey', 'rsa:3072', '-sha256', '-nodes', '-days', String(CA_DAYS), '-keyout', paths.caKey, '-out', paths.caCert, '-config', cnf]);
  fs.chmodSync(paths.caKey, 0o600);
  openssl(['x509', '-in', paths.caCert, '-outform', 'DER', '-out', paths.caDer]);
}

/** (Re)issue the server certificate for these names. Same CA, so phones that trust it need nothing new. */
export function issueServerCert(paths, names) {
  fs.mkdirSync(path.dirname(paths.serverKey), { recursive: true, mode: 0o700 });
  const dir = path.dirname(paths.serverKey);
  const csr = path.join(dir, 'server.csr');
  const ext = path.join(dir, 'server.ext');
  writePrivate(ext, serverExtensions(names));
  openssl(['req', '-new', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-keyout', paths.serverKey, '-out', csr, '-subj', '/CN=FitFlex UAT server (test only)/O=FitFlex UAT']);
  fs.chmodSync(paths.serverKey, 0o600);
  const serial = `0x${randomBytes(12).toString('hex')}`;
  openssl(['x509', '-req', '-in', csr, '-CA', paths.caCert, '-CAkey', paths.caKey, '-set_serial', serial, '-days', String(SERVER_DAYS), '-sha256', '-extfile', ext, '-out', paths.serverCert]);
  fs.rmSync(csr, { force: true });
  writePrivate(paths.serverNames, JSON.stringify(names));
}

/** Facts about a certificate file: expiry, SHA-256 fingerprint, and the IPs/names it covers. */
export function certificateFacts(file) {
  // -text, not -ext: a CA has no subjectAltName, and some openssl builds fail on -ext for a missing extension.
  const text = openssl(['x509', '-in', file, '-noout', '-enddate', '-fingerprint', '-sha256', '-text'], { encoding: 'utf8' });
  const end = /notAfter=(.+)/.exec(text)?.[1];
  const fingerprint = /Fingerprint=([0-9A-F:]+)/i.exec(text)?.[1] ?? null;
  const ips = [...text.matchAll(/IP Address:([0-9.]+)/g)].map(m => m[1]);
  const dns = [...text.matchAll(/DNS:([^,\s]+)/g)].map(m => m[1]);
  const nameConstrained = /X509v3 Name Constraints: critical/.test(text) && !/Permitted:[\s\S]*IP:0\.0\.0\.0\/0\.0\.0\.0/.test(text);
  return { notAfter: end ? new Date(end) : null, fingerprint, ips, dns, nameConstrained };
}

/** Read a KEY=value file (no shell, no expansion). */
export function readEnvFile(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

/** The first-run UAT settings file: a random signing secret and database password, kept only on this Mac. */
export function newUatEnv({ database = 'fitflex_uat_gymdir', role = UAT_ROLE } = {}) {
  const password = randomBytes(18).toString('base64url');
  return [
    '# FitFlex local UAT settings. Made by scripts/uat/uat.mjs setup. Keep private: never commit, copy or print.',
    `FITFLEX_EXPECTED_DB=${database}`,
    `UAT_DB_ROLE=${role}`,
    `UAT_DB_PASSWORD=${password}`,
    `JWT_SECRET=${randomBytes(32).toString('base64url')}`,
    '',
  ].join('\n');
}

/**
 * The backend's whole environment, built from an allow-list: nothing is inherited from the operator's shell, so no
 * production setting (Firebase, SMS, email, payments, WhatsApp, alerts) can reach it by accident.
 */
export function backendEnv({ uat, baseEnv = process.env, extra = {} }) {
  const url = `postgresql://${encodeURIComponent(uat.UAT_DB_ROLE)}:${encodeURIComponent(uat.UAT_DB_PASSWORD)}@127.0.0.1:5432/${uat.FITFLEX_EXPECTED_DB}`;
  return {
    PATH: baseEnv.PATH, HOME: baseEnv.HOME, LANG: baseEnv.LANG || 'en_US.UTF-8', TZ: 'Africa/Dar_es_Salaam',
    FITFLEX_ENV: 'uat', NODE_ENV: 'development',
    FITFLEX_EXPECTED_DB: uat.FITFLEX_EXPECTED_DB, DATABASE_URL: url, JWT_SECRET: uat.JWT_SECRET,
    GYM_DIRECTORY: 'true', IDENTITY_V2: 'true', V2_PIN_LOGIN: 'true',
    VERIFICATION_EMAIL_PROVIDER: 'fake', VERIFICATION_SMS_PROVIDER: 'fake',
    FITFLEX_ADMIN_EMAILS: 'uat-admin@example.test', KYC_ENFORCEMENT: 'off', ZEBRA_BASE_URL: 'http://127.0.0.1:9',
    ...rewardsEnv(uat),
    ...extra,
  };
}

/** Server switches FitFlex Rewards device UAT needs (M6f; docs/uat in fitflex-mobile). */
export const REWARDS_UAT_FLAGS = Object.freeze(['LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_ENROLMENT', 'LOYALTY_STAMPS', 'LOYALTY_ISSUANCE',
  'LOYALTY_REDEEM', 'LOYALTY_REDEMPTION_CORRECTIONS', 'LOYALTY_PLATFORM_MEMBERS', 'LOYALTY_WELCOME_CREDITS']);
/**
 * Rewards UAT, only when the owner turned it on in ~/.fitflex-uat/uat.env (UAT_REWARDS=true) with a UAT-only code key
 * (UAT_LOYALTY_CODE_HMAC_KEYS="uat1:<64 hex>"). Without UAT_REWARDS nothing is added; a missing or malformed key refuses.
 */
export function rewardsEnv(uat) {
  if (uat?.UAT_REWARDS !== 'true') return {};
  const key = String(uat.UAT_LOYALTY_CODE_HMAC_KEYS || '');
  if (!/^uat[a-z0-9]*:[0-9a-f]{64}$/.test(key)) throw new Error('UAT_REWARDS=true needs UAT_LOYALTY_CODE_HMAC_KEYS="uat1:<64 hex characters>" in uat.env (a UAT-only key).');
  return { ...Object.fromEntries(REWARDS_UAT_FLAGS.map(f => [f, 'true'])), LOYALTY_CODE_HMAC_KEYS: key };
}

/** Replace the build-time placeholder with the address the phone used (only if that address is one we serve). */
export function apiOriginFor(hostHeader, names, fallbackIp) {
  const host = String(hostHeader || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  const allowed = new Set([...names.ips, ...names.dns].map(s => s.toLowerCase()));
  return `https://${allowed.has(host) ? host : fallbackIp}:${PORTS.api}`;
}

/** A static path inside `root`, or null when it would leave it. */
export function safeStaticPath(root, urlPath) {
  let p;
  try { p = decodeURIComponent(String(urlPath).split('?')[0].split('#')[0]); } catch { return null; }
  if (p.includes('\0')) return null;
  const full = path.resolve(root, `.${path.posix.normalize(`/${p}`)}`);
  return full === path.resolve(root) || full.startsWith(path.resolve(root) + path.sep) ? full : null;
}

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
