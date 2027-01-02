// Partner plans · P1 foundation — REST surface (docs/partner-plans-api.md; parent repo
// docs/plans/partner-monetisation-assessment-2026-11-29.md, owner authorisation 2026-11-29).
//
// Dormant unless PARTNER_PLANS is set: every route here answers 404 feature_disabled before
// sign-in is checked. All five routes are GET and read-only. Nothing is charged, and no other
// route consults a plan: a partner can do exactly what they could before.
//
//   Partners: gym owners and gym staff, trainers, vendors and vendor staff read the catalogue for
//   their kind of partner and their own organisation's plan. Staff inherit the plan of the gym's
//   billing owner / their vendor; the answer never names another person's account.
//   Admins: `partner_plans` reads the catalogue, the subscriptions and what one partner resolves
//   to. Super-admins pass.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerPlanService as svc } from '../src/bootstrap/services.mjs';
import { partnerPlansOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { partnerContract, partnerErrorBody } from '../src/shared/partner-response-contract.mjs';
import { PARTNER_PLAN_ROLES } from '../src/shared/partner-plans.mjs';

const created = new Date().toISOString();

/** First guard on every route: with the flag off the routes do not exist. */
const plansEnabled = (_req, res, next) => (partnerPlansOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const partnerGuard = routeGuard('get', [plansEnabled, requireAuth(...PARTNER_PLAN_ROLES)]);
const adminGuard = routeGuard('get', [plansEnabled, requireAuth('admin'), requireAcl('partner_plans')]);

function send(res, out) {
  if (out?.error) {
    const { error, status, ...rest } = out;
    return res.status(status).json({ error, ...rest });
  }
  return res.json(out);
}
const text = v => (typeof v === 'string' ? v : undefined);

async function answer(res, work) {
  try {
    return send(res, await work());
  } catch (err) {
    console.error('[partner-plans] read failed:', err?.message);
    return res.status(503).json({ error: 'partner_plans_unavailable' });
  }
}

// P6.1 §4: partner answers go through the partner response contract.
const GROUP = 'plans'; // P7.0 §5 allow-list family
const answerP = (res, work) => answer(res, async () => { const o = await work(); return o?.error ? partnerErrorBody(o) : partnerContract(o, GROUP); });

export const partnerPlanCatalogue = {
  created, method: 'get', path: '/partner/plans',
  description: 'Partner: the plans for my kind of partner (gym, trainer or vendor), lowest first. `{ partnerType, plans: [{ key, partnerType, name, nameSw, rank, isDefault, version, priceTzs, currency, billingPeriod, trialDays, graceDays, entitlements: { features, limits } }] }`. In `entitlements`, "*" means every feature / every limit and -1 means unlimited. Read-only. 404 feature_disabled while PARTNER_PLANS is off.',
  onGuard: partnerGuard,
  onRequest: (req, res) => answerP(res, () => svc.catalogue(req.user)),
};

export const myPartnerPlan = {
  created, method: 'get', path: '/me/partner-plan',
  description: 'Partner: my organisation\'s plan and what it allows. Gym staff get the plan of their gym\'s billing owner (optional ?gymId= for staff of several gyms; a gym that is not theirs is 404 not_found), vendor staff their vendor\'s. `{ partnerType, billingSubject: { type, self, gymId? }, plan, version, isDefaultPlan, subscription, entitlements: { features, limits }, restrictionsApplied: false }`. Without a subscription this is the default plan. 403 acl_forbidden when the account no longer holds the role; 409 no_gym / billing_owner_not_found for gym staff without a gym or whose gym has no owner account. Read-only: nothing is refused because of a plan.',
  onGuard: partnerGuard,
  onRequest: (req, res) => answerP(res, () => svc.myPlan(req.user, { gymId: text(req.query?.gymId) })),
};

export const adminPartnerPlans = {
  created, method: 'get', path: '/admin/partner-plans',
  description: 'Admin (`partner_plans`): every plan with every version, and how the module is switched. `{ enforcement: off|shadow|enforce, partnerTypes, plans: [{ id, key, partnerType, name, nameSw, rank, isDefault, status, currentVersion, versions: [...] }] }`. Read-only in P1.',
  onGuard: adminGuard,
  onRequest: (_req, res) => answer(res, () => svc.adminPlans()),
};

export const adminPartnerSubscriptions = {
  created, method: 'get', path: '/admin/partner-subscriptions',
  description: 'Admin (`partner_plans`): partner subscriptions, newest first. Query: status (trialing|active|past_due|grace|cancelled|expired), partnerType (gym|trainer|vendor), limit (default 50, max 200), cursor. `{ items, nextCursor }`. Partners without a subscription are on their default plan and are not listed. 400 invalid_filter + field. Read-only.',
  onGuard: adminGuard,
  onRequest: (req, res) => answer(res, () => svc.adminSubscriptions({
    status: text(req.query?.status), partnerType: text(req.query?.partnerType), limit: req.query?.limit, cursor: text(req.query?.cursor),
  })),
};

export const adminPartnerSubscriptionResolve = {
  created, method: 'get', path: '/admin/partner-subscriptions/resolve',
  description: 'Admin (`partner_plans`): what one partner resolves to and why. Query: subjectType (gym_owner|trainer|vendor), subjectId (that account\'s user id). `{ subjectType, subjectId, partnerType, billingAccountId, plan, version, isDefaultPlan, subscription, entitlements, sources, enforcement, restrictionsApplied: false }`. 400 invalid_filter + field, 404 not_found. Read-only.',
  onGuard: adminGuard,
  onRequest: (req, res) => answer(res, () => svc.adminResolve({ subjectType: text(req.query?.subjectType), subjectId: text(req.query?.subjectId) })),
};
