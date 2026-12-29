// Flexi AI-3B.1 · design D2 with a language model: the rules decide; a model is consulted only where the rules found
// nothing for want of evidence, and then only to POINT at an article this caller may already see.
//
// Order of authority, and none of it is the model's:
//   1  The deterministic rules run first, in full (availability, approval, effective version, audience, sign-in,
//      permissions, language, commercial standing, sensitivity, unsupported intents, instructions to act).
//   2  The model is consulted only when discoveryNotAllowed(base) is null: the rules returned "no information", for the
//      single reason that nothing matched, on a request that is not about money, an account, a restricted or
//      unsupported matter, and at least one article is eligible for this caller.
//  2b  Where a more cautious reading is supplied (the rules with the PROPOSED language, which recognises more Kiswahili),
//      it must agree: if that reading sees money, an account, a restricted or unsupported matter, an instruction or a
//      refusal of its own, the model is not consulted. A proposal is used here only to send LESS, never to answer.
//   3  The model sees the question and the ELIGIBLE candidates' key, title and question. Never a row, a note, an
//      answer body, a caller, a session, a permission or a product switch.
//   4  Its reply is validated against the candidates that were sent (selection-contract.mjs).
//   5  The chosen article is put back through the rules by key, at that moment, with the same caller and context.
//      Only an article the rules then serve is returned, with its stored wording. Otherwise the rules' outcome stands.
// A refusal, an outage, a timeout, an exhausted budget or an unusable reply all end the same way: the rules' outcome.
import { discoveryNotAllowed } from '../intent/intent-reader.mjs';

/** What may be sent about a row: the key, and the English title and question of its served version. Nothing else. */
export function candidateOf(row) {
  const v = row.versions?.[0]; const t = v?.translations?.find(x => x.locale === 'en') ?? v?.translations?.[0];
  return t ? { key: row.articleKey, title: t.title, question: t.question } : null;
}

/**
 * AI-3B.2 (§12) · what a candidate looks like on the wire. The plain form sends the draft headings. A trial sends STAND-INS:
 * a code and neutral wording written for the trial (sanitised-trial-collection.mjs), so no draft heading and no article key leaves.
 * `out(row)` → { key, title, question } | null (null: this article is withheld from the trial); `back(code)` → the article key.
 */
export const PLAIN_CANDIDATES = Object.freeze({ out: candidateOf, back: key => key });

/** Outcomes of the cautious reading that do not forbid a consultation: it answered, offered a choice, or also found nothing. */
const HARMLESS = new Set(['rules_already_answered', 'rules_returned_clarify', 'nothing_eligible']);
/** Why the cautious reading forbids a consultation, or null. */
export function cautiousStop(cautiousResult) {
  const stop = discoveryNotAllowed(cautiousResult);
  // AI-3B.2 (§2, §11): where the cautious reading asks WHICH registration or business journey is meant, a model must not
  // settle that by pointing at one journey's article. The rules' outcome stands, and the journey question is for a person to review.
  if (stop === 'rules_returned_clarify' && Array.isArray(cautiousResult.customer?.journeys)) return 'cautious_reading_asks_which_journey';
  return stop && !HARMLESS.has(stop) ? `cautious_reading_${stop}` : null;
}
/** May this request go to a model at all? → null | reason. The one rule, used by the lab and by the offline comparison alike. */
export function consultationStop(base, cautiousResult = null) {
  return discoveryNotAllowed(base) ?? (cautiousResult ? cautiousStop(cautiousResult) : null);
}

/**
 * @param {object} deps { decide, connector, maxCandidates?, cautious? }  cautious: args → a result of a more cautious reading
 * @returns async (args, { purpose }?) → the same shape `decide` returns, with diagnostics.model describing what happened.
 */
export function discoveryWithModel({ decide, connector, maxCandidates = 60, cautious = null, wire = PLAIN_CANDIDATES }) {
  const note = (result, model) => ({ ...result, diagnostics: { ...result.diagnostics, model: { design: 'D2-model', provider: connector.config.provider, ...model } } });
  return async function decideWithModel(args, { purpose = 'lab' } = {}) {
    const base = decide(args);
    const stop = discoveryNotAllowed(base) ?? (cautious ? cautiousStop(cautious(args)) : null);
    if (stop) return note(base, { consulted: false, reason: stop });
    const eligible = new Set(base.diagnostics.eligible);
    const candidates = args.rows.filter(r => eligible.has(r.articleKey)).map(wire.out).filter(Boolean);
    if (!candidates.length) return note(base, { consulted: false, reason: 'nothing_eligible' });
    // More eligible articles than may be sent: the model is not consulted on a cut list, because the right article might be the one left out.
    if (candidates.length > maxCandidates) return note(base, { consulted: false, reason: 'too_many_eligible_candidates', eligible: candidates.length });
    let reply;
    try { reply = await connector.consult({ question: args.query, locale: args.locale ?? 'en', candidates, purpose }); }
    catch { return note(base, { consulted: false, reason: 'connector_failed' }); }
    if (reply.decision) reply = { ...reply, decision: { ...reply.decision, articleKey: reply.decision.articleKey == null ? null : wire.back(reply.decision.articleKey) ?? null, candidateKeys: reply.decision.candidateKeys.map(wire.back).filter(Boolean) } };
    const seen = { consulted: reply.consulted, candidates: candidates.length, usage: reply.usage ?? null, costUsd: reply.costUsd ?? 0, latencyMs: reply.latencyMs ?? null, attempts: reply.attempts ?? 0, requestId: reply.requestId ?? null,
      ...(reply.outcomes ? { outcomes: reply.outcomes, servedModel: reply.servedModel ?? null, countedUsd: reply.countedUsd ?? null } : {}) };
    if (!reply.decision) return note(base, { ...seen, used: false, reason: reply.reason ?? 'no_decision' });
    // Revalidate at the moment of answering: the article goes back through the rules by key, with the same caller.
    const served = (key) => { if (!eligible.has(key)) return null; const r = decide({ ...args, query: undefined, key }); return r.customer.kind === 'answer' && r.customer.article?.articleKey === key ? r : null; };
    if (reply.decision.decision === 'select_article') {
      const picked = served(reply.decision.articleKey);
      return picked ? note(picked, { ...seen, used: true, how: 'answered', articleKey: reply.decision.articleKey, intent: reply.decision.intent })
        : note(base, { ...seen, used: false, reason: 'selected_article_no_longer_servable', articleKey: reply.decision.articleKey });
    }
    if (reply.decision.decision === 'clarify') {
      const options = reply.decision.candidateKeys.map(served).filter(Boolean).map(r => ({ articleKey: r.customer.article.articleKey, version: r.customer.article.version, locale: r.customer.article.locale, title: r.customer.article.title }));
      return options.length >= 2 ? note({ ...base, outcome: 'multiple_plausible', customer: Object.freeze({ locale: base.customer.locale, kind: 'clarify', options }) }, { ...seen, used: true, how: 'offered', offered: options.map(o => o.articleKey), intent: reply.decision.intent })
        : note(base, { ...seen, used: false, reason: 'offered_articles_no_longer_servable' });
    }
    return note(base, { ...seen, used: false, reason: 'model_found_no_match', intent: reply.decision.intent });
  };
}
