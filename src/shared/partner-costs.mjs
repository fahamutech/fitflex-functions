// Partner monetisation · P5a service costs, margin and the read-only pricing simulator (BL-43; owner instruction 3 of 4,
// 2026-12-15). Pure functions and vocabularies only. NO tariff, price, allowance or threshold is decided here: every
// figure comes from an approved record or from the person running the simulator. The defaults below are technical
// (how to compute), not commercial (what to charge), and each is named in the reconciliation document (M4, M5).

export const COST_CHANNELS = Object.freeze(['sms', 'whatsapp', 'push', 'email', 'payments', 'other']);
export const PRICING_CATEGORIES = Object.freeze(['per_message', 'per_segment', 'per_unit', 'per_session', 'flat_period']);
export const RATE_BASES = Object.freeze(['fixture', 'quote', 'contract', 'statement_derived']);
/** Why a unit of usage cost FitFlex money, from how the usage ledger funded it. */
export const COST_CATEGORIES = Object.freeze(['included', 'pack', 'complimentary', 'overage', 'exception', 'non_billable', 'unallocated', 'platform']);
export const RECONCILIATION_KINDS = Object.freeze(['missing_provider_cost', 'missing_source_event', 'quantity_mismatch', 'unexpected_charge', 'duplicate_charge',
  'failed_but_billed', 'accepted_undelivered', 'cost_difference', 'unverified_tariff']);
/** A statement amount within this share of the estimate is not a cost difference (technical tolerance; a parameter). */
export const DEFAULT_COST_TOLERANCE_BPS = 100;

const KEY = /^[a-z][a-z0-9_.]{1,60}$/;
const REF = /^[A-Za-z0-9_.:-]{1,80}$/;
const PHONE = /^\+?[0-9]{9,15}$/;
export const validCostKey = v => typeof v === 'string' && KEY.test(v);
/** A provider or source reference: a code, never a phone number, an e-mail address or free text. */
export const validReference = v => typeof v === 'string' && REF.test(v) && !PHONE.test(v);

/** Ledger funding → cost category. A pack bought by the partner is 'pack'; a granted one is 'complimentary'. */
export function costCategory({ funding, packSource = null, eventStatus = 'verified' }) {
  if (eventStatus === 'non_billable') return 'non_billable';
  if (funding === 'allowance' || funding === 'unlimited') return 'included';
  if (funding === 'pack') return packSource === 'purchase' ? 'pack' : 'complimentary'; // complimentary and promotional packs are given, not sold
  if (funding === 'overage') return 'overage';
  if (funding === 'exception') return 'exception';
  return 'unallocated';
}

/** Cost of a quantity at a unit cost, in the currency's minor precision (4 decimals kept, like the ledger). */
export const costOf = (quantity, unitCost) => Math.round(Number(quantity) * Number(unitCost) * 10000) / 10000;
const r2 = x => Math.round(x * 100) / 100;
const pct = (part, whole) => (whole > 0 ? r2((part / whole) * 100) : null);

/**
 * Metric definitions used by the margin report (documented in docs/partner-usage-api.md, "P5a margin"). Every report row
 * carries its definition so nobody reads an invoice as revenue or an estimate as an expense.
 */
export const MARGIN_DEFINITIONS = Object.freeze({
  subscriptionInvoicedNet: 'Net (before tax, after discount) of subscription charges on ISSUED test invoices dated in the month, less the net of credit notes against them.',
  addOnInvoicedNet: 'Same, for add-on charges other than consumption packs.',
  packSalesInvoicedNet: 'Same, for consumption-pack charges. Pack CONSUMPTION is not revenue: the pack was invoiced when sold.',
  overageRatedNet: 'Net of live (not void) overage ratings in the month, invoiced or not. Rated is not invoiced.',
  usageInvoicedNet: 'Net of usage charges on issued invoices in the month, less usage credit notes.',
  collectionsVerified: 'Verified and approved payments allocated to invoices in the month (cash basis). Never includes account credit.',
  revenueRecognised: 'Not computed: revenue recognition is an accounting decision (pending). Invoiced net is shown instead and labelled as such.',
  estimatedProviderCost: 'Estimated cost events in the month: usage quantity (or provider units, e.g. SMS segments) × the approved cost rate in force. Not an expense.',
  actualProviderCost: 'Cost from reconciled provider statement lines in the month, plus approved corrections. The expense figure.',
  includedAllowanceCost: 'Cost (actual where reconciled, else estimate) of usage funded by plan allowances or unlimited use.',
  complimentaryCost: 'Cost of usage funded by complimentary (granted) packs.',
  nonBillableCost: 'Cost of operations the provider charged for but FitFlex does not bill (refused, failed, platform).',
  grossContribution: 'Invoiced net revenue (subscriptions + add-ons + pack sales + usage) − provider cost (actual where reconciled, else estimate, and labelled).',
  contributionMarginPercent: 'Gross contribution ÷ invoiced net revenue × 100. Empty when there is no revenue.',
});

/**
 * Read-only pricing simulator. Takes every figure from the caller; returns revenue, cost, contribution and warnings.
 * Creates nothing and obliges nobody. All amounts TZS; quantities per month for one partner.
 */
export function simulate(input = {}) {
  const errors = [];
  const num = (k, { min = 0, max = 1e12, integer = false, optional = false } = {}) => {
    const v = input[k];
    if (v === undefined || v === null || v === '') { if (optional) return 0; errors.push(k); return 0; }
    const x = Number(v);
    if (!Number.isFinite(x) || x < min || x > max || (integer && !Number.isInteger(x))) { errors.push(k); return 0; }
    return x;
  };
  const partners = num('partners', { min: 1, max: 1_000_000, integer: true, optional: true }) || 1;
  const subscriptionPriceTzs = num('subscriptionPriceTzs', { optional: true });
  const includedAllowance = num('includedAllowance', { optional: true });
  const packQuantity = num('packQuantity', { optional: true });
  const packPriceTzs = num('packPriceTzs', { optional: true });
  const packsBought = num('packsBought', { optional: true });
  const complimentaryUnits = num('complimentaryUnits', { optional: true });
  const overageRateTzs = num('overageRateTzs', { optional: true });
  const unitCostTzs = num('unitCostTzs');
  const unitsPerUse = num('providerUnitsPerUse', { min: 0, max: 100, optional: true }) || 1;
  const expectedUses = num('expectedUses');
  const failureRatePercent = num('deliveryFailureRatePercent', { max: 100, optional: true });
  const nonBillableUnits = num('nonBillableUses', { optional: true });
  const discountPercent = num('discountPercent', { max: 100, optional: true });
  const exempt = input.overageExempt === true;
  const taxRateBps = num('testTaxRateBps', { max: 10_000, integer: true, optional: true });
  const marginWarnBelowPercent = input.marginWarnBelowPercent === undefined ? 0 : num('marginWarnBelowPercent', { min: -100, max: 100 });
  if (errors.length) return { error: 'invalid_field', fields: errors };

  // Usage is funded allowance → complimentary → bought packs → overage (the ledger's order). Failed deliveries are still
  // consumed and still cost money (the provider accepted them), so they are counted in use and in cost.
  const packUnits = packQuantity * packsBought;
  const fromAllowance = Math.min(expectedUses, includedAllowance);
  let left = expectedUses - fromAllowance;
  const fromComplimentary = Math.min(left, complimentaryUnits); left -= fromComplimentary;
  const fromPacks = Math.min(left, packUnits); left -= fromPacks;
  const overageUnits = left;
  const costPerUse = unitCostTzs * unitsPerUse;
  const failedUses = expectedUses * (failureRatePercent / 100);

  const keep = 1 - discountPercent / 100;
  const revenue = {
    subscriptionNetTzs: r2(subscriptionPriceTzs * keep),
    packSalesNetTzs: r2(packPriceTzs * packsBought * keep),
    overageNetTzs: exempt ? 0 : r2(overageUnits * overageRateTzs * keep),
  };
  revenue.totalNetTzs = r2(revenue.subscriptionNetTzs + revenue.packSalesNetTzs + revenue.overageNetTzs);
  revenue.testTaxTzs = r2((revenue.totalNetTzs * taxRateBps) / 10_000);
  revenue.note = 'Tax is shown for information only and is not revenue.';
  const cost = {
    includedTzs: r2(fromAllowance * costPerUse),
    complimentaryTzs: r2(fromComplimentary * costPerUse),
    packConsumptionTzs: r2(fromPacks * costPerUse),
    overageTzs: r2(overageUnits * costPerUse),
    nonBillableTzs: r2(nonBillableUnits * costPerUse),
    failedDeliveriesTzs: r2(failedUses * costPerUse),
  };
  cost.totalTzs = r2(cost.includedTzs + cost.complimentaryTzs + cost.packConsumptionTzs + cost.overageTzs + cost.nonBillableTzs);
  const contributionTzs = r2(revenue.totalNetTzs - cost.totalTzs);
  const marginPercent = pct(contributionTzs, revenue.totalNetTzs);

  const warnings = [];
  const effectiveOverage = overageRateTzs * keep;
  if (overageRateTzs > 0 && !exempt && effectiveOverage < costPerUse) warnings.push({ code: 'overage_below_delivery_cost', perUseTzs: r2(effectiveOverage), costPerUseTzs: r2(costPerUse) });
  if (packQuantity > 0 && packPriceTzs > 0 && (packPriceTzs * keep) / packQuantity < costPerUse) warnings.push({ code: 'pack_below_delivery_cost', perUseTzs: r2((packPriceTzs * keep) / packQuantity), costPerUseTzs: r2(costPerUse) });
  if (includedAllowance > 0 && includedAllowance * costPerUse > subscriptionPriceTzs * keep) warnings.push({ code: 'allowance_uneconomic', allowanceCostTzs: r2(includedAllowance * costPerUse), subscriptionNetTzs: r2(subscriptionPriceTzs * keep) });
  if (marginPercent !== null && marginPercent < marginWarnBelowPercent) warnings.push({ code: 'margin_below_threshold', marginPercent, thresholdPercent: marginWarnBelowPercent });
  if (revenue.totalNetTzs === 0 && cost.totalTzs > 0) warnings.push({ code: 'cost_without_revenue', costTzs: cost.totalTzs });
  // A loss-making setting is allowed only as an authorised commercial exception: never approved by the simulator.
  const needsException = warnings.some(w => w.code !== 'margin_below_threshold' || marginPercent < 0);

  const scale = x => r2(x * partners);
  return {
    simulationOnly: true,
    createsObligation: false,
    perPartner: { usage: { expectedUses, fromAllowance, fromComplimentary, fromPacks, overageUnits, failedUses: r2(failedUses), nonBillableUses: nonBillableUnits }, revenue, cost, contributionTzs, marginPercent },
    allPartners: partners === 1 ? null : { partners, revenueNetTzs: scale(revenue.totalNetTzs), costTzs: scale(cost.totalTzs), contributionTzs: scale(contributionTzs) },
    warnings,
    commercialException: needsException ? { required: true, approved: false, note: 'This setting would need an authorised commercial exception; the simulator approves nothing.' } : { required: false },
    assumptions: [
      'All figures are inputs; none is a FitFlex price, tariff or allowance.',
      'Failed deliveries the provider accepted are consumed and cost money.',
      'Discounts apply to subscription, pack and overage alike; an exemption waives overage only.',
      'Tax is test tax for information; it is not revenue.',
    ],
  };
}

/** Contribution and margin from report totals (also used by specs to check the report). */
export function contribution({ invoicedNetTzs, costTzs }) {
  const c = r2(invoicedNetTzs - costTzs);
  return { grossContributionTzs: c, contributionMarginPercent: pct(c, invoicedNetTzs) };
}
