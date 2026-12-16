#!/usr/bin/env node
// UAT only. Creates the made-up gym directory test staff on a UAT database and prints one sign-in link per person
// (owner approval 2026-12-16; docs/gym-directory/40-uat-environment-plan.md). Test tooling, not app behaviour:
// nothing in the app imports this file.
//
//   node scripts/uat-staff.mjs --expect-db=fitflex_uat_gymdir --portal=http://192.168.1.20:4311            # all three
//   node scripts/uat-staff.mjs --expect-db=fitflex_uat_gymdir --portal=http://192.168.1.20:4311 --only=rep --hours=4
//
// Why links and not PINs: directory staff are portal accounts (portalUser), and PIN sign-in never opens a portal
// account (auth-service sessionForPerson). Portal staff sign in through Firebase, which a UAT environment must not reach.
// So this signs a normal session for each test person with the UAT backend's own JWT_SECRET, and the portal's
// /uat-sign-in page (UAT, test and development builds only) stores it.
//
// Safety:
//   - Refuses NODE_ENV=production, FITFLEX_USE_CI_DB=1, a database whose name does not start with fitflex_uat_,
//     and an --expect-db that is not the database the URL points at.
//   - Needs JWT_SECRET set explicitly (the backend's own); the development default is refused.
//   - Touches only the three fixed test ids below. A row with one of those ids that is not a UAT account
//     (email not @example.test) stops the script before anything is written.
//   - Every run ends that person's earlier sessions (sessionsValidAfter), so only the newest link works.
//   - Prints the links; writes no file. Treat a link like a password until it expires.
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import knexFactory from 'knex';

/** The made-up test staff. Names say they are test accounts; emails use the reserved .test domain. */
export const UAT_STAFF = Object.freeze([
  { key: 'rep', id: 'uat_gd_rep', displayName: 'UAT Field Representative', email: 'uat-rep@example.test', aclPermissions: ['directory'] },
  { key: 'supervisor', id: 'uat_gd_supervisor', displayName: 'UAT Directory Supervisor', email: 'uat-supervisor@example.test', aclPermissions: ['directory_manage'] },
  { key: 'gyms', id: 'uat_gd_gyms', displayName: 'UAT Gyms Only', email: 'uat-gyms@example.test', aclPermissions: ['gyms'] },
]);
const DEV_SECRET = 'fitflex-dev-secret-change-me';
const MAX_HOURS = 24;

const dbNameOf = (url) => { try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')); } catch { return ''; } };

/**
 * Everything checked before the database is opened. Returns { ok, ... } or { ok: false, reason }.
 * @param {{ env: Record<string,string|undefined>, args: string[] }} input
 */
export function checkSettings({ env, args }) {
  const opt = k => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  const no = reason => ({ ok: false, reason });
  if (env.NODE_ENV === 'production') return no('NODE_ENV is production: refused.');
  if (env.FITFLEX_USE_CI_DB === '1') return no('FITFLEX_USE_CI_DB=1: this script uses DATABASE_URL only.');
  const url = env.DATABASE_URL;
  if (!url) return no('DATABASE_URL is not set.');
  const dbName = dbNameOf(url);
  if (!/^fitflex_uat_[a-z0-9_]+$/.test(dbName)) return no(`"${dbName}" is not a UAT database (fitflex_uat_*): refused.`);
  if (opt('expect-db') !== dbName) return no(`--expect-db must be "${dbName}", the database this would use.`);
  if (!env.JWT_SECRET || env.JWT_SECRET === DEV_SECRET) return no('JWT_SECRET must be set to the UAT backend\'s own value.');
  let portal;
  try { portal = new URL(opt('portal') || ''); } catch { return no('--portal=<the UAT portal address> is required.'); }
  if (!['http:', 'https:'].includes(portal.protocol)) return no('--portal must be an http(s) address.');
  if (/\.(web\.app|firebaseapp\.com)$/i.test(portal.hostname)) return no('--portal is a Firebase Hosting address: links are for the UAT portal only.');
  const hours = Number(opt('hours') ?? 12);
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS) return no(`--hours must be more than 0 and at most ${MAX_HOURS}.`);
  const only = opt('only')?.split(',').map(s => s.trim()).filter(Boolean);
  const unknown = only?.filter(k => !UAT_STAFF.some(s => s.key === k)) ?? [];
  if (unknown.length) return no(`--only: unknown ${unknown.join(', ')} (use ${UAT_STAFF.map(s => s.key).join(', ')}).`);
  return { ok: true, url, dbName, portal: portal.origin, hours, staff: only ? UAT_STAFF.filter(s => only.includes(s.key)) : UAT_STAFF };
}

/** The session claims the backend gives a portal staff profile (auth-service sessionClaims), signed with the UAT secret. */
export function signLink({ person, personId, secret, portal, hours, issuedAtSeconds }) {
  const claims = {
    sub: person.id, userType: 'admin', email: person.email, portalUser: true, aclPermissions: person.aclPermissions,
    vendorPermissions: [], ...(personId ? { pid: personId, ver: 2 } : {}), iat: issuedAtSeconds,
  };
  const token = jwt.sign(claims, secret, { expiresIn: Math.round(hours * 3600), issuer: 'fitflex' });
  return `${portal}/uat-sign-in/#t=${token}`;
}

async function main() {
  const s = checkSettings({ env: process.env, args: process.argv.slice(2) });
  if (!s.ok) { console.error(s.reason); process.exit(3); }
  const db = knexFactory({ client: 'pg', connection: s.url });
  try {
    const [{ current }] = (await db.raw('select current_database() as current')).rows;
    if (current !== s.dbName) throw new Error(`connected to "${current}", expected "${s.dbName}": refused.`);
    const existing = await db('User').whereIn('id', s.staff.map(p => p.id)).select('id', 'email');
    const foreign = existing.filter(r => !String(r.email || '').endsWith('@example.test'));
    if (foreign.length) throw new Error(`${foreign.map(r => r.id).join(', ')} exists and is not a UAT account: nothing written.`);

    // Whole seconds: a session counts only when issued at or after sessionsValidAfter (jwt.mjs compares iat * 1000).
    const issuedAtSeconds = Math.floor(Date.now() / 1000);
    const validAfter = new Date(issuedAtSeconds * 1000);
    const until = new Date((issuedAtSeconds + Math.round(s.hours * 3600)) * 1000);
    const lines = [];
    await db.transaction(async trx => {
      for (const p of s.staff) {
        const row = {
          userType: 'admin', displayName: p.displayName, email: p.email, portalUser: true, aclPermissions: p.aclPermissions,
          accountStatus: 'active', approvalStatus: 'approved', passwordChangeRequired: false, sessionsValidAfter: validAfter, updatedAt: new Date(),
        };
        if (existing.some(r => r.id === p.id)) await trx('User').where({ id: p.id }).update(row);
        else await trx('User').insert({ id: p.id, ...row });
        const { personId } = await trx('User').where({ id: p.id }).first('personId');
        lines.push({ p, link: signLink({ person: p, personId, secret: process.env.JWT_SECRET, portal: s.portal, hours: s.hours, issuedAtSeconds }) });
      }
    });
    console.log(`UAT staff on ${s.dbName}. Links work until ${until.toISOString()} and replace any earlier link for the same person.\n`);
    for (const { p, link } of lines) console.log(`${p.displayName} (${p.aclPermissions.join(', ')})\n  ${link}\n`);
  } catch (err) {
    console.error(err.message); process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
