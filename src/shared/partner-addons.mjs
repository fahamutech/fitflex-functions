// Partner monetisation · P4b add-on rules that need no database (docs/partner-addons-api.md).
// An add-on changes what a partner is ENTITLED to on top of their plan; it never restricts anything, and in
// this phase nothing reads entitlements to refuse a request (enforcement stays capped at shadow).
import { UNLIMITED } from './partner-plans.mjs';

export const ADDON_KINDS = Object.freeze(['boolean_feature', 'additive_capacity', 'max_value', 'fixed_pack', 'time_limited', 'professional_service', 'metered']);
/** Kinds that can be approved in P4b. `metered` can be drafted for design only: metering, rating and reconciliation are P4c. */
export const SELLABLE_ADDON_KINDS = Object.freeze(ADDON_KINDS.filter(k => k !== 'metered'));
export const MERGE_METHODS = Object.freeze(['grant', 'add', 'max', 'none']);
export const BILLING_MODELS = Object.freeze(['recurring', 'one_time', 'complimentary', 'promotional']);
export const ADDON_PRICE_PERIODS = Object.freeze(['monthly', 'quarterly', 'annual', 'one_time']);
export const ADDON_FAMILIES = Object.freeze(['capacity', 'operations', 'engagement', 'sales', 'presence', 'coaching', 'insight', 'service', 'other']);
export const ADDON_INSTANCE_STATES = Object.freeze(['payment_pending', 'active', 'grace', 'cancelled', 'expired']);
/** Statuses in which an add-on's grants apply (a late payer keeps it until the grace ends). */
export const LIVE_ADDON_STATES = Object.freeze(['active', 'grace']);
export const ADDON_TRANSITIONS = Object.freeze({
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
});

/**
 * Check one add-on version against the feature registry. `registry` is the PartnerFeature rows;
 * `partnerTypes` are the add-on's.
 * → { version } normalised, or { error, field, … }.
 */
export function normaliseAddOnVersion(raw, { registry = [], partnerTypes = [] } = {}) {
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
  const planned = [...Object.keys(features), ...Object.keys(limits)].filter(k => byKey.get(k).availability !== 'implemented');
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
  if (maxQuantity > 1 && mergeMethod !== 'add' && r.kind !== 'professional_service') return bad('maxQuantity', { hint: 'Only additive capacity, packs and services can be held more than once.' });
  const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  return { version: {
    kind: r.kind, grants: { features, limits }, mergeMethod, billingModel: r.billingModel, billingPeriod, activationPolicy, expiryPolicy, durationDays,
    renewalPolicy, minQuantity, maxQuantity, implementationStatus, taxPolicyRef: text(r.taxPolicyRef, 80), agreementRef: text(r.agreementRef, 200),
  }, planned };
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
  const note = (key, id) => { const s = sources[key] || { source: 'addon', id, instanceIds: [] }; s.instanceIds.push(id); sources[key] = s; };
  const ordered = [...instances].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  for (const i of ordered.filter(x => x.mergeMethod === 'grant')) {
    for (const k of Object.keys(i.grants?.features || {})) { features[k] = true; note(`feature:${k}`, i.id); }
  }
  for (const method of ['max', 'add']) {
    for (const i of ordered.filter(x => x.mergeMethod === method)) {
      for (const [k, amount] of Object.entries(i.grants?.limits || {})) {
        const now = Number.isInteger(limits[k]) ? limits[k] : valueOf(k);
        if (now === UNLIMITED) { limits[k] = UNLIMITED; continue; }
        const next = method === 'add' ? now + amount * (i.quantity || 1) : Math.max(now, amount);
        if (next !== now) note(`limit:${k}`, i.id);
        limits[k] = next;
      }
    }
  }
  return { features, limits, sources };
}

/**
 * May this billing account hold `quantity` of this add-on version now?
 * @param ctx { partnerType, addOn, version, eligibility[], dependencies[], plan { id, rank }, cohortIds[], held[] (live or pending instances: { addOnId, quantity }) }
 * → { ok: true } or { ok: false, error, … }. Deny rules win over allow rules; with no allow rule, everyone not denied is allowed.
 */
export function checkEligibility({ partnerType, addOn, version, eligibility = [], dependencies = [], plan = null, cohortIds = [], held = [], quantity = 1, at = new Date() }) {
  const no = (error, extra = {}) => ({ ok: false, error, ...extra });
  if (!addOn.partnerTypes.includes(partnerType)) return no('addon_not_for_partner_type');
  if (addOn.status !== 'active' || version.status !== 'approved') return no('addon_not_available');
  if (version.kind === 'metered') return no('addon_kind_not_supported');
  if (version.effectiveFrom && new Date(version.effectiveFrom) > at) return no('addon_not_available', { from: new Date(version.effectiveFrom).toISOString() });
  if (version.effectiveTo && new Date(version.effectiveTo) <= at) return no('addon_not_available');
  const matches = (r) => (r.kind === 'plan' ? plan?.id === r.refId
    : r.kind === 'cohort' ? cohortIds.includes(r.refId)
      : r.kind === 'min_plan_rank' ? (plan?.rank ?? 0) >= r.value
        : r.kind === 'max_plan_rank' ? (plan?.rank ?? 0) <= r.value : false);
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
