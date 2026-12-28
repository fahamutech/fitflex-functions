# Flexi · AI-2C implementation report: AI Assistant Management in the portal

24 December 2026. Covers the owner brief "AI-2A Final Closure, AI-2B Conditional Acceptance and AI-2C Administration Portal Implementation". Work stops here for owner review; AI-2D and AI-3 have not been started.

## 1. Executive summary

- **AI-2A is closed.** fitflex-functions PR #501 was merged into `release-candidate` (`7271dbc`) after its checks passed on a head that contained the current release candidate. Not merged to `main`.
- **AI-2B is in review.** The local commit `5373006` was kept, aligned with the release candidate, hardened and pushed. PR **fahamutech/fitflex-functions#502** is open into `release-candidate`, mergeable, CI green ("Run Backend Unit Tests": success, head `84ceeb6`). **Not merged**: it waits for owner approval.
- **AI-2C is built and committed locally in two branches, not pushed and with no PR**, as instructed: a staff module "AI Assistant" in the existing portal (overview, library, article editor, review and publication, translation centre, product register, testing playground, readiness, permissions and audit), and the small backend additions it needs.
- **Nothing customer-facing changed.** Every customer AI switch is off; there is still no customer chat route; no AI model, provider SDK, embedding or vector service exists in the code; no real customer record was read; nothing was deployed; `main` was not touched; the mobile app and the public website were not touched.
- **Evidence:** 13 browser tests covering the 25 required journeys pass against a real local backend on a disposable database, plus a flag-off test; 166 backend assistant and permission specs pass; 26 existing portal tests for the shared menu and users page pass; 53 screenshots.
- **Still true and worth repeating:** the knowledge base is empty of real articles (0 of 100 planned questions written); 24 of 25 product areas are commercially unconfirmed, so Flexi may say very little about them; all Kiswahili is pending native review; legal texts remain draft pending Tanzanian counsel; AzamPay is sandbox and payouts to gyms, trainers and vendors are made by hand.

## 2. Repository baselines

| Repository | `main` | `release-candidate` | Note |
|---|---|---|---|
| fitflex-functions | `299c2f7` | `7271dbc` | release candidate now contains AI-1 (#500) and AI-2A (#501) |
| fitflex-portal | not changed | `02e1881` | base of the AI-2C portal branch |
| fitflexmobile, parent repo, website | not changed | not changed | out of scope |

## 3. Branches, commits and pull requests

| Work | Repository | Branch | Commits | Pull request | CI |
|---|---|---|---|---|---|
| AI-2A | functions | `feat/flexi-ai2a-knowledge-1224` | head `64015be` | #501 **merged** into `release-candidate` as `7271dbc` | passed before merge |
| AI-2B | functions | `feat/flexi-ai2b-retrieval-1224` | `5373006` (original, preserved) → `d729006` (HTTP tests + 2 fixes) → `a2cd44c` (merge of release candidate) → `84ceeb6` (report addendum) | **#502 open**, mergeable, not merged | success |
| AI-2C backend | functions | `feat/flexi-ai2c-backend-1224` (from the AI-2B head) | `18bfdae` and the commit that carries this report | none (local only) | local only |
| AI-2C portal | portal | `feat/flexi-ai2c-portal-1224` (from `origin/release-candidate` `02e1881`) | `80c8ae5` | none (local only) | local only |

**Cross-repository dependency.** The portal module calls three routes that exist only on the AI-2C backend branch (`/overview`, `/readiness`, `/me`) and reads fields that branch adds to the list, article, product and simulation answers. Order when the owner approves: merge #502 → push and merge the AI-2C backend branch → push and merge the portal branch. The portal flag is off by default, so the portal branch is harmless on its own, but the module does not work against a backend without the AI-2C routes (it shows "This area is not available").

## 4. Owner decisions, as implemented

| Decision | What was done |
|---|---|
| 2.1 Confirmation levels | Five named levels (restricted, educational, discovery, personalised, transactional) are names for sets of the **existing six** capability permissions; there is no second authorisation system. A level only ever narrows; runtime switches, permissions, eligibility and commercial restrictions still refuse first. **No shipped product records a level and Support is still the only confirmed product.** The portal shows availability and confirmation as separate columns and is read-only. |
| 2.2 Language | Low-risk approved knowledge without approved Kiswahili: the approved English with a notice. Sensitive knowledge (payments, refunds, commissions, insurance, privacy, terms, contractual commitments, and anything not marked public): the approved text in the reader's language, or the support fallback. No translation is generated. A translation whose English changed is "out of date" and is not served. |
| 2.3 Permissions | Six explicit knowledge permissions in the existing Portal users screen. No preset includes them, no existing account received one, and administrators and super-admins get **no** access from their role. Only a super-admin can grant; the three approval permissions are never grantable by anyone else. Author ≠ reviewer, translator ≠ approver, and for sensitive content publisher ≠ author or reviewer are enforced by the server. |
| 2.4 Kiswahili | Everything stays `pending_native_review`. Consolidated inventory: `docs/ai/flexi-kiswahili-consolidated-review-inventory.md` (601 strings, with the proposed Uanachama / Kifurushi / Mpango wa mazoezi / Pasi distinction). The approved glossary was not changed. |
| 2.5 Payments | No restriction was relaxed. Website, payment integration and commercial configuration untouched. |
| 2.6 Rewards | `docs/ai/flexi-rewards-availability-proposal.md` is provided for review. Rewards isolation, its guard tests and its allow-list are untouched. |
| 2.7 Owners | The functional owners from the FAQ inventory are shown as "proposed owner". No person is assigned and no notification is sent. |

## 5. AI-2B hardening (checkpoint 2)

`specs/assistant-ai2b-http.specs.mjs` drives every staff route over a real socket with the project's own route and guard mounting, on a fresh isolated database: route discovery, request validation, response contracts, authentication, permission enforcement, revoked permissions, invalid and expired sessions, the switch off, the staff API working with customer AI off, pagination, filtering, error handling, concurrent updates, audit history, publication, sensitive-content approval and simulation isolation. 14 tests, all passing. Two defects were found and fixed in AI-2B:

1. A restricted article could be inferred because a hidden match changed the customer reply. Hidden-outright content can no longer change what a customer is told; staff diagnostics still show it.
2. A control character in the search text caused a server error; it is now stripped.

One point for the owner, by design and unchanged: "sign in first", "not for your role" and "not available" replies differ from "I have no information". They tell a caller that a topic exists, not what it says.

In AI-2C the same routes were exercised again through the browser against the backend started the normal way (`bfast fs serve`), which the socket harness does not do.

## 6. Implemented screens

One page, `/admin/assistant-knowledge`, in the existing portal shell, under "Trust and content". Flag `NEXT_PUBLIC_AI_KNOWLEDGE_ADMIN` (default off: the page is the not-found page, the menu has no entry and no request is made).

| # | Screen | What it does |
|---:|---|---|
| 1 | Overview | Counts by state, awaiting translation, awaiting native review, products awaiting confirmation, coverage by category, recent activity, upcoming expirations. Real articles, planned inventory and synthetic records are three separate blocks. "Usage figures: not available" is said in words; no figure is invented. |
| 2 | Library | Server-side search and filters (category, product, state, language status, audience, sensitivity, scheduled, expiring, real or synthetic), paging, filters kept in the address, Back returns to the same list. |
| 3 | Article editor | All required fields, draft saving, validation, unsaved-changes guard, plain-text customer preview (markup is shown as typed, never run), version picker, source information, review submission, and a clear message when someone else saved first (typing is kept). Approved text is locked; changing it creates a new version through the lifecycle. |
| 4 | Review and publish | Six queues (pending review, changes requested, translations awaiting review, approved awaiting publication, scheduled, sensitive awaiting an independent publisher). Version comparison, request changes with a reason, approve, publish, schedule, cancel schedule, suspend, resume, withdraw with a reason, restore as a new draft. Every step asks for confirmation; steps a person may not take are shown disabled with the reason. |
| 5 | Translation centre | English beside Kiswahili; missing, draft, pending native review, approved, out of date; placeholder check, singular/plural check, previous English, translation history. A person writes; a different person approves. Nothing is generated. |
| 6 | Products | Read-only register of the 25 product areas with five separate facts: implemented in code, technically enabled, commercially approved, eligibility, available to Flexi; plus switches, audience, restrictions, service, proposed owner, outstanding decision. There is no control that changes anything. |
| 7 | Test (playground) | Labelled "Knowledge simulation — no live AI model connected." Inputs: enquiry, language, synthetic role, signed in or not, product, pilot eligibility, entitlement, commercial availability, environment, simulated switches, assumed classification and confirmation level, expected outcome. Panels: A customer response, B retrieval diagnostics, C product and permission diagnostics, D expected and actual. Match points are shown as points out of 100 with the sentence "not a probability and not an AI confidence". |
| 8 | Readiness | The 100-question planning inventory, read from a generated data file: 100 planned, 36 ready to draft, 64 blocked, with missing decisions, sources, owners, sensitivity, category. Kept apart from articles; none of the 100 was written or published. |
| 9 | Permissions and audit | The six permissions in Portal users; per-article history of creation, editing, submission, review, approval, language approval, publication, scheduling, suspension, withdrawal and restoration with actor, time (East Africa Time), version and reason. |

Screenshots: 53 files, listed in section 11.

## 7. Administrative API coverage

Base `/admin/assistant/knowledge`, 26 routes, all behind `AI_KNOWLEDGE_ADMIN` (off: 404 `feature_disabled`), staff session, and a knowledge permission stored on the account.

| Route | Permission | Used by | Covered by |
|---|---|---|---|
| GET `/me` (new in AI-2C) | any knowledge permission | module frame | backend spec, browser |
| GET `/categories` | any | option lists | HTTP spec, browser |
| GET `/overview` (new) | any | overview | backend spec, browser |
| GET `/readiness` (new) | any | readiness, library owner column | backend spec, browser |
| GET `/articles` | any | library, queues, translation centre | HTTP spec, backend spec, browser |
| GET `/articles/:id`, `/articles/:id/history` | any | editor, history | HTTP spec, browser |
| POST `/articles`, POST `/articles/:id/versions`, PUT `/versions/:id` | author | editor | HTTP spec, browser |
| PUT `/versions/:id/translations/:locale` | author (English), translate (others) | editor, translation centre | HTTP spec, browser |
| POST `/versions/:id/translations/:locale/approve` | translation review, not the writer | editor, translation centre | HTTP spec, browser |
| POST `/versions/:id/submit`, `reopen`, `discard` | author | editor | HTTP spec, browser (submit) |
| POST `/versions/:id/request-changes`, `approve` | review, not the author | editor | HTTP spec, browser |
| POST `/versions/:id/publish`, `schedule`, `unschedule`, `suspend`, `resume`, `withdraw`, `archive` | publish (sensitive: a third person) | editor | HTTP spec, browser (publish, schedule, suspend, resume, withdraw) |
| GET `/products` | any | product register | HTTP spec, backend spec, browser |
| POST `/simulate` | any | playground | HTTP spec, backend spec, browser |

AI-2C backend additions (dormant, staff only): confirmation levels; the own-language rule for sensitive knowledge; richer list rows and filters; `/overview`, `/readiness`, `/me`; richer product rows; a staff-only `subject` block in a simulation (source, product standing under the request's assumptions, language progress), which is never part of the customer reply; the planning data files and their generator (`src/assistant/planning/`).

## 8. Permission matrix

| Person | Menu entry | Open the module | Read | Write articles | Write translations | Approve language | Review | Publish |
|---|---|---|---|---|---|---|---|---|
| Not staff, or not signed in | no | no (401/403) | no | no | no | no | no | no |
| Administrator without a knowledge permission | no | no: sent away; server 403 | no | no | no | no | no | no |
| Super-admin without a knowledge permission | no | "no access" page; only `/me` is asked | no | no | no | no | no | no |
| `knowledge_view` | yes | yes | yes | no | no | no | no | no |
| `knowledge_author` | yes | yes | yes | yes | English only | no | no | no |
| `knowledge_translate` | yes | yes | yes | no | yes | no | no | no |
| `knowledge_translation_review` | yes | yes | yes | no | no | yes, not own text | no | no |
| `knowledge_review` | yes | yes | yes | no | no | no | yes, not own article | no |
| `knowledge_publish` | yes | yes | yes | no | no | no | no | yes; sensitive content only if neither author nor reviewer |

Granting: super-admins only, in Portal users. Staff with the `users` permission see no way to add a person or change permissions, and the server refused them in every attempt tried (own account and another account). The server reads permissions from the stored account at each request, never from the token.

## 9. Local testing and demonstration procedure

Synthetic data only. Nothing here is reachable from outside this computer.

1. Two checkouts: fitflex-functions on `feat/flexi-ai2c-backend-1224`, fitflex-portal on `feat/flexi-ai2c-portal-1224` (on this machine: `.wt-fn-flexi-ai2c-1224` and `.wt-portal-flexi-ai2c-1224`).
2. Automated run, which also creates the eight synthetic accounts and the demonstration articles, from the portal checkout:

   ```bash
   FITFLEX_FUNCTIONS_DIR=<functions checkout> FITFLEX_E2E_DATABASE_URL=postgresql://localhost:5432/fitflex_e2e_flexi_ai2c AK_SHOTS=<folder> npx playwright test --config playwright.assistant-knowledge.config.ts
   ```

   The configuration refuses any database not named `fitflex_ci_*` or `fitflex_e2e_*` on localhost, starts the backend with `AI_KNOWLEDGE_ADMIN=true` and the customer AI switches forced off, and starts the portal with the flag on.
3. To look at it by hand afterwards: start the backend from the functions checkout with the same environment as the configuration file (`FITFLEX_USE_CI_DB=1`, `DATABASE_URL_CI` and `DATABASE_URL` set to that test database, `AI_KNOWLEDGE_ADMIN=true`, `VERIFICATION_EMAIL_PROVIDER=fake`) using `bfast fs serve --port 4390 --static`; start the portal with `NEXT_PUBLIC_API_BASE=http://localhost:4390 NEXT_PUBLIC_AI_KNOWLEDGE_ADMIN=true npx next dev -p 4391`; open `http://localhost:4391/admin/assistant-knowledge`. Sign-in for the synthetic accounts is by a locally signed test session, as the test file does (`signIn`); they have no password and exist only in the test database. A stepped walk-through for the owner can be prepared on request; it was not left running.
4. Flag off: `AI_KNOWLEDGE_FLAG=false npx playwright test --config playwright.assistant-knowledge.config.ts`.

## 10. Synthetic UAT journeys

Accounts (all `e2e_ak_*`, made up): viewer, author, translator, translation reviewer, knowledge reviewer, publisher, restricted administrator, unauthorised user (a non-staff account), plus a reviewer-publisher and a super-admin for the refusal cases. Articles: keys starting `demo-`, labelled "Synthetic" by the product.

| # | Journey | Result |
|---:|---|---|
| 1 | Create an article | pass |
| 2 | Save a draft (and a concurrent-edit conflict) | pass |
| 3 | Submit for review | pass |
| 4 | Reject with requested changes (reason required) | pass |
| 5 | Correct and resubmit | pass |
| 6 | Approve (not by the author) | pass |
| 7 | Publish in isolated testing (refused until a language is approved) | pass |
| 8 | Retrieve through the simulator | pass |
| 9 | Create a newer version (approved text locked; versions compared) | pass |
| 10 | Schedule its publication | pass |
| 11 | Previous version remains the answer | pass |
| 12 | Scheduled replacement takes over | pass (the start date was moved in the test database; no clock or switch was changed) |
| 13 | Suspend | pass |
| 14 | Suspended content is not retrieved | pass |
| 15 | Restore through the approved workflow (resume; withdraw then a new draft) | pass |
| 16 | Submit a translation (placeholder check) | pass |
| 17 | Approve through a different reviewer | pass |
| 18 | Self-approval prevented | pass |
| 19 | Sensitive content: verified source, independent publisher, own-language only | pass |
| 20 | Unauthorised direct navigation prevented | pass |
| 21 | Disabled feature restricts the answer | pass |
| 22 | Commercial confirmation restricts the answer; register read-only | pass |
| 23 | Simulator changes no live setting, article, permission or audit record | pass |
| 24 | No customer chatbot route exists | pass (22 candidate requests, all 404) |
| 25 | Desktop, tablet and phone layouts (no sideways scrolling) | pass |

## 11. Automated test results

| Suite | Where | Result |
|---|---|---|
| Module browser suite, flag on | portal, real backend, database `fitflex_e2e_flexi_ai2c` | 13 passed, 0 failed (1 flag-off test skipped in this mode) |
| Module browser suite, flag off | portal, no backend | 1 passed |
| Existing portal specs for the shared files changed (`admin-navigation`, `admin-portal-users-access`, `admin-refund-scopes`) | portal, real backend | 26 passed |
| Portal type check (`tsc --noEmit`) | portal | clean |
| Assistant specs + admin route permission sweep + portal permission scopes | functions, database `fitflex_ci_flexi_c_1`, one file at a time as `npm test` does | 166 passed, 0 failed |
| Planning data generator `--check` | functions | in step with the inventory document |
| AI-2B on PR #502 | GitHub | "Run Backend Unit Tests": success |

**Not run, said plainly:** the whole portal browser suite and the whole backend `npm test` were not re-run locally for the AI-2C branches (the AI-2B branch's full run was 5,392 tests, 5,391 passed, 1 skipped; CI will run both when the branches are pushed). `next build` (the static export) and `next lint` were not run for the portal branch. No real phone or tablet was used: layouts were checked in a desktop browser at phone and tablet sizes. A screen reader was not used. Running backend spec files in parallel on one database makes two count-based tests fail; the project's test script runs them one at a time, where they pass.

Screenshots (53): `01`–`19` the article journeys, `20` access refusals, `21`–`22` product and feature restrictions, `25-*` phone, tablet and Kiswahili placeholder views, `30`–`33` overview, library, readiness, permissions.

## 12. Remaining knowledge gaps

- 0 real articles exist. 100 are planned: 36 can be drafted now, 64 wait for a decision or a source (the Readiness screen lists each one with what is missing).
- 24 of 25 product areas are commercially unconfirmed. Until each is confirmed at a level, Flexi may only explain or point to a screen where the rules already allow it, and nothing commercial.
- Rewards availability is unknown to Flexi by design until the proposal is decided.
- No usage figures exist because no customer has asked anything.

## 13. Outstanding business decisions

1. Approve merging AI-2B (#502), then pushing and opening PRs for the two AI-2C branches.
2. Which people receive which knowledge permissions (none has been granted).
3. Commercial confirmation, and at what level, for each of the 24 product areas.
4. The 64 blocked questions' decisions and sources (prices, payment channels and dates, refund timelines, commissions, insurance, privacy and terms wording).
5. The Rewards availability proposal: approve or decline.
6. The Kiswahili terminology proposal (Uanachama, Kifurushi, Mpango wa mazoezi, Pasi).
7. Whether "sign in first" and "not available" may keep differing from "I have no information".
8. Wording of the four new English customer sentences from AI-2B, which nobody has approved yet.
9. Adding this suite to CI (a one-line change to the workflow, not made: CI configuration needs approval).

## 14. Translation review requirements

601 strings, all `pending_native_review`: 47 AI-1 assistant strings with Kiswahili drafts; 11 AI-2B reply strings (4 new ones with no Kiswahili, 7 reusing AI-1); 543 staff portal strings with no Kiswahili (staff see "[SW pending review] " and the English). No Kiswahili was written or machine-translated in AI-2B or AI-2C. Article translations are done per article in the Translation centre by a translator and a different approver.

## 15. Security and privacy limitations

- The module is for staff only and is not security-reviewed by a third party. No claim of legal or regulatory compliance is made; legal texts remain draft pending Tanzanian counsel.
- Access depends on the stored account permissions and the staff session. A stolen staff session with a knowledge permission could do what that person can do; the audit history records it.
- Article text is stored and shown as plain text. The portal never renders it as HTML.
- The simulator reads no member record and uses a made-up caller. It does read article text and the product register, so its diagnostics must stay staff-only; the customer reply is built separately, field by field, and carries none of them.
- Answers that differ by reason ("sign in first", "not available") reveal that a topic exists (decision 7 above).
- Portal sign-in in tests uses locally signed test sessions on a test database. No production credential, key or customer data was used, printed or stored.
- The retrieval is keyword matching with fixed rules. It will miss questions phrased very differently from an article and may ask for clarification often; that is a quality limit, not a safety one.

## 16. External expenditure

None. No paid service, account, API key, model, embedding or vector service was created or used.

## 17. Rollback

- AI-2C is not on any shared branch: delete the two local branches, or simply do not push them.
- After a future merge: leave `NEXT_PUBLIC_AI_KNOWLEDGE_ADMIN` unset (portal) and `AI_KNOWLEDGE_ADMIN` unset (backend): the page is not-found and every route answers 404. Revert the merge commits to remove the code. AI-2C adds no database migration.
- AI-2B (#502): close the PR, or after merge revert it; its tables are additive and hold no customer data.
- AI-2A (`7271dbc`) is dormant on the release candidate; reverting the merge removes it.

## 18. Recommended AI-2D scope (for the owner to decide; not started)

1. Draft the 36 ready questions as real articles through the portal, by named authors and reviewers, with native Kiswahili review; no publication to customers.
2. Record commercial confirmation levels for the product areas the owner confirms, as reviewed data changes.
3. A regression set of expected questions and outcomes run through the simulator on every change (the playground's "expected and actual", as a saved suite).
4. Review reminders for expiring articles and out-of-date translations (in-portal only, no messages sent).
5. Decide the Rewards read-only probe.
6. Only after those: the design, for approval, of how an AI model would be allowed to phrase approved answers, with its cost, privacy and evaluation plan. No model integration before that decision.

## 19. Checkpoints

| # | Checkpoint | State |
|---:|---|---|
| 1 | AI-2A merged; AI-2B PR created | done: `7271dbc`; #502 open, green |
| 2 | HTTP-level verification of the staff API | done: 14 tests, 2 fixes |
| 3 | Portal architecture and navigation | done: flag, page, menu rule, permission gate |
| 4 | Library and editor | done |
| 5 | Approval and translation workflows | done |
| 6 | Playground | done |
| 7 | Product availability and readiness | done |
| 8 | Playwright and regression | done: results in section 11, limits stated |
| 9 | Final report | this document |

**STOP after AI-2C. Awaiting owner review.**
