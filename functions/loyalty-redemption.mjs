// FitFlex Rewards (internal name Loyalty) · M6a — member reward codes, partner validation/confirmation and FitFlex admin
// operations (docs/loyalty-m6a-issuance-redemption.md §4).
//
// Dormant. Member code creation and partner routes need LOYALTY + LOYALTY_REDEEM; the member's read-only reward history
// needs LOYALTY only (A4: it stays visible during a redemption interruption); the issuance run needs LOYALTY_ISSUANCE;
// otherwise 404 feature_disabled before sign-in. Members act on their own rewards only (another member's reward answers 404).
// Partner routes: the gym's owner, or staff with `loyalty_redeem` at that gym (`loyalty_manage` alone is not enough).
// Admin routes: ACL `loyalty`. Answers carry codes; the app and portal own the English and Swahili copy.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { requireGymAccess } from '../src/auth/org-authz.mjs';
import { loyaltyRedemptionService as svc } from '../src/bootstrap/services.mjs';
import { requireLoyalty, requireLoyaltyRedeem, loyaltyIssuanceOn } from '../src/shared/feature-flags.mjs';
import { STAFF_SCOPE_REDEEM } from '../src/shared/loyalty-rules.mjs';
import { chain, routeGuard } from '../src/shared/route-guard.mjs';
import { createVendorLimiter, limitOrNull } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
// One composed function per route (never a literal array: the BFast runtime of 2026-12-10 500s on array guards).
const memberGuard = method => routeGuard(method, chain(requireLoyalty, requireLoyaltyRedeem, requireAuth('member')));
const memberReadGuard = method => routeGuard(method, chain(requireLoyalty, requireAuth('member')));
const partnerGuard = (method, label) => routeGuard(method, chain(requireLoyalty, requireLoyaltyRedeem, requireAuth('gym_operator', 'gym_staff'),
  requireGymAccess(STAFF_SCOPE_REDEEM, label)));
// M6d: the gym's read-only redemption history stays available while LOYALTY_REDEEM is off (like the member's, A4).
const partnerReadGuard = (method, label) => routeGuard(method, chain(requireLoyalty, requireAuth('gym_operator', 'gym_staff'), requireGymAccess(STAFF_SCOPE_REDEEM, label)));
const adminGuard = method => routeGuard(method, chain(requireLoyalty, requireAuth('admin'), requireAcl('loyalty')));
function requireLoyaltyIssuance(_req, res, next) {
  if (!loyaltyIssuanceOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}
const issuanceGuard = method => routeGuard(method, chain(requireLoyalty, requireLoyaltyIssuance, requireAuth('admin'), requireAcl('loyalty')));

const requestIdOf = req => {
  const h = req.headers?.['x-request-id'];
  return typeof h === 'string' && /^[\w.:-]{1,100}$/.test(h) ? h : null;
};
function send(res, out, okStatus = 200) {
  if (out?.error) {
    const { error, status, ...rest } = out;
    return res.status(status).json({ error, ...rest });
  }
  return res.status(out?.idempotent ? 200 : okStatus).json(out);
}
// New codes and counter checks are slowed per person on top of the database limits.
const codeLimiter = createVendorLimiter({ perMinute: 10 });
const counterLimiter = createVendorLimiter({ perMinute: 30 });

const handle = (tag, limiter, call, okStatus = 200) => async (req, res) => {
  if (limiter && limitOrNull(limiter, req.user.sub, res)) return undefined;
  try {
    return send(res, await call(req), okStatus);
  } catch (err) {
    console.error(`[loyalty-redemption] ${tag} failed:`, err?.message);
    return res.status(503).json({ error: 'loyalty_unavailable' });
  }
};
const member = req => ({ id: req.user.sub, role: 'member', requestId: requestIdOf(req) });
const partner = req => ({ id: req.user.sub, requestId: requestIdOf(req) });
const admin = req => ({ id: req.user?.sub, role: 'admin', requestId: requestIdOf(req) });
const MEMBER = '404 feature_disabled unless LOYALTY and LOYALTY_REDEEM are on.';
const PARTNER = 'Gym owner, or staff with `loyalty_redeem` at this gym (403 otherwise). 404 feature_disabled unless LOYALTY and LOYALTY_REDEEM are on.';
const P = '/owner/loyalty/gyms/:gymId/redemptions';

export const memberLoyaltyRewards = {
  created, method: 'get', path: '/me/loyalty/rewards',
  description: 'Member: my issued, redeemed, expired and voided rewards with state (issued | being_checked | paused | expired …), protected expiry, FFR references and redemption { available, unavailableReason: redemption_temporarily_unavailable | redemption_paused | reward_held } (newest first). Read-only; stays available while LOYALTY_REDEEM is off. 404 feature_disabled unless LOYALTY is on.',
  onGuard: memberReadGuard('get'), onRequest: handle('rewards', null, req => svc.myRewards({ actor: member(req) })),
};
export const memberLoyaltyReward = {
  created, method: 'get', path: '/me/loyalty/rewards/:rewardId',
  description: 'Member: one of my rewards (same shape as the list). 404 reward_not_found. Read-only; stays available while LOYALTY_REDEEM is off. 404 feature_disabled unless LOYALTY is on.',
  onGuard: memberReadGuard('get'), onRequest: handle('reward', null, req => svc.myReward({ actor: member(req), rewardId: req.params.rewardId })),
};
export const memberLoyaltyRewardCode = {
  created, method: 'post', path: '/me/loyalty/rewards/:rewardId/code',
  description: `Member: make a new reward code (QR token + 6-digit code, 5 minutes by default). The previous code stops working at once. Plain values are returned only here. → { credential: { id, token, code, expiresAt, ttlSeconds } }. 409 already_redeemed | reward_held | reward_expired | redemption_paused | reward_not_available, 429 rate_limited, 503 redemption_not_configured. ${MEMBER}`,
  onGuard: memberGuard('post'), onRequest: handle('code', codeLimiter, req => svc.createCredential({ actor: member(req), rewardId: req.params.rewardId }), 201),
};

export const ownerLoyaltyRedemptionValidate = {
  created, method: 'post', path: `${P}/validate`, requestSample: { code: '123456' },
  description: `Partner: check a member's reward code (body { token } from the QR, or { code } typed). Consumes nothing. → { validation: { id, expiresAt, reward: { name, description, imageUrl, validUntil, issuingGym, status }, member: { displayName (first name + initial) } } }. 422 invalid_code | not_a_reward_code, 409 code_expired | code_locked | already_redeemed | reward_held | redemption_paused | reward_expired, 429 rate_limited. ${PARTNER}`,
  onGuard: partnerGuard('post', `POST ${P}/validate`),
  onRequest: handle('validate', counterLimiter, req => svc.validate({ actor: partner(req), gymId: req.params.gymId, body: req.body || {} })),
};
export const ownerLoyaltyRedemptionConfirm = {
  created, method: 'post', path: `${P}/confirm`, requestSample: { validationId: 'lrv_…', idempotencyKey: 'device-uuid-1' },
  description: `Partner: give the reward after "Give reward" (body { validationId, idempotencyKey }). One transaction re-checks the person, permission, gym, code, holds and state. → 201 { redemption: { reference: "FFR-XXXXXX", confirmedAt, … } }; a retry with the same key or validation → 200 the same answer with idempotent: true. 409 already_redeemed | code_expired | validation_expired | reward_held | redemption_paused | reward_expired, 403 not_allowed. ${PARTNER}`,
  onGuard: partnerGuard('post', `POST ${P}/confirm`),
  onRequest: handle('confirm', counterLimiter, req => svc.confirm({ actor: partner(req), gymId: req.params.gymId, body: req.body || {} }), 201),
};
export const ownerLoyaltyValidationCancel = {
  created, method: 'post', path: `${P}/validations/:validationId/cancel`,
  description: `Partner (M6d, D-R62): cancel a validation without giving the reward. Nothing is consumed; the member's code keeps working until its own end; the validation can no longer be confirmed. Safe to retry (200 the same answer with idempotent: true). → { validation: { id, endedAt, endReason: cancelled } }. 404 validation_not_found, 409 already_redeemed, 403 not_allowed. ${PARTNER}`,
  onGuard: partnerGuard('post', `POST ${P}/validations/:validationId/cancel`),
  onRequest: handle('cancel', counterLimiter, req => svc.cancelValidation({ actor: partner(req), gymId: req.params.gymId, validationId: req.params.validationId })),
};
export const ownerLoyaltyValidationUnavailable = {
  created, method: 'post', path: `${P}/validations/:validationId/unavailable`, requestSample: { reason: 'out_of_stock', note: 'Smoothie machine broken' },
  description: `Partner (M6d, D-R62): the reward is not physically available. Ends the validation and records one fulfilment exception (reason out_of_stock | item_damaged | service_unavailable | staff_unavailable | other; note ≤ 500, required for other). The reward stays issued and valid, the code is not consumed, inventory is untouched; nothing is compensated or replaced. One record per validation, and a repeat for the same reward at this gym within 24 h returns the first (idempotent: true, alreadyReported: true). → 201 { exception: { id, reason, at }, validation: { id, endedAt, endReason: reward_unavailable } }. 422 validation_failed, 404 validation_not_found, 409 already_redeemed | validation_ended, 403 not_allowed. ${PARTNER}`,
  onGuard: partnerGuard('post', `POST ${P}/validations/:validationId/unavailable`),
  onRequest: handle('unavailable', counterLimiter, req => svc.reportUnavailable({ actor: partner(req), gymId: req.params.gymId, validationId: req.params.validationId, body: req.body || {} }), 201),
};
export const ownerLoyaltyRedemptions = {
  created, method: 'get', path: P,
  description: `Partner: rewards given at this gym (newest first; ?limit ≤ 100, ?status effective | corrected, ?before = the previous page's nextBefore; D-R72: ?reference = one exact FFR-XXXXXX, ?from / ?to = EAT days YYYY-MM-DD, both inclusive, at most 366 days; filters combine and search the whole history, 422 validation_failed { fields } otherwise): reference, time, reward, member first name + initial, who gave it, status, correction window. → { redemptions, nextBefore }. Read-only: stays available while LOYALTY_REDEEM is off (404 feature_disabled unless LOYALTY is on). Gym owner, or staff with \`loyalty_redeem\` at this gym (403 otherwise).`,
  onGuard: partnerReadGuard('get', `GET ${P}`),
  onRequest: handle('recent', null, req => svc.recent({ actor: partner(req), gymId: req.params.gymId, query: req.query || {} })),
};

// D-R75: a read-only enquiry, kept apart from confirm so asking "what happened?" can never give a reward.
const statusLimiter = createVendorLimiter({ perMinute: 30 });
export const ownerLoyaltyConfirmationStatus = {
  created, method: 'get', path: `${P}/validations/:validationId/status`,
  description: `Partner (D-R75): what happened to a confirmation, without changing anything (no redemption, no attempt record, no state change; safe to repeat). → { outcome: confirmed (+ redemption, same shape as confirm) | processing | not_recorded | validation_expired | refused (+ reason already_redeemed | validation_ended | code_expired | reward_held | redemption_paused | reward_expired | …), checkedAt, validation? }. Only the person who checked the code, or the gym owner (404 validation_not_found for anyone else or another gym's id). 403 not_allowed once the permission is gone. Read-only: stays available while LOYALTY_REDEEM is off (404 feature_disabled unless LOYALTY is on).`,
  onGuard: partnerReadGuard('get', `GET ${P}/validations/:validationId/status`),
  onRequest: handle('status', statusLimiter, req => svc.confirmationStatus({ actor: partner(req), gymId: req.params.gymId, validationId: req.params.validationId })),
};

export const adminLoyaltyIssueRun = {
  created, method: 'post', path: '/admin/loyalty/rewards/issue-run',
  description: 'Admin (`loyalty`): issue every completed card waiting for its reward (also cards completed before M6). Idempotent. → { runId, issued, held, skipped }. 404 feature_disabled unless LOYALTY and LOYALTY_ISSUANCE are on.',
  onGuard: issuanceGuard('post'), onRequest: handle('issue-run', null, req => svc.issuePending({ actor: admin(req) })),
};
export const adminLoyaltyExpiryRun = {
  created, method: 'post', path: '/admin/loyalty/rewards/expiry-run',
  description: 'Admin (`loyalty`): extend protected expiries and expire rewards whose validity truly ended (never while a hold or interruption is open). → { runId, extended, expired, protected }. 404 feature_disabled unless LOYALTY is on.',
  onGuard: adminGuard('post'), onRequest: handle('expiry-run', null, req => svc.runExpiry({ actor: admin(req) })),
};
export const adminLoyaltyRedemptions = {
  created, method: 'get', path: '/admin/loyalty/redemptions',
  description: 'Admin (`loyalty`): redemptions, newest first (?gymId, ?status effective|corrected, ?limit ≤ 500). 404 feature_disabled unless LOYALTY is on.',
  onGuard: adminGuard('get'), onRequest: handle('admin-list', null, req => svc.adminList({ query: req.query || {} })),
};
export const adminLoyaltyRewardHistory = {
  created, method: 'get', path: '/admin/loyalty/rewards/:rewardId/redemption-history',
  description: 'Admin (`loyalty`): the evidence for one reward: credentials (no secrets), validations, redemptions, corrections, expiry adjustments, attempts, events and current protection. 404 reward_not_found. 404 feature_disabled unless LOYALTY is on.',
  onGuard: adminGuard('get'), onRequest: handle('admin-history', null, req => svc.adminHistory({ rewardId: req.params.rewardId })),
};

// A2: FitFlex records an intentional redemption interruption directly, including one that already happened.
export const adminLoyaltyRedemptionInterruptions = {
  created, method: 'get', path: '/admin/loyalty/redemption-interruptions',
  description: 'Admin (`loyalty`): redemption interruptions, newest first (?open=true, ?gymId, ?limit ≤ 500): switch-off periods, campaign holds, gym restrictions and records made here. 404 feature_disabled unless LOYALTY is on.',
  onGuard: adminGuard('get'), onRequest: handle('interruptions', null, req => svc.listInterruptions({ query: req.query || {} })),
};
export const adminLoyaltyRedemptionInterruptionRecord = {
  created, method: 'post', path: '/admin/loyalty/redemption-interruptions',
  requestSample: { scope: 'global', startedAt: '2027-01-04T06:00:00Z', endedAt: '2027-01-07T06:00:00Z', reason: 'Redemption switched off for maintenance' },
  description: 'Admin (`loyalty`): record an intentional redemption interruption (scope global | gym + gymId | campaign + campaignId), backdated if it already happened (endedAt optional = still open). Rewards still issued keep their validity (D-R50, ≥ 7 days after it ends); a reward already expired is not brought back. 422 validation_failed, 404 gym_not_found | campaign_not_found, 409 interruption_already_open. 404 feature_disabled unless LOYALTY is on.',
  onGuard: adminGuard('post'), onRequest: handle('interruption-record', null, req => svc.recordInterruption({ actor: admin(req), body: req.body || {} }), 201),
};
export const adminLoyaltyRedemptionInterruptionClose = {
  created, method: 'post', path: '/admin/loyalty/redemption-interruptions/:interruptionId/close', requestSample: { reason: 'Maintenance finished' },
  description: 'Admin (`loyalty`): close an interruption recorded here (body { reason, endedAt? }). 404 interruption_not_found, 409 interruption_closed. 404 feature_disabled unless LOYALTY is on.',
  onGuard: adminGuard('post'), onRequest: handle('interruption-close', null, req => svc.closeInterruption({ actor: admin(req), interruptionId: req.params.interruptionId, body: req.body || {} })),
};

// D-R68/D-R69 (M6d closure): fulfilment incidents and monitoring signals for FitFlex operations. Read and resolve only;
// nothing here penalises a gym or stops a campaign, and dashboards are M8.
export const adminLoyaltyFulfilmentIncidents = {
  created, method: 'get', path: '/admin/loyalty/fulfilment/incidents',
  description: 'Admin (`loyalty`): reward-unavailable incidents, newest first (?gymId, ?campaignId, ?rewardId, ?status open|resolved|duplicate, ?limit ≤ 200). Duplicates (same reward and gym within 24 h) are listed with duplicateOf. 404 feature_disabled unless LOYALTY is on.',
  onGuard: adminGuard('get'), onRequest: handle('fulfilment-incidents', null, req => svc.adminIncidents({ query: req.query || {} })),
};
export const adminLoyaltyFulfilmentIncidentResolve = {
  created, method: 'post', path: '/admin/loyalty/fulfilment/incidents/:incidentId/resolve', requestSample: { resolution: 'admin_resolved', note: 'Gym restocked; member told' },
  description: 'Admin (`loyalty`): resolve an open incident (resolution admin_resolved | admin_dismissed, note 3–500). Append-only; repeating returns the first resolution. Incidents are also resolved automatically when the reward is later given. 404 not_found, 409 duplicate_incident, 422 validation_failed.',
  onGuard: adminGuard('post'), onRequest: handle('fulfilment-resolve', null, req => svc.resolveIncident({ actor: admin(req), incidentId: req.params.incidentId, body: req.body || {} })),
};
export const adminLoyaltyFulfilmentSignals = {
  created, method: 'get', path: '/admin/loyalty/fulfilment/signals',
  description: 'Admin (`loyalty`): monitoring signals (?status open|closed, ?kind, ?gymId): gym_operations_review, reward_investigation (high), gym_performance_review, campaign_unavailability, extension_limit (high). High priority first.',
  onGuard: adminGuard('get'), onRequest: handle('fulfilment-signals', null, req => svc.adminSignals({ query: req.query || {} })),
};
export const adminLoyaltyFulfilmentSignalClose = {
  created, method: 'post', path: '/admin/loyalty/fulfilment/signals/:signalId/close', requestSample: { note: 'Reviewed with the gym' },
  description: 'Admin (`loyalty`): close a signal after review (note 3–500). Closing an extension_limit review ends its protection period and gives the time back (≥ 7 days). 404 not_found, 422 validation_failed.',
  onGuard: adminGuard('post'), onRequest: handle('fulfilment-signal-close', null, req => svc.closeSignal({ actor: admin(req), signalId: req.params.signalId, body: req.body || {} })),
};
export const adminLoyaltyFulfilmentIndicators = {
  created, method: 'get', path: '/admin/loyalty/fulfilment/indicators',
  description: 'Admin (`loyalty`): fulfilment indicators for ?gymId (distinct incidents 7 d / 30 d, open incidents, by reason) and/or ?campaignId (incidents, confirmations, qualifying attempts, rate %), plus the active thresholds.',
  onGuard: adminGuard('get'), onRequest: handle('fulfilment-indicators', null, req => svc.indicators({ query: req.query || {} })),
};
export const memberLoyaltyRewardUnavailableReport = {
  created, method: 'post', path: '/me/loyalty/rewards/:rewardId/fulfilment-report', requestSample: { note: 'Asked again today, still not available' },
  description: 'Member: tell FitFlex a reward the gym could not hand over is still not sorted (D-R67/D-R68). One report per open incident (repeat → alreadyReported); raises a high-priority reward investigation. Optional note ≤ 500. Works while redemption is switched off. 404 reward_not_found, 409 no_open_incident, 422 validation_failed. 404 feature_disabled unless LOYALTY is on.',
  onGuard: memberReadGuard('post'), onRequest: handle('fulfilment-report', null, req => svc.memberReportUnavailable({ actor: member(req), rewardId: req.params.rewardId, body: req.body || {} })),
};
