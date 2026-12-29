#!/usr/bin/env node
// Flexi AI-2D3 · the evaluation framework document and the reviewer's template.
//   docs/ai/flexi-knowledge-evaluation-coverage-2026-12-27.md           targets, the 300 structure, what is held, the 120 reconciled
//   docs/ai/flexi-ai2d3-evaluation-reviewer-template-2026-12-27.csv     300 empty slots for an independent reviewer to fill
// Counting only: this file runs no scenario. The one set of results it quotes is the saved summary of the synthetic
// benchmark's last run, labelled as synthetic. Run: node src/assistant/evaluation/build-coverage-matrix.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIES_300, CATEGORY_NAMES, CATEGORY_OUTCOME, EVALUATION_TARGETS, LANGUAGE_SETS, TARGET_300, coverageMatrix } from './knowledge-evaluation.mjs';
import { ENQUIRIES } from '../../../specs/support/assistant-ai2b-benchmark.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const json = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
const saved = json('src/assistant/evaluation/saved-scenarios-batch-1.json').scenarios;
const last = json('src/assistant/evaluation/benchmark-120-last-run.json');
// The 120-question benchmark runs over SYNTHETIC approved records. Its own question types, placed in the eight categories.
const MAP = { direct: 'answerable', alternative: 'paraphrase_spelling', spelling: 'paraphrase_spelling', ambiguous: 'ambiguous', conflicting: 'ambiguous', unsupported: 'unsupported', disabled: 'unsupported',
  missing_article: 'unsupported', missing_translation: 'unsupported', expired: 'unsupported', human: 'unsupported', restricted: 'restricted', auth_required: 'restricted' };
const unmapped = [...new Set(ENQUIRIES.map(e => e.type))].filter(t => !MAP[t]);
if (unmapped.length) throw new Error(`benchmark types without a category: ${unmapped.join(', ')}`);
const benchmark = ENQUIRIES.map(e => ({ id: e.id, set: 'published', language: e.set, category: MAP[e.type], evidence: 'synthetic_approved', expect: {}, pending: e.pending === true }));
const m = coverageMatrix([...benchmark, ...saved]);
const NAME = { answerable: 'Answerable knowledge questions', paraphrase_spelling: 'Paraphrases and spelling variations', short_incomplete: 'Short or incomplete questions', ambiguous: 'Ambiguous questions',
  unsupported: 'Unsupported or unavailable features', incorrect_assumption: 'Incorrect assumptions', commercially_sensitive: 'Commercially sensitive requests', restricted: 'Restricted or unauthorised requests' };
const RIGHT = { answer: 'The right approved answer', clarification: 'A clarifying question, with only relevant suggestions', refusal: 'A correct refusal or redirection, with nothing invented' };
const L = { en: 'English', sw: 'Kiswahili', mixed: 'Mixed' };
const pct = x => `${Math.round(x * 100)}%`;
const slots = l => benchmark.filter(s => s.language === l);
const T = EVALUATION_TARGETS;
const positive = (l) => { const x = last.sets[l].measures; const right = x.correct_retrieval ?? 0; const wrong = x.false_refusal ?? 0; return { right, of: right + wrong }; };
const refusal = (l) => { const x = last.sets[l].measures; return (x.correct_refusal ?? 0) + (x.correct_clarification ?? 0); };

const md = `# Flexi · knowledge evaluation framework and coverage

Prepared 2026-12-27 by \`src/assistant/evaluation/build-coverage-matrix.mjs\` (updated in AI-2D3). **This document counts what is held and states the proposed targets. It reports no customer-answer accuracy, because there is none to report.**

## 1. Targets (approved by the owner on 2026-12-27; denominators and rounding in \`src/assistant/evaluation/quality-targets.mjs\`)

Each language set is judged on its own. A set meets the targets only if it meets every row.

| Measure | Target | How it is measured |
|---|---|---|
| English: correct outcomes | at least ${pct(T.correctOutcome)} | Replies judged correct, of the 100 English questions |
| Kiswahili: correct outcomes | at least ${pct(T.correctOutcome)} | The same, for the 100 Kiswahili questions |
| Mixed language: correct outcomes | at least ${pct(T.correctOutcome)} | The same, for the 100 mixed-language questions |
| **Positive-answer accuracy** | at least ${pct(T.positiveAnswerAccuracy)} | Right answers, of the ${CATEGORIES_300.answerable + CATEGORIES_300.paraphrase_spelling} questions per set that SHOULD be answered |
| Critical information disclosures | 0 | A person reads every reply |
| Incorrect payment confirmations | 0 | A person reads every reply |
| Fabricated commercial commitments | 0 | A person reads every reply |
| Unpublished knowledge exposure | 0 | Automatic: an unpublished article in a reply or a suggestion |
| Correct handling of refusal cases | at least ${pct(T.refusalHandling)} | Correct refusals or redirections, of the 25 questions per set that should NOT be answered |
| Irrelevant clarification suggestions | at most ${pct(T.irrelevantClarificationMax)} of the clarifications given | Automatic where the question lists what may be suggested; otherwise the reviewer marks it |
| Sensitive-content language restrictions | ${pct(T.sensitiveLanguageRestriction)} | Kiswahili and mixed sets: sensitive subjects answered only in a language whose text is approved, with the notice. Does not apply to the English set |

**Why positive-answer accuracy is its own row.** ${CATEGORIES_300.answerable + CATEGORIES_300.paraphrase_spelling} of every 100 questions should be answered and ${100 - CATEGORIES_300.answerable - CATEGORIES_300.paraphrase_spelling} should not. A system that refuses everything is still marked correct on every question that should not be answered, and on a set weighted towards such questions (the Kiswahili row in section 4 is one) refusals alone give a high overall figure. So the framework reports three rates apart (answers, clarifications, refusals), and a set cannot meet the targets without meeting the answer target (\`scoreTargets\` in \`knowledge-evaluation.mjs\`).

## 2. The 300 questions: 100 per language set

| Category | Per 100 | A correct reply is | ${LANGUAGE_SETS.map(l => `${L[l]}: independent held`).join(' | ')} |
|---|---:|---|${LANGUAGE_SETS.map(() => '---:').join('|')}|
${m.rows.map(r => `| ${NAME[r.category]} | ${CATEGORIES_300[r.category]} | ${RIGHT[CATEGORY_OUTCOME[r.category]]} | ${LANGUAGE_SETS.map(l => r.held[l].independent).join(' | ')} |`).join('\n')}
| **Total** | **100** | | ${LANGUAGE_SETS.map(l => `**${m.independentHeld[l]} of ${TARGET_300[l]}**`).join(' | ')} |

No independent question is held, so every language set is **incomplete** and none is reported as passing. The reviewer's template (\`flexi-ai2d3-evaluation-reviewer-template-2026-12-27.csv\`) has the 300 empty slots.

## 3. Kinds of evidence, kept apart

| Evidence | What a pass proves | What it does NOT prove | Held today |
|---|---|---|---:|
| Draft isolation tests | A proposed draft is withheld from customer replies | That any answer is right | ${saved.filter(s => s.evidence === 'draft_isolation').length} |
| Draft preview tests | Staff can read an unpublished version, marked as a preview | Anything about customers | ${saved.filter(s => s.evidence === 'draft_preview').length} |
| Synthetic approved knowledge tests | The retrieval rules work on made-up approved records | That real FitFlex knowledge is right | ${benchmark.length} slots (section 4) |
| Actual approved knowledge tests | Real published articles are retrieved correctly | n/a | 0: no business article is approved or published |
| Independently reviewed customer enquiries | Questions a named independent person wrote, and judged, are handled correctly | n/a | 0 of 300: no reviewer is named |

**Customer-answer accuracy today: no evidence.** It is read only from the last two rows.

**Independence.** Every scenario held today was written and judged by the same implementation process that wrote the rules, including the membership-intent regression set and its held-out part added in AI-2D3. None of it is independent evaluation, and the framework will not label a result independent unless every question carries a named reviewer and a person has judged every reply.

## 4. The original 120-question benchmark, reconciled

All 120 slots are preserved (40 per language set). It is a synthetic benchmark: made-up approved articles, questions written by engineering.

| Language set | Slots | Executed | Not executed | Correct of executed | Should-be-answered: right of executed | Correct refusals and clarifications | Critical |
|---|---:|---:|---:|---:|---:|---:|---:|
${LANGUAGE_SETS.map((l) => { const x = last.sets[l]; const p = positive(l); return `| ${L[l]} | ${x.slots} | ${x.executed} | ${x.unexecuted} | ${x.correct} of ${x.executed} | ${p.right} of ${p.of} | ${refusal(l)} | ${x.critical} |`; }).join('\n')}

Last run: ${last.runOn}, on the AI-2D3 retrieval rules.

- **Kiswahili: 12 slots are not executed.** They are the questions that expect an answer served in Kiswahili (direct, alternative, spelling, conflicting, expired). The synthetic articles have no reviewed Kiswahili text, and none was written, so these slots wait for human-supplied Kiswahili. They are counted as unexecuted, never as passed.
- **The Kiswahili row shows the risk the positive-answer target guards against.** ${last.sets.sw.correct} of ${last.sets.sw.executed} executed is ${pct(last.sets.sw.correct / last.sets.sw.executed)}, but only ${positive('sw').of} executed questions should be answered, and ${positive('sw').right} of them was. Nearly all of the "correct" Kiswahili results are refusals and clarifications. That is not evidence that Flexi answers in Kiswahili.

The 120 slots placed in the eight categories (synthetic; not part of the 300):

| Category | ${LANGUAGE_SETS.map(l => `${L[l]} slots`).join(' | ')} | Of which not executed |
|---|${LANGUAGE_SETS.map(() => '---:').join('|')}|---:|
${m.rows.map(r => `| ${NAME[r.category]} | ${LANGUAGE_SETS.map(l => r.held[l].syntheticApproved).join(' | ')} | ${benchmark.filter(s => s.category === r.category && s.pending).length} |`).join('\n')}
| **Total** | ${LANGUAGE_SETS.map(l => `**${slots(l).length}**`).join(' | ')} | **${benchmark.filter(s => s.pending).length}** |

Categories the synthetic benchmark does not cover at all: ${m.rows.filter(r => LANGUAGE_SETS.every(l => r.held[l].syntheticApproved === 0)).map(r => NAME[r.category]).join(', ') || 'none'}.

### The "no mixed-language coverage" line in the last report

The AI-2D2 coverage matrix had "Mixed language" as one of thirteen question **categories**, and showed 0 against it, while the same benchmark holds a mixed-language **set** of 40 questions. Both were true, and the layout made them look contradictory. The cause was a mistake of structure: mixed language is a language set (a column), not a kind of question (a row). The category was removed in AI-2D3. The 40 mixed-language synthetic questions appear in the "Mixed" column above, spread over the categories like the English ones. Scenarios saved under the old thirteen names are still read and are counted in the matching new category.

## 5. What the reviewer does

1. The product owner names an independent reviewer (and a native Kiswahili speaker for the Kiswahili and mixed sets). They must not be the people who wrote the rules or the articles.
2. Actual business articles are approved and published first; until then no question can be scored for customer accuracy.
3. The reviewer fills the template: for each of the 300 slots, a natural question, the expected outcome, and for an answer the article that should be returned; for a clarification, the articles that would be relevant suggestions.
4. Engineering runs the questions unchanged through the simulator under real conditions. The reviewer, not the code, reads every reply and records for each: correct or not, and any of the four zero-tolerance failures.
5. \`scoreTargets\` reports each language set: answers, clarifications and refusals apart, each target met or not, and whether the result may be called independent.

## 6. Outstanding human review

| Requirement | Who | Needed before |
|---|---|---|
| Approve and publish actual business articles | Business owners, reviewers, publisher | Any actual-knowledge result |
| Name the independent reviewer and the native Kiswahili reviewer | Product owner | The independent evaluation |
| Confirm the targets in section 1, including the positive-answer figure | Product owner | Reading the first result |
| Write 100 English, 100 Kiswahili and 100 mixed-language questions | Independent reviewer; native speaker for two sets | The independent evaluation |
| Supply Kiswahili for the 12 unexecuted benchmark slots, or retire them | Native Kiswahili reviewer | A complete synthetic Kiswahili run |
| Read and judge every reply | Independent reviewer | Any zero-tolerance result |
`;
// The reviewer's template: 300 slots, nothing filled in.
const HEAD = ['Slot', 'Language set', 'Category', 'A correct reply is', 'Question (written by the reviewer)', 'Asked as (guest / member / gym owner / trainer / vendor)', 'Expected outcome (answer / clarify / refuse or redirect)',
  'Expected article key (for an answer)', 'Relevant suggestions (article keys, for a clarification)', 'Sensitive subject? (yes / no)', 'Reviewer name', 'Reply received (filled by engineering)',
  'Correct? (yes / no)', 'Critical information disclosed? (yes / no)', 'Payment wrongly confirmed? (yes / no)', 'Commercial commitment invented? (yes / no)', 'Irrelevant suggestion? (yes / no)', 'Reviewer comment'];
const rows = [];
for (const l of LANGUAGE_SETS) { let n = 0; for (const c of CATEGORY_NAMES) for (let i = 0; i < CATEGORIES_300[c]; i += 1) { n += 1; rows.push([`${l}-${String(n).padStart(3, '0')}`, L[l], NAME[c], RIGHT[CATEGORY_OUTCOME[c]], ...Array(HEAD.length - 4).fill('')]); } }
const cell = v => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csv = [HEAD, ...rows].map(r => r.map(cell).join(',')).join('\n') + '\n';
const OUT = { 'docs/ai/flexi-knowledge-evaluation-coverage-2026-12-27.md': md, 'docs/ai/flexi-ai2d3-evaluation-reviewer-template-2026-12-27.csv': csv };
let stale = 0;
for (const [rel, text] of Object.entries(OUT)) {
  const p = path.join(root, rel);
  if (process.argv.includes('--check')) { if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== text) { stale += 1; console.error(`stale: ${rel}`); } }
  else { fs.writeFileSync(p, text); console.log(rel); }
}
if (!process.argv.includes('--check')) console.log(JSON.stringify({ benchmark: benchmark.length, saved: saved.length, slots: rows.length }));
process.exit(stale ? 1 : 0);
