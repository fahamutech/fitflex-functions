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
  USAGE_CONFIG_KINDS, EVENT_LIFECYCLE,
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

export function createPartnerUsageService({ db, plans, billing, usageOn = partnerUsageOn, adaptersOn = partnerUsageAdaptersOn, syntheticOn = partnerUsageSyntheticOn, selfServiceOn = partnerAddOnsSelfServiceOn, logger = console, now: clock = null, registerKinds = true }) {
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
      if (norm.version.operationalCapKey && !OPERATION_CAPS.some(c => c.key === norm.version.operationalCapKey) && capabilityCap(norm.version.operationalCapKey) === undefined) refuse('invalid_meter_version', 400, { field: 'operationalCapKey' });
      let id = versionId;
      if (id) {
        const existing = await trx('PartnerUsageMeterVersion').where({ id, meterId: meter.id }).forUpdate().first();
        if (!existing) refuse('not_found', 404);
        if (existing.status !== 'draft') refuse('meter_version_not_draft', 409);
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
   * after it, marked late (never silently moved: the event keeps the month it happened in). → { period, late }.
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
    if (p.status !== 'closed') return { period: p, late: false };
    let cursor = new Date(p.endsAt);
    for (let i = 0; i < 24; i += 1) {
      p = await ensure(cursor);
      if (p.status !== 'closed') return { period: p, late: true };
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
    const quantity = Number(ev.quantity ?? 1);
    if (!(quantity > 0) || toMilli(quantity) % (10n ** BigInt(3 - version.quantityPrecision)) !== 0n) refuse('invalid_quantity', 400, { precision: version.quantityPrecision });
    let status = ev.status ?? 'verified';
    let reason = ev.nonBillableReason ?? null;
    if (!['attempted', 'pending_confirmation', 'verified', 'non_billable'].includes(status)) refuse('invalid_field', 400, { field: 'status' });
    if (status === 'non_billable' && !validCode(reason)) refuse('invalid_field', 400, { field: 'nonBillableReason' });
    // Usage the partner was not allowed to perform never becomes a charge (unauthorised activity).
    if (status === 'verified' && version.requiresFeature) {
      const r = await plans.resolve(account.subjectType, account.subjectId, { at: occurredAt });
      if (r.features?.find(f => f.key === version.requiresFeature)?.value !== true) { status = 'non_billable'; reason = 'feature_not_held'; }
    }
    const key = idempotencyKey(meter.key, ev.sourceSystem ?? meter.sourceSystem, String(ev.sourceEventId), ev.keySuffix ?? null);
    const existing = await trx('PartnerUsageEvent').where({ idempotencyKey: key }).forUpdate().first();
    if (existing) {
      // A repeat. A confirmation that arrives with it moves the event forward (out of order is fine); nothing is doubled.
      if (status === 'verified' || status === 'non_billable') return confirm(trx, existing, { status, reason, confirmedAt: ev.confirmedAt ?? occurredAt, providerCostTzs: ev.providerCostTzs, actor: ev.actor });
      return { event: existing, created: false, allocations: [] };
    }
    const { period, late } = await periodFor(trx, account.id, occurredAt);
    const row = {
      id: uid('pue'), idempotencyKey: key, billingAccountId: account.id, partnerType, contextType: str(ev.contextType, 40), contextId: str(ev.contextId, 80),
      meterId: meter.id, meterVersionId: version.id, sourceSystem: ev.sourceSystem ?? meter.sourceSystem, sourceEventId: String(ev.sourceEventId).slice(0, 200),
      quantity, unit: meter.unit, occurredAt, confirmedAt: status === 'verified' || status === 'non_billable' ? (when(ev.confirmedAt) || occurredAt) : null,
      status, nonBillableReason: status === 'non_billable' ? reason : null, correlationId: str(ev.correlationId, 120), authorizationRef: str(ev.authorizationRef, 120),
      correctsEventId: ev.correctsEventId ?? null, providerCostTzs: ev.providerCostTzs == null ? null : tzs(ev.providerCostTzs),
      periodId: period.id, late, belongsToPeriodStart: late ? monthLabel(occurredAt) : null, recordedBy: ev.actor || SYSTEM, isTest: true,
    };
    const inserted = await trx('PartnerUsageEvent').insert(row).onConflict('idempotencyKey').ignore().returning('*');
    if (!inserted.length) return { event: await trx('PartnerUsageEvent').where({ idempotencyKey: key }).first(), created: false, allocations: [] };
    const allocations = status === 'verified' && !row.correctsEventId ? await allocate(trx, inserted[0], version, account) : [];
    return { event: inserted[0], created: true, allocations };
  }
  /** Move an event forward to verified or non_billable, once. Allocates when it becomes verified. */
  async function confirm(trx, e, { status, reason = null, confirmedAt = null, providerCostTzs = null, actor = SYSTEM }) {
    if (e.status === 'verified' || e.status === 'non_billable') {
      // Already settled: a later contradictory callback is recorded as an exception, never applied twice.
      if (e.status !== status) await openException(trx, { kind: 'conflicting_confirmation', billingAccountId: e.billingAccountId, meterId: e.meterId, eventId: e.id, dedupeKey: `conflict:${e.id}:${status}`, detail: { was: e.status, now: status } });
      return { event: e, created: false, allocations: [] };
    }
    const patch = { status, confirmedAt: when(confirmedAt) || now(), ...(status === 'non_billable' ? { nonBillableReason: validCode(reason) ? reason : 'not_completed' } : {}), ...(providerCostTzs != null ? { providerCostTzs: tzs(providerCostTzs) } : {}) };
    const [u] = await trx('PartnerUsageEvent').where({ id: e.id }).update(patch).returning('*');
    const allocations = status === 'verified' ? await allocate(trx, u, await trx('PartnerUsageMeterVersion').where({ id: u.meterVersionId }).first(), await trx('PartnerBillingAccount').where({ id: u.billingAccountId }).first()) : [];
    return { event: u, created: false, allocations, actor };
  }
  /** Confirm or fail an event by its idempotency key (provider callbacks). Unknown key: the confirmation itself becomes the event. */
  async function confirmByKey({ idempotencyKey: key, status, reason, confirmedAt, providerCostTzs, actor }) {
    if (!usageOn()) return off();
    return run(async (trx) => {
      const e = await trx('PartnerUsageEvent').where({ idempotencyKey: key }).forUpdate().first();
      if (!e) refuse('event_not_found', 404);
      const out = await confirm(trx, e, { status, reason, confirmedAt, providerCostTzs, actor });
      return { status: 200, event: eventShape(out.event), allocations: out.allocations.map(allocationShape) };
    });
  }

  // ── Allocation ────────────────────────────────────────────────────────────
  const allocationShape = a => ({ id: a.id, eventId: a.eventId, funding: a.funding, fundingId: a.fundingId ?? null, quantity: num(a.quantity), reason: a.reason ?? null, periodId: a.periodId, createdAt: iso(a.createdAt) });
  /** Every allowance that applies to this account and meter at `at`, with what is left of it. */
  async function allowancesFor(q, account, meter, period, at, resolved = null) {
    const r = resolved || await plans.resolve(account.subjectType, account.subjectId, { at });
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
      if (a.period === 'usage_period') used = used.where({ periodId: period.id });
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
  /** What an overage authorisation still covers: its cap less what has been rated against it (not void). */
  async function overageFor(q, accountId, meterId, at) {
    const auth = await q('PartnerUsageOverageAuthorization').where({ billingAccountId: accountId, status: 'active' }).where(b => b.where({ meterId }).orWhereNull('meterId'))
      .where('startsAt', '<=', at).where('expiresAt', '>', at).orderBy([{ column: 'meterId', order: 'desc', nulls: 'last' }, { column: 'createdAt' }]).first();
    if (!auth) return null;
    const used = n((await q('PartnerUsageRating as r').join('PartnerUsageAllocation as a', 'a.id', 'r.allocationId').where({ 'a.funding': 'overage', 'a.fundingId': auth.id }).whereNot('r.status', 'void').sum({ s: 'r.amountTzs' }).first())?.s);
    return { auth, remainingTzs: Math.max(0, n(auth.capTzs) - used) };
  }
  /**
   * Fund one verified event: allowance → packs (earliest expiry first) → explicitly authorised overage → exception (no
   * charge). Serialised per account and meter (advisory lock), so concurrent events can never overdraw a balance.
   */
  async function allocate(trx, e, version, account) {
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`partner_usage:${account.id}:${e.meterId}`]);
    if (await trx('PartnerUsageAllocation').where({ eventId: e.id }).first('id')) return trx('PartnerUsageAllocation').where({ eventId: e.id });
    const at = new Date(e.occurredAt);
    const meter = await trx('PartnerUsageMeter').where({ id: e.meterId }).first();
    const period = await trx('PartnerUsagePeriod').where({ id: e.periodId }).first();
    const { allowances, defaultUnlimited, resolved } = await allowancesFor(trx, account, meter, period, at);
    const unlimited = defaultUnlimited || allowances.some(a => a.remaining === UNLIMITED);
    const packs = unlimited ? [] : await usablePacks(trx, account.id, meter.id, at, { lock: true });
    const rate = version.billable ? await rateAt(meter.id, at, trx) : null;
    const overage = (!unlimited && rate) ? await overageFor(trx, account.id, meter.id, at) : null;
    const plan = planAllocation({ quantity: num(e.quantity), unlimited, allowances: allowances.filter(a => a.remaining !== UNLIMITED), packs, overage: overage ? { authorizationId: overage.auth.id, remainingTzs: overage.remainingTzs, unitPriceTzs: n(rate.unitPriceTzs) } : null });
    const rows = [];
    for (const [i, p] of plan.entries()) {
      const reason = p.funding === 'exception' ? (version.billable ? p.reason : 'meter_not_billable') : null;
      const row = { id: uid('pua'), eventId: e.id, billingAccountId: account.id, meterId: meter.id, periodId: period.id, funding: p.funding, fundingId: p.fundingId, quantity: p.quantity, reason, dedupeKey: `alloc:${e.id}:${i}`, isTest: true };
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
        await openException(trx, { kind: 'unfunded_usage', billingAccountId: account.id, meterId: meter.id, eventId: e.id, periodId: period.id, dedupeKey: `unfunded:${e.id}`, detail: { quantity: p.quantity, reason } });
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
      const existing = await trx('PartnerUsageReservation').where({ reservationKey }).first();
      if (existing) return { status: 200, reservation: reservationShape(existing), repeated: true };
      const meter = await meterByKey(meterKey, trx);
      if (!meter) refuse('meter_not_found', 404);
      const at = now();
      const version = await versionAt(meter.id, at, trx);
      if (!version) refuse('meter_not_in_force', 409);
      const q = Number(quantity);
      if (!(q > 0)) refuse('invalid_quantity', 400);
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`partner_usage:${billingAccountId}:${meter.id}`]);
      // The same key asked twice at once: the second waits for the lock, then finds the first.
      const raced = await trx('PartnerUsageReservation').where({ reservationKey }).first();
      if (raced) return { status: 200, reservation: reservationShape(raced), repeated: true };
      const packs = (await usablePacks(trx, billingAccountId, meter.id, at, { lock: true })).sort((a, b) => ((a.expiresAt ? +new Date(a.expiresAt) : Infinity) - (b.expiresAt ? +new Date(b.expiresAt) : Infinity)) || (+new Date(a.activatesAt) - +new Date(b.activatesAt)) || a.id.localeCompare(b.id));
      const pack = packs.find(p => p.remaining >= q);
      if (!pack) refuse('insufficient_pack_balance', 409, { available: packs.reduce((s, p) => s + p.remaining, 0) });
      const id = uid('pur_');
      await trx('PartnerUsagePack').where({ id: pack.id }).update({ reservedQty: trx.raw('"reservedQty" + ?', [q]), updatedAt: at });
      await trx('PartnerUsageReservation').insert({ id, reservationKey, billingAccountId, meterId: meter.id, packId: pack.id, quantity: q, status: 'held', expiresAt: new Date(at.getTime() + version.reservationMinutes * 60_000), isTest: true });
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
      const { period, late } = await periodFor(trx, account.id, at);
      // The units were set aside while the pack was valid: they are honoured even if it expired meanwhile.
      const [e] = await trx('PartnerUsageEvent').insert({
        id: uid('pue'), idempotencyKey: idempotencyKey(meter.key, meter.sourceSystem, String(sourceEventId || r.reservationKey)), billingAccountId: account.id, partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[account.subjectType],
        meterId: meter.id, meterVersionId: version.id, sourceSystem: meter.sourceSystem, sourceEventId: String(sourceEventId || r.reservationKey).slice(0, 200), quantity: r.quantity, unit: meter.unit,
        occurredAt: at, confirmedAt: at, status: 'verified', authorizationRef: `reservation:${r.id}`, periodId: period.id, late, belongsToPeriodStart: late ? monthLabel(at) : null, recordedBy: actor || SYSTEM, isTest: true,
      }).returning('*');
      await trx('PartnerUsagePack').where({ id: r.packId }).update({ reservedQty: trx.raw('"reservedQty" - ?', [r.quantity]), consumedQty: trx.raw('"consumedQty" + ?', [r.quantity]), updatedAt: now() });
      await trx('PartnerUsageAllocation').insert({ id: uid('pua'), eventId: e.id, billingAccountId: account.id, meterId: meter.id, periodId: period.id, funding: 'pack', fundingId: r.packId, quantity: r.quantity, dedupeKey: `alloc:${e.id}:0`, isTest: true });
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
  async function spendingFor(q, accountId, periodId, meterId = null, includesTax = true) {
    let rq = q('PartnerUsageRating').where({ billingAccountId: accountId, periodId }).whereIn('status', ['rated', 'invoiced']);
    if (meterId) rq = rq.where({ meterId });
    const rows = await rq.select('amountTzs', 'discountPercent');
    const net = rows.reduce((s, r) => s + n(r.amountTzs) - percentOf(n(r.amountTzs), r.discountPercent), 0);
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
      }
    }
    for (const p of await trx('PartnerUsagePack').where({ billingAccountId: account.id }).whereIn('status', ['active', 'exhausted']).whereRaw('? = ANY("meterIds")', [meter.id])) {
      const s = packShape(p); const total = s.purchasedQty + s.complimentaryQty + s.correctedQty;
      if (!total) continue;
      const usedPct = Math.floor(((total - s.remainingQty) * 100) / total);
      for (const t of DEFAULT_WARN_AT.filter(x => usedPct >= x)) await onceEvent(trx, { kind: 'usage_pack_warning', billingAccountId: account.id, refType: 'usage_pack', refId: p.id, actor: SYSTEM, dedupeKey: `usage_pack_warn:${p.id}:${t}`, data: { threshold: t, usedPercent: usedPct, remainingQty: s.remainingQty } });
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
        const v = await q('PartnerUsageMeterVersion').where({ id: String(p.versionId || '') }).first();
        if (!v) refuse('not_found', 404);
        if (v.status !== 'draft') refuse('meter_version_not_draft', 409);
        if (v.billable && v.implementationStatus !== 'implemented') refuse('meter_not_reliable', 409);
        const meter = await q('PartnerUsageMeter').where({ id: v.meterId }).first();
        const from = dateOr(p.effectiveFrom, now());
        if (from === undefined) refuse('invalid_field', 400, { field: 'effectiveFrom' });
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
        return { billingAccountId: account.id, payload: { action: 'authorize', billingAccountId: account.id, meterId, capTzs: cap, startsAt: iso(starts), expiresAt: iso(ends), partnerReference: ref }, summary: { title: 'Record a partner\'s authorisation of postpaid usage (TEST)', capTzs: cap, expiresAt: iso(ends), meterId } };
      },
      async apply(trx, r, p, approver) {
        if (p.action === 'revoke') { await trx('PartnerUsageOverageAuthorization').where({ id: p.authorizationId }).update({ status: 'revoked' }); return { refType: 'usage_overage_authorization', refId: p.authorizationId }; }
        const id = uid('puoa');
        await trx('PartnerUsageOverageAuthorization').insert({ id, billingAccountId: p.billingAccountId, meterId: p.meterId, capTzs: p.capTzs, startsAt: p.startsAt, expiresAt: p.expiresAt, partnerReference: p.partnerReference, status: 'active', requestId: r.id, recordedBy: r.requestedBy, approvedBy: approver, isTest: true });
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
          return { refType: 'usage_dispute', refId: d.id };
        }
        const correction = await correct(trx, d, p.correctedQty, approver);
        await trx('PartnerUsageDispute').where({ id: d.id }).update({ status: 'accepted', reviewNote: p.note, reviewedBy: approver, requestId: r.id, correctionEventId: correction.eventId, resolvedAt: now() });
        return { refType: 'usage_dispute', refId: d.id, ...correction };
      },
    },
  };
  for (const h of Object.values(HANDLERS)) { const prepare = h.prepare; h.prepare = (q, p) => { if (!usageOn()) refuse('feature_disabled', 404); return prepare(q, p); }; }
  if (registerKinds) billing.registerRequestKinds(HANDLERS);

  /**
   * An accepted dispute: a correction event (negative quantity) that points at the original, the funding given back
   * (pack units restored; allowance use reduced), ratings not yet invoiced voided and re-rated, and for invoiced usage
   * one account credit (unique per dispute). The original event and its allocations are never changed.
   */
  async function correct(trx, d, qty, approver) {
    const e = await trx('PartnerUsageEvent').where({ id: d.eventId }).forUpdate().first();
    const meter = await trx('PartnerUsageMeter').where({ id: e.meterId }).first();
    const { period, late } = await periodFor(trx, e.billingAccountId, now());
    const [c] = await trx('PartnerUsageEvent').insert({
      id: uid('pue'), idempotencyKey: `${e.idempotencyKey}:correction:${d.id}`, billingAccountId: e.billingAccountId, partnerType: e.partnerType, meterId: e.meterId, meterVersionId: e.meterVersionId,
      sourceSystem: e.sourceSystem, sourceEventId: e.sourceEventId, quantity: -qty, unit: e.unit, occurredAt: e.occurredAt, confirmedAt: now(), status: 'verified',
      correctsEventId: e.id, periodId: period.id, late, authorizationRef: `dispute:${d.id}`, recordedBy: approver, isTest: true,
    }).returning('*');
    // Give back the funding, last funded first (overage, then packs, then allowance).
    const rank = { exception: 0, overage: 1, pack: 2, allowance: 3, unlimited: 4 };
    const allocs = (await trx('PartnerUsageAllocation').where({ eventId: e.id }).where('quantity', '>', 0)).sort((a, b) => rank[a.funding] - rank[b.funding]);
    let left = toMilli(qty); let credit = 0; let i = 0;
    for (const a of allocs) {
      if (left <= 0n) break;
      const back = toMilli(a.quantity) < left ? toMilli(a.quantity) : left;
      left -= back;
      const q = fromMilli(back);
      await trx('PartnerUsageAllocation').insert({ id: uid('pua'), eventId: c.id, billingAccountId: a.billingAccountId, meterId: a.meterId, periodId: a.periodId, funding: a.funding, fundingId: a.fundingId, quantity: -q, reason: 'corrected', dedupeKey: `alloc:${c.id}:${i}`, isTest: true });
      i += 1;
      if (a.funding === 'pack') {
        await trx('PartnerUsagePack').where({ id: a.fundingId }).update({ correctedQty: trx.raw('"correctedQty" + ?', [q]), status: trx.raw(`CASE WHEN status = 'exhausted' THEN 'active' ELSE status END`), updatedAt: now() });
        await packEvent(trx, { packId: a.fundingId, kind: 'corrected', quantity: q, eventId: c.id, dedupeKey: `pack:${a.fundingId}:corrected:${c.id}`, actor: approver });
      }
      if (a.funding === 'overage') {
        const rating = await trx('PartnerUsageRating').where({ allocationId: a.id }).forUpdate().first();
        if (rating) {
          const keep = num(rating.billableQty) - q;
          const unitAfter = n(rating.unitPriceTzs);
          if (rating.status === 'invoiced') {
            // Already on an issued invoice: the invoice stays as it is; the difference becomes account credit.
            const back$ = rateAmount(q, unitAfter);
            credit += back$ - percentOf(back$, rating.discountPercent);
          } else {
            // Not invoiced yet: the rating is re-rated on what is left (or voided). The change is kept in the history.
            const after = keep > 0 ? { billableQty: keep, amountTzs: rateAmount(keep, unitAfter) } : { status: 'void' };
            await trx('PartnerUsageRating').where({ id: rating.id }).update(after);
            await onceEvent(trx, { kind: 'usage_rerated', billingAccountId: a.billingAccountId, refType: 'usage_rating', refId: rating.id, actor: approver, dedupeKey: `usage_rerated:${rating.id}:${c.id}`, data: { before: { billableQty: num(rating.billableQty), amountTzs: n(rating.amountTzs), status: rating.status }, after, disputeId: d.id } });
          }
        }
      }
    }
    let creditEntryId = null;
    if (credit > 0) {
      const ins = await trx('PartnerCreditEntry').insert({ id: uid('pce'), billingAccountId: e.billingAccountId, amountTzs: credit, sourceType: 'usage_correction', sourceId: d.id, note: `Usage correction (${meter.key})`, createdBy: approver }).onConflict(['sourceType', 'sourceId']).ignore().returning('id');
      if (!ins.length) refuse('already_credited', 409);
      creditEntryId = ins[0].id;
    }
    return { eventId: c.id, creditTzs: credit, creditEntryId };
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
      const qty = Number(disputedQty ?? e.quantity);
      if (!(qty > 0) || qty > num(e.quantity)) refuse('invalid_field', 400, { field: 'disputedQty' });
      const id = uid('pud');
      const ins = await trx('PartnerUsageDispute').insert({ id, billingAccountId: e.billingAccountId, eventId: e.id, disputedQty: qty, reason, note: str(note, 500), supportingRef: str(supportingRef, 300), raisedBy: actor, raisedRole: role === 'partner' ? 'partner' : 'admin', status: 'open', isTest: true }).onConflict().ignore().returning('*');
      if (!ins.length) refuse('dispute_already_open', 409);
      // Rated, uninvoiced usage on that event is held until the dispute is decided: disputed usage is never invoiced automatically.
      await trx('PartnerUsageRating').where({ eventId: e.id, status: 'rated' }).update({ status: 'held', holdReason: 'disputed' });
      await audit(trx, { actor, action: 'partner_usage_dispute_raised', target: id, after: { eventId: e.id, qty, reason, role } });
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
  async function releaseHolds(trx) {
    const decided = await trx('PartnerUsageDispute').whereIn('status', ['accepted', 'rejected']).select('eventId');
    if (!decided.length) return 0;
    const stillOpen = await trx('PartnerUsageDispute').whereIn('status', ['open', 'under_review']).pluck('eventId');
    return trx('PartnerUsageRating').whereIn('eventId', decided.map(x => x.eventId)).whereNotIn('eventId', stillOpen.length ? stillOpen : ['-']).where({ status: 'held', holdReason: 'disputed' }).update({ status: 'rated', holdReason: null });
  }

  // ── Periods: review and close (idempotent) ────────────────────────────────
  /** Close a period: rated, undisputed, reconciled usage becomes usage charges on the consolidated invoice. Once. */
  async function closePeriod({ periodId, actor }) {
    if (!usageOn()) return off();
    const out = await run(async (trx) => {
      const p = await trx('PartnerUsagePeriod').where({ id: periodId }).forUpdate().first();
      if (!p) refuse('not_found', 404);
      if (p.status === 'closed') return { status: 200, period: periodShape(p), repeated: true };
      const at = now();
      if (at < new Date(p.endsAt)) refuse('period_not_ended', 409, { endsAt: iso(p.endsAt) });
      if (at < new Date(p.closesAt) && p.status !== 'review') refuse('period_in_reconciliation_window', 409, { closesAt: iso(p.closesAt), hint: 'Put the period in review to close it early.' });
      await releaseHolds(trx);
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

  // ── Real adapters: the source rows are the outbox (read idempotently) ─────
  /**
   * Read new and changed source rows since the adapter's cursor (with a 10-minute overlap: reading twice records nothing
   * twice). Gym messages and campaigns go to the gym's billing owner. Platform messages are never metered.
   */
  async function runAdapters({ at = now(), limit = 2000 } = {}) {
    if (!usageOn() || !adaptersOn()) return { skipped: 'adapters_off' };
    const out = {};
    const cursorOf = async name => (await db('PartnerUsageSourceCursor').where({ adapter: name }).first())?.readUntil ?? new Date(0);
    const advance = (name, until, batch) => db('PartnerUsageSourceCursor').insert({ adapter: name, readUntil: until, lastBatch: batch, updatedAt: now() }).onConflict('adapter').merge();
    const overlap = d => new Date(new Date(d).getTime() - 10 * 60_000);
    const gymOwner = new Map();
    const ownerOf = async (gymId) => { if (!gymOwner.has(gymId)) gymOwner.set(gymId, await plans.billingOwnerOfGym(gymId)); return gymOwner.get(gymId); };
    const record = async (name, meterKey, sourceId, subject, payload) => {
      if (!subject?.subjectId) return run(trx => openException(trx, { kind: 'no_billing_account', sourceRef: `${name}:${sourceId}`, dedupeKey: `no_account:${name}:${sourceId}`, detail: { adapter: name } })).then(() => 'no_account');
      try {
        return await run(async trx => ((await recordEvent(trx, { meterKey, sourceSystem: (await meterByKey(meterKey, trx)).sourceSystem, sourceEventId: sourceId, ...subject, ...payload, actor: `adapter:${name}` })).created ? 'recorded' : 'repeat'));
      } catch (err) { logger.warn?.(`[partner-usage] adapter ${name} ${sourceId}: ${safeErrorCode(err)}`); return 'failed'; }
    };
    // Gym messages: SMS and WhatsApp count when the provider accepts them (P4C-D3); marketing push and in-app count when sent.
    {
      const name = 'communication_messages'; const from = overlap(await cursorOf(name));
      const rows = await db('CommunicationMessage').where({ senderType: 'gym' }).whereIn('status', [...DONE_MESSAGE, 'failed']).where('updatedAt', '>', from).where('updatedAt', '<=', at).orderBy('updatedAt').limit(limit)
        .select('id', 'gymId', 'channel', 'category', 'status', 'sentAt', 'failedAt', 'failureReason', 'campaignId', 'updatedAt');
      const counts = { recorded: 0, repeat: 0, failed: 0, no_account: 0, skipped: 0 };
      for (const m of rows) {
        const meterKey = m.channel === 'sms' ? 'comms.sms' : m.channel === 'whatsapp' ? 'comms.whatsapp' : (m.category === 'marketing' ? 'comms.push_promotional' : null);
        if (!meterKey) { counts.skipped += 1; continue; }
        const owner = await ownerOf(m.gymId);
        const ok = DONE_MESSAGE.includes(m.status);
        counts[await record(name, meterKey, m.id, { subjectType: 'gym_owner', subjectId: owner }, {
          quantity: 1, occurredAt: ok ? (m.sentAt || m.updatedAt) : (m.failedAt || m.updatedAt), status: ok ? 'verified' : 'non_billable', nonBillableReason: ok ? null : 'provider_refused',
          contextType: 'gym', contextId: m.gymId, correlationId: m.campaignId,
        })] += 1;
      }
      if (rows.length) await advance(name, rows[rows.length - 1].updatedAt, rows.length);
      out[name] = { read: rows.length, ...counts };
    }
    {
      const name = 'communication_campaigns'; const from = overlap(await cursorOf(name));
      const rows = await db('CommunicationCampaign').where({ senderType: 'gym', category: 'marketing' }).whereNotNull('sentAt').where('updatedAt', '>', from).where('updatedAt', '<=', at).orderBy('updatedAt').limit(limit).select('id', 'gymId', 'sentAt', 'updatedAt');
      const counts = { recorded: 0, repeat: 0, failed: 0, no_account: 0 };
      for (const c of rows) counts[await record(name, 'comms.campaign', c.id, { subjectType: 'gym_owner', subjectId: await ownerOf(c.gymId) }, { quantity: 1, occurredAt: c.sentAt, status: 'verified', contextType: 'gym', contextId: c.gymId })] += 1;
      if (rows.length) await advance(name, rows[rows.length - 1].updatedAt, rows.length);
      out[name] = { read: rows.length, ...counts };
    }
    {
      const name = 'vendor_import_rows'; const from = overlap(await cursorOf(name));
      const rows = await db('VendorImportRow').where({ applyState: 'applied' }).whereNotNull('appliedAt').where('appliedAt', '>', from).where('appliedAt', '<=', at).orderBy('appliedAt').limit(limit).select('id', 'vendorId', 'batchId', 'appliedAt');
      const counts = { recorded: 0, repeat: 0, failed: 0, no_account: 0 };
      for (const r of rows) counts[await record(name, 'vendor.bulk_import_rows', r.id, { subjectType: 'vendor', subjectId: r.vendorId }, { quantity: 1, occurredAt: r.appliedAt, status: 'verified', contextType: 'import_batch', contextId: r.batchId })] += 1;
      if (rows.length) await advance(name, rows[rows.length - 1].appliedAt, rows.length);
      out[name] = { read: rows.length, ...counts };
    }
    {
      const name = 'delivered_services'; const from = overlap(await cursorOf(name));
      const rows = await db('PartnerAddOnInstance as i').join('PartnerBillingAccount as a', 'a.id', 'i.billingAccountId').where('i.fulfilmentStatus', 'delivered').whereNotNull('i.fulfilledAt')
        .where('i.fulfilledAt', '>', from).where('i.fulfilledAt', '<=', at).orderBy('i.fulfilledAt').limit(limit).select('i.id', 'i.quantity', 'i.fulfilledAt', 'a.id as accountId');
      const counts = { recorded: 0, repeat: 0, failed: 0, no_account: 0 };
      for (const s of rows) counts[await record(name, 'services.completed', s.id, { billingAccountId: s.accountId, subjectId: s.accountId }, { quantity: s.quantity, occurredAt: s.fulfilledAt, status: 'verified', contextType: 'addon_instance', contextId: s.id })] += 1;
      if (rows.length) await advance(name, rows[rows.length - 1].fulfilledAt, rows.length);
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
  async function sweep({ at = now() } = {}) {
    if (!usageOn()) return { skipped: 'usage_off' };
    const out = { adapters: await runAdapters({ at }), reservationsExpired: 0, packsExpired: 0, periodsInReview: 0 };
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
      const ov = v?.billable ? await overageFor(db, account.id, m.id, at) : null;
      const rate = v?.billable ? await rateAt(m.id, at) : null;
      out.push({
        meter: meterShape(m), billable: v?.billable === true, unlimited: defaultUnlimited || allowances.some(a => a.remaining === UNLIMITED), unlimitedBecause: defaultUnlimited ? 'operational_default_plan' : null,
        allowances: allowances.map(a => ({ id: a.id, sourceType: a.sourceType, period: a.period, total: a.total, used: a.used ?? 0, remaining: a.remaining })),
        packs: pk.map(p => ({ id: p.id, remaining: p.remaining, reserved: num(p.reservedQty), expiresAt: iso(p.expiresAt) })),
        overage: ov ? { authorizationId: ov.auth.id, capTzs: n(ov.auth.capTzs), remainingTzs: ov.remainingTzs, expiresAt: iso(ov.auth.expiresAt) } : null, rate: rate ? { unitPriceTzs: n(rate.unitPriceTzs), version: rate.version } : null,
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
    const ov = !unlimited && rate ? await overageFor(db, account.id, meter.id, date) : null;
    const plan = planAllocation({ quantity: q, unlimited, allowances: allowances.filter(a => a.remaining !== UNLIMITED), packs: pk, overage: ov ? { authorizationId: ov.auth.id, remainingTzs: ov.remainingTzs, unitPriceTzs: n(rate.unitPriceTzs) } : null });
    const decision = decideCharge({ chargeKind: 'usage', terms: resolved.commercialTerms || [], conflicts: resolved.conflicts || [] });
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

  return {
    registry, createMeter, saveMeterDraft, recordEvent, recordInTransaction, recordSynthetic, confirmByKey, onPackActivated, reserve, confirmReservation, releaseReservation,
    raiseDispute, reviewDispute, disputes, closePeriod, reviewPeriod, periods, runAdapters, sweep, reconcile, exceptions, resolveException, ledger, packs, packHistory,
    balances, preview, report, mine, ownAccount, accountById, requestOwnOverage, overview,
    internals: { allocate, periodFor, allowancesFor, usablePacks, overageFor, versionAt, rateAt, meterByKey, HANDLERS },
  };
}
