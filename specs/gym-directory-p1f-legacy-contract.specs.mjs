// Gym directory Phase 1 closure (D) — API CONTRACT tests for the clients already in people's hands: Flutter 1.0.5 and
// the admin / owner portal on main. They call the same route handlers, with their guards and the bodies those clients
// send. They are NOT app tests: the runs of the real app and portal are recorded in
// docs/gym-directory/16-phase-1-closure-report.md. Synthetic data on the CI database; removed afterwards.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { users, gyms } from '../src/bootstrap/collections.mjs';
import { gymStateService } from '../src/bootstrap/services.mjs';
import { listGyms, getGym, adminListGyms, adminUpsertGym } from '../functions/gyms.mjs';
import { discoverGyms } from '../functions/discover.mjs';
import { gymOwnerRegister, ownerMyGyms } from '../functions/owner-gyms.mjs';
import { adminUpsertGymOwner } from '../functions/admin-owners.mjs';
import { resolveWebGym, resetWebGymProfileLimits } from '../functions/web-gym-profile.mjs';
import { issueGymQr } from '../src/auth/qr-token.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

// These specs test the states, not the publication policy: the policy that accepts a public source is set on purpose here.
// The default (owner permission only) is tested in gym-directory-p2-corrections.specs.mjs.
process.env.GYM_DIRECTORY_PUBLICATION_BASES = 'public_source,admin_decision';

const uid = p => `${p}_${randomUUID().slice(0, 8)}`;
const made = { users: [], gyms: [] };
process.env.GYM_DIRECTORY = 'true';

after(async () => {
  delete process.env.GYM_DIRECTORY;
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made.gyms).del();
  await db('User').whereIn('id', made.users).del();
});

const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } });
async function call(route, { claims, params = {}, body = {}, query = {} } = {}) {
  const req = { headers: claims ? { authorization: `Bearer ${sign(claims)}` } : {}, params, body, query, ip: '127.0.0.1', socket: {} };
  const out = res();
  for (const guard of route.onGuard ? guardList(route.onGuard) : []) {
    let passed = false;
    await guard(req, out, () => { passed = true; });
    if (!passed) return out;
  }
  await route.onRequest(req, out);
  return out;
}
async function makeUser(userType, extra = {}) {
  const id = uid('usr');
  await users.insertAsync({ id, userType, displayName: 'P1F Tester', accountStatus: 'active', approvalStatus: 'approved', createdAt: '2026-11-01T00:00:00.000Z', ...extra });
  made.users.push(id);
  return id;
}
async function listing() {
  const out = await gymStateService.createDirectoryRecord({ body: { name: `P1F Listing ${uid('l')}`, infoSource: 'synthetic test record' }, actorId: 'admin_p1f' });
  assert.ok(!out.error, JSON.stringify(out));
  made.gyms.push(out.gym.id);
  return out.gym.id;
}
const row = id => db('Gym').where({ id }).first();
let adminClaims;
const admin = async () => (adminClaims ??= { sub: await makeUser('admin'), userType: 'admin' });
// What the portal's "Create gym" form sends (app/admin/gyms/page.tsx).
const form = extra => ({ name: `P1F Gym ${uid('g')}`, tier: 'standard', location: 'Dodoma', venueType: 'physical', accessMode: 'paid_visit', ratePerDay: 4000, ratePerWeek: 20000, ratePerMonth: 60000, status: 'active', ...extra });

test('F-1 admin creates a gym with the old portal form: a partner, with no owner it is flagged for review, then linked to one', async () => {
  const claims = await admin();
  const out = await call(adminUpsertGym, { claims, body: form() });
  assert.equal(out.statusCode, 200, JSON.stringify(out.body));
  const id = out.body.id;
  made.gyms.push(id);
  const g = await row(id);
  assert.deepEqual([g.status, g.commercialStatus, g.ownershipStatus, g.listingOrigin, g.publicationBasis, g.ownerReviewRequired], ['active', 'active', 'unclaimed', 'admin_partner', 'partner_agreement', true]);
  // Step 2 of the form: POST /admin/gym-owners { id, gymId }.
  const ownerId = await makeUser('gym_operator', { email: `${uid('o')}@p1f.test` });
  const linked = await call(adminUpsertGymOwner, { claims, body: { id: ownerId, gymId: id } });
  assert.ok([200, 201].includes(linked.statusCode), JSON.stringify(linked.body));
  const after1 = await row(id);
  assert.deepEqual([after1.ownershipStatus, after1.status], ['claimed', 'active']);
});

test('F-2 the old portal suspends and reactivates a partner by status alone, keeping its terms', async () => {
  const claims = await admin();
  const id = (await call(adminUpsertGym, { claims, body: form() })).body.id;
  made.gyms.push(id);
  const sus = await call(adminUpsertGym, { claims, body: { ...form(), id, status: 'suspended' } });
  assert.equal(sus.statusCode, 200, JSON.stringify(sus.body));
  assert.deepEqual([(await row(id)).status, (await row(id)).commercialStatus], ['suspended', 'suspended']);
  assert.equal((await call(getGym, { params: { id } })).statusCode, 404, 'hidden from strangers');
  await call(adminUpsertGym, { claims, body: { ...form(), id, status: 'active' } });
  const g = await row(id);
  assert.deepEqual([g.status, g.commercialStatus, Number(g.ratePerDay), g.tier], ['active', 'active', 4000, 'standard']);
  assert.equal((await call(getGym, { params: { id } })).statusCode, 200);
});

test('F-3 directory records are left out of the admin gym table the old portal reads, and cannot be saved from it', async () => {
  const claims = await admin();
  const id = await listing();
  for (const query of [{}, { full: 'true' }]) {
    const out = await call(adminListGyms, { claims, query });
    assert.equal(out.statusCode, 200);
    assert.ok(!out.body.some(g => g.id === id), `GET /admin/gyms ${JSON.stringify(query)}`);
  }
  assert.ok((await call(adminListGyms, { claims, query: { directory: 'include' } })).body.some(g => g.id === id && g.status === 'listed'), 'asked for explicitly');
  for (const status of ['listed', 'active', 'suspended']) {
    const out = await call(adminUpsertGym, { claims, body: { ...form(), id, status } });
    assert.deepEqual([out.statusCode, out.body.error], [409, 'directory_listing_not_editable_here']);
  }
  const g = await row(id);
  assert.deepEqual([g.status, g.commercialStatus, g.tier, g.ratePerDay], ['listed', 'none', null, null]);
});

test('F-4 an owner registers and lists their gyms as the 1.0.5 app does', async () => {
  const ownerId = await makeUser('gym_operator', { email: `${uid('o')}@p1f.test` });
  const claims = { sub: ownerId, userType: 'gym_operator' };
  const out = await call(gymOwnerRegister, { claims, body: { gyms: [{ name: 'P1F Signup', tier: 'standard', location: 'Mwanza', ratePerDay: 3000 }] } });
  assert.equal(out.statusCode, 200, JSON.stringify(out.body));
  made.gyms.push(...out.body.gymIds);
  const mine = await call(ownerMyGyms, { claims });
  assert.equal(mine.statusCode, 200);
  assert.deepEqual(mine.body.map(g => g.id), out.body.gymIds);
  assert.equal((await row(out.body.gymIds[0])).listingOrigin, 'partner_signup');
});

test('F-5 a published directory record is absent from every public read: list, discovery, by id, and the /g page', async () => {
  const id = await listing();
  const published = await gymStateService.transition({ gymId: id, changes: { listingVisibility: 'published', publicationBasis: 'public_source', publicationBasisNote: 'synthetic' }, reason: 'test', actor: { sub: 'admin_p1f', userType: 'admin' } });
  assert.ok(!published.error, JSON.stringify(published));
  const member = { sub: await makeUser('member'), userType: 'member' };
  for (const claims of [undefined, member]) {
    assert.ok(!JSON.stringify((await call(listGyms, { claims })).body).includes(id), 'GET /gyms');
    assert.ok(!JSON.stringify((await call(discoverGyms, { claims })).body).includes(id), 'GET /discover/gyms');
    assert.equal((await call(getGym, { claims, params: { id } })).statusCode, 404, 'GET /gyms/:id');
  }
  const before = { w: process.env.WEB_GYM_PROFILE, q: process.env.QR_HMAC_SECRET };
  process.env.WEB_GYM_PROFILE = 'true';
  process.env.QR_HMAC_SECRET ||= 'p1f-local-test-only';
  try {
    resetWebGymProfileLimits();
    const partnerId = (await call(adminUpsertGym, { claims: await admin(), body: form() })).body.id;
    made.gyms.push(partnerId);
    const ok = await call(resolveWebGym, { body: { q: issueGymQr(partnerId) } });
    assert.equal(ok.statusCode, 200, 'control: a partner resolves');
    const out = await call(resolveWebGym, { body: { q: issueGymQr(id) } });
    assert.deepEqual([out.statusCode, out.body.error], [404, 'not_found'], 'even with a correctly signed code');
  } finally {
    for (const [k, v] of [['WEB_GYM_PROFILE', before.w], ['QR_HMAC_SECRET', before.q]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetWebGymProfileLimits();
  }
});

test('F-6 a row written by an older writer gets the right publication basis: partner_agreement when commercial, none when not', async () => {
  const base = { name: 'P1F raw', location: 'Tanga', createdAt: new Date(), updatedAt: new Date() };
  const [active, listed, explicit] = [uid('gym'), uid('gym'), uid('gym')];
  made.gyms.push(active, listed, explicit);
  await db('Gym').insert({ ...base, id: active, status: 'active', tier: 'standard' });
  await db('Gym').insert({ ...base, id: listed });
  await db('Gym').insert({ ...base, id: explicit, status: 'active', tier: 'standard', publicationBasis: 'admin_decision' });
  assert.equal((await row(active)).publicationBasis, 'partner_agreement');
  const l = await row(listed);
  assert.deepEqual([l.publicationBasis, l.status, l.commissionRate, l.tier], ['none', 'listed', null, null]);
  assert.equal((await row(explicit)).publicationBasis, 'admin_decision');
});
