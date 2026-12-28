// Gym directory Phase 2 — what directory staff may write on a listing, and what makes two gyms look like one.
// Pure functions (docs/gym-directory/20-phase-2-plan.md). No price, tier, commission, payout or owner field exists here:
// a key that is not below is refused by name, never dropped silently.
import { normalizeEmail, normalizePhone } from './identifiers.mjs';
import { PUBLICATION_BASIS } from './gym-state.mjs';

const TEXT = { name: 160, location: 240, neighbourhood: 120, description: 2000, infoSource: 300, internalNotes: 2000 };
/** Where each social link must point: a link to anything else is refused. */
export const SOCIAL_HOSTS = Object.freeze({ instagram: ['instagram.com'], facebook: ['facebook.com', 'fb.com'], tiktok: ['tiktok.com'], whatsapp: ['wa.me', 'whatsapp.com'], youtube: ['youtube.com', 'youtu.be'] });
/** The directory's own areas ("AdminArea"), never the targeting areas ("GeoArea"). A ward is a shehia in Zanzibar. */
const AREA_LEVELS = { adminRegionId: ['region'], adminDistrictId: ['district'], adminWardId: ['ward', 'shehia'] };
export const DAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
export const EDITABLE_FIELDS = Object.freeze([...Object.keys(TEXT), ...Object.keys(AREA_LEVELS), 'publicPhone', 'publicEmail', 'publicWebsite',
  'coordinates', 'operatingHours', 'amenities', 'socialLinks']);
/** Why FitFlex may show a gym that is not a partner. 'partner_agreement' is never one of them. */
export const LISTING_BASES = Object.freeze([PUBLICATION_BASIS.OWNER_CONSENT, PUBLICATION_BASIS.PUBLIC_SOURCE, PUBLICATION_BASIS.ADMIN_DECISION]);
export const PHOTO_PERMISSIONS = Object.freeze(['taken_with_permission', 'supplied_by_gym', 'licensed']);
export const PHOTO_MAX = 5;
export const PHOTO_LIMITS = Object.freeze({ maxBytes: 15 * 1024 * 1024, minWidth: 640, minHeight: 400 });
export const PERMISSION_DECISIONS = Object.freeze(['granted', 'declined', 'withdrawn']);
export const PERMISSION_METHODS = Object.freeze(['visit', 'phone', 'message', 'email', 'letter']);
/** A check is "due soon" this many days before its date. */
export const DUE_SOON_DAYS = 30;

const bad = (field, reason = 'invalid', extra = {}) => ({ error: 'invalid_field', field, reason, status: 400, ...extra });
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const CLOSE = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

/** → { links } (null when every value is empty) | { platform }: the first value that is refused (null: not an object or an unknown site). */
function social(v) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return { platform: null };
  const out = {};
  for (const [k, raw] of Object.entries(v)) {
    if (!SOCIAL_HOSTS[k]) return { platform: null };
    if (!raw) continue;
    let text = String(raw).trim();
    // "@gymname" is how people write it; the full address is what is kept.
    if (/^@[A-Za-z0-9._-]{1,60}$/.test(text) && ['instagram', 'tiktok', 'facebook', 'youtube'].includes(k)) text = `https://www.${SOCIAL_HOSTS[k][0]}/${k === 'instagram' || k === 'facebook' ? text.slice(1) : text}`;
    // A WhatsApp number as people write it (0712 345 678, +255 712 345 678) becomes its wa.me link.
    if (k === 'whatsapp' && /^[+\d\s().-]+$/.test(text)) { const phone = normalizePhone(text); if (!phone) return { platform: k }; text = `https://wa.me/${phone.slice(1)}`; }
    let url; try { url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`); } catch { return { platform: k }; }
    const host = url.hostname.toLowerCase().replace(/^(www|m)\./, '');
    if (!SOCIAL_HOSTS[k].includes(host) || url.username || url.pathname === '/' || url.href.length > 300) return { platform: k };
    url.protocol = 'https:';
    out[k] = url.href;
  }
  return { links: Object.keys(out).length ? out : null };
}
function hours(v) {
  if (typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [day, w] of Object.entries(v)) {
    if (!DAYS.includes(day)) return null;
    if (w === null) continue; // closed that day
    if (!HHMM.test(w?.open ?? '') || !CLOSE.test(w?.close ?? '') || w.open >= w.close) return null;
    out[day] = { open: w.open, close: w.close };
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The changes in `body`, cleaned. `areas`: id → { level, parentId, active }; a retired one (active false) can be kept, not chosen. `prior`: the stored row for an edit.
 * null or '' clears a field, except the name and the source, which a listing always has.
 * → { fields } | { error, field, reason, status }
 */
export function readListing(body, { areas, prior = null }) {
  const unknown = Object.keys(body).filter(k => !EDITABLE_FIELDS.includes(k));
  if (unknown.length) return { error: 'unknown_field', fields: unknown.slice(0, 20), status: 400 };
  const out = {};
  for (const [k, max] of Object.entries(TEXT)) {
    if (body[k] === undefined) continue;
    if (body[k] !== null && typeof body[k] !== 'string') return bad(k);
    const v = (body[k] ?? '').trim();
    if (v.length > max) return bad(k, 'too_long', { max });
    if (!v && (k === 'name' || k === 'infoSource')) return bad(k, 'required');
    out[k] = v || (k === 'location' ? '' : null);
  }
  if (!prior) for (const k of ['name', 'infoSource']) if (!out[k]) return bad(k, 'required');
  for (const [k, level] of Object.entries(AREA_LEVELS)) {
    if (body[k] === undefined) continue;
    if (!body[k]) { out[k] = null; continue; }
    const area = areas.get(String(body[k]));
    if (!level.includes(area?.level)) return bad(k, 'unknown_area');
    // A retired area may stay where it is, but is never newly chosen.
    if (area.active === false && String(body[k]) !== String(prior?.[k] ?? '')) return bad(k, 'retired_area');
    out[k] = String(body[k]);
  }
  // A ward says which district it is in, and a district which region. A lower area left over from another place is cleared.
  const after = k => (out[k] !== undefined ? out[k] : prior?.[k] ?? null);
  if (out.adminWardId) {
    const district = areas.get(out.adminWardId).parentId;
    if (out.adminDistrictId && out.adminDistrictId !== district) return bad('adminWardId', 'not_in_district');
    out.adminDistrictId = district;
  }
  if (out.adminDistrictId) {
    const region = areas.get(out.adminDistrictId).parentId;
    if (out.adminRegionId && out.adminRegionId !== region) return bad('adminDistrictId', 'not_in_region');
    out.adminRegionId = region;
  }
  if (after('adminDistrictId') && areas.get(after('adminDistrictId'))?.parentId !== after('adminRegionId')) out.adminDistrictId = null;
  if (after('adminWardId') && areas.get(after('adminWardId'))?.parentId !== after('adminDistrictId')) out.adminWardId = null;
  if (body.publicPhone !== undefined) {
    out.publicPhone = body.publicPhone ? normalizePhone(body.publicPhone) : null;
    if (body.publicPhone && !out.publicPhone) return bad('publicPhone');
  }
  if (body.publicEmail !== undefined) {
    out.publicEmail = body.publicEmail ? normalizeEmail(body.publicEmail) : null;
    if (body.publicEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(out.publicEmail ?? '')) return bad('publicEmail');
    if (out.publicEmail?.length > 160) return bad('publicEmail', 'too_long', { max: 160 });
  }
  if (body.publicWebsite !== undefined) {
    out.publicWebsite = null;
    if (body.publicWebsite) {
      let url; try { url = new URL(String(body.publicWebsite).trim()); } catch { return bad('publicWebsite'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname.includes('.')) return bad('publicWebsite');
      if (url.href.length > 300) return bad('publicWebsite', 'too_long', { max: 300 });
      out.publicWebsite = url.href;
    }
  }
  if (body.coordinates !== undefined) {
    const { lat, lng } = body.coordinates ?? {};
    if (body.coordinates === null || (lat == null && lng == null)) out.coordinates = null;
    else if (typeof lat !== 'number' || typeof lng !== 'number' || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180) || (lat === 0 && lng === 0)) return bad('coordinates');
    else out.coordinates = { lat, lng };
  }
  if (body.operatingHours !== undefined) {
    out.operatingHours = body.operatingHours === null ? null : hours(body.operatingHours);
    if (body.operatingHours !== null && !out.operatingHours) return bad('operatingHours');
  }
  if (body.amenities !== undefined) {
    const list = body.amenities ?? [];
    if (!Array.isArray(list) || list.length > 30 || list.some(a => typeof a !== 'string' || a.trim().length > 60)) return bad('amenities');
    out.amenities = [...new Set(list.map(a => a.trim()).filter(Boolean))];
  }
  if (body.socialLinks !== undefined) {
    // A refused value names its site (`platform`), so the form can point at that one box.
    const s = body.socialLinks === null ? { links: null } : social(body.socialLinks);
    if (!('links' in s)) return bad('socialLinks', 'invalid', s.platform ? { platform: s.platform } : {});
    out.socialLinks = s.links;
  }
  return { fields: out };
}

/**
 * When the details were last checked, when they are due again, and where that leaves them:
 * never | overdue | due_soon | ok. A flag only: nothing is unpublished or deleted because of it.
 */
export function verification(infoVerifiedAt, { months, now = new Date() }) {
  if (!infoVerifiedAt) return { lastCheckedAt: null, nextDueAt: null, status: 'never' };
  const last = new Date(infoVerifiedAt); const due = new Date(last);
  due.setUTCMonth(due.getUTCMonth() + months);
  if (due.getUTCDate() !== last.getUTCDate()) due.setUTCDate(0); // 31 August + 6 months = the last day of February
  const status = due <= now ? 'overdue' : due - now <= DUE_SOON_DAYS * 86_400_000 ? 'due_soon' : 'ok';
  return { lastCheckedAt: last.toISOString(), nextDueAt: due.toISOString(), status };
}

/**
 * May this listing be published? `permission`: the newest answer of its owner, or null. `bases`: what the policy accepts.
 * An owner who declined or withdrew is never published, whatever the policy. → { eligible, basis, problems[] }
 */
/**
 * The owner's answer for a gym, taking in every record merged into it (the same rule as the database's
 * gym_effective_permission). `latest`: each record's newest answer ({ gymId, decision, seq, recordedAt }), the kept gym's
 * included; `lastMergeAt`: when the newest record was merged into it.
 * → 'granted' | 'declined' | 'withdrawn' | 'conflict' | null. A mix is a conflict until the kept gym's own newest answer
 * is the newest of all and was given after the last merge: a new answer settles it, nobody's answer is copied or dropped.
 */
export function effectiveConsent({ gymId, latest = [], lastMergeAt = null }) {
  const rows = latest.filter(Boolean);
  if (!rows.length) return null;
  const newest = rows.reduce((a, b) => (Number(b.seq) > Number(a.seq) ? b : a));
  const yes = rows.filter(r => r.decision === 'granted').length;
  if (yes === rows.length) return 'granted';
  if (yes === 0) return newest.decision;
  const own = rows.find(r => r.gymId === gymId);
  if (own && own === newest && lastMergeAt && +new Date(own.recordedAt) > +new Date(lastMergeAt)) return own.decision;
  return 'conflict';
}

export function publicationCheck({ gym, permission, bases, basis = null }) {
  const problems = [];
  if (gym.mergedIntoGymId) problems.push('merged');
  if (gym.archivedAt) problems.push('archived');
  if (gym.operatingStatus === 'permanently_closed') problems.push('closed_for_good');
  const said = permission?.decision ?? null;
  if (said === 'declined') problems.push('owner_declined');
  else if (said === 'withdrawn') problems.push('owner_withdrew');
  else if (said === 'conflict') problems.push('consent_conflict');
  let use = null;
  if (said === 'granted') use = PUBLICATION_BASIS.OWNER_CONSENT;
  else if (!said) {
    if (basis && basis !== PUBLICATION_BASIS.OWNER_CONSENT && bases.includes(basis)) use = basis;
    else problems.push('owner_permission_missing');
  }
  return { eligible: !problems.length, basis: use, problems };
}

/** One word for a gym on the overview map. A closed sign matters most; then whether it trades; then where the listing is. */
export function mapKind(g) {
  if (g.operatingStatus === 'temporarily_closed') return 'temporarily_closed';
  if (g.commercialStatus === 'active') return 'active_partner';
  if (g.commercialStatus === 'suspended') return 'suspended_partner';
  if (g.commercialStatus === 'onboarding') return 'onboarding';
  if (g.ownershipStatus === 'claimed') return 'claimed_inactive';
  return g.listingVisibility === 'draft' ? 'draft' : 'unclaimed';
}

export const hasPin = g => Number.isFinite(g?.coordinates?.lat) && Number.isFinite(g?.coordinates?.lng);

// ── Duplicates ──────────────────────────────────────────────────────────────
export const NEAR_METRES = 300;
const NUMBER_WORDS = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };
const SAME_WORD = { center: 'centre', gymnasium: 'gym', fitnes: 'fitness' };
const NOISE = new Set(['the', 'ltd', 'limited', 'co', 'company', 'tz', 'tanzania']);
/** Accents, case, punctuation and small wording differences removed: "The Iron-Gym Ltd." = "iron gym". */
export function textKey(s) {
  const words = String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean)
    .map(w => NUMBER_WORDS[w] ?? SAME_WORD[w] ?? w);
  const kept = words.filter(w => !NOISE.has(w));
  return (kept.length ? kept : words).join(' ');
}
export function metresBetween(a, b) {
  const rad = d => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))));
}
/** The same district; or the same region while one of them has no district yet (Quick Add asks for a region only). */
const samePlace = (a, b) => (a.adminDistrictId && b.adminDistrictId ? a.adminDistrictId === b.adminDistrictId : Boolean(a.adminRegionId) && a.adminRegionId === b.adminRegionId);
/** Why two gyms may be the same business, or null. With no map pin on one of them, the same name in the same place counts. */
export function duplicateReason(a, b) {
  const reasons = []; let metres = null;
  if (textKey(a.name) && textKey(a.name) === textKey(b.name)) {
    if (hasPin(a) && hasPin(b)) {
      metres = metresBetween(a.coordinates, b.coordinates);
      if (metres <= NEAR_METRES) reasons.push('same_name_nearby');
    } else if (samePlace(a, b)) reasons.push(a.adminDistrictId && b.adminDistrictId ? 'same_name_same_district' : 'same_name_same_region');
  }
  if (a.publicPhone && a.publicPhone === b.publicPhone) reasons.push('same_phone');
  const address = textKey(a.location);
  if (address.length >= 8 && address === textKey(b.location) && samePlace(a, b)) reasons.push('same_address');
  return reasons.length ? { reasons, metres } : null;
}
