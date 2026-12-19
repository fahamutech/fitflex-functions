// Gym directory Phase 2 — the admin's tools for directory listings (docs/gym-directory/20-phase-2-plan.md): through the
// real routes and guards, on the CI database. Synthetic data, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { users, gyms } from '../src/bootstrap/collections.mjs';
import { adminOwnerService, favoriteService, gymDirectoryService as svc, gymService, gymStateService, operatorService } from '../src/bootstrap/services.mjs';
import * as routes from '../functions/gym-directory.mjs';
import { ownerMyGyms } from '../functions/owner-gyms.mjs';
import { listGyms, getGym } from '../functions/gyms.mjs';
import { discoverGyms } from '../functions/discover.mjs';
import { duplicateReason, readListing, textKey, verification } from '../src/shared/gym-directory-rules.mjs';
import { DIRECTORY_FIELDS } from '../src/shared/gym-state.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

const run = randomUUID().slice(0, 6);
const uid = p => `${p}_p2_${randomUUID().slice(0, 8)}`;
const at = '2026-11-01T00:00:00.000Z';
const made = { gyms: [], users: [] };
const STAFF = uid('usr');
const claims = { sub: STAFF, userType: 'admin', portalUser: true, aclPermissions: ['directory', 'directory_manage'] };
beforeEach(() => { process.env.GYM_DIRECTORY = 'true'; routes.resetGymDirectoryLimits(); });

after(async () => {
  delete process.env.GYM_DIRECTORY;
  await db('Gym').whereIn('id', made.gyms).update({ mergedIntoGymId: null });
  await db('OrgMembership').whereIn('gymId', made.gyms).del();
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made.gyms).del();
  await db('User').whereIn('id', [...made.users, STAFF]).del();
});

const res = () => ({ statusCode: 200, headers: {}, body: null, status(c) { this.statusCode = c; return this; }, setHeader(k, v) { this.headers[k] = v; }, set(k, v) { this.headers[k] = v; }, json(b) { this.body = b; return this; }, end(b) { this.body = b; return this; } });
async function call(route, { as = claims, params = {}, body = {}, query = {} } = {}) {
  const req = { method: route.method.toUpperCase(), headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params, body, query };
  const out = res();
  for (const g of guardList(route.onGuard ?? ((_q, _s, n) => n()))) { let ok = false; await g(req, out, () => { ok = true; }); if (!ok) return out; }
  await route.onRequest(req, out);
  return out;
}
const must = (out, status = 200) => { assert.equal(out.statusCode, status, JSON.stringify(out.body)); return out.body; };
const refused = (out, status, error, extra = {}) => { assert.deepEqual([out.statusCode, out.body.error], [status, error], JSON.stringify(out.body)); for (const [k, v] of Object.entries(extra)) assert.deepEqual(out.body[k], v, k); return out.body; };
async function listing(body = {}) {
  const { listing: l } = must(await call(routes.adminDirectoryCreate, { body: { name: `Listing ${uid('n')}`, infoSource: 'staff visit', ...body } }), 201);
  made.gyms.push(l.id);
  return l;
}
async function partner(extra = {}) {
  const id = uid('gym');
  await gyms.insertAsync({ id, name: `Partner ${id}`, tier: 'standard', location: '', status: 'active', venueType: 'physical', accessMode: 'paid_visit', ratePerDay: 5000, perVisitRate: 5000, createdAt: at, updatedAt: at, ...extra });
  made.gyms.push(id);
  return id;
}
async function user(userType, extra = {}) {
  const id = uid('usr'); made.users.push(id);
  await users.insertAsync({ id, userType, displayName: 'P2', email: `${id}@p2.test`, accountStatus: 'active', createdAt: at, updatedAt: at, ...extra });
  return id;
}
const row = id => db('Gym').where({ id }).first();
const historyOf = async id => must(await call(routes.adminDirectoryHistory, { params: { id } })).items;
const publish = { listingVisibility: 'published', reason: 'ready' };
/** The owner said yes: publishing needs it (gym-directory-p2-corrections.specs.mjs tests the rule itself). */
const allow = async id => must(await call(routes.adminDirectoryPermission, { params: { id }, body: { decision: 'granted', saidBy: 'Owner', method: 'visit', decidedOn: '2026-12-01' } }));

test('D-01 with the flag off every route is 404 before sign-in; with it on, sign-in and the `directory` permission are needed', async () => {
  const all = Object.values(routes).filter(r => r?.path);
  assert.equal(all.length, 27); // /areas (national coverage) 22nd; photo withdraw and reinstate (consent safety) 23rd and 24th; team report, resolved duplicates and exports (Scope A) 25th to 27th
  for (const r of all) {
    const params = { id: 'x', photoId: 'y' };
    delete process.env.GYM_DIRECTORY;
    refused(await call(r, { as: null, params }), 404, 'feature_disabled');
    process.env.GYM_DIRECTORY = 'true';
    assert.equal((await call(r, { as: null, params })).statusCode, 401, r.path);
    assert.equal((await call(r, { as: { ...claims, aclPermissions: ['gyms', 'owners', 'audit'] }, params })).statusCode, 403, `${r.method} ${r.path}`);
    assert.equal((await call(r, { as: { sub: 'u', userType: 'gym_operator' }, params })).statusCode, 403);
    assert.ok(r.path.startsWith('/admin/gym-directory/'));
  }
  assert.equal((await call(routes.adminDirectoryList, { as: { sub: 'root', userType: 'admin' } })).statusCode, 200, 'a super-admin passes');
});

test('D-02 create: draft, unclaimed, never commercial, no terms; every price, tier, payout, owner or unknown field is refused by name', async () => {
  await users.insertAsync({ id: STAFF, userType: 'admin', displayName: 'Directory Staff', accountStatus: 'active', createdAt: at, updatedAt: at });
  const l = await listing({
    publicPhone: '0712 000 111', publicEmail: 'Info@Example.Test', publicWebsite: 'https://example.test/gym', adminDistrictId: 'tzd-arusha-arusha-city', neighbourhood: 'Njiro', coordinates: { lat: -3.4, lng: 36.7 },
    operatingHours: { mon: { open: '06:00', close: '22:00' }, sun: null }, amenities: ['Showers', 'Showers', ' Parking '], checkedToday: true,
  });
  assert.deepEqual([l.listingVisibility, l.ownershipStatus, l.operatingStatus, l.verification.status, l.hasPin, l.publicPhone, l.publicEmail], ['draft', 'unclaimed', 'open', 'ok', true, '+255712000111', 'info@example.test']);
  assert.deepEqual([l.area.district, l.area.region, l.amenities, l.operatingHours], ['Arusha City', 'Arusha', ['Showers', 'Parking'], { mon: { open: '06:00', close: '22:00' } }]);
  const g = await row(l.id);
  assert.deepEqual([g.commercialStatus, g.status, g.tier, g.perVisitRate, g.commissionRate, g.paymentNumber, g.images], ['none', 'listed', null, null, null, null, []]);
  for (const k of ['tier', 'ratePerMonth', 'perVisitRate', 'commissionRate', 'paymentNumber', 'payoutOwnerId', 'commercialStatus', 'status', 'images', 'verified', 'id', 'mergedIntoGymId']) {
    refused(await call(routes.adminDirectoryCreate, { body: { name: 'X', infoSource: 'y', [k]: 1 } }), 400, 'unknown_field', { fields: [k] });
  }
  for (const [body, field] of [[{ infoSource: 'y' }, 'name'], [{ name: 'X' }, 'infoSource'], [{ name: 'X', infoSource: 'y', publicPhone: 'abc' }, 'publicPhone'], [{ name: 'X', infoSource: 'y', publicWebsite: 'javascript:alert(1)' }, 'publicWebsite'],
    [{ name: 'X', infoSource: 'y', coordinates: { lat: 91, lng: 0 } }, 'coordinates'], [{ name: 'X', infoSource: 'y', adminDistrictId: 'nowhere' }, 'adminDistrictId'], [{ name: 'X', infoSource: 'y', operatingHours: { mon: { open: '22:00', close: '06:00' } } }, 'operatingHours']]) {
    refused(await call(routes.adminDirectoryCreate, { body }), 400, 'invalid_field', { field });
  }
});

test('D-03 edit: only the changed fields; two people editing the same listing cannot overwrite each other', async () => {
  const l = await listing();
  refused(await call(routes.adminDirectoryEdit, { params: { id: l.id }, body: { description: 'x' } }), 400, 'version_required');
  const first = must(await call(routes.adminDirectoryEdit, { params: { id: l.id }, body: { version: l.version, description: 'Weights', publicPhone: '0712000222' } })).listing;
  assert.deepEqual([first.description, first.publicPhone, first.name], ['Weights', '+255712000222', l.name]);
  refused(await call(routes.adminDirectoryEdit, { params: { id: l.id }, body: { version: l.version, description: 'Lost' } }), 409, 'listing_changed', { version: first.version });
  const both = await Promise.all(['A', 'B'].map(description => call(routes.adminDirectoryEdit, { params: { id: l.id }, body: { version: first.version, description } })));
  assert.deepEqual(both.map(b => b.statusCode).sort(), [200, 409], 'saving at the same moment: one wins');
  const { listing: now } = must(await call(routes.adminDirectoryGet, { params: { id: l.id } }));
  refused(await call(routes.adminDirectoryEdit, { params: { id: l.id }, body: { version: now.version, name: ' ' } }), 400, 'invalid_field', { field: 'name' });
  refused(await call(routes.adminDirectoryEdit, { params: { id: l.id }, body: { version: now.version, name: l.name } }), 400, 'nothing_to_change');
  assert.equal(must(await call(routes.adminDirectoryEdit, { params: { id: l.id }, body: { version: now.version, publicPhone: null } })).listing.publicPhone, null);
  assert.equal(gyms.find(g => g.id === l.id).publicPhone, null, 'the in-memory copy follows');
});

test('D-04 publish needs a reason and the owner’s permission; a published listing is still shown to nobody outside the directory', async () => {
  const l = await listing({ adminDistrictId: 'tzd-arusha-arusha-city' });
  const post = body => call(routes.adminDirectoryVisibility, { params: { id: l.id }, body });
  refused(await post({ ...publish, reason: ' ' }), 400, 'reason_required');
  for (const publicationBasis of [undefined, 'none', 'partner_agreement']) refused(await post({ ...publish, publicationBasis }), 409, 'not_eligible_to_publish', { problems: ['owner_permission_missing'] });
  await allow(l.id);
  assert.deepEqual([must(await post(publish)).listing.listingVisibility, (await row(l.id)).publicationBasisRecordedBy], ['published', STAFF]);
  const member = { sub: await user('member'), userType: 'member' };
  for (const as of [null, member]) {
    assert.ok(!JSON.stringify((await call(listGyms, { as })).body).includes(l.id), 'GET /gyms');
    assert.ok(!JSON.stringify((await call(discoverGyms, { as })).body).includes(l.id), 'discovery');
    assert.equal((await call(getGym, { as, params: { id: l.id } })).statusCode, 404);
  }
  refused(await post(publish), 400, 'nothing_to_change');
  assert.equal(must(await post({ listingVisibility: 'unlisted', reason: 'asked' })).listing.listingVisibility, 'unlisted');
});

test('D-05 open and closed: closing for good unpublishes and blocks publishing; reopening keeps it unpublished', async () => {
  const l = await listing(); await allow(l.id);
  must(await call(routes.adminDirectoryVisibility, { params: { id: l.id }, body: publish }));
  const op = (operatingStatus, reason = 'r') => call(routes.adminDirectoryOperating, { params: { id: l.id }, body: { operatingStatus, reason } });
  refused(await op('temporarily_closed', ''), 400, 'reason_required');
  assert.equal(must(await op('temporarily_closed')).listing.listingVisibility, 'published');
  assert.equal(must(await op('permanently_closed')).listing.listingVisibility, 'unlisted');
  refused(await call(routes.adminDirectoryVisibility, { params: { id: l.id }, body: publish }), 409, 'not_eligible_to_publish', { problems: ['closed_for_good'] });
  const back = must(await op('open')).listing;
  assert.deepEqual([back.operatingStatus, back.listingVisibility], ['open', 'unlisted']);
});

test('D-06 checked today, and due after six months; the flag never unpublishes', async () => {
  const l = await listing();
  assert.equal(l.verification.status, 'never');
  assert.equal(must(await call(routes.adminDirectoryVerified, { params: { id: l.id } })).listing.verification.status, 'ok');
  const now = new Date('2026-12-14T09:00:00Z');
  assert.deepEqual(['2026-06-14T08:59:00Z', '2026-06-14T09:01:00Z', null, '2026-07-01T09:00:00Z', '2026-12-01T09:00:00Z'].map(d => verification(d, { months: 6, now }).status), ['overdue', 'due_soon', 'never', 'due_soon', 'ok']);
});

test('D-07 history: who, why and what, newest first, without prices or contact with other gyms', async () => {
  const l = await listing();
  const e = must(await call(routes.adminDirectoryEdit, { params: { id: l.id }, body: { version: l.version, description: 'New words' } })).listing;
  const { version } = (await allow(l.id)).listing;
  must(await call(routes.adminDirectoryVisibility, { params: { id: l.id }, body: { ...publish, version } }));
  const items = (await historyOf(l.id)).filter(i => i.action !== 'gym_directory_permission_recorded');
  assert.deepEqual(items.map(i => i.action), ['gym_directory_published', 'gym_directory_record_updated', 'gym_directory_record_created']);
  assert.deepEqual([items[0].by, items[0].reason], ['Directory Staff', 'ready']);
  assert.deepEqual(items[1].changes, [{ field: 'description', from: null, to: 'New words' }]);
});

test('D-08 list: search by name, area and phone, views, counts and paging; a partner gym never appears', async () => {
  const tag = `Zebrafit${run}`;
  const a = await listing({ name: `${tag} Alpha`, adminDistrictId: 'tzd-arusha-arusha-city', publicPhone: '0754111222', coordinates: { lat: -3.3, lng: 36.6 }, checkedToday: true });
  const b = await listing({ name: `${tag} Beta`, adminDistrictId: 'tzd-mwanza-mwanza-city', neighbourhood: 'Ilemela' });
  const p = await partner({ name: `${tag} Partner` });
  const get = async query => must(await call(routes.adminDirectoryList, { query }));
  const ids = async query => (await get(query)).items.map(i => i.id);
  assert.deepEqual(await ids({ q: tag }), [a.id, b.id]);
  assert.deepEqual([await ids({ q: `${tag} ilemela`.split(' ')[1] }).then(x => x.includes(b.id)), await ids({ q: '0754 111 222' })], [true, [a.id]]);
  assert.deepEqual([await ids({ q: tag, view: 'due' }), await ids({ q: tag, view: 'no_pin' }), await ids({ q: tag, view: 'published' })], [[b.id], [b.id], []]);
  assert.deepEqual(await ids({ q: tag, area: 'tzd-mwanza-mwanza-city' }), [b.id]);
  const two = await get({ q: tag, limit: '1', page: '2' });
  assert.deepEqual([two.items.map(i => i.id), two.total, two.page], [[b.id], 2, 2]);
  refused(await call(routes.adminDirectoryList, { query: { view: 'nope' } }), 400, 'invalid_filter');
  assert.ok(!(await ids({ limit: '100' })).includes(p));
  const counts = await get({});
  assert.ok(counts.counts.all >= 2 && counts.areas.some(x => x.level === 'district') && counts.areas.filter(x => x.level === 'region').length === 31);
});

test('D-09 a partner gym can never be opened, edited, published, closed, checked, merged away or given photos here', async () => {
  const p = await partner(); const l = await listing(); const before = await row(p);
  const calls = [[routes.adminDirectoryGet, {}], [routes.adminDirectoryEdit, { version: before.updatedAt.toISOString(), name: 'Taken' }], [routes.adminDirectoryVisibility, publish], [routes.adminDirectoryOperating, { operatingStatus: 'permanently_closed', reason: 'r' }],
    [routes.adminDirectoryVerified, {}], [routes.adminDirectoryMerge, { intoGymId: l.id, reason: 'r' }], [routes.adminDirectorySeparate, { reason: 'r' }], [routes.adminDirectoryNotDuplicate, { gymId: l.id }], [routes.adminDirectoryHistory, {}]];
  for (const [r, body] of calls) refused(await call(r, { params: { id: p }, body }), 409, 'not_a_directory_listing');
  assert.equal((await svc.addPhoto({ id: p, file: await photo(), body: words, actor: claims })).error, 'not_a_directory_listing');
  assert.deepEqual(await row(p), before);
});

test('D-10 duplicates: what counts, and what does not', () => {
  const at0 = { lat: -6.8, lng: 39.28 }; const g = x => ({ name: 'Iron Gym', location: '', coordinates: at0, adminDistrictId: 'c1', ...x });
  assert.equal(textKey('The Iron-Gym Ltd.'), 'iron gym');
  assert.equal(textKey('Sample Gym Two'), textKey('sample gym 2'));
  const why = (a, b) => duplicateReason(g(a), g(b))?.reasons ?? null;
  assert.deepEqual(why({}, { name: 'IRON gym', coordinates: { lat: -6.802, lng: 39.28 } }), ['same_name_nearby']);
  assert.equal(why({}, { coordinates: { lat: -6.81, lng: 39.28 } }), null, 'a branch 1 km away');
  assert.deepEqual(why({ coordinates: null }, {}), ['same_name_same_district']);
  assert.equal(why({ coordinates: null }, { adminDistrictId: 'c2' }), null);
  assert.deepEqual(why({ name: 'A', publicPhone: '+255700000001' }, { name: 'B', publicPhone: '+255700000001' }), ['same_phone']);
  assert.deepEqual(why({ name: 'A', location: 'Plot 12, Haile Selassie Rd' }, { name: 'B', location: 'plot 12 haile selassie rd' }), ['same_address']);
  assert.equal(why({ name: 'A', location: 'Masaki' }, { name: 'B', location: 'Masaki' }), null, 'an area name alone is not an address');
  const areas = new Map([['r', { level: 'region' }], ['r2', { level: 'region' }], ['d', { level: 'district', parentId: 'r' }], ['d2', { level: 'district', parentId: 'r2' }],
    ['w', { level: 'ward', parentId: 'd' }], ['s', { level: 'shehia', parentId: 'd2' }]]);
  // A lower area sets the ones above it; one that contradicts them is refused; a change of region clears what was below.
  assert.deepEqual(readListing({ adminWardId: 'w' }, { areas, prior: {} }).fields, { adminWardId: 'w', adminDistrictId: 'd', adminRegionId: 'r' });
  assert.deepEqual(readListing({ adminWardId: 's' }, { areas, prior: {} }).fields, { adminWardId: 's', adminDistrictId: 'd2', adminRegionId: 'r2' });
  assert.equal(readListing({ adminDistrictId: 'd', adminRegionId: 'r2' }, { areas, prior: {} }).reason, 'not_in_region');
  assert.equal(readListing({ adminWardId: 'w', adminDistrictId: 'd2' }, { areas, prior: {} }).reason, 'not_in_district');
  assert.equal(readListing({ adminWardId: 'r' }, { areas, prior: {} }).reason, 'unknown_area');
  assert.deepEqual(readListing({ adminRegionId: 'r2' }, { areas, prior: { adminRegionId: 'r', adminDistrictId: 'd', adminWardId: 'w' } }).fields, { adminRegionId: 'r2', adminDistrictId: null, adminWardId: null });
});

test('D-11 a likely duplicate warns and never blocks; "not a duplicate" is remembered and recorded', async () => {
  const name = `Twin ${uid('t')}`;
  const p = await partner({ name, cityId: 'tz-arusha-city' }); // a partner placed only by its targeting area
  const body = { name, infoSource: 'visit', adminDistrictId: 'tzd-arusha-arusha-city' };
  const warned = refused(await call(routes.adminDirectoryCreate, { body }), 409, 'possible_duplicate');
  assert.deepEqual(warned.matches.map(m => [m.id, m.kind, m.reasons]), [[p, 'partner', ['same_name_same_district']]]);
  const l = await listing({ ...body, notDuplicateOf: [p] });
  assert.deepEqual(l.duplicates, []);
  assert.ok((await historyOf(l.id)).some(h => h.action === 'gym_directory_not_duplicate'));
  const pairs = async () => must(await call(routes.adminDirectoryDuplicates)).pairs.filter(x => x.gyms.some(g => g.name === name));
  assert.equal((await pairs()).length, 0);
  // A record that becomes a duplicate later is listed, until someone answers.
  const other = await listing({ infoSource: 'visit', adminDistrictId: 'tzd-arusha-arusha-city' });
  await db('Gym').where({ id: other.id }).update({ name });
  assert.equal((await pairs()).length, 2);
  must(await call(routes.adminDirectoryNotDuplicate, { params: { id: other.id }, body: { gymId: l.id } }));
  must(await call(routes.adminDirectoryNotDuplicate, { params: { id: other.id }, body: { gymId: p } }));
  assert.equal((await pairs()).length, 0);
});

test('D-12 merge keeps one record, moves favourites, changes nothing on the kept gym, and can be undone', async () => {
  const p = await partner(); const l = await listing(); const older = await listing();
  const fan = await user('member'); const both = await user('member');
  await favoriteService.set({ memberId: fan, gymId: l.id, favorite: true });
  for (const g of [p, l.id]) await favoriteService.set({ memberId: both, gymId: g, favorite: true });
  must(await call(routes.adminDirectoryMerge, { params: { id: older.id }, body: { intoGymId: l.id, reason: 'same' } }));
  const kept = await row(p);
  const merge = body => call(routes.adminDirectoryMerge, { params: { id: l.id }, body });
  refused(await merge({ intoGymId: p }), 400, 'reason_required');
  refused(await merge({ intoGymId: l.id, reason: 'r' }), 400, 'invalid_field');
  refused(await merge({ intoGymId: older.id, reason: 'r' }), 409, 'target_merged');
  const m = must(await merge({ intoGymId: p, reason: 'same gym' })).listing;
  assert.deepEqual([m.mergedInto.id, m.mergedInto.kind, m.listingVisibility], [p, 'partner', 'unlisted']);
  assert.deepEqual(await row(p), kept, 'the kept gym is untouched');
  assert.equal((await row(older.id)).mergedIntoGymId, p, 'an earlier merge follows');
  const favs = async id => (await users.findByIdAsync(id)).memberProfile.favoriteGymIds;
  assert.deepEqual([await favs(fan), await favs(both)], [[p], [p]]);
  refused(await call(routes.adminDirectoryEdit, { params: { id: l.id }, body: { version: m.version, name: 'x' } }), 409, 'listing_merged');
  assert.ok(must(await call(routes.adminDirectoryList, { query: { view: 'merged', limit: '100' } })).items.some(i => i.id === l.id));
  refused(await call(routes.adminDirectorySeparate, { params: { id: l.id }, body: {} }), 400, 'reason_required');
  const back = must(await call(routes.adminDirectorySeparate, { params: { id: l.id }, body: { reason: 'mistake' } })).listing;
  assert.deepEqual([back.mergedInto, back.listingVisibility], [null, 'unlisted']);
  assert.deepEqual((await historyOf(l.id)).slice(0, 3).map(h => h.action).sort(), ['gym_directory_merged', 'gym_directory_not_duplicate', 'gym_directory_separated']);
});

test('D-13 two merges crossing each other: one wins, and no circle is made; a listing with an owner is not merged away', async () => {
  const a = await listing(); const b = await listing();
  const out = await Promise.all([[a, b], [b, a]].map(([x, y]) => call(routes.adminDirectoryMerge, { params: { id: x.id }, body: { intoGymId: y.id, reason: 'r' } })));
  assert.deepEqual(out.map(o => o.statusCode).sort(), [200, 409]);
  assert.equal([await row(a.id), await row(b.id)].filter(g => g.mergedIntoGymId).length, 1);
  const c = await listing(); await user('gym_operator', { gymId: c.id, gymIds: [c.id] });
  const live = [a, b].find(x => x.id === (out[0].statusCode === 200 ? b.id : a.id));
  refused(await call(routes.adminDirectoryMerge, { params: { id: c.id }, body: { intoGymId: live.id, reason: 'r' } }), 409, 'listing_has_owner');
});

// ── Photos ──
const words = { description: 'Front entrance', permission: 'supplied_by_gym', permissionNote: 'Manager, 2 Dec 2026', peopleConfirmed: 'true' };
async function photo({ width = 1800, height = 1200, format = 'jpeg', gps = false } = {}) {
  let img = sharp({ create: { width, height, channels: 3, background: '#4a7a5a' } });
  if (gps) img = img.withExif({ IFD0: { Copyright: 'SECRET-OWNER' }, IFD3: { GPSLatitude: '6/1 48/1 0/1', GPSLatitudeRef: 'S' } });
  return { buffer: await img[format]().toBuffer(), filename: 'p.jpg' };
}

test('D-14 photos: who allowed it, a description and the confirmation are all needed; location data is gone; at most five', async () => {
  const l = await listing(); const file = await photo({ gps: true });
  assert.ok((await sharp(file.buffer).metadata()).exif, 'the original carries EXIF');
  const add = (body = words, f = file) => svc.addPhoto({ id: l.id, file: f, body, actor: claims });
  for (const [k, error] of [['description', 'invalid_field'], ['permission', 'invalid_field'], ['permissionNote', 'invalid_field'], ['peopleConfirmed', 'people_confirmation_required']]) assert.equal((await add({ ...words, [k]: '' })).error, error, k);
  assert.equal((await add({ ...words, permission: 'found_online' })).error, 'invalid_field');
  assert.equal((await add(words, null)).error, 'no_file_provided');
  assert.equal((await add(words, { buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') })).error, 'unsupported_file_type');
  assert.equal((await add(words, await photo({ width: 300, height: 200 }))).error, 'image_too_small');
  const first = await add();
  assert.ok(first.photoId, JSON.stringify(first));
  const stored = await db('GymListingPhotoFile').where({ photoId: first.photoId }).orderBy('size');
  assert.deepEqual(stored.map(f => [f.size, f.width]), [['large', 1600], ['small', 480]]);
  for (const f of stored) { assert.equal((await sharp(f.data).metadata()).exif, undefined); assert.ok(!f.data.includes('SECRET-OWNER')); }
  assert.deepEqual((await row(l.id)).images, [], 'Gym.images stays empty, so no app sees it');
  const more = await Promise.all(Array.from({ length: 6 }, () => add()));
  assert.deepEqual([more.filter(m => m.photoId).length, more.filter(m => m.error === 'too_many_photos').length], [4, 2], 'six at once: only the free places are filled');
});

test('D-15 photos: order, wording, permission and removal; a removed file is gone from the database; only directory staff can open one', async () => {
  const l = await listing(); const ids = [];
  for (const description of ['One', 'Two', 'Three']) ids.push((await svc.addPhoto({ id: l.id, file: await photo(), body: { ...words, description }, actor: claims })).photoId);
  const patch = (photoId, body) => call(routes.adminDirectoryPhotoEdit, { params: { id: l.id, photoId }, body });
  assert.deepEqual(must(await patch(ids[2], { position: 0 })).listing.photos.map(p => p.description), ['Three', 'One', 'Two']);
  refused(await patch(ids[0], { position: 3 }), 400, 'invalid_field', { field: 'position' });
  refused(await patch(ids[0], { permission: 'licensed' }), 400, 'invalid_field', { field: 'permissionNote' });
  assert.equal(must(await patch(ids[0], { permission: 'licensed', permissionNote: 'Licence 12' })).listing.photos[1].permission, 'licensed');
  const open = (as, photoId = ids[0], id = l.id) => call(routes.adminDirectoryPhotoFile, { as, params: { id, photoId }, query: { size: 'small' } });
  const ok = await open(claims);
  assert.deepEqual([ok.statusCode, ok.headers['Content-Type'], ok.headers['Cache-Control'], (await sharp(ok.body).metadata()).format], [200, 'image/webp', 'private, no-store', 'webp']);
  assert.deepEqual([(await open(null)).statusCode, (await open({ sub: 'm', userType: 'member' })).statusCode, (await open({ ...claims, aclPermissions: ['gyms'] })).statusCode], [401, 403, 403]);
  refused(await open(claims, ids[0], (await listing()).id), 404, 'photo_not_found');
  refused(await call(routes.adminDirectoryPhotoRemove, { params: { id: l.id, photoId: ids[0] }, body: {} }), 400, 'reason_required');
  assert.deepEqual(must(await call(routes.adminDirectoryPhotoRemove, { params: { id: l.id, photoId: ids[0] }, body: { reason: 'The gym asked' } })).listing.photos.map(p => p.position), [0, 1]);
  assert.equal(Number((await db('GymListingPhotoFile').where({ photoId: ids[0] }).count({ n: '*' }))[0].n), 0);
  refused(await open(claims), 404, 'photo_not_found');
  // A gym that objects is not told to wait because the record was merged.
  must(await call(routes.adminDirectoryMerge, { params: { id: l.id }, body: { intoGymId: await partner(), reason: 'r' } }));
  must(await call(routes.adminDirectoryPhotoRemove, { params: { id: l.id, photoId: ids[1] }, body: { reason: 'The gym asked' } }));
  assert.equal((await svc.addPhoto({ id: l.id, file: await photo(), body: words, actor: claims })).error, 'listing_merged');
});

test('D-16 uploads are limited per person before the file is read', async () => {
  const req = () => call({ ...routes.adminDirectoryPhotoAdd, onRequest: async (_q, r) => r.json({ reached: true }) }, { params: { id: 'x' } });
  for (let i = 0; i < 20; i += 1) assert.equal((await req()).statusCode, 200);
  const out = await req();
  assert.deepEqual([out.statusCode, out.body.error, Number(out.headers['Retry-After']) > 0], [429, 'rate_limited', true]);
});

test('D-17 follow-ups from doc 19: a suspended former partner needs the owner’s permission to be shown; owners are not sent the internal fields', async () => {
  const p = await partner(); const ownerId = await user('gym_operator', { gymId: p, gymIds: [p] });
  const sent = [(await call(ownerMyGyms, { as: { sub: ownerId, userType: 'gym_operator' } })).body[0], (await operatorService.dashboard({ operator: await users.findByIdAsync(ownerId), query: {} })).gym];
  for (const g of sent) { assert.equal(g.id, p); for (const k of DIRECTORY_FIELDS) assert.ok(!(k in g), k); assert.equal(g.status, 'active'); }
  await adminOwnerService.upsert({ body: { id: ownerId, gymIds: [] }, actorId: STAFF });
  const show = extra => gymStateService.transition({ gymId: p, changes: { listingVisibility: 'published', ...extra }, reason: 'r', actor: { sub: STAFF, userType: 'admin' } });
  for (const extra of [{}, { publicationBasis: 'partner_agreement' }]) assert.deepEqual(await show(extra), { error: 'not_eligible_to_publish', status: 409, problems: ['owner_permission_missing'] });
  await db('GymPublicationPermission').insert({ id: uid('gpp'), gymId: p, decision: 'granted', saidBy: 'Owner', method: 'visit', decidedOn: '2026-12-01', recordedBy: STAFF });
  assert.equal((await show({})).gym.listingVisibility, 'published');
  assert.ok(!gymService.isPubliclyListed(await row(p)));
});
