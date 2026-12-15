// Gym directory · Zanzibar districts and shehias reconciled with the 2022 census (Scope C1; docs/gym-directory/31-zanzibar-reconciliation.md).
// The official file db/data/zanzibar-admin-areas-nbs-2022.json; the districts from the migration; the shehias from the CSV
// loaded by scripts/import-admin-areas.mjs (loaded here if the database does not have them yet). Synthetic gyms, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { users, gyms } from '../src/bootstrap/collections.mjs';
import * as routes from '../functions/gym-directory.mjs';
import { PORTAL_ACL_SCOPES } from '../src/services/portal-user-service.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

const uid = p => `${p}_znz_${randomUUID().slice(0, 8)}`;
const at = '2026-11-01T00:00:00.000Z';
const made = { gyms: [], users: [], areas: [] };
const person = (name, ...aclPermissions) => ({ sub: uid(name), userType: 'admin', portalUser: true, aclPermissions });
const REP = person('rep', 'directory');
const SUPERVISOR = person('sup', 'directory_manage');
const PARTNERS = person('par', 'gyms');
const OWNERS = person('own', 'owners');
const ROOT = { sub: uid('root'), userType: 'admin' };
const OTHERS = person('oth', ...PORTAL_ACL_SCOPES.filter(s => !['directory', 'directory_manage'].includes(s)));
beforeEach(() => { process.env.GYM_DIRECTORY = 'true'; delete process.env.GYM_DIRECTORY_PUBLICATION_BASES; delete process.env.GYM_DIRECTORY_REVERIFY_MONTHS; routes.resetGymDirectoryLimits(); });
after(async () => {
  for (const k of ['GYM_DIRECTORY', 'GYM_DIRECTORY_PUBLICATION_BASES', 'GYM_DIRECTORY_REVERIFY_MONTHS']) delete process.env[k];
  await db('Gym').whereIn('id', made.gyms).update({ mergedIntoGymId: null });
  await db('OrgMembership').whereIn('gymId', made.gyms).del();
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made.gyms).del();
  await db('User').whereIn('id', made.users).del();
  await db('AdminArea').whereIn('id', made.areas).del();
});

const res = () => ({ statusCode: 200, headers: {}, body: null, status(c) { this.statusCode = c; return this; }, setHeader(k, v) { this.headers[k] = v; }, json(b) { this.body = b; return this; }, end(b) { this.body = b; return this; } });
async function call(route, as, { id, params = { id }, body = {}, query = {} } = {}) {
  const req = { method: route.method.toUpperCase(), headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params, body, query };
  const out = res();
  for (const g of guardList(route.onGuard ?? ((_q, _s, n) => n()))) { let ok = false; await g(req, out, () => { ok = true; }); if (!ok) return out; }
  await route.onRequest(req, out);
  return out;
}
const must = (out, status = 200) => { assert.equal(out.statusCode, status, JSON.stringify(out.body)); return out.body; };
const refused = (out, status, error, extra = {}) => { assert.deepEqual([out.statusCode, out.body?.error], [status, error], JSON.stringify(out.body)); for (const [k, v] of Object.entries(extra)) assert.deepEqual(out.body[k], v, k); };
const noRole = (out, requiredScope) => refused(out, 403, 'acl_forbidden', { requiredScope });
async function listing(body = {}, as = REP) {
  const { listing: l } = must(await call(routes.adminDirectoryCreate, as, { body: { name: `Listing ${uid('n')}`, infoSource: 'staff visit', ...body } }), 201);
  made.gyms.push(l.id);
  return l;
}
async function partner(extra = {}) {
  const id = uid('gym'); made.gyms.push(id);
  await gyms.insertAsync({ id, name: `Partner ${id}`, tier: 'standard', location: '', status: 'active', venueType: 'physical', accessMode: 'paid_visit', ratePerDay: 5000, perVisitRate: 5000, createdAt: at, updatedAt: at, ...extra });
  return id;
}
async function owner(extra = {}) {
  const id = uid('usr'); made.users.push(id);
  await users.insertAsync({ id, userType: 'gym_operator', displayName: 'P2C', email: `${id}@p2.test`, accountStatus: 'active', createdAt: at, updatedAt: at, ...extra });
  return id;
}

const row = id => db('Gym').where({ id }).first();
const overview = async () => must(await call(routes.adminDirectoryOverview, REP));
const region = (o, name) => o.coverage.regions.find(r => r.name === name);
const district = (o, id) => o.coverage.districts.find(d => d.id === id);

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const OFFICIAL = JSON.parse(readFileSync(new URL('../db/data/zanzibar-admin-areas-nbs-2022.json', import.meta.url), 'utf8'));
const CSV = new URL('../db/data/zanzibar-shehia-nbs-2022.csv', import.meta.url).pathname;
const DISTRICT = { 'Kaskazini A': 'tzd-unguja-north-kaskazini-a', 'Kaskazini B': 'tzd-unguja-north-kaskazini-b', Kati: 'tzd-unguja-south-kati', Kusini: 'tzd-unguja-south-kusini',
  Mjini: 'tzd-mjini-magharibi-zanzibar-city', 'Magharibi A': 'tzd-mjini-magharibi-magharibi-a', 'Magharibi B': 'tzd-mjini-magharibi-magharibi-b',
  Wete: 'tzd-pemba-north-wete', Micheweni: 'tzd-pemba-north-micheweni', 'Chake Chake': 'tzd-pemba-south-chake-chake', Mkoani: 'tzd-pemba-south-mkoani' };
const REGION = { 'Kaskazini Unguja': 'tzr-unguja-north', 'Kusini Unguja': 'tzr-unguja-south', 'Mjini Magharibi': 'tzr-mjini-magharibi', 'Kaskazini Pemba': 'tzr-pemba-north', 'Kusini Pemba': 'tzr-pemba-south' };
const WEST = 'tzd-mjini-magharibi-zanzibar-west';

test('Z-00 the shehias are loaded from the official file (only adds; a second run adds nothing)', async () => {
  const dbName = new URL(process.env.DATABASE_URL_CI || process.env.DATABASE_URL).pathname.slice(1);
  const run = (...extra) => execFileSync(process.execPath, ['scripts/import-admin-areas.mjs', `--file=${CSV}`, `--expect-db=${dbName}`, ...extra], { encoding: 'utf8' });
  if ((await db('AdminArea').where({ level: 'shehia', source: 'nbs-2022-phc-admin-units-vol1c' }).count({ n: '*' }).first()).n < 388) run('--apply');
  assert.match(run(), /388 rows: 0 to add, 388 already there, 0 problems/);
});

test('Z-01 the official file is whole: 5 regions, 11 councils, 388 shehias, and each council adds up to its printed total', () => {
  assert.equal(new Set(OFFICIAL.councils.map(c => c.region)).size, 5);
  assert.equal(OFFICIAL.councils.length, 11);
  assert.equal(OFFICIAL.councils.reduce((n, c) => n + c.shehia.length, 0), 388);
  for (const c of OFFICIAL.councils) {
    assert.equal(c.shehia.reduce((n, s) => n + s.population2022, 0), c.population2022, c.council);
    assert.deepEqual(c.shehia.map(s => s.no), c.shehia.map((_, i) => i + 1), `${c.council}: numbered 1..n`);
  }
  assert.equal(OFFICIAL.councils.reduce((n, c) => n + c.population2022, 0), 1889773, 'the report total for Tanzania Zanzibar');
});

test('Z-02 the database matches the census: every council a district in the right region, every shehia under its council', async () => {
  const areas = await db('AdminArea').where({ zone: 'zanzibar' });
  const byId = new Map(areas.map(a => [a.id, a]));
  const live = areas.filter(a => a.level === 'district' && a.active);
  assert.deepEqual(live.map(d => d.id).sort(), Object.values(DISTRICT).sort(), 'exactly the 11 councils are in use');
  for (const c of OFFICIAL.councils) {
    const d = byId.get(DISTRICT[c.council]);
    assert.equal(d.parentId, REGION[c.region], `${c.council} is in ${c.region}`);
    assert.equal(d.source, 'nbs-2022-phc-admin-units-vol1c');
    const held = areas.filter(a => a.level === 'shehia' && a.parentId === d.id && a.active).map(a => a.name).sort();
    assert.deepEqual(held, c.shehia.map(s => s.name).sort(), `${c.council} shehias`);
  }
  assert.ok(areas.filter(a => a.level === 'region').every(r => r.source === 'nbs-2022-phc-admin-units-vol1c'));
  assert.equal(byId.get('tzd-mjini-magharibi-zanzibar-city').nameSw, 'Mjini');
  // The old district is kept, retired, for the gyms that still have it.
  assert.deepEqual([byId.get(WEST).active, byId.get(WEST).source], [false, 'districts-of-tanzania-2021-unverified']);
  // The links to the promotion areas are unchanged.
  assert.deepEqual((await db('AdminAreaGeoLink').where({ regionId: 'tzr-mjini-magharibi' }).orderBy('geoAreaId')).map(l => [l.geoAreaId, l.districtId]),
    [['tz-znz-city', 'tzd-mjini-magharibi-zanzibar-city'], ['tz-znz-stone-town', 'tzd-mjini-magharibi-zanzibar-city']]);
});

test('Z-03 a gym left in the retired "Zanzibar West" keeps it on every edit, is never moved, and it cannot be chosen again', async () => {
  const l = await listing({ adminDistrictId: 'tzd-mjini-magharibi-magharibi-a' });
  // As if it had been recorded before the reconciliation.
  await db('Gym').where({ id: l.id }).update({ adminDistrictId: WEST });
  const before = must(await call(routes.adminDirectoryGet, REP, { id: l.id })).listing;
  const g = must(await call(routes.adminDirectoryEdit, REP, { id: l.id, body: { version: before.version, description: 'edited' } })).listing;
  assert.deepEqual([g.adminRegionId, g.adminDistrictId, g.area.district], ['tzr-mjini-magharibi', WEST, 'Zanzibar West']);
  assert.equal((await row(l.id)).adminDistrictId, WEST);
  // The list names it, and says it is retired.
  const page = must(await call(routes.adminDirectoryList, REP, { query: { q: l.name } }));
  assert.equal(page.items[0].area.district, 'Zanzibar West');
  assert.equal(page.areas.find(a => a.id === WEST)?.retired, true);
  assert.equal(page.areas.find(a => a.id === 'tzd-mjini-magharibi-magharibi-a')?.retired, undefined);
  // Nobody can newly choose it, on a new listing or an edit.
  refused(await call(routes.adminDirectoryCreate, REP, { body: { name: `Listing ${uid('n')}`, infoSource: 'staff visit', adminDistrictId: WEST } }), 400, 'invalid_field', { field: 'adminDistrictId', reason: 'retired_area' });
  const other = await listing({ adminDistrictId: 'tzd-mjini-magharibi-magharibi-b' });
  refused(await call(routes.adminDirectoryEdit, REP, { id: other.id, body: { version: other.version, adminDistrictId: WEST } }), 400, 'invalid_field', { field: 'adminDistrictId', reason: 'retired_area' });
  // Choosing one of the two new districts moves it on.
  const moved = must(await call(routes.adminDirectoryEdit, REP, { id: l.id, body: { version: g.version, adminDistrictId: 'tzd-mjini-magharibi-magharibi-b' } })).listing;
  assert.equal(moved.area.district, 'Magharibi B');
});

test('Z-04 a shehia from the official file can be chosen; it fills the district and region', async () => {
  const s = await db('AdminArea').where({ level: 'shehia', parentId: 'tzd-mjini-magharibi-magharibi-a', name: 'Bububu' }).first();
  assert.ok(s, 'Bububu is a shehia of Magharibi A');
  const l = await listing({ adminWardId: s.id });
  assert.deepEqual([l.area.region, l.area.district, l.area.ward, l.area.wardLevel], ['Mjini Magharibi', 'Magharibi A', 'Bububu', 'shehia']);
  const list = must(await call(routes.adminDirectoryAreas, REP, { query: { parent: 'tzd-mjini-magharibi-magharibi-a' } }));
  assert.equal(list.areas.length, 31);
  // A retired district offers no shehias to choose from.
  refused(await call(routes.adminDirectoryAreas, REP, { query: { parent: WEST } }), 400, 'invalid_filter', { field: 'parent' });
});
