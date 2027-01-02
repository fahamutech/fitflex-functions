// Partner monetisation · P4 subscription lifecycle, the scheduled run and the revenue reports
// (docs/partner-billing-api.md §5–§7). Built on partner-billing-service.mjs.
//
// Date-aware and idempotent: every step is decided from the subscription's own dates (never from "when the
// job last ran"), written under a row lock, and keyed so a repeat, a concurrent run or a run after a missed
// schedule does the same thing once. Calendar rules: Africa/Dar_es_Salaam, anchor day kept across short months.
//
// Expiry returns a partner to the default plan by doing nothing else: the resolver ignores a subscription
// that is not live. No partner record, order, booking, check-in, settlement or payout is read or changed.
import { LIVE_SUBSCRIPTION_STATUSES, PARTNER_TYPE_OF_SUBJECT_TYPE, SUBJECT_TYPES } from '../shared/partner-plans.mjs';
import {
  BILLING_PERIODS, PERIOD_MONTHS, SUBSCRIPTION_TRANSITIONS, canTransition, periodEnd, addDays, invoiceBalance, ageingBucket, displayState,
  DOCUMENT_CLASS, TEST_DOCUMENT_NOTICE,
} from '../shared/partner-billing.mjs';
import { dateFilterError, parseDateFilter } from '../shared/date-filters.mjs';

const DAY_MS = 86_400_000;

export function createPartnerBillingLifecycle({ db, plans, billing, addOns = () => null, logger = console }) {
  const { issueIfStandard } = billing.internals;
  const { event, audit, notify, run, refuse, fail, off, uid, iso, n, str, pageSize, policyAt, priceFor, jurisdictionAt, syncDueJurisdictions, versionWithPlan, accountFrom, createCharge, draftInvoiceIn, draftOrJoin, issueIn, accountViews, creditBalance, heldCredit, spendableCredit, flags, now, SYSTEM } = billing.internals;
  const { subShape, chargeShape, invoiceShape, noticeShape, requestShape } = billing.shapes;

  async function sellable(planVersionId, billingPeriod, q) {
    const vp = typeof planVersionId === 'string' ? await versionWithPlan(planVersionId, q) : null;
    if (!vp) refuse('plan_version_not_found', 404);
    if ((vp.plan.purpose ?? 'operational') !== 'operational') refuse('simulation_plan', 409);
    if (vp.version.status !== 'approved' || vp.plan.status !== 'active') refuse('plan_version_not_approved', 409);
    if (!BILLING_PERIODS.includes(billingPeriod)) refuse('invalid_field', 400, { field: 'billingPeriod', allowed: BILLING_PERIODS });
    const price = await priceFor(planVersionId, billingPeriod, now(), q);
    if (!price) refuse('price_not_set', 409, { planVersionId, billingPeriod });
    return { ...vp, price };
  }
  // P7.0 L-2: an optional guard the caller passes (partner self-service) that re-reads billing authority inside this
  // transaction, after the account or subscription lock. Admin actions pass none and are unchanged.
  async function authorised(trx, authorize) {
    const denied = typeof authorize === 'function' ? await authorize(trx) : null;
    if (denied) refuse(denied.error, denied.status || 409);
  }
  // P7.0 final integration §2 (30 Dec 2026): an admin who starts a trial or a paid subscription for a gym owner is held to
  // the same billing authority (plans.commitmentAuthority, read here under the account lock and the gym billing-owner
  // locks). The partner_billing permission is not commercial ownership. Without the check available, nothing is created.
  const commitmentGuard = account => trx => (typeof plans?.commitmentAuthority === 'function'
    ? plans.commitmentAuthority(account.subjectType, account.subjectId, { trx })
    : { error: 'billing_authority_unavailable', status: 409 });
  // Independent re-review H-1: a guard is only ever a function passed by FitFlex code (the partner routes). Anything else,
  // such as a value an admin request body carries, never replaces the check.
  const guardOr = (authorize, fallback) => (typeof authorize === 'function' ? authorize : fallback);
  const accountOfSub = (trx, sub) => trx('PartnerBillingAccount').where({ id: sub.billingAccountId }).first('subjectType', 'subjectId');
  const liveSub = (q, accountId) => q('PartnerSubscription').where({ billingAccountId: accountId }).whereIn('status', LIVE_SUBSCRIPTION_STATUSES).forUpdate().first();
  async function move(trx, sub, to, patch, { actor = SYSTEM, kind, data = {} }) {
    if (!canTransition(sub.status, to)) throw new Error(`subscription ${sub.id}: ${sub.status} → ${to} is not a permitted transition`);
    const at = now();
    const [updated] = await trx('PartnerSubscription').where({ id: sub.id, status: sub.status }).update({ status: to, updatedAt: at, ...patch }).returning('*');
    if (!updated) return null;
    await event(trx, { kind: kind || `subscription_${to}`, billingAccountId: sub.billingAccountId, refType: 'subscription', refId: sub.id, actor, data: { from: sub.status, to, ...data } });
    return updated;
  }

  // ── Admin actions ────────────────────────────────────────────────────────
  /** One standard trial per billing account. No charge, no invoice. */
  async function startTrial({ subjectType, subjectId, planVersionId, billingPeriod, actor, source = 'admin', authorize = null }) {
    if (!flags.billing()) return off();
    const out = await run(async (trx) => {
      const account = await accountFrom(trx, { subjectType, subjectId }, actor);
      await authorised(trx, guardOr(authorize, commitmentGuard(account)));
      const policy = await policyAt(now(), trx);
      if (!policy) refuse('billing_policy_missing', 409);
      if (policy.rules.trialDays < 1) refuse('trials_not_offered', 409);
      await sellable(planVersionId, billingPeriod, trx);
      if (account.trialUsedAt) refuse('trial_already_used', 409, { trialUsedAt: iso(account.trialUsedAt) });
      if (await liveSub(trx, account.id)) refuse('subscription_exists', 409);
      // P6 security review M-3: a paid request waiting for payment would, once paid, collide with the trial (one live
      // subscription per account) and leave the money paid-but-unapplied. Withdraw the request first.
      if (await trx('PartnerSubscription').where({ billingAccountId: account.id, status: 'payment_pending' }).first('id')) refuse('payment_already_pending', 409);
      const at = now();
      const end = addDays(at, policy.rules.trialDays);
      const id = uid('psub');
      await trx('PartnerSubscription').insert({ id, billingAccountId: account.id, planVersionId, status: 'trialing', source: source === 'self' ? 'self' : 'admin', billingPeriod, currentPeriodStart: at, currentPeriodEnd: end, trialEndsAt: end, policyVersionId: policy.id, createdBy: actor, createdAt: at, updatedAt: at });
      await trx('PartnerBillingAccount').where({ id: account.id }).update({ trialUsedAt: at, updatedAt: at });
      await event(trx, { kind: 'trial_started', billingAccountId: account.id, refType: 'subscription', refId: id, actor, data: { planVersionId, trialEndsAt: iso(end), policyVersion: policy.version } });
      await audit(trx, { actor, action: 'partner_trial_started', target: id, after: { planVersionId, trialEndsAt: iso(end) } });
      return { status: 201, subscription: subShape(await trx('PartnerSubscription').where({ id }).first()) };
    });
    plans.invalidate?.();
    return out;
  }

  /**
   * A paid subscription request: a payment_pending subscription, its activation charge and a draft invoice.
   * Nothing is active until the invoice is settled by a verified, approved payment. With a live plan of a
   * lower rank this is an upgrade; with a higher or equal one it is refused (downgrades are scheduled).
   */
  async function subscribe({ subjectType, subjectId, planVersionId, billingPeriod, actor, source = 'admin', authorize = null }) {
    if (!flags.billing()) return off();
    const out = await run(async (trx) => {
      const account = await accountFrom(trx, { subjectType, subjectId }, actor);
      await authorised(trx, guardOr(authorize, commitmentGuard(account)));
      const policy = await policyAt(now(), trx);
      if (!policy) refuse('billing_policy_missing', 409);
      const target = await sellable(planVersionId, billingPeriod, trx);
      if (await trx('PartnerSubscription').where({ billingAccountId: account.id, status: 'payment_pending' }).first()) refuse('payment_already_pending', 409);
      const current = await liveSub(trx, account.id);
      if (current && current.status !== 'trialing') {
        const cur = await versionWithPlan(current.planVersionId, trx);
        if (cur.plan.id === target.plan.id) refuse('already_on_plan', 409);
        if (n(target.plan.rank) <= n(cur.plan.rank)) refuse('not_an_upgrade', 409, { hint: 'A lower plan is scheduled for the period end.' });
      }
      const at = now();
      const id = uid('psub');
      await trx('PartnerSubscription').insert({ id, billingAccountId: account.id, planVersionId, status: 'payment_pending', source: source === 'self' ? 'self' : 'admin', billingPeriod, policyVersionId: policy.id, replacesSubscriptionId: current?.id ?? null, createdBy: actor, createdAt: at, updatedAt: at });
      const sub = await trx('PartnerSubscription').where({ id }).first();
      const { charge } = await createCharge(trx, {
        account, sourceType: 'subscription_activation', sourceKey: `subscription:${id}:activation`, subscription: sub, planVersionId, planPriceId: target.price.id, billingPeriod,
        description: `TEST ${target.plan.name} plan, ${billingPeriod}`, quantity: 1, unitPriceTzs: n(target.price.priceTzs), actor, planRank: n(target.plan.rank),
      });
      await event(trx, { kind: 'subscription_requested', billingAccountId: account.id, refType: 'subscription', refId: id, actor, data: { planVersionId, billingPeriod, chargeId: charge.id, chargeStatus: charge.status, replaces: current?.id ?? null } });
      await audit(trx, { actor, action: 'partner_subscription_requested', target: id, after: { planVersionId, billingPeriod, chargeStatus: charge.status } });
      if (charge.status === 'waived') {
        // A commitment already gives this plan: there is nothing to sell. An exemption or a zero price: nothing to pay.
        if (charge.statusReason === 'commitment') refuse('covered_by_commercial_arrangement', 409, { arrangementId: charge.commercialSource?.decidedBy ?? null });
        const anchorDay = new Date(at.getTime() + 3 * 3_600_000).getUTCDate();
        if (current) await trx('PartnerSubscription').where({ id: current.id }).update({ status: 'cancelled', cancelledAt: at, endReason: 'replaced', updatedAt: at });
        await trx('PartnerSubscription').where({ id }).update({ status: 'active', currentPeriodStart: at, currentPeriodEnd: periodEnd(at, billingPeriod, anchorDay), anchorDay, updatedAt: at });
        await trx('PartnerCharge').where({ id: charge.id }).update({ appliedAt: at, periodStart: at, periodEnd: periodEnd(at, billingPeriod, anchorDay), updatedAt: at });
        await event(trx, { kind: 'subscription_activated', billingAccountId: account.id, refType: 'subscription', refId: id, actor, data: { without: 'payment', reason: charge.statusReason } });
        return { status: 201, subscription: subShape(await trx('PartnerSubscription').where({ id }).first()), charge: chargeShape(charge), invoice: null };
      }
      if (charge.status === 'held') return { status: 201, subscription: subShape(sub), charge: chargeShape(charge), invoice: null, held: true };
      let invoice = await draftInvoiceIn(trx, { account, chargeIds: [charge.id], actor, subscriptionId: id });
      // P6.1 §5: a partner's own standard request is issued at once when PARTNER_BILLING_STANDARD_AUTO_ISSUE is on (off).
      let autoIssue = null;
      if (source === 'self' && typeof issueIfStandard === 'function') ({ invoice, ...autoIssue } = await issueIfStandard(trx, invoice, { actor }));
      return { status: 201, subscription: subShape(sub), charge: chargeShape(await trx('PartnerCharge').where({ id: charge.id }).first()), invoice: invoiceShape(invoice, at), ...(autoIssue ? { autoIssue } : {}) };
    });
    plans.invalidate?.();
    return out;
  }

  /** Cancel at the period end (the plan keeps running until then). A request that was never paid ends now. */
  async function cancel({ id, reason, actor, authorize = null }) {
    if (!flags.billing()) return off();
    const why = str(reason);
    if (!why || why.length < 5) return fail('reason_required', 400);
    const out = await run(async (trx) => {
      const sub = await trx('PartnerSubscription').where({ id }).forUpdate().first();
      if (!sub) refuse('not_found', 404);
      await authorised(trx, authorize);
      const at = now();
      if (sub.status === 'payment_pending') {
        const invoice = await trx('PartnerInvoice').where({ subscriptionId: id }).whereNot({ status: 'void' }).forUpdate().first();
        if (invoice && invoice.status !== 'draft') refuse('invoice_open', 409, { invoiceId: invoice.id, hint: 'Void the invoice by request first.' });
        if (invoice) {
          await trx('PartnerInvoiceLine').where({ invoiceId: invoice.id }).delete();
          await trx('PartnerCharge').where({ invoiceId: invoice.id }).update({ status: 'cancelled', statusReason: 'subscription_cancelled', invoiceId: null, updatedAt: at });
          await trx('PartnerInvoice').where({ id: invoice.id }).delete();
        }
        await trx('PartnerCharge').where({ subscriptionId: id }).whereIn('status', ['pending', 'held']).update({ status: 'cancelled', statusReason: 'subscription_cancelled', updatedAt: at });
        const moved = await move(trx, sub, 'cancelled', { cancelledAt: at, cancelReason: why, endReason: 'withdrawn' }, { actor });
        await audit(trx, { actor, action: 'partner_subscription_cancelled', target: id, reason: why });
        return { status: 200, subscription: subShape(moved) };
      }
      if (!['active', 'trialing'].includes(sub.status)) refuse('not_cancellable', 409, { subscriptionStatus: sub.status });
      if (sub.cancelAtPeriodEnd) refuse('already_scheduled', 409);
      const [updated] = await trx('PartnerSubscription').where({ id }).update({ cancelAtPeriodEnd: true, cancelReason: why, updatedAt: at }).returning('*');
      await event(trx, { kind: 'cancellation_scheduled', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: id, actor, data: { at: iso(sub.currentPeriodEnd) } });
      await audit(trx, { actor, action: 'partner_subscription_cancellation_scheduled', target: id, reason: why });
      await notify(trx, { billingAccountId: sub.billingAccountId, template: 'subscription_changed', key: `cancel:${id}:${iso(sub.currentPeriodEnd)}`, payload: { subscriptionId: id, change: 'cancellation_scheduled', at: iso(sub.currentPeriodEnd) } });
      return { status: 200, subscription: subShape(updated) };
    });
    plans.invalidate?.();
    return out;
  }
  async function resume({ id, actor, authorize = null }) {
    if (!flags.billing()) return off();
    return run(async (trx) => {
      const sub = await trx('PartnerSubscription').where({ id }).forUpdate().first();
      if (!sub) refuse('not_found', 404);
      // Withdrawing a booked cancellation renews a commitment (re-review M-2): the same authority as the partner's own.
      await authorised(trx, guardOr(authorize, commitmentGuard(await accountOfSub(trx, sub))));
      if (!['active', 'trialing'].includes(sub.status) || !sub.cancelAtPeriodEnd) refuse('nothing_to_resume', 409);
      if (new Date(sub.currentPeriodEnd) <= now()) refuse('period_already_ended', 409);
      const [updated] = await trx('PartnerSubscription').where({ id }).update({ cancelAtPeriodEnd: false, cancelReason: null, updatedAt: now() }).returning('*');
      await event(trx, { kind: 'cancellation_withdrawn', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: id, actor });
      await audit(trx, { actor, action: 'partner_subscription_resumed', target: id });
      return { status: 200, subscription: subShape(updated) };
    });
  }
  /** Book a lower plan for the period end (null clears it). An upgrade is `subscribe`: it needs a verified payment. */
  async function scheduleChange({ id, planVersionId, actor, authorize = null }) {
    if (!flags.billing()) return off();
    return run(async (trx) => {
      const sub = await trx('PartnerSubscription').where({ id }).forUpdate().first();
      if (!sub) refuse('not_found', 404);
      // Booking a lower plan reduces; clearing a booked downgrade keeps the higher price (re-review M-2): authority needed.
      await authorised(trx, guardOr(authorize, planVersionId == null ? commitmentGuard(await accountOfSub(trx, sub)) : null));
      if (sub.status !== 'active') refuse('subscription_not_active', 409, { subscriptionStatus: sub.status });
      if (planVersionId == null) {
        const [cleared] = await trx('PartnerSubscription').where({ id }).update({ pendingPlanVersionId: null, updatedAt: now() }).returning('*');
        await event(trx, { kind: 'scheduled_change_cleared', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: id, actor });
        return { status: 200, subscription: subShape(cleared) };
      }
      const target = await versionWithPlan(String(planVersionId), trx);
      const cur = await versionWithPlan(sub.planVersionId, trx);
      if (!target || target.plan.partnerType !== cur.plan.partnerType) refuse('plan_version_not_found', 404);
      if ((target.plan.purpose ?? 'operational') !== 'operational') refuse('simulation_plan', 409);
      if (target.version.status !== 'approved') refuse('plan_version_not_approved', 409);
      if (n(target.plan.rank) >= n(cur.plan.rank)) refuse('not_a_downgrade', 409, { hint: 'A higher plan needs a verified payment.' });
      const [updated] = await trx('PartnerSubscription').where({ id }).update({ pendingPlanVersionId: target.version.id, updatedAt: now() }).returning('*');
      await event(trx, { kind: 'downgrade_scheduled', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: id, actor, data: { to: target.version.id, at: iso(sub.currentPeriodEnd) } });
      await audit(trx, { actor, action: 'partner_subscription_change_scheduled', target: id, after: { pendingPlanVersionId: target.version.id } });
      await notify(trx, { billingAccountId: sub.billingAccountId, template: 'subscription_changed', key: `downgrade:${id}:${target.version.id}`, payload: { subscriptionId: id, change: 'downgrade_scheduled', at: iso(sub.currentPeriodEnd) } });
      return { status: 200, subscription: subShape(updated) };
    });
  }
  /** Which agreement version a subscription was accepted under. The text itself is counsel's; only the reference is kept. */
  async function recordAgreement({ subscriptionId, agreementVersion, termsRef, refundPolicyRef, acceptedAt, acceptedBy, actor }) {
    if (!flags.billing()) return off();
    const version = str(agreementVersion, 40); const terms = str(termsRef, 300); const by = str(acceptedBy, 120);
    const at = acceptedAt ? new Date(acceptedAt) : null;
    if (!version) return fail('invalid_field', 400, { field: 'agreementVersion' });
    if (!terms) return fail('invalid_field', 400, { field: 'termsRef' });
    if (!by) return fail('invalid_field', 400, { field: 'acceptedBy' });
    if (!at || Number.isNaN(+at) || at > addDays(now(), 1)) return fail('invalid_field', 400, { field: 'acceptedAt' });
    return run(async (trx) => {
      const sub = await trx('PartnerSubscription').where({ id: subscriptionId }).first();
      if (!sub) refuse('not_found', 404);
      const account = await trx('PartnerBillingAccount').where({ id: sub.billingAccountId }).first();
      const jurisdiction = await jurisdictionAt(account, now(), trx);
      const tax = jurisdiction ? await trx('PartnerTaxPolicyVersion').where({ jurisdiction }).orderBy('version', 'desc').first() : null;
      const id = uid('psa');
      const rows = await trx('PartnerSubscriptionAgreement').insert({ id, billingAccountId: sub.billingAccountId, subscriptionId, agreementVersion: version, termsRef: terms, planVersionId: sub.planVersionId, refundPolicyRef: str(refundPolicyRef, 300), taxPolicyVersionId: tax?.id ?? null, acceptedAt: at, acceptedBy: by, effectiveAt: sub.currentPeriodStart || at, recordedBy: actor }).onConflict(['subscriptionId', 'agreementVersion']).ignore().returning('id');
      if (!rows.length) refuse('agreement_already_recorded', 409);
      await event(trx, { kind: 'agreement_recorded', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: subscriptionId, actor, data: { agreementVersion: version, termsRef: terms } });
      return { status: 201, agreement: { id, subscriptionId, agreementVersion: version, termsRef: terms, refundPolicyRef: str(refundPolicyRef, 300), acceptedAt: iso(at), acceptedBy: by, planVersionId: sub.planVersionId, taxPolicyVersionId: tax?.id ?? null } };
    });
  }
  const FINANCIAL_ACTIVITY_TABLES = ['PartnerPaymentNotice', 'PartnerCreditEntry', 'PartnerCreditNote', 'PartnerFinancialAdjustment',
    'PartnerCharge', 'PartnerAddOnOrder', 'PartnerUsageRating', 'PartnerUsageReservation', 'PartnerUsagePack'];
  async function setTaxJurisdiction({ billingAccountId, subjectType, subjectId, jurisdiction, actor }) {
    if (!flags.billing()) return off();
    const j = jurisdiction == null ? null : str(jurisdiction, 40);
    return run(async (trx) => {
      const account = await accountFrom(trx, { billingAccountId, subjectType, subjectId }, actor);
      if (j && !(await trx('PartnerTaxPolicyVersion').where({ jurisdiction: j }).first())) refuse('tax_configuration_missing', 409, { jurisdiction: j });
      // P5c gate (review R-10): one person only sets the FIRST jurisdiction of an account that has no issued invoice. Any
      // change after that needs a second person (request kind tax_jurisdiction_change), with a reason and an effective date.
      await trx('PartnerBillingAccount').where({ id: account.id }).forUpdate().first('id');
      if ((account.taxJurisdiction ?? null) === j) return { status: 200, billingAccountId: account.id, taxJurisdiction: j, unchanged: true };
      // Owner 2026-12-16 (§8): one person may set the first jurisdiction only before ANY financial activity exists on the
      // account: an issued invoice, a payment notice, credit, a credit note, an adjustment, a charge, an add-on order or
      // usage that was rated, reserved or bought. Draft invoices and subscriptions alone are not financial activity.
      let issued = await trx('PartnerInvoice').where({ billingAccountId: account.id }).whereNot({ status: 'draft' }).first('id');
      for (const t of FINANCIAL_ACTIVITY_TABLES) {
        if (issued) break;
        if (await trx.schema.hasTable(t)) issued = await trx(t).where({ billingAccountId: account.id }).first('billingAccountId');
      }
      const hasHistory = await trx.schema.hasTable('PartnerTaxJurisdictionAssignment');
      const history = hasHistory ? await trx('PartnerTaxJurisdictionAssignment').where({ billingAccountId: account.id }).first('id') : null;
      if (account.taxJurisdiction || issued || history || !j) refuse('tax_jurisdiction_needs_approval', 409, { requestKind: 'tax_jurisdiction_change' });
      if (hasHistory) await trx('PartnerTaxJurisdictionAssignment').insert({ id: uid('pta'), billingAccountId: account.id, jurisdiction: j, previousJurisdiction: null, effectiveFrom: new Date(0), source: 'initial', requestedBy: actor, isTest: true });
      await trx('PartnerBillingAccount').where({ id: account.id }).update({ taxJurisdiction: j, updatedAt: now() });
      await event(trx, { kind: 'tax_jurisdiction_set', billingAccountId: account.id, refType: 'billing_account', refId: account.id, actor, data: { before: account.taxJurisdiction ?? null, after: j } });
      await audit(trx, { actor, action: 'partner_tax_jurisdiction_set', target: account.id, before: { taxJurisdiction: account.taxJurisdiction ?? null }, after: { taxJurisdiction: j } });
      return { status: 200, billingAccountId: account.id, taxJurisdiction: j };
    });
  }

  // ── The scheduled run ────────────────────────────────────────────────────
  /** Everything due for one subscription at `at`, repeated until nothing more is due (a run after a long gap catches up). */
  async function advance(trx, id, at, counts) {
    for (let step = 0; step < 8; step += 1) {
      const sub = await trx('PartnerSubscription').where({ id }).forUpdate().first();
      if (!sub) return;
      const policy = (sub.policyVersionId && await trx('PartnerBillingPolicyVersion').where({ id: sub.policyVersionId }).first()) || null;
      const rules = policy?.rules || (await policyAt(at, trx))?.rules;
      if (!rules) return;
      const end = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null;

      if (sub.status === 'trialing') {
        if (end > at) {
          for (const d of rules.reminderDaysBefore) {
            if (end - at <= d * DAY_MS && await notify(trx, { billingAccountId: sub.billingAccountId, template: 'trial_ending', key: `${sub.id}:${d}`, payload: { subscriptionId: sub.id, trialEndsAt: iso(end), days: d } })) counts.notifications += 1;
          }
          return;
        }
        const to = sub.cancelAtPeriodEnd ? 'cancelled' : 'expired';
        await move(trx, sub, to, { endReason: 'trial_ended', ...(to === 'cancelled' ? { cancelledAt: end } : {}) }, { data: { at: iso(end) } });
        await notify(trx, { billingAccountId: sub.billingAccountId, template: 'subscription_expired', key: `trial:${sub.id}`, payload: { subscriptionId: sub.id, reason: 'trial_ended' } });
        counts.trialsEnded += 1;
        continue;
      }

      if (sub.status === 'payment_pending') {
        const invoice = await trx('PartnerInvoice').where({ subscriptionId: sub.id }).whereIn('status', ['issued', 'partially_paid']).forUpdate().first();
        if (!invoice || !invoice.dueAt || addDays(invoice.dueAt, rules.graceDays) > at) return;
        await trx('PartnerInvoice').where({ id: invoice.id }).update({ lapsedAt: at, updatedAt: at });
        await move(trx, sub, 'expired', { endReason: 'never_paid' }, { data: { invoiceId: invoice.id } });
        counts.expired += 1;
        return;
      }

      if (sub.status === 'active') {
        // A renewal paid early: when its period starts, the period turns over and a booked plan change takes effect.
        const turned = await trx('PartnerCharge').where({ subscriptionId: sub.id, sourceType: 'subscription_renewal' }).whereNotNull('appliedAt')
          .where('periodStart', '>', sub.currentPeriodStart).where('periodStart', '<=', at).orderBy('periodStart', 'desc').first();
        if (turned) {
          const patch = { currentPeriodStart: turned.periodStart, updatedAt: at };
          const switching = sub.pendingPlanVersionId && sub.pendingPlanVersionId === turned.planVersionId;
          if (switching) Object.assign(patch, { planVersionId: turned.planVersionId, pendingPlanVersionId: null });
          await trx('PartnerSubscription').where({ id: sub.id }).update(patch);
          await event(trx, { kind: switching ? 'scheduled_change_applied' : 'period_started', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: sub.id, actor: SYSTEM, dedupeKey: `period:${sub.id}:${iso(turned.periodStart)}`, data: { periodStart: iso(turned.periodStart), planVersionId: turned.planVersionId } });
          counts.periodsStarted += 1;
          continue;
        }
        const renewKey = `subscription:${sub.id}:renewal:${iso(end)}`;
        const leadStart = addDays(end, -rules.renewalLeadDays);
        if (!sub.cancelAtPeriodEnd && at >= leadStart) {
          const targetVersionId = sub.pendingPlanVersionId || sub.planVersionId;
          const price = await priceFor(targetVersionId, sub.billingPeriod, end, trx);
          const existing = await trx('PartnerCharge').where({ sourceKey: renewKey }).first();
          if (!existing && price && n(price.priceTzs) > 0) {
            const vp = await versionWithPlan(targetVersionId, trx);
            const account = await trx('PartnerBillingAccount').where({ id: sub.billingAccountId }).forUpdate().first();
            const next = periodEnd(end, sub.billingPeriod, sub.anchorDay);
            const { charge, created } = await createCharge(trx, {
              account, sourceType: 'subscription_renewal', sourceKey: renewKey, subscription: sub, planVersionId: targetVersionId, planPriceId: price.id, billingPeriod: sub.billingPeriod,
              description: `TEST ${vp.plan.name} plan, ${sub.billingPeriod} renewal`, periodStart: end, periodEndAt: next, quantity: 1, unitPriceTzs: n(price.priceTzs), actor: SYSTEM, planRank: n(vp.plan.rank),
            });
            if (created) {
              counts.renewalCharges += 1;
              // P4b.1: add-ons that follow this subscription are charged for the same period, on the same invoice.
              const alignedIds = addOns() ? await addOns().raiseAlignedCharges(trx, { subscription: sub, account, periodStart: end, periodEndAt: next, actor: SYSTEM }) : [];
              if (charge.status !== 'pending' && alignedIds.length) {
                let extra = (await draftOrJoin(trx, { account, chargeIds: alignedIds, actor: SYSTEM, subscriptionId: sub.id })).invoice;
                if (flags.invoicing()) { extra = await issueIn(trx, extra, SYSTEM); counts.invoicesIssued += 1; }
              }
              if (charge.status === 'waived') {
                // Nothing to pay (exemption, commitment or a full discount): the period simply continues.
                // Only the end moves now. The period start (and a booked plan change) turns over when that period begins,
                // exactly as for a renewal paid early: a start date in the future would hide the plan until then.
                await trx('PartnerSubscription').where({ id: sub.id }).update({ currentPeriodEnd: next, updatedAt: at });
                await trx('PartnerCharge').where({ id: charge.id }).update({ appliedAt: at, updatedAt: at });
                await event(trx, { kind: 'subscription_renewed', billingAccountId: sub.billingAccountId, refType: 'subscription', refId: sub.id, actor: SYSTEM, data: { without: 'payment', reason: charge.statusReason, periodEnd: iso(next) } });
                continue;
              }
              if (charge.status === 'pending') {
                let { invoice } = await draftOrJoin(trx, { account, chargeIds: [charge.id, ...alignedIds], actor: SYSTEM, subscriptionId: sub.id });
                counts.renewalInvoices += 1;
                // Issued only while invoice issuance is switched on; otherwise it waits as a draft for a person.
                if (flags.invoicing()) { invoice = await issueIn(trx, invoice, SYSTEM); counts.invoicesIssued += 1; }
                await notify(trx, { billingAccountId: sub.billingAccountId, template: 'renewal_approaching', key: `${sub.id}:${iso(end)}`, payload: { subscriptionId: sub.id, periodEnd: iso(end), invoiceId: invoice.id } });
              }
            }
          }
        }
        if (end > at) return;
        if (sub.cancelAtPeriodEnd) {
          await move(trx, sub, 'cancelled', { cancelledAt: end, endReason: 'cancelled_at_period_end' }, { data: { at: iso(end) } });
          await notify(trx, { billingAccountId: sub.billingAccountId, template: 'subscription_expired', key: `cancelled:${sub.id}`, payload: { subscriptionId: sub.id, reason: 'cancelled' } });
          counts.cancelled += 1;
          continue;
        }
        const renewal = await trx('PartnerCharge').where({ sourceKey: renewKey }).first();
        if (!renewal || renewal.status === 'cancelled') {
          // Nothing was raised for the next period (no price, or a free plan was booked): the paid plan ends.
          const downgraded = Boolean(sub.pendingPlanVersionId);
          await move(trx, sub, downgraded ? 'cancelled' : 'expired', { endReason: downgraded ? 'downgraded' : 'nothing_to_renew', ...(downgraded ? { cancelledAt: end } : {}) }, { data: { at: iso(end) } });
          counts.expired += 1;
          continue;
        }
        if (rules.pastDueDays > 0) await move(trx, sub, 'past_due', { pastDueSince: end }, { data: { at: iso(end) } });
        else await move(trx, sub, 'grace', { pastDueSince: end, graceEndsAt: addDays(end, rules.graceDays) }, { data: { at: iso(end), graceEndsAt: iso(addDays(end, rules.graceDays)) } });
        await notify(trx, { billingAccountId: sub.billingAccountId, template: 'payment_due', key: `period_end:${sub.id}:${iso(end)}`, payload: { subscriptionId: sub.id } });
        counts.pastDue += 1;
        continue;
      }

      if (sub.status === 'past_due') {
        const until = addDays(sub.pastDueSince, rules.pastDueDays);
        if (until > at) return;
        await move(trx, sub, 'grace', { graceEndsAt: addDays(until, rules.graceDays) }, { data: { graceEndsAt: iso(addDays(until, rules.graceDays)) } });
        continue;
      }

      if (sub.status === 'grace') {
        const until = new Date(sub.graceEndsAt);
        if (until > at) {
          if (until - at <= 2 * DAY_MS && await notify(trx, { billingAccountId: sub.billingAccountId, template: 'grace_ending', key: `${sub.id}:${iso(until)}`, payload: { subscriptionId: sub.id, graceEndsAt: iso(until) } })) counts.notifications += 1;
          return;
        }
        // Unpaid renewal invoices stop being payable; they are kept as they were issued.
        await trx('PartnerInvoice').where({ subscriptionId: sub.id }).whereIn('status', ['issued', 'partially_paid']).whereNull('lapsedAt').update({ lapsedAt: at, updatedAt: at });
        await move(trx, sub, 'expired', { endReason: 'unpaid' }, { data: { at: iso(until) } });
        await notify(trx, { billingAccountId: sub.billingAccountId, template: 'subscription_expired', key: `unpaid:${sub.id}`, payload: { subscriptionId: sub.id, reason: 'unpaid' } });
        counts.expired += 1;
        continue;
      }
      return;
    }
  }

  /**
   * One lifecycle run. Does nothing unless the billing engine AND the lifecycle switch are on. Each
   * subscription is handled in its own transaction under a row lock; a subscription another run holds is
   * skipped, and every step is keyed, so two runs at once or a second run later change nothing twice.
   */
  async function runLifecycle({ at = now(), subscriptionIds = null, addOnInstanceIds = null } = {}) {
    if (!flags.billing() || !flags.jobs()) return { status: 200, ran: false, reason: 'lifecycle_disabled' };
    if (!(await policyAt(at))) return { status: 200, ran: false, reason: 'billing_policy_missing' };
    await syncDueJurisdictions(at); // P5c gate (review F5)
    const counts = { subscriptions: 0, periodsStarted: 0, trialsEnded: 0, renewalCharges: 0, renewalInvoices: 0, invoicesIssued: 0, pastDue: 0, cancelled: 0, expired: 0, reminders: 0, notifications: 0, failures: 0 };
    // `subscriptionIds` narrows a run to the subscriptions named (a person re-running one account; tests).
    let due = db('PartnerSubscription').whereIn('status', ['trialing', 'payment_pending', 'active', 'past_due', 'grace']).whereNotNull('billingPeriod');
    if (Array.isArray(subscriptionIds)) due = due.whereIn('id', subscriptionIds);
    const ids = (await due.select('id')).map(r => r.id);
    for (const id of ids) {
      try {
        await db.transaction(async (trx) => {
          const locked = await trx('PartnerSubscription').where({ id }).forUpdate().skipLocked().first('id');
          if (!locked) return;
          counts.subscriptions += 1;
          await advance(trx, id, at, counts);
        });
      } catch (err) {
        counts.failures += 1;
        logger.error?.(`[partner-billing] lifecycle failed subscription=${id}: ${err?.message || err}`);
      }
    }
    // Payment-due reminders on issued invoices.
    const policy = await policyAt(at);
    let openInvoices = db('PartnerInvoice').whereIn('status', ['issued', 'partially_paid']).whereNull('lapsedAt').whereNotNull('dueAt');
    if (Array.isArray(subscriptionIds)) openInvoices = openInvoices.whereIn('subscriptionId', subscriptionIds);
    const open = await openInvoices.select('id', 'billingAccountId', 'dueAt', 'number');
    for (const i of open) {
      for (const d of policy.rules.reminderDaysBefore) {
        if (new Date(i.dueAt) - at <= d * DAY_MS && new Date(i.dueAt) > at) {
          const made = await db.transaction(trx => notify(trx, { billingAccountId: i.billingAccountId, template: 'payment_due', key: `${i.id}:${d}`, payload: { invoiceId: i.id, number: i.number, dueAt: iso(i.dueAt), days: d } }));
          if (made) counts.reminders += 1;
        }
      }
    }
    // P4b: add-ons follow the same run (their own switch, PARTNER_ADDONS). A run narrowed to named subscriptions
    // touches only the add-ons that are named too.
    const addOnCounts = addOns() ? await addOns().advanceAll({ at, instanceIds: addOnInstanceIds ?? (Array.isArray(subscriptionIds) ? [] : null) }) : {};
    plans.invalidate?.();
    return { status: 200, ran: true, at: iso(at), ...counts, ...addOnCounts };
  }

  // ── Lists and reports ────────────────────────────────────────────────────
  // Values are checked first (dateFilterError → 400 invalid_filter), then applied as given.
  const withinDates = (q, col, from, to) => { const a = parseDateFilter(from); const b = parseDateFilter(to); if (a) q.where(col, '>=', a); if (b) q.where(col, '<', b); return q; };
  async function accountIdsFor({ partnerType, subjectType, subjectId, billingAccountId, cohortId }) {
    if (billingAccountId) return [billingAccountId];
    if (!partnerType && !subjectType && !subjectId && !cohortId) return null;
    let q = db('PartnerBillingAccount as a').select('a.id');
    const st = subjectType || (partnerType ? SUBJECT_TYPES.find(s => PARTNER_TYPE_OF_SUBJECT_TYPE[s] === partnerType) : null);
    if (st) q = q.where('a.subjectType', st);
    if (subjectId) q = q.where('a.subjectId', subjectId);
    if (cohortId) q = q.whereIn('a.id', db('PartnerCohortMember').where({ cohortId }).select('billingAccountId'));
    return (await q).map(r => r.id);
  }
  async function listOf(table, shape, { statusCol = 'status', dateCol = 'createdAt', filters = {}, extra = null }) {
    const badDate = dateFilterError(filters);
    if (badDate) return badDate;
    const ids = await accountIdsFor(filters);
    let q = db(table);
    if (ids) q = q.whereIn('billingAccountId', ids.length ? ids : ['-']);
    if (filters.status) q = q.whereIn(statusCol, String(filters.status).split(',').slice(0, 10));
    withinDates(q, dateCol, filters.from, filters.to);
    if (extra) extra(q);
    const rows = await q.orderBy(dateCol, 'desc').limit(pageSize(filters.limit));
    const accounts = await accountViews(rows.map(r => r.billingAccountId));
    return { status: 200, isTestData: true, rows: rows.map(r => ({ ...shape(r), partner: accounts.get(r.billingAccountId) || null })) };
  }
  // P4c slice 0 (BL-37): the same commercial filters as the add-on report, on the older lists. A charge carries them
  // directly; an invoice matches when any of its charges does.
  const chargeFilters = (q, f, col = id => id) => {
    if (f.planVersionId) q.where(col('planVersionId'), f.planVersionId);
    if (f.billingPeriod) q.where(col('billingPeriod'), f.billingPeriod);
    if (f.arrangementId) q.whereRaw(`${col('"commercialSource"')}->>'decidedBy' = ?`, [f.arrangementId]);
    if (f.addOnVersionId) q.whereIn(col('addOnInstanceId'), db('PartnerAddOnInstance').where({ addOnVersionId: f.addOnVersionId }).select('id'));
    return q;
  };
  const hasChargeFilter = f => Boolean(f.planVersionId || f.billingPeriod || f.arrangementId || f.addOnVersionId);
  const charges = (f = {}) => listOf('PartnerCharge', chargeShape, { filters: f, extra: q => { if (f.sourceType) q.where('sourceType', f.sourceType); chargeFilters(q, f); } });
  const invoices = (f = {}) => listOf('PartnerInvoice', i => invoiceShape(i, now()), { filters: f, extra: q => { if (f.overdue === 'true') q.whereIn('status', ['issued', 'partially_paid']).where('dueAt', '<', now()); if (hasChargeFilter(f)) q.whereIn('id', chargeFilters(db('PartnerCharge').whereNotNull('invoiceId').select('invoiceId'), f)); } });
  const notices = (f = {}) => listOf('PartnerPaymentNotice', noticeShape, { dateCol: 'submittedAt', filters: f, extra: q => { if (f.invoiceId) q.where('invoiceId', f.invoiceId); } });
  const requests = (f = {}) => listOf('PartnerFinancialRequest', requestShape, { dateCol: 'requestedAt', filters: f, extra: q => { if (f.kind) q.where('kind', f.kind); } });
  async function subscriptions(f = {}) {
    const out = await listOf('PartnerSubscription', subShape, { filters: f, extra: q => { q.whereNotNull('billingPeriod'); if (f.planVersionId) q.where('planVersionId', f.planVersionId); if (f.billingPeriod) q.where('billingPeriod', f.billingPeriod); } });
    if (out.error) return out;
    const vids = [...new Set(out.rows.flatMap(r => [r.planVersionId, r.pendingPlanVersionId]).filter(Boolean))];
    const versions = vids.length ? await db('PartnerPlanVersion as v').join('PartnerPlan as p', 'p.id', 'v.planId').whereIn('v.id', vids).select('v.id', 'v.version', 'p.name', 'p.key') : [];
    const byId = new Map(versions.map(v => [v.id, { planName: v.name, planKey: v.key, version: v.version }]));
    return { ...out, transitions: SUBSCRIPTION_TRANSITIONS, rows: out.rows.map(r => ({ ...r, plan: byId.get(r.planVersionId) || null, pendingPlan: r.pendingPlanVersionId ? byId.get(r.pendingPlanVersionId) || null : null })) };
  }
  async function allocations(f = {}) {
    const out = await listOf('PartnerPaymentAllocation', a => ({ id: a.id, noticeId: a.noticeId, billingAccountId: a.billingAccountId, target: a.target, invoiceId: a.invoiceId ?? null, amountTzs: n(a.amountTzs), reason: a.reason ?? null, createdBy: a.createdBy, createdAt: iso(a.createdAt) }), { statusCol: 'target', filters: f });
    if (out.error) return out;
    return out;
  }
  async function credits(f = {}) {
    const badDate = dateFilterError(f);
    if (badDate) return badDate;
    const [notes, adjustments, entries] = await Promise.all([
      listOf('PartnerCreditNote', c => ({ id: c.id, number: c.number, invoiceId: c.invoiceId, billingAccountId: c.billingAccountId, netTzs: n(c.netTzs), taxTzs: n(c.taxTzs), totalTzs: n(c.totalTzs), disposition: c.disposition, reason: c.reason, requestedBy: c.requestedBy, approvedBy: c.approvedBy, issuedAt: iso(c.issuedAt) }), { statusCol: 'disposition', dateCol: 'issuedAt', filters: f }),
      listOf('PartnerFinancialAdjustment', a => ({ id: a.id, billingAccountId: a.billingAccountId, kind: a.kind, amountTzs: n(a.amountTzs), reason: a.reason, status: a.status, invoiceId: a.invoiceId ?? null, noticeId: a.noticeId ?? null, requestedBy: a.requestedBy, approvedBy: a.approvedBy, createdAt: iso(a.createdAt), disbursed: false }), { filters: f }),
      listOf('PartnerCreditEntry', e => ({ id: e.id, billingAccountId: e.billingAccountId, amountTzs: n(e.amountTzs), sourceType: e.sourceType, sourceId: e.sourceId, invoiceId: e.invoiceId ?? null, createdAt: iso(e.createdAt) }), { statusCol: 'sourceType', filters: f }),
    ]);
    return { status: 200, isTestData: true, creditNotes: notes.rows, adjustments: adjustments.rows, creditEntries: entries.rows };
  }
  async function events(f = {}) {
    const badDate = dateFilterError(f);
    if (badDate) return badDate;
    const ids = await accountIdsFor(f);
    let q = db('PartnerBillingEvent');
    if (ids) q = q.whereIn('billingAccountId', ids.length ? ids : ['-']);
    if (f.kind) q = q.where('kind', f.kind);
    if (f.refId) q = q.where('refId', f.refId);
    withinDates(q, 'at', f.from, f.to);
    const rows = await q.orderBy('at', 'desc').limit(pageSize(f.limit));
    return { status: 200, isTestData: true, rows: rows.map(e => ({ id: e.id, at: iso(e.at), billingAccountId: e.billingAccountId ?? null, kind: e.kind, refType: e.refType ?? null, refId: e.refId ?? null, actorId: e.actorId ?? null, data: e.data ?? null })) };
  }
  async function notifications(f = {}) {
    const out = await listOf('PartnerBillingNotification', x => ({ id: x.id, billingAccountId: x.billingAccountId, template: x.template, payload: x.payload, status: x.status, createdAt: iso(x.createdAt), sent: false }), { filters: f });
    if (out.error) return out;
    return { ...out, templates: (await import('../shared/partner-billing.mjs')).NOTIFICATION_TEMPLATES, sending: false };
  }

  /** Invoiced, collected, outstanding, credits, refunds and recurring revenue: separate figures, never added together. All TEST data. */
  async function overview(f = {}) {
    const badDate = dateFilterError(f);
    if (badDate) return badDate;
    const at = now();
    const ids = await accountIdsFor(f);
    const scope = (q, col = 'billingAccountId') => (ids ? q.whereIn(col, ids.length ? ids : ['-']) : q);
    const [inv, alloc, credit, notes, refunds, open, subs, pendingNotices, pendingRequests, failed] = await Promise.all([
      withinDates(scope(db('PartnerInvoice').whereNot({ status: 'draft' }).whereNot({ status: 'void' })), 'issuedAt', f.from, f.to).select(db.raw('COUNT(*)::int AS count, COALESCE(SUM("totalTzs"),0) AS total, COALESCE(SUM("taxTzs"),0) AS tax')).first(),
      withinDates(scope(db('PartnerPaymentAllocation').where({ target: 'invoice' })), 'createdAt', f.from, f.to).select(db.raw('COALESCE(SUM("amountTzs"),0) AS total')).first(),
      scope(db('PartnerCreditEntry')).select(db.raw('COALESCE(SUM("amountTzs"),0) AS total')).first(),
      withinDates(scope(db('PartnerCreditNote')), 'issuedAt', f.from, f.to).select(db.raw('COALESCE(SUM("totalTzs"),0) AS total')).first(),
      scope(db('PartnerFinancialAdjustment').where({ kind: 'refund_request' })).select(db.raw('COALESCE(SUM("amountTzs"),0) AS total')).first(),
      scope(db('PartnerInvoice').whereIn('status', ['issued', 'partially_paid']).whereNull('lapsedAt')).select('id', 'totalTzs', 'paidTzs', 'creditedTzs', 'dueAt'),
      scope(db('PartnerSubscription as s').join('PartnerCharge as c', function on() { this.on('c.subscriptionId', 's.id'); }).whereIn('s.status', ['active', 'past_due', 'grace']).whereNotNull('c.appliedAt').whereNotNull('s.billingPeriod'), 's.billingAccountId')
        .select('s.id', 's.billingPeriod', 's.billingAccountId', db.raw('(ARRAY_AGG(c."netTzs" ORDER BY c."appliedAt" DESC))[1] AS net')).groupBy('s.id', 's.billingPeriod', 's.billingAccountId'),
      scope(db('PartnerPaymentNotice').whereIn('status', ['submitted', 'verified'])).count({ c: '*' }).first(),
      scope(db('PartnerFinancialRequest').where({ status: 'pending' })).count({ c: '*' }).first(),
      scope(db('PartnerPaymentNotice').where({ activationStatus: 'failed' })).count({ c: '*' }).first(),
    ]);
    // Monthly recurring revenue: each live paid subscription's latest net period price, divided by its months (whole shillings, rounded down).
    const mrr = subs.reduce((s, r) => s + Number(BigInt(n(r.net)) / BigInt(PERIOD_MONTHS[r.billingPeriod] || 1)), 0);
    const ageing = { not_due: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
    let outstanding = 0;
    for (const i of open) { const b = invoiceBalance(i); outstanding += b; ageing[ageingBucket(i.dueAt, at)] += b; }
    return {
      status: 200, isTestData: true, documentClass: DOCUMENT_CLASS, notice: TEST_DOCUMENT_NOTICE, actualRevenueTzs: 0, switches: billing.switches(),
      currentPolicy: await policyAt(at),
      invoiced: { count: inv.count, totalTzs: n(inv.total), taxTzs: n(inv.tax) },
      verifiedCollectionsTzs: n(alloc.total), outstandingTzs: outstanding, creditNotesTzs: n(notes.total), accountCreditTzs: n(credit.total),
      refundRequestsTzs: n(refunds.total), refundsDisbursedTzs: 0,
      monthlyRecurringRevenueTzs: mrr, annualisedRecurringRevenueTzs: mrr * 12, payingSubscriptions: subs.length,
      ageing, queues: { paymentNotices: n(pendingNotices.c), financialRequests: n(pendingRequests.c), failedActivations: n(failed.c), unappliedPayments: n((await db('PartnerUnappliedCase').where({ status: 'open' }).count({ c: '*' }).first())?.c) },
    };
  }
  async function receivables(f = {}) {
    const at = now();
    const ids = await accountIdsFor(f);
    let q = db('PartnerInvoice').whereIn('status', ['issued', 'partially_paid']).whereNull('lapsedAt');
    if (ids) q = q.whereIn('billingAccountId', ids.length ? ids : ['-']);
    const rows = await q.orderBy('dueAt').limit(pageSize(f.limit));
    const accounts = await accountViews(rows.map(r => r.billingAccountId));
    const byAccount = new Map();
    for (const i of rows) {
      const a = byAccount.get(i.billingAccountId) || { partner: accounts.get(i.billingAccountId) || null, billingAccountId: i.billingAccountId, not_due: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, totalTzs: 0, invoices: 0 };
      const b = invoiceBalance(i);
      a[ageingBucket(i.dueAt, at)] += b; a.totalTzs += b; a.invoices += 1;
      byAccount.set(i.billingAccountId, a);
    }
    return { status: 200, isTestData: true, asAt: iso(at), accounts: [...byAccount.values()].sort((x, y) => y.totalTzs - x.totalTzs), invoices: rows.map(i => ({ ...invoiceShape(i, at), bucket: ageingBucket(i.dueAt, at), partner: accounts.get(i.billingAccountId) || null })) };
  }
  /** What a person must look at: failed activations, payments that went to credit for a reason, books that do not add up. */
  async function reconciliation() {
    const [failed, reviews, mismatched, unusedReviews, credited, unapplied] = await Promise.all([
      db('PartnerPaymentNotice').where({ activationStatus: 'failed' }).orderBy('decidedAt', 'desc').limit(200),
      db('PartnerBillingEvent').where({ kind: 'payment_needs_review' }).orderBy('at', 'desc').limit(200),
      db.raw(`SELECT i.id, i.number, i."paidTzs", COALESCE(a.total, 0) AS allocated FROM "PartnerInvoice" i
              LEFT JOIN (SELECT "invoiceId", SUM("amountTzs") AS total FROM "PartnerPaymentAllocation" WHERE target = 'invoice' GROUP BY 1) a ON a."invoiceId" = i.id
              WHERE i.status <> 'void' AND i."paidTzs" <> COALESCE(a.total, 0) LIMIT 200`),
      db('PartnerBillingEvent').where({ kind: 'unused_prepaid_review' }).orderBy('at', 'desc').limit(200),
      db('PartnerCreditEntry').select('billingAccountId').sum({ total: 'amountTzs' }).groupBy('billingAccountId').havingRaw('SUM("amountTzs") <> 0'),
      // P4c slice 0 (BL-38): paid, not applied, still open.
      db('PartnerUnappliedCase').where({ status: 'open' }).select('noticeId', 'invoiceId', 'billingAccountId', 'paidTzs', 'reason', 'failures', 'detectedAt').orderBy('detectedAt', 'desc').limit(200),
    ]);
    const accounts = await accountViews([...failed.map(f => f.billingAccountId), ...reviews.map(r => r.billingAccountId), ...credited.map(c => c.billingAccountId), ...unusedReviews.map(u => u.billingAccountId)]);
    return {
      status: 200, isTestData: true,
      // P5c gate (review R-02): what reversed payments left owed (used credit, held credit-note credit), until two people close it.
      reversalObligations: (await db.schema.hasTable('PartnerReversalReconciliation'))
        ? (await db('PartnerReversalReconciliation').where({ status: 'open' }).orderBy('createdAt', 'desc').limit(200)).map(o => ({ noticeId: o.noticeId, invoiceId: o.invoiceId, billingAccountId: o.billingAccountId, owedTzs: n(o.consumedCreditTzs) + n(o.creditNoteConsumedTzs), heldTzs: n(o.creditNoteHoldTzs), createdAt: iso(o.createdAt) }))
        : [],
      unappliedPayments: unapplied.map(u => ({ noticeId: u.noticeId, invoiceId: u.invoiceId, billingAccountId: u.billingAccountId, paidTzs: n(u.paidTzs), reason: u.reason, failures: u.failures, detectedAt: iso(u.detectedAt) })),
      failedActivations: failed.map(f => ({ ...noticeShape(f), partner: accounts.get(f.billingAccountId) || null })),
      paymentsNeedingReview: reviews.map(r => ({ at: iso(r.at), noticeId: r.refId, partner: accounts.get(r.billingAccountId) || null, ...r.data })),
      unusedPrepaidReviews: unusedReviews.map(r => ({ at: iso(r.at), subscriptionId: r.refId, partner: accounts.get(r.billingAccountId) || null, ...r.data })),
      invoicesNotMatchingAllocations: mismatched.rows.map(r => ({ id: r.id, number: r.number, paidTzs: n(r.paidTzs), allocatedTzs: n(r.allocated) })),
      accountCredits: credited.map(c => ({ partner: accounts.get(c.billingAccountId) || null, billingAccountId: c.billingAccountId, creditTzs: n(c.total), negative: n(c.total) < 0 })),
      balanced: mismatched.rows.length === 0,
    };
  }
  // ── Guided reconciliation after a payment reversal ───────────────────────
  // A reversal never removes a partner's access by itself. This puts everything a person needs on one page and
  // records what they decided. The corrections themselves use the existing approved workflows (a new payment
  // notice, account credit, a cancellation at the period end, an approved period correction): history is never rewritten.
  const REVERSAL_ACTIONS = Object.freeze(['await_new_payment', 'apply_account_credit', 'cancel_at_period_end', 'keep_under_commitment', 'period_correction_requested', 'no_action_needed']);
  async function reversalCase(noticeId) {
    const notice = await db('PartnerPaymentNotice').where({ id: noticeId }).first();
    if (!notice) return fail('not_found', 404);
    if (notice.status !== 'reversed') return fail('notice_not_reversed', 409, { noticeStatus: notice.status });
    const at = now();
    const [invoice, account, reversal, resolved] = await Promise.all([
      db('PartnerInvoice').where({ id: notice.invoiceId }).first(),
      db('PartnerBillingAccount').where({ id: notice.billingAccountId }).first(),
      db('PartnerFinancialAdjustment').where({ noticeId, kind: 'payment_reversal' }).first(),
      db('PartnerBillingEvent').where({ kind: 'reversal_resolved', refId: noticeId }).orderBy('at', 'desc').first(),
    ]);
    const subscription = invoice.subscriptionId ? await db('PartnerSubscription').where({ id: invoice.subscriptionId }).first() : null;
    const planOf = subscription ? await versionWithPlan(subscription.planVersionId) : null;
    const resolvedNow = await plans.resolve(account.subjectType, account.subjectId, { at });
    const credit = await creditBalance(account.id);
    // P5c gate (review R-02): what this reversal left owed, and credit held until that is closed.
    const obligation = (await db.schema.hasTable('PartnerReversalReconciliation')) ? await db('PartnerReversalReconciliation').where({ noticeId }).first() : null;
    const spendable = await spendableCredit(account.id);
    const outstanding = ['issued', 'partially_paid'].includes(invoice.status) ? invoiceBalance(invoice) : 0;
    const live = subscription && LIVE_SUBSCRIPTION_STATUSES.includes(subscription.status);
    // Add-ons bought on the same invoice (P4b). The table is absent until that migration has run.
    const addOns = (await db.schema.hasTable('PartnerAddOnInstance'))
      ? (await db('PartnerAddOnInstance').where({ billingAccountId: account.id }).whereIn('status', ['active', 'payment_pending']).select('id', 'addOnVersionId', 'status', 'quantity', 'currentPeriodEnd', 'invoiceId'))
        .map(a => ({ id: a.id, addOnVersionId: a.addOnVersionId, status: a.status, quantity: a.quantity, currentPeriodEnd: iso(a.currentPeriodEnd), paidByThisInvoice: a.invoiceId === invoice.id }))
      : [];
    const commitments = (resolvedNow?.commercialTerms || []).map(t => ({ arrangementId: t.arrangementId, kind: t.kind, protected: t.protected === true, endsAt: t.endsAt ?? null }));
    const viaArrangement = resolvedNow?.planSource?.source === 'arrangement';
    const required = [];
    if (outstanding > 0) required.push({ action: 'await_new_payment', why: 'The invoice has an outstanding balance again.', amountTzs: outstanding });
    if (obligation?.status === 'open') required.push({ action: 'resolve_credit_obligation', why: 'Credit from this payment was already used, or credit-note credit no longer has paid money behind it. Two people close it (debit adjustment, repaid or written off); nothing is clawed back automatically.', amountTzs: n(obligation.consumedCreditTzs) + n(obligation.creditNoteConsumedTzs), heldTzs: n(obligation.creditNoteHoldTzs) });
    if (outstanding > 0 && spendable > 0) required.push({ action: 'apply_account_credit', why: 'The account holds credit that can settle part or all of it.', amountTzs: Math.min(spendable, outstanding) });
    if (live && viaArrangement) required.push({ action: 'keep_under_commitment', why: 'An existing commercial commitment already gives this partner a plan; the subscription may not be needed.' });
    if (live && outstanding > 0) required.push({ action: 'cancel_at_period_end', why: 'If no payment follows, the subscription can be ended at the period end. It is not switched off automatically.' });
    if (live) required.push({ action: 'period_correction_requested', why: 'If the paid period should change, ask for an approved period correction.' });
    if (!required.length) required.push({ action: 'no_action_needed', why: 'Nothing is outstanding and no subscription depends on this payment.' });
    return {
      status: 200, isTestData: true, state: resolved ? 'resolved' : 'open',
      partner: (await accountViews([account.id])).get(account.id) || null,
      reversedPayment: { noticeId, amountTzs: n(notice.amountTzs), reference: notice.reference, method: notice.method, paidOn: noticeShape(notice).paidOn, reversedAt: iso(notice.reversedAt), reason: reversal?.reason ?? null, requestedBy: reversal?.requestedBy ?? null, approvedBy: reversal?.approvedBy ?? null },
      invoice: { id: invoice.id, number: invoice.number, status: invoice.status, totalTzs: n(invoice.totalTzs), paidTzs: n(invoice.paidTzs), creditedTzs: n(invoice.creditedTzs), dueAt: iso(invoice.dueAt) },
      outstandingTzs: outstanding,
      subscription: subscription ? { ...subShape(subscription), plan: planOf ? { name: planOf.plan.name, version: planOf.version.version } : null, accessRemoved: false } : null,
      addOns, commitments, planSource: resolvedNow?.planSource ?? null, accountCreditTzs: credit, heldCreditTzs: await heldCredit(account.id),
      creditObligation: obligation ? { status: obligation.status, paymentCreditTzs: n(obligation.paymentCreditTzs), reversedCreditTzs: n(obligation.reversedCreditTzs), consumedCreditTzs: n(obligation.consumedCreditTzs), creditNoteHoldTzs: n(obligation.creditNoteHoldTzs), creditNoteConsumedTzs: n(obligation.creditNoteConsumedTzs), resolution: obligation.resolution ?? null, resolutionRef: obligation.resolutionRef ?? null } : null,
      requiredActions: required, allowedDecisions: REVERSAL_ACTIONS,
      decision: resolved ? { at: iso(resolved.at), by: resolved.actorId, ...resolved.data } : null,
    };
  }
  async function reversals({ state = 'open' } = {}) {
    const rows = await db('PartnerPaymentNotice').where({ status: 'reversed' }).orderBy('reversedAt', 'desc').limit(200);
    const done = new Set((await db('PartnerBillingEvent').where({ kind: 'reversal_resolved' }).whereIn('refId', rows.map(r => r.id).concat('-')).pluck('refId')));
    // Re-review N5: a case with money still owed stays in the open list, whatever decision was recorded.
    const owing = new Set((await db.schema.hasTable('PartnerReversalReconciliation'))
      ? await db('PartnerReversalReconciliation').where({ status: 'open' }).whereIn('noticeId', rows.map(r => r.id).concat('-')).pluck('noticeId') : []);
    const accounts = await accountViews(rows.map(r => r.billingAccountId));
    const all = rows.map(r => ({ noticeId: r.id, invoiceId: r.invoiceId, amountTzs: n(r.amountTzs), reference: r.reference, reversedAt: iso(r.reversedAt), state: done.has(r.id) && !owing.has(r.id) ? 'resolved' : 'open', obligationOpen: owing.has(r.id), partner: accounts.get(r.billingAccountId) || null }));
    return { status: 200, isTestData: true, rows: state === 'all' ? all : all.filter(r => r.state === state) };
  }
  /** Record what was decided for a reversed payment. Changes no financial record and no subscription. */
  async function resolveReversal({ noticeId, decision, note, actor }) {
    if (!flags.billing()) return off();
    if (!REVERSAL_ACTIONS.includes(decision)) return fail('invalid_field', 400, { field: 'decision', allowed: REVERSAL_ACTIONS });
    const why = str(note, 500);
    if (!why || why.length < 5) return fail('reason_required', 400);
    const found = await reversalCase(noticeId);
    if (found.error) return found;
    if (found.state === 'resolved') return fail('already_resolved', 409);
    // Re-review N5: "no action needed" cannot be recorded while the reversal left money owed or held.
    if (decision === 'no_action_needed' && found.creditObligation?.status === 'open') return fail('credit_obligation_open', 409, { requiredAction: 'resolve_credit_obligation' });
    // P5c gate (review R-02): recording the administrator's decision does not touch money. A credit obligation the
    // reversal left stays open (held credit stays held, owed stays owed) in PartnerReversalReconciliation until two people
    // close it (reversal_reconcile); the reconciliation view keeps listing it. (A block here broke the owner-reviewed P4
    // reversal flow, portal e2e partner-billing.spec.ts.)
    return run(async (trx) => {
      const rows = await trx('PartnerBillingEvent').insert({ id: uid('pbe'), at: now(), billingAccountId: found.partner?.billingAccountId ?? null, kind: 'reversal_resolved', refType: 'payment_notice', refId: noticeId, actorId: actor, dedupeKey: `reversal_resolved:${noticeId}`, data: JSON.stringify({ decision, note: why, outstandingTzs: found.outstandingTzs }) }).onConflict('dedupeKey').ignore().returning('id');
      if (!rows.length) refuse('already_resolved', 409);
      await audit(trx, { actor, action: 'partner_reversal_resolved', target: noticeId, after: { decision, outstandingTzs: found.outstandingTzs }, reason: why });
      return { status: 200, noticeId, state: 'resolved', decision };
    });
  }

  /** A partner's own view (their account only): invoices and notices. The contract P6 screens will use. */
  async function partnerInvoices(account) {
    const rows = await db('PartnerInvoice').where({ billingAccountId: account.id }).whereNot({ status: 'draft' }).orderBy('issuedAt', 'desc').limit(100);
    return { status: 200, isTestData: true, creditTzs: await creditBalance(account.id), invoices: rows.map(i => invoiceShape(i, now())) };
  }
  async function account({ subjectType, subjectId }) {
    const row = await db('PartnerBillingAccount').where({ subjectType, subjectId }).first();
    if (!row) return fail('billing_account_not_found', 404);
    const [subs, invs, agreements] = await Promise.all([
      db('PartnerSubscription').where({ billingAccountId: row.id }).orderBy('createdAt', 'desc').limit(20),
      db('PartnerInvoice').where({ billingAccountId: row.id }).orderBy('createdAt', 'desc').limit(50),
      db('PartnerSubscriptionAgreement').where({ billingAccountId: row.id }).orderBy('createdAt', 'desc').limit(20),
    ]);
    return {
      status: 200, isTestData: true, partner: (await accountViews([row.id])).get(row.id), trialUsedAt: iso(row.trialUsedAt), creditTzs: await creditBalance(row.id),
      subscriptions: subs.map(subShape), invoices: invs.map(i => invoiceShape(i, now())),
      agreements: agreements.map(a => ({ id: a.id, subscriptionId: a.subscriptionId, agreementVersion: a.agreementVersion, termsRef: a.termsRef, refundPolicyRef: a.refundPolicyRef ?? null, acceptedAt: iso(a.acceptedAt), acceptedBy: a.acceptedBy, planVersionId: a.planVersionId, taxPolicyVersionId: a.taxPolicyVersionId ?? null })),
    };
  }

  return {
    startTrial, subscribe, cancel, resume, scheduleChange, recordAgreement, setTaxJurisdiction, runLifecycle,
    charges, invoices, notices, requests, subscriptions, allocations, credits, events, notifications, overview, receivables, reconciliation, partnerInvoices, account,
    reversals, reversalCase, resolveReversal,
  };
}
