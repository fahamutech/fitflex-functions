// FitFlex Rewards (internal name Loyalty) · M6b — redemption cases: partner correction requests, member disputes,
// FitFlex case management, decisions and appeals (docs/loyalty-m6b-redemption-cases.md §4).
//
// Dormant. Every route needs LOYALTY + LOYALTY_REDEMPTION_CORRECTIONS (not LOYALTY_REDEEM: a redemption interruption
// never stops reporting or deciding a past problem, A3); otherwise 404 feature_disabled before sign-in.
// Members: their own redemptions and cases only (another member's answers 404). Partners: the gym's owner, or staff with
// `loyalty_redeem` at that gym. FitFlex case work: ACL `loyalty` (or `loyalty_redemption_admin`); a DECISION also needs
// `loyalty_redemption_admin` on the person's record at that moment plus separation of duties (D-R54) — checked by the
// service from the database, never from the token alone, and not granted to super-admins automatically.
// Answers carry codes; the app and portal own the English and Swahili copy.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { requireGymAccess } from '../src/auth/org-authz.mjs';
import { loyaltyRedemptionCaseService as svc } from '../src/bootstrap/services.mjs';
import { requireLoyalty, requireLoyaltyRedemptionCorrections } from '../src/shared/feature-flags.mjs';
import { STAFF_SCOPE_REDEEM } from '../src/shared/loyalty-rules.mjs';
import { chain, routeGuard } from '../src/shared/route-guard.mjs';
import { createVendorLimiter, limitOrNull } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
// One composed function per route (never a literal array: the BFast runtime of 2026-12-10 500s on array guards).
const memberGuard = method => routeGuard(method, chain(requireLoyalty, requireLoyaltyRedemptionCorrections, requireAuth('member')));
const partnerGuard = (method, label) => routeGuard(method, chain(requireLoyalty, requireLoyaltyRedemptionCorrections, requireAuth('gym_operator', 'gym_staff'),
  requireGymAccess(STAFF_SCOPE_REDEEM, label)));
const adminGuard = method => routeGuard(method, chain(requireLoyalty, requireLoyaltyRedemptionCorrections, requireAuth('admin'), requireAcl('loyalty', 'loyalty_redemption_admin')));

const requestIdOf = req => {
  const h = req.headers?.['x-request-id'];
  return typeof h === 'string' && /^[\w.:-]{1,100}$/.test(h) ? h : null;
};
function send(res, out, okStatus = 200) {
  if (out?.error) {
    const { error, status, ...rest } = out;
    return res.status(status).json({ error, ...rest });
  }
  return res.status(out?.idempotent || out?.linked ? 200 : okStatus).json(out);
}
// New submissions are slowed per person on top of the database rules (one request/dispute/appeal per party and case).
const submitLimiter = createVendorLimiter({ perMinute: 10 });
const handle = (tag, limiter, call, okStatus = 200) => async (req, res) => {
  if (limiter && limitOrNull(limiter, req.user.sub, res)) return undefined;
  try {
    return send(res, await call(req), okStatus);
  } catch (err) {
    console.error(`[loyalty-cases] ${tag} failed:`, err?.message);
    return res.status(503).json({ error: 'loyalty_unavailable' });
  }
};
const member = req => ({ id: req.user.sub, role: 'member', requestId: requestIdOf(req) });
const person = req => ({ id: req.user.sub, requestId: requestIdOf(req) });
const MEMBER = '404 feature_disabled unless LOYALTY and LOYALTY_REDEMPTION_CORRECTIONS are on.';
const PARTNER = 'Gym owner, or staff with `loyalty_redeem` at this gym (403 otherwise). 404 feature_disabled unless LOYALTY and LOYALTY_REDEMPTION_CORRECTIONS are on.';
const ADMIN = 'Admin (`loyalty` or `loyalty_redemption_admin`). 404 feature_disabled unless LOYALTY and LOYALTY_REDEMPTION_CORRECTIONS are on.';
const SUBMIT = 'Body { reason, explanation (3–2000), evidenceRefs? (≤ 5 text references, no files or links), idempotencyKey }. The same key again → 200 the same answer with idempotent: true.';
const G = '/owner/loyalty/gyms/:gymId';
const A = '/admin/loyalty/redemption-cases';

// ── Partner (M6B.1) ──────────────────────────────────────────────────────────
export const ownerLoyaltyCorrectionRequest = {
  created, method: 'post', path: `${G}/redemptions/:reference/correction-request`,
  requestSample: { reason: 'confirmed_by_mistake', explanation: 'Pressed Give reward for the wrong member', idempotencyKey: 'device-uuid-1' },
  description: `Partner: ask FitFlex to correct a redemption of this gym (reason confirmed_by_mistake | wrong_member | reward_not_handed_over | duplicate_confirmation | technical_problem | other) inside the expedited window (15 minutes by default). Never reverses anything and never grants a reward; FitFlex decides. ${SUBMIT} → 201 { case } (200 + linked: true when it joins the member's open case). 409 correction_window_closed | duplicate_submission | already_corrected | already_decided, 404 redemption_not_found, 422 validation_failed. ${PARTNER}`,
  onGuard: partnerGuard('post', `POST ${G}/redemptions/:reference/correction-request`),
  onRequest: handle('partner-request', submitLimiter, req => svc.partnerRequest({ actor: person(req), gymId: req.params.gymId, reference: req.params.reference, body: req.body || {} }), 201),
};
export const ownerLoyaltyCases = {
  created, method: 'get', path: `${G}/redemption-cases`,
  description: `Partner: this gym's redemption cases it is part of (its requests, or where FitFlex asked it for information), newest first (?limit ≤ 100). Member shown as first name + initial; the member's own submissions and FitFlex's internal notes are never included. ${PARTNER}`,
  onGuard: partnerGuard('get', `GET ${G}/redemption-cases`),
  onRequest: handle('partner-cases', null, req => svc.partnerCases({ actor: person(req), gymId: req.params.gymId, query: req.query || {} })),
};
export const ownerLoyaltyCase = {
  created, method: 'get', path: `${G}/redemption-cases/:caseId`,
  description: `Partner: one case (status received | in_review | information_needed | resolved, outcome reward_restored | redemption_stands, appeal { allowed, deadline }). 404 case_not_found. ${PARTNER}`,
  onGuard: partnerGuard('get', `GET ${G}/redemption-cases/:caseId`),
  onRequest: handle('partner-case', null, req => svc.partnerCase({ actor: person(req), gymId: req.params.gymId, caseId: req.params.caseId })),
};
export const ownerLoyaltyCaseInformation = {
  created, method: 'post', path: `${G}/redemption-cases/:caseId/information`, requestSample: { explanation: 'Receipt book page 14', idempotencyKey: 'device-uuid-2' },
  description: `Partner: answer FitFlex's request for more information (body { explanation, evidenceRefs?, idempotencyKey }). 409 information_not_requested. ${PARTNER}`,
  onGuard: partnerGuard('post', `POST ${G}/redemption-cases/:caseId/information`),
  onRequest: handle('partner-info', submitLimiter, req => svc.partnerInformation({ actor: person(req), gymId: req.params.gymId, caseId: req.params.caseId, body: req.body || {} })),
};
export const ownerLoyaltyCaseAppeal = {
  created, method: 'post', path: `${G}/redemption-cases/:caseId/appeal`, requestSample: { explanation: 'New evidence: CCTV note at 10:42', idempotencyKey: 'device-uuid-3' },
  description: `Partner: appeal a rejected case once, within 7 days of the decision, with more justification or new evidence (explanation ≥ 10). Opens a linked appeal case decided by another reviewer. → 201 { case }. 409 appeal_exists | appeal_window_closed | appeal_not_allowed | case_open | already_corrected. ${PARTNER}`,
  onGuard: partnerGuard('post', `POST ${G}/redemption-cases/:caseId/appeal`),
  onRequest: handle('partner-appeal', submitLimiter, req => svc.partnerAppeal({ actor: person(req), gymId: req.params.gymId, caseId: req.params.caseId, body: req.body || {} }), 201),
};

// ── Member (M6B.2; app screens are M6c) ──────────────────────────────────────
export const memberLoyaltyDispute = {
  created, method: 'post', path: '/me/loyalty/redemptions/:reference/dispute',
  requestSample: { reason: 'reward_not_received', explanation: 'The gym confirmed but I did not get the towel', idempotencyKey: 'app-uuid-1' },
  description: `Member: report a problem with one of my redemptions (reason reward_not_received | incorrect_reward | partial_fulfilment | unrecognised_redemption | partner_refusal_after_confirmation | other_fulfilment_problem). Within 30 days it is a standard dispute; later it is escalated (never refused). Nothing is restored on submission. ${SUBMIT} → 201 { case } (200 + linked: true when it joins the gym's open case). 409 duplicate_submission | already_corrected | already_decided, 404 redemption_not_found (also for another member's), 422 validation_failed. ${MEMBER}`,
  onGuard: memberGuard('post'),
  onRequest: handle('dispute', submitLimiter, req => svc.memberDispute({ actor: member(req), reference: req.params.reference, body: req.body || {} }), 201),
};
export const memberLoyaltyCases = {
  created, method: 'get', path: '/me/loyalty/redemption-cases',
  description: `Member: my disputes and appeals (newest first): status received | in_review | information_needed | resolved, outcome reward_restored | redemption_stands, appeal { allowed, deadline, reason }. Never the gym's submissions or FitFlex's notes. ${MEMBER}`,
  onGuard: memberGuard('get'), onRequest: handle('my-cases', null, req => svc.myCases({ actor: member(req) })),
};
export const memberLoyaltyCase = {
  created, method: 'get', path: '/me/loyalty/redemption-cases/:caseId',
  description: `Member: one of my cases. 404 case_not_found (also for another member's). ${MEMBER}`,
  onGuard: memberGuard('get'), onRequest: handle('my-case', null, req => svc.myCase({ actor: member(req), caseId: req.params.caseId })),
};
export const memberLoyaltyCaseInformation = {
  created, method: 'post', path: '/me/loyalty/redemption-cases/:caseId/information', requestSample: { explanation: 'It was a Tuesday morning', idempotencyKey: 'app-uuid-2' },
  description: `Member: answer FitFlex's request for more information (body { explanation, evidenceRefs?, idempotencyKey }). 409 information_not_requested. ${MEMBER}`,
  onGuard: memberGuard('post'), onRequest: handle('my-info', submitLimiter, req => svc.memberInformation({ actor: member(req), caseId: req.params.caseId, body: req.body || {} })),
};
export const memberLoyaltyCaseAppeal = {
  created, method: 'post', path: '/me/loyalty/redemption-cases/:caseId/appeal', requestSample: { explanation: 'I have the receipt number now: 4471', idempotencyKey: 'app-uuid-3' },
  description: `Member: appeal a rejected dispute once, within 7 days of the decision, with more justification or new evidence (explanation ≥ 10). → 201 { case }. 409 appeal_exists | appeal_window_closed | appeal_not_allowed | case_open | already_corrected. ${MEMBER}`,
  onGuard: memberGuard('post'), onRequest: handle('my-appeal', submitLimiter, req => svc.memberAppeal({ actor: member(req), caseId: req.params.caseId, body: req.body || {} }), 201),
};

// ── FitFlex (M6B.3, M6B.4) ───────────────────────────────────────────────────
export const adminLoyaltyCases = {
  created, method: 'get', path: A,
  description: `FitFlex: the case queue (?status active|open|in_review|awaiting_information|escalated|resolved, ?kind standard|appeal, ?origin partner|member|fitflex, ?gymId, ?assigned me|none, ?overdue true|senior, ?late true, ?q FFR reference or case id, ?sort oldest|newest, ?page, ?limit ≤ 100). → { items, total, page, limit, counts, can: { decide } }. ${ADMIN}`,
  onGuard: adminGuard('get'), onRequest: handle('admin-cases', null, req => svc.adminList({ actor: person(req), query: req.query || {} })),
};
export const adminLoyaltyCaseOpen = {
  created, method: 'post', path: A,
  requestSample: { reference: 'FFR-7K3Q9D', source: 'member', reason: 'reward_not_received', explanation: 'Member phoned support', idempotencyKey: 'portal-uuid-1' },
  description: `FitFlex: log a case for a member or partner who contacted support (source member | partner), or on FitFlex's own finding (source fitflex). Outside the party's window it is marked exceptional and escalated. ${SUBMIT} ${ADMIN}`,
  onGuard: adminGuard('post'), onRequest: handle('admin-open', null, req => svc.adminOpen({ actor: person(req), body: req.body || {} }), 201),
};
export const adminLoyaltyCase = {
  created, method: 'get', path: `${A}/:caseId`,
  description: `FitFlex: one case with its evidence — redemption (reference, time, who gave it, validation, credential status; never hashes or codes), reward and terms, inventory, every submission, internal notes, history, earlier corrections, expiry adjustments, appeals, SLA due times and can { decide, decideBlockedBy }. ${ADMIN}`,
  onGuard: adminGuard('get'), onRequest: handle('admin-case', null, req => svc.adminCase({ actor: person(req), caseId: req.params.caseId })),
};
export const adminLoyaltyCaseAssign = {
  created, method: 'post', path: `${A}/:caseId/assign`, requestSample: { assigneeId: 'me', version: 1 },
  description: `FitFlex: assign (assigneeId = a FitFlex admin, "me", or null to unassign; version = the case version you saw). 409 version_conflict | case_already_decided. ${ADMIN}`,
  onGuard: adminGuard('post'), onRequest: handle('assign', null, req => svc.assign({ actor: person(req), caseId: req.params.caseId, body: req.body || {} })),
};
export const adminLoyaltyCaseNote = {
  created, method: 'post', path: `${A}/:caseId/notes`, requestSample: { note: 'Called the gym; manager confirms the towel was out of stock' },
  description: `FitFlex: add an internal investigation note (never shown to the member or partner). ${ADMIN}`,
  onGuard: adminGuard('post'), onRequest: handle('note', null, req => svc.addNote({ actor: person(req), caseId: req.params.caseId, body: req.body || {} }), 201),
};
export const adminLoyaltyCaseRequestInformation = {
  created, method: 'post', path: `${A}/:caseId/request-information`, requestSample: { from: 'partner', message: 'Please tell us who handed the reward over.', version: 2 },
  description: `FitFlex: ask the member or the partner for more information (message 10–1000, shown to that party). Status → awaiting_information. ${ADMIN}`,
  onGuard: adminGuard('post'), onRequest: handle('request-info', null, req => svc.requestInformation({ actor: person(req), caseId: req.params.caseId, body: req.body || {} })),
};
export const adminLoyaltyCaseEscalate = {
  created, method: 'post', path: `${A}/:caseId/escalate`, requestSample: { reason: 'Possible staff misuse; needs Risk', version: 2 },
  description: `FitFlex: escalate for investigation (reason). ${ADMIN}`,
  onGuard: adminGuard('post'), onRequest: handle('escalate', null, req => svc.escalate({ actor: person(req), caseId: req.params.caseId, body: req.body || {} })),
};
export const adminLoyaltyCaseDecide = {
  created, method: 'post', path: `${A}/:caseId/decide`,
  requestSample: { outcome: 'correction_approved', reason: 'Staff confirmed for the wrong member; CCTV checked', fault: 'partner', version: 3, idempotencyKey: 'portal-uuid-2' },
  description: `FitFlex: decide (outcome correction_approved | correction_rejected | redemption_upheld; for an appeal appeal_approved | appeal_rejected; reason 10–2000 internal; fault partner | member | fitflex | none | undetermined; memberMessage? partnerMessage? shown to that party; version; idempotencyKey). Needs \`loyalty_redemption_admin\` on your record now, and you must not be a requester, linked to the gym, hold a partner role, have handled the fulfilment, or (appeals) have decided the original. One transaction: an approval writes the correction, restores the same reward (same inventory slot, old code stays used, ≥ 7 days validity) or nothing changes. No payment, refund, payout or access is created. 403 acl_forbidden | separation_of_duties { rule }, 409 version_conflict | case_already_decided | nothing_to_restore, 422 outcome_not_allowed. ${ADMIN}`,
  onGuard: adminGuard('post'), onRequest: handle('decide', null, req => svc.decide({ actor: person(req), caseId: req.params.caseId, body: req.body || {} })),
};
export const adminLoyaltyCaseAppeal = {
  created, method: 'post', path: `${A}/:caseId/appeal`, requestSample: { explanation: 'Member wrote to the CEO with a receipt; reopening', idempotencyKey: 'portal-uuid-3' },
  description: `FitFlex: open an exceptional appeal of a rejected case (outside the window or for a party who did not appeal). → 201 { case }. 409 appeal_exists | appeal_not_allowed | case_open. ${ADMIN}`,
  onGuard: adminGuard('post'), onRequest: handle('admin-appeal', null, req => svc.adminAppeal({ actor: person(req), caseId: req.params.caseId, body: req.body || {} }), 201),
};
export const adminLoyaltyCasesSlaRun = {
  created, method: 'post', path: `${A}/sla-run`,
  description: `FitFlex: flag overdue cases now. Body { checks?: ["escalation","seniorReview","infoFollowUp"] } (default escalation + seniorReview). Never approves, rejects or restores; never clears an information request. No schedule is registered (D-R60 jobs are prepared, not registered). → { escalated, seniorReview, informationReminded }. ${ADMIN}`,
  onGuard: adminGuard('post'), onRequest: handle('sla-run', null, req => svc.slaRun({ actor: person(req), ...(req.body?.checks ? { checks: req.body.checks } : {}) })),
};
export const adminLoyaltyCasesPartnerSummary = {
  created, method: 'get', path: '/admin/loyalty/redemption-case-summary',
  description: `FitFlex: fulfilment data kept for M8 for one gym (?gymId, ?from, ?to): redemptions, successful-fulfilment rate, correction requests, missing/incorrect reward complaints, confirmed partner fault, outstanding cases, median resolution hours. Never a penalty. ${ADMIN}`,
  onGuard: adminGuard('get'), onRequest: handle('partner-summary', null, req => svc.partnerSummary({ query: req.query || {} })),
};
