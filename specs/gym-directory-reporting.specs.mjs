// Gym directory · reporting, completeness and exports (owner approval 2026-12-15, Scope A;
// docs/gym-directory/30-reporting-and-completeness.md). Through the real routes and guards, on the CI database.
// Synthetic data, removed afterwards.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { gyms } from '../src/bootstrap/collections.mjs';
import * as routes from '../functions/gym-directory.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { DEFAULT_WEIGHTS, classOf, completenessOf, readWeights } from '../src/shared/gym-directory-completeness.mjs';
import { eatDay, readRange, teamReport } from '../src/shared/gym-directory-team-report.mjs';
import { publicationCheck } from '../src/shared/gym-directory-rules.mjs';

const uid = p => `${p}_rp_${randomUUID().slice(0, 8)}`;
const made = { gyms: [] };
const person = (name, ...aclPermissions) => ({ sub: uid(name), userType: 'admin', portalUser: true, aclPermissions });
const REP = person('rep', 'directory');
const REP2 = person('rep2', 'directory');
const SUPERVISOR = person('sup', 'directory_manage');
beforeEach(() => { process.env.GYM_DIRECTORY = 'true'; delete process.env.GYM_DIRECTORY_COMPLETENESS_WEIGHTS; routes.resetGymDirectoryLimits(); });
after(async () => {
  delete process.env.GYM_DIRECTORY;
  await db('Gym').whereIn('id', made.gyms).update({ listingVisibility: 'unlisted', publicationBasis: 'none', publicationBasisNote: null });
  await db('Gym').whereIn('id', made.gyms).update({ mergedIntoGymId: null });
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made.gyms).del();
  await db('AuditLog').where('action', 'gym_directory_exported').whereIn('actor', [SUPERVISOR.sub]).del();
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
async function listing(body = {}, as = REP) {
  const { listing: l } = must(await call(routes.adminDirectoryCreate, as, { body: { name: `Listing ${uid('n')}`, infoSource: 'staff visit', ...body } }), 201);
  made.gyms.push(l.id);
  return l;
}
const said = (id, decision = 'granted', as = REP) => call(routes.adminDirectoryPermission, as, { id, body: { decision, saidBy: 'Asha, owner', method: 'visit', decidedOn: '2026-12-01' } });
const show = id => call(routes.adminDirectoryVisibility, SUPERVISOR, { id, body: { listingVisibility: 'published', reason: 'ready' } });
const exportOf = (kind, as = SUPERVISOR, query = {}) => call(routes.adminDirectoryExport, as, { params: { kind }, query });

// A full profile. Each call gets its own phone and pin, so the listings are not taken for duplicates of each other.
let seq = 0;
const full = () => {
  seq += 1;
  return {
    location: `Plot ${seq}, Mikocheni`, coordinates: { lat: -6.7 - seq * 0.01 - Math.random() * 0.001, lng: 39.2 + seq * 0.01 }, publicPhone: `+25571${String(Date.now()).slice(-5)}${String(seq).padStart(2, '0')}`,
    description: 'A training floor and classes.', amenities: ['showers'], operatingHours: { mon: { open: '06:00', close: '21:00' } },
  };
};
const FULL = full();

test('R-01 completeness: the approved weights, all-or-nothing parts, classes; a bad setting falls back; never decides publication', () => {
  assert.equal(Object.values(DEFAULT_WEIGHTS).reduce((a, b) => a + b, 0), 100);
  const bare = { name: 'Bare gym' };
  assert.deepEqual(completenessOf(bare), { score: 5, class: 'minimal', missing: ['gps', 'verified', 'area', 'place', 'contact', 'hours', 'amenities', 'description', 'photos'] });
  // A region without a district does not count for the area part.
  assert.equal(completenessOf({ ...bare, adminRegionId: 'r' }).score, 5);
  const all = { ...bare, ...FULL, adminRegionId: 'r', adminDistrictId: 'd' };
  assert.equal(completenessOf(all, { photos: 1, verification: 'ok' }).score, 100);
  assert.equal(completenessOf(all, { photos: 1, verification: 'overdue' }).score, 85);
  assert.equal(completenessOf(all, { photos: 0, verification: 'due_soon' }).score, 95);
  assert.deepEqual([100, 99, 80, 79, 50, 49, 0].map(classOf), ['complete', 'nearly', 'nearly', 'partial', 'partial', 'minimal', 'minimal']);
  // Configurable: a valid setting is used; anything else falls back to the default.
  assert.equal(readWeights(JSON.stringify({ gps: 10, description: 15 })).weights.gps, 10);
  for (const bad of ['{', '[]', '{"gps":30}', '{"wifi":5}', '{"gps":19.5,"description":5.5}']) {
    const r = readWeights(bad);
    assert.equal(r.weights, DEFAULT_WEIGHTS, bad); assert.ok(r.problem, bad);
  }
  // A fully complete profile without the owner's yes may not be published; completeness is not consulted.
  assert.equal(publicationCheck({ gym: { id: 'g', ...all, commercialStatus: 'none', ownershipStatus: 'unclaimed', operatingStatus: 'open', archivedAt: null, mergedIntoGymId: null }, permission: null, bases: ['owner_consent'] }).eligible, false);
});

test('R-02 list: each listing carries its completeness; filters by class, missing part, added by, added dates; the Incomplete view', async () => {
  const done = await listing({ ...full(), checkedToday: true });
  const bare = await listing();
  const other = await listing({}, REP2);
  const q = query => call(routes.adminDirectoryList, SUPERVISOR, { query: { limit: 100, ...query } });
  const mine = must(await q({ addedBy: REP.sub }));
  assert.deepEqual(mine.items.map(i => i.id).sort(), [done.id, bare.id].sort());
  const one = mine.items.find(i => i.id === bare.id);
  assert.equal(one.completeness.score, 5); assert.equal(one.completeness.class, 'minimal'); assert.equal(one.completeness.missing[0], 'gps');
  // "me" is the person asking.
  assert.deepEqual(must(await call(routes.adminDirectoryList, REP2, { query: { addedBy: 'me', limit: 100 } })).items.map(i => i.id), [other.id]);
  assert.deepEqual(must(await q({ addedBy: REP.sub, missing: 'gps' })).items.map(i => i.id), [bare.id]);
  assert.deepEqual(must(await q({ addedBy: REP.sub, completeness: 'minimal' })).items.map(i => i.id), [bare.id]);
  assert.ok(must(await q({ addedBy: REP.sub, view: 'incomplete' })).items.some(i => i.id === bare.id));
  const today = eatDay(new Date());
  assert.equal(must(await q({ addedBy: REP.sub, from: today, to: today })).total, 2);
  assert.equal(must(await q({ addedBy: REP.sub, to: '2020-01-01' })).total, 0);
  assert.equal((await q({ from: '2026-13-40' })).statusCode, 400);
  assert.equal((await q({ missing: 'wifi' })).statusCode, 400);
  assert.equal((await q({ completeness: 'great' })).statusCode, 400);
  // The detail shows the same figure and the weights used.
  const detail = must(await call(routes.adminDirectoryGet, REP, { id: bare.id })).listing.completeness;
  assert.equal(detail.score, 5); assert.equal(detail.weights.gps, 20);
  // Average completeness on the dashboard.
  const ov = must(await call(routes.adminDirectoryOverview, REP)).completeness;
  assert.equal(typeof ov.average, 'number'); assert.ok(ov.minimal >= 1);
});

test('R-03 team report: creator, verifier, consent recorder and publisher each credited; ranges in Tanzania days', async () => {
  const REP = person('rep3', 'directory');
  const a = await listing({ ...full(), checkedToday: true }, REP);
  const b = await listing({}, REP);
  must(await said(a.id, 'granted', REP)); // the representative records the yes
  must(await show(a.id)); // the supervisor publishes
  must(await said(b.id, 'declined', SUPERVISOR)); // the supervisor records a no
  const today = eatDay(new Date());
  const r = must(await call(routes.adminDirectoryTeam, SUPERVISOR, { query: { from: today, to: today } }));
  assert.equal(r.timezone, 'Africa/Dar_es_Salaam');
  const rep = r.people.find(p => p.personId === REP.sub);
  const sup = r.people.find(p => p.personId === SUPERVISOR.sub);
  assert.deepEqual(
    [rep.added, rep.checks, rep.gymsChecked, rep.addedWithGps, rep.consentGranted, rep.published, rep.ofTheirsPublished, rep.draftsOpen],
    [2, 1, 1, 1, 1, 0, 1, 1],
  );
  assert.deepEqual([sup.added, sup.published, sup.publishEvents, sup.consentDeclined, sup.ofTheirsPublished], [0, 1, 1, 1, 0]);
  assert.ok(rep.lastActivityAt && sup.lastActivityAt);
  assert.equal(typeof rep.avgDaysToPublish, 'number');
  assert.ok(r.totals.added >= 2);
  // A representative may not see the team report.
  assert.equal((await call(routes.adminDirectoryTeam, REP, { query: {} })).statusCode, 403);
  for (const [query, reason] of [[{ from: '2026-12-10', to: '2026-12-01' }, 'after_to'], [{ from: '2024-01-01', to: '2026-12-01' }, 'range_too_long']]) {
    const out = await call(routes.adminDirectoryTeam, SUPERVISOR, { query });
    assert.deepEqual([out.statusCode, out.body.reason], [400, reason]);
  }
});

test('R-04 team report counting rules (pure): unique records, repeat checks, merged and archived, the range edges in EAT', () => {
  // 2026-12-01 in Tanzania runs from 2026-11-30T21:00Z to 2026-12-01T21:00Z.
  const range = readRange({ from: '2026-12-01', to: '2026-12-01' });
  assert.equal(range.start.toISOString(), '2026-11-30T21:00:00.000Z');
  assert.equal(range.end.toISOString(), '2026-12-01T21:00:00.000Z');
  const g = (id, extra = {}) => ({ id, createdBy: 'rep', createdAt: '2026-12-01T05:00:00Z', listingVisibility: 'draft', mergedIntoGymId: null, archivedAt: null, hasPin: false, verification: 'never', consent: null, completeness: 40, ...extra });
  const out = teamReport({
    range,
    gyms: [g('a'), g('b', { mergedIntoGymId: 'a' }), g('c', { archivedAt: '2026-12-01T06:00:00Z' }), g('late', { createdAt: '2026-12-01T21:00:00Z' }), g('early', { createdAt: '2026-11-30T21:00:00Z' })],
    events: [
      { actor: 'rep', action: 'gym_directory_checked', target: 'a', at: '2026-12-01T06:00:00Z' },
      { actor: 'rep', action: 'gym_directory_checked', target: 'a', at: '2026-12-01T07:00:00Z' },
      { actor: 'sup', action: 'gym_directory_published', target: 'a', at: '2026-12-01T08:00:00Z' },
      { actor: 'sup', action: 'gym_directory_published', target: 'a', at: '2026-12-01T09:00:00Z' },
    ],
    answers: [{ gymId: 'a', decision: 'granted', recordedBy: 'rep', recordedAt: '2026-12-01T07:30:00Z' }],
  });
  const rep = out.people.find(p => p.personId === 'rep');
  const sup = out.people.find(p => p.personId === 'sup');
  // "late" was added at 00:00 on 2 December in Tanzania: outside. "early" at 00:00 on 1 December: inside.
  assert.equal(rep.added, 4);
  assert.deepEqual([rep.duplicatesCreated, rep.archivedOfAdded], [1, 1]);
  assert.deepEqual([rep.checks, rep.gymsChecked], [2, 1]);
  assert.deepEqual([sup.published, sup.publishEvents, rep.ofTheirsPublished], [1, 2, 1]);
  assert.equal(rep.avgDaysToPublish, 0.1); // 3 hours from added to first published
  // Now: merged and archived records are not open drafts, pending answers or part of average completeness.
  assert.deepEqual([rep.draftsOpen, rep.consentPending, rep.avgCompleteness], [3, 3, 40]);
});

test('R-05 resolved duplicates: merges, undone merges and "not the same gym", with who, when and why', async () => {
  const k = await listing(); const d = await listing(); const n = await listing();
  must(await call(routes.adminDirectoryNotDuplicate, SUPERVISOR, { id: k.id, body: { gymId: n.id } }));
  must(await call(routes.adminDirectoryMerge, SUPERVISOR, { id: d.id, body: { intoGymId: k.id, reason: 'same gym, two visits' } }));
  must(await call(routes.adminDirectorySeparate, SUPERVISOR, { id: d.id, body: { reason: 'two branches' } }));
  const r = must(await call(routes.adminDirectoryResolvedDuplicates, SUPERVISOR, { query: { limit: 100 } }));
  const ours = r.items.filter(i => [k.id, d.id].includes(i.gym.id));
  const merged = ours.find(i => i.kind === 'merged'); const separated = ours.find(i => i.kind === 'separated');
  assert.deepEqual([merged.gym.id, merged.other.id, merged.reason, merged.by !== undefined], [d.id, k.id, 'same gym, two visits', true]);
  assert.deepEqual([separated.gym.id, separated.other.id, separated.reason], [d.id, k.id, 'two branches']);
  assert.ok(ours.some(i => i.kind === 'not_duplicate' && i.gym.id === k.id && i.other.id === n.id));
  // Undoing a merge also records that the two are different gyms.
  assert.ok(ours.some(i => i.kind === 'not_duplicate' && i.gym.id === d.id && i.other.id === k.id));
  // Newest first.
  assert.ok(r.items.every((i, x) => x === 0 || r.items[x - 1].at >= i.at));
  assert.equal((await call(routes.adminDirectoryResolvedDuplicates, REP, { query: {} })).statusCode, 403);
});

test('R-06 CSV exports: supervisors only, every page, about block, formula-safe, UTF-8, nothing private, audited', async () => {
  const REP2 = person('rep6', 'directory');
  const risky = await listing({ name: '=HYPERLINK("http://x")', internalNotes: 'SECRET-NOTE', ...full() }, REP2);
  must(await call(routes.adminDirectoryPermission, REP2, { id: risky.id, body: { decision: 'granted', saidBy: 'PRIVATE-SAYER', method: 'visit', decidedOn: '2026-12-01', note: 'PRIVATE-EVIDENCE' } }));
  for (let i = 0; i < 3; i += 1) await listing({ name: `Ukumbi wa Mazoezi ${i} — Zanzibar` }, REP2);
  // Backend authorization: a representative is refused, whatever the portal shows.
  for (const kind of ['directory', 'incomplete', 'team']) assert.equal((await exportOf(kind, REP2)).statusCode, 403, kind);
  assert.equal((await exportOf('everything')).statusCode, 400);

  const out = must(await exportOf('directory', SUPERVISOR, { addedBy: REP2.sub, limit: 1 }));
  assert.equal(out.statusCode ?? 200, 200);
  const text = out.toString('utf8');
  assert.equal(text.charCodeAt(0), 0xfeff, 'UTF-8 byte-order mark');
  const lines = text.slice(1).split('\r\n');
  assert.equal(lines[0], 'FitFlex gym directory export,directory');
  assert.ok(lines.some(l => l.startsWith('Filters,') && l.includes(`addedBy=${REP2.sub}`)));
  assert.ok(lines.some(l => l === 'Records,4'), 'every matching record, not one page');
  const header = lines.findIndex(l => l.startsWith('gym_id,'));
  assert.equal(lines.slice(header + 1).filter(Boolean).length, 4);
  assert.ok(text.includes('— Zanzibar'));
  // Formula injection: the risky name starts with a quote.
  assert.ok(lines.some(l => l.includes(`"'=HYPERLINK(""http://x"")"`)), 'formula cell neutralised');
  // Nothing private.
  for (const secret of ['SECRET-NOTE', 'PRIVATE-SAYER', 'PRIVATE-EVIDENCE']) assert.ok(!text.includes(secret), secret);

  const incomplete = must(await exportOf('incomplete', SUPERVISOR, { addedBy: REP2.sub })).toString('utf8');
  assert.ok(incomplete.includes('Records,3') || incomplete.includes('Records,4'));
  const team = must(await exportOf('team')).toString('utf8');
  assert.ok(team.includes('All staff (unique records)'));
  const audited = await db('AuditLog').where({ action: 'gym_directory_exported', actor: SUPERVISOR.sub }).orderBy('at');
  assert.deepEqual(audited.map(a => a.after.kind), ['directory', 'incomplete', 'team']);
  assert.equal(audited[0].after.count, 4); assert.equal(audited[0].after.filters.addedBy, REP2.sub);
});
