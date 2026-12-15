// Partner monetisation · P5a Cost and Margin (BL-43; docs/partner-usage-api.md, "P5a costs"; owner instruction 3 of 4,
// 2026-12-15).
//
// EVERY ROUTE answers 404 feature_disabled unless PARTNER_USAGE_COSTS is on (which needs PARTNER_USAGE). Every record is
// a TEST record. No provider is called, no real tariff is assumed, nothing is charged, invoiced, paid or passed on.
//
// Who may do what (a maker never checks their own work; rates and corrections go through POST /admin/partner-billing/requests):
//   read                                  partner_finance_view | partner_billing | partner_billing_verify | partner_billing_approve | partner_finance_adjust | partner_finance_approve | partner_commercial | partner_commercial_approve
//   providers, services, draft rates      partner_commercial
//   estimates, statements (test fixtures), reconciliation runs    partner_billing
//   simulator                             any reader (writes nothing)
//   approved changes: cost_rate_publish, cost_rate_retire (partner_commercial → partner_commercial_approve);
//                     cost_reconciliation_resolve (partner_finance_adjust → partner_finance_approve)
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerCostService as costs } from '../src/bootstrap/services.mjs';
import { partnerCostsOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const BASE = '/admin/partner-costs';

const enabled = (_req, res, next) => (partnerCostsOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const read = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_finance_view', 'partner_billing', 'partner_billing_verify', 'partner_billing_approve', 'partner_finance_adjust', 'partner_finance_approve', 'partner_commercial', 'partner_commercial_approve')]);
const configure = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_commercial')]);
const operate = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_billing')]);

const q = req => req.query || {};
const body = req => (req.body && typeof req.body === 'object' ? req.body : {});

async function answer(res, work) {
  try {
    const out = await work();
    if (out?.error) {
      const { error, status, ...rest } = out;
      return res.status(status || 400).json({ error, ...rest });
    }
    const { status, ...rest } = out || {};
    return res.status(status || 200).json(rest);
  } catch (err) {
    if (err?.out?.error) { const { error, status, ...rest } = err.out; return res.status(status || 409).json({ error, ...rest }); }
    console.error('[partner-costs] failed:', err?.name || 'error');
    return res.status(503).json({ error: 'partner_costs_unavailable' });
  }
}
const get = (path, description, guard, work) => ({ created, method: 'get', path: `${BASE}${path}`, description: `PARTNER_USAGE_COSTS. ${description}`, onGuard: guard('get'), onRequest: (req, res) => answer(res, () => work(req)) });
const act = (path, description, guard, work) => ({ created, method: 'post', path: `${BASE}${path}`, description: `PARTNER_USAGE_COSTS. ${description}`, onGuard: guard('post'), onRequest: (req, res) => answer(res, () => work(req, req.user.sub)) });

// ── Read ─────────────────────────────────────────────────────────────────────
export const partnerCostsOverview = get('/overview', 'Counts for the Cost and Margin section (providers, services, approved / draft / unverified rates, cost events, statements, open differences, pending requests) and the switch. TEST data.', read, () => costs.overview());
export const partnerCostsProviders = get('/providers', 'Providers with their services. TEST data.', read, () => costs.providers());
export const partnerCostsServices = get('/services', 'Provider services (filter providerId).', read, req => costs.services(q(req)));
export const partnerCostsRates = get('/rates', 'Cost rate versions (filters serviceId, status). An approved version never changes.', read, req => costs.rates(q(req)));
export const partnerCostsLedger = get('/ledger', 'The cost ledger: estimates, actuals and corrections (filters serviceId, billingAccountId, kind, category, usageEventId). Append-only.', read, req => costs.costLedger(q(req)));
export const partnerCostsStatements = get('/statements', 'Provider statements entered as TEST fixtures (filter providerId).', read, req => costs.statements(q(req)));
export const partnerCostsItems = get('/reconciliation/items', 'Reconciliation differences with open counts by kind. Filters status (open default | resolved | all), kind.', read, req => costs.reconciliationItems(q(req)));
export const partnerCostsMargin = get('/margin', 'Margin for one EAT month (month=YYYY-MM; filters billingAccountId or subjectType + subjectId (looked up, never created), partnerType). Each figure carries its definition; invoiced, collected and recognised are kept apart; estimates are never an expense.', read, req => costs.margin(q(req)));
export const partnerCostsRequests = get('/requests', 'Cost requests (cost_rate_publish, cost_rate_retire, cost_reconciliation_resolve); filter status.', read, req => costs.requests(q(req)));
export const partnerCostsAudit = get('/audit', 'Audit history of the cost registry and reconciliation.', read, req => costs.auditHistory(q(req)));
export const partnerCostsSimulate = act('/simulate', 'Read-only pricing simulator. Body: partners?, subscriptionPriceTzs?, includedAllowance?, packQuantity?, packPriceTzs?, packsBought?, complimentaryUnits?, overageRateTzs?, unitCostTzs, providerUnitsPerUse?, expectedUses, deliveryFailureRatePercent?, nonBillableUses?, discountPercent?, overageExempt?, testTaxRateBps?, marginWarnBelowPercent?. Writes nothing; creates no obligation.', read, req => costs.simulate(body(req)));

// ── Configure (drafts only; publishing needs a second person) ───────────────
export const partnerCostsCreateProvider = act('/providers', 'Body { key, name, channel, note? }.', configure, (req, actor) => costs.createProvider({ ...body(req), actor }));
export const partnerCostsCreateService = act('/services', 'Body { providerId, key, name, meterId?, unit, pricingCategory, currency? }. One active service per provider and meter.', configure, (req, actor) => costs.createService({ ...body(req), actor }));
export const partnerCostsDraftRate = act('/rates', 'Body { serviceId, unitCost, currency?, basis (fixture | quote | contract | statement_derived), tariffVerified?, reference?, note? }: a DRAFT. Publish with request kind cost_rate_publish.', configure, (req, actor) => costs.draftRate({ ...body(req), actor }));

// ── Operate (test fixtures and runs) ─────────────────────────────────────────
export const partnerCostsEstimate = act('/estimates/run', 'Body { from?, to? }: estimate costs from the usage ledger at the approved rates in force. Idempotent.', operate, (req, actor) => costs.estimateCosts({ ...body(req), actor }));
export const partnerCostsRecordStatement = act('/statements', 'Body { providerId, reference, periodStart, periodEnd, currency?, lines: [{ serviceKey, providerReference?, sourceRef?, quantity, amount, occurredAt? }] }: a TEST fixture. Any other field is refused (no raw payloads).', operate, (req, actor) => costs.recordStatement({ ...body(req), actor }));
export const partnerCostsReconcile = act('/statements/:id/reconcile', 'Compare one statement with the usage ledger and the estimates; record actual costs and open one item per difference. Idempotent.', operate, (req, actor) => costs.reconcileStatement({ statementId: req.params.id, actor }));
