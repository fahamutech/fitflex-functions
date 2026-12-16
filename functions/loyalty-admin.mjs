// FitFlex Rewards (internal name Loyalty) · M1 — admin gym enablement (docs/loyalty-m1-foundation.md §6; parent repo
// docs/plans/rewards-m0-assessment-2026-12-16.md, owner approval 2026-12-16).
//
// Dormant unless LOYALTY is set: both routes answer 404 feature_disabled before sign-in is checked. Admin ACL `loyalty`
// (super-admins pass). These are the only Loyalty routes in M1; campaigns, enrolment, stamps and redemption come later.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { loyaltyEnablementService as svc } from '../src/bootstrap/services.mjs';
import { requireLoyalty } from '../src/shared/feature-flags.mjs';
import { chain, routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const PATH = '/admin/loyalty/gyms/:gymId/enablement';
// One composed function per route (never a literal array: the BFast runtime of 2026-12-10 500s on array guards).
const adminGuard = method => routeGuard(method, chain(requireLoyalty, requireAuth('admin'), requireAcl('loyalty')));

function send(res, out) {
  if (out?.error) {
    const { error, status, ...rest } = out;
    return res.status(status).json({ error, ...rest });
  }
  return res.json(out);
}
async function answer(res, work) {
  try {
    return send(res, await work());
  } catch (err) {
    console.error('[loyalty-admin] failed:', err?.message);
    return res.status(503).json({ error: 'loyalty_unavailable' });
  }
}

export const adminLoyaltyGymEnablement = {
  created, method: 'get', path: PATH,
  description: 'Admin (`loyalty`): whether this gym may run a FitFlex Rewards (loyalty) programme. `{ gymId, gymName, enabled, stampsEnabled, allowedCategories, version, updatedAt, updatedBy, reason, platformCategories, history: [{ at, from, to, actorId, reason, data }] }`. A gym with no record is off (version 0). platformCategories = what the env switches let FitFlex allow now. 404 gym_not_found. 404 feature_disabled while LOYALTY is off.',
  onGuard: adminGuard('get'),
  onRequest: (req, res) => answer(res, () => svc.get(req.params.gymId)),
};

export const adminLoyaltyGymEnablementUpdate = {
  created, method: 'put', path: PATH,
  description: 'Admin (`loyalty`): turn loyalty on or off for a gym. Body: { enabled: boolean, stampsEnabled?: boolean (default true), allowedCategories?: ["direct" | "platform_pass" | "sponsored"] (default ["direct"]), reason: 3–500 chars, expectedVersion?: number }. platform_pass and sponsored need LOYALTY_PLATFORM_MEMBERS / LOYALTY_SPONSORED_MEMBERS (422 category_not_available); trainer is never allowed. Turning on needs the gym to be able to take check-ins (409 gym_not_eligible + code). 409 version_conflict, 422 validation_failed + fields, 404 gym_not_found. Writes history (LoyaltyEvent) and AuditLog `loyalty.gym_enablement_changed`; an identical request changes nothing (`unchanged: true`).',
  requestSample: { enabled: true, allowedCategories: ['direct'], reason: 'Technical pilot gym (test data)' },
  onGuard: adminGuard('put'),
  onRequest: (req, res) => answer(res, () => svc.put(req.params.gymId, req.body || {}, { userId: req.user?.sub })),
};
