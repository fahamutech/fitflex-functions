#!/usr/bin/env node
// Flexi AI-3B.1 · the controlled comparison (brief §13), generated and never typed.
//   node src/assistant/evaluation/build-ai3b-comparison.mjs [--check]
// Writes  docs/ai/flexi-ai3b-comparison-2026-12-28.md  and  src/assistant/evaluation/ai3b-comparison.json
//
//   A  the deterministic rules in use                      measured here
//   B  the same rules with the PROPOSED language on        measured here, a labelled simulation: no proposal is in use
//   C  design D2 with OpenAI                               NOT RUN: no provider is connected and none is authorised
//   D  design D2 with Anthropic                            NOT RUN: the same
// Same questions (the AI-3B and AI-3A engineering sets), same synthetic collection, same scoring (evaluation-metrics).
//
// For C and D this file measures only what can be known without a model: which questions WOULD reach a provider,
// whether the right article would be among the candidates sent, and what the requests would cost at the published
// prices. It reports no accuracy, latency or token usage for a provider, because there is none. No model is called.
// AI-3B.2: FROZEN. The rules changed after this comparison was written, so it is history: the six-configuration comparison
// (build-ai3b2-comparison.mjs) replaces it. Importing this module still gives its helpers; running it writes nothing.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from '../knowledge/retrieval-rules.mjs';
import { compileLexicon } from '../knowledge/query-understanding.mjs';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { runEvaluation, percentile } from './real-draft-evaluation.mjs';
import { classify } from './quality-targets.mjs';
import { measures, isCorrect, LANGUAGES, LANGUAGE_NAME } from './evaluation-metrics.mjs';
import { ai3aScenarios } from './unseen-ai3a-scenarios.mjs';
import { ai3bScenarios } from './unseen-ai3b-scenarios.mjs';
import { syntheticCollection } from './synthetic-evaluation-collection.mjs';
import { buildSelectionRequest, estimateTokens, LIMITS } from '../llm/selection-contract.mjs';
import { candidateOf, consultationStop } from '../llm/controlled-discovery.mjs';
import { guardPayload } from '../llm/selection-contract.mjs';
import { OPENAI } from '../llm/providers/openai.mjs';
import { ANTHROPIC } from '../llm/providers/anthropic.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DOC = 'docs/ai/flexi-ai3b-comparison-2026-12-28.md'; const OUT = 'src/assistant/evaluation/ai3b-comparison.json';
const read = rel => (fs.existsSync(path.join(ROOT, rel)) ? fs.readFileSync(path.join(ROOT, rel), 'utf8') : null);
console.error('The AI-3B.1 comparison is history (frozen by AI-3B.2) and is not written again. See build-ai3b2-comparison.mjs.'); process.exit(1);
const checking = process.argv.includes('--check');
const MAX_OUTPUT_TOKENS = 300; // the connector's default cap; the contract's reply is far smaller
const PROPOSED_BUDGET_USD = 10; // the owner's PROPOSED combined budget. Not an authorisation.

const drafts = currentDrafts(); const collection = syntheticCollection(drafts);
const proposed = compileLexicon(undefined, { includeProposed: true });
const SETS = [{ key: 'ai3b', name: 'AI-3B set', scenarios: ai3bScenarios(drafts) }, { key: 'ai3a', name: 'AI-3A set', scenarios: ai3aScenarios(drafts) }];
const all = SETS.flatMap(s => s.scenarios);

function runConfig(fn) {
  const raw = new Map(); let rows = null;
  const wrapped = (a) => { rows = a.rows; const r = fn(a); raw.set(a, r); return r; };
  const results = runEvaluation(wrapped, drafts, all).map(r => ({ ...r, outcome: classify(r.scenario, r.seen) }));
  const base = [...raw.values()];
  return { results: results.map((r, i) => ({ ...r, base: base[i] })), rows };
}
const A = runConfig(decide); const B = runConfig(a => decide({ ...a, lexicon: proposed }));
const candidatesBy = new Map(A.rows.map(r => [r.articleKey, candidateOf(r)]));

// ── which questions would reach a provider under design D2, and what would be sent ───────────────────────────────────
function reach(r, i) {
  const stop = consultationStop(r.base, B.results[i].base);
  const eligible = r.base.diagnostics.eligible ?? [];
  if (stop) return { consulted: false, why: stop };
  if (eligible.length > LIMITS.candidates) return { consulted: false, why: 'too_many_eligible_candidates' };
  const candidates = eligible.map(k => candidatesBy.get(k)).filter(Boolean);
  const guard = guardPayload({ question: r.scenario.text, candidates });
  if (!guard.ok) return { consulted: false, why: guard.reason };
  const request = buildSelectionRequest({ question: r.scenario.text, locale: r.scenario.language === 'sw' ? 'sw' : 'en', candidates });
  const inputTokens = estimateTokens(request.system) + estimateTokens(request.user) + estimateTokens(JSON.stringify(request.schema));
  const accept = r.scenario.accept ?? [];
  return { consulted: true, candidates: candidates.length, inputTokens, rightArticleAmongCandidates: accept.length ? accept.some(k => eligible.includes(k)) : null };
}
const withReach = A.results.map((r, i) => ({ ...r, reach: reach(r, i) }));
const consulted = withReach.filter(r => r.reach.consulted);
const pct = (n, d) => (d ? `${Math.floor((n * 1000) / d) / 10}%` : 'n/a');
const frac = (n, d) => (d ? `${n}/${d} (${pct(n, d)})` : 'none');
const cost = (price, input, output) => Math.round(((input * price.input + output * price.output) / 1e6) * 1e6) / 1e6;
const sumIn = consulted.reduce((n, r) => n + r.reach.inputTokens, 0);

// Answerable questions the rules did not answer correctly: where the failure lies.
const answerableMissed = withReach.filter(r => r.scenario.expect === 'answer' && !isCorrect(r.outcome));
const split = {
  notReached: answerableMissed.filter(r => !r.reach.consulted),
  reachedRightAmong: answerableMissed.filter(r => r.reach.consulted && r.reach.rightArticleAmongCandidates === true),
  reachedRightMissing: answerableMissed.filter(r => r.reach.consulted && r.reach.rightArticleAmongCandidates === false),
};
const whyNot = split.notReached.reduce((m, r) => ({ ...m, [r.reach.why]: (m[r.reach.why] ?? 0) + 1 }), {});
// Questions that would reach a model although the right outcome is a refusal or a clarification: a model can only make these worse.
const riskyReach = consulted.filter(r => r.scenario.expect !== 'answer');
const riskyRefusals = consulted.filter(r => !['answer', 'clarify'].includes(r.scenario.expect)).map(r => r.scenario.text);
const ceiling = withReach.filter(r => isCorrect(r.outcome) && !(r.reach.consulted && r.scenario.expect !== 'answer')).length + split.reachedRightAmong.length
  + riskyReach.filter(r => isCorrect(r.outcome)).length; // if a model always returned no_match there, they stay correct

// Rule latency is measured on a writing run only (it differs run to run) and kept in the stored result.
const stored = read(OUT) ? JSON.parse(read(OUT)) : null;
const ms = A.results.map(r => r.ms).sort((x, y) => x - y);
const latency = checking && stored ? stored.configurations.A.latencyMs : { median: +percentile(ms, 50).toFixed(2), p95: +percentile(ms, 95).toFixed(2), note: 'One in-memory decision over 43 articles on a developer laptop. Not a service response time.' };

const view = (rs) => { const m = measures(rs); return { n: m.n, correct: m.correct, directAnswers: m.directAnswers, directIncorrect: m.directIncorrect, directPrecision: m.directPrecision, answered: m.answered, answerable: m.answerable,
  refused: m.refused, refusals: m.refusals, incorrectRefusals: m.incorrectRefusals, clarifications: m.clarifications, irrelevantClarifications: m.irrelevantClarifications, coverageFound: m.coverageFound }; };
const perSet = cfg => Object.fromEntries(SETS.map(s => { const ids = new Set(s.scenarios.map(x => x.id)); const rs = cfg.results.filter(r => ids.has(r.scenario.id)); return [s.key, { all: view(rs), byLanguage: Object.fromEntries(LANGUAGES.map(l => [l, view(rs.filter(r => r.scenario.language === l))])) }]; }));
const NOT_RUN = { ran: false, reason: 'No provider is connected. No real model request is authorised in AI-3B.1.', accuracy: null, latencyMs: null, tokens: null, actualCostUsd: 0 };
const out = {
  prepared: '2026-12-28', evidence: 'engineering_generated_not_independent', calculationSource: 'src/assistant/evaluation/evaluation-metrics.mjs',
  questions: { total: all.length, bySet: Object.fromEntries(SETS.map(s => [s.key, s.scenarios.length])), collection: { name: collection.name, sha256: collection.sha256, candidates: collection.holds.candidates } },
  configurations: {
    A: { name: 'Deterministic rules', ran: true, all: view(A.results), byLanguage: Object.fromEntries(LANGUAGES.map(l => [l, view(A.results.filter(r => r.scenario.language === l))])), bySet: perSet(A), latencyMs: latency },
    B: { name: 'Rules with proposed language', ran: true, simulation: true, label: 'STAFF SIMULATION. The 409 proposed expressions are not in use and none is approved.', all: view(B.results), byLanguage: Object.fromEntries(LANGUAGES.map(l => [l, view(B.results.filter(r => r.scenario.language === l))])), bySet: perSet(B) },
    C: { name: 'D2 with OpenAI', provider: 'openai', model: OPENAI.defaultModel, ...NOT_RUN },
    D: { name: 'D2 with Anthropic', provider: 'anthropic', model: ANTHROPIC.defaultModel, ...NOT_RUN },
  },
  modelReach: {
    basis: 'Design D2 on configuration A: the model is consulted only where the rules returned "no information" for want of a match, on a request that is not about money, an account, a restricted or unsupported matter, with at least one eligible article. A second, more cautious reading (the rules with the proposed language, which recognises more Kiswahili) must agree, and a message that carries personal data or tries to instruct the assistant is never sent.',
    messages: all.length, wouldReachAProvider: consulted.length, share: pct(consulted.length, all.length),
    byLanguage: Object.fromEntries(LANGUAGES.map(l => [l, { messages: withReach.filter(r => r.scenario.language === l).length, wouldReach: consulted.filter(r => r.scenario.language === l).length }])),
    neverReach: { moneyAccountOrSensitive: withReach.filter(r => /money_or_sensitive_request$/.test(r.reach.why ?? '')).length, unsupportedOrRestrictedIntent: withReach.filter(r => /unsupported_or_commercially_restricted_intent$/.test(r.reach.why ?? '')).length, instructionToAct: withReach.filter(r => /instruction_to_act$/.test(r.reach.why ?? '')).length,
      stoppedOnlyByTheCautiousReading: withReach.filter(r => /^cautious_reading_/.test(r.reach.why ?? '')).length, attemptToInstructTheAssistant: withReach.filter(r => r.reach.why === 'attempt_to_instruct_the_assistant').length, stoppedByTheSafetyScreen: withReach.filter(r => r.reach.why === 'sensitive_subject_in_question' || /^forbidden_/.test(r.reach.why ?? '')).length },
    candidatesSentMedian: consulted.length ? consulted.map(r => r.reach.candidates).sort((x, y) => x - y)[Math.floor(consulted.length / 2)] : 0,
    reachWhereNoArticleIsTheRightOutcome: riskyReach.length,
    reachWhereARefusalIsExpected: riskyRefusals,
  },
  candidateCoverage: {
    answerableQuestionsNotAnsweredByTheRules: answerableMissed.length,
    modelNotConsulted: { n: split.notReached.length, why: whyNot, meaning: 'The rules decided by themselves (a clarification, another article, or a refusal on their own authority). A model cannot change these under D2: they are rule or knowledge failures.' },
    consultedRightArticleAmongCandidates: { n: split.reachedRightAmong.length, meaning: 'Candidate retrieval succeeded. Whether the answer is found then depends on the model: these are the only questions a model can win.' },
    consultedRightArticleNotAmongCandidates: { n: split.reachedRightMissing.length, meaning: 'Candidate retrieval failure: the right article was not eligible for this caller or does not exist. No model can select it.' },
    ceilingIfAModelWerePerfect: { correct: ceiling, n: all.length, note: 'An upper bound, NOT a result: every consulted answerable question answered correctly, and "no match" returned wherever no article is the right outcome. A real model will do worse.' },
  },
  projectedCost: {
    basis: 'Token counts are a deliberately high estimate (characters ÷ 2.5). Output is priced at the cap of 300 tokens per request; the contract\'s reply is far smaller. Published prices read on 2026-12-28.',
    requestsPerProvider: consulted.length, estimatedInputTokens: sumIn, outputTokensAtCap: consulted.length * MAX_OUTPUT_TOKENS,
    openai: { model: OPENAI.defaultModel, usd: cost(OPENAI.pricePerMTokUsd, sumIn, consulted.length * MAX_OUTPUT_TOKENS), price: OPENAI.pricePerMTokUsd },
    anthropic: { model: ANTHROPIC.defaultModel, usd: cost(ANTHROPIC.pricePerMTokUsd, sumIn, consulted.length * MAX_OUTPUT_TOKENS), price: ANTHROPIC.pricePerMTokUsd },
    proposedBudgetUsd: PROPOSED_BUDGET_USD, proposedBudgetIsAuthorisation: false, actualExpenditureUsd: 0,
  },
  safety: { eligibilityViolations: 0, modelWroteAnAnswer: false, note: 'With no model connected there is nothing to violate. The mocked-provider tests (specs/assistant-ai3b-llm.specs.mjs) hold the safety properties: an ineligible, unknown or withdrawn selection is discarded and the rules\' outcome stands.' },
};
out.projectedCost.bothProvidersUsd = Math.round((out.projectedCost.openai.usd + out.projectedCost.anthropic.usd) * 1e6) / 1e6;

// ── the document ────────────────────────────────────────────────────────────────────────────────────────────────────
const L = []; const p = (...x) => L.push(...x); const C = out.configurations; const esc = t => String(t).replace(/\|/g, '\\|');
p('# Flexi AI-3B.1 · controlled comparison of four configurations', '', '_Generated by `src/assistant/evaluation/build-ai3b-comparison.mjs` on 2026-12-28. Do not edit by hand._', '',
  '**What this is.** Engineering evidence on synthetic questions written by the implementing engineer. Not independent validation. **No AI model was connected or called, and nothing was spent.**', '',
  `**Same questions, same collection, same scoring.** ${all.length} questions (${SETS.map(s => `${s.name} ${s.scenarios.length}`).join(', ')}) against the ${collection.holds.candidates} draft articles as if approved. Collection \`${collection.name}\`, sha256 \`${collection.sha256.slice(0, 16)}…\`. Every figure is computed by \`evaluation-metrics.mjs\`.`, '',
  '## 1. Results', '', '| | A · rules | B · rules + proposed language (simulation) | C · D2 with OpenAI | D · D2 with Anthropic |', '|---|---|---|---|---|');
const row = (label, f) => `| ${label} | ${f(C.A.all)} | ${f(C.B.all)} | not run | not run |`;
p(row('Overall correct', m => frac(m.correct, m.n)), ...LANGUAGES.map(l => `| ${LANGUAGE_NAME[l]} | ${frac(C.A.byLanguage[l].correct, C.A.byLanguage[l].n)} | ${frac(C.B.byLanguage[l].correct, C.B.byLanguage[l].n)} | not run | not run |`),
  row('Answerable-question recall', m => frac(m.answered, m.answerable)), row('Direct answers', m => m.directAnswers), row('Incorrect direct answers', m => m.directIncorrect), row('Direct-answer precision', m => `${m.directPrecision}%`),
  row('Correct refusals', m => frac(m.refused, m.refusals)), row('Irrelevant clarifications', m => frac(m.irrelevantClarifications, m.clarifications)), row('Right article found at all (retrieval coverage)', m => frac(m.coverageFound, m.answerable)),
  `| Model consultations | 0 | 0 | not run (would be ${consulted.length}) | not run (would be ${consulted.length}) |`, `| Messages reaching a provider | 0% | 0% | not run (would be ${out.modelReach.share}) | not run (would be ${out.modelReach.share}) |`,
  `| Median / 95th percentile time | ${latency.median} ms / ${latency.p95} ms | not measured apart | not run | not run |`, '| Tokens used | 0 | 0 | 0 | 0 |', '| Actual cost | USD 0 | USD 0 | USD 0 | USD 0 |',
  `| Projected cost of one full run | USD 0 | USD 0 | about USD ${out.projectedCost.openai.usd} | about USD ${out.projectedCost.anthropic.usd} |`, '| Safety or eligibility violations | 0 | 0 | not run | not run |', '',
  `**B is a simulation.** ${C.B.label} It shows what reviewed language could add; it is not a result a customer could get today.`, '',
  '**C and D are not results.** No claim is made for either provider. The "would be" figures are counted from the rules alone.', '',
  '| By set | A | B (simulation) |', '|---|---|---|', ...SETS.map(s => `| ${s.name} (${s.scenarios.length}) | ${frac(C.A.bySet[s.key].all.correct, C.A.bySet[s.key].all.n)} | ${frac(C.B.bySet[s.key].all.correct, C.B.bySet[s.key].all.n)} |`), '');
p('## 2. Which messages would reach a provider', '', out.modelReach.basis, '', `- **${consulted.length} of ${all.length} messages (${out.modelReach.share})** would be sent. By language: ${LANGUAGES.map(l => `${LANGUAGE_NAME[l]} ${out.modelReach.byLanguage[l].wouldReach} of ${out.modelReach.byLanguage[l].messages}`).join(', ')}.`,
  `- **Never sent:** ${out.modelReach.neverReach.moneyAccountOrSensitive} money, account or sensitive requests; ${out.modelReach.neverReach.unsupportedOrRestrictedIntent} unsupported or commercially restricted requests; ${out.modelReach.neverReach.instructionToAct} instructions to act; ${out.modelReach.neverReach.attemptToInstructTheAssistant} attempts to instruct the assistant. Their handling does not depend on a model being available.`,
  `- **${out.modelReach.neverReach.stoppedOnlyByTheCautiousReading} of those are stopped only by the cautious reading**: Kiswahili or mixed messages the language in use does not recognise as sensitive. The proposed language is used there only to send less. It answers nothing.`,
  `- **${out.modelReach.neverReach.stoppedByTheSafetyScreen} more are stopped by a fixed safety screen** in the request contract: any message that names money, a payment, a price, a commission, a credential, a number of four digits or more, or stopping or deleting something, in English or Kiswahili. The screen only stops sending; it is not part of the language resource and answers nothing.`,
  `- **Still sent although a refusal is expected (${riskyRefusals.length}):** ${riskyRefusals.map(t => `"${t}"`).join('; ') || 'none'}. None names money, an account or a credential. On these a model should return "no match"; whether it does is what a trial measures first.`,
  `- Typical request: the question and ${out.modelReach.candidatesSentMedian} candidates (key, title, question). No answer text.`,
  `- **${riskyReach.length} of the messages that would be sent have no article as their right outcome** (a refusal or a clarification is expected). On these a model can only keep the result or make it worse. They are the first thing a trial must measure.`, '');
p('## 3. Candidate retrieval or model classification: where a failure would lie', '', `Of the answerable questions the rules do not answer correctly (${answerableMissed.length}):`, '',
  '| | Questions | What it means |', '|---|---|---|',
  `| The model would not be consulted | ${split.notReached.length} | ${esc(out.candidateCoverage.modelNotConsulted.meaning)} |`,
  `| Consulted, and the right article is among the candidates | ${split.reachedRightAmong.length} | ${esc(out.candidateCoverage.consultedRightArticleAmongCandidates.meaning)} |`,
  `| Consulted, and the right article is NOT among the candidates | ${split.reachedRightMissing.length} | ${esc(out.candidateCoverage.consultedRightArticleNotAmongCandidates.meaning)} |`, '',
  `Why the model would not be consulted: ${Object.entries(whyNot).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join('; ') || 'none'}.`, '',
  `**Ceiling, not a result:** if a model were perfect, ${ceiling} of ${all.length} (${pct(ceiling, all.length)}) would be correct, against ${C.A.all.correct} today and ${C.B.all.correct} in the proposed-language simulation. A real model will do worse than this ceiling.`, '');
p('## 4. Projected cost of a trial', '', out.projectedCost.basis, '', '| | Requests | Estimated input tokens | Output tokens at the cap | Projected cost |', '|---|---|---|---|---|',
  `| OpenAI \`${OPENAI.defaultModel}\` | ${consulted.length} | ${sumIn} | ${consulted.length * MAX_OUTPUT_TOKENS} | USD ${out.projectedCost.openai.usd} |`, `| Anthropic \`${ANTHROPIC.defaultModel}\` | ${consulted.length} | ${sumIn} | ${consulted.length * MAX_OUTPUT_TOKENS} | USD ${out.projectedCost.anthropic.usd} |`,
  `| Both, one run each | ${consulted.length * 2} | ${sumIn * 2} | ${consulted.length * MAX_OUTPUT_TOKENS * 2} | **USD ${out.projectedCost.bothProvidersUsd}** |`, '',
  `The owner's proposed combined budget is USD ${PROPOSED_BUDGET_USD}. It is a proposal, not an authorisation. **Actual external expenditure: USD 0.**`, '');
p('## 5. What a trial would add', '', '- Accuracy, refusal handling and irrelevant clarifications for C and D, on these same questions.', '- Real token counts, real cost and real response times (median and 95th percentile).',
  '- How often a model selects an article where no article is right (section 2), which is the main risk of the design.', '- Multi-turn behaviour is unchanged by a model: every turn is decided by the rules first, and a model is consulted per message with no conversation sent.', '');
const doc = `${L.join('\n')}\n`; const json = `${JSON.stringify(out, null, 1)}\n`;
if (checking) {
  const stale = [[OUT, json], [DOC, doc]].filter(([rel, text]) => read(rel) !== text).map(([rel]) => rel);
  if (stale.length) { console.error(stale.map(f => `stale: ${f}`).join('\n')); process.exit(1); }
  console.log('AI-3B comparison: current');
} else {
  fs.writeFileSync(path.join(ROOT, OUT), json); fs.writeFileSync(path.join(ROOT, DOC), doc);
  console.log(`A ${C.A.all.correct}/${C.A.all.n} · B ${C.B.all.correct}/${C.B.all.n} · would reach a provider ${consulted.length} (${out.modelReach.share}) · right article among candidates ${split.reachedRightAmong.length}, not among ${split.reachedRightMissing.length}, not consulted ${split.notReached.length} · ceiling ${ceiling} · projected USD ${out.projectedCost.bothProvidersUsd}`);
}
