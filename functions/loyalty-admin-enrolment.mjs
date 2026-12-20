// FitFlex Rewards (internal name Loyalty) · M3 — admin: business availability records (D-R23), enrolment removal
// (D-R22) and the reconciliation item queue (docs/loyalty-m3-enrolment-stamps.md §8).
//
// Dormant unless LOYALTY and LOYALTY_ENROLMENT are both set (404 feature_disabled before sign-in). Admin ACL `loyalty`.
// Availability records are the authoritative history of whether the programme was available: they can be backdated
// (recordedAt keeps when FitFlex recorded them), closed once, or voided once (entered in error); never deleted.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { loyaltyEnrolmentService as svc, loyaltyAttributionService as attribution } from '../src/bootstrap/services.mjs';
import { requireLoyalty, requireLoyaltyEnrolment, requireLoyaltyAvailabilityControl } from '../src/shared/feature-flags.mjs';
import { chain, routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const FLAG = '404 feature_disabled unless LOYALTY and LOYALTY_ENROLMENT are on.';
// D-R26: availability is recorded independently of LOYALTY, so a shutdown can be recorded while the programme is off.
const availabilityGuard = method => routeGuard(method, chain(requireLoyaltyAvailabilityControl, requireAuth('admin'), requireAcl('loyalty')));
const AVAILABILITY_FLAG = '404 feature_disabled unless LOYALTY_AVAILABILITY_CONTROL is on (works with LOYALTY off), or LOYALTY and LOYALTY_ENROLMENT are on.';
const guard = method => routeGuard(method, chain(requireLoyalty, requireLoyaltyEnrolment, requireAuth('admin'), requireAcl('loyalty')));
const requestIdOf = req => {
  const h = req.headers?.['x-request-id'];
  return typeof h === 'string' && /^[\w.:-]{1,100}$/.test(h) ? h : null;
};
function send(res, out, okStatus = 200) {
  if (out?.error) {
    const { error, status, ...rest } = out;
    return res.status(status).json({ error, ...rest });
  }
  return res.status(okStatus).json(out);
}
const route = (method, path, description, call, okStatus = 200, requestSample) => ({
  created, method, path, description: `Admin (\`loyalty\`): ${description} ${path.startsWith('/admin/loyalty/availability') ? AVAILABILITY_FLAG : FLAG}`, ...(requestSample ? { requestSample } : {}),
  onGuard: (path.startsWith('/admin/loyalty/availability') ? availabilityGuard : guard)(method),
  onRequest: async (req, res) => {
    try {
      const actor = { id: req.user?.sub, role: 'admin', requestId: requestIdOf(req) };
      return send(res, await call({ actor, params: req.params, body: req.body || {}, query: req.query || {} }), okStatus);
    } catch (err) {
      console.error('[loyalty-admin-enrolment] failed:', err?.message);
      return res.status(503).json({ error: 'loyalty_unavailable' });
    }
  },
});

export const adminLoyaltyAvailability = route('get', '/admin/loyalty/availability',
  'business availability history, newest first (?scope=programme|gym, ?gymId=, ?limit= ≤500) and the first activation → { periods, activation: { at, source: official|observed } | null }.',
  ({ query }) => svc.listAvailability(query));

export const adminLoyaltyAvailabilityRecord = route('post', '/admin/loyalty/availability',
  'record an availability period. Body { scope: programme|gym, gymId (gym scope), kind, startedAt? (may be in the past), endedAt?, reason }. kind: programme_disabled | gym_disabled (INTENTIONAL: visits in it never qualify), technical_outage | processing_interruption | operational_recovery (visits still qualify), availability_unknown (visits go to reconciliation). 201 { period }. 409 period_already_open; 422 validation_failed.',
  ({ actor, body }) => svc.recordAvailability({ actor, body }), 201,
  { scope: 'programme', kind: 'technical_outage', startedAt: '2027-03-20T06:00:00Z', reason: 'Server outage (synthetic example)' });

export const adminLoyaltyAvailabilityClose = route('post', '/admin/loyalty/availability/:periodId/close',
  'end an open period. Body { endedAt? (default now), reason } → { period }. 409 period_closed | period_voided.',
  ({ actor, params, body }) => svc.closeAvailability({ actor, periodId: params.periodId, body }));

export const adminLoyaltyAvailabilityVoid = route('post', '/admin/loyalty/availability/:periodId/void',
  'mark a period as entered in error (kept in history; no longer counts). Body { reason } → { period }. 409 period_voided.',
  ({ actor, params, body }) => svc.voidAvailability({ actor, periodId: params.periodId, body }));

export const adminLoyaltyProgrammeActivation = route('post', '/admin/loyalty/availability/activation',
  'record when Rewards was officially activated for the first time. Body { activatedAt (not in the future), reason }. Visits before it never qualify. A correction is a new record; the latest record applies. 201 { activation }.',
  ({ actor, body }) => svc.recordActivation({ actor, body }), 201);

export const adminLoyaltyItemStep = route('post', '/admin/loyalty/items/:itemId/steps',
  'record an investigation step, once each. Body { step: investigation_started | escalated | senior_reviewed, reason } → { item } with its targets and what is overdue. Never resolves the item or releases a reservation. 409 step_already_recorded | item_resolved.',
  ({ actor, params, body }) => svc.recordItemStep({ actor, itemId: params.itemId, body }));

export const adminLoyaltyEnrolmentRemove = route('post', '/admin/loyalty/enrolments/:enrolmentId/remove',
  'remove a member from a campaign. Body { kind: administrative | suspected_fraud, reason }. administrative releases the unused reservation (refused for a completed card: 409 card_completed); suspected_fraud keeps everything as evidence and opens a fraud_investigation item. Stamps and history are never deleted. → { enrolmentId, status, kind, reservationReleased, investigationItemId }.',
  ({ actor, params, body }) => svc.removeEnrolment({ actor, enrolmentId: params.enrolmentId, body }));

export const adminLoyaltyItems = route('get', '/admin/loyalty/items',
  'reconciliation items (?status=open|resolved, ?kind=, ?campaignId=, ?gymId=, ?page=, ?pageSize= ≤200), oldest first → { items, page, pageSize, total }.',
  ({ query }) => svc.listItems(query));

export const adminLoyaltyItemResolve = route('post', '/admin/loyalty/items/:itemId/resolve',
  'resolve an item. Body { resolution, reason }. Never writes a stamp (the processor and reconciler do, after re-checking eligibility). fraud_investigation: release_reservation | keep_reservation | dismissed; others: stamp_allocated | no_stamp | dismissed | member_claim_upheld | corrected. → { item }. 409 item_resolved.',
  ({ actor, params, body }) => svc.resolveItem({ actor, itemId: params.itemId, body }));

export const adminLoyaltyCampaignAttribution = route('get', '/admin/loyalty/campaigns/:campaignId/attribution',
  'read-only aggregates for one campaign (D-R42, D-R43): participants by how they joined (direct membership / FitFlex Pass visits), visits in the ?window= (7, 14, 30, 60, 90; default 30) days before and after joining, conversion of pass visitors to direct members, completions by how they joined, the partner\'s estimated reward cost, and how many of the participants\' visits after joining the settlement engine recorded (count only; amounts stay in settlement). No names or contacts.',
  ({ params, query }) => attribution.campaignReport({ campaignId: params.campaignId, windowDays: query.window }));
