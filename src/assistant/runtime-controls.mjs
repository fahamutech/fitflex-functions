// Flexi (AI-2A) · reads the runtime controls that already exist, by name. It adds none and changes none: each entry
// calls the function the product itself uses (src/shared/feature-flags.mjs), so Flexi and the product cannot disagree.
// A knowledge article names the controls it depends on with these names; a name that is not here is unknown, and
// unknown is refused (product-availability.mjs).
import {
  azampayPaymentsOn, eventsModuleOn, eventsRegistrationOn, gymCustomPassesOn, gymDirectoryOn,
  partnerPlansOn, partnerCentreOn, programmesCatalogueOn, shopHomeV2On, webGymProfileOn, webQrCheckinOn,
} from '../shared/feature-flags.mjs';

export const RUNTIME_CONTROLS = Object.freeze({
  AZAMPAY_PAYMENTS: azampayPaymentsOn,
  EVENTS_MODULE: eventsModuleOn,
  EVENTS_REGISTRATION: eventsRegistrationOn,
  GYM_CUSTOM_PASSES: gymCustomPassesOn,
  GYM_DIRECTORY: gymDirectoryOn,
  PARTNER_PLANS: partnerPlansOn,
  PARTNER_COMMERCIAL_CENTRE: partnerCentreOn,
  PROGRAMMES_CATALOGUE: programmesCatalogueOn,
  SHOP_HOME_V2: shopHomeV2On,
  WEB_GYM_PROFILE: webGymProfileOn,
  WEB_QR_CHECKIN: webQrCheckinOn,
});
// Not here on purpose: the Rewards switches (see the note on `rewards` in product-availability.mjs).
export const RUNTIME_CONTROL_NAMES = Object.freeze(Object.keys(RUNTIME_CONTROLS));

/** → { NAME: boolean } for every known control, as the running process sees them now. */
export function readRuntimeControls() {
  return Object.freeze(Object.fromEntries(RUNTIME_CONTROL_NAMES.map(name => [name, RUNTIME_CONTROLS[name]() === true])));
}

/** The environment name the availability policy understands, from the settings the backend already has. */
export function runtimeEnvironment(env = process.env) {
  if (String(env.FITFLEX_ENV ?? '').trim().toLowerCase() === 'uat') return 'uat';
  if (env.FITFLEX_USE_CI_DB === '1') return 'test';
  const node = String(env.NODE_ENV ?? '').trim().toLowerCase();
  if (node === 'production') return 'production';
  if (node === 'test' || node === 'development') return node;
  return null;   // not stated: the policy refuses
}
