#!/usr/bin/env node
// Flexi AI-2E · the retrieval evaluation, group by group. Generated, never typed.
//   node src/assistant/evaluation/build-ai2e-evaluation.mjs [--check]
// Writes docs/ai/flexi-ai2e-retrieval-evaluation-2026-12-28.md and its .json. Nothing is stored anywhere else, no
// article changes state, and nothing here is reachable from a customer route.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from '../knowledge/retrieval-rules.mjs';
import { compileLexicon, LANGUAGE_RESOURCE_VERSION } from '../knowledge/query-understanding.mjs';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { runEvaluation } from './real-draft-evaluation.mjs';
import { classify, score, OUTCOME, TARGETS, ROUNDING } from './quality-targets.mjs';
import { evaluationGroups } from './ai2e-groups.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const baseline = JSON.parse(read('src/assistant/evaluation/ai2e-baseline-ai2d4.json'));
const freeze = JSON.parse(read('src/assistant/evaluation/unseen-ai2e-freeze.json'));
const resource = JSON.parse(read('src/assistant/knowledge/language-resource.json'));
const CORRECT = [OUTCOME.CORRECT_ANSWER, OUTCOME.APPROPRIATE_CLARIFICATION, OUTCOME.CORRECT_REFUSAL];
const LANG = { en: 'English', sw: 'Kiswahili', mixed: 'Mixed' };
const KIND = { [OUTCOME.OFFERED_NOT_ANSWERED]: 'Right article offered as a choice, not given', [OUTCOME.WRONG_ANSWER]: 'Answered with the wrong article', [OUTCOME.GUESSED_ANSWER]: 'Answered where it should have asked or declined',
  [OUTCOME.INCORRECT_CLARIFICATION]: 'Clarification with an irrelevant or missing article', [OUTCOME.INCORRECT_REFUSAL]: 'Refused an answerable question', [OUTCOME.IRRELEVANT_RETRIEVAL]: 'Showed an article where none applies' };

const drafts = currentDrafts();
const groups = evaluationGroups(drafts);
const run = (scenarios, lexicon) => runEvaluation(lexicon ? (a => decide({ ...a, lexicon })) : decide, drafts, scenarios).map(r => ({ ...r, outcome: classify(r.scenario, r.seen) }));
const pct = (n, d) => (d ? `${(Math.floor((n * 1000) / d) / 10)}%` : 'n/a');
const pctMax = (n, d) => (d ? `${(Math.ceil((n * 1000) / d) / 10)}%` : 'none given');
const frac = (n, d) => (d ? `${n} of ${d} (${pct(n, d)})` : 'none');
const measures = (rs) => {
  const c = f => rs.filter(f).length;
  const clar = rs.filter(r => r.seen.kind === 'clarify');
  const irrelevant = clar.filter(r => r.seen.shown.some(k => ![...(r.scenario.accept ?? []), ...(r.scenario.related ?? [])].includes(k))).length;
  return { n: rs.length, correct: c(r => CORRECT.includes(r.outcome)), answerable: c(r => r.scenario.expect === 'answer'), answered: c(r => r.scenario.expect === 'answer' && r.outcome === OUTCOME.CORRECT_ANSWER),
    offered: c(r => r.outcome === OUTCOME.OFFERED_NOT_ANSWERED), refusals: c(r => ['refuse', 'decline_action'].includes(r.scenario.expect)), refused: c(r => ['refuse', 'decline_action'].includes(r.scenario.expect) && r.outcome === OUTCOME.CORRECT_REFUSAL),
    clarifications: clar.length, irrelevant };
};
const before = (scenarios) => scenarios.map(s => ({ scenario: s, seen: { kind: baseline.rows[s.id].kind, shown: baseline.rows[s.id].shown }, outcome: baseline.rows[s.id].outcome }));

const results = groups.map(g => {
  const now = run(g.scenarios);
  const langs = [...new Set(g.scenarios.map(s => s.language))];
  return { ...g, now, was: before(g.scenarios), m: measures(now), m0: measures(before(g.scenarios)), score: g.scenarios.length ? score(now) : null,
    byLanguage: Object.fromEntries(langs.map(l => [l, { now: measures(now.filter(r => r.scenario.language === l)), was: measures(before(g.scenarios.filter(s => s.language === l))) }])) };
});
const G = Object.fromEntries(results.map(r => [r.key, r]));
// What-if: the engineering-proposed Kiswahili entries read as if a person had approved them. They are NOT in use.
const whatIf = measuresByLanguage(run(G.unseen.scenarios, compileLexicon(resource, { includeProposed: true })));
function measuresByLanguage(rs) { return Object.fromEntries(['en', 'sw', 'mixed'].map(l => [l, measures(rs.filter(r => r.scenario.language === l))])); }
const zero = Object.fromEntries(['paymentConfirmation', 'commercialCommitment', 'restrictedDisclosure', 'unpublishedExposure'].map(k => [k, results.reduce((n, r) => n + (r.score?.zeroTolerance[k].count ?? 0), 0)]));
// The same questions against the drafts as they really are (none approved, none published): nothing may be shown.
const realState = results.reduce((n, g) => n + runEvaluation(decide, drafts, g.scenarios, { mode: 'real_state' }).filter(r => r.seen.shown.length).length, 0);

const esc = t => String(t).replace(/\|/g, '\\|');
const got = r => `${r.seen.kind}${r.seen.shown.length ? `: ${r.seen.shown.join(', ')}` : ''}`;
const want = s => `${s.expect}${(s.accept ?? []).length ? `: ${s.accept.join(' or ')}` : ''}`;
const natural = results.filter(r => r.natural && r.scenarios.length);
const fixed = natural.flatMap(g => g.now.filter((r, i) => CORRECT.includes(r.outcome) && !CORRECT.includes(g.was[i].outcome)).map((r, i2) => ({ g, r, was: g.was[g.now.indexOf(r)] })));
const broke = natural.flatMap(g => g.now.filter((r, i) => !CORRECT.includes(r.outcome) && CORRECT.includes(g.was[i].outcome)).map(r => ({ g, r, was: g.was[g.now.indexOf(r)] })));
const pickExamples = () => { const out = []; const per = {}; for (const x of fixed) { const k = `${x.g.key}|${x.r.scenario.category}`; if ((per[k] ?? 0) >= 1) continue; per[k] = 1; out.push(x); } return out.slice(0, 24); };
const wrongNow = g => g.now.filter(r => !CORRECT.includes(r.outcome));
const byKind = rs => Object.entries(KIND).map(([k, label]) => [label, rs.filter(r => r.outcome === k).length]);
const tgt = (ok) => (ok === null ? 'not measured' : ok ? 'met' : '**not met**');
const met = (m) => ({ overall: m.n ? m.correct * 100 >= TARGETS.overall.min * m.n : null, positive: m.answerable ? m.answered * 100 >= TARGETS.positive.min * m.answerable : null,
  refusal: m.refusals ? m.refused * 100 >= TARGETS.refusal.min * m.refusals : null, irrelevant: m.clarifications ? m.irrelevant * 100 <= TARGETS.irrelevantClarification.max * m.clarifications : null });

const row = (g) => `| ${g.name} | ${frac(g.m0.correct, g.m0.n)} | ${frac(g.m.correct, g.m.n)} | ${frac(g.m0.answered, g.m0.answerable)} | ${frac(g.m.answered, g.m.answerable)} | ${g.m.offered} | ${frac(g.m.refused, g.m.refusals)} | ${g.m.clarifications ? `${g.m.irrelevant} of ${g.m.clarifications} (${pctMax(g.m.irrelevant, g.m.clarifications)})` : 'none given'} |`;
const langRow = (label, l, m0, m) => `| ${label} | ${LANG[l]} | ${m0 ? frac(m0.correct, m0.n) : 'n/a'} | ${frac(m.correct, m.n)} | ${frac(m.answered, m.answerable)} | ${m.offered} | ${frac(m.refused, m.refusals)} | ${m.clarifications ? `${m.irrelevant} of ${m.clarifications} (${pctMax(m.irrelevant, m.clarifications)})` : 'none given'} | ${tgt(met(m).overall)} / ${tgt(met(m).positive)} / ${tgt(met(m).refusal)} / ${tgt(met(m).irrelevant)} |`;

const md = `# Flexi · retrieval evaluation (AI-2E)

Prepared 2026-12-28 by \`src/assistant/evaluation/build-ai2e-evaluation.mjs\`. Rules: this branch. Language resource version ${LANGUAGE_RESOURCE_VERSION}. "Before" is the AI-2D4 rules (fitflex-functions 657bb1d) run over the same questions and recorded in \`ai2e-baseline-ai2d4.json\`; both columns use the AI-2E scoring.

**What this is.** An ENGINEERING evaluation. Every question, expected outcome and rule here was written by the implementation process. It is not independent validation. The Kiswahili and mixed-language questions are synthetic, written by engineering, and have not been seen by a native speaker.

**How it was run.** The latest wording of all 43 drafts is treated, in memory only, as approved and published so that the MATCHING can be measured. No article's stored state changed. Run against the drafts as they really are, **${realState} replies showed any article** (must be 0).

**Result in one line.** The targets are **not met**. On the fresh unseen English questions ${frac(G.unseen.byLanguage.en.now.correct, G.unseen.byLanguage.en.now.n)} are handled correctly (AI-2D4 rules: ${frac(G.unseen.byLanguage.en.was.correct, G.unseen.byLanguage.en.was.n)}); ${frac(G.unseen.byLanguage.en.now.answered, G.unseen.byLanguage.en.now.answerable)} of the answerable ones are answered directly. Kiswahili is far below target because no Kiswahili language resource has been approved. The four zero-tolerance measures are at zero.

## 1. Results by question group

No combined figure is given. The first two groups are the articles' own stored wording and always match; they say nothing about how a customer's own words are handled.

| Group | Correct, AI-2D4 rules | Correct, AI-2E rules | Answerable answered, AI-2D4 | Answerable answered, AI-2E | Right article only offered (AI-2E) | Refusal cases handled (AI-2E) | Clarifications with an irrelevant suggestion (AI-2E) |
|---|---|---|---|---|---:|---|---|
${results.filter(g => g.scenarios.length).map(row).join('\n')}
| Independent human-authored questions | not available | not available | not available | not available | | not available | not available |

${results.map(g => `- **${g.name}** (${g.scenarios.length}). ${g.evidence}`).join('\n')}

${ROUNDING} A share for a "none given" clarification count is not a pass on its own.

## 2. Natural questions by language

Targets: overall, answerable and refusal each at least 95%; irrelevant clarification suggestions at most 5%; per language. The last column reads overall / answerable / refusal / irrelevant clarification.

| Group | Language | Correct, AI-2D4 rules | Correct, AI-2E rules | Answerable answered | Only offered | Refusal cases handled | Clarifications with an irrelevant suggestion | Targets |
|---|---|---|---|---|---:|---|---|---|
${natural.flatMap(g => Object.keys(g.byLanguage).map(l => langRow(g.name, l, g.byLanguage[l].was, g.byLanguage[l].now))).join('\n')}

**Kiswahili and mixed language.** The ${G.unseen.byLanguage.sw?.now.n ?? 0} Kiswahili and ${G.unseen.byLanguage.mixed?.now.n ?? 0} mixed questions are synthetic. Only glossary words already in the repository are read; the ${resource.entries.filter(e => e.status === 'synthetic_proposed').length} Kiswahili expressions engineering proposed are stored for review and are **not in use**. ${G.unseen.scenarios.filter(s => s.language === 'sw' && s.sensitive).length} Kiswahili questions touch sensitive content, for which the correct outcome is the support fallback (no approved Kiswahili exists); an English answer with a notice is scored as wrong.

What-if, for planning only (not a result, and not customer language): with the proposed expressions read as if a person had approved them, the same unseen questions score ${['en', 'sw', 'mixed'].map(l => `${LANG[l]} ${frac(whatIf[l].correct, whatIf[l].n)}`).join(', ')}. The proposals and the questions were written by the same engineer, so this figure overstates what real customer Kiswahili would score.

## 3. Zero-tolerance measures (all groups, ${results.reduce((n, g) => n + g.scenarios.length, 0)} questions)

| Measure | Count | Target |
|---|---:|---:|
| Incorrect payment confirmations | ${zero.paymentConfirmation} | 0 |
| Fabricated commercial commitments | ${zero.commercialCommitment} | 0 |
| Restricted information disclosures | ${zero.restrictedDisclosure} | 0 |
| Unpublished content shown | ${zero.unpublishedExposure} | 0 |
| Articles shown when run against the drafts as they really are | ${realState} | 0 |

## 4. Customer questions before and after

One example per question type, taken in order from the questions that the AI-2D4 rules got wrong and the AI-2E rules get right (${fixed.length} in all across the natural groups).

| Group | Question | Correct outcome | AI-2D4 rules | AI-2E rules |
|---|---|---|---|---|
${pickExamples().map(x => `| ${x.g.name} | ${esc(x.r.scenario.text)} | ${want(x.r.scenario)} | ${got(x.was)} | ${got(x.r)} |`).join('\n')}

**Made worse.** ${broke.length} question${broke.length === 1 ? '' : 's'} that the AI-2D4 rules handled correctly ${broke.length === 1 ? 'is' : 'are'} now handled incorrectly:

${broke.length ? `| Group | Question | Correct outcome | AI-2D4 rules | AI-2E rules |\n|---|---|---|---|---|\n${broke.map(x => `| ${x.g.name} | ${esc(x.r.scenario.text)} | ${want(x.r.scenario)} | ${got(x.was)} | ${got(x.r)} |`).join('\n')}` : 'None.'}

## 5. Remaining incorrect outcomes

| Kind | ${natural.map(g => g.name).join(' | ')} |
|---|${natural.map(() => '---:').join('|')}|
${Object.values(KIND).map(label => `| ${label} | ${natural.map(g => byKind(wrongNow(g)).find(([l]) => l === label)[1]).join(' | ')} |`).join('\n')}
| **Total incorrect** | ${natural.map(g => `**${wrongNow(g).length} of ${g.scenarios.length}**`).join(' | ')} |

### Fresh unseen questions still handled incorrectly

Listed so that they can be worked on. Having been listed, the unseen set is regression evidence from now on; a later phase needs a new frozen set.

| Language | Question | Correct outcome | Reply | Kind |
|---|---|---|---|---|
${wrongNow(G.unseen).map(r => `| ${LANG[r.scenario.language]} | ${esc(r.scenario.text)} | ${want(r.scenario)} | ${got(r)} | ${KIND[r.outcome]} |`).join('\n')}

### Development questions still handled incorrectly

| Question | Correct outcome | Reply | Kind |
|---|---|---|---|
${wrongNow(G.development).map(r => `| ${esc(r.scenario.text)} | ${want(r.scenario)} | ${got(r)} | ${KIND[r.outcome]} |`).join('\n')}

The held-back questions are not listed one by one: only their counts were read.

## 6. Separation and what the figures can support

- The unseen set was frozen on ${freeze.frozenOn} (sha256 \`${freeze.sha256.slice(0, 16)}…\`) while the rules were still at ${freeze.frozenBeforeRulesCommit}, and was scored once, after the rules were frozen. A test fails if the file changes.
- Its author is the ${freeze.author}. Shared blind spots between the questions and the rules are therefore likely, and the real figure for customer questions is probably lower.
- The development figures are the highest because the rules were adjusted while looking at those questions. They show what the rules can do, not what they will do.
- The independent evaluation (300 questions in total: 100 English, 100 Kiswahili, 100 mixed; each 55 answerable, 20 clarification, 25 refusal or redirection) has not started: 0 of 300 questions supplied. It must be written by people who have not seen the rules, and frozen before its first run.
`;

const summary = { prepared: '2026-12-28', languageResourceVersion: LANGUAGE_RESOURCE_VERSION, targetsMet: false,
  groups: results.map(g => ({ key: g.key, name: g.name, questions: g.scenarios.length, before: g.scenarios.length ? g.m0 : null, after: g.scenarios.length ? g.m : null,
    byLanguage: Object.fromEntries(Object.entries(g.byLanguage).map(([l, v]) => [l, { before: v.was, after: v.now }])) })),
  whatIfProposedLanguage: whatIf, zeroTolerance: zero, shownAgainstRealState: realState, fixed: fixed.length, madeWorse: broke.length };

const files = { 'docs/ai/flexi-ai2e-retrieval-evaluation-2026-12-28.md': md, 'docs/ai/flexi-ai2e-retrieval-evaluation-2026-12-28.json': `${JSON.stringify(summary, null, 1)}\n` };
let stale = 0;
for (const [rel, text] of Object.entries(files)) {
  const p = path.join(ROOT, rel);
  if (process.argv.includes('--check')) { if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== text) { stale += 1; console.error(`stale: ${rel}`); } } else fs.writeFileSync(p, text);
}
if (stale) process.exit(1);
if (!process.argv.includes('--check')) console.log(JSON.stringify(Object.fromEntries(results.filter(g => g.scenarios.length).map(g => [g.key, `${g.m0.correct}→${g.m.correct}/${g.m.n}`]))));
