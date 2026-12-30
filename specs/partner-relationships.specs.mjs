// Partner relationships P1 (PARTNER_RELATIONSHIPS; docs/partner-relationships.md). Through the real routes, guards and gym services, on
// the isolated CI database. Synthetic people and gyms, removed afterwards. PR-nn = acceptance criterion P1-nn where they match.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { gyms } from '../src/bootstrap/collections.mjs';
import { gymStateService, ownerGymService } from '../src/bootstrap/services.mjs';
import { ACTIVITY_KINDS, conversionOf, nameKeyOf, readPhone, stageMove } from '../src/shared/partner-relationship-rules.mjs';
import * as directory from '../functions/gym-directory.mjs';
import * as claims from '../functions/gym-claims.mjs';
import * as pr from '../functions/partner-relationships.mjs';
import { adminListAuditLog } from '../functions/admin-audit-log.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

const uid = p => `${p}_pr_${randomUUID().slice(0, 8)}`;
const made = { gyms: [], users: [], persons: [], relations: [], members: [] };
const staff = (name, ...aclPermissions) => ({ sub: uid(name), userType: 'admin', portalUser: true, aclPermissions });
const ASHA = staff('asha', 'partner_relations'); const BEN = staff('ben', 'partner_relations');
const BOSS = staff('boss', 'partner_relations_manage'); const ROOT = { sub: uid('root'), userType: 'admin' };
const SUPERVISOR = staff('sup', 'directory_manage'); const AUDITOR = staff('aud', 'audit');
const OTHERS = [staff('o1', 'gyms'), staff('o2', 'directory', 'directory_manage'), staff('o3', 'kyc', 'payments', 'growth', 'approvals')];
const PRIVATE = { name: 'Zuhura Siri', phone: '+255713555111', email: 'zuhura.siri@example.test' }; const SECRET = 'mnong’ono wa siri 4471';

let ready = null;
beforeEach(async () => {
  process.env.PARTNER_RELATIONSHIPS = 'true'; process.env.GYM_DIRECTORY = 'true'; process.env.GYM_CLAIMS = 'true';
  directory.resetGymDirectoryLimits(); claims.resetGymClaimLimits();
  ready ??= db('User').insert([ASHA, BEN, BOSS, ROOT, SUPERVISOR, AUDITOR].map(s => ({ id: s.sub, userType: 'admin', displayName: `Staff ${s.sub}`, portalUser: Boolean(s.portalUser), aclPermissions: s.aclPermissions ?? [], accountStatus: 'active', updatedAt: new Date() }))).then(() => true);
  await ready;
});
after(async () => {
  for (const k of ['PARTNER_RELATIONSHIPS', 'GYM_DIRECTORY', 'GYM_CLAIMS']) delete process.env[k];
  const ours = [ASHA, BEN, BOSS, ROOT].map(s => s.sub);
  await db.transaction(async (q) => {
    await q.raw('ALTER TABLE "PartnerActivity" DISABLE TRIGGER USER');
    await q('PartnerRelationship').whereIn('openedBy', ours).del();
    await q.raw('ALTER TABLE "PartnerActivity" ENABLE TRIGGER USER');
  });
  await db('Checkin').whereIn('gymId', made.gyms).del(); await db('PaymentRequest').whereIn('memberId', made.members).del();
  await db('GymClaim').whereIn('gymId', made.gyms).del();
  await db('PartnerKycCase').whereIn('userId', made.users).del();
  await db('Notification').whereIn('userId', made.users).del().catch(() => {}); await db('OrgMembership').whereIn('personId', made.persons).del().catch(() => {});
  await db('LoginIdentifier').whereIn('personId', made.persons).del();
  await db('User').whereIn('id', [...made.users, ...made.members, ...ours, SUPERVISOR.sub, AUDITOR.sub]).del();
  await db('Gym').whereIn('id', made.gyms).update({ listingVisibility: 'unlisted', publicationBasis: 'none', publicationBasisNote: null, mergedIntoGymId: null });
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made.gyms).del(); await db('Person').whereIn('id', made.persons).del().catch(() => {});
});

const res = () => ({ statusCode: 200, headers: {}, body: null, status(c) { this.statusCode = c; return this; }, set(k, v) { this.headers[k] = v; return this; }, setHeader() {}, json(b) { this.body = b; return this; } });
async function call(route, as, { id, childId, params = { id, childId }, body = {}, query = {} } = {}) {
  const req = { method: route.method.toUpperCase(), headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params, body, query }; const out = res();
  for (const g of guardList(route.onGuard)) { let ok = false; await g(req, out, () => { ok = true; }); if (!ok) return out; }
  await route.onRequest(req, out); return out;
}
const must = (out, status = 200) => { assert.equal(out.statusCode, status, JSON.stringify(out.body)); return out.body; };
const refused = (out, status, error) => { assert.deepEqual([out.statusCode, out.body?.error], [status, error], JSON.stringify(out.body)); return out.body; };
const rid = () => randomUUID();
const add = (as, body = {}) => call(pr.partnerRelationshipCreate, as, { body: { requestId: rid(), partnerType: 'gym', source: 'field_visit', ...(body.gymId ? {} : { name: uid('Prospect') }), ...body } });
const prospect = async (as = ASHA, body) => must(await add(as, body), 201).relationship;
const read = async (id, as = BOSS) => must(await call(pr.partnerRelationship, as, { id })).relationship;
const link = (as, id, body) => call(pr.partnerRelationshipLink, as, { id, body });
const act = (as, id, body) => call(pr.partnerRelationshipActivity, as, { id, body: { requestId: rid(), ...body } });
const stage = async (as, id, to, reason) => call(pr.partnerRelationshipStage, as, { id, body: { version: (await read(id)).version, stage: to, reason } });
const dispose = async (as, id, body) => call(pr.partnerRelationshipDisposition, as, { id, body: { version: (await read(id)).version, ...body } });
const step = (gym, key) => gym.milestones.find(m => m.key === key);
const brief = (gym, key) => { const m = step(gym, key); return [m.applies, m.now, m.reached]; };

async function listing({ published = false, ...body } = {}) {
  const { listing: l } = must(await call(directory.adminDirectoryCreate, SUPERVISOR, { body: { name: uid('Listed'), infoSource: 'staff visit', ...body } }), 201); made.gyms.push(l.id);
  if (published) await publish(l.id); return l;
}
async function publish(id) {
  must(await call(directory.adminDirectoryPermission, SUPERVISOR, { id, body: { decision: 'granted', saidBy: 'An owner', method: 'visit', decidedOn: '2026-12-01' } }));
  must(await call(directory.adminDirectoryVisibility, SUPERVISOR, { id, body: { listingVisibility: 'published', reason: 'ready' } }));
}
async function owner(extra = {}) {
  const person = uid('per'); const id = uid('own'); const phone = `+2557${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  await db('Person').insert({ id: person, status: 'active' }); made.persons.push(person);
  await db('User').insert({ id, userType: 'gym_operator', displayName: `Owner ${id}`, personId: person, accountStatus: 'active', approvalStatus: 'approved', phone, updatedAt: new Date(), ...extra }); made.users.push(id);
  await db('LoginIdentifier').insert({ id: uid('lid'), personId: person, type: 'phone', value: phone, normalizedValue: phone, verifiedAt: new Date(), status: 'active' });
  return { sub: id, userType: 'gym_operator' };
}
/** A gym the owner adds themself: the real, unchanged service. */
async function selfRegistered(as, body = {}) {
  const out = await ownerGymService.createGym({ owner: await db('User').where({ id: as.sub }).first(), body: { name: uid('Self'), location: 'Mtaa wa Majaribio', ratePerDay: 5000, ...body } });
  assert.equal(out.error, undefined, JSON.stringify(out)); made.gyms.push(out.gym.id); return out.gym;
}
async function kyc(as, status = 'approved') {
  const prior = await db('PartnerKycCase').where({ userId: as.sub, partnerType: 'gym_owner' }).first(); const id = prior?.id ?? uid('kyc'); const at = new Date();
  const row = { status, reasonCode: status === 'suspended' ? 'other' : null, updatedAt: at };
  if (prior) await db('PartnerKycCase').where({ id }).update(row); else await db('PartnerKycCase').insert({ id, partnerType: 'gym_owner', userId: as.sub, round: 1, tier: 2, createdAt: at, ...row });
  await db('PartnerKycEvent').insert({ id: uid('pev'), caseId: id, round: 1, eventType: 'status_changed', fromStatus: prior?.status ?? 'in_review', toStatus: status, data: '{}', at });
}
const setState = async (id, body) => { const out = await gymStateService.transition({ gymId: id, changes: body, reason: 'spec', actorId: ROOT.sub, actor: ROOT }); assert.equal(out.error, undefined, JSON.stringify(out)); };
async function visit(gymId, status = 'valid') {
  const memberId = uid('mem'); made.members.push(memberId); await db('User').insert({ id: memberId, userType: 'member', displayName: 'Member', updatedAt: new Date() });
  const id = uid('chk'); await db('Checkin').insert({ id, memberId, gymId, timestamp: new Date(), method: 'qr', subscriptionType: 'gym', gymTier: 'standard', visitConsumed: true, status, statusReason: status === 'valid' ? null : 'spec', ...(status === 'voided' ? { voidedAt: new Date(), voidReason: 'spec' } : {}) });
  return { id, memberId };
}

// ── Pure rules ──────────────────────────────────────────────────────────────
test('PR-R1 stage moves, conversion, names and phones', () => {
  assert.deepEqual(stageMove('identified', 'contacted'), { back: false, needsReason: false });
  assert.deepEqual(stageMove('identified', 'meeting'), { back: false, needsReason: true });
  assert.deepEqual(stageMove('meeting', 'engaged'), { back: true, needsReason: true });
  assert.equal(stageMove('agreed', 'agreed'), null);
  assert.equal(conversionOf({ linked: 0, activated: 0, knownBranches: 3 }).state, 'not_applicable');
  assert.equal(conversionOf({ linked: 2, activated: 1, knownBranches: null }).state, 'partial');
  assert.equal(conversionOf({ linked: 1, activated: 1, knownBranches: 3 }).state, 'partial'); // two branches still unknown to us
  assert.equal(conversionOf({ linked: 2, activated: 2, knownBranches: 1 }).state, 'full');
  assert.equal(nameKeyOf('The Iron-Gym Ltd.'), nameKeyOf('iron gym'));
  for (const v of ['0713 555 111', '255713555111', '+255 713-555-111', '00255713555111']) assert.equal(readPhone({ phone: v }).value, '+255713555111');
  assert.equal(readPhone({ phone: '12' }).error, 'invalid_field');
});

// ── Switch and access ───────────────────────────────────────────────────────
const ROUTES = Object.entries(pr).filter(([, r]) => r?.path);
test('PR-11 flag off: every route answers 404 feature_disabled, whoever asks', async () => {
  delete process.env.PARTNER_RELATIONSHIPS;
  assert.equal(ROUTES.length, 23);
  for (const [name, route] of ROUTES) for (const as of [null, BOSS, ROOT]) refused(await call(route, as, { id: 'x', childId: 'y' }), 404, 'feature_disabled', name);
});
test('PR-09a only the two partner scopes open it; manager routes need the manager scope', async () => {
  const managerOnly = ['partnerRelationshipEraseNote', 'partnerRelationshipContactErase', 'partnerRelationshipOfficers'];
  for (const [name, route] of ROUTES) {
    const at = { id: 'x', childId: 'y' };
    assert.equal((await call(route, null, at)).statusCode, 401, name);
    for (const as of [{ sub: 'm', userType: 'member' }, { sub: 'g', userType: 'gym_operator' }, ...OTHERS]) assert.equal((await call(route, as, at)).statusCode, 403, name);
    const officer = await call(route, ASHA, at);
    if (managerOnly.includes(name)) refused(officer, 403, 'acl_forbidden'); else assert.notEqual(officer.statusCode, 403, name);
  }
  // And the other way round: these scopes open no gym route.
  assert.equal((await call(directory.adminDirectoryList, BOSS)).statusCode, 403); assert.equal((await call(claims.adminGymClaims, BOSS)).statusCode, 403);
});
test('PR-09b a colleague’s relationship cannot be read, listed or changed by any route', async () => {
  const r = await prospect(ASHA); const c = must(await call(pr.partnerRelationshipContactAdd, ASHA, { id: r.id, body: { requestId: rid(), role: 'owner', source: 'the_person', ...PRIVATE } })).relationship.contacts[0];
  const a = must(await act(ASHA, r.id, { kind: 'note', note: SECRET })).relationship.activities.find(x => x.kind === 'note');
  for (const [name, route] of ROUTES.filter(([, x]) => x.path.includes('/records/:id'))) {
    if (route.onGuard && ['partnerRelationshipEraseNote', 'partnerRelationshipContactErase'].includes(name)) continue;
    const out = await call(route, BEN, { id: r.id, childId: name.includes('Contact') ? c.id : a.id, body: { version: r.version, requestId: rid(), stage: 'contacted', status: 'done', kind: 'note', note: 'x', reason: 'x' } });
    assert.deepEqual([out.statusCode, out.body], [404, { error: 'relationship_not_found' }], name); // the same as one that does not exist
  }
  assert.deepEqual((await call(pr.partnerRelationship, BEN, { id: 'prel_none' })).body, { error: 'relationship_not_found' });
  assert.equal(must(await call(pr.partnerRelationships, BEN, { query: { q: r.name } })).total, 0);
  assert.equal(must(await call(pr.partnerRelationshipBoard, BEN, { query: { q: r.name } })).columns.reduce((n, x) => n + x.total, 0), 0);
  assert.equal(must(await call(pr.partnerRelationships, BEN, { query: { officer: ASHA.sub } })).total, 0);
  refused(await call(pr.partnerRelationshipFollowUps, BEN, { query: { who: 'all' } }), 403, 'acl_forbidden');
  assert.equal((await read(r.id, BOSS)).contacts.length, 1); assert.equal((await read(r.id, ROOT)).contacts.length, 1);
});
test('PR-09c an unassigned one is seen without its contacts or notes, taken once, then worked on', async () => {
  const r = await prospect(BOSS, { sourceRef: 'Introduced by a friend' }); must(await call(pr.partnerRelationshipContactAdd, BOSS, { id: r.id, body: { requestId: rid(), role: 'owner', source: 'the_person', ...PRIVATE } }));
  must(await act(BOSS, r.id, { kind: 'note', note: SECRET })); const v = (await read(r.id)).version;
  must(await call(pr.partnerRelationshipAssign, BOSS, { id: r.id, body: { version: v, officerId: null } }));
  const seen = await read(r.id, ASHA); const text = JSON.stringify(seen);
  assert.deepEqual([seen.contactsHidden, seen.contacts, seen.sourceRef, seen.can.work, seen.can.take], [true, [], null, false, true]);
  for (const s of [...Object.values(PRIVATE), SECRET, 'friend']) assert.ok(!text.includes(s), s);
  refused(await act(ASHA, r.id, { kind: 'call' }), 409, 'take_it_first');
  const both = await Promise.all([ASHA, BEN].map(as => call(pr.partnerRelationshipAssign, as, { id: r.id, body: { version: v + 1 } })));
  assert.deepEqual(both.map(o => o.statusCode).sort(), [200, 404]); // one takes it; for the other it is now a colleague's
  const winner = both[0].statusCode === 200 ? ASHA : BEN;
  assert.equal((await read(r.id, winner)).contacts[0].name, PRIVATE.name);
  // Officers cannot give it away, reopen, or link accounts.
  refused(await call(pr.partnerRelationshipAssign, winner, { id: r.id, body: { version: v + 2, officerId: BOSS.sub } }), 403, 'acl_forbidden');
  refused(await link(winner, r.id, { userId: 'u' }), 403, 'acl_forbidden');
});

// ── Prospects, sources, duplicates ──────────────────────────────────────────
test('PR-01 a prospect needs no listing; all six partner types and every source are accepted', async () => {
  for (const partnerType of ['gym', 'trainer', 'vendor', 'hotel', 'insurer', 'corporate']) { const r = await prospect(ASHA, { partnerType, areaText: 'Mbezi' }); assert.deepEqual([r.partnerType, r.gyms, r.conversion.state, r.officer.id], [partnerType, [], 'not_applicable', ASHA.sub]); }
  for (const source of ['field_visit', 'referral', 'social_media', 'whatsapp', 'website_enquiry', 'directory_listing', 'member_request', 'import', 'self_registration', 'claim', 'existing_partner']) assert.equal((await prospect(ASHA, { source, sourceRef: 'ref 1' })).sourceRef, 'ref 1');
  assert.equal(refused(await add(ASHA, { source: 'other' }), 400, 'invalid_field').field, 'sourceRef');
  for (const [body, field] of [[{ name: '' }, 'name'], [{ partnerType: 'bank' }, 'partnerType'], [{ source: 'dream' }, 'source'], [{ requestId: 'x' }, 'requestId'], [{ knownBranches: 0 }, 'knownBranches'], [{ adminRegionId: 'nowhere' }, 'adminRegionId']]) assert.equal(refused(await add(ASHA, body), 400, 'invalid_field').field, field);
});
test('PR-15 the original source is fixed, in the service and in the database', async () => {
  const r = await prospect(ASHA, { source: 'referral', sourceRef: 'Mzee' });
  assert.equal(refused(await call(pr.partnerRelationshipEdit, BOSS, { id: r.id, body: { version: r.version, source: 'import' } }), 400, 'invalid_field').reason, 'cannot_change');
  await assert.rejects(db('PartnerRelationship').where({ id: r.id }).update({ source: 'import' }), /original source/);
  must(await act(ASHA, r.id, { kind: 'message', channel: 'whatsapp', responseStatus: 'replied' }));
  const now = await read(r.id); assert.deepEqual([now.source, now.activities[0].channel, now.responseStatus], ['referral', 'whatsapp', 'replied']);
});
test('PR-D1 a double tap makes one; the same business twice is questioned, also at the same moment', async () => {
  const body = { requestId: rid(), name: uid('Twice') };
  const taps = await Promise.all([1, 2, 3].map(() => add(ASHA, body)));
  assert.deepEqual(taps.map(t => t.statusCode).sort(), [200, 200, 201]); assert.equal(new Set(taps.map(t => t.body.relationship.id)).size, 1);
  const name = uid('Race'); const race = await Promise.all([add(ASHA, { name }), add(BEN, { name: `The ${name} Ltd` })]);
  assert.deepEqual(race.map(o => o.statusCode).sort(), [201, 409]);
  const lost = race.find(o => o.statusCode === 409).body; assert.equal(lost.error, 'possible_duplicate');
  assert.deepEqual([lost.matches.relationships.length, lost.matches.relationships[0].id, lost.matches.relationships[0].stage], [1, null, null]); assert.ok(lost.matches.relationships[0].officer); // who to ask, not what is in it
  must(await add(BEN, { name, notDuplicate: true }), 201);
  // A gym already in the directory is offered instead of a second record.
  const g = await listing(); const found = refused(await add(ASHA, { name: g.name }), 409, 'possible_duplicate'); assert.deepEqual(found.matches.gyms.map(x => [x.id, x.linked]), [[g.id, false]]);
});

// ── Inbox and links ─────────────────────────────────────────────────────────
test('PR-02 the inbox shows gyms with no relationship, creates nothing, and a linked gym leaves it', async () => {
  const word = uid('inbox'); const draft = await listing({ name: `${word} draft` }); const shown = await listing({ name: `${word} shown`, published: true });
  const claimed = await listing({ name: `${word} claimed`, published: true }); const asha = await owner(); must(await call(claims.ownerGymClaimSubmit, asha, { body: { gymId: claimed.id, role: 'owner', contactPhone: '0712000999' } }), 201);
  const own = await selfRegistered(await owner(), { name: `${word} self` });
  const before = await db('PartnerRelationship').count({ n: '*' }).first();
  const box = must(await call(pr.partnerRelationshipInbox, ASHA, { query: { q: word } }));
  assert.deepEqual(box.gyms.map(g => [g.id, g.kind, g.source]), [[claimed.id, 'open_claim', 'claim'], [own.id, 'owner_registration', 'self_registration'], [shown.id, 'published_listing', 'directory_listing'], [draft.id, 'directory_draft', 'directory_listing']]);
  assert.deepEqual(box.counts, { open_claim: 1, owner_registration: 1, published_listing: 1, directory_draft: 1, existing_partner: 0 });
  must(await call(pr.partnerRelationshipInboxGym, ASHA, { id: own.id }));
  assert.deepEqual(await db('PartnerRelationship').count({ n: '*' }).first(), before);
  const r = await prospect(ASHA, { name: `${word} draft business` }); must(await link(ASHA, r.id, { gymId: draft.id }));
  assert.ok(!must(await call(pr.partnerRelationshipInbox, ASHA, { query: { q: word } })).gyms.some(g => g.id === draft.id));
  // Added from the inbox: linked, and shown under the gym's own live name.
  const from = await prospect(ASHA, { gymId: shown.id, source: 'directory_listing' }); assert.deepEqual([from.name, from.ownName, from.gyms.length], [shown.name, null, 1]);
  await db('Gym').where({ id: shown.id }).update({ name: `${word} renamed` }); assert.equal((await read(from.id)).name, `${word} renamed`);
});
test('PR-03 one gym, one relationship: at the same moment, by link or by create, only one wins', async () => {
  for (let i = 0; i < 4; i += 1) {
    const g = await listing(); const [a, b] = [await prospect(ASHA), await prospect(BEN)];
    const outs = await Promise.all([link(ASHA, a.id, { gymId: g.id }), link(BEN, b.id, { gymId: g.id }), add(BOSS, { gymId: g.id, source: 'directory_listing' })]);
    assert.equal(outs.filter(o => o.statusCode < 300).length, 1); for (const o of outs.filter(x => x.statusCode >= 300)) refused(o, 409, 'gym_already_linked');
    assert.equal(Number((await db('PartnerRelationshipLink').where({ gymId: g.id }).whereNull('endedAt').count({ n: '*' }))[0].n), 1);
  }
  const g = await listing(); const r = await prospect(ASHA, { gymId: g.id, source: 'directory_listing' });
  await assert.rejects(db('PartnerRelationshipLink').insert({ id: uid('l'), relationshipId: (await prospect(BEN)).id, gymId: g.id, method: 'manual', linkedBy: 'x' }), /partner_link_one_per_gym/);
  must(await link(ASHA, r.id, { gymId: g.id })); // the same link again changes nothing
  // Unlinked, it can go elsewhere; the old link stays on record and the relationship keeps a name.
  const { linkId } = (await read(r.id)).gyms[0]; assert.equal(refused(await call(pr.partnerRelationshipUnlink, ASHA, { id: r.id, childId: linkId, body: {} }), 400, 'invalid_field').field, 'reason');
  const left = must(await call(pr.partnerRelationshipUnlink, ASHA, { id: r.id, childId: linkId, body: { reason: 'wrong gym' } })).relationship; assert.deepEqual([left.gyms, left.ownName], [[], g.name]);
  must(await link(BEN, (await prospect(BEN)).id, { gymId: g.id })); assert.equal((await db('PartnerRelationshipLink').where({ gymId: g.id })).length, 2);
  // Not a gym to work with any more.
  const old = await listing(); const into = await listing(); must(await call(directory.adminDirectoryMerge, SUPERVISOR, { id: old.id, body: { intoGymId: into.id, reason: 'same place' } }));
  assert.equal(refused(await link(ASHA, r.id, { gymId: old.id }), 409, 'gym_merged').mergedIntoGymId, into.id); refused(await link(ASHA, r.id, { gymId: 'gym_none' }), 404, 'gym_not_found');
});
test('PR-14 one owner account may belong to two businesses; each only once', async () => {
  const o = await owner(); const [a, b] = [await prospect(BOSS), await prospect(BOSS, { partnerType: 'vendor' })];
  for (const r of [a, b]) for (let i = 0; i < 2; i += 1) assert.equal(must(await link(BOSS, r.id, { userId: o.sub })).relationship.accounts.length, 1);
  refused(await link(BOSS, a.id, { userId: ASHA.sub }), 404, 'account_not_found'); // staff and members are not partners
  assert.equal(refused(await link(BOSS, a.id, { userId: o.sub, gymId: 'g' }), 400, 'invalid_field').reason, 'exactly_one');
});

// ── Where a gym stands ──────────────────────────────────────────────────────
test('PR-04 milestones follow the records: draft, permission, published, claimed, verified; nothing is stored', async () => {
  const l = await listing(); const r = await prospect(ASHA, { gymId: l.id, source: 'directory_listing' }); const gym = async () => (await read(r.id, ASHA)).gyms[0];
  let g = await gym(); assert.deepEqual([brief(g, 'directory_draft'), brief(g, 'permission_to_publish'), brief(g, 'listing_published'), brief(g, 'partner_activated')], [[true, true, true], [true, false, false], [true, false, false], [true, false, false]]);
  assert.equal(step(g, 'permission_to_publish').note, 'owner_not_asked');
  await publish(l.id); g = await gym(); assert.deepEqual([brief(g, 'directory_draft'), brief(g, 'permission_to_publish'), brief(g, 'listing_published')], [[true, false, true], [true, true, true], [true, true, true]]); assert.ok(step(g, 'listing_published').reachedAt);
  const o = await owner(); const claim = must(await call(claims.ownerGymClaimSubmit, o, { body: { gymId: l.id, role: 'owner', contactPhone: '0712000999' } }), 201).claim;
  g = await gym(); assert.deepEqual([brief(g, 'claim_submitted'), brief(g, 'owner_engaged'), brief(g, 'ownership_verified'), step(g, 'claim_submitted').note], [[true, true, true], [true, true, true], [true, false, false], 'claim_submitted']);
  must(await call(claims.adminGymClaimDecision, SUPERVISOR, { id: claim.id, body: { decision: 'approve', checks: ['site_visit'] } }));
  g = await gym(); assert.deepEqual([brief(g, 'ownership_verified'), step(g, 'ownership_verified').basis, brief(g, 'commercial_approval'), brief(g, 'partner_activated'), brief(g, 'bookable')], [[true, true, true], 'claim', [true, false, false], [true, false, false], [true, false, false]]);
  // The owner takes the yes back: not now, but it was.
  must(await call(directory.adminDirectoryPermission, SUPERVISOR, { id: l.id, body: { decision: 'withdrawn', saidBy: 'An owner', method: 'phone' } }));
  g = await gym(); assert.deepEqual([brief(g, 'permission_to_publish'), brief(g, 'listing_published'), step(g, 'permission_to_publish').note], [[true, false, true], [true, false, true], 'owner_withdrawn']);
  // Staff set terms and open it (the existing state route): a commercial decision is on record, and with the owner's KYC it is activated.
  await kyc(o); await db('Gym').where({ id: l.id }).update({ tier: 'standard', commissionRate: 12, ratePerDay: 5000, ratePerWeek: 0, ratePerMonth: 0, perVisitRate: 3000 }); await gyms.refreshByIdAsync(l.id);
  await setState(l.id, { commercialStatus: 'onboarding' }); g = await gym(); assert.deepEqual([brief(g, 'commercial_approval'), brief(g, 'partner_activated')], [[true, false, false], [true, false, false]]);
  await setState(l.id, { commercialStatus: 'active' }); g = await gym(); assert.deepEqual([brief(g, 'commercial_approval'), brief(g, 'partner_activated'), step(g, 'bookable').ownPlans, g.activated], [[true, true, true], [true, true, true], true, true]);
  // Opened with the checklist unfinished: said plainly, not hidden behind "activated".
  assert.equal(step(g, 'onboarding_completed').now, false); assert.ok(step(g, 'onboarding_completed').missing.includes('site_visit')); assert.ok(step(g, 'commercial_approval').reachedAt);
  assert.equal(r.stage, 'identified'); assert.equal((await read(r.id)).stage, 'identified'); // nothing moves by itself
});
test('PR-06 a self-registered gym is shown as it is: active, not verified, not approved, not activated', async () => {
  const o = await owner({ createdAt: new Date() }); const own = await selfRegistered(o); assert.equal(own.commercialStatus, 'active'); // today's behaviour, unchanged
  const r = await prospect(ASHA, { gymId: own.id, source: 'self_registration' }); let g = r.gyms[0];
  for (const k of ['directory_draft', 'permission_to_publish', 'listing_published', 'claim_submitted']) assert.deepEqual([step(g, k).applies, step(g, k).reached], [false, false], k);
  assert.deepEqual([step(g, 'ownership_verified').now, step(g, 'ownership_verified').note], [false, 'claimed_not_verified']);
  assert.deepEqual([step(g, 'commercial_approval').reached, step(g, 'commercial_approval').note], [false, 'opened_by_registration']);
  assert.deepEqual([step(g, 'partner_activated').reached, step(g, 'partner_activated').note, g.activated], [false, 'active_not_verified', false]);
  assert.equal(step(g, 'bookable').ownPlans, true); assert.ok(step(g, 'onboarding_completed').missing.includes('kyc'));
  if (String(process.env.KYC_ENFORCEMENT || 'on') !== 'off') assert.deepEqual([step(g, 'bookable').passVisits, step(g, 'bookable').note], [false, 'own_plans_only']);
  assert.equal(r.conversion.state, 'none'); refused(await stage(ASHA, r.id, 'converted'), 409, 'not_activated');
  await kyc(o); g = (await read(r.id)).gyms[0]; assert.deepEqual([step(g, 'ownership_verified').now, step(g, 'partner_activated').now, step(g, 'commercial_approval').reached], [true, true, false]);
});
test('PR-07 a suspension shows now and keeps what was reached; a KYC suspension too', async () => {
  const o = await owner(); const own = await selfRegistered(o); await kyc(o); const r = await prospect(ASHA, { gymId: own.id, source: 'self_registration' });
  assert.equal(must(await stage(ASHA, r.id, 'converted')).relationship.stage, 'converted'); const at = step((await read(r.id)).gyms[0], 'partner_activated').reachedAt; assert.ok(at);
  await setState(own.id, { commercialStatus: 'suspended' });
  let now = await read(r.id); let m = step(now.gyms[0], 'partner_activated');
  assert.deepEqual([m.now, m.reached, m.reachedAt, m.note, now.gyms[0].status.commercial, step(now.gyms[0], 'bookable').now], [false, true, at, 'suspended', 'suspended', false]);
  assert.deepEqual([now.stage, now.conversion.state], ['converted', 'none']); assert.ok(now.convertedAt);
  await setState(own.id, { commercialStatus: 'active' }); await kyc(o, 'suspended'); now = await read(r.id); m = step(now.gyms[0], 'ownership_verified'); assert.deepEqual([m.now, m.reached], [false, true]);
  assert.equal(step(now.gyms[0], 'partner_activated').now, false);
});
test('PR-05 branches are counted one by one; converted only when all are activated', async () => {
  const [o1, o2] = [await owner(), await owner()]; const [a, b] = [await selfRegistered(o1), await selfRegistered(o2)]; const c = await listing();
  const r = await prospect(ASHA, { name: uid('Chain'), knownBranches: 3 }); for (const g of [a, b]) must(await link(ASHA, r.id, { gymId: g.id }));
  await kyc(o1); let now = await read(r.id); assert.deepEqual(now.gyms.map(g => g.activated), [true, false]); assert.deepEqual(now.conversion, { total: 3, activated: 1, state: 'partial' });
  assert.deepEqual(refused(await stage(ASHA, r.id, 'converted'), 409, 'not_activated').conversion.state, 'partial');
  await kyc(o2); now = await read(r.id); assert.deepEqual([now.conversion.state, now.can.convert], ['partial', false]); // the third place is known but not linked
  must(await call(pr.partnerRelationshipEdit, ASHA, { id: r.id, body: { version: now.version, knownBranches: 2 } })); assert.equal((await read(r.id)).can.convert, true);
  must(await stage(ASHA, r.id, 'converted')); must(await link(ASHA, r.id, { gymId: c.id })); now = await read(r.id); assert.deepEqual([now.stage, now.conversion], ['converted', { total: 3, activated: 2, state: 'partial' }]);
  refused(await stage(ASHA, r.id, 'agreed', 'back'), 403, 'acl_forbidden'); must(await stage(BOSS, r.id, 'agreed', 'one more branch to open')); assert.ok((await read(r.id)).convertedAt);
  // A visit at one branch is that branch's alone; a voided one is nobody's.
  await visit(b.id); await visit(a.id, 'voided'); now = await read(r.id); assert.deepEqual(now.gyms.map(g => step(g, 'first_visit').now), [false, true, false]);
});
test('PR-V1 first qualifying transaction: a confirmed payment to the gym; not pending, not a shop order collected there; a refund is history', async () => {
  const own = await selfRegistered(await owner()); const r = await prospect(ASHA, { gymId: own.id, source: 'existing_partner' }); const { memberId } = await visit(own.id);
  const pay = (extra) => { const id = uid('pay'); return db('PaymentRequest').insert({ id, memberId, gymId: own.id, amountTzs: 1000, status: 'approved', provider: 'manual', requestedAt: new Date(), decidedAt: new Date(), ...extra }).then(() => id); };
  const revenue = async () => step((await read(r.id)).gyms[0], 'first_transaction'); const shows = m => Object.fromEntries(m.evidence.map(e => [e.kind, e.state]));
  await pay({ status: 'pending', decidedAt: null }); await pay({ orderId: uid('ord') }); await pay({ bookingGroupId: uid('bk') }); await pay({ partnerNoticeId: uid('ppn') }); assert.equal((await revenue()).reached, false);
  const none = await revenue(); assert.deepEqual([none.transactionType, shows(none)], [null, { successful_payment: 'none', monetized_transaction: 'not_recorded', approved_settlement: 'none', recognized_revenue: 'not_recorded' }]);
  const id = await pay(); let m = await revenue(); assert.deepEqual([m.now, m.reached, m.basis, m.transactionType], [true, true, 'member_payment', 'gym_plan']); assert.ok(m.reachedAt);
  // A member's payment to a gym is a payment. It is never shown as money FitFlex earned, and no amount is given.
  assert.deepEqual(shows(m), { successful_payment: 'recorded', monetized_transaction: 'not_recorded', approved_settlement: 'none', recognized_revenue: 'not_recorded' });
  assert.deepEqual([m.evidence[0].source, m.evidence[0].at, m.evidence[0].refunded], ['PaymentRequest', m.reachedAt, false]); assert.doesNotMatch(JSON.stringify(m), /1000|tzs|amount/i);
  const refund = uid('ref'); await db('Refund').insert({ id: refund, memberId, kind: 'subscription', paymentRequestId: id, amountTzs: 1000, currency: 'TZS', reasonCode: 'other', status: 'paid', paidAt: new Date(), paymentReference: 'x', createdAt: new Date(), updatedAt: new Date() });
  m = await revenue(); assert.deepEqual([m.now, m.reached, m.note, m.evidence[0].refunded], [false, true, 'refunded', true]); await db('Refund').where({ id: refund }).del();
});

test('PR-V2 a settlement approved for the gym qualifies too, and is named as what FitFlex owes the gym; shadow and unapproved ones do not', async () => {
  const own = await selfRegistered(await owner()); const r = await prospect(ASHA, { gymId: own.id, source: 'existing_partner' }); const runs = [];
  const settle = async (extra) => {
    const runId = uid('run'); const month = String(runs.push(runId)).padStart(2, '0');
    await db('SettlementRun').insert({ id: runId, mode: extra.mode ?? 'live', periodStartDate: `2026-${month}-01`, periodEndDate: `2026-${month}-28`, engineVersion: 'test' });
    const id = uid('set'); const { mode = 'live', ...moves } = { status: 'approved', approvedAt: new Date('2026-12-02T09:00:00Z'), ...extra };
    await db('GymSettlement').insert({ id, runId, mode, gymId: own.id, periodStartDate: `2026-${month}-01`, periodEndDate: `2026-${month}-28`, preliminaryTzs: 9000, finalNetTzs: 9000 });
    if (mode === 'live') for (const status of ['submitted', 'approved'].slice(0, moves.status === 'submitted' ? 1 : 2)) await db('GymSettlement').where({ id }).update(status === moves.status ? moves : { status });
  };
  const now = async () => step((await read(r.id)).gyms[0], 'first_transaction');
  try {
    await settle({ mode: 'shadow' }); await settle({ status: 'submitted', approvedAt: null }); assert.equal((await now()).reached, false);
    await settle({}); const m = await now();
    assert.deepEqual([m.now, m.basis, m.transactionType, m.reachedAt], [true, 'partner_settlement', 'pass_visits', '2026-12-02T09:00:00.000Z']);
    assert.deepEqual(m.evidence.map(e => e.state), ['none', 'not_recorded', 'recorded', 'not_recorded']);
  } finally { await db.transaction(async (q) => { for (const t of ['GymSettlement', 'SettlementRun']) await q.raw(`ALTER TABLE "${t}" DISABLE TRIGGER USER`); await q('GymSettlement').where({ gymId: own.id }).del(); await q('SettlementRun').whereIn('id', runs).del(); for (const t of ['GymSettlement', 'SettlementRun']) await q.raw(`ALTER TABLE "${t}" ENABLE TRIGGER USER`); }); }
});

// ── Work ────────────────────────────────────────────────────────────────────
test('PR-C2 contacts: where the details came from is kept; a "no" holds everywhere until the person says yes', async () => {
  const r = await prospect(ASHA); const other = await prospect(BEN); const phone = `+25571${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
  const person = (as, id, body = {}) => call(pr.partnerRelationshipContactAdd, as, { id, body: { requestId: rid(), role: 'owner', name: 'Test Person', source: 'referral', ...body } });
  assert.equal(refused(await person(ASHA, r.id, { source: undefined }), 400, 'invalid_field').field, 'source');
  let c = must(await person(ASHA, r.id, { phone })).relationship.contacts[0]; assert.equal(c.source, 'referral');
  const edit = async (body) => call(pr.partnerRelationshipContactEdit, ASHA, { id: r.id, childId: c.id, body: { version: (await read(r.id)).contacts[0].version, ...body } });
  assert.deepEqual([refused(await edit({ source: 'other' }), 400, 'invalid_field').field], ['source']);
  const plan = kind => call(pr.partnerRelationshipFollowUp, ASHA, { id: r.id, body: { requestId: rid(), kind, dueOn: '2099-01-01' } });
  must(await plan('call')); must(await edit({ mayContact: 'no' }));
  for (const kind of ['call', 'visit', 'message', 'send_information']) refused(await plan(kind), 409, 'do_not_contact');
  must(await plan('other'));
  assert.deepEqual([refused(await edit({ mayContact: 'unknown' }), 400, 'invalid_field').reason], ['asked_to_stop']);
  // The same number, given again on another business by another officer.
  const again = refused(await person(BEN, other.id, { phone }), 400, 'invalid_field'); assert.deepEqual([again.field, again.reason], ['mayContact', 'asked_to_stop']); assert.doesNotMatch(JSON.stringify(again), new RegExp(phone.slice(4)));
  must(await person(BEN, other.id, { phone, mayContact: 'no' }));
  must(await edit({ mayContact: 'yes', mayContactBasis: 'Called us back' })); must(await plan('call'));
  must(await call(pr.partnerRelationshipContactErase, BOSS, { id: r.id, childId: c.id })); c = (await read(r.id)).contacts[0];
  assert.deepEqual([c.erased, c.name, c.phone, c.source], [true, null, null, 'referral']);
});
test('PR-08a activities, answers and corrections; history cannot be rewritten', async () => {
  const r = await prospect(ASHA); const requestId = rid();
  for (let i = 0; i < 2; i += 1) must(await call(pr.partnerRelationshipActivity, ASHA, { id: r.id, body: { requestId, kind: 'call', responseStatus: 'interested', note: 'Asked about passes' } }));
  let now = await read(r.id); const calls = now.activities.filter(a => a.kind === 'call'); assert.deepEqual([calls.length, calls[0].channel, now.responseStatus], [1, 'phone', 'interested']);
  const fix = body => call(pr.partnerRelationshipCorrect, ASHA, { id: r.id, childId: calls[0].id, body: { requestId: rid(), ...body } });
  assert.equal(refused(await fix({}), 400, 'invalid_field').field, 'note');
  now = must(await fix({ note: 'It was not a yes', responseStatus: 'not_now' })).relationship; const [first, second] = [now.activities.find(a => a.id === calls[0].id), now.activities.find(a => a.kind === 'correction')];
  assert.deepEqual([first.note, first.correctedBy, second.correctsId, second.data.kind, now.responseStatus], ['Asked about passes', second.id, first.id, 'call', 'not_now']); refused(await fix({ note: 'again' }), 409, 'already_corrected');
  for (const patch of [{ kind: 'visit' }, { note: 'changed' }, { at: new Date(0) }]) await assert.rejects(db('PartnerActivity').where({ id: first.id }).update(patch), /append-only/); await assert.rejects(db('PartnerActivity').where({ id: first.id }).del(), /append-only/);
  const born = now.activities.find(a => a.kind === 'created'); refused(await call(pr.partnerRelationshipCorrect, ASHA, { id: r.id, childId: born.id, body: { requestId: rid(), note: 'x' } }), 409, 'activity_not_correctable');
  assert.equal(refused(await act(ASHA, r.id, { kind: 'message' }), 400, 'invalid_field').field, 'channel'); assert.equal(refused(await act(ASHA, r.id, { kind: 'call', at: new Date(Date.now() + 864e5).toISOString() }), 400, 'invalid_field').reason, 'in_the_future');
  assert.ok(!ACTIVITY_KINDS.includes('stage_change')); refused(await act(ASHA, r.id, { kind: 'stage_change' }), 400, 'invalid_field');
});
test('PR-08b "refused" names the person and stops contact with them; a yes needs its basis', async () => {
  const r = await prospect(ASHA); const person = (body = {}) => call(pr.partnerRelationshipContactAdd, ASHA, { id: r.id, body: { requestId: rid(), role: 'owner', source: 'the_person', name: 'Test Person', ...body } });
  assert.equal(refused(await person({ mayContact: 'yes' }), 400, 'invalid_field').field, 'mayContactBasis');
  const c = must(await person({ mayContact: 'yes', mayContactBasis: 'Said so on a visit', phone: '0713 555 999' })).relationship.contacts[0];
  assert.equal(refused(await act(ASHA, r.id, { kind: 'call', responseStatus: 'refused' }), 400, 'invalid_field').field, 'contactId');
  const now = must(await act(ASHA, r.id, { kind: 'call', responseStatus: 'refused', contactId: c.id })).relationship; assert.deepEqual([now.contacts[0].mayContact, now.responseStatus], ['no', 'refused']);
  refused(await call(pr.partnerRelationshipContactEdit, ASHA, { id: r.id, childId: c.id, body: { version: c.version, name: 'Old copy' } }), 409, 'version_conflict');
  assert.equal(must(await call(pr.partnerRelationshipContactEdit, ASHA, { id: r.id, childId: c.id, body: { version: now.contacts[0].version, name: 'New Name' } })).relationship.contacts[0].phone, '+255713555999');
});
test('PR-08c follow-ups: planned, overdue, finished with an activity, moved with the relationship', async () => {
  const r = await prospect(ASHA); const plan = body => call(pr.partnerRelationshipFollowUp, ASHA, { id: r.id, body: { requestId: rid(), kind: 'call', ...body } }); const day = n => new Date(Date.now() + 3 * 36e5 + n * 864e5).toISOString().slice(0, 10);
  assert.equal(refused(await plan({ dueOn: day(-1) }), 400, 'invalid_field').reason, 'in_the_past'); refused(await plan({ dueOn: '2027-02-30' }), 400, 'invalid_field');
  must(await plan({ dueOn: day(0) })); must(await plan({ dueOn: day(3) })); const late = must(await plan({ dueOn: day(1) })).relationship.followUps.find(t => t.dueOn === day(1)); await db('PartnerFollowUp').where({ id: late.id }).update({ dueOn: day(-2) });
  const mine = async (as, query) => must(await call(pr.partnerRelationshipFollowUps, as, { query })); const of = x => x.followUps.filter(t => t.relationship.id === r.id);
  assert.deepEqual(of(await mine(ASHA)).map(t => [t.dueOn, t.overdue]), [[day(-2), true], [day(0), false], [day(3), false]]); assert.deepEqual(of(await mine(ASHA, { when: 'overdue' })).map(t => t.id), [late.id]);
  assert.equal((await read(r.id)).nextFollowUp.overdue, true);
  must(await act(ASHA, r.id, { kind: 'call', followUpId: late.id })); assert.equal((await read(r.id)).followUps.find(t => t.id === late.id).status, 'done'); assert.equal(refused(await act(ASHA, r.id, { kind: 'call', followUpId: late.id }), 400, 'invalid_field').reason, 'not_open');
  must(await call(pr.partnerRelationshipAssign, BOSS, { id: r.id, body: { version: (await read(r.id)).version, officerId: BEN.sub } }));
  assert.equal(of(await mine(ASHA)).length, 0); assert.equal(of(await mine(BEN)).length, 2); refused(await call(pr.partnerRelationship, ASHA, { id: r.id }), 404, 'relationship_not_found');
  assert.equal(refused(await call(pr.partnerRelationshipAssign, BOSS, { id: r.id, body: { version: (await read(r.id)).version, officerId: SUPERVISOR.sub } }), 400, 'invalid_field').reason, 'not_a_partner_officer');
  assert.deepEqual(must(await call(pr.partnerRelationshipOfficers, BOSS)).officers.map(o => o.id).filter(id => [ASHA, BEN, BOSS, ROOT, SUPERVISOR].some(s => s.sub === id)).sort(), [ASHA, BEN, BOSS, ROOT].map(s => s.sub).sort());
});
test('PR-08d hold, decline, reopen: reasons, dates, who may, and what stays', async () => {
  const r = await prospect(ASHA); must(await call(pr.partnerRelationshipFollowUp, ASHA, { id: r.id, body: { requestId: rid(), kind: 'call', dueOn: '2099-01-01' } }));
  assert.equal(refused(await dispose(ASHA, r.id, { disposition: 'on_hold' }), 400, 'invalid_field').field, 'reviewOn'); assert.equal(must(await dispose(ASHA, r.id, { disposition: 'on_hold', reviewOn: '2099-01-01' })).relationship.reviewOn, '2099-01-01'); refused(await stage(ASHA, r.id, 'contacted'), 409, 'relationship_not_open');
  assert.equal(refused(await dispose(ASHA, r.id, { disposition: 'declined' }), 400, 'invalid_field').field, 'closeReason'); assert.equal(refused(await dispose(ASHA, r.id, { disposition: 'disqualified' }), 400, 'invalid_field').field, 'closeNote');
  const shut = must(await dispose(ASHA, r.id, { disposition: 'declined', closeReason: 'with_competitor' })).relationship; assert.deepEqual([shut.closeReason, Boolean(shut.closedAt), shut.reviewOn, shut.followUps[0].status], ['with_competitor', true, null, 'cancelled']);
  refused(await act(ASHA, r.id, { kind: 'call' }), 409, 'relationship_closed'); assert.equal(must(await call(pr.partnerRelationships, ASHA, { query: { q: r.name } })).total, 0); assert.equal(must(await call(pr.partnerRelationships, ASHA, { query: { q: r.name, disposition: 'all' } })).total, 1);
  refused(await dispose(ASHA, r.id, { disposition: 'open', closeNote: 'they called' }), 403, 'acl_forbidden'); assert.equal(refused(await dispose(BOSS, r.id, { disposition: 'open' }), 400, 'invalid_field').field, 'closeNote');
  const open = must(await dispose(BOSS, r.id, { disposition: 'open', closeNote: 'they called us' })).relationship; assert.deepEqual([open.disposition, open.closeReason, open.closedAt], ['open', null, null]);
  assert.deepEqual(open.activities.filter(a => a.kind === 'disposition_change').map(a => a.data.to), ['open', 'declined', 'on_hold']);
});
test('PR-C1 two people changing the same thing: the second is told, nothing is lost', async () => {
  const r = await prospect(ASHA); const both = await Promise.all([1, 2].map(n => call(pr.partnerRelationshipEdit, n === 1 ? ASHA : BOSS, { id: r.id, body: { version: r.version, areaText: `Area ${n}` } })));
  assert.deepEqual(both.map(o => o.statusCode).sort(), [200, 409]); assert.equal(both.find(o => o.statusCode === 409).body.error, 'version_conflict');
  assert.equal(refused(await stage(ASHA, r.id, 'evaluating'), 400, 'invalid_field').field, 'reason'); must(await stage(ASHA, r.id, 'evaluating', 'They came to us')); must(await stage(ASHA, r.id, 'engaged', 'Not ready')); refused(await stage(ASHA, r.id, 'converted'), 409, 'not_activated');
});
test('PR-F1 filters: region of the business or of a linked gym, stage, priority, officer, and a board that agrees with the list', async () => {
  const region = await db('AdminArea').where({ level: 'region', active: true }).orderBy('id').first(); const district = await db('AdminArea').where({ level: 'district', parentId: region.id, active: true }).orderBy('id').first(); const word = uid('flt');
  const typed = await prospect(ASHA, { name: `${word} a`, adminRegionId: region.id, adminDistrictId: district.id, priority: 'high' }); const g = await listing({ adminRegionId: region.id, adminDistrictId: district.id }); const linked = await prospect(ASHA, { name: `${word} b`, gymId: g.id, source: 'directory_listing' }); await prospect(ASHA, { name: `${word} c` });
  const ids = async query => must(await call(pr.partnerRelationships, ASHA, { query: { q: word, ...query } })).relationships.map(r => r.id);
  assert.deepEqual(await ids({ region: region.id, district: district.id }), [typed.id, linked.id]); assert.deepEqual(await ids({ priority: 'high' }), [typed.id]); assert.equal((await ids({ officer: 'me' })).length, 3); assert.equal((await ids({ stage: 'contacted' })).length, 0);
  must(await stage(ASHA, linked.id, 'contacted')); const { columns } = must(await call(pr.partnerRelationshipBoard, ASHA, { query: { q: word } })); assert.deepEqual(columns.slice(0, 3).map(c => [c.stage, c.total, c.relationships.length]), [['identified', 2, 2], ['contacted', 1, 1], ['engaged', 0, 0]]);
  assert.equal(must(await call(pr.partnerRelationships, ASHA, { query: { q: '%' } })).total, 0); refused(await call(pr.partnerRelationships, ASHA, { query: { stage: 'x' } }), 400, 'invalid_filter'); assert.ok(must(await call(pr.partnerRelationshipAreas, ASHA)).areas.length > 200);
});

// ── Privacy ─────────────────────────────────────────────────────────────────
test('PR-10 no contact detail or note in audit rows, the audit screen, errors or server logs', async (t) => {
  const lines = []; t.mock.method(console, 'error', (...a) => lines.push(a.join(' '))); const r = await prospect(ASHA, { name: `${PRIVATE.name} Gym ${uid('n')}`, sourceRef: SECRET, priorityReason: SECRET });
  const c = must(await call(pr.partnerRelationshipContactAdd, ASHA, { id: r.id, body: { requestId: rid(), role: 'owner', source: 'the_person', ...PRIVATE } })).relationship.contacts[0];
  must(await call(pr.partnerRelationshipContactEdit, ASHA, { id: r.id, childId: c.id, body: { version: c.version, name: `${PRIVATE.name} II` } })); const a = must(await act(ASHA, r.id, { kind: 'call', note: SECRET, contactId: c.id })).relationship.activities[0]; must(await stage(ASHA, r.id, 'meeting', SECRET)); must(await dispose(ASHA, r.id, { disposition: 'disqualified', closeNote: SECRET }));
  const outs = [await call(pr.partnerRelationshipContactAdd, ASHA, { id: r.id, body: { requestId: rid(), role: 'owner', source: 'the_person', name: PRIVATE.name, phone: `${PRIVATE.phone}x`, email: PRIVATE.email } }), await add(BEN, { name: r.name }), await act(ASHA, r.id, { kind: 'x', note: SECRET })];
  // A database failure in the middle: the caller and the log get a code, not what was typed.
  const broken = await call({ ...pr.partnerRelationshipContactAdd }, ASHA, { id: { toString() { throw Object.assign(new Error(PRIVATE.phone), { code: '22P02' }); } }, body: { ...PRIVATE } }); refused(broken, 500, 'partner_relationships_failed'); assert.deepEqual(lines.length, 1);
  must(await call(pr.partnerRelationshipEraseNote, BOSS, { id: r.id, childId: a.id })); const gone = must(await call(pr.partnerRelationshipContactErase, BOSS, { id: r.id, childId: c.id })).relationship; assert.deepEqual([gone.contacts[0].name, gone.contacts[0].phone, gone.contacts[0].email, gone.contacts[0].erased], [null, null, null, true]);
  const erased = gone.activities.find(x => x.id === a.id); assert.deepEqual([erased.note, erased.noteErased, erased.kind], [null, true, 'call']);
  const rows = await db('AuditLog').where({ target: r.id }); assert.ok(rows.length >= 8); const screen = must(await call(adminListAuditLog, AUDITOR, { query: { target: r.id } }));
  const everything = JSON.stringify([rows, screen, outs.map((o, i) => (i === 1 ? { ...o.body, matches: null } : o.body)), broken.body, lines]);
  for (const s of [PRIVATE.name, PRIVATE.phone, '713555111', PRIVATE.email, SECRET, SECRET.slice(0, 9)]) assert.ok(!everything.includes(s), `found ${s}`);
  const kept = JSON.stringify(await db('PartnerContact').where({ id: c.id })); assert.ok(!kept.includes(PRIVATE.phone) && !kept.includes(PRIVATE.name)); assert.ok(!ROUTES.some(([, x]) => /export/i.test(x.path)));
});
test('PR-S1 looking and working never change a gym, claim, KYC case or payment', async () => {
  const own = await selfRegistered(await owner()); const snap = async () => JSON.stringify(await Promise.all(['Gym', 'GymClaim', 'PartnerKycCase', 'PaymentRequest', 'Notification'].map(t => db.raw(`SELECT count(*), md5(string_agg(x::text, '' ORDER BY x::text)) FROM "${t}" x`).then(o => o.rows[0]))));
  const before = await snap(); const r = await prospect(ASHA, { gymId: own.id, source: 'self_registration' }); await read(r.id); must(await stage(ASHA, r.id, 'agreed', 'said yes')); must(await call(pr.partnerRelationshipInbox, ASHA)); must(await dispose(ASHA, r.id, { disposition: 'declined', closeReason: 'other', closeNote: 'x' }));
  assert.equal(await snap(), before);
});
