// Flexi (AI-2A) · reads the runtime controls that already exist, by name. It adds none and changes none: each entry
// calls the function the product itself uses (src/shared/feature-flags.mjs), so Flexi and the product cannot disagree.
// A knowledge article names the controls it depends on with these names; a name that is not here is unknown, and
// unknown is refused (product-availability.mjs).
import {
  azampayPaymentsOn, eventsModuleOn, eventsRegistrationOn, gymCustomPassesOn, gymDirectoryOn,
  partnerPlansOn, partnerCentreOn, programmesCatalogueOn, shopHomeV2On, webGymProfileOn, webQrCheckinOn,
} from '../shared/feature-flags.mjs';

// Facts this module must not work out for itself, because the code that owns them can reach a network or a database
// and the assistant imports neither. The start-up code hands them in once (wireRuntimeProbes); until it does, each
// answers "no".
const probes = { liveCollection: () => false, rewardsOn: () => false };
/**
 *   liveCollection  () => boolean: money is collected for real, i.e. the payment settings are complete AND point at
 *                   the live environment (src/integrations/payments/azampay.mjs `azampaySettings().environment`).
 *   rewardsOn       () => boolean: the Rewards programme's own master switch says it is on, read by the function the
 *                   programme itself uses. One yes/no fact: no gym, no member, no balance, and nothing is written.
 *                   (Owner approval 2026-12-24, docs/ai/flexi-rewards-availability-proposal.md.)
 */
export function wireRuntimeProbes({ liveCollection, rewardsOn } = {}) {
  if (typeof liveCollection === 'function') probes.liveCollection = liveCollection;
  if (typeof rewardsOn === 'function') probes.rewardsOn = rewardsOn;
}
/** UAT exactly as src/infra/uat-database-guard.mjs defines it (`isUatMode`); a spec holds the two together. */
const isUatMode = env => env.FITFLEX_ENV === 'uat';

export const RUNTIME_CONTROLS = Object.freeze({
  AZAMPAY_PAYMENTS: azampayPaymentsOn,
  // Money is collected for real. The sandbox, settings that cannot be read, or nobody having wired the probe, is
  // "no" (owner decision 2.4: a sandbox integration is not a live payment service).
  AZAMPAY_LIVE_COLLECTION: () => { try { return probes.liveCollection() === true; } catch { return false; } },
  EVENTS_MODULE: eventsModuleOn,
  EVENTS_REGISTRATION: eventsRegistrationOn,
  GYM_CUSTOM_PASSES: gymCustomPassesOn,
  GYM_DIRECTORY: gymDirectoryOn,
  PARTNER_PLANS: partnerPlansOn,
  PARTNER_COMMERCIAL_CENTRE: partnerCentreOn,
  PROGRAMMES_CATALOGUE: programmesCatalogueOn,
  // Handed in at start-up; this file imports nothing from the Rewards module. Not wired, false, a probe that throws
  // or anything but `true` is "no". "Yes" opens nothing on its own: classification, business confirmation and
  // eligibility are decided elsewhere and still refuse first (product-availability.mjs).
  REWARDS_PROGRAMME: () => { try { return probes.rewardsOn() === true; } catch { return false; } },
  SHOP_HOME_V2: shopHomeV2On,
  WEB_GYM_PROFILE: webGymProfileOn,
  WEB_QR_CHECKIN: webQrCheckinOn,
});
export const RUNTIME_CONTROL_NAMES = Object.freeze(Object.keys(RUNTIME_CONTROLS));

/** → { NAME: boolean } for every known control, as the running process sees them now. */
export function readRuntimeControls() {
  return Object.freeze(Object.fromEntries(RUNTIME_CONTROL_NAMES.map(name => [name, RUNTIME_CONTROLS[name]() === true])));
}

/**
 * Which environment this process is, worked out ONLY from the settings FitFlex already uses for that purpose:
 *   NODE_ENV=production   production, as src/auth/jwt.mjs, the Firebase and the dev-login code already read it
 *   FITFLEX_ENV=uat       UAT, as src/infra/uat-database-guard.mjs defines it (never with NODE_ENV=production or the
 *                         CI database switch: the UAT guard refuses those, and so does this)
 *   FITFLEX_USE_CI_DB=1   the isolated test database (knexfile.cjs)
 *   NODE_ENV=development  a developer's machine
 * No new setting is introduced. Nothing is assumed: when none of these says what the environment is, or two of them
 * disagree, the answer is `null` with the reason, and the availability policy refuses. In particular a missing
 * NODE_ENV is never taken to mean production.
 * @returns {{ environment: 'production'|'uat'|'test'|'development'|null, problem: null|string }}
 */
export function resolveEnvironment(env = process.env) {
  const node = String(env.NODE_ENV ?? '').trim().toLowerCase();
  const fitflex = String(env.FITFLEX_ENV ?? '').trim();
  const ci = env.FITFLEX_USE_CI_DB === '1';
  const no = problem => Object.freeze({ environment: null, problem });
  const yes = environment => Object.freeze({ environment, problem: null });
  if (fitflex && !isUatMode(env)) return no('fitflex_env_not_recognised');
  if (isUatMode(env)) {
    if (node === 'production') return no('uat_with_production_node_env');
    if (ci) return no('uat_with_ci_database');
    return yes('uat');
  }
  if (ci) return node === 'production' ? no('ci_database_with_production_node_env') : yes('test');
  if (node === 'production') return yes('production');
  if (node === 'test' || node === 'development') return yes(node);
  return no(node ? 'node_env_not_recognised' : 'environment_not_stated');
}

/** The environment name the availability policy understands, or null when it cannot be told (the policy refuses). */
export const runtimeEnvironment = (env = process.env) => resolveEnvironment(env).environment;
