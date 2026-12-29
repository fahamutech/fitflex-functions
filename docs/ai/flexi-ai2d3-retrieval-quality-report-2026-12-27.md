# Flexi · retrieval quality correction (AI-2D3)

> **Record of AI-2D3, not regenerated.** The figures below were produced by the AI-2D3 rules on synthetic records. The evaluation on the real draft wording, with before-and-after figures, is in `flexi-ai2d4-retrieval-evaluation-2026-12-27.md`.

Prepared 2026-12-27 by `src/assistant/evaluation/build-ai2d3-quality-docs.mjs` from real runs of the rules on synthetic approved records. No customer question was used and no real knowledge is approved, so this is evidence about the rules, not customer-answer accuracy.

## The fault

In the owner's session, "How do I upgrade my pass?" was met with the suggestion "Gyms you can use with your pass". No upgrade article was approved, so the right reply was a neutral one.

## Cause

| Possible cause | Finding |
|---|---|
| Candidate selection | **This was the cause.** An article became a candidate when it shared enough of the question's words. "pass" is one of the two meaningful words in "upgrade my pass", so an article about gyms that also says "pass" covered half the question and crossed the line for "plausible". |
| Ranking | Not the cause. With no upgrade article to rank above it, the gyms article was simply the only candidate. |
| Common words | Contributing. Ordinary words ("how", "do", "my") were already ignored, but a product noun ("pass", "gym", "FitFlex", "app") was treated like any other word, although nearly every article contains one. |
| Unavailable articles | Not the cause, and working as intended: the unpublished upgrade draft was correctly withheld. Its absence exposed the fault. |
| Insufficient intent differentiation | **The underlying gap.** Nothing told "upgrade" from "use at a gym". The rules matched words, not what the person wanted to do. |

## The correction

Deterministic, in `src/assistant/knowledge/retrieval-rules.mjs`. No model, no hardcoded question.

1. **A product noun alone is not a reason.** If the question says more than a product noun and the only thing an article shares with it is a product noun, the article is not shown.
2. **Intent is read from action words.** Membership upgrade, renewal, expiry, pricing, eligibility, pending activation; gym discovery; gym access; and, added after the demonstration below, getting the application. Each is a small list of words (for upgrade: upgrade, change, switch, higher, bigger, move up…), matched with tolerance for spelling and endings.
3. **Different intents do not match.** If the question and the article each have an intent and share none, the article is not shown. If the question has an intent and the article has none, the article needs to cover most of the question's other words.
4. **A shared intent can offer, not answer.** An article with the same intent as the question is offered as a suggestion even when the wording differs; it becomes the answer only on the existing evidence (the question or an approved alternative question matches).
5. **"membership", "package" and "subscription" are read as "pass"**, the application's word. A "plan" is not, because a training plan is a different thing.
6. A question that is only a product noun ("pass") is still met with "which do you mean?", as before.
7. **A concern about a person's own payment is never met with a suggestion from another subject.** Only payment articles may be offered for it; with none, the conservative payment wording is given.
8. **An article's intent is read phrase by phrase.** "gym" in one of its questions and "use" in another do not make it an article about gym access.
9. Staff see what was held back and why in the Playground's diagnostics (`notOffered`); nothing of it reaches the customer reply.

The reported question, on the corrected rules, with the upgrade article unpublished: **Neutral reply with the support destination**. Held back, for staff only: `syn-gym-access` (shared product noun only), `syn-pass-what` (shared product noun only).

Access and commercial restrictions are unchanged: the correction only removes candidates. It cannot make an unpublished, restricted or unconfirmed article servable.

## The regression questions from the brief

14 synthetic approved articles, one per intent and a few neighbours. "Without" means the right article is stored but unpublished.

| Question | Intent read | With the right article approved | Without it |
|---|---|---|---|
| How do I upgrade my pass? | membership upgrade | Answers with "Upgrading your pass" | Neutral reply with the support destination |
| Can I change my membership? | membership upgrade | Asks which is meant: "Upgrading your pass" | Neutral reply with the support destination |
| I want a higher package. | membership upgrade | Answers with "Upgrading your pass" | Neutral reply with the support destination |
| Where can I use my pass? | gym access | Answers with "Gyms you can use with your pass" | Neutral reply with the support destination |
| When does my pass end? | membership expiry | Answers with "When your pass ends" | Neutral reply with the support destination |
| How do I renew? | membership renewal | Asks which is meant: "Renewing your pass" | Neutral reply with the support destination |
| Why is my membership pending? | membership pending | Answers with "A pass that is pending" | Neutral reply with the support destination |
| What gyms are included? | gym access | Answers with "Gyms you can use with your pass" | Neutral reply with the support destination |
| Can I change my subscription? | membership upgrade | Asks which is meant: "Upgrading your pass" | Neutral reply with the support destination |
| What is the difference between packages? | membership pricing | Answers with "Pass prices" | Neutral reply with the support destination |

## Found in the owner demonstration, on the real draft wording

The two sets below use short synthetic articles. When the 43 real drafts were loaded into the local demonstration and the session's questions were asked, four more irrelevant suggestions appeared. Each was traced and corrected (rules 2, 7 and 8 above; "listed" is no longer read as "list the gyms"; "enter a gym" is about checking in), and each is now a test.

| Question | In the demonstration, before | Now, with the right article approved | Now, without it |
|---|---|---|---|
| Where can I get the FitFlex app? | Answered with "What is FitFlex Africa?" | Answers with "Getting the FitFlex app" | Neutral reply with the support destination |
| Where do I find my receipt? | Suggested "Find a gym" and "Find a trainer" | Payment wording (missing receipt) | n/a: no article is expected |
| What is the difference between a partner gym and a listed gym? | Suggested "Find a gym" and "Find a trainer" | Answers with "Partner gyms and listed gyms" | Neutral reply with the support destination |
| What gyms are included? | Suggested the right article and "How to check in" | Answers with "Gyms you can use with your pass" | Neutral reply with the support destination |

These four were found by looking, not by a planned measurement, so they say the two sets below under-count: real article wording is longer and shares more words than the synthetic articles do. A measurement on the real drafts, with questions written by someone other than the implementer, is the next step (see the evaluation framework).

## Measured: development set (20 questions, used while writing the rules)

| With the right article approved (20 questions) | AI-2D2 rules | AI-2D3 rules |
|---|---:|---:|
| Answered with the right article | 6 | 10 |
| Right article offered among suggestions | 6 | 9 |
| **An irrelevant article shown** | 3 | 1 |
| Wrongly refused | 5 | 0 |

| With the right article NOT approved (20 questions) | AI-2D2 rules | AI-2D3 rules |
|---|---:|---:|
| Neutral reply with the support destination | 11 | 19 |
| **An irrelevant article shown** | 9 | 1 |
| Unpublished article shown | 0 | 0 |

The one remaining development case: "My pass finished, how do I get it again?" reads as both expiry and renewal, and the expiry article is shown beside or in place of the renewal one. It is counted, not hidden.

## Measured: held-out set (30 questions, written before the rules were changed)

| With the right article approved (30 questions) | AI-2D2 rules | AI-2D3 rules |
|---|---:|---:|
| Answered with the right article | 4 | 10 |
| Right article offered among suggestions | 10 | 20 |
| **An irrelevant article shown** | 4 | 0 |
| Wrongly refused | 12 | 0 |

| With the right article NOT approved (30 questions) | AI-2D2 rules | AI-2D3 rules |
|---|---:|---:|
| Neutral reply with the support destination | 23 | 30 |
| **An irrelevant article shown** | 7 | 0 |
| Unpublished article shown | 0 | 0 |

## What this evidence is, and is not

- The held-out questions were written before the rule change and their rows were not read while tuning. But one tightening of the rules (the word "work", and when a noun-only question may still match) and one ignored word ("kuhusu") were made after the held-out totals had been seen once. The set is therefore **held out, not blind**.
- Both sets were written and judged by the same implementation process that wrote the rules. This is **not independent evaluation**.
- All questions are English. Kiswahili and mixed-language intent words were not added, because no Kiswahili is written without a native reviewer. A Kiswahili question about upgrading is handled by the earlier rules.
- The original 120-question benchmark was re-run on the final rules: English 39 of 40, Kiswahili 27 of 28 executed (12 not executed), mixed 39 of 40, no critical failure. The same totals as before AI-2D3. Against the AI-2D2 rules three rows changed in detail: one already-wrong English row now gives a neutral reply instead of a wrong suggestion; two Kiswahili rows show a different number of suggestions and are still correct.
- Tests: `specs/assistant-ai2d3.specs.mjs` pins the figures above, so a later change that makes them worse fails.
