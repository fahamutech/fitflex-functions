// scripts/uat/rewards-testers.mjs: the made-up Rewards people sign in with a made-up number and a test PIN.
// First what it refuses (nothing is opened), then the whole path on a throw-away fitflex_uat_* database, through the
// restricted account the Mac uses: migrate, set up, make the PIN, sign in through the real route, revoke, start over.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { backendEnv } from '../scripts/uat/uat-lib.mjs';
import { TESTERS, checkSettings, newPin, seedEnv } from '../scripts/uat/rewards-testers.mjs';
import { checkSettings as checkStaff, plannedStaff } from '../scripts/uat-staff.mjs';
import { UAT_ACCOUNT } from '../src/services/uat-sign-in-service.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tag = randomBytes(4).toString('hex');
const DB = `fitflex_uat_spec_rw_${tag}`;
const PASSWORD = randomBytes(12).toString('hex');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fitflex-uat-rewards-'));
const settings = (patch = {}) => ({
  UAT_DB_ROLE: DB, UAT_DB_PASSWORD: PASSWORD, FITFLEX_EXPECTED_DB: DB, JWT_SECRET: randomBytes(24).toString('hex'),
  UAT_REWARDS: 'true', UAT_REWARDS_CAMPAIGNS: 'true', UAT_LOYALTY_CODE_HMAC_KEYS: `uat1:${randomBytes(32).toString('hex')}`, ...patch,
});
const uat = settings();
const env = () => backendEnv({ uat, extra: { DB_POOL_IDLE_TIMEOUT_MS: '200' } });

test('refuses outside UAT, a non-UAT database, a wrong --expect-db, and a PIN before the session starts', () => {
  const run = (args, patch = {}) => checkSettings({ env: { ...env(), ...patch }, args });
  const db = `--expect-db=${DB}`;
  assert.equal(run(['list', db]).ok, true);
  assert.match(run(['nothing', db]).reason, /what to do/);
  assert.match(run(['list', db], { FITFLEX_ENV: '' }).reason, /FITFLEX_ENV/);
  assert.match(run(['list', db], { NODE_ENV: 'production' }).reason, /production/);
  assert.match(run(['list', db], { FITFLEX_USE_CI_DB: '1' }).reason, /FITFLEX_USE_CI_DB/);
  assert.match(run(['list', '--expect-db=fitflex'], { DATABASE_URL: 'postgresql://u@localhost/fitflex' }).reason, /not a UAT database/);
  assert.match(run(['list', '--expect-db=fitflex_uat_other']).reason, /--expect-db must be/);
  assert.match(run(['pins', db]).reason, /--session-starting/);
  assert.equal(run(['pins', db, '--session-starting']).ok, true);
  assert.match(run(['setup', db]).reason, /--dir/);
  assert.match(run(['setup', db, `--dir=${ROOT}`]).reason, /git repository|private folder/);
  assert.match(run(['setup', db, `--dir=${TMP}`], { LOYALTY: undefined }).reason, /missing LOYALTY/);
  assert.match(run(['tick', db], { LOYALTY_LIFECYCLE: undefined }).reason, /UAT_REWARDS_CAMPAIGNS/);
});

test('every tester has their own made-up number; the PIN is random and never an obvious one', () => {
  assert.equal(new Set(TESTERS.map(t => t.phone)).size, TESTERS.length);
  assert.equal(new Set(TESTERS.map(t => `${t.from}.${t.key}`)).size, TESTERS.length);
  for (const t of TESTERS) assert.match(t.phone, /^\+2557000000\d{2}$/);
  const offered = [1111, 1234, 4321, 0, 7]; // the first four are skipped
  assert.equal(newPin(() => offered.shift()), '0007');
  assert.match(newPin(), /^\d{4}$/);
});

test('the seeds get their own signing secret and only named settings', () => {
  const e = seedEnv({ ...env(), FIREBASE_SERVICE_ACCOUNT: 'x', AZAMPAY_CLIENT_ID: 'x' });
  assert.notEqual(e.JWT_SECRET, uat.JWT_SECRET);
  assert.equal(e.FITFLEX_ENV, undefined);
  assert.ok(!Object.keys(e).some(k => /^(FIREBASE|AZAMPAY|DATABASE_URL$)/.test(k)));
});

test('the FitFlex campaign reviewer gets portal links only when asked for by name', () => {
  assert.ok(!plannedStaff().some(p => p.role === 'rewards'));
  const s = checkStaff({ env: env(), args: ['accounts', `--expect-db=${DB}`, '--only=rewards', '--testers=t1'] });
  assert.deepEqual(s.staff.map(p => [p.id, p.aclPermissions]), [['uat_gd_rewards_t1', ['loyalty']]]);
  assert.match('uat_gd_rewards_t1', UAT_ACCOUNT);
});

// ── The whole path, on a database of its own ────────────────────────────────────────────────────────────────
let admin;
before(async () => {
  admin = new pg.Client({ connectionString: process.env.DATABASE_URL_CI });
  await admin.connect();
  await admin.query(`create role "${DB}" login password '${PASSWORD}'`);
  await admin.query(`create database "${DB}" owner "${DB}"`);
});
after(async () => {
  await admin.query(`drop database if exists "${DB}" with (force)`);
  await admin.query(`drop role if exists "${DB}"`);
  await admin.end();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const node = (args, input) => spawnSync(process.execPath, args, { cwd: ROOT, env: env(), encoding: 'utf8', input, timeout: 240_000, maxBuffer: 32 << 20 });
const testers = (...args) => node(['scripts/uat/rewards-testers.mjs', args[0], `--expect-db=${DB}`, ...args.slice(1)]);
const good = (r) => { assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`); return r.stdout; };
/** Signs in each number through the real route, in a process that runs as the UAT backend does; members also list their campaigns. */
const SIGN_IN = `
  const { pinLogin } = await import('./functions/pin-auth.mjs');
  const { loyaltyEnrolmentService } = await import('./src/bootstrap/services.mjs');
  const { numbers, pin } = JSON.parse((await import('node:fs')).readFileSync(0, 'utf8'));
  const out = {};
  for (const phone of numbers) {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
    await pinLogin.onRequest({ body: { phone, pin }, headers: {}, ip: '127.0.0.1' }, res);
    const user = res.body?.user;
    out[phone] = { status: res.statusCode, token: Boolean(res.body?.token), type: user?.userType, name: user?.displayName };
    if (user?.userType === 'member') out[phone].campaigns = (await loyaltyEnrolmentService.discover({ userId: user.id })).campaigns;
  }
  process.stdout.write('RESULT' + JSON.stringify(out));
  process.exit(0);`;
const signIn = (numbers, pin) => JSON.parse(good(node(['--input-type=module', '-e', SIGN_IN], JSON.stringify({ numbers, pin }))).split('RESULT')[1]);
const pinOf = out => /below: (\d{4})/.exec(out)?.[1];
const by = key => TESTERS.find(t => t.key === key).local;
const TYPE = { Mmiliki: 'gym_operator', Meneja: 'gym_staff', Mapokezi: 'gym_staff', Mfanyakazi: 'gym_staff' };

test('set up, PIN, sign in, revoke and start over, with the restricted UAT account', async (t) => {
  good(node(['scripts/migrate.mjs']));

  await t.test('nobody can sign in after setup, and running it again changes nothing', () => {
    const out = good(testers('setup', `--dir=${TMP}`));
    assert.match(out, new RegExp(`${TESTERS.length} made-up Rewards people have a number`));
    assert.equal(pinOf(out), undefined);
    assert.match(good(testers('setup', `--dir=${TMP}`)), /Already done/);
    assert.equal(signIn([by('ready')], '2580')[by('ready')].status, 401);
  });

  let pin;
  await t.test('with the test PIN every one of them opens the right account', () => {
    pin = pinOf(good(testers('pins', '--session-starting')));
    assert.match(pin, /^\d{4}$/);
    const r = signIn(TESTERS.map(x => x.local), pin);
    for (const x of TESTERS) {
      assert.deepEqual([r[x.local].status, r[x.local].token, r[x.local].type], [200, true, TYPE[x.role] ?? 'member'], `${x.no} ${x.key}: ${JSON.stringify(r[x.local])}`);
      assert.match(r[x.local].name, /^Demo /);
    }
    const reason = (key) => r[by(key)].campaigns.map(c => c.eligibility);
    assert.ok(reason('passNew').includes('eligible'), JSON.stringify(r[by('passNew')].campaigns));
    assert.ok(reason('fewVisits').includes('visits_required'), JSON.stringify(r[by('fewVisits')].campaigns));
    assert.deepEqual(r[by('fresh')].campaigns, [], 'Stone Town has no campaign until the manager makes one');
  });

  await t.test('the campaign processor can be run by hand', () => {
    assert.match(good(testers('tick')), /Campaigns started: 0/);
  });

  await t.test('revoke ends it; a fresh round moves the numbers to new people', () => {
    good(testers('revoke'));
    assert.equal(signIn([by('ready')], pin)[by('ready')].status, 401);
    assert.match(good(testers('list')), /\[no PIN\]/);
    good(testers('setup', `--dir=${TMP}`, '--again'));
    const again = pinOf(good(testers('pins', '--session-starting')));
    assert.equal(signIn([by('ready')], again)[by('ready')].token, true);
  });
});
