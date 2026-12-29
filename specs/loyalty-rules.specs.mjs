// FitFlex Rewards (Loyalty) · M1 — pure rules (src/shared/loyalty-rules.mjs) and flags. No database.
// Owner decisions D-R01..D-R16 (2026-12-16); docs/loyalty-m1-foundation.md.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as R from '../src/shared/loyalty-rules.mjs';
import { LOYALTY_FLAGS, loyaltyFlags, loyaltyOn, loyaltyStampsOn, loyaltyRedeemOn, loyaltyNotificationsOn,
  loyaltyPlatformMembersOn, loyaltySponsoredMembersOn, requireLoyalty } from '../src/shared/feature-flags.mjs';
import { GYM_STAFF_ACL_SCOPES } from '../src/services/owner-staff-service.mjs';
import { CHECKIN_SOURCE_VALUES } from '../src/shared/checkin-status.mjs';
import { SETTLEABLE_SUBSCRIPTION_TYPES } from '../src/shared/settlement-engine.mjs';

const require = createRequire(import.meta.url);
const migration = require('../db/migrations/20270309090000-loyalty-foundation.cjs');
const m2migration = require('../db/migrations/20270317090000-loyalty-campaign-management.cjs');
const m6amigration = require('../db/migrations/20270404090000-loyalty-redemption.cjs');

const ALL_ON = { loyalty: true, stamps: true, redeem: true, notifications: true, platformMembers: true, sponsoredMembers: true };
const PILOT = { loyalty: true, stamps: true };
const T0 = '2027-01-10T07:00:00.000Z'; // 10:00 EAT

beforeEach(() => { for (const f of LOYALTY_FLAGS) delete process.env[f]; });
afterEach(() => { for (const f of LOYALTY_FLAGS) delete process.env[f]; });

// ── Flags ─────────────────────────────────────────────────────────────────────

test('flags: every Loyalty switch is off by default', () => {
  assert.deepEqual(loyaltyFlags(), { loyalty: false, stamps: false, redeem: false, notifications: false, platformMembers: false, sponsoredMembers: false, campaigns: false, lifecycle: false, enrolment: false, reconciliation: false, adminReplay: false, welcomeCredits: false, issuance: false, corrections: false, autoEnable: false });
});

test('flags: every sub-switch needs the LOYALTY umbrella (precedence)', () => {
  for (const f of LOYALTY_FLAGS.filter(x => x !== 'LOYALTY')) process.env[f] = 'true';
  assert.equal(loyaltyOn(), false);
  for (const fn of [loyaltyStampsOn, loyaltyRedeemOn, loyaltyNotificationsOn, loyaltyPlatformMembersOn, loyaltySponsoredMembersOn]) assert.equal(fn(), false, fn.name);
  process.env.LOYALTY = '1';
  for (const fn of [loyaltyStampsOn, loyaltyRedeemOn, loyaltyNotificationsOn, loyaltyPlatformMembersOn, loyaltySponsoredMembersOn]) assert.equal(fn(), true, fn.name);
  process.env.LOYALTY = 'no';
  assert.equal(loyaltyFlags().stamps, false);
});

test('flags: the umbrella alone turns nothing else on; values other than true/1/on/yes are off', () => {
  process.env.LOYALTY = 'yes';
  assert.deepEqual(loyaltyFlags(), { loyalty: true, stamps: false, redeem: false, notifications: false, platformMembers: false, sponsoredMembers: false, campaigns: false, lifecycle: false, enrolment: false, reconciliation: false, adminReplay: false, welcomeCredits: false, issuance: false, corrections: false, autoEnable: false });
  process.env.LOYALTY = 'enabled';
  assert.equal(loyaltyOn(), false);
});

test('requireLoyalty: 404 feature_disabled while off, next() when on', () => {
  const res = { code: 0, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  let called = false;
  requireLoyalty({}, res, () => { called = true; });
  assert.equal(res.code, 404); assert.deepEqual(res.body, { error: 'feature_disabled' }); assert.equal(called, false);
  process.env.LOYALTY = 'true';
  requireLoyalty({}, res, () => { called = true; });
  assert.equal(called, true);
});

// ── Categories (D-R01, D-R02) ─────────────────────────────────────────────────

test('categories: derived from the check-in subscription type; unknown types have none', () => {
  const c = t => R.categoryOfCheckin({ subscriptionType: t });
  assert.equal(c('direct_sub'), 'direct');
  assert.equal(c('platform_pass'), 'platform_pass');
  assert.equal(c('roaming_topup'), 'platform_pass');
  assert.equal(c('b2b_benefit'), 'sponsored');
  assert.equal(c('trainer_pass'), 'trainer');
  assert.equal(c('trainer_home'), 'trainer');
  assert.equal(c(null), null);
  assert.equal(c('something_new'), null);
});

test('categories: pilot = direct only; platform and sponsored need their env switch; trainer never', () => {
  assert.deepEqual(R.platformCategories({}), ['direct']);
  assert.deepEqual(R.platformCategories({ platformMembers: true }), ['direct', 'platform_pass']);
  assert.deepEqual(R.platformCategories(ALL_ON), ['direct', 'platform_pass', 'sponsored']);
  assert.ok(!R.platformCategories(ALL_ON).includes('trainer'));
});

test('categories: a gym can narrow FitFlex\'s allowance but never widen it', () => {
  // Terms ask for platform_pass; env on; admin allowance only direct → refused.
  assert.deepEqual(R.effectiveCategories({ env: ALL_ON, allowedCategories: ['direct'], eligibleCategories: ['direct', 'platform_pass'] }), ['direct']);
  // Admin allows platform_pass but env is off → refused (env is the ceiling).
  assert.deepEqual(R.effectiveCategories({ env: PILOT, allowedCategories: ['direct', 'platform_pass'], eligibleCategories: ['direct', 'platform_pass'] }), ['direct']);
  // All three agree.
  assert.deepEqual(R.effectiveCategories({ env: ALL_ON, allowedCategories: ['direct', 'sponsored'], eligibleCategories: ['sponsored'] }), ['sponsored']);
  // Trainer: nothing can allow it.
  assert.deepEqual(R.effectiveCategories({ env: ALL_ON, allowedCategories: ['trainer'], eligibleCategories: ['trainer'] }), []);
});

test('sources: verified QR and browser only by default; manual and backfill excluded; the list matches check-in sources', () => {
  assert.deepEqual([...R.DEFAULT_QUALIFYING_SOURCES].sort(), ['gym_qr_by_member', 'member_qr_by_staff', 'web_gym_qr_by_member']);
  assert.ok(!R.DEFAULT_QUALIFYING_SOURCES.includes('owner_manual'));
  assert.ok(!R.DEFAULT_QUALIFYING_SOURCES.includes('admin_backfill'));
  for (const s of [...R.VERIFIED_SOURCES, R.MANUAL_SOURCE]) assert.ok(CHECKIN_SOURCE_VALUES.includes(s), s);
});

// ── Graphs ───────────────────────────────────────────────────────────────────

test('graphs: the rules and the database triggers allow exactly the same moves', () => {
  const pairs = moves => moves.map(([a, b]) => `${a}>${b}`).sort();
  // M2 replaced the campaign graph (closing, D-R19); the database holds the newest migration's copy.
  assert.deepEqual(pairs(R.CAMPAIGN_MOVES), pairs(m2migration.GRAPHS.CAMPAIGN_MOVES));
  assert.deepEqual(pairs(R.ENROLMENT_MOVES), pairs(migration.GRAPHS.ENROLMENT_MOVES));
  // M6a added redeemed → issued (approved corrections only, D-R47); the database holds that migration's copy.
  assert.deepEqual(pairs(R.REWARD_MOVES), pairs(m6amigration.GRAPHS.REWARD_MOVES));
  assert.deepEqual(pairs(R.REVIEW_MOVES), pairs(migration.GRAPHS.REVIEW_MOVES));
});

test('campaign transitions: approval is FitFlex only; activation and completion are the system\'s; invalid moves refused', () => {
  assert.deepEqual(R.checkCampaignMove({ from: 'draft', to: 'pending_approval', role: 'owner' }), { ok: true });
  assert.equal(R.checkCampaignMove({ from: 'draft', to: 'pending_approval', role: 'manager' }).error, 'role_not_allowed'); // D-R81 (M7-1A)
  assert.equal(R.checkCampaignMove({ from: 'draft', to: 'pending_approval', role: 'staff' }).error, 'role_not_allowed');
  assert.equal(R.checkCampaignMove({ from: 'pending_approval', to: 'scheduled', role: 'owner' }).error, 'role_not_allowed');
  assert.deepEqual(R.checkCampaignMove({ from: 'pending_approval', to: 'scheduled', role: 'admin' }), { ok: true });
  assert.equal(R.checkCampaignMove({ from: 'draft', to: 'active', role: 'admin' }).error, 'invalid_transition');
  assert.equal(R.checkCampaignMove({ from: 'draft', to: 'scheduled', role: 'admin' }).error, 'invalid_transition');
  assert.equal(R.checkCampaignMove({ from: 'completed', to: 'active', role: 'admin' }).error, 'invalid_transition');
  assert.equal(R.checkCampaignMove({ from: 'cancelled', to: 'draft', role: 'admin' }).error, 'invalid_transition');
  assert.equal(R.checkCampaignMove({ from: 'scheduled', to: 'active', role: 'owner' }).error, 'role_not_allowed');
  // M2: a campaign that ran ends through closing (D-R19); only the system finalises it.
  assert.equal(R.checkCampaignMove({ from: 'active', to: 'completed', role: 'system' }).error, 'invalid_transition');
  assert.equal(R.checkCampaignMove({ from: 'active', to: 'cancelled', role: 'owner' }).error, 'invalid_transition');
  assert.equal(R.checkCampaignMove({ from: 'active', to: 'closing', role: 'manager' }).error, 'role_not_allowed');
  assert.equal(R.checkCampaignMove({ from: 'closing', to: 'completed', role: 'admin' }).error, 'role_not_allowed');
});

test('campaign holds: an admin suspension is lifted only by an admin; a system hold by the system or an admin', () => {
  assert.equal(R.holdByOf('admin'), 'admin'); assert.equal(R.holdByOf('system'), 'system'); assert.equal(R.holdByOf('manager'), 'owner');
  assert.equal(R.checkCampaignMove({ from: 'paused', to: 'active', role: 'owner', holdBy: 'admin' }).error, 'admin_hold');
  assert.equal(R.checkCampaignMove({ from: 'paused', to: 'active', role: 'system', holdBy: 'admin' }).error, 'admin_hold');
  assert.deepEqual(R.checkCampaignMove({ from: 'paused', to: 'active', role: 'admin', holdBy: 'admin' }), { ok: true });
  assert.equal(R.checkCampaignMove({ from: 'paused', to: 'active', role: 'owner', holdBy: 'system' }).error, 'system_hold');
  assert.deepEqual(R.checkCampaignMove({ from: 'paused', to: 'active', role: 'owner', holdBy: 'owner' }), { ok: true });
});

test('enrolment, reward and review transitions: allowed moves and roles; everything else refused', () => {
  assert.deepEqual(R.checkEnrolmentMove({ from: 'active', to: 'left', role: 'member' }), { ok: true });
  assert.equal(R.checkEnrolmentMove({ from: 'left', to: 'active', role: 'member' }).error, 'invalid_transition');
  assert.equal(R.checkEnrolmentMove({ from: 'active', to: 'removed', role: 'owner' }).error, 'role_not_allowed');
  assert.deepEqual(R.checkRewardMove({ from: 'issued', to: 'redeemed', role: 'staff' }), { ok: true });
  assert.equal(R.checkRewardMove({ from: 'issued', to: 'redeemed', role: 'member' }).error, 'role_not_allowed');
  // M6a (D-R47): only FitFlex restores a redeemed reward, and the database also demands an approved correction.
  assert.deepEqual(R.checkRewardMove({ from: 'redeemed', to: 'issued', role: 'admin' }), { ok: true });
  assert.equal(R.checkRewardMove({ from: 'redeemed', to: 'issued', role: 'owner' }).error, 'role_not_allowed');
  assert.equal(R.checkRewardMove({ from: 'redeemed', to: 'released', role: 'admin' }).error, 'invalid_transition');
  assert.equal(R.checkRewardMove({ from: 'under_review', to: 'redeemed', role: 'owner' }).error, 'invalid_transition');
  assert.equal(R.checkRewardMove({ from: 'under_review', to: 'expired', role: 'system' }).error, 'invalid_transition');
  assert.equal(R.checkRewardMove({ from: 'reserved', to: 'redeemed', role: 'owner' }).error, 'invalid_transition');
  assert.equal(R.checkRewardMove({ from: 'issued', to: 'voided', role: 'owner' }).error, 'role_not_allowed');
  assert.deepEqual(R.checkReviewMove({ from: 'open', to: 'resolved', role: 'admin' }), { ok: true });
  assert.equal(R.checkReviewMove({ from: 'resolved', to: 'open', role: 'admin' }).error, 'invalid_transition');
});

// ── Existing rewards under each switch (§3.4) ─────────────────────────────────

test('redeemable: under_review, expired, not issued and the redeem switch block; campaign or gym state does not', () => {
  const now = new Date(T0);
  const issued = { status: 'issued', expiresAt: '2027-02-01T00:00:00Z' };
  assert.deepEqual(R.redeemable(issued, { now, env: { loyalty: true, redeem: true } }), { ok: true });
  assert.equal(R.redeemable(issued, { now, env: { loyalty: true, redeem: false } }).error, 'redemption_disabled');
  assert.equal(R.redeemable(issued, { now, env: { loyalty: false, redeem: true } }).error, 'redemption_disabled');
  assert.equal(R.redeemable({ ...issued, status: 'under_review' }, { now, env: { loyalty: true, redeem: true } }).error, 'under_review');
  assert.equal(R.redeemable({ ...issued, status: 'redeemed' }, { now, env: { loyalty: true, redeem: true } }).error, 'already_redeemed');
  assert.equal(R.redeemable({ status: 'reserved' }, { now, env: { loyalty: true, redeem: true } }).error, 'not_issued');
  assert.equal(R.redeemable({ ...issued, expiresAt: T0 }, { now, env: { loyalty: true, redeem: true } }).error, 'expired_reward');
  // A paused / completed campaign or a suspended partner is not an argument: the reward row carries no such state.
  assert.deepEqual(R.redeemable({ ...issued, campaignStatus: 'paused' }, { now, env: { loyalty: true, redeem: true } }), { ok: true });
});

test('expirable: only an issued reward past its expiry; never one under review', () => {
  assert.equal(R.expirable({ status: 'issued', expiresAt: '2027-01-01T00:00:00Z' }, new Date(T0)), true);
  assert.equal(R.expirable({ status: 'under_review', expiresAt: '2027-01-01T00:00:00Z' }, new Date(T0)), false);
  assert.equal(R.expirable({ status: 'issued', expiresAt: '2027-03-01T00:00:00Z' }, new Date(T0)), false);
});

// ── History (§3.2) ────────────────────────────────────────────────────────────

test('history: stateAt reads the newest event at or before the instant; ties break by id', () => {
  const ev = [
    { id: 'a', at: '2027-01-01T00:00:00Z', toState: 'enabled', data: { stampsEnabled: true, allowedCategories: ['direct'] } },
    { id: 'b', at: '2027-01-05T00:00:00Z', toState: 'disabled', data: {} },
    { id: 'c', at: '2027-01-08T00:00:00Z', toState: 'enabled', data: { stampsEnabled: false, allowedCategories: ['direct'] } },
    { id: 'd', at: '2027-01-09T00:00:00Z', toState: 'enabled', data: { stampsEnabled: true, allowedCategories: ['direct'] } },
  ];
  assert.equal(R.stateAt(ev, '2026-12-31T00:00:00Z', 'disabled').state, 'disabled');
  assert.equal(R.enablementAt(ev, '2027-01-03T00:00:00Z').enabled, true);
  assert.equal(R.enablementAt(ev, '2027-01-05T00:00:00Z').enabled, false, 'an event applies from its own instant');
  assert.equal(R.enablementAt(ev, '2027-01-08T12:00:00Z').stampsEnabled, false);
  assert.equal(R.enablementAt(ev, '2027-01-09T12:00:00Z').stampsEnabled, true);
  assert.deepEqual(R.enablementAt([], T0), { enabled: false, stampsEnabled: false, allowedCategories: [] });
  const tie = [{ id: 'x1', at: T0, toState: 'paused' }, { id: 'x2', at: T0, toState: 'active' }];
  assert.equal(R.stateAt(tie, T0).state, 'active');
});

test('history: rejoining keeps every period; the period covering the instant is found', () => {
  const en = [
    { id: 'e1', userId: 'u', campaignId: 'c', joinedAt: '2027-01-01T00:00:00Z', endedAt: '2027-01-05T00:00:00Z' },
    { id: 'e2', userId: 'u', campaignId: 'c', joinedAt: '2027-01-08T00:00:00Z', endedAt: null },
  ];
  assert.equal(R.enrolmentAt(en, { userId: 'u', campaignId: 'c', at: '2027-01-02T00:00:00Z' }).id, 'e1');
  assert.equal(R.enrolmentAt(en, { userId: 'u', campaignId: 'c', at: '2027-01-06T00:00:00Z' }), null, 'between periods: not enrolled');
  assert.equal(R.enrolmentAt(en, { userId: 'u', campaignId: 'c', at: '2027-01-05T00:00:00Z' }), null, 'the end instant is outside');
  assert.equal(R.enrolmentAt(en, { userId: 'u', campaignId: 'c', at: '2027-01-09T00:00:00Z' }).id, 'e2');
  assert.equal(R.enrolmentAt(en, { userId: 'other', campaignId: 'c', at: '2027-01-09T00:00:00Z' }), null);
});

// ── Stamp eligibility ────────────────────────────────────────────────────────

const campaign = { id: 'lcp_1', gymId: 'gym_A', startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-02-01T00:00:00Z' };
const campaignEvents = [{ id: 'c1', at: '2027-01-01T00:00:00Z', toState: 'active' }];
const terms = { qualifyingSources: [...R.DEFAULT_QUALIFYING_SOURCES], eligibleCategories: ['direct'] };
const enablementEvents = [{ id: 'g1', at: '2026-12-20T00:00:00Z', toState: 'enabled', data: { stampsEnabled: true, allowedCategories: ['direct'] } }];
const enrolment = { id: 'len_1', userId: 'usr_m', campaignId: 'lcp_1', joinedAt: '2027-01-02T00:00:00Z', endedAt: null };
const visit = (extra = {}) => ({ id: 'chk_1', memberId: 'usr_m', gymId: 'gym_A', timestamp: T0, status: 'valid', source: 'gym_qr_by_member', subscriptionType: 'direct_sub', businessDate: '2027-01-10', ...extra });
const decide = (over = {}) => R.stampDecision({ checkin: visit(), campaign, campaignEvents, terms, enrolment, enablementEvents, env: PILOT, ...over });

test('stamp: a verified QR visit by an enrolled direct member during an active campaign earns', () => {
  assert.deepEqual(decide(), { ok: true, category: 'direct', businessDate: '2027-01-10' });
  for (const source of R.VERIFIED_SOURCES) assert.equal(decide({ checkin: visit({ source }) }).ok, true, source);
});

test('stamp: platform and sponsored visits are excluded in the pilot, even if a gym or terms ask for them', () => {
  const t = { ...terms, eligibleCategories: ['direct', 'platform_pass', 'sponsored'] };
  const wide = [{ ...enablementEvents[0], data: { stampsEnabled: true, allowedCategories: ['direct', 'platform_pass', 'sponsored'] } }];
  assert.equal(decide({ checkin: visit({ subscriptionType: 'platform_pass' }), terms: t, enablementEvents: wide }).reason, 'category_not_eligible');
  assert.equal(decide({ checkin: visit({ subscriptionType: 'roaming_topup' }), terms: t, enablementEvents: wide }).reason, 'category_not_eligible');
  assert.equal(decide({ checkin: visit({ subscriptionType: 'b2b_benefit' }), terms: t, enablementEvents: wide }).reason, 'category_not_eligible');
  // Only with the env switch AND the admin allowance AND the terms:
  assert.equal(decide({ checkin: visit({ subscriptionType: 'platform_pass' }), terms: t, enablementEvents: wide, env: { ...PILOT, platformMembers: true } }).ok, true);
  assert.equal(decide({ checkin: visit({ subscriptionType: 'platform_pass' }), terms: t, env: { ...PILOT, platformMembers: true } }).reason, 'category_not_eligible', 'admin allowance still direct only');
});

test('stamp: manual owner check-ins, admin backfills and unknown sources never earn by default', () => {
  assert.equal(decide({ checkin: visit({ source: 'owner_manual' }) }).reason, 'source_not_qualifying');
  assert.equal(decide({ checkin: visit({ source: 'admin_backfill' }) }).reason, 'source_not_qualifying');
  assert.equal(decide({ checkin: visit({ source: null }) }).reason, 'source_not_qualifying');
});

test('stamp: trainer pass and trainer home entries never earn', () => {
  assert.equal(decide({ checkin: visit({ subscriptionType: 'trainer_pass' }) }).reason, 'trainer_excluded');
  assert.equal(decide({ checkin: visit({ subscriptionType: 'trainer_home' }) }).reason, 'trainer_excluded');
  assert.equal(decide({ checkin: visit({ subscriptionType: 'mystery' }) }).reason, 'category_unknown');
});

test('stamp: disputed, flagged and voided visits do not earn; another gym\'s visit does not earn', () => {
  for (const status of ['disputed', 'flagged', 'voided']) assert.equal(decide({ checkin: visit({ status }) }).reason, 'checkin_not_valid', status);
  assert.equal(decide({ checkin: visit({ gymId: 'gym_B' }) }).reason, 'wrong_gym');
});

test('stamp: no retroactive stamps — a visit before joining, between periods or after leaving does not earn (D-R05)', () => {
  assert.equal(decide({ checkin: visit({ timestamp: '2027-01-01T12:00:00Z' }) }).reason, 'not_enrolled_at_visit');
  assert.equal(decide({ enrolment: { ...enrolment, endedAt: '2027-01-09T00:00:00Z' } }).reason, 'not_enrolled_at_visit');
  assert.equal(decide({ enrolment: { ...enrolment, userId: 'usr_other' } }).reason, 'not_enrolled_at_visit');
  assert.equal(decide({ enrolment: null }).reason, 'not_enrolled_at_visit');
});

test('stamp: campaign window boundaries and pause history are judged at the visit time', () => {
  const at = ts => decide({ checkin: visit({ timestamp: ts }), enrolment: { ...enrolment, joinedAt: '2026-12-25T00:00:00Z' } });
  assert.equal(at('2027-01-01T00:00:00.000Z').ok, true, 'start instant is inside');
  assert.equal(at('2026-12-31T23:59:59.999Z').reason, 'campaign_not_active_at_visit');
  assert.equal(at('2027-01-31T23:59:59.999Z').ok, true);
  assert.equal(at('2027-02-01T00:00:00.000Z').reason, 'campaign_not_active_at_visit', 'end instant is outside');
  const paused = [...campaignEvents, { id: 'c2', at: '2027-01-09T00:00:00Z', toState: 'paused' }, { id: 'c3', at: '2027-01-11T00:00:00Z', toState: 'active' }];
  assert.equal(decide({ campaignEvents: paused }).reason, 'campaign_not_active_at_visit', 'paused on the visit day');
  assert.equal(decide({ campaignEvents: paused, checkin: visit({ timestamp: '2027-01-12T07:00:00Z', businessDate: '2027-01-12' }) }).ok, true, 'after resuming');
});

test('stamp: a gym disabled or with stamps paused at the visit time does not earn, even if re-enabled later', () => {
  const ev = [...enablementEvents,
    { id: 'g2', at: '2027-01-09T00:00:00Z', toState: 'enabled', data: { stampsEnabled: false, allowedCategories: ['direct'] } },
    { id: 'g3', at: '2027-01-11T00:00:00Z', toState: 'enabled', data: { stampsEnabled: true, allowedCategories: ['direct'] } }];
  assert.equal(decide({ enablementEvents: ev }).reason, 'stamps_paused_at_visit');
  const off = [...enablementEvents, { id: 'g2', at: '2027-01-09T00:00:00Z', toState: 'disabled', data: {} }];
  assert.equal(decide({ enablementEvents: off }).reason, 'gym_not_enabled_at_visit');
  assert.equal(decide({ enablementEvents: [] }).reason, 'gym_not_enabled_at_visit');
});

test('stamp: processing paused (LOYALTY_STAMPS off) is a retry, not a refusal; processed later the visit is judged as of its time', () => {
  assert.deepEqual(decide({ env: { loyalty: true, stamps: false } }), { ok: false, reason: 'processing_paused', retry: true });
  assert.deepEqual(decide({ env: { loyalty: false, stamps: true } }), { ok: false, reason: 'processing_paused', retry: true });
  // Weeks later, nothing about "now" changes the answer.
  assert.equal(decide().ok, true);
});

test('stamp: one stamp per enrolment per EAT day', () => {
  assert.equal(decide({ liveEarnDays: new Set(['2027-01-10']) }).reason, 'daily_cap');
  assert.equal(decide({ liveEarnDays: new Set(['2027-01-09']) }).ok, true);
  // businessDate missing: computed in EAT (21:30 UTC on the 9th is the 10th in Dar es Salaam).
  assert.equal(decide({ checkin: visit({ timestamp: '2027-01-09T21:30:00Z', businessDate: null }) }).businessDate, '2027-01-10');
});

test('ledger views: live count, standing entries and live days follow reversals and restores exactly once', () => {
  const entries = [
    { id: 's1', entryType: 'earn', delta: 1, checkinId: 'k1', businessDate: '2027-01-10' },
    { id: 's2', entryType: 'earn', delta: 1, checkinId: 'k2', businessDate: '2027-01-11' },
    { id: 's3', entryType: 'reverse', delta: -1, checkinId: 'k2', reversesEntryId: 's2' },
    { id: 's4', entryType: 'restore', delta: 1, checkinId: 'k2', restoresEntryId: 's3' },
    { id: 's5', entryType: 'earn', delta: 1, checkinId: 'k3', businessDate: '2027-01-12' },
    { id: 's6', entryType: 'reverse', delta: -1, checkinId: 'k3', reversesEntryId: 's5' },
  ];
  assert.equal(R.liveStamps(entries), 2);
  assert.deepEqual(R.standingEntries(entries).map(e => e.id).sort(), ['s1', 's4']);
  assert.deepEqual([...R.liveEarnDaysOf(entries)].sort(), ['2027-01-10', '2027-01-11']);
});

// ── Reversal → reward (D-R06) ─────────────────────────────────────────────────

test('reversal effect: short of the threshold → under_review; still enough → nothing; redeemed → investigation only', () => {
  assert.deepEqual(R.rewardEffectOfReversal({ reward: { status: 'issued' }, liveAfter: 9, stampsRequired: 10 }), { toStatus: 'under_review', reviewKind: 'stamp_reversed_before_redemption' });
  assert.equal(R.rewardEffectOfReversal({ reward: { status: 'issued' }, liveAfter: 10, stampsRequired: 10 }), null);
  assert.deepEqual(R.rewardEffectOfReversal({ reward: { status: 'redeemed' }, liveAfter: 3, stampsRequired: 10 }), { toStatus: null, reviewKind: 'stamp_reversed_after_redemption' });
  assert.equal(R.rewardEffectOfReversal({ reward: { status: 'reserved' }, liveAfter: 3, stampsRequired: 10 }), null);
});

test('review resolutions: fit the kind, need a reason; a redeemed reward is never undone', () => {
  assert.deepEqual(R.checkResolution({ kind: 'stamp_reversed_before_redemption', resolution: 'reinstated', reason: 'visit reinstated' }), { ok: true, rewardStatus: 'issued' });
  assert.deepEqual(R.checkResolution({ kind: 'stamp_reversed_before_redemption', resolution: 'voided', reason: 'fraud confirmed' }), { ok: true, rewardStatus: 'voided' });
  assert.equal(R.checkResolution({ kind: 'stamp_reversed_before_redemption', resolution: 'voided', reason: ' ' }).error, 'reason_required');
  assert.equal(R.checkResolution({ kind: 'stamp_reversed_after_redemption', resolution: 'voided', reason: 'nope' }).error, 'resolution_not_allowed');
  assert.deepEqual(R.checkResolution({ kind: 'stamp_reversed_after_redemption', resolution: 'no_action', reason: 'investigated' }), { ok: true, rewardStatus: null });
  assert.equal(R.checkResolution({ kind: 'bogus', resolution: 'kept', reason: 'xxx' }).error, 'invalid_kind');
});

test('review expiry protection: the member keeps the time left when the review opened, at least 7 days, from resolution', () => {
  const day = 86_400_000;
  const openedAt = '2027-01-10T00:00:00Z';
  const resolvedAt = '2027-01-20T00:00:00Z';
  const keep = R.expiryAfterReview({ expiresAtOpen: '2027-01-30T00:00:00Z', openedAt, resolvedAt });
  assert.equal(+keep, Date.parse(resolvedAt) + 20 * day);
  const floor = R.expiryAfterReview({ expiresAtOpen: '2027-01-11T00:00:00Z', openedAt, resolvedAt });
  assert.equal(+floor, Date.parse(resolvedAt) + 7 * day);
  assert.equal(+R.reviewDeadline(openedAt), Date.parse(openedAt) + 14 * day);
});

// ── Terms (FR-01, D-R13, D-R15) ──────────────────────────────────────────────

const goodTerms = () => ({
  name: { en: 'Visit 10 times', sw: '[SW-PENDING] Tembelea mara 10' }, description: { en: 'Come in, collect stamps.', sw: '[SW-PENDING] Kusanya mihuri.' },
  rewardName: { en: 'Free smoothie', sw: '[SW-PENDING] Smoothie bure' }, rewardDescription: { en: 'One smoothie at the bar.', sw: '[SW-PENDING] Smoothie moja.' },
  terms: { en: 'One per member.', sw: '[SW-PENDING] Moja kwa kila mwanachama.' },
  stampsRequired: 10, rewardValidityDays: 30, estimatedCostTzs: 5000, inventoryTotal: 50,
  startsAt: '2027-01-15T00:00:00Z', endsAt: '2027-04-15T00:00:00Z',
});
const NOW = new Date('2027-01-10T00:00:00Z');

test('terms: a valid pilot campaign passes with the defaults (verified sources, direct, in-kind)', () => {
  const r = R.validateTerms(goodTerms(), { env: PILOT, now: NOW });
  assert.ok(r.values, JSON.stringify(r.fields));
  assert.deepEqual(r.values.eligibleCategories, ['direct']);
  assert.deepEqual(r.values.qualifyingSources, [...R.DEFAULT_QUALIFYING_SOURCES]);
  assert.equal(r.values.rewardType, 'in_kind');
});

test('terms: limits, bilingual text, window, in-kind only, manual and trainer refused', () => {
  const codes = b => (R.validateTerms(b, { env: PILOT, now: NOW }).fields || []).map(f => `${f.path}:${f.code}`);
  assert.deepEqual(codes({ ...goodTerms(), stampsRequired: 1 }), ['stampsRequired:out_of_range']);
  assert.deepEqual(codes({ ...goodTerms(), stampsRequired: 51 }), ['stampsRequired:out_of_range']);
  assert.deepEqual(codes({ ...goodTerms(), rewardValidityDays: 0 }), ['rewardValidityDays:out_of_range']);
  assert.deepEqual(codes({ ...goodTerms(), inventoryTotal: 0 }), ['inventoryTotal:out_of_range']);
  assert.deepEqual(codes({ ...goodTerms(), estimatedCostTzs: 1.5 }), ['estimatedCostTzs:out_of_range']);
  assert.deepEqual(codes({ ...goodTerms(), rewardName: { en: 'Smoothie' } }), ['rewardName:en_and_sw_required']);
  assert.deepEqual(codes({ ...goodTerms(), rewardType: 'cash' }), ['rewardType:not_allowed']);
  assert.deepEqual(codes({ ...goodTerms(), rewardType: 'guest_pass' }), ['rewardType:not_allowed']);
  assert.deepEqual(codes({ ...goodTerms(), qualifyingSources: ['owner_manual'] }), ['qualifyingSources:manual_not_allowed']);
  assert.deepEqual(codes({ ...goodTerms(), qualifyingSources: ['admin_backfill'] }), ['qualifyingSources:invalid']);
  assert.deepEqual(codes({ ...goodTerms(), eligibleCategories: ['trainer'] }), ['eligibleCategories:trainer_excluded']);
  assert.deepEqual(codes({ ...goodTerms(), eligibleCategories: ['platform_pass'] }), ['eligibleCategories:category_not_allowed']);
  assert.deepEqual(codes({ ...goodTerms(), endsAt: '2027-01-14T00:00:00Z' }), ['endsAt:before_start']);
  assert.deepEqual(codes({ ...goodTerms(), endsAt: '2028-01-20T00:00:00Z' }), ['endsAt:too_long']);
  assert.deepEqual(codes({ ...goodTerms(), startsAt: '2027-01-01T00:00:00Z' }), ['startsAt:in_past']);
  // Manual visits only by explicit FitFlex configuration (D-R04):
  assert.ok(R.validateTerms({ ...goodTerms(), qualifyingSources: ['owner_manual', 'gym_qr_by_member'] }, { env: PILOT, now: NOW, allowManual: true }).values);
});

test('terms: material changes need re-approval; wording of the name or description does not (D-R13)', () => {
  const a = { ...goodTerms(), eligibleCategories: ['direct'], qualifyingSources: ['gym_qr_by_member', 'member_qr_by_staff'] };
  assert.deepEqual(R.materialChanges(a, { name: { en: 'New name', sw: 'x' }, description: { en: 'y', sw: 'y' } }), []);
  assert.deepEqual(R.materialChanges(a, { stampsRequired: 12 }), ['stampsRequired']);
  assert.deepEqual(R.materialChanges(a, { qualifyingSources: ['member_qr_by_staff', 'gym_qr_by_member'] }), [], 'order does not matter');
  assert.deepEqual(R.materialChanges(a, { rewardValidityDays: 20, rewardName: { en: 'Towel', sw: 'Taulo' } }).sort(), ['rewardName', 'rewardValidityDays']);
});

// ── Inventory (D-R08) ─────────────────────────────────────────────────────────

test('inventory breakdown: every bucket, available capacity and the invariant', () => {
  const rewards = ['reserved', 'reserved', 'issued', 'under_review', 'redeemed', 'released', 'expired', 'voided'].map(status => ({ status }));
  const v = R.inventoryBreakdown({ inventoryTotal: 6, rewards, committedCount: 5 });
  assert.deepEqual(v, { total: 6, reservedProgressing: 2, issuedOutstanding: 1, underReview: 1, redeemed: 1, released: 1, expired: 1, voided: 1, committed: 5, available: 1, ok: true });
  assert.equal(R.inventoryBreakdown({ inventoryTotal: 6, rewards, committedCount: 4 }).ok, false, 'counter drift is reported');
  assert.equal(R.inventoryBreakdown({ inventoryTotal: 4, rewards }).ok, false, 'over-committed is reported');
});

test('inventory changes: can rise, never below what is committed', () => {
  assert.deepEqual(R.checkInventoryChange({ next: 10, committed: 5 }), { ok: true });
  assert.deepEqual(R.checkInventoryChange({ next: 5, committed: 5 }), { ok: true });
  assert.deepEqual(R.checkInventoryChange({ next: 4, committed: 5 }), { ok: false, error: 'below_committed', committed: 5 });
  assert.equal(R.checkInventoryChange({ next: 0, committed: 0 }).error, 'out_of_range');
});

// ── EAT dates ─────────────────────────────────────────────────────────────────

test('EAT days: 20:59:59Z is still today, 21:00Z is tomorrow in Dar es Salaam', () => {
  assert.equal(R.eatDay('2027-01-09T20:59:59.999Z'), '2027-01-09');
  assert.equal(R.eatDay('2027-01-09T21:00:00.000Z'), '2027-01-10');
  assert.deepEqual(R.eatDayBounds('2027-01-10'), { start: new Date('2027-01-09T21:00:00Z'), end: new Date('2027-01-10T21:00:00Z') });
});

test('EAT months: month and year turn at 21:00Z on the last UTC day; February in a non-leap year', () => {
  assert.equal(R.eatMonth('2026-12-31T20:59:59Z'), '2026-12');
  assert.equal(R.eatMonth('2026-12-31T21:00:00Z'), '2027-01');
  assert.deepEqual(R.eatMonthBounds('2027-02'), { start: new Date('2027-01-31T21:00:00Z'), end: new Date('2027-02-28T21:00:00Z') });
  assert.deepEqual(R.eatMonthBounds('2026-12'), { start: new Date('2026-11-30T21:00:00Z'), end: new Date('2026-12-31T21:00:00Z') });
  assert.equal(R.LOYALTY_TIME_ZONE, 'Africa/Dar_es_Salaam');
});

// ── Capabilities and staff scopes (D-R11) ─────────────────────────────────────

test('roles: owner, manager (loyalty_manage), staff (loyalty_redeem); existing staff have no Loyalty role', () => {
  assert.equal(R.gymLoyaltyRole({ userType: 'gym_operator' }), 'owner');
  assert.equal(R.gymLoyaltyRole({ userType: 'gym_staff', aclPermissions: ['checkins', 'loyalty_manage'] }), 'manager');
  assert.equal(R.gymLoyaltyRole({ userType: 'gym_staff', aclPermissions: ['loyalty_redeem'] }), 'staff');
  assert.equal(R.gymLoyaltyRole({ userType: 'gym_staff', aclPermissions: ['members', 'checkins', 'payments', 'trainers', 'gyms', 'shop', 'communications'] }), null);
  assert.equal(R.gymLoyaltyRole({ userType: 'member' }), null);
  assert.equal(R.gymLoyaltyRole({ userType: 'admin' }), null);
});

test('capabilities: ordinary staff only redeem; managers manage; approvals, adjustments and reviews are FitFlex\'s', () => {
  assert.equal(R.can('staff', 'reward.redeem'), true);
  assert.equal(R.can('manager', 'reward.redeem'), false, 'D-R119: managing never implies redeeming');
  for (const cap of ['campaign.manage', 'campaign.inventory', 'participants.view', 'report.view', 'stamps.adjust', 'campaign.cancel']) assert.equal(R.can('staff', cap), false, cap);
  assert.equal(R.can('manager', 'campaign.manage'), true);
  assert.equal(R.can('manager', 'campaign.cancel'), false);
  assert.equal(R.can('owner', 'campaign.approve'), false);
  assert.equal(R.can('admin', 'campaign.approve'), true);
  assert.equal(R.can('admin', 'reward.redeem'), false);
  assert.equal(R.can('owner', 'stamps.adjust'), false);
  assert.equal(R.can('owner', 'gym.enable'), false);
});

test('staff scopes: every existing scope is unchanged and in place; the two Loyalty scopes are added', () => {
  assert.deepEqual(GYM_STAFF_ACL_SCOPES.slice(0, 7), ['members', 'checkins', 'payments', 'trainers', 'gyms', 'shop', 'communications']);
  assert.deepEqual(GYM_STAFF_ACL_SCOPES.slice(7), [R.STAFF_SCOPE_REDEEM, R.STAFF_SCOPE_MANAGE]);
});

// ── Financial isolation (pure part) ──────────────────────────────────────────

test('financial isolation: settlement still pays only platform_pass and b2b_benefit, and direct (the pilot category) is never settleable', () => {
  assert.deepEqual([...SETTLEABLE_SUBSCRIPTION_TYPES].sort(), ['b2b_benefit', 'platform_pass']);
  assert.ok(!SETTLEABLE_SUBSCRIPTION_TYPES.includes('direct_sub'));
});
