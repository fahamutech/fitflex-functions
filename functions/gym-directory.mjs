// Gym directory Phase 2 — admin REST surface for directory listings (docs/gym-directory/20-phase-2-plan.md, 22-phase-2-corrections.md).
//
// Dormant: every route answers 404 feature_disabled while GYM_DIRECTORY is off. Then, for an admin (super-admins pass; `gyms`
// does not include either):
//   directory          see, add and edit drafts, photos of drafts, check details, record what an owner said
//   directory_manage   all of that on any listing, and publish, unpublish, merge, separate, archive, restore
// The service checks the same roles again (src/shared/directory-access.mjs). Listings only: a partner gym answers 409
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
const guards = [on, requireAuth('admin'), requireAcl('directory', 'directory_manage')];
const guard = method => routeGuard(method, guards);
const supervisor = method => ({ onGuard: routeGuard(method, [on, requireAuth('admin'), requireAcl('directory_manage')]) });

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
  created, method, path: `${BASE}${path}`, description: `Admin (GYM_DIRECTORY): ${description}`, onGuard,
  onRequest: async (req, res) => {
    try {
      return send(res, await run({ id: req.params?.id, photoId: req.params?.photoId, body: req.body || {}, query: req.query || {}, actor: req.user }), ok);
    } catch (err) {
      console.error(`[gym-directory] ${method} ${path} failed:`, err?.message);
      return res.status(500).json({ error: 'gym_directory_failed' });
    }
  },
});

const LISTING = 'Answers { listing }: its details, area, version, verification { lastCheckedAt, nextDueAt, status }, checkedBy, permission { status (granted|declined|withdrawn|conflict|none, counting records merged in), own, conflict[], history[] (with from: the merged record) }, mergedRecords[], publication { eligible, problems[] }, missing[], can { manage, edit, check }, photos[], duplicates[].';
const WRITE = '404 listing_not_found; 409 not_a_directory_listing (a partner gym) | listing_merged | listing_archived | listing_changed (someone saved first; send the latest `version`).';

export const adminDirectoryList = route('get', '/records',
  'directory listings. ?q (name, area, phone or gym id), view = all | unclaimed | claimed | mine (your drafts) | draft | published | unpublished | due (never checked or overdue) | never | overdue | due_soon | no_pin | duplicate | permission_missing | permission_granted | permission_refused | permission_conflict | incomplete (completeness below 100) | merged | archived, area (an area id), operating, completeness = complete | nearly | partial | minimal, missing = a completeness part (name | area | place | gps | contact | hours | amenities | description | photos | verified), addedBy (a person id, or me), from / to (Tanzania days the record was added, inclusive), sort = name | due | completeness, page, limit (≤ 100). Each item has completeness { score, class, missing[] }. Answers { items[], total, page, limit, counts, reverifyMonths, areas[] }. Never lists a partner gym.', a => svc.list({ query: { ...a.query, actorId: a.actor?.sub } }));
export const adminDirectoryOverview = route('get', '/overview',
  'the dashboard: { uniqueGyms, partners { active, onboarding, suspended, missingPin }, listings { total, unclaimed, claimedInactive, claimPending, draft, published, unpublished, missingPin, duplicatePairs, merged, archived, temporarilyClosed, permanentlyClosed }, verification { months, never, overdue, due_soon, ok }, permission { none, granted, declined, withdrawn }, coverage { regions[], districts[], listingsWithoutRegion, listingsWithoutDistrict, activePartnersWithoutRegion, activePartnersWithoutDistrict } }. Partner gyms and listings are counted apart.', () => svc.overview());
export const adminDirectoryMap = route('get', '/map',
  'every gym with a map pin { gyms [{ id, name, type partner | listing, kind active_partner | suspended_partner | onboarding | claimed_inactive | unclaimed | draft | temporarily_closed, lat, lng, … }] }, those without one { missing[] } and areas[]. No photos, contacts or notes.', () => svc.map());
export const adminDirectoryAreas = route('get', '/areas',
  "the wards (mainland) or shehias (Zanzibar) of one district: ?parent = a district id → { areas [{ id, level ward | shehia, name, nameSw, parentId, zone }] }. Regions and districts come with /records and /map. These are the directory's own areas, never the promotion or shop areas.", a => svc.areas({ parent: a.query?.parent }));
export const adminDirectoryGet = route('get', '/records/:id', `one listing. ${LISTING} ${WRITE}`, a => svc.get(a));
export const adminDirectoryCreate = route('post', '/records',
  'create a listing: a gym FitFlex lists for information only. Starts unclaimed, never commercial and not shown. Body: name, infoSource (required); location, neighbourhood, description, adminRegionId, adminDistrictId, adminWardId (directory areas: region > district > ward or shehia; a lower area sets the ones above it), publicPhone, publicEmail, publicWebsite, coordinates { lat, lng }, operatingHours { mon..sun: { open, close } }, amenities[], socialLinks { instagram, facebook, tiktok, whatsapp, youtube }, internalNotes (never leaves the directory); checkedToday; permission { decision, saidBy, method, decidedOn, note }; notDuplicateOf[]. Quick Add: quick = true also requires adminRegionId and neighbourhood. requestId (8 to 100 characters) makes a repeated send safe: the same one again answers the listing already made, with already = true. 400 unknown_field { fields } for anything else (prices, tier, commission, payout and owner fields included) | invalid_field { field, reason }. 409 possible_duplicate { matches[] }: send their ids in notDuplicateOf to save anyway (recorded).', a => svc.create(a), { ok: 201 });
export const adminDirectoryEdit = route('patch', '/records/:id', `edit a listing (a draft; any other needs directory_manage). Body: \`version\` (required) and any create field; null clears. 409 possible_duplicate as for create. ${LISTING} ${WRITE}`, a => svc.edit(a));
export const adminDirectoryVisibility = route('post', '/records/:id/visibility',
  `publish or unpublish (directory_manage). Body: listingVisibility = published | unlisted, reason. Publishing needs the owner's recorded permission: 409 not_eligible_to_publish { problems[] owner_permission_missing | owner_declined | owner_withdrew | closed_for_good | merged | archived }. Another publicationBasis (public_source | admin_decision, with publicationBasisNote) is refused unless GYM_DIRECTORY_PUBLICATION_BASES accepts it. Publishing shows nothing to the public in Phase 2. ${LISTING} ${WRITE}`, a => svc.setVisibility(a), supervisor('post'));
export const adminDirectoryPermission = route('post', '/records/:id/permission',
  `record what the owner said about being published. Body: decision = granted | declined | withdrawn, saidBy (name and role), method = visit | phone | message | email | letter, decidedOn (YYYY-MM-DD, today if left out), note. Never publishes; declined and withdrawn unpublish at once. Says nothing about photos. 409 nothing_to_withdraw. ${LISTING} ${WRITE}`, a => svc.recordPermission(a));
export const adminDirectoryArchive = route('post', '/records/:id/archive', `put a listing away (directory_manage): unpublished and out of every list, count and map; nothing is deleted. Body: reason. ${LISTING} ${WRITE}`, a => svc.archive(a), supervisor('post'));
export const adminDirectoryRestore = route('post', '/records/:id/restore', `bring an archived listing back, never published (directory_manage). Body: reason. 409 listing_not_archived. ${LISTING} ${WRITE}`, a => svc.restore(a), supervisor('post'));
export const adminDirectoryOperating = route('post', '/records/:id/operating', `open or closed. Body: operatingStatus = open | temporarily_closed | permanently_closed (also unpublishes), reason. ${LISTING} ${WRITE}`, a => svc.setOperating(a));
export const adminDirectoryVerified = route('post', '/records/:id/verified', `the details were checked today. Body: note (optional). ${LISTING} ${WRITE}`, a => svc.markChecked(a));
export const adminDirectoryHistory = route('get', '/records/:id/history', 'who changed this listing, when, why and what: { items [{ id, at, action, by, reason, changes [{ field, from, to }] }], page, more }. Newest first. ?only = checked (the verification history), page, limit.', a => svc.history(a));

export const adminDirectoryDuplicates = route('get', '/duplicates', 'likely duplicates with at least one listing: { pairs [{ reasons[] same_name_nearby (≤ 300 m) | same_name_same_city (a map pin is missing) | same_phone | same_address, metres, gyms [2] }] }.', () => svc.duplicates());
export const adminDirectoryNotDuplicate = route('post', '/records/:id/not-duplicate', `remember that another gym is a different one. Body: gymId. ${LISTING} ${WRITE}`, a => svc.notDuplicate(a));
export const adminDirectoryMerge = route('post', '/records/:id/merge',
  `merge this listing into another gym. Body: intoGymId (a listing or a partner; its details do not change), reason. This record is unpublished and points to it, and members' saved favourites move across. Nothing is deleted. Needs directory_manage. 409 target_merged | listing_has_owner. ${LISTING} ${WRITE}`, a => svc.merge(a), supervisor('post'));
export const adminDirectorySeparate = route('post', '/records/:id/separate', `undo a mistaken merge. Body: reason. The record comes back unpublished; favourites stay where they are. Needs directory_manage. 409 listing_not_merged. ${LISTING} ${WRITE}`, a => svc.separate(a), supervisor('post'));

// ── Photos ──────────────────────────────────────────────────────────────────
export const adminDirectoryPhotoAdd = {
  created, method: 'post', path: `${BASE}/records/:id/photos`,
  description: `Admin (GYM_DIRECTORY): add a photo to a draft (any other listing needs directory_manage), at most 5. multipart/form-data: file (JPEG, PNG, WebP or AVIF; an iPhone HEIC photo is refused as heic_not_supported; ≤ 15 MB, ≥ 640 × 400), description, permission = taken_with_permission | supplied_by_gym | licensed, permissionNote (who said yes and when), peopleConfirmed = true. Cleaned (upright, EXIF and GPS removed) and stored in the database, never in the public file storage. → 201 { listing, photoId }. 400 people_confirmation_required | invalid_field | no_file_provided | unsupported_file_type | heic_not_supported | image_too_small; 409 too_many_photos { max }; 413 file_too_large; 429 rate_limited; 503 image_service_busy. ${WRITE}`,
  onGuard: routeGuard('post', [...guards, limitUpload]),
  onRequest: async (req, res) => {
    let parsed;
    try { parsed = await parseMultipartRequest(req, { fileSize: PHOTO_LIMITS.maxBytes + 1, files: 1, fields: 8, parts: 9, fieldSize: 4096 }); } catch { return res.status(400).json({ error: 'invalid_multipart' }); }
    try {
      const body = Object.fromEntries(parsed.fields.map(f => [f.name, f.value]));
      return send(res, await svc.addPhoto({ id: req.params.id, file: parsed.files[0] ?? null, body, actor: req.user }), 201);
    } catch (err) {
      console.error('[gym-directory] photo upload failed:', err?.message);
      return res.status(500).json({ error: 'image_save_failed' });
    }
  },
};
export const adminDirectoryPhotoEdit = route('patch', '/records/:id/photos/:photoId', `change a photo's description or who allowed it (a new permission needs a new permissionNote), or its place (position, 0 = the main photo). ${LISTING} ${WRITE}`, a => svc.editPhoto(a));
export const adminDirectoryPhotoRemove = route('delete', '/records/:id/photos/:photoId', `remove a photo and delete its file. Body: reason. Works on a merged record too. ${LISTING}`, a => svc.removePhoto(a));
export const adminDirectoryPhotoWithdraw = route('post', '/records/:id/photos/:photoId/withdraw', `record that permission for a photo is withdrawn: it is kept with its history but never shown or served again (the file answers 410 photo_withdrawn). Body: reason, saidBy, method (visit|phone|message|email|letter). Anyone in the directory, on any record. ${LISTING}`, a => svc.withdrawPhoto(a));
export const adminDirectoryPhotoReinstate = route('post', '/records/:id/photos/:photoId/reinstate', `a supervisor puts a withdrawn photo back on a new permission. Body: reason, permission, permissionNote (said again). At most 5 photos shown. ${LISTING} ${WRITE}`, a => svc.reinstatePhoto(a));
export const adminDirectoryPhotoFile = {
  created, method: 'get', path: `${BASE}/records/:id/photos/:photoId/file`,
  description: 'Admin (GYM_DIRECTORY): the picture. ?size = large (default) | small. WebP, never cached. 404 photo_not_found.',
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

// ---- Reports and exports (Scope A; docs/gym-directory/30-reporting-and-completeness.md). Supervisors only. ----
export const adminDirectoryTeam = route('get', '/reports/team',
  'directory_manage only: the team report. ?from, to = Tanzania days YYYY-MM-DD, inclusive (default: the 30 days ending today; at most 366). Answers { from, to, days, timezone, people [{ personId, name, added, duplicatesCreated, archivedOfAdded, addedWithGps, checks, gymsChecked, published, publishEvents, ofTheirsPublished, consentGranted, consentDeclined, consentWithdrawn, draftsOpen, consentPending, overdue, avgDaysToPublish, avgCompleteness, lastActivityAt }], totals }. "In the range" figures count what was done between from and to; draftsOpen, consentPending and overdue are as things stand now. 400 invalid_filter { field, reason?: after_to | range_too_long }.',
  a => svc.team(a), supervisor('get'));
export const adminDirectoryResolvedDuplicates = route('get', '/duplicates/resolved',
  'directory_manage only: settled duplicates, newest first: { items [{ id, at, kind = merged | separated | not_duplicate, by, reason, gym { id, name }, other { id, name } }], page, more }. ?page, limit (≤ 100).',
  a => svc.resolvedDuplicates(a), supervisor('get'));
export const adminDirectoryExport = {
  created, method: 'get', path: `${BASE}/exports/:kind`,
  description: 'Admin (GYM_DIRECTORY), directory_manage only: a CSV file (UTF-8 with BOM, Excel-ready, formula-safe) of EVERY matching record, all pages. kind = directory (the list filters: q, view, area, operating, completeness, missing, addedBy, from, to, sort) | incomplete (the same, completeness below 100) | team (from, to). Starts with an "about" block (kind, exported at, by, filters, record count), then the header. Never holds internal notes, owner consent evidence, photo notes or private contacts. Recorded in the audit log (gym_directory_exported). 400 invalid_filter.',
  onGuard: routeGuard('get', [on, requireAuth('admin'), requireAcl('directory_manage')]),
  onRequest: async (req, res) => {
    try {
      const query = { ...(req.query || {}) };
      const result = await svc.exportCsv({ kind: req.params?.kind, query, actor: req.user });
      if (result.error) return send(res, result);
      res.status(200);
      res.setHeader('Content-Type', result.file.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.file.filename}"`);
      res.setHeader('Content-Length', String(result.file.buffer.length));
      res.setHeader('X-Export-Count', String(result.count));
      // The portal is on another origin: it needs these two headers to name the file and show the count.
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Count');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.end(result.file.buffer);
    } catch (err) {
      console.error('[gym-directory] export failed:', err?.message);
      return res.status(500).json({ error: 'gym_directory_failed' });
    }
  },
};
