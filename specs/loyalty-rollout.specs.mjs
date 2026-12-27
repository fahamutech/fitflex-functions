// FitFlex Rewards · opening Rewards at every ready gym at once (scripts/loyalty-rollout.mjs, loyalty-rollout-service) and
// the hourly campaign job (off by default). Real Postgres store, isolated CI database only. docs/loyalty-rollout.md.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { parseArgs, run } from '../scripts/loyalty-rollout.mjs';
import { buildLoyaltyLifecycleJob, LIFECYCLE_RULE } from '../src/jobs/loyalty-lifecycle-job.mjs';
import { PROGRAMME_ACTIVATION_ID } from '../src/shared/loyalty-rules.mjs';

assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty rollout specs run only with FITFLEX_USE_CI_DB=1');

const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const made = { gyms: [], users: [], opened: [] };
const PRIVATE = 'Neema Personname';
const S = {};

async function gym(extra = {}) {
  const id = uid('gym_lro');
  await db('Gym').insert({ id, name: `Rollout Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000, ...extra });
  made.gyms.push(id);
  return id;
}
async function user(userType, extra = {}) {
  const id = uid('usr_lro');
  await db('User').insert({ id, userType, displayName: PRIVATE, email: `${id}@private-mail.invalid`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
/** Run the command as typed. → { code, text } */
async function cli(...args) {
  const cmd = parseArgs(args);
  assert.equal(cmd.error, undefined, cmd.error);
  const lines = [];
  const code = await run({ db, cmd, print: l => lines.push(l) });
  const text = lines.join('\n');
  assert.ok(!text.includes(PRIVATE) && !text.includes('private-mail'), 'no personal details are printed');
  return { code, text };
}
const row = gymId => db('LoyaltyGymEnablement').where({ gymId }).first();
const rowCount = async () => Number((await db('LoyaltyGymEnablement').count({ n: '*' }).first()).n);
const readyIn = text => Number(/Ready to open: (\d+)/.exec(text)[1]);
const common = (extra = {}) => { const o = { db: S.name, by: S.admin, reason: 'Open Rewards for testing', ...extra }; return Object.entries(o).map(([k, v]) => `--${k}=${v}`); };

before(async () => {
  S.name = (await db.raw('SELECT current_database() AS name')).rows[0].name;
  S.admin = await user('admin');
  S.scoped = await user('admin', { portalUser: true, aclPermissions: ['gyms'] });
  S.closedAccount = await user('admin', { accountStatus: 'suspended' });
  S.member = await user('member');
  S.a = await gym(); S.b = await gym();
  S.suspended = await gym({ commercialStatus: 'suspended', status: 'suspended' });
  S.onboarding = await gym({ commercialStatus: 'onboarding', status: 'pending_verification' });
  S.already = await gym(); S.offBefore = await gym();
});

after(async () => {
  const gyms = [...new Set([...made.gyms, ...made.opened])];
  // Test teardown only: LoyaltyEvent is append-only; bypassed in this isolated CI database.
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyEvent').whereIn('actorId', made.users).del();
    await trx('LoyaltyGymEnablement').whereIn('updatedBy', made.users).whereIn('gymId', gyms).del();
  });
  await db('AuditLog').whereIn('actor', made.users).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await db('User').whereIn('id', made.users).del();
  await db.destroy();
});

test('the options are strict: one action, everything it needs, nothing it does not know', () => {
  assert.deepEqual(parseArgs([]), { action: 'list' });
  const ok = ['--db=x', '--by=a', '--reason=because'];
  for (const bad of [['--open-all'], ['--open-all', ...ok], ['--open-all', '--expect=two', ...ok], ['--open=g', '--close=g', ...ok], ['--open=', ...ok], ['--close=g', '--with-pass', ...ok],
    ['--close=g', '--expect=1', ...ok], ['--start-date=2027-02-30', ...ok], ['--start-date=tomorrow', ...ok], ['--opn=g', ...ok], ['open-all'], ['--with-pass'], ['--open=g', '--open=h', ...ok], ['--open=g', '--db=x', '--by=a', '--reason=no']]) {
    assert.ok(parseArgs(bad).error, bad.join(' '));
  }
  assert.equal(parseArgs(['--start-date=2027-01-04', ...ok]).startAt.toISOString(), '2027-01-03T21:00:00.000Z', 'the day begins at 00:00 in Dar es Salaam');
});

test('the list puts every gym in its group and changes nothing', async () => {
  assert.equal((await cli(`--open=${S.already}`, ...common())).code, 0);
  assert.equal((await cli(`--open=${S.offBefore}`, ...common())).code, 0);
  assert.equal((await cli(`--close=${S.offBefore}`, ...common({ reason: 'Owner asked to wait' }))).code, 0);
  const before = await rowCount();
  const { code, text } = await cli();
  assert.equal(code, 0);
  assert.equal(await rowCount(), before);
  const part = (from, to) => text.slice(text.indexOf(from), to ? text.indexOf(to) : undefined);
  assert.ok(part('Rewards already on', 'Ready to open').includes(S.already));
  const ready = part('Ready to open', 'Turned off by an admin');
  assert.ok(ready.includes(S.a) && ready.includes(S.b));
  assert.ok(part('Turned off by an admin', 'Cannot be opened now').includes(S.offBefore));
  const no = part('Cannot be opened now');
  assert.match(no, new RegExp(`${S.suspended}.*\\(suspended\\)`));
  assert.match(no, new RegExp(`${S.onboarding}.*\\(not approved yet\\)`));
  assert.match(text, /Nothing was changed\./);
});

test('open-all refuses the wrong database, the wrong person and a count that is no longer true', async () => {
  const n = readyIn((await cli()).text);
  const before = await rowCount();
  for (const args of [[`--expect=${n}`, ...common({ db: 'another_db' })], [`--expect=${n + 1}`, ...common()], ...[S.scoped, S.closedAccount, S.member, 'nobody@nowhere.invalid'].map(by => [`--expect=${n}`, ...common({ by })])]) {
    const r = await cli('--open-all', ...args);
    assert.equal(r.code, 2, r.text);
    assert.match(r.text, /Nothing was changed\./);
  }
  assert.equal(await rowCount(), before);
});

test('open-all opens every ready gym with history and audit, and leaves the others exactly as they were', async () => {
  const keep = [await row(S.already), await row(S.offBefore)];
  const n = readyIn((await cli()).text);
  const r = await cli('--open-all', `--expect=${n}`, '--with-pass', ...common());
  made.opened.push(...[...r.text.matchAll(/^ {2}opened\s+(\S+)/gm)].map(m => m[1]));
  assert.equal(r.code, 0, r.text);
  assert.equal(made.opened.length, n);
  for (const id of [S.a, S.b]) {
    const e = await row(id);
    assert.deepEqual([e.enabled, e.stampsEnabled, [...e.allowedCategories].sort(), e.version, e.updatedBy], [true, true, ['direct', 'platform_pass'], 1, S.admin]);
    assert.equal(Number((await db('LoyaltyEvent').where({ entityType: 'enablement', entityId: id, toState: 'enabled' }).count({ n: '*' }).first()).n), 1);
    assert.equal(Number((await db('AuditLog').where({ target: id, action: 'loyalty.gym_enablement_changed' }).count({ n: '*' }).first()).n), 1);
  }
  assert.deepEqual([await row(S.already), await row(S.offBefore)], keep);
  assert.equal(await row(S.suspended), undefined);
  assert.equal(await row(S.onboarding), undefined);
  // Again: nothing is left to open, and nothing changes.
  assert.equal(readyIn((await cli()).text), 0);
  assert.equal((await cli('--open-all', '--expect=0', ...common())).code, 0);
  assert.equal((await row(S.a)).version, 1);
});

test('one gym can be closed and opened again by name; closing keeps its categories', async () => {
  assert.equal((await cli(`--close=${S.a}`, ...common({ reason: 'Stop at this gym' }))).code, 0);
  let e = await row(S.a);
  assert.deepEqual([e.enabled, [...e.allowedCategories].sort(), e.version], [false, ['direct', 'platform_pass'], 2]);
  assert.match((await cli(`--close=${S.a}`, ...common())).text, /already was/);
  assert.equal((await row(S.a)).version, 2);
  assert.equal((await cli(`--open=${S.a}`, '--with-pass', ...common())).code, 0);
  e = await row(S.a);
  assert.deepEqual([e.enabled, e.version], [true, 3]);
  assert.equal((await cli(`--open=${S.suspended}`, ...common())).code, 2);
  assert.equal((await cli('--open=gym_missing', ...common())).code, 2);
});

test('the official start day is recorded once it has come, never ahead of time', async () => {
  const day = d => new Date(Date.now() + 3 * 36e5 + d * 864e5).toISOString().slice(0, 10);
  const ahead = await cli(`--start-date=${day(2)}`, ...common({ reason: 'Cut-over day' }));
  assert.equal(ahead.code, 2);
  assert.match(ahead.text, /still ahead/);
  const r = await cli(`--start-date=${day(0)}`, ...common({ reason: 'Cut-over day' }));
  assert.equal(r.code, 0);
  assert.match(r.text, new RegExp(day(0)));
  const e = await db('LoyaltyEvent').where({ entityType: 'availability', entityId: PROGRAMME_ACTIVATION_ID, actorId: S.admin });
  assert.equal(e.length, 1);
  assert.equal(new Date(e[0].at).toISOString(), new Date(`${day(0)}T00:00:00+03:00`).toISOString());
});

test('the campaign job is registered, hourly, and does nothing until its own switch is on', async () => {
  const calls = [];
  const lifecycle = { run: async a => { calls.push(a); return { activated: ['c1'], closed: [] }; } };
  const env = {}; const lines = [];
  const job = buildLoyaltyLifecycleJob({ lifecycle, env, log: { log: l => lines.push(l) } });
  assert.equal(job.rule, LIFECYCLE_RULE);
  assert.deepEqual(await job.onJob(), { skipped: 'switched_off' });
  env.LOYALTY_LIFECYCLE_JOB = 'false';
  assert.deepEqual(await job.onJob(), { skipped: 'switched_off' });
  assert.equal(calls.length, 0);
  env.LOYALTY_LIFECYCLE_JOB = 'true';
  assert.deepEqual((await job.onJob()).activated, ['c1']);
  assert.equal(calls.length, 1);
  assert.match(lines[0], /activated=1 closed=0/);
  assert.deepEqual(await buildLoyaltyLifecycleJob({ lifecycle: { run: async () => ({ error: 'lifecycle_disabled', status: 409 }) }, env }).onJob(), { skipped: 'lifecycle_disabled' });
  const { loyaltyLifecycleJob } = await import('../functions/loyalty-jobs.mjs');
  assert.equal(loyaltyLifecycleJob.rule, LIFECYCLE_RULE);
  delete process.env.LOYALTY_LIFECYCLE_JOB;
  assert.deepEqual(await loyaltyLifecycleJob.onJob(), { skipped: 'switched_off' });
});
