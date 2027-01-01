// A member pays FitFlex's Lipa Namba by hand and sends a proof; staff check it (docs/lipa-namba-payments.md).
// Dormant: the member's routes answer 404 feature_disabled until LIPA_NAMBA_PAYMENTS is on and Settings hold a Lipa Namba.
// Never logged: the SMS, the receipt or the transaction ID.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { lipaNambaService as svc } from '../src/bootstrap/services.mjs';
import { parseMultipartRequest } from '../src/infra/storage-client.mjs';
import { DOCUMENT_MAX_BYTES } from '../src/shared/partner-kyc.mjs';
import { PROOF_KINDS } from '../src/shared/lipa-namba.mjs';
import { lipaNambaPaymentsOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const on = (_req, res, next) => (lipaNambaPaymentsOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const send = (res, { error, status, ...rest }) => res.status(status || 200).json(error ? { error, ...rest } : rest);
const safely = run => async (req, res) => {
  try { await run(req, res); } catch (err) {
    console.error('[lipa-namba] failed:', err?.code ?? err?.name);
    res.status(500).json({ error: 'payment_proof_failed' });
  }
};
const ERRORS = '404 feature_disabled | not_found; 409 payment_not_pending | payment_already_verified | payment_in_progress | not_payable_this_way | payment_proof_used (already sent for another payment); 429 too_many_attempts.';

export const memberPaymentProof = {
  created, method: 'post', path: '/me/payments/:id/proof',
  description: `Member (LIPA_NAMBA_PAYMENTS): I have paid the Lipa Namba for this pending request (FitFlex Pass, upgrade, or a gym's own plan or pass). Body { kind: "sms", text: the confirmation message as received, up to 1000 characters; its balance is removed before it is kept } or { kind: "transaction_id", transactionId }. Sending again replaces it until staff verify or decide. Activates nothing: staff check and approve. → { paymentRequest { id, status, amountTzs, memberReference, proofKind, proofAt }, found { reference, amountTzs, amountMatches } }. 400 invalid_proof_kind | sms_required | sms_too_long | sms_not_recognised | payment_reference_required | payment_reference_invalid; ${ERRORS}`,
  requestSample: { kind: 'sms', text: 'QGH7XK2L9P Imethibitishwa. TSh 60,000.00 imelipwa kwa FITFLEX AFRICA.' },
  onGuard: routeGuard('post', [on, requireAuth('member')]),
  onRequest: safely(async (req, res) => {
    const { kind, text, transactionId } = req.body || {};
    // A receipt is a file: it has its own route.
    send(res, kind === PROOF_KINDS.RECEIPT ? { error: 'no_file_provided', status: 400 } : await svc.submit({ memberId: req.user.sub, paymentRequestId: req.params.id, kind, text, transactionId }));
  }),
};

export const memberPaymentProofReceipt = {
  created, method: 'post', path: '/me/payments/:id/proof/receipt',
  description: `Member (LIPA_NAMBA_PAYMENTS): the same with a receipt. multipart/form-data, field "file": JPEG, PNG, WebP or PDF, up to 10 MB. The type is read from the file; a photo loses its place and camera details. Kept private in this database. Same answer and rules as POST /me/payments/:id/proof. 400 no_file_provided | empty_file | unsupported_file_type | unreadable_image | encrypted_pdf | pdf_with_active_content | invalid_multipart; 413 file_too_large; ${ERRORS}`,
  onGuard: routeGuard('post', [on, requireAuth('member')]),
  onRequest: safely(async (req, res) => {
    let parsed;
    try { parsed = await parseMultipartRequest(req, { fileSize: DOCUMENT_MAX_BYTES, files: 1, fields: 2, parts: 3, fieldSize: 1024 }); } catch { return res.status(400).json({ error: 'invalid_multipart' }); }
    return send(res, await svc.submit({ memberId: req.user.sub, paymentRequestId: req.params.id, kind: PROOF_KINDS.RECEIPT, file: parsed.files[0] }));
  }),
};

const staff = routeGuard('get', [requireAuth('admin'), requireAcl('payments')]);

export const adminPaymentProof = {
  created, method: 'get', path: '/admin/payment-requests/:id/proof',
  description: 'Admin, payments: what the member sent to show they paid the Lipa Namba. { proof { kind: sms | receipt | transaction_id, smsText, reference, amountTzs (read from the SMS), expectedTzs, amountMatches, hasFile, mimeType, fileName, submittedAt } }. Only a claim: find the money on the Lipa Namba statement before approving. 404 proof_not_found.',
  onGuard: staff,
  onRequest: safely(async (req, res) => send(res, await svc.adminProof(req.params.id))),
};

export const adminPaymentProofFile = {
  created, method: 'get', path: '/admin/payment-requests/:id/proof/file',
  description: 'Admin, payments: the receipt a member sent (image or PDF), never cached. 404 proof_not_found.',
  onGuard: staff,
  onRequest: safely(async (req, res) => {
    const out = await svc.adminProofFile(req.params.id);
    if (out.error) return send(res, out);
    const { buffer, mimeType, fileName } = out.file;
    const name = encodeURIComponent(fileName);
    res.status(200);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Content-Disposition', `inline; filename="${name}"; filename*=UTF-8''${name}`);
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.end(buffer);
  }),
};
