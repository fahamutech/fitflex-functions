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
    const inputs = { includedAllowance: f.includedAllowance, overageRateTzs: f.overageRateTzs ?? 0, packQuantity: f.packQuantity ?? 0, packPriceTzs: f.packPriceTzs ?? 0, unitCostTzs: f.unitCostTzs ?? 0, providerUnitsPerUse: f.providerUnitsPerUse ?? 1, subscriptionPriceTzs: f.subscriptionPriceTzs ?? 0, discountPercent: f.discountPercent ?? 0,
      // P5b.1 (Instruction 3): exemption, test tax, complimentary units and delivery-failure assumptions, all inputs only.
      overageExempt: f.overageExempt === true || f.overageExempt === 'true', testTaxRateBps: f.testTaxRateBps ?? 0, complimentaryUnits: f.complimentaryUnits ?? 0, deliveryFailureRatePercent: f.deliveryFailureRatePercent ?? 0 };
    // Adoption assumption: the share of accounts with usage expected to take the allowance up (100 % = all of them).
    const adoptionPercent = f.adoptionPercent == null || f.adoptionPercent === '' ? 100 : Number(f.adoptionPercent);
    if (!Number.isFinite(adoptionPercent) || adoptionPercent < 0 || adoptionPercent > 100) return fail('invalid_field', 400, { fields: ['adoptionPercent'] });
    const check = simulatePure({ ...inputs, expectedUses: 0 });
    if (check.error) return { status: 400, ...check };
    const m = (await totals(s)).get(s.meterKey) || new Map();
    let within = 0; let exceeding = 0; let excessUnits = 0; let excessAmount = 0; let cost = 0; let packsNeeded = 0;
    let complimentaryCost = 0; let failedCost = 0; let testTax = 0;
    const excesses = [];
    for (const x of m.values()) {
      if (x.total <= 0) continue;
      const r = simulatePure({ ...inputs, expectedUses: x.total });
      const over = r.perPartner.usage.overageUnits;
      if (over > 0) { exceeding += 1; excesses.push(over); } else within += 1;
      excessUnits += over; excessAmount += r.perPartner.revenue.overageNetTzs; cost += r.perPartner.cost.totalTzs;
      complimentaryCost += r.perPartner.cost.complimentaryTzs; failedCost += r.perPartner.cost.failedDeliveriesTzs; testTax += r.perPartner.revenue.testTaxTzs;
      if (Number(inputs.packQuantity) > 0) packsNeeded += Math.ceil(over / Number(inputs.packQuantity));
    }
    return { status: 200, isTestData: true, simulationOnly: true, createsObligation: false, provenance: prov, period: { from: iso(s.from), to: iso(s.to) }, meterKey: s.meterKey, inputs,
      result: { accountsWithUsage: within + exceeding, withinAllowance: within, exceedingAllowance: exceeding, exceedingShare: within + exceeding ? Math.round((exceeding / (within + exceeding)) * 1000) / 1000 : null,
        simulatedExcessUnits: excessUnits, simulatedExcessAmountTzs: Math.round(excessAmount * 100) / 100, packsToCoverExcess: Number(inputs.packQuantity) > 0 ? packsNeeded : null,
        estimatedDeliveryCostTzs: Math.round(cost * 100) / 100, excessDistribution: distribution(excesses),
        complimentaryCostTzs: Math.round(complimentaryCost * 100) / 100, failedDeliveryCostTzs: Math.round(failedCost * 100) / 100, testTaxTzs: Math.round(testTax * 100) / 100,
        // The same totals if only adoptionPercent of these accounts took the allowance up (a straight proportion, labelled as such).
        atAdoption: { adoptionPercent, accounts: Math.round(((within + exceeding) * adoptionPercent) / 100), simulatedExcessAmountTzs: Math.round(excessAmount * adoptionPercent) / 100, estimatedDeliveryCostTzs: Math.round(cost * adoptionPercent) / 100 } },
      assumptions: [
        inputs.overageExempt ? 'Overage exemption assumed for every account: excess is simulated at no charge.' : `Discount assumed: ${Number(inputs.discountPercent) || 0} % on subscription, packs and overage.`,
        `Test tax rate assumed: ${(Number(inputs.testTaxRateBps) || 0) / 100} %; tax is shown for information and is not revenue. No real tax position is implied.`,
        `Complimentary units assumed per account: ${Number(inputs.complimentaryUnits) || 0}, used after the allowance and before packs.`,
        `Delivery-failure rate assumed: ${Number(inputs.deliveryFailureRatePercent) || 0} %; failed deliveries still cost money and are shown apart.`,
        `Adoption assumed: ${adoptionPercent} % of accounts with usage (a straight proportion of the totals).`],
      notes: ['Simulated excess is not an obligation and is never charged.', 'The Free plan is unchanged: this tests an allowance for analysis only and changes no plan, entitlement or price.', 'Every price and cost here is an input, not a FitFlex price or a provider tariff.'] };
  }

  // ── 3b. Partner activity and feature adoption (P5b.1, Instruction 3) ──────
  // Account level only: counts and distributions over billing accounts of gym owners, trainers and vendors. No member
  // identity, health or training detail is read: the only inputs are the usage ledger (or a run's pseudonymous records)
  // and the billing accounts table. No account id is returned.
  const EXCLUDED_METERS = Object.freeze({
    'services.completed': 'Excluded: it records add-on services that are already paid as the service itself. Counting it as usage would double count (and, if ever billed, double charge) the same delivery, so it is not an adoption or usage signal here.',
  });
  async function adoption(f = {}) {
    if (!intelligenceOn()) return off();
    const s = scope({ ...f, meterKey: null }); if (s.error) return s;
    const prov = await provenance(s); if (!prov) return fail('not_found', 404, { field: 'dataset' });
    const all = await totals(s);
    const states = await meterStates();
    const meterTypes = new Map((await db('PartnerUsageMeter').select('key', 'partnerTypes')).map(m => [m.key, m.partnerTypes || []]));
    const ledger = s.dataset === 'ledger';
    const eligibleBy = {};
    if (ledger) {
      for (const r of await db('PartnerBillingAccount').whereIn('subjectType', subjectTypesOf(s.types)).groupBy('subjectType').select('subjectType').count({ c: '*' })) {
        const t = PARTNER_TYPE_OF_SUBJECT_TYPE[r.subjectType]; eligibleBy[t] = (eligibleBy[t] || 0) + n(r.c);
      }
    }
    const activeBy = {}; // partnerType → Set(account): any measured usage in the window (excluded meters do not count).
    for (const [key, m] of all) {
      if (EXCLUDED_METERS[key]) continue;
      for (const [acct, x] of m) if (x.total > 0) { if (!activeBy[x.partnerType]) activeBy[x.partnerType] = new Set(); activeBy[x.partnerType].add(acct); }
    }
    const share = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
    const types = s.types.map((partnerType) => {
      const eligible = ledger ? (eligibleBy[partnerType] || 0) : null;
      const active = activeBy[partnerType]?.size || 0;
      const meters = states.filter(st => (meterTypes.get(st.key) || []).includes(partnerType)).map((st) => {
        if (EXCLUDED_METERS[st.key]) return { meterKey: st.key, state: 'excluded', reason: EXCLUDED_METERS[st.key] };
        const measurable = st.implementationStatus === 'implemented' && (ledger || st.observable);
        if (!measurable) return { meterKey: st.key, state: 'unavailable', reason: st.implementationStatus === 'implemented' ? 'not_observed_by_this_run' : `no_reliable_source:${st.implementationStatus}` };
        const values = [...(all.get(st.key) || new Map()).values()].filter(x => x.partnerType === partnerType && x.total > 0).map(x => x.total);
        return {
          meterKey: st.key, state: 'measured', adoptingAccounts: values.length,
          shareOfEligible: ledger ? share(values.length, eligible) : null, shareOfActive: share(values.length, active),
          // Two distributions, never mixed: over every eligible account (non-users as zero) and over active accounts only.
          allEligibleDistribution: ledger ? distribution(values, { zeros: Math.max(0, eligible - values.length) }) : null,
          activeAccountDistribution: distribution(values, { zeros: Math.max(0, active - values.length) }),
          missing: ledger ? [] : ['eligible_accounts_not_visible'],
        };
      });
      return { partnerType, eligibleAccounts: eligible, activeAccounts: active, activeShareOfEligible: ledger ? share(active, eligible) : null, meters };
    });
    return { status: 200, isTestData: true, provenance: prov, period: { from: iso(s.from), to: iso(s.to) }, partnerTypes: s.types, sampleSize: { eligibleAccounts: ledger ? Object.values(eligibleBy).reduce((a, b) => a + b, 0) : null }, rows: types,
      definitions: {
        eligibleAccounts: 'Billing accounts of this partner type (ledger dataset only; an observation run cannot see accounts with no activity).',
        activeAccounts: 'Accounts of this partner type with measured usage above zero on any meter in the window (excluded meters do not count).',
        adoptingAccounts: 'Accounts with usage above zero on this meter in the window.',
        allEligibleDistribution: 'Per-account totals over every eligible account, non-users counted as zero.',
        activeAccountDistribution: 'Per-account totals over active accounts only, active non-users of this meter counted as zero.',
        unavailable: DEFINITIONS.unavailable,
      },
      assumptions: ['Account level only: gym owners, trainers and vendors. No member identity, health or training detail is used.', 'Unavailable meters have no reliable source and are not estimated.'] };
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

  // ── 4b. Upgrade candidates against draft tiers, protected arrangements apart (P5b.1, Instruction 3) ─
  const TIER_ORDER = ['basic', 'growth', 'pro'];
  /** Accounts with an active protected commitment in the window: a protected arrangement, or membership of a protected cohort. */
  async function protectedAccounts(s) {
    const live = q => q.where('x.status', 'approved').where(b => b.whereNull('x.startsAt').orWhere('x.startsAt', '<', s.to)).where(b => b.whereNull('x.endsAt').orWhere('x.endsAt', '>', s.from));
    const direct = await live(db('PartnerCommercialArrangement as x')).where({ 'x.scope': 'account', 'x.protected': true }).whereNotNull('x.billingAccountId').select('x.billingAccountId as id');
    const viaArrangement = await live(db('PartnerCommercialArrangement as x')).where({ 'x.scope': 'cohort', 'x.protected': true })
      .join('PartnerCohortMember as cm', 'cm.cohortId', 'x.cohortId').where('cm.startsAt', '<', s.to).where(b => b.whereNull('cm.endsAt').orWhere('cm.endsAt', '>', s.from)).select('cm.billingAccountId as id');
    const viaCohort = await db('PartnerCohortMember as cm').join('PartnerCohort as c', 'c.id', 'cm.cohortId').where('c.protected', true)
      .where('cm.startsAt', '<', s.to).where(b => b.whereNull('cm.endsAt').orWhere('cm.endsAt', '>', s.from)).select('cm.billingAccountId as id');
    return new Set([...direct, ...viaArrangement, ...viaCohort].map(r => r.id));
  }
  async function upgradeCandidates(f = {}) {
    if (!intelligenceOn()) return off();
    const s = scope({ ...f, meterKey: null }); if (s.error) return s;
    const prov = await provenance(s); if (!prov) return fail('not_found', 404, { field: 'dataset' });
    const ledger = s.dataset === 'ledger';
    const all = await totals(s);
    const plansRows = await db('PartnerDraftPlan').where({ status: 'draft' }).whereIn('partnerType', s.types);
    const protectedSet = ledger ? await protectedAccounts(s) : new Set();
    const rows = s.types.map((partnerType) => {
      const tiers = plansRows.filter(p => p.partnerType === partnerType).sort((a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier));
      if (!tiers.length) return { partnerType, state: 'no_draft_plans' };
      const use = new Map();
      for (const [meterKey, m] of all) {
        if (EXCLUDED_METERS[meterKey]) continue;
        for (const [acct, x] of m) if (x.partnerType === partnerType && x.total > 0) { if (!use.has(acct)) use.set(acct, {}); use.get(acct)[meterKey] = x.total; }
      }
      const fits = (plan, u) => Object.entries(u).every(([k, q]) => plan.allowances[k] === undefined || q <= plan.allowances[k]);
      const byTier = Object.fromEntries(tiers.map(t => [t.tier, 0])); let aboveAll = 0; let candidates = 0; let protectedCount = 0;
      for (const [acct, u] of use) {
        const tier = tiers.find(t => fits(t, u));
        if (tier) byTier[tier.tier] += 1; else aboveAll += 1;
        const needsMore = !tier || tier.tier !== tiers[0].tier;
        if (!needsMore) continue;
        if (protectedSet.has(acct)) protectedCount += 1; else candidates += 1;
      }
      return { partnerType, state: 'measured', accountsSeen: use.size, smallestFittingTier: byTier, exceedEveryDraftTier: aboveAll,
        upgradeCandidates: candidates, protectedExcluded: ledger ? protectedCount : null, missing: ledger ? [] : ['protected_arrangements_not_visible_in_a_run'] };
    });
    return { status: 200, isTestData: true, simulationOnly: true, createsObligation: false, provenance: prov, period: { from: iso(s.from), to: iso(s.to) }, rows,
      definitions: {
        upgradeCandidates: 'Accounts whose usage does not fit the lowest draft tier of their partner type, excluding protected accounts. Counts only.',
        protectedExcluded: 'Accounts that would count but hold a protected commitment in the window (a protected arrangement, or membership of a protected cohort). Never candidates.',
        smallestFittingTier: 'For each account with usage, the lowest draft tier whose allowances cover all its usage.',
      },
      notes: ['Counts only: no account, name or contact is listed, and nobody is contacted or moved.', 'Draft tiers are test records; no plan or price changes.', 'In an observation run, protection cannot be checked (pseudonymous accounts): counts are flagged.'] };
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
    const make = { metrics, segments, accounting, provider_validation: providerValidation, adoption }[report];
    if (!make) return fail('invalid_field', 400, { field: 'report', allowed: ['metrics', 'segments', 'accounting', 'provider_validation', 'adoption'] });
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
    } else if (report === 'adoption') {
      lines = [['partnerType', 'eligibleAccounts', 'activeAccounts', 'meterKey', 'state', 'adoptingAccounts', 'shareOfEligible', 'shareOfActive', 'eligibleMedian', 'eligibleP90', 'activeMedian', 'activeP90'].join(','),
        ...out.rows.flatMap(t => t.meters.map(m => [t.partnerType, t.eligibleAccounts, t.activeAccounts, m.meterKey, m.state, m.adoptingAccounts, m.shareOfEligible, m.shareOfActive,
          m.allEligibleDistribution?.median, m.allEligibleDistribution?.p90, m.activeAccountDistribution?.median, m.activeAccountDistribution?.p90].map(csv).join(',')))];
      head.push(...Object.entries(out.definitions).map(([k, d]) => `# Definition ${k}: ${d}`));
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

  return { metrics, segments, adoption, upgradeCandidates, simulateAllowance, draftPlans, saveDraftPlan, archiveDraftPlan, simulatePlans, providerValidation, accounting, exportReport, snapshot, internals: { totals, scope, DEFINITIONS, EXCLUDED_METERS, protectedAccounts } };
}
