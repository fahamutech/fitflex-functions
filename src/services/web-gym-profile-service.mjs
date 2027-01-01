// Browser gym profile (S1): what the open web page behind a printed gym QR may show.
// One explicit whitelist built field by field, never a spread of the gym row. Plans and prices come from
// the same sources the member app uses (the gym's own ratePerDay/Week/Month and the Settings pass tiers);
// nothing is priced here. Every way of not finding a gym (bad signature, unknown, inactive, held back in
// moderation, malformed input) is the same `null`, so the route can answer one identical 404.
import { createHmac } from 'node:crypto';
import { verifyGymQr } from '../auth/qr-token.mjs';
import { gymAccessTiers } from '../shared/check-in-rules.mjs';
import { visitsAtGym } from '../shared/pass-visits.mjs';
import { standardPlanRates } from '../shared/gym-standard-plans.mjs';
import { mediaSrcShapeProblem } from '../shared/media-src.mjs';
import { documentLogoUrl, publicBaseUrl } from '../shared/vendor-documents.mjs';

export const MAX_PHOTOS = 5;
export const MAX_TRAINERS = 6;
export const MAX_LIST = 40;
const MAX_Q_LENGTH = 2048;
const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'default'];

// Server-built strings only (the page's own headings live in the portal). Swahili is a draft for native review.
const LABELS = Object.freeze({
  en: {
    daily: 'Daily plan', weekly: 'Weekly plan', monthly: 'Monthly plan',
    perDay: 'per day', perWeek: 'per week', perMonth: 'per month',
    visitsPerMonth: n => `${n} visits per month`, unlimited: 'Unlimited visits',
  },
  sw: {
    daily: 'Mpango wa siku', weekly: 'Mpango wa wiki', monthly: 'Mpango wa mwezi',
    perDay: 'kwa siku', perWeek: 'kwa wiki', perMonth: 'kwa mwezi',
    visitsPerMonth: n => `ziara ${n} kwa mwezi`, unlimited: 'Ziara bila kikomo',
  },
});

export const labelsFor = lang => LABELS[lang === 'sw' ? 'sw' : 'en'];
export const normaliseLang = lang => (String(lang || '').toLowerCase().startsWith('sw') ? 'sw' : 'en');

/**
 * The signed payload from what the browser sent: the payload itself, or an https URL carrying it as ?q=.
 * Anything else → null. Never throws; the input is never logged.
 */
export function extractQrPayload(q) {
  if (typeof q !== 'string') return null;
  const text = q.trim();
  if (!text || text.length > MAX_Q_LENGTH) return null;
  if (text.startsWith('fitflex:gym:')) return text;
  if (!/^https:\/\//i.test(text)) return null;
  try {
    const inner = new URL(text).searchParams.get('q');
    return typeof inner === 'string' && inner.startsWith('fitflex:gym:') && inner.length <= MAX_Q_LENGTH ? inner : null;
  } catch {
    return null;
  }
}

const SECRET = () => process.env.QR_HMAC_SECRET || '';
/** An opaque reference for a gym: stable, keyed from a separate derived key (never the raw QR secret), not the internal id. */
export function publicRefFor(gymId) {
  const key = createHmac('sha256', SECRET()).update('public-ref').digest();
  return createHmac('sha256', key).update(String(gymId)).digest('base64url').slice(0, 16);
}

const text = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const strings = (v, max = MAX_LIST) => (Array.isArray(v) ? v.map(x => text(x, 120)).filter(Boolean).slice(0, max) : []);
const num = v => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

function hoursOf(raw) {
  if (typeof raw === 'string') return text(raw, 200);
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const k of DAY_KEYS) {
    const v = raw[k];
    if (typeof v === 'string') out[k] = text(v, 40);
    else if (v && typeof v === 'object') out[k] = { open: text(v.open, 8), close: text(v.close, 8) };
  }
  return Object.keys(out).length ? out : null;
}

// ── images ──────────────────────────────────────────────────────────────────
export const PHOTO_BYTE_BUDGET = 1_500_000;     // decoded bytes across the thumbnail and the gym photos
export const TRAINER_PHOTO_MAX_BYTES = 100_000;
const decodedBytes = uri => Math.floor(((uri.length - uri.indexOf(',') - 1) * 3) / 4);

// A stored file name as uploads made it before the strict storage-path rule: one path segment of unreserved
// characters, a few literal marks ("(1)", "!") and percent-escapes ("%20").
const CID_SEGMENT = /^[A-Za-z0-9._~-]+$/;
const ENCODED_FILE_SEGMENT = /^(?:[A-Za-z0-9._~()!'*@$&+,;=:-]|%[0-9A-Fa-f]{2})+$/;
const DOT_SEGMENT = /^\.+$/;

/**
 * An image already on OUR storage whose file name carries spaces or symbols ("/storage/<cid>/Gym%20Old%20School.webp"):
 * the strict rule (media-src isStoragePath) refuses any "%", so such a photo, which the apps already show, was dropped
 * from the page. Still ours only: same origin and base path as PUBLIC_API_URL, exactly /storage/<cid>/<file>, no query,
 * fragment or credentials, and the decoded name holds no slash, backslash, control character or dot segment.
 * Display only: what may be STORED is unchanged (media-src). → the absolute URL | null.
 */
export function ownStorageUrl(value, base = publicBaseUrl()) {
  if (!base || typeof value !== 'string' || !value || value.length > 2048) return null;
  try {
    const ours = new URL(base);
    const url = value.startsWith('/storage/') ? new URL(`${base}${value}`) : new URL(value);
    if (url.origin !== ours.origin || url.search || url.hash || url.username || url.password) return null;
    const prefix = ours.pathname === '/' ? '' : ours.pathname;
    if (!url.pathname.startsWith(`${prefix}/storage/`)) return null;
    const segments = url.pathname.slice(prefix.length).split('/');   // ['', 'storage', cid, file]
    if (segments.length !== 4) return null;
    const [, , cid, file] = segments;
    if (!CID_SEGMENT.test(cid) || DOT_SEGMENT.test(cid) || !ENCODED_FILE_SEGMENT.test(file)) return null;
    const name = decodeURIComponent(file);
    // eslint-disable-next-line no-control-regex
    if (DOT_SEGMENT.test(name) || /[/\\\u0000-\u001f\u007f]/.test(name)) return null;
    return url.href;
  } catch { return null; }                                           // not a URL, or a broken escape
}

/**
 * One image as the page may show it: a valid-shaped data:image URI (png/jpeg/webp, no SVG) or one of OUR storage
 * paths made absolute on PUBLIC_API_URL (also with an escaped file name, see ownStorageUrl); anything else (any
 * other remote URL, unset base) → null.
 * → { src, bytes } | null. The bytes of a storage URL cost nothing here (the browser fetches it separately).
 */
export function cleanImage(value, { maxBytes = PHOTO_BYTE_BUDGET } = {}) {
  if (typeof value !== 'string' || !value) return null;
  if (value.startsWith('data:')) {
    if (mediaSrcShapeProblem(value, { maxBytes })) return null;
    const bytes = decodedBytes(value);
    return bytes > 0 && bytes <= maxBytes ? { src: value, bytes } : null;
  }
  const base = publicBaseUrl();
  const url = documentLogoUrl(value, base) ?? ownStorageUrl(value, base);
  return url ? { src: url, bytes: 0 } : null;
}

/** Thumbnail first, then the photos in order, within the cap and one byte budget. */
export function cleanGymImages({ images, thumbnails }, { maxPhotos = MAX_PHOTOS, budget = PHOTO_BYTE_BUDGET } = {}) {
  let left = budget;
  const thumb = cleanImage(Array.isArray(thumbnails) ? thumbnails[0] : null, { maxBytes: left });
  if (thumb) left -= thumb.bytes;
  const photos = [];
  for (const v of Array.isArray(images) ? images : []) {
    if (photos.length >= maxPhotos) break;
    const img = cleanImage(v, { maxBytes: left });
    if (!img || img.bytes > left) continue;
    left -= img.bytes;
    photos.push(img.src);
  }
  return { photos, thumbnail: thumb?.src ?? null };
}

const SCHEDULE_KEYS = ['day', 'days', 'start', 'end', 'from', 'to', 'time', 'open', 'close'];
function scheduleOf(raw) {
  if (typeof raw === 'string') return text(raw, 200);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const k of SCHEDULE_KEYS) if (typeof raw[k] === 'string' && raw[k].trim()) out[k] = raw[k].trim().slice(0, 40);
  return Object.keys(out).length ? out : null;
}

export const BLOCKED_CACHE_MS = 5000;

/**
 * `gymPasses` (optional): async gymId → the gym's active custom passes in their public shape (GYM_CUSTOM_PASSES), or
 * [] while that flag is off. Without it the answer carries an empty list.
 */
export function createWebGymProfileService({ gymService, settingsService, trainerService, moderationGate, partnerGate, gymPasses = null, now = Date.now }) {
  // The moderation set is scanned at most once every few seconds, not once a request.
  let blockedCache = { at: -Infinity, set: new Set() };
  async function blockedGyms() {
    if (now() - blockedCache.at >= BLOCKED_CACHE_MS) blockedCache = { at: now(), set: await moderationGate.blocked('gym') };
    return blockedCache.set;
  }
  const resetCache = () => { blockedCache = { at: -Infinity, set: new Set() }; };

  /** The same gates the member gym list applies: active, listed, not held back in moderation; plus the owner's KYC. */
  async function lookupById(gymId) {
    const blocked = await blockedGyms();
    if (!gymId || blocked.has(gymId)) return null;
    const gym = gymService.findById(gymId);
    if (!gym || gym.status !== 'active' || gym.homepageVisible === false) return null;
    return (await partnerGate.isGymOperational(gym.id)) ? gym : null;
  }

  async function lookup(payload) {
    const verified = verifyGymQr(payload);
    if (!verified) { await blockedGyms(); return null; }      // same work for every miss
    return lookupById(verified.gymId);
  }

  function plansOf(gym, L) {
    const rates = standardPlanRates(gym);
    const defs = [['daily', 1, L.perDay], ['weekly', 7, L.perWeek], ['monthly', 30, L.perMonth]];
    return defs
      .filter(([plan]) => (num(rates[plan]) ?? 0) > 0)
      .map(([plan, days, per]) => ({ plan, label: L[plan], period: per, priceTzs: rates[plan], days }));
  }

  function passTiersFor(gym, L) {
    return settingsService.publicTiers()
      .filter(t => (gymAccessTiers(t.gymAccess) || []).includes(gym.tier))
      .map(t => {
        // An every-gym pass (PASS_ALL_GYMS) says how many times it opens THIS gym.
        const plan = t.visitsByLevel ? settingsService.getTierConfig(t.key)?.allGyms : null;
        return plan ? { ...t, visits: visitsAtGym(plan, gym) } : t;
      })
      .map(t => ({
        key: t.key,
        label: text(t.label, 80) ?? t.key,
        monthlyPriceTzs: num(t.monthlyPrice),
        visits: num(t.visits),
        visitsLabel: num(t.visits) === null ? L.unlimited : L.visitsPerMonth(num(t.visits)),
      }));
  }

  async function trainersOf(gym) {
    const blocked = await moderationGate.blocked('trainer');
    const rows = (await trainerService.listPublic({})).filter(t => t.status === 'active' && t.bookable === true && !blocked.has(t.id)
      && ((t.gymIds || []).includes(gym.id) || (t.gyms || []).some(g => g?.id === gym.id)));
    return rows.slice(0, MAX_TRAINERS).map(t => {
      const p = trainerService.publicTrainer(t);
      const photo = cleanImage(p.photoUrl, { maxBytes: TRAINER_PHOTO_MAX_BYTES });
      return { name: text(p.displayName, 80), photoUrl: photo?.src ?? null, specialties: strings(p.specialties, 6), rating: num(p.rating) };
    });
  }

  /**
   * The gym's own custom passes as the page lists them and the buy step needs them: `planId` is what a signed-in member
   * sends to POST /me/gym-pass-purchases. Never the gym id. A failed lookup shows no passes, it does not fail the page.
   */
  async function customPassesOf(gym) {
    if (!gymPasses) return [];
    let plans = [];
    try { plans = await gymPasses(gym.id); } catch { plans = []; }
    return (Array.isArray(plans) ? plans : []).slice(0, MAX_LIST).map(p => ({
      planId: p.id,
      name: text(p.name, 120),
      description: text(p.description, 500),
      category: p.category,
      durationValue: num(p.durationValue),
      durationUnit: p.durationUnit,
      beneficiaryLimit: num(p.beneficiaryLimit),
      priceTzs: num(p.priceTzs),
      terms: text(p.terms, 4000),
      termsVersion: num(p.termsVersion),
    })).filter(p => p.planId && p.name && p.priceTzs !== null);
  }

  /** @returns the public profile or null (one answer for every kind of miss). */
  async function resolve({ q, lang } = {}) {
    const payload = extractQrPayload(q);
    const gym = payload ? await lookup(payload) : (await blockedGyms(), null);
    if (!gym) return null;
    const language = normaliseLang(lang);
    const L = labelsFor(language);
    const [shown] = await partnerGate.badgeGyms([gym]);
    const lat = num(gym.coordinates?.lat);
    const lng = num(gym.coordinates?.lng);
    return {
      lang: language,
      gym: {
        publicRef: publicRefFor(gym.id),
        name: text(gym.name, 120),
        description: text(gym.description, 2000),   // the gym row has no description field today: null until one exists
        tier: gym.tier,
        venueType: gym.venueType ?? 'physical',
        verified: shown?.verified === true,
        rating: num(gym.rating),
        reviewCount: num(gym.reviewCount),
        ...cleanGymImages(gym),
        area: text(gym.location, 200),
        address: text(gym.location, 200),
        lat, lng,
        directions: text(gym.directions, 1000),      // no such field today: null until one exists
        facilities: strings(gym.amenities),
        equipment: strings(gym.equipment),
        amenities: strings(gym.amenities),
        services: strings((Array.isArray(gym.classes) ? gym.classes : []).map(c => c?.name)),
        operatingHours: hoursOf(gym.operatingHours),
        classes: (Array.isArray(gym.classes) ? gym.classes : []).slice(0, MAX_LIST).map(c => ({
          name: text(c?.name, 80),
          schedule: scheduleOf(c?.schedule),
          priceTzs: num(c?.price),
          location: text(c?.location, 120),
        })).filter(c => c.name),
        trainers: await trainersOf(gym),
      },
      membership: {
        currency: 'TZS',
        gymPlans: plansOf(gym, L),
        passTiers: passTiersFor(gym, L),
        gymPasses: await customPassesOf(gym),
      },
    };
  }

  return { resolve, lookup, lookupById, extractQrPayload, resetCache };
}
