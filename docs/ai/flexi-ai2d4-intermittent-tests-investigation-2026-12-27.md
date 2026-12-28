# Intermittent test failures · investigation and fixes (AI-2D4)

Prepared 2026-12-27/28. Four tests were investigated: two backend files that failed once in a full backend run, and the two portal browser tests recorded in `flexi-ai2d3-ci-note-intermittent-tests-2026-12-27.md`. None of the four is a product fault, and none is in the assistant code. No assertion was removed or loosened, and no retry was added.

| Test | Cause | Found by | Fix | Status |
|---|---|---|---|---|
| Portal: gym directory UAT sign-in | The test's own navigation raced the page's address clean-up | Reproduced 20 of 20 | Test only, fitflex-portal#389 | Open, not merged |
| Portal: promotion analytics summary | The development server takes up to about 19 s on CI to recompile a page; the test has 30 s in all | Measured on CI | Test only, fitflex-portal#390 | Open, not merged |
| Backend: `communications-qa` | A user row left behind by an interrupted earlier run on the same database | Reproduced exactly | None needed on a fresh database; a hardening is suggested | Not changed |
| Backend: `gym-ownerless-review` | The run was stalled; the script the test starts returned nothing | Same error reproduced | None needed | Not changed |

## 1. Portal · gym directory UAT sign-in

**Test:** `tests/e2e/gym-directory-uat-sign-in.spec.ts`, "an incomplete link, an old session link, or a backend that is not UAT signs nobody in". **Symptom on CI:** the page's state was `missing` where the test expects `not_available`.

**Cause.** The test opened three links one after another in the same tab. Going from one `/uat-sign-in/#…` address to the next changes only the part after `#`, which loads nothing, so the test reloaded the page after each. The sign-in page removes the link from the address bar (a link is a password until used), and the router repeats that clean-up shortly after the page has shown its result. When that late clean-up landed between the test's "go to the new link" and "reload", it wiped the new link too. The reload then opened `/uat-sign-in/` with no link, and the page correctly reported `missing`.

**Evidence.**

| Check | Result |
|---|---|
| Timeline recorded in the browser (every address change and page state) | The late clean-up runs 10 to 150 ms after the result is shown, sometimes after the next link has been set |
| Window forced open (browser slowed 8 times, a pause between the two steps), 20 runs | **20 of 20** ended in `missing`, with no redeem request sent: the CI symptom |
| Same conditions with the changed navigation, 20 runs | **0 of 20** |
| At normal speed, unchanged test, 15 + 25 + 25 runs | 0 failures: the window is a few milliseconds wide, which is why it is rare |
| Changed spec against a real backend on an isolated database, repeated 6 times | **30 of 30 passed** |

**Fix (fitflex-portal#389, branch `fix/e2e-gym-directory-uat-signin-1228`, commit `95f4dee`).** The test leaves the page before opening the next link, so each link is a real page load, as it is for a person. One helper, four lines changed. The page is untouched.

**A side finding.** The same race could make the middle step (the old `#t=` session link) pass without testing anything, because a lost link also reads `missing`. With the change, that step is really exercised.

**Not a product fault.** A person opens one link per page load.

## 2. Portal · promotion analytics summary

**Test:** `tests/e2e/admin-promotion-analytics.spec.ts`, the first test in the file. **Symptom on CI:** `page.goto: Test timeout of 30000ms exceeded`. Seen on `release-candidate` at `a2595fe` and again on fitflex-portal#387 (first attempt).

**Cause.** The browser tests run against `next dev`. It compiles a page when the page is first asked for, and drops pages that have not been used for a while. Earlier in the same job, the "every admin page on a phone" checks open every admin page, so each is compiled once and later dropped. When this file asks for `/admin/promotion-analytics` again, the server compiles it a second time, and on the CI machine that second compile is slow.

**Evidence.**

| Check | Result |
|---|---|
| Nine CI runs of this job (seven passing, two failing) | Eight had exactly one visit of 20 to 30 s at this point; always this file's first visit to `/admin/promotion-analytics` (six runs) or to `/admin/promotions` (two runs). Two went past 30 s and failed |
| Was it time-based? | No. The pause began between 589 and 725 s into the run; it follows the test, not the clock |
| Diagnostic CI run with the server's output printed (fitflex-portal#388) | `Compiled /admin/promotion-analytics in 18.6s (1124 modules)`; that test took 22.4 s |
| Memory on that run | 7 to 8 GB free throughout; the server did not restart. An early suspicion (the server restarting itself when short of memory) was ruled out by this |
| Which compiles were slow on that run | Recompiles of dropped pages: 18.6 s, 12.4 s, 12.3 s, 7 s, 6.5 s. First compiles of the same pages: 1.5 to 3 s |
| On a developer machine (same memory as the CI machine) | Not reproducible: the same recompile takes 0.4 s |

What is established: the time is spent in the development server's recompile, on CI. What is not established: why a recompile of a dropped page costs so much more than its first compile on that machine. The likely reason is that the compiler's stored work for those pages has been released by then and must be rebuilt or read back; this was not measured.

**Fix (fitflex-portal#390, branch `fix/e2e-promotion-analytics-1228`, commit `700e4ed`).** A `beforeAll` in that file asks the server once for the three pages the file opens, with its own time allowance, so the compile is no longer counted against a test's 30 seconds. No test's timeout is raised, nothing is retried, and no assertion changes. If a page cannot be served, the tests that open it still fail.

**Checked.** The changed file passes locally (12 of 12). On CI the first test fell from 22.4 s to 2.0 s: see "CI result for the fix" below.

**Left as it is, for a decision.** Other files pay for a recompile too (12.4 s and 12.3 s were measured for two other pages). They have not failed and are not changed. A general remedy would be to keep pages compiled for the length of the browser run, using the development server's own setting; that is build configuration and needs approval.

**Not a product fault.** The live portal is a static export; nothing is compiled on request.

### CI result for the fix

The fix was added to the diagnostic branch so that CI would print what the server did (fitflex-portal#388, second run):

| | Before the fix (first diagnostic run) | With the fix (second diagnostic run) |
|---|---|---|
| Where the recompiles happened | Inside the first test | In the warm-up, before any test is timed: `/admin/promotion-analytics` 7.3 s, `/admin/promotions` 11.7 s, `/admin/promotion-campaigns` 0.5 s |
| First test of the file | 22.4 s of its 30 s (18.6 s of it compiling) | **2.0 s** |
| Slowest of the file's twelve tests | 22.4 s | 6.3 s |
| The job | Passed, with 7.6 s to spare on that test | Passed |

This is one CI run with the fix, not a series. The mechanism is measured directly, so one run shows the fix does what it is meant to; whether the intermittent failure is gone can only be confirmed by the runs that follow a merge.

The sign-in fix (#389): its real-backend CI job passed, with the five sign-in tests run.

## 3. Backend · `communications-qa` and `gym-ownerless-review`

Both failed once, in one full backend run of the AI-2D3 branch that took 86 minutes instead of the usual 13 to 15 and contained single tests of 530 s, 913 s, 321 s and 624 s: the machine was stalled and the run had followed an interrupted one on the same database.

| | `communications-qa` | `gym-ownerless-review` |
|---|---|---|
| Error | `duplicate key value violates unique constraint "User_phone_userType_key"` | `Unexpected end of JSON input` |
| Where | `specs/communications-qa.specs.mjs:458` | `specs/gym-ownerless-review.specs.mjs:70` |
| Cause | The test creates users with three fixed phone numbers and removes them only at the end. A run that is cut short leaves them behind, and the next run on the same database cannot create them | The test starts `scripts/gym-ownerless-review.mjs --json` and reads its output. In the stalled run that script took 624 s and returned nothing |
| Reproduced | Yes, exactly: one leftover row inserted by hand gives 11 of 12 with the same error; removed, 12 of 12 | The same error appears when the script cannot reach its database (it exits with no output) |
| Test data, order, clean-up | Fixed data plus clean-up only at the end. Not order-dependent | No shared data. Depends on a child process finishing |
| Compared with unchanged release-candidate | 12 of 12 there too | 2 of 2 there too |

**Full runs on fresh databases** (the result that counts; a file passing by itself afterwards was not accepted as a pass):

| Code | Database | Tests | Pass | Fail | Skipped |
|---|---|---:|---:|---:|---:|
| Unchanged `release-candidate` (`2fc14db`) | `fitflex_ci_flexi_full_rc`, new | 5,476 | 5,475 | 0 | 1 |
| AI-2D3 (`4faf2e2`) | `fitflex_ci_flexi_full_d3`, new | 5,490 | 5,489 | 0 | 1 |
| AI-2D4 (working tree on `4faf2e2`) | `fitflex_ci_flexi_full_d4`, new | 5,509 | 5,508 | 0 | 1 |

The one skipped test is skipped on `release-candidate` too. CI on fitflex-functions#511 (AI-2D3) also passed.

**Suggested hardening, not done (it changes a test outside this work):** give `communications-qa` phone numbers that are unique per run, as the gym directory tests already do, so an interrupted run cannot poison the next one.

## What was not done

- No assertion was removed or loosened; no retry was added; no product code and no CI or build configuration was changed.
- fitflex-portal#388 is a diagnostic only and is to be closed without merging.
- #389 and #390 are not merged.
