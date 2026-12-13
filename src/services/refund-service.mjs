// Refunds — money FitFlex owes back to a payer.
//
// A refund is raised in one of two ways:
//   - by a cancellation the terms allow (a trainer session cancelled at least
//     24 hours ahead or by the trainer; a shop order cancelled before
//     dispatch): it is approved by policy and waits to be paid;
//   - by a sponsor covering a trainer session the member already paid for
//     (b2b-sponsor-refund-service): approved by policy as well;
//   - by a request (a member asking about a pass or plan payment, or an admin
//     raising one): it waits for a decision first.
// FitFlex staff then pay it outside the app and record the payment reference.
//
//   requested ──approve──▶ approved ──paid──▶ paid
//       └──────reject────▶ rejected
import { isPartnerBillingPayment } from '../shared/payment-product.mjs';
import { formatTsh } from '../shared/money-display.mjs';
import { updateIf } from '../shared/conditional-update.mjs';
import { randomUUID } from 'node:crypto';
import { moneySecondApproverOn, refundSplitScopesOn, refundStatementClawbackOn, refundEndAccessDefaultOn } from '../shared/feature-flags.mjs';
import { refundView } from '../shared/events-money-views.mjs';
import { staffNameLookup } from '../shared/staff-names.mjs';
import { notificationText } from '../shared/notification-texts.mjs';

export const REFUND_KINDS = ['subscription', 'trainer_booking', 'shop_order', 'event_order'];
export const REFUND_STATUSES = ['requested', 'approved', 'paid', 'rejected'];
/** Reasons a member may give when asking for a pass or plan refund. */
export const MEMBER_REASONS = ['charged_twice', 'not_activated', 'other'];
const REASONS = new Set([
  ...MEMBER_REASONS, 'member_cancelled', 'trainer_cancelled', 'vendor_cancelled', 'cancelled_by_fitflex', 'payment_error', 'sponsor_paid',
]);
/** Slice D: reasons for which a full refund ends access by default (REFUND_END_ACCESS_DEFAULT). */
const END_ACCESS_DEFAULT_REASONS = ['not_activated', 'member_cancelled', 'other'];
const SOURCE_FIELD = { subscription: 'paymentRequestId', trainer_booking: 'bookingId', shop_order: 'orderId', event_order: 'eventOrderId' };
const fail = (error, status = 400, extra = {}) => ({ error, status, ...extra });
const nowIso = () => new Date().toISOString();
const text = (v, max = 500) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

export function createRefundService({
  refunds, paymentRequests, subscriptions, users, auditLog,
  notify = async () => {},          // (userId, { type, title, body, data })
  onPaid = async () => {},          // (refund) → e.g. mark the order refunded
  // S4 (kind 'event_order'; all default to no-ops so the other kinds are untouched):
  onApproved = async () => {},      // (refund) → a manual-review request cancels the places when it is approved
  beforePaid = async () => null,    // (refund) → null | { error, status }: a manual-review refund is not paid before its places are cancelled
  onRejected = async () => {},      // (refund) → the places the refund covered are free again
  tellEvent = null,                 // (refund, 'requested' | 'requested_by_fitflex' | 'approved' | 'rejected' | 'paid', { note, reference }) → bilingual notice
  enrichRows = async () => new Map(), // (rows) → Map<refundId, { event, orderReference, scope, batchId, policySnapshot, payerPhone, organizationName }>
  heldByGymGate = async () => false, // (request) → true when the gym commerce gate held its fulfilment (refund due recorded)
  raiseForEventPayment = null,      // ({ body, actorId, secondApprover }) → the unfulfilled-payment refund of an event payment
  // A1: two admins on refunds (MONEY_SECOND_APPROVER). Off: unchanged.
  secondApprover = moneySecondApproverOn,
  splitScopes = refundSplitScopesOn,   // REFUND_SPLIT_SCOPES: an admin-raised refund waits for a refunds_approve holder
  // Slice D. Both default to the flags (off): with both off nothing below changes.
  clawback = null,                     // ({ refund, actorId }) → refund-clawback-service raiseForRefund result (REFUND_STATEMENT_CLAWBACK)
  clawbackOn = refundStatementClawbackOn,
  endAccessDefault = refundEndAccessDefaultOn, // REFUND_END_ACCESS_DEFAULT: a full pass refund ends access unless endAccess:false
}) {
  const money = formatTsh;

  const EVENT_TELL = { refund_requested: 'requested', refund_preparing: 'requested_by_fitflex', refund_approved: 'approved', refund_rejected: 'rejected', refund_paid: 'paid' };

  // `textKey` names the wording (shared/notification-texts.mjs); several share one `type`.
  async function tell(refund, type, textKey, params) {
    // Event refunds are told bilingually by the events refund service; the other kinds go through
    // notification-texts in the member's language. A rejection's note is the reviewer's own words.
    if (refund.kind === 'event_order' && tellEvent) {
      try { await tellEvent(refund, EVENT_TELL[type] ?? 'requested', { note: type === 'refund_rejected' ? (params?.note ?? null) : null, noteSw: type === 'refund_rejected' ? (refund.decisionNoteSw ?? null) : null, reference: refund.paymentReference ?? null }); } catch { /* a notification never blocks a refund */ }
      return;
    }
    try {
      await notify(refund.memberId, { id: `ntf_${type}_${refund.id}`, type, ...notificationText(textKey, params), data: { refundId: refund.id, kind: refund.kind } });
    } catch { /* a notification never blocks a refund */ }
  }

  async function audit(action, actor, before, after, store = auditLog) {
    await store.insertAsync({ id: randomUUID(), at: nowIso(), actor: actor || null, action, target: after.id, before, after });
  }

  /** The refund still in play (not rejected) for a booking, order or payment, if any. */
  async function liveFor(kind, sourceId, store = refunds) {
    const field = SOURCE_FIELD[kind];
    return (await store.filterByColumnAsync(field, sourceId)).find(r => r.kind === kind && r.status !== 'rejected') || null;
  }

  /**
   * Slice D (decision 4): does approving this refund end the pass now? An explicit true/false always wins. With
   * REFUND_END_ACCESS_DEFAULT on and nothing sent, access ends only when the refund puts the WHOLE subscription back:
   * this refund together with the subscription's other approved or paid refunds covers every approved payment, and the
   * reason is not charged_twice or payment_error (a duplicate or mistaken charge says nothing about the pass itself).
   * Flag off: only an explicit true ends it (unchanged).
   */
  async function endsAccess(refund, explicit) {
    if (!refund.subscriptionId || !subscriptions) return false;
    if (explicit === true) return true;
    if (explicit === false || !endAccessDefault() || refund.kind !== 'subscription') return false;
    if (!END_ACCESS_DEFAULT_REASONS.includes(refund.reasonCode)) return false;
    const payments = (await paymentRequests.filterByColumnAsync('subscriptionId', refund.subscriptionId)).filter(p => p.status === 'approved');
    const owed = payments.reduce((t, p) => t + (Number(p.amountTzs) || 0), 0);
    if (!(owed > 0)) return false;
    const others = (await refunds.filterByColumnAsync('subscriptionId', refund.subscriptionId))
      .filter(r => r.id !== refund.id && r.kind === 'subscription' && ['approved', 'paid'].includes(r.status));
    const covered = Number(refund.amountTzs) + others.reduce((t, r) => t + (Number(r.amountTzs) || 0), 0);
    return covered >= owed;
  }

  // REFUND_END_ACCESS_DEFAULT on: endAccess is true, false or left out. Anything else ("false", 0, null-ish strings) is
  // refused rather than read as "not sent", which would apply the server default the sender meant to override.
  // Flag off: unchanged (only an explicit true is read).
  const badEndAccess = (body) => endAccessDefault() && body.endAccess != null && typeof body.endAccess !== 'boolean';

  // A refund a staff member raises is not approved by the raise when either flag is on: someone else decides it.
  const adminRaiseWaits = () => secondApprover() || splitScopes();

  /**
   * Raise a refund. `approved: true` is for refunds the terms grant outright
   * (an in-time cancellation); otherwise it waits for a decision.
   * Raising one that is already in play returns the existing refund.
   */
  async function raise({ memberId, kind, sourceId, subscriptionId = null, paymentRequestId = null, amountTzs, currency = 'TZS',
    reasonCode, note = null, requestedBy = null, requestedRole = 'system', approved = false, tx = null }) {
    // `tx` ({ refunds, auditLog }) is the held-payments worklist writing the refund and its audit rows inside its own
    // database transaction; every other caller leaves it null and uses the shared stores.
    const refundStore = tx?.refunds ?? refunds;
    const auditStore = tx?.auditLog ?? auditLog;
    if (!REFUND_KINDS.includes(kind)) return fail('invalid_kind');
    // REFUND_SPLIT_SCOPES: raising must not stand in for approving. Any staff-started refund (raise endpoint, shop raise-refund,
    // admin cancellation) is left requested, whatever the caller asked for.
    if (requestedRole === 'admin' && approved && splitScopes()) approved = false;
    if (!REASONS.has(reasonCode)) return fail('invalid_reason', 400, { allowed: [...REASONS] });
    const amount = Math.round(Number(amountTzs));
    if (!Number.isFinite(amount) || amount <= 0) return fail('nothing_to_refund', 409);
    const existing = await liveFor(kind, sourceId, refundStore);
    if (existing) return { refund: existing, existing: true };
    const at = nowIso();
    const row = {
      id: `rfd_${randomUUID().slice(0, 10)}`, memberId, kind,
      subscriptionId, paymentRequestId: kind === 'subscription' ? sourceId : paymentRequestId,
      bookingId: kind === 'trainer_booking' ? sourceId : null,
      orderId: kind === 'shop_order' ? sourceId : null,
      amountTzs: amount, currency, reasonCode, note: text(note),
      status: approved ? 'approved' : 'requested',
      requestedBy, requestedRole,
      decidedBy: approved ? 'policy' : null, decidedAt: approved ? at : null, decisionNote: null,
      paidBy: null, paidAt: null, paymentReference: null, paidTo: null,
      createdAt: at, updatedAt: at,
    };
    let refund;
    try {
      refund = await refundStore.insertAsync(row);
    } catch (err) {
      if (err.code !== '23505' || tx) throw err; // raised at the same moment by someone else; in a transaction the caller maps the conflict (it is already aborted)
      return { refund: await liveFor(kind, sourceId), existing: true };
    }
    await audit('refund_raised', requestedBy, null, refund, auditStore);
    if (approved) {
      await tell(refund, 'refund_approved', 'refund_on_its_way', { amount: money(amount) });
    } else if (requestedRole === 'admin' && adminRaiseWaits()) {
      // Flag on: FitFlex raised it and a second admin still has to approve it. The member never asked,
      // so "we have your request" would be wrong.
      await tell(refund, 'refund_preparing', 'refund_preparing', { amount: money(amount) });
    } else {
      await tell(refund, 'refund_requested', 'refund_requested', { amount: money(amount) });
    }
    return { refund };
  }

  /** Member: ask for a pass or plan payment back (charged twice, never activated, other). */
  async function requestForPayment({ memberId, body = {} }) {
    const reasonCode = body.reasonCode;
    if (!MEMBER_REASONS.includes(reasonCode)) return fail('invalid_reason', 400, { allowed: MEMBER_REASONS });
    const note = text(body.note);
    if (reasonCode === 'other' && !note) return fail('note_required');
    let request = body.paymentRequestId ? await paymentRequests.findByIdAsync(body.paymentRequestId) : null;
    if (!request && body.subscriptionId) {
      request = (await paymentRequests.filterByColumnAsync('subscriptionId', body.subscriptionId))
        .filter(p => p.status === 'approved').sort((a, b) => +new Date(b.decidedAt || 0) - +new Date(a.decidedAt || 0))[0] || null;
    }
    // P4: a partner's payment for a partner invoice is not refundable through the member refund flow.
    if (!request || request.memberId !== memberId || isPartnerBillingPayment(request)) return fail('payment_not_found', 404);
    // Sessions and orders are refunded by cancelling them, which applies the right rule.
    if (!request.subscriptionId) return fail('cancel_instead', 409);
    if (request.status !== 'approved') return fail('payment_not_confirmed', 409);
    const out = await raise({
      memberId, kind: 'subscription', sourceId: request.id, subscriptionId: request.subscriptionId,
      amountTzs: request.amountTzs, currency: request.currency || 'TZS', reasonCode, note,
      requestedBy: memberId, requestedRole: 'member',
    });
    if (out.existing) return fail('refund_already_requested', 409, { refund: out.refund });
    return out;
  }

  /**
   * Admin: raise a refund for any confirmed pass or plan payment. Approved at
   * once, unless MONEY_SECOND_APPROVER is on: then it waits for another admin.
   * A refund raised from the held-payments worklist (`held`) is the exception: it is always left `requested`.
   */
  async function adminRaise({ body = {}, actorId, held = null }) {
    // `held` ({ maxAmountTzs, tx? }) is passed only by the held-payments worklist, which has already checked that the
    // request has a provider-confirmed payment nobody could take. It alone relaxes payment_not_confirmed and
    // cancel_instead below; the amount cap, the two-admin rule and one-refund-per-payment all still apply.
    // S4: money that arrived for an event order whose places are not possible (kind event_order, unfulfilled payment only).
    if (body.eventPaymentId && raiseForEventPayment) return raiseForEventPayment({ body, actorId, secondApprover: adminRaiseWaits() });
    if (badEndAccess(body)) return fail('invalid_end_access', 400);
    const request = body.paymentRequestId ? await paymentRequests.findByIdAsync(body.paymentRequestId) : null;
    if (!request) return fail('payment_not_found', 404);
    if (isPartnerBillingPayment(request)) return fail('use_partner_billing', 409); // P4: credits and refund requests live in partner billing
    // Gym directory Phase 1: a custom pass or trainer session that was paid for but never started, because its gym could
    // no longer take it, has nothing to cancel: Finance raises its refund here, like any plan's.
    if (!held && !request.subscriptionId && !(await heldByGymGate(request))) return fail('cancel_instead', 409);
    if (!held && request.status !== 'approved') return fail('payment_not_confirmed', 409);
    const amountTzs = body.amountTzs ?? (held ? held.maxAmountTzs : null) ?? request.amountTzs;
    if (held && !(Number(amountTzs) > 0)) return fail('nothing_to_refund', 409);
    if (Number(amountTzs) > Number(held ? held.maxAmountTzs : request.amountTzs)) return fail('amount_exceeds_payment', 400);
    const out = await raise({
      memberId: request.memberId, kind: 'subscription', sourceId: request.id, subscriptionId: request.subscriptionId ?? null,
      amountTzs, currency: request.currency || 'TZS', reasonCode: body.reasonCode || 'payment_error', note: body.note,
      requestedBy: actorId, requestedRole: 'admin', // A held-payment refund is never policy-approved: it is always left `requested`, whatever the second-person flags say,
      // so a separate approve step (and then the mark-paid step) is always needed.
      approved: held ? false : !adminRaiseWaits(), tx: held?.tx ?? null,
    });
    if (out.existing) return fail('refund_already_requested', 409, { refund: out.refund });
    // Slice D: a refund approved by the raise itself (no second approver) takes the same end-access rule as a decision.
    if (endAccessDefault() && out.refund?.status === 'approved' && await endsAccess(out.refund, body.endAccess)) {
      const at = nowIso();
      await subscriptions.updateByIdAsync(out.refund.subscriptionId, { expiresAt: at, renewsAt: at });
    }
    return out;
  }

  /** Admin: approve or reject a requested refund. Rejecting needs a note the member sees. */
  async function decide({ id, body = {}, actorId }) {
    if (!['approve', 'reject'].includes(body.decision)) return fail('invalid_decision', 400, { allowed: ['approve', 'reject'] });
    if (badEndAccess(body)) return fail('invalid_end_access', 400);
    const prior = await refunds.findByIdAsync(id);
    if (!prior) return fail('refund_not_found', 404);
    if (prior.status !== 'requested') return fail('already_decided', 409, { refundStatus: prior.status });
    // Flag on: whoever raised a refund cannot approve it (rejecting your own is allowed: no money moves).
    if (body.decision === 'approve' && adminRaiseWaits() && prior.requestedRole === 'admin' && prior.requestedBy === actorId) {
      return fail('cannot_approve_own_request', 403);
    }
    const note = text(body.note);
    const noteSw = text(body.noteSw, 500);
    if (body.decision === 'reject' && !note) return fail('note_required');
    let amountTzs = prior.amountTzs;
    if (body.decision === 'approve' && body.amountTzs != null) {
      amountTzs = Math.round(Number(body.amountTzs));
      if (!Number.isFinite(amountTzs) || amountTzs <= 0 || amountTzs > prior.amountTzs) return fail('invalid_amount');
    }
    const at = nowIso();
    // Only while it is still waiting: two staff members deciding at once cannot both succeed.
    const refund = await updateIf(refunds, id, { status: 'requested' }, {
      status: body.decision === 'approve' ? 'approved' : 'rejected', amountTzs,
      decidedBy: actorId, decidedAt: at, decisionNote: note, ...(noteSw ? { decisionNoteSw: noteSw } : {}), updatedAt: at,
    });
    if (!refund) return fail('already_decided', 409);
    // A pass or plan refunded in full stops giving access, when the reviewer says so.
    if (refund.status === 'approved' && (endAccessDefault() ? await endsAccess(refund, body.endAccess) : (body.endAccess === true && refund.subscriptionId && subscriptions))) {
      await subscriptions.updateByIdAsync(refund.subscriptionId, { expiresAt: at, renewsAt: at });
    }
    await audit(`refund_${refund.status}`, actorId, prior, refund);
    try {
      if (refund.status === 'approved') await onApproved(refund);
      else await onRejected(refund);
    } catch (err) {
      // The decision is recorded; the places were not updated. Say so where staff will find it (the sweep re-applies paid refunds).
      console.error('[refunds] decided refund not applied to its source:', refund.id, err?.message);
      try { await audit('refund_decided_source_not_updated', actorId, null, { id: refund.id, kind: refund.kind, error: String(err?.message || err).slice(0, 300) }); } catch { /* logged above */ }
    }
    if (refund.status === 'approved') {
      await tell(refund, 'refund_approved', 'refund_approved', { amount: money(refund.amountTzs) });
    } else {
      await tell(refund, 'refund_rejected', 'refund_rejected', { note });
    }
    return { refund };
  }

  /**
   * Withdraw a refund that is no longer owed (for example the sponsor stopped
   * covering the session it was raised for). Only one not yet paid, and only
   * one raised for that reason: a paid refund is returned as it is.
   */
  async function withdraw({ kind, sourceId, reasonCode, note, actorId = null }) {
    const prior = await liveFor(kind, sourceId);
    if (!prior || prior.reasonCode !== reasonCode) return { refund: null, withdrawn: false };
    if (prior.status === 'paid') return { refund: prior, withdrawn: false, alreadyPaid: true };
    const at = nowIso();
    const refund = await refunds.updateByIdAsync(prior.id, {
      status: 'rejected', decidedBy: actorId || 'policy', decidedAt: at, decisionNote: text(note) || 'No longer owed', updatedAt: at,
    });
    await audit('refund_withdrawn', actorId, prior, refund);
    await tell(refund, 'refund_rejected', 'refund_withdrawn', { note: refund.decisionNote });
    return { refund, withdrawn: true };
  }

  /** Admin: record that an approved refund was sent, with the payment reference. */
  async function markPaid({ id, body = {}, actorId }) {
    const prior = await refunds.findByIdAsync(id);
    if (!prior) return fail('refund_not_found', 404);
    if (prior.status === 'paid') return fail('already_paid', 409, { refundStatus: 'paid' });
    if (prior.status !== 'approved') return fail('refund_not_approved', 409, { refundStatus: prior.status });
    // Flag on: whoever approved a refund does not also record it paid. Policy approvals ('policy') are not people.
    // REFUND_SPLIT_SCOPES counts too: one person holding both refunds_approve and refunds_pay still cannot do both (super-admin included).
    if (adminRaiseWaits() && prior.decidedBy && prior.decidedBy === actorId) return fail('cannot_pay_own_approval', 403);
    // A refund approved by policy but started by a staff member (admin cancelling a paid session or
    // order, re-raising a missing shop refund) had one person behind it: someone else records it paid.
    // Refunds a member, vendor or trainer started stay payable by any admin.
    if (secondApprover() && prior.decidedBy === 'policy' && prior.requestedBy && prior.requestedBy === actorId) {
      return fail('cannot_pay_own_request', 403);
    }
    const reference = text(body.paymentReference, 120);
    if (!reference) return fail('payment_reference_required');
    const blocked = await beforePaid(prior);
    if (blocked?.error) return fail(blocked.error, blocked.status || 409);
    const at = nowIso();
    // Only an approved refund that nobody has paid yet: a double click or two staff members record one payment.
    const refund = await updateIf(refunds, id, { status: 'approved' }, {
      status: 'paid', paidBy: actorId, paidAt: at, paymentReference: reference, paidTo: text(body.paidTo, 120), updatedAt: at,
    });
    if (!refund) {
      const now = await refunds.findByIdAsync(id);
      return fail(now?.status === 'paid' ? 'already_paid' : 'refund_not_approved', 409, { refundStatus: now?.status });
    }
    await audit('refund_paid', actorId, prior, refund);
    try {
      await onPaid(refund);
    } catch (err) {
      // The refund is recorded; what it was for was not updated. Say so where staff will find it.
      console.error('[refunds] paid refund not applied to its source:', refund.id, err?.message);
      try { await audit('refund_paid_source_not_updated', actorId, null, { id: refund.id, kind: refund.kind, error: String(err?.message || err).slice(0, 300) }); } catch { /* logged above */ }
    }
    await tell(refund, 'refund_paid', 'refund_paid', { amount: money(refund.amountTzs), reference });
    // Slice D: a pass refund paid after its cycle was settled claws the money back through a settlement adjustment.
    // Off: the response is exactly { refund }. Never blocks the refund (it is recorded already); a failure is audited and retried by the sweep.
    if (clawback && clawbackOn() && refund.kind === 'subscription') {
      let result;
      try {
        result = await clawback({ refund, actorId });
      } catch (err) {
        console.error('[refunds] paid refund not clawed back:', refund.id, err?.message);
        try { await audit('refund_clawback_failed', actorId, null, { id: refund.id, kind: refund.kind, error: String(err?.message || err).slice(0, 300) }); } catch { /* logged above */ }
        result = { status: 'failed', error: 'clawback_failed' };
      }
      return { refund, clawback: result };
    }
    return { refund };
  }

  const byNewest = (a, b) => +new Date(b.createdAt || 0) - +new Date(a.createdAt || 0);

  /** Member: my refunds, newest first. */
  async function listMine(memberId) {
    const rows = (await refunds.filterByColumnAsync('memberId', memberId)).sort(byNewest);
    const extra = await enrichRows(rows);
    // Event refunds also say which event and order they are for (the payer's phone and the policy internals stay with staff).
    // Event refunds go back as the member-facing RefundView only (L1): no staff ids, notes, payout destination or reference until paid.
    // An organisation's refund is shown only to a coordinator who still holds a billing role (ruling b).
    const view = r => ({ ...refundView(r), kind: r.kind, eventOrderId: r.eventOrderId ?? null, event: extra.get(r.id).event, orderReference: extra.get(r.id).orderReference });
    return { refunds: rows.filter(r => !extra.get(r.id)?.hiddenFromMember).map(r => (extra.has(r.id) ? view(r) : r)) };
  }

  /**
   * Where a refund stands in the two-admin workflow (admin list, flag on only):
   *   approvalStage: awaiting_approval | awaiting_payment | null
   *   approveNotBy: the admin who raised it (admin-raised, still requested)
   *   payNotBy:     the admin who approved it (approved, not yet paid)
   */
  function secondApproval(r) {
    const approveNotBy = r.status === 'requested' && r.requestedRole === 'admin' ? (r.requestedBy || null) : null;
    // Who may not record it paid: the approver, or (policy approval) the staff member who started it.
    const payNotBy = r.status !== 'approved' ? null
      : r.decidedBy && r.decidedBy !== 'policy' ? r.decidedBy
        : (r.requestedRole === 'admin' ? (r.requestedBy || null) : null);
    const approvalStage = r.status === 'requested' ? 'awaiting_approval' : r.status === 'approved' ? 'awaiting_payment' : null;
    return { secondApproverRequired: true, approvalStage, approveNotBy, payNotBy };
  }

  /** Admin: refunds, optionally by status, with who they are for. */
  async function adminList({ status } = {}) {
    if (status && !REFUND_STATUSES.includes(status)) return fail('invalid_status', 400, { allowed: REFUND_STATUSES });
    const rows = (status ? await refunds.filterByColumnAsync('status', status) : await refunds.allAsync()).sort(byNewest);
    const people = await users.filterByColumnInAsync('id', [...new Set(rows.map(r => r.memberId))]);
    const byId = new Map(people.map(u => [u.id, u]));
    // Staff who acted on each row, by name (null for members, 'policy' and anyone not portal/admin staff).
    const nameOf = await staffNameLookup(users, rows, ['requestedBy', 'decidedBy', 'paidBy']);
    const twoAdmins = secondApprover();
    const extra = await enrichRows(rows);
    return {
      refunds: rows.map((r) => {
        const u = byId.get(r.memberId);
        return {
          ...r,
          ...(extra.has(r.id) ? (({ hiddenFromMember, ...rest }) => rest)(extra.get(r.id)) : {}),
          member: u ? { id: u.id, displayName: u.displayName || null, phone: u.phone || null, email: u.email || null } : null,
          requestedByName: nameOf(r.requestedBy),
          decidedByName: nameOf(r.decidedBy),
          paidByName: nameOf(r.paidBy),
          ...(twoAdmins ? secondApproval(r) : {}),
        };
      }),
    };
  }

  return { raise, withdraw, liveFor, requestForPayment, adminRaise, decide, markPaid, listMine, adminList };
}
