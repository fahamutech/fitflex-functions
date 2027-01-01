// Gym service — catalogue CRUD + payload normalization/slimming.
// `slimGym` strips heavy fields (images/thumbnails/operatingHours) down to a
// single thumbnail for embedding inside OTHER resources (trainers, owners).
// `slimGymRef` goes further — no thumbnail at all — for list-level embeds
// where even one image per row is enough to balloon payload size; callers
// needing the image fetch the gym directly via getGym.
import { COMMERCIAL, OWNERSHIP, LISTING, OPERATING, ORIGIN, PUBLICATION_BASIS, statusToCommercial, invalidCombination, isDirectoryOnly, countsAsPartner } from '../shared/gym-state.mjs';
import { DIRECTORY_MANAGE, mayManageListings, mayManagePartners, needsScope } from '../shared/directory-access.mjs';
import { randomUUID } from 'node:crypto';
import { normalizeTrainerPassConfig, TRAINER_PASS_PERIODS } from '../shared/trainer-access.mjs';
import { passAllGymsOn } from '../shared/feature-flags.mjs';
import { passLevelOf } from '../shared/pass-visits.mjs';
import { sellsOwnPassesOnly } from '../shared/gym-standard-plans.mjs';

/**
 * What anyone may see of a gym (GET /gyms, GET /gyms/:id and gym discovery are
 * open to the world). A list of what is shown, so a new column stays private
 * until it is added here. The commission rate, payout details, TIN and listing
 * controls are never in it: owners read those from /owner/gyms and admins from
 * /admin/gyms.
 */
const PUBLIC_GYM_FIELDS = Object.freeze([
  'id', 'name', 'tier', 'location', 'venueType', 'accessMode', 'status', 'coordinates', 'regionId', 'cityId',
  'perVisitRate', 'ratePerDay', 'ratePerWeek', 'ratePerMonth',
  'images', 'thumbnails', 'thumbnail', 'operatingHours', 'amenities', 'equipment', 'classes', 'trainerPass',
  'verified', 'profileComplete', 'rating', 'reviewCount', 'createdAt', 'updatedAt',
]);

export function publicGym(gym) {
  if (!gym) return gym;
  const out = {};
  for (const k of PUBLIC_GYM_FIELDS) if (gym[k] !== undefined) out[k] = gym[k];
  // PASS_ALL_GYMS: the level a FitFlex Pass visit here counts as, so the app can say how many times a pass opens this gym.
  const passLevel = passAllGymsOn() ? passLevelOf(gym) : null;
  if (passLevel) out.passLevel = passLevel;
  // Only its own passes are for sale: the standard prices read 0, so an app that knows nothing of this offers none of them.
  if (sellsOwnPassesOnly(gym)) Object.assign(out, { ownPassesOnly: true, ratePerDay: 0, ratePerWeek: 0, ratePerMonth: 0 });
  return out;
}

/**
 * A new gym's id (gym directory Phase 1A, R-01): 128 random bits, so ids made by imports, admins and owner sign-ups
 * never meet. Ids already stored (`gym_` + 6 or 8 hex characters) are kept as they are.
 */
/** A refusal by the Gym state trigger or its CHECK constraints (an inconsistent state, a forbidden transition). */
const isStateRefusal = err => ['P0001', '23514'].includes(err?.code);

/**
 * The explicit starting state of a partner gym created by an existing flow (owner sign-up, owner "add gym", admin
 * form). Never a blanket default: the status the flow chose decides the commercial state, and the owner link decides
 * ownership. Never used for directory records (see DIRECTORY_DEFAULTS).
 */
export function initialPartnerState({ status, origin, owned }) {
  const commercialStatus = statusToCommercial(status) ?? COMMERCIAL.SUSPENDED;
  return {
    commercialStatus,
    ownershipStatus: owned ? OWNERSHIP.CLAIMED : OWNERSHIP.UNCLAIMED,
    listingVisibility: commercialStatus === COMMERCIAL.ACTIVE ? LISTING.PUBLISHED : LISTING.DRAFT,
    operatingStatus: OPERATING.OPEN,
    listingOrigin: origin,
    publicationBasis: PUBLICATION_BASIS.PARTNER_AGREEMENT,
    ownerReviewRequired: commercialStatus === COMMERCIAL.ACTIVE && !owned,
  };
}

export const newGymId = () => `gym_${randomUUID().replace(/-/g, '')}`;
/** How many fresh ids a create tries when the one it drew is already taken (only possible with a stand-in generator). */
const CREATE_ATTEMPTS = 5;
/** Postgres: a row with that primary key exists already. */
const isTakenId = err => err?.code === '23505';

// onGymRemoved(gymId): follow-ups once a gym is gone (partner media purge, security review of functions#277 M2).
// gymReferences(gymId) → [table names that mention the gym] (database in production; specs may stand in).
export function createGymService({ gyms, users, checkins, auditLog, onGymRemoved = async () => {}, gymReferences = null, makeGymId = newGymId }) {
  function normalizeGymPayload(body = {}, prior) {
    prior = prior || {};
    const images = Array.isArray(body.images)
      ? body.images
      : String(body.images || prior.images?.join('\n') || '')
        .split(/\n|,/)
        .map(url => url.trim())
        .filter(Boolean);
    const thumbnails = Array.isArray(body.thumbnails) ? body.thumbnails : (prior.thumbnails || []);
    const lat = body.coordinates?.lat ?? body.lat ?? prior.coordinates?.lat ?? null;
    const lng = body.coordinates?.lng ?? body.lng ?? prior.coordinates?.lng ?? null;
    const venueType = body.venueType ?? prior.venueType ?? 'physical';
    const accessMode = body.accessMode ?? prior.accessMode ?? 'paid_visit';
    const isOnlineFree = venueType === 'online' || accessMode === 'free_online';
    const amenities = Array.isArray(body.amenities) ? body.amenities : (prior.amenities || []);
    const equipment = Array.isArray(body.equipment) ? body.equipment : (prior.equipment || []);
    // B11: gym classes (Yoga, Aerobics, ...) with schedule/price/location.
    const classes = (Array.isArray(body.classes) ? body.classes : (prior.classes || []))
      .filter(c => c && String(c.name || '').trim())
      .map(c => ({
        id: c.id || `cls_${randomUUID().slice(0, 8)}`,
        name: String(c.name).trim(),
        schedule: c.schedule || null,
        price: c.price == null ? null : Number(c.price),
        location: c.location || null,
      }));
    // B12: trainer pass — what external trainers pay to train clients here.
    // The owner sells any of daily/weekly/monthly; feeTzs/period mirror the
    // first option so older app builds still render the single-fee form.
    const tpConfig = normalizeTrainerPassConfig(body.trainerPass ?? prior.trainerPass);
    const [firstPass] = TRAINER_PASS_PERIODS.filter(p => tpConfig.options[p]);
    const trainerPass = {
      ...tpConfig,
      feeTzs: firstPass ? tpConfig.options[firstPass] : 0,
      period: firstPass || 'monthly',
    };
    // The stored flag: set by an admin, or kept from before. What members see
    // is worked out from the owner's KYC (see partner-gate.mjs, D4).
    const explicitVerified = typeof body.verified === 'boolean'
      ? body.verified
      : (typeof prior.verified === 'boolean' ? prior.verified : null);
    return {
      id: body.id || prior.id || makeGymId(),
      status: body.status || prior.status || 'active',
      homepageVisible: typeof body.homepageVisible === 'boolean'
        ? body.homepageVisible
        : (prior.homepageVisible ?? true),
      homepagePriority: Number(body.homepagePriority ?? prior.homepagePriority ?? 0),
      commissionRate: Number(body.commissionRate ?? prior.commissionRate ?? 17),
      name: body.name ?? prior.name ?? 'Unnamed Gym',
      tier: isOnlineFree ? 'online' : (body.tier ?? prior.tier ?? 'standard'),
      location: body.location ?? prior.location ?? '',
      perVisitRate: isOnlineFree ? 0 : Number(body.perVisitRate ?? prior.perVisitRate ?? 0),
      accessMode: isOnlineFree ? 'free_online' : accessMode,
      venueType,
      coordinates: {
        lat: lat === null || lat === '' ? null : Number(lat),
        lng: lng === null || lng === '' ? null : Number(lng)
      },
      ratePerDay: Number(body.ratePerDay ?? prior.ratePerDay ?? body.perVisitRate ?? prior.perVisitRate ?? 0),
      ratePerWeek: Number(body.ratePerWeek ?? prior.ratePerWeek ?? 0),
      ratePerMonth: Number(body.ratePerMonth ?? prior.ratePerMonth ?? 0),
      // The gym sells only the passes it designed itself (docs/custom-gym-passes-api.md, "Rate card").
      ownPassesOnly: typeof body.ownPassesOnly === 'boolean' ? body.ownPassesOnly : (prior.ownPassesOnly ?? false),
      images,
      thumbnails,
      operatingHours: body.operatingHours ?? prior.operatingHours ?? null,
      amenities,
      equipment,
      classes,
      trainerPass,
      // D4: "Verified" means KYC-approved (worked out when gyms are shown to
      // members). A complete profile no longer switches it on by itself; it's
      // shown separately as profileComplete. Existing gyms keep their flag.
      verified: explicitVerified ?? false,
      paymentBank: body.paymentBank ?? prior.paymentBank ?? null,
      paymentNumber: body.paymentNumber ?? prior.paymentNumber ?? null,
      paymentNotes: body.paymentNotes ?? prior.paymentNotes ?? null,
      tinNumber: body.tinNumber ?? prior.tinNumber ?? null,
    };
  }

  /**
   * Embeddable gym summary with a single thumbnail (no full image/thumbnail
   * arrays or hours). Only ever uses a real pre-generated thumbnail — NEVER
   * falls back to a raw `images[0]` entry, since gym images are stored as
   * full-size base64 data URIs (avg ~9KB, up to ~900KB each) and embedding
   * one per row is exactly the kind of payload bloat this helper exists to
   * prevent. Callers needing the actual photo fetch the gym directly via
   * GET /gyms/:id.
   */
  function slimGym(g) {
    if (!g) return g;
    const { images, thumbnails, operatingHours, trainerPass, ...rest } = publicGym(g);
    return { ...rest, thumbnail: (thumbnails && thumbnails[0]) || null };
  }

  /**
   * Table-level gym summary — only the fields the admin table columns and
   * filters actually use. Strips amenities, equipment, payment details,
   * coordinates, and other heavy fields that are only needed in detail/edit
   * (fetched lazily via GET /gyms/:id).
   */
  function slimGymForTable(g) {
    if (!g) return g;
    return {
      id: g.id,
      name: g.name,
      tier: g.tier,
      verified: g.verified ?? false,
      location: g.location,
      venueType: g.venueType,
      accessMode: g.accessMode,
      perVisitRate: g.perVisitRate,
      ratePerDay: g.ratePerDay,
      ratePerWeek: g.ratePerWeek,
      ratePerMonth: g.ratePerMonth,
      commissionRate: g.commissionRate,
      status: g.status,
      homepageVisible: g.homepageVisible ?? true,
      homepagePriority: Number(g.homepagePriority || 0),
      thumbnail: (g.thumbnails && g.thumbnails[0]) || null,
      createdAt: g.createdAt,
      updatedAt: g.updatedAt,
    };
  }

  /** Leanest possible gym reference for list-level embeds (owners list, member rows, etc.) — no image at all. */
  function slimGymRef(g) {
    if (!g) return g;
    return { id: g.id, name: g.name, tier: g.tier, verified: g.verified ?? false };
  }

  function findById(id) {
    return gyms.find(g => g.id === id) || null;
  }

  /** The gym as the database has it now (never a stale in-memory copy), or null. */
  async function loadById(id) {
    if (!id) return null;
    return (await gyms.findByIdAsync(String(id))) || null;
  }

  /**
   * Is this gym on the public gym list (GET /gyms, discovery) — the rule older app builds rely on? Placement
   * (homepageVisible) is not part of it: a partner kept off the home list still opens by id.
   */
  function isPubliclyListed(g) {
    return Boolean(g) && g.status === 'active';
  }

  // Full rows (ranking and the listing controls need them): anything sent to a
  // caller on an open route goes through `publicGym` first.
  function listActive() {
    return gyms
      .filter(g => g.status === 'active' && g.homepageVisible !== false)
      .sort((a, b) => Number(b.homepagePriority || 0) - Number(a.homepagePriority || 0));
  }

  async function listActiveAsync() {
    const rows = await gyms.filterAsync(g => g.status === 'active' && g.homepageVisible !== false);
    return rows.sort((a, b) => Number(b.homepagePriority || 0) - Number(a.homepagePriority || 0));
  }

  /**
   * Admin gym table. Default response is slimmed (single `thumbnail`, no
   * `images`/`thumbnails` arrays or `operatingHours`) — this was previously
   * the single biggest payload on the admin portal (~2.9MB for ~300 gyms,
   * since `images` holds full base64 photos). Pass `?full=true` to fetch
   * everything (used by the edit form); GET /gyms/:id also returns the full
   * gym for the read-only detail view.
   *
   * Directory records (never commercial) are left out unless `directory: 'include'` is asked for: the admin portal
   * that is live does not know the status 'listed' and would show one as an Active partner at TSh 0, and would offer
   * it in the owner and trainer pickers (gym directory Phase 1 closure, finding C-D1).
   */
  function listAdmin({ full, directory } = {}) {
    const rows = directory === 'include' ? gyms.all() : gyms.all().filter(countsAsPartner);
    return full === 'true' ? rows : rows.map(slimGymForTable);
  }

  /**
   * Save a NEW gym row: insert only, never over an existing one (R-01). With no id, a fresh one is drawn, and drawn
   * again if the database says it is taken. A caller-chosen id that is taken is refused (409 gym_id_taken), never
   * merged into the gym that has it. → { gym } | { error, status }.
   */
  async function insertNewGym(row, { idChosen = false } = {}) {
    const chosen = Boolean(idChosen && row.id);
    // A combination the database would refuse is refused here first, with its reason.
    if (row.commercialStatus) {
      const bad = invalidCombination(row);
      if (bad) return { error: 'gym_state_invalid', status: 409, reason: bad };
    }
    for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
      const candidate = { ...row, id: chosen ? row.id : makeGymId() };
      if (!chosen && await gyms.findByIdAsync(candidate.id)) continue;
      try {
        // The saved row as the database completed it (its state columns and legacy status).
        return { gym: (await gyms.insertAsync(candidate)) || candidate };
      } catch (err) {
        if (isStateRefusal(err)) return { error: 'gym_state_conflict', status: 409 };
        if (!isTakenId(err)) throw err;
        if (chosen) return { error: 'gym_id_taken', status: 409 };
      }
    }
    return { error: 'gym_id_unavailable', status: 503 };
  }

  async function upsert({ body, actorId }) {
    if (!body?.name || !body?.tier) return { error: 'name_and_tier_required', status: 400 };
    // An id names the gym to edit. Without one this is a new gym, saved insert-only under a fresh id (R-01).
    const prior = body.id ? await gyms.findByIdAsync(body.id) : null;
    let row;
    if (prior) {
      // A directory listing is not edited through the partner form: that would give it placeholder prices,
      // commission and an 'active' status. Phase 2 brings its own tools.
      if (isDirectoryOnly(prior)) return { error: 'directory_listing_not_editable_here', status: 409 };
      row = normalizeGymPayload({ ...body, id: prior.id }, prior);
      try {
        await gyms.upsertAsync(g => g.id === prior.id, row);
      } catch (err) {
        // The database refuses a legacy status that contradicts the gym's state (e.g. reactivating a closed gym).
        if (isStateRefusal(err)) return { error: 'gym_state_conflict', status: 409 };
        throw err;
      }
      row = (await gyms.findByIdAsync(prior.id)) || row;
    } else {
      // An admin-created gym is a partner gym, as before (status from the form, 'active' by default), saved with its
      // state spelled out: no owner yet, so the database flags it for owner review (R-03, Q-09).
      const draft = normalizeGymPayload({ ...body, id: body.id || undefined }, null);
      const created = await insertNewGym({ ...draft, ...initialPartnerState({ status: draft.status, origin: ORIGIN.ADMIN_PARTNER, owned: false }) }, { idChosen: Boolean(body.id) });
      if (created.error) return created;
      row = created.gym;
    }
    await auditLog.insertAsync({
      id: randomUUID(), at: new Date().toISOString(),
      actor: actorId, action: prior ? 'gym_updated' : 'gym_created',
      target: row.id, before: prior ?? null, after: row
    });
    return { gym: row };
  }

  /**
   * Admin hard delete — only for a gym nothing refers to (created by mistake). A gym with any history (visits,
   * invoices, payouts, trainers, bookings, plans, reviews, owners, messages …) is refused with the tables that hold
   * it; it is closed, unpublished or archived instead, which keeps every record (R-03).
   */
  async function remove({ id, actor, actorId = actor?.sub }) {
    const prior = findById(id) || await gyms.findByIdAsync(id);
    if (!prior) return { error: 'not_found', status: 404 };
    // A directory listing is the directory supervisor's (who would rather archive it); a partner gym needs `gyms`.
    if (isDirectoryOnly(prior) ? !mayManageListings(actor) : !mayManagePartners(actor)) return needsScope(isDirectoryOnly(prior) ? DIRECTORY_MANAGE : 'gyms');
    const assignedOperator = await users.findAsync(u => ['gym_operator', 'gym_staff'].includes(u.userType)
      && (u.gymId === prior.id || (u.gymIds || []).includes(prior.id)));
    const hasCheckins = await checkins.findAsync(c => c.gymId === prior.id);
    if (assignedOperator || hasCheckins) return { error: 'gym_has_activity_or_operator', status: 409 };
    const referencedBy = gymReferences ? await gymReferences(prior.id) : [];
    if (referencedBy.length) return { error: 'gym_has_activity_or_operator', status: 409, referencedBy };
    const removed = await gyms.removeAsync(g => g.id === prior.id);
    try { await onGymRemoved(prior.id); } catch (err) { console.warn('[gym-delete] follow-up failed:', err?.message); }
    await auditLog.insertAsync({
      id: randomUUID(), at: new Date().toISOString(),
      actor: actorId, action: 'gym_deleted',
      target: prior.id, before: prior, after: null
    });
    return { gym: removed };
  }

  return { normalizeGymPayload, slimGym, slimGymRef, publicGym, findById, listActive, listActiveAsync, listAdmin, upsert, insertNewGym, remove, isPubliclyListed, loadById };
}
