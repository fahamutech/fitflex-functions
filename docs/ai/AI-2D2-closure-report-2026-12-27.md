# Flexi · AI-2C final closure, AI-2D1 conditional acceptance and AI-2D2 report

2026-12-27. Work stopped after AI-2D2 for owner review. Nothing was merged into `main`, nothing was deployed, no flag
was changed, no business article was approved or published, and no external service was used.

## 1. AI-2C merger confirmation

| Pull request | Merged into `release-candidate` as | Checks before merge |
|---|---|---|
| fitflex-functions#505 (AI-2C backend) | `51d52051c1ff419eadd8a8b9748a3eae1b060042` | Passed |
| fitflex-portal#382 (AI-2C portal) | `a2595fe888c8a2668f607283490043747403895d` | Passed |

Merged in that order. Not on `main`. Not deployed.

## 2. AI-2D1 pull requests and CI

| Pull request | Head | CI |
|---|---|---|
| fitflex-functions#507 (AI-2D1 backend) | `8d260e1140417a6d34ab582053dfe04a075fca14` (feature commit `e683b15`, reports `b5779bc`, then the `release-candidate` merge) | Backend tests: pass (21m04s). This is the full AI-2D1 backend regression. |
| fitflex-portal#383 (AI-2D1 portal) | `0f1341e09e08be646494033ef0b3764d2c00c39d` | All six jobs pass: type-check and build, e2e 1/3, 2/3, 3/3, build flags, commercial centre and gym directory. |

Both are aligned with the updated `release-candidate`. **Open, not merged.** Merge order when approved: functions#507
first, then portal#383 (the portal calls the draft preview route that #507 adds).

## 3. Rewards integration pull request and CI

fitflex-functions#506, head `f0ad48047965092808695a1458ac391651034f99` (local commit `84354b4` preserved, plus the
`release-candidate` merge). Backend tests: pass (21m38s). Read-only. The Rewards allow-list, guard tests, commercial
settings and feature activation are unchanged. **Open, not merged.** Independent of the other pull requests.

## 4. Outstanding regression verification

| Check | Result |
|---|---|
| Full AI-2D1 backend regression | Pass, in CI on functions#507 |
| Full applicable portal regression | Pass, in CI on portal#383 (six jobs) |
| Production-style Next.js build and static export | Pass in CI; also built locally on the AI-2D2 branch with the flag on: exit 0, `admin/assistant-knowledge/index.html` is in the export |
| TypeScript validation | `tsc --noEmit` clean (AI-2D1 in CI, AI-2D2 locally) |
| Linting | The portal has no ESLint set up; the type-check is the equivalent. Backend has no lint step. Nothing was added. |
| Browser tests, feature enabled | AI-2D2 portal against AI-2D2 backend: 15 passed, 1 skipped |
| Browser tests, feature disabled | 1 passed, 15 skipped (the page is the not-found page and makes no request) |
| Knowledge lifecycle, Rewards isolation, draft import, duplicate prevention, cross-repository | Covered by the assistant backend specs and the portal assistant suite above. Draft import was also run twice against the demo database: created 31, then "already there 31", created 0. |
| Full backend suite on the AI-2D2 branch (local, migrated throw-away database) | Pass: 5,453 tests, 5,452 passed, 0 failed, 1 skipped (`npm test`, database `fitflex_ci_flexi_d2_1`). The assistant specs were run again after the last test was added: 186 of 186 pass. |

My earlier local full run on AI-2D1 was invalid (the database had been created but not migrated) and is not counted.

**Local redirect failures from the AI-2C closure report.** The five failures in `tests/e2e/b2b-hr-to-org.spec.ts`
reproduce identically on the unchanged baseline (`63519fe`) under the same local conditions, including with a warm
cache. They are not caused by AI-2C. They pass in CI on every pull request above. The installed Next.js and React match
the lockfile. **The cause of the local-only behaviour was not found.** The redirect logic is in
`src/components/Shell.tsx` using `src/lib/hr-to-org.ts`; nothing was changed there and no test was weakened.

## 5. CI stability improvement

fitflex-portal#384, branch `fix/ci-tsconfig-race-1227`, head `e5c0677f1fdaf5e29828715583b1a71be29ef671`, off
`release-candidate`. One commit.

- **Problem:** Playwright read `tsconfig.json` while the Next.js dev server was rewriting the same file at start-up, so
  a run could fail before any test started.
- **Fix:** a separate `tsconfig.playwright.json` with the same compiler options, and each of the 26 Playwright configs
  points to it. No test, workflow or product file changed.
- **Verified locally:** every test file loads under five configs (1,088 + 66 + 406 + 6 + 15 tests listed).
- **CI:** five of six jobs passed first time. The sixth (commercial centre and gym directory) failed one test, `gym-directory-uat-sign-in.spec.ts:70` (expected the page state `not_available`, saw `missing` after a reload); that suite runs with no retries. Re-run with nothing changed, the job passed. So all six are green, with one intermittent test that this pull request does not touch. I did not find its cause and did not change the test. It is a second, separate source of CI instability from the one fixed here.

**Open, not merged.** Independent of the other pull requests.

## 6. Revised 31-article review pack

`docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1-review-pack.md` and the importable
`flexi-knowledge-drafts-batch-1-revision-1.json`. 31 reviewed: 14 revised, 17 unchanged, 12 flagged for enhanced
commercial, privacy or legal approval. Each entry shows original wording, proposed wording, reason, source and the
approval still needed. The original export is untouched. **Nothing is approved.**

## 7. Reconciled 100-question inventory

| | Count |
|---|---:|
| Planned questions | 100 |
| English business drafts | 31 |
| Blocked questions | 69 |
| Ready and not yet drafted | 0 |
| Approved business articles | 0 |
| Published business articles | 0 |

The five questions you returned (`checkin-visit-not-counted`, `payment-receipt`, `owner-own-passes`,
`vendor-statement`, `report-problem-gym`) are blocked, each with its decision. The first plan document is not edited;
the change is recorded in `docs/ai/flexi-faq-inventory-status-changes.md` and each item keeps its original state and
history. The dashboard computes these numbers from the stored articles and the planning data; a question is in exactly
one state.

## 8. Wave 1 proposed knowledge drafts

`docs/ai/knowledge-drafts/flexi-knowledge-wave-1-preparation.md` (and `.json`). 24 questions: 0 have enough evidence to
draft without a decision, 13 are partly evidenced, 11 have option wording only. **All 24 stay blocked.** The 55-of-100
target was not forced: cumulative coverage remains 31 of 100 until the Wave 1 decisions are made.

## 9. Business decision sheets

`docs/ai/flexi-ai2d2-decision-sheets-2026-12-27.md`. 19 sheets, KD-01 to KD-19, in three waves covering 24, 20 and 25
blocked questions, with the privacy and legal dependencies listed alongside Wave 1. Every sheet separates what the
application does (established by inspection) from the commercial policy that needs your decision. No decision is taken.

## 10. Product confirmation recommendations

`docs/ai/flexi-ai2d2-product-confirmation-matrix-2026-12-27.md`. All 25 areas against the five levels. Recommended
initial level: Educational for 15 areas, Restricted for 10 (payments, refunds, privacy, terms, rewards, gym directory,
partner plans, programmes, insurance, partner insights). **The register itself is unchanged; Support remains the only
confirmed destination.**

## 11. P1 and P2 Kiswahili review pack

`docs/ai/flexi-kiswahili-p1-p2-review-pack-2026-12-27.csv` (156 entries: P1 63, P2 93), with
`flexi-kiswahili-reusable-text-2026-12-27.csv` and `flexi-kiswahili-inventory-analysis-2026-12-27.md`. The 850-entry
inventory is preserved and validated (P1 63, P2 93, P3 694). 97 entries have no draft. 69 groups of repeated text,
0 conflicts, 11 used in more than one context. Two entries need singular/plural forms. No unique key was removed.
**No Kiswahili was written or approved.**

## 12. Knowledge evaluation coverage matrix

`docs/ai/flexi-knowledge-evaluation-coverage-2026-12-27.md`. The 120-question benchmark and the 62 saved scenarios are
unchanged. The framework now has the thirteen categories and keeps five kinds of evidence apart: draft isolation (31),
draft preview (31), synthetic approved (120), actual approved (0), independent (0 of 300).
**Customer-answer accuracy: no evidence.** No language set is complete. Four categories have no scenario of any kind
yet: short questions, mixed language, incorrect assumptions, commercially sensitive information.

## 13. Updated screenshots

In `.ai2d2-evidence/` of the backend checkout (not committed): dashboard, readiness 100/31/69, returned-to-blocked
history, a revised draft, draft preview, a published synthetic record classed Simulation only, Basic Playground,
payment fallback, dashboard on a phone (no sideways scroll).

## 14. Owner demonstration instructions

`docs/ai/flexi-ai2d2-owner-acceptance-session.md`: prerequisites, start commands, six synthetic personas, fourteen
checks with expected results, and a reset that touches only the demonstration database.

## 15. Commits and dependencies

| Where | Branch | Commits | State |
|---|---|---|---|
| fitflex-functions | `feat/flexi-ai2d2-knowledge-1227` | `0664a53` (eligibility classes, reconciled inventory, fallbacks), `dcdf4e8` (preparation documents, evaluation tiers), and the commit that carries this report | Local only |
| fitflex-portal | `feat/flexi-ai2d2-portal-1227` | `482e7d0` (classes in Playground and preview, count-only dashboard), `f59106e` (demo seeding option) | Local only |

AI-2D2 backend sits on functions#507; AI-2D2 portal sits on portal#383 and needs the AI-2D2 backend. Suggested order
when you approve: functions#507 → portal#383 → AI-2D2 backend → AI-2D2 portal. functions#506 and portal#384 can go at
any point.

**What AI-2D2 changed in behaviour** (staff-only, behind `AI_KNOWLEDGE_ADMIN`): every simulated reply and draft preview
carries one of six classes (not an answer, simulation only, draft preview only, approved but restricted, eligible under
simulated conditions, customer eligible). A synthetic record or an assumed condition can never be customer eligible,
and nothing is while there is no customer channel. Payment questions without an approved answer get one conservative
sentence. No endpoint was added or removed; response fields were added. No change to `src/auth/*`, pricing, payouts or
check-in.

## 16. Outstanding risks and decisions

- 19 business decisions (KD-01 to KD-19) hold 69 of 100 questions.
- The currency label (TZS in code versus TSh in D-8) is still open from Partner Monetisation.
- Kiswahili: 850 entries pending native review; none may reach a customer until reviewed.
- No independent reviewer is named for the 300-question evaluation, and no pass mark is set.
- The local-only redirect failures have no identified cause.
- `gym-directory-uat-sign-in.spec.ts:70` failed once in CI on portal#384 and passed on an unchanged re-run: intermittent, cause not found.
- Receipt wording (`payment-receipt`) depends on counsel's answers to the fiscal questions (Q-37 to Q-49), which have not been sent.
- Standing gaps: trainer and vendor payouts are made by hand; AzamPay is still sandbox; legal texts are drafts pending
  Tanzanian counsel; all assistant customer flags are off.

## 17. External expenditure

None. No paid service, external AI model, provider SDK or new dependency was used.

## 18. Recommended AI-2D3 scope

1. Your Wave 1 decisions (KD-14, KD-15, KD-16, KD-18, KD-03, KD-17), then drafting the questions they release.
2. Review of the 31 revised drafts by their business owners, and a first real approval through the workflow.
3. Naming the native Kiswahili reviewer and starting P1 (63 sentences).
4. Naming the independent reviewer and agreeing the category numbers and pass marks for the 300.
5. Your confirmation levels for the product register, area by area.
6. Merging functions#507, portal#383, functions#506 and portal#384, then pushing AI-2D2, on your approval.
