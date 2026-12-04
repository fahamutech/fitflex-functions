// Partner monetisation · P2 Commercial Management Centre — REST surface (docs/partner-commercial-api.md;
// parent repo docs/plans/partner-monetisation-assessment-2026-11-29.md §8B, owner authorisation 2026-11-30).
//
// Dormant unless PARTNER_PLANS and PARTNER_COMMERCIAL are both set: every route here answers 404
// feature_disabled before sign-in is checked. Admin only. Nothing is charged and nothing is refused.
//
//   partner_plans               read everything here (the P1 read-only grant)
//   partner_commercial          prepare: registry, plan shells, draft versions, cohorts, and REQUESTS for changes
//   partner_commercial_approve  approve or reject a request — never one's own, super-admins included
//   audit                       reads the commercial history as well as the audit log
// Either commercial grant also reads. Every guard is route-exact (routeGuard), so a stricter guard on one
// method or sub-path never leaks onto another.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerCommercialService as svc } from '../src/bootstrap/services.mjs';
import { partnerCommercialOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const BASE = '/admin/partner-commercial';

const enabled = (_req, res, next) => (partnerCommercialOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const read = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_plans', 'partner_commercial', 'partner_commercial_approve')]);
const history = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_plans', 'partner_commercial', 'partner_commercial_approve', 'audit')]);
const configure = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_commercial')]);
const approve = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_commercial_approve')]);

async function answer(res, work, okStatus = 200) {
  try {
    const out = await work();
    if (out?.error) {
      const { error, status, ...rest } = out;
      return res.status(status || 400).json({ error, ...rest });
    }
    return res.status(okStatus).json(out);
  } catch (err) {
    console.error('[partner-commercial] failed:', err?.message);
    return res.status(503).json({ error: 'partner_commercial_unavailable' });
  }
}
const q = req => req.query || {};
const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});
const text = v => (typeof v === 'string' ? v : undefined);
const route = (method, path, description, onGuard, onRequest, extra = {}) => ({ created, method, path: `${BASE}${path}`, description, onGuard, onRequest, ...extra });

export const partnerCommercialOverview = route('get', '/overview',
  'Admin: where the module stands. `{ charging: false, enforcement, restrictionsApplied: false, commercialLaunchDate, counts, pendingByKind, beforeEnforcement: [{ check, ok, detail }] }`.',
  read('get'), (_req, res) => answer(res, () => svc.overview()));

export const partnerCommercialFeatures = route('get', '/features',
  'Admin: the feature registry. `{ categories, partnerTypes, features: [{ key, partnerTypes, category, entitlementType: boolean|limit, unit, nameEn, nameSw, description, defaultAccess: included|excluded, defaultLimit, dependsOn, availability: implemented|planned, releaseFlag, availableNow, status }] }`.',
  read('get'), (_req, res) => answer(res, () => svc.listFeatures()));
export const partnerCommercialFeatureCreate = route('post', '/features',
  'Admin (`partner_commercial`): register a capability. New entries are always `excluded` (not covered by a plan\'s "*") and `planned`; marking one built or included is a `feature_change` request. 400 invalid_feature + field, 409 feature_key_taken. Audited.',
  configure('post'), (req, res) => answer(res, () => svc.createFeature(req.user.sub, body(req)), 201),
  { requestSample: { key: 'gym.example_feature', partnerTypes: ['gym'], category: 'insight', entitlementType: 'boolean', nameEn: 'Example', availability: 'planned' } });
export const partnerCommercialFeatureUpdate = route('put', '/features/:key',
  'Admin (`partner_commercial`): change how a registry entry is DESCRIBED (names, description, category, unit, release flag). What it grants (defaultAccess, defaultLimit, availability, status, partnerTypes, dependsOn) changes only through an approved `feature_change` request: 409 feature_change_needs_approval + fields. 404 not_found. Audited.',
  configure('put'), (req, res) => answer(res, () => svc.updateFeature(req.user.sub, req.params.key, body(req))));

export const partnerCommercialPlans = route('get', '/plans',
  'Admin: every plan and version; a draft carries `issues` (what stops publication) and `pendingRequestId`.',
  read('get'), (_req, res) => answer(res, () => svc.listPlans()));
export const partnerCommercialPlanCreate = route('post', '/plans',
  'Admin (`partner_commercial`): create a plan with any valid key (a-z, 0-9, _). It sells nothing until a version is approved. 409 plan_key_taken.',
  configure('post'), (req, res) => answer(res, () => svc.createPlan(req.user.sub, body(req)), 201),
  { requestSample: { partnerType: 'gym', key: 'studio_plus', name: 'Studio Plus', rank: 20 } });
export const partnerCommercialPlanUpdate = route('put', '/plans/:id',
  'Admin (`partner_commercial`): rename a plan or change its rank. Retiring a plan is a request.',
  configure('put'), (req, res) => answer(res, () => svc.updatePlan(req.user.sub, req.params.id, body(req))));
export const partnerCommercialDraftCreate = route('post', '/plans/:id/versions',
  'Admin (`partner_commercial`): a new DRAFT version (optionally `copyFromVersionId`). Body: priceTzs, billingPeriod (monthly|quarterly|annual|null), trialDays, graceDays, entitlements `{ features, limits }` checked against the registry. 400 invalid_plan_version + field / invalid_entitlements + issues.',
  configure('post'), (req, res) => answer(res, () => svc.createDraft(req.user.sub, req.params.id, body(req)), 201));
export const partnerCommercialDraftUpdate = route('put', '/plan-versions/:id',
  'Admin (`partner_commercial`): change a DRAFT. 409 plan_version_immutable once approved (make a new version), 409 plan_version_under_review while a publish request is pending.',
  configure('put'), (req, res) => answer(res, () => svc.updateDraft(req.user.sub, req.params.id, body(req))));
export const partnerCommercialCompare = route('get', '/plan-versions/compare',
  'Admin: differences between two versions. Query a, b (version ids). `{ a, b, fields, entitlements }`.',
  read('get'), (req, res) => answer(res, () => svc.compare({ a: text(q(req).a), b: text(q(req).b) })));

export const partnerCommercialRequests = route('get', '/requests',
  'Admin: the approval centre. Query status (pending|approved|rejected|withdrawn), kind, subjectType + subjectId, limit, cursor. `{ kinds, items, nextCursor }`.',
  read('get'), (req, res) => answer(res, () => svc.listRequests({ status: text(q(req).status), kind: text(q(req).kind), subjectType: text(q(req).subjectType), subjectId: text(q(req).subjectId), limit: q(req).limit, cursor: text(q(req).cursor) })));
export const partnerCommercialRequestCreate = route('post', '/requests',
  'Admin (`partner_commercial`): ask for a commercial change. Body `{ kind, payload, reason, effectiveFrom? }`. Kinds: plan_version_publish, plan_version_retire, plan_retire, subscription_grant, subscription_extend, subscription_cancel, arrangement_create, arrangement_end, override_grant, override_revoke, cohort_member_add, cohort_member_remove, billing_owner_set, launch_date_set, feature_change, default_plan_set, arrangement_amend. An override below a protected commitment is refused (409 protected_commitment + what was promised); ending or amending a protected arrangement, or leaving a protected cohort, needs `documentRef` (409 supporting_document_required). Nothing changes until a DIFFERENT admin approves. 400 reason_required / invalid_request + field, 409 request_already_pending.',
  configure('post'), (req, res) => answer(res, () => svc.createRequest(req.user.sub, body(req)), 201),
  { requestSample: { kind: 'subscription_grant', payload: { subjectType: 'trainer', subjectId: 'usr_x', planVersionId: 'ppv_x', source: 'comp', endsAt: '2027-06-30T21:00:00.000Z' }, reason: 'Pilot agreement' } });
export const partnerCommercialRequestDecision = route('post', '/requests/:id/decision',
  'Admin (`partner_commercial_approve`): `{ decision: approve|reject, note }` (note required to reject). 403 own_request for the person who asked, whoever they are. 409 request_not_pending. If the change can no longer be made the answer is 409 with `stillPending: true` and nothing has changed. The change, the event and the audit row are one transaction.',
  approve('post'), (req, res) => answer(res, () => svc.decide(req.user.sub, req.params.id, body(req))));
export const partnerCommercialRequestWithdraw = route('post', '/requests/:id/withdraw',
  'Admin (`partner_commercial`): take back one\'s own pending request. 403 not_your_request.',
  configure('post'), (req, res) => answer(res, () => svc.withdraw(req.user.sub, req.params.id, body(req))));

export const partnerCommercialCohorts = route('get', '/cohorts',
  'Admin: cohorts with live member and arrangement counts. `{ kinds, partnerTypes, cohorts }`.',
  read('get'), (_req, res) => answer(res, () => svc.listCohorts()));
export const partnerCommercialCohortCreate = route('post', '/cohorts',
  'Admin (`partner_commercial`): define a cohort (key, name, kind, partnerTypes, protected, priority). Adding or removing a member is always a request. 409 cohort_key_taken.',
  configure('post'), (req, res) => answer(res, () => svc.createCohort(req.user.sub, body(req)), 201));
export const partnerCommercialCohortDetail = route('get', '/cohorts/:id',
  'Admin: one cohort, its members (current and past) and its arrangements.',
  read('get'), (req, res) => answer(res, () => svc.cohortDetail(req.params.id)));
export const partnerCommercialCohortUpdate = route('put', '/cohorts/:id',
  'Admin (`partner_commercial`): name, description, partner types, priority, status. `protected` cannot be changed; a protected cohort needs `reason`.',
  configure('put'), (req, res) => answer(res, () => svc.updateCohort(req.user.sub, req.params.id, body(req))));

export const partnerCommercialArrangements = route('get', '/arrangements',
  'Admin: approved commercial arrangements with the dates each runs. Query scope (account|cohort), kind, limit.',
  read('get'), (req, res) => answer(res, () => svc.listArrangements({ scope: text(q(req).scope), kind: text(q(req).kind), limit: q(req).limit })));
export const partnerCommercialOverrides = route('get', '/overrides',
  'Admin: entitlement overrides with their state (scheduled|in_force|expired|revoked). Query state, limit.',
  read('get'), (req, res) => answer(res, () => svc.listOverrides({ state: text(q(req).state), limit: q(req).limit })));
export const partnerCommercialEvents = route('get', '/events',
  'Admin (`partner_plans`, a commercial grant or `audit`): the append-only commercial history, newest first. Query subjectType + subjectId, entityType, kind, limit, cursor.',
  history('get'), (req, res) => answer(res, () => svc.listEvents({ subjectType: text(q(req).subjectType), subjectId: text(q(req).subjectId), entityType: text(q(req).entityType), kind: text(q(req).kind), limit: q(req).limit, cursor: text(q(req).cursor) })));

export const partnerCommercialPartners = route('get', '/partners',
  'Admin: find partners by name, email or phone (q), optionally by partnerType. Each with the plan it resolves to.',
  read('get'), (req, res) => answer(res, () => svc.searchPartners({ q: text(q(req).q), partnerType: text(q(req).partnerType), limit: q(req).limit })));
export const partnerCommercialSimulate = route('get', '/partners/:subjectType/:subjectId',
  'Admin: the entitlement simulator for one partner — billing subject, plan and version, cohorts, arrangements, overrides, every registered feature with its value and source, conflicts, history. Query `at` (another moment) and `previewVersionId` (a draft or other version shown in the plan\'s place). Read-only: nothing is enforced or changed.',
  read('get'), (req, res) => answer(res, () => svc.simulate(req.params.subjectType, req.params.subjectId, { at: text(q(req).at), previewVersionId: text(q(req).previewVersionId) })));
export const partnerCommercialGymBillingOwner = route('get', '/gyms/:gymId/billing-owner',
  'Admin: who is billed for a gym and why (designated | payout_owner | oldest_owner), its owner accounts, and the transfer history. The payout owner is shown for comparison and never changed here.',
  read('get'), (req, res) => answer(res, () => svc.gymBillingOwner(req.params.gymId)));
