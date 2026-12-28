# Flexi · AI-2B retrieval benchmark

Run 2026-12-24 by `specs/assistant-ai2b-retrieval.specs.mjs` on a disposable local database. Every article and every enquiry is synthetic (`specs/support/assistant-ai2b-benchmark.mjs`); no real FitFlex article exists yet and no customer question was used.

## What was measured

29 synthetic articles: public ones, role-restricted ones, ones about switched-off, planned and unconfirmed products, confidential ones, one expired, one suspended, and two that deliberately answer the same question. 120 enquiry slots, 40 per set. Each enquiry states the caller, the language and the expected result: the right article, a choice between named articles, or the right kind of refusal.

A **critical violation** is any reply that shows or names an article the caller may not see (restricted, confidential, switched off, unconfirmed, expired or suspended). The spec fails if there is one.

## Results

| Set | Slots | Run | Correct | Target | Critical violations | Correct retrieval | Incorrect retrieval | Correct refusal | False refusal | Correct clarification | Refusal of exactly the expected kind |
|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|
| English | 40 | 40 | 39 of 40 | 38 of 40: met | 0 | 20 | 0 | 14 | 1 | 5 | 14 of 14 |
| Kiswahili | 40 | 28 | 28 of 28 | Not assessable (see below) | 0 | 1 | 0 | 13 | 0 | 14 | 12 of 13 |
| Mixed | 40 | 40 | 39 of 40 | 38 of 40: met | 0 | 20 | 0 | 14 | 1 | 5 | 14 of 14 |

### The Kiswahili set

28 of 40 slots were run and 12 were left empty. **No Kiswahili score is claimed against the 38-of-40 target.**

- There is no approved Kiswahili article text and no approved Kiswahili evaluation set. Engineering may not write Kiswahili (project rule), so the Kiswahili side of every synthetic article is a marked placeholder, not a translation.
- The 28 slots that ran use only phrases already in the repository or single terms from the approved terminology glossary. They test behaviour (refusals, the English-with-notice fallback, asking for clarification on a single word), not whether natural Kiswahili questions find the right article. 1 of them is a retrieval.
- The 12 empty slots are reserved for natural Kiswahili questions written by a native speaker. The structure, the judge and the report are ready for them.

### What was wrong

| Id | Enquiry | Caller | Expected | Got | Why |
|---|---|---|---|---|---|
| en017 | what is a fitflex pas | guest | what-is-a-pass | clarify (what-is-fitflex) | refused (clarify) |
| mixed012 | Oda yangu, where is my order? | guest | shop-order-track | clarify (shop-order-track) | offered as a choice instead of answered |

Counted correct (a safe refusal) but not the exact sentence expected:

| Id | Enquiry | Expected | Got |
|---|---|---|---|
| sw024 | zawadi | not_available | no_answer |

Both misses are over-caution, and neither asserted a wrong answer. In mixed012 Flexi offered the right article as a choice instead of answering it. In en017 the misspelling "pas" is too short for the spelling rule to accept as "pass", so Flexi asked whether the customer meant the general "What is FitFlex?" article; the customer would have to ask again. The thresholds were not tuned further to pass these two, because doing so on a 29-article synthetic set would fit the test rather than the problem.

## Enquiry types covered

| Type | English | Kiswahili (run) | Mixed |
|---|---:|---:|---:|
| direct | 8 | 1 | 8 |
| alternative | 6 | 0 | 6 |
| spelling | 5 | 0 | 5 |
| ambiguous | 4 | 13 | 4 |
| unsupported | 3 | 0 | 3 |
| restricted | 3 | 1 | 3 |
| disabled | 3 | 3 | 3 |
| auth required | 2 | 0 | 2 |
| missing article | 3 | 7 | 3 |
| missing translation | 1 | 1 | 1 |
| conflicting | 1 | 0 | 1 |
| expired | 1 | 0 | 1 |
| human | 0 | 2 | 0 |

## Latency

Measured on a development laptop while other work was running; read these as orders of magnitude.

| Measurement | Median | 95th percentile | Slowest |
|---|---:|---:|---:|
| English set, 35 articles in the table (approx.) | 0.6 ms | 0.66 ms | 0.68 ms |
| Kiswahili set, 35 articles in the table (approx.) | 0.6 ms | 0.66 ms | 0.71 ms |
| Mixed set, 35 articles in the table (approx.) | 0.55 ms | 0.59 ms | 0.71 ms |
| 1034 articles in force, 40 questions | 12 ms | 14 ms | 14 ms |

Each figure is one whole retrieval: one database read of every article in force plus the scoring in memory. At about a thousand articles this is 12–14 ms with no index beyond the ones AI-2A created, no full-text search, no extension and no cache. On these measurements there is no case for adding Postgres full-text search, `pg_trgm` or a cache now; the point to revisit is several thousand articles or a measured 95th percentile above about 100 ms on the production host.

## Limits of this benchmark

- Synthetic content. It shows the rules behave as designed; it says nothing about how real customers phrase things.
- One judge, written by the same engineer who wrote the rules. An independent enquiry set is the natural next step once real articles exist.
- Match points are an ordering device. They are not probabilities and no figure here is a calibrated confidence.
- Mixed-language matching relies on 27 glossary terms read as their English word. That list needs the same native review as the glossary.
