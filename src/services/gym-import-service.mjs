// Gym directory Phase 8 · many draft listings from one file (GYM_IMPORT, off by default; docs/gym-import.md).
//   check   reads the file and says, line by line, what would happen. No gym is touched.
//   run     adds the ready lines, a few at a time (the portal calls it until `left` is 0). Always drafts, through the
//           directory's own create, so every rule of a listing typed by hand holds here too. Nothing is ever published, and
//           no owner's permission is recorded: that stays one gym at a time.
//   undo    archives the drafts this file made and nobody has touched since. Anything changed, published or claimed stays.
// A line that may be a gym FitFlex already has is never added: it is shown with the gym it looks like, to be settled by hand.
// Supervisors only (directory_manage), checked here as well as on the routes.
import { createHash, randomUUID } from 'node:crypto';
import { parseCsv } from '../shared/csv-parse.mjs';
import { COMMERCIAL, LISTING, OWNERSHIP } from '../shared/gym-state.mjs';
import { DIRECTORY_MANAGE, mayManageListings, needsScope } from '../shared/directory-access.mjs';
import { readListing } from '../shared/gym-directory-rules.mjs';
import { IMPORT_LIMITS, placeFinder, readHeader, readRow } from '../shared/gym-import-rules.mjs';
import { cleanReason } from '../shared/admin-reason.mjs';
import { readCsvBytes, safeFilename } from './vendor-import-service.mjs';

const PER_RUN = 25; const PAGE = 50; const BUSY_MS = 120_000; const MATCHES_SHOWN = 5;
export const IMPORT_OUTCOMES = Object.freeze(['ready', 'duplicate', 'error', 'added', 'undone', 'kept']);
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const iso = v => (v ? new Date(v).toISOString() : null);
const matches = found => found.slice(0, MATCHES_SHOWN).map(({ gym, why }) => ({ ...(gym.rowNo ? { rowNo: gym.rowNo } : { id: gym.id }), name: gym.name, reasons: why.reasons }));

export function createGymImportService({ db, gyms = null, directory, enabled = () => false, now = () => new Date() }) {
  const no = actor => (!enabled() ? fail('feature_disabled', 404) : mayManageListings(actor) ? null : needsScope(DIRECTORY_MANAGE));
  const audit = (q, actor, action, target, after, reason = null) => q('AuditLog').insert({ id: randomUUID(), at: now(), actor: actor.sub, action, target, after: JSON.stringify(after), reason });

  async function countsOf(ids) {
    const rows = ids.length ? await db('GymImportRow').whereIn('importId', ids).groupBy('importId', 'outcome').select('importId', 'outcome').count({ n: '*' }) : [];
    return id => Object.fromEntries(IMPORT_OUTCOMES.map(o => [o, Number(rows.find(r => r.importId === id && r.outcome === o)?.n ?? 0)]));
  }
  const view = (b, counts, by) => ({ id: b.id, fileName: b.fileName, infoSource: b.infoSource, status: b.status, createdBy: by ?? null, createdAt: iso(b.createdAt), finishedAt: iso(b.finishedAt), undoneAt: iso(b.undoneAt), undoReason: b.undoReason ?? null, counts });
  async function oneView(id) {
    const b = await db('GymImport as b').leftJoin('User as u', 'u.id', 'b.createdBy').where('b.id', id).first('b.*', 'u.displayName as by');
    return view(b, (await countsOf([id]))(id), b.by);
  }
  const load = id => db('GymImport').where({ id: String(id) }).first();
  /** Drafts from an import that was undone are not duplicates of a corrected file. */
  const undoneGyms = () => db('GymImportRow as r').join('Gym as g', 'g.id', 'r.gymId').where({ 'r.outcome': 'undone' }).whereNotNull('g.archivedAt').pluck('r.gymId');

  async function check({ file, body = {}, actor }) {
    const refused = no(actor);
    if (refused) return refused;
    if (!file?.buffer) return fail('no_file_provided', 400);
    if (file.truncated || file.buffer.length > IMPORT_LIMITS.maxBytes) return fail('file_too_large', 413, { maxBytes: IMPORT_LIMITS.maxBytes });
    const infoSource = typeof body.infoSource === 'string' ? body.infoSource.trim() : '';
    if (!infoSource || infoSource.length > 300) return fail('invalid_field', 400, { field: 'infoSource', reason: infoSource ? 'too_long' : 'required' });
    const bytes = readCsvBytes(file.buffer);
    if (bytes.error) return bytes;
    const parsed = parseCsv(bytes.text, IMPORT_LIMITS);
    if (parsed.error) return parsed;
    const head = readHeader(parsed.header);
    if (head.error) return head;
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const same = await db('GymImport').where({ sha256 }).whereIn('status', ['adding', 'added']).first('id');
    if (same) return fail('already_imported', 409, { importId: same.id });

    const places = await db('AdminArea').where({ active: true }).select('id', 'level', 'name', 'nameSw', 'parentId', 'active');
    const areas = new Map(places.map(a => [a.id, a])); const find = placeFinder(places);
    const known = await directory.duplicateFinder({ excluding: await undoneGyms() });
    const rows = parsed.rows.map(({ rowNo, cells }) => {
      const read = readRow(cells, head.columns, { find, infoSource });
      const name = (cells[head.columns.indexOf('name')] ?? '').trim().slice(0, 160) || null;
      if (read.error) return { rowNo, name, outcome: 'error', detail: read.error };
      const listing = readListing(read.body, { areas });
      if (listing.error) return { rowNo, name, outcome: 'error', detail: { field: listing.field ?? null, reason: listing.reason ?? 'invalid' } };
      const found = known.find(listing.fields);
      if (found.length) return { rowNo, name, outcome: 'duplicate', detail: { matches: matches(found) }, fields: read.body };
      known.add({ ...listing.fields, rowNo }); // a later line for the same gym is shown against this one
      return { rowNo, name, outcome: 'ready', fields: read.body };
    });
    const id = `gim_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    await db.transaction(async (q) => {
      await q('GymImport').where({ sha256, status: 'checked' }).del(); // the same file checked again replaces the earlier check
      await q('GymImport').insert({ id, fileName: safeFilename(file.filename), sha256, infoSource, createdBy: actor.sub, createdAt: now() });
      await q.batchInsert('GymImportRow', rows.map(r => ({ importId: id, rowNo: r.rowNo, name: r.name, fields: JSON.stringify(r.fields ?? {}), outcome: r.outcome, detail: r.detail ? JSON.stringify(r.detail) : null })), 200);
    });
    return { import: await oneView(id), ignoredColumns: head.ignored };
  }

  async function list({ query = {}, actor }) {
    const refused = no(actor);
    if (refused) return refused;
    const page = Math.max(Number.parseInt(query.page, 10) || 1, 1); const limit = 20;
    const [rows, [{ n }]] = await Promise.all([
      db('GymImport as b').leftJoin('User as u', 'u.id', 'b.createdBy').orderBy('b.createdAt', 'desc').orderBy('b.id').limit(limit).offset((page - 1) * limit).select('b.*', 'u.displayName as by'),
      db('GymImport').count({ n: '*' }),
    ]);
    const counts = await countsOf(rows.map(b => b.id));
    return { imports: rows.map(b => view(b, counts(b.id), b.by)), total: Number(n), page, limit };
  }
  async function get({ id, query = {}, actor }) {
    const refused = no(actor);
    if (refused) return refused;
    if (!await load(id)) return fail('import_not_found', 404);
    if (query.outcome && !IMPORT_OUTCOMES.includes(String(query.outcome))) return fail('invalid_filter', 400, { field: 'outcome', allowed: IMPORT_OUTCOMES });
    const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
    const base = () => db('GymImportRow').where({ importId: String(id) }).modify(b => { if (query.outcome) b.where({ outcome: String(query.outcome) }); });
    const [rows, [{ n }]] = await Promise.all([base().orderBy('rowNo').limit(PAGE).offset((page - 1) * PAGE), base().count({ n: '*' })]);
    return { import: await oneView(String(id)), rows: rows.map(r => ({ rowNo: r.rowNo, name: r.name, outcome: r.outcome, detail: r.detail ?? null, gymId: r.gymId })), total: Number(n), page, limit: PAGE };
  }

  async function run({ id, actor }) {
    const refused = no(actor);
    if (refused) return refused;
    const key = String(id); const at = now();
    // One person at a time; a run that died is free again after BUSY_MS.
    let mine;
    try {
      [mine] = await db('GymImport').where({ id: key }).whereIn('status', ['checked', 'adding']).where(b => b.whereNull('busyUntil').orWhere('busyUntil', '<', at))
        .update({ status: 'adding', busyUntil: new Date(+at + BUSY_MS) }).returning('*');
    } catch (err) {
      if (err?.code !== '23505') throw err;
      return fail('already_imported', 409);
    }
    if (!mine) {
      const b = await load(key);
      return !b ? fail('import_not_found', 404) : ['added', 'undone'].includes(b.status) ? fail('import_closed', 409, { importStatus: b.status }) : fail('import_busy', 409);
    }
    const actorId = actor.sub;
    try {
      const rows = await db('GymImportRow').where({ importId: key, outcome: 'ready' }).orderBy('rowNo').limit(PER_RUN);
      const ignoring = await undoneGyms();
      for (const r of rows) {
        // requestId: a line whose first try was cut off answers with the draft it already made.
        const out = await directory.create({ body: { ...r.fields, requestId: `${key}-${r.rowNo}` }, actor, imported: { importId: key, ignoring } });
        const patch = !out.error ? { outcome: 'added', gymId: out.listing.id, gymVersion: out.listing.version, detail: null }
          : out.error === 'possible_duplicate' ? { outcome: 'duplicate', detail: JSON.stringify({ matches: out.matches.slice(0, MATCHES_SHOWN).map(m => ({ id: m.id, name: m.name, reasons: m.reasons })) }) }
            : { outcome: 'error', detail: JSON.stringify({ field: out.field ?? null, reason: out.reason ?? out.error }) };
        await db('GymImportRow').where({ importId: key, rowNo: r.rowNo }).update(patch);
      }
      const [{ n }] = await db('GymImportRow').where({ importId: key, outcome: 'ready' }).count({ n: '*' });
      const left = Number(n);
      if (!left) {
        await db('GymImport').where({ id: key }).update({ status: 'added', finishedAt: now() });
        await audit(db, actor, 'gym_import_added', key, { added: (await countsOf([key]))(key).added, by: actorId });
      }
      return { import: await oneView(key), left };
    } finally {
      await db('GymImport').where({ id: key }).update({ busyUntil: null });
    }
  }

  async function undo({ id, body = {}, actor }) {
    const refused = no(actor);
    if (refused) return refused;
    const reason = cleanReason(body.reason);
    if (!reason) return fail('reason_required', 400);
    const key = String(id); const at = now();
    const result = await db.transaction(async (q) => {
      const b = await q('GymImport').where({ id: key }).forUpdate().first();
      if (!b) return fail('import_not_found', 404);
      if (b.busyUntil && new Date(b.busyUntil) > at) return fail('import_busy', 409);
      if (!['adding', 'added'].includes(b.status)) return fail('import_closed', 409, { importStatus: b.status });
      const rows = await q('GymImportRow').where({ importId: key, outcome: 'added' }).whereNotNull('gymId').pluck('gymId');
      // Untouched since: every change to a listing moves updatedAt.
      const gone = await q('Gym').whereIn('id', rows).where({ commercialStatus: COMMERCIAL.NONE, listingVisibility: LISTING.DRAFT, ownershipStatus: OWNERSHIP.UNCLAIMED })
        .whereNull('archivedAt').whereNull('mergedIntoGymId')
        .whereExists(q('GymImportRow as r').where('r.importId', key).whereRaw(`r."gymId" = "Gym".id AND r."gymVersion" = date_trunc('milliseconds', "Gym"."updatedAt")`))
        .whereNotExists(q('GymPublicationPermission as p').whereRaw('p."gymId" = "Gym".id')).whereNotExists(q('GymListingPhoto as f').whereRaw('f."gymId" = "Gym".id'))
        .update({ archivedAt: at, archivedBy: actor.sub, archiveReason: reason, updatedAt: at }).returning(['id']);
      const ids = gone.map(g => g.id);
      if (ids.length) {
        await q('GymImportRow').where({ importId: key }).whereIn('gymId', ids).update({ outcome: 'undone' });
        await q.batchInsert('AuditLog', ids.map(g => ({ id: randomUUID(), at, actor: actor.sub, action: 'gym_directory_archived', target: g, before: JSON.stringify({ listingVisibility: LISTING.DRAFT }), after: JSON.stringify({ listingVisibility: LISTING.DRAFT, importId: key }), reason })), 200);
      }
      await q('GymImportRow').where({ importId: key, outcome: 'added' }).update({ outcome: 'kept' });
      await q('GymImport').where({ id: key }).update({ status: 'undone', undoneAt: at, undoneBy: actor.sub, undoReason: reason });
      await audit(q, actor, 'gym_import_undone', key, { archived: ids.length, kept: rows.length - ids.length }, reason);
      return { ids };
    });
    if (result.error) return result;
    for (const g of result.ids) await gyms?.refreshByIdAsync?.(g);
    return { import: await oneView(key) };
  }

  return { check, list, get, run, undo };
}
