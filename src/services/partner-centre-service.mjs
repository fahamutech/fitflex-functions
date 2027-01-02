// Partner monetisation · P6 Partner Commercial Centre (docs/partner-centre-api.md). Owner instructions P6 1–4 (23 Dec 2026).
//
// One partner-facing read of the commercial relationship, built ONLY on the existing engines:
//   resolver (P1/P2)       what the partner has and why          → overview, entitlements, plan comparison
//   lifecycle (P4)         subscribe / trial / downgrade / cancel / resume, with every existing rule
//   billing (P4/P5c)       invoices, credit, notices, provider attempts (read here, acted on through their own routes)
//   notifications (P4)     PartnerBillingNotification rows, prepared and never sent (delivery stays off)
//   enquiries (P6f)        a partner asks; FitFlex staff reply and close; no financial effect
//
// Who: the billing-account owner (gym owner, trainer, vendor) sees and does everything for their OWN account. Gym staff and vendor
// staff see the plan they work under and what it allows, and nothing about prices, money or actions: affiliation, employment,
// gym ownership assumptions or payout relationships give no billing authority (Instruction 1 §6).
//
// Never exposed to partners: cohort rules, arrangement titles, approval notes, document references, internal case details, staff
// identities, provider transaction ids, raw callbacks, other accounts. Nothing here restricts any partner capability.
import { randomBytes } from 'node:crypto';
import { partnerBillingStandardAutoIssueOn } from '../shared/feature-flags.mjs';
import { PARTNER_TYPE_OF_SUBJECT_TYPE, LIVE_SUBSCRIPTION_STATUSES, UNLIMITED, currentVersionOf } from '../shared/partner-plans.mjs';
import { resolveCommercial } from '../shared/partner-commercial.mjs';
import { invoiceBalance, priceCharge, invoiceTotals, decideCharge, displayState, BILLING_PERIODS, DOCUMENT_CLASS, TEST_DOCUMENT_NOTICE } from '../shared/partner-billing.mjs';

import { ENQUIRY_PRIORITY_CLASSES, ENQUIRY_PRIORITY_VALUES, enquiryPriority, enquiryTarget } from '../shared/partner-enquiry-targets.mjs';
export const ENQUIRY_CATEGORIES = Object.freeze(['unrecognised_payment', 'payment_not_confirmed', 'invoice_discrepancy', 'usage_dispute', 'missing_benefit', 'account_credit', 'subscription_change', 'cancellation']);
export const ENQUIRY_RELATED = Object.freeze(['invoice', 'payment_attempt', 'payment_notice', 'addon', 'subscription', 'usage_event']);
/**
 * P6.1 §7: enquiries about money that may be FitFlex's or the provider's to explain. They are never blocked by the
 * ordinary open-enquiry limit (they have their own, higher safeguard), so a partner can always report a payment problem.
 */
export const FINANCIAL_ENQUIRY_CATEGORIES = Object.freeze(['unrecognised_payment', 'payment_not_confirmed', 'invoice_discrepancy']);
/**
 * P6.1 §7: support limits. The owner approved these as the initial TEST defaults (23 Dec 2026); each can be changed by
 * configuration without a code change. Unset or invalid values fall back to the approved default.
 */
export const SUPPORT_LIMIT_DEFAULTS = Object.freeze({ consecutivePartnerMessages: 3, messagesPerEnquiry: 50, openOrdinaryEnquiries: 5, openFinancialEnquiries: 10, planRequestsPerDay: 10 });
const SUPPORT_LIMIT_ENV = Object.freeze({ consecutivePartnerMessages: 'PARTNER_ENQUIRY_MAX_CONSECUTIVE', messagesPerEnquiry: 'PARTNER_ENQUIRY_MAX_MESSAGES', openOrdinaryEnquiries: 'PARTNER_ENQUIRY_MAX_OPEN', openFinancialEnquiries: 'PARTNER_ENQUIRY_MAX_OPEN_FINANCIAL', planRequestsPerDay: 'PARTNER_PLAN_REQUESTS_PER_DAY' });
export function supportLimits(env = process.env) {
  const out = {};
  for (const [k, d] of Object.entries(SUPPORT_LIMIT_DEFAULTS)) {
    const v = Number.parseInt(env?.[SUPPORT_LIMIT_ENV[k]] ?? '', 10);
    out[k] = Number.isInteger(v) && v >= 1 && v <= 1000 ? v : d;
  }
  return out;
}
export const SUBSCRIPTION_ACTIONS = Object.freeze(['subscribe', 'trial', 'schedule_change', 'clear_scheduled_change', 'cancel', 'resume', 'withdraw']);
/** The notification templates a partner may read, and the payload fields each may show (nothing else leaves the server). */
const NOTICE_FIELDS = Object.freeze({
  invoice_issued: ['invoiceId'], payment_due: ['invoiceId', 'dueAt'], payment_notice_received: ['invoiceId'], payment_verified: ['invoiceId'], payment_rejected: ['invoiceId'],
  renewal_approaching: ['subscriptionId', 'addOnInstanceId', 'at'], trial_ending: ['subscriptionId', 'at'], grace_ending: ['subscriptionId', 'at'],
  subscription_changed: ['subscriptionId', 'change', 'at'], subscription_expired: ['subscriptionId', 'addOnInstanceId'],
  provider_payment_received: ['invoiceId', 'attemptId'], provider_payment_held: ['invoiceId', 'attemptId'], provider_payment_failed: ['invoiceId', 'attemptId'],
  provider_payment_credit: ['attemptId'], usage_budget_warning: ['meterKey', 'percent'], usage_pack_warning: ['meterKey', 'percent', 'at'],
});
const NO_TAX = { treatment: 'not_registered', rateBps: 0, pricesIncludeTax: false, level: 'line', rounding: 'half_up' };
const REVIEW_ATTEMPT_STATES = ['verification_pending', 'verified', 'reconciliation_required'];

export function createPartnerCentreService({
  db, plans, billing, lifecycle, addOns = () => null, provider = () => null,
  flags = {}, now = () => new Date(), logger = console,
}) {
  const B = billing.internals;
  const { iso, n } = B;
  const on = name => Boolean(flags[name]?.());
  const fail = (error, status, extra = {}) => ({ error, status, ...extra });
  const off = () => fail('feature_disabled', 404);

  // ── Who is asking ────────────────────────────────────────────────────────
  /** → { subject, account|null, owner: boolean } or { error, status }. Staff get owner:false and never an account. */
  async function who(claims, { gymId = null } = {}) {
    const subject = await plans.subjectOf(claims, { gymId });
    if (subject?.error) return subject;
    if (!subject.self) return { subject, account: null, owner: false };
    const account = await db('PartnerBillingAccount').where({ subjectType: subject.subjectType, subjectId: subject.subjectId }).first();
    const authority = typeof plans.commercialAuthorityOf === 'function' ? await plans.commercialAuthorityOf(subject) : { authorised: true };
    return { subject, account: account || null, owner: true, authority, billedElsewhere: !authority.authorised };
  }
  /**
   * P6.1 §3 (owner decision): only an explicitly designated billing owner may start, change or end a plan or buy an
   * add-on. A gym owner without a designation (P6 called this "billed elsewhere" when the fallback picked someone else)
   * keeps operational access and sees their own account, invoices and help, but every commercial action is refused with
   * the reason: billing_owner_not_designated (nobody designated: FitFlex sets it up) or billed_to_another_owner.
   * Trainers and vendors are their own billing account.
   */
  const billingReason = w => w.authority?.reason || 'billed_to_another_owner';
  const billedHere = w => (w.billedElsewhere ? fail(billingReason(w), 409) : null);
  const ownerOnly = w => (w.error ? w : w.owner ? null : fail('acl_forbidden', 403));

  // ── Entitlements, as a partner reads them ────────────────────────────────
  /** The partner-facing class of one resolved registry row (never refuses anything). */
  function classify(row) {
    if (row.availability && row.availability !== 'implemented') return 'planned';
    if (row.type === 'boolean') return row.value === true ? 'included' : 'not_included';
    if (row.value === UNLIMITED) return 'unlimited';
    return Number(row.value) > 0 ? 'limited' : 'not_included';
  }
  /** Where a value comes from, without internal detail: plan | add_on | protected | adjusted | default | none. */
  function originOf(source, arrangements) {
    const s = source?.source;
    if (s === 'subscription' || s === 'default_plan' || s === 'preview') return { origin: 'plan' };
    if (s === 'addon') return { origin: 'add_on' };
    if (s === 'arrangement') {
      const a = arrangements.find(x => x.row.id === source.id);
      // Partner-facing: only that a commercial arrangement gives it, whether it is protected, and until when.
      return { origin: 'arrangement', protected: a ? a.row.protected === true || a.cohort?.protected === true : false, endsAt: iso(a?.window?.endsAt) };
    }
    if (s === 'override') return { origin: 'adjusted' };
    if (s === 'registry_default') return { origin: 'default' };
    return { origin: 'none' };
  }
  const featureView = (row, arrangements, { staff = false } = {}) => {
    const origin = originOf(row.source, arrangements);
    return {
      key: row.key, name: row.nameEn, nameSw: row.nameSw ?? null, category: row.category, type: row.type, unit: row.unit ?? null,
      value: row.type === 'boolean' ? row.value === true : row.value, unlimited: row.unlimited === true, status: classify(row),
      // P6 security review L-1: staff see what the workplace can use, not where it comes from commercially (no
      // arrangement, protection or end date, no add-on).
      ...(staff ? { origin: origin.origin === 'plan' || origin.origin === 'default' ? origin.origin : 'other' } : origin),
    };
  };
  const planView = (plan, version) => ({
    key: plan.key, name: plan.name, nameSw: plan.nameSw ?? null, rank: n(plan.rank), isDefault: plan.isDefault === true, versionId: version?.id ?? null, version: version?.version ?? null,
  });

  async function resolved(subject) {
    const r = await plans.resolve(subject.subjectType, subject.subjectId);
    if (r.error) return r;
    return r;
  }

  // ── GET /partner/centre ──────────────────────────────────────────────────
  async function overview(claims, opts = {}) {
    if (!on('centre')) return off();
    const w = await who(claims, opts);
    if (w.error) return w;
    const r = await resolved(w.subject);
    if (r.error) return r;
    const features = (r.features || []).map(f => featureView(f, r.arrangements || [], { staff: !w.owner }));
    const counts = features.reduce((c, f) => ({ ...c, [f.status]: (c[f.status] ?? 0) + 1 }), {});
    const base = {
      status: 200, isTestData: true, restrictionsApplied: false,
      viewer: { role: w.owner ? 'billing_owner' : 'staff', partnerType: w.subject.partnerType, ...(w.subject.gymId ? { gymId: w.subject.gymId } : {}), billingAuthority: w.billedElsewhere ? billingReason(w) : (w.authority?.basis ?? 'own_account'), ...(w.billedElsewhere ? (billingReason(w) === 'billed_to_another_owner' ? { gymBilledToAnotherOwner: true } : { billingOwnerNotDesignated: true }) : {}), ...(w.owner && w.authority?.scope?.usageOnly ? { usagePurchasingOnly: true } : {}) },
      plan: planView(r.plan, r.version), isDefaultPlan: r.isDefaultPlan === true, entitlementCounts: counts,
      protectedBenefits: w.owner ? features.some(f => f.origin === 'arrangement' && f.protected) || (r.commercialTerms || []).some(t => t.protected) : false,
    };
    if (!w.owner) return { ...base, sections: { entitlements: true } };
    // P7.0 closure §3 (OD-1 parity): for a partly designated owner, the server names the gyms a usage-only purchase
    // covers and those it does not (with why). The apps show this before any confirmation; they never decide it.
    if (w.authority?.scope?.usageOnly) base.viewer.usageScope = await usageScopeView(w.authority.scope);
    const account = w.account;
    const sections = {
      entitlements: true, plans: true, subscriptionActions: on('selfService') && !w.billedElsewhere, billing: on('billing'), addOns: on('addOns'), addOnOrdering: on('addOnsSelfService') && !w.billedElsewhere,
      // OD-1: a partly designated owner may order prepaid usage packs (usage is funded at designated gyms only).
      usagePackOrdering: on('addOnsSelfService') && (!w.billedElsewhere || w.authority?.scope?.usageOnly === true),
      usage: on('usage'), payments: on('payments'), providerCheckout: on('checkout'), enquiries: true, notices: on('billing'),
    };
    // P6.1 §6: where the account's billing setup stands (operational access never depends on it).
    const setup = account ? (await setupOf(account.id)).latest : null;
    base.billingSetup = { state: setup ? SETUP_STATES[setup.status] : SETUP_STATES.none, taxConfigured: await taxConfigured(account) };
    if (!account || !on('billing')) return { ...base, sections, subscription: null, money: null };
    const at = now();
    const [subRow, invoices, credit, attempts, unapplied, notices, lastNotices] = await Promise.all([
      db('PartnerSubscription').where({ billingAccountId: account.id }).orderBy('createdAt', 'desc').first(),
      db('PartnerInvoice').where({ billingAccountId: account.id }).whereIn('status', ['issued', 'partially_paid']).select('*'),
      B.creditBalance(account.id),
      (await db.schema.hasTable('PartnerPaymentAttempt')) ? db('PartnerPaymentAttempt').where({ billingAccountId: account.id }).select('id', 'status', 'amountTzs', 'verifiedAmountTzs', 'invoiceId', 'createdAt') : [],
      db('PartnerUnappliedCase').where({ billingAccountId: account.id, status: 'open' }).select('paidTzs').catch(() => []),
      db('PartnerPaymentNotice').where({ billingAccountId: account.id }).whereIn('status', ['submitted', 'verified']).select('amountTzs'),
      db('PartnerBillingNotification').where({ billingAccountId: account.id }).orderBy('createdAt', 'desc').limit(3).select('id', 'template', 'createdAt'),
    ]);
    const live = invoices.filter(i => !i.lapsedAt);
    const payable = live.reduce((s, i) => s + Math.max(0, invoiceBalance(i)), 0);
    const review = attempts.filter(a => REVIEW_ATTEMPT_STATES.includes(a.status));
    const openCases = attempts.length ? await db('PartnerProviderCase').where({ billingAccountId: account.id, status: 'open' }).select('kind', 'attemptId') : [];
    const sub = subRow ? await subscriptionView(subRow) : null;
    return {
      ...base, sections, subscription: sub,
      money: {
        currency: 'TZS', payableNowTzs: payable, openInvoices: live.length, overdueInvoices: live.filter(i => i.dueAt && new Date(i.dueAt) < at).length,
        nextDueAt: iso(live.map(i => i.dueAt).filter(Boolean).sort((a, b) => new Date(a) - new Date(b))[0]),
        // Non-cash: it pays future FitFlex invoices only; it is never revenue and cannot be withdrawn.
        accountCreditTzs: credit, creditIsCash: false,
        underReview: { count: review.length + notices.length, tzs: review.reduce((s, a) => s + n(a.verifiedAmountTzs ?? a.amountTzs), 0) + notices.reduce((s, x) => s + n(x.amountTzs), 0) },
        outcomeUnknown: openCases.filter(c => c.kind === 'outcome_unknown').length,
        paidNotApplied: { count: attempts.filter(a => a.status === 'paid_unapplied').length + unapplied.length, tzs: unapplied.reduce((s, u) => s + n(u.paidTzs), 0) },
        nextRenewalAt: sub && ['active', 'trialing'].includes(sub.status) && !sub.cancelAtPeriodEnd ? sub.currentPeriodEnd : null,
      },
      recentNotices: lastNotices.map(x => ({ id: x.id, template: x.template, createdAt: iso(x.createdAt) })),
    };
  }

  /** A subscription as its owner sees it: plan names, dates, the scheduled change; no internal ids beyond its own. */
  async function subscriptionView(s) {
    const cur = await plans.versionWithPlan(s.planVersionId);
    const next = s.pendingPlanVersionId ? await plans.versionWithPlan(s.pendingPlanVersionId) : null;
    const invoice = s.status === 'payment_pending' ? await db('PartnerInvoice').where({ subscriptionId: s.id }).whereNot({ status: 'void' }).first('id', 'status') : null;
    return {
      id: s.id, status: s.status, displayState: displayState(s), billingPeriod: s.billingPeriod ?? null, source: s.source,
      plan: cur ? planView(cur.plan, cur.version) : null,
      currentPeriodStart: iso(s.currentPeriodStart), currentPeriodEnd: iso(s.currentPeriodEnd), trialEndsAt: iso(s.trialEndsAt), graceEndsAt: iso(s.graceEndsAt),
      cancelAtPeriodEnd: s.cancelAtPeriodEnd === true, scheduledPlan: next ? planView(next.plan, next.version) : null, endReason: s.endReason ?? null,
      // payment_pending: whether FitFlex has issued the invoice yet (a draft is not payable and can still be withdrawn).
      invoice: invoice ? { id: invoice.status === 'draft' ? null : invoice.id, status: invoice.status === 'draft' ? 'awaiting_issue' : invoice.status } : null,
    };
  }

  // ── GET /partner/centre/entitlements ─────────────────────────────────────
  async function entitlements(claims, opts = {}) {
    if (!on('centre')) return off();
    const w = await who(claims, opts);
    if (w.error) return w;
    const r = await resolved(w.subject);
    if (r.error) return r;
    const features = (r.features || []).map(f => featureView(f, r.arrangements || [], { staff: !w.owner }));
    return {
      status: 200, isTestData: true, restrictionsApplied: false, viewer: { role: w.owner ? 'billing_owner' : 'staff' },
      plan: planView(r.plan, r.version), isDefaultPlan: r.isDefaultPlan === true,
      // Staff see what their workplace's plan allows, not its commercial terms.
      features, protectedTerms: w.owner ? (r.commercialTerms || []).filter(t => t.protected).map(t => ({ kind: t.kind, endsAt: t.endsAt })) : [],
    };
  }

  // ── GET /partner/centre/plans ────────────────────────────────────────────
  /** Every active plan for the partner's type with its approved version, its prices and what it includes; never a simulation plan. */
  async function catalogueRows(partnerType, at) {
    const rows = await db('PartnerPlan').where({ partnerType, status: 'active' }).orderBy([{ column: 'rank' }, { column: 'key' }]);
    const versions = rows.length ? await db('PartnerPlanVersion').whereIn('planId', rows.map(p => p.id)) : [];
    const out = [];
    for (const plan of rows) {
      const version = currentVersionOf(versions.filter(v => v.planId === plan.id), at);
      if (version) out.push({ plan, version });
    }
    return out;
  }
  async function planCatalogue(claims) {
    if (!on('centre')) return off();
    const w = await who(claims);
    const denied = ownerOnly(w);
    if (denied) return denied;
    const at = now();
    const r = await resolved(w.subject);
    if (r.error) return r;
    const registry = await db('PartnerFeature').select('*');
    const policy = on('billing') ? await B.policyAt(at) : null;
    const tax = on('billing') && w.account ? await B.taxPolicyFor(w.account, at) : null;
    const liveSub = w.account ? await db('PartnerSubscription').where({ billingAccountId: w.account.id }).whereIn('status', LIVE_SUBSCRIPTION_STATUSES).first() : null;
    const pending = w.account ? await db('PartnerSubscription').where({ billingAccountId: w.account.id, status: 'payment_pending' }).first('id') : null;
    const currentRank = n(r.plan?.rank);
    const out = [];
    for (const { plan, version } of await catalogueRows(w.subject.partnerType, at)) {
      const alone = resolveCommercial({ partnerType: w.subject.partnerType, defaultPlan: { plan, version }, registry, now: at });
      const features = alone.error ? [] : alone.features.map(f => ({ key: f.key, name: f.nameEn, nameSw: f.nameSw ?? null, category: f.category, type: f.type, unit: f.unit ?? null,
        value: f.type === 'boolean' ? f.value === true : f.value, unlimited: f.unlimited === true, status: classify(f) }));
      const prices = on('billing') ? (await db('PartnerPlanPrice').where({ planVersionId: version.id }).where('effectiveFrom', '<=', at)
        .where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at)).orderBy('effectiveFrom', 'desc')).filter((p, i, all) => all.findIndex(x => x.billingPeriod === p.billingPeriod) === i) : [];
      const purpose = plan.purpose ?? 'operational';
      const isCurrent = r.plan?.id === plan.id;
      const sellable = purpose === 'operational' && version.status === 'approved' && prices.length > 0;
      let action = 'none'; let reason = null;
      if (isCurrent) { action = 'current'; }
      else if (purpose !== 'operational') { reason = 'not_offered'; }
      else if (plan.isDefault) { action = liveSub ? 'cancel_to_default' : 'none'; }
      else if (!sellable) { reason = 'not_priced'; }
      else if (pending) { reason = 'request_pending'; }
      else if (n(plan.rank) > currentRank || !liveSub) { action = 'subscribe'; }
      else { action = 'schedule_downgrade'; }
      out.push({
        ...planView(plan, version), current: isCurrent, sellable, action, reason,
        prices: prices.map(p => {
          const priced = priceCharge({ quantity: 1, unitPriceTzs: n(p.priceTzs), discountPercent: 0, policy: tax || NO_TAX });
          return { billingPeriod: p.billingPeriod, priceTzs: n(p.priceTzs), taxTzs: priced.taxTzs, totalTzs: priced.grossTzs };
        }),
        trialDays: policy && n(policy.rules?.trialDays) > 0 && !plan.isDefault ? n(policy.rules.trialDays) : 0, features,
      });
    }
    return {
      status: 200, isTestData: true, currency: 'TZS', partnerType: w.subject.partnerType, currentPlan: planView(r.plan, r.version),
      taxIncluded: Boolean(tax), testTax: tax ? { rateBps: tax.rateBps, pricesIncludeTax: tax.pricesIncludeTax } : null,
      trialAvailable: Boolean(policy && n(policy.rules?.trialDays) > 0 && !w.account?.trialUsedAt && !liveSub && !pending && !w.billedElsewhere),
      proration: 'none', downgradeAt: 'period_end', cancellationAt: 'period_end', upgradeAfter: 'verified_payment',
      plans: out,
    };
  }

  // ── POST /partner/centre/subscription/preview ────────────────────────────
  /** What one action would do, before the partner confirms. Writes nothing and creates no obligation. */
  async function preview(claims, body = {}) {
    if (!on('centre')) return off();
    const w = await who(claims);
    const denied = ownerOnly(w);
    if (denied) return denied;
    const action = String(body.action ?? '');
    if (!SUBSCRIPTION_ACTIONS.includes(action)) return fail('invalid_field', 400, { field: 'action', allowed: SUBSCRIPTION_ACTIONS });
    const at = now();
    const r = await resolved(w.subject);
    if (r.error) return r;
    const account = w.account;
    const sub = account ? await db('PartnerSubscription').where({ billingAccountId: account.id }).whereIn('status', [...LIVE_SUBSCRIPTION_STATUSES, 'payment_pending']).orderBy('createdAt', 'desc').first() : null;
    const subView = sub ? await subscriptionView(sub) : null;
    const out = {
      status: 200, isTestData: true, createsObligation: false, action, selfServiceAvailable: on('selfService'),
      current: { plan: planView(r.plan, r.version), isDefaultPlan: r.isDefaultPlan === true, subscription: subView },
      // What does not happen, whatever the action (Instruction 2 §5).
      rules: { proration: 'none', refund: 'none', benefitsBeforeVerifiedPayment: false, immediateCancellation: false, invoiceIssuedBy: 'fitflex_finance', standardInvoicesIssuedAutomatically: partnerBillingStandardAutoIssueOn() },
    };
    if (w.billedElsewhere) return { ...out, allowed: false, effective: 'not_possible', reason: billingReason(w) };
    const target = typeof body.planVersionId === 'string' ? await plans.versionWithPlan(body.planVersionId) : null;
    const period = typeof body.billingPeriod === 'string' ? body.billingPeriod : 'monthly';
    if (['subscribe', 'trial', 'schedule_change'].includes(action)) {
      if (!target || target.plan.partnerType !== w.subject.partnerType) return fail('plan_version_not_found', 404);
      if ((target.plan.purpose ?? 'operational') !== 'operational') return fail('simulation_plan', 409);
      if (target.version.status !== 'approved' || target.plan.status !== 'active') return fail('plan_version_not_approved', 409);
      if (!BILLING_PERIODS.includes(period)) return fail('invalid_field', 400, { field: 'billingPeriod', allowed: BILLING_PERIODS });
      const registry = await db('PartnerFeature').select('*');
      const alone = resolveCommercial({ partnerType: w.subject.partnerType, defaultPlan: target, registry, now: at });
      const nowRows = new Map((r.features || []).map(f => [f.key, f]));
      out.target = { plan: planView(target.plan, target.version), billingPeriod: period };
      out.changes = alone.error ? [] : alone.features.map((f) => {
        const before = nowRows.get(f.key);
        const after = f.type === 'boolean' ? f.value === true : f.value;
        const was = before ? (before.type === 'boolean' ? before.value === true : before.value) : null;
        // A value given by an add-on or an arrangement is kept whatever the plan says (shown as "kept").
        const keptBy = before && ['addon', 'arrangement', 'override'].includes(before.source?.source) ? originOf(before.source, r.arrangements || []).origin : null;
        return { key: f.key, name: f.nameEn, nameSw: f.nameSw ?? null, type: f.type, before: was, after, unlimited: f.unlimited === true, changed: was !== after, keptBy, status: classify(f) };
      }).filter(c => c.changed);
      // Add-ons the new plan would make unnecessary (their paid period is kept; they stop renewing at its end).
      if (account && on('addOns')) {
        const held = await db('PartnerAddOnInstance as i').join('PartnerAddOnVersion as v', 'v.id', 'i.addOnVersionId').join('PartnerAddOn as a', 'a.id', 'i.addOnId')
          .where('i.billingAccountId', account.id).whereIn('i.status', ['active', 'grace', 'scheduled']).select('i.id', 'a.name', 'v.grants', 'i.currentPeriodEnd');
        const targetView = alone.error ? null : alone.entitlements;
        out.addOnOverlap = held.filter((h) => {
          const g = h.grants || {};
          const f = Object.keys(g.features || {}).every(k => targetView?.features?.[k] === true);
          const l = Object.keys(g.limits || {}).length > 0 && Object.keys(g.limits || {}).every(k => targetView?.limits?.[k] === UNLIMITED);
          return (Object.keys(g.features || {}).length > 0 && f) || l;
        }).map(h => ({ addOnInstanceId: h.id, name: h.name, keptUntil: iso(h.currentPeriodEnd) }));
      }
      if (on('billing')) {
        const tax = account ? await B.taxPolicyFor(account, at) : null;
        const price = await B.priceFor(target.version.id, period, at);
        if (action === 'trial') {
          const policy = await B.policyAt(at);
          out.trial = { days: n(policy?.rules?.trialDays), endsAt: policy ? new Date(+at + n(policy.rules.trialDays) * 86_400_000).toISOString() : null, charge: 0, used: Boolean(account?.trialUsedAt) };
          out.effective = 'now';
        } else if (action === 'schedule_change') {
          out.effective = subView?.currentPeriodEnd ? 'period_end' : 'not_possible';
          out.effectiveAt = subView?.currentPeriodEnd ?? null;
          out.pricing = price ? { billingPeriod: period, nextRenewalTzs: n(price.priceTzs) } : null;
        } else {
          if (!price) return { ...out, sellable: false, reason: 'price_not_set' };
          // Without the account's tax configuration (set by FitFlex finance) nothing can be charged: say so here instead of
          // showing an estimate the confirm would then refuse with tax_configuration_missing. No tax is ever assumed.
          if (!tax) return { ...out, allowed: false, effective: 'not_possible', reason: 'account_setup_needed' };
          const decision = decideCharge({ chargeKind: 'plan', terms: r.commercialTerms || [], conflicts: r.conflicts || [] });
          const priced = priceCharge({ quantity: 1, unitPriceTzs: n(price.priceTzs), discountPercent: decision.outcome === 'waived' ? 100 : decision.discountPercent, policy: tax || NO_TAX });
          const totals = invoiceTotals([{ quantity: 1, unitPriceTzs: n(price.priceTzs), discountTzs: priced.discountTzs, netTzs: priced.netTzs, taxTzs: priced.taxTzs, grossTzs: priced.grossTzs }], tax || NO_TAX);
          const credit = account ? await B.creditBalance(account.id) : 0;
          out.effective = 'after_verified_payment';
          out.pricing = {
            currency: 'TZS', billingPeriod: period, priceTzs: n(price.priceTzs), discountTzs: totals.discountTzs ?? 0, netTzs: totals.netTzs ?? 0, taxTzs: totals.taxTzs ?? 0, totalTzs: totals.totalTzs ?? 0,
            testTax: tax ? { rateBps: tax.rateBps, pricesIncludeTax: tax.pricesIncludeTax } : null, discountReason: decision.outcome === 'charged' ? null : decision.outcome,
            // Existing non-cash credit may be applied by FitFlex finance to the invoice; the partner is never asked to type an amount.
            accountCreditTzs: credit, estimatedPayableTzs: Math.max(0, (totals.totalTzs ?? 0) - credit), renews: 'each period until cancelled',
            note: 'An estimate. Nothing has been charged, invoiced or reserved.',
          };
          out.reviewNeeded = Boolean(sub && sub.status === 'payment_pending');
        }
      }
    } else if (action === 'cancel') {
      out.effective = sub?.status === 'payment_pending' ? 'now' : 'period_end';
      out.effectiveAt = sub?.status === 'payment_pending' ? null : subView?.currentPeriodEnd ?? null;
      out.afterwards = { plan: 'default', paidPeriodKept: true, refund: 'none' };
    } else if (action === 'resume' || action === 'clear_scheduled_change') {
      out.effective = 'now';
    } else if (action === 'withdraw') {
      out.effective = 'now';
      out.allowed = Boolean(subView && sub.status === 'payment_pending' && subView.invoice?.status === 'awaiting_issue');
    }
    return out;
  }

  // ── POST /partner/centre/subscription/:action ────────────────────────────
  /** Every action runs through the existing lifecycle (its locks, its rules, its events and audit); the actor is the partner. */
  async function act(claims, action, body = {}) {
    if (!on('centre')) return off();
    if (!on('selfService')) return fail('self_service_disabled', 409);
    const w = await who(claims);
    const denied = ownerOnly(w) || billedHere(w);
    if (denied) return denied;
    if (!SUBSCRIPTION_ACTIONS.includes(action)) return fail('not_found', 404);
    // P6 security review L-2 (technical safeguard): at most 10 self-service plan requests per account in 24 hours, so a
    // request-then-withdraw loop cannot create rows without limit. Answered as a rate limit with Retry-After.
    if (['subscribe', 'trial'].includes(action) && w.account) {
      const since = new Date(+now() - 24 * 3600 * 1000);
      const recent = await db('PartnerSubscription').where({ billingAccountId: w.account.id, source: 'self' }).where('createdAt', '>', since).orderBy('createdAt', 'asc').select('createdAt');
      const max = supportLimits().planRequestsPerDay;
      if (recent.length >= max) return fail('self_service_rate_limited', 429, { max, retryAfterSeconds: Math.max(1, Math.ceil((+new Date(recent[0].createdAt) + 24 * 3600 * 1000 - +now()) / 1000)) });
    }
    const actor = claims.sub;
    const { subjectType, subjectId } = w.subject;
    // P7.0 L-2: the check above is read again inside each lifecycle transaction, under the gym billing-owner locks.
    const authorize = typeof plans.authorityGuard === 'function' ? plans.authorityGuard(w.subject) : null;
    const live = async (statuses) => (w.account ? db('PartnerSubscription').where({ billingAccountId: w.account.id }).whereIn('status', statuses).orderBy('createdAt', 'desc').first() : null);
    const planVersionId = typeof body.planVersionId === 'string' ? body.planVersionId : null;
    const billingPeriod = typeof body.billingPeriod === 'string' ? body.billingPeriod : 'monthly';
    // A plan of another partner type reads as not found (no cross-type lookups).
    if (planVersionId) {
      const t = await plans.versionWithPlan(planVersionId);
      if (!t || t.plan.partnerType !== w.subject.partnerType) return fail('plan_version_not_found', 404);
    }
    let out;
    switch (action) {
      case 'subscribe':
        out = await lifecycle.subscribe({ subjectType, subjectId, planVersionId, billingPeriod, actor, source: 'self', authorize });
        // The invoice stays a draft for FitFlex finance to issue: the partner sees that it is waiting, not its draft lines.
        if (!out.error) out = { status: out.status, subscription: await subscriptionView(await db('PartnerSubscription').where({ id: out.subscription.id }).first()), awaiting: out.invoice ? (out.invoice.status === 'draft' ? 'invoice_issue' : 'payment') : out.held ? 'review' : null,
          // P6.1 §5: when the standard request was issued at once, the partner sees the issued invoice (never a draft's lines).
          ...(out.invoice && out.invoice.status !== 'draft' ? { invoice: { id: out.invoice.id, number: out.invoice.number, status: out.invoice.status, currency: out.invoice.currency, totalTzs: out.invoice.totalTzs, balanceTzs: out.invoice.balanceTzs, dueAt: out.invoice.dueAt, isTest: true } } : {}),
          ...(out.autoIssue ? { autoIssue: { autoIssued: out.autoIssue.autoIssued, reason: out.autoIssue.reason } } : {}) };
        break;
      case 'trial':
        out = await lifecycle.startTrial({ subjectType, subjectId, planVersionId, billingPeriod, actor, source: 'self', authorize });
        if (!out.error) out = { status: out.status, subscription: await subscriptionView(await db('PartnerSubscription').where({ id: out.subscription.id }).first()) };
        break;
      case 'schedule_change':
      case 'clear_scheduled_change': {
        const sub = await live(['active']);
        if (!sub) return fail('subscription_not_active', 409);
        out = await lifecycle.scheduleChange({ id: sub.id, planVersionId: action === 'clear_scheduled_change' ? null : planVersionId, actor, authorize });
        break;
      }
      case 'cancel': {
        const sub = await live(['active', 'trialing']);
        if (!sub) return fail('not_cancellable', 409);
        out = await lifecycle.cancel({ id: sub.id, reason: body.reason, actor, authorize });
        break;
      }
      case 'resume': {
        const sub = await live(['active', 'trialing']);
        if (!sub) return fail('nothing_to_resume', 409);
        out = await lifecycle.resume({ id: sub.id, actor, authorize });
        break;
      }
      case 'withdraw': {
        const sub = await live(['payment_pending']);
        if (!sub) return fail('nothing_to_withdraw', 409);
        // Only a request FitFlex has not issued yet; an issued invoice needs a void by request (finance).
        const inv = await db('PartnerInvoice').where({ subscriptionId: sub.id }).whereNot({ status: 'void' }).first('status');
        if (inv && inv.status !== 'draft') return fail('invoice_already_issued', 409);
        out = await lifecycle.cancel({ id: sub.id, reason: typeof body.reason === 'string' && body.reason.trim().length >= 5 ? body.reason : 'Withdrawn by the partner before issue', actor, authorize });
        break;
      }
      default: return fail('not_found', 404);
    }
    // P6 security review L-1: refusals carry no internal arrangement id to a partner.
    if (out?.error) { const { arrangementId: _hidden, ...rest } = out; return rest; }
    if (out.subscription && !out.subscription.plan) out = { ...out, subscription: await subscriptionView(await db('PartnerSubscription').where({ id: out.subscription.id }).first()) };
    plans.invalidate?.();
    return out;
  }

  // ── GET /partner/centre/notifications ────────────────────────────────────
  async function notifications(claims, { limit = 50 } = {}) {
    if (!on('centre') || !on('billing')) return off();
    const w = await who(claims);
    const denied = ownerOnly(w);
    if (denied) return denied;
    if (!w.account) return { status: 200, isTestData: true, delivery: 'off', notifications: [] };
    const rows = await db('PartnerBillingNotification').where({ billingAccountId: w.account.id }).orderBy('createdAt', 'desc').limit(Math.min(Math.max(Number(limit) || 50, 1), 100));
    return {
      status: 200, isTestData: true,
      // Prepared in FitFlex and shown here; nothing is sent by SMS, e-mail or push (external delivery is not authorised).
      delivery: 'off',
      notifications: rows.filter(x => Object.hasOwn(NOTICE_FIELDS, x.template)).map(x => ({
        id: x.id, template: x.template, createdAt: iso(x.createdAt),
        data: Object.fromEntries(NOTICE_FIELDS[x.template].filter(k => x.payload?.[k] != null).map(k => [k, x.payload[k]])),
      })),
    };
  }

  // ── GET /partner/centre/terms ────────────────────────────────────────────
  async function terms(claims) {
    if (!on('centre')) return off();
    const w = await who(claims);
    if (w.error) return w;
    const policy = on('billing') ? await B.policyAt(now()) : null;
    const rules = policy?.rules ?? null;
    return {
      status: 200, isTestData: true,
      // The texts are drafts until Tanzanian counsel approves them: shown for information; nothing is accepted here.
      legalStatus: 'draft_pending_counsel', acceptanceRequired: false,
      policy: rules ? {
        version: policy.version, trialDays: n(rules.trialDays), graceDays: n(rules.graceDays), pastDueDays: n(rules.pastDueDays), renewalLeadDays: n(rules.renewalLeadDays),
        invoiceDueDays: n(rules.invoiceDueDays), downgrade: rules.downgrade, cancellation: rules.cancellation, upgrade: rules.upgrade, proration: rules.proration,
        earlyRenewal: rules.earlyRenewal, timezone: rules.timezone, usagePeriod: rules.usagePeriod ?? 'calendar_month',
      } : null,
      credit: { cash: false, withdrawable: false, appliedBy: 'fitflex_finance', usableFor: 'future_fitflex_invoices' },
      verification: { manual: 'checked_by_finance_then_approved_by_a_second_person', automated: on('checkout') ? 'held_for_two_people_until_provider_attestation' : 'not_available' },
      disputes: { usage: 'raise_from_usage_event', billing: 'enquiry', financeRecordsChangedBy: 'fitflex_only' },
      documents: { invoices: DOCUMENT_CLASS, notice: TEST_DOCUMENT_NOTICE, fiscalReceipts: 'not_issued' },
    };
  }

  // ── Enquiries (P6f) ──────────────────────────────────────────────────────
  const enquiryRef = () => `ENQ-${randomBytes(5).toString('base64url').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 7).padEnd(7, 'X')}`;
  const enquiryShape = (e, messages = null, { admin = false } = {}) => ({
    id: e.id, reference: e.reference, category: e.category, relatedType: e.relatedType ?? null, relatedId: e.relatedId ?? null, status: e.status,
    // P6.1 §7: payment and invoice problems go to finance first (the admin queue lists them first); others to support.
    queue: FINANCIAL_ENQUIRY_CATEGORIES.includes(e.category) ? 'finance' : 'support',
    createdAt: iso(e.createdAt), updatedAt: iso(e.updatedAt), closedAt: iso(e.closedAt), isTest: true,
    ...(admin ? { billingAccountId: e.billingAccountId, createdBy: e.createdBy, closedBy: e.closedBy ?? null } : {}),
    // P7.0 closure §6: FitFlex's internal priority and response target. Staff only; never in a partner view.
    ...(admin && e.__target ? { internal: { ...e.__target, prioritySetBy: e.internalPrioritySetBy ?? null, prioritySetAt: iso(e.internalPrioritySetAt) } } : {}),
    // Staff identities stay inside FitFlex: a partner sees "FitFlex" as the author of a reply.
    ...(messages ? { messages: messages.map(m => ({ id: m.id, author: m.authorRole, ...(admin ? { authorId: m.authorId } : {}), body: m.body, createdAt: iso(m.createdAt) })) } : {}),
  });
  const cleanBody = v => (typeof v === 'string' ? v.trim().replace(/\s+\n/g, '\n').slice(0, 2000) : '');
  /** The related record must be the caller's own (an id of another account reads as not found). */
  async function ownsRelated(accountId, type, id) {
    const table = { invoice: 'PartnerInvoice', payment_attempt: 'PartnerPaymentAttempt', payment_notice: 'PartnerPaymentNotice', addon: 'PartnerAddOnInstance', subscription: 'PartnerSubscription', usage_event: 'PartnerUsageEvent' }[type];
    if (!table || !(await db.schema.hasTable(table))) return false;
    const row = await db(table).where({ id }).first('billingAccountId').catch(() => null);
    return Boolean(row && row.billingAccountId === accountId);
  }
  async function createEnquiry(claims, body = {}) {
    if (!on('centre')) return off();
    const w = await who(claims);
    const denied = ownerOnly(w);
    if (denied) return denied;
    if (!ENQUIRY_CATEGORIES.includes(body.category)) return fail('invalid_field', 400, { field: 'category', allowed: ENQUIRY_CATEGORIES });
    const message = cleanBody(body.message);
    if (message.length < 10) return fail('invalid_field', 400, { field: 'message', min: 10, max: 2000 });
    const relatedType = body.relatedType ?? null; const relatedId = body.relatedId ?? null;
    if ((relatedType == null) !== (relatedId == null)) return fail('invalid_field', 400, { field: 'relatedId' });
    if (relatedType != null && !ENQUIRY_RELATED.includes(relatedType)) return fail('invalid_field', 400, { field: 'relatedType', allowed: ENQUIRY_RELATED });
    // P6 security review L-2: no billing-account rows are created while PARTNER_BILLING is off.
    if (!w.account && !on('billing')) return fail('billing_not_available', 409);
    return db.transaction(async (trx) => {
      const account = w.account || await B.ensureAccount(trx, w.subject.subjectType, w.subject.subjectId, claims.sub);
      // Serialise per account so two requests at once cannot pass the open-enquiry cap together.
      await trx('PartnerBillingAccount').where({ id: account.id }).forUpdate().first('id');
      if (relatedType && !(await ownsRelated(account.id, relatedType, String(relatedId)))) return fail('not_found', 404);
      const limits = supportLimits();
      const openRows = await trx('PartnerBillingEnquiry').where({ billingAccountId: account.id }).whereIn('status', ['open', 'answered']).select('id', 'reference', 'category', 'relatedType', 'relatedId');
      // P6.1 §7: the same question about the same record is answered in its existing case. The partner is pointed to it
      // (its reference and id), so nothing in the history is hidden and nothing is asked twice.
      const same = openRows.find(e => e.category === body.category && (e.relatedType ?? null) === relatedType && (e.relatedId ?? null) === (relatedId == null ? null : String(relatedId)));
      if (same) return fail('duplicate_enquiry', 409, { enquiryId: same.id, reference: same.reference });
      // Ordinary enquiries: at most 5 open per account. Payment and invoice problems are never stopped by that limit;
      // they have their own, higher safeguard against abuse.
      const financial = FINANCIAL_ENQUIRY_CATEGORIES.includes(body.category);
      const counted = openRows.filter(e => FINANCIAL_ENQUIRY_CATEGORIES.includes(e.category) === financial).length;
      const max = financial ? limits.openFinancialEnquiries : limits.openOrdinaryEnquiries;
      // P7.0 §5 (owner, 24 Dec 2026): at the financial limit, a genuine NEW payment discrepancy is never turned away. One
      // about a specific invoice or payment of the partner's own that has no open case (duplicates were answered above)
      // is accepted as an escalation; the number of such records bounds it. Anything else is pointed to the open cases,
      // whose full history stays readable and open to follow-ups.
      const openFinancial = () => openRows.filter(e => FINANCIAL_ENQUIRY_CATEGORIES.includes(e.category)).map(e => ({ enquiryId: e.id, reference: e.reference }));
      const escalated = financial && counted >= max && relatedType != null;
      if (counted >= max && !escalated) return fail(financial ? 'too_many_open_financial_enquiries' : 'too_many_open_enquiries', 409, { max, ...(financial ? { openFinancialEnquiries: openFinancial(), escalation: 'name_the_invoice_or_payment' } : { financialCategoriesStillOpen: FINANCIAL_ENQUIRY_CATEGORIES }) });
      const at = now(); const id = B.uid('penq');
      await trx('PartnerBillingEnquiry').insert({ id, reference: enquiryRef(), billingAccountId: account.id, category: body.category, relatedType, relatedId: relatedId == null ? null : String(relatedId),
        status: 'open', createdBy: claims.sub, createdAt: at, updatedAt: at, isTest: true });
      await trx('PartnerBillingEnquiryMessage').insert({ id: B.uid('penm'), enquiryId: id, authorRole: 'partner', authorId: claims.sub, body: message, createdAt: at });
      await B.event(trx, { kind: 'billing_enquiry_opened', billingAccountId: account.id, refType: 'billing_enquiry', refId: id, actor: claims.sub, data: { category: body.category, relatedType, ...(escalated ? { escalatedOverLimit: true } : {}) } });
      const row = await trx('PartnerBillingEnquiry').where({ id }).first();
      return { status: 201, ...(escalated ? { escalated: true } : {}), enquiry: enquiryShape(row, await trx('PartnerBillingEnquiryMessage').where({ enquiryId: id }).orderBy('createdAt')) };
    });
  }
  async function myEnquiries(claims) {
    if (!on('centre')) return off();
    const w = await who(claims);
    const denied = ownerOnly(w);
    if (denied) return denied;
    if (!w.account) return { status: 200, isTestData: true, enquiries: [] };
    const rows = await db('PartnerBillingEnquiry').where({ billingAccountId: w.account.id }).orderBy('createdAt', 'desc').limit(100);
    return { status: 200, isTestData: true, enquiries: rows.map(e => enquiryShape(e)) };
  }
  async function myEnquiry(claims, id) {
    if (!on('centre')) return off();
    const w = await who(claims);
    const denied = ownerOnly(w);
    if (denied) return denied;
    const e = w.account ? await db('PartnerBillingEnquiry').where({ id, billingAccountId: w.account.id }).first() : null;
    if (!e) return fail('not_found', 404);
    return { status: 200, enquiry: enquiryShape(e, await db('PartnerBillingEnquiryMessage').where({ enquiryId: id }).orderBy('createdAt')) };
  }
  async function addMessage({ id, body, actor, role, billingAccountId = null }) {
    const text = cleanBody(body);
    if (text.length < 2) return fail('invalid_field', 400, { field: 'message', min: 2, max: 2000 });
    return db.transaction(async (trx) => {
      const e = await trx('PartnerBillingEnquiry').where({ id }).forUpdate().first();
      if (!e || (billingAccountId && e.billingAccountId !== billingAccountId)) return fail('not_found', 404);
      if (e.status === 'closed') return fail('enquiry_closed', 409);
      // P6 security review L-2 (technical safeguards, not policy): a partner may add up to 3 messages in a row before
      // FitFlex answers, and an enquiry holds at most 50 messages.
      if (role === 'partner') {
        const msgs = await trx('PartnerBillingEnquiryMessage').where({ enquiryId: id }).orderBy('createdAt', 'desc').select('authorRole');
        const limits = supportLimits();
        if (msgs.length >= limits.messagesPerEnquiry) return fail('enquiry_message_limit', 409, { max: limits.messagesPerEnquiry });
        let run = 0; for (const m of msgs) { if (m.authorRole !== 'partner') break; run += 1; }
        if (run >= limits.consecutivePartnerMessages) return fail('awaiting_fitflex_reply', 409, { max: limits.consecutivePartnerMessages });
      }
      const at = now();
      await trx('PartnerBillingEnquiryMessage').insert({ id: B.uid('penm'), enquiryId: id, authorRole: role, authorId: actor, body: text, createdAt: at });
      await trx('PartnerBillingEnquiry').where({ id }).update({ status: role === 'fitflex' ? 'answered' : 'open', updatedAt: at });
      await B.event(trx, { kind: role === 'fitflex' ? 'billing_enquiry_answered' : 'billing_enquiry_followed_up', billingAccountId: e.billingAccountId, refType: 'billing_enquiry', refId: id, actor });
      return { status: 200, enquiry: enquiryShape(await trx('PartnerBillingEnquiry').where({ id }).first(), await trx('PartnerBillingEnquiryMessage').where({ enquiryId: id }).orderBy('createdAt'), { admin: role === 'fitflex' }) };
    });
  }
  async function replyAsPartner(claims, id, body) {
    if (!on('centre')) return off();
    const w = await who(claims);
    const denied = ownerOnly(w);
    if (denied) return denied;
    if (!w.account) return fail('not_found', 404);
    const out = await addMessage({ id, body: body?.message, actor: claims.sub, role: 'partner', billingAccountId: w.account.id });
    if (out.error) return out;
    return myEnquiry(claims, id);
  }
  // Admin (`partner_billing`): read, reply, close. A reply or a close changes no financial record.
  // ── Billing-account setup (P6.1 §6) ─────────────────────────────────────
  // The partner gives business billing details; finance approves or asks for a correction. Approval files the existing
  // two-person tax_jurisdiction_change request for a requested jurisdiction (never inferred from location; only approved
  // tax configurations can be named). Nothing here changes a tax setting, an invoice or a subscription by itself.
  const setupRef = () => `SET-${randomBytes(5).toString('base64url').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 7).padEnd(7, 'X')}`;
  const SETUP_STATES = Object.freeze({ none: 'not_started', submitted: 'pending_review', correction_required: 'correction_required', approved: 'approved' });
  const setupShape = (r, { admin = false } = {}) => (r ? {
    id: r.id, reference: r.reference, state: SETUP_STATES[r.status] ?? r.status, legalName: r.legalName, tradingName: r.tradingName ?? null, tin: r.tin ?? null, vrn: r.vrn ?? null,
    addressLine: r.addressLine, region: r.region, country: r.country, requestedJurisdiction: r.requestedJurisdiction ?? null, submittedAt: iso(r.submittedAt), reviewedAt: iso(r.reviewedAt),
    correctionReason: r.correctionReason ?? null, isTest: true,
    ...(admin ? { billingAccountId: r.billingAccountId, submittedBy: r.submittedBy, reviewedBy: r.reviewedBy ?? null, jurisdictionRequestId: r.jurisdictionRequestId ?? null, status: r.status } : {}),
  } : null);
  const approvedJurisdictions = async () => (await db('PartnerTaxPolicyVersion').distinct('jurisdiction').orderBy('jurisdiction')).map(r => r.jurisdiction).filter(Boolean);
  async function setupOf(accountId) {
    if (!accountId || !(await db.schema.hasTable('PartnerBillingSetup'))) return { latest: null, approved: null };
    const rows = await db('PartnerBillingSetup').where({ billingAccountId: accountId }).orderBy('createdAt', 'desc').limit(20);
    return { latest: rows[0] ?? null, approved: rows.find(r => r.status === 'approved') ?? null };
  }
  async function taxConfigured(account) {
    if (!account) return false;
    return Boolean(await B.jurisdictionAt(account, now(), db));
  }
  async function usageScopeView(scope) {
    const ids = [...scope.gymIds, ...scope.excluded.map(e => e.gymId)];
    const names = new Map((await db('Gym').whereIn('id', ids).select('id', 'name')).map(g => [g.id, g.name]));
    return {
      eligibleGyms: scope.gymIds.map(id => ({ id, name: names.get(id) ?? null })),
      excludedGyms: scope.excluded.map(e => ({ id: e.gymId, name: names.get(e.gymId) ?? null, reason: e.reason })),
    };
  }
  /** GET /partner/centre/billing-setup: the caller's setup state, what they sent, and whether a tax configuration applies. */
  async function billingSetup(claims) {
    if (!on('centre')) return off();
    const w = await who(claims);
    const denied = ownerOnly(w);
    if (denied) return denied;
    const { latest, approved } = await setupOf(w.account?.id);
    return {
      status: 200, isTestData: true, state: latest ? SETUP_STATES[latest.status] : SETUP_STATES.none,
      current: setupShape(latest), approved: approved && approved.id !== latest?.id ? setupShape(approved) : null,
      taxConfigured: await taxConfigured(w.account), jurisdictions: await approvedJurisdictions(),
      // Operational access never depends on this: a partner without setup keeps the Free plan and every operational feature.
      operationalAccess: 'unchanged', canSubmit: on('billing') && latest?.status !== 'submitted',
    };
  }
  const setupText = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
  /** POST /partner/centre/billing-setup: submit (or resubmit after a correction) the business billing details. */
  async function submitBillingSetup(claims, body = {}) {
    if (!on('centre')) return off();
    const w = await who(claims);
    const denied = ownerOnly(w);
    if (denied) return denied;
    if (!on('billing')) return fail('billing_not_available', 409);
    const legalName = setupText(body.legalName, 200); const tradingName = setupText(body.tradingName, 200) || null;
    const addressLine = setupText(body.addressLine, 300); const region = setupText(body.region, 80);
    const tinRaw = setupText(body.tin, 20).replace(/[\s-]/g, ''); const vrn = setupText(body.vrn, 20) || null;
    if (legalName.length < 2) return fail('invalid_field', 400, { field: 'legalName' });
    if (addressLine.length < 3) return fail('invalid_field', 400, { field: 'addressLine' });
    if (region.length < 2) return fail('invalid_field', 400, { field: 'region' });
    if (tinRaw && !/^[0-9]{9}$/.test(tinRaw)) return fail('invalid_field', 400, { field: 'tin' });
    if (vrn && vrn.length < 5) return fail('invalid_field', 400, { field: 'vrn' });
    const requestedJurisdiction = body.requestedJurisdiction == null || body.requestedJurisdiction === '' ? null : String(body.requestedJurisdiction);
    // Only an approved tax configuration may be named; "not sure" is allowed and finance decides.
    if (requestedJurisdiction && !(await approvedJurisdictions()).includes(requestedJurisdiction)) return fail('invalid_field', 400, { field: 'requestedJurisdiction' });
    return db.transaction(async (trx) => {
      const account = w.account || await B.ensureAccount(trx, w.subject.subjectType, w.subject.subjectId, claims.sub);
      await trx('PartnerBillingAccount').where({ id: account.id }).forUpdate().first('id');
      const open = await trx('PartnerBillingSetup').where({ billingAccountId: account.id }).whereIn('status', ['submitted', 'correction_required']).first();
      if (open?.status === 'submitted') return fail('setup_under_review', 409, { reference: open.reference });
      const at = now();
      // A correction is answered by a new submission; the asked-for correction stays in the history.
      if (open) await trx('PartnerBillingSetup').where({ id: open.id }).update({ status: 'superseded', updatedAt: at });
      const id = B.uid('pset');
      await trx('PartnerBillingSetup').insert({ id, reference: setupRef(), billingAccountId: account.id, status: 'submitted', legalName, tradingName, tin: tinRaw || null, vrn, addressLine, region,
        requestedJurisdiction, submittedBy: claims.sub, submittedAt: at, createdAt: at, updatedAt: at, isTest: true });
      await B.event(trx, { kind: 'billing_setup_submitted', billingAccountId: account.id, refType: 'billing_setup', refId: id, actor: claims.sub, data: { resubmission: Boolean(open) } });
      return { status: 201, setup: setupShape(await trx('PartnerBillingSetup').where({ id }).first()) };
    });
  }
  async function adminBillingSetups({ status = 'submitted', limit = 100 } = {}) {
    if (!on('centre')) return off();
    if (!(await db.schema.hasTable('PartnerBillingSetup'))) return { status: 200, isTestData: true, setups: [] };
    const q = db('PartnerBillingSetup').orderBy('submittedAt', 'asc').limit(Math.min(Math.max(Number(limit) || 100, 1), 200));
    if (status === 'needs_filing') {
      // P7.0 L-3 reconciliation: approved details that asked for a tax configuration nobody has filed yet.
      // Independent re-review L-a: a linked request that was rejected or cancelled leaves nothing filed, so it counts too.
      q.where({ status: 'approved' }).whereNotNull('requestedJurisdiction').where(w => w.whereNull('jurisdictionRequestId')
        .orWhereNotExists(db('PartnerFinancialRequest').whereRaw('"PartnerFinancialRequest".id = "PartnerBillingSetup"."jurisdictionRequestId"').whereIn('status', ['pending', 'approved']).select(db.raw('1'))));
    } else if (status !== 'all') {
      if (!['submitted', 'correction_required', 'approved', 'superseded'].includes(status)) return fail('invalid_filter', 400, { field: 'status' });
      q.where({ status });
    }
    const rows = await q;
    const views = rows.length ? await B.accountViews([...new Set(rows.map(r => r.billingAccountId))]) : new Map();
    return { status: 200, isTestData: true, setups: rows.map(r => ({ ...setupShape(r, { admin: true }), partner: views.get(r.billingAccountId) ?? null })) };
  }
  async function reviewSetup(id, actor, decide) {
    if (!on('centre')) return off();
    return db.transaction(async (trx) => {
      const r = await trx('PartnerBillingSetup').where({ id: String(id || '') }).forUpdate().first();
      if (!r) return fail('not_found', 404);
      if (r.status !== 'submitted') return fail('setup_not_under_review', 409, { state: SETUP_STATES[r.status] ?? r.status });
      if (r.submittedBy === actor) return fail('reviewer_must_differ', 409);
      return decide(trx, r);
    });
  }
  /** Finance asks the partner to correct the details (the reason is shown to the partner). */
  async function adminSetupCorrection(id, body = {}, actor) {
    const reason = setupText(body.reason, 500);
    if (reason.length < 5) return fail('invalid_field', 400, { field: 'reason' });
    return reviewSetup(id, actor, async (trx, r) => {
      const at = now();
      await trx('PartnerBillingSetup').where({ id: r.id }).update({ status: 'correction_required', correctionReason: reason, reviewedBy: actor, reviewedAt: at, updatedAt: at });
      await B.event(trx, { kind: 'billing_setup_correction_required', billingAccountId: r.billingAccountId, refType: 'billing_setup', refId: r.id, actor, data: {} });
      return { status: 200, setup: setupShape(await trx('PartnerBillingSetup').where({ id: r.id }).first(), { admin: true }) };
    });
  }
  /**
   * Finance accepts the details. A requested jurisdiction that differs from the account's is filed as the existing
   * two-person tax_jurisdiction_change request (this reviewer is its maker; a second person approves it). Nothing else changes.
   */
  async function adminSetupApprove(id, actor, { canFileJurisdiction = false } = {}) {
    const out = await reviewSetup(id, actor, async (trx, r) => {
      // P7.0 L-1 (owner decision 24 Dec 2026): anyone who owns the account may send billing details (preliminary
      // collection), but finance can only APPROVE them, and so file a tax configuration, for an account with explicit
      // billing authority. A gym owner needs a designation at one or more gyms; trainers and vendors are their own
      // account. The details stay "submitted" until then; invoices, obligations and enquiries are untouched.
      const account = await trx('PartnerBillingAccount').where({ id: r.billingAccountId }).first('subjectType', 'subjectId');
      if (account?.subjectType === 'gym_owner' && typeof plans.authorityGuard === 'function') {
        const denied = await plans.authorityGuard({ self: true, subjectType: account.subjectType, subjectId: account.subjectId }, { usageOnly: true })(trx);
        if (denied) return fail('billing_authority_required', 409, { reason: denied.error });
      }
      const at = now();
      await trx('PartnerBillingSetup').where({ billingAccountId: r.billingAccountId, status: 'approved' }).update({ status: 'superseded', updatedAt: at });
      await trx('PartnerBillingSetup').where({ id: r.id }).update({ status: 'approved', reviewedBy: actor, reviewedAt: at, updatedAt: at });
      await B.event(trx, { kind: 'billing_setup_approved', billingAccountId: r.billingAccountId, refType: 'billing_setup', refId: r.id, actor, data: { requestedJurisdiction: r.requestedJurisdiction ?? null } });
      return { status: 200, row: r };
    });
    if (out.error) return out;
    // Independent re-review L-c: approval has committed; a filing failure is reported, not turned into a 503 (the
    // "Tax filing missing" list and the recovery route pick it up).
    const jurisdiction = await fileSetupJurisdiction(out.row.id, actor, { canFileJurisdiction }).catch((err) => {
      console.error('[partner-centre] setup jurisdiction filing failed:', err?.name || 'error');
      return { filed: false, reason: 'filing_failed' };
    });
    return { status: 200, setup: setupShape(await db('PartnerBillingSetup').where({ id: out.row.id }).first(), { admin: true }), jurisdiction };
  }

  /**
   * P7.0 L-3: file (or re-file) the tax configuration an approved setup asked for, idempotently. Approval and filing are
   * two steps, so a failed filing leaves the setup approved with nothing filed; this is the recovery, and approval uses it
   * too. One request per setup: a linked request that is still pending or approved is returned as it is, and a pending
   * request for the same account and jurisdiction (filed another way) is linked instead of creating a second one. The
   * setup row is locked for the whole check, so two finance people pressing at once file one request. Invoices already
   * issued keep the tax they were issued with: the jurisdiction change itself is the existing two-person request.
   * → { filed, reason?, requestId?, needsSecondApprover?, linked?, alreadyFiled? }
   */
  async function fileSetupJurisdiction(setupId, actor, { canFileJurisdiction = false } = {}) {
    return db.transaction(async (trx) => {
      const r = await trx('PartnerBillingSetup').where({ id: String(setupId || '') }).forUpdate().first();
      if (!r) return { filed: false, reason: 'not_found' };
      if (r.status !== 'approved') return { filed: false, reason: 'setup_not_approved' };
      if (!r.requestedJurisdiction) return { filed: false, reason: 'none_requested' };
      // Independent re-review L-b: one filing at a time per account (two setups of one account approved at once would
      // otherwise each miss the other's pending request). An advisory lock: the request is created on another connection.
      await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`partner-setup-jurisdiction:${r.billingAccountId}`]);
      const account = await trx('PartnerBillingAccount').where({ id: r.billingAccountId }).first();
      const current = await B.jurisdictionAt(account, now(), trx);
      if (r.requestedJurisdiction === current) return { filed: false, reason: 'already_applies' };
      if (r.jurisdictionRequestId) {
        const linked = await trx('PartnerFinancialRequest').where({ id: r.jurisdictionRequestId }).first('id', 'status');
        if (linked && ['pending', 'approved'].includes(linked.status)) return { filed: true, alreadyFiled: true, requestId: linked.id, needsSecondApprover: linked.status === 'pending' };
      }
      const pending = (await trx('PartnerFinancialRequest').where({ kind: 'tax_jurisdiction_change', billingAccountId: r.billingAccountId, status: 'pending' }).select('id', 'payload'))
        .find(x => (typeof x.payload === 'string' ? JSON.parse(x.payload) : x.payload)?.jurisdiction === r.requestedJurisdiction);
      if (pending) {
        await trx('PartnerBillingSetup').where({ id: r.id }).update({ jurisdictionRequestId: pending.id, updatedAt: now() });
        return { filed: true, linked: true, requestId: pending.id, needsSecondApprover: true };
      }
      if (!canFileJurisdiction) return { filed: false, reason: 'commercial_maker_required' };
      // Independent re-review M-3: the recovery route files a NEW tax request only for an account that has billing
      // authority now (a setup approved before L-1, or an owner who has since lost every designation, is refused).
      if (account?.subjectType === 'gym_owner' && typeof plans.authorityGuard === 'function') {
        const denied = await plans.authorityGuard({ self: true, subjectType: account.subjectType, subjectId: account.subjectId }, { usageOnly: true })(trx);
        if (denied) return { filed: false, reason: 'billing_authority_required' };
      }
      const req = await billing.createRequest({ kind: 'tax_jurisdiction_change', payload: { billingAccountId: r.billingAccountId, jurisdiction: r.requestedJurisdiction },
        reason: `Billing setup ${r.reference} approved by finance: requested tax configuration.`, actor });
      if (req.error) return { filed: false, reason: req.error };
      await trx('PartnerBillingSetup').where({ id: r.id }).update({ jurisdictionRequestId: req.request?.id ?? null, updatedAt: now() });
      await B.event(trx, { kind: 'billing_setup_jurisdiction_filed', billingAccountId: r.billingAccountId, refType: 'billing_setup', refId: r.id, actor, data: { requestId: req.request?.id ?? null } });
      return { filed: true, requestId: req.request?.id ?? null, needsSecondApprover: true };
    });
  }
  /** POST /admin/partner-billing/setups/:id/file-jurisdiction (P7.0 L-3): the recovery for a filing that did not happen. */
  async function adminSetupFileJurisdiction(id, actor, { canFileJurisdiction = false } = {}) {
    if (!on('centre')) return off();
    const jurisdiction = await fileSetupJurisdiction(id, actor, { canFileJurisdiction });
    if (jurisdiction.reason === 'not_found') return fail('not_found', 404);
    if (jurisdiction.reason === 'setup_not_approved') return fail('setup_not_approved', 409);
    return { status: 200, setup: setupShape(await db('PartnerBillingSetup').where({ id }).first(), { admin: true }), jurisdiction };
  }

  async function adminEnquiries({ status = null, limit = 100 } = {}) {
    if (!on('centre')) return off();
    // P6.1 §7: open payment and invoice problems first (escalated to finance), then the rest by last activity.
    // P7.0 closure §6: open enquiries in a priority class (set by staff, or suggested by the category) come first.
    const pri = ENQUIRY_PRIORITY_CLASSES.map(() => '?').join(',');
    const q = db('PartnerBillingEnquiry')
      .orderByRaw(`CASE WHEN status <> 'closed' AND ("internalPriority" IN (${pri}) OR ("internalPriority" IS NULL AND category IN ('unrecognised_payment','payment_not_confirmed'))) THEN 0 WHEN status <> 'closed' AND category IN (${FINANCIAL_ENQUIRY_CATEGORIES.map(() => '?').join(',')}) THEN 1 ELSE 2 END`, [...ENQUIRY_PRIORITY_CLASSES, ...FINANCIAL_ENQUIRY_CATEGORIES])
      .orderBy('updatedAt', 'desc').limit(Math.min(Math.max(Number(limit) || 100, 1), 200));
    if (status) {
      if (!['open', 'answered', 'closed'].includes(status)) return fail('invalid_filter', 400, { field: 'status' });
      q.where({ status });
    }
    const rows = await withTargets(await q);
    const views = rows.length ? await B.accountViews([...new Set(rows.map(r => r.billingAccountId))]) : new Map();
    return { status: 200, isTestData: true, enquiries: rows.map(e => ({ ...enquiryShape(e, null, { admin: true }), partner: views.get(e.billingAccountId) ?? null })) };
  }
  /** Adds each enquiry's internal target (FitFlex's first reply decides whether it was met). Staff views only. */
  async function withTargets(rows) {
    if (!rows.length) return rows;
    const first = await db('PartnerBillingEnquiryMessage').whereIn('enquiryId', rows.map(r => r.id)).where({ authorRole: 'fitflex' })
      .groupBy('enquiryId').select('enquiryId').min({ at: 'createdAt' });
    const by = new Map(first.map(r => [r.enquiryId, r.at]));
    return rows.map(r => ({ ...r, __target: enquiryTarget(r, by.get(r.id) ?? null) }));
  }
  /** POST /admin/partner-billing/enquiries/:id/priority (P7.0 closure §6): set FitFlex's internal priority. History kept. */
  async function adminSetPriority(id, body = {}, actor) {
    if (!on('centre')) return off();
    const priority = typeof body?.priority === 'string' ? body.priority : '';
    if (!ENQUIRY_PRIORITY_VALUES.includes(priority)) return fail('invalid_priority', 400, { allowed: ENQUIRY_PRIORITY_VALUES });
    const reason = cleanBody(body?.reason);
    if (reason.length < 5) return fail('reason_required', 400);
    return db.transaction(async (trx) => {
      const e = await trx('PartnerBillingEnquiry').where({ id }).forUpdate().first();
      if (!e) return fail('not_found', 404);
      if (e.status === 'closed') return fail('enquiry_closed', 409);
      const before = enquiryPriority(e);
      const at = now();
      await trx('PartnerBillingEnquiry').where({ id }).update({ internalPriority: priority, internalPrioritySetBy: actor, internalPrioritySetAt: at });
      await B.event(trx, { kind: 'billing_enquiry_priority_set', billingAccountId: e.billingAccountId, refType: 'billing_enquiry', refId: id, actor, data: { from: before.priority, fromSource: before.source, to: priority, reason } });
      const [row] = await (async () => { const r = await trx('PartnerBillingEnquiry').where({ id }).first(); const m = await trx('PartnerBillingEnquiryMessage').where({ enquiryId: id, authorRole: 'fitflex' }).min({ at: 'createdAt' }).first(); return [{ ...r, __target: enquiryTarget(r, m?.at ?? null) }]; })();
      return { status: 200, enquiry: enquiryShape(row, null, { admin: true }) };
    });
  }
  async function adminEnquiry(id) {
    if (!on('centre')) return off();
    const [e] = await withTargets(await db('PartnerBillingEnquiry').where({ id }));
    if (!e) return fail('not_found', 404);
    const views = await B.accountViews([e.billingAccountId]);
    return { status: 200, enquiry: { ...enquiryShape(e, await db('PartnerBillingEnquiryMessage').where({ enquiryId: id }).orderBy('createdAt'), { admin: true }), partner: views.get(e.billingAccountId) ?? null } };
  }
  async function adminReply(id, body, actor) {
    if (!on('centre')) return off();
    return addMessage({ id, body: body?.message, actor, role: 'fitflex' });
  }
  async function adminClose(id, actor) {
    if (!on('centre')) return off();
    return db.transaction(async (trx) => {
      const e = await trx('PartnerBillingEnquiry').where({ id }).forUpdate().first();
      if (!e) return fail('not_found', 404);
      if (e.status === 'closed') return fail('enquiry_closed', 409);
      const at = now();
      await trx('PartnerBillingEnquiry').where({ id }).update({ status: 'closed', closedAt: at, closedBy: actor, updatedAt: at });
      await B.event(trx, { kind: 'billing_enquiry_closed', billingAccountId: e.billingAccountId, refType: 'billing_enquiry', refId: id, actor });
      return { status: 200, enquiry: enquiryShape(await trx('PartnerBillingEnquiry').where({ id }).first(), null, { admin: true }) };
    });
  }

  return {
    overview, entitlements, planCatalogue, preview, act, notifications, terms,
    createEnquiry, myEnquiries, myEnquiry, replyAsPartner, adminEnquiries, adminEnquiry, adminReply, adminClose, adminSetPriority,
    billingSetup, submitBillingSetup, adminBillingSetups, adminSetupCorrection, adminSetupApprove, adminSetupFileJurisdiction,
  };
}
