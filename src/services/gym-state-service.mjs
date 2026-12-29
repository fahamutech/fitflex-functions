// Gym directory Phase 1B · admin control of a gym's state (behind GYM_DIRECTORY; no public endpoint in Phase 1).
//
//   createDirectoryRecord({ body, actorId })   a new directory record: unclaimed / none / draft, no prices, no
//                                              commission, no payment details, no tier (D-06, no fabricated terms)
//   transition({ gymId, changes, reason, actor })
//                                              change one or more of the four dimensions, the operating status or the
//                                              publication basis, with a reason; refused when the result is not an
//                                              allowed combination. Every change is audited (before/after).
//
// Who: `actor` is the signed-in admin's claims, and the role is judged per gym and per change (directory-access.mjs):
//   a partner gym            `gyms`
//   a directory listing      `directory_manage`; its commercialStatus needs `gyms` (commercial activation is not a directory tool)
//   publishing any gym that is not trading also needs `directory_manage` and the same owner permission as functions/gym-directory.mjs
//
// What this never does:
//   - make a directory record commercial. Activation of a gym that began as a listing is Phase 2+ (claim, KYC,
//     agreement); here commercialStatus may only move between none/onboarding/suspended for such a gym, and 'active'
//     is refused for it unless an owner with an approved KYC case is linked (the commerce gate applies the same rule).
//   - cancel or change any member plan, visit, invoice or payout. Suspending or closing only stops new sales/visits.
import { randomUUID } from 'node:crypto';
import {
  COMMERCIAL, OWNERSHIP, LISTING, OPERATING, ORIGIN, PUBLICATION_BASIS, DIRECTORY_DEFAULTS, invalidCombination, isDirectoryOnly,
} from '../shared/gym-state.mjs';
import { DIRECTORY_MANAGE, mayManageListings, mayManagePartners, needsScope } from '../shared/directory-access.mjs';

const TEXT_FIELDS = { name: 160, location: 240, publicPhone: 40, publicEmail: 160, publicWebsite: 300, neighbourhood: 120, description: 2000, infoSource: 300 };
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const STATE_KEYS = ['ownershipStatus', 'commercialStatus', 'listingVisibility', 'operatingStatus'];

export function createGymStateService({ gyms, auditLog, gymService, ownerKycApproved = async () => false, enabled = () => false, activationProblemsOf = async () => null,
  publicationCheckOf = async () => ({ eligible: false, basis: null, problems: ['owner_permission_missing'] }) }) {
  const audit = (actorId, action, target, before, after) => auditLog.insertAsync({
    id: randomUUID(), at: new Date().toISOString(), actor: actorId ?? 'system', action, target, before, after,
  });

  function clean(body = {}) {
    const out = {};
    for (const [k, max] of Object.entries(TEXT_FIELDS)) {
      if (body[k] == null) continue;
      const v = String(body[k]).trim();
      if (v.length > max) return { error: `${k}_too_long`, status: 400, max };
      if (v) out[k] = v;
    }
    if (body.slug != null) {
      const slug = String(body.slug).trim().toLowerCase();
      if (!SLUG.test(slug) || slug.length > 120) return { error: 'slug_invalid', status: 400 };
      out.slug = slug;
    }
    for (const k of ['regionId', 'cityId', 'districtId']) if (body[k]) out[k] = String(body[k]);
    if (body.infoVerifiedAt) {
      const at = new Date(body.infoVerifiedAt);
      if (Number.isNaN(+at)) return { error: 'infoVerifiedAt_invalid', status: 400 };
      out.infoVerifiedAt = at.toISOString();
    }
    return { fields: out };
  }

  // The admin route is functions/gym-directory.mjs (gym-directory-service create); this one is the plain create specs build on.
  async function createDirectoryRecord({ body, actorId }) {
    if (!enabled()) return { error: 'feature_disabled', status: 404 };
    const c = clean(body);
    if (c.error) return c;
    if (!c.fields.name) return { error: 'name_required', status: 400 };
    if (!c.fields.infoSource) return { error: 'infoSource_required', status: 400 };
    const now = new Date().toISOString();
    const row = {
      ...c.fields,
      ...DIRECTORY_DEFAULTS,
      status: 'listed',
      location: c.fields.location ?? '',
      // No tier, prices, commission or payment details: nothing a pass tier or settlement could pick up by default.
      tier: null, commissionRate: null, perVisitRate: null, ratePerDay: null, ratePerWeek: null, ratePerMonth: null,
      venueType: 'physical', accessMode: 'paid_visit', homepageVisible: false, homepagePriority: 0, verified: false,
      images: [], thumbnails: [], amenities: [], equipment: [], classes: [],
      createdBy: actorId ?? null, createdAt: now, updatedAt: now,
    };
    const saved = await gymService.insertNewGym(row);
    if (saved.error) return saved;
    await audit(actorId, 'gym_directory_record_created', saved.gym.id, null, { ...c.fields, ...DIRECTORY_DEFAULTS });
    return { gym: saved.gym };
  }

  /** The permission these changes need that the person does not have, or null. */
  function roleProblem(prior, changes, actor) {
    const asked = Object.keys(changes).filter(k => changes[k] !== undefined);
    const listing = isDirectoryOnly(prior);
    const directory = asked.some(k => (listing ? k !== 'commercialStatus' : k === 'listingVisibility' && changes[k] === LISTING.PUBLISHED && prior.commercialStatus !== COMMERCIAL.ACTIVE));
    if (directory && !mayManageListings(actor)) return needsScope(DIRECTORY_MANAGE);
    if ((!listing || asked.includes('commercialStatus')) && !mayManagePartners(actor)) return needsScope('gyms');
    return null;
  }

  async function transition({ gymId, changes = {}, reason, actor }) {
    const actorId = actor?.sub;
    if (!enabled()) return { error: 'feature_disabled', status: 404 };
    if (!reason || !String(reason).trim()) return { error: 'reason_required', status: 400 };
    const prior = await gyms.findByIdAsync(gymId);
    if (!prior) return { error: 'gym_not_found', status: 404 };
    const notAllowed = roleProblem(prior, changes, actor);
    if (notAllowed) return notAllowed;
    if (isDirectoryOnly(prior)) {
      if (prior.mergedIntoGymId) return { error: 'listing_merged', status: 409, mergedIntoGymId: prior.mergedIntoGymId };
      if (prior.archivedAt) return { error: 'listing_archived', status: 409 };
    }
    const patch = {};
    for (const k of STATE_KEYS) if (changes[k] !== undefined && changes[k] !== prior[k]) patch[k] = changes[k];
    if (changes.publicationBasis !== undefined) {
      if (!Object.values(PUBLICATION_BASIS).includes(changes.publicationBasis)) return { error: 'publication_basis_invalid', status: 400 };
      Object.assign(patch, {
        publicationBasis: changes.publicationBasis, publicationBasisNote: changes.publicationBasisNote ? String(changes.publicationBasisNote).slice(0, 500) : null,
        publicationBasisRecordedAt: new Date().toISOString(), publicationBasisRecordedBy: actorId ?? null,
      });
    }
    if (changes.ownerReviewRequired !== undefined) patch.ownerReviewRequired = Boolean(changes.ownerReviewRequired);
    if (!Object.keys(patch).length) return { error: 'nothing_to_change', status: 400 };
    // Ownership is the claims process's (Phase 2) and the owner links' (sync hook): an admin may only mark a dispute
    // or clear one back to what the links say. Never 'claimed' by hand.
    if (patch.ownershipStatus && ![OWNERSHIP.DISPUTED, OWNERSHIP.UNCLAIMED].includes(patch.ownershipStatus)) {
      return { error: 'ownership_set_by_claims_only', status: 409 };
    }
    // A claim never grants eligibility: a gym that began as a listing becomes active only with an approved owner.
    if (patch.commercialStatus === COMMERCIAL.ACTIVE && prior.listingOrigin === ORIGIN.DIRECTORY && !(await ownerKycApproved(prior))) {
      return { error: 'activation_needs_approved_owner', status: 409 };
    }
    // Phase 5 (GYM_ACTIVATION): the whole checklist, not only KYC. null: this gym is not one of those, or the switch is off.
    if (patch.commercialStatus === COMMERCIAL.ACTIVE) {
      const missing = await activationProblemsOf(prior);
      if (missing?.length) return { error: 'not_ready', status: 409, missing };
    }
    if (patch.commercialStatus === COMMERCIAL.NONE && prior.commercialStatus !== COMMERCIAL.NONE) {
      return { error: 'partner_cannot_become_listing', status: 409 };
    }
    if (patch.commercialStatus === COMMERCIAL.ONBOARDING && prior.ownershipStatus === OWNERSHIP.UNCLAIMED) {
      return { error: 'onboarding_needs_owner', status: 409 };
    }
    // A permanently closed gym is not published; closing unpublishes it.
    if (patch.operatingStatus === OPERATING.PERMANENTLY_CLOSED && (patch.listingVisibility ?? prior.listingVisibility) === LISTING.PUBLISHED) {
      patch.listingVisibility = LISTING.UNLISTED;
    }
    const next = { ...prior, ...patch };
    const bad = invalidCombination(next);
    if (bad) return { error: 'gym_state_invalid', status: 409, reason: bad };
    // A gym that is not trading is shown only with its owner's recorded permission, or on another basis the policy accepts
    // (directoryPublicationBases): the same check as the directory's own publish. Trading partners are not asked.
    if (patch.listingVisibility === LISTING.PUBLISHED && next.commercialStatus !== COMMERCIAL.ACTIVE) {
      const check = await publicationCheckOf(prior, changes.publicationBasis ?? null);
      if (!check.eligible) return { error: 'not_eligible_to_publish', status: 409, problems: check.problems };
      if (!check.note && !patch.publicationBasisNote) return { error: 'publication_basis_note_required', status: 400 };
      Object.assign(patch, { publicationBasis: check.basis, publicationBasisNote: check.note ?? patch.publicationBasisNote, publicationBasisRecordedAt: new Date().toISOString(), publicationBasisRecordedBy: actorId ?? null });
    }
    if (patch.commercialStatus || patch.operatingStatus) patch.commercialStatusReason = String(reason).trim().slice(0, 300);
    let updated;
    try {
      updated = await gyms.updateAsync(g => g.id === gymId, patch);
    } catch (err) {
      if (['P0001', '23514'].includes(err?.code)) return { error: 'gym_state_conflict', status: 409 };
      throw err;
    }
    const pick = (g) => Object.fromEntries([...STATE_KEYS, 'status', 'publicationBasis', 'ownerReviewRequired'].map(k => [k, g?.[k] ?? null]));
    await audit(actorId, 'gym_state_changed', gymId, pick(prior), { ...pick(updated), reason: String(reason).trim() });
    return { gym: updated };
  }

  return { createDirectoryRecord, transition };
}
