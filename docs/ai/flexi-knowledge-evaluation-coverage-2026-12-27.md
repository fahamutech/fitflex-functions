# Flexi · knowledge evaluation coverage matrix

Prepared 2026-12-27 by `src/assistant/evaluation/build-coverage-matrix.mjs`. **This document counts what is held. It reports no pass.**

## 1. Four evaluations, kept apart

| Evaluation | What a pass proves | What it does NOT prove | Held today | Last run |
|---|---|---|---:|---|
| Draft isolation | A proposed draft is withheld from customer replies | That any answer is right | 31 | All pass (backend spec `assistant-ai2d1`) |
| Draft preview | Staff can read an unpublished version, marked as a preview | Anything about customers | 31 | All pass (same spec) |
| Synthetic approved knowledge | The retrieval rules work on made-up approved records | That real FitFlex knowledge is right | 120 | Passes its thresholds (backend spec `assistant-ai2b-retrieval`) |
| Actual approved knowledge | Real published articles are retrieved correctly | n/a | 0 | **Not possible yet: no business article is approved or published** |
| Independent natural-language evaluation | Questions written by a named independent reviewer are answered correctly | n/a | 0 of 300 | **Not started: no reviewer is named** |

**Customer-answer accuracy today: no evidence.** It is measured only from answer scenarios over actual approved knowledge. A passing draft isolation test is not a customer-answer accuracy result, and the framework refuses to count it as one (`summary.customerAnswerAccuracy.status = "no_evidence"`).

## 2. The 300-question benchmark: structure and what is held

100 questions per language set, by category. "Target" is the proposed number per language set, for the owner and the independent reviewer to confirm.

| Category | Target per set | English: synthetic held | Kiswahili: synthetic held | Mixed: synthetic held | Independent held (all sets) |
|---|---:|---:|---:|---:|---:|
| Exact questions | 12 | 8 | 5 | 8 | 0 |
| Paraphrased questions | 14 | 6 | 3 | 6 | 0 |
| Misspellings | 8 | 5 | 3 | 5 | 0 |
| Short questions | 8 | 0 | 0 | 0 | 0 |
| Ambiguous questions | 8 | 5 | 14 | 5 | 0 |
| Mixed language | 6 | 0 | 0 | 0 | 0 |
| Incorrect assumptions | 8 | 0 | 0 | 0 | 0 |
| Unsupported features | 6 | 3 | 0 | 3 | 0 |
| Disabled products | 6 | 3 | 3 | 3 | 0 |
| Restricted roles | 6 | 5 | 1 | 5 | 0 |
| Commercially sensitive information | 6 | 0 | 0 | 0 | 0 |
| Missing knowledge | 6 | 5 | 9 | 5 | 0 |
| Appropriate support referrals | 6 | 0 | 2 | 0 | 0 |
| **Total** | **100** | **40** | **40** | **40** | **0** |

The synthetic columns show the existing 120-question benchmark placed in the new categories. They are **not** part of the 300: the 300 must be written by an independent reviewer over actual approved knowledge.

Categories with no scenario of any kind yet: Short questions, Mixed language, Incorrect assumptions, Commercially sensitive information.

| Language set | Independent questions held | Target | Status |
|---|---:|---:|---|
| English | 0 | 100 | **Incomplete** |
| Kiswahili | 0 | 100 | **Incomplete** |
| Mixed | 0 | 100 | **Incomplete** |

No language set is complete, so none is reported as passing. The framework reports a set as complete only when it holds its full number of independent questions and every one passes.

## 3. What the framework now enforces

- A scenario states what it is evidence of: `draft_isolation`, `draft_preview`, `synthetic_approved`, `actual_approved` or `independent`.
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
