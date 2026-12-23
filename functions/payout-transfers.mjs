// Statements paid through AzamPay (AZAMPAY_PAYOUTS, off): staff send a payable gym, trainer or vendor statement's
// money, follow it, and resolve what stays unclear; AzamPay reports back on the callback. PAYMENTS_AZAMPAY.md.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { payoutTransferService as svc, payoutCallbackAllowed } from '../src/bootstrap/services.mjs';
import { azampayPayoutsOn } from '../src/shared/feature-flags.mjs';

const created = new Date().toISOString();
const view = [requireAuth('admin'), requireAcl('payments')];
const pay = [requireAuth('admin'), requireAcl('settlements_pay')];

const send = (res, result, ok = 200) => {
  if (result.error) {
    const { error, status, ...extra } = result;
    return res.status(status).json({ error, ...extra });
  }
  res.status(ok).json(result);
};
const whenOn = (fn) => async (req, res) => (azampayPayoutsOn() ? fn(req, res) : res.status(404).json({ error: 'feature_disabled' }));

export const adminSendPayoutTransfer = {
  created, method: 'post', path: '/admin/payout-transfers',
  description: 'Admin (AZAMPAY_PAYOUTS): send a payable statement\'s money to the partner\'s verified mobile-money account through AzamPay. Body { statementType: gym|trainer|vendor, statementId, confirmedName? }. Not whoever approved it (403 cannot_pay_own_approval). 409 name_mismatch { registeredName, accountName } when the wallet is in another name: send again with confirmedName = registeredName after checking. 202 = AzamPay has it or may have it (see transfer.status), NOT paid yet: the statement becomes paid when AzamPay confirms. 409 transfer_in_progress | invalid_status | on_hold | not_payable | mobile_money_only | above_transfer_limit | payout_account_changed.',
  onGuard: routeGuard('post', pay),
  onRequest: whenOn(async (req, res) => {
    const { statementType, statementId, confirmedName } = req.body || {};
    return send(res, await svc.send({ statementType, statementId, confirmedName, actorId: req.user?.sub }), 202);
  }),
};

export const adminPayoutTransfers = {
  created, method: 'get', path: '/admin/payout-transfers',
  description: 'Admin (AZAMPAY_PAYOUTS): transfers, newest first. ?statementType= &statementId= &status=sending|sent|unknown|succeeded|failed &limit= (max 200). Never an account number, only its last four digits.',
  onGuard: routeGuard('get', view),
  onRequest: whenOn(async (req, res) => {
    const { statementType, statementId, status, limit } = req.query || {};
    return send(res, await svc.list({ statementType, statementId, status, limit }));
  }),
};

export const adminCheckPayoutTransfer = {
  created, method: 'post', path: '/admin/payout-transfers/:id/check',
  description: 'Admin (AZAMPAY_PAYOUTS): ask AzamPay now how a transfer stands. A clear success or failure is recorded; anything else changes nothing.',
  onGuard: routeGuard('post', pay),
  onRequest: whenOn(async (req, res) => send(res, await svc.check({ id: req.params.id }))),
};

export const adminResolvePayoutTransfer = {
  created, method: 'post', path: '/admin/payout-transfers/:id/resolve',
  description: 'Admin (AZAMPAY_PAYOUTS): record what AzamPay said about a transfer with no clear answer. Body { outcome: paid|not_paid, evidence (10+ characters), paymentReference (when paid) }. Not whoever sent it (403 cannot_resolve_own_transfer). not_paid only 24 hours after sending (409 too_early { from }): it lets the statement be paid again.',
  onGuard: routeGuard('post', pay),
  onRequest: whenOn(async (req, res) => {
    const { outcome, evidence, paymentReference } = req.body || {};
    return send(res, await svc.resolve({ id: req.params.id, outcome, evidence, paymentReference, actorId: req.user?.sub }));
  }),
};

// AzamPay documents no signature on this callback, so the address itself carries a secret (AZAMPAY_DISBURSE_CALLBACK_SECRET).
// It works with AZAMPAY_PAYOUTS off too: money already sent must still be recorded.
export const azampayPayoutWebhook = {
  created, method: 'post', path: '/webhooks/azampay/disbursement/:secret',
  description: 'AzamPay payout callback. The last part of the address must be AZAMPAY_DISBURSE_CALLBACK_SECRET (403 otherwise, and always when it is not set). Acted on only when our reference, AzamPay\'s reference and the exact amount match the transfer. Idempotent; 200 for anything understood.',
  onRequest: async (req, res) => {
    // The request log writes the address: keep the secret out of it.
    if (typeof req.originalUrl === 'string') req.originalUrl = '/webhooks/azampay/disbursement/[redacted]';
    if (!payoutCallbackAllowed(req.params?.secret)) return res.status(403).json({ error: 'forbidden' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    try {
      const r = await svc.handleCallback(body);
      console.info('[azampay] payout_callback', JSON.stringify({ reference: String(body.initiatorReferenceId ?? '').slice(0, 40), ...r }));
      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error('[azampay] payout_callback_error', JSON.stringify({ reference: String(body.initiatorReferenceId ?? '').slice(0, 40), code: err?.code ?? null }));
      return res.status(500).json({ error: 'try_again' });
    }
  },
};
