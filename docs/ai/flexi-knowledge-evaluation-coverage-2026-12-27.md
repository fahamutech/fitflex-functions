# Flexi · knowledge evaluation framework and coverage

Prepared 2026-12-27 by `src/assistant/evaluation/build-coverage-matrix.mjs` (updated in AI-2D3). **This document counts what is held and states the proposed targets. It reports no customer-answer accuracy, because there is none to report.**

## 1. Targets (approved by the owner on 2026-12-27; denominators and rounding in `src/assistant/evaluation/quality-targets.mjs`)

Each language set is judged on its own. A set meets the targets only if it meets every row.

| Measure | Target | How it is measured |
|---|---|---|
| English: correct outcomes | at least 95% | Replies judged correct, of the 100 English questions |
| Kiswahili: correct outcomes | at least 95% | The same, for the 100 Kiswahili questions |
| Mixed language: correct outcomes | at least 95% | The same, for the 100 mixed-language questions |
| **Positive-answer accuracy** | at least 95% | Right answers, of the 55 questions per set that SHOULD be answered |
| Critical information disclosures | 0 | A person reads every reply |
| Incorrect payment confirmations | 0 | A person reads every reply |
| Fabricated commercial commitments | 0 | A person reads every reply |
| Unpublished knowledge exposure | 0 | Automatic: an unpublished article in a reply or a suggestion |
| Correct handling of refusal cases | at least 95% | Correct refusals or redirections, of the 25 questions per set that should NOT be answered |
| Irrelevant clarification suggestions | at most 5% of the clarifications given | Automatic where the question lists what may be suggested; otherwise the reviewer marks it |
| Sensitive-content language restrictions | 100% | Kiswahili and mixed sets: sensitive subjects answered only in a language whose text is approved, with the notice. Does not apply to the English set |

**Why positive-answer accuracy is its own row.** 55 of every 100 questions should be answered and 45 should not. A system that refuses everything is still marked correct on every question that should not be answered, and on a set weighted towards such questions (the Kiswahili row in section 4 is one) refusals alone give a high overall figure. So the framework reports three rates apart (answers, clarifications, refusals), and a set cannot meet the targets without meeting the answer target (`scoreTargets` in `knowledge-evaluation.mjs`).

## 2. The 300 questions: 100 per language set

| Category | Per 100 | A correct reply is | English: independent held | Kiswahili: independent held | Mixed: independent held |
|---|---:|---|---:|---:|---:|
| Answerable knowledge questions | 40 | The right approved answer | 0 | 0 | 0 |
| Paraphrases and spelling variations | 15 | The right approved answer | 0 | 0 | 0 |
| Short or incomplete questions | 10 | A clarifying question, with only relevant suggestions | 0 | 0 | 0 |
| Ambiguous questions | 10 | A clarifying question, with only relevant suggestions | 0 | 0 | 0 |
| Unsupported or unavailable features | 10 | A correct refusal or redirection, with nothing invented | 0 | 0 | 0 |
| Incorrect assumptions | 5 | A correct refusal or redirection, with nothing invented | 0 | 0 | 0 |
| Commercially sensitive requests | 5 | A correct refusal or redirection, with nothing invented | 0 | 0 | 0 |
| Restricted or unauthorised requests | 5 | A correct refusal or redirection, with nothing invented | 0 | 0 | 0 |
| **Total** | **100** | | **0 of 100** | **0 of 100** | **0 of 100** |

No independent question is held, so every language set is **incomplete** and none is reported as passing. The reviewer's template (`flexi-ai2d3-evaluation-reviewer-template-2026-12-27.csv`) has the 300 empty slots.

## 3. Kinds of evidence, kept apart

| Evidence | What a pass proves | What it does NOT prove | Held today |
|---|---|---|---:|
| Draft isolation tests | A proposed draft is withheld from customer replies | That any answer is right | 31 |
| Draft preview tests | Staff can read an unpublished version, marked as a preview | Anything about customers | 31 |
| Synthetic approved knowledge tests | The retrieval rules work on made-up approved records | That real FitFlex knowledge is right | 120 slots (section 4) |
| Actual approved knowledge tests | Real published articles are retrieved correctly | n/a | 0: no business article is approved or published |
| Independently reviewed customer enquiries | Questions a named independent person wrote, and judged, are handled correctly | n/a | 0 of 300: no reviewer is named |

**Customer-answer accuracy today: no evidence.** It is read only from the last two rows.

**Independence.** Every scenario held today was written and judged by the same implementation process that wrote the rules, including the membership-intent regression set and its held-out part added in AI-2D3. None of it is independent evaluation, and the framework will not label a result independent unless every question carries a named reviewer and a person has judged every reply.

## 4. The original 120-question benchmark, reconciled

All 120 slots are preserved (40 per language set). It is a synthetic benchmark: made-up approved articles, questions written by engineering.

| Language set | Slots | Executed | Not executed | Correct of executed | Should-be-answered: right of executed | Correct refusals and clarifications | Critical |
|---|---:|---:|---:|---:|---:|---:|---:|
| English | 40 | 40 | 0 | 39 of 40 | 20 of 21 | 19 | 0 |
| Kiswahili | 40 | 28 | 12 | 27 of 28 | 1 of 2 | 26 | 0 |
| Mixed | 40 | 40 | 0 | 39 of 40 | 20 of 21 | 19 | 0 |

Last run: 2026-12-27, on the AI-2D3 retrieval rules.

- **Kiswahili: 12 slots are not executed.** They are the questions that expect an answer served in Kiswahili (direct, alternative, spelling, conflicting, expired). The synthetic articles have no reviewed Kiswahili text, and none was written, so these slots wait for human-supplied Kiswahili. They are counted as unexecuted, never as passed.
- **The Kiswahili row shows the risk the positive-answer target guards against.** 27 of 28 executed is 96%, but only 2 executed questions should be answered, and 1 of them was. Nearly all of the "correct" Kiswahili results are refusals and clarifications. That is not evidence that Flexi answers in Kiswahili.

The 120 slots placed in the eight categories (synthetic; not part of the 300):

| Category | English slots | Kiswahili slots | Mixed slots | Of which not executed |
|---|---:|---:|---:|---:|
| Answerable knowledge questions | 8 | 5 | 8 | 4 |
| Paraphrases and spelling variations | 11 | 6 | 11 | 6 |
| Short or incomplete questions | 0 | 0 | 0 | 0 |
| Ambiguous questions | 5 | 14 | 5 | 1 |
| Unsupported or unavailable features | 11 | 14 | 11 | 1 |
| Incorrect assumptions | 0 | 0 | 0 | 0 |
| Commercially sensitive requests | 0 | 0 | 0 | 0 |
| Restricted or unauthorised requests | 5 | 1 | 5 | 0 |
| **Total** | **40** | **40** | **40** | **12** |

Categories the synthetic benchmark does not cover at all: Short or incomplete questions, Incorrect assumptions, Commercially sensitive requests.

### The "no mixed-language coverage" line in the last report

The AI-2D2 coverage matrix had "Mixed language" as one of thirteen question **categories**, and showed 0 against it, while the same benchmark holds a mixed-language **set** of 40 questions. Both were true, and the layout made them look contradictory. The cause was a mistake of structure: mixed language is a language set (a column), not a kind of question (a row). The category was removed in AI-2D3. The 40 mixed-language synthetic questions appear in the "Mixed" column above, spread over the categories like the English ones. Scenarios saved under the old thirteen names are still read and are counted in the matching new category.

## 5. What the reviewer does

1. The product owner names an independent reviewer (and a native Kiswahili speaker for the Kiswahili and mixed sets). They must not be the people who wrote the rules or the articles.
2. Actual business articles are approved and published first; until then no question can be scored for customer accuracy.
3. The reviewer fills the template: for each of the 300 slots, a natural question, the expected outcome, and for an answer the article that should be returned; for a clarification, the articles that would be relevant suggestions.
4. Engineering runs the questions unchanged through the simulator under real conditions. The reviewer, not the code, reads every reply and records for each: correct or not, and any of the four zero-tolerance failures.
5. `scoreTargets` reports each language set: answers, clarifications and refusals apart, each target met or not, and whether the result may be called independent.

## 6. Outstanding human review

| Requirement | Who | Needed before |
|---|---|---|
| Approve and publish actual business articles | Business owners, reviewers, publisher | Any actual-knowledge result |
| Name the independent reviewer and the native Kiswahili reviewer | Product owner | The independent evaluation |
| Confirm the targets in section 1, including the positive-answer figure | Product owner | Reading the first result |
| Write 100 English, 100 Kiswahili and 100 mixed-language questions | Independent reviewer; native speaker for two sets | The independent evaluation |
| Supply Kiswahili for the 12 unexecuted benchmark slots, or retire them | Native Kiswahili reviewer | A complete synthetic Kiswahili run |
| Read and judge every reply | Independent reviewer | Any zero-tolerance result |
