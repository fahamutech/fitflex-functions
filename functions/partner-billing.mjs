// Partner monetisation · P4 Billing and Revenue Management (docs/partner-billing-api.md; owner authorisation 2026-12-01).
//
// EVERY ROUTE answers 404 feature_disabled unless PARTNER_BILLING is on (which needs PARTNER_PLANS and
// PARTNER_COMMERCIAL). Issuing an invoice, payment notices and the lifecycle run each have their own switch,
// all off by default. Every document is a TEST document. Nothing here restricts a partner, and nothing here
// touches commissions, settlements, payouts or AzamPay.
//
// Who may do what (finance is separate from commercial configuration; a maker never checks their own work):
//   read                 partner_finance_view | partner_billing | partner_billing_verify | partner_billing_approve |
//                        partner_finance_adjust | partner_finance_approve   (history also: audit)
//   subscriptions, charges, draft / issue invoices, apply credit      partner_billing
//   submit a payment notice for a partner, verify it                  partner_billing_verify
//   approve / reject a verified payment                               partner_billing_approve
//   ask for a financial change (void, credit note, credit, refund request, reversal, one-time charge)   partner_finance_adjust
//   decide one                                                        partner_finance_approve
//   ask for / decide billing policy, tax configuration, prices, trial extension   partner_commercial / partner_commercial_approve
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerBillingService as billing, partnerBillingLifecycle as lifecycle, partnerPlanService as plans } from '../src/bootstrap/services.mjs';
import { partnerBillingOn, partnerBillingJobsOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { partnerContract, partnerErrorBody } from '../src/shared/partner-response-contract.mjs';
import { csvDocument } from '../src/shared/csv-export.mjs';
import { CONFIG_REQUEST_KINDS, FINANCIAL_REQUEST_KINDS, PROPOSED_TEST_POLICY, SUBSCRIPTION_TRANSITIONS, PAYMENT_METHODS, TAX_TREATMENTS, BILLING_PERIODS } from '../src/shared/partner-billing.mjs';
import { renderPartnerInvoicePdf } from '../src/shared/partner-invoice-pdf.mjs';

const created = new Date().toISOString();
const BASE = '/admin/partner-billing';

const enabled = (_req, res, next) => (partnerBillingOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const read = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_finance_view', 'partner_billing', 'partner_billing_verify', 'partner_billing_approve', 'partner_finance_adjust', 'partner_finance_approve')]);
// The configuration and the request list are also read by the people who prepare and approve commercial configuration.
const readConfig = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_finance_view', 'partner_billing', 'partner_billing_verify', 'partner_billing_approve', 'partner_finance_adjust', 'partner_finance_approve', 'partner_commercial', 'partner_commercial_approve')]);
const history = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_finance_view', 'partner_billing', 'partner_billing_verify', 'partner_billing_approve', 'partner_finance_adjust', 'partner_finance_approve', 'audit')]);
const operate = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_billing')]);
const verify = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_billing_verify')]);
const approvePayment = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_billing_approve')]);
// A request's kind decides the scope; the guard lets every maker / approver scope in and the handler narrows it.
const makers = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_finance_adjust', 'partner_commercial')]);
const approvers = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_finance_approve', 'partner_commercial_approve')]);
const partner = method => routeGuard(method, [enabled, requireAuth()]);

const q = req => req.query || {};
const body = req => (req.body && typeof req.body === 'object' ? req.body : {});
/** Super-admins hold every scope; a portal user holds the ones listed on their account. */
const holds = (req, scope) => !req.user?.portalUser || (Array.isArray(req.user.aclPermissions) && req.user.aclPermissions.includes(scope));
// P5c: a held provider payment is proposed by the reconciliation maker (partner_billing_reconcile, through
// POST /admin/partner-billing/provider/cases/:id/resolve) and decided by partner_finance_approve.
const scopeFor = (kind, deciding) => (CONFIG_REQUEST_KINDS.includes(kind) ? (deciding ? 'partner_commercial_approve' : 'partner_commercial')
  : (deciding ? 'partner_finance_approve' : (kind === 'provider_payment_resolve' ? 'partner_billing_reconcile' : 'partner_finance_adjust')));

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
    console.error('[partner-billing] failed:', err?.message);
    return res.status(503).json({ error: 'partner_billing_unavailable' });
  }
}

// ── Read ─────────────────────────────────────────────────────────────────────
export const partnerBillingOverview = {
  created, method: 'get', path: `${BASE}/overview`,
  description: 'PARTNER_BILLING. Revenue overview (TEST data): invoiced, verified collections, outstanding, credit notes, account credit, refund requests (never disbursed), monthly and annualised recurring revenue, ageing, queues, the switches and the billing policy in force. `actualRevenueTzs` is always 0 in this phase. Filters: partnerType, subjectType, subjectId, billingAccountId, cohortId, from, to.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => lifecycle.overview(q(req))),
};
export const partnerBillingConfiguration = {
  created, method: 'get', path: `${BASE}/configuration`,
  description: 'PARTNER_BILLING. Switches, billing policy versions, tax configurations and plan prices (all TEST), plus the proposed test policy and the allowed values for the forms.',
  onGuard: readConfig('get'),
  onRequest: (req, res) => answer(res, async () => ({ ...(await billing.configuration()), proposedTestPolicy: PROPOSED_TEST_POLICY, allowed: { billingPeriods: BILLING_PERIODS, taxTreatments: TAX_TREATMENTS, paymentMethods: PAYMENT_METHODS, requestKinds: FINANCIAL_REQUEST_KINDS, configurationKinds: CONFIG_REQUEST_KINDS }, transitions: SUBSCRIPTION_TRANSITIONS })),
};
const lists = { charges: 'charges', invoices: 'invoices', 'payment-notices': 'notices', allocations: 'allocations', subscriptions: 'subscriptions', credits: 'credits', requests: 'requests', notifications: 'notifications', receivables: 'receivables', reconciliation: 'reconciliation' };
const listRoute = (segment, description) => ({
  created, method: 'get', path: `${BASE}/${segment}`, description: `PARTNER_BILLING. ${description} TEST data. Filters: partnerType, subjectType, subjectId, billingAccountId, cohortId, status (comma list), from, to (a day or an ISO date-time; anything else 400 invalid_filter), and on charges and invoices planVersionId, addOnVersionId, arrangementId, billingPeriod (subscriptions: planVersionId, billingPeriod), limit (≤ 500).`,
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => lifecycle[lists[segment]](q(req))),
});
export const partnerBillingCharges = listRoute('charges', 'The charge ledger; also sourceType, planVersionId.');
export const partnerBillingInvoices = listRoute('invoices', 'Invoices; also overdue=true.');
export const partnerBillingNotices = listRoute('payment-notices', 'Payment notices; also invoiceId.');
export const partnerBillingAllocations = listRoute('allocations', 'What each approved payment was applied to (rows are never edited; reversals are negative rows).');
export const partnerBillingSubscriptions = listRoute('subscriptions', 'Billed subscriptions with their state, period, scheduled change and the permitted transitions.');
export const partnerBillingCredits = listRoute('credits', 'Credit notes, financial adjustments and the account-credit ledger.');
export const partnerBillingRequests = { ...listRoute('requests', 'Financial requests (maker-checker); also kind. Readable with partner_commercial / partner_commercial_approve too.'), onGuard: readConfig('get') };
export const partnerBillingNotifications = listRoute('notifications', 'Prepared billing notifications. Nothing is sent in this phase.');
export const partnerBillingReceivables = listRoute('receivables', 'Accounts receivable and ageing (not due, 1–30, 31–60, 61–90, 90+ days) per partner and per invoice.');
export const partnerBillingReconciliation = listRoute('reconciliation', 'What needs a person: failed activations, payments that went to credit for a reason, unused prepaid reviews, invoices whose paid amount does not equal their allocations, account credits.');
export const partnerBillingReversals = {
  created, method: 'get', path: `${BASE}/reconciliation/reversals`,
  description: 'PARTNER_BILLING. Reversed payments that still need a decision (state=open, the default), or resolved | all.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => lifecycle.reversals({ state: q(req).state || 'open' })),
};
export const partnerBillingReversalCase = {
  created, method: 'get', path: `${BASE}/reconciliation/reversals/:noticeId`,
  description: 'PARTNER_BILLING. Guided reconciliation of one reversed payment: the payment, the invoice and what is outstanding again, the subscription and add-ons it paid for (never switched off automatically: `accessRemoved` is false), commercial commitments, account credit, and the actions a person should consider. 409 notice_not_reversed.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => lifecycle.reversalCase(req.params.noticeId)),
};
// P4c slice 0 (BL-38): payments whose benefits could not be applied. Resolved only by an approved request
// (kind unapplied_resolve: retry_activation | alternative_fulfilment | account_credit). Never a refund.
export const partnerBillingUnapplied = {
  created, method: 'get', path: `${BASE}/reconciliation/unapplied`,
  description: 'PARTNER_BILLING. Payments whose benefits were not applied: each case shows the money side (paid, kept) and the fulfilment side (not applied, why: a code), how many attempts failed, and how it was resolved. Filters: status = open (default) | resolved | all, billingAccountId, limit. TEST data.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => billing.unappliedCases({ status: q(req).status || 'open', billingAccountId: q(req).billingAccountId || null, limit: q(req).limit })),
};
export const partnerBillingUnappliedCase = {
  created, method: 'get', path: `${BASE}/reconciliation/unapplied/:noticeId`,
  description: 'PARTNER_BILLING. One paid-but-unapplied case: the invoice, the payment notice, the credit entry if one was approved, its history, and for an open case a fresh revalidation (would the benefits apply now?) worked out in a transaction that is always rolled back: nothing is written. TEST data.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => billing.unappliedCase(req.params.noticeId)),
};
export const partnerBillingEvents = {
  created, method: 'get', path: `${BASE}/events`,
  description: 'PARTNER_BILLING. Financial audit history (append-only): kind, refId, the account filters, from, to, limit. Readable with `audit` too.',
  onGuard: history('get'), onRequest: (req, res) => answer(res, () => lifecycle.events(q(req))),
};
export const partnerBillingAccount = {
  created, method: 'get', path: `${BASE}/accounts/:subjectType/:subjectId`,
  description: 'PARTNER_BILLING. One partner\'s billing account: subscriptions, invoices, account credit, trial use, recorded agreements. 404 billing_account_not_found.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => lifecycle.account({ subjectType: req.params.subjectType, subjectId: req.params.subjectId })),
};
export const partnerBillingInvoiceDetail = {
  created, method: 'get', path: `${BASE}/invoices/:id`,
  description: 'PARTNER_BILLING. One invoice with lines, payment notices, allocations and credit notes. A draft is the preview. `isFiscalReceipt` is always false.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => billing.invoiceDetail(req.params.id)),
};
async function sendPdf(res, detail) {
  if (detail.error) return res.status(detail.status).json({ error: detail.error });
  try {
    const pdf = await renderPartnerInvoicePdf(detail);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${detail.invoice.number || `draft-${detail.invoice.id}`}.pdf"`);
    return res.send(pdf);
  } catch (err) {
    return res.status(err?.code === 'pdf_unavailable' ? 503 : 500).json({ error: err?.code === 'pdf_unavailable' ? 'pdf_unavailable' : 'pdf_failed' });
  }
}
export const partnerBillingInvoicePdf = {
  created, method: 'get', path: `${BASE}/invoices/:id/pdf`,
  description: 'PARTNER_BILLING. The invoice as a PDF, marked TEST and "not a valid fiscal receipt" (a draft is a preview with no number). 503 pdf_unavailable.',
  onGuard: read('get'), onRequest: async (req, res) => sendPdf(res, await billing.invoiceDetail(req.params.id)),
};
const EXPORTS = {
  invoices: { rows: f => lifecycle.invoices(f), header: ['number', 'partner', 'status', 'issuedAt', 'dueAt', 'netTzs', 'taxTzs', 'totalTzs', 'paidTzs', 'creditedTzs', 'balanceTzs', 'test'], map: r => [r.number || '', r.partner?.name || '', r.status, r.issuedAt || '', r.dueAt || '', r.netTzs, r.taxTzs, r.totalTzs, r.paidTzs, r.creditedTzs, r.balanceTzs, 'TEST'] },
  charges: { rows: f => lifecycle.charges(f), header: ['id', 'partner', 'sourceType', 'description', 'status', 'statusReason', 'quantity', 'unitPriceTzs', 'discountTzs', 'netTzs', 'taxTzs', 'grossTzs', 'createdAt', 'test'], map: r => [r.id, r.partner?.name || '', r.sourceType, r.description, r.status, r.statusReason || '', r.quantity, r.unitPriceTzs, r.discountTzs, r.netTzs, r.taxTzs, r.grossTzs, r.createdAt, 'TEST'] },
  collections: { rows: f => lifecycle.allocations(f), header: ['id', 'partner', 'noticeId', 'target', 'invoiceId', 'amountTzs', 'reason', 'createdAt', 'test'], map: r => [r.id, r.partner?.name || '', r.noticeId, r.target, r.invoiceId || '', r.amountTzs, r.reason || '', r.createdAt, 'TEST'] },
  receivables: { rows: async f => ({ rows: (await lifecycle.receivables(f)).accounts }), header: ['partner', 'invoices', 'notDueTzs', 'd1_30Tzs', 'd31_60Tzs', 'd61_90Tzs', 'd90PlusTzs', 'totalTzs', 'test'], map: r => [r.partner?.name || '', r.invoices, r.not_due, r.d1_30, r.d31_60, r.d61_90, r.d90_plus, r.totalTzs, 'TEST'] },
};
export const partnerBillingExport = {
  created, method: 'get', path: `${BASE}/export`,
  description: 'PARTNER_BILLING. CSV export: report = invoices | charges | collections | receivables, with the list filters. Every row is marked TEST. 400 invalid_field.',
  onGuard: read('get'),
  onRequest: async (req, res) => {
    const spec = EXPORTS[q(req).report];
    if (!spec) return res.status(400).json({ error: 'invalid_field', field: 'report', allowed: Object.keys(EXPORTS) });
    try {
      const out = await spec.rows({ ...q(req), limit: 500 });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="partner-billing-${q(req).report}-TEST.csv"`);
      return res.send(csvDocument(spec.header, out.rows.map(spec.map)));
    } catch (err) {
      console.error('[partner-billing] export failed:', err?.message);
      return res.status(503).json({ error: 'partner_billing_unavailable' });
    }
  },
};

// ── Billing administrator ────────────────────────────────────────────────────
const act = (path, description, guard, work) => ({ created, method: 'post', path: `${BASE}${path}`, description: `PARTNER_BILLING. ${description}`, onGuard: guard('post'), onRequest: (req, res) => answer(res, () => work(req, req.user.sub)) });
export const partnerBillingTaxJurisdiction = act('/accounts/tax-jurisdiction', 'Body { subjectType, subjectId | billingAccountId, jurisdiction | null }: which approved tax configuration applies to the partner. Without one nothing can be charged (409 tax_configuration_missing).', operate, (req, actor) => lifecycle.setTaxJurisdiction({ ...body(req), actor }));
export const partnerBillingTrial = act('/subscriptions/trial', 'Body { subjectType, subjectId, planVersionId, billingPeriod }: start the one standard trial of a billing account. No charge. 409 trial_already_used | subscription_exists | billing_policy_missing | price_not_set | simulation_plan.', operate, (req, actor) => lifecycle.startTrial({ ...body(req), actor, authorize: null }));
export const partnerBillingSubscribe = act('/subscriptions', 'Body { subjectType, subjectId, planVersionId, billingPeriod }: a paid subscription request → payment_pending subscription, its activation charge and a draft invoice. Active only after a verified, approved payment. With a live lower plan this is an upgrade. 409 not_an_upgrade | already_on_plan | payment_already_pending | covered_by_commercial_arrangement | tax_configuration_missing.', operate, (req, actor) => lifecycle.subscribe({ ...body(req), actor, authorize: null }));
export const partnerBillingCancel = act('/subscriptions/:id/cancel', 'Body { reason }: cancel at the period end (an unpaid request ends now). 409 invoice_open | not_cancellable.', operate, (req, actor) => lifecycle.cancel({ id: req.params.id, reason: body(req).reason, actor }));
export const partnerBillingResume = act('/subscriptions/:id/resume', 'Withdraw a scheduled cancellation before the period ends.', operate, (req, actor) => lifecycle.resume({ id: req.params.id, actor }));
export const partnerBillingScheduleChange = act('/subscriptions/:id/scheduled-change', 'Body { planVersionId | null }: book a lower plan for the period end, or clear it. 409 not_a_downgrade.', operate, (req, actor) => lifecycle.scheduleChange({ id: req.params.id, planVersionId: body(req).planVersionId ?? null, actor }));
export const partnerBillingAgreement = act('/subscriptions/:id/agreement', 'Body { agreementVersion, termsRef, refundPolicyRef?, acceptedAt, acceptedBy }: record which agreement version the subscription was accepted under (references only; the text is counsel\'s).', operate, (req, actor) => lifecycle.recordAgreement({ ...body(req), subscriptionId: req.params.id, actor }));
export const partnerBillingDraftInvoice = act('/invoices', 'Body { billingAccountId, chargeIds? }: a draft invoice from the account\'s pending charges. A charge is invoiced once. 409 nothing_to_invoice | mixed_tax_configuration.', operate, (req, actor) => billing.draftInvoice({ billingAccountId: body(req).billingAccountId, chargeIds: body(req).chargeIds ?? null, actor }));
export const partnerBillingIssueInvoice = act('/invoices/:id/issue', 'Issue a draft: it gets the next number of its series and can no longer be changed. Needs PARTNER_BILLING_INVOICING (409 invoice_issuance_disabled). 409 invoice_already_issued.', operate, (req, actor) => billing.issueInvoice({ id: req.params.id, actor }));
export const partnerBillingDiscardDraft = act('/invoices/:id/discard', 'Throw away a draft; its charges go back to pending. 409 invoice_already_issued.', operate, (req, actor) => billing.discardDraft({ id: req.params.id, actor }));
export const partnerBillingApplyCredit = act('/invoices/:id/apply-credit', 'Body { amountTzs }: use the account\'s credit against the invoice. 409 insufficient_credit | exceeds_balance | invoice_not_payable.', operate, (req, actor) => billing.applyCredit({ invoiceId: req.params.id, amountTzs: body(req).amountTzs, actor }));
export const partnerBillingRetryActivation = act('/invoices/:id/retry-activation', 'Finish a subscription activation that failed after its payment was recorded. Safe to repeat. 409 invoice_not_paid.', operate, (req, actor) => billing.retryActivation({ invoiceId: req.params.id, actor }));
export const partnerBillingResolveReversal = act('/reconciliation/reversals/:noticeId/resolve', 'Body { decision: await_new_payment | apply_account_credit | cancel_at_period_end | keep_under_commitment | period_correction_requested | no_action_needed, note (≥ 5 characters) }: record what was decided for a reversed payment. Changes no financial record and no subscription; the correction itself uses the existing approved workflows. 409 already_resolved.', operate, (req, actor) => lifecycle.resolveReversal({ noticeId: req.params.noticeId, decision: body(req).decision, note: body(req).note, actor }));
export const partnerBillingRunLifecycle = act('/lifecycle/run', 'Run the lifecycle now (the same idempotent run as the scheduled job). Does nothing unless PARTNER_BILLING_JOBS is on → { ran: false, reason }.', operate, () => lifecycle.runLifecycle());

// ── Payment notices ──────────────────────────────────────────────────────────
export const partnerBillingSubmitNotice = act('/invoices/:id/payment-notices', 'Needs PARTNER_BILLING_PAYMENTS. Body { amountTzs, method, reference, paidOn (YYYY-MM-DD), evidenceRef? }: record a payment notice for the partner. Activates nothing. 409 reference_already_used | invoice_not_issued.', verify, (req, actor) => billing.submitNotice({ ...body(req), invoiceId: req.params.id, actor, role: 'admin' }));
export const partnerBillingVerifyNotice = act('/payment-notices/:id/verify', 'Body { note? }: finance records that the money arrived. A different person approves. 403 cannot_verify_own_notice.', verify, (req, actor) => billing.verifyNotice({ id: req.params.id, note: body(req).note, actor }));
export const partnerBillingDecideNotice = act('/payment-notices/:id/decide', 'Body { decision: approve | reject, reason? (needed to reject) }: decided through the existing payment decision path as product PARTNER_BILLING. Approval allocates the payment (invoice first, any excess to account credit), settles the invoice and activates the subscription exactly once, in one transaction. 409 verification_required; 403 cannot_approve_own_verification | cannot_approve_own_notice.', approvePayment, (req, actor) => billing.decideNotice({ id: req.params.id, decision: body(req).decision, reason: body(req).reason, actor }));

// ── Financial requests ───────────────────────────────────────────────────────
export const partnerBillingCreateRequest = {
  created, method: 'post', path: `${BASE}/requests`,
  description: `PARTNER_BILLING. Body { kind, payload, reason (≥ 5 characters), documentRef?, idempotencyKey? } (or header Idempotency-Key: the same key and request returns the original, 200 replayed; a different request is 409 idempotency_key_conflict). Kinds: ${FINANCIAL_REQUEST_KINDS.join(', ')}. Configuration kinds (${CONFIG_REQUEST_KINDS.join(', ')}) need partner_commercial; the rest need partner_finance_adjust. Nothing changes until a different person approves.`,
  onGuard: makers('post'),
  onRequest: (req, res) => {
    const b = body(req);
    if (typeof b.kind === 'string' && FINANCIAL_REQUEST_KINDS.includes(b.kind) && !holds(req, scopeFor(b.kind, false))) return res.status(403).json({ error: 'acl_forbidden', requiredScope: scopeFor(b.kind, false) });
    const idempotencyKey = req.get?.('idempotency-key') ?? req.headers?.['idempotency-key'] ?? b.idempotencyKey ?? null;
    return answer(res, () => billing.createRequest({ kind: b.kind, payload: b.payload, reason: b.reason, documentRef: b.documentRef, actor: req.user.sub, idempotencyKey }));
  },
};
export const partnerBillingDecideRequest = {
  created, method: 'post', path: `${BASE}/requests/:id/decide`,
  description: 'PARTNER_BILLING. Body { decision: approve | reject, note? (needed to reject), acknowledgeDuplicate? (needed to approve a request flagged possible_duplicate) }. Configuration kinds need partner_commercial_approve; the rest need partner_finance_approve. Nobody decides their own request, super-admins included (403 cannot_decide_own_request).',
  onGuard: approvers('post'),
  onRequest: async (req, res) => {
    const kind = await billing.kindOfRequest(req.params.id);
    if (kind && !holds(req, scopeFor(kind, true))) return res.status(403).json({ error: 'acl_forbidden', requiredScope: scopeFor(kind, true) });
    return answer(res, () => billing.decideRequest({ id: req.params.id, decision: body(req).decision, note: body(req).note, actor: req.user.sub, acknowledgeDuplicate: body(req).acknowledgeDuplicate === true }));
  },
};
export const partnerBillingWithdrawRequest = {
  created, method: 'post', path: `${BASE}/requests/:id/withdraw`,
  description: 'PARTNER_BILLING. The person who asked withdraws a pending request.',
  onGuard: makers('post'), onRequest: (req, res) => answer(res, () => billing.withdrawRequest({ id: req.params.id, actor: req.user.sub })),
};

// ── The partner's own contract (portal and app; screens come in P6) ──────────
// Only the billed partner themself (gym owner, trainer, vendor): staff see no invoices and send no notices.
async function ownAccount(req) {
  const subject = await plans.subjectOf(req.user);
  if (subject?.error) return subject;
  if (!subject.self) return { error: 'acl_forbidden', status: 403 };
  const account = await lifecycle.account({ subjectType: subject.subjectType, subjectId: subject.subjectId });
  if (account.error) return { status: 200, empty: true };
  return { status: 200, account: { id: account.partner.billingAccountId }, detail: account };
}
const own = (work) => async (req, res) => {
  try {
    const mine = await ownAccount(req);
    if (mine.error) return res.status(mine.status).json({ error: mine.error });
    return await work(req, res, mine);
  } catch (err) {
    console.error('[partner-billing] failed:', err?.message);
    return res.status(503).json({ error: 'partner_billing_unavailable' });
  }
};
export const partnerOwnInvoices = {
  created, method: 'get', path: '/partner/billing/invoices',
  description: 'PARTNER_BILLING. The signed-in gym owner, trainer or vendor\'s own issued invoices and account credit (TEST documents). Staff: 403.',
  onGuard: partner('get'), onRequest: own((req, res, mine) => (mine.empty ? res.json({ isTestData: true, creditTzs: 0, invoices: [] }) : answerP(res, async () => { const r = await lifecycle.partnerInvoices(mine.account); return r.error ? r : { ...r, invoices: r.invoices.map(partnerInvoiceView) }; }))),
};
// P6 security review H-1: what a partner sees of an invoice. The admin shapes carry staff ids, provider transaction ids
// (a provider-confirmed notice stores the AzamPay transaction id as its reference), evidence text, finance notes and
// request ids; none of these leave for a partner. Only amounts, dates, statuses and the TEST document notice do.
const PARTNER_INVOICE_FIELDS = ['id', 'number', 'subscriptionId', 'status', 'currency', 'subtotalTzs', 'discountTzs', 'netTzs', 'taxTzs', 'totalTzs',
  'paidTzs', 'creditedTzs', 'balanceTzs', 'periodStart', 'periodEnd', 'issuedAt', 'dueAt', 'lapsedAt', 'overdue', 'voidedAt', 'billTo', 'isTest',
  'documentClass', 'documentNotice', 'isFiscalReceipt'];
const PARTNER_LINE_FIELDS = ['id', 'position', 'description', 'periodStart', 'periodEnd', 'quantity', 'unitPriceTzs', 'discountTzs', 'netTzs', 'taxTzs', 'grossTzs', 'taxRateBps', 'taxTreatment'];
const PARTNER_NOTICE_FIELDS = ['id', 'amountTzs', 'method', 'paidOn', 'status', 'submittedAt', 'activationStatus', 'reversedAt', 'isTest'];
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o && k in o).map(k => [k, o[k]]));
export const partnerInvoiceView = i => pick(i, PARTNER_INVOICE_FIELDS);
export const partnerInvoiceDetailView = d => (d.error ? d : {
  status: 200, isTestData: true, invoice: partnerInvoiceView(d.invoice), lines: (d.lines || []).map(l => pick(l, PARTNER_LINE_FIELDS)),
  notices: (d.notices || []).map(x => pick(x, PARTNER_NOTICE_FIELDS)),
  creditNotes: (d.creditNotes || []).map(c => pick(c, ['id', 'number', 'totalTzs', 'netTzs', 'taxTzs', 'disposition', 'issuedAt'])),
});
// P6.1 §4: partner answers also pass the partner response contract (defence in depth over the explicit views above).
const GROUP = 'billing'; // P7.0 §5 allow-list family
const answerP = (res, work) => answer(res, async () => { const o = await work(); return o?.error ? partnerErrorBody(o) : partnerContract(o, GROUP); });
const ownInvoice = async (mine, id) => {
  if (mine.empty) return { error: 'not_found', status: 404 };
  const detail = await billing.invoiceDetail(id);
  // Someone else's invoice, or a draft, reads as "not found".
  if (detail.error || detail.invoice.billingAccountId !== mine.account.id || detail.invoice.status === 'draft') return { error: 'not_found', status: 404 };
  return detail;
};
export const partnerOwnInvoice = {
  created, method: 'get', path: '/partner/billing/invoices/:id',
  description: 'PARTNER_BILLING. One of the caller\'s own issued invoices with lines, their payment notices and credit notes (partner fields only: no staff, provider or finance-case identifiers). 404 for anyone else\'s.',
  onGuard: partner('get'), onRequest: own((req, res, mine) => answerP(res, async () => partnerInvoiceDetailView(await ownInvoice(mine, req.params.id)))),
};
export const partnerOwnInvoicePdf = {
  created, method: 'get', path: '/partner/billing/invoices/:id/pdf',
  description: 'PARTNER_BILLING. The caller\'s own invoice as a PDF (TEST, not a fiscal receipt).',
  onGuard: partner('get'), onRequest: own(async (req, res, mine) => sendPdf(res, await ownInvoice(mine, req.params.id))),
};
export const partnerOwnSubmitNotice = {
  created, method: 'post', path: '/partner/billing/invoices/:id/payment-notices',
  description: 'PARTNER_BILLING + PARTNER_BILLING_PAYMENTS. Body { amountTzs, method, reference, paidOn, evidenceRef? }: "I have paid" against the caller\'s own invoice. Activates nothing; finance verifies and a second person approves. 409 invoice_not_payable | reference_already_used.',
  onGuard: partner('post'),
  onRequest: own((req, res, mine) => (mine.empty ? res.status(404).json({ error: 'not_found' }) : answerP(res, () => billing.submitNotice({ ...body(req), invoiceId: req.params.id, actor: req.user.sub, role: 'partner', billingAccountId: mine.account.id })))),
};
export const partnerOwnWithdrawNotice = {
  created, method: 'post', path: '/partner/billing/payment-notices/:id/withdraw',
  description: 'PARTNER_BILLING. Withdraw the caller\'s own payment notice while nobody has verified it.',
  onGuard: partner('post'),
  onRequest: own((req, res, mine) => (mine.empty ? res.status(404).json({ error: 'not_found' }) : answerP(res, () => billing.withdrawNotice({ id: req.params.id, actor: req.user.sub, billingAccountId: mine.account.id })))),
};

// ── Scheduled lifecycle run ──────────────────────────────────────────────────
export const partnerBillingLifecycleJob = {
  created, rule: '15 * * * *', // every hour at :15
  description: 'Partner billing lifecycle: renewal charges and invoices, trial end, grace, expiry, scheduled changes, reminders. Idempotent. Does nothing unless PARTNER_BILLING and PARTNER_BILLING_JOBS are both on.',
  onJob: async () => {
    if (!partnerBillingJobsOn()) return;
    try {
      const r = await lifecycle.runLifecycle();
      if (r.ran) console.log(`[partner-billing] lifecycle subscriptions=${r.subscriptions} charges=${r.renewalCharges} issued=${r.invoicesIssued} expired=${r.expired} failures=${r.failures}`);
    } catch (err) {
      console.error('[partner-billing] lifecycle failed:', err?.message);
    }
  },
};
