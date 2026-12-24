// FitFlex Rewards (Loyalty) · M7-1B — governance and terms: G2 reviewer privacy (partner-visible required changes kept
// apart from FitFlex-only internal notes), G8 campaign objective, G11 / D-R101 FitFlex Pass exposure acknowledgement and
// the reviewed-inventory ceiling, D-R96 history attribution. Real routes, isolated CI database, synthetic people only.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { db } from '../src/infra/knex-store.mjs';
import { ensureInit } from '../functions/index.mjs';
import { LOYALTY_FLAGS } from '../src/shared/feature-flags.mjs';
import * as R from '../src/shared/loyalty-rules.mjs';
import { createHarness, P, A } from './support/loyalty-campaign-harness.mjs';

const require = createRequire(import.meta.url);
const m71b = require('../db/migrations/20270426090000-loyalty-campaign-governance.cjs');

await ensureInit();
const H = createHarness('m71b');
const { hit, create, submitted, approved, persona, gym, row } = H;
const W = {};

before(async () => {
  W.admin = await persona('admin');
  W.admin2 = await persona('admin');
  W.member = await persona('member');
  await H.start();
});
beforeEach(() => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  process.env.LOYALTY = 'true'; process.env.LOYALTY_CAMPAIGNS = 'true'; process.env.LOYALTY_PLATFORM_MEMBERS = 'true';
});
after(async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  await H.cleanup();
});

const U = (c, suffix = '') => `${P(c.gymId)}/${c.id}${suffix}`;
async function world({ pass = false } = {}) {
  const g = await gym({ allowedCategories: pass ? ['direct', 'platform_pass'] : ['direct'] });
  return { g, owner: await persona('owner', [g]), manager: await persona('manager', [g]) };
}
const PASS = { eligibleCategories: ['direct', 'platform_pass'] };
const ACK = { passExposureAcknowledged: true, passExposureNote: 'Pass payout exposure checked against the pilot cap' };
const NOTE = 'INTERNAL-ONLY reviewer note: gym had a dispute in October';
/** Nothing FitFlex-internal may appear anywhere in a partner or member answer. */
function assertClean(body, secrets, label) {
  const s = JSON.stringify(body);
  for (const x of secrets) assert.equal(s.includes(x), false, `${label}: leaked ${x}`);
  for (const key of ['"internalNote"', '"passExposureNote"', '"passExposureAckBy"', '"passExposureScope"', '"actorId"', '"requestId"', '"decidedBy":"']) {
    assert.equal(s.includes(key), false, `${label}: carries ${key}`);
  }
}

// ── Rules ────────────────────────────────────────────────────────────────────

test('rules: review input, exposure acknowledgement, objective and the cumulative exposure ceiling', () => {
  assert.deepEqual(R.checkReviewInput({}).value, { requiredChanges: null, internalNote: null });
  assert.deepEqual(R.checkReviewInput({ requiredChanges: [{ field: 'terms', message: ' Add the Swahili terms ' }] }).value.requiredChanges,
    [{ field: 'terms', message: 'Add the Swahili terms' }]);
  assert.deepEqual(R.checkReviewInput({ requiredChanges: [{ field: 'payout', message: 'no' }] }).fields.map(f => `${f.path}:${f.code}`),
    ['requiredChanges.0.message:length', 'requiredChanges.0.field:invalid']);
  assert.equal(R.checkReviewInput({ requiredChanges: Array(11).fill({ message: 'Fix it' }) }).fields[0].code, 'invalid');
  assert.equal(R.checkReviewInput({ internalNote: 'x'.repeat(2001) }).fields[0].code, 'too_long');
  assert.deepEqual(R.checkPassExposureAck({}).fields.map(f => `${f.path}:${f.code}`), ['passExposureAcknowledged:required', 'passExposureNote:required']);
  assert.deepEqual(R.checkPassExposureAck(ACK).value, { note: ACK.passExposureNote });
  assert.equal(R.reachesPassVisitors({ eligibleCategories: ['direct'] }), false);
  assert.equal(R.reachesPassVisitors({ eligibleCategories: ['direct', 'platform_pass'] }), true);
  const t = { eligibleCategories: ['platform_pass'] };
  assert.deepEqual(R.checkExposureCeiling({ approvedTerms: t, reviewedInventory: 20, next: 20 }), { ok: true });
  assert.equal(R.checkExposureCeiling({ approvedTerms: t, reviewedInventory: 20, next: 21 }).error, 'pass_exposure_review_required');
  assert.equal(R.checkExposureCeiling({ approvedTerms: t, reviewedInventory: null, next: 2 }).error, 'pass_exposure_review_required');
  assert.deepEqual(R.checkExposureCeiling({ approvedTerms: { eligibleCategories: ['direct'] }, reviewedInventory: null, next: 999 }), { ok: true });
  assert.deepEqual(R.CAMPAIGN_OBJECTIVES, ['new_customers', 'retention', 'attendance', 'pass_conversion', 'service_discovery', 'member_loyalty']);
  assert.deepEqual(R.CHANGE_POLICY.objective, { via: 'revision', material: false, note: 'M7-1B: planning label only; changes no rule' });
  assert.equal(R.MATERIAL_TERMS_KEYS.includes('objective'), false);
});

// ── G8 objective ─────────────────────────────────────────────────────────────

test('G8: objective is optional, validated, stored on the terms and frozen once submitted', async () => {
  const w = await world();
  const bad = await create(w.owner, w.g, { objective: 'make_money' });
  assert.deepEqual([bad.status, bad.body.fields?.[0]], [422, { path: 'objective', code: 'invalid' }]);
  const none = (await create(w.manager, w.g)).body.campaign;
  assert.equal(none.currentTerms?.objective ?? none.openTerms?.objective, null);
  const c = (await create(w.owner, w.g, { objective: 'retention' })).body.campaign;
  const t = c.openTerms ?? c.currentTerms;
  assert.equal(t.objective, 'retention');
  const ed = await hit('PUT', U(c, '/draft'), w.manager, { ...H.draftBody(), version: c.version, objective: 'attendance' });
  assert.equal(ed.status, 200, JSON.stringify(ed.body));
  const s = await hit('POST', U(c, '/submit'), w.owner, { version: ed.body.campaign.version });
  assert.equal(s.status, 200);
  const termsId = (s.body.campaign.openTerms ?? s.body.campaign.currentTerms).id;
  await assert.rejects(db('LoyaltyCampaignTerms').where({ id: termsId }).update({ objective: 'retention' }), /submitted terms cannot be edited/);
  await assert.rejects(db('LoyaltyCampaignTerms').where({ id: termsId }).update({ objective: 'growth' }), /check constraint|cannot be edited/);
});

// ── G2 reviewer privacy and D-R96 attribution ────────────────────────────────

test('G2: a rejection carries partner-visible required changes; the internal note and reviewer identity stay with FitFlex', async () => {
  const w = await world();
  const c = await submitted(w.owner, w.g);
  const badRc = await hit('POST', `${A}/${c.id}/reject`, W.admin, { version: c.version, reasonCategory: 'reward_details', reason: 'Needs changes', requiredChanges: [{ field: 'payout', message: 'Remove' }] });
  assert.equal(badRc.status, 422);
  const r = await hit('POST', `${A}/${c.id}/reject`, W.admin, {
    version: c.version, reasonCategory: 'reward_details', reason: 'The reward terms need two changes',
    requiredChanges: [{ field: 'terms', message: 'State that one reward is given per member' }, { message: 'Use a clearer reward photo' }],
    internalNote: NOTE,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // FitFlex sees everything.
  const admin = (await hit('GET', `${A}/${c.id}`, W.admin)).body.campaign;
  const rejected = admin.termsVersions.find(t => t.status === 'rejected');
  assert.equal(rejected.internalNote, NOTE);
  assert.equal(rejected.decidedBy, W.admin.sub);
  const audit = await db('AuditLog').where({ target: c.id, action: 'loyalty.campaign_rejected' }).first();
  assert.equal(audit.actor, W.admin.sub);
  assert.equal(JSON.stringify(audit.after).includes(NOTE), true);
  // The gym sees the decision, the reason and the required changes — never the note, the reviewer or raw ids.
  for (const who of [w.owner, w.manager]) {
    const d = await hit('GET', U(c), who);
    assert.equal(d.status, 200);
    const pv = d.body.campaign.termsVersions.find(t => t.status === 'rejected');
    assert.equal(pv.decisionReason, 'The reward terms need two changes');
    assert.deepEqual(pv.requiredChanges, [{ field: 'terms', message: 'State that one reward is given per member' }, { message: 'Use a clearer reward photo' }]);
    assert.deepEqual(pv.decidedBy, { kind: 'fitflex_team', name: 'FitFlex Team' });
    assertClean(d.body, [NOTE, W.admin.sub], 'detail');
    const h = await hit('GET', U(c, '/history'), who);
    assert.equal(h.status, 200);
    assertClean(h.body, [NOTE, W.admin.sub], 'history');
    const kinds = new Set(h.body.history.map(e => e.actor.kind));
    assert.equal(kinds.has('fitflex_team'), true);
    assert.equal(h.body.history.filter(e => e.actor.kind === 'fitflex_team').every(e => e.actor.name === 'FitFlex Team'), true);
    const mine = h.body.history.find(e => e.actor.kind === 'gym_user');
    assert.match(mine.actor.name, /^Loyalty m71b gym_operator /, 'gym staff appear by display name');
    const l = await hit('GET', P(w.g), who);
    assertClean(l.body, [NOTE, W.admin.sub], 'list');
  }
});

test('D-R96: former staff keep their place in history without exposing an id; automation shows as FitFlex System', async () => {
  const w = await world();
  const gone = await persona('manager', [w.g]);
  const c = (await create(gone, w.g)).body.campaign;
  await db('User').where({ id: gone.sub }).update({ gymIds: [], aclPermissions: [] });
  await db('LoyaltyEvent').insert({ id: `le_sys_${c.id.slice(-8)}`, gymId: w.g, campaignId: c.id, entityType: 'campaign', entityId: c.id,
    fromState: 'draft', toState: 'draft', actorId: 'system', actorRole: 'system', reason: 'lifecycle check', data: JSON.stringify({ runId: 'run_secret_1' }), requestId: 'req_secret_1', at: new Date() });
  const h = await hit('GET', U(c, '/history'), w.owner);
  assert.equal(h.status, 200);
  assertClean(h.body, [gone.sub, 'run_secret_1', 'req_secret_1'], 'history');
  const created = h.body.history.find(e => e.entityType === 'campaign' && e.to === 'draft');
  assert.equal(created.actor.kind, 'gym_user');
  assert.match(created.actor.name, /gym_staff/, 'a former staff member is still shown by name');
  const sys = h.body.history.find(e => e.actor.kind === 'fitflex_system');
  assert.deepEqual(sys.actor, { kind: 'fitflex_system', name: 'FitFlex System' });
  assert.deepEqual(sys.data, {}, 'internal run data is not shown');
  const d = await hit('GET', U(c), w.owner);
  assert.deepEqual([d.body.campaign.createdByYou, d.body.campaign.createdByActor.kind], [false, 'gym_user']);
  assert.equal('createdBy' in d.body.campaign, false);
});

test('G2: an admin connected to the gym can neither approve, reject nor lift its suspension (no self-approval)', async () => {
  const w = await world();
  const connected = await persona('admin', [], { gymIds: [w.g] });
  const c = await submitted(w.owner, w.g);
  const rj = await hit('POST', `${A}/${c.id}/reject`, connected, { version: c.version, reason: 'Please change the reward', reasonCategory: 'reward_details', requiredChanges: [{ message: 'Describe the reward clearly' }] });
  assert.deepEqual([rj.status, rj.body.error], [403, 'self_approval']);
  const ap = await hit('POST', `${A}/${c.id}/approve`, connected, { version: c.version });
  assert.deepEqual([ap.status, ap.body.error], [403, 'self_approval']);
  const ok = await hit('POST', `${A}/${c.id}/approve`, W.admin, { version: c.version, reason: 'Pilot rules checked' });
  assert.equal(ok.status, 200);
  const sus = await hit('POST', `${A}/${c.id}/suspend`, W.admin, { version: ok.body.campaign.version, reason: 'Checking a report from a member' });
  assert.equal(sus.status, 200, JSON.stringify(sus.body));
  const lift = await hit('POST', `${A}/${c.id}/lift-suspension`, connected, { version: sus.body.campaign.version, reason: 'Report checked, nothing found' });
  assert.deepEqual([lift.status, lift.body.error], [403, 'self_approval']);
  const lift2 = await hit('POST', `${A}/${c.id}/lift-suspension`, W.admin2, { version: sus.body.campaign.version, reason: 'Report checked, nothing found' });
  assert.equal(lift2.status, 200, JSON.stringify(lift2.body));
});

// ── G11 / D-R101 FitFlex Pass exposure ───────────────────────────────────────

test('G11: approving terms that reach FitFlex Pass visitors needs the exposure acknowledgement; the review is recorded internally', async () => {
  const w = await world({ pass: true });
  const c = await submitted(w.owner, w.g, PASS);
  const no = await hit('POST', `${A}/${c.id}/approve`, W.admin, { version: c.version, reason: 'Pilot rules checked' });
  assert.deepEqual([no.status, no.body.error, no.body.fields.map(f => f.path)], [422, 'pass_exposure_ack_required', ['passExposureAcknowledged', 'passExposureNote']]);
  assert.equal((await row(c.id)).status, 'pending_approval', 'nothing changed');
  const ok = await hit('POST', `${A}/${c.id}/approve`, W.admin, { version: c.version, reason: 'Pilot rules checked', internalNote: NOTE, ...ACK });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const t = await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first();
  assert.equal(t.passExposureAckBy, W.admin.sub);
  assert.equal(t.passExposureNote, ACK.passExposureNote);
  assert.equal(t.internalNote, NOTE);
  assert.deepEqual(Object.keys(t.passExposureScope).sort(), ['eligibleCategories', 'endsAt', 'inventoryTotal', 'passVisitsRequired', 'passWindowDays', 'stampsRequired', 'startsAt', 'welcomeCredits']);
  assert.equal(t.passExposureScope.inventoryTotal, 20);
  assert.equal(JSON.stringify(t.passExposureScope).match(/tzs|payout|price|amount/i), null, 'no money figure is recorded');
  assert.equal((await row(c.id)).passExposureReviewedInventory, 20);
  const d = await hit('GET', U(c), w.owner);
  assert.equal(d.body.campaign.passExposureReviewedInventory, 20, 'the gym may see the reviewed ceiling, not the note');
  assertClean(d.body, [NOTE, ACK.passExposureNote, W.admin.sub], 'detail');
  // A direct-only campaign needs no acknowledgement and holds no ceiling.
  const w2 = await world();
  const direct = await approved(w2.owner, W.admin, w2.g);
  assert.equal((await row(direct.id)).passExposureReviewedInventory, null);
});

test('D-R101: inventory increases on a Pass campaign stop at the reviewed ceiling; small steps cannot get round it; a renewed review raises it', async () => {
  const w = await world({ pass: true });
  const c0 = await submitted(w.owner, w.g, PASS);
  let c = (await hit('POST', `${A}/${c0.id}/approve`, W.admin, { version: c0.version, reason: 'Pilot rules checked', ...ACK })).body.campaign;
  const inc = async (n) => hit('POST', U(c, '/inventory'), w.owner, { version: (await row(c.id)).version, inventoryTotal: n });
  const one = await inc(21);
  assert.deepEqual([one.status, one.body.error, one.body.reviewedInventory], [409, 'pass_exposure_review_required', 20]);
  // Renewed review: validation, audience, connected admin, not an increase.
  const connected = await persona('admin', [], { gymIds: [w.g] });
  const rv = body => hit('POST', `${A}/${c.id}/pass-exposure-review`, body.who ?? W.admin, { version: c.version, ...body.b });
  assert.equal((await rv({ b: { inventoryCeiling: 30 } })).body.error, 'validation_failed');
  assert.deepEqual([(await rv({ who: connected, b: { inventoryCeiling: 30, ...ACK } })).body.error], ['self_approval']);
  assert.equal((await rv({ b: { inventoryCeiling: 20, ...ACK } })).body.error, 'not_an_increase');
  const ok = await rv({ b: { inventoryCeiling: 30, ...ACK } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  c = ok.body.campaign;
  assert.equal(c.passExposureReviewedInventory, 30);
  assert.equal(c.inventoryTotal, 20, 'the review alone adds no reward');
  for (const n of [24, 27, 30]) assert.equal((await inc(n)).status, 200, `step to ${n}`);
  const over = await inc(31);
  assert.deepEqual([over.status, over.body.error, over.body.reviewedInventory], [409, 'pass_exposure_review_required', 30]);
  const audit = await db('AuditLog').where({ target: c.id, action: 'loyalty.campaign_pass_exposure_reviewed' });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor, W.admin.sub);
  // Direct-only campaigns: no ceiling, and the review route refuses.
  const w2 = await world();
  const d = await approved(w2.owner, W.admin, w2.g);
  assert.equal((await hit('POST', U(d, '/inventory'), w2.owner, { version: d.version, inventoryTotal: 500 })).status, 200);
  const na = await hit('POST', `${A}/${d.id}/pass-exposure-review`, W.admin, { version: (await row(d.id)).version, inventoryCeiling: 600, ...ACK });
  assert.equal(na.body.error, 'not_pass_audience');
});

test('D-R101: a revision that keeps Pass visitors needs a fresh acknowledgement; one that drops them clears the ceiling', async () => {
  const w = await world({ pass: true });
  const c0 = await submitted(w.owner, w.g, PASS);
  const c = (await hit('POST', `${A}/${c0.id}/approve`, W.admin, { version: c0.version, reason: 'Pilot rules checked', ...ACK })).body.campaign;
  const rev = await hit('POST', U(c, '/revisions'), w.owner, { version: c.version, stampsRequired: 8 });
  assert.equal(rev.status, 201, JSON.stringify(rev.body));
  const sub = await hit('POST', U(c, '/submit'), w.owner, { version: rev.body.campaign.version });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  const no = await hit('POST', `${A}/${c.id}/approve`, W.admin, { version: sub.body.campaign.version });
  assert.equal(no.body.error, 'pass_exposure_ack_required');
  const yes = await hit('POST', `${A}/${c.id}/approve`, W.admin, { version: sub.body.campaign.version, ...ACK });
  assert.equal(yes.status, 200, JSON.stringify(yes.body));
  const rev2 = await hit('POST', U(c, '/revisions'), w.owner, { version: yes.body.campaign.version, eligibleCategories: ['direct'] });
  const sub2 = await hit('POST', U(c, '/submit'), w.owner, { version: rev2.body.campaign.version });
  const direct = await hit('POST', `${A}/${c.id}/approve`, W.admin, { version: sub2.body.campaign.version });
  assert.equal(direct.status, 200, JSON.stringify(direct.body));
  assert.equal((await row(c.id)).passExposureReviewedInventory, null);
});

// ── Partner and member payload sweep ─────────────────────────────────────────

test('G2 sweep: no partner write or read answer and no member route carries reviewer identity, notes or raw actor ids', async () => {
  const w = await world({ pass: true });
  const c0 = await submitted(w.owner, w.g, PASS);
  const secrets = [NOTE, ACK.passExposureNote, W.admin.sub];
  const appr = await hit('POST', `${A}/${c0.id}/approve`, W.admin, { version: c0.version, reason: 'Pilot rules checked', internalNote: NOTE, ...ACK });
  let c = appr.body.campaign;
  const answers = [];
  answers.push(['list', await hit('GET', P(w.g), w.owner)]);
  answers.push(['detail', await hit('GET', U(c), w.manager)]);
  answers.push(['history', await hit('GET', U(c, '/history'), w.manager)]);
  answers.push(['inventory', await hit('GET', U(c, '/inventory'), w.owner)]);
  const p = await hit('POST', U(c, '/pause'), w.manager, { version: c.version, reasonCategory: 'staffing_issue', reason: 'Two coaches are away' });
  answers.push(['pause', p]);
  const r = await hit('POST', U(c, '/resume'), w.owner, { version: p.body.campaign.version });
  answers.push(['resume', r]);
  const rv = await hit('POST', U(c, '/revisions'), w.manager, { version: r.body.campaign.version, stampsRequired: 9 });
  answers.push(['revision', rv]);
  answers.push(['validate', await hit('POST', U(c, '/validate'), w.manager, {})]);
  answers.push(['stale', await hit('POST', U(c, '/pause'), w.owner, { version: 1, reasonCategory: 'other', reason: 'Old version' })]);
  for (const [label, a] of answers) {
    assert.ok(a.status < 500, `${label}: ${a.status} ${JSON.stringify(a.body)}`);
    assertClean(a.body, secrets, label);
  }
  // Member routes: the member service never reads the review columns (static), and discovery answers carry none.
  const memberSrc = ['src/services/loyalty-enrolment-service.mjs', 'src/services/loyalty-member-service.mjs']
    .filter(f => fs.existsSync(f)).map(f => fs.readFileSync(f, 'utf8')).join('\n');
  for (const k of ['internalNote', 'passExposure', 'requiredChanges', 'decidedBy']) assert.equal(memberSrc.includes(k), false, `member code reads ${k}`);
  const m = await hit('GET', '/me/loyalty/campaigns', W.member);
  if (m.status === 200) assertClean(m.body, secrets, 'member list');
});

// ── Migration ────────────────────────────────────────────────────────────────

test('migration: down fails closed while review evidence exists; up is additive', async () => {
  const w = await world();
  const c = await submitted(w.owner, w.g);
  await hit('POST', `${A}/${c.id}/reject`, W.admin, { version: c.version, reason: 'Please change the reward', reasonCategory: 'reward_details', requiredChanges: [{ message: 'Describe the reward clearly' }], internalNote: NOTE });
  await assert.rejects(db.transaction(async trx => { await m71b.down(trx); }), /fails closed/);
  const cols = (await db.raw(`SELECT column_name FROM information_schema.columns WHERE table_name = 'LoyaltyCampaignTerms'
    AND column_name IN ('objective','requiredChanges','internalNote','passExposureAckBy','passExposureAckAt','passExposureNote','passExposureScope')`)).rows;
  assert.equal(cols.length, 7);
  await assert.rejects(db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'rejected' }).update({ passExposureAckBy: W.admin.sub }), /exposure_ack_check/);
});
