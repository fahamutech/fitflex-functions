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
  KNOWLEDGE_NOT_SERVABLE: 'knowledge_not_servable',
  KNOWLEDGE_PRODUCT_MISMATCH: 'knowledge_product_mismatch',
});

const ENVIRONMENTS = Object.freeze(['production', 'uat', 'test', 'development']);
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
 *
 * The classifications below are ENGINEERING'S READING of the code on release-candidate 30d4270 (24 Dec 2026), to be
 * confirmed by Product & Operations before any of it is used with customers. "DISABLED" means its switch is off in
 * live today; a switch that is on in live is still only LIVE here once Product confirms it.
 */
export const PRODUCT_REGISTER = Object.freeze({
  company_info: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  support: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  registration: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct'] },
  platform_pass: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'show', 'direct', 'retrieve_personal'], personalRoles: ['member'] },
  gym_discovery: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'show', 'direct'] },
  gym_access: { classification: 'LIVE', controls: [], permissions: ['explain', 'show', 'direct', 'retrieve_personal'], personalRoles: ['member'], eligibility: true, commercial: true },
  check_in: { classification: 'LIVE', controls: [], permissions: ['explain', 'direct', 'retrieve_personal'], personalRoles: ['member'], eligibility: true, commercial: true },
  payments: { classification: 'LIVE', controls: ['AZAMPAY_PAYMENTS'], permissions: ['explain', 'direct', 'retrieve_personal'], personalRoles: ['member', 'trainer', 'gym_operator', 'vendor'] },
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
  // REWARDS_PROGRAMME is deliberately not wired in runtime-controls.mjs: the Rewards module has a guard spec that
  // lists every file allowed to refer to it, and adding Flexi to that list is the owner's call. Until then the
  // control is unknown here, and unknown is refused.
  rewards: { classification: 'DISABLED', controls: ['REWARDS_PROGRAMME'], permissions: ['explain', 'direct', 'retrieve_personal'], personalRoles: ['member'] },
  gym_directory: { classification: 'DISABLED', controls: ['GYM_DIRECTORY'], permissions: ['explain', 'show', 'direct'] },
  partner_plans: { classification: 'DISABLED', controls: ['PARTNER_PLANS'], permissions: ['explain', 'direct'] },
  programmes: { classification: 'DISABLED', controls: ['PROGRAMMES_CATALOGUE'], permissions: ['explain', 'direct'] },
  // Not a product in the code.
  insurance: { classification: 'UNKNOWN', controls: [], permissions: [] },
  partner_insights: { classification: 'PLANNED', controls: [], permissions: [] },
});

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
 *   knowledge    when an article is the source of the answer: { servable: boolean, productKey, requiredFlags? }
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
  if (classification === 'RETIRED') return refuse(classification, R.PRODUCT_RETIRED);
  if (!CEILING[classification].length) return refuse(classification, R.PRODUCT_NOT_LIVE);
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

const AI1_STATUS = Object.freeze({ LIVE: 'live', PILOT: 'pilot', INTERNAL_TESTING: 'internal_testing', DEVELOPMENT: 'under_development', DISABLED: 'disabled', PLANNED: 'planned', RETIRED: 'retired', UNKNOWN: 'disabled' });
/**
 * The same truth in the shape the AI-1 capability policy reads ({ productKey: status }), so there is one source.
 * A product whose runtime control is off or unknown is reported `disabled`, whatever its classification says.
 */
export function productTruthFor({ register = PRODUCT_REGISTER, runtime = {} } = {}) {
  return Object.freeze(Object.fromEntries(Object.entries(register).map(([key, product]) => {
    const controlsOn = (product.controls ?? []).every(name => runtime?.[name] === true);
    const status = AI1_STATUS[product.classification] ?? 'disabled';
    return [key, status === 'live' && !controlsOn ? 'disabled' : status];
  })));
}
