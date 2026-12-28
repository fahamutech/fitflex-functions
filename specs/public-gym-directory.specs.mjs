// Gym directory Phase 3 — the public read of listed gyms (docs/public-gym-directory.md): through the real routes and
// guards, on the CI database. Synthetic data, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { db } from '../src/infra/knex-store.mjs';
import { gyms, users } from '../src/bootstrap/collections.mjs';
import { gymDirectoryService as svc } from '../src/bootstrap/services.mjs';
import * as routes from '../functions/public-gym-directory.mjs';
import { listGyms, getGym } from '../functions/gyms.mjs';
import { DIRECTORY_FIELDS } from '../src/shared/gym-state.mjs';
import { PUBLIC_LISTING_FIELDS, PUBLIC_PHOTO_FIELDS, publicListing } from '../src/shared/public-gym-directory.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

const uid = p => `${p}_p3_${randomUUID().slice(0, 8)}`;
const at = '2026-11-01T00:00:00.000Z';
const STAFF = uid('usr');
const actor = { sub: STAFF, userType: 'admin', portalUser: true, aclPermissions: ['directory', 'directory_manage'] };
const made = [];
const SECRET = 'SECRET-never-public';
beforeEach(() => { process.env.GYM_DIRECTORY = 'true'; process.env.GYM_DIRECTORY_PUBLIC = 'true'; routes.resetPublicGymDirectoryLimits(); });
after(async () => {
  delete process.env.GYM_DIRECTORY; delete process.env.GYM_DIRECTORY_PUBLIC;
  await db('Gym').whereIn('id', made).update({ mergedIntoGymId: null });
  for (const id of made) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made).del();
  await db('User').where({ id: STAFF }).del();
});

const res = () => ({ statusCode: 200, headers: {}, body: null, status(c) { this.statusCode = c; return this; }, setHeader(k, v) { this.headers[k] = v; }, set(k, v) { this.headers[k] = v; }, json(b) { this.body = b; return this; }, end(b) { this.body = b; return this; } });
/** Always without a session: these routes are for anyone. */
async function call(route, { params = {}, query = {}, headers = {} } = {}) {
  const req = { method: 'GET', headers, params, query, body: {} }; const out = res();
  for (const g of guardList(route.onGuard)) { let ok = false; await g(req, out, () => { ok = true; }); if (!ok) return out; }
  await route.onRequest(req, out);
  return out;
}
const ok = (r) => { assert.equal(r.error, undefined, JSON.stringify(r)); return r; };
async function draft(body = {}) {
  const { listing } = ok(await svc.create({ body: { name: `Listing ${uid('n')}`, infoSource: `${SECRET} visit`, ...body }, actor }));
  made.push(listing.id);
  return listing;
}
const answer = async (id, decision = 'granted') => ok(await svc.recordPermission({ id, body: { decision, saidBy: `${SECRET} owner`, method: 'message', decidedOn: '2026-12-01', note: SECRET }, actor }));
const show = async id => ok(await svc.setVisibility({ id, body: { listingVisibility: 'published', reason: 'ready' }, actor }));
async function published(body) { const l = await draft(body); await answer(l.id); await show(l.id); return l; }
const photo = async (id, description = 'Front door') => {
  const buffer = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#567' } }).jpeg().toBuffer();
  const { listing } = ok(await svc.addPhoto({ id, file: { buffer, mimeType: 'image/jpeg', filename: 'a.jpg', size: buffer.length }, body: { description, permission: 'supplied_by_gym', permissionNote: SECRET, peopleConfirmed: 'true' }, actor }));
  return listing.photos.at(-1);
};
const listed = async () => { const out = await call(routes.publicDirectoryList); assert.equal(out.statusCode, 200, JSON.stringify(out.body)); return out.body.gyms; };
const inList = async id => (await listed()).some(g => g.id === id);
const one = id => call(routes.publicDirectoryGet, { params: { id } });
const file = (id, photoId, size) => call(routes.publicDirectoryPhoto, { params: { id, photoId }, query: size ? { size } : {} });

test('G-01 dormant: 404 feature_disabled on every route unless both switches are on', async () => {
  await users.insertAsync({ id: STAFF, userType: 'admin', displayName: 'Directory Staff', accountStatus: 'active', createdAt: at, updatedAt: at });
  const all = Object.values(routes).filter(r => r?.path);
  assert.deepEqual(all.map(r => `${r.method} ${r.path}`).sort(), ['get /directory/gyms', 'get /directory/gyms/:id', 'get /directory/gyms/:id/photos/:photoId']);
  for (const [directory, open] of [['', 'true'], ['true', ''], ['', '']]) {
    process.env.GYM_DIRECTORY = directory; process.env.GYM_DIRECTORY_PUBLIC = open;
    for (const r of all) assert.deepEqual([(await call(r)).statusCode, (await call(r)).body.error], [404, 'feature_disabled'], `${r.path} ${directory}/${open}`);
    // The service says the same, whichever code asks it.
    assert.equal((await svc.publicList()).error, 'feature_disabled');
    assert.equal((await svc.publicGet({ id: 'x' })).error, 'feature_disabled');
    assert.equal((await svc.publicPhotoFile({ id: 'x', photoId: 'y' })).error, 'feature_disabled');
  }
});

test('G-02 only published listings with the owner\'s yes are shown, and never in the partner list', async () => {
  const l = await draft();
  assert.equal(await inList(l.id), false);
  await answer(l.id);
  assert.equal(await inList(l.id), false, 'a yes alone shows nothing');
  await show(l.id);
  assert.equal(await inList(l.id), true);
  const partners = await call({ ...listGyms, onGuard: (_q, _s, n) => n() });
  assert.equal(partners.body.some(g => g.id === l.id), false);
  assert.equal((await call({ ...getGym, onGuard: (_q, _s, n) => n() }, { params: { id: l.id } })).statusCode, 404);
  // A partner gym is not a listing.
  const partner = uid('gym'); made.push(partner);
  await gyms.insertAsync({ id: partner, name: 'Partner', tier: 'standard', location: '', status: 'active', venueType: 'physical', accessMode: 'paid_visit', ratePerDay: 5000, perVisitRate: 5000, createdAt: at, updatedAt: at });
  assert.equal(await inList(partner), false);
  assert.equal((await one(partner)).statusCode, 404);
});

test('G-03 only the agreed fields go out: nothing internal, no evidence of the answer, nothing for sale', async () => {
  const l = await published({
    description: 'Free weights and a small cardio room', internalNotes: `${SECRET} note`, location: 'Njiro Road', neighbourhood: 'Njiro', adminDistrictId: 'tzd-arusha-arusha-city', coordinates: { lat: -3.4, lng: 36.7 },
    publicPhone: '0712 000 111', publicEmail: 'info@example.test', publicWebsite: 'https://example.test/', socialLinks: { instagram: '@examplegym' }, operatingHours: { mon: { open: '06:00', close: '22:00' } }, amenities: ['Showers'],
  });
  const p = await photo(l.id);
  const { gym } = (await one(l.id)).body;
  assert.deepEqual(Object.keys(gym).sort(), [...PUBLIC_LISTING_FIELDS].sort());
  assert.deepEqual(Object.keys(gym.photos[0]).sort(), [...PUBLIC_PHOTO_FIELDS].sort());
  assert.deepEqual((await listed()).find(g => g.id === l.id), gym, 'the list and the single gym say the same');
  const { photos, ...rest } = gym;
  assert.deepEqual(rest, {
    id: l.id, kind: 'listing', name: l.name, description: 'Free weights and a small cardio room', address: 'Njiro Road', coordinates: { lat: -3.4, lng: 36.7 }, phone: '+255712000111', email: 'info@example.test', website: 'https://example.test/',
    area: { region: 'Arusha', district: gym.area.district, ward: null, neighbourhood: 'Njiro' }, socialLinks: gym.socialLinks, operatingHours: { mon: { open: '06:00', close: '22:00' } }, amenities: ['Showers'], temporarilyClosed: false,
  });
  assert.ok(gym.area.district);
  assert.match(gym.socialLinks.instagram, /^https:\/\/www\.instagram\.com\/examplegym/);
  assert.equal(photos[0].small, `/directory/gyms/${l.id}/photos/${p.id}?size=small`);
  const sent = JSON.stringify(await listed());
  assert.equal(sent.includes(SECRET), false);
  assert.equal(sent.includes(STAFF), false);
  // The stored state and review fields keep their names to themselves. The ones with an agreed public form are sent
  // under that form's name (description, neighbourhood, socialLinks), so they are the only names in common.
  assert.deepEqual(DIRECTORY_FIELDS.filter(k => k in gym).sort(), ['description', 'socialLinks']);
  for (const k of ['tier', 'perVisitRate', 'commissionRate', 'trainerPass', 'payoutOwnerId', 'status', 'version']) assert.equal(k in gym, false, k);
});

test('G-04 a column added later is not sent by itself', () => {
  const g = publicListing({ id: 'g', name: 'G', location: ' ', coordinates: { lat: null }, somethingNew: 1, internalNotes: SECRET }, { photos: [{ id: 'p', width: 1, height: 1, permissionNote: SECRET }] });
  assert.deepEqual(Object.keys(g).sort(), [...PUBLIC_LISTING_FIELDS].sort());
  assert.deepEqual(Object.keys(g.photos[0]).sort(), [...PUBLIC_PHOTO_FIELDS].sort());
  assert.deepEqual([g.address, g.coordinates, g.socialLinks, g.operatingHours, g.amenities], [null, null, {}, null, []]);
  assert.equal(JSON.stringify(g).includes(SECRET), false);
});

test('G-05 an owner who says no, or changes their mind, takes the gym and its photos away at once', async () => {
  for (const decision of ['declined', 'withdrawn']) {
    const l = await published(); const p = await photo(l.id);
    assert.equal((await file(l.id, p.id)).statusCode, 200);
    await answer(l.id, decision);
    assert.equal(await inList(l.id), false, decision);
    assert.deepEqual([(await one(l.id)).statusCode, (await one(l.id)).body.error], [404, 'not_found']);
    assert.equal((await file(l.id, p.id)).statusCode, 404, 'the photo address stops working too');
  }
});

test('G-06 closed for now stays, with the mark; closed for good, unpublished and archived go', async () => {
  const l = await published();
  ok(await svc.setOperating({ id: l.id, body: { operatingStatus: 'temporarily_closed', reason: 'repairs' }, actor }));
  assert.equal((await one(l.id)).body.gym.temporarilyClosed, true);
  ok(await svc.setOperating({ id: l.id, body: { operatingStatus: 'permanently_closed', reason: 'shut' }, actor }));
  assert.equal((await one(l.id)).statusCode, 404);
  const u = await published(); ok(await svc.setVisibility({ id: u.id, body: { listingVisibility: 'unlisted', reason: 'r' }, actor }));
  const a = await published(); ok(await svc.archive({ id: a.id, body: { reason: 'r' }, actor }));
  for (const id of [u.id, a.id]) { assert.equal(await inList(id), false); assert.equal((await one(id)).statusCode, 404); }
});

test('G-07 photos: two sizes, never cached; a withdrawn one leaves the listing and answers 410; another gym\'s is not found', async () => {
  const l = await published(); const keep = await photo(l.id, 'Weights'); const gone = await photo(l.id, 'Reception'); const other = await published();
  const small = await file(l.id, keep.id, 'small');
  assert.deepEqual([small.statusCode, small.headers['Content-Type'], small.headers['Cache-Control'], small.headers['X-Content-Type-Options']], [200, 'image/webp', 'no-store', 'nosniff']);
  assert.ok(small.body.length > 0);
  assert.equal((await file(l.id, keep.id, 'huge')).statusCode, 400);
  assert.equal((await file(other.id, keep.id)).statusCode, 404);
  ok(await svc.withdrawPhoto({ id: l.id, photoId: gone.id, body: { reason: 'asked', saidBy: 'Owner', method: 'message' }, actor }));
  assert.deepEqual((await one(l.id)).body.gym.photos.map(p => p.id), [keep.id]);
  assert.deepEqual([(await file(l.id, gone.id)).statusCode, (await file(l.id, gone.id)).body.error], [410, 'photo_withdrawn']);
});

test('G-08 a merged record leads to the gym that was kept', async () => {
  const kept = await published(); const dup = await published();
  ok(await svc.merge({ id: dup.id, body: { intoGymId: kept.id, reason: 'same gym' }, actor }));
  assert.equal(await inList(dup.id), false);
  // Merging two records asks a supervisor to look again when their answers differ; here both owners said yes.
  if (!(await inList(kept.id))) await show(kept.id);
  assert.deepEqual((await one(dup.id)).body, { movedTo: { id: kept.id, kind: 'listing' } });
  // The kept gym is taken down: the old address says nothing about it.
  ok(await svc.setVisibility({ id: kept.id, body: { listingVisibility: 'unlisted', reason: 'r' }, actor }));
  assert.equal((await one(dup.id)).statusCode, 404);
});

test('G-09 answers are never cached, and a runaway client is slowed down', async () => {
  assert.equal((await call(routes.publicDirectoryList)).headers['Cache-Control'], 'no-store');
  assert.equal((await one('no-such-gym')).statusCode, 404);
  routes.resetPublicGymDirectoryLimits();
  let last; for (let i = 0; i < 301; i += 1) { last = await one('no-such-gym'); if (last.statusCode === 429) break; }
  assert.deepEqual([last.statusCode, last.body.error], [429, 'rate_limited']);
});
