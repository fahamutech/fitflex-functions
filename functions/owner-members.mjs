// Owner member management REST surface (direct + FitFlex roaming members).
import '../src/bootstrap/init.mjs';
import { randomUUID } from 'node:crypto';
import { requireAuth } from '../src/auth/jwt.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { requireGymAccess, effectiveOperator } from '../src/auth/org-authz.mjs';
import { identityFlag } from '../src/shared/feature-flags.mjs';
import { memberManagement, resolveRequestUser, auditLog } from '../src/bootstrap/services.mjs';

const created = new Date().toISOString();

export const ownerCreateMember = {
  created, method: 'post', path: '/owner/members',
  description: 'Owner: register a new member under their gym with payment info and create a gym-linked subscription.',
  onGuard: routeGuard('post', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', 'POST /owner/members')]),
  onRequest: async (req, res) => {
    // With invitations on, a gym no longer creates accounts or sets credentials
    // for people: it invites them, and the plan starts when they accept.
    if (identityFlag('V2_INVITES')) {
      return res.status(400).json({
        error: 'use_invitation',
        message: 'Members are now invited instead of being created at the desk. Update the app and use Invite.',
        use: 'POST /orgs/gym/:gymId/invitations',
      });
    }
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const result = await memberManagement.createMember({ owner, body: req.body || {} });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });

    await auditLog.insertAsync({
      id: randomUUID(), at: new Date().toISOString(),
      actor: req.user?.sub, action: 'owner_created_member',
      target: result.member.id, before: null,
      after: { email: result.member.email, gymId: result.subscription.homeGymId },
    });

    res.status(201).json({ member: result.member, subscription: result.subscription, payment: result.payment });
  }
};

export const ownerListMembers = {
  created, method: 'get', path: '/owner/members',
  description: 'Owner: list direct + FitFlex roaming members across owned gyms with stats and filters (memberType, status, search, gymId).',
  responseSample: {
    members: [{ id: 'usr_x', publicId: 'FM001', displayName: 'Amina Said', memberType: 'direct', tier: 'premium', status: 'active' }],
    stats: { totalMembers: 128, activeToday: 24, expiringSoon: 8 },
  },
  onGuard: routeGuard('get', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', 'GET /owner/members')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const result = await memberManagement.listMembers({ owner, query: req.query || {} });
    // Only STRICT_GYM_SCOPE produces an error here (a gymId that is not the caller's).
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  }
};

export const ownerMemberDetail = {
  created, method: 'get', path: '/owner/members/:memberId',
  description: 'Owner: member details — profile, check-in summary, membership plan, recent check-ins and payment history.',
  onGuard: routeGuard('get', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', 'GET /owner/members/:memberId')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const result = await memberManagement.getMemberDetail({ owner, memberId: req.params.memberId });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result.detail);
  }
};

export const ownerMemberCheckInSummary = {
  created, method: 'get', path: '/owner/members/:memberId/checkin-summary',
  description: 'Owner: member check-in summary (visits/lastCheckin/streak) for a period preset (week|month|year) or a custom from/to range.',
  responseSample: { period: 'month', from: '2026-06-01T00:00:00.000Z', to: null, visits: 12, lastCheckinAt: '2026-06-27T08:30:00.000Z', streakDays: 4 },
  onGuard: routeGuard('get', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', 'GET /owner/members/:memberId/checkin-summary')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const q = req.query || {};
    const result = await memberManagement.getCheckInSummary({
      owner, memberId: req.params.memberId, period: q.period, from: q.from, to: q.to,
    });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result.summary);
  }
};

export const ownerMemberCheckins = {
  created, method: 'get', path: '/owner/members/:memberId/checkins',
  description: 'Owner: paginated member check-in history with optional from/to date range and search. Query: cursor (offset), limit, from, to, search.',
  responseSample: { items: [{ id: 'ci_1', timestamp: '2026-06-27T08:30:00.000Z', gymId: 'gym_1', gymName: 'Vik100 Gym' }], total: 42, nextCursor: 20 },
  onGuard: routeGuard('get', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', 'GET /owner/members/:memberId/checkins')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const result = await memberManagement.listMemberCheckins({ owner, memberId: req.params.memberId, query: req.query || {} });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result);
  }
};

export const ownerMemberPayments = {
  created, method: 'get', path: '/owner/members/:memberId/payments',
  description: 'Owner: paginated member payment history with optional from/to date range and search. Query: cursor (offset), limit, from, to, search.',
  responseSample: { items: [{ id: 'pay_1', amountTzs: 180000, tier: 'premium', status: 'approved', requestedAt: '2026-01-12T00:00:00.000Z' }], total: 6, nextCursor: 20 },
  onGuard: routeGuard('get', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', 'GET /owner/members/:memberId/payments')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const result = await memberManagement.listMemberPayments({ owner, memberId: req.params.memberId, query: req.query || {} });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result);
  }
};

export const ownerCheckInMember = {
  created, method: 'post', path: '/owner/members/:memberId/checkin',
  description: 'Owner: manually check a member in at one of their gyms.',
  onGuard: routeGuard('post', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('checkins', 'POST /owner/members/:memberId/checkin')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const result = await memberManagement.checkInMember({ owner, memberId: req.params.memberId, gymId: req.body?.gymId });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result);
  }
};

export const ownerRenewMember = {
  created, method: 'post', path: '/owner/members/:memberId/renew',
  description: 'Owner: renew/extend a member subscription and record the payment. Optional body.clientRef (8-100 chars of A-Z a-z 0-9 _ -) names this renewal: sent again with the same ref, its payment is recorded once and the answer carries replayed: true. 400 invalid_client_ref for a ref of another shape.',
  onGuard: routeGuard('post', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', 'POST /owner/members/:memberId/renew')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const result = await memberManagement.renewMember({ owner, memberId: req.params.memberId, body: req.body || {} });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result);
  }
};

export const ownerUpdateMember = {
  created, method: 'patch', path: '/owner/members/:memberId',
  description: 'Owner: update a direct member profile fields (displayName, phone, tier).',
  onGuard: routeGuard('patch', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', 'PATCH /owner/members/:memberId')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const result = await memberManagement.updateMember({ owner, memberId: req.params.memberId, body: req.body || {} });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result);
  }
};

export const ownerSuspendMember = {
  created, method: 'post', path: '/owner/members/:memberId/suspend',
  description: 'Owner: suspend or reactivate a member (body { suspend: true|false }).',
  onGuard: routeGuard('post', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', 'POST /owner/members/:memberId/suspend')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const suspend = req.body?.suspend !== false;
    const result = await memberManagement.setMemberStatus({ owner, memberId: req.params.memberId, suspend });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result);
  }
};
