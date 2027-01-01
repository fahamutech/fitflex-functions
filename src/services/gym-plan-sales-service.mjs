// An owner sees each of the gym's own plans and passes sold in the app, FitFlex's commission and what is left for the gym
// (GYM_PLAN_SALES, off by default; docs/gym-plan-sales.md). It only reads: it pays nobody and changes no payment.
import { operatorGymIds } from '../shared/operator-gym-selection.mjs';
import { eatDay, isDay, monthRange, readMonth } from '../shared/gym-cash-book.mjs';
import { commissionAt, planOf, splitSale, totalsOf } from '../shared/gym-plan-sales.mjs';

export const MAX_LISTED = 500;
const fail = (error, status, extra = {}) => ({ error, status, ...extra });

/** @param startsOn () => 'YYYY-MM-DD' (EAT), the first day whose sales count, and anything else when none was set: then it stays off */
export function createGymPlanSalesService({ db, enabled = () => false, startsOn = () => null, now = () => new Date() }) {
  /** Payments FitFlex received for this gym's own plans. A membership paid at the desk went to the gym and is not one. */
  const sold = (gymId, from, to) => db('PaymentRequest as p')
    .leftJoin('Subscription as s', 's.id', 'p.subscriptionId').leftJoin('GymPassPurchase as g', 'g.id', 'p.passPurchaseId').leftJoin('User as u', 'u.id', 'p.memberId')
    .where('p.status', 'approved').whereNot('p.provider', 'admin_manual').where('p.amountTzs', '>', 0).where('p.decidedAt', '>=', from).where('p.decidedAt', '<', to)
    .where(w => w.where('g.gymId', gymId).orWhere(x => x.whereNull('p.passPurchaseId').where('s.homeGymId', gymId).whereIn('s.type', ['direct_sub', 'trainer_pass'])))
    .orderBy('p.decidedAt', 'desc').orderBy('p.id')
    .select('p.id', 'p.amountTzs', 'p.decidedAt', 'p.passPurchaseId', 'g.snapshot', 's.type', 'u.displayName as buyer', db.raw('COALESCE(p.plan, s.plan) AS plan'),
      // A refund FitFlex agreed to. One that is only asked for, or was refused, changes nothing.
      db.raw(`(SELECT COALESCE(SUM(r."amountTzs"), 0) FROM "Refund" r WHERE r."paymentRequestId" = p.id AND r.status IN ('approved', 'paid')) AS "refundedTzs"`));

  async function month({ owner, gymId, query = {} }) {
    const first = startsOn();
    if (!enabled() || !isDay(first)) return fail('feature_disabled', 404);
    if (!operatorGymIds(owner).includes(String(gymId))) return fail('not_your_gym', 403);
    const gym = await db('Gym').where({ id: String(gymId) }).first('id', 'name');
    if (!gym) return fail('gym_not_found', 404);
    const today = eatDay(now());
    const asked = readMonth(query?.month, today);
    if (asked.error) return asked;
    const r = monthRange(asked.month);
    const begin = new Date(`${first}T00:00:00+03:00`);
    const [rows, rates] = await Promise.all([
      begin < r.end ? sold(gym.id, begin > r.start ? begin : r.start, r.end) : [],
      db('GymPlanCommission').where({ gymId: gym.id }).orWhereNull('gymId').select('gymId', 'pct', 'effectiveFrom'),
    ]);
    const sales = rows.map(p => ({
      id: p.id, buyer: p.buyer ?? null, plan: planOf(p), paidAt: new Date(p.decidedAt).toISOString(), onDate: eatDay(p.decidedAt),
      ...splitSale({ priceTzs: Number(p.amountTzs), refundedTzs: Number(p.refundedTzs), pct: commissionAt(rates, p.decidedAt) }),
    }));
    return {
      gym, month: r.month, today, startsOn: first, currency: 'TZS', commissionPct: commissionAt(rates, now()),
      totals: totalsOf(sales), sales: sales.slice(0, MAX_LISTED), moreSales: sales.length > MAX_LISTED,
    };
  }

  return { month };
}
