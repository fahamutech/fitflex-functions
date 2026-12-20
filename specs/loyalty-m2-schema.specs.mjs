// FitFlex Rewards (Loyalty) · M2 — database rules added by 20270317090000-loyalty-campaign-management.cjs:
// daily stamp integrity (independent of the check-in index), the closing/finalisation guard (D-R19), commitment
// immutability, redemption interruptions and expiry history (D-R17), enrolment attempts (D-R20), self-approval,
// backward compatibility with M1 writers and the fail-closed rollback. Isolated CI database only; synthetic rows.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { ensureInit } from '../functions/index.mjs';

const require = createRequire(import.meta.url);
const m2 = require('../db/migrations/20270317090000-loyalty-campaign-management.cjs');
const m3 = require('../db/migrations/20270320090000-loyalty-enrolment-stamps.cjs');
const m4 = require('../db/migrations/20270324090000-loyalty-reconciliation.cjs');
const m5b = require('../db/migrations/20270327090000-loyalty-visit-eligibility.cjs');

await ensureInit();
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'loyalty M2 schema specs run only with FITFLEX_USE_CI_DB=1');

const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const DAY = 86_400_000;
const made = { users: [], gyms: [], campaigns: [] };
const bilingual = en => JSON.stringify({ en, sw: `[SW-PENDING] ${en}` });
const rejects = (p, re) => assert.rejects(p, err => { assert.match(String(err.message), re); return true; });
const ROLLBACK = Symbol('rollback');
async function inRollback(fn) {
  try { await db.transaction(async (trx) => { await fn(trx); throw ROLLBACK; }); } catch (e) { if (e !== ROLLBACK) throw e; }
}

async function user() {
  const id = uid('usr_ly2');
  await db('User').insert({ id, userType: 'member', displayName: `Loyalty M2 ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date() });
  made.users.push(id);
  return id;
}
async function gym() {
  const id = uid('gym_ly2');
  await db('Gym').insert({ id, name: `Loyalty M2 Gym ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  made.gyms.push(id);
  return id;
}
async function campaign(gymId, { inventoryTotal = 5, startsAt = new Date(Date.now() + DAY), endsAt = new Date(Date.now() + 60 * DAY) } = {}) {
  const id = uid('lcp');
  await db('LoyaltyCampaign').insert({ id, gymId, startsAt, endsAt, inventoryTotal, createdBy: 'spec_owner' });
  made.campaigns.push(id);
  return id;
}
async function terms(campaignId, version = 1, createdBy = 'spec_owner') {
  const id = uid('lct');
  await db('LoyaltyCampaignTerms').insert({
    id, campaignId, version, name: bilingual('Visit 10'), description: bilingual('Collect stamps'), rewardName: bilingual('Towel'),
    rewardDescription: bilingual('One towel'), terms: bilingual('One per member'), qualifyingSources: ['gym_qr_by_member'],
    eligibleCategories: ['direct'], stampsRequired: 10, rewardValidityDays: 30, estimatedCostTzs: 5000, createdBy,
  });
  return id;
}
async function world({ members = 1 } = {}) {
  const g = await gym();
  const c = await campaign(g);
  const t = await terms(c);
  const people = [];
  for (let i = 0; i < members; i += 1) {
    const u = await user();
    const e = uid('len');
    await db('LoyaltyEnrolment').insert({ id: e, campaignId: c, termsId: t, userId: u, joinedAt: new Date(), consentVersion: 'loyalty-consent-draft-1' });
    const r = uid('lrw');
    await db('LoyaltyReward').insert({ id: r, campaignId: c, enrolmentId: e, userId: u, gymId: g });
    people.push({ u, e, r });
  }
  return { g, c, t, people };
}
const earnRow = ({ g, c, t, p }, day, extra = {}) => ({
  id: uid('lse'), enrolmentId: p.e, campaignId: c, userId: p.u, gymId: g, termsId: t, actorId: 'system', occurredAt: new Date(),
  entryType: 'earn', delta: 1, checkinId: uid('chk'), businessDate: day, category: 'direct', idempotencyKey: uid('k'), ...extra,
});
const live = async ({ c, c2 }) => (await db('LoyaltyStampDayClaim').whereIn('campaignId', [c, c2].filter(Boolean)).where({ active: true }).count({ n: '*' }).first()).n;
async function toActive(c) {
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'pending_approval' });
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'scheduled' });
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'active' });
}

before(async () => {
  for (const t of m2.TABLES) assert.ok(await db.schema.hasTable(t), `${t} exists (run migrations on the CI database)`);
});

after(async () => {
  // Test teardown only: append-only and no-delete guards bypassed with session_replication_role (isolated CI database).
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    const c = made.campaigns;
    await trx('LoyaltyRewardExpiryAdjustment').whereIn('rewardId', trx('LoyaltyReward').whereIn('campaignId', c).select('id')).del();
    await trx('LoyaltyRedemptionInterruption').whereIn('campaignId', c).orWhereIn('gymId', made.gyms).del();
    await trx('LoyaltyEnrolmentAttempt').whereIn('campaignId', c).del();
    await trx('LoyaltyStampDayClaim').whereIn('campaignId', c).del();
    for (const type of ['restore', 'reverse']) await trx('LoyaltyStampEntry').whereIn('campaignId', c).where({ entryType: type }).del();
    await trx('LoyaltyStampEntry').whereIn('campaignId', c).del();
    await trx('LoyaltyReward').whereIn('campaignId', c).del();
    await trx('LoyaltyEnrolment').whereIn('campaignId', c).del();
    await trx('LoyaltyCampaignTerms').whereIn('campaignId', c).del();
    await trx('LoyaltyEvent').whereIn('campaignId', c).del();
    await trx('LoyaltyCampaign').whereIn('id', c).del(); // before its runs: finaliseRunId points at them (FKs off in replica)
    await trx('LoyaltyReconcileRun').whereIn('campaignId', c).del();
  });
  await db('Gym').whereIn('id', made.gyms).del();
  await db('User').whereIn('id', made.users).del();
  await db.destroy();
});

// ── Daily stamp integrity (M1 follow-up) ───────────────────────────────────────

test('daily stamps: one live stamp per member, gym and EAT day — a second earn the same day is refused, another day is fine', async () => {
  const w = await world();
  const ctx = { ...w, p: w.people[0] };
  await db('LoyaltyStampEntry').insert(earnRow(ctx, '2027-03-01'));
  await rejects(db('LoyaltyStampEntry').insert(earnRow(ctx, '2027-03-01')), /one_per_day/);
  await db('LoyaltyStampEntry').insert(earnRow(ctx, '2027-03-02'));
  assert.equal(Number(await live(w)), 2);
});

test('daily stamps: concurrent earns for the same day — exactly one wins', async () => {
  const w = await world();
  const ctx = { ...w, p: w.people[0] };
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => db('LoyaltyStampEntry').insert(earnRow(ctx, '2027-03-05'))));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  for (const r of results.filter(x => x.status === 'rejected')) assert.match(String(r.reason.message), /one_per_day/);
  assert.equal(Number((await db('LoyaltyStampEntry').where({ campaignId: w.c, businessDate: '2027-03-05' }).count({ n: '*' }).first()).n), 1);
});

test('daily stamps: a reversal frees the day, a restore takes it back only while it is free', async () => {
  const w = await world();
  const ctx = { ...w, p: w.people[0] };
  const e1 = earnRow(ctx, '2027-03-10');
  await db('LoyaltyStampEntry').insert(e1);
  const rev = uid('lse');
  await db('LoyaltyStampEntry').insert({ ...e1, id: rev, entryType: 'reverse', delta: -1, businessDate: null, category: null, reversesEntryId: e1.id, reason: 'voided', idempotencyKey: uid('k') });
  assert.equal((await db('LoyaltyStampDayClaim').where({ earnEntryId: e1.id }).first()).active, false);
  // Another visit that day now earns.
  const e2 = earnRow(ctx, '2027-03-10');
  await db('LoyaltyStampEntry').insert(e2);
  // Restoring the first would make two stamps that day: refused, the ledger row is not written.
  await rejects(db('LoyaltyStampEntry').insert({ ...e1, id: uid('lse'), entryType: 'restore', delta: 1, businessDate: null, category: null, restoresEntryId: rev, reason: 'reinstated', idempotencyKey: uid('k') }), /one_per_day/);
  // Reverse the second, and the first can be restored.
  const rev2 = uid('lse');
  await db('LoyaltyStampEntry').insert({ ...e2, id: rev2, entryType: 'reverse', delta: -1, businessDate: null, category: null, reversesEntryId: e2.id, reason: 'voided', idempotencyKey: uid('k') });
  await db('LoyaltyStampEntry').insert({ ...e1, id: uid('lse'), entryType: 'restore', delta: 1, businessDate: null, category: null, restoresEntryId: rev, reason: 'reinstated', idempotencyKey: uid('k') });
  assert.equal((await db('LoyaltyStampDayClaim').where({ earnEntryId: e1.id }).first()).active, true);
  assert.equal(Number(await live(w)), 1);
});

test('daily stamps: enforced by Loyalty itself even without the check-in one-visit-per-day index', async () => {
  const w = await world();
  const ctx = { ...w, p: w.people[0] };
  await inRollback(async (trx) => {
    await trx.raw('DROP INDEX IF EXISTS checkin_one_visit_per_day_uq');
    await trx('LoyaltyStampEntry').insert(earnRow(ctx, '2027-03-20'));
    await rejects(trx('LoyaltyStampEntry').insert(earnRow(ctx, '2027-03-20')), /one_per_day/);
  });
  const idx = await db.raw(`SELECT 1 FROM pg_indexes WHERE indexname = 'checkin_one_visit_per_day_uq'`);
  assert.equal(idx.rows.length, 1, 'the check-in index is back after the rollback');
});

test('daily stamps: claims are written only by the ledger trigger', async () => {
  const w = await world();
  const ctx = { ...w, p: w.people[0] };
  const e = earnRow(ctx, '2027-03-25');
  await db('LoyaltyStampEntry').insert(e);
  await rejects(db('LoyaltyStampDayClaim').insert({ earnEntryId: uid('x'), gymId: w.g, campaignId: w.c, businessDate: '2027-03-26' }), /follow the stamp ledger/);
  await rejects(db('LoyaltyStampDayClaim').where({ earnEntryId: e.id }).update({ active: false }), /follow the stamp ledger/);
  await rejects(db('LoyaltyStampDayClaim').where({ earnEntryId: e.id }).del(), /follow the stamp ledger/);
});

// ── Campaign lifecycle guards (D-R19) ──────────────────────────────────────────

test('closing: finalisation needs a finished, finalisable run covering the whole window that started after the cut-off', async () => {
  const g = await gym();
  const start = new Date(Date.now() + DAY); const end = new Date(Date.now() + 30 * DAY);
  const c = await campaign(g, { startsAt: start, endsAt: end });
  await toActive(c);
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ status: 'closing' }), /closing_check/);
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'closing', endReason: 'ended', attendanceCutoffAt: end });
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ attendanceCutoffAt: new Date() }), /cut-off is fixed/);
  const run = async (extra) => {
    const id = uid('lrr');
    await db('LoyaltyReconcileRun').insert({ id, campaignId: c, sourceFingerprint: db.raw('loyalty_campaign_fingerprint(?)', [c]), trigger: 'admin_replay', requestedBy: 'spec_admin', windowFrom: start, windowTo: end,
      status: 'finished', finalisable: true, openItems: 0, startedAt: new Date(+end + 60_000), finishedAt: new Date(+end + 120_000), ...extra });
    return id;
  };
  const finalise = runId => db('LoyaltyCampaign').where({ id: c }).update({ status: 'completed', finaliseRunId: runId, finalisedAt: new Date() });
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ status: 'completed' }), /final_check|finalisation needs/);
  await rejects(finalise(await run({ status: 'running', finalisable: false, finishedAt: null })), /finalisation needs/);
  await rejects(finalise(await run({ finalisable: false, openItems: 2 })), /finalisation needs/);
  await rejects(finalise(await run({ windowTo: new Date(+end - DAY) })), /finalisation needs/);
  await rejects(finalise(await run({ startedAt: new Date(+end - 60_000) })), /finalisation needs/);
  await rejects(db('LoyaltyReconcileRun').insert({ id: uid('lrr'), campaignId: c, sourceFingerprint: db.raw('loyalty_campaign_fingerprint(?)', [c]), trigger: 'schedule', requestedBy: 's', windowFrom: start, windowTo: end, status: 'finished', finalisable: true, openItems: 3, finishedAt: new Date() }), /finalisable_check/);
  const good = await run();
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ status: 'cancelled', finaliseRunId: good, finalisedAt: new Date() }), /cannot finalise as/);
  await finalise(good);
  assert.equal((await db('LoyaltyCampaign').where({ id: c }).first()).status, 'completed');
});

test('closing: a scheduled campaign with reservations is cancelled only through closing; commitments never shrink', async () => {
  const w = await world({ members: 1 });
  await db('LoyaltyCampaign').where({ id: w.c }).update({ status: 'pending_approval' });
  await rejects(db('LoyaltyCampaign').where({ id: w.c }).update({ startsAt: new Date(Date.now() + 2 * DAY) }), /start date is fixed/);
  await rejects(db('LoyaltyCampaign').where({ id: w.c }).update({ endsAt: new Date(Date.now() + 2 * DAY) }), /only be extended/);
  await rejects(db('LoyaltyCampaign').where({ id: w.c }).update({ inventoryTotal: 4 }), /only be increased/);
  await rejects(db('LoyaltyCampaign').where({ id: w.c }).update({ gymId: await gym() }), /another gym/);
  await db('LoyaltyCampaign').where({ id: w.c }).update({ endsAt: new Date(Date.now() + 90 * DAY), inventoryTotal: 9 });
  await db('LoyaltyCampaign').where({ id: w.c }).update({ status: 'scheduled' });
  await rejects(db('LoyaltyCampaign').where({ id: w.c }).update({ status: 'cancelled' }), /through closing/);
  await db('LoyaltyCampaign').where({ id: w.c }).update({ status: 'closing', endReason: 'cancelled', attendanceCutoffAt: new Date() });
  await rejects(db('LoyaltyCampaign').where({ id: w.c }).update({ endsAt: new Date(Date.now() + 120 * DAY) }), /cannot be extended/);
  // The reservation survives closing; releasing it "for the campaign" waits for finalisation.
  await rejects(db('LoyaltyReward').where({ id: w.people[0].r }).update({ status: 'released', releasedAt: new Date(), releaseReason: 'campaign_cancelled' }), /after the campaign is finalised/);
  await db('LoyaltyReward').where({ id: w.people[0].r }).update({ status: 'released', releasedAt: new Date(), releaseReason: 'member_left' });
});

test('holds: every pause records why; the holder kind defaults for M1 writers and clears on resume', async () => {
  const g = await gym();
  const c = await campaign(g);
  await toActive(c);
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'paused', holdBy: 'owner' });
  assert.equal((await db('LoyaltyCampaign').where({ id: c }).first()).holdKind, 'voluntary');
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ holdKind: 'suspected_fraud' }), /holder_check/);
  await db('LoyaltyCampaign').where({ id: c }).update({ holdBy: 'admin', holdKind: 'suspected_fraud' });
  await rejects(db('LoyaltyCampaign').where({ id: c }).update({ holdKind: 'nonsense' }), /hold_kind_check/);
  await db('LoyaltyCampaign').where({ id: c }).update({ status: 'active', holdBy: null });
  assert.equal((await db('LoyaltyCampaign').where({ id: c }).first()).holdKind, null);
});

// ── Terms ─────────────────────────────────────────────────────────────────────

test('terms: the person who created or submitted terms cannot approve them (database check)', async () => {
  const g = await gym();
  const c = await campaign(g);
  const t = await terms(c, 1, 'spec_partner');
  await db('LoyaltyCampaignTerms').where({ id: t }).update({ status: 'pending_approval', submittedAt: new Date(), submittedBy: 'spec_partner_2' });
  await rejects(db('LoyaltyCampaignTerms').where({ id: t }).update({ status: 'approved', decidedBy: 'spec_partner', decidedAt: new Date(), decisionReason: 'ok' }), /self_approval/);
  await rejects(db('LoyaltyCampaignTerms').where({ id: t }).update({ status: 'approved', decidedBy: 'spec_partner_2', decidedAt: new Date(), decisionReason: 'ok' }), /self_approval/);
  await rejects(db('LoyaltyCampaignTerms').where({ id: t }).update({ proposedEndsAt: new Date() }), /cannot be edited/);
  await db('LoyaltyCampaignTerms').where({ id: t }).update({ status: 'approved', decidedBy: 'spec_admin', decidedAt: new Date(), decisionReason: 'ok' });
});

// ── Redemption interruptions and expiry history (D-R17) ─────────────────────────

test('interruptions: one open period per scope and cause; a closed period never changes; never deleted', async () => {
  const g = await gym();
  const c = await campaign(g);
  const i1 = uid('lri');
  await db('LoyaltyRedemptionInterruption').insert({ id: i1, scope: 'campaign', gymId: g, campaignId: c, cause: 'campaign_hold', holdKind: 'suspected_fraud', startedAt: new Date(), openedBy: 'spec_admin' });
  await rejects(db('LoyaltyRedemptionInterruption').insert({ id: uid('lri'), scope: 'campaign', gymId: g, campaignId: c, cause: 'campaign_hold', startedAt: new Date(), openedBy: 'spec_admin' }), /one_open/);
  await rejects(db('LoyaltyRedemptionInterruption').insert({ id: uid('lri'), scope: 'global', campaignId: c, cause: 'admin', startedAt: new Date(), openedBy: 'x' }), /target_check/);
  await rejects(db('LoyaltyRedemptionInterruption').where({ id: i1 }).update({ reason: 'changed' }), /only closing/);
  await rejects(db('LoyaltyRedemptionInterruption').where({ id: i1 }).update({ endedAt: new Date() }), /closed_check/);
  await db('LoyaltyRedemptionInterruption').where({ id: i1 }).update({ endedAt: new Date(), closedBy: 'spec_admin' });
  await rejects(db('LoyaltyRedemptionInterruption').where({ id: i1 }).update({ endedAt: new Date(Date.now() + DAY) }), /never changes/);
  await rejects(db('LoyaltyRedemptionInterruption').where({ id: i1 }).del(), /never deleted/);
});

test('expiry history: original expiry is set once and kept; adjustments are append-only and never applied twice for one basis', async () => {
  const w = await world({ members: 1 });
  const r = w.people[0].r;
  const exp = new Date(Date.now() + 30 * DAY);
  await db('LoyaltyReward').where({ id: r }).update({ status: 'issued', issuedAt: new Date(), expiresAt: exp });
  const row = await db('LoyaltyReward').where({ id: r }).first();
  assert.equal(+new Date(row.originalExpiresAt), +exp);
  await db('LoyaltyReward').where({ id: r }).update({ expiresAt: new Date(+exp + 7 * DAY) });
  await rejects(db('LoyaltyReward').where({ id: r }).update({ originalExpiresAt: new Date() }), /never changes/);
  const adj = { rewardId: r, previousExpiresAt: exp, newExpiresAt: new Date(+exp + 7 * DAY), basis: JSON.stringify([{ from: 1, to: 2 }]), basisKey: '1-2', actorId: 'system' };
  const a1 = uid('lra');
  await db('LoyaltyRewardExpiryAdjustment').insert({ id: a1, ...adj });
  await rejects(db('LoyaltyRewardExpiryAdjustment').insert({ id: uid('lra'), ...adj }), /unique|basiskey/i);
  await rejects(db('LoyaltyRewardExpiryAdjustment').where({ id: a1 }).update({ reason: 'x' }), /append-only/);
  await rejects(db('LoyaltyRewardExpiryAdjustment').where({ id: a1 }).del(), /append-only/);
});

test('enrolment attempts: capacity refusals are kept for reporting (D-R20); append-only', async () => {
  const g = await gym();
  const c = await campaign(g);
  const u = await user();
  const a = uid('lea');
  await db('LoyaltyEnrolmentAttempt').insert({ id: a, campaignId: c, userId: u, outcome: 'capacity_full' });
  await rejects(db('LoyaltyEnrolmentAttempt').insert({ id: uid('lea'), campaignId: c, userId: u, outcome: 'enrolled' }), /enrolled_check/);
  await rejects(db('LoyaltyEnrolmentAttempt').insert({ id: uid('lea'), campaignId: c, userId: u, outcome: 'lottery' }), /outcome_check/);
  await rejects(db('LoyaltyEnrolmentAttempt').where({ id: a }).del(), /append-only/);
});

// ── Migration ─────────────────────────────────────────────────────────────────

test('migration: down fails closed while M2 data exists; down then up on empty tables restores everything', async () => {
  await inRollback(async (trx) => {
    await assert.rejects(m2.down(trx), /fails closed/);
  });
  await inRollback(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    for (const t of [...m3.TABLES.filter(x => x !== 'LoyaltyReconcileRun'), 'LoyaltyReconcileRun']) {
      if (t === 'LoyaltyStampEntry') for (const type of ['restore', 'reverse']) await trx(t).where({ entryType: type }).del();
      await trx(t).del();
    }
    await trx.raw('SET LOCAL session_replication_role = origin');
    await m5b.down(trx); // M5B builds on the rest
    await m4.down(trx); // M4 and M3 build on M2, so they come off first
    await m3.down(trx);
    await m2.down(trx);
    for (const t of m2.NEW_TABLES) assert.equal(await trx.schema.hasTable(t), false, `${t} dropped`);
    assert.equal(await trx.schema.hasColumn('LoyaltyCampaign', 'holdKind'), false);
    await m2.up(trx);
    await m3.up(trx);
    await m4.up(trx);
    await m5b.up(trx);
    for (const t of m2.NEW_TABLES) assert.equal(await trx.schema.hasTable(t), true, `${t} recreated`);
  });
});

test('financial isolation: no M2 table references, or is referenced by, a check-in, subscription, payment, settlement or payout table', async () => {
  const { rows } = await db.raw(`
    SELECT conrelid::regclass::text AS src, confrelid::regclass::text AS dst FROM pg_constraint
    WHERE contype = 'f' AND (conrelid::regclass::text = ANY(?) OR confrelid::regclass::text = ANY(?))`, [m2.TABLES.map(t => `"${t}"`), m2.TABLES.map(t => `"${t}"`)]);
  const money = /checkin|subscription|payment|settlement|payout|invoice|wallet|passpurchase|gympass|benefit/i;
  for (const r of rows) {
    assert.doesNotMatch(r.src, money, `${r.src} → ${r.dst}`);
    assert.doesNotMatch(r.dst, money, `${r.src} → ${r.dst}`);
  }
});
