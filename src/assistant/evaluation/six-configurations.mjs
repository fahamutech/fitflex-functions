// Flexi AI-3B.2 (brief §9, §10) · the six comparable configurations, in one place, used by the report generator, the trial
// collection and the trial runner. No provider is called here: C to F are measured only for what the rules decide alone,
// which is whether a model WOULD be consulted and what it would be sent.
//
//   A  rules                              D  rules + Anthropic D2
//   B  rules + proposed language (sim.)   E  rules + proposed language (sim.) + OpenAI D2
//   C  rules + OpenAI D2                  F  rules + proposed language (sim.) + Anthropic D2
import { decide } from '../knowledge/retrieval-rules.mjs';
import { compileLexicon } from '../knowledge/query-understanding.mjs';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { runEvaluation } from './real-draft-evaluation.mjs';
import { classify } from './quality-targets.mjs';
import { ai3aScenarios } from './unseen-ai3a-scenarios.mjs';
import { ai3bScenarios } from './unseen-ai3b-scenarios.mjs';
import { ai3b2Scenarios } from './unseen-ai3b2-scenarios.mjs';
import { buildSelectionRequest, estimateTokens, guardPayload, LIMITS } from '../llm/selection-contract.mjs';
import { consultationStop } from '../llm/controlled-discovery.mjs';

export const CONFIGURATIONS = Object.freeze({
  A: { name: 'Rules', language: 'in_use', provider: null }, B: { name: 'Rules + proposed language', language: 'proposed', provider: null, simulation: true },
  C: { name: 'Rules + OpenAI', language: 'in_use', provider: 'openai' }, D: { name: 'Rules + Anthropic', language: 'in_use', provider: 'anthropic' },
  E: { name: 'Proposed language + OpenAI', language: 'proposed', provider: 'openai', simulation: true }, F: { name: 'Proposed language + Anthropic', language: 'proposed', provider: 'anthropic', simulation: true },
});
export const PROPOSED = compileLexicon(undefined, { includeProposed: true });
export const cautious = args => decide({ ...args, lexicon: PROPOSED });
/** The rules a configuration starts from. */
export const rulesOf = language => (language === 'proposed' ? cautious : decide);

export function evaluationSets(drafts = currentDrafts()) {
  return [{ key: 'ai3b', name: 'AI-3B set', benchmark: true, scenarios: ai3bScenarios(drafts) }, { key: 'ai3a', name: 'AI-3A set', benchmark: true, scenarios: ai3aScenarios(drafts) },
    { key: 'ai3b2', name: 'AI-3B.2 set', benchmark: false, scenarios: ai3b2Scenarios(drafts) }];
}

/** Both languages through the rules, once. → Map language → [{ scenario, seen, outcome, base, rows }] */
export function runRules(scenarios, drafts = currentDrafts()) {
  const out = {};
  for (const language of ['in_use', 'proposed']) {
    const fn = rulesOf(language); const bases = []; let rows = null;
    const results = runEvaluation((a) => { rows = a.rows; const r = fn(a); bases.push(r); return r; }, drafts, scenarios);
    out[language] = results.map((r, i) => ({ ...r, outcome: classify(r.scenario, r.seen), base: bases[i], rows }));
  }
  return out;
}

/** Would this question reach a provider when the rules start from `language`? `wire` decides what a candidate looks like. */
export function reachOf(runs, language, i, wire) {
  const r = runs[language][i]; const stop = consultationStop(r.base, runs.proposed[i].base);
  if (stop) return { consulted: false, why: stop };
  const eligible = r.base.diagnostics.eligible ?? []; const set = new Set(eligible);
  const candidates = r.rows.filter(row => set.has(row.articleKey)).map(wire.out).filter(Boolean);
  if (candidates.length > LIMITS.candidates) return { consulted: false, why: 'too_many_eligible_candidates' };
  const guard = guardPayload({ question: r.scenario.text, candidates });
  if (!guard.ok) return { consulted: false, why: guard.reason };
  const accept = r.scenario.accept ?? []; const sent = new Set(candidates.map(c => wire.back(c.key)));
  const right = accept.length ? accept.some(k => sent.has(k)) : null;
  const request = buildSelectionRequest({ question: r.scenario.text, locale: r.scenario.language === 'sw' ? 'sw' : 'en', candidates });
  return { consulted: true, candidates: candidates.length, rightArticleAmongCandidates: right, rightArticleWithheld: right === false && accept.some(k => set.has(k)),
    inputTokens: estimateTokens(request.system) + estimateTokens(request.user) + estimateTokens(JSON.stringify(request.schema)) };
}
