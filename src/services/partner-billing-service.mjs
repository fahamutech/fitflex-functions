// Partner monetisation · P4 Billing and Revenue Management (docs/partner-billing-api.md; parent repo
// docs/plans/partner-monetisation-assessment-2026-11-29.md §8D; owner authorisation 2026-12-01).
//
// DEVELOPMENT AND ISOLATED TESTING ONLY. Every document made here is a TEST document (the database refuses
// anything else), every switch is off by default, and nothing here restricts a partner: commissions,
// settlements, payouts and feature access are not read or written.
//
//   charge ledger → invoice (draft → issued → partially_paid → paid | void) → payment notice
//   (submitted → verified → approved | rejected) → allocation → subscription activation (exactly once).
//
// Two people: every sensitive financial change is a PartnerFinancialRequest that a DIFFERENT admin
// approves (super-admins included; the database refuses it too). A payment notice is verified by one
// person and approved by another, and the approval goes through adminPaymentService.decide (the existing
// payment decision path) as the isolated product PARTNER_BILLING.
//
// One transaction per change: the change, the events, the audit row. Money is integer shillings.
import { randomUUID } from 'node:crypto';
import { SUBJECT_TYPES, PARTNER_TYPE_OF_SUBJECT_TYPE, LIVE_SUBSCRIPTION_STATUSES } from '../shared/partner-plans.mjs';
import {
  BILLING_PERIODS, CHARGE_SOURCES, CHARGE_KIND_OF_SOURCE, TAX_TREATMENTS, TAX_ROUNDINGS, PAYMENT_METHODS, FINANCIAL_REQUEST_KINDS,
  CONFIG_REQUEST_KINDS, MAX_AMOUNT_TZS, DOCUMENT_CLASS, TEST_DOCUMENT_NOTICE, NOTIFICATION_TEMPLATES, UNAPPLIED_RESOLUTIONS, REVERSAL_RESOLUTIONS, activationError,
  tzs, priceCharge, invoiceTotals, decideCharge, periodEnd, addDays, eatDayOfMonth, unusedDays, unusedValue, normalisePolicy,
  invoiceBalance, settledStatus, allocatePayment, referenceKey, invoiceSeries, formatNumber, ageingBucket, displayState, divRound,
} from '../shared/partner-billing.mjs';
import {
  partnerBillingOn, partnerBillingInvoicingOn, partnerBillingStandardAutoIssueOn, partnerBillingPaymentsOn, partnerBillingJobsOn, partnerBillingNotificationsOn, partnerBillingProviderOn, partnerPlansEnforceMode,
} from '../shared/feature-flags.mjs';
import { safeErrorCode, SAFE_ERROR_CODE } from '../shared/safe-error.mjs';
import { requestHash, businessHash, validKey, keyLock } from '../shared/request-idempotency.mjs';

/**
 * R-14 (owner 2026-12-16 §5): kinds that move or owe money and can legitimately repeat, so the same business transaction
 * sent twice is flagged for the approver (never refused automatically). Kinds that consume a single state (reversal,
 * void, cancel, reconcile, unapplied resolution) already refuse a second application and are not listed.
 */
export const DUPLICATE_WATCH_KINDS = Object.freeze(['one_time_charge', 'credit_note', 'account_credit', 'debit_adjustment', 'unused_prepaid_credit',
  'duplicate_payment_credit', 'refund_request', 'usage_correction']);
/** How long an APPROVED request still counts as a possible duplicate (pending ones always do). Test setting, owner to confirm. */
export const DUPLICATE_WINDOW_HOURS = 24;

export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 500;
const USER_TYPE_OF_SUBJECT_TYPE = Object.freeze({ gym_owner: 'gym_operator', trainer: 'trainer', vendor: 'vendor' });
const SYSTEM = 'system:partner-billing';

const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
const iso = v => (v == null ? null : new Date(v).toISOString());
const json = v => (v === undefined || v === null ? null : JSON.stringify(v));
const str = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const n = v => (v == null ? 0 : Number(v));
const isObject = v => v && typeof v === 'object' && !Array.isArray(v);
const when = (v) => { if (v === undefined || v === null || v === '') return null; const d = new Date(v); return Number.isNaN(+d) ? undefined : d; };
const pageSize = (limit) => { const k = Math.floor(Number(limit)); return Number.isFinite(k) && k > 0 ? Math.min(k, PAGE_MAX) : PAGE_DEFAULT; };
class Refusal extends Error { constructor(out) { super(out.error); this.out = out; } }
const refuse = (error, status, extra) => { throw new Refusal(fail(error, status, extra)); };

const chargeShape = c => ({
  id: c.id, billingAccountId: c.billingAccountId, sourceType: c.sourceType, sourceKey: c.sourceKey, subscriptionId: c.subscriptionId ?? null,
  planVersionId: c.planVersionId ?? null, planPriceId: c.planPriceId ?? null, billingPeriod: c.billingPeriod ?? null, description: c.description,
  periodStart: iso(c.periodStart), periodEnd: iso(c.periodEnd), quantity: c.quantity, unitPriceTzs: n(c.unitPriceTzs), discountTzs: n(c.discountTzs),
  netTzs: n(c.netTzs), taxTzs: n(c.taxTzs), grossTzs: n(c.grossTzs), taxRateBps: c.taxRateBps, taxTreatment: c.taxTreatment ?? null,
  taxPolicyVersionId: c.taxPolicyVersionId ?? null, currency: c.currency, status: c.status, statusReason: c.statusReason ?? null,
  commercialSource: c.commercialSource, invoiceId: c.invoiceId ?? null, appliedAt: iso(c.appliedAt), requestId: c.requestId ?? null,
  createdBy: c.createdBy, createdAt: iso(c.createdAt), isTest: c.isTest === true,
});
const lineShape = l => ({
  id: l.id, position: l.position, chargeId: l.chargeId, description: l.description, periodStart: iso(l.periodStart), periodEnd: iso(l.periodEnd),
  quantity: l.quantity, unitPriceTzs: n(l.unitPriceTzs), discountTzs: n(l.discountTzs), netTzs: n(l.netTzs), taxTzs: n(l.taxTzs), grossTzs: n(l.grossTzs),
  taxRateBps: l.taxRateBps, taxTreatment: l.taxTreatment ?? null,
});
const invoiceShape = (i, at = new Date()) => ({
  id: i.id, number: i.number ?? null, billingAccountId: i.billingAccountId, subscriptionId: i.subscriptionId ?? null, status: i.status, currency: i.currency,
  subtotalTzs: n(i.subtotalTzs), discountTzs: n(i.discountTzs), netTzs: n(i.netTzs), taxTzs: n(i.taxTzs), totalTzs: n(i.totalTzs),
  paidTzs: n(i.paidTzs), creditedTzs: n(i.creditedTzs), balanceTzs: i.status === 'void' || i.status === 'draft' ? 0 : invoiceBalance(i),
  periodStart: iso(i.periodStart), periodEnd: iso(i.periodEnd), issuedAt: iso(i.issuedAt), dueAt: iso(i.dueAt), lapsedAt: iso(i.lapsedAt),
  overdue: ['issued', 'partially_paid'].includes(i.status) && i.dueAt != null && new Date(i.dueAt) < at,
  voidedAt: iso(i.voidedAt), voidReason: i.voidReason ?? null, separateReason: i.separateReason ?? null, taxPolicyVersionId: i.taxPolicyVersionId ?? null, policyVersionId: i.policyVersionId ?? null,
  billTo: i.billTo, taxSnapshot: i.taxSnapshot ?? null, fiscalReceiptRef: i.fiscalReceiptRef ?? null, createdBy: i.createdBy, issuedBy: i.issuedBy ?? null,
  createdAt: iso(i.createdAt), isTest: i.isTest === true, documentClass: DOCUMENT_CLASS, documentNotice: TEST_DOCUMENT_NOTICE, isFiscalReceipt: false,
});
const noticeShape = p => ({
  id: p.id, invoiceId: p.invoiceId, billingAccountId: p.billingAccountId, amountTzs: n(p.amountTzs), method: p.method, reference: p.reference,
  paidOn: typeof p.paidOn === 'string' ? p.paidOn.slice(0, 10) : p.paidOn ? new Date(p.paidOn.getTime() - p.paidOn.getTimezoneOffset() * 60000).toISOString().slice(0, 10) : null,
  evidenceRef: p.evidenceRef ?? null, status: p.status, submittedBy: p.submittedBy, submittedRole: p.submittedRole, submittedAt: iso(p.submittedAt),
  verifiedBy: p.verifiedBy ?? null, verifiedAt: iso(p.verifiedAt), verificationNote: p.verificationNote ?? null, decidedBy: p.decidedBy ?? null,
  decidedAt: iso(p.decidedAt), rejectionReason: p.rejectionReason ?? null, paymentRequestId: p.paymentRequestId ?? null,
  activationStatus: p.activationStatus, activationError: p.activationError ?? null, reversedAt: iso(p.reversedAt), isTest: p.isTest === true,
});
const subShape = s => ({
  id: s.id, billingAccountId: s.billingAccountId, planVersionId: s.planVersionId, status: s.status, displayState: displayState(s), source: s.source,
  billingPeriod: s.billingPeriod ?? null, anchorDay: s.anchorDay ?? null, currentPeriodStart: iso(s.currentPeriodStart), currentPeriodEnd: iso(s.currentPeriodEnd),
  trialEndsAt: iso(s.trialEndsAt), graceEndsAt: iso(s.graceEndsAt), pastDueSince: iso(s.pastDueSince), cancelAtPeriodEnd: s.cancelAtPeriodEnd === true,
  cancelledAt: iso(s.cancelledAt), cancelReason: s.cancelReason ?? null, pendingPlanVersionId: s.pendingPlanVersionId ?? null,
  replacesSubscriptionId: s.replacesSubscriptionId ?? null, endReason: s.endReason ?? null, policyVersionId: s.policyVersionId ?? null, createdAt: iso(s.createdAt),
});
const requestShape = r => ({
  id: r.id, kind: r.kind, billingAccountId: r.billingAccountId ?? null, payload: r.payload, summary: r.summary ?? null, reason: r.reason, documentRef: r.documentRef ?? null,
  status: r.status, requestedBy: r.requestedBy, requestedAt: iso(r.requestedAt), decidedBy: r.decidedBy ?? null, decidedAt: iso(r.decidedAt),
  decisionNote: r.decisionNote ?? null, result: r.result ?? null, area: CONFIG_REQUEST_KINDS.includes(r.kind) ? 'configuration' : 'finance',
});

export function createPartnerBillingService({
  db, plans,
  now = () => new Date(),
  // The existing payment decision path. A function so the two services can be wired in either order.
  adminPayments = () => null,
  // P4b: the add-on engine (a function, for the same reason). Null while it is not wired.
  addOns = () => null,
  flags = {
    billing: partnerBillingOn, invoicing: partnerBillingInvoicingOn, standardAutoIssue: partnerBillingStandardAutoIssueOn, payments: partnerBillingPaymentsOn, jobs: partnerBillingJobsOn,
    notifications: partnerBillingNotificationsOn, provider: partnerBillingProviderOn, enforcement: partnerPlansEnforceMode,
  },
  logger = console,
}) {
  // ── Small pieces ─────────────────────────────────────────────────────────
  const event = (trx, e) => trx('PartnerBillingEvent').insert({
    id: uid('pbe'), at: now(), billingAccountId: e.billingAccountId ?? null, kind: e.kind, refType: e.refType ?? null, refId: e.refId ?? null,
    actorId: e.actor ?? null, dedupeKey: e.dedupeKey ?? null, data: json(e.data ?? null),
  });
  const audit = (trx, { actor, action, target, before = null, after = null, reason = null }) =>
    trx('AuditLog').insert({ id: uid('aud'), at: now(), actor, action, target, before: json(before), after: json(after), reason });
  /** A notification is PREPARED, never sent, in this phase. One row per dedupe key however often a job runs. */
  async function notify(trx, { billingAccountId, template, key, payload = {} }) {
    if (!NOTIFICATION_TEMPLATES.includes(template)) throw new Error(`unknown notification template ${template}`);
    const rows = await trx('PartnerBillingNotification').insert({
      id: uid('pbn'), dedupeKey: `${template}:${key}`, billingAccountId, template, payload: json(payload),
      status: flags.notifications() ? 'prepared' : 'suppressed',
    }).onConflict('dedupeKey').ignore().returning('id');
    return rows.length > 0;
  }
  async function run(fn) {
    try { return await db.transaction(fn); } catch (err) {
      if (err instanceof Refusal) return err.out;
      throw err;
    }
  }
  const off = () => fail('feature_disabled', 404);

  async function subjectUser(subjectType, subjectId, q = db) {
    if (!SUBJECT_TYPES.includes(subjectType) || typeof subjectId !== 'string' || !subjectId.trim()) return null;
    const u = await q('User').where({ id: subjectId.trim() }).first('id', 'userType', 'displayName', 'email');
    return u && u.userType === USER_TYPE_OF_SUBJECT_TYPE[subjectType] ? u : null;
  }
  async function ensureAccount(trx, subjectType, subjectId, actor) {
    const user = await subjectUser(subjectType, subjectId, trx);
    if (!user) refuse('partner_not_found', 404);
    const inserted = await trx('PartnerBillingAccount').insert({ id: uid('pba'), subjectType, subjectId }).onConflict(['subjectType', 'subjectId']).ignore().returning('id');
    const row = await trx('PartnerBillingAccount').where({ subjectType, subjectId }).forUpdate().first();
    if (inserted.length) await event(trx, { kind: 'billing_account_created', billingAccountId: row.id, refType: 'billing_account', refId: row.id, actor, data: { subjectType, subjectId } });
    return row;
  }
  /** `{ billingAccountId }` or `{ subjectType, subjectId }` → the account, locked. */
  async function accountFrom(trx, p, actor) {
    if (p.billingAccountId) {
      const row = await trx('PartnerBillingAccount').where({ id: p.billingAccountId }).forUpdate().first();
      if (!row) refuse('billing_account_not_found', 404);
      return row;
    }
    return ensureAccount(trx, p.subjectType, p.subjectId, actor);
  }
  async function names(ids) {
    const rows = ids.length ? await db('User').whereIn('id', [...new Set(ids)]).select('id', 'displayName', 'email') : [];
    return new Map(rows.map(u => [u.id, u.displayName || u.email || u.id]));
  }
  async function accountViews(accountIds) {
    const ids = [...new Set(accountIds.filter(Boolean))];
    const accounts = ids.length ? await db('PartnerBillingAccount').whereIn('id', ids) : [];
    const who = await names(accounts.map(a => a.subjectId));
    return new Map(accounts.map(a => [a.id, { billingAccountId: a.id, subjectType: a.subjectType, subjectId: a.subjectId, partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[a.subjectType], name: who.get(a.subjectId) || a.subjectId, taxJurisdiction: a.taxJurisdiction ?? null }]));
  }

  // ── Policies, tax, prices ────────────────────────────────────────────────
  const inForce = (q, at) => q.where('status', 'approved').where('effectiveFrom', '<=', at).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at));
  async function policyAt(at = now(), q = db) {
    const row = await inForce(q('PartnerBillingPolicyVersion'), at).orderBy('version', 'desc').first();
    return row ? { id: row.id, version: row.version, rules: row.rules, effectiveFrom: iso(row.effectiveFrom), effectiveTo: iso(row.effectiveTo), isTest: row.isTest === true } : null;
  }
  /**
   * P5c gate (review R-10): the jurisdiction in force for an account at `at`: the latest approved / initial assignment
   * from then; before the first one, what the account had before it; an account with no history keeps its column.
   */
  let assignmentTable = null;
  async function jurisdictionAt(account, at = now(), q = db) {
    if (!(assignmentTable ??= await q.schema.hasTable('PartnerTaxJurisdictionAssignment'))) return account.taxJurisdiction ?? null;
    const rows = await q('PartnerTaxJurisdictionAssignment').where({ billingAccountId: account.id }).orderBy([{ column: 'effectiveFrom', order: 'desc' }, { column: 'createdAt', order: 'desc' }]);
    if (!rows.length) return account.taxJurisdiction ?? null;
    const current = rows.find(r => new Date(r.effectiveFrom) <= at);
    return current ? (current.jurisdiction ?? null) : (rows[rows.length - 1].previousJurisdiction ?? null);
  }
  async function taxPolicyFor(account, at = now(), q = db) {
    const jurisdiction = await jurisdictionAt(account, at, q);
    if (!jurisdiction) return null;
    return (await inForce(q('PartnerTaxPolicyVersion').where({ jurisdiction }), at).orderBy('version', 'desc').first()) || null;
  }
  async function priceFor(planVersionId, billingPeriod, at = now(), q = db) {
    return (await q('PartnerPlanPrice').where({ planVersionId, billingPeriod }).where('effectiveFrom', '<=', at)
      .where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at)).orderBy('effectiveFrom', 'desc').first()) || null;
  }
  async function versionWithPlan(planVersionId, q = db) {
    const v = await q('PartnerPlanVersion').where({ id: planVersionId }).first();
    if (!v) return null;
    const plan = await q('PartnerPlan').where({ id: v.planId }).first();
    return { version: v, plan };
  }

  async function configuration() {
    const at = now();
    const [policies, taxes, prices] = await Promise.all([
      db('PartnerBillingPolicyVersion').orderBy('version', 'desc').limit(50),
      db('PartnerTaxPolicyVersion').orderBy([{ column: 'jurisdiction' }, { column: 'version', order: 'desc' }]).limit(200),
      db('PartnerPlanPrice as p').join('PartnerPlanVersion as v', 'v.id', 'p.planVersionId').join('PartnerPlan as pl', 'pl.id', 'v.planId')
        .select('p.*', 'v.version as planVersion', 'pl.key as planKey', 'pl.name as planName', 'pl.partnerType').orderBy('p.createdAt', 'desc').limit(500),
    ]);
    return {
      status: 200,
      switches: switches(),
      currentPolicy: await policyAt(at),
      policies: policies.map(p => ({ id: p.id, version: p.version, status: p.status, rules: p.rules, effectiveFrom: iso(p.effectiveFrom), effectiveTo: iso(p.effectiveTo), requestedBy: p.requestedBy, approvedBy: p.approvedBy, isTest: true })),
      taxPolicies: taxes.map(t => ({
        id: t.id, jurisdiction: t.jurisdiction, version: t.version, treatment: t.treatment, rateBps: t.rateBps, pricesIncludeTax: t.pricesIncludeTax, level: t.level, rounding: t.rounding,
        registration: t.registration ?? null, fiscalReceiptRequired: t.fiscalReceiptRequired, effectiveFrom: iso(t.effectiveFrom), effectiveTo: iso(t.effectiveTo),
        inForce: new Date(t.effectiveFrom) <= at && (!t.effectiveTo || new Date(t.effectiveTo) > at), requestedBy: t.requestedBy, approvedBy: t.approvedBy, isTest: true,
      })),
      prices: prices.map(p => ({
        id: p.id, planVersionId: p.planVersionId, planKey: p.planKey, planName: p.planName, planVersion: p.planVersion, partnerType: p.partnerType, billingPeriod: p.billingPeriod,
        priceTzs: n(p.priceTzs), currency: p.currency, effectiveFrom: iso(p.effectiveFrom), effectiveTo: iso(p.effectiveTo),
        inForce: new Date(p.effectiveFrom) <= at && (!p.effectiveTo || new Date(p.effectiveTo) > at), requestedBy: p.requestedBy, approvedBy: p.approvedBy, isTest: true,
      })),
    };
  }
  function switches() {
    return {
      commercialConfiguration: true, shadowObservation: flags.enforcement() === 'shadow', billingEngine: flags.billing(), invoiceIssuance: flags.invoicing(),
      manualPaymentVerification: flags.payments(), lifecycleJobs: flags.jobs(), notifications: flags.notifications(), paymentProvider: false,
      paymentProviderRequested: flags.provider(), featureEnforcement: false, enforcementCeiling: 'shadow', documentClass: DOCUMENT_CLASS,
      liveCharging: false, notificationsSent: false,
    };
  }

  // ── Charge ledger ────────────────────────────────────────────────────────
  /**
   * Create one charge, once. The same sourceKey always returns the same row, so a retry or a second job run
   * cannot create a second obligation. Commercial arrangements are weighed first (decideCharge).
   */
  async function createCharge(trx, { account, sourceType, sourceKey, subscription = null, planVersionId = null, planPriceId = null, billingPeriod = null,
    description, periodStart = null, periodEndAt = null, quantity = 1, unitPriceTzs, actor, requestId = null, planRank = null, addOnInstanceId = null }) {
    // Add-ons and usage-based charges are not built: the ledger refuses a source it does not know how to weigh.
    if (!CHARGE_SOURCES.includes(sourceType)) refuse('charge_source_not_supported', 409, { sourceType });
    const existing = await trx('PartnerCharge').where({ sourceKey }).first();
    if (existing) return { charge: existing, created: false };
    const at = now();
    const tax = await taxPolicyFor(account, at, trx);
    if (!tax) refuse('tax_configuration_missing', 409, { billingAccountId: account.id, hint: 'Set the account\'s tax jurisdiction and approve a tax configuration for it.' });
    const resolved = await plans.resolve(account.subjectType, account.subjectId, { at });
    const chargeKind = CHARGE_KIND_OF_SOURCE[sourceType];
    // A live arrangement that already gives this plan or a higher one: charging for it would contradict the commitment.
    const viaArrangement = resolved?.planSource?.source === 'arrangement';
    const covered = chargeKind === 'plan' && viaArrangement && planRank != null && n(resolved.plan?.rank) >= planRank ? resolved.planSource.id : null;
    const decision = decideCharge({ chargeKind, terms: resolved?.commercialTerms || [], conflicts: resolved?.conflicts || [], coveredByCommitment: covered });
    const zero = unitPriceTzs === 0;
    const priced = priceCharge({ quantity, unitPriceTzs, discountPercent: decision.outcome === 'waived' ? 100 : decision.discountPercent, policy: tax });
    const status = decision.outcome === 'waived' || zero ? 'waived' : decision.outcome === 'held' ? 'held' : 'pending';
    const row = {
      id: uid('pch'), billingAccountId: account.id, sourceType, sourceKey, subscriptionId: subscription?.id ?? null, planVersionId, planPriceId, billingPeriod,
      description, periodStart, periodEnd: periodEndAt, quantity, unitPriceTzs, discountTzs: priced.discountTzs, netTzs: priced.netTzs, taxTzs: priced.taxTzs,
      grossTzs: priced.grossTzs, taxRateBps: priced.taxRateBps, taxTreatment: priced.taxTreatment, taxPolicyVersionId: tax.id, currency: 'TZS', status,
      statusReason: status === 'waived' ? (zero && decision.outcome !== 'waived' ? 'zero_price' : decision.reason) : status === 'held' ? decision.reason : null,
      commercialSource: json({ outcome: decision.outcome, reason: decision.reason, discountPercent: decision.discountPercent, decidedBy: decision.decidedBy, weighed: decision.weighed, planSource: resolved?.planSource ?? null, conflicts: resolved?.conflicts ?? [] }),
      requestId, createdBy: actor, isTest: true, createdAt: at, updatedAt: at,
      ...(addOnInstanceId ? { addOnInstanceId } : {}),
    };
    const inserted = await trx('PartnerCharge').insert(row).onConflict('sourceKey').ignore().returning('*');
    if (!inserted.length) return { charge: await trx('PartnerCharge').where({ sourceKey }).first(), created: false };
    await event(trx, { kind: `charge_${status}`, billingAccountId: account.id, refType: 'charge', refId: row.id, actor, data: { sourceType, sourceKey, grossTzs: priced.grossTzs, reason: row.statusReason } });
    return { charge: inserted[0], created: true };
  }

  // ── Invoices ─────────────────────────────────────────────────────────────
  /** A draft invoice from an account's pending charges (all of them, or the ones named). A charge is invoiced once. */
  async function draftInvoiceIn(trx, { account, chargeIds = null, actor, subscriptionId = null }) {
    let q = trx('PartnerCharge').where({ billingAccountId: account.id, status: 'pending' }).whereNull('invoiceId').forUpdate().orderBy('createdAt');
    if (chargeIds) q = q.whereIn('id', chargeIds);
    const charges = await q;
    if (!charges.length) refuse('nothing_to_invoice', 409);
    if (chargeIds && charges.length !== new Set(chargeIds).size) refuse('charge_not_invoiceable', 409);
    const taxIds = [...new Set(charges.map(c => c.taxPolicyVersionId))];
    if (taxIds.length !== 1) refuse('mixed_tax_configuration', 409);
    const tax = await trx('PartnerTaxPolicyVersion').where({ id: taxIds[0] }).first();
    const policy = await policyAt(now(), trx);
    if (!policy) refuse('billing_policy_missing', 409);
    const totals = invoiceTotals(charges.map(c => ({ quantity: c.quantity, unitPriceTzs: n(c.unitPriceTzs), discountTzs: n(c.discountTzs), netTzs: n(c.netTzs), taxTzs: n(c.taxTzs), grossTzs: n(c.grossTzs) })), tax);
    const user = await subjectUser(account.subjectType, account.subjectId, trx);
    const at = now();
    const subIds = [...new Set(charges.map(c => c.subscriptionId).filter(Boolean))];
    const id = uid('pin');
    await trx('PartnerInvoice').insert({
      id, billingAccountId: account.id, subscriptionId: subscriptionId || (subIds.length === 1 ? subIds[0] : null), status: 'draft', currency: 'TZS',
      subtotalTzs: totals.subtotalTzs, discountTzs: totals.discountTzs, netTzs: totals.netTzs, taxTzs: totals.taxTzs, totalTzs: totals.totalTzs,
      periodStart: charges.map(c => c.periodStart).filter(Boolean).sort((a, b) => a - b)[0] ?? null,
      periodEnd: charges.map(c => c.periodEnd).filter(Boolean).sort((a, b) => b - a)[0] ?? null,
      taxPolicyVersionId: tax.id, policyVersionId: policy.id,
      billTo: json({ name: user?.displayName || account.subjectId, partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[account.subjectType], subjectType: account.subjectType, subjectId: account.subjectId }),
      taxSnapshot: json({ jurisdiction: tax.jurisdiction, version: tax.version, treatment: tax.treatment, rateBps: tax.rateBps, pricesIncludeTax: tax.pricesIncludeTax, level: tax.level, rounding: tax.rounding, registration: tax.registration ?? null, testConfiguration: true }),
      createdBy: actor, isTest: true, createdAt: at, updatedAt: at,
    });
    let position = 0;
    for (const [i, c] of charges.entries()) {
      const l = totals.lines[i];
      position += 1;
      await trx('PartnerInvoiceLine').insert({
        id: uid('pil'), invoiceId: id, chargeId: c.id, position, description: c.description, periodStart: c.periodStart, periodEnd: c.periodEnd,
        quantity: c.quantity, unitPriceTzs: n(c.unitPriceTzs), discountTzs: l.discountTzs, netTzs: l.netTzs, taxTzs: l.taxTzs, grossTzs: l.grossTzs,
        taxRateBps: c.taxRateBps, taxTreatment: c.taxTreatment,
      });
      await trx('PartnerCharge').where({ id: c.id }).update({ status: 'invoiced', invoiceId: id, updatedAt: at });
    }
    await event(trx, { kind: 'invoice_drafted', billingAccountId: account.id, refType: 'invoice', refId: id, actor, data: { totalTzs: totals.totalTzs, charges: charges.map(c => c.id) } });
    return trx('PartnerInvoice').where({ id }).first();
  }
  /**
   * Put pending charges on ONE draft invoice where that is possible (P4b.1 consolidated invoicing): the same billing
   * account, currency and tax configuration, and a draft that has not been issued. An issued invoice is never added to.
   * Where it is not possible a separate draft is made and the reason is stored on it. Each charge keeps its own source key.
   * → { invoice, joined, separateReason }
   */
  async function draftOrJoin(trx, { account, chargeIds, actor, subscriptionId = null }) {
    const charges = await trx('PartnerCharge').whereIn('id', chargeIds).where({ billingAccountId: account.id, status: 'pending' }).whereNull('invoiceId').forUpdate().orderBy('createdAt');
    if (!charges.length || charges.length !== new Set(chargeIds).size) refuse('charge_not_invoiceable', 409);
    const taxIds = [...new Set(charges.map(c => c.taxPolicyVersionId))];
    if (taxIds.length !== 1) refuse('mixed_tax_configuration', 409);
    const drafts = await trx('PartnerInvoice').where({ billingAccountId: account.id, status: 'draft' }).forUpdate().orderBy('createdAt');
    const target = drafts.find(d => d.taxPolicyVersionId === taxIds[0] && d.currency === 'TZS');
    if (!target) {
      const open = await trx('PartnerInvoice').where({ billingAccountId: account.id }).whereIn('status', ['issued', 'partially_paid']).first('id');
      const separateReason = drafts.length ? 'different_tax_configuration' : open ? 'earlier_invoice_already_issued' : null;
      const invoice = await draftInvoiceIn(trx, { account, chargeIds, actor, subscriptionId });
      if (separateReason) await trx('PartnerInvoice').where({ id: invoice.id }).update({ separateReason });
      return { invoice: { ...invoice, separateReason }, joined: false, separateReason };
    }
    const tax = await trx('PartnerTaxPolicyVersion').where({ id: target.taxPolicyVersionId }).first();
    const existing = await trx('PartnerInvoiceLine').where({ invoiceId: target.id }).orderBy('position');
    let position = existing.length;
    const at = now();
    for (const c of charges) {
      position += 1;
      await trx('PartnerInvoiceLine').insert({
        id: uid('pil'), invoiceId: target.id, chargeId: c.id, position, description: c.description, periodStart: c.periodStart, periodEnd: c.periodEnd,
        quantity: c.quantity, unitPriceTzs: n(c.unitPriceTzs), discountTzs: n(c.discountTzs), netTzs: n(c.netTzs), taxTzs: n(c.taxTzs), grossTzs: n(c.grossTzs),
        taxRateBps: c.taxRateBps, taxTreatment: c.taxTreatment,
      });
      await trx('PartnerCharge').where({ id: c.id }).update({ status: 'invoiced', invoiceId: target.id, updatedAt: at });
    }
    const { invoice, totals } = await recalcDraft(trx, target, { tax, subscriptionId, at });
    await event(trx, { kind: 'invoice_consolidated', billingAccountId: account.id, refType: 'invoice', refId: target.id, actor, data: { added: charges.map(c => c.id), totalTzs: totals.totalTzs, lines: totals.lines.length } });
    return { invoice, joined: true, separateReason: null };
  }
  /** Totals of a DRAFT worked out again from every line, by the invoice's own tax rule (also after a line leaves it). */
  async function recalcDraft(trx, target, { tax = null, subscriptionId = null, at = now() } = {}) {
    const policy = tax || await trx('PartnerTaxPolicyVersion').where({ id: target.taxPolicyVersionId }).first();
    const all = await trx('PartnerInvoiceLine').where({ invoiceId: target.id }).orderBy('position');
    const lineCharges = all.length ? await trx('PartnerCharge').whereIn('id', all.map(l => l.chargeId)) : [];
    const byId = new Map(lineCharges.map(c => [c.id, c]));
    const totals = invoiceTotals(all.map(l => { const c = byId.get(l.chargeId); return { quantity: c.quantity, unitPriceTzs: n(c.unitPriceTzs), discountTzs: n(c.discountTzs), netTzs: n(c.netTzs), taxTzs: n(c.taxTzs), grossTzs: n(c.grossTzs) }; }), policy);
    for (const [i, l] of all.entries()) await trx('PartnerInvoiceLine').where({ id: l.id }).update({ netTzs: totals.lines[i].netTzs, taxTzs: totals.lines[i].taxTzs, grossTzs: totals.lines[i].grossTzs });
    const starts = lineCharges.map(c => c.periodStart).filter(Boolean).sort((a, b) => a - b);
    const ends = lineCharges.map(c => c.periodEnd).filter(Boolean).sort((a, b) => b - a);
    const subs = [...new Set(lineCharges.map(c => c.subscriptionId).filter(Boolean))];
    const [invoice] = await trx('PartnerInvoice').where({ id: target.id, status: 'draft' }).update({
      subtotalTzs: totals.subtotalTzs ?? 0, discountTzs: totals.discountTzs ?? 0, netTzs: totals.netTzs ?? 0, taxTzs: totals.taxTzs ?? 0, totalTzs: totals.totalTzs ?? 0,
      periodStart: starts[0] ?? null, periodEnd: ends[0] ?? null, subscriptionId: subscriptionId || target.subscriptionId || (subs.length === 1 ? subs[0] : null), updatedAt: at,
    }).returning('*');
    if (!invoice) refuse('invoice_not_draft', 409);
    return { invoice, totals };
  }
  /**
   * P5B-D1: correct a charge that sits on a DRAFT invoice without rewriting it. The charge is cancelled
   * (statusReason = reason) and its line leaves the draft; when anything remains, a replacement charge for
   * `quantity` at the SAME unit price, discount percent and tax configuration joins the same draft at the same
   * position; the draft's totals are worked out again. → { replacement, before, after } (all amounts in TZS).
   */
  async function replaceChargeOnDraft(trx, { chargeId, quantity, reason, actor, key }) {
    const c = await trx('PartnerCharge').where({ id: chargeId }).forUpdate().first();
    if (!c || c.status !== 'invoiced' || !c.invoiceId) refuse('charge_not_on_draft', 409);
    const invoice = await trx('PartnerInvoice').where({ id: c.invoiceId }).forUpdate().first();
    if (!invoice || invoice.status !== 'draft') refuse('invoice_not_draft', 409, { invoiceStatus: invoice?.status ?? null });
    if (!Number.isInteger(quantity) || quantity < 0 || quantity >= c.quantity) refuse('invalid_field', 400, { field: 'quantity', max: c.quantity - 1 });
    const line = await trx('PartnerInvoiceLine').where({ invoiceId: invoice.id, chargeId: c.id }).first();
    if (!line) refuse('charge_not_on_draft', 409);
    const before = { quantity: c.quantity, chargeGrossTzs: n(c.grossTzs), invoiceTotalTzs: n(invoice.totalTzs) };
    const at = now();
    await trx('PartnerInvoiceLine').where({ id: line.id }).delete();
    await trx('PartnerCharge').where({ id: c.id }).update({ status: 'cancelled', statusReason: reason, invoiceId: null, updatedAt: at });
    let replacement = null;
    if (quantity > 0) {
      const tax = await trx('PartnerTaxPolicyVersion').where({ id: c.taxPolicyVersionId }).first();
      const discountPercent = n(c.commercialSource?.discountPercent);
      const priced = priceCharge({ quantity, unitPriceTzs: n(c.unitPriceTzs), discountPercent, policy: tax });
      const { id: _i, sourceKey: _s, status: _st, statusReason: _sr, invoiceId: _inv, createdAt: _c, updatedAt: _u, ...keep } = c;
      [replacement] = await trx('PartnerCharge').insert({
        ...keep, id: uid('pch'), sourceKey: `${c.sourceKey}:replaced:${key}`, quantity, discountTzs: priced.discountTzs, netTzs: priced.netTzs, taxTzs: priced.taxTzs, grossTzs: priced.grossTzs,
        status: 'invoiced', statusReason: null, invoiceId: invoice.id, commercialSource: json({ ...(c.commercialSource || {}), replaces: c.id, replaceReason: reason }), createdBy: actor, createdAt: at, updatedAt: at,
      }).returning('*');
      await trx('PartnerInvoiceLine').insert({
        id: uid('pil'), invoiceId: invoice.id, chargeId: replacement.id, position: line.position, description: replacement.description, periodStart: replacement.periodStart, periodEnd: replacement.periodEnd,
        quantity, unitPriceTzs: n(replacement.unitPriceTzs), discountTzs: priced.discountTzs, netTzs: priced.netTzs, taxTzs: priced.taxTzs, grossTzs: priced.grossTzs, taxRateBps: replacement.taxRateBps, taxTreatment: replacement.taxTreatment,
      });
    }
    const { invoice: updated } = await recalcDraft(trx, invoice, { at });
    const after = { quantity, chargeGrossTzs: replacement ? n(replacement.grossTzs) : 0, invoiceTotalTzs: n(updated.totalTzs) };
    await event(trx, { kind: 'charge_replaced_on_draft', billingAccountId: c.billingAccountId, refType: 'charge', refId: c.id, actor, data: { invoiceId: invoice.id, replacement: replacement?.id ?? null, reason, before, after } });
    await audit(trx, { actor, action: 'partner_charge_replaced_on_draft', target: c.id, before, after: { ...after, replacement: replacement?.id ?? null, invoiceId: invoice.id, reason } });
    return { invoice: updated, replacement, before, after };
  }
  async function draftInvoice({ billingAccountId, chargeIds = null, actor }) {
    if (!flags.billing()) return off();
    if (chargeIds != null && !(Array.isArray(chargeIds) && chargeIds.length && chargeIds.every(c => typeof c === 'string'))) return fail('invalid_field', 400, { field: 'chargeIds' });
    return run(async (trx) => {
      const account = await accountFrom(trx, { billingAccountId }, actor);
      const invoice = await draftInvoiceIn(trx, { account, chargeIds, actor });
      await audit(trx, { actor, action: 'partner_invoice_drafted', target: invoice.id, after: { totalTzs: n(invoice.totalTzs) } });
      return { status: 201, invoice: invoiceShape(invoice, now()) };
    });
  }
  /** A draft can be thrown away: its charges go back to pending. An issued invoice never can. */
  async function discardDraft({ id, actor }) {
    if (!flags.billing()) return off();
    return run(async (trx) => {
      const invoice = await trx('PartnerInvoice').where({ id }).forUpdate().first();
      if (!invoice) refuse('not_found', 404);
      if (invoice.status !== 'draft') refuse('invoice_already_issued', 409);
      const lines = await trx('PartnerInvoiceLine').where({ invoiceId: id });
      await trx('PartnerInvoiceLine').where({ invoiceId: id }).delete();
      await trx('PartnerCharge').whereIn('id', lines.map(l => l.chargeId)).update({ status: 'pending', invoiceId: null, updatedAt: now() });
      await trx('PartnerInvoice').where({ id }).delete();
      await event(trx, { kind: 'invoice_draft_discarded', billingAccountId: invoice.billingAccountId, refType: 'invoice', refId: id, actor });
      await audit(trx, { actor, action: 'partner_invoice_draft_discarded', target: id, before: { totalTzs: n(invoice.totalTzs) } });
      return { status: 200, discarded: true };
    });
  }
  /** Take the next number of a series under a row lock: concurrent issues queue, none shares a number. */
  async function nextNumber(trx, series) {
    await trx('PartnerInvoiceNumberCounter').insert({ series, lastNumber: 0 }).onConflict('series').ignore();
    const [row] = await trx('PartnerInvoiceNumberCounter').where({ series }).update({ lastNumber: trx.raw('"lastNumber" + 1'), updatedAt: now() }).returning('lastNumber');
    return formatNumber(series, n(row.lastNumber));
  }
  async function issueIn(trx, invoice, actor) {
    if (invoice.status !== 'draft') return invoice;
    // P5b: a draft carrying usage under dispute is not issued (the database refuses it too). Correct it first, on the draft.
    const disputed = await trx('PartnerInvoiceLine as l').join('PartnerUsageDraftHold as h', 'h.chargeId', 'l.chargeId').where({ 'l.invoiceId': invoice.id, 'h.status': 'open' }).pluck('h.disputeId');
    if (disputed.length) refuse('invoice_has_disputed_usage', 409, { disputeIds: disputed });
    const policy = await trx('PartnerBillingPolicyVersion').where({ id: invoice.policyVersionId }).first();
    const at = now();
    const number = await nextNumber(trx, invoiceSeries(at));
    const [issued] = await trx('PartnerInvoice').where({ id: invoice.id, status: 'draft' })
      .update({ status: 'issued', number, issuedAt: at, dueAt: addDays(at, policy.rules.invoiceDueDays), issuedBy: actor, updatedAt: at }).returning('*');
    await event(trx, { kind: 'invoice_issued', billingAccountId: invoice.billingAccountId, refType: 'invoice', refId: invoice.id, actor, data: { number, totalTzs: n(invoice.totalTzs), dueAt: iso(issued.dueAt) } });
    await audit(trx, { actor, action: 'partner_invoice_issued', target: invoice.id, after: { number, totalTzs: n(invoice.totalTzs) } });
    await notify(trx, { billingAccountId: invoice.billingAccountId, template: 'invoice_issued', key: invoice.id, payload: { invoiceId: invoice.id, number, totalTzs: n(invoice.totalTzs), dueAt: iso(issued.dueAt) } });
    return issued;
  }
  /**
   * P6.1 §5: a charge is STANDARD when the engine charged the approved price with nothing discretionary applied:
   * outcome charge, reason standard, no discount, pending, not replaced and carrying no request reference.
   */
  /** Only a plan or add-on purchase may be issued automatically; adjustments, usage and renewals never are. */
  const AUTO_ISSUE_SOURCES = Object.freeze(['subscription_activation', 'addon_recurring', 'addon_one_time']);
  const isStandardCharge = c => c && c.status === 'pending' && !c.requestId && n(c.discountTzs) === 0
    && c.commercialSource?.outcome === 'charge' && c.commercialSource?.reason === 'standard' && !n(c.commercialSource?.discountPercent) && !c.commercialSource?.replaces;
  /**
   * P6.1 §5: issue a partner's own standard request's draft at once (PARTNER_BILLING_STANDARD_AUTO_ISSUE, off). Every
   * charge on the draft must be standard; otherwise the draft waits for a person, as before. Returns the invoice
   * (issued or still a draft) and why.
   */
  async function issueIfStandard(trx, invoice, { actor = null, joined = false } = {}) {
    if (!invoice || invoice.status !== 'draft') return { invoice, autoIssued: false, reason: 'not_a_draft' };
    if (!flags.standardAutoIssue?.()) return { invoice, autoIssued: false, reason: 'switched_off' };
    // Security re-review H-1: only a draft this request made by itself. A draft it joined (for example one an
    // administrator made and finance has not issued yet) always waits for a person.
    if (joined || !actor || invoice.createdBy !== actor) return { invoice, autoIssued: false, reason: 'not_own_draft' };
    const charges = await trx('PartnerCharge').where({ invoiceId: invoice.id });
    if (!charges.length || !charges.every(c => c.createdBy === actor && AUTO_ISSUE_SOURCES.includes(c.sourceType)
      && isStandardCharge({ ...c, status: 'pending', commercialSource: typeof c.commercialSource === 'string' ? JSON.parse(c.commercialSource) : c.commercialSource }))) return { invoice, autoIssued: false, reason: 'not_standard' };
    const issued = await issueIn(trx, invoice, SYSTEM);
    await event(trx, { kind: 'invoice_auto_issued', billingAccountId: invoice.billingAccountId, refType: 'invoice', refId: invoice.id, actor: SYSTEM, data: { rule: 'standard_self_service' } });
    return { invoice: issued, autoIssued: true, reason: 'standard' };
  }
  async function issueInvoice({ id, actor }) {
    if (!flags.billing()) return off();
    if (!flags.invoicing()) return fail('invoice_issuance_disabled', 409);
    return run(async (trx) => {
      const invoice = await trx('PartnerInvoice').where({ id }).forUpdate().first();
      if (!invoice) refuse('not_found', 404);
      if (invoice.status !== 'draft') refuse('invoice_already_issued', 409, { number: invoice.number });
      return { status: 200, invoice: invoiceShape(await issueIn(trx, invoice, actor), now()) };
    });
  }
  async function invoiceDetail(id) {
    const invoice = await db('PartnerInvoice').where({ id }).first();
    if (!invoice) return fail('not_found', 404);
    const [lines, notices, allocations, creditNotes, accounts] = await Promise.all([
      db('PartnerInvoiceLine').where({ invoiceId: id }).orderBy('position'),
      db('PartnerPaymentNotice').where({ invoiceId: id }).orderBy('submittedAt'),
      db('PartnerPaymentAllocation').where({ invoiceId: id }).orderBy('createdAt'),
      db('PartnerCreditNote').where({ invoiceId: id }).orderBy('issuedAt'),
      accountViews([invoice.billingAccountId]),
    ]);
    return {
      status: 200, invoice: invoiceShape(invoice, now()), partner: accounts.get(invoice.billingAccountId) || null, lines: lines.map(lineShape),
      notices: notices.map(noticeShape), allocations: allocations.map(a => ({ id: a.id, noticeId: a.noticeId, amountTzs: n(a.amountTzs), reason: a.reason, createdAt: iso(a.createdAt) })),
      creditNotes: creditNotes.map(c => ({ id: c.id, number: c.number, totalTzs: n(c.totalTzs), netTzs: n(c.netTzs), taxTzs: n(c.taxTzs), disposition: c.disposition, reason: c.reason, issuedAt: iso(c.issuedAt) })),
    };
  }

  async function creditBalance(billingAccountId, q = db) {
    const row = await q('PartnerCreditEntry').where({ billingAccountId }).sum({ total: 'amountTzs' }).first();
    return n(row?.total);
  }
  /**
   * P5c gate (review R-02): credit-note credit left without paid money behind it by a reversal is kept (never removed)
   * but held: it cannot be spent or refunded while the reversal's reconciliation is open.
   */
  async function heldCredit(billingAccountId, q = db) {
    if (!(await hasReversalReconciliation(q))) return 0;
    const row = await q('PartnerReversalReconciliation').where({ billingAccountId, status: 'open' }).sum({ t: 'creditNoteHoldTzs' }).first();
    return n(row?.t);
  }
  let reversalTable = null;
  const hasReversalReconciliation = async (q) => (reversalTable ??= await q.schema.hasTable('PartnerReversalReconciliation'));
  /** What can be spent or refunded now: the balance less held credit (never below zero). */
  const spendableCredit = async (billingAccountId, q = db) => Math.max(0, (await creditBalance(billingAccountId, q)) - (await heldCredit(billingAccountId, q)));
  /** Use the account's credit against an invoice. Never more than the balance due, never more than the credit held. */
  async function applyCredit({ invoiceId, amountTzs, actor }) {
    if (!flags.billing()) return off();
    const amount = tzs(amountTzs, { min: 1 });
    if (amount == null) return fail('invalid_field', 400, { field: 'amountTzs' });
    const out = await run(async (trx) => {
      const invoice = await trx('PartnerInvoice').where({ id: invoiceId }).forUpdate().first();
      if (!invoice) refuse('not_found', 404);
      if (!['issued', 'partially_paid'].includes(invoice.status) || invoice.lapsedAt) refuse('invoice_not_payable', 409, { invoiceStatus: invoice.status });
      await trx('PartnerBillingAccount').where({ id: invoice.billingAccountId }).forUpdate().first();
      const held = await spendableCredit(invoice.billingAccountId, trx);
      if (amount > held) { const h = await heldCredit(invoice.billingAccountId, trx); refuse('insufficient_credit', 409, { creditTzs: held, ...(h ? { heldTzs: h } : {}) }); }
      if (amount > invoiceBalance(invoice)) refuse('exceeds_balance', 409, { balanceTzs: invoiceBalance(invoice) });
      const entryId = uid('pce');
      await trx('PartnerCreditEntry').insert({ id: entryId, billingAccountId: invoice.billingAccountId, amountTzs: -amount, sourceType: 'applied_to_invoice', sourceId: entryId, invoiceId, createdBy: actor });
      const next = { ...invoice, creditedTzs: n(invoice.creditedTzs) + amount };
      const [updated] = await trx('PartnerInvoice').where({ id: invoiceId }).update({ creditedTzs: next.creditedTzs, status: settledStatus(next), updatedAt: now() }).returning('*');
      await event(trx, { kind: 'credit_applied', billingAccountId: invoice.billingAccountId, refType: 'invoice', refId: invoiceId, actor, data: { amountTzs: amount } });
      await audit(trx, { actor, action: 'partner_credit_applied', target: invoiceId, after: { amountTzs: amount, status: updated.status } });
      if (updated.status === 'paid') await settleSafely(trx, updated, actor, null);
      return { status: 200, invoice: invoiceShape(updated, now()), creditTzs: held - amount };
    });
    plans.invalidate?.();
    return out;
  }

  // ── Activation (exactly once) ────────────────────────────────────────────
  /**
   * An invoice has just been settled: make its subscription charges take effect. Each charge is applied
   * once ("appliedAt" is set under a lock); a second call does nothing.
   */
  async function applySettledInvoice(trx, invoice, actor) {
    const hasAddOns = Boolean(addOns());
    const charges = await trx('PartnerCharge').where({ invoiceId: invoice.id }).whereNull('appliedAt')
      .where(b => { b.whereNotNull('subscriptionId'); if (hasAddOns) b.orWhereNotNull('addOnInstanceId'); }).forUpdate();
    const applied = [];
    for (const c of charges) {
      // P4b: an add-on charge takes effect on its add-on, once, the same way.
      if (c.addOnInstanceId) { await addOns().applyCharge(trx, c, invoice, actor); applied.push(c.id); continue; }
      const sub = await trx('PartnerSubscription').where({ id: c.subscriptionId }).forUpdate().first();
      if (!sub) throw activationError('subscription_missing', `subscription ${c.subscriptionId} of charge ${c.id} is missing`);
      const at = now();
      if (c.sourceType === 'subscription_activation') {
        if (sub.status !== 'payment_pending') throw activationError('subscription_not_awaiting_payment', `subscription ${sub.id} is ${sub.status}, not payment_pending`);
        if (sub.replacesSubscriptionId) {
          const old = await trx('PartnerSubscription').where({ id: sub.replacesSubscriptionId }).forUpdate().first();
          if (old && LIVE_SUBSCRIPTION_STATUSES.includes(old.status)) {
            await trx('PartnerSubscription').where({ id: old.id }).update({ status: 'cancelled', cancelledAt: at, endReason: 'replaced', updatedAt: at });
            await event(trx, { kind: 'subscription_replaced', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: old.id, actor, data: { by: sub.id } });
            // Unused prepaid time on the plan that was replaced is never dropped silently: a person reviews it.
            if (old.status !== 'trialing' && old.currentPeriodEnd && new Date(old.currentPeriodEnd) > at) {
              const paid = await trx('PartnerCharge').where({ subscriptionId: old.id }).whereNotNull('appliedAt').orderBy('appliedAt', 'desc').first();
              const days = unusedDays(old.currentPeriodStart, old.currentPeriodEnd, at);
              await event(trx, { kind: 'unused_prepaid_review', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: old.id, actor: SYSTEM, dedupeKey: `unused_prepaid:${old.id}`,
                data: { daysLeft: days.left, daysInPeriod: days.total, paidTzs: paid ? n(paid.grossTzs) : 0, suggestedCreditTzs: paid ? unusedValue(n(paid.grossTzs), days) : 0, replacedBy: sub.id } });
            }
          }
        }
        const anchorDay = eatDayOfMonth(at);
        await trx('PartnerSubscription').where({ id: sub.id }).update({
          status: 'active', currentPeriodStart: at, currentPeriodEnd: periodEnd(at, sub.billingPeriod, anchorDay), anchorDay, trialEndsAt: null, updatedAt: at,
        });
        await trx('PartnerCharge').where({ id: c.id }).update({ appliedAt: at, periodStart: at, periodEnd: periodEnd(at, sub.billingPeriod, anchorDay), updatedAt: at });
        await event(trx, { kind: 'subscription_activated', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: sub.id, actor, data: { invoiceId: invoice.id, chargeId: c.id } });
        await notify(trx, { billingAccountId: sub.billingAccountId, template: 'subscription_changed', key: `activated:${sub.id}`, payload: { subscriptionId: sub.id, change: 'activated' } });
      } else if (c.sourceType === 'subscription_renewal') {
        if (!['active', 'past_due', 'grace'].includes(sub.status)) throw activationError('subscription_not_live', `subscription ${sub.id} is ${sub.status}; a renewal cannot be applied`);
        // Early or late, the new period starts where the paid one ended: no day is lost and none is given away.
        // Paid early, the running period (and the plan the partner paid for) carries on untouched until its end;
        // the lifecycle run turns the period over, and applies a booked plan change, when that day comes.
        const started = new Date(c.periodStart) <= at;
        const patch = { status: 'active', currentPeriodEnd: c.periodEnd, graceEndsAt: null, pastDueSince: null, updatedAt: at };
        if (started) {
          patch.currentPeriodStart = c.periodStart;
          if (sub.pendingPlanVersionId && sub.pendingPlanVersionId === c.planVersionId) Object.assign(patch, { planVersionId: c.planVersionId, pendingPlanVersionId: null });
        }
        await trx('PartnerSubscription').where({ id: sub.id }).update(patch);
        await trx('PartnerCharge').where({ id: c.id }).update({ appliedAt: at, updatedAt: at });
        await event(trx, { kind: 'subscription_renewed', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: sub.id, actor, data: { invoiceId: invoice.id, chargeId: c.id, periodStart: iso(c.periodStart), periodEnd: iso(c.periodEnd) } });
      }
      applied.push(c.id);
    }
    return applied;
  }
  /**
   * Activation runs in a savepoint. If it fails, the payment, its allocation and the invoice stay exactly as
   * recorded and the failure is written down for reconciliation; `retryActivation` finishes it later.
   */
  async function settleSafely(trx, invoice, actor, noticeId, { requestId = null, closeCase = true } = {}) {
    // An invoice wiped out by credit notes alone is a correction, not a payment: nothing is activated.
    const noted = await trx('PartnerCreditNote').where({ invoiceId: invoice.id, disposition: 'reduce_balance' }).sum({ t: 'totalTzs' }).first();
    if (n(noted?.t) >= n(invoice.totalTzs)) {
      if (noticeId) await trx('PartnerPaymentNotice').where({ id: noticeId }).update({ activationStatus: 'not_applicable', updatedAt: now() });
      return { activation: 'not_applicable' };
    }
    try {
      const applied = await trx.transaction(sp => applySettledInvoice(sp, invoice, actor));
      if (noticeId) {
        // Nothing left to apply: a notice that had failed is now done; one already done stays done.
        const q = trx('PartnerPaymentNotice').where({ id: noticeId });
        if (applied.length) await q.update({ activationStatus: 'done', activationError: null, updatedAt: now() });
        else {
          await q.clone().where({ activationStatus: 'failed' }).update({ activationStatus: 'done', activationError: null, updatedAt: now() });
          await q.clone().where({ activationStatus: 'none' }).update({ activationStatus: 'not_applicable', updatedAt: now() });
        }
        // P4c slice 0 (BL-38): an open "paid, not applied" case is closed by the activation that finally worked.
        if (closeCase) await closeUnappliedCase(trx, noticeId, { resolution: 'retry_activation', resolutionRef: applied.length ? `${applied.length} charge(s) applied` : 'nothing left to apply', requestId, actor });
      }
      return { activation: applied.length ? 'done' : 'not_applicable' };
    } catch (err) {
      // A code, never the message: an error message can carry ids, amounts or personal data.
      const reason = activationReasonOf(err);
      if (noticeId) await trx('PartnerPaymentNotice').where({ id: noticeId }).update({ activationStatus: 'failed', activationError: reason, activationReason: reason, updatedAt: now() });
      await event(trx, { kind: 'activation_failed', billingAccountId: invoice.billingAccountId, refType: 'invoice', refId: invoice.id, actor: SYSTEM, data: { reason, noticeId } });
      logger.error?.(`[partner-billing] activation failed invoice=${invoice.id} reason=${reason}`);
      if (noticeId) await openUnappliedCase(trx, { noticeId, invoice, reason });
      return { activation: 'failed', error: reason, reason };
    }
  }
  const activationReasonOf = err => (typeof err?.reason === 'string' && SAFE_ERROR_CODE.test(err.reason) ? err.reason : safeErrorCode(err));

  // ── Paid, not applied (P4c slice 0, BL-38) ────────────────────────────────
  // A case is opened when an approved payment's benefits could not be applied, and counts every further failure. It is
  // closed once: by an activation that works, or by an approved request (unapplied_resolve). Money only moves by an
  // approved account-credit entry, which is unique per notice. Nothing is ever refunded automatically.
  async function openUnappliedCase(trx, { noticeId, invoice, reason }) {
    const at = now();
    const existing = await trx('PartnerUnappliedCase').where({ noticeId }).forUpdate().first();
    if (existing) {
      if (existing.status === 'open') await trx('PartnerUnappliedCase').where({ id: existing.id }).update({ failures: existing.failures + 1, lastFailedAt: at, reason });
      return existing.id;
    }
    const paid = n((await trx('PartnerPaymentAllocation').where({ noticeId, invoiceId: invoice.id, target: 'invoice' }).sum({ t: 'amountTzs' }).first())?.t);
    const id = uid('puc');
    await trx('PartnerUnappliedCase').insert({ id, noticeId, invoiceId: invoice.id, billingAccountId: invoice.billingAccountId, paidTzs: paid, reason, failures: 1, detectedAt: at, lastFailedAt: at, status: 'open', isTest: true });
    await event(trx, { kind: 'unapplied_case_opened', billingAccountId: invoice.billingAccountId, refType: 'unapplied_case', refId: id, actor: SYSTEM, dedupeKey: `unapplied_opened:${noticeId}`, data: { noticeId, invoiceId: invoice.id, paidTzs: paid, reason } });
    return id;
  }
  /** Re-review N3: the obligation (if any) that a debit-adjustment charge, or a charge on this invoice, closed. */
  async function recoveryCharge(q, { chargeId = null, invoiceId = null }) {
    if (!(await hasReversalReconciliation(q))) return null;
    const qb = q('PartnerReversalReconciliation as r').join('PartnerFinancialAdjustment as f', 'f.id', 'r.resolutionRef').join('PartnerCharge as ch', 'ch.id', 'f.chargeId')
      .where({ 'r.status': 'resolved', 'r.resolution': 'debit_adjustment' });
    return (chargeId ? qb.where('ch.id', chargeId) : qb.where('ch.invoiceId', invoiceId)).first('r.noticeId');
  }
  async function recoveryGrossOn(q, invoiceId) {
    if (!(await hasReversalReconciliation(q))) return 0;
    return n((await q('PartnerReversalReconciliation as r').join('PartnerFinancialAdjustment as f', 'f.id', 'r.resolutionRef').join('PartnerCharge as ch', 'ch.id', 'f.chargeId')
      .where({ 'r.status': 'resolved', 'r.resolution': 'debit_adjustment', 'ch.invoiceId': invoiceId }).sum({ t: 'ch.grossTzs' }).first())?.t);
  }
  /** Re-review N4: an unapplied case is only resolvable while its payment still stands. */
  async function paymentStillApproved(q, noticeId, { lock = false } = {}) {
    let qb = q('PartnerPaymentNotice').where({ id: noticeId });
    if (lock) qb = qb.forUpdate();
    const nt = await qb.first('status');
    if (nt?.status !== 'approved') refuse('payment_not_approved', 409, { noticeStatus: nt?.status ?? null });
  }
  /** Re-review N1: reopen obligations that this (now reversed) payment closed as 'repaid'. Account row already locked. */
  async function reopenRepaid(trx, notice, actor) {
    if (!(await hasReversalReconciliation(trx))) return [];
    const rows = await trx('PartnerReversalReconciliation').where({ resolutionRef: notice.id, status: 'resolved', resolution: 'repaid' }).forUpdate();
    for (const o of rows) {
      await trx('PartnerReversalReconciliation').where({ id: o.id }).update({ status: 'open', resolution: null, resolutionRef: null, resolutionRequestId: null, resolvedBy: null, resolvedAt: null });
    }
    return rows;
  }
  /**
   * Re-review R6: after the reversing payment's own unused credit was reversed, a reopened obligation keeps its hold only
   * as far as credit remains (`remaining`); the rest is owed. Returns what is left of `remaining`.
   */
  async function settleReopenedHolds(trx, rows, remaining, notice, actor) {
    for (const o of rows) {
      const hold = Math.min(n(o.creditNoteHoldTzs), remaining);
      remaining -= hold;
      const moved = n(o.creditNoteHoldTzs) - hold;
      if (moved > 0) await trx('PartnerReversalReconciliation').where({ id: o.id }).update({ creditNoteHoldTzs: hold, creditNoteConsumedTzs: n(o.creditNoteConsumedTzs) + moved });
      await event(trx, { kind: 'reversal_obligation_reopened', billingAccountId: o.billingAccountId, refType: 'payment_notice', refId: o.noticeId, actor,
        data: { reversedRepaymentNoticeId: notice.id, heldCreditTzs: hold, movedFromHoldToOwedTzs: moved } });
    }
    return remaining;
  }
  async function closeUnappliedCase(trx, noticeId, { resolution, resolutionRef = null, requestId = null, actor }) {
    const c = await trx('PartnerUnappliedCase').where({ noticeId, status: 'open' }).forUpdate().first();
    if (!c) return null;
    const at = now();
    await trx('PartnerUnappliedCase').where({ id: c.id }).update({ status: 'resolved', resolution, resolutionRef: str(resolutionRef, 300), requestId, resolvedBy: actor, resolvedAt: at });
    await event(trx, { kind: 'unapplied_case_resolved', billingAccountId: c.billingAccountId, refType: 'unapplied_case', refId: c.id, actor, dedupeKey: `unapplied_resolved:${noticeId}`, data: { noticeId, resolution, requestId } });
    return c.id;
  }
  /**
   * Would the benefits apply now? Runs the activation inside a transaction that is always rolled back: nothing is
   * written. → { wouldApply, reason, charges: [{ id, kind, description }] }.
   */
  async function dryRunActivation(q, invoice) {
    const pending = await q('PartnerCharge').where({ invoiceId: invoice.id }).whereNull('appliedAt')
      .where(b => b.whereNotNull('subscriptionId').orWhereNotNull('addOnInstanceId')).select('id', 'sourceType', 'description');
    const ROLLBACK = Symbol('dry-run');
    let outcome = { wouldApply: true, reason: null };
    const attempt = async (t) => {
      try { await t.transaction(sp => applySettledInvoice(sp, invoice, SYSTEM)); } catch (err) { outcome = { wouldApply: false, reason: activationReasonOf(err) }; }
      throw ROLLBACK;
    };
    try { await (q === db ? db.transaction(attempt) : q.transaction(attempt)); } catch (err) { if (err !== ROLLBACK) throw err; }
    return { ...outcome, charges: pending.map(c => ({ id: c.id, kind: c.sourceType, description: c.description })) };
  }
  const caseShape = (c) => ({
    id: c.id, noticeId: c.noticeId, invoiceId: c.invoiceId, billingAccountId: c.billingAccountId, paidTzs: n(c.paidTzs), reason: c.reason, failures: c.failures,
    detectedAt: iso(c.detectedAt), lastFailedAt: iso(c.lastFailedAt), status: c.status, resolution: c.resolution ?? null, resolutionRef: c.resolutionRef ?? null,
    requestId: c.requestId ?? null, resolvedBy: c.resolvedBy ?? null, resolvedAt: iso(c.resolvedAt), isTest: true,
    // The two sides, said plainly: the money is received and kept; the benefit is or is not in place.
    financialStatus: 'paid', fulfilmentStatus: c.status === 'open' ? 'not_applied' : ({ retry_activation: 'applied', alternative_fulfilment: 'fulfilled_otherwise', account_credit: 'credited' })[c.resolution],
  });
  async function unappliedCases({ status = 'open', billingAccountId = null, limit } = {}) {
    if (!flags.billing()) return off();
    if (status && !['open', 'resolved', 'all'].includes(status)) return fail('invalid_filter', 400, { field: 'status' });
    let q = db('PartnerUnappliedCase');
    if (status && status !== 'all') q = q.where({ status });
    if (billingAccountId) q = q.where({ billingAccountId });
    const rows = await q.orderBy('detectedAt', 'desc').limit(pageSize(limit));
    const accounts = await accountViews(rows.map(r => r.billingAccountId));
    return { status: 200, isTestData: true, resolutions: UNAPPLIED_RESOLUTIONS, rows: rows.map(r => ({ ...caseShape(r), partner: accounts.get(r.billingAccountId) || null })) };
  }
  /** One case with its invoice, payment and a fresh revalidation (read-only). */
  async function unappliedCase(noticeId) {
    if (!flags.billing()) return off();
    const c = await db('PartnerUnappliedCase').where({ noticeId: String(noticeId || '') }).first();
    if (!c) return fail('not_found', 404);
    const [invoice, notice, history] = await Promise.all([
      db('PartnerInvoice').where({ id: c.invoiceId }).first(), db('PartnerPaymentNotice').where({ id: c.noticeId }).first(),
      db('PartnerBillingEvent').where({ refId: c.id }).orWhere(b => b.where({ refType: 'invoice', refId: c.invoiceId }).whereIn('kind', ['activation_failed', 'activation_retried'])).orderBy('at'),
    ]);
    const revalidation = c.status === 'open' ? await dryRunActivation(db, invoice) : null;
    const credited = await db('PartnerCreditEntry').where({ sourceType: 'unapplied_payment', sourceId: c.noticeId }).first();
    return {
      status: 200, isTestData: true, case: { ...caseShape(c), partner: (await accountViews([c.billingAccountId])).get(c.billingAccountId) || null },
      invoice: invoiceShape(invoice, now()), notice: noticeShape(notice), revalidation, creditEntry: credited ? { id: credited.id, amountTzs: n(credited.amountTzs), at: iso(credited.createdAt) } : null,
      history: history.map(e => ({ at: iso(e.at), kind: e.kind, actorId: e.actorId ?? null, data: e.data ?? null })),
    };
  }

  /** Finish an activation that failed after the payment was recorded. Safe to repeat. */
  async function retryActivation({ invoiceId, actor }) {
    if (!flags.billing()) return off();
    const out = await run(async (trx) => {
      const invoice = await trx('PartnerInvoice').where({ id: invoiceId }).forUpdate().first();
      if (!invoice) refuse('not_found', 404);
      if (invoice.status !== 'paid') refuse('invoice_not_paid', 409, { invoiceStatus: invoice.status });
      const notice = await trx('PartnerPaymentNotice').where({ invoiceId, status: 'approved' }).orderBy('decidedAt', 'desc').first();
      const result = await settleSafely(trx, invoice, actor, notice?.id ?? null);
      await audit(trx, { actor, action: 'partner_activation_retried', target: invoiceId, after: result });
      return { status: 200, ...result };
    });
    plans.invalidate?.();
    return out;
  }

  // ── Payment notices ──────────────────────────────────────────────────────
  /**
   * "I have paid": a notice against an invoice, from the partner or from an admin on their behalf. It
   * activates nothing. It also opens a pending PaymentRequest (product PARTNER_BILLING) so the decision is
   * taken on the existing payment path.
   */
  async function submitNotice({ invoiceId, amountTzs, method, reference, paidOn, evidenceRef, actor, role, billingAccountId = null }) {
    if (!flags.billing()) return off();
    if (!flags.payments()) return fail('payment_verification_disabled', 409);
    const amount = tzs(amountTzs, { min: 1 });
    if (amount == null) return fail('invalid_field', 400, { field: 'amountTzs' });
    if (!PAYMENT_METHODS.includes(method)) return fail('invalid_field', 400, { field: 'method', allowed: PAYMENT_METHODS });
    const ref = str(reference, 120);
    const key = referenceKey(ref);
    if (!ref || key.length < 4) return fail('invalid_field', 400, { field: 'reference' });
    if (typeof paidOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || Number.isNaN(Date.parse(paidOn)) || new Date(paidOn) > addDays(now(), 1)) return fail('invalid_field', 400, { field: 'paidOn' });
    try {
      return await run(async (trx) => {
        const invoice = await trx('PartnerInvoice').where({ id: invoiceId }).forUpdate().first();
        // A partner only ever sees their own account's invoices.
        if (!invoice || (billingAccountId && invoice.billingAccountId !== billingAccountId)) refuse('not_found', 404);
        if (invoice.status === 'draft') refuse('invoice_not_issued', 409);
        const payable = ['issued', 'partially_paid'].includes(invoice.status) && !invoice.lapsedAt;
        // Money that really arrived for a void, lapsed or paid invoice is still recorded (by staff) so it is never lost.
        if (!payable && role !== 'admin') refuse('invoice_not_payable', 409, { invoiceStatus: invoice.status, lapsed: Boolean(invoice.lapsedAt) });
        // P5c: while an AzamPay payment for this invoice is waiting or held, a partner's own "I have paid" would very likely pay
        // twice. Staff can still record money that really arrived (it is never lost).
        if (role !== 'admin' && await trx('PartnerPaymentAttempt').where({ invoiceId }).whereIn('status', ['created', 'initiating', 'pending_provider', 'verification_pending', 'verified', 'reconciliation_required']).first('id')) {
          refuse('provider_payment_pending', 409);
        }
        // P5c.1 §5: an AzamPay attempt whose outcome is still unknown (no answer by its deadline) may have collected money.
        if (role !== 'admin' && await trx('PartnerProviderCase').where({ invoiceId, status: 'open' }).first('id')) refuse('provider_payment_pending', 409);
        const account = await trx('PartnerBillingAccount').where({ id: invoice.billingAccountId }).first();
        const id = uid('ppn');
        const requestId = uid('pay');
        const at = now();
        await trx('PartnerPaymentNotice').insert({
          id, invoiceId, billingAccountId: invoice.billingAccountId, amountTzs: amount, method, reference: ref, referenceKey: key, paidOn, evidenceRef: str(evidenceRef, 300),
          status: 'submitted', submittedBy: actor, submittedRole: role === 'admin' ? 'admin' : 'partner', submittedAt: at, paymentRequestId: requestId, isTest: true, updatedAt: at,
        });
        await trx('PaymentRequest').insert({
          id: requestId, memberId: account.subjectId, subscriptionId: null, tier: null, amountTzs: amount, status: 'pending',
          provider: 'admin_approved', reference: null, note: `TEST partner billing ${invoice.number}`, requestedAt: at, partnerNoticeId: id,
        });
        await event(trx, { kind: 'payment_notice_submitted', billingAccountId: invoice.billingAccountId, refType: 'payment_notice', refId: id, actor, data: { invoiceId, amountTzs: amount, method, role } });
        await audit(trx, { actor, action: 'partner_payment_notice_submitted', target: id, after: { invoiceId, amountTzs: amount, method } });
        await notify(trx, { billingAccountId: invoice.billingAccountId, template: 'payment_notice_received', key: id, payload: { noticeId: id, invoiceId, amountTzs: amount } });
        return { status: 201, notice: noticeShape(await trx('PartnerPaymentNotice').where({ id }).first()) };
      });
    } catch (err) {
      if (err?.code === '23505' && String(err.constraint || err.message).includes('partner_notice_reference_uq')) {
        // P5b.1 (review R-09): a partner learns only that the reference is taken, never another account's notice.
        if (role === 'partner') return fail('reference_already_used', 409);
        const holder = await db('PartnerPaymentNotice').where({ referenceKey: key }).whereIn('status', ['submitted', 'verified', 'approved']).first('id', 'invoiceId', 'status');
        return fail('reference_already_used', 409, { noticeId: holder?.id ?? null, noticeStatus: holder?.status ?? null });
      }
      throw err;
    }
  }
  /** Finance records that the money arrived. A different person then approves it. */
  async function verifyNotice({ id, note, actor }) {
    if (!flags.billing()) return off();
    if (!flags.payments()) return fail('payment_verification_disabled', 409);
    return run(async (trx) => {
      const notice = await trx('PartnerPaymentNotice').where({ id }).forUpdate().first();
      if (!notice) refuse('not_found', 404);
      if (notice.status !== 'submitted') refuse('notice_not_open', 409, { noticeStatus: notice.status });
      if (notice.submittedBy === actor) refuse('cannot_verify_own_notice', 403);
      // P5c gate (R-13): a notice paid by mobile money names a provider transaction, which pays one payment only. Another
      // product's approved payment already holding it is refused here (early) and at approval by the database guard.
      if (notice.method === 'mobile_money' && await providerTransactionTaken(trx, notice.referenceKey)) refuse('reference_used_by_another_payment', 409);
      const at = now();
      const [updated] = await trx('PartnerPaymentNotice').where({ id }).update({ status: 'verified', verifiedBy: actor, verifiedAt: at, verificationNote: str(note), updatedAt: at }).returning('*');
      await trx('PaymentRequest').where({ id: notice.paymentRequestId, status: 'pending' }).update({ verifiedBy: actor, verifiedAt: at, reference: notice.reference });
      await event(trx, { kind: 'payment_notice_verified', billingAccountId: notice.billingAccountId, refType: 'payment_notice', refId: id, actor });
      await audit(trx, { actor, action: 'partner_payment_notice_verified', target: id, before: { status: 'submitted' }, after: { status: 'verified' } });
      await notify(trx, { billingAccountId: notice.billingAccountId, template: 'payment_verified', key: id, payload: { noticeId: id } });
      return { status: 200, notice: noticeShape(updated) };
    });
  }
  async function withdrawNotice({ id, actor, billingAccountId = null }) {
    if (!flags.billing()) return off();
    return run(async (trx) => {
      const notice = await trx('PartnerPaymentNotice').where({ id }).forUpdate().first();
      if (!notice || (billingAccountId && notice.billingAccountId !== billingAccountId)) refuse('not_found', 404);
      if (notice.status !== 'submitted') refuse('notice_not_open', 409, { noticeStatus: notice.status });
      if (notice.submittedBy !== actor) refuse('not_your_notice', 403);
      const at = now();
      const [updated] = await trx('PartnerPaymentNotice').where({ id }).update({ status: 'withdrawn', updatedAt: at }).returning('*');
      await trx('PaymentRequest').where({ id: notice.paymentRequestId, status: 'pending' }).update({ status: 'cancelled', decidedAt: at, decidedBy: actor });
      await event(trx, { kind: 'payment_notice_withdrawn', billingAccountId: notice.billingAccountId, refType: 'payment_notice', refId: id, actor });
      return { status: 200, notice: noticeShape(updated) };
    });
  }
  /** Approve or reject: the decision is taken by adminPaymentService.decide, which calls writePaymentDecision below. */
  async function decideNotice({ id, decision, reason, actor }) {
    if (!flags.billing()) return off();
    if (!flags.payments()) return fail('payment_verification_disabled', 409);
    if (!['approve', 'reject'].includes(decision)) return fail('invalid_decision', 400);
    const why = str(reason);
    if (decision === 'reject' && (!why || why.length < 5)) return fail('reason_required', 400);
    const notice = await db('PartnerPaymentNotice').where({ id }).first();
    if (!notice) return fail('not_found', 404);
    const payments = adminPayments();
    if (!payments) return fail('payment_path_unavailable', 503);
    const out = await payments.decide({ id: notice.paymentRequestId, decision, reference: notice.reference, note: why, actorId: actor, amountTzs: n(notice.amountTzs), channel: 'partner_billing' });
    plans.invalidate?.();
    // P4b.1: a plan that has just started may make add-ons redundant. Identified and explained; nothing is cancelled.
    if (!out?.error && decision === 'approve' && addOns()) {
      try { await addOns().reviewRedundancy({ billingAccountId: notice.billingAccountId }); } catch (err) { logger.error?.(`[partner-billing] redundancy review failed account=${notice.billingAccountId}: ${err?.message || err}`); }
    }
    if (out?.error) return fail(out.error, out.status || 409, Object.fromEntries(Object.entries(out).filter(([k]) => !['error', 'status'].includes(k))));
    const after = await db('PartnerPaymentNotice').where({ id }).first();
    const invoice = await db('PartnerInvoice').where({ id: notice.invoiceId }).first();
    return { status: 200, notice: noticeShape(after), invoice: invoiceShape(invoice, now()), paymentRequestId: notice.paymentRequestId };
  }

  /** adminPaymentService → checkConfirmation: may this PARTNER_BILLING request be approved by this person, this way? */
  async function beforePaymentDecision(request, { actorId, channel, amountTzs }) {
    if (channel !== 'partner_billing') return fail('use_partner_billing', 409);
    if (!flags.billing() || !flags.payments()) return fail('payment_verification_disabled', 409);
    const notice = await db('PartnerPaymentNotice').where({ id: request.partnerNoticeId }).first();
    if (!notice) return fail('not_found', 404);
    if (notice.status !== 'verified') return fail(notice.status === 'submitted' ? 'verification_required' : 'already_decided', 409, { noticeStatus: notice.status });
    if (notice.verifiedBy === actorId) return fail('cannot_approve_own_verification', 403);
    if (notice.submittedBy === actorId) return fail('cannot_approve_own_notice', 403);
    // The amount approved is the amount on the notice: an approval cannot allocate more than was verified.
    if (amountTzs != null && Number(amountTzs) !== n(notice.amountTzs)) return fail('amount_differs_from_notice', 409);
    return null;
  }
  /**
   * adminPaymentService → writeDecision for a PARTNER_BILLING request. ONE transaction: the payment request,
   * the notice, the allocation, the invoice, the account credit, the events and the audit row. Activation
   * runs inside it in a savepoint (settleSafely).
   * → the updated PaymentRequest row | null (someone else decided first) | { error, status }
   */
  async function writePaymentDecision(request, patch, guard = {}, meta = {}) {
    const actor = meta.actorId || patch.decidedBy;
    try {
      return await db.transaction(async (trx) => {
        const [updated] = await trx('PaymentRequest').where({ id: request.id, status: request.status, ...guard }).update(patch).returning('*');
        if (!updated) return null;
        const notice = await trx('PartnerPaymentNotice').where({ id: request.partnerNoticeId }).forUpdate().first();
        if (!notice) refuse('not_found', 404);
        const at = now();
        if (patch.status === 'rejected') {
          if (!['submitted', 'verified'].includes(notice.status)) refuse('already_decided', 409);
          await trx('PartnerPaymentNotice').where({ id: notice.id }).update({ status: 'rejected', decidedBy: actor, decidedAt: at, rejectionReason: str(patch.note) || 'rejected', updatedAt: at });
          await event(trx, { kind: 'payment_notice_rejected', billingAccountId: notice.billingAccountId, refType: 'payment_notice', refId: notice.id, actor, data: { reason: str(patch.note) } });
          await audit(trx, { actor, action: 'partner_payment_notice_rejected', target: notice.id, before: { status: notice.status }, after: { status: 'rejected' }, reason: str(patch.note) });
          await notify(trx, { billingAccountId: notice.billingAccountId, template: 'payment_rejected', key: notice.id, payload: { noticeId: notice.id } });
          return updated;
        }
        if (patch.status !== 'approved') refuse('use_partner_billing', 409);
        if (notice.status !== 'verified') refuse('verification_required', 409);
        if (notice.verifiedBy === actor) refuse('cannot_approve_own_verification', 403);
        if (notice.submittedBy === actor) refuse('cannot_approve_own_notice', 403);
        await allocateNotice(trx, notice, actor, at);
        return updated;
      });
    } catch (err) {
      if (err instanceof Refusal) return err.out;
      if (err?.code === '23505' && err.constraint === 'paymentrequest_cross_product_reference') return { error: 'reference_used_by_another_payment', status: 409 };
      throw err;
    }
  }
  /**
   * The money of one notice that is being approved now, on the P4 rules: allocation (exact / partial / overpayment / not
   * payable → non-cash credit), invoice, events, audit, activation in a savepoint. Shared by the two-person decision above and
   * by P5c provider payments (an AzamPay transaction verified by its signed callback). Caller holds the transaction; the
   * notice is marked approved here. → { parts, invoiceStatus, activation }
   */
  async function allocateNotice(trx, notice, actor, at = now()) {
    const already = await trx('PartnerPaymentAllocation').where({ noticeId: notice.id }).first();
    if (already) refuse('already_allocated', 409);
    const invoice = await trx('PartnerInvoice').where({ id: notice.invoiceId }).forUpdate().first();
    const amount = n(notice.amountTzs);
    const parts = allocatePayment(amount, { ...invoice, totalTzs: n(invoice.totalTzs), paidTzs: n(invoice.paidTzs), creditedTzs: n(invoice.creditedTzs) });
    if (parts.reduce((s, p) => s + p.amountTzs, 0) !== amount) throw new Error('allocation does not add up to the payment');
    let settled = invoice;
    for (const p of parts) {
      if (p.amountTzs <= 0) continue;
      await trx('PartnerPaymentAllocation').insert({ id: uid('ppa'), noticeId: notice.id, billingAccountId: notice.billingAccountId, target: p.target, invoiceId: p.target === 'invoice' ? invoice.id : null, amountTzs: p.amountTzs, reason: p.reason, createdBy: actor, createdAt: at });
      if (p.target === 'invoice') {
        const next = { ...invoice, paidTzs: n(invoice.paidTzs) + p.amountTzs };
        [settled] = await trx('PartnerInvoice').where({ id: invoice.id }).update({ paidTzs: next.paidTzs, status: settledStatus(next), updatedAt: at }).returning('*');
      } else {
        await trx('PartnerCreditEntry').insert({ id: uid('pce'), billingAccountId: notice.billingAccountId, amountTzs: p.amountTzs, sourceType: 'overpayment', sourceId: notice.id, invoiceId: invoice.id, note: p.reason, createdBy: actor, createdAt: at });
        if (p.reason !== 'overpayment') {
          await event(trx, { kind: 'payment_needs_review', billingAccountId: notice.billingAccountId, refType: 'payment_notice', refId: notice.id, actor: SYSTEM, data: { reason: p.reason, amountTzs: p.amountTzs, invoiceId: invoice.id } });
        }
      }
    }
    await trx('PartnerPaymentNotice').where({ id: notice.id }).update({ status: 'approved', decidedBy: actor, decidedAt: at, updatedAt: at });
    await event(trx, { kind: 'payment_notice_approved', billingAccountId: notice.billingAccountId, refType: 'payment_notice', refId: notice.id, actor, data: { amountTzs: amount, allocation: parts, invoiceStatus: settled.status } });
    await audit(trx, { actor, action: 'partner_payment_notice_approved', target: notice.id, before: { status: 'verified', invoiceStatus: invoice.status }, after: { status: 'approved', invoiceStatus: settled.status, allocation: parts } });
    let activation = 'not_applicable';
    if (settled.status === 'paid' && invoice.status !== 'paid') activation = (await settleSafely(trx, settled, actor, notice.id)).activation;
    else await trx('PartnerPaymentNotice').where({ id: notice.id }).update({ activationStatus: 'not_applicable' });
    return { parts, invoiceStatus: settled.status, activation };
  }
  /** P5c gate (R-13): an approved member, shop or event payment already holds this provider transaction (letters+digits key). */
  async function providerTransactionTaken(q, key) {
    if (!key) return false;
    return Boolean(await q('PaymentRequest').where({ status: 'approved' }).whereNull('partnerNoticeId').whereNotNull('reference')
      .whereRaw(`reference NOT LIKE 'ADMIN\\_%'`).whereRaw(`regexp_replace(upper(reference), '[^A-Z0-9]', '', 'g') = ?`, [key]).first('id'));
  }

  // ── Financial requests (maker-checker) ───────────────────────────────────
  const amountOf = (p, field = 'amountTzs') => { const a = tzs(p[field], { min: 1 }); if (a == null) refuse('invalid_field', 400, { field }); return a; };
  /**
   * Issue one credit note against an issued invoice (P4; reused by P5a usage corrections). `reduce_balance` lowers what is
   * owed and is never spendable; `account_credit` is non-cash credit and only up to what was paid. The checks of the
   * credit_note request run on the locked invoice row; the tax part is in proportion, by the invoice's own rounding.
   */
  async function issueCreditNote(trx, { invoiceId, amountTzs, disposition, reason, requestId, requestedBy, approver }) {
    const i = await trx('PartnerInvoice').where({ id: invoiceId }).forUpdate().first();
    if (!i) refuse('invoice_not_found', 404);
    if (!['issued', 'partially_paid', 'paid'].includes(i.status)) refuse('invoice_not_creditable', 409, { invoiceStatus: i.status });
    if (!['reduce_balance', 'account_credit'].includes(disposition) || !(Number.isInteger(amountTzs) && amountTzs > 0)) refuse('invalid_field', 400, { field: 'amountTzs' });
    const noted = n((await trx('PartnerCreditNote').where({ invoiceId: i.id }).sum({ t: 'totalTzs' }).first())?.t);
    if (noted + amountTzs > n(i.totalTzs)) refuse('exceeds_invoice_total', 409, { alreadyCreditedTzs: noted, totalTzs: n(i.totalTzs) });
    if (disposition === 'reduce_balance' && amountTzs > invoiceBalance(i)) refuse('exceeds_balance', 409, { balanceTzs: invoiceBalance(i) });
    if (disposition === 'account_credit') {
      const credited = n((await trx('PartnerCreditNote').where({ invoiceId: i.id, disposition: 'account_credit' }).sum({ t: 'totalTzs' }).first())?.t);
      if (credited + amountTzs > n(i.paidTzs)) refuse('exceeds_amount_paid', 409, { paidTzs: n(i.paidTzs), alreadyCreditedTzs: credited });
    }
    // Re-review N3/R3/R4: a charge that recovers a reversed payment (it closed the obligation) stays backed: by what is
    // still owed on this invoice or by money paid on it and not credited back. Checked here, under the invoice lock, so
    // every path (financial requests and usage corrections) is covered and simultaneous approvals cannot both pass. Only
    // the recovery share is protected: other corrections on the same invoice stay possible.
    const recoveryGross = await recoveryGrossOn(trx, i.id);
    if (recoveryGross > 0) {
      const creditedBack = n((await trx('PartnerCreditNote').where({ invoiceId: i.id, disposition: 'account_credit' }).sum({ t: 'totalTzs' }).first())?.t);
      const backing = invoiceBalance(i) + Math.max(0, n(i.paidTzs) - creditedBack);
      if (backing - amountTzs < recoveryGross) refuse('charge_recovers_reversal', 409, { recoveryTzs: recoveryGross, maxCreditTzs: Math.max(0, backing - recoveryGross) });
    }
    const at = now();
    const taxTzs = n(i.totalTzs) ? Number(divRound(BigInt(amountTzs) * BigInt(n(i.taxTzs)), BigInt(n(i.totalTzs)), i.taxSnapshot?.rounding || 'half_up')) : 0;
    const id = uid('pcn');
    const number = await nextNumber(trx, invoiceSeries(at, 'CN'));
    await trx('PartnerCreditNote').insert({ id, number, invoiceId: i.id, billingAccountId: i.billingAccountId, netTzs: amountTzs - taxTzs, taxTzs, totalTzs: amountTzs, disposition, reason, requestId, requestedBy, approvedBy: approver, isTest: true, issuedAt: at });
    if (disposition === 'reduce_balance') {
      const next = { ...i, creditedTzs: n(i.creditedTzs) + amountTzs };
      const [updated] = await trx('PartnerInvoice').where({ id: i.id }).update({ creditedTzs: next.creditedTzs, status: settledStatus(next), updatedAt: at }).returning('*');
      if (updated.status === 'paid' && i.status !== 'paid') await settleSafely(trx, updated, approver, null);
    } else {
      await trx('PartnerCreditEntry').insert({ id: uid('pce'), billingAccountId: i.billingAccountId, amountTzs, sourceType: 'credit_note', sourceId: id, invoiceId: i.id, createdBy: approver, createdAt: at });
    }
    return { refType: 'credit_note', refId: id, number, taxTzs };
  }

  const HANDLERS = {
    billing_policy_publish: {
      async prepare(q, p) {
        const norm = normalisePolicy(p.rules);
        if (norm.error) refuse(norm.error, 400, { field: norm.field });
        const from = when(p.effectiveFrom) ?? now();
        if (from === undefined) refuse('invalid_field', 400, { field: 'effectiveFrom' });
        return { payload: { rules: norm.rules, effectiveFrom: iso(from) }, summary: { title: 'Publish billing policy (TEST)', rules: norm.rules, effectiveFrom: iso(from) } };
      },
      async apply(trx, r, p, approver) {
        const last = await trx('PartnerBillingPolicyVersion').orderBy('version', 'desc').forUpdate().first();
        if (last && !last.effectiveTo) await trx('PartnerBillingPolicyVersion').where({ id: last.id }).update({ effectiveTo: p.effectiveFrom });
        const id = uid('pbp');
        await trx('PartnerBillingPolicyVersion').insert({ id, version: (last?.version || 0) + 1, status: 'approved', rules: json(p.rules), effectiveFrom: p.effectiveFrom, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, isTest: true });
        return { refType: 'billing_policy', refId: id, version: (last?.version || 0) + 1 };
      },
    },
    tax_policy_publish: {
      async prepare(q, p) {
        const jurisdiction = str(p.jurisdiction, 40);
        if (!jurisdiction || !/^[A-Z]{2}(-[A-Z0-9]{2,12})?$/.test(jurisdiction)) refuse('invalid_field', 400, { field: 'jurisdiction' });
        if (!TAX_TREATMENTS.includes(p.treatment)) refuse('invalid_field', 400, { field: 'treatment', allowed: TAX_TREATMENTS });
        const rateBps = p.treatment === 'standard' ? p.rateBps : 0;
        if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10000 || (p.treatment === 'standard' && rateBps === 0)) refuse('invalid_field', 400, { field: 'rateBps' });
        if (!TAX_ROUNDINGS.includes(p.rounding ?? 'half_up')) refuse('invalid_field', 400, { field: 'rounding' });
        if (!['line', 'invoice'].includes(p.level ?? 'line')) refuse('invalid_field', 400, { field: 'level' });
        const from = when(p.effectiveFrom) ?? now();
        if (from === undefined) refuse('invalid_field', 400, { field: 'effectiveFrom' });
        const reg = isObject(p.registration) ? { legalName: str(p.registration.legalName), taxId: str(p.registration.taxId, 40), vatNumber: str(p.registration.vatNumber, 40) } : null;
        const payload = { jurisdiction, treatment: p.treatment, rateBps, pricesIncludeTax: p.pricesIncludeTax === true, level: p.level ?? 'line', rounding: p.rounding ?? 'half_up', registration: reg, fiscalReceiptRequired: p.fiscalReceiptRequired === true, effectiveFrom: iso(from) };
        return { payload, summary: { title: `Publish TEST tax configuration for ${jurisdiction}`, ...payload } };
      },
      async apply(trx, r, p, approver) {
        const last = await trx('PartnerTaxPolicyVersion').where({ jurisdiction: p.jurisdiction }).orderBy('version', 'desc').forUpdate().first();
        if (last && !last.effectiveTo) await trx('PartnerTaxPolicyVersion').where({ id: last.id }).update({ effectiveTo: p.effectiveFrom });
        const id = uid('ptx');
        await trx('PartnerTaxPolicyVersion').insert({
          id, jurisdiction: p.jurisdiction, version: (last?.version || 0) + 1, status: 'approved', treatment: p.treatment, rateBps: p.rateBps, pricesIncludeTax: p.pricesIncludeTax,
          level: p.level, rounding: p.rounding, registration: json(p.registration), fiscalReceiptRequired: p.fiscalReceiptRequired, effectiveFrom: p.effectiveFrom,
          requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, isTest: true,
        });
        return { refType: 'tax_policy', refId: id };
      },
    },
    plan_price_set: {
      async prepare(q, p) {
        const vp = typeof p.planVersionId === 'string' ? await versionWithPlan(p.planVersionId, q) : null;
        if (!vp) refuse('plan_version_not_found', 404);
        // The Basic / Growth / Pro proposals are simulation drafts: they are never priced for sale.
        if ((vp.plan.purpose ?? 'operational') !== 'operational') refuse('simulation_plan', 409);
        if (vp.version.status !== 'approved') refuse('plan_version_not_approved', 409);
        if (!BILLING_PERIODS.includes(p.billingPeriod)) refuse('invalid_field', 400, { field: 'billingPeriod', allowed: BILLING_PERIODS });
        const price = tzs(p.priceTzs);
        if (price == null) refuse('invalid_field', 400, { field: 'priceTzs' });
        const from = when(p.effectiveFrom) ?? now();
        if (from === undefined) refuse('invalid_field', 400, { field: 'effectiveFrom' });
        const current = await priceFor(p.planVersionId, p.billingPeriod, now(), q);
        return { payload: { planVersionId: p.planVersionId, billingPeriod: p.billingPeriod, priceTzs: price, effectiveFrom: iso(from) },
          summary: { title: `TEST price: ${vp.plan.name} v${vp.version.version}, ${p.billingPeriod}`, before: current ? { priceTzs: n(current.priceTzs) } : null, after: { priceTzs: price }, effectiveFrom: iso(from) } };
      },
      async apply(trx, r, p, approver) {
        await trx('PartnerPlanPrice').where({ planVersionId: p.planVersionId, billingPeriod: p.billingPeriod }).whereNull('effectiveTo').update({ effectiveTo: p.effectiveFrom });
        const id = uid('ppp');
        await trx('PartnerPlanPrice').insert({ id, planVersionId: p.planVersionId, billingPeriod: p.billingPeriod, priceTzs: p.priceTzs, currency: 'TZS', effectiveFrom: p.effectiveFrom, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, isTest: true });
        return { refType: 'plan_price', refId: id };
      },
    },
    one_time_charge: {
      // P7.0 final integration §2: a new charge is a new commitment; full billing authority for a gym owner.
      commitment: (q, prepared) => accountSubject(q, prepared.billingAccountId),
      async prepare(q, p) {
        const description = str(p.description, 200);
        if (!description) refuse('invalid_field', 400, { field: 'description' });
        const unit = amountOf(p, 'unitPriceTzs');
        const quantity = p.quantity ?? 1;
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000 || unit * quantity > MAX_AMOUNT_TZS) refuse('invalid_field', 400, { field: 'quantity' });
        const account = await findAccount(q, p);
        return { billingAccountId: account.id, payload: { billingAccountId: account.id, description, unitPriceTzs: unit, quantity, serviceRef: str(p.serviceRef, 120) }, summary: { title: 'One-time charge (TEST)', description, unitPriceTzs: unit, quantity } };
      },
      async apply(trx, r, p, approver) {
        const account = await accountFrom(trx, p, approver);
        const { charge } = await createCharge(trx, { account, sourceType: 'one_time', sourceKey: `one_time:${r.id}`, description: p.description, quantity: p.quantity, unitPriceTzs: p.unitPriceTzs, actor: r.requestedBy, requestId: r.id });
        return { refType: 'charge', refId: charge.id, chargeStatus: charge.status, statusReason: charge.statusReason ?? null };
      },
    },
    debit_adjustment: {
      // Re-review M-1: a new debit is a new commitment, like a one-time charge. Restoring what a reversed payment left owed
      // (named by reversalNoticeId) is an existing obligation and is not refused, up to what that reversal left owed less
      // the debits already raised for it; anything beyond that needs the owner's authority.
      commitment: async (q, prepared) => {
        const p = prepared.payload;
        if (p.reversalNoticeId) {
          // Locked so two approvals at the same moment cannot both fit under the cap (re-review M-1 race).
          const rc = await q('PartnerReversalReconciliation').where({ noticeId: p.reversalNoticeId, billingAccountId: prepared.billingAccountId }).forUpdate().first('consumedCreditTzs', 'creditNoteHoldTzs', 'creditNoteConsumedTzs');
          const owed = n(rc?.consumedCreditTzs) + n(rc?.creditNoteHoldTzs) + n(rc?.creditNoteConsumedTzs);
          const raised = await q('PartnerFinancialAdjustment as fa').join('PartnerCharge as c', 'c.id', 'fa.chargeId')
            .where({ 'fa.noticeId': p.reversalNoticeId, 'fa.kind': 'debit_adjustment', 'fa.status': 'applied' }).whereNotIn('c.status', ['cancelled', 'void'])
            .sum({ s: 'fa.amountTzs' }).first();
          if (n(p.amountTzs) <= owed - n(raised?.s)) return null;
        }
        return accountSubject(q, prepared.billingAccountId);
      },
      async prepare(q, p) {
        const description = str(p.description, 200);
        if (!description) refuse('invalid_field', 400, { field: 'description' });
        const amount = amountOf(p);
        const account = await findAccount(q, p);
        const payload = { billingAccountId: account.id, description, amountTzs: amount };
        // P5c gate (review F2): a debit adjustment raised for what a reversal left owed names that reversed payment, so the
        // obligation can only be settled by the adjustment (and payment) made for it.
        if (p.reversalNoticeId != null) {
          const rc = await q('PartnerReversalReconciliation').where({ noticeId: String(p.reversalNoticeId), billingAccountId: account.id, status: 'open' }).first('noticeId');
          if (!rc) refuse('invalid_field', 400, { field: 'reversalNoticeId' });
          payload.reversalNoticeId = rc.noticeId;
        }
        return { billingAccountId: account.id, payload, summary: { title: 'Debit adjustment (TEST)', description, amountTzs: amount, ...(payload.reversalNoticeId ? { reversalNoticeId: payload.reversalNoticeId } : {}) } };
      },
      async apply(trx, r, p, approver) {
        const account = await accountFrom(trx, p, approver);
        const { charge } = await createCharge(trx, { account, sourceType: 'adjustment', sourceKey: `adjustment:${r.id}`, description: p.description, quantity: 1, unitPriceTzs: p.amountTzs, actor: r.requestedBy, requestId: r.id });
        const id = uid('pfa');
        await trx('PartnerFinancialAdjustment').insert({ id, billingAccountId: account.id, kind: 'debit_adjustment', amountTzs: p.amountTzs, reason: r.reason, status: 'applied', chargeId: charge.id, noticeId: p.reversalNoticeId ?? null, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, isTest: true });
        return { refType: 'adjustment', refId: id, chargeId: charge.id, chargeStatus: charge.status };
      },
    },
    charge_release: {
      async prepare(q, p) {
        const c = await q('PartnerCharge').where({ id: String(p.chargeId || '') }).first();
        if (!c) refuse('charge_not_found', 404);
        if (c.status !== 'held') refuse('charge_not_held', 409, { chargeStatus: c.status });
        return { billingAccountId: c.billingAccountId, payload: { chargeId: c.id }, summary: { title: 'Release a held charge', grossTzs: n(c.grossTzs), heldFor: c.statusReason, weighed: c.commercialSource?.weighed ?? [] } };
      },
      async apply(trx, r, p) {
        const [c] = await trx('PartnerCharge').where({ id: p.chargeId, status: 'held' }).update({ status: 'pending', statusReason: 'released', updatedAt: now() }).returning('*');
        if (!c) refuse('charge_not_held', 409);
        return { refType: 'charge', refId: c.id };
      },
    },
    charge_cancel: {
      async prepare(q, p) {
        const c = await q('PartnerCharge').where({ id: String(p.chargeId || '') }).first();
        if (!c) refuse('charge_not_found', 404);
        if (!['pending', 'held'].includes(c.status)) refuse('charge_not_cancellable', 409, { chargeStatus: c.status });
        return { billingAccountId: c.billingAccountId, payload: { chargeId: c.id }, summary: { title: 'Cancel a charge before it is invoiced', grossTzs: n(c.grossTzs), description: c.description } };
      },
      async apply(trx, r, p) {
        const [c] = await trx('PartnerCharge').where({ id: p.chargeId }).whereIn('status', ['pending', 'held']).update({ status: 'cancelled', statusReason: 'cancelled_by_request', updatedAt: now() }).returning('*');
        if (!c) refuse('charge_not_cancellable', 409);
        // Re-review N3: checked after the row lock, so a reconciliation approved at the same moment is seen.
        const closed = await recoveryCharge(trx, { chargeId: c.id });
        if (closed) refuse('charge_recovers_reversal', 409, { noticeId: closed.noticeId });
        if (c.subscriptionId) await trx('PartnerSubscription').where({ id: c.subscriptionId, status: 'payment_pending' }).update({ status: 'cancelled', cancelledAt: now(), endReason: 'charge_cancelled', updatedAt: now() });
        if (c.addOnInstanceId && addOns()) await addOns().onChargeCancelled(trx, c, 'charge_cancelled', r.requestedBy);
        return { refType: 'charge', refId: c.id };
      },
    },
    invoice_void: {
      async prepare(q, p) {
        const i = await q('PartnerInvoice').where({ id: String(p.invoiceId || '') }).first();
        if (!i) refuse('invoice_not_found', 404);
        if (!['issued', 'partially_paid', 'paid'].includes(i.status)) refuse('invoice_not_voidable', 409, { invoiceStatus: i.status });
        // Money already settled against it is not erased by a void: correct it with a credit note.
        if (n(i.paidTzs) > 0 || n(i.creditedTzs) > 0) refuse('invoice_has_payments', 409, { paidTzs: n(i.paidTzs), creditedTzs: n(i.creditedTzs) });
        return { billingAccountId: i.billingAccountId, payload: { invoiceId: i.id }, summary: { title: `Void invoice ${i.number}`, number: i.number, totalTzs: n(i.totalTzs) } };
      },
      async apply(trx, r, p, approver) {
        const i = await trx('PartnerInvoice').where({ id: p.invoiceId }).forUpdate().first();
        if (i.status !== 'issued' || n(i.paidTzs) > 0 || n(i.creditedTzs) > 0) refuse(i.status === 'void' ? 'invoice_not_voidable' : 'invoice_has_payments', 409);
        const at = now();
        await trx('PartnerInvoice').where({ id: i.id }).update({ status: 'void', voidedAt: at, voidReason: r.reason, updatedAt: at });
        const charges = await trx('PartnerCharge').where({ invoiceId: i.id }).forUpdate();
        const closed = await recoveryCharge(trx, { invoiceId: i.id });
        if (closed) refuse('charge_recovers_reversal', 409, { noticeId: closed.noticeId });
        for (const c of charges) {
          await trx('PartnerCharge').where({ id: c.id }).update({ status: 'cancelled', statusReason: 'invoice_void', updatedAt: at });
          if (c.subscriptionId) await trx('PartnerSubscription').where({ id: c.subscriptionId, status: 'payment_pending' }).update({ status: 'cancelled', cancelledAt: at, endReason: 'invoice_void', updatedAt: at });
          if (c.addOnInstanceId && addOns()) await addOns().onChargeCancelled(trx, c, 'invoice_void', approver);
        }
        return { refType: 'invoice', refId: i.id, number: i.number, approver };
      },
    },
    credit_note: {
      async prepare(q, p) {
        const i = await q('PartnerInvoice').where({ id: String(p.invoiceId || '') }).first();
        if (!i) refuse('invoice_not_found', 404);
        if (!['issued', 'partially_paid', 'paid'].includes(i.status)) refuse('invoice_not_creditable', 409, { invoiceStatus: i.status });
        const amount = amountOf(p);
        if (!['reduce_balance', 'account_credit'].includes(p.disposition)) refuse('invalid_field', 400, { field: 'disposition' });
        const noted = n((await q('PartnerCreditNote').where({ invoiceId: i.id }).sum({ t: 'totalTzs' }).first())?.t);
        if (noted + amount > n(i.totalTzs)) refuse('exceeds_invoice_total', 409, { alreadyCreditedTzs: noted, totalTzs: n(i.totalTzs) });
        if (p.disposition === 'reduce_balance' && amount > invoiceBalance(i)) refuse('exceeds_balance', 409, { balanceTzs: invoiceBalance(i) });
        if (p.disposition === 'account_credit' && amount > n(i.paidTzs)) refuse('exceeds_amount_paid', 409, { paidTzs: n(i.paidTzs) });
        return { billingAccountId: i.billingAccountId, payload: { invoiceId: i.id, amountTzs: amount, disposition: p.disposition }, summary: { title: `Credit note against ${i.number}`, number: i.number, amountTzs: amount, disposition: p.disposition, balanceTzs: invoiceBalance(i) } };
      },
      async apply(trx, r, p, approver) {
        await HANDLERS.credit_note.prepare(trx, p); // the same checks, against the locked row (locked in issueCreditNote)
        return issueCreditNote(trx, { invoiceId: p.invoiceId, amountTzs: p.amountTzs, disposition: p.disposition, reason: r.reason, requestId: r.id, requestedBy: r.requestedBy, approver });
      },
    },
    account_credit: creditHandler('account_credit', 'Account credit (TEST)'),
    duplicate_payment_credit: creditHandler('duplicate_payment_credit', 'Credit for a duplicate payment (TEST)', async (q, p) => {
      const notice = await q('PartnerPaymentNotice').where({ id: String(p.noticeId || '') }).first();
      if (!notice) refuse('notice_not_found', 404);
      if (amountOf(p) > n(notice.amountTzs)) refuse('exceeds_notice_amount', 409, { noticeAmountTzs: n(notice.amountTzs) });
      return { billingAccountId: notice.billingAccountId, extra: { noticeId: notice.id } };
    }),
    unused_prepaid_credit: creditHandler('unused_prepaid_credit', 'Credit for unused prepaid time (TEST)', async (q, p) => {
      const sub = await q('PartnerSubscription').where({ id: String(p.subscriptionId || '') }).first();
      if (!sub) refuse('subscription_not_found', 404);
      const paid = n((await q('PartnerCharge').where({ subscriptionId: sub.id }).whereNotNull('appliedAt').sum({ t: 'grossTzs' }).first())?.t);
      const given = n((await q('PartnerFinancialAdjustment').where({ kind: 'unused_prepaid_credit' }).whereIn('requestId', q('PartnerFinancialRequest').where({ kind: 'unused_prepaid_credit', status: 'approved' }).whereRaw(`payload->>'subscriptionId' = ?`, [sub.id]).select('id')).sum({ t: 'amountTzs' }).first())?.t);
      // Never more than was paid for that subscription, less what has already been credited for it.
      if (amountOf(p) > paid - given) refuse('exceeds_amount_paid', 409, { paidTzs: paid, alreadyCreditedTzs: given });
      return { billingAccountId: sub.billingAccountId, extra: { subscriptionId: sub.id } };
    }),
    // P4c slice 0 (BL-38): close a "paid, not applied" case. Finance asks, a second finance person approves. Never a refund.
    // P5c gate (review R-10): a partner's tax jurisdiction changes by two people, with a reason and an effective date that
    // is not in the past. Issued invoices are never re-priced (their tax snapshot is fixed); drafts are priced when issued.
    tax_jurisdiction_change: {
      async prepare(q, p) {
        const account = await findAccount(q, p);
        const j = p.jurisdiction == null ? null : str(p.jurisdiction, 40);
        if (j && !(await q('PartnerTaxPolicyVersion').where({ jurisdiction: j }).first())) refuse('tax_configuration_missing', 409, { jurisdiction: j });
        // Review F4: no date means "when approved" (taken at approval). A given date must still be ahead when approved:
        // a change dated before its approval would re-price what was invoiced in between, so it is refused (file it again).
        const onApproval = p.effectiveFrom == null;
        const effectiveFrom = onApproval ? now() : when(p.effectiveFrom);
        if (!effectiveFrom) refuse('invalid_field', 400, { field: 'effectiveFrom' });
        if (!onApproval && +effectiveFrom < +now() - 5 * 60_000) refuse('effective_date_in_past', 409);
        const before = await jurisdictionAt(account, effectiveFrom, q);
        if ((before ?? null) === j) refuse('no_change', 409, { jurisdiction: j });
        if (await q('PartnerTaxJurisdictionAssignment').where({ billingAccountId: account.id }).where('effectiveFrom', '>', now()).first('id')) refuse('change_already_scheduled', 409);
        const drafts = Number((await q('PartnerInvoice').where({ billingAccountId: account.id, status: 'draft' }).count({ c: '*' }).first()).c);
        return {
          billingAccountId: account.id, payload: { billingAccountId: account.id, jurisdiction: j, effectiveFrom: onApproval ? null : iso(effectiveFrom) },
          summary: { title: 'Change the tax jurisdiction (TEST)', from: before ?? null, to: j, effectiveFrom: onApproval ? 'on_approval' : iso(effectiveFrom), draftInvoices: drafts,
            warnings: [{ code: 'issued_invoices_not_recalculated' }, { code: 'tax_policy_subject_to_accountant_and_counsel' }] },
        };
      },
      async apply(trx, r, p, approver) {
        const account = await trx('PartnerBillingAccount').where({ id: p.billingAccountId }).forUpdate().first();
        const at = now();
        const from = p.effectiveFrom == null ? at : new Date(p.effectiveFrom);
        // Review F5: re-checked under the account lock, so two approvals at once cannot both schedule a change.
        if (await trx('PartnerTaxJurisdictionAssignment').where({ billingAccountId: account.id }).where('effectiveFrom', '>', at).first('id')) refuse('change_already_scheduled', 409);
        const previous = await jurisdictionAt(account, from, trx);
        const id = uid('pta');
        await trx('PartnerTaxJurisdictionAssignment').insert({ id, billingAccountId: account.id, jurisdiction: p.jurisdiction, previousJurisdiction: previous ?? null, effectiveFrom: from, source: 'approved', reason: r.reason, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, isTest: true });
        if (+from <= +at) await trx('PartnerBillingAccount').where({ id: account.id }).update({ taxJurisdiction: p.jurisdiction, updatedAt: at });
        await event(trx, { kind: 'tax_jurisdiction_changed', billingAccountId: account.id, refType: 'billing_account', refId: account.id, actor: approver, data: { before: previous ?? null, after: p.jurisdiction, effectiveFrom: iso(from), requestedBy: r.requestedBy } });
        await audit(trx, { actor: approver, action: 'partner_tax_jurisdiction_changed', target: account.id, before: { taxJurisdiction: previous ?? null }, after: { taxJurisdiction: p.jurisdiction, effectiveFrom: iso(from) }, reason: r.reason });
        return { refType: 'tax_jurisdiction_assignment', refId: id, effectiveFrom: iso(from) };
      },
    },
    // P5c gate (review R-02): two people close what a reversal left owed. Nothing is charged, refunded or removed here:
    // 'debit_adjustment' and 'repaid' point at an approved record that already covers the amount; 'written_off' records
    // the decision. Held credit-note credit is released (kept by the partner) once the obligation is closed.
    reversal_reconcile: {
      async prepare(q, p) {
        const c = await q('PartnerReversalReconciliation').where({ noticeId: String(p.noticeId || '') }).first();
        if (!c) refuse('not_found', 404);
        if (c.status !== 'open') refuse('already_resolved', 409, { resolution: c.resolution });
        if (!REVERSAL_RESOLUTIONS.includes(p.resolution)) refuse('invalid_field', 400, { field: 'resolution', allowed: REVERSAL_RESOLUTIONS });
        const owedTzs = n(c.consumedCreditTzs) + n(c.creditNoteConsumedTzs);
        // Re-review N2: what a record must cover is everything the reversal left unbacked: credit already used AND
        // credit-note credit still held (closing releases the hold, so the hold must be paid for too).
        const requiredTzs = owedTzs + n(c.creditNoteHoldTzs);
        const payload = { noticeId: c.noticeId, resolution: p.resolution };
        if (p.resolution !== 'written_off') {
          const ref = str(p.resolutionRef, 80);
          if (!ref) refuse('invalid_field', 400, { field: 'resolutionRef' });
          // Review F2: the record must belong to THIS obligation. A debit adjustment counts only if it was raised for it (it
          // names the reversed notice: payload reversalNoticeId). 'repaid' counts only a payment approved after the reversal
          // on the reversed invoice itself, or on the invoice that carries such a debit adjustment; only what it paid to that
          // invoice counts. A payment of an unrelated invoice never closes the obligation.
          let covered = null; let needTzs = requiredTzs;
          if (p.resolution === 'debit_adjustment') {
            // Re-review N3: the adjustment counts by the charge it actually created, which must still be receivable (not
            // waived, discounted below what is owed, or cancelled). The charge row is locked; charge_cancel and
            // invoice_void re-check under the same lock and refuse a charge that closed an obligation.
            const pre = await q('PartnerFinancialAdjustment as f').join('PartnerCharge as ch', 'ch.id', 'f.chargeId').where({ 'f.id': ref }).first('ch.invoiceId');
            const preInv = pre?.invoiceId ? await q('PartnerInvoice').where({ id: pre.invoiceId }).forUpdate().first() : null; // re-review R3
            const adj = await q('PartnerFinancialAdjustment as f').join('PartnerCharge as ch', 'ch.id', 'f.chargeId')
              .where({ 'f.id': ref, 'f.billingAccountId': c.billingAccountId, 'f.kind': 'debit_adjustment', 'f.status': 'applied', 'f.noticeId': c.noticeId })
              .forUpdate().first('ch.status as chargeStatus', 'ch.grossTzs as grossTzs');
            if (adj && !['pending', 'invoiced'].includes(adj.chargeStatus)) refuse('resolution_charge_not_receivable', 409, { chargeStatus: adj.chargeStatus });
            // Re-review T1: a credit note issued on the charge's invoice BEFORE this approval may already have taken away what
            // backs the charge. Same test as issueCreditNote, under the same invoice lock: what is still owed on the invoice,
            // plus money paid on it and not credited back, minus recovery charges already protected there, must cover it.
            if (adj && preInv) {
              const creditedBack = n((await q('PartnerCreditNote').where({ invoiceId: preInv.id, disposition: 'account_credit' }).sum({ t: 'totalTzs' }).first())?.t);
              const backing = invoiceBalance(preInv) + Math.max(0, n(preInv.paidTzs) - creditedBack);
              const protectedTzs = await recoveryGrossOn(q, preInv.id);
              if (backing - protectedTzs < n(adj.grossTzs)) refuse('resolution_charge_not_receivable', 409, { chargeStatus: adj.chargeStatus, backedTzs: Math.max(0, backing - protectedTzs), chargeTzs: n(adj.grossTzs) });
            }
            covered = adj ? { amountTzs: adj.grossTzs } : null;
          } else {
            const tied = await q('PartnerFinancialAdjustment as f').join('PartnerCharge as ch', 'ch.id', 'f.chargeId')
              .where({ 'f.billingAccountId': c.billingAccountId, 'f.kind': 'debit_adjustment', 'f.status': 'applied', 'f.noticeId': c.noticeId }).whereNotNull('ch.invoiceId').pluck('ch.invoiceId');
            // Re-review R1: the repayment is locked (shared) so a reversal of it waits for this approval or wins before it;
            // either way the reversal sees the closed obligation and reopens it (reopenRepaid). Notice first: one lock order.
            const paid = await q('PartnerPaymentNotice').where({ id: ref, billingAccountId: c.billingAccountId, status: 'approved' })
              .whereIn('invoiceId', [c.invoiceId, ...tied]).where('decidedAt', '>=', c.createdAt).forShare().first('id', 'invoiceId');
            if (paid) {
              covered = { amountTzs: n((await q('PartnerPaymentAllocation').where({ noticeId: ref, target: 'invoice', invoiceId: paid.invoiceId }).sum({ t: 'amountTzs' }).first())?.t) };
              // Re-review N2: paying the reversed invoice again only re-backs credit-note credit on that invoice. Credit the
              // payment created and the partner already spent was money on top of the invoice: only a payment of the debit
              // adjustment raised for it covers that.
              if (paid.invoiceId === c.invoiceId) {
                if (n(c.consumedCreditTzs) > 0) refuse('used_credit_needs_debit_adjustment', 409, { consumedCreditTzs: n(c.consumedCreditTzs) });
                needTzs = n(c.creditNoteHoldTzs) + n(c.creditNoteConsumedTzs);
              }
            }
          }
          if (!covered) refuse('resolution_ref_not_found', 404, { field: 'resolutionRef' });
          if (n(covered.amountTzs) < needTzs) refuse('resolution_ref_too_small', 409, { owedTzs, requiredTzs: needTzs, coveredTzs: n(covered.amountTzs) });
          // Review F3: checked under a lock on the reference, so two approvals at the same moment cannot both use it.
          await q.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`reversal-ref:${ref}`]);
          if (await q('PartnerReversalReconciliation').where({ resolutionRef: ref }).first('id')) refuse('resolution_ref_already_used', 409);
          payload.resolutionRef = ref;
        }
        return { billingAccountId: c.billingAccountId, payload, summary: { title: 'Close what a reversed payment left owed (TEST)', resolution: p.resolution, owedTzs, requiredTzs, heldCreditTzs: n(c.creditNoteHoldTzs), noticeId: c.noticeId } };
      },
      async apply(trx, r, p, approver) {
        const c = await trx('PartnerReversalReconciliation').where({ noticeId: p.noticeId }).forUpdate().first();
        if (!c || c.status !== 'open') refuse('already_resolved', 409);
        const at = now();
        await trx('PartnerReversalReconciliation').where({ id: c.id }).update({ status: 'resolved', resolution: p.resolution, resolutionRef: p.resolutionRef ?? null, resolutionRequestId: r.id, resolvedBy: approver, resolvedAt: at });
        await event(trx, { kind: 'reversal_obligation_resolved', billingAccountId: c.billingAccountId, refType: 'payment_notice', refId: c.noticeId, actor: approver, data: { resolution: p.resolution, resolutionRef: p.resolutionRef ?? null, releasedHoldTzs: n(c.creditNoteHoldTzs) } });
        return { refType: 'reversal_reconciliation', refId: c.id, releasedHoldTzs: n(c.creditNoteHoldTzs) };
      },
    },
    unapplied_resolve: {
      async prepare(q, p) {
        const c = await q('PartnerUnappliedCase').where({ noticeId: String(p.noticeId || '') }).first();
        if (!c) refuse('not_found', 404);
        if (c.status !== 'open') refuse('already_resolved', 409, { resolution: c.resolution });
        await paymentStillApproved(q, c.noticeId);
        if (!UNAPPLIED_RESOLUTIONS.includes(p.resolution)) refuse('invalid_field', 400, { field: 'resolution', allowed: UNAPPLIED_RESOLUTIONS });
        const payload = { noticeId: c.noticeId, resolution: p.resolution };
        const summary = { title: 'Resolve a payment whose benefits were not applied (TEST)', resolution: p.resolution, paidTzs: n(c.paidTzs), reason: c.reason, invoiceId: c.invoiceId };
        if (p.resolution === 'retry_activation') {
          // Only offered when it would work now: checked without writing anything.
          const invoice = await q('PartnerInvoice').where({ id: c.invoiceId }).first();
          const check = await dryRunActivation(q, invoice);
          if (!check.wouldApply) refuse('still_not_applicable', 409, { reason: check.reason });
        } else if (p.resolution === 'alternative_fulfilment') {
          const ref = str(p.reference, 300);
          if (!ref || ref.length < 5) refuse('invalid_field', 400, { field: 'reference', hint: 'Say what was given instead (for example the approved grant request).' });
          payload.reference = ref;
          summary.reference = ref;
        } else {
          const amount = p.amountTzs == null ? n(c.paidTzs) : tzs(p.amountTzs);
          if (amount == null || amount <= 0) refuse('invalid_field', 400, { field: 'amountTzs' });
          if (amount > n(c.paidTzs)) refuse('exceeds_amount_paid', 409, { paidTzs: n(c.paidTzs) });
          payload.amountTzs = amount;
          summary.amountTzs = amount;
        }
        return { billingAccountId: c.billingAccountId, payload, summary };
      },
      async apply(trx, r, p, approver) {
        // Re-review N4: the payment is locked first (the reversal locks it first too: one lock order) and must still stand.
        await paymentStillApproved(trx, p.noticeId, { lock: true });
        const c = await trx('PartnerUnappliedCase').where({ noticeId: p.noticeId }).forUpdate().first();
        if (!c || c.status !== 'open') refuse('already_resolved', 409);
        let ref = p.reference ?? null;
        if (p.resolution === 'retry_activation') {
          const invoice = await trx('PartnerInvoice').where({ id: c.invoiceId }).forUpdate().first();
          const out = await settleSafely(trx, invoice, approver, c.noticeId, { closeCase: false });
          if (out.activation !== 'done' && out.activation !== 'not_applicable') refuse('still_not_applicable', 409, { reason: out.reason });
          ref = out.activation === 'done' ? 'activation applied' : 'nothing left to apply';
        } else if (p.resolution === 'account_credit') {
          // Unique per notice (sourceType, sourceId): a second credit for the same payment is impossible.
          const entry = await trx('PartnerCreditEntry').insert({ id: uid('pce'), billingAccountId: c.billingAccountId, amountTzs: p.amountTzs, sourceType: 'unapplied_payment', sourceId: c.noticeId, invoiceId: c.invoiceId, note: 'Paid, not applied: account credit by approval', createdBy: approver }).onConflict(['sourceType', 'sourceId']).ignore().returning('id');
          if (!entry.length) refuse('already_credited', 409);
          ref = entry[0].id;
        }
        await closeUnappliedCase(trx, c.noticeId, { resolution: p.resolution, resolutionRef: ref, requestId: r.id, actor: approver });
        return { refType: 'unapplied_case', refId: c.id, resolution: p.resolution };
      },
    },
    refund_request: {
      async prepare(q, p) {
        const account = await findAccount(q, p);
        const amount = amountOf(p);
        const held = await spendableCredit(account.id, q);
        if (amount > held) refuse('insufficient_credit', 409, { creditTzs: held });
        return { billingAccountId: account.id, payload: { billingAccountId: account.id, amountTzs: amount }, summary: { title: 'Refund request (recorded only; nothing is paid out)', amountTzs: amount, creditTzs: held } };
      },
      async apply(trx, r, p, approver) {
        await trx('PartnerBillingAccount').where({ id: p.billingAccountId }).forUpdate().first();
        const held = await spendableCredit(p.billingAccountId, trx);
        if (p.amountTzs > held) refuse('insufficient_credit', 409, { creditTzs: held });
        const id = uid('pfa');
        // Approved, and set aside from the account's credit. P4 never moves money: paying it out is a later, separate step.
        await trx('PartnerFinancialAdjustment').insert({ id, billingAccountId: p.billingAccountId, kind: 'refund_request', amountTzs: p.amountTzs, reason: r.reason, status: 'approved_not_disbursed', requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, isTest: true });
        await trx('PartnerCreditEntry').insert({ id: uid('pce'), billingAccountId: p.billingAccountId, amountTzs: -p.amountTzs, sourceType: 'refund_request', sourceId: id, createdBy: approver });
        return { refType: 'adjustment', refId: id, disbursed: false };
      },
    },
    payment_reversal: {
      async prepare(q, p) {
        const notice = await q('PartnerPaymentNotice').where({ id: String(p.noticeId || '') }).first();
        if (!notice) refuse('notice_not_found', 404);
        if (notice.status !== 'approved') refuse('notice_not_approved', 409, { noticeStatus: notice.status });
        const derived = await derivedCredit(q, notice);
        const warnings = [];
        if (derived.unappliedTzs > 0) warnings.push({ code: 'reverses_unapplied_credit', amountTzs: derived.unappliedTzs });
        if (derived.creditNotesTzs > 0) warnings.push({ code: 'account_credit_from_credit_notes_remains', amountTzs: derived.creditNotesTzs });
        return { billingAccountId: notice.billingAccountId, payload: { noticeId: notice.id }, summary: { title: 'Reverse an approved payment', amountTzs: n(notice.amountTzs), reference: notice.reference, invoiceId: notice.invoiceId, ...(warnings.length ? { warnings } : {}) } };
      },
      async apply(trx, r, p, approver) {
        const notice = await trx('PartnerPaymentNotice').where({ id: p.noticeId }).forUpdate().first();
        if (notice.status !== 'approved') refuse('notice_not_approved', 409);
        await trx('PartnerInvoice').where({ id: notice.invoiceId }).forUpdate().first('id');
        await trx('PartnerBillingAccount').where({ id: notice.billingAccountId }).forUpdate().first('id');
        // Re-review N1: if this payment closed an obligation as 'repaid', that obligation is open again (the repayment is
        // gone). Its held credit stays held only as far as credit is still there; the rest is owed (never a negative balance).
        const reopened = await reopenRepaid(trx, notice, approver);
        const derived = await derivedCredit(trx, notice);
        const at = now();
        const rows = await trx('PartnerPaymentAllocation').where({ noticeId: notice.id });
        const invoice = await trx('PartnerInvoice').where({ id: notice.invoiceId }).forUpdate().first();
        let toInvoice = 0; let toCredit = 0;
        for (const a of rows) { if (a.target === 'invoice') toInvoice += n(a.amountTzs); else toCredit += n(a.amountTzs); }
        if (toInvoice > 0) {
          await trx('PartnerPaymentAllocation').insert({ id: uid('ppa'), noticeId: notice.id, billingAccountId: notice.billingAccountId, target: 'invoice', invoiceId: invoice.id, amountTzs: -toInvoice, reason: 'reversal', createdBy: approver, createdAt: at });
          if (invoice.status !== 'void') {
            const next = { ...invoice, paidTzs: n(invoice.paidTzs) - toInvoice };
            await trx('PartnerInvoice').where({ id: invoice.id }).update({ paidTzs: next.paidTzs, status: settledStatus(next), updatedAt: at });
          }
        }
        if (toCredit > 0) {
          await trx('PartnerPaymentAllocation').insert({ id: uid('ppa'), noticeId: notice.id, billingAccountId: notice.billingAccountId, target: 'account_credit', amountTzs: -toCredit, reason: 'reversal', createdBy: approver, createdAt: at });
        }
        // P5c gate (review R-02): every part of the credit this payment created is accounted for, under the account lock
        // (credit is spent under the same lock). The unused part is reversed now (one compensating entry per payment). The
        // used part is NOT clawed back and NOT left as a negative balance: it becomes an open obligation. Credit-note credit
        // that no longer has paid money behind it is held, not removed. A person resolves the obligation (two people).
        await trx('PartnerBillingAccount').where({ id: notice.billingAccountId }).forUpdate().first('id');
        const paymentCredit = toCredit + derived.unappliedTzs;
        // Re-review R6: reopened holds are not yet counted against what this payment's own unused credit can reverse.
        const reopenedHold = reopened.reduce((t, o) => t + n(o.creditNoteHoldTzs), 0);
        let available = Math.max(0, (await creditBalance(notice.billingAccountId, trx)) - (await heldCredit(notice.billingAccountId, trx)) + reopenedHold);
        const reversedCredit = Math.min(paymentCredit, available);
        available -= reversedCredit;
        available = await settleReopenedHolds(trx, reopened, available, notice, approver);
        const creditNoteHold = Math.min(derived.creditNotesTzs, available);
        const owed = { consumedCreditTzs: paymentCredit - reversedCredit, creditNoteHoldTzs: creditNoteHold, creditNoteConsumedTzs: derived.creditNotesTzs - creditNoteHold };
        if (reversedCredit > 0) {
          await trx('PartnerCreditEntry').insert({ id: uid('pce'), billingAccountId: notice.billingAccountId, amountTzs: -reversedCredit, sourceType: 'reversal', sourceId: notice.id, createdBy: approver, createdAt: at });
        }
        const open = owed.consumedCreditTzs + owed.creditNoteHoldTzs + owed.creditNoteConsumedTzs > 0;
        await trx('PartnerReversalReconciliation').insert({
          id: uid('prr'), noticeId: notice.id, billingAccountId: notice.billingAccountId, invoiceId: invoice.id, reversalRequestId: r.id,
          paymentCreditTzs: paymentCredit, reversedCreditTzs: reversedCredit, ...owed,
          status: open ? 'open' : 'resolved', resolution: open ? null : 'nothing_owed', resolvedAt: open ? null : at, resolvedBy: open ? null : SYSTEM, isTest: true,
          createdAt: at, // re-review N6: the same clock as the payments' decidedAt it is compared with
        });
        // Re-review N4: the payment no longer exists, so its unapplied case cannot become credit or activation any more.
        await closeUnappliedCase(trx, notice.id, { resolution: 'payment_reversed', resolutionRef: r.id, requestId: r.id, actor: approver });
        await trx('PartnerPaymentNotice').where({ id: notice.id }).update({ status: 'reversed', reversedAt: at, updatedAt: at });
        await trx('PaymentRequest').where({ id: notice.paymentRequestId }).update({ status: 'cancelled', note: `Reversed: ${r.reason}`.slice(0, 500) });
        const id = uid('pfa');
        await trx('PartnerFinancialAdjustment').insert({ id, billingAccountId: notice.billingAccountId, kind: 'payment_reversal', amountTzs: n(notice.amountTzs), reason: r.reason, status: 'applied', invoiceId: invoice.id, noticeId: notice.id, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, isTest: true });
        // A subscription the payment activated is NOT switched off by the system: a person decides what follows.
        await event(trx, { kind: 'payment_needs_review', billingAccountId: notice.billingAccountId, refType: 'payment_notice', refId: notice.id, actor: SYSTEM, data: { reason: 'payment_reversed', amountTzs: n(notice.amountTzs), invoiceId: invoice.id, reopenedObligations: reopened.map(o => o.noticeId), reversedUnappliedCreditTzs: derived.unappliedTzs, remainingCreditNoteCreditTzs: derived.creditNotesTzs, reversedCreditTzs: reversedCredit, ...owed, subscriptionId: invoice.subscriptionId ?? null } });
        return { refType: 'adjustment', refId: id };
      },
    },
    trial_extension: {
      // P7.0 final integration §2: more complimentary trial time is a new commitment; full billing authority for a gym owner.
      commitment: (q, prepared) => accountSubject(q, prepared.billingAccountId),
      async prepare(q, p) {
        const sub = await q('PartnerSubscription').where({ id: String(p.subscriptionId || '') }).first();
        if (!sub) refuse('subscription_not_found', 404);
        if (sub.status !== 'trialing') refuse('not_trialing', 409, { subscriptionStatus: sub.status });
        if (!Number.isInteger(p.days) || p.days < 1 || p.days > 180) refuse('invalid_field', 400, { field: 'days' });
        return { billingAccountId: sub.billingAccountId, payload: { subscriptionId: sub.id, days: p.days }, summary: { title: 'Promotional trial extension', days: p.days, trialEndsAt: iso(sub.trialEndsAt), newTrialEndsAt: iso(addDays(sub.trialEndsAt, p.days)) } };
      },
      async apply(trx, r, p) {
        const sub = await trx('PartnerSubscription').where({ id: p.subscriptionId }).forUpdate().first();
        if (sub.status !== 'trialing') refuse('not_trialing', 409);
        const end = addDays(sub.trialEndsAt, p.days);
        await trx('PartnerSubscription').where({ id: sub.id }).update({ trialEndsAt: end, currentPeriodEnd: end, updatedAt: now() });
        return { refType: 'subscription', refId: sub.id, trialEndsAt: iso(end) };
      },
    },
    subscription_period_correction: {
      // Re-review L-1: moving a period end LATER is more time on the plan; correcting it earlier is not a commitment.
      commitment: async (q, prepared) => {
        const sub = await q('PartnerSubscription').where({ id: prepared.payload.subscriptionId }).first('currentPeriodEnd');
        return sub?.currentPeriodEnd && new Date(prepared.payload.currentPeriodEnd) <= new Date(sub.currentPeriodEnd) ? null : accountSubject(q, prepared.billingAccountId);
      },
      async prepare(q, p) {
        const sub = await q('PartnerSubscription').where({ id: String(p.subscriptionId || '') }).first();
        if (!sub) refuse('subscription_not_found', 404);
        if (!['active', 'past_due', 'grace'].includes(sub.status)) refuse('subscription_not_live', 409, { subscriptionStatus: sub.status });
        const end = when(p.currentPeriodEnd);
        if (!end || end <= now()) refuse('invalid_field', 400, { field: 'currentPeriodEnd' });
        return { billingAccountId: sub.billingAccountId, payload: { subscriptionId: sub.id, currentPeriodEnd: iso(end) }, summary: { title: 'Correct a subscription period', before: { currentPeriodEnd: iso(sub.currentPeriodEnd), status: sub.status }, after: { currentPeriodEnd: iso(end), status: 'active' } } };
      },
      async apply(trx, r, p) {
        await trx('PartnerSubscription').where({ id: p.subscriptionId }).update({ currentPeriodEnd: p.currentPeriodEnd, status: 'active', graceEndsAt: null, pastDueSince: null, updatedAt: now() });
        return { refType: 'subscription', refId: p.subscriptionId };
      },
    },
  };
  /** Credits that add to the account's balance: the same shape, a different reason and cap. */
  function creditHandler(kind, title, check = null) {
    return {
      async prepare(q, p) {
        const amount = amountOf(p);
        const found = check ? await check(q, p) : { billingAccountId: (await findAccount(q, p)).id, extra: {} };
        return { billingAccountId: found.billingAccountId, payload: { billingAccountId: found.billingAccountId, amountTzs: amount, ...found.extra }, summary: { title, amountTzs: amount, ...found.extra } };
      },
      async apply(trx, r, p, approver) {
        if (check) await check(trx, p);
        const id = uid('pfa');
        await trx('PartnerFinancialAdjustment').insert({ id, billingAccountId: p.billingAccountId, kind, amountTzs: p.amountTzs, reason: r.reason, status: 'applied', noticeId: p.noticeId ?? null, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, isTest: true });
        await trx('PartnerCreditEntry').insert({ id: uid('pce'), billingAccountId: p.billingAccountId, amountTzs: p.amountTzs, sourceType: 'adjustment', sourceId: id, createdBy: approver });
        return { refType: 'adjustment', refId: id };
      },
    };
  }
  async function findAccount(q, p) {
    if (p.billingAccountId) {
      const row = await q('PartnerBillingAccount').where({ id: String(p.billingAccountId) }).first();
      if (!row) refuse('billing_account_not_found', 404);
      return row;
    }
    const user = await subjectUser(p.subjectType, p.subjectId, q);
    if (!user) refuse('partner_not_found', 404);
    const row = await q('PartnerBillingAccount').where({ subjectType: p.subjectType, subjectId: p.subjectId }).first();
    if (row) return row;
    if (q === db) return run(trx => ensureAccount(trx, p.subjectType, p.subjectId, SYSTEM));
    return ensureAccount(q, p.subjectType, p.subjectId, SYSTEM);
  }

  let idemColumns;
  const hasIdem = async q => (idemColumns ??= await q.schema.hasColumn('PartnerFinancialRequest', 'businessHash'));
  /**
   * EARLIER requests (pending, or approved within the window) that would do the same thing. Only the later request is the
   * suspected duplicate: the first one of a pair is approved normally.
   */
  async function duplicatesOf(q, hash, self = null) {
    if (!hash) return [];
    let qb = q('PartnerFinancialRequest').where({ businessHash: hash });
    if (self) qb = qb.whereNot({ id: self.id }).where(b => b.where('requestedAt', '<', self.requestedAt).orWhere(c => c.where('requestedAt', self.requestedAt).where('id', '<', self.id)));
    return qb
      .where(b => b.where({ status: 'pending' }).orWhere(c => c.where({ status: 'approved' }).where('decidedAt', '>', new Date(+now() - DUPLICATE_WINDOW_HOURS * 3600_000))))
      .orderBy('requestedAt').limit(10).pluck('id');
  }
  // P7.0 final integration §2 (owner instruction, 30 Dec 2026): a request kind that creates or increases a partner's
  // commercial commitment declares `commitment(q, prepared)` → { subjectType, subjectId, usageOnly? } | null. The runner
  // holds it to the partner's billing authority (plans.commitmentAuthority) when it is asked for and again at approval,
  // inside the approving transaction under the gym billing-owner locks. Admin permissions are not commercial ownership.
  async function accountSubject(q, billingAccountId) {
    const a = billingAccountId ? await q('PartnerBillingAccount').where({ id: billingAccountId }).first('subjectType', 'subjectId') : null;
    return a ? { subjectType: a.subjectType, subjectId: a.subjectId } : null;
  }
  async function commitmentRefusal(trx, handler, prepared) {
    if (typeof handler?.commitment !== 'function') return null;
    const found = await handler.commitment(trx, prepared);
    for (const c of (Array.isArray(found) ? found : found ? [found] : [])) {
      if (typeof plans?.commitmentAuthority !== 'function') return { error: 'billing_authority_unavailable', status: 409 };
      const denied = await plans.commitmentAuthority(c.subjectType, c.subjectId, { usageOnly: c.usageOnly === true, trx });
      if (denied) return denied;
    }
    return null;
  }
  async function createRequest({ kind, payload, reason, documentRef, actor, idempotencyKey = null }) {
    if (!flags.billing()) return off();
    // A kind whose module is switched off (add-ons) has no handler here, and is refused like an unknown one.
    if (!FINANCIAL_REQUEST_KINDS.includes(kind) || !HANDLERS[kind]) return fail('invalid_field', 400, { field: 'kind', allowed: Object.keys(HANDLERS) });
    const why = str(reason, 500);
    if (!why || why.length < 5) return fail('reason_required', 400);
    if (!isObject(payload)) return fail('invalid_field', 400, { field: 'payload' });
    if (idempotencyKey != null && !validKey(idempotencyKey)) return fail('invalid_field', 400, { field: 'idempotencyKey', pattern: '8-100 of A-Z a-z 0-9 _ - : .' });
    return run(async (trx) => {
      const idem = await hasIdem(trx);
      const rHash = requestHash(kind, payload);
      if (idem && idempotencyKey) {
        // Same person, same key: one request. Locked so two simultaneous sends cannot both create one.
        await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [keyLock('partner_financial_request', actor, idempotencyKey)]);
        const prior = await trx('PartnerFinancialRequest').where({ requestedBy: actor, idempotencyKey }).first();
        if (prior) {
          if (prior.requestHash !== rHash) refuse('idempotency_key_conflict', 409, { requestId: prior.id });
          return { status: 200, replayed: true, request: requestShape(prior) };
        }
      }
      const prepared = await HANDLERS[kind].prepare(trx, payload);
      const noAuthority = await commitmentRefusal(trx, HANDLERS[kind], prepared);
      if (noAuthority) refuse(noAuthority.error, noAuthority.status || 409);
      const bHash = idem && DUPLICATE_WATCH_KINDS.includes(kind) ? businessHash(kind, prepared.billingAccountId, prepared.payload) : null;
      const dups = await duplicatesOf(trx, bHash);
      if (dups.length) prepared.summary = { ...(prepared.summary || {}), warnings: [...(prepared.summary?.warnings || []), { code: 'possible_duplicate', requestIds: dups }] };
      const id = uid('pfr');
      await trx('PartnerFinancialRequest').insert({ id, kind, billingAccountId: prepared.billingAccountId ?? null, payload: json(prepared.payload), summary: json(prepared.summary),
        ...(idem ? { idempotencyKey: idempotencyKey ?? null, requestHash: rHash, businessHash: bHash } : {}), reason: why, documentRef: str(documentRef), requestedBy: actor, requestedAt: now() });
      await event(trx, { kind: 'financial_request_created', billingAccountId: prepared.billingAccountId ?? null, refType: 'financial_request', refId: id, actor, data: { kind } });
      await audit(trx, { actor, action: 'partner_financial_request_created', target: id, after: { kind, payload: prepared.payload }, reason: why });
      return { status: 201, request: requestShape(await trx('PartnerFinancialRequest').where({ id }).first()) };
    });
  }
  async function decideRequest({ id, decision, note, actor, acknowledgeDuplicate = false }) {
    if (!flags.billing()) return off();
    if (!['approve', 'reject'].includes(decision)) return fail('invalid_decision', 400);
    if (decision === 'reject' && !str(note)) return fail('reason_required', 400);
    const out = await run(async (trx) => {
      const r = await trx('PartnerFinancialRequest').where({ id }).forUpdate().first();
      if (!r) refuse('not_found', 404);
      if (r.status !== 'pending') refuse('already_decided', 409, { requestStatus: r.status });
      // Nobody decides their own request: not the maker, not a super-admin.
      if (r.requestedBy === actor) refuse('cannot_decide_own_request', 403);
      const at = now();
      let result = null; let acknowledged = null;
      if (decision === 'approve') {
        const prepared = await HANDLERS[r.kind].prepare(trx, r.payload); // what was asked must still be possible
        const noAuthority = await commitmentRefusal(trx, HANDLERS[r.kind], prepared); // and still authorised now
        if (noAuthority) refuse(noAuthority.error, noAuthority.status || 409);
        // R-14: the same business transaction pending or recently approved under another request needs the approver to say
        // it is meant to happen again. Nothing is refused for good: acknowledged, it proceeds and the audit records it.
        const dups = await duplicatesOf(trx, r.businessHash, r);
        if (dups.length && acknowledgeDuplicate !== true) refuse('possible_duplicate', 409, { requestIds: dups, requiredField: 'acknowledgeDuplicate' });
        if (dups.length) acknowledged = dups;
        result = await HANDLERS[r.kind].apply(trx, r, prepared.payload, actor);
      }
      const status = decision === 'approve' ? 'approved' : 'rejected';
      const [updated] = await trx('PartnerFinancialRequest').where({ id, status: 'pending' }).update({ status, decidedBy: actor, decidedAt: at, decisionNote: str(note), result: json(result) }).returning('*');
      await event(trx, { kind: `financial_request_${status}`, billingAccountId: r.billingAccountId ?? null, refType: 'financial_request', refId: id, actor, data: { kind: r.kind, result } });
      await audit(trx, { actor, action: `partner_financial_request_${status}`, target: id, before: { status: 'pending', requestedBy: r.requestedBy }, after: { status, kind: r.kind, result, ...(acknowledged ? { acknowledgedDuplicates: acknowledged } : {}) }, reason: r.reason });
      return { status: 200, request: requestShape(updated) };
    });
    plans.invalidate?.();
    return out;
  }
  async function withdrawRequest({ id, actor }) {
    if (!flags.billing()) return off();
    return run(async (trx) => {
      const r = await trx('PartnerFinancialRequest').where({ id }).forUpdate().first();
      if (!r) refuse('not_found', 404);
      if (r.status !== 'pending') refuse('already_decided', 409);
      if (r.requestedBy !== actor) refuse('not_your_request', 403);
      const [updated] = await trx('PartnerFinancialRequest').where({ id }).update({ status: 'withdrawn', decidedBy: actor, decidedAt: now() }).returning('*');
      await event(trx, { kind: 'financial_request_withdrawn', billingAccountId: r.billingAccountId ?? null, refType: 'financial_request', refId: id, actor });
      return { status: 200, request: requestShape(updated) };
    });
  }
  /** P4b: another module adds its own request kinds to the same two-person approval engine. */
  /**
   * P5b.1 (independent review R-02): a payment cannot be reversed while account credit that came from it still stands:
   * credit from its unapplied-payment resolution, or account-credit notes on its invoice that would exceed what stays
   * paid after the reversal. A person first resolves that credit; the reversal never leaves credit with no money behind it.
   */
  /**
   * P5b.1 (review R-02): credit that exists only because of this payment. `unappliedTzs` is credit created from this
   * payment's unapplied money (it is reversed with the payment, as the payment's own overpayment credit already was).
   * `creditNotesTzs` is account credit from credit notes on the invoice beyond what stays paid after the reversal: it is
   * NOT reversed automatically (a credit note is a separate approved decision); the approver is warned and the person who
   * reviews the reversal sees it.
   */
  let recTable = null;
  async function derivedCredit(q, notice) {
    const unappliedTzs = n((await q('PartnerCreditEntry').where({ sourceType: 'unapplied_payment', sourceId: notice.id }).sum({ t: 'amountTzs' }).first())?.t);
    const invoice = await q('PartnerInvoice').where({ id: notice.invoiceId }).first();
    const toInvoice = n((await q('PartnerPaymentAllocation').where({ noticeId: notice.id, target: 'invoice' }).sum({ t: 'amountTzs' }).first())?.t);
    const credited = n((await q('PartnerCreditNote').where({ invoiceId: notice.invoiceId, disposition: 'account_credit' }).sum({ t: 'totalTzs' }).first())?.t);
    const paidAfterTzs = n(invoice?.paidTzs) - toInvoice;
    // Review F1: credit-note credit already accounted for by an earlier reversal on the same invoice is not counted again.
    const recorded = (recTable ??= await q.schema.hasTable('PartnerReversalReconciliation'))
      ? n((await q('PartnerReversalReconciliation').where({ invoiceId: notice.invoiceId }).whereNot({ noticeId: notice.id })
        // Re-review N1: an obligation closed as 'repaid' is backed again by that repayment (if that payment is reversed, the
        // obligation is reopened first, see payment_reversal), so it no longer accounts for credit-note credit here.
        // Re-review R2: only when the repayment was on this same invoice (it re-backs this invoice's credit-note credit).
        .where(b => b.where({ status: 'open' }).orWhereNot({ resolution: 'repaid' })
          .orWhereNotExists(sq => sq.select(1).from('PartnerPaymentNotice as pn').whereRaw('pn.id = "PartnerReversalReconciliation"."resolutionRef"').whereRaw('pn."invoiceId" = "PartnerReversalReconciliation"."invoiceId"'))).sum({ t: q.raw('"creditNoteHoldTzs" + "creditNoteConsumedTzs"') }).first())?.t) : 0;
    return { unappliedTzs, creditNotesTzs: Math.max(0, credited - Math.max(0, paidAfterTzs) - recorded), paidAfterTzs };
  }

  /**
   * Review F5: a future-dated jurisdiction change takes effect for pricing by date (jurisdictionAt); this brings the
   * account's own column (read by lookups and account views) up to date once that date has come. Idempotent.
   */
  async function syncDueJurisdictions(at = now()) {
    if (!(assignmentTable ??= await db.schema.hasTable('PartnerTaxJurisdictionAssignment'))) return 0;
    const res = await db.raw(`UPDATE "PartnerBillingAccount" a SET "taxJurisdiction" = d.jurisdiction, "updatedAt" = now()
      FROM (SELECT DISTINCT ON ("billingAccountId") "billingAccountId", jurisdiction FROM "PartnerTaxJurisdictionAssignment"
            WHERE "effectiveFrom" <= ? ORDER BY "billingAccountId", "effectiveFrom" DESC, "createdAt" DESC) d
      WHERE a.id = d."billingAccountId" AND a."taxJurisdiction" IS DISTINCT FROM d.jurisdiction`, [at]);
    return res.rowCount || 0;
  }

  function registerRequestKinds(handlers) { Object.assign(HANDLERS, handlers); }
  const kindOfRequest = async (id) => (await db('PartnerFinancialRequest').where({ id }).first('kind'))?.kind ?? null;

  return {
    // wiring for the payment path and the lifecycle
    beforePaymentDecision, writePaymentDecision, registerRequestKinds,
    internals: { issueIfStandard, isStandardCharge, allocateNotice, settledStatus, event, audit, notify, run, refuse, fail, off, uid, iso, n, str, when, pageSize, policyAt, taxPolicyFor, jurisdictionAt, syncDueJurisdictions, priceFor, versionWithPlan, accountFrom, ensureAccount, subjectUser, createCharge, draftInvoiceIn, draftOrJoin, issueIn, issueCreditNote, replaceChargeOnDraft, recalcDraft, accountViews, names, creditBalance, heldCredit, spendableCredit, flags, now, SYSTEM, findAccount, amountOf, taxPolicyFor: taxPolicyFor },
    shapes: { chargeShape, invoiceShape, noticeShape, subShape, requestShape, lineShape },
    configuration, switches,
    draftInvoice, discardDraft, issueInvoice, invoiceDetail, applyCredit, retryActivation, unappliedCases, unappliedCase,
    submitNotice, verifyNotice, withdrawNotice, decideNotice,
    createRequest, decideRequest, withdrawRequest, kindOfRequest,
  };
}
