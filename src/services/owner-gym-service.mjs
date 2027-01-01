// Owner/operator gym management service — self-registration, gym CRUD scoped
// to the owner's own gym(s), invoices/earnings, trainer↔gym linking.
import { initialPartnerState } from './gym-service.mjs';
import { publicCheckin } from '../shared/checkin-status.mjs';
import { gymCustomPassesOn, strictGymScopeOn } from '../shared/feature-flags.mjs';
import { randomUUID } from 'node:crypto';
import { OPEN_GATE } from './partner-gate.mjs';
import { hashPassword } from '../auth/password-credentials.mjs';
import { normalizePhone } from '../shared/identifiers.mjs';
import { checkMediaFields, storedMedia } from '../shared/media-src.mjs';
import { trainerMedia, PROFILE_LIMITS } from './trainer-service.mjs';
import { OWNERSHIP, isDirectoryOnly } from '../shared/gym-state.mjs';

// Gym photos are shown to every member: data URI or our own storage path only (media-src.mjs).
// At most GYM_MAX_IMAGES of each, counted before anything is decoded. A gym stored with more before
// the cap can still be edited (hours, name, fewer photos), but its galleries never grow.
export const GYM_MAX_IMAGES = 10;
// Photos already on the gym are accepted unchanged in their own field (the app sends the whole
// gallery back). The one carry-over allowed: a stored image may be sent as its own thumbnail, which
// the app does when a photo has no recorded thumbnail (gym_form_page). Never thumbnails → images.
const gymMediaProblem = (row, prior, actor) => checkMediaFields(
  { images: row.images, thumbnails: row.thumbnails },
  {
    kept: { images: storedMedia(prior?.images), thumbnails: storedMedia(prior?.thumbnails, prior?.images) },
    maxItems: { images: GYM_MAX_IMAGES, thumbnails: GYM_MAX_IMAGES },
    capFloor: { images: prior?.images?.length ?? 0, thumbnails: prior?.thumbnails?.length ?? 0 },
    actor,
  },
);
const actorOf = person => person?.personId || person?.id || null;

// A listing whose owner is confirmed but whose set-up has not started. Its owner may already get the partner profile
// ready: none of these is on the public listing (its photos are GymListingPhoto), and nothing can be sold with them.
const CLAIMED_RATES = ['ratePerDay', 'ratePerWeek', 'ratePerMonth'];
const CLAIMED_RATE_MAX = 10_000_000;
const CLAIMED_PROFILE = ['images', 'thumbnails', 'equipment', 'classes', 'trainerPass', 'ownPassesOnly'];
// What the public sees stays FitFlex's until set-up starts. The app sends the whole form, so a change here is answered
// (`notSaved`) instead of refusing the photos that came with it.
const CLAIMED_PUBLIC = ['name', 'location', 'coordinates', 'operatingHours', 'amenities', 'description'];
const comparable = (key, v) => {
  if (key === 'coordinates') return v?.lat == null || v?.lng == null ? null : `${Number(v.lat)},${Number(v.lng)}`;
  if (Array.isArray(v)) return v.length ? JSON.stringify(v) : null;
  return typeof v === 'string' ? v.trim() || null : v == null ? null : JSON.stringify(v);
};

// What a gym owner may set when they add a trainer (the trainer edits it after).
const OWNER_TRAINER_FIELDS = Object.freeze([
  'phone', 'photoUrl', 'images', 'imageThumbnails', 'gender', 'specialties', 'bio',
  'hourlyRateTzs', 'sessionRateCurrency', 'experienceYears', 'availability', 'socialLinks',
]);

// onGymRemoved(gymId): follow-ups once an owner deleted a gym (partner media purge, functions#277 review M2).
export function createOwnerGymService({ gyms, users, trainers, invoices, auditLog, gymService, trainerService, partnerGate = OPEN_GATE, gymPayoutOwner = null, passLabels = null, onGymRemoved = async () => {},
  // The last owner left a gym (R-03): (gym, actorId) → void. Stops new sales and visits until FitFlex staff decide.
  onLastOwnerLeft = null,
  // FBS-1.0b B1: ({ gymIds, actorId, reason }) → the gym changed hands (another owner holds it after this owner left);
  // its staff are taken off it (a no-op unless STAFF_SESSION_REVOCATION is on).
  onOwnerChange = async () => {} }) {
  const lastOwnerLeft = onLastOwnerLeft || (async (gym) => {
    // The last owner left a trading gym: it stops taking new sales and visits until an admin decides (R-03). Paid
    // plans, visits, invoices and payouts are kept; the database flags it for owner review once it has no owner.
    if (gym.commercialStatus === 'active' || gym.status === 'active') {
      await gyms.updateAsync(g => g.id === gym.id, {
        commercialStatus: 'suspended', commercialStatusReason: 'owner_removed_pending_admin_review', listingVisibility: 'unlisted', status: 'suspended',
      });
    }
  });
  // Set by FitFlex, never by the owner: the verified badge, commission,
  // homepage placement, status and payout/tax details. Payout details for new
  // partners come from their verified KYC payout account.
  const ADMIN_ONLY_FIELDS = ['verified', 'commissionRate', 'homepageVisible', 'homepagePriority', 'status',
    'paymentBank', 'paymentNumber', 'paymentNotes', 'tinNumber'];
  const ownerInput = (body = {}) => Object.fromEntries(Object.entries(body).filter(([key]) => !ADMIN_ONLY_FIELDS.includes(key)));

  // A new gym is active at once. Until its owner's KYC is approved it shows as
  // not verified and FitFlex Pass members cannot check in (see partner-gate).
  const newGymStatus = async () => 'active';

  const ownerGymIdsOf = (owner) => owner?.gymIds || (owner?.gymId ? [owner.gymId] : []);

  // Sync the trainer↔gym join from an owner's trainerIds list. Removals are the
  // owner's call: any trainer at this gym who is not in the list loses it. Adds
  // are not: a trainer joins a gym only by asking (applyToGym) and the owner
  // approving, so an id in the list links only a trainer with a pending request
  // for this gym — that counts as approving it. Any other id is skipped and
  // returned, never linked (owner-side linking without consent, 2026-10-22).
  async function syncTrainersForGym(gymId, trainerIdList, actorId = null) {
    const desired = new Set(Array.isArray(trainerIdList) ? trainerIdList.filter(Boolean) : []);
    const current = trainers.filter(t => Array.isArray(t.gymIds) && t.gymIds.includes(gymId));
    for (const t of current) {
      if (!desired.has(t.id)) {
        const remaining = (t.gymIds || []).filter(id => id !== gymId);
        await trainers.updateAsync(x => x.id === t.id, { gymIds: remaining });
      }
    }
    const notLinked = [];
    for (const tid of desired) {
      const t = trainers.find(x => x.id === tid);
      if (!t) { notLinked.push(tid); continue; }
      const existing = t.gymIds || [];
      if (existing.includes(gymId)) continue;
      const pendingGymIds = t.pendingGymIds || [];
      if (!pendingGymIds.includes(gymId)) { notLinked.push(tid); continue; }
      const patch = { gymIds: [...existing, gymId], pendingGymIds: pendingGymIds.filter(id => id !== gymId) };
      await trainers.updateAsync(x => x.id === tid, patch);
      await auditLog.insertAsync({
        id: randomUUID(), at: new Date().toISOString(), actor: actorId, action: 'trainer_join_approved',
        target: tid, before: { pendingGymIds }, after: patch,
      });
    }
    return { notLinked };
  }

  async function registerOwner({ user, body }) {
    const gymList = Array.isArray(body.gyms) ? body.gyms : [];
    if (gymList.length === 0) return { error: 'at_least_one_gym_required', status: 400 };
    // The contact phone is unique per account type. Settle it before any gym is saved, so a number
    // that belongs to another account is a clean 409 and leaves no half-registered gyms behind.
    let phone = user.phone;
    const sent = body.phone ? normalizePhone(body.phone) : null;
    if (body.phone && !sent) return { error: 'invalid_phone', status: 400 };
    if (sent && sent !== normalizePhone(user.phone)) {
      const taken = await users.filterAsync(u => u.id !== user.id && u.userType === user.userType && u.phone && normalizePhone(u.phone) === sent);
      if (taken.length) return { error: 'phone_in_use', status: 409 };
      phone = body.phone;
    }
    const status = await newGymStatus(user);
    const createdGyms = [];
    const gymIds = [];
    const rows = [];
    const trainersNotLinked = [];
    for (const [index, g] of gymList.entries()) {
      const gymData = ownerInput(g);
      if (!gymData.images && Array.isArray(gymData.imagePaths)) {
        gymData.images = gymData.imagePaths;
        delete gymData.imagePaths;
      }
      // Always a new gym: an id sent by the caller could name someone else's. The id is drawn when it is saved (R-01).
      delete gymData.id;
      const row = gymService.normalizeGymPayload(gymData, {});
      // Every gym is checked before any is saved, so a bad photo leaves nothing half-registered.
      const badMedia = await gymMediaProblem(row, null, actorOf(user));
      if (badMedia) return { ...badMedia, gymIndex: index };
      rows.push([g, row]);
    }
    for (const [g, draft] of rows) {
      // Insert only, under a fresh id: never over another gym (R-01).
      const saved = await gymService.insertNewGym({ ...draft, status, ...initialPartnerState({ status, origin: 'partner_signup', owned: true }) });
      if (saved.error) return saved;
      const row = saved.gym;
      createdGyms.push(row);
      gymIds.push(row.id);

      // A brand-new gym has no join requests yet, so no trainer is linked from here.
      if (Array.isArray(g.trainerIds) && g.trainerIds.length) {
        const { notLinked } = await syncTrainersForGym(row.id, g.trainerIds, actorOf(user));
        trainersNotLinked.push(...notLinked);
      }
    }
    await users.upsertAsync(u => u.id === user.id, {
      ...user,
      displayName: body.displayName || user.displayName,
      phone,
      gymId: gymIds[0],
      gymIds,
      onboardingCompleted: true,
    });
    return { gyms: createdGyms, gymIds, ...(trainersNotLinked.length ? { trainersNotLinked } : {}) };
  }

  async function myGyms(owner) {
    const ids = ownerGymIdsOf(owner);
    const owned = [];
    for (const id of ids) {
      const gym = await gyms.findByIdAsync(id);
      // Never a co-owner's id; with GYM_PAYOUT_OWNER on, isPayoutOwner (boolean).
      if (gym) owned.push(gymPayoutOwner ? await gymPayoutOwner.forOwner(gym, owner.id) : gym);
    }
    return owned;
  }

  async function myInvoices(owner) {
    const ids = ownerGymIdsOf(owner);
    const allInv = await invoices.filterAsync(i => ids.includes(i.gymId));
    allInv.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
    return allInv;
  }

  async function myEarnings({ owner, requestedGymId }) {
    const ownedGymIds = ownerGymIdsOf(owner);
    // FBS-1.0b C (STRICT_GYM_SCOPE): a gym that is not the caller's is refused instead of replaced by all of theirs.
    if (requestedGymId && !ownedGymIds.includes(requestedGymId) && strictGymScopeOn()) return { error: 'not_your_gym', status: 403 };
    const ids = requestedGymId && ownedGymIds.includes(requestedGymId) ? [requestedGymId] : ownedGymIds;
    const paid = await invoices.filterAsync(i => ids.includes(i.gymId) && i.status === 'paid');
    const totalPaid = paid.reduce((s, i) => s + (i.amount || 0), 0);
    const pending = await invoices.filterAsync(i => ids.includes(i.gymId) && i.status === 'unpaid');
    const totalPending = pending.reduce((s, i) => s + (i.amount || 0), 0);
    return { totalPaid, totalPending, paidCount: paid.length, pendingCount: pending.length };
  }

  async function gymCheckIns({ owner, gymId, checkins }) {
    const ids = ownerGymIdsOf(owner);
    if (!ids.includes(gymId)) return { error: 'not_your_gym', status: 403 };
    const allGymCheckins = await checkins.filterAsync(c => c.gymId === gymId);
    const list = allGymCheckins.sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp)).slice(0, 100).map(c => ({ ...publicCheckin(c) }));
    // GYM_CUSTOM_PASSES: `pass: { name, category } | null`, one batched lookup of this page's purchase ids. Off: no key.
    if (passLabels && gymCustomPassesOn()) {
      const labels = await passLabels(list.map(c => c.passPurchaseId));
      for (const c of list) c.pass = (c.passPurchaseId && labels.get(c.passPurchaseId)) || null;
    }
    return { list };
  }

  /**
   * The owner of a claimed listing gets its partner profile ready (photos, equipment, classes, their prices) before
   * FitFlex starts the set-up. The gym stays a listing: its state, tier, commission and pass rate are not touched, and
   * staff see the owner's prices when they set the terms (gym-activation-service).
   */
  async function updateClaimedListing({ owner, prior, body }) {
    if (prior.ownershipStatus !== OWNERSHIP.CLAIMED || prior.mergedIntoGymId || prior.archivedAt) return { error: 'gym_not_active_yet', status: 409 };
    const sent = ownerInput(body);
    const patch = {};
    for (const k of CLAIMED_RATES) {
      if (sent[k] === undefined) continue;
      const rate = sent[k] === null || sent[k] === '' ? 0 : Number(sent[k]);
      if (!Number.isInteger(rate) || rate < 0 || rate > CLAIMED_RATE_MAX) return { error: 'invalid_field', status: 400, field: k };
      patch[k] = rate || null; // no price is no price: a listing never carries a placeholder
    }
    const row = gymService.normalizeGymPayload(Object.fromEntries(CLAIMED_PROFILE.filter(k => sent[k] !== undefined).map(k => [k, sent[k]])), prior);
    const badMedia = await gymMediaProblem(row, prior, actorOf(owner));
    if (badMedia) return badMedia;
    for (const k of CLAIMED_PROFILE) if (sent[k] !== undefined) patch[k] = row[k];
    const notSaved = CLAIMED_PUBLIC.filter(k => sent[k] !== undefined && comparable(k, sent[k]) !== comparable(k, prior[k]));
    const gym = Object.keys(patch).length ? (await gyms.updateAsync(g => g.id === prior.id, patch)) || { ...prior, ...patch } : prior;
    return { gym, trainersNotLinked: [], notSaved };
  }

  async function updateGym({ owner, gymId, body }) {
    const ids = ownerGymIdsOf(owner);
    if (!ids.includes(gymId)) return { error: 'not_your_gym', status: 403 };
    const prior = gyms.find(g => g.id === gymId);
    if (!prior) return { error: 'gym_not_found', status: 404 };
    if (isDirectoryOnly(prior)) return updateClaimedListing({ owner, prior, body });
    // The classification is FitFlex's, set after inspection: an owner may
    // propose one when adding a gym, but never change it afterwards. A gym
    // leaving free-online mode goes back to Standard until FitFlex classifies it.
    const { tier: _tier, ...input } = ownerInput(body);
    const tier = prior.tier === 'online' ? 'standard' : prior.tier;
    const row = gymService.normalizeGymPayload({ ...input, tier, id: prior.id }, prior);
    const badMedia = await gymMediaProblem(row, prior, actorOf(owner));
    if (badMedia) return badMedia;
    await gyms.upsertAsync(g => g.id === row.id, row);
    const { notLinked } = Array.isArray(body.trainerIds) ? await syncTrainersForGym(row.id, body.trainerIds, actorOf(owner)) : { notLinked: [] };
    return { gym: row, trainersNotLinked: notLinked };
  }

  async function createGym({ owner, body }) {
    if (!body.name) return { error: 'name_required', status: 400 };
    const { id: _ignoredId, ...input } = ownerInput(body);
    const draft = gymService.normalizeGymPayload(input, {});
    const badMedia = await gymMediaProblem(draft, null, actorOf(owner));
    if (badMedia) return badMedia;
    // Insert only, under a fresh id: never over another gym (R-01).
    const status = await newGymStatus(owner);
    const saved = await gymService.insertNewGym({ ...draft, status, ...initialPartnerState({ status, origin: 'partner_signup', owned: true }) });
    if (saved.error) return saved;
    const row = saved.gym;
    const id = row.id;
    const { notLinked } = Array.isArray(body.trainerIds) && body.trainerIds.length
      ? await syncTrainersForGym(row.id, body.trainerIds, actorOf(owner)) : { notLinked: [] };
    const currentGymIds = ownerGymIdsOf(owner);
    const updatedGymIds = [...currentGymIds, id];
    await users.upsertAsync(u => u.id === owner.id, { ...owner, gymIds: updatedGymIds, gymId: updatedGymIds[0], onboardingCompleted: true });
    return { gym: row, trainersNotLinked: notLinked };
  }

  /**
   * An owner "removes" a gym from their account (R-03). Nothing is deleted: the gym, its visits, invoices, payouts,
   * trainers, bookings, plans, reviews and settlements all stay. What changes:
   *   - this owner's link to the gym ends (their account no longer lists it);
   *   - when other owners remain, that is all (`owner_unlinked`);
   *   - when this was the last owner (`removal_requested`): the gym stops taking new sales and visits (suspended,
   *     reason owner_removed) until FitFlex staff decide what happens to it, and the owner's own photos and logos
   *     for it are taken down, as before.
   * → { ok: true, outcome } | { error, status }.
   */
  async function deleteGym({ owner, gymId }) {
    // Staff run a gym; they do not own it, so they cannot take it off anyone's account.
    if (owner?.userType && owner.userType !== 'gym_operator') return { error: 'owner_only', status: 403 };
    const ids = ownerGymIdsOf(owner);
    if (!ids.includes(gymId)) return { error: 'not_your_gym', status: 403 };
    const gym = await gyms.findByIdAsync(gymId);
    const updatedGymIds = ids.filter(id => id !== gymId);
    await users.updateByIdAsync(owner.id, {
      gymIds: updatedGymIds,
      gymId: updatedGymIds[0] || null,
      onboardingCompleted: updatedGymIds.length > 0,
    });
    if (gymPayoutOwner?.clearForRemovedOwner) {
      try { await gymPayoutOwner.clearForRemovedOwner({ ownerId: owner.id, gymIds: [gymId], actorId: actorOf(owner), reason: 'owner_removed_from_gym' }); } catch (err) { console.warn('[owner-gym-remove] payout owner cleanup failed:', err?.message); }
    }
    const others = (await users.filterByColumnAsync('userType', 'gym_operator'))
      .filter(o => o.id !== owner.id && ownerGymIdsOf(o).includes(gymId));
    const outcome = gym && !others.length ? 'removal_requested' : 'owner_unlinked';
    if (others.length) {
      try { await onOwnerChange({ gymIds: [gymId], actorId: actorOf(owner), reason: 'owner_left_gym' }); } catch (err) { console.warn('[owner-gym-remove] staff unassignment failed:', err?.message); }
    }
    if (outcome === 'removal_requested') {
      await lastOwnerLeft(gym, actorOf(owner));
      try { await onGymRemoved(gymId); } catch (err) { console.warn('[owner-gym-remove] follow-up failed:', err?.message); }
    }
    await auditLog.insertAsync({
      id: randomUUID(), at: new Date().toISOString(), actor: actorOf(owner),
      action: outcome === 'removal_requested' ? 'gym_owner_removal_requested' : 'gym_owner_left',
      target: gymId, before: { ownerId: owner.id, gymIds: ids }, after: { ownerId: owner.id, gymIds: updatedGymIds, outcome },
    });
    return { ok: true, outcome };
  }

  /**
   * A trainer's profile belongs to the trainer: contact details, specialties,
   * bio, rate, availability, photos and social handles are edited only by
   * them. A gym owner adds a trainer, approves or rejects a join request, and
   * removes the trainer from the gym — never edits the profile.
   */
  async function updateTrainer({ owner, trainerId }) {
    const ownerGymIds = ownerGymIdsOf(owner);
    const trainer = trainers.find(t => t.id === trainerId);
    if (!trainer) return { error: 'trainer_not_found', status: 404 };
    const tGymIds = trainer.gymIds || [];
    if (!tGymIds.some(id => ownerGymIds.includes(id))) return { error: 'trainer_not_at_your_gym', status: 403 };
    return { error: 'trainer_profile_not_editable', status: 403 };
  }

  async function createTrainer({ owner, body }) {
    const gymId = String(body.gymId || body.gymIds?.[0] || '');
    const ownerGymIds = ownerGymIdsOf(owner);
    if (!gymId) return { error: 'gym_required', status: 400 };
    if (!ownerGymIds.includes(gymId)) return { error: 'not_your_gym', status: 403 };
    const displayName = String(body.displayName || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const initialPin = String(body.initialPin || '');
    if (!displayName) return { error: 'display_name_required', status: 400 };
    if (!email) return { error: 'email_required', status: 400 };
    if (!/^\d{4}$/.test(initialPin)) return { error: 'invalid_pin', status: 400 };
    if (await users.findAsync(u => u.userType === 'trainer' && String(u.email || '').toLowerCase() === email)) {
      return { error: 'email_already_used', status: 409 };
    }
    if (trainers.find(t => String(t.email || '').toLowerCase() === email)) {
      return { error: 'email_already_used', status: 409 };
    }

    const now = new Date().toISOString();
    const userId = `usr_${randomUUID().slice(0, 8)}`;
    const trainerId = `trn_${randomUUID().slice(0, 8)}`;
    const user = {
      id: userId, userType: 'trainer', email, phone: body.phone || null,
      displayName, passwordHash: await hashPassword(initialPin), accountStatus: 'active',
      approvalStatus: 'approved', onboardingCompleted: true, gymId, gymIds: [gymId],
      createdAt: now, updatedAt: now,
    };
    // Only the starting details an owner may give; never verification,
    // ratings, listing position or links to other gyms.
    const starting = Object.fromEntries(
      OWNER_TRAINER_FIELDS.filter(k => body[k] !== undefined).map(k => [k, body[k]]),
    );
    const trainer = trainerService.normalizeTrainerPayload({
      ...starting, id: trainerId, userId, email, displayName, gymIds: [gymId],
      status: 'active', approvalStatus: 'approved',
    }, {});
    const badMedia = await checkMediaFields(trainerMedia(trainer), {
      maxItems: { images: PROFILE_LIMITS.images, imageThumbnails: PROFILE_LIMITS.images }, actor: actorOf(owner),
    });
    if (badMedia) return badMedia;
    await users.upsertAsync(u => u.id === userId, user);
    await trainers.upsertAsync(t => t.id === trainerId, trainer);
    await auditLog.insertAsync({
      id: randomUUID(), at: now, actor: owner.id, action: 'trainer_created_by_owner',
      target: trainerId, before: null, after: trainer,
    });
    return { trainer: trainerService.hydrateTrainer(trainer) };
  }

  async function removeTrainer({ owner, trainerId }) {
    const ownerGymIds = ownerGymIdsOf(owner);
    const trainer = trainers.find(t => t.id === trainerId);
    if (!trainer) return { error: 'trainer_not_found', status: 404 };
    const tGymIds = trainer.gymIds || [];
    // FBS-1.0b C (STRICT_GYM_SCOPE): a trainer at none of the caller's gyms is refused (it answered ok, changing nothing).
    if (!tGymIds.some(id => ownerGymIds.includes(id)) && strictGymScopeOn()) return { error: 'trainer_not_at_your_gym', status: 403 };
    const remainingGymIds = tGymIds.filter(id => !ownerGymIds.includes(id));
    await trainers.updateAsync(t => t.id === trainer.id, { gymIds: remainingGymIds });
    return { ok: true };
  }

  function listTrainers({ owner, requestedGymId }) {
    const ownerGymIds = ownerGymIdsOf(owner);
    // FBS-1.0b C (STRICT_GYM_SCOPE): as myEarnings.
    if (requestedGymId && !ownerGymIds.includes(requestedGymId) && strictGymScopeOn()) return { error: 'not_your_gym', status: 403 };
    const scopeGymIds = requestedGymId && ownerGymIds.includes(requestedGymId) ? [requestedGymId] : ownerGymIds;
    return trainers.filter(t => (t.gymIds || []).some(id => scopeGymIds.includes(id))).map(trainerService.hydrateTrainer);
  }

  function pendingTrainers({ owner }) {
    const ownerGymIds = ownerGymIdsOf(owner);
    return trainers
      .filter(t => (t.pendingGymIds || []).some(id => ownerGymIds.includes(id)))
      .map(t => ({
        ...trainerService.hydrateTrainer(t),
        pendingGyms: (t.pendingGymIds || [])
          .filter(id => ownerGymIds.includes(id))
          .map(id => gyms.find(g => g.id === id))
          .filter(Boolean),
      }));
  }

  async function decideTrainerJoin({ owner, trainerId, gymId, decision, actorId }) {
    const ownerGymIds = ownerGymIdsOf(owner);
    if (!gymId) return { error: 'gymId_required', status: 400 };
    if (!['approve', 'reject'].includes(decision)) return { error: 'invalid_decision', status: 400 };
    if (!ownerGymIds.includes(gymId)) return { error: 'not_your_gym', status: 403 };

    const trainer = trainers.find(t => t.id === trainerId);
    if (!trainer) return { error: 'trainer_not_found', status: 404 };
    const pendingGymIds = trainer.pendingGymIds || [];
    if (!pendingGymIds.includes(gymId)) return { error: 'no_pending_request_for_gym', status: 400 };

    const remainingPending = pendingGymIds.filter(id => id !== gymId);
    const patch = { pendingGymIds: remainingPending };
    if (decision === 'approve') {
      const gymIds = trainer.gymIds || [];
      patch.gymIds = gymIds.includes(gymId) ? gymIds : [...gymIds, gymId];
    }
    const updated = await trainers.updateAsync(t => t.id === trainer.id, patch);
    await auditLog.insertAsync({
      id: randomUUID(), at: new Date().toISOString(),
      actor: actorId, action: decision === 'approve' ? 'trainer_join_approved' : 'trainer_join_rejected',
      target: trainer.id, before: { pendingGymIds }, after: patch,
    });
    return { trainer: trainerService.hydrateTrainer(updated) };
  }

  return {
    ownerGymIdsOf, syncTrainersForGym, registerOwner, myGyms, myInvoices, myEarnings, gymCheckIns,
    updateGym, createGym, deleteGym, createTrainer, updateTrainer, removeTrainer, listTrainers, pendingTrainers, decideTrainerJoin,
  };
}
