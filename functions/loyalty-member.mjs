// FitFlex Rewards (internal name Loyalty) · M3 — member campaign discovery, joining, withdrawal and stamp cards
// (docs/loyalty-m3-enrolment-stamps.md §3–§4). Backend only; the app screens are M5.
//
// Dormant unless LOYALTY and LOYALTY_ENROLMENT are both set: every route answers 404 feature_disabled before sign-in.
// Members only, and only their own participation (another member's card answers 404 card_not_found). No partner cost,
// no inventory figures, no other member's data. Answers carry codes; the app owns the English and Swahili copy.
import '../src/bootstrap/init.mjs';
import { requireAuth } from '../src/auth/jwt.mjs';
import { loyaltyEnrolmentService as svc, loyaltyVisitService as visits } from '../src/bootstrap/services.mjs';
import { requireLoyalty, requireLoyaltyEnrolment } from '../src/shared/feature-flags.mjs';
import { chain, routeGuard } from '../src/shared/route-guard.mjs';
import { createVendorLimiter, limitOrNull } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
const FLAG = '404 feature_disabled unless LOYALTY and LOYALTY_ENROLMENT are on.';
// One composed function per route (never a literal array: the BFast runtime of 2026-12-10 500s on array guards).
const guard = method => routeGuard(method, chain(requireLoyalty, requireLoyaltyEnrolment, requireAuth('member')));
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
// D-R27: joining and leaving share one allowance per member, so a join/leave loop is slowed down too.
const loyaltyParticipationLimiter = createVendorLimiter({ perMinute: 10 });

const route = (method, path, description, call, okStatus = 200, requestSample) => ({
  created, method, path, description: `Member: ${description} ${FLAG}`, ...(requestSample ? { requestSample } : {}),
  onGuard: guard(method),
  onRequest: async (req, res) => {
    if (method === 'post' && limitOrNull(loyaltyParticipationLimiter, req.user.sub, res)) return undefined;
    try {
      const actor = { id: req.user.sub, role: 'member', requestId: requestIdOf(req) };
      return send(res, await call({ actor, userId: actor.id, params: req.params, body: req.body || {}, query: req.query || {} }), okStatus);
    } catch (err) {
      console.error('[loyalty-member] failed:', err?.message);
      return res.status(503).json({ error: 'loyalty_unavailable' });
    }
  },
});
const ELIGIBILITY = 'eligibility is one of visits_required (not enough recent FitFlex Pass visits here: terms.passVisitsRequired within terms.passWindowDays), programme_unavailable, gym_unavailable, campaign_unavailable, campaign_expired, campaign_paused, administrative_restriction, membership_required, membership_expired, category_excluded, already_enrolled, already_rewarded, campaign_full, eligible.';

export const memberLoyaltyCampaigns = route('get', '/me/loyalty/campaigns',
  `running campaigns at the gyms where I have a gym membership (or ?gymId=) → { campaigns: [{ id, gymId, gymName, status, startsAt, endsAt, full, terms, consentVersion, eligibility }] }. ${ELIGIBILITY}`,
  ({ userId, query }) => svc.discover({ userId, gymId: query.gymId || null }));

export const memberLoyaltyCampaign = route('get', '/me/loyalty/campaigns/:campaignId',
  'one campaign: reward, conditions and the terms I would join under, my eligibility, and my cards for it → { campaign, cards }. 404 campaign_not_found.',
  ({ userId, params }) => svc.detail({ userId, campaignId: params.campaignId }));

export const memberLoyaltyEligibility = route('get', '/me/loyalty/campaigns/:campaignId/eligibility',
  `may I join now? → { campaignId, eligibility, eligible, termsId, consentVersion }. ${ELIGIBILITY}`,
  ({ userId, params }) => svc.eligibility({ userId, campaignId: params.campaignId }));

export const memberLoyaltyEnrol = route('post', '/me/loyalty/campaigns/:campaignId/enrol',
  'join. Body { termsId (the terms I was shown), acceptTerms: true, consentVersion, idempotencyKey (8–100 chars) } → 201 { enrolment } (200 + idempotent: true for a repeat). Reserves one reward. 409 <eligibility reason> | terms_changed (+ termsId, termsVersion: show the new terms and ask again) | idempotency_key_reused; 422 validation_failed.',
  ({ actor, params, body }) => svc.enrol({ actor, campaignId: params.campaignId, body }), 201,
  { termsId: 'lct_…', acceptTerms: true, consentVersion: 'loyalty-consent-draft-1', idempotencyKey: 'join-2027-03-20-abcdef' });

export const memberLoyaltyWithdrawalPreview = route('get', '/me/loyalty/campaigns/:campaignId/withdrawal',
  'what leaving would do, to show before I confirm → { enrolmentId, effect: { allowed, stampsKept, stampsRequired, progressResumes: false, reservationReleased, rejoining, rejoinStartsAt } } or effect { allowed: false, code: card_completed }. 404 not_enrolled.',
  ({ userId, params }) => svc.withdrawalPreview({ userId, campaignId: params.campaignId }));

export const memberLoyaltyWithdraw = route('post', '/me/loyalty/campaigns/:campaignId/withdraw',
  'leave. Body { acknowledged: true, enrolmentId? } → { enrolment, effect }. My stamps stay in my history but do not carry over if I rejoin (rejoining needs space and fresh acceptance). 409 card_completed (a completed card keeps its reward) | not_enrolled.',
  ({ actor, params, body }) => svc.withdraw({ actor, campaignId: params.campaignId, body }), 200, { acknowledged: true });

export const memberLoyaltyCards = route('get', '/me/loyalty/cards',
  'my stamp cards: active ones and completed ones waiting for their reward (?all=true: every participation, past included) → { cards: [{ enrolmentId, campaignId, name, rewardName, status, periodNo, stamps, stampsRequired, remaining, lastQualifyingVisitAt, completed, reward, gymName, reward and terms details }] }.',
  ({ userId, query }) => svc.myCards({ userId, all: query.all === 'true', cursor: query.cursor || null, limit: query.limit }));

export const memberLoyaltyCardStamps = route('get', '/me/loyalty/cards/:enrolmentId/stamps',
  'the stamp history of one of my cards → { enrolmentId, stamps: [{ type: earn|reverse|restore|adjust, delta, businessDate, visitAt, reason, recordedAt }] }. 404 card_not_found.',
  ({ userId, params }) => svc.stampHistory({ userId, enrolmentId: params.enrolmentId }));

// ── M5 support: what my visits did, and asking FitFlex to check one ─────────

export const memberLoyaltyVisits = route('get', '/me/loyalty/visits',
  'my check-ins of the last 90 days at gyms where I have a stamp card (?gymId=, ?limit= ≤50), newest first → { visits: [{ checkinId, gymId, gymName, visitAt, businessDate, status: stamped|reversed|under_review|pending|not_counted, reason, reference, canReport, reportableFrom, request: { reference, status: open|answered, outcome: stamp_added|claim_upheld|no_stamp|closed, requestedAt, answeredAt } | null }], next } (?cursor=). reason (not_counted, reversed): day_already_counted, card_complete, not_joined_at_visit, campaign_not_running, programme_not_running, visit_type, visit_not_valid, not_eligible.',
  ({ userId, query }) => visits.visits({ userId, gymId: query.gymId || null, limit: query.limit, cursor: query.cursor || null }));

export const memberLoyaltyVisit = route('get', '/me/loyalty/visits/:checkinId',
  'one of my check-ins → { visit, card, invitation } (invitation: { campaignId, gymName, rewardName } when I am not taking part there but could join now; never joins for me) (card: the stamp card it belongs to, or null). Use it after a check-in: pending means the visit is recorded and its stamp is still being processed. 404 visit_not_found.',
  ({ userId, params }) => visits.visit({ userId, checkinId: params.checkinId }));

export const memberLoyaltyVisitReport = route('post', '/me/loyalty/visits/:checkinId/report',
  'ask FitFlex to check a visit whose stamp is missing. No body → 201 { reference, status: under_review } (200 + idempotent for a repeat). Never creates a stamp or a check-in. 409 already_stamped | visit_not_eligible (+ reason) | visit_still_processing (the visit is under an hour old); 404 visit_not_found.',
  ({ actor, params }) => visits.report({ actor, checkinId: params.checkinId }), 201);
