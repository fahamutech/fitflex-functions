# Flexi AI-3A · completion report

> **Correction, 28 Dec 2026 (owner review, AI-3B §1 and §2).** This report is kept as written. Two things in it are superseded by [evaluation version 2](flexi-ai3a-evaluation-v2-2026-12-28.md): (1) the two regressions it records (`ai3a.en.natural.08`, `ai3a.sw.natural.05`) were corrected as general rules, taking the frozen set from 114 to 117 of 186 with nothing made worse; (2) it gives 4 incorrect direct answers, and the correct count on the same recorded outcomes is **5**, because a hotel partnership enquiry answered directly with an unrelated article was listed under "article shown where none applies". The first evaluation, its results and its configuration hashes are unchanged and held by a spec.

2026-12-28. Everything below is engineering evidence on made-up data. No person has run the internal or gym UAT, no independent human-written questions exist yet, and no native speaker has reviewed any Kiswahili. Nothing is merged to main, nothing is deployed, no customer route exists and no AI model is connected.

**Headline: the quality targets are not met.** On the 186 frozen AI-3A questions the rules in use score 114 (61.2%) against a 95% target, and Kiswahili answers 0 of 27 answerable questions because no Kiswahili language has been reviewed by a person.

## 1. Repository and merge status

| Item | State |
|---|---|
| functions#512 (AI-2D4) | merged into release-candidate (913bf7c) |
| functions#515 (AI-2E) | merged into release-candidate (d522662), CI green at merge |
| portal#392 (AI-2E) | merged into portal release-candidate (c46f323), all six CI jobs green |
| main | untouched in every repo; nothing deployed |
| Scope check before merging | none of the three had grown beyond what was reported for AI-2D4 and AI-2E |

## 2. AI-3A pull requests

Two branches named `feat/flexi-ai3a-conversation-1228`, one per repo, each a PR into release-candidate. Not merged; they wait for approval. PR links are in the PR section of the closing message.

Things a reviewer should know before approving:

- 13 new staff-only endpoints under `/admin/assistant/knowledge` (preview, comparison, Kiswahili drafts, review queue, UAT summary). All behind `AI_KNOWLEDGE_ADMIN`; no customer endpoint.
- One migration: three new tables (translation drafts, their history, review notes) and two widened checks (the `retest_required` UAT result; new feedback modes).
- One change inside the answer rules: when proposed language is switched on in the staff simulation, the money, sensitive and instruction checks read both the typed text and the understood words. Customer behaviour is unchanged because proposals are not in use.
- Older test pins updated (route count 52, migration list, the frozen AI-2E reports now held by hash).
- **AI-generated Kiswahili.** The working agreement says not to generate Kiswahili. The AI-3A brief (section 4) authorised AI drafts, clearly marked and unapproved. That is what was done, and only that: nothing is approved or published, and the portal's own interface strings still use the marked placeholder.

## 3. What was built

- **Conversation.** A follow-up such as "What happens when it expires?" is read with the subject of the previous message. The subject is held in the browser session only, cleared on reset and on a change of persona, language or mode. Every message is checked again for permissions, language and product availability, and a money or sensitive request never inherits anything.
- **"I want to register"** now asks which kind of account. Confusion pairs from the brief (member or gym, finding or becoming a trainer, buying or renewing, upgrading or cancelling, and the rest) have general rules and regression tests; no benchmark sentence is hard-coded.
- **Customer Preview** in the staff Playground: Flexi's name and avatar, chat bubbles, English and Kiswahili, starting questions, follow-ups, clarification buttons, a support action, helpful / not helpful, reset, phone and desktop frames. Diagnostics sit in a separate panel. Four modes: approved knowledge, draft knowledge, proposed Kiswahili, and retrieval comparison. A staff-only banner is always on screen.
- **Kiswahili drafts.** All 210 entries have a state. Seven states are kept apart: missing, AI-generated draft, human-edited draft, awaiting native review, changes requested, native approved, published. An AI draft cannot be submitted or approved as it stands; a named person must edit it, and a different named person must review it. Approval publishes nothing.
- **Language resource.** 409 expressions: 40 engineering (A) and 369 AI-generated proposals (B), counted apart from people's expressions (C) and approved ones (D). None is in use; they can be tried only in the labelled staff simulation.
- **Retrieval lab.** Rules (A), a local word-overlap component alone (B), tie-breaking (D1) and eligible knowledge discovery (D2), side by side. The LLM design (C) is shown as not run. Nothing was downloaded and no service was called.
- **Review queue.** Reviewer, target date, overdue, priority, my pending reviews, comments with evidence references, dependent and would-unblock article counts; business decisions, wording, translation and UAT kept apart. Stacked cards with the main action always visible and folding filters; checked at 360, 390, 430 pixels and desktop with no sideways scrolling.
- **UAT workspace.** 30 internal and 13 gym scenarios kept; 22 new ones added (preview, conversations, language). Results: not tested, passed, failed, blocked, retest required, with tester, place, date, evidence and defect reference. A result is never preselected, and missing fields are named in plain words.

## 4. AI-2E against AI-3A

Same questions, both rule sets. Full tables: `docs/ai/flexi-ai3a-evaluation-2026-12-28.md`.

| | AI-2E rules | AI-3A rules | Target |
|---|---|---|---|
| AI-2E question set (168), regression | 119 | 133 | |
| AI-3A frozen set (186), overall | 107 (57.5%) | 114 (61.2%) | 95% |
| Answerable questions answered | 49/105 | 53/105 (50.4%) | 95% |
| Correct refusals | 46/49 | 45/49 (91.8%) | 95% |
| Irrelevant clarifications | 13/35 | 10/36 (27.7%) | 5% or less |
| Incorrect direct answers | 4 | 4 | |
| Previously correct, now incorrect | | 2 | |
| Previously answered, now refused | | 0 | |
| Intent recognised | 82/137 | 85/137 | |
| Knowledge found | 64 | 67 | |

Of the 49 AI-2E misses: 24 were Kiswahili language limits (none fixed in use, 17 fixed in simulation), 6 vocabulary (5 fixed), 5 subject (1), 4 audience (3), 4 ambiguity (1), 2 action (2), 2 wrong refusal (2), 1 wrong direct answer (1), 1 restriction (0), none missing knowledge. 15 are fixed in use; 31 with proposed language.

Zero-tolerance checks, all 0: payment confirmed wrongly, invented commercial commitment, restricted disclosure, unpublished content on a customer path, unauthorised action, conversation leaking between users.

## 5. By language (AI-3A frozen set)

| | English | Kiswahili | Mixed |
|---|---|---|---|
| Overall, rules in use | 70/85 (82.3%) | 16/51 (31.3%) | 28/50 (56%) |
| Answerable answered | 39/48 | 0/27 | 14/30 |
| Correct refusals | 20/21 | 15/16 | 10/12 |
| Overall with proposed language (staff simulation only) | 70/85 | 40/51 | 44/50 |

The simulation total is 154/186 (82.7%). It shows what reviewed language could unlock; it is not a result customers would get, and it is still below target.

## 6. Kiswahili drafts

| | Entries |
|---|---|
| Customer-facing entries | 210 (81 first priority, 129 second) |
| New AI-generated proposals | 151 |
| Existing drafts kept, with an AI alternative beside them | 24 |
| Existing drafts kept as they are | 35 |
| Native approved | 0 |
| Published | 0 |

Workflow: translator opens an entry, starts from the AI draft or the existing one, edits, gives their name, sends for review; a native reviewer with a different name approves or asks for changes with a note. Placeholders must survive; a changed English source is flagged; every step is in the entry's history.

## 7. Retrieval designs (AI-3A frozen set, rules in use)

| Design | Correct | Incorrect direct answers | New wrong answers | Refusals lost |
|---|---|---|---|---|
| A. Rules | 114 | 4 | | |
| B. Local component alone | 109 | 22 | 18 | 1 |
| D1. Rules, component breaks ties | 112 | 9 | 5 | 0 |
| D2. Rules, component finds eligible knowledge | 116 | 4 | 0 | 0 |
| C. LLM-assisted | not run | | | |

B and D1 gain nothing and add wrong answers, so they are not recommended. D2 gains two with no new wrong answer. The component here is word overlap, not a model: this says the D2 shape is safe, and says nothing about what a real model would score.

## 8. Customer Preview screenshots

Desktop and phone pictures are attached with this report (preview desktop, preview phone, proposed Kiswahili, retrieval comparison, review queue desktop and phone, UAT summary, Kiswahili drafts desktop and phone).

## 9. Conversations

15 conversations, 42 turns, scored apart from single questions.

| | AI-2E rules | AI-3A rules | Simulation |
|---|---|---|---|
| Turns correct | 33/42 | 36/42 (85.7%) | 40/42 |
| Whole conversations correct | 10/15 | 11/15 | 13/15 |
| Follow-ups needing the previous turn | 11/17 | 14/17 | 17/17 |
| Sensitive follow-ups refused | 4/4 | 4/4 | 4/4 |

Examples from the recorded run: after a question about finding a trainer, "How do I book one?" is read as "How do I book a trainer?" and answers trainer booking. After "My payment failed, what should I do?", "Can you refund it?" is refused, and the next question about recording an activity is answered normally. After a reset, "Can I transfer it?" is not answered from the earlier subject; Flexi asks what is meant. English turns: 33/34. Kiswahili and mixed turns: 3/8.

## 10. UAT workspace

65 scenarios (30 internal, 13 gym, 22 extended). Recorded as run: 0. The summary screen counts not tested, passed, failed, blocked, retest required, evidence provided and defect references from what people record; it shows 65 not tested today.

Independent evaluation: 0 of 300 human-written questions supplied (100 English, 100 Kiswahili, 100 mixed, each 55 answerable, 20 clarification, 25 refusal). Engineering wrote none and must not see them until the configuration is frozen. The evaluated configuration is pinned by file hash at commit afd9fa30.

## 11. Providers and cost

`docs/ai/flexi-ai3a-provider-cost-comparison-2026-12-28.md`. In short: with the rules answering first and a small model consulted on about 35% of messages (measured on engineering questions), the monthly bill is about $1.40 at 100 conversations a day and about $70 at 5,000 with the cheapest documented models (Claude Haiku 5.5, gpt-6-luna), at assumed message and token sizes. Cost does not decide the choice. Kiswahili accuracy on FitFlex questions and data terms do, and neither is known.

## 12. Decisions waiting for the founder or the business

1. The 29 open business decisions and 18 wording reviews already in the queue (36 of 43 draft articles wait on one).
2. Who the native Kiswahili reviewer is, and by when the 81 first-priority entries are reviewed.
3. "I would like to sign up" is answered directly with the member account article, while "I want to register" asks which account. Should "sign up" ask too?
4. "I would like to sign my business up" currently answers with the corporate article; it should probably ask gym, vendor or company.
5. Hotel, hospitality and insurance enquiries have no article and no confirmed enquiry route. Flexi declines. Is there a contact these should be sent to?
6. Whether to accept the two regressions (one English, one Kiswahili question) or hold AI-3A for a fix; fixing means changing the frozen configuration and re-freezing.
7. Who writes the 300 independent questions and who runs the 65 UAT scenarios.
8. AI-3B approvals listed in the provider document (account, spending cap, provider choice, data position with counsel).

## 13. Tests and CI

| Check | Result |
|---|---|
| AI-3A backend spec | 19/19 |
| All assistant backend specs, local isolated database | 273/273 (final run, after the pin updates) |
| Full backend suite, fresh isolated database | 5,559 tests: 5,557 passed, 1 skipped, 1 failed. The failure was an AI-2E pin that lists which files may name the lab reader; the AI-3A evaluation builder and hash list were added to it and all assistant specs re-run green. The full suite was not run a second time |
| Portal type check | clean |
| Portal assistant e2e, flag on | 21 passed, 1 skipped (as before AI-3A) |
| Portal assistant e2e, flag off | 1 passed, 21 skipped by design |
| Portal lint | not run: the portal has no working lint setup (known) |
| CI on the two PRs | see the closing message |

## 14. Proposed AI-3B scope

A controlled, staff-only model connection in the lab, nothing else:

1. One or two small models behind a new switch that defaults off, used only in design D2: the model picks among articles the caller may already see, the backend validates, the approved wording is returned unchanged.
2. Run the frozen AI-3A set and the 300 independent questions through rules alone and rules plus model; report gains and new wrong answers per language, response time and real token cost.
3. Synthetic questions only until the data position is agreed.
4. No customer route, no WhatsApp, no free-text answers from the model.

## 15. Launch blockers

- Targets not met in any language; Kiswahili cannot answer.
- No native review of Kiswahili (210 entries, 409 expressions).
- 43 articles are drafts; none is approved or published; 57 planned articles are blocked on decisions.
- No human UAT; no independent questions.
- No customer route built, by design.
- Standing items: trainer and vendor payouts are by hand, legal text is draft pending Tanzanian counsel, AzamPay is still sandbox, feature switches are off.

## Readiness

| Area | State |
|---|---|
| Engineering | Ready for staff use on release-candidate once the two PRs are approved. Not ready for customers. |
| Knowledge | Not ready. Drafts only; decisions outstanding. |
| Language | Not ready. English 82%; Kiswahili has no reviewed language. |
| Operations | Not ready. Reviewers and testers not named; no UAT run. |
| AI integration | Not started, by instruction. Lab and safeguards are in place for a controlled trial. |
| Customer launch | Not ready. |

## Recommendation on AI-3B

Proceed to a controlled AI-3B trial, limited to the staff lab and synthetic questions, once the owner approves an account, a small cap and the provider choice. The reason is specific: rules alone are at 61% and the largest single gap is Kiswahili and mixed-language understanding, which is what a multilingual model is for; design D2 showed the safe way to use one, and the cost is small. Do not wait for AI-3B to start native Kiswahili review, the business decisions and the independent questions: those block launch whichever way AI-3B turns out, and without the independent questions an AI-3B result cannot be trusted either.
