// FitFlex Pass opens every gym level (PASS_ALL_GYMS; docs/pass-all-gyms.md). Pure functions, no I/O.
//
// Every pass opens every gym level, and a visit to a higher level uses up more of the pass. Inside the system each
// visit has a weight (Standard 1, Mid-tier 2, Premium 4, Luxury/Executive 8, the same for every pass) and each pass has
// a budget of weights plus a highest number of visits a cycle. Members and gyms never see weights or budgets: they
// see how many times a pass still opens each level ("Luxury 2 times, or Standard 16 times"), which is all
// `passVisitSummary` returns.
//
// The plan of a tier is its Settings row's `allGyms: { budget, maxVisits, maxLuxury? }`. A tier without one, or the switch
// off, keeps the older rule (gymAccess + visits). `maxLuxury` keeps Luxury from using up a pass: once it is reached, what
// is left of the pass is for the levels below (Basic: 1 Luxury visit, and then still 8 Standard ones).

/** The gym levels a FitFlex Pass opens, lowest first. */
export const PASS_LEVELS = Object.freeze(['standard', 'midtier', 'premium', 'luxury_executive']);

/** A gym dearer than any level (day price above 40,000 TZS): counted on its own, never listed as a level. */
export const ABOVE_LUXURY = 'above_luxury';

const LEVEL_WEIGHT = Object.freeze({ standard: 1, midtier: 2, premium: 4, luxury_executive: 8, [ABOVE_LUXURY]: 16 });
const COUNTED_LEVELS = Object.freeze([...PASS_LEVELS, ABOVE_LUXURY]);

// What a gym may charge for a day and still count as its level (TZS). A gym priced above its label counts as the level
// its price belongs to, so the label alone can never make a dear gym cost FitFlex more than the pass brings in.
const DAY_PRICE_UP_TO = Object.freeze([[5_000, 'standard'], [10_000, 'midtier'], [20_000, 'premium'], [40_000, 'luxury_executive']]);

/** Limits of an `allGyms` setting: at least one Luxury visit, at most one visit a day. */
export const PASS_BUDGET_MIN = LEVEL_WEIGHT.luxury_executive;
export const PASS_BUDGET_MAX = 1_000;
export const PASS_MAX_VISITS_LIMIT = 31;

/** The level a gym counts as for a FitFlex Pass: its label, or a higher one when its day price is above that label. Null when no pass opens it (an online gym). */
export function passLevelOf(gym) {
  const label = PASS_LEVELS.indexOf(gym?.tier);
  if (label < 0) return null;
  const price = Number(gym.ratePerDay);
  if (!Number.isFinite(price) || price <= 0) return PASS_LEVELS[label];
  const byPrice = DAY_PRICE_UP_TO.find(([upTo]) => price <= upTo)?.[1] ?? ABOVE_LUXURY;
  return COUNTED_LEVELS[Math.max(label, COUNTED_LEVELS.indexOf(byPrice))];
}

/**
 * The plan in a Settings tier row: { budget, maxVisits, maxLuxury? }, null when the row has none, or false when it has one that
 * cannot be used (never read as "no limit").
 */
export function passPlanOf(row) {
  const p = row?.allGyms;
  if (p === undefined || p === null) return null;
  const ok = typeof p === 'object'
    && Number.isInteger(p.budget) && p.budget >= PASS_BUDGET_MIN && p.budget <= PASS_BUDGET_MAX
    && Number.isInteger(p.maxVisits) && p.maxVisits >= 1 && p.maxVisits <= PASS_MAX_VISITS_LIMIT
    && (p.maxLuxury === undefined || p.maxLuxury === null
      || (Number.isInteger(p.maxLuxury) && p.maxLuxury >= 1 && p.maxLuxury <= PASS_MAX_VISITS_LIMIT));
  return ok ? Object.freeze({ budget: p.budget, maxVisits: p.maxVisits, ...(p.maxLuxury ? { maxLuxury: p.maxLuxury } : {}) }) : false;
}

/**
 * What a recorded visit used up. The level is frozen on the check-in when it is made under a plan (`passVisit`); a
 * visit from before the switch-over counts by the gym level recorded on it.
 */
export function visitWeight(checkin) {
  return LEVEL_WEIGHT[levelOfVisit(checkin)] ?? 1;
}

const levelOfVisit = c => (LEVEL_WEIGHT[c?.passVisit?.level] ? c.passVisit.level : c?.gymTier);
/** Luxury, and a gym dearer than Luxury: what `maxLuxury` counts. */
const isLuxury = level => LEVEL_WEIGHT[level] >= LEVEL_WEIGHT.luxury_executive;

/** Usage of a pass this cycle, from the check-ins that consumed a visit. */
export function cycleUsageOf(consumedCheckins) {
  const rows = consumedCheckins ?? [];
  return {
    visitsUsedInCycle: rows.length,
    budgetUsedInCycle: rows.reduce((sum, c) => sum + visitWeight(c), 0),
    luxuryUsedInCycle: rows.filter(c => isLuxury(levelOfVisit(c))).length,
  };
}

/** `usage` with the visits of `more` on top (both from cycleUsageOf). */
export const addUsage = (usage, more) => ({
  visitsUsedInCycle: usage.visitsUsedInCycle + more.visitsUsedInCycle,
  budgetUsedInCycle: usage.budgetUsedInCycle + more.budgetUsedInCycle,
  luxuryUsedInCycle: usage.luxuryUsedInCycle + more.luxuryUsedInCycle,
});

/** How many more visits at this level the plan allows after `usage`. */
function visitsLeftAt(level, plan, usage) {
  const byBudget = Math.floor((plan.budget - usage.budgetUsedInCycle) / LEVEL_WEIGHT[level]);
  const byLuxury = plan.maxLuxury && isLuxury(level) ? plan.maxLuxury - usage.luxuryUsedInCycle : Infinity;
  return Math.max(0, Math.min(byBudget, plan.maxVisits - usage.visitsUsedInCycle, byLuxury));
}

export const canVisitLevel = (level, plan, usage) => visitsLeftAt(level, plan, usage) > 0;

/** What a visit at `level` leaves on the check-in: the level it counted as and the limits it was accepted under (settlement reads them). */
export const passVisitRecord = (level, plan) => ({ level, budget: plan.budget, maxVisits: plan.maxVisits });

const countsAt = (plan, usage) => Object.fromEntries(COUNTED_LEVELS.map(l => [l, visitsLeftAt(l, plan, usage)]));
const NOTHING_USED = Object.freeze(cycleUsageOf([]));

/** The catalogue view of a plan: how many visits a cycle at each level, when they are all made at that level. */
export function visitsByLevel(plan) {
  const max = countsAt(plan, NOTHING_USED);
  return PASS_LEVELS.map(level => ({ level, visits: max[level] }));
}

/** How many visits a cycle a fresh pass gives at this gym; 0 when the pass does not open it. */
export function visitsAtGym(plan, gym) {
  const level = passLevelOf(gym);
  return level ? visitsLeftAt(level, plan, NOTHING_USED) : 0;
}

/**
 * What a member may be shown about their pass: for each level the visits left, the most a fresh pass gives, and
 * (`after`) what every level is left with once one visit is made there. `listed` is false for the level above Luxury,
 * which only a gym that dear is shown with.
 */
export function passVisitSummary(plan, usage) {
  const left = countsAt(plan, usage);
  const max = countsAt(plan, NOTHING_USED);
  return {
    visitsMade: usage.visitsUsedInCycle,
    levels: COUNTED_LEVELS.map(level => ({
      level, listed: level !== ABOVE_LUXURY, left: left[level], max: max[level],
      after: left[level] > 0
        ? countsAt(plan, addUsage(usage, cycleUsageOf([{ passVisit: { level } }])))
        : null,
    })),
  };
}

/** The higher levels that lose a visit when one is made at `level`: [{ level, from, to }]. Empty when nothing higher changes. */
export function higherLevelDrops(summary, level) {
  const here = summary?.levels.find(l => l.level === level);
  if (!here?.after) return [];
  return summary.levels
    .filter(l => l.listed && PASS_LEVELS.indexOf(l.level) > COUNTED_LEVELS.indexOf(level) && here.after[l.level] < l.left)
    .map(l => ({ level: l.level, from: l.left, to: here.after[l.level] }));
}
