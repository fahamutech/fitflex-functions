// Gym directory Phase 5 — a claimed listing becomes a partner gym (docs/gym-activation.md).
// Dormant: every route answers 404 feature_disabled until GYM_DIRECTORY and GYM_ACTIVATION are both on.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { gymActivationService as svc } from '../src/bootstrap/services.mjs';
import { gymActivationOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const on = (_req, res, next) => (gymActivationOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const guards = [on, requireAuth('admin'), requireAcl('gyms')];
const route = (method, path, description, run) => ({
  created, method, path, description: `Admin (GYM_ACTIVATION), \`gyms\`: ${description}`, onGuard: routeGuard(method, guards),
  onRequest: async (req, res) => {
    try {
      const { error, status, ...rest } = await run({ id: req.params?.id, body: req.body || {}, query: req.query || {}, actor: req.user });
      return error ? res.status(status || 400).json({ error, ...rest }) : res.status(200).json(rest);
    } catch (err) {
      console.error(`[gym-activation] ${method} ${path} failed:`, err?.message);
      return res.status(500).json({ error: 'gym_activation_failed' });
    }
  },
});

const GYM = 'Answers { gym }: stage (claimed | setup | live | paused), terms { tier, commissionRate, ratePerDay, ratePerWeek, ratePerMonth, perVisitRate } or null, owners [{ id, name, phone, email, verified }], kycCaseId (the verification case to open, or null), checks [{ key: owner | open | profile | prices | site_visit | tier | agreements | kyc, ok, missing?, status? }], can { start, activate }.';
export const adminGymActivations = route('get', '/admin/gym-activation',
  'gyms on their way from the directory to partner, longest waiting first. ?stage = claimed (default) | setup | live | paused, page. { gyms [], total, page, limit, counts }.', a => svc.list(a));
export const adminGymActivation = route('get', '/admin/gym-activation/:id', `one gym and what it still needs. ${GYM} 404 gym_not_found.`, a => svc.get(a));
export const adminGymActivationStart = route('post', '/admin/gym-activation/:id/start',
  `set the terms and start setting the gym up. Body: tier (standard | midtier | premium | luxury_executive), commissionRate (0 to 100), ratePerDay, perVisitRate (all required), ratePerWeek, ratePerMonth, in whole shillings. Nothing can be sold yet; the owner can now complete the profile. ${GYM} 409 already_started | needs_owner | gym_closed.`, a => svc.start(a));
export const adminGymActivationActivate = route('post', '/admin/gym-activation/:id/activate',
  `make it a partner gym: it appears in the app and can sell and admit. Body: note (required when the gym was paused). ${GYM} 409 not_ready { missing [], checks [] } | already_active | not_started.`, a => svc.activate(a));
