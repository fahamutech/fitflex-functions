// Gym directory Phase 2 — admin REST surface for directory listings (docs/gym-directory/20-phase-2-plan.md).
//
// Dormant: every route answers 404 feature_disabled while GYM_DIRECTORY is off. Then: an admin with the `directory`
// permission (super-admins pass; `gyms` does not include it). Listings only: a partner gym answers 409
// not_a_directory_listing. Nothing here is public, photos included.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { gymDirectoryService as svc } from '../src/bootstrap/services.mjs';
import { parseMultipartRequest } from '../src/infra/storage-client.mjs';
import { gymDirectoryOn } from '../src/shared/feature-flags.mjs';
import { PHOTO_LIMITS } from '../src/shared/gym-directory-rules.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { createVendorLimiter } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
const BASE = '/admin/gym-directory';
const on = (_req, res, next) => (gymDirectoryOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const guards = [on, requireAuth('admin'), requireAcl('directory')];
const guard = method => routeGuard(method, guards);

// 20 uploads a minute per person, checked before the file is read.
const uploads = createVendorLimiter({ perMinute: 20 });
export const resetGymDirectoryLimits = () => uploads.reset();
function limitUpload(req, res, next) {
  const allowed = uploads.allow(`user:${req.user?.sub}`);
  if (allowed.ok) return next();
  res.setHeader?.('Retry-After', String(allowed.retryAfterSeconds));
  return res.status(429).json({ error: 'rate_limited', retryAfterSeconds: allowed.retryAfterSeconds });
}

function send(res, result, ok = 200) {
  const { error, status, ...rest } = result;
  return error ? res.status(status || 400).json({ error, ...rest }) : res.status(ok).json(rest);
}
const route = (method, path, description, run, { ok = 200, onGuard = guard(method) } = {}) => ({
  created, method, path: `${BASE}${path}`, description: `Admin (GYM_DIRECTORY, directory): ${description}`, onGuard,
  onRequest: async (req, res) => {
    try {
      return send(res, await run({ id: req.params?.id, photoId: req.params?.photoId, body: req.body || {}, query: req.query || {}, actorId: req.user?.sub }), ok);
    } catch (err) {
      console.error(`[gym-directory] ${method} ${path} failed:`, err?.message);
      return res.status(500).json({ error: 'gym_directory_failed' });
    }
  },
});

const LISTING = 'Answers { listing }: its details, area, version, dueCheck, photos[], duplicates[].';
const WRITE = '404 listing_not_found; 409 not_a_directory_listing (a partner gym) | listing_merged | listing_changed (someone saved first; send the latest `version`).';

export const adminDirectoryList = route('get', '/records',
  'directory listings. ?q (name, area or phone), view = all | draft | published | unpublished | due | no_pin | duplicate | merged, area (an area id), operating, page, limit (≤ 100). Answers { items[], total, page, limit, counts, gyms { partners, onboarding, listings }, areas[] }. Never lists a partner gym.', a => svc.list(a));
export const adminDirectoryGet = route('get', '/records/:id', `one listing. ${LISTING} ${WRITE}`, a => svc.get(a));
export const adminDirectoryCreate = route('post', '/records',
  'create a listing: a gym FitFlex lists for information only. Starts unclaimed, never commercial and not shown. Body: name, infoSource (required); location, neighbourhood, description, regionId, cityId, districtId, publicPhone, publicEmail, publicWebsite, coordinates { lat, lng }, operatingHours { mon..sun: { open, close } }, amenities[]; checkedToday; notDuplicateOf[]. 400 unknown_field { fields } for anything else (prices, tier, commission, payout and owner fields included) | invalid_field { field, reason }. 409 possible_duplicate { matches[] }: send their ids in notDuplicateOf to save anyway (recorded).', a => svc.create(a), { ok: 201 });
export const adminDirectoryEdit = route('patch', '/records/:id', `edit a listing. Body: \`version\` (required) and any create field; null clears. 409 possible_duplicate as for create. ${LISTING} ${WRITE}`, a => svc.edit(a));
export const adminDirectoryVisibility = route('post', '/records/:id/visibility',
  `publish or unpublish. Body: listingVisibility = published | unlisted, reason; to publish also publicationBasis = owner_consent | public_source | admin_decision and publicationBasisNote. Nothing is shown to the public in Phase 2. 409 publication_basis_required | gym_state_invalid (closed for good). ${LISTING} ${WRITE}`, a => svc.setVisibility(a));
export const adminDirectoryOperating = route('post', '/records/:id/operating', `open or closed. Body: operatingStatus = open | temporarily_closed | permanently_closed (also unpublishes), reason. ${LISTING} ${WRITE}`, a => svc.setOperating(a));
export const adminDirectoryVerified = route('post', '/records/:id/verified', `the details were checked today. ${LISTING} ${WRITE}`, a => svc.markChecked(a));
export const adminDirectoryHistory = route('get', '/records/:id/history', 'who changed this listing, when, why and what: { items [{ id, at, action, by, reason, changes [{ field, from, to }] }], page, more }. Newest first. ?page, limit.', a => svc.history(a));

export const adminDirectoryDuplicates = route('get', '/duplicates', 'likely duplicates with at least one listing: { pairs [{ reasons[] same_name_nearby (≤ 300 m) | same_name_same_city (a map pin is missing) | same_phone | same_address, metres, gyms [2] }] }.', () => svc.duplicates());
export const adminDirectoryNotDuplicate = route('post', '/records/:id/not-duplicate', `remember that another gym is a different one. Body: gymId. ${LISTING} ${WRITE}`, a => svc.notDuplicate(a));
export const adminDirectoryMerge = route('post', '/records/:id/merge',
  `merge this listing into another gym. Body: intoGymId (a listing or a partner; its details do not change), reason. This record is unpublished and points to it, and members' saved favourites move across. Nothing is deleted. 409 target_merged | listing_has_owner. ${LISTING} ${WRITE}`, a => svc.merge(a));
export const adminDirectorySeparate = route('post', '/records/:id/separate', `undo a mistaken merge. Body: reason. The record comes back unpublished; favourites stay where they are. 409 listing_not_merged. ${LISTING} ${WRITE}`, a => svc.separate(a));

// ── Photos ──────────────────────────────────────────────────────────────────
export const adminDirectoryPhotoAdd = {
  created, method: 'post', path: `${BASE}/records/:id/photos`,
  description: `Admin (GYM_DIRECTORY, directory): add a photo, at most 5. multipart/form-data: file (JPEG, PNG, WebP, HEIC or AVIF; ≤ 15 MB, ≥ 640 × 400), description, permission = taken_with_permission | supplied_by_gym | licensed, permissionNote (who said yes and when), peopleConfirmed = true. Cleaned (upright, EXIF and GPS removed) and stored in the database, never in the public file storage. → 201 { listing, photoId }. 400 people_confirmation_required | invalid_field | no_file_provided | unsupported_file_type | image_too_small; 409 too_many_photos { max }; 413 file_too_large; 429 rate_limited; 503 image_service_busy. ${WRITE}`,
  onGuard: routeGuard('post', [...guards, limitUpload]),
  onRequest: async (req, res) => {
    let parsed;
    try { parsed = await parseMultipartRequest(req, { fileSize: PHOTO_LIMITS.maxBytes + 1, files: 1, fields: 8, parts: 9, fieldSize: 4096 }); } catch { return res.status(400).json({ error: 'invalid_multipart' }); }
    try {
      const body = Object.fromEntries(parsed.fields.map(f => [f.name, f.value]));
      return send(res, await svc.addPhoto({ id: req.params.id, file: parsed.files[0] ?? null, body, actorId: req.user?.sub }), 201);
    } catch (err) {
      console.error('[gym-directory] photo upload failed:', err?.message);
      return res.status(500).json({ error: 'image_save_failed' });
    }
  },
};
export const adminDirectoryPhotoEdit = route('patch', '/records/:id/photos/:photoId', `change a photo's description or who allowed it (a new permission needs a new permissionNote), or its place (position, 0 = the main photo). ${LISTING} ${WRITE}`, a => svc.editPhoto(a));
export const adminDirectoryPhotoRemove = route('delete', '/records/:id/photos/:photoId', `remove a photo and delete its file. Body: reason. Works on a merged record too. ${LISTING}`, a => svc.removePhoto(a));
export const adminDirectoryPhotoFile = {
  created, method: 'get', path: `${BASE}/records/:id/photos/:photoId/file`,
  description: 'Admin (GYM_DIRECTORY, directory): the picture. ?size = large (default) | small. WebP, never cached. 404 photo_not_found.',
  onGuard: guard('get'),
  onRequest: async (req, res) => {
    const result = await svc.photoFile({ id: req.params.id, photoId: req.params.photoId, size: req.query?.size });
    if (result.error) return send(res, result);
    res.status(200);
    res.setHeader('Content-Type', result.file.mimeType);
    res.setHeader('Content-Length', String(result.file.buffer.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.end(result.file.buffer);
  },
};
