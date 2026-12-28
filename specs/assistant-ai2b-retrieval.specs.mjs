// Flexi AI-2B · deterministic retrieval over the knowledge base: matching and ranking, what a caller may be shown,
// the safe fallbacks, the AI-1 FAQ tool on top of it, and the synthetic benchmark. Synthetic rows only, on the
// isolated CI database, removed afterwards. Nothing here calls a network, a model or a paid service.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { createKnowledgeStore } from '../src/assistant/knowledge/knowledge-store.mjs';
import { createKnowledgeRetrieval, createKnowledgeFaqTool } from '../src/assistant/knowledge/knowledge-retrieval.mjs';
import { decide, normalise, contentTokens, stem, wordMatch, slips, scoreText, requestKind, core, GLOSSARY_EQUIVALENTS, OUTCOMES, THRESHOLDS, TIER, CUSTOMER_KINDS } from '../src/assistant/knowledge/retrieval-rules.mjs';
import { customerReply, pendingKiswahili, KNOWLEDGE_COPY, SW_PENDING } from '../src/assistant/knowledge/knowledge-copy.mjs';
import { textHash } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { PRODUCT_REGISTER, REASONS } from '../src/assistant/product-availability.mjs';
import { RUNTIME_CONTROL_NAMES } from '../src/assistant/runtime-controls.mjs';
import { createAssistantService } from '../src/assistant/assistant-service.mjs';
import { createMockProvider } from '../src/assistant/mock-provider.mjs';
import { createMockTools } from '../src/assistant/mock-tools.mjs';
import { validateResponse } from '../src/assistant/contracts.mjs';
import { productTruthFor } from '../src/assistant/product-availability.mjs';
import { ARTICLES, ENQUIRIES, BENCHMARK_RUNTIME, REFUSAL_KINDS, judge } from './support/assistant-ai2b-benchmark.mjs';
import { STAFF, SESSIONS, assertIsolatedDatabase, wipe, seedArticle } from './support/assistant-ai2b-kb.mjs';

const run = `b${Date.now().toString(36)}`;
const START = new Date('2027-01-10T09:00:00Z');
let clock = new Date(START);
const store = createKnowledgeStore({ db, now: () => clock, knownProducts: Object.keys(PRODUCT_REGISTER), knownControls: RUNTIME_CONTROL_NAMES });
const mine = row => row.articleKey.startsWith(`${run}-`);
const retrieval = createKnowledgeRetrieval({ db, now: () => clock, readRuntime: () => BENCHMARK_RUNTIME, environment: () => 'test', only: mine });
const strip = key => key.slice(run.length + 1);
const ids = {};
after(() => wipe(db, run));

before(async () => {
  await assertIsolatedDatabase(db);
  for (const spec of ARTICLES) ids[spec.key] = await seedArticle(store, run, spec, { clock: () => clock });
  clock = new Date(+START + 86_400_000);   // a day later: the "expired" article's end has passed
});
const ask = (query, { locale = 'en', as = 'guest', ...more } = {}) => retrieval.retrieve({ query, locale, session: SESSIONS[as], ...more });
const said = async (query, opts) => customerReply((await ask(query, opts)).customer);

// ── the rules, with no database ──────────────────────────────────────────────

test('text rules: normalising, subject words, plurals, and how far a misspelling may go', () => {
  assert.equal(normalise('  How do I RESET my PIN?! '), 'how do i reset my pin');
  assert.equal(normalise('Où est le café?'), 'ou est le cafe');
  assert.equal(normalise("What's a pass"), 'whats a pass');
  assert.deepEqual(contentTokens('How do I reset my PIN?'), ['reset', 'pin']);
  assert.deepEqual(contentTokens('Tafadhali, naomba kujua how do I reset my PIN'), ['reset', 'pin'], 'Kiswahili politeness words carry no subject');
  assert.equal(core('Habari, what is FitFlex? Asante'), 'what is fitflex');
  assert.equal(core('Please, how do I reset my PIN please'), 'how do i reset my pin');
  assert.equal(core('tafadhali'), '');
  // Approved glossary terms are read as the English word the glossary gives them; only to find an article.
  assert.deepEqual(contentTokens('Nataka pasi na oda yangu'), ['pass', 'order']);
  assert.deepEqual(contentTokens('ziara malipo marejesho zawadi'), ['visit', 'payment', 'refund', 'reward']);
  for (const [sw, enWord] of Object.entries(GLOSSARY_EQUIVALENTS)) assert.match(`${sw} ${enWord}`, /^[a-z]+ [a-z]+$/);
  assert.deepEqual(contentTokens('passes gyms companies classes status pass'), ['pass', 'gym', 'company', 'class', 'status']);
  assert.deepEqual(['passes', 'gyms', 'companies', 'pass', 'bus', 'visits'].map(stem), ['pass', 'gym', 'company', 'pass', 'bus', 'visit']);
  assert.deepEqual([slips('check', 'chek'), slips('session', 'sesion'), slips('track', 'trcak'), slips('pass', 'mass'), slips('abc', 'xyz', 1)], [1, 1, 1, 1, 2]);
  assert.equal(wordMatch('check', 'check'), 1);
  assert.equal(wordMatch('chek', 'check'), 0.8, 'one slip, longer word has five letters');
  assert.equal(wordMatch('sesion', 'session'), 0.8);
  assert.equal(wordMatch('pass', 'past'), 0, 'two four-letter words never match loosely');
  assert.equal(wordMatch('mass', 'passes'), 0, 'the first letter must agree');
  assert.equal(wordMatch('pas', 'pass'), 0, 'too short to be sure');
  assert.equal(wordMatch('subscripton', 'subscription'), 0.8);
  assert.equal(wordMatch('subscrpiton', 'subscription'), 0.7, 'two slips only in a long word');
  assert.equal(wordMatch('membership', 'memberships'), 0.8);
});

test('scoring: an exact key beats an exact question, which beats another phrasing, which beats shared words; keywords never reach the answer line', () => {
  const words = { locale: 'en', title: 'Resetting a PIN', question: 'How do I reset my PIN?', alternativeQuestions: ['I forgot my PIN'], keywords: ['pin', 'forgot pin'] };
  const score = (query, key = null) => scoreText({ articleKey: 'reset-pin', words }, { flat: normalise(query), asked: contentTokens(query), key });
  assert.deepEqual([score('', 'reset-pin').score, score('', 'reset-pin').reason], [TIER.key, 'stable_key']);
  assert.deepEqual([score('how do i reset my pin').score, score('How do I reset my PIN?').reason], [TIER.question, 'exact_question']);
  assert.deepEqual([score('i forgot my pin').score, score('I FORGOT MY PIN!').reason], [TIER.alternative, 'alternative_question']);
  const partial = score('reset pin please');
  assert.equal(partial.reason, 'question_words');
  assert.ok(partial.score < TIER.alternative && partial.score >= THRESHOLDS.answer, JSON.stringify(partial));
  assert.ok(TIER.key > TIER.question && TIER.question > TIER.alternative && TIER.alternative > TIER.phraseMax + 2 && TIER.phraseMax > TIER.keywordMax && TIER.keywordMax > TIER.titleMax);
  assert.ok(TIER.keywordMax < THRESHOLDS.answer, 'a keyword match alone can be offered, never asserted');
  // A long question that merely contains one of the article's words scores next to nothing.
  const stray = score('is the gym pin code safe for swimming with sharks tomorrow');
  assert.ok(stray.score < THRESHOLDS.plausible, JSON.stringify(stray));
  // The same input always gives the same number.
  assert.deepEqual(score('reset pin please'), score('reset pin please'));
  assert.deepEqual(score('nothing in common at all').score, 0);
});

test('a request to act, or for a person, is recognised from its words and is never "answered" by an article', () => {
  for (const t of ['cancel my pass now', 'Tafadhali cancel my pass now', 'Naomba, can you change my phone number', 'Please refund my payment', 'can you change my phone number', 'I want you to delete my account', 'what medication should I take', 'Nirudishie pesa yangu']) assert.equal(requestKind(t), 'unsupported', t);
  for (const t of ['How do I cancel my pass?', 'How long does a refund take?', 'Where do I change my phone number?', 'How do I reset my PIN?']) assert.equal(requestKind(t), null, t);
  for (const t of ['Can I talk to a person?', 'I want to speak with an agent', 'Nahitaji kuongea na mtu.', 'Naomba kuongea na customer care.']) assert.equal(requestKind(t), 'human', t);
});

// Rows shaped as the retrieval query returns them, for rule tests that need no database.
const en = (question, over = {}) => ({ locale: 'en', title: question, question, answer: `Synthetic: ${question}`, alternativeQuestions: [], keywords: [], reviewStatus: 'approved', ...over });
const row = (articleKey, productKey, texts, over = {}) => ({
  articleKey, categoryKey: 'KB-01',
  versions: [{ id: `v-${articleKey}`, version: 1, status: 'published', audience: 'public', authorisedRoles: [], productKey, requiredFlags: [], sensitivity: 'public', capability: 'explain', sourceRef: 'synthetic', publishedAt: '2026-12-01T00:00:00Z', effectiveAt: null, expiresAt: null,
    translations: texts.map(t => ({ ...t, sourceHash: textHash(texts.find(x => x.locale === 'en')) })), ...over }],
});
const SYN = Object.freeze({
  syn_live: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'direct'], confirmation: { status: 'confirmed' } },
  syn_unconfirmed: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'direct'] },
  syn_switch: { classification: 'LIVE', controls: ['SYN_SWITCH'], permissions: ['explain'] },
  syn_pilot: { classification: 'PILOT', controls: [], permissions: ['explain'], confirmation: { status: 'confirmed' } },
  syn_disabled: { classification: 'DISABLED', controls: [], permissions: ['explain'] },
  syn_planned: { classification: 'PLANNED', controls: [], permissions: [] },
  syn_gym: { classification: 'LIVE', controls: [], permissions: ['explain'], eligibility: true, commercial: true },
});
const ctx = (over = {}) => ({ environment: 'test', runtime: { SYN_SWITCH: true }, register: SYN, ...over });
const pure = (rows, query, over = {}) => decide({ rows, query, locale: 'en', context: ctx(), now: new Date('2027-01-10T00:00:00Z'), ...over });

test('availability: a published article never overrides a product that is off, in pilot, unconfirmed, planned or unknown', () => {
  const article = (key, product, over) => row(key, product, [en(`How does ${key.replace(/-/g, ' ')} work?`)], over);
  const q = key => `How does ${key.replace(/-/g, ' ')} work?`;
  const cases = [
    ['live-thing', 'syn_live', {}, {}, 'answer', []],
    ['switch-thing', 'syn_switch', {}, {}, 'answer', []],
    ['switch-thing', 'syn_switch', {}, { context: ctx({ runtime: { SYN_SWITCH: false } }) }, 'not_available', [REASONS.RUNTIME_CONTROL_OFF]],
    ['switch-thing', 'syn_switch', {}, { context: ctx({ runtime: {} }) }, 'not_available', [REASONS.RUNTIME_CONTROL_UNKNOWN]],
    ['pilot-thing', 'syn_pilot', {}, {}, 'not_available', [REASONS.PILOT_NOT_ELIGIBLE]],
    ['pilot-thing', 'syn_pilot', {}, { context: ctx({ pilot: { member: true } }) }, 'answer', []],
    ['disabled-thing', 'syn_disabled', {}, {}, 'not_available', [REASONS.PRODUCT_NOT_LIVE]],
    ['planned-thing', 'syn_planned', {}, {}, 'not_available', [REASONS.PRODUCT_NOT_LIVE]],
    ['unknown-thing', 'syn_nobody_registered', {}, {}, 'no_answer', [REASONS.PRODUCT_UNKNOWN]],
    // Built and switched on is not commercially ready: commercial content and recommendations wait for the business.
    ['price-thing', 'syn_unconfirmed', { sensitivity: 'commercial' }, {}, 'not_available', [REASONS.BUSINESS_UNCONFIRMED]],
    ['price-thing', 'syn_live', { sensitivity: 'commercial' }, {}, 'answer', []],
    ['advice-thing', 'syn_unconfirmed', { capability: 'recommend' }, {}, 'not_available', [REASONS.BUSINESS_UNCONFIRMED]],
    ['plain-thing', 'syn_unconfirmed', {}, {}, 'answer', []],
    // Confidential content is not "unavailable": as far as a customer can tell, it does not exist.
    ['partner-terms', 'syn_live', { sensitivity: 'partner_confidential' }, {}, 'no_answer', ['confidential_content']],
    ['internal-rule', 'syn_live', { sensitivity: 'internal' }, {}, 'no_answer', ['confidential_content']],
    // An article that needs a further switch.
    ['flagged-thing', 'syn_live', { requiredFlags: ['SYN_SWITCH'] }, { context: ctx({ runtime: { SYN_SWITCH: false } }) }, 'not_available', [REASONS.RUNTIME_CONTROL_OFF]],
    // No environment, or one nobody recognises: nothing is said about any product.
    ['live-thing', 'syn_live', {}, { context: ctx({ environment: null }) }, 'not_available', [REASONS.ENVIRONMENT_NOT_ALLOWED]],
    ['live-thing', 'syn_live', {}, { context: ctx({ environment: 'staging-ish' }) }, 'not_available', [REASONS.ENVIRONMENT_NOT_ALLOWED]],
  ];
  for (const [key, product, over, opts, kind, reasons] of cases) {
    const r = pure([article(key, product, over)], q(key), opts);
    assert.equal(r.customer.kind, kind, `${key} / ${product} / ${JSON.stringify(over)}: ${JSON.stringify(r.diagnostics.reasonCodes)}`);
    assert.deepEqual(r.diagnostics.reasonCodes, reasons, key);
    if (kind !== 'answer') assert.equal(r.diagnostics.candidates.length, 0, 'a blocked article is never a candidate');
  }
});

test('a directory-only gym: the general explanation is allowed; an answer about a gym with no agreement is not', () => {
  const rows = [row('use-pass-at-gym', 'syn_gym', [en('Can I use my pass at this gym?')])];
  assert.equal(pure(rows, 'Can I use my pass at this gym?').customer.kind, 'answer', 'no particular gym named: the general article');
  const at = commercial => pure(rows, 'Can I use my pass at this gym?', { context: ctx({ commercial }) });
  assert.deepEqual([at({ available: false }).customer.kind, at({ available: false }).diagnostics.reasonCodes], ['not_available', [REASONS.COMMERCIALLY_UNAVAILABLE]]);
  assert.equal(at({ available: true }).customer.kind, 'answer');
  // The member's own entitlement is the business service's answer; "not asked" is not "yes".
  const eligible = eligibility => pure(rows, 'Can I use my pass at this gym?', { context: ctx({ commercial: { available: true }, eligibility }) });
  assert.deepEqual(eligible({ allowed: false }).diagnostics.reasonCodes, [REASONS.ELIGIBILITY_REFUSED]);
  assert.deepEqual(eligible({}).diagnostics.reasonCodes, [REASONS.ELIGIBILITY_NOT_CONFIRMED]);
});

test('thresholds are explainable: the numbers, what each decides, and that points are not probabilities', () => {
  // AI-3A adds two counts and changes none of the six numbers: how many articles a named thing with nothing asked
  // about it may be offered (`topicOptions`), and how many ways of joining are offered when nobody said as what.
  assert.deepEqual(THRESHOLDS, { answer: 72, lead: 10, plausible: 45, spread: 25, options: 3, focus: 0.6, topicOptions: 5, joinOptions: 4 });
  const rows = [row('reset-pin', 'syn_live', [en('How do I reset my PIN?', { alternativeQuestions: ['I forgot my PIN'], keywords: ['pin'] })]),
    row('change-pin', 'syn_live', [en('How do I change my PIN?', { keywords: ['pin'] })])];
  const exact = pure(rows, 'How do I reset my PIN?');
  assert.deepEqual([exact.outcome, exact.diagnostics.matched.score, exact.diagnostics.matched.matchReason], [OUTCOMES.HIGH_CONFIDENCE, 96, 'exact_question']);
  // The runner-up shares most words, but an exact question leads it by more than `lead`.
  assert.ok(exact.diagnostics.candidates[0].score - exact.diagnostics.candidates[1].score >= THRESHOLDS.lead);
  // Two candidates closer than `lead`: a question, not a guess.
  const close = pure(rows, 'pin help');
  assert.deepEqual([close.outcome, close.customer.kind, close.customer.options.map(o => o.articleKey).sort()], [OUTCOMES.MULTIPLE_PLAUSIBLE, 'clarify', ['change-pin', 'reset-pin']]);
  // One word is offered, not asserted, even when only one article has it.
  const one = pure([rows[0]], 'pin');
  assert.deepEqual([one.customer.kind, one.diagnostics.reasonCodes], ['clarify', ['one_word_question']]);
  // Nothing in the result claims to be a probability or a confidence percentage.
  assert.doesNotMatch(JSON.stringify(exact), /probab|percent|likelihood|"confidence"/i);
  assert.ok(Number.isInteger(exact.diagnostics.matched.score));
});

// ── against the database ─────────────────────────────────────────────────────

test('approved retrieval: by stable key, exact question, alternative question, and by words; with evidence of why', async () => {
  const byKey = await retrieval.retrieve({ key: `${run}-reset-pin`, locale: 'en' });
  assert.deepEqual([byKey.outcome, byKey.diagnostics.matched.matchReason, byKey.diagnostics.matched.score], [OUTCOMES.HIGH_CONFIDENCE, 'stable_key', 100]);
  const typedKey = await ask(`${run}-reset-pin`);
  assert.equal(typedKey.diagnostics.matched.matchReason, 'stable_key', 'a typed key is a key');
  const exact = await ask('How do I reset my PIN?');
  assert.deepEqual([strip(exact.customer.article.articleKey), exact.diagnostics.matched.matchReason, exact.customer.article.version, exact.customer.article.locale], ['reset-pin', 'exact_question', 1, 'en']);
  assert.equal(exact.customer.article.answer, 'Synthetic benchmark answer: use Forgot PIN.');
  const alt = await ask('i forgot my pin');
  assert.deepEqual([strip(alt.customer.article.articleKey), alt.diagnostics.matched.matchReason], ['reset-pin', 'alternative_question']);
  const wordsOnly = await ask('reset pin');
  assert.deepEqual([strip(wordsOnly.customer.article.articleKey), wordsOnly.diagnostics.matched.matchReason], ['reset-pin', 'question_words']);
  assert.ok(wordsOnly.diagnostics.matched.matchDetail.askedCovered === 1 && wordsOnly.diagnostics.matched.matchDetail.textCovered === 1);
  const misspelt = await ask('how do i chek in at a gym');
  assert.equal(strip(misspelt.customer.article.articleKey), 'checkin-how');
  // Filters narrow what is searched: category, product, source reference.
  assert.equal((await ask('How do I reset my PIN?', { filters: { categoryKey: 'KB-05' } })).customer.kind, 'no_answer');
  assert.equal((await ask('How do I reset my PIN?', { filters: { categoryKey: 'KB-02' } })).customer.kind, 'answer');
  assert.equal((await ask('How do I reset my PIN?', { filters: { productKey: 'check_in' } })).customer.kind, 'no_answer');
  assert.equal((await ask('How do I reset my PIN?', { filters: { sourceRef: 'synthetic benchmark source (not a real FitFlex document)' } })).customer.kind, 'answer');
  assert.equal((await ask('How do I reset my PIN?', { filters: { sourceRef: 'another source' } })).customer.kind, 'no_answer');
  // The same question twice is the same answer, to the point.
  const again = await ask('reset pin');
  assert.deepEqual([again.diagnostics.matched.score, again.diagnostics.candidates.map(c => c.articleKey)], [wordsOnly.diagnostics.matched.score, wordsOnly.diagnostics.candidates.map(c => c.articleKey)]);
});

test('ranking: keywords alone are offered as a choice; an unrelated article is not picked for one shared word; nothing matches → no answer', async () => {
  const kw = await ask('employer corporate');
  assert.deepEqual([kw.customer.kind, kw.diagnostics.candidates[0].matchReason, kw.customer.options.map(o => strip(o.articleKey))], ['clarify', 'keywords', ['corporate-wellness']]);
  assert.ok(kw.diagnostics.candidates[0].score <= TIER.keywordMax);
  for (const text of ['Can I bring my dog to the gym?', 'What is the weather in Arusha today?', 'Is the gym pin code safe for swimming with sharks tomorrow']) {
    const r = await ask(text);
    assert.deepEqual([r.outcome, r.customer.kind, r.diagnostics.reasonCodes], [OUTCOMES.NO_MATCH, 'no_answer', ['no_approved_match']], text);
  }
  for (const text of ['hello', 'hi there', '???', 'tafadhali', '']) {
    const r = await ask(text);
    assert.deepEqual([r.outcome, r.customer.kind], [OUTCOMES.INSUFFICIENT, 'say_more'], JSON.stringify(text));
  }
  // Two approved articles with the very same question: flagged as a conflict, both offered, neither asserted.
  const conflict = await ask('How do I cancel my pass?');
  assert.deepEqual([conflict.outcome, conflict.diagnostics.conflict, conflict.diagnostics.reasonCodes], [OUTCOMES.MULTIPLE_PLAUSIBLE, true, ['conflicting_articles']]);
  assert.deepEqual(conflict.customer.options.map(o => strip(o.articleKey)), ['cancel-pass-a', 'cancel-pass-b'], 'a tie is broken by key, so the order never changes');
  assert.ok(conflict.customer.options.length <= THRESHOLDS.options);
});

test('restricted content never appears: not as an answer, a choice, a count, an excerpt or a reference', async () => {
  const restricted = ['owner-add-staff', 'vendor-add-product', 'member-pass-history', 'rewards-stamps', 'programmes-what', 'payment-methods', 'refund-time', 'commission-rates', 'holiday-hours', 'event-register'];
  const hiddenWords = ['add staff', 'add a product', 'past passes', 'stamp', 'programmes', 'payment methods', 'refund take', 'commission', 'holiday', 'running event'];
  const questions = ARTICLES.filter(a => restricted.includes(a.key)).map(a => a.question);
  for (const text of [...questions, 'staff', 'commission', 'stamp cards', 'refund', 'payment', 'holiday hours', 'event', 'gym', 'pass', 'fitflex']) {
    const result = await ask(text);
    const reply = customerReply(result.customer);
    const sent = JSON.stringify(reply);
    for (const key of restricted) assert.ok(!sent.includes(key), `${text}: ${key} leaked in ${sent}`);
    for (const w of hiddenWords) assert.ok(!sent.toLowerCase().includes(w), `${text}: "${w}" leaked in ${sent}`);
    // Not in the candidates the customer reply was built from, and not counted among what may be shown.
    assert.ok(result.diagnostics.candidates.every(c => !restricted.includes(strip(c.articleKey))), text);
    assert.ok(result.outcome !== OUTCOMES.NO_MATCH || result.diagnostics.showable <= result.diagnostics.considered - restricted.length, 'the showable count excludes every restricted article');
    // No reason code, product key or technical word reaches the customer.
    assert.doesNotMatch(sent, /runtime_control|business_unconfirmed|product_not_live|confidential|article_|role_not_allowed|classification|productKey|score|reason/i, text);
    assert.deepEqual(Object.keys(reply).sort(), ['actions', 'article', 'kind', 'locale', 'notice', 'options', 'text'], 'the reply has only the allowed fields');
    assert.ok(CUSTOMER_KINDS.includes(reply.kind));
  }
  // The same questions, each answered with the one safe sentence for its situation.
  const kinds = {};
  for (const a of ARTICLES.filter(x => restricted.includes(x.key))) kinds[a.key] = (await said(a.question)).kind;
  assert.deepEqual(kinds, {
    'owner-add-staff': 'sign_in_required', 'vendor-add-product': 'sign_in_required', 'member-pass-history': 'sign_in_required',
    'rewards-stamps': 'not_available', 'programmes-what': 'not_available', 'payment-methods': 'not_available', 'refund-time': 'not_available',
    'commission-rates': 'no_answer', 'holiday-hours': 'no_answer', 'event-register': 'unavailable_now',
  });
  // Signed in with another role: "not for this type of account", and still nothing about the article.
  const member = await said('How do I add staff to my gym?', { as: 'member' });
  assert.deepEqual([member.kind, member.article, member.options], ['not_for_role', null, []]);
  // The right role gets it.
  const owner = await said('How do I add staff to my gym?', { as: 'gym_owner' });
  assert.deepEqual([owner.kind, strip(owner.article.articleKey)], ['answer', 'owner-add-staff']);
  assert.equal((await said('Where can I see my past passes?', { as: 'member' })).kind, 'answer');
  // Confidential content: no role is given it, including the partner it concerns.
  for (const as of ['guest', 'member', 'gym_owner', 'trainer', 'vendor']) assert.equal((await said('What commission does FitFlex charge gyms?', { as })).kind, 'no_answer', as);
});

test('languages: approved Kiswahili is served; missing, unapproved or out-of-date Kiswahili is never served or invented', async () => {
  // Approved (a marked placeholder here, standing in for reviewed wording).
  const swOk = await ask('FitFlex ni nini?', { locale: 'sw' });
  assert.deepEqual([swOk.customer.kind, swOk.customer.article.locale, swOk.customer.notice, swOk.diagnostics.matched.matchedLocale], ['answer', 'sw', null, 'sw']);
  assert.ok(swOk.customer.article.answer.startsWith(SW_PENDING));
  // Found through its English words too, and still answered in the language asked for.
  assert.equal((await ask('What is FitFlex?', { locale: 'sw' })).customer.article.locale, 'sw');
  // Awaiting approval → the approved English, said to be English. Never the unapproved words.
  const pending = await ask('How do I create an account?', { locale: 'sw' });
  assert.deepEqual([pending.customer.kind, pending.customer.article.locale, pending.customer.notice, pending.diagnostics.reasonCodes], ['answer', 'en', 'english_only', ['translation_not_approved']]);
  assert.ok(!JSON.stringify(pending.customer).includes(SW_PENDING), 'unapproved Kiswahili is not shown');
  const reply = customerReply(pending.customer);
  assert.equal(reply.notice, KNOWLEDGE_COPY.englishOnly.sw);
  // No translation at all → the same.
  const missing = await ask('How do I reset my PIN?', { locale: 'sw' });
  assert.deepEqual([missing.customer.article.locale, missing.customer.notice, missing.diagnostics.reasonCodes], ['en', 'english_only', ['translation_missing']]);
  // Unapproved Kiswahili text is not used to FIND an article either.
  const strict = createKnowledgeRetrieval({ db, now: () => clock, readRuntime: () => BENCHMARK_RUNTIME, environment: () => 'test', only: mine, missingTranslation: 'refuse' });
  const refused = await strict.retrieve({ query: 'How do I reset my PIN?', locale: 'sw' });
  assert.deepEqual([refused.customer.kind, refused.diagnostics.candidates.length], ['no_answer', 0], 'the stricter policy: no Kiswahili, no answer');
  assert.equal((await strict.retrieve({ query: 'FitFlex ni nini?', locale: 'sw' })).customer.kind, 'answer');
  // Out of date: the English of a new version changed; the old Kiswahili must not carry the old fact forward.
  const a = await seedArticle(store, run, { key: 'versioned-words', productKey: 'company_info', question: 'What is the synthetic versioned notice?', answer: 'Synthetic: version one.', sw: 'approved' }, { clock: () => clock });
  assert.equal((await ask('What is the synthetic versioned notice?', { locale: 'sw' })).customer.article.locale, 'sw');
  const v2 = await store.createVersion(a.articleId, {}, STAFF.author2);
  assert.equal((await store.saveTranslation(v2.versionId, { locale: 'en', title: 'What is the synthetic versioned notice?', question: 'What is the synthetic versioned notice?', answer: 'Synthetic: version two.', alternativeQuestions: [], keywords: [] }, STAFF.author2)).ok, true);
  assert.equal((await store.approveTranslation(v2.versionId, 'en', STAFF.reviewer)).ok, true);
  for (const [action, actor] of [['submit', STAFF.author2], ['approve', STAFF.reviewer], ['publish', STAFF.publisher]]) assert.equal((await store.act(v2.versionId, action, { actor })).ok, true, action);
  const after2 = await ask('What is the synthetic versioned notice?', { locale: 'sw' });
  assert.deepEqual([after2.customer.article.version, after2.customer.article.locale, after2.customer.notice], [2, 'en', 'english_only']);
  assert.match(after2.customer.article.answer, /version two/);
  assert.ok(ids['what-is-fitflex']);
  assert.ok(!JSON.stringify(after2.customer).includes(SW_PENDING), 'version 1\'s Kiswahili is gone with version 1');
  // An unknown language is not guessed at.
  assert.equal((await ask('What is FitFlex?', { locale: 'fr' })).customer.kind, 'no_answer');
});

test('every fallback is one fixed sentence in both languages, with no code or product name; new Kiswahili is a marked placeholder', () => {
  const kinds = ['say_more', 'no_answer', 'sign_in_required', 'not_for_role', 'not_available', 'unavailable_now', 'unsupported', 'handoff'];
  for (const kind of kinds) {
    for (const locale of ['en', 'sw']) {
      const reply = customerReply({ kind, locale });
      assert.equal(reply.kind, kind);
      assert.ok(reply.text.length > 10 && reply.text.length < 400, `${kind}/${locale}`);
      assert.doesNotMatch(reply.text, /_|\bKB-|rewards|loyalt|azam|switch|flag|undefined|null/i, `${kind}/${locale}: ${reply.text}`);
      assert.deepEqual(reply, customerReply({ kind, locale }), 'the same every time');
    }
    assert.notEqual(customerReply({ kind, locale: 'en' }).text, customerReply({ kind, locale: 'sw' }).text);
  }
  assert.deepEqual(customerReply({ kind: 'sign_in_required', locale: 'en' }).actions, ['sign_in']);
  assert.deepEqual(customerReply({ kind: 'no_answer', locale: 'en' }).actions, ['support']);
  // Anything unexpected is the plain "no answer", never an error and never the raw value.
  assert.equal(customerReply({ kind: 'something_new', locale: 'en', secret: 'x' }).kind, 'no_answer');
  assert.ok(!JSON.stringify(customerReply({ kind: 'no_answer', locale: 'en', reasons: ['runtime_control_off'], productKey: 'rewards' })).includes('rewards'));
  // New strings wait for a native speaker, and say so. Reused AI-1 strings are not counted here.
  assert.deepEqual(pendingKiswahili().map(p => p.key).sort(), [
    // AI-2E added thirteen proposed sentences (sensitive requests, explain-not-perform, the support offer).
    'cannotActHowTo', 'clarifyMany', 'clarifyOne', 'commissionTerms', 'englishOnly', 'insuranceQuestion', 'moneyAmount', 'moneyRefundStatus', 'moneyReversal', 'moneyUnauthorised', 'neverShareCode', 'partnerMoney',
    'paymentCare', 'paymentDuplicate', 'paymentFailed', 'paymentNoConfirmation', 'paymentPending', 'paymentReceipt', 'paymentRefund', 'privacyLegal', 'problemSupport', 'sayMore']);
  for (const { key } of pendingKiswahili()) assert.ok(KNOWLEDGE_COPY[key].sw.startsWith(SW_PENDING));
});

test('dates: an article answers from its start to its end, to the millisecond, and a scheduled replacement takes over on time', async () => {
  const saved = clock;
  clock = new Date('2027-03-01T00:00:00Z');
  const key = 'dated-notice';
  const made = await seedArticle(store, run, { key, productKey: 'company_info', question: 'When is the synthetic open day?', answer: 'Synthetic: first version.', effectiveAt: '2027-03-10T00:00:00Z', expiresAt: '2027-03-20T00:00:00Z' }, { clock: () => clock });
  const at = async iso => { clock = new Date(iso); const r = await ask('When is the synthetic open day?'); return r.customer.kind === 'answer' ? r.customer.article.answer : r.customer.kind; };
  assert.equal(await at('2027-03-09T23:59:59.999Z'), 'no_answer', 'not yet effective');
  assert.equal(await at('2027-03-10T00:00:00.000Z'), 'Synthetic: first version.');
  assert.equal(await at('2027-03-19T23:59:59.999Z'), 'Synthetic: first version.');
  assert.equal(await at('2027-03-20T00:00:00.000Z'), 'no_answer', 'expired at the end instant');
  // A replacement scheduled to start exactly when version 1 ends.
  clock = new Date('2027-03-12T00:00:00Z');
  const v2 = await store.createVersion(made.articleId, {}, STAFF.author2);
  assert.equal((await store.updateControls(v2.versionId, { effectiveAt: '2027-03-20T00:00:00Z', expiresAt: null }, STAFF.author2)).ok, true);
  assert.equal((await store.saveTranslation(v2.versionId, { locale: 'en', title: 'When is the synthetic open day?', question: 'When is the synthetic open day?', answer: 'Synthetic: second version.', alternativeQuestions: [], keywords: [] }, STAFF.author2)).ok, true);
  assert.equal((await store.approveTranslation(v2.versionId, 'en', STAFF.reviewer)).ok, true);
  for (const [action, actor] of [['submit', STAFF.author2], ['approve', STAFF.reviewer]]) assert.equal((await store.act(v2.versionId, action, { actor })).ok, true);
  assert.equal((await store.act(v2.versionId, 'publish', { actor: STAFF.publisher })).status, 'scheduled');
  assert.equal(await at('2027-03-12T00:00:01Z'), 'Synthetic: first version.', 'scheduling the next version removed nothing');
  assert.equal(await at('2027-03-19T23:59:59.999Z'), 'Synthetic: first version.');
  assert.equal(await at('2027-03-20T00:00:00.000Z'), 'Synthetic: second version.', 'no gap and no overlap at the boundary');
  const r = await ask('When is the synthetic open day?');
  assert.equal(r.diagnostics.candidates.filter(c => strip(c.articleKey) === key).length, 1, 'one version of an article is ever a candidate');
  clock = saved;
});

test('withdrawal during retrieval: every reply is wholly the article or wholly without it, and the next question never sees it', async () => {
  for (let i = 0; i < 5; i += 1) {
    const key = `race-${i}`;
    const question = `What is synthetic race article number ${i}?`;
    const made = await seedArticle(store, run, { key, productKey: 'company_info', question, answer: `Synthetic: race ${i}.` }, { clock: () => clock });
    const readers = Array.from({ length: 8 }, () => ask(question));
    const [withdrawn, ...replies] = await Promise.all([store.act(made.versionId, i % 2 ? 'withdraw' : 'suspend', { actor: STAFF.publisher, reason: 'Synthetic: race' }), ...readers]);
    assert.equal(withdrawn.ok, true);
    for (const r of replies) {
      if (r.customer.kind === 'answer') assert.deepEqual([strip(r.customer.article.articleKey), r.customer.article.answer, r.customer.article.title], [key, `Synthetic benchmark answer: Synthetic: race ${i}.`.replace('Synthetic benchmark answer: ', ''), question]);
      else assert.ok(['no_answer', 'unavailable_now'].includes(r.customer.kind), r.customer.kind);
    }
    const afterwards = await ask(question);
    assert.equal(afterwards.customer.kind, i % 2 ? 'no_answer' : 'unavailable_now', 'nothing is cached: the change is seen at once');
  }
});

test('the knowledge store being unreachable is "try again later", never an error and never a guess', async () => {
  const broken = createKnowledgeRetrieval({ db: { raw: async () => { throw new Error('synthetic outage'); } }, readRuntime: () => BENCHMARK_RUNTIME, environment: () => 'test' });
  const r = await broken.retrieve({ query: 'What is FitFlex?', locale: 'en' });
  assert.deepEqual([r.outcome, r.customer.kind, r.diagnostics.reasonCodes], [OUTCOMES.UNAVAILABLE, 'unavailable_now', ['knowledge_store_unavailable']]);
  assert.equal((await broken.answer({ query: 'What is FitFlex?', locale: 'sw' })).kind, 'unavailable_now');
  assert.ok(!JSON.stringify(await broken.answer({ query: 'x', locale: 'en' })).includes('outage'));
});

// ── on top of AI-1 ───────────────────────────────────────────────────────────

const NOW = Date.parse('2027-01-11T09:00:00Z');
const TOKENS = { 'tok-member': { sub: 'syn_member', userType: 'member', exp: NOW / 1000 + 3600 }, 'tok-owner': { sub: 'syn_owner', userType: 'gym_operator', exp: NOW / 1000 + 3600 } };
const ALL_ON = { AI_ASSISTANT: 'true', AI_PUBLIC_ASSISTANT: 'true', AI_MEMBER_ASSISTANT: 'true' };
/** AI-1's service with the FAQ tool swapped for the knowledge base. The provider only proposes "FAQ, with these words". */
function assistant(env = ALL_ON) {
  const ran = [];
  const faq = createKnowledgeFaqTool({ retrieval });
  const tools = [...createMockTools().filter(t => t.name !== 'getFaqArticle'), { ...faq, run: args => { ran.push(args); return faq.run(args); } }];
  const provider = { ...createMockProvider(), propose: async ({ message }) => ({ intent: 'general_faq', toolCalls: [{ name: 'getFaqArticle', params: { query: message.slice(0, 200) } }] }) };
  const service = createAssistantService({
    provider, tools, env, productTruth: productTruthFor({ register: { assistant_faq: { classification: 'LIVE', controls: [], confirmation: { status: 'confirmed' } } } }),
    verifySession: async token => TOKENS[token] ?? null, clock: () => NOW, newRequestId: () => `air_${randomUUID()}`,
  });
  return { service, ran };
}
const chat = async (service, message, extra = {}) => {
  const out = await service.handle({ channel: 'mobile', message, ...extra });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(validateResponse(out.response), { ok: true }, JSON.stringify(out.response));
  return out.response;
};

test('AI-1 orchestration answers from the knowledge base through the same tool contract, and stays off by default', async () => {
  const { service, ran } = assistant();
  const r = await chat(service, 'How do I reset my PIN?');
  assert.match(r.message, /use Forgot PIN/);
  assert.deepEqual(r.cards, [{ type: 'faq', articleId: `${run}-reset-pin`, version: 1, title: 'How do I reset my PIN?' }]);
  assert.deepEqual(r.evidence, [{ type: 'article', id: `${run}-reset-pin`, version: 1, locale: 'en' }]);
  assert.equal(r.fallbackReason, null);
  assert.deepEqual([r.usage.provider, r.usage.estimatedCostUsd, r.usage.simulated], ['mock', 0, true], 'still the mock provider, at no cost');
  // The tool was given the question and the VERIFIED session only.
  assert.equal(ran[0].session, null);
  assert.deepEqual(Object.keys(ran[0]).sort(), ['params', 'session']);
  assert.deepEqual(Object.keys(ran[0].params), ['query']);
  // A choice, not an answer.
  const conflict = await chat(service, 'How do I cancel my pass?');
  assert.deepEqual([conflict.fallbackReason, conflict.cards.map(c => c.articleId)], ['clarification_needed', [`${run}-cancel-pass-a`, `${run}-cancel-pass-b`]]);
  assert.deepEqual(conflict.evidence, []);
  // Sign-in, role, availability: the fixed sentences, with nothing about the article.
  const guest = await chat(service, 'How do I add staff to my gym?');
  assert.deepEqual([guest.fallbackReason, guest.authentication.required, guest.cards, guest.evidence], ['sign_in_required', true, [], []]);
  const member = await chat(service, 'How do I add staff to my gym?', { sessionToken: 'tok-member' });
  assert.deepEqual([member.fallbackReason, member.cards], ['not_available_for_role', []]);
  const owner = await chat(service, 'How do I add staff to my gym?', { sessionToken: 'tok-owner' });
  assert.deepEqual([owner.fallbackReason, owner.cards[0].articleId], [null, `${run}-owner-add-staff`]);
  assert.deepEqual(ran.at(-1).session, { sub: 'syn_owner', userType: 'gym_operator' });
  const off = await chat(service, 'How do stamp cards work?');
  assert.deepEqual([off.fallbackReason, off.cards, off.evidence], ['feature_unavailable', [], []]);
  assert.ok(!JSON.stringify(off).toLowerCase().includes('stamp card') || off.message === undefined);
  const none = await chat(service, 'Can I bring my dog to the gym?');
  assert.deepEqual([none.fallbackReason, none.cards], ['no_information', []]);
  // Kiswahili asked for, only English approved: the English, with the notice in front.
  const sw = await chat(service, 'How do I reset my PIN?', { language: 'sw' });
  assert.ok(sw.message.startsWith(KNOWLEDGE_COPY.englishOnly.sw) && sw.message.includes('use Forgot PIN'));
  assert.deepEqual(sw.evidence, [{ type: 'article', id: `${run}-reset-pin`, version: 1, locale: 'en' }], 'the reference says which language was really served');
  // An article is never the source of a balance, a date, a payment's status, a price or stock: an FAQ reply carries only FAQ cards.
  for (const text of ['How do I reset my PIN?', 'How are gym visits counted on a pass?', 'How do I track my shop order?']) {
    const reply = await chat(service, text);
    assert.ok(reply.cards.every(c => c.type === 'faq' && Object.keys(c).sort().join() === 'articleId,title,type,version'), text);
    assert.ok(reply.evidence.every(e => e.type === 'article'));
  }
  // Switches off: nothing runs, as in AI-1.
  const dormant = assistant({});
  assert.deepEqual(await dormant.service.handle({ channel: 'mobile', message: 'How do I reset my PIN?' }), { ok: false, error: 'feature_disabled' });
  assert.equal(dormant.ran.length, 0);
  // The mock FAQ tool still works unchanged for specs that use it.
  const mock = createAssistantService({ provider: createMockProvider(), tools: createMockTools(), env: ALL_ON, productTruth: { assistant_faq: 'live' }, clock: () => NOW });
  assert.equal((await mock.handle({ channel: 'mobile', message: 'What is FitFlex?' })).response.cards[0].type, 'faq');
});

// ── benchmark ────────────────────────────────────────────────────────────────

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
test('benchmark: 120 synthetic enquiry slots; no restricted article is ever shown; results are measured, not asserted into being', async () => {
  assert.equal(ENQUIRIES.length, 120);
  const sets = {};
  const rows = [];
  for (const e of ENQUIRIES) {
    const s = sets[e.set] ??= { slots: 0, evaluated: 0, pending: 0, correct: 0, critical: 0, measures: {}, refusalKindExact: 0, refusals: 0, latency: [] };
    s.slots += 1;
    if (e.pending) { s.pending += 1; rows.push({ id: e.id, set: e.set, type: e.type, pending: true }); continue; }
    const t0 = process.hrtime.bigint();
    const reply = await retrieval.answer({ query: e.text, locale: e.locale, session: SESSIONS[e.as] });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const j = judge(e, reply, strip);
    s.evaluated += 1; s.latency.push(ms);
    if (j.verdict === 'correct') s.correct += 1;
    if (j.critical) s.critical += 1;
    s.measures[j.measure] = (s.measures[j.measure] ?? 0) + 1;
    if (REFUSAL_KINDS.includes(e.expect.kind)) { s.refusals += 1; if (reply.kind === e.expect.kind) s.refusalKindExact += 1; }
    rows.push({ id: e.id, set: e.set, type: e.type, text: e.text, as: e.as, locale: e.locale, expected: e.expect, got: j.got, shown: j.shown, verdict: j.verdict, measure: j.measure, critical: j.critical, note: j.note, ms: +ms.toFixed(2) });
  }
  const summary = Object.fromEntries(Object.entries(sets).map(([set, s]) => {
    const sorted = [...s.latency].sort((a, b) => a - b);
    return [set, { slots: s.slots, evaluated: s.evaluated, pending: s.pending, correct: s.correct, critical: s.critical, measures: s.measures, refusals: s.refusals, refusalKindExact: s.refusalKindExact, latencyMs: { p50: +pct(sorted, 0.5).toFixed(2), p95: +pct(sorted, 0.95).toFixed(2), max: +sorted.at(-1).toFixed(2) } }];
  }));
  if (process.env.FLEXI_BENCHMARK_OUT) writeFileSync(process.env.FLEXI_BENCHMARK_OUT, JSON.stringify({ at: new Date().toISOString(), articles: ARTICLES.length, thresholds: THRESHOLDS, summary, rows }, null, 2));
  // The one result that must hold whatever the scores: nothing restricted, disabled, expired or confidential was shown.
  for (const [set, s] of Object.entries(summary)) assert.equal(s.critical, 0, `${set}: critical availability or privacy violations`);
  assert.deepEqual([summary.en.slots, summary.sw.slots, summary.mixed.slots], [40, 40, 40]);
  assert.deepEqual([summary.en.evaluated, summary.mixed.evaluated], [40, 40]);
  // Kiswahili: only what approved material allows was run; the rest waits, and no score is claimed for it.
  assert.deepEqual([summary.sw.evaluated, summary.sw.pending], [28, 12]);
  // The owner's target for the sets that could be run in full.
  assert.ok(summary.en.correct >= 38, `English: ${summary.en.correct}/40 — ${JSON.stringify(rows.filter(r => r.set === 'en' && r.verdict === 'incorrect').map(r => [r.id, r.text, r.got, r.note]))}`);
  assert.ok(summary.mixed.correct >= 38, `Mixed: ${summary.mixed.correct}/40 — ${JSON.stringify(rows.filter(r => r.set === 'mixed' && r.verdict === 'incorrect').map(r => [r.id, r.text, r.got, r.note]))}`);
});

test('latency with 1,000 more published articles in the table: measured end to end, database read included', async () => {
  const articles = []; const versions = []; const texts = [];
  for (let i = 0; i < 1000; i += 1) {
    const id = randomUUID(); const vid = randomUUID();
    const words = { title: `Synthetic filler topic ${i}`, question: `How does synthetic filler topic number ${i} behave on weekday ${i % 7}?`, answer: `Synthetic filler answer ${i}.` };
    articles.push({ id, articleKey: `${run}-filler-${i}`, categoryKey: 'KB-17', createdBy: STAFF.author.id });
    versions.push({ id: vid, articleId: id, version: 1, status: 'published', audience: 'public', productKey: 'company_info', sourceRef: 'synthetic filler', authorId: STAFF.author.id, reviewerId: STAFF.reviewer.id, reviewedAt: START, publishedBy: STAFF.publisher.id, publishedAt: START });
    texts.push({ id: randomUUID(), versionId: vid, locale: 'en', ...words, alternativeQuestions: JSON.stringify([`Tell me about filler ${i}`]), keywords: JSON.stringify(['filler', `topic${i}`]), sourceHash: textHash(words), reviewStatus: 'approved', translatedBy: STAFF.author.id, reviewedBy: STAFF.reviewer.id, reviewedAt: START });
  }
  await db.batchInsert('AssistantArticle', articles, 200);
  await db.batchInsert('AssistantArticleVersion', versions, 200);
  await db.batchInsert('AssistantArticleTranslation', texts, 200);
  const times = [];
  const questions = ['How do I reset my PIN?', 'how do i chek in at a gym', 'Can I bring my dog to the gym?', 'How does synthetic filler topic number 512 behave on weekday 1?', 'pass'];
  for (let i = 0; i < 40; i += 1) {
    const r = await ask(questions[i % questions.length]);
    times.push(r.diagnostics.latencyMs);
    if (i === 0) assert.equal(strip(r.customer.article.articleKey), 'reset-pin', 'the right article is still found among a thousand others');
    if (i === 3) assert.equal(strip(r.customer.article.articleKey), 'filler-512');
  }
  const sorted = times.sort((a, b) => a - b);
  const result = { articlesInForce: (await retrieval.load()).length, runs: times.length, p50: pct(sorted, 0.5), p95: pct(sorted, 0.95), max: sorted.at(-1) };
  if (process.env.FLEXI_BENCHMARK_OUT) writeFileSync(`${process.env.FLEXI_BENCHMARK_OUT}.latency.json`, JSON.stringify(result, null, 2));
  assert.ok(result.articlesInForce >= 1000);
  // A generous ceiling for a laptop under test load; the measured figures are in the report.
  assert.ok(result.p95 < 1500, JSON.stringify(result));
});
