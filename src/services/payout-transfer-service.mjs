// Pays an approved gym, trainer or vendor statement through AzamPay (AZAMPAY_PAYOUTS, off), instead of by hand.
//
// What matters here is that money never goes twice and a statement is never marked paid on a guess:
//  - The attempt is written and committed BEFORE AzamPay is called, and a statement can have only one that has not
//    failed (the database enforces it). While it is open the statement can't be paid by hand or put on hold.
//  - AzamPay "accepting" a payout is not a payment. The statement is marked paid only when AzamPay's callback or its
//    status query says success, or a second person records what AzamPay told them.
//  - When we can't tell whether AzamPay took it (timeout, 5xx, duplicate reference) the transfer is 'unknown'. It is
//    never sent again automatically; the job asks AzamPay, and a person resolves what stays unclear.
//  - Whoever approved the statement can't send the money, and whoever sent it can't resolve it.
// Only a verified mobile-money account is paid this way. Bank accounts and legacy details are still paid by hand.
import { randomBytes, randomUUID } from 'node:crypto';
import { toMsisdn, payoutBankFor, payoutOutcomeOf, parsePayoutCallback } from '../integrations/payments/azampay.mjs';
import { openTransferFor, STATEMENT_TABLES } from '../shared/payout-transfers.mjs';

export const STALE_SENDING_MS = 10 * 60_000;
export const NOT_PAID_AFTER_MS = 24 * 3600_000;
export const DEFAULT_MAX_TZS = 5_000_000;
const CHECK_EVERY_MS = 5 * 60_000;
const SWEEP_LIMIT = 50;
const TABLE = 'PayoutTransfer';
const SYSTEM = 'system:azampay_payouts';

const fail = (error, status = 409, extra = {}) => ({ error, status, ...extra });
const text = (v, max = 500) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const words = (v) => new Set(String(v ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1));

/** Is the wallet's registered name plainly the account's name? Two shared words, or the whole name when it has one. */
export function sameHolder(accountName, registeredName) {
  const [a, b] = [words(accountName), words(registeredName)];
  if (!a.size || !b.size) return false;
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared >= 2 || (shared === 1 && a.size === 1 && b.size === 1);
}

/** What staff see. Never an account number: it is not stored on the transfer. */
export const transferView = (t) => t && {
  id: t.id, reference: t.reference, statementType: t.statementType, statementId: t.statementId, amountTzs: t.amountTzs,
  provider: t.provider, environment: t.environment, bankName: t.bankName, accountLast4: t.accountLast4, registeredName: t.registeredName,
  status: t.status, pgReferenceId: t.pgReferenceId, fspReferenceId: t.fspReferenceId, providerMessage: t.providerMessage,
  failureReason: t.failureReason, confirmedBy: t.confirmedBy, requestedBy: t.requestedBy, requestedAt: t.requestedAt, sentAt: t.sentAt,
  finishedAt: t.finishedAt, settledAt: t.settledAt, lastCheckedAt: t.lastCheckedAt, resolvedBy: t.resolvedBy, resolutionEvidence: t.resolutionEvidence,
};

/**
 * @param {Object} deps
 * @param {Object|null} deps.client      createAzamPayClient, or null when AzamPay is not configured
 * @param {Object} deps.workflows        { gym, trainer, vendor }: each with settleTransfer({ id, transfer })
 * @param {Object} deps.eligibility      createPayoutEligibility
 * @param {Object} deps.accounts         the partner settlement accounts store (findAsync)
 * @param {() => boolean} deps.enabled   AZAMPAY_PAYOUTS
 * @param {() => boolean} deps.sandboxAllowed  AZAMPAY_SANDBOX_PAYOUTS
 * @param {() => boolean} deps.callbackReady   the payout callback secret is set
 */
export function createPayoutTransferService({
  db, client, environment = 'sandbox', workflows, eligibility, accounts, ops,
  enabled = () => false, sandboxAllowed = () => false, callbackReady = () => false, maxTzs = () => DEFAULT_MAX_TZS,
  now = () => new Date(), logger = console,
}) {
  const KINDS = {
    gym: { table: STATEMENT_TABLES.gym, check: (s, at) => eligibility.forGym(s.gymId, { at }) },
    trainer: { table: STATEMENT_TABLES.trainer, check: (s, at) => eligibility.forTrainer(s.trainerId, { at }) },
    vendor: { table: STATEMENT_TABLES.vendor, check: (s, at) => eligibility.forVendor(s.vendorId, { at }) },
  };
  const byId = (id, q = db) => q(TABLE).where({ id }).first();
  const mayUse = (env) => env === 'live' || sandboxAllowed();

  const audit = (q, action, actor, t, before, extra = {}) => q('AuditLog').insert({
    id: randomUUID(), at: now(), actor, action: `payout_transfer_${action}`, target: t.id, before: JSON.stringify({ status: before }),
    after: JSON.stringify({ status: t.status, statementType: t.statementType, statementId: t.statementId, amountTzs: t.amountTzs, reference: t.reference, ...extra }),
  });

  /** Tell operations. A problem here must never undo or hide what happened to the money. */
  async function alert(key, t, title, { severity = 'high', detail = {} } = {}) {
    try {
      await ops.raise({ type: 'payout_transfer', severity, title, dedupeKey: `payout_transfer:${key}:${t?.id ?? detail.reference ?? 'none'}`,
        entityType: 'payout_transfer', entityId: t?.id ?? null, detail: { ...(t ? { statementType: t.statementType, statementId: t.statementId, amountTzs: t.amountTzs, reference: t.reference } : {}), ...detail } });
    } catch (err) { logger.error?.('[azampay] payout_alert_failed', JSON.stringify({ key, transfer: t?.id ?? null, code: err?.code ?? null })); }
  }
  const settled = async (t) => {
    for (const key of ['unclear', 'waiting', 'unsettled']) {
      try { await ops.clear(`payout_transfer:${key}:${t.id}`, { by: SYSTEM, resolution: `The transfer ended: ${t.status}.` }); } catch { /* best effort */ }
    }
  };

  /** Why nothing can be sent right now, or null. */
  function closed() {
    if (!enabled()) return fail('feature_disabled', 404);
    if (!client?.payoutsConfigured() || !callbackReady()) return fail('payouts_not_configured', 503);
    if (!mayUse(environment)) return fail('sandbox_payouts_off', 503);
    return null;
  }

  /** Can this statement be sent by this person? Answers its destination, or a failure. */
  async function ready(statement, kind, actorId) {
    if (!statement) return fail('statement_not_found', 404);
    if (kind === 'gym' && statement.mode !== 'live') return fail('shadow_statement');
    if (statement.status !== 'payable') return fail('invalid_status', 409, { currentStatus: statement.status, expected: 'payable' });
    if (statement.holdReason) return fail('on_hold', 409, { holdReason: statement.holdReason });
    if (!statement.approvedBy) return fail('approver_unknown');
    if (statement.approvedBy === actorId) return fail('cannot_pay_own_approval', 403);
    const amountTzs = Number(statement.finalNetTzs);
    if (!Number.isSafeInteger(amountTzs) || amountTzs <= 0) return fail('nothing_to_pay');
    if (amountTzs > maxTzs()) return fail('above_transfer_limit', 409, { maxTzs: maxTzs() });
    const check = await KINDS[kind].check(statement, now());
    if (!check.ok) return fail('not_payable', 409, { reason: check.reason, ...(check.until ? { until: check.until } : {}) });
    const d = check.destination;
    if (d.kind !== 'verified_account') return fail('verified_account_required');
    if (d.method !== 'mobile_money') return fail('mobile_money_only');
    const snapshot = typeof statement.destinationSnapshot === 'string' ? JSON.parse(statement.destinationSnapshot) : statement.destinationSnapshot;
    if (snapshot?.accountId !== d.accountId) return fail('payout_account_changed');
    const account = await accounts.findAsync((a) => a.id === d.accountId);
    const bankName = payoutBankFor(account?.provider);
    const accountNumber = toMsisdn(account?.accountNumber);
    if (!bankName || !accountNumber) return fail('payout_account_unsupported');
    return { amountTzs, destination: d, bankName, accountNumber, fullName: account.accountName };
  }
  const sameTarget = (a, b) => ['amountTzs', 'bankName', 'accountNumber', 'fullName'].every((k) => a[k] === b[k]) && a.destination.accountId === b.destination.accountId;

  /**
   * Send a payable statement's money. `confirmedName` is needed only when the wallet is registered in another name:
   * it must repeat the name AzamPay gave, so someone has looked at it.
   */
  async function send({ statementType, statementId, confirmedName = null, actorId }) {
    if (!actorId) return fail('actor_required', 403);
    const off = closed();
    if (off) return off;
    const kind = Object.hasOwn(KINDS, String(statementType)) ? statementType : null;
    if (!kind || !text(statementId)) return fail('invalid_statement', 400);
    const { table } = KINDS[kind];

    const target = await ready(await db(table).where({ id: statementId }).first(), kind, actorId);
    if (target.error) return target;
    if (await openTransferFor(db, table, statementId)) return fail('transfer_in_progress');

    let holder;
    try { holder = await client.nameLookup({ bankName: target.bankName, accountNumber: target.accountNumber }); } catch { return fail('name_lookup_failed', 502); }
    if (!holder.found) return fail('wallet_not_found');
    if (!sameHolder(target.fullName, holder.name) && text(confirmedName) !== holder.name) {
      return fail('name_mismatch', 409, { registeredName: holder.name, accountName: target.fullName });
    }

    // Claim it: from here nobody else can pay this statement, whatever happens to this process.
    const claimed = await db.transaction(async (q) => {
      const again = await ready(await q(table).where({ id: statementId }).forUpdate().first(), kind, actorId);
      if (again.error) return again;
      if (!sameTarget(target, again)) return fail('payout_account_changed');
      if (await openTransferFor(q, table, statementId)) return fail('transfer_in_progress');
      const statement = await q(table).where({ id: statementId }).first('approvedBy');
      const at = now();
      const row = {
        id: `ptr_${randomUUID()}`, reference: `ffp${randomBytes(12).toString('hex')}`, statementType: kind, statementId, amountTzs: target.amountTzs,
        environment, bankName: target.bankName, accountId: target.destination.accountId, accountLast4: target.destination.accountLast4,
        registeredName: holder.name.slice(0, 200), destination: JSON.stringify(target.destination), status: 'sending',
        requestedBy: actorId, approvedBy: statement.approvedBy, requestedAt: at, updatedAt: at,
      };
      await q(TABLE).insert(row);
      await audit(q, 'requested', actorId, row, null, { bankName: row.bankName, accountLast4: row.accountLast4, registeredName: row.registeredName, nameConfirmed: !sameHolder(target.fullName, holder.name) });
      return { transfer: row };
    });
    if (claimed.error) return claimed;
    const { transfer } = claimed;

    let answer = null; let outcome = 'accepted'; let error = null;
    try {
      answer = await client.disburse({
        destination: { fullName: holder.name, bankName: target.bankName, accountNumber: target.accountNumber },
        amountTzs: transfer.amountTzs, externalReferenceId: transfer.reference, remarks: 'FitFlex payout',
      });
    } catch (err) { error = err; outcome = payoutOutcomeOf(err); }

    if (outcome === 'not_sent') {
      await finish(transfer.id, { outcome: 'failure', by: null, actor: SYSTEM, reason: String(error?.body?.message || error?.code || 'rejected').slice(0, 200) });
    } else {
      const after = await db.transaction(async (q) => {
        const t = await q(TABLE).where({ id: transfer.id }).forUpdate().first();
        // The callback can arrive before AzamPay's answer does: then the transfer has already moved on.
        if (answer && t.pgReferenceId && t.pgReferenceId !== answer.pgReferenceId) return { ...t, mismatch: true };
        const patch = { updatedAt: now() };
        if (answer) Object.assign(patch, { pgReferenceId: answer.pgReferenceId, providerMessage: answer.message, sentAt: now() });
        if (t.status === 'sending') patch.status = answer ? 'sent' : 'unknown';
        if (!answer && t.status === 'sending') patch.failureReason = String(error?.code ?? 'no_answer').slice(0, 200);
        await q(TABLE).where({ id: t.id }).update(patch);
        const next = { ...t, ...patch };
        if (next.status !== t.status) await audit(q, next.status, SYSTEM, next, t.status, { pgReferenceId: next.pgReferenceId });
        return next;
      });
      if (after.mismatch) await alert('mismatch', after, 'AzamPay gave two references for one payout', { severity: 'critical', detail: { stored: after.pgReferenceId, answered: answer.pgReferenceId } });
      if (after.status === 'unknown') await alert('unclear', after, 'A payout may or may not have gone: check with AzamPay before doing anything', { severity: 'critical', detail: { reason: after.failureReason } });
    }
    return { transfer: transferView(await byId(transfer.id)) };
  }

  /**
   * Record how a transfer ended and, on success, mark its statement paid. Safe to repeat.
   * @param {Object} how  { outcome: 'success'|'failure', by: 'callback'|'status_query'|'person'|null, actor, … }
   */
  async function finish(id, { outcome, by, actor = SYSTEM, reason = null, message = null, pgReferenceId = null, fspReferenceId = null, resolution = null }) {
    let result;
    try {
      result = await db.transaction(async (q) => {
        const t = await q(TABLE).where({ id }).forUpdate().first();
        if (t.status === 'succeeded') return outcome === 'success' ? { transfer: t } : { transfer: t, conflict: true };
        if (t.status === 'failed' && outcome === 'failure') return { transfer: t };
        const late = t.status === 'failed';
        const at = now();
        const patch = {
          status: outcome === 'success' ? 'succeeded' : 'failed', finishedAt: at, updatedAt: at, confirmedBy: by, failureReason: outcome === 'success' ? null : reason,
          pgReferenceId: t.pgReferenceId ?? pgReferenceId, fspReferenceId: t.fspReferenceId ?? fspReferenceId, providerMessage: message ?? t.providerMessage, ...(resolution || {}),
        };
        await q(TABLE).where({ id }).update(patch);
        const next = { ...t, ...patch };
        await audit(q, next.status, actor, next, t.status, { confirmedBy: by, pgReferenceId: next.pgReferenceId, ...(reason ? { reason } : {}), ...(resolution ? { evidence: resolution.resolutionEvidence } : {}) });
        return { transfer: next, late };
      });
    } catch (err) {
      if (err?.code !== '23505') throw err;
      // It failed, was sent again, and now the first one says it went after all.
      const t = await byId(id);
      await alert('paid_twice', t, 'A payout recorded as failed went through after another was sent: the partner may be paid twice', { severity: 'critical', detail: { pgReferenceId } });
      return { transfer: t, conflict: true };
    }
    if (result.conflict) {
      await alert('contradiction', result.transfer, 'AzamPay reported a payout as failed after reporting it paid', { severity: 'critical' });
      return result;
    }
    if (result.transfer.status === 'succeeded') return { ...result, ...(await settle(result.transfer)) };
    await settled(result.transfer);
    return result;
  }

  /** The money went: mark the statement paid. Tried again by the job until it is. */
  async function settle(t) {
    if (t.settledAt) return { settled: true };
    if (!mayUse(t.environment)) return { settled: false };
    const transfer = {
      ...t, finishedAt: new Date(t.finishedAt), paymentReference: t.pgReferenceId ?? t.fspReferenceId ?? t.reference,
      destination: typeof t.destination === 'string' ? JSON.parse(t.destination) : t.destination,
    };
    let why;
    try {
      const out = await workflows[t.statementType].settleTransfer({ id: t.statementId, transfer });
      if (!out.error) why = null;
      else {
        // Already marked paid from this very transfer, by a run that stopped before noting it?
        const s = await db(KINDS[t.statementType].table).where({ id: t.statementId }).first('status', 'paymentReference');
        why = s?.status === 'paid' && s.paymentReference === transfer.paymentReference ? null : out.currentStatus ?? out.error;
      }
    } catch (err) { why = err?.code ?? 'error'; logger.error?.('[azampay] payout_settle_failed', JSON.stringify({ transfer: t.id, code: why })); }
    if (why) {
      await alert('unsettled', t, 'A payout went through but its statement is not marked paid', { severity: 'critical', detail: { why } });
      return { settled: false };
    }
    await db(TABLE).where({ id: t.id }).whereNull('settledAt').update({ settledAt: now(), updatedAt: now() });
    await settled(t);
    return { settled: true };
  }

  /**
   * AzamPay's payout callback. The ROUTE has already checked the shared secret. It is acted on only when our
   * reference, AzamPay's reference (once known) and the exact amount all match; anything else changes nothing.
   */
  async function handleCallback(payload) {
    const c = parsePayoutCallback(payload);
    if (!c.reference || !c.outcome) return { ignored: 'not_understood' };
    const t = await db(TABLE).where({ reference: c.reference }).first();
    if (!t) {
      await alert('unmatched', null, 'AzamPay reported a payout we do not know', { detail: { reference: c.reference.slice(0, 40), outcome: c.outcome } });
      return { ignored: 'unknown_reference' };
    }
    const wrong = t.environment !== environment ? 'environment'
      : c.amountTzs !== t.amountTzs ? 'amount'
        : !c.pgReferenceId || (t.pgReferenceId && c.pgReferenceId !== t.pgReferenceId) ? 'pg_reference' : null;
    if (wrong) {
      await audit(db, 'callback_refused', SYSTEM, t, t.status, { mismatch: wrong, outcome: c.outcome });
      await alert('mismatch', t, 'An AzamPay payout callback does not match the payout', { severity: 'critical', detail: { mismatch: wrong } });
      return { ignored: 'mismatch', mismatch: wrong };
    }
    const r = await finish(t.id, { outcome: c.outcome, by: 'callback', reason: c.outcome === 'failure' ? c.message ?? 'failed' : null, message: c.message, pgReferenceId: c.pgReferenceId, fspReferenceId: c.fspReferenceId });
    return { status: r.transfer.status, settled: r.settled ?? null };
  }

  /** Ask AzamPay how a transfer stands and record the answer if it is a clear one. */
  async function check({ id }) {
    const t = await byId(id);
    if (!t) return fail('transfer_not_found', 404);
    if (t.status === 'succeeded' && !t.settledAt) { await settle(t); return { transfer: transferView(await byId(id)) }; }
    if (!['sent', 'unknown'].includes(t.status)) return { transfer: transferView(t) };
    if (!t.pgReferenceId) return { transfer: transferView(t), answer: 'no_provider_reference' };
    if (!client || t.environment !== environment) return fail('payouts_not_configured', 503);
    let s;
    try { s = await client.payoutStatus({ pgReferenceId: t.pgReferenceId, bankName: t.bankName }); } catch (err) {
      await db(TABLE).where({ id }).update({ lastCheckedAt: now(), updatedAt: now() });
      logger.warn?.('[azampay] payout_status_failed', JSON.stringify({ transfer: id, code: err?.code ?? null }));
      return fail('status_check_failed', 502);
    }
    await db(TABLE).where({ id }).update({ lastCheckedAt: now(), updatedAt: now() });
    if (s.outcome && s.amountGiven && s.amountTzs !== t.amountTzs) {
      await alert('mismatch', t, 'AzamPay\'s answer about a payout has another amount', { severity: 'critical', detail: { mismatch: 'amount' } });
      return { transfer: transferView(await byId(id)), answer: 'amount_mismatch' };
    }
    if (s.outcome) await finish(id, { outcome: s.outcome, by: 'status_query', reason: s.outcome === 'failure' ? s.message ?? 'failed' : null, message: s.message, fspReferenceId: s.fspReferenceId });
    return { transfer: transferView(await byId(id)), answer: s.outcome ?? 'still_processing' };
  }

  /**
   * A person records what AzamPay told them about a transfer that stayed unclear. Not the person who sent it.
   * "Not paid" makes the statement payable again, so it waits 24 hours: a slow payout could still arrive.
   */
  async function resolve({ id, outcome, evidence, paymentReference = null, actorId }) {
    if (!actorId) return fail('actor_required', 403);
    if (!['paid', 'not_paid'].includes(outcome)) return fail('invalid_outcome', 400, { allowed: ['paid', 'not_paid'] });
    if (!text(evidence) || text(evidence).length < 10) return fail('evidence_required', 400);
    if (outcome === 'paid' && !text(paymentReference, 100)) return fail('payment_reference_required', 400);
    const t = await byId(id);
    if (!t) return fail('transfer_not_found', 404);
    if (t.requestedBy === actorId) return fail('cannot_resolve_own_transfer', 403);
    if (!['sent', 'unknown'].includes(t.status)) return fail('invalid_status', 409, { currentStatus: t.status, expected: 'sent|unknown' });
    const from = new Date(+new Date(t.requestedAt) + NOT_PAID_AFTER_MS);
    if (outcome === 'not_paid' && now() < from) return fail('too_early', 409, { from: from.toISOString() });
    const r = await finish(id, {
      outcome: outcome === 'paid' ? 'success' : 'failure', by: 'person', actor: actorId, reason: outcome === 'paid' ? null : 'resolved_not_paid',
      fspReferenceId: text(paymentReference, 100), resolution: { resolvedBy: actorId, resolutionEvidence: text(evidence) },
    });
    // AzamPay's own answer landed first: say so rather than pretend this one counted.
    if (r.conflict || r.transfer.resolvedBy !== actorId) return fail('invalid_status', 409, { currentStatus: r.transfer.status, expected: 'sent|unknown' });
    return { transfer: transferView(await byId(id)) };
  }

  async function list({ statementType, statementId, status, limit = 100 } = {}) {
    const rows = await db(TABLE).modify((q) => {
      if (statementType) q.where({ statementType: String(statementType) });
      if (statementId) q.where({ statementId: String(statementId) });
      if (status) q.where({ status: String(status) });
    }).orderBy('requestedAt', 'desc').limit(Math.min(Math.max(Number(limit) || 100, 1), 200));
    return { items: rows.map(transferView) };
  }

  /** The job. Runs even with the flag off: a transfer already sent must still be followed to its end. */
  async function sweep() {
    const at = now();
    const out = { processed: 0, succeeded: 0, failed: 0 };
    // The process stopped between writing the attempt and hearing back.
    const stale = await db(TABLE).where({ status: 'sending' }).where('requestedAt', '<', new Date(+at - STALE_SENDING_MS))
      .update({ status: 'unknown', failureReason: 'interrupted', updatedAt: at }).returning('*');
    for (const t of stale) {
      await audit(db, 'unknown', SYSTEM, t, 'sending', { reason: 'interrupted' });
      await alert('unclear', t, 'A payout may or may not have gone: check with AzamPay before doing anything', { severity: 'critical', detail: { reason: 'interrupted' } });
    }
    const due = await db(TABLE)
      .where((w) => w.whereIn('status', ['sent', 'unknown']).orWhere((s) => s.where({ status: 'succeeded' }).whereNull('settledAt')))
      .where((w) => w.whereNull('lastCheckedAt').orWhere('lastCheckedAt', '<', new Date(+at - CHECK_EVERY_MS)))
      .orderByRaw('"lastCheckedAt" ASC NULLS FIRST').limit(SWEEP_LIMIT);
    for (const row of due) {
      out.processed += 1;
      try {
        const r = await check({ id: row.id });
        // So that one which can't be asked about does not hold up the others.
        await db(TABLE).where({ id: row.id }).update({ lastCheckedAt: at });
        if (r.error) out.failed += 1; else out.succeeded += 1;
      } catch (err) { out.failed += 1; logger.error?.('[azampay] payout_check_failed', JSON.stringify({ transfer: row.id, code: err?.code ?? null })); }
      const t = await byId(row.id);
      if (['sent', 'unknown'].includes(t.status) && +at - +new Date(t.requestedAt) > NOT_PAID_AFTER_MS) {
        await alert('waiting', t, 'A payout has had no answer from AzamPay for a day: ask them and resolve it');
      }
    }
    return { ...out, processed: out.processed + stale.length, succeeded: out.succeeded + stale.length, interrupted: stale.length };
  }

  return { send, handleCallback, check, resolve, list, sweep, get: async (id) => { const t = await byId(id); return t ? { transfer: transferView(t) } : fail('transfer_not_found', 404); } };
}
