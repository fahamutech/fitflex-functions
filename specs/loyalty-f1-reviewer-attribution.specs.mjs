// FitFlex Rewards (Loyalty) · D-R112 (F-1) — reviewer attribution. A FitFlex reviewer who rejects a new campaign never
// becomes the commercial author of the editable copy, so the same reviewer — if otherwise independent — may approve the
// corrected submission. Genuine self-approval (same account or same person), gym-affiliated reviewers and anyone who
// authored or submitted the terms stay refused. Real routes, isolated CI database, synthetic people only.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/infra/knex-store.mjs';
import { ensureInit } from '../functions/index.mjs';
import { LOYALTY_FLAGS } from '../src/shared/feature-flags.mjs';
import { reviewRedraftAttribution } from '../src/services/loyalty-attribution-review.mjs';
import { createHarness, P, A, uid } from './support/loyalty-campaign-harness.mjs';

await ensureInit();
const H = createHarness('f1');
const { hit, create, submitted, persona, gym } = H;
const W = { persons: [] };

before(async () => {
  W.reviewer = await persona('admin');
  W.reviewer2 = await persona('admin');
  await H.start();
});
beforeEach(() => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  process.env.LOYALTY = 'true'; process.env.LOYALTY_CAMPAIGNS = 'true'; process.env.LOYALTY_PLATFORM_MEMBERS = 'true';
});
after(async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  await db('AuditLog').where({ action: 'loyalty.terms_attribution_corrected' }).whereIn('target', db('LoyaltyCampaign').whereIn('gymId', W.gyms ?? []).select('id')).del();
  await H.cleanup();
  if (W.persons.length) await db('Person').whereIn('id', W.persons).del();
  await db.destroy();
});

const U = (c, suffix = '') => `${P(c.gymId)}/${c.id}${suffix}`;
const REJECT = { reasonCategory: 'reward_details', reason: 'The reward terms need one change', requiredChanges: [{ field: 'terms', message: 'State that one reward is given per member' }], internalNote: 'checked against pilot rules' };
const terms = id => db('LoyaltyCampaignTerms').where({ campaignId: id }).orderBy('version');
async function world() {
  const g = await gym();
  (W.gyms ||= []).push(g);
  return { g, owner: await persona('owner', [g]), manager: await persona('manager', [g]) };
}
async function rejectNew(w, by = w.owner, reviewer = W.reviewer) {
  const c = await submitted(by, w.g);
  const r = await hit('POST', `${A}/${c.id}/reject`, reviewer, { version: c.version, ...REJECT });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.campaign;
}
/** The owner edits the copy and submits it again. */
async function correctAndResubmit(w, c, editor = w.owner) {
  let cur = (await hit('GET', U(c), editor)).body.campaign;
  const e = await hit('PUT', U(c, '/draft'), editor, { version: cur.version, terms: { en: 'One reward per member. Not transferable. No cash value. One per person.', sw: '[SW-PENDING] One reward per member.' } });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  cur = e.body.campaign;
  if (editor !== w.owner) cur = (await hit('GET', U(c), w.owner)).body.campaign;
  const s = await hit('POST', U(c, '/submit'), w.owner, { version: cur.version });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  return s.body.campaign;
}

test('ordinary rejection and correction: the copy keeps its author, the reviewer stays on the rejected version, and the same independent reviewer may approve', async () => {
  const w = await world();
  const c = await rejectNew(w);
  const [v1, v2] = await terms(c.id);
  assert.deepEqual([v1.status, v1.decidedBy, v1.createdBy, v1.submittedBy], ['rejected', W.reviewer.sub, w.owner.sub, w.owner.sub], 'rejecting reviewer and required changes stay on v1');
  assert.deepEqual(JSON.parse(JSON.stringify(v1.requiredChanges)), REJECT.requiredChanges);
  assert.deepEqual([v2.status, v2.createdBy], ['draft', w.owner.sub], 'the editable copy is the owner\'s, not the reviewer\'s');
  const ev = await db('LoyaltyEvent').where({ entityType: 'terms', entityId: v2.id, toState: 'draft' }).whereNull('fromState').first();
  assert.equal(ev.actorId, W.reviewer.sub, 'the reviewer is recorded as the cause of the copy');
  assert.equal(ev.data.cause ?? JSON.parse(ev.data).cause, 'rejected');
  const partner = (await hit('GET', U(c), w.owner)).body.campaign;
  assert.equal(partner.createdByYou, true, 'the owner sees the copy as theirs');
  const resubmitted = await correctAndResubmit(w, c);
  const ok = await hit('POST', `${A}/${c.id}/approve`, W.reviewer, { version: resubmitted.version, reason: 'Change made as asked' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const approvedV = (await terms(c.id)).find(t => t.status === 'approved');
  assert.deepEqual([approvedV.createdBy, approvedV.submittedBy, approvedV.decidedBy], [w.owner.sub, w.owner.sub, W.reviewer.sub]);
  const edit = await db('LoyaltyEvent').where({ entityType: 'terms', entityId: approvedV.id, fromState: 'draft', toState: 'draft' }).first();
  assert.equal(edit.actorId, w.owner.sub, 'the actual commercial editor is on the edit event');
});

test('a manager-prepared campaign: creator, editor, submitter, rejecting reviewer and approver are each kept', async () => {
  const w = await world();
  const draft = (await create(w.manager, w.g)).body.campaign;
  const s = await hit('POST', U(draft, '/submit'), w.owner, { version: draft.version });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const r = await hit('POST', `${A}/${draft.id}/reject`, W.reviewer, { version: s.body.campaign.version, ...REJECT });
  assert.equal(r.status, 200);
  const copy = (await terms(draft.id)).find(t => t.status === 'draft');
  assert.equal(copy.createdBy, w.manager.sub, 'the original creator (manager) stays the author');
  const resubmitted = await correctAndResubmit(w, draft, w.manager);
  const ok = await hit('POST', `${A}/${draft.id}/approve`, W.reviewer, { version: resubmitted.version, reason: 'Fixed' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const final = (await terms(draft.id)).find(t => t.status === 'approved');
  assert.deepEqual([final.createdBy, final.submittedBy, final.decidedBy], [w.manager.sub, w.owner.sub, W.reviewer.sub]);
  const edit = await db('LoyaltyEvent').where({ entityType: 'terms', entityId: final.id, fromState: 'draft', toState: 'draft' }).first();
  assert.equal(edit.actorId, w.manager.sub, 'the manager is recorded as the editor');
});

test('genuine self-approval stays refused: the same person through an admin account, before and after a rejection', async () => {
  const w = await world();
  const person = uid('per'); await db('Person').insert({ id: person }); W.persons.push(person);
  w.owner = await persona('owner', [w.g], { personId: person });
  const samePerson = await persona('admin', [], { personId: person });
  const c = await submitted(w.owner, w.g);
  assert.deepEqual([(await hit('POST', `${A}/${c.id}/approve`, samePerson, { version: c.version })).body.error], ['self_approval']);
  const r = await hit('POST', `${A}/${c.id}/reject`, W.reviewer, { version: c.version, ...REJECT });
  const resubmitted = await correctAndResubmit(w, r.body.campaign);
  for (const path of ['approve', 'reject']) {
    const x = await hit('POST', `${A}/${c.id}/${path}`, samePerson, { version: resubmitted.version, ...REJECT });
    assert.deepEqual([x.status, x.body.error], [403, 'self_approval'], path);
  }
  // the database rule still holds: approved terms never carry their author or submitter as decider
  const pending = (await terms(c.id)).find(t => t.status === 'pending_approval');
  const direct = await db('LoyaltyCampaignTerms').where({ id: pending.id }).update({ status: 'approved', decidedBy: w.owner.sub, decidedAt: new Date() }).then(() => null, e => e);
  assert.match(String(direct?.message), /self_approval/);
});

test('a gym-affiliated reviewer stays refused after a rejection cycle, while an independent one approves', async () => {
  const w = await world();
  const affiliated = await persona('admin', [], { gymIds: [w.g] });
  const c = await rejectNew(w);
  const resubmitted = await correctAndResubmit(w, c);
  for (const path of ['approve', 'reject']) {
    const x = await hit('POST', `${A}/${c.id}/${path}`, affiliated, { version: resubmitted.version, ...REJECT });
    assert.deepEqual([x.status, x.body.error], [403, 'self_approval'], path);
  }
  const ok = await hit('POST', `${A}/${c.id}/approve`, W.reviewer2, { version: resubmitted.version, reason: 'Independent check' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
});

test('owner withdrawal: the copy keeps the original creator; the withdrawing owner is recorded as the cause', async () => {
  const w = await world();
  const draft = (await create(w.manager, w.g)).body.campaign;
  const s = await hit('POST', U(draft, '/submit'), w.owner, { version: draft.version });
  const wd = await hit('POST', U(draft, '/withdraw'), w.owner, { version: s.body.campaign.version });
  assert.equal(wd.status, 200, JSON.stringify(wd.body));
  const copy = (await terms(draft.id)).find(t => t.status === 'draft');
  assert.equal(copy.createdBy, w.manager.sub);
  const ev = await db('LoyaltyEvent').where({ entityType: 'terms', entityId: copy.id }).whereNull('fromState').first();
  assert.equal(ev.actorId, w.owner.sub);
});

test('existing data: copies made before the fix are found; only unsubmitted drafts are corrected; history is appended, never rewritten', async () => {
  const w = await world();
  // two campaigns rejected under the OLD behaviour (simulated: the copy credited to the reviewer)
  const open = await rejectNew(w);
  const sent = await rejectNew(w);
  for (const c of [open, sent]) await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'draft' }).update({ createdBy: W.reviewer.sub });
  await db('LoyaltyCampaignTerms').where({ campaignId: sent.id, status: 'draft' }).update({ status: 'pending_approval', submittedBy: w.owner.sub, submittedAt: new Date() });
  const eventsBefore = await db('LoyaltyEvent').whereIn('campaignId', [open.id, sent.id]).select('id', 'actorId', 'data', 'reason').orderBy('id');
  const auditBefore = await db('AuditLog').whereIn('target', [open.id, sent.id]).select('id', 'actor', 'action', 'before', 'after').orderBy('id');

  const dry = await reviewRedraftAttribution(db);
  const mine = dry.affected.filter(a => [open.id, sent.id].includes(a.campaignId));
  assert.deepEqual(mine.map(a => [a.campaignId, a.outcome, a.reviewerIsAuthor]).sort(), [[open.id, 'would_correct', true], [sent.id, 'kept_as_evidence', true]].sort());
  assert.equal((await terms(open.id)).find(t => t.status === 'draft').createdBy, W.reviewer.sub, 'a dry run writes nothing');

  const run = await reviewRedraftAttribution(db, { apply: true });
  assert.ok(run.affected.some(a => a.campaignId === open.id && a.outcome === 'corrected'));
  assert.equal((await terms(open.id)).find(t => t.status === 'draft').createdBy, w.owner.sub, 'the open draft is corrected');
  assert.equal((await terms(sent.id)).find(t => t.status === 'pending_approval').createdBy, W.reviewer.sub, 'a submitted copy is evidence and is left alone');
  const eventsAfter = await db('LoyaltyEvent').whereIn('id', eventsBefore.map(e => e.id)).select('id', 'actorId', 'data', 'reason').orderBy('id');
  assert.deepEqual(eventsAfter, eventsBefore, 'existing events are unchanged');
  assert.deepEqual(await db('AuditLog').whereIn('id', auditBefore.map(e => e.id)).select('id', 'actor', 'action', 'before', 'after').orderBy('id'), auditBefore, 'existing audit rows are unchanged');
  const added = await db('LoyaltyEvent').where({ campaignId: open.id, actorId: 'system' }).select('reason', 'data');
  assert.equal(added.length, 1);
  assert.match(added[0].reason, /D-R112/);
  const audit = await db('AuditLog').where({ target: open.id, action: 'loyalty.terms_attribution_corrected' }).first();
  assert.ok(audit, 'the correction is audited');
  const again = await reviewRedraftAttribution(db, { apply: true });
  assert.equal(again.affected.filter(a => a.campaignId === open.id).length, 0, 'running again changes nothing');
  // partner history shows FitFlex System, never an id
  const h = await hit('GET', U(open, '/history'), w.owner);
  assert.equal(JSON.stringify(h.body).includes(W.reviewer.sub), false);
});
