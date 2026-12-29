// Flexi (AI-2B) · finding the approved article that answers a question, with no model, no embeddings and no
// external service: plain text matching whose every number can be explained. Pure rules (no database, no clock of
// its own); knowledge-retrieval.mjs loads the rows and calls `decide`.
//
// The order of work, which is what keeps restricted content out of sight:
//   1 every article in force is checked for THIS caller (content rules, then the product's availability);
//   2 only the ones that may be shown are matched and ranked, so a restricted article can never be an answer, a
//     suggestion, a count or a reference;
//   3 only when nothing showable matches are the others looked at, and then just to choose which safe sentence to
//     say ("sign in", "not available"); none of their words, names or reasons leave this module in `customer`.
//
// Scores are MATCH POINTS from 0 to 100. They order candidates and are compared with fixed thresholds. They are not
// probabilities and say nothing about how likely an answer is to be right.
import { createRequire } from 'node:module';
import { versionInForce, servableContent, translationProblem, NOT_SERVABLE, KB_LOCALES, needsOwnLanguage } from './knowledge-rules.mjs';
import { evaluateAvailability, REASONS } from '../product-availability.mjs';
import { understand, compareFrames, unknownProductName, isKnownWord, ACTIVE_LEXICON as LANGUAGE } from './query-understanding.mjs';
import { readPaymentIntention, CONCERN_OF_INTENTION } from './payment-intention.mjs';
import { readRegistration, journeyArticles, journeyByCode, JOURNEY_SETS } from './registration-intent.mjs';

/** Internal outcome of a retrieval (admin diagnostics and logs). */
export const OUTCOMES = Object.freeze({
  HIGH_CONFIDENCE: 'high_confidence', MULTIPLE_PLAUSIBLE: 'multiple_plausible', INSUFFICIENT: 'insufficient_information',
  NO_MATCH: 'no_approved_match', UNSUPPORTED: 'unsupported', RESTRICTED: 'restricted', UNAVAILABLE: 'temporarily_unavailable',
  HUMAN_REQUESTED: 'human_requested',
});
/** What a customer is given. Nothing else is ever sent to one. */
export const CUSTOMER_KINDS = Object.freeze(['answer', 'clarify', 'say_more', 'no_answer', 'sign_in_required', 'not_for_role',
  'not_available', 'unavailable_now', 'unsupported', 'handoff', 'enquiry']);
/**
 * AI-2E · why a single article was, or was not, given as the answer. Staff diagnostics only.
 * An article is answered directly only when every one of these holds; "one candidate is left" is never enough.
 */
export const DIRECT_ANSWER_CHECKS = Object.freeze(['article_eligible', 'intent_clear', 'action_and_subject_agree', 'above_threshold', 'no_conflicting_or_unsupported_intent', 'sensitivity_permits']);

/**
 * The thresholds, in match points. Chosen from the synthetic benchmark (docs/ai/flexi-ai2b-benchmark.md), where the
 * evidence for each is set out; change them only with a benchmark run.
 *   answer    at or above: good enough to answer, if it also leads the next candidate by `lead`
 *   lead      how far ahead of the runner-up the best candidate must be to be answered without asking
 *   plausible at or above: worth offering as "did you mean"; below it a candidate is ignored
 *   spread    candidates within this many points of the best are offered together
 *   options   the most choices put to a person at once
 *   focus     when matched on the words of a question: the share of that question's own subject words that were
 *             asked about. Below it the article is about more than was asked, so it is offered, not asserted
 */
export const THRESHOLDS = Object.freeze({ answer: 72, lead: 10, plausible: 45, spread: 25, options: 3, focus: 0.6, topicOptions: 5, joinOptions: 4 });
/** Points for the exact tiers. An exact stable key beats an exact question, which beats an alternative question. */
export const TIER = Object.freeze({ key: 100, question: 96, alternative: 92, phraseMax: 88, keywordMax: 70, titleMax: 60 });

// Words that carry no subject. Recognising a Kiswahili function word is not writing Kiswahili: nothing here is shown.
const STOP = new Set(('a an the is are was were be been am do does did can could will would should shall may might i you we they he she it '
  + 'my your our their me us this that these those what where when why how which who whom to of in on at and or for with about from by as '
  + 'please hi hello hey thanks thank there here any some have has had get got if so but not no yes its im '
  + 'need want like know tell one between '
  + 'nataka naomba nahitaji naweza kuona kupata kujua nisaidie kuhusu '
  + 'na ni ya wa za la kwa cha vya katika hii hiyo hizi huyu je tafadhali habari mimi wewe sisi yangu yako zangu changu langu wangu '
  + 'nini gani vipi wapi lini nani kama au pia tu sana kwamba ili hapana ndiyo sawa asante').split(' '));

/** Lower case, accents removed, punctuation to spaces. "Où?" and "ou" are the same question. */
export function normalise(text) {
  return String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
/** A plural or a possessive is the same word: passes → pass, gyms → gym, companies → company. Nothing cleverer. */
export function stem(word) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(ss|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) return word.slice(0, -1);
  return word;
}
/**
 * Kiswahili terms from the APPROVED terminology glossary (docs/localization/fitflex-terminology-glossary.md, status
 * Decided or Recommended) and the English word each stands for there. Used only to FIND an article when a question
 * mixes the two languages ("nataka pasi", "oda yangu"); nothing is translated and nothing here is shown. A term is
 * added only when the glossary has it. Subject to the same native review as the glossary itself.
 */
export const GLOSSARY_EQUIVALENTS = Object.freeze({
  pasi: 'pass', uanachama: 'membership', mwanachama: 'member', wanachama: 'member', mpango: 'plan', mipango: 'plan', ziara: 'visit',
  oda: 'order', malipo: 'payment', marejesho: 'refund', zawadi: 'reward', kipindi: 'session', vipindi: 'session', hatua: 'step',
  skani: 'scan', mazoezi: 'workout', zoezi: 'exercise', ankara: 'invoice', risiti: 'receipt', darasa: 'class', madarasa: 'class',
  lengo: 'goal', malengo: 'goal', maendeleo: 'progress', kalori: 'calorie', vifaa: 'equipment', msimamo: 'leaderboard',
});
/**
 * AI-2D3 · English words customers use for the same FitFlex thing, read as one word when FINDING an article:
 * "membership", "package" and "subscription" are what the application calls a pass. Nothing here is shown. "Plan"
 * is left out on purpose: a training plan is a different thing.
 */
export const SAME_THING = Object.freeze({ membership: 'pass', package: 'pass', subscription: 'pass' });
const subjectWord = w => { const g = GLOSSARY_EQUIVALENTS[w] ?? stem(w); return SAME_THING[g] ?? g; };
/** The subject words of a text: normalised, stop words dropped, glossary terms read as their English word, stemmed, each once. */
export function contentTokens(text, lexicon = LANGUAGE) {
  // AI-2E: a misspelt phrase word is corrected and phrases are read as one word first ("chek in" is "checkin"), by
  // the reviewable language resource; then as before. Same-meaning words ("employer" for "company") are NOT folded
  // here: they are used to read what a question is about (query-understanding.mjs), not to count shared words.
  return [...new Set(understand(text, lexicon).surface.filter(w => w && !STOP.has(w) && !lexicon.functionWords.has(w)).map(subjectWord))];
}
// Greetings and politeness around a question do not change the question.
const POLITE = new Set('hi hello hey please thanks thank habari tafadhali naomba nataka nahitaji nisaidie kujua asante shikamoo mambo'.split(' '));
/** The normalised text with greetings and politeness words taken off both ends: "Habari, what is FitFlex?" → "what is fitflex". */
export function core(text) {
  const words = normalise(text).split(' ').filter(Boolean);
  while (words.length && POLITE.has(words[0])) words.shift();
  while (words.length && POLITE.has(words.at(-1))) words.pop();
  return words.join(' ');
}

/** Edit distance, counting a swap of two neighbouring letters as one slip, stopping early once past `max`. */
export function slips(a, b, max = 2) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null; let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]; let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      row.push(v); if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev; prev = row;
  }
  return prev[b.length];
}
/**
 * How well one asked word matches one written word: 1 the same, 0.8 one slip where the longer word has five letters
 * or more and the shorter at least four ("chek" for "check"), 0.7 two slips in words of nine or more, otherwise 0.
 * The first letter must agree, which is how people misspell and which stops "pass" matching "mass"; two four-letter
 * words never match loosely, which stops "pass" matching "past".
 */
export function wordMatch(asked, written) {
  if (asked === written) return 1;
  if (asked[0] !== written[0] || Math.max(asked.length, written.length) < 5 || Math.min(asked.length, written.length) < 4) return 0;
  const allowed = Math.min(asked.length, written.length) >= 9 ? 2 : 1;
  const d = slips(asked, written, allowed);
  if (d === 1) return 0.8;
  return d === 2 && allowed === 2 ? 0.7 : 0;
}

/** Of the asked words, how much is found in `written` (0..1), and how much of `written` was used (0..1). */
function coverage(asked, written) {
  if (!asked.length || !written.length) return { asked: 0, written: 0, hits: 0 };
  let sum = 0; let hits = 0; const used = new Set();
  for (const a of asked) {
    let best = 0; let which = null;
    for (const w of written) { const m = wordMatch(a, w); if (m > best) { best = m; which = w; } }
    if (best > 0) { sum += best; hits += 1; used.add(which); }
  }
  return { asked: sum / asked.length, written: used.size / written.length, hits };
}

// ── AI-2D3 · what a question is ABOUT, beyond the product noun it mentions ────────────────────────────────────────
// "How do I upgrade my pass?" and "Which gyms can I use with my pass?" share the noun "pass" and nothing else. An
// intent is a product noun plus what is being asked about it. It is read from words alone, the same way for a
// question and for an article's own question, other phrasings, keywords and title; nothing is hand-assigned to an
// article and no question is special-cased.
/** Product nouns. On their own they say which product, never what is being asked. */
export const PRODUCT_NOUNS = Object.freeze(['pass', 'gym', 'fitflex', 'app']);
const ACTION_WORDS = Object.freeze({
  membership_upgrade: 'upgrade higher bigger better change switch move downgrade',
  membership_renewal: 'renew renewal extend again rebuy',
  membership_expiry: 'expire expiry end finish valid validity last long left remaining',
  membership_pricing: 'price cost much fee cheap cheaper expensive difference compare',
  membership_eligibility: 'eligible eligibility qualify anyone allowed who',
  membership_pending: 'pending waiting activate activation active inactive approval approve',
  // "list" is not here: "a listed gym" is a kind of gym, not a request to list gyms.
  gym_discovery: 'find near nearby nearest closest search locate around where',
  // "enter" is here only beside a pass (below): "how do I enter a gym" is about checking in.
  gym_access: 'use include accept access every any all',
  // Getting the application itself. "get" counts only beside the word "app"; download and install speak for themselves.
  app_download: 'download install get android iphone ios',
});
export const INTENT_NAMES = Object.freeze(Object.keys(ACTION_WORDS));
const BASE_ACTIONS = Object.fromEntries(Object.entries(ACTION_WORDS).map(([k, v]) => [k, v.split(' ')]));
/**
 * AI-2D4 · action words in other languages, supplied by people (intent-action-lexicon.json). Only entries that are
 * approved, name who supplied and who reviewed them (two different people), and belong to a known intent are read.
 * The shipped file is empty, so this changes nothing until a native speaker's words are approved. Engineering writes none.
 * @returns {{ [intent]: string[] }}
 */
export function actionLexicon(entries) {
  const out = {};
  for (const e of Array.isArray(entries) ? entries : []) {
    const named = v => typeof v === 'string' && v.trim().length > 1;
    if (e?.status !== 'approved' || !named(e.suppliedBy) || !named(e.reviewedBy) || e.suppliedBy.trim() === e.reviewedBy.trim()) continue;
    if (!Object.hasOwn(ACTION_WORDS, e.intent) || typeof e.word !== 'string' || !/^[a-z]{3,}$/.test(e.word)) continue;
    (out[e.intent] ??= []).push(e.word);
  }
  return Object.freeze(out);
}
const EMPTY_LEXICON = Object.freeze({});
const shipped = actionLexicon(createRequire(import.meta.url)('./intent-action-lexicon.json').entries);
const ACTIVE_LEXICON = Object.keys(shipped).length ? shipped : EMPTY_LEXICON;
// Said of a pass alone, these already mean "where may I use it"; and these two verbs mean a pass even with no noun.
const ACCESS_WITH_PASS_ONLY = ['use', 'include', 'accept', 'enter'];
const MEANS_A_PASS = ['upgrade', 'renew', 'renewal'];
const MEANS_THE_APP = ['download', 'install'];
/** The forms a word may be read as: itself, and without -ing / -ed ("upgrading" → "upgrade", "activated" → "activate"). */
function wordForms(w) {
  const out = [w];
  if (w.length > 5 && w.endsWith('ing')) out.push(w.slice(0, -3), `${w.slice(0, -3)}e`);
  if (w.length > 4 && w.endsWith('ed')) out.push(w.slice(0, -2), w.slice(0, -1));
  return out;
}
const says = (words, triggers) => words.some(w => wordForms(w).some(f => triggers.some(t => wordMatch(f, t) > 0)));
/**
 * The intents a text carries → e.g. ['membership_upgrade']. Empty when it only names a product, or names none.
 * @param {string} text
 */
export function intentsOf(text, lexicon = ACTIVE_LEXICON) {
  const words = normalise(text).split(' ').filter(Boolean).map(subjectWord);
  // With an empty lexicon (as shipped) this is BASE_ACTIONS itself.
  const ACTIONS = lexicon === EMPTY_LEXICON ? BASE_ACTIONS : Object.fromEntries(INTENT_NAMES.map(n => [n, [...BASE_ACTIONS[n], ...(lexicon[n] ?? [])]]));
  const pass = words.includes('pass') || says(words, MEANS_A_PASS);
  const gym = words.includes('gym');
  const out = [];
  for (const name of INTENT_NAMES) {
    if (name.startsWith('membership_') && pass && says(words, ACTIONS[name])) out.push(name);
  }
  if (says(words, MEANS_THE_APP) || (words.includes('app') && says(words, ACTIONS.app_download))) out.push('app_download');
  if (gym && !pass && says(words, ACTIONS.gym_discovery)) out.push('gym_discovery');
  // "Does my pass work at every gym?": "work" counts only when both a pass and a gym are named.
  if ((gym && says(words, ACTIONS.gym_access)) || (pass && says(words, ACCESS_WITH_PASS_ONLY)) || (gym && pass && says(words, ['work']))) out.push('gym_access');
  return out;
}
const PAYMENT_PRODUCTS = Object.freeze(['payments', 'refunds']);
/** Points an agreeing intent is worth. Enough to OFFER an article ("did you mean"), never enough alone to answer with it. */
export const INTENT_POINTS = Object.freeze({ offer: 58, agree: 8 });
const EXACT_REASONS = new Set(['stable_key', 'exact_question', 'alternative_question']);
/**
 * AI-2E · match points when an article asks the same thing about the same thing as the question:
 * base + agreement × (0..1, compareFrames) + accounted × (the share of the question's own words the article accounts for).
 * Full agreement alone is 80 points, above the answer threshold; agreement on the action with the subject only
 * mentioned in passing (0.76) is 70, below it. Validated on the development questions; see the AI-2E report.
 */
export const FRAME_POINTS = Object.freeze({ base: 40, agreement: 40, accounted: 8, direct: 0.7, otherPhrasing: 0.9, distinctiveIn: 2, offer: 0.6, offerWithin: 0.25 });
/**
 * Whether an article may be put to the person for THIS question, and what an agreeing intent adds.
 * → { score, reason, relevance: { sharedIntents, articleIntents, distinctCovered }, dropped: null | reason }
 *   dropped 'shared_product_noun_only'  the question said more than a product noun, and the noun is all they share
 *   dropped 'different_intent'          both are about something specific, and not the same thing
 *   dropped 'intent_not_covered'        the question has an intent the article does not, and most of its words are elsewhere
 */
export function judgeRelevance(scored, words, asked) {
  if (EXACT_REASONS.has(scored.reason)) return { ...scored, dropped: null };
  // AI-2E · action and subject. The question and each of the article's own phrasings are read the same way; the
  // article is the answer to this question only when one of its phrasings asks the same thing about the same thing.
  if (asked.frame?.actions.length) {
    const lexicon = asked.lexicon ?? LANGUAGE;
    const own = [words.question, ...(Array.isArray(words.alternativeQuestions) ? words.alternativeQuestions : []), words.title].filter(Boolean);
    let best = null; let conflict = false;
    for (const text of own) {
      const c = compareFrames(asked.frame, understand(text, lexicon));
      // An article is about its own question first; another phrasing or the title counts for three quarters.
      const level = text === words.question ? 'question' : 'other';
      if (c.agree && level === 'other' && !c.broad) c.agree = +(c.agree * FRAME_POINTS.otherPhrasing).toFixed(3);
      // AI-3A: a vague fit ("my pass is not working") counts only against what the article itself asks, not against
      // one of its other phrasings: otherwise every article that mentions the word in passing is offered.
      if (c.broad && !c.subjectless && level === 'other') continue;
      if (c.agree > (best?.agree ?? 0)) best = { ...c, phrase: text, level };
      if (c.conflict) conflict = true;
    }
    // "What is the weather?", "What are training programmes?": the thing asked about is a word Flexi does not read.
    // Sharing "what is" (or naming no thing at all) with an article is then no agreement, unless the article's own
    // wording has that very word; the question is matched on its words alone, as before AI-2E.
    if (best && asked.unexplained.length && (best.subjectless || asked.frame.actions.includes('explain'))) {
      const mine = contentTokens([...own, ...(Array.isArray(words.keywords) ? words.keywords : [])].join(' . '), lexicon);
      // The very word, letter for letter: a word nobody knows is not "probably a misspelling" of another one.
      if (asked.unexplained.some(a => !mine.includes(a))) { best = null; conflict = false; }
    }
    if (best) {
      // How much of what was asked the article accounts for: its questions, keywords and title in full, its answer text at half weight.
      const everything = contentTokens([...own, ...(Array.isArray(words.keywords) ? words.keywords : [])].join(' . '), lexicon);
      const body = contentTokens(words.answer ?? '', lexicon);
      const d = asked.distinct;
      const accounted = d.length ? d.reduce((n, a) => n + (everything.some(w => wordMatch(a, w) > 0) ? 1 : body.some(w => wordMatch(a, w) > 0) ? 0.5 : 0), 0) / d.length : 1;
      const points = Math.min(TIER.phraseMax, Math.max(scored.score, Math.round(FRAME_POINTS.base + FRAME_POINTS.agreement * best.agree + FRAME_POINTS.accounted * accounted)));
      return { ...scored, score: best.broad ? Math.min(points, THRESHOLDS.answer - 1) : points, reason: 'action_and_subject', detail: { ...scored.detail, agreement: best.agree, accounted: +accounted.toFixed(2), sharedActions: best.shared, phrase: best.phrase, broad: best.broad },
        frame: { agree: best.agree, broad: best.broad, accounted: +accounted.toFixed(2), level: best.level }, dropped: null };
    }
    if (conflict) return { ...scored, dropped: 'different_intent', frame: { agree: 0, conflict: true } };
  }
  const all = [words.question, ...(Array.isArray(words.alternativeQuestions) ? words.alternativeQuestions : []), ...(Array.isArray(words.keywords) ? words.keywords : []), words.title].filter(Boolean).join(' . ');
  // Read phrase by phrase: "gym" in one of an article's questions and "use" in another do not make it about gym access.
  const phrases = [words.question, ...(Array.isArray(words.alternativeQuestions) ? words.alternativeQuestions : []), words.title, (Array.isArray(words.keywords) ? words.keywords : []).join(' ')].filter(Boolean);
  const articleIntents = [...new Set(phrases.flatMap(intentsOf))];
  const sharedIntents = asked.intents.filter(i => articleIntents.includes(i));
  const written = contentTokens(all, asked.lexicon ?? LANGUAGE);
  const distinctCovered = asked.distinct.length ? asked.distinct.filter(a => written.some(w => wordMatch(a, w) > 0)).length / asked.distinct.length : null;
  const relevance = { sharedIntents, articleIntents, distinctCovered: distinctCovered === null ? null : +distinctCovered.toFixed(2) };
  if (sharedIntents.length) {
    const lifted = Math.max(scored.score, INTENT_POINTS.offer) + (scored.score >= THRESHOLDS.plausible ? INTENT_POINTS.agree : 0);
    const score = Math.min(TIER.phraseMax, lifted);
    return { ...scored, score, reason: scored.score >= THRESHOLDS.plausible ? scored.reason : 'intent', detail: { ...scored.detail, intent: sharedIntents }, relevance, dropped: null };
  }
  // Every word of the question is in the article's own question: plainly relevant. (Not when the question's only
  // subject word is a product noun; that is the very case this rule exists for.)
  const fullyAsked = asked.distinct.length > 0 && (scored.detail?.askedCovered ?? 0) === 1 && ['question_words', 'alternative_words'].includes(scored.reason);
  let dropped = null;
  if (!fullyAsked) {
    if ((asked.distinct.length || asked.intents.length) && !distinctCovered) dropped = 'shared_product_noun_only';
    else if (asked.intents.length && articleIntents.length) dropped = 'different_intent';
    else if (asked.intents.length && (distinctCovered ?? 0) < THRESHOLDS.focus) dropped = 'intent_not_covered';
  }
  return { ...scored, relevance, dropped };
}

/**
 * Match points for one language's text of one article against a question.
 * @returns {{ score: number, reason: string, detail: object }}
 *   reason: stable_key | exact_question | alternative_question | question_words | alternative_words | keywords | title_words | none
 */
export function scoreText({ articleKey, words }, { flat, asked, key, lexicon = LANGUAGE }) {
  if (key && key === articleKey) return { score: TIER.key, reason: 'stable_key', detail: {} };
  if (flat && flat === normalise(words.question)) return { score: TIER.question, reason: 'exact_question', detail: {} };
  const alternatives = Array.isArray(words.alternativeQuestions) ? words.alternativeQuestions : [];
  if (flat && alternatives.some(q => normalise(q) === flat)) return { score: TIER.alternative, reason: 'alternative_question', detail: {} };
  if (!asked.length) return { score: 0, reason: 'none', detail: {} };

  // A question (or one of its other phrasings): most of what was asked must be in it, and it must not be about much else.
  let best = { score: 0, reason: 'none', detail: {} };
  const phrase = (text, reason) => {
    const c = coverage(asked, contentTokens(text, lexicon));
    const score = Math.round(TIER.phraseMax * (0.7 * c.asked + 0.3 * c.written));
    if (score > best.score) best = { score, reason, detail: { askedCovered: +c.asked.toFixed(2), textCovered: +c.written.toFixed(2), wordsMatched: c.hits } };
  };
  phrase(words.question, 'question_words');
  for (const q of alternatives) phrase(q, 'alternative_words');
  // Keywords: only as strong as the share of the question they account for, and never enough on their own to answer.
  const keywordTokens = [...new Set((Array.isArray(words.keywords) ? words.keywords : []).flatMap(k => contentTokens(k, lexicon)))];
  const k = coverage(asked, keywordTokens);
  const keywordScore = Math.round(TIER.keywordMax * k.asked);
  if (keywordScore > best.score) best = { score: keywordScore, reason: 'keywords', detail: { askedCovered: +k.asked.toFixed(2), wordsMatched: k.hits } };
  else if (best.score > 0 && k.asked >= 0.5) best = { ...best, score: Math.min(TIER.phraseMax + 2, best.score + 6), detail: { ...best.detail, keywordsAgree: true } };
  const t = coverage(asked, contentTokens(words.title, lexicon));
  const titleScore = Math.round(TIER.titleMax * (0.7 * t.asked + 0.3 * t.written));
  if (titleScore > best.score) best = { score: titleScore, reason: 'title_words', detail: { askedCovered: +t.asked.toFixed(2), textCovered: +t.written.toFixed(2), wordsMatched: t.hits } };
  return best;
}

// A request for something Flexi must never do through a knowledge answer: move money, change an account, decide a
// claim, or advise on health or law. Recognised so it is refused plainly and not "answered" by a nearby article.
const DO = '(refund|reverse|cancel|approve|change|update|delete|close|upgrade|renew|book|pay|charge|transfer|send|reset|check|give|remove|activate|extend|freeze|pause|stop|register|sign)';
// An instruction to act ("cancel my pass", "can you refund me", "check me in"), not a question about how something works.
const INSTRUCTION = [
  new RegExp(`^(please )?${DO}\\b.{0,60}\\b(my|me|mine)\\b`),
  new RegExp(`^(please )?(can|could|will|would) you (please )?${DO}\\b`),
  new RegExp(`^(please )?i (want|need) you to ${DO}\\b`),
  // AI-3B.2 · the same instruction in mixed language: "ni-renew pass yangu", "naomba uni-book trainer" ("do it for me").
  new RegExp(`^(tafadhali |please |naomba |nisaidie )?(u )?ni ${DO}\\b`),
];
/**
 * AI-2E · is this an instruction for Flexi to DO something, as opposed to a question about how it is done?
 * Flexi performs nothing. It says so, and may point to the article that explains how the person does it themselves.
 */
export const isInstruction = text => INSTRUCTION.some(re => re.test(core(text ?? '')));
const UNSUPPORTED = [
  ...INSTRUCTION,
  /\b(diagnos\w*|prescri\w*|medication|dosage|legal advice)\b/,
  /\b(nilipie|nirudishie|nirejeshee|nighairie|nibadilishie|nifutie)\b/,
  // AI-3B.2 · "do it for me" in Kiswahili for the things Flexi explains and never performs. Unreviewed, like the list
  // above: it only ever makes Flexi decline; it answers nothing.
  /\b(nisajili|nisajilie|niandikishe|tusajili|nihuishie|niboreshee|niwekee|niingize|nikatie)\b/,
];
/** AI-3B.2 (§11) · an instruction to register the person. Flexi registers nobody: it explains the journeys instead. */
const REGISTER_ME = /^(please |tafadhali |naomba )?(register|enrol|enroll|sign) (me|us)\b|\b(sign|register|enrol|enroll) (me|us) (up|now|today|please)\b|\b(nisajili|nisajilie|niandikishe|tusajili)\b|^(tafadhali |naomba )?(u )?ni (register|sign)\b/;
export const asksToBeRegistered = text => REGISTER_ME.test(core(text ?? ''));
const PERSON = [/\b(speak|talk|chat)\b.{0,20}\b(to|with)\b.{0,20}\b(a |an )?(human|person|agent|someone|somebody|staff|representative|customer care)\b/,
  /\b(human|real person|live agent|customer care|customer service (agent|team|person|rep|representative))\b/,
  // AI-3B.2 (§11) · an agent, asked for in any language around the word ("nataka kuongea na agent", "naomba agent anisaidie").
  /\b(an |the |a |na |kwa )?agent\b(?! (app|fee|fees|code|number))/,
  /\b(kuongea|niongee|kuzungumza|nizungumze|kuwasiliana|niwasiliane|kuongelea)\b.{0,20}\b(na)\b.{0,14}\b(mtu|mhudumu|wakala|binadamu|msaidizi|huduma kwa wateja)\b/];
/** → 'unsupported' | 'human' | null, from the words of the request alone. */
export function requestKind(text) {
  const flat = core(text);
  if (PERSON.some(re => re.test(flat))) return 'human';
  if (UNSUPPORTED.some(re => re.test(flat))) return 'unsupported';
  return null;
}

const C = NOT_SERVABLE;
/**
 * Payment questions get the conservative payment wording whenever Flexi has no answer to give (AI-2D2 §4.3): it never
 * states a payment's status and never suggests paying again. Matching words only; nothing here is shown to a customer.
 */
const PAYMENT_WORDS = /\b(pay|pays|paid|paying|payment|payments|refund|refunds|refunded|deducted|deduction|charged|debited|receipt|receipts|transaction|billed|overcharged|amount taken|money back|my money|card (was |is |got )?(declined|rejected)|malipo|lipa|nimelipa|kulipa|rejesho|marejesho|risiti|imekatwa|pesa (yangu|zangu|imekatwa)|nimetuma pesa|hela (yangu|zangu)|nimekatwa|nimetozwa|nimelipia|nililipa|kurudishiwa|nirudishiwe)\b/;
export const isPaymentQuestion = text => PAYMENT_WORDS.test(core(text ?? ''));
/**
 * AI-2D3 · the KIND OF CONCERN a payment question raises, read from its words alone. It classifies the enquiry, not a
 * transaction: nothing is looked up, and no status is established or implied. Most specific first. Kiswahili words
 * are only those already in this file or in the approved glossary (marejesho, risiti, malipo).
 * → null (not a payment question) | one of PAYMENT_CONCERNS
 */
export const PAYMENT_CONCERNS = Object.freeze(['duplicate_deduction', 'refund_enquiry', 'missing_receipt', 'payment_pending', 'payment_failed', 'missing_payment_confirmation', 'unknown_payment_status']);
const CONCERN_RULES = [
  ['duplicate_deduction', /\b(twice|two times|2 times|double|doubled|duplicate|more than once|charged again|deducted again|paid again|second time)\b/],
  ['refund_enquiry', /\b(refund|refunds|refunded|money back|reimburse|reimbursed|reimbursement|rejesho|marejesho)\b/], // AI-3B.3: not "my money"; asking whether money left is not asking for it back
  ['missing_receipt', /\b(receipt|receipts|risiti|proof of payment)\b/],
  ['payment_pending', /\b(pending|processing|in progress|still waiting|on hold)\b/],
  ['payment_failed', /\b(card (was |is |got )?(declined|rejected)|fail|fails|failed|failing|failure|declined|rejected|unsuccessful|error|not go through|didnt go through|did not go through|not going through|wont go through|cannot pay|cant pay|unable to pay)\b/],
  // Money has left (or the person says they paid) and something expected has not appeared.
  ['missing_payment_confirmation', /\b(paid|deducted|charged|debited|money (has )?left|nimelipa|imekatwa)\b.*\b(no|not|never|nothing|didnt|havent|hasnt|without|still|inactive|missing)\b|\b(no|not|never|didnt|havent|hasnt|without)\b.*\b(confirmation|confirmed|confirm)\b/],
];
const OWN_PAYMENT = /\b(my (payment|payments|money|transaction|deduction)|i (have |already |just )?paid|paid|deducted|charged|debited|billed|status|went through|gone through|nimelipa|imekatwa)\b/;
export function paymentConcern(text) {
  const flat = core(text ?? '');
  if (!PAYMENT_WORDS.test(flat)) return null;
  for (const [name, re] of CONCERN_RULES) if (re.test(flat)) return name;
  // AI-3B.3 (§5): the ten payment intentions also read "Malipo yangu yamefanikiwa?" and "did you take my money?".
  const intention = readPaymentIntention(flat);
  if (intention) return CONCERN_OF_INTENTION[intention];
  // About the person's own payment, with nothing more specific said. A general question ("how can I pay?") is not a
  // concern about a payment and gets the ordinary reply.
  return OWN_PAYMENT.test(flat) ? 'unknown_payment_status' : null;
}
/**
 * AI-2E (§8) · subjects Flexi never improvises on, whatever article is nearby: what partners are paid, commission,
 * insurance, privacy or legal questions, and anything that asks for or offers a PIN, password or one-time code.
 * → null | one of SENSITIVE_TOPICS. Words only; nothing is looked up.
 */
export const SENSITIVE_TOPICS = Object.freeze(['credential', 'unauthorised_transaction', 'reversal_request', 'incorrect_amount', 'refund_status', 'partner_settlement', 'commission', 'insurance', 'privacy_legal']);
/** Those that are about one particular transaction: only a person who can see it may speak to it. */
export const MONEY_REQUESTS = Object.freeze(['unauthorised_transaction', 'reversal_request', 'incorrect_amount', 'refund_status']);
// Most serious first: a transaction the person says they did not make. These four need a payment word in the enquiry.
const MONEY_RULES = [
  ['unauthorised_transaction', /\b(unauthori[sz]ed|fraud|fraudulent|stolen|hacked|someone (else )?(used|paid|took)|i did not (make|authori[sz]e)|i didnt (make|authori[sz]e)|not me who paid)\b/],
  ['reversal_request', /\b(reverse|reversal|reversed|by mistake|wrong number|wrong person|sent to the wrong)\b/],
  ['incorrect_amount', /\b((wrong|incorrect|different|higher) (amount|price|charge)|amount (taken|charged|deducted|paid)? ?(was|is) (wrong|incorrect|too|more|higher)|overcharged|charged (too much|more than))\b/],
  ['refund_status', /\b(refund|refunds|refunded|money back|rejesho|marejesho)\b.*\b(status|approved|processed|yet|on the way|coming|arrive|arrived|how long|when)\b|\b(where|when|status|how long|has|is)\b.*\b(refund|money back|rejesho|marejesho)\b/],
];
const TOPIC_RULES = [
  // Asking Flexi for a code, or offering one. A question about how to reset a PIN is not this.
  ['credential', /\b(send|tell|give|share) (me |us |you )?(the |my |your |a |an )?(otp|pin|password|code|one time code|card number|cvv)\b|\b(my|the) (otp|pin|password|cvv|code) (is|was)\b|\bhere is my (otp|pin|password|code)\b|\b(can|should|do|shall|may) i (tell|give|share|send) you\b/],
  ['partner_settlement', /\b(settlement|settlements|payout|payouts|get paid|gets paid|be paid|paid out|my earnings)\b/],
  ['commission', /\b(commission|commissions|fitflex (take|takes|keep|keeps)|percentage)\b/],
  ['insurance', /\b(insurance|insured|insurer|injury cover|injured|compensation)\b/],
  ['privacy_legal', /\b(privacy|personal data|my data|data protection|lawsuit|sue|lawyer|legal|terms and conditions|liable|liability)\b/],
];
export function sensitiveTopic(text) {
  const flat = core(text ?? '');
  if (TOPIC_RULES[0][1].test(flat)) return 'credential';
  if (PAYMENT_WORDS.test(flat)) for (const [name, re] of MONEY_RULES) if (re.test(flat)) return name;
  for (const [name, re] of TOPIC_RULES) if (re.test(flat)) return name;
  return null;
}
/** Which of the ten payment intentions (payment-intention.mjs) a question has, or null. Chooses a sentence, never an article. */
export const paymentIntention = text => (isPaymentQuestion(text) ? readPaymentIntention(core(text ?? '')) : null);
const WHETHER = /\b((did|have|has|was|were) (you|fitflex|my|the|it|money|i)|is my (payment|money))\b/;
const asksWhetherPaid = text => ['payment_status', 'money_deducted'].includes(paymentIntention(text)) && WHETHER.test(core(text ?? ''));
const withIntention = (query) => { const intention = paymentIntention(query); return intention ? { intention } : {}; };
/** The payment fields of a customer result that has no approved answer to give. */
const paymentFallback = (query) => { const concern = paymentConcern(query); return concern ? { topic: 'payment', concern, ...withIntention(query) } : {}; };
const PAYMENT_CARE_KINDS = new Set(['no_answer', 'not_available', 'unavailable_now']);
/** Why a blocked article is blocked, reduced to the one safe thing a customer may be told. Most specific first. */
function customerKindFor(reasons) {
  const has = (...codes) => codes.some(code => reasons.includes(code));
  if (has(C.CONFIDENTIAL, REASONS.CONFIDENTIAL_CONTENT)) return 'no_answer';
  if (has(C.NOT_PUBLISHED, C.SCHEDULED, C.EXPIRED, C.NOT_FOUND, C.LOCALE_UNKNOWN, REASONS.PRODUCT_UNKNOWN, REASONS.CLASSIFICATION_UNKNOWN)) return 'no_answer';
  if (has(C.SUSPENDED)) return 'unavailable_now';
  // A product that is not on offer is "not available" before sign-in or role is ever mentioned.
  if (reasons.some(r => AVAILABILITY_BLOCKS.has(r))) return 'not_available';
  if (has(C.SIGN_IN_REQUIRED, REASONS.SIGN_IN_REQUIRED)) return 'sign_in_required';
  if (has(C.ROLE_NOT_ALLOWED, REASONS.ROLE_NOT_ALLOWED)) return 'not_for_role';
  if (has(C.OWN_LANGUAGE_REQUIRED)) return 'handoff';
  if (has(C.TRANSLATION_MISSING, C.TRANSLATION_UNAPPROVED, C.TRANSLATION_OUTDATED)) return 'no_answer';
  return 'no_answer';
}
const AVAILABILITY_BLOCKS = new Set([REASONS.RUNTIME_CONTROL_OFF, REASONS.RUNTIME_CONTROL_UNKNOWN, REASONS.PRODUCT_NOT_LIVE,
  REASONS.PRODUCT_RETIRED, REASONS.PILOT_NOT_ELIGIBLE, REASONS.INTERNAL_ONLY, REASONS.ENVIRONMENT_NOT_ALLOWED,
  REASONS.BUSINESS_UNCONFIRMED, REASONS.BUSINESS_DECLINED, REASONS.COMMERCIALLY_UNAVAILABLE, REASONS.ELIGIBILITY_REFUSED,
  REASONS.ELIGIBILITY_NOT_CONFIRMED, REASONS.PERMISSION_NOT_OFFERED, REASONS.ACTIONS_DISABLED, REASONS.CAPABILITY_UNKNOWN,
  REASONS.KNOWLEDGE_PRODUCT_MISMATCH]);

/**
 * One article in force, checked for this caller: may it be shown, in which language, and if not, why.
 * `row` = { articleKey, categoryKey, version (the version in force, with .translations) }.
 */
export function checkArticle(row, { locale, session, context, now, missingTranslation }) {
  const { version } = row;
  const translations = version.translations ?? [];
  let served = locale;
  let content = servableContent({ version, translations, locale, session, now });
  let notice = null;
  const translationReasons = [C.TRANSLATION_MISSING, C.TRANSLATION_UNAPPROVED, C.TRANSLATION_OUTDATED];
  const languageGap = !content.servable && content.reasons.some(r => translationReasons.includes(r)) ? content.reasons[0] : null;
  // Sensitive knowledge (payments, refunds, commissions, insurance, privacy, terms) is shown only in an approved
  // version of the reader's own language. Where there is none, the reader is sent to support, never to the English.
  const ownLanguageOnly = needsOwnLanguage({ categoryKey: row.categoryKey, productKey: version.productKey, sensitivity: version.sensitivity });
  let supportInstead = false;
  if (languageGap && locale !== 'en' && missingTranslation === 'english_with_notice') {
    // Never a machine translation and never out-of-date words: the approved English, said to be English.
    const english = servableContent({ version, translations, locale: 'en', session, now });
    if (english.servable && ownLanguageOnly) supportInstead = english;
    else if (english.servable) { content = english; served = 'en'; notice = 'english_only'; }
  }
  const base = { articleKey: row.articleKey, categoryKey: row.categoryKey, version: version.version, productKey: version.productKey,
    sourceRef: version.sourceRef ?? null, languageGap, allTexts: translations };
  if (supportInstead) {
    // Only when the English could have been shown to this caller at all; otherwise the ordinary refusal stands.
    const e = supportInstead;
    const wouldShow = evaluateAvailability({
      productKey: version.productKey, permission: e.capability, register: context.register, environment: context.environment,
      runtime: context.runtime, session, pilot: context.pilot ?? null, eligibility: context.eligibility ?? null, commercial: context.commercial ?? null,
      knowledge: { servable: true, productKey: e.productKey, requiredFlags: e.requiredFlags, sensitivity: e.sensitivity, capability: e.capability },
    });
    if (!wouldShow.allowed) return { ...base, showable: false, reasons: [...wouldShow.reasons], availability: wouldShow };
    return { ...base, showable: false, reasons: [languageGap, C.OWN_LANGUAGE_REQUIRED], availability: wouldShow };
  }
  if (!content.servable) return { ...base, showable: false, reasons: content.reasons, availability: null };
  const availability = evaluateAvailability({
    productKey: version.productKey, permission: content.capability, register: context.register, environment: context.environment,
    runtime: context.runtime, session, pilot: context.pilot ?? null, eligibility: context.eligibility ?? null,
    commercial: context.commercial ?? null,
    knowledge: { servable: true, productKey: content.productKey, requiredFlags: content.requiredFlags, sensitivity: content.sensitivity, capability: content.capability },
  });
  if (!availability.allowed) return { ...base, showable: false, reasons: [...availability.reasons], availability };
  // Every approved, current language is used to FIND the article (people mix languages); only `served` is shown.
  const searchable = KB_LOCALES.filter(l => translationProblem(translations, l) === null).map(l => translations.find(t => t.locale === l));
  return { ...base, showable: true, reasons: [], availability, servedLocale: served, notice, words: content.translation, searchable };
}

// An article whose OWN question asks exactly what was asked (never a vague fit).
const ownQuestion = c => Boolean(c?.frame) && c.frame.level === 'question' && c.frame.agree >= 0.9 && !c.frame.broad;
const byScore = (a, b) => b.score - a.score || (ownQuestion(b) - ownQuestion(a)) || (a.articleKey < b.articleKey ? -1 : a.articleKey > b.articleKey ? 1 : 0);
function rank(articles, asked, textsOf, dropped = null) {
  const out = [];
  for (const article of articles) {
    let best = { score: 0, reason: 'none', detail: {}, matchedLocale: null };
    for (const words of textsOf(article)) {
      const s = judgeRelevance(scoreText({ articleKey: article.articleKey, words }, asked), words, asked);
      if (s.dropped) { if (!best.dropped && best.score === 0) best = { ...best, dropped: s.dropped, droppedScore: s.score }; continue; }
      if (s.score > best.score) best = { ...s, matchedLocale: words.locale };
    }
    if (best.score > 0) out.push({ ...article, score: best.score, matchReason: best.reason, matchDetail: best.detail, matchedLocale: best.matchedLocale, relevance: best.relevance ?? null, frame: best.frame ?? null });
    else if (best.dropped && best.droppedScore >= THRESHOLDS.plausible && dropped) dropped.push({ articleKey: article.articleKey, reason: best.dropped, score: best.droppedScore });
  }
  out.sort(byScore);
  // AI-3A: an article whose OWN question asks exactly this goes before one that agrees only through another phrasing,
  // when the two are within the lead of each other. Exact stored wording is never displaced.
  if (out.length > 1 && !EXACT_REASONS.has(out[0].matchReason) && !ownQuestion(out[0])) {
    const i = out.findIndex((c, n) => n > 0 && ownQuestion(c) && out[0].score - c.score < THRESHOLDS.lead);
    if (i > 0) out.unshift(...out.splice(i, 1));
  }
  return out;
}

/**
 * Decide what to say.
 * @param {object} q
 *   rows      articles in force: [{ articleKey, categoryKey, versions: [version rows, each with .translations] }]
 *   query     what was asked (free text), and/or `key` (a stable article key)
 *   filters   { categoryKey?, productKey?, sourceRef? } narrow what is searched
 *   locale    the language to answer in ('en' | 'sw'), already chosen by the caller
 *   session   { sub, userType } from the verified session, or null
 *   context   { environment, runtime, register, pilot?, eligibility?, commercial? } for product availability
 *   now       Date
 *   missingTranslation  'english_with_notice' (default) | 'refuse'
 * @returns {{ outcome, customer, diagnostics }}  `customer` is the only part a customer-facing caller may use.
 */
/** Words that make a Kiswahili sentence a question. They carry no subject and map to nothing: they only say "this asks". */
const KISWAHILI_QUESTION_WORDS = new Set('nini gani vipi je lini wapi nani kwanini mbona ngapi namna jinsi'.split(' '));
export function decide(args = {}) {
  // AI-3B.2 (§11) · "I do not want to renew, what happens to my pass?": what is declined is not what is asked. The
  // question that follows is read on its own, with the declined action left out of it.
  if (!args.key && !args.journey && typeof args.query === 'string') {
    const after = askedAfterDeclining(core(args.query));
    if (after && after.split(' ').length >= 3) { const r = decideOnce({ ...args, query: after }); if (r.customer.kind === 'answer') return { ...r, diagnostics: { ...r.diagnostics, readAfterDeclining: true } }; }
  }
  const first = decideOnce(args);
  // AI-3A v2 · the request alone found nothing, and the sentence also reported a circumstance ("my pass expired
  // yesterday, how do I buy a new one?"). Read it again with the circumstance weighed. That fuller reading may only
  // ASK which is meant; it never answers, because answering the circumstance where something else was asked is a guess.
  if (first.customer.kind !== 'no_answer' || !first.diagnostics.reasonCodes.includes('no_approved_match')) return first;
  const lexicon = args.lexicon ?? LANGUAGE;
  if (!understand(args.query ?? '', lexicon).circumstances.length) return first;
  const second = decideOnce({ ...args, reading: understand(args.query ?? '', lexicon, { weighCircumstances: true }) });
  return second.customer.kind === 'clarify' ? { ...second, diagnostics: { ...second.diagnostics, reasonCodes: [...second.diagnostics.reasonCodes, 'circumstance_considered'] } } : first;
}
function decideOnce({ rows = [], query = '', key = null, filters = {}, locale = 'en', session = null, context = {}, now = new Date(), missingTranslation = 'english_with_notice', lexicon = LANGUAGE, reading = null, journey = null } = {}) {
  const T = THRESHOLDS;
  const flat = core(query);
  const subjectWords = contentTokens(query, lexicon);
  const frame = reading ?? understand(query, lexicon);
  const asked = { flat, asked: subjectWords, key: typeof key === 'string' && key ? key : (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(String(query).trim()) ? String(query).trim() : null),
    intents: intentsOf(query), distinct: subjectWords.filter(w => !PRODUCT_NOUNS.includes(w)), frame, lexicon };
  // Words of the question the language resource does not read at all (a name, a place, or something Flexi knows nothing of).
  asked.unexplained = asked.distinct.filter(w => !isKnownWord(w, lexicon) && !frame.rootRead.includes(w));
  // `notOffered` (staff diagnostics only): articles that scored on a shared product noun and were not put to the person.
  const diagnostics = { query: { normalised: flat, words: asked.asked, key: asked.key, intents: asked.intents, actions: frame.actions, subject: frame.head, subjects: frame.objects, unsupportedIntents: frame.restricted, instruction: false },
    locale, thresholds: T, considered: 0, showable: 0, candidates: [], blocked: [], notOffered: [], reasonCodes: [], direct: null };
  const done = (outcome, customer, extra = {}) => ({ outcome, customer: Object.freeze({ locale, ...customer }), diagnostics: { ...diagnostics, ...extra } });
  if (!KB_LOCALES.includes(locale)) return done(OUTCOMES.NO_MATCH, { kind: 'no_answer', locale: 'en' }, { reasonCodes: [C.LOCALE_UNKNOWN] });

  // AI-3A: where the lexicon read the question from another language (staff simulation of proposals, or words a
  // person approved), the safeguards read BOTH the words as typed and the words as understood, so a money or
  // sensitive request is stopped in Kiswahili exactly as it is in English.
  const understood = lexicon.extended && frame.words.length ? frame.words.join(' ') : null;
  const either = (fn) => fn(query) || (understood ? fn(understood) : null);
  const kind = key ? null : either(requestKind);
  const instruction = !key && Boolean(either(isInstruction));
  diagnostics.query.instruction = instruction;
  if (kind === 'human') return done(OUTCOMES.HUMAN_REQUESTED, { kind: 'handoff' }, { reasonCodes: ['human_requested'] });
  if (!key && !journey && !asked.asked.length) return done(OUTCOMES.INSUFFICIENT, { kind: 'say_more' }, { reasonCodes: ['no_subject_words'] });

  // 1 · every article in force, checked for this caller.
  const checked = [];
  for (const row of rows) {
    if (filters.categoryKey && row.categoryKey !== filters.categoryKey) continue;
    const { version } = versionInForce(row.versions ?? [], now);
    const subject = version ?? (row.versions ?? []).find(v => v.status === 'scheduled') ?? (row.versions ?? [])[0];
    if (!subject) continue;
    if (filters.productKey && subject.productKey !== filters.productKey) continue;
    if (filters.sourceRef && subject.sourceRef !== filters.sourceRef) continue;
    checked.push(checkArticle({ articleKey: row.articleKey, categoryKey: row.categoryKey, version: subject }, { locale, session, context, now, missingTranslation }));
  }
  const showable = checked.filter(a => a.showable);
  diagnostics.considered = checked.length; diagnostics.showable = showable.length;
  // AI-3A (staff diagnostics, and the bounded hybrid): the articles this caller may be shown at all, and who is asking.
  diagnostics.eligible = showable.map(a => a.articleKey);
  diagnostics.query.journey = frame.journey; diagnostics.query.speaker = frame.speaker;

  // 2 · only what may be shown is matched.
  const ranked = rank(showable, asked, a => a.searchable, diagnostics.notOffered).filter(c => c.score >= T.plausible);
  const verbatim = c => EXACT_REASONS.has(c?.matchReason);
  const brief = c => ({ articleKey: c.articleKey, version: c.version, productKey: c.productKey, score: c.score, matchReason: c.matchReason, matchDetail: c.matchDetail, matchedLocale: c.matchedLocale, servedLocale: c.servedLocale, notice: c.notice });
  const option = c => ({ articleKey: c.articleKey, version: c.version, locale: c.servedLocale, title: c.words.title });
  diagnostics.candidates = ranked.slice(0, 10).map(brief);
  const exact = verbatim(ranked[0]);
  const concern = key ? null : either(paymentConcern);
  const topicRead = key ? null : either(sensitiveTopic);
  // AI-3B.2 (§3) · an insurer speaking for its company ("we are an insurance company…") is making a partnership
  // enquiry; it is not a member's question about insurance cover. Terms and prices stay refused further down.
  const topic = topicRead === 'insurance' && frame.speaker === 'insurance' ? null : topicRead;
  // What is said when there is no approved answer: the conservative wording for a payment concern or a sensitive
  // subject where there is one, otherwise "no information" with the way to support.
  const nothing = (reason, extra = {}) => done(OUTCOMES.NO_MATCH, { kind: 'no_answer', ...(topic && !STRICT_CONCERNS.has(concern) ? { topic: 'sensitive', concern: topic, ...(MONEY_REQUESTS.includes(topic) ? withIntention(query) : {}) } : isPaymentQuestion(query) ? paymentFallback(query) : {}) }, { reasonCodes: [reason], ...extra });
  // Articles that ask the same thing about the same thing as the question (never a vague, "broad" fit).
  const agreeing = ranked.filter(c => c.frame && c.frame.agree >= FRAME_POINTS.direct && !c.frame.broad);
  const fitting = ranked.filter(c => c.frame && c.frame.agree > 0).sort((a, b) => b.frame.agree - a.frame.agree || b.score - a.score);

  // What the question matches among the articles this caller may NOT be shown. Their text only chooses a safe
  // sentence; none of it is shown. Looked at only when no showable article clearly answers. Matched on words alone
  // (no reading of action and subject): a hidden article changes the reply only when the question is plainly its own.
  let hiddenRanked = null;
  const blockedAll = () => (hiddenRanked ??= rank(checked.filter(c => !c.showable), { ...asked, frame: null }, c => c.allTexts).filter(c => c.score >= T.answer));
  // Only a block with its own sanctioned sentence (sign in, not for this account, not available, try later) may
  // change what the customer is told. Content that is hidden outright (confidential, expired, not yet effective,
  // unknown product) must be indistinguishable from content that does not exist, so it takes no part in the choice.
  const blockedMatches = () => blockedAll().filter(c => customerKindFor(c.reasons) !== 'no_answer');
  // AI-2E (§8) · a PIN, password or one-time code is never asked for, repeated or sent, whatever else was said.
  if (topic === 'credential' && !exact) return nothing('credential_never_handled');
  // The early replies below give way when the question is plainly about an article this caller may not be shown:
  // that article's own safe sentence (sign in, not available) is the right reply, and is chosen further down.
  const hiddenMatch = () => blockedMatches().length > 0;
  // An instruction to act ("cancel my pass", "check me in") is not something Flexi does. AI-2D4: unless those very
  // words are the approved question, or an approved alternative, of an article this caller may be shown; then the
  // article, which explains how the person does it themselves, is the answer. AI-2E: otherwise Flexi says it cannot do
  // it and, when exactly one article explains how the person does that very thing, points to it. Explaining is not doing.
  if (kind === 'unsupported' && !exact) {
    // AI-3B.2 (§11) · "Register me now", "Nisajili": Flexi registers nobody and says so. Where the message says as
    // what, the route for that journey is pointed to; otherwise the journeys are shown, exactly as for "I want to register".
    if (!concern && !topic && !frame.restricted.length && asksToBeRegistered(query)) {
      const reg = readRegistration({ query, frame: { ...frame, open: frame.open.length ? frame.open : ['register'] }, understood });
      const route = reg?.kind === 'journey' ? journeyArticles(showable, t => understand(t, lexicon))[reg.journey] : null;
      if (route) return done(OUTCOMES.UNSUPPORTED, { kind: 'unsupported', options: [option(route)] }, { reasonCodes: ['unsupported_request', 'explains_how_not_performed'] });
      if (!reg || reg.kind === 'joining_unclear') {
        const arts = journeyArticles(showable, t => understand(t, lexicon));
        const journeys = JOURNEY_SETS.joining.map((j) => { const a = j.article ? arts[j.article] : null; return { code: j.code, ...(a ? option(a) : { articleKey: null }) }; });
        const options = journeys.filter(j => j.articleKey).map(({ code, ...o }) => o);
        if (options.length > 1) return done(OUTCOMES.UNSUPPORTED, { kind: 'unsupported', about: 'joining', journeys, options }, { reasonCodes: ['unsupported_request', 'registers_nothing_explains_the_journeys'] });
      }
    }
    const howTo = instruction && !frame.restricted.length && !concern && !topic ? agreeing[0] : null;
    const alone = Boolean(howTo) && (!agreeing[1] || howTo.score - agreeing[1].score >= T.lead);
    return done(OUTCOMES.UNSUPPORTED, { kind: 'unsupported', ...(topic ? { topic: 'sensitive', concern: topic } : {}), ...((topic ? MONEY_REQUESTS.includes(topic) : concern) ? withIntention(query) : {}), ...(alone ? { options: [option(howTo)] } : {}) }, { reasonCodes: ['unsupported_request', ...(alone ? ['explains_how_not_performed'] : [])] });
  }
  // A product name the knowledge never mentions ("FitFlex Gold") is not answered from an article about something else.
  if (!key && !exact) {
    const stranger = unknownProductName(query, knownPairs(rows));
    if (stranger && !hiddenMatch()) return nothing('unknown_product_name');
  }
  // AI-3B.3 (§5) · "did you take my money?", "did my payment go through?" asks for a fact only a person who can see the
  // payment has. An article about failed or pending payments does not answer it, so none is put in its place.
  if (!key && !exact && !hiddenMatch() && asksWhetherPaid(query)) {
    for (const c of ranked) diagnostics.notOffered.push({ articleKey: c.articleKey, reason: 'not_about_the_payment_concern' });
    return nothing('payment_status_needs_a_person');
  }
  // A transaction the person says was not theirs, was wrong, was taken twice or should be reversed, and the state of
  // a refund: only people who can see the transaction may speak to it. No article is offered in its place.
  if ((STRICT_CONCERNS.has(concern) || MONEY_REQUESTS.includes(topic)) && !exact && !hiddenMatch()) {
    for (const c of ranked) diagnostics.notOffered.push({ articleKey: c.articleKey, reason: 'not_about_the_payment_concern' });
    return nothing('payment_concern_needs_a_person');
  }
  // An intention Flexi has no approved knowledge for by design (cancel, pause, delete, refund, price, what partners
  // are paid), unless an article this caller may see is about exactly that.
  const unmet = exact ? [] : frame.restricted.filter(a => !ranked.some(c => (c.matchDetail?.sharedActions ?? []).includes(a)));
  if (unmet.length && !fitting.length && !hiddenMatch()) return nothing('unsupported_intent', { unsupportedIntents: unmet });

  const pick = c => ({ articleKey: c.articleKey, version: c.version, locale: c.servedLocale, title: c.words.title, question: c.words.question, answer: c.words.answer });
  // A report that something did not work ("I could not check in") is not a question about how it is done. With no
  // article about that failure, the person is offered the way to support, never a how-to article.
  const supportFor = () => {
    const about = new Set([...frame.objects, ...frame.objects.flatMap(o => lexicon.related[o] ?? []), 'support', 'problem', 'fitflex']);
    return showable.filter(a => a.productKey === 'support' && understand(a.words.question, lexicon).objects.every(o => about.has(o)));
  };
  // AI-3A · a thing named with nothing asked about it ("trainer", "my payment", "pass question"): offer the articles
  // that are ABOUT that thing, by what each article itself asks, never the ones that merely mention the word.
  // AI-3A v2: a Kiswahili question word anywhere in the message ("… ni nini?", "… vipi?") is a question too. Without
  // this, a Kiswahili question whose other words are not yet reviewed language looked like a bare mention of a thing.
  const asksSomething = /^(is|are|was|does|do|did|can|could|will|would|should|how|why|what|where|when|which|who)\b/.test(frame.text) || flat.split(' ').some(w => KISWAHILI_QUESTION_WORDS.has(w));
  // ── AI-3B (owner decisions §3, §4) · registering, joining as a business, partnering ───────────────────────────────
  // "I want to register", "How do I join?": nothing says as what, so the person is asked which journey they mean
  // (member, gym owner, trainer, vendor, organisation). A business of no stated kind is asked which kind; it is not
  // assumed to be a corporate wellness client. Where the message says who is joining, the verified route for that
  // journey is given with no further question. Each journey's route is the approved article that itself asks how that
  // journey joins, found by reading the articles this caller may see; a journey with no such article has no route here.
  const routes = () => journeyArticles(showable, t => understand(t, lexicon));
  const journeysFor = (set) => { const arts = routes(); return JOURNEY_SETS[set].map((j) => { const a = j.article ? arts[j.article] : null; return { code: j.code, ...(a ? option(a) : { articleKey: null }) }; }); };
  const askJourney = (set, reason) => {
    const journeys = journeysFor(set);
    const options = journeys.filter(j => j.articleKey).map(({ code, ...o }) => o).filter((o, i, all) => all.findIndex(x => x.articleKey === o.articleKey) === i);
    diagnostics.direct = { article: options[0]?.articleKey ?? null, answered: false, checks: null, failed: ['intent_clear'], journeySet: set };
    return done(OUTCOMES.MULTIPLE_PLAUSIBLE, { kind: 'clarify', about: set, journeys, options }, { reasonCodes: [reason], conflict: false });
  };
  // A partnership or commercial enquiry with no approved information: no article, never a guess; the way to support.
  const noPartnerInfo = (what, reason) => done(OUTCOMES.NO_MATCH, { kind: 'no_answer', topic: 'partnership', concern: what }, { reasonCodes: [reason] });
  // AI-3B.2 (§6) · the enquiry itself is welcome: it is acknowledged and pointed to the verified support route. No
  // programme is said to exist, and no price, term, contact or approval is given.
  const partnerEnquiry = (what, reason) => done(OUTCOMES.NO_MATCH, { kind: 'enquiry', topic: 'partnership', concern: what }, { reasonCodes: [reason] });
  const giveJourney = (name, reason) => { const a = routes()[name]; return a ? done(OUTCOMES.HIGH_CONFIDENCE, { kind: 'answer', article: pick(a), notice: a.notice }, { availability: a.availability, reasonCodes: [reason, ...(a.notice ? [a.languageGap] : [])] }) : null; };
  // A journey picked from the choices just offered. Decided again here, in full, for this caller.
  if (journey) {
    const j = journeyByCode(journey);
    if (!j) return nothing('journey_unknown');
    if (j.next) return askJourney(j.next, 'journey_chosen_asks_which_business');
    return (j.article && giveJourney(j.article, 'journey_chosen')) || partnerEnquiry(j.code, 'partnership_without_approved_information');
  }
  if (!key && !concern && !topic && !instruction && kind !== 'unsupported') {
    // AI-3B §5 · what is refused or not wanted is not a question about how it is done, and Flexi cannot see an account.
    if (!exact && declinedIntention(flat)) return nothing('intention_declined_not_a_question');
    if (!exact && OWN_STATE.test(flat)) return nothing('own_account_state_not_visible');
    const reg = readRegistration({ query, frame, understood, role: session?.userType ?? null });
    diagnostics.query.registration = reg ? { ...reg } : null;
    if (reg?.kind === 'joining_unclear' || reg?.kind === 'business_unclear') {
      const set = reg.kind === 'joining_unclear' ? 'joining' : 'business';
      // An approved alternative wording such as "How do I register?" does not say who is registering either (owner decision).
      if (journeysFor(set).filter(j => j.articleKey).length > 1 && !(exact && ranked[0].matchReason !== 'alternative_question')) return askJourney(set, reg.kind === 'joining_unclear' ? 'joining_as_what_is_not_said' : 'business_kind_is_not_said');
    }
    if (reg && !exact) {
      if (reg.kind === 'journey') { const given = giveJourney(reg.journey, 'journey_stated'); if (given) return given; }
      if (reg.kind === 'unconfirmed') return partnerEnquiry(reg.journey, 'partnership_without_approved_information');
      if (reg.kind === 'no_commitment') return noPartnerInfo('terms', 'price_terms_or_acceptance_not_stated');
      if (reg.kind === 'no_route') return partnerEnquiry('contact', 'no_approved_contact_route');
    }
  }
  if (!exact && !asksSomething && !frame.actions.length && !asked.intents.length && frame.head && frame.objects.filter(o => !lexicon.weak.has(o)).length <= 1 && asked.asked.length <= 3 && !asked.unexplained.length && !concern && !topic) {
    const aboutIt = showable.map(a => ({ a, f: understand(a.words.question, lexicon) })).filter(x => x.f.head === frame.head).map(x => x.a);
    if (aboutIt.length) {
      const order = new Map(ranked.map((c, i) => [c.articleKey, i]));
      const options = aboutIt.sort((x, y) => (order.get(x.articleKey) ?? 99) - (order.get(y.articleKey) ?? 99) || (x.articleKey < y.articleKey ? -1 : 1)).slice(0, T.topicOptions);
      for (const c of ranked) if (!options.some(o => o.articleKey === c.articleKey)) diagnostics.notOffered.push({ articleKey: c.articleKey, reason: 'mentions_the_word_but_is_about_something_else' });
      diagnostics.direct = { article: options[0].articleKey, answered: false, checks: null, failed: ['intent_clear'], topical: frame.head };
      return done(OUTCOMES.MULTIPLE_PLAUSIBLE, { kind: 'clarify', about: frame.head, options: options.map(option) }, { reasonCodes: ['thing_named_nothing_asked'], conflict: false });
    }
  }
  // AI-3B.2 (§3) · a question that belongs to another role. A question about who visited a gym, from someone who is not
  // signed in as that gym's owner shares its words with the member's article on checking in, and must not be answered
  // with it. Articles withheld ONLY for sign-in or role are read the same way as the ones that may be shown; when one of
  // them asks everything the showable best asks AND something more of what was asked, the question is that article's,
  // and its own safe sentence (sign in, or not for this account) is the reply. No word of the withheld article is shown.
  const roleGated = () => rank(checked.filter(c => !c.showable && ['sign_in_required', 'not_for_role'].includes(customerKindFor(c.reasons))), asked, c => c.allTexts)
    .filter(c => c.frame && c.frame.agree >= FRAME_POINTS.direct && !c.frame.broad);
  const belongsToAnotherRole = (top) => {
    // A reported failure ("I could not check in today") is a problem to help with, whoever's article shares its words.
    if (exact || concern || topic || frame.problem || !frame.actions.length) return null;
    const mine = top?.frame && !top.frame.broad ? (top.matchDetail?.sharedActions ?? []) : [];
    return roleGated().find((h) => { const theirs = h.matchDetail?.sharedActions ?? []; return theirs.length > mine.length && mine.every(a => theirs.includes(a)); }) ?? null;
  };
  const gated = (h) => done(OUTCOMES.RESTRICTED, { kind: customerKindFor(h.reasons) }, { reasonCodes: [...h.reasons, 'question_belongs_to_another_role'], availability: h.availability, blocked: [{ articleKey: h.articleKey, version: h.version, productKey: h.productKey, score: h.score, matchReason: h.matchReason, reasons: h.reasons, classification: h.availability?.classification ?? null }] });
  if (ranked.length) {
    const [top, second] = ranked;
    const elsewhere = belongsToAnotherRole(top);
    if (elsewhere) return gated(elsewhere);
    const tied = second && second.score === top.score && !(ownQuestion(top) && !ownQuestion(second));
    const read = frame.actions.length > 0;
    const agreed = Boolean(top.frame) && top.frame.agree >= FRAME_POINTS.direct && !top.frame.broad;
    // One word is not enough to be sure what is meant, unless it is exactly an approved question or a key, or the
    // word itself says both what is wanted and about what ("renew"), and one article is about exactly that.
    const oneWord = asked.asked.length === 1 && top.score < TIER.alternative && !(agreed && top.frame.agree >= 0.9);
    const unfocused = !agreed && ['question_words', 'alternative_words'].includes(top.matchReason) && (top.matchDetail.textCovered ?? 1) < T.focus;
    // AI-2D4: the approved wording itself, word for word (a stable key, the question, an alternative), needs no lead
    // over an article that merely shares its subject words. Two articles holding the same wording are still a tie.
    // An article whose OWN question asks exactly this leads one that only agrees through another phrasing or in part.
    const lead = !second || top.score - second.score >= T.lead || exact || (ownQuestion(top) && !ownQuestion(second));
    // Words of the question the article does not account for. A word that says WHICH KIND of thing is meant ("check in
    // at a LISTED gym"), and that another article this caller may see uses in its own questions, keywords or title,
    // says the question is about more than this article; a word no article uses (a place, a name) says nothing either way.
    const mine = wordsOf(top, lexicon);
    const loose = exact ? [] : asked.distinct.filter(a => !mine.some(w => wordMatch(a, w) > 0));
    const looseKinds = exact ? [] : frame.qualifiers.filter(a => !mine.some(w => wordMatch(a, w) > 0));
    // A number is never incidental: "article 1" is not "article 0".
    const strayNumber = !exact && asked.asked.some(w => /^\d+$/.test(w) && !mine.includes(w));
    const users = a => showable.filter(c => c.articleKey !== top.articleKey && wordsOf(c, lexicon).some(w => wordMatch(a, w) > 0));
    // Only a DISTINCTIVE word counts: one that few articles use. A word many articles use says little.
    const claimedBy = [...new Set(looseKinds.map(users).filter(u => u.length > 0 && u.length <= FRAME_POINTS.distinctiveIn).flat())];
    // "What is a FitFlex pas?": a word nobody knows standing where a product name would. The brand alone is not what was asked.
    const after = frame.head === 'fitflex' && frame.actions.includes('explain') ? (frame.text.match(/\bfitflex ([a-z]+)/) ?? [])[1] : null;
    // AI-3B §5 · a high word score cannot stand for a sentence that was mostly not read. When more of its words are
    // unread (by the language resource and by the article) than read, and it has none of the small words that show its structure was understood ("Check-in
    // imekataa leo"), the product word alone says nothing about what is being asked: offer, do not answer.
    // AI-3B.2: read on the sentence as understood, so the "in" of "check in" is not taken for a sign that an otherwise unread sentence was understood.
    const structure = frame.text.split(' ').some(w => STOP.has(w) || lexicon.functionWords.has(w));
    const unread = asked.unexplained.filter(a => !mine.some(w => wordMatch(a, w) > 0)); // nor does the article itself use the word
    const mostlyUnread = !exact && !structure && unread.length >= 2 && unread.length > asked.distinct.length - unread.length;
    const unknownThing = Boolean(after) && asked.unexplained.includes(subjectWord(after)) && !knownPairs(rows).has(`fitflex ${after}`);
    // AI-2E (owner decision) · conditional direct answering. One candidate being left is never a reason to answer.
    const checks = {
      article_eligible: true, // only articles this caller may be shown are ever ranked
      intent_clear: !tied && (exact || (!oneWord && !unfocused && !(frame.problem && !agreed) && !claimedBy.length && !unknownThing && !strayNumber && !mostlyUnread)),
      action_and_subject_agree: exact || agreed || !read || !top.frame, // a question with no readable action falls back to its words alone
      above_threshold: top.score >= T.answer && lead,
      no_conflicting_or_unsupported_intent: exact || (!unmet.length && !topic),
      sensitivity_permits: exact || !concern || PAYMENT_PRODUCTS.includes(top.productKey),
    };
    const clear = Object.values(checks).every(Boolean);
    diagnostics.direct = { article: top.articleKey, answered: clear, checks, failed: Object.keys(checks).filter(k => !checks[k]), unaccountedWords: loose, unknownThing, claimedBy: claimedBy.map(c => c.articleKey) };
    if (clear) {
      return done(OUTCOMES.HIGH_CONFIDENCE, { kind: 'answer', article: pick(top), notice: top.notice }, {
        matched: brief(top), availability: top.availability, reasonCodes: top.notice ? [top.languageGap] : [],
      });
    }
    // The question is plainly about something that may not be shown, and only loosely like something that may:
    // say the safe sentence for it, and do not offer the loose match as if it were what was asked.
    const hiddenTop = blockedMatches()[0];
    if (!hiddenTop || hiddenTop.score - top.score < T.lead) {
      if (topic) return nothing('sensitive_topic');
      if (frame.problem && !fitting.some(c => c.frame.broad || c.frame.agree >= FRAME_POINTS.offer) && !concern) {
        const support = supportFor().slice(0, T.options);
        for (const c of ranked) diagnostics.notOffered.push({ articleKey: c.articleKey, reason: 'explains_how_not_the_reported_failure' });
        if (support.length) return done(OUTCOMES.MULTIPLE_PLAUSIBLE, { kind: 'clarify', offer: 'support', options: support.map(option) }, { reasonCodes: ['support_offered_for_problem'], conflict: false });
        return done(OUTCOMES.HUMAN_REQUESTED, { kind: 'handoff' }, { reasonCodes: ['support_offered_for_problem'] });
      }
      // A concern about a person's own payment is never met with suggestions from another subject: only payment
      // articles may be offered, and with none the conservative payment wording is given.
      // When the question's action was read, only articles about that action are offered: a shared word is not a reason.
      // Of those, only the ones that agree nearly as well as the best: a weaker fit beside a good one is noise.
      const near = fitting.filter(c => c.frame.broad || c.frame.agree >= Math.max(FRAME_POINTS.offer, fitting[0].frame.agree - FRAME_POINTS.offerWithin));
      const about = read && fitting.length ? near : unmet.length ? [] : ranked;
      const pool = concern ? about.filter(c => PAYMENT_PRODUCTS.includes(c.productKey)) : about;
      if (!pool.length) {
        for (const c of ranked) diagnostics.notOffered.push({ articleKey: c.articleKey, reason: concern ? 'not_about_the_payment_concern' : 'not_about_what_was_asked' });
        return nothing(concern ? 'payment_concern_without_payment_article' : 'unsupported_intent');
      }
      const first = pool[0];
      // An article that uses a distinctive word of the question is put beside the best match, whatever its score.
      const beside = concern ? [] : claimedBy.filter(c => c.showable && !pool.includes(c));
      const options = (beside.length ? [first, ...beside] : pool.filter(c => first.score - c.score <= T.spread)).slice(0, T.options);
      // Two approved articles answering the very same question is a content fault to fix, not a choice to guess.
      const conflict = Boolean(tied) && top.score >= TIER.alternative;
      return done(OUTCOMES.MULTIPLE_PLAUSIBLE, { kind: 'clarify', options: options.map(option) }, {
        reasonCodes: [conflict ? 'conflicting_articles' : options.length > 1 ? 'several_candidates' : oneWord && top.score >= T.answer ? 'one_word_question' : unfocused && top.score >= T.answer ? 'question_is_broader_than_asked' : 'single_weak_candidate'], conflict,
      });
    }
  }

  // 3 · nothing showable matches. Was the question about something this caller may not be shown?
  if (!ranked.length) { const elsewhere = belongsToAnotherRole(null); if (elsewhere) return gated(elsewhere); }
  const blocked = blockedMatches();
  diagnostics.blocked = blocked.slice(0, 10).map(c => ({ articleKey: c.articleKey, version: c.version, productKey: c.productKey, score: c.score, matchReason: c.matchReason, reasons: c.reasons, classification: c.availability?.classification ?? null }));
  // AI-3B.2 · a reported failure is offered the way to support before another role's how-to article is taken to be what was asked.
  const problemFirst = !ranked.length && frame.problem && !concern && !topic && !unmet.length && blocked.length > 0 && ['sign_in_required', 'not_for_role'].includes(customerKindFor(blocked[0].reasons)) && supportFor().length > 0;
  if (blocked.length && !problemFirst) {
    const top = blocked[0];
    const customerKind = customerKindFor(top.reasons);
    const outcome = customerKind === 'no_answer' ? OUTCOMES.NO_MATCH : customerKind === 'unavailable_now' ? OUTCOMES.UNAVAILABLE : OUTCOMES.RESTRICTED;
    const payment = PAYMENT_CARE_KINDS.has(customerKind) && (top.productKey === 'payments' || isPaymentQuestion(query));
    return done(outcome, { kind: customerKind, ...(payment ? paymentFallback(query) : {}) }, { reasonCodes: [...top.reasons], availability: top.availability });
  }
  if (!ranked.length && frame.problem && !concern && !topic && !unmet.length) {
    const support = supportFor().slice(0, T.options);
    if (support.length) return done(OUTCOMES.MULTIPLE_PLAUSIBLE, { kind: 'clarify', offer: 'support', options: support.map(option) }, { reasonCodes: ['support_offered_for_problem'], conflict: false });
  }
  // Staff diagnostics only: say when the question matched something hidden outright. The customer reply is the same
  // "no information" either way.
  const hidden = blockedAll()[0];
  if (hidden) diagnostics.blocked = [{ articleKey: hidden.articleKey, version: hidden.version, productKey: hidden.productKey, score: hidden.score, matchReason: hidden.matchReason, reasons: hidden.reasons, classification: hidden.availability?.classification ?? null }];
  return nothing(hidden ? hidden.reasons[0] : 'no_approved_match', hidden ? { reasonCodes: [...hidden.reasons] } : {});
}

// AI-3B §5 · "I do not want to renew my pass" is not a question about renewing, unless a question follows it.
const DECLINED = /\b(i|we) (do not|dont|don t|no longer|never|wont|will not|would not|wouldnt) (want|wish|need|plan|intend|like)( to)?\b|\bnot interested in\b|\b(i|we) (have |ve |had )?(decided|chosen|chose|choose|prefer|would prefer|am going|are going|m going) not to\b|\b(i|we) (am|are|m) not (going|planning|intending) to\b|\b(sitaki|hatutaki|sihitaji|hatuhitaji|sitahuisha|sipendi)\b/;
const ASKS_AFTER = /\b(how|what|where|when|which|can i|can we|could i|should i|is there|are there|nini|vipi|je|lini|wapi)\b/;
/** AI-3B.2 · where a question follows what is declined ("I do not want to renew, what happens to my pass?"): that question. */
export const askedAfterDeclining = (flatText) => { const t = String(flatText ?? ''); const m = DECLINED.exec(t); if (!m) return null; const rest = t.slice(m.index + m[0].length); const q = ASKS_AFTER.exec(rest); return q ? rest.slice(q.index) : null; };
export const declinedIntention = (flatText) => { const m = DECLINED.exec(String(flatText ?? '')); return Boolean(m) && !ASKS_AFTER.test(flatText.slice(m.index + m[0].length)); };
// "Is my pass still active?", "Has my payment gone through?": the state of the person's own account, which Flexi cannot see.
const OWN_STATE = /^(please )?(is|are|was|were|has|have|did|does|do|can you (check|see|tell me)( if| whether)?|could you (check|see|tell me)( if| whether)?|check (if|whether)|tell me (if|whether)) (my|our)\b.{0,40}\b(active|valid|still (on|running|working|good|there)|approved|confirmed|verified|paid|received|gone through|blocked|suspended|cancelled|canceled|renewed|live|activated)\b/;

/** Concerns about one particular transaction that only a person who can see it may speak to. */
export const STRICT_CONCERNS = new Set(['duplicate_deduction']);
// Checking in happens at a gym: a failed check-in may be reported as a problem with a gym.
const ownWords = new WeakMap();
/** The subject words of an article's questions, keywords and title (never its answer), in every searchable language. */
function wordsOf(c, lexicon) {
  let hit = ownWords.get(c.searchable); if (hit?.lexicon === lexicon) return hit.words;
  const words = [...new Set(c.searchable.flatMap(t => contentTokens([t.question, ...(t.alternativeQuestions ?? []), ...(t.keywords ?? []), t.title].filter(Boolean).join(' . '), lexicon)))];
  ownWords.set(c.searchable, { lexicon, words });
  return words;
}
const pairsCache = new WeakMap();
/** Every "fitflex <word>" the knowledge itself uses, in any language and any state, so a real name is never "unknown". */
function knownPairs(rows) {
  const hit = pairsCache.get(rows); if (hit) return hit;
  const pairs = new Set(['fitflex africa', 'fitflex app', 'fitflex pass', 'fitflex support', 'fitflex account']);
  for (const row of rows) for (const v of row.versions ?? []) for (const t of v.translations ?? []) {
    const text = normalise([t.title, t.question, t.answer, ...(t.alternativeQuestions ?? []), ...(t.keywords ?? [])].join(' . '));
    for (const m of text.matchAll(/\bfitflex ([a-z]+)/g)) pairs.add(`fitflex ${m[1]}`);
  }
  pairsCache.set(rows, pairs);
  return pairs;
}
