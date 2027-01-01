// What a gym asks for its standard daily / weekly / monthly plans, for everything that SELLS or shows them.
//
// A gym may sell only its own passes (Gym.ownPassesOnly; docs/custom-gym-passes-api.md, "Rate card"): then none of the
// three is for sale, whatever prices are stored. The stored day price stays in use where a visit is valued (FitFlex Pass
// levels, company visits, settlement, the rate card check), so those read gym.ratePerDay, never this.
import { gymCustomPassesOn } from './feature-flags.mjs';

/** Does this gym sell its own passes and nothing else? Never while custom passes are switched off: it would sell nothing. */
export const sellsOwnPassesOnly = gym => gym?.ownPassesOnly === true && gymCustomPassesOn();

/** The prices of the gym's standard plans, in TZS; 0 = not for sale. */
export function standardPlanRates(gym) {
  const own = sellsOwnPassesOnly(gym);
  const price = v => (own ? 0 : Number(v || 0));
  return { daily: price(gym?.ratePerDay), weekly: price(gym?.ratePerWeek), monthly: price(gym?.ratePerMonth) };
}
