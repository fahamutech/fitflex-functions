// Trainer service — catalogue CRUD, self-service profile + gym applications.
import { GYM_PURPOSES, LEGACY_GYM_GATE } from '../shared/gym-eligibility.mjs';
import { randomUUID } from 'node:crypto';
import { OPEN_GATE } from './partner-gate.mjs';
import { parseStringList } from '../shared/parse-list.mjs';
import { checkMediaFields, storedMedia, signInPhotoOrNull } from '../shared/media-src.mjs';
import { normalizeAvailability, normalizeSocialLinks } from '../shared/trainer-access.mjs';

/**
 * What a trainer may send when registering their own profile. Everything else
 * on the row is FitFlex's: the verified badge, rating and review count, listing
 * position and visibility, status, gym links, account id and email.
 */
export const TRAINER_REGISTER_FIELDS = Object.freeze([
  'displayName', 'fullName', 'nickname', 'photoUrl', 'images', 'imageThumbnails', 'gender', 'specialties', 'bio',
  'phone', 'hourlyRateTzs', 'sessionRateCurrency', 'experienceYears', 'availability', 'socialLinks',
]);

/** Limits on what a trainer can put on their own profile. */
export const PROFILE_LIMITS = Object.freeze({ name: 80, bio: 2000, specialties: 20, images: 8, nickname: 30 });

/**
 * The optional name a trainer chooses for clients to see. Returns the cleaned
 * value (null = none) or `false` when it cannot be used: 2 to 30 characters,
 * starting with a letter or number; letters, numbers, spaces and . _ ' -.
 */
export function cleanNickname(value) {
  const v = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!v) return null;
  if (v.length < 2 || v.length > PROFILE_LIMITS.nickname) return false;
  return /^[\p{L}\p{N}][\p{L}\p{N} ._'-]*$/u.test(v) ? v : false;
}

/**
 * A trainer's names. `displayName` is what everyone sees: the nickname when
 * there is one, otherwise the trainer's own name (`fullName`). A `displayName`
 * sent by a caller is the trainer's own name — unless it is just the nickname
 * being echoed back by a form that loaded it.
 */
export function trainerNames(body = {}, prior = {}) {
  const priorFull = prior.fullName ?? prior.displayName ?? null;
  const echoed = prior.nickname && body.displayName === prior.displayName;
  const given = body.fullName ?? (echoed ? null : body.displayName);
  const fullName = (given != null && String(given).trim()) ? String(given).trim().slice(0, PROFILE_LIMITS.name) : priorFull;
  const cleaned = body.nickname !== undefined ? cleanNickname(body.nickname) : (prior.nickname ?? null);
  const nickname = cleaned === false ? (prior.nickname ?? null) : cleaned;
  return { fullName, nickname, displayName: nickname || fullName };
}
/**
 * What anyone may see of a trainer (GET /trainers, GET /trainers/:id and
 * trainer discovery are open to the world). A list of what is shown, so a new
 * column stays private until it is added here. Contact details, the account
 * id, pending gym applications and listing controls are never in it.
 */
const PUBLIC_TRAINER_FIELDS = Object.freeze([
  'id', 'displayName', 'photoUrl', 'images', 'imageThumbnails', 'gender', 'specialties', 'bio',
  'rating', 'reviewCount', 'hourlyRateTzs', 'sessionRateCurrency', 'experienceYears',
  'gymIds', 'gyms', 'status', 'verified', 'bookable', 'availability', 'socialLinks',
]);
/** A gym's business details, which a trainer's public card must not carry. */
const PRIVATE_GYM_FIELDS = Object.freeze([
  'commissionRate', 'paymentBank', 'paymentNumber', 'paymentNotes', 'tinNumber', 'homepageVisible', 'homepagePriority',
]);

/** The image fields of a trainer row or patch, for checkMediaFields. */
export const trainerMedia = row => ({ photoUrl: row?.photoUrl, images: row?.images, imageThumbnails: row?.imageThumbnails });
/**
 * Per-field `kept` for a trainer save. photoUrl and images are one picture set (the profile picture
 * is images[0], and both the server and the app copy one into the other), so a stored value of
 * either may stay in either; thumbnails keep only stored thumbnails. `signInPhoto`: the account's
 * own sign-in photo, only when it passes the sign-in host allowlist (signInPhotoOrNull).
 */
/** What a stored trainer already holds, for checkMediaFields' capFloor (caps never block an existing gallery). */
export const trainerCapFloor = prior => ({ images: prior?.images?.length ?? 0, imageThumbnails: prior?.imageThumbnails?.length ?? 0 });
export function trainerKeptMedia(prior, { signInPhoto = null } = {}) {
  const pictures = storedMedia(prior?.photoUrl, prior?.images, signInPhotoOrNull(signInPhoto));
  return { photoUrl: pictures, images: pictures, imageThumbnails: storedMedia(prior?.imageThumbnails) };
}

export function publicTrainer(trainer) {
  if (!trainer) return trainer;
  const out = {};
  for (const k of PUBLIC_TRAINER_FIELDS) if (trainer[k] !== undefined) out[k] = trainer[k];
  if (Array.isArray(out.gyms)) {
    out.gyms = out.gyms.map(g => Object.fromEntries(Object.entries(g || {}).filter(([k]) => !PRIVATE_GYM_FIELDS.includes(k))));
  }
  return out;
}

export function createTrainerService({ trainers, gyms, trainerBookings, auditLog, gymService, partnerGate = OPEN_GATE,
  // A trainer asked to work at a gym: ({ gymId, trainer }) → void. Told to the gym's owner.
  onGymRequest = async () => {},
  // After an admin deletes a trainer profile (partner DOB review L3): (prior) → void. Never fails the delete.
  onTrainerRemoved = async () => {},
  // May a trainer apply to this gym now? (gym directory Phase 1 commerce gate.) Default: its status is 'active'.
  gymGate = LEGACY_GYM_GATE }) {
  const askedToJoin = async (gymIds, trainer) => {
    for (const gymId of gymIds) { try { await onGymRequest({ gymId, trainer }); } catch { /* best effort */ } }
  };
  function normalizeTrainerPayload(body = {}, prior = {}) {
    const gymIds = parseStringList(body.gymIds, prior.gymIds || []);
    const pendingGymIds = parseStringList(body.pendingGymIds, prior.pendingGymIds || []);
    const specialties = parseStringList(body.specialties, prior.specialties || []);
    const images = parseStringList(body.images, prior.images || (prior.photoUrl ? [prior.photoUrl] : []));
    const imageThumbnails = parseStringList(body.imageThumbnails, prior.imageThumbnails || []);
    return {
      id: body.id || prior.id || `trn_${randomUUID().slice(0, 8)}`,
      userId: body.userId ?? prior.userId ?? null,
      email: body.email ?? prior.email ?? null,
      phone: body.phone ?? prior.phone ?? null,
      ...trainerNames(body, prior),
      photoUrl: body.photoUrl ?? images[0] ?? prior.photoUrl ?? null,
      images,
      imageThumbnails,
      gender: body.gender ?? prior.gender ?? null,
      specialties,
      bio: body.bio ?? prior.bio ?? '',
      rating: Number(body.rating ?? prior.rating ?? 0),
      reviewCount: Number(body.reviewCount ?? prior.reviewCount ?? 0),
      hourlyRateTzs: Number(body.hourlyRateTzs ?? prior.hourlyRateTzs ?? 0),
      sessionRateCurrency: body.sessionRateCurrency ?? prior.sessionRateCurrency ?? 'TZS',
      experienceYears: Number(body.experienceYears ?? prior.experienceYears ?? 0),
      gymIds,
      pendingGymIds,
      status: ['active', 'inactive', 'suspended'].includes(body.status) ? body.status : (prior.status ?? 'active'),
      approvalStatus: body.approvalStatus ?? prior.approvalStatus ?? 'approved',
      verified: typeof body.verified === 'boolean'
        ? body.verified
        : (prior.verified ?? false),
      homepageVisible: typeof body.homepageVisible === 'boolean'
        ? body.homepageVisible
        : (prior.homepageVisible ?? true),
      homepagePriority: Number(body.homepagePriority ?? prior.homepagePriority ?? 0),
      availability: Array.isArray(body.availability) ? normalizeAvailability(body.availability) : (prior.availability || []),
      // Invalid handles are dropped here; the trainer's own edit rejects them (updateProfile).
      socialLinks: body.socialLinks !== undefined
        ? normalizeSocialLinks(body.socialLinks).links
        : (prior.socialLinks || {}),
      createdAt: prior.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  }

  function hydrateTrainer(row) {
    const linkedGyms = (row.gymIds || [])
      .map(id => gyms.find(g => g.id === id))
      .filter(Boolean)
      .map(gymService.slimGym);
    const pendingGyms = (row.pendingGymIds || [])
      .map(id => gyms.find(g => g.id === id))
      .filter(Boolean)
      .map(gymService.slimGym);
    return { ...row, gyms: linkedGyms, pendingGyms };
  }

  function findProfileByUser(userId) {
    return trainers.find(t => t.userId === userId || t.id === userId) || null;
  }

  /**
   * The signed-in trainer's profile, claiming it first when it has no account
   * yet. A profile created from the admin portal carries only an email; when
   * the trainer signs in with that (verified) email, it becomes theirs — until
   * then every self-service call answered trainer_profile_not_found.
   * Only an unlinked profile is ever claimed, and only when exactly one matches.
   */
  async function claimProfileForUser({ userId, email }) {
    const mine = findProfileByUser(userId);
    if (mine) return mine;
    const wanted = String(email || '').trim().toLowerCase();
    if (!wanted) return null;
    const unlinked = trainers.filter(t => !t.userId && String(t.email || '').trim().toLowerCase() === wanted);
    if (unlinked.length !== 1) return null;
    const claimed = await trainers.updateAsync(t => t.id === unlinked[0].id, { userId, updatedAt: new Date().toISOString() });
    await auditLog?.insertAsync?.({
      id: randomUUID(), at: new Date().toISOString(), actor: userId, action: 'trainer_profile_claimed',
      target: unlinked[0].id, before: { userId: null }, after: { userId },
    });
    return claimed || findProfileByUser(userId);
  }

  function list({ q, specialty }) {
    const query = String(q || '').toLowerCase();
    const spec = String(specialty || '').toLowerCase();
    return trainers
      .filter(t => (t.status === 'active' || t.status === 'inactive') && t.homepageVisible !== false)
      .filter(t => !query || t.displayName.toLowerCase().includes(query) || t.specialties.join(' ').toLowerCase().includes(query))
      .filter(t => !spec || t.specialties.some(s => s.toLowerCase().includes(spec)))
      .map(hydrateTrainer)
      .sort((a, b) => Number(b.homepagePriority || 0) - Number(a.homepagePriority || 0));
  }

  /**
   * Trainers members can see. Every active trainer is listed; `verified` is
   * the badge and `bookable` says whether they can be booked or connected
   * with yet (a new trainer cannot until their KYC is approved). Verified
   * trainers come first, each group in its usual order.
   *
   * These are full rows (ranking and eligibility need them): anything sent to
   * a caller goes through `publicTrainer` first.
   */
  async function listPublic(query) {
    const rows = list(query);
    const ok = await partnerGate.operationalUserIds(rows.map(t => t.userId));
    const shown = (await partnerGate.badgeTrainers(rows)).map(t => ({ ...t, bookable: !t.userId || ok.has(t.userId) }));
    return [...shown.filter(t => t.verified === true), ...shown.filter(t => t.verified !== true)];
  }

  async function getPublic(id) {
    const trainer = getActive(id);
    if (!trainer) return null;
    const [shown] = await partnerGate.badgeTrainers([trainer]);
    return { ...shown, bookable: await partnerGate.isOperational(trainer.userId) };
  }

  function getActive(id) {
    const trainer = trainers.find(t => t.id === id && t.status === 'active');
    return trainer ? hydrateTrainer(trainer) : null;
  }

  /** Admin list uses slimGymRef (id/name/tier only) for embedded gyms to keep payload lean. */
  function adminList() {
    return trainers.all().map(row => {
      const linkedGyms = (row.gymIds || [])
        .map(id => gyms.find(g => g.id === id))
        .filter(Boolean)
        .map(gymService.slimGymRef);
      const pendingGyms = (row.pendingGymIds || [])
        .map(id => gyms.find(g => g.id === id))
        .filter(Boolean)
        .map(gymService.slimGymRef);
      return { ...row, gyms: linkedGyms, pendingGyms };
    }).sort((a, b) => String(a.displayName || '').localeCompare(String(b.displayName || '')));
  }

  /**
   * Lightweight reference list — just enough to render a trainer-select
   * dropdown and resolve gym assignments (id/displayName/email/gymIds).
   * Used by pages (like the gyms table) that only need trainer *names* and
   * gym links, not full profiles (specialties, bio, availability, etc.).
   */
  function adminListRefs() {
    return trainers.all()
      .map(row => ({
        id: row.id,
        displayName: row.displayName || null,
        // Staff see both: the name clients see and the trainer's own name.
        fullName: row.fullName || row.displayName || null,
        nickname: row.nickname || null,
        email: row.email || null,
        gymIds: row.gymIds || [],
      }))
      .sort((a, b) => String(a.displayName || '').localeCompare(String(b.displayName || '')));
  }

  async function adminUpsert({ body, actorId }) {
    if (!body?.id && !body?.displayName) return { error: 'displayName_required', status: 400 };
    const id = body.id || `trn_${randomUUID().slice(0, 8)}`;
    const prior = trainers.find(t => t.id === id);
    const duplicateEmail = body.email && trainers.find(t => t.email === body.email && t.id !== id);
    if (duplicateEmail) return { error: 'email_already_used', status: 409 };
    const row = normalizeTrainerPayload({ ...body, id }, prior || {});
    await trainers.upsertAsync(t => t.id === id, row);
    await auditLog.insertAsync({
      id: randomUUID(), at: new Date().toISOString(),
      actor: actorId, action: prior ? 'trainer_updated' : 'trainer_created',
      target: id, before: prior ?? null, after: row
    });
    return { trainer: row, created: !prior };
  }

  async function adminRemove({ id, actorId }) {
    const prior = trainers.find(t => t.id === id);
    if (!prior) return { error: 'not_found', status: 404 };
    if (await trainerBookings.findAsync(b => b.trainerId === prior.id)) return { error: 'trainer_has_bookings', status: 409 };
    const removed = await trainers.removeAsync(t => t.id === prior.id);
    try { await onTrainerRemoved(prior); } catch (err) { console.warn('[admin-trainer-delete] follow-up failed:', err?.message); }
    await auditLog.insertAsync({
      id: randomUUID(), at: new Date().toISOString(),
      actor: actorId, action: 'trainer_deleted',
      target: prior.id, before: prior, after: null
    });
    return { trainer: removed };
  }

  /** 400 payload when the trainer typed a handle that is not valid. */
  function socialLinksError(body) {
    if (body?.socialLinks === undefined) return null;
    const { invalid } = normalizeSocialLinks(body.socialLinks);
    return invalid.length ? { error: 'invalid_social_handle', status: 400, platforms: invalid } : null;
  }

  /**
   * The trainer's own profile, with the verified badge worked out the same way
   * members see it (from their KYC), not the stored column. Without this the
   * trainer's dashboard said "not verified" after their KYC was approved.
   */
  async function ownView(row) {
    const [shown] = await partnerGate.badgeTrainers([hydrateTrainer(row)]);
    return shown;
  }

  async function register({ userId, user, body }) {
    if (!body.photoUrl) return { error: 'photoUrl_required', status: 400 };
    const socialError = socialLinksError(body);
    if (socialError) return socialError;
    const validGenders = ['male', 'female', 'other'];
    if (!body.gender || !validGenders.includes(body.gender)) {
      return { error: 'gender_required', status: 400, validValues: validGenders };
    }
    if (body.nickname !== undefined && cleanNickname(body.nickname) === false) {
      return { error: 'invalid_nickname', status: 400, min: 2, max: PROFILE_LIMITS.nickname };
    }
    const profile = await claimProfileForUser({ userId, email: user?.email });
    // Gym links need the owner's approval (and a linked trainer trains there
    // free), so a self-registration can only *request* gyms.
    const linked = profile?.gymIds || [];
    // Only gyms that take trainer applications now (never a directory listing, a suspended or a closed gym).
    const asked = parseStringList(body.gymIds, []).filter(id => !linked.includes(id));
    const requested = [];
    for (const id of asked) if ((await gymGate.check(gyms.find(g => g.id === id) || id, GYM_PURPOSES.TRAINER_APPLICATION)).allowed) requested.push(id);
    const pendingGymIds = [...new Set([...(profile?.pendingGymIds || []), ...requested])];
    const own = Object.fromEntries(TRAINER_REGISTER_FIELDS.filter(k => body[k] !== undefined).map(k => [k, body[k]]));
    const row = normalizeTrainerPayload({
      ...own,
      gymIds: linked,
      pendingGymIds,
      id: profile?.id || undefined,
      userId,
      email: user.email,
      displayName: body.displayName || user.displayName,
      photoUrl: body.photoUrl || user.photoUrl,
      // Registering again never lifts a suspension or an admin's deactivation.
      status: profile?.status || 'active',
      // The profile is active at once; verification is the trainer's KYC (3 Oct 2026).
      approvalStatus: 'approved',
    }, profile || {});
    // Photos are shown to every member: data URI or our own storage path only (media-src.mjs). What the
    // profile already had is kept as is; the account's sign-in photo only from an allowed host.
    const badMedia = await checkMediaFields(trainerMedia(row), {
      kept: trainerKeptMedia(profile, { signInPhoto: user?.photoUrl }),
      maxItems: { images: PROFILE_LIMITS.images, imageThumbnails: PROFILE_LIMITS.images },
      capFloor: trainerCapFloor(profile),
      actor: user?.personId || userId,
    });
    if (badMedia) return badMedia;
    await trainers.upsertAsync(t => t.id === row.id, row);
    // Only the gyms newly asked for, not ones already waiting.
    await askedToJoin(requested.filter(id => !(profile?.pendingGymIds || []).includes(id)), row);
    return { trainer: await ownView(row), displayName: body.displayName || user.displayName };
  }

  async function myProfile(userId, { email } = {}) {
    const profile = await claimProfileForUser({ userId, email });
    if (!profile) return { error: 'trainer_profile_not_found', status: 404 };
    return { trainer: await ownView(profile) };
  }

  async function applyToGym({ userId, gymId }) {
    const profile = findProfileByUser(userId);
    if (!profile) return { error: 'trainer_profile_not_found', status: 404 };
    // Only a verified trainer may apply; the gym owner then approves.
    if (!(await partnerGate.isOperational(userId))) return { error: 'verification_required', status: 403 };
    const gym = gyms.find(g => g.id === gymId);
    if (!gym || !(await gymGate.check(gym, GYM_PURPOSES.TRAINER_APPLICATION)).allowed) return { error: 'gym_not_found', status: 404 };
    const gymIds = profile.gymIds || [];
    if (gymIds.includes(gym.id)) return { error: 'already_linked_to_gym', status: 409 };
    const pendingGymIds = profile.pendingGymIds || [];
    if (pendingGymIds.includes(gym.id)) return { error: 'application_already_pending', status: 409 };
    const updated = await trainers.updateAsync(t => t.id === profile.id, { pendingGymIds: [...pendingGymIds, gym.id] });
    await askedToJoin([gym.id], updated ?? profile);
    return { trainer: await ownView(updated) };
  }

  async function cancelGymApplication({ userId, gymId }) {
    const profile = findProfileByUser(userId);
    if (!profile) return { error: 'trainer_profile_not_found', status: 404 };
    const pendingGymIds = profile.pendingGymIds || [];
    if (!pendingGymIds.includes(gymId)) return { error: 'no_pending_request_for_gym', status: 400 };
    const updated = await trainers.updateAsync(t => t.id === profile.id, {
      pendingGymIds: pendingGymIds.filter(id => id !== gymId),
    });
    return { trainer: await ownView(updated) };
  }

  const fail = (error) => ({ error, status: 400 });

  /**
   * Trainer edits their own professional details. Every field is optional
   * (null counts as "not sent"); each one sent is checked before anything is
   * saved, so a bad value is a clear 400 rather than a failed write.
   */
  // personId: the person behind the account (route), so the photo-decode limit counts per person.
  async function updateProfile({ userId, body = {}, personId = null }) {
    const profile = findProfileByUser(userId);
    if (!profile) return { error: 'trainer_profile_not_found', status: 404 };
    const socialError = socialLinksError(body);
    if (socialError) return socialError;
    const sent = (k) => body[k] !== undefined && body[k] !== null;
    const updates = {};

    if (sent('displayName') && !String(body.displayName).trim()) return fail('displayName_required');
    // null or '' removes the nickname, so clients see the trainer's own name again.
    if (body.nickname !== undefined && cleanNickname(body.nickname) === false) {
      return { ...fail('invalid_nickname'), min: 2, max: PROFILE_LIMITS.nickname };
    }
    if (sent('displayName') || sent('fullName') || body.nickname !== undefined) {
      Object.assign(updates, trainerNames(body, profile));
    }
    if (sent('bio')) updates.bio = String(body.bio).trim().slice(0, PROFILE_LIMITS.bio);
    if (sent('phone')) {
      const phone = String(body.phone).trim();
      if (phone && !/^\+?[0-9 ()-]{7,20}$/.test(phone)) return fail('invalid_phone');
      updates.phone = phone || null;
    }
    if (sent('specialties')) {
      updates.specialties = parseStringList(body.specialties, []).slice(0, PROFILE_LIMITS.specialties);
    }
    for (const k of ['hourlyRateTzs', 'experienceYears']) {
      if (!sent(k)) continue;
      const n = Number(body[k]);
      if (!Number.isFinite(n) || n < 0) return fail(k === 'hourlyRateTzs' ? 'invalid_rate' : 'invalid_experience');
      updates[k] = Math.round(n);
    }
    if (sent('sessionRateCurrency')) {
      if (!['TZS', 'USD'].includes(body.sessionRateCurrency)) return fail('invalid_currency');
      updates.sessionRateCurrency = body.sessionRateCurrency;
    }
    if (sent('availability')) {
      if (!Array.isArray(body.availability)) return fail('invalid_availability');
      updates.availability = normalizeAvailability(body.availability);
    }
    // Photos: `images` is the trainer's gallery (first = profile picture).
    if (sent('images')) {
      const images = parseStringList(body.images, []);
      // Over the cap only when it also grows: a gallery stored before the cap can still be edited.
      if (images.length > PROFILE_LIMITS.images && images.length > (profile.images || []).length) return { ...fail('too_many_images'), max: PROFILE_LIMITS.images };
      updates.images = images;
      updates.imageThumbnails = sent('imageThumbnails') ? parseStringList(body.imageThumbnails, []).slice(0, images.length) : [];
    }
    if (sent('photoUrl') && String(body.photoUrl).trim()) updates.photoUrl = String(body.photoUrl).trim();
    else if (updates.images?.length) updates.photoUrl = updates.images[0];
    if (updates.photoUrl && !updates.images && !(profile.images || []).length) {
      updates.images = [updates.photoUrl];
    }
    if (body.socialLinks !== undefined) updates.socialLinks = normalizeSocialLinks(body.socialLinks).links;
    const badMedia = await checkMediaFields(trainerMedia(updates), {
      kept: trainerKeptMedia(profile),
      maxItems: { images: PROFILE_LIMITS.images, imageThumbnails: PROFILE_LIMITS.images },
      capFloor: trainerCapFloor(profile),
      actor: personId || userId,
    });
    if (badMedia) return badMedia;
    updates.updatedAt = new Date().toISOString();
    const updated = await trainers.updateAsync(t => t.id === profile.id, updates);
    return { trainer: await ownView(updated) };
  }

  return {
    normalizeTrainerPayload,
    hydrateTrainer,
    publicTrainer,
    parseStringList,
    findProfileByUser,
    claimProfileForUser,
    list,
    getActive,
    adminList,
    adminListRefs,
    adminUpsert,
    adminRemove,
    register,
    myProfile,
    applyToGym,
    listPublic,
    getPublic,
    cancelGymApplication,
    updateProfile,
  };
}
