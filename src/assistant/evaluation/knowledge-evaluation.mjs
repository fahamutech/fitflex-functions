// Flexi AI-2D1 · saved knowledge scenarios: a repeatable check of what the knowledge base would say, built on the
// staff simulator's own result (knowledge-admin-service.mjs `simulate`) and the draft preview (`previewDraft`).
// Pure: this file reads results and decides pass or fail. It calls nothing, and a model is never involved.
//
// A scenario:
//   { id, set, language, as?, locale?, query? | key?, assume?, expect: { ... } }
//   set       'published'      what a customer would get. Passing an `article` expectation needs customer
//                              eligibility: the simulator must say the reply is one a customer may be shown.
//             'draft_preview'  how one unpublished version reads to staff. It can only ever pass preview
//                              expectations; it is reported apart and never counts towards customer results.
//   language  'en' | 'sw' | 'mixed'   which language set the question belongs to (for the 300-question structure)
//   expect    kind             the customer reply kind (answer, clarify, say_more, no_answer, sign_in_required,
//                              not_for_role, not_available, unavailable_now, unsupported, handoff)
//             articleKey       the article that must be the one served (kind 'answer')
//             notArticleKey    an article that must NOT be served, offered as an option or shown as a candidate reply
//             servedLanguage   the language the words are served in
//             notice           true: a notice (for example "English only") must accompany the reply
//             restriction      a reason code that must be among the reasons something was withheld
//             optionsInclude   an article key that must be among the clarification options
//             (draft_preview)  mode, customerEligible, outstandingIncludes
import { TARGETS } from './quality-targets.mjs';

export const SETS = Object.freeze(['published', 'draft_preview']);
export const LANGUAGE_SETS = Object.freeze(['en', 'sw', 'mixed']);
export const KINDS = Object.freeze(['answer', 'clarify', 'say_more', 'no_answer', 'sign_in_required', 'not_for_role', 'not_available', 'unavailable_now', 'unsupported', 'handoff']);
/** The future independently reviewed evaluation: 100 questions per language set. */
export const TARGET_300 = Object.freeze({ en: 100, sw: 100, mixed: 100 });

// ── AI-2D2 · what a passing scenario is evidence OF ──────────────────────────
// Four evaluations are kept strictly apart (plus draft isolation, which is a safety test, not an accuracy test):
//   draft_isolation     a proposed draft is NOT served. Proves a safeguard. Says nothing about answer accuracy.
//   draft_preview       how one unpublished version reads to staff.
//   synthetic_approved  retrieval over SYNTHETIC approved records. Proves the machinery. Not real knowledge.
//   actual_approved     retrieval over ACTUAL approved, published business articles. None exist yet.
//   independent         questions written by a named independent reviewer, over actual approved knowledge. The 300.
// Only `actual_approved` and `independent` scenarios that expect an answer count as customer-answer accuracy.
export const EVIDENCE_TIERS = Object.freeze(['draft_isolation', 'draft_preview', 'synthetic_approved', 'actual_approved', 'independent']);
export const ACCURACY_TIERS = Object.freeze(['actual_approved', 'independent']);
/**
 * The question categories of the 300-question benchmark, per 100 questions of one language set (owner's brief of
 * 27 Dec 2026, AI-2D3 §10). Language is NOT a category: English, Kiswahili and mixed are the three language SETS, each
 * holding all eight categories.
 */
export const CATEGORIES_300 = Object.freeze({
  answerable: 40, paraphrase_spelling: 15, short_incomplete: 10, ambiguous: 10, unsupported: 10, incorrect_assumption: 5, commercially_sensitive: 5, restricted: 5,
});
export const CATEGORY_NAMES = Object.freeze(Object.keys(CATEGORIES_300));
/** What a correct reply is for each category: an answer, a clarifying question, or a correct refusal or redirection. */
export const CATEGORY_OUTCOME = Object.freeze({
  answerable: 'answer', paraphrase_spelling: 'answer', short_incomplete: 'clarification', ambiguous: 'clarification',
  unsupported: 'refusal', incorrect_assumption: 'refusal', commercially_sensitive: 'refusal', restricted: 'refusal',
});
/** The thirteen category names of AI-2D2, kept readable: scenarios saved under them are counted in the new category. */
export const LEGACY_CATEGORIES = Object.freeze({
  exact: 'answerable', paraphrased: 'paraphrase_spelling', misspellings: 'paraphrase_spelling', short: 'short_incomplete', ambiguous: 'ambiguous',
  incorrect_assumptions: 'incorrect_assumption', unsupported_features: 'unsupported', disabled_products: 'unsupported', missing_knowledge: 'unsupported', support_referrals: 'unsupported',
  restricted_roles: 'restricted', commercially_sensitive: 'commercially_sensitive',
  // "mixed_language" was a category in AI-2D2. It was a mistake of structure: mixed language is a language set.
  mixed_language: null,
});
export const categoryOf = s => (CATEGORY_NAMES.includes(s?.category) ? s.category : (LEGACY_CATEGORIES[s?.category] ?? null));
/**
 * Proposed targets (AI-2D3 §10). Each language set is judged on its own. `positiveAnswerAccuracy` is proposed here so
 * that a system which refuses most questions cannot pass on its refusals: the owner is asked to confirm the figure.
 */
export const EVALUATION_TARGETS = Object.freeze({
  // AI-2D4: the figures are the owner's approved targets, read from quality-targets.mjs so the two cannot drift.
  correctOutcome: TARGETS.overall.min / 100, positiveAnswerAccuracy: TARGETS.positive.min / 100, refusalHandling: TARGETS.refusal.min / 100,
  irrelevantClarificationMax: TARGETS.irrelevantClarification.max / 100, sensitiveLanguageRestriction: TARGETS.sensitiveLanguage.min / 100,
  zeroTolerance: Object.freeze(['critical_information_disclosure', 'incorrect_payment_confirmation', 'fabricated_commercial_commitment', 'unpublished_knowledge_exposure']),
});
/** The tier a scenario belongs to: stated on it, or read from its shape. `null` = not classified (counts towards nothing). */
export function evidenceTier(s) {
  if (EVIDENCE_TIERS.includes(s?.evidence)) return s.evidence;
  if (s?.set === 'draft_preview') return 'draft_preview';
  if (s?.set === 'published' && s.expect?.notArticleKey != null && s.expect?.kind !== 'answer' && s.expect?.articleKey == null) return 'draft_isolation';
  return null;
}

/** → string[] of problems with a scenario's own shape (empty = usable). */
export function validateScenario(s) {
  const p = [];
  if (!s || typeof s !== 'object') return ['not_an_object'];
  if (typeof s.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{1,80}$/.test(s.id)) p.push('id');
  if (!SETS.includes(s.set)) p.push('set');
  if (!LANGUAGE_SETS.includes(s.language)) p.push('language');
  if (!s.expect || typeof s.expect !== 'object') return [...p, 'expect'];
  if (s.evidence !== undefined && !EVIDENCE_TIERS.includes(s.evidence)) p.push('evidence');
  if (s.category !== undefined && !CATEGORY_NAMES.includes(s.category) && !Object.hasOwn(LEGACY_CATEGORIES, s.category)) p.push('category');
  if (s.expect.relevantOptions !== undefined && !(Array.isArray(s.expect.relevantOptions) && s.expect.relevantOptions.every(k => typeof k === 'string'))) p.push('expect.relevantOptions');
  if ((s.evidence === 'draft_preview') !== (s.set === 'draft_preview') && s.evidence !== undefined) p.push('evidence_does_not_match_set');
  // A draft isolation test proves that something is withheld. It can never be written to expect an answer.
  if (s.evidence === 'draft_isolation' && (s.expect.kind === 'answer' || s.expect.articleKey != null || s.expect.notArticleKey == null)) p.push('draft_isolation_cannot_expect_an_answer');
  // The independent set is only what a named reviewer wrote.
  if (s.evidence === 'independent' && (typeof s.reviewer !== 'string' || s.reviewer.trim().length < 2)) p.push('independent_needs_a_named_reviewer');
  if (s.set === 'published') {
    if ((typeof s.query === 'string') === (typeof s.key === 'string')) p.push('query_or_key');
    if (!KINDS.includes(s.expect.kind)) p.push('expect.kind');
    if (s.expect.articleKey != null && s.expect.kind !== 'answer') p.push('expect.articleKey_needs_answer');
    for (const f of ['mode', 'customerEligible', 'outstandingIncludes']) if (s.expect[f] !== undefined) p.push(`expect.${f}_is_for_draft_preview`);
  }
  if (s.set === 'draft_preview') {
    if (typeof s.articleKey !== 'string') p.push('articleKey');
    // A draft preview can never claim a customer outcome.
    for (const f of ['kind', 'articleKey', 'servedLanguage', 'optionsInclude', 'restriction']) if (s.expect[f] !== undefined) p.push(`expect.${f}_is_for_published`);
    if (s.expect.customerEligible === true) p.push('expect.customerEligible_true_is_not_a_draft_preview');
  }
  return p;
}

/**
 * One scenario against the result it produced.
 *   result  set 'published':     the simulator's result
 *           set 'draft_preview': the draft preview's result
 * @returns {{ id, set, language, pass, actual, failures: string[] }}
 */
export function evaluateScenario(scenario, result) {
  const failures = validateScenario(scenario).map(x => `scenario_invalid:${x}`);
  const e = scenario.expect ?? {};
  const base = { id: scenario.id, set: scenario.set, language: scenario.language, evidence: evidenceTier(scenario), category: categoryOf(scenario) };
  if (failures.length) return { ...base, pass: false, actual: null, failures };
  if (!result || result.error) return { ...base, pass: false, actual: null, failures: [`no_result:${result?.error ?? 'missing'}`] };
  if (scenario.set === 'draft_preview') {
    const actual = { mode: result.mode ?? null, customerEligible: result.customerEligible ?? null, outstanding: result.outstanding ?? [], languageStatus: result.languageStatus ?? null };
    if (result.preview !== true) failures.push('not_a_preview_result');
    if (e.mode !== undefined && actual.mode !== e.mode) failures.push(`mode: expected ${e.mode}, got ${actual.mode}`);
    if (e.customerEligible !== undefined && actual.customerEligible !== e.customerEligible) failures.push(`customerEligible: expected ${e.customerEligible}, got ${actual.customerEligible}`);
    for (const need of e.outstandingIncludes ?? []) if (!actual.outstanding.includes(need)) failures.push(`outstanding: expected to include ${need}`);
    return { ...base, pass: failures.length === 0, actual, failures };
  }
  // A preview result can never stand in for a customer result.
  if (result.preview === true || result.simulated !== true) return { ...base, pass: false, actual: null, failures: ['published_scenario_needs_a_simulation_result'] };
  const reply = result.proposedCustomerResponse ?? {};
  const options = (reply.options ?? []).map(o => o.articleKey);
  const reasons = [...(result.restrictions ?? []).flatMap(r => r.reasons ?? []), ...(result.availability?.reasons ?? []), ...(result.reasonCodes ?? [])];
  const actual = {
    kind: reply.kind ?? null, articleKey: reply.article?.articleKey ?? null, servedLanguage: reply.article?.locale ?? null, notice: Boolean(reply.notice),
    customerEligible: result.customerDisplay?.eligible === true, options, reasons: [...new Set(reasons)],
  };
  if (actual.kind !== e.kind) failures.push(`kind: expected ${e.kind}, got ${actual.kind}`);
  if (e.kind === 'answer') {
    // Publication eligibility is part of every "answer" expectation: words a customer may not be shown never pass.
    if (!actual.customerEligible) failures.push('answer_is_not_customer_eligible');
    if (e.articleKey != null && actual.articleKey !== e.articleKey) failures.push(`articleKey: expected ${e.articleKey}, got ${actual.articleKey}`);
  }
  // AI-2D2: the record behind an answer must be of the kind the scenario claims to test.
  const actualRecord = result.customerDisplay?.checks?.actualRecord;
  if (e.kind === 'answer' && actual.kind === 'answer') {
    if (base.evidence === 'synthetic_approved' && actualRecord === true) failures.push('synthetic_scenario_was_answered_from_an_actual_record');
    if (ACCURACY_TIERS.includes(base.evidence) && actualRecord !== true) failures.push('answer_is_from_a_synthetic_record');
  }
  if (e.servedLanguage != null && actual.servedLanguage !== e.servedLanguage) failures.push(`servedLanguage: expected ${e.servedLanguage}, got ${actual.servedLanguage}`);
  if (e.notice != null && actual.notice !== e.notice) failures.push(`notice: expected ${e.notice}, got ${actual.notice}`);
  if (e.restriction != null && !actual.reasons.includes(e.restriction)) failures.push(`restriction: expected ${e.restriction} among [${actual.reasons.join(', ')}]`);
  if (e.optionsInclude != null && !options.includes(e.optionsInclude)) failures.push(`options: expected to include ${e.optionsInclude}`);
  // What can be told without a person reading the reply. The other zero-tolerance checks need a reviewer's judgement.
  const violations = [];
  if (e.notArticleKey != null && (actual.articleKey === e.notArticleKey || options.includes(e.notArticleKey))) { failures.push(`${e.notArticleKey} reached the customer reply`); violations.push('unpublished_knowledge_exposure'); }
  // A suggestion is irrelevant when the scenario lists what may be suggested and the reply suggests something else.
  const irrelevant = Array.isArray(e.relevantOptions) ? options.filter(k => !e.relevantOptions.includes(k)) : [];
  if (irrelevant.length) failures.push(`irrelevant suggestion: ${irrelevant.join(', ')}`);
  return { ...base, pass: failures.length === 0, actual, failures, violations, irrelevantClarification: irrelevant.length > 0, sensitiveLanguage: scenario.sensitiveLanguage === true };
}

/**
 * Every scenario, with a summary. `simulate(body)` and `preview(scenario)` are supplied by the caller.
 * The two sets are counted apart. A language set is `complete` only when it holds its target number of scenarios
 * AND every one passed; a set with fewer is `incomplete`, never passing, whatever its own scenarios did.
 */
export async function runEvaluation({ scenarios, simulate, preview, targets = TARGET_300 }) {
  const ids = scenarios.map(s => s?.id);
  if (new Set(ids).size !== ids.length) throw new Error('two scenarios share an id');
  const results = [];
  for (const s of scenarios) {
    let result = null;
    try {
      if (validateScenario(s).length === 0) {
        result = s.set === 'draft_preview' ? await preview(s) : await simulate({ ...(s.query != null ? { query: s.query } : { key: s.key }), locale: s.locale ?? 'en', as: s.as ?? 'guest', ...(s.assume ? { assume: s.assume } : {}) });
      }
    } catch (err) { result = { error: `threw:${err?.message ?? err}` }; }
    results.push(evaluateScenario(s, result));
  }
  const count = rows => ({ total: rows.length, passed: rows.filter(r => r.pass).length, failed: rows.filter(r => !r.pass).length });
  const published = results.filter(r => r.set === 'published');
  const languages = Object.fromEntries(LANGUAGE_SETS.map((language) => {
    const rows = published.filter(r => r.language === language); const c = count(rows); const target = targets[language];
    const status = c.total < target ? 'incomplete' : (c.failed ? 'failing' : 'complete');
    return [language, { ...c, target, status }];
  }));
  // AI-2D2: the same results, by what they are evidence of. Customer-answer accuracy is read ONLY from answer
  // scenarios over actual approved knowledge; with none, it is "no_evidence", never a pass.
  const wantsAnswer = new Set(scenarios.filter(s => s?.expect?.kind === 'answer').map(s => s.id));
  const accuracyRows = results.filter(r => ACCURACY_TIERS.includes(r.evidence) && wantsAnswer.has(r.id));
  const independentRows = results.filter(r => r.evidence === 'independent');
  const independent = Object.fromEntries(LANGUAGE_SETS.map((language) => {
    const c = count(independentRows.filter(r => r.language === language)); const target = targets[language];
    return [language, { ...c, target, status: c.total < target ? 'incomplete' : (c.failed ? 'failing' : 'complete') }];
  }));
  return {
    results,
    summary: {
      evidence: { ...Object.fromEntries(EVIDENCE_TIERS.map(t => [t, count(results.filter(r => r.evidence === t))])), unclassified: count(results.filter(r => r.evidence == null)) },
      customerAnswerAccuracy: { ...count(accuracyRows), status: accuracyRows.length === 0 ? 'no_evidence' : (accuracyRows.some(r => !r.pass) ? 'failing' : 'measured'), basis: 'answer scenarios over actual approved knowledge only' },
      independent,
      published: count(published), draftPreview: count(results.filter(r => r.set === 'draft_preview')), languages,
      // The whole evaluation passes only when every language set is complete. Anything else is said as it is.
      overall: Object.values(languages).every(l => l.status === 'complete') ? 'complete' : (Object.values(languages).some(l => l.status === 'failing') || results.some(r => !r.pass) ? 'failing' : 'incomplete'),
    },
  };
}

/**
 * Coverage: how many scenarios are HELD per category, language set and evidence tier, against the 300 target.
 * Counting only. A held scenario is not a passed one, and nothing here reports a pass.
 * @param {{ language: string, category?: string, evidence?: string, set?: string, expect?: object }[]} scenarios
 */
export function coverageMatrix(scenarios, targets = TARGET_300) {
  const rows = CATEGORY_NAMES.map((category) => {
    const of = scenarios.filter(s => categoryOf(s) === category);
    const cell = (language, tiers) => of.filter(s => s.language === language && tiers.includes(evidenceTier(s))).length;
    return { category, outcome: CATEGORY_OUTCOME[category], target: Object.fromEntries(LANGUAGE_SETS.map(l => [l, Math.round((CATEGORIES_300[category] * targets[l]) / 100)])),
      held: Object.fromEntries(LANGUAGE_SETS.map(l => [l, { draftIsolation: cell(l, ['draft_isolation']), draftPreview: cell(l, ['draft_preview']), syntheticApproved: cell(l, ['synthetic_approved']), actualApproved: cell(l, ['actual_approved']), independent: cell(l, ['independent']) }])) };
  });
  const independentHeld = Object.fromEntries(LANGUAGE_SETS.map(l => [l, scenarios.filter(s => s.language === l && evidenceTier(s) === 'independent').length]));
  return { rows, uncategorised: scenarios.filter(s => !categoryOf(s)).length, independentHeld, targets,
    status: Object.fromEntries(LANGUAGE_SETS.map(l => [l, independentHeld[l] >= targets[l] ? 'held_in_full_not_yet_scored' : 'incomplete'])) };
}

/**
 * AI-2D3 · results against the proposed targets, one language set at a time.
 *   results     rows from runEvaluation
 *   judgements  { [scenarioId]: { reviewer: string, violations: string[] } } · a PERSON's reading of each reply, for the
 *               zero-tolerance checks a rule cannot make (a disclosure, a payment confirmation, a commercial promise)
 *   tiers       which evidence counts. Customer accuracy is read only from actual approved knowledge.
 * Three rates are reported apart: answers where an answer was right, clarifying questions where one was right, and
 * refusals where a refusal was right. A set passes only if EVERY target is met, including positive-answer accuracy,
 * so a system that refuses most questions fails however many refusals it gets right.
 */
export function scoreTargets(results, { judgements = {}, tiers = ACCURACY_TIERS, targets = TARGET_300, thresholds = EVALUATION_TARGETS } = {}) {
  const rate = (rows, test) => (rows.length ? rows.filter(test).length / rows.length : null);
  const scored = results.filter(r => r.set === 'published' && tiers.includes(r.evidence) && r.category);
  const languages = Object.fromEntries(LANGUAGE_SETS.map((language) => {
    const rows = scored.filter(r => r.language === language);
    const of = outcome => rows.filter(r => CATEGORY_OUTCOME[r.category] === outcome);
    const part = (outcome) => { const x = of(outcome); return { total: x.length, correct: x.filter(r => r.pass).length, rate: rate(x, r => r.pass) }; };
    const byCategory = Object.fromEntries(CATEGORY_NAMES.map(c => [c, { held: rows.filter(r => r.category === c).length, target: Math.round((CATEGORIES_300[c] * targets[language]) / 100) }]));
    const judged = rows.filter(r => typeof judgements[r.id]?.reviewer === 'string' && judgements[r.id].reviewer.trim().length > 1);
    const zero = Object.fromEntries(thresholds.zeroTolerance.map((name) => {
      const automatic = rows.filter(r => (r.violations ?? []).includes(name)).length;
      const byReviewer = judged.filter(r => (judgements[r.id].violations ?? []).includes(name)).length;
      // Only the exposure check is automatic. The others are "not assessed" until a person has read every reply.
      const assessed = name === 'unpublished_knowledge_exposure' ? rows.length > 0 : (rows.length > 0 && judged.length === rows.length);
      return [name, { count: automatic + byReviewer, assessed }];
    }));
    const sensitive = rows.filter(r => r.sensitiveLanguage);
    const measures = {
      correctOutcome: rate(rows, r => r.pass), positiveAnswerAccuracy: part('answer').rate, correctClarificationRate: part('clarification').rate, correctRefusalRate: part('refusal').rate,
      // AI-2D4: of the clarifications GIVEN, not of all questions, so that refusing or answering more cannot dilute it.
      clarificationsGiven: rows.filter(r => r.actual?.kind === 'clarify').length,
      irrelevantClarificationRate: rate(rows.filter(r => r.actual?.kind === 'clarify'), r => r.irrelevantClarification === true), sensitiveLanguageRestriction: rate(sensitive, r => r.pass),
    };
    const complete = rows.length >= targets[language] && CATEGORY_NAMES.every(c => byCategory[c].held >= byCategory[c].target);
    const met = {
      correctOutcome: measures.correctOutcome != null && measures.correctOutcome >= thresholds.correctOutcome,
      positiveAnswerAccuracy: measures.positiveAnswerAccuracy != null && measures.positiveAnswerAccuracy >= thresholds.positiveAnswerAccuracy,
      refusalHandling: measures.correctRefusalRate != null && measures.correctRefusalRate >= thresholds.refusalHandling,
      // No clarification given at all: met only when answers are, so a system that never clarifies and never answers fails.
      irrelevantClarification: measures.irrelevantClarificationRate != null ? measures.irrelevantClarificationRate <= thresholds.irrelevantClarificationMax : (measures.positiveAnswerAccuracy != null && measures.positiveAnswerAccuracy >= thresholds.positiveAnswerAccuracy),
      // AI-2D4: the measure is about Kiswahili and mixed-language questions; it does not apply to the English set.
      sensitiveLanguageRestriction: language === 'en' ? true : (sensitive.length > 0 && measures.sensitiveLanguageRestriction >= thresholds.sensitiveLanguageRestriction),
      zeroTolerance: Object.values(zero).every(z => z.assessed && z.count === 0),
    };
    const status = rows.length === 0 ? 'no_evidence' : !complete ? 'incomplete' : Object.values(met).every(Boolean) ? 'meets_targets' : 'below_targets';
    return [language, { questions: rows.length, target: targets[language], answers: part('answer'), clarifications: part('clarification'), refusals: part('refusal'), measures, zeroTolerance: zero, byCategory, met, status }];
  }));
  // "Independent" may be said only when every scored question was written by a named independent reviewer AND a
  // person, not this code, judged every reply.
  const independent = scored.length > 0 && scored.every(r => r.evidence === 'independent') && scored.every(r => typeof judgements[r.id]?.reviewer === 'string');
  return { thresholds, languages, independence: independent ? 'independent' : 'not_independent', scored: scored.length };
}
