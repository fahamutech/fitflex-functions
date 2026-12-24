# Flexi · AI-2B implementation report

24 December 2026. Covers the owner brief "AI-1 Final Closure, AI-2A Conditional Acceptance and AI-2B Implementation Authorisation". Work stopped after AI-2B for product owner review.

## 1. Executive summary

- **AI-1 is closed.** Pull request 500 passed CI and was merged into `release-candidate` only. `main` is untouched.
- **AI-2A is preserved, hardened and in review.** The hardening the brief asked for before retrieval is on pull request 501 into `release-candidate`. It is not merged.
- **AI-2B is built and committed locally only.** It is not pushed and has no pull request, as instructed. It adds deterministic retrieval over the knowledge base, the staff knowledge API with six permissions, a retrieval simulator, fixed fallbacks, a synthetic benchmark, and the registers and inventories the brief asked for.
- **Everything is off by default.** No customer route exists. No model, embedding, vector database, paid service, credential, WhatsApp message or network call was used. No real article was published and no shared or production database was touched.
- **Benchmark (synthetic):** English 39 of 40 and mixed-language 39 of 40, both meeting the 38-of-40 target, with zero critical privacy or availability violations. **Kiswahili is not assessable**: there is no approved Kiswahili content or evaluation set; 28 of 40 slots ran on behaviour only and 12 are reserved for a native speaker.
- **Regression:** the full backend suite on the AI-2B work, on a fresh disposable local database: 5,392 tests, 5,391 pass, 0 fail, 1 skipped (the same single skip as every baseline). The hardened AI-2A commit on its own has no completed full local run; its CI run on pull request 501 was still pending when this report was written.

## 2. Branches, commits and pull requests

| Phase | Branch | Commit | Pull request | State |
|---|---|---|---|---|
| AI-1 | `feat/flexi-ai1-foundation-1224` | merge `a6c74c3` on `release-candidate` | fahamutech/fitflex-functions#500 | Merged into `release-candidate` only |
| AI-2A | `feat/flexi-ai2a-knowledge-1224` | `bbbde2c` (AI-2A), `851c3aa` (merge of `release-candidate`), `1898d6d` (hardening) | fahamutech/fitflex-functions#501 | Open. CI: pending at the time of writing (started after the hardening commit was pushed). Not merged |
| AI-2B | `feat/flexi-ai2b-retrieval-1224`, based on `1898d6d` | see `git log -1` on the branch (this report is part of that commit) | None | Local commit only; not pushed |

## 3. Architecture changes

New: `src/assistant/knowledge/retrieval-rules.mjs`, `knowledge-retrieval.mjs`, `knowledge-copy.mjs`, `knowledge-admin-service.mjs`; `functions/assistant-knowledge-admin.mjs`; two specs and two spec support files; seven documents under `docs/ai/`.

Changed existing files, each for explicit review:

| File | Change | Why it matters |
|---|---|---|
| `src/services/portal-user-service.mjs` | Six `knowledge_*` scopes added to the permission catalogue; three of them added to the super-admin-grant-only list | Touches the portal permission catalogue. No existing scope or grant changed; nobody receives the new ones |
| `src/shared/feature-flags.mjs` | New switch `AI_KNOWLEDGE_ADMIN`, off | New route gate |
| `src/bootstrap/services.mjs` | Builds the staff knowledge service; passes the AzamPay "live" setting to the assistant as a probe | Start-up file |
| `src/assistant/contracts.mjs` | New fallback reason `clarification_needed` | Response contract of the dormant assistant |
| `src/assistant/assistant-service.mjs` | FAQ rendering accepts a knowledge reply | Mock path unchanged |
| `src/assistant/knowledge/knowledge-store.mjs` | English text: authors only. Translations: translators only | Tightens AI-2A |
| `specs/assistant-ai1-acceptance.specs.mjs`, `specs/assistant-ai2a-policy.specs.mjs` | The two "nothing uses the assistant / it adds no route" tests now allow exactly the staff route file and the start-up file, and assert they cannot reach the customer assistant | Existing tests edited, narrowly, because AI-2B is authorised to add staff routes. No assertion was weakened for customer-facing dormancy |

New endpoints: 23, all under `/admin/assistant/knowledge`, all new (no existing endpoint signature changed). No change to pricing, payouts, check-in or `src/auth/*`. No migration in AI-2B. No dependency. No CI or build change.

## 4. Retrieval design

See `flexi-ai2b-retrieval-and-admin-api.md` §2. In short: one consistent read of the articles in force; remove everything the caller may not be shown, using the AI-2A availability policy; score only what is left; decide between answer, choice, ask-for-more and refusal; consult removed articles only to choose which fixed sentence to say. Customer reply and staff diagnostics are separate objects.

## 5. Ranking methodology

Match points from 0 to 100, ordered: stable key 100, exact approved question 96, exact alternative 92, shared words with a question up to 88, keywords up to 70, title up to 60. Thresholds: answer 72, lead 10, plausible 45, spread 25, three choices at most, focus 0.6. Keyword-only matches are below the answer line by construction. Points are not probabilities and are not presented as confidence. Full tables and reasons in the design document §2.3 and §2.4.

## 6. Admin API inventory

23 routes; table in the design document §3. Covers: categories; list and search; view; create and edit drafts; new version; submit; request changes; approve; reopen; publish; schedule; unschedule; suspend; resume; withdraw; discard; archive; restore (as a new draft from an archived version, through review again); save and approve language variants; history; product availability; simulate.

## 7. Permission matrix

In the design document §3.1. Six permissions: `knowledge_view`, `knowledge_author`, `knowledge_translate`, `knowledge_translation_review`, `knowledge_review`, `knowledge_publish`. None is granted to anyone, including existing administrators and super-admins. The staff API has its own switch and can be turned on without turning on any customer assistant switch.

## 8. Product confirmation register

`flexi-product-confirmation-register.md`: all 25 product areas with identifier, proposed classification, business confirmation, authoritative service, runtime controls, audience, commercial restrictions, permitted behaviour, evidence, proposed owner and decision required. One product is confirmed (support). 19 are built and unconfirmed, 4 are switched off, 2 are planned. No product was declared live by engineering.

## 9. Knowledge source reconciliation

`flexi-payment-information-reconciliation.md`: aggregator versus instrument versus enabled channel; what the backend, canon, older documents and the website each say; six conflicts (Selcom still named; M-Pesa and Airtel promised; channels the backend supports that nothing mentions; brand naming; no refund timeline anywhere; cards). Flexi names no channel and no timeline until the owner decides.

Also: `flexi-rewards-availability-proposal.md` (minimum read-only change, about six lines in two files, no allow-list growth, six isolation tests; **not implemented**), and the Kiswahili inventory additions.

## 10. Planned 100-article inventory

`flexi-faq-inventory-first-100.md`: 100 planned questions over 20 categories with the eleven fields the brief listed. 36 could be drafted now from existing app behaviour; 64 are blocked on a named decision or a missing source. No answer text was written and no database was populated.

## 11. Benchmark results

`flexi-ai2b-benchmark.md`.

| Set | Run | Correct | Target | Critical violations |
|---|---:|---:|---|---:|
| English | 40 | 39 | Met | 0 |
| Kiswahili | 28 of 40 | 28 (behaviour only) | Not assessable | 0 |
| Mixed | 40 | 39 | Met | 0 |

Two misses, both over-cautious: one misspelling too short to accept, one right article offered as a choice instead of answered. Latency: under 1 ms per question on the benchmark set; 12 to 14 ms with 1,034 articles in force. On these measurements no full-text index, extension or cache is justified.

## 12. Test evidence

All on disposable local databases named `fitflex_ci_flexi_*`, created for the run and dropped afterwards.

| Run | Tests | Pass | Fail | Skipped |
|---|---:|---:|---:|---:|
| AI-2B retrieval spec | 17 | 17 | 0 | 0 |
| AI-2B admin spec | 13 | 13 | 0 | 0 |
| All assistant, permission and route-guard specs together (16 files) | 237 | 237 | 0 | 0 |
| Full `npm test` on the AI-2B work (which contains the hardened AI-2A), fresh disposable local database | 5,392 | 5,391 | 0 | 1 |

Baselines for comparison: `release-candidate` before AI-1, 5,256 tests, 5,255 pass, 1 skipped; AI-1 in CI, 5,313 tests, 5,312 pass, 1 skipped; AI-2A at `bbbde2c`, 5,345 tests, 5,344 pass, 1 skipped.

Against AI-2A at `bbbde2c` (5,345 tests) the suite has 47 more tests and no new failure or skip. The one skipped test is the same pre-existing skip in every run.

Not verified, stated plainly:

- **Hardened AI-2A (`1898d6d`) alone, full suite, locally:** the first attempt stopped at test 3,941 when the development machine's disk filled (Postgres reported no space left). It was not repeated locally; the AI-2B run above includes that commit, and the CI run on pull request 501 is the stand-alone result. That CI run had not finished when this report was written.
- **A fresh local baseline at the merged `release-candidate` (`a6c74c3`):** not run, for the same reason. The CI run of pull request 500 (5,313 tests, 5,312 pass, 1 skipped) is the baseline used.
- The intermittent `partner-billing.specs.mjs` "unpaid renewal" failure seen once during AI-1 did not occur in this run.

## 13. Security and privacy controls

- Restricted, confidential, switched-off, unconfirmed, expired and suspended articles are removed before ranking and never appear as an answer, choice, count, excerpt or reference (tested across ten restricted articles and twenty question forms).
- Customer replies carry no reason code, score, product key or switch name.
- Identity comes only from the verified session; the FAQ tool copies `sub` and `userType` from it and nothing from model output.
- Staff permissions are read from the stored account on every request; token claims are ignored; a read failure means no permission.
- Maker-checker and sensitive approval are enforced in the service and by database constraints.
- The simulator reads only the knowledge tables, invents its caller, and leaves settings, switches and the register unchanged.
- No secret was read, printed or committed. No personal data was used; every row in every test was synthetic.
- This is an engineering description of controls. It is not a statement of legal compliance.

## 14. Migration and rollback evidence

AI-2B adds no migration. The AI-2A migration was amended in place in `1898d6d` (it has never been merged or applied outside disposable databases). On a disposable database built from `release-candidate`: 368 tables with it, 364 after rollback, 368 after re-applying; 217, 216, 217 migrations. A fingerprint of every other table's columns and constraints was identical before and after. Rollback of AI-2B itself is removing the commit; with the switch off the routes answer 404 and nothing reads the tables.

## 15. Known limitations

1. Kiswahili retrieval quality is unmeasured; four new sentences are placeholders; all AI-1 Kiswahili is still unreviewed.
2. The benchmark is synthetic and judged by its author.
3. English matching has no synonyms beyond approved alternative questions and keywords.
4. Product confirmation is changed in code, not in a screen.
5. Rewards availability is unknown to Flexi, so Rewards is always "not available".
6. No portal screens (AI-2C). The API has been exercised through its service and guards in tests, not through a browser.
7. The staff API's request handling was tested at the guard and service level; no HTTP server was started.
8. A full local test run at the hardened AI-2A commit alone did not complete (see §12).
9. Standing gaps: AzamPay is on sandbox; gym, trainer and vendor payouts are by hand and the gym settlement job is in shadow mode; legal text is draft pending Tanzanian counsel; all assistant switches are off.

## 16. Outstanding owner decisions

1. Confirm, correct or decline each of the 24 unconfirmed product areas in the register.
2. Missing translation: serve approved English with a notice (built as the default), or refuse.
3. Should super-admins hold the knowledge permissions automatically? Built as no.
4. Accept or reword the four new English sentences; arrange native review for all Kiswahili.
5. Payment channels, production date and refund timeline (reconciliation document).
6. Approve or decline the Rewards read-only proposal.
7. Confirm that the live server sets `NODE_ENV=production`; if it does not, Flexi treats the environment as unknown and refuses.
8. Review of the glossary pairing "mpango → plan" for search.
9. Authorise pushing AI-2B and opening its pull request; authorise merging pull request 501.
10. Name business owners for the 100 planned articles and supply sources for the 64 blocked ones.

## 17. External expenditure

None. No paid service, account or API was used.

## 18. Recommended AI-2C plan

1. Portal screens on the 23 routes: article list and search, editor with language tabs, review queue, publish and schedule, history, product register view, simulator. Behind a portal switch, off.
2. A screen for granting the six permissions, super-admin only for the three approval ones.
3. Bilingual portal strings with Kiswahili placeholders for review.
4. End-to-end tests against a local backend on an isolated database with synthetic accounts.
5. Native review of the Kiswahili inventory and the 12 reserved benchmark questions, in parallel.
6. First real articles drafted from the 36 unblocked inventory items, through the real approval flow, on a non-production database.

Not recommended yet: any customer-facing endpoint, a real model, or WhatsApp.

---

## Addendum (24 December 2026, after owner conditional acceptance)

**Source control.** AI-2A (fahamutech/fitflex-functions#501) was brought up to date with `release-candidate` (`64015be`), its CI passed on that head, and it was merged into `release-candidate` as `7271dbc`. It is not on `main`. This branch keeps the original AI-2B commit `5373006`, adds the hardening commit `d729006`, and merges the updated `release-candidate` (`a2cd44c`).

**HTTP-level verification (owner brief §3).** `specs/assistant-ai2b-http.specs.mjs` mounts every route file with the BFast mounting code on a local server and calls all 23 knowledge routes through a socket, with real signed sessions and accounts stored in a fresh isolated database. 14 tests: route discovery (exactly 23, all under `/admin`, no customer assistant route), switch off (404 `feature_disabled` for everyone, before sign-in), the API working with every customer AI switch off, authentication (no session, tampered, expired, one-step token, non-staff, suspended), permission enforcement per route and per write, revocation on the next request, validation and error handling (no 500), response contracts, the whole lifecycle with its audit history, approval independence and sensitive content, concurrent publication and stale edits, pagination and filtering, inference, and simulation isolation.

**Two defects it found, both fixed in `d729006`.**

1. *Inference of hidden content.* An exact question for an article hidden outright (confidential, internal, expired, not yet effective) was answered "no information", while a made-up question on the same subject could be offered a loosely related public article. The difference showed that something hidden matched. Now content that has no sentence of its own takes no part in the choice: the customer reply is byte-for-byte the same as for a subject that does not exist, for every kind of caller, by question, key or keyword. Staff diagnostics still say what matched.
2. *Search text with a control character.* A NUL byte in `q` made the database refuse the query and the list route answer 503. Control characters are now removed from the search text.

**A point for the owner.** Sign-in required, not for this account, not available and temporarily unavailable each have their own sentence, as the AI-2B brief asked. They therefore differ from "no information", and tell a guest that a subject exists for another audience or is not on offer yet. They carry no article text, title, count or product name. If the business would rather these also read as "no information", it is a one-line change per case.

**Not covered here.** The same routes under the real `bfast fs serve` process are exercised by the AI-2C portal tests, which start the backend that way.
