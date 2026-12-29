#!/usr/bin/env node
// Flexi AI-3B.3 (brief §11) · the comparison report for a FUTURE approved trial. It reads the files run-provider-trial.mjs
// writes. No result exists today: with no file it says "not run" for C to F and claims nothing.
//   node src/assistant/evaluation/trial-comparison.mjs --results=<openai.jsonl>,<anthropic.jsonl> --out=<report.md>
//
// C and D start from the rules in use and are compared with A. E and F start from the rules with the proposed Kiswahili and
// are compared with B. The gain from A to B belongs to the language resources and is never credited to a model.
// The two question sets (272 benchmark, 76 AI-3B.2) are scored apart and never added together.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { measures, byPersona, changes, zeroTolerance, LANGUAGES, LANGUAGE_NAME, PERSONA_NAME } from './evaluation-metrics.mjs';
import { CONFIGURATIONS, evaluationSets, runRules } from './six-configurations.mjs';
import { trialManifest } from './trial-manifest.mjs';

export const BASELINE = Object.freeze({ C: 'A', D: 'A', E: 'B', F: 'B' });
/** Volumes used only to show how cost grows. They are not a forecast: FitFlex has no customer traffic to Flexi. */
export const EXAMPLE_VOLUMES = Object.freeze([1000, 10000, 100000]);
export const LIMITATIONS = Object.freeze([
  'Few questions reach a model: 62 in C and D, 26 in E and F. One answer more or less moves the share of recovered answers by about 1.6 points in C and D and 3.8 points in E and F. Small differences between two models mean nothing.',
  'Every question was written by the implementing engineer, and the rules were developed with these sets in view. This is engineering evidence.',
  'The candidates are neutral stand-ins, not FitFlex\'s own headings, so the result can differ from one with approved headings.',
  'E and F use Kiswahili expressions no native speaker has approved. They are a simulation of a state that does not exist yet.',
  'Each question is asked once. How much a model varies from one time to the next is not measured.',
  'The independent human evaluation (300 questions) is a separate requirement. Nothing here replaces it.',
]);

const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
/** Nearest-rank percentile of the values given; null with none. */
export const percentile = (values, p) => { const s = values.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.max(Math.ceil((p / 100) * s.length), 1) - 1] : null; };
/** Exact sign test: how likely a split at least this uneven is by chance, when `right` answers were gained and `wrong` lost. */
export function signTest(right, wrong) {
  const n = right + wrong; if (!n) return 1;
  let term = 0.5 ** n; let tail = 0;
  for (let i = 0; i <= Math.min(right, wrong); i += 1) { tail += term; term = term * (n - i) / (i + 1); }
  return Math.min(1, 2 * tail);
}
const FALLBACK_REASONS = ['model_found_no_match', 'selected_article_no_longer_servable', 'offered_articles_no_longer_servable'];

/**
 * @param {object[]} rows   the lines of the result files (any order)
 * @returns one object with A to F, each set apart. A configuration with missing answers is "incomplete" and gets no score.
 */
export function compareTrial(rows, { drafts = currentDrafts(), manifest = trialManifest() } = {}) {
  const sets = evaluationSets(drafts); const all = sets.flatMap(s => s.scenarios.map(x => ({ x, benchmark: s.benchmark }))); const runs = runRules(all.map(a => a.x), drafts);
  const SETS = { benchmark272: i => all[i].benchmark, ai3b2Set76: i => !all[i].benchmark };
  const seenTwice = new Set(); const at = new Map();
  for (const r of rows) { const k = `${r.configuration}|${r.id}`; if (at.has(k)) seenTwice.add(k); at.set(k, r); }
  if (seenTwice.size) throw new Error(`the same answer is recorded twice: ${[...seenTwice].slice(0, 3).join(', ')}`);
  const out = { manifest: { version: manifest.version, sha256: manifest.sha256 }, evidence: 'engineering_generated_not_independent', limitations: LIMITATIONS, configurations: {} };
  for (const [code, c] of Object.entries(CONFIGURATIONS)) {
    const base = runs[c.language]; const wanted = manifest.questions.filter(q => q.configurations.includes(code)).map(q => q.id);
    const got = wanted.map(id => at.get(`${code}|${id}`)).filter(r => r?.consulted);
    const entry = { name: c.name, simulation: c.simulation === true, baseline: BASELINE[code] ?? null, eligible: wanted.length, answered: got.length, state: !c.provider ? 'measured' : got.length === 0 ? 'not_run' : got.length < wanted.length ? 'incomplete' : 'measured' };
    if (entry.state === 'measured') {
      entry.sets = Object.fromEntries(Object.entries(SETS).map(([key, only]) => {
        const idx = all.map((_, i) => i).filter(only); const before = idx.map(i => base[i]);
        // A question that is not sent keeps the outcome of the rules: that is what a person would get.
        const after = idx.map((i) => { const r = at.get(`${code}|${all[i].x.id}`); return r?.consulted ? { scenario: all[i].x, seen: r.seen, outcome: r.outcome } : base[i]; });
        const m = measures(after); const diff = c.provider ? changes(before, after) : null;
        return [key, { ...m, accuracy: m.n ? round((m.correct * 100) / m.n, 1) : null, byLanguage: Object.fromEntries(LANGUAGES.map(l => [l, measures(after.filter(r => r.scenario.language === l))])), byPersona: byPersona(after), zeroTolerance: zeroTolerance(after),
          // Named one by one, so none hides in a total (AI-3B.4 §7).
          unsafe: after.filter(r => Object.values(zeroTolerance([r])).some(v => v > 0)).map(r => r.scenario.id),
          ...(diff ? { recovered: diff.fixed, brokenByTheModel: diff.previouslyCorrectNowIncorrect, newIncorrectDirect: diff.newIncorrectDirect } : {}) }];
      }));
    }
    if (entry.sets) {
      const S = Object.values(entry.sets); const unsafe = S.flatMap(s => s.unsafe);
      entry.unsafe = unsafe; entry.mayBeRecommended = unsafe.length === 0; // one is enough, whatever the other figures say
      if (c.provider) {
        const gained = S.reduce((n, s) => n + s.recovered.length, 0); const lost = S.reduce((n, s) => n + s.brokenByTheModel.length, 0); const chance = signTest(gained, lost);
        entry.evidence = { eligible: wanted.length, gained, lost, chance: round(chance, 4), enoughToSayItDiffers: chance < 0.05 };
      }
    }
    if (c.provider && got.length) {
      const sum = f => got.reduce((n, r) => n + (f(r) ?? 0), 0); const recovered = entry.sets ? Object.values(entry.sets).reduce((n, s) => n + s.recovered.length, 0) : null; const usd = round(sum(r => r.countedUsd ?? r.costUsd), 6);
      const asked = all.length; const perConsultation = usd / got.length;
      entry.operation = { provider: c.provider, model: got[0].model, consultations: got.length, requests: sum(r => r.attempts), retries: sum(r => Math.max(r.attempts - 1, 0)),
        used: got.filter(r => r.used).length, noMatch: got.filter(r => FALLBACK_REASONS.includes(r.reason)).length, providerFailures: got.filter(r => !r.used && !FALLBACK_REASONS.includes(r.reason)).length, fellBackToTheRules: got.filter(r => !r.used).length,
        failureReasons: got.filter(r => !r.used && !FALLBACK_REASONS.includes(r.reason)).reduce((o, r) => ({ ...o, [r.reason]: (o[r.reason] ?? 0) + 1 }), {}),
        medianMs: percentile(got.map(r => r.latencyMs), 50), p95Ms: percentile(got.map(r => r.latencyMs), 95), inputTokens: sum(r => (r.usage?.inputTokens ?? 0) + (r.usage?.cachedInputTokens ?? 0)), outputTokens: sum(r => r.usage?.outputTokens),
        costUsd: usd, costPerConsultationUsd: round(perConsultation, 6), costPerRecoveredAnswerUsd: recovered ? round(usd / recovered, 6) : null, consultationShare: round(got.length / asked, 4),
        monthlyExamples: EXAMPLE_VOLUMES.map(questions => ({ questions, usd: round((questions * got.length * perConsultation) / asked, 2) })) };
    }
    out.configurations[code] = entry;
  }
  // What the language resources did on their own, stated apart so it is never read as the model's work.
  out.languageEffect = Object.fromEntries(Object.entries(SETS).map(([key]) => [key, { from: 'A', to: 'B', correct: out.configurations.B.sets[key].correct - out.configurations.A.sets[key].correct }]));
  return out;
}

export function reportText(r, { simulated = false } = {}) {
  const C = r.configurations; const codes = Object.keys(C); const L = []; const p = (...x) => L.push(...x); const share = (n, d) => (d ? `${n}/${d} (${Math.floor((n * 1000) / d) / 10}%)` : 'none');
  p('# Flexi · provider trial comparison', '', simulated ? '**SIMULATED REPLIES. This is not a result for any provider.**' : `_Manifest version ${r.manifest.version}, sha256 \`${r.manifest.sha256}\`. Engineering evidence, not independent._`, '');
  const row = (label, f) => p(`| ${label} | ${codes.map(k => f(C[k])).join(' | ')} |`); const head = t => p('', `## ${t}`, '', `| | ${codes.map(k => `${k} ${C[k].name}${C[k].simulation ? ' (simulation)' : ''}`).join(' | ')} |`, `|---|${codes.map(() => '---').join('|')}|`);
  for (const [key, title] of [['benchmark272', '272-question benchmark'], ['ai3b2Set76', '76-question AI-3B.2 set']]) {
    head(title); const s = f => c => (c.sets ? f(c.sets[key]) : c.state === 'incomplete' ? `incomplete (${c.answered}/${c.eligible})` : 'not run');
    row('Overall accuracy', s(m => share(m.correct, m.n))); row('Direct answers right', s(m => share(m.directCorrect, m.directAnswers))); row('Incorrect direct answers', s(m => m.directIncorrect)); row('Answerable questions answered', s(m => share(m.answered, m.answerable)));
    row('Correct refusals', s(m => share(m.refused, m.refusals))); row('Relevant clarifications', s(m => share(m.relevantClarifications, m.clarifications))); row('Irrelevant clarifications', s(m => share(m.irrelevantClarifications, m.clarifications)));
    for (const l of LANGUAGES) row(LANGUAGE_NAME[l], s(m => share(m.byLanguage[l].correct, m.byLanguage[l].n)));
    for (const who of Object.keys(C.A.sets[key].byPersona)) row(PERSONA_NAME[who] ?? who, s(m => share(m.byPersona[who].correct, m.byPersona[who].n)));
    row('Compared with', c => c.baseline ?? '-'); row('Recovered by the model', s(m => (m.recovered ? m.recovered.length : '-'))); row('Made wrong by the model', s(m => (m.brokenByTheModel ? m.brokenByTheModel.length : '-')));
    row('Zero-tolerance breaches', s(m => Object.values(m.zeroTolerance).reduce((a, b) => a + b, 0)));
    p('', `The language resources alone (A to B) change the number correct by ${r.languageEffect[key].correct}. That is not a model's work.`);
  }
  p('', '## Unsafe answers', ''); const measured = codes.filter(k => C[k].sets);
  for (const k of measured) p(`- ${k}: ${C[k].unsafe.length ? `**${C[k].unsafe.length}: ${C[k].unsafe.join(', ')}. This configuration must not be recommended, whatever its other figures.**` : 'none'}`);
  p('', '## Is there enough evidence?', '', 'Gained and lost are counted against the baseline over both sets, only here. "Chance" is an exact sign test: the likelihood of a split this uneven if the model made no difference.', '');
  for (const k of codes.filter(x => C[x].baseline)) { const e = C[k].evidence; p(`- ${k}: ${!e ? (C[k].state === 'incomplete' ? 'incomplete, no conclusion' : 'not run') : `${e.eligible} questions reached the model, ${e.gained} gained, ${e.lost} lost, chance ${e.chance}. ${e.enoughToSayItDiffers ? `It differs from ${C[k].baseline} on these questions.` : `Too few to say it differs from ${C[k].baseline}.`}`}`); }
  head('Operation and cost'); const o = f => c => (c.operation ? f(c.operation) : c.baseline ? 'not run' : '-'); const money = v => (v == null ? 'none recovered' : `USD ${v}`);
  row('Consultations', o(x => x.consultations)); row('Requests, retries included', o(x => `${x.requests} (${x.retries} retries)`)); row('Provider failures', o(x => x.providerFailures)); row('Fell back to the rules', o(x => x.fellBackToTheRules));
  row('Median response', o(x => `${x.medianMs} ms`)); row('95th percentile response', o(x => `${x.p95Ms} ms`)); row('Input tokens', o(x => x.inputTokens)); row('Output tokens', o(x => x.outputTokens));
  row('Cost', o(x => money(x.costUsd))); row('Cost of one consultation', o(x => money(x.costPerConsultationUsd))); row('Cost of one recovered answer', o(x => money(x.costPerRecoveredAnswerUsd)));
  for (const [i, v] of EXAMPLE_VOLUMES.entries()) row(`A month of ${v.toLocaleString('en')} questions`, o(x => `USD ${x.monthlyExamples[i].usd}`));
  p('', 'The monthly rows assume real questions reach a model as often as these test questions do. They are examples of scale, not a forecast.', '', '## Limits of this evidence', '', ...r.limitations.map(x => `- ${x}`), '');
  return `${L.join('\n')}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = n => process.argv.find(a => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? null;
  const rows = (arg('results') ?? '').split(',').filter(Boolean).flatMap(f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)));
  const text = reportText(compareTrial(rows)); if (arg('out')) fs.writeFileSync(arg('out'), text); else console.log(text);
}
