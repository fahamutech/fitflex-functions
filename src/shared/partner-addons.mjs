// Partner monetisation · P4b add-on rules that need no database (docs/partner-addons-api.md).
// An add-on changes what a partner is ENTITLED to on top of their plan; it never restricts anything, and in
// this phase nothing reads entitlements to refuse a request (enforcement stays capped at shadow).
import { UNLIMITED } from './partner-plans.mjs';

export const ADDON_KINDS = Object.freeze(['boolean_feature', 'additive_capacity', 'max_value', 'fixed_pack', 'time_limited', 'professional_service', 'metered', 'consumption_pack']);
/** Kinds that can be approved in P4b. `metered` can be drafted for design only: metering, rating and reconciliation are P4c. */
export const SELLABLE_ADDON_KINDS = Object.freeze(ADDON_KINDS.filter(k => k !== 'metered'));
export const MERGE_METHODS = Object.freeze(['grant', 'add', 'max', 'none']);
export const BILLING_MODELS = Object.freeze(['recurring', 'one_time', 'complimentary', 'promotional']);
export const ADDON_PRICE_PERIODS = Object.freeze(['monthly', 'quarterly', 'annual', 'one_time']);
export const ADDON_FAMILIES = Object.freeze(['capacity', 'operations', 'engagement', 'sales', 'presence', 'coaching', 'insight', 'service', 'other']);
export const ADDON_INSTANCE_STATES = Object.freeze(['scheduled', 'payment_pending', 'active', 'grace', 'cancelled', 'expired']);
export const FULFILMENT_STATES = Object.freeze(['not_required', 'pending', 'in_progress', 'delivered', 'cancelled']);
export const BILLING_ALIGNMENTS = Object.freeze(['independent', 'subscription']);
export const FIRST_PERIOD_POLICIES = Object.freeze(['full_period', 'future_activation', 'initial_price']);
export const ELIGIBILITY_KINDS = Object.freeze(['plan', 'min_plan_rank', 'max_plan_rank', 'cohort', 'account', 'requires_feature']);
/** Statuses in which an add-on's grants apply (a late payer keeps it until the grace ends). */
export const LIVE_ADDON_STATES = Object.freeze(['active', 'grace']);
export const ADDON_TRANSITIONS = Object.freeze({
  scheduled: { payment_pending: 'its charge is raised with the subscription renewal', active: 'the renewal invoice is settled, or nothing to pay', cancelled: 'withdrawn before it started, or the subscription ended' },
  payment_pending: { active: 'verified payment, or nothing to pay', cancelled: 'order withdrawn, charge cancelled or invoice voided', expired: 'invoice lapsed unpaid' },
  active: { active: 'renewal paid (period extended)', grace: 'period ended, renewal unpaid', cancelled: 'period ended with cancellation booked; ended by approval', expired: 'period or duration ended with nothing to renew' },
  grace: { active: 'renewal paid', expired: 'grace ended unpaid' },
  cancelled: {},
  expired: {},
});
export const canMoveAddOn = (from, to) => Boolean(ADDON_TRANSITIONS[from] && Object.hasOwn(ADDON_TRANSITIONS[from], to));

const KEY = /^[a-z0-9_.]{1,80}$/;
const isObject = v => v && typeof v === 'object' && !Array.isArray(v);
const intIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

/** What each kind may grant, how it merges and how it may be sold. One table, so nothing is implied. */
const KIND_RULES = Object.freeze({
  boolean_feature:      { grants: 'features', merge: ['grant'], models: BILLING_MODELS },
  additive_capacity:    { grants: 'limits', merge: ['add'], models: BILLING_MODELS },
  max_value:            { grants: 'limits', merge: ['max'], models: BILLING_MODELS },
  // A pack is a fixed number of units for a fixed time: it is represented as extra capacity while it is held.
  // What is used from it is NOT counted here (metering is P4c), so a pack is never "consumed" in this phase.
  fixed_pack:           { grants: 'limits', merge: ['add'], models: ['one_time', 'complimentary', 'promotional'], needsDuration: true },
  time_limited:         { grants: 'either', merge: ['grant', 'add', 'max'], models: ['one_time', 'complimentary', 'promotional'], needsDuration: true },
  professional_service: { grants: 'none', merge: ['none'], models: ['one_time', 'complimentary', 'promotional'] },
  metered:              { grants: 'limits', merge: ['add'], models: ['recurring'] },
  // P4c: units of one or more usage meters, consumed as they are used (grants.meters). It grants no entitlement.
  // Sellable only for meters whose consumption is recorded reliably (implementation status "implemented").
  consumption_pack:     { grants: 'meters', merge: ['none'], models: ['one_time', 'complimentary', 'promotional'], needsDuration: true },
});

/**
 * Check one add-on version against the feature registry. `registry` is the PartnerFeature rows;
 * `partnerTypes` are the add-on's.
 * → { version } normalised, or { error, field, … }.
 */
export function normaliseAddOnVersion(raw, { registry = [], partnerTypes = [], meters = [] } = {}) {
  const r = isObject(raw) ? raw : {};
  const bad = (field, extra = {}) => ({ error: 'invalid_addon_version', field, ...extra });
  if (!ADDON_KINDS.includes(r.kind)) return bad('kind', { allowed: ADDON_KINDS });
  const rule = KIND_RULES[r.kind];
  const mergeMethod = r.mergeMethod ?? rule.merge[0];
  if (!rule.merge.includes(mergeMethod)) return bad('mergeMethod', { allowed: rule.merge });
  if (!rule.models.includes(r.billingModel)) return bad('billingModel', { allowed: rule.models });
  const g = isObject(r.grants) ? r.grants : {};
  const features = {}; const limits = {};
  for (const [k, v] of Object.entries(isObject(g.features) ? g.features : {})) {
    if (!KEY.test(k) || v !== true) return bad(`grants.features.${k}`);
    features[k] = true;
  }
  for (const [k, v] of Object.entries(isObject(g.limits) ? g.limits : {})) {
    // An add-on gives a counted amount. "Unlimited" is a plan decision, not something sold by the unit.
    if (!KEY.test(k) || !intIn(v, 1, 1_000_000)) return bad(`grants.limits.${k}`);
    limits[k] = v;
  }
  const nF = Object.keys(features).length; const nL = Object.keys(limits).length;
  // P4c consumption packs: units per meter, checked against the meter registry (meters = [{ key, partnerTypes, implementationStatus }]).
  const meterUnits = {}; let meterPlanned = [];
  if (rule.grants === 'meters') {
    if (nF || nL) return bad('grants', { hint: 'A consumption pack grants meter units only.' });
    for (const [k, v] of Object.entries(isObject(g.meters) ? g.meters : {})) {
      const m = meters.find(x => x.key === k);
      if (!m) return bad(`grants.meters.${k}`, { code: 'unknown_meter' });
      if (!intIn(v, 1, 10_000_000)) return bad(`grants.meters.${k}`);
      if (partnerTypes.some(t => !m.partnerTypes.includes(t))) return bad(`grants.meters.${k}`, { code: 'meter_not_for_partner_type' });
      meterUnits[k] = v;
      if (m.implementationStatus !== 'implemented') meterPlanned.push(k);
    }
    if (!Object.keys(meterUnits).length) return bad('grants', { hint: 'Name at least one meter and its units.' });
    if (!['none', 'next_pack'].includes(g.carryForward ?? 'none')) return bad('grants.carryForward');
  } else if (isObject(g.meters) && Object.keys(g.meters).length) return bad('grants', { hint: 'Only a consumption pack carries meter units.' });
  if (rule.grants === 'none' && (nF || nL)) return bad('grants', { hint: 'A professional service grants no entitlement.' });
  if (rule.grants === 'features' && (!nF || nL)) return bad('grants', { hint: 'This kind grants features only.' });
  if (rule.grants === 'limits' && (!nL || nF)) return bad('grants', { hint: 'This kind grants limits only.' });
  if (rule.grants === 'either' && !nF && !nL) return bad('grants');
  if (mergeMethod === 'grant' && nL) return bad('mergeMethod', { hint: 'Limits merge by "add" or "max".' });
  if ((mergeMethod === 'add' || mergeMethod === 'max') && nF) return bad('mergeMethod', { hint: 'Features merge by "grant".' });
  // Every key must be a registered feature of the right type, for every partner type the add-on is sold to.
  const byKey = new Map(registry.map(f => [f.key, f]));
  for (const [k, type] of [...Object.keys(features).map(k => [k, 'boolean']), ...Object.keys(limits).map(k => [k, 'limit'])]) {
    const f = byKey.get(k);
    if (!f || f.status !== 'active') return bad(`grants.${type === 'boolean' ? 'features' : 'limits'}.${k}`, { code: 'unknown_feature' });
    if (f.entitlementType !== type) return bad(`grants.${type === 'boolean' ? 'features' : 'limits'}.${k}`, { code: 'wrong_entitlement_type' });
    const missing = partnerTypes.filter(t => !f.partnerTypes.includes(t));
    if (missing.length) return bad(`grants.${type === 'boolean' ? 'features' : 'limits'}.${k}`, { code: 'feature_not_for_partner_type', partnerTypes: missing });
  }
  // A capability that is planned, or only partly there ("partial": it exists but a purchase cannot deliver it), cannot be sold.
  const planned = [...[...Object.keys(features), ...Object.keys(limits)].filter(k => byKey.get(k).availability !== 'implemented'), ...meterPlanned];
  const partial = planned.filter(k => byKey.get(k)?.availability === 'partial');
  // A pack on a meter that is not reliably measured is "planned": it cannot be published (P4c instruction 1 §3).
  const implementationStatus = planned.length ? 'planned' : 'implemented';

  const recurring = r.billingModel === 'recurring';
  const billingPeriod = recurring ? r.billingPeriod : null;
  if (recurring && !['monthly', 'quarterly', 'annual'].includes(billingPeriod)) return bad('billingPeriod');
  const expiryPolicy = r.expiryPolicy ?? (recurring ? 'with_billing_period' : rule.needsDuration ? 'after_days' : 'never');
  if (!['with_billing_period', 'after_days', 'never'].includes(expiryPolicy)) return bad('expiryPolicy');
  if (recurring && expiryPolicy !== 'with_billing_period') return bad('expiryPolicy', { hint: 'A recurring add-on ends with its billing period.' });
  if (!recurring && expiryPolicy === 'with_billing_period') return bad('expiryPolicy', { hint: 'Only a recurring add-on has a billing period.' });
  if (rule.needsDuration && expiryPolicy !== 'after_days') return bad('expiryPolicy', { hint: 'This kind needs a number of days.' });
  const durationDays = expiryPolicy === 'after_days' ? r.durationDays : null;
  if (expiryPolicy === 'after_days' && !intIn(durationDays, 1, 3660)) return bad('durationDays');
  const renewalPolicy = r.renewalPolicy ?? (recurring ? 'renews' : 'none');
  if (!['renews', 'none'].includes(renewalPolicy) || (renewalPolicy === 'renews' && !recurring)) return bad('renewalPolicy');
  const free = r.billingModel === 'complimentary' || r.billingModel === 'promotional';
  const activationPolicy = r.activationPolicy ?? (free ? 'immediate' : 'on_payment');
  if (!['on_payment', 'immediate'].includes(activationPolicy) || (free && activationPolicy !== 'immediate') || (!free && activationPolicy !== 'on_payment')) return bad('activationPolicy');
  const minQuantity = r.minQuantity ?? 1; const maxQuantity = r.maxQuantity ?? 1;
  if (!intIn(minQuantity, 1, 1000)) return bad('minQuantity');
  if (!intIn(maxQuantity, minQuantity, 1000)) return bad('maxQuantity');
  // Quantity multiplies an amount: it means nothing for a feature that is simply on, or for a "highest value" grant.
  if (maxQuantity > 1 && mergeMethod !== 'add' && r.kind !== 'professional_service' && r.kind !== 'consumption_pack') return bad('maxQuantity', { hint: 'Only additive capacity, packs and services can be held more than once.' });
  const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  // Aligned with the base subscription (renews with it, on its invoice) or on its own dates.
  const billingAlignment = r.billingAlignment ?? 'independent';
  if (!BILLING_ALIGNMENTS.includes(billingAlignment) || (billingAlignment === 'subscription' && !recurring)) return bad('billingAlignment', { hint: 'Only a recurring add-on can follow the subscription.' });
  // No proration: the first, shorter aligned period is either skipped (starts at the next renewal) or has its own approved price.
  const firstPeriodPolicy = billingAlignment === 'subscription' ? (r.firstPeriodPolicy ?? 'future_activation') : 'full_period';
  if (!FIRST_PERIOD_POLICIES.includes(firstPeriodPolicy) || (billingAlignment === 'subscription') === (firstPeriodPolicy === 'full_period')) return bad('firstPeriodPolicy', { allowed: ['future_activation', 'initial_price'] });
  return { version: {
    kind: r.kind, grants: rule.grants === 'meters' ? { features, limits, meters: meterUnits, carryForward: g.carryForward ?? 'none' } : { features, limits }, mergeMethod, billingModel: r.billingModel, billingPeriod, activationPolicy, expiryPolicy, durationDays,
    renewalPolicy, minQuantity, maxQuantity, implementationStatus, taxPolicyRef: text(r.taxPolicyRef, 80), agreementRef: text(r.agreementRef, 200),
    billingAlignment, firstPeriodPolicy, decisionRef: text(r.decisionRef, 300),
  }, planned, partial };
}

/**
 * Merge the add-ons a partner holds into their entitlements. Pure and deterministic: the result does not depend
 * on the order the add-ons were bought in. Three passes, always in this order:
 *   grant  a feature is on
 *   max    the plan's own limit is raised to at least the amount (quantity does not multiply)
 *   add    then capacity is added on top: amount × quantity (an unlimited limit stays unlimited)
 * So "raise to 40" and "3 packs of 10" on a plan of 5 give 40 + 30 = 70, whichever was bought first.
 * @param base { features, limits } after the plan and commercial arrangements
 * @param valueOf (key) → the limit value before add-ons (plan, wildcard or registry default)
 * → { features, limits, sources: { 'feature:k' | 'limit:k': { source: 'addon', id, instanceIds } } }
 */
export function applyAddOns(base, instances = [], valueOf = () => 0) {
  const features = { ...base.features };
  const limits = { ...base.limits };
  const sources = {};
  // Every step that changed a value, in the order applied, so the answer can show all contributors and not only the last.
  const steps = {};
  const note = (key, id, step = null) => {
    const s = sources[key] || { source: 'addon', id, instanceIds: [] }; s.instanceIds.push(id); sources[key] = s;
    if (step) (steps[key] ||= []).push({ source: 'addon', instanceId: id, ...step });
  };
  const ordered = [...instances].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  for (const i of ordered.filter(x => x.mergeMethod === 'grant')) {
    for (const k of Object.keys(i.grants?.features || {})) { const was = features[k] === true; features[k] = true; note(`feature:${k}`, i.id, { method: 'grant', alreadyOn: was }); }
  }
  for (const method of ['max', 'add']) {
    for (const i of ordered.filter(x => x.mergeMethod === method)) {
      for (const [k, amount] of Object.entries(i.grants?.limits || {})) {
        const now = Number.isInteger(limits[k]) ? limits[k] : valueOf(k);
        if (now === UNLIMITED) { limits[k] = UNLIMITED; continue; }
        const next = method === 'add' ? now + amount * (i.quantity || 1) : Math.max(now, amount);
        if (next !== now) note(`limit:${k}`, i.id, { method, amount, quantity: method === 'add' ? (i.quantity || 1) : 1, from: now, to: next });
        limits[k] = next;
      }
    }
  }
  return { features, limits, sources, steps };
}

/**
 * May this billing account hold `quantity` of this add-on version now?
 * @param ctx { partnerType, addOn, version, eligibility[], dependencies[], plan { id, rank }, cohortIds[], held[] (live or pending instances: { addOnId, quantity }) }
 * → { ok: true } or { ok: false, error, … }. Deny rules win over allow rules; with no allow rule, everyone not denied is allowed.
 */
export function checkEligibility({ partnerType, addOn, version, eligibility = [], dependencies = [], plan = null, cohortIds = [], held = [], quantity = 1, at = new Date(), billingAccountId = null, features = {} }) {
  const no = (error, extra = {}) => ({ ok: false, error, ...extra });
  if (!addOn.partnerTypes.includes(partnerType)) return no('addon_not_for_partner_type');
  if (addOn.status !== 'active' || version.status !== 'approved') return no('addon_not_available');
  if (version.kind === 'metered') return no('addon_kind_not_supported');
  if (version.effectiveFrom && new Date(version.effectiveFrom) > at) return no('addon_not_available', { from: new Date(version.effectiveFrom).toISOString() });
  if (version.effectiveTo && new Date(version.effectiveTo) <= at) return no('addon_not_available');
  const matches = (r) => (r.kind === 'plan' ? plan?.id === r.refId
    : r.kind === 'cohort' ? cohortIds.includes(r.refId)
      : r.kind === 'account' ? Boolean(billingAccountId) && billingAccountId === r.refId
        : r.kind === 'min_plan_rank' ? (plan?.rank ?? 0) >= r.value
          : r.kind === 'max_plan_rank' ? (plan?.rank ?? 0) <= r.value : false);
  // A feature the partner must already have (the templates add-on needs the plan builder). Checked on what they are
  // ENTITLED to; an add-on never gives a role, an ACL scope, KYC standing or any operational permission.
  const needs = eligibility.filter(r => r.kind === 'requires_feature').map(r => r.refId).filter(k => features[k] !== true);
  if (needs.length) return no('addon_feature_required', { requiresFeatures: needs });
  eligibility = eligibility.filter(r => r.kind !== 'requires_feature');
  const denied = eligibility.find(r => r.effect === 'deny' && matches(r));
  if (denied) return no('addon_not_eligible', { rule: { kind: denied.kind, refId: denied.refId ?? null, value: denied.value ?? null, effect: 'deny' } });
  const allows = eligibility.filter(r => r.effect === 'allow');
  if (allows.length && !allows.some(matches)) return no('addon_not_eligible', { needs: allows.map(r => ({ kind: r.kind, refId: r.refId ?? null, value: r.value ?? null })) });
  const heldIds = new Set(held.map(h => h.addOnId));
  const missing = dependencies.filter(d => d.kind === 'requires' && !heldIds.has(d.otherAddOnId)).map(d => d.otherAddOnId);
  if (missing.length) return no('addon_dependency_missing', { requires: missing });
  const clash = dependencies.filter(d => d.kind === 'incompatible' && heldIds.has(d.otherAddOnId)).map(d => d.otherAddOnId);
  if (clash.length) return no('addon_incompatible', { incompatibleWith: clash });
  if (!intIn(quantity, version.minQuantity, version.maxQuantity)) return no('invalid_quantity', { min: version.minQuantity, max: version.maxQuantity });
  const already = held.filter(h => h.addOnId === addOn.id).reduce((s, h) => s + h.quantity, 0);
  if (already + quantity > version.maxQuantity) return no('addon_quantity_exceeded', { held: already, max: version.maxQuantity });
  return { ok: true };
}

/** The charge source and the price period of a sold add-on. */
export const chargeSourceOf = version => (version.billingModel === 'recurring' ? 'addon_recurring' : 'addon_one_time');
export const pricePeriodOf = (version, asked = null) => (version.billingModel === 'recurring' ? (asked || version.billingPeriod) : 'one_time');

// ── Can the purchase deliver what it promises? (P4b.1) ───────────────────────
const TRUE_VALUES = new Set(['1', 'true', 'on', 'yes']);
/**
 * Refuse an add-on that would give the partner nothing new, or something the system cannot hold.
 *   - a capability that is not built, only partly there, or behind a release switch that is off → not deliverable
 *   - grant: every feature is already on (plan, another add-on, a grant, an arrangement) → already included;
 *            the same features are in an order awaiting payment → overlaps a pending purchase
 *   - max:   the limit is already unlimited, or already at least the amount → already included
 *   - add:   the limit is already unlimited → nothing to add (capacity add-ons are otherwise incremental, never "duplicate")
 *   - any limit that would end above the feature's operational cap → refused; a cap is never raised here
 * @param ctx { version, quantity, registry (rows), current { features, limits } effective now, valueOf(key) → current limit,
 *              pending [{ id, grants, mergeMethod, quantity }] (awaiting payment or scheduled), sourcesOf(key) → who gives it now, env }
 * → { ok: true, partlyIncluded: [] } | { ok: false, error, … }
 */
export function checkBenefit({ version, quantity = 1, registry = [], current = { features: {}, limits: {} }, valueOf = () => 0, pending = [], sourcesOf = () => null, env = process.env, baseValueOf = null, held = [] }) {
  const no = (error, extra = {}) => ({ ok: false, error, ...extra });
  const byKey = new Map(registry.map(f => [f.key, f]));
  const g = version.grants || {};
  const featureKeys = Object.keys(g.features || {});
  const limitKeys = Object.keys(g.limits || {});
  for (const k of [...featureKeys, ...limitKeys]) {
    const f = byKey.get(k);
    if (!f || f.status !== 'active') return no('addon_not_deliverable', { key: k, why: 'feature_unknown' });
    if (f.availability !== 'implemented') return no('addon_not_deliverable', { key: k, why: f.availability === 'partial' ? 'feature_partly_built' : 'feature_not_built' });
    if (f.releaseFlag && !TRUE_VALUES.has(String(env[f.releaseFlag] ?? '').trim().toLowerCase())) return no('addon_not_deliverable', { key: k, why: 'feature_switched_off', releaseFlag: f.releaseFlag });
  }
  if (version.mergeMethod === 'none') return { ok: true, partlyIncluded: [] };
  if (version.mergeMethod === 'grant') {
    const included = featureKeys.filter(k => current.features[k] === true);
    if (featureKeys.length && included.length === featureKeys.length) return no('addon_already_included', { keys: included, includedBy: included.map(k => ({ key: k, ...(sourcesOf(`feature:${k}`) || { source: 'plan' }) })) });
    const pendingKeys = new Set(pending.filter(p => p.mergeMethod === 'grant').flatMap(p => Object.keys(p.grants?.features || {})));
    const waiting = featureKeys.filter(k => current.features[k] !== true);
    if (waiting.length && waiting.every(k => pendingKeys.has(k))) return no('addon_overlaps_pending', { keys: waiting });
    return { ok: true, partlyIncluded: included };
  }
  // Limits: what the value would be with the orders still waiting, then with this one.
  const withPending = applyAddOns({ features: {}, limits: Object.fromEntries(limitKeys.map(k => [k, valueOf(k)])) }, pending.filter(p => p.mergeMethod === 'add' || p.mergeMethod === 'max'), valueOf).limits;
  for (const k of limitKeys) {
    const now = valueOf(k);
    const amount = g.limits[k];
    const cap = byKey.get(k).operationalCap ?? null;
    if (now === UNLIMITED) return no('addon_already_unlimited', { key: k, includedBy: sourcesOf(`limit:${k}`) || { source: 'plan' } });
    if (baseValueOf) {
      // The whole sum, the way the resolver does it (raise first, then add): the plan's own value, everything already
      // held or waiting, and then this order. An add-on that raises is judged against the PLAN's value, not the total.
      const others = [...held, ...pending].filter(p => (p.mergeMethod === 'add' || p.mergeMethod === 'max') && p.grants?.limits?.[k] != null);
      const total = list => applyAddOns({ features: {}, limits: { [k]: baseValueOf(k) } }, list, baseValueOf).limits[k];
      const before = total(others);
      const after = total([...others, { id: '~this', mergeMethod: version.mergeMethod, quantity, grants: { limits: { [k]: amount } } }]);
      if (before === UNLIMITED) return no('addon_already_unlimited', { key: k, includedBy: sourcesOf(`limit:${k}`) || { source: 'plan' } });
      if (version.mergeMethod === 'max' && after === before) return no('addon_already_included', { keys: [k], current: now, amount });
      if (cap != null && after > cap) return no('addon_exceeds_operational_cap', { key: k, cap, current: now, wouldBe: after, ...(version.mergeMethod === 'add' ? { roomFor: Math.max(0, Math.floor((cap - before) / amount)) } : {}) });
      continue;
    }
    if (version.mergeMethod === 'max') {
      if (now >= amount) return no('addon_already_included', { keys: [k], current: now, amount });
      if (cap != null && amount > cap) return no('addon_exceeds_operational_cap', { key: k, cap, wouldBe: amount });
    } else {
      const base = Number.isInteger(withPending[k]) ? withPending[k] : now;
      const wouldBe = base + amount * quantity;
      if (cap != null && wouldBe > cap) return no('addon_exceeds_operational_cap', { key: k, cap, current: now, wouldBe, roomFor: Math.max(0, Math.floor((cap - base) / amount)) });
    }
  }
  return { ok: true, partlyIncluded: [] };
}

/** Is everything a held add-on gives already given by the base plan alone? (after an upgrade) */
export function isRedundant(instance, base, valueOf = () => 0) {
  const g = instance.grants || {};
  if (instance.mergeMethod === 'grant') { const keys = Object.keys(g.features || {}); return keys.length > 0 && keys.every(k => base.features[k] === true); }
  if (instance.mergeMethod === 'max') return Object.entries(g.limits || {}).every(([k, amount]) => { const v = valueOf(k); return v === UNLIMITED || v >= amount; });
  if (instance.mergeMethod === 'add') return Object.keys(g.limits || {}).length > 0 && Object.keys(g.limits).every(k => valueOf(k) === UNLIMITED);
  return false;
}
