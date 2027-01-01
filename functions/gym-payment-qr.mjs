// FitFlex staff link the payment QR a gym already has to that gym (docs/gym-payment-qr.md).
// Dormant: every route answers 404 feature_disabled until GYM_PAYMENT_QR is on. Members scan through POST /me/checkins/scan.
// Never logged: the scanned text.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { gymPaymentQrService as svc } from '../src/bootstrap/services.mjs';
import { gymPaymentQrOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const on = (_req, res, next) => (gymPaymentQrOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const admin = (method, path, description, run) => ({
  created, method, path, description: `Admin (GYM_PAYMENT_QR), gyms: ${description}`,
  onGuard: routeGuard(method, [on, requireAuth('admin'), requireAcl('gyms')]),
  onRequest: async (req, res) => {
    try {
      const { error, status, ...rest } = await run({ gymId: req.params?.gymId, id: req.params?.id, body: req.body || {}, actor: req.user });
      return error ? res.status(status || 400).json({ error, ...rest }) : res.status(200).json(rest);
    } catch (err) {
      console.error(`[gym-payment-qr] ${method} ${path} failed:`, err?.code ?? err?.name);
      return res.status(500).json({ error: 'gym_payment_qr_failed' });
    }
  },
});

export const adminGymPaymentQrs = admin('get', '/admin/gyms/:gymId/payment-qrs', 'the payment QRs linked to a gym: { codes [{ id, merchantName, last4, provider, linkedAt, linkedBy }], max }; provider is whose QR staff say it is, or null. 404 gym_not_found.', a => svc.list(a));
export const adminGymPaymentQrLink = admin('post', '/admin/gyms/:gymId/payment-qrs', 'link the scanned payment QR to this gym. Body: qr (the scanned text; not stored). { code, already }. 400 not_payment_qr | payment_qr_damaged | payment_qr_one_time; 404 gym_not_found; 409 payment_qr_linked_elsewhere { gym { id, name } } | too_many_payment_qrs { max }.', a => svc.link(a));
export const adminGymPaymentQrName = admin('patch', '/admin/gyms/:gymId/payment-qrs/:id', 'say whose QR it is. Body: provider ("M-Pesa", "CRDB Bank"…, 2 to 40 characters; null clears it). { code }. 400 invalid_provider; 404 payment_qr_not_found.', a => svc.name(a));
export const adminGymPaymentQrUnlink = admin('delete', '/admin/gyms/:gymId/payment-qrs/:id', 'this payment QR no longer checks members in at the gym. { ok }. 404 payment_qr_not_found.', a => svc.unlink(a));
