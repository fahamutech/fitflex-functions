// QR check-in REST surface — member QR issuance + operator scan/verify/dashboard.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { requireGymAccess, effectiveOperator } from '../src/auth/org-authz.mjs';
import { strictGymScopeOn } from '../src/shared/feature-flags.mjs';
import { operatorService, resolveRequestUser, checkinStatusService } from '../src/bootstrap/services.mjs';
import { chain } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();

export const myQr = {
  created, method: 'get', path: '/me/qr',
  description: 'Issue a 60-second rotating QR token for the authenticated member (or trainer: gym pass, member plan or home gym).',
  onGuard: requireAuth('member', 'trainer'),
  onRequest: async (req, res) => {
    const result = await operatorService.issueMemberQr(req.user.sub);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result.qr);
  }
};

export const memberScanGymQr = {
  created, method: 'post', path: '/me/checkins/scan',
  description: 'Member scans the static QR at the gym entrance (member-scans-gym mode). POST { gymQr } → same BL-012 result as a staff scan. With { preview: true } nothing is recorded: the answer says whether the visit would be accepted and, on a pass that opens every gym level (PASS_ALL_GYMS), what it would leave. With GYM_PAYMENT_QR on, gymQr may also be a payment QR that staff linked to a gym: preview first, then send it again with confirmGymId (the gym the member confirmed), else 409 confirm_gym; 404 payment_qr_unknown when it is not linked.',
  requestSample: { gymQr: 'fitflex:gym:gym_001:signature' },
  onGuard: requireAuth('member', 'trainer'),
  onRequest: async (req, res) => {
    const result = await operatorService.memberScanGym({ memberId: req.user.sub, gymQr: req.body?.gymQr, preview: req.body?.preview === true, confirmGymId: req.body?.confirmGymId ?? null });
    res.status(result.status).json(result.body);
  }
};

export const operatorGymEntranceQr = {
  created, method: 'get', path: '/operator/gyms/:gymId/entrance-qr',
  description: 'Owner/staff: the printable static QR for a gym they manage, for member self check-in. 409 gym_not_available (with gymEligibility { code }) while the gym cannot take visits (suspended, closed, not yet a partner).',
  onGuard: chain(requireAuth('gym_operator', 'gym_staff'), requireGymAccess('checkins', 'GET /operator/gyms/:gymId/entrance-qr')),
  onRequest: async (req, res) => {
    const operator = effectiveOperator(req, await resolveRequestUser(req));
    const result = await operatorService.gymEntranceQr({ operator, gymId: req.params.gymId });
    res.status(result.status).json(result.body);
  }
};

export const adminGymEntranceQr = {
  created, method: 'get', path: '/admin/gyms/:gymId/entrance-qr',
  description: 'Admin: the printable static QR for any gym that can take visits. 409 gym_not_available (with gymEligibility { code }) otherwise.',
  onGuard: chain(requireAuth('admin'), requireAcl('gyms')),
  onRequest: async (req, res) => {
    const result = await operatorService.gymEntranceQr({ gymId: req.params.gymId, isAdmin: true });
    res.status(result.status).json(result.body);
  }
};

export const adminSetCheckinStatus = {
  created, method: 'post', path: '/admin/checkins/:id/status',
  description: 'Admin: dispute, flag, reinstate or void a check-in (DR-14). A reason is required; every change is audited and a void is final.',
  requestSample: { status: 'voided', reason: 'Duplicate scan confirmed with the gym' },
  onGuard: chain(requireAuth('admin'), requireAcl('payments')),
  onRequest: async (req, res) => {
    const { status, reason } = req.body || {};
    const result = await checkinStatusService.setStatus({ checkinId: req.params.id, status, reason, actorId: req.user?.sub });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result.checkin);
  }
};

export const operatorVerifyQr = {
  created, method: 'post', path: '/operator/verify-qr',
  description: 'Operator: verify a member QR and return member details + pass eligibility without check-in.',
  onGuard: chain(requireAuth('gym_operator', 'gym_staff'), requireGymAccess('checkins', 'POST /operator/verify-qr')),
  onRequest: async (req, res) => {
    const { qrToken, gymId } = req.body || {};
    const operator = effectiveOperator(req, await resolveRequestUser(req));
    const result = await operatorService.verifyQr({ operator, gymId, qrToken });
    res.status(result.status).json(result.body);
  }
};

export const operatorCheckIn = {
  created, method: 'post', path: '/operator/checkins',
  description: 'Operator scans a member QR and triggers BL-012 validation + logging. 200 body carries idempotent: true when the member already had a visit at this gym today (the existing check-in is returned, no visit used), else false.',
  requestSample: { qrToken: 'usr_x.123456.signature' },
  onGuard: chain(requireAuth('gym_operator', 'gym_staff'), requireGymAccess('checkins', 'POST /operator/checkins')),
  onRequest: async (req, res) => {
    const { qrToken, gymId } = req.body || {};
    const operator = effectiveOperator(req, await resolveRequestUser(req));
    const result = await operatorService.checkIn({ operator, gymId, qrToken });
    res.status(result.status).json(result.body);
  }
};

export const operatorRecentCheckIns = {
  created, method: 'get', path: '/operator/checkins',
  description: 'List of recent check-ins at the operator gym.',
  onGuard: chain(requireAuth('gym_operator', 'gym_staff'), requireGymAccess('checkins', 'GET /operator/checkins')),
  onRequest: async (req, res) => {
    const operator = effectiveOperator(req, await resolveRequestUser(req));
    res.json(await operatorService.recentCheckIns(operator));
  }
};

export const operatorDashboard = {
  created, method: 'get', path: '/operator/dashboard',
  description: 'Owner/operator analytics across owned gyms with configurable period and direct/FitFlex split. Basic cross-feature context — visible to any gym_staff regardless of their ACL scopes. "settlement" (the rates FitFlex pays the gym, its latest statement, what is approved and unpaid, the last payment) is filled only for the owner or staff with the payments permission; otherwise null.',
  onGuard: requireAuth('gym_operator', 'gym_staff'),
  onRequest: async (req, res) => {
    const operator = await resolveRequestUser(req);
    // Amounts FitFlex pays are for the owner, or staff with the payments permission.
    // FBS-1.0b C (STRICT_GYM_SCOPE): decided from the account as it is now, not the token (a removed `payments` used to
    // keep showing settlement figures until the token expired).
    const { userType, aclPermissions } = strictGymScopeOn() ? (operator || {}) : (req.user || {});
    const includeSettlement = userType === 'gym_operator' || (Array.isArray(aclPermissions) && aclPermissions.includes('payments'));
    const result = await operatorService.dashboard({ operator, query: req.query || {}, includeSettlement });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  }
};
