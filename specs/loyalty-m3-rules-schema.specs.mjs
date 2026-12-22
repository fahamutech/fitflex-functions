// FitFlex Rewards (Loyalty) · M3 — pure rules (availability, eligibility, withdrawal, completion, ledger actions) and the
// M3 schema (guards, rollback, financial isolation). Rules need no database; schema checks run only on the isolated CI
// database, inside transactions that are rolled back. docs/loyalty-m3-enrolment-stamps.md.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import * as R from '../src/shared/loyalty-rules.mjs';
import { db } from '../src/infra/knex-store.mjs';

const require = createRequire(import.meta.url);
const m3 = require('../db/migrations/20270320090000-loyalty-enrolment-stamps.cjs');
const m4 = require('../db/migrations/20270324090000-loyalty-reconciliation.cjs');
const m5b = require('../db/migrations/20270327090000-loyalty-visit-eligibility.cjs');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const T = iso => new Date(iso);
const ROLLBACK = new Error('rollback');
const inRollback = async (fn) => { try { await db.transaction(async (trx) => { await fn(trx); throw ROLLBACK; }); } catch (err) { if (err !== ROLLBACK) throw err; } };

after(() => db.destroy());

// ── Availability (D-R23) ──────────────────────────────────────────────────────

test('availability: intentional disablement wins over interruptions; unknown is uncertain; voided and other gyms ignored; nothing recorded = available', () => {
  const p = (id, scope, kind, from, to, extra = {}) => ({ id, scope, gymId: scope === 'gym' ? 'g1' : null, kind, startedAt: T(from), endedAt: to ? T(to) : null, ...extra });
  const periods = [
    p('tech', 'programme', 'technical_outage', '2026-05-01T00:00Z', '2026-05-03T00:00Z'),
    p('off', 'gym', 'gym_disabled', '2026-05-02T00:00Z', '2026-05-02T12:00Z'),
    p('unk', 'gym', 'availability_unknown', '2026-05-04T00:00Z', null),
    p('void', 'programme', 'programme_disabled', '2026-05-05T00:00Z', '2026-05-06T00:00Z', { voidedAt: T('2026-05-07T00:00Z') }),
    { ...p('other', 'gym', 'gym_disabled', '2026-05-01T00:00Z', null), gymId: 'g2' },
  ];
  const at = iso => R.availabilityAt(periods, { at: T(iso), gymId: 'g1' });
  assert.deepEqual(at('2026-05-01T06:00Z'), { verdict: 'eligible', periodIds: ['tech'] });
  assert.deepEqual(at('2026-05-02T06:00Z'), { verdict: 'disqualify', periodIds: ['off'] });
  assert.deepEqual(at('2026-05-02T12:00Z'), { verdict: 'eligible', periodIds: ['tech'] }, 'an end is exclusive');
  assert.deepEqual(at('2026-05-04T06:00Z'), { verdict: 'uncertain', periodIds: ['unk'] });
  assert.deepEqual(at('2026-05-05T06:00Z').verdict, 'uncertain', 'still inside the open unknown period; the voided one is ignored');
  assert.deepEqual(R.availabilityAt([], { at: T('2026-05-01T00:00Z'), gymId: 'g1' }), { verdict: 'eligible', periodIds: [] });
  for (const [kind, effect] of Object.entries(R.AVAILABILITY_KINDS)) assert.equal(m3.AVAILABILITY_KINDS[kind], effect, `migration and rules agree on ${kind}`);
});

test('availability validation: scope, kind per scope, gym, no future dates, end after start, reason', () => {
  const now = T('2026-05-10T00:00Z');
  assert.deepEqual(R.validateAvailability({}, { now }).fields.map(f => f.path).sort(), ['kind', 'reason', 'scope']);
  assert.ok(R.validateAvailability({ scope: 'programme', kind: 'gym_disabled', reason: 'x y z' }, { now }).fields.some(f => f.path === 'kind'));
  assert.ok(R.validateAvailability({ scope: 'gym', kind: 'gym_disabled', reason: 'x y z' }, { now }).fields.some(f => f.path === 'gymId'));
  assert.ok(R.validateAvailability({ scope: 'programme', kind: 'technical_outage', reason: 'abc', startedAt: '2026-05-11T00:00Z' }, { now }).fields.some(f => f.code === 'in_future'));
  assert.ok(R.validateAvailability({ scope: 'programme', kind: 'technical_outage', reason: 'abc', startedAt: '2026-05-05T00:00Z', endedAt: '2026-05-04T00:00Z' }, { now }).fields.some(f => f.code === 'before_start'));
  const ok = R.validateAvailability({ scope: 'gym', gymId: ' g1 ', kind: 'technical_outage', reason: ' outage ', startedAt: '2026-05-01T00:00Z' }, { now });
  assert.equal(ok.ok, true); assert.equal(ok.value.gymId, 'g1'); assert.equal(ok.value.effect, 'eligible'); assert.equal(ok.value.reason, 'outage');
});

test('D-R26 first activation: the latest official record wins, else the first observed switch-on, else nobody can say', () => {
  const on = [{ id: 'b', at: '2026-05-03T00:00Z' }, { id: 'a', at: '2026-05-01T00:00Z' }];
  assert.equal(R.programmeActivation({}), null);
  assert.deepEqual(R.programmeActivation({ platformOn: on }), { at: T('2026-05-01T00:00Z'), source: 'observed' });
  const official = [{ id: 'x', at: '2026-04-01T00:00Z', data: { recordedAt: '2026-06-01T00:00Z' } }, { id: 'y', at: '2026-05-10T00:00Z', data: { recordedAt: '2026-06-02T00:00Z' } }];
  const act = R.programmeActivation({ official, platformOn: on });
  assert.deepEqual(act, { at: T('2026-05-10T00:00Z'), source: 'official' });
  assert.equal(R.activationVerdict(act, T('2026-05-09T23:59Z')), 'before_activation');
  assert.equal(R.activationVerdict(act, T('2026-05-10T00:00Z')), 'activated');
  assert.equal(R.activationVerdict(null, T('2026-05-10T00:00Z')), 'uncertain');
});

// ── Eligibility (M3A) ─────────────────────────────────────────────────────────

test('eligibility matrix: every reason, in its documented order', () => {
  const now = T('2026-05-10T09:00Z');
  const base = {
    now, env: { loyalty: true, stamps: true }, availability: 'eligible', gymAllowed: true,
    enablement: { enabled: true, stampsEnabled: true, allowedCategories: ['direct'] },
    campaign: { id: 'c', gymId: 'g', status: 'active', endsAt: T('2026-05-30T00:00Z'), committedCount: 1, inventoryTotal: 5 },
    terms: { eligibleCategories: ['direct'] },
    memberships: [{ type: 'direct_sub', homeGymId: 'g', status: 'active', startedAt: T('2026-05-01T00:00Z') }],
  };
  const why = patch => R.memberEligibility({ ...base, ...patch }).reason;
  assert.equal(why({}), 'eligible');
  assert.equal(why({ env: { loyalty: false } }), 'programme_unavailable');
  assert.equal(why({ availability: 'disqualify' }), 'programme_unavailable');
  assert.equal(why({ gymAllowed: false }), 'gym_unavailable');
  assert.equal(why({ enablement: { enabled: true, stampsEnabled: false } }), 'gym_unavailable');
  assert.equal(why({ campaign: { ...base.campaign, status: 'cancelled' } }), 'campaign_unavailable');
  assert.equal(why({ terms: null }), 'campaign_unavailable');
  assert.equal(why({ campaign: { ...base.campaign, status: 'closing' } }), 'campaign_expired');
  assert.equal(why({ campaign: { ...base.campaign, endsAt: T('2026-05-10T08:00Z') } }), 'campaign_expired');
  assert.equal(why({ campaign: { ...base.campaign, status: 'paused', holdBy: 'owner' } }), 'campaign_paused');
  assert.equal(why({ campaign: { ...base.campaign, status: 'paused', holdBy: 'admin' } }), 'administrative_restriction');
  assert.equal(why({ campaign: { ...base.campaign, status: 'paused', holdBy: 'system' } }), 'administrative_restriction');
  assert.equal(why({ accountRestricted: true }), 'administrative_restriction');
  assert.equal(why({ participationRestricted: true }), 'administrative_restriction');
  assert.equal(why({ memberships: [] }), 'membership_required');
  assert.equal(why({ memberships: [{ type: 'direct_sub', homeGymId: 'other', status: 'active' }] }), 'membership_required');
  assert.equal(why({ memberships: [{ type: 'platform_pass', status: 'active' }] }), 'category_excluded');
  assert.equal(why({ terms: { eligibleCategories: ['platform_pass'] } }), 'category_excluded');
  assert.equal(why({ memberships: [{ type: 'direct_sub', homeGymId: 'g', status: 'expired' }] }), 'membership_expired');
  assert.equal(why({ memberships: [{ type: 'direct_sub', homeGymId: 'g', status: 'active', startedAt: T('2026-05-11T00:00Z') }] }), 'membership_expired', 'not started yet');
  assert.equal(why({ openEnrolment: { id: 'e' } }), 'already_enrolled');
  assert.equal(why({ rewards: [{ status: 'released', issuedAt: T('2026-05-02T00:00Z') }] }), 'already_rewarded', 'issued once is enough');
  assert.equal(why({ rewards: [{ status: 'redeemed' }] }), 'already_rewarded');
  assert.equal(why({ rewards: [{ status: 'released' }] }), 'eligible', 'a released reservation does not block rejoining');
  assert.equal(why({ completions: [{ status: 'pending_issuance' }] }), 'already_rewarded');
  assert.equal(why({ completions: [{ status: 'revoked' }] }), 'eligible');
  assert.equal(why({ campaign: { ...base.campaign, committedCount: 5 } }), 'campaign_full');
  for (const reason of R.MEMBER_ELIGIBILITY) assert.ok(R.ATTEMPT_OUTCOME_OF[reason], `${reason} has an attempt outcome`);
});

// ── Withdrawal, completion, ledger ────────────────────────────────────────────

test('withdrawal effect: stated before confirming; a completed card is never withdrawn', () => {
  assert.deepEqual(R.withdrawalEffect({ enrolment: { status: 'left' } }), { allowed: false, code: 'not_enrolled' });
  assert.deepEqual(R.withdrawalEffect({ enrolment: { status: 'active' }, completion: { status: 'pending_issuance' } }), { allowed: false, code: 'card_completed' });
  const ok = R.withdrawalEffect({ enrolment: { status: 'active' }, liveStamps: 4, stampsRequired: 10, reward: { status: 'reserved' }, completion: { status: 'revoked' } });
  assert.equal(ok.allowed, true); assert.equal(ok.stampsKept, 4); assert.equal(ok.progressResumes, false); assert.equal(ok.reservationReleased, true);
});

test('completion: created at the target, revoked below it, reinstated when reached again, never twice', () => {
  assert.equal(R.completionChange({ live: 9, required: 10, completion: null }), null);
  assert.equal(R.completionChange({ live: 10, required: 10, completion: null }), 'create');
  assert.equal(R.completionChange({ live: 10, required: 10, completion: { status: 'pending_issuance' } }), null);
  assert.equal(R.completionChange({ live: 9, required: 10, completion: { status: 'pending_issuance' } }), 'revoke');
  assert.equal(R.completionChange({ live: 9, required: 10, completion: { status: 'revoked' } }), null);
  assert.equal(R.completionChange({ live: 10, required: 10, completion: { status: 'revoked' } }), 'reinstate');
  assert.equal(R.completionChange({ live: 9, required: 10, completion: { status: 'issued' } }), null, 'issued is M6 territory (reviews)');
});

test('ledger action: earn, reverse the standing entry, restore the last reversal, nothing when already in line', () => {
  let t = 0;
  const e = (id, entryType, extra = {}) => ({ id, entryType, createdAt: new Date(Date.UTC(2026, 4, 1) + (t += 1000)), ...extra });
  assert.deepEqual(R.ledgerActionFor({ checkinStatus: 'valid', entries: [] }), { action: 'earn' });
  assert.deepEqual(R.ledgerActionFor({ checkinStatus: 'voided', entries: [] }), { action: null });
  const earn = e('a', 'earn');
  assert.deepEqual(R.ledgerActionFor({ checkinStatus: 'valid', entries: [earn] }), { action: null });
  assert.equal(R.ledgerActionFor({ checkinStatus: 'disputed', entries: [earn] }).target.id, 'a');
  const rev = e('b', 'reverse', { reversesEntryId: 'a' });
  assert.deepEqual(R.ledgerActionFor({ checkinStatus: 'flagged', entries: [earn, rev] }), { action: null });
  assert.equal(R.ledgerActionFor({ checkinStatus: 'valid', entries: [earn, rev] }).target.id, 'b');
  const res = e('c', 'restore', { restoresEntryId: 'b' });
  assert.equal(R.ledgerActionFor({ checkinStatus: 'voided', entries: [earn, rev, res] }).target.id, 'c', 'a restored stamp is reversed next');
  const rev2 = e('d', 'reverse', { reversesEntryId: 'c' });
  assert.equal(R.ledgerActionFor({ checkinStatus: 'valid', entries: [rev2, res, earn, rev] }).target.id, 'd', 'order comes from createdAt, not array order');
  assert.deepEqual(R.REVERSAL_REASON, { disputed: 'checkin_disputed', flagged: 'checkin_flagged', voided: 'checkin_voided' });
});

// ── Schema ────────────────────────────────────────────────────────────────────

test('schema: M3 tables and columns exist; no M3 table references a check-in, subscription, payment, settlement or payout table', async () => {
  assert.equal(process.env.FITFLEX_USE_CI_DB, '1');
  for (const t of m3.NEW_TABLES) assert.ok(await db.schema.hasTable(t), t);
  for (const c of ['periodNo', 'previousEnrolmentId', 'idempotencyKey', 'termsAcceptedAt', 'consentAcceptedAt', 'withdrawalAcknowledgedAt', 'removalKind', 'removedBy']) {
    assert.ok(await db.schema.hasColumn('LoyaltyEnrolment', c), c);
  }
  const { rows } = await db.raw(`SELECT conrelid::regclass::text AS a, confrelid::regclass::text AS b FROM pg_constraint
    WHERE contype = 'f' AND (conrelid::regclass::text = ANY(?) OR confrelid::regclass::text = ANY(?))`, [m3.NEW_TABLES.map(t => `"${t}"`), m3.NEW_TABLES.map(t => `"${t}"`)]);
  for (const { a, b } of rows) {
    for (const side of [a, b]) assert.ok(/Loyalty|^"?(Gym|User)"?$/.test(side), `${a} → ${b}`);
    assert.ok(!/checkin|subscription|payment|settlement|payout|invoice/i.test(`${a} ${b}`), `${a} → ${b}`);
  }
});

test('schema guards: periods numbered by the database; removal kinds need a removal; completions, items and periods only move forward and are never deleted', async () => {
  await inRollback(async (trx) => {
    const gymId = uid('gym_ly3s');
    await trx('Gym').insert({ id: gymId, name: 'Loyalty M3 schema spec', tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
    await trx('Gym').where({ id: gymId }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
    await trx('User').insert({ id: 'usr_m3_schema', userType: 'member', displayName: 'Loyalty M3 schema spec', accountStatus: 'active', updatedAt: new Date() });
    const cid = uid('lcp');
    await trx.raw('SET LOCAL session_replication_role = replica'); // a bare synthetic campaign + terms (skips the M2 lifecycle guard)
    await trx('LoyaltyCampaign').insert({ id: cid, gymId, status: 'active', startsAt: T('2026-05-01T00:00Z'), endsAt: T('2026-05-30T00:00Z'), inventoryTotal: 5, committedCount: 0, fundedBy: 'partner', createdBy: 'spec' });
    const tid = uid('lct');
    await trx('LoyaltyCampaignTerms').insert({ id: tid, campaignId: cid, version: 1, status: 'approved', decidedBy: 'spec_admin', decidedAt: new Date(), name: JSON.stringify({ en: 'Spec', sw: '[SW-PENDING] Spec' }), description: JSON.stringify({ en: 'Spec', sw: '[SW-PENDING] Spec' }), rewardName: JSON.stringify({ en: 'Spec', sw: '[SW-PENDING] Spec' }), rewardDescription: JSON.stringify({ en: 'Spec', sw: '[SW-PENDING] Spec' }), terms: JSON.stringify({ en: 'Spec', sw: '[SW-PENDING] Spec' }), qualifyingSources: '{member_qr_by_staff}', eligibleCategories: '{direct}', stampsRequired: 2, rewardValidityDays: 30, estimatedCostTzs: 1, createdBy: 'spec' });
    await trx.raw('SET LOCAL session_replication_role = origin');
    const enrol = async (extra = {}) => {
      const id = uid('len');
      await trx('LoyaltyEnrolment').insert({ id, campaignId: cid, userId: 'usr_m3_schema', termsId: tid, joinedAt: new Date(), consentVersion: 'v', ...extra });
      return trx('LoyaltyEnrolment').where({ id }).first();
    };
    const e1 = await enrol();
    assert.equal(e1.periodNo, 1);
    await trx('LoyaltyEnrolment').where({ id: e1.id }).update({ status: 'left', endedAt: new Date(), endReason: 'member_left' });
    const e2 = await enrol();
    assert.equal(e2.periodNo, 2, 'the database numbers participation periods');
    await assert.rejects(trx.transaction(t => t('LoyaltyEnrolment').where({ id: e2.id }).update({ removalKind: 'administrative' })), 'a removal kind needs status removed');
    const rid = uid('lrw');
    await trx('LoyaltyReward').insert({ id: rid, campaignId: cid, enrolmentId: e2.id, userId: 'usr_m3_schema', gymId });
    const comp = { enrolmentId: e2.id, campaignId: cid, rewardId: rid, userId: 'usr_m3_schema', gymId, termsId: tid, stampsRequired: 2, stampsAtCompletion: 2, completedAt: new Date(), qualifyingVisitAt: new Date() };
    await assert.rejects(trx.transaction(t => t('LoyaltyCompletion').insert({ ...comp, status: 'issued' })), 'a completion starts pending');
    await assert.rejects(trx.transaction(t => t('LoyaltyCompletion').insert({ ...comp, stampsAtCompletion: 1 })), 'never below the target');
    await trx('LoyaltyCompletion').insert(comp);
    await assert.rejects(trx.transaction(t => t('LoyaltyCompletion').where({ enrolmentId: e2.id }).update({ stampsRequired: 1 })), 'identity is fixed');
    await trx('LoyaltyCompletion').where({ enrolmentId: e2.id }).update({ status: 'revoked', revokedAt: new Date(), revokedReason: 'spec' });
    await trx('LoyaltyCompletion').where({ enrolmentId: e2.id }).update({ status: 'pending_issuance', reinstatedAt: new Date() });
    await assert.rejects(trx.transaction(t => t('LoyaltyCompletion').where({ enrolmentId: e2.id }).del()), 'never deleted');
    await assert.rejects(trx.transaction(t => t('LoyaltyReward').where({ id: rid }).update({ status: 'released', releasedAt: new Date(), releaseReason: 'member_left' })), /completed card/);
    const item = uid('lri');
    await trx('LoyaltyReconcileItem').insert({ id: item, kind: 'missing_stamp', dedupeKey: 'k1', campaignId: cid, gymId, openedBy: 'spec' });
    await assert.rejects(trx.transaction(t => t('LoyaltyReconcileItem').insert({ id: uid('lri'), kind: 'missing_stamp', dedupeKey: 'k1', openedBy: 'spec' })), 'one open item per key');
    await assert.rejects(trx.transaction(t => t('LoyaltyReconcileItem').insert({ id: uid('lri'), kind: 'missing_stamp', dedupeKey: 'k2', status: 'resolved', openedBy: 'spec' })), 'items start open');
    await trx('LoyaltyReconcileItem').where({ id: item }).update({ status: 'resolved', resolution: 'no_stamp', resolvedBy: 'spec', resolvedAt: new Date(), resolutionReason: 'spec' });
    await assert.rejects(trx.transaction(t => t('LoyaltyReconcileItem').where({ id: item }).update({ resolution: 'dismissed' })), 'a resolved item is final');
    await assert.rejects(trx.transaction(t => t('LoyaltyReconcileItem').where({ id: item }).del()), 'never deleted');
    const pid = uid('lap');
    await trx('LoyaltyAvailabilityPeriod').insert({ id: pid, scope: 'gym', gymId, kind: 'technical_outage', effect: 'eligible', startedAt: new Date(Date.now() - 3_600_000), openedBy: 'spec', reason: 'spec outage' });
    await assert.rejects(trx.transaction(t => t('LoyaltyAvailabilityPeriod').insert({ id: uid('lap'), scope: 'gym', gymId, kind: 'technical_outage', effect: 'eligible', startedAt: new Date(), openedBy: 'spec', reason: 'twice' })), 'one open period per scope and kind');
    await assert.rejects(trx.transaction(t => t('LoyaltyAvailabilityPeriod').insert({ id: uid('lap'), scope: 'gym', gymId, kind: 'gym_disabled', effect: 'eligible', startedAt: new Date(), openedBy: 'spec', reason: 'wrong effect' })), 'effect follows kind');
    await assert.rejects(trx.transaction(t => t('LoyaltyAvailabilityPeriod').where({ id: pid }).update({ kind: 'gym_disabled', effect: 'disqualify' })), 'kind is fixed');
    await trx('LoyaltyAvailabilityPeriod').where({ id: pid }).update({ endedAt: new Date(), closedBy: 'spec' });
    await assert.rejects(trx.transaction(t => t('LoyaltyAvailabilityPeriod').where({ id: pid }).update({ endedAt: null })), 'a closed end is fixed');
    await assert.rejects(trx.transaction(t => t('LoyaltyAvailabilityPeriod').where({ id: pid }).del()), 'never deleted');
  });
});

test('migration: down fails closed while M3 data exists; down then up on empty M3 tables restores everything (rolled back)', async () => {
  await inRollback(async (trx) => {
    await trx('LoyaltyAvailabilityPeriod').insert({ id: uid('lap'), scope: 'programme', kind: 'technical_outage', effect: 'eligible', startedAt: T('2020-01-01T00:00Z'), endedAt: T('2020-01-02T00:00Z'), openedBy: 'spec', closedBy: 'spec', reason: 'spec' });
    await assert.rejects(m3.down(trx), /fails closed/);
  });
  await inRollback(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    for (const t of m3.TABLES) {
      if (t === 'LoyaltyStampEntry') for (const type of ['restore', 'reverse']) await trx(t).where({ entryType: type }).del();
      await trx(t).del();
    }
    await trx.raw('SET LOCAL session_replication_role = origin');
    await m5b.down(trx); // M5B builds on the rest
    await m4.down(trx); // M4 builds on M3, so it comes off first
    await m3.down(trx);
    for (const t of m3.NEW_TABLES) assert.equal(await trx.schema.hasTable(t), false, `${t} dropped`);
    assert.equal(await trx.schema.hasColumn('LoyaltyEnrolment', 'periodNo'), false);
    assert.equal(await trx.schema.hasColumn('LoyaltyStampEntry', 'via'), false);
    await m3.up(trx);
    await m4.up(trx);
    await m5b.up(trx);
    for (const t of m3.NEW_TABLES) assert.equal(await trx.schema.hasTable(t), true, `${t} recreated`);
  });
  for (const t of m3.NEW_TABLES) assert.ok(await db.schema.hasTable(t), `${t} still there after the rollback`);
});
