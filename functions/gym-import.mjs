// Gym directory Phase 8 — many draft listings from one file (docs/gym-import.md).
// Dormant: every route answers 404 feature_disabled until GYM_DIRECTORY and GYM_IMPORT are both on. Supervisors only.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { gymImportService as svc } from '../src/bootstrap/services.mjs';
import { parseMultipartRequest } from '../src/infra/storage-client.mjs';
import { DIRECTORY_MANAGE } from '../src/shared/directory-access.mjs';
import { gymImportOn } from '../src/shared/feature-flags.mjs';
import { COLUMNS, IMPORT_LIMITS } from '../src/shared/gym-import-rules.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { createVendorLimiter, limitOrNull } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
const BASE = '/admin/gym-imports';
const on = (_req, res, next) => (gymImportOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const guards = [on, requireAuth('admin'), requireAcl(DIRECTORY_MANAGE)];
// Checked before the file is read.
const uploads = createVendorLimiter({ perMinute: 10 });
export const resetGymImportLimits = () => uploads.reset();
const limited = (req, res, next) => (limitOrNull(uploads, `user:${req.user?.sub}`, res) ? undefined : next());
function send(res, { error, status, ...rest }, ok = 200) { return error ? res.status(status || 400).json({ error, ...rest }) : res.status(ok).json(rest); }
function failed(res, what, err) { console.error(`[gym-import] ${what} failed:`, err?.message); return res.status(500).json({ error: 'gym_import_failed' }); }
const route = (method, path, description, run) => ({
  created, method, path: `${BASE}${path}`, description: `Admin (GYM_IMPORT), directory_manage: ${description}`, onGuard: routeGuard(method, guards),
  onRequest: async (req, res) => {
    try { return send(res, await run({ id: req.params?.id, body: req.body || {}, query: req.query || {}, actor: req.user })); } catch (err) { return failed(res, `${method} ${path}`, err); }
  },
});
const IMPORT = 'import { id, fileName, infoSource, status: checked | adding | added | undone, createdBy, createdAt, finishedAt, undoneAt, undoReason, counts { ready, duplicate, error, added, undone, kept } }';

export const adminGymImportCheck = {
  created, method: 'post', path: BASE,
  description: `Admin (GYM_IMPORT), directory_manage: check a CSV file (multipart: infoSource, then file). No gym is touched. Columns: ${COLUMNS.join(', ')}; only name is required and the order is free. At most ${IMPORT_LIMITS.maxRows} rows and 2 MB. { ${IMPORT}, ignoredColumns [] }. 400 invalid_field { field: infoSource } | header_invalid { reason, column } | invalid_encoding | empty_file | invalid_csv; 409 already_imported { importId }; 413 file_too_large | too_many_rows; 415 unsupported_file_type; 429 rate_limited.`,
  onGuard: routeGuard('post', [...guards, limited]),
  onRequest: async (req, res) => {
    let parsed;
    try { parsed = await parseMultipartRequest(req, { fileSize: IMPORT_LIMITS.maxBytes + 1, files: 1, fields: 4, parts: 5, fieldSize: 4096 }); } catch { return res.status(400).json({ error: 'invalid_multipart' }); }
    try { return send(res, await svc.check({ file: parsed.files[0] ?? null, body: Object.fromEntries(parsed.fields.map(f => [f.name, f.value])), actor: req.user }), 201); } catch (err) { return failed(res, 'check', err); }
  },
};
export const adminGymImports = route('get', '', `files, newest first. ?page. { imports [${IMPORT}], total, page, limit }.`, a => svc.list(a));
export const adminGymImport = route('get', '/:id', `one file and its lines. ?outcome = ready | duplicate | error | added | undone | kept, page. { ${IMPORT}, rows [{ rowNo, name, outcome, detail, gymId }], total, page, limit }. detail: duplicate { matches [{ id or rowNo, name, reasons }] }; error { field, reason, value? }. 404 import_not_found.`, a => svc.get(a));
export const adminGymImportRun = route('post', '/:id/run', `add the next 25 ready lines as drafts; call again until left is 0. Lines that may be a gym FitFlex already has are never added. { ${IMPORT}, left }. 404 import_not_found; 409 import_busy | import_closed | already_imported.`, a => svc.run(a));
export const adminGymImportUndo = route('post', '/:id/undo', `archive the drafts this file made that nobody has touched since; the others stay (kept). Body: reason. { ${IMPORT} }. 404 import_not_found; 409 import_busy | import_closed.`, a => svc.undo(a));
