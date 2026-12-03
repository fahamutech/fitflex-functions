// Partner monetisation · P4b Modular add-ons (docs/partner-addons-api.md; owner authorisation 2026-12-03).
//
// EVERY ROUTE answers 404 feature_disabled unless PARTNER_ADDONS is on (which needs PARTNER_BILLING, and so
// PARTNER_PLANS and PARTNER_COMMERCIAL). Every add-on record is a TEST record. An add-on can only add to what a
// partner is entitled to; nothing here restricts a partner or touches commissions, settlements, payouts or AzamPay.
//
// Who may do what:
//   read                               any revenue scope, or partner_plans | partner_commercial | partner_commercial_approve
//   create an add-on, draft a version  partner_commercial          (a draft sells nothing)
//   publish / retire a version, set a price, grant a complimentary or promotional add-on
//                                      a request on /admin/partner-billing/requests: partner_commercial asks,
//                                      partner_commercial_approve decides (never the person who asked or drafted)
//   end an add-on now                  a request: partner_finance_adjust asks, partner_finance_approve decides
//   order for a partner, cancel, resume  partner_billing
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerAddOnService as addOns, partnerPlanService as plans } from '../src/bootstrap/services.mjs';
import { partnerAddOnsOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const BASE = '/admin/partner-addons';
const enabled = (_req, res, next) => (partnerAddOnsOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const read = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_finance_view', 'partner_billing', 'partner_billing_verify', 'partner_billing_approve', 'partner_finance_adjust', 'partner_finance_approve', 'partner_plans', 'partner_commercial', 'partner_commercial_approve')]);
const configure = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_commercial')]);
const operate = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_billing')]);
const partner = method => routeGuard(method, [enabled, requireAuth()]);
const q = req => req.query || {};
const body = req => (req.body && typeof req.body === 'object' ? req.body : {});

async function answer(res, work) {
  try {
    const out = await work();
    if (out?.error) {
      const { error, status, ...rest } = out;
      return res.status(status || 400).json({ error, ...rest });
    }
    const { status, ...rest } = out || {};
    return res.status(status || 200).json(rest);
  } catch (err) {
    console.error('[partner-addons] failed:', err?.message);
    return res.status(503).json({ error: 'partner_addons_unavailable' });
  }
}
const get = (path, description, work) => ({ created, method: 'get', path: `${BASE}${path}`, description: `PARTNER_ADDONS. ${description} TEST data.`, onGuard: read('get'), onRequest: (req, res) => answer(res, () => work(req)) });
const post = (path, description, guard, work) => ({ created, method: 'post', path: `${BASE}${path}`, description: `PARTNER_ADDONS. ${description}`, onGuard: guard('post'), onRequest: (req, res) => answer(res, () => work(req, req.user.sub)) });

export const partnerAddOnOverview = get('/overview', 'Counts: add-on products, published versions, add-ons held (purchased, complimentary, promotional), awaiting payment, in grace, pending orders. `enforcement` is always false.', () => addOns.overview());
export const partnerAddOnCatalogue = get('/catalogue', 'Every add-on with its versions, entitlement grants, merge method, billing model, quantity rules, eligibility, dependencies and prices; the allowed values and the add-on state transitions.', () => addOns.catalogue());
export const partnerAddOnInstances = get('/instances', 'Add-ons held by partners. Filters: billingAccountId, addOnId, status (comma list), limit.', req => addOns.instances(q(req)));
export const partnerAddOnOrders = get('/orders', 'Add-on orders (purchase intents). Filters: billingAccountId, status, limit.', req => addOns.orders(q(req)));
export const partnerAddOnEvents = get('/events', 'Add-on history (append-only). Filters: billingAccountId, addOnId, kind, limit.', req => addOns.events(q(req)));
export const partnerAddOnAvailable = get('/available/:subjectType/:subjectId', 'What one partner could hold now: each published add-on for their partner type with its prices, whether they are eligible and why not. A partner on the free default plan is eligible like any other unless a rule says otherwise.', req => addOns.availableFor({ subjectType: req.params.subjectType, subjectId: req.params.subjectId }));

export const partnerAddOnCreate = post('/catalogue', 'Body { key, name, nameSw?, description?, family, partnerTypes }: a new add-on product. Sells nothing until a version is approved. 409 addon_key_taken.', configure, (req, actor) => addOns.createAddOn({ ...body(req), actor }));
export const partnerAddOnDraft = post('/catalogue/:addOnId/versions', 'Body { kind, grants { features, limits }, mergeMethod, billingModel, billingPeriod?, expiryPolicy?, durationDays?, renewalPolicy?, minQuantity?, maxQuantity?, eligibility?: [{ kind: plan | min_plan_rank | max_plan_rank | cohort, refId?, value?, effect: allow | deny }], dependencies?: [{ kind: requires | incompatible, otherAddOnId }], taxPolicyRef?, agreementRef? }: a draft version, checked against the feature registry. 400 invalid_addon_version { field }.', configure, (req, actor) => addOns.saveDraft({ addOnId: req.params.addOnId, body: body(req), actor }));
export const partnerAddOnDraftUpdate = post('/catalogue/:addOnId/versions/:versionId', 'Replace a draft version (same body). An approved version is never edited: 409 addon_version_not_draft.', configure, (req, actor) => addOns.saveDraft({ addOnId: req.params.addOnId, versionId: req.params.versionId, body: body(req), actor }));
export const partnerAddOnOrder = post('/orders', 'Body { subjectType, subjectId | billingAccountId, addOnVersionId, quantity?, billingPeriod? }: order an add-on for a partner (no paid subscription is needed) → the add-on (payment_pending), its charge and a draft invoice. Active only after a verified, approved payment. 409 addon_not_eligible | addon_dependency_missing | addon_incompatible | addon_quantity_exceeded | invalid_quantity | price_not_set | addon_not_for_sale | tax_configuration_missing.', operate, (req, actor) => addOns.order({ ...body(req), actor, role: 'admin' }));
export const partnerAddOnCancel = post('/instances/:id/cancel', 'Body { reason }: withdraw an unpaid order (invoice still a draft), or book the end of a recurring add-on for its period end. Ending an add-on NOW is an approved addon_end request. 409 invoice_open | not_cancellable.', operate, (req, actor) => addOns.cancel({ id: req.params.id, reason: body(req).reason, actor }));
export const partnerAddOnResume = post('/instances/:id/resume', 'Withdraw a booked cancellation before the period ends.', operate, (req, actor) => addOns.resume({ id: req.params.id, actor }));

// ── The partner's own contract (portal and app; the screens are P6) ──────────
// Only the billed partner themself: staff see and order nothing.
async function mine(req) {
  const subject = await plans.subjectOf(req.user);
  if (subject?.error) return subject;
  if (!subject.self) return { error: 'acl_forbidden', status: 403 };
  return subject;
}
const own = work => async (req, res) => {
  try {
    const subject = await mine(req);
    if (subject.error) return res.status(subject.status).json({ error: subject.error });
    return await answer(res, () => work(req, subject));
  } catch (err) {
    console.error('[partner-addons] failed:', err?.message);
    return res.status(503).json({ error: 'partner_addons_unavailable' });
  }
};
export const partnerOwnAddOns = {
  created, method: 'get', path: '/partner/addons',
  description: 'PARTNER_ADDONS. The add-ons the signed-in gym owner, trainer or vendor could hold: prices, eligibility and what they already hold. Works for a partner on the free default plan. Staff: 403.',
  onGuard: partner('get'), onRequest: own((req, subject) => addOns.availableFor(subject)),
};
export const partnerOwnAddOnOrder = {
  created, method: 'post', path: '/partner/addons/orders',
  description: 'PARTNER_ADDONS. Body { addOnVersionId, quantity?, billingPeriod? }: the caller orders an add-on for their own account. Creates a draft invoice; nothing is active until a payment is verified and approved.',
  onGuard: partner('post'), onRequest: own((req, subject) => addOns.order({ ...body(req), subjectType: subject.subjectType, subjectId: subject.subjectId, billingAccountId: null, actor: req.user.sub, role: 'partner' })),
};
