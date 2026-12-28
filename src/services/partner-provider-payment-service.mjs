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
import { validKey, keyLock } from '../shared/request-idempotency.mjs';
import { fingerprintKeys, destinationKey, requestFingerprint, fingerprintVersion } from '../shared/partner-payment-fingerprint.mjs';
import { safeErrorCode } from '../shared/safe-error.mjs';
import { toMsisdn, networkFor, maybeSent, AZAMPAY_PROVIDERS } from '../integrations/payments/azampay.mjs';
import {
  LIVE_ATTEMPT_STATUSES, CLOSED_NO_MONEY, PROMPT_WAIT_MS, MAX_ALLOCATION_TRIES, ALLOCATION_RETRY_AFTER_MS, PROVIDER_MAX_AMOUNT_TZS, STALE_CASE_MS,
  SYSTEM_VERIFIER, SYSTEM_ALLOCATOR, PROVIDER_CASE_RESOLUTIONS, ATTEMPT_STATUSES, SYSTEM_CASE_RESOLUTION, checkoutLimits,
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
  env = process.env,
}) {
  const B = billing.internals;
  const { run, refuse, fail, event, audit, notify, uid, iso, n } = B;
  /**
   * P6 (P5c.1 follow-up F-1): every path that changes an attempt or opens or closes a case locks the attempt's INVOICE first,
   * as checkout does before it looks for open cases and live attempts. One lock order (invoice → case → attempt) for all of
   * them: a checkout and a late callback, expiry or allocation for the same invoice can no longer interleave, so a new push
   * never starts beside a case that is being opened, and no two of these paths can deadlock. The invoice id never changes.
   */
  async function lockInvoiceOf(trx, attemptId) {
    const row = await trx('PartnerPaymentAttempt').where({ id: attemptId }).first('invoiceId');
    if (row?.invoiceId) await trx('PartnerInvoice').where({ id: row.invoiceId }).forUpdate().first('id');
  }
  async function lockAttempt(trx, attemptId) {
    await lockInvoiceOf(trx, attemptId);
    return trx('PartnerPaymentAttempt').where({ id: attemptId }).forUpdate().first();
  }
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
    // P5c.1 §7: what was asked, as a KEYED fingerprint (HMAC under a server secret) over the material fields: purpose, account,
    // invoice, network and the destination. Different numbers with the same last digits are different requests; without the
    // secret the number cannot be recovered by trying every candidate (a plain hash could; review finding M2).
    const keys = fingerprintKeys(env);
    if (!keys) return fail('payment_fingerprint_key_missing', 503);
    const ask = { billingAccountId, invoiceId: String(invoiceId), network, msisdn };
    const rHash = requestFingerprint(keys, ask);
    const destKey = destinationKey(keys, msisdn);
    // F-3: the destination limit counts attempts made under EVERY configured key version, so rotating the key (new current
    // version first, old one kept) does not reset a number's hourly window.
    const destKeys = [...keys.keys.keys()].map(v => destinationKey(keys, msisdn, v));
    const limits = checkoutLimits(env);
    const t1 = await run(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [keyLock('partner_provider_checkout', billingAccountId, idempotencyKey)]);
      const prior = await trx('PartnerPaymentAttempt').where({ billingAccountId, idempotencyKey }).first();
      if (prior) {
        // The replay is checked with the key version the original was made with (a rotation never turns a replay into a conflict).
        const version = prior.fingerprintKeyVersion ?? fingerprintVersion(prior.requestHash);
        if (!keys.keys.has(version)) refuse('idempotency_fingerprint_unverifiable', 409, { attemptId: prior.id });
        if (prior.requestHash !== requestFingerprint(keys, ask, version)) refuse('idempotency_key_conflict', 409, { attemptId: prior.id });
        return { status: 200, replayed: true, attempt: prior }; // a replay is never counted as a new attempt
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
      // P5c.1 §5: an earlier attempt whose outcome is unknown may still have collected money: no new push until a signed callback
      // arrives or two people confirm what happened. Any other open case: money is under review (review finding L6).
      const openCase = await trx('PartnerProviderCase').where({ invoiceId, status: 'open' }).orderByRaw("kind = 'outcome_unknown' desc").first('id', 'kind', 'attemptId');
      if (openCase?.kind === 'outcome_unknown') refuse('previous_payment_unresolved', 409, { attemptId: openCase.attemptId });
      if (openCase) refuse('provider_payment_under_review', 409);
      const at = now();
      await rateLimit(trx, { billingAccountId, invoiceId, destKey, destKeys, at, limits });
      const id = uid('pat');
      await trx('PartnerPaymentAttempt').insert({
        id, reference: attemptReference(), billingAccountId, invoiceId, invoiceNumber: invoice.number, amountTzs: amount, currency: 'TZS', provider: 'azampay',
        environment: c.environment, channel: 'mno', operator: network, phoneLast3: phoneLast3(msisdn), initiatedBy: actor, idempotencyKey, requestHash: rHash,
        fingerprintKeyVersion: keys.current, destinationKey: destKey,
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

  /**
   * P5c.1 §6: distributed, concurrency-safe checkout limits. Counted in the database (every instance sees the same rows) under
   * transaction-scoped advisory locks on the account and on the keyed destination, always taken in that order (no deadlock:
   * the destination lock is always the second). Only NEW attempts count: an idempotent replay returns before this point.
   * Status reads are never limited.
   */
  async function rateLimit(trx, { billingAccountId, invoiceId, destKey, destKeys = [destKey], at, limits }) {
    await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`partner_provider_rate:account:${billingAccountId}`]);
    await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`partner_provider_rate:destination:${destKey}`]);
    const HOUR = 3_600_000; const DAY = 24 * HOUR;
    const windowCheck = async (limit, name, where, span) => {
      const since = new Date(+at - span);
      const rows = await trx('PartnerPaymentAttempt').where(typeof where === 'function' ? where : q => q.where(where)).where('createdAt', '>', since).orderBy('createdAt', 'asc').limit(limit).pluck('createdAt');
      if (rows.length >= limit) {
        const retryAfterSeconds = Math.max(1, Math.ceil((+new Date(rows[0]) + span - +at) / 1000));
        refuse('checkout_rate_limited', 429, { limit: name, max: limit, retryAfterSeconds });
      }
    };
    await windowCheck(limits.INVOICE_PER_HOUR, 'invoice_per_hour', { invoiceId }, HOUR);
    await windowCheck(limits.ACCOUNT_PER_HOUR, 'account_per_hour', { billingAccountId }, HOUR);
    await windowCheck(limits.DESTINATION_PER_HOUR, 'destination_per_hour', q => q.whereIn('destinationKey', destKeys), HOUR);
    await windowCheck(limits.ACCOUNT_PER_DAY, 'account_per_day', { billingAccountId }, DAY);
    // A cooldown after a DEFINITIVE failure of this invoice's last attempt (a refusal at initiation or a signed failure).
    // (Two people confirming that no money arrived is not a provider failure and starts no cooldown.)
    const lastFailed = await trx('PartnerPaymentAttempt').where({ invoiceId, status: 'failed' }).whereRaw('"failureReason" IS DISTINCT FROM ?', ['resolved_no_funds']).whereNotNull('closedAt').orderBy('closedAt', 'desc').first('closedAt');
    if (lastFailed) {
      const left = +new Date(lastFailed.closedAt) + limits.FAILURE_COOLDOWN_SECONDS * 1000 - +at;
      if (left > 0) refuse('checkout_cooldown', 429, { limit: 'failure_cooldown', retryAfterSeconds: Math.max(1, Math.ceil(left / 1000)) });
    }
  }

  /** P5c.1 §5: a signed callback for an attempt makes its unknown outcome known; the open outcome_unknown case is closed by the system. */
  async function supersedeUnknown(trx, a) {
    const open = await trx('PartnerProviderCase').where({ attemptId: a.id, kind: 'outcome_unknown', status: 'open' }).pluck('id');
    for (const id of open) {
      await trx('PartnerProviderCase').where({ id }).update({ status: 'resolved', resolution: SYSTEM_CASE_RESOLUTION, resolvedBy: SYSTEM_VERIFIER, resolvedAt: now() });
      await event(trx, { kind: 'provider_outcome_known', billingAccountId: a.billingAccountId, refType: 'provider_case', refId: id, actor: SYSTEM_VERIFIER, data: { attemptId: a.id, invoiceId: a.invoiceId } });
    }
  }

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
      const a = await lockAttempt(trx, attempt.id);
      // P5c.1 §5: a SIGNED failure for an attempt that expired without an answer is the definitive outcome: no money moved.
      if (a.status === 'expired' && await trx('PartnerProviderCase').where({ attemptId: a.id, kind: 'outcome_unknown', status: 'open' }).first('id')) {
        const e = await record(trx, 'failure_recorded', { dedupe });
        if (!e) return { status: 200, ok: true, duplicate: true };
        await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status: 'failed', failureReason: 'provider_reported_failure', closedAt: now(), updatedAt: now() });
        await supersedeUnknown(trx, a);
        await event(trx, { kind: 'provider_payment_failed', billingAccountId: a.billingAccountId, refType: 'payment_attempt', refId: a.id, actor: SYSTEM_VERIFIER, data: { invoiceId: a.invoiceId, late: true } });
        return { status: 200, ok: true, state: 'failed' };
      }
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
      const a = await lockAttempt(trx, attempt.id);
      if (a.providerTransactionId === transid) {
        await record(trx, 'duplicate');
        return { status: 200, ok: true, duplicate: true, ...(['verification_pending', 'verified'].includes(a.status) ? { allocate: true } : {}) };
      }
      const hold = async (kind, nextStatus = null) => {
        const e = await record(trx, 'held', { dedupe, detail: kind });
        if (!e) return { status: 200, ok: true, duplicate: true };
        await supersedeUnknown(trx, a);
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
      // P5c.1 §3: AzamPay signs the reference and the status, not the amount, sends no currency, and does not document that a
      // signed success equals the requested amount. Matching an unsigned amount is not independent proof of funds, so until
      // AzamPay confirms it in writing (PARTNER_BILLING_PROVIDER_AMOUNT_ATTESTED), the money is held for two people with evidence.
      if (!on('amountAttested')) return hold('amount_not_attested', 'reconciliation_required');
      const e = await record(trx, 'verification_recorded', { dedupe });
      if (!e) return { status: 200, ok: true, duplicate: true };
      await supersedeUnknown(trx, a);
      const at = now();
      const verification = {
        method: 'azampay_signed_callback', signature: 'valid', clientId: 'matched', reference: 'matched_attempt', environment: a.environment,
        providerStatus: 'success', operator, amount: 'equals_server_snapshot (unsigned; attested by provider confirmation, PARTNER_BILLING_PROVIDER_AMOUNT_ATTESTED)', currency: 'TZS (attempt snapshot; AzamPay sends no currency)',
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
      const a = await lockAttempt(trx, attempt.id);
      const e = await record(trx, 'held', { dedupe, detail: 'unreadable_success' });
      if (!e) return { status: 200, ok: true, duplicate: true };
      // P5c.1 review M1: the signed (if unreadable) report makes the outcome known; one open case per attempt, not two.
      await supersedeUnknown(trx, a);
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
    // F-2: paused. The verification stays recorded; nothing is counted as a failed try; the job picks it up after the pause.
    if (on('allocationPaused')) return { state: 'verification_pending', paused: true };
    try {
      const out = await run(async (trx) => {
        const a = await lockAttempt(trx, attemptId);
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
      const a = await lockAttempt(trx, attemptId);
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
      // P5c.1 §5: the deadline passing is NOT a failure: the payer may still have approved the prompt. Each expired attempt gets
      // an outcome_unknown case, which blocks a new checkout for the invoice until the outcome is known.
      const expired = [];
      for (const id of await db('PartnerPaymentAttempt').whereIn('status', ['initiating', 'pending_provider']).where('expiresAt', '<', at).pluck('id')) {
        const row = await db.transaction(async (trx) => {
          await lockInvoiceOf(trx, id);
          const [e] = await trx('PartnerPaymentAttempt').where({ id }).whereIn('status', ['initiating', 'pending_provider'])
            .update({ status: 'expired', failureReason: 'no_provider_answer', closedAt: at, updatedAt: at }).returning(['id', 'billingAccountId', 'invoiceId', 'amountTzs']);
          if (!e) return null;
          await trx('PartnerProviderCase').insert({ id: uid('ppc'), attemptId: e.id, billingAccountId: e.billingAccountId, invoiceId: e.invoiceId, kind: 'outcome_unknown',
            providerTransactionId: null, reportedAmountTzs: null, expectedAmountTzs: e.amountTzs, status: 'open', openedAt: at, isTest: true }).onConflict().ignore();
          await event(trx, { kind: 'provider_payment_expired', billingAccountId: e.billingAccountId, refType: 'payment_attempt', refId: e.id, actor: SYSTEM_ALLOCATOR, data: { outcome: 'unknown', invoiceId: e.invoiceId } });
          return e;
        });
        if (row) expired.push(row);
      }
      const due = await db('PartnerPaymentAttempt').whereIn('status', ['verification_pending', 'verified']).where('updatedAt', '<', new Date(+at - ALLOCATION_RETRY_AFTER_MS)).pluck('id');
      const retried = { allocated: 0, failed: 0, paused: on('allocationPaused') };
      for (const id of retried.paused ? [] : due) {
        const r = await allocateAttempt(id);
        if (r.error) retried.failed += 1; else retried.allocated += 1;
      }
      const synced = await syncFromNotices(at);
      const books = await checkBooks();
      const stale = await staleCounts(at);
      // F-4: verified but not yet allocated (allocation pending, retrying or paused) is reconciled every run: its count and
      // amount are reported beside the books, and an old one raises the daily alert. Never part of verified/allocated totals.
      const unallocated = await db('PartnerPaymentAttempt').whereIn('status', ['verification_pending', 'verified']).sum({ t: 'verifiedAmountTzs' }).count({ c: '*' }).first();
      const verifiedNotAllocated = { count: Number(unallocated?.c ?? 0), tzs: n(unallocated?.t), stale: stale.verificationPending, paused: retried.paused };
      const stats = { expired: expired.length, retried, synced, books, stale, verifiedNotAllocated, day: eatDate(at) };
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
    const ok = totals.booksBalanced;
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
  /**
   * P5c.1 §8: one figure per question, each provider transaction counted EXACTLY ONCE through its own payment notice (a
   * provider notice is one whose PaymentRequest has provider 'azampay'; its reference is single-use, so one transaction can
   * never have two). A second success resolved through a case has its own notice, so it is counted like any other.
   *   verified       = every provider notice that reached approval (money AzamPay paid and two-person or automated
   *                    verification accepted), whatever happened later;
   *   allocated      = net allocations of those notices to invoices; credited = net allocations to account credit (NOT
   *                    revenue); reversed = notices later reversed (their allocations net to zero);
   *   identity       verified = allocated + credited + reversed (checked: booksBalanced);
   *   unapplied      = allocated money whose benefits are not yet applied (P4 unapplied case open); a label, not more money;
   *   held           = signed successes AzamPay reported that are waiting in a case (not applied; not verified);
   *   unverifiedReported = unsigned callbacks naming our references (ignored; never money);
   *   consumedCreditAfterReversal = credit from reversed provider payments that had already been used (owed, not clawed back);
   *   outstanding    = what is still owed on the invoices these attempts were for.
   * Initiated is a count of checkouts asked for: NOT revenue.
   */
  async function figures(filter) {
    const f = filter || {};
    const between = (q, col) => { if (f.from) q.where(col, '>=', new Date(f.from)); if (f.to) q.where(col, '<', new Date(f.to)); return q; };
    const acct = (q, col) => (f.billingAccountId ? q.where(col, f.billingAccountId) : q);
    const one = async q => { const r = await q.first(); return { count: Number(r?.c ?? 0), tzs: n(r?.t) }; };
    const attempts = statuses => acct(between(db('PartnerPaymentAttempt'), 'createdAt'), 'billingAccountId').whereIn('status', statuses).sum({ t: 'amountTzs' }).count({ c: '*' });
    // Provider notices in scope (by when they were approved): a notice's own PaymentRequest is partner billing by construction.
    const notices = () => acct(between(db('PartnerPaymentNotice as n').join('PaymentRequest as pr', 'pr.id', 'n.paymentRequestId')
      .where('pr.provider', 'azampay').whereIn('n.status', ['approved', 'reversed']), 'n.decidedAt'), 'n.billingAccountId');
    const initiated = await one(attempts(ATTEMPT_STATUSES));
    const pending = await one(attempts(['created', 'initiating', 'pending_provider']));
    const failed = await one(attempts(['failed'])); const expired = await one(attempts(['expired']));
    const verified = await one(notices().sum({ t: 'n.amountTzs' }).count({ c: '*' }));
    const reversed = await one(notices().where('n.status', 'reversed').sum({ t: 'n.amountTzs' }).count({ c: '*' }));
    const alloc = await notices().join('PartnerPaymentAllocation as l', 'l.noticeId', 'n.id').select('l.target').sum({ t: 'l.amountTzs' }).groupBy('l.target');
    const by = t => n(alloc.find(r => r.target === t)?.t);
    const unapplied = await one(notices().join('PartnerUnappliedCase as u', 'u.noticeId', 'n.id').where('u.status', 'open').sum({ t: 'u.paidTzs' }).count({ c: '*' }));
    const consumed = await notices().join('PartnerReversalReconciliation as rr', 'rr.noticeId', 'n.id').sum({ t: 'rr.consumedCreditTzs' }).first();
    const automated = await one(notices().where('n.verifiedBy', SYSTEM_VERIFIER).sum({ t: 'n.amountTzs' }).count({ c: '*' }));
    const verifiedNotAllocated = await one(attempts(['verification_pending', 'verified']));
    const conflicts = await one(acct(between(db('PartnerProviderCase'), 'openedAt'), 'billingAccountId').where({ status: 'open', kind: 'reference_conflict' }).sum({ t: 'reportedAmountTzs' }).count({ c: '*' }));
    const held = await one(acct(between(db('PartnerProviderCase'), 'openedAt'), 'billingAccountId').where({ status: 'open' }).whereNot({ kind: 'reference_conflict' }).whereNotNull('reportedAmountTzs').sum({ t: 'reportedAmountTzs' }).count({ c: '*' }));
    const unknown = await one(acct(between(db('PartnerProviderCase'), 'openedAt'), 'billingAccountId').where({ status: 'open', kind: 'outcome_unknown' }).sum({ t: 'expectedAmountTzs' }).count({ c: '*' }));
    const unsigned = await one(between(db('PartnerProviderEvent as e'), 'e.receivedAt').where('e.outcome', 'unsigned_ignored').modify(q => {
      if (f.billingAccountId) q.join('PartnerPaymentAttempt as a', 'a.id', 'e.attemptId').where('a.billingAccountId', f.billingAccountId);
    }).sum({ t: 'e.amountTzs' }).count({ c: '*' }));
    const invoices = await acct(between(db('PartnerPaymentAttempt'), 'createdAt'), 'billingAccountId').distinct('invoiceId').pluck('invoiceId');
    const owed = invoices.length ? (await db('PartnerInvoice').whereIn('id', invoices).whereNotIn('status', ['void', 'draft']).select('totalTzs', 'paidTzs', 'creditedTzs'))
      .reduce((t, i) => t + Math.max(0, invoiceBalance(i)), 0) : 0;
    const allocatedToInvoicesTzs = by('invoice'); const creditedTzs = by('account_credit');
    return {
      isTestData: true, currency: 'TZS',
      initiatedCount: initiated.count, initiatedTzs: initiated.tzs, // checkouts asked for; NOT revenue
      pendingCount: pending.count, pendingTzs: pending.tzs,
      verifiedCount: verified.count, verifiedTzs: verified.tzs, // each provider transaction once
      automatedVerifiedCount: automated.count, automatedVerifiedTzs: automated.tzs,
      twoPersonVerifiedCount: verified.count - automated.count, twoPersonVerifiedTzs: verified.tzs - automated.tzs,
      allocatedToInvoicesTzs, // applied to invoices (net of reversals)
      creditedTzs, // non-cash account credit; NOT revenue (net of reversals)
      reversedCount: reversed.count, reversedTzs: reversed.tzs,
      booksBalanced: verified.tzs === allocatedToInvoicesTzs + creditedTzs + reversed.tzs,
      paidNotAppliedCount: unapplied.count, paidNotAppliedTzs: unapplied.tzs, // part of allocated, benefits not yet applied
      heldCount: held.count, heldTzs: held.tzs, // reported by AzamPay (signed), waiting in a case; not verified, not applied
      verifiedNotAllocatedCount: verifiedNotAllocated.count, verifiedNotAllocatedTzs: verifiedNotAllocated.tzs, // verified, allocation pending or retrying
      referenceConflictCount: conflicts.count, referenceConflictTzs: conflicts.tzs, // a transaction already counted for another attempt; not added to held
      outcomeUnknownCount: unknown.count, outcomeUnknownTzs: unknown.tzs, // asked for, no definitive answer; money may have moved
      unverifiedReportedCount: unsigned.count, unverifiedReportedTzs: unsigned.tzs, // unsigned callbacks; ignored
      consumedCreditAfterReversalTzs: n(consumed?.t), // owed back through P4 reversal reconciliation; not clawed back
      outstandingInvoiceTzs: owed,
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
      switches: { provider: on('provider'), initiation: on('initiation'), checkout: on('checkout'), admin: on('admin'), reconcile: on('reconcile'), amountAttested: on('amountAttested'), allocationPaused: on('allocationPaused') },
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
    return { status: 200, attempt: (await withReview([a]))[0] };
  }
  async function ownInvoiceAttempts(billingAccountId, invoiceId) {
    if (!on('checkout')) return off();
    const rows = await db('PartnerPaymentAttempt').where({ billingAccountId, invoiceId }).orderBy('createdAt', 'desc').limit(50);
    return { status: 200, attempts: await withReview(rows) };
  }
  /**
   * P5c.1 §10: what the partner may see about reconciliation, without provider internals: 'none', 'under_review' (money is
   * held for two people) or 'outcome_unknown' (no definitive answer yet; do not pay again).
   */
  async function withReview(rows) {
    const open = rows.length ? await db('PartnerProviderCase').whereIn('attemptId', rows.map(a => a.id)).where({ status: 'open' }).select('attemptId', 'kind') : [];
    return rows.map(a => {
      const cs = open.filter(c => c.attemptId === a.id);
      const reconciliation = cs.some(c => c.kind === 'outcome_unknown') ? 'outcome_unknown' : cs.length || a.status === 'reconciliation_required' ? 'under_review' : 'none';
      return { ...attemptShape(a), reconciliation };
    });
  }
  /** P5c.1 §10: how the partner can pay. Manual "I have paid" stays available (P5C-2); the provider push only when switched on in sandbox. */
  async function ownPaymentMethods() {
    if (!on('checkout')) return off();
    const c = provider();
    const push = on('initiation') && Boolean(c) && c.environment === 'sandbox';
    return {
      status: 200, isTestData: true, currency: 'TZS',
      methods: [
        { method: 'mobile_money_push', provider: 'azampay', environment: c?.environment ?? null, available: push, operators: push ? [...AZAMPAY_PROVIDERS] : [],
          wholeBalanceOnly: true, maxAmountTzs: PROVIDER_MAX_AMOUNT_TZS, unavailableReason: push ? null : 'provider_initiation_disabled' },
        { method: 'manual_notice', available: true, verifiedBy: 'two_people', wholeBalanceOnly: false },
      ],
    };
  }
  /**
   * P5c.1 §10: the account's payment position in one read: outstanding balance, spendable account credit (not cash, not
   * refundable automatically), paid-but-not-applied items, and the payment history (attempts with their reconciliation status).
   */
  async function ownPayments(billingAccountId, { limit = 50, offset = 0 } = {}) {
    if (!on('checkout')) return off();
    const invoices = await db('PartnerInvoice').where({ billingAccountId }).whereIn('status', ['issued', 'partially_paid']).select('id', 'number', 'totalTzs', 'paidTzs', 'creditedTzs', 'dueAt');
    const outstanding = invoices.map(i => ({ invoiceId: i.id, invoiceNumber: i.number, balanceTzs: Math.max(0, invoiceBalance(i)), dueAt: iso(i.dueAt) })).filter(i => i.balanceTzs > 0);
    const credit = await B.spendableCredit(billingAccountId);
    const unapplied = await db('PartnerUnappliedCase').where({ billingAccountId, status: 'open' }).select('invoiceId', 'paidTzs', 'detectedAt');
    const size = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const rows = await db('PartnerPaymentAttempt').where({ billingAccountId }).orderBy('createdAt', 'desc').limit(size).offset(Math.max(Number(offset) || 0, 0));
    return {
      status: 200, isTestData: true, currency: 'TZS',
      outstandingTzs: outstanding.reduce((t, i) => t + i.balanceTzs, 0), outstanding,
      accountCreditTzs: n(credit), // non-cash credit; applied only by a person on request (P5C-4)
      paidNotApplied: unapplied.map(u => ({ invoiceId: u.invoiceId, paidTzs: n(u.paidTzs), since: iso(u.detectedAt) })),
      attempts: await withReview(rows),
    };
  }
  /**
   * P5c.1 §10: a confirmation (TEST; not a fiscal receipt) for one of the caller's own provider payments, once it is verified
   * and allocated: what was applied to the invoice and what became account credit.
   */
  async function ownReceipt(billingAccountId, id) {
    if (!on('checkout')) return off();
    const a = await db('PartnerPaymentAttempt').where({ id }).first();
    if (!a || a.billingAccountId !== billingAccountId) return fail('not_found', 404);
    if (!a.noticeId || !['allocated', 'paid_unapplied', 'reversed'].includes(a.status)) return fail('receipt_not_available', 409, { stage: stageOf(a.status) });
    const notice = await db('PartnerPaymentNotice').where({ id: a.noticeId }).first();
    const rows = await db('PartnerPaymentAllocation').where({ noticeId: a.noticeId }).select('target', 'amountTzs');
    const sum = t => rows.filter(r => r.target === t).reduce((x, r) => x + n(r.amountTzs), 0);
    return {
      status: 200, isTestData: true, fiscalReceipt: false,
      receipt: {
        attemptId: a.id, reference: a.reference, invoiceId: a.invoiceId, invoiceNumber: a.invoiceNumber, currency: 'TZS', operator: a.operator, phoneLast3: a.phoneLast3,
        paidTzs: n(notice.amountTzs), appliedToInvoiceTzs: sum('invoice'), accountCreditTzs: sum('account_credit'),
        benefits: a.status === 'paid_unapplied' ? 'not_yet_applied' : a.status === 'reversed' ? 'reversed' : 'applied',
        verifiedAt: iso(a.verifiedAt ?? notice.verifiedAt), allocatedAt: iso(a.allocatedAt), reversed: a.status === 'reversed',
      },
    };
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
          // Nothing was reported (unknown outcome): never more than the payer was asked to approve.
          if (c.reportedAmountTzs == null && amountTzs > n(c.expectedAmountTzs)) refuse('amount_above_expected', 409, { expectedAmountTzs: n(c.expectedAmountTzs) });
          // A case without a usable transaction (unreadable callback) needs the id from the AzamPay portal, single-use as always.
          transid = c.providerTransactionId ?? (typeof p.providerTransactionId === 'string' ? p.providerTransactionId.trim() : null);
          if (!transid || !usableTransactionId(transid)) refuse('provider_transaction_required', 409);
          if (await trx('PartnerPaymentNotice').where({ referenceKey: referenceKey(transid) }).whereIn('status', ['submitted', 'verified', 'approved']).first('id')) refuse('reference_already_used', 409);
        }
        return { billingAccountId: c.billingAccountId, payload: { caseId: c.id, resolution: p.resolution, amountTzs, evidenceRef, ...(transid && transid !== c.providerTransactionId ? { providerTransactionId: transid } : {}) },
          summary: { caseKind: c.kind, reportedAmountTzs: c.reportedAmountTzs == null ? null : n(c.reportedAmountTzs), expectedAmountTzs: n(c.expectedAmountTzs) } };
      },
      async apply(trx, r, p, actor) {
        const pre = await trx('PartnerProviderCase').where({ id: p.caseId }).first('invoiceId');
        if (pre?.invoiceId) await trx('PartnerInvoice').where({ id: pre.invoiceId }).forUpdate().first('id');
        const c = await trx('PartnerProviderCase').where({ id: p.caseId }).forUpdate().first();
        if (!c) refuse('not_found', 404);
        const a = await trx('PartnerPaymentAttempt').where({ id: c.attemptId }).forUpdate().first();
        // P5c.1 review L2: the case may have changed since the proposal (e.g. a signed callback superseded an unknown outcome).
        if (!c || c.status !== 'open') refuse('case_not_open', 409);
        if (p.resolution === 'no_funds' && (a.noticeId || !['reconciliation_required', 'expired', 'pending_provider', 'failed', 'cancelled'].includes(a.status))) refuse('case_changed', 409, { attemptStatus: a.status });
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
          // P5c.1: money confirmed for an attempt that had expired (unknown outcome) or failed: it now carries the transaction
          // and the notice, through reconciliation_required (the only forward path the guard allows).
          if (['expired', 'failed', 'cancelled'].includes(a.status) && !a.noticeId && !a.providerTransactionId) {
            await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status: 'reconciliation_required', updatedAt: at });
            a.status = 'reconciliation_required';
          }
          if (a.status === 'reconciliation_required' && !a.noticeId) {
            await trx('PartnerPaymentAttempt').where({ id: a.id }).update({ status: result.activation === 'failed' ? 'paid_unapplied' : 'allocated', noticeId, paymentRequestId: notice.paymentRequestId,
              providerTransactionId: a.providerTransactionId ?? c.providerTransactionId ?? p.providerTransactionId, verifiedAmountTzs: p.amountTzs, allocation: JSON.stringify(result), allocatedAt: at, closedAt: at, updatedAt: at });
          }
        } else if (['reconciliation_required', 'expired'].includes(a.status) && !a.noticeId) {
          // Confirmed absence of funds (P5c.1 §5): the invoice may be paid again.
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
    ownAttempt, ownInvoiceAttempts, attemptShape, ownPaymentMethods, ownPayments, ownReceipt,
  };
}
