// Flexi (AI-2A) · product truth: ONE place that decides what Flexi may say or do about a product area, for whom.
// Pure, no I/O. docs/ai/flexi-ai2a-knowledge-foundation.md §5.
//
// It combines things that already exist and decides nothing a business service decides:
//   - the product's classification (Product & Operations own it; the register below is reviewed code);
//   - the runtime controls that already gate the product (src/shared/feature-flags.mjs), read through
//     runtime-controls.mjs and passed in as plain booleans;
//   - who is asking (the verified session, never anything a model or a request body says);
//   - pilot membership and the answer of the business service that owns eligibility (passed in, never recomputed);
//   - the state of the knowledge article being used.
//   - whether the BUSINESS has confirmed the product is commercially ready (owner decision 2.1). That a product is
//     built and switched on is Engineering's reading; it does not make it commercially ready;
// Every input can only REMOVE permission. Nothing here, and nothing an administrator configures, can turn a
// capability on: a published article about a product whose switch is off is not shown.
// Whatever is unknown is refused, and every refusal carries machine-readable reason codes.

export const CLASSIFICATIONS = Object.freeze(['LIVE', 'PILOT', 'INTERNAL_TESTING', 'DEVELOPMENT', 'DISABLED', 'PLANNED', 'RETIRED', 'UNKNOWN']);

/** What Flexi can be asked to do about a product, from least to most sensitive. */
export const PERMISSIONS = Object.freeze(['explain', 'recommend', 'show', 'direct', 'retrieve_personal', 'initiate_action']);

export const REASONS = Object.freeze({
  PRODUCT_UNKNOWN: 'product_unknown',
  PERMISSION_UNKNOWN: 'permission_unknown',
  CLASSIFICATION_UNKNOWN: 'classification_unknown',
  PRODUCT_NOT_LIVE: 'product_not_live',
  PRODUCT_RETIRED: 'product_retired',
  PILOT_NOT_ELIGIBLE: 'pilot_not_eligible',
  INTERNAL_ONLY: 'internal_only',
  ENVIRONMENT_NOT_ALLOWED: 'environment_not_allowed',
  RUNTIME_CONTROL_OFF: 'runtime_control_off',
  RUNTIME_CONTROL_UNKNOWN: 'runtime_control_unknown',
  PERMISSION_NOT_OFFERED: 'permission_not_offered',
  SIGN_IN_REQUIRED: 'sign_in_required',
  ROLE_NOT_ALLOWED: 'role_not_allowed',
  ACTIONS_DISABLED: 'actions_disabled',
  ELIGIBILITY_NOT_CONFIRMED: 'eligibility_not_confirmed',
  ELIGIBILITY_REFUSED: 'eligibility_refused',
  COMMERCIALLY_UNAVAILABLE: 'commercially_unavailable',
  BUSINESS_UNCONFIRMED: 'business_unconfirmed',
  BUSINESS_DECLINED: 'business_declined',
  CONFIDENTIAL_CONTENT: 'confidential_content',
  CAPABILITY_UNKNOWN: 'capability_unknown',
  KNOWLEDGE_NOT_SERVABLE: 'knowledge_not_servable',
  KNOWLEDGE_PRODUCT_MISMATCH: 'knowledge_product_mismatch',
});

export const ENVIRONMENTS = Object.freeze(['production', 'uat', 'test', 'development']);
/**
 * Business confirmation (owner decision 2.1), separate from the engineering classification:
 *   unconfirmed  nobody in the business has confirmed it: Flexi may explain it in general terms and point to it, but
 *                does not recommend it, show its offers, or start anything, and does not serve commercial content
 *   confirmed    confirmed by the named owner, for all permissions or for the ones listed in `confirmedFor`
 *   declined     the business has said it is not on offer: nothing
 * It can only take away. A confirmed product whose switch is off is still off.
 */
export const CONFIRMATION_STATES = Object.freeze(['unconfirmed', 'confirmed', 'declined']);
/**
 * Granular business confirmation (owner decision AI-2C 2.1). A level is a NAME for a set of the six capability
 * permissions, so the business can confirm a product "for education only" or "for discovery" in one word. It is
 * not a second authorisation system: it is read by `confirmationOf` into the same `covers(permission)` answer that
 * `confirmedFor` gives, and everything else (classification, runtime controls, sign-in, role, eligibility, commercial
 * restrictions, the product's own `permissions` list) is decided exactly as before and can still refuse.
 *   restricted     nothing
 *   educational    explain, direct
 *   discovery      + recommend, show
 *   personalised   + retrieve_personal
 *   transactional  + initiate_action
 * A level counts only on a `confirmed` entry. A confirmed entry that records a level is held to it for EVERY
 * permission; an entry without one behaves as it always has. No entry in the shipped register records a level.
 * A level of `educational` (or `restricted`) never releases commercially sensitive content by itself: that needs
 * `commercialContent: true` recorded on the same entry, a separate decision (AI-2D4, owner brief §7).
 */
export const CONFIRMATION_LEVELS = Object.freeze({
  restricted: Object.freeze([]),
  educational: Object.freeze(['explain', 'direct']),
  discovery: Object.freeze(['explain', 'direct', 'recommend', 'show']),
  personalised: Object.freeze(['explain', 'direct', 'recommend', 'show', 'retrieve_personal']),
  transactional: Object.freeze(['explain', 'direct', 'recommend', 'show', 'retrieve_personal', 'initiate_action']),
});
export const CONFIRMATION_LEVEL_NAMES = Object.freeze(Object.keys(CONFIRMATION_LEVELS));
/** What an unconfirmed product is held back from: recommendations, offers and transactions. */
export const NEEDS_CONFIRMATION = Object.freeze(['recommend', 'show', 'initiate_action']);
/** What Flexi may still do about a retired product, and only when its register entry says so. */
const RETIRED_CEILING = Object.freeze(['explain', 'direct']);
const STAFF_ROLES = Object.freeze(['admin']);
/** The most a classification allows, before anything else is looked at. */
const CEILING = Object.freeze({
  LIVE: PERMISSIONS,
  PILOT: PERMISSIONS,                 // only for people in the pilot
  INTERNAL_TESTING: PERMISSIONS,      // only for staff, never in production
  DEVELOPMENT: [], DISABLED: [], PLANNED: [], RETIRED: [], UNKNOWN: [],
});

/**
 * The product register. One entry per product area Flexi can talk about:
 *   classification   one of CLASSIFICATIONS (owned by Product & Operations; changed by a reviewed change, AI-2C adds a view)
 *   controls         runtime controls that must ALL be on, by the names in runtime-controls.mjs
 *   permissions      what Flexi may do here at most, when everything else allows it
 *   personalRoles    session roles that may see their own data here
 *   eligibility      true when a business service decides per person / per gym; its answer must be passed in
 *   commercial       true when an offer only exists where a commercial agreement does (e.g. a partner gym)
 *   confirmation     { status, confirmedFor?, by?, at?, evidence? }: the business's own confirmation (see above).
 *                    Missing = unconfirmed.
 *   discontinuation  for a RETIRED product: { explain: true, alternatives: [productKey] } when the business has
 *                    approved saying that it has ended and what to use instead. Without it nothing is said.
 *
 * AI-2A hardening (owner decisions of the AI-2B authorisation): every classification below is PROVISIONAL and every
 * product is business-unconfirmed, except `support`, whose destination the owner approved (AI-1C decision 1.6).
 * The register for Product & Operations to complete is docs/ai/flexi-product-confirmation-register.md.
 *
 * The classifications below are ENGINEERING'S READING of the code on release-candidate 30d4270 (24 Dec 2026), to be
 * confirmed by Product & Operations before any of it is used with customers. "DISABLED" means its switch is off in
 * live today; a switch that is on in live is still only LIVE here once Product confirms it.
 */
export const PRODUCT_REGISTER = Object.freeze({
  company_info: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  support: {
    classification: 'LIVE', controls: [], permissions: ['explain', 'direct'],
    confirmation: { status: 'confirmed', by: 'Product owner', at: '2026-12-24', evidence: 'AI-1C decision 1.6: the /support page is the approved support destination' },
  },
  registration: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  platform_pass: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'show', 'direct', 'retrieve_personal'], personalRoles: ['member'] },
  gym_discovery: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'show', 'direct'] },
  gym_access: { classification: 'LIVE', controls: [], permissions: ['explain', 'show', 'direct', 'retrieve_personal'], personalRoles: ['member'], eligibility: true, commercial: true },
  check_in: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct', 'retrieve_personal'], personalRoles: ['member'], eligibility: true, commercial: true },
  // The aggregator (AzamPay) is one thing, the instruments a customer can pay with are another, and neither is on
  // offer until money is actually collected live: a sandbox integration is not a payment service (owner decision 2.4).
  payments: { classification: 'LIVE', controls: ['AZAMPAY_PAYMENTS', 'AZAMPAY_LIVE_COLLECTION'], permissions: ['explain', 'direct', 'retrieve_personal'], personalRoles: ['member', 'trainer', 'gym_operator', 'vendor'] },
  refunds: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  trainers: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'show', 'direct', 'retrieve_personal'], personalRoles: ['member', 'trainer'] },
  marketplace: { classification: 'LIVE', controls: [], permissions: ['explain', 'show', 'direct', 'retrieve_personal'], personalRoles: ['member', 'trainer', 'gym_operator', 'vendor'] },
  activities: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct', 'retrieve_personal'], personalRoles: ['member'] },
  events: { classification: 'LIVE', controls: ['EVENTS_MODULE'], permissions: ['explain', 'show', 'direct', 'retrieve_personal'], personalRoles: ['member'] },
  gym_custom_passes: { classification: 'LIVE', controls: ['GYM_CUSTOM_PASSES'], permissions: ['explain', 'show', 'direct'], commercial: true },
  corporate_wellness: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  gym_owner_tools: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  vendor_tools: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  privacy: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  terms: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  // Built, switch off in live.
  // REWARDS_PROGRAMME is one read-only yes/no handed in at start-up (runtime-controls.mjs `rewardsOn`). It can only
  // take away: the entry stays DISABLED and unconfirmed, so a switch that is on still makes nothing available.
  rewards: { classification: 'DISABLED', controls: ['REWARDS_PROGRAMME'], permissions: ['explain', 'direct', 'retrieve_personal'], personalRoles: ['member'] },
  gym_directory: { classification: 'DISABLED', controls: ['GYM_DIRECTORY'], permissions: ['explain', 'show', 'direct'] },
  partner_plans: { classification: 'DISABLED', controls: ['PARTNER_PLANS'], permissions: ['explain', 'direct'] },
  programmes: { classification: 'DISABLED', controls: ['PROGRAMMES_CATALOGUE'], permissions: ['explain', 'direct'] },
  // Not a product in the code. FitFlex is exploring insurance and wellness partnerships (owner decision 2.5):
  // planned and commercially unconfirmed, so nothing is said about benefits, cover, eligibility or partners.
  insurance: { classification: 'PLANNED', controls: [], permissions: [] },
  partner_insights: { classification: 'PLANNED', controls: [], permissions: [] },
});

/** The business confirmation of one register entry, as { status, covers(permission) }. Anything unreadable is unconfirmed. */
export function confirmationOf(product) {
  const c = product?.confirmation;
  const status = CONFIRMATION_STATES.includes(c?.status) ? c.status : 'unconfirmed';
  // A recorded level that cannot be read is the lowest one: unknown never widens.
  const level = c?.level == null || status !== 'confirmed' ? null : (Object.hasOwn(CONFIRMATION_LEVELS, c.level) ? c.level : 'restricted');
  const listed = Array.isArray(c?.confirmedFor) && c.confirmedFor.length ? c.confirmedFor : null;
  const inLevel = permission => !level || CONFIRMATION_LEVELS[level].includes(permission);
  // AI-2D4 (owner brief §7): a GENERAL confirmation at the educational level (or below) is not a commercial go-ahead.
  // Commercially sensitive content then needs its own recorded commercial confirmation on the entry
  // (`commercialContent: true`), beside the article's own enhanced approval. An entry with no level, or with a level
  // that already covers offers (discovery and above), behaves as it always has. This can only take away.
  const general = level === 'restricted' || level === 'educational';
  const coversCommercialContent = status === 'confirmed' && (!general || c?.commercialContent === true);
  return { status, level, coversCommercialContent, covers: permission => status === 'confirmed' && inLevel(permission) && (!listed || listed.includes(permission)) };
}

/**
 * The level a register entry amounts to today, for display: the highest level whose every permission the product
 * offers and the business has confirmed. `recorded` is the level written in the entry, if any. Evaluates nothing
 * about switches or callers.
 */
export function confirmationLevelOf(product) {
  const c = confirmationOf(product);
  const offered = product?.permissions ?? [];
  const reach = name => CONFIRMATION_LEVELS[name].filter(p => offered.includes(p));
  let effective = 'restricted';
  if (c.status !== 'declined') {
    for (const name of CONFIRMATION_LEVEL_NAMES) {
      const needs = reach(name);
      // explain and direct never needed confirmation; the rest do.
      const held = needs.every(p => (NEEDS_CONFIRMATION.includes(p) || c.level ? c.covers(p) : true));
      if (held && needs.length > reach(effective).length) effective = name;
    }
  }
  return { recorded: c.level, effective, confirmedPermissions: PERMISSIONS.filter(p => offered.includes(p) && c.covers(p)) };
}

const refuse = (classification, ...reasons) => Object.freeze({ allowed: false, classification, reasons: Object.freeze([...new Set(reasons)]) });

/**
 * May Flexi do `permission` about `productKey` for this caller, right now?
 *
 * @param {object} q
 *   productKey, permission
 *   register     defaults to PRODUCT_REGISTER
 *   environment  'production' | 'uat' | 'test' | 'development' (anything else is refused)
 *   runtime      { CONTROL_NAME: boolean } from runtime-controls.mjs. A name that is missing is unknown, so refused.
 *   session      { sub, userType } from the verified session, or null for a guest
 *   pilot        { member: boolean } from the product's own pilot / eligibility mechanism, or null
 *   actionsOn    whether AI_ACTIONS is on (needed for initiate_action)
 *   eligibility  { allowed: boolean, reason? } from the business service that owns the rule, or null when not asked
 *   commercial   { available: boolean } for products that need a commercial agreement, or null when not known
 *   knowledge    when an article is the source of the answer:
 *                { servable: boolean, productKey, requiredFlags?, sensitivity?, capability? }
 * @returns {{ allowed: boolean, classification: string, reasons: string[] }}
 */
export function evaluateAvailability({
  productKey, permission, register = PRODUCT_REGISTER, environment = null, runtime = {}, session = null, pilot = null,
  actionsOn = false, eligibility = null, commercial = null, knowledge = undefined,
} = {}) {
  const R = REASONS;
  if (!PERMISSIONS.includes(permission)) return refuse('UNKNOWN', R.PERMISSION_UNKNOWN);
  const product = typeof productKey === 'string' && Object.hasOwn(register ?? {}, productKey) ? register[productKey] : null;
  if (!product) return refuse('UNKNOWN', R.PRODUCT_UNKNOWN);
  const classification = CLASSIFICATIONS.includes(product.classification) ? product.classification : 'UNKNOWN';
  if (classification === 'UNKNOWN') return refuse('UNKNOWN', R.CLASSIFICATION_UNKNOWN);
  const confirmation = confirmationOf(product);
  if (confirmation.status === 'declined') return refuse(classification, R.BUSINESS_DECLINED);
  if (classification === 'RETIRED') {
    // Only that it has ended, and what the business approved as the alternative. Never a recommendation or an action.
    if (product.discontinuation?.explain !== true || !RETIRED_CEILING.includes(permission)) return refuse(classification, R.PRODUCT_RETIRED);
  } else if (!CEILING[classification].length) return refuse(classification, R.PRODUCT_NOT_LIVE);
  if (!ENVIRONMENTS.includes(environment)) return refuse(classification, R.ENVIRONMENT_NOT_ALLOWED);

  const reasons = [];
  // The runtime controls that already gate the product. Off or unknown always wins over classification and content.
  for (const name of product.controls ?? []) {
    if (!Object.hasOwn(runtime ?? {}, name) || typeof runtime[name] !== 'boolean') reasons.push(R.RUNTIME_CONTROL_UNKNOWN);
    else if (runtime[name] !== true) reasons.push(R.RUNTIME_CONTROL_OFF);
  }
  if (classification === 'PILOT' && pilot?.member !== true) reasons.push(R.PILOT_NOT_ELIGIBLE);
  if (classification === 'INTERNAL_TESTING') {
    if (environment === 'production') reasons.push(R.ENVIRONMENT_NOT_ALLOWED);
    if (!session || !STAFF_ROLES.includes(session.userType)) reasons.push(R.INTERNAL_ONLY);
  }
  // A product that is not on offer is refused here, before sign-in or role is ever mentioned.
  if (reasons.length) return refuse(classification, ...reasons);

  if (!(product.permissions ?? []).includes(permission)) return refuse(classification, R.PERMISSION_NOT_OFFERED);
  // Built and switched on is not the same as commercially ready.
  if ((NEEDS_CONFIRMATION.includes(permission) || confirmation.level) && !confirmation.covers(permission)) return refuse(classification, R.BUSINESS_UNCONFIRMED);
  const personal = permission === 'retrieve_personal' || permission === 'initiate_action';
  if (personal) {
    if (!session) return refuse(classification, R.SIGN_IN_REQUIRED);
    if (!(product.personalRoles ?? []).includes(session.userType)) return refuse(classification, R.ROLE_NOT_ALLOWED);
  }
  if (permission === 'initiate_action' && actionsOn !== true) return refuse(classification, R.ACTIONS_DISABLED);

  // Someone's own entitlement, or an offer at one particular gym, is the business service's answer, never a guess.
  // A general explanation needs neither; as soon as a subject is named (an answer is passed in), it is honoured.
  if (product.commercial && (personal || commercial !== null) && commercial?.available !== true) reasons.push(R.COMMERCIALLY_UNAVAILABLE);
  if (product.eligibility && (personal || eligibility !== null)) {
    if (!eligibility || typeof eligibility.allowed !== 'boolean') reasons.push(R.ELIGIBILITY_NOT_CONFIRMED);
    else if (eligibility.allowed !== true) reasons.push(R.ELIGIBILITY_REFUSED);
  }
  if (knowledge !== undefined) {
    if (!knowledge || knowledge.servable !== true) reasons.push(R.KNOWLEDGE_NOT_SERVABLE);
    else if (knowledge.productKey !== productKey) reasons.push(R.KNOWLEDGE_PRODUCT_MISMATCH);
    // One partner's terms and internal rules are never served; commercial content waits for the business.
    const sensitivity = knowledge?.sensitivity ?? 'public';
    if (sensitivity === 'partner_confidential' || sensitivity === 'internal') reasons.push(R.CONFIDENTIAL_CONTENT);
    else if (sensitivity === 'commercial' && (!confirmation.covers(permission) || !confirmation.coversCommercialContent)) reasons.push(R.BUSINESS_UNCONFIRMED);
    else if (sensitivity !== 'public' && sensitivity !== 'commercial') reasons.push(R.CONFIDENTIAL_CONTENT);
    // An answer that recommends is a recommendation, whatever permission was asked for.
    const does = knowledge?.capability ?? 'explain';
    if (!PERMISSIONS.includes(does)) reasons.push(R.CAPABILITY_UNKNOWN);
    else if (does !== permission) reasons.push(R.PERMISSION_NOT_OFFERED);
    // An article can name further controls it depends on. They can only take away, like everything else here.
    for (const name of knowledge?.requiredFlags ?? []) {
      if (!Object.hasOwn(runtime ?? {}, name) || typeof runtime[name] !== 'boolean') reasons.push(R.RUNTIME_CONTROL_UNKNOWN);
      else if (runtime[name] !== true) reasons.push(R.RUNTIME_CONTROL_OFF);
    }
  }
  if (reasons.length) return refuse(classification, ...reasons);
  return Object.freeze({ allowed: true, classification, reasons: Object.freeze([]) });
}

/** Every permission at once, for a simulator or an admin view. Reads only; grants nothing. */
export function availabilityMatrix(query) {
  return Object.freeze(Object.fromEntries(PERMISSIONS.map(permission => [permission, evaluateAvailability({ ...query, permission })])));
}

/** One line per product for an admin view or a register: what is recorded, with nothing evaluated. */
export function registerSummary(register = PRODUCT_REGISTER) {
  return Object.entries(register).map(([productKey, p]) => {
    const c = confirmationOf(p);
    return {
      productKey, classification: p.classification, controls: [...(p.controls ?? [])], permissions: [...(p.permissions ?? [])],
      personalRoles: [...(p.personalRoles ?? [])], eligibility: p.eligibility === true, commercial: p.commercial === true,
      confirmation: c.status, confirmationLevel: confirmationLevelOf(p), confirmedFor: p.confirmation?.confirmedFor ?? null, confirmedBy: p.confirmation?.by ?? null,
      confirmedAt: p.confirmation?.at ?? null, evidence: p.confirmation?.evidence ?? null,
      discontinuation: p.discontinuation ? { explain: p.discontinuation.explain === true, alternatives: [...(p.discontinuation.alternatives ?? [])] } : null,
    };
  });
}

const AI1_STATUS = Object.freeze({ LIVE: 'live', PILOT: 'pilot', INTERNAL_TESTING: 'internal_testing', DEVELOPMENT: 'under_development', DISABLED: 'disabled', PLANNED: 'planned', RETIRED: 'retired', UNKNOWN: 'disabled' });
/**
 * The same truth in the shape the AI-1 capability policy reads ({ productKey: status }), so there is one source.
 * AI-1 offers a capability only where the status is `live`. A product is reported `live` only when its
 * classification is LIVE, every runtime control is on AND the business has confirmed it; otherwise `disabled` (a
 * control is off or unknown), `unconfirmed`, or its classification's own status. Fail closed.
 */
export function productTruthFor({ register = PRODUCT_REGISTER, runtime = {} } = {}) {
  return Object.freeze(Object.fromEntries(Object.entries(register).map(([key, product]) => {
    const controlsOn = (product.controls ?? []).every(name => runtime?.[name] === true);
    const status = AI1_STATUS[product.classification] ?? 'disabled';
    if (status !== 'live') return [key, status];
    if (!controlsOn) return [key, 'disabled'];
    return [key, confirmationOf(product).status === 'confirmed' ? 'live' : 'unconfirmed'];
  })));
}
