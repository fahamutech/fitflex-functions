// Gym directory · Mainland districts checked against the 2022 census (docs/gym-directory/31-zanzibar-reconciliation.md §6).
// The official list db/data/mainland-councils-nbs-2022.csv (NBS volume 1a); the districts from the migrations. Synthetic gyms, removed afterwards.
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

const uid = p => `${p}_nbs_${randomUUID().slice(0, 8)}`;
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

import { readFileSync } from 'node:fs';

const OFFICIAL = readFileSync(new URL('../db/data/mainland-councils-nbs-2022.csv', import.meta.url), 'utf8').trim().split('\n').slice(1)
  .map(l => { const [region, council, population] = l.split(','); return { region, council, population: Number(population) }; });
const RETIRED = 'tzd-mtwara-nanyumbu-urban';
const KIBITI = 'tzd-pwani-kibiti';
const NANYAMBA = 'tzd-mtwara-nanyamba-urban';

test('N-01 the official file is whole: 26 Mainland regions, 184 councils', () => {
  assert.equal(new Set(OFFICIAL.map(c => c.region)).size, 26);
  assert.equal(OFFICIAL.length, 184);
  assert.ok(OFFICIAL.every(c => c.council && c.population > 0));
  assert.ok(OFFICIAL.some(c => c.region === 'Pwani' && c.council === 'Kibiti District'));
  assert.ok(OFFICIAL.some(c => c.region === 'Mtwara' && c.council === 'Nanyamba Town'));
});

test('N-02 every Mainland region has as many districts in use as the census has councils (184 in all; 195 with Zanzibar)', async () => {
  const regions = await db('AdminArea').where({ level: 'region', zone: 'mainland' }).select('id', 'name');
  const live = await db('AdminArea').where({ level: 'district', zone: 'mainland', active: true }).select('id', 'parentId');
  assert.equal(regions.length, 26);
  for (const r of regions) {
    const official = OFFICIAL.filter(c => c.region === r.name).length;
    assert.ok(official > 0, `${r.name} is a census region`);
    assert.equal(live.filter(d => d.parentId === r.id).length, official, `${r.name}: districts in use`);
  }
  assert.equal(live.length, 184);
  assert.equal(Number((await db("AdminArea").where({ level: "district", active: true }).count({ n: "*" }).first()).n), 195);
  const byId = new Map((await db('AdminArea').whereIn('id', [KIBITI, NANYAMBA, RETIRED, 'tzd-mtwara-nanyumbu'])).map(a => [a.id, a]));
  assert.deepEqual([byId.get(KIBITI).parentId, byId.get(KIBITI).source, byId.get(KIBITI).active], ['tzr-pwani', 'nbs-2022-phc-admin-units-vol1a', true]);
  assert.deepEqual([byId.get(NANYAMBA).parentId, byId.get(NANYAMBA).name, byId.get(NANYAMBA).active], ['tzr-mtwara', 'Nanyamba Urban', true]);
  // The wrong row is kept, retired, for any gym that still has it; Nanyumbu District itself is unchanged.
  assert.deepEqual([byId.get(RETIRED).active, byId.get(RETIRED).source], [false, 'districts-of-tanzania-2021-unverified']);
  assert.equal(byId.get('tzd-mtwara-nanyumbu').active, true);
});

test('N-03 a gym left in the retired "Nanyumbu Urban" keeps it on every edit, and it cannot be chosen again; Kibiti can', async () => {
  const k = await listing({ adminDistrictId: KIBITI });
  assert.deepEqual([k.area.region, k.area.district], ['Pwani', 'Kibiti']);
  const l = await listing({ adminDistrictId: NANYAMBA });
  assert.deepEqual([l.area.region, l.area.district], ['Mtwara', 'Nanyamba Urban']);
  // As if it had been recorded before the correction.
  await db('Gym').where({ id: l.id }).update({ adminDistrictId: RETIRED });
  const before = must(await call(routes.adminDirectoryGet, REP, { id: l.id })).listing;
  const g = must(await call(routes.adminDirectoryEdit, REP, { id: l.id, body: { version: before.version, description: 'edited' } })).listing;
  assert.deepEqual([g.adminRegionId, g.adminDistrictId, g.area.district], ['tzr-mtwara', RETIRED, 'Nanyumbu Urban']);
  const page = must(await call(routes.adminDirectoryList, REP, { query: { q: l.name } }));
  assert.equal(page.areas.find(a => a.id === RETIRED)?.retired, true);
  assert.equal(page.areas.find(a => a.id === KIBITI)?.retired, undefined);
  refused(await call(routes.adminDirectoryCreate, REP, { body: { name: `Listing ${uid('n')}`, infoSource: 'staff visit', adminDistrictId: RETIRED } }), 400, 'invalid_field', { field: 'adminDistrictId', reason: 'retired_area' });
  refused(await call(routes.adminDirectoryEdit, REP, { id: k.id, body: { version: k.version, adminDistrictId: RETIRED } }), 400, 'invalid_field', { field: 'adminDistrictId', reason: 'retired_area' });
  const moved = must(await call(routes.adminDirectoryEdit, REP, { id: l.id, body: { version: g.version, adminDistrictId: NANYAMBA } })).listing;
  assert.equal(moved.area.district, 'Nanyamba Urban');
});
