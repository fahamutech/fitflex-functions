// The weekly statement that pays a gym for its own plans sold in the app (docs/gym-plan-statements.md). FitFlex staff prepare a
// week's statements and move each one on (submit, approve, hold, pay) with the same permission scopes as gym, trainer and vendor
// statements. The gym's owners read their own. No route moves money: paying is recorded after it was done by hand.
// Dormant: every route answers 404 feature_disabled until GYM_PLAN_STATEMENTS, GYM_PLAN_SALES and its first day are set.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { effectiveOperator, requireGymOwner } from '../src/auth/org-authz.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { gymPlanStatementsOn } from '../src/shared/feature-flags.mjs';
import { gymPlanStatementService as svc, resolveRequestUser } from '../src/bootstrap/services.mjs';

const created = new Date().toISOString();
const on = (_req, res, next) => (gymPlanStatementsOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const view = [on, requireAuth('admin'), requireAcl('payments')];
const prepare = [on, requireAuth('admin'), requireAcl('settlements_prepare')];
const approve = [on, requireAuth('admin'), requireAcl('settlements_approve')];
const pay = [on, requireAuth('admin'), requireAcl('settlements_pay')];
const prepareOrApprove = [on, requireAuth('admin'), requireAcl('settlements_prepare', 'settlements_approve')];
const BASE = '/admin/gym-plan-statements';

/** Answers with the result; a failure never says more than its code. */
const answer = (fn, ok = 200) => async (req, res) => {
  try {
    const { error, status, ...rest } = await fn(req);
    return error ? res.status(status).json({ error, ...rest }) : res.status(ok).json(rest);
  } catch (err) {
    console.error(`[gym-plan-statements] ${req.method} failed:`, err?.code ?? err?.name);
    return res.status(500).json({ error: 'gym_plan_statements_failed' });
  }
};
// Only what an action reads comes from the body. The statement and who is acting always come from the route and the token, or one
// person could submit and approve as two.
const act = fn => answer(req => fn({ reason: req.body?.reason, paymentReference: req.body?.paymentReference, receiptUrl: req.body?.receiptUrl, id: req.params.id, actorId: req.user?.sub }));

export const adminPrepareGymPlanStatements = {
  created, method: 'post', path: `${BASE}/prepare`,
  description: 'Admin: prepare draft statements of gyms\' own plan sales for a Monday-Sunday week that has ended (default: the last one). Body { periodStart?: "YYYY-MM-DD" (a Monday) }. Drafts of that week are made again; statements already sent on are left alone. { periodStartDate, periodEndDate, prepared, rebuilt, skipped, removed, statements, carried [{ gym, netTzs (below zero) }] }: a gym that owes more than it earned gets no statement and the debt waits. Nothing is approved or paid.',
  onGuard: routeGuard('post', prepare),
  onRequest: answer(req => svc.prepare({ periodStart: req.body?.periodStart || null, actorId: req.user?.sub }), 201),
};

export const adminGymPlanStatements = {
  created, method: 'get', path: BASE,
  description: 'Admin: statements of gyms\' own plan sales, newest week first, at most 500. ?status=draft|submitted|approved|payable|paid|voided &gymId=',
  onGuard: routeGuard('get', view),
  onRequest: answer(req => svc.list({ status: req.query?.status || undefined, gymId: req.query?.gymId || undefined })),
};

export const adminGymPlanStatement = {
  created, method: 'get', path: `${BASE}/:id`,
  description: 'Admin: one statement, a line for each sale, and whether the gym can be paid right now.',
  onGuard: routeGuard('get', view),
  onRequest: answer(req => svc.get(req.params.id)),
};

export const adminSubmitGymPlanStatement = {
  created, method: 'post', path: `${BASE}/:id/submit`,
  description: 'Admin: send a draft for approval. Its amounts are fixed from then on.',
  onGuard: routeGuard('post', prepare), onRequest: act(svc.submit),
};

export const adminRejectGymPlanStatement = {
  created, method: 'post', path: `${BASE}/:id/reject`,
  description: 'Admin: send a submitted statement back to draft. Body { reason }.',
  onGuard: routeGuard('post', approve), onRequest: act(svc.reject),
};

export const adminApproveGymPlanStatement = {
  created, method: 'post', path: `${BASE}/:id/approve`,
  description: 'Admin: approve a submitted statement. Whoever submitted it cannot. The gym\'s owners are told.',
  onGuard: routeGuard('post', approve), onRequest: act(svc.approve),
};

export const adminHoldGymPlanStatement = {
  created, method: 'post', path: `${BASE}/:id/hold`,
  description: 'Admin: put a statement on hold. Body { reason }. A payable one goes back to approved.',
  onGuard: routeGuard('post', prepare), onRequest: act(svc.hold),
};

export const adminReleaseGymPlanStatement = {
  created, method: 'post', path: `${BASE}/:id/release`,
  description: 'Admin: lift a hold.',
  onGuard: routeGuard('post', approve), onRequest: act(svc.release),
};

export const adminPayableGymPlanStatement = {
  created, method: 'post', path: `${BASE}/:id/payable`,
  description: 'Admin: clear an approved statement for payment. 409 not_payable with the reason when the gym\'s payout account is not ready.',
  onGuard: routeGuard('post', pay), onRequest: act(svc.markPayable),
};

export const adminPayGymPlanStatement = {
  created, method: 'post', path: `${BASE}/:id/pay`,
  description: 'Admin: record that a payable statement was paid by hand. Body { paymentReference, receiptUrl? }. The gym\'s owners are told.',
  onGuard: routeGuard('post', pay), onRequest: act(svc.pay),
};

export const adminVoidRequestGymPlanStatement = {
  created, method: 'post', path: `${BASE}/:id/void-request`,
  description: 'Admin: ask for an unpaid statement to be voided. Body { reason }. A different admin confirms.',
  onGuard: routeGuard('post', prepareOrApprove), onRequest: act(svc.requestVoid),
};

export const adminCancelVoidRequestGymPlanStatement = {
  created, method: 'post', path: `${BASE}/:id/void-request/cancel`,
  description: 'Admin: withdraw or decline a void request. Body { reason? }.',
  onGuard: routeGuard('post', prepareOrApprove), onRequest: act(svc.cancelVoidRequest),
};

export const adminVoidGymPlanStatement = {
  created, method: 'post', path: `${BASE}/:id/void`,
  description: 'Admin: confirm a void somebody else asked for. Its sales go on the next statement.',
  onGuard: routeGuard('post', approve), onRequest: act(svc.voidStatement),
};

// ── The gym's owners ──────────────────────────────────────────────────────────

const owned = '/owner/gyms/:gymId/plan-statements';
const ownersOnly = path => routeGuard('get', [on, requireAuth('gym_operator'), requireGymOwner(`GET ${path}`)]);
const asOwner = fn => answer(async (req) => {
  const owner = effectiveOperator(req, await resolveRequestUser(req));
  return owner ? fn({ owner, gymId: req.params?.gymId, id: req.params?.id }) : { error: 'user_not_found', status: 404 };
});

export const ownerPlanStatements = {
  created, method: 'get', path: owned,
  description: 'Gym owner (GYM_PLAN_STATEMENTS): this gym\'s weekly statements for its own plans sold in the app, newest first, from the moment staff send one for approval. { gym, currency, statements [{ id, periodStartDate, periodEndDate, saleCount, soldTzs, refundedTzs, commissionTzs, finalNetTzs, status: submitted | approved | payable | paid, onHold, paidAt, paymentReference, paidTo }], payoutReady, payoutBlockedBy }. 403 not_your_gym.',
  onGuard: ownersOnly(owned), onRequest: asOwner(svc.listForOwner),
};

export const ownerPlanStatement = {
  created, method: 'get', path: `${owned}/:id`,
  description: 'Gym owner (GYM_PLAN_STATEMENTS): one of those statements with its lines [{ id, kind: sale | part | refund | cancelled | correction, part, parts, soldOn, plan, buyer, priceTzs, commissionPct, soldTzs, refundedTzs, commissionTzs, payoutTzs (below zero when it takes money off) }]. 404 statement_not_found.',
  onGuard: ownersOnly(`${owned}/:id`), onRequest: asOwner(svc.getForOwner),
};
