// A gym's desk for shop orders collected there (docs/gym-parcels.md). The gym's owner, and staff who check members in.
// Dormant: every route answers 404 feature_disabled until GYM_PARCELS is on. Never logged: a code, a phone number, a name.
import '../src/bootstrap/init.mjs';
import { requireAuth } from '../src/auth/jwt.mjs';
import { effectiveOperator, requireGymAccess, requireGymOwner } from '../src/auth/org-authz.mjs';
import { gymParcelService as svc, resolveRequestUser } from '../src/bootstrap/services.mjs';
import { gymParcelsOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { createVendorLimiter, limitOrNull } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
const on = (_req, res, next) => (gymParcelsOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const limiter = createVendorLimiter({ perMinute: 60 });
const BASE = '/owner/gyms/:gymId/parcels';

const route = (method, path, who, guard, description, run) => ({
  created, method, path, description: `${who} (GYM_PARCELS): ${description} 403 not_your_gym.`,
  onGuard: routeGuard(method, [on, ...guard]),
  onRequest: async (req, res) => {
    if (limitOrNull(limiter, req.user.sub, res)) return undefined;
    try {
      const me = effectiveOperator(req, await resolveRequestUser(req));
      if (!me) return res.status(404).json({ error: 'user_not_found' });
      const { error, status, ...rest } = await run({ who: me, gymId: req.params?.gymId, body: req.body || {} });
      if (error && rest.retryAfterSeconds) res.set?.('Retry-After', String(rest.retryAfterSeconds));
      return error ? res.status(status || 400).json({ error, ...rest }) : res.status(200).json(rest);
    } catch (err) {
      console.error(`[gym-parcels] ${method} ${path} failed:`, err?.code ?? err?.name);
      return res.status(500).json({ error: 'gym_parcels_failed' });
    }
  },
});
const staff = (method, path, description, run) => route(method, path, 'Gym owner, or staff with `checkins`', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('checkins', `${method.toUpperCase()} ${path}`)], description, run);
const PROOF = 'Either code (the buyer\'s six digits), or orderRef (the six characters of the order number) with phone (the number the buyer signed up with). 400 invalid_field { field }; 404 wrong_code | no_match; 409 use_order_number | order_cancelled; 429 too_many_tries { retryAfterSeconds } after 8 wrong ones in 15 minutes.';

export const gymParcels = staff('get', BASE, 'the desk: { gym, accepts, canChange, requests (owner only: orders whose members chose this gym and wait for its answer: [{ items, askedAt }], never who), atGym, coming, collected }. A parcel: { id, orderRef, status, memberName (first name and initial), sellerName, items [{ name, variant, qty }], stage (coming: preparing | on_the_way), receivedAt, receivedBy, handOver (at the gym: false when the order was cancelled, so it goes back to the seller), problem, collectedAt, handedBy, proof (code | phone), noCodeReason, collectorName }. Collected: the last 20 of 30 days.', a => svc.desk(a));
export const gymParcelReceive = staff('post', `${BASE}/receive`, 'the parcel has arrived. Body: parcelId. The order becomes ready for pickup and the buyer is sent their code. { parcel, already }. 404 parcel_not_found; 409 seller_not_accepted | order_cancelled | gym_not_accepted.', a => svc.receive(a));
export const gymParcelCheck = staff('post', `${BASE}/check`, `whose parcel is it? Changes nothing. ${PROOF} { proof, orderRef, memberName, parcels, stillComing }.`, a => svc.check(a));
export const gymParcelHandOver = staff('post', `${BASE}/hand-over`, `the buyer has it: the order is delivered. Body: parcelIds (from check), collector (self | other), collectorName (other), noCodeReason (with phone: phone_off | no_phone | other), and the same proof again. ${PROOF} 409 code_needed_for_other (someone else collects only with the code) | parcel_not_here. { parcels, already }.`, a => svc.handOver(a));
export const gymParcelProblem = staff('post', `${BASE}/problem`, 'something is wrong with it: it stays at the gym and the seller is told. Body: parcelId, reason (wrong_item | damaged | missing | other), note (200; needed for other). { parcel }. 400 invalid_field { field }; 404 parcel_not_found; 409 parcel_not_here.', a => svc.problem(a));
export const gymParcelSettings = route('put', `${BASE}/settings`, 'Gym owner', [requireAuth('gym_operator'), requireGymOwner(`PUT ${BASE}/settings`)], 'agree, or not, that shop orders are collected at this gym, for every member. Body: accepts (boolean). It also answers the orders that wait for this gym: on true their sellers may send them, on false their buyers are asked to choose again. Parcels already here or coming stay on the desk. { accepts, answered (orders) }.', a => svc.setAccepts(a));
