// Partner monetisation · P5a service-cost registry, provider cost reconciliation, margin reports and the read-only pricing
// simulator (BL-43; owner instruction 3 of 4, 2026-12-15; docs/partner-usage-api.md, "P5a costs").
//
// EVERYTHING here is a TEST record and answers 404 feature_disabled unless PARTNER_USAGE_COSTS is on (which needs
// PARTNER_USAGE). No tariff is assumed: rates are drafted and published by a second person. No provider is called:
// statements are entered as test fixtures and keep references, quantities and amounts only. Costs are never passed on to
// partners and change no charge, invoice, settlement or payout.
import { COST_CHANNELS, PRICING_CATEGORIES, RATE_BASES, COST_CATEGORIES, RECONCILIATION_KINDS, DEFAULT_COST_TOLERANCE_BPS, MARGIN_DEFINITIONS,
  validCostKey, validReference, costCategory, costOf, simulate as simulatePure, contribution } from '../shared/partner-costs.mjs';
import { usageMonth, monthLabel } from '../shared/partner-usage.mjs';
import { SUBJECT_TYPE_OF_PARTNER_TYPE } from '../shared/partner-plans.mjs';
import { partnerCostsOn } from '../shared/feature-flags.mjs';

const KINDS = ['cost_rate_publish', 'cost_rate_retire', 'cost_reconciliation_resolve'];
const SUBSCRIPTION_SOURCES = ['subscription_activation', 'subscription_renewal'];
const ADDON_SOURCES = ['addon_recurring', 'addon_one_time'];
const money = v => (v == null ? null : Math.round(Number(v) * 10000) / 10000);

export function createPartnerCostService({ db, billing, costsOn = partnerCostsOn, now: clock = null, registerKinds = true }) {
  const { run, refuse, fail, off: offBilling, uid, iso, n, str, when, pageSize, SYSTEM, accountViews } = billing.internals;
  const now = clock || billing.internals.now;
  const off = () => (costsOn() ? null : { status: 404, error: 'feature_disabled' });
  const audit = (trx, { actor, action, target, after = null, reason = null }) =>
    trx('AuditLog').insert({ id: uid('aud'), at: now(), actor, action, target, before: null, after: after == null ? null : JSON.stringify(after), reason });
  const json = v => (v == null ? null : JSON.stringify(v));

  // ── Registry ──────────────────────────────────────────────────────────────
  const providerShape = p => ({ id: p.id, key: p.key, name: p.name, channel: p.channel, status: p.status, note: p.note ?? null, createdBy: p.createdBy, createdAt: iso(p.createdAt), isTest: true });
  const serviceShape = s => ({ id: s.id, providerId: s.providerId, key: s.key, name: s.name, meterId: s.meterId ?? null, unit: s.unit, pricingCategory: s.pricingCategory, currency: s.currency, status: s.status, createdAt: iso(s.createdAt), isTest: true });
  const rateShape = r => ({ id: r.id, serviceId: r.serviceId, version: r.version, status: r.status, unitCost: money(r.unitCost), currency: r.currency, effectiveFrom: iso(r.effectiveFrom), effectiveTo: iso(r.effectiveTo),
    basis: r.basis, tariffVerified: r.tariffVerified === true, reference: r.reference ?? null, note: r.note ?? null, createdBy: r.createdBy, createdAt: iso(r.createdAt), requestId: r.requestId ?? null, approvedBy: r.approvedBy ?? null, approvedAt: iso(r.approvedAt), isTest: true });

  async function providers() {
    if (off()) return off();
    const rows = await db('PartnerCostProvider').orderBy('key');
    const services = await db('PartnerCostService').orderBy('key');
    return { status: 200, isTestData: true, rows: rows.map(p => ({ ...providerShape(p), services: services.filter(s => s.providerId === p.id).map(serviceShape) })), channels: COST_CHANNELS };
  }
  async function createProvider({ key, name, channel, note, actor }) {
    if (off()) return off();
    if (!validCostKey(key)) return fail('invalid_field', 400, { field: 'key' });
    if (!str(name, 120)) return fail('invalid_field', 400, { field: 'name' });
    if (!COST_CHANNELS.includes(channel)) return fail('invalid_field', 400, { field: 'channel', allowed: COST_CHANNELS });
    return run(async (trx) => {
      if (await trx('PartnerCostProvider').where({ key }).first('id')) refuse('provider_exists', 409);
      const [p] = await trx('PartnerCostProvider').insert({ id: uid('pcp'), key, name: str(name, 120), channel, note: str(note, 500), createdBy: actor }).returning('*');
      await audit(trx, { actor, action: 'partner_cost_provider_created', target: p.id, after: { key, channel } });
      return { status: 201, provider: providerShape(p) };
    });
  }
  async function services(f = {}) {
    if (off()) return off();
    let q = db('PartnerCostService');
    if (f.providerId) q = q.where({ providerId: f.providerId });
    const rows = await q.orderBy('key');
    return { status: 200, isTestData: true, rows: rows.map(serviceShape), pricingCategories: PRICING_CATEGORIES };
  }
  async function createService({ providerId, key, name, meterId = null, unit, pricingCategory, currency = 'TZS', actor }) {
    if (off()) return off();
    if (!validCostKey(key)) return fail('invalid_field', 400, { field: 'key' });
    if (!str(name, 120)) return fail('invalid_field', 400, { field: 'name' });
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(String(unit || ''))) return fail('invalid_field', 400, { field: 'unit' });
    if (!PRICING_CATEGORIES.includes(pricingCategory)) return fail('invalid_field', 400, { field: 'pricingCategory', allowed: PRICING_CATEGORIES });
    if (!/^[A-Z]{3}$/.test(String(currency))) return fail('invalid_field', 400, { field: 'currency' });
    return run(async (trx) => {
      const p = await trx('PartnerCostProvider').where({ id: String(providerId || '') }).first();
      if (!p) refuse('provider_not_found', 404);
      if (meterId && !(await trx('PartnerUsageMeter').where({ id: meterId }).first('id'))) refuse('meter_not_found', 404);
      // One active service per meter and provider: a meter's cost is never counted twice by one provider.
      if (meterId && await trx('PartnerCostService').where({ providerId: p.id, meterId, status: 'active' }).first('id')) refuse('meter_already_mapped', 409);
      if (await trx('PartnerCostService').where({ providerId: p.id, key }).first('id')) refuse('service_exists', 409);
      const [s] = await trx('PartnerCostService').insert({ id: uid('pcs'), providerId: p.id, key, name: str(name, 120), meterId, unit, pricingCategory, currency, createdBy: actor }).returning('*');
      await audit(trx, { actor, action: 'partner_cost_service_created', target: s.id, after: { providerId: p.id, key, meterId, unit, pricingCategory, currency } });
      return { status: 201, service: serviceShape(s) };
    });
  }
  async function rates(f = {}) {
    if (off()) return off();
    let q = db('PartnerCostRateVersion');
    if (f.serviceId) q = q.where({ serviceId: f.serviceId });
    if (f.status) q = q.where({ status: f.status });
    const rows = await q.orderBy([{ column: 'serviceId' }, { column: 'version', order: 'desc' }]).limit(pageSize(f.limit));
    return { status: 200, isTestData: true, rows: rows.map(rateShape), bases: RATE_BASES };
  }
  /** A draft rate: changes nothing until a different person publishes it (request kind cost_rate_publish). */
  async function draftRate({ serviceId, unitCost, currency, basis = 'fixture', tariffVerified = false, reference = null, note = null, actor }) {
    if (off()) return off();
    const cost = Number(unitCost);
    if (!(Number.isFinite(cost) && cost >= 0 && cost < 1e9)) return fail('invalid_field', 400, { field: 'unitCost' });
    if (!RATE_BASES.includes(basis)) return fail('invalid_field', 400, { field: 'basis', allowed: RATE_BASES });
    if (reference != null && !validReference(reference)) return fail('invalid_field', 400, { field: 'reference' });
    if (tariffVerified === true && basis === 'fixture') return fail('fixture_cannot_be_verified', 400);
    return run(async (trx) => {
      const s = await trx('PartnerCostService').where({ id: String(serviceId || '') }).forUpdate().first();
      if (!s) refuse('service_not_found', 404);
      if (currency && currency !== s.currency) refuse('currency_mismatch', 409, { serviceCurrency: s.currency });
      const last = await trx('PartnerCostRateVersion').where({ serviceId: s.id }).max({ v: 'version' }).first();
      const [r] = await trx('PartnerCostRateVersion').insert({ id: uid('pcr'), serviceId: s.id, version: n(last?.v) + 1, status: 'draft', unitCost: cost, currency: s.currency, basis, tariffVerified: tariffVerified === true, reference, note: str(note, 500), createdBy: actor }).returning('*');
      await audit(trx, { actor, action: 'partner_cost_rate_drafted', target: r.id, after: { serviceId: s.id, unitCost: cost, basis } });
      return { status: 201, rate: rateShape(r) };
    });
  }
  async function rateAt(serviceId, at, q = db) {
    return q('PartnerCostRateVersion').where({ serviceId, status: 'approved' }).where('effectiveFrom', '<=', at).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at)).orderBy('version', 'desc').first();
  }

  // ── Approved changes (the P4 two-person request engine) ───────────────────
  const HANDLERS = {
    cost_rate_publish: {
      async prepare(q, p) {
        if (off()) refuse('feature_disabled', 404);
        const r = await q('PartnerCostRateVersion').where({ id: String(p.rateVersionId || '') }).first();
        if (!r) refuse('not_found', 404);
        if (r.status !== 'draft') refuse('rate_not_draft', 409);
        const from = when(p.effectiveFrom) || now();
        const current = await rateAt(r.serviceId, from, q);
        const s = await q('PartnerCostService').where({ id: r.serviceId }).first();
        return { payload: { rateVersionId: r.id, effectiveFrom: iso(from) }, summary: { title: `Publish cost rate v${r.version} for ${s.key} (TEST)`, unitCost: money(r.unitCost), currency: r.currency, basis: r.basis, tariffVerified: r.tariffVerified, replaces: current ? { version: current.version, unitCost: money(current.unitCost) } : null, effectiveFrom: iso(from) } };
      },
      async apply(trx, req, p, approver) {
        const r = await trx('PartnerCostRateVersion').where({ id: p.rateVersionId }).forUpdate().first();
        if (r.status !== 'draft') refuse('rate_not_draft', 409);
        if (r.createdBy === approver) refuse('cannot_approve_own_draft', 403);
        // The version in force ends where the new one starts; nothing else about it changes.
        await trx('PartnerCostRateVersion').where({ serviceId: r.serviceId, status: 'approved' }).whereNull('effectiveTo').where('effectiveFrom', '<', p.effectiveFrom).update({ effectiveTo: p.effectiveFrom });
        await trx('PartnerCostRateVersion').where({ id: r.id }).update({ status: 'approved', effectiveFrom: p.effectiveFrom, approvedBy: approver, approvedAt: now(), requestId: req.id });
        await audit(trx, { actor: approver, action: 'partner_cost_rate_published', target: r.id, after: { effectiveFrom: p.effectiveFrom, requestId: req.id } });
        return { refType: 'cost_rate_version', refId: r.id };
      },
    },
    cost_rate_retire: {
      async prepare(q, p) {
        if (off()) refuse('feature_disabled', 404);
        const r = await q('PartnerCostRateVersion').where({ id: String(p.rateVersionId || '') }).first();
        if (!r) refuse('not_found', 404);
        if (r.status !== 'approved') refuse('rate_not_approved', 409);
        return { payload: { rateVersionId: r.id }, summary: { title: `Retire cost rate v${r.version} (TEST)`, unitCost: money(r.unitCost) } };
      },
      async apply(trx, req, p, approver) {
        const done = await trx('PartnerCostRateVersion').where({ id: p.rateVersionId, status: 'approved' }).update({ status: 'retired', ...(await trx('PartnerCostRateVersion').where({ id: p.rateVersionId }).whereNull('effectiveTo').first('id') ? { effectiveTo: now() } : {}) });
        if (!done) refuse('rate_not_approved', 409);
        await audit(trx, { actor: approver, action: 'partner_cost_rate_retired', target: p.rateVersionId, after: { requestId: req.id } });
        return { refType: 'cost_rate_version', refId: p.rateVersionId };
      },
    },
    // A reconciliation difference is closed by two people; a correction is a NEW cost event (the ledger is append-only).
    cost_reconciliation_resolve: {
      async prepare(q, p) {
        if (off()) refuse('feature_disabled', 404);
        const it = await q('PartnerCostReconciliationItem').where({ id: String(p.itemId || '') }).first();
        if (!it) refuse('not_found', 404);
        if (it.status !== 'open') refuse('item_resolved', 409);
        const resolution = str(p.resolution, 500);
        if (!resolution || resolution.length < 5) refuse('invalid_field', 400, { field: 'resolution' });
        let correction = null;
        if (p.correctionAmount != null) {
          const amt = Number(p.correctionAmount);
          if (!Number.isFinite(amt) || amt === 0 || Math.abs(amt) >= 1e9) refuse('invalid_field', 400, { field: 'correctionAmount' });
          if (!it.costEventId) refuse('nothing_to_correct', 409);
          correction = money(amt);
        }
        return { payload: { itemId: it.id, resolution, correctionAmount: correction }, summary: { title: `Resolve cost difference: ${it.kind} (TEST)`, kind: it.kind, expected: money(it.expected), actual: money(it.actual), correctionAmount: correction } };
      },
      async apply(trx, req, p, approver) {
        const it = await trx('PartnerCostReconciliationItem').where({ id: p.itemId }).forUpdate().first();
        if (it.status !== 'open') refuse('item_resolved', 409);
        let correctionId = null;
        if (p.correctionAmount != null) {
          const base = await trx('PartnerCostEvent').where({ id: it.costEventId }).first();
          correctionId = uid('pce');
          await trx('PartnerCostEvent').insert({ id: correctionId, dedupeKey: `corr:${it.id}`, kind: 'correction', serviceId: base.serviceId, usageEventId: base.usageEventId, billingAccountId: base.billingAccountId, meterId: base.meterId,
            category: base.category, quantity: 0, amount: p.correctionAmount, currency: base.currency, correctsId: base.id, requestId: req.id, occurredAt: base.occurredAt, createdBy: approver });
        }
        await trx('PartnerCostReconciliationItem').where({ id: it.id }).update({ status: 'resolved', resolution: p.resolution, requestId: req.id, resolvedBy: approver, resolvedAt: now() });
        await audit(trx, { actor: approver, action: 'partner_cost_item_resolved', target: it.id, after: { requestId: req.id, correctionId }, reason: p.resolution });
        return { refType: 'cost_reconciliation_item', refId: it.id };
      },
    },
  };
  if (registerKinds) billing.registerRequestKinds(HANDLERS);

  // ── Estimated costs from the usage ledger ─────────────────────────────────
  /**
   * One estimate per allocation (and per non-billable event) of a meter that has an active cost service, at the approved
   * rate in force when the usage happened. Provider units (e.g. SMS segments) are used when known. Idempotent.
   * Usage still waiting for late review has no allocation yet and is counted as pending, not costed.
   */
  async function estimateCosts({ from, to, actor = SYSTEM } = {}) {
    if (off()) return off();
    const start = when(from) || usageMonth(now()).startsAt; const end = when(to) || now();
    const mapped = await db('PartnerCostService').where({ status: 'active' }).whereNotNull('meterId');
    const out = { created: 0, skippedNoRate: 0, pendingLateReview: 0 };
    if (!mapped.length) return { status: 200, ...out };
    const byMeter = new Map(mapped.map(s => [s.meterId, s]));
    const rateCache = new Map();
    const rateFor = async (serviceId, at) => {
      const k = `${serviceId}:${monthLabel(at)}:${new Date(at).toISOString().slice(0, 13)}`;
      if (!rateCache.has(k)) rateCache.set(k, await rateAt(serviceId, at));
      return rateCache.get(k);
    };
    const allocs = await db('PartnerUsageAllocation as a').join('PartnerUsageEvent as e', 'e.id', 'a.eventId').leftJoin('PartnerUsageEvent as o', 'o.id', 'e.correctsEventId').leftJoin('PartnerUsagePack as pk', function j() { this.on('pk.id', '=', 'a.fundingId').andOn('a.funding', '=', db.raw("'pack'")); })
      .whereIn('e.meterId', [...byMeter.keys()]).where('e.occurredAt', '>=', start).where('e.occurredAt', '<', end)
      .whereNotExists(db('PartnerCostEvent as c').whereRaw('c."dedupeKey" = \'est:\' || a.id'))
      // A correction is costed with the units per use of the event it corrects (it has none of its own).
      .select('a.id', 'a.funding', 'a.quantity as allocQty', 'a.billingAccountId', 'e.id as eventId', 'e.meterId', db.raw('COALESCE(o.quantity, e.quantity) AS quantity'), db.raw('COALESCE(o."providerUnits", e."providerUnits") AS "providerUnits"'), 'e.occurredAt', 'e.status', 'pk.source as packSource');
    const nonBillable = await db('PartnerUsageEvent as e').whereIn('e.meterId', [...byMeter.keys()]).where('e.status', 'non_billable').where('e.occurredAt', '>=', start).where('e.occurredAt', '<', end)
      .whereNotExists(db('PartnerCostEvent as c').whereRaw('c."dedupeKey" = \'est:e:\' || e.id')).select('e.id as eventId', 'e.billingAccountId', 'e.meterId', 'e.quantity', 'e.providerUnits', 'e.occurredAt', 'e.status');
    out.pendingLateReview = n((await db('PartnerUsageLateReview as r').join('PartnerUsageEvent as e', 'e.id', 'r.eventId').where('r.status', 'pending').whereIn('e.meterId', [...byMeter.keys()]).count({ c: '*' }).first())?.c);
    const rows = [];
    for (const x of [...allocs.map(a => ({ ...a, key: `est:${a.id}`, allocationId: a.id })), ...nonBillable.map(e => ({ ...e, allocQty: e.quantity, key: `est:e:${e.eventId}`, allocationId: null, funding: null }))]) {
      const s = byMeter.get(x.meterId);
      const rate = await rateFor(s.id, x.occurredAt);
      if (!rate) { out.skippedNoRate += 1; continue; }
      // Provider units per unit of usage (SMS: segments per message); a correction (negative allocation) gives cost back.
      const perUnit = x.providerUnits != null && Number(x.quantity) !== 0 ? Number(x.providerUnits) / Number(x.quantity) : 1;
      const qty = Math.round(Number(x.allocQty) * perUnit * 1000) / 1000;
      rows.push({ id: uid('pce'), dedupeKey: x.key, kind: 'estimate', serviceId: s.id, rateVersionId: rate.id, usageEventId: x.eventId, allocationId: x.allocationId, billingAccountId: x.billingAccountId, meterId: x.meterId,
        category: costCategory({ funding: x.funding, packSource: x.packSource, eventStatus: x.status }), quantity: qty, unitCost: rate.unitCost, amount: costOf(qty, rate.unitCost), currency: rate.currency, tariffVerified: rate.tariffVerified === true, occurredAt: x.occurredAt, createdBy: actor });
    }
    for (let i = 0; i < rows.length; i += 500) {
      const ins = await db('PartnerCostEvent').insert(rows.slice(i, i + 500)).onConflict('dedupeKey').ignore().returning('id');
      out.created += ins.length;
    }
    return { status: 200, isTestData: true, ...out };
  }

  // ── Provider statements (TEST fixtures only) ──────────────────────────────
  /**
   * Record a provider statement entered by staff as a TEST fixture: references, quantities and amounts only. Lines name
   * the service by key and (optionally) the FitFlex source id they bill for. Raw payloads are refused.
   */
  async function recordStatement({ providerId, reference, periodStart, periodEnd, currency = 'TZS', lines, actor }) {
    if (off()) return off();
    if (!validReference(reference)) return fail('invalid_field', 400, { field: 'reference' });
    const ps = when(periodStart); const pe = when(periodEnd);
    if (!ps || !pe || pe <= ps) return fail('invalid_field', 400, { field: 'periodEnd' });
    if (!Array.isArray(lines) || lines.length > 5000) return fail('invalid_field', 400, { field: 'lines' });
    const allowed = new Set(['serviceKey', 'providerReference', 'sourceRef', 'quantity', 'amount', 'occurredAt']);
    for (const [i, l] of lines.entries()) {
      if (!l || typeof l !== 'object' || Object.keys(l).some(k => !allowed.has(k))) return fail('raw_payload_refused', 400, { line: i, hint: 'Only serviceKey, providerReference, sourceRef, quantity, amount and occurredAt are kept.' });
      if (l.providerReference != null && !validReference(l.providerReference)) return fail('invalid_field', 400, { line: i, field: 'providerReference' });
      if (l.sourceRef != null && !validReference(l.sourceRef)) return fail('invalid_field', 400, { line: i, field: 'sourceRef' });
      if (!(Number(l.quantity) >= 0) || !Number.isFinite(Number(l.amount)) || Number(l.amount) < 0) return fail('invalid_field', 400, { line: i, field: 'amount' });
    }
    return run(async (trx) => {
      const p = await trx('PartnerCostProvider').where({ id: String(providerId || '') }).first();
      if (!p) refuse('provider_not_found', 404);
      if (await trx('PartnerCostStatement').where({ providerId: p.id, reference }).first('id')) refuse('statement_exists', 409);
      const svc = new Map((await trx('PartnerCostService').where({ providerId: p.id })).map(s => [s.key, s]));
      for (const [i, l] of lines.entries()) if (!svc.has(l.serviceKey)) refuse('service_not_found', 404, { line: i, serviceKey: l.serviceKey });
      const total = lines.reduce((s, l) => s + Number(l.amount), 0);
      const [st] = await trx('PartnerCostStatement').insert({ id: uid('pcst'), providerId: p.id, reference, periodStart: ps, periodEnd: pe, currency, totalCost: money(total), lineCount: lines.length, recordedBy: actor }).returning('*');
      const rows = lines.map((l, i) => ({ id: uid('pcsl'), statementId: st.id, position: i + 1, serviceId: svc.get(l.serviceKey).id, providerReference: l.providerReference ?? null, sourceRef: l.sourceRef ?? null, quantity: Number(l.quantity), amount: money(l.amount), occurredAt: when(l.occurredAt) || null }));
      for (let i = 0; i < rows.length; i += 500) await trx('PartnerCostStatementLine').insert(rows.slice(i, i + 500));
      await audit(trx, { actor, action: 'partner_cost_statement_recorded', target: st.id, after: { providerId: p.id, reference, lineCount: lines.length, totalCost: money(total) } });
      return { status: 201, statement: { id: st.id, reference, lineCount: lines.length, totalCost: money(total), currency, isTest: true } };
    });
  }
  async function statements(f = {}) {
    if (off()) return off();
    let q = db('PartnerCostStatement');
    if (f.providerId) q = q.where({ providerId: f.providerId });
    const rows = await q.orderBy('recordedAt', 'desc').limit(pageSize(f.limit));
    return { status: 200, isTestData: true, rows: rows.map(s => ({ id: s.id, providerId: s.providerId, reference: s.reference, periodStart: iso(s.periodStart), periodEnd: iso(s.periodEnd), currency: s.currency, totalCost: money(s.totalCost), lineCount: s.lineCount, source: s.source, recordedBy: s.recordedBy, recordedAt: iso(s.recordedAt), isTest: true })) };
  }

  // ── Provider cost reconciliation ──────────────────────────────────────────
  /**
   * Compare one statement with the operational events, the usage ledger and the estimates. Every statement line becomes an
   * ACTUAL cost event (what the provider charged is an expense, even when it is wrong); every difference is an item that
   * only a two-person request resolves. Idempotent: running it again adds nothing.
   */
  async function reconcileStatement({ statementId, toleranceBps = DEFAULT_COST_TOLERANCE_BPS, actor }) {
    if (off()) return off();
    return run(async (trx) => {
      const st = await trx('PartnerCostStatement').where({ id: String(statementId || '') }).first();
      if (!st) refuse('not_found', 404);
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`partner_cost_statement:${st.id}`]);
      const lines = await trx('PartnerCostStatementLine').where({ statementId: st.id }).orderBy('position');
      const svcs = new Map((await trx('PartnerCostService').where({ providerId: st.providerId })).map(s => [s.id, s]));
      const found = Object.fromEntries(RECONCILIATION_KINDS.map(k => [k, 0]));
      const rec = uid('pcrn');
      const items = [];
      const item = (kind, x) => { found[kind] += 1; items.push({ id: uid('pcri'), reconciliationId: rec, kind, dedupeKey: `${kind}:${x.key}`, serviceId: x.serviceId ?? null, costEventId: x.costEventId ?? null, statementLineId: x.lineId ?? null, usageEventId: x.usageEventId ?? null, expected: x.expected ?? null, actual: x.actual ?? null, detail: json(x.detail ?? {}) }); };
      const matched = new Set();
      const seen = new Map();
      for (const l of lines) {
        const s = svcs.get(l.serviceId);
        let e = null;
        if (l.sourceRef) {
          let q = trx('PartnerUsageEvent').where({ sourceEventId: l.sourceRef }).whereNull('correctsEventId');
          if (s.meterId) q = q.where({ meterId: s.meterId });
          e = await q.first();
        }
        const ests = e ? await trx('PartnerCostEvent').where({ usageEventId: e.id, serviceId: s.id, kind: 'estimate' }) : [];
        const estimate = ests.reduce((sum, x) => sum + Number(x.amount), 0);
        const category = ests[0]?.category ?? (e?.status === 'non_billable' ? 'non_billable' : 'unallocated');
        const actualId = uid('pce');
        const ins = await trx('PartnerCostEvent').insert({ id: actualId, dedupeKey: `act:${l.id}`, kind: 'actual', serviceId: s.id, usageEventId: e?.id ?? null, billingAccountId: e?.billingAccountId ?? null, meterId: e?.meterId ?? s.meterId ?? null,
          category, quantity: l.quantity, unitCost: Number(l.quantity) > 0 ? money(Number(l.amount) / Number(l.quantity)) : null, amount: l.amount, currency: st.currency, tariffVerified: true, statementLineId: l.id, occurredAt: l.occurredAt || e?.occurredAt || st.periodStart, createdBy: actor })
          .onConflict('dedupeKey').ignore().returning('id');
        const costEventId = ins[0]?.id ?? (await trx('PartnerCostEvent').where({ dedupeKey: `act:${l.id}` }).first('id')).id;
        const base = { lineId: l.id, serviceId: s.id, costEventId, usageEventId: e?.id ?? null, actual: l.amount };
        if (!l.sourceRef) { item('unexpected_charge', { ...base, key: l.id, detail: { providerReference: l.providerReference } }); continue; }
        // The same source billed twice (in this statement or an earlier one).
        const dupKey = `${s.id}:${l.sourceRef}`;
        const earlier = seen.get(dupKey) || await trx('PartnerCostStatementLine').where({ serviceId: s.id, sourceRef: l.sourceRef }).whereNot({ id: l.id }).where(b => b.whereNot({ statementId: st.id }).orWhere('position', '<', l.position)).first('id');
        if (earlier) { item('duplicate_charge', { ...base, key: l.id, detail: { earlierLineId: earlier.id ?? earlier } }); continue; }
        seen.set(dupKey, l.id);
        if (!e) { item('missing_source_event', { ...base, key: l.id, detail: { sourceRef: l.sourceRef } }); continue; }
        matched.add(e.id);
        const expectedUnits = e.providerUnits != null ? Number(e.providerUnits) : Number(e.quantity);
        if (Math.abs(expectedUnits - Number(l.quantity)) > 0.0005) item('quantity_mismatch', { ...base, key: l.id, expected: expectedUnits, actual: Number(l.quantity), detail: { basis: e.providerUnitsBasis ?? null } });
        if (e.status === 'non_billable' && Number(l.amount) > 0) item('failed_but_billed', { ...base, key: l.id, detail: { reason: e.nonBillableReason ?? null } });
        if (e.deliveryStatus === 'undelivered') item('accepted_undelivered', { ...base, key: l.id });
        if (ests.length && ests.some(x => !x.tariffVerified)) item('unverified_tariff', { ...base, key: l.id, expected: estimate });
        if (ests.length && Math.abs(Number(l.amount) - estimate) * 10_000 > Math.abs(estimate) * toleranceBps) item('cost_difference', { ...base, key: l.id, expected: estimate });
      }
      // Estimates in the statement period for this provider's services that no line paid for.
      const unpaid = await trx('PartnerCostEvent').where({ kind: 'estimate' }).whereIn('serviceId', [...svcs.keys()]).where('occurredAt', '>=', st.periodStart).where('occurredAt', '<', st.periodEnd)
        .where('amount', '>', 0).select('id', 'usageEventId', 'serviceId', 'amount');
      const perEvent = new Map();
      for (const x of unpaid) if (x.usageEventId && !matched.has(x.usageEventId)) { const p = perEvent.get(x.usageEventId) || { ...x, amount: 0 }; p.amount += Number(x.amount); perEvent.set(x.usageEventId, p); }
      for (const p of perEvent.values()) {
        if (await trx('PartnerCostStatementLine as l').join('PartnerUsageEvent as e', 'e.sourceEventId', 'l.sourceRef').where('e.id', p.usageEventId).where('l.serviceId', p.serviceId).first('l.id')) continue; // paid on another statement
        item('missing_provider_cost', { key: `${st.id}:${p.usageEventId}`, serviceId: p.serviceId, costEventId: p.id, usageEventId: p.usageEventId, expected: money(p.amount) });
      }
      await trx('PartnerCostReconciliation').insert({ id: rec, providerId: st.providerId, statementId: st.id, periodStart: st.periodStart, periodEnd: st.periodEnd, summary: json({ lines: lines.length, found }), runBy: actor });
      let opened = 0;
      for (let i = 0; i < items.length; i += 500) opened += (await trx('PartnerCostReconciliationItem').insert(items.slice(i, i + 500)).onConflict('dedupeKey').ignore().returning('id')).length;
      await audit(trx, { actor, action: 'partner_cost_reconciliation_run', target: rec, after: { statementId: st.id, found, opened } });
      return { status: 200, isTestData: true, reconciliationId: rec, lines: lines.length, found, opened };
    });
  }
  async function reconciliationItems(f = {}) {
    if (off()) return off();
    let q = db('PartnerCostReconciliationItem');
    if (f.status !== 'all') q = q.where({ status: f.status || 'open' });
    if (f.kind) q = q.where({ kind: f.kind });
    const rows = await q.orderBy('createdAt', 'desc').limit(pageSize(f.limit));
    const open = await db('PartnerCostReconciliationItem').where({ status: 'open' }).select('kind').count({ c: '*' }).groupBy('kind');
    return { status: 200, isTestData: true, rows: rows.map(i => ({ id: i.id, kind: i.kind, serviceId: i.serviceId, costEventId: i.costEventId, statementLineId: i.statementLineId, usageEventId: i.usageEventId, expected: money(i.expected), actual: money(i.actual), detail: i.detail, status: i.status, resolution: i.resolution ?? null, requestId: i.requestId ?? null, resolvedBy: i.resolvedBy ?? null, resolvedAt: iso(i.resolvedAt), createdAt: iso(i.createdAt), isTest: true })),
      openByKind: Object.fromEntries(open.map(o => [o.kind, n(o.c)])), kinds: RECONCILIATION_KINDS };
  }
  async function costLedger(f = {}) {
    if (off()) return off();
    let q = db('PartnerCostEvent');
    for (const k of ['serviceId', 'billingAccountId', 'kind', 'category', 'usageEventId']) if (f[k]) q = q.where({ [k]: f[k] });
    const rows = await q.orderBy('createdAt', 'desc').limit(pageSize(f.limit));
    return { status: 200, isTestData: true, rows: rows.map(c => ({ id: c.id, kind: c.kind, serviceId: c.serviceId, rateVersionId: c.rateVersionId ?? null, usageEventId: c.usageEventId ?? null, billingAccountId: c.billingAccountId ?? null, category: c.category, quantity: Number(c.quantity), unitCost: money(c.unitCost), amount: money(c.amount), currency: c.currency, tariffVerified: c.tariffVerified, statementLineId: c.statementLineId ?? null, correctsId: c.correctsId ?? null, occurredAt: iso(c.occurredAt), createdAt: iso(c.createdAt), isTest: true })) };
  }

  // ── Margin ────────────────────────────────────────────────────────────────
  /**
   * Margin for one EAT month (M4). Invoiced, collected and recognised are kept apart; estimates are never shown as an
   * expense. Filters: billingAccountId, partnerType. Only TZS amounts are added up (others are counted and listed).
   */
  async function margin({ month, billingAccountId = null, partnerType = null, subjectType = null, subjectId = null } = {}) {
    if (off()) return off();
    // A partner picked in the portal (BL-49): look the account up; never create one for a report.
    if (!billingAccountId && subjectType && subjectId) {
      const acc = await db('PartnerBillingAccount').where({ subjectType: String(subjectType), subjectId: String(subjectId) }).first('id');
      if (!acc) return { status: 200, isTestData: true, month: month || monthLabel(now()), noBillingAccount: true, revenue: [], costs: [], result: [], costByCategory: {}, unconvertedCosts: { count: 0, currencies: [] }, notes: ['This partner has no billing account yet: nothing to report.'] };
      billingAccountId = acc.id;
    }
    const label = month || monthLabel(now());
    if (!/^\d{4}-\d{2}$/.test(label)) return fail('invalid_field', 400, { field: 'month' });
    const { startsAt, endsAt } = usageMonth(new Date(`${label}-15T00:00:00Z`));
    const accounts = q => {
      if (billingAccountId) return q.where(`${q._alias}.billingAccountId`, billingAccountId);
      if (partnerType) return q.whereIn(`${q._alias}.billingAccountId`, db('PartnerBillingAccount').where({ subjectType: SUBJECT_TYPE_OF_PARTNER_TYPE[partnerType] ?? '-' }).select('id'));
      return q;
    };
    const scoped = (table, alias) => { const q = db(`${table} as ${alias}`); q._alias = alias; return accounts(q); };
    if (partnerType && !SUBJECT_TYPE_OF_PARTNER_TYPE[partnerType]) return fail('invalid_field', 400, { field: 'partnerType' });

    const lines = await scoped('PartnerInvoice', 'i').join('PartnerInvoiceLine as il', 'il.invoiceId', 'i.id').join('PartnerCharge as c', 'c.id', 'il.chargeId')
      .leftJoin('PartnerUsagePack as pk', 'pk.chargeId', 'c.id').whereIn('i.status', ['issued', 'partially_paid', 'paid']).where('i.issuedAt', '>=', startsAt).where('i.issuedAt', '<', endsAt)
      .select('c.sourceType', 'il.netTzs', 'pk.id as packId');
    const invoiced = { subscription: 0, addOn: 0, packSales: 0, usage: 0, other: 0 };
    for (const l of lines) {
      const v = n(l.netTzs);
      if (SUBSCRIPTION_SOURCES.includes(l.sourceType)) invoiced.subscription += v;
      else if (l.packId) invoiced.packSales += v;
      else if (ADDON_SOURCES.includes(l.sourceType)) invoiced.addOn += v;
      else if (l.sourceType === 'usage') invoiced.usage += v;
      else invoiced.other += v;
    }
    const notes = await scoped('PartnerCreditNote', 'cn').where('cn.issuedAt', '>=', startsAt).where('cn.issuedAt', '<', endsAt).leftJoin('PartnerUsageCorrectionCredit as uc', 'uc.creditNoteId', 'cn.id').select('cn.netTzs', 'uc.id as usageCredit');
    const creditNotesNet = notes.reduce((s, x) => s + n(x.netTzs), 0);
    const usageCreditNotesNet = notes.filter(x => x.usageCredit).reduce((s, x) => s + n(x.netTzs), 0);
    const rated = await scoped('PartnerUsageRating', 'r').join('PartnerUsageAllocation as a', 'a.id', 'r.allocationId').where('a.funding', 'overage').whereNot('r.status', 'void').where('r.ratedAt', '>=', startsAt).where('r.ratedAt', '<', endsAt).select('r.amountTzs', 'r.discountPercent');
    const overageRatedNet = rated.reduce((s, r) => s + n(r.amountTzs) - Math.round((n(r.amountTzs) * Number(r.discountPercent || 0)) / 100), 0);
    const collections = n((await scoped('PartnerPaymentAllocation', 'pa').where('pa.target', 'invoice').where('pa.createdAt', '>=', startsAt).where('pa.createdAt', '<', endsAt).sum({ s: 'pa.amountTzs' }).first())?.s);

    const costs = await scoped('PartnerCostEvent', 'ce').where('ce.occurredAt', '>=', startsAt).where('ce.occurredAt', '<', endsAt).select('ce.kind', 'ce.category', 'ce.amount', 'ce.currency', 'ce.usageEventId', 'ce.serviceId');
    const otherCurrency = costs.filter(c => c.currency !== 'TZS');
    const tzs = costs.filter(c => c.currency === 'TZS');
    const actualFor = new Set(tzs.filter(c => c.kind === 'actual' && c.usageEventId).map(c => `${c.serviceId}:${c.usageEventId}`));
    const byCategory = Object.fromEntries(COST_CATEGORIES.map(k => [k, { estimated: 0, actual: 0, best: 0 }]));
    for (const c of tzs) {
      const b = byCategory[c.category]; const v = Number(c.amount);
      if (c.kind === 'estimate') { b.estimated += v; if (!actualFor.has(`${c.serviceId}:${c.usageEventId}`)) b.best += v; } else { b.actual += v; b.best += v; }
    }
    const sum = k => Object.values(byCategory).reduce((s, b) => s + b[k], 0);
    const r4 = x => Math.round(x * 10000) / 10000;
    const invoicedNet = invoiced.subscription + invoiced.addOn + invoiced.packSales + invoiced.usage + invoiced.other - creditNotesNet;
    const costBest = sum('best');
    const { grossContributionTzs, contributionMarginPercent } = contribution({ invoicedNetTzs: invoicedNet, costTzs: costBest });
    const row = (key, value, extra = {}) => ({ key, value: typeof value === 'number' ? r4(value) : value, definition: MARGIN_DEFINITIONS[key] ?? null, ...extra });
    return {
      status: 200, isTestData: true, month: label, startsAt: iso(startsAt), endsAt: iso(endsAt), filters: { billingAccountId, partnerType },
      revenue: [
        row('subscriptionInvoicedNet', invoiced.subscription), row('addOnInvoicedNet', invoiced.addOn), row('packSalesInvoicedNet', invoiced.packSales),
        row('overageRatedNet', overageRatedNet), row('usageInvoicedNet', invoiced.usage - usageCreditNotesNet), row('collectionsVerified', collections),
        row('revenueRecognised', null, { status: 'not_computed' }),
        { key: 'otherInvoicedNet', value: invoiced.other, definition: 'One-time and adjustment charges on issued invoices.' },
        { key: 'creditNotesNet', value: creditNotesNet, definition: 'Net of credit notes issued in the month (all kinds), deducted from invoiced net.' },
      ],
      costs: [
        row('estimatedProviderCost', sum('estimated'), { basis: 'estimate' }), row('actualProviderCost', sum('actual'), { basis: 'actual' }),
        row('includedAllowanceCost', byCategory.included.best, { basis: 'actual_where_reconciled' }), row('complimentaryCost', byCategory.complimentary.best, { basis: 'actual_where_reconciled' }),
        row('nonBillableCost', byCategory.non_billable.best + byCategory.platform.best, { basis: 'actual_where_reconciled' }),
      ],
      costByCategory: Object.fromEntries(Object.entries(byCategory).map(([k, b]) => [k, { estimated: r4(b.estimated), actual: r4(b.actual), best: r4(b.best) }])),
      result: [row('grossContribution', grossContributionTzs, { costBasis: sum('actual') > 0 && sum('actual') === costBest ? 'actual' : 'mixed_or_estimated' }), row('contributionMarginPercent', contributionMarginPercent)],
      unconvertedCosts: { count: otherCurrency.length, currencies: [...new Set(otherCurrency.map(c => c.currency))] },
      notes: ['Pack consumption is not revenue; the pack is counted when its sale is invoiced.', 'Invoiced is not collected and not recognised revenue.', 'An estimate is not an expense; "best" uses the actual cost where a statement was reconciled.'],
    };
  }

  /** Read-only: no record is written and nobody is obliged (owner instruction 3 §4). */
  function simulate(input) {
    if (off()) return off();
    const out = simulatePure(input || {});
    if (out.error) return { status: 400, ...out };
    return { status: 200, isTestData: true, ...out };
  }

  async function overview() {
    if (off()) return off();
    const count = async (t, w = {}) => n((await db(t).where(w).count({ c: '*' }).first())?.c);
    return {
      status: 200, isTestData: true,
      counts: {
        providers: await count('PartnerCostProvider'), services: await count('PartnerCostService'), approvedRates: await count('PartnerCostRateVersion', { status: 'approved' }), draftRates: await count('PartnerCostRateVersion', { status: 'draft' }),
        unverifiedApprovedRates: await count('PartnerCostRateVersion', { status: 'approved', tariffVerified: false }), costEvents: await count('PartnerCostEvent'), statements: await count('PartnerCostStatement'),
        openItems: await count('PartnerCostReconciliationItem', { status: 'open' }),
        pendingRequests: n((await db('PartnerFinancialRequest').whereIn('kind', KINDS).where({ status: 'pending' }).count({ c: '*' }).first())?.c),
      },
      switches: { costs: costsOn() },
      notice: 'TEST data. No provider is called and no real tariff is assumed: rates, statements and costs are test fixtures until the owner approves real sources.',
    };
  }
  async function requests(f = {}) {
    if (off()) return off();
    const rows = await db('PartnerFinancialRequest').whereIn('kind', KINDS).modify(q => { if (f.status && f.status !== 'all') q.where({ status: f.status }); }).orderBy('requestedAt', 'desc').limit(pageSize(f.limit));
    return { status: 200, isTestData: true, rows: rows.map(billing.shapes.requestShape) };
  }
  async function auditHistory(f = {}) {
    if (off()) return off();
    const rows = await db('AuditLog').where('action', 'like', 'partner_cost_%').orderBy('at', 'desc').limit(pageSize(f.limit));
    return { status: 200, isTestData: true, rows: rows.map(a => ({ id: a.id, at: iso(a.at), actor: a.actor, action: a.action, target: a.target, after: a.after ?? null, reason: a.reason ?? null })) };
  }

  return {
    overview, providers, createProvider, services, createService, rates, draftRate, rateAt, estimateCosts, recordStatement, statements, reconcileStatement,
    reconciliationItems, costLedger, margin, simulate, requests, auditHistory,
    internals: { HANDLERS, offBilling, accountViews },
  };
}
