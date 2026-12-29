// Gym directory Phase 8 · many draft listings from one file (GYM_IMPORT; docs/gym-import.md). Through the real routes and
// guards, on the CI database. Synthetic data, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import FormData from 'form-data';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { placeFinder, readHeader, readRow } from '../src/shared/gym-import-rules.mjs';
import * as directory from '../functions/gym-directory.mjs';
import * as imports from '../functions/gym-import.mjs';

const uid = p => `${p}_gi_${randomUUID().slice(0, 8)}`;
const letters = () => randomUUID().replace(/[^a-f]/g, '').slice(0, 6) + String.fromCharCode(...Array.from({ length: 4 }, () => 97 + Math.floor(Math.random() * 26)));
const TAG = `Import ${letters()}`;
const PHONE = `0711 ${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
const staff = (name, ...aclPermissions) => ({ sub: uid(name), userType: 'admin', portalUser: true, aclPermissions });
const REP = staff('rep', 'directory'); const SUPERVISOR = staff('sup', 'directory_manage'); const OUTSIDER = staff('oth', 'gyms');
const FLAGS = ['GYM_DIRECTORY', 'GYM_IMPORT'];

beforeEach(() => { for (const f of FLAGS) process.env[f] = 'true'; directory.resetGymDirectoryLimits(); imports.resetGymImportLimits(); });
after(async () => {
  for (const f of FLAGS) delete process.env[f];
  await db('GymImport').where({ createdBy: SUPERVISOR.sub }).del();
  await db('Gym').where('name', 'like', `${TAG}%`).del();
});

const res = () => ({ statusCode: 200, headers: {}, body: null, status(c) { this.statusCode = c; return this; }, set(k, v) { this.headers[k] = v; return this; }, setHeader(k, v) { this.headers[k] = v; }, json(b) { this.body = b; return this; }, end(b) { this.body = b; return this; } });
async function through(route, req) {
  const out = res();
  for (const g of guardList(route.onGuard)) { let ok = false; await g(req, out, () => { ok = true; }); if (!ok) return out; }
  await route.onRequest(req, out);
  return out;
}
const bearer = as => (as ? { authorization: `Bearer ${sign(as)}` } : {});
const call = (route, as, { id, params = { id }, body = {}, query = {} } = {}) => through(route, { method: route.method.toUpperCase(), headers: bearer(as), params, body, query });
function upload(csv, { as = SUPERVISOR, infoSource = 'List from the gym association', fileName = 'gyms.csv' } = {}) {
  const form = new FormData();
  if (infoSource) form.append('infoSource', infoSource);
  if (csv !== null) form.append('file', Buffer.from(csv), { filename: fileName, contentType: 'text/csv' });
  return through(imports.adminGymImportCheck, Object.assign(Readable.from([form.getBuffer()]), { method: 'POST', headers: { ...form.getHeaders(), ...bearer(as) }, params: {}, query: {}, body: {} }));
}
const must = (out, status = 200) => { assert.equal(out.statusCode, status, JSON.stringify(out.body)); return out.body; };
const refused = (out, status, error) => assert.deepEqual([out.statusCode, out.body?.error], [status, error], JSON.stringify(out.body));
const lines = async (id, query = {}) => must(await call(imports.adminGymImport, SUPERVISOR, { id, query })).rows;
const run = id => call(imports.adminGymImportRun, SUPERVISOR, { id });
const undo = (id, reason = 'wrong file') => call(imports.adminGymImportUndo, SUPERVISOR, { id, body: { reason } });
const mine = () => db('Gym').where('name', 'like', `${TAG}%`);
const csv = (header, ...rows) => [header, ...rows].join('\n');

test('GI-01 off until both switches are on; supervisors only', async () => {
  const routes = Object.values(imports).filter(r => r?.path);
  assert.equal(routes.length, 5);
  for (const r of routes) {
    assert.equal((await call(r, null, { id: 'x' })).statusCode, 401);
    for (const as of [REP, OUTSIDER, { sub: uid('mem'), userType: 'member' }]) assert.equal((await call(r, as, { id: 'x' })).statusCode, 403);
  }
  for (const f of FLAGS) {
    for (const x of FLAGS) process.env[x] = 'true';
    delete process.env[f];
    for (const r of routes) refused(await call(r, SUPERVISOR, { id: 'x' }), 404, 'feature_disabled');
  }
});

test('GI-02 what a line may hold (no database)', () => {
  const find = placeFinder([
    { id: 'r1', level: 'region', name: 'Dar es Salaam', nameSw: null, parentId: null }, { id: 'r2', level: 'region', name: 'Arusha', nameSw: null, parentId: null },
    { id: 'd1', level: 'district', name: 'Kinondoni', nameSw: null, parentId: 'r1' }, { id: 'd2', level: 'district', name: 'Arusha City', nameSw: null, parentId: 'r2' },
    { id: 'w1', level: 'ward', name: 'Mwananyamala', nameSw: null, parentId: 'd1' }, { id: 'w2', level: 'shehia', name: 'Kati', nameSw: null, parentId: 'd2' },
  ]);
  const { columns } = readHeader(['Gym name', 'Mkoa', 'Wilaya', 'Kata', 'Simu', 'Latitude', 'Longitude', 'Opens', 'Closes', 'Amenities', 'Price']);
  assert.deepEqual(columns, ['name', 'region', 'district', 'ward', 'phone', 'latitude', 'longitude', 'opens', 'closes', 'amenities', null]);
  const read = cells => readRow(cells, columns, { find, infoSource: 'a list' });
  const { body } = read(['Baobab', 'DAR ES SALAAM', 'Kinondoni District', 'mwananyamala', '0712345678', '-6,79', '39.25', '5:30', '22:00', 'Showers; Parking', '50000']);
  assert.deepEqual([body.adminRegionId, body.adminDistrictId, body.adminWardId, body.publicPhone, body.coordinates, body.operatingHours.sun, body.amenities, body.infoSource],
    ['r1', 'd1', 'w1', '0712345678', { lat: -6.79, lng: 39.25 }, { open: '05:30', close: '22:00' }, ['Showers', 'Parking'], 'a list']);
  assert.equal('Price' in body || 'price' in body, false);
  const why = (...cells) => { const { error } = read(cells); return [error.field, error.reason]; };
  assert.deepEqual(why(''), ['name', 'required']);
  assert.deepEqual(why('A', 'Nairobi'), ['region', 'unknown_area']);
  assert.deepEqual(why('A', 'Arusha', 'Kinondoni'), ['district', 'unknown_area']);
  assert.deepEqual(why('A', '', '', 'Kati'), ['ward', 'district_needed']);
  assert.deepEqual(why('A', '', '', '', '', '39.25', '-6.79'), ['latitude', 'not_in_tanzania']);
  assert.deepEqual(why('A', '', '', '', '', '', '', '06:00'), ['closes', 'invalid']);
  assert.equal(readHeader(['region']).reason, 'missing_column'); assert.equal(readHeader(['name', 'jina']).reason, 'duplicate_column');
});

test('GI-03 the check touches no gym; adding makes drafts only; the same file is not added twice', async () => {
  const file = csv('name,phone,address,source', `${TAG} One,${PHONE},Plot 1 First Road,`, `${TAG} Two,,,Their own page`, ',0711000002,,', `${TAG} Three,12,,`, `${TAG} one,,,`);
  const { import: b } = must(await upload(file), 201);
  assert.deepEqual([b.status, b.counts.ready, b.counts.error, b.counts.duplicate], ['checked', 2, 2, 1]);
  assert.equal((await mine()).length, 0);
  const rows = await lines(b.id);
  assert.deepEqual(rows.map(r => [r.rowNo, r.outcome]), [[2, 'ready'], [3, 'ready'], [4, 'error'], [5, 'error'], [6, 'duplicate']]);
  assert.deepEqual([rows[2].detail.field, rows[3].detail.field, rows[4].detail.matches[0].rowNo], ['name', 'publicPhone', 2]);
  // Checked again: replaces the earlier check.
  const again = must(await upload(file), 201).import;
  refused(await call(imports.adminGymImport, SUPERVISOR, { id: b.id }), 404, 'import_not_found');
  const done = must(await run(again.id));
  assert.deepEqual([done.left, done.import.status, done.import.counts.added], [0, 'added', 2]);
  const gyms = await mine();
  assert.deepEqual([...new Set(gyms.map(g => [g.listingVisibility, g.commercialStatus, g.ownershipStatus, g.tier, g.verified].join()))], ['draft,none,unclaimed,,false']);
  assert.deepEqual(gyms.map(g => g.infoSource).sort(), ['List from the gym association', 'Their own page']);
  assert.equal((await db('GymPublicationPermission').whereIn('gymId', gyms.map(g => g.id))).length, 0);
  refused(await run(again.id), 409, 'import_closed'); refused(await upload(file), 409, 'already_imported');
  // A changed file with the same gyms adds nothing new.
  const next = must(await upload(`${file}\n`), 201).import;
  assert.deepEqual([next.counts.ready, next.counts.duplicate], [0, 3]);
  assert.equal(must(await run(next.id)).import.counts.added, 0); assert.equal((await mine()).length, 2);
});

test('GI-04 undo archives what nobody touched, keeps the rest, and lets a corrected file in', async () => {
  const file = csv('name', `${TAG} Undo A`, `${TAG} Undo B`);
  const { import: b } = must(await upload(file), 201); must(await run(b.id));
  const [a] = await db('Gym').where({ name: `${TAG} Undo A` });
  must(await call(directory.adminDirectoryVerified, REP, { id: a.id }));
  refused(await undo(b.id, ' '), 400, 'reason_required');
  const u = must(await undo(b.id)).import;
  assert.deepEqual([u.status, u.counts.undone, u.counts.kept, u.undoReason], ['undone', 1, 1, 'wrong file']);
  const rows = await db('Gym').where('name', 'like', `${TAG} Undo%`).orderBy('name');
  assert.deepEqual(rows.map(g => Boolean(g.archivedAt)), [false, true]);
  refused(await undo(b.id), 409, 'import_closed');
  const c = must(await upload(file), 201).import; assert.deepEqual([c.counts.ready, c.counts.duplicate], [1, 1]);
  assert.equal(must(await run(c.id)).import.counts.added, 1);
  assert.equal((await db('Gym').where({ name: `${TAG} Undo B` })).length, 2); // the archived one stays, archived
});

test('GI-05 a cut-off run goes on without a second gym; one person at a time', async () => {
  const { import: b } = must(await upload(csv('name', ...Array.from({ length: 27 }, (_, i) => `${TAG} Many ${String.fromCharCode(97 + i % 26)}${i > 25 ? 'x' : ''}q`))), 201);
  await db('GymImport').where({ id: b.id }).update({ status: 'adding', busyUntil: new Date(Date.now() + 60_000) });
  refused(await run(b.id), 409, 'import_busy'); refused(await undo(b.id), 409, 'import_busy');
  await db('GymImport').where({ id: b.id }).update({ busyUntil: null });
  assert.equal(must(await run(b.id)).left, 2);
  // As if the first line's answer was never written down.
  await db('GymImportRow').where({ importId: b.id, rowNo: 2 }).update({ outcome: 'ready', gymId: null });
  assert.equal(must(await run(b.id)).left, 0);
  assert.equal((await db('Gym').where('name', 'like', `${TAG} Many%`)).length, 27);
});

test('GI-06 files that are not a list of gyms are refused; a thousand lines are checked in one go', async () => {
  refused(await upload(null), 400, 'no_file_provided'); refused(await upload('name\nA', { infoSource: '' }), 400, 'invalid_field');
  refused(await upload('PK\u0003\u0004'), 415, 'unsupported_file_type'); refused(await upload('region\nArusha'), 400, 'header_invalid'); refused(await upload('name\n'), 400, 'empty_file');
  const word = i => [...String(i)].map(d => 'abcdefghij'[d]).join('');
  const big = n => csv('name,region', ...Array.from({ length: n }, (_, i) => `${TAG} Big ${word(i)}q,Arusha`));
  refused(await upload(big(1001)), 413, 'too_many_rows');
  const started = Date.now(); const { import: b } = must(await upload(big(1000)), 201);
  assert.equal(b.counts.ready, 1000); assert.ok(Date.now() - started < 15_000);
  assert.equal(must(await call(imports.adminGymImport, SUPERVISOR, { id: b.id, query: { page: 20 } })).rows.length, 50);
  assert.ok(must(await call(imports.adminGymImports, SUPERVISOR)).imports.some(x => x.id === b.id));
});
