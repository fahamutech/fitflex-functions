# Flexi AI-3B.1 · completion report

_2026-12-28. Engineering report. Every evaluation figure is on synthetic questions written by the implementing engineer. No AI provider was called. External expenditure: **USD 0**._

## Owner decision summary

| # | Decision needed | Why |
|---|---|---|
| 1 | **Review and merge the AI-3B.1 pull requests** (backend and portal, into release-candidate) | Not merged: the brief asks for separate approval |
| 2 | **AI-3B.2 trial: yes or no.** If yes: provider(s), exact model, whose account, the request limit, the spending cap, the environment | Nothing is sent until each is given. USD 10 is still only a proposal |
| 3 | **Approve what a trial would send**: the synthetic collection (hash `f0e784cc…04b3`), which contains the headings of the 43 unapproved draft articles, or ask for neutral stand-in headings | The headings are FitFlex drafts nobody has approved for release |
| 4 | **Partnership routes**: a partnerships contact; what Flexi may say to hotels, insurers, event organisers and equipment suppliers (BP-1 to BP-5) | No approved source exists. Flexi says so and points to support |
| 5 | **Three alternative questions on the `create-account` draft** now ask "which journey?" by your decision. Remove or reword them (BP-7) | They count as three misses until changed |
| 6 | **Native Kiswahili reviewer(s)**, including a second opinion on `kujiunga` / `kujisajili` | 0 Kiswahili entries and 0 of 409 expressions are approved |
| 7 | **Who collects the 300 independent questions and the 150 holdout**, and who runs the 65 UAT scenarios | 0 of 300 supplied; 0 of 65 run |
| 8 | **Tester access**: keep testing on your Mac, or approve a "knowledge tester" role in the UAT sign-in tooling (UAT-1) | Touches sign-in tooling, so not done unasked |

Targets are **not met** (English 96% overall on the new set; Kiswahili 25%; mixed 53%). The quality thresholds are unchanged.

## 1. AI-3A corrections and merge evidence

- Both recorded regressions (`ai3a.en.natural.08`, `ai3a.sw.natural.05`) were corrected by general rules, not by naming the questions. The original evaluation `ai3a-v1` (results, configuration hash) is preserved; the correction is `ai3a-v2`. Specs pin the v1 and v2 files by hash.
- The AI-3A migration and all 13 staff endpoints were reviewed for permissions, isolation and compatibility.
- Full backend regression on a fresh isolated database before merging: 5,560 tests, 5,559 passed, 0 failed, 1 skipped.
- **functions#517 merged into release-candidate** (`b301a14`), CI green.
- **portal#394 merged into release-candidate** (`f7e5be0`) after all six checks passed against the merged backend; the merge commit's tree is identical to the tested head. Plain merges; no branch protection exists to bypass. Nothing went to main. Nothing was deployed.

## 2. AI-3B.1 pull requests

Branch `feat/flexi-ai3b1-controlled-llm-1228` in both repositories (the same name, so portal CI pairs them). See the PR links in the chat message that accompanies this report. **Not merged.**

Called out for review:

- Six new staff endpoints (58 in all) and one migration (`AssistantModelUsage`: provider, model, token counts, cost, decision name, article keys, a hash of the question; never the question).
- `query-understanding.mjs`: a negator before a phrase-matched action is read as a reported failure.
- The model layer uses the platform's built-in `fetch`. No SDK and no new dependency.
- AI-generated Kiswahili: 41 new draft entries (journey names, partnership sentences, the preview's controls), all marked unreviewed; customer copy stays a marked placeholder. The safety screen holds Kiswahili word stems used only to **stop** a message being sent.
- Three stored alternative questions change outcome by owner decision (item 5 above).
- No change to `src/auth/*`, pricing, payouts, check-in or any existing endpoint signature. No customer route.

## 3–5. Preview screenshots

Eight screenshots accompany this report: organisation enquiry (desktop), Kiswahili (desktop), full screen with staff diagnostics (desktop), phone first screen, phone full screen, phone full screen in Kiswahili, the translation dashboard, the model connector (shut).

What changed in the preview:

- One compact amber staff strip replaces the stacked banners. It always says STAFF SIMULATION and which knowledge is in use (for example "DRAFT knowledge, treated as approved"). The longer explanation is behind "About this preview".
- Full-screen preview with Escape to leave and keyboard focus kept inside. On a phone the conversation, its starters and the message box are on the first screen; settings start closed.
- Six starting roles: guest, gym member, gym owner, personal trainer, vendor, organisation enquiry.
- Journey choices as buttons; "Read more" on long articles; a support handover card; helpful / not helpful; start again.
- Diagnostics in a separate staff-only panel (beside the chat on a wide screen, under it on a phone).
- Everything inside the chat follows the preview language (English or Kiswahili draft). The staff strip, settings and diagnostics follow the portal's own language. Changing the customer's language keeps the conversation; changing the role or the knowledge restarts it.

## 6. Corrected evaluation reporting

One calculation source (`evaluation-metrics.mjs`) now feeds every report and the dashboard. "Incorrect direct answers" covers every kind (wrong article, guessed, clarification was required, refusal was required, irrelevant article, unsupported commercial guidance), each counted once.

New frozen set (86 questions, written and committed before any rule change):

| | Rules before AI-3B | Rules now | With proposed Kiswahili (simulation) |
|---|---|---|---|
| Overall | 37/86 | **62/86 (72%)** | 76/86 |
| English | 27/51 | 49/51 (96%) | 49/51 |
| Kiswahili | 6/20 | 5/20 (25%) | 14/20 |
| Mixed | 4/15 | 8/15 (53%) | 13/15 |
| Incorrect direct answers | 12 | **1** | 1 |
| Direct-answer precision | 55.5% | 95.2% | 96.4% |

- Direct answers 21, correct 20, **incorrect 1**. The one: "Naonaje nani ame-check in gym yangu?" answered with the member check-in article.
- Answerable-question recall 20/33. Incorrect refusals 15 (12 Kiswahili). Clarifications 26: 21 relevant, 5 irrelevant; 6 unnecessary.
- Conversation turns 24/27 (before: 5/27).
- **One regression, reported (it is why Kiswahili reads 6 → 5):** `ai3b.sw.confusion.01` "Check-in inafanyaje kazi?" was answered before and is now offered as a choice, because a sentence the rules mostly cannot read is no longer answered on one shared word. It is correct again in the proposed-language simulation.
- Earlier sets, same rules: AI-3A frozen set 122/186 (+8, −0); stored questions 43/43; stored alternatives 129/132 (−3 by owner decision).

Full tables by persona and language: `flexi-ai3b-evaluation-2026-12-28.md`.

## 7. Registration and partnership behaviour

- "I want to register", "I would like to sign up", "How do I join?" with no account type: asks which of five journeys. With the proposed Kiswahili switched on (simulation), "Nataka kujiunga" and "Nataka kujisajili" do the same; without it they are not understood, because no Kiswahili is approved.
- Intention stated ("register as a personal trainer"): answered, no extra question.
- "I want to register my business": asks which of six kinds. A business is not assumed to be corporate wellness.
- Hotel, insurer, equipment supplier, other partnership: "no approved information", and the support page. No invented route, contact, price or promise.
- Confusions handled: a failed visit is not answered with check-in instructions; a payment problem is not answered with an explanation; an owner's attendance question goes to the owner article when asked by an owner.
- Proposal and one evidence-backed draft article: `flexi-ai3b-business-partnerships-proposal-2026-12-28.md`.

Known weaknesses, not hidden: the Kiswahili owner-attendance question above; the same question from someone who is not an owner gets the member article; "How do I get verified?" from a trainer offers the wrong choices.

## 8. Translation inventory reconciliation

Live counts match the expected baseline: **210 entries; 81 P1; 129 P2; 151 originally missing; 59 existing drafts; 24 with an AI alternative; 35 kept unchanged; 0 native approvals on real knowledge; 0 published real knowledge.**

- AI-3B added 41 entries, listed apart (251 in the drafts screen). The workbook count is unchanged.
- The dashboard shows six separate figures: historical inventory, current drafts, awaiting native review, approved by a person, published customer wording, synthetic demonstrations. Synthetic approvals are never added to readiness.
- Six categories are approved separately: response wording, article translations, customer interface, customer expressions, synonyms, intent mappings. A spec approves one entry through the ordinary steps and checks that nothing else moves.
- All 409 expressions remain individually traceable; none is in use.
- Engineering review of 251 entries: 28 with a finding (19 length, 6 English screen label, 2 glossary), 5 suggested alternatives. **Human drafts changed: 0. Approved: 0.** `flexi-ai3b-kiswahili-review-2026-12-28.md`.

## 9–10. Provider-independent integration and mocked evidence

- One layer, two adapters (OpenAI `gpt-6-luna`, Anthropic `claude-haiku-5-5`); identifiers, endpoints, structured-output mechanisms and prices read from official documentation on 2026-12-28.
- The model may return only `select_article`, `clarify` or `no_match`, checked against a strict schema and the actual eligible candidates. It never writes the answer: the stored wording is returned after the rules re-check eligibility.
- Twelve gates in order (one of them the kill switch), all shut by default; timeout; bounded retries; rate limit; token limits; request limit and combined spending cap enforced in the database before sending; audit records without the question.
- Evidence is from local fixtures and mocked provider replies only (`specs/assistant-ai3b-llm.specs.mjs`, `specs/assistant-ai3b-workspace.specs.mjs`); the totals are in section 12.

## 11. Candidate retrieval coverage

272 synthetic questions, 43 draft articles as if approved.

| | A · rules | B · + proposed language (simulation) | C · OpenAI | D · Anthropic |
|---|---|---|---|---|
| Overall | 184/272 (67.6%) | 236/272 (86.7%) | not run | not run |
| Incorrect direct answers | 3 | 1 | not run | not run |

- 59 messages (21.6%) would reach a provider; 44 of them Kiswahili.
- Of the answerable questions the rules did not answer: the right article **is** among the candidates a model would see for 34, is **not** for 0, and for 28 the model would not be consulted at all. So a model could add at most 34 (a ceiling, not a result), and the 28 need reviewed language or knowledge, not a model.
- Six messages that should be refused would still be sent (off-topic, and Kiswahili the rules cannot read). Whether a model then wrongly picks an article is the first thing a trial must measure.
- Projected cost of one full run on both providers: under USD 0.04.

## 12. Safety and failure results

Checks run on the finished code:

| Check | Result |
|---|---|
| Complete backend suite, fresh isolated database (`fitflex_ci_flexi_ai3b1_full`) | 5,586 tests: 5,585 passed, 0 failed, 1 skipped |
| Portal type-check | clean |
| Portal assistant browser suite, flag on, against this backend | 23 passed, 1 skipped (the flag-off test) |
| Portal assistant browser suite, flag off | 1 passed, 23 skipped |
| Real provider requests | 0 |

Not run locally: the portal's other browser suites (they run in CI on the PR). Not done: any check on a real phone.

Covered by specs, all against fixtures: eligibility bypass; restricted and unpublished articles; "ignore your rules"; malformed, unknown and ineligible model output; prompt and admin leakage; cross-session context; sensitive enquiries (never sent, English and Kiswahili); personal data in a payload (refused); provider outage and timeout; budget and request-limit exhaustion; expired and withdrawn knowledge; a product switched off mid-conversation. With the connector off, replies are identical to the rules alone.

## 13. Internal UAT access

`flexi-ai3b-owner-uat-session-2026-12-28.md`: a 22-step owner session and two access routes. **No UAT has been run.**

## 14. Remaining business decisions

The eight at the top, plus BP-1 to BP-8 and UAT-1 to UAT-3 in the documents named.

## 15. Steps and approvals for AI-3B.2

`flexi-ai3b-model-trial-configuration-2026-12-28.md` §5: provider(s); model identifiers; account; credential configuration (never in chat or the repository); the synthetic payload hash; maximum request count; combined spending cap; trial environment. Also: whether to add the providers' SDKs, and each provider's data-retention terms.

**Ready for a trial:** the connector, both adapters, the gates, the ledger, the lab screen, the comparison generator (it fills columns C and D from real runs), the frozen question set.
**Outstanding:** every approval above; the unverified OpenAI details (error shape, header names) to confirm on the first request; a decision on the six refusal-expected messages.

## 16. External expenditure

**USD 0.** No account was created, no credential was requested or stored, no request left this machine for any AI provider.

## Standing reminders

Trainer and vendor payouts are still made by hand. Legal texts are drafts pending Tanzanian counsel. AzamPay is in sandbox. Every Flexi flag is off; nothing is on main or deployed. All Kiswahili is draft pending native review.
