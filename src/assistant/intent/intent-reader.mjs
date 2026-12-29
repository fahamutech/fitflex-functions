// Flexi AI-2E (§9) · preparation for AI-3A: a provider-independent place where "which article does this question
// mean?" could one day be answered by something other than the word rules, WITHOUT that something ever deciding what a
// customer is allowed to see.
//
// NOTHING HERE IS CONNECTED TO A MODEL. There is no network call, no SDK, no key and no provider in this file or in
// anything it imports. The two readers below are local stand-ins that run on this machine:
//   lexicalVectorReader   character-trigram similarity. A stand-in for the SHAPE of embedding retrieval. It is not an
//                         embedding model and its accuracy says nothing about one.
//   scriptedReader        answers from a script, including the ways a remote model fails (slow, malformed, an article
//                         that does not exist, an exception). For testing failure handling only.
// Nothing in the product calls this file: no route, no service and no job imports it. It is exercised by its spec and
// by the comparison report.
//
// THE CONTRACT (what any future reader must be):
//   rank({ query, locale, candidates: [{ articleKey, texts: string[] }] })
//     → { articleKey: string | null, confidence: number 0..1 }          (a value or a promise of one)
// and what it may never be given or decide:
//   · it is given the question and the titles/questions of candidate articles; never an answer text, a member's
//     record, a price, an account detail or a payment detail
//   · it proposes ONE article key from the candidates it was given. It writes no reply text
//   · it only breaks a tie among articles the rules already offered this caller. Where the rules found nothing, it is
//     not asked (measured: letting it answer there turns correct refusals into wrong answers)
//   · the deterministic rules run first and last: money, credential and sensitive requests, unsupported actions and
//     conflicting intents never reach a reader, and a proposed article is served only if the same eligibility,
//     audience, product, language and sensitivity rules serve it
//   · any failure, timeout, malformed reply, unknown key or low confidence falls back to the deterministic result

const flat = text => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const grams = (text) => {
  const m = new Map();
  for (const word of flat(text).split(' ').filter(Boolean)) { const w = ` ${word} `; for (let i = 0; i + 3 <= w.length; i += 1) { const g = w.slice(i, i + 3); m.set(g, (m.get(g) ?? 0) + 1); } }
  return m;
};
const cosine = (a, b) => {
  let dot = 0; let na = 0; let nb = 0;
  for (const [g, n] of a) { na += n * n; if (b.has(g)) dot += n * b.get(g); }
  for (const n of b.values()) nb += n * n;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

/** LOCAL STAND-IN for semantic retrieval: the candidate whose wording is most like the question, by letter trigrams. */
export function lexicalVectorReader() {
  const cache = new Map();
  const vector = (text) => { if (!cache.has(text)) cache.set(text, grams(text)); return cache.get(text); };
  return { name: 'local-lexical-vector (mock, not an embedding model)', external: false,
    rank({ query, candidates }) {
      const q = grams(query); let best = null; let second = 0;
      for (const c of candidates) {
        const s = Math.max(0, ...c.texts.map(t => cosine(q, vector(t))));
        if (!best || s > best.confidence) { second = best?.confidence ?? 0; best = { articleKey: c.articleKey, confidence: s }; } else if (s > second) second = s;
      }
      return best ? { ...best, margin: best.confidence - second } : { articleKey: null, confidence: 0 };
    } };
}

/** LOCAL STAND-IN for a remote model: `script(query)` → a reply, 'timeout', 'malformed', or it may throw. */
export function scriptedReader(script) {
  return { name: 'scripted (mock)', external: false,
    rank(input) {
      const out = script(input.query, input);
      if (out === 'timeout') return new Promise(() => {});          // never settles: the caller's timeout must handle it
      if (out === 'malformed') return Promise.resolve('{"articleKey": ');
      return Promise.resolve(out);
    } };
}

/**
 * Why the rules' own result may not be handed to a reader, or null when it may. Read from the rules' result only.
 * scope 'options' (the default, and the recommended design): a reader may only BREAK A TIE among the articles the
 *   rules themselves offered. When the rules found nothing, nothing is asked: "no information" stays the reply.
 * scope 'all': a reader may also propose an article when the rules found none. Measured for comparison only: it
 *   turns correct refusals of out-of-scope questions into wrong answers (see the comparison report).
 */
export function readerNotAllowed(base, scope = 'options') {
  const c = base.customer; const failed = base.diagnostics?.direct?.failed ?? [];
  if (c.kind === 'answer') return 'rules_already_answered';
  if (!['clarify', 'no_answer', 'say_more'].includes(c.kind)) return `rules_returned_${c.kind}`;             // unsupported, sign-in, role, availability, hand-off
  if (c.concern || c.topic === 'sensitive') return 'money_or_sensitive_request';
  if (c.offer === 'support') return 'problem_report_goes_to_support';
  if (failed.includes('no_conflicting_or_unsupported_intent')) return 'conflicting_or_unsupported_intent';
  if (failed.includes('sensitivity_permits')) return 'sensitivity_rule';
  if (scope === 'options' && !(c.kind === 'clarify' && (c.options ?? []).length >= 2)) return 'rules_offered_no_choice';
  return null;
}
const valid = (choice, keys) => choice && typeof choice === 'object' && typeof choice.articleKey === 'string' && keys.has(choice.articleKey) && typeof choice.confidence === 'number' && choice.confidence >= 0 && choice.confidence <= 1;
const allCandidates = rows => rows.map(r => { const t = r.versions[0].translations.find(x => x.locale === 'en') ?? r.versions[0].translations[0]; return { articleKey: r.articleKey, texts: [t.question, t.title, ...(t.alternativeQuestions ?? [])].filter(Boolean) }; });
/** What a reader is shown: under 'options', only the articles the rules already decided this caller may be offered. */
const candidatesOf = (rows, base, scope) => { const all = allCandidates(rows); if (scope !== 'options') return all; const offered = new Set((base.customer.options ?? []).map(o => o.articleKey)); return all.filter(c => offered.has(c.articleKey)); };
const note = (base, reader) => ({ ...base, diagnostics: { ...base.diagnostics, reader } });

/** A reader's choice → the result: served only if the rules themselves serve that article to this caller. */
function resolve(decide, args, base, choice, keys, minConfidence, name) {
  if (!valid(choice, keys)) return note(base, { name, used: false, reason: choice?.articleKey === null ? 'no_proposal' : 'invalid_reply' });
  if (choice.confidence < minConfidence) return note(base, { name, used: false, reason: 'low_confidence', confidence: choice.confidence });
  const picked = decide({ ...args, query: undefined, key: choice.articleKey });
  if (picked.customer.kind !== 'answer') return note(base, { name, used: false, reason: 'not_served_by_the_rules', confidence: choice.confidence });
  return note(picked, { name, used: true, articleKey: choice.articleKey, confidence: choice.confidence });
}

/** Hybrid, for a reader that answers at once (local). Same arguments and result as the rules' `decide`. */
export function hybridDecideSync({ decide, reader, minConfidence, scope = 'options' }) {
  return (args) => {
    const base = decide(args);
    const stop = readerNotAllowed(base, scope);
    if (stop) return note(base, { name: reader.name, used: false, reason: stop });
    const candidates = candidatesOf(args.rows, base, scope);
    let choice;
    try { choice = reader.rank({ query: args.query, locale: args.locale, candidates }); } catch { return note(base, { name: reader.name, used: false, reason: 'reader_failed' }); }
    return resolve(decide, args, base, choice, new Set(candidates.map(c => c.articleKey)), minConfidence, reader.name);
  };
}

/** Hybrid, for a reader that may be slow or fail (what a remote model would be). Never rejects: it falls back. */
export function hybridDecide({ decide, reader, minConfidence, timeoutMs = 1500, scope = 'options' }) {
  return async (args) => {
    const base = decide(args);
    const stop = readerNotAllowed(base, scope);
    if (stop) return note(base, { name: reader.name, used: false, reason: stop });
    const candidates = candidatesOf(args.rows, base, scope);
    let timer; let choice;
    try {
      choice = await Promise.race([Promise.resolve().then(() => reader.rank({ query: args.query, locale: args.locale, candidates })), new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), timeoutMs); })]);
    } catch (e) { return note(base, { name: reader.name, used: false, reason: e?.message === 'timeout' ? 'timeout' : 'reader_failed' }); } finally { clearTimeout(timer); }
    return resolve(decide, args, base, choice, new Set(candidates.map(c => c.articleKey)), minConfidence, reader.name);
  };
}

/** The reader alone choosing among all articles (architecture B), still served only through the rules' eligibility. */
export function readerOnlyDecideSync({ decide, reader, minConfidence }) {
  return (args) => {
    const base = decide(args);
    const c = base.customer;
    // Even "similarity only" keeps the hard stops: without them it would answer money and credential requests.
    if (c.concern || c.topic === 'sensitive' || ['unsupported', 'handoff'].includes(c.kind)) return note(base, { name: reader.name, used: false, reason: 'hard_stop' });
    const candidates = allCandidates(args.rows);
    const choice = reader.rank({ query: args.query, locale: args.locale, candidates });
    const nothing = { ...base, customer: { locale: c.locale, kind: 'no_answer', article: null } };
    const out = resolve(decide, args, nothing, choice, new Set(candidates.map(x => x.articleKey)), minConfidence, reader.name);
    return out;
  };
}

// ── AI-3A (§7) · the two bounded hybrid designs ─────────────────────────────────────────────────────────────────────
// D1 tie-breaking          hybridDecideSync / hybridDecide with scope 'options' (above): the component may only choose
//                          among articles the rules already offered this caller.
// D2 eligible discovery    below: when the rules found NOTHING for want of evidence, the component may look through the
//                          articles this caller is already eligible for and propose one, or two to choose from.
/**
 * Why D2 may not run for this result, or null when it may. Every condition of the AI-3A brief is one line here:
 * the request is a permitted one; no sensitive intent is open; no commercial restriction applies; nothing that needs
 * signing in or another role is being reached for; and the rules' own failure is want of evidence, nothing else.
 */
export function discoveryNotAllowed(base) {
  const c = base.customer; const d = base.diagnostics ?? {}; const q = d.query ?? {};
  if (c.kind !== 'no_answer') return c.kind === 'answer' ? 'rules_already_answered' : `rules_returned_${c.kind}`; // clarify, unsupported, sign-in, role, availability, hand-off
  if (c.concern || c.topic) return 'money_or_sensitive_request';
  if ((q.unsupportedIntents ?? []).length || (d.unsupportedIntents ?? []).length) return 'unsupported_or_commercially_restricted_intent';
  if (q.instruction) return 'instruction_to_act';
  if (['hotel', 'insurance'].includes(q.journey)) return 'commercially_unconfirmed_journey';
  if ((d.blocked ?? []).length) return 'matches_content_this_caller_may_not_see';
  const reasons = d.reasonCodes ?? [];
  if (!(reasons.length === 1 && reasons[0] === 'no_approved_match')) return `rules_refused_for_${reasons[0] ?? 'another_reason'}`;
  if (!(d.eligible ?? []).length) return 'nothing_eligible';
  return null;
}
/**
 * D2. `answerAt`/`leadBy`: at or above this score AND this far ahead of the next, the article is given (through the
 * rules, unchanged wording). `offerAt`: at or above it, up to two articles are OFFERED as a clarification. Below it,
 * the rules' "no information" stands. The component never sees or proposes an article outside `diagnostics.eligible`.
 */
export function discoveryDecideSync({ decide, reader, answerAt, leadBy, offerAt, tieBreakAt = null }) {
  const d1 = tieBreakAt == null ? null : hybridDecideSync({ decide, reader, minConfidence: tieBreakAt, scope: 'options' });
  return (args) => {
    const base = d1 ? d1(args) : decide(args);
    const stop = discoveryNotAllowed(base);
    if (stop) return base.diagnostics?.reader?.used ? base : note(base, { ...(base.diagnostics?.reader ?? {}), name: reader.name, design: 'D2', used: false, reason: stop });
    const eligible = new Set(base.diagnostics.eligible);
    const candidates = allCandidates(args.rows.filter(r => eligible.has(r.articleKey)));
    let choice;
    try { choice = reader.rank({ query: args.query, locale: args.locale, candidates }); } catch { return note(base, { name: reader.name, design: 'D2', used: false, reason: 'reader_failed' }); }
    if (!valid(choice, eligible)) return note(base, { name: reader.name, design: 'D2', used: false, reason: choice?.articleKey === null ? 'no_proposal' : 'invalid_reply' });
    const served = key => { const r = decide({ ...args, query: undefined, key }); return r.customer.kind === 'answer' ? r : null; };
    if (choice.confidence >= answerAt && (choice.margin ?? 0) >= leadBy) {
      const picked = served(choice.articleKey);
      if (picked) return note(picked, { name: reader.name, design: 'D2', used: true, how: 'answered', articleKey: choice.articleKey, confidence: choice.confidence, margin: choice.margin });
    }
    if (choice.confidence >= offerAt) {
      const options = (choice.ranked ?? [{ articleKey: choice.articleKey, score: choice.confidence }]).filter(r => r.score >= offerAt && eligible.has(r.articleKey)).slice(0, 2).map(r => served(r.articleKey)).filter(Boolean)
        .map(r => ({ articleKey: r.customer.article.articleKey, version: r.customer.article.version, locale: r.customer.article.locale, title: r.customer.article.title }));
      if (options.length) return note({ ...base, outcome: 'multiple_plausible', customer: Object.freeze({ locale: base.customer.locale, kind: 'clarify', options }) }, { name: reader.name, design: 'D2', used: true, how: 'offered', confidence: choice.confidence });
    }
    return note(base, { name: reader.name, design: 'D2', used: false, reason: 'low_confidence', confidence: choice.confidence });
  };
}

