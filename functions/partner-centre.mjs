// Partner monetisation · P6 Partner Commercial Centre — REST surface (docs/partner-centre-api.md).
//
// Dormant: every route answers 404 feature_disabled before sign-in is checked while PARTNER_COMMERCIAL_CENTRE (needs PARTNER_PLANS)
// is off. Subscription actions also need PARTNER_SUBSCRIPTION_SELF_SERVICE (+ PARTNER_BILLING): 409 self_service_disabled.
//
//   Partners (gym owners, trainers, vendors; gym staff and vendor staff read only their plan and what it allows):
//     GET  /partner/centre                          overview (owner: money strip, subscription, sections; staff: plan only)
//     GET  /partner/centre/entitlements             what the plan gives and why (plan, add-on, arrangement, adjusted, default)
//     GET  /partner/centre/plans                    owner: compare plans, prices with test tax, the action each plan offers
//     POST /partner/centre/subscription/preview     owner: what an action would do; writes nothing
//     POST /partner/centre/subscription/:action     owner: subscribe | trial | schedule_change | clear_scheduled_change | cancel | resume | withdraw
//     GET  /partner/centre/notifications            owner: prepared billing notices (delivery off)
//     GET  /partner/centre/terms                    policy explanations; legal texts are drafts (nothing to accept)
//     GET/POST /partner/centre/enquiries, GET /partner/centre/enquiries/:id, POST …/:id/messages   owner: billing enquiries
//   Admins: `partner_billing` (and read with `partner_finance_view`): list, read, reply to and close enquiries.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerCentreService as svc } from '../src/bootstrap/services.mjs';
import { partnerCentreOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { partnerContract, partnerErrorBody } from '../src/shared/partner-response-contract.mjs';
import { PARTNER_PLAN_ROLES } from '../src/shared/partner-plans.mjs';

const created = new Date().toISOString();
const enabled = (_req, res, next) => (partnerCentreOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const partner = method => routeGuard(method, [enabled, requireAuth(...PARTNER_PLAN_ROLES)]);
const adminRead = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_billing', 'partner_finance_view')]);
const adminWrite = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_billing')]);

function send(res, out) {
  if (out?.error) {
    const { error, status, ...rest } = out;
    if (status === 429 && rest.retryAfterSeconds) res.set('Retry-After', String(rest.retryAfterSeconds));
    return res.status(status || 400).json({ error, ...rest });
  }
  const { status, ...body } = out;
  return res.status(status || 200).json(body);
}
async function answer(res, work) {
  try {
    return send(res, await work());
  } catch (err) {
    console.error('[partner-centre] failed:', err?.message);
    return res.status(503).json({ error: 'partner_centre_unavailable' });
  }
}
// P6.1 §4: every partner answer goes through the partner response contract; admin answers do not.
const GROUP = 'centre'; // P7.0 §5 allow-list family
const answerP = (res, work) => answer(res, async () => { const o = await work(); return o?.error ? partnerErrorBody(o) : partnerContract(o, GROUP); });
const text = v => (typeof v === 'string' ? v : undefined);
const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

export const partnerCentreOverview = {
  created, method: 'get', path: '/partner/centre',
  description: 'PARTNER_COMMERCIAL_CENTRE. The caller\'s commercial overview. Owner: `{ viewer, plan, isDefaultPlan, entitlementCounts, protectedBenefits, sections, subscription, money: { payableNowTzs, openInvoices, overdueInvoices, nextDueAt, accountCreditTzs, creditIsCash:false, underReview, outcomeUnknown, paidNotApplied, nextRenewalAt }, recentNotices }`. Staff: `{ viewer: { role: staff }, plan, entitlementCounts }` only (optional ?gymId=). TEST data; restricts nothing.',
  onGuard: partner('get'), onRequest: (req, res) => answerP(res, () => svc.overview(req.user, { gymId: text(req.query?.gymId) })),
};
export const partnerCentreEntitlements = {
  created, method: 'get', path: '/partner/centre/entitlements',
  description: 'PARTNER_COMMERCIAL_CENTRE. Every registry capability for the caller\'s partner type: `{ key, name, nameSw, category, type, unit, value, unlimited, status: included|limited|unlimited|not_included|planned, origin: plan|add_on|arrangement|adjusted|default|none, protected?, endsAt? }`. Staff see their workplace plan (optional ?gymId=). No cohort rules, arrangement titles or notes.',
  onGuard: partner('get'), onRequest: (req, res) => answerP(res, () => svc.entitlements(req.user, { gymId: text(req.query?.gymId) })),
};
export const partnerCentrePlans = {
  created, method: 'get', path: '/partner/centre/plans',
  description: 'PARTNER_COMMERCIAL_CENTRE. Owner only (staff 403): the plans for my partner type from the server catalogue (never a simulation plan): names, versions, features by status, prices per period with test tax, trial days, and the action each offers (current | subscribe | schedule_downgrade | cancel_to_default | none + reason: not_priced | not_offered | request_pending).',
  onGuard: partner('get'), onRequest: (req, res) => answerP(res, () => svc.planCatalogue(req.user)),
};
export const partnerCentreSubscriptionPreview = {
  created, method: 'post', path: '/partner/centre/subscription/preview',
  description: 'PARTNER_COMMERCIAL_CENTRE. Owner only. Body { action, planVersionId?, billingPeriod? }: the disclosure before confirming — effective date, benefits that change (and those kept by an add-on or arrangement), price, test tax, estimated payable after non-cash credit, renewal, add-on overlap, review needed. Writes nothing; `createsObligation: false`.',
  onGuard: partner('post'), onRequest: (req, res) => answerP(res, () => svc.preview(req.user, body(req))),
};
const action = name => ({
  created, method: 'post', path: `/partner/centre/subscription/${name.replace(/_/g, '-')}`,
  description: `PARTNER_COMMERCIAL_CENTRE + PARTNER_SUBSCRIPTION_SELF_SERVICE (409 self_service_disabled while off). Owner only. ${{
    subscribe: 'Body { planVersionId, billingPeriod }: subscribe or upgrade. Runs the existing lifecycle; the invoice stays a draft until FitFlex finance issues it; nothing changes before a verified payment. 409 not_an_upgrade | already_on_plan | payment_already_pending | price_not_set | simulation_plan.',
    trial: 'Body { planVersionId, billingPeriod }: start the one standard trial, when the billing policy offers trials and the account never had one. 409 trials_not_offered | trial_already_used | subscription_exists.',
    schedule_change: 'Body { planVersionId }: book a LOWER plan for the period end (no proration, no refund). 409 not_a_downgrade | subscription_not_active.',
    clear_scheduled_change: 'Remove a booked plan change.',
    cancel: 'Body { reason (5+ characters) }: cancel at the period end; the paid period is kept; back to the default plan afterwards. 409 not_cancellable | already_scheduled.',
    resume: 'Withdraw a booked cancellation before the period ends. 409 nothing_to_resume | period_already_ended.',
    withdraw: 'Withdraw a plan request FitFlex has not issued an invoice for yet. 409 nothing_to_withdraw | invoice_already_issued.',
  }[name]}`,
  onGuard: partner('post'), onRequest: (req, res) => answerP(res, () => svc.act(req.user, name, body(req))),
});
export const partnerCentreSubscribe = action('subscribe');
export const partnerCentreTrial = action('trial');
export const partnerCentreScheduleChange = action('schedule_change');
export const partnerCentreClearScheduledChange = action('clear_scheduled_change');
export const partnerCentreCancel = action('cancel');
export const partnerCentreResume = action('resume');
export const partnerCentreWithdraw = action('withdraw');

export const partnerCentreNotifications = {
  created, method: 'get', path: '/partner/centre/notifications',
  description: 'PARTNER_COMMERCIAL_CENTRE + PARTNER_BILLING. Owner only. The billing notices FitFlex prepared for my account, newest first, with safe fields only (`delivery: off`: nothing is sent by SMS, e-mail or push). Query limit (max 100).',
  onGuard: partner('get'), onRequest: (req, res) => answerP(res, () => svc.notifications(req.user, { limit: req.query?.limit })),
};
export const partnerCentreTerms = {
  created, method: 'get', path: '/partner/centre/terms',
  description: 'PARTNER_COMMERCIAL_CENTRE. Plain explanations of the billing policy in force (trial, grace, renewal, downgrade/cancel at period end, no proration), credit (non-cash, not withdrawable), payment verification, disputes and documents. `legalStatus: draft_pending_counsel`, `acceptanceRequired: false`.',
  onGuard: partner('get'), onRequest: (req, res) => answerP(res, () => svc.terms(req.user)),
};

export const partnerCentreEnquiries = {
  created, method: 'get', path: '/partner/centre/enquiries',
  description: 'PARTNER_COMMERCIAL_CENTRE. Owner only. My billing enquiries, newest first.',
  onGuard: partner('get'), onRequest: (req, res) => answerP(res, () => svc.myEnquiries(req.user)),
};
export const partnerCentreEnquiryCreate = {
  created, method: 'post', path: '/partner/centre/enquiries',
  description: 'PARTNER_COMMERCIAL_CENTRE. Owner only. Body { category: unrecognised_payment|payment_not_confirmed|invoice_discrepancy|usage_dispute|missing_benefit|account_credit|subscription_change|cancellation, message (10–2000), relatedType?, relatedId? }: ask FitFlex. The related record must be mine (else 404). At most 5 open. No financial effect.',
  onGuard: partner('post'), onRequest: (req, res) => answerP(res, () => svc.createEnquiry(req.user, body(req))),
};
export const partnerCentreEnquiry = {
  created, method: 'get', path: '/partner/centre/enquiries/:id',
  description: 'PARTNER_COMMERCIAL_CENTRE. Owner only. One of my enquiries with its messages (FitFlex replies show as "fitflex", never a staff name). Another account\'s: 404.',
  onGuard: partner('get'), onRequest: (req, res) => answerP(res, () => svc.myEnquiry(req.user, req.params.id)),
};
export const partnerCentreEnquiryMessage = {
  created, method: 'post', path: '/partner/centre/enquiries/:id/messages',
  description: 'PARTNER_COMMERCIAL_CENTRE. Owner only. Body { message }: follow up on my open enquiry. 409 enquiry_closed.',
  onGuard: partner('post'), onRequest: (req, res) => answerP(res, () => svc.replyAsPartner(req.user, req.params.id, body(req))),
};

export const adminPartnerEnquiries = {
  created, method: 'get', path: '/admin/partner-billing/enquiries',
  description: 'PARTNER_COMMERCIAL_CENTRE. Admin (`partner_billing` or `partner_finance_view`): partner billing enquiries. Query status (open|answered|closed), limit.',
  onGuard: adminRead('get'), onRequest: (req, res) => answer(res, () => svc.adminEnquiries({ status: text(req.query?.status), limit: req.query?.limit })),
};
export const adminPartnerEnquiry = {
  created, method: 'get', path: '/admin/partner-billing/enquiries/:id',
  description: 'PARTNER_COMMERCIAL_CENTRE. Admin (`partner_billing` or `partner_finance_view`): one enquiry with its messages and the partner.',
  onGuard: adminRead('get'), onRequest: (req, res) => answer(res, () => svc.adminEnquiry(req.params.id)),
};
export const adminPartnerEnquiryReply = {
  created, method: 'post', path: '/admin/partner-billing/enquiries/:id/reply',
  description: 'PARTNER_COMMERCIAL_CENTRE. Admin (`partner_billing`). Body { message }: reply as FitFlex. Changes no financial record (finance acts through the two-person requests).',
  onGuard: adminWrite('post'), onRequest: (req, res) => answer(res, () => svc.adminReply(req.params.id, body(req), req.user.sub)),
};
export const adminPartnerEnquiryClose = {
  created, method: 'post', path: '/admin/partner-billing/enquiries/:id/close',
  description: 'PARTNER_COMMERCIAL_CENTRE. Admin (`partner_billing`): close an enquiry.',
  onGuard: adminWrite('post'), onRequest: (req, res) => answer(res, () => svc.adminClose(req.params.id, req.user.sub)),
};
export const adminPartnerEnquiryPriority = {
  created, method: 'post', path: '/admin/partner-billing/enquiries/:id/priority',
  description: 'PARTNER_COMMERCIAL_CENTRE. Admin (`partner_billing`). Body { priority: standard|duplicate_charge|unauthorised_charge|paid_not_applied, reason }: FitFlex\'s INTERNAL priority and response target (P7.0 closure §6). Never shown to the partner; sends nothing; changes no financial record. 409 enquiry_closed.',
  onGuard: adminWrite('post'), onRequest: (req, res) => answer(res, () => svc.adminSetPriority(req.params.id, body(req), req.user.sub)),
};

// ── Billing-account setup (P6.1 §6) ──────────────────────────────────────────
export const partnerCentreBillingSetup = {
  created, method: 'get', path: '/partner/centre/billing-setup',
  description: 'PARTNER_COMMERCIAL_CENTRE. Owner only. My billing setup: state (not_started | pending_review | correction_required | approved), what I sent, the correction FitFlex asked for, whether a tax configuration applies, and the approved tax configurations I may name. Operational access never depends on it.',
  onGuard: partner('get'), onRequest: (req, res) => answerP(res, () => svc.billingSetup(req.user)),
};
export const partnerCentreBillingSetupSubmit = {
  created, method: 'post', path: '/partner/centre/billing-setup',
  description: 'PARTNER_COMMERCIAL_CENTRE + PARTNER_BILLING. Owner only. Body { legalName, tradingName?, tin? (9 digits), vrn?, addressLine, region, requestedJurisdiction? (an approved tax configuration, or omitted for "not sure") }: send the business billing details for finance review. Changes no tax setting. 409 setup_under_review | billing_not_available.',
  onGuard: partner('post'), onRequest: (req, res) => answerP(res, () => svc.submitBillingSetup(req.user, body(req))),
};
export const adminPartnerBillingSetups = {
  created, method: 'get', path: '/admin/partner-billing/setups',
  description: 'PARTNER_COMMERCIAL_CENTRE. Admin (`partner_billing` or `partner_finance_view`): partner billing setups for review, oldest first. Query status (submitted, default | correction_required | approved | superseded | all), limit.',
  onGuard: adminRead('get'), onRequest: (req, res) => answer(res, () => svc.adminBillingSetups({ status: text(req.query?.status) || 'submitted', limit: req.query?.limit })),
};
export const adminPartnerBillingSetupCorrection = {
  created, method: 'post', path: '/admin/partner-billing/setups/:id/correction',
  description: 'PARTNER_COMMERCIAL_CENTRE. Admin (`partner_billing`). Body { reason } (shown to the partner): ask for a correction. 409 setup_not_under_review.',
  onGuard: adminWrite('post'), onRequest: (req, res) => answer(res, () => svc.adminSetupCorrection(req.params.id, body(req), req.user.sub)),
};
export const adminPartnerBillingSetupApprove = {
  created, method: 'post', path: '/admin/partner-billing/setups/:id/approve',
  description: 'PARTNER_COMMERCIAL_CENTRE. Admin (`partner_billing`): accept the details. A requested tax configuration that differs from the account\'s is filed as the two-person tax_jurisdiction_change request (a second person approves it); nothing else changes. 409 setup_not_under_review.',
  onGuard: adminWrite('post'),
  // Security re-review M-1: the tax request is filed only by a reviewer who may file commercial configuration requests.
  onRequest: (req, res) => answer(res, () => svc.adminSetupApprove(req.params.id, req.user.sub, { canFileJurisdiction: !req.user?.portalUser || (Array.isArray(req.user.aclPermissions) && req.user.aclPermissions.includes('partner_commercial')) })),
};
// P7.0 L-3: recovery for an approved setup whose tax configuration was not filed. Idempotent: an existing pending or
// approved request is returned, a matching pending request is linked, never a second one.
export const adminPartnerBillingSetupFileJurisdiction = {
  created, method: 'post', path: '/admin/partner-billing/setups/:id/file-jurisdiction',
  description: 'PARTNER_COMMERCIAL_CENTRE. Admin (`partner_billing`; filing needs `partner_commercial`): file the tax configuration an approved setup asked for, once. 409 setup_not_approved. Reconcile with GET /admin/partner-billing/setups?status=needs_filing.',
  onGuard: adminWrite('post'),
  onRequest: (req, res) => answer(res, () => svc.adminSetupFileJurisdiction(req.params.id, req.user.sub, { canFileJurisdiction: !req.user?.portalUser || (Array.isArray(req.user.aclPermissions) && req.user.aclPermissions.includes('partner_commercial')) })),
};
