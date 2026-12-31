// Gym directory Phase 4 · owner claims (GYM_CLAIMS; docs/gym-claims.md). Through the real routes and guards, on the CI database;
// papers are kept in that database, so nothing leaves the test. Synthetic data, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { gyms } from '../src/bootstrap/collections.mjs';
import { gymGate, ownerGymService, orgMembershipService } from '../src/bootstrap/services.mjs';
import { createGymClaimService } from '../src/services/gym-claim-service.mjs';
import { GYM_PURPOSES } from '../src/shared/gym-eligibility.mjs';
import { approvalProblem, coolOffUntil, readClaim } from '../src/shared/gym-claim-rules.mjs';
import * as directory from '../functions/gym-directory.mjs';
import * as claims from '../functions/gym-claims.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

const uid = p => `${p}_gc_${randomUUID().slice(0, 8)}`;
const made = { gyms: [], users: [], persons: [] };
const staff = (name, ...aclPermissions) => ({ sub: uid(name), userType: 'admin', portalUser: true, aclPermissions });
const REP = staff('rep', 'directory');
const SUPERVISOR = staff('sup', 'directory_manage');
const OUTSIDER = staff('oth', 'gyms', 'owners', 'approvals');

beforeEach(() => {
  process.env.GYM_DIRECTORY = 'true'; process.env.GYM_CLAIMS = 'true';
  directory.resetGymDirectoryLimits(); claims.resetGymClaimLimits();
});
after(async () => {
  delete process.env.GYM_DIRECTORY; delete process.env.GYM_CLAIMS;
  await db('GymClaim').whereIn('gymId', made.gyms).del();
  await db('OrgMembership').whereIn('personId', made.persons).del().catch(() => {});
  await db('Notification').whereIn('userId', made.users).del().catch(() => {});
  await db('LoginIdentifier').whereIn('personId', made.persons).del();
  await db('User').whereIn('id', made.users).del();
  await db('Gym').whereIn('id', made.gyms).update({ listingVisibility: 'unlisted', publicationBasis: 'none', publicationBasisNote: null });
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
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
const gymRow = id => db('Gym').where({ id }).first();

/** A gym owner's account, with a verified phone unless told otherwise. */
async function owner({ verified = true, ...extra } = {}) {
  const person = uid('per'); const id = uid('own');
  const phone = `+2557${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  await db('Person').insert({ id: person, status: 'active' }); made.persons.push(person);
  await db('User').insert({ id, userType: 'gym_operator', displayName: `Owner ${id}`, personId: person, accountStatus: 'active', approvalStatus: 'approved', phone, updatedAt: new Date(), ...extra }); made.users.push(id);
  if (verified) await db('LoginIdentifier').insert({ id: uid('lid'), personId: person, type: 'phone', value: phone, normalizedValue: phone, verifiedAt: new Date(), status: 'active' });
  return { sub: id, userType: 'gym_operator', phone };
}
/** A directory listing; published with the owner's recorded permission unless told otherwise. */
async function listing({ published = true, publicPhone = `+2556${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, ...body } = {}) {
  const { listing: l } = must(await call(directory.adminDirectoryCreate, REP, { body: { name: `Claimable ${uid('n')}`, infoSource: 'staff visit', ...(publicPhone ? { publicPhone } : {}), ...body } }), 201);
  made.gyms.push(l.id);
  if (published) {
    must(await call(directory.adminDirectoryPermission, REP, { id: l.id, body: { decision: 'granted', saidBy: 'Asha, owner', method: 'visit', decidedOn: '2026-12-01' } }));
    must(await call(directory.adminDirectoryVisibility, SUPERVISOR, { id: l.id, body: { listingVisibility: 'published', reason: 'ready' } }));
  }
  return l;
}
const submit = (as, gymId, extra = {}) => call(claims.ownerGymClaimSubmit, as, { body: { gymId, role: 'owner', contactPhone: '0712000999', ...extra } });
const claimOf = async (as, gymId, extra) => must(await submit(as, gymId, extra), 201).claim;
const decide = (id, body, as = SUPERVISOR) => call(claims.adminGymClaimDecision, as, { id, body });
const statusOf = async id => (await gymRow(id)).ownershipStatus;

/** The same service, with the notices kept here. */
const told = [];
const withFiles = createGymClaimService({ db, gyms, enabled: () => true, verifiedContactsOf: async () => [{ type: 'phone', value: 'x' }], notify: async (userId, m) => { told.push({ userId, ...m }); } });
const picture = () => sharp({ create: { width: 40, height: 30, channels: 3, background: '#335577' } }).jpeg().toBuffer();
async function addPaper(as, id, kind = 'business_licence') {
  const out = await withFiles.addEvidence({ id, kind, file: { buffer: await picture(), filename: '../../licence é.jpg' }, actor: as });
  assert.equal(out.error, undefined, JSON.stringify(out));
  return out.claim.evidence.at(-1);
}

test('CL-01 off by default: every route answers 404 until both switches are on, whoever asks', async () => {
  const as = await owner();
  for (const [dir, cl] of [[undefined, undefined], ['true', undefined], [undefined, 'true']]) {
    if (dir) process.env.GYM_DIRECTORY = dir; else delete process.env.GYM_DIRECTORY;
    if (cl) process.env.GYM_CLAIMS = cl; else delete process.env.GYM_CLAIMS;
    for (const [name, route] of Object.entries(claims)) {
      if (!route?.path) continue;
      refused(await call(route, name.startsWith('admin') ? SUPERVISOR : as, { params: { id: 'x', evidenceId: 'y' } }), 404, 'feature_disabled');
    }
  }
});

test('CL-02 who may use what: owners their own side, supervisors the review; nobody else', async () => {
  const as = await owner(); const member = { sub: uid('mem'), userType: 'member' };
  for (const [name, route] of Object.entries(claims)) {
    if (!route?.path || name === 'meGymOwnerStart') continue; // open to other roles: CL-06c
    const isAdmin = name.startsWith('admin'); const at = { params: { id: 'x', evidenceId: 'y' } };
    assert.equal((await call(route, null, at)).statusCode, 401, name);
    assert.equal((await call(route, member, at)).statusCode, 403, name);
    if (isAdmin) for (const no of [as, REP, OUTSIDER]) assert.equal((await call(route, no, at)).statusCode, 403, name);
    else assert.equal((await call(route, SUPERVISOR, at)).statusCode, 403, name);
  }
});

test('CL-03 only listings the public can see are found or claimed, with only what the public sees', async () => {
  const as = await owner(); const word = uid('zed');
  const shown = await listing({ name: `${word} shown`, internalNotes: 'private words' });
  const draft = await listing({ name: `${word} draft`, published: false });
  const { gyms: found } = must(await call(claims.ownerClaimableGyms, as, { query: { q: word } }));
  assert.deepEqual(found.map(g => g.id), [shown.id]);
  assert.deepEqual(Object.keys(found[0]).sort(), ['address', 'area', 'claimedByMe', 'id', 'name']);
  refused(await submit(as, draft.id), 404, 'gym_not_claimable');
  refused(await submit(as, 'gym_nope'), 404, 'gym_not_claimable');
  refused(await call(claims.ownerClaimableGyms, as, { query: { q: 'a' } }), 400, 'invalid_filter');
  assert.deepEqual(must(await call(claims.ownerClaimableGyms, as, { query: { q: '%%' } })).gyms, []); // % is a letter here, not "anything"
  // The owner takes the permission back: the listing is gone from here at once.
  must(await call(directory.adminDirectoryPermission, REP, { id: shown.id, body: { decision: 'withdrawn', saidBy: 'Asha, owner', method: 'phone' } }));
  refused(await submit(as, shown.id), 404, 'gym_not_claimable');
});

test('CL-04 a claim needs a reachable person and honest fields; the same one twice is one', async () => {
  const g = await listing();
  refused(await submit(await owner({ verified: false }), g.id), 403, 'contact_not_verified');
  refused(await submit(await owner({ accountStatus: 'suspended' }), g.id), 403, 'account_suspended'); // stopped at the door, before the service
  const as = await owner();
  refused(await submit(as, g.id, { role: 'boss' }), 400, 'invalid_field');
  refused(await submit(as, g.id, { contactPhone: '12' }), 400, 'invalid_field');
  refused(await submit(as, g.id, { contactEmail: 'nope' }), 400, 'invalid_field');
  assert.equal(await statusOf(g.id), 'unclaimed');
  const both = await Promise.all([submit(as, g.id), submit(as, g.id)]);
  assert.deepEqual(both.map(o => o.statusCode).sort(), [201, 409]);
  assert.equal(await statusOf(g.id), 'claim_pending');
  const mine = must(await call(claims.ownerGymClaims, as)).claims;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].contactPhone, '+255712000999');
  assert.equal(JSON.stringify(mine).includes('internalNote'), false);
});

test('CL-05 the gym follows its open claims: one waits, two are a dispute, none is unclaimed; a claim changes nothing else', async () => {
  const g = await listing(); const before = await gymRow(g.id);
  const [a, b] = [await owner(), await owner()];
  const first = await claimOf(a, g.id);
  const second = await claimOf(b, g.id);
  assert.equal(await statusOf(g.id), 'disputed');
  // Neither is told about the other, and neither can touch the other's.
  assert.equal(must(await call(claims.ownerClaimableGyms, b, { query: { q: g.name } })).gyms[0].claimedByMe, true);
  refused(await call(claims.ownerGymClaimWithdraw, b, { id: first.id }), 404, 'claim_not_found');
  must(await call(claims.ownerGymClaimWithdraw, a, { id: first.id }));
  assert.equal(await statusOf(g.id), 'claim_pending');
  refused(await call(claims.ownerGymClaimWithdraw, a, { id: first.id }), 409, 'claim_closed');
  must(await call(claims.ownerGymClaimWithdraw, b, { id: second.id }));
  const now = await gymRow(g.id);
  assert.deepEqual({ ...now, updatedAt: 0 }, { ...before, updatedAt: 0 });
});

test('CL-06 papers: private, cleaned, at most five, only on my open claim; every look by staff is recorded', async () => {
  const g = await listing(); const as = await owner(); const other = await owner();
  const c = await claimOf(as, g.id);
  const paper = await addPaper(as, c.id);
  assert.equal(paper.fileName, 'licence é.jpg');
  assert.equal(JSON.stringify(must(await call(claims.ownerGymClaims, as))).includes('storageKey'), false);
  const add = (who, over = {}) => withFiles.addEvidence({ id: c.id, kind: 'other', file: { buffer: Buffer.from('just some words, not a picture'), filename: 'x.jpg' }, actor: who, ...over });
  assert.equal((await add(as)).error, 'unsupported_file_type');
  assert.equal((await add(as, { kind: 'selfie' })).error, 'invalid_field');
  assert.equal((await add(as, { file: null })).error, 'no_file_provided');
  assert.equal((await add(other)).error, 'claim_not_found');
  for (let i = 0; i < 4; i += 1) await addPaper(as, c.id, 'other');
  assert.equal((await add(as)).error, 'too_many_documents');
  const seen = await withFiles.evidenceFile({ id: c.id, evidenceId: paper.id, actor: SUPERVISOR });
  assert.equal(seen.file.mimeType, 'image/jpeg');
  assert.equal((await withFiles.evidenceFile({ id: c.id, evidenceId: paper.id, actor: REP })).error, 'acl_forbidden');
  assert.equal((await withFiles.evidenceFile({ id: 'gcl_other', evidenceId: paper.id, actor: SUPERVISOR })).error, 'document_not_found');
  const looks = await db('AuditLog').where({ target: c.id, action: 'gym_claim_document_viewed' });
  assert.deepEqual(looks.map(l => l.actor), [SUPERVISOR.sub]);
  assert.equal(JSON.stringify(must(await call(claims.adminGymClaim, SUPERVISOR, { id: c.id }))).includes('storageKey'), false);
});

test('CL-06b a paper sent as the portal sends it is saved with the claim, opens byte for byte, and needs no file storage service', async () => {
  const storage = process.env.ZEBRA_BASE_URL; delete process.env.ZEBRA_BASE_URL;
  try {
    const g = await listing(); const as = await owner(); const c = await claimOf(as, g.id);
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 256)), Buffer.from('\n%%EOF')]);
    const send = async (kind, bytes, name) => {
      const form = new FormData(); form.append('kind', kind); form.append('file', new Blob([bytes], { type: 'application/pdf' }), name);
      const web = new Request('http://localhost/x', { method: 'POST', body: form });
      const req = Object.assign(Readable.from([Buffer.from(await web.arrayBuffer())]), { method: 'POST', headers: { authorization: `Bearer ${sign(as)}`, 'content-type': web.headers.get('content-type') }, params: { id: c.id }, query: {} });
      const out = res();
      for (const guard of guardList(claims.ownerGymClaimEvidence.onGuard)) { let ok = false; await guard(req, out, () => { ok = true; }); if (!ok) return out; }
      await claims.ownerGymClaimEvidence.onRequest(req, out);
      return out;
    };
    const { claim } = must(await send('business_licence', pdf, 'leseni.pdf'), 201);
    assert.deepEqual(claim.evidence.map(e => [e.kind, e.fileName, e.mimeType, e.sizeBytes, e.status]), [['business_licence', 'leseni.pdf', 'application/pdf', pdf.length, 'pending']]);
    let sent = null; const out = Object.assign(res(), { end(b) { sent = b; } });
    const req = { method: 'GET', headers: { authorization: `Bearer ${sign(SUPERVISOR)}` }, params: { id: c.id, evidenceId: claim.evidence[0].id }, query: {} };
    for (const guard of guardList(claims.adminGymClaimEvidenceFile.onGuard)) { let ok = false; await guard(req, out, () => { ok = true; }); assert.ok(ok, JSON.stringify(out.body)); }
    await claims.adminGymClaimEvidenceFile.onRequest(req, out);
    assert.equal(out.statusCode, 200); assert.ok(Buffer.isBuffer(sent) && sent.equals(pdf));
    refused(await send('other', Buffer.from('just some words here'), 'x.pdf'), 400, 'unsupported_file_type');
    // The paper goes with its record.
    await db('GymClaimEvidence').where({ id: claim.evidence[0].id }).del();
    assert.equal(await db('GymClaimEvidenceFile').where({ evidenceId: claim.evidence[0].id }).first(), undefined);
  } finally { if (storage !== undefined) process.env.ZEBRA_BASE_URL = storage; }
});

test('CL-06c someone with no gym owner role opens one, claims a listed gym with it, and is linked to that gym only', async () => {
  const person = uid('per'); const id = uid('mem');
  const phone = `+2557${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`; const email = `${id}@example.test`;
  await db('Person').insert({ id: person, status: 'active' }); made.persons.push(person);
  await db('User').insert({ id, userType: 'member', displayName: 'Asha Member', personId: person, accountStatus: 'active', approvalStatus: 'approved', phone, email, updatedAt: new Date() }); made.users.push(id);
  await db('LoginIdentifier').insert({ id: uid('lid'), personId: person, type: 'phone', value: phone, normalizedValue: phone, verifiedAt: new Date(), status: 'active' });
  const member = { sub: id, userType: 'member' };
  const start = as => call(claims.meGymOwnerStart, as);
  refused(await start(null), 401, 'unauthenticated');
  refused(await start(SUPERVISOR), 404, 'user_not_found');
  const g = await listing();
  refused(await call(claims.ownerGymClaims, member), 403, 'forbidden');

  const first = must(await start(member)); made.users.push(first.personaId);
  assert.equal(first.created, true);
  // Asked again, by the member or by the new role: the same role, and never a second one.
  assert.deepEqual(must(await start(member)), { personaId: first.personaId, created: false });
  const as = { sub: first.personaId, userType: 'gym_operator' };
  assert.deepEqual(must(await start(as)), { personaId: first.personaId, created: false });
  const row = await db('User').where({ id: first.personaId }).first();
  assert.deepEqual([row.userType, row.personId, row.email, row.gymId, row.onboardingCompleted, (row.gymIds ?? []).length], ['gym_operator', person, email, null, true, 0]);
  assert.equal((await db('AuditLog').where({ target: first.personaId, action: 'persona_added' })).length, 1);

  const c = await claimOf(as, g.id);
  must(await decide(c.id, { decision: 'approve', checks: ['site_visit'] }));
  assert.deepEqual((await db('User').where({ id: first.personaId }).first()).gymIds, [g.id]);
  assert.equal((await db('User').where({ id }).first()).gymId, null);

  await db('User').where({ id: first.personaId }).update({ accountStatus: 'suspended' });
  refused(await start(member), 403, 'account_not_allowed');
});

test('CL-07 approval needs real checks: a visit, or an accepted paper and a call to the number on the listing', async () => {
  const g = await listing(); const as = await owner(); const c = await claimOf(as, g.id);
  const approve = checks => decide(c.id, { decision: 'approve', checks });
  refused(await approve([]), 409, 'checks_required');
  refused(await approve(['a_feeling']), 409, 'checks_required');
  refused(await approve(['called_listed_phone']), 409, 'checks_not_enough');
  refused(await approve(['document', 'called_listed_phone']), 409, 'no_accepted_document');
  const paper = await addPaper(as, c.id);
  const review = body => call(claims.adminGymClaimEvidenceReview, SUPERVISOR, { params: { id: c.id, evidenceId: paper.id }, body });
  refused(await review({ decision: 'reject' }), 400, 'invalid_field');
  must(await review({ decision: 'accept' }));
  refused(await approve(['document']), 409, 'checks_not_enough');
  assert.equal(await statusOf(g.id), 'claim_pending');
  const done = must(await approve(['document', 'called_listed_phone'])).claim;
  assert.deepEqual([done.status, done.can.decide], ['approved', false]);
  refused(await approve(['site_visit']), 409, 'claim_closed');
  assert.equal(approvalProblem({ checks: ['document', 'called_listed_phone'], acceptedDocuments: 1, listedPhone: null }), 'listing_has_no_phone');
});

test('CL-08 approval links the account to the same gym, refuses the others, and lets nothing be sold', async () => {
  const g = await listing(); const before = await gymRow(g.id);
  const [as, rival] = [await owner(), await owner()];
  const c = await claimOf(as, g.id); const lost = await claimOf(rival, g.id);
  must(await decide(c.id, { decision: 'approve', checks: ['site_visit'], internalNote: 'Met at the gym' }));
  const now = await gymRow(g.id);
  assert.equal(now.ownershipStatus, 'claimed');
  for (const k of ['commercialStatus', 'status', 'listingVisibility', 'tier', 'commissionRate', 'perVisitRate', 'name', 'publicPhone']) assert.deepEqual(now[k], before[k], k);
  const user = await db('User').where({ id: as.sub }).first();
  assert.deepEqual([user.gymId, user.gymIds], [g.id, [g.id]]);
  const other = must(await call(claims.ownerGymClaims, rival)).claims.find(x => x.id === lost.id);
  assert.deepEqual([other.status, other.reasonCode], ['rejected', 'another_owner_approved']);
  assert.equal(JSON.stringify(other).includes('Met at the gym'), false);
  assert.deepEqual((await db('User').where({ id: rival.sub }).first()).gymIds ?? [], []);
  // Linked, and still not a partner: refused by the gate and by the database, whatever prices the owner has noted.
  const gate = await gymGate.check(g.id, GYM_PURPOSES.CHECKIN);
  assert.deepEqual([gate.allowed, gate.code], [false, 'directory_only']);
  const noted = await ownerGymService.updateGym({ owner: user, gymId: g.id, body: { ratePerMonth: 50000 } });
  assert.equal(noted.error, undefined, JSON.stringify(noted));
  assert.deepEqual([(await gymRow(g.id)).commercialStatus, (await gymGate.check(g.id, GYM_PURPOSES.DIRECT_PLAN)).code], ['none', 'directory_only']);
  await assert.rejects(db('Checkin').insert({ id: uid('chk'), gymId: g.id }), /gym_not_partner/);
  await orgMembershipService.syncUser(as.sub);
  // Nobody else can claim it now, and it is not offered.
  refused(await submit(await owner(), g.id), 404, 'gym_not_claimable');
});

test('CL-09 a gym someone already runs is never given a second owner by a claim', async () => {
  const g = await listing(); const as = await owner(); const c = await claimOf(as, g.id);
  await owner({ gymId: g.id, gymIds: [g.id] }); // linked by hand meanwhile
  refused(await decide(c.id, { decision: 'approve', checks: ['site_visit'] }), 409, 'gym_has_owner');
  assert.deepEqual((await db('User').where({ id: as.sub }).first()).gymIds ?? [], []);
});

test('CL-10 asking for more and refusing: the claimant sees the note, answers, and waits seven days after a no', async () => {
  const g = await listing(); const as = await owner(); const c = await claimOf(as, g.id);
  refused(await call(claims.ownerGymClaimReply, as, { id: c.id }), 409, 'nothing_asked');
  refused(await decide(c.id, { decision: 'request_info', reasonCode: 'document_missing' }), 400, 'invalid_field');
  must(await decide(c.id, { decision: 'request_info', reasonCode: 'document_missing', note: 'Please send your licence.', internalNote: 'Looks fine' }));
  let mine = must(await call(claims.ownerGymClaims, as)).claims[0];
  assert.deepEqual([mine.status, mine.note, mine.can.reply], ['info_requested', 'Please send your licence.', true]);
  assert.equal(await statusOf(g.id), 'claim_pending');
  must(await call(claims.ownerGymClaimReply, as, { id: c.id, body: { message: 'Sent.' } }));
  refused(await decide(c.id, { decision: 'reject', reasonCode: 'another_owner_approved' }), 400, 'invalid_field');
  must(await decide(c.id, { decision: 'reject', reasonCode: 'evidence_not_enough', note: 'The licence is for another place.' }));
  mine = must(await call(claims.ownerGymClaims, as)).claims[0];
  assert.deepEqual([mine.status, mine.note], ['rejected', 'The licence is for another place.']);
  assert.equal(await statusOf(g.id), 'unclaimed');
  refused(await submit(as, g.id), 409, 'claim_cool_off');
  await db('GymClaim').where({ id: c.id }).update({ decidedAt: new Date(Date.now() - 8 * 86_400_000) });
  await claimOf(as, g.id);
  assert.equal(coolOffUntil(null, new Date()), null);
  // The messages: each to the claimant, once, with the reviewer's words and never the staff's own.
  const sent = await db('Notification').where({ userId: as.sub }).select('type', 'body');
  assert.deepEqual(sent.map(n => n.type).sort(), ['gym_claim_info_requested', 'gym_claim_rejected']);
  assert.equal(JSON.stringify(sent).includes('Looks fine'), false);
});

test('CL-11 a deleted account lets go of its claims, and takes its words with it', async () => {
  const g = await listing(); const as = await owner(); const c = await claimOf(as, g.id, { message: 'I am the owner', contactEmail: 'a@example.com' });
  await db('LoginIdentifier').whereIn('personId', db('User').where({ id: as.sub }).select('personId')).del();
  await db('User').where({ id: as.sub }).del();
  const row = await db('GymClaim').where({ id: c.id }).first();
  assert.deepEqual([row.status, row.claimantUserId, row.contactPhone, row.contactEmail, row.message], ['withdrawn', null, null, null, null]);
  assert.equal(await statusOf(g.id), 'unclaimed');
  assert.equal(must(await call(claims.adminGymClaim, SUPERVISOR, { id: c.id })).claim.claimant, null);
});

test('CL-12 the queue: oldest first, counted, and what needs a second look is marked', async () => {
  const g = await listing(); const [a, b] = [await owner(), await owner()];
  const first = await claimOf(a, g.id); const second = await claimOf(b, g.id);
  const { claims: open, counts } = must(await call(claims.adminGymClaims, SUPERVISOR));
  const ours = open.filter(c => c.gym.id === g.id);
  assert.deepEqual(ours.map(c => [c.id, c.contested]), [[first.id, true], [second.id, true]]);
  assert.ok(counts.submitted >= 2);
  refused(await call(claims.adminGymClaims, SUPERVISOR, { query: { status: 'lost' } }), 400, 'invalid_filter');
  const one = must(await call(claims.adminGymClaim, SUPERVISOR, { id: first.id })).claim;
  assert.deepEqual(one.otherClaims.map(o => o.id), [second.id]);
  assert.equal(one.gym.publicPhone, (await gymRow(g.id)).publicPhone);
  assert.deepEqual(one.history.map(h => h.action), ['gym_claim_submitted']);
  // A listing with a claim open cannot be merged away under it.
  const into = await listing();
  refused(await call(directory.adminDirectoryMerge, SUPERVISOR, { id: g.id, body: { intoGymId: into.id, reason: 'same' } }), 409, 'listing_has_owner');
});

test('CL-13 the rules by themselves', () => {
  assert.equal(readClaim(null).error, 'invalid_field');
  assert.equal(readClaim({ gymId: 'g', role: 'owner', contactPhone: '0712000999', message: 'x'.repeat(501) }).reason, 'too_long');
  assert.deepEqual(readClaim({ gymId: ' g ', role: 'authorised', contactPhone: '0712000999', status: 'approved', decidedBy: 'me' }).row, { gymId: 'g', role: 'authorised', contactPhone: '+255712000999', contactEmail: null, message: null });
  assert.equal(approvalProblem({ checks: ['site_visit'], acceptedDocuments: 0, listedPhone: null }), null);
});
