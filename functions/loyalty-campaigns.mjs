// FitFlex Rewards (internal name Loyalty) · M2 — partner campaign management (docs/loyalty-m2-campaign-management.md §4).
//
// Dormant unless LOYALTY and LOYALTY_CAMPAIGNS are both set: every route answers 404 feature_disabled before sign-in.
// Gym owners (every gym they hold) and staff with the `loyalty_manage` scope (their gym only). Staff with only
// `loyalty_redeem` get 403 acl_forbidden. M7-1A (D-R81, D-R92, D-R93): submitting (new campaigns and revisions),
// withdrawing, increasing inventory and cancelling are owner-only (403 owner_required / role_not_allowed); the caller's
// role and gym are re-read from the database inside every operation. FitFlex admins act through /admin.
// A campaign of another gym answers 404 campaign_not_found, exactly like a missing one.
import '../src/bootstrap/init.mjs';
import { requireAuth } from '../src/auth/jwt.mjs';
import { requireGymAccess, effectiveOperator } from '../src/auth/org-authz.mjs';
import { loyaltyCampaignService as svc, resolveRequestUser } from '../src/bootstrap/services.mjs';
import { requireLoyalty, requireLoyaltyCampaigns } from '../src/shared/feature-flags.mjs';
import { gymLoyaltyRole, STAFF_SCOPE_MANAGE } from '../src/shared/loyalty-rules.mjs';
import { chain, routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const BASE = '/owner/loyalty/gyms/:gymId/campaigns';
const ONE = `${BASE}/:campaignId`;
const FLAG = '404 feature_disabled unless LOYALTY and LOYALTY_CAMPAIGNS are on.';
const WHO = 'Owner, or staff with `loyalty_manage` (403 acl_forbidden otherwise).';
// One composed function per route (never a literal array: the BFast runtime of 2026-12-10 500s on array guards).
const guard = (method, label) => routeGuard(method, chain(requireLoyalty, requireLoyaltyCampaigns, requireAuth('gym_operator', 'gym_staff'),
  requireGymAccess(STAFF_SCOPE_MANAGE, label)));

const requestIdOf = req => {
  const h = req.headers?.['x-request-id'];
  return typeof h === 'string' && /^[\w.:-]{1,100}$/.test(h) ? h : null;
};
async function actorOf(req) {
  const row = effectiveOperator(req, await resolveRequestUser(req));
  const gymIds = row?.gymIds || (row?.gymId ? [row.gymId] : []);
  return { id: req.user.sub, role: gymLoyaltyRole(req.user), gymIds, requestId: requestIdOf(req) };
}
function send(res, out, okStatus = 200) {
  if (out?.error) {
    const { error, status, ...rest } = out;
    return res.status(status).json({ error, ...rest });
  }
  return res.status(okStatus).json(out);
}
async function answer(req, res, work, okStatus) {
  try {
    const actor = await actorOf(req);
    if (!actor.role || actor.role === 'staff') return res.status(403).json({ error: 'acl_forbidden', requiredScope: STAFF_SCOPE_MANAGE });
    // G2 / D-R96: every partner answer is rebuilt from allow-lists (no reviewer identity, internal note, exposure note,
    // raw actor id or member information).
    return send(res, await svc.partnerize(await work(actor, req.params, req.body || {}), { viewerId: actor.id }), okStatus);
  } catch (err) {
    console.error('[loyalty-campaigns] failed:', err?.message);
    return res.status(503).json({ error: 'loyalty_unavailable' });
  }
}
const route = (method, path, name, description, call, okStatus, requestSample) => ({
  created, method, path, description: `${description} ${WHO} ${FLAG}`, ...(requestSample ? { requestSample } : {}),
  onGuard: guard(method, `${method.toUpperCase()} ${path}`),
  onRequest: (req, res) => answer(req, res, (actor, p, body) => call({ actor, gymId: p.gymId, campaignId: p.campaignId, noticeId: p.noticeId, body, query: req.query || {} }), okStatus),
});

export const ownerLoyaltyCampaigns = route('get', BASE, 'list',
  'My gym\'s FitFlex Rewards campaigns (newest first, at most 100) → { campaigns: [campaign] }. ?status= filters. 403 not_your_gym.',
  ({ actor, gymId, query }) => svc.list({ actor, gymId, status: query.status }));

export const ownerLoyaltyCampaignCreate = route('post', BASE, 'create',
  'Create a DRAFT campaign. Body: { name, description, rewardName, rewardDescription, terms (each { en, sw }), rewardImageUrl? (https), startsAt, endsAt (ISO instant or EAT day "YYYY-MM-DD"), stampsRequired 2–50, rewardValidityDays 1–365, inventoryTotal 1–100000, estimatedCostTzs 0–10,000,000, eligibleCategories? (default ["direct"]; within the gym\'s FitFlex allowance), qualifyingSources? (verified QR / browser only; manual refused), visibility? }. Partner-funded in-kind rewards only: cash, transferable, entitlement, points or discount fields are refused. The gym must be enabled by FitFlex and eligible (409 gym_not_enabled | gym_not_eligible). → 201 { campaign }. 422 validation_failed + fields.',
  ({ actor, gymId, body }) => svc.createDraft({ actor, gymId, body }), 201,
  { name: { en: 'Visit 10 times', sw: '[SW-PENDING] Visit 10 times' }, description: { en: 'Free towel after 10 visits', sw: '[SW-PENDING]' }, rewardName: { en: 'Gym towel', sw: '[SW-PENDING]' }, rewardDescription: { en: 'One FitFlex towel', sw: '[SW-PENDING]' }, terms: { en: 'One per member.', sw: '[SW-PENDING]' }, startsAt: '2027-02-01', endsAt: '2027-04-30', stampsRequired: 10, rewardValidityDays: 30, inventoryTotal: 50, estimatedCostTzs: 15000 });

export const ownerLoyaltyCampaign = route('get', ONE, 'detail',
  'One campaign with every terms version and its inventory breakdown → { campaign }. 404 campaign_not_found.',
  ({ actor, gymId, campaignId }) => svc.detail({ actor, gymId, campaignId }));

export const ownerLoyaltyCampaignEditDraft = route('put', `${ONE}/draft`, 'editDraft',
  'Edit the open draft terms (a new campaign: also dates and inventory; a revision: terms and a later endsAt only). Body: changed fields + version. → { campaign }. 409 no_draft | version_conflict, 422 validation_failed.',
  ({ actor, gymId, campaignId, body }) => svc.editDraft({ actor, gymId, campaignId, body }));

export const ownerLoyaltyCampaignValidate = route('post', `${ONE}/validate`, 'validate',
  'Dry run: would the open draft pass submission now? Writes nothing. → { valid, fields }.',
  ({ actor, gymId, campaignId }) => svc.check({ actor, gymId, campaignId }));

export const ownerLoyaltyCampaignSubmit = route('post', `${ONE}/submit`, 'submit',
  'Send the open draft (new campaign or revision) to FitFlex for approval. OWNER ONLY (403 owner_required). Body { version }. A new campaign → pending_approval (409 active_campaign_exists if the gym already has one live); a revision stays live meanwhile. → { campaign }.',
  ({ actor, gymId, campaignId, body }) => svc.submit({ actor, gymId, campaignId, body }));

export const ownerLoyaltyCampaignWithdraw = route('post', `${ONE}/withdraw`, 'withdraw',
  'Withdraw terms awaiting approval (new campaign or revision). OWNER ONLY (403 owner_required, D-R92). Body { version }. A new campaign goes back to draft with a fresh editable copy. → { campaign }. 409 nothing_pending.',
  ({ actor, gymId, campaignId, body }) => svc.withdraw({ actor, gymId, campaignId, body }));

export const ownerLoyaltyCampaignRevise = route('post', `${ONE}/revisions`, 'revise',
  'Propose revised terms for a scheduled/active/paused campaign (draft; submit it for approval). Body: changed fields + version. Start date, gym and reward type cannot change; endsAt only later; inventory has its own operation. Enrolled members keep their terms; approved revisions apply to future enrolments. → 201 { campaign, changed, material }. 409 revision_open, 422 no_changes.',
  ({ actor, gymId, campaignId, body }) => svc.createRevision({ actor, gymId, campaignId, body }), 201);

export const ownerLoyaltyCampaignPause = route('post', `${ONE}/pause`, 'pause',
  'Pause a scheduled or active campaign (voluntary: issued rewards can still be redeemed). Body { version, reasonCategory (reward_unavailable | equipment_failure | staffing_issue | temporary_closure | configuration_issue | suspected_misuse | other), reason 3–500 } (D-R94; 422 validation_failed otherwise). A manager\'s pause is flagged for the owner. Never lifts or overrides a FitFlex hold. → { campaign }.',
  ({ actor, gymId, campaignId, body }) => svc.pause({ actor, gymId, campaignId, body }));

export const ownerLoyaltyCampaignResume = route('post', `${ONE}/resume`, 'resume',
  'Resume your own pause. Body { version }. A FitFlex suspension or system restriction cannot be lifted here (403 admin_hold | system_hold). → { campaign }. 409 campaign_ended.',
  ({ actor, gymId, campaignId, body }) => svc.resume({ actor, gymId, campaignId, body }));

export const ownerLoyaltyCampaignInventory = route('post', `${ONE}/inventory`, 'inventory',
  'Increase inventory. OWNER ONLY (403 owner_required, D-R81). Body { version, inventoryTotal } (higher than now; never below what is committed). → { campaign, costImpact (D-R103, partner estimate) }. 409 not_an_increase | below_committed | pass_exposure_review_required (D-R101).',
  ({ actor, gymId, campaignId, body }) => svc.increaseInventory({ actor, gymId, campaignId, body }));

export const ownerLoyaltyCampaignCancel = route('post', `${ONE}/cancel`, 'cancel',
  'Cancel (owner only; managers get 403 role_not_allowed). Body { version, reason 3–500, previewCommitted? (G5: 409 preview_stale if the committed count moved since the preview) }. Only a campaign with NO member commitments: draft, awaiting approval, scheduled, or running with nothing committed (M7-1E, D-R104). A running campaign with commitments answers 409 use_close_enrolment (close enrolment instead). → { campaign }.',
  ({ actor, gymId, campaignId, body }) => svc.cancel({ actor, gymId, campaignId, body }));

// ── M7-1E controlled enrolment closure (D-R104, D-R105, D-R107, D-R108) ────────

export const ownerLoyaltyCampaignClosurePreview = route('get', `${ONE}/closure-preview`, 'closurePreview',
  'D-R107: what closing enrolment now would do → { preview: { version, committed, asOf, freshUntil, canClose, outcome: enrolment_closed | already_closed | not_allowed, refusal, effects: [codes], earningEndsAt, cards: { activeEnrolments, zeroProgress, welcomeCreditOnly, partialProgress, nearTarget, completedAwaitingIssue, issuedOutstanding, underReview, redeemed, openCases, openCorrections }, reasonCategories, confirmationRequired: true, reversible: false, estimatedOutstandingCostTzs (partner estimate) } }. Counts only, no member data. Owner and manager may read.',
  ({ actor, gymId, campaignId }) => svc.closurePreview({ actor, gymId, campaignId }));

export const ownerLoyaltyCampaignCloseEnrolment = route('post', `${ONE}/close-enrolment`, 'closeEnrolment',
  'D-R104/D-R107 (owner only; 403 owner_required): close enrolment for good on a running (active or paused) campaign. Body { version, previewCommitted (from closure-preview), confirm: true, reasonCategory, reason 3–500 }. Nobody new joins and nobody rejoins (eligibility enrolment_closed); every existing card keeps earning until the agreed end date; nothing is released early; open revisions are withdrawn; the end date and inventory can no longer change (D-R108); it cannot be reopened. 422 confirmation_required | validation_failed; 409 version_conflict | preview_stale | enrolment_closed | invalid_transition (scheduled: cancel instead) | campaign_ended. → { campaign, closure: { cards, effects } }.',
  ({ actor, gymId, campaignId, body }) => svc.closeEnrolment({ actor, gymId, campaignId, body }), 200,
  { version: 7, previewCommitted: 12, confirm: true, reasonCategory: 'reward_supply_ending', reason: 'Towel supplier stops in January' });

export const ownerLoyaltyCampaignDiscard = route('post', `${ONE}/discard`, 'discard',
  'Discard the open draft (D-R93). Body { version }. A new campaign\'s draft cancels it (endReason discarded); a revision draft is withdrawn and the running campaign is unchanged. Owners: any draft. Managers: only an original draft they created that was never submitted (403 owner_required with rule revision | not_creator | submission_history). The discarded terms are kept and audited. → { campaign }. 409 no_draft | version_conflict.',
  ({ actor, gymId, campaignId, body }) => svc.discard({ actor, gymId, campaignId, body }));

export const ownerLoyaltyCampaignHistory = route('get', `${ONE}/history`, 'history',
  'What happened to this campaign and its terms, oldest first → { history: [{ at, entityType (campaign | terms | interruption), termsId, from, to, actor: { kind: gym_user | fitflex_team | fitflex_system, name }, reason, data }] }. Gym staff by display name; FitFlex decisions as "FitFlex Team"; automation as "FitFlex System". No raw actor ids, request ids, member events or internal notes (D-R96).',
  ({ actor, gymId, campaignId }) => svc.history({ actor, gymId, campaignId }));

export const ownerLoyaltyCampaignInventoryView = route('get', `${ONE}/inventory`, 'inventoryView',
  'Inventory breakdown → { inventory: { total, committed, available, reservedProgressing, issuedOutstanding, underReview, redeemed, released, expired, voided, utilisation, enrolmentAttempts, capacityRejected, zeroStampEnrolments, averageDaysToFirstStamp, inactiveEnrolments, … } }.',
  ({ actor, gymId, campaignId }) => svc.inventory({ actor, gymId, campaignId }));

// ── M7-1C reads (G1, G5, G6, G12, D-R103). None writes anything. ────────────
const GYM = '/owner/loyalty/gyms/:gymId';

export const ownerLoyaltyCampaignOverview = route('get', `${GYM}/campaign-overview`, 'overview',
  'G1: every campaign of the gym in one answer → { overview: { gymId, asOf, totals: { campaigns, live, needsAttention, activeMembers, committed, available }, campaigns: [{ id, status, displayStatus, name, rewardName, objective, startsAt, endsAt, holdBy, holdKind, holdReasonCategory, version, termsVersion, openChange, activeMembers, inventory, inventoryWarning (low | critical | full | null, D-R95), attention: [draft_not_submitted | revision_not_submitted | changes_requested | awaiting_fitflex | paused_by_gym | held_by_fitflex | inventory_low | inventory_critical | inventory_full | closing] }] } }. Cancelled/completed campaigns older than 90 days are left out.',
  ({ actor, gymId }) => svc.overview({ actor, gymId }));

export const ownerLoyaltyCampaignSettings = route('get', `${GYM}/campaign-settings`, 'settings',
  'G6: what this gym may set and what you may do → { settings: { gymId, enablement, availableCategories, features, limits, passDefaults, passWindows, welcomeMax, objectives, pauseReasonCategories, qualifyingSources, rewardTypes, fixed, you: { role, permissions: { manage, redeem } (D-R119), capabilities } } }. Read-only.',
  ({ actor, gymId }) => svc.settings({ actor, gymId }));

export const ownerLoyaltyCampaignCancelPreview = route('get', `${ONE}/cancel-preview`, 'cancelPreview',
  'G5: what cancelling now would do under the current rules (M7-1E) → { preview: { version, committed, asOf, freshUntil, canCancel, outcome: cancelled_now | closing | use_close_enrolment (M7-1E: running with commitments) | not_allowed, alternative, effects: [codes], inventory, outstandingRewards, estimatedOutstandingCostTzs (partner estimate) } }. Send { version, previewCommitted } with cancel: 409 version_conflict / preview_stale if either moved.',
  ({ actor, gymId, campaignId }) => svc.cancelPreview({ actor, gymId, campaignId }));

export const ownerLoyaltyCampaignMemberPreview = route('post', `${ONE}/member-preview`, 'memberPreview',
  'G12 / D-R89 / D-R102: the member view of the open (or { terms: "current" }) terms and what member situations would get, judged by the same join and visit-counting rules members get. Body { scenarios?: [{ id, memberships: [{ type, status }], visits: [{ daysAgo, subscriptionType?, source? }], previouslyEnrolled?, openEnrolment? }] (≤20) }; without scenarios the D-R102 worked examples are used → { preview: { member, routes, rules, scenarios: [{ id, reason, eligible, route, passVisitsCounted, passVisitsRequired, welcomeCreditsUpTo }] } }. Never enrols, reserves, rewards or changes anything; no partner cost or inventory figure.',
  ({ actor, gymId, campaignId, body }) => svc.memberPreview({ actor, gymId, campaignId, body }), 200);

export const ownerLoyaltyCampaignInventoryPreview = route('get', `${ONE}/inventory-preview`, 'inventoryPreview',
    'D-R103: the cost picture of an inventory increase, before making it. ?inventoryTotal=N → { preview: { existingInventory, additional, revisedInventory, estimatedCostPerRewardTzs, existingMaxCostTzs, incrementalMaxCostTzs, revisedMaxCostTzs, basis, allowed, refusal (not_an_increase | pass_exposure_review_required | owner_required | null) } }. Informational: the partner\'s own estimate, never a FitFlex charge.',
    ({ actor, gymId, campaignId, query }) => svc.inventoryPreview({ actor, gymId, campaignId, query }));

// ── M7-1D handover and notices (D-R94, D-R95, D-R99, D-R100). Records only: nothing is pushed, texted, e-mailed or sent
// on WhatsApp (delivery is M9). Visibility is re-checked against the reader's CURRENT role on every read.

export const ownerLoyaltyCampaignHandoverPrepare = route('post', `${ONE}/handover`, 'prepareHandover',
  'D-R99 (manager): mark the open draft — a new campaign or a revision — "Ready for owner". Body { version, note? ≤500 }. The terms must pass validation (409 validation_blocked with fields). Same unchanged terms again → the same handover (duplicate: true); changed terms replace it. The owner gets an action item. Owners submit directly (403 role_not_allowed here). → { handover: { id, status, termsVersion }, duplicate }.',
  ({ actor, gymId, campaignId, body }) => svc.prepareHandover({ actor, gymId, campaignId, body }), 201);

export const ownerLoyaltyCampaignHandover = route('get', `${ONE}/handover`, 'handover',
  'D-R99: the current "Ready for owner" handover, whether the terms changed since (changedSince), and its history → { handover: { current: { id, termsVersion, revision, status, note, preparedBy {kind,name}, preparedByYou, preparedAt, changedSince } | null, history: [...] } }. A ready handover closes as submitted (owner submits), stale (terms edited), returned (owner) or withdrawn (discarded or cancelled).',
  ({ actor, gymId, campaignId }) => svc.handover({ actor, gymId, campaignId }));

export const ownerLoyaltyCampaignHandoverReturn = route('post', `${ONE}/handover/return`, 'returnHandover',
  'D-R99 (owner): return the prepared terms to the manager who sent them. Body { handoverId, reason 3–500 }. 409 no_handover / handover_stale (another handover is current); 403 owner_required. The manager gets an action item. → { handover: { id, status: "returned", termsVersion } }.',
  ({ actor, gymId, campaignId, body }) => svc.returnHandover({ actor, gymId, campaignId, body }));

export const ownerLoyaltyCampaignNotices = route('get', `${GYM}/campaign-notices`, 'notices',
  'D-R100: the campaign notices you may see now (owner: owner + gym notices; manager: gym notices and their own), newest first. ?state=unread|action&campaignId=&limit≤100 → { notices: { unread, openActions, items: [{ id, campaignId, kind (handover_ready | handover_returned | manager_pause | inventory_low | inventory_critical | inventory_full), createdAt, by {kind,name}, read, readAt, actionRequired, resolved, resolvedAt, resolution, resolvedBy, acknowledgeable, data }] } }. Read state is yours alone.',
  ({ actor, gymId, query }) => svc.notices({ actor, gymId, query }));

export const ownerLoyaltyCampaignNoticeRead = route('post', `${GYM}/campaign-notices/:noticeId/read`, 'readNotice',
  'D-R100: mark a notice read for you only (idempotent). Reading never resolves an action item. 404 notice_not_found if you may not see it. → { ok }.',
  ({ actor, gymId, noticeId }) => svc.readNotice({ actor, gymId, noticeId }));

export const ownerLoyaltyCampaignNoticeResolve = route('post', `${GYM}/campaign-notices/:noticeId/resolve`, 'resolveNotice',
  'D-R100: acknowledge an action item that is settled by hand (manager pause, inventory full, returned handover). Body { resolution: "acknowledged" }. Others resolve themselves (submit, edit, resume, inventory increase): 409 not_acknowledgeable. Repeat → duplicate: true. → { ok, duplicate, resolution }.',
  ({ actor, gymId, noticeId, body }) => svc.resolveNotice({ actor, gymId, noticeId, body }));
