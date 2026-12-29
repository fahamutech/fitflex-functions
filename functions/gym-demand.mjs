// Gym directory Phase 6 — members ask for a listed gym or say something about it is wrong (docs/gym-demand.md).
// Dormant: every route answers 404 feature_disabled until GYM_DIRECTORY, GYM_DIRECTORY_PUBLIC and GYM_DEMAND are all on.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { requireGymOwner } from '../src/auth/org-authz.mjs';
import { gymDemandService as svc } from '../src/bootstrap/services.mjs';
import { gymDemandOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { createVendorLimiter, limitOrNull } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
const on = (_req, res, next) => (gymDemandOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const writes = createVendorLimiter({ perMinute: 20 });
export const resetGymDemandLimits = () => writes.reset();
const limited = (req, res, next) => (limitOrNull(writes, `user:${req.user?.sub}`, res) ? undefined : next());
const route = (method, path, description, guards, run) => ({
  created, method, path, description, onGuard: routeGuard(method, guards),
  onRequest: async (req, res) => {
    try {
      const { error, status, ...rest } = await run({ id: req.params?.id, body: req.body || {}, query: req.query || {}, actor: req.user });
      return error ? res.status(status || 400).json({ error, ...rest }) : res.status(200).json(rest);
    } catch (err) {
      console.error(`[gym-demand] ${method} ${path} failed:`, err?.message);
      return res.status(500).json({ error: 'gym_demand_failed' });
    }
  },
});
const member = (method, path, description, run) => route(method, path, `Member (GYM_DEMAND): ${description}`, method === 'get' ? [on, requireAuth('member')] : [on, requireAuth('member'), limited], run);
const admin = (method, path, description, run) => route(method, path, `Admin (GYM_DEMAND), directory or directory_manage: ${description}`, [on, requireAuth('admin'), requireAcl('directory', 'directory_manage')], run);
// The account holder only, never their staff. An owner with no gym yet passes and gets an empty list.
const owner = (method, path, description, run) => route(method, path, `Gym owner (GYM_DEMAND): ${description}`, [on, requireAuth('gym_operator'), requireGymOwner(`${method.toUpperCase()} ${path}`)], run);

export const memberGymRequests = member('get', '/me/gym-requests', 'the listed gyms I asked for: { requests [{ gymId, interests [], notify, createdAt }] }.', a => svc.mine(a));
export const memberGymRequestSave = member('put', '/directory/gyms/:id/request', 'I want this gym on FitFlex. Body: interests [] = fitflex_pass | gym_plans | classes | personal_training | corporate_wellness, notify (true: one message when it opens). One per member and gym; sending it again changes it. { request }. 404 not_found for a gym that is not publicly listed.', a => svc.ask(a));
export const memberGymRequestDelete = member('delete', '/directory/gyms/:id/request', 'take my request back. { ok }.', a => svc.takeBack(a));
export const memberGymReport = member('post', '/directory/gyms/:id/report', 'something on this listing is wrong. Body: kind = wrong_details | closed | moved | duplicate | other, message (500 characters; required for other). { ok }. 404 not_found; 409 too_many_reports.', a => svc.report(a));

export const adminGymDemand = admin('get', '/admin/gym-demand', 'how many members asked for each gym, most wanted first. ?area (region or district id), page. { gyms [{ id, name, area, claimed, stage: listed | setup | live | paused, requests, wantToKnow, interests {} }], total, requests, page, limit }. Numbers only; who asked is /admin/gym-demand/:id/people.', a => svc.demand(a));
export const adminGymDemandPeople = admin('get', '/admin/gym-demand/:id/people', 'the members who asked for one gym, newest first; each look is recorded in the audit log. ?page. { gym { id, name }, people [{ id, name, interests [], notify, askedAt }], total, page, limit }. No contact details. 404 gym_not_found.', a => svc.people(a));
export const adminGymReports = admin('get', '/admin/gym-reports', 'what members reported. ?status = open (default, oldest first) | done | dismissed, page. { reports [{ id, gym, kind, message, status, staffNote, handledBy, handledAt, createdAt }], total, page, limit, counts }.', a => svc.reports(a));
export const adminGymReportHandle = admin('post', '/admin/gym-reports/:id/decision', 'close a report after looking into it. Body: status = done | dismissed, note. The listing is corrected in the directory itself. { ok }. 404 report_not_found; 409 report_closed.', a => svc.handle(a));

export const ownerGymDemand = owner('get', '/owner/gym-demand', 'how many members asked for each directory gym I own that is not open on FitFlex yet, and what they want: { gyms [{ id, name, few, requests, interests {} }], minimum }. While fewer than `minimum` asked, few is true and both figures are null, so no number points at one person. Never who.', a => svc.ownerDemand(a));
