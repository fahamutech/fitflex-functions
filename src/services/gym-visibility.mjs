// Who may open a gym by id when it is not on the public gym list (gym directory Phase 1A, R-04).
//
// GET /gyms/:id is open to everyone. It used to answer for any gym that was not
// held back in moderation, so suspended, inactive or closed gyms (and, later,
// directory listings) could be read by anyone who knew or guessed the id. Now a
// gym that is not publicly listed answers only to:
//   - FitFlex admins;
//   - the gym's own owners and staff;
//   - people with history at the gym (a visit, a plan or pass there, a pass
//     bought there, a trainer booking there), so their old records still open.
// An admin opens a directory listing only with a directory permission (Phase 2 corrections; directory-access.mjs).
// Everyone else gets the same 404 as for a gym that does not exist.

import { isDirectoryOnly } from '../shared/gym-state.mjs';
import { mayContributeListings } from '../shared/directory-access.mjs';

const PEOPLE_AT_GYM = ['gym_operator', 'gym_staff'];

export function createGymVisibility({ users, db, isPubliclyListed }) {
  const gymIdsOf = u => (u?.gymIds?.length ? u.gymIds : [u?.gymId]).filter(Boolean);

  async function hasHistory(userId, gymId) {
    const checks = [
      () => db('Checkin').where({ memberId: userId, gymId }).first(db.raw('1 as one')),
      () => db('Subscription').where({ memberId: userId, homeGymId: gymId }).first(db.raw('1 as one')),
      () => db('GymPassPurchase').where({ purchaserId: userId, gymId }).first(db.raw('1 as one')),
      () => db('TrainerBooking').where({ memberId: userId, gymId }).first(db.raw('1 as one')),
    ];
    for (const check of checks) if (await check()) return true;
    return false;
  }

  /** May the caller (session claims, or null) see this gym's public fields? */
  async function mayView(claims, gym) {
    if (!gym) return false;
    if (isPubliclyListed(gym)) return true;
    if (!claims?.sub) return false;
    if (claims.userType === 'admin') return !isDirectoryOnly(gym) || mayContributeListings(claims);
    if (PEOPLE_AT_GYM.includes(claims.userType)) {
      const u = await users.findByIdAsync(claims.sub);
      if (gymIdsOf(u).includes(gym.id)) return true;
    }
    return hasHistory(claims.sub, gym.id);
  }

  return { mayView, hasHistory };
}
