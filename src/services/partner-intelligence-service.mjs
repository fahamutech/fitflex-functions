// Partner monetisation · P5b Commercial Intelligence (owner instruction P5b 3 of 4). Extends the Commercial Management
// Centre (read-only analysis; nothing here changes a plan, price, allowance, charge or entitlement).
//
// Datasets: the TEST usage ledger ("ledger") or one observation run ("run:<id>"; synthetic or masked non-production).
// Every answer carries its definitions, provenance (dataset, period, sample size), missing-data flags and assumptions.
// Measured values are kept apart from unavailable ones: a meter with no reliable source is "unavailable", never estimated.
// No production data, no fabricated figures, no prices: every price in a simulation is an input and creates no obligation.
import { partnerObservationOn } from '../shared/feature-flags.mjs';
import { PARTNER_TYPE_OF_SUBJECT_TYPE } from '../shared/partner-plans.mjs';
import { simulate as simulatePure } from '../shared/partner-costs.mjs';
import { OBSERVATION_SOURCES } from './partner-observation-service.mjs';

const DAY = 86_400_000;
const TIERS = ['basic', 'growth', 'pro'];
const PARTNER_TYPES = ['gym', 'trainer', 'vendor'];

/** Nearest-rank percentile of sorted numbers (p in 0..100). */
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.min(i, sorted.length - 1)];
}
/** Distribution statistics of per-account totals. `zeros` = accounts in scope with no usage (null when not measurable). */
export function distribution(values, { zeros = null } = {}) {
  const v = values.filter(x => x > 0).sort((a, b) => a - b);
  const all = zeros == null ? v : [...Array(zeros).fill(0), ...v];
  const total = v.reduce((s, x) => s + x, 0);
  const top = Math.max(1, Math.ceil(v.length * 0.1));
  const topShare = v.length ? v.slice(-top).reduce((s, x) => s + x, 0) / total : null;
  const r2 = x => (x == null ? null : Math.round(x * 100) / 100);
  return {
    accountsWithUsage: v.length, accountsInScope: zeros == null ? null : all.length, zeroUsageShare: zeros == null || !all.length ? null : r2(zeros / all.length),
    total, average: v.length ? r2(total / v.length) : null, median: percentile(v, 50), p75: percentile(v, 75), p90: percentile(v, 90), p95: percentile(v, 95), max: v.length ? v[v.length - 1] : null,
    top10PercentShare: r2(topShare),
    note: 'Average, median and percentiles are over accounts WITH usage; zero-usage accounts are counted separately.',
  };
}

export function createPartnerIntelligenceService({ db, billing, usageCosts = null, intelligenceOn = partnerObservationOn, now: clock = null }) {
  const now = () => (clock ? clock() : new Date());
  const { audit, fail, uid, iso, n, str } = billing.internals;
  const off = () => ({ error: 'feature_disabled', status: 404 });

  const DEFINITIONS = {
    total: 'Sum of quantities in the window (corrections included as negative entries in the ledger dataset).',
    accountsWithUsage: 'Accounts with a total above zero in the window.',
    accountsInScope: 'Billing accounts of the selected partner types (ledger dataset only; an observation run cannot see accounts with no activity).',
    zeroUsageShare: 'Share of accounts in scope with no usage. Null when not measurable.',
    median: 'Nearest-rank 50th percentile of per-account totals, over accounts with usage.',
    p75: 'Nearest-rank 75th percentile.', p90: 'Nearest-rank 90th percentile.', p95: 'Nearest-rank 95th percentile.',
    top10PercentShare: 'Share of the total used by the top 10 % of accounts with usage (concentration).',
    unavailable: 'No reliable source exists for this meter: nothing is measured or estimated.',
  };

  /** Resolve the window and dataset. Max 92 days. */
  function scope(f = {}) {
    const to = f.to ? new Date(f.to) : now();
    const from = f.from ? new Date(f.from) : new Date(to.getTime() - 30 * DAY);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from || to - from > 92 * DAY) return { error: 'invalid_filter', status: 400, field: 'from/to', maxDays: 92 };
    const types = f.partnerType ? String(f.partnerType).split(',').filter(t => PARTNER_TYPES.includes(t)) : PARTNER_TYPES;
    if (!types.length) return { error: 'invalid_filter', status: 400, field: 'partnerType' };
    const dataset = String(f.dataset || 'ledger');
    if (dataset !== 'ledger' && !/^run:[A-Za-z0-9_]{1,60}$/.test(dataset)) return { error: 'invalid_filter', status: 400, field: 'dataset' };
    return { from, to, types, dataset, meterKey: f.meterKey ? String(f.meterKey) : null };
  }
  const subjectTypesOf = types => Object.entries(PARTNER_TYPE_OF_SUBJECT_TYPE).filter(([, t]) => types.includes(t)).map(([s]) => s);

  /** Per-account totals per meter for a scope: Map(meterKey → Map(account → total)). */
  async function totals(s) {
    const out = new Map();
    if (s.dataset === 'ledger') {
      const rows = await db('PartnerUsageEvent as e').join('PartnerUsageMeter as m', 'm.id', 'e.meterId').join('PartnerBillingAccount as a', 'a.id', 'e.billingAccountId')
        .whereIn('a.subjectType', subjectTypesOf(s.types)).whereIn('e.status', ['verified']).where('e.occurredAt', '>=', s.from).where('e.occurredAt', '<', s.to)
        .modify(q => { if (s.meterKey) q.where('m.key', s.meterKey); })
        .groupBy('m.key', 'e.billingAccountId', 'a.subjectType').select('m.key as meterKey', 'e.billingAccountId as account', 'a.subjectType').sum({ q: 'e.quantity' });
      for (const r of rows) { if (!out.has(r.meterKey)) out.set(r.meterKey, new Map()); out.get(r.meterKey).set(r.account, { total: Number(r.q), partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[r.subjectType] }); }
    } else {
      const runId = s.dataset.slice(4);
      const rows = await db('PartnerObservationRecord').where({ runId }).whereIn('partnerType', s.types).where('day', '>=', s.from.toISOString().slice(0, 10)).where('day', '<', s.to.toISOString().slice(0, 10))
        .whereNot('outcome', 'failed').modify(q => { if (s.meterKey) q.where('meterKey', s.meterKey); })
        .groupBy('meterKey', 'pseudoAccount', 'partnerType', 'sizeBand').select('meterKey', 'pseudoAccount as account', 'partnerType', 'sizeBand').sum({ q: 'quantity' });
      for (const r of rows) { if (!out.has(r.meterKey)) out.set(r.meterKey, new Map()); out.get(r.meterKey).set(r.account, { total: Number(r.q), partnerType: r.partnerType, sizeBand: r.sizeBand }); }
    }
    return out;
  }
  async function provenance(s) {
    if (s.dataset === 'ledger') return { dataset: 'ledger', label: 'TEST usage ledger (synthetic or test records only)', isTestData: true, productionData: false };
    const r = await db('PartnerObservationRun').where({ id: s.dataset.slice(4) }).first();
    if (!r) return null;
    return { dataset: s.dataset, label: `Observation run "${r.name}" in ${r.environment} (non-production)`, isTestData: true, productionData: false, environment: r.environment, sampling: r.samplingBps < 10000 ? `${r.samplingBps / 100} % of accounts` : 'all accounts', cohortSize: r.accountIds?.length ?? null, status: r.status };
  }
  /** Meters with their measurability. */
  async function meterStates() {
    const meters = await db('PartnerUsageMeter as m').leftJoin('PartnerUsageMeterVersion as v', function on() { this.on('v.meterId', 'm.id').andOnVal('v.status', 'approved'); })
      .select('m.key', 'm.name', 'm.unit', 'v.implementationStatus').orderBy('m.key');
    const by = new Map();
    for (const m of meters) { const cur = by.get(m.key); if (!cur || m.implementationStatus === 'implemented') by.set(m.key, m); }
    return [...by.values()].map(m => ({ key: m.key, name: m.name, unit: m.unit, implementationStatus: m.implementationStatus ?? 'draft', observable: OBSERVATION_SOURCES.includes(m.key) }));
  }

  // ── 1. Usage metrics ──────────────────────────────────────────────────────
  async function metrics(f = {}) {
    if (!intelligenceOn()) return off();
    const s = scope(f); if (s.error) return s;
    const prov = await provenance(s); if (!prov) return fail('not_found', 404, { field: 'dataset' });
    const all = await totals(s);
    const accountsInScope = s.dataset === 'ledger' ? n((await db('PartnerBillingAccount').whereIn('subjectType', subjectTypesOf(s.types)).count({ c: '*' }).first()).c) : null;
    const states = await meterStates();
    const keys = new Set([...states.map(m => m.key), ...all.keys()]);
    const rows = [...keys].filter(k => !s.meterKey || k === s.meterKey).sort().map((key) => {
      const st = states.find(m => m.key === key) || { key, implementationStatus: 'implemented', observable: OBSERVATION_SOURCES.includes(key) };
      const measurable = st.implementationStatus === 'implemented' && (s.dataset === 'ledger' || st.observable);
      if (!measurable) return { meterKey: key, state: 'unavailable', reason: st.implementationStatus === 'implemented' ? 'not_observed_by_this_run' : `no_reliable_source:${st.implementationStatus}`, values: null };
      const m = all.get(key) || new Map();
      const values = [...m.values()].map(x => x.total);
      const zeros = accountsInScope == null ? null : Math.max(0, accountsInScope - values.filter(v => v > 0).length);
      return { meterKey: key, state: 'measured', values: distribution(values, { zeros }), missing: accountsInScope == null ? ['zero_usage_accounts_not_visible'] : [] };
    });
    return { status: 200, isTestData: true, provenance: prov, period: { from: iso(s.from), to: iso(s.to) }, partnerTypes: s.types, sampleSize: { accountsInScope }, rows, definitions: DEFINITIONS,
      assumptions: ['Totals are per account over the whole window.', 'Failed deliveries are excluded from observation totals; non-billable ledger events are excluded.'] };
  }

  // ── 2. Segmentation (no sensitive attributes, nothing changes) ─────────────
  async function segments(f = {}) {
    if (!intelligenceOn()) return off();
    const s = scope(f); if (s.error) return s;
    if (!s.meterKey) return fail('invalid_filter', 400, { field: 'meterKey' });
    const prov = await provenance(s); if (!prov) return fail('not_found', 404, { field: 'dataset' });
    const m = (await totals(s)).get(s.meterKey) || new Map();
    const values = [...m.values()].map(x => x.total).filter(v => v > 0).sort((a, b) => a - b);
    const p50 = percentile(values, 50); const p90 = percentile(values, 90);
    const band = v => (v <= p50 ? 'low' : v <= p90 ? 'middle' : 'high');
    const groups = new Map();
    for (const x of m.values()) {
      if (x.total <= 0) continue;
      const k = `${x.partnerType}|${band(x.total)}|${x.sizeBand ?? 'n/a'}`;
      const g = groups.get(k) || { partnerType: x.partnerType, usageBand: band(x.total), sizeBand: x.sizeBand ?? null, accounts: 0, total: 0 };
      g.accounts += 1; g.total += x.total; groups.set(k, g);
    }
    const sum = values.reduce((a, b) => a + b, 0);
    return { status: 200, isTestData: true, provenance: prov, period: { from: iso(s.from), to: iso(s.to) }, meterKey: s.meterKey, sampleSize: { accountsWithUsage: values.length },
      bands: { low: `≤ ${p50 ?? '–'} (median)`, middle: `≤ ${p90 ?? '–'} (90th percentile)`, high: `> ${p90 ?? '–'}` },
      rows: [...groups.values()].sort((a, b) => a.partnerType.localeCompare(b.partnerType) || a.usageBand.localeCompare(b.usageBand)).map(g => ({ ...g, shareOfUsage: sum ? Math.round((g.total / sum) * 1000) / 1000 : null })),
      notes: ['Segments use partner type, usage band and a coarse size band only. No sensitive attribute is used.', 'Segments are for analysis; no plan or price changes automatically.'] };
  }

  // ── 3. Allowance simulator (extends the P5a simulator to a distribution) ───
  async function simulateAllowance(f = {}) {
    if (!intelligenceOn()) return off();
    const s = scope(f); if (s.error) return s;
    if (!s.meterKey) return fail('invalid_filter', 400, { field: 'meterKey' });
    const prov = await provenance(s); if (!prov) return fail('not_found', 404, { field: 'dataset' });
    const inputs = { includedAllowance: f.includedAllowance, overageRateTzs: f.overageRateTzs ?? 0, packQuantity: f.packQuantity ?? 0, packPriceTzs: f.packPriceTzs ?? 0, unitCostTzs: f.unitCostTzs ?? 0, providerUnitsPerUse: f.providerUnitsPerUse ?? 1, subscriptionPriceTzs: f.subscriptionPriceTzs ?? 0, discountPercent: f.discountPercent ?? 0 };
    const check = simulatePure({ ...inputs, expectedUses: 0 });
    if (check.error) return { status: 400, ...check };
    const m = (await totals(s)).get(s.meterKey) || new Map();
    let within = 0; let exceeding = 0; let excessUnits = 0; let excessAmount = 0; let cost = 0; let packsNeeded = 0;
    const excesses = [];
    for (const x of m.values()) {
      if (x.total <= 0) continue;
      const r = simulatePure({ ...inputs, expectedUses: x.total });
      const over = r.perPartner.usage.overageUnits;
      if (over > 0) { exceeding += 1; excesses.push(over); } else within += 1;
      excessUnits += over; excessAmount += r.perPartner.revenue.overageNetTzs; cost += r.perPartner.cost.totalTzs;
      if (Number(inputs.packQuantity) > 0) packsNeeded += Math.ceil(over / Number(inputs.packQuantity));
    }
    return { status: 200, isTestData: true, simulationOnly: true, createsObligation: false, provenance: prov, period: { from: iso(s.from), to: iso(s.to) }, meterKey: s.meterKey, inputs,
      result: { accountsWithUsage: within + exceeding, withinAllowance: within, exceedingAllowance: exceeding, exceedingShare: within + exceeding ? Math.round((exceeding / (within + exceeding)) * 1000) / 1000 : null,
        simulatedExcessUnits: excessUnits, simulatedExcessAmountTzs: Math.round(excessAmount * 100) / 100, packsToCoverExcess: Number(inputs.packQuantity) > 0 ? packsNeeded : null,
        estimatedDeliveryCostTzs: Math.round(cost * 100) / 100, excessDistribution: distribution(excesses) },
      notes: ['Simulated excess is not an obligation and is never charged.', 'The Free plan is unchanged: this tests an allowance for analysis only and changes no plan, entitlement or price.', 'Every price and cost here is an input, not a FitFlex price or a provider tariff.'] };
  }

  // ── 4. Draft simulation plans (no prices; never real plans) ───────────────
  const planShape = p => ({ id: p.id, partnerType: p.partnerType, tier: p.tier, name: p.name, allowances: p.allowances, note: p.note ?? null, status: p.status, createdBy: p.createdBy, updatedBy: p.updatedBy ?? null, updatedAt: iso(p.updatedAt), isTestData: true, price: null, priceNote: 'No price: prices are decided by the owner (D-8). A simulation may take a price as an input only.' });
  async function draftPlans() {
    if (!intelligenceOn()) return off();
    return { status: 200, isTestData: true, rows: (await db('PartnerDraftPlan').where({ status: 'draft' }).orderBy(['partnerType', 'tier'])).map(planShape) };
  }
  async function saveDraftPlan({ id = null, partnerType, tier, name, allowances, note, actor }) {
    if (!intelligenceOn()) return off();
    if ('price' in arguments[0] || 'priceTzs' in arguments[0]) return fail('price_not_allowed', 400, { hint: 'Draft simulation plans have no price (D-8).' });
    if (!PARTNER_TYPES.includes(partnerType)) return fail('invalid_field', 400, { field: 'partnerType' });
    if (!TIERS.includes(tier)) return fail('invalid_field', 400, { field: 'tier', allowed: TIERS });
    const label = str(name, 80); if (!label) return fail('invalid_field', 400, { field: 'name' });
    if (!allowances || typeof allowances !== 'object' || Array.isArray(allowances)) return fail('invalid_field', 400, { field: 'allowances' });
    const keys = new Set((await meterStates()).map(m => m.key));
    for (const [k, v] of Object.entries(allowances)) if (!keys.has(k) || !Number.isInteger(v) || v < 0 || v > 10_000_000) return fail('invalid_field', 400, { field: `allowances.${k}` });
    const at = now();
    const isNew = !id;
    if (id) {
      const done = await db('PartnerDraftPlan').where({ id: String(id), status: 'draft' }).update({ partnerType, tier, name: label, allowances, note: str(note, 300), updatedBy: actor, updatedAt: at });
      if (!done) return fail('not_found', 404);
    } else {
      id = uid('pdp');
      await db('PartnerDraftPlan').insert({ id, partnerType, tier, name: label, allowances, note: str(note, 300), createdBy: actor, updatedAt: at });
    }
    await audit(db, { actor, action: 'partner_draft_plan_saved', target: id, after: { partnerType, tier, allowances } });
    return { status: isNew ? 201 : 200, plan: planShape(await db('PartnerDraftPlan').where({ id }).first()) };
  }
  async function archiveDraftPlan({ id, actor }) {
    if (!intelligenceOn()) return off();
    const done = await db('PartnerDraftPlan').where({ id: String(id || ''), status: 'draft' }).update({ status: 'archived', updatedBy: actor, updatedAt: now() });
    if (!done) return fail('not_found', 404);
    await audit(db, { actor, action: 'partner_draft_plan_archived', target: String(id) });
    return { status: 200, archived: true };
  }
  /** How the observed usage of each partner type fits each draft plan. Price is an optional input, never stored. */
  async function simulatePlans(f = {}) {
    if (!intelligenceOn()) return off();
    const s = scope({ ...f, meterKey: null }); if (s.error) return s;
    const prov = await provenance(s); if (!prov) return fail('not_found', 404, { field: 'dataset' });
    const plansRows = await db('PartnerDraftPlan').where({ status: 'draft' }).whereIn('partnerType', s.types).orderBy(['partnerType', 'tier']);
    const all = await totals(s);
    const prices = f.prices && typeof f.prices === 'object' ? f.prices : {};
    const rows = plansRows.map((p) => {
      const accounts = new Map();
      for (const [meterKey, m] of all) for (const [acct, x] of m) if (x.partnerType === p.partnerType) { if (!accounts.has(acct)) accounts.set(acct, {}); accounts.get(acct)[meterKey] = x.total; }
      let fits = 0; const excess = {};
      for (const use of accounts.values()) {
        let ok = true;
        for (const [k, q] of Object.entries(use)) { const cap = p.allowances[k]; if (cap === undefined) continue; if (q > cap) { ok = false; excess[k] = (excess[k] || 0) + (q - cap); } }
        if (ok) fits += 1;
      }
      const price = prices[p.id] != null ? Number(prices[p.id]) : null;
      return { plan: planShape(p), accountsSeen: accounts.size, fitWithinAllowances: fits, exceedSomeAllowance: accounts.size - fits, simulatedExcessUnits: excess,
        priceInputTzs: Number.isFinite(price) ? price : null, simulatedRevenueTzs: Number.isFinite(price) ? price * accounts.size : null };
    });
    return { status: 200, isTestData: true, simulationOnly: true, createsObligation: false, provenance: prov, period: { from: iso(s.from), to: iso(s.to) }, rows,
      notes: ['Draft plans are test records; they never become real plans and change nobody\'s plan.', 'A price, when given, is an input for this simulation only and is not stored.', 'Meters without an allowance in a plan are not limited by it.'] };
  }

  // ── 5. Provider cost validation (P5a registry; no provider calls) ─────────
  async function providerValidation(f = {}) {
    if (!intelligenceOn()) return off();
    const s = scope(f); if (s.error) return s;
    const ev = await db('PartnerUsageEvent as e').join('PartnerUsageMeter as m', 'm.id', 'e.meterId').where('e.occurredAt', '>=', s.from).where('e.occurredAt', '<', s.to).whereIn('m.key', ['comms.sms', 'comms.whatsapp'])
      .groupBy('m.key').select('m.key')
      .select(db.raw(`count(*) FILTER (WHERE e."correctsEventId" IS NULL) AS logical`))
      .select(db.raw(`count(*) FILTER (WHERE e.status = 'verified' AND e."correctsEventId" IS NULL) AS accepted`))
      .select(db.raw(`count(*) FILTER (WHERE e."deliveryStatus" = 'delivered') AS delivered`))
      .select(db.raw(`count(*) FILTER (WHERE e.status = 'non_billable') AS failed`))
      .select(db.raw(`coalesce(sum(e."providerUnits") FILTER (WHERE e.status = 'verified'), 0) AS segments`));
    const hasCost = true; // P5a cost ledger
    const costs = hasCost ? await db('PartnerCostEvent as c').join('PartnerUsageEvent as e', 'e.id', 'c.usageEventId').join('PartnerUsageMeter as m', 'm.id', 'e.meterId')
      .where('e.occurredAt', '>=', s.from).where('e.occurredAt', '<', s.to).whereIn('m.key', ['comms.sms', 'comms.whatsapp']).groupBy('m.key').select('m.key')
      .select(db.raw(`coalesce(sum(c.amount) FILTER (WHERE c.kind = 'estimate'), 0) AS estimated`)).select(db.raw(`coalesce(sum(c.amount) FILTER (WHERE c.kind = 'actual'), 0) AS actual`))
      .select(db.raw(`count(DISTINCT e.id) FILTER (WHERE e.status = 'non_billable' AND c.amount > 0) AS billed_non_billable`)) : [];
    const rates = await db('PartnerCostRateVersion as r').join('PartnerCostService as sv', 'sv.id', 'r.serviceId').leftJoin('PartnerUsageMeter as m', 'm.id', 'sv.meterId')
      .where('r.status', 'approved').select('m.key', 'r.tariffVerified', 'r.basis');
    const rows = ['comms.sms', 'comms.whatsapp'].map((key) => {
      const e = ev.find(x => x.key === key) || {}; const c = costs.find(x => x.key === key) || {};
      const rs = rates.filter(r => r.key === key);
      const verified = rs.length > 0 && rs.every(r => r.tariffVerified);
      return {
        meterKey: key,
        logicalMessages: n(e.logical), billedSegmentsEstimated: key === 'comms.sms' ? n(e.segments) : null, accepted: n(e.accepted), delivered: n(e.delivered), failed: n(e.failed),
        billedButNonBillable: c.billed_non_billable == null ? null : n(c.billed_non_billable), estimatedCostTzs: c.estimated == null ? null : Number(c.estimated), actualCostTzs: c.actual == null ? null : Number(c.actual),
        tariff: rs.length ? (verified ? 'verified' : 'unverified') : 'none',
        verificationStatus: verified ? 'tariff_verified' : 'not_verified',
        billablePublication: 'blocked',
        evidenceNeeded: key === 'comms.sms'
          ? ['Signed Beem tariff (per segment, by network and route)', 'Beem statement for a test period reconciled within tolerance', 'Delivery reports for the same period', 'Segment counting confirmed against Beem for GSM-7 and Unicode texts']
          : ['Meta WhatsApp production connection (BL-46)', 'Signed Meta conversation pricing for Tanzania', 'A reconciled Meta invoice for a test period', 'Conversation-category mapping confirmed'],
      };
    });
    return { status: 200, isTestData: true, period: { from: iso(s.from), to: iso(s.to) }, rows, providerCalls: false,
      notes: ['No Beem or Meta tariff is assumed and no provider is called.', 'Message meters stay non-billable until the evidence listed is recorded and approved.', 'Segments are estimated from the text length (the text is never stored).'] };
  }

  // ── 6. Accounting separation ──────────────────────────────────────────────
  async function accounting(f = {}) {
    if (!intelligenceOn()) return off();
    const s = scope(f); if (s.error) return s;
    const rt = await db('PartnerUsageRating').where('ratedAt', '>=', s.from).where('ratedAt', '<', s.to).select(db.raw(`coalesce(sum("amountTzs") FILTER (WHERE status = 'rated'), 0) AS rated, coalesce(sum("amountTzs") FILTER (WHERE status = 'held'), 0) AS held`)).first();
    const ch = await db('PartnerCharge as c').join('PartnerInvoice as i', 'i.id', 'c.invoiceId').where('c.sourceType', 'usage').whereNotIn('i.status', ['draft', 'void']).where('i.issuedAt', '>=', s.from).where('i.issuedAt', '<', s.to)
      .select(db.raw(`coalesce(sum(c."grossTzs"), 0) AS invoiced, coalesce(sum(c."grossTzs") FILTER (WHERE i.status = 'paid'), 0) AS collected`)).first();
    const cost = await db('PartnerCostEvent').where('occurredAt', '>=', s.from).where('occurredAt', '<', s.to).select(db.raw(`coalesce(sum(amount) FILTER (WHERE kind = 'estimate'), 0) AS est, coalesce(sum(amount) FILTER (WHERE kind = 'actual'), 0) AS act`)).first();
    const val = (v, def) => ({ value: v == null ? null : Number(v), state: v == null ? 'unavailable' : 'measured', definition: def });
    const pending = def => ({ value: null, state: 'pending', definition: def, reason: 'Revenue recognition policy not decided (owner and accountant).' });
    const invoiced = ch?.invoiced == null ? null : Number(ch.invoiced); const best = cost?.act != null && Number(cost.act) > 0 ? Number(cost.act) : (cost?.est == null ? null : Number(cost.est));
    return { status: 200, isTestData: true, period: { from: iso(s.from), to: iso(s.to) },
      rows: {
        simulated: { value: null, state: 'not_recorded', definition: 'Simulations are never recorded and are never revenue.' },
        rated: val(rt?.rated, 'Usage rated in the window, not yet invoiced. Not revenue.'),
        held: val(rt?.held, 'Rated usage held (disputed or unreconciled). Not revenue.'),
        invoiced: val(invoiced, 'Usage charges on issued TEST invoices in the window (gross, with tax).'),
        collected: val(ch?.collected, 'Of those, on TEST invoices settled in full.'),
        recognised: pending('Revenue recognised for the window.'),
        deferred: pending('Revenue invoiced but deferred to later periods.'),
        estimatedCost: val(cost?.est, 'Estimated provider cost (fixture rates until tariffs are verified).'),
        actualCost: val(cost?.act, 'Provider cost from reconciled statements.'),
        contribution: { value: invoiced == null || best == null ? null : invoiced - best, state: invoiced == null || best == null ? 'unavailable' : 'measured', definition: 'Invoiced usage minus the best known cost (actual where reconciled, else estimated). Not profit.' },
      } };
  }

  // ── 7. Controlled exports ─────────────────────────────────────────────────
  const csv = v => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  async function exportReport({ report, actor, ...f }) {
    if (!intelligenceOn()) return off();
    const make = { metrics, segments, accounting, provider_validation: providerValidation }[report];
    if (!make) return fail('invalid_field', 400, { field: 'report', allowed: ['metrics', 'segments', 'accounting', 'provider_validation'] });
    const out = await make(f);
    if (out.error) return out;
    const head = [`# FitFlex partner commercial intelligence export: ${report}`, '# TEST / non-production data only. Not production figures.', `# Provenance: ${out.provenance?.label ?? 'TEST ledger'}`,
      `# Period: ${out.period?.from} to ${out.period?.to}`, `# Sample size: ${JSON.stringify(out.sampleSize ?? null)}`, `# Generated: ${iso(now())}`,
      ...(out.assumptions || out.notes || []).map(a => `# Assumption: ${a}`)];
    let lines = [];
    if (report === 'metrics') {
      lines = [['meterKey', 'state', 'reason', 'accountsWithUsage', 'accountsInScope', 'zeroUsageShare', 'total', 'average', 'median', 'p75', 'p90', 'p95', 'max', 'top10PercentShare', 'missing'].join(','),
        ...out.rows.map(r => [r.meterKey, r.state, r.reason ?? '', ...(r.values ? [r.values.accountsWithUsage, r.values.accountsInScope, r.values.zeroUsageShare, r.values.total, r.values.average, r.values.median, r.values.p75, r.values.p90, r.values.p95, r.values.max, r.values.top10PercentShare] : Array(11).fill('')), (r.missing || []).join(';')].map(csv).join(','))];
      head.push(...Object.entries(DEFINITIONS).map(([k, d]) => `# Definition ${k}: ${d}`));
    } else if (report === 'segments') {
      lines = [['partnerType', 'usageBand', 'sizeBand', 'accounts', 'total', 'shareOfUsage'].join(','), ...out.rows.map(r => [r.partnerType, r.usageBand, r.sizeBand, r.accounts, r.total, r.shareOfUsage].map(csv).join(','))];
    } else if (report === 'accounting') {
      lines = [['line', 'value', 'state', 'definition'].join(','), ...Object.entries(out.rows).map(([k, r]) => [k, r.value, r.state, r.definition].map(csv).join(','))];
    } else {
      lines = [['meterKey', 'logicalMessages', 'billedSegmentsEstimated', 'accepted', 'delivered', 'failed', 'billedButNonBillable', 'estimatedCostTzs', 'actualCostTzs', 'verificationStatus', 'billablePublication'].join(','),
        ...out.rows.map(r => [r.meterKey, r.logicalMessages, r.billedSegmentsEstimated, r.accepted, r.delivered, r.failed, r.billedButNonBillable, r.estimatedCostTzs, r.actualCostTzs, r.verificationStatus, r.billablePublication].map(csv).join(','))];
    }
    await audit(db, { actor, action: 'partner_intelligence_export', target: report, after: { from: out.period?.from, to: out.period?.to, dataset: out.provenance?.dataset ?? 'ledger', rows: lines.length - 1 } });
    // Aggregates only: no account id, pseudonym, name or email is ever in an export.
    return { status: 200, filename: `fitflex-intelligence-${report}-${iso(now()).slice(0, 10)}.csv`, contentType: 'text/csv', body: [...head, ...lines].join('\n') };
  }

  /** Keep aggregate statistics for a run (append-only), e.g. before its records age out. */
  async function snapshot({ runId, actor, ...f }) {
    if (!intelligenceOn()) return off();
    const out = await metrics({ ...f, dataset: `run:${runId}` });
    if (out.error) return out;
    const rows = out.rows.filter(r => r.state === 'measured').map(r => ({ id: uid('poa'), runId, meterKey: r.meterKey, partnerType: out.partnerTypes.join(','), periodStart: out.period.from.slice(0, 10), periodEnd: out.period.to.slice(0, 10), stats: r.values, createdBy: actor }));
    if (rows.length) await db('PartnerObservationAggregate').insert(rows);
    return { status: 201, saved: rows.length };
  }

  return { metrics, segments, simulateAllowance, draftPlans, saveDraftPlan, archiveDraftPlan, simulatePlans, providerValidation, accounting, exportReport, snapshot, internals: { totals, scope, DEFINITIONS } };
}
