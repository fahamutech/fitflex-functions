// FitFlex Rewards (Loyalty) · M2 — pure rules: expiry protection (D-R17), hold kinds and redemption (D-R18),
// finalisation readiness (D-R19), inactivity reporting (D-R20), historical eligibility, change policy, terms limits,
// EAT windows and the M2 campaign graph. No database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../src/shared/loyalty-rules.mjs';
import { normaliseWindow } from '../src/services/loyalty-campaign-service.mjs';

const DAY = 86_400_000;
const d = s => new Date(s);
const iso = v => new Date(v).toISOString();

// ── D-R17 expiry protection ──────────────────────────────────────────────────

test('expiry: an interruption gives back the time left when it began, and at least 7 days after it ends', () => {
  const base = { originalExpiresAt: '2027-01-10T00:00:00Z', issuedAt: '2027-01-01T00:00:00Z' };
  // 5 days left at the start → 5 < 7, so 7 days after restoration.
  assert.equal(iso(R.protectedExpiry({ ...base, interruptions: [{ startedAt: '2027-01-05T00:00:00Z', endedAt: '2027-01-20T00:00:00Z' }] }).expiresAt), '2027-01-27T00:00:00.000Z');
  // 8 days left → 8 days after restoration.
  assert.equal(iso(R.protectedExpiry({ ...base, interruptions: [{ startedAt: '2027-01-02T00:00:00Z', endedAt: '2027-01-03T00:00:00Z' }] }).expiresAt), '2027-01-11T00:00:00.000Z');
});

test('expiry: overlapping interruptions are merged and extend once; repeating the computation never extends twice', () => {
  const base = { originalExpiresAt: '2027-01-10T00:00:00Z', issuedAt: '2027-01-01T00:00:00Z' };
  const periods = [
    { startedAt: '2027-01-05T00:00:00Z', endedAt: '2027-01-15T00:00:00Z' },
    { startedAt: '2027-01-08T00:00:00Z', endedAt: '2027-01-20T00:00:00Z' },
    { startedAt: '2027-01-05T00:00:00Z', endedAt: '2027-01-15T00:00:00Z' }, // the same period recorded twice
  ];
  const a = R.protectedExpiry({ ...base, interruptions: periods });
  const b = R.protectedExpiry({ ...base, interruptions: [...periods].reverse() });
  assert.equal(iso(a.expiresAt), '2027-01-27T00:00:00.000Z');
  assert.equal(iso(b.expiresAt), iso(a.expiresAt));
  assert.equal(a.applied.length, 1);
  assert.equal(R.interruptionBasisKey(a.applied), R.interruptionBasisKey(b.applied));
  assert.equal(R.mergeInterruptions(periods).length, 1);
});

test('expiry: a reward that legitimately expired before the interruption is not brought back; pre-issue time does not count', () => {
  const base = { originalExpiresAt: '2027-01-10T00:00:00Z', issuedAt: '2027-01-01T00:00:00Z' };
  assert.equal(iso(R.protectedExpiry({ ...base, interruptions: [{ startedAt: '2027-01-11T00:00:00Z', endedAt: '2027-01-20T00:00:00Z' }] }).expiresAt), '2027-01-10T00:00:00.000Z');
  assert.equal(iso(R.protectedExpiry({ ...base, interruptions: [{ startedAt: '2027-01-10T00:00:00Z', endedAt: '2027-01-20T00:00:00Z' }] }).expiresAt), '2027-01-10T00:00:00.000Z');
  // Began before issue: counted from issue (9 days left) → 9 days after it ends.
  assert.equal(iso(R.protectedExpiry({ ...base, interruptions: [{ startedAt: '2026-12-20T00:00:00Z', endedAt: '2027-01-02T00:00:00Z' }] }).expiresAt), '2027-01-11T00:00:00.000Z');
  // Ended before issue: nothing.
  assert.equal(R.protectedExpiry({ ...base, interruptions: [{ startedAt: '2026-12-01T00:00:00Z', endedAt: '2026-12-02T00:00:00Z' }] }).applied.length, 0);
});

test('expiry: sequential interruptions chain; an open interruption freezes expiry until it ends', () => {
  const base = { originalExpiresAt: '2027-01-10T00:00:00Z', issuedAt: '2027-01-01T00:00:00Z' };
  const two = R.protectedExpiry({ ...base, interruptions: [
    { startedAt: '2027-01-02T00:00:00Z', endedAt: '2027-01-03T00:00:00Z' }, // 8 left → 2027-01-11
    { startedAt: '2027-01-09T00:00:00Z', endedAt: '2027-01-30T00:00:00Z' }, // 2 left → 7 min → 2027-02-06
  ] });
  assert.equal(iso(two.expiresAt), '2027-02-06T00:00:00.000Z');
  assert.equal(two.applied.length, 2);
  const open = R.protectedExpiry({ ...base, interruptions: [{ startedAt: '2027-01-05T00:00:00Z', endedAt: null }] });
  assert.equal(open.open, true);
  assert.equal(iso(open.expiresAt), '2027-01-10T00:00:00.000Z', 'kept, but not expirable while open');
});

// ── D-R18 holds ───────────────────────────────────────────────────────────────

test('holds: voluntary pause allows redemption; fraud, safety, closure (and, pending the founder, commercial/admin) block it', () => {
  assert.deepEqual([...R.HOLD_KINDS].sort(), Object.keys(R.HOLD_REDEMPTION).sort());
  assert.equal(R.holdBlocksRedemption('voluntary'), false);
  for (const k of ['suspected_fraud', 'safety_compliance', 'permanent_closure', 'commercial_restriction', 'admin_suspension']) assert.equal(R.holdBlocksRedemption(k), true, k);
  assert.ok(!R.ADMIN_HOLD_KINDS.includes('voluntary'));
  assert.equal(R.checkCampaignMove({ from: 'paused', to: 'active', role: 'admin', holdBy: 'admin', holdKind: 'permanent_closure' }).error, 'closure_permanent');
  assert.equal(R.checkCampaignMove({ from: 'paused', to: 'active', role: 'owner', holdBy: 'admin', holdKind: 'admin_suspension' }).error, 'admin_hold');
  assert.equal(R.checkCampaignMove({ from: 'paused', to: 'active', role: 'manager', holdBy: 'system', holdKind: 'commercial_restriction' }).error, 'system_hold');
  assert.deepEqual(R.checkCampaignMove({ from: 'paused', to: 'active', role: 'manager', holdBy: 'owner', holdKind: 'voluntary' }), { ok: true });
});

// ── D-R19 graph and finalisation ─────────────────────────────────────────────

test('graph: a campaign that ran ends only through closing; only the system finalises; cancelling a draft is owner/admin', () => {
  for (const from of ['active', 'paused']) for (const to of ['completed', 'cancelled']) assert.equal(R.checkCampaignMove({ from, to, role: 'system' }).error, 'invalid_transition', `${from}→${to}`);
  assert.deepEqual(R.checkCampaignMove({ from: 'active', to: 'closing', role: 'system' }), { ok: true });
  assert.deepEqual(R.checkCampaignMove({ from: 'paused', to: 'closing', role: 'owner' }), { ok: true });
  assert.equal(R.checkCampaignMove({ from: 'closing', to: 'completed', role: 'admin' }).error, 'role_not_allowed');
  assert.deepEqual(R.checkCampaignMove({ from: 'closing', to: 'completed', role: 'system' }), { ok: true });
  assert.equal(R.checkCampaignMove({ from: 'closing', to: 'active', role: 'admin' }).error, 'invalid_transition');
  // M7-1A (D-R93): the graph lets a manager cancel a draft only as a discard; the service limits it to their own never-submitted original draft.
  assert.deepEqual(R.checkCampaignMove({ from: 'draft', to: 'cancelled', role: 'manager' }), { ok: true });
  assert.equal(R.checkCampaignMove({ from: 'draft', to: 'cancelled', role: 'staff' }).error, 'role_not_allowed');
  assert.ok(!R.LIVE_CAMPAIGN_STATUSES.includes('closing'));
});

test('finalisation: needs a finished, finalisable run covering the whole window, started after the cut-off', () => {
  const campaign = { id: 'c1', status: 'closing', startsAt: '2027-01-01T00:00:00Z', attendanceCutoffAt: '2027-02-01T00:00:00Z' };
  const run = { campaignId: 'c1', status: 'finished', finalisable: true, openItems: 0, windowFrom: '2027-01-01T00:00:00Z', windowTo: '2027-02-01T00:00:00Z', startedAt: '2027-02-01T00:15:00Z' };
  assert.deepEqual(R.finalisationReady({ campaign, run }), { ok: true });
  assert.equal(R.finalisationReady({ campaign, run: null }).error, 'awaiting_reconciliation');
  assert.equal(R.finalisationReady({ campaign: { ...campaign, status: 'active' }, run }).error, 'not_closing');
  assert.equal(R.finalisationReady({ campaign, run: { ...run, status: 'running' } }).error, 'run_not_finished');
  assert.equal(R.finalisationReady({ campaign, run: { ...run, openItems: 1 } }).error, 'open_items');
  assert.equal(R.finalisationReady({ campaign, run: { ...run, windowTo: '2027-01-31T00:00:00Z' } }).error, 'window_not_covered');
  assert.equal(R.finalisationReady({ campaign, run: { ...run, startedAt: '2027-01-31T23:59:00Z' } }).error, 'run_before_cutoff');
  assert.equal(R.finalisationReady({ campaign, run: { ...run, campaignId: 'c2' } }).error, 'run_other_campaign');
});

test('delayed attendance (D-R19 example): the 10th visit at 23:55 EAT on the last day still counts when processed at 00:15', () => {
  // Campaign ends at midnight EAT 2027-03-01 (= 2027-02-28T21:00Z); the visit is at 23:55 EAT on the last day.
  const endsAt = R.eatDayBounds('2027-02-28').end;
  const campaign = { id: 'c1', gymId: 'g1', startsAt: '2027-02-01T00:00:00Z', endsAt, attendanceCutoffAt: endsAt };
  const events = [{ id: 'e1', at: '2027-02-01T00:00:00Z', toState: 'active' }, { id: 'e2', at: endsAt.toISOString(), toState: 'closing' }];
  const visit = new Date(+endsAt - 5 * 60_000);
  assert.equal(R.campaignActiveAt({ campaign, events, at: visit }), true);
  assert.equal(R.campaignActiveAt({ campaign, events, at: new Date(+endsAt + 60_000) }), false, 'after the cut-off never counts');
  const checkin = { id: 'chk', gymId: 'g1', memberId: 'u1', timestamp: visit.toISOString(), source: 'gym_qr_by_member', subscriptionType: 'direct_sub', status: 'valid' };
  const ok = R.stampDecision({
    checkin, campaign, campaignEvents: events, terms: { qualifyingSources: R.VERIFIED_SOURCES, eligibleCategories: ['direct'] },
    enrolment: { userId: 'u1', campaignId: 'c1', joinedAt: '2027-02-02T00:00:00Z', endedAt: null },
    enablementEvents: [{ id: 'n1', at: '2027-01-01T00:00:00Z', toState: 'enabled', data: { stampsEnabled: true, allowedCategories: ['direct'] } }],
    env: { loyalty: true, stamps: true }, platformEvents: [{ id: 'p1', at: '2027-01-01T00:00:00Z', toState: 'on', data: { loyalty: true, stamps: true } }],
  });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.businessDate, '2027-02-28');
});

test('cancellation: attendance after the cut-off never counts even inside the original window', () => {
  const campaign = { id: 'c1', startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-12-01T00:00:00Z', attendanceCutoffAt: '2027-03-01T10:00:00Z' };
  const events = [{ id: 'e1', at: '2027-01-01T00:00:00Z', toState: 'active' }, { id: 'e2', at: '2027-03-01T10:00:00Z', toState: 'closing' }];
  assert.equal(R.campaignActiveAt({ campaign, events, at: '2027-03-01T09:59:00Z' }), true);
  assert.equal(R.campaignActiveAt({ campaign, events, at: '2027-03-01T10:01:00Z' }), false);
});

// ── Historical eligibility (M1 follow-up) ─────────────────────────────────────

test('eligibility at the visit: programme off, processing paused, gym stamps off, campaign paused, category off and partner restriction are told apart', () => {
  const campaign = { id: 'c1', gymId: 'g1', startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-12-01T00:00:00Z' };
  const enrolment = { userId: 'u1', campaignId: 'c1', joinedAt: '2027-01-01T00:00:00Z', endedAt: null };
  const terms = { qualifyingSources: R.VERIFIED_SOURCES, eligibleCategories: ['direct', 'platform_pass'] };
  const enabled = [{ id: 'n1', at: '2027-01-01T00:00:00Z', toState: 'enabled', data: { stampsEnabled: true, allowedCategories: ['direct', 'platform_pass'] } }];
  const active = [{ id: 'e1', at: '2027-01-01T00:00:00Z', toState: 'active' }];
  const platformOn = [{ id: 'p1', at: '2027-01-01T00:00:00Z', toState: 'on', data: { loyalty: true, stamps: true, platformMembers: true } }];
  const visit = (at, extra = {}) => ({ id: `chk_${at}`, gymId: 'g1', memberId: 'u1', timestamp: at, source: 'gym_qr_by_member', subscriptionType: 'direct_sub', status: 'valid', ...extra });
  const decide = (at, over = {}) => R.stampDecision({ checkin: visit(at, over.checkin), campaign, campaignEvents: over.campaignEvents ?? active, terms, enrolment,
    enablementEvents: over.enablementEvents ?? enabled, env: over.env ?? { loyalty: true, stamps: true }, platformEvents: over.platformEvents ?? platformOn });

  assert.equal(decide('2027-02-01T10:00:00Z').ok, true);
  // Processing paused NOW → retry later (not a disqualification).
  assert.deepEqual(decide('2027-02-01T10:00:00Z', { env: { loyalty: true, stamps: false } }), { ok: false, reason: 'processing_paused', retry: true });
  // Programme off AT THE VISIT → never.
  const offThenOn = [{ id: 'p1', at: '2027-01-01T00:00:00Z', toState: 'on', data: { loyalty: true, stamps: true } }, { id: 'p2', at: '2027-02-01T00:00:00Z', toState: 'off', data: { loyalty: false } }, { id: 'p3', at: '2027-02-05T00:00:00Z', toState: 'on', data: { loyalty: true, stamps: true } }];
  assert.equal(decide('2027-02-02T10:00:00Z', { platformEvents: offThenOn }).reason, 'programme_off_at_visit');
  assert.equal(decide('2027-02-06T10:00:00Z', { platformEvents: offThenOn }).ok, true);
  // Stamp processing was off at the visit but is on now: the visit still earns.
  const stampsOffThen = [{ id: 'p1', at: '2027-01-01T00:00:00Z', toState: 'on', data: { loyalty: true, stamps: false } }];
  assert.equal(decide('2027-02-01T10:00:00Z', { platformEvents: stampsOffThen }).ok, true);
  // Gym stamping off at the visit.
  assert.equal(decide('2027-02-01T10:00:00Z', { enablementEvents: [...enabled, { id: 'n2', at: '2027-01-15T00:00:00Z', toState: 'enabled', data: { stampsEnabled: false, allowedCategories: ['direct'] } }] }).reason, 'stamps_paused_at_visit');
  // Category switch off at the visit (platform_pass visit while LOYALTY_PLATFORM_MEMBERS was off).
  const ppOff = [{ id: 'p1', at: '2027-01-01T00:00:00Z', toState: 'on', data: { loyalty: true, stamps: true, platformMembers: false } }];
  assert.equal(decide('2027-02-01T10:00:00Z', { platformEvents: ppOff, checkin: { subscriptionType: 'platform_pass' } }).reason, 'category_not_eligible');
  // Partner paused voluntarily vs FitFlex/system restriction.
  const paused = holdBy => [...active, { id: 'e2', at: '2027-01-20T00:00:00Z', toState: 'paused', data: { holdBy } }];
  assert.equal(decide('2027-02-01T10:00:00Z', { campaignEvents: paused('owner') }).reason, 'campaign_not_active_at_visit');
  assert.equal(decide('2027-02-01T10:00:00Z', { campaignEvents: paused('system') }).reason, 'gym_restricted_at_visit');
  assert.equal(decide('2027-02-01T10:00:00Z', { campaignEvents: paused('admin') }).reason, 'gym_restricted_at_visit');
  // Without the platform history (M1 callers) the behaviour is unchanged.
  assert.equal(R.stampDecision({ checkin: visit('2027-02-01T10:00:00Z'), campaign, campaignEvents: active, terms, enrolment, enablementEvents: enabled, env: { loyalty: true, stamps: true } }).ok, true);
  assert.equal(R.platformAt([], '2027-01-01T00:00:00Z').programme, false, 'before the first record Loyalty was never on');
});

// ── D-R20 ─────────────────────────────────────────────────────────────────────

test('inactivity: reported (zero-stamp, time to first stamp, inactive cards), never forfeited', () => {
  const now = d('2027-03-01T00:00:00Z');
  const enrolments = [
    { id: 'a', joinedAt: '2027-01-01T00:00:00Z', status: 'active' },
    { id: 'b', joinedAt: '2027-02-20T00:00:00Z', status: 'active' },
    { id: 'c', joinedAt: '2027-01-01T00:00:00Z', status: 'active' },
    { id: 'x', joinedAt: '2027-01-01T00:00:00Z', status: 'left' },
  ];
  const out = R.enrolmentActivity({ enrolments, firstStampAt: new Map([['c', '2027-01-03T00:00:00Z'], ['x', '2027-01-05T00:00:00Z']]), lastStampAt: new Map([['c', '2027-02-25T00:00:00Z']]), now });
  assert.equal(out.activeEnrolments, 3);
  assert.equal(out.zeroStampEnrolments, 2);
  assert.equal(out.averageDaysToFirstStamp, 3);
  assert.equal(out.inactiveEnrolments, 1, 'only a: joined long ago, never stamped');
});

// ── Terms ─────────────────────────────────────────────────────────────────────

const goodTerms = () => ({
  name: { en: 'Visit 10', sw: '[SW-PENDING] Visit 10' }, description: { en: 'Collect', sw: '[SW-PENDING]' }, rewardName: { en: 'Towel', sw: '[SW-PENDING]' },
  rewardDescription: { en: 'A towel', sw: '[SW-PENDING]' }, terms: { en: 'One per member', sw: '[SW-PENDING]' }, stampsRequired: 10, rewardValidityDays: 30,
  estimatedCostTzs: 15000, inventoryTotal: 50, startsAt: '2030-01-01T00:00:00Z', endsAt: '2030-03-01T00:00:00Z',
});

test('terms: cash, transferable, entitlement, points, non-partner funding and extra rewards are refused (D-R15)', () => {
  assert.ok(R.validateTerms(goodTerms(), { now: d('2029-12-01') }).values);
  for (const [k, v] of [['cashValue', 5000], ['cashAlternative', true], ['transferable', true], ['entitlement', 'pass'], ['points', 10], ['discountPercent', 10],
    ['fundedBy', 'fitflex'], ['rewardsPerMember', 2], ['maxStampsPerDay', 2], ['rewardType', 'voucher']]) {
    const out = R.validateTerms({ ...goodTerms(), [k]: v }, { now: d('2029-12-01') });
    assert.ok(out.fields?.some(f => f.path === k), k);
  }
  assert.ok(R.validateTerms({ ...goodTerms(), rewardImageUrl: 'http://insecure.example/x.png' }, { now: d('2029-12-01') }).fields.some(f => f.path === 'rewardImageUrl'));
  assert.equal(R.validateTerms({ ...goodTerms(), rewardImageUrl: 'https://cdn.example/x.png' }, { now: d('2029-12-01') }).values.rewardImageUrl, 'https://cdn.example/x.png');
});

test('terms: limits can be narrowed but never widened past the database limits', () => {
  assert.ok(R.validateTerms({ ...goodTerms(), inventoryTotal: 500 }, { now: d('2029-12-01'), limits: { inventoryTotal: [1, 100] } }).fields.some(f => f.path === 'inventoryTotal'));
  assert.ok(R.validateTerms({ ...goodTerms(), stampsRequired: 60 }, { now: d('2029-12-01'), limits: { stampsRequired: [1, 99] } }).fields.some(f => f.path === 'stampsRequired'));
  assert.ok(R.validateTerms({ ...goodTerms(), stampsRequired: 1 }, { now: d('2029-12-01'), limits: { stampsRequired: [1, 99] } }).fields.some(f => f.path === 'stampsRequired'));
});

test('change policy: every configurable field has a documented treatment; material keys need reapproval', () => {
  for (const k of ['rewardType', 'rewardName', 'rewardDescription', 'stampsRequired', 'startsAt', 'endsAt', 'eligibleCategories', 'qualifyingSources', 'rewardValidityDays', 'terms', 'inventoryTotal', 'gymId']) {
    assert.ok(R.CHANGE_POLICY[k], k);
  }
  for (const k of R.MATERIAL_TERMS_KEYS) if (R.CHANGE_POLICY[k]?.via === 'revision') assert.equal(R.CHANGE_POLICY[k].material, true, k);
  assert.deepEqual(R.materialChanges({ stampsRequired: 10, endsAt: '2030-03-01T00:00:00.000Z' }, { stampsRequired: 12, endsAt: new Date('2030-03-01T00:00:00Z') }), ['stampsRequired']);
});

test('EAT windows: a day means the whole EAT day (00:00–24:00 at UTC+3)', () => {
  const w = normaliseWindow({ startsAt: '2027-02-01', endsAt: '2027-02-28' });
  assert.equal(w.startsAt, '2027-01-31T21:00:00.000Z');
  assert.equal(w.endsAt, '2027-02-28T21:00:00.000Z');
  assert.equal(normaliseWindow({ startsAt: '2027-02-01T05:00:00Z' }).startsAt, '2027-02-01T05:00:00Z');
  assert.equal(R.eatDay(new Date('2027-02-28T20:59:00Z')), '2027-02-28');
  assert.equal(R.eatDay(new Date('2027-02-28T21:00:00Z')), '2027-03-01');
  void DAY;
});
