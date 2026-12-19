// Admin gym-owner/operator management. List rows embed a lean gym REFERENCE
// only (id/name/tier — no thumbnail) since a single owner can be linked to
// many gyms and every embedded thumbnail multiplies payload size; the portal
// fetches the full gym (with image) on demand via GET /gyms/:id when needed.
import { randomUUID } from 'node:crypto';
import { normalizeEmail, sameEmail } from '../shared/identifiers.mjs';
import { userAuditSnapshot } from '../shared/audit-redact.mjs';
import { isDirectoryOnly } from '../shared/gym-state.mjs';
import { DIRECTORY_MANAGE, mayManageListings, needsScope } from '../shared/directory-access.mjs';
import { checkReason } from '../shared/admin-reason.mjs';

const gymIdsOf = row => (row?.gymIds || (row?.gymId ? [row.gymId] : []));

// onOwnerRemoved(prior): after an admin deletes an owner row (partner DOB review L3: the Person's declared
// date of birth and gender go once it has no personas left). Never fails the delete.
// onOwnerChange({ gymIds, actorId, reason }) (FBS-1.0b B1): gyms that changed hands; their gym staff are taken off them
// (a no-op unless STAFF_SESSION_REVOCATION is on).
export function createAdminOwnerService({ users, gyms, checkins, auditLog, gymService, gymPayoutOwner = null, onOwnerRemoved = async () => {}, onOwnerChange = async () => {} }) {
  /** Owners other than `exceptId` that hold `gymId` (as stored now). */
  async function otherOwnersOf(gymId, exceptId) {
    return (await users.filterByColumnAsync('userType', 'gym_operator')).filter(o => o.id !== exceptId && gymIdsOf(o).includes(gymId));
  }
  /**
   * FBS-1.0b B1: a gym changed hands when an owner left it and another owner holds it afterwards, or when an owner
   * gained a gym nobody else held. Its staff then worked for the previous ownership.
   */
  async function changedHands({ ownerId, left = [], gained = [], heldBefore = new Map() }) {
    const out = [];
    for (const g of left) if ((await otherOwnersOf(g, ownerId)).length) out.push(g);
    for (const g of gained) if (!(heldBefore.get(g) || []).length) out.push(g);
    return out;
  }
  async function reportChange(gymIds, actorId, reason) {
    if (!gymIds.length) return;
    try { await onOwnerChange({ gymIds, actorId, reason }); } catch (err) { console.warn('[admin-owner] staff unassignment failed:', err?.message); }
  }
  /** Strip internal/sensitive fields from owner records for list responses. */
  function slimOwnerRow(row) {
    if (!row) return row;
    const { passwordHash, startPasswordHash, firebaseUid, aclPermissions, memberProfile, portalUser, onboardingCompleted, ...rest } = row;
    return rest;
  }

  function hydrateGymOwner(row) {
    const ids = row.gymIds || (row.gymId ? [row.gymId] : []);
    const linkedGyms = ids.map(id => gyms.find(g => g.id === id)).filter(Boolean).map(gymService.slimGymRef);
    return { ...slimOwnerRow(row), gymIds: ids, accountStatus: row.accountStatus || 'active', gym: linkedGyms[0] || null, gyms: linkedGyms };
  }

  async function list() {
    // Pushed-down SQL WHERE instead of loading + JS-filtering the entire
    // users table (this endpoint was previously the slowest owner-facing
    // list on the portal — a single indexed column lookup vs. scanning and
    // JSON-round-tripping every user row on every request).
    const allOwners = await users.filterByColumnAsync('userType', 'gym_operator');
    return allOwners
      .map(hydrateGymOwner)
      .sort((a, b) => String(a.displayName || a.email || '').localeCompare(String(b.displayName || b.email || '')));
  }

  /**
   * Lightweight reference list — just enough to render an owner-select
   * dropdown and map gym -> owner (id/displayName/email/gymIds). Used by
   * pages (like the gyms table) that only need owner *names*, not full
   * profiles, to avoid pulling the full ~200KB owner payload.
   */
  async function listRefs() {
    const allOwners = await users.filterByColumnAsync('userType', 'gym_operator');
    return allOwners
      .map(row => ({
        id: row.id,
        displayName: row.displayName || null,
        email: row.email || null,
        gymId: row.gymId || null,
        gymIds: row.gymIds || (row.gymId ? [row.gymId] : []),
      }))
      .sort((a, b) => String(a.displayName || a.email || '').localeCompare(String(b.displayName || b.email || '')));
  }

  async function upsert({ body, actor, actorId = actor?.sub }) {
    if (!body.id && !body.email) return { error: 'email_required', status: 400 };
    if (body.gymId && !gyms.find(g => g.id === body.gymId)) return { error: 'gym_not_found', status: 400 };
    const id = body.id || `usr_${randomUUID().slice(0, 8)}`;
    const prior = await users.findByIdAsync(id);
    const email = normalizeEmail(body.email);
    const duplicateEmail = email && await users.findAsync(
      u => sameEmail(u.email, email) && u.userType === 'gym_operator' && u.id !== id,
    );
    if (duplicateEmail) return { error: 'email_already_used', status: 409, existingRole: duplicateEmail.userType };

    const gymIds = Array.isArray(body.gymIds) ? body.gymIds : (prior?.gymIds || (body.gymId ? [body.gymId] : (prior?.gymId ? [prior.gymId] : [])));
    // Linking an owner is what makes a directory listing "claimed": the directory supervisor's decision, not `owners` alone.
    const held = gymIdsOf(prior);
    for (const gymId of [...new Set([...gymIds, body.gymId].filter(Boolean))].filter(g => !held.includes(g))) {
      const gym = gyms.find(g => g.id === gymId);
      if (!isDirectoryOnly(gym)) continue;
      if (!mayManageListings(actor)) return needsScope(DIRECTORY_MANAGE);
      if (gym.mergedIntoGymId || gym.archivedAt) return { error: gym.archivedAt ? 'listing_archived' : 'listing_merged', status: 409 };
    }
    // FBS-1.0b B1: who held each newly given gym before this change (read before the save).
    const heldBeforeGain = new Map();
    for (const g of gymIds.filter(x => !held.includes(x))) heldBeforeGain.set(g, (await otherOwnersOf(g, id)).map(o => o.id));
    const row = {
      id,
      userType: 'gym_operator',
      email: email ?? prior?.email,
      displayName: body.displayName ?? prior?.displayName ?? null,
      phone: body.phone ?? prior?.phone ?? null,
      photoUrl: body.photoUrl ?? prior?.photoUrl ?? null,
      // An explicit list is the whole answer: an emptied one takes the last gym off the account too.
      gymId: gymIds[0] || (Array.isArray(body.gymIds) ? null : (body.gymId || prior?.gymId || null)),
      gymIds,
      onboardingCompleted: body.onboardingCompleted ?? prior?.onboardingCompleted ?? false,
      accountStatus: body.accountStatus ?? prior?.accountStatus ?? 'active',
      approvalStatus: body.approvalStatus ?? prior?.approvalStatus ?? 'approved',
      createdAt: prior?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    await users.upsertAsync(u => u.id === id, row);
    await auditLog.insertAsync({
      id: randomUUID(), at: new Date().toISOString(),
      actor: actorId, action: prior ? 'gym_owner_updated' : 'gym_owner_created',
      target: id, before: userAuditSnapshot(prior), after: userAuditSnapshot(row)
    });
    // Gym payout owner: taken off a gym they were the payout owner of → cleared
    // (audited). A gym that now has 2+ owners and none named is reported, so
    // the admin knows its payouts wait for a payout owner (GYM_PAYOUT_OWNER on).
    const leftGyms = gymIdsOf(prior).filter(g => !row.gymIds.includes(g));
    if (gymPayoutOwner && leftGyms.length) await gymPayoutOwner.clearForRemovedOwner({ ownerId: id, gymIds: leftGyms, actorId, reason: 'owner_removed_from_gym' });
    const gainedGyms = row.gymIds.filter(g => !gymIdsOf(prior).includes(g));
    await reportChange(await changedHands({ ownerId: id, left: leftGyms, gained: gainedGyms, heldBefore: heldBeforeGain }), actorId, 'owner_reassigned');
    const owner = hydrateGymOwner(row);
    const needing = gymPayoutOwner ? await gymPayoutOwner.gymsNeedingPayoutOwner(row.gymIds) : [];
    return { created: !prior, owner: needing.length ? { ...owner, payoutOwnerRequiredGymIds: needing } : owner };
  }

  async function remove({ id, actorId, reason: rawReason }) {
    const checked = checkReason(rawReason);
    if (checked.error) return checked;
    const prior = await users.findAsync(u => u.id === id && u.userType === 'gym_operator');
    if (!prior) return { error: 'not_found', status: 404 };
    if (prior.gymId && await checkins.findAsync(c => c.gymId === prior.gymId)) return { error: 'gym_owner_has_checkin_activity', status: 409 };
    // Not best-effort: the audit row is written FIRST (a delete cannot be put back), so if it fails nothing is deleted.
    await auditLog.insertAsync({
      id: randomUUID(), at: new Date().toISOString(),
      actor: actorId, action: 'gym_owner_deleted',
      target: prior.id, before: userAuditSnapshot(prior), after: null,
      reason: checked.reason
    });
    if (gymPayoutOwner) await gymPayoutOwner.clearForRemovedOwner({ ownerId: prior.id, gymIds: gymIdsOf(prior), actorId, reason: 'owner_deleted' });
    const removed = await users.removeAsync(u => u.id === prior.id);
    await reportChange(await changedHands({ ownerId: prior.id, left: gymIdsOf(prior) }), actorId, 'owner_deleted');
    try { await onOwnerRemoved(prior); } catch (err) { console.warn('[admin-owner-delete] follow-up failed:', err?.message); }
    return { owner: removed };
  }

  return { hydrateGymOwner, list, listRefs, upsert, remove };
}
