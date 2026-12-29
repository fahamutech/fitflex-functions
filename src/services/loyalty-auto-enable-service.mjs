// FitFlex Rewards (Loyalty) · Rewards by itself for every approved partner gym (founder, 2026-12-30: "No separate manual
// enablement per gym"). Off unless LOYALTY and LOYALTY_AUTO_ENABLE are on. docs/loyalty-rollout.md §4.
//
//   ensure(gymId)  one gym, right after something about its state was saved (bootstrap/loyalty-auto-enable-hook.mjs)
//   sweep()        every gym without a Rewards decision: the partners from before this, and anything ensure() missed
//
// What counts as an approved partner: commercialStatus `active`, with an owner (not flagged for owner review), and the
// gym gate lets it take check-ins now. The gate is the authority: it refuses directory listings, gyms still being set up,
// suspended, closed and merged ones, and a former listing whose owner's KYC is not approved.
//
// What it never does:
//   - touch a gym that has a Rewards record. An admin who opened it chose its settings; an admin who turned it off
//     (`enabled` false) stays the one who decides. A partner suspended and approved again keeps the record it had.
//   - create, submit or approve a campaign, or anything a member, a gym or FitFlex would owe.
// The write goes through loyaltyEnablementService.put (gate, version check, LoyaltyEvent, AuditLog), as `system`.
import { GYM_PURPOSES } from '../shared/gym-eligibility.mjs';
import { platformCategories } from '../shared/loyalty-rules.mjs';
import { COMMERCIAL, OWNERSHIP } from '../shared/gym-state.mjs';

export const AUTO_ENABLE_ACTOR = 'system:loyalty-auto-enable';
export const AUTO_ENABLE_REASON = 'Approved FitFlex partner: Rewards opens automatically (founder decision, 30 December 2026)';
/** Gym members and FitFlex Pass visitors, as far as FitFlex allows them now. Sponsored members stay an admin's choice. */
const AUTO_CATEGORIES = ['direct', 'platform_pass'];
const BATCH = 1000;

export function createLoyaltyAutoEnableService({ db, gymGate, enablement, flags, enabled = () => false, logger = console }) {
  const approvedPartner = g => g.commercialStatus === COMMERCIAL.ACTIVE && g.ownershipStatus !== OWNERSHIP.UNCLAIMED && !g.ownerReviewRequired;

  /** → { opened: true } or { opened: false, code } */
  async function open(gym) {
    if (!approvedPartner(gym)) return { opened: false, code: gym.commercialStatus === COMMERCIAL.ACTIVE ? 'no_owner' : 'not_approved' };
    const gate = await gymGate.check(gym.id, GYM_PURPOSES.CHECKIN);
    if (!gate?.allowed) return { opened: false, code: gate?.code ?? 'unavailable' };
    const ceiling = platformCategories(flags());
    // expectedVersion 0: if an admin decided something meanwhile, their decision stands.
    const r = await enablement.put(gym.id, { enabled: true, allowedCategories: AUTO_CATEGORIES.filter(c => ceiling.includes(c)), reason: AUTO_ENABLE_REASON, expectedVersion: 0 },
      { userId: AUTO_ENABLE_ACTOR, system: true });
    if (r.error) return { opened: false, code: r.error === 'version_conflict' ? 'already_decided' : r.error };
    return { opened: true };
  }

  /** Never throws: approving a gym must not fail because of Rewards. The hourly sweep tries again. */
  async function ensure(gymId) {
    try {
      if (!enabled() || !gymId) return { opened: false, code: 'switched_off' };
      const gym = await db('Gym').where({ id: String(gymId) }).first('id', 'commercialStatus', 'ownershipStatus', 'ownerReviewRequired');
      if (!gym) return { opened: false, code: 'gym_not_found' };
      if (await db('LoyaltyGymEnablement').where({ gymId: gym.id }).first('gymId')) return { opened: false, code: 'already_decided' };
      return await open(gym);
    } catch (err) {
      logger.warn?.(`[loyalty-auto-enable] ${gymId} left for the hourly run: ${err?.message}`);
      return { opened: false, code: 'error' };
    }
  }

  async function sweep() {
    if (!enabled()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const gyms = await db('Gym as g').where('g.commercialStatus', COMMERCIAL.ACTIVE)
      .whereNotExists(db('LoyaltyGymEnablement as e').whereRaw('e."gymId" = g.id'))
      .orderBy('g.id').limit(BATCH).select('g.id', 'g.commercialStatus', 'g.ownershipStatus', 'g.ownerReviewRequired');
    let opened = 0; let failed = 0; const waiting = {};
    for (const g of gyms) {
      try {
        const r = await open(g);
        if (r.opened) opened += 1; else waiting[r.code] = (waiting[r.code] ?? 0) + 1;
      } catch (err) {
        failed += 1; logger.error?.(`[loyalty-auto-enable] ${g.id}: ${err?.message}`);
      }
    }
    return { processed: gyms.length, succeeded: opened, failed, waiting };
  }

  return { ensure, sweep };
}
