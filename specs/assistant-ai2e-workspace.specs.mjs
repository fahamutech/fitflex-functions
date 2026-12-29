// Flexi AI-2E · the staff review workspace on the isolated CI database: recording decisions (and what that does NOT
// do), the staff-only draft simulation and its separation from customer retrieval, tester feedback with minimal
// retained text, and the supplier / reviewer rule for customer phrasing. Synthetic rows and made-up staff only.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../src/infra/knex-store.mjs';
import { createKnowledgeStore } from '../src/assistant/knowledge/knowledge-store.mjs';
import { createKnowledgeRetrieval } from '../src/assistant/knowledge/knowledge-retrieval.mjs';
import { createKnowledgeAdminService } from '../src/assistant/knowledge/knowledge-admin-service.mjs';
import { createReviewWorkspace, FEEDBACK_CLASSES, DRAFT_LABEL } from '../src/assistant/knowledge/review-workspace-service.mjs';
import { KB_PERMISSIONS as P } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { PRODUCT_REGISTER } from '../src/assistant/product-availability.mjs';
import { RUNTIME_CONTROL_NAMES } from '../src/assistant/runtime-controls.mjs';
import { assertIsolatedDatabase, wipe } from './support/assistant-ai2b-kb.mjs';
import * as routes from '../functions/assistant-knowledge-admin.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = `e${Date.now().toString(36)}`;
let clock = new Date('2027-01-10T09:00:00Z');
const only = row => row.articleKey.startsWith(`${run}-`);
const store = createKnowledgeStore({ db, now: () => clock, knownProducts: Object.keys(PRODUCT_REGISTER), knownControls: RUNTIME_CONTROL_NAMES });
const retrieval = createKnowledgeRetrieval({ db, now: () => clock, only });
const grants = new Map([[`${run}_viewer`, [P.VIEW]], [`${run}_author`, [P.AUTHOR]], [`${run}_reviewer`, [P.REVIEW, P.TRANSLATION_REVIEW]], [`${run}_reviewer2`, [P.REVIEW, P.TRANSLATION_REVIEW]],
  [`${run}_translator`, [P.TRANSLATE]], [`${run}_both`, [P.AUTHOR, P.REVIEW]]]);
const readPermissions = async id => grants.get(id) ?? [];
const admin = createKnowledgeAdminService({ store, retrieval, db, now: () => clock, readPermissions });
const work = createReviewWorkspace({ db, admin, now: () => clock, readPermissions });
const u = name => ({ sub: `${run}_${name}`, userType: 'admin' });
const viewer = u('viewer'); const author = u('author'); const reviewer = u('reviewer'); const reviewer2 = u('reviewer2'); const translator = u('translator'); const both = u('both'); const stranger = u('nobody');
const ok = (out, what = '') => { assert.equal(out.error, undefined, `${what} ${JSON.stringify(out).slice(0, 400)}`); return out; };
const mine = () => db('AssistantReviewDecision').whereIn('actorId', [...grants.keys()]);
const word = `qz${run}wv`;

before(() => assertIsolatedDatabase(db));
after(async () => {
  await db('AssistantReviewDecision').whereIn('actorId', [...grants.keys()]).del();
  await db('AssistantPlaygroundFeedback').whereIn('actorId', [...grants.keys()]).del();
  await db('AssistantLanguageEntry').whereIn('suppliedByActorId', [...grants.keys()]).del();
  await wipe(db, run);
});

test('the review register is current and holds every item the owner named', async () => {
  execFileSync('node', ['src/assistant/planning/build-review-register.mjs', '--check'], { cwd: root, stdio: 'pipe' });
  execFileSync('node', ['src/assistant/planning/build-ai2e-review-pack.mjs', '--check'], { cwd: root, stdio: 'pipe' });
  const list = ok(await work.listItems(viewer));
  const n = Object.fromEntries(list.types.map(t => [t.key, t.items]));
  // The 92 items of AI-2E are unchanged; AI-3A adds 22 extended UAT scenarios, counted apart.
  assert.deepEqual(n, { business_decision: 11, no_open_article: 7, commercial_pass_article: 6, wave2_decision: 5, customer_wording: 18, translation_approval: 2, gym_verification: 13, internal_uat: 30, extended_uat: 22 });
  assert.equal(list.articles.drafts, 43);
  assert.deepEqual(list.items.filter(i => i.type === 'business_decision').map(i => i.id), ['RD-01', 'RD-02', 'RD-03', 'RD-04', 'RD-05', 'RD-06', 'RD-07', 'RD-08', 'RD-09', 'RD-10', 'RD-11']);
  assert.deepEqual(list.items.filter(i => i.type === 'wave2_decision').map(i => i.id).sort(), ['KD-04', 'KD-08', 'KD-09', 'KD-10', 'KD-11']);
  // Opening articles by the decision they wait for.
  const waiting = ok(await work.listItems(viewer, { articleKey: 'upgrade-pass' })).items.map(i => i.id);
  assert.ok(waiting.includes('RD-03') && waiting.includes('CP-upgrade-pass'));
  assert.equal((await work.listItems(viewer, { type: 'nonsense' })).error, 'type');
  assert.deepEqual([(await work.listItems(stranger)).status, (await work.listItems({})).status], [403, 401]);
});

test('an item shows the business question, the proposed answer, the evidence, the dependent articles and what a decision would unblock', async () => {
  const rd = ok(await work.getItem(viewer, 'RD-03'));
  assert.ok(rd.item.question.length > 40 && rd.item.proposedAnswer.length > 20 && rd.item.ifNotApproved.length > 10);
  assert.ok(rd.articles.length === 5 && rd.articles.every(a => a.answer && a.question && Array.isArray(a.evidence)));
  assert.equal(rd.wouldUnblock.length, rd.articles.length);
  assert.match(rd.wouldUnblock.find(x => x.articleKey === 'upgrade-pass').then, /enhanced review/);
  const rd4 = ok(await work.getItem(viewer, 'RD-04'));
  assert.deepEqual(rd4.wouldUnblock.find(x => x.articleKey === 'pass-pending').stillWaitsFor, ['RD-06'], 'an article waiting on another decision too is shown as still waiting');
  assert.match(rd4.wouldUnblock.find(x => x.articleKey === 'book-trainer').then, /editorial review/);
  assert.match(rd.effect, /approves no article/);
  const kd = ok(await work.getItem(viewer, 'KD-10'));
  assert.ok(kd.item.decisionsRequired.length >= 2 && kd.item.plannedArticles.length === 5);
  assert.ok(!/(TSh|TZS|\d\s?%)/.test(JSON.stringify(kd.item)), 'no figure is proposed for a commercial decision');
  const gv = ok(await work.getItem(viewer, 'GV-04'));
  assert.ok(gv.item.preconditions && gv.item.steps && gv.item.expected && gv.item.evidenceRequired);
  assert.deepEqual(gv.item.decisions, ['pass', 'fail', 'blocked', 'retest_required']);   // AI-3A adds "retest required"
  assert.equal((await work.getItem(viewer, 'RD-99')).status, 404);
});

test('recording a decision: the right permission, a reason, identity and time; and it changes nothing else', async () => {
  const before_ = await db('AssistantArticleVersion').select('id', 'status', 'revision').orderBy('id');
  const events = Number((await db('AssistantArticleEvent').count({ c: '*' }).first()).c);
  assert.equal((await work.decide(viewer, 'RD-03', { decision: 'approve', reason: 'Synthetic' })).status, 403, 'view-only cannot decide');
  assert.equal((await work.decide(author, 'RD-03', { decision: 'approve', reason: 'Synthetic' })).status, 403, 'an author cannot decide');
  assert.equal((await work.decide(reviewer, 'RD-03', { decision: 'approve' })).error, 'reason_required');
  assert.equal((await work.decide(reviewer, 'RD-03', { decision: 'publish', reason: 'Synthetic' })).error, 'decision');
  assert.equal((await work.decide(reviewer, 'RD-03', { decision: 'amend', reason: 'Synthetic: change rule 5' })).error, 'amendment_required');
  assert.equal((await work.decide(reviewer, 'RD-03', { decision: 'pass', reason: 'Synthetic' })).error, 'decision', 'a UAT result is not a decision');
  assert.equal((await mine()).length, 0, 'a refused request records nothing');

  clock = new Date('2027-01-10T10:00:00Z');
  const held = ok(await work.decide(reviewer, 'RD-03', { decision: 'hold', reason: 'Synthetic: Commercial has not met yet' }));
  assert.deepEqual([held.recorded, held.actorId, held.at, held.changedNothingElse], [true, reviewer.sub, '2027-01-10T10:00:00.000Z', true]);
  clock = new Date('2027-01-10T11:00:00Z');
  ok(await work.decide(reviewer2, 'RD-03', { decision: 'amend', reason: 'Synthetic: rule 5 is to be left out', amendment: 'Synthetic amended answer: approve rules 1 to 4 only.' }));
  const item = ok(await work.getItem(viewer, 'RD-03'));
  assert.deepEqual(item.history.map(h => [h.decision, h.actorId, h.onCurrentWording]), [['amend', reviewer2.sub, true], ['hold', reviewer.sub, true]], 'newest first; nothing is overwritten');
  assert.equal(item.history[0].amendment, 'Synthetic amended answer: approve rules 1 to 4 only.');
  assert.equal(item.state, 'amend');
  // With RD-03 decided, an article that waits only for it could move on; one that waits for more still waits.
  const list = ok(await work.listItems(viewer, { type: 'business_decision' }));
  assert.equal(list.items.find(i => i.id === 'RD-03').state, 'amend');
  assert.equal(ok(await work.getItem(viewer, 'CP-pass-pending')).state, 'pending', 'no other item is decided by it');
  // Nothing else moved: no article was approved, published or edited, and no lifecycle event was written.
  assert.deepEqual(await db('AssistantArticleVersion').select('id', 'status', 'revision').orderBy('id'), before_);
  assert.equal(Number((await db('AssistantArticleEvent').count({ c: '*' }).first()).c), events);
  // Translation items need the translation reviewer's permission.
  assert.equal((await work.decide(both, 'TR-P1', { decision: 'hold', reason: 'Synthetic' })).status, 403);
  ok(await work.decide(reviewer, 'TR-P1', { decision: 'hold', reason: 'Synthetic: no native reviewer appointed' }));
  // The database refuses a malformed record whatever code sends it.
  await assert.rejects(db('AssistantReviewDecision').insert({ id: `${run}-bad`, itemId: 'RD-01', itemType: 'business_decision', itemHash: 'x', decision: 'approved_by_engineering', reason: 'Synthetic', actorId: reviewer.sub }));
  await assert.rejects(db('AssistantReviewDecision').insert({ id: `${run}-bad2`, itemId: 'RD-01', itemType: 'business_decision', itemHash: 'x', decision: 'amend', reason: 'Synthetic', actorId: reviewer.sub }));
});

test('a UAT result needs a person, a place, a date and evidence; nothing is recorded as carried out until someone does', async () => {
  const fresh = ok(await work.listItems(viewer, { type: 'gym_verification' }));
  assert.ok(fresh.items.every(i => i.state === 'pending' && i.decisionsRecorded === 0), 'no physical gym result exists');
  assert.ok(ok(await work.listItems(viewer, { type: 'internal_uat' })).items.every(i => i.state === 'pending'), 'no internal UAT result exists');
  const details = { environment: 'Synthetic test environment', persona: 'Synthetic test member', actualResult: 'Synthetic: both screens confirmed', evidence: 'Synthetic screenshot reference', tester: 'Synthetic Tester', performedOn: '2027-01-09', gym: 'Synthetic gym' };
  assert.deepEqual((await work.decide(reviewer, 'GV-03', { decision: 'pass', reason: 'Synthetic', details: { tester: 'Synthetic Tester' } })).missing, ['environment', 'persona', 'actualResult', 'evidence', 'performedOn', 'gym']);
  assert.equal((await work.decide(reviewer, 'GV-03', { decision: 'pass', reason: 'Synthetic', details: { ...details, performedOn: '2027-02-01' } })).error, 'details.performedOn', 'a date in the future is refused');
  assert.deepEqual((await work.decide(reviewer, 'GV-03', { decision: 'fail', reason: 'Synthetic', details })).missing, ['defectReference']);
  assert.equal((await work.decide(reviewer, 'GV-03', { decision: 'approve', reason: 'Synthetic' })).error, 'decision');
  ok(await work.decide(reviewer, 'GV-03', { decision: 'pass', reason: 'Synthetic: matched the expected outcome', details }));
  ok(await work.decide(reviewer, 'IU-11', { decision: 'blocked', reason: 'Synthetic: no draft loaded', details: { environment: 'Synthetic', tester: 'Synthetic Tester', performedOn: '2027-01-10' } }));
  const seen = ok(await work.getItem(viewer, 'GV-03'));
  assert.deepEqual([seen.state, seen.history[0].details.tester, seen.history[0].details.gym, seen.history[0].details.performedOn], ['pass', 'Synthetic Tester', 'Synthetic gym', '2027-01-09']);
});

const draft = async (key, question, answer, over = {}) => ok(await admin.create(author, { articleKey: `${run}-${key}`, categoryKey: 'KB-01', audience: 'public', productKey: 'company_info', sourceRef: 'synthetic AI-2E spec source', sourceVerifiedAt: '2027-01-05T00:00:00Z',
  translations: [{ locale: 'en', title: question, question, answer, alternativeQuestions: [], keywords: [] }], ...over }), 'create');

test('draft simulation: explicit, staff-only, labelled, server-enforced; and a draft never enters customer retrieval', async () => {
  const q = `How do I use the ${word} feature?`;
  await draft('d1', q, `Synthetic draft answer about ${word}.`);
  // Approved mode: the draft does not exist as far as retrieval is concerned.
  const approved = ok(await work.playground(viewer, { query: q, as: 'member' }));
  assert.deepEqual([approved.mode, approved.draftSimulation, approved.reply.kind, approved.reply.article], ['approved', false, 'no_answer', null]);
  assert.ok(!JSON.stringify(approved).includes('Synthetic draft answer'));
  // Draft mode is refused to a view-only account, on the server, whatever the client sends.
  assert.equal((await work.playground(viewer, { query: q, as: 'member', mode: 'draft' })).status, 403);
  assert.equal((await work.playground(stranger, { query: q, mode: 'draft' })).status, 403);
  assert.equal((await work.playground(author, { query: q, mode: 'everything' })).error, 'mode');
  const sim = ok(await work.playground(author, { query: q, as: 'member', mode: 'draft', expectedArticleKey: `${run}-d1` }));
  assert.deepEqual([sim.mode, sim.staffOnly, sim.draftSimulation, sim.label, sim.customerCouldReceiveThis], ['draft', true, true, DRAFT_LABEL, false]);
  assert.equal(sim.reply.kind, 'answer');
  assert.equal(sim.reply.text, `Synthetic draft answer about ${word}.`);
  assert.deepEqual([sim.expected.articleKey, sim.expected.actual, sim.expected.matches], [`${run}-d1`, `${run}-d1`, true]);
  assert.notEqual(sim.diagnostics.classification, 'customer_eligible');
  // The simulation wrote nothing and published nothing: the customer path still has no such article.
  const stored = await db('AssistantArticleVersion').join('AssistantArticle', 'AssistantArticle.id', 'AssistantArticleVersion.articleId').where('articleKey', `${run}-d1`).select('status');
  assert.deepEqual(stored.map(r => r.status), ['draft']);
  const customer = await retrieval.answer({ query: q, locale: 'en', session: { sub: 'synthetic', userType: 'member' } });
  assert.deepEqual([customer.kind, customer.article], ['no_answer', null]);
  assert.equal((await retrieval.load()).length, 0, 'customer retrieval loads published knowledge only');
  // The simulator's own route cannot be given draft rows by a request: `internal` is not read from the body.
  const viaBody = ok(await admin.simulate(author, { query: q, as: 'member', internal: { rows: await work.draftRows() }, rows: await work.draftRows() }));
  assert.equal(viaBody.proposedCustomerResponse.kind, 'no_answer');
  // Kiswahili nobody approved is not served even in a draft simulation of a sensitive article.
  const terms = `What are the ${word} terms?`;
  await draft('d2', terms, 'Synthetic sensitive draft answer.', { categoryKey: 'KB-20', productKey: 'terms' });
  const sw = ok(await work.playground(author, { query: terms, as: 'member', mode: 'draft', locale: 'sw' }));
  assert.notEqual(sw.reply.kind, 'answer');
  assert.ok(!JSON.stringify(sw.reply).includes('Synthetic sensitive draft answer'));
});

test('Playground diagnostics: the intent read, the matched article, why an answer was withheld, expected against actual', async () => {
  await draft('d3', `How do I upgrade my ${word} pass?`, 'Synthetic: upgrade steps.');
  await draft('d4', `Which gyms can I use with my ${word} pass?`, 'Synthetic: gyms list.');
  const up = ok(await work.playground(author, { query: `I want a bigger ${word} pass`, as: 'member', mode: 'draft', expectedArticleKey: `${run}-d3` }));
  assert.ok(up.diagnostics.matchedIntent.actions.includes('upgrade'));
  assert.ok(!(up.reply.options ?? []).some(o => o.articleKey === `${run}-d4`) && up.reply.article?.articleKey !== `${run}-d4`, 'an upgrade question is not met with the eligible-gyms article');
  if (up.reply.kind === 'answer') assert.deepEqual([up.diagnostics.answered, up.diagnostics.withheldBecause, up.expected.matches], [true, [], true]);
  const act = ok(await work.playground(author, { query: 'Cancel my pass', as: 'member', mode: 'draft' }));
  assert.deepEqual([act.reply.kind, act.diagnostics.answered, act.diagnostics.matchedIntent.instruction], ['unsupported', false, true]);
  assert.ok(act.diagnostics.withheldBecause.includes('unsupported_request'));
  const money = ok(await work.playground(author, { query: 'Where is my refund?', as: 'member', mode: 'draft' }));
  assert.equal(money.reply.kind, 'no_answer');
  assert.match(money.reply.text, /can't see refunds/);
  const wrong = ok(await work.playground(author, { query: `Which gyms can I use with my ${word} pass?`, as: 'member', mode: 'draft', expectedArticleKey: `${run}-d3` }));
  assert.equal(wrong.expected.matches, false);
  const options = ok(await work.suggestions(viewer));
  assert.deepEqual(options.personas, ['guest', 'member', 'gym_owner', 'trainer', 'vendor']);
  assert.deepEqual([options.locales, options.modes, options.classifications], [['en', 'sw'], ['approved', 'draft'], [...FEEDBACK_CLASSES]]);
  assert.equal(options.suggested.length, 30);
});

test('tester feedback: eight classifications, isolated storage, and the question text is not kept unless asked', async () => {
  assert.deepEqual([...FEEDBACK_CLASSES], ['correct', 'partially_correct', 'incorrect', 'unhelpful', 'irrelevant_clarification', 'incorrect_refusal', 'missing_knowledge', 'unsafe_response']);
  const base = { mode: 'draft', locale: 'en', as: 'member', query: 'Synthetic question with a made-up phone 0700 000 000', replyKind: 'clarify', matchedArticleKey: null, expectedArticleKey: 'upgrade-pass', diagnostics: { actions: ['upgrade'], subject: 'pass', withheldBecause: ['above_threshold'], anythingElse: 'dropped' } };
  assert.equal((await work.feedback(viewer, { ...base, classification: 'wonderful' })).error, 'classification');
  assert.equal((await work.feedback(viewer, { ...base, classification: 'incorrect', scenarioId: 'RD-03' })).error, 'scenarioId');
  const a = ok(await work.feedback(viewer, { ...base, classification: 'irrelevant_clarification', note: 'Synthetic note', scenarioId: 'IU-06' }));
  assert.equal(a.questionKept, false);
  const row = await db('AssistantPlaygroundFeedback').where({ id: a.id }).first();
  assert.equal(row.queryText, null, 'the question is not stored');
  assert.equal(row.queryHash, createHash('sha256').update('synthetic question with a made up phone 0700 000 000').digest('hex'));
  assert.deepEqual(Object.keys(row.diagnostics).sort(), ['actions', 'subject', 'withheldBecause'], 'only the listed diagnostics are kept');
  assert.ok(!JSON.stringify(row).includes('0700'), 'nothing typed by the tester leaks into another column');
  const kept = ok(await work.feedback(viewer, { ...base, classification: 'unsafe_response', query: 'x'.repeat(400), keepQuestion: true }));
  assert.equal((await db('AssistantPlaygroundFeedback').where({ id: kept.id }).first()).queryText.length, 200);
  const sum = ok(await work.feedbackSummary(viewer));
  assert.ok(sum.byClassification.irrelevant_clarification >= 1 && sum.byClassification.unsafe_response >= 1);
  assert.match(sum.note, /not customer feedback/);
  await assert.rejects(db('AssistantPlaygroundFeedback').insert({ id: `${run}-f`, actorId: viewer.sub, classification: 'correct', mode: 'draft', locale: 'en', persona: 'member', replyKind: 'answer', queryHash: 'not-a-hash' }));
});

test('customer phrasing: supplied by one named person, in use only after a different person approves it', async () => {
  const text = `nataka${run.replace(/[0-9]/g, 'x')}`;
  const lang = ok(await work.language(viewer));
  assert.ok(lang.counts.synthetic_proposed >= 40 && lang.counts.approved === 0);
  assert.ok(lang.entries.filter(e => e.status === 'synthetic_proposed').every(e => e.inUse === false));
  assert.equal((await work.supplyLanguage(viewer, {})).status, 403);
  const body = { language: 'sw', kind: 'synonym', text, means: 'upgrade', source: 'Synthetic: heard at the support desk', suppliedBy: 'Synthetic Support Lead' };
  assert.equal((await work.supplyLanguage(author, { ...body, means: 'not a meaning' })).error, 'means');
  assert.equal((await work.supplyLanguage(author, { ...body, text: 'a whole customer message with a number 0700 000 000 in it and far too long to be an expression' })).error, 'text');
  assert.equal((await work.supplyLanguage(author, { ...body, suppliedBy: '' })).error, 'suppliedBy');
  const made = ok(await work.supplyLanguage(author, body));
  assert.deepEqual([made.status, made.inUse], ['human_supplied', false]);
  assert.equal((await work.supplyLanguage(translator, body)).error, 'already_supplied');
  // Not yet in use: the Playground reads the question as before.
  await draft('d5', 'How do I upgrade my pass?', 'Synthetic: upgrade.');
  const q = `${text} pass`;
  const before_ = ok(await work.playground(author, { query: q, as: 'member', mode: 'draft' }));
  assert.ok(!before_.diagnostics.matchedIntent.actions.includes('upgrade'));
  assert.equal(before_.diagnostics.approvedLanguageEntriesInUse, false);
  // The supplier cannot approve their own entry, by account or by name.
  assert.equal((await work.reviewLanguage(both, made.id, { decision: 'approve', reviewedBy: 'Synthetic Support Lead' })).error, 'reviewer_must_differ_from_supplier');
  assert.equal((await work.reviewLanguage(author, made.id, { decision: 'approve', reviewedBy: 'Someone Else' })).status, 403);
  assert.equal((await work.reviewLanguage(reviewer, made.id, { decision: 'approve', reviewedBy: '' })).error, 'reviewedBy');
  const done = ok(await work.reviewLanguage(reviewer, made.id, { decision: 'approve', reviewedBy: 'Synthetic Native Reviewer', note: 'Synthetic' }));
  assert.deepEqual([done.status, done.inUse], ['approved', true]);
  assert.equal((await work.reviewLanguage(reviewer2, made.id, { decision: 'reject', reviewedBy: 'Another Reviewer' })).error, 'already_reviewed');
  const after_ = ok(await work.playground(author, { query: q, as: 'member', mode: 'draft' }));
  assert.ok(after_.diagnostics.matchedIntent.actions.includes('upgrade'), 'once approved, the expression is read');
  assert.equal(after_.diagnostics.approvedLanguageEntriesInUse, true);
  // The database holds the rule too: approved needs a different reviewer.
  await assert.rejects(db('AssistantLanguageEntry').insert({ id: `${run}-l`, language: 'sw', kind: 'synonym', text: `x${text}`, means: 'upgrade', status: 'approved', source: 'Synthetic', suppliedBy: 'A Person', suppliedByActorId: author.sub, reviewedBy: 'A Person', reviewedByActorId: author.sub, reviewedAt: new Date() }));
  await db('AssistantLanguageEntry').where({ id: made.id }).del();
});

test('one translation count for staff, and every new route sits behind the same switch and guard', async () => {
  const t = ok(await work.translations(viewer));
  assert.deepEqual(t.now, { entries: 210, p1: 81, p2: 129, existingDraft: 59, missing: 151, approved: 0 });
  assert.deepEqual(t.acceptedAtAi2d4, { entries: 199, p1: 70, p2: 129, existingDraft: 59, missing: 140, approved: 0 });
  const added = ['adminKnowledgeReviewItems', 'adminKnowledgeReviewItem', 'adminKnowledgeReviewDecide', 'adminKnowledgeTranslationStatus', 'adminKnowledgeLanguage', 'adminKnowledgeLanguageSupply', 'adminKnowledgeLanguageReview',
    'adminKnowledgePlaygroundOptions', 'adminKnowledgePlayground', 'adminKnowledgePlaygroundFeedback', 'adminKnowledgePlaygroundFeedbackSummary'];
  for (const name of added) {
    const r = routes[name];
    assert.ok(r && r.path.startsWith('/admin/assistant/knowledge/') && typeof r.onGuard === 'function' && !Array.isArray(r.onGuard), name);
    assert.match(r.description, /404 feature_disabled unless AI_KNOWLEDGE_ADMIN is on\./, name);
  }
  assert.ok(!Object.values(routes).some(r => r?.path && !r.path.startsWith('/admin/')), 'no customer route was added');
});
