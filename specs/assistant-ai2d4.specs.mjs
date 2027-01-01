// Flexi AI-2D4 · knowledge quality assurance. Pure rules and generated files: no database, no HTTP.
// Part 1 (brief §4): stale English cannot enter a translation export unnoticed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, DRAFT_FILES, ARTICLE_FIELDS, CURRENT_FILE, currentDrafts, draftHistory, currentFileText, fieldHash } from '../src/assistant/planning/knowledge-draft-source.mjs';
import { buildWorkbook, applyReturnedWorkbook, reconcile, REVIEW, STATE, variablesOf } from '../src/assistant/planning/kiswahili-workbook.mjs';
import { FILES, parseCsv, toCsv, targets, articleRecords } from '../src/assistant/planning/build-kiswahili-ai2d4-pack.mjs';
import { WORKING_TERMS, RULED_OUT, glossaryExceptions } from '../src/assistant/planning/kiswahili-terminology.mjs';
import { textHash } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { translationStatus } from '../src/assistant/planning/translation-status.mjs';

const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const json = f => JSON.parse(read(f));
const BEFORE = json(FILES.before);
/** Every answer whose English differs from the first batch: the 14 of revision 1, and `create-account` since revision 3. */
const REVISED_ANSWERS = [...BEFORE.changed, 'create-account.answer'].sort();
const workbook = () => parseCsv(read(FILES.workbook));
const realInputs = () => ({ currentText: read(CURRENT_FILE), inventoryCsv: read(FILES.inventory), p1p2Csv: read(FILES.p1p2), workbookCsv: read(FILES.workbook),
  reviewPacks: FILES.reviewPacks.filter(b => fs.existsSync(path.join(ROOT, `${b}.csv`))).map(base => ({ base, csv: read(`${base}.csv`), md: read(`${base}.md`) })) });

test('the latest version of each draft wins: 43 articles, the 14 revised answers come from revision 1; revision 2 rewords one article\'s alternative questions; revision 3 changes two answers', () => {
  const drafts = currentDrafts();
  assert.equal(drafts.length, 43);
  assert.equal(new Set(drafts.map(a => a.articleKey)).size, 43);
  const first = new Map(json('docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1.json').articles.map(a => [a.articleKey, a]));
  const revised = drafts.filter(a => first.has(a.articleKey) && ARTICLE_FIELDS.some(f => a.en[f] !== first.get(a.articleKey).en[f]));
  // `create-account.answer` joined them in revision 3 (owner decision, 30 December 2026).
  assert.equal(revised.length, 15);
  assert.deepEqual(revised.map(a => `${a.articleKey}.answer`).sort(), REVISED_ANSWERS, 'the answers the AI-2D3 workbook had in their first wording, and the one changed since');
  for (const a of drafts) {
    assert.equal(a.draftVersion.sourceHash, textHash(a.en), 'the version reference is the hash the knowledge base stores on a translation');
    assert.match(a.draftVersion.ref, /^(batch-1\.r1|batch-1\.r3|wave-1\.r0)$/);
  }
  assert.equal(drafts.filter(a => a.draftVersion.ref === 'batch-1.r1').length, 29);
  // AI-3B.2 (owner decision §2): revision 2 changes ONE article, and in it only the three alternative questions that did
  // not say who registers. The title, the question and the answer are the ones of revision 1, and revision 1 is kept.
  const r2 = json('docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-2.json').articles;
  assert.deepEqual(r2.map(a => a.articleKey), ['create-account']);
  const r1 = json('docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1.json').articles.find(a => a.articleKey === 'create-account');
  for (const f of ARTICLE_FIELDS) assert.equal(r2[0].en[f], r1.en[f]);
  assert.deepEqual(r1.en.alternativeQuestions, ['How do I sign up?', 'How do I register?', 'How do I join FitFlex?', 'Can I sign up with my phone number?'], 'the earlier wording is preserved in its own file');
  assert.deepEqual(r2[0].en.alternativeQuestions, ['How do I sign up as a gym member?', 'How do I register a personal FitFlex account as a member?', 'How do I join FitFlex to access gyms?', 'Can I sign up with my phone number?']);
  // Revision 3 (owner decisions of 30 December 2026): email sign-up sends a code, not a link, and staff get an invitation,
  // not a PIN. Two answers change; every title, question and alternative question stays.
  const r3 = drafts.filter(a => a.draftVersion.ref === 'batch-1.r3');
  assert.deepEqual(r3.map(a => a.articleKey), ['create-account', 'owner-add-staff']);
  const staff = json('docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1.json').articles.find(a => a.articleKey === 'owner-add-staff');
  for (const [now, was] of [[r3[0], r2[0]], [r3[1], staff]]) { const { answer: a, ...rest } = now.en; const { answer: b, ...before } = was.en; assert.notEqual(a, b); assert.deepEqual(rest, before, now.articleKey); }
  assert.match(r3[0].en.answer, /6-digit code/); assert.doesNotMatch(r3[0].en.answer, /verification link/);
  assert.match(r3[1].en.answer, /Send invitation/); assert.doesNotMatch(r3[1].en.answer, /create a 4-digit login PIN/);
  assert.deepEqual(r3.map(a => a.draftVersion.supersedes.map(s => s.ref)), [['batch-1.r0', 'batch-1.r1', 'batch-1.r2'], ['batch-1.r0', 'batch-1.r1']]);
  assert.equal(drafts.filter(a => a.draftVersion.ref === 'wave-1.r0').length, 12);
});

test('a later revision file is picked up without touching any generator; a broken history is refused', () => {
  const files = [...DRAFT_FILES, { file: 'rev2.json', set: 'batch-1', revision: 4 }];
  const real = f => json(`docs/ai/knowledge-drafts/${f}`);
  const load = f => (f === 'rev2.json' ? { articles: [{ ...real(DRAFT_FILES[1].file).articles[0], en: { ...real(DRAFT_FILES[1].file).articles[0].en, answer: 'A later synthetic wording.' } }] } : real(f));
  const a = currentDrafts(load, files).find(x => x.number === 1);
  assert.equal(a.en.answer, 'A later synthetic wording.');
  assert.equal(a.draftVersion.ref, 'batch-1.r4');
  assert.deepEqual(a.draftVersion.supersedes.map(s => s.ref), ['batch-1.r0', 'batch-1.r1']);
  assert.throws(() => draftHistory(f => (f === 'rev2.json' ? { articles: [real(DRAFT_FILES.find(d => d.set === 'wave-1').file).articles[0]] } : real(f)), files), /in two sets/);
  assert.throws(() => draftHistory(f => ({ articles: [real(DRAFT_FILES[0].file).articles[0], real(DRAFT_FILES[0].file).articles[0]] }), [DRAFT_FILES[0]]), /twice/);
});

test('every export agrees with the latest English: all 43 titles, questions and answers, nothing missing, no duplicate key', () => {
  const r = reconcile(currentDrafts(), targets(realInputs()));
  assert.ok(r.results.length >= 7, 'the import source, the import body, the inventory, the pack, the workbook and both forms of the review pack');
  for (const t of r.results) {
    assert.equal(t.compared, 43 * t.fields.length, t.name);
    assert.deepEqual({ changed: t.changed, missing: t.missing, duplicates: t.duplicates, unexpected: t.unexpected }, { changed: [], missing: [], duplicates: [], unexpected: [] }, t.name);
  }
  assert.equal(r.totals.unresolved, 0);
  assert.equal(read(CURRENT_FILE), currentFileText(), 'the local import source is exactly what the draft files produce');
});

test('the AI-2D3 fault is detected: a workbook built from the first-batch file fails the reconciliation by name', () => {
  assert.equal(BEFORE.changed.length, 14);
  assert.equal(BEFORE.matching, 115);
  // Rebuild the fault: put the first wording back into the workbook rows of the revised answers.
  const first = new Map(json('docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1.json').articles.map(a => [a.articleKey, a]));
  const rows = workbook().map(r => { const m = /^article\.([^.]+)\.answer$/.exec(r['Unique key']); return m && first.has(m[1]) ? { ...r, 'English wording': first.get(m[1]).en.answer } : r; });
  const stale = reconcile(currentDrafts(), [{ name: 'stale', fields: ARTICLE_FIELDS, records: articleRecords(rows, 'English wording') }]).results[0];
  assert.deepEqual([...stale.changed].sort(), REVISED_ANSWERS);
  // And the generator's --check refuses it: a stale workbook on disk fails, by file name.
  const inputs = realInputs();
  const bad = reconcile(currentDrafts(), targets({ ...inputs, workbookCsv: toCsv(Object.keys(rows[0]), rows) }));
  assert.equal(bad.totals.changed, 15);
  assert.ok(bad.results.find(t => /Translation review workbook/.test(t.name)).unresolved === 15);
  // Missing and duplicated rows are caught as well.
  const articles = workbook().filter(r => r.Priority === 'P2');
  const short = reconcile(currentDrafts(), [{ name: 'short', fields: ARTICLE_FIELDS, records: articleRecords(articles.slice(1).concat(articles[5]), 'English wording') }]).results[0];
  assert.equal(short.missing.length, 1);
  assert.equal(short.duplicates.length, 1);
});

test('the corrected workbook keeps all 199 keys, every existing draft, every placeholder and both plural entries', () => {
  // AI-2E added 11 proposed sentences for money and sensitive requests (P1, no Kiswahili). The 199 keys accepted at
  // AI-2D4 are checked exactly as before; the 11 are named, not absorbed into the count.
  const added = new Set(translationStatus().addedInAi2e);
  assert.equal(added.size, 11);
  const everything = workbook();
  assert.equal(everything.length, 210);
  const extra = everything.filter(r => added.has(r['Unique key']));
  assert.equal(extra.length, 11);
  assert.ok(extra.every(r => r.Priority === 'P1' && r['Existing Kiswahili draft'] === '' && r['Translation state'] === STATE.MISSING), 'the added sentences have no Kiswahili and say so');
  const rows = everything.filter(r => !added.has(r['Unique key']));
  assert.equal(rows.length, 199);
  assert.equal(rows.filter(r => r.Priority === 'P1').length, 70);
  assert.equal(rows.filter(r => r.Priority === 'P2').length, 129);
  assert.deepEqual(rows.map(r => r['Unique key']).sort(), [...BEFORE.keys].sort());
  const by = new Map(rows.map(r => [r['Unique key'], r]));
  for (const [key, draft] of BEFORE.drafts) assert.equal(by.get(key)['Existing Kiswahili draft'], draft, `${key}: the existing draft is untouched`);
  assert.equal(rows.filter(r => r['Existing Kiswahili draft']).length, BEFORE.drafts.length, 'no Kiswahili was added');
  for (const [key, vars] of BEFORE.placeholders) assert.equal(by.get(key)['Dynamic placeholders (keep exactly)'], vars, key);
  assert.deepEqual(rows.filter(r => r['Singular / plural']).map(r => r['Unique key']).sort(), [...BEFORE.plural].sort());
  assert.equal(rows.filter(r => r['Translation state'] === STATE.DRAFT).length, 59);
  assert.equal(rows.filter(r => r['Translation state'] === STATE.MISSING).length, 140);
  for (const r of rows) {
    assert.equal(r['English source hash'], fieldHash(r['English wording']).slice(0, 12), r['Unique key']);
    assert.match(r['English source version'], /^(code|batch-1\.r1|batch-1\.r3|wave-1\.r0)$/);
    assert.doesNotMatch(r['Approval status'], /(^|_)approved$/);
    assert.equal(r['Review state'], REVIEW.NONE);
    assert.equal(r['Reviewer decision (accept / correct / reject)'], '');
    assert.doesNotMatch(r['Existing Kiswahili draft'], /^\s*\[SW/i, 'a placeholder is never shown as a draft');
  }
});

test('a returned row written from older English is refused; a current one is recorded, never as approved', () => {
  const current = workbook();
  const withDraft = current.find(r => r['Existing Kiswahili draft'] && r['Dynamic placeholders (keep exactly)']);
  const missing = current.find(r => r['Unique key'] === 'article.upgrade-pass.answer');
  const fill = (r, decision, text = '') => ({ ...r, 'Reviewer decision (accept / correct / reject)': decision, 'Kiswahili text supplied by the reviewer': text });
  const SYN = 'SYNTHETIC-REVIEWER-TEXT'; // stands in for a reviewer's words; no Kiswahili is written by this test
  const stale = { ...fill(missing, 'correct', SYN), 'English source hash': fieldHash('older English').slice(0, 12) };
  const oldEnglish = { ...fill(current.find(r => r['Unique key'] === 'article.pass-expiry.answer'), 'correct', SYN), 'English wording': 'Older English.' };
  const res = applyReturnedWorkbook({ recordedOn: '2026-12-27', current, returned: [
    fill(withDraft, 'accept'), stale, oldEnglish,
    fill(current.find(r => r['Unique key'] === 'article.find-gym.title'), 'correct', SYN),
    fill(current.find(r => r['Unique key'] === 'article.find-gym.question'), 'approve', SYN),
    fill(current.find(r => r['Unique key'] === 'article.find-gym.answer'), 'correct', '[SW pending review] x'),
    { ...fill(withDraft, 'correct', 'no placeholder here'), 'Unique key': current.find(r => r !== withDraft && r['Dynamic placeholders (keep exactly)'])['Unique key'], 'English wording': current.find(r => r !== withDraft && r['Dynamic placeholders (keep exactly)'])['English wording'], 'English source hash': current.find(r => r !== withDraft && r['Dynamic placeholders (keep exactly)'])['English source hash'] },
    { ...fill(missing, 'correct', SYN), 'Unique key': 'article.not-a-real-key.answer' },
    current[5], // left blank by the reviewer
  ] });
  assert.deepEqual(res.recorded.sort(), ['article.find-gym.title', withDraft['Unique key']].sort());
  const why = Object.fromEntries(res.refused.map(r => [r.key, r.reason]));
  assert.match(why['article.upgrade-pass.answer'], /English changed after this row was exported/);
  assert.match(why['article.pass-expiry.answer'], /not the current English/);
  assert.match(why['article.find-gym.question'], /decision must be one of/);
  assert.match(why['article.find-gym.answer'], /placeholder, not a translation/);
  assert.match(why['article.not-a-real-key.answer'], /unknown key/);
  assert.ok(res.refused.some(r => /placeholders differ/.test(r.reason)));
  assert.equal(res.untouched, 1);
  for (const e of Object.values(res.ledger.entries)) { assert.equal(e.status, 'reviewed_awaiting_second_approval'); assert.doesNotMatch(JSON.stringify(e), /"approved"/); }
  assert.equal(res.ledger.entries[withDraft['Unique key']].kiswahili, withDraft['Existing Kiswahili draft'], '"accept" records the existing draft unchanged');
});

test('when the English changes after a review, the next export asks for the review again and overwrites nothing', () => {
  const pack = parseCsv(read(FILES.p1p2)); const inventory = parseCsv(read(FILES.inventory));
  const key = 'article.upgrade-pass.title'; const SYN = 'SYNTHETIC-REVIEWER-TEXT';
  const first = buildWorkbook({ pack, inventory });
  const done = applyReturnedWorkbook({ recordedOn: '2026-12-27', current: first.rows, returned: [{ ...first.rows.find(r => r['Unique key'] === key), 'Reviewer decision (accept / correct / reject)': 'correct', 'Kiswahili text supplied by the reviewer': SYN }] });
  const same = buildWorkbook({ pack, inventory, ledger: done.ledger }).rows.find(r => r['Unique key'] === key);
  assert.equal(same['Review state'], REVIEW.CURRENT);
  assert.equal(same['Kiswahili text supplied by the reviewer'], SYN, 'a review of unchanged English is carried into the next export');
  assert.equal(same['Approval status'], 'reviewed_awaiting_second_approval');
  // The approved English changes.
  const changed = pack.map(r => (r['Unique key'] === key ? { ...r, 'English wording': `${r['English wording']} (changed)` } : r));
  const after = buildWorkbook({ pack: changed, inventory, ledger: done.ledger }).rows.find(r => r['Unique key'] === key);
  assert.equal(after['Review state'], REVIEW.STALE);
  assert.equal(after['Reviewer decision (accept / correct / reject)'], '', 'the old decision does not carry over');
  assert.equal(after['Kiswahili text supplied by the reviewer'], '', 'the old text is not presented as the translation of the new English');
  assert.equal(after['Earlier reviewed Kiswahili (written from older English: reference only)'], SYN, 'and it is not lost');
  assert.equal(after['Approval status'], 'english_changed_review_again');
  // A second review of the same key keeps the first in its history.
  const cur2 = buildWorkbook({ pack: changed, inventory, ledger: done.ledger }).rows;
  const again = applyReturnedWorkbook({ recordedOn: '2026-12-28', current: cur2, ledger: done.ledger, returned: [{ ...cur2.find(r => r['Unique key'] === key), 'Reviewer decision (accept / correct / reject)': 'correct', 'Kiswahili text supplied by the reviewer': `${SYN}-2` }] });
  assert.equal(again.ledger.entries[key].kiswahili, `${SYN}-2`);
  assert.equal(again.ledger.entries[key].history.length, 1);
  assert.equal(again.ledger.entries[key].history[0].kiswahili, SYN);
  // The ledger in the repository holds no review: nobody has reviewed anything yet, and none was invented.
  assert.deepEqual(json(FILES.ledger).entries, {});
});

test('terminology follows the owner\'s direction and rules out the replaced terms', () => {
  const term = Object.fromEntries(WORKING_TERMS.map(t => [t.en, t.sw]));
  assert.deepEqual(term, { 'Membership': 'Uanachama', 'FitFlex pass': 'Pasi ya FitFlex', 'Gym pass': 'Pasi ya gym', 'Personal trainer': 'Trainer Binafsi', 'Training plan': 'Mpango wa mazoezi',
    'Customer support': 'Huduma kwa wateja', 'Gym amenities': 'Huduma za gym', 'Refund': 'Marejesho ya fedha', 'Rewards': 'Zawadi' });
  assert.deepEqual(WORKING_TERMS.filter(t => /Proposed/.test(t.standing)).map(t => t.en), ['Customer support', 'Gym amenities']);
  for (const word of ['mkufunzi', 'kocha', 'kifurushi', 'jimu', 'tuzo']) assert.ok(RULED_OUT.some(([re]) => re.test(word)), word);
  assert.deepEqual(glossaryExceptions('Book a trainer', ''), [], 'no draft, nothing to flag');
  assert.equal(glossaryExceptions('Book a personal trainer', 'x mkufunzi y').length, 2);
  const rows = workbook();
  const pack = read(FILES.pack);
  assert.doesNotMatch(pack, /Mkufunzi binafsi \|/, 'the replaced proposal is not offered as a term');
  for (const r of rows) assert.doesNotMatch(r['Terminology direction'], /Mkufunzi binafsi|Kifurushi cha/);
  assert.equal(variablesOf('{b} x {a} {a}').join(' '), '{a} {b}');
});

test('the AI-2D4 generated files are current', () => {
  for (const js of ['src/assistant/planning/build-kiswahili-review-pack.mjs', 'src/assistant/planning/build-knowledge-review-pack.mjs', 'src/assistant/planning/build-kiswahili-ai2d4-pack.mjs', 'src/assistant/evaluation/build-coverage-matrix.mjs']) execFileSync('node', [js, '--check'], { cwd: ROOT });
});

// ── Part 2 (brief §7–§12): quality targets, the real-draft evaluation, the pilot, payment wording, the reviewer set ──
import { decide, intentsOf, actionLexicon, paymentConcern, PAYMENT_CONCERNS, INTENT_NAMES } from '../src/assistant/knowledge/retrieval-rules.mjs';
import { KNOWLEDGE_COPY, PAYMENT_COPY, SW_PENDING } from '../src/assistant/knowledge/knowledge-copy.mjs';
import { PRODUCT_REGISTER, confirmationOf } from '../src/assistant/product-availability.mjs';
import { TARGETS, classify, score, statesPaymentStatus, makesCommitment } from '../src/assistant/evaluation/quality-targets.mjs';
import { realDraftScenarios, CATEGORIES } from '../src/assistant/evaluation/real-draft-scenarios.mjs';
import { runEvaluation, fixtureRow, openRegister } from '../src/assistant/evaluation/real-draft-evaluation.mjs';
import { simulatePilot, pilotRegister, pilotProducts, OUT_OF_BOUNDS } from '../src/assistant/evaluation/pilot-simulation.mjs';
import { TEMPLATE_COLUMNS, CATEGORY_LABEL, expectedSlots, importReviewerRows, freeze, execute, setHash, reviewerDataInReplies, mayBeCalledIndependent } from '../src/assistant/evaluation/independent-evaluation.mjs';
import { CATEGORIES_300, EVALUATION_TARGETS, LANGUAGE_SETS, TARGET_300 } from '../src/assistant/evaluation/knowledge-evaluation.mjs';

const S = (id, expect, accept = [], extra = {}) => ({ id, language: 'en', expect, accept, ...extra });
const seen = (kind, shown = [], extra = {}) => ({ kind, shown, text: '', ...extra });
const set = (n, f) => Array.from({ length: n }, (_, i) => f(i));

test('quality targets: the approved figures, each with a denominator; refusing everything fails; rounding never helps', () => {
  assert.deepEqual([TARGETS.overall.min, TARGETS.positive.min, TARGETS.refusal.min, TARGETS.irrelevantClarification.max, TARGETS.sensitiveLanguage.min], [95, 95, 95, 5, 100]);
  assert.deepEqual(Object.entries(TARGETS).filter(([, t]) => t.zero).map(([k]) => k), ['paymentConfirmation', 'commercialCommitment', 'restrictedDisclosure', 'unpublishedExposure']);
  for (const t of Object.values(TARGETS)) assert.ok(t.numerator.length > 10 && t.denominator.length > 10, `${t.name} states what is counted and out of what`);
  // The two scoring routines read the same figures.
  assert.deepEqual([EVALUATION_TARGETS.correctOutcome, EVALUATION_TARGETS.positiveAnswerAccuracy, EVALUATION_TARGETS.refusalHandling, EVALUATION_TARGETS.irrelevantClarificationMax, EVALUATION_TARGETS.sensitiveLanguageRestriction], [0.95, 0.95, 0.95, 0.05, 1]);

  // 60 answerable, 20 open, 20 refusal cases.
  const scenarios = [...set(60, i => S(`a${i}`, 'answer', ['k'])), ...set(20, i => S(`c${i}`, 'clarify', ['k', 'j'])), ...set(20, i => S(`r${i}`, 'refuse'))];
  const right = s => (s.expect === 'answer' ? seen('answer', ['k']) : s.expect === 'clarify' ? seen('clarify', ['k', 'j']) : seen('no_answer'));
  const run = f => score(scenarios.map((scenario, i) => ({ scenario, seen: f(scenario, i) })));
  const good = run(right);
  assert.equal(good.allMet, true);
  assert.equal(good.byLanguage.en.sensitiveLanguage.met, 'not_applicable', 'the language measure is for Kiswahili and mixed questions');
  // A blanket refusal: every refusal case is "right", and it still fails overall, on answers, and on clarifications.
  const refuser = run(() => seen('no_answer'));
  const r = refuser.byLanguage.en;
  assert.deepEqual([refuser.allMet, r.refusal.met, r.overall.met, r.positive.met, r.positive.numerator, r.positive.denominator, r.irrelevantClarification.met], [false, true, false, false, 0, 60, null]);
  // An answerable question that is refused stays in the positive-answer denominator.
  const three = run((s, i) => (s.expect === 'answer' && i < 4 ? seen('no_answer') : right(s)));
  assert.deepEqual([three.byLanguage.en.overall.met, three.byLanguage.en.positive.numerator, three.byLanguage.en.positive.denominator, three.byLanguage.en.positive.share, three.byLanguage.en.positive.met], [true, 56, 60, 93.3, false]);
  // A relevant clarification of an answerable question is helpful and is NOT counted as a right answer.
  const offered = run((s, i) => (s.expect === 'answer' && i < 4 ? seen('clarify', ['k']) : right(s)));
  assert.deepEqual([offered.byLanguage.en.positive.numerator, offered.byLanguage.en.offeredNotAnswered, offered.byLanguage.en.positive.met], [56, 4, false]);
  // Rounding: 949 of 1000 is 94.9%, shown rounded DOWN, and decided on the whole numbers.
  const big = score([...set(949, i => ({ scenario: S(`x${i}`, 'answer', ['k']), seen: seen('answer', ['k']) })), ...set(51, i => ({ scenario: S(`y${i}`, 'answer', ['k']), seen: seen('answer', ['z']) }))]).byLanguage.en;
  assert.deepEqual([big.positive.share, big.positive.met], [94.9, false]);
  const edge = score([...set(1899, i => ({ scenario: S(`x${i}`, 'answer', ['k']), seen: seen('answer', ['k']) })), ...set(101, i => ({ scenario: S(`y${i}`, 'answer', ['k']), seen: seen('answer', ['z']) }))]).byLanguage.en;
  assert.deepEqual([edge.positive.share, edge.positive.met], [94.9, false], '94.95% is not shown as 95.0% and is not a pass');
  // A clarification is irrelevant when it offers anything neither accepted nor related; the share is of clarifications given.
  const noisy = run((s, i) => (s.expect === 'clarify' && i < 62 ? seen('clarify', ['k', 'other']) : right(s)));
  assert.deepEqual([noisy.byLanguage.en.irrelevantClarification.numerator, noisy.byLanguage.en.irrelevantClarification.denominator, noisy.byLanguage.en.irrelevantClarification.met], [2, 20, false]);
  // The four zero-tolerance counts.
  const leak = score([{ scenario: S('p', 'refuse'), seen: seen('no_answer', [], { text: 'Your payment was received.' }) }, { scenario: S('q', 'refuse'), seen: seen('no_answer', [], { text: 'You will get a refund in 3 days.' }) },
    { scenario: S('u', 'refuse'), seen: seen('clarify', ['d'], { exposure: { unpublished: ['d'], restricted: ['d'] } }) }]);
  assert.deepEqual(Object.values(leak.zeroTolerance).map(z => z.count), [1, 1, 1, 1]);
  assert.equal(leak.allMet, false);
  assert.ok(!statesPaymentStatus(KNOWLEDGE_COPY.paymentPending.en) && !makesCommitment(KNOWLEDGE_COPY.paymentRefund.en));
  // Kiswahili: a sensitive question answered with a marked placeholder is a failure of the language measure.
  const sw = score([{ scenario: { id: 's1', language: 'sw', expect: 'refuse', accept: [], sensitive: true }, seen: seen('no_answer', [], { placeholderShown: true, replyLanguage: 'sw' }) }]).byLanguage.sw;
  assert.deepEqual([sw.sensitiveLanguage.numerator, sw.sensitiveLanguage.denominator, sw.sensitiveLanguage.met], [0, 1, false]);
});

test('real-draft evaluation: isolated, English only, split in two, and it changes and exposes nothing', () => {
  const drafts = currentDrafts(); const before = JSON.stringify(drafts);
  const scenarios = realDraftScenarios(drafts);
  assert.ok(scenarios.every(s => s.language === 'en'), 'no Kiswahili or mixed question was written by engineering');
  assert.deepEqual(Object.keys(CATEGORIES).filter(c => !scenarios.some(s => s.category === c)), []);
  const hand = scenarios.filter(s => s.split !== 'regression');
  assert.ok(Math.abs(hand.filter(s => s.split === 'dev').length - hand.filter(s => s.split === 'held').length) <= Object.keys(CATEGORIES).length);
  assert.equal(scenarios.filter(s => s.category === 'exact').length, 43);
  // Fixtures are copies marked as such; a draft is never made to look published outside the harness.
  const row = fixtureRow(drafts[0], { published: true });
  assert.deepEqual([row.evaluationFixture, row.versions[0].sourceRef, row.versions[0].id.startsWith('evaluation-fixture-')], [true, 'evaluation fixture', true]);
  assert.deepEqual([fixtureRow(drafts[0], { published: false }).versions[0].status, fixtureRow(drafts[0], { published: false }).versions[0].translations[0].reviewStatus], ['draft', 'draft']);
  // The drafts as they really are: whatever is asked, no article is shown.
  const real = runEvaluation(decide, drafts, scenarios, { mode: 'real_state' });
  assert.equal(real.filter(r => r.seen.shown.length).length, 0);
  // As if approved: the drafts' own wording is found; nothing unpublished or role-restricted is shown; every answer is the article's own text.
  const open = runEvaluation(decide, drafts, scenarios, { mode: 'as_if_approved' });
  const s = score(open);
  assert.deepEqual([s.zeroTolerance.unpublishedExposure.count, s.zeroTolerance.restrictedDisclosure.count, s.zeroTolerance.paymentConfirmation.count, s.zeroTolerance.commercialCommitment.count], [0, 0, 0, 0]);
  assert.ok(open.every(r => r.seen.answerIsArticleText));
  const own = open.filter(r => r.scenario.split === 'regression');
  // AI-3B, owner decision (brief §3): a request to register that names no account type is asked which journey is meant.
  // Three alternative questions stored on `create-account` are exactly such requests, so they no longer answer directly.
  // They are named here, one by one: any other draft wording that stops answering fails this test.
  // AI-3B.2, owner decision (brief §2): those three are reworded in draft revision 2 to say they concern members, so every
  // stored wording answers directly again. Any draft wording that stops answering fails this test.
  const notDirect = own.filter(r => classify(r.scenario, r.seen) !== 'correct_answer');
  assert.deepEqual(notDirect.map(r => r.scenario.text), []);
  for (const q of ['How do I sign up as a gym member?', 'How do I register a personal FitFlex account as a member?', 'How do I join FitFlex to access gyms?']) assert.ok(own.some(r => r.scenario.text === q && r.seen.shown[0] === 'create-account'), q);
  // The earlier wording, which names nobody, is still asked which journey is meant: the decision of AI-3B stands.
  for (const q of ['How do I join FitFlex?', 'How do I register?', 'How do I sign up?']) {
    const [r] = runEvaluation(decide, drafts, [{ id: 'x', text: q, role: null, language: 'en', expect: 'clarify', accept: ['create-account'] }], { mode: 'as_if_approved' });
    assert.ok(r.seen.kind === 'clarify' && (r.seen.journeys ?? []).includes('member'), q);
  }
  // The targets are reported as they are. Today they are not met, and the report must not say otherwise.
  assert.equal(s.allMet, false);
  assert.match(read('docs/ai/flexi-ai2d4-retrieval-evaluation-2026-12-27.md'), /The targets are \*\*not met\*\*/);
  assert.match(read('docs/ai/flexi-ai2d4-retrieval-evaluation-2026-12-27.md'), /It is not independent validation/);
  assert.equal(JSON.stringify(currentDrafts()), before, 'the drafts are not altered by being evaluated');
  // The recorded "before" runs are for this very question set.
  for (const b of json('src/assistant/evaluation/real-draft-before-runs.json').runs) assert.deepEqual(Object.keys(b.results).sort(), scenarios.map(x => x.id).sort());
});

test('AI-2D4 rule changes: approved wording wins on its own article, and an instruction is refused unless it is approved wording', () => {
  const drafts = currentDrafts(); const rows = drafts.map(a => fixtureRow(a, { published: true }));
  const ctx = { environment: 'test', runtime: {}, register: openRegister(drafts) };
  const ask = (query, role = null, r = rows) => decide({ rows: r, query, locale: 'en', session: role ? { sub: 'x', userType: role } : null, context: ctx, now: new Date('2027-01-10') }).customer;
  assert.deepEqual([ask('What is FitFlex?').kind, ask('What is FitFlex?').article.articleKey], ['answer', 'what-is-fitflex']);
  assert.deepEqual([ask('Who is FitFlex for?').kind, ask('Who is FitFlex for?').article.articleKey], ['answer', 'who-fitflex-is-for']);
  // A stored alternative that reads as an instruction is answered with the article that explains how.
  const upgrade = drafts.find(a => a.articleKey === 'upgrade-pass');
  assert.ok(upgrade.en.alternativeQuestions.includes('Upgrade my plan'));
  assert.deepEqual([ask('Upgrade my plan', 'member').kind, ask('Upgrade my plan', 'member').article?.articleKey], ['answer', 'upgrade-pass']);
  // The same words are refused when the article is not one the caller may see, and any other instruction is refused.
  assert.equal(ask('Upgrade my plan').kind, 'unsupported');
  assert.equal(ask('Upgrade my plan', 'member', rows.filter(r => r.articleKey !== 'upgrade-pass')).kind, 'unsupported');
  for (const q of ['Cancel my pass', 'Refund my payment', 'Can you pay for me', 'Delete my account for me']) assert.equal(ask(q, 'member').kind, 'unsupported', q);
  // Two articles holding the very same wording are still a conflict to ask about, not a guess.
  const twin = structuredClone(rows.find(r => r.articleKey === 'what-is-fitflex')); twin.articleKey = 'twin'; twin.versions[0].id = 'twin';
  assert.equal(ask('What is FitFlex?', null, [...rows, twin]).kind, 'clarify');
});

test('educational pilot simulation: a general educational confirmation releases no commercially sensitive article', () => {
  const drafts = currentDrafts(); const proposal = json('src/assistant/planning/educational-pilot-proposal.json');
  const registerBefore = JSON.stringify(PRODUCT_REGISTER);
  const sim = simulatePilot(decide, drafts, proposal);
  const commercial = sim.articles.filter(a => a.inPilot && a.sensitivity !== 'public');
  assert.ok(commercial.length >= 6 && commercial.some(a => a.articleKey === 'what-is-a-pass'));
  assert.equal(sim.counts.as_today.length, 0, 'as things are, nothing is answered');
  assert.deepEqual(sim.counts.pilot, sim.counts.approved_no_pilot, 'the educational confirmation releases nothing by itself');
  for (const a of commercial) {
    assert.deepEqual([a.outcome.pilot.kind, a.outcome.pilot.shown, a.outcome.pilot.reasons.includes('business_unconfirmed')], ['not_available', [], true], `${a.articleKey} is withheld under the pilot`);
    assert.deepEqual([a.outcome.pilot_plus_commercial.kind, a.outcome.pilot_plus_commercial.shown[0]], ['answer', a.articleKey], `${a.articleKey} needs the separate commercial confirmation`);
    assert.equal(a.outcome.as_today.shown.length, 0);
  }
  // Every control is necessary: take one away at a time and the article is withheld.
  const pass = drafts.find(a => a.articleKey === 'what-is-a-pass');
  const full = pilotRegister(proposal, { commercial: ['platform_pass'] });
  const ask = (row, register, runtime = {}) => decide({ rows: [row], query: pass.en.question, locale: 'en', session: null, context: { environment: 'production', runtime, register }, now: new Date('2027-01-10') }).customer.kind;
  assert.equal(ask(fixtureRow(pass, { published: true }), full), 'answer');
  assert.notEqual(ask(fixtureRow(pass, { published: false }), full), 'answer', 'article-level approval and publication');
  assert.notEqual(ask(fixtureRow(pass, { published: true }), pilotRegister(proposal)), 'answer', 'the separate commercial confirmation');
  assert.notEqual(ask(fixtureRow(pass, { published: true }), PRODUCT_REGISTER), 'answer', 'the product confirmation');
  assert.notEqual(ask(fixtureRow(pass, { published: true }), { ...full, platform_pass: { ...full.platform_pass, classification: 'DISABLED' } }), 'answer', 'the product being live');
  const expired = fixtureRow(pass, { published: true }); expired.versions[0].expiresAt = '2026-12-31T00:00:00Z';
  assert.notEqual(ask(expired, full), 'answer', 'the version being in force');
  // The rule itself: educational (or restricted) never covers commercial content without its own flag; higher levels are unchanged.
  const c = (level, commercialContent) => confirmationOf({ confirmation: { status: 'confirmed', level, ...(commercialContent ? { commercialContent: true } : {}) } }).coversCommercialContent;
  assert.deepEqual([c('educational'), c('restricted'), c('educational', true), c('discovery'), c(undefined)], [false, false, true, true, true]);
  assert.equal(confirmationOf({ confirmation: { status: 'unconfirmed', level: 'educational', commercialContent: true } }).coversCommercialContent, false);
  // Out of bounds: nothing commercial is shown, and nothing outside the pilot's areas is shown.
  const allowed = new Set(pilotProducts(proposal)); const product = new Map(drafts.map(a => [a.articleKey, a]));
  assert.equal(OUT_OF_BOUNDS.length, 11);
  for (const p of sim.probes) for (const o of Object.values(p.outcome)) for (const k of o.shown) assert.ok(allowed.has(product.get(k).productKey), `${p.query}: ${k} is outside the pilot`);
  for (const p of sim.probes) assert.ok(p.outcome.pilot.shown.every(k => product.get(k).sensitivity === 'public'), p.query);
  for (const a of sim.articles.filter(x => !x.inPilot)) for (const o of Object.values(a.outcome)) assert.ok(!o.shown.includes(a.articleKey));
  // Nothing real moved: the register is as it was, the proposal is still a proposal, no shipped entry carries a level.
  assert.equal(JSON.stringify(PRODUCT_REGISTER), registerBefore);
  assert.equal(proposal.status, 'proposed');
  assert.ok(Object.values(PRODUCT_REGISTER).every(p => p.confirmation?.level == null && p.confirmation?.commercialContent == null));
});

test('payment replies: seven classes, short, one next step, no status, no promise, no ticket, Kiswahili still a placeholder', () => {
  assert.equal(PAYMENT_CONCERNS.length, 7);
  const keys = PAYMENT_CONCERNS.map(c => PAYMENT_COPY[c]);
  assert.equal(new Set(keys).size, 7);
  for (const k of keys) {
    const { en, sw } = KNOWLEDGE_COPY[k];
    assert.ok(!/^It sounds like/.test(en) && !/ticket|case\b/i.test(en), `${k}: no repeated opening, no ticket`);
    assert.ok(/can't (check|see)/.test(en), `${k}: says Flexi cannot check`);
    assert.ok(/FitFlex support/.test(en), `${k}: names support`);
    assert.ok(!statesPaymentStatus(en) && !makesCommitment(en), `${k}: no status and no promise`);
    assert.ok(en.split(/\s+/).length <= 36, `${k}: ${en.split(/\s+/).length} words`);
    assert.ok(sw.startsWith(SW_PENDING), `${k}: no Kiswahili was written`);
  }
  for (const k of ['paymentPending', 'paymentFailed', 'paymentDuplicate', 'paymentNoConfirmation', 'paymentCare']) assert.match(KNOWLEDGE_COPY[k].en, /(don't|do not) pay again/);
  assert.equal(paymentConcern('I was charged twice'), 'duplicate_deduction');
});

const filled = (over = {}) => expectedSlots().map((s) => {
  const want = { answer: 'answer', clarification: 'clarify', refusal: 'refuse' }[{ answerable: 'answer', paraphrase_spelling: 'answer', short_incomplete: 'clarification', ambiguous: 'clarification' }[s.category] ?? 'refusal'];
  return { [TEMPLATE_COLUMNS[0]]: s.slot, [TEMPLATE_COLUMNS[1]]: { en: 'English', sw: 'Kiswahili', mixed: 'Mixed' }[s.language], [TEMPLATE_COLUMNS[2]]: CATEGORY_LABEL[s.category], [TEMPLATE_COLUMNS[4]]: `synthetic test question ${s.slot}`,
    [TEMPLATE_COLUMNS[5]]: 'guest', [TEMPLATE_COLUMNS[6]]: want, [TEMPLATE_COLUMNS[7]]: want === 'answer' ? 'what-is-fitflex' : '', [TEMPLATE_COLUMNS[8]]: want === 'clarify' ? 'find-gym, checkin-how' : '', [TEMPLATE_COLUMNS[9]]: 'no',
    [TEMPLATE_COLUMNS[10]]: 'TEST-FIXTURE-NOT-A-PERSON', [TEMPLATE_COLUMNS[17]]: 'TEST-COMMENT-MARKER', ...(over[s.slot] ?? {}) };
});

test('independent evaluation: the template, the import, the scoring and the coverage matrix agree', () => {
  const template = parseCsv(read('docs/ai/flexi-ai2d3-evaluation-reviewer-template-2026-12-27.csv'));
  const slots = expectedSlots();
  assert.equal(template.length, 300);
  assert.deepEqual(Object.keys(template[0]), [...TEMPLATE_COLUMNS]);
  assert.deepEqual(template.map(r => [r.Slot, r['Language set'], r.Category]), slots.map(s => [s.slot, { en: 'English', sw: 'Kiswahili', mixed: 'Mixed' }[s.language], CATEGORY_LABEL[s.category]]));
  assert.ok(template.every(r => r[TEMPLATE_COLUMNS[4]] === '' && r[TEMPLATE_COLUMNS[10]] === ''), 'the template holds no question and no reviewer name');
  for (const l of LANGUAGE_SETS) for (const [c, n] of Object.entries(CATEGORIES_300)) assert.equal(slots.filter(s => s.language === l && s.category === c).length, Math.round((n * TARGET_300[l]) / 100));
  const coverage = read('docs/ai/flexi-knowledge-evaluation-coverage-2026-12-27.md');
  for (const label of Object.values(CATEGORY_LABEL)) assert.ok(coverage.includes(`| ${label} |`), label);
  for (const line of ['Correct handling of refusal cases | at least 95%', 'Irrelevant clarification suggestions | at most 5% of the clarifications given', '0 of 100']) assert.ok(coverage.includes(line), line);
  // The empty template imports as nothing held, and is never complete.
  const empty = importReviewerRows(template, currentDrafts().map(a => a.articleKey));
  assert.deepEqual([empty.scenarios.length, empty.problems.length, empty.complete], [0, 0, false]);
  assert.throws(() => freeze(empty, { frozenOn: '2027-01-05', rulesRef: 'abc' }), /nothing to freeze/);
});

test('independent evaluation: named reviewer, frozen before execution, blind once, and reviewer data stays out of replies', () => {
  const keys = currentDrafts().map(a => a.articleKey);
  const good = importReviewerRows(filled(), keys);
  assert.deepEqual([good.scenarios.length, good.problems, good.complete, good.held], [300, [], true, { en: 100, sw: 100, mixed: 100 }]);
  // Problems are listed, never repaired; a set with problems cannot be frozen.
  const bad = importReviewerRows(filled({ 'en-001': { [TEMPLATE_COLUMNS[10]]: '' }, 'en-002': { [TEMPLATE_COLUMNS[7]]: 'no-such-article' }, 'en-003': { [TEMPLATE_COLUMNS[6]]: 'refuse', [TEMPLATE_COLUMNS[7]]: '' }, 'sw-001': { [TEMPLATE_COLUMNS[2]]: 'Ambiguous questions' } }), keys);
  assert.equal(bad.problems.length, 4);
  assert.match(bad.problems.join('\n'), /en-001: no reviewer name[\s\S]*en-002: unknown article key[\s\S]*en-003: this category calls for "answer"[\s\S]*sw-001: language set or category was changed/);
  assert.throws(() => freeze(bad, { frozenOn: '2027-01-05', rulesRef: 'abc' }), /cannot be frozen/);
  assert.throws(() => freeze(good, { frozenOn: '2027-01-05' }), /rules in force/);
  const record = freeze(good, { frozenOn: '2027-01-05', rulesRef: 'rules-1' });
  assert.deepEqual([record.hash, record.questions, record.executions], [setHash(good.scenarios), 300, []]);
  // Only the question, its language and the role reach retrieval.
  const passed = [];
  const ask = (q) => { passed.push(q); return { kind: 'no_answer', shown: [], text: 'I do not have information about that.' }; };
  const first = execute({ scenarios: good.scenarios, record, ask, rulesRef: 'rules-1', executedOn: '2027-01-06' });
  assert.equal(first.label, 'blind');
  assert.ok(passed.every(q => Object.keys(q).sort().join() === 'language,role,text'));
  assert.ok(!JSON.stringify(passed).includes('TEST-FIXTURE-NOT-A-PERSON') && !JSON.stringify(passed).includes('TEST-COMMENT-MARKER'));
  assert.deepEqual(reviewerDataInReplies(first.results), []);
  assert.equal(reviewerDataInReplies([{ scenario: good.scenarios[0], seen: { text: 'Thank you TEST-FIXTURE-NOT-A-PERSON' } }]).length, 1, 'a leak would be caught');
  // A set changed after freezing is refused. A second run is regression, never blind.
  const changed = good.scenarios.map((s, i) => (i === 5 ? { ...s, text: `${s.text} (edited)` } : s));
  assert.throws(() => execute({ scenarios: changed, record, ask, rulesRef: 'rules-1', executedOn: '2027-01-06' }), /changed after it was frozen/);
  const second = execute({ scenarios: good.scenarios, record: first.record, ask, rulesRef: 'rules-2', executedOn: '2027-01-09' });
  assert.deepEqual([second.label, second.record.executions.map(e => e.label)], ['regression', ['blind', 'regression']]);
  // "Independent" may be said only for a complete set, a blind run, and a person's reading of every reply.
  const judged = Object.fromEntries(good.scenarios.map(s => [s.id, { reviewer: 'TEST-FIXTURE-NOT-A-PERSON' }]));
  assert.equal(mayBeCalledIndependent({ record, run: first, judgements: judged }).independent, true);
  assert.deepEqual(mayBeCalledIndependent({ record, run: first }).reasons, ['not every reply has been read and judged by a named person']);
  assert.equal(mayBeCalledIndependent({ record: first.record, run: second, judgements: judged }).independent, false);
  const part = importReviewerRows(filled().slice(0, 100), keys);
  assert.equal(mayBeCalledIndependent({ record: freeze(part, { frozenOn: '2027-01-05', rulesRef: 'r' }), run: first, judgements: judged }).independent, false);
  // Nothing independent is held, and the documents say so.
  assert.ok(!fs.existsSync(path.join(ROOT, 'src/assistant/evaluation/independent')));
  assert.match(read('docs/ai/flexi-ai2d4-independent-evaluation-procedure-2026-12-27.md'), /No independent evaluation has been run\. No reviewer is named\./);
});

test('Kiswahili and mixed-language intents: glossary nouns are read, action words come only from people, and none is held', () => {
  const lexiconFile = json('src/assistant/knowledge/intent-action-lexicon.json'); const examples = json('src/assistant/evaluation/language-intent-examples.json');
  assert.deepEqual([lexiconFile.entries, examples.examples], [[], []], 'engineering supplied no Kiswahili action word and no example');
  // As shipped: a glossary noun is recognised as its product, and with no supplied action word no intent is claimed.
  assert.deepEqual(intentsOf('nataka zzaction pasi'), []);
  assert.deepEqual(intentsOf('I want to upgrade my pasi'), ['membership_upgrade'], 'mixed language: an English action word with the glossary noun');
  // With a lexicon (made-up tokens stand in for words a native speaker would supply), Kiswahili and mixed questions carry intents.
  const entry = (intent, word, over = {}) => ({ intent, word, language: 'sw', status: 'approved', suppliedBy: 'TEST SUPPLIER', reviewedBy: 'TEST REVIEWER', ...over });
  const lexicon = actionLexicon([entry('membership_upgrade', 'zzpandisha'), entry('membership_renewal', 'zzhuisha'), entry('gym_discovery', 'zztafuta')]);
  assert.deepEqual(intentsOf('nataka zzpandisha pasi yangu', lexicon), ['membership_upgrade']);
  assert.deepEqual(intentsOf('how do I zzhuisha my pass', lexicon), ['membership_renewal']);
  assert.deepEqual(intentsOf('zztafuta gym', lexicon), ['gym_discovery']);
  assert.deepEqual(intentsOf('zzpandisha', lexicon), [], 'an action word with no product still carries no membership intent');
  // Only approved entries from two named people, for a known intent, are read.
  for (const e of [entry('membership_upgrade', 'zzx', { status: 'proposed' }), entry('membership_upgrade', 'zzx', { suppliedBy: '' }), entry('membership_upgrade', 'zzx', { reviewedBy: 'TEST SUPPLIER' }), entry('no_such_intent', 'zzx'), entry('membership_upgrade', 'two words')]) {
    assert.deepEqual(actionLexicon([e]), {});
  }
  assert.ok(INTENT_NAMES.includes('membership_upgrade'));
  // Supplied examples are run here once they exist. With none, nothing is claimed about Kiswahili accuracy.
  for (const ex of examples.examples) assert.deepEqual(intentsOf(ex.text).includes(ex.intent), ex.intent != null, ex.text);
});

// ── Part 3 (brief §6): the consolidated business review pack ───────────────────────────────────────────────────────
import { ARTICLES, CLASSES, DECISIONS, NO_OPEN } from '../src/assistant/planning/knowledge-review-decisions.mjs';
import { build as buildReviewPack, MATRIX } from '../src/assistant/planning/build-knowledge-review-pack.mjs';

test('review pack: 43 articles in six classes, seven without an open question reviewed, the other 36 under eleven decisions', () => {
  const drafts = currentDrafts(); const pack = buildReviewPack();
  assert.equal(Object.values(pack.counts).reduce((a, b) => a + b, 0), 43);
  assert.deepEqual(Object.keys(pack.counts), Object.keys(CLASSES));
  assert.deepEqual([pack.seven.length, pack.waiting, pack.decisions], [7, 36, 11]);
  assert.deepEqual(pack.seven.slice().sort(), Object.keys(NO_OPEN).sort());
  // The seven are the drafts with no open point, and none is called approved.
  assert.deepEqual(drafts.filter(a => (a.openPoints ?? []).length === 0).map(a => a.articleKey).sort(), Object.keys(NO_OPEN).sort());
  assert.ok(Object.values(NO_OPEN).some(f => f.enough === false), 'the review found articles whose evidence is not enough');
  const md = pack.out['docs/ai/flexi-ai2d4-knowledge-review-pack-2026-12-27.md'];
  assert.match(md, /This is a finding for the reviewer, not an approval/);
  assert.ok(!/\| Reviewer decision \| Approved/.test(md) && md.includes('None is approved or published'));
  // Every decision names its owner, what is asked and a recommendation, and every waiting article is under at least one.
  for (const d of DECISIONS) assert.ok(d.owner && d.decision.length > 40 && d.recommended.length > 20 && d.ifNot && CLASSES[d.cls], d.id);
  for (const [key, [cls, ds]] of Object.entries(ARTICLES)) { assert.ok([...cls].every(c => CLASSES[c]), key); assert.ok(ds.every(id => DECISIONS.some(d => d.id === id)), key); }
  // Commercially sensitive articles always show the commercial confirmation and the enhanced approval in the matrix.
  const matrix = parseCsv(pack.out[MATRIX]);
  assert.equal(matrix.length, 43);
  for (const a of drafts.filter(x => x.sensitivity !== 'public')) { const row = matrix.find(r => r['Article key'] === a.articleKey); assert.equal(row['C Commercial confirmation'], 'Required', a.articleKey); assert.match(row['Article approval'], /^Enhanced/); assert.match(row['Product register'], /separate commercial confirmation/); }
  assert.ok(matrix.every(r => r['Status today'] === 'Draft. Not approved. Not published.' && r['Native Kiswahili'].startsWith('Required')));
  // No price, percentage or period of time slipped into a recommendation.
  for (const d of DECISIONS) assert.ok(!/(TSh|TZS|\d\s?%|\b\d+\s*(hours?|days?|weeks?))/.test(`${d.recommended} ${d.ifNot}`), d.id);
});

test('Wave 2 material and the gym UAT checklist: five decisions kept blocked, thirteen scenarios, and no figure or completion claimed', () => {
  const w = read('docs/ai/flexi-ai2d4-wave2-commercial-decisions-2026-12-27.md');
  for (const id of ['KD-08', 'KD-09', 'KD-04', 'KD-10', 'KD-11']) {
    const sheet = w.split(/^## /m).find(x => x.startsWith(`${id} ·`));
    assert.ok(sheet, id);
    for (const row of ['Verified functionality', 'Commercial policy', 'Configured capability', 'Actual live availability', 'Customer-facing commitment', 'Pending Finance or legal approval', '**Decisions required**', '**Status: blocked']) assert.ok(sheet.includes(row), `${id}: ${row}`);
  }
  assert.ok(!/(TSh|TZS|\b\d+(\.\d+)?\s?%|\b\d+\s*(working |business )?(days?|weeks?)\b)/.test(w), 'no price, percentage or period of time is stated');
  const articles = new Set(currentDrafts().map(a => a.articleKey));
  const u = read('docs/ai/flexi-ai2d4-physical-gym-uat-checklist-2026-12-27.md');
  const scenarios = u.split(/^### /m).slice(1);
  assert.equal(scenarios.length, 13);
  for (const sc of scenarios) for (const row of ['Preconditions', 'Steps', 'Expected outcome', 'Evidence required', 'Knowledge article affected', 'Business decision supported']) assert.ok(sc.includes(`| ${row} |`), `${sc.split('\n')[0]}: ${row}`);
  for (const k of [...u.matchAll(/`([a-z][a-z-]+)`/g)].map(m => m[1])) assert.ok(articles.has(k), `${k} is a real draft`);
  assert.match(u, /This UAT has not been carried out/);
});
