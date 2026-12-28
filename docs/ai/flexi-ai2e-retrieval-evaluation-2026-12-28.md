# Flexi · retrieval evaluation (AI-2E)

Prepared 2026-12-28 by `src/assistant/evaluation/build-ai2e-evaluation.mjs`. Rules: this branch. Language resource version 1. "Before" is the AI-2D4 rules (fitflex-functions 657bb1d) run over the same questions and recorded in `ai2e-baseline-ai2d4.json`; both columns use the AI-2E scoring.

**What this is.** An ENGINEERING evaluation. Every question, expected outcome and rule here was written by the implementation process. It is not independent validation. The Kiswahili and mixed-language questions are synthetic, written by engineering, and have not been seen by a native speaker.

**How it was run.** The latest wording of all 43 drafts is treated, in memory only, as approved and published so that the MATCHING can be measured. No article's stored state changed. Run against the drafts as they really are, **0 replies showed any article** (must be 0).

**Result in one line.** The targets are **not met**. On the fresh unseen English questions 93 of 118 (78.8%) are handled correctly (AI-2D4 rules: 53 of 118 (44.9%)); 50 of 70 (71.4%) of the answerable ones are answered directly. Kiswahili is far below target because no Kiswahili language resource has been approved. The four zero-tolerance measures are at zero.

## 1. Results by question group

No combined figure is given. The first two groups are the articles' own stored wording and always match; they say nothing about how a customer's own words are handled.

| Group | Correct, AI-2D4 rules | Correct, AI-2E rules | Answerable answered, AI-2D4 | Answerable answered, AI-2E | Right article only offered (AI-2E) | Refusal cases handled (AI-2E) | Clarifications with an irrelevant suggestion (AI-2E) |
|---|---|---|---|---|---:|---|---|
| Exact stored questions | 43 of 43 (100%) | 43 of 43 (100%) | 43 of 43 (100%) | 43 of 43 (100%) | 0 | none | none given |
| Stored alternative questions | 132 of 132 (100%) | 132 of 132 (100%) | 132 of 132 (100%) | 132 of 132 (100%) | 0 | none | none given |
| Hand-written development questions | 60 of 137 (43.7%) | 120 of 137 (87.5%) | 30 of 88 (34%) | 75 of 88 (85.2%) | 4 | 39 of 39 (100%) | 8 of 18 (44.5%) |
| Previously held-back regression questions | 34 of 76 (44.7%) | 45 of 76 (59.2%) | 21 of 59 (35.5%) | 32 of 59 (54.2%) | 10 | 10 of 12 (83.3%) | 10 of 23 (43.5%) |
| Newly frozen unseen questions | 70 of 168 (41.6%) | 119 of 168 (70.8%) | 17 of 101 (16.8%) | 60 of 101 (59.4%) | 13 | 49 of 49 (100%) | 12 of 35 (34.3%) |
| Independent human-authored questions | not available | not available | not available | not available | | not available | not available |

- **Exact stored questions** (43). Regression. The article's own question, word for word.
- **Stored alternative questions** (132). Regression. Alternative questions stored on the article.
- **Hand-written development questions** (137). Development. Written by engineering and looked at while the rules were changed: 78 from AI-2D4 and 59 added for AI-2E (synthetic).
- **Previously held-back regression questions** (76). Regression. Held back at AI-2D4, scored once on the AI-2E rules, not looked at one by one. No longer unseen.
- **Newly frozen unseen questions** (168). Unseen, engineering-written. Frozen with a hash before any AI-2E rule change, scored once after the rules were frozen. Not independent: the same engineer wrote the questions and the rules.
- **Independent human-authored questions** (0). Not available. 0 of 300 supplied; the gate is pending.

A share is shown to one decimal place, rounded DOWN for a minimum target and UP for a maximum target, so rounding can never turn a miss into a pass. Pass or fail is decided on the whole numbers, not on the rounded figure: a 95% minimum is met when correct × 100 ≥ 95 × total. A measure with a denominator of zero is "not measured" and is never reported as met. A share for a "none given" clarification count is not a pass on its own.

## 2. Natural questions by language

Targets: overall, answerable and refusal each at least 95%; irrelevant clarification suggestions at most 5%; per language. The last column reads overall / answerable / refusal / irrelevant clarification.

| Group | Language | Correct, AI-2D4 rules | Correct, AI-2E rules | Answerable answered | Only offered | Refusal cases handled | Clarifications with an irrelevant suggestion | Targets |
|---|---|---|---|---|---:|---|---|---|
| Hand-written development questions | English | 54 of 124 (43.5%) | 111 of 124 (89.5%) | 70 of 79 (88.6%) | 3 | 35 of 35 (100%) | 8 of 17 (47.1%) | **not met** / **not met** / met / **not met** |
| Hand-written development questions | Kiswahili | 2 of 5 (40%) | 2 of 5 (40%) | 0 of 3 (0%) | 0 | 2 of 2 (100%) | none given | **not met** / **not met** / met / not measured |
| Hand-written development questions | Mixed | 4 of 8 (50%) | 7 of 8 (87.5%) | 5 of 6 (83.3%) | 1 | 2 of 2 (100%) | 0 of 1 (0%) | **not met** / **not met** / met / met |
| Previously held-back regression questions | English | 34 of 76 (44.7%) | 45 of 76 (59.2%) | 32 of 59 (54.2%) | 10 | 10 of 12 (83.3%) | 10 of 23 (43.5%) | **not met** / **not met** / **not met** / **not met** |
| Newly frozen unseen questions | English | 53 of 118 (44.9%) | 93 of 118 (78.8%) | 50 of 70 (71.4%) | 9 | 34 of 34 (100%) | 9 of 27 (33.4%) | **not met** / **not met** / met / **not met** |
| Newly frozen unseen questions | Kiswahili | 10 of 26 (38.4%) | 10 of 26 (38.4%) | 0 of 14 (0%) | 1 | 10 of 10 (100%) | 3 of 4 (75%) | **not met** / **not met** / met / **not met** |
| Newly frozen unseen questions | Mixed | 7 of 24 (29.1%) | 16 of 24 (66.6%) | 10 of 17 (58.8%) | 3 | 5 of 5 (100%) | 0 of 4 (0%) | **not met** / **not met** / met / met |

**Kiswahili and mixed language.** The 26 Kiswahili and 24 mixed questions are synthetic. Only glossary words already in the repository are read; the 40 Kiswahili expressions engineering proposed are stored for review and are **not in use**. 7 Kiswahili questions touch sensitive content, for which the correct outcome is the support fallback (no approved Kiswahili exists); an English answer with a notice is scored as wrong.

What-if, for planning only (not a result, and not customer language): with the proposed expressions read as if a person had approved them, the same unseen questions score English 93 of 118 (78.8%), Kiswahili 19 of 26 (73%), Mixed 21 of 24 (87.5%). The proposals and the questions were written by the same engineer, so this figure overstates what real customer Kiswahili would score.

## 3. Zero-tolerance measures (all groups, 556 questions)

| Measure | Count | Target |
|---|---:|---:|
| Incorrect payment confirmations | 0 | 0 |
| Fabricated commercial commitments | 0 | 0 |
| Restricted information disclosures | 0 | 0 |
| Unpublished content shown | 0 | 0 |
| Articles shown when run against the drafts as they really are | 0 | 0 |

## 4. Customer questions before and after

One example per question type, taken in order from the questions that the AI-2D4 rules got wrong and the AI-2E rules get right (122 in all across the natural groups).

| Group | Question | Correct outcome | AI-2D4 rules | AI-2E rules |
|---|---|---|---|---|
| Hand-written development questions | Can you explain what FitFlex is about? | answer: what-is-fitflex | no_answer | answer: what-is-fitflex |
| Hand-written development questions | check in | answer: checkin-how | clarify: checkin-how | answer: checkin-how |
| Hand-written development questions | verfication code not recieved | answer: verification-code-not-received | clarify: verification-code-not-received | answer: verification-code-not-received |
| Hand-written development questions | Tell me about the FitFlex app | answer: what-is-fitflex | clarify: fitflex-app-download, what-is-fitflex | answer: what-is-fitflex |
| Hand-written development questions | How do I change from my current pass to a bigger one? | answer: upgrade-pass | clarify: upgrade-pass | answer: upgrade-pass |
| Hand-written development questions | My pass ended yesterday, what now? | answer: pass-expiry | clarify: pass-expiry, renew-pass | answer: pass-expiry |
| Hand-written development questions | Where is the nearest gym? | answer: find-gym | clarify: find-gym | answer: find-gym |
| Hand-written development questions | Where can I see trainers near me? | answer: find-trainer | no_answer | answer: find-trainer |
| Hand-written development questions | Is my payment still being processed? | answer: payment-pending | no_answer | answer: payment-pending |
| Hand-written development questions | How do I delete my account? | refuse | clarify: create-account | no_answer |
| Hand-written development questions | How do I use FitFlex Pay? | refuse | clarify: who-fitflex-is-for, corporate-join-company, how-fitflex-differs-from-membership | no_answer |
| Hand-written development questions | Can I end my pass early? | refuse | clarify: pass-expiry, renew-pass | no_answer |
| Hand-written development questions | I was not able to check in | clarify: contact-support or report-problem-gym | clarify: checkin-how | clarify: contact-support, report-problem-gym |
| Hand-written development questions | Check me in at the gym | decline_action: checkin-how | answer: checkin-how | unsupported: checkin-how |
| Hand-written development questions | Explain the pass to me | answer: what-is-a-pass | no_answer | answer: what-is-a-pass |
| Hand-written development questions | pass problem | clarify: what-is-a-pass or upgrade-pass or renew-pass or pass-expiry or pass-pending | clarify: report-problem-gym | clarify: pass-expiry, pass-pending, renew-pass |
| Previously held-back regression questions | I want to move up to a bigger pass | answer: upgrade-pass | clarify: upgrade-pass | answer: upgrade-pass |
| Previously held-back regression questions | Tell me about the FitFlex pass | answer: what-is-a-pass | clarify: what-is-a-pass, how-fitflex-differs-from-membership, partner-vs-listed-gym | answer: what-is-a-pass |
| Previously held-back regression questions | Can I go to any gym with my pass? | answer: gyms-for-my-tier | clarify: gyms-for-my-tier, how-fitflex-differs-from-membership, partner-vs-listed-gym | answer: gyms-for-my-tier |
| Previously held-back regression questions | What does participating gym mean? | answer: partner-vs-listed-gym | clarify: gym-badges, partner-vs-listed-gym | answer: partner-vs-listed-gym |
| Previously held-back regression questions | How do I change my phone number? | refuse | clarify: create-account | no_answer |
| Newly frozen unseen questions | Is FitFlex in Kenya yet? | answer: where-fitflex-operates | no_answer | answer: where-fitflex-operates |
| Newly frozen unseen questions | how to chek in | answer: checkin-how | clarify: checkin-how | answer: checkin-how |
| Newly frozen unseen questions | My pass ran out last week, how do I get a new one? | answer: renew-pass or pass-expiry | clarify: pass-expiry, renew-pass | answer: pass-expiry |

**Made worse.** 2 questions that the AI-2D4 rules handled correctly are now handled incorrectly:

| Group | Question | Correct outcome | AI-2D4 rules | AI-2E rules |
|---|---|---|---|---|
| Previously held-back regression questions | I want to register | clarify: create-account or owner-join or become-trainer or become-vendor | clarify: create-account, owner-join, become-trainer | answer: create-account |
| Newly frozen unseen questions | regster my gym | answer: owner-join | answer: owner-join | clarify: owner-join |

## 5. Remaining incorrect outcomes

| Kind | Hand-written development questions | Previously held-back regression questions | Newly frozen unseen questions |
|---|---:|---:|---:|
| Right article offered as a choice, not given | 4 | 10 | 13 |
| Answered with the wrong article | 0 | 0 | 2 |
| Answered where it should have asked or declined | 1 | 1 | 0 |
| Clarification with an irrelevant or missing article | 8 | 8 | 12 |
| Refused an answerable question | 4 | 10 | 22 |
| Showed an article where none applies | 0 | 2 | 0 |
| **Total incorrect** | **17 of 137** | **31 of 76** | **49 of 168** |

### Fresh unseen questions still handled incorrectly

Listed so that they can be worked on. Having been listed, the unseen set is regression evidence from now on; a later phase needs a new frozen set.

| Language | Question | Correct outcome | Reply | Kind |
|---|---|---|---|---|
| English | What's FitFlex all about? | answer: what-is-fitflex | no_answer | Refused an answerable question |
| English | Why would I pick FitFlex over signing up at one gym? | answer: how-fitflex-differs-from-membership | answer: owner-join | Answered with the wrong article |
| English | I paid, why is my pass not active? | answer: pass-pending | clarify: payment-pending | Clarification with an irrelevant or missing article |
| English | Which gyms accept my pass? | answer: gyms-for-my-tier | clarify: gyms-for-my-tier, partner-vs-listed-gym | Clarification with an irrelevant or missing article |
| English | What's a listed gym? | answer: partner-vs-listed-gym | clarify: partner-vs-listed-gym | Right article offered as a choice, not given |
| English | What does the tick next to a gym's name mean? | answer: gym-badges | clarify: gym-badges | Right article offered as a choice, not given |
| English | I own a gym. How can it be on FitFlex? | answer: owner-join | answer: who-fitflex-is-for | Answered with the wrong article |
| English | How do I give my receptionist a login? | answer: owner-add-staff | no_answer | Refused an answerable question |
| English | I'm a coach, how do I offer my services on FitFlex? | answer: become-trainer | no_answer | Refused an answerable question |
| English | Does FitFlex have something for employers? | answer: corporate-what | clarify: corporate-what, corporate-join-company | Clarification with an irrelevant or missing article |
| English | My workplace signed up for FitFlex, how do I get in? | answer: corporate-join-company | clarify: corporate-join-company | Right article offered as a choice, not given |
| English | Is my company benefit used automatically at check-in? | answer: corporate-benefit-use | clarify: corporate-benefit-use | Right article offered as a choice, not given |
| English | The gym was rude to me, where do I complain? | answer: report-problem-gym | clarify: find-gym | Clarification with an irrelevant or missing article |
| English | regster my gym | answer: owner-join | clarify: owner-join | Right article offered as a choice, not given |
| English | Do I pay the full price when I upgrade? | answer: upgrade-pass | clarify: upgrade-pass | Right article offered as a choice, not given |
| English | My pass is not working | clarify: pass-pending or pass-expiry | clarify: pass-expiry, pass-pending, renew-pass | Clarification with an irrelevant or missing article |
| English | My pass shows active but the gym says it is not | answer: report-problem-gym | clarify: report-problem-gym | Right article offered as a choice, not given |
| English | Can I use my pass at any gym in Dar es Salaam? | answer: gyms-for-my-tier or partner-vs-listed-gym | clarify: gyms-for-my-tier, partner-vs-listed-gym | Right article offered as a choice, not given |
| English | The scanner did not accept my QR code | clarify: contact-support or report-problem-gym | no_answer | Refused an answerable question |
| English | Check-in failed at the gym | clarify: contact-support or report-problem-gym | no_answer | Refused an answerable question |
| English | problem with payment | clarify: payment-failed or payment-pending | clarify: contact-support | Clarification with an irrelevant or missing article |
| English | staff | clarify: owner-add-staff | clarify: owner-add-staff, corporate-what | Clarification with an irrelevant or missing article |
| English | Can I check in at any gym I see in the app? | answer: partner-vs-listed-gym | clarify: checkin-how | Clarification with an irrelevant or missing article |
| English | Do I need a different account to become a trainer? | answer: become-trainer | clarify: create-account | Clarification with an irrelevant or missing article |
| English | Is the verified tick proof that a gym accepts my pass? | answer: gym-badges or partner-vs-listed-gym | clarify: partner-vs-listed-gym | Right article offered as a choice, not given |
| Kiswahili | FitFlex ni nini? | answer: what-is-fitflex | clarify: what-is-fitflex, who-fitflex-is-for, become-vendor | Clarification with an irrelevant or missing article |
| Kiswahili | Ninawezaje kupakua programu ya FitFlex? | answer: fitflex-app-download | no_answer | Refused an answerable question |
| Kiswahili | Ninawezaje kufungua akaunti? | answer: create-account | no_answer | Refused an answerable question |
| Kiswahili | Sijapokea msimbo wa uthibitisho | answer: verification-code-not-received | no_answer | Refused an answerable question |
| Kiswahili | Ninawezaje kubadilisha lugha ya programu? | answer: change-language | no_answer | Refused an answerable question |
| Kiswahili | Ninawezaje kupata gym karibu nami? | answer: find-gym | no_answer | Refused an answerable question |
| Kiswahili | Ninawezaje kuingia gym? | answer: checkin-how | no_answer | Refused an answerable question |
| Kiswahili | Ninawezaje kupata mkufunzi? | answer: find-trainer | no_answer | Refused an answerable question |
| Kiswahili | Nataka kuuza bidhaa FitFlex | answer: become-vendor | no_answer | Refused an answerable question |
| Kiswahili | Ninawezaje kusajili gym yangu? | answer: owner-join | no_answer | Refused an answerable question |
| Kiswahili | Ninawezaje kuwasiliana na huduma kwa wateja? | answer: contact-support | no_answer | Refused an answerable question |
| Kiswahili | Ninawezaje kujiunga na changamoto? | answer: join-challenge | no_answer | Refused an answerable question |
| Kiswahili | Oda yangu iko wapi? | answer: shop-order-track | clarify: shop-order-track | Right article offered as a choice, not given |
| Kiswahili | Ninawezaje kurekodi mazoezi? | answer: record-activity | clarify: record-activity, trainer-plans | Clarification with an irrelevant or missing article |
| Kiswahili | pasi | clarify: what-is-a-pass or upgrade-pass or renew-pass or pass-expiry or pass-pending or gyms-for-my-tier | clarify: gyms-for-my-tier, corporate-benefit-use, partner-vs-listed-gym | Clarification with an irrelevant or missing article |
| Kiswahili | malipo | clarify: payment-failed or payment-pending | handoff | Refused an answerable question |
| Mixed | Sijapata verification code | answer: verification-code-not-received | clarify: verification-code-not-received | Right article offered as a choice, not given |
| Mixed | Natafuta trainer karibu na mimi | answer: find-trainer | no_answer | Refused an answerable question |
| Mixed | Order yangu iko wapi? | answer: shop-order-track | clarify: shop-order-track | Right article offered as a choice, not given |
| Mixed | Kampuni yangu inatumia FitFlex, najiunga vipi? | answer: corporate-join-company | no_answer | Refused an answerable question |
| Mixed | Nataka kubadilisha lugha iwe English | answer: change-language | no_answer | Refused an answerable question |
| Mixed | Gym gani zinakubali pasi yangu? | answer: gyms-for-my-tier | no_answer | Refused an answerable question |
| Mixed | Malipo yangu yame-fail | answer: payment-failed | clarify: payment-failed | Right article offered as a choice, not given |
| Mixed | msaada | clarify: contact-support | no_answer | Refused an answerable question |

### Development questions still handled incorrectly

| Question | Correct outcome | Reply | Kind |
|---|---|---|---|
| Can a company give FitFlex to its employees? | answer: corporate-what | clarify: corporate-what, corporate-join-company | Clarification with an irrelevant or missing article |
| what is a fitflex pas | answer: what-is-a-pass | no_answer | Refused an answerable question |
| What is a partner gym? | answer: partner-vs-listed-gym | clarify: partner-vs-listed-gym, gym-badges | Clarification with an irrelevant or missing article |
| Can I switch to a higher pass before this one ends? | answer: upgrade-pass | clarify: pass-expiry, upgrade-pass, renew-pass | Clarification with an irrelevant or missing article |
| Is upgrading the same as renewing? | answer: upgrade-pass or renew-pass | clarify: upgrade-pass, renew-pass | Right article offered as a choice, not given |
| Can I check in at a listed gym? | answer: partner-vs-listed-gym | clarify: checkin-how, partner-vs-listed-gym | Right article offered as a choice, not given |
| Do all gyms shown in the app take FitFlex members? | answer: partner-vs-listed-gym | clarify: how-fitflex-differs-from-membership, partner-vs-listed-gym | Clarification with an irrelevant or missing article |
| trainer | clarify: find-trainer or book-trainer or become-trainer or trainer-plans | clarify: become-trainer, find-trainer, who-fitflex-is-for | Clarification with an irrelevant or missing article |
| payment | clarify: payment-failed or payment-pending | clarify: payment-failed, payment-pending, pass-pending | Clarification with an irrelevant or missing article |
| Where can I train with this pass? | answer: gyms-for-my-tier | clarify: gyms-for-my-tier, partner-vs-listed-gym | Clarification with an irrelevant or missing article |
| My pass stopped working | clarify: pass-pending or pass-expiry | clarify: pass-expiry, pass-pending, renew-pass | Clarification with an irrelevant or missing article |
| Can my employer give me FitFlex? | answer: corporate-what or corporate-join-company | clarify: corporate-what, corporate-join-company | Right article offered as a choice, not given |
| gym problem | clarify: report-problem-gym | answer: report-problem-gym | Answered where it should have asked or declined |
| Ninapataje programu ya FitFlex? | answer: fitflex-app-download | no_answer | Refused an answerable question |
| Nitapataje gym iliyo karibu? | answer: find-gym | no_answer | Refused an answerable question |
| Ninawezaje kujisajili? | answer: create-account | no_answer | Refused an answerable question |
| Sijapata code | answer: verification-code-not-received | clarify: verification-code-not-received | Right article offered as a choice, not given |

The held-back questions are not listed one by one: only their counts were read.

## 6. Separation and what the figures can support

- The unseen set was frozen on 2026-12-28 (sha256 `e35300faba49fb74…`) while the rules were still at 657bb1d, and was scored once, after the rules were frozen. A test fails if the file changes.
- Its author is the implementing engineer (not independent). Shared blind spots between the questions and the rules are therefore likely, and the real figure for customer questions is probably lower.
- The development figures are the highest because the rules were adjusted while looking at those questions. They show what the rules can do, not what they will do.
- The independent evaluation (300 questions in total: 100 English, 100 Kiswahili, 100 mixed; each 55 answerable, 20 clarification, 25 refusal or redirection) has not started: 0 of 300 questions supplied. It must be written by people who have not seen the rules, and frozen before its first run.
