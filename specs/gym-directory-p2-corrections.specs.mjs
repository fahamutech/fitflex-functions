// Gym directory Phase 2 corrections (docs/gym-directory/22-phase-2-corrections.md): who may do what on the new AND the older
// admin routes; publishing only with the owner's recorded permission; the dashboard, map, verification queue, archive and
// Quick Add. Through the real routes and guards, on the CI database. Synthetic data, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { users, gyms } from '../src/bootstrap/collections.mjs';
import { entityResolver, gymDirectoryService as svc } from '../src/bootstrap/services.mjs';
import * as routes from '../functions/gym-directory.mjs';
import { adminUpsertGymOwner } from '../functions/admin-owners.mjs';
import { adminChangeGymState, adminDeleteGym, adminListGyms, adminUpsertGym, getGym } from '../functions/gyms.mjs';
import { PORTAL_ACL_SCOPES } from '../src/services/portal-user-service.mjs';
import { directoryPublicationBases, directoryReverifyMonths } from '../src/shared/feature-flags.mjs';
import { publicationCheck, readListing, verification } from '../src/shared/gym-directory-rules.mjs';
import { withoutDirectoryFields } from '../src/shared/gym-state.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

const uid = p => `${p}_p2c_${randomUUID().slice(0, 8)}`;
const at = '2026-11-01T00:00:00.000Z';
const made = { gyms: [], users: [] };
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
const said = (id, decision = 'granted', as = REP, extra = {}) => call(routes.adminDirectoryPermission, as, { id, body: { decision, saidBy: 'Asha, owner', method: 'visit', decidedOn: '2026-12-01', ...extra } });
const show = (id, as = SUPERVISOR, extra = {}) => call(routes.adminDirectoryVisibility, as, { id, body: { listingVisibility: 'published', reason: 'ready', ...extra } });
async function published(body) { const l = await listing(body); must(await said(l.id)); must(await show(l.id)); return l.id; }
const state = (id, as, changes) => call(adminChangeGymState, as, { id, body: { reason: 'r', ...changes } });
const actionsOf = async (id, as = REP) => must(await call(routes.adminDirectoryHistory, as, { id })).items.map(i => i.action);

// ── 1. Who may do what ──
test('E-01 a field representative adds and edits drafts, and nothing more: no publishing, merging, archiving or editing a published listing', async () => {
  const l = await listing(); const other = await listing();
  assert.deepEqual(l.can, { manage: false, edit: true, check: true });
  const e = must(await call(routes.adminDirectoryEdit, REP, { id: l.id, body: { version: l.version, description: 'New' } })).listing;
  must(await call(routes.adminDirectoryOperating, REP, { id: l.id, body: { operatingStatus: 'temporarily_closed', reason: 'r' } }));
  must(await call(routes.adminDirectoryVerified, REP, { id: l.id }));
  must(await said(l.id));
  for (const r of ['adminDirectoryVisibility', 'adminDirectoryMerge', 'adminDirectorySeparate', 'adminDirectoryArchive', 'adminDirectoryRestore']) noRole(await call(routes[r], REP, { id: l.id, body: { reason: 'r', listingVisibility: 'published', intoGymId: other.id } }), 'directory_manage');
  must(await show(l.id));
  const now = must(await call(routes.adminDirectoryGet, REP, { id: l.id })).listing;
  assert.deepEqual(now.can, { manage: false, edit: false, check: true });
  noRole(await call(routes.adminDirectoryEdit, REP, { id: l.id, body: { version: now.version, name: 'Taken over' } }), 'directory_manage');
  noRole(await call(routes.adminDirectoryOperating, REP, { id: l.id, body: { operatingStatus: 'permanently_closed', reason: 'r' } }), 'directory_manage');
  must(await call(routes.adminDirectoryVerified, REP, { id: l.id }));
  assert.ok(e.description === 'New' && (await row(l.id)).name === l.name);
});

test('E-02 the service refuses the same things itself, and an actor with no directory role gets nothing, whatever calls it', async () => {
  const l = await listing(); const body = { reason: 'r', listingVisibility: 'published', intoGymId: l.id };
  for (const f of ['setVisibility', 'merge', 'separate', 'archive', 'restore']) assert.equal((await svc[f]({ id: l.id, body, actor: REP })).requiredScope, 'directory_manage', f);
  for (const f of ['create', 'edit', 'setOperating', 'markChecked', 'recordPermission', 'notDuplicate', 'addPhoto', 'editPhoto', 'removePhoto']) for (const actor of [OTHERS, undefined, { sub: 'x', userType: 'gym_operator' }]) assert.equal((await svc[f]({ id: l.id, body, actor })).error, 'acl_forbidden', f);
});

test('E-03 every directory route refuses every other permission together; a supervisor and a super-admin pass', async () => {
  const l = await listing();
  for (const r of Object.values(routes).filter(x => x?.path)) assert.equal((await call(r, OTHERS, { params: { id: l.id, photoId: 'x' } })).statusCode, 403, `${r.method} ${r.path}`);
  for (const as of [SUPERVISOR, ROOT]) {
    assert.deepEqual(must(await call(routes.adminDirectoryGet, as, { id: l.id })).listing.can, { manage: true, edit: true, check: true });
    must(await call(routes.adminDirectoryArchive, as, { id: l.id, body: { reason: 'r' } }));
    must(await call(routes.adminDirectoryRestore, as, { id: l.id, body: { reason: 'r' } }));
  }
  const rows = await db('AuditLog').where({ target: l.id, actor: ROOT.sub }).orderBy('at').pluck('action');
  assert.deepEqual(rows, ['gym_directory_archived', 'gym_directory_restored'], 'what a super-admin does is audited under their own account');
  assert.ok(['directory', 'directory_manage'].every(s => PORTAL_ACL_SCOPES.includes(s)));
});

test('E-04 the older state route: `gyms` alone can no longer publish, unpublish, close or re-describe a listing', async () => {
  const draft = (await listing()).id; const live = await published();
  must(await said(draft));
  for (const as of [PARTNERS, OTHERS]) {
    for (const [id, changes] of [[draft, { listingVisibility: 'published', publicationBasis: 'owner_consent', publicationBasisNote: 'x' }], [draft, { publicationBasis: 'admin_decision' }], [live, { listingVisibility: 'unlisted' }],
      [live, { operatingStatus: 'permanently_closed' }], [live, { ownershipStatus: 'disputed' }], [live, { ownerReviewRequired: true }], [live, { commercialStatus: 'active', listingVisibility: 'unlisted' }]]) {
      const before = await row(id);
      noRole(await state(id, as, changes), 'directory_manage');
      assert.deepEqual(await row(id), before);
    }
  }
  noRole(await state(draft, REP, { listingVisibility: 'published' }), 'gyms'); // refused by the route itself
  assert.equal(must(await state(live, SUPERVISOR, { listingVisibility: 'unlisted' })).gym.listingVisibility, 'unlisted');
  assert.equal(must(await state(draft, ROOT, { listingVisibility: 'published' })).gym.publicationBasis, 'owner_consent');
});

test('E-05 commercial activation stays with `gyms`: a directory supervisor cannot start it, nor touch a partner gym', async () => {
  const l = await listing(); const p = await partner();
  for (const commercialStatus of ['onboarding', 'active', 'suspended']) noRole(await state(l.id, SUPERVISOR, { commercialStatus }), 'gyms');
  for (const changes of [{ commercialStatus: 'suspended' }, { listingVisibility: 'unlisted' }, { operatingStatus: 'temporarily_closed' }]) noRole(await state(p, SUPERVISOR, changes), 'gyms');
  refused(await state(l.id, PARTNERS, { commercialStatus: 'active' }), 409, 'activation_needs_approved_owner');
});

test('E-06 partner management with `gyms` is as before: open, close, unlist, publish, suspend and reactivate', async () => {
  const p = await partner();
  for (const [changes, key] of [[{ operatingStatus: 'temporarily_closed' }, 'operatingStatus'], [{ operatingStatus: 'open' }, 'operatingStatus'], [{ listingVisibility: 'unlisted' }, 'listingVisibility'], [{ listingVisibility: 'published' }, 'listingVisibility'], [{ commercialStatus: 'suspended' }, 'commercialStatus'], [{ commercialStatus: 'active' }, 'commercialStatus']]) {
    assert.equal(must(await state(p, PARTNERS, changes)).gym[key], changes[key], JSON.stringify(changes));
  }
  assert.equal((await db('GymPublicationPermission').where({ gymId: p })).length, 0, 'an active partner needs no recorded permission');
  must(await state(p, PARTNERS, { commercialStatus: 'suspended' })); must(await state(p, PARTNERS, { listingVisibility: 'unlisted' }));
  noRole(await state(p, PARTNERS, { listingVisibility: 'published' }), 'directory_manage');
  refused(await state(p, ROOT, { listingVisibility: 'published' }), 409, 'not_eligible_to_publish', { problems: ['owner_permission_missing'] });
});

test('E-07 the other older routes: list, open, edit, delete and owner linking do not reach a listing without a directory permission', async () => {
  const l = await listing(); const p = await partner();
  noRole(await call(adminListGyms, PARTNERS, { query: { directory: 'include' } }), 'directory');
  assert.ok(!must(await call(adminListGyms, PARTNERS)).some(g => g.id === l.id));
  assert.deepEqual([(await call(getGym, PARTNERS, { id: l.id })).statusCode, (await call(getGym, PARTNERS, { id: p })).statusCode, (await call(getGym, REP, { id: l.id })).statusCode], [404, 200, 200]);
  refused(await call(adminUpsertGym, PARTNERS, { body: { id: l.id, name: 'x', tier: 'standard' } }), 409, 'directory_listing_not_editable_here');
  noRole(await call(adminDeleteGym, PARTNERS, { id: l.id }), 'directory_manage');
  noRole(await call(adminDeleteGym, SUPERVISOR, { id: p }), 'gyms');
  assert.ok(await row(l.id) && await row(p));
  assert.ok(!(await entityResolver.listAll('gym')).some(g => g.id === l.id), 'the moderation queue and the promotion picker list partner gyms only');
  const o = await owner(); const link = (as, gymIds) => call(adminUpsertGymOwner, as, { body: { id: o, gymIds } });
  noRole(await link(OWNERS, [l.id]), 'directory_manage');
  assert.equal((await row(l.id)).ownershipStatus, 'unclaimed');
  must(await link(OWNERS, [p]));
  must(await link(ROOT, [p, l.id]));
  assert.equal((await row(l.id)).ownershipStatus, 'claimed');
  must(await link(OWNERS, [p, l.id])); // a later edit of the same owner still saves
  const away = await listing(); must(await call(routes.adminDirectoryArchive, SUPERVISOR, { id: away.id, body: { reason: 'r' } }));
  refused(await link(ROOT, [away.id]), 409, 'listing_archived');
  const spare = await listing(); must(await call(adminDeleteGym, SUPERVISOR, { id: spare.id }));
  const kept = await listing(); must(await said(kept.id));
  refused(await call(adminDeleteGym, SUPERVISOR, { id: kept.id }), 409, 'gym_has_activity_or_operator', { referencedBy: ['GymPublicationPermission'] });
});

// ── 2. Publishing ──
test('E-08 only the owner\'s permission makes a listing publishable: a public source or an admin\'s decision does not', async () => {
  const l = await listing({ infoSource: 'Public signboard and website' });
  for (const extra of [{}, { publicationBasis: 'public_source', publicationBasisNote: 'x' }, { publicationBasis: 'admin_decision', publicationBasisNote: 'x' }, { publicationBasis: 'owner_consent', publicationBasisNote: 'I say so' }]) {
    refused(await show(l.id, ROOT, extra), 409, 'not_eligible_to_publish', { problems: ['owner_permission_missing'] });
    refused(await state(l.id, ROOT, { listingVisibility: 'published', ...extra }), 409, 'not_eligible_to_publish');
  }
  const v = must(await said(l.id)).listing;
  assert.deepEqual([v.listingVisibility, v.permission.status, v.publication.eligible, v.photos.length], ['draft', 'granted', true, 0], 'permission publishes nothing, and says nothing about photos');
  must(await show(l.id));
  const g = await row(l.id);
  assert.deepEqual([g.publicationBasis, g.publicationBasisNote, g.publicationBasisRecordedBy], ['owner_consent', 'Asha, owner, visit, 2026-12-01', SUPERVISOR.sub]);
  assert.equal((await call(getGym, null, { id: l.id })).statusCode, 404, 'published is still shown to nobody in public');
});

test('E-09 declining or withdrawing unpublishes at once and blocks publishing on every route and in the database, until a new yes', async () => {
  for (const [decision, problem] of [['declined', 'owner_declined'], ['withdrawn', 'owner_withdrew']]) {
    const id = await published();
    const l = must(await said(id, decision)).listing;
    assert.deepEqual([l.listingVisibility, l.publicationBasis, l.permission.status, l.publication], ['unlisted', 'none', decision, { eligible: false, basis: null, problems: [problem], acceptedBases: ['owner_consent'] }]);
    process.env.GYM_DIRECTORY_PUBLICATION_BASES = 'public_source,admin_decision';
    for (const basis of ['public_source', 'admin_decision']) {
      refused(await show(id, ROOT, { publicationBasis: basis, publicationBasisNote: 'x' }), 409, 'not_eligible_to_publish', { problems: [problem] });
      refused(await state(id, ROOT, { listingVisibility: 'published', publicationBasis: basis, publicationBasisNote: 'x' }), 409, 'not_eligible_to_publish', { problems: [problem] });
    }
    delete process.env.GYM_DIRECTORY_PUBLICATION_BASES;
    await assert.rejects(db('Gym').where({ id }).update({ listingVisibility: 'published', publicationBasis: 'public_source' }), e => e.code === '23514');
    const history = must(await call(routes.adminDirectoryHistory, REP, { id })).items;
    assert.ok(history.some(h => h.action === 'gym_directory_unpublished' && h.reason === problem));
    must(await said(id)); must(await show(id));
    assert.deepEqual(must(await call(routes.adminDirectoryGet, REP, { id })).listing.permission.history.map(h => h.decision), ['granted', decision, 'granted'], 'every answer is kept');
  }
});

test('E-10 a withdrawal and a publish at the same moment: the listing is never left published', async () => {
  for (let i = 0; i < 8; i += 1) {
    const l = await listing(); must(await said(l.id));
    await Promise.all([said(l.id, 'withdrawn'), i % 2 ? show(l.id) : state(l.id, ROOT, { listingVisibility: 'published' })]);
    assert.notEqual((await row(l.id)).listingVisibility, 'published');
  }
});

test('E-11 what is recorded must be complete: who, how, a real date not in the future, and only a yes can be withdrawn', async () => {
  const l = await listing();
  refused(await said(l.id, 'maybe'), 400, 'invalid_field', { field: 'decision' });
  for (const [extra, field] of [[{ saidBy: ' ' }, 'saidBy'], [{ method: 'rumour' }, 'method'], [{ decidedOn: '2026-02-31' }, 'decidedOn'], [{ decidedOn: '2099-01-01' }, 'decidedOn']]) refused(await said(l.id, 'granted', REP, extra), 400, 'invalid_field', { field });
  refused(await said(l.id, 'withdrawn'), 409, 'nothing_to_withdraw');
  refused(await said(await partner()), 409, 'not_a_directory_listing');
});

test('E-12 the policy is relaxed only by naming a known basis in the setting; a typing mistake leaves owner permission only', async () => {
  const bases = v => { process.env.GYM_DIRECTORY_PUBLICATION_BASES = v; return directoryPublicationBases(); };
  for (const v of ['', ' ', 'all', 'true', 'public_source,anything', '*']) assert.deepEqual(bases(v), ['owner_consent'], v);
  assert.deepEqual(bases(' public_source '), ['owner_consent', 'public_source']);
  const l = await listing();
  refused(await show(l.id, SUPERVISOR, { publicationBasis: 'admin_decision', publicationBasisNote: 'x' }), 409, 'not_eligible_to_publish');
  refused(await show(l.id, SUPERVISOR, { publicationBasis: 'public_source' }), 400, 'publication_basis_note_required');
  must(await show(l.id, SUPERVISOR, { publicationBasis: 'public_source', publicationBasisNote: 'Signboard' }));
  assert.deepEqual(publicationCheck({ gym: {}, permission: { decision: 'declined' }, bases: ['owner_consent', 'public_source'], basis: 'public_source' }).problems, ['owner_declined']);
});

// ── 3, 5. Dashboard and map ──
test('E-13 the dashboard counts listings and partner gyms apart; merged and archived records leave the totals', async () => {
  const get = async () => must(await call(routes.adminDirectoryOverview, REP));
  const a = await get();
  const draft = await listing({ adminDistrictId: 'tzd-mjini-magharibi-zanzibar-city' });
  await published({ adminDistrictId: 'tzd-arusha-arusha-city', coordinates: { lat: -3.37, lng: 36.68 }, checkedToday: true });
  await partner({ cityId: 'tz-arusha-city' }); await partner({ status: 'pending_verification' }); await partner({ status: 'suspended' }); await partner();
  const claimed = await listing(); await owner({ gymId: claimed.id, gymIds: [claimed.id] });
  const away = await listing(); must(await call(routes.adminDirectoryArchive, SUPERVISOR, { id: away.id, body: { reason: 'r' } }));
  const dup = await listing(); must(await call(routes.adminDirectoryMerge, SUPERVISOR, { id: dup.id, body: { intoGymId: draft.id, reason: 'r' } }));
  const b = await get();
  const more = (x, y, keys) => Object.fromEntries(keys.map(k => [k, y[k] - x[k]]));
  assert.equal(b.uniqueGyms - a.uniqueGyms, 7);
  assert.deepEqual(more(a.partners, b.partners, ['active', 'onboarding', 'suspended']), { active: 2, onboarding: 1, suspended: 1 });
  assert.deepEqual(more(a.listings, b.listings, ['total', 'unclaimed', 'claimedInactive', 'draft', 'published', 'missingPin', 'merged', 'archived']), { total: 3, unclaimed: 2, claimedInactive: 1, draft: 2, published: 1, missingPin: 2, merged: 1, archived: 1 });
  assert.deepEqual(more(a.verification, b.verification, ['never', 'ok']), { never: 2, ok: 1 });
  // The list has a view behind each of the two ownership counts.
  for (const [view, n] of [['unclaimed', b.listings.unclaimed], ['claimed', b.listings.claimedInactive]]) {
    const page = must(await call(routes.adminDirectoryList, REP, { query: { view } }));
    assert.deepEqual([page.total, page.items.every(i => i.ownershipStatus === view)], [n, true], view);
  }
  assert.deepEqual(more(a.permission, b.permission, ['none', 'granted']), { none: 2, granted: 1 });
  const arusha = o => o.coverage.regions.find(r => r.name === 'Arusha');
  assert.deepEqual(more(arusha(a), arusha(b), ['listings', 'published', 'activePartners']), { listings: 1, published: 1, activePartners: 1 });
  // A partner gym with no area is said to be missing from the table, not silently left out.
  assert.deepEqual(more(a.coverage, b.coverage, ['activePartnersWithoutRegion', 'activePartnersWithoutDistrict']), { activePartnersWithoutRegion: 1, activePartnersWithoutDistrict: 1 });
  assert.ok(b.coverage.districts.length >= 1);
});

test('E-14 the map: one kind per gym, light rows only, and the gyms that have no pin', async () => {
  const pin = { coordinates: { lat: -6.8, lng: 39.28 } };
  const draft = await listing({ ...pin, internalNotes: 'SECRET-NOTE', publicPhone: `07${String(Date.now()).slice(-8)}` }); const none = await listing();
  const shown = await published({ coordinates: { lat: -6.9, lng: 39.2 } });
  const closed = await listing({ coordinates: { lat: -6.7, lng: 39.1 } }); must(await call(routes.adminDirectoryOperating, REP, { id: closed.id, body: { operatingStatus: 'temporarily_closed', reason: 'r' } }));
  const claimed = await listing({ coordinates: { lat: -6.6, lng: 39.1 } }); await owner({ gymId: claimed.id, gymIds: [claimed.id] });
  const p = await partner(pin); const bare = await partner();
  const m = must(await call(routes.adminDirectoryMap, REP));
  const kind = Object.fromEntries(m.gyms.map(g => [g.id, g.kind]));
  assert.deepEqual([draft.id, shown, closed.id, claimed.id, p].map(id => kind[id]), ['draft', 'unclaimed', 'temporarily_closed', 'claimed_inactive', 'active_partner']);
  assert.ok([none.id, bare].every(id => m.missing.some(g => g.id === id) && !kind[id]));
  assert.deepEqual(Object.keys(m.gyms.find(g => g.id === draft.id)).sort(), ['adminDistrictId', 'adminRegionId', 'commercialStatus', 'id', 'kind', 'lat', 'listingVisibility', 'lng', 'name', 'neighbourhood', 'operatingStatus', 'type']);
  assert.ok(!JSON.stringify(m).includes('SECRET-NOTE'));
});

// ── 6. Verification ──
test('E-15 verification: last, next, status, by whom and the history; the period is a setting; nothing is unpublished or deleted', async () => {
  const id = await published();
  made.users.push(REP.sub); await users.insertAsync({ id: REP.sub, userType: 'admin', displayName: 'Field Rep', accountStatus: 'active', createdAt: at, updatedAt: at });
  must(await call(routes.adminDirectoryVerified, REP, { id, body: { note: 'Called the front desk' } }));
  let l = must(await call(routes.adminDirectoryGet, REP, { id })).listing;
  assert.deepEqual([l.verification.status, l.checkedBy, l.reverifyMonths], ['ok', 'Field Rep', 6]);
  const past = new Date(Date.now() - 100 * 86_400_000);
  await db('Gym').where({ id }).update({ infoVerifiedAt: past });
  const queue = async view => must(await call(routes.adminDirectoryList, REP, { query: { view, sort: 'due', limit: '100' } })).items.find(i => i.id === id);
  assert.equal(await queue('due'), undefined);
  process.env.GYM_DIRECTORY_REVERIFY_MONTHS = '3';
  const due = await queue('overdue');
  assert.deepEqual([due.verification.status, due.checkedBy, due.listingVisibility], ['overdue', 'Field Rep', 'published']);
  for (const [v, n] of [['0', 6], ['37', 6], ['x', 6], ['12', 12]]) { process.env.GYM_DIRECTORY_REVERIFY_MONTHS = v; assert.equal(directoryReverifyMonths(), n, v); }
  const checks = must(await call(routes.adminDirectoryHistory, REP, { id, query: { only: 'checked' } })).items;
  assert.deepEqual(checks.map(c => [c.action, c.by, c.reason]), [['gym_directory_checked', 'Field Rep', 'Called the front desk']]);
  assert.equal(verification('2026-08-31T10:00:00Z', { months: 6, now: new Date('2026-09-01') }).nextDueAt, '2027-02-28T10:00:00.000Z', 'a month without that day ends on its last');
  l = await row(id); assert.equal(l.listingVisibility, 'published');
});

// ── 3. Archive, id search, contacts, notes ──
test('E-16 archive puts a listing away without deleting it; restore brings it back, never published', async () => {
  const id = await published();
  refused(await call(routes.adminDirectoryArchive, SUPERVISOR, { id }), 400, 'reason_required');
  const l = must(await call(routes.adminDirectoryArchive, SUPERVISOR, { id, body: { reason: 'Listed twice by mistake' } })).listing;
  assert.deepEqual([l.listingVisibility, l.archiveReason, Boolean(l.archivedAt), l.can.edit], ['unlisted', 'Listed twice by mistake', true, false]);
  const ids = async view => must(await call(routes.adminDirectoryList, REP, { query: { view, limit: '100', q: id } })).items.map(i => i.id);
  assert.deepEqual([await ids('all'), await ids('archived')], [[], [id]]);
  refused(await show(id), 409, 'listing_archived'); refused(await state(id, ROOT, { listingVisibility: 'published' }), 409, 'listing_archived');
  refused(await said(id), 409, 'listing_archived'); must(await said(id, 'withdrawn'));
  await assert.rejects(db('Gym').where({ id }).update({ listingVisibility: 'published' }), e => e.code === '23514');
  refused(await call(routes.adminDirectoryArchive, SUPERVISOR, { id, body: { reason: 'r' } }), 409, 'listing_archived');
  const back = must(await call(routes.adminDirectoryRestore, SUPERVISOR, { id, body: { reason: 'It was the right one' } })).listing;
  assert.deepEqual([back.archivedAt, back.listingVisibility], [null, 'unlisted']);
  refused(await call(routes.adminDirectoryRestore, SUPERVISOR, { id, body: { reason: 'r' } }), 409, 'listing_not_archived');
  assert.ok(['gym_directory_archived', 'gym_directory_restored'].every(a => true) && (await actionsOf(id)).includes('gym_directory_archived'));
});

test('E-17 search by gym id, social links that go where they say, and internal notes that never leave the directory', async () => {
  const l = await listing({ internalNotes: 'Ask for Juma', socialLinks: { instagram: '@iron.gym_tz', facebook: 'facebook.com/irongym', whatsapp: 'https://wa.me/255700000000', tiktok: '' } });
  assert.deepEqual([l.internalNotes, l.socialLinks], ['Ask for Juma', { instagram: 'https://www.instagram.com/iron.gym_tz', facebook: 'https://facebook.com/irongym', whatsapp: 'https://wa.me/255700000000' }]);
  for (const socialLinks of [{ instagram: 'https://evil.test/x' }, { instagram: 'https://instagram.com.evil.test/x' }, { facebook: 'javascript:alert(1)' }, { myspace: 'x' }, { instagram: 'https://instagram.com/' }, { tiktok: 'https://user:pw@tiktok.com/x' }]) assert.equal(readListing({ socialLinks }, { prior: {} }).field, 'socialLinks', JSON.stringify(socialLinks));
  const find = async q => must(await call(routes.adminDirectoryList, REP, { query: { q } })).items.map(i => i.id);
  assert.deepEqual([await find(l.id), await find(l.id.replace('gym_', '').toUpperCase())], [[l.id], [l.id]]);
  const g = withoutDirectoryFields(await row(l.id));
  for (const k of ['internalNotes', 'socialLinks', 'archiveReason', 'infoVerifiedBy']) assert.ok(!(k in g), k);
});

test('E-17b UAT 17 Dec: a refused social link names its site, and a WhatsApp number becomes its wa.me link', () => {
  const read = socialLinks => readListing({ socialLinks }, { prior: {} });
  // The owner's iPhone run: spaces in a Facebook name and a plain WhatsApp number were refused with no site named.
  assert.deepEqual(read({ instagram: '@nguvuhub', facebook: '@Nguvu Hub Mbweni' }), { error: 'invalid_field', field: 'socialLinks', reason: 'invalid', status: 400, platform: 'facebook' });
  for (const [raw, link] of [['0766 554 433', 'https://wa.me/255766554433'], ['+255 766 554 433', 'https://wa.me/255766554433'], ['255766554433', 'https://wa.me/255766554433'], ['(0766) 554-433', 'https://wa.me/255766554433']]) {
    assert.deepEqual(read({ whatsapp: raw }).fields?.socialLinks, { whatsapp: link }, raw);
  }
  for (const raw of ['0766', '12345678901234567890', '+']) assert.equal(read({ whatsapp: raw }).platform, 'whatsapp', raw);
  assert.equal(read({ whatsapp: 'https://evil.test/255766554433' }).platform, 'whatsapp');
  // Every other site keeps its rule; a number is not a link there.
  assert.equal(read({ instagram: '0766554433' }).platform, 'instagram');
  assert.equal(read({ myspace: 'x' }).platform, undefined);
  assert.deepEqual([read({ instagram: '', tiktok: null }).fields?.socialLinks, read(null).fields?.socialLinks], [null, null]);
});

// ── 4. Quick Add ──
const quick = extra => ({ quick: true, name: `Quick ${uid('q')}`, adminRegionId: 'tzr-arusha', neighbourhood: 'Njiro', infoSource: 'Visited', requestId: randomUUID(), ...extra });
test('E-18 Quick Add: four facts are enough; always a draft, unclaimed, with nothing to sell; duplicates are checked first', async () => {
  const add = (extra, as = REP) => call(routes.adminDirectoryCreate, as, { body: quick(extra) });
  for (const k of ['name', 'adminRegionId', 'neighbourhood', 'infoSource']) refused(await add({ [k]: undefined }), 400, 'invalid_field', { field: k });
  const name = `Quick ${uid('q')}`;
  const { listing: l } = must(await add({ name, permission: { decision: 'granted', saidBy: 'Manager', method: 'visit' } }), 201); made.gyms.push(l.id);
  const g = await row(l.id);
  assert.deepEqual([g.listingVisibility, g.ownershipStatus, g.commercialStatus, g.tier, g.perVisitRate, g.publicationBasis], ['draft', 'unclaimed', 'none', null, null, 'none']);
  assert.deepEqual([l.permission.status, l.addedBy !== undefined, l.missing], ['granted', true, ['district', 'pin', 'contact', 'hours', 'description', 'photos', 'checked']]);
  refused(await add({ name }), 409, 'possible_duplicate'); // the same name in the same region, with no city or pin to tell them apart
  for (const k of ['listingVisibility', 'commercialStatus', 'ownershipStatus', 'tier', 'perVisitRate', 'publicationBasis']) refused(await add({ [k]: 'active' }), 400, 'unknown_field', { fields: [k] });
  const mine = must(await call(routes.adminDirectoryList, REP, { query: { view: 'mine', limit: '100' } })).items.map(i => i.id);
  assert.ok(mine.includes(l.id));
  assert.ok(!must(await call(routes.adminDirectoryList, SUPERVISOR, { query: { view: 'mine', limit: '100' } })).items.some(i => i.id === l.id));
});

test('E-19 the same send twice, one after the other or at the same moment, makes one listing; another person\'s is their own', async () => {
  const body = quick();
  const both = await Promise.all([1, 2, 3].map(() => call(routes.adminDirectoryCreate, REP, { body })));
  both.push(await call(routes.adminDirectoryCreate, REP, { body }));
  const ids = [...new Set(both.map(b => must(b, 201).listing.id))]; made.gyms.push(...ids);
  assert.equal(ids.length, 1);
  assert.equal((await db('Gym').where({ name: body.name })).length, 1);
  assert.equal((await actionsOf(ids[0])).filter(a => a === 'gym_directory_record_created').length, 1);
  refused(await call(routes.adminDirectoryCreate, SUPERVISOR, { body }), 409, 'possible_duplicate');
  refused(await call(routes.adminDirectoryCreate, REP, { body: { ...body, requestId: 'x y' } }), 400, 'invalid_field', { field: 'requestId' });
});

test('E-20 photos: an iPhone HEIC file gets its own answer, a large photo is made small, and a broken one is refused', async () => {
  const l = await listing(); const words = { description: 'Front', permission: 'supplied_by_gym', permissionNote: 'Manager', peopleConfirmed: 'true' };
  const add = buffer => svc.addPhoto({ id: l.id, file: { buffer }, body: words, actor: REP });
  const box = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(4), Buffer.from('mif1heic'), Buffer.alloc(200)]);
  assert.equal((await add(box)).error, 'heic_not_supported');
  const big = await sharp({ create: { width: 8000, height: 6000, channels: 3, background: '#4a7a5a' } }).jpeg().toBuffer();
  assert.ok((await add(big)).photoId, '48 megapixels');
  const jpeg = await sharp({ create: { width: 1800, height: 1200, channels: 3, noise: { type: 'gaussian', mean: 120, sigma: 40 } } }).jpeg().toBuffer();
  assert.ok((await add(jpeg.subarray(0, 4000))).error, 'an upload cut short is never stored');
  assert.equal((await db('GymListingPhoto').where({ gymId: l.id })).length, 1);
});
