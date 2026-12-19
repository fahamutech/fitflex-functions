// Gym directory Phase 1B — keep Gym.ownershipStatus in step with the owner accounts that run each gym (decision D-05:
// User.gymId / User.gymIds stay the record of who runs a gym; ownershipStatus mirrors them).
//
// Owner links change through many call sites (sign-up, admin assignment, invitations, an owner leaving). As with the
// OrgMembership sync, the users collection's write methods are wrapped once: after a write, every gym the account
// was or is linked to is recomputed. The original write always wins; a failed sync is logged and the Phase 1
// assessment script (scripts/gym-directory-assessment.mjs) reports any drift.
//
//   an owner account links the gym    → claimed (and an active gym's owner-review flag is cleared)
//   the LAST owner's link is gone      → unclaimed, flagged for admin review and, when it was trading, suspended and
//                                        unlisted (owner decision, 2026-12-13): whoever removed the owner — the owner
//                                        themself, an admin, or an account deletion. Its history is untouched.
//   never had an owner                 → unclaimed, as it was (an active one stays flagged, not suspended)
//   claim_pending / disputed           → the ownership status is left alone: it belongs to the claims process
//                                        (Phase 2). A trading gym whose last owner goes is still suspended and flagged.
import { randomUUID } from 'node:crypto';
import { OWNERSHIP, COMMERCIAL, LISTING } from '../shared/gym-state.mjs';

export const LAST_OWNER_LEFT = 'owner_removed_pending_admin_review';

const linkedGymIds = (u) => (u?.userType === 'gym_operator' ? [...new Set([...(u.gymIds || []), u.gymId].filter(Boolean))] : []);

export function createGymOwnershipSync({ users, gyms, auditLog = null }) {
  async function syncGym(gymId) {
    const gym = await gyms.findByIdAsync(gymId);
    if (!gym) return null;
    const contested = [OWNERSHIP.CLAIM_PENDING, OWNERSHIP.DISPUTED].includes(gym.ownershipStatus);
    const owners = (await users.filterByColumnAsync('userType', 'gym_operator')).filter(u => linkedGymIds(u).includes(gymId));
    // A dispute never interrupts a partner, so nothing to do while someone still runs it.
    if (contested && (owners.length || gym.commercialStatus !== COMMERCIAL.ACTIVE)) return null;
    const ownershipStatus = contested ? gym.ownershipStatus : owners.length ? OWNERSHIP.CLAIMED : OWNERSHIP.UNCLAIMED;
    const patch = {};
    if (gym.ownershipStatus !== ownershipStatus) patch.ownershipStatus = ownershipStatus;
    if (owners.length && gym.commercialStatus === COMMERCIAL.ACTIVE && gym.ownerReviewRequired) patch.ownerReviewRequired = false;
    // A contested gym gets here only when an account that ran it has just been unlinked.
    const lastOwnerGone = !owners.length && (contested || gym.ownershipStatus === OWNERSHIP.CLAIMED)
      && [COMMERCIAL.ACTIVE, COMMERCIAL.SUSPENDED].includes(gym.commercialStatus);
    if (lastOwnerGone) {
      patch.ownerReviewRequired = true;
      if (gym.commercialStatus === COMMERCIAL.ACTIVE) {
        Object.assign(patch, { commercialStatus: COMMERCIAL.SUSPENDED, commercialStatusReason: LAST_OWNER_LEFT, listingVisibility: LISTING.UNLISTED, status: 'suspended' });
      }
    }
    if (!Object.keys(patch).length) return gym;
    const updated = await gyms.updateAsync(g => g.id === gymId, patch);
    if (patch.commercialStatus) {
      await auditLog?.insertAsync({
        id: randomUUID(), at: new Date().toISOString(), actor: 'system', action: 'gym_suspended_last_owner_left', target: gymId,
        before: { commercialStatus: gym.commercialStatus, ownershipStatus: gym.ownershipStatus }, after: { commercialStatus: patch.commercialStatus, ownershipStatus, reason: LAST_OWNER_LEFT },
      });
    }
    return updated;
  }

  async function syncGyms(ids) {
    for (const id of new Set(ids.filter(Boolean))) {
      try { await syncGym(id); } catch (err) { console.warn('[gym-ownership] sync skipped for', id, '-', err?.message); }
    }
  }

  return { syncGym, syncGyms };
}

export function attachGymOwnershipSync({ users, gyms, auditLog = null }) {
  const sync = createGymOwnershipSync({ users, gyms, auditLog });
  const before = async (id) => (id ? linkedGymIds(await users.findByIdAsync(id).catch(() => null)) : []);
  // Only writes that can change who runs a gym are followed (an account's gym links or its type).
  const LINK_KEYS = ['gymId', 'gymIds', 'userType'];
  const touchesLinks = (fields) => !fields || LINK_KEYS.some(k => k in fields);
  function wrap(method, idOf, fieldsOf) {
    const original = users?.[method];
    if (typeof original !== 'function') return;
    users[method] = async (...args) => {
      if (!touchesLinks(fieldsOf(args))) return original(...args);
      const id = idOf(args);
      const was = await before(id);
      const result = await original(...args);
      try {
        const now = await before(id ?? result?.id);
        if (was.length || now.length) await sync.syncGyms([...was, ...now]);
      } catch (err) {
        console.warn('[gym-ownership] sync skipped -', err?.message);
      }
      return result;
    };
  }
  wrap('upsertAsync', ([, row]) => row?.id, ([, row]) => row);
  wrap('insertAsync', ([row]) => row?.id, ([row]) => row);
  wrap('updateByIdAsync', ([id]) => id, ([, patch]) => patch);
  // A deleted owner account (admin delete, portal user delete): the gyms it ran are known before the row goes.
  const removeUsers = users?.removeAsync;
  if (typeof removeUsers === 'function') {
    users.removeAsync = async (pred, ...rest) => {
      const was = (await users.filterByColumnAsync('userType', 'gym_operator').catch(() => [])).filter(pred).flatMap(linkedGymIds);
      const result = await removeUsers(pred, ...rest);
      if (was.length) await sync.syncGyms(was);
      return result;
    };
  }
  return { ...sync, linkedGymIds };
}
