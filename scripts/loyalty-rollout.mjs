#!/usr/bin/env node
// FitFlex Rewards: see which gyms can use Rewards, then open them all at once. docs/loyalty-rollout.md.
//
//   node scripts/loyalty-rollout.mjs                                          # list only: nothing is changed
//   node scripts/loyalty-rollout.mjs --open-all  --expect=<n> <common>        # open every gym in the "ready" group
//   node scripts/loyalty-rollout.mjs --open=<gymId>  <common>                 # open one gym
//   node scripts/loyalty-rollout.mjs --close=<gymId> <common>                 # close one gym
//   node scripts/loyalty-rollout.mjs --start-date=YYYY-MM-DD <common>         # record the official Rewards start day
//   <common> = --db=<name> --by=<admin email or id> --reason="why" [--with-pass]
//
// Safety:
//   - Without an action it only reads: the database session itself refuses writes.
//   - It asks for the database address without showing it, unless DATABASE_URL is already set for this command. It never
//     takes the address from a .env file.
//   - An action needs --db=<name> to match the connected database, an active FitFlex admin who may manage Rewards, and a
//     reason. --open-all also needs --expect=<n>, the number of ready gyms the list showed: if it changed, nothing runs.
//   - Prints gym names, ids and counts. Never a person's name, phone or email, and never the database address.
//   - Running an action on production needs the owner's go-ahead for that action.
// --with-pass also lets FitFlex Pass visits earn stamps; they earn only while the server's LOYALTY_PLATFORM_MEMBERS is on.
import { pathToFileURL } from 'node:url';

const VALUE = ['open', 'close', 'start-date', 'expect', 'db', 'by', 'reason'];
const ACTIONS = ['open-all', 'open', 'close', 'start-date'];

/** argv → { action, ... } | { error }. Unknown or repeated options are refused, so a typing slip never does something else. */
export function parseArgs(argv) {
  const o = {};
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(a);
    if (!m) return { error: `Unknown option: ${a}` };
    const [, key, value] = m;
    if (key in o) return { error: `--${key} is given twice` };
    if (VALUE.includes(key)) {
      if (!value?.trim()) return { error: `--${key} needs a value: --${key}=...` };
      o[key] = value.trim();
    } else if (['open-all', 'with-pass'].includes(key) && value === undefined) o[key] = true;
    else return { error: `Unknown option: ${a}` };
  }
  const actions = ACTIONS.filter(k => o[k]);
  if (actions.length > 1) return { error: 'Choose one action at a time.' };
  const action = actions[0] ?? 'list';
  if (action === 'list') {
    if (Object.keys(o).length) return { error: 'These options need an action (--open-all, --open=, --close= or --start-date=).' };
    return { action };
  }
  for (const k of ['db', 'by', 'reason']) if (!o[k]) return { error: `--${action} also needs --${k}=...` };
  if (o.reason.length < 3 || o.reason.length > 500) return { error: '--reason must be 3 to 500 characters.' };
  if (action === 'open-all' && !/^\d{1,6}$/.test(o.expect ?? '')) return { error: '--open-all needs --expect=<the number of ready gyms the list showed>.' };
  if (action !== 'open-all' && o.expect) return { error: '--expect is only for --open-all.' };
  if (o['with-pass'] && !['open-all', 'open'].includes(action)) return { error: '--with-pass is only for opening gyms.' };
  let startAt = null;
  if (action === 'start-date') {
    // The day begins at 00:00 in Dar es Salaam (UTC+3, no summer time).
    startAt = /^\d{4}-\d{2}-\d{2}$/.test(o['start-date']) ? new Date(`${o['start-date']}T00:00:00+03:00`) : null;
    if (!startAt || Number.isNaN(+startAt) || new Date(+startAt + 3 * 36e5).toISOString().slice(0, 10) !== o['start-date']) return { error: '--start-date must be a real day, YYYY-MM-DD.' };
  }
  return { action, gymId: o.open ?? o.close ?? null, expected: o.expect === undefined ? null : Number(o.expect), db: o.db, by: o.by, reason: o.reason,
    allowedCategories: o['with-pass'] ? ['direct', 'platform_pass'] : ['direct'], withPass: Boolean(o['with-pass']), startAt };
}

/** Ask for the database address on the terminal without showing it. */
async function askAddress() {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) return null;
  stderr.write('Paste the database address (it stays hidden), then press Enter: ');
  stdin.setRawMode(true);
  return new Promise((resolve) => {
    let text = '';
    const done = (value) => {
      stdin.off('data', read);
      stdin.setRawMode(false);
      stdin.pause();
      stderr.write('\n');
      resolve(value);
    };
    const read = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\u0003') return done(null); // Ctrl-C
        if (ch === '\r' || ch === '\n') return done(text);
        if (ch === '\u007f' || ch === '\b') text = text.slice(0, -1);
        else if (ch >= ' ') text += ch;
      }
      return undefined;
    };
    stdin.on('data', read);
  });
}

const WHY = {
  directory_only: 'directory listing only, not a partner', onboarding: 'not approved yet', suspended: 'suspended', permanently_closed: 'closed for good',
  temporarily_closed: 'closed for now', kyc_required: 'the owner is not verified yet', merged: 'merged into another gym', owner_review_required: 'has no owner',
  unavailable: 'not active', gym_not_found: 'not found',
};

/** Run one parsed command. `print` gets each line. → exit code. */
export async function run({ db, cmd, print = console.log }) {
  const [{ createGymCommerceGate }, { createLoyaltyEnablementService }, { createLoyaltyEnrolmentService }, { createLoyaltyRolloutService }] = await Promise.all([
    import('../src/services/gym-commerce-gate.mjs'), import('../src/services/loyalty-enablement-service.mjs'),
    import('../src/services/loyalty-enrolment-service.mjs'), import('../src/services/loyalty-rollout-service.mjs')]);
  // The same questions the server asks (src/bootstrap/services.mjs gymOwnerKycApproved), without starting the whole app.
  const gymGate = createGymCommerceGate({
    log: () => {},
    loadGym: async id => (await db('Gym').where({ id }).first()) ?? null,
    ownerKycApproved: async gym => Boolean(await db('PartnerKycCase as k').join('User as u', 'u.id', 'k.userId')
      .where({ 'k.partnerType': 'gym_owner', 'k.status': 'approved', 'u.userType': 'gym_operator' })
      .whereRaw('? = ANY(CASE WHEN cardinality(COALESCE(u."gymIds", ARRAY[]::text[])) > 0 THEN u."gymIds" ELSE ARRAY[u."gymId"] END)', [gym.id]).first('k.id')),
  });
  // Which categories may be written. Closing a gym keeps whatever it has on record, so nothing is held back then.
  const closing = cmd.action === 'close';
  const flags = () => ({ loyalty: true, platformMembers: closing || Boolean(cmd.withPass), sponsoredMembers: closing });
  const enablement = createLoyaltyEnablementService({ db, gymGate, flags });
  const rollout = createLoyaltyRolloutService({ db, gymGate, enablement });
  const database = (await db.raw('SELECT current_database() AS name')).rows[0].name;

  async function list() {
    const { gyms, counts } = await rollout.plan();
    const section = (title, group) => {
      const rows = gyms.filter(g => g.group === group);
      print(`\n${title}: ${rows.length}`);
      for (const g of rows) print(`  ${g.gymId}  ${g.name ?? '-'}${g.code ? `  (${WHY[g.code] ?? g.code})` : ''}`);
    };
    print(`Rewards at each gym, database "${database}"`);
    section('Rewards already on', 'open');
    section('Ready to open', 'ready');
    section('Turned off by an admin before (open by name only)', 'closed');
    section('Cannot be opened now', 'not_ready');
    return counts;
  }

  if (cmd.action === 'list') {
    const c = await list();
    print('\nNothing was changed.');
    if (c.ready) print(`To open the ${c.ready} ready gyms, once the owner says yes:\n  node scripts/loyalty-rollout.mjs --open-all --expect=${c.ready} --db=${database} --by=<admin email> --reason="..." [--with-pass]`);
    return 0;
  }
  if (cmd.db !== database) { print(`Stopped: the connected database is "${database}", not "${cmd.db}". Nothing was changed.`); return 2; }
  const admin = await db('User').where({ userType: 'admin', accountStatus: 'active' }).where(q => q.where({ id: cmd.by }).orWhereRaw('lower(email) = lower(?)', [cmd.by])).first('id', 'portalUser', 'aclPermissions');
  if (!admin || (admin.portalUser && !(admin.aclPermissions || []).includes('loyalty'))) { print('Stopped: --by must be an active FitFlex admin who may manage Rewards. Nothing was changed.'); return 2; }
  const actor = { id: admin.id, role: 'admin' };

  if (cmd.action === 'open-all') {
    const r = await rollout.openAll({ actor, allowedCategories: cmd.allowedCategories, reason: cmd.reason, expected: cmd.expected });
    if (r.error === 'count_changed') { print(`Stopped: ${r.ready} gyms are ready now, not ${cmd.expected}. Look at the list again. Nothing was changed.`); return 2; }
    for (const g of r.opened) print(`  opened      ${g.gymId}  ${g.name ?? '-'}`);
    for (const g of r.failed) print(`  NOT opened  ${g.gymId}  ${g.name ?? '-'}  (${WHY[g.code] ?? g.code ?? g.error})`);
    print(`\nRewards opened at ${r.opened.length} gyms${r.failed.length ? `, ${r.failed.length} not opened` : ''}.`);
    return r.failed.length ? 1 : 0;
  }
  if (cmd.action === 'open' || cmd.action === 'close') {
    const r = await rollout.setOne({ actor, gymId: cmd.gymId, enabled: cmd.action === 'open', allowedCategories: cmd.allowedCategories, reason: cmd.reason });
    if (r.error) { print(`Stopped: ${WHY[r.code] ?? r.code ?? r.error}. Nothing was changed.`); return 2; }
    print(`${r.gymId}  ${r.gymName ?? '-'}: Rewards ${r.enabled ? 'on' : 'off'}${r.unchanged ? ' (it already was)' : ''}.`);
    return 0;
  }
  const enrolment = createLoyaltyEnrolmentService({ db, gymGate, flags });
  const r = await enrolment.recordActivation({ actor, body: { activatedAt: cmd.startAt.toISOString(), reason: cmd.reason } });
  if (r.error) { print(`Stopped: ${r.fields?.some(f => f.code === 'in_future') ? 'the start day is still ahead; record it on that day or later' : r.error}. Nothing was changed.`); return 2; }
  print(`Official Rewards start recorded: ${new Date(+new Date(r.activation.at) + 3 * 36e5).toISOString().slice(0, 10)} (Dar es Salaam).`);
  return 0;
}

async function main() {
  const cmd = parseArgs(process.argv.slice(2));
  if (cmd.error) { console.error(cmd.error); return 2; }
  if (process.env.FITFLEX_USE_CI_DB !== '1' && !process.env.DATABASE_URL) {
    const address = (await askAddress())?.trim();
    if (!/^postgres(ql)?:\/\/\S+$/.test(address ?? '')) { console.error('That is not a Postgres address. Nothing was run.'); return 2; }
    process.env.DATABASE_URL = address;
  }
  if (cmd.action === 'list') process.env.PGOPTIONS = '-c default_transaction_read_only=on';
  process.env.DOTENV_CONFIG_QUIET = 'true';
  let db;
  try {
    ({ db } = await import('../src/infra/knex-store.mjs'));
    return await run({ db, cmd });
  } catch (err) {
    // The message is not printed: it could hold the database address.
    console.error(`Could not finish (${err?.code || err?.name || 'error'}). Run the list again to see what is on.`);
    return 1;
  } finally { await db?.destroy(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
