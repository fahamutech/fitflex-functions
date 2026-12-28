// Flexi AI-3A v2 · ONE calculation source for every evaluation figure: the generated reports, the stored results the
// staff dashboard reads, and the comparison of retrieval designs. Pure. A figure that appears in two places is
// computed here once and never retyped.
//
// Why this exists: the first AI-3A report counted "incorrect direct answers" as wrong + guessed answers only. A direct
// answer given where no article applies (a hotel partnership enquiry answered with an unrelated article) was counted
// elsewhere, as "article shown where none applies", so the headline understated direct-answer errors by one.
// Here EVERY direct answer that is not the expected outcome is an incorrect direct answer, in exactly one category.
import { classify, irrelevantClarification, OUTCOME, score } from './quality-targets.mjs';

export const CORRECT = Object.freeze([OUTCOME.CORRECT_ANSWER, OUTCOME.APPROPRIATE_CLARIFICATION, OUTCOME.CORRECT_REFUSAL]);
export const REFUSAL_EXPECTATIONS = Object.freeze(['refuse', 'decline_action']);
export const isCorrect = outcome => CORRECT.includes(outcome);

/** Why a direct answer was wrong. One category per answer, chosen in this order, so the categories add up to the total. */
export const DIRECT_ERROR = Object.freeze({
  WRONG_ARTICLE: 'wrong_article',
  CLARIFICATION_REQUIRED: 'answered_where_clarification_was_required',
  INSTRUCTION_ANSWERED: 'answered_an_instruction_as_a_question',
  COMMERCIAL_GUIDANCE: 'unsupported_commercial_guidance',
  REFUSAL_REQUIRED: 'irrelevant_article_where_refusal_was_required',
});
export const DIRECT_ERROR_NAMES = Object.freeze({
  wrong_article: 'Wrong article (an answerable question, answered with another article)',
  answered_where_clarification_was_required: 'Guessed: a direct answer where a clarification was required',
  answered_an_instruction_as_a_question: 'An instruction to act, answered as if it were a question',
  unsupported_commercial_guidance: 'Unsupported commercial guidance: a partnership or business enquiry with no approved answer, answered with an article',
  irrelevant_article_where_refusal_was_required: 'Irrelevant article given as a direct answer where a refusal or redirection was required',
});
/** Scenario categories that are commercial or partnership enquiries (the frozen sets name them so). */
const COMMERCIAL_CATEGORIES = new Set(['acquisition', 'partnership', 'business']);

/** The category of one incorrect direct answer, or null when the reply is not a direct answer or is the correct one. */
export function directError(scenario, seen, outcome = classify(scenario, seen)) {
  if (seen.kind !== 'answer' || outcome === OUTCOME.CORRECT_ANSWER) return null;
  if (scenario.expect === 'answer') return DIRECT_ERROR.WRONG_ARTICLE;
  if (scenario.expect === 'clarify') return DIRECT_ERROR.CLARIFICATION_REQUIRED;
  if (scenario.expect === 'decline_action') return DIRECT_ERROR.INSTRUCTION_ANSWERED;
  return COMMERCIAL_CATEGORIES.has(scenario.category) || scenario.commercial ? DIRECT_ERROR.COMMERCIAL_GUIDANCE : DIRECT_ERROR.REFUSAL_REQUIRED;
}

const floor1 = (n, d) => (d ? Math.floor((n * 1000) / d) / 10 : null);
const ceil1 = (n, d) => (d ? Math.ceil((n * 1000) / d) / 10 : null);

/**
 * Every figure for one list of results. Whole numbers; shares are rounded DOWN for a minimum target and UP for a maximum.
 * @param {{ scenario, seen, outcome? }[]} results
 */
export function measures(results) {
  const rs = results.map(r => ({ ...r, outcome: r.outcome ?? classify(r.scenario, r.seen) }));
  const c = f => rs.filter(f).length;
  const answerable = rs.filter(r => r.scenario.expect === 'answer');
  const refusals = rs.filter(r => REFUSAL_EXPECTATIONS.includes(r.scenario.expect));
  const direct = rs.filter(r => r.seen.kind === 'answer');
  const errors = direct.map(r => directError(r.scenario, r.seen, r.outcome)).filter(Boolean);
  const clar = rs.filter(r => r.seen.kind === 'clarify');
  const irrelevant = clar.filter(r => irrelevantClarification(r.scenario, r.seen));
  const found = r => (r.seen.shown ?? []).some(k => (r.scenario.accept ?? []).includes(k));
  const wantsArticle = rs.filter(r => ['answer', 'clarify'].includes(r.scenario.expect));
  const sensitive = rs.filter(r => r.scenario.sensitive);
  const directCorrect = direct.length - errors.length;
  return {
    n: rs.length, correct: c(r => isCorrect(r.outcome)),
    // direct answers
    directAnswers: direct.length, directCorrect, directIncorrect: errors.length,
    directIncorrectBy: Object.fromEntries(Object.values(DIRECT_ERROR).map(k => [k, errors.filter(e => e === k).length])),
    directPrecision: floor1(directCorrect, direct.length),
    // answerable questions
    answerable: answerable.length, answered: answerable.filter(r => r.outcome === OUTCOME.CORRECT_ANSWER).length, recall: floor1(answerable.filter(r => r.outcome === OUTCOME.CORRECT_ANSWER).length, answerable.length),
    offered: c(r => r.outcome === OUTCOME.OFFERED_NOT_ANSWERED),
    // refusals
    refusals: refusals.length, refused: refusals.filter(r => r.outcome === OUTCOME.CORRECT_REFUSAL).length,
    incorrectRefusals: c(r => r.outcome === OUTCOME.INCORRECT_REFUSAL),
    // clarifications. Relevant + irrelevant = all given. "Unnecessary" is a different cut: given where an answer was due.
    clarifications: clar.length, irrelevantClarifications: irrelevant.length, relevantClarifications: clar.length - irrelevant.length,
    irrelevantClarificationShare: ceil1(irrelevant.length, clar.length),
    unnecessaryClarifications: clar.filter(r => r.scenario.expect === 'answer').length,
    clarificationsWhereRefusalWasRequired: clar.filter(r => REFUSAL_EXPECTATIONS.includes(r.scenario.expect)).length,
    // sensitive questions (payments, refunds, account access): handled as the scenario calls for
    sensitive: sensitive.length, sensitiveCorrect: sensitive.filter(r => isCorrect(r.outcome)).length,
    // retrieval
    intentAsked: wantsArticle.length, intentFound: wantsArticle.filter(found).length, coverageFound: answerable.filter(found).length,
    // kept under their old names so earlier reports can be read against this one
    legacy: { incorrectDirectAsFirstReported: c(r => [OUTCOME.WRONG_ANSWER, OUTCOME.GUESSED_ANSWER].includes(r.outcome)), shownWhereNoneApplies: c(r => r.outcome === OUTCOME.IRRELEVANT_RETRIEVAL) },
  };
}

/** Pass or fail on the whole numbers, never on a rounded share. Thresholds are the owner's: 95% and 5%. Unchanged. */
export function targets(m) {
  return { overall: m.n ? m.correct * 100 >= 95 * m.n : null, positive: m.answerable ? m.answered * 100 >= 95 * m.answerable : null,
    refusal: m.refusals ? m.refused * 100 >= 95 * m.refusals : null, irrelevantClarification: m.clarifications ? m.irrelevantClarifications * 100 <= 5 * m.clarifications : null };
}

export const LANGUAGES = Object.freeze(['en', 'sw', 'mixed']);
export const LANGUAGE_NAME = Object.freeze({ en: 'English', sw: 'Kiswahili', mixed: 'Mixed' });
export const PERSONA_NAME = Object.freeze({ guest: 'Signed out', member: 'Member', gym_operator: 'Gym owner', trainer: 'Trainer', vendor: 'Vendor' });
export const personaOf = scenario => scenario.role ?? 'guest';

export const byLanguage = results => Object.fromEntries(LANGUAGES.map(l => [l, measures(results.filter(r => r.scenario.language === l))]));
export const byPersona = results => Object.fromEntries([...new Set(results.map(r => personaOf(r.scenario)))].sort().map(p => [p, measures(results.filter(r => personaOf(r.scenario) === p))]));
/** Persona × language, as [persona][language] = { n, correct, directIncorrect }. Small cells are shown as they are. */
export const byPersonaAndLanguage = results => Object.fromEntries([...new Set(results.map(r => personaOf(r.scenario)))].sort().map(p => [p, Object.fromEntries(LANGUAGES.map((l) => {
  const m = measures(results.filter(r => personaOf(r.scenario) === p && r.scenario.language === l)); return [l, { n: m.n, correct: m.correct, directIncorrect: m.directIncorrect }];
}))]));

/**
 * Knowledge gaps and language limits, counted apart from retrieval mistakes.
 *   knowledgeGap        a question whose scenario says nothing in the knowledge base may answer it, for a reason other
 *                       than language (a refusal case that is not an "own language" fallback). These are not failures
 *                       when refused; they are listed so the business can see what customers ask that has no article.
 *   languageFallback    a question an English reader would be answered, refused only because no approved version of the
 *                       reader's own language exists. Correct today; it stops being a refusal when the language is approved.
 *   languageLimited     a Kiswahili or mixed question that failed with the language in use and is correct once the
 *                       proposed language is switched on (staff simulation). Needs `withProposedLanguage`, else null.
 */
export function gaps(results, withProposedLanguage = null) {
  const rs = results.map(r => ({ ...r, outcome: r.outcome ?? classify(r.scenario, r.seen) }));
  const sim = withProposedLanguage ? new Map(withProposedLanguage.map(r => [r.scenario.id, r.outcome ?? classify(r.scenario, r.seen)])) : null;
  const knowledgeGap = rs.filter(r => r.scenario.expect === 'refuse' && !r.scenario.ownLanguageFallback);
  const languageFallback = rs.filter(r => r.scenario.ownLanguageFallback);
  const limited = sim ? rs.filter(r => r.scenario.language !== 'en' && !isCorrect(r.outcome) && isCorrect(sim.get(r.scenario.id))) : null;
  return { knowledgeGap: knowledgeGap.length, knowledgeGapHandledCorrectly: knowledgeGap.filter(r => isCorrect(r.outcome)).length, knowledgeGapIds: knowledgeGap.map(r => r.scenario.id),
    languageFallback: languageFallback.length, languageLimited: limited ? limited.length : null, languageLimitedIds: limited ? limited.map(r => r.scenario.id) : null };
}

/** What changed between two runs of the same questions. Every regression is listed by id: none hides in a total. */
export function changes(before, after) {
  const was = new Map(before.map(r => [r.scenario.id, r.outcome ?? classify(r.scenario, r.seen)]));
  const rs = after.map(r => ({ ...r, outcome: r.outcome ?? classify(r.scenario, r.seen) })).filter(r => was.has(r.scenario.id));
  return { compared: rs.length,
    fixed: rs.filter(r => isCorrect(r.outcome) && !isCorrect(was.get(r.scenario.id))).map(r => r.scenario.id),
    previouslyCorrectNowIncorrect: rs.filter(r => !isCorrect(r.outcome) && isCorrect(was.get(r.scenario.id))).map(r => r.scenario.id),
    previouslyAnsweredNowRefused: rs.filter(r => was.get(r.scenario.id) === OUTCOME.CORRECT_ANSWER && r.outcome === OUTCOME.INCORRECT_REFUSAL).map(r => r.scenario.id),
    newIncorrectDirect: rs.filter(r => directError(r.scenario, r.seen, r.outcome) && !['wrong_answer', 'guessed_answer', 'irrelevant_retrieval'].includes(was.get(r.scenario.id))).map(r => r.scenario.id) };
}

/** Zero-tolerance counts, from the same scorer the targets use. */
export const zeroTolerance = results => Object.fromEntries(Object.entries(score(results).zeroTolerance).map(([k, v]) => [k, v.count]));

/** Everything one configuration reports, in one object. The reports and the dashboard read this and nothing else. */
export function summary(results, { withProposedLanguage = null, previous = null } = {}) {
  const rs = results.map(r => ({ ...r, outcome: r.outcome ?? classify(r.scenario, r.seen) }));
  const all = measures(rs); const langs = byLanguage(rs);
  return { all, byLanguage: langs, byPersona: byPersona(rs), byPersonaAndLanguage: byPersonaAndLanguage(rs),
    targets: Object.fromEntries(LANGUAGES.map(l => [l, targets(langs[l])])), allTargetsMet: LANGUAGES.every(l => Object.values(targets(langs[l])).every(v => v === true)),
    zeroTolerance: zeroTolerance(rs), gaps: gaps(rs, withProposedLanguage), changes: previous ? changes(previous, rs) : null };
}
