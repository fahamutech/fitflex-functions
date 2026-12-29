// FitFlex Rewards · Rewards by itself at every approved partner gym (LOYALTY_AUTO_ENABLE, founder 2026-12-30).
// Real Postgres store and the real wiring, isolated CI database only. docs/loyalty-rollout.md §4.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty auto-enable specs run only with FITFLEX_USE_CI_DB=1');
const KEYS = ['LOYALTY', 'LOYALTY_AUTO_ENABLE', 'LOYALTY_PLATFORM_MEMBERS', 'LOYALTY_SPONSORED_MEMBERS', 'GYM_COMMERCE_GATE'];
const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
const env = (o = {}) => { for (const k of KEYS) delete process.env[k]; Object.assign(process.env, { LOYALTY: 'true', LOYALTY_AUTO_ENABLE: 'true', ...o }); };

await import('../src/bootstrap/init.mjs');
const { db } = await import('../src/infra/knex-store.mjs');
const { gyms } = await import('../src/bootstrap/collections.mjs');
const { loyaltyAutoEnableService: auto, loyaltyEnablementService: enablement, gymGate, opsService } = await import('../src/bootstrap/services.mjs');
const { createLoyaltyAutoEnableService, AUTO_ENABLE_ACTOR } = await import('../src/services/loyalty-auto-enable-service.mjs');
const { loyaltyFlags } = await import('../src/shared/feature-flags.mjs');

const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const made = []; made.users = [];
const ACTIVE = { commercialStatus: 'active', status: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', listingVisibility: 'published', ownerReviewRequired: false };
/** Straight into the database, as gyms from before the switch are: no hook sees it. */
async function gym(extra = {}) {
  const id = uid('gym_lae');
  await db('Gym').insert({ id, name: `Auto Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date(),
    commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 20000, ratePerMonth: 60000, ...ACTIVE, ...extra });
  made.push(id);
  return id;
}
const row = gymId => db('LoyaltyGymEnablement').where({ gymId }).first();
const events = gymId => db('LoyaltyEvent').where({ entityType: 'enablement', entityId: gymId });
const admin = { userId: uid('usr_lae') };

beforeEach(() => env());
after(async () => {
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  // Test teardown only: LoyaltyEvent is append-only; bypassed in this isolated CI database. The sweep opens every ready gym
  // it finds, so the rows it wrote for other specs' gyms are removed too.
  const all = [...new Set([...made, ...(await db('LoyaltyGymEnablement').where({ updatedBy: AUTO_ENABLE_ACTOR }).pluck('gymId'))])];
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyEvent').whereIn('gymId', all).whereIn('actorId', [AUTO_ENABLE_ACTOR, admin.userId]).del();
    await trx('LoyaltyGymEnablement').whereIn('gymId', all).whereIn('updatedBy', [AUTO_ENABLE_ACTOR, admin.userId]).del();
  });
  await db('AuditLog').whereIn('actor', [AUTO_ENABLE_ACTOR, admin.userId]).del();
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made).del();
  await db.destroy();
});

test('off by default: nothing is opened, by a write or by the run', async () => {
  for (const o of [{ LOYALTY_AUTO_ENABLE: 'false' }, { LOYALTY: 'false' }]) {
    env(o);
    const id = await gym();
    assert.equal((await auto.ensure(id)).code, 'switched_off');
    assert.equal((await auto.sweep()).skipped, 'flag_off');
    assert.equal(await row(id), undefined);
  }
});

test('backfill: existing partners are opened once, with history and audit, and no campaign is created', async () => {
  const a = await gym(); const b = await gym({ listingOrigin: 'legacy' });
  const campaigns = async () => Number((await db('LoyaltyCampaign').count({ n: '*' }).first()).n);
  const before = await campaigns();
  const r = await auto.sweep();
  assert.ok(r.succeeded >= 2); assert.equal(r.failed, 0);
  for (const id of [a, b]) {
    const e = await row(id);
    assert.equal(e.enabled, true); assert.equal(e.stampsEnabled, true); assert.equal(e.version, 1);
    assert.deepEqual(e.allowedCategories, ['direct']); assert.equal(e.updatedBy, AUTO_ENABLE_ACTOR);
    const [ev, ...more] = await events(id);
    assert.equal(more.length, 0); assert.equal(ev.actorRole, 'system'); assert.equal(ev.toState, 'enabled');
    assert.equal(Number((await db('AuditLog').where({ target: id, action: 'loyalty.gym_enablement_changed' }).count({ n: '*' }).first()).n), 1);
  }
  assert.equal(await campaigns(), before);
  assert.equal((await auto.sweep()).succeeded, 0, 'a second run changes nothing');
  assert.equal((await events(a)).length, 1);
});

test('gyms that are not approved partners are never opened', async () => {
  const cases = {
    directory: { commercialStatus: 'none', status: 'listed', ownershipStatus: 'unclaimed', listingOrigin: 'directory', listingVisibility: 'unlisted' },
    claimed_directory: { commercialStatus: 'none', status: 'listed', listingOrigin: 'directory', listingVisibility: 'unlisted' },
    onboarding: { commercialStatus: 'onboarding', status: 'pending_verification', listingVisibility: 'draft' },
    suspended: { commercialStatus: 'suspended', status: 'suspended', listingVisibility: 'unlisted' },
    closed: { operatingStatus: 'temporarily_closed' },
    no_owner: { ownershipStatus: 'unclaimed', ownerReviewRequired: true },
    kyc_missing: { listingOrigin: 'directory' },
  };
  const ids = {};
  for (const [k, v] of Object.entries(cases)) ids[k] = await gym(v);
  await auto.sweep();
  for (const [k, id] of Object.entries(ids)) {
    assert.equal(await row(id), undefined, k);
    assert.equal((await auto.ensure(id)).opened, false, k);
  }
  assert.equal((await auto.ensure(ids.kyc_missing)).code, 'kyc_required');
  assert.equal((await auto.ensure(ids.no_owner)).code, 'no_owner');
  assert.equal((await auto.ensure('gym_missing')).code, 'gym_not_found');
});

test('an admin decision stands: turned off stays off, and chosen settings are kept', async () => {
  const off = await gym(); const chosen = await gym();
  assert.ok(!(await enablement.put(off, { enabled: true, reason: 'Opened by hand' }, admin)).error);
  assert.ok(!(await enablement.put(off, { enabled: false, reason: 'Owner asked to wait' }, admin)).error);
  assert.ok(!(await enablement.put(chosen, { enabled: true, stampsEnabled: false, reason: 'Stamps later' }, admin)).error);
  env({ LOYALTY_PLATFORM_MEMBERS: 'true' });
  await auto.sweep();
  await gyms.persistUpdateByIdAsync(off, { commercialStatus: 'suspended', status: 'suspended', listingVisibility: 'unlisted' });
  await gyms.persistUpdateByIdAsync(off, { commercialStatus: 'active', status: 'active', listingVisibility: 'published' });
  assert.equal((await row(off)).enabled, false); assert.equal((await row(off)).version, 2);
  const c = await row(chosen);
  assert.equal(c.stampsEnabled, false); assert.deepEqual(c.allowedCategories, ['direct']); assert.equal(c.version, 1);
});

test('a gym is opened as soon as it is approved, by the ordinary gym write', async () => {
  const id = await gym({ commercialStatus: 'onboarding', status: 'pending_verification', listingVisibility: 'draft' });
  await gyms.persistUpdateByIdAsync(id, { name: 'Renamed Spec' });
  assert.equal(await row(id), undefined);
  // What partner-kyc-service writes when the owner is approved.
  await gyms.updateAsync(g => g.id === id, { commercialStatus: 'active', listingVisibility: 'published', status: 'active', commercialStatusReason: 'kyc_approved' });
  assert.equal((await row(id)).enabled, true);
});

test('a write that fails is not hidden, and a Rewards problem never fails the approval', async () => {
  const lines = [];
  const broken = createLoyaltyAutoEnableService({ db, gymGate, flags: loyaltyFlags, enabled: () => true, logger: { warn: l => lines.push(l), error: l => lines.push(l) },
    enablement: { put: async () => { throw new Error('boom'); } } });
  const id = await gym();
  assert.deepEqual(await broken.ensure(id), { opened: false, code: 'error' });
  const r = await broken.sweep();
  assert.ok(r.failed >= 1); assert.ok(lines.length >= 2);
  assert.equal((await auto.ensure(id)).opened, true, 'the next run opens it');
});

test('ten at once open the gym once', async () => {
  const id = await gym();
  const rs = await Promise.all(Array.from({ length: 10 }, () => auto.ensure(id)));
  assert.equal(rs.filter(r => r.opened).length, 1);
  assert.ok(rs.filter(r => !r.opened).every(r => r.code === 'already_decided'));
  assert.equal((await events(id)).length, 1);
});

test('FitFlex Pass visitors are allowed only while FitFlex allows them; sponsored members never by themselves', async () => {
  env({ LOYALTY_PLATFORM_MEMBERS: 'true', LOYALTY_SPONSORED_MEMBERS: 'true' });
  const id = await gym();
  await auto.ensure(id);
  assert.deepEqual((await row(id)).allowedCategories, ['direct', 'platform_pass']);
});

test('the campaign settings answer says where the gym stands, so the screens can explain it', async () => {
  const { loyaltyCampaignService } = await import('../src/bootstrap/services.mjs');
  const id = await gym({ commercialStatus: 'onboarding', status: 'pending_verification', listingVisibility: 'draft' });
  const owner = uid('usr_lae');
  await db('User').insert({ id: owner, userType: 'gym_operator', displayName: 'Spec Owner', gymIds: [id], gymId: id, accountStatus: 'active', updatedAt: new Date() });
  made.users.push(owner);
  const state = async () => { const r = await loyaltyCampaignService.settings({ gymId: id, actor: { id: owner, role: 'gym_operator', gymIds: [id] } }); assert.equal(r.error, undefined, JSON.stringify(r)); return r.settings.enablement.state; };
  assert.equal(await state(), 'opens_on_approval');
  env({ LOYALTY_AUTO_ENABLE: 'false' }); assert.equal(await state(), 'not_opened'); env();
  await gyms.persistUpdateByIdAsync(id, { commercialStatus: 'active', status: 'active', listingVisibility: 'published' });
  assert.equal(await state(), 'open');
  await enablement.put(id, { enabled: false, reason: 'Closed by FitFlex' }, admin);
  assert.equal(await state(), 'turned_off');
});

test('the hourly job is scheduled and runs the same sweep', async () => {
  const { loyaltyAutoEnableJob } = await import('../functions/loyalty-jobs.mjs');
  assert.equal(loyaltyAutoEnableJob.rule, '40 * * * *');
  assert.ok(opsService.jobNames().includes('loyalty-auto-enable'));
  // A slot (the hour) that already ran is not run again: forget the run of an earlier spec run in the same hour.
  await db('JobRun').where({ job: 'loyalty-auto-enable' }).del();
  const id = await gym();
  await loyaltyAutoEnableJob.onJob();
  assert.equal((await row(id)).enabled, true);
});
