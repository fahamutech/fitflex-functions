// Identity V2 · I6 — invitations REST surface (gyms: slices A and B; vendors: slice C).
// Every route answers 404 unless IDENTITY_V2 + V2_INVITES are on.
import '../src/bootstrap/init.mjs';
import { requireAuth } from '../src/auth/jwt.mjs';
import { requireGymAccess, effectiveOperator } from '../src/auth/org-authz.mjs';
import { invitationService, resolveRequestUser, users } from '../src/bootstrap/services.mjs';
import { identityFlag } from '../src/shared/feature-flags.mjs';
import { chain } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const gymIdsOf = operator => operator?.gymIds || (operator?.gymId ? [operator.gymId] : []);

function send(res, result, okStatus = 200) {
  if (result.error) {
    const { error, status, ...extra } = result;
    return res.status(status).json({ error, ...extra });
  }
  res.status(okStatus).json(result);
}

/** Flag, then the operator and their authority over :gymId (via the I5 layer). */
async function gymOwnerContext(req, res) {
  if (!identityFlag('V2_INVITES')) { res.status(404).json({ error: 'not_found' }); return null; }
  const actor = effectiveOperator(req, await resolveRequestUser(req));
  if (!actor) { res.status(404).json({ error: 'user_not_found' }); return null; }
  if (!gymIdsOf(actor).includes(req.params.gymId)) { res.status(403).json({ error: 'not_your_gym' }); return null; }
  return { actor, orgType: 'gym', orgId: req.params.gymId };
}

/** Flag, then the signed-in persona and its Person. */
async function personContext(req, res) {
  if (!identityFlag('V2_INVITES')) { res.status(404).json({ error: 'not_found' }); return null; }
  const user = await users.findByIdAsync(req.user.sub);
  if (!user?.personId) { res.status(404).json({ error: 'user_not_found' }); return null; }
  return user;
}

// Owners, and staff holding the members scope (they may invite members only:
// the service keeps staff and trainer invitations to the owner).
const ownerGuard = route => chain(requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', route));

// ── Organisation side (gym owners; staff with the members scope for members) ──

export const gymPeopleLookup = {
  created, method: 'post', path: '/orgs/gym/:gymId/people/lookup',
  description: 'Gym owner or members-scope staff: does this exact phone or email belong to a FitFlex person? Answers { found, maskedName } only, for verified identifiers only. Rate-limited and logged.',
  requestSample: { phone: '0712345678' },
  responseSample: { found: true, maskedName: 'N**** A*******' },
  onGuard: ownerGuard('POST /orgs/gym/:gymId/people/lookup'),
  onRequest: async (req, res) => {
    const ctx = await gymOwnerContext(req, res);
    if (ctx) send(res, await invitationService.lookup({ ...ctx, body: req.body || {} }));
  },
};

export const gymCreateInvitation = {
  created, method: 'post', path: '/orgs/gym/:gymId/invitations',
  description: 'Invite a person (by one phone or email) to join the gym. Owner: staff, trainer or member. Members-scope staff: member only. A member invitation carries the plan (durationUnit D|W|M, startDate = payment date, endDate, tier) and an optional desk payment (paidAmount); the plan is created when the person accepts. No account or credentials are created. Returns the link token once.',
  requestSample: { role: 'member', phone: '0712345678', durationUnit: 'M', startDate: '2026-10-01', endDate: '2026-10-31', tier: 'basic', paidAmount: 50000 },
  onGuard: ownerGuard('POST /orgs/gym/:gymId/invitations'),
  onRequest: async (req, res) => {
    const ctx = await gymOwnerContext(req, res);
    if (!ctx) return;
    const result = await invitationService.create({ ...ctx, body: req.body || {} });
    send(res, result, result.created ? 201 : 200);
  },
};

export const gymListInvitations = {
  created, method: 'get', path: '/orgs/gym/:gymId/invitations',
  description: 'Invitations sent by this gym, newest first (staff see member invitations only). ?needsResolution=1 lists paid invitations that expired unaccepted and still need re-issuing or refunding.',
  onGuard: ownerGuard('GET /orgs/gym/:gymId/invitations'),
  onRequest: async (req, res) => {
    const ctx = await gymOwnerContext(req, res);
    if (ctx) send(res, await invitationService.listForOrg({ ...ctx, onlyNeedsResolution: ['1', 'true'].includes(String(req.query?.needsResolution ?? '')) }));
  },
};

export const gymCancelInvitation = {
  created, method: 'post', path: '/orgs/gym/:gymId/invitations/:invitationId/cancel',
  description: 'Gym owner: cancel an open invitation.',
  onGuard: ownerGuard('POST /orgs/gym/:gymId/invitations/:invitationId/cancel'),
  onRequest: async (req, res) => {
    const ctx = await gymOwnerContext(req, res);
    if (ctx) send(res, await invitationService.cancel({ ...ctx, invitationId: req.params.invitationId }));
  },
};

export const gymResendInvitation = {
  created, method: 'post', path: '/orgs/gym/:gymId/invitations/:invitationId/resend',
  description: 'Gym owner: issue a fresh link for an open invitation (the old link stops working). Limited per invitation.',
  onGuard: ownerGuard('POST /orgs/gym/:gymId/invitations/:invitationId/resend'),
  onRequest: async (req, res) => {
    const ctx = await gymOwnerContext(req, res);
    if (ctx) send(res, await invitationService.resend({ ...ctx, invitationId: req.params.invitationId }));
  },
};

export const gymReissueInvitation = {
  created, method: 'post', path: '/orgs/gym/:gymId/invitations/:invitationId/reissue',
  description: 'A paid member invitation expired unaccepted: send it again. The payment and its original date carry over.',
  onGuard: ownerGuard('POST /orgs/gym/:gymId/invitations/:invitationId/reissue'),
  onRequest: async (req, res) => {
    const ctx = await gymOwnerContext(req, res);
    if (!ctx) return;
    const result = await invitationService.reissue({ ...ctx, invitationId: req.params.invitationId });
    send(res, result, result.error ? 200 : 201);
  },
};

export const gymMarkInvitationRefunded = {
  created, method: 'post', path: '/orgs/gym/:gymId/invitations/:invitationId/refunded',
  description: 'A paid member invitation expired unaccepted: record that the gym refunded the desk payment itself. No money is moved by FitFlex.',
  requestSample: { note: 'Cash returned at the desk' },
  onGuard: ownerGuard('POST /orgs/gym/:gymId/invitations/:invitationId/refunded'),
  onRequest: async (req, res) => {
    const ctx = await gymOwnerContext(req, res);
    if (ctx) send(res, await invitationService.markRefunded({ ...ctx, invitationId: req.params.invitationId, note: req.body?.note }));
  },
};

// ── Vendor side (slice C): the vendor invites its staff ─────────────────────

/** Flag, then the vendor persona, which is the organisation's owner (Vendor.id = its User id). */
async function vendorOwnerContext(req, res) {
  if (!identityFlag('V2_INVITES')) { res.status(404).json({ error: 'not_found' }); return null; }
  const actor = await users.findByIdAsync(req.user.sub);
  if (!actor) { res.status(404).json({ error: 'user_not_found' }); return null; }
  if (actor.userType !== 'vendor' || actor.id !== req.params.vendorId) { res.status(403).json({ error: 'not_your_vendor' }); return null; }
  return { actor, orgType: 'vendor', orgId: actor.id };
}
const vendorGuard = requireAuth('vendor');

export const vendorPeopleLookup = {
  created, method: 'post', path: '/orgs/vendor/:vendorId/people/lookup',
  description: 'Vendor: does this exact phone or email belong to a FitFlex person? Answers { found, maskedName } only, for verified identifiers only. Rate-limited and logged.',
  requestSample: { email: 'person@example.com' },
  responseSample: { found: true, maskedName: 'N**** A*******' },
  onGuard: vendorGuard,
  onRequest: async (req, res) => {
    const ctx = await vendorOwnerContext(req, res);
    if (ctx) send(res, await invitationService.lookup({ ...ctx, body: req.body || {} }));
  },
};

export const vendorCreateInvitation = {
  created, method: 'post', path: '/orgs/vendor/:vendorId/invitations',
  description: 'Vendor: invite a person (by one phone or email) to join the shop as staff, with a staff role and its permissions. No account or password is created. Returns the link token once.',
  requestSample: { role: 'staff', email: 'person@example.com', vendorRole: 'orders_manager', permissions: ['orders', 'customers'] },
  onGuard: vendorGuard,
  onRequest: async (req, res) => {
    const ctx = await vendorOwnerContext(req, res);
    if (!ctx) return;
    const result = await invitationService.create({ ...ctx, body: req.body || {} });
    send(res, result, result.created ? 201 : 200);
  },
};

export const vendorListInvitations = {
  created, method: 'get', path: '/orgs/vendor/:vendorId/invitations',
  description: 'Vendor: invitations sent by this shop, newest first.',
  onGuard: vendorGuard,
  onRequest: async (req, res) => {
    const ctx = await vendorOwnerContext(req, res);
    if (ctx) send(res, await invitationService.listForOrg(ctx));
  },
};

export const vendorCancelInvitation = {
  created, method: 'post', path: '/orgs/vendor/:vendorId/invitations/:invitationId/cancel',
  description: 'Vendor: cancel an open invitation.',
  onGuard: vendorGuard,
  onRequest: async (req, res) => {
    const ctx = await vendorOwnerContext(req, res);
    if (ctx) send(res, await invitationService.cancel({ ...ctx, invitationId: req.params.invitationId }));
  },
};

export const vendorResendInvitation = {
  created, method: 'post', path: '/orgs/vendor/:vendorId/invitations/:invitationId/resend',
  description: 'Vendor: issue a fresh link for an open invitation (the old link stops working). Limited per invitation.',
  onGuard: vendorGuard,
  onRequest: async (req, res) => {
    const ctx = await vendorOwnerContext(req, res);
    if (ctx) send(res, await invitationService.resend({ ...ctx, invitationId: req.params.invitationId }));
  },
};

// ── Invited person's side ──────────────────────────────────────────────────

export const myInvitations = {
  created, method: 'get', path: '/me/invitations',
  description: 'The open invitations addressed to the caller\'s Person, including ones sent to an email or phone they have since verified.',
  onGuard: requireAuth(),
  onRequest: async (req, res) => {
    const user = await personContext(req, res);
    if (user) send(res, await invitationService.listMine({ personId: user.personId }));
  },
};

export const openMyInvitation = {
  created, method: 'post', path: '/me/invitations/open',
  description: 'Open an invitation from its link token. Works only when the caller has verified the identifier it was sent to.',
  requestSample: { token: '…' },
  onGuard: requireAuth(),
  onRequest: async (req, res) => {
    const user = await personContext(req, res);
    if (user) send(res, await invitationService.open({ personId: user.personId, token: req.body?.token }));
  },
};

export const acceptMyInvitation = {
  created, method: 'post', path: '/me/invitations/:invitationId/accept',
  description: 'Accept an invitation addressed to the caller\'s Person.',
  onGuard: requireAuth(),
  onRequest: async (req, res) => {
    const user = await personContext(req, res);
    if (user) send(res, await invitationService.accept({ user, invitationId: req.params.invitationId }));
  },
};

export const declineMyInvitation = {
  created, method: 'post', path: '/me/invitations/:invitationId/decline',
  description: 'Decline an invitation addressed to the caller\'s Person.',
  onGuard: requireAuth(),
  onRequest: async (req, res) => {
    const user = await personContext(req, res);
    if (user) send(res, await invitationService.decline({ user, invitationId: req.params.invitationId }));
  },
};
