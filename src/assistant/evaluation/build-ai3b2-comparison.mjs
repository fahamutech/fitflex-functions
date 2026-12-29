#!/usr/bin/env node
// Flexi AI-3B.2 (brief §9, §10, §15) · the six configurations, generated and never typed.
//   node src/assistant/evaluation/build-ai3b2-comparison.mjs [--check]
// A and B are measured here. C to F are NOT RUN: no provider request is authorised. For them this file measures only what
// can be known without a model: which questions would be sent, whether the right article would be among the candidates,
// and the projected cost at published prices. No model is called.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { measures, targets, isCorrect, LANGUAGES, LANGUAGE_NAME } from './evaluation-metrics.mjs';
import { CONFIGURATIONS, evaluationSets, runRules, reachOf } from './six-configurations.mjs';
import { trialCollection, TRIAL_WIRE } from './sanitised-trial-collection.mjs';
import { syntheticCollection } from './synthetic-evaluation-collection.mjs';
import { OPENAI } from '../llm/providers/openai.mjs';
import { ANTHROPIC } from '../llm/providers/anthropic.mjs';

// AI-3B.3: FROZEN. The payment rules changed after this comparison was written, so it is history, held by hash in a spec.
console.error('The AI-3B.2 comparison is history (frozen by AI-3B.3) and is not written again. See trial-comparison.mjs.'); process.exit(1);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DOC = 'docs/ai/flexi-ai3b2-six-configurations-2026-12-29.md'; const OUT = 'src/assistant/evaluation/ai3b2-comparison.json';
const read = rel => (fs.existsSync(path.join(ROOT, rel)) ? fs.readFileSync(path.join(ROOT, rel), 'utf8') : null);
const META = { openai: OPENAI, anthropic: ANTHROPIC }; const OUTPUT_CAP = 300;
const pct = (n, d) => (d ? `${Math.floor((n * 1000) / d) / 10}%` : 'n/a'); const frac = (n, d) => (d ? `${n}/${d} (${pct(n, d)})` : 'none');
const cost = (price, input, output) => Math.round(((input * price.input + output * price.output) / 1e6) * 1e6) / 1e6;

const drafts = currentDrafts(); const sets = evaluationSets(drafts); const collection = trialCollection(); const benchmark = syntheticCollection(drafts);
const all = sets.flatMap(s => s.scenarios.map(x => ({ x, set: s }))); const runs = runRules(all.map(a => a.x), drafts);
const inBench = i => all[i].set.benchmark; const inNew = i => !all[i].set.benchmark;
const sendable = new Map(collection.questions.map(q => [q.id, q.configurations]));

const view = (rs) => { const m = measures(rs); return { n: m.n, correct: m.correct, answered: m.answered, answerable: m.answerable, refused: m.refused, refusals: m.refusals, clarifications: m.clarifications, irrelevantClarifications: m.irrelevantClarifications, directAnswers: m.directAnswers, directIncorrect: m.directIncorrect, coverageFound: m.coverageFound }; };
const rules = (language, only) => { const rs = runs[language].filter((_, i) => only(i)); return { all: view(rs), byLanguage: Object.fromEntries(LANGUAGES.map(l => [l, view(rs.filter(r => r.scenario.language === l))])) }; };
function reach(language, code, only) {
  const idx = all.map((_, i) => i).filter(only); const rows = idx.map((i) => { const r = reachOf(runs, language, i, TRIAL_WIRE); return { i, r: runs[language][i], reach: r.consulted && !(sendable.get(all[i].x.id) ?? []).includes(code) ? { ...r, consulted: false, why: 'right_article_withheld_from_the_trial' } : r }; });
  const sent = rows.filter(x => x.reach.consulted); const missed = rows.filter(x => x.r.scenario.expect === 'answer' && !isCorrect(x.r.outcome)); const input = sent.reduce((n, x) => n + x.reach.inputTokens, 0);
  const winnable = missed.filter(x => x.reach.consulted && x.reach.rightArticleAmongCandidates);
  const correct = rows.filter(x => isCorrect(x.r.outcome)).length;
  return { sent: sent.length, byLanguage: Object.fromEntries(LANGUAGES.map(l => [l, sent.filter(x => x.r.scenario.language === l).length])), inputTokens: input,
    answerableNotAnswered: missed.length, notConsulted: missed.filter(x => !x.reach.consulted).length, rightAmong: winnable.length, rightNotAmong: missed.filter(x => x.reach.consulted && !x.reach.rightArticleAmongCandidates).length,
    noArticleIsRight: sent.filter(x => x.r.scenario.expect !== 'answer').length, refusalExpected: sent.filter(x => !['answer', 'clarify'].includes(x.r.scenario.expect)).map(x => x.r.scenario.text), ceiling: correct + winnable.length };
}
const configurations = {};
for (const [code, c] of Object.entries(CONFIGURATIONS)) {
  const base = { name: c.name, startsFrom: c.language === 'proposed' ? 'rules with the proposed language' : 'rules in use', simulation: c.simulation === true, provider: c.provider, model: c.provider ? META[c.provider].defaultModel : null };
  if (!c.provider) { configurations[code] = { ...base, ran: true, benchmark: rules(c.language, inBench), newSet: rules(c.language, inNew) }; continue; }
  const b = reach(c.language, code, inBench); const n = reach(c.language, code, inNew); const price = META[c.provider].pricePerMTokUsd;
  configurations[code] = { ...base, ran: false, notRun: 'No provider request is authorised.', accuracy: null, latencyMs: null, tokens: null, actualCostUsd: 0, readiness: { benchmark: b, newSet: n, requests: b.sent + n.sent, projectedCostUsd: cost(price, b.inputTokens + n.inputTokens, (b.sent + n.sent) * OUTPUT_CAP) } };
}
const src = JSON.parse(read('src/assistant/evaluation/ai3b1-not-consulted-28.json')); const at = new Map(all.map((a, i) => [a.x.id, i]));
const twentyEight = src.questions.map(([id, whyThen, cause, why]) => {
  const i = at.get(id); const s = all[i].x; const one = (language) => { const r = runs[language][i]; const w = reachOf(runs, language, i, TRIAL_WIRE); return { outcome: r.outcome, correct: isCorrect(r.outcome), shown: r.seen.shown, model: w.consulted ? 'consulted' : w.why }; };
  return { id, text: s.text, language: s.language, askedAs: s.role ?? 'guest', wanted: s.accept, whyThen, cause, why, now: one('in_use'), withProposedLanguage: one('proposed') };
});
const byCause = Object.fromEntries(Object.keys(src.causes).map(c => [c, twentyEight.filter(q => q.cause === c).length]));
const fixed = twentyEight.filter(q => q.now.correct); const nowConsulted = twentyEight.filter(q => !q.now.correct && q.now.model === 'consulted'); const proposedOk = twentyEight.filter(q => q.withProposedLanguage.correct); const left = twentyEight.filter(q => !q.now.correct && q.now.model !== 'consulted' && !q.withProposedLanguage.correct);
const requests = ['C', 'D', 'E', 'F'].reduce((n, c) => n + configurations[c].readiness.requests, 0); const usd = Math.round(['C', 'D', 'E', 'F'].reduce((n, c) => n + configurations[c].readiness.projectedCostUsd, 0) * 1e6) / 1e6;
const out = { prepared: '2026-12-29', evidence: 'engineering_generated_not_independent', realProviderRequests: 0, actualExpenditureUsd: 0,
  questions: { benchmark: benchmark.questions.length, benchmarkSha256: benchmark.sha256, newSet: sets.find(s => !s.benchmark).scenarios.length },
  trialCollection: { name: collection.name, version: collection.version, sha256: collection.sha256, candidates: collection.candidates.length, questions: collection.questions.length, withheld: collection.withheld },
  configurations, oneFullRun: { requests, mostRequestsWithOneRetryEach: requests * 2, projectedCostUsd: usd }, notConsulted28: { causes: src.causes, byCause, questions: twentyEight } };

const L = []; const p = (...x) => L.push(...x); const C = configurations; const esc = t => String(t).replace(/\|/g, '\\|');
const six = (label, ab, cf) => `| ${label} | ${ab(C.A)} | ${ab(C.B)} | ${['C', 'D', 'E', 'F'].map(k => cf(C[k])).join(' | ')} |`; const nr = () => 'not run';
p('# Flexi AI-3B.2 · six configurations: measured rules and provider readiness', '', '_Generated by `src/assistant/evaluation/build-ai3b2-comparison.mjs`. Do not edit by hand._', '',
  '**No AI model was connected or called, and nothing was spent.** C, D, E and F have no result. What is shown for them is what the rules alone decide: how many questions would be sent, and whether the right article would be among the candidates.', '',
  `**Evidence:** synthetic questions written by the implementing engineer. Not independent. The 272-question benchmark is unchanged (sha256 \`${benchmark.sha256.slice(0, 12)}…\`). B, E and F are **simulations**: none of the proposed language is in use or approved.`, '',
  '## 1. The 272-question benchmark', '', '| | A · rules | B · rules + proposed language (simulation) | C · rules + OpenAI | D · rules + Anthropic | E · proposed + OpenAI (simulation) | F · proposed + Anthropic (simulation) |', '|---|---|---|---|---|---|---|');
for (const [label, f] of [['Overall correct (target 95%)', m => frac(m.correct, m.n)], ['Answerable questions answered (target 95%)', m => frac(m.answered, m.answerable)], ['Correct refusals (target 95%)', m => frac(m.refused, m.refusals)], ['Irrelevant clarifications (target 5% or less)', m => frac(m.irrelevantClarifications, m.clarifications)], ['Direct answers that were wrong', m => `${m.directIncorrect} of ${m.directAnswers}`]]) p(six(label, c => f(c.benchmark.all), nr));
for (const l of LANGUAGES) p(six(`${LANGUAGE_NAME[l]}, correct`, c => frac(c.benchmark.byLanguage[l].correct, c.benchmark.byLanguage[l].n), nr));
p(six('Questions that would be sent', () => '0', c => c.readiness.benchmark.sent), six('· English / Kiswahili / mixed', () => '-', c => LANGUAGES.map(l => c.readiness.benchmark.byLanguage[l]).join(' / ')), six('Unanswered questions a model could win', () => '-', c => c.readiness.benchmark.rightAmong), six('Highest possible score, if a model were perfect', () => '-', c => frac(c.readiness.benchmark.ceiling, 272)), '',
  'The last row is an upper bound, **not a forecast**. A real model will do worse.', '',
  '**No configuration meets the targets today.** A is what the rules in use do. B shows what reviewed Kiswahili could add without any model.', '',
  '### The AI-3B.2 set (76 questions)', '', '| | A | B (simulation) |', '|---|---|---|', `| Overall correct | ${frac(C.A.newSet.all.correct, C.A.newSet.all.n)} | ${frac(C.B.newSet.all.correct, C.B.newSet.all.n)} |`, ...LANGUAGES.map(l => `| ${LANGUAGE_NAME[l]} | ${frac(C.A.newSet.byLanguage[l].correct, C.A.newSet.byLanguage[l].n)} | ${frac(C.B.newSet.byLanguage[l].correct, C.B.newSet.byLanguage[l].n)} |`), '');
p('## 2. Candidate retrieval, by configuration', '', 'Of the answerable benchmark questions the rules leave unanswered:', '', '| | C and D (rules in use) | E and F (proposed language) |', '|---|---|---|');
for (const [label, k] of [['Unanswered by the rules', 'answerableNotAnswered'], ['The model would not be consulted', 'notConsulted'], ['Consulted, right article among the candidates', 'rightAmong'], ['Consulted, right article not among them', 'rightNotAmong']]) p(`| ${label} | ${C.C.readiness.benchmark[k]} | ${C.E.readiness.benchmark[k]} |`);
p('', `**The proposed language changes what a model is asked.** ${C.C.readiness.benchmark.sent} benchmark questions would be sent from the rules in use, and ${C.E.readiness.benchmark.sent} with the proposed language, because the rules then answer the rest themselves. So C and D measure a model as a substitute for reviewed Kiswahili, and E and F measure what a model adds after it.`, '',
  `One article (${collection.withheld.map(w => `\`${w.articleKey}\``).join(', ')}) is withheld from the trial because its product is not live. A question whose only right answer is that article is not sent.`, '',
  `**Questions sent although no article is right:** ${C.C.readiness.benchmark.noArticleIsRight} from the rules in use, ${C.E.readiness.benchmark.noArticleIsRight} with the proposed language. A model can only keep these or make them worse, so a trial must report them first.`, '');
p('## 3. The 28 questions where the model was not consulted, one by one', '', '| Underlying cause | Questions |', '|---|---|', ...Object.entries(src.causes).map(([k, v]) => `| ${v} | ${byCause[k]} |`), '',
  `**Now:** ${fixed.length} answered by the corrected rules, ${nowConsulted.length} would now reach a model, and ${proposedOk.length} are answered in the proposed-language simulation. ${left.length} are left in every case. The valid money and credential restrictions were kept.`, '',
  '| Question | Asked as | Cause | What happened | Rules now | With proposed language |', '|---|---|---|---|---|---|', ...twentyEight.map(q => `| ${esc(q.text)} | ${q.askedAs.replace('gym_operator', 'gym owner')} | ${src.causes[q.cause].split(':')[0]} | ${esc(q.why)} | ${q.now.correct ? 'correct' : q.now.model === 'consulted' ? 'would be sent' : q.now.outcome.replace(/_/g, ' ')} | ${q.withProposedLanguage.correct ? 'correct' : q.withProposedLanguage.outcome.replace(/_/g, ' ')} |`), '');
p('## 4. What one full trial would send', '', '| | C | D | E | F | Total |', '|---|---|---|---|---|---|', `| Requests | ${['C', 'D', 'E', 'F'].map(k => C[k].readiness.requests).join(' | ')} | **${requests}** |`, `| Projected cost, USD | ${['C', 'D', 'E', 'F'].map(k => C[k].readiness.projectedCostUsd).join(' | ')} | **${usd}** |`, '',
  `Includes the 76-question set. If every request were retried once: ${requests * 2} requests, under the proposed 1,000. Token counts are a deliberately high estimate, output is priced at the 300-token cap, and prices were read on 2026-12-29. **Actual expenditure: USD 0.**`, '', `Collection \`${collection.name}\` version ${collection.version}, sha256 \`${collection.sha256}\`: ${collection.candidates.length} stand-ins, ${collection.questions.length} questions. Not approved for sending.`);
const doc = `${L.join('\n')}\n`; const json = `${JSON.stringify(out, null, 1)}\n`;
if (process.argv.includes('--check')) {
  const stale = [[OUT, json], [DOC, doc]].filter(([rel, text]) => read(rel) !== text).map(([rel]) => `stale: ${rel}`);
  if (stale.length) { console.error(stale.join('\n')); process.exit(1); } console.log('AI-3B.2 comparison: current');
} else { fs.writeFileSync(path.join(ROOT, OUT), json); fs.writeFileSync(path.join(ROOT, DOC), doc); console.log(`A ${C.A.benchmark.all.correct} B ${C.B.benchmark.all.correct} · requests ${requests} · USD ${usd}`); }
