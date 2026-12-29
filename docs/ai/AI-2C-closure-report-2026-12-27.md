# Flexi · AI-2B merger and AI-2C closure report

27 December 2026. Covers checkpoints 1 to 4 of the authorisation "AI-2B Final Closure, AI-2C Conditional Acceptance
and AI-2D1 Implementation Authorisation". CI results are in section 3; anything not verified is listed in section 7.

## 1. AI-2B merger (checkpoint 1)

- fitflex-functions#502 was reviewed, its CI run passed on `17f766c`, and it was merged into `release-candidate` as
  `ddc92ff`. Nothing was merged into `main`. Nothing was deployed.

## 2. AI-2C pull requests (checkpoint 2)

| Repository | Pull request | Branch (remote) | Head | Local branch |
|---|---|---|---|---|
| fitflex-functions | #505 | `feat/flexi-ai2c-1224` | `aef6918` | `feat/flexi-ai2c-backend-1224` |
| fitflex-portal | #382 | `feat/flexi-ai2c-1224` | `0d11b3b` | `feat/flexi-ai2c-portal-1224` |

- Backend commits preserved: `18bfdae`, `7ef5190`; merges `9d63d15` (AI-2B branch) and `7587711` (release-candidate
  after #502); new `aef6918` (dashboard coverage counts and the paged activity list).
- Portal commits preserved: `80c8ae5`; merge `4d16e34` (release-candidate); new `630fd36` (owner review round),
  `dcc3bf2` (CI steps), `0d11b3b` (search fix found by CI).
- Both branches contain the current `release-candidate` head of their repository.
- Both carry the same remote branch name on purpose: the portal's existing e2e job checks out the backend branch of the
  same name, so the portal suite is tested against the backend it needs. The portal PR states the dependency and the
  merge order (backend first).
- **Neither PR has been merged. Neither may be merged without the owner's approval.**
- The customer assistant remains dormant: there is no customer route, and nothing outside `src/assistant/` reads the
  customer AI switches (test AC-25).

## 3. CI

**Workflow change (approved in §3), exactly:** in `fitflex-portal/.github/workflows/portal-checks.yml`, two steps were
appended to the existing job `e2e-commercial`. No new job, service, secret or dependency.

1. *Run e2e (assistant knowledge, flag on)*: `FITFLEX_E2E_DATABASE_URL` = the job's own Postgres, database
   `fitflex_e2e_assistant_knowledge`; `AI_KNOWLEDGE_FLAG=true`. It first fails the job if the backend checkout lacks
   the AI-2C routes, then runs `npx playwright test --config playwright.assistant-knowledge.config.ts`. The config
   starts the backend with `AI_KNOWLEDGE_ADMIN=true` and `AI_ASSISTANT`, `AI_PUBLIC_ASSISTANT`, `AI_MEMBER_ASSISTANT`
   all set to `false`, refuses any database that is not local and named `fitflex_ci_*` or `fitflex_e2e_*`, and uses
   synthetic staff accounts created by the suite. No provider address or key exists in the job.
2. *Run e2e (assistant knowledge, flag off)*: `AI_KNOWLEDGE_FLAG=false`; its own portal, no backend.

**Results**

| Check | Result |
|---|---|
| functions#505 · Run Backend Unit Tests (the full backend suite, at `aef6918`) | Passed (20m54s) |
| portal#382 · Type-check and build (at `dcc3bf2`) | Passed |
| portal#382 · Playwright e2e 1/3, 2/3, 3/3 (the full existing browser regression, at `dcc3bf2`) | Passed |
| portal#382 · e2e-commercial, first run (at `dcc3bf2`) | **Failed**: all earlier steps passed; the new suite passed 10 journeys and failed 1 (see below); the flag-off step passed |
| portal#382 · after the fix (at `0d11b3b`), first attempt | Five of six passed; `e2e-commercial` **failed** at the new flag-on step before any journey ran (see below) |
| portal#382 · after the fix (at `0d11b3b`), failed job re-run | **All six checks passed**, including the assistant suite with the feature on and off |

The first-run failure was a real, small defect, not a test problem: in the Library, opening an article within about a
third of a second of typing a search lost the search when going Back. It did not show locally because the local runs
took screenshots, which added a pause. The application was fixed (`0d11b3b`); the test was not changed.

The second failure was not in the product. The test runner read `tsconfig.json` at the moment the portal's development
server was rewriting it, found it empty, and stopped before running any journey ("Failed to load tsconfig file …
invalid end of input"). The job was re-run without any change and passed. This start-up race can recur in any step of
that job that starts a development server, the new ones included; it was not fixed here because that would change how
the existing job starts its servers. It is listed as a risk in section 7.

## 4. Outstanding verification (checkpoint 3)

| Item | Result |
|---|---|
| Full backend regression | Local at `9d63d15`: 5,428 tests, 5,427 passed, 0 failed, 1 skipped. At the PR head `aef6918`: passed in CI. |
| Full portal browser regression | Passed in CI (three shards). A local run was stopped part-way: see section 7. |
| Production-style build and static export | Local `next build` with the feature on and off both succeeded (at `80c8ae5`); the PR head built in CI. |
| TypeScript | `npx tsc --noEmit` clean at every portal commit. |
| Linting | The portal has no ESLint set up; type-checking is the equivalent in use. No linter was added. |
| Navigation and permission regression | In the module suite: the menu entry and the page are absent without a knowledge permission, including for a super-admin; typing the address does not get in. The existing permission specs pass in CI. |
| Feature switch on and off | Suite with the feature on: 14 passed, 1 skipped. Off: 1 passed, 14 skipped (page is the not-found page, no menu entry, no request made). |
| Direct address access | Covered by the same journeys. |
| Responsive layout | Phone (390 px) and tablet journeys pass; no sideways scrolling. |
| Keyboard | Tabs and an action dialog operated without a mouse: passes. |
| Automated accessibility | Simple checks in the suite (every control has a name, tables are named, one main heading). No axe-style scanner was added, because that would be a new dependency. |

### Test isolation

The supported model is `npm test`, which runs spec files one after another on one database. That was followed.

Earlier, running assistant spec files at the same time on one database failed two tests. To find out whether that was
a fault in the application or in how the tests share data, the five database-backed assistant spec files were run in
parallel twice in each arrangement:

| Arrangement | Result (both rounds) |
|---|---|
| In parallel, each file on its own database | All pass (21, 13, 14, 17, 12) |
| In parallel, all on one shared database | The same two tests fail each time; everything else passes |

The two tests are "simulation isolation … nothing outside the call changes" and "the dashboard counts what is stored".
Both compare whole-table row counts before and after. When another file writes to the same tables in the meantime the
counts move. This is a fixture collision, not an application concurrency fault: the application's own concurrency
behaviour (two people saving the same draft) is tested separately and passes in every arrangement. No test was
weakened, removed or forced to run in sequence to hide anything. If parallel runs are wanted later, the clean way is
one database per file, which the experiment shows works.

## 5. UX improvements (checkpoint 4)

- **Dashboard:** six primary indicators (planned, written, published, ready for drafting, blocked, products awaiting
  confirmation), progress bars, an attention list, quick actions, and lifecycle counters. Synthetic records are counted
  in their own collapsed block and never in the readiness figures.
- **Playground:** Basic mode (ask as a customer would, choose a synthetic persona, suggested questions) and Advanced
  mode (assumptions, comparison with an expected result, match points). A permanent notice says no AI model is
  connected. Basic mode shows earlier questions and states that each is answered on its own.
- **Product register:** filters with counts, plain terms, expandable rows, "Not commercially live" on built but
  unconfirmed products. Read-only.
- **Translation centre:** completion indicators, per-field status, placeholder and plural checks, glossary references.
  Nothing is published or approved automatically.

Screenshots: `.ai2c-evidence/` and `.ai2d1-evidence/` in the backend worktrees (not committed).

## 6. External costs

None. No AI provider, paid service or account was used.

## 7. Limitations and what was not verified

- A local run of the whole existing portal browser regression was stopped at 527 of 1,088 tests. On this computer,
  five redirect tests in `b2b-hr-to-org.spec.ts` failed (also when run alone). That file is fully mocked and is not
  touched by this work, and the same tests pass in CI on this branch, so this is treated as a local environment
  difference. The cause on this computer was not investigated further.
- The production build was not repeated locally after the review-round commits; CI built the PR head.
- The CI job `e2e-commercial` can fail intermittently at start-up (the `tsconfig.json` race in section 3). Seen once in three runs. A re-run clears it. Worth a small separate fix to the job, with your approval, since it is a CI change.
- No screen reader was used. No real phone or tablet was used.
- Kiswahili in the portal is marked placeholder text pending native review.
