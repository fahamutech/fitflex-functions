// Partner monetisation · P5b Commercial Intelligence and isolated observation (owner instructions P5b 2 §6–§8 and 3).
//
// EVERY ROUTE answers 404 feature_disabled unless PARTNER_USAGE_OBSERVATION is on (off). TEST / non-production data only.
// PRODUCTION OBSERVATION IS NOT AUTHORISED: runs are refused outside an allowlisted non-production environment.
// Nothing here changes a plan, price, allowance, charge, invoice, payment, credit, pack, allocation or entitlement.
//
// Who may do what:
//   read, simulate, export                  partner_finance_view | partner_billing | partner_finance_adjust | partner_finance_approve | partner_commercial | partner_commercial_approve
//   draft simulation plans, create runs     partner_commercial
//   pause / kill / complete a run           partner_commercial | partner_billing (one person may always stop)
//   approve or resume a run                 request kinds observation_run_approve / observation_run_resume (two people)
//   remove an ended run's observations      request kind observation_removal (two people; PARTNER_OBSERVATION_REMOVAL, off)
//   collect (one bounded batch)             partner_commercial
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerObservationService as obs, partnerIntelligenceService as intel } from '../src/bootstrap/services.mjs';
import { partnerObservationOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const BASE = '/admin/partner-intelligence';
const enabled = (_req, res, next) => (partnerObservationOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const read = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_finance_view', 'partner_billing', 'partner_finance_adjust', 'partner_finance_approve', 'partner_commercial', 'partner_commercial_approve')]);
const configure = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_commercial')]);
const stop = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_commercial', 'partner_billing')]);
const q = req => req.query || {};
const body = req => (req.body && typeof req.body === 'object' ? req.body : {});

async function answer(res, work) {
  try {
    const out = await work();
    const { status, error, ...rest } = out || {};
    if (error) return res.status(status || 400).json({ error, ...rest });
    if (rest.contentType === 'text/csv') {
      res.setHeader('content-type', 'text/csv; charset=utf-8');
      res.setHeader('content-disposition', `attachment; filename="${rest.filename}"`);
      return res.status(200).send(rest.body);
    }
    return res.status(status || 200).json(rest);
  } catch (err) {
    if (err?.out?.error) { const { error, status, ...rest } = err.out; return res.status(status || 409).json({ error, ...rest }); }
    console.error('[partner-intelligence] failed:', err?.name || 'error');
    return res.status(503).json({ error: 'partner_intelligence_unavailable' });
  }
}
const get = (path, description, guard, work) => ({ created, method: 'get', path: `${BASE}${path}`, description: `PARTNER_USAGE_OBSERVATION. ${description}`, onGuard: guard('get'), onRequest: (req, res) => answer(res, () => work(req)) });
const act = (path, description, guard, work) => ({ created, method: 'post', path: `${BASE}${path}`, description: `PARTNER_USAGE_OBSERVATION. ${description}`, onGuard: guard('post'), onRequest: (req, res) => answer(res, () => work(req, req.user.sub)) });
const FILTERS = 'Filters: dataset (ledger | run:<id>), from, to (at most 92 days; default the last 30), partnerType (gym,trainer,vendor), meterKey.';

export const partnerIntelMetrics = get('/metrics', `Usage distribution per meter: accounts, zero-usage share, total, average, median, P75, P90, P95, max, top-10 % share; unavailable meters marked, never estimated. ${FILTERS}`, read, req => intel.metrics(q(req)));
export const partnerIntelSegments = get('/segments', `Partner type × usage band × coarse size band (meterKey required). ${FILTERS}`, read, req => intel.segments(q(req)));
export const partnerIntelAdoption = get('/adoption', `Partner activity and feature adoption per partner type (gym owners, trainers, vendors): eligible and active accounts, adopting accounts per meter, share of eligible and of active, and two separate distributions (all eligible accounts; active accounts only). Account level only; services.completed excluded with its reason; unavailable meters marked. ${FILTERS}`, read, req => intel.adoption(q(req)));
export const partnerIntelUpgradeCandidates = get('/upgrade-candidates', `Counts of accounts whose usage does not fit the lowest draft tier, protected accounts (protected arrangement or cohort) excluded and counted apart. Simulation only: nobody is listed, contacted or moved. ${FILTERS}`, read, req => intel.upgradeCandidates(q(req)));
export const partnerIntelAllowance = act('/simulate/allowance', `Body { ${FILTERS.replace('Filters: ', '')} includedAllowance, overageRateTzs?, packQuantity?, packPriceTzs?, unitCostTzs?, providerUnitsPerUse?, subscriptionPriceTzs?, discountPercent?, overageExempt?, testTaxRateBps?, complimentaryUnits?, deliveryFailureRatePercent?, adoptionPercent? }: the P5a simulator applied to every account's usage. Simulated excess is not an obligation. Writes nothing.`, read, req => intel.simulateAllowance(body(req)));
export const partnerIntelDraftPlans = get('/draft-plans', 'Draft simulation plans (Basic / Growth / Pro per partner type) with allowances and no price.', read, () => intel.draftPlans());
export const partnerIntelSaveDraftPlan = act('/draft-plans', 'Body { id?, partnerType, tier: basic | growth | pro, name, allowances: { meterKey: units }, note? }: create or edit a draft simulation plan. A price is refused (D-8). Never a real plan.', configure, (req, actor) => intel.saveDraftPlan({ ...body(req), actor }));
export const partnerIntelArchiveDraftPlan = act('/draft-plans/:id/archive', 'Archive a draft simulation plan.', configure, (req, actor) => intel.archiveDraftPlan({ id: req.params.id, actor }));
export const partnerIntelSimulatePlans = act('/simulate/plans', `Body { ${FILTERS.replace('Filters: ', '')} prices?: { draftPlanId: TZS } }: how usage fits each draft plan. Prices are inputs only and are not stored.`, read, req => intel.simulatePlans(body(req)));
export const partnerIntelProviders = get('/provider-validation', 'SMS and WhatsApp: logical messages, estimated billed segments, accepted, delivered, failed, billed-but-non-billable, estimated and actual cost, tariff verification, evidence still needed. Billable publication stays blocked. No provider calls.', read, req => intel.providerValidation(q(req)));
export const partnerIntelAccounting = get('/accounting', 'Simulated, rated, held, invoiced, collected, recognised, deferred, estimated cost, actual cost, contribution kept apart; undecided policy shows "pending".', read, req => intel.accounting(q(req)));
export const partnerIntelExport = get('/export', `Query { report: metrics | segments | accounting | provider_validation | adoption, ...filters }: a CSV of aggregates only with definitions, provenance, period, sample size and assumptions. Audited. ${FILTERS}`, read, req => intel.exportReport({ ...q(req), actor: req.user.sub }));

export const partnerObsRuns = get('/observation/runs', 'Observation runs with their status, limits and record counts, and whether this environment may observe. Production observation is not authorised.', read, () => obs.runs());
export const partnerObsCreateRun = act('/observation/runs', 'Body { name, sources (of comms.sms, comms.whatsapp, comms.push_promotional, comms.campaign, vendor.bulk_import_rows), partnerTypes, accountIds? (≤ 200), startsAt, endsAt (≤ 31 days), samplingBps?, batchSize? (≤ 500), maxRowsPerCall?, statementTimeoutMs? (≤ 5000) }: a draft run. 409 environment_not_allowed outside an allowlisted non-production environment. Approval: request kind observation_run_approve.', configure, (req, actor) => obs.createRun({ ...body(req), actor }));
export const partnerObsPause = act('/observation/runs/:id/pause', 'Pause a run at once (one person). Resuming: request kind observation_run_resume (two people).', stop, (req, actor) => obs.control({ id: req.params.id, action: 'pause', actor }));
export const partnerObsKill = act('/observation/runs/:id/kill', 'Body { reason (≥ 5 characters) }: end a run at once (one person) and destroy its key; its pseudonyms become unlinkable.', stop, (req, actor) => obs.control({ id: req.params.id, action: 'kill', reason: body(req).reason, actor }));
export const partnerObsComplete = act('/observation/runs/:id/complete', 'End a run normally and destroy its key.', stop, (req, actor) => obs.control({ id: req.params.id, action: 'complete', actor }));
export const partnerObsCollect = act('/observation/runs/:id/collect', 'Collect one bounded batch for an approved run inside its window (read-only source reads; observation records only).', configure, req => obs.collect({ id: req.params.id }));
export const partnerObsReconcile = get('/observation/runs/:id/reconciliation', 'Observed records against the source rows read in the same window, per source.', read, req => obs.reconcile({ id: req.params.id }));
export const partnerObsRemoval = get('/observation/runs/:id/removal-preview', 'What removing an ended run would cover, its blockers (switch, environment, database, legal holds) and any completed removal. Read-only.', read, req => obs.removalPreview({ id: req.params.id }));
export const partnerObsRemovals = get('/observation/removals', 'PARTNER_OBSERVATION_REMOVAL. Completed observation removals with their counts, verification and checksum manifest (a checksum, not an archive). Removal itself: request kind observation_removal (two people).', read, () => obs.removals());
export const partnerObsRemovalVerify = get('/observation/removals/:id/verify', 'Re-check a removal now: nothing of the run may be left in the observation store. Read-only.', read, req => obs.verifyRemoval({ id: req.params.id }));
export const partnerObsSnapshot = act('/observation/runs/:id/aggregates', `Keep the run's aggregate statistics (append-only). ${FILTERS}`, configure, (req, actor) => intel.snapshot({ ...body(req), runId: req.params.id, actor }));
