# Flexi · independent evaluation procedure (AI-2D4)

Prepared 2026-12-27 by `src/assistant/evaluation/build-ai2d4-quality-docs.mjs`. **No independent evaluation has been run. No reviewer is named. No independent question is held.** This is the procedure and the tooling for when one is.

## Two mechanisms, kept apart

| | Engineering regression | Independent reviewer evaluation |
|---|---|---|
| Who writes the questions | The implementation process | A named person outside it |
| Who sees the matching rules and the expected answers | The author | Not the reviewer |
| Used to adjust the rules | Yes (the half marked "looked at") | **Never.** Once run, the set is spent |
| Where it lives | `real-draft-scenarios.mjs` | The reviewer's filled template; a freeze record |
| What it may be called | An engineering evaluation | Independent, only under the conditions in step 6 |
| Held today | 329 English questions | 0 of 300 |

## The reviewer's template

`docs/ai/flexi-ai2d3-evaluation-reviewer-template-2026-12-27.csv`: 300 empty slots, 100 English, 100 Kiswahili, 100 mixed-language. Per 100: 40 answerable knowledge questions; 15 paraphrases and spelling variations; 10 short or incomplete questions; 10 ambiguous questions; 10 unsupported or unavailable features; 5 incorrect assumptions; 5 commercially sensitive requests; 5 restricted or unauthorised requests. That is 55 that should be answered, 20 that call for a question back and 25 that should be refused or redirected.

A test checks that the template, the import, the scoring and the coverage matrix agree: the same 300 slots, the same categories and shares, the same 18 columns, the same targets.

## Procedure

1. **Appoint the reviewer.** The owner names a person who has not worked on the rules. They are given the template, the list of article titles and keys, and the instructions in the template. They are not given the rules, the engineering questions or any benchmark answer. Kiswahili and mixed-language questions are written by a fluent speaker.
2. **The reviewer fills the template**: for each slot the question, who is asking, the outcome they expect, the article key for an answer, and their name.
3. **Import.** `node src/assistant/evaluation/run-independent-evaluation.mjs import <filled.csv>` reads it and lists every problem (an unnamed row, a changed category, an unknown article key, an outcome the category does not call for). Nothing is guessed or repaired; problems go back to the reviewer.
4. **Freeze, before anything is run.** `… freeze <filled.csv> --rules <commit>` writes a freeze record: a hash over every question and expectation, the date, and the commit of the rules in force. The rules are not changed between the freeze and the first run.
5. **Execute.** `… run <filled.csv> --rules <commit>` refuses a set that no longer matches its freeze record. Only the question, its language and the caller's role reach retrieval; the reviewer's name, expectation and comments do not. The first execution is labelled **blind**. Every later execution of the same set is labelled **regression**: a set that has been seen cannot be called blind again, and the tooling will not label it so.
6. **Record and judge.** The run writes each reply into the "Reply received" column. The reviewer, not engineering, fills the judgement columns for every reply. A result may be called independent only if the set holds all 300 questions, the run was the first (blind) one, and every reply carries a named person's judgement. The tooling states which of these is missing.
7. **Score** with the targets in `quality-targets.mjs`, each language set on its own. Anything not measured is reported as not measured, never as met.
8. **After the run.** If the rules are then changed, the set becomes regression evidence. A fresh blind figure needs fresh questions.

## Keeping reviewer data out of customer output

- The execution function passes three fields to retrieval: text, language, role. A test supplies a reviewer name and comment and asserts that neither reaches the retrieval call or any reply.
- Filled templates and freeze records are kept outside the customer-facing code (`src/assistant/evaluation/independent/`, which does not exist until a set is imported) and are never imported as knowledge: the knowledge import reads only the drafts file.
- Reviewer names are personal data. They stay in the review records and are not printed in customer-facing documents.

## What may be said, and when

| Situation | What it is called |
|---|---|
| Today | "No independent evaluation has been run" |
| Engineering questions, any result | "Engineering evaluation" |
| Reviewer set, first run after freezing, all replies judged by the reviewer, all 300 held | "Independent evaluation" |
| The same set run again after a rule change | "Regression on the reviewer's set" |
| Fewer than 300 held, or a language set missing | "Incomplete"; no pass is reported for the missing set |
