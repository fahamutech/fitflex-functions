// Partner monetisation · P3 Shadow Enforcement and Commercial Intelligence (docs/partner-shadow-api.md;
// parent repo docs/plans/partner-monetisation-assessment-2026-11-29.md §8C, owner authorisation 2026-11-30).
//
// 1. WATCHERS. One per line of SHADOW_MAP (src/shared/partner-shadow-map.mjs), mounted beside the existing
//    routes. A watcher calls next() at once, decides nothing, and records what happened only after the route
//    has answered. No existing route file is changed and no response can be altered or refused here.
//    Off unless PARTNER_PLANS is set AND PARTNER_PLANS_ENFORCE is shadow (or enforce, which this phase treats
//    as shadow). With either off a watcher does nothing at all.
// 2. INSIGHTS for admins (PARTNER_COMMERCIAL): overview, feature adoption, impact of a plan version, an
//    illustrative revenue calculation, the observations themselves, the default-plan comparison, exports.
// 3. A daily job that clears detailed observations after the retention period (daily totals are kept).
//
// Nothing is charged. Nothing is restricted. `actualRestrictions` is always 0.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerShadowService as svc, partnerCommercialService as commercial, opsService } from '../src/bootstrap/services.mjs';
import { partnerCommercialOn, partnerPlansOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { SHADOW_MAP } from '../src/shared/partner-shadow-map.mjs';
import { csvDocument } from '../src/shared/csv-export.mjs';

const created = new Date().toISOString();
const BASE = '/admin/partner-commercial';

// ── 1. Watchers ──────────────────────────────────────────────────────────────
// Route-exact (method and path), so a watcher on POST /owner/gyms never sees PUT /owner/gyms/:gymId.
const watchers = Object.fromEntries(SHADOW_MAP.map((entry, i) => [
  `partnerShadowWatch${String(i).padStart(2, '0')}`,
  { created, path: entry.path, description: `Shadow observation of ${entry.feature} on ${entry.method.toUpperCase()} ${entry.path}. Records only; never changes the response.`, onGuard: routeGuard(entry.method, svc.watcher(entry)) },
]));
export const {
  partnerShadowWatch00, partnerShadowWatch01, partnerShadowWatch02, partnerShadowWatch03, partnerShadowWatch04, partnerShadowWatch05, partnerShadowWatch06,
  partnerShadowWatch07, partnerShadowWatch08, partnerShadowWatch09, partnerShadowWatch10, partnerShadowWatch11, partnerShadowWatch12, partnerShadowWatch13,
  partnerShadowWatch14, partnerShadowWatch15, partnerShadowWatch16, partnerShadowWatch17, partnerShadowWatch18, partnerShadowWatch19, partnerShadowWatch20,
  partnerShadowWatch21, partnerShadowWatch22, partnerShadowWatch23, partnerShadowWatch24, partnerShadowWatch25, partnerShadowWatch26, partnerShadowWatch27,
  partnerShadowWatch28, partnerShadowWatch29, partnerShadowWatch30, partnerShadowWatch31, partnerShadowWatch32, partnerShadowWatch33, partnerShadowWatch34,
} = watchers;
/** How many watchers this file exports; a spec checks it equals SHADOW_MAP.length so none is left unmounted. */
export const SHADOW_WATCHERS_EXPORTED = 35;

// ── 2. Insights ──────────────────────────────────────────────────────────────
const enabled = (_req, res, next) => (partnerCommercialOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const read = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_plans', 'partner_commercial', 'partner_commercial_approve')]);
const q = req => req.query || {};
const text = v => (typeof v === 'string' ? v : undefined);
const filterOf = req => ({ from: text(q(req).from), to: text(q(req).to), partnerType: text(q(req).partnerType), cohortId: text(q(req).cohortId), featureKey: text(q(req).featureKey), subjectId: text(q(req).subjectId), gymId: text(q(req).gymId), outcome: text(q(req).outcome), versionId: text(q(req).versionId), limit: q(req).limit });
async function answer(res, work) {
  try {
    const out = await work();
    if (out?.error) { const { error, status, ...rest } = out; return res.status(status || 400).json({ error, ...rest }); }
    return res.json(out);
  } catch (err) {
    console.error('[partner-shadow] report failed:', err?.message);
    return res.status(503).json({ error: 'partner_insights_unavailable' });
  }
}
const route = (method, path, description, onRequest) => ({ created, method, path: `${BASE}${path}`, description, onGuard: read(method), onRequest });

export const partnerInsightsOverview = route('get', '/insights/overview',
  'Admin: shadow overview. Query from, to (YYYY-MM-DD, default the last 30 days), partnerType, cohortId. `{ range, mode, maxMode: "shadow", totals: { partners, observedPartners, activePartners, partnersUsingPremium, partnersOverBasicLimits, partnersProtected, hypotheticalRestrictions, actualRestrictions: 0, unresolvedObservations }, byPartnerType, byCohort, registry, health }`.',
  (req, res) => answer(res, () => svc.overview(filterOf(req))));
export const partnerInsightsAdoption = route('get', '/insights/adoption',
  'Admin: per feature — distinct partners, uses, repeat partners, trend (earlier/later half of the range), use by partner type, outcomes, limit use. Query from, to, partnerType, cohortId, featureKey.',
  (req, res) => answer(res, () => svc.adoption(filterOf(req))));
export const partnerInsightsImpact = route('get', '/insights/impact',
  'Admin: if every partner of that type were on the given plan version (a draft is fine) — who keeps what they use, who would need more and why, protected commitments, conflicts. Query versionId (required), from, to, cohortId. Reads only: no plan is changed.',
  (req, res) => answer(res, () => svc.impact(filterOf(req))));
export const partnerInsightsRevenue = {
  created, method: 'post', path: `${BASE}/insights/revenue`,
  description: 'Admin: an ILLUSTRATIVE calculation. Body `{ tiers: [{ versionId, monthlyPriceTzs }], conversionPct, from?, to?, cohortId? }`. Each partner is counted once, for the lowest tier that covers what they hold and use. Prices are used for this answer only and stored nowhere. `{ estimateOnly: true, actualRevenueTzs: 0, byPartnerType, estimatedMonthlyTzs, estimatedAnnualTzs, notes }`. A calculation: it writes nothing.',
  requestSample: { tiers: [{ versionId: 'pplan_gym_sim_basic_v1', monthlyPriceTzs: 0 }, { versionId: 'pplan_gym_sim_growth_v1', monthlyPriceTzs: 50000 }], conversionPct: 20 },
  onGuard: read('post'),
  onRequest: (req, res) => answer(res, () => svc.revenue(req.body && typeof req.body === 'object' ? req.body : {})),
};
export const partnerInsightsObservations = route('get', '/insights/observations',
  'Admin: the recorded observations, newest first, to check a report against its source. Query from, to, partnerType, featureKey, subjectId, gymId, outcome, limit (max 1000). No request content is ever stored.',
  (req, res) => answer(res, () => svc.observations(filterOf(req))));
export const partnerInsightsDefaultPlans = route('get', '/insights/default-plans',
  'Admin: for each partner type, the explicit default plan version next to the "everything" version it replaced, feature by feature. `{ comparisons: [{ partnerType, beforeVersion, afterVersion, usesWildcard, features, lost, gained }], preserved }`. `lost` must be empty.',
  (_req, res) => answer(res, () => svc.defaultPlanComparison()));
export const partnerEnforcementRules = route('get', '/enforcement-rules',
  'Admin: enforcement rules with their state, the server ceiling and the order of precedence. Rules are created and ended by approved requests (enforcement_rule_set, enforcement_rule_end). The most a rule can be is shadow.',
  (_req, res) => answer(res, () => commercial.listRules()));

const EXPORTS = {
  adoption: async (f) => { const r = await svc.adoption(f); return r.error ? r : { name: 'feature-adoption', header: ['feature', 'key', 'type', 'availability', 'partners', 'uses', 'repeat_partners', 'earlier_half', 'later_half', 'partners_over_limit'], rows: r.features.map(x => [x.nameEn, x.key, x.type, x.availability, x.partners, x.uses, x.repeatPartners, x.trend.earlier, x.trend.later, x.limit?.partnersOver ?? '']), range: r.range }; },
  impact: async (f) => { const r = await svc.impact(f); return r.error ? r : { name: `impact-${r.version.planKey}-v${r.version.version}`, header: ['partner', 'subject_type', 'status', 'features_affected', 'cohorts', 'protected_commitment', 'own_plan'], rows: r.partners.map(p => [p.name, p.subjectType, p.status, p.affected.map(a => `${a.key}${a.limit !== null && a.limit !== undefined ? ` (${a.quantity}/${a.limit})` : ''}`).join('; '), p.cohorts.join('; '), p.hasProtectedCommitment, p.ownPlan ?? '']), range: r.range }; },
  observations: async (f) => { const r = await svc.observations({ ...f, limit: 1000 }); return r.error ? r : { name: 'shadow-observations', header: ['at', 'partner_type', 'subject_id', 'gym_id', 'feature', 'kind', 'outcome', 'reason', 'plan', 'plan_version', 'quantity', 'limit'], rows: r.items.map(o => [o.at, o.partnerType, o.subjectId, o.gymId ?? '', o.featureKey, o.kind, o.outcome, o.reason ?? '', o.planKey ?? '', o.planVersion ?? '', o.quantity ?? '', o.limitValue ?? '']), range: r.range }; },
};
export const partnerInsightsExport = {
  created, method: 'get', path: `${BASE}/insights/export`,
  description: 'Admin: a report as a CSV file. Query report (adoption | impact | observations) and that report\'s own filters. text/csv; charset=utf-8, attachment. The first row says the figures are a simulation.',
  onGuard: read('get'),
  onRequest: async (req, res) => {
    try {
      const make = EXPORTS[text(q(req).report)];
      if (!make) return res.status(400).json({ error: 'invalid_filter', field: 'report' });
      const out = await make(filterOf(req));
      if (out.error) { const { error, status, ...rest } = out; return res.status(status || 400).json({ error, ...rest }); }
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', `attachment; filename="fitflex-${out.name}_${out.range.from}_${out.range.to}.csv"`);
      res.set('Access-Control-Expose-Headers', 'Content-Disposition');
      return res.send(csvDocument(out.header, out.rows));
    } catch (err) {
      console.error('[partner-shadow] export failed:', err?.message);
      return res.status(503).json({ error: 'partner_insights_unavailable' });
    }
  },
};

// ── Observation health (P4c slice 0, BL-34) ──────────────────────────────────
export const partnerShadowHealth = {
  created, rule: '7 * * * *', // hourly at :07
  description: 'Partner shadow observations: raise an operations exception (emailed by the staff alert job) when failures today reach PARTNER_SHADOW_FAILURE_ALERT. Does nothing while PARTNER_PLANS is off.',
  onJob: async () => {
    if (!partnerPlansOn()) return;
    try { await opsService.runJob('partner-shadow-health'); } catch (err) { console.error('[partner-shadow] health check failed:', err?.name || 'error'); }
  },
};

// ── 3. Retention ─────────────────────────────────────────────────────────────
export const partnerShadowRetention = {
  created, rule: '50 21 * * *', // every day 21:50 UTC = 00:50 EAT
  description: 'Partner shadow observations: remove detailed rows older than the retention period (90 days). Daily totals are kept. Does nothing while PARTNER_PLANS is off.',
  onJob: async () => {
    if (!partnerPlansOn()) return;
    try {
      const r = await svc.retention();
      if (r.removed) console.log(`[partner-shadow] retention removed=${r.removed} before=${r.cutoff}`);
    } catch (err) {
      console.error('[partner-shadow] retention failed:', err?.message);
    }
  },
};
