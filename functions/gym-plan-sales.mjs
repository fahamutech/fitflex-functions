// A gym's own plans and passes sold in the app, as its owner sees them (docs/gym-plan-sales.md). Owners only, read only.
// Dormant: answers 404 feature_disabled until GYM_PLAN_SALES is on and GYM_PLAN_SALES_FROM names the first day that counts.
import '../src/bootstrap/init.mjs';
import { requireAuth } from '../src/auth/jwt.mjs';
import { effectiveOperator, requireGymOwner } from '../src/auth/org-authz.mjs';
import { gymPlanSalesService, resolveRequestUser } from '../src/bootstrap/services.mjs';
import { gymPlanSalesOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const path = '/owner/gyms/:gymId/plan-sales';
const on = (_req, res, next) => (gymPlanSalesOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));

export const ownerPlanSales = {
  created: new Date().toISOString(), method: 'get', path,
  description: 'Gym owner (GYM_PLAN_SALES): one month of the gym\'s own plans and passes that members and trainers bought in the app. Query: month (YYYY-MM, this month when left out). { gym, month, today, startsOn, currency, commissionPct (now), totals { count, soldTzs, refundedTzs, commissionTzs, gymTzs }, sales [{ id, buyer, plan { kind: daily | weekly | monthly | custom | other, name (custom), forTrainer }, paidAt, onDate, priceTzs, refundedTzs, commissionPct, commissionTzs, gymTzs, state: waiting | part_refunded | refunded }], moreSales }. Newest first, at most 500 listed; totals count them all. soldTzs - refundedTzs = commissionTzs + gymTzs. Shown only: no money moves. 400 invalid_field { field: month }; 403 not_your_gym.',
  onGuard: routeGuard('get', [on, requireAuth('gym_operator'), requireGymOwner(`GET ${path}`)]),
  onRequest: async (req, res) => {
    try {
      const owner = effectiveOperator(req, await resolveRequestUser(req));
      if (!owner) return res.status(404).json({ error: 'user_not_found' });
      const { error, status, ...rest } = await gymPlanSalesService.month({ owner, gymId: req.params?.gymId, query: req.query || {} });
      return error ? res.status(status).json({ error, ...rest }) : res.status(200).json(rest);
    } catch (err) {
      console.error(`[gym-plan-sales] GET ${path} failed:`, err?.code ?? err?.name);
      return res.status(500).json({ error: 'gym_plan_sales_failed' });
    }
  },
};
