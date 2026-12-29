// Gym directory Phase 8 · what a file of gyms may hold (docs/gym-import.md). Pure: no database.
import { DAYS, textKey } from './gym-directory-rules.mjs';

export const IMPORT_LIMITS = Object.freeze({ maxBytes: 2 * 1024 * 1024, maxRows: 1000, maxColumns: 40, maxCellChars: 2000 });
/** The template's columns, in order. Only `name` has to be there. */
export const COLUMNS = Object.freeze(['name', 'region', 'district', 'ward', 'neighbourhood', 'address', 'phone', 'email', 'website', 'latitude', 'longitude', 'opens', 'closes', 'amenities', 'description', 'source', 'notes']);
/** Other headings people use for the same thing. */
const ALSO = Object.freeze({
  gym: 'name', gym_name: 'name', jina: 'name', mkoa: 'region', wilaya: 'district', kata: 'ward', shehia: 'ward', area: 'neighbourhood', mtaa: 'neighbourhood', location: 'address', street: 'address', anwani: 'address',
  public_phone: 'phone', phone_number: 'phone', simu: 'phone', public_email: 'email', public_website: 'website', lat: 'latitude', lng: 'longitude', lon: 'longitude', long: 'longitude',
  opening_time: 'opens', closing_time: 'closes', info_source: 'source', internal_notes: 'notes',
});
const heading = h => String(h).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** Which column is which. → { columns: [key | null], ignored: [heading] } | { error } */
export function readHeader(header) {
  const columns = header.map(h => { const k = heading(h); return COLUMNS.includes(k) ? k : ALSO[k] ?? null; });
  const twice = columns.find((k, i) => k && columns.indexOf(k) !== i);
  if (twice) return { error: 'header_invalid', status: 400, reason: 'duplicate_column', column: twice };
  if (!columns.includes('name')) return { error: 'header_invalid', status: 400, reason: 'missing_column', column: 'name' };
  return { columns, ignored: header.filter((h, i) => !columns[i] && h).map(h => h.slice(0, 80)) };
}

const bad = (field, reason, extra = {}) => ({ error: { field, reason, ...extra } });
/** "Arusha City Council" and "Arusha City" are the same district. */
const placeKey = s => textKey(String(s ?? '').replace(/\b(region|mkoa|district|wilaya|council|ward|shehia|kata)\b/gi, ' '));

/** Finds a place by name, inside the one above it. `rows`: active AdminArea rows { id, level, name, nameSw, parentId }. */
export function placeFinder(rows) {
  const byLevel = { region: new Map(), district: new Map(), ward: new Map() };
  for (const a of rows) {
    const map = byLevel[a.level === 'shehia' ? 'ward' : a.level];
    if (!map) continue;
    for (const k of new Set([placeKey(a.name), placeKey(a.nameSw)])) if (k) map.set(k, [...(map.get(k) ?? []), a]);
  }
  const one = (level, name, parentId) => (byLevel[level].get(placeKey(name)) ?? []).filter(a => !parentId || a.parentId === parentId);
  /** → { ids } | { error } */
  return function find({ region, district, ward }) {
    const ids = {};
    if (region) {
      const hit = one('region', region);
      if (hit.length !== 1) return bad('region', 'unknown_area', { value: region });
      ids.adminRegionId = hit[0].id;
    }
    if (district) {
      const hit = one('district', district, ids.adminRegionId);
      if (hit.length !== 1) return bad('district', hit.length ? 'several_areas' : 'unknown_area', { value: district });
      ids.adminDistrictId = hit[0].id; ids.adminRegionId = hit[0].parentId;
    }
    if (ward) {
      if (!ids.adminDistrictId) return bad('ward', 'district_needed', { value: ward });
      const hit = one('ward', ward, ids.adminDistrictId);
      if (hit.length !== 1) return bad('ward', hit.length ? 'several_areas' : 'unknown_area', { value: ward });
      ids.adminWardId = hit[0].id;
    }
    return { ids };
  };
}

function time(v) {
  const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?$/.exec(v);
  return m && +m[1] <= 24 && +m[2] < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}
const number = v => (/^-?\d{1,3}([.,]\d+)?$/.test(v) ? Number(v.replace(',', '.')) : NaN);

/** One line of the file as the body the directory's own create takes. → { body } | { error: { field, reason, value? } } */
export function readRow(cells, columns, { find, infoSource }) {
  if (cells.length > columns.length && cells.slice(columns.length).some(c => c.trim())) return bad(null, 'too_many_cells');
  const v = {};
  columns.forEach((k, i) => { const x = (cells[i] ?? '').trim(); if (k && x) v[k] = x; });
  if (!v.name) return bad('name', 'required');
  const place = find(v);
  if (place.error) return place;
  const body = { name: v.name, infoSource: v.source ?? infoSource, ...place.ids };
  for (const [from, to] of [['address', 'location'], ['neighbourhood', 'neighbourhood'], ['description', 'description'], ['notes', 'internalNotes'], ['phone', 'publicPhone'], ['email', 'publicEmail']]) if (v[from]) body[to] = v[from];
  if (v.website) body.publicWebsite = /^[a-z]+:\/\//i.test(v.website) ? v.website : `https://${v.website}`;
  if (v.latitude || v.longitude) {
    const lat = number(v.latitude ?? ''); const lng = number(v.longitude ?? '');
    // Tanzania, with a margin: a swapped pair or a lost minus sign is caught here rather than on the map.
    if (!(lat >= -12.5 && lat <= -0.5 && lng >= 28.5 && lng <= 41.5)) return bad('latitude', 'not_in_tanzania', { value: `${v.latitude ?? ''}, ${v.longitude ?? ''}` });
    body.coordinates = { lat, lng };
  }
  if (v.opens || v.closes) {
    const open = time(v.opens ?? ''); const close = time(v.closes ?? '');
    if (!open || !close) return bad(open ? 'closes' : 'opens', 'invalid', { value: (open ? v.closes : v.opens) ?? '' });
    body.operatingHours = Object.fromEntries(DAYS.map(d => [d, { open, close }]));
  }
  if (v.amenities) body.amenities = v.amenities.split(/[;,|]/).map(a => a.trim()).filter(Boolean);
  return { body };
}
