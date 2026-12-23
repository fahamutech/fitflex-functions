// Partner monetisation · P5c: partner invoice payment through the AzamPay SANDBOX (owner decisions P5C-1..P5C-5, 2026-12-23).
//
//   checkout      the billing-account owner (P5C-3) asks to pay ONE issued invoice; the server takes the whole balance as the
//                 amount (P5C-2), records the attempt (T1), then — with no lock held — asks AzamPay for an MNO push (no retry),
//                 then records AzamPay's answer (T2). A timeout is not a failure: the attempt waits for a callback.
//   handleCallback a SIGNED callback naming a P5c reference: everything comes from OUR attempt row, never from the callback.
//                 Verified = signed + our clientId (checked by the route) + our reference + same environment + success +
//                 amount equal to the snapshot (the amount is not signed). Recorded first (T3), then allocated (T4).
//                 Anything else is recorded with no financial effect, or held as a case for two people.
//   allocateAttempt T4: one notice (submitted by the payer, verified by system:azampay-verifier, decided by
//                 system:partner-billing-allocator), one decided PaymentRequest (R-13 applies), the P4 allocation (exact /
//                 partial / overpayment → non-cash credit once), activation in a savepoint (failure → paid, not applied).
//   reconcile     the scheduled recovery: expire unanswered attempts, finish recorded verifications (bounded), check the books.
//   provider_payment_resolve  the two-person request that closes a held case (allocate with evidence, or no funds).
//
// No real money: every row is a TEST row; AZAMPAY_ENV=live is refused; no automatic refund, no stored payment credentials,
// no recurring mandate. Phone numbers: only the last three digits are kept or logged.
import { createHash } from 'node:crypto';
import { invoiceBalance, referenceKey, eatDate } from '../shared/partner-billing.mjs';
import { requestHash, validKey, keyLock } from '../shared/request-idempotency.mjs';
import { safeErrorCode } from '../shared/safe-error.mjs';
import { toMsisdn, networkFor, maybeSent } from '../integrations/payments/azampay.mjs';
import {
  LIVE_ATTEMPT_STATUSES, CLOSED_NO_MONEY, PROMPT_WAIT_MS, MAX_ALLOCATION_TRIES, ALLOCATION_RETRY_AFTER_MS, PROVIDER_MAX_AMOUNT_TZS, STALE_CASE_MS,
  SYSTEM_VERIFIER, SYSTEM_ALLOCATOR, PROVIDER_CASE_RESOLUTIONS, ATTEMPT_STATUSES,
  attemptReference, isAttemptReference, validTransactionId, callbackAmount, stageOf, phoneLast3,
} from '../shared/partner-provider-payments.mjs';

const RECONCILE_LOCK = 'partner-provider-reconcile';

export function createPartnerProviderPaymentService({
  db, billing,
  // The AzamPay client (or a test double): { environment, initiatePayment, parseCallback }. Null: nothing can be initiated.
  client = () => null,
  now = () => new Date(),
  flags = {},
  logger = console,
  registerKinds = true,
}) {
  const B = billing.internals;
  const { run, refuse, fail, event, audit, notify, uid, iso, n } = B;
  const off = () => fail('feature_disabled', 404);
  const on = name => Boolean(flags[name]?.());
  const provider = () => (typeof client === 'function' ? client() : client);

  const attemptShape = (a, { admin = false } = {}) => ({
    id: a.id, reference: a.reference, invoiceId: a.invoiceId, invoiceNumber: a.invoiceNumber, amountTzs: n(a.amountTzs), currency: a.currency,
    provider: a.provider, channel: a.channel, operator: a.operator, phoneLast3: a.phoneLast3, status: a.status, stage: stageOf(a.status),
    failureReason: a.failureReason ?? null, createdAt: iso(a.createdAt), expiresAt: iso(a.expiresAt), verifiedAt: iso(a.verifiedAt), allocatedAt: iso(a.allocatedAt),
    isTest: true,
    ...(admin ? {
      billingAccountId: a.billingAccountId, environment: a.environment, initiatedBy: a.initiatedBy, initiationOutcome: a.initiationOutcome ?? null,
      providerRequestRef: a.providerRequestRef ?? null, providerTransactionId: a.providerTransactionId ?? null, verifiedAmountTzs: a.verifiedAmountTzs == null ? null : n(a.verifiedAmountTzs),
      verification: a.verification ?? null, noticeId: a.noticeId ?? null, paymentRequestId: a.paymentRequestId ?? null, allocation: a.allocation ?? null,
      allocationTries: a.allocationTries, lastAllocationError: a.lastAllocationError ?? null, initiatedAt: iso(a.initiatedAt), closedAt: iso(a.closedAt), updatedAt: iso(a.updatedAt),
    } : {}),
  });
  const eventShape = e => ({ id: e.id, receivedAt: iso(e.receivedAt), signed: e.signed, environment: e.environment, providerStatus: e.providerStatus, operator: e.operator,
    providerTransactionId: e.providerTransactionId, amountTzs: e.amountTzs == null ? null : n(e.amountTzs), outcome: e.outcome, detail: e.detail ?? null });
  const caseShape = c => ({ id: c.id, attemptId: c.attemptId, billingAccountId: c.billingAccountId, invoiceId: c.invoiceId, kind: c.kind, providerTransactionId: c.providerTransactionId,
    reportedAmountTzs: c.reportedAmountTzs == null ? null : n(c.reportedAmountTzs), expectedAmountTzs: n(c.expectedAmountTzs), status: c.status, resolution: c.resolution ?? null,
    requestId: c.requestId ?? null, noticeId: c.noticeId ?? null, resolvedBy: c.resolvedBy ?? null, resolvedAt: iso(c.resolvedAt), openedAt: iso(c.openedAt), isTest: true });

  // ── Checkout (partner) ────────────────────────────────────────────────────
  /**
   * POST /partner/billing/invoices/:id/checkout. `billingAccountId` is the caller's OWN account (the route resolves it from
   * the signed-in owner only; staff, employees and payout owners have none here). Same key + same request → the original
   * attempt; same key + anything different → 409 idempotency_key_conflict.
   */
  async function checkout({ billingAccountId, actor, invoiceId, operator, phone, idempotencyKey }) {
    if (!on('checkout')) return off();
    if (!on('initiation')) return fail('provider_initiation_disabled', 409);
    const c = provider();
    if (!c) return fail('provider_not_configured', 503);
    // P5C-5: sandbox only. A live configuration is refused, whatever its credentials.
    if (c.environment !== 'sandbox') return fail('provider_environment_not_sandbox', 409);
    if (!validKey(idempotencyKey)) return fail('invalid_field', 400, { field: 'idempotencyKey', pattern: '8-100 of A-Z a-z 0-9 _ - : .' });
    const msisdn = toMsisdn(phone);
    if (!msisdn) return fail('invalid_field', 400, { field: 'phone' });
    const network = networkFor(msisdn, operator || null);
    if (!network) return fail('invalid_field', 400, { field: 'operator' });
    // What was asked, hashed: a replay must ask for the same invoice, network and phone ending. Only the last three digits go
    // into the hash (a full-number hash could be reversed by trying every number with that ending; review finding M2).
    const rHash = requestHash('partner_invoice_checkout', { invoiceId: String(invoiceId), network, phoneLast3: phoneLast3(msisdn) });
    const t1 = await run(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [keyLock('partner_provider_checkout', billingAccountId, idempotencyKey)]);
      const prior = await trx('PartnerPaymentAttempt').where({ billingAccountId, idempotencyKey }).first();
      if (prior) {
        if (prior.requestHash !== rHash) refuse('idempotency_key_conflict', 409, { attemptId: prior.id });
        return { status: 200, replayed: true, attempt: prior };
      }
      const invoice = await trx('PartnerInvoice').where({ id: invoiceId }).forUpdate().first();
      // Someone else's invoice reads as "not found" (no cross-account existence).
      if (!invoice || invoice.billingAccountId !== billingAccountId || invoice.status === 'draft') refuse('not_found', 404);
      if (!['issued', 'partially_paid'].includes(invoice.status) || invoice.lapsedAt) refuse('invoice_not_payable', 409, { invoiceStatus: invoice.status, lapsed: Boolean(invoice.lapsedAt) });
      if (invoice.currency && invoice.currency !== 'TZS') refuse('currency_not_supported', 409);
      const account = await trx('PartnerBillingAccount').where({ id: billingAccountId }).first();
      if (!account || account.status !== 'active') refuse('account_not_active', 409);
      const amount = invoiceBalance(invoice);
      if (!(amount > 0)) refuse('nothing_to_pay', 409);
      if (amount > PROVIDER_MAX_AMOUNT_TZS) refuse('amount_above_provider_limit', 409, { maxTzs: PROVIDER_MAX_AMOUNT_TZS });
      const live = await trx('PartnerPaymentAttempt').where({ invoiceId }).whereIn('status', LIVE_ATTEMPT_STATUSES).first('id', 'status');
      if (live) refuse('attempt_in_progress', 409, { attemptId: live.id });
      // A manual "I have paid" waiting for finance: a second, automated payment would very likely pay twice.
      const manual = await trx('PartnerPaymentNotice').where({ invoiceId }).whereIn('status', ['submitted', 'verified']).first('id');
      if (manual) refuse('manual_payment_pending', 409);
      // Money for this invoice is already held for review: a new push could pay twice (review finding L6).
      if (await trx('PartnerProviderCase').where({ invoiceId, status: 'open' }).first('id')) refuse('provider_payment_under_review', 409);
      const at = now();
      const id = uid('pat');
      await trx('PartnerPaymentAttempt').insert({
        id, reference: attemptReference(), billingAccountId, invoiceId, invoiceNumber: invoice.number, amountTzs: amount, currency: 'TZS', provider: 'azampay',
        environment: c.environment, channel: 'mno', operator: network, phoneLast3: phoneLast3(msisdn), initiatedBy: actor, idempotencyKey, requestHash: rHash,
        status: 'initiating', createdAt: at, initiatedAt: at, expiresAt: new Date(+at + PROMPT_WAIT_MS), updatedAt: at, isTest: true,
      });
      await event(trx, { kind: 'provider_checkout_started', billingAccountId, refType: 'payment_attempt', refId: id, actor, data: { invoiceId, amountTzs: amount, operator: network, environment: c.environment } });
      await audit(trx, { actor, action: 'partner_provider_checkout_started', target: id, after: { invoiceId, amountTzs: amount, operator: network } });
      return { status: 201, attempt: await trx('PartnerPaymentAttempt').where({ id }).first() };
    });
    if (t1.error || t1.replayed) return t1.error ? t1 : { status: 200, replayed: true, attempt: attemptShape(t1.attempt) };
    const a = t1.attempt;
    // The provider call: no transaction, no lock, no retry (a blind retry could charge twice).
    let answer;
    try {
      const r = await c.initiatePayment({ msisdn, amountTzs: n(a.amountTzs), reference: a.reference, network });
      answer = { status: 'pending_provider', initiationOutcome: 'accepted', providerRequestRef: r?.transactionId ? String(r.transactionId).slice(0, 100) : null };
    } catch (err) {
      answer = maybeSent(err)
        ? { status: 'pending_provider', initiationOutcome: 'unknown' } // timeout / 5xx: AzamPay may have sent the prompt
        : { status: 'failed', initiationOutcome: 'refused', failureReason: `provider_${safeCode(err?.code)}`, closedAt: now() };
    }
    // T2. A callback may already have moved the attempt on: only an attempt still initiating is changed.
    await db('PartnerPaymentAttempt').where({ id: a.id, status: 'initiating' }).update({ ...answer, updatedAt: now() });
    const after = await db('PartnerPaymentAttempt').where({ id: a.id }).first();
    logger.info?.(`[partner-provider] checkout ${JSON.stringify({ attempt: a.id, status: after.status, outcome: after.initiationOutcome ?? null, phone: `***${a.phoneLast3}` })}`);
    return { status: 201, attempt: attemptShape(after) };
  }
  const safeCode = v => (typeof v === 'string' && /^[a-z0-9_]{1,40}$/i.test(v) ? v.toLowerCase() : 'error');

  // ── Callback ─────────────────────────────────────────────────────────────
  /**
   * From POST /webhooks/azampay, after the route checked clientId, the callback user/password and the signature.
   * → null when the reference is not a P5c reference (the member flow handles it), else { status, ... }.
   */
  async function handleCallback(payload, { signed }) {
    const ref = String(payload?.utilityref ?? '').trim().toLowerCase();
    if (!isAttemptReference(ref)) return null;
    const c = provider();
    const statusText = String(payload?.transactionstatus ?? '').trim().toLowerCase();
    const providerStatus = statusText === 'success' ? 'success' : ['failure', 'failed'].includes(statusText) ? 'failure' : null;
    const transid = payload?.transid == null ? '' : String(payload.transid).trim();
    const amountTzs = callbackAmount(payload?.amount);
    const operator = payload?.operator == null ? null : String(payload.operator).slice(0, 40);
    const attempt = await db('PartnerPaymentAttempt').where({ reference: ref }).first();
    const base = { attemptId: attempt?.id ?? null, reference: ref, signed: Boolean(signed), environment: c?.environment ?? null, providerStatus: providerStatus ?? statusText.slice(0, 20) ?? null,
      operator, providerTransactionId: validTransactionId(transid) ? transid : null, amountTzs: amountTzs ?? null };
    const record = async (q, outcome, { dedupe = null, detail = null } = {}) => {
      const rows = await q('PartnerProviderEvent').insert({ id: uid('ppe'), ...base, dedupeKey: dedupe, outcome, detail, receivedAt: now(), isTest: true }).onConflict('dedupeKey').ignore().returning('id');
      return rows[0]?.id ?? null;
    };
    if (!attempt) { await record(db, 'unmatched'); return { status: 200, ok: true, ignored: 'unknown_reference' }; }
    // P5C-1: never on an unsigned callback, sandbox included. Recorded, no effect.
    if (!signed) { await record(db, 'unsigned_ignored'); return { status: 200, ok: true, ignored: 'unsigned' }; }
    if (!providerStatus) { await record(db, 'malformed'); return { status: 400, error: 'invalid_payload' }; }
    if (!c || attempt.environment !== c.environment) { await record(db, 'environment_mismatch'); return { status: 200, ok: true, ignored: 'environment_mismatch' }; }
    // A SIGNED success we cannot read (amount not whole shillings, or a transaction id we cannot use as a single-use
    // reference) is still money reported for our attempt: held for two people, never dropped (review findings M3, M4).
    if (providerStatus === 'success' && (amountTzs == null || !usableTransactionId(transid))) return holdUnreadable(attempt, record, { transid, amountTzs });
    if (!validTransactionId(transid)) { await record(db, 'malformed'); return { status: 400, error: 'invalid_payload' }; }
    // Per attempt: the same transaction reported for a DIFFERENT attempt is not a duplicate; it is held as a reference conflict.
    const dedupe = `${attempt.id}:${transid}:${providerStatus}`;
    if (providerStatus === 'failure') return failure(attempt, record, dedupe);
    const out = await verify(attempt, record, dedupe, { transid, amountTzs, operator });
    if (out.allocate) {
      const r = await allocateAttempt(attempt.id);
      return { status: 200, ok: true, state: r.state ?? 'verification_pending' };
    }
    return out;
  }

  async function failure(attempt, record, dedupe) {
    return run(async (trx) => {
      const a = await trx('PartnerPaymentAttempt').where({ id: attempt.id }).forUpdate().first();
      if (!['initiating', 'pending_provider'].includes(a.status)) {
        const e = await record(trx, 'late_failure_ignored', { dedupe });
        return { status: 200, ok: true, ...(e ? { ignored: 'late_failure' } : { duplicate: true }) };
      }
      const e = await record(trx, 'failure_recorded', { dedupe });
      if (!e) return { status: 200, ok: true, duplicate: true };
      await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status: 'failed', failureReason: 'provider_reported_failure', closedAt: now(), updatedAt: now() });
      await event(trx, { kind: 'provider_payment_failed', billingAccountId: a.billingAccountId, refType: 'payment_attempt', refId: a.id, actor: SYSTEM_VERIFIER, data: { invoiceId: a.invoiceId } });
      await notify(trx, { billingAccountId: a.billingAccountId, template: 'provider_payment_failed', key: a.id, payload: { attemptId: a.id, invoiceId: a.invoiceId } });
      return { status: 200, ok: true, state: 'failed' };
    });
  }

  /** T3: record the verification (or hold the money as a case). Commits before allocation: a crash after this loses nothing. */
  async function verify(attempt, record, dedupe, { transid, amountTzs, operator }) {
    return run(async (trx) => {
      const a = await trx('PartnerPaymentAttempt').where({ id: attempt.id }).forUpdate().first();
      if (a.providerTransactionId === transid) {
        await record(trx, 'duplicate');
        return { status: 200, ok: true, duplicate: true, ...(['verification_pending', 'verified'].includes(a.status) ? { allocate: true } : {}) };
      }
      const hold = async (kind, nextStatus = null) => {
        const e = await record(trx, 'held', { dedupe, detail: kind });
        if (!e) return { status: 200, ok: true, duplicate: true };
        await trx('PartnerProviderCase').insert({ id: uid('ppc'), attemptId: a.id, billingAccountId: a.billingAccountId, invoiceId: a.invoiceId, kind, providerTransactionId: transid,
          reportedAmountTzs: amountTzs, expectedAmountTzs: a.amountTzs, status: 'open', openedAt: now(), isTest: true }).onConflict().ignore();
        if (nextStatus) await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status: nextStatus, providerTransactionId: a.providerTransactionId ?? transid, verifiedAmountTzs: amountTzs, updatedAt: now() });
        await event(trx, { kind: 'payment_needs_review', billingAccountId: a.billingAccountId, refType: 'payment_attempt', refId: a.id, actor: SYSTEM_VERIFIER, data: { reason: `provider_${kind}`, reportedAmountTzs: amountTzs, invoiceId: a.invoiceId } });
        await notify(trx, { billingAccountId: a.billingAccountId, template: 'provider_payment_held', key: `${a.id}:${transid}`, payload: { attemptId: a.id, invoiceId: a.invoiceId } });
        return { status: 200, ok: true, state: 'held', reason: kind };
      };
      // Another transaction for an attempt that already has one: money twice. Held, never applied automatically.
      if (a.providerTransactionId) return hold('second_success');
      // The transaction already belongs to another attempt (it cannot pay twice).
      if (await trx('PartnerPaymentAttempt').where({ providerTransactionId: transid }).whereNot({ id: a.id }).first('id')) return hold('reference_conflict');
      if (a.status === 'failed') return hold('success_after_failure', 'reconciliation_required');
      if (amountTzs !== n(a.amountTzs)) return hold('amount_mismatch', 'reconciliation_required');
      if (!['initiating', 'pending_provider', 'expired', 'cancelled'].includes(a.status)) return hold('success_for_closed_attempt');
      // Late success for an expired / cancelled attempt while a newer attempt for the same invoice is live: making this one
      // live again is impossible (one live attempt per invoice) and could pay twice. Held for two people (review finding H1).
      if (['expired', 'cancelled'].includes(a.status)
        && await trx('PartnerPaymentAttempt').where({ invoiceId: a.invoiceId }).whereNot({ id: a.id }).whereIn('status', LIVE_ATTEMPT_STATUSES).first('id')) {
        return hold('success_for_closed_attempt', 'reconciliation_required');
      }
      const e = await record(trx, 'verification_recorded', { dedupe });
      if (!e) return { status: 200, ok: true, duplicate: true };
      const at = now();
      const verification = {
        method: 'azampay_signed_callback', signature: 'valid', clientId: 'matched', reference: 'matched_attempt', environment: a.environment,
        providerStatus: 'success', operator, amount: 'equals_server_snapshot', currency: 'TZS (attempt snapshot; AzamPay sends no currency)',
        accountAndInvoice: 'from the attempt, not the callback', eventId: e, lateAfter: CLOSED_NO_MONEY.includes(a.status) ? a.status : null,
      };
      await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status: 'verification_pending', providerTransactionId: transid, verifiedAmountTzs: amountTzs, verification: JSON.stringify(verification), verifiedAt: at, updatedAt: at });
      await event(trx, { kind: 'provider_payment_verified', billingAccountId: a.billingAccountId, refType: 'payment_attempt', refId: a.id, actor: SYSTEM_VERIFIER, data: { amountTzs, invoiceId: a.invoiceId } });
      return { status: 200, ok: true, allocate: true };
    });
  }

  /** A transaction id that can be the single-use notice reference (R-13 key needs at least four letters or digits). */
  const usableTransactionId = t => validTransactionId(t) && referenceKey(t).length >= 4;
  /** A signed success we cannot verify automatically: recorded, held as a case for two people; the attempt waits for review. */
  async function holdUnreadable(attempt, record, { transid, amountTzs }) {
    const tid = usableTransactionId(transid) ? transid : null;
    const dedupe = `${attempt.id}:unreadable:${createHash('sha256').update(`${transid}|${amountTzs}`).digest('hex').slice(0, 24)}`;
    return run(async (trx) => {
      const a = await trx('PartnerPaymentAttempt').where({ id: attempt.id }).forUpdate().first();
      const e = await record(trx, 'held', { dedupe, detail: 'unreadable_success' });
      if (!e) return { status: 200, ok: true, duplicate: true };
      await trx('PartnerProviderCase').insert({ id: uid('ppc'), attemptId: a.id, billingAccountId: a.billingAccountId, invoiceId: a.invoiceId, kind: 'unreadable_success',
        providerTransactionId: tid, reportedAmountTzs: amountTzs ?? null, expectedAmountTzs: a.amountTzs, status: 'open', openedAt: now(), isTest: true }).onConflict().ignore();
      if (['initiating', 'pending_provider', 'failed', 'expired', 'cancelled'].includes(a.status)) {
        await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status: 'reconciliation_required', updatedAt: now() });
      }
      await event(trx, { kind: 'payment_needs_review', billingAccountId: a.billingAccountId, refType: 'payment_attempt', refId: a.id, actor: SYSTEM_VERIFIER, data: { reason: 'provider_unreadable_success', invoiceId: a.invoiceId } });
      await notify(trx, { billingAccountId: a.billingAccountId, template: 'provider_payment_held', key: `${a.id}:unreadable`, payload: { attemptId: a.id, invoiceId: a.invoiceId } });
      return { status: 200, ok: true, state: 'held', reason: 'unreadable_success' };
    });
  }

  // ── Allocation (T4) ──────────────────────────────────────────────────────
  /** Allocate a recorded verification. Idempotent: an attempt that has its notice is never allocated again. */
  async function allocateAttempt(attemptId) {
    try {
      const out = await run(async (trx) => {
        const a = await trx('PartnerPaymentAttempt').where({ id: attemptId }).forUpdate().first();
        if (!a) refuse('not_found', 404);
        if (!['verification_pending', 'verified'].includes(a.status) || a.noticeId) return { state: a.status };
        const at = now();
        const notice = await writeNotice(trx, {
          invoiceId: a.invoiceId, billingAccountId: a.billingAccountId, amountTzs: n(a.verifiedAmountTzs), transid: a.providerTransactionId, at,
          submittedBy: a.initiatedBy, submittedRole: 'partner', verifiedBy: SYSTEM_VERIFIER, decidedBy: SYSTEM_ALLOCATOR,
          evidenceRef: `azampay:${a.reference}`, verificationNote: 'AzamPay signed callback, amount equal to the server snapshot (P5C-1)',
          note: `TEST partner billing ${a.invoiceNumber} (AzamPay ${a.environment})`,
        });
        const result = await B.allocateNotice(trx, notice, SYSTEM_ALLOCATOR, at);
        const status = result.activation === 'failed' ? 'paid_unapplied' : 'allocated';
        await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status, noticeId: notice.id, paymentRequestId: notice.paymentRequestId, allocation: JSON.stringify(result), allocatedAt: at, closedAt: at, updatedAt: at });
        await afterAllocation(trx, a, result, notice.id);
        return { state: status, noticeId: notice.id, allocation: result };
      });
      // A refusal inside the step (e.g. a reference the notice cannot use) counts as a failed try, so it reaches people (M4).
      if (out?.error) throw Object.assign(new Error(out.error), { code: `REFUSED_${String(out.error).toUpperCase()}`.slice(0, 40) });
      return out;
    } catch (err) {
      const conflict = err?.code === '23505' && ['partner_notice_reference_uq', 'paymentrequest_cross_product_reference'].includes(err.constraint);
      if (conflict) {
        await toCase(attemptId, 'reference_conflict');
        return { state: 'reconciliation_required', reason: 'reference_conflict' };
      }
      const code = safeErrorCode(err);
      const [a] = await db('PartnerPaymentAttempt').where({ id: attemptId }).whereIn('status', ['verification_pending', 'verified'])
        .update({ allocationTries: db.raw('"allocationTries" + 1'), lastAllocationError: code, updatedAt: now() }).returning('*');
      logger.error?.(`[partner-provider] allocation failed attempt=${attemptId} code=${code}`);
      if (a && a.allocationTries >= MAX_ALLOCATION_TRIES) await toCase(attemptId, 'allocation_retries_exhausted');
      return { state: a?.status ?? 'unknown', error: 'allocation_failed', code };
    }
  }
  async function afterAllocation(trx, a, result, noticeId) {
    await event(trx, { kind: 'provider_payment_allocated', billingAccountId: a.billingAccountId, refType: 'payment_attempt', refId: a.id, actor: SYSTEM_ALLOCATOR, data: { noticeId, allocation: result.parts, invoiceStatus: result.invoiceStatus, activation: result.activation } });
    await notify(trx, { billingAccountId: a.billingAccountId, template: 'provider_payment_received', key: a.id, payload: { attemptId: a.id, invoiceId: a.invoiceId, amountTzs: n(a.verifiedAmountTzs) } });
    const credit = result.parts.filter(p => p.target === 'account_credit').reduce((s, p) => s + p.amountTzs, 0);
    if (credit > 0) await notify(trx, { billingAccountId: a.billingAccountId, template: 'provider_payment_credit', key: a.id, payload: { attemptId: a.id, amountTzs: credit } });
  }
  async function toCase(attemptId, kind) {
    await run(async (trx) => {
      const a = await trx('PartnerPaymentAttempt').where({ id: attemptId }).forUpdate().first();
      if (!a || !['verification_pending', 'verified'].includes(a.status)) return;
      await trx('PartnerProviderCase').insert({ id: uid('ppc'), attemptId: a.id, billingAccountId: a.billingAccountId, invoiceId: a.invoiceId, kind, providerTransactionId: a.providerTransactionId,
        reportedAmountTzs: a.verifiedAmountTzs, expectedAmountTzs: a.amountTzs, status: 'open', openedAt: now(), isTest: true }).onConflict().ignore();
      await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status: 'reconciliation_required', updatedAt: now() });
      await event(trx, { kind: 'payment_needs_review', billingAccountId: a.billingAccountId, refType: 'payment_attempt', refId: a.id, actor: SYSTEM_ALLOCATOR, data: { reason: `provider_${kind}`, invoiceId: a.invoiceId } });
      await notify(trx, { billingAccountId: a.billingAccountId, template: 'provider_payment_held', key: `${a.id}:${kind}`, payload: { attemptId: a.id, invoiceId: a.invoiceId } });
    });
  }
  /**
   * One notice + one decided PaymentRequest for provider money, inside the caller's transaction. The notice goes
   * submitted → verified (the database keeps decider ≠ submitter and decider ≠ verifier; three distinct identities are used here); allocateNotice marks it approved.
   * Method mobile_money with the AzamPay transaction as reference, so R-13 and partner_notice_reference_uq apply unchanged.
   */
  async function writeNotice(trx, x) {
    const key = referenceKey(x.transid);
    if (key.length < 4) refuse('reference_too_short', 409);
    const id = uid('ppn'); const requestId = uid('pay');
    const account = await trx('PartnerBillingAccount').where({ id: x.billingAccountId }).first();
    await trx('PartnerPaymentNotice').insert({
      id, invoiceId: x.invoiceId, billingAccountId: x.billingAccountId, amountTzs: x.amountTzs, method: 'mobile_money', reference: x.transid, referenceKey: key,
      paidOn: eatDate(x.at), evidenceRef: x.evidenceRef, status: 'submitted', submittedBy: x.submittedBy, submittedRole: x.submittedRole, submittedAt: x.at,
      paymentRequestId: requestId, isTest: true, updatedAt: x.at,
    });
    await trx('PaymentRequest').insert({ id: requestId, memberId: account.subjectId, subscriptionId: null, tier: null, amountTzs: x.amountTzs, status: 'pending',
      provider: 'azampay', reference: null, note: x.note, requestedAt: x.at, partnerNoticeId: id });
    await trx('PartnerPaymentNotice').where({ id }).update({ status: 'verified', verifiedBy: x.verifiedBy, verifiedAt: x.at, verificationNote: x.verificationNote, updatedAt: x.at });
    // Decided at once: no partner PaymentRequest is ever left pending under provider azampay (member sweeps never see one).
    await trx('PaymentRequest').where({ id: requestId, status: 'pending' }).update({ status: 'approved', reference: x.transid, verifiedBy: x.verifiedBy, verifiedAt: x.at, decidedBy: x.decidedBy, decidedAt: x.at });
    await event(trx, { kind: 'payment_notice_submitted', billingAccountId: x.billingAccountId, refType: 'payment_notice', refId: id, actor: x.submittedBy, data: { invoiceId: x.invoiceId, amountTzs: x.amountTzs, method: 'mobile_money', role: x.submittedRole, provider: 'azampay' } });
    await event(trx, { kind: 'payment_notice_verified', billingAccountId: x.billingAccountId, refType: 'payment_notice', refId: id, actor: x.verifiedBy });
    return trx('PartnerPaymentNotice').where({ id }).first();
  }

  // ── Recovery and daily reconciliation (job) ──────────────────────────────
  /**
   * Idempotent; one instance at a time (advisory lock; another instance returns skipped). Records a JobRun.
   *  1. Unanswered attempts past their wait → expired (no money moves; a later signed success is still accepted).
   *  2. Recorded verifications not yet allocated → allocated (bounded: MAX_ALLOCATION_TRIES, then a two-person case).
   *  3. Books: for every allocated attempt, allocation = verified amount; overall allocated + credited + held ≤ verified.
   */
  async function reconcile({ at = now(), force = false } = {}) {
    if (!force && !on('reconcile')) return { status: 200, skipped: 'switch_off' };
    const lock = await db.transaction();
    const runId = uid('job');
    try {
      const { rows: [{ ok }] } = await lock.raw('select pg_try_advisory_xact_lock(hashtext(?)) as ok', [RECONCILE_LOCK]);
      if (!ok) { await lock.rollback(); return { status: 200, skipped: 'another_instance' }; }
      await db('JobRun').insert({ id: runId, job: 'partner_provider_reconcile', status: 'running', startedAt: at }).catch(() => {});
      const expired = await db('PartnerPaymentAttempt').whereIn('status', ['initiating', 'pending_provider']).where('expiresAt', '<', at)
        .update({ status: 'expired', failureReason: 'no_provider_answer', closedAt: at, updatedAt: at }).returning(['id', 'billingAccountId']);
      for (const e of expired) await db.transaction(trx => event(trx, { kind: 'provider_payment_expired', billingAccountId: e.billingAccountId, refType: 'payment_attempt', refId: e.id, actor: SYSTEM_ALLOCATOR }));
      const due = await db('PartnerPaymentAttempt').whereIn('status', ['verification_pending', 'verified']).where('updatedAt', '<', new Date(+at - ALLOCATION_RETRY_AFTER_MS)).pluck('id');
      const retried = { allocated: 0, failed: 0 };
      for (const id of due) {
        const r = await allocateAttempt(id);
        if (r.error) retried.failed += 1; else retried.allocated += 1;
      }
      const synced = await syncFromNotices(at);
      const books = await checkBooks();
      const stale = await staleCounts(at);
      const stats = { expired: expired.length, retried, synced, books, stale, day: eatDate(at) };
      if (books.mismatches.length || stale.verificationPending || stale.openCases) {
        await db.transaction(trx => event(trx, { kind: 'provider_reconciliation_alert', billingAccountId: null, refType: 'job_run', refId: runId, actor: SYSTEM_ALLOCATOR, dedupeKey: `provider_reconciliation_alert:${eatDate(at)}`, data: stats })).catch(() => {});
      }
      await db('JobRun').where({ id: runId }).update({ status: 'ok', finishedAt: now(), stats: JSON.stringify(stats) }).catch(() => {});
      await lock.commit();
      return { status: 200, ...stats };
    } catch (err) {
      await lock.rollback().catch(() => {});
      await db('JobRun').where({ id: runId }).update({ status: 'failed', finishedAt: now(), error: safeErrorCode(err) }).catch(() => {});
      logger.error?.(`[partner-provider] reconcile failed code=${safeErrorCode(err)}`);
      return { status: 500, error: 'reconcile_failed', code: safeErrorCode(err) };
    }
  }
  /**
   * The attempt follows its notice after allocation: a paid-but-unapplied attempt whose activation was finished later through
   * P4 (retry activation) becomes allocated; an attempt whose notice was reversed through the two-person payment_reversal
   * request becomes reversed. Reads the notice only; never moves money.
   */
  async function syncFromNotices(at) {
    const healed = await db('PartnerPaymentAttempt as a').join('PartnerPaymentNotice as n', 'n.id', 'a.noticeId')
      .where('a.status', 'paid_unapplied').where('n.activationStatus', 'done').whereNot('n.status', 'reversed').pluck('a.id');
    if (healed.length) await db('PartnerPaymentAttempt').whereIn('id', healed).update({ status: 'allocated', updatedAt: at });
    const reversed = await db('PartnerPaymentAttempt as a').join('PartnerPaymentNotice as n', 'n.id', 'a.noticeId')
      .whereIn('a.status', ['allocated', 'paid_unapplied']).where('n.status', 'reversed').pluck('a.id');
    if (reversed.length) await db('PartnerPaymentAttempt').whereIn('id', reversed).update({ status: 'reversed', updatedAt: at });
    return { activated: healed.length, reversed: reversed.length };
  }
  /** Allocated + credited for each provider notice equals what was verified; held money is never applied. */
  async function checkBooks() {
    const rows = await db('PartnerPaymentAttempt as a').whereIn('a.status', ['allocated', 'paid_unapplied'])
      .leftJoin('PartnerPaymentAllocation as l', 'l.noticeId', 'a.noticeId')
      .groupBy('a.id', 'a.verifiedAmountTzs').select('a.id', 'a.verifiedAmountTzs', db.raw('coalesce(sum(l."amountTzs"), 0)::bigint as applied'));
    const mismatches = rows.filter(r => n(r.applied) !== n(r.verifiedAmountTzs)).map(r => r.id);
    const totals = await figures({});
    const ok = totals.allocatedToInvoicesTzs + totals.creditedTzs <= totals.verifiedTzs;
    if (!ok) mismatches.push('totals');
    return { checked: rows.length, mismatches, totalsConsistent: ok };
  }
  async function staleCounts(at) {
    const count = async q => Number((await q.count({ c: '*' }).first())?.c ?? 0);
    return {
      verificationPending: await count(db('PartnerPaymentAttempt').whereIn('status', ['verification_pending', 'verified']).where('updatedAt', '<', new Date(+at - 10 * ALLOCATION_RETRY_AFTER_MS))),
      openCases: await count(db('PartnerProviderCase').where({ status: 'open' }).where('openedAt', '<', new Date(+at - STALE_CASE_MS))),
      reconciliationRequired: await count(db('PartnerPaymentAttempt').where({ status: 'reconciliation_required' })),
    };
  }

  // ── Reporting (Instruction 3 §8: initiation is not revenue; credit is not revenue) ──
  function scoped(q, { from, to, billingAccountId, column = 'createdAt', account = 'billingAccountId' }) {
    if (from) q.where(column, '>=', new Date(from));
    if (to) q.where(column, '<', new Date(to));
    if (billingAccountId) q.where(account, billingAccountId);
    return q;
  }
  async function figures(filter) {
    const sumWhere = async (statuses, col = 'amountTzs') => {
      const r = await scoped(db('PartnerPaymentAttempt'), filter).whereIn('status', statuses).sum({ t: col }).count({ c: '*' }).first();
      return { count: Number(r?.c ?? 0), tzs: n(r?.t) };
    };
    const initiated = await sumWhere(ATTEMPT_STATUSES);
    const pending = await sumWhere(['created', 'initiating', 'pending_provider']);
    const verifiedRows = await sumWhere(['verification_pending', 'verified', 'allocated', 'paid_unapplied', 'reversed'], 'verifiedAmountTzs');
    const unapplied = await sumWhere(['paid_unapplied'], 'verifiedAmountTzs');
    const failed = await sumWhere(['failed']); const expired = await sumWhere(['expired']);
    const alloc = await scoped(db('PartnerPaymentAttempt as a'), { ...filter, column: 'a.createdAt', account: 'a.billingAccountId' }).whereIn('a.status', ['allocated', 'paid_unapplied', 'reversed'])
      .join('PartnerPaymentAllocation as l', 'l.noticeId', 'a.noticeId').select('l.target').sum({ t: 'l.amountTzs' }).groupBy('l.target');
    const by = t => n(alloc.find(r => r.target === t)?.t);
    const held = await scoped(db('PartnerProviderCase'), { ...filter, column: 'openedAt' }).where({ status: 'open' }).sum({ t: 'reportedAmountTzs' }).count({ c: '*' }).first();
    return {
      isTestData: true, currency: 'TZS',
      initiatedCount: initiated.count, initiatedTzs: initiated.tzs, // asked for; NOT revenue
      pendingCount: pending.count, pendingTzs: pending.tzs,
      verifiedCount: verifiedRows.count, verifiedTzs: verifiedRows.tzs, // provider-verified receipts
      allocatedToInvoicesTzs: by('invoice'), // receipts applied to invoices
      creditedTzs: by('account_credit'), // non-cash account credit; NOT revenue
      paidNotAppliedCount: unapplied.count, paidNotAppliedTzs: unapplied.tzs,
      heldCount: Number(held?.c ?? 0), heldTzs: n(held?.t), // reported by AzamPay, not applied
      failedCount: failed.count, expiredCount: expired.count,
    };
  }

  // ── Admin reads ──────────────────────────────────────────────────────────
  const adminOff = () => !on('admin');
  async function listAttempts({ status, billingAccountId, invoiceId, from, to, limit = 50, offset = 0 } = {}) {
    if (adminOff()) return off();
    if (status && !ATTEMPT_STATUSES.includes(status)) return fail('invalid_field', 400, { field: 'status', allowed: ATTEMPT_STATUSES });
    const q = scoped(db('PartnerPaymentAttempt'), { from, to, billingAccountId });
    if (status) q.where({ status });
    if (invoiceId) q.where({ invoiceId });
    const size = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const rows = await q.orderBy('createdAt', 'desc').limit(size).offset(Math.max(Number(offset) || 0, 0));
    return { status: 200, isTestData: true, attempts: rows.map(a => attemptShape(a, { admin: true })) };
  }
  async function attemptDetail(id) {
    if (adminOff()) return off();
    const a = await db('PartnerPaymentAttempt').where({ id }).first();
    if (!a) return fail('not_found', 404);
    const events = await db('PartnerProviderEvent').where({ attemptId: id }).orderBy('receivedAt');
    const cases = await db('PartnerProviderCase').where({ attemptId: id }).orderBy('openedAt');
    return { status: 200, isTestData: true, attempt: attemptShape(a, { admin: true }), events: events.map(eventShape), cases: cases.map(caseShape) };
  }
  async function listCases({ status = 'open', limit = 100 } = {}) {
    if (adminOff()) return off();
    const q = db('PartnerProviderCase');
    if (status && status !== 'all') q.where({ status });
    return { status: 200, isTestData: true, cases: (await q.orderBy('openedAt').limit(Math.min(Number(limit) || 100, 500))).map(caseShape) };
  }
  async function unmatchedEvents({ limit = 50 } = {}) {
    if (adminOff()) return off();
    const rows = await db('PartnerProviderEvent').whereIn('outcome', ['unmatched', 'unsigned_ignored', 'malformed', 'environment_mismatch']).orderBy('receivedAt', 'desc').limit(Math.min(Number(limit) || 50, 200));
    return { status: 200, isTestData: true, events: rows.map(e => ({ ...eventShape(e), reference: e.reference })) };
  }
  async function summary({ from, to, billingAccountId } = {}) {
    if (adminOff()) return off();
    return { status: 200, ...(await figures({ from, to, billingAccountId })) };
  }
  async function health() {
    if (adminOff()) return off();
    const c = provider();
    const last = await db('JobRun').where({ job: 'partner_provider_reconcile' }).orderBy('startedAt', 'desc').first();
    const lastOk = await db('JobRun').where({ job: 'partner_provider_reconcile', status: 'ok' }).orderBy('startedAt', 'desc').first();
    return {
      status: 200, isTestData: true,
      switches: { provider: on('provider'), initiation: on('initiation'), checkout: on('checkout'), admin: on('admin'), reconcile: on('reconcile') },
      provider: { name: 'azampay', configured: Boolean(c), environment: c?.environment ?? null, initiationAllowed: Boolean(c) && c.environment === 'sandbox', collectionStatusQuery: false, statementApi: false },
      job: { lastRunAt: iso(last?.startedAt), lastStatus: last?.status ?? null, lastSuccessAt: iso(lastOk?.finishedAt ?? lastOk?.startedAt), lastError: last?.status === 'failed' ? last.error : null, lastStats: lastOk?.stats ?? null },
      stale: await staleCounts(now()),
    };
  }

  // ── Partner reads (own account only; no provider internals) ──────────────
  async function ownAttempt(billingAccountId, id) {
    if (!on('checkout')) return off();
    const a = await db('PartnerPaymentAttempt').where({ id }).first();
    if (!a || a.billingAccountId !== billingAccountId) return fail('not_found', 404);
    return { status: 200, attempt: attemptShape(a) };
  }
  async function ownInvoiceAttempts(billingAccountId, invoiceId) {
    if (!on('checkout')) return off();
    const rows = await db('PartnerPaymentAttempt').where({ billingAccountId, invoiceId }).orderBy('createdAt', 'desc').limit(50);
    return { status: 200, attempts: rows.map(a => attemptShape(a)) };
  }

  // ── Two-person resolution of a held case ─────────────────────────────────
  const KINDS = {
    provider_payment_resolve: {
      async prepare(trx, p) {
        // Only while the provider admin switch is on, also through the generic request route (review finding L5).
        if (!on('admin')) refuse('feature_disabled', 404);
        const c = await trx('PartnerProviderCase').where({ id: p.caseId }).forUpdate().first();
        if (!c) refuse('not_found', 404);
        if (c.status !== 'open') refuse('case_not_open', 409);
        if (!PROVIDER_CASE_RESOLUTIONS.includes(p.resolution)) refuse('invalid_field', 400, { field: 'resolution', allowed: PROVIDER_CASE_RESOLUTIONS });
        const evidenceRef = typeof p.evidenceRef === 'string' ? p.evidenceRef.trim().slice(0, 300) : '';
        if (evidenceRef.length < 5) refuse('invalid_field', 400, { field: 'evidenceRef' });
        let amountTzs = null; let transid = null;
        if (p.resolution === 'allocate') {
          amountTzs = Number(p.amountTzs);
          if (!Number.isInteger(amountTzs) || amountTzs < 1 || amountTzs > PROVIDER_MAX_AMOUNT_TZS) refuse('invalid_field', 400, { field: 'amountTzs' });
          // Never more than AzamPay reported for this case (a typo cannot become credit; review finding L7).
          if (c.reportedAmountTzs != null && amountTzs > n(c.reportedAmountTzs)) refuse('amount_above_reported', 409, { reportedAmountTzs: n(c.reportedAmountTzs) });
          // A case without a usable transaction (unreadable callback) needs the id from the AzamPay portal, single-use as always.
          transid = c.providerTransactionId ?? (typeof p.providerTransactionId === 'string' ? p.providerTransactionId.trim() : null);
          if (!transid || !usableTransactionId(transid)) refuse('provider_transaction_required', 409);
          if (await trx('PartnerPaymentNotice').where({ referenceKey: referenceKey(transid) }).whereIn('status', ['submitted', 'verified', 'approved']).first('id')) refuse('reference_already_used', 409);
        }
        return { billingAccountId: c.billingAccountId, payload: { caseId: c.id, resolution: p.resolution, amountTzs, evidenceRef, ...(transid && transid !== c.providerTransactionId ? { providerTransactionId: transid } : {}) },
          summary: { caseKind: c.kind, reportedAmountTzs: c.reportedAmountTzs == null ? null : n(c.reportedAmountTzs), expectedAmountTzs: n(c.expectedAmountTzs) } };
      },
      async apply(trx, r, p, actor) {
        const c = await trx('PartnerProviderCase').where({ id: p.caseId }).forUpdate().first();
        const a = await trx('PartnerPaymentAttempt').where({ id: c.attemptId }).forUpdate().first();
        const at = now();
        let noticeId = null; let result = null;
        if (p.resolution === 'allocate') {
          // Three different people: the payer submitted, the maker verified the evidence, the checker decides.
          const notice = await writeNotice(trx, {
            invoiceId: c.invoiceId, billingAccountId: c.billingAccountId, amountTzs: p.amountTzs, transid: c.providerTransactionId ?? p.providerTransactionId, at,
            submittedBy: a.initiatedBy, submittedRole: 'partner', verifiedBy: r.requestedBy, decidedBy: actor, evidenceRef: p.evidenceRef.slice(0, 300),
            verificationNote: `Held AzamPay payment (${c.kind}) confirmed by evidence; request ${r.id}`, note: `TEST partner billing ${a.invoiceNumber} (AzamPay case ${c.id})`,
          });
          result = await B.allocateNotice(trx, notice, actor, at);
          noticeId = notice.id;
          if (a.status === 'reconciliation_required' && !a.noticeId) {
            await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status: result.activation === 'failed' ? 'paid_unapplied' : 'allocated', noticeId, paymentRequestId: notice.paymentRequestId,
              providerTransactionId: a.providerTransactionId ?? c.providerTransactionId ?? p.providerTransactionId, verifiedAmountTzs: p.amountTzs, allocation: JSON.stringify(result), allocatedAt: at, closedAt: at, updatedAt: at });
          }
        } else if (a.status === 'reconciliation_required' && !a.noticeId) {
          await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status: 'failed', failureReason: 'resolved_no_funds', closedAt: at, updatedAt: at });
        }
        await trx('PartnerProviderCase').where({ id: c.id }).update({ status: 'resolved', resolution: p.resolution, requestId: r.id, noticeId, resolvedBy: actor, resolvedAt: at });
        await event(trx, { kind: 'provider_case_resolved', billingAccountId: c.billingAccountId, refType: 'provider_case', refId: c.id, actor, data: { resolution: p.resolution, amountTzs: p.amountTzs, noticeId, allocation: result?.parts ?? null } });
        return { caseId: c.id, resolution: p.resolution, noticeId, allocation: result?.parts ?? null };
      },
    },
  };
  if (registerKinds) billing.registerRequestKinds(KINDS);
  /** The maker's door to the request engine (route guarded by partner_billing_reconcile). */
  async function proposeResolution({ caseId, resolution, amountTzs, evidenceRef, providerTransactionId = undefined, reason, actor, idempotencyKey = null }) {
    if (adminOff()) return off();
    return billing.createRequest({ kind: 'provider_payment_resolve', payload: { caseId, resolution, amountTzs, evidenceRef, providerTransactionId }, reason, actor, idempotencyKey });
  }

  return {
    checkout, handleCallback, allocateAttempt, reconcile, figures,
    listAttempts, attemptDetail, listCases, unmatchedEvents, summary, health, proposeResolution,
    ownAttempt, ownInvoiceAttempts, attemptShape,
  };
}
