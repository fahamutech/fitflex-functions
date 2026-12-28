// Gym directory Phase 3 — what the public is sent about a gym that is listed but is not a FitFlex partner
// (docs/public-gym-directory.md). One shape for the member app and the website.
//
// Field by field on purpose: a new column on "Gym" or "GymListingPhoto" never goes out by itself. Left out, and tested:
// internal notes, where the details came from, who added or checked them, the owner's answers and who gave them, who
// allowed each photo, prices, tier, payout details and every state field.

/** The only keys a public listing has. The spec compares a real answer with this list. */
export const PUBLIC_LISTING_FIELDS = Object.freeze([
  'id', 'kind', 'name', 'description', 'area', 'address', 'coordinates', 'phone', 'email', 'website', 'socialLinks',
  'operatingHours', 'amenities', 'temporarilyClosed', 'photos',
]);
export const PUBLIC_PHOTO_FIELDS = Object.freeze(['id', 'description', 'width', 'height', 'small', 'large']);
export const PUBLIC_DIRECTORY_BASE = '/directory/gyms';

const text = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
const isPlace = c => Number.isFinite(c?.lat) && Number.isFinite(c?.lng);

/** `small` and `large` are paths on this backend, not full addresses: each client puts its own API base in front. */
export function publicPhoto(gymId, p) {
  const at = `${PUBLIC_DIRECTORY_BASE}/${encodeURIComponent(gymId)}/photos/${encodeURIComponent(p.id)}`;
  return { id: p.id, description: text(p.description), width: p.width, height: p.height, small: `${at}?size=small`, large: `${at}?size=large` };
}

/** `area`: { region, district, ward, neighbourhood } as names. `photos`: the ones still allowed, in order. */
export function publicListing(gym, { area = {}, photos = [] } = {}) {
  return {
    id: gym.id,
    kind: 'listing',
    name: gym.name,
    description: text(gym.description),
    area: { region: area.region ?? null, district: area.district ?? null, ward: area.ward ?? null, neighbourhood: text(area.neighbourhood) },
    address: text(gym.location),
    coordinates: isPlace(gym.coordinates) ? { lat: gym.coordinates.lat, lng: gym.coordinates.lng } : null,
    phone: text(gym.publicPhone),
    email: text(gym.publicEmail),
    website: text(gym.publicWebsite),
    socialLinks: gym.socialLinks && typeof gym.socialLinks === 'object' ? { ...gym.socialLinks } : {},
    operatingHours: gym.operatingHours ?? null,
    amenities: Array.isArray(gym.amenities) ? [...gym.amenities] : [],
    temporarilyClosed: gym.operatingStatus === 'temporarily_closed',
    photos: photos.map(p => publicPhoto(gym.id, p)),
  };
}
