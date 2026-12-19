// Gym directory Phase 1B · the central gym commerce gate (decision D-04; docs/gym-directory/12-commercial-eligibility-matrix.md).
//
// One question for every sale and visit: may this gym be used for this purpose NOW? Asked from the database row
// (read fresh on each call, so a suspension made on another server counts at once), never from what a client sent.
//
//   check(gymOrId, purpose) → { allowed, code, purpose, mode, wouldRefuse? }
//
// Mandatory rules — apply in every mode (off / shadow / enforce):
//   gym_not_found, merged          the gym does not exist, or was merged into another record
//   directory_only                 never commercial (a directory listing): nothing is sold or admitted, ever
//   onboarding                     not yet approved
//   suspended                      a confirmed suspension (Q-11)
//   permanently_closed             no transactions
//   temporarily_closed             no new sales or visits
//   kyc_required                   a gym that started as a directory listing is commercial only with an owner whose
//                                  KYC case is APPROVED; the pre-2026-09-28 KYC exemption never applies to it, and a
//                                  claim alone never grants anything
// Extra rules — logged in 'shadow', applied in 'enforce' (existing partners are not restricted without a decision):
//   owner_review_required          an active gym with no owner, flagged for an admin (Phase 1 backfill)
// Never a reason to refuse: a dispute or a competing claim (ownershipStatus disputed / claim_pending — Q-11).
//
// History is always allowed, whatever the gym's state: settlement of visits already made, payouts, refunds,
// reconciliation and authorised admin corrections (purposes in HISTORICAL_PURPOSES). Reviews are refused only at a
// gym that was never commercial (or was merged), so members can still review a gym they used.
import { GYM_PURPOSES, HISTORICAL_PURPOSES } from '../shared/gym-eligibility.mjs';
import { COMMERCIAL, OPERATING, OWNERSHIP, ORIGIN } from '../shared/gym-state.mjs';
import { gymCommerceGateMode } from '../shared/feature-flags.mjs';

export function createGymCommerceGate({
  // (id) → the gym row as the database has it now, or null.
  loadGym,
  // (gym) → true when an owner account linked to this gym has an APPROVED KYC case (no exemption).
  ownerKycApproved = async () => false,
  mode = gymCommerceGateMode,
  log = (line) => console.info(line),
}) {
  /** The mandatory decision for a row, before the mode is considered. */
  async function mandatory(gym, purpose) {
    if (!gym) return 'gym_not_found';
    if (gym.mergedIntoGymId) return 'merged';
    const commercial = gym.commercialStatus ?? (gym.status === 'active' ? COMMERCIAL.ACTIVE : gym.status === 'listed' ? COMMERCIAL.NONE : COMMERCIAL.SUSPENDED);
    if (purpose === GYM_PURPOSES.REVIEW) return commercial === COMMERCIAL.NONE ? 'directory_only' : null;
    if (commercial === COMMERCIAL.NONE) return 'directory_only';
    if (commercial === COMMERCIAL.ONBOARDING) return 'onboarding';
    if (commercial === COMMERCIAL.SUSPENDED) return 'suspended';
    if (gym.operatingStatus === OPERATING.PERMANENTLY_CLOSED) return 'permanently_closed';
    if (gym.operatingStatus === OPERATING.TEMPORARILY_CLOSED) return 'temporarily_closed';
    // Belt and braces: whatever the dimensions say, older code reads status; the two never disagree (DB CHECK).
    if (gym.status && gym.status !== 'active') return 'unavailable';
    if (gym.listingOrigin === ORIGIN.DIRECTORY && !(await ownerKycApproved(gym))) return 'kyc_required';
    return null;
  }

  function extra(gym) {
    if (gym.ownerReviewRequired && gym.ownershipStatus === OWNERSHIP.UNCLAIMED) return 'owner_review_required';
    return null;
  }

  async function check(gymOrId, purpose) {
    const currentMode = mode();
    if (HISTORICAL_PURPOSES.has(purpose)) return { allowed: true, code: 'ok', purpose, mode: currentMode };
    const id = typeof gymOrId === 'object' ? gymOrId?.id : gymOrId;
    const gym = id ? await loadGym(id) : null;
    const refusal = await mandatory(gym, purpose);
    if (refusal) return { allowed: false, code: refusal, purpose, mode: currentMode };
    const would = purpose === GYM_PURPOSES.REVIEW ? null : extra(gym);
    if (would && currentMode === 'enforce') return { allowed: false, code: would, purpose, mode: currentMode };
    if (would && currentMode === 'shadow') {
      log(`[gym-commerce-gate] shadow: would refuse ${purpose} at ${gym.id} (${would})`);
      return { allowed: true, code: 'ok', purpose, mode: currentMode, wouldRefuse: would };
    }
    return { allowed: true, code: 'ok', purpose, mode: currentMode };
  }

  /** check() for many gyms at once → Map id → decision. */
  async function checkMany(ids, purpose) {
    const out = new Map();
    for (const id of new Set(ids)) out.set(id, await check(id, purpose));
    return out;
  }

  return { check, checkMany };
}
