// FitFlex Rewards (internal name Loyalty) · M4 — admin reconciliation, replay, investigation and monitoring
// (docs/loyalty-m4-reconciliation-recovery.md §5).
//
// Reads need LOYALTY + LOYALTY_STAMPS + LOYALTY_RECONCILIATION; starting a run or a preview also needs
// LOYALTY_ADMIN_REPLAY. Otherwise 404 feature_disabled before sign-in. Admin ACL `loyalty`. Every run goes through the
// stamp processor, so a replay re-checks eligibility at each visit and can never stamp by hand. Every started run is
// audited with the admin, reason, scope, window, time, request id and results.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { loyaltyReconcileService as svc } from '../src/bootstrap/services.mjs';
import { requireLoyalty, requireLoyaltyReconciliation, requireLoyaltyAdminReplay } from '../src/shared/feature-flags.mjs';
import { chain, routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
// One composed function per route (never a literal array: the BFast runtime of 2026-12-10 500s on array guards).
const readGuard = method => routeGuard(method, chain(requireLoyalty, requireLoyaltyReconciliation, requireAuth('admin'), requireAcl('loyalty')));
const writeGuard = method => routeGuard(method, chain(requireLoyalty, requireLoyaltyReconciliation, requireLoyaltyAdminReplay, requireAuth('admin'), requireAcl('loyalty')));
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
const READS = '404 feature_disabled unless LOYALTY, LOYALTY_STAMPS and LOYALTY_RECONCILIATION are on.';
const WRITES = '404 feature_disabled unless LOYALTY, LOYALTY_STAMPS, LOYALTY_RECONCILIATION and LOYALTY_ADMIN_REPLAY are on.';
const route = (method, path, description, call, { write = false, okStatus = 200, requestSample } = {}) => ({
  created, method, path, description: `Admin (\`loyalty\`): ${description} ${write ? WRITES : READS}`, ...(requestSample ? { requestSample } : {}),
  onGuard: (write ? writeGuard : readGuard)(method),
  onRequest: async (req, res) => {
    try {
      const actor = { id: req.user?.sub, role: 'admin', requestId: requestIdOf(req) };
      return send(res, await call({ actor, params: req.params, body: req.body || {}, query: req.query || {} }), okStatus);
    } catch (err) {
      console.error('[loyalty-admin-reconcile] failed:', err?.message);
      return res.status(503).json({ error: 'loyalty_unavailable' });
    }
  },
});
const reasonOf = body => (typeof body.reason === 'string' ? body.reason.trim() : '');
const needReason = body => {
  const r = reasonOf(body);
  return r.length < 3 || r.length > 500 ? { error: 'validation_failed', status: 422, fields: [{ path: 'reason', code: 'required' }] } : null;
};

export const adminLoyaltyReconcileRuns = route('get', '/admin/loyalty/reconcile/runs',
  'reconciliation history, newest first (?campaignId=, ?gymId=, ?status=running|finished|failed, ?page=, ?pageSize= ≤200) → { runs, page, pageSize, total }. Each run: id, trigger, scopeType, campaignId/gymId, windowFrom/To, startedAt/finishedAt, status, counts { examined, allocated, reversed, restored, duplicatesIgnored, unresolved, failures, passes, inventory, blockers }, finalisable, openItems, sourceFingerprint, watermarkAt.',
  ({ query }) => svc.listRuns(query));

export const adminLoyaltyReconcileRun = route('get', '/admin/loyalty/reconcile/runs/:runId',
  'one run with the items it opened → { run, items }. 404 run_not_found.',
  ({ params }) => svc.getRun(params.runId));

export const adminLoyaltyCampaignReconcile = route('post', '/admin/loyalty/campaigns/:campaignId/reconcile',
  'reconcile a campaign now. Body { reason, dryRun?: boolean (preview: decides, writes no stamp), windowFrom?, windowTo? (replay a period; a narrowed run is never finalisable) } → 201 { run }. 409 run_in_progress | campaign_not_started | processing_paused; 404 campaign_not_found; 422 validation_failed.',
  ({ actor, params, body }) => needReason(body) || svc.reconcileCampaign({ campaignId: params.campaignId, trigger: body.dryRun === true ? 'admin_preview' : 'admin_replay', actor, reason: reasonOf(body),
    windowFrom: body.windowFrom ?? null, windowTo: body.windowTo ?? null }),
  { write: true, okStatus: 201, requestSample: { reason: 'Member reported a missing stamp (synthetic example)', dryRun: true } });

export const adminLoyaltyGymReconcile = route('post', '/admin/loyalty/gyms/:gymId/reconcile',
  'replay a gym over a period (every campaign there). Body { reason, from, to, dryRun? } → 201 { run }. Never finalisable. 409 run_in_progress | processing_paused; 404 gym_not_found; 422 validation_failed.',
  ({ actor, params, body }) => needReason(body) || svc.reconcileGym({ gymId: params.gymId, from: body.from, to: body.to, dryRun: body.dryRun === true, actor, reason: reasonOf(body) }),
  { write: true, okStatus: 201, requestSample: { reason: 'Outage recovery (synthetic example)', from: '2027-03-20T00:00:00Z', to: '2027-03-21T00:00:00Z', dryRun: true } });

export const adminLoyaltyFinalisationBlockers = route('get', '/admin/loyalty/campaigns/:campaignId/finalisation-blockers',
  'what stands between a campaign and finalisation now → { campaignId, status, attendanceCutoffAt, finalisable, blockers: [{ code: not_closing | already_finalised | window_open | awaiting_reconciliation | stale_reconciliation | open_items | run_in_progress | inventory_inconsistent, … }], protected: { completedAwaitingIssuance } }.',
  ({ params }) => svc.finalisationBlockers(params.campaignId));

export const adminLoyaltyMissingStamps = route('get', '/admin/loyalty/investigations/missing-stamps',
  "a member's visits at a gym in a period with their ledger entries and what the stamp processor would decide now (dry run, nothing written). ?userId=&gymId=&from=&to= (default: last 90 days) → { visits: [{ checkinId, at, status, source, subscriptionType, ledger, decision }] }.",
  ({ query }) => svc.investigateMissing(query));

export const adminLoyaltyMonitoring = route('get', '/admin/loyalty/monitoring',
  'operational counts → { investigations { open, oldestOpenedAt, targets, overdue { start, escalate, resolve, seniorReview } }, repeatedReEnrolments, openItems (by kind), overdueItems, reactionFailures, uncertainAvailability, runs { running, leaseExpired, failedLast7Days }, pendingFinalisation { campaigns, oldestCutoffAt, staleResults }, disputes, duplicateStamps, inventoryMismatches, overdueReviews, completedAwaitingIssuance }.',
  () => svc.monitoring());
