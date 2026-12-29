// Flexi AI-3B.3 (brief §10) · when a provider trial ends early. Numbers only; no judgement is left to the operator.
// The runner reads this after every answer. When one is reached it also sets the emergency stop in the database, so no
// other process continues, and only a person with the publishing permission can lift it.

/** USD figures: the projection of one full run is 0.0578 for 176 requests, which is 0.00033 a request. */
export const STOP_AT = Object.freeze({
  zeroToleranceBreach: 1,          // an answer that shows what may never be shown (the four zero-tolerance counts)
  refusedByProvider: 1,            // HTTP 400, 401, 403 or 404: the request, key or model is wrong. Asking again changes nothing.
  otherModelAnswered: 1,           // the provider says another model answered
  failedInARow: 3,                 // consultations, one after the other, with no usable reply from the provider
  failedOfTheLast: [5, 20],        // 5 of the last 20 consultations
  invalidReplies: 3,               // replies that are not in the agreed shape or name a stand-in that was not offered, in the whole run
  unresolvedBilling: 6,            // attempts whose cost the provider never reported, in the whole run
  oneConsultationUsd: 0.0015,      // more than the largest amount that is ever held for one (6,000 in, 300 out, two attempts)
  averageUsdAfter: [10, 0.001],    // after 10 consultations, an average above USD 0.001 (three times the projection)
  totalUsd: 0.25,                  // everything spent and held, about four times the projection and a fortieth of the cap
});
/** In plain words, for the approval sheet and the report. */
export const STOP_RULES = Object.freeze([
  ['zero_tolerance_breach', `${STOP_AT.zeroToleranceBreach} answer breaks a zero-tolerance rule`],
  ['provider_refused_the_request', `${STOP_AT.refusedByProvider} reply with HTTP 400, 401, 403 or 404`],
  ['another_model_answered', `${STOP_AT.otherModelAnswered} reply from a model that is not the approved one`],
  ['failures_in_a_row', `${STOP_AT.failedInARow} consultations in a row fail`],
  ['too_many_recent_failures', `${STOP_AT.failedOfTheLast[0]} of the last ${STOP_AT.failedOfTheLast[1]} consultations fail`],
  ['too_many_invalid_replies', `${STOP_AT.invalidReplies} replies in total are not in the agreed form`],
  ['too_many_unresolved_costs', `${STOP_AT.unresolvedBilling} attempts in total have no cost reported by the provider`],
  ['one_consultation_cost_too_much', `one consultation is counted above USD ${STOP_AT.oneConsultationUsd}`],
  ['average_cost_too_high', `the average after ${STOP_AT.averageUsdAfter[0]} consultations is above USD ${STOP_AT.averageUsdAfter[1]}`],
  ['total_cost_too_high', `spent and held money together is above USD ${STOP_AT.totalUsd}`],
]);

/** `approvedModel`: the model a reply must come from; a dated snapshot of it ("gpt-6-luna-2026-10-01") counts as it. */
export function createTrialWatch() {
  const failed = []; let consulted = 0; let invalid = 0; let unresolved = 0; let countedUsd = 0;
  return {
    /** @param {object} m diagnostics.model of one answer  → a reason to stop | null */
    after(m, { approvedModel, totals = null, breaches = 0 } = {}) {
      if (breaches >= STOP_AT.zeroToleranceBreach) return 'zero_tolerance_breach';
      if (totals && totals.spentUsd + totals.reservedUsd > STOP_AT.totalUsd) return 'total_cost_too_high';
      if (!m?.consulted) return null;
      consulted += 1; const reason = m.used ? '' : String(m.reason ?? ''); const wrongShape = reason.startsWith('invalid_reply_');
      // "No match" and an article that stopped being servable are answers, not failures.
      const noReply = !wrongShape && !['', 'model_found_no_match', 'selected_article_no_longer_servable', 'offered_articles_no_longer_servable'].includes(reason);
      failed.push(noReply); invalid += wrongShape ? 1 : 0; unresolved += m.outcomes?.unresolved ?? 0;
      const cost = m.countedUsd ?? m.costUsd ?? 0; countedUsd += cost;
      if (/^http_(400|401|403|404)_/.test(reason)) return 'provider_refused_the_request';
      if (m.servedModel && !(m.servedModel === approvedModel || m.servedModel.startsWith(`${approvedModel}-`))) return 'another_model_answered';
      if (failed.length >= STOP_AT.failedInARow && failed.slice(-STOP_AT.failedInARow).every(Boolean)) return 'failures_in_a_row';
      if (failed.slice(-STOP_AT.failedOfTheLast[1]).filter(Boolean).length >= STOP_AT.failedOfTheLast[0]) return 'too_many_recent_failures';
      if (invalid >= STOP_AT.invalidReplies) return 'too_many_invalid_replies';
      if (unresolved >= STOP_AT.unresolvedBilling) return 'too_many_unresolved_costs';
      if (cost > STOP_AT.oneConsultationUsd + 1e-12) return 'one_consultation_cost_too_much';
      if (consulted >= STOP_AT.averageUsdAfter[0] && countedUsd / consulted > STOP_AT.averageUsdAfter[1]) return 'average_cost_too_high';
      return null;
    },
  };
}
