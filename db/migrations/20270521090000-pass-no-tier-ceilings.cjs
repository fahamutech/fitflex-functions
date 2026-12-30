// FitFlex Pass: the rate ceilings per gym tier end (owner's decision, 30 Dec 2026; it replaces DR-06).
//
// Until now a gym was paid its own rate less the discount, but never more than a ceiling for its tier (for a standard
// gym 3,500 a day, 12,000 a week, 42,000 a month), so a gym could lose far more than the agreed discount. From the day
// after this runs a gym is paid its rate less the discount. The discounts (25 / 20 / 20 %) and the network share (75 %
// of what the member paid, for all gyms together) are not touched.
//
// Active rows are history and stay as they are; only their open end date is closed:
//   - each open gym-tier rule with a ceiling ends; if it also sets a discount, a new version carries the discount on;
//   - each gym's open rate card with a tier ceiling ends, and a new version starts without it. A ceiling set for that
//     one gym (scope gym) is kept.
// A member cycle that started before that day settles on the earlier card (DR-10), so nothing already counted moves.
// The database check that an active card must carry ceilings goes; it must still carry the discounts.
//
// down: does nothing. An active version cannot be removed or reopened. To bring ceilings back, activate new gym-tier
// rules and rate cards in the portal.

const BY = 'migration:20270521090000';
const DISCOUNTS = ['dailyDiscountBps', 'weeklyDiscountBps', 'monthlyDiscountBps'];
const CEILINGS = ['dailyCeilingTzs', 'weeklyCeilingTzs', 'monthlyCeilingTzs'];
const REASON = 'Tier ceilings ended (owner decision 30 Dec 2026)';

const has = (row, fields) => fields.some((f) => row[f] != null);

/** Tomorrow in East Africa Time (UTC+3, no daylight saving), as YYYY-MM-DD. */
const tomorrow = (now) => new Date(now.getTime() + (3 + 24) * 3_600_000).toISOString().slice(0, 10);

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw('ALTER TABLE "GymRateCard" DROP CONSTRAINT IF EXISTS rate_card_active_ck');
  await knex.raw(`ALTER TABLE "GymRateCard" ADD CONSTRAINT rate_card_active_ck CHECK ("status" <> 'active' OR (${
    ['effectiveFrom', 'approvedBy', 'approvedAt', ...DISCOUNTS, 'ruleSources'].map((c) => `"${c}" IS NOT NULL`).join(' AND ')}))`);

  const now = new Date();
  const from = tomorrow(now);
  const start = { status: 'active', effectiveFrom: from, effectiveTo: null, reason: REASON, createdBy: `${BY}:draft`, approvedBy: BY, approvedAt: now, createdAt: now, updatedAt: now };
  // Open and already started. A version somebody scheduled for later is their own decision and is left alone.
  const open = (table) => knex(table).where({ status: 'active' }).whereNull('effectiveTo').where('effectiveFrom', '<', from);
  const next = async (table, key) => ((await knex(table).where(key).max('version as v').first()).v || 0) + 1;
  const replaced = { rules: [], rateCards: [] };

  for (const rule of (await open('SettlementRule').where({ scopeType: 'gym_tier' })).filter((r) => has(r, CEILINGS))) {
    await knex('SettlementRule').where({ id: rule.id }).update({ effectiveTo: from, updatedAt: now });
    replaced.rules.push(rule.id);
    if (!has(rule, DISCOUNTS)) continue;
    const key = { scopeType: rule.scopeType, scopeId: rule.scopeId };
    const version = await next('SettlementRule', key);
    await knex('SettlementRule').insert({ id: `rule-${rule.scopeId}-no-ceiling-${version}`, name: rule.name, version, ...key,
      ...Object.fromEntries(DISCOUNTS.map((f) => [f, rule[f]])), ...start });
  }

  for (const card of (await open('GymRateCard')).filter((c) => has(c, CEILINGS))) {
    const sources = { ...(card.ruleSources || {}) };
    const own = (f) => sources[f]?.scopeType === 'gym';
    if (CEILINGS.every((f) => card[f] == null || own(f))) continue;   // only ceilings agreed for this gym
    const kept = Object.fromEntries(CEILINGS.map((f) => [f, own(f) ? card[f] : null]));
    for (const f of CEILINGS) if (!own(f)) delete sources[f];
    const later = await knex('GymRateCard').where({ gymId: card.gymId, status: 'active' }).where('effectiveFrom', '>=', from).first('id');
    if (later) continue;   // its next card is already approved
    const version = await next('GymRateCard', { gymId: card.gymId });
    await knex('GymRateCard').where({ id: card.id }).update({ effectiveTo: from, updatedAt: now });
    await knex('GymRateCard').insert({
      id: `rc-${card.gymId}-${version}-no-ceiling`, gymId: card.gymId, version, gymTier: card.gymTier,
      retailDailyTzs: card.retailDailyTzs, retailWeeklyTzs: card.retailWeeklyTzs, retailMonthlyTzs: card.retailMonthlyTzs,
      ...Object.fromEntries(DISCOUNTS.map((f) => [f, card[f]])), ...kept, ruleSources: JSON.stringify(sources), ...start,
    });
    replaced.rateCards.push(card.id);
  }

  if (replaced.rules.length || replaced.rateCards.length) {
    await knex('AuditLog').insert({
      id: `audit_no_tier_ceilings_${now.getTime()}`, at: now, actor: BY, action: 'settlement_tier_ceilings_ended', target: 'settlement-config',
      before: JSON.stringify(replaced), after: JSON.stringify({ effectiveFrom: from }),
    });
  }
};

exports.down = async function down() {};
