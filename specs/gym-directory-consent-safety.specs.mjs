// Gym directory · consent and merge safety (owner approval 2026-12-15, Scope B; docs/gym-directory/29-consent-and-merge-safety.md).
// The owner's answer counts across merged records; a conflict blocks publishing until a new answer settles it; nothing
// (merging, undoing a merge, restoring, the older state route or a direct database write) gets round it; answers are never
// changed or deleted; photo permission can be withdrawn on its own. Through the real routes and guards, on the CI database.
// Synthetic data, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { gyms } from '../src/bootstrap/collections.mjs';
import { gymDirectoryService as svc } from '../src/bootstrap/services.mjs';
import * as routes from '../functions/gym-directory.mjs';
import { adminChangeGymState } from '../functions/gyms.mjs';
import { effectiveConsent, publicationCheck } from '../src/shared/gym-directory-rules.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

const uid = p => `${p}_cs_${randomUUID().slice(0, 8)}`;
const made = { gyms: [] };
const person = (name, ...aclPermissions) => ({ sub: uid(name), userType: 'admin', portalUser: true, aclPermissions });
const REP = person('rep', 'directory');
const SUPERVISOR = person('sup', 'directory_manage');
const ROOT = { sub: uid('root'), userType: 'admin' };
const OUTSIDER = person('oth', 'gyms', 'owners', 'audit');
beforeEach(() => { process.env.GYM_DIRECTORY = 'true'; delete process.env.GYM_DIRECTORY_PUBLICATION_BASES; routes.resetGymDirectoryLimits(); });
after(async () => {
  delete process.env.GYM_DIRECTORY;
  await db('Gym').whereIn('id', made.gyms).update({ listingVisibility: 'unlisted', publicationBasis: 'none', publicationBasisNote: null });
  await db('Gym').whereIn('id', made.gyms).update({ mergedIntoGymId: null });
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made.gyms).del();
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
async function listing(body = {}) {
  const { listing: l } = must(await call(routes.adminDirectoryCreate, REP, { body: { name: `Listing ${uid('n')}`, infoSource: 'staff visit', ...body } }), 201);
  made.gyms.push(l.id);
  return l;
}
const row = id => db('Gym').where({ id }).first();
const get = async id => must(await call(routes.adminDirectoryGet, REP, { id })).listing;
const said = (id, decision = 'granted', as = REP, extra = {}) => call(routes.adminDirectoryPermission, as, { id, body: { decision, saidBy: 'Asha, owner', method: 'visit', decidedOn: '2026-12-01', ...extra } });
const show = (id, as = SUPERVISOR) => call(routes.adminDirectoryVisibility, as, { id, body: { listingVisibility: 'published', reason: 'ready' } });
const merge = (id, into, as = SUPERVISOR) => call(routes.adminDirectoryMerge, as, { id, body: { intoGymId: into, reason: 'same gym' } });
const separate = id => call(routes.adminDirectorySeparate, SUPERVISOR, { id, body: { reason: 'not the same gym' } });
const state = (id, changes) => call(adminChangeGymState, ROOT, { id, body: { reason: 'r', ...changes } });
const sqlSays = async id => (await db.raw('SELECT gym_effective_permission(?) AS d', [id])).rows[0].d ?? 'none';
const actionsOf = async id => must(await call(routes.adminDirectoryHistory, REP, { id })).items;
/** Give a record the answer `a`: none, granted, declined, or withdrawn (a yes, then taken back). */
async function answer(id, a) {
  if (a === 'none') return;
  if (a === 'withdrawn') must(await said(id, 'granted'));
  must(await said(id, a));
}
const ANSWERS = ['none', 'granted', 'declined', 'withdrawn'];
/** The decision matrix (docs 29 §2): K = the kept listing, D = the duplicate merged into it, D's answer given after K's. */
const expected = (k, d) => {
  if (k === 'none') return d;
  if (d === 'none') return k;
  if (k === 'granted' && d === 'granted') return 'granted';
  if (k !== 'granted' && d !== 'granted') return d; // both a no: the newest
  return 'conflict';
};

test('C-01 every combination of answers on the kept listing and the merged duplicate: the status, publishing, and a published listing taken down', async () => {
  for (const k of ANSWERS) {
    for (const d of ANSWERS) {
      const K = await listing(); const D = await listing();
      await answer(K.id, k);
      if (k === 'granted') must(await show(K.id));
      await answer(D.id, d);
      must(await merge(D.id, K.id));
      const want = expected(k, d); const label = `kept ${k}, duplicate ${d}`;
      const l = await get(K.id);
      assert.equal(l.permission.status, want, label);
      assert.equal(await sqlSays(K.id), want, `${label} (database)`);
      assert.equal(l.permission.own, k, label);
      assert.equal(Boolean(l.permission.conflict), want === 'conflict', label);
      const published = (await row(K.id)).listingVisibility === 'published';
      if (k === 'granted') {
        assert.equal(published, want === 'granted', `${label}: still published only with a yes`);
        if (!published) assert.equal((await actionsOf(K.id)).find(i => i.action === 'gym_directory_unpublished')?.reason, want === 'conflict' ? 'consent_conflict' : `owner_${want === 'declined' ? 'declined' : 'withdrew'}`, label);
      } else {
        const out = await show(K.id);
        if (want === 'granted') must(out); else refused(out, 409, 'not_eligible_to_publish');
      }
    }
  }
});

test('C-02 the JavaScript rule and the database rule agree, including who settles a conflict and when', () => {
  const at = (s, d, ms) => ({ gymId: s, decision: d, seq: ms, recordedAt: new Date(ms).toISOString() });
  assert.equal(effectiveConsent({ gymId: 'k', latest: [] }), null);
  assert.equal(effectiveConsent({ gymId: 'k', latest: [at('k', 'granted', 1), at('d', 'declined', 2)], lastMergeAt: new Date(3) }), 'conflict');
  // The kept gym's answer is the newest but came before the merge: still a conflict.
  assert.equal(effectiveConsent({ gymId: 'k', latest: [at('k', 'granted', 5), at('d', 'declined', 2)], lastMergeAt: new Date(9) }), 'conflict');
  // A new answer on the kept gym after the merge settles it, either way.
  assert.equal(effectiveConsent({ gymId: 'k', latest: [at('k', 'granted', 10), at('d', 'declined', 2)], lastMergeAt: new Date(9) }), 'granted');
  assert.equal(effectiveConsent({ gymId: 'k', latest: [at('k', 'declined', 10), at('d', 'granted', 2)], lastMergeAt: new Date(9) }), 'declined');
  // A newer answer on the duplicate reopens it.
  assert.equal(effectiveConsent({ gymId: 'k', latest: [at('k', 'granted', 10), at('d', 'declined', 11)], lastMergeAt: new Date(9) }), 'conflict');
  assert.deepEqual(publicationCheck({ gym: {}, permission: { decision: 'conflict' }, bases: ['owner_consent', 'public_source'], basis: 'public_source' }).problems, ['consent_conflict']);
});

test('C-03 a conflict is settled only by a new answer on the kept listing; a later no on the merged record takes it down again', async () => {
  const K = await listing(); const D = await listing();
  must(await said(K.id)); must(await said(D.id, 'declined')); must(await merge(D.id, K.id));
  refused(await show(K.id), 409, 'not_eligible_to_publish', { problems: ['consent_conflict'] });
  // Nobody can record a yes on the merged record itself to get round it.
  refused(await said(D.id, 'granted'), 409, 'listing_merged');
  must(await said(K.id, 'granted', REP, { note: 'Owner confirmed after the duplicate was found' }));
  assert.equal((await get(K.id)).permission.status, 'granted');
  must(await show(K.id));
  // The owner's earlier no on the duplicate is still there, with who said it and when.
  const history = (await get(K.id)).permission.history;
  assert.deepEqual(history.filter(h => h.from?.id === D.id).map(h => h.decision), ['declined']);
  // A new no given on the merged record counts for the kept listing at once.
  must(await said(D.id, 'declined', REP, { note: 'Called again' }));
  assert.equal((await row(K.id)).listingVisibility, 'unlisted');
  assert.equal((await get(K.id)).permission.status, 'conflict');
  assert.equal((await actionsOf(K.id))[0].reason, 'consent_conflict');
});

test('C-04 undoing a merge, restoring and the older state route publish nothing and get round nothing', async () => {
  const K = await listing(); const D = await listing();
  must(await said(K.id)); must(await show(K.id)); must(await said(D.id, 'declined'));
  must(await merge(D.id, K.id));
  assert.equal((await row(K.id)).listingVisibility, 'unlisted');
  // The older admin state route, even for a super-admin.
  refused(await state(K.id, { listingVisibility: 'published' }), 409, 'not_eligible_to_publish');
  // Archive and restore: back unpublished, and still not publishable.
  must(await call(routes.adminDirectoryArchive, SUPERVISOR, { id: K.id, body: { reason: 'r' } }));
  must(await call(routes.adminDirectoryRestore, SUPERVISOR, { id: K.id, body: { reason: 'r' } }));
  assert.equal((await row(K.id)).listingVisibility, 'unlisted');
  refused(await show(K.id), 409, 'not_eligible_to_publish');
  // Undo the merge: neither record is published by it; each is judged on its own answers again.
  must(await separate(D.id));
  assert.deepEqual([(await row(K.id)).listingVisibility, (await row(D.id)).listingVisibility], ['unlisted', 'unlisted']);
  assert.equal((await get(K.id)).permission.status, 'granted');
  assert.equal((await get(D.id)).permission.status, 'declined');
  refused(await show(D.id), 409, 'not_eligible_to_publish');
  must(await show(K.id)); // its own yes, checked again by a supervisor
});

test('C-04b a listing published on a merged record\'s yes comes down when that merge is undone', async () => {
  const K = await listing(); const D = await listing();
  must(await said(D.id)); must(await merge(D.id, K.id));
  assert.equal((await get(K.id)).permission.status, 'granted');
  must(await show(K.id));
  must(await separate(D.id));
  assert.equal((await row(K.id)).listingVisibility, 'unlisted');
  assert.equal((await actionsOf(K.id))[0].reason, 'owner_permission_missing');
  refused(await show(K.id), 409, 'not_eligible_to_publish');
  // The same through a direct database write.
  must(await merge(D.id, K.id)); must(await show(K.id));
  await db('Gym').where({ id: D.id }).update({ mergedIntoGymId: null });
  assert.equal((await row(K.id)).listingVisibility, 'unlisted');
});

test('C-05 the database refuses a publish under a conflict, and any change or deletion of an answer, whichever code asks', async () => {
  const K = await listing(); const D = await listing();
  must(await said(K.id)); must(await said(D.id, 'declined')); must(await merge(D.id, K.id));
  await assert.rejects(db('Gym').where({ id: K.id }).update({ listingVisibility: 'published', publicationBasis: 'owner_consent', publicationBasisNote: 'x' }), /gym_publication_permission|no owner permission/);
  const [first] = await db('GymPublicationPermission').where({ gymId: K.id });
  await assert.rejects(db('GymPublicationPermission').where({ id: first.id }).update({ decision: 'declined' }), /never changed or deleted/);
  await assert.rejects(db('GymPublicationPermission').where({ id: first.id }).del(), /never changed or deleted/);
  assert.equal((await db('GymPublicationPermission').where({ id: first.id }).first()).decision, 'granted');
  // A future counsel-approved erasure can still run, deliberately.
  await db.transaction(async (q) => { await q.raw(`SET LOCAL fitflex.consent_erasure = 'approved'`); await q('GymPublicationPermission').where({ id: first.id }).update({ saidBy: '[erased]' }); });
  assert.equal((await db('GymPublicationPermission').where({ id: first.id }).first()).saidBy, '[erased]');
  // Deleting a whole gym still takes its answers with it.
  const gone = await listing(); must(await said(gone.id));
  await gyms.removeAsync(g => g.id === gone.id).catch(() => {});
  await db('Gym').where({ id: gone.id }).del();
  assert.equal((await db('GymPublicationPermission').where({ gymId: gone.id })).length, 0);
});

test('C-06 a correction is a new answer that names the earlier one, which stays as it was', async () => {
  const K = await listing(); const other = await listing();
  must(await said(K.id, 'declined', REP, { saidBy: 'Wrong person' }));
  const wrong = (await get(K.id)).permission.history[0];
  refused(await said(K.id, 'granted', REP, { corrects: wrong.id }), 400, 'invalid_field', { field: 'note' });
  must(await said(other.id));
  const elsewhere = (await get(other.id)).permission.history[0];
  refused(await said(K.id, 'granted', REP, { corrects: elsewhere.id, note: 'x' }), 400, 'invalid_field', { field: 'corrects' });
  must(await said(K.id, 'granted', REP, { corrects: wrong.id, note: 'Recorded on the wrong gym by mistake', saidBy: 'Asha, owner' }));
  const [now, before] = (await get(K.id)).permission.history;
  assert.deepEqual([now.decision, now.correctsId, before.id, before.saidBy, before.decision], ['granted', wrong.id, wrong.id, 'Wrong person', 'declined']);
});

test('C-07 merges and answers at the same moment: the kept listing is never left published without a yes', async () => {
  for (let i = 0; i < 6; i += 1) {
    const K = await listing(); const D = await listing();
    must(await said(K.id)); must(await said(D.id));
    must(await merge(D.id, K.id));
    // A no on the merged record against a publish of the kept one.
    await Promise.all([said(D.id, 'declined'), i % 2 ? show(K.id) : state(K.id, { listingVisibility: 'published' })]);
    const k = await row(K.id);
    assert.ok(k.listingVisibility !== 'published' || (await sqlSays(K.id)) === 'granted', `round ${i}`);
    assert.equal(await sqlSays(K.id), 'conflict');
    assert.notEqual(k.listingVisibility, 'published');
  }
  for (let i = 0; i < 6; i += 1) {
    const K = await listing(); const D = await listing();
    must(await said(K.id)); must(await said(D.id, 'declined'));
    await Promise.all([merge(D.id, K.id), show(K.id)]);
    assert.notEqual((await row(K.id)).listingVisibility, 'published', `merge round ${i}`);
  }
});

test('C-08 the kept listing shows the merged records with their answers and checks; nothing about them is lost', async () => {
  const K = await listing(); const D = await listing({ checkedToday: true });
  must(await said(D.id, 'declined'));
  must(await merge(D.id, K.id));
  const l = await get(K.id);
  assert.equal(l.mergedRecords.length, 1);
  const [m] = l.mergedRecords;
  assert.deepEqual([m.id, m.permission, Boolean(m.checkedAt), Boolean(m.mergedAt)], [D.id, 'declined', true, true]);
  assert.equal(l.permission.history[0].from.id, D.id);
  assert.ok((await row(D.id)).mergedAt);
  must(await separate(D.id));
  assert.equal((await row(D.id)).mergedAt, null);
  assert.deepEqual((await get(K.id)).mergedRecords, []);
});

async function photo() {
  const buffer = await sharp({ create: { width: 1800, height: 1200, channels: 3, background: '#4a7a5a' } }).jpeg().toBuffer();
  return { buffer, filename: 'p.jpg' };
}
const words = { description: 'Front entrance', permission: 'supplied_by_gym', permissionNote: 'Manager, 2 Dec 2026', peopleConfirmed: 'true' };
const withdraw = (id, photoId, as = REP, body = { reason: 'Gym asked', saidBy: 'Manager', method: 'phone' }) => call(routes.adminDirectoryPhotoWithdraw, as, { params: { id, photoId }, body });
const reinstate = (id, photoId, as = SUPERVISOR, body = { reason: 'Gym agreed again', permission: 'supplied_by_gym', permissionNote: 'Manager, 14 Dec 2026' }) => call(routes.adminDirectoryPhotoReinstate, as, { params: { id, photoId }, body });
const file = (id, photoId, as = SUPERVISOR) => call(routes.adminDirectoryPhotoFile, as, { params: { id, photoId }, query: { size: 'small' } });

test('C-09 photo permission is withdrawn on its own: kept with its history, never served, edited or counted; only a supervisor can put it back', async () => {
  const l = await listing();
  const ids = [];
  for (const description of ['One', 'Two']) ids.push((await svc.addPhoto({ id: l.id, file: await photo(), body: { ...words, description }, actor: REP })).photoId);
  must(await file(l.id, ids[0]));
  for (const [body, field] of [[{ saidBy: 'M', method: 'phone' }, null], [{ reason: 'r', method: 'phone' }, 'saidBy'], [{ reason: 'r', saidBy: 'M', method: 'rumour' }, 'method']]) {
    const out = await withdraw(l.id, ids[0], REP, body);
    if (field) refused(out, 400, 'invalid_field', { field }); else refused(out, 400, 'reason_required');
  }
  must(await withdraw(l.id, ids[0]));
  refused(await withdraw(l.id, ids[0]), 409, 'photo_withdrawn');
  // Never served again, to anyone; not editable; not counted.
  refused(await file(l.id, ids[0]), 410, 'photo_withdrawn');
  refused(await file(l.id, ids[0], ROOT), 410, 'photo_withdrawn');
  refused(await call(routes.adminDirectoryPhotoEdit, SUPERVISOR, { params: { id: l.id, photoId: ids[0] }, body: { description: 'New' } }), 409, 'photo_withdrawn');
  const after1 = await get(l.id);
  const p = after1.photos.find(x => x.id === ids[0]);
  assert.deepEqual([p.withdrawn.reason, p.withdrawn.saidBy, p.withdrawn.method, Boolean(p.withdrawn.at)], ['Gym asked', 'Manager', 'phone', true]);
  must(await file(l.id, ids[1]));
  // Putting it back: a supervisor, with the permission said again.
  refused(await reinstate(l.id, ids[0], REP), 403, 'acl_forbidden');
  refused(await reinstate(l.id, ids[0], SUPERVISOR, { reason: 'r', permission: 'supplied_by_gym' }), 400, 'invalid_field', { field: 'permissionNote' });
  must(await reinstate(l.id, ids[0]));
  must(await file(l.id, ids[0]));
  const actions = (await actionsOf(l.id)).map(i => i.action);
  assert.ok(actions.includes('gym_directory_photo_withdrawn') && actions.includes('gym_directory_photo_reinstated'));
  refused(await reinstate(l.id, ids[0]), 409, 'photo_not_withdrawn');
});

test('C-10 a withdrawn photo leaves the photo count, and anyone outside the directory gets nothing', async () => {
  const l = await listing();
  const ids = [];
  for (let i = 0; i < 5; i += 1) ids.push((await svc.addPhoto({ id: l.id, file: await photo(), body: { ...words, description: `P${i}` }, actor: REP })).photoId);
  assert.equal((await svc.addPhoto({ id: l.id, file: await photo(), body: words, actor: REP })).error, 'too_many_photos');
  must(await withdraw(l.id, ids[0]));
  const sixth = await svc.addPhoto({ id: l.id, file: await photo(), body: words, actor: REP });
  assert.ok(sixth.photoId, JSON.stringify(sixth.error));
  // Five shown again: the withdrawn one cannot come back without making room.
  refused(await reinstate(l.id, ids[0]), 409, 'too_many_photos');
  for (const r of [routes.adminDirectoryPhotoWithdraw, routes.adminDirectoryPhotoReinstate]) {
    assert.equal((await call(r, OUTSIDER, { params: { id: l.id, photoId: ids[1] }, body: { reason: 'r', saidBy: 'M', method: 'phone' } })).statusCode, 403);
    assert.equal((await call(r, null, { params: { id: l.id, photoId: ids[1] } })).statusCode, 401);
  }
  // Withdrawal also works on a merged record, so a gym that objects never waits.
  const K = await listing(); must(await merge(l.id, K.id));
  must(await withdraw(l.id, ids[1]));
});
