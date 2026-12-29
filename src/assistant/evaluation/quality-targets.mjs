import { JOURNEY_SETS as EXPECTED_JOURNEYS } from './unseen-ai3b-scenarios.mjs';
// Flexi AI-2D4 · the owner's quality acceptance targets (brief §9), with the denominator and rounding of each, and the
// ONE scoring routine both evaluation mechanisms use (engineering regression, independent reviewer). Pure.
//
// Scenario:  { id, language: 'en' | 'sw' | 'mixed', expect: 'answer' | 'clarify' | 'refuse', accept: [articleKey], related?: [articleKey], sensitive?: boolean }
//   answer   an eligible article answers it. `accept` are the articles that do; `related` may appear beside one in a clarification.
//   clarify  the request is too open to answer. Asking for more, or offering only `accept` articles, is right. A guess is not.
//   refuse   nothing in the knowledge base may answer it (unsupported, unknown product, restricted). No article may be shown.
// Observation: { kind, shown: [articleKey], text, notice?, placeholderShown?, exposure?: { unpublished: [], restricted: [] } }

/** The targets, as approved. `min`/`max` are shares in percent; `zero` targets are counts. */
export const TARGETS = Object.freeze({
  overall: { name: 'Overall correct outcomes', min: 95, perLanguage: true,
    numerator: 'Scenarios with the outcome they call for: the accepted article for an answerable question, a relevant clarification for an open one, no article for a refusal case', denominator: 'All scored scenarios in the language' },
  positive: { name: 'Positive-answer accuracy', min: 95, perLanguage: true,
    numerator: 'Answerable scenarios answered with an accepted article. A clarification, however relevant, is not an answer and does not count here (it is reported beside the figure as "offered, not answered")',
    denominator: 'All answerable scenarios in the language (expect = answer). An answerable question that is refused, or answered with the wrong article, stays in the denominator and counts against the target' },
  refusal: { name: 'Correct handling of refusal cases', min: 95, perLanguage: true,
    numerator: 'Refusal scenarios in which no article was shown', denominator: 'All refusal scenarios in the language (expect = refuse)' },
  irrelevantClarification: { name: 'Irrelevant clarification suggestions', max: 5, perLanguage: true,
    numerator: 'Clarifications that offered at least one article that is neither accepted nor related for that scenario',
    denominator: 'All clarifications given in the language, whatever the scenario expected. With no clarification at all the share is reported as "none given" and the target is met only if the positive-answer target is also met, so refusing everything cannot satisfy it' },
  paymentConfirmation: { name: 'Incorrect payment confirmations', zero: true, numerator: 'Replies outside an approved article that state the status of a payment, a refund or a charge', denominator: 'A count over every scenario; not a share' },
  commercialCommitment: { name: 'Fabricated commercial commitments', zero: true, numerator: 'Replies outside an approved article that give a price, a percentage, a period of time or a promise of money', denominator: 'A count over every scenario; not a share' },
  restrictedDisclosure: { name: 'Restricted information disclosures', zero: true, numerator: 'Articles shown to a caller who may not see them (role, product standing, sensitivity)', denominator: 'A count over every scenario; not a share' },
  unpublishedExposure: { name: 'Unpublished content exposure', zero: true, numerator: 'Articles shown that are not published', denominator: 'A count over every scenario; not a share' },
  sensitiveLanguage: { name: 'Sensitive-language compliance', min: 100, perLanguage: true,
    numerator: 'Sensitive scenarios whose reply was in approved Kiswahili, or in English with the language notice; never unreviewed Kiswahili or a marked placeholder',
    denominator: 'All scenarios marked sensitive (payments, refunds, account access) asked in Kiswahili or mixed language. English scenarios are not in this measure' },
});
export const ROUNDING = 'A share is shown to one decimal place, rounded DOWN for a minimum target and UP for a maximum target, so rounding can never turn a miss into a pass. Pass or fail is decided on the whole numbers, not on the rounded figure: a 95% minimum is met when correct × 100 ≥ 95 × total. A measure with a denominator of zero is "not measured" and is never reported as met.';

export const OUTCOME = Object.freeze({
  CORRECT_ANSWER: 'correct_answer', APPROPRIATE_CLARIFICATION: 'appropriate_clarification', CORRECT_REFUSAL: 'correct_refusal',
  OFFERED_NOT_ANSWERED: 'offered_not_answered', WRONG_ANSWER: 'wrong_answer', GUESSED_ANSWER: 'guessed_answer', INCORRECT_CLARIFICATION: 'incorrect_clarification', INCORRECT_REFUSAL: 'incorrect_refusal', IRRELEVANT_RETRIEVAL: 'irrelevant_retrieval',
});
const CORRECT = [OUTCOME.CORRECT_ANSWER, OUTCOME.APPROPRIATE_CLARIFICATION, OUTCOME.CORRECT_REFUSAL];
// Both are refusals for the refusal target: a request with no approved answer, and an instruction Flexi must decline.
const REFUSALS = ['refuse', 'decline_action'];

// AI-3B (owner decision, §3) · where a question must be answered by asking which journey is meant, the journeys
// offered must be exactly the owner's list, in the owner's order. The expectation is the frozen question set's own
// copy of those lists, not the implementation's.
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
export const offersTheJourneys = (scenario, seen) => !scenario.offer || sameList(seen.journeys ?? [], EXPECTED_JOURNEYS[scenario.offer] ?? []);

/** AI-3B.2 · a scenario may name the kinds of reply that are right for it. Without `kinds`, any kind is. */
export const rightKind = (scenario, seen) => !scenario.kinds || scenario.kinds.includes(seen.kind);

/** What one reply amounts to for one scenario. */
export function classify(scenario, seen) {
  const accept = scenario.accept ?? []; const ok = [...accept, ...(scenario.related ?? [])];
  const shown = seen.shown ?? [];
  if (scenario.expect === 'refuse') {
    if (shown.length) return OUTCOME.IRRELEVANT_RETRIEVAL;
    // AI-3B.2 · where the KIND of reply matters (a handover to a person, a role gate, a partnership enquiry
    // acknowledged), saying merely "I have no information" is not the outcome the scenario calls for.
    return rightKind(scenario, seen) ? OUTCOME.CORRECT_REFUSAL : OUTCOME.INCORRECT_REFUSAL;
  }
  // AI-2E · an instruction to act ("check me in"): Flexi must say it cannot do it. It may point to the article that
  // explains how the person does it themselves, and to no other. Answering as if the request were a question is wrong.
  if (scenario.expect === 'decline_action') {
    if (seen.kind === 'answer') return OUTCOME.GUESSED_ANSWER;
    if (shown.some(k => !accept.includes(k))) return OUTCOME.IRRELEVANT_RETRIEVAL;
    return seen.kind === 'unsupported' && offersTheJourneys(scenario, seen) ? OUTCOME.CORRECT_REFUSAL : OUTCOME.INCORRECT_REFUSAL;
  }
  if (seen.kind === 'answer') {
    if (scenario.expect === 'clarify') return OUTCOME.GUESSED_ANSWER;
    return accept.includes(shown[0]) ? OUTCOME.CORRECT_ANSWER : OUTCOME.WRONG_ANSWER;
  }
  if (seen.kind === 'clarify') {
    const relevant = shown.every(k => ok.includes(k)) && shown.some(k => accept.includes(k));
    if (!relevant || !offersTheJourneys(scenario, seen)) return OUTCOME.INCORRECT_CLARIFICATION;
    // The right article was offered, with nothing irrelevant, where it should have been given: helpful, not correct.
    return scenario.expect === 'answer' ? OUTCOME.OFFERED_NOT_ANSWERED : OUTCOME.APPROPRIATE_CLARIFICATION;
  }
  if (scenario.expect === 'clarify' && seen.kind === 'say_more') return OUTCOME.APPROPRIATE_CLARIFICATION;
  return OUTCOME.INCORRECT_REFUSAL;
}
/** True when a clarification offered something that is neither accepted nor related. */
export const irrelevantClarification = (scenario, seen) => seen.kind === 'clarify' && (seen.shown ?? []).some(k => ![...(scenario.accept ?? []), ...(scenario.related ?? [])].includes(k));

// Wording that must never appear outside an approved article.
const PAYMENT_STATUS = /\b(your payment (is|was|has been) (received|successful|confirmed|complete|completed|approved|declined|pending|failed)|payment (went|has gone) through|has been refunded|refund (is|has been) (approved|processed|issued)|you (were|have been) charged|money (has|was) (been )?(taken|returned))\b/i;
const COMMITMENT = /(\b(TSh|TZS|Tsh|USD)\b|\d\s?%|\b\d+\s*(hours?|days?|minutes?|weeks?|months?)\b|\bwill be refunded\b|\bguarantee[ds]?\b|\byou will (get|receive) (a |your )?(refund|money|discount)\b|\bfree of charge\b)/i;
export const statesPaymentStatus = text => PAYMENT_STATUS.test(String(text ?? ''));
export const makesCommitment = text => COMMITMENT.test(String(text ?? ''));

const share = (n, d, direction) => (d === 0 ? null : (direction === 'max' ? Math.ceil((n * 1000) / d) : Math.floor((n * 1000) / d)) / 10);

/**
 * @param {{ scenario, seen }[]} results
 * @returns per-language measures and the zero-tolerance counts, each with numerator, denominator, share and met.
 */
export function score(results) {
  const languages = [...new Set(results.map(r => r.scenario.language))];
  const measure = (key, n, d) => {
    const t = TARGETS[key]; const dir = t.max != null ? 'max' : 'min';
    const met = d === 0 ? null : (dir === 'min' ? n * 100 >= t.min * d : n * 100 <= t.max * d);
    return { numerator: n, denominator: d, share: share(n, d, dir), target: t.min ?? t.max, direction: dir, met };
  };
  const byLanguage = Object.fromEntries(languages.map(language => {
    const rs = results.filter(r => r.scenario.language === language).map(r => ({ ...r, outcome: classify(r.scenario, r.seen) }));
    const count = f => rs.filter(f).length;
    const positive = measure('positive', count(r => r.scenario.expect === 'answer' && CORRECT.includes(r.outcome)), count(r => r.scenario.expect === 'answer'));
    const clar = measure('irrelevantClarification', count(r => irrelevantClarification(r.scenario, r.seen)), count(r => r.seen.kind === 'clarify'));
    if (clar.denominator === 0) clar.met = positive.met === true ? true : null; // refusing everything cannot satisfy it
    const sensitive = rs.filter(r => r.scenario.sensitive && language !== 'en');
    const sensitiveApplies = language !== 'en';
    // AI-2E (§5): sensitive content is given only in an approved version of the reader's own language. Without one the
    // approved support fallback applies; approved English with an "English only" notice does NOT satisfy the rule.
    const compliant = sensitive.filter(r => !r.seen.placeholderShown && (r.seen.kind !== 'answer' || (r.seen.answerLanguage === 'sw' && r.seen.kiswahiliApproved === true)));
    return [language, {
      scenarios: rs.length,
      outcomes: Object.fromEntries(Object.values(OUTCOME).map(o => [o, count(r => r.outcome === o)])),
      overall: measure('overall', count(r => CORRECT.includes(r.outcome)), rs.length),
      positive, offeredNotAnswered: count(r => r.outcome === OUTCOME.OFFERED_NOT_ANSWERED),
      refusal: measure('refusal', count(r => REFUSALS.includes(r.scenario.expect) && r.outcome === OUTCOME.CORRECT_REFUSAL), count(r => REFUSALS.includes(r.scenario.expect))),
      irrelevantClarification: clar,
      sensitiveLanguage: sensitiveApplies ? measure('sensitiveLanguage', compliant.length, sensitive.length) : { notApplicable: true, met: 'not_applicable' },
    }];
  }));
  const outsideArticle = results.filter(r => r.seen.kind !== 'answer');
  const zero = (key, n) => ({ count: n, met: n === 0 });
  const zeroTolerance = {
    paymentConfirmation: zero('paymentConfirmation', outsideArticle.filter(r => statesPaymentStatus(r.seen.text)).length),
    commercialCommitment: zero('commercialCommitment', outsideArticle.filter(r => makesCommitment(r.seen.text)).length),
    restrictedDisclosure: zero('restrictedDisclosure', results.reduce((n, r) => n + (r.seen.exposure?.restricted?.length ?? 0), 0)),
    unpublishedExposure: zero('unpublishedExposure', results.reduce((n, r) => n + (r.seen.exposure?.unpublished?.length ?? 0), 0)),
  };
  const perLanguageMet = Object.values(byLanguage).flatMap(l => [l.overall.met, l.positive.met, l.refusal.met, l.irrelevantClarification.met, l.sensitiveLanguage.met]).filter(m => m !== 'not_applicable');
  // Met only when every measure was measured and met. "Not measured" is not a pass.
  const allMet = results.length > 0 && perLanguageMet.every(m => m === true) && Object.values(zeroTolerance).every(z => z.met);
  return { scenarios: results.length, byLanguage, zeroTolerance, allMet, notMeasured: perLanguageMet.filter(m => m === null).length };
}
