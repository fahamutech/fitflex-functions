// FitFlex Rewards · follow every write that can make a gym an approved partner (LOYALTY_AUTO_ENABLE).
//
// A gym becomes a partner through several paths: an admin adds or activates it, its owner's KYC is approved, its state is
// changed, an owner is linked. As with gym-ownership-hooks.mjs, the gyms collection's write methods are wrapped once. The
// original write always wins; ensure() never throws. The directory activation (gym-activation-service) writes to the
// database itself and calls ensure() from its onOpened hook. What is missed, the hourly job picks up.
const STATE_KEYS = ['status', 'commercialStatus', 'operatingStatus', 'ownershipStatus', 'ownerReviewRequired'];
const touchesState = patch => Boolean(patch) && STATE_KEYS.some(k => k in patch);

export function attachLoyaltyAutoEnable({ gyms, autoEnable }) {
  function wrap(method, fieldsOf, idOf) {
    const original = gyms?.[method];
    if (typeof original !== 'function') return;
    gyms[method] = async (...args) => {
      const result = await original.apply(gyms, args);
      const id = touchesState(fieldsOf(args)) ? idOf(args, result) : null;
      if (id) await autoEnable.ensure(id);
      return result;
    };
  }
  wrap('insertAsync', ([row]) => row, ([row], saved) => saved?.id ?? row?.id);
  wrap('updateAsync', ([, patch]) => patch, (_args, saved) => saved?.id);
  wrap('persistUpdateByIdAsync', ([, patch]) => patch, ([id]) => id);
}
