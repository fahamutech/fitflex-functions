// Gym directory Phase 4 — owner claims (docs/gym-claims.md).
//
// Dormant: every route answers 404 feature_disabled until GYM_DIRECTORY and GYM_CLAIMS are both on.
//   /me/gym-owner                              a signed-in person with no gym owner role: opens one, with no gym
//   /owner/gym-claims…, /owner/claimable-gyms   a signed-in gym owner (gym_operator), their own claims only
//   /admin/gym-claims…                          a directory supervisor (directory_manage) or a super-admin
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { requireGymOwner } from '../src/auth/org-authz.mjs';
import { gymClaimService as svc } from '../src/bootstrap/services.mjs';
import { parseMultipartRequest } from '../src/infra/storage-client.mjs';
import { gymClaimsOn } from '../src/shared/feature-flags.mjs';
import { DOCUMENT_MAX_BYTES } from '../src/shared/partner-kyc.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { createVendorLimiter, limitOrNull } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
const on = (_req, res, next) => (gymClaimsOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
// The account holder only, never staff. Someone with no gym yet passes: a claim is how they get one.
const owner = label => [on, requireAuth('gym_operator'), requireGymOwner(label)];
const staff = [on, requireAuth('admin'), requireAcl('directory_manage')];

// Per person and minute, checked before anything is read: searches, writes, and uploads.
const limiters = { search: createVendorLimiter({ perMinute: 60 }), write: createVendorLimiter({ perMinute: 20 }), upload: createVendorLimiter({ perMinute: 10 }) };
export const resetGymClaimLimits = () => Object.values(limiters).forEach(l => l.reset());
const limited = name => (req, res, next) => (limitOrNull(limiters[name], `user:${req.user?.sub}`, res) ? undefined : next());

function send(res, result, ok = 200) {
  const { error, status, ...rest } = result;
  return error ? res.status(status || 400).json({ error, ...rest }) : res.status(ok).json(rest);
}
const failed = (res, where, err) => {
  console.error(`[gym-claims] ${where} failed:`, err?.message);
  return res.status(500).json({ error: 'gym_claims_failed' });
};
const args = req => ({ id: req.params?.id, evidenceId: req.params?.evidenceId, body: req.body || {}, query: req.query || {}, actor: req.user });
const route = (method, path, description, run, { ok = 200, guards }) => ({
  created, method, path, description, onGuard: routeGuard(method, guards),
  onRequest: async (req, res) => {
    try { return send(res, await run(args(req)), ok); } catch (err) { return failed(res, `${method} ${path}`, err); }
  },
});
const own = (method, path, description, run, { ok, limit } = {}) => route(method, path, `Owner (GYM_CLAIMS): ${description}`, run, { ok, guards: [...owner(`${method.toUpperCase()} ${path}`), ...(limit ? [limited(limit)] : [])] });
const admin = (method, path, description, run) => route(method, path, `Admin (GYM_CLAIMS), directory_manage only: ${description}`, run, { guards: staff });

const CLAIM = 'Answers { claim }: id, status (submitted | info_requested | approved | rejected | withdrawn), role, contactPhone, contactEmail, message, reasonCode, note (from FitFlex), gym { id, name, address, area }, evidence [{ id, kind, fileName, mimeType, sizeBytes, status }], can { addEvidence, withdraw, reply }, dates.';

// ── Someone with no gym owner role yet ──────────────────────────────────────
export const meGymOwnerStart = route('post', '/me/gym-owner',
  'Signed-in member, trainer, vendor or event organizer (GYM_CLAIMS): open a gym owner role with no gym, to claim one that is already listed. No body. Answers { personaId, created }: then POST /auth/switch-persona { personaId }. The same role is given back when there is one. 400 partner_under_18; 403 persona_not_allowed | account_not_allowed; 409 persona_identifier_in_use (another gym owner account has this email); 429 rate_limited.',
  a => svc.start(a), { guards: [on, requireAuth(), limited('write')] });

// ── The gym owner ───────────────────────────────────────────────────────────
export const ownerClaimableGyms = own('get', '/owner/claimable-gyms',
  'find the listing of my gym: ?q (2 characters or more: name, address or area). Only listings already shown to the public that nobody runs yet: { gyms [{ id, name, address, area { region, district, neighbourhood }, claimedByMe }] }, 25 at most. 429 rate_limited.', a => svc.search(a), { limit: 'search' });
export const ownerGymClaims = own('get', '/owner/gym-claims', 'my own claims, newest first: { claims [] }, each as POST answers.', a => svc.mine(a));
export const ownerGymClaimSubmit = own('post', '/owner/gym-claims',
  `say that a listing is my gym. Body: gymId, role = owner | authorised, contactPhone (required), contactEmail, message. ${CLAIM} 403 contact_not_verified (no verified phone or email on the account) | account_not_allowed; 404 gym_not_claimable; 409 claim_already_open | too_many_claims { max } | claim_cool_off { until } (7 days after a refusal).`, a => svc.submit(a), { ok: 201, limit: 'write' });
export const ownerGymClaimWithdraw = own('post', '/owner/gym-claims/:id/withdraw', `take my open claim back. ${CLAIM} 404 claim_not_found; 409 claim_closed.`, a => svc.withdraw(a), { limit: 'write' });
export const ownerGymClaimReply = own('post', '/owner/gym-claims/:id/reply', `I have sent what FitFlex asked for: the claim goes back to the queue. Body: message (optional). ${CLAIM} 409 nothing_asked | claim_closed.`, a => svc.reply(a), { limit: 'write' });
export const ownerGymClaimEvidence = {
  created, method: 'post', path: '/owner/gym-claims/:id/evidence',
  description: `Owner (GYM_CLAIMS): add a document to my open claim, at most 5. multipart/form-data: file (PDF, JPEG, PNG or WebP, up to 10 MB; the type is read from the file itself), kind = business_licence | tax_certificate | lease_or_bill | letter_of_authority | other. Kept privately in the database; only FitFlex reviewers can open it. ${CLAIM} 400 no_file_provided | unsupported_file_type | encrypted_pdf | pdf_with_active_content | unreadable_image; 409 claim_closed | too_many_documents { max }; 413 file_too_large; 429 rate_limited.`,
  onGuard: routeGuard('post', [...owner('POST /owner/gym-claims/:id/evidence'), limited('upload')]),
  onRequest: async (req, res) => {
    let parsed;
    try { parsed = await parseMultipartRequest(req, { fileSize: DOCUMENT_MAX_BYTES + 1, files: 1, fields: 4, parts: 5, fieldSize: 1024 }); } catch { return res.status(400).json({ error: 'invalid_multipart' }); }
    try {
      const kind = parsed.fields.find(f => f.name === 'kind')?.value;
      return send(res, await svc.addEvidence({ id: req.params?.id, kind, file: parsed.files[0] ?? null, actor: req.user }), 201);
    } catch (err) { return failed(res, 'document upload', err); }
  },
};

// ── FitFlex reviewers ───────────────────────────────────────────────────────
const ADMIN_CLAIM = 'Answers { claim } with the listing (publicPhone included), the claimant (name, phone, email), evidence [], otherClaims [] on the same gym, checks [], internalNote, history [] and can { decide }.';
export const adminGymClaims = admin('get', '/admin/gym-claims',
  'claims. ?status = open (default, oldest first) | submitted | info_requested | approved | rejected | withdrawn, page. { claims [{ id, status, role, gym { id, name }, claimant, documents, contested (someone else claims it too), dates }], total, page, limit, counts }.', a => svc.queue(a));
export const adminGymClaim = admin('get', '/admin/gym-claims/:id', `one claim. ${ADMIN_CLAIM} 404 claim_not_found.`, a => svc.get(a));
export const adminGymClaimEvidenceReview = admin('post', '/admin/gym-claims/:id/evidence/:evidenceId/review', `accept or reject a document. Body: decision = accept | reject, note (required to reject; staff only). ${ADMIN_CLAIM} 409 claim_closed.`, a => svc.reviewEvidence(a));
export const adminGymClaimDecision = admin('post', '/admin/gym-claims/:id/decision',
  `decide. Body: decision = approve | reject | request_info; internalNote (staff only). approve: checks [] = document | called_listed_phone | site_visit; a visit is enough by itself, otherwise an accepted document AND a call to the listing's own number. It links the account to this gym, refuses the other open claims on it, and does NOT let the gym sell anything. reject: reasonCode = not_the_owner | evidence_not_enough | wrong_gym | not_reachable | other, note (shown to the claimant). request_info: reasonCode = document_missing | document_unreadable | document_does_not_match | contact_needed | other, note (required). ${ADMIN_CLAIM} 403 own_claim; 409 claim_closed | gym_not_claimable | gym_has_owner | claimant_not_allowed | checks_required | checks_not_enough | no_accepted_document | listing_has_no_phone.`, a => svc.decide(a));
export const adminGymClaimEvidenceFile = {
  created, method: 'get', path: '/admin/gym-claims/:id/evidence/:evidenceId/file',
  description: 'Admin (GYM_CLAIMS), directory_manage only: open a document. Never cached; every look is recorded in the audit log. 404 document_not_found.',
  onGuard: routeGuard('get', staff),
  onRequest: async (req, res) => {
    try {
      const result = await svc.evidenceFile(args(req));
      if (result.error) return send(res, result);
      const { buffer, mimeType, fileName } = result.file;
      const safeName = encodeURIComponent(fileName);
      res.status(200);
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Content-Disposition', `inline; filename="${safeName}"; filename*=UTF-8''${safeName}`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.end(buffer);
    } catch (err) { return failed(res, 'document view', err); }
  },
};
