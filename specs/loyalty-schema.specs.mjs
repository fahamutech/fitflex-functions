// FitFlex Rewards (Loyalty) · M1 — what the DATABASE guarantees (migration 20270309090000-loyalty-foundation.cjs):
// append-only ledgers, status graphs, one live campaign per gym, one open enrolment and one committed reward per member,
// inventory that can never be overcommitted (also under concurrency), the review rules, and a rollback that refuses to
// drop data. Runs only against the isolated CI database. docs/loyalty-m1-foundation.md.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { markRedeemed } from './support/loyalty-redeemed-fixture.mjs';

const require = createRequire(import.meta.url);
const migration = require('../db/migrations/20270309090000-loyalty-foundation.cjs');
const m2migration = require('../db/migrations/20270317090000-loyalty-campaign-management.cjs');
const m3migration = require('../db/migrations/20270320090000-loyalty-enrolment-stamps.cjs');
const m4migration = require('../db/migrations/20270324090000-loyalty-reconciliation.cjs');
const m5b = require('../db/migrations/20270327090000-loyalty-visit-eligibility.cjs');
const m6a = require('../db/migrations/20270404090000-loyalty-redemption.cjs');
const m6b = require('../db/migrations/20270411090000-loyalty-redemption-cases.cjs');
const m6d = require('../db/migrations/20270418090000-loyalty-fulfilment-exceptions.cjs');
const m71a = require('../db/migrations/20270425090000-loyalty-campaign-pause-reasons.cjs');
const m71b = require('../db/migrations/20270426090000-loyalty-campaign-governance.cjs');
const m71d = require('../db/migrations/20270427090000-loyalty-campaign-handover-notices.cjs');
const m71e1 = require('../db/migrations/20270428090000-loyalty-campaign-enrolment-closure.cjs');
const m71e2 = require('../db/migrations/20270429090000-loyalty-campaign-termination.cjs');

assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty schema specs run only with FITFLEX_USE_CI_DB=1');

const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const DAY = 86_400_000;
const made = { users: [], gyms: [], campaigns: [] };
const bilingual = en => JSON.stringify({ en, sw: `[SW-PENDING] ${en}` });

async function user() {
  const id = uid('usr_ly');
  await db('User').insert({ id, userType: 'member', displayName: `Loyalty spec ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date() });
  made.users.push(id);
  return id;
}
async function gym() {
  const id = uid('gym_ly');
  await db('Gym').insert({ id, name: `Loyalty Spec Gym ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  return id;
}
async function campaign(gymId, { inventoryTotal = 3, q = db } = {}) {
  const id = uid('lcp');
  await q('LoyaltyCampaign').insert({ id, gymId, startsAt: new Date(Date.now() + DAY), endsAt: new Date(Date.now() + 60 * DAY), inventoryTotal, createdBy: 'spec_owner' });
  made.campaigns.push(id);
  return id;
}
async function terms(campaignId, version = 1) {
  const id = uid('lct');
  await db('LoyaltyCampaignTerms').insert({
    id, campaignId, version, name: bilingual('Visit 10'), description: bilingual('Collect stamps'), rewardName: bilingual('Smoothie'),
    rewardDescription: bilingual('One smoothie'), terms: bilingual('One per member'), qualifyingSources: ['gym_qr_by_member', 'member_qr_by_staff'],
    eligibleCategories: ['direct'], stampsRequired: 10, rewardValidityDays: 30, estimatedCostTzs: 5000, createdBy: 'spec_owner',
  });
  return id;
}
async function enrol(campaignId, termsId, userId, q = db) {
  const id = uid('len');
  await q('LoyaltyEnrolment').insert({ id, campaignId, termsId, userId, joinedAt: new Date(), consentVersion: 'loyalty-consent-draft-1' });
  return id;
}
async function reserve(campaignId, enrolmentId, userId, gymId, q = db) {
  const id = uid('lrw');
  await q('LoyaltyReward').insert({ id, campaignId, enrolmentId, userId, gymId });
  return id;
}
const committed = async id => (await db('LoyaltyCampaign').where({ id }).first('committedCount')).committedCount;
const rejects = (p, re) => assert.rejects(p, err => { assert.match(String(err.message), re); return true; });

/** A campaign with terms and N members enrolled (each with a reservation). */
async function world({ inventoryTotal = 3, members = 0 } = {}) {
  const g = await gym();
  const c = await campaign(g, { inventoryTotal });
  const t = await terms(c);
  const people = [];
  for (let i = 0; i < members; i += 1) {
    const u = await user();
    const e = await enrol(c, t, u);
    const r = await reserve(c, e, u, g);
    people.push({ u, e, r });
  }
  return { g, c, t, people };
}

async function teardown() {
  // Test teardown only: the append-only and no-delete guards are bypassed with session_replication_role, in this
  // isolated CI database (the partner-intelligence spec does the same).
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    const c = made.campaigns;
    await trx('LoyaltyRedemptionAttempt').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyStampDayClaim').whereIn('campaignId', c).del(); // M2: follows the stamp ledger
    for (const type of ['restore', 'reverse']) await trx('LoyaltyStampEntry').whereIn('campaignId', c).where({ entryType: type }).del();
    await trx('LoyaltyStampEntry').whereIn('campaignId', c).del();
    await trx('LoyaltyRewardReview').whereIn('rewardId', trx('LoyaltyReward').whereIn('campaignId', c).select('id')).del();
    for (const t of ['LoyaltyRedemptionCorrection', 'LoyaltyRedemption', 'LoyaltyRedemptionValidation', 'LoyaltyRedemptionCredential']) await trx(t).whereIn('rewardId', trx('LoyaltyReward').whereIn('campaignId', c).select('id')).del(); // M6a evidence
    await trx('LoyaltyReward').whereIn('campaignId', c).del();
    await trx('LoyaltyEnrolment').whereIn('campaignId', c).del();
    await trx('LoyaltyCampaignTerms').whereIn('campaignId', c).del();
    await trx('LoyaltyReconcileRun').whereIn('campaignId', c).del();
    await trx('LoyaltyEvent').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyGymEnablement').whereIn('gymId', made.gyms).del();
    await trx('LoyaltyCampaign').whereIn('id', c).del();
  });
  await db('Gym').whereIn('id', made.gyms).del();
  await db('User').whereIn('id', made.users).del();
}

before(async () => {
  for (const t of migration.TABLES) assert.ok(await db.schema.hasTable(t), `${t} exists (run migrations on the CI database)`);
});
after(async () => { await teardown(); await db.destroy(); });

// ── Migration ────────────────────────────────────────────────────────────────

const ROLLBACK = Symbol('rollback');
const inRollback = async (fn) => { try { await db.transaction(async (trx) => { await fn(trx); throw ROLLBACK; }); } catch (err) { if (err !== ROLLBACK) throw err; } };

test('migration: ten Loyalty tables; down drops them all when empty and up recreates them (inside a rolled-back transaction)', async () => {
  assert.equal(migration.TABLES.length, 10);
  await inRollback(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    for (const t of ['LoyaltyRedemptionCaseAction', 'LoyaltyRedemptionCaseNote', 'LoyaltyRedemptionCaseSubmission']) await trx(t).del(); // M6b's
    await trx('LoyaltyRedemptionCase').whereNotNull('appealOfCaseId').del();
    await trx('LoyaltyRedemptionCorrection').update({ caseId: null });
    await trx('LoyaltyRedemptionCase').del();
    await trx('LoyaltyFulfilmentException').del(); // M6d's
    for (const t of ['LoyaltyRedemptionCorrection', 'LoyaltyRedemption', 'LoyaltyRedemptionValidation', 'LoyaltyRedemptionCredential']) await trx(t).del(); // M6a's
    for (const t of m3migration.TABLES) { // children first (M3's, M2's, then M1's)
      if (t === 'LoyaltyStampEntry') for (const type of ['restore', 'reverse']) await trx(t).where({ entryType: type }).del();
      await trx(t).del();
    }
    for (const t of ['LoyaltyCampaignNoticeReceipt', 'LoyaltyCampaignNotice', 'LoyaltyCampaignHandover', 'LoyaltyInventoryWarning']) await trx(t).del(); // M7-1D's
    await trx.raw('SET LOCAL session_replication_role = origin');
    await m71e2.down(trx); // M7-1E-2 adds the termination table and notice kinds
    await m71e1.down(trx); // M7-1E-1 extends the campaign, terms, attempt and notice tables
    await m71d.down(trx); // M7-1D builds on the campaign and terms tables
    await m71b.down(trx); // M7-1B rewrites M2's terms guard
    await m71a.down(trx); // M7-1A builds on M2's campaign table
    await m6d.down(trx); // M6d builds on M6a
    await m6b.down(trx); // M6b builds on M6a
    await m6a.down(trx); // M6a builds on the rest
    await m5b.down(trx); // M5B builds on the rest
    await m4migration.down(trx); // M4, M3 and M2 build on these tables, so they come off first
    await m3migration.down(trx);
    await m2migration.down(trx);
    await migration.down(trx);
    for (const t of migration.TABLES) assert.equal(await trx.schema.hasTable(t), false, `${t} dropped`);
    const fns = await trx.raw(`SELECT proname FROM pg_proc WHERE proname LIKE 'loyalty%'`);
    assert.deepEqual(fns.rows, [], 'trigger functions dropped');
    await migration.up(trx);
    await m2migration.up(trx);
    await m3migration.up(trx);
    await m4migration.up(trx);
    await m5b.up(trx);
    await m6a.up(trx);
    await m6b.up(trx);
    await m6d.up(trx);
    await m71a.up(trx);
    await m71b.up(trx);
    await m71d.up(trx);
    await m71e1.up(trx);
    await m71e2.up(trx);
    for (const t of m3migration.TABLES) assert.equal(await trx.schema.hasTable(t), true, `${t} recreated`);
  });
  for (const t of migration.TABLES) assert.ok(await db.schema.hasTable(t), `${t} still there after the rollback`);
});

test('migration: down refuses (fails closed) while any Loyalty table holds a row', async () => {
  const g = await gym();
  await inRollback(async (trx) => {
    await trx('LoyaltyGymEnablement').insert({ gymId: g, enabled: false, updatedBy: 'spec_admin', reason: 'spec row' });
    await rejects(migration.down(trx), /loyalty-foundation down fails closed/);
  });
});

// ── Append-only history ──────────────────────────────────────────────────────

test('append-only: stamp entries, redemption attempts and events refuse UPDATE and DELETE', async () => {
  const { g, c, t, people: [p] } = await world({ members: 1 });
  const s = uid('lse');
  await db('LoyaltyStampEntry').insert({ id: s, enrolmentId: p.e, campaignId: c, userId: p.u, gymId: g, termsId: t, entryType: 'earn', delta: 1,
    checkinId: uid('chk'), businessDate: '2027-01-10', category: 'direct', checkinStatusSeen: 'valid', actorId: 'system', idempotencyKey: uid('k'), occurredAt: new Date() });
  await rejects(db('LoyaltyStampEntry').where({ id: s }).update({ delta: 5 }), /append-only/);
  await rejects(db('LoyaltyStampEntry').where({ id: s }).del(), /append-only/);
  const a = uid('lra');
  await db('LoyaltyRedemptionAttempt').insert({ id: a, rewardId: p.r, gymId: g, staffId: 'spec_staff', outcome: 'not_issued' });
  await rejects(db('LoyaltyRedemptionAttempt').where({ id: a }).update({ outcome: 'redeemed' }), /append-only/);
  await rejects(db('LoyaltyRedemptionAttempt').where({ id: a }).del(), /append-only/);
  const ev = uid('lev');
  await db('LoyaltyEvent').insert({ id: ev, entityType: 'campaign', entityId: c, gymId: g, campaignId: c, fromState: null, toState: 'draft', actorId: 'spec_owner', actorRole: 'owner' });
  await rejects(db('LoyaltyEvent').where({ id: ev }).update({ toState: 'active' }), /append-only/);
  await rejects(db('LoyaltyEvent').where({ id: ev }).del(), /append-only/);
  await rejects(db.raw('TRUNCATE "LoyaltyEvent"'), /append-only|cannot truncate/);
});

test('append-only: the only allowed change is anonymising userId on a stamp entry (account deletion)', async () => {
  const { g, c, t, people: [p] } = await world({ members: 1 });
  const s = uid('lse');
  await db('LoyaltyStampEntry').insert({ id: s, enrolmentId: p.e, campaignId: c, userId: p.u, gymId: g, termsId: t, entryType: 'earn', delta: 1,
    checkinId: uid('chk'), businessDate: '2027-01-11', category: 'direct', actorId: 'system', idempotencyKey: uid('k'), occurredAt: new Date() });
  await rejects(db('LoyaltyStampEntry').where({ id: s }).update({ userId: null, delta: 2 }), /append-only|delta/);
  await db('LoyaltyStampEntry').where({ id: s }).update({ userId: null });
  assert.equal((await db('LoyaltyStampEntry').where({ id: s }).first()).userId, null);
});

test('stamp ledger: one earn per check-in per campaign, a stamp is reversed once and restored once', async () => {
  const { g, c, t, people: [p] } = await world({ members: 1 });
  const base = { enrolmentId: p.e, campaignId: c, userId: p.u, gymId: g, termsId: t, actorId: 'system', occurredAt: new Date() };
  const chk = uid('chk');
  const earn = uid('lse');
  await db('LoyaltyStampEntry').insert({ ...base, id: earn, entryType: 'earn', delta: 1, checkinId: chk, businessDate: '2027-01-12', category: 'direct', idempotencyKey: uid('k') });
  await rejects(db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'earn', delta: 1, checkinId: chk, businessDate: '2027-01-12', category: 'direct', idempotencyKey: uid('k') }), /earn_once/);
  const rev = uid('lse');
  await db('LoyaltyStampEntry').insert({ ...base, id: rev, entryType: 'reverse', delta: -1, checkinId: chk, reversesEntryId: earn, reason: 'visit voided', idempotencyKey: uid('k') });
  await rejects(db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'reverse', delta: -1, checkinId: chk, reversesEntryId: earn, reason: 'again', idempotencyKey: uid('k') }), /reverse_once/);
  const res = uid('lse');
  await db('LoyaltyStampEntry').insert({ ...base, id: res, entryType: 'restore', delta: 1, checkinId: chk, restoresEntryId: rev, reason: 'visit reinstated', idempotencyKey: uid('k') });
  await rejects(db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'restore', delta: 1, checkinId: chk, restoresEntryId: rev, reason: 'again', idempotencyKey: uid('k') }), /restore_once/);
  // The same idempotency key is one entry.
  const key = uid('k');
  await db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'adjust', delta: 1, reason: 'admin correction', actorId: 'spec_admin', idempotencyKey: key });
  await rejects(db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'adjust', delta: 1, reason: 'admin correction', actorId: 'spec_admin', idempotencyKey: key }), /idempotencykey|unique/i);
  // Shape checks: an earn needs its check-in, a reverse its target, an adjust a person and a reason; deltas are signed.
  await rejects(db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'earn', delta: 1, idempotencyKey: uid('k') }), /earn_check/);
  await rejects(db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'earn', delta: 2, checkinId: uid('chk'), businessDate: '2027-01-13', category: 'direct', idempotencyKey: uid('k') }), /delta_check/);
  await rejects(db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'reverse', delta: -1, reason: 'no target', idempotencyKey: uid('k') }), /reverse_check/);
  await rejects(db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'adjust', delta: 1, reason: 'by system', idempotencyKey: uid('k') }), /adjust_actor_check/);
  await rejects(db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'adjust', delta: 1, actorId: 'spec_admin', idempotencyKey: uid('k') }), /reason_check/);
  await rejects(db('LoyaltyStampEntry').insert({ ...base, id: uid('lse'), entryType: 'earn', delta: 1, checkinId: uid('chk'), businessDate: '2027-01-14', category: 'trainer_pass', idempotencyKey: uid('k') }), /category_check/);
  const sum = await db('LoyaltyStampEntry').where({ enrolmentId: p.e }).sum({ n: 'delta' }).first();
  assert.equal(Number(sum.n), 2, 'earn − reverse + restore + adjust');
});

// ── Campaigns ────────────────────────────────────────────────────────────────

test('campaigns: one live campaign per gym; a draft or a finished campaign does not block another', async () => {
  const g = await gym();
  const a = await campaign(g);
  const b = await campaign(g); // two drafts are fine
  await db('LoyaltyCampaign').where({ id: a }).update({ status: 'pending_approval' });
  await rejects(db('LoyaltyCampaign').where({ id: b }).update({ status: 'pending_approval' }), /one_live_per_gym/);
  await db('LoyaltyCampaign').where({ id: a }).update({ status: 'cancelled', endReason: 'spec' });
  await db('LoyaltyCampaign').where({ id: b }).update({ status: 'pending_approval' });
});

test('campaigns: under concurrency only one of two submissions for the same gym goes live', async () => {
  const g = await gym();
  const a = await campaign(g);
  const b = await campaign(g);
  const submit = id => db.transaction(async (trx) => {
    await trx('LoyaltyCampaign').where({ id }).update({ status: 'pending_approval' });
    await new Promise(r => setTimeout(r, 50));
  });
  const out = await Promise.allSettled([submit(a), submit(b)]);
  assert.equal(out.filter(o => o.status === 'fulfilled').length, 1);
  assert.match(String(out.find(o => o.status === 'rejected').reason.message), /one_live_per_gym/);
  assert.equal(Number((await db('LoyaltyCampaign').where({ gymId: g }).whereIn('status', ['pending_approval']).count({ n: '*' }).first()).n), 1);
});

test('campaigns: new rows start as draft; invalid moves are refused; pause needs a holder and resume clears it', async () => {
  const g = await gym();
  await rejects(db('LoyaltyCampaign').insert({ id: uid('lcp'), gymId: g, status: 'active', startsAt: new Date(), endsAt: new Date(Date.now() + DAY), inventoryTotal: 5, createdBy: 'x' }), /first status/);
  const c = await campaign(g);
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ status: 'active' }), /draft → active is not allowed/);
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ status: 'scheduled' }), /draft → scheduled is not allowed/);
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'pending_approval' });
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'scheduled' });
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'active' });
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ status: 'paused' }), /hold_(kind_)?paused_check/);
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'paused', holdBy: 'admin', holdReason: 'suspended for review' });
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ status: 'active' }), /hold_paused_check/);
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'active', holdBy: null });
  // M2 (D-R19): a campaign that ran ends through closing and is finalised only on a covering reconciliation run.
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ status: 'completed' }), /is not allowed/);
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'closing', endReason: 'ended', attendanceCutoffAt: new Date() });
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ status: 'completed' }), /finalisation needs/);
  for (const to of ['active', 'paused', 'draft']) {
    await rejects(db('LoyaltyCampaign').where({ id: c }).update({ status: to, holdBy: to === 'paused' ? 'owner' : null }), /is not allowed/);
  }
  await rejects(db('LoyaltyCampaign').insert({ id: uid('lcp'), gymId: g, startsAt: new Date(Date.now() + DAY), endsAt: new Date(), inventoryTotal: 5, createdBy: 'x' }), /window_check/);
  await rejects(db('LoyaltyCampaign').insert({ id: uid('lcp'), gymId: g, startsAt: new Date(), endsAt: new Date(Date.now() + DAY), inventoryTotal: 5, createdBy: 'x', fundedBy: 'fitflex' }), /funded_check/);
});

test('terms: frozen once submitted; one open and one approved version per campaign; only a draft can be deleted', async () => {
  const g = await gym();
  const c = await campaign(g);
  const t1 = await terms(c, 1);
  await rejects(terms(c, 2), /one_open/);
  await db('LoyaltyCampaignTerms').where({ id: t1 }).update({ stampsRequired: 8 }); // a draft may change
  await db('LoyaltyCampaignTerms').where({ id: t1 }).update({ status: 'pending_approval', submittedAt: new Date() });
  await rejects(db('LoyaltyCampaignTerms').where({ id: t1 }).update({ stampsRequired: 12 }), /cannot be edited/);
  await rejects(db('LoyaltyCampaignTerms').where({ id: t1 }).update({ status: 'approved' }), /decided_check/);
  await db('LoyaltyCampaignTerms').where({ id: t1 }).update({ status: 'approved', decidedBy: 'spec_admin', decidedAt: new Date(), decisionReason: 'ok' });
  await rejects(db('LoyaltyCampaignTerms').where({ id: t1 }).del(), /only a draft can be deleted/);
  await rejects(db('LoyaltyCampaignTerms').where({ id: t1 }).update({ status: 'draft' }), /is not allowed/);
  const t2 = await terms(c, 2);
  await db('LoyaltyCampaignTerms').where({ id: t2 }).update({ status: 'pending_approval', submittedAt: new Date() });
  await rejects(db('LoyaltyCampaignTerms').where({ id: t2 }).update({ status: 'approved', decidedBy: 'a', decidedAt: new Date() }), /one_approved/);
  await db('LoyaltyCampaignTerms').where({ id: t1 }).update({ status: 'superseded' });
  await db('LoyaltyCampaignTerms').where({ id: t2 }).update({ status: 'approved', decidedBy: 'a', decidedAt: new Date() });
  // Content limits hold in the database too.
  const bad = { campaignId: (await campaign(g)), version: 1, name: bilingual('x'), description: bilingual('x'), rewardName: bilingual('x'), rewardDescription: bilingual('x'), terms: bilingual('x'), qualifyingSources: ['gym_qr_by_member'], stampsRequired: 10, rewardValidityDays: 30, estimatedCostTzs: 0, createdBy: 'x' };
  await rejects(db('LoyaltyCampaignTerms').insert({ ...bad, id: uid('lct'), eligibleCategories: ['trainer'] }), /no_trainer|categories_check/);
  await rejects(db('LoyaltyCampaignTerms').insert({ ...bad, id: uid('lct'), eligibleCategories: ['direct'], rewardType: 'cash' }), /type_check/);
  await rejects(db('LoyaltyCampaignTerms').insert({ ...bad, id: uid('lct'), eligibleCategories: ['direct'], qualifyingSources: ['admin_backfill'] }), /sources_check/);
  await rejects(db('LoyaltyCampaignTerms').insert({ ...bad, id: uid('lct'), eligibleCategories: ['direct'], maxStampsPerDay: 2 }), /daily_check/);
  await rejects(db('LoyaltyCampaignTerms').insert({ ...bad, id: uid('lct'), eligibleCategories: ['direct'], stampsRequired: 1 }), /stamps_check/);
});

// ── Enrolments ───────────────────────────────────────────────────────────────

test('enrolments: one open period per member per campaign; leaving ends it and rejoining is a new period (history kept)', async () => {
  const { c, t } = await world();
  const u = await user();
  const e1 = await enrol(c, t, u);
  await rejects(enrol(c, t, u), /one_open/);
  await rejects(db('LoyaltyEnrolment').where({ id: e1 }).update({ status: 'left' }), /ended_check/);
  await db('LoyaltyEnrolment').where({ id: e1 }).update({ status: 'left', endedAt: new Date(), endReason: 'member_left' });
  await rejects(db('LoyaltyEnrolment').where({ id: e1 }).update({ status: 'active', endedAt: null }), /left → active is not allowed/);
  const e2 = await enrol(c, t, u);
  assert.notEqual(e1, e2);
  assert.deepEqual((await db('LoyaltyEnrolment').where({ campaignId: c, userId: u }).orderBy('joinedAt')).map(r => r.status), ['left', 'active']);
});

test('enrolments: under concurrency a member is enrolled once', async () => {
  const { c, t } = await world();
  const u = await user();
  const out = await Promise.allSettled([1, 2].map(() => db.transaction(async (trx) => { await enrol(c, t, u, trx); await new Promise(r => setTimeout(r, 50)); })));
  assert.equal(out.filter(o => o.status === 'fulfilled').length, 1);
  assert.equal(Number((await db('LoyaltyEnrolment').where({ campaignId: c, userId: u, status: 'active' }).count({ n: '*' }).first()).n), 1);
});

// ── Inventory ────────────────────────────────────────────────────────────────

test('inventory: each reservation is counted; capacity full refuses the next; a release frees a place; redeemed never does', async () => {
  const { g, c, t, people } = await world({ inventoryTotal: 2, members: 2 });
  assert.equal(await committed(c), 2);
  const u3 = await user();
  const e3 = await enrol(c, t, u3);
  await rejects(reserve(c, e3, u3, g), /committed_check/);
  assert.equal(await committed(c), 2);
  // Member 1 leaves: the reservation is released and the place comes back.
  await db('LoyaltyReward').where({ id: people[0].r }).update({ status: 'released', releasedAt: new Date(), releaseReason: 'member_left' });
  assert.equal(await committed(c), 1);
  await reserve(c, e3, u3, g);
  assert.equal(await committed(c), 2);
  // Member 2 earns and redeems: still committed, forever.
  const now = Date.now();
  await db('LoyaltyReward').where({ id: people[1].r }).update({ status: 'issued', issuedAt: new Date(now), expiresAt: new Date(now + 30 * DAY) });
  await markRedeemed(db, { id: people[1].r });
  assert.equal(await committed(c), 2);
  await rejects(db('LoyaltyReward').where({ id: people[1].r }).update({ status: 'released', releasedAt: new Date() }), /redeemed → released is not allowed/);
  await rejects(db('LoyaltyReward').where({ id: people[1].r }).del(), /never deleted/);
});

test('inventory: the counter cannot be written directly, starts at 0, and inventory cannot drop below what is committed', async () => {
  const { c } = await world({ inventoryTotal: 3, members: 2 });
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ committedCount: 0 }), /maintained by the database/);
  await rejects(db('LoyaltyCampaign').insert({ id: uid('lcp'), gymId: (await gym()), startsAt: new Date(), endsAt: new Date(Date.now() + DAY), inventoryTotal: 3, committedCount: 1, createdBy: 'x' }), /starts at 0/);
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ inventoryTotal: 1 }), /committed_check/);
  await db('LoyaltyCampaign').where({ id: c }).update({ inventoryTotal: 2 }); // down to exactly committed is fine
  await db('LoyaltyCampaign').where({ id: c }).update({ inventoryTotal: 10 }); // partners may raise it
  assert.equal(await committed(c), 2);
});

test('inventory: 12 members racing for 5 places never overcommit', async () => {
  const { g, c, t } = await world({ inventoryTotal: 5 });
  const people = [];
  for (let i = 0; i < 12; i += 1) { const u = await user(); people.push({ u, e: await enrol(c, t, u) }); }
  const out = await Promise.allSettled(people.map(p => db.transaction(async (trx) => {
    await reserve(c, p.e, p.u, g, trx);
    await new Promise(r => setTimeout(r, 10));
  })));
  assert.equal(out.filter(o => o.status === 'fulfilled').length, 5);
  for (const o of out.filter(x => x.status === 'rejected')) assert.match(String(o.reason.message), /committed_check/);
  assert.equal(await committed(c), 5);
  assert.equal(Number((await db('LoyaltyReward').where({ campaignId: c }).whereIn('status', ['reserved', 'issued', 'under_review', 'redeemed']).count({ n: '*' }).first()).n), 5);
});

test('rewards: one committed reward per member per campaign; a reward never moves campaign', async () => {
  const { g, c, t, people: [p] } = await world({ inventoryTotal: 5, members: 1 });
  await db('LoyaltyEnrolment').where({ id: p.e }).update({ status: 'left', endedAt: new Date() });
  const e2 = await enrol(c, t, p.u);
  await rejects(reserve(c, e2, p.u, g), /one_committed_per_member/);
  const other = await campaign(await gym());
  await rejects(db('LoyaltyReward').where({ id: p.r }).update({ campaignId: other }), /another campaign/);
});

// ── Reward and review states (D-R06) ─────────────────────────────────────────

test('rewards: allowed moves only; under_review blocks redemption and expiry; review returns it to issued or voids it', async () => {
  const { c, people: [p] } = await world({ members: 1 });
  await rejects(db('LoyaltyReward').where({ id: p.r }).update({ status: 'redeemed', redeemedAt: new Date(), redeemedBy: 's' }), /reserved → redeemed is not allowed/);
  const now = Date.now();
  await rejects(db('LoyaltyReward').where({ id: p.r }).update({ status: 'issued' }), /issued_check|expiry_check/);
  await db('LoyaltyReward').where({ id: p.r }).update({ status: 'issued', issuedAt: new Date(now), expiresAt: new Date(now + 30 * DAY) });
  await db('LoyaltyReward').where({ id: p.r }).update({ status: 'under_review' });
  await rejects(db('LoyaltyReward').where({ id: p.r }).update({ status: 'redeemed', redeemedAt: new Date(), redeemedBy: 's' }), /under_review → redeemed is not allowed/);
  await rejects(db('LoyaltyReward').where({ id: p.r }).update({ status: 'expired' }), /under_review → expired is not allowed/);
  await rejects(db('LoyaltyReward').where({ id: p.r }).update({ status: 'released', releasedAt: new Date() }), /under_review → released is not allowed/);
  await db('LoyaltyReward').where({ id: p.r }).update({ status: 'issued' });
  await rejects(db('LoyaltyReward').where({ id: p.r }).update({ status: 'voided' }), /voided_check/);
  await db('LoyaltyReward').where({ id: p.r }).update({ status: 'voided', voidedBy: 'spec_admin', voidReason: 'fraud confirmed' });
  assert.equal(await committed(c), 0, 'a voided reward gives its place back');
  await rejects(db('LoyaltyReward').where({ id: p.r }).update({ status: 'issued' }), /voided → issued is not allowed/);
  await rejects(db('LoyaltyReward').insert({ id: uid('lrw'), campaignId: c, enrolmentId: p.e, userId: p.u, gymId: (await db('LoyaltyCampaign').where({ id: c }).first()).gymId, status: 'issued' }), /first status/);
});

test('reviews: one open review per reward; resolving needs a resolution, a person, a time and a reason; never reopened', async () => {
  const { people: [p] } = await world({ members: 1 });
  const openedAt = new Date();
  const review = { rewardId: p.r, kind: 'stamp_reversed_before_redemption', openedBy: 'system', openReason: 'visit voided', openedAt, deadlineAt: new Date(+openedAt + 14 * DAY) };
  const r1 = uid('lrr');
  await db('LoyaltyRewardReview').insert({ id: r1, ...review });
  await rejects(db('LoyaltyRewardReview').insert({ id: uid('lrr'), ...review }), /one_open/);
  await rejects(db('LoyaltyRewardReview').insert({ id: uid('lrr'), ...review, deadlineAt: openedAt }), /deadline_check/);
  await rejects(db('LoyaltyRewardReview').where({ id: r1 }).update({ status: 'resolved' }), /resolved_check/);
  await rejects(db('LoyaltyRewardReview').where({ id: r1 }).update({ status: 'resolved', resolution: 'kept', resolvedBy: 'a', resolvedAt: new Date(), resolutionReason: 'x' }), /resolved_check/);
  await db('LoyaltyRewardReview').where({ id: r1 }).update({ status: 'resolved', resolution: 'reinstated', resolvedBy: 'spec_admin', resolvedAt: new Date(), resolutionReason: 'visit reinstated' });
  await rejects(db('LoyaltyRewardReview').where({ id: r1 }).update({ status: 'open', resolution: null, resolvedBy: null, resolvedAt: null, resolutionReason: null }), /resolved → open is not allowed/);
  await db('LoyaltyRewardReview').insert({ id: uid('lrr'), ...review, kind: 'admin_opened', openedBy: 'spec_admin' });
});

// ── Gym enablement and cross-gym isolation ───────────────────────────────────

test('gym enablement: categories limited to direct / platform_pass / sponsored; trainer never; a reason is required', async () => {
  const g = await gym();
  await rejects(db('LoyaltyGymEnablement').insert({ gymId: g, enabled: true, allowedCategories: ['trainer'], updatedBy: 'a', reason: 'pilot' }), /no_trainer|categories_check/);
  await rejects(db('LoyaltyGymEnablement').insert({ gymId: g, enabled: true, allowedCategories: [], updatedBy: 'a', reason: 'pilot' }), /categories_check/);
  await rejects(db('LoyaltyGymEnablement').insert({ gymId: g, enabled: true, updatedBy: 'a', reason: 'x' }), /reason_check/);
  await rejects(db('LoyaltyGymEnablement').insert({ gymId: uid('gym_missing'), enabled: true, updatedBy: 'a', reason: 'pilot' }), /foreign key/);
  await db('LoyaltyGymEnablement').insert({ gymId: g, enabled: true, updatedBy: 'a', reason: 'pilot gym' });
  assert.deepEqual((await db('LoyaltyGymEnablement').where({ gymId: g }).first()).allowedCategories, ['direct']);
});

test('cross-gym: campaigns, inventory and the one-live rule are per gym', async () => {
  const A = await world({ inventoryTotal: 1, members: 1 });
  const B = await world({ inventoryTotal: 1 });
  await db('LoyaltyCampaign').where({ id: A.c }).update({ status: 'pending_approval' });
  await db('LoyaltyCampaign').where({ id: B.c }).update({ status: 'pending_approval' }); // another gym: allowed
  const u = await user();
  const e = await enrol(B.c, B.t, u);
  await reserve(B.c, e, u, B.g); // gym A's full inventory does not affect gym B
  assert.equal(await committed(A.c), 1);
  assert.equal(await committed(B.c), 1);
});

// ── Financial isolation ──────────────────────────────────────────────────────

test('financial isolation: no Loyalty table references or is referenced by a check-in, subscription, payment, settlement or payout table', async () => {
  const fk = await db.raw(`
    SELECT c.conrelid::regclass::text AS from_table, c.confrelid::regclass::text AS to_table
    FROM pg_constraint c WHERE c.contype = 'f'
      AND (c.conrelid::regclass::text LIKE '"Loyalty%' OR c.confrelid::regclass::text LIKE '"Loyalty%')`);
  const touched = new Set(fk.rows.flatMap(r => [r.from_table, r.to_table]).map(n => n.replace(/"/g, '')));
  for (const t of touched) assert.ok(t.startsWith('Loyalty') || t === 'Gym' || t === 'User', `Loyalty links only to Gym, User and itself (found ${t})`);
  // No Loyalty trigger is attached to a non-Loyalty table.
  const trg = await db.raw(`SELECT tgrelid::regclass::text AS t, tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'loyalty%'`);
  for (const r of trg.rows) assert.match(r.t, /^"Loyalty/, `${r.tgname} is on a Loyalty table`);
  // Writing every kind of Loyalty row leaves check-ins, subscriptions, settlement and payouts exactly as they were.
  const FIN = ['Checkin', 'Subscription', 'GymSettlement', 'GymSettlementLine', 'SettlementVisit', 'GymPayout', 'B2BBenefitConsumption', 'PartnerInvoice'];
  const count = async () => Object.fromEntries(await Promise.all(FIN.map(async t => [t, Number((await db(t).count({ n: '*' }).first()).n)])));
  const beforeCounts = await count();
  const { people: [p] } = await world({ members: 1 });
  const now = Date.now();
  await db('LoyaltyReward').where({ id: p.r }).update({ status: 'issued', issuedAt: new Date(now), expiresAt: new Date(now + DAY) });
  await markRedeemed(db, { id: p.r });
  assert.deepEqual(await count(), beforeCounts);
});
