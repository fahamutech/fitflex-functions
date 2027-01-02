// Partner monetisation · P4b + P4b.1 Modular add-ons (docs/partner-addons-api.md; owner authorisation 2026-12-03).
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
//   order for a partner, cancel, resume, renew early, book a lower quantity  partner_billing
//   extend an add-on                   a request: partner_commercial asks, partner_commercial_approve decides
//   mark a service delivered           partner_billing      (delivery is not payment)
//   families, product details          partner_commercial   (classifications; they sell nothing)
//   simulate                           any reader. Writes nothing and creates no obligation.
//   a partner placing an order themself  only with PARTNER_ADDONS_SELF_SERVICE (off; live purchases are not authorised)
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerAddOnService as addOns, partnerPlanService as plans } from '../src/bootstrap/services.mjs';
import { partnerAddOnsOn, partnerAddOnsSelfServiceOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { partnerContract, partnerErrorBody, partnerAddOnOffers, partnerAddOnHeld, partnerAddOnPreview } from '../src/shared/partner-response-contract.mjs';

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
export const partnerAddOnInstances = get('/instances', 'Add-ons held by partners. Filters: partnerType, subjectType, subjectId, billingAccountId, cohortId, addOnId, addOnVersionId, billingPeriod, source, status (comma list), from, to, limit.', req => addOns.instances(q(req)));
export const partnerAddOnOrders = get('/orders', 'Add-on orders (purchase intents). Filters: billingAccountId, status, limit.', req => addOns.orders(q(req)));
export const partnerAddOnEvents = get('/events', 'Add-on history (append-only). Filters: billingAccountId, addOnId, kind, limit.', req => addOns.events(q(req)));
export const partnerAddOnAvailable = get('/available/:subjectType/:subjectId', 'What one partner could hold now: each published add-on for their partner type with its prices, whether they are eligible and why not. A partner on the free default plan is eligible like any other unless a rule says otherwise.', req => addOns.availableFor({ subjectType: req.params.subjectType, subjectId: req.params.subjectId }));

export const partnerAddOnCreate = post('/catalogue', 'Body { key, name, nameSw?, description?, familyKey?, partnerTypes }: a new add-on product. Sells nothing until a version is approved. 409 addon_key_taken.', configure, (req, actor) => addOns.createAddOn({ ...body(req), actor }));
export const partnerAddOnDraft = post('/catalogue/:addOnId/versions', 'Body { kind, grants { features, limits }, mergeMethod, billingModel, billingPeriod?, expiryPolicy?, durationDays?, renewalPolicy?, minQuantity?, maxQuantity?, billingAlignment?: independent | subscription, firstPeriodPolicy?: full_period | future_activation | initial_price, eligibility?: [{ kind: plan | min_plan_rank | max_plan_rank | cohort | account | requires_feature, refId?, value?, effect: allow | deny }], dependencies?: [{ kind: requires | incompatible, otherAddOnId }], taxPolicyRef?, agreementRef? }: a draft version, checked against the feature registry. 400 invalid_addon_version { field }.', configure, (req, actor) => addOns.saveDraft({ addOnId: req.params.addOnId, body: body(req), actor }));
export const partnerAddOnDraftUpdate = post('/catalogue/:addOnId/versions/:versionId', 'Replace a draft version (same body). An approved version is never edited: 409 addon_version_not_draft.', configure, (req, actor) => addOns.saveDraft({ addOnId: req.params.addOnId, versionId: req.params.versionId, body: body(req), actor }));
export const partnerAddOnOrder = post('/orders', 'Body { subjectType, subjectId | billingAccountId, addOnVersionId, quantity?, billingPeriod?, startsAt? }: order an add-on for a partner (no paid subscription is needed unless the add-on follows the subscription: 409 subscription_required) → the add-on (payment_pending), its charge and a draft invoice. Active only after a verified, approved payment. 409 addon_not_deliverable | addon_already_included | addon_already_unlimited | addon_overlaps_pending | addon_exceeds_operational_cap | addon_feature_required | addon_not_eligible | addon_dependency_missing | addon_incompatible | addon_quantity_exceeded | invalid_quantity | price_not_set | addon_not_for_sale | tax_configuration_missing.', operate, (req, actor) => addOns.order({ ...body(req), actor, role: 'admin', authorize: null }));
export const partnerAddOnCancel = post('/instances/:id/cancel', 'Body { reason }: withdraw an unpaid order (invoice still a draft), or book the end of a recurring add-on for its period end. Ending an add-on NOW is an approved addon_end request. 409 invoice_open | not_cancellable.', operate, (req, actor) => addOns.cancel({ id: req.params.id, reason: body(req).reason, actor }));
export const partnerAddOnResume = post('/instances/:id/resume', 'Withdraw a booked cancellation before the period ends.', operate, (req, actor) => addOns.resume({ id: req.params.id, actor }));

export const partnerAddOnReport = get('/report', 'Revenue and adoption, TEST figures: invoiced and collected by base subscription, recurring add-on and one-time add-on; complimentary and discounted add-ons; receivables, credits, renewals, cancellations, active add-ons, adoption per product and the attachment rate, each with its definition. Filters: partnerType, subjectType, subjectId, billingAccountId, planVersionId, addOnVersionId, cohortId, arrangementId, billingPeriod, status, from, to.', req => addOns.report(q(req)));
export const partnerAddOnSimulate = { created, method: 'post', path: `${BASE}/simulate`, description: 'PARTNER_ADDONS. Body { subjectType, subjectId, planVersionId?, items: [{ addOnVersionId, quantity?, billingPeriod? }], at?, billingPeriod? }: the entitlements (with their sources), added capacity, redundant benefits, eligibility, dependency and cap problems, protected commitments, recurring and one-time price, test tax and an estimated consolidated invoice for a proposed basket. WRITES NOTHING: no account, charge, invoice, order or event; `createsObligation` is always false. TEST data.', onGuard: read('post'), onRequest: (req, res) => answer(res, () => addOns.simulate({ ...body(req), asPartner: false })) };
export const partnerAddOnFamilySave = post('/families', 'Body { key, name, nameSw?, description?, sortOrder?, status? }: create or update a product family (a classification such as Promote, Intelligence, Teams). Sells nothing.', configure, (req, actor) => addOns.saveFamily({ ...body(req), actor }));
export const partnerAddOnUpdate = post('/catalogue/:addOnId', 'Body { name?, nameSw?, description?, familyKey?, status? }: product details and family. The key and partner types never change; versions are unaffected.', configure, (req, actor) => addOns.updateAddOn({ ...body(req), id: req.params.addOnId, actor }));
export const partnerAddOnQuantity = post('/instances/:id/quantity', 'Body { quantity | null }: book a LOWER quantity from the next renewal (null clears it). What was paid for stays until then. More capacity is a new order: 409 use_order_for_increase.', operate, (req, actor) => addOns.changeQuantity({ id: req.params.id, quantity: body(req).quantity ?? null, actor }));
export const partnerAddOnRenew = post('/instances/:id/renew', 'Raise the next period\'s charge now (early renewal) for an add-on with its own billing dates. The same renewal the run would raise: never a second one. 409 renews_with_subscription | not_renewable.', operate, (req, actor) => addOns.renewNow({ id: req.params.id, actor }));
export const partnerAddOnFulfilment = post('/instances/:id/fulfilment', 'Body { status: pending | in_progress | delivered | cancelled, note }: delivery of a professional service. Separate from payment: an unpaid order cannot be delivered. 409 fulfilment_not_applicable | addon_not_live | already_delivered.', operate, (req, actor) => addOns.setFulfilment({ id: req.params.id, status: body(req).status, note: body(req).note, actor }));

// ── The partner's own contract (portal and app; the screens are P6) ──────────
// Only the billed partner themself: staff see and order nothing.
async function mine(req) {
  const subject = await plans.subjectOf(req.user);
  if (subject?.error) return subject;
  if (!subject.self) return { error: 'acl_forbidden', status: 403 };
  return subject;
}
// P6.1 §3: buying, renewing, resuming or stopping an add-on needs explicit billing authority (a designated gym billing
// owner; trainers and vendors are their own account). Reading what one holds does not.
async function authorised(subject, { usageOrderOf = null } = {}) {
  const a = typeof plans.commercialAuthorityOf === 'function' ? await plans.commercialAuthorityOf(subject) : { authorised: true };
  if (a.authorised) return null;
  // OD-1 (24 Dec 2026): an owner designated for some of their gyms may ORDER a prepaid usage pack that grants no
  // entitlement: usage is funded only at designated gyms, so the pack can never benefit an undesignated gym.
  if (a.scope?.usageOnly && usageOrderOf && await addOns.isUsageOnlyVersion(usageOrderOf)) return null;
  return { error: a.reason, status: 409 };
}
// P7.0 L-2: the same authority, read again INSIDE the add-on transaction (under the gym billing-owner locks). A usage-only
// pack order (OD-1) accepts usage-scoped authority; everything else needs full authority. For an order it answers a
// Promise (the catalogue is read once to decide whether the version is usage-only); the route awaits it.
function guardFor(subject, usageVersionId = null) {
  if (typeof plans.authorityGuard !== 'function') return null;
  if (!usageVersionId) return plans.authorityGuard(subject);
  return addOns.isUsageOnlyVersion(usageVersionId).then(usageOnly => plans.authorityGuard(subject, { usageOnly }));
}
// P6.1 §4: every partner answer passes an explicit partner response contract (`view`).
const own = (work, view = o => partnerContract(o, 'addons'), { commercial = false, usageOrder = false } = {}) => async (req, res) => {
  try {
    const subject = await mine(req);
    if (subject.error) return res.status(subject.status).json({ error: subject.error });
    if (commercial) {
      const refused = await authorised(subject, { usageOrderOf: usageOrder ? body(req).addOnVersionId : null });
      if (refused) return res.status(refused.status).json({ error: refused.error });
    }
    return await answer(res, async () => { const o = await work(req, subject); return o?.error ? partnerErrorBody(o) : view(o); });
  } catch (err) {
    console.error('[partner-addons] failed:', err?.message);
    return res.status(503).json({ error: 'partner_addons_unavailable' });
  }
};
export const partnerOwnAddOns = {
  created, method: 'get', path: '/partner/addons',
  description: 'PARTNER_ADDONS. The add-ons the signed-in gym owner, trainer or vendor could hold: prices, eligibility and what they already hold. Works for a partner on the free default plan. Staff: 403.',
  onGuard: partner('get'), onRequest: own((req, subject) => addOns.availableFor(subject), partnerAddOnOffers),
};
export const partnerOwnAddOnOrder = {
  created, method: 'post', path: '/partner/addons/orders',
  description: 'PARTNER_ADDONS. Purchase intent. Body { addOnVersionId, quantity?, billingPeriod?, startsAt? }: the caller orders an add-on for their own account. 409 self_service_disabled unless PARTNER_ADDONS_SELF_SERVICE is on (it is not: live partner purchases are not authorised). Creates a draft invoice; nothing is active until a payment is verified and approved.',
  onGuard: partner('post'), onRequest: own(async (req, subject) => addOns.order({ ...body(req), subjectType: subject.subjectType, subjectId: subject.subjectId, billingAccountId: null, actor: req.user.sub, role: 'partner', authorize: await guardFor(subject, body(req).addOnVersionId) }), partnerAddOnHeld, { commercial: true, usageOrder: true }),
};

const ownInstance = (work, opts = { commercial: true }) => own(async (req, subject) => work(req, (await addOns.ownAccountId(subject)) || '-', subject), partnerAddOnHeld, opts);
export const partnerOwnAddOnsMine = {
  created, method: 'get', path: '/partner/addons/mine',
  description: 'PARTNER_ADDONS. The caller\'s own add-ons with their status, period, renewal, booked changes and (for a service) delivery status. Their billing account only.',
  onGuard: partner('get'), onRequest: own((req, subject) => addOns.mine(subject), partnerAddOnHeld),
};
export const partnerOwnAddOnPreview = {
  created, method: 'post', path: '/partner/addons/preview',
  description: 'PARTNER_ADDONS. Body { items: [{ addOnVersionId, quantity?, billingPeriod? }] }: price and entitlement preview for the caller\'s own account: what would change, why something cannot be bought, the estimated invoice. Writes nothing and creates no obligation.',
  onGuard: partner('post'), onRequest: own((req, subject) => addOns.simulate({ items: body(req).items, subjectType: subject.subjectType, subjectId: subject.subjectId, asPartner: true }), partnerAddOnPreview),
};
export const partnerOwnAddOnCancel = {
  created, method: 'post', path: '/partner/addons/:id/cancel',
  description: 'PARTNER_ADDONS. Body { reason }: the caller withdraws their unpaid order, or books the end of their recurring add-on for the period end. Another account\'s add-on: 404.',
  onGuard: partner('post'), onRequest: ownInstance((req, accountId, subject) => addOns.cancel({ id: req.params.id, reason: body(req).reason, actor: req.user.sub, billingAccountId: accountId, authorize: guardFor(subject) })),
};
export const partnerOwnAddOnResume = {
  created, method: 'post', path: '/partner/addons/:id/resume',
  description: 'PARTNER_ADDONS. The caller withdraws a booked cancellation before the period ends. Another account\'s add-on: 404.',
  onGuard: partner('post'), onRequest: ownInstance((req, accountId, subject) => addOns.resume({ id: req.params.id, actor: req.user.sub, billingAccountId: accountId, authorize: guardFor(subject) })),
};
export const partnerOwnAddOnRenew = {
  created, method: 'post', path: '/partner/addons/:id/renew',
  description: 'PARTNER_ADDONS. Early renewal of the caller\'s own add-on. 409 self_service_disabled unless PARTNER_ADDONS_SELF_SERVICE is on.',
  onGuard: partner('post'), onRequest: ownInstance((req, accountId, subject) => (partnerAddOnsSelfServiceOn() ? addOns.renewNow({ id: req.params.id, actor: req.user.sub, billingAccountId: accountId, authorize: guardFor(subject) }) : { error: 'self_service_disabled', status: 409 })),
};
