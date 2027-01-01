// What a gym's own plans and passes sold in the app leave for the gym (docs/gym-plan-sales.md). Pure: no database, no clock.

/** Kinds of plan an owner sees: the standard plans, the gym's own passes, and passes for trainers who train there. */
const STANDARD = ['daily', 'weekly', 'monthly'];

/** The commission in force at an instant, from rows of GymPlanCommission: the gym's own agreed rate, else the general one. */
export function commissionAt(rates, at) {
  const t = +new Date(at);
  const started = rates.filter(r => +new Date(r.effectiveFrom) <= t).sort((a, b) => new Date(b.effectiveFrom) - new Date(a.effectiveFrom));
  const rate = started.find(r => r.gymId) ?? started[0];
  return rate ? Number(rate.pct) : null;
}

/** One sale's money in whole TZS. What was refunded earns FitFlex nothing and the gym nothing. */
export function splitSale({ priceTzs, refundedTzs = 0, pct }) {
  const back = Math.min(priceTzs, Math.max(0, refundedTzs));
  const kept = priceTzs - back;
  const commissionTzs = Math.round(kept * pct / 100);
  return { priceTzs, refundedTzs: back, commissionPct: pct, commissionTzs, gymTzs: kept - commissionTzs, state: back === 0 ? 'waiting' : kept === 0 ? 'refunded' : 'part_refunded' };
}

/** Totals that add up line by line: sold - refunded = commission + gym. */
export function totalsOf(sales) {
  const sum = k => sales.reduce((n, s) => n + s[k], 0);
  return { count: sales.filter(s => s.state !== 'refunded').length, soldTzs: sum('priceTzs'), refundedTzs: sum('refundedTzs'), commissionTzs: sum('commissionTzs'), gymTzs: sum('gymTzs') };
}

/** Which plan was sold. A pass of the gym's own keeps the name it had that day. */
export function planOf({ passPurchaseId, snapshot, type, plan }) {
  if (passPurchaseId) return { kind: 'custom', name: snapshot?.name ?? null, forTrainer: false };
  return { kind: STANDARD.includes(plan) ? plan : 'other', name: null, forTrainer: type === 'trainer_pass' };
}
