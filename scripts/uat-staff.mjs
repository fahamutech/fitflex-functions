#!/usr/bin/env node
// UAT only. The made-up gym directory test staff and their one-time sign-in links (owner approvals 2026-12-16;
// docs/gym-directory/40-uat-environment-plan.md). Test tooling: nothing in the app imports this file.
//
//   node scripts/uat-staff.mjs accounts --expect-db=fitflex_uat_gymdir [--testers=t1,t2]
//   node scripts/uat-staff.mjs links    --expect-db=fitflex_uat_gymdir --portal=https://<mac>:4311 [--testers=t1] [--only=rep]
//   node scripts/uat-staff.mjs revoke   --expect-db=fitflex_uat_gymdir [--testers=t1] [--only=gyms] | --all
//   node scripts/uat-staff.mjs list     --expect-db=fitflex_uat_gymdir
//
//   accounts  create (or repair) the accounts; prints no link
//   links     one link per person: works ONCE, within 15 minutes, and revokes that person's unused older links;
//             the session it opens lasts at most 8 hours
//   revoke    revoke unused links and end every session of those people (the backend notices within 30 seconds);
//             --all: every uat_gd_* account in the database, testers included (use when testing ends)
//   list      the UAT staff accounts, with their unused links and last session cut-off
//
// Flexi knowledge testers (AI-3B.2): made only when named with --only=kb_tester, one per --testers tag:
//   node scripts/uat-staff.mjs accounts --expect-db=fitflex_uat_flexi --only=kb_tester --testers=t1,t2 [--scenarios=IU-01,IX-03]
//   node scripts/uat-staff.mjs links    --expect-db=fitflex_uat_flexi --only=kb_tester --testers=t1 --portal=https://<mac>:4311
// A knowledge tester (uat_kb_tester_t1) holds knowledge_test and nothing else. `accounts` also assigns the UAT
// scenarios to each tester: all 52 chat scenarios, or only those named with --scenarios. Its link opens the tester
// workspace (/assistant-tester/).
// Flexi session lead (AI-3B.3): --only=kb_lead makes uat_kb_lead, who sees usage figures and draft articles and may
// set the emergency stop. It cannot approve, publish or lift the stop.
// Partner relationships (P1): --only=pr_officer_a,pr_officer_b,pr_manager,pr_kyc makes uat_pr_officer_a (partner_relations) and
// the others. The gym directory and gyms accounts above do the rest of that journey.
//
// Roles: rep (directory), supervisor (directory_manage), gyms (gyms only). Without --testers, one account per role
// (uat_gd_rep …); with --testers=t1,t2, one per role and tester (uat_gd_rep_t1 …) so several people can test at once.
//
// Safety: needs FITFLEX_ENV=uat; refuses NODE_ENV=production, FITFLEX_USE_CI_DB=1, any database not named
// fitflex_uat_*, a wrong --expect-db and a Firebase Hosting portal address. Touches only uat_gd_*, uat_kb_* and uat_pr_* accounts; one of
// those ids holding an account that is not @example.test stops it before anything is written. Prints the links and
// writes no file: treat a link like a password until it is used or expires.
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import knexFactory from 'knex';
import { createUatSignInService, ROLE_PERMISSIONS, LINK_MINUTES, SESSION_HOURS, UAT_ACCOUNT, KB_TESTER_ROLE, KB_TESTER_PERMISSIONS, KB_LEAD_ROLE, KB_LEAD_PERMISSIONS, PR_PERMISSIONS } from '../src/services/uat-sign-in-service.mjs';
import { assignmentRows, TESTER_SCENARIO_IDS } from '../src/assistant/knowledge/knowledge-tester-service.mjs';

export const COMMANDS = ['accounts', 'links', 'revoke', 'list'];
const ROLE_NAMES = { rep: 'UAT Field Representative', supervisor: 'UAT Directory Supervisor', gyms: 'UAT Gyms Only', [KB_TESTER_ROLE]: 'UAT Flexi Knowledge Tester', [KB_LEAD_ROLE]: 'UAT Flexi Session Lead',
  pr_officer_a: 'UAT Officer A', pr_officer_b: 'UAT Officer B', pr_manager: 'UAT Relationship Manager', pr_kyc: 'UAT Verification Reviewer' };
const PERMISSIONS = { ...ROLE_PERMISSIONS, [KB_TESTER_ROLE]: KB_TESTER_PERMISSIONS, [KB_LEAD_ROLE]: KB_LEAD_PERMISSIONS, ...PR_PERMISSIONS };
const PREFIXES = ['uat\\_gd\\_%', 'uat\\_kb\\_%', 'uat\\_pr\\_%'];
const ownPrefix = role => role.startsWith('kb_') || role.startsWith('pr_');
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The accounts for these testers and roles (made-up names, reserved .test addresses). */
export function plannedStaff({ testers = [], roles = Object.keys(ROLE_PERMISSIONS) } = {}) {
  const tags = testers.length ? testers : [null];
  return tags.flatMap(tag => roles.map(role => ({
    role,
    id: `${ownPrefix(role) ? `uat_${role}` : `uat_gd_${role}`}${tag ? `_${tag}` : ''}`,
    displayName: `${ROLE_NAMES[role]}${tag ? ` (${tag.toUpperCase()})` : ''}`,
    email: `uat-${role.replaceAll('_', '-')}${tag ? `-${tag}` : ''}@example.test`,
    aclPermissions: [...PERMISSIONS[role]],
  })));
}

const dbNameOf = (url) => { try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')); } catch { return ''; } };

/** Everything checked before the database is opened. Returns { ok, ... } or { ok: false, reason }. */
export function checkSettings({ env, args }) {
  const command = args[0];
  const opt = k => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  const no = reason => ({ ok: false, reason });
  if (!COMMANDS.includes(command)) return no(`First say what to do: ${COMMANDS.join(', ')}.`);
  if (env.FITFLEX_ENV !== 'uat') return no('FITFLEX_ENV must be "uat".');
  if (env.NODE_ENV === 'production') return no('NODE_ENV is production: refused.');
  if (env.FITFLEX_USE_CI_DB === '1') return no('FITFLEX_USE_CI_DB=1: this script uses DATABASE_URL only.');
  const url = env.DATABASE_URL;
  if (!url) return no('DATABASE_URL is not set.');
  const dbName = dbNameOf(url);
  if (!/^fitflex_uat_[a-z0-9_]+$/.test(dbName)) return no(`"${dbName}" is not a UAT database (fitflex_uat_*): refused.`);
  if (opt('expect-db') !== dbName) return no(`--expect-db must be "${dbName}", the database this would use.`);
  const testers = opt('testers')?.split(',').map(s => s.trim().toLowerCase()).filter(Boolean) ?? [];
  const badTester = testers.find(t => !/^[a-z0-9]{1,12}$/.test(t));
  if (badTester) return no(`--testers: "${badTester}" must be 1–12 letters or digits.`);
  const roles = opt('only')?.split(',').map(s => s.trim()).filter(Boolean) ?? Object.keys(ROLE_PERMISSIONS);
  const unknown = roles.filter(r => !PERMISSIONS[r]);
  if (unknown.length) return no(`--only: unknown ${unknown.join(', ')} (use ${Object.keys(PERMISSIONS).join(', ')}).`);
  // A knowledge tester is one person: it is never made without saying who (--testers).
  if (roles.includes(KB_TESTER_ROLE) && !testers.length && command !== 'revoke') return no('--only=kb_tester needs --testers=<tag>[,<tag>]: one account per person.');
  const scenarios = opt('scenarios')?.split(',').map(x => x.trim()).filter(Boolean) ?? null;
  if (scenarios && !roles.includes(KB_TESTER_ROLE)) return no('--scenarios is only for --only=kb_tester.');
  const strange = (scenarios ?? []).filter(id => !TESTER_SCENARIO_IDS.includes(id));
  if (strange.length) return no(`--scenarios: unknown ${strange.join(', ')}.`);
  let portal = null;
  if (command === 'links') {
    try { portal = new URL(opt('portal') || ''); } catch { return no('--portal=<the UAT portal address> is required.'); }
    if (/\.(web\.app|firebaseapp\.com)$/i.test(portal.hostname)) return no('--portal is a Firebase Hosting address: links are for the UAT portal only.');
    if (portal.protocol !== 'https:' && !(portal.protocol === 'http:' && LOCAL.has(portal.hostname))) return no('--portal must be https (http only for localhost).');
  }
  const all = args.includes('--all');
  if (all && command !== 'revoke') return no('--all is only for revoke.');
  if (all && (opt('testers') || opt('only'))) return no('--all revokes every UAT staff account: leave out --testers and --only.');
  return { ok: true, command, url, dbName, all, portal: portal?.origin ?? null, staff: plannedStaff({ testers, roles }), scenarios };
}

/** The link a tester opens. The code is after "#": browsers never send that part to any server. */
export const linkFor = (portal, code) => `${portal}/uat-sign-in/#c=${code}`;
const isKbTester = id => /^uat_kb_tester(_|$)/.test(id);

async function main() {
  const s = checkSettings({ env: process.env, args: process.argv.slice(2) });
  if (!s.ok) { console.error(s.reason); process.exit(3); }
  const db = knexFactory({ client: 'pg', connection: s.url });
  const service = createUatSignInService({ db, signSession: () => { throw new Error('the script never signs sessions'); } });
  try {
    const [{ current }] = (await db.raw('select current_database() as current')).rows;
    if (current !== s.dbName) throw new Error(`connected to "${current}", expected "${s.dbName}": refused.`);
    const ids = s.staff.map(p => p.id);
    const existing = await db('User').whereIn('id', ids).select('id', 'email');
    const foreign = existing.filter(r => !String(r.email || '').endsWith('@example.test'));
    if (foreign.length) throw new Error(`${foreign.map(r => r.id).join(', ')} exists and is not a UAT account: nothing written.`);

    if (s.command === 'list') {
      const rows = await db('User').whereRaw('id LIKE ANY(?)', [PREFIXES]).orderBy('id').select('id', 'displayName', 'aclPermissions', 'accountStatus', 'sessionsValidAfter');
      const open = await db('VerificationCode').where({ purpose: 'uat_sign_in', outcome: 'sent' }).whereNull('consumedAt').where('expiresAt', '>', new Date())
        .groupBy('requestedBy').select('requestedBy').count({ n: '*' });
      for (const r of rows.filter(r => UAT_ACCOUNT.test(r.id))) {
        const n = open.find(o => o.requestedBy === r.id)?.n ?? 0;
        console.log(`${r.id.padEnd(24)} ${String(r.displayName).padEnd(32)} ${r.aclPermissions.join(',').padEnd(17)} ${r.accountStatus.padEnd(9)} unused links: ${n}  sessions valid after: ${r.sessionsValidAfter?.toISOString() ?? '-'}`);
      }
      return;
    }
    if (s.command === 'accounts' || s.command === 'links') {
      await db.transaction(async trx => {
        for (const p of s.staff) {
          const row = {
            userType: 'admin', displayName: p.displayName, email: p.email, portalUser: true, aclPermissions: p.aclPermissions,
            accountStatus: 'active', approvalStatus: 'approved', passwordChangeRequired: false, updatedAt: new Date(),
          };
          if (existing.some(r => r.id === p.id)) await trx('User').where({ id: p.id }).update(row);
          else await trx('User').insert({ id: p.id, ...row });
          // A knowledge tester gets the chat scenarios assigned (all, or those named). Assigning decides nothing.
          if (isKbTester(p.id) && s.command === 'accounts') await trx('AssistantReviewNote').insert(assignmentRows({ testerId: p.id, testerName: p.displayName, only: s.scenarios }));
        }
      });
      if (s.command === 'accounts') { console.log(`Accounts ready on ${s.dbName}: ${ids.join(', ')}. No links were made.`); return; }
      console.log(`One-time links on ${s.dbName}. Each works ONCE, within ${LINK_MINUTES} minutes; the session lasts at most ${SESSION_HOURS} hours.\nA newer link for the same person stops an unused older one. Send each link only to its tester.\n`);
      for (const p of s.staff) {
        const { code, expiresAt } = await service.issueLink(p.id);
        console.log(`${p.displayName} (${p.aclPermissions.join(', ')}), until ${expiresAt.toISOString()}\n  ${linkFor(s.portal, code)}\n`);
      }
      return;
    }
    // revoke (--all: every UAT staff account in the database)
    const targets = s.all
      ? (await db('User').whereRaw('id LIKE ANY(?)', [PREFIXES]).select('id')).map(r => ({ id: r.id })).filter(p => UAT_ACCOUNT.test(p.id))
      : s.staff.filter(p => existing.some(r => r.id === p.id));
    if (!targets.length) console.log('No UAT staff accounts to revoke.');
    for (const p of targets) {
      const links = await service.revokeLinks(p.id);
      await service.endSessions(p.id);
      console.log(`${p.id}: ${links} unused link(s) revoked, sessions ended (the backend notices within 30 seconds).`);
    }
  } catch (err) {
    console.error(err.message); process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
