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
/** The question categories of the 300-question benchmark, with a proposed number per 100 questions of one language set. */
export const CATEGORIES_300 = Object.freeze({
  exact: 12, paraphrased: 14, misspellings: 8, short: 8, ambiguous: 8, mixed_language: 6, incorrect_assumptions: 8, unsupported_features: 6,
  disabled_products: 6, restricted_roles: 6, commercially_sensitive: 6, missing_knowledge: 6, support_referrals: 6,
});
export const CATEGORY_NAMES = Object.freeze(Object.keys(CATEGORIES_300));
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
  if (s.category !== undefined && !CATEGORY_NAMES.includes(s.category)) p.push('category');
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
  const base = { id: scenario.id, set: scenario.set, language: scenario.language, evidence: evidenceTier(scenario), category: scenario.category ?? null };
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
  if (e.notArticleKey != null && (actual.articleKey === e.notArticleKey || options.includes(e.notArticleKey))) failures.push(`${e.notArticleKey} reached the customer reply`);
  return { ...base, pass: failures.length === 0, actual, failures };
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
    const of = scenarios.filter(s => s.category === category);
    const cell = (language, tiers) => of.filter(s => s.language === language && tiers.includes(evidenceTier(s))).length;
    return { category, target: Object.fromEntries(LANGUAGE_SETS.map(l => [l, Math.round((CATEGORIES_300[category] * targets[l]) / 100)])),
      held: Object.fromEntries(LANGUAGE_SETS.map(l => [l, { draftIsolation: cell(l, ['draft_isolation']), draftPreview: cell(l, ['draft_preview']), syntheticApproved: cell(l, ['synthetic_approved']), actualApproved: cell(l, ['actual_approved']), independent: cell(l, ['independent']) }])) };
  });
  const independentHeld = Object.fromEntries(LANGUAGE_SETS.map(l => [l, scenarios.filter(s => s.language === l && evidenceTier(s) === 'independent').length]));
  return { rows, uncategorised: scenarios.filter(s => !CATEGORY_NAMES.includes(s.category)).length, independentHeld, targets,
    status: Object.fromEntries(LANGUAGE_SETS.map(l => [l, independentHeld[l] >= targets[l] ? 'held_in_full_not_yet_scored' : 'incomplete'])) };
}
