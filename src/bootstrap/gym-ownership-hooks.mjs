// Gym directory Phase 1B — keep Gym.ownershipStatus in step with the owner accounts that run each gym (decision D-05:
// User.gymId / User.gymIds stay the record of who runs a gym; ownershipStatus mirrors them).
//
// Owner links change through many call sites (sign-up, admin assignment, invitations, an owner leaving). As with the
// OrgMembership sync, the users collection's write methods are wrapped once: after a write, every gym the account
// was or is linked to is recomputed. The original write always wins; a failed sync is logged and the Phase 1
// assessment script (scripts/gym-directory-assessment.mjs) reports any drift.
//
//   an owner account links the gym    → claimed (and an active gym's owner-review flag is cleared)
//   no owner account links it          → unclaimed (an active gym is then flagged for admin review by the database)
//   claim_pending / disputed           → left alone: those belong to the claims process (Phase 2)
import { OWNERSHIP, COMMERCIAL } from '../shared/gym-state.mjs';

const linkedGymIds = (u) => (u?.userType === 'gym_operator' ? [...new Set([...(u.gymIds || []), u.gymId].filter(Boolean))] : []);

export function createGymOwnershipSync({ users, gyms }) {
  async function syncGym(gymId) {
    const gym = await gyms.findByIdAsync(gymId);
    if (!gym || [OWNERSHIP.CLAIM_PENDING, OWNERSHIP.DISPUTED].includes(gym.ownershipStatus)) return null;
    const owners = (await users.filterByColumnAsync('userType', 'gym_operator')).filter(u => linkedGymIds(u).includes(gymId));
    const ownershipStatus = owners.length ? OWNERSHIP.CLAIMED : OWNERSHIP.UNCLAIMED;
    const patch = {};
    if (gym.ownershipStatus !== ownershipStatus) patch.ownershipStatus = ownershipStatus;
    if (owners.length && gym.commercialStatus === COMMERCIAL.ACTIVE && gym.ownerReviewRequired) patch.ownerReviewRequired = false;
    if (!Object.keys(patch).length) return gym;
    return gyms.updateAsync(g => g.id === gymId, patch);
  }

  async function syncGyms(ids) {
    for (const id of new Set(ids.filter(Boolean))) {
      try { await syncGym(id); } catch (err) { console.warn('[gym-ownership] sync skipped for', id, '-', err?.message); }
    }
  }

  return { syncGym, syncGyms };
}

export function attachGymOwnershipSync({ users, gyms }) {
  const sync = createGymOwnershipSync({ users, gyms });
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
  return sync;
}
