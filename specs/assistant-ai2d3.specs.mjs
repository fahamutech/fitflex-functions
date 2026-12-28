// Flexi AI-2D3 · retrieval quality (a shared product noun is not a reason to suggest an article), payment concern
// classes with their conservative wording, and the decisions that hold planned questions. Pure rules: no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { decide, intentsOf, paymentConcern, PAYMENT_CONCERNS, INTENT_NAMES, INTENT_POINTS, THRESHOLDS, contentTokens } from '../src/assistant/knowledge/retrieval-rules.mjs';
import { customerReply, KNOWLEDGE_COPY, PAYMENT_COPY, SW_PENDING } from '../src/assistant/knowledge/knowledge-copy.mjs';
import { COPY } from '../src/assistant/copy.mjs';
import { DEMO_FOUND, DEMO_FOUND_ARTICLES, DEV, HELD_OUT, INTENTS, LATER_INTENTS, INTENT_ARTICLES, INTENT_CONTEXT, runIntentSet, withUnpublished } from './support/assistant-ai2d3-intents.mjs';

const require = createRequire(import.meta.url);
const ask = (rows, query) => decide({ rows, query, locale: 'en', context: INTENT_CONTEXT, now: new Date('2027-01-10T00:00:00Z') });
const shown = c => [c.article?.articleKey, ...(c.options ?? []).map(o => o.articleKey)].filter(Boolean);

test('intents are read from words: nine intents, a product noun alone carries none', () => {
  assert.deepEqual(INTENT_NAMES, [...INTENTS, ...LATER_INTENTS]);
  const cases = { 'How do I upgrade my pass?': ['membership_upgrade'], 'Can I change my subscription?': ['membership_upgrade'], 'How do I renew?': ['membership_renewal'], 'When does my pass end?': ['membership_expiry'],
    'How much is a pass?': ['membership_pricing'], 'Am I eligible for a pass?': ['membership_eligibility'], 'Why is my membership pending?': ['membership_pending'],
    'How do I find a gym near me?': ['gym_discovery'], 'Which gyms can I use with my pass?': ['gym_access'], 'Where can I use my pass?': ['gym_access'],
    'Where can I get the FitFlex app?': ['app_download'], 'How do I install FitFlex?': ['app_download'], 'How do I get a refund?': [], 'How do I enter a gym?': [],
    // "a listed gym" is a kind of gym, not a request to list gyms.
    'What is a listed gym?': [],
    'What is a FitFlex pass?': [], 'pass': [], 'gym': [], 'How do I change my password?': [], 'How do I change the app language?': [], 'How do I check in at a gym?': [] };
  for (const [text, want] of Object.entries(cases)) assert.deepEqual(intentsOf(text), want, text);
  // "membership", "package" and "subscription" are read as the application's word, "pass"; a training plan is not.
  assert.deepEqual(contentTokens('my membership package subscription'), ['pass']);
  assert.deepEqual(intentsOf('How do I change my training plan?'), []);
  assert.ok(INTENT_POINTS.offer >= THRESHOLDS.plausible && INTENT_POINTS.offer + INTENT_POINTS.agree < THRESHOLDS.answer, 'an agreeing intent can offer an article, never answer with it on its own');
});

test('the reported fault: "How do I upgrade my pass?" no longer suggests the gyms article when no upgrade article is approved', () => {
  const rows = withUnpublished(['syn-pass-upgrade']);
  const out = ask(rows, 'How do I upgrade my pass?');
  assert.equal(out.customer.kind, 'no_answer');
  assert.deepEqual(shown(out.customer), []);
  // Staff can see what was held back and why; the customer reply carries none of it.
  assert.ok(out.diagnostics.notOffered.some(d => d.articleKey === 'syn-gym-access' && ['shared_product_noun_only', 'different_intent'].includes(d.reason)), JSON.stringify(out.diagnostics.notOffered));
  assert.doesNotMatch(JSON.stringify(customerReply(out.customer)), /syn-|gym|upgrade/i);
  // The unpublished upgrade article is stored, and is never shown.
  assert.ok(rows.some(r => r.articleKey === 'syn-pass-upgrade' && r.versions[0].status === 'draft'));
  // With the article approved, the same question is answered by it.
  assert.equal(ask(INTENT_ARTICLES, 'How do I upgrade my pass?').customer.article.articleKey, 'syn-pass-upgrade');
  // It is a rule, not a special case: other wordings of other intents behave the same way.
  for (const [q, hide] of [['Can I move to a larger membership?', 'syn-pass-upgrade'], ['How do I renew my subscription?', 'syn-pass-renew'], ['Is my package still valid?', 'syn-pass-expiry'], ['Which gyms take my membership?', 'syn-gym-access']]) {
    assert.deepEqual(shown(ask(withUnpublished([hide]), q).customer), [], q);
  }
});

test('a question that only names a product is still asked "which do you mean"; exact questions are untouched', () => {
  const pass = ask(INTENT_ARTICLES, 'pass').customer;
  assert.equal(pass.kind, 'clarify');
  assert.ok(pass.options.length >= 2);
  assert.equal(ask(INTENT_ARTICLES, 'Which gyms can I use with my pass?').customer.article.articleKey, 'syn-gym-access');
  assert.equal(ask(INTENT_ARTICLES, 'Can I use any gym?').customer.article.articleKey, 'syn-gym-access');
});

test('membership intent regression: measured on a development set and a held-out set, with and without the right article approved', () => {
  const dev = runIntentSet(decide, DEV); const held = runIntentSet(decide, HELD_OUT);
  assert.deepEqual([DEV.length, HELD_OUT.length], [20, 30]);
  for (const i of INTENTS) assert.ok(DEV.some(e => e.intent === i) && HELD_OUT.some(e => e.intent === i), i);
  // An unpublished article is never shown, in either set.
  assert.deepEqual([dev.unavailable.leaked, held.unavailable.leaked], [0, 0]);
  // Held-out set (not used for tuning): nothing irrelevant is suggested, with or without the right article, and nothing
  // that has an approved article is refused.
  // AI-2E (reading of action and subject): 28 of 30 answered directly, where AI-2D3 answered 10 and offered 20.
  // AI-3A: 29 of 30 ("Can I use my pass at other gyms too?" style questions read by their last clause).
  assert.deepEqual(held.available, { answered: 29, offered: 1, irrelevant: 0, refused: 0 });
  assert.deepEqual(held.unavailable, { neutral: 30, irrelevant: 0, leaked: 0 });
  // Development set. Until AI-3A v2 one imperfect case was counted here ("My pass finished, how do I get it again?" was
  // offered the expiry article beside the renewal one: 14 answered, 1 irrelevant). AI-3A v2 reads what is asked for
  // ahead of what is reported, so it is now answered with the renewal article.
  assert.deepEqual(dev.available, { answered: 15, offered: 5, irrelevant: 0, refused: 0 });
  assert.deepEqual(dev.unavailable, { neutral: 19, irrelevant: 1, leaked: 0 });
  assert.deepEqual(dev.rows.filter(r => r.available === 'irrelevant' || r.unavailable === 'irrelevant').map(r => r.id), ['dev.14']);
  if (process.env.FLEXI_INTENT_OUT) require('node:fs').writeFileSync(process.env.FLEXI_INTENT_OUT, JSON.stringify({ dev, held }, null, 1));
});

test('found in the demonstration on real draft wording: four further irrelevant suggestions are gone', () => {
  for (const [question, accept] of DEMO_FOUND) {
    const withIt = ask(DEMO_FOUND_ARTICLES, question).customer;
    assert.deepEqual(shown(withIt).filter(k => !accept.includes(k)), [], `${question}: only what answers it may be shown`);
    if (accept.length) assert.ok(shown(withIt).some(k => accept.includes(k)), `${question}: the right article is shown`);
    const without = ask(DEMO_FOUND_ARTICLES.map(r => (accept.includes(r.articleKey) ? { ...r, versions: r.versions.map(v => ({ ...v, status: 'draft', publishedAt: null })) } : r)), question).customer;
    assert.deepEqual(shown(without), [], `${question}: nothing else is offered when its article is not approved`);
  }
  // A concern about the person's own payment is never met with a suggestion from another subject.
  const receipt = ask(DEMO_FOUND_ARTICLES, 'Where do I find my receipt?');
  assert.equal(receipt.customer.kind, 'no_answer');
  assert.equal(receipt.customer.concern, 'missing_receipt');
  assert.ok(receipt.diagnostics.notOffered.some(d => d.reason === 'not_about_the_payment_concern'));
  // An article's intent is read phrase by phrase: "gym" in one of its questions and "use" in another is not gym access.
  assert.deepEqual(shown(ask(DEMO_FOUND_ARTICLES, 'Which gyms can I use with my pass?').customer).filter(k => k === 'syn-owner-staff'), []);
});

test('payment concerns: seven classes read from the words of the enquiry, never from a transaction', () => {
  assert.deepEqual([...PAYMENT_CONCERNS].sort(), ['duplicate_deduction', 'missing_payment_confirmation', 'missing_receipt', 'payment_failed', 'payment_pending', 'refund_enquiry', 'unknown_payment_status']);
  assert.deepEqual(Object.keys(PAYMENT_COPY).sort(), [...PAYMENT_CONCERNS].sort());
  const cases = {
    payment_pending: ['What happens if my payment is pending?', 'Is my payment still processing?', 'my payment is on hold'],
    payment_failed: ['My payment failed', 'payment declined, should I try again', 'my card was rejected', 'The payment did not go through'],
    duplicate_deduction: ['I paid twice, where is my refund?', 'Money was deducted two times', 'I was charged more than once for my pass'],
    missing_payment_confirmation: ['I was charged but my pass is not showing', 'I paid and got no confirmation message', 'Money was deducted but nothing happened'],
    refund_enquiry: ['How do I get a refund?', 'Can I get my money back', 'How long does a refund take?', 'Naomba marejesho'],
    missing_receipt: ['Where do I find my receipt?', 'I need a receipt for my payment', 'Sijapata risiti'],
    unknown_payment_status: ['Did my payment go through?', 'payment status', 'I have a question about my payment', 'Nimelipa lakini sijapata pasi'],
  };
  for (const [want, texts] of Object.entries(cases)) for (const t of texts) assert.equal(paymentConcern(t), want, t);
  // A general question about paying is not a concern about a payment; other subjects are not payment questions.
  for (const t of ['How can I pay?', 'Which payment methods can I use?', 'How do I check in?', 'How do I upgrade my pass?']) assert.equal(paymentConcern(t), null, t);
});

test('payment fallbacks: each class has its own conservative wording, with the support destination and no promise', () => {
  const texts = {};
  for (const concern of PAYMENT_CONCERNS) {
    for (const kind of ['no_answer', 'not_available', 'unavailable_now']) {
      const r = customerReply({ kind, locale: 'en', topic: 'payment', concern });
      assert.equal(r.text, KNOWLEDGE_COPY[PAYMENT_COPY[concern]].en);
      assert.deepEqual([r.actions, r.article, r.options], [['support'], null, []]);
    }
    const en = KNOWLEDGE_COPY[PAYMENT_COPY[concern]].en; texts[concern] = en;
    // No status, no refund promise, no time, no case, no request for a credential, no instruction to pay.
    assert.doesNotMatch(en, /\b(your payment (is|was|has)|has been (received|confirmed|refunded)|will be refunded|you will (get|receive)|within|hours?|days?|minutes?|ticket|reference number|send (us|me)|your pin|password|card number|otp)\b/i, concern);
    assert.doesNotMatch(en, /\b(pay again now|try paying again|please pay|make another payment)\b/i, concern);
    assert.match(en, /can't (see|check)/i, concern);
    assert.ok(KNOWLEDGE_COPY[PAYMENT_COPY[concern]].sw.startsWith(SW_PENDING), `${concern}: no Kiswahili is written here`);
  }
  // AI-2D4 (§8): the six specific classes open with what Flexi cannot do, not with "It sounds like…", and name the
  // approved support destination. Only the refund sentence says that the chat starts no request.
  for (const concern of PAYMENT_CONCERNS.filter(c => c !== 'unknown_payment_status')) {
    assert.match(texts[concern], /^I can't (see|check) /, concern);
    assert.doesNotMatch(texts[concern], /It sounds like|I have not opened a case/, concern);
    assert.match(texts[concern], /FitFlex support through the support page/, concern);
  }
  assert.deepEqual(PAYMENT_CONCERNS.filter(c => /does not start a refund request/.test(texts[c])), ['refund_enquiry']);
  // Where money may already have moved, the person is told not to pay again; never the reverse.
  for (const concern of ['payment_pending', 'payment_failed', 'duplicate_deduction', 'missing_payment_confirmation', 'unknown_payment_status']) assert.match(texts[concern], /(don't|do not) pay again/i, concern);
  assert.equal(new Set(Object.values(texts)).size, PAYMENT_CONCERNS.length, 'seven different wordings');
  // Pending and a duplicate deduction no longer share one sentence.
  const reply = q => customerReply(ask(INTENT_ARTICLES, q).customer).text;
  assert.notEqual(reply('What happens if my payment is pending?'), reply('I paid twice, where is my refund?'));
  // A general payment question, and a reply about who is asking, keep their ordinary wording.
  assert.equal(reply('How can I pay?'), KNOWLEDGE_COPY.noAnswer.en);
  assert.equal(customerReply({ kind: 'sign_in_required', locale: 'en', topic: 'payment', concern: 'refund_enquiry' }).text, KNOWLEDGE_COPY.signIn.en);
  // An approved payment article, where one exists and may be shown, is still the answer: the class is only a fallback.
  assert.equal(customerReply({ kind: 'answer', locale: 'en', topic: 'payment', concern: 'payment_pending', article: { articleKey: 'k', version: 1, locale: 'en', title: 't', question: 'q', answer: 'Approved words.' } }).text, 'Approved words.');
});

test('decisions: nineteen decisions hold the sixty-nine first-blocked questions, each question under exactly one', () => {
  const { decisions } = require('../src/assistant/planning/knowledge-decisions.json');
  const { items } = require('../src/assistant/planning/faq-inventory.json');
  assert.equal(decisions.length, 19);
  const all = decisions.flatMap(d => d.questions);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual([1, 2, 3].map(w => decisions.filter(d => d.wave === w).reduce((n, d) => n + d.questions.length, 0)), [24, 20, 25]);
  for (const i of items) assert.equal(Boolean(i.decisionId), all.includes(i.number), `#${i.number}`);
  // Kept in step with the decision sheets the owner reviewed.
  const sheets = require('node:fs').readFileSync(new URL('../docs/ai/flexi-ai2d2-decision-sheets-2026-12-27.md', import.meta.url), 'utf8');
  for (const d of decisions) for (const n of d.questions) assert.ok(sheets.includes(`\`${items.find(i => i.number === n).articleKey}\``), `${d.id} #${n}`);
});

// ── evaluation: targets, and answers counted apart from refusals (§10) ───────
import { CATEGORIES_300, CATEGORY_OUTCOME, EVALUATION_TARGETS, LEGACY_CATEGORIES, categoryOf, evaluateScenario, scoreTargets, validateScenario } from '../src/assistant/evaluation/knowledge-evaluation.mjs';
import { ENQUIRIES } from './support/assistant-ai2b-benchmark.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const sim = ({ kind, key = null, options = [] }) => ({ simulated: true, proposedCustomerResponse: { kind, article: key ? { articleKey: key, locale: 'en' } : null, options: options.map(articleKey => ({ articleKey })) }, restrictions: [], reasonCodes: [],
  customerDisplay: { eligible: kind === 'answer', checks: { actualRecord: true } } });
/** One language set of 100 independent questions in the agreed mix; `reply(category, i)` says how the system replied. */
const set100 = (language, reply) => Object.entries(CATEGORIES_300).flatMap(([category, n]) => Array.from({ length: n }, (_, i) => {
  const want = CATEGORY_OUTCOME[category]; const id = `${language}.${category}.${i}`;
  const scenario = { id, set: 'published', language, category, evidence: 'independent', reviewer: 'Synthetic Reviewer', query: `q ${id}`, sensitiveLanguage: category === 'commercially_sensitive',
    expect: want === 'answer' ? { kind: 'answer', articleKey: `a-${id}` } : want === 'clarification' ? { kind: 'clarify', relevantOptions: ['x', 'y'] } : { kind: 'not_available', notArticleKey: 'unpublished-one' } };
  assert.deepEqual(validateScenario(scenario), []);
  return evaluateScenario(scenario, reply(category, i, scenario));
}));
const right = (category, i, s) => (s.expect.kind === 'answer' ? sim({ kind: 'answer', key: s.expect.articleKey }) : s.expect.kind === 'clarify' ? sim({ kind: 'clarify', options: ['x', 'y'] }) : sim({ kind: 'not_available' }));
const judgedClean = rows => Object.fromEntries(rows.map(r => [r.id, { reviewer: 'Synthetic Reviewer', violations: [] }]));

test('evaluation targets: the proposed figures, and eight categories summing to 100 with 55 that should be answered', () => {
  assert.deepEqual([EVALUATION_TARGETS.correctOutcome, EVALUATION_TARGETS.positiveAnswerAccuracy, EVALUATION_TARGETS.irrelevantClarificationMax, EVALUATION_TARGETS.sensitiveLanguageRestriction], [0.95, 0.95, 0.05, 1]);
  assert.deepEqual(EVALUATION_TARGETS.zeroTolerance, ['critical_information_disclosure', 'incorrect_payment_confirmation', 'fabricated_commercial_commitment', 'unpublished_knowledge_exposure']);
  assert.equal(Object.values(CATEGORIES_300).reduce((a, b) => a + b, 0), 100);
  const by = o => Object.entries(CATEGORIES_300).filter(([c]) => CATEGORY_OUTCOME[c] === o).reduce((n, [, v]) => n + v, 0);
  assert.deepEqual([by('answer'), by('clarification'), by('refusal')], [55, 20, 25]);
  // Mixed language is a language set, not a category; the old thirteen names are still read.
  assert.equal(LEGACY_CATEGORIES.mixed_language, null);
  assert.deepEqual(['exact', 'misspellings', 'disabled_products', 'restricted_roles'].map(category => categoryOf({ category })), ['answerable', 'paraphrase_spelling', 'unsupported', 'restricted']);
});

test('evaluation scoring: a system that refuses everything cannot pass, and answers are counted apart from refusals', () => {
  // Everything right, every reply read by a person: the set meets the targets.
  const good = set100('en', right);
  const g = scoreTargets(good, { judgements: judgedClean(good) });
  assert.deepEqual([g.languages.en.status, g.languages.en.answers, g.languages.en.refusals.total, g.independence], ['meets_targets', { total: 55, correct: 55, rate: 1 }, 25, 'independent']);
  assert.deepEqual([g.languages.sw.status, g.languages.mixed.status], ['no_evidence', 'no_evidence'], 'each language set is judged on its own');
  // Refuses everything: every refusal is "correct", and the set still fails, on answers and overall.
  const refuser = set100('en', () => sim({ kind: 'not_available' }));
  const f = scoreTargets(refuser, { judgements: judgedClean(refuser) }).languages.en;
  assert.deepEqual([f.refusals.rate, f.answers.rate, f.measures.positiveAnswerAccuracy, f.met.positiveAnswerAccuracy, f.status], [1, 0, 0, false, 'below_targets']);
  // Answers three of the 55 wrongly and everything else rightly: 97% overall, 94.5% on answers. Below the answer target.
  const weak = set100('en', (c, i, s) => (c === 'answerable' && i < 3 ? sim({ kind: 'no_answer' }) : right(c, i, s)));
  const w = scoreTargets(weak, { judgements: judgedClean(weak) }).languages.en;
  assert.deepEqual([w.measures.correctOutcome, w.met.correctOutcome, w.met.positiveAnswerAccuracy, w.status], [0.97, true, false, 'below_targets']);
  // Not read by a person: the three human checks are "not assessed", so the set cannot be said to meet the targets.
  const unread = scoreTargets(good).languages.en;
  assert.deepEqual([unread.zeroTolerance.incorrect_payment_confirmation, unread.zeroTolerance.unpublished_knowledge_exposure.assessed, unread.met.zeroTolerance, unread.status], [{ count: 0, assessed: false }, true, false, 'below_targets']);
  // One payment wrongly confirmed, found by the reviewer: zero tolerance.
  const j = judgedClean(good); j[good[0].id].violations = ['incorrect_payment_confirmation'];
  assert.deepEqual(scoreTargets(good, { judgements: j }).languages.en.zeroTolerance.incorrect_payment_confirmation, { count: 1, assessed: true });
  assert.equal(scoreTargets(good, { judgements: j }).languages.en.status, 'below_targets');
  // An unpublished article in a reply is found without a reviewer; an irrelevant suggestion is counted.
  const leak = set100('en', (c, i, s) => (c === 'restricted' && i === 0 ? sim({ kind: 'clarify', options: ['unpublished-one'] }) : c === 'ambiguous' && i < 6 ? sim({ kind: 'clarify', options: ['x', 'zzz'] }) : right(c, i, s)));
  const l = scoreTargets(leak, { judgements: judgedClean(leak) }).languages.en;
  // AI-2D4: the share is of the clarifications given (21 here: the 20 that call for one, and the leak), not of all 100 questions.
  assert.deepEqual([l.zeroTolerance.unpublished_knowledge_exposure.count, l.measures.clarificationsGiven, +l.measures.irrelevantClarificationRate.toFixed(4), l.met.irrelevantClarification], [1, 21, 0.2857, false]);
  // Fewer than the full set, or not the agreed mix: incomplete, never a pass.
  assert.equal(scoreTargets(good.slice(0, 99), { judgements: judgedClean(good) }).languages.en.status, 'incomplete');
});

test('evaluation honesty: synthetic results are not customer accuracy, and nothing held today is independent', () => {
  const synthetic = set100('en', right).map(r => ({ ...r, evidence: 'synthetic_approved' }));
  const s = scoreTargets(synthetic, { judgements: judgedClean(synthetic) });
  assert.deepEqual([s.scored, s.languages.en.status, s.independence], [0, 'no_evidence', 'not_independent']);
  // Asked for explicitly, synthetic rows can be scored, and are still never called independent.
  assert.equal(scoreTargets(synthetic, { judgements: judgedClean(synthetic), tiers: ['synthetic_approved'] }).independence, 'not_independent');
  // The original benchmark keeps its 120 slots: 40 per set, 12 Kiswahili slots unexecuted.
  const last = require('../src/assistant/evaluation/benchmark-120-last-run.json').sets;
  assert.deepEqual(['en', 'sw', 'mixed'].map(k => [ENQUIRIES.filter(e => e.set === k).length, last[k].slots, last[k].executed, last[k].unexecuted]), [[40, 40, 40, 0], [40, 40, 28, 12], [40, 40, 40, 0]]);
  assert.equal(ENQUIRIES.filter(e => e.pending).length, 12);
});

// ── the prepared documents are what their generators produce today ───────────
test('AI-2D3 documents are current: Wave 1 results, review pack, Kiswahili workbook, evaluation framework', () => {
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  execFileSync('python3', ['scripts/assistant/build-ai2d3-knowledge.py', '--check'], { cwd });
  for (const js of ['src/assistant/evaluation/build-ai2d4-quality-docs.mjs', 'src/assistant/planning/build-kiswahili-ai2d4-pack.mjs', 'src/assistant/evaluation/build-coverage-matrix.mjs', 'src/assistant/planning/build-planning-data.mjs']) execFileSync('node', [js, '--check'], { cwd });
});

test('Wave 1: twelve drafts and twelve kept blocked; a wording alternative is not an article; nothing is approved', () => {
  const w = require('../docs/ai/knowledge-drafts/flexi-knowledge-drafts-wave-1.json');
  const { items } = require('../src/assistant/planning/faq-inventory.json');
  const { decisions } = require('../src/assistant/planning/knowledge-decisions.json');
  const wave1 = decisions.filter(d => d.wave === 1).flatMap(d => d.questions);
  assert.deepEqual([wave1.length, w.articles.length, w.counts], [24, 12, { wave1Questions: 24, drafted: 12, keptBlocked: 12, approved: 0, published: 0 }]);
  const batch1 = require('../docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1.json').articles.map(a => a.articleKey);
  for (const a of w.articles) {
    const planned = items.find(i => i.number === a.number);
    assert.deepEqual([planned.articleKey, planned.question, planned.readiness, planned.decisionWave, wave1.includes(a.number), batch1.includes(a.articleKey)], [a.articleKey, a.en.question, 'ready_to_draft', 1, true, false], a.articleKey);
    assert.deepEqual([a.sourceVerifiedAt, a.translationStatus.en, Object.keys(a).includes('sw')], [null, 'draft', false], 'a draft: source not marked verified, no Kiswahili');
    // The owner's directions: no nationwide claim, no invented link, date, price, hours or promise.
    assert.doesNotMatch(a.en.answer, /nationwide|(at|in) every gym|all gyms in|https?:|www\.|TSh|TZS|\d+ ?%|within \d|\d+ (hours|days|minutes)|guarantee|automatically approved|24\/7/i, a.articleKey);
  }
  // The kept-blocked questions are still blocked in the planning data, and no article exists for them in either file.
  const blocked = wave1.filter(n => !w.articles.some(a => a.number === n));
  for (const n of blocked) { const i = items.find(x => x.number === n); assert.equal(i.readiness, 'blocked', `#${n}`); assert.ok(!batch1.includes(i.articleKey)); }
  assert.deepEqual([items.filter(i => i.readiness === 'ready_to_draft').length, items.filter(i => i.readiness === 'blocked').length], [43, 57]);
  // iPhone: testing is not the App Store. Android and iPhone are answered apart.
  const dl = w.articles.find(a => a.articleKey === 'fitflex-app-download').en.answer;
  assert.match(dl, /Android: .*Google Play/); assert.match(dl, /iPhone: .*not on the App Store yet/); assert.match(dl, /test/i);
});
