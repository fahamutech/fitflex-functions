# Flexi assistant · AI-2A implementation report

24 December 2026 · `fitflex-functions` · branch `feat/flexi-ai2a-knowledge-1224` (local commits, not pushed)
Authorised by "AI-1 Conditional Acceptance, Closure and AI-2A Authorisation". Design detail is in
`docs/ai/flexi-ai2a-knowledge-foundation.md` (referred to below as "the design").

## 1. Executive summary

AI-2A is built and dormant. It adds the knowledge base's tables, the rules for an article's life from draft to
withdrawal, and one policy that decides what Flexi may say or do about a product, for whom. 33 new automated tests
pass, the 56 AI-1 tests still pass, and the full backend suite was run on this branch (5,345 tests: 5,344 pass, 0 fail, 1 skipped).

What it does not do, by instruction: no endpoint, no portal screen, no retrieval, no real article, no model call.

The point that matters most is tested directly: **a published, approved article cannot switch anything on.** If the
product is disabled, its runtime switch is off, the caller is not entitled, or anything is unknown, the answer is
refused with a reason code, whatever the article says.

Four things for the owner to know:

- The product classifications in the register are **Engineering's reading of the code**. Product & Operations need to
  confirm them before any of this is used with customers (§12, §19).
- **No Kiswahili is approved for any knowledge category.** Every existing Kiswahili source is marked draft (§13).
- Three categories have no approved source at all: payments and refunds wording, insurance, and commissions (§13).
  The website's "How do I pay?" answer names M-Pesa, Airtel Money and Selcom; the code takes payment through AzamPay only.
- This branch is committed locally and **not pushed**: the brief authorised a push and pull request for AI-1 only (§5).

## 2. AI-1 closure status

Closed as AI-1C; see the separate checkpoint report and `docs/ai/AI-1-implementation-report-2026-12-24.md` §27.
AI-1 head `f3f3389`, pull request fahamutech/fitflex-functions#500 (https://github.com/fahamutech/fitflex-functions/pull/500) into `release-candidate`, not merged.
AI-2A is stacked on that commit and repeats none of its changes. One AI-1 assertion was edited here: AC-25 said "no
migration was added"; it now says "exactly one, the AI-2A knowledge migration".

## 3. Baselines

| Repo | Ref | Commit |
|---|---|---|
| `fitflex-functions` `release-candidate` when AI-1 branched | | `30d4270` |
| `fitflex-functions` `release-candidate` now | moved by functions#498 (gym directory fix, 3 files, none touched here) | `2929dd4` |
| AI-1 branch head (AI-2A's base) | `feat/flexi-ai1-foundation-1224` | `f3f3389` |
| Public website | `nassabuba/fitflex-website`, default branch `main`, private | read only, not modified |

Website, confirmed by reading: a static bilingual marketing site for `www.fitflex.africa`, no framework, built by
`build.mjs` from `src/pages`, `src/partials`, `src/legal` and `src/i18n/sw.json`; English is in the pages and Kiswahili
is a key file that falls back to English. It has 15 FAQ blocks across four pages. Its form endpoint in
`site.config.json` still points at the old Supabase function, while the backend's website intake
(`WEBSITE_INTAKE.md`) is meant to replace it. The local copy at `FitFlex/fitflex-website` is a plain folder, not a
git checkout, so it may be behind GitHub.

## 4. Branches and commits

| Branch | Commit | Contents |
|---|---|---|
| `feat/flexi-ai1-foundation-1224` | `3cb7693`, `0ee6ce6`, `69ef3c9`, `f3f3389` | AI-1, owner decisions, guard fix, report |
| `feat/flexi-ai2a-knowledge-1224` | `the commit that carries this report (see `git log -1`)` | AI-2A (this report) |

Worktrees: `.wt-fn-flexi-ai1-1224`, `.wt-fn-flexi-ai2a-1224`. A third, `.wt-fn-flexi-base-1224`, is a detached copy of
`30d4270` used only to run the baseline suite; it holds no work.

## 5. Pull request and CI status

- AI-1: fahamutech/fitflex-functions#500 (https://github.com/fahamutech/fitflex-functions/pull/500) into `release-candidate`. CI: running when this report was written; see the AI-1C checkpoint for the result. Not merged.
- AI-2A: **no pull request and no push.** The brief says "Use a separate AI-2A development branch" and authorises a
  push and pull request for the AI-1 branch. I took that as local commits only. If you want it on GitHub, it should be
  a pull request into `release-candidate` opened after AI-1 merges (or stacked on the AI-1 branch).

## 6. Existing capabilities reused

Design §2. In short: runtime flags (read through their own functions), gym commercial state, session roles, the
in-memory counter window, the two-person pattern, the terminology glossary. Looked at and not reused, with reasons:
`AuditLog`, the partner approval queue, message templates, moderation, settings.

## 7. Architecture decisions

| Decision | Why |
|---|---|
| Four tables, not ten | Categories, sources, audiences and dependencies are columns or a fixed list; three kinds of history are one append-only table. Design §3 lists what was folded in. |
| Words are per version and per language | English can go live while Kiswahili waits for native review, without unreviewed text ever being served. |
| Expired and scheduled are computed, not stored | An article stops being served at its expiry even if no job runs. |
| The database repeats the important rules | Maker-checker and "one served version" hold even if application code is wrong. |
| Approved words are locked; a change is a new version | Nothing approved is overwritten; the old text is kept. |
| The availability policy is pure and only subtracts | It takes the business service's answer as input and never recomputes it. |
| The product register is reviewed code | A classification change is visible and attributable. An admin view comes in AI-2C. |
| The Rewards switch is not wired | The Rewards module's guard spec lists every file allowed to refer to it; extending that list is the owner's call. Unwired means unknown, and unknown is refused. |
| A history sequence column | Two steps in one instant (publish and supersede) need a stable order. |

## 8. Schema and relationships

Design §3. `AssistantArticle` 1—n `AssistantArticleVersion` 1—n `AssistantArticleTranslation`;
`AssistantArticleEvent` n—1 article, n—1 version. Foreign keys are `RESTRICT`. Every field the brief lists is mapped
in the design's table. No existing table is altered.

## 9. Migration and rollback evidence

Run only on disposable local databases named `fitflex_ci_flexi_*` on `localhost:5432`; the name was verified with
`select current_database()` before each write. Never on a shared, UAT or production database.

| Step | Database | Result |
|---|---|---|
| `npm run db:setup:ci` (all migrations) | `fitflex_ci_flexi_ai2a_1` | "Batch 1 run: 217 migrations"; 368 public tables, 4 named `AssistantArticle*` |
| `knex migrate:down` | same | removed `20270503100000-assistant-knowledge.cjs`; 364 tables, 0 `AssistantArticle*`, 216 migration rows |
| `knex migrate:latest` | same | "Batch 2 run: 1 migrations"; 368 tables, 4, 217 |
| Constraints after re-apply | same | `assistant_article_ck`, `…_version_ck`, `…_translation_ck`, `…_event_ck`, `…_version_one_open`, `…_version_one_served` |
| Spec: down refuses while rows exist, then drops only its four tables, down twice is safe, up restores, every other table unchanged | same, and again in the full run | Pass |

## 10. Lifecycle

Design §4. Nine states as briefed (eight stored, expired computed, plus scheduled). Approval and publication are
separate steps under separate permissions. An author cannot approve their own article; a translator cannot approve
their own translation. Unpublished, unapproved, withdrawn, suspended, expired and not-yet-effective content is not
readable by a caller. Supersede, withdraw and restore are defined and tested.

## 11. Product availability policy

Design §5. Eight classifications; six graded permissions (explain, recommend, show, direct, retrieve personalised
information, initiate an action); 19 reason codes. Unknown product, unknown classification, unknown runtime control and
unstated environment all refuse.

## 12. Feature flag mapping

Design §6: 25 product areas, each with a proposed classification and the runtime control that gates it. 13 existing
switches are readable by name. None was added, changed or switched on.

## 13. Knowledge source inventory

Design §8, one row per category KB-01 … KB-20 with source files, the authoritative service, English and Kiswahili
status, flags, what is missing, a proposed owner and readiness.

| Readiness | Categories |
|---|---|
| A · approved source exists | KB-01 company, KB-04 gym discovery, KB-18 support |
| B · source exists, needs a decision or confirmation | KB-02, KB-03, KB-05, KB-07, KB-08, KB-09, KB-12, KB-13, KB-14 |
| C · waits for legal counsel | KB-19 privacy, KB-20 terms |
| D · no approved source | KB-06 payments and refunds, KB-10 marketplace, KB-11 rewards (disabled), KB-15 insurance, KB-16 commissions, KB-17 troubleshooting |

Roughly 40 to 50 of the first 100 articles can be written from approved material. No article was created and no
policy, price, timeline or commitment was invented.

## 14. Knowledge management blueprint

Design §9: fourteen screens and the API each needs. Not built.

## 15. Testing playground blueprint

Design §10: inputs, outputs and the four rules that stop a simulation granting access. Not built.

## 16. Role and permission matrix

Design §9: six proposed portal permissions. Separation of duties is enforced in code and in the database for
author/reviewer and translator/approver; reviewer/publisher separation is by assignment (decision 3 in §19).

## 17. Test results and acceptance criteria

| Brief §11 requirement | Where tested | Result |
|---|---|---|
| Valid record creation | db: "create: a valid article is stored with every field…" | Pass |
| Required fields | policy: "validation…"; db: "create: required fields…" | Pass |
| Duplicate article key | db: "create: an article key is unique" | Pass |
| Versioning | db: "versions: published words are never overwritten…" | Pass |
| Invalid lifecycle transitions | policy: all 80 state × action pairs; db: "lifecycle in the store…" | Pass |
| Maker-checker | policy: "maker-checker…"; db: in the store and straight at the tables | Pass |
| Expired, future-dated | policy: "content: only a published, in-date version…"; db: "dates…" | Pass |
| Withdrawn | db: "withdraw, suspend, restore…" | Pass |
| Unapproved and missing translations | policy: "content: a missing or unapproved translation…"; db: "translations…" | Pass |
| Audience and role restrictions | policy: "content: audience and role restrictions…"; db: "audience…" | Pass |
| Disabled feature, unknown feature | policy: "availability: the eight classifications…", "…unknown fails closed…" | Pass |
| Pilot audience | policy: "availability: a pilot is only for people the pilot mechanism names…" | Pass |
| Commercial availability, directory-only gyms | policy: "availability: eligibility and commercial availability…" (uses `isDirectoryOnly`) | Pass |
| Published content conflicting with runtime flags | policy: "knowledge cannot switch a capability on…"; db: "a published article about a disabled product…" | Pass |
| Unknown product availability | policy: "availability: unknown fails closed…" | Pass |
| Database migration and rollback | db: "migration: down refuses…"; §9 | Pass |
| Existing AI-1 acceptance criteria | `assistant-ai1-*.specs.mjs`, 56 tests | Pass |
| Relevant regression tests | full `npm test` | 5,345 tests: 5,344 pass, 0 fail, 1 skipped |
| Knowledge cannot activate a disabled capability | policy: "knowledge cannot switch a capability on…", including a sweep of every product × permission | Pass |
| Dormancy (no route, no network, no other table) | policy: "dormant: no route, job or start-up code…" | Pass |

| Run | Tests | Pass | Fail | Skipped |
|---|---:|---:|---:|---:|
| `assistant-ai2a-policy.specs.mjs` (no database) | 20 | 20 | 0 | 0 |
| `assistant-ai2a-knowledge-db.specs.mjs` | 13 | 13 | 0 | 0 |
| AI-1 specs on this branch | 56 | 56 | 0 | 0 |
| Full suite, this branch, fresh database `fitflex_ci_flexi_ai2a_2` | 5,345 | 5,344 | 0 | 1 | |
| Full suite, unchanged `30d4270`, fresh database `fitflex_ci_flexi_base_1` | 5,256 | 5,255 | 0 | 1 | |

5,345 = 5,256 baseline + 56 AI-1 + 33 AI-2A. The one skipped test is skipped on the baseline too. The full run on
this branch was made on the AI-1 code commit `69ef3c9` plus the AI-2A files as committed here; the only later change
is documentation. The partner-billing ordering test that failed once in the AI-1 run (AI-1 report §27.3) passed here
and on the baseline.

Not performed: no linter exists in this backend, so there is no lint result. No UAT, portal or device test applies
(nothing is reachable). CI has not run on this branch because it was not pushed.

During development: three database tests failed first time. One was a real gap (history rows written in the same
instant had no stable order; fixed with a sequence column). Two were mistakes in the tests themselves.

## 18. Gaps, risks and limitations

- **Classifications are unconfirmed** and live in code. A wrong `LIVE` cannot expose a switched-off product, but a
  product with no runtime control (most of them) relies on the classification alone.
- **No pilot mechanism is wired.** Every `PILOT` product is closed to everyone until one is passed in.
- **Rewards is unwired** (see §7). When Rewards goes live, Flexi stays silent about it until that is decided.
- **Environment must be stated.** Nothing in the repo sets `NODE_ENV` (the hosting environment may); the policy
  refuses when the environment is not stated. AI-2B must decide how production names itself.
- **The store is untested under concurrency** beyond the database's own unique indexes.
- **No retrieval exists**, so nothing reads the tables yet; search fields (alternative questions, keywords) are stored
  unindexed.
- **Legal text** (privacy, terms, partner terms) is still draft pending Tanzanian counsel.
- **Kiswahili**: none approved; the test rows use clearly marked placeholders, not translations.
- Standing reminders: trainer and vendor settlement run on weekly statements but vendor settlement has not had a real
  phone or live run; AzamPay is still sandbox; every assistant switch is off.

## 19. Outstanding business decisions

1. Confirm or correct each product's classification (design §6).
2. Name a business owner per knowledge category (proposals in design §8).
3. May the person who approved an article also publish it? Today: yes, if they hold both permissions.
4. Should Flexi be added to the Rewards isolation allow-list so the Rewards switch can be read?
5. Payment methods to state to customers, and whether any refund timeline may be stated.
6. Does KB-15 Insurance exist as a product? Nothing in the code or documents says so.
7. Which commission and payout figures may be published (KB-16)?
8. Who does native Kiswahili review of articles, and is a second native speaker available to approve (maker-checker
   applies to translations too)?
9. What may Flexi say about a retired product: nothing (today) or an approved "no longer offered" sentence?
10. Should AI-2A be pushed and opened as a pull request now, or after AI-1 merges?

## 20. External costs

None. No account, service, credential, provider or infrastructure was created or used. The databases were local and
disposable.

## 21. Recommended AI-2B scope

- Retrieval over published, approved articles in Postgres (alternative questions and keywords; no vector service).
- The fixed refusal sentences for each reason, English first, Kiswahili as marked placeholders for review.
- The admin API of design §9 behind `requireAcl` and `AI_ASSISTANT`, with the six permissions.
- Replace the AI-1 fixture FAQ tool with `readForCaller` + `evaluateAvailability`.
- A stated production environment name, and a pilot input.
- Still no customer endpoint, no real model.

## 22. Addendum: hardening after conditional acceptance (24 December 2026)

The owner conditionally accepted AI-2A and asked for the foundation to be hardened before retrieval is built on it.
That work is on this branch and is described in `flexi-ai2a-knowledge-foundation.md` §12. Where it differs from the
sections above, §12 is current. In short:

- A future-dated replacement no longer removes the current answer early (`scheduled` state).
- A newer English text makes an older translation out of date; it is not served until redone and approved.
- Simultaneous edits, approvals, publications, withdrawals and restorations are protected and tested.
- The environment is worked out from existing settings only; unknown or contradictory means refused.
- Business confirmation is separate from engineering classification; everything is unconfirmed except `support`.
- Sensitive content needs a verified source and a third, independent publisher.
- Insurance is PLANNED, not UNKNOWN. Payments need live collection, not the sandbox.

Tests on this branch after hardening: 28 + 21 AI-2A, 56 AI-1, all passing. Full-suite figures for the hardened
branch are in the AI-2B report.

## Final status

| Control | Status | Evidence |
|---|---|---|
| AI-2A implemented | Done, committed locally, not pushed | §4 |
| New tests | 33 passed, 0 failed, 0 skipped | §17 |
| AI-1 acceptance criteria | 56 tests pass on this branch | §17 |
| Full regression | 5,345 tests: 5,344 pass, 0 fail, 1 skipped | §17 |
| Migration and rollback | Run and reversed on a disposable local database only | §9 |
| Assistant switches | All seven off; none set anywhere | AI-1 AC-01 specs |
| Customer-facing endpoints or UI | None | dormancy spec |
| External AI calls, paid services | None | §20 |
| Production, shared or UAT databases | Not touched | §9 |
| WhatsApp, payments, check-in, `src/auth` | Untouched | `git diff --stat` in §4's commit |
| AI-2B, 2C, 2D, 2E | Documented, not built | design §11 |
| Stopped for owner review | Yes | |
