// Gym state — the four independent dimensions of a gym (gym directory Phase 1B, decision D-02).
//
//   ownershipStatus    who runs it on FitFlex:       unclaimed | claim_pending | claimed | disputed
//   commercialStatus   may FitFlex sell / admit:     none | onboarding | active | suspended
//   listingVisibility  may it be shown in a list:    draft | published | unlisted
//   operatingStatus    is the business open:         open | temporarily_closed | permanently_closed
//
// Source of truth: the four dimensions. The legacy Gym.status column is kept for older code and app builds and is
// DERIVED from them (deriveLegacyStatus below; the database trigger in
// db/migrations/20270226090000-gym-directory-foundation.cjs does the same and refuses inconsistent rows):
//
//   commercial none            → 'listed'                (never 'active': older code never sees it)
//   commercial onboarding      → 'pending_verification'
//   commercial active + open   → 'active'
//   commercial active + closed → 'inactive'              (temporarily or permanently closed: no new sales or visits)
//   commercial suspended       → 'suspended' (or 'inactive' when an older writer set that)
//
// Older writers that only set Gym.status are mapped the other way by the trigger (statusToCommercial) — except
// that nothing written to status alone can make a never-commercial gym (a directory listing) commercial.

export const OWNERSHIP = Object.freeze({ UNCLAIMED: 'unclaimed', CLAIM_PENDING: 'claim_pending', CLAIMED: 'claimed', DISPUTED: 'disputed' });
export const COMMERCIAL = Object.freeze({ NONE: 'none', ONBOARDING: 'onboarding', ACTIVE: 'active', SUSPENDED: 'suspended' });
export const LISTING = Object.freeze({ DRAFT: 'draft', PUBLISHED: 'published', UNLISTED: 'unlisted' });
export const OPERATING = Object.freeze({ OPEN: 'open', TEMPORARILY_CLOSED: 'temporarily_closed', PERMANENTLY_CLOSED: 'permanently_closed' });
/** Where a gym record came from. Legacy = existed before Phase 1 (or written by an older path without saying). */
export const ORIGIN = Object.freeze({ LEGACY: 'legacy', PARTNER_SIGNUP: 'partner_signup', ADMIN_PARTNER: 'admin_partner', DIRECTORY: 'directory' });
/** The basis on which FitFlex may show a gym it has not signed (recorded, never assumed). */
export const PUBLICATION_BASIS = Object.freeze({
  NONE: 'none', PARTNER_AGREEMENT: 'partner_agreement', OWNER_CONSENT: 'owner_consent', PUBLIC_SOURCE: 'public_source', ADMIN_DECISION: 'admin_decision',
});
export const LEGACY_STATUSES = Object.freeze(['listed', 'pending_verification', 'active', 'inactive', 'suspended']);

export const STATE_FIELDS = Object.freeze(['ownershipStatus', 'commercialStatus', 'listingVisibility', 'operatingStatus']);
/** The directory columns added in Phase 1B (private: never in public serializers until Phase 2 says otherwise). */
export const DIRECTORY_FIELDS = Object.freeze([
  ...STATE_FIELDS, 'listingOrigin', 'publicPhone', 'publicEmail', 'publicWebsite', 'districtId', 'neighbourhood', 'description', 'slug',
  'infoSource', 'infoVerifiedAt', 'createdBy', 'mergedIntoGymId', 'publicationBasis', 'publicationBasisNote', 'publicationBasisRecordedAt',
  'publicationBasisRecordedBy', 'commercialStatusReason', 'stateChangedAt', 'ownerReviewRequired',
  'socialLinks', 'internalNotes', 'infoVerifiedBy', 'archivedAt', 'archivedBy', 'archiveReason', 'adminRegionId', 'adminDistrictId', 'adminWardId', 'mergedAt',
]);

/** A gym as its own owner or staff are sent it: FitFlex's internal directory and review fields left out. */
export function withoutDirectoryFields(gym) {
  if (!gym || typeof gym !== 'object') return gym;
  const out = { ...gym };
  for (const k of DIRECTORY_FIELDS) delete out[k];
  return out;
}

/** A new directory record (D-06): unclaimed, never commercial, not shown, no publication basis yet. */
export const DIRECTORY_DEFAULTS = Object.freeze({
  ownershipStatus: OWNERSHIP.UNCLAIMED, commercialStatus: COMMERCIAL.NONE, listingVisibility: LISTING.DRAFT,
  operatingStatus: OPERATING.OPEN, listingOrigin: ORIGIN.DIRECTORY, publicationBasis: PUBLICATION_BASIS.NONE, ownerReviewRequired: false,
});

/** The legacy Gym.status the four dimensions imply (see the table at the top). */
export function deriveLegacyStatus({ commercialStatus, operatingStatus, status } = {}) {
  switch (commercialStatus) {
    case COMMERCIAL.NONE: return 'listed';
    case COMMERCIAL.ONBOARDING: return 'pending_verification';
    case COMMERCIAL.ACTIVE: return operatingStatus && operatingStatus !== OPERATING.OPEN ? 'inactive' : 'active';
    case COMMERCIAL.SUSPENDED: return status === 'inactive' ? 'inactive' : 'suspended';
    default: return status ?? null;
  }
}

/** What an older writer meant by a legacy status alone. */
export function statusToCommercial(status) {
  return ({ active: COMMERCIAL.ACTIVE, pending_verification: COMMERCIAL.ONBOARDING, inactive: COMMERCIAL.SUSPENDED, suspended: COMMERCIAL.SUSPENDED, listed: COMMERCIAL.NONE })[status] ?? null;
}

/**
 * Why a combination of states is not allowed, or null when it is. The same rules as the database CHECKs, so the
 * service can refuse with a clear code before the database would.
 */
export function invalidCombination(s) {
  const c = s.commercialStatus; const o = s.ownershipStatus; const op = s.operatingStatus; const l = s.listingVisibility;
  if (!Object.values(COMMERCIAL).includes(c)) return 'commercial_status_invalid';
  if (!Object.values(OWNERSHIP).includes(o)) return 'ownership_status_invalid';
  if (!Object.values(LISTING).includes(l)) return 'listing_visibility_invalid';
  if (!Object.values(OPERATING).includes(op)) return 'operating_status_invalid';
  // A gym that is (or was) trading has an owner, or is flagged for an admin to sort out (R-03).
  if (c === COMMERCIAL.ACTIVE && o === OWNERSHIP.UNCLAIMED && !s.ownerReviewRequired) return 'active_gym_needs_owner_or_review';
  // A permanently closed gym is never shown as a place to go.
  if (op === OPERATING.PERMANENTLY_CLOSED && l === LISTING.PUBLISHED) return 'closed_gym_cannot_be_published';
  // A merged record points at the surviving gym and does nothing on its own.
  if (s.mergedIntoGymId && (c === COMMERCIAL.ACTIVE || c === COMMERCIAL.ONBOARDING)) return 'merged_gym_cannot_trade';
  if (s.mergedIntoGymId && s.mergedIntoGymId === s.id) return 'gym_cannot_merge_into_itself';
  // A gym that sells needs its prices; a directory listing never gets placeholder ones (no fabricated terms).
  if (c !== COMMERCIAL.NONE && ['tier', 'commissionRate', 'perVisitRate', 'ratePerDay', 'ratePerWeek', 'ratePerMonth'].some(k => s[k] === null)) {
    return 'commercial_gym_needs_terms';
  }
  return null;
}

/** A directory-only gym: never signed, so nothing may be sold or admitted there (D-03, D-04). */
export const isDirectoryOnly = g => Boolean(g) && g.commercialStatus === COMMERCIAL.NONE;
/** Counts as a FitFlex partner in partner, financial and corporate figures (Q-18): has ever been commercial. */
export const countsAsPartner = g => Boolean(g) && (g.commercialStatus ? g.commercialStatus !== COMMERCIAL.NONE : g.status !== 'listed');
/**
 * Fills in the state of a row an older path wrote with status only, as the database trigger does on insert, so a
 * caller holding the row sees what was saved. Explicit dimensions win.
 */
export function withLegacyDefaults(row) {
  if (!row || row.commercialStatus) return row;
  const commercialStatus = statusToCommercial(row.status ?? 'listed') ?? COMMERCIAL.NONE;
  return {
    ...row,
    commercialStatus,
    ownershipStatus: row.ownershipStatus ?? OWNERSHIP.UNCLAIMED,
    operatingStatus: row.operatingStatus ?? OPERATING.OPEN,
    listingVisibility: row.listingVisibility ?? (commercialStatus === COMMERCIAL.ACTIVE ? LISTING.PUBLISHED : commercialStatus === COMMERCIAL.SUSPENDED ? LISTING.UNLISTED : LISTING.DRAFT),
    listingOrigin: row.listingOrigin ?? (commercialStatus === COMMERCIAL.NONE ? ORIGIN.DIRECTORY : ORIGIN.LEGACY),
    ownerReviewRequired: row.ownerReviewRequired ?? (commercialStatus === COMMERCIAL.ACTIVE && !(row.ownershipStatus && row.ownershipStatus !== OWNERSHIP.UNCLAIMED)),
    status: row.status ?? 'listed',
  };
}
