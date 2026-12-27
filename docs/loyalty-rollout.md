# FitFlex Rewards: opening it at every gym

Owner decision, 2026-12-27: Rewards is tested in the current app at all existing gyms, not at one pilot gym. After that,
every onboarded gym may use it. This page covers the tools for that. **Merging this changes nothing by itself:** every
`LOYALTY*` switch stays off, no gym is opened, and the campaign job does nothing until its own switch is on.

## 1. Count what is there (read only)

```bash
bash scripts/rewards-readiness-count.sh
```

Asks for the database address (hidden, never saved) and prints totals of gyms, people, payments and visits. No names,
contacts, ids or amounts. The database refuses writes for that session. The file also works on its own, outside this
repository: it uses `psql`, or the packages of a FitFlex backend folder in `~/FitFlex`.

## 2. Open the gyms

| Command | What it does |
|---|---|
| `node scripts/loyalty-rollout.mjs` | Lists each gym as on, ready, turned off before, or not ready (with the reason). Changes nothing |
| `… --open-all --expect=<n> --db=<name> --by=<admin email> --reason="…" [--with-pass]` | Opens every **ready** gym, only if there are still `<n>` of them |
| `… --open=<gymId> …` / `… --close=<gymId> …` | Opens or closes one gym |
| `… --start-date=YYYY-MM-DD …` | Records the official Rewards start day (the cut-over day), on that day or later. A correction is a new record |

- Each gym goes through the same service as the admin route, so the gym check, the history and the audit entry are the same.
- `--open-all` never reopens a gym an admin turned off, and never touches a gym that is already on.
- `--with-pass` also lets FitFlex Pass visits earn. They earn only while the server's `LOYALTY_PLATFORM_MEMBERS` is on.
- If the server runs with `GYM_COMMERCE_GATE=enforce`, set the same for the command, or gyms with no owner are listed as ready.
- Running an action on production needs the owner's go-ahead for that action.

## 3. Campaigns that start and end by themselves

`loyaltyLifecycleJob` (`functions/loyalty-jobs.mjs`) runs the lifecycle processor every hour at :05. A campaign day begins at
00:00 EAT, so an approved campaign starts at 00:05, and one approved during its start day starts within the hour. It
needs `LOYALTY`, `LOYALTY_LIFECYCLE` and `LOYALTY_LIFECYCLE_JOB=true`. Without the last one, the processor runs only from
`POST /admin/loyalty/lifecycle/run`, as before.

Issuing rewards, expiry and reconciliation still have no schedule.
