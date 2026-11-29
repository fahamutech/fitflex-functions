// Partner plans · P1 foundation (PARTNER_PLANS): who is billed and what a plan allows.
// Pure helpers, no I/O. Design: parent repo docs/plans/partner-monetisation-assessment-2026-11-29.md.
//
// P1 computes entitlements and reports them. Nothing reads them to refuse a request.

/** The kinds of partner a plan can be for. Other kinds (organizers, companies) are added here later. */
export const PARTNER_TYPES = Object.freeze(['gym', 'trainer', 'vendor']);

/** Which kind of partner each signed-in user type acts for. */
export const PARTNER_TYPE_OF_ROLE = Object.freeze({
  gym_operator: 'gym', gym_staff: 'gym', trainer: 'trainer', vendor: 'vendor', vendor_staff: 'vendor',
});
export const PARTNER_PLAN_ROLES = Object.freeze(Object.keys(PARTNER_TYPE_OF_ROLE));

/** Who is billed for each kind of partner (owner decision D-1, 2026-11-29). */
export const SUBJECT_TYPE_OF_PARTNER_TYPE = Object.freeze({ gym: 'gym_owner', trainer: 'trainer', vendor: 'vendor' });
export const SUBJECT_TYPES = Object.freeze(Object.values(SUBJECT_TYPE_OF_PARTNER_TYPE));
export const PARTNER_TYPE_OF_SUBJECT_TYPE = Object.freeze(
  Object.fromEntries(Object.entries(SUBJECT_TYPE_OF_PARTNER_TYPE).map(([partner, subject]) => [subject, partner])),
);

export const SUBSCRIPTION_STATUSES = Object.freeze(['trialing', 'active', 'past_due', 'grace', 'cancelled', 'expired']);
/** Statuses in which the subscription's plan still applies (a late payer keeps the plan until the grace ends). */
export const LIVE_SUBSCRIPTION_STATUSES = Object.freeze(['trialing', 'active', 'past_due', 'grace']);

export const WILDCARD = '*';
export const UNLIMITED = -1;
const KEY = /^[a-z0-9_.]{1,80}$/;
const usableKey = k => k === WILDCARD || KEY.test(k);

/**
 * Entitlements as stored on a plan version, in a known shape. Anything unreadable is dropped, so a
 * malformed row grants nothing rather than something (fail closed).
 * → { features: { key: boolean }, limits: { key: whole number, -1 = unlimited } }
 */
export function normaliseEntitlements(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = null; }
  }
  const features = {};
  const limits = {};
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value.features && typeof value.features === 'object' ? value.features : {})) {
      if (usableKey(k) && typeof v === 'boolean') features[k] = v;
    }
    for (const [k, v] of Object.entries(value.limits && typeof value.limits === 'object' ? value.limits : {})) {
      if (usableKey(k) && Number.isInteger(v) && v >= UNLIMITED) limits[k] = v;
    }
  }
  return { features, limits };
}

const parseJson = (v) => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return undefined; }
};

/** Is this override in force at `now`? Approved, started, not expired, not revoked. */
export function overrideIsLive(o, now = new Date()) {
  if (!o || !o.approvedAt || !o.approvedBy || o.revokedAt) return false;
  if (o.startsAt && new Date(o.startsAt) > now) return false;
  if (o.expiresAt && new Date(o.expiresAt) <= now) return false;
  return true;
}

/**
 * What a billing account may do: the plan version's entitlements, then each live override, which
 * REPLACES the value for its key (it can raise or lower). `sources` says where each overridden key
 * came from, so support can explain an answer. (Add-ons will merge in between the two: see the
 * assessment, §8A.3. P1 has none.)
 */
export function mergeEntitlements(planEntitlements, overrides = [], now = new Date()) {
  const base = normaliseEntitlements(planEntitlements);
  const features = { ...base.features };
  const limits = { ...base.limits };
  const sources = {};
  for (const o of overrides) {
    if (!overrideIsLive(o, now)) continue;
    const [kind, key] = String(o.key || '').split(':');
    const value = parseJson(o.value);
    if (!key || !KEY.test(key)) continue;
    if (kind === 'feature' && typeof value === 'boolean') {
      features[key] = value;
      sources[`feature:${key}`] = { source: 'override', overrideId: o.id };
    } else if (kind === 'limit' && Number.isInteger(value) && value >= UNLIMITED) {
      limits[key] = value;
      sources[`limit:${key}`] = { source: 'override', overrideId: o.id };
    }
  }
  return { features, limits, sources };
}

/** Is a feature on? The key itself, else the plan's "*", else no. */
export function hasFeature(entitlements, key) {
  const f = entitlements?.features || {};
  if (typeof f[key] === 'boolean') return f[key];
  return f[WILDCARD] === true;
}

/** A limit: Infinity when unlimited, else the number; 0 when the plan says nothing (fail closed). */
export function limitOf(entitlements, key) {
  const l = entitlements?.limits || {};
  const v = Number.isInteger(l[key]) ? l[key] : Number.isInteger(l[WILDCARD]) ? l[WILDCARD] : 0;
  return v === UNLIMITED ? Infinity : v;
}

/** The version of a plan in force at `now`: approved, started, not ended; the newest when several. */
export function currentVersionOf(versions, now = new Date()) {
  return (versions || [])
    .filter(v => v.status === 'approved' && v.effectiveFrom && new Date(v.effectiveFrom) <= now
      && (!v.effectiveTo || new Date(v.effectiveTo) > now))
    .sort((a, b) => b.version - a.version)[0] || null;
}
