// Partner monetisation · P4c Usage-Based Monetisation (docs/partner-usage-api.md; owner instructions 1 to 4, 2026-12-12).
//
// EVERY ROUTE answers 404 feature_disabled unless PARTNER_USAGE is on (which needs PARTNER_BILLING). The real
// adapters (PARTNER_USAGE_ADAPTERS) and the synthetic adapter (PARTNER_USAGE_SYNTHETIC) have their own switches,
// all off. Every record is a TEST record. Nothing here restricts a partner, charges anyone for real, tops anything
// up or refunds money; usage becomes ordinary P4 charges on TEST invoices.
//
// Who may do what (a maker never checks their own work; commercial changes go through POST /admin/partner-billing/requests):
//   read                                    partner_finance_view | partner_billing | partner_billing_verify | partner_billing_approve | partner_finance_adjust | partner_finance_approve | partner_commercial | partner_commercial_approve
//   create meters, draft meter versions     partner_commercial
//   reserve / confirm / release, synthetic events, periods, reconciliation, exceptions, disputes   partner_billing
//   approved changes (meter publish/retire, rates, allowances, overage authorisation, budgets): request kinds usage_* on the P4 request engine
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerUsageService as usage, partnerPlanService as plans, opsService } from '../src/bootstrap/services.mjs';
import { partnerUsageOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { partnerContract, partnerErrorBody } from '../src/shared/partner-response-contract.mjs';

const created = new Date().toISOString();
const BASE = '/admin/partner-usage';

const enabled = (_req, res, next) => (partnerUsageOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const read = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_finance_view', 'partner_billing', 'partner_billing_verify', 'partner_billing_approve', 'partner_finance_adjust', 'partner_finance_approve', 'partner_commercial', 'partner_commercial_approve')]);
const configure = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_commercial')]);
const operate = method => routeGuard(method, [enabled, requireAuth('admin'), requireAcl('partner_billing')]);
const partner = method => routeGuard(method, [enabled, requireAuth()]);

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
    // A refusal raised inside a transaction carries its own status; anything else is reported by class only.
    if (err?.out?.error) { const { error, status, ...rest } = err.out; return res.status(status || 409).json({ error, ...rest }); }
    console.error('[partner-usage] failed:', err?.name || 'error');
    return res.status(503).json({ error: 'partner_usage_unavailable' });
  }
}
const get = (path, description, guard, work) => ({ created, method: 'get', path: `${BASE}${path}`, description: `PARTNER_USAGE. ${description}`, onGuard: guard('get'), onRequest: (req, res) => answer(res, () => work(req)) });
const act = (path, description, guard, work) => ({ created, method: 'post', path: `${BASE}${path}`, description: `PARTNER_USAGE. ${description}`, onGuard: guard('post'), onRequest: (req, res) => answer(res, () => work(req, req.user.sub)) });

// ── Admin: read ──────────────────────────────────────────────────────────────
export const partnerUsageOverview = get('/overview', 'Counts for the Usage Management Centre (meters, billable meters, events, open exceptions, packs, periods, disputes) and the switches. TEST data.', read, () => usage.overview());
export const partnerUsageRegistry = get('/meters', 'The meter registry: every meter with its versions, implementation status, completion rule, rates and allowances. A meter is never billable merely by existing.', read, () => usage.registry());
export const partnerUsageLedger = get('/events', 'The consumption ledger. Filters: billingAccountId, meterId, meterVersionId, periodId, status, partnerType, from, to (400 invalid_filter), limit. Each event with its allocations, ratings and lifecycle stage.', read, req => usage.ledger(q(req)));
export const partnerUsagePacks = get('/packs', 'Pack balances: purchased, complimentary, consumed, reserved, corrected, expired, remaining. Filters: billingAccountId, status.', read, req => usage.packs(q(req)));
export const partnerUsagePackHistory = get('/packs/:id', 'One pack with its append-only history.', read, req => usage.packHistory(req.params.id));
export const partnerUsagePeriods = get('/periods', 'Usage periods (Africa/Dar_es_Salaam calendar months) with status and close summary. Filters: billingAccountId, status.', read, req => usage.periods(q(req)));
export const partnerUsageLateReviews = get('/late-reviews', 'P5a (owner decision P5A-D1): usage whose month was already closed, waiting for a second person (request kind usage_late_review: approve funds it with its own month\'s allowance, packs and rate; reject records it without charge). Filters: status (pending default | approved | rejected | all), billingAccountId, limit. TEST data.', read, req => usage.lateReviews(q(req)));
export const partnerUsageCapture = get('/capture', 'P5a durable capture health: whether the database capture is on (it follows PARTNER_USAGE and PARTNER_USAGE_ADAPTERS), the outbox backlog per source with its oldest row and most attempts, outcomes, and the sweep cursors. Counts and ids only.', read, () => usage.captureStatus());
export const partnerUsageExceptions = get('/exceptions', 'Reconciliation and allocation exceptions with open counts by kind. Filters: status (open | resolved | all), kind, billingAccountId.', read, req => usage.exceptions(q(req)));
export const partnerUsageDisputes = get('/disputes', 'Usage disputes. Filters: status (open | resolved | all), billingAccountId, limit.', read, req => usage.disputes(q(req)));
export const partnerUsageReport = get('/report', 'Usage report: consumption, funding, packs, rated, held, invoiced and collected kept apart, with definitions. Filters: partnerType, subjectType, subjectId, billingAccountId, meterId, meterVersionId, rateVersionId, planVersionId, addOnVersionId, cohortId, arrangementId, periodId, status, from, to.', read, req => usage.report(q(req)));
export const partnerUsagePreview = get('/preview', 'Query { subjectType, subjectId | billingAccountId, meterKey, quantity, at? }: how that usage would be funded and rated and what it would do to budgets. Writes nothing, blocks nothing.', read, req => usage.preview(q(req)));
export const partnerUsageBalances = get('/accounts/:billingAccountId/balances', 'Allowances, packs, overage cover and rate per meter for one account, now.', read, async (req) => {
  const account = await usage.accountById(req.params.billingAccountId);
  if (!account) return { error: 'not_found', status: 404 };
  return { status: 200, isTestData: true, meters: await usage.balances(account) };
});

// ── Admin: configure (drafts only; publishing is an approved request) ───────
export const partnerUsageCreateMeter = act('/meters', 'Body { key, name, nameSw?, partnerTypes, unit, sourceSystem, sourceEventType, description? }: a new meter identity. Refuses essential operations (409 essential_operation).', configure, (req, actor) => usage.createMeter({ ...body(req), actor }));
export const partnerUsageSaveMeterDraft = act('/meters/:id/versions', 'Body { versionId?, implementationStatus, completionRule, reconciliationPolicy, billable, quantityPrecision, requiresFeature?, operationalCapKey?, reservationMinutes?, decisionRef? }: a new or changed draft version. Publishing it is request kind usage_meter_version_publish. 409 meter_not_reliable when an unreliable meter is marked billable.', configure, (req, actor) => usage.saveMeterDraft({ meterId: req.params.id, versionId: body(req).versionId ?? null, body: body(req), actor }));

// ── Admin: operate ───────────────────────────────────────────────────────────
export const partnerUsageReserve = act('/reservations', 'Body { billingAccountId, meterKey, quantity, reservationKey }: set aside pack units before an operation. Idempotent by reservationKey. 409 insufficient_pack_balance.', operate, (req, actor) => usage.reserve({ ...body(req), actor }));
export const partnerUsageConfirmReservation = act('/reservations/:key/confirm', 'Body { sourceEventId?, occurredAt? }: the operation ran; the units become consumption. Idempotent.', operate, (req, actor) => usage.confirmReservation({ reservationKey: req.params.key, ...body(req), actor }));
export const partnerUsageReleaseReservation = act('/reservations/:key/release', 'The operation did not run; the units go back. Idempotent.', operate, (req, actor) => usage.releaseReservation({ reservationKey: req.params.key, actor }));
export const partnerUsageSynthetic = act('/synthetic-events', 'Needs PARTNER_USAGE_SYNTHETIC. Body { meterKey, sourceEventId, subjectType, subjectId, quantity?, occurredAt?, status? }: a test event for a meter without a reliable source. Never billable.', operate, (req, actor) => usage.recordSynthetic({ ...body(req), actor }));
export const partnerUsageConfirmEvent = act('/events/confirm', 'Body { idempotencyKey, status: verified | non_billable, reason?, confirmedAt?, providerCostTzs? }: a provider confirmation for a pending event. Forward only; a contradiction becomes an exception.', operate, (req, actor) => usage.confirmByKey({ ...body(req), actor }));
export const partnerUsageReviewPeriod = act('/periods/:id/review', 'Put an ended period in review (it can then be closed before its reconciliation window ends).', operate, (req, actor) => usage.reviewPeriod({ periodId: req.params.id, actor }));
export const partnerUsageClosePeriod = act('/periods/:id/close', 'Close a period: rated, undisputed, reconciled usage becomes TEST usage charges on the consolidated draft invoice. Idempotent. 409 period_not_ended | period_in_reconciliation_window.', operate, (req, actor) => usage.closePeriod({ periodId: req.params.id, actor }));
export const partnerUsageReconcile = act('/reconciliation/run', 'Body { billingAccountId?, periodId? }: compare the ledger with its sources, allocations, ratings and charges; open an exception for each difference. Idempotent.', operate, req => usage.reconcile(body(req)));
export const partnerUsageResolveException = act('/exceptions/:id/resolve', 'Body { resolution (≥ 5 characters) }: record how an exception was dealt with. Changes no financial record.', operate, (req, actor) => usage.resolveException({ id: req.params.id, resolution: body(req).resolution, actor }));
export const partnerUsageRaiseDispute = act('/disputes', 'Body { eventId, disputedQty?, reason, note?, supportingRef? }: raise a dispute for a partner. Holds the event\'s uninvoiced ratings. Deciding it is request kind usage_correction.', operate, (req, actor) => usage.raiseDispute({ ...body(req), actor, role: 'admin' }));
export const partnerUsageReviewDispute = act('/disputes/:id/review', 'Body { note? }: mark a dispute under review.', operate, (req, actor) => usage.reviewDispute({ id: req.params.id, note: body(req).note, actor }));
// P5b I2 §3–§4: capture kill switch (one person stops, two resume: request kind usage_capture_resume), dead-letter replay
// (request kind usage_outbox_replay), late-review age alerts (BL-51; records only, never sent).
export const partnerUsageKillCapture = act('/capture/kill', 'P5b. Body { reason (≥ 5 characters) }: stop database capture at once, whatever the server switches say. The switch log records the boundary time. Resuming needs two people (request kind usage_capture_resume).', operate, (req, actor) => usage.killCapture({ reason: body(req).reason, actor }));
export const partnerUsageAlerts = get('/alerts', 'P5b (BL-51). Monitoring alert records (late-review age). Filters: status (open, default | all), kind, limit. Alerts are never sent to anyone.', read, req => usage.alerts(q(req)));
export const partnerUsageAcknowledgeAlert = act('/alerts/:id/acknowledge', 'P5b (BL-51). Mark an alert seen. 404 not_found_or_acknowledged.', operate, (req, actor) => usage.acknowledgeAlert({ id: req.params.id, actor }));
export const partnerUsageSetMonitor = act('/monitor', 'P5b (BL-51). Body { key: late_review_age, thresholdDays: [1..365] (at most 5) }: alert thresholds. None are set by default.', operate, (req, actor) => usage.setMonitor({ key: body(req).key, thresholdDays: body(req).thresholdDays, actor }));
// P5c gate (BL-53 follow-up): read-only check of the running overage totals; a difference opens an alert (never sent)
// and the cap check stops trusting that total until two people repair it (request kind usage_overage_use_repair).
export const partnerUsageOverageReconcile = act('/overage/reconcile', 'P5c gate. Body { billingAccountId? }: compare every running overage total with an exact recount in one snapshot. Changes no total; each difference opens one alert. 503 reconciliation_unavailable before the migration.', operate, (req, actor) => usage.reconcileOverage({ actor, billingAccountId: body(req).billingAccountId ?? null }));
export const partnerUsageOverageAlerts = get('/overage/alerts', 'P5c gate. Overage total mismatch alerts. Filters: status (open, default | all), billingAccountId, limit. Never sent to anyone.', read, req => usage.overageAlerts(q(req)));
export const partnerUsageSweep = act('/jobs/run', 'Run the usage job now (adapters, expired reservations and packs, periods to review, reconciliation). Idempotent.', operate, () => usage.sweep());

// ── The partner's own usage (contracts only; screens come in P6) ────────────
async function own(req, res, work) {
  try {
    const subject = await plans.subjectOf(req.user);
    if (subject?.error) return res.status(subject.status || 403).json({ error: subject.error });
    // Only the billed partner themself (gym owner, trainer, vendor): staff see no usage.
    if (!subject.self) return res.status(403).json({ error: 'acl_forbidden' });
    const account = await usage.ownAccount(subject);
    // P6.1 §4: partner answers pass the partner response contract (no reviewer, request or account identifiers).
    return answer(res, async () => { const o = await work(subject, account); return o?.error ? partnerErrorBody(o) : partnerContract(o, 'usage'); });
  } catch (err) {
    console.error('[partner-usage] failed:', err?.name || 'error');
    return res.status(503).json({ error: 'partner_usage_unavailable' });
  }
}
const mineRoute = (method, path, description, work) => ({ created, method, path: `/partner/usage${path}`, description: `PARTNER_USAGE. ${description}`, onGuard: partner(method), onRequest: (req, res) => own(req, res, (subject, account) => work(req, subject, account)) });
export const partnerOwnUsage = mineRoute('get', '', 'The caller\'s own usage summary: per meter allowances, packs, overage cover and rate; pack balances; periods; alerts; budgets; overage authorisations; disputes. TEST data.', (req, subject) => usage.mine(subject));
export const partnerOwnUsageHistory = mineRoute('get', '/events', 'The caller\'s own consumption history. Filters: meterId, periodId, status, from, to, limit.', (req, subject, account) => (account ? usage.ledger({ ...q(req), billingAccountId: account.id }) : { status: 200, isTestData: true, rows: [] }));
export const partnerOwnUsagePreview = mineRoute('get', '/preview', 'Query { meterKey, quantity }: what that usage would cost the caller. Writes nothing.', (req, subject, account) => (account ? usage.preview({ billingAccountId: account.id, meterKey: q(req).meterKey, quantity: q(req).quantity }) : { error: 'not_found', status: 404 }));
export const partnerOwnUsageDispute = mineRoute('post', '/disputes', 'Body { eventId, disputedQty?, reason, note?, supportingRef? }: dispute one of the caller\'s own usage events. 404 for anyone else\'s.', (req, subject, account) => (account ? usage.raiseDispute({ ...body(req), billingAccountId: account.id, actor: req.user.sub, role: 'partner' }) : { error: 'not_found', status: 404 }));
// P4C-D2: an overage authorisation is recorded by an administrator from the partner's written authorisation. The partner
// route exists behind the self-service switch (off) and only ever creates a pending request for a second person.
export const partnerOwnOverageRequest = mineRoute('post', '/overage-authorizations', 'Needs PARTNER_ADDONS_SELF_SERVICE (off): 404 self_service_disabled. Overage is authorised by an administrator from the partner\'s written authorisation.', async (req, subject, account) => {
  // P6.1 §3: asking for postpaid usage is a commercial commitment: explicit billing authority only.
  const a = typeof plans.commercialAuthorityOf === 'function' ? await plans.commercialAuthorityOf(subject) : { authorised: true };
  // OD-1 (24 Dec 2026): usage-scoped authority is enough here: usage is funded only at gyms designated to this account.
  if (!a.authorised && !a.scope?.usageOnly) return { error: a.reason, status: 409 };
  // Security re-review H-2: only the named fields; the account is always the caller's own.
  const b = body(req);
  const out = await usage.requestOwnOverage({ subject, account, capTzs: b.capTzs, expiresAt: b.expiresAt, meterId: b.meterId ?? null, actor: req.user.sub });
  // Independent re-review M-2: the partner learns that the request is with FitFlex, not its internal request id.
  if (out?.error || !out?.request) return out;
  return { status: out.status ?? 200, request: { status: out.request.status, summary: out.request.summary ?? null } };
});

// ── Scheduled ────────────────────────────────────────────────────────────────
export const partnerUsageJob = {
  created, rule: '17 * * * *', // hourly at :17
  description: 'Partner usage (TEST): read the adapters, expire reservations and packs, put ended periods in review, reconcile. Does nothing unless PARTNER_USAGE and PARTNER_BILLING_JOBS are on.',
  onJob: async () => {
    if (!partnerUsageOn()) return;
    try { await opsService.runJob('partner-usage'); } catch (err) { console.error('[partner-usage] job failed:', err?.name || 'error'); }
  },
};
