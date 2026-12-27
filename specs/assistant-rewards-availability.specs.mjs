// Flexi · Rewards availability, read-only (owner approval 2026-12-24 of docs/ai/flexi-rewards-availability-proposal.md).
// One yes/no fact is handed to the assistant at start-up. These tests hold the six isolation points of the proposal
// and the owner's six further checks: the switch can only take away, and nothing in the Rewards module changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../src/infra/knex-store.mjs';
import { RUNTIME_CONTROL_NAMES, readRuntimeControls, wireRuntimeProbes } from '../src/assistant/runtime-controls.mjs';
import { PRODUCT_REGISTER, REASONS as R, evaluateAvailability, confirmationOf } from '../src/assistant/product-availability.mjs';
import { loyaltyFlags } from '../src/shared/feature-flags.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const walk = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.mjs') ? [path.join(dir, e.name)] : []));
const SWITCHES = ['LOYALTY', 'LOYALTY_STAMPS', 'LOYALTY_REDEEM', 'LOYALTY_CAMPAIGNS', 'LOYALTY_LIFECYCLE'];
const saved = Object.fromEntries(SWITCHES.map(n => [n, process.env[n]]));
const restore = () => { for (const n of SWITCHES) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; } };
/** The probe exactly as src/bootstrap/services.mjs wires it. */
const asWired = () => loyaltyFlags().loyalty === true;
const wire = rewardsOn => wireRuntimeProbes({ rewardsOn });
const off = () => wire(() => false);
const ask = (permission, over = {}) => evaluateAvailability({ productKey: 'rewards', permission, environment: 'test', runtime: readRuntimeControls(), ...over });
/** A copy of the register in which Rewards has another classification or confirmation. The real register is frozen. */
const registerWith = patch => ({ ...PRODUCT_REGISTER, rewards: { ...PRODUCT_REGISTER.rewards, ...patch } });
const general = { servable: true, productKey: 'rewards', sensitivity: 'public', capability: 'explain' };

test.after(async () => { off(); restore(); await db.destroy(); });

test('isolation 1: no assistant file refers to Rewards code, and the start-up file is the only place the probe is made', () => {
  const files = walk('src/assistant');
  assert.ok(files.length > 20);
  for (const f of files) {
    const src = read(f);
    assert.doesNotMatch(src, /loyalty/i, `${f} refers to the Rewards module`);
    for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]/g)) assert.doesNotMatch(m[1], /(reward|stamp|redemption)/i, `${f} imports ${m[1]}`);
  }
  assert.doesNotMatch(read('functions/assistant-knowledge-admin.mjs'), /loyalty/i);
  const boot = read('src/bootstrap/services.mjs');
  assert.match(boot, /wireRuntimeProbes\(\{[^}]*rewardsOn: \(\) => loyaltyFlags\(\)\.loyalty === true[^}]*\}\)/, 'the probe reuses the existing Rewards switch function');
  assert.equal(boot.match(/rewardsOn: \(\) => loyaltyFlags/g).length, 1, 'wired once');
  assert.equal(boot.match(/wireRuntimeProbes\(/g).length, 1);
});

test('isolation 2: with no probe wired, Rewards is unavailable', () => {
  // A fresh import of the module state would be "not wired"; the default answer is the same function as this one.
  off();
  assert.ok(RUNTIME_CONTROL_NAMES.includes('REWARDS_PROGRAMME'));
  assert.equal(readRuntimeControls().REWARDS_PROGRAMME, false);
  for (const p of ['explain', 'direct', 'retrieve_personal', 'recommend', 'show']) assert.equal(ask(p).allowed, false, p);
  assert.deepEqual(ask('explain').reasons, [R.PRODUCT_NOT_LIVE]);
  // Even if the product were live, a switch nobody answered for is off.
  assert.deepEqual(ask('explain', { register: registerWith({ classification: 'LIVE' }) }).reasons, [R.RUNTIME_CONTROL_OFF]);
  // And a caller that hands in no value for the control at all is "unknown", which is also refused.
  assert.deepEqual(ask('explain', { register: registerWith({ classification: 'LIVE' }), runtime: {} }).reasons, [R.RUNTIME_CONTROL_UNKNOWN]);
});

test('isolation 3: false withholds an article; true with the product unconfirmed allows only a general explanation', () => {
  const live = registerWith({ classification: 'LIVE' });
  off();
  assert.equal(ask('explain', { register: live, knowledge: general }).allowed, false);
  wire(() => true);
  try {
    assert.equal(confirmationOf(live.rewards).status, 'unconfirmed');
    assert.deepEqual(ask('explain', { register: live, knowledge: general }), { allowed: true, classification: 'LIVE', reasons: [] });
    // A commercial article, and one that recommends, still wait for the business.
    assert.deepEqual(ask('explain', { register: live, knowledge: { ...general, sensitivity: 'commercial' } }).reasons, [R.BUSINESS_UNCONFIRMED]);
    assert.equal(ask('explain', { register: live, knowledge: { ...general, capability: 'recommend' } }).allowed, false);
    assert.equal(ask('recommend', { register: live }).allowed, false);
    assert.equal(ask('show', { register: live }).allowed, false);
    assert.equal(ask('initiate_action', { register: live, session: { sub: 'syn_member', userType: 'member' }, actionsOn: true }).allowed, false, 'no redemption or other action');
  } finally { off(); }
});

test('isolation 4: a probe that throws, or answers anything but true, leaves Rewards unavailable', () => {
  const live = registerWith({ classification: 'LIVE' });
  try {
    for (const probe of [() => { throw new Error('synthetic'); }, () => 'true', () => 1, () => null, () => undefined, () => ({}), async () => true]) {
      wire(probe);
      assert.equal(readRuntimeControls().REWARDS_PROGRAMME, false, String(probe));
      assert.equal(ask('explain', { register: live, knowledge: general }).allowed, false, String(probe));
    }
    // Something that is not a function is ignored: the last good probe stays.
    off(); wire('yes'); wire(true); wire(null);
    assert.equal(readRuntimeControls().REWARDS_PROGRAMME, false);
  } finally { off(); }
});

test('isolation 5: the Rewards guard is unchanged and its allow-list has not grown', () => {
  const guard = read('specs/loyalty-admin-enablement.specs.mjs');
  const ALLOWED = ['src/bootstrap/services.mjs', 'src/services/owner-staff-service.mjs', 'src/services/portal-user-service.mjs', 'src/shared/feature-flags.mjs'];
  assert.ok(guard.includes(`assert.deepEqual(callers.sort(), [${ALLOWED.map(f => `'${f}'`).join(', ')}]);`), 'the allow-list line is exactly as it was');
  assert.doesNotMatch(guard, /src\/assistant|assistant-knowledge/, 'no assistant file was added to the guard');
  // The same sweep the guard makes, made here: the callers are the same four files.
  const callers = [...walk('src'), ...walk('functions')].filter(f => !/loyalty/.test(path.basename(f)) && /loyalty/i.test(read(f)));
  assert.deepEqual(callers.sort(), ALLOWED);
});

test('isolation 6: the probe is read-only: it writes nothing, changes no switch and takes no gym or member', async () => {
  const tables = (await db.raw(`select table_name from information_schema.tables where table_schema = current_schema() and table_name ilike 'Loyalty%' order by 1`)).rows.map(r => r.table_name);
  assert.ok(tables.length > 3, 'the Rewards tables exist in the test database');
  const counts = async () => Object.fromEntries(await Promise.all(tables.map(async t => [t, Number((await db(t).count({ c: '*' }))[0].c)])));
  const audit = async () => Number((await db('AuditLog').count({ c: '*' }))[0].c);
  const [before, auditBefore, envBefore] = [await counts(), await audit(), JSON.stringify(SWITCHES.map(n => process.env[n]))];
  assert.equal(asWired.length, 0, 'the probe takes no argument: no gym, no member');
  try {
    for (const value of [undefined, 'false', 'true', 'TRUE', '1', 'yes']) {
      if (value === undefined) delete process.env.LOYALTY; else process.env.LOYALTY = value;
      wire(asWired);
      const answer = readRuntimeControls().REWARDS_PROGRAMME;
      assert.equal(typeof answer, 'boolean');
      assert.equal(answer, loyaltyFlags().loyalty === true, `follows the programme's own switch for ${value}`);
      for (let i = 0; i < 5; i += 1) readRuntimeControls();
    }
    // A sub-switch without the master switch is not "on".
    delete process.env.LOYALTY; process.env.LOYALTY_STAMPS = 'true'; process.env.LOYALTY_REDEEM = 'true';
    assert.equal(readRuntimeControls().REWARDS_PROGRAMME, false);
  } finally { restore(); off(); }
  assert.equal(JSON.stringify(SWITCHES.map(n => process.env[n])), envBefore, 'no switch was changed');
  assert.deepEqual(await counts(), before, 'no Rewards row was written');
  assert.equal(await audit(), auditBefore);
});

test('owner check 1: a master switch that is on cannot override the DISABLED classification', () => {
  wire(() => true);
  try {
    assert.equal(PRODUCT_REGISTER.rewards.classification, 'DISABLED');
    assert.equal(readRuntimeControls().REWARDS_PROGRAMME, true);
    for (const p of ['explain', 'direct', 'show', 'recommend', 'retrieve_personal']) assert.deepEqual(ask(p).reasons, [R.PRODUCT_NOT_LIVE], p);
    assert.deepEqual(ask('explain', { knowledge: general }).reasons, [R.PRODUCT_NOT_LIVE]);
    assert.deepEqual(ask('retrieve_personal', { session: { sub: 'syn_member', userType: 'member' }, eligibility: { allowed: true }, commercial: { available: true } }).reasons, [R.PRODUCT_NOT_LIVE]);
    for (const classification of ['PLANNED', 'UNKNOWN', 'RETIRED']) assert.equal(ask('explain', { register: registerWith({ classification }) }).allowed, false, classification);
  } finally { off(); }
});

test('owner check 2: a master switch that is on cannot stand in for commercial approval', () => {
  wire(() => true);
  try {
    const live = registerWith({ classification: 'LIVE' });
    assert.equal(confirmationOf(PRODUCT_REGISTER.rewards).status, 'unconfirmed', 'no approval is recorded for Rewards');
    assert.deepEqual(ask('explain', { register: live, knowledge: { ...general, sensitivity: 'commercial' } }).reasons, [R.BUSINESS_UNCONFIRMED]);
    for (const p of ['recommend', 'show']) assert.equal(ask(p, { register: live }).allowed, false, p);
    // A recorded refusal closes everything, switch or not.
    assert.deepEqual(ask('explain', { register: registerWith({ classification: 'LIVE', confirmation: { status: 'declined' } }) }).reasons, [R.BUSINESS_DECLINED]);
  } finally { off(); }
});

test('owner check 3: a general explanation is available only when every condition permits it', () => {
  const live = registerWith({ classification: 'LIVE' });
  const cases = [];
  for (const register of [live, PRODUCT_REGISTER]) for (const probe of [true, false, 'throws']) for (const environment of ['test', null]) for (const knowledge of [general, { ...general, servable: false }, { ...general, sensitivity: 'internal' }]) cases.push({ register, probe, environment, knowledge });
  try {
    let allowed = 0;
    for (const c of cases) {
      wire(c.probe === 'throws' ? () => { throw new Error('synthetic'); } : () => c.probe);
      const out = ask('explain', { register: c.register, environment: c.environment, knowledge: c.knowledge });
      const everything = c.register === live && c.probe === true && c.environment === 'test' && c.knowledge === general;
      assert.equal(out.allowed, everything, JSON.stringify({ live: c.register === live, probe: c.probe, environment: c.environment, knowledge: c.knowledge }));
      allowed += out.allowed ? 1 : 0;
    }
    assert.equal(cases.length, 36);
    assert.equal(allowed, 1, 'one combination out of 36, and it needs a classification the real register does not have');
  } finally { off(); }
});

test('owner check 4: a master switch that is on does not establish a gym\'s or a member\'s eligibility', () => {
  wire(() => true);
  try {
    const member = { sub: 'syn_member', userType: 'member' };
    // If Rewards were live, confirmed for personal answers, and checked per gym and per member:
    const open = registerWith({ classification: 'LIVE', eligibility: true, commercial: true, confirmation: { status: 'confirmed', confirmedBy: 'synthetic', confirmedAt: '2026-12-01T00:00:00Z', evidence: 'synthetic' } });
    assert.deepEqual([...ask('retrieve_personal', { register: open, session: member }).reasons].sort(), [R.COMMERCIALLY_UNAVAILABLE, R.ELIGIBILITY_NOT_CONFIRMED].sort(), 'nobody answered for the gym or the member');
    assert.deepEqual(ask('retrieve_personal', { register: open, session: member, commercial: { available: true }, eligibility: { allowed: false } }).reasons, [R.ELIGIBILITY_REFUSED]);
    assert.deepEqual(ask('retrieve_personal', { register: open, session: member, commercial: { available: false }, eligibility: { allowed: true } }).reasons, [R.COMMERCIALLY_UNAVAILABLE]);
    assert.deepEqual(ask('retrieve_personal', { register: open, session: null, commercial: { available: true }, eligibility: { allowed: true } }).reasons, [R.SIGN_IN_REQUIRED]);
    assert.deepEqual(ask('retrieve_personal', { register: open, session: { sub: 'syn_owner', userType: 'gym_owner' }, commercial: { available: true }, eligibility: { allowed: true } }).reasons, [R.ROLE_NOT_ALLOWED]);
    // The real entry, as shipped: personal answers are refused whatever is handed in.
    assert.equal(ask('retrieve_personal', { session: member, commercial: { available: true }, eligibility: { allowed: true } }).allowed, false);
  } finally { off(); }
});

test('owner check 5: a missing, false or failing probe is unavailable for every permission and every caller', () => {
  const live = registerWith({ classification: 'LIVE' });
  const sessions = [null, { sub: 'syn_member', userType: 'member' }, { sub: 'syn_admin', userType: 'admin' }];
  try {
    for (const probe of [() => false, () => { throw new Error('synthetic'); }, () => undefined]) {
      wire(probe);
      for (const register of [live, PRODUCT_REGISTER]) for (const session of sessions) for (const p of ['explain', 'direct', 'show', 'recommend', 'retrieve_personal', 'initiate_action']) {
        assert.equal(ask(p, { register, session, knowledge: p === 'explain' ? general : undefined, eligibility: { allowed: true }, commercial: { available: true }, actionsOn: true }).allowed, false);
      }
    }
  } finally { off(); }
});

test('owner check 6: existing Rewards behaviour is unchanged: no Rewards file, switch default or commercial setting was touched', () => {
  // The programme's own switches still default to off and still need the master switch.
  try {
    for (const n of SWITCHES) delete process.env[n];
    assert.ok(Object.values(loyaltyFlags()).every(v => v === false), 'everything off by default');
    process.env.LOYALTY_STAMPS = 'true';
    assert.equal(loyaltyFlags().stamps, false);
  } finally { restore(); }
  // The register entry for Rewards is as AI-2A left it.
  assert.deepEqual(PRODUCT_REGISTER.rewards, { classification: 'DISABLED', controls: ['REWARDS_PROGRAMME'], permissions: ['explain', 'direct', 'retrieve_personal'], personalRoles: ['member'] });
  assert.equal(PRODUCT_REGISTER.rewards.confirmation, undefined, 'Rewards is not confirmed by this change');
  // The assistant's own Rewards capability (AI-1) is still refused as unavailable; nothing here opens it.
  assert.match(read('src/assistant/capability-policy.mjs'), /'me\.rewards': \{[^}]*product: 'rewards'/);
});
