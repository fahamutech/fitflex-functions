// Partner monetisation · P5c: partner invoice payment through the AzamPay SANDBOX (docs/partner-provider-payments-api.md).
//
// Every route answers 404 feature_disabled unless its own switch is on (all off by default):
//   partner checkout and attempt reads   PARTNER_BILLING_PROVIDER_CHECKOUT (+ PARTNER_BILLING_PROVIDER_INITIATION to call AzamPay)
//   Revenue Centre provider views        PARTNER_BILLING_PROVIDER_ADMIN
//   scheduled reconciliation             PARTNER_BILLING_PROVIDER_RECONCILE
// The AzamPay callback stays POST /webhooks/azampay (functions/webhooks.mjs) and routes "pbk…" references here.
//
// Who may do what:
//   pay an invoice           the billing-account OWNER only (trainer, vendor, gym operator themself; P5C-3). Staff, employees,
//                            payout owners and admins cannot pay for someone (403); delegated payment is deferred.
//   read provider payments   partner_finance_view | partner_billing | partner_billing_verify | partner_billing_approve |
//                            partner_finance_adjust | partner_finance_approve | partner_billing_reconcile
//   propose a resolution / run reconciliation now   partner_billing_reconcile
//   decide a resolution      partner_finance_approve, through POST /admin/partner-billing/requests/:id/decide (never the maker)
// No route returns provider credentials, raw callbacks, signatures or phone numbers (last three digits only).
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerProviderPaymentService as pay, partnerBillingLifecycle as lifecycle, partnerPlanService as plans } from '../src/bootstrap/services.mjs';
import { partnerProviderCheckoutOn, partnerProviderAdminOn, partnerProviderReconcileOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { partnerContract, partnerErrorBody } from '../src/shared/partner-response-contract.mjs';

const created = new Date().toISOString();
const BASE = '/admin/partner-billing/provider';

const gate = on => (_req, res, next) => (on() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const read = method => routeGuard(method, [gate(partnerProviderAdminOn), requireAuth('admin'), requireAcl('partner_finance_view', 'partner_billing', 'partner_billing_verify', 'partner_billing_approve', 'partner_finance_adjust', 'partner_finance_approve', 'partner_billing_reconcile')]);
const reconcileScope = method => routeGuard(method, [gate(partnerProviderAdminOn), requireAuth('admin'), requireAcl('partner_billing_reconcile')]);
const partner = method => routeGuard(method, [gate(partnerProviderCheckoutOn), requireAuth()]);

const q = req => req.query || {};
const body = req => (req.body && typeof req.body === 'object' ? req.body : {});
async function answer(res, work) {
  try {
    const out = await work();
    if (out?.error) {
      const { error, status, ...rest } = out;
      // P5c.1 §6: a rate-limit answer says when to try again (header and body).
      if (rest.retryAfterSeconds && typeof res.set === 'function') res.set('Retry-After', String(rest.retryAfterSeconds));
      return res.status(status || 400).json({ error, ...rest });
    }
    const { status, ...rest } = out || {};
    return res.status(status || 200).json(rest);
  } catch (err) {
    console.error('[partner-provider] failed:', err?.code || err?.name || 'error');
    return res.status(503).json({ error: 'partner_billing_unavailable' });
  }
}

/** The caller's OWN billing account: only the billed partner themself (P5C-3). */
async function ownAccount(req) {
  const subject = await plans.subjectOf(req.user);
  if (subject?.error) return subject;
  if (!subject.self) return { error: 'acl_forbidden', status: 403 };
  const account = await lifecycle.account({ subjectType: subject.subjectType, subjectId: subject.subjectId });
  if (account.error) return { error: 'not_found', status: 404 };
  return { id: account.partner.billingAccountId };
}
const own = work => (req, res) => answer(res, async () => {
  const mine = await ownAccount(req);
  if (mine.error) return mine;
  // P6.1 §4: partner answers go through the partner response contract.
  const out = await work(req, mine);
  return out?.error ? partnerErrorBody(out) : partnerContract(out, 'provider');
});

// ── Partner ─────────────────────────────────────────────────────────────────
export const partnerInvoiceCheckout = {
  created, method: 'post', path: '/partner/billing/invoices/:id/checkout',
  description: 'P5c (PARTNER_BILLING_PROVIDER_CHECKOUT + _INITIATION; AzamPay SANDBOX). Header Idempotency-Key (or body idempotencyKey), body { phone, operator? }. Pays the WHOLE balance of the caller\'s own issued invoice by mobile-money push; the amount is the server\'s. 201 { attempt } (stage accepted / pending / failed); same key + same request → 200 { replayed, attempt }; 409 idempotency_key_conflict | attempt_in_progress | manual_payment_pending | invoice_not_payable | nothing_to_pay | provider_environment_not_sandbox | provider_initiation_disabled. Staff: 403.',
  onGuard: partner('post'),
  onRequest: own((req, mine) => pay.checkout({
    billingAccountId: mine.id, actor: req.user.sub, invoiceId: req.params.id, phone: body(req).phone, operator: body(req).operator,
    idempotencyKey: req.get?.('idempotency-key') || req.headers?.['idempotency-key'] || body(req).idempotencyKey,
  })),
};
export const partnerInvoiceAttempts = {
  created, method: 'get', path: '/partner/billing/invoices/:id/payment-attempts',
  description: 'P5c. The caller\'s own payment attempts for one of their invoices (stage, amount, operator, last three phone digits). Nothing about anyone else.',
  onGuard: partner('get'), onRequest: own((req, mine) => pay.ownInvoiceAttempts(mine.id, req.params.id)),
};
export const partnerPaymentAttempt = {
  created, method: 'get', path: '/partner/billing/payment-attempts/:id',
  description: 'P5c. One of the caller\'s own payment attempts (poll after checkout). 404 for anyone else\'s.',
  onGuard: partner('get'), onRequest: own((req, mine) => pay.ownAttempt(mine.id, req.params.id)),
};

export const partnerPaymentMethods = {
  created, method: 'get', path: '/partner/billing/payment-methods',
  description: 'P5c.1 (PARTNER_BILLING_PROVIDER_CHECKOUT). How the caller can pay: AzamPay mobile-money push (whole balance, sandbox, only when initiation is on) and the manual "I have paid" notice (two-person verification).',
  onGuard: partner('get'), onRequest: own(() => pay.ownPaymentMethods()),
};
export const partnerPayments = {
  created, method: 'get', path: '/partner/billing/payments',
  description: 'P5c.1. The caller\'s payment position: outstanding balance per invoice, spendable account credit (non-cash), paid-but-not-applied items, and payment attempts with stage and reconciliation status (none | under_review | outcome_unknown). Query: limit (≤200), offset.',
  onGuard: partner('get'), onRequest: own((req, mine) => pay.ownPayments(mine.id, q(req))),
};
export const partnerPaymentReceipt = {
  created, method: 'get', path: '/partner/billing/payment-attempts/:id/receipt',
  description: 'P5c.1. Confirmation (TEST, not a fiscal receipt) of one of the caller\'s own verified and allocated provider payments: amount, applied to invoice, account credit, benefits status. 409 receipt_not_available before allocation; 404 for anyone else\'s.',
  onGuard: partner('get'), onRequest: own((req, mine) => pay.ownReceipt(mine.id, req.params.id)),
};

// ── Revenue Centre (admin) ──────────────────────────────────────────────────
export const providerAttempts = {
  created, method: 'get', path: `${BASE}/attempts`,
  description: 'P5c (PARTNER_BILLING_PROVIDER_ADMIN). Payment attempts, newest first. Query: status, billingAccountId, invoiceId, from, to, limit (≤200), offset. TEST data.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => pay.listAttempts(q(req))),
};
export const providerAttempt = {
  created, method: 'get', path: `${BASE}/attempts/:id`,
  description: 'P5c. One attempt with its verification record, provider events (allowlisted fields) and cases.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => pay.attemptDetail(req.params.id)),
};
export const providerCases = {
  created, method: 'get', path: `${BASE}/cases`,
  description: 'P5c. Held provider payments (reconciliation queue). Query: status open (default) | resolved | all.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => pay.listCases(q(req))),
};
export const providerUnmatched = {
  created, method: 'get', path: `${BASE}/events/unmatched`,
  description: 'P5c. Callbacks that changed nothing: unknown reference, unsigned, malformed, wrong environment.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => pay.unmatchedEvents(q(req))),
};
export const providerSummary = {
  created, method: 'get', path: `${BASE}/summary`,
  description: 'P5c. Figures kept apart: initiated (not revenue), pending, verified, allocated to invoices, credited (non-cash, not revenue), paid not applied, held, failed, expired. Query: from, to, billingAccountId.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => pay.summary(q(req))),
};
export const providerHealth = {
  created, method: 'get', path: `${BASE}/health`,
  description: 'P5c. Switches, provider environment (never a credential), last reconciliation run and last success, stale counts.',
  onGuard: read('get'), onRequest: (req, res) => answer(res, () => pay.health()),
};
export const providerResolveCase = {
  created, method: 'post', path: `${BASE}/cases/:id/resolve`,
  description: 'P5c (partner_billing_reconcile). Body { resolution: allocate | no_funds, amountTzs (allocate), evidenceRef, reason, idempotencyKey? }. Opens a provider_payment_resolve request; a different person with partner_finance_approve decides it at POST /admin/partner-billing/requests/:id/decide. Nothing moves until then.',
  onGuard: reconcileScope('post'),
  onRequest: (req, res) => answer(res, () => pay.proposeResolution({ caseId: req.params.id, ...body(req), actor: req.user.sub })),
};
export const providerReconcileNow = {
  created, method: 'post', path: `${BASE}/reconcile`,
  description: 'P5c (partner_billing_reconcile). Runs the recovery and reconciliation once now (the same idempotent run the job does; one instance at a time).',
  onGuard: reconcileScope('post'), onRequest: (req, res) => answer(res, () => pay.reconcile({ force: true })),
};

// ── Scheduled ───────────────────────────────────────────────────────────────
export const partnerProviderReconcileJob = {
  created, rule: '*/15 * * * *',
  description: 'P5c: expire unanswered AzamPay attempts, finish recorded verifications (bounded retries, then a two-person case), check the books, record a JobRun (daily summary by EAT day). Does nothing unless PARTNER_BILLING_PROVIDER_RECONCILE is on.',
  onJob: async () => {
    if (!partnerProviderReconcileOn()) return;
    const r = await pay.reconcile();
    if (r.error) console.error('[partner-provider] reconcile job failed:', r.code);
  },
};
