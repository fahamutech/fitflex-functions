#!/usr/bin/env node
// UAT only. Lets testers sign in as the made-up Rewards people on a phone: a made-up number for each, and one shared
// test PIN. Usually run through scripts/uat/uat.mjs (rewards-setup, rewards-pins, …). Guide: README-rewards-testers.md.
//
//   setup  --expect-db=<fitflex_uat_*> --dir=<private folder> [--again]   seed the demo (rewards-m6c-demo.mjs, rewards-m5b-demo.mjs)
//          next to whatever the database already holds, then give each person their number. No PIN is made. Running it
//          twice changes nothing; --again seeds a fresh set of people and moves the numbers to them.
//   pins   --expect-db=<…> --session-starting   one new random PIN for all of them, printed once; ends their older sessions
//   revoke --expect-db=<…>                      no PIN, sessions ended (use when testing ends)
//   list   --expect-db=<…>                      who they are and whether they can sign in now
//   tick   --expect-db=<…>                      run the campaign start/end processor once (nothing runs it on a schedule):
//                                               an approved campaign whose start date has come becomes active
//
// Safety: needs FITFLEX_ENV=uat and a fitflex_uat_* database, so the backend's own guard (uat-database-guard.mjs) also
// checks the connection, the account and that no production integration is set. The numbers are made up, UAT sends no
// SMS, and only people named "Demo …" are ever touched. The PIN is random, stored only as the usual hash, never written to a file.
import { spawnSync } from 'node:child_process';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REWARDS_UAT_FLAGS, insideRepository } from './uat-lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const COMMANDS = ['setup', 'pins', 'revoke', 'list', 'tick'];

/** Who can sign in, their number, and what each is for (shown to testers, so in simple Swahili). `from` is the seed that makes them. */
export const TESTERS = Object.freeze([
  ['01', 'm6c', 'ready', 'Mwanachama', 'Ana zawadi tayari: onyesha code ya zawadi'],
  ['02', 'm6c', 'juma', 'Mwanachama', 'Ana zawadi tayari: andika namba 6'],
  ['03', 'm6c', 'khadija', 'Mwanachama', 'Ana zawadi tayari: jaribu bila mtandao'],
  ['04', 'm6c', 'latifa', 'Mwanachama', 'Ana zawadi tayari: funga app katikati'],
  ['05', 'm6c', 'mussa', 'Mwanachama', 'Ana zawadi tayari: akiba'],
  ['06', 'm6c', 'lapsed', 'Mwanachama', 'Uanachama umeisha, zawadi bado ipo'],
  ['07', 'm6c', 'older', 'Mwanachama', 'Alishatumia zawadi yake'],
  ['08', 'm6c', 'fresh', 'Mwanachama', 'Stone Town: ajiunge na kampeni mpya'],
  ['11', 'm5b', 'passNew', 'Mwanachama wa Pass', 'Ajiunge kwa ziara zake za Pass'],
  ['12', 'm5b', 'passExpired', 'Mwanachama wa Pass', 'Pass imeisha, ziara zinatosha'],
  ['13', 'm5b', 'fewVisits', 'Mwanachama wa Pass', 'Ziara 1, kampeni inataka 3: hawezi kujiunga'],
  ['14', 'm5b', 'credits', 'Mwanachama wa Pass', 'Akijiunga anapata mihuri 2 kati ya 3'],
  ['15', 'm5b', 'creditsOff', 'Mwanachama wa Pass', 'Kama wa 14: akiba'],
  ['16', 'm5b', 'rejoin', 'Mwanachama wa Pass', 'Ameshajiunga: atoke, kisha arudi'],
  ['17', 'm5b', 'moved', 'Mwanachama', 'Alihama kutoka Pass, ana mihuri 2'],
  ['18', 'm5b', 'directM', 'Mwanachama', 'Anaona kampeni ya wanachama wa gym tu'],
  ['21', 'm6c', 'owner', 'Mmiliki', 'Zanzibar Fitness Centre na Stone Town Strength'],
  ['22', 'm5b', 'owner3', 'Mmiliki', 'Gym nne za kampeni za Pass: ascan wanachama wa 11 hadi 18'],
  ['23', 'm6c', 'manager', 'Meneja', 'Atengeneze kampeni mpya ya Stone Town'],
  ['24', 'm6c', 'staff', 'Mapokezi', 'Zanzibar Fitness Centre: athibitishe zawadi'],
  ['25', 'm6c', 'staff2', 'Mapokezi', 'Zanzibar Fitness Centre: mapokezi wa pili'],
  ['26', 'm6c', 'secondStaff', 'Mapokezi', 'Stone Town: ascan mwanachama wa 08'],
  ['27', 'm6c', 'ordinary', 'Mfanyakazi', 'Hana ruhusa ya zawadi: akataliwe'],
].map(([no, from, key, role, use]) => Object.freeze({ no, from, key, role, use, phone: `+2557000000${no}`, local: `07000000${no}` })));

const dbNameOf = (url) => { try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')); } catch { return ''; } };

/** Everything checked before anything is opened. → { ok: true, command, … } | { ok: false, reason } */
export function checkSettings({ env, args }) {
  const command = args[0];
  const opt = k => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  const no = reason => ({ ok: false, reason });
  if (!COMMANDS.includes(command)) return no(`First say what to do: ${COMMANDS.join(', ')}.`);
  if (env.FITFLEX_ENV !== 'uat') return no('FITFLEX_ENV must be "uat".');
  if (env.NODE_ENV === 'production') return no('NODE_ENV is production: refused.');
  if (env.FITFLEX_USE_CI_DB === '1') return no('FITFLEX_USE_CI_DB=1: this script uses DATABASE_URL only.');
  if (!env.DATABASE_URL) return no('DATABASE_URL is not set.');
  const dbName = dbNameOf(env.DATABASE_URL);
  if (!/^fitflex_uat_[a-z0-9_]+$/.test(dbName)) return no(`"${dbName}" is not a UAT database (fitflex_uat_*): refused.`);
  if (opt('expect-db') !== dbName) return no(`--expect-db must be "${dbName}", the database this would use.`);
  if (command === 'pins' && !args.includes('--session-starting')) return no('A test PIN is made only when a testing session is starting: add --session-starting.');
  if (command === 'setup' || command === 'tick') {
    const missing = [...REWARDS_UAT_FLAGS, 'LOYALTY_CODE_HMAC_KEYS'].filter(f => (f === 'LOYALTY_CODE_HMAC_KEYS' ? !env[f] : env[f] !== 'true'));
    if (missing.length) return no(`Rewards is not on for this UAT backend (missing ${missing.join(', ')}): set UAT_REWARDS=true in uat.env.`);
  }
  if (command === 'tick' && env.LOYALTY_LIFECYCLE !== 'true') return no('Campaign management is off: set UAT_REWARDS_CAMPAIGNS=true in uat.env.');
  let dir = null;
  if (command === 'setup') {
    dir = opt('dir') ? path.resolve(opt('dir')) : null;
    if (!dir || !fs.existsSync(dir)) return no('--dir=<an existing private folder> is required.');
    if (insideRepository(dir)) return no('--dir is inside a git repository: refused.');
  }
  return { ok: true, command, url: env.DATABASE_URL, dbName, dir, again: args.includes('--again') };
}

/**
 * The seeds' environment. They use the isolated-database switch, which the UAT guard refuses in the backend, so they
 * run as their own process. The sessions they write are signed with a secret thrown away here: they open nothing.
 */
export function seedEnv(env) {
  const keep = ['PATH', 'HOME', 'LANG', 'TZ', 'GYM_DIRECTORY', 'IDENTITY_V2', 'V2_PIN_LOGIN', 'VERIFICATION_EMAIL_PROVIDER', 'VERIFICATION_SMS_PROVIDER',
    'KYC_ENFORCEMENT', 'ZEBRA_BASE_URL', 'LOYALTY_CODE_HMAC_KEYS', ...REWARDS_UAT_FLAGS];
  return {
    ...Object.fromEntries(keep.filter(k => env[k] !== undefined).map(k => [k, env[k]])),
    NODE_ENV: 'development', FITFLEX_USE_CI_DB: '1', DATABASE_URL_CI: env.DATABASE_URL, JWT_SECRET: randomBytes(32).toString('hex'),
  };
}

/** Four random digits, never the first ones a stranger would try (1111, 1234, 4321). */
export function newPin(next = () => randomInt(0, 10_000)) {
  for (;;) {
    const pin = String(next()).padStart(4, '0');
    const steps = [1, 2, 3].map(i => Number(pin[i]) - Number(pin[i - 1]));
    if (!steps.every(s => s === steps[0] && Math.abs(s) <= 1)) return pin;
  }
}

const isDemo = u => /^Demo /.test(u?.displayName ?? '');

/** The seed's output file, when it is complete and its people are still in this database. */
async function seeded(db, file, dbName) {
  let out;
  try { out = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  if (out.partial || out.database !== dbName) return null;
  const ids = Object.values(out.sessions).map(s => s.user.id);
  const n = await db('User').whereIn('id', ids).count({ n: '*' }).first();
  return Number(n.n) === ids.length ? out : null;
}

function runSeed(script, args, dir) {
  // Run from the private folder, so no .env of a checkout is read.
  const r = spawnSync(process.execPath, [path.join(HERE, script), ...args], { cwd: dir, env: seedEnv(process.env), stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) throw new Error(`${script} stopped (exit ${r.status}).`);
}

/** The people who hold the tester numbers now: [{ …tester, personId, userId, displayName, pinHash }]. Stops if one is not made up. */
async function current(db) {
  const rows = await db('LoginIdentifier as l').join('Person as p', 'p.id', 'l.personId').join('User as u', 'u.personId', 'p.id')
    .where({ 'l.type': 'phone', 'l.status': 'active' }).whereIn('l.normalizedValue', TESTERS.map(t => t.phone))
    .select('l.normalizedValue as phone', 'p.id as personId', 'p.pinHash as pinHash', 'u.id as userId', 'u.displayName as displayName');
  const real = rows.filter(r => !isDemo(r));
  if (real.length) throw new Error(`${real.map(r => r.userId).join(', ')} holds a tester number but is not a made-up Demo person: nothing changed.`);
  return TESTERS.flatMap(t => rows.filter(r => r.phone === t.phone).map(r => ({ ...t, ...r })));
}

async function setup(db, s) {
  const before = await current(db);
  if (!s.again && before.length === TESTERS.length) { console.log(`Already done on ${s.dbName}: ${before.length} people have a number. For a fresh set of people add --again.`); return; }
  const files = { m6c: path.join(s.dir, 'm6c.json'), m5b: path.join(s.dir, 'm5b.json') };
  let m6c = s.again ? null : await seeded(db, files.m6c, s.dbName);
  let m5b = m6c && await seeded(db, files.m5b, s.dbName);
  if (!m6c) { runSeed('rewards-m6c-demo.mjs', [files.m6c], s.dir); m6c = await seeded(db, files.m6c, s.dbName); }
  if (!m5b) { runSeed('rewards-m5b-demo.mjs', [files.m6c, files.m5b], s.dir); m5b = await seeded(db, files.m5b, s.dbName); }
  if (!m6c || !m5b) throw new Error('the demo people could not be read back.');
  await db.transaction(async (trx) => {
    // A number belongs to one person: take it from an earlier round first.
    for (const old of before) {
      await trx('LoginIdentifier').where({ personId: old.personId, type: 'phone', normalizedValue: old.phone }).del();
      await trx('User').where({ id: old.userId }).update({ phone: null, updatedAt: new Date() });
      await trx('Person').where({ id: old.personId }).update({ pinHash: null, sessionsValidAfter: new Date(), updatedAt: new Date() });
    }
    for (const t of TESTERS) {
      const id = (t.from === 'm6c' ? m6c : m5b).sessions[t.key]?.user.id;
      const user = id && await trx('User').where({ id }).first('id', 'displayName', 'personId');
      if (!isDemo(user) || !user.personId) throw new Error(`${t.key} is not a made-up Demo person: nothing changed.`);
      await trx('User').where({ id }).update({ phone: t.local, updatedAt: new Date() });
      await trx('LoginIdentifier').insert({ id: `lid_${randomUUID().replace(/-/g, '').slice(0, 12)}`, personId: user.personId, type: 'phone',
        value: t.phone, normalizedValue: t.phone, verifiedAt: new Date(), provider: 'uat_demo', status: 'active' });
    }
  });
  console.log(`${TESTERS.length} made-up Rewards people have a number on ${s.dbName}. Nobody can sign in yet: make the test PIN when the session starts.`);
}

const line = t => `${t.local}  ${String(t.displayName).padEnd(22)} ${t.role.padEnd(20)} ${t.use}`;

async function main() {
  const s = checkSettings({ env: process.env, args: process.argv.slice(2) });
  if (!s.ok) { console.error(s.reason); process.exit(3); }
  // The backend's own database layer and PIN service: the same guard, the same hash, nothing copied here.
  const { db } = await import('../../src/infra/knex-store.mjs');
  const { pinAuthService, loyaltyLifecycleService } = await import('../../src/bootstrap/services.mjs');
  try {
    if (s.command === 'setup') return await setup(db, s);
    if (s.command === 'tick') {
      const r = await loyaltyLifecycleService.run();
      if (r.error) throw new Error(r.error);
      console.log(`Campaigns started: ${r.activated.length}, ended: ${r.closed.length}, could not start: ${r.notActivated.length}${r.notActivated.length ? ` (${r.notActivated.map(x => x.code).join(', ')})` : ''}.`);
      return undefined;
    }
    const people = await current(db);
    if (!people.length) throw new Error('No Rewards testers here yet: run setup first.');
    if (s.command === 'pins') {
      const pin = newPin();
      for (const p of people) { await pinAuthService.setPin(p.personId, pin); await pinAuthService.endSessions(p.personId); }
      console.log(`Test PIN for every number below: ${pin}\nIt is shown only now. In the FitFlex UAT app or on the UAT portal: number, then PIN. Five wrong tries pause that number for 15 minutes.\n`);
      for (const p of people) console.log(line(p));
    } else if (s.command === 'revoke') {
      for (const p of people) { await db('Person').where({ id: p.personId }).update({ pinHash: null, updatedAt: new Date() }); await pinAuthService.endSessions(p.personId); }
      console.log(`${people.length} people can no longer sign in; their sessions are ended (the backend notices within 30 seconds).`);
    } else {
      for (const p of people) console.log(`${line(p)}  ${p.pinHash ? '[PIN set]' : '[no PIN]'}`);
    }
    return undefined;
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { await main(); process.exit(0); } catch (err) { console.error(err.message); process.exit(1); }
}
