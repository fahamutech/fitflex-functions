# Portal CI · intermittent test failures seen on 27 Dec 2026 (separate note)

Neither failure is in the assistant work, and neither test was changed. They are recorded so that a red run is not mistaken for a real regression, and so that someone can fix the cause.

## 1. Gym directory UAT sign-in

| | |
|---|---|
| Test | `tests/e2e/gym-directory-uat-sign-in.spec.ts`, line 70 |
| Job | Playwright e2e (commercial centre and gym directory, real backend) |
| Seen on | fitflex-portal#384 (the CI fix for the tsconfig race), first run |
| Symptom | The page's `data-state` was `missing` where the test expects `not_available` |
| Re-run | The same commit, re-run with no change, passed |
| Retries | The suite runs with `retries: 0`, so one bad timing fails the job |
| Cause | Not found. The two states differ by whether the page had the UAT sign-in status from the backend when the assertion ran, which suggests the test reads the page before the status request has settled. Not confirmed |
| Not the cause | The tsconfig race fixed by #384: that produced a compile error, not a wrong state |

## 2. Promotion analytics summary (second, unrelated)

| | |
|---|---|
| Test | `tests/e2e/admin-promotion-analytics.spec.ts`, line 67 |
| Job | Playwright e2e (1/3) |
| Seen on | `release-candidate` at `a2595fe` (the run after portal#382 merged) |
| Symptom | `page.goto: Test timeout of 30000ms exceeded` on the first navigation |
| Later runs | The same job passed on the following `release-candidate` commits |
| Cause | Not investigated. A first-navigation timeout usually means the dev server was still compiling the page |

## Suggested next step (needs approval: it changes tests or CI configuration)

- For 1: wait for the status request before asserting, or assert with a polling expectation. A small test-only change.
- For 2: warm the page before the timed step, or raise that one test's timeout.
- Until then: on a failure of either test alone, re-run the job once before treating it as real.
