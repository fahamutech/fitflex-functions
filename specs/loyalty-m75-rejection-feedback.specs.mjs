// FitFlex Rewards (Loyalty) · M7-5 defect closure — D-R129 rejection feedback (M75-D5), D-R131 one primary business
// status, D-R132 neutral termination-review note for the gym. Real routes, isolated CI database, synthetic people only.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { db } from '../src/infra/knex-store.mjs';
import { ensureInit } from '../functions/index.mjs';
import { LOYALTY_FLAGS } from '../src/shared/feature-flags.mjs';
import * as R from '../src/shared/loyalty-rules.mjs';
import { createHarness, P, A } from './support/loyalty-campaign-harness.mjs';

const require = createRequire(import.meta.url);
const migration = require('../db/migrations/20270504090000-loyalty-rejection-feedback.cjs');

await ensureInit();
const H = createHarness('m75rj');
const { hit, create, submitted, approved, persona, gym } = H;
const W = {};

before(async () => {
  W.admin = await persona('admin');
  W.admin2 = await persona('admin');
  await H.start();
});
beforeEach(() => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  process.env.LOYALTY = 'true'; process.env.LOYALTY_CAMPAIGNS = 'true'; process.env.LOYALTY_LIFECYCLE = 'true';
});
after(async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  await H.cleanup();
});

const U = (c, suffix = '') => `${P(c.gymId)}/${c.id}${suffix}`;
async function world() {
  const g = await gym();
  return { g, owner: await persona('owner', [g]), manager: await persona('manager', [g]) };
}
const NOTE = 'PRIVATE-NOTE gym had a dispute in October';
const GOOD = {
  reasonCategory: 'reward_details', reason: 'The reward needs a clearer description before members can rely on it.',
  requiredChanges: [{ field: 'rewardName', message: 'Name the towel size' }, { message: 'Check the whole offer reads the same in both languages' }],
  internalNote: NOTE,
};
const codes = r => (r.body.fields || []).map(f => `${f.path}:${f.code}`);
const lastRejected = c => [...(c.termsVersions || [])].reverse().find(t => t.status === 'rejected');

test('rules: a rejection needs a category, an explanation and at least one change; a change without a field is campaign-level', () => {
  assert.deepEqual(R.checkRejectionInput({}).fields.map(f => `${f.path}:${f.code}`), ['reasonCategory:required', 'reason:required', 'requiredChanges:required']);
  assert.deepEqual(R.checkRejectionInput({ ...GOOD, reasonCategory: 'because' }).fields, [{ path: 'reasonCategory', code: 'invalid' }]);
  assert.deepEqual(R.checkRejectionInput({ ...GOOD, reason: 'Too short' }).fields, [{ path: 'reason', code: 'length' }]);
  assert.deepEqual(R.checkRejectionInput({ ...GOOD, requiredChanges: [] }).fields, [{ path: 'requiredChanges', code: 'required' }]);
  assert.deepEqual(R.checkRejectionInput({ ...GOOD, requiredChanges: [{ field: 'payout', message: 'Remove it' }] }).fields, [{ path: 'requiredChanges.0.field', code: 'invalid' }]);
  const ok = R.checkRejectionInput(GOOD).value;
  assert.deepEqual([ok.category, ok.requiredChanges.length, ok.internalNote], ['reward_details', 2, NOTE]);
  assert.deepEqual(R.checkRejectionInput({ ...GOOD, requiredChanges: [{ message: 'Review the whole campaign' }] }).value.requiredChanges, [{ message: 'Review the whole campaign' }]);
  // What the gym reads.
  assert.equal(R.partnerRejection({ status: 'approved' }), null);
  assert.deepEqual(R.partnerRejection({ status: 'rejected', decisionReason: 'Old free text', requiredChanges: null }),
    { category: null, explanation: null, explanationAvailable: false, requiredChanges: [], legacy: true });
  assert.deepEqual(R.partnerRejection({ status: 'rejected', decisionReason: 'Shown to the gym', decisionReasonPartnerFacing: true, requiredChanges: [{ message: 'Fix it' }] }),
    { category: null, explanation: 'Shown to the gym', explanationAvailable: true, requiredChanges: [{ field: null, scope: 'campaign', message: 'Fix it' }], legacy: true });
});

test('rules: one primary business status, by precedence, with what each restriction means', () => {
  const p = (campaign, terminationProposed = false) => R.campaignPresentation({ campaign, terminationProposed });
  const at = '2027-01-01T00:00:00.000Z';
  assert.deepEqual(p({ status: 'active' }), { primary: 'active', restrictions: [], operations: { enrolment: true, earning: true, redemption: true } });
  assert.deepEqual(p({ status: 'active', enrolmentClosedAt: at }), { primary: 'enrolment_closed', restrictions: ['enrolment_closed'], operations: { enrolment: false, earning: true, redemption: true } });
  assert.deepEqual(p({ status: 'paused', holdBy: 'owner', holdKind: 'voluntary', enrolmentClosedAt: at }).restrictions, ['gym_paused', 'enrolment_closed']);
  assert.deepEqual(p({ status: 'paused', holdBy: 'owner', holdKind: 'voluntary' }).operations, { enrolment: false, earning: false, redemption: true });
  assert.deepEqual(p({ status: 'paused', holdBy: 'owner', holdKind: 'voluntary' }, true).primary, 'termination_review');
  assert.deepEqual(p({ status: 'active' }, true), { primary: 'termination_review', restrictions: ['termination_review'], operations: { enrolment: true, earning: true, redemption: true } },
    'a proposal alone changes nothing a member can do (D-R132)');
  assert.deepEqual(p({ status: 'paused', holdBy: 'admin', holdKind: 'suspected_fraud', enrolmentClosedAt: at }, true),
    { primary: 'fitflex_restricted', restrictions: ['fitflex_restricted', 'termination_review', 'enrolment_closed'], operations: { enrolment: false, earning: false, redemption: false } });
  assert.equal(p({ status: 'paused', holdBy: 'system', holdKind: 'commercial_restriction' }).primary, 'fitflex_restricted');
  assert.deepEqual(p({ status: 'closing', terminatedAt: at, enrolmentClosedAt: at }, true), { primary: 'terminated', restrictions: ['terminated'], operations: { enrolment: false, earning: false, redemption: true } });
  assert.equal(p({ status: 'completed', terminatedAt: at }).primary, 'terminated');
  for (const status of ['draft', 'pending_approval', 'scheduled', 'closing', 'completed', 'cancelled']) assert.equal(p({ status }).primary, null, status);
  assert.deepEqual(R.CAMPAIGN_PRIMARY_STATUSES, ['terminated', 'fitflex_restricted', 'termination_review', 'gym_paused', 'enrolment_closed', 'active']);
});

test('D-R129: the route refuses a rejection without a category, a real explanation or a required change', async () => {
  const w = await world();
  const c = await submitted(w.owner, w.g);
  const R1 = `${A}/${c.id}/reject`;
  assert.deepEqual(codes(await hit('POST', R1, W.admin, { version: c.version, reason: GOOD.reason })), ['reasonCategory:required', 'requiredChanges:required']);
  assert.deepEqual(codes(await hit('POST', R1, W.admin, { ...GOOD, version: c.version, reason: 'No' })), ['reason:length']);
  assert.deepEqual(codes(await hit('POST', R1, W.admin, { ...GOOD, version: c.version, requiredChanges: [] })), ['requiredChanges:required']);
  assert.equal((await db('LoyaltyCampaignTerms').where({ campaignId: c.id }).first()).status, 'pending_approval', 'nothing was decided');
});

test('D-R129: a rejected new campaign shows the gym the category, the explanation and each change; the note stays private; resubmission works', async () => {
  const w = await world();
  const c = await submitted(w.owner, w.g);
  const r = await hit('POST', `${A}/${c.id}/reject`, W.admin, { ...GOOD, version: c.version });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const adminView = lastRejected((await hit('GET', `${A}/${c.id}`, W.admin)).body.campaign) ?? (await hit('GET', `${A}/${c.id}`, W.admin)).body.campaign;
  assert.ok(JSON.stringify((await hit('GET', `${A}/${c.id}`, W.admin)).body).includes(NOTE), 'FitFlex still reads its own note');
  assert.ok(adminView);
  for (const who of [w.owner, w.manager]) {
    const got = await hit('GET', U(c), who);
    assert.equal(got.status, 200, JSON.stringify(got.body));
    const body = JSON.stringify(got.body);
    assert.equal(body.includes(NOTE), false, 'the private note never reaches the gym');
    assert.equal(body.includes('"internalNote"'), false);
    assert.equal(got.body.campaign.displayStatus, 'rejected');
    const t = lastRejected(got.body.campaign);
    assert.deepEqual(t.rejection, { category: 'reward_details', explanation: GOOD.reason, explanationAvailable: true, legacy: false,
      requiredChanges: [{ field: 'rewardName', scope: 'field', message: 'Name the towel size' }, { field: null, scope: 'campaign', message: 'Check the whole offer reads the same in both languages' }] });
    assert.equal(t.decisionReason, GOOD.reason);
    assert.deepEqual(t.decidedBy, { kind: 'fitflex_team', name: 'FitFlex Team' });
    const hist = (await hit('GET', U(c, '/history'), who)).body.history || [];
    const ev = hist.find(e => e.entityType === 'terms' && e.to === 'rejected');
    assert.deepEqual([ev?.reason, ev?.data?.reasonCategory], [GOOD.reason, 'reward_details']);
  }
  // F-1 (D-R112): the fresh draft keeps the gym's author; the reviewer is never the author.
  const rows = await db('LoyaltyCampaignTerms').where({ campaignId: c.id }).orderBy('version');
  assert.deepEqual(rows.map(t => t.status), ['rejected', 'draft']);
  assert.equal(rows[1].createdBy, rows[0].createdBy);
  assert.notEqual(rows[1].createdBy, rows[0].decidedBy);
  assert.deepEqual([rows[1].rejectionCategory, rows[1].decisionReasonPartnerFacing], [null, null], 'the new draft starts clean');
  // The gym corrects and resubmits; the same reviewer may decide the correction (not their own work).
  const cur = (await hit('GET', U(c), w.owner)).body.campaign;
  const ed = await hit('PUT', U(c, '/draft'), w.owner, { ...H.draftBody(), version: cur.version });
  assert.equal(ed.status, 200, JSON.stringify(ed.body));
  const s = await hit('POST', U(c, '/submit'), w.owner, { version: ed.body.campaign.version });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const ap = await hit('POST', `${A}/${c.id}/approve`, W.admin, { version: s.body.campaign.version, reason: 'Corrected as asked' });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  const after = (await hit('GET', U(c), w.owner)).body.campaign;
  assert.equal(after.displayStatus, 'scheduled');
  assert.equal(lastRejected(after).rejection.category, 'reward_details', 'the earlier rejection stays readable in the versions');
  assert.equal(after.currentTerms.decisionReason, 'Corrected as asked');
});

test('D-R129: a rejected revision leaves the campaign as it was and tells the gym why', async () => {
  const w = await world();
  const c = await approved(w.owner, W.admin, w.g);
  const rv = await hit('POST', U(c, '/revisions'), w.owner, { version: c.version, rewardValidityDays: 10 });
  assert.equal(rv.status, 201, JSON.stringify(rv.body));
  const s = await hit('POST', U(c, '/submit'), w.owner, { version: rv.body.campaign.version });
  const r = await hit('POST', `${A}/${c.id}/reject`, W.admin2, { version: s.body.campaign.version, reasonCategory: 'dates_duration',
    reason: 'A shorter reward validity would disadvantage members already taking part.', requiredChanges: [{ field: 'rewardValidityDays', message: 'Keep at least 30 days' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const got = (await hit('GET', U(c), w.manager)).body.campaign;
  assert.deepEqual([got.status, got.currentTerms.rewardValidityDays], ['scheduled', 30]);
  assert.deepEqual(lastRejected(got).rejection.requiredChanges, [{ field: 'rewardValidityDays', scope: 'field', message: 'Keep at least 30 days' }]);
  assert.equal(lastRejected(got).rejection.category, 'dates_duration');
});

test('D-R129: older rejections show free text only when the record says it was written for the gym', async () => {
  const w = await world();
  const c = await submitted(w.owner, w.g);
  await hit('POST', `${A}/${c.id}/reject`, W.admin, { ...GOOD, version: c.version, reason: 'UNCLASSIFIED old reviewer wording' });
  const t = await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'rejected' }).first();
  // An old record: no category and a classification that is not confirmed.
  await db('LoyaltyCampaignTerms').where({ id: t.id }).update({ rejectionCategory: null, decisionReasonPartnerFacing: null });
  const got = await hit('GET', U(c), w.owner);
  const old = lastRejected(got.body.campaign);
  assert.deepEqual([old.rejection.explanation, old.rejection.explanationAvailable, old.rejection.legacy, old.rejection.category, old.decisionReason], [null, false, true, null, null]);
  assert.equal(old.rejection.requiredChanges.length, 2, 'required changes were always written for the gym');
  assert.equal(JSON.stringify(got.body).includes('UNCLASSIFIED'), false, 'the unclassified text is not in the gym answer');
  const hist = await hit('GET', U(c, '/history'), w.owner);
  assert.equal(hist.status, 200);
  assert.equal(JSON.stringify(hist.body).includes('UNCLASSIFIED'), false, 'nor in the gym history');
  assert.ok(JSON.stringify((await hit('GET', `${A}/${c.id}`, W.admin)).body).includes('UNCLASSIFIED'), 'FitFlex keeps the full record');
  // Confirmed partner-facing (decided under the "shown to the gym" form): the explanation is shown, still marked older.
  await db('LoyaltyCampaignTerms').where({ id: t.id }).update({ decisionReasonPartnerFacing: true });
  const shown = lastRejected((await hit('GET', U(c), w.owner)).body.campaign).rejection;
  assert.deepEqual([shown.explanation, shown.legacy, shown.category], ['UNCLASSIFIED old reviewer wording', true, null]);
});

test('migration: the category is checked and only a rejected version may carry one; down fails closed while one is recorded', async () => {
  const w = await world();
  const c = await submitted(w.owner, w.g);
  const t = await db('LoyaltyCampaignTerms').where({ campaignId: c.id }).first();
  await assert.rejects(db('LoyaltyCampaignTerms').where({ id: t.id }).update({ rejectionCategory: 'reward_details' }), /check constraint/);
  await hit('POST', `${A}/${c.id}/reject`, W.admin, { ...GOOD, version: c.version });
  await assert.rejects(db('LoyaltyCampaignTerms').where({ id: t.id }).update({ rejectionCategory: 'because' }), /check constraint/);
  await assert.rejects(db('LoyaltyCampaignTerms').where({ id: t.id }).update({ stampsRequired: 2 }), /cannot be edited/);
  await assert.rejects(migration.down(db), /fails closed/);
});
