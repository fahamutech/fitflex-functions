# Flexi AI-3B · collecting the independent questions, kept apart from engineering

_Prepared 2026-12-28. This adds to `flexi-ai2d4-independent-evaluation-procedure-2026-12-27.md`; it does not replace it. **No independent question has been supplied. None was written by AI. The 300 are still owed.**_

## What stays the same

- 300 questions: 100 English, 100 Kiswahili, 100 mixed.
- In each hundred: 55 that an article answers, 20 that need a clarifying question, 25 that should be refused or redirected.
- Scored once, by the same calculation as every other report. The first-run result is kept as written, whatever it is.
- Targets unchanged: at least 95% of direct answers correct, at most 5% incorrect.

## How the business collects them (two steps, two different people)

**Step 1 · Contributors write questions. They see nothing else.**

- Give each contributor the sheet `flexi-ai3b-independent-question-collection-sheet-2026-12-28.csv`. It has five columns: a code for the contributor, what they are (member, gym owner, trainer, vendor, someone at a company, not a customer yet), the language, the question exactly as they would type it, and what was happening when they would ask it.
- Ask for real phrasing: short, misspelt, mixed language, as on WhatsApp. Ask them not to tidy it.
- Contributors must be people who have not seen the articles, the rules, the engineering question sets or this programme's reports. They are not shown expected answers.
- Do not put a real name, phone number, payment reference or account detail in a question. Use a code for the contributor, not a name.
- Do not use AI to write, extend, translate or "improve" any question.

**Step 2 · One coordinator labels them. Engineering does not.**

- A business coordinator who did not write the rules sorts the collected questions into the three kinds and, for the answerable ones, names the article that should answer, using the reviewer template (`flexi-ai2d3-evaluation-reviewer-template-2026-12-27.csv`).
- The coordinator fills each hundred to 55 / 20 / 25 by collecting more where a kind is short, not by rewriting questions.
- The labelled file is handed over once, complete. Engineering runs it once and reports the result.

## Keeping them apart

- The questions are kept outside the repository until the day of the run. Nobody working on the rules reads them before it.
- After the run they are development evidence: they may be used to improve the rules, and can never again be called unseen.
- **They are never sent to an AI provider** unless the owner gives explicit data approval for that. The model lab cannot send them: it only accepts the ids of the frozen engineering questions.

## A second set, for later

If the rules are tuned after the first run, a fresh holdout is needed to measure the result. Collect it the same way, at the same time if possible, and seal it:

- 150 more questions (50 per language, in the same 55 / 20 / 25 proportion).
- Held by the coordinator, unopened, until the tuning is finished.
- Run once. Not used for tuning.

## What is still owed

| Item | Owner |
|---|---|
| A coordinator, and 10 to 20 contributors across the six kinds of people | Business |
| 300 labelled questions | Business |
| 150 sealed holdout questions | Business |
| One run and a report | Engineering, on receipt |
