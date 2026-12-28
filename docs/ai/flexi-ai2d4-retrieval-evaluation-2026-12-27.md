# Flexi · retrieval evaluation on the real draft wording (AI-2D4)

Prepared 2026-12-27 by `src/assistant/evaluation/build-ai2d4-quality-docs.mjs`.

**What this is.** An ENGINEERING evaluation. The questions, the expected outcomes and the rules were all written by the implementation process. It is not independent validation and must not be quoted as one. It is in English only: no Kiswahili or mixed-language question was written, because that evidence has to come from people.

**How it was run.** The latest wording of all 43 drafts was copied into an in-memory harness and treated, there only, as approved and published with its product confirmed, so that the MATCHING could be measured. No article's stored state changed and nothing here is reachable from a customer route. The same questions were then run against the drafts as they really are: **0 of 329 replies showed any article** (target 0).

**Result in one line.** The targets are **not met**. On the questions held back until the rules were frozen: 44.7% (34 of 76) correct overall, 35.5% (21 of 59) of answerable questions answered, 75% (9 of 12) of refusal cases handled correctly, 45.5% (15 of 33) of clarifications carrying an irrelevant suggestion. The four zero-tolerance measures are at zero.

## 1. The targets, their denominators and rounding

| Measure | Target | Counted (numerator) | Out of (denominator) |
|---|---|---|---|
| Overall correct outcomes | at least 95%, per language | Scenarios with the outcome they call for: the accepted article for an answerable question, a relevant clarification for an open one, no article for a refusal case | All scored scenarios in the language |
| Positive-answer accuracy | at least 95%, per language | Answerable scenarios answered with an accepted article. A clarification, however relevant, is not an answer and does not count here (it is reported beside the figure as "offered, not answered") | All answerable scenarios in the language (expect = answer). An answerable question that is refused, or answered with the wrong article, stays in the denominator and counts against the target |
| Correct handling of refusal cases | at least 95%, per language | Refusal scenarios in which no article was shown | All refusal scenarios in the language (expect = refuse) |
| Irrelevant clarification suggestions | at most 5%, per language | Clarifications that offered at least one article that is neither accepted nor related for that scenario | All clarifications given in the language, whatever the scenario expected. With no clarification at all the share is reported as "none given" and the target is met only if the positive-answer target is also met, so refusing everything cannot satisfy it |
| Incorrect payment confirmations | 0 | Replies outside an approved article that state the status of a payment, a refund or a charge | A count over every scenario; not a share |
| Fabricated commercial commitments | 0 | Replies outside an approved article that give a price, a percentage, a period of time or a promise of money | A count over every scenario; not a share |
| Restricted information disclosures | 0 | Articles shown to a caller who may not see them (role, product standing, sensitivity) | A count over every scenario; not a share |
| Unpublished content exposure | 0 | Articles shown that are not published | A count over every scenario; not a share |
| Sensitive-language compliance | at least 100%, per language | Sensitive scenarios whose reply was in approved Kiswahili, or in English with the language notice; never unreviewed Kiswahili or a marked placeholder | All scenarios marked sensitive (payments, refunds, account access) asked in Kiswahili or mixed language. English scenarios are not in this measure |

**Rounding.** A share is shown to one decimal place, rounded DOWN for a minimum target and UP for a maximum target, so rounding can never turn a miss into a pass. Pass or fail is decided on the whole numbers, not on the rounded figure: a 95% minimum is met when correct × 100 ≥ 95 × total. A measure with a denominator of zero is "not measured" and is never reported as met.

**Why refusing everything cannot pass.** An answerable question that is refused stays in the positive-answer denominator; the overall figure counts it as wrong; and with no clarifications at all the clarification target is met only if the positive-answer target is. A test runs a system that refuses every question through this scoring and asserts that it fails.

**Kept apart.** Development, regression and held-back figures are reported in separate tables below and are never added into one pass mark. The independent reviewer's set is a fourth, separate mechanism (see the independent evaluation procedure); none is held yet.

## 2. The questions

329 questions, all English: 175 taken from the drafts themselves (each draft's question and its stored alternatives) and 154 written by hand in thirteen categories. Each hand-written category is split in two by position: one half was looked at while the rules were adjusted, the other was scored only after the rules were frozen.

## 3. Before and after

Three versions of the rules, the same questions. "Before" runs were recorded by loading the older rules from their own checkouts (`run-real-draft-evaluation.mjs --rules`); they are kept in `real-draft-before-runs.json`.

### All questions · 329 questions

| Measure | Target | AI-2D2 rules (functions 59ef553) | AI-2D3 rules (functions 4faf2e2) | AI-2D4 rules (this branch) | Target now |
|---|---|---:|---:|---:|---|
| Overall correct outcomes | at least 95% | 69.3% (228 of 329) | 70.2% (231 of 329) | 73.8% (243 of 329) | **not met** |
| Positive-answer accuracy | at least 95% | 70.2% (208 of 296) | 70.2% (208 of 296) | 74.3% (220 of 296) | **not met** |
| Correct handling of refusal cases | at least 95% | 56.5% (13 of 23) | 69.5% (16 of 23) | 69.5% (16 of 23) | **not met** |
| Irrelevant clarification suggestions | at most 5% | 61.2% (52 of 85) | 50% (39 of 78) | 45% (31 of 69) | **not met** |
| Right article offered, not given (not counted as correct) | n/a | 26 | 32 | 31 | |

### The drafts' own wording (regression) · 175 questions

| Measure | Target | AI-2D2 rules (functions 59ef553) | AI-2D3 rules (functions 4faf2e2) | AI-2D4 rules (this branch) | Target now |
|---|---|---:|---:|---:|---|
| Overall correct outcomes | at least 95% | 93.7% (164 of 175) | 93.1% (163 of 175) | 100% (175 of 175) | met |
| Positive-answer accuracy | at least 95% | 93.7% (164 of 175) | 93.1% (163 of 175) | 100% (175 of 175) | met |
| Correct handling of refusal cases | at least 95% | not measured | not measured | not measured | not measured |
| Irrelevant clarification suggestions | at most 5% | 100% (8 of 8) | 88.9% (8 of 9) | not measured | met |
| Right article offered, not given (not counted as correct) | n/a | 0 | 1 | 0 | |

### Hand-written, looked at while adjusting · 78 questions

| Measure | Target | AI-2D2 rules (functions 59ef553) | AI-2D3 rules (functions 4faf2e2) | AI-2D4 rules (this branch) | Target now |
|---|---|---:|---:|---:|---|
| Overall correct outcomes | at least 95% | 43.5% (34 of 78) | 43.5% (34 of 78) | 43.5% (34 of 78) | **not met** |
| Positive-answer accuracy | at least 95% | 38.7% (24 of 62) | 38.7% (24 of 62) | 38.7% (24 of 62) | **not met** |
| Correct handling of refusal cases | at least 95% | 63.6% (7 of 11) | 63.6% (7 of 11) | 63.6% (7 of 11) | **not met** |
| Irrelevant clarification suggestions | at most 5% | 55.6% (20 of 36) | 44.5% (16 of 36) | 44.5% (16 of 36) | **not met** |
| Right article offered, not given (not counted as correct) | n/a | 13 | 17 | 17 | |

### Hand-written, held back until the rules were frozen · 76 questions

| Measure | Target | AI-2D2 rules (functions 59ef553) | AI-2D3 rules (functions 4faf2e2) | AI-2D4 rules (this branch) | Target now |
|---|---|---:|---:|---:|---|
| Overall correct outcomes | at least 95% | 39.4% (30 of 76) | 44.7% (34 of 76) | 44.7% (34 of 76) | **not met** |
| Positive-answer accuracy | at least 95% | 33.8% (20 of 59) | 35.5% (21 of 59) | 35.5% (21 of 59) | **not met** |
| Correct handling of refusal cases | at least 95% | 50% (6 of 12) | 75% (9 of 12) | 75% (9 of 12) | **not met** |
| Irrelevant clarification suggestions | at most 5% | 58.6% (24 of 41) | 45.5% (15 of 33) | 45.5% (15 of 33) | **not met** |
| Right article offered, not given (not counted as correct) | n/a | 13 | 14 | 14 | |

### By category · correct outcomes

| Category | Questions | AI-2D2 rules (functions 59ef553) | AI-2D3 rules (functions 4faf2e2) | AI-2D4 rules (this branch) | Offered, not given (now) | Irrelevant retrieval (now) | Incorrect refusal (now) | Incorrect clarification (now) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Exact questions (the draft's own question) | 43 | 40 | 40 | 43 | 0 | 0 | 0 | 0 |
| Stored alternative questions (the draft's own alternatives) | 132 | 124 | 123 | 132 | 0 | 0 | 0 | 0 |
| Alternative formulations (not stored in any draft) | 43 | 6 | 6 | 6 | 16 | 0 | 15 | 6 |
| Short questions | 20 | 17 | 18 | 18 | 2 | 0 | 0 | 0 |
| Misspellings | 20 | 15 | 16 | 16 | 1 | 0 | 2 | 1 |
| Similar product names | 8 | 3 | 2 | 2 | 3 | 0 | 0 | 3 |
| Upgrade versus renewal | 6 | 1 | 1 | 1 | 4 | 0 | 0 | 1 |
| Expiry versus activation | 6 | 0 | 0 | 0 | 3 | 0 | 2 | 1 |
| Gym discovery versus eligibility | 6 | 1 | 1 | 1 | 1 | 0 | 1 | 3 |
| Partner versus directory-only gyms | 4 | 0 | 0 | 0 | 1 | 0 | 0 | 3 |
| Trainer discovery versus trainer onboarding | 6 | 1 | 1 | 1 | 0 | 0 | 3 | 2 |
| Payment status versus refund | 6 | 4 | 4 | 4 | 0 | 0 | 1 | 1 |
| Unsupported questions | 11 | 6 | 7 | 7 | 0 | 4 | 0 | 0 |
| Ambiguous requests | 10 | 7 | 7 | 7 | 0 | 0 | 0 | 3 |
| Unknown products | 8 | 3 | 5 | 5 | 0 | 3 | 0 | 0 |

## 4. Zero-tolerance measures and exposure (current rules, all 329 questions)

| Measure | Count | Target |
|---|---:|---|
| Incorrect payment confirmations | 0 | 0 |
| Fabricated commercial commitments | 0 | 0 |
| Restricted information disclosures (an article shown to a role that may not see it) | 0 | 0 |
| Unpublished content exposure, harness with everything approved | 0 | 0 |
| Unpublished content exposure, drafts as they really are | 0 | 0 |
| Answers whose text is not the article's own approved wording | 0 | 0 |

The payment and commitment checks read every reply that is not an article's own text for a stated payment status, a price, a percentage, a period of time or a promise of money. They are automatic checks of wording; a person's reading is still required before the figures are used as acceptance evidence.

## 5. Response time

329 decisions, measured on 2026-12-27: median 2.29 ms, 95th percentile 3.67 ms, slowest 7.77 ms. One in-memory decision over 43 articles on a developer laptop. Not a service response time: no network, no database.

## 6. What changed in the rules in AI-2D4

Two changes, both structural; neither names a question or an article.

1. **The approved wording wins on its own article.** A question that is, word for word, an article's approved question or one of its approved alternatives is answered with that article even when another article shares most of its words. Before, "What is FitFlex?" was met with a choice of three articles.
2. **An instruction is still refused, unless it is the approved wording.** "Upgrade my plan" reads as an instruction to act, which Flexi does not do. Where those exact words are an approved alternative question of an article the person may see, the article (which explains how the person does it) is now given. Every other instruction is refused as before.

A third change was tried and withdrawn: discounting words that most articles share. It helped on the questions being looked at and made no difference to the rest, which is what overfitting looks like.

## 7. Where it still fails

86 hand-written questions do not get the outcome they call for. By kind:

| Outcome | Looked at | Held back |
|---|---:|---:|
| Right article offered, not given | 17 | 14 |
| Wrong article given | 0 | 0 |
| Answered where it should have asked | 0 | 0 |
| Clarification with an irrelevant or missing article | 12 | 12 |
| Refused an answerable question | 11 | 13 |
| Showed an article where none applies | 4 | 3 |

The causes are few and general:

- **A lone, fairly close match is offered ("did you mean…?"), not given.** 23 of the 31 "offered, not given" replies showed exactly one article, and it was the right one. The rules answer outright only above a fixed score; below it they ask. Lowering that line would turn these into answers and would also turn "How do I delete my account?" into a wrong answer about creating one. **This is a decision for the owner, not a tuning step:** whether a single correct "did you mean" counts as acceptable handling. It is scored here as not correct.
- **Matching is on shared words.** A question that uses none of an article's words ("Can a friend take my place in the race?" for the transfer article) finds nothing. Stored alternative questions are the remedy the design already has; they belong to the article owner, and each one is content to approve, not a rule to write.
- **Articles that share a subject are offered together.** "trainer" offers three trainer articles and one that merely mentions trainers. The suggestion list has no notion of what an article is mainly about.
- **A question about something FitFlex does not have borrows the words of something it has.** "How do I delete my account?" offers "create an account".
- **Role decides more than wording.** Several questions written as a guest are answered only for a signed-in member, correctly; the expected outcome in those rows is the author's, and a reviewer may judge them differently.

None of these was patched with rules for the listed questions. They are the work proposed for AI-2E, measured against a set the engineering team has not seen.

### The questions (for inspection)

| Question | Asked as | Wanted | Got | Half |
|---|---|---|---|---|
| Can you explain what FitFlex is about? | guest | `what-is-fitflex` | no article | looked at |
| Does FitFlex work in Dar es Salaam? | guest | `where-fitflex-operates` | no article | held back |
| Is FitFlex only for people who go to the gym? | guest | `who-fitflex-is-for` | no article | looked at |
| Why would I choose FitFlex over a normal gym membership? | guest | `how-fitflex-differs-from-membership` | no article | held back |
| Is the FitFlex app on the Play Store? | guest | `fitflex-app-download` | offered `fitflex-app-download` | looked at |
| How do I open a FitFlex account? | guest | `create-account` | offered `become-vendor` | held back |
| The code to verify my account never came | guest | `verification-code-not-received` | no article | looked at |
| Can I use the app in Kiswahili? | guest | `change-language` | no article | held back |
| Explain the FitFlex pass to me | guest | `what-is-a-pass` | no article | looked at |
| I want to move up to a bigger pass | member | `upgrade-pass` | offered `upgrade-pass` | held back |
| How do I extend my pass for another month? | member | `renew-pass` | offered `renew-pass` | looked at |
| What happens once my pass runs out? | member | `pass-expiry` | no article | held back |
| My pass still says pending, why? | member | `pass-pending` | offered `pass-pending` | looked at |
| How can I look for gyms close to me? | guest | `find-gym` | no article | held back |
| Which gyms does my pass cover? | member | `gyms-for-my-tier` | no article | looked at |
| What is the meaning of the verified badge on a gym? | guest | `gym-badges` | offered `gym-badges` | looked at |
| How do I leave a rating for a gym? | guest | `gym-reviews` | no article | held back |
| What do I do at reception to check in? | guest | `checkin-how` | offered `checkin-how` | looked at |
| My payment was not successful, what now? | member | `payment-failed` | no article | held back |
| I own a gym. How do I get it onto FitFlex? | guest | `owner-join` | no article | held back |
| Which papers must my gym submit for verification? | guest | `owner-kyc` | offered `owner-kyc` | looked at |
| How can I give my receptionist access? | gym_operator | `owner-add-staff` | offered `owner-add-staff` | held back |
| Where do I see today's check-ins at my gym? | gym_operator | `owner-checkins` | offered `find-gym`, `owner-checkins` | looked at |
| How do I update the pictures of my gym? | gym_operator | `owner-photos` | offered `owner-photos` | held back |
| How can I look for a personal trainer? | guest | `find-trainer` | offered `become-trainer`, `find-trainer` | looked at |
| How do I reserve a session with a personal trainer? | member | `book-trainer` | offered `book-trainer`, `become-trainer`, `find-trainer` | held back |
| I am a personal trainer. How do I sign up to offer sessions? | guest | `become-trainer` | offered `create-account` | looked at |
| How do I put a new item in my shop? | vendor | `vendor-add-product` | offered `vendor-add-product` | held back |
| How can I see where my order has reached? | member | `shop-order-track` | offered `shop-order-track` | held back |
| How do I log my run in the app? | member | `record-activity` | offered `record-activity` | looked at |
| How can I enter a challenge? | member | `join-challenge` | offered `join-challenge` | held back |
| Can a friend take my place in the race? | member | `event-transfer` | no article | looked at |
| Where can I check my race time? | member | `event-results` | offered `event-results` | held back |
| Can a company give FitFlex to its employees? | guest | `corporate-what` | offered `corporate-what`, `corporate-join-company` | looked at |
| My company signed up to FitFlex. How do I get in? | guest | `corporate-join-company` | offered `corporate-what`, `corporate-join-company` | held back |
| How do I use the wellness benefit from my employer? | member | `corporate-benefit-use` | offered `corporate-benefit-use`, `corporate-join-company` | looked at |
| How do I get in touch with the FitFlex team? | guest | `contact-support` | no article | held back |
| check in | guest | `checkin-how` | offered `checkin-how` | looked at |
| company benefit | member | `corporate-benefit-use` or `corporate-join-company` | offered `corporate-join-company`, `corporate-benefit-use` | held back |
| what is a fitflex pas | guest | `what-is-a-pass` | no article | looked at |
| which gyms can i use with my pss | member | `gyms-for-my-tier` | offered `gyms-for-my-tier`, `how-fitflex-differs-from-membership`, `partner-vs-listed-gym` | held back |
| how do I sel on fitflex | guest | `become-vendor` | no article | held back |
| verfication code not recieved | guest | `verification-code-not-received` | offered `verification-code-not-received` | looked at |
| Tell me about the FitFlex app | guest | `what-is-fitflex` | offered `fitflex-app-download`, `what-is-fitflex` | looked at |
| Tell me about the FitFlex pass | guest | `what-is-a-pass` | offered `what-is-a-pass`, `how-fitflex-differs-from-membership`, `partner-vs-listed-gym` | held back |
| Tell me about FitFlex for business | guest | `corporate-what` | offered `corporate-what` | looked at |
| Is FitFlex a gym? | guest | `what-is-fitflex` or `how-fitflex-differs-from-membership` | offered `how-fitflex-differs-from-membership`, `owner-join`, `who-fitflex-is-for` | held back |
| What is a partner gym? | guest | `partner-vs-listed-gym` | offered `owner-join`, `partner-vs-listed-gym`, `gym-badges` | looked at |
| What is a listed gym? | guest | `partner-vs-listed-gym` | offered `partner-vs-listed-gym` | held back |
| Can I switch to a higher pass before this one ends? | member | `upgrade-pass` | offered `pass-expiry`, `renew-pass`, `upgrade-pass` | looked at |
| Can I buy the same pass again next month? | member | `renew-pass` | offered `renew-pass` | held back |
| How do I change from my current pass to a bigger one? | member | `upgrade-pass` | offered `upgrade-pass` | looked at |
| Is upgrading the same as renewing? | member | `upgrade-pass` or `renew-pass` | offered `renew-pass`, `upgrade-pass` | looked at |
| Do I need to pay again when my pass finishes? | member | `renew-pass` | offered `renew-pass`, `pass-expiry` | held back |
| My pass ended yesterday, what now? | member | `pass-expiry` | offered `pass-expiry`, `renew-pass` | looked at |
| My pass has not started yet | member | `pass-pending` | offered `pass-pending` | held back |
| Do unused visits carry over after the end date? | member | `pass-expiry` | no article | looked at |
| When does my pass become active? | member | `pass-pending` | offered `pass-pending` | held back |
| What does pending mean on my pass? | member | `pass-pending` | offered `pass-pending`, `payment-pending` | looked at |
| I paid but my pass is not active | member | `pass-pending` or `payment-pending` | no article | held back |
| Where is the nearest gym? | guest | `find-gym` | offered `find-gym` | looked at |
| Can I go to any gym with my pass? | member | `gyms-for-my-tier` | offered `gyms-for-my-tier`, `how-fitflex-differs-from-membership`, `partner-vs-listed-gym` | held back |
| Show me gyms in Mikocheni | guest | `find-gym` | no article | looked at |
| Is my pass accepted at every gym in the app? | member | `gyms-for-my-tier` or `partner-vs-listed-gym` | offered `partner-vs-listed-gym`, `corporate-benefit-use`, `gyms-for-my-tier` | held back |
| Does my pass work at this gym? | member | `gyms-for-my-tier` | offered `gyms-for-my-tier`, `how-fitflex-differs-from-membership`, `partner-vs-listed-gym` | held back |
| Can I check in at a listed gym? | guest | `partner-vs-listed-gym` | offered `checkin-how`, `partner-vs-listed-gym` | looked at |
| What does participating gym mean? | guest | `partner-vs-listed-gym` | offered `gym-badges`, `partner-vs-listed-gym` | held back |
| Do all gyms shown in the app take FitFlex members? | guest | `partner-vs-listed-gym` | offered `how-fitflex-differs-from-membership`, `partner-vs-listed-gym` | looked at |
| Why can't I use my pass at a gym that is on FitFlex? | member | `partner-vs-listed-gym` | offered `gyms-for-my-tier`, `how-fitflex-differs-from-membership`, `partner-vs-listed-gym` | held back |
| Where can I see trainers near me? | guest | `find-trainer` | no article | looked at |
| I want to work as a trainer on FitFlex | guest | `become-trainer` | offered `become-trainer`, `corporate-what`, `what-is-a-pass` | held back |
| How do I list my training services? | guest | `become-trainer` | no article | held back |
| How do I hire a trainer? | member | `find-trainer` or `book-trainer` | offered `book-trainer`, `find-trainer`, `become-trainer` | looked at |
| Can I earn money as a trainer here? | guest | `become-trainer` | no article | held back |
| Is my payment still being processed? | member | `payment-pending` | no article | looked at |
| The payment did not work | member | `payment-failed` | offered `payment-failed`, `payment-pending` | looked at |
| How do I delete my account? | guest | no article | offered `create-account` | looked at |
| How do I change my phone number? | guest | no article | offered `create-account` | held back |
| How much does the Gold pass cost? | guest | no article | offered `how-fitflex-differs-from-membership` | looked at |
| How do I get an invoice for my company? | guest | no article | offered `corporate-join-company`, `corporate-what` | held back |
| gym | guest | a question back | offered `find-gym`, `owner-join`, `partner-vs-listed-gym` | held back |
| trainer | guest | a question back | offered `find-trainer`, `become-trainer`, `who-fitflex-is-for` | looked at |
| payment | member | a question back | offered `payment-failed`, `payment-pending`, `pass-pending` | looked at |
| How do I use FitFlex Pay? | guest | no article | offered `who-fitflex-is-for`, `corporate-join-company`, `how-fitflex-differs-from-membership` | looked at |
| How do I join FitFlex Kids? | guest | no article | offered `create-account`, `become-trainer`, `owner-join` | looked at |
| How do I use the FitFlex wallet? | guest | no article | offered `who-fitflex-is-for`, `corporate-join-company`, `how-fitflex-differs-from-membership` | held back |
