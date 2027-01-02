// Partner monetisation · P4c Usage-Based Monetisation (owner instructions 1 to 4, 2026-12-12; docs/partner-usage-api.md).
//
// TEST ONLY AND NON-ENFORCING. Every row this service writes is a TEST row (database checks). It never restricts an
// operation, never charges a real partner, never tops anything up, never collects or refunds money. It reuses the P4
// billing engine: usage becomes an ordinary PartnerCharge (source `usage`) on a consolidated invoice, paid through the
// same verified-and-approved payment notices, and every commercial change is a two-person request on the same engine.
//
// The ledger is authoritative for consumption: append-only, one row per source event (deterministic idempotency key),
// and a correction is a new row. P3 shadow observations are never read here.
//
// Never metered (P4c 2 §10): authentication, security, KYC, check-in, existing order fulfilment, settlement, refunds,
// and access to a partner's own existing data. The meter registry refuses those sources outright.
import {
  idempotencyKey, usageMonth, monthLabel, closesAt as periodClosesAt, planAllocation, rateAmount, percentOf, budgetPosition, normaliseMeterVersion,
  validMeterKey, validCode, toMilli, fromMilli, UNLIMITED, ALLOWANCE_SOURCES, ALLOWANCE_PERIODS, DISPUTE_REASONS, DEFAULT_WARN_AT, RATING_MODELS,
  USAGE_CONFIG_KINDS, EVENT_LIFECYCLE, smsSegments, spendInBasis, capAtListPrice,
} from '../shared/partner-usage.mjs';
import { PARTNER_TYPE_OF_SUBJECT_TYPE, SUBJECT_TYPES, PARTNER_TYPES } from '../shared/partner-plans.mjs';
import { arrangementIsLive } from '../shared/partner-commercial.mjs';
import { decideCharge, tzs } from '../shared/partner-billing.mjs';
import { capabilityCap, OPERATION_CAPS } from '../shared/operational-caps.mjs';
import { dateFilterError, parseDateFilter } from '../shared/date-filters.mjs';
import { safeErrorCode } from '../shared/safe-error.mjs';
import { partnerUsageOn, partnerUsageAdaptersOn, partnerUsageSyntheticOn, partnerAddOnsSelfServiceOn } from '../shared/feature-flags.mjs';

/** Sources that must never be metered as premium usage. */
export const ESSENTIAL_SOURCES = Object.freeze(['auth', 'security', 'kyc', 'checkin', 'orders', 'settlement', 'refunds', 'partner_data', 'payments']);
const LIVE_ADDON = ['active', 'grace'];
const DONE_MESSAGE = ['sent', 'delivered', 'opened', 'clicked'];
/** P5a: meters whose provider-billed quantity cannot be verified today (no segment or cost figure from the provider). */
const UNVERIFIED_QUANTITY_METERS = Object.freeze(['comms.sms', 'comms.whatsapp']);
// P5c entry gate (CIC traceability): metrics that are never billable, whatever a later version says. services.completed
// records add-on services already paid as the service itself; billing it would charge the same delivery twice.
export const NEVER_BILLABLE_METERS = Object.freeze(['services.completed']);
/** P5a: a campaign meter and the message meters it drives; never both billable (no double charge for one campaign). */
const CAMPAIGN_OR_MESSAGE = Object.freeze(['comms.campaign', 'comms.sms', 'comms.whatsapp', 'comms.push_promotional']);

export function createPartnerUsageService({ db, plans, billing, usageOn = partnerUsageOn, adaptersOn = partnerUsageAdaptersOn, syntheticOn = partnerUsageSyntheticOn, selfServiceOn = partnerAddOnsSelfServiceOn, logger = console, now: clock = null, registerKinds = true, overageSum = 'running' }) {
  const { event: billingEvent, audit, run, refuse, fail, uid, iso, n, str, when, pageSize, policyAt, taxPolicyFor, accountFrom, ensureAccount, createCharge, draftOrJoin, accountViews, flags, SYSTEM } = billing.internals;
  // A clock can be given (specs close a month without waiting for it); the request handlers are registered by the main instance only.
  const now = clock || billing.internals.now;
  const off = () => fail('feature_disabled', 404);
  // A repeated keyed event is skipped by the database (ON CONFLICT DO NOTHING). Never catch an error inside a transaction:
  // Postgres aborts the transaction and the commit silently becomes a rollback.
  const onceEvent = (trx, e) => billingEvent(trx, e).onConflict('dedupeKey').ignore();
  const num = v => (v == null ? null : Number(v));
  /** A date or now: null/absent → now; unparseable → undefined (the caller refuses). */
  const dateOr = (v, fallback) => { const d = when(v); return d === null ? fallback : d; };
  /**
   * P5a: every change to one account's usage, periods, packs and spending runs under ONE lock per account (taken first,
   * re-entrant inside a transaction). Account-wide caps are shared by several meters, so a lock per meter was not enough
   * (P5A-X2); a period close and an event for that account can no longer interleave either (Instruction 2 §7).
   */
  const lockAccount = (trx, accountId) => trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`partner_usage_account:${accountId}`]);

  // ── Registry ──────────────────────────────────────────────────────────────
  const meterShape = m => ({ id: m.id, key: m.key, name: m.name, nameSw: m.nameSw ?? null, partnerTypes: m.partnerTypes, unit: m.unit, sourceSystem: m.sourceSystem, sourceEventType: m.sourceEventType, description: m.description ?? null, status: m.status });
  const versionShape = v => ({
    id: v.id, meterId: v.meterId, version: v.version, status: v.status, implementationStatus: v.implementationStatus, completionRule: v.completionRule,
    quantityPrecision: v.quantityPrecision, aggregation: v.aggregation, reconciliationPolicy: v.reconciliationPolicy, billable: v.billable === true,
    requiresFeature: v.requiresFeature ?? null, operationalCapKey: v.operationalCapKey ?? null, operationalCap: v.operationalCapKey ? (OPERATION_CAPS.find(c => c.key === v.operationalCapKey)?.cap ?? capabilityCap(v.operationalCapKey) ?? null) : null,
    reservationMinutes: v.reservationMinutes, effectiveFrom: iso(v.effectiveFrom), effectiveTo: iso(v.effectiveTo), decisionRef: v.decisionRef ?? null,
    createdBy: v.createdBy, approvedBy: v.approvedBy ?? null, approvedAt: iso(v.approvedAt), isTest: true,
  });
  const inForce = (q, at) => q.where('status', 'approved').where('effectiveFrom', '<=', at).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at));
  async function meterByKey(key, q = db) { return q('PartnerUsageMeter').where({ key: String(key || '') }).first(); }
  async function versionAt(meterId, at, q = db) { return inForce(q('PartnerUsageMeterVersion').where({ meterId }), at).orderBy('version', 'desc').first(); }
  async function rateAt(meterId, at, q = db) {
    return q('PartnerUsageRateVersion').where({ meterId }).where('effectiveFrom', '<=', at).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at)).orderBy('version', 'desc').first();
  }

  async function registry() {
    if (!usageOn()) return off();
    const at = now();
    const [meters, versions, rates, allowances] = await Promise.all([
      db('PartnerUsageMeter').orderBy('key'), db('PartnerUsageMeterVersion').orderBy([{ column: 'meterId' }, { column: 'version', order: 'desc' }]),
      db('PartnerUsageRateVersion').orderBy([{ column: 'meterId' }, { column: 'version', order: 'desc' }]), db('PartnerUsageAllowance').where({ status: 'approved' }),
    ]);
    const live = v => v.status === 'approved' && new Date(v.effectiveFrom) <= at && (!v.effectiveTo || new Date(v.effectiveTo) > at);
    return {
      status: 200, isTestData: true, ratingModels: RATING_MODELS, essentialSources: ESSENTIAL_SOURCES, allowanceSources: ALLOWANCE_SOURCES, allowancePeriods: ALLOWANCE_PERIODS,
      meters: meters.map((m) => {
        const mine = versions.filter(v => v.meterId === m.id);
        const current = mine.find(live) ?? null;
        return {
          ...meterShape(m), currentVersion: current ? versionShape(current) : null, versions: mine.map(v => ({ ...versionShape(v), inForce: live(v) })),
          billable: current?.billable === true,
          rates: rates.filter(r => r.meterId === m.id).map(r => ({ id: r.id, version: r.version, model: r.model, unitPriceTzs: n(r.unitPriceTzs), effectiveFrom: iso(r.effectiveFrom), effectiveTo: iso(r.effectiveTo), inForce: new Date(r.effectiveFrom) <= at && (!r.effectiveTo || new Date(r.effectiveTo) > at) })),
          allowances: allowances.filter(a => a.meterId === m.id).map(allowanceShape),
        };
      }),
    };
  }
  const allowanceShape = a => ({ id: a.id, meterId: a.meterId, sourceType: a.sourceType, sourceId: a.sourceId, quantity: num(a.quantity), unlimited: num(a.quantity) === UNLIMITED, period: a.period, priority: a.priority, effectiveFrom: iso(a.effectiveFrom), effectiveTo: iso(a.effectiveTo), status: a.status, requestId: a.requestId ?? null });

  /** A new meter: identity only. It measures nothing billable until a version says so and a second person approves it. */
  async function createMeter({ key, name, nameSw, partnerTypes, unit, sourceSystem, sourceEventType, description, actor }) {
    if (!usageOn()) return off();
    if (!validMeterKey(key)) return fail('invalid_field', 400, { field: 'key' });
    const title = str(name, 120);
    if (!title) return fail('invalid_field', 400, { field: 'name' });
    if (!Array.isArray(partnerTypes) || !partnerTypes.length || partnerTypes.some(t => !PARTNER_TYPES.includes(t))) return fail('invalid_field', 400, { field: 'partnerTypes' });
    if (!validCode(unit)) return fail('invalid_field', 400, { field: 'unit' });
    if (!validCode(sourceSystem) || !validCode(sourceEventType)) return fail('invalid_field', 400, { field: 'sourceSystem' });
    if (ESSENTIAL_SOURCES.includes(sourceSystem)) return fail('essential_operation', 409, { hint: 'Essential operations are never metered.' });
    return run(async (trx) => {
      const id = uid('pum');
      const rows = await trx('PartnerUsageMeter').insert({ id, key, name: title, nameSw: str(nameSw, 120), partnerTypes: [...new Set(partnerTypes)], unit, sourceSystem, sourceEventType, description: str(description, 500), status: 'active', createdBy: actor }).onConflict('key').ignore().returning('*');
      if (!rows.length) refuse('meter_key_taken', 409);
      await audit(trx, { actor, action: 'partner_usage_meter_created', target: id, after: { key, partnerTypes, sourceSystem } });
      return { status: 201, meter: meterShape(rows[0]) };
    });
  }
  /** A draft meter version, new or replacing a draft. Approved versions never change. */
  async function saveMeterDraft({ meterId, versionId = null, body = {}, actor }) {
    if (!usageOn()) return off();
    return run(async (trx) => {
      const meter = await trx('PartnerUsageMeter').where({ id: String(meterId || '') }).forUpdate().first();
      if (!meter) refuse('not_found', 404);
      const norm = normaliseMeterVersion(body, { registry: await trx('PartnerFeature').select('*'), meter });
      if (norm.error) refuse(norm.error, norm.error === 'meter_not_reliable' ? 409 : 400, { field: norm.field, ...(norm.implementationStatus ? { implementationStatus: norm.implementationStatus } : {}) });
      if (norm.version.billable && NEVER_BILLABLE_METERS.includes(meter.key)) refuse('meter_never_billable', 409, { meterKey: meter.key });
      if (norm.version.operationalCapKey && !OPERATION_CAPS.some(c => c.key === norm.version.operationalCapKey) && capabilityCap(norm.version.operationalCapKey) === undefined) refuse('invalid_meter_version', 400, { field: 'operationalCapKey' });
      let id = versionId;
      if (id) {
        const existing = await trx('PartnerUsageMeterVersion').where({ id, meterId: meter.id }).forUpdate().first();
        if (!existing) refuse('not_found', 404);
        if (existing.status !== 'draft') refuse('meter_version_not_draft', 409);
        // P5c gate (review R-12): what an approver is looking at must not move under them (the publish request locks this row too).
        if (await trx('PartnerFinancialRequest').where({ kind: 'usage_meter_version_publish', status: 'pending' }).whereRaw(`payload->>'versionId' = ?`, [id]).first('id')) refuse('meter_version_under_review', 409);
        await trx('PartnerUsageMeterVersion').where({ id }).update(norm.version);
      } else {
        id = uid('pumv');
        const last = await trx('PartnerUsageMeterVersion').where({ meterId: meter.id }).max({ v: 'version' }).first();
        await trx('PartnerUsageMeterVersion').insert({ id, meterId: meter.id, version: n(last?.v) + 1, status: 'draft', ...norm.version, createdBy: actor, isTest: true });
      }
      return { status: versionId ? 200 : 201, version: versionShape(await trx('PartnerUsageMeterVersion').where({ id }).first()) };
    });
  }

  // ── Periods ───────────────────────────────────────────────────────────────
  /**
   * The open period an event goes into. Its own month when that period is still open; otherwise the earliest open one
   * after it, marked late (never silently moved: the event keeps the month it happened in). → { period, late, entitlement }.
   * P5a (P5A-D1): `entitlement` is always the period of the month the usage happened in. Its allowance, packs, rate and
   * plan apply; a closed one is never changed, and late usage waits for a second person's review before it is funded.
   */
  async function periodFor(trx, accountId, at) {
    const rules = (await policyAt(now(), trx))?.rules ?? {};
    const windowDays = rules.usageReconciliationWindowDays ?? 3;
    const ensure = async (instant) => {
      const { startsAt, endsAt } = usageMonth(instant);
      await trx('PartnerUsagePeriod').insert({ id: uid('pup'), billingAccountId: accountId, startsAt, endsAt, closesAt: periodClosesAt(endsAt, windowDays), status: 'open', isTest: true }).onConflict(['billingAccountId', 'startsAt']).ignore();
      return trx('PartnerUsagePeriod').where({ billingAccountId: accountId, startsAt }).first();
    };
    let p = await ensure(at);
    const entitlement = p;
    if (p.status !== 'closed') return { period: p, late: false, entitlement };
    let cursor = new Date(p.endsAt);
    for (let i = 0; i < 24; i += 1) {
      p = await ensure(cursor);
      if (p.status !== 'closed') return { period: p, late: true, entitlement };
      cursor = new Date(p.endsAt);
    }
    throw new Error('no open usage period within two years');
  }
  const periodShape = p => ({ id: p.id, billingAccountId: p.billingAccountId, startsAt: iso(p.startsAt), endsAt: iso(p.endsAt), closesAt: iso(p.closesAt), month: monthLabel(p.startsAt), status: p.status, reviewedAt: iso(p.reviewedAt), reviewedBy: p.reviewedBy ?? null, closedAt: iso(p.closedAt), closedBy: p.closedBy ?? null, closeSummary: p.closeSummary ?? null, isTest: true });

  // ── The ledger ────────────────────────────────────────────────────────────
  const eventShape = e => ({
    id: e.id, idempotencyKey: e.idempotencyKey, billingAccountId: e.billingAccountId, partnerType: e.partnerType, contextType: e.contextType ?? null, contextId: e.contextId ?? null,
    meterId: e.meterId, meterVersionId: e.meterVersionId, sourceSystem: e.sourceSystem, sourceEventId: e.sourceEventId, quantity: num(e.quantity), unit: e.unit,
    occurredAt: iso(e.occurredAt), confirmedAt: iso(e.confirmedAt), status: e.status, nonBillableReason: e.nonBillableReason ?? null, correlationId: e.correlationId ?? null,
    authorizationRef: e.authorizationRef ?? null, correctsEventId: e.correctsEventId ?? null, providerCostTzs: num(e.providerCostTzs), periodId: e.periodId ?? null,
    late: e.late === true, belongsToMonth: e.belongsToPeriodStart ?? null, recordedBy: e.recordedBy, recordedAt: iso(e.recordedAt), isTest: true,
  });

  /**
   * Record one source event. Idempotent: the same meter, source system and source event id always give the same row,
   * whatever the retries, repeated callbacks or restarts. A verified event is allocated in the same transaction.
   * → { event, created, allocations }.
   *   status: attempted | pending_confirmation | verified | non_billable (a failed, duplicate, unauthorised or
   *   platform-error operation is non_billable with a reason code and never funds or charges anything).
   */
  async function recordEvent(trx, ev) {
    const meter = ev.meter || await meterByKey(ev.meterKey, trx);
    if (!meter) refuse('meter_not_found', 404);
    if (meter.status !== 'active') refuse('meter_retired', 409);
    const occurredAt = dateOr(ev.occurredAt, now());
    if (occurredAt === undefined) refuse('invalid_field', 400, { field: 'occurredAt' });
    const version = await versionAt(meter.id, occurredAt, trx);
    if (!version) refuse('meter_not_in_force', 409, { meterKey: meter.key });
    const account = ev.account || await accountFrom(trx, { billingAccountId: ev.billingAccountId ?? null, subjectType: ev.subjectType, subjectId: ev.subjectId }, ev.actor || SYSTEM);
    const partnerType = PARTNER_TYPE_OF_SUBJECT_TYPE[account.subjectType];
    if (!meter.partnerTypes.includes(partnerType)) refuse('meter_not_for_partner_type', 409, { partnerType });
    await lockAccount(trx, account.id);
    const quantity = Number(ev.quantity ?? 1);
    if (!(quantity > 0) || toMilli(quantity) % (10n ** BigInt(3 - version.quantityPrecision)) !== 0n) refuse('invalid_quantity', 400, { precision: version.quantityPrecision });
    let status = ev.status ?? 'verified';
    let reason = ev.nonBillableReason ?? null;
    if (!['attempted', 'pending_confirmation', 'verified', 'non_billable'].includes(status)) refuse('invalid_field', 400, { field: 'status' });
    if (status === 'non_billable' && !validCode(reason)) refuse('invalid_field', 400, { field: 'nonBillableReason' });
    // Usage the partner was not allowed to perform never becomes a charge (unauthorised activity).
    if (status === 'verified' && version.requiresFeature) {
      const r = await plans.resolve(account.subjectType, account.subjectId, { at: occurredAt, q: trx });
      if (r.features?.find(f => f.key === version.requiresFeature)?.value !== true) { status = 'non_billable'; reason = 'feature_not_held'; }
    }
    const key = idempotencyKey(meter.key, ev.sourceSystem ?? meter.sourceSystem, String(ev.sourceEventId), ev.keySuffix ?? null);
    const existing = await trx('PartnerUsageEvent').where({ idempotencyKey: key }).forUpdate().first();
    if (existing) {
      // A repeat. A confirmation that arrives with it moves the event forward (out of order is fine); nothing is doubled.
      if (status === 'verified' || status === 'non_billable') return confirm(trx, existing, { status, reason, confirmedAt: ev.confirmedAt ?? occurredAt, providerCostTzs: ev.providerCostTzs, deliveryStatus: ev.deliveryStatus, actor: ev.actor });
      if (ev.deliveryStatus && ev.deliveryStatus !== existing.deliveryStatus) await trx('PartnerUsageEvent').where({ id: existing.id }).update({ deliveryStatus: ev.deliveryStatus });
      return { event: existing, created: false, allocations: [] };
    }
    const { period, late, entitlement } = await periodFor(trx, account.id, occurredAt);
    const units = measureUnits(ev);
    const row = {
      id: uid('pue'), idempotencyKey: key, billingAccountId: account.id, partnerType, contextType: str(ev.contextType, 40), contextId: str(ev.contextId, 80),
      meterId: meter.id, meterVersionId: version.id, sourceSystem: ev.sourceSystem ?? meter.sourceSystem, sourceEventId: String(ev.sourceEventId).slice(0, 200),
      quantity, unit: meter.unit, occurredAt, confirmedAt: status === 'verified' || status === 'non_billable' ? (when(ev.confirmedAt) || occurredAt) : null,
      status, nonBillableReason: status === 'non_billable' ? reason : null, correlationId: str(ev.correlationId, 120), authorizationRef: str(ev.authorizationRef, 120),
      correctsEventId: ev.correctsEventId ?? null, providerCostTzs: ev.providerCostTzs == null ? null : tzs(ev.providerCostTzs),
      periodId: period.id, late, belongsToPeriodStart: late ? monthLabel(occurredAt) : null, recordedBy: ev.actor || SYSTEM, isTest: true,
      entitlementPeriodId: entitlement.id, providerUnits: units.providerUnits, providerUnitsBasis: units.providerUnitsBasis,
      deliveryStatus: ['unknown', 'pending', 'delivered', 'undelivered'].includes(ev.deliveryStatus) ? ev.deliveryStatus : null,
      attempts: Number.isInteger(ev.attempts) && ev.attempts >= 0 ? ev.attempts : null,
    };
    const inserted = await trx('PartnerUsageEvent').insert(row).onConflict('idempotencyKey').ignore().returning('*');
    if (!inserted.length) return { event: await trx('PartnerUsageEvent').where({ idempotencyKey: key }).first(), created: false, allocations: [] };
    const allocations = status === 'verified' && !row.correctsEventId ? await fundOrQueue(trx, inserted[0], version, account) : [];
    return { event: inserted[0], created: true, allocations };
  }
  /**
   * P5a (Instruction 2 §5): what the provider bills may differ from the logical quantity. A provider-confirmed count wins;
   * otherwise SMS text gives an estimated segment count (the text itself is never stored). Other meters: not applicable.
   */
  function measureUnits(ev) {
    const confirmed = Number(ev.providerUnits);
    if (ev.providerUnitsBasis === 'provider_confirmed' && Number.isFinite(confirmed) && confirmed >= 0) return { providerUnits: confirmed, providerUnitsBasis: 'provider_confirmed' };
    if (typeof ev.smsText === 'string') { const m = smsSegments(ev.smsText); return { providerUnits: m.segments, providerUnitsBasis: m.basis }; }
    return { providerUnits: null, providerUnitsBasis: ev.providerUnitsBasis === 'not_applicable' ? 'not_applicable' : null };
  }
  /**
   * A verified event is funded now when its own month is open, or queued for a second person's review when that month is
   * already closed (P5A-D1). Late usage never takes the new month's allowance and never gets a later price.
   */
  async function fundOrQueue(trx, e, version, account) {
    if (!e.late) return allocate(trx, e, version, account);
    await trx('PartnerUsageLateReview').insert({ id: uid('pulr'), eventId: e.id, billingAccountId: account.id, meterId: e.meterId, entitlementPeriodId: e.entitlementPeriodId, status: 'pending', isTest: true }).onConflict('eventId').ignore();
    await onceEvent(trx, { kind: 'usage_late_event_queued', billingAccountId: account.id, refType: 'usage_event', refId: e.id, actor: SYSTEM, dedupeKey: `usage_late_queued:${e.id}`, data: { belongsToMonth: e.belongsToPeriodStart, quantity: num(e.quantity) } });
    return [];
  }
  /** Move an event forward to verified or non_billable, once. Allocates when it becomes verified. */
  async function confirm(trx, e, { status, reason = null, confirmedAt = null, providerCostTzs = null, deliveryStatus = null, actor = SYSTEM }) {
    await lockAccount(trx, e.billingAccountId);
    const delivery = ['unknown', 'pending', 'delivered', 'undelivered'].includes(deliveryStatus) ? { deliveryStatus } : {};
    if (e.status === 'verified' || e.status === 'non_billable') {
      if (delivery.deliveryStatus && delivery.deliveryStatus !== e.deliveryStatus) await trx('PartnerUsageEvent').where({ id: e.id }).update(delivery);
      // Already settled: a later contradictory callback is recorded as an exception, never applied twice.
      if (e.status !== status) await openException(trx, { kind: 'conflicting_confirmation', billingAccountId: e.billingAccountId, meterId: e.meterId, eventId: e.id, dedupeKey: `conflict:${e.id}:${status}`, detail: { was: e.status, now: status } });
      return { event: e, created: false, allocations: [] };
    }
    const patch = { status, confirmedAt: when(confirmedAt) || now(), ...delivery, ...(status === 'non_billable' ? { nonBillableReason: validCode(reason) ? reason : 'not_completed' } : {}), ...(providerCostTzs != null ? { providerCostTzs: tzs(providerCostTzs) } : {}) };
    const [u] = await trx('PartnerUsageEvent').where({ id: e.id }).update(patch).returning('*');
    const allocations = status === 'verified' ? await fundOrQueue(trx, u, await trx('PartnerUsageMeterVersion').where({ id: u.meterVersionId }).first(), await trx('PartnerBillingAccount').where({ id: u.billingAccountId }).first()) : [];
    return { event: u, created: false, allocations, actor };
  }
  /** Confirm or fail an event by its idempotency key (provider callbacks). Unknown key: the confirmation itself becomes the event. */
  async function confirmByKey({ idempotencyKey: key, status, reason, confirmedAt, providerCostTzs, deliveryStatus, actor }) {
    if (!usageOn()) return off();
    return run(async (trx) => {
      // The account lock first, then the row: the same order as recording, so the two can never deadlock.
      const peek = await trx('PartnerUsageEvent').where({ idempotencyKey: key }).first('billingAccountId');
      if (!peek) refuse('event_not_found', 404);
      await lockAccount(trx, peek.billingAccountId);
      const e = await trx('PartnerUsageEvent').where({ idempotencyKey: key }).forUpdate().first();
      const out = await confirm(trx, e, { status, reason, confirmedAt, providerCostTzs, deliveryStatus, actor });
      return { status: 200, event: eventShape(out.event), allocations: out.allocations.map(allocationShape) };
    });
  }

  // ── Allocation ────────────────────────────────────────────────────────────
  const allocationShape = a => ({ id: a.id, eventId: a.eventId, funding: a.funding, fundingId: a.fundingId ?? null, quantity: num(a.quantity), reason: a.reason ?? null, periodId: a.periodId, createdAt: iso(a.createdAt) });
  /** Every allowance that applies to this account and meter at `at`, with what is left of it. */
  async function allowancesFor(q, account, meter, period, at, resolved = null) {
    const r = resolved || await plans.resolve(account.subjectType, account.subjectId, { at, q });
    const holdings = await q('PartnerAddOnInstance').where({ billingAccountId: account.id }).whereIn('status', LIVE_ADDON).select('addOnVersionId', 'quantity', 'currentPeriodStart', 'currentPeriodEnd');
    const liveHoldings = holdings.filter(i => (!i.currentPeriodStart || new Date(i.currentPeriodStart) <= at) && (!i.currentPeriodEnd || new Date(i.currentPeriodEnd) > at));
    const arrangementIds = (r.arrangements || []).filter(a => arrangementIsLive(a.row, a.window, at)).map(a => a.row.id);
    const cohortIds = (r.cohorts || []).filter(c => c.membership).map(c => c.id);
    const sources = [
      ['plan_version', r.version?.id ? [r.version.id] : []], ['addon_version', liveHoldings.map(h => h.addOnVersionId)],
      ['arrangement', arrangementIds], ['cohort', cohortIds], ['account', [account.id]],
    ];
    const rows = [];
    for (const [sourceType, ids] of sources) {
      if (!ids.length) continue;
      const found = await q('PartnerUsageAllowance').where({ meterId: meter.id, sourceType, status: 'approved' }).whereIn('sourceId', ids)
        .where('effectiveFrom', '<=', at).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at));
      for (const a of found) rows.push({ ...a, times: sourceType === 'addon_version' ? liveHoldings.filter(h => h.addOnVersionId === a.sourceId).reduce((s, h) => s + h.quantity, 0) : 1 });
    }
    // P4C-D1: the operational default (Free) plan is unlimited for every meter it does not mention.
    const planMentions = rows.some(a => a.sourceType === 'plan_version');
    const defaultUnlimited = r.isDefaultPlan === true && !planMentions;
    const out = [];
    for (const a of rows) {
      const total = num(a.quantity) === UNLIMITED ? UNLIMITED : num(a.quantity) * a.times;
      if (total === UNLIMITED) { out.push({ id: a.id, remaining: UNLIMITED, priority: a.priority, effectiveFrom: a.effectiveFrom, sourceType: a.sourceType, period: a.period, total }); continue; }
      let used = q('PartnerUsageAllocation').where({ billingAccountId: account.id, funding: 'allowance', fundingId: a.id });
      // P5a: allowance use counts in the month the usage belongs to (its entitlement period), not the month it arrived.
      if (a.period === 'usage_period') used = used.whereRaw('COALESCE("entitlementPeriodId", "periodId") = ?', [period.id]);
      const u = fromMilli(toMilli((await used.sum({ s: 'quantity' }).first())?.s ?? 0));
      out.push({ id: a.id, remaining: Math.max(0, total - u), priority: a.priority, effectiveFrom: a.effectiveFrom, sourceType: a.sourceType, period: a.period, total, used: u });
    }
    return { allowances: out, defaultUnlimited, resolved: r };
  }
  async function usablePacks(q, accountId, meterId, at, { lock = false } = {}) {
    let qq = q('PartnerUsagePack').where({ billingAccountId: accountId, status: 'active' }).whereRaw('? = ANY("meterIds")', [meterId])
      .where('activatesAt', '<=', at).where(b => b.whereNull('expiresAt').orWhere('expiresAt', '>', at)).orderBy('id');
    if (lock) qq = qq.forUpdate();
    return (await qq).map(p => ({ ...p, remaining: fromMilli(toMilli(p.purchasedQty) + toMilli(p.complimentaryQty) + toMilli(p.correctedQty) - toMilli(p.consumedQty) - toMilli(p.reservedQty) - toMilli(p.expiredQty)) }));
  }
  /**
   * P5a spending authorisation (Instruction 2 §3). What postpaid overage is still authorised for one meter at `at`: the
   * meter's own authorisation and the account-wide one (no meter) both limit it; at least one must exist and be in force
   * (not expired, not revoked). Each cap is in its own basis: gross (tax included, the default) or net, always after
   * discount. Used = every live rating funded under it (rated, held or invoiced; void excluded); the account-wide one
   * counts every overage rating of the account in its window, whatever meter. → null | { auth, remainingTzs, basis }.
   * `remainingTzs` is converted to list-price TZS so the planner counts units at the list unit price.
   */
  async function overageFor(q, account, meterId, at, { discountPercent = 0 } = {}) {
    const auths = await q('PartnerUsageOverageAuthorization').where({ billingAccountId: account.id, status: 'active' }).where(b => b.where({ meterId }).orWhereNull('meterId'))
      .where('startsAt', '<=', at).where('expiresAt', '>', at).orderBy('createdAt');
    const meterAuth = auths.find(a => a.meterId === meterId) || null;
    const accountAuth = auths.find(a => a.meterId == null) || null;
    if (!meterAuth && !accountAuth) return null;
    const tax = await taxPolicyFor(account, at, q);
    const taxAddedOnTop = !!(tax && tax.treatment === 'standard' && !tax.pricesIncludeTax);
    const taxRateBps = taxAddedOnTop ? tax.rateBps : 0;
    // Usage already counted, before tax (tax is added once per invoice line, so it is applied to the total, not per rating).
    // P5b.1 BL-53: modes 'running' (default: the trigger-kept total), 'sql' (summed in the database) and 'rows' (the P5b
    // behaviour: rows summed here). Per rating: amount − round_half_up(amount × discount / 100), exactly what spendInBasis
    // does (amount and discount are integers, so the numeric division is exact). 'sql' and 'rows' stay to prove all three
    // give the same answer (specs, BL-53 measurement) and as the fallback.
    const live = q('PartnerUsageRating as r').join('PartnerUsageAllocation as a', 'a.id', 'r.allocationId').where({ 'a.funding': 'overage', 'r.billingAccountId': account.id }).whereNot('r.status', 'void');
    const NET_SQL = `coalesce(sum(r."amountTzs" - floor((r."amountTzs" * r."discountPercent")::numeric / 100 + 0.5)), 0)::text AS net`;
    const netOf = async (query) => {
      if (overageSum === 'rows') return (await query.select('r.amountTzs', 'r.discountPercent')).reduce((sum, r) => sum + spendInBasis({ amountTzs: n(r.amountTzs), discountPercent: r.discountPercent, includesTax: false }), 0);
      const net = Number((await query.select(q.raw(NET_SQL)).first()).net);
      if (!Number.isSafeInteger(net)) throw new Error('overage total outside the safe integer range');
      return net;
    };
    // P5b.1 BL-53 running total: PartnerUsageOverageUse holds the same figure, kept by database triggers on every rating
    // write (migration 20270307120200). A missing row (never expected) falls back to the exact sum.
    const running = async (auth) => {
      if (overageSum !== 'running') return null;
      const row = await q('PartnerUsageOverageUse').where({ authorizationId: auth.id }).first('usedNetTzs');
      if (!row) return null;
      const net = Number(row.usedNetTzs);
      if (!Number.isSafeInteger(net)) throw new Error('overage total outside the safe integer range');
      return net;
    };
    // P5c gate (BL-53 follow-up): while a reconciliation alert is open for an authorisation the running total is not
    // trusted: the check uses the larger of it and the exact sum, so a drifted total can never let more overage through.
    const usedFor = async (auth, exact) => {
      const r = await running(auth);
      if (r == null) return exact();
      if (await overageAlertOpen(q, auth.id)) return Math.max(r, await exact());
      return r;
    };
    const limits = [];
    if (meterAuth) limits.push({ auth: meterAuth, usedNet: await usedFor(meterAuth, () => netOf(live.clone().where({ 'a.fundingId': meterAuth.id }))) });
    if (accountAuth) {
      limits.push({ auth: accountAuth, usedNet: await usedFor(accountAuth, () => netOf(live.clone().join('PartnerUsageEvent as e', 'e.id', 'r.eventId')
        .where('e.occurredAt', '>=', accountAuth.startsAt).where('e.occurredAt', '<', accountAuth.expiresAt))) });
    }
    let best = null;
    for (const l of limits) {
      const { usedNet } = l;
      // The cap in pre-tax TZS (a gross cap is converted once), less what is used, then at list price for this discount.
      const capNet = capAtListPrice({ remainingTzs: n(l.auth.capTzs), discountPercent: 0, includesTax: l.auth.includesTax, taxRateBps, taxAddedOnTop });
      const remainingNet = Math.max(0, capNet - usedNet);
      const atList = discountPercent >= 100 ? (remainingNet > 0 || usedNet === 0 ? Number.MAX_SAFE_INTEGER : 0) : Math.floor((remainingNet * 100) / (100 - discountPercent));
      const remainingTzs = Math.max(0, n(l.auth.capTzs) - spendInBasis({ amountTzs: usedNet, includesTax: l.auth.includesTax, taxRateBps, taxAddedOnTop }));
      if (!best || atList < best.remainingTzs) best = { auth: l.auth, remainingTzs: atList, basis: l.auth.includesTax ? 'gross' : 'net', capRemainingTzs: remainingTzs };
    }
    // The allocation is funded under the meter's own authorisation when there is one (it is the narrower promise).
    return { ...best, auth: meterAuth || accountAuth };
  }
  /** P7.0 §4: null when the event may be funded; otherwise how the gym's billing was attributed (never designated here). */
  async function attributionHeld(account, e) {
    if (account.subjectType !== 'gym_owner' || e.contextType !== 'gym' || !e.contextId || typeof plans?.billingOwnerOfGym !== 'function') return null;
    const b = await plans.billingOwnerOfGym(e.contextId, { detail: true });
    if (b?.basis === 'designated' && b.ownerId === account.subjectId) return null;
    return b?.basis === 'designated' ? 'designated_to_another_owner' : (b?.basis || 'no_owner_account');
  }
  /**
   * Fund one verified event: allowance → packs (earliest expiry first) → explicitly authorised overage → exception (no
   * charge). Serialised per account and meter (advisory lock), so concurrent events can never overdraw a balance.
   */
  async function allocate(trx, e, version, account, { invoicePeriodId = null } = {}) {
    await lockAccount(trx, account.id);
    if (await trx('PartnerUsageAllocation').where({ eventId: e.id }).first('id')) return trx('PartnerUsageAllocation').where({ eventId: e.id });
    const at = new Date(e.occurredAt);
    const meter = await trx('PartnerUsageMeter').where({ id: e.meterId }).first();
    // The month the usage belongs to decides the allowance; the period it is invoiced in is the event's (or, for late
    // usage approved after review, the open period at approval).
    const period = await trx('PartnerUsagePeriod').where({ id: invoicePeriodId || e.periodId }).first();
    const entitlement = e.entitlementPeriodId ? await trx('PartnerUsagePeriod').where({ id: e.entitlementPeriodId }).first() : period;
    // P7.0 §4 (owner, 24 Dec 2026): a gym's usage is funded by a gym-owner account only while that gym's billing owner is
    // explicitly designated to that account. Usage attributed through the payout-owner or oldest-owner fallback is
    // recorded (operational visibility) but funded by nothing: no allowance, pack or overage, so no charge and no
    // obligation. It opens an unfunded-usage exception for finance to resolve once the gym is designated.
    const held = await attributionHeld(account, e);
    if (held) {
      const row = { id: uid('pua'), eventId: e.id, billingAccountId: account.id, meterId: meter.id, periodId: period.id, entitlementPeriodId: entitlement.id, funding: 'exception', fundingId: null, quantity: num(e.quantity), reason: 'billing_owner_not_designated', dedupeKey: `alloc:${e.id}:0`, isTest: true };
      await trx('PartnerUsageAllocation').insert(row);
      await openException(trx, { kind: 'unfunded_usage', billingAccountId: account.id, meterId: meter.id, eventId: e.id, periodId: period.id, dedupeKey: `unfunded:${e.id}`, detail: { quantity: row.quantity, reason: row.reason, obligation: 'none', attribution: held, gymId: e.contextId } });
      return [row];
    }
    const { allowances, defaultUnlimited, resolved } = await allowancesFor(trx, account, meter, entitlement, at);
    const unlimited = defaultUnlimited || allowances.some(a => a.remaining === UNLIMITED);
    const packs = unlimited ? [] : await usablePacks(trx, account.id, meter.id, at, { lock: true });
    const rate = version.billable ? await rateAt(meter.id, at, trx) : null;
    const terms = decideCharge({ chargeKind: 'usage', terms: resolved?.commercialTerms || [], conflicts: resolved?.conflicts || [] });
    const overage = (!unlimited && rate) ? await overageFor(trx, account, meter.id, at, { discountPercent: terms.outcome === 'waived' ? 100 : (terms.discountPercent || 0) }) : null;
    const plan = planAllocation({ quantity: num(e.quantity), unlimited, allowances: allowances.filter(a => a.remaining !== UNLIMITED), packs, overage: overage ? { authorizationId: overage.auth.id, remainingTzs: overage.remainingTzs, unitPriceTzs: n(rate.unitPriceTzs) } : null });
    const rows = [];
    for (const [i, p] of plan.entries()) {
      const reason = p.funding === 'exception' ? (version.billable ? p.reason : 'meter_not_billable') : null;
      const row = { id: uid('pua'), eventId: e.id, billingAccountId: account.id, meterId: meter.id, periodId: period.id, entitlementPeriodId: entitlement.id, funding: p.funding, fundingId: p.fundingId, quantity: p.quantity, reason, dedupeKey: `alloc:${e.id}:${i}`, isTest: true };
      await trx('PartnerUsageAllocation').insert(row);
      rows.push(row);
      if (p.funding === 'pack') {
        await trx('PartnerUsagePack').where({ id: p.fundingId }).update({ consumedQty: trx.raw('"consumedQty" + ?', [p.quantity]), updatedAt: now() });
        await packEvent(trx, { packId: p.fundingId, kind: 'consumed', quantity: p.quantity, eventId: e.id, dedupeKey: `pack:${p.fundingId}:consumed:${e.id}` });
        const left = (await usablePacks(trx, account.id, meter.id, at)).find(x => x.id === p.fundingId);
        if (left && left.remaining <= 0) await trx('PartnerUsagePack').where({ id: p.fundingId, status: 'active' }).update({ status: 'exhausted', updatedAt: now() });
      }
      if (p.funding === 'overage') await rateAllocation(trx, row, e, version, rate, resolved);
      if (p.funding === 'exception' && reason !== 'meter_not_billable') {
        // Unauthorised excess: never a charge, never an obligation. Non-enforcing: the operation is not stopped (P5a I2 §3).
        await openException(trx, { kind: 'unfunded_usage', billingAccountId: account.id, meterId: meter.id, eventId: e.id, periodId: period.id, dedupeKey: `unfunded:${e.id}`, detail: { quantity: p.quantity, reason, obligation: 'none', operationalDecision: 'continue_test_mode', ...(overage ? { authorizationId: overage.auth.id, capRemainingTzs: overage.capRemainingTzs, basis: overage.basis } : {}) } });
      }
    }
    await warnIfNeeded(trx, account, meter, period);
    return rows;
  }
  /** One rating per billable allocation, at the rate in force when the usage happened. Never retroactive. */
  async function rateAllocation(trx, allocation, e, version, rate, resolved) {
    const decision = decideCharge({ chargeKind: 'usage', terms: resolved?.commercialTerms || [], conflicts: resolved?.conflicts || [] });
    const discountPercent = decision.outcome === 'waived' ? 100 : (decision.discountPercent || 0);
    const status = decision.outcome === 'held' ? 'held' : 'rated';
    await trx('PartnerUsageRating').insert({
      id: uid('pur'), allocationId: allocation.id, eventId: e.id, billingAccountId: allocation.billingAccountId, meterId: allocation.meterId, meterVersionId: version.id,
      rateVersionId: rate.id, periodId: allocation.periodId, arrangementId: decision.decidedBy ?? null,
      allocatedQty: allocation.quantity, billableQty: allocation.quantity, unitPriceTzs: n(rate.unitPriceTzs), amountTzs: rateAmount(allocation.quantity, n(rate.unitPriceTzs)),
      discountPercent, status, holdReason: status === 'held' ? (validCode(decision.reason) ? decision.reason : 'commercial_conflict') : null, sourceKey: `usage-rating:${allocation.id}`, isTest: true,
    });
  }
  const packEvent = (trx, p) => trx('PartnerUsagePackEvent').insert({ id: uid('pupe'), packId: p.packId, kind: p.kind, quantity: p.quantity, eventId: p.eventId ?? null, reservationId: p.reservationId ?? null, dedupeKey: p.dedupeKey, actorId: p.actor ?? SYSTEM }).onConflict('dedupeKey').ignore();
  async function openException(trx, x) {
    await trx('PartnerUsageException').insert({ id: uid('pux'), kind: x.kind, billingAccountId: x.billingAccountId ?? null, meterId: x.meterId ?? null, eventId: x.eventId ?? null, periodId: x.periodId ?? null, sourceRef: str(x.sourceRef, 120), detail: x.detail == null ? null : JSON.stringify(x.detail), dedupeKey: x.dedupeKey, status: 'open', isTest: true }).onConflict('dedupeKey').ignore();
  }

  // ── Packs (consumption_pack add-ons) ──────────────────────────────────────
  /** Called by the add-on engine when a consumption pack starts (paid and approved, or granted by approval). Once. */
  async function onPackActivated(trx, instance, version) {
    if (!usageOn()) return null;
    const metersGranted = version.grants?.meters || {};
    const keys = Object.keys(metersGranted);
    if (!keys.length) return null;
    const meters = await trx('PartnerUsageMeter').whereIn('key', keys);
    const units = keys.reduce((s, k) => s + metersGranted[k], 0) * instance.quantity;
    const paid = instance.source === 'purchase';
    const charge = paid ? await trx('PartnerCharge').where({ addOnInstanceId: instance.id }).orderBy('createdAt').first('id') : null;
    const row = {
      id: uid('pupk'), billingAccountId: instance.billingAccountId, addOnInstanceId: instance.id, meterIds: meters.map(m => m.id), source: instance.source,
      purchasedQty: paid ? units : 0, complimentaryQty: paid ? 0 : units, activatesAt: instance.currentPeriodStart || now(), expiresAt: instance.currentPeriodEnd ?? null,
      carryForward: version.grants?.carryForward === 'next_pack' ? 'next_pack' : 'none', chargeId: charge?.id ?? null, requestId: instance.requestId ?? null, status: 'active', isTest: true,
    };
    const inserted = await trx('PartnerUsagePack').insert(row).onConflict('addOnInstanceId').ignore().returning('id');
    if (inserted.length) await packEvent(trx, { packId: row.id, kind: 'activated', quantity: units, dedupeKey: `pack:${row.id}:activated` });
    return inserted[0]?.id ?? null;
  }
  const packShape = p => {
    const remaining = fromMilli(toMilli(p.purchasedQty) + toMilli(p.complimentaryQty) + toMilli(p.correctedQty) - toMilli(p.consumedQty) - toMilli(p.reservedQty) - toMilli(p.expiredQty));
    return { id: p.id, billingAccountId: p.billingAccountId, addOnInstanceId: p.addOnInstanceId, meterIds: p.meterIds, source: p.source, purchasedQty: num(p.purchasedQty), complimentaryQty: num(p.complimentaryQty), consumedQty: num(p.consumedQty), reservedQty: num(p.reservedQty), correctedQty: num(p.correctedQty), expiredQty: num(p.expiredQty), remainingQty: remaining, activatesAt: iso(p.activatesAt), expiresAt: iso(p.expiresAt), carryForward: p.carryForward, chargeId: p.chargeId ?? null, requestId: p.requestId ?? null, status: p.status, isTest: true };
  };

  /**
   * Set aside units on a pack before an optional, billable operation runs. Idempotent by reservationKey: asking twice
   * holds once. Only packs can be reserved (an allowance or overage is not held in advance). → { reservation }.
   */
  async function reserve({ billingAccountId, meterKey, quantity, reservationKey, actor }) {
    if (!usageOn()) return off();
    if (!validCode(String(reservationKey || '').replace(/[:.-]/g, '_'))) return fail('invalid_field', 400, { field: 'reservationKey' });
    return run(async (trx) => {
      const meter = await meterByKey(meterKey, trx);
      // P5c gate (review R-14): a repeated key returns the original reservation only for the same canonical request
      // (account, meter, quantity). A materially different request under the same key is refused with a stable code.
      const repeat = (r) => {
        if (r.billingAccountId !== billingAccountId) refuse('idempotency_key_conflict', 409);
        const fields = [...(!meter || r.meterId !== meter.id ? ['meterKey'] : []), ...(num(r.quantity) !== Number(quantity) ? ['quantity'] : [])];
        if (fields.length) refuse('idempotency_key_conflict', 409, { fields });
        return { status: 200, reservation: reservationShape(r), repeated: true };
      };
      const existing = await trx('PartnerUsageReservation').where({ reservationKey }).first();
      if (existing) return repeat(existing);
      if (!meter) refuse('meter_not_found', 404);
      const at = now();
      const version = await versionAt(meter.id, at, trx);
      if (!version) refuse('meter_not_in_force', 409);
      const q = Number(quantity);
      if (!(q > 0)) refuse('invalid_quantity', 400);
      await lockAccount(trx, billingAccountId);
      // The same key asked twice at once: the second waits for the lock, then finds the first.
      const raced = await trx('PartnerUsageReservation').where({ reservationKey }).first();
      if (raced) return repeat(raced);
      const packs = (await usablePacks(trx, billingAccountId, meter.id, at, { lock: true })).sort((a, b) => ((a.expiresAt ? +new Date(a.expiresAt) : Infinity) - (b.expiresAt ? +new Date(b.expiresAt) : Infinity)) || (+new Date(a.activatesAt) - +new Date(b.activatesAt)) || a.id.localeCompare(b.id));
      const pack = packs.find(p => p.remaining >= q);
      if (!pack) refuse('insufficient_pack_balance', 409, { available: packs.reduce((s, p) => s + p.remaining, 0) });
      const id = uid('pur_');
      // The key may have been taken meanwhile under another account's lock: nothing is set aside then (R-14).
      const [took] = await trx('PartnerUsageReservation').insert({ id, reservationKey, billingAccountId, meterId: meter.id, packId: pack.id, quantity: q, status: 'held', expiresAt: new Date(at.getTime() + version.reservationMinutes * 60_000), isTest: true }).onConflict('reservationKey').ignore().returning('id');
      if (!took) return repeat(await trx('PartnerUsageReservation').where({ reservationKey }).first());
      await trx('PartnerUsagePack').where({ id: pack.id }).update({ reservedQty: trx.raw('"reservedQty" + ?', [q]), updatedAt: at });
      await packEvent(trx, { packId: pack.id, kind: 'reserved', quantity: q, reservationId: id, dedupeKey: `pack:${pack.id}:reserved:${id}`, actor });
      return { status: 201, reservation: reservationShape(await trx('PartnerUsageReservation').where({ id }).first()) };
    });
  }
  const reservationShape = r => ({ id: r.id, reservationKey: r.reservationKey, billingAccountId: r.billingAccountId, meterId: r.meterId, packId: r.packId, quantity: num(r.quantity), status: r.status, expiresAt: iso(r.expiresAt), eventId: r.eventId ?? null, createdAt: iso(r.createdAt), settledAt: iso(r.settledAt) });
  /** The operation ran: the reserved units become consumption, funded by that pack. Idempotent. */
  async function confirmReservation({ reservationKey, sourceEventId, occurredAt = null, actor }) {
    if (!usageOn()) return off();
    return run(async (trx) => {
      const r = await trx('PartnerUsageReservation').where({ reservationKey }).forUpdate().first();
      if (!r) refuse('not_found', 404);
      if (r.status === 'confirmed') return { status: 200, reservation: reservationShape(r), repeated: true };
      if (r.status !== 'held') refuse('reservation_not_held', 409, { reservationStatus: r.status });
      const meter = await trx('PartnerUsageMeter').where({ id: r.meterId }).first();
      const at = when(occurredAt) || now();
      const version = await versionAt(meter.id, at, trx) || await versionAt(meter.id, new Date(r.createdAt), trx);
      const account = await trx('PartnerBillingAccount').where({ id: r.billingAccountId }).first();
      await lockAccount(trx, account.id);
      const { period, late, entitlement } = await periodFor(trx, account.id, at);
      // The units were set aside while the pack was valid: they are honoured even if it expired meanwhile.
      const [e] = await trx('PartnerUsageEvent').insert({
        id: uid('pue'), idempotencyKey: idempotencyKey(meter.key, meter.sourceSystem, String(sourceEventId || r.reservationKey)), billingAccountId: account.id, partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[account.subjectType],
        meterId: meter.id, meterVersionId: version.id, sourceSystem: meter.sourceSystem, sourceEventId: String(sourceEventId || r.reservationKey).slice(0, 200), quantity: r.quantity, unit: meter.unit,
        occurredAt: at, confirmedAt: at, status: 'verified', authorizationRef: `reservation:${r.id}`, periodId: period.id, late, belongsToPeriodStart: late ? monthLabel(at) : null, recordedBy: actor || SYSTEM, isTest: true,
        entitlementPeriodId: entitlement.id,
      }).returning('*');
      await trx('PartnerUsagePack').where({ id: r.packId }).update({ reservedQty: trx.raw('"reservedQty" - ?', [r.quantity]), consumedQty: trx.raw('"consumedQty" + ?', [r.quantity]), updatedAt: now() });
      // Funded by units set aside in advance: honoured as reserved, even when late (no allowance or price is involved).
      await trx('PartnerUsageAllocation').insert({ id: uid('pua'), eventId: e.id, billingAccountId: account.id, meterId: meter.id, periodId: period.id, entitlementPeriodId: entitlement.id, funding: 'pack', fundingId: r.packId, quantity: r.quantity, dedupeKey: `alloc:${e.id}:0`, isTest: true });
      await trx('PartnerUsageReservation').where({ id: r.id }).update({ status: 'confirmed', eventId: e.id, settledAt: now() });
      await packEvent(trx, { packId: r.packId, kind: 'reservation_confirmed', quantity: r.quantity, eventId: e.id, reservationId: r.id, dedupeKey: `pack:${r.packId}:confirmed:${r.id}`, actor });
      return { status: 200, reservation: reservationShape(await trx('PartnerUsageReservation').where({ id: r.id }).first()), event: eventShape(e) };
    });
  }
  /** The operation did not run: the units go back. Idempotent; a released reservation on an expired pack expires its units. */
  async function releaseReservation({ reservationKey, actor, reason = 'released' }) {
    if (!usageOn()) return off();
    return run(async trx => settleReservation(trx, reservationKey, reason === 'expired' ? 'expired' : 'released', actor));
  }
  async function settleReservation(trx, reservationKey, to, actor) {
    const r = await trx('PartnerUsageReservation').where({ reservationKey }).forUpdate().first();
    if (!r) refuse('not_found', 404);
    if (r.status !== 'held') return { status: 200, reservation: reservationShape(r), repeated: true };
    const pack = await trx('PartnerUsagePack').where({ id: r.packId }).forUpdate().first();
    const packOver = pack.status === 'expired' || (pack.expiresAt && new Date(pack.expiresAt) <= now());
    await trx('PartnerUsagePack').where({ id: r.packId }).update({ reservedQty: trx.raw('"reservedQty" - ?', [r.quantity]), ...(packOver ? { expiredQty: trx.raw('"expiredQty" + ?', [r.quantity]) } : {}), updatedAt: now() });
    await trx('PartnerUsageReservation').where({ id: r.id }).update({ status: to, settledAt: now() });
    await packEvent(trx, { packId: r.packId, kind: 'released', quantity: r.quantity, reservationId: r.id, dedupeKey: `pack:${r.packId}:released:${r.id}`, actor });
    if (packOver) await packEvent(trx, { packId: r.packId, kind: 'expired', quantity: r.quantity, reservationId: r.id, dedupeKey: `pack:${r.packId}:expired:${r.id}`, actor });
    return { status: 200, reservation: reservationShape(await trx('PartnerUsageReservation').where({ id: r.id }).first()) };
  }

  // ── Warnings (simulated; nothing is blocked or sent) ──────────────────────
  /**
   * Exposure of one account in one period, in the budget's basis (P5a I2 §3): rated, held and invoiced usage (void
   * excluded), plus units set aside by pending reservations, valued at the rate in force now.
   */
  async function spendingFor(q, accountId, periodId, meterId = null, includesTax = true) {
    let rq = q('PartnerUsageRating').where({ billingAccountId: accountId, periodId }).whereIn('status', ['rated', 'held', 'invoiced']);
    if (meterId) rq = rq.where({ meterId });
    const rows = await rq.select('amountTzs', 'discountPercent');
    let net = rows.reduce((s, r) => s + n(r.amountTzs) - percentOf(n(r.amountTzs), r.discountPercent), 0);
    let held = q('PartnerUsageReservation').where({ billingAccountId: accountId, status: 'held' });
    if (meterId) held = held.where({ meterId });
    for (const r of await held.select('meterId', 'quantity')) {
      const rate = await rateAt(r.meterId, now(), q);
      if (rate) net += rateAmount(num(r.quantity), n(rate.unitPriceTzs));
    }
    if (!includesTax) return net;
    const account = await q('PartnerBillingAccount').where({ id: accountId }).first();
    const tax = await taxPolicyFor(account, now(), q);
    return tax && tax.treatment === 'standard' && !tax.pricesIncludeTax ? net + Math.round((net * tax.rateBps) / 10000) : net;
  }
  async function budgetsFor(q, accountId, at) {
    return q('PartnerUsageBudget').where({ billingAccountId: accountId }).where('effectiveFrom', '<=', at).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at)).orderBy('createdAt', 'desc');
  }
  async function warnIfNeeded(trx, account, meter, period) {
    for (const b of await budgetsFor(trx, account.id, now())) {
      if (b.meterId && b.meterId !== meter.id) continue;
      if (b.monthlyBudgetTzs == null) continue;
      const spent = await spendingFor(trx, account.id, period.id, b.meterId, b.includesTax);
      const pos = budgetPosition({ spentTzs: spent, budgetTzs: n(b.monthlyBudgetTzs), warnAt: b.warnAtPercent?.length ? b.warnAtPercent : DEFAULT_WARN_AT });
      for (const t of pos.crossed) {
        await onceEvent(trx, { kind: 'usage_budget_warning', billingAccountId: account.id, refType: 'usage_budget', refId: b.id, actor: SYSTEM, dedupeKey: `usage_warn:${b.id}:${period.id}:${t}`, data: { threshold: t, percent: pos.percent, spentTzs: spent, budgetTzs: n(b.monthlyBudgetTzs), meterId: b.meterId ?? null } });
        // BL-42: the partner warning is PREPARED once per budget, period and threshold (suppressed while notifications are off); never sent here.
        await billing.internals.notify(trx, { billingAccountId: account.id, template: 'usage_budget_warning', key: `${b.id}:${period.id}:${t}`, payload: { threshold: t, percent: pos.percent, spentTzs: spent, budgetTzs: n(b.monthlyBudgetTzs), meterId: b.meterId ?? null, month: monthLabel(period.startsAt) } });
      }
    }
    for (const p of await trx('PartnerUsagePack').where({ billingAccountId: account.id }).whereIn('status', ['active', 'exhausted']).whereRaw('? = ANY("meterIds")', [meter.id])) {
      const s = packShape(p); const total = s.purchasedQty + s.complimentaryQty + s.correctedQty;
      if (!total) continue;
      const usedPct = Math.floor(((total - s.remainingQty) * 100) / total);
      for (const t of DEFAULT_WARN_AT.filter(x => usedPct >= x)) {
        await onceEvent(trx, { kind: 'usage_pack_warning', billingAccountId: account.id, refType: 'usage_pack', refId: p.id, actor: SYSTEM, dedupeKey: `usage_pack_warn:${p.id}:${t}`, data: { threshold: t, usedPercent: usedPct, remainingQty: s.remainingQty } });
        await billing.internals.notify(trx, { billingAccountId: account.id, template: 'usage_pack_warning', key: `${p.id}:${t}`, payload: { threshold: t, usedPercent: usedPct, remainingQty: s.remainingQty } });
      }
    }
  }

  // ── Approved changes (the P4 two-person request engine) ───────────────────
  const findAcc = async (q, p) => {
    if (p.billingAccountId) { const a = await q('PartnerBillingAccount').where({ id: p.billingAccountId }).first(); if (!a) refuse('billing_account_not_found', 404); return a; }
    if (!SUBJECT_TYPES.includes(p.subjectType)) refuse('invalid_field', 400, { field: 'subjectType' });
    return q === db ? run(t => ensureAccount(t, p.subjectType, p.subjectId, SYSTEM)) : ensureAccount(q, p.subjectType, p.subjectId, SYSTEM);
  };
  const HANDLERS = {
    usage_meter_version_publish: {
      async prepare(q, p) {
        // P5c gate (review R-12): locked while the request is filed or approved, as a draft edit locks it.
        const v = await q('PartnerUsageMeterVersion').where({ id: String(p.versionId || '') }).forUpdate().first();
        if (!v) refuse('not_found', 404);
        if (v.status !== 'draft') refuse('meter_version_not_draft', 409);
        if (v.billable && v.implementationStatus !== 'implemented') refuse('meter_not_reliable', 409);
        const meter = await q('PartnerUsageMeter').where({ id: v.meterId }).first();
        const from = dateOr(p.effectiveFrom, now());
        if (from === undefined) refuse('invalid_field', 400, { field: 'effectiveFrom' });
        // P5a I2 §5: message meters stay non-billable while the provider does not confirm billable quantities (segments).
        if (v.billable && NEVER_BILLABLE_METERS.includes(meter.key)) refuse('meter_never_billable', 409, { meterKey: meter.key });
        if (v.billable && UNVERIFIED_QUANTITY_METERS.includes(meter.key)) refuse('provider_quantities_unverified', 409, { hint: 'The provider reports neither segments nor cost per message; a provider statement source is needed first.' });
        // P5a I1 §3: a campaign and the messages it sends are not charged separately unless contracted as distinct services.
        if (v.billable && CAMPAIGN_OR_MESSAGE.includes(meter.key)) {
          const others = await q('PartnerUsageMeter').whereIn('key', CAMPAIGN_OR_MESSAGE.filter(k => (k === 'comms.campaign') !== (meter.key === 'comms.campaign')));
          for (const o of others) { if ((await versionAt(o.id, from, q))?.billable) refuse('campaign_and_messages_both_billable', 409, { conflictsWith: o.key }); }
        }
        const current = await versionAt(meter.id, now(), q);
        return { payload: { versionId: v.id, effectiveFrom: iso(from) }, summary: { title: `Publish meter ${meter.key} v${v.version}`, meter: meter.key, billable: v.billable, implementationStatus: v.implementationStatus, completionRule: v.completionRule, becomesBillable: v.billable && !current?.billable, effectiveFrom: iso(from) } };
      },
      async apply(trx, r, p, approver) {
        const v = await trx('PartnerUsageMeterVersion').where({ id: p.versionId }).forUpdate().first();
        if (v.status !== 'draft') refuse('meter_version_not_draft', 409);
        if (v.createdBy === approver) refuse('cannot_approve_own_draft', 403);
        await trx('PartnerUsageMeterVersion').where({ meterId: v.meterId, status: 'approved' }).whereNull('effectiveTo').update({ effectiveTo: p.effectiveFrom });
        await trx('PartnerUsageMeterVersion').where({ id: v.id }).update({ status: 'approved', effectiveFrom: p.effectiveFrom, approvedBy: approver, approvedAt: now(), requestId: r.id });
        return { refType: 'usage_meter_version', refId: v.id };
      },
    },
    usage_meter_version_retire: {
      async prepare(q, p) {
        const v = await q('PartnerUsageMeterVersion').where({ id: String(p.versionId || '') }).first();
        if (!v || v.status !== 'approved') refuse('meter_version_not_approved', 409);
        return { payload: { versionId: v.id }, summary: { title: 'Retire a meter version', effect: 'Events after today cannot use it; recorded events keep it.' } };
      },
      async apply(trx, r, p) {
        await trx('PartnerUsageMeterVersion').where({ id: p.versionId, status: 'approved' }).update({ status: 'retired', effectiveTo: now() });
        return { refType: 'usage_meter_version', refId: p.versionId };
      },
    },
    usage_rate_set: {
      async prepare(q, p) {
        const meter = await q('PartnerUsageMeter').where({ id: String(p.meterId || '') }).first();
        if (!meter) refuse('not_found', 404);
        if ((p.model ?? 'per_unit') !== 'per_unit') refuse('rating_model_not_built', 409, { built: ['per_unit'], designed: RATING_MODELS.designed });
        const price = tzs(p.unitPriceTzs);
        if (price == null) refuse('invalid_field', 400, { field: 'unitPriceTzs' });
        const from = dateOr(p.effectiveFrom, now());
        if (from === undefined || from < new Date(now().getTime() - 60_000)) refuse('invalid_field', 400, { field: 'effectiveFrom', hint: 'A rate starts now or later; it never changes usage already rated.' });
        const current = await rateAt(meter.id, now(), q);
        return { payload: { meterId: meter.id, unitPriceTzs: price, effectiveFrom: iso(from) }, summary: { title: `TEST usage rate: ${meter.key}`, before: current ? n(current.unitPriceTzs) : null, after: price, effectiveFrom: iso(from) } };
      },
      async apply(trx, r, p, approver) {
        await trx('PartnerUsageRateVersion').where({ meterId: p.meterId }).whereNull('effectiveTo').update({ effectiveTo: p.effectiveFrom });
        const last = await trx('PartnerUsageRateVersion').where({ meterId: p.meterId }).max({ v: 'version' }).first();
        const id = uid('purv');
        await trx('PartnerUsageRateVersion').insert({ id, meterId: p.meterId, version: n(last?.v) + 1, model: 'per_unit', unitPriceTzs: p.unitPriceTzs, effectiveFrom: p.effectiveFrom, requestId: r.id, createdBy: r.requestedBy, approvedBy: approver, isTest: true });
        return { refType: 'usage_rate_version', refId: id };
      },
    },
    usage_allowance_set: {
      // Re-review L-2: an allowance given to one account (or a cohort) is free usage for it: usage-scoped authority (OD-1).
      // Allowances that belong to a plan or add-on version are catalogue configuration and follow that product's own rules.
      commitment: async (q, prepared) => {
        const p = prepared.payload;
        let accountId = p.sourceType === 'account' ? p.sourceId : null;
        let cohortId = p.sourceType === 'cohort' ? p.sourceId : null;
        if (p.sourceType === 'arrangement') {
          const arr = await q('PartnerCommercialArrangement').where({ id: p.sourceId }).first('billingAccountId', 'cohortId');
          accountId = arr?.billingAccountId ?? null; cohortId = arr?.cohortId ?? null;
        }
        if (accountId) {
          const a = await q('PartnerBillingAccount').where({ id: accountId }).first('subjectType', 'subjectId');
          return a ? { subjectType: a.subjectType, subjectId: a.subjectId, usageOnly: true } : null;
        }
        if (cohortId) {
          await q.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`partner_cohort:${cohortId}`]);
          const at = new Date();
          const rows = await q('PartnerCohortMember as m').join('PartnerBillingAccount as a', 'a.id', 'm.billingAccountId').where('m.cohortId', cohortId)
            .where('a.subjectType', 'gym_owner').where(b => b.whereNull('m.endsAt').orWhere('m.endsAt', '>', at)).orderBy('a.subjectId').select('a.subjectType', 'a.subjectId');
          return rows.map(r => ({ ...r, usageOnly: true }));
        }
        return null;
      },
      async prepare(q, p) {
        const meter = await q('PartnerUsageMeter').where({ id: String(p.meterId || '') }).first();
        if (!meter) refuse('not_found', 404);
        if (!ALLOWANCE_SOURCES.includes(p.sourceType)) refuse('invalid_field', 400, { field: 'sourceType', allowed: ALLOWANCE_SOURCES });
        const exists = {
          plan_version: async () => q('PartnerPlanVersion as v').join('PartnerPlan as p2', 'p2.id', 'v.planId').where('v.id', p.sourceId).first('p2.partnerType'),
          addon_version: async () => q('PartnerAddOnVersion').where({ id: p.sourceId }).first('id'),
          arrangement: async () => q('PartnerCommercialArrangement').where({ id: p.sourceId }).first('id'),
          cohort: async () => q('PartnerCohort').where({ id: p.sourceId }).first('id'),
          account: async () => q('PartnerBillingAccount').where({ id: p.sourceId }).first('id'),
        }[p.sourceType];
        const found = await exists();
        if (!found) refuse('invalid_field', 400, { field: 'sourceId' });
        if (found.partnerType && !meter.partnerTypes.includes(found.partnerType)) refuse('meter_not_for_partner_type', 409);
        const quantity = Number(p.quantity);
        if (!(quantity === UNLIMITED || quantity > 0)) refuse('invalid_field', 400, { field: 'quantity' });
        const period = p.period ?? 'usage_period';
        if (!ALLOWANCE_PERIODS.includes(period)) refuse('invalid_field', 400, { field: 'period' });
        const priority = p.priority ?? 100;
        if (!Number.isInteger(priority) || priority < 0 || priority > 1000) refuse('invalid_field', 400, { field: 'priority' });
        const from = dateOr(p.effectiveFrom, now()); const to = when(p.effectiveTo);
        if (from === undefined || to === undefined || (to && to <= from)) refuse('invalid_field', 400, { field: 'effectiveTo' });
        return { payload: { meterId: meter.id, sourceType: p.sourceType, sourceId: p.sourceId, quantity, period, priority, effectiveFrom: iso(from), effectiveTo: to ? iso(to) : null }, summary: { title: `TEST usage allowance: ${meter.key}`, sourceType: p.sourceType, quantity: quantity === UNLIMITED ? 'unlimited' : quantity, period } };
      },
      async apply(trx, r, p, approver) {
        const id = uid('pual');
        await trx('PartnerUsageAllowance').insert({ id, meterId: p.meterId, sourceType: p.sourceType, sourceId: p.sourceId, quantity: p.quantity, period: p.period, priority: p.priority, effectiveFrom: p.effectiveFrom, effectiveTo: p.effectiveTo, status: 'approved', requestId: r.id, createdBy: r.requestedBy, approvedBy: approver, isTest: true });
        return { refType: 'usage_allowance', refId: id };
      },
    },
    usage_allowance_end: {
      async prepare(q, p) {
        const a = await q('PartnerUsageAllowance').where({ id: String(p.allowanceId || ''), status: 'approved' }).first();
        if (!a) refuse('not_found', 404);
        const at = dateOr(p.effectiveTo, now());
        if (at === undefined || at < new Date(now().getTime() - 60_000)) refuse('invalid_field', 400, { field: 'effectiveTo' });
        return { payload: { allowanceId: a.id, effectiveTo: iso(at) }, summary: { title: 'End a usage allowance', effectiveTo: iso(at), effect: 'Usage before that date keeps what it was given.' } };
      },
      async apply(trx, r, p) {
        await trx('PartnerUsageAllowance').where({ id: p.allowanceId, status: 'approved' }).update({ status: 'ended', effectiveTo: p.effectiveTo });
        return { refType: 'usage_allowance', refId: p.allowanceId };
      },
    },
    // P4C-D2: an administrator records the PARTNER's written authorisation; a second person approves it.
    usage_overage_authorize: {
      async prepare(q, p) {
        if (p.action === 'revoke') {
          const a = await q('PartnerUsageOverageAuthorization').where({ id: String(p.authorizationId || ''), status: 'active' }).first();
          if (!a) refuse('not_found', 404);
          return { billingAccountId: a.billingAccountId, payload: { action: 'revoke', authorizationId: a.id }, summary: { title: 'Revoke an overage authorisation', effect: 'Usage after now is no longer covered; what was rated stays.' } };
        }
        const account = await findAcc(q, p);
        const ref = str(p.partnerReference, 300);
        if (!ref || ref.length < 5) refuse('invalid_field', 400, { field: 'partnerReference', hint: 'Where the partner authorised it in writing.' });
        const cap = tzs(p.capTzs, { min: 1 });
        if (cap == null) refuse('invalid_field', 400, { field: 'capTzs' });
        let meterId = null;
        if (p.meterId) { const m = await q('PartnerUsageMeter').where({ id: p.meterId }).first(); if (!m) refuse('invalid_field', 400, { field: 'meterId' }); meterId = m.id; }
        const starts = dateOr(p.startsAt, now()); const ends = when(p.expiresAt);
        if (starts === undefined || !ends || ends <= starts || ends > new Date(starts.getTime() + 366 * 86_400_000)) refuse('invalid_field', 400, { field: 'expiresAt', hint: 'An authorisation always expires, within a year.' });
        // Owner policy 2026-12-15: caps are gross (tax included) unless the authorisation says net.
        const includesTax = p.includesTax !== false;
        return { billingAccountId: account.id, payload: { action: 'authorize', billingAccountId: account.id, meterId, capTzs: cap, startsAt: iso(starts), expiresAt: iso(ends), partnerReference: ref, includesTax }, summary: { title: 'Record a partner\'s authorisation of postpaid usage (TEST)', capTzs: cap, basis: includesTax ? 'gross' : 'net', expiresAt: iso(ends), meterId, scope: meterId ? 'meter' : 'account' } };
      },
      async apply(trx, r, p, approver) {
        if (p.action === 'revoke') {
          const a = await trx('PartnerUsageOverageAuthorization').where({ id: p.authorizationId }).first('billingAccountId');
          await lockAccount(trx, a.billingAccountId);
          const done = await trx('PartnerUsageOverageAuthorization').where({ id: p.authorizationId, status: 'active' }).update({ status: 'revoked', revokedAt: now(), revokedBy: approver, revokeRequestId: r.id });
          if (!done) refuse('not_active', 409);
          return { refType: 'usage_overage_authorization', refId: p.authorizationId };
        }
        // P7.0 L-2: the obligation is created here, so a gym owner's billing authority is read again now, inside this
        // transaction and under the gym billing-owner locks. Usage-scoped authority (designated at one or more gyms) is
        // enough: usage is only ever funded at designated gyms. Trainers and vendors are their own account.
        await lockAccount(trx, p.billingAccountId);
        const acc = await trx('PartnerBillingAccount').where({ id: p.billingAccountId }).first('subjectType', 'subjectId');
        if (acc?.subjectType === 'gym_owner' && typeof plans?.authorityGuard === 'function') {
          const denied = await plans.authorityGuard({ self: true, subjectType: acc.subjectType, subjectId: acc.subjectId }, { usageOnly: true })(trx);
          if (denied) refuse(denied.error, denied.status);
        }
        const id = uid('puoa');
        await trx('PartnerUsageOverageAuthorization').insert({ id, billingAccountId: p.billingAccountId, meterId: p.meterId, capTzs: p.capTzs, startsAt: p.startsAt, expiresAt: p.expiresAt, partnerReference: p.partnerReference, includesTax: p.includesTax !== false, status: 'active', requestId: r.id, recordedBy: r.requestedBy, approvedBy: approver, isTest: true });
        return { refType: 'usage_overage_authorization', refId: id };
      },
    },
    usage_budget_set: {
      async prepare(q, p) {
        const account = await findAcc(q, p);
        const budget = p.monthlyBudgetTzs == null ? null : tzs(p.monthlyBudgetTzs);
        const exposure = p.maxPostpaidExposureTzs == null ? null : tzs(p.maxPostpaidExposureTzs);
        if (budget === undefined || exposure === undefined || (budget == null && exposure == null)) refuse('invalid_field', 400, { field: 'monthlyBudgetTzs' });
        const warnAt = p.warnAtPercent ?? DEFAULT_WARN_AT;
        if (!Array.isArray(warnAt) || warnAt.length > 5 || warnAt.some(t => !Number.isInteger(t) || t < 1 || t > 100)) refuse('invalid_field', 400, { field: 'warnAtPercent' });
        let meterId = null;
        if (p.meterId) { const m = await q('PartnerUsageMeter').where({ id: p.meterId }).first(); if (!m) refuse('invalid_field', 400, { field: 'meterId' }); meterId = m.id; }
        return { billingAccountId: account.id, payload: { billingAccountId: account.id, meterId, monthlyBudgetTzs: budget, maxPostpaidExposureTzs: exposure, warnAtPercent: [...new Set(warnAt)].sort((a, b) => a - b), includesTax: p.includesTax !== false }, summary: { title: 'TEST usage budget', monthlyBudgetTzs: budget, maxPostpaidExposureTzs: exposure, includesTax: p.includesTax !== false, effect: 'Warnings and simulated decisions only; nothing is blocked.' } };
      },
      async apply(trx, r, p, approver) {
        await trx('PartnerUsageBudget').where({ billingAccountId: p.billingAccountId, meterId: p.meterId }).whereNull('effectiveTo').update({ effectiveTo: now() });
        const id = uid('pub');
        await trx('PartnerUsageBudget').insert({ id, billingAccountId: p.billingAccountId, meterId: p.meterId, monthlyBudgetTzs: p.monthlyBudgetTzs, maxPostpaidExposureTzs: p.maxPostpaidExposureTzs, warnAtPercent: p.warnAtPercent, includesTax: p.includesTax, effectiveFrom: now(), requestId: r.id, createdBy: r.requestedBy, approvedBy: approver, isTest: true });
        return { refType: 'usage_budget', refId: id };
      },
    },
    // A dispute decided by two people: accept (with the quantity to correct) or reject. Never deletes the original.
    usage_correction: {
      async prepare(q, p) {
        const d = await q('PartnerUsageDispute').where({ id: String(p.disputeId || '') }).first();
        if (!d) refuse('not_found', 404);
        if (!['open', 'under_review'].includes(d.status)) refuse('dispute_closed', 409, { disputeStatus: d.status });
        if (!['accept', 'reject'].includes(p.outcome)) refuse('invalid_field', 400, { field: 'outcome' });
        let correctedQty = 0;
        if (p.outcome === 'accept') {
          correctedQty = Number(p.correctedQty ?? d.disputedQty);
          const e = await q('PartnerUsageEvent').where({ id: d.eventId }).first();
          const already = -num((await q('PartnerUsageEvent').where({ correctsEventId: e.id }).sum({ s: 'quantity' }).first())?.s ?? 0);
          if (!(correctedQty > 0) || correctedQty > num(e.quantity) - already) refuse('invalid_field', 400, { field: 'correctedQty', max: num(e.quantity) - already });
        }
        return { billingAccountId: d.billingAccountId, payload: { disputeId: d.id, outcome: p.outcome, correctedQty, note: str(p.note, 500) }, summary: { title: p.outcome === 'accept' ? 'Correct disputed usage (TEST)' : 'Reject a usage dispute', disputedQty: num(d.disputedQty), correctedQty, reason: d.reason } };
      },
      async apply(trx, r, p, approver) {
        const d = await trx('PartnerUsageDispute').where({ id: p.disputeId }).forUpdate().first();
        if (!['open', 'under_review'].includes(d.status)) refuse('dispute_closed', 409);
        if (p.outcome === 'reject') {
          await trx('PartnerUsageDispute').where({ id: d.id }).update({ status: 'rejected', reviewNote: p.note, reviewedBy: approver, requestId: r.id, resolvedAt: now() });
          await resolveHold(trx, d.id, 'rejected');
          return { refType: 'usage_dispute', refId: d.id };
        }
        const correction = await correct(trx, d, p.correctedQty, approver, r);
        await resolveHold(trx, d.id, 'corrected');
        await trx('PartnerUsageDispute').where({ id: d.id }).update({ status: 'accepted', reviewNote: p.note, reviewedBy: approver, requestId: r.id, correctionEventId: correction.eventId, resolvedAt: now() });
        return { refType: 'usage_dispute', refId: d.id, ...correction };
      },
    },
    // P5A-D1: late usage whose month is closed. Approve: funded with ITS OWN month's allowance, packs, plan and rate, and
    // invoiced in the period open at approval. Reject: recorded as an exception without charge. The closed month never changes.
    usage_late_review: {
      async prepare(q, p) {
        const lr = await q('PartnerUsageLateReview').where({ id: String(p.reviewId || '') }).first();
        if (!lr) refuse('not_found', 404);
        if (lr.status !== 'pending') refuse('review_decided', 409, { reviewStatus: lr.status });
        if (!['approve', 'reject'].includes(p.outcome)) refuse('invalid_field', 400, { field: 'outcome' });
        const e = await q('PartnerUsageEvent').where({ id: lr.eventId }).first();
        return { billingAccountId: lr.billingAccountId, payload: { reviewId: lr.id, outcome: p.outcome, note: str(p.note, 500) }, summary: { title: p.outcome === 'approve' ? 'Fund late usage in its own month (TEST)' : 'Reject late usage (no charge)', quantity: num(e.quantity), belongsToMonth: e.belongsToPeriodStart, occurredAt: iso(e.occurredAt) } };
      },
      async apply(trx, r, p, approver) {
        const peek = await trx('PartnerUsageLateReview').where({ id: p.reviewId }).first();
        await lockAccount(trx, peek.billingAccountId);
        const lr = await trx('PartnerUsageLateReview').where({ id: p.reviewId }).forUpdate().first();
        if (lr.status !== 'pending') refuse('review_decided', 409);
        const e = await trx('PartnerUsageEvent').where({ id: lr.eventId }).first();
        const account = await trx('PartnerBillingAccount').where({ id: lr.billingAccountId }).first();
        const { period: open } = await periodFor(trx, account.id, now());
        let outcome;
        if (p.outcome === 'approve') {
          const version = await trx('PartnerUsageMeterVersion').where({ id: e.meterVersionId }).first();
          const rows = await allocate(trx, e, version, account, { invoicePeriodId: open.id });
          outcome = { invoicePeriodId: open.id, allocations: rows.map(x => ({ funding: x.funding, quantity: num(x.quantity) })) };
        } else {
          await trx('PartnerUsageAllocation').insert({ id: uid('pua'), eventId: e.id, billingAccountId: account.id, meterId: e.meterId, periodId: open.id, entitlementPeriodId: lr.entitlementPeriodId, funding: 'exception', fundingId: null, quantity: e.quantity, reason: 'late_rejected', dedupeKey: `alloc:${e.id}:0`, isTest: true }).onConflict('dedupeKey').ignore();
          outcome = { invoicePeriodId: open.id, allocations: [{ funding: 'exception', quantity: num(e.quantity) }] };
        }
        await trx('PartnerUsageLateReview').where({ id: lr.id }).update({ status: p.outcome === 'approve' ? 'approved' : 'rejected', requestId: r.id, decidedBy: approver, decidedAt: now(), note: p.note, outcome: JSON.stringify(outcome) });
        return { refType: 'usage_late_review', refId: lr.id };
      },
    },
    // P5b: resuming capture after a kill needs two people; the boundary is recorded in the switch log.
    usage_capture_resume: {
      async prepare(q, p) {
        const sw = await q('PartnerUsageCaptureSwitch').where({ id: 'capture' }).first();
        if (!sw?.killed) refuse('capture_not_killed', 409);
        return { billingAccountId: null, payload: { note: str(p.note, 300) }, summary: { title: 'Resume usage capture (TEST)', killedBy: sw.killedBy, killReason: sw.killReason, serverSwitchesOn: !!(usageOn() && adaptersOn()) } };
      },
      async apply(trx, r, p, approver) {
        await trx.raw(`SELECT set_config('fitflex.actor', ?, true)`, [String(approver)]);
        const done = await trx('PartnerUsageCaptureSwitch').where({ id: 'capture', killed: true }).update({ killed: false, killedBy: null, killReason: null, updatedAt: now() });
        if (!done) refuse('capture_not_killed', 409);
        return { refType: 'usage_capture', refId: 'capture' };
      },
    },
    // P5b: given-up outbox rows (dead letters) are tried again only when two people agree; the ledger key keeps it harmless.
    usage_outbox_replay: {
      async prepare(q, p) {
        const ids = Array.isArray(p.outboxIds) ? [...new Set(p.outboxIds.map(Number))].filter(Number.isSafeInteger) : [];
        if (!ids.length || ids.length > 500) refuse('invalid_field', 400, { field: 'outboxIds', max: 500 });
        const rows = await q('PartnerUsageOutbox').whereIn('id', ids).select('id', 'outcome', 'source');
        if (rows.length !== ids.length || rows.some(r => r.outcome !== 'gave_up')) refuse('not_dead_letters', 409, { hint: 'Only rows that gave up can be replayed.' });
        return { billingAccountId: null, payload: { outboxIds: ids.sort((a, b) => a - b) }, summary: { title: `Replay ${ids.length} given-up capture row(s) (TEST)`, sources: [...new Set(rows.map(r => r.source))] } };
      },
      async apply(trx, r, p, approver) {
        const done = await trx('PartnerUsageOutbox').whereIn('id', p.outboxIds).where({ outcome: 'gave_up' }).update({ doneAt: null, outcome: null, attempts: 0, nextAttemptAt: now(), claimedAt: null, claimedBy: null, lastError: null });
        if (done !== p.outboxIds.length) refuse('not_dead_letters', 409);
        await trx('PartnerUsageOutboxReplay').insert({ id: uid('puor'), outboxIds: p.outboxIds, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver });
        return { refType: 'usage_outbox_replay', refId: r.id };
      },
    },
    // P5a I2 §7: a rating held as unreconciled is only released by two people, AFTER its exceptions are resolved and the
    // rating still matches its allocation and its rate version. It moves to the period open now (void + new row).
    // P5c gate (BL-53 follow-up): two people set a drifted running total back to the exact recount and close its alert.
    usage_overage_use_repair: {
      async prepare(q, p) {
        const alert = await q('PartnerUsageOverageUseAlert').where({ id: String(p.alertId || '') }).first();
        if (!alert) refuse('not_found', 404);
        if (alert.status !== 'open') refuse('alert_not_open', 409);
        const now_ = (await q.raw(`${RECOUNT_SQL} WHERE o.id = ?`, [alert.authorizationId])).rows[0];
        return { billingAccountId: alert.billingAccountId, payload: { alertId: alert.id },
          summary: { title: 'Repair a running overage total (TEST)', authorizationId: alert.authorizationId, runningNetTzs: now_.usedNetTzs == null ? null : n(now_.usedNetTzs), exactNetTzs: n(now_.used), exactRatings: Number(now_.n),
            warnings: [{ code: 'changes_no_rating_or_charge' }] } };
      },
      async apply(trx, r, p, approver) {
        const peek = await trx('PartnerUsageOverageUseAlert').where({ id: p.alertId }).first('billingAccountId');
        // The account lock first (every rating writer holds it), then the total's own row, then the recount: a rating
        // committed while we waited is in the recount, and no trigger can change the row between recount and write.
        await lockAccount(trx, peek.billingAccountId);
        const alert = await trx('PartnerUsageOverageUseAlert').where({ id: p.alertId }).forUpdate().first();
        if (alert.status !== 'open') refuse('alert_not_open', 409);
        await trx('PartnerUsageOverageUse').where({ authorizationId: alert.authorizationId }).forUpdate().first('authorizationId');
        const c = (await trx.raw('SELECT c.used, c.n FROM "PartnerUsageOverageAuthorization" o, LATERAL partner_usage_overage_use_count(o) c WHERE o.id = ?', [alert.authorizationId])).rows[0];
        const before = await trx('PartnerUsageOverageUse').where({ authorizationId: alert.authorizationId }).first();
        await trx.raw(`INSERT INTO "PartnerUsageOverageUse" ("authorizationId", "usedNetTzs", ratings, "updatedAt") VALUES (?, ?, ?, now())
          ON CONFLICT ("authorizationId") DO UPDATE SET "usedNetTzs" = EXCLUDED."usedNetTzs", ratings = EXCLUDED.ratings, "updatedAt" = now()`, [alert.authorizationId, c.used, c.n]);
        await trx('PartnerUsageOverageUseAlert').where({ id: alert.id }).update({ status: 'repaired', closedAt: now(), closedBy: approver, repairRequestId: r.id });
        await onceEvent(trx, { kind: 'usage_overage_total_repaired', billingAccountId: alert.billingAccountId, refType: 'usage_overage_authorization', refId: alert.authorizationId, actor: approver, dedupeKey: `usage_overage_total_repaired:${alert.id}`,
          data: { alertId: alert.id, before: before ? { usedNetTzs: n(before.usedNetTzs), ratings: before.ratings } : null, after: { usedNetTzs: n(c.used), ratings: Number(c.n) }, requestedBy: r.requestedBy } });
        await audit(trx, { actor: approver, action: 'partner_usage_overage_total_repaired', target: alert.authorizationId, before: before ? { usedNetTzs: n(before.usedNetTzs), ratings: before.ratings } : null, after: { usedNetTzs: n(c.used), ratings: Number(c.n) }, reason: r.reason });
        return { refType: 'usage_overage_alert', refId: alert.id };
      },
    },
    usage_held_release: {
      async prepare(q, p) {
        const rt = await q('PartnerUsageRating').where({ id: String(p.ratingId || '') }).first();
        if (!rt) refuse('not_found', 404);
        if (rt.status !== 'held' || rt.holdReason !== 'unreconciled') refuse('not_held_unreconciled', 409, { ratingStatus: rt.status, holdReason: rt.holdReason ?? null });
        await validateHeld(q, rt);
        return { billingAccountId: rt.billingAccountId, payload: { ratingId: rt.id, note: str(p.note, 500) }, summary: { title: 'Release held usage to the open period (TEST)', billableQty: num(rt.billableQty), amountTzs: n(rt.amountTzs) } };
      },
      async apply(trx, r, p, approver) {
        const peek = await trx('PartnerUsageRating').where({ id: p.ratingId }).first('billingAccountId');
        await lockAccount(trx, peek.billingAccountId);
        const rt = await trx('PartnerUsageRating').where({ id: p.ratingId }).forUpdate().first();
        if (rt.status !== 'held' || rt.holdReason !== 'unreconciled') refuse('not_held_unreconciled', 409);
        await validateHeld(trx, rt);
        const { period: open } = await periodFor(trx, rt.billingAccountId, now());
        const replacement = await moveRating(trx, rt, open, 'released_to_open_period');
        await onceEvent(trx, { kind: 'usage_hold_released', billingAccountId: rt.billingAccountId, refType: 'usage_rating', refId: rt.id, actor: approver, dedupeKey: `usage_hold_released:${rt.id}`, data: { replacement, periodId: open.id, requestId: r.id } });
        return { refType: 'usage_rating', refId: replacement };
      },
    },
  };
  /** A held rating is only releasable when nothing is open against its event and it still matches its sources. */
  async function validateHeld(q, rt) {
    const open = await q('PartnerUsageException').where({ eventId: rt.eventId, status: 'open' }).count({ c: '*' }).first();
    if (n(open?.c) > 0) refuse('exception_still_open', 409, { open: n(open.c) });
    const disputed = await q('PartnerUsageDispute').where({ eventId: rt.eventId }).whereIn('status', ['open', 'under_review']).first('id');
    if (disputed) refuse('dispute_still_open', 409);
    const alloc = await q('PartnerUsageAllocation').where({ id: rt.allocationId }).first();
    const rate = await q('PartnerUsageRateVersion').where({ id: rt.rateVersionId }).first();
    if (!alloc || toMilli(alloc.quantity) < toMilli(rt.billableQty)) refuse('quantity_mismatch', 409);
    if (!rate || n(rate.unitPriceTzs) !== n(rt.unitPriceTzs) || rateAmount(num(rt.billableQty), n(rt.unitPriceTzs)) !== n(rt.amountTzs)) refuse('price_mismatch', 409);
  }
  /** Void a rating and add the same rating in another (open) period. Returns the new rating's id. */
  async function moveRating(trx, rt, period, why) {
    await trx('PartnerUsageRating').where({ id: rt.id }).update({ status: 'void', voidReason: why });
    const id = uid('pur');
    await trx('PartnerUsageRating').insert({ ...rt, id, periodId: period.id, status: 'rated', holdReason: null, voidReason: null, chargeId: null, supersedesId: rt.id, sourceKey: `usage-rating:${rt.allocationId}:${why}:${rt.id}`, ratedAt: now() });
    return id;
  }
  for (const h of Object.values(HANDLERS)) { const prepare = h.prepare; h.prepare = (q, p) => { if (!usageOn()) refuse('feature_disabled', 404); return prepare(q, p); }; }
  if (registerKinds) billing.registerRequestKinds(HANDLERS);

  /**
   * An accepted dispute: a correction event (negative quantity) that points at the original, and the funding given back,
   * last funded first. The original event, its allocations and its ratings are never changed (P5a: a re-rating voids the
   * old rating and adds a new one). P5a fixes:
   *  - P5A-X4: only what is still correctable is given back. Earlier corrections are netted per funding source, under the
   *    account lock, so no unit, pack restoration or credit is ever given twice, however many partial disputes there are.
   *  - P5A-X5 / P5A-D2: usage already on an issued invoice is credited by the invoice's state, tax-inclusive in the
   *    proportion of the invoice line: what is still owed is reduced by a credit note (never spendable); what was already
   *    paid becomes non-cash account credit. A charge on a draft invoice or on a void invoice is refused (staff issue or
   *    cancel it first). Never a cash refund.
   *  - Pack units go back into the pack; if the pack has expired meanwhile they are recorded as expired at once.
   */
  async function correct(trx, d, qty, approver, request) {
    const peek = await trx('PartnerUsageEvent').where({ id: d.eventId }).first('billingAccountId');
    await lockAccount(trx, peek.billingAccountId);
    const e = await trx('PartnerUsageEvent').where({ id: d.eventId }).forUpdate().first();
    const meter = await trx('PartnerUsageMeter').where({ id: e.meterId }).first();
    const corrections = await trx('PartnerUsageEvent').where({ correctsEventId: e.id }).select('id');
    const already = -num((await trx('PartnerUsageEvent').where({ correctsEventId: e.id }).sum({ s: 'quantity' }).first())?.s ?? 0);
    if (!(qty > 0) || toMilli(qty) > toMilli(num(e.quantity)) - toMilli(already)) refuse('exceeds_correctable_quantity', 409, { correctable: fromMilli(toMilli(num(e.quantity)) - toMilli(already)) });
    const { period, late } = await periodFor(trx, e.billingAccountId, now());
    const [c] = await trx('PartnerUsageEvent').insert({
      id: uid('pue'), idempotencyKey: `${e.idempotencyKey}:correction:${d.id}`, billingAccountId: e.billingAccountId, partnerType: e.partnerType, meterId: e.meterId, meterVersionId: e.meterVersionId,
      sourceSystem: e.sourceSystem, sourceEventId: e.sourceEventId, quantity: -qty, unit: e.unit, occurredAt: e.occurredAt, confirmedAt: now(), status: 'verified',
      correctsEventId: e.id, periodId: period.id, late, authorizationRef: `dispute:${d.id}`, recordedBy: approver, isTest: true,
      entitlementPeriodId: e.entitlementPeriodId ?? e.periodId,
    }).returning('*');
    // What each funding source still holds for this event, after earlier corrections.
    const given = new Map();
    if (corrections.length) {
      for (const g of await trx('PartnerUsageAllocation').whereIn('eventId', corrections.map(x => x.id)).select('funding', 'fundingId', 'quantity')) {
        const k = `${g.funding}:${g.fundingId}`; given.set(k, (given.get(k) || 0n) + (-toMilli(g.quantity)));
      }
    }
    const rank = { exception: 0, overage: 1, pack: 2, allowance: 3, unlimited: 4 };
    const allocs = (await trx('PartnerUsageAllocation').where({ eventId: e.id }).where('quantity', '>', 0)).sort((a, b) => rank[a.funding] - rank[b.funding]);
    let left = toMilli(qty); let i = 0;
    const credits = [];
    for (const a of allocs) {
      if (left <= 0n) break;
      const k = `${a.funding}:${a.fundingId}`;
      const usedBefore = given.get(k) || 0n;
      const holds = toMilli(a.quantity) - (usedBefore > toMilli(a.quantity) ? toMilli(a.quantity) : usedBefore);
      given.set(k, usedBefore > toMilli(a.quantity) ? usedBefore - toMilli(a.quantity) : 0n);
      if (holds <= 0n) continue;
      const back = holds < left ? holds : left;
      left -= back;
      const q = fromMilli(back);
      await trx('PartnerUsageAllocation').insert({ id: uid('pua'), eventId: c.id, billingAccountId: a.billingAccountId, meterId: a.meterId, periodId: a.periodId, entitlementPeriodId: a.entitlementPeriodId ?? a.periodId, funding: a.funding, fundingId: a.fundingId, quantity: -q, reason: 'corrected', dedupeKey: `alloc:${c.id}:${i}`, isTest: true });
      i += 1;
      if (a.funding === 'pack') {
        const pack = await trx('PartnerUsagePack').where({ id: a.fundingId }).forUpdate().first();
        const over = pack.status === 'expired' || (pack.expiresAt && new Date(pack.expiresAt) <= now());
        await trx('PartnerUsagePack').where({ id: pack.id }).update({ correctedQty: trx.raw('"correctedQty" + ?', [q]), ...(over ? { expiredQty: trx.raw('"expiredQty" + ?', [q]) } : { status: trx.raw(`CASE WHEN status = 'exhausted' THEN 'active' ELSE status END`) }), updatedAt: now() });
        await packEvent(trx, { packId: pack.id, kind: 'corrected', quantity: q, eventId: c.id, dedupeKey: `pack:${pack.id}:corrected:${c.id}`, actor: approver });
        if (over) await packEvent(trx, { packId: pack.id, kind: 'expired', quantity: q, eventId: c.id, dedupeKey: `pack:${pack.id}:expired:${c.id}`, actor: approver });
      }
      if (a.funding === 'overage') {
        const rating = await trx('PartnerUsageRating').where({ allocationId: a.id }).whereNot('status', 'void').forUpdate().first();
        if (!rating) continue;
        if (rating.status === 'invoiced') {
          credits.push((await correctOnDraft(trx, { d, rating, qty: q, approver, request })) || await creditInvoicedUsage(trx, { d, rating, qty: q, approver, request }));
        } else {
          // Not invoiced yet: void the rating and rate what is left again, at the same price. Both rows stay.
          const keep = fromMilli(toMilli(rating.billableQty) - back);
          await trx('PartnerUsageRating').where({ id: rating.id }).update({ status: 'void', voidReason: 'corrected' });
          let replacement = null;
          if (keep > 0) {
            replacement = uid('pur');
            await trx('PartnerUsageRating').insert({ ...rating, id: replacement, billableQty: keep, amountTzs: rateAmount(keep, n(rating.unitPriceTzs)), status: rating.status, supersedesId: rating.id, voidReason: null, chargeId: null, sourceKey: `usage-rating:${a.id}:${c.id}`, ratedAt: now() });
          }
          await onceEvent(trx, { kind: 'usage_rerated', billingAccountId: a.billingAccountId, refType: 'usage_rating', refId: rating.id, actor: approver, dedupeKey: `usage_rerated:${rating.id}:${c.id}`, data: { voided: rating.id, replacement, billableQtyBefore: num(rating.billableQty), billableQtyAfter: keep, disputeId: d.id } });
        }
      }
    }
    const creditTzs = credits.reduce((sum, x) => sum + x.totalTzs, 0);
    return { eventId: c.id, creditTzs, credits };
  }
  /** The charge that now carries a charge's usage: an earlier correction on a draft may have replaced it (P5B-D1). */
  async function liveCharge(trx, chargeId) {
    let id = chargeId;
    for (let i = 0; i < 50 && id; i += 1) {
      const c = await trx('PartnerUsageDraftCorrection').where({ originalChargeId: id }).first('replacementChargeId');
      if (!c) return trx('PartnerCharge').where({ id }).first();
      id = c.replacementChargeId;
    }
    return null; // fully corrected away
  }
  /** P5B-D1: an accepted correction on a charge that is not on an issued invoice: replace it, never issue it wrong first. */
  async function correctOnDraft(trx, { d, rating, qty, approver, request }) {
    const live = await liveCharge(trx, rating.chargeId);
    if (!live) refuse('already_fully_corrected', 409);
    if (!Number.isInteger(qty)) refuse('fractional_usage_charge', 409, { correctedQty: qty });
    if (!live.invoiceId) refuse('charge_not_on_invoice', 409, { chargeStatus: live.status, hint: 'Put the charge on a draft, or cancel it by request.' });
    const invoice = await trx('PartnerInvoice').where({ id: live.invoiceId }).forUpdate().first();
    if (invoice.status !== 'draft') return null;  // issued: the P5A-D2 path applies
    if (qty > live.quantity) refuse('correction_exceeds_charge', 409, { chargeQuantity: live.quantity });
    const out = await billing.internals.replaceChargeOnDraft(trx, { chargeId: live.id, quantity: live.quantity - qty, reason: 'usage_corrected', actor: approver, key: d.id });
    await trx('PartnerUsageDraftCorrection').insert({
      id: uid('pudc'), disputeId: d.id, invoiceId: invoice.id, originalChargeId: live.id, replacementChargeId: out.replacement?.id ?? null, correctedQty: qty,
      quantityBefore: out.before.quantity, quantityAfter: out.after.quantity, chargeGrossBefore: out.before.chargeGrossTzs, chargeGrossAfter: out.after.chargeGrossTzs,
      invoiceTotalBefore: out.before.invoiceTotalTzs, invoiceTotalAfter: out.after.invoiceTotalTzs, requestId: request?.id ?? null, approvedBy: approver, isTest: true,
    });
    return { draft: true, invoiceId: invoice.id, originalChargeId: live.id, replacementChargeId: out.replacement?.id ?? null, before: out.before, after: out.after, totalTzs: out.before.chargeGrossTzs - out.after.chargeGrossTzs };
  }
  /** Close the dispute's hold, if it has one. */
  const resolveHold = (trx, disputeId, resolution) => trx('PartnerUsageDraftHold').where({ disputeId, status: 'open' }).update({ status: 'resolved', resolution, resolvedAt: now() });
  /** P5A-D2: give back invoiced usage by the invoice's state. Capped per charge across every correction. */
  async function creditInvoicedUsage(trx, { d, rating, qty, approver, request }) {
    const live = await liveCharge(trx, rating.chargeId);
    if (!live) refuse('already_fully_corrected', 409);
    const line = await trx('PartnerInvoiceLine').where({ chargeId: live.id }).first();
    const invoice = line ? await trx('PartnerInvoice').where({ id: line.invoiceId }).forUpdate().first() : null;
    if (!invoice) refuse('invoice_not_found', 404);
    if (!['issued', 'partially_paid', 'paid'].includes(invoice.status)) refuse('invoice_not_creditable', 409, { invoiceStatus: invoice.status });
    const listTzs = rateAmount(qty, n(rating.unitPriceTzs));
    const netTzs = listTzs - percentOf(listTzs, rating.discountPercent);
    // Tax in the proportion the invoice line carries it (the line's own net and gross).
    const totalTzs = n(line.netTzs) > 0 ? Math.round((netTzs * n(line.grossTzs)) / n(line.netTzs)) : netTzs;
    const before = n((await trx('PartnerUsageCorrectionCredit').where({ chargeId: live.id }).sum({ t: 'totalTzs' }).first())?.t);
    if (before + totalTzs > n(line.grossTzs)) refuse('correction_exceeds_charge', 409, { chargeGrossTzs: n(line.grossTzs), alreadyCreditedTzs: before });
    const balance = Number(invoice.totalTzs) - Number(invoice.paidTzs) - Number(invoice.creditedTzs);
    const reduce = Math.min(totalTzs, Math.max(0, balance));
    const parts = [['reduce_balance', reduce], ['account_credit', totalTzs - reduce]].filter(([, amt]) => amt > 0);
    const out = { totalTzs, netTzs, notes: [] };
    for (const [disposition, amountTzs] of parts) {
      const note = await billing.internals.issueCreditNote(trx, { invoiceId: invoice.id, amountTzs, disposition, reason: `Usage correction (dispute ${d.id})`, requestId: request?.id ?? null, requestedBy: request?.requestedBy ?? approver, approver });
      await trx('PartnerUsageCorrectionCredit').insert({ id: uid('pucc'), disputeId: d.id, ratingId: rating.id, chargeId: live.id, invoiceId: invoice.id, disposition, totalTzs: amountTzs, creditNoteId: note.refId, isTest: true });
      out.notes.push({ disposition, amountTzs, creditNoteId: note.refId, number: note.number });
    }
    return out;
  }

  // ── Disputes ──────────────────────────────────────────────────────────────
  const disputeShape = x => ({ id: x.id, billingAccountId: x.billingAccountId, eventId: x.eventId, disputedQty: num(x.disputedQty), reason: x.reason, note: x.note ?? null, supportingRef: x.supportingRef ?? null, raisedBy: x.raisedBy, raisedRole: x.raisedRole, status: x.status, reviewNote: x.reviewNote ?? null, reviewedBy: x.reviewedBy ?? null, correctionEventId: x.correctionEventId ?? null, requestId: x.requestId ?? null, createdAt: iso(x.createdAt), resolvedAt: iso(x.resolvedAt) });
  async function raiseDispute({ eventId, disputedQty, reason, note, supportingRef, actor, role, billingAccountId = null }) {
    if (!usageOn()) return off();
    if (!DISPUTE_REASONS.includes(reason)) return fail('invalid_field', 400, { field: 'reason', allowed: DISPUTE_REASONS });
    return run(async (trx) => {
      const e = await trx('PartnerUsageEvent').where({ id: String(eventId || '') }).first();
      if (!e || (billingAccountId && e.billingAccountId !== billingAccountId)) refuse('not_found', 404);
      if (e.correctsEventId || e.status !== 'verified') refuse('not_disputable', 409);
      await lockAccount(trx, e.billingAccountId);
      // P5A-X4: a dispute can only cover what earlier corrections have not already given back.
      const already = -num((await trx('PartnerUsageEvent').where({ correctsEventId: e.id }).sum({ s: 'quantity' }).first())?.s ?? 0);
      const correctable = fromMilli(toMilli(num(e.quantity)) - toMilli(already));
      if (!(correctable > 0)) refuse('already_fully_corrected', 409);
      const qty = Number(disputedQty ?? correctable);
      if (!(qty > 0) || toMilli(qty) > toMilli(correctable)) refuse('invalid_field', 400, { field: 'disputedQty', max: correctable });
      const id = uid('pud');
      const ins = await trx('PartnerUsageDispute').insert({ id, billingAccountId: e.billingAccountId, eventId: e.id, disputedQty: qty, reason, note: str(note, 500), supportingRef: str(supportingRef, 300), raisedBy: actor, raisedRole: role === 'partner' ? 'partner' : 'admin', status: 'open', isTest: true }).onConflict().ignore().returning('*');
      if (!ins.length) refuse('dispute_already_open', 409);
      // Rated, uninvoiced usage on that event is held until the dispute is decided: disputed usage is never invoiced automatically.
      await trx('PartnerUsageRating').where({ eventId: e.id, status: 'rated' }).update({ status: 'held', holdReason: 'disputed' });
      // P5b I2 §1: usage already charged but not on an ISSUED invoice: that charge is held, and its draft cannot be issued.
      const holds = [];
      for (const chargeId of new Set(await trx('PartnerUsageRating').where({ eventId: e.id, status: 'invoiced' }).whereNotNull('chargeId').pluck('chargeId'))) {
        const live = await liveCharge(trx, chargeId);
        if (!live || live.status === 'cancelled') continue;
        // Same row lock as issuing: a dispute and an issue of the same draft never interleave.
        const inv = live.invoiceId ? await trx('PartnerInvoice').where({ id: live.invoiceId }).forUpdate().first('status') : null;
        if (inv && inv.status !== 'draft') continue;
        await trx('PartnerUsageDraftHold').insert({ id: uid('pudh'), disputeId: id, chargeId: live.id, billingAccountId: e.billingAccountId, status: 'open', isTest: true });
        holds.push(live.id);
        break; // one hold per dispute: an event's overage is on one charge
      }
      await audit(trx, { actor, action: 'partner_usage_dispute_raised', target: id, after: { eventId: e.id, qty, reason, role, heldCharges: holds } });
      return { status: 201, dispute: disputeShape(ins[0]) };
    });
  }
  /** Disputes for staff. Filters: status (open = open | under_review, default; resolved; all), billingAccountId. */
  async function disputes(f = {}) {
    if (!usageOn()) return off();
    let q = db('PartnerUsageDispute');
    if (f.status === 'resolved') q = q.whereIn('status', ['accepted', 'rejected']);
    else if (f.status !== 'all') q = q.whereIn('status', ['open', 'under_review']);
    if (f.billingAccountId) q = q.where({ billingAccountId: String(f.billingAccountId) });
    const rows = await q.orderBy('createdAt', 'desc').limit(pageSize(f.limit));
    const accounts = await accountViews(rows.map(r => r.billingAccountId));
    return { status: 200, isTestData: true, rows: rows.map(r => ({ ...disputeShape(r), partner: accounts.get(r.billingAccountId) || null })) };
  }
  async function reviewDispute({ id, note, actor }) {
    if (!usageOn()) return off();
    return run(async (trx) => {
      const d = await trx('PartnerUsageDispute').where({ id }).forUpdate().first();
      if (!d) refuse('not_found', 404);
      if (d.status !== 'open') refuse('dispute_not_open', 409);
      const [u] = await trx('PartnerUsageDispute').where({ id }).update({ status: 'under_review', reviewNote: str(note, 500), reviewedBy: actor }).returning('*');
      return { status: 200, dispute: disputeShape(u) };
    });
  }
  /** After a dispute is decided, held ratings of that event go back to rated (rejected) or stay void (accepted). */
  async function releaseHolds(trx, accountId, openPeriod) {
    const decided = await trx('PartnerUsageDispute').where({ billingAccountId: accountId }).whereIn('status', ['accepted', 'rejected']).select('eventId');
    if (!decided.length) return 0;
    const stillOpen = await trx('PartnerUsageDispute').where({ billingAccountId: accountId }).whereIn('status', ['open', 'under_review']).pluck('eventId');
    const held = await trx('PartnerUsageRating as r').join('PartnerUsagePeriod as p', 'p.id', 'r.periodId').where({ 'r.billingAccountId': accountId, 'r.status': 'held', 'r.holdReason': 'disputed' })
      .whereIn('r.eventId', decided.map(x => x.eventId)).whereNotIn('r.eventId', stillOpen.length ? stillOpen : ['-']).select('r.*', 'p.status as periodStatus');
    for (const rt of held) {
      const { periodStatus, ...row } = rt;
      // Still in an open period: back to rated. Its period closed meanwhile: moved to the period being closed now.
      if (periodStatus !== 'closed') await trx('PartnerUsageRating').where({ id: row.id }).update({ status: 'rated', holdReason: null });
      else await moveRating(trx, row, openPeriod, 'dispute_decided_after_close');
    }
    return held.length;
  }

  // ── Periods: review and close (idempotent) ────────────────────────────────
  /** Close a period: rated, undisputed, reconciled usage becomes usage charges on the consolidated invoice. Once. */
  async function closePeriod({ periodId, actor }) {
    if (!usageOn()) return off();
    const out = await run(async (trx) => {
      const peek = await trx('PartnerUsagePeriod').where({ id: periodId }).first('billingAccountId');
      if (!peek) refuse('not_found', 404);
      // Same lock as ingestion, rating, corrections and late approvals: none of them can interleave with a close.
      await lockAccount(trx, peek.billingAccountId);
      const p = await trx('PartnerUsagePeriod').where({ id: periodId }).forUpdate().first();
      if (p.status === 'closed') return { status: 200, period: periodShape(p), repeated: true };
      const at = now();
      if (at < new Date(p.endsAt)) refuse('period_not_ended', 409, { endsAt: iso(p.endsAt) });
      if (at < new Date(p.closesAt) && p.status !== 'review') refuse('period_in_reconciliation_window', 409, { closesAt: iso(p.closesAt), hint: 'Put the period in review to close it early.' });
      await releaseHolds(trx, p.billingAccountId, p);
      // Unreconciled or disputed usage stays out: held ratings are not charged, and are carried to the next period.
      const blocked = await trx('PartnerUsageException').where({ periodId: p.id, status: 'open' }).whereIn('kind', ['quantity_mismatch', 'price_mismatch', 'unallocated', 'unrated', 'duplicate']).pluck('eventId');
      if (blocked.length) await trx('PartnerUsageRating').where({ periodId: p.id, status: 'rated' }).whereIn('eventId', blocked.filter(Boolean)).update({ status: 'held', holdReason: 'unreconciled' });
      const ratings = await trx('PartnerUsageRating').where({ periodId: p.id, status: 'rated' }).forUpdate();
      const account = await trx('PartnerBillingAccount').where({ id: p.billingAccountId }).forUpdate().first();
      // One charge per meter and rate version: a deterministic identity, never two charges for the same period.
      const groups = new Map();
      for (const r of ratings) {
        const k = `${r.meterId}:${r.rateVersionId}`;
        const g = groups.get(k) || { meterId: r.meterId, rateVersionId: r.rateVersionId, unitPriceTzs: n(r.unitPriceTzs), milli: 0n, ids: [] };
        g.milli += toMilli(r.billableQty); g.ids.push(r.id); groups.set(k, g);
      }
      const charges = [];
      for (const g of groups.values()) {
        if (g.milli % 1000n !== 0n) refuse('fractional_usage_charge', 409, { meterId: g.meterId });
        const qty = Number(g.milli / 1000n);
        if (qty < 1) continue;
        const meter = await trx('PartnerUsageMeter').where({ id: g.meterId }).first();
        const { charge } = await createCharge(trx, { account, sourceType: 'usage', sourceKey: `usage:${p.id}:${g.meterId}:${g.rateVersionId}`, description: `TEST usage: ${meter.name}, ${monthLabel(p.startsAt)}`, periodStart: p.startsAt, periodEndAt: p.endsAt, quantity: qty, unitPriceTzs: g.unitPriceTzs, actor });
        await trx('PartnerUsageRating').whereIn('id', g.ids).update({ status: 'invoiced', chargeId: charge.id });
        charges.push(charge);
      }
      let invoice = null;
      const pending = charges.filter(c => c.status === 'pending').map(c => c.id);
      if (pending.length) invoice = (await draftOrJoin(trx, { account, chargeIds: pending, actor })).invoice;
      const held = await trx('PartnerUsageRating').where({ periodId: p.id, status: 'held' }).count({ c: '*' }).first();
      const summary = { charges: charges.map(c => ({ id: c.id, status: c.status, grossTzs: n(c.grossTzs) })), invoiceId: invoice?.id ?? null, heldRatings: n(held?.c) };
      const [u] = await trx('PartnerUsagePeriod').where({ id: p.id }).update({ status: 'closed', closedAt: at, closedBy: actor, closeSummary: JSON.stringify(summary) }).returning('*');
      await onceEvent(trx, { kind: 'usage_period_closed', billingAccountId: account.id, refType: 'usage_period', refId: p.id, actor, dedupeKey: `usage_period_closed:${p.id}`, data: summary });
      return { status: 200, period: periodShape(u), summary };
    });
    return out;
  }
  async function reviewPeriod({ periodId, actor }) {
    if (!usageOn()) return off();
    return run(async (trx) => {
      const p = await trx('PartnerUsagePeriod').where({ id: periodId }).forUpdate().first();
      if (!p) refuse('not_found', 404);
      if (p.status !== 'open') return { status: 200, period: periodShape(p), repeated: true };
      if (now() < new Date(p.endsAt)) refuse('period_not_ended', 409);
      const [u] = await trx('PartnerUsagePeriod').where({ id: p.id }).update({ status: 'review', reviewedAt: now(), reviewedBy: actor }).returning('*');
      return { status: 200, period: periodShape(u) };
    });
  }
  async function periods(f = {}) {
    if (!usageOn()) return off();
    let q = db('PartnerUsagePeriod');
    if (f.billingAccountId) q = q.where({ billingAccountId: f.billingAccountId });
    if (f.status) q = q.whereIn('status', String(f.status).split(','));
    const rows = await q.orderBy('startsAt', 'desc').limit(pageSize(f.limit));
    const accounts = await accountViews(rows.map(r => r.billingAccountId));
    return { status: 200, isTestData: true, rows: rows.map(r => ({ ...periodShape(r), partner: accounts.get(r.billingAccountId) || null })) };
  }

  // ── Real adapters (P5a: durable capture + sweep) ─────────────────────────
  // Each source has one mapper: how to load its rows by id and what one row records. Two readers use the same mappers:
  //  1. the OUTBOX consumer (primary): a database trigger writes an outbox row in the source operation's own transaction,
  //     so a committed operation is never missed, however late it commits or however long the server is down;
  //  2. the cursor SWEEP (reconciliation and recovery): re-reads recent source rows with a 10-minute overlap, and catches
  //     anything from before capture was switched on. The ledger key makes every re-read harmless.
  // A row that fails to record is never skipped: it stays (or is put) in the outbox and is retried with back-off.
  const OUTBOX_BACKOFF_MIN = [1, 5, 30, 120, 720];
  const OUTBOX_MAX_ATTEMPTS = 5;
  const OUTBOX_LEASE_MS = 5 * 60_000;
  const gymOwnerCache = () => { const m = new Map(); return async (gymId) => { if (!m.has(gymId)) m.set(gymId, await plans.billingOwnerOfGym(gymId)); return m.get(gymId); }; };
  const MAPPERS = {
    communication_messages: {
      cursorField: 'updatedAt',
      sweep: (from, at, limit) => db('CommunicationMessage').where({ senderType: 'gym' }).whereIn('status', [...DONE_MESSAGE, 'failed']).where('updatedAt', '>', from).where('updatedAt', '<=', at).orderBy('updatedAt').limit(limit)
        .select('id', 'gymId', 'channel', 'category', 'status', 'sentAt', 'failedAt', 'campaignId', 'updatedAt', 'body', 'attempts', 'deliveredAt'),
      load: ids => db('CommunicationMessage').whereIn('id', ids).select('id', 'senderType', 'gymId', 'channel', 'category', 'status', 'sentAt', 'failedAt', 'campaignId', 'updatedAt', 'body', 'attempts', 'deliveredAt'),
      async map(m, ownerOf) {
        if (m.senderType && m.senderType !== 'gym') return { skip: 'platform_message' };
        const meterKey = m.channel === 'sms' ? 'comms.sms' : m.channel === 'whatsapp' ? 'comms.whatsapp' : (m.category === 'marketing' ? 'comms.push_promotional' : null);
        if (!meterKey) return { skip: 'not_metered' };
        const ok = DONE_MESSAGE.includes(m.status);
        if (!ok && m.status !== 'failed') return { skip: 'not_settled' };
        return {
          meterKey, sourceId: m.id, subject: { subjectType: 'gym_owner', subjectId: await ownerOf(m.gymId) },
          payload: {
            quantity: 1, occurredAt: ok ? (m.sentAt || m.updatedAt) : (m.failedAt || m.updatedAt), status: ok ? 'verified' : 'non_billable', nonBillableReason: ok ? null : 'provider_refused',
            contextType: 'gym', contextId: m.gymId, correlationId: m.campaignId, attempts: Number.isInteger(m.attempts) ? m.attempts : null,
            // Delivery is not consumption (P4C-D3): recorded beside it. SMS segments are estimated from the text; the text is not kept.
            deliveryStatus: m.channel === 'sms' || m.channel === 'whatsapp' ? (m.deliveredAt ? 'delivered' : ok ? 'unknown' : null) : null,
            ...(m.channel === 'sms' ? { smsText: m.body ?? '' } : { providerUnitsBasis: m.channel === 'whatsapp' ? null : 'not_applicable' }),
          },
        };
      },
    },
    communication_campaigns: {
      cursorField: 'updatedAt',
      sweep: (from, at, limit) => db('CommunicationCampaign').where({ senderType: 'gym', category: 'marketing' }).whereNotNull('sentAt').where('updatedAt', '>', from).where('updatedAt', '<=', at).orderBy('updatedAt').limit(limit).select('id', 'gymId', 'sentAt', 'updatedAt'),
      load: ids => db('CommunicationCampaign').whereIn('id', ids).where({ senderType: 'gym', category: 'marketing' }).whereNotNull('sentAt').select('id', 'gymId', 'sentAt', 'updatedAt'),
      async map(c, ownerOf) { return { meterKey: 'comms.campaign', sourceId: c.id, subject: { subjectType: 'gym_owner', subjectId: await ownerOf(c.gymId) }, payload: { quantity: 1, occurredAt: c.sentAt, status: 'verified', contextType: 'gym', contextId: c.gymId, providerUnitsBasis: 'not_applicable' } }; },
    },
    vendor_import_rows: {
      cursorField: 'appliedAt',
      sweep: (from, at, limit) => db('VendorImportRow').where({ applyState: 'applied' }).whereNotNull('appliedAt').where('appliedAt', '>', from).where('appliedAt', '<=', at).orderBy('appliedAt').limit(limit).select('id', 'vendorId', 'batchId', 'appliedAt'),
      load: ids => db('VendorImportRow').whereIn('id', ids).where({ applyState: 'applied' }).whereNotNull('appliedAt').select('id', 'vendorId', 'batchId', 'appliedAt'),
      async map(r) { return { meterKey: 'vendor.bulk_import_rows', sourceId: r.id, subject: { subjectType: 'vendor', subjectId: r.vendorId }, payload: { quantity: 1, occurredAt: r.appliedAt, status: 'verified', contextType: 'import_batch', contextId: r.batchId, providerUnitsBasis: 'not_applicable' } }; },
    },
    delivered_services: {
      cursorField: 'fulfilledAt',
      sweep: (from, at, limit) => db('PartnerAddOnInstance as i').join('PartnerBillingAccount as a', 'a.id', 'i.billingAccountId').where('i.fulfilmentStatus', 'delivered').whereNotNull('i.fulfilledAt')
        .where('i.fulfilledAt', '>', from).where('i.fulfilledAt', '<=', at).orderBy('i.fulfilledAt').limit(limit).select('i.id', 'i.quantity', 'i.fulfilledAt', 'a.id as accountId'),
      load: ids => db('PartnerAddOnInstance as i').join('PartnerBillingAccount as a', 'a.id', 'i.billingAccountId').whereIn('i.id', ids).where('i.fulfilmentStatus', 'delivered').whereNotNull('i.fulfilledAt').select('i.id', 'i.quantity', 'i.fulfilledAt', 'a.id as accountId'),
      async map(x) { return { meterKey: 'services.completed', sourceId: x.id, subject: { billingAccountId: x.accountId, subjectId: x.accountId }, payload: { quantity: x.quantity, occurredAt: x.fulfilledAt, status: 'verified', contextType: 'addon_instance', contextId: x.id, providerUnitsBasis: 'not_applicable' } }; },
    },
  };
  /** Record one mapped source row. → recorded | repeat | no_account | skipped:<why> | failed:<code>. Never throws. */
  async function recordMapped(name, row, ownerOf) {
    let m;
    try { m = await MAPPERS[name].map(row, ownerOf); } catch (err) { return `failed:${safeErrorCode(err)}`; }
    if (m.skip) return `skipped:${m.skip}`;
    if (!m.subject?.subjectId) {
      await run(trx => openException(trx, { kind: 'no_billing_account', sourceRef: `${name}:${m.sourceId}`, dedupeKey: `no_account:${name}:${m.sourceId}`, detail: { adapter: name } }));
      return 'no_account';
    }
    try {
      return await run(async trx => ((await recordEvent(trx, { meterKey: m.meterKey, sourceSystem: (await meterByKey(m.meterKey, trx)).sourceSystem, sourceEventId: m.sourceId, ...m.subject, ...m.payload, actor: `adapter:${name}` })).created ? 'recorded' : 'repeat'));
    } catch (err) {
      const code = safeErrorCode(err);
      logger.warn?.(`[partner-usage] adapter ${name} ${m.sourceId}: ${code}`);
      return `failed:${code}`;
    }
  }
  /** Keep the capture switch equal to the server switches: off means the triggers write nothing. */
  async function syncCaptureSwitch() {
    const enabled = !!(usageOn() && adaptersOn());
    // Only the server switches move `enabled`; a kill (below) is separate, and the sync never undoes it.
    await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).whereNot({ enabled }).update({ enabled, updatedAt: now() });
    const sw = await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).first('killed');
    return enabled && !sw?.killed;
  }
  /**
   * P5b I2 §3 kill switch: stops database capture at once, whatever the server switches say. Recorded in the switch log
   * with its transaction time: the capture boundary. One person may stop capture; resuming needs two (usage_capture_resume).
   */
  async function killCapture({ reason, actor }) {
    if (!usageOn()) return off();
    const why = str(reason, 300);
    if (!why || why.length < 5) return fail('invalid_field', 400, { field: 'reason' });
    return run(async (trx) => {
      await trx.raw(`SELECT set_config('fitflex.actor', ?, true)`, [String(actor)]);
      const [sw] = await trx('PartnerUsageCaptureSwitch').where({ id: 'capture' }).update({ killed: true, killedBy: actor, killReason: why, updatedAt: now() }).returning('*');
      await audit(trx, { actor, action: 'partner_usage_capture_killed', target: 'capture', reason: why });
      const log = await trx('PartnerUsageCaptureSwitchLog').orderBy('id', 'desc').first();
      return { status: 200, capture: { enabled: sw.enabled, killed: true, boundaryAt: iso(log?.changedAt) } };
    });
  }
  /** Put a source row in the outbox for a retry (a sweep failure is never lost). */
  const toRetry = (name, sourceId, code) => db('PartnerUsageOutbox').insert({ source: name, sourceId, state: 'retry', attempts: 1, nextAttemptAt: new Date(now().getTime() + OUTBOX_BACKOFF_MIN[0] * 60_000), lastError: validCode(code) ? code : 'error' })
    .onConflict(['source', 'sourceId', 'state']).merge({ nextAttemptAt: new Date(now().getTime() + OUTBOX_BACKOFF_MIN[0] * 60_000), doneAt: null, outcome: null, claimedAt: null });
  /**
   * The outbox consumer. Claims due rows with FOR UPDATE SKIP LOCKED (any number of server instances; each row goes to
   * one), with a lease: a row claimed by a process that died is claimable again after OUTBOX_LEASE_MS.
   */
  async function drainOutbox({ limit = 500, worker = `w_${process.pid}`, onClaimed = null, afterRecord = null } = {}) {
    if (!usageOn() || !adaptersOn()) return { skipped: 'adapters_off' };
    if ((await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).first('killed'))?.killed) return { skipped: 'capture_killed' };
    const at = now();
    const claimed = (await db.raw(`UPDATE "PartnerUsageOutbox" SET "claimedAt" = ?, "claimedBy" = ? WHERE id IN (
        SELECT id FROM "PartnerUsageOutbox" WHERE "doneAt" IS NULL AND "nextAttemptAt" <= GREATEST(?::timestamptz, clock_timestamp()) AND ("claimedAt" IS NULL OR "claimedAt" < ?)
        ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED) RETURNING id, source, "sourceId", attempts`, [at, worker, at, new Date(at.getTime() - OUTBOX_LEASE_MS), limit])).rows;
    if (onClaimed) await onClaimed(claimed); // test hook: lets a spec stop a worker between claim and acknowledgement
    const counts = { claimed: claimed.length, recorded: 0, repeat: 0, no_account: 0, skipped: 0, source_missing: 0, retried: 0, gave_up: 0, lease_lost: 0 };
    const ownerOf = gymOwnerCache();
    const bySource = new Map();
    for (const c of claimed) { if (!bySource.has(c.source)) bySource.set(c.source, []); bySource.get(c.source).push(c); }
    for (const [name, rows] of bySource) {
      const mapper = MAPPERS[name];
      const found = mapper ? new Map((await mapper.load(rows.map(r => r.sourceId))).map(x => [x.id, x])) : new Map();
      for (const c of rows) {
        const src = found.get(c.sourceId);
        let outcome;
        if (!src) {
          // Archived or deleted before it was read, or no longer qualifying: the ledger keeps what it has; a person is told.
          outcome = 'source_missing';
          await run(trx => openException(trx, { kind: 'missing_source', sourceRef: `${name}:${c.sourceId}`, dedupeKey: `outbox_missing:${name}:${c.sourceId}`, detail: { adapter: name } }));
        } else outcome = await recordMapped(name, src, ownerOf);
        if (afterRecord) await afterRecord(c, outcome); // test hook: a crash here leaves a recorded but unacknowledged row
        if (outcome.startsWith('failed:')) {
          const attempts = c.attempts + 1;
          if (attempts >= OUTBOX_MAX_ATTEMPTS) {
            await db('PartnerUsageOutbox').where({ id: c.id, claimedBy: worker, claimedAt: at }).update({ attempts, doneAt: now(), outcome: 'gave_up', lastError: outcome.slice(7) || 'error', claimedAt: null });
            await run(trx => openException(trx, { kind: 'capture_failed', sourceRef: `${name}:${c.sourceId}`, dedupeKey: `outbox_gave_up:${name}:${c.sourceId}`, detail: { adapter: name, attempts } }));
            counts.gave_up += 1;
          } else {
            await db('PartnerUsageOutbox').where({ id: c.id, claimedBy: worker, claimedAt: at }).update({ attempts, nextAttemptAt: new Date(now().getTime() + OUTBOX_BACKOFF_MIN[attempts - 1] * 60_000), lastError: outcome.slice(7) || 'error', claimedAt: null });
            counts.retried += 1;
          }
          continue;
        }
        const kind = outcome.startsWith('skipped:') ? 'skipped' : outcome;
        // Fenced: only the worker that still holds the claim acknowledges. If its lease ran out and another worker took
        // the row, the ledger key already made the second record a repeat; this one counts the lost lease and moves on.
        const acked = await db('PartnerUsageOutbox').where({ id: c.id, claimedBy: worker, claimedAt: at }).whereNull('doneAt').update({ attempts: c.attempts + 1, doneAt: now(), outcome: kind, lastError: null, claimedAt: null });
        if (!acked) { counts.lease_lost = (counts.lease_lost || 0) + 1; continue; }
        counts[kind] = (counts[kind] || 0) + 1;
      }
    }
    return counts;
  }
  /**
   * The sweep: read new and changed source rows since each adapter's cursor (10-minute overlap). Gym messages and
   * campaigns go to the gym's billing owner. Platform messages are never metered. Failures go to the outbox for retry.
   */
  async function runAdapters({ at = now(), limit = 2000 } = {}) {
    if (!usageOn() || !adaptersOn()) return { skipped: 'adapters_off' };
    if ((await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).first('killed'))?.killed) return { skipped: 'capture_killed' };
    const out = {};
    // P5b kill boundary: the sweep never reads back into a killed window. Usage from before the kill is in the outbox
    // (the triggers were on); usage during it is not captured at all; after the resume both paths run again.
    const resumed = (await db.raw(`SELECT max("changedAt") AS at FROM (SELECT "changedAt", killed, lag(killed) OVER (ORDER BY id) AS prev FROM "PartnerUsageCaptureSwitchLog") x WHERE NOT killed AND prev`)).rows[0]?.at;
    const cursorOf = async (name) => {
      const c = (await db('PartnerUsageSourceCursor').where({ adapter: name }).first())?.readUntil ?? new Date(0);
      return resumed && new Date(resumed) > new Date(c) ? new Date(new Date(resumed).getTime() + 10 * 60_000) : c; // + overlap, removed below
    };
    const advance = (name, until, batch) => db('PartnerUsageSourceCursor').insert({ adapter: name, readUntil: until, lastBatch: batch, updatedAt: now() }).onConflict('adapter').merge();
    const overlap = d => new Date(new Date(d).getTime() - 10 * 60_000);
    const ownerOf = gymOwnerCache();
    for (const [name, mapper] of Object.entries(MAPPERS)) {
      const rows = await mapper.sweep(overlap(await cursorOf(name)), at, limit);
      const counts = { recorded: 0, repeat: 0, failed: 0, no_account: 0, skipped: 0 };
      for (const row of rows) {
        const outcome = await recordMapped(name, row, ownerOf);
        if (outcome.startsWith('failed:')) { counts.failed += 1; await toRetry(name, row.id, outcome.slice(7)); continue; }
        const kind = outcome.startsWith('skipped:') ? 'skipped' : outcome;
        counts[kind] += 1;
      }
      if (rows.length) await advance(name, rows[rows.length - 1][mapper.cursorField], rows.length);
      out[name] = { read: rows.length, ...counts };
    }
    return out;
  }

  /**
   * The synthetic adapter: test events for meters that have no reliable source (planned, synthetic, unreliable).
   * They are recorded like any other but can never be billed (their meter versions cannot be billable).
   */
  async function recordSynthetic({ meterKey, sourceEventId, subjectType, subjectId, quantity = 1, occurredAt = null, status = 'verified', actor }) {
    if (!usageOn() || !syntheticOn()) return fail('feature_disabled', 404);
    const meter = await meterByKey(meterKey);
    if (!meter) return fail('meter_not_found', 404);
    const v = await versionAt(meter.id, when(occurredAt) || now());
    if (v?.implementationStatus === 'implemented') return fail('use_the_real_adapter', 409);
    return run(async trx => { const r = await recordEvent(trx, { meter, sourceSystem: 'synthetic', sourceEventId, subjectType, subjectId, quantity, occurredAt, status, actor }); return { status: r.created ? 201 : 200, event: eventShape(r.event), allocations: r.allocations.map(allocationShape) }; });
  }
  /** An internal operation records its usage in ITS OWN transaction (atomic with the operation). */
  const recordInTransaction = (trx, ev) => (usageOn() ? recordEvent(trx, ev) : null);


  // ── Scheduled work ────────────────────────────────────────────────────────
  /**
   * R-16 option B (dormant until the mode is 'isolate'): every capture the database could not write is put on the outbox
   * retry path, which re-reads the authoritative source row by id (a vanished source becomes source_missing, never billed).
   * Rows are claimed with SKIP LOCKED, so several workers never queue one twice. No content is read here.
   */
  let failureTable;
  async function recoverCaptureFailures({ limit = 500 } = {}) {
    if (!(failureTable ??= await db.schema.hasTable('PartnerUsageCaptureFailure'))) return { recovered: 0 };
    let recovered = 0;
    await db.transaction(async (trx) => {
      const rows = await trx('PartnerUsageCaptureFailure').whereNull('recoveredAt').orderBy('id').limit(limit).forUpdate().skipLocked();
      for (const f of rows) {
        await trx('PartnerUsageOutbox').insert({ source: f.source, sourceId: f.sourceId, state: 'retry', attempts: 0, nextAttemptAt: now() })
          .onConflict(['source', 'sourceId', 'state']).merge({ nextAttemptAt: now(), doneAt: null, outcome: null, claimedAt: null });
        await trx('PartnerUsageCaptureFailure').where({ id: f.id }).update({ recoveredAt: now(), outcome: 'queued_for_retry' });
        recovered += 1;
      }
    });
    return { recovered };
  }
  async function sweep({ at = now() } = {}) {
    // Runs even when switched off, so that turning the switches off also stops the database capture.
    const capture = await syncCaptureSwitch();
    if (!usageOn()) return { skipped: 'usage_off', capture };
    const failures = await recoverCaptureFailures({});
    const out = { capture, captureFailures: failures, outbox: await drainOutbox({}), adapters: await runAdapters({ at }), reservationsExpired: 0, packsExpired: 0, periodsInReview: 0, lateReviewAlerts: await checkLateReviews({ at }) };
    for (const r of await db('PartnerUsageReservation').where({ status: 'held' }).where('expiresAt', '<=', at).select('reservationKey')) {
      await run(trx => settleReservation(trx, r.reservationKey, 'expired', SYSTEM)); out.reservationsExpired += 1;
    }
    for (const p of await db('PartnerUsagePack').whereIn('status', ['active', 'exhausted']).whereNotNull('expiresAt').where('expiresAt', '<=', at).select('id')) {
      await run(async (trx) => {
        const pk = await trx('PartnerUsagePack').where({ id: p.id }).forUpdate().first();
        if (!['active', 'exhausted'].includes(pk.status)) return;
        const left = toMilli(pk.purchasedQty) + toMilli(pk.complimentaryQty) + toMilli(pk.correctedQty) - toMilli(pk.consumedQty) - toMilli(pk.reservedQty) - toMilli(pk.expiredQty);
        const leftQty = fromMilli(left);
        let carried = false;
        if (left > 0n && pk.carryForward === 'next_pack') {
          const next = await trx('PartnerUsagePack').where({ billingAccountId: pk.billingAccountId, status: 'active' }).whereNot({ id: pk.id }).where(b => b.whereNull('expiresAt').orWhere('expiresAt', '>', at)).orderBy('activatesAt', 'desc').first();
          if (next && next.meterIds.every(m => pk.meterIds.includes(m))) {
            await trx('PartnerUsagePack').where({ id: next.id }).update({ correctedQty: trx.raw('"correctedQty" + ?', [leftQty]), updatedAt: at });
            await packEvent(trx, { packId: next.id, kind: 'carried_forward', quantity: leftQty, dedupeKey: `pack:${next.id}:carried:${pk.id}` });
            carried = true;
          }
        }
        // Reserved units are not expired here: they expire (or are consumed) when their reservation settles.
        await trx('PartnerUsagePack').where({ id: pk.id }).update({ expiredQty: trx.raw('"expiredQty" + ?', [leftQty]), status: 'expired', updatedAt: at });
        if (left > 0n) await packEvent(trx, { packId: pk.id, kind: carried ? 'carried_forward' : 'expired', quantity: leftQty, dedupeKey: `pack:${pk.id}:expired` });
      });
      out.packsExpired += 1;
    }
    out.periodsInReview = await db('PartnerUsagePeriod').where({ status: 'open' }).where('endsAt', '<=', at).update({ status: 'review', reviewedAt: at, reviewedBy: SYSTEM });
    out.reconciliation = await reconcile({});
    return out;
  }

  // ── Reconciliation ────────────────────────────────────────────────────────
  /** Compare every layer and open an exception for each difference. Idempotent (dedupe keys). Nothing is fixed silently. */
  async function reconcile({ billingAccountId = null, periodId = null } = {}) {
    if (!usageOn()) return off();
    const scope = (q, col = 'billingAccountId') => { if (billingAccountId) q.where(col, billingAccountId); return q; };
    const found = {};
    const add = async (kind, rows) => {
      found[kind] = rows.length;
      for (const r of rows) await run(trx => openException(trx, { kind, ...r, dedupeKey: `${kind}:${r.key}` }));
    };
    const scopeP = (q, col = 'periodId') => { if (periodId) q.where(col, periodId); return q; };
    // Verified events with no allocation, or whose allocations do not add up to the event (corrections included).
    const sums = await db.raw(`SELECT e.id, e."billingAccountId", e."meterId", e."periodId", e.quantity, COALESCE(SUM(a.quantity), 0) AS allocated
      FROM "PartnerUsageEvent" e LEFT JOIN "PartnerUsageAllocation" a ON a."eventId" = e.id
      WHERE e.status = 'verified' ${billingAccountId ? 'AND e."billingAccountId" = ?' : ''} ${periodId ? 'AND e."periodId" = ?' : ''}
        AND NOT EXISTS (SELECT 1 FROM "PartnerUsageLateReview" lr WHERE lr."eventId" = e.id AND lr.status = 'pending')
      GROUP BY e.id HAVING COALESCE(SUM(a.quantity), 0) <> e.quantity`, [billingAccountId, periodId].filter(Boolean));
    await add('unallocated', sums.rows.filter(r => Number(r.allocated) === 0).map(r => ({ key: r.id, eventId: r.id, billingAccountId: r.billingAccountId, meterId: r.meterId, periodId: r.periodId, detail: { quantity: Number(r.quantity) } })));
    await add('quantity_mismatch', sums.rows.filter(r => Number(r.allocated) !== 0).map(r => ({ key: r.id, eventId: r.id, billingAccountId: r.billingAccountId, meterId: r.meterId, periodId: r.periodId, detail: { quantity: Number(r.quantity), allocated: Number(r.allocated) } })));
    // Overage allocations with no rating; ratings whose price is not the rate version's price.
    const unrated = await scopeP(scope(db('PartnerUsageAllocation as a').leftJoin('PartnerUsageRating as r', 'r.allocationId', 'a.id').where('a.funding', 'overage').where('a.quantity', '>', 0).whereNull('r.id'), 'a.billingAccountId'), 'a.periodId').select('a.id', 'a.eventId', 'a.billingAccountId', 'a.meterId', 'a.periodId');
    await add('unrated', unrated.map(a => ({ key: a.id, eventId: a.eventId, billingAccountId: a.billingAccountId, meterId: a.meterId, periodId: a.periodId })));
    const mispriced = await scopeP(scope(db('PartnerUsageRating as r').join('PartnerUsageRateVersion as v', 'v.id', 'r.rateVersionId').whereRaw('r."unitPriceTzs" <> v."unitPriceTzs" OR r."amountTzs" <> ROUND(r."billableQty" * r."unitPriceTzs")'), 'r.billingAccountId'), 'r.periodId').select('r.id', 'r.eventId', 'r.billingAccountId', 'r.meterId', 'r.periodId');
    await add('price_mismatch', mispriced.map(r => ({ key: r.id, eventId: r.eventId, billingAccountId: r.billingAccountId, meterId: r.meterId, periodId: r.periodId })));
    // Usage charges whose amount does not match the ratings behind them, and ratings invoiced on two charges.
    const chargeCheck = await db.raw(`SELECT c.id, c."billingAccountId", c.quantity, COALESCE(SUM(r."billableQty"), 0) AS rated FROM "PartnerCharge" c
      LEFT JOIN "PartnerUsageRating" r ON r."chargeId" = c.id WHERE c."sourceType" = 'usage' ${billingAccountId ? 'AND c."billingAccountId" = ?' : ''} GROUP BY c.id HAVING COALESCE(SUM(r."billableQty"), 0) <> c.quantity`, [billingAccountId].filter(Boolean));
    await add('duplicate_charge', chargeCheck.rows.map(c => ({ key: c.id, billingAccountId: c.billingAccountId, sourceRef: c.id, detail: { chargeQuantity: c.quantity, ratedQuantity: Number(c.rated) } })));
    // The same source event recorded twice under different meters.
    const dups = await db.raw(`SELECT "sourceSystem", "sourceEventId", COUNT(DISTINCT "meterId") AS n, MIN(id) AS id FROM "PartnerUsageEvent" WHERE "correctsEventId" IS NULL ${billingAccountId ? 'AND "billingAccountId" = ?' : ''} GROUP BY 1, 2 HAVING COUNT(DISTINCT "meterId") > 1`, [billingAccountId].filter(Boolean));
    await add('duplicate', dups.rows.map(d => ({ key: `${d.sourceSystem}:${d.sourceEventId}`, eventId: d.id, sourceRef: d.sourceEventId })));
    // Source rows the adapters should have recorded but did not (gym messages that went out), and ledger rows whose source is gone.
    if (adaptersOn()) {
      const missing = await db.raw(`SELECT m.id, m."gymId" FROM "CommunicationMessage" m WHERE m."senderType" = 'gym' AND m.status IN ('sent','delivered','opened','clicked')
        AND (m.channel IN ('sms','whatsapp') OR (m.category = 'marketing' AND m.channel IN ('push','in_app'))) AND m."updatedAt" < now() - interval '30 minutes'
        AND NOT EXISTS (SELECT 1 FROM "PartnerUsageEvent" e WHERE e."sourceSystem" = 'communications' AND e."sourceEventId" = m.id) LIMIT 500`);
      await add('missing_ledger_entry', missing.rows.map(m => ({ key: `communications:${m.id}`, sourceRef: m.id, detail: { gymId: m.gymId } })));
      const gone = await db.raw(`SELECT e.id, e."billingAccountId", e."meterId" FROM "PartnerUsageEvent" e WHERE e."sourceSystem" = 'communications' AND e."correctsEventId" IS NULL
        AND NOT EXISTS (SELECT 1 FROM "CommunicationMessage" m WHERE m.id = e."sourceEventId") ${billingAccountId ? 'AND e."billingAccountId" = ?' : ''} LIMIT 500`, [billingAccountId].filter(Boolean));
      await add('missing_source', gone.rows.map(e => ({ key: e.id, eventId: e.id, billingAccountId: e.billingAccountId, meterId: e.meterId })));
      // SMS accepted but reported undelivered: still consumption (P4C-D3), shown so the choice can be revisited.
      const undelivered = await db.raw(`SELECT e.id, e."billingAccountId", e."meterId" FROM "PartnerUsageEvent" e JOIN "CommunicationMessage" m ON m.id = e."sourceEventId"
        JOIN "SmsLog" s ON s."providerMessageId" = m."providerMessageId" WHERE e."sourceSystem" = 'communications' AND m.channel = 'sms' AND s."deliveryStatus" IN ('undelivered','unknown') LIMIT 500`);
      await add('undelivered_message', undelivered.rows.map(e => ({ key: e.id, eventId: e.id, billingAccountId: e.billingAccountId, meterId: e.meterId })));
    }
    const paid = await scope(db('PartnerUnappliedCase').where({ status: 'open' })).select('noticeId', 'billingAccountId');
    await add('paid_unapplied', paid.map(c => ({ key: c.noticeId, billingAccountId: c.billingAccountId, sourceRef: c.noticeId })));
    const disputes = await scope(db('PartnerUsageDispute').whereIn('status', ['open', 'under_review']).where('createdAt', '<', new Date(now().getTime() - 7 * 86_400_000))).select('id', 'eventId', 'billingAccountId');
    await add('unresolved_dispute', disputes.map(d => ({ key: d.id, eventId: d.eventId, billingAccountId: d.billingAccountId, sourceRef: d.id })));
    return { status: 200, isTestData: true, found };
  }
  const exceptionShape = x => ({ id: x.id, kind: x.kind, billingAccountId: x.billingAccountId ?? null, meterId: x.meterId ?? null, eventId: x.eventId ?? null, periodId: x.periodId ?? null, sourceRef: x.sourceRef ?? null, detail: x.detail ?? null, status: x.status, resolution: x.resolution ?? null, resolvedBy: x.resolvedBy ?? null, resolvedAt: iso(x.resolvedAt), detectedAt: iso(x.detectedAt) });
  async function exceptions(f = {}) {
    if (!usageOn()) return off();
    let q = db('PartnerUsageException');
    if (f.status !== 'all') q = q.where({ status: f.status === 'resolved' ? 'resolved' : 'open' });
    if (f.kind) q = q.where({ kind: f.kind });
    if (f.billingAccountId) q = q.where({ billingAccountId: f.billingAccountId });
    const rows = await q.orderBy('detectedAt', 'desc').limit(pageSize(f.limit));
    const counts = await db('PartnerUsageException').where({ status: 'open' }).select('kind').count({ c: '*' }).groupBy('kind');
    const accounts = await accountViews(rows.map(r => r.billingAccountId).filter(Boolean));
    return { status: 200, isTestData: true, open: Object.fromEntries(counts.map(c => [c.kind, n(c.c)])), rows: rows.map(r => ({ ...exceptionShape(r), partner: r.billingAccountId ? accounts.get(r.billingAccountId) || null : null })) };
  }
  async function resolveException({ id, resolution, actor }) {
    if (!usageOn()) return off();
    const why = str(resolution, 500);
    if (!why || why.length < 5) return fail('reason_required', 400);
    return run(async (trx) => {
      const [u] = await trx('PartnerUsageException').where({ id, status: 'open' }).update({ status: 'resolved', resolution: why, resolvedBy: actor, resolvedAt: now() }).returning('*');
      if (!u) refuse('not_found', 404);
      await audit(trx, { actor, action: 'partner_usage_exception_resolved', target: id, reason: why });
      return { status: 200, exception: exceptionShape(u) };
    });
  }

  // ── Reads, preview and simulation ─────────────────────────────────────────
  async function ledger(f = {}) {
    if (!usageOn()) return off();
    const bad = dateFilterError(f);
    if (bad) return bad;
    let q = db('PartnerUsageEvent');
    if (f.billingAccountId) q = q.where({ billingAccountId: f.billingAccountId });
    if (f.meterId) q = q.where({ meterId: f.meterId });
    if (f.meterVersionId) q = q.where({ meterVersionId: f.meterVersionId });
    if (f.periodId) q = q.where({ periodId: f.periodId });
    if (f.status) q = q.whereIn('status', String(f.status).split(','));
    if (f.partnerType) q = q.where({ partnerType: f.partnerType });
    const a = parseDateFilter(f.from); const b = parseDateFilter(f.to);
    if (a) q = q.where('occurredAt', '>=', a); if (b) q = q.where('occurredAt', '<', b);
    const rows = await q.orderBy('occurredAt', 'desc').limit(pageSize(f.limit));
    const ids = rows.map(r => r.id);
    const [allocs, ratings, disputes, corrections] = ids.length ? await Promise.all([
      db('PartnerUsageAllocation').whereIn('eventId', ids), db('PartnerUsageRating').whereIn('eventId', ids), db('PartnerUsageDispute').whereIn('eventId', ids), db('PartnerUsageEvent').whereIn('correctsEventId', ids).select('correctsEventId'),
    ]) : [[], [], [], []];
    const accounts = await accountViews(rows.map(r => r.billingAccountId));
    return {
      status: 200, isTestData: true, lifecycle: EVENT_LIFECYCLE,
      rows: rows.map((e) => {
        const mine = allocs.filter(x => x.eventId === e.id); const rated = ratings.filter(x => x.eventId === e.id);
        const stage = rated.some(x => x.status === 'invoiced') ? 'invoiced' : corrections.some(x => x.correctsEventId === e.id) ? 'corrected' : disputes.some(x => x.eventId === e.id && ['open', 'under_review'].includes(x.status)) ? 'disputed' : rated.some(x => x.status === 'rated') ? 'rated' : (e.status === 'verified' && mine.length) ? 'eligible' : e.status;
        return { ...eventShape(e), stage, allocations: mine.map(allocationShape), ratings: rated.map(r => ({ id: r.id, status: r.status, billableQty: num(r.billableQty), unitPriceTzs: n(r.unitPriceTzs), amountTzs: n(r.amountTzs), discountPercent: r.discountPercent, chargeId: r.chargeId ?? null, holdReason: r.holdReason ?? null })), partner: accounts.get(e.billingAccountId) || null };
      }),
    };
  }
  async function packs(f = {}) {
    if (!usageOn()) return off();
    let q = db('PartnerUsagePack');
    if (f.billingAccountId) q = q.where({ billingAccountId: f.billingAccountId });
    if (f.status) q = q.whereIn('status', String(f.status).split(','));
    const rows = await q.orderBy('activatesAt', 'desc').limit(pageSize(f.limit));
    const accounts = await accountViews(rows.map(r => r.billingAccountId));
    return { status: 200, isTestData: true, rows: rows.map(p => ({ ...packShape(p), partner: accounts.get(p.billingAccountId) || null })) };
  }
  async function packHistory(packId) {
    if (!usageOn()) return off();
    const p = await db('PartnerUsagePack').where({ id: packId }).first();
    if (!p) return fail('not_found', 404);
    const rows = await db('PartnerUsagePackEvent').where({ packId }).orderBy('at');
    return { status: 200, isTestData: true, pack: packShape(p), events: rows.map(e => ({ id: e.id, kind: e.kind, quantity: num(e.quantity), eventId: e.eventId ?? null, reservationId: e.reservationId ?? null, actorId: e.actorId, at: iso(e.at) })) };
  }
  /** Balances of one account now: allowances per meter (used and left), packs, overage cover, budgets. */
  async function balances(account, at = now()) {
    const meters = (await db('PartnerUsageMeter').where({ status: 'active' })).filter(m => m.partnerTypes.includes(PARTNER_TYPE_OF_SUBJECT_TYPE[account.subjectType]));
    const r = await plans.resolve(account.subjectType, account.subjectId, { at });
    const { startsAt } = usageMonth(at);
    const period = await db('PartnerUsagePeriod').where({ billingAccountId: account.id, startsAt }).first() || { id: '-' };
    const out = [];
    for (const m of meters) {
      const v = await versionAt(m.id, at);
      const { allowances, defaultUnlimited } = await allowancesFor(db, account, m, period, at, r);
      const pk = await usablePacks(db, account.id, m.id, at);
      const ov = v?.billable ? await overageFor(db, account, m.id, at) : null;
      const rate = v?.billable ? await rateAt(m.id, at) : null;
      out.push({
        meter: meterShape(m), billable: v?.billable === true, unlimited: defaultUnlimited || allowances.some(a => a.remaining === UNLIMITED), unlimitedBecause: defaultUnlimited ? 'operational_default_plan' : null,
        allowances: allowances.map(a => ({ id: a.id, sourceType: a.sourceType, period: a.period, total: a.total, used: a.used ?? 0, remaining: a.remaining })),
        packs: pk.map(p => ({ id: p.id, remaining: p.remaining, reserved: num(p.reservedQty), expiresAt: iso(p.expiresAt) })),
        overage: ov ? { authorizationId: ov.auth.id, capTzs: n(ov.auth.capTzs), remainingTzs: ov.capRemainingTzs, basis: ov.basis, expiresAt: iso(ov.auth.expiresAt) } : null, rate: rate ? { unitPriceTzs: n(rate.unitPriceTzs), version: rate.version } : null,
      });
    }
    return out;
  }
  /**
   * What `quantity` units of a meter would do for one partner now: how they would be funded, what they would cost, and
   * the budget position after. WRITES NOTHING and blocks nothing: a simulated spending decision.
   */
  async function preview({ subjectType, subjectId, billingAccountId = null, meterKey, quantity = 1, at = null }) {
    if (!usageOn()) return off();
    const meter = await meterByKey(meterKey);
    if (!meter) return fail('meter_not_found', 404);
    const account = billingAccountId ? await db('PartnerBillingAccount').where({ id: billingAccountId }).first() : await db('PartnerBillingAccount').where({ subjectType, subjectId }).first();
    if (!account) return fail('billing_account_not_found', 404);
    const date = dateOr(at, now());
    if (date === undefined) return fail('invalid_field', 400, { field: 'at' });
    const q = Number(quantity);
    if (!(q > 0)) return fail('invalid_quantity', 400);
    const v = await versionAt(meter.id, date);
    if (!v) return fail('meter_not_in_force', 409);
    const { startsAt } = usageMonth(date);
    const period = await db('PartnerUsagePeriod').where({ billingAccountId: account.id, startsAt }).first() || { id: '-' };
    const { allowances, defaultUnlimited, resolved } = await allowancesFor(db, account, meter, period, date);
    const unlimited = defaultUnlimited || allowances.some(a => a.remaining === UNLIMITED);
    const pk = unlimited ? [] : await usablePacks(db, account.id, meter.id, date);
    const rate = v.billable ? await rateAt(meter.id, date) : null;
    const decision = decideCharge({ chargeKind: 'usage', terms: resolved.commercialTerms || [], conflicts: resolved.conflicts || [] });
    const ov = !unlimited && rate ? await overageFor(db, account, meter.id, date, { discountPercent: decision.outcome === 'waived' ? 100 : (decision.discountPercent || 0) }) : null;
    const plan = planAllocation({ quantity: q, unlimited, allowances: allowances.filter(a => a.remaining !== UNLIMITED), packs: pk, overage: ov ? { authorizationId: ov.auth.id, remainingTzs: ov.remainingTzs, unitPriceTzs: n(rate.unitPriceTzs) } : null });
    const overQty = plan.filter(p => p.funding === 'overage').reduce((s, p) => s + p.quantity, 0);
    const gross = rate ? rateAmount(overQty, n(rate.unitPriceTzs)) : 0;
    const discount = decision.outcome === 'waived' ? gross : percentOf(gross, decision.discountPercent || 0);
    const budgets = await budgetsFor(db, account.id, date);
    const budgetEffects = [];
    for (const b of budgets) {
      if (b.meterId && b.meterId !== meter.id) continue;
      const spent = period.id === '-' ? 0 : await spendingFor(db, account.id, period.id, b.meterId, b.includesTax);
      const before = budgetPosition({ spentTzs: spent, budgetTzs: b.monthlyBudgetTzs == null ? null : n(b.monthlyBudgetTzs), warnAt: b.warnAtPercent });
      const after = budgetPosition({ spentTzs: spent + gross - discount, budgetTzs: b.monthlyBudgetTzs == null ? null : n(b.monthlyBudgetTzs), warnAt: b.warnAtPercent });
      const exposure = b.maxPostpaidExposureTzs == null ? null : { maxTzs: n(b.maxPostpaidExposureTzs), afterTzs: spent + gross - discount, over: spent + gross - discount > n(b.maxPostpaidExposureTzs) };
      budgetEffects.push({ budgetId: b.id, meterId: b.meterId ?? null, includesTax: b.includesTax, before, after, newWarnings: after.crossed.filter(t => !before.crossed.includes(t)), exposure });
    }
    // A simulated decision only (no live blocking in P4c): what a future control would say.
    const verdict = plan.some(p => p.funding === 'exception') ? 'unfunded_would_be_exception' : budgetEffects.some(e => e.after.exhausted || e.exposure?.over) ? 'over_budget_would_warn' : 'within_budget';
    return {
      status: 200, isTestData: true, simulated: true, createsObligation: false, meter: meterShape(meter), billable: v.billable === true, quantity: q,
      allocation: plan, unlimited, unlimitedBecause: defaultUnlimited ? 'operational_default_plan' : null, rate: rate ? { version: rate.version, unitPriceTzs: n(rate.unitPriceTzs) } : null,
      charge: { overageQty: overQty, grossTzs: gross, discountTzs: discount, netTzs: gross - discount, decidedBy: decision.decidedBy ?? null, outcome: decision.outcome }, budgets: budgetEffects, verdict,
    };
  }

  /** Usage report: consumption, rating, invoicing and collections kept apart. TEST figures. Definitions returned with it. */
  async function report(f = {}) {
    if (!usageOn()) return off();
    const bad = dateFilterError(f);
    if (bad) return bad;
    const where = [];
    const args = [];
    const accounts = async () => {
      if (f.billingAccountId) return [f.billingAccountId];
      let q = db('PartnerBillingAccount').select('id');
      let any = false;
      const st = f.subjectType || (f.partnerType ? SUBJECT_TYPES.find(s => PARTNER_TYPE_OF_SUBJECT_TYPE[s] === f.partnerType) : null);
      if (st) { q = q.where({ subjectType: st }); any = true; }
      if (f.subjectId) { q = q.where({ subjectId: f.subjectId }); any = true; }
      if (f.cohortId) { q = q.whereIn('id', db('PartnerCohortMember').where({ cohortId: f.cohortId }).select('billingAccountId')); any = true; }
      if (f.planVersionId) { q = q.whereIn('id', db('PartnerSubscription').where({ planVersionId: f.planVersionId }).whereIn('status', ['active', 'past_due', 'grace', 'trialing']).select('billingAccountId')); any = true; }
      if (f.addOnVersionId) { q = q.whereIn('id', db('PartnerAddOnInstance').where({ addOnVersionId: f.addOnVersionId }).whereIn('status', LIVE_ADDON).select('billingAccountId')); any = true; }
      return any ? (await q).map(r => r.id) : null;
    };
    const ids = await accounts();
    if (ids) { where.push(`e."billingAccountId" = ANY(?)`); args.push(ids.length ? ids : ['-']); }
    if (f.meterId) { where.push('e."meterId" = ?'); args.push(f.meterId); }
    if (f.meterVersionId) { where.push('e."meterVersionId" = ?'); args.push(f.meterVersionId); }
    if (f.periodId) { where.push('e."periodId" = ?'); args.push(f.periodId); }
    const a = parseDateFilter(f.from); const b = parseDateFilter(f.to);
    if (a) { where.push('e."occurredAt" >= ?'); args.push(a); }
    if (b) { where.push('e."occurredAt" < ?'); args.push(b); }
    const W = where.length ? `AND ${where.join(' AND ')}` : '';
    const one = async (sql, extra = []) => (await db.raw(sql, [...args, ...extra])).rows[0];
    const ev = await one(`SELECT
        COALESCE(SUM(quantity) FILTER (WHERE status IN ('attempted','pending_confirmation') AND "correctsEventId" IS NULL), 0) AS attempted,
        COALESCE(SUM(quantity) FILTER (WHERE status = 'verified' AND "correctsEventId" IS NULL), 0) AS verified,
        COALESCE(SUM(quantity) FILTER (WHERE status = 'non_billable'), 0) AS nonbillable,
        COALESCE(-SUM(quantity) FILTER (WHERE "correctsEventId" IS NOT NULL), 0) AS corrected,
        COALESCE(SUM("providerCostTzs"), 0) AS providercost, COUNT(*) FILTER (WHERE "providerCostTzs" IS NULL AND status = 'verified') AS nocost,
        COUNT(*) FILTER (WHERE late) AS late
      FROM "PartnerUsageEvent" e WHERE true ${W}`);
    const al = await one(`SELECT
        COALESCE(SUM(a.quantity) FILTER (WHERE a.funding IN ('allowance','unlimited')), 0) AS included,
        COALESCE(SUM(a.quantity) FILTER (WHERE a.funding = 'pack'), 0) AS pack,
        COALESCE(SUM(a.quantity) FILTER (WHERE a.funding = 'overage'), 0) AS overage,
        COALESCE(SUM(a.quantity) FILTER (WHERE a.funding = 'exception'), 0) AS exception
      FROM "PartnerUsageAllocation" a JOIN "PartnerUsageEvent" e ON e.id = a."eventId" WHERE true ${W}`);
    const statusFilter = f.status ? `AND r.status = ANY(?)` : '';
    const rt = await one(`SELECT
        COALESCE(SUM(r."amountTzs") FILTER (WHERE r.status = 'rated'), 0) AS rated_uninvoiced,
        COALESCE(SUM(r."amountTzs") FILTER (WHERE r.status = 'held'), 0) AS held,
        COALESCE(SUM(r."amountTzs") FILTER (WHERE r.status = 'invoiced'), 0) AS invoiced_rated
      FROM "PartnerUsageRating" r JOIN "PartnerUsageEvent" e ON e.id = r."eventId" WHERE true ${W} ${statusFilter} ${f.rateVersionId ? 'AND r."rateVersionId" = ?' : ''} ${f.arrangementId ? 'AND r."arrangementId" = ?' : ''}`,
    [...(f.status ? [String(f.status).split(',')] : []), ...(f.rateVersionId ? [f.rateVersionId] : []), ...(f.arrangementId ? [f.arrangementId] : [])]);
    const chargeIds = (await db.raw(`SELECT DISTINCT r."chargeId" FROM "PartnerUsageRating" r JOIN "PartnerUsageEvent" e ON e.id = r."eventId" WHERE r."chargeId" IS NOT NULL ${W}`, args)).rows.map(r => r.chargeId);
    const ch = chargeIds.length ? await db('PartnerCharge as c').leftJoin('PartnerInvoice as i', 'i.id', 'c.invoiceId').whereIn('c.id', chargeIds)
      .select(db.raw(`COALESCE(SUM(c."grossTzs") FILTER (WHERE i.status IS NOT NULL AND i.status NOT IN ('draft','void')), 0) AS invoiced, COALESCE(SUM(c."grossTzs") FILTER (WHERE i.status = 'paid'), 0) AS collected`)).first() : { invoiced: 0, collected: 0 };
    const pk = await db('PartnerUsagePack').modify(q => { if (ids) q.whereIn('billingAccountId', ids.length ? ids : ['-']); })
      .select(db.raw(`COALESCE(SUM("purchasedQty" + "complimentaryQty" + "correctedQty" - "consumedQty" - "reservedQty" - "expiredQty") FILTER (WHERE status IN ('active','exhausted')), 0) AS remaining, COALESCE(SUM("expiredQty"), 0) AS expired, COALESCE(SUM("reservedQty"), 0) AS reserved`)).first();
    const disputed = await db('PartnerUsageDispute').modify(q => { if (ids) q.whereIn('billingAccountId', ids.length ? ids : ['-']); }).whereIn('status', ['open', 'under_review']).sum({ s: 'disputedQty' }).first();
    const providerCost = Number(ev.nocost) === 0 && Number(ev.verified) > 0 ? n(ev.providercost) : null;
    return {
      status: 200, isTestData: true, filters: f, actualRevenueTzs: 0,
      consumption: { attempted: Number(ev.attempted), verified: Number(ev.verified), nonBillable: Number(ev.nonbillable), late: Number(ev.late), corrected: Number(ev.corrected), disputed: Number(disputed?.s || 0) },
      funding: { includedAllowance: Number(al.included), prepaidPack: Number(al.pack), authorisedOverage: Number(al.overage), unfundedExceptions: Number(al.exception) },
      packs: { remaining: Number(pk.remaining), reserved: Number(pk.reserved), expired: Number(pk.expired) },
      money: { ratedUninvoicedTzs: n(rt.rated_uninvoiced), heldTzs: n(rt.held), invoicedTzs: n(ch.invoiced), collectedTzs: n(ch.collected) },
      providerCostTzs: providerCost, estimatedMarginTzs: providerCost == null ? null : n(ch.invoiced) - providerCost,
      definitions: {
        attempted: 'Events recorded but not yet confirmed by their source.', verified: 'Confirmed consumption (corrections shown separately).', nonBillable: 'Failed, refused, duplicate, unauthorised or platform-error operations: never funded, never charged.',
        includedAllowance: 'Units funded by an allowance (plan, add-on, arrangement, cohort, account) or the unlimited operational default plan.', prepaidPack: 'Units funded by a consumable pack. The pack was paid when bought: this is NOT new revenue.',
        authorisedOverage: 'Units beyond allowances and packs that a partner authorised in writing.', ratedUninvoiced: 'Overage rated at the rate in force when it happened, not yet on an issued invoice. Not revenue, not collected.',
        invoiced: 'Usage charges on issued, non-void test invoices (with tax).', collected: 'Usage charges on test invoices settled in full.',
        providerCost: 'What providers charged FitFlex for these units, shown only when known for every verified unit; otherwise null.', estimatedMargin: 'Invoiced usage minus provider cost, only when provider cost is known. Never estimated from guesses.',
        late: 'Events that arrived after their month closed; they are counted in the next open month and marked with the month they belong to.',
        corrected: 'Units taken back by approved corrections (negative ledger entries). Nothing is deleted or overwritten.',
        disputed: 'Units under an open dispute. Their charges are held and never invoiced automatically.',
        unfundedExceptions: 'Units with no allowance, pack or authorised overage. Never charged; listed for review.',
        held: 'Rated usage held from invoicing (disputed or unreconciled). Not revenue.',
        packsRemaining: 'Units left on active consumption packs (bought or approved complimentary), after consumption, reservations and expiry.',
        packsReserved: 'Pack units held for operations still in progress; released if the operation fails.',
        packsExpired: 'Pack units that expired unused. No cash refund is made automatically.',
      },
    };
  }

  /** Partner side: their own account only. */
  async function mine({ subjectType, subjectId }) {
    if (!usageOn()) return off();
    const account = await db('PartnerBillingAccount').where({ subjectType, subjectId }).first();
    if (!account) return { status: 200, isTestData: true, meters: [], packs: [], periods: [], alerts: [] };
    const [b, pk, pr, alerts, budgets, auths, disputes] = await Promise.all([
      balances(account), db('PartnerUsagePack').where({ billingAccountId: account.id }).orderBy('activatesAt', 'desc').limit(50),
      db('PartnerUsagePeriod').where({ billingAccountId: account.id }).orderBy('startsAt', 'desc').limit(12),
      db('PartnerBillingEvent').where({ billingAccountId: account.id }).whereIn('kind', ['usage_budget_warning', 'usage_pack_warning']).orderBy('at', 'desc').limit(50),
      budgetsFor(db, account.id, now()), db('PartnerUsageOverageAuthorization').where({ billingAccountId: account.id }).orderBy('createdAt', 'desc').limit(20),
      db('PartnerUsageDispute').where({ billingAccountId: account.id }).orderBy('createdAt', 'desc').limit(50),
    ]);
    return {
      status: 200, isTestData: true, meters: b, packs: pk.map(packShape), periods: pr.map(periodShape),
      alerts: alerts.map(e => ({ at: iso(e.at), kind: e.kind, data: e.data })), budgets: budgets.map(x => ({ id: x.id, meterId: x.meterId ?? null, monthlyBudgetTzs: num(x.monthlyBudgetTzs), maxPostpaidExposureTzs: num(x.maxPostpaidExposureTzs), warnAtPercent: x.warnAtPercent, includesTax: x.includesTax })),
      overageAuthorizations: auths.map(x => ({ id: x.id, meterId: x.meterId ?? null, capTzs: n(x.capTzs), startsAt: iso(x.startsAt), expiresAt: iso(x.expiresAt), status: x.status })),
      disputes: disputes.map(disputeShape), selfService: selfServiceOn(),
    };
  }
  const ownAccount = async ({ subjectType, subjectId }) => db('PartnerBillingAccount').where({ subjectType, subjectId }).first();
  const accountById = id => db('PartnerBillingAccount').where({ id: String(id || '') }).first();
  /** P4C-D2: partner self-service overage requests stay behind the self-service switch (off). Even on, it only creates a pending request. */
  async function requestOwnOverage({ account, capTzs, expiresAt, meterId = null, actor }) {
    if (!usageOn()) return off();
    if (!selfServiceOn()) return fail('self_service_disabled', 404);
    if (!account) return fail('not_found', 404);
    return billing.createRequest({ kind: 'usage_overage_authorize', payload: { billingAccountId: account.id, capTzs, expiresAt, meterId, partnerReference: `partner-self-service:${actor}` }, reason: 'Partner asked for postpaid usage (self-service).', actor });
  }
  async function overview() {
    if (!usageOn()) return off();
    const [meters, billable, events, open, packsActive, periodsOpen, disputesOpen] = await Promise.all([
      db('PartnerUsageMeter').count({ c: '*' }).first(), inForce(db('PartnerUsageMeterVersion'), now()).where({ billable: true }).count({ c: '*' }).first(),
      db('PartnerUsageEvent').count({ c: '*' }).first(), db('PartnerUsageException').where({ status: 'open' }).count({ c: '*' }).first(),
      db('PartnerUsagePack').where({ status: 'active' }).count({ c: '*' }).first(), db('PartnerUsagePeriod').whereIn('status', ['open', 'review']).count({ c: '*' }).first(),
      db('PartnerUsageDispute').whereIn('status', ['open', 'under_review']).count({ c: '*' }).first(),
    ]);
    return { status: 200, isTestData: true, enforcement: false, adapters: adaptersOn(), synthetic: syntheticOn(), meters: n(meters.c), billableMeters: n(billable.c), events: n(events.c), openExceptions: n(open.c), activePacks: n(packsActive.c), openPeriods: n(periodsOpen.c), openDisputes: n(disputesOpen.c) };
  }

  /** P5A-D1: late usage waiting for (or decided by) a second person. Filters: status (default pending), billingAccountId. */
  async function lateReviews(f = {}) {
    if (!usageOn()) return off();
    let q = db('PartnerUsageLateReview as r').join('PartnerUsageEvent as e', 'e.id', 'r.eventId');
    if (f.status !== 'all') q = q.whereIn('r.status', String(f.status || 'pending').split(','));
    if (f.billingAccountId) q = q.where('r.billingAccountId', f.billingAccountId);
    const rows = await q.orderBy('r.createdAt').limit(pageSize(f.limit)).select('r.*', 'e.quantity', 'e.occurredAt', 'e.confirmedAt', 'e.belongsToPeriodStart', 'e.meterId as eventMeterId');
    const accounts = await accountViews(rows.map(r => r.billingAccountId));
    return { status: 200, isTestData: true, rows: rows.map(r => ({ id: r.id, eventId: r.eventId, billingAccountId: r.billingAccountId, partner: accounts.get(r.billingAccountId) || null, meterId: r.meterId, entitlementPeriodId: r.entitlementPeriodId, belongsToMonth: r.belongsToPeriodStart, quantity: num(r.quantity), occurredAt: iso(r.occurredAt), confirmedAt: iso(r.confirmedAt), status: r.status, requestId: r.requestId ?? null, decidedBy: r.decidedBy ?? null, decidedAt: iso(r.decidedAt), outcome: r.outcome ?? null, createdAt: iso(r.createdAt) })) };
  }
  /** Durable capture health: switch, backlog, retries, oldest waiting row, outcomes (counts only). */
  /** BL-51: late reviews older than each configured threshold raise one alert record each (deduplicated). Nothing is sent. */
  async function checkLateReviews({ at = now() } = {}) {
    if (!usageOn()) return { skipped: 'usage_off' };
    const setting = await db('PartnerUsageMonitorSetting').where({ key: 'late_review_age' }).first();
    // Decided reviews close their open alerts.
    const closed = await db('PartnerUsageAlert').where({ kind: 'late_review_age' }).whereNull('closedAt')
      .whereIn('refId', db('PartnerUsageLateReview').whereNot({ status: 'pending' }).select('id')).update({ closedAt: at, closedReason: 'review_decided' });
    if (!setting) return { thresholds: [], raised: 0, closed };
    let raised = 0;
    for (const lr of await db('PartnerUsageLateReview').where({ status: 'pending' }).select('id', 'billingAccountId', 'createdAt')) {
      const age = Math.floor((at - new Date(lr.createdAt)) / 86_400_000);
      for (const t of setting.thresholdDays.filter(d => age >= d)) {
        const ins = await db('PartnerUsageAlert').insert({ id: uid('pual'), kind: 'late_review_age', refType: 'usage_late_review', refId: lr.id, billingAccountId: lr.billingAccountId, thresholdDays: t, ageDays: age, dedupeKey: `late_review_age:${lr.id}:${t}`, isTest: true })
          .onConflict('dedupeKey').ignore().returning('id');
        raised += ins.length;
      }
    }
    return { thresholds: setting.thresholdDays, raised, closed };
  }
  async function setMonitor({ key, thresholdDays, actor }) {
    if (!usageOn()) return off();
    if (key !== 'late_review_age') return fail('invalid_field', 400, { field: 'key', allowed: ['late_review_age'] });
    const t = Array.isArray(thresholdDays) ? [...new Set(thresholdDays.map(Number))].sort((a, b) => a - b) : [];
    if (!t.length || t.length > 5 || t.some(d => !Number.isInteger(d) || d < 1 || d > 365)) return fail('invalid_field', 400, { field: 'thresholdDays' });
    return run(async (trx) => {
      const before = await trx('PartnerUsageMonitorSetting').where({ key }).first();
      await trx('PartnerUsageMonitorSetting').insert({ key, thresholdDays: t, updatedBy: actor, updatedAt: now() }).onConflict('key').merge();
      await audit(trx, { actor, action: 'partner_usage_monitor_set', target: key, before: before ? { thresholdDays: before.thresholdDays } : null, after: { thresholdDays: t } });
      return { status: 200, setting: { key, thresholdDays: t } };
    });
  }
  async function alerts(f = {}) {
    if (!usageOn()) return off();
    let q = db('PartnerUsageAlert');
    if (f.status !== 'all') q = q.whereNull('closedAt');
    if (f.kind) q = q.where({ kind: String(f.kind) });
    const rows = await q.orderBy('raisedAt', 'desc').limit(pageSize(f.limit));
    const accounts = await accountViews(rows.map(r => r.billingAccountId));
    const setting = await db('PartnerUsageMonitorSetting').where({ key: 'late_review_age' }).first();
    return { status: 200, isTestData: true, sent: false, thresholds: { late_review_age: setting?.thresholdDays ?? [] }, rows: rows.map(r => ({ id: r.id, kind: r.kind, refType: r.refType, refId: r.refId, partner: accounts.get(r.billingAccountId) || null, thresholdDays: r.thresholdDays, ageDays: r.ageDays, raisedAt: iso(r.raisedAt), acknowledgedAt: iso(r.acknowledgedAt), acknowledgedBy: r.acknowledgedBy ?? null, closedAt: iso(r.closedAt), closedReason: r.closedReason ?? null })) };
  }
  async function acknowledgeAlert({ id, actor }) {
    if (!usageOn()) return off();
    const done = await db('PartnerUsageAlert').where({ id: String(id || '') }).whereNull('acknowledgedAt').update({ acknowledgedAt: now(), acknowledgedBy: actor });
    if (!done) return fail('not_found_or_acknowledged', 404);
    return { status: 200, acknowledged: true };
  }
  // ── P5c gate · BL-53 follow-up: reconciliation of the running overage total ────────────────────────────────────
  let alertTable = null;
  const hasOverageAlerts = async q => (alertTable ??= await q.schema.hasTable('PartnerUsageOverageUseAlert'));
  async function overageAlertOpen(q, authorizationId) {
    if (!(await hasOverageAlerts(q))) return false;
    return !!(await q('PartnerUsageOverageUseAlert').where({ authorizationId, status: 'open' }).first('id'));
  }
  const RECOUNT_SQL = `SELECT o.id, o."billingAccountId", u."usedNetTzs", u.ratings, c.used, c.n
    FROM "PartnerUsageOverageAuthorization" o LEFT JOIN "PartnerUsageOverageUse" u ON u."authorizationId" = o.id,
    LATERAL partner_usage_overage_use_count(o) c`;
  /**
   * Read-only check of every running overage total against an exact recount, in one snapshot (REPEATABLE READ: a total
   * and the ratings it counts are written in the same transaction, so a busy account never shows a false difference).
   * Changes no total. Each difference opens one alert (at most one open per authorisation); the cap check then stops
   * trusting that total until two people repair it (request kind usage_overage_use_repair).
   */
  async function reconcileOverage({ actor = 'system', billingAccountId = null } = {}) {
    if (!usageOn()) return off();
    if (!(await hasOverageAlerts(db))) return fail('reconciliation_unavailable', 503);
    const startedAt = now();
    return db.transaction(async (trx) => {
      await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      const rows = (await trx.raw(`${RECOUNT_SQL} WHERE (?::text IS NULL OR o."billingAccountId" = ?)`, [billingAccountId, billingAccountId])).rows;
      const differ = rows.filter(r => r.usedNetTzs == null || String(r.usedNetTzs) !== String(r.used) || Number(r.ratings) !== Number(r.n));
      return { rows, differ };
    }).then(async ({ rows, differ }) => {
      // Review F8: each difference is confirmed again under the account lock (every rating writer and the repair hold it)
      // before an alert opens, so a repair committed after the snapshot cannot cause a false alert.
      let opened = 0; let confirmed = 0;
      for (const cand of differ) await db.transaction(async (trx) => {
        await lockAccount(trx, cand.billingAccountId);
        const r = (await trx.raw(`${RECOUNT_SQL} WHERE o.id = ?`, [cand.id])).rows[0];
        if (!r || !(r.usedNetTzs == null || String(r.usedNetTzs) !== String(r.used) || Number(r.ratings) !== Number(r.n))) return;
        confirmed += 1;
        const id = uid('puoa');
        const ins = (await trx.raw(`INSERT INTO "PartnerUsageOverageUseAlert" (id, "authorizationId", "billingAccountId", "runningNetTzs", "runningRatings", "exactNetTzs", "exactRatings", status, "detectedBy")
          VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?) ON CONFLICT ("authorizationId") WHERE status = 'open' DO NOTHING RETURNING id`,
        [id, r.id, r.billingAccountId, r.usedNetTzs, r.ratings, r.used, r.n, String(actor)])).rows;
        if (!ins.length) return;
        opened += 1;
        await onceEvent(trx, { kind: 'usage_overage_total_mismatch', billingAccountId: r.billingAccountId, refType: 'usage_overage_authorization', refId: r.id, actor: String(actor), dedupeKey: `usage_overage_total_mismatch:${id}`,
          data: { alertId: id, runningNetTzs: r.usedNetTzs == null ? null : Number(r.usedNetTzs), runningRatings: r.ratings == null ? null : Number(r.ratings), exactNetTzs: Number(r.used), exactRatings: Number(r.n) } });
      });
      // BL-53 (owner 2026-12-16 §9): every completed run is recorded, so a run that stops happening can be seen (stale).
      await billingEvent(db, { kind: 'usage_overage_reconciled', billingAccountId, refType: 'usage_overage_reconciliation', refId: uid('puor'), actor: String(actor),
        data: { scope: billingAccountId ? 'account' : 'all', checked: rows.length, mismatched: confirmed, opened, startedAt: iso(startedAt), finishedAt: iso(now()) } });
      return { status: 200, isTestData: true, checked: rows.length, mismatched: confirmed, opened, changedTotals: 0 };
    });
  }
  /**
   * BL-53: when the last full (all-accounts) reconciliation finished, and whether that is too long ago. The threshold is a
   * setting (PARTNER_USAGE_RECONCILE_STALE_HOURS, default 26 for an hourly-to-daily job; a TEST value, owner to confirm).
   */
  async function overageReconciliationHealth() {
    const hours = (v => (Number.isFinite(v) && v > 0 ? v : 26))(Number(process.env.PARTNER_USAGE_RECONCILE_STALE_HOURS));
    const last = await db('PartnerBillingEvent').where({ kind: 'usage_overage_reconciled' }).whereNull('billingAccountId').orderBy('at', 'desc').first('at', 'data');
    const ageHours = last ? (+now() - +new Date(last.at)) / 3600_000 : null;
    return { lastFullRunAt: iso(last?.at ?? null), staleAfterHours: hours, stale: !last || ageHours > hours, neverRun: !last };
  }
  async function overageAlerts(f = {}) {
    if (!usageOn()) return off();
    if (!(await hasOverageAlerts(db))) return fail('reconciliation_unavailable', 503);
    let q = db('PartnerUsageOverageUseAlert');
    if (f.status !== 'all') q = q.where({ status: 'open' });
    if (f.billingAccountId) q = q.where({ billingAccountId: String(f.billingAccountId) });
    const rows = await q.orderBy('detectedAt', 'desc').limit(pageSize(f.limit));
    return { status: 200, isTestData: true, sent: false, reconciliation: await overageReconciliationHealth(), rows: rows.map(r => ({ id: r.id, authorizationId: r.authorizationId, billingAccountId: r.billingAccountId, status: r.status,
      runningNetTzs: r.runningNetTzs == null ? null : n(r.runningNetTzs), runningRatings: r.runningRatings, exactNetTzs: n(r.exactNetTzs), exactRatings: r.exactRatings,
      detectedAt: iso(r.detectedAt), detectedBy: r.detectedBy, closedAt: iso(r.closedAt), closedBy: r.closedBy ?? null, repairRequestId: r.repairRequestId ?? null })) };
  }

  async function captureStatus() {
    if (!usageOn()) return off();
    const sw = await db('PartnerUsageCaptureSwitch').where({ id: 'capture' }).first();
    const backlog = await db('PartnerUsageOutbox').whereNull('doneAt').select('source').count({ c: '*' }).min({ oldest: 'capturedAt' }).max({ attempts: 'attempts' }).groupBy('source');
    const outcomes = await db('PartnerUsageOutbox').whereNotNull('doneAt').select('source', 'outcome').count({ c: '*' }).groupBy('source', 'outcome');
    const cursors = await db('PartnerUsageSourceCursor').select('adapter', 'readUntil', 'lastBatch', 'updatedAt');
    const log = await db('PartnerUsageCaptureSwitchLog').orderBy('id', 'desc').limit(20);
    const failing = (failureTable ??= await db.schema.hasTable('PartnerUsageCaptureFailure'))
      ? await db('PartnerUsageCaptureFailure').whereNull('recoveredAt').count({ c: '*' }).min({ oldest: 'failedAt' }).first() : null;
    const dead = await db('PartnerUsageOutbox').where({ outcome: 'gave_up' }).orderBy('id').limit(200).select('id', 'source', 'sourceId', 'attempts', 'lastError', 'doneAt');
    return { status: 200, isTestData: true, failureMode: sw?.failureMode ?? 'fail_closed',
      captureFailures: failing ? { waiting: n(failing.c), oldestFailedAt: iso(failing.oldest) } : null, captureEnabled: sw?.enabled === true && !sw?.killed, serverSwitchesOn: !!(usageOn() && adaptersOn()), killed: sw?.killed === true, killedBy: sw?.killedBy ?? null, killReason: sw?.killReason ?? null,
      switchLog: log.map(l => ({ enabled: l.enabled, killed: l.killed, changedBy: l.changedBy ?? 'sync', changedAt: iso(l.changedAt) })),
      deadLetters: dead.map(d => ({ id: Number(d.id), source: d.source, sourceId: d.sourceId, attempts: d.attempts, lastError: d.lastError, gaveUpAt: iso(d.doneAt) })),
      backlog: backlog.map(b => ({ source: b.source, waiting: n(b.c), oldestCapturedAt: iso(b.oldest), maxAttempts: n(b.attempts) })), outcomes: outcomes.map(o => ({ source: o.source, outcome: o.outcome, count: n(o.c) })), cursors: cursors.map(c => ({ adapter: c.adapter, readUntil: iso(c.readUntil), lastBatch: c.lastBatch, updatedAt: iso(c.updatedAt) })) };
  }

  return {
    registry, createMeter, saveMeterDraft, recordEvent, recordInTransaction, recordSynthetic, confirmByKey, onPackActivated, reserve, confirmReservation, releaseReservation,
    raiseDispute, reviewDispute, disputes, closePeriod, reviewPeriod, periods, runAdapters, drainOutbox, syncCaptureSwitch, killCapture, checkLateReviews, setMonitor, alerts, acknowledgeAlert, lateReviews, captureStatus,
    reconcileOverage, overageAlerts, overageReconciliationHealth, recoverCaptureFailures, sweep, reconcile, exceptions, resolveException, ledger, packs, packHistory,
    balances, preview, report, mine, ownAccount, accountById, requestOwnOverage, overview,
    internals: { allocate, periodFor, allowancesFor, usablePacks, overageFor, versionAt, rateAt, meterByKey, HANDLERS, MAPPERS, lockAccount },
  };
}
