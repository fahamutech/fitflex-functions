// Gym directory Phase 6 · members ask for a listed gym or report a mistake (GYM_DEMAND; docs/gym-demand.md). Through the real
// routes and guards, on the CI database. Synthetic data, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { createGymDemandService } from '../src/services/gym-demand-service.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import * as directory from '../functions/gym-directory.mjs';
import * as demand from '../functions/gym-demand.mjs';

const uid = p => `${p}_gd_${randomUUID().slice(0, 8)}`;
const made = { gyms: [], users: [], persons: [] };
const staff = (name, ...aclPermissions) => ({ sub: uid(name), userType: 'admin', portalUser: true, aclPermissions });
const REP = staff('rep', 'directory'); const SUPERVISOR = staff('sup', 'directory_manage'); const OUTSIDER = staff('oth', 'gyms', 'members');
const FLAGS = ['GYM_DIRECTORY', 'GYM_DIRECTORY_PUBLIC', 'GYM_DEMAND'];

beforeEach(() => { for (const f of FLAGS) process.env[f] = 'true'; directory.resetGymDirectoryLimits(); demand.resetGymDemandLimits(); });
after(async () => {
  for (const f of FLAGS) delete process.env[f];
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).update({ mergedIntoGymId: null, mergedAt: null, listingVisibility: 'unlisted', publicationBasis: 'none', publicationBasisNote: null });
  await db('Gym').whereIn('id', made.gyms).del();
  await db('Person').whereIn('id', made.persons).del().catch(() => {});
});

const res = () => ({ statusCode: 200, headers: {}, body: null, status(c) { this.statusCode = c; return this; }, set(k, v) { this.headers[k] = v; return this; }, setHeader(k, v) { this.headers[k] = v; }, json(b) { this.body = b; return this; }, end(b) { this.body = b; return this; } });
async function call(route, as, { id, params = { id }, body = {}, query = {} } = {}) {
  const req = { method: route.method.toUpperCase(), headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params, body, query };
  const out = res();
  for (const g of guardList(route.onGuard)) { let ok = false; await g(req, out, () => { ok = true; }); if (!ok) return out; }
  await route.onRequest(req, out);
  return out;
}
const must = (out, status = 200) => { assert.equal(out.statusCode, status, JSON.stringify(out.body)); return out.body; };
const refused = (out, status, error) => assert.deepEqual([out.statusCode, out.body?.error], [status, error], JSON.stringify(out.body));
async function member() {
  const person = uid('per'); const sub = uid('mem');
  await db('Person').insert({ id: person, status: 'active' }); made.persons.push(person);
  await db('User').insert({ id: sub, userType: 'member', displayName: `Secret ${sub}`, personId: person, accountStatus: 'active', updatedAt: new Date() }); made.users.push(sub);
  return { sub, userType: 'member' };
}
async function listing({ published = true, ...body } = {}) {
  const { listing: l } = must(await call(directory.adminDirectoryCreate, REP, { body: { name: `Wanted ${uid('n')}`, infoSource: 'staff visit', ...body } }), 201);
  made.gyms.push(l.id);
  if (published) {
    must(await call(directory.adminDirectoryPermission, REP, { id: l.id, body: { decision: 'granted', saidBy: 'Asha, owner', method: 'visit', decidedOn: '2026-12-01' } }));
    must(await call(directory.adminDirectoryVisibility, SUPERVISOR, { id: l.id, body: { listingVisibility: 'published', reason: 'ready' } }));
  }
  return l;
}
const ask = (as, id, body = {}) => call(demand.memberGymRequestSave, as, { id, body });
const report = (as, id, body) => call(demand.memberGymReport, as, { id, body });
async function wanted(id) {
  for (let page = 1; ; page += 1) {
    const r = must(await call(demand.adminGymDemand, REP, { query: { page } })); const g = r.gyms.find(x => x.id === id);
    if (g || page * r.limit >= r.total) return g;
  }
}

test('GD-01 off until all three switches are on; members their side, directory staff theirs', async () => {
  const as = await member(); const routes = Object.entries(demand).filter(([, r]) => r?.path);
  assert.equal(routes.length, 7);
  for (const [name, r] of routes) {
    const isAdmin = name.startsWith('admin');
    assert.equal((await call(r, null, { id: 'x' })).statusCode, 401, name);
    for (const no of isAdmin ? [as, OUTSIDER] : [REP, { sub: uid('own'), userType: 'gym_operator' }]) assert.equal((await call(r, no, { id: 'x' })).statusCode, 403, name);
  }
  for (const f of FLAGS) {
    for (const x of FLAGS) process.env[x] = 'true';
    delete process.env[f];
    for (const [name, r] of routes) refused(await call(r, name.startsWith('admin') ? REP : as, { id: 'x' }), 404, 'feature_disabled');
  }
});

test('GD-02 one request per member and gym, changed and taken back; hidden gyms answer as if they did not exist', async () => {
  const g = await listing(); const hidden = await listing({ published: false }); const as = await member();
  assert.deepEqual(must(await ask(as, g.id, { interests: ['classes', 'classes'], notify: true })).request.interests, ['classes']);
  const again = must(await ask(as, g.id, { interests: ['fitflex_pass'] })).request;
  assert.deepEqual([again.interests, again.notify], [['fitflex_pass'], false]);
  assert.equal((await db('GymRequest').where({ gymId: g.id })).length, 1);
  assert.deepEqual(must(await call(demand.memberGymRequests, as)).requests.map(r => r.gymId), [g.id]);
  refused(await ask(as, g.id, { interests: ['free_stuff'] }), 400, 'invalid_field');
  refused(await ask(as, g.id, { notify: 'yes' }), 400, 'invalid_field');
  refused(await ask(as, hidden.id), 404, 'not_found'); refused(await ask(as, 'gym_nope'), 404, 'not_found');
  must(await call(demand.memberGymRequestDelete, as, { id: g.id }));
  assert.deepEqual(must(await call(demand.memberGymRequests, as)).requests, []);
});

test('GD-03 staff see numbers, never who; a member who leaves takes the request with them', async () => {
  const g = await listing(); const [a, b] = [await member(), await member()];
  must(await ask(a, g.id, { interests: ['classes', 'fitflex_pass'], notify: true })); must(await ask(b, g.id, { interests: ['classes'] }));
  const row = await wanted(g.id);
  assert.deepEqual([row.requests, row.wantToKnow, row.interests.classes, row.interests.fitflex_pass, row.interests.gym_plans, row.stage, row.claimed], [2, 1, 2, 1, 0, 'listed', false]);
  const all = JSON.stringify(must(await call(demand.adminGymDemand, REP)));
  for (const m of [a, b]) assert.equal(all.includes(m.sub), false);
  await db('User').where({ id: b.sub }).del();
  assert.equal((await wanted(g.id)).requests, 1);
});

test('GD-04 a merged record brings its requests along, and one member counts once', async () => {
  const [old, kept] = [await listing(), await listing()]; const [a, b] = [await member(), await member()];
  must(await ask(a, old.id)); must(await ask(a, kept.id)); must(await ask(b, old.id));
  must(await call(directory.adminDirectoryMerge, SUPERVISOR, { id: old.id, body: { intoGymId: kept.id, reason: 'the same gym' } }));
  assert.equal((await wanted(kept.id)).requests, 2); assert.equal(await wanted(old.id), undefined);
  assert.deepEqual(must(await call(demand.memberGymRequests, b)).requests.map(r => r.gymId), [kept.id]);
  must(await call(demand.memberGymRequestDelete, a, { id: kept.id }));
  assert.equal((await wanted(kept.id)).requests, 1);
});

test('GD-05 reports: said once, looked into once, and without who said it', async () => {
  const g = await listing(); const as = await member();
  must(await report(as, g.id, { kind: 'closed', message: 'Shut since May' })); must(await report(as, g.id, { kind: 'closed', message: 'Shut since April' }));
  refused(await report(as, g.id, { kind: 'other' }), 400, 'invalid_field'); refused(await report(as, g.id, { kind: 'rude' }), 400, 'invalid_field');
  refused(await report(as, g.id, { kind: 'closed', message: 'x'.repeat(501) }), 400, 'invalid_field');
  const [row] = await db('GymListingReport').where({ gymId: g.id });
  assert.equal(row.message, 'Shut since April');
  const listed = must(await call(demand.adminGymReports, REP)); assert.ok(listed.counts.open >= 1); assert.equal(JSON.stringify(listed).includes(as.sub), false);
  refused(await call(demand.adminGymReportHandle, REP, { id: row.id, body: { status: 'open' } }), 400, 'invalid_field');
  must(await call(demand.adminGymReportHandle, REP, { id: row.id, body: { status: 'done', note: 'Called, they moved' } }));
  refused(await call(demand.adminGymReportHandle, REP, { id: row.id, body: { status: 'done' } }), 409, 'report_closed');
  refused(await call(demand.adminGymReportHandle, REP, { id: 'glr_nope', body: { status: 'done' } }), 404, 'report_not_found');
  assert.equal((await db('Gym').where({ id: g.id }).first()).operatingStatus, 'open'); // a report changes nothing by itself
  // Closed, so it may be said again; when the member goes, their words go too.
  must(await report(as, g.id, { kind: 'closed', message: 'Still shut' }));
  await db('User').where({ id: as.sub }).del();
  const left = await db('GymListingReport').where({ gymId: g.id });
  assert.deepEqual(left.map(r => [r.userId, r.message]), [[null, null], [null, null]]);
});

test('GD-06 when the gym opens, only those who asked to know are told, once', async () => {
  const g = await listing(); const [yes, no] = [await member(), await member()];
  must(await ask(yes, g.id, { notify: true })); must(await ask(no, g.id));
  const told = [];
  const svc = createGymDemandService({ db, enabled: () => true, notify: async (userId, m) => { told.push([userId, m.type]); if (told.length === 1) throw new Error('push is down'); }, logger: {} });
  const row = await db('Gym').where({ id: g.id }).first();
  assert.equal(await svc.opened(row), 1); assert.equal(await svc.opened(row), 0);
  assert.deepEqual(told, [[yes.sub, 'gym_opened']]);
  assert.equal(await createGymDemandService({ db, enabled: () => false }).opened(row), 0);
});
