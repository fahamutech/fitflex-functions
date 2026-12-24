// FitFlex Rewards (internal name Loyalty) · M1 — admin gym enablement (docs/loyalty-m1-foundation.md §6; parent repo
// docs/plans/rewards-m0-assessment-2026-12-16.md, owner approval 2026-12-16).
//
// Dormant unless LOYALTY is set: every route answers 404 feature_disabled before sign-in is checked. Admin ACL `loyalty`
// (super-admins pass). M2 adds campaign approval and governance (also behind LOYALTY_CAMPAIGNS) and the lifecycle
// processor's manual run (also behind LOYALTY_LIFECYCLE): docs/loyalty-m2-campaign-management.md §6–§7.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { loyaltyEnablementService as svc, loyaltyCampaignService as campaigns, loyaltyLifecycleService as lifecycle } from '../src/bootstrap/services.mjs';
import { requireLoyalty, requireLoyaltyCampaigns } from '../src/shared/feature-flags.mjs';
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

// ── M2: campaign approval and governance ────────────────────────────────────

const CAMPAIGNS = '/admin/loyalty/campaigns';
const ONE = `${CAMPAIGNS}/:campaignId`;
const M2FLAG = '404 feature_disabled unless LOYALTY and LOYALTY_CAMPAIGNS are on.';
const campaignGuard = method => routeGuard(method, chain(requireLoyalty, requireLoyaltyCampaigns, requireAuth('admin'), requireAcl('loyalty')));
const requestIdOf = req => {
  const h = req.headers?.['x-request-id'];
  return typeof h === 'string' && /^[\w.:-]{1,100}$/.test(h) ? h : null;
};
const adminActor = req => ({ id: req.user?.sub, role: 'admin', requestId: requestIdOf(req) });
const adminRoute = (method, path, description, call, requestSample) => ({
  created, method, path, description: `Admin (\`loyalty\`): ${description} ${M2FLAG}`, ...(requestSample ? { requestSample } : {}),
  onGuard: campaignGuard(method),
  onRequest: (req, res) => answer(res, () => call({ actor: adminActor(req), campaignId: req.params.campaignId, body: req.body || {}, query: req.query || {} })),
});

export const adminLoyaltyCampaigns = adminRoute('get', CAMPAIGNS,
  'campaigns, newest change first. ?queue=true (terms awaiting approval), ?status=, ?gymId=, ?q= (name, EN or SW, or campaign id), ?page=, ?pageSize= (≤100) → { campaigns, page, pageSize, total }.',
  ({ query }) => campaigns.adminList(query));

export const adminLoyaltyCampaign = adminRoute('get', ONE,
  'one campaign with every terms version (historical terms included), open changes and inventory → { campaign }.',
  ({ actor, campaignId }) => campaigns.detail({ actor, campaignId }));

export const adminLoyaltyCampaignApprove = adminRoute('post', `${ONE}/approve`,
  'approve the terms awaiting approval. Body { version, reason? (shown to the gym), internalNote? ≤2000 (FitFlex only) }. Terms that reach FitFlex Pass visitors also need { passExposureAcknowledged: true, passExposureNote 3–1000 } (422 pass_exposure_ack_required, G11/D-R101); the reviewed inventory is recorded. A new campaign → scheduled; a revision supersedes the previous terms for FUTURE enrolments (and applies a later end date). Refused if you are the author or connected to the gym (403 self_approval). 409 nothing_pending | window_passed | gym_not_eligible | version_conflict.',
  ({ actor, campaignId, body }) => campaigns.approve({ actor, campaignId, body }), { version: 2, reason: 'Checked against the pilot rules' });

export const adminLoyaltyCampaignReject = adminRoute('post', `${ONE}/reject`,
  'reject the terms awaiting approval (D-R129). Body { version, reasonCategory (required), reason 10–500 (required, shown to the gym), requiredChanges [{ field?, message 3–300 }] 1–10 (required, shown to the gym; no field = a general campaign-level change), internalNote? ≤2000 (FitFlex only) }. 403 self_approval if you are connected to the gym or wrote the terms. A new campaign returns to draft (shown as rejected) with an editable copy; a revision leaves the running campaign as it was.',
  ({ actor, campaignId, body }) => campaigns.reject({ actor, campaignId, body }));

export const adminLoyaltyCampaignSuspend = adminRoute('post', `${ONE}/suspend`,
  'suspend (FitFlex hold). Body { version, reason, holdKind: commercial_restriction | admin_suspension (default) | suspected_fraud | safety_compliance | permanent_closure }. Issued rewards are kept; redemption is blocked for these kinds and the time is recorded as a redemption interruption (validity protected, M6).',
  ({ actor, campaignId, body }) => campaigns.suspend({ actor, campaignId, body }));

export const adminLoyaltyCampaignLift = adminRoute('post', `${ONE}/lift-suspension`,
  'lift a FitFlex or system hold. Body { version, reason }. 403 self_approval if you are connected to the gym. permanent_closure cannot be lifted (cancel instead). 409 not_suspended | campaign_ended | closure_permanent.',
  ({ actor, campaignId, body }) => campaigns.liftSuspension({ actor, campaignId, body }));

export const adminLoyaltyCampaignCancel = adminRoute('post', `${ONE}/cancel`,
  'cancel. Body { version, reason }. Nothing committed: cancelled now. A running campaign with member commitments cannot be cancelled by one person: 409 use_emergency_termination (M7-1E, D-R106).',
  ({ actor, campaignId, body }) => campaigns.cancel({ actor, campaignId, body }));

// M7-1E-2 — emergency termination by two independent FitFlex administrators (D-R106). Suspend (above) is the immediate,
// one-person protective step; ending the campaign early needs a proposal and a second, independent approval.
export const adminLoyaltyCampaignTermination = adminRoute('get', `${ONE}/termination`,
  'termination record: the open proposal with the CURRENT impact assessment and whether the proposal is stale, the impact now, and past proposals. → { termination }.',
  ({ actor, campaignId }) => campaigns.terminationDetail({ actor, campaignId }));

export const adminLoyaltyCampaignTerminationPropose = adminRoute('post', `${ONE}/termination`,
  'stage 1: propose ending a running campaign that has member commitments. Body { version, reasonCategory: suspected_fraud | safety_compliance | partner_breach | gym_permanent_closure | legal_or_regulatory | other, reason 3–200, explanation 20–2000 }. The server builds the impact assessment. 403 self_approval if you are connected to the gym; 409 termination_open | nothing_to_terminate (use cancel) | invalid_transition. → { termination }.',
  ({ actor, campaignId, body }) => campaigns.proposeTermination({ actor, campaignId, body }),
  { version: 7, reasonCategory: 'suspected_fraud', reason: 'Visits recorded by staff for absent members', explanation: 'Investigation found staff-entered visits for members who were not present on several days.' });

export const adminLoyaltyCampaignTerminationRefresh = adminRoute('post', `${ONE}/termination/refresh`,
  'the initiator rebuilds a stale impact assessment so the second administrator reviews the current one. Body { terminationId }. 403 initiator_only. → { termination }.',
  ({ actor, campaignId, body }) => campaigns.refreshTermination({ actor, campaignId, body }));

export const adminLoyaltyCampaignTerminationApprove = adminRoute('post', `${ONE}/termination/approve`,
  'stage 2: a second, independent administrator ends the campaign. Body { version, terminationId, impactFingerprint (of the assessment you reviewed), note? }. Visits from now earn nothing; earned rewards stay; unfinished reservations are released by final reconciliation; no compensation or payout change. 403 second_approver_required (same person, any account) | self_approval; 409 impact_stale | termination_decided | version_conflict. → { campaign, termination }.',
  ({ actor, campaignId, body }) => campaigns.approveTermination({ actor, campaignId, body }),
  { version: 7, terminationId: 'ltm_…', impactFingerprint: '…', note: 'Reviewed the investigation file' });

export const adminLoyaltyCampaignTerminationReject = adminRoute('post', `${ONE}/termination/reject`,
  'a second administrator declines the proposal. Body { terminationId, reason }. 403 second_approver_required | self_approval. → { termination }.',
  ({ actor, campaignId, body }) => campaigns.rejectTermination({ actor, campaignId, body }));

export const adminLoyaltyCampaignTerminationWithdraw = adminRoute('post', `${ONE}/termination/withdraw`,
  'the initiator withdraws the proposal. Body { terminationId, reason }. 403 initiator_only. → { termination }.',
  ({ actor, campaignId, body }) => campaigns.withdrawTermination({ actor, campaignId, body }));

export const adminLoyaltyCampaignHistory = adminRoute('get', `${ONE}/history`,
  'full history of the campaign and its terms (oldest first).',
  ({ actor, campaignId }) => campaigns.history({ actor, campaignId }));

export const adminLoyaltyCampaignPassExposureReview = adminRoute('post', `${ONE}/pass-exposure-review`,
  'renewed FitFlex Pass exposure review (D-R101): raise the inventory the review covers so the owner may add rewards up to it. Body { version, inventoryCeiling (> the reviewed inventory and ≥ the current total, ≤100000), passExposureAcknowledged: true, passExposureNote 3–1000 }. Only for campaigns whose approved terms reach Pass visitors (409 not_pass_audience); 403 self_approval. No payout figure is computed. → { campaign }.',
  ({ actor, campaignId, body }) => campaigns.reviewPassExposure({ actor, campaignId, body }));

export const adminLoyaltyInventoryWarningsRun = adminRoute('post', '/admin/loyalty/inventory-warnings/run',
  'D-R95: check committed inventory of live campaigns against 80 / 95 / 100% and raise or re-arm warnings (exact integers; one notice per level per arming; only the highest of several crossed at once; a drop below re-arms). Body { gymId? }. Run by hand: NO schedule is registered (M9). Notices are records only, never pushed or sent. → { at, checked, raised: [{ campaignId, level }], rearmed: [...] }.',
  ({ body }) => campaigns.scanInventoryWarnings({ gymId: body?.gymId ?? null }));

export const adminLoyaltyCommitments = adminRoute('get', '/admin/loyalty/commitments',
  'outstanding partner commitments of campaigns that still hold inventory (?gymId=) → { commitments: [{ campaignId, gymId, status, holdKind, inventoryTotal, committed, reserved, issued, underReview, redeemed, estimatedPartnerCostOutstandingTzs }] }. The cost is the partner\'s estimate, never a FitFlex liability.',
  ({ query }) => campaigns.commitments(query));

export const adminLoyaltyLifecycleRun = {
  created, method: 'post', path: '/admin/loyalty/lifecycle/run',
  description: 'Admin (`loyalty`): run the campaign lifecycle processor once (records the platform switches, closes ended campaigns, activates started ones, pauses/unpauses for gym restrictions, finalises closing campaigns only with a covering reconciliation run). Idempotent. → { runId, at, platformRecorded, closed, activated, restricted, unrestricted, finalised, awaitingReconciliation, notActivated }. 409 lifecycle_disabled unless LOYALTY_LIFECYCLE is on. No schedule is registered. 404 feature_disabled while LOYALTY is off.',
  onGuard: adminGuard('post'),
  onRequest: (req, res) => answer(res, () => lifecycle.run({ requestId: requestIdOf(req) })),
};
