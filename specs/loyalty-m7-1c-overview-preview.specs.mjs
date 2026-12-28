// FitFlex Rewards (Loyalty) · M7-1C — G1 overview, G5 cancellation preview, G6 settings, G12 member preview (D-R102),
// D-R103 inventory cost impact, G4 error-code contract. Real routes on the isolated CI database, synthetic people only.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db } from '../src/infra/knex-store.mjs';
import { ensureInit } from '../functions/index.mjs';
import { LOYALTY_FLAGS } from '../src/shared/feature-flags.mjs';
import * as R from '../src/shared/loyalty-rules.mjs';
import { loyaltyEnrolmentService } from '../src/bootstrap/services.mjs';
import { createHarness, P, A, DAY, uid } from './support/loyalty-campaign-harness.mjs';

await ensureInit();
const H = createHarness('m71c');
const { hit, create, submitted, approved, persona, gym, row } = H;
const W = {};
const made = { checkins: [], subs: [] };

before(async () => {
  W.admin = await persona('admin');
  W.member = await persona('member');
  await H.start();
});
beforeEach(() => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  process.env.LOYALTY = 'true'; process.env.LOYALTY_CAMPAIGNS = 'true'; process.env.LOYALTY_PLATFORM_MEMBERS = 'true';
});
after(async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  await db('Checkin').whereIn('id', made.checkins).del();
  await db('Subscription').whereIn('id', made.subs).del();
  await H.cleanup();
});

const U = (c, suffix = '') => `${P(c.gymId)}/${c.id}${suffix}`;
const G = (g, suffix) => `/owner/loyalty/gyms/${g}${suffix}`;
const ACK = { passExposureAcknowledged: true, passExposureNote: 'Pass exposure checked for the spec' };
async function world({ pass = false } = {}) {
  const g = await gym({ allowedCategories: pass ? ['direct', 'platform_pass'] : ['direct'] });
  return { g, owner: await persona('owner', [g]), manager: await persona('manager', [g]), redeemer: await persona('redeemer', [g]) };
}
const approvePass = async (c) => (await hit('POST', `${A}/${c.id}/approve`, W.admin, { version: c.version, reason: 'Pilot rules checked', ...ACK })).body.campaign;
/** Loyalty and money table row counts: previews must change none of them. */
async function writeCounts() {
  const out = await H.moneyCounts();
  for (const t of ['LoyaltyCampaign', 'LoyaltyCampaignTerms', 'LoyaltyEnrolment', 'LoyaltyReward', 'LoyaltyStampEntry', 'LoyaltyEvent', 'LoyaltyEnrolmentAttempt', 'AuditLog']) {
    out[t] = Number((await db(t).count({ n: '*' }).first()).n);
  }
  return out;
}

// ── Pure rules ───────────────────────────────────────────────────────────────

test('rules: Pass visit days — window edges, one per EAT day, pass type, source and status', () => {
  const at = new Date('2026-12-22T09:00:00Z');
  const v = (msAgo, extra = {}) => ({ timestamp: new Date(+at - msAgo), subscriptionType: 'platform_pass', source: 'member_qr_by_staff', status: 'valid', ...extra });
  const w30 = 30 * DAY;
  assert.equal(R.passVisitDays([v(w30)], { at, windowDays: 30 }).count, 1, 'exactly 30 days back counts');
  assert.equal(R.passVisitDays([v(w30 + 60_000)], { at, windowDays: 30 }).count, 0, 'a minute older does not');
  assert.equal(R.passVisitDays([v(-60_000)], { at, windowDays: 30 }).count, 0, 'a future visit does not');
  // 2026-12-21 22:30 EAT = 19:30Z and 23:30 EAT = 20:30Z: one EAT day; 00:30 EAT on the 22nd = 21:30Z on the 21st: the next day.
  const day = ts => ({ timestamp: new Date(ts), subscriptionType: 'platform_pass', source: 'member_qr_by_staff' });
  assert.equal(R.passVisitDays([day('2026-12-21T19:30:00Z'), day('2026-12-21T20:30:00Z')], { at }).count, 1);
  assert.equal(R.passVisitDays([day('2026-12-21T20:30:00Z'), day('2026-12-21T21:30:00Z')], { at }).count, 2, 'midnight EAT splits days');
  assert.equal(R.passVisitDays([v(DAY, { subscriptionType: 'direct_sub' })], { at }).count, 0);
  assert.equal(R.passVisitDays([v(DAY, { subscriptionType: 'roaming_topup' })], { at }).count, 1);
  assert.equal(R.passVisitDays([v(DAY, { source: 'owner_manual' })], { at }).count, 0);
  assert.equal(R.passVisitDays([v(DAY, { status: 'voided' })], { at }).count, 0);
});

test('rules: D-R102 — eligibility, welcome credits and stamps stay distinct; E5 needs N visits inside the window', () => {
  const now = new Date('2026-12-22T09:00:00Z');
  const campaign = { id: 'c1', gymId: 'g1', status: 'draft', inventoryTotal: 10, committedCount: 0, startsAt: now, endsAt: new Date(+now + 30 * DAY) };
  const enablement = { enabled: true, stampsEnabled: true, allowedCategories: ['direct', 'platform_pass'] };
  const terms = { eligibleCategories: ['direct', 'platform_pass'], passVisitsRequired: 2, passWindowDays: 30, welcomeCredits: 2, stampsRequired: 8,
    rewardValidityDays: 30, qualifyingSources: R.VERIFIED_SOURCES, name: { en: 'x', sw: 'y' } };
  const env = { loyalty: true, platformMembers: true, welcomeCredits: true };
  const p = R.memberPreview({ campaign, terms, enablement, env, scenarios: R.standardPreviewScenarios(terms), now });
  const by = Object.fromEntries(p.scenarios.map(s => [s.id, s]));
  assert.deepEqual([by.E1_pass_visits_in_window.reason, by.E1_pass_visits_in_window.route, by.E1_pass_visits_in_window.welcomeCreditsUpTo], ['eligible', 'pass', 2]);
  assert.equal(by.E2_pass_ended_visits_in_window.reason, 'eligible', 'visits count after the Pass ended (D-R21/E2)');
  assert.deepEqual([by.E3_direct_member.reason, by.E3_direct_member.route, by.E3_direct_member.welcomeCreditsUpTo], ['eligible', 'direct', 0]);
  assert.equal(by.E4_direct_and_pass.route, 'both');
  assert.deepEqual([by.E5_old_visits_only.reason, by.E5_old_visits_only.passVisitsCounted], ['visits_required', 0]);
  assert.deepEqual([by.E5b_old_visits_plus_one_new.reason, by.E5b_old_visits_plus_one_new.passVisitsCounted], ['visits_required', 1], 'D-R102: one new visit is not enough');
  assert.deepEqual([by.E6_rejoin.reason, by.E6_rejoin.welcomeCreditsUpTo], ['eligible', 0], 'no welcome credits on a rejoin');
  assert.equal(p.routes.welcomeCreditsUpTo, 2);
  assert.ok(p.rules.includes('route.pass_visits:2_in_30_days'));
  assert.ok(p.rules.includes('welcome.first_enrolment_only'));
  assert.equal(JSON.stringify(p).match(/estimatedCost|inventoryTotal|committed/), null, 'no partner cost or inventory figure');
  // Welcome credits off at platform level: none promised.
  assert.equal(R.memberPreview({ campaign, terms, enablement, env: { ...env, welcomeCredits: false }, scenarios: [], now }).routes.welcomeCreditsUpTo, 0);
  // The cap is one below the target and WELCOME_MAX.
  assert.equal(R.welcomeCreditCap({ terms: { welcomeCredits: 3, stampsRequired: 3 }, env }), 2);
  // Direct-only terms: a Pass visitor is told visits/membership, never eligible.
  const direct = R.memberPreview({ campaign, terms: { ...terms, eligibleCategories: ['direct'] }, enablement, env, scenarios: R.standardPreviewScenarios(terms), now });
  assert.equal(direct.scenarios.find(s => s.id === 'E1_pass_visits_in_window').eligible, false);
  assert.equal(direct.routes.pass, false);
});

test('rules: inventory warning levels use exact integers and report only the highest (D-R95); cost impact (D-R103)', () => {
  const L = (committed, total) => R.inventoryWarningLevel({ committed, total });
  assert.deepEqual([L(7, 10), L(8, 10), L(9, 10), L(10, 10)], [null, 'low', 'low', 'full']);
  assert.deepEqual([L(79, 100), L(80, 100), L(94, 100), L(95, 100), L(99, 100), L(100, 100)], [null, 'low', 'low', 'critical', 'critical', 'full']);
  // 18/19 = 94.7%: 1800 < 1805, so 'low' (no rounding up); 19/20 = 95% exactly: 'critical'.
  assert.deepEqual([L(3, 4), L(4, 5), L(19, 20), L(18, 19), L(0, 10), L(1, 1)], [null, 'low', 'critical', 'low', null, 'full']);
  assert.equal(R.warningRank('full') > R.warningRank('critical') && R.warningRank('critical') > R.warningRank('low'), true);
});

test('rules: D-R103 cost impact', () => {
  assert.deepEqual(R.inventoryCostImpact({ inventoryTotal: 20, next: 30, estimatedCostTzs: 15000 }), {
    existingInventory: 20, additional: 10, revisedInventory: 30, estimatedCostPerRewardTzs: 15000,
    existingMaxCostTzs: 300000, incrementalMaxCostTzs: 150000, revisedMaxCostTzs: 450000, basis: 'partner_estimate_not_a_fitflex_charge' });
  assert.equal(R.inventoryCostImpact({ inventoryTotal: 20, next: 30, estimatedCostTzs: null }).revisedMaxCostTzs, null);
});

// ── G1 overview / G6 settings ────────────────────────────────────────────────

test('G1 overview: one request gives every campaign with reconciled inventory and attention codes; staff without loyalty_manage are refused', async () => {
  const w = await world();
  const draft = (await create(w.manager, w.g)).body.campaign;
  const live = await approved(w.owner, W.admin, w.g, { inventoryTotal: 5 });
  const r = await hit('GET', G(w.g, '/campaign-overview'), w.manager);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const o = r.body.overview;
  assert.equal(o.totals.campaigns, 2);
  assert.equal(o.totals.live, 1);
  const d = o.campaigns.find(c => c.id === draft.id);
  assert.deepEqual(d.attention, ['draft_not_submitted']);
  const l = o.campaigns.find(c => c.id === live.id);
  assert.equal(l.status, 'scheduled');
  const inv = l.inventory;
  assert.equal(inv.committed, inv.reservedProgressing + inv.issuedOutstanding + inv.underReview + inv.redeemed, 'categories reconcile');
  assert.equal(inv.available, inv.total - inv.committed);
  assert.equal(inv.ok, true);
  // Paused by the gym shows up; another gym and redeem-only staff see nothing.
  const p = await hit('POST', U(live, '/pause'), w.owner, { version: live.version, reasonCategory: 'reward_unavailable', reason: 'Out of towels' });
  assert.equal(p.status, 200);
  const r2 = (await hit('GET', G(w.g, '/campaign-overview'), w.owner)).body.overview;
  assert.deepEqual(r2.campaigns.find(c => c.id === live.id).attention, ['paused_by_gym']);
  assert.equal(r2.campaigns.find(c => c.id === live.id).holdReasonCategory, 'reward_unavailable');
  assert.equal((await hit('GET', G(w.g, '/campaign-overview'), w.redeemer)).status, 403);
  const other = await world();
  assert.equal((await hit('GET', G(w.g, '/campaign-overview'), other.owner)).status, 403);
  assert.equal(JSON.stringify(r2).includes(w.owner.sub), false, 'no people ids');
});

test('G1 overview: a rejected campaign shows changes_requested; FitFlex hold and inventory warnings are flagged', async () => {
  const w = await world();
  const c = await submitted(w.owner, w.g);
  await hit('POST', `${A}/${c.id}/reject`, W.admin, { version: c.version, reasonCategory: 'reward_details', reason: 'Please change the reward', requiredChanges: [{ field: 'rewardName', message: 'Name the towel size' }] });
  const o = (await hit('GET', G(w.g, '/campaign-overview'), w.owner)).body.overview;
  assert.deepEqual(o.campaigns.find(x => x.id === c.id).attention, ['changes_requested']);
  const w2 = await world();
  const live = await approved(w2.owner, W.admin, w2.g, { inventoryTotal: 5 });
  await db.transaction(async (trx) => { // 4 of 5 committed = 80% (synthetic counter only; no member involved)
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyCampaign').where({ id: live.id }).update({ committedCount: 4 });
  });
  const s = await hit('POST', `${A}/${live.id}/suspend`, W.admin, { version: (await row(live.id)).version, reason: 'Checking a member report' });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const x = (await hit('GET', G(w2.g, '/campaign-overview'), w2.owner)).body.overview.campaigns.find(k => k.id === live.id);
  assert.deepEqual([x.inventoryWarning, x.attention], ['low', ['held_by_fitflex', 'inventory_low']]);
});

test('G6 settings: gym limits, categories and the caller\'s own capabilities', async () => {
  const w = await world({ pass: true });
  const o = (await hit('GET', G(w.g, '/campaign-settings'), w.owner)).body.settings;
  assert.deepEqual(o.availableCategories, ['direct', 'platform_pass']);
  assert.deepEqual(o.objectives, R.CAMPAIGN_OBJECTIVES);
  assert.deepEqual(o.pauseReasonCategories, R.PAUSE_REASON_CATEGORIES);
  assert.equal(o.you.role, 'owner');
  assert.ok(o.you.capabilities.includes('campaign.submit'));
  const m = (await hit('GET', G(w.g, '/campaign-settings'), w.manager)).body.settings;
  assert.equal(m.you.role, 'manager');
  assert.equal(m.you.capabilities.includes('campaign.submit'), false);
  assert.equal(m.you.capabilities.includes('campaign.pause'), true);
  delete process.env.LOYALTY_PLATFORM_MEMBERS;
  const off = (await hit('GET', G(w.g, '/campaign-settings'), w.owner)).body.settings;
  assert.deepEqual([off.availableCategories, off.features.platformMembers], [['direct'], false], 'the platform ceiling wins over the gym allowance');
  assert.equal((await hit('GET', G(w.g, '/campaign-settings'), w.redeemer)).status, 403);
});

// ── G5 cancellation preview ──────────────────────────────────────────────────

test('G5: the preview describes cancellation (M7-1E rules: scheduled campaigns here), and a stale preview is refused at cancel', async () => {
  const w = await world();
  const draft = (await create(w.owner, w.g)).body.campaign;
  const dp = (await hit('GET', U(draft, '/cancel-preview'), w.manager)).body.preview;
  assert.deepEqual([dp.outcome, dp.subjectTo, dp.canCancel], ['cancelled_now', undefined, false], 'a manager may look, not cancel (M7-1E: no longer provisional)');
  const live = await approved(w.owner, W.admin, w.g);
  const before = await writeCounts();
  const lp = (await hit('GET', U(live, '/cancel-preview'), w.owner)).body.preview;
  assert.deepEqual(await writeCounts(), before, 'the preview writes nothing');
  assert.deepEqual([lp.outcome, lp.canCancel, lp.version, lp.committed], ['cancelled_now', true, live.version, 0], 'scheduled with nothing committed');
  assert.ok(+new Date(lp.freshUntil) > +new Date(lp.asOf));
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyCampaign').where({ id: live.id }).update({ committedCount: 2 });
  });
  const stale = await hit('POST', U(live, '/cancel'), w.owner, { version: live.version, reason: 'Closing the promotion', previewCommitted: lp.committed });
  assert.deepEqual([stale.status, stale.body.error, stale.body.committed], [409, 'preview_stale', 2]);
  const fresh = (await hit('GET', U(live, '/cancel-preview'), w.owner)).body.preview;
  assert.equal(fresh.outcome, 'closing');
  assert.ok(fresh.effects.includes('new_enrolments_stop_now'));
  assert.ok(fresh.effects.includes('nothing_released_early'));
  const ok = await hit('POST', U(live, '/cancel'), w.owner, { version: fresh.version, reason: 'Closing the promotion', previewCommitted: fresh.committed });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.campaign.status, 'closing');
  const done = (await hit('GET', U(live, '/cancel-preview'), w.owner)).body.preview;
  assert.deepEqual([done.outcome, done.canCancel], ['not_allowed', false]);
});

// ── G12 member preview ───────────────────────────────────────────────────────

test('G12: the member preview uses the open terms, needs no member, writes nothing and carries no cost', async () => {
  const w = await world({ pass: true });
  const c = (await create(w.manager, w.g, { eligibleCategories: ['direct', 'platform_pass'], passVisitsRequired: 2, passWindowDays: 30, estimatedCostTzs: 77777 })).body.campaign;
  const before = await writeCounts();
  const r = await hit('POST', U(c, '/member-preview'), w.manager, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await writeCounts(), before, 'no enrolment, reservation, reward, event or audit row');
  const p = r.body.preview;
  assert.equal(p.termsStatus, 'draft');
  assert.deepEqual(p.member.name, c.openTerms.name);
  assert.equal(JSON.stringify(p).includes('77777'), false, 'no partner cost');
  const by = Object.fromEntries(p.scenarios.map(s => [s.id, s.reason]));
  assert.deepEqual([by.E5_old_visits_only, by.E5b_old_visits_plus_one_new, by.E1_pass_visits_in_window], ['visits_required', 'visits_required', 'eligible']);
  const custom = await hit('POST', U(c, '/member-preview'), w.owner, { scenarios: [{ id: 'two_new', memberships: [{ type: 'platform_pass' }], visits: [{ daysAgo: 1 }, { daysAgo: 2 }] }] });
  assert.deepEqual(custom.body.preview.scenarios.map(s => [s.id, s.reason]), [['two_new', 'eligible']]);
  const many = await hit('POST', U(c, '/member-preview'), w.owner, { scenarios: Array(21).fill({}) });
  assert.deepEqual([many.status, many.body.error], [422, 'validation_failed']);
  assert.equal((await hit('POST', U(c, '/member-preview'), w.redeemer, {})).status, 403);
});

test('G12 / D-R102: the preview agrees with what a real member actually gets on a running campaign', async () => {
  const w = await world({ pass: true });
  let c = await submitted(w.owner, w.g, { eligibleCategories: ['direct', 'platform_pass'], passVisitsRequired: 2, passWindowDays: 30 });
  c = await approvePass(c);
  await db('LoyaltyCampaign').where({ id: c.id }).update({ status: 'active' });
  const now = Date.now();
  async function memberWith({ pass = null, direct = false, daysAgo = [] }) {
    const m = await persona('member');
    if (pass) { const id = uid('sub'); made.subs.push(id); await db('Subscription').insert({ id, memberId: m.sub, type: 'platform_pass', tier: 'pro', status: pass, startedAt: new Date(now - 90 * DAY), cycleStartedAt: new Date(now - 90 * DAY), renewsAt: new Date(now + (pass === 'active' ? 10 : -5) * DAY), expiresAt: new Date(now + (pass === 'active' ? 10 : -5) * DAY), createdAt: new Date(now - 90 * DAY) }); }
    if (direct) { const id = uid('sub'); made.subs.push(id); await db('Subscription').insert({ id, memberId: m.sub, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: new Date(now - 10 * DAY), cycleStartedAt: new Date(now - 10 * DAY), renewsAt: new Date(now + 20 * DAY), expiresAt: new Date(now + 20 * DAY), homeGymId: w.g, createdAt: new Date(now - 10 * DAY) }); }
    for (const d of daysAgo) {
      const id = uid('chk'); made.checkins.push(id); const at = d instanceof Date ? d : new Date(now - d * DAY);
      await db('Checkin').insert({ id, memberId: m.sub, gymId: w.g, timestamp: at, method: 'gym_scanned', subscriptionType: 'platform_pass', gymTier: 'standard', creditsDeductedTzs: 0, visitConsumed: true, status: 'valid', source: 'member_qr_by_staff', businessDate: R.eatDay(at) });
    }
    return m;
  }
  // Same-EAT-day visits cannot be stored for one member and gym (checkin_one_visit_per_day_uq); the rule test covers them.
  const cases = [
    { id: 'E1', pass: 'active', daysAgo: [1, 2] },
    { id: 'E2', pass: 'expired', daysAgo: [3, 4] },
    { id: 'E3', direct: true, daysAgo: [] },
    { id: 'E5', pass: 'active', daysAgo: [45, 46] },
    { id: 'E5b', pass: 'active', daysAgo: [45, 46, 1] },
    { id: 'edge29', pass: 'active', daysAgo: [29, 45] },
  ];
  const scenarios = cases.map(k => ({ id: k.id, memberships: [...(k.pass ? [{ type: 'platform_pass', status: k.pass }] : []), ...(k.direct ? [{ type: 'direct_sub', status: 'active' }] : [])],
    visits: k.daysAgo.map(d => (d instanceof Date ? { timestamp: d.toISOString() } : { daysAgo: d })) }));
  const preview = (await hit('POST', U(c, '/member-preview'), w.owner, { terms: 'current', scenarios })).body.preview.scenarios;
  for (const k of cases) {
    const m = await memberWith(k);
    const real = await loyaltyEnrolmentService.eligibility({ userId: m.sub, campaignId: c.id });
    assert.equal(preview.find(s => s.id === k.id).reason, real.eligibility, `${k.id}: preview vs real`);
  }
  assert.deepEqual(preview.map(s => s.reason), ['eligible', 'eligible', 'eligible', 'visits_required', 'visits_required', 'visits_required']);
  assert.deepEqual(preview.map(s => s.passVisitsCounted), [2, 2, 0, 0, 1, 1]);
});

// ── D-R103 ───────────────────────────────────────────────────────────────────

test('D-R103: the inventory preview and the increase answer give existing, additional, incremental and revised maximum cost', async () => {
  const w = await world();
  const c = await approved(w.owner, W.admin, w.g, { inventoryTotal: 20, estimatedCostTzs: 15000 });
  const p = (await hit('GET', `${U(c, '/inventory-preview')}?inventoryTotal=25`, w.manager)).body.preview;
  assert.deepEqual([p.existingMaxCostTzs, p.incrementalMaxCostTzs, p.revisedMaxCostTzs, p.allowed, p.refusal], [300000, 75000, 375000, false, 'owner_required']);
  const po = (await hit('GET', `${U(c, '/inventory-preview')}?inventoryTotal=25`, w.owner)).body.preview;
  assert.deepEqual([po.allowed, po.refusal], [true, null]);
  assert.equal((await hit('GET', `${U(c, '/inventory-preview')}?inventoryTotal=20`, w.owner)).body.preview.refusal, 'not_an_increase');
  assert.equal((await hit('GET', `${U(c, '/inventory-preview')}?inventoryTotal=abc`, w.owner)).status, 422);
  const inc = await hit('POST', U(c, '/inventory'), w.owner, { version: c.version, inventoryTotal: 25 });
  assert.equal(inc.status, 200);
  assert.deepEqual(inc.body.costImpact, { existingInventory: 20, additional: 5, revisedInventory: 25, estimatedCostPerRewardTzs: 15000,
    existingMaxCostTzs: 300000, incrementalMaxCostTzs: 75000, revisedMaxCostTzs: 375000, basis: 'partner_estimate_not_a_fitflex_charge' });
  // A Pass campaign above its reviewed ceiling is refused in the preview too.
  const wp = await world({ pass: true });
  const pc = await approvePass(await submitted(wp.owner, wp.g, { eligibleCategories: ['direct', 'platform_pass'] }));
  assert.equal((await hit('GET', `${U(pc, '/inventory-preview')}?inventoryTotal=21`, wp.owner)).body.preview.refusal, 'pass_exposure_review_required');
});

// ── G4 error-code contract ───────────────────────────────────────────────────

test('G4: every error the campaign service answers is in the contract table with the same status', () => {
  const src = fs.readFileSync(new URL('../src/services/loyalty-campaign-service.mjs', import.meta.url), 'utf8');
  const found = [...src.matchAll(/fail\('([a-z_]+)', (\d{3})/g)].map(m => [m[1], Number(m[2])]);
  assert.ok(found.length > 40);
  for (const [code, status] of found) assert.equal(R.CAMPAIGN_ERROR_CODES[code], status, `${code} answers ${status}`);
  for (const code of ['admin_hold', 'system_hold', 'closure_permanent', 'invalid_transition', 'role_not_allowed']) assert.ok(code in R.CAMPAIGN_ERROR_CODES, code);
});

test('G4: the routes answer the contract codes and statuses', async () => {
  const w = await world({ pass: true });
  const other = await world();
  const seen = new Map();
  const expect = (label, r, code) => {
    assert.equal(r.body?.error, code, `${label}: ${JSON.stringify(r.body)}`);
    assert.equal(r.status, R.CAMPAIGN_ERROR_CODES[code], `${label}: status`);
    seen.set(code, true);
  };
  expect('bad body', await create(w.owner, w.g, { stampsRequired: 1 }), 'validation_failed');
  expect('redeem-only', await hit('GET', P(w.g), w.redeemer), 'acl_forbidden');
  expect('other gym list', await hit('GET', P(w.g), other.owner), 'not_your_gym');
  const d = (await create(w.manager, w.g)).body.campaign;
  expect('other gym campaign', await hit('GET', U(d), other.owner), 'campaign_not_found');
  expect('manager submit', await hit('POST', U(d, '/submit'), w.manager, { version: d.version }), 'owner_required');
  expect('manager cancel', await hit('POST', U(d, '/cancel'), w.manager, { version: d.version, reason: 'Not needed now' }), 'role_not_allowed');
  expect('stale', await hit('POST', U(d, '/submit'), w.owner, { version: d.version + 5 }), 'version_conflict');
  expect('withdraw draft', await hit('POST', U(d, '/withdraw'), w.owner, { version: d.version }), 'nothing_pending');
  const s = await hit('POST', U(d, '/submit'), w.owner, { version: d.version });
  expect('second live', await hit('POST', U((await create(w.owner, w.g)).body.campaign, '/submit'), w.owner, { version: 1 }), 'active_campaign_exists');
  expect('edit pending', await hit('PUT', U(d, '/draft'), w.owner, { ...H.draftBody(), version: s.body.campaign.version }), 'no_draft');
  const pc = (await create(w.owner, w.g, { eligibleCategories: ['direct', 'platform_pass'] })).body.campaign; // second draft is fine
  expect('discard approved-path', await hit('POST', U(pc, '/discard'), w.manager, { version: pc.version }), 'owner_required');
  await hit('POST', U(d, '/withdraw'), w.owner, { version: s.body.campaign.version });
  await hit('POST', U(pc, '/discard'), w.owner, { version: pc.version });
  const ps = await hit('POST', U(d, '/submit'), w.owner, { version: (await row(d.id)).version });
  assert.equal(ps.status, 200, JSON.stringify(ps.body));
  const ap = await hit('POST', `${A}/${d.id}/approve`, W.admin, { version: ps.body.campaign.version });
  assert.equal(ap.status, 200, 'direct-only terms need no acknowledgement');
  const run = ap.body.campaign;
  expect('not an increase', await hit('POST', U(run, '/inventory'), w.owner, { version: run.version, inventoryTotal: run.inventoryTotal }), 'not_an_increase');
  expect('not pass', await hit('POST', `${A}/${run.id}/pass-exposure-review`, W.admin, { version: run.version, inventoryCeiling: 99, ...ACK }), 'not_pass_audience');
  expect('not suspended', await hit('POST', `${A}/${run.id}/lift-suspension`, W.admin, { version: run.version, reason: 'Nothing to lift here' }), 'not_suspended');
  expect('stale preview', await hit('POST', U(run, '/cancel'), w.owner, { version: run.version, reason: 'Closing early', previewCommitted: 7 }), 'preview_stale');
  // A Pass campaign: acknowledgement and ceiling codes.
  const wp = await world({ pass: true });
  const sp = await submitted(wp.owner, wp.g, { eligibleCategories: ['direct', 'platform_pass'] });
  expect('no ack', await hit('POST', `${A}/${sp.id}/approve`, W.admin, { version: sp.version }), 'pass_exposure_ack_required');
  const connected = await persona('admin', [], { gymIds: [wp.g] });
  expect('connected admin', await hit('POST', `${A}/${sp.id}/approve`, connected, { version: sp.version, ...ACK }), 'self_approval');
  const pr = await approvePass(sp);
  expect('over ceiling', await hit('POST', U(pr, '/inventory'), wp.owner, { version: pr.version, inventoryTotal: pr.inventoryTotal + 1 }), 'pass_exposure_review_required');
  delete process.env.LOYALTY_CAMPAIGNS;
  expect('switch off', await hit('GET', P(w.g), w.owner), 'feature_disabled');
  assert.ok(seen.size >= 18, `codes exercised: ${[...seen.keys()].join(', ')}`);
});
