// Partner monetisation · P2 Commercial Management: the rules, as pure functions (no I/O).
// Design: parent repo docs/plans/partner-monetisation-assessment-2026-11-29.md §8B.
//
// Nothing here charges or refuses anything. These rules say what a partner's commercial access IS
// and where each part of it came from; P3 decides what to do with that.
import { normaliseEntitlements, overrideIsLive, LIVE_SUBSCRIPTION_STATUSES, WILDCARD, UNLIMITED } from './partner-plans.mjs';
import { applyAddOns } from './partner-addons.mjs';

export const REQUEST_KINDS = Object.freeze([
  'plan_version_publish', 'plan_version_retire', 'plan_retire',
  'subscription_grant', 'subscription_extend', 'subscription_cancel',
  'arrangement_create', 'arrangement_end',
  'override_grant', 'override_revoke',
  'cohort_member_add', 'cohort_member_remove',
  'billing_owner_set', 'launch_date_set',
  'feature_change', 'default_plan_set', 'arrangement_amend',
  // P3: shadow enforcement rules and approved commercial dates.
  'enforcement_rule_set', 'enforcement_rule_end', 'commercial_date_set',
]);
export const REQUEST_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'withdrawn']);
export const COHORT_KINDS = Object.freeze(['founding', 'existing', 'pilot', 'early_adopter', 'strategic', 'standard', 'custom']);
export const ARRANGEMENT_KINDS = Object.freeze(['plan_grant', 'grandfather', 'feature_grant', 'fee_exemption', 'discount']);
/**
 * What an arrangement's period is counted from (owner decision L-10, 2026-11-30):
 *   fixed              an explicitly agreed date
 *   registration       the day the partner's account was created (User.createdAt)
 *   verification       the day their verification (KYC) was approved
 *   activation         the day they became operational — the preferred reference for onboarding offers. No single
 *                      field in the system says this, so it is an approved PartnerCommercialDate record.
 *   commercial_launch  the approved commercial launch date
 *   onboarding         P2 name, kept for arrangements approved before P3: it meant the registration date and still
 *                      does. New arrangements cannot use it; they name the date they mean.
 * A date that is not known is never replaced by another one: the arrangement waits.
 */
export const START_BASES = Object.freeze(['fixed', 'registration', 'verification', 'activation', 'commercial_launch', 'onboarding']);
export const NEW_START_BASES = Object.freeze(START_BASES.filter(b => b !== 'onboarding'));
export const COMMERCIAL_DATE_KINDS = Object.freeze(['activation', 'commercial_start']);
/** What a fee exemption or discount can apply to. Nothing raises these charges yet. */
export const CHARGE_KINDS = Object.freeze(['plan', 'addon', 'usage', 'one_time']);
/** Subscriptions FitFlex gives rather than sells. Their end date is binding without any job. */
export const GRANTED_SOURCES = Object.freeze(['comp', 'promo', 'grandfathered']);
export const BILLING_PERIODS = Object.freeze(['monthly', 'quarterly', 'annual']);
export const FEATURE_CATEGORIES = Object.freeze(['capacity', 'operations', 'engagement', 'sales', 'presence', 'coaching', 'insight', 'other']);

const DAY_MS = 86_400_000;
const KEY = /^[a-z0-9_.]{1,80}$/;
const date = v => (v == null ? null : new Date(v));
const addDays = (d, n) => new Date(d.getTime() + n * DAY_MS);
const iso = v => (v == null ? null : new Date(v).toISOString());

/**
 * Does this subscription decide the plan at `now`?
 * - only live statuses;
 * - not before it starts (a grant scheduled for later);
 * - a granted subscription (comp, promo, grandfathered) stops at its end date by itself, so access
 *   never outlives what was approved even though no lifecycle job exists yet.
 */
export function subscriptionApplies(sub, now = new Date()) {
  if (!sub || !LIVE_SUBSCRIPTION_STATUSES.includes(sub.status)) return false;
  if (sub.currentPeriodStart && date(sub.currentPeriodStart) > now) return false;
  if (GRANTED_SOURCES.includes(sub.source) && sub.currentPeriodEnd && date(sub.currentPeriodEnd) <= now) return false;
  return true;
}

/**
 * When an arrangement runs for one partner.
 *   fixed              from startsAt
 *   onboarding         from the day the partner's account was created, plus the offset
 *   commercial_launch  from the commercial launch date, plus the offset; not started while no date is set
 * It ends at the earlier of endsAt and start + durationDays (either may be absent).
 * → { startsAt: Date|null, endsAt: Date|null, waitingFor: null|'commercial_launch_date'|'onboarding_date' }
 */
export function arrangementWindow(a, dates = {}) {
  // `onboardedAt` is the P2 name for the registration date; both are accepted.
  const registeredAt = dates.registeredAt ?? dates.onboardedAt ?? null;
  const from = {
    onboarding: [registeredAt, 'onboarding_date'], registration: [registeredAt, 'registration_date'],
    verification: [dates.verifiedAt ?? null, 'verification_date'], activation: [dates.activatedAt ?? null, 'activation_date'],
    commercial_launch: [dates.launchDate ?? null, 'commercial_launch_date'],
  }[a.startBasis];
  let start = null;
  let waitingFor = null;
  if (from) {
    // Not known means not started. No other date stands in for it.
    if (from[0]) start = addDays(date(from[0]), a.startOffsetDays || 0);
    else waitingFor = from[1];
  } else {
    start = date(a.startsAt);
  }
  const ends = [];
  if (a.endsAt) ends.push(date(a.endsAt));
  if (start && a.durationDays) ends.push(addDays(start, a.durationDays));
  const end = ends.length ? new Date(Math.min(...ends.map(d => d.getTime()))) : null;
  return { startsAt: start, endsAt: end, waitingFor };
}

export function arrangementIsLive(a, window, now = new Date()) {
  if (!a || a.status !== 'approved' || !window.startsAt) return false;
  if (window.startsAt > now) return false;
  return !window.endsAt || window.endsAt > now;
}

export const membershipIsLive = (m, now = new Date()) => date(m.startsAt) <= now && (!m.endsAt || date(m.endsAt) > now);

// ── Validation ────────────────────────────────────────────────────────────────

/**
 * Check a plan version's entitlements against the feature registry.
 * Errors stop a draft being saved or published; warnings are shown to the maker and the approver.
 * → { errors: [{ code, key }], warnings: [{ code, key }] }
 */
export function validateEntitlements(raw, registry, partnerType, { forPublish = false } = {}) {
  const errors = [];
  const warnings = [];
  let value = raw;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { value = null; } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { errors: [{ code: 'entitlements_invalid', key: null }], warnings };
  const byKey = new Map(registry.map(f => [f.key, f]));
  const features = value.features && typeof value.features === 'object' && !Array.isArray(value.features) ? value.features : {};
  const limits = value.limits && typeof value.limits === 'object' && !Array.isArray(value.limits) ? value.limits : {};
  const check = (key, kind, v) => {
    if (key === WILDCARD) {
      if (kind === 'boolean' ? v !== true : v !== UNLIMITED) errors.push({ code: 'wildcard_value_invalid', key });
      warnings.push({ code: 'wildcard_in_use', key: kind === 'boolean' ? 'features.*' : 'limits.*' });
      return;
    }
    const f = byKey.get(key);
    if (!KEY.test(key) || !f) return void errors.push({ code: 'feature_unknown', key });
    if (f.entitlementType !== kind) return void errors.push({ code: kind === 'boolean' ? 'feature_is_a_limit' : 'feature_is_not_a_limit', key });
    if (!f.partnerTypes.includes(partnerType)) return void errors.push({ code: 'feature_not_for_partner_type', key });
    if (kind === 'boolean' && typeof v !== 'boolean') return void errors.push({ code: 'feature_value_invalid', key });
    if (kind === 'limit' && !(Number.isInteger(v) && v >= UNLIMITED)) return void errors.push({ code: 'limit_value_invalid', key });
    const granted = kind === 'boolean' ? v === true : v !== 0;
    if (!granted) return;
    if (f.status === 'retired') errors.push({ code: 'feature_retired', key });
    // Something that does not exist yet is never sold.
    if (f.availability !== 'implemented') (forPublish ? errors : warnings).push({ code: 'feature_not_available', key });
  };
  for (const [k, v] of Object.entries(features)) check(k, 'boolean', v);
  for (const [k, v] of Object.entries(limits)) check(k, 'limit', v);
  // A feature that is on needs what it depends on.
  const on = (key) => {
    const f = byKey.get(key);
    if (!f) return false;
    if (f.entitlementType === 'boolean') return typeof features[key] === 'boolean' ? features[key] : (features[WILDCARD] === true && f.defaultAccess === 'included');
    const l = Number.isInteger(limits[key]) ? limits[key] : (Number.isInteger(limits[WILDCARD]) && f.defaultAccess === 'included' ? limits[WILDCARD] : (f.defaultLimit ?? 0));
    return l !== 0;
  };
  for (const f of registry) {
    if (!f.partnerTypes.includes(partnerType) || !on(f.key)) continue;
    for (const dep of f.dependsOn || []) if (!on(dep)) errors.push({ code: 'dependency_missing', key: f.key, needs: dep });
  }
  return { errors, warnings };
}

/** Structured terms of an arrangement, by kind. → { terms } | { error, field } */
export function normaliseArrangementTerms(kind, raw) {
  const t = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const charges = (v) => {
    const all = v === undefined || v === 'all' ? [...CHARGE_KINDS] : v;
    return Array.isArray(all) && all.length && all.every(c => CHARGE_KINDS.includes(c)) ? [...new Set(all)] : null;
  };
  if (kind === 'plan_grant' || kind === 'grandfather') {
    return typeof t.planVersionId === 'string' && t.planVersionId ? { terms: { planVersionId: t.planVersionId } } : { error: 'invalid_terms', field: 'planVersionId' };
  }
  if (kind === 'feature_grant') {
    const features = {};
    const limits = {};
    for (const [k, v] of Object.entries(t.features && typeof t.features === 'object' ? t.features : {})) {
      if (!KEY.test(k) || v !== true) return { error: 'invalid_terms', field: `features.${k}` };
      features[k] = true;
    }
    for (const [k, v] of Object.entries(t.limits && typeof t.limits === 'object' ? t.limits : {})) {
      if (!KEY.test(k) || !Number.isInteger(v) || v < UNLIMITED || v === 0) return { error: 'invalid_terms', field: `limits.${k}` };
      limits[k] = v;
    }
    if (!Object.keys(features).length && !Object.keys(limits).length) return { error: 'invalid_terms', field: 'features' };
    return { terms: { features, limits } };
  }
  if (kind === 'fee_exemption') {
    const c = charges(t.charges);
    return c ? { terms: { charges: c } } : { error: 'invalid_terms', field: 'charges' };
  }
  if (kind === 'discount') {
    const c = charges(t.charges);
    if (!c) return { error: 'invalid_terms', field: 'charges' };
    if (!(Number.isInteger(t.percent) && t.percent >= 1 && t.percent <= 100)) return { error: 'invalid_terms', field: 'percent' };
    return { terms: { percent: t.percent, charges: c } };
  }
  return { error: 'invalid_terms', field: 'kind' };
}

// ── Resolution ────────────────────────────────────────────────────────────────

const moreGenerous = (a, b) => (a === UNLIMITED || b === UNLIMITED ? UNLIMITED : Math.max(a, b));
const lower = (a, b) => (a === UNLIMITED ? false : b === UNLIMITED ? true : a < b);

/**
 * A partner's commercial access at `now`, with the source of every part of it.
 *
 * Order (deterministic; the same inputs always give the same answer):
 *  1. Plan. Candidates: the account's own subscription when it applies, and every live plan_grant /
 *     grandfather arrangement. The plan with the highest rank wins, so a commitment is never undercut
 *     by a lesser grant. Ties: own subscription, then an account arrangement, then cohort arrangements
 *     by cohort priority (higher first), then the earliest approval, then id. No candidate: the default plan.
 *  2. feature_grant arrangements add to the plan: a feature is on if any grants it; a limit is the
 *     larger value (unlimited wins).
 *  3. Approved live overrides REPLACE the value of their key. Two live overrides for one key: the
 *     latest approval wins and a conflict is reported.
 * The plan wildcard "*" covers only registry features whose defaultAccess is "included" (what partners
 * could already do). A feature registered as "excluded" must be named to be granted, so a new premium
 * feature never arrives through the wildcard.
 *
 * @param input.previewVersion  a draft version to preview in place of the chosen plan (changes nothing)
 */
export function resolveCommercial({
  partnerType, defaultPlan, subscription = null, arrangements = [], overrides = [], registry = [], now = new Date(), previewVersion = null, addOns = [],
}) {
  const conflicts = [];
  const candidates = [];
  if (subscription && subscriptionApplies(subscription.row, now) && subscription.plan?.partnerType === partnerType) {
    candidates.push({ order: 0, source: 'subscription', id: subscription.row.id, plan: subscription.plan, version: subscription.version, priority: 0, approvedAt: null });
  }
  const live = arrangements.filter(a => arrangementIsLive(a.row, a.window, now));
  for (const a of live) {
    if ((a.row.kind === 'plan_grant' || a.row.kind === 'grandfather') && a.plan?.partnerType === partnerType) {
      candidates.push({
        order: a.row.scope === 'account' ? 1 : 2, source: 'arrangement', id: a.row.id, plan: a.plan, version: a.version,
        priority: a.cohort?.priority ?? 0, approvedAt: date(a.row.approvedAt), cohortId: a.row.cohortId ?? null, protected: a.row.protected === true || a.cohort?.protected === true,
      });
    }
  }
  candidates.sort((x, y) => (y.plan.rank - x.plan.rank) || (x.order - y.order) || (y.priority - x.priority)
    || ((x.approvedAt?.getTime() ?? 0) - (y.approvedAt?.getTime() ?? 0)) || String(x.id).localeCompare(String(y.id)));
  const chosen = candidates[0] || (defaultPlan ? { source: 'default', id: null, plan: defaultPlan.plan, version: defaultPlan.version } : null);
  if (!chosen) return { error: 'plan_catalogue_unavailable' };
  if (new Set(candidates.map(c => c.version.id)).size > 1) {
    conflicts.push({ code: 'several_plans_apply', chosen: { source: chosen.source, id: chosen.id }, others: candidates.slice(1).map(c => ({ source: c.source, id: c.id, plan: c.plan.key })) });
  }
  const preview = previewVersion && previewVersion.plan?.partnerType === partnerType ? previewVersion : null;
  const baseVersion = preview ? preview.version : chosen.version;
  const base = normaliseEntitlements(baseVersion.entitlements);
  const planSource = preview ? { source: 'preview', id: preview.version.id } : { source: chosen.source === 'default' ? 'default_plan' : chosen.source, id: chosen.id };

  // 2. Grants, lowest precedence first so the answer names the strongest source.
  const grants = live.filter(a => a.row.kind === 'feature_grant')
    .sort((x, y) => ((x.row.scope === 'account') - (y.row.scope === 'account')) || ((x.cohort?.priority ?? 0) - (y.cohort?.priority ?? 0))
      || (date(y.row.approvedAt) - date(x.row.approvedAt)) || String(x.row.id).localeCompare(String(y.row.id)));
  const grantedFeature = new Map();
  const grantedLimit = new Map();
  for (const g of grants) {
    const prot = g.row.protected === true || g.cohort?.protected === true;
    for (const k of Object.keys(g.row.terms?.features || {})) grantedFeature.set(k, { id: g.row.id, protected: prot || grantedFeature.get(k)?.protected === true });
    for (const [k, v] of Object.entries(g.row.terms?.limits || {})) {
      const prev = grantedLimit.get(k);
      const value = prev ? moreGenerous(prev.value, v) : v;
      grantedLimit.set(k, { id: prev && value === prev.value ? prev.id : g.row.id, value, protected: prot || prev?.protected === true });
    }
  }

  // 3. Overrides.
  const liveOverrides = new Map();
  for (const o of overrides.filter(x => overrideIsLive(x, now))) {
    const prev = liveOverrides.get(o.key);
    if (prev) conflicts.push({ code: 'several_overrides_for_key', key: o.key, overrideIds: [prev.id, o.id].sort() });
    if (!prev || date(o.approvedAt) > date(prev.approvedAt) || (+date(o.approvedAt) === +date(prev.approvedAt) && String(o.id) > String(prev.id))) liveOverrides.set(o.key, o);
  }
  const overrideValue = (o) => { let v = o.value; if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = undefined; } } return v; };

  const features = { ...base.features };
  const limits = { ...base.limits };
  const sources = {};
  for (const [k, g] of grantedFeature) { features[k] = true; sources[`feature:${k}`] = { source: 'arrangement', id: g.id, ...(g.protected ? { protected: true } : {}) }; }
  for (const [k, g] of grantedLimit) {
    const planValue = Number.isInteger(base.limits[k]) ? base.limits[k] : Number.isInteger(base.limits[WILDCARD]) ? base.limits[WILDCARD] : 0;
    limits[k] = moreGenerous(planValue, g.value);
    if (limits[k] !== planValue) sources[`limit:${k}`] = { source: 'arrangement', id: g.id, ...(g.protected ? { protected: true } : {}) };
  }
  let addOnSteps = {};
  // 2b. Add-ons the partner holds (P4b) add to the plan and the grants: a feature is on, a limit grows or is
  // raised. They never take anything away. Overrides (step 3) are still applied after them.
  if (addOns.length) {
    const byKey = new Map(registry.map(f => [f.key, f]));
    const before = (k) => {
      if (Number.isInteger(base.limits[k])) return base.limits[k];
      const f = byKey.get(k);
      if (Number.isInteger(base.limits[WILDCARD]) && f?.defaultAccess === 'included') return base.limits[WILDCARD];
      return f?.defaultLimit ?? 0;
    };
    const merged = applyAddOns({ features, limits }, addOns, before);
    Object.assign(features, merged.features);
    Object.assign(limits, merged.limits);
    Object.assign(sources, merged.sources);
    addOnSteps = merged.steps;
  }
  // An approved override still has the last word (P2). When it lowers something a held add-on gives, that is shown as a
  // conflict (P4c slice 0), so nobody pays for an add-on an override silently takes away; the override is not undone.
  const lowersAddOn = (key, kind, v) => {
    const src = sources[key];
    if (src?.source !== 'addon') return false;
    const [, k] = key.split(':');
    if (kind === 'feature') return features[k] === true && v === false;
    const now = limits[k];
    return now === UNLIMITED ? v !== UNLIMITED : v !== UNLIMITED && v < now;
  };
  for (const [key, o] of liveOverrides) {
    const [kind, k] = String(key).split(':');
    const v = overrideValue(o);
    if ((kind === 'feature' && typeof v === 'boolean') || (kind === 'limit' && Number.isInteger(v) && v >= UNLIMITED)) {
      if (lowersAddOn(key, kind, v)) conflicts.push({ code: 'override_below_addon', key, overrideId: o.id, addOnInstanceIds: sources[key].instanceIds ?? [] });
    }
    if (kind === 'feature' && typeof v === 'boolean') {
      const floor = protectedFloor(arrangements, k, 'boolean', now);
      if (belowFloor(floor, v, 'boolean')) conflicts.push({ code: 'override_below_protected_commitment', key, overrideId: o.id, arrangementId: floor.arrangementId });
      features[k] = v; sources[key] = { source: 'override', id: o.id };
    } else if (kind === 'limit' && Number.isInteger(v) && v >= UNLIMITED) {
      // Measured against what was PROMISED (protected arrangements only), not against every grant.
      const floor = protectedFloor(arrangements, k, 'limit', now);
      if (belowFloor(floor, v, 'limit')) conflicts.push({ code: 'override_below_protected_commitment', key, overrideId: o.id, arrangementId: floor.arrangementId });
      limits[k] = v; sources[key] = { source: 'override', id: o.id };
    }
  }

  // Every registered feature for this partner type, resolved, with where the answer came from.
  const rows = registry.filter(f => f.partnerTypes.includes(partnerType) && f.status === 'active').map((f) => {
    const sourceKey = `${f.entitlementType === 'boolean' ? 'feature' : 'limit'}:${f.key}`;
    const src = sources[sourceKey];
    let value; let source;
    if (f.entitlementType === 'boolean') {
      if (src) { value = features[f.key]; source = src; }
      else if (typeof base.features[f.key] === 'boolean') { value = base.features[f.key]; source = { ...planSource, via: 'listed' }; }
      else if (base.features[WILDCARD] === true && f.defaultAccess === 'included') { value = true; source = { ...planSource, via: 'wildcard' }; }
      else { value = false; source = { source: 'not_included', id: null }; }
    } else if (src) { value = limits[f.key]; source = src; }
    else if (Number.isInteger(base.limits[f.key])) { value = base.limits[f.key]; source = { ...planSource, via: 'listed' }; }
    else if (Number.isInteger(base.limits[WILDCARD]) && f.defaultAccess === 'included') { value = base.limits[WILDCARD]; source = { ...planSource, via: 'wildcard' }; }
    else { value = f.defaultLimit ?? 0; source = { source: 'registry_default', id: null }; }
    return {
      key: f.key, nameEn: f.nameEn, nameSw: f.nameSw ?? null, category: f.category, type: f.entitlementType, unit: f.unit ?? null,
      value, unlimited: f.entitlementType === 'limit' && value === UNLIMITED, source, availability: f.availability, releaseFlag: f.releaseFlag ?? null,
    };
  });

  const terms = live.filter(a => a.row.kind === 'fee_exemption' || a.row.kind === 'discount').map(a => ({
    arrangementId: a.row.id, kind: a.row.kind, terms: a.row.terms, scope: a.row.scope, cohortId: a.row.cohortId ?? null,
    startsAt: iso(a.window.startsAt), endsAt: iso(a.window.endsAt), protected: a.row.protected === true || a.cohort?.protected === true,
  }));

  return {
    plan: chosen.plan, version: chosen.version, planSource: { source: chosen.source === 'default' ? 'default_plan' : chosen.source, id: chosen.id },
    isDefaultPlan: chosen.source === 'default',
    subscription: chosen.source === 'subscription' ? subscription.row : null,
    preview: preview ? { planKey: preview.plan.key, version: preview.version.version, versionId: preview.version.id } : null,
    entitlements: { features, limits }, sources, features: rows, commercialTerms: terms, conflicts,
    // Every add-on step behind a value ("plan 5, raised to 40, +3×10"), for attribution.
    addOnSteps,
    addOns: addOns.map(a => ({ instanceId: a.id, addOnId: a.addOnId, addOnKey: a.addOnKey ?? null, quantity: a.quantity, mergeMethod: a.mergeMethod, grants: a.grants })),
  };
}

/** Field-by-field difference between two plan versions, for the compare view. */
export function compareVersions(a, b, registry = []) {
  const ea = normaliseEntitlements(a.entitlements);
  const eb = normaliseEntitlements(b.entitlements);
  const names = new Map(registry.map(f => [f.key, f.nameEn]));
  const fields = ['priceTzs', 'currency', 'billingPeriod', 'trialDays', 'graceDays']
    .filter(f => (a[f] ?? null) !== (b[f] ?? null)).map(f => ({ field: f, a: a[f] ?? null, b: b[f] ?? null }));
  const diff = (x, y, kind) => [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()
    .filter(k => (x[k] ?? null) !== (y[k] ?? null))
    .map(k => ({ kind, key: k, name: names.get(k) ?? null, a: x[k] ?? null, b: y[k] ?? null }));
  return { fields, entitlements: [...diff(ea.features, eb.features, 'feature'), ...diff(ea.limits, eb.limits, 'limit')] };
}

/**
 * What a partner has been PROMISED for one registry key: the most generous value among live protected
 * arrangements (their own, or their cohort's). Feature grants count for what they name; a protected plan
 * grant counts for what its plan version names. null = nothing is promised for this key.
 * An ordinary override may not go below this (P2 governance 2.2): changing a promise takes an approved
 * amendment to the arrangement itself, with a supporting document.
 * → null | { value, arrangementId, title }
 */
export function protectedFloor(arrangements, key, type, now = new Date()) {
  let floor = null;
  const offer = (value, a) => {
    if (type === 'boolean' ? value !== true : !Number.isInteger(value)) return;
    if (!floor || (type === 'limit' && lower(floor.value, value))) floor = { value, arrangementId: a.row.id, title: a.row.title };
  };
  for (const a of arrangements) {
    if (!arrangementIsLive(a.row, a.window, now) || !(a.row.protected === true || a.cohort?.protected === true)) continue;
    if (a.row.kind === 'feature_grant') {
      offer(type === 'boolean' ? a.row.terms?.features?.[key] : a.row.terms?.limits?.[key], a);
    } else if ((a.row.kind === 'plan_grant' || a.row.kind === 'grandfather') && a.version) {
      const e = normaliseEntitlements(a.version.entitlements);
      offer(type === 'boolean' ? e.features[key] : e.limits[key], a);
    }
  }
  return floor;
}
/** Is `value` less than what was promised? */
export const belowFloor = (floor, value, type) => Boolean(floor) && (type === 'boolean' ? value === false : lower(value, floor.value));

// ── Shadow enforcement (P3) ────────────────────────────────────────────────────

/** The most any configuration can ask for in this phase. Live enforcement does not exist. */
export const MAX_ENFORCEMENT_MODE = 'shadow';
export const ENFORCEMENT_MODES = Object.freeze(['off', 'shadow']);
export const RULE_SCOPES = Object.freeze(['global', 'partner_type', 'feature', 'cohort', 'account']);
const SCOPE_WEIGHT = Object.freeze({ account: 5, cohort: 4, feature: 3, partner_type: 2, global: 1 });
const ruleIsLive = (r, now) => date(r.startsAt) <= now && (!r.endsAt || date(r.endsAt) > now);

/**
 * How commercial evaluation runs for one partner and one feature.
 *   ceiling  the server setting (PARTNER_PLANS_ENFORCE): off | shadow | enforce. It is a CEILING: no rule can go above it.
 *   rules    approved PartnerEnforcementRule rows.
 * The most specific live rule that matches decides: a partner's own rule, then a cohort's (higher cohort priority
 * first), then the feature's, then the partner type's, then the global one; the later approval wins a tie.
 * Without a rule the ceiling applies. Whatever anyone configures, the answer is never more than "shadow".
 * → { mode: 'off' | 'shadow', ruleId: string | null, ceiling }
 */
export function effectiveMode({ ceiling = 'off', rules = [], partnerType, featureKey, billingAccountId = null, cohorts = [], now = new Date() }) {
  const cap = ceiling === 'off' ? 'off' : MAX_ENFORCEMENT_MODE;
  const priority = new Map(cohorts.map(c => [c.id, c.priority ?? 0]));
  const matching = rules.filter(r => ruleIsLive(r, now) && (
    r.scope === 'global'
    || (r.scope === 'partner_type' && r.partnerType === partnerType && (!r.featureKey || r.featureKey === featureKey))
    || (r.scope === 'feature' && r.featureKey === featureKey && (!r.partnerType || r.partnerType === partnerType))
    || (r.scope === 'cohort' && priority.has(r.cohortId) && (!r.featureKey || r.featureKey === featureKey))
    || (r.scope === 'account' && billingAccountId && r.billingAccountId === billingAccountId && (!r.featureKey || r.featureKey === featureKey))
  )).sort((a, b) => (SCOPE_WEIGHT[b.scope] - SCOPE_WEIGHT[a.scope])
    || ((priority.get(b.cohortId) ?? 0) - (priority.get(a.cohortId) ?? 0))
    || (Number(Boolean(b.featureKey)) - Number(Boolean(a.featureKey)))
    || (date(b.approvedAt) - date(a.approvedAt)) || String(a.id).localeCompare(String(b.id)));
  const rule = matching[0] || null;
  const asked = rule ? rule.mode : cap;
  return { mode: cap === 'off' || asked === 'off' ? 'off' : 'shadow', ruleId: rule?.id ?? null, ceiling };
}

/**
 * What a plan WOULD say about one use of a feature. Nothing acts on the answer.
 *   row       the resolved registry row for the feature (from resolveCommercial `features`)
 *   quantity  for a limit: how many the partner has (stock) or has used this period (flow), counting this one
 * → { outcome, reason, limitValue }
 *   never_gated         this capability is never restricted (check-in, statements, existing orders, …)
 *   within_plan         the plan includes it
 *   protected           the plan alone would not, but an arrangement, cohort or override gives it to this partner
 *   would_restrict      the plan does not include the feature
 *   would_exceed_limit  the plan includes it, up to fewer than the partner has
 */
export function evaluateShadow(row, { neverGated = false, quantity = null } = {}) {
  if (neverGated) return { outcome: 'never_gated', reason: 'never_gated', limitValue: null };
  if (!row) return { outcome: 'unresolved', reason: 'feature_not_resolved', limitValue: null };
  const exempt = row.source?.source === 'arrangement' || row.source?.source === 'override';
  if (row.type === 'boolean') {
    if (row.value === true) return { outcome: exempt ? 'protected' : 'within_plan', reason: exempt ? `granted_by_${row.source.source}` : 'in_plan', limitValue: null };
    return { outcome: 'would_restrict', reason: 'not_in_plan', limitValue: null };
  }
  const limit = row.value;
  if (limit === UNLIMITED) return { outcome: exempt ? 'protected' : 'within_plan', reason: 'unlimited', limitValue: UNLIMITED };
  if (limit === 0) return { outcome: 'would_restrict', reason: 'not_in_plan', limitValue: 0 };
  if (Number.isInteger(quantity) && quantity > limit) return { outcome: 'would_exceed_limit', reason: 'over_limit', limitValue: limit };
  return { outcome: exempt ? 'protected' : 'within_plan', reason: 'within_limit', limitValue: limit };
}

/** The calendar day in Dar es Salaam (UTC+3, no daylight saving), as YYYY-MM-DD. */
export const eatDay = (at = new Date()) => new Date(date(at).getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
