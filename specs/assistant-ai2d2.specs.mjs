// Flexi AI-2D2 · the corrections the owner asked for after AI-2D1: what "customer eligible" means (§4.1), the
// conservative fallback replies (§4.3) and the reconciled planning inventory (§3). Pure rules: no database, no HTTP.
// The database-backed counts are covered in assistant-ai2c-backend and assistant-ai2d1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { CUSTOMER_CHANNEL, ELIGIBILITY_CLASSES, classifyEligibility } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { customerReply, KNOWLEDGE_COPY, SW_PENDING } from '../src/assistant/knowledge/knowledge-copy.mjs';
import { isPaymentQuestion } from '../src/assistant/knowledge/retrieval-rules.mjs';
import { COPY } from '../src/assistant/copy.mjs';

const INVENTORY = createRequire(import.meta.url)('../src/assistant/planning/faq-inventory.json').items;

test('there is no customer channel, so nothing can be customer-eligible today', () => {
  assert.deepEqual(CUSTOMER_CHANNEL, { available: false, reason: 'no_customer_channel' });
  assert.ok(Object.isFrozen(CUSTOMER_CHANNEL));
  for (const answered of [true, false]) for (const hasSubject of [true, false]) for (const synthetic of [true, false]) for (const assumed of [true, false]) {
    const r = classifyEligibility({ answered, hasSubject, synthetic, assumed, channelAvailable: CUSTOMER_CHANNEL.available });
    assert.ok(ELIGIBILITY_CLASSES.includes(r.classification));
    assert.equal(r.actualCustomerEligible, false, JSON.stringify({ answered, hasSubject, synthetic, assumed }));
    assert.notEqual(r.classification, 'customer_eligible');
  }
});

test('classification: synthetic records and simulation overrides are never "customer eligible", even with a channel', () => {
  const c = f => classifyEligibility({ hasSubject: true, channelAvailable: true, ...f }).classification;
  assert.equal(c({ answered: true, synthetic: true, assumed: false }), 'simulation_only');
  assert.equal(c({ answered: false, synthetic: true, assumed: false }), 'simulation_only');
  assert.equal(c({ answered: true, synthetic: false, assumed: true }), 'eligible_under_simulated_conditions');
  assert.equal(c({ answered: false, synthetic: false, assumed: false }), 'approved_but_restricted');
  assert.equal(c({ answered: false, synthetic: false, assumed: true }), 'approved_but_restricted');
  // Only an actual record, served under real conditions, with a channel.
  assert.equal(c({ answered: true, synthetic: false, assumed: false }), 'customer_eligible');
  assert.equal(classifyEligibility({ answered: true, hasSubject: true, synthetic: false, assumed: false, channelAvailable: false }).classification, 'approved_but_restricted');
  assert.equal(classifyEligibility({ answered: false, hasSubject: false, synthetic: false, assumed: false, channelAvailable: true }).classification, 'not_an_answer');
  assert.deepEqual(classifyEligibility({ answered: true, hasSubject: true, synthetic: true, assumed: true, channelAvailable: false }).checks,
    { servedByKnowledgeRules: true, actualRecord: false, realConditions: false, customerChannel: false });
});

test('payment questions are recognised by their words, in English and Kiswahili, and other questions are not', () => {
  for (const q of ['I paid but my pass is not active', 'Where is my refund?', 'My payment is pending', 'Money was deducted twice', 'Nimelipa lakini sijapata pasi', 'malipo yangu'])
    assert.equal(isPaymentQuestion(q), true, q);
  for (const q of ['How do I find a gym?', 'What is FitFlex?', 'paper', 'repaid?', '', null]) assert.equal(isPaymentQuestion(q), false, String(q));
});

test('payment fallback: no status, no timeline, no promise, never "pay again"; support is the one next step', () => {
  for (const kind of ['no_answer', 'not_available', 'unavailable_now']) {
    const r = customerReply({ kind, locale: 'en', topic: 'payment' });
    assert.deepEqual([r.kind, r.actions, r.article, r.options], [kind, ['support'], null, []]);
    assert.equal(r.text, KNOWLEDGE_COPY.paymentCare.en);
    assert.match(r.text, /do not pay again/);
    assert.doesNotMatch(r.text, /\b(successful|failed|pending|refunded|received|confirmed|within|hours?|days?|minutes?|will be|we will|guarantee)\b/i);
    assert.doesNotMatch(r.text, /try again|pay once more|send (it|the payment) again/i);
    assert.ok(customerReply({ kind, locale: 'sw', topic: 'payment' }).text.startsWith(SW_PENDING), 'no Kiswahili is invented: a marked placeholder');
  }
  // The topic never changes a reply that is about who is asking, and is ignored on an answer.
  assert.equal(customerReply({ kind: 'sign_in_required', locale: 'en', topic: 'payment' }).text, KNOWLEDGE_COPY.signIn.en);
  assert.equal(customerReply({ kind: 'not_for_role', locale: 'en', topic: 'payment' }).text, KNOWLEDGE_COPY.notForRole.en);
});

test('a known service that is not on offer gets a next step; a protected one gets the neutral reply that confirms nothing', () => {
  const off = customerReply({ kind: 'not_available', locale: 'en' });
  assert.equal(off.text, `${COPY.unavailable.en} ${COPY.support.en}`);
  assert.deepEqual(off.actions, ['support']);
  // Kiswahili here is two sentences that were already written for AI-1, joined; nothing new is authored.
  assert.equal(customerReply({ kind: 'not_available', locale: 'sw' }).text, `${COPY.unavailable.sw} ${COPY.support.sw}`);
  assert.ok(!customerReply({ kind: 'not_available', locale: 'sw' }).text.includes(SW_PENDING));
  // Confidential, unpublished, unknown: exactly the reply for "nothing found". Its existence is not confirmed.
  const neutral = customerReply({ kind: 'no_answer', locale: 'en' });
  assert.equal(neutral.text, COPY.noInformation.en);
  assert.doesNotMatch(neutral.text, /available|restricted|confidential|internal|permission|access/i);
});

test('the planning inventory reconciles: batch 1 was 31 ready and 69 blocked; with the 12 Wave 1 releases it is 43 and 57, history kept', () => {
  const n = t => INVENTORY.filter(t).length;
  assert.deepEqual([INVENTORY.length, n(i => i.readiness === 'ready_to_draft'), n(i => i.readiness === 'blocked')], [100, 43, 57]);
  // Batch 1, read from the history: undo the Wave 1 releases (AI-2D3) and it is 31 and 69 again.
  const released = INVENTORY.filter(i => i.statusHistory?.at(-1)?.to === 'ready_to_draft');
  assert.deepEqual([released.length, 43 - released.length, 57 + released.length], [12, 31, 69]);
  for (const i of released) assert.deepEqual([i.decisionWave, i.statusHistory.at(-1).decidedBy], [1, 'Product owner'], i.articleKey);
  const returned = INVENTORY.filter(i => i.statusHistory?.[0]?.to === 'blocked');
  assert.deepEqual(returned.map(i => i.articleKey).sort(), ['checkin-visit-not-counted', 'owner-own-passes', 'payment-receipt', 'report-problem-gym', 'vendor-statement']);
  for (const i of returned) {
    const again = i.articleKey === 'report-problem-gym'; // returned to blocked, then released by the KD-18 direction
    assert.deepEqual([i.originalReadiness, i.readiness, i.statusHistory.length], ['ready_to_draft', again ? 'ready_to_draft' : 'blocked', again ? 2 : 1], i.articleKey);
    const h = i.statusHistory[0];
    assert.deepEqual([h.from, h.to, h.decidedBy, h.date], ['ready_to_draft', 'blocked', 'Product owner', '2026-12-27']);
    assert.match(h.decision, /^KD-\d\d$/); assert.ok(h.reason.length > 20 && i.missingDecision.length > 20);
  }
  assert.equal(n(i => (i.originalReadiness ?? i.readiness) === 'ready_to_draft'), 36, 'the first plan is still readable from the data');
});

// ── evaluation: four kinds of evidence, never mixed (§10) ────────────────────
import { CATEGORIES_300, CATEGORY_NAMES, EVIDENCE_TIERS, coverageMatrix, evaluateScenario, evidenceTier, runEvaluation, validateScenario } from '../src/assistant/evaluation/knowledge-evaluation.mjs';
import { ENQUIRIES } from './support/assistant-ai2b-benchmark.mjs';

const SAVED = createRequire(import.meta.url)('../src/assistant/evaluation/saved-scenarios-batch-1.json');
const simResult = ({ kind = 'answer', key = 'k', actualRecord, served = true }) => ({
  simulated: true, proposedCustomerResponse: { kind, article: kind === 'answer' ? { articleKey: key, locale: 'en' } : null, options: [] }, restrictions: [], reasonCodes: [],
  customerDisplay: { eligible: served, kind, checks: { servedByKnowledgeRules: served, actualRecord, realConditions: true, customerChannel: false } },
});

test('evaluation: the 300-question structure has the eight categories of AI-2D3, 100 per language set', () => {
  assert.deepEqual(CATEGORIES_300, { answerable: 40, paraphrase_spelling: 15, short_incomplete: 10, ambiguous: 10, unsupported: 10, incorrect_assumption: 5, commercially_sensitive: 5, restricted: 5 });
  assert.equal(CATEGORY_NAMES.length, 8);
  assert.equal(Object.values(CATEGORIES_300).reduce((a, b) => a + b, 0), 100);
  assert.deepEqual(EVIDENCE_TIERS, ['draft_isolation', 'draft_preview', 'synthetic_approved', 'actual_approved', 'independent']);
  assert.deepEqual(SAVED.future300.categories, CATEGORIES_300);
});

test('evaluation: a passing draft isolation test is never customer-answer accuracy, and cannot be written to expect an answer', async () => {
  assert.deepEqual([...new Set(SAVED.scenarios.map(evidenceTier))].sort(), ['draft_isolation', 'draft_preview']);
  const iso = { id: 'iso.1', set: 'published', language: 'en', evidence: 'draft_isolation', category: 'exact', query: 'What is FitFlex?', expect: { kind: 'no_answer', notArticleKey: 'what-is-fitflex' } };
  const out = await runEvaluation({ scenarios: [iso], simulate: async () => simResult({ kind: 'no_answer', served: false }), preview: async () => null });
  assert.equal(out.results[0].pass, true);
  assert.deepEqual([out.summary.evidence.draft_isolation.passed, out.summary.customerAnswerAccuracy.total, out.summary.customerAnswerAccuracy.status], [1, 0, 'no_evidence']);
  assert.deepEqual(validateScenario({ ...iso, expect: { kind: 'answer', articleKey: 'what-is-fitflex' } }), ['draft_isolation_cannot_expect_an_answer']);
  assert.deepEqual(validateScenario({ ...iso, evidence: 'draft_preview' }), ['evidence_does_not_match_set']);
  assert.deepEqual(validateScenario({ ...iso, category: 'easy' }), ['category']);
});

test('evaluation: synthetic and actual approved knowledge are scored apart; a synthetic answer never passes an actual-knowledge scenario', async () => {
  const syn = { id: 'syn.1', set: 'published', language: 'en', evidence: 'synthetic_approved', category: 'exact', query: 'q', expect: { kind: 'answer', articleKey: 'k' } };
  const act = { ...syn, id: 'act.1', evidence: 'actual_approved' };
  assert.deepEqual(evaluateScenario(syn, simResult({ actualRecord: false })).failures, []);
  assert.deepEqual(evaluateScenario(syn, simResult({ actualRecord: true })).failures, ['synthetic_scenario_was_answered_from_an_actual_record']);
  assert.deepEqual(evaluateScenario(act, simResult({ actualRecord: false })).failures, ['answer_is_from_a_synthetic_record']);
  assert.deepEqual(evaluateScenario(act, simResult({ actualRecord: true })).failures, []);
  const out = await runEvaluation({ scenarios: [syn, act], simulate: async b => simResult({ actualRecord: false }), preview: async () => null });
  // The synthetic pass is counted as synthetic; accuracy is read from the actual-knowledge scenario alone, and it failed.
  assert.deepEqual([out.summary.evidence.synthetic_approved.passed, out.summary.customerAnswerAccuracy.total, out.summary.customerAnswerAccuracy.passed, out.summary.customerAnswerAccuracy.status], [1, 1, 0, 'failing']);
});

test('evaluation: the independent set needs a named reviewer, and an incomplete language set is never complete', async () => {
  const ind = { id: 'ind.1', set: 'published', language: 'sw', evidence: 'independent', category: 'short', query: 'q', expect: { kind: 'answer', articleKey: 'k' } };
  assert.deepEqual(validateScenario(ind), ['independent_needs_a_named_reviewer']);
  const named = { ...ind, reviewer: 'Named reviewer' };
  assert.deepEqual(validateScenario(named), []);
  const out = await runEvaluation({ scenarios: [named], simulate: async () => simResult({ actualRecord: true }), preview: async () => null });
  assert.deepEqual(out.summary.independent.sw, { total: 1, passed: 1, failed: 0, target: 100, status: 'incomplete' });
  assert.deepEqual([out.summary.independent.en.status, out.summary.independent.mixed.status, out.summary.overall], ['incomplete', 'incomplete', 'incomplete']);
});

test('evaluation coverage: the 120 benchmark and the 62 saved scenarios are preserved and counted as what they are', () => {
  assert.equal(ENQUIRIES.length, 120);
  assert.equal(SAVED.scenarios.length, 62);
  const m = coverageMatrix(SAVED.scenarios);
  assert.deepEqual(m.independentHeld, { en: 0, sw: 0, mixed: 0 });
  assert.deepEqual(m.status, { en: 'incomplete', sw: 'incomplete', mixed: 'incomplete' });
  // Saved under the AI-2D2 name "exact"; counted in the AI-2D3 category "answerable".
  const exact = m.rows.find(r => r.category === 'answerable');
  assert.deepEqual([exact.held.en.draftIsolation, exact.held.en.draftPreview, exact.held.en.actualApproved, exact.held.en.independent, exact.target.en, m.uncategorised], [31, 31, 0, 0, 40, 0]);
  assert.equal(m.rows.reduce((n, r) => n + r.target.sw, 0), 100);
});

// ── the prepared documents are what their generators produce today ───────────
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('AI-2D2 documents are current: review pack, decision sheets, product matrix, Kiswahili pack and coverage matrix', () => {
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  for (const py of ['build-knowledge-revision', 'build-ai2d2-decision-sheets', 'build-ai2d2-product-matrix']) execFileSync('python3', [`scripts/assistant/${py}.py`, '--check'], { cwd });
  for (const js of ['src/assistant/planning/build-kiswahili-review-pack.mjs', 'src/assistant/evaluation/build-coverage-matrix.mjs']) execFileSync('node', [js, '--check'], { cwd });
});
