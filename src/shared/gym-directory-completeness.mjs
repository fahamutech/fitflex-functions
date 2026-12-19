// Gym directory · how complete a listing's profile is (owner approval 2026-12-15, Scope A2;
// docs/gym-directory/30-reporting-and-completeness.md). A measure for staff only:
//   - it NEVER decides publication (publicationCheck does not read it), and a complete profile is never published by itself;
//   - the owner's permission is NOT part of it: that is asked and recorded on its own.
//
// Weights are configurable with GYM_DIRECTORY_COMPLETENESS_WEIGHTS, a JSON object of whole percentages for some or all of
// the keys below. The result must cover every key exactly once and add up to 100. Anything else is ignored with a warning
// and the approved default is used, so a typing slip cannot change the figures silently.
//
// Each part is all or nothing:
//   name          the gym has a name (always true: a listing cannot be saved without one)
//   area          region AND district set (the ward or shehia is optional)
//   place         a street address or a local area (neighbourhood) written
//   gps           a map pin
//   contact       at least one public phone, email, website or social link
//   hours         opening hours for at least one day
//   amenities     at least one facility or amenity
//   description   a description written
//   photos        at least one photo whose permission is current (withdrawn photos do not count)
//   verified      checked by staff and not overdue (a check that is overdue no longer counts)
// "Not available" cannot be recorded for a field yet (for example a gym with no public contact at all): such a gym simply
// scores lower. Recording it needs a new field, proposed in doc 30 and not built.
export const COMPLETENESS_KEYS = ['name', 'area', 'place', 'gps', 'contact', 'hours', 'amenities', 'description', 'photos', 'verified'];
export const DEFAULT_WEIGHTS = Object.freeze({ name: 5, area: 10, place: 10, gps: 20, contact: 10, hours: 10, amenities: 10, description: 5, photos: 5, verified: 15 });

/** complete = 100; nearly 80–99; partial 50–79; minimal below 50. */
export const COMPLETENESS_CLASSES = ['complete', 'nearly', 'partial', 'minimal'];
export const classOf = score => (score >= 100 ? 'complete' : score >= 80 ? 'nearly' : score >= 50 ? 'partial' : 'minimal');

/** → { weights, problem } where problem says why the configured value was not used (null when it was, or none was set). */
export function readWeights(raw = process.env.GYM_DIRECTORY_COMPLETENESS_WEIGHTS) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { weights: DEFAULT_WEIGHTS, problem: null };
  let given;
  try { given = JSON.parse(String(raw)); } catch { return { weights: DEFAULT_WEIGHTS, problem: 'not_json' }; }
  if (!given || typeof given !== 'object' || Array.isArray(given)) return { weights: DEFAULT_WEIGHTS, problem: 'not_an_object' };
  const unknown = Object.keys(given).filter(k => !COMPLETENESS_KEYS.includes(k));
  if (unknown.length) return { weights: DEFAULT_WEIGHTS, problem: `unknown_keys:${unknown.join(',')}` };
  const merged = { ...DEFAULT_WEIGHTS, ...given };
  if (!COMPLETENESS_KEYS.every(k => Number.isInteger(merged[k]) && merged[k] >= 0 && merged[k] <= 100)) return { weights: DEFAULT_WEIGHTS, problem: 'not_whole_percentages' };
  const total = COMPLETENESS_KEYS.reduce((n, k) => n + merged[k], 0);
  if (total !== 100) return { weights: DEFAULT_WEIGHTS, problem: `total_${total}_not_100` };
  return { weights: Object.freeze(merged), problem: null };
}

const filled = v => (typeof v === 'string' ? v.trim().length > 0 : Boolean(v));
const anyValue = o => Boolean(o) && typeof o === 'object' && Object.values(o).some(v => (typeof v === 'string' ? v.trim() : v));

/** Which parts a gym has. `photos`: how many of its photos are shown (not withdrawn); `verification`: checkOf(g).status. */
export function partsOf(g, { photos = 0, verification = 'never' } = {}) {
  return {
    name: filled(g.name),
    area: filled(g.adminRegionId) && filled(g.adminDistrictId),
    place: filled(g.location) || filled(g.neighbourhood),
    gps: Boolean(g.coordinates && Number.isFinite(Number(g.coordinates.lat)) && Number.isFinite(Number(g.coordinates.lng))),
    contact: filled(g.publicPhone) || filled(g.publicEmail) || filled(g.publicWebsite) || anyValue(g.socialLinks),
    hours: anyValue(g.operatingHours),
    amenities: Array.isArray(g.amenities) && g.amenities.length > 0,
    description: filled(g.description),
    photos: photos > 0,
    verified: ['ok', 'due_soon'].includes(verification),
  };
}

/** → { score 0–100, class, missing: keys not met, in weight order (heaviest first) }. */
export function completenessOf(g, context = {}, weights = DEFAULT_WEIGHTS) {
  const parts = partsOf(g, context);
  const score = COMPLETENESS_KEYS.reduce((n, k) => n + (parts[k] ? weights[k] : 0), 0);
  const missing = COMPLETENESS_KEYS.filter(k => !parts[k]).sort((a, b) => weights[b] - weights[a] || COMPLETENESS_KEYS.indexOf(a) - COMPLETENESS_KEYS.indexOf(b));
  return { score, class: classOf(score), missing };
}
