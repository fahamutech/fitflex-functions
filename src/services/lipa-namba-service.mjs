// Paying FitFlex's own Lipa Namba by hand (LIPA_NAMBA_PAYMENTS, off by default; docs/lipa-namba-payments.md).
//   - The member sees the Lipa Namba, its name and its QR, pays from their own phone, then sends one proof for the payment
//     request they already have: the confirmation SMS, a receipt (photo or PDF) or the transaction ID.
//   - A proof activates nothing. Staff find the money on the Lipa Namba's statement and approve or reject as always.
//   - One transaction pays one request: an ID, an SMS or a receipt already used for another pending or approved one is refused.
// Never logged or audited: the SMS, the receipt or the ID.
import { createHash, randomUUID } from 'node:crypto';
import { displayFileName, prepareDocumentFile } from '../infra/document-file.mjs';
import { PROOF_KINDS, lipaNambaConfigured, readPaymentSms } from '../shared/lipa-namba.mjs';
import { DUPLICATE_ATTEMPT_ACTION, DUPLICATE_ATTEMPT_LIMIT, REFERENCE_HOLDING_STATUSES, normalizePaymentReference } from '../shared/manual-payment.mjs';
import { isClaimPlaceholder, isMobileMoneyProvider, mobileMoneyInFlight } from '../shared/mobile-money-claim.mjs';
import { PRODUCT_TYPES, productTypeOfPayment } from '../shared/payment-product.mjs';

/** What a member may pay this way: a FitFlex Pass (an upgrade too) and a gym's own plans and passes. */
export const LIPA_NAMBA_PRODUCTS = Object.freeze([PRODUCT_TYPES.FITFLEX_PASS, PRODUCT_TYPES.GYM_SUBSCRIPTION]);
export const PROOF_SUBMITTED_ACTION = 'payment_proof_submitted';
/** Proofs one member may send in an hour, corrections included. */
export const PROOFS_PER_HOUR = 10;
const HOUR = 60 * 60_000;
/** A payment staff confirm by hand (admin-payment-service). */
const BY_HAND = 'admin_approved';
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const sha = text => createHash('sha256').update(text).digest('hex');

/** `references(q)` gives the transaction ID lookups on that connection (infra/payment-reference-store.mjs). */
export function createLipaNambaService({ db, references, settings, enabled = () => false, now = () => new Date() }) {
  const details = () => settings()?.manualPayment ?? null;
  const on = () => Boolean(enabled() && lipaNambaConfigured(details()));

  /** The `lipaNamba` block of GET /payments/options; null while there is nothing to offer. An admin gets it too: the portal says whether it is on. */
  function options(role) {
    if (!['member', 'admin'].includes(role) || !on()) return null;
    const d = details();
    return { number: d.lipaNamba, accountName: d.accountName, network: d.network ?? null, qr: d.qr ?? null, proofs: Object.values(PROOF_KINDS), products: [...LIPA_NAMBA_PRODUCTS] };
  }

  const audit = (q, actor, action, target, after) => q('AuditLog').insert({
    id: randomUUID(), at: now(), actor, action, target, reason: null, before: null, after: JSON.stringify(after),
  });

  /** What the member sent, reduced to one row → { proof, key } | { error }. */
  async function read(kind, { text, transactionId, file }) {
    if (kind === PROOF_KINDS.SMS) {
      const sms = readPaymentSms(text, { ignore: [details().lipaNamba] });
      if (!sms.ok) return fail(sms.error, 400);
      // The same message pasted twice is the same message, however it was spaced.
      return { key: sms.key, proof: { smsText: sms.text, reference: sms.reference, amountTzs: sms.amountTzs, contentKey: sms.key ?? `sms:${sha(sms.text.toLowerCase().replace(/[^a-z0-9]/g, ''))}` } };
    }
    if (kind === PROOF_KINDS.TRANSACTION_ID) {
      const id = normalizePaymentReference(transactionId);
      if (id.error) return fail(id.error, 400);
      return { key: id.key, proof: { reference: id.reference, contentKey: id.key } };
    }
    if (kind === PROOF_KINDS.RECEIPT) {
      if (!file?.buffer) return fail('no_file_provided', 400);
      const clean = await prepareDocumentFile(file.buffer, { truncated: file.truncated });
      if (clean.error) return fail(clean.error, clean.error === 'file_too_large' ? 413 : 400);
      return { key: null, proof: { data: clean.buffer, mimeType: clean.mimeType, fileName: displayFileName(file.filename, clean.ext), contentKey: `file:${sha(file.buffer)}` } };
    }
    return fail('invalid_proof_kind', 400, { allowed: Object.values(PROOF_KINDS) });
  }

  /** The member's request, if a proof can be added to it now. `q` may hold its row lock. */
  async function payableRequest(q, memberId, paymentRequestId, { lock = false } = {}) {
    const query = q('PaymentRequest').where({ id: String(paymentRequestId), memberId });
    const request = await (lock ? query.forUpdate() : query).first();
    if (!request) return fail('not_found', 404);
    const sub = request.subscriptionId ? await q('Subscription').where({ id: request.subscriptionId }).first('type') : null;
    if (!LIPA_NAMBA_PRODUCTS.includes(productTypeOfPayment(request, sub))) return fail('not_payable_this_way', 409);
    if (request.status !== 'pending') return fail('payment_not_pending', 409);
    // Staff have already found the money: what they checked stays as it is.
    if (request.verifiedBy) return fail('payment_already_verified', 409);
    if (mobileMoneyInFlight(request, +now())) return fail('payment_in_progress', 409);
    return { request };
  }

  /**
   * A phone prompt was asked for earlier and given up. The payment is now one staff confirm by hand; the old prompt's own
   * transaction stays on the request, so that if it was paid after all the money is held for staff and never lost.
   */
  const releasePrompt = (request) => {
    if (!isMobileMoneyProvider(request.provider)) return {};
    const kept = Array.isArray(request.supersededReferences) ? request.supersededReferences : [];
    const old = request.reference && !isClaimPlaceholder(request.reference) && !kept.includes(request.reference) ? [request.reference] : [];
    return { provider: BY_HAND, reference: null, promptedAt: null, checkoutUrl: null, supersededReferences: JSON.stringify([...kept, ...old].slice(-20)) };
  };

  /** Is this proof already holding another pending or approved request? */
  async function usedElsewhere(q, { key, contentKey }, requestId) {
    if (key && (await references(q).holders(key, { excludeId: requestId })).length) return true;
    const other = await q('PaymentProof as p').join('PaymentRequest as r', 'r.id', 'p.paymentRequestId')
      .where('p.contentKey', contentKey).whereNot('p.paymentRequestId', requestId).whereIn('r.status', REFERENCE_HOLDING_STATUSES).first('p.paymentRequestId');
    return Boolean(other);
  }

  async function submit({ memberId, paymentRequestId, kind, text, transactionId, file }) {
    if (!on()) return fail('feature_disabled', 404);
    // Before reading a file: whose request it is, and whether it still waits.
    const first = await payableRequest(db, memberId, paymentRequestId);
    if (first.error) return first;
    const since = new Date(+now() - HOUR);
    const [{ n }] = await db('AuditLog').where({ actor: memberId, action: PROOF_SUBMITTED_ACTION }).andWhere('at', '>=', since).count({ n: '*' });
    if (Number(n) >= PROOFS_PER_HOUR || await references(db).duplicateAttemptsSince(memberId, new Date(+now() - DUPLICATE_ATTEMPT_LIMIT.windowMs)) >= DUPLICATE_ATTEMPT_LIMIT.max) {
      return fail('too_many_attempts', 429);
    }
    const got = await read(kind, { text, transactionId, file });
    if (got.error) return got;
    const { key, proof } = got;
    const duplicate = async () => {
      await audit(db, memberId, DUPLICATE_ATTEMPT_ACTION, first.request.id, { kind });
      return fail('payment_proof_used', 409);
    };
    let out;
    try {
      out = await db.transaction(async (q) => {
        // Two requests sent the same proof at the same moment: one after the other.
        await q.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`payment-proof:${proof.contentKey}`]);
        const { request, ...no } = await payableRequest(q, memberId, paymentRequestId, { lock: true });
        if (no.error) return no;
        if (await usedElsewhere(q, { key, contentKey: proof.contentKey }, request.id)) return { used: true };
        const at = now();
        const row = { paymentRequestId: request.id, memberId, kind, smsText: null, reference: null, amountTzs: null, mimeType: null, fileName: null, data: null, ...proof, submittedAt: at };
        await q('PaymentProof').insert(row).onConflict('paymentRequestId').merge();
        const [updated] = await q('PaymentRequest').where({ id: request.id }).update({ ...releasePrompt(request), memberReference: proof.reference ?? null, memberReferenceKey: key, proofKind: kind, proofAt: at }).returning('*');
        await audit(q, memberId, PROOF_SUBMITTED_ACTION, request.id, { kind, replaced: Boolean(request.proofAt) });
        return { updated };
      });
    } catch (err) {
      if (err?.code === '23505') return duplicate();
      throw err;
    }
    if (out.used) return duplicate();
    if (out.error) return out;
    const { updated } = out;
    return {
      status: 200,
      paymentRequest: { id: updated.id, status: updated.status, amountTzs: updated.amountTzs, memberReference: updated.memberReference, proofKind: updated.proofKind, proofAt: updated.proofAt },
      // What the message said, so the app can show it back. A different amount is staff's to judge, never refused here.
      found: { reference: proof.reference ?? null, amountTzs: proof.amountTzs ?? null, amountMatches: proof.amountTzs == null ? null : Number(proof.amountTzs) === Number(updated.amountTzs) },
    };
  }

  // ── staff ────────────────────────────────────────────────────────────────

  /** Stays readable with the switch off: a payment made while it was on still has to be checked. */
  async function adminProof(paymentRequestId) {
    const row = await db('PaymentProof as p').join('PaymentRequest as r', 'r.id', 'p.paymentRequestId').where('p.paymentRequestId', String(paymentRequestId))
      .first('p.kind', 'p.smsText', 'p.reference', 'p.amountTzs', 'p.mimeType', 'p.fileName', 'p.submittedAt', 'r.amountTzs as expectedTzs');
    if (!row) return fail('proof_not_found', 404);
    const amountTzs = row.amountTzs == null ? null : Number(row.amountTzs);
    return { proof: { kind: row.kind, smsText: row.smsText, reference: row.reference, amountTzs, expectedTzs: Number(row.expectedTzs), amountMatches: amountTzs == null ? null : amountTzs === Number(row.expectedTzs), hasFile: row.kind === PROOF_KINDS.RECEIPT, mimeType: row.mimeType, fileName: row.fileName, submittedAt: row.submittedAt } };
  }

  async function adminProofFile(paymentRequestId) {
    const row = await db('PaymentProof').where({ paymentRequestId: String(paymentRequestId), kind: PROOF_KINDS.RECEIPT }).first('data', 'mimeType', 'fileName');
    return row ? { file: { buffer: row.data, mimeType: row.mimeType, fileName: row.fileName } } : fail('proof_not_found', 404);
  }

  return { options, submit, adminProof, adminProofFile };
}
