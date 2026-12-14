// Gym directory Phase 2 — what directory staff may write on a listing, and what makes two gyms look like one.
// Pure functions (docs/gym-directory/20-phase-2-plan.md). No price, tier, commission, payout or owner field exists here:
// a key that is not below is refused by name, never dropped silently.
import { normalizeEmail, normalizePhone } from './identifiers.mjs';
import { PUBLICATION_BASIS } from './gym-state.mjs';

const TEXT = { name: 160, location: 240, neighbourhood: 120, description: 2000, infoSource: 300 };
const AREA_LEVELS = { regionId: 'region', cityId: 'city', districtId: 'district' };
export const DAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
export const EDITABLE_FIELDS = Object.freeze([...Object.keys(TEXT), ...Object.keys(AREA_LEVELS), 'publicPhone', 'publicEmail', 'publicWebsite',
  'coordinates', 'operatingHours', 'amenities']);
/** Why FitFlex may show a gym that is not a partner. 'partner_agreement' is never one of them. */
export const LISTING_BASES = Object.freeze([PUBLICATION_BASIS.OWNER_CONSENT, PUBLICATION_BASIS.PUBLIC_SOURCE, PUBLICATION_BASIS.ADMIN_DECISION]);
export const PHOTO_PERMISSIONS = Object.freeze(['taken_with_permission', 'supplied_by_gym', 'licensed']);
export const PHOTO_MAX = 5;
export const PHOTO_LIMITS = Object.freeze({ maxBytes: 15 * 1024 * 1024, minWidth: 640, minHeight: 400 });
export const DUE_CHECK_MONTHS = 6;

const bad = (field, reason = 'invalid', extra = {}) => ({ error: 'invalid_field', field, reason, status: 400, ...extra });
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const CLOSE = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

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
 * The changes in `body`, cleaned. `areas`: id → { level, parentId } of active areas. `prior`: the stored row for an edit.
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
    if (areas.get(String(body[k]))?.level !== level) return bad(k, 'unknown_area');
    out[k] = String(body[k]);
  }
  // The city says which region it is in, and a district must be in the chosen city.
  const after = k => (out[k] !== undefined ? out[k] : prior?.[k] ?? null);
  if (after('cityId') && (out.cityId !== undefined || out.regionId !== undefined)) {
    const region = areas.get(after('cityId'))?.parentId ?? null;
    if (out.regionId && out.regionId !== region) return bad('cityId', 'not_in_region');
    out.regionId = region;
  }
  if (after('districtId') && areas.get(after('districtId'))?.parentId !== after('cityId')) {
    if (out.districtId) return bad('districtId', 'not_in_city');
    out.districtId = null; // the city changed and the old district is not in the new one
  }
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
  return { fields: out };
}

/** The details were never confirmed, or longer ago than DUE_CHECK_MONTHS. A flag only: nothing is unpublished. */
export function dueCheck(infoVerifiedAt, now = new Date()) {
  if (!infoVerifiedAt) return true;
  const limit = new Date(now);
  limit.setUTCMonth(limit.getUTCMonth() - DUE_CHECK_MONTHS);
  return new Date(infoVerifiedAt) < limit;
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
/** Why two gyms may be the same business, or null. With no map pin on one of them, the same name in the same city counts. */
export function duplicateReason(a, b) {
  const reasons = []; let metres = null;
  if (textKey(a.name) && textKey(a.name) === textKey(b.name)) {
    if (hasPin(a) && hasPin(b)) {
      metres = metresBetween(a.coordinates, b.coordinates);
      if (metres <= NEAR_METRES) reasons.push('same_name_nearby');
    } else if (a.cityId && a.cityId === b.cityId) reasons.push('same_name_same_city');
  }
  if (a.publicPhone && a.publicPhone === b.publicPhone) reasons.push('same_phone');
  const address = textKey(a.location);
  if (address.length >= 8 && address === textKey(b.location) && a.cityId && a.cityId === b.cityId) reasons.push('same_address');
  return reasons.length ? { reasons, metres } : null;
}
