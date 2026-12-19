// Gym directory national coverage (docs/gym-directory/23-national-areas.md): the directory's own areas for all 31 regions,
// separate from the promotion and shop areas ("GeoArea"); wards and shehias below districts; older gyms placed by the link.
// Through the real routes and guards, on the CI database. Synthetic data, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { users, gyms } from '../src/bootstrap/collections.mjs';
import * as routes from '../functions/gym-directory.mjs';
import { PORTAL_ACL_SCOPES } from '../src/services/portal-user-service.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

const uid = p => `${p}_nat_${randomUUID().slice(0, 8)}`;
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

test('N-01 all 31 regions and their districts are there, apart from the promotion and shop areas', async () => {
  const rows = await db('AdminArea').whereIn('level', ['region', 'district']).where({ active: true });
  const regions = rows.filter(r => r.level === 'region'); const districts = rows.filter(r => r.level === 'district');
  assert.deepEqual([regions.length, regions.filter(r => r.zone === 'mainland').length, regions.filter(r => r.zone === 'zanzibar').length], [31, 26, 5]);
  assert.ok(districts.length >= 193);
  const ids = new Set(regions.map(r => r.id));
  assert.ok(districts.every(d => ids.has(d.parentId)), 'every district is in a region');
  for (const name of ['Kagera', 'Mjini Magharibi', 'Pemba South', 'Songwe']) assert.ok(regions.some(r => r.name === name), name);
  // Nothing was added to the targeting areas: promotions, shop delivery and discovery still see only their own list.
  const geo = await db('GeoArea').select('id', 'name');
  assert.ok(!geo.some(g => ['Kagera', 'Songwe', 'Pemba South', 'Mjini Magharibi'].includes(g.name)));
  assert.ok(!geo.some(g => g.id.startsWith('tzr-') || g.id.startsWith('tzd-')));
  // The list and the map carry regions and districts (with their zone), never wards.
  const page = must(await call(routes.adminDirectoryList, REP, { query: { limit: 1 } }));
  assert.equal(page.areas.filter(a => a.level === 'region').length, 31);
  assert.ok(page.areas.every(a => ['region', 'district'].includes(a.level) && ['mainland', 'zanzibar'].includes(a.zone)));
});

test('N-02 a listing anywhere in Tanzania: the district sets its region; counts, filters and the map follow', async () => {
  const a = await overview();
  const l = await listing({ name: `Kagera ${uid('k')}`, adminDistrictId: 'tzd-kagera-bukoba-city', neighbourhood: 'Kashai', coordinates: { lat: -1.33, lng: 31.81 } });
  assert.deepEqual([l.area.region, l.area.district, l.area.neighbourhood], ['Kagera', 'Bukoba City', 'Kashai']);
  assert.equal((await row(l.id)).adminRegionId, 'tzr-kagera');
  const b = await overview();
  assert.equal(region(b, 'Kagera').listings - region(a, 'Kagera').listings, 1);
  assert.equal(district(b, 'tzd-kagera-bukoba-city').listings - district(a, 'tzd-kagera-bukoba-city').listings, 1);
  const found = must(await call(routes.adminDirectoryList, REP, { query: { area: 'tzr-kagera', q: l.name } }));
  assert.deepEqual(found.items.map(i => i.id), [l.id]);
  const m = must(await call(routes.adminDirectoryMap, REP)).gyms.find(g => g.id === l.id);
  assert.deepEqual([m.adminRegionId, m.adminDistrictId], ['tzr-kagera', 'tzd-kagera-bukoba-city']);
  // A district in another region is refused; a region alone is enough for Quick Add.
  refused(await call(routes.adminDirectoryCreate, REP, { body: { name: 'X', infoSource: 'y', adminRegionId: 'tzr-mara', adminDistrictId: 'tzd-kagera-bukoba-city' } }), 400, 'invalid_field', { field: 'adminDistrictId', reason: 'not_in_region' });
  const q = must(await call(routes.adminDirectoryCreate, REP, { body: { quick: true, name: `Pemba ${uid('p')}`, adminRegionId: 'tzr-pemba-south', neighbourhood: 'Chake', infoSource: 'Visited', requestId: randomUUID() } }), 201).listing;
  made.gyms.push(q.id);
  assert.deepEqual([q.area.region, q.area.district], ['Pemba South', null]);
});

test('N-03 wards and shehias sit under a district; choosing one fills the district and region', async () => {
  const ward = uid('ward'); const shehia = uid('shehia'); made.areas.push(ward, shehia);
  await db('AdminArea').insert([
    { id: ward, level: 'ward', name: `Ward ${ward}`, parentId: 'tzd-arusha-arusha-city', zone: 'mainland', source: 'spec' },
    { id: shehia, level: 'shehia', name: `Shehia ${shehia}`, parentId: 'tzd-mjini-magharibi-zanzibar-city', zone: 'zanzibar', source: 'spec' },
  ]);
  const wards = must(await call(routes.adminDirectoryAreas, REP, { query: { parent: 'tzd-arusha-arusha-city' } })).areas;
  assert.ok(wards.some(w => w.id === ward && w.level === 'ward'));
  refused(await call(routes.adminDirectoryAreas, REP, { query: { parent: 'tzr-arusha' } }), 400, 'invalid_filter', { field: 'parent' });
  noRole(await call(routes.adminDirectoryAreas, OTHERS, { query: { parent: 'tzd-arusha-arusha-city' } }), 'directory');
  const l = await listing({ adminWardId: shehia });
  assert.deepEqual([l.area.region, l.area.district, l.area.ward, l.area.wardLevel], ['Mjini Magharibi', 'Zanzibar City', `Shehia ${shehia}`, 'shehia']);
  refused(await call(routes.adminDirectoryCreate, REP, { body: { name: 'X', infoSource: 'y', adminWardId: ward, adminDistrictId: 'tzd-mjini-magharibi-zanzibar-city' } }), 400, 'invalid_field', { field: 'adminWardId', reason: 'not_in_district' });
  // Moving the listing to another region clears the ward and district that no longer fit.
  const moved = must(await call(routes.adminDirectoryEdit, REP, { id: l.id, body: { version: l.version, adminRegionId: 'tzr-dodoma' } })).listing;
  assert.deepEqual([moved.area.region, moved.area.district, moved.area.ward], ['Dodoma', null, null]);
});

test('N-04 an older gym with only a targeting area is placed by the link, and nothing on it is changed', async () => {
  const a = await overview();
  const dodoma = await partner({ cityId: 'tz-dodoma-city' });
  const zanzibar = await partner({ regionId: 'tz-znz' }); // "Zanzibar" is five regions: no guess is made
  const b = await overview();
  assert.equal(region(b, 'Dodoma').activePartners - region(a, 'Dodoma').activePartners, 1);
  assert.equal(district(b, 'tzd-dodoma-dodoma-city').activePartners - district(a, 'tzd-dodoma-dodoma-city').activePartners, 1);
  assert.equal(b.coverage.activePartnersWithoutRegion - a.coverage.activePartnersWithoutRegion, 1);
  const stored = await row(dodoma);
  assert.deepEqual([stored.cityId, stored.adminRegionId, stored.adminDistrictId], ['tz-dodoma-city', null, null]);
  assert.equal((await row(zanzibar)).regionId, 'tz-znz');
});
