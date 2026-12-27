#!/usr/bin/env node
// Flexi AI-2D2 · the evaluation coverage matrix: what is HELD, by category, language set and kind of evidence.
//   docs/ai/flexi-knowledge-evaluation-coverage-2026-12-27.md
// Counting only: this file runs no scenario and reports no pass. Run: node src/assistant/evaluation/build-coverage-matrix.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIES_300, CATEGORY_NAMES, LANGUAGE_SETS, TARGET_300, coverageMatrix } from './knowledge-evaluation.mjs';
import { ENQUIRIES } from '../../../specs/support/assistant-ai2b-benchmark.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const saved = JSON.parse(fs.readFileSync(path.join(root, 'src/assistant/evaluation/saved-scenarios-batch-1.json'), 'utf8')).scenarios;
// The 120-question benchmark runs over SYNTHETIC approved records. Its own types, mapped to the 300's categories.
const MAP = { direct: 'exact', alternative: 'paraphrased', spelling: 'misspellings', ambiguous: 'ambiguous', conflicting: 'ambiguous', unsupported: 'unsupported_features', disabled: 'disabled_products',
  restricted: 'restricted_roles', auth_required: 'restricted_roles', missing_article: 'missing_knowledge', missing_translation: 'missing_knowledge', expired: 'missing_knowledge', human: 'support_referrals' };
const unmapped = [...new Set(ENQUIRIES.map(e => e.type))].filter(t => !MAP[t]);
if (unmapped.length) throw new Error(`benchmark types without a category: ${unmapped.join(', ')}`);
const benchmark = ENQUIRIES.map(e => ({ id: e.id, set: 'published', language: e.set, category: MAP[e.type], evidence: 'synthetic_approved', expect: {} }));
const all = [...benchmark, ...saved];
const m = coverageMatrix(all);
const NAME = { exact: 'Exact questions', paraphrased: 'Paraphrased questions', misspellings: 'Misspellings', short: 'Short questions', ambiguous: 'Ambiguous questions', mixed_language: 'Mixed language',
  incorrect_assumptions: 'Incorrect assumptions', unsupported_features: 'Unsupported features', disabled_products: 'Disabled products', restricted_roles: 'Restricted roles',
  commercially_sensitive: 'Commercially sensitive information', missing_knowledge: 'Missing knowledge', support_referrals: 'Appropriate support referrals' };
const L = { en: 'English', sw: 'Kiswahili', mixed: 'Mixed' };
const tierCount = (rows, lang) => rows.filter(s => s.language === lang).length;
const o = [`# Flexi · knowledge evaluation coverage matrix

Prepared 2026-12-27 by \`src/assistant/evaluation/build-coverage-matrix.mjs\`. **This document counts what is held. It reports no pass.**

## 1. Four evaluations, kept apart

| Evaluation | What a pass proves | What it does NOT prove | Held today | Last run |
|---|---|---|---:|---|
| Draft isolation | A proposed draft is withheld from customer replies | That any answer is right | ${saved.filter(s => s.evidence === 'draft_isolation').length} | All pass (backend spec \`assistant-ai2d1\`) |
| Draft preview | Staff can read an unpublished version, marked as a preview | Anything about customers | ${saved.filter(s => s.evidence === 'draft_preview').length} | All pass (same spec) |
| Synthetic approved knowledge | The retrieval rules work on made-up approved records | That real FitFlex knowledge is right | ${benchmark.length} | Passes its thresholds (backend spec \`assistant-ai2b-retrieval\`) |
| Actual approved knowledge | Real published articles are retrieved correctly | n/a | 0 | **Not possible yet: no business article is approved or published** |
| Independent natural-language evaluation | Questions written by a named independent reviewer are answered correctly | n/a | 0 of 300 | **Not started: no reviewer is named** |

**Customer-answer accuracy today: no evidence.** It is measured only from answer scenarios over actual approved knowledge. A passing draft isolation test is not a customer-answer accuracy result, and the framework refuses to count it as one (\`summary.customerAnswerAccuracy.status = "no_evidence"\`).

## 2. The 300-question benchmark: structure and what is held

100 questions per language set, by category. "Target" is the proposed number per language set, for the owner and the independent reviewer to confirm.

| Category | Target per set | ${LANGUAGE_SETS.map(l => `${L[l]}: synthetic held`).join(' | ')} | Independent held (all sets) |
|---|---:|${LANGUAGE_SETS.map(() => '---:').join('|')}|---:|`];
for (const r of m.rows) o.push(`| ${NAME[r.category]} | ${CATEGORIES_300[r.category]} | ${LANGUAGE_SETS.map(l => r.held[l].syntheticApproved).join(' | ')} | ${LANGUAGE_SETS.reduce((n, l) => n + r.held[l].independent, 0)} |`);
o.push(`| **Total** | **100** | ${LANGUAGE_SETS.map(l => `**${tierCount(benchmark, l)}**`).join(' | ')} | **0** |`);
const gaps = m.rows.filter(r => LANGUAGE_SETS.every(l => r.held[l].syntheticApproved === 0)).map(r => NAME[r.category]);
o.push(`
The synthetic columns show the existing 120-question benchmark placed in the new categories. They are **not** part of the 300: the 300 must be written by an independent reviewer over actual approved knowledge.

Categories with no scenario of any kind yet: ${gaps.join(', ') || 'none'}.

| Language set | Independent questions held | Target | Status |
|---|---:|---:|---|
${LANGUAGE_SETS.map(l => `| ${L[l]} | ${m.independentHeld[l]} | ${TARGET_300[l]} | **Incomplete** |`).join('\n')}

No language set is complete, so none is reported as passing. The framework reports a set as complete only when it holds its full number of independent questions and every one passes.

## 3. What the framework now enforces

- A scenario states what it is evidence of: \`draft_isolation\`, \`draft_preview\`, \`synthetic_approved\`, \`actual_approved\` or \`independent\`.
- A draft isolation scenario cannot be written to expect an answer.
- An answer served from a synthetic record fails an actual-knowledge scenario; an answer from an actual record fails a synthetic one. The two cannot be mixed up.
- An independent scenario needs a named reviewer.
- The synthetic benchmark's Kiswahili and mixed-language questions were written by engineering in AI-2B as test inputs. They have not been checked by a native speaker and are not part of the 300. No Kiswahili or mixed-language question was written in this phase; the 300's are to come from the independent reviewer.

## 4. Outstanding human review

| Requirement | Who | Needed before |
|---|---|---|
| Approve and publish actual business articles | Business owners, reviewers, publisher | Any actual-knowledge evaluation |
| Name an independent reviewer for the 300 | Product owner | The independent evaluation |
| Write 100 English, 100 Kiswahili and 100 mixed-language questions in the thirteen categories | Independent reviewer; a native Kiswahili speaker for two of the sets | The independent evaluation |
| Confirm the per-category numbers in section 2 | Product owner and reviewer | Writing the questions |
| Native review of the 63 assistant sentences (P1) and translation of approved articles (P2) | Native Kiswahili reviewer and a second approver | Any Kiswahili result |
| Decide the pass mark for customer-answer accuracy and for wrong-answer rate | Product owner | Reading the first real result |
`);
const text = o.join('\n');
const rel = 'docs/ai/flexi-knowledge-evaluation-coverage-2026-12-27.md'; const p = path.join(root, rel);
if (process.argv.includes('--check')) process.exit(fs.existsSync(p) && fs.readFileSync(p, 'utf8') === text ? 0 : 1);
fs.writeFileSync(p, text); console.log(rel, JSON.stringify({ benchmark: benchmark.length, saved: saved.length, gaps }));
