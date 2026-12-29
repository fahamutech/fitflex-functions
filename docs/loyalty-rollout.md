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

## 4. Approved partners get Rewards by themselves

Founder decision, 2026-12-30: Rewards is available at every approved partner gym, with no separate step per gym. This
includes a directory gym once it is claimed, set up and activated. Switch: `LOYALTY_AUTO_ENABLE` (needs `LOYALTY`), off by
default. While it is off, section 2 is the only way to open a gym.

| Gym | What happens |
|---|---|
| Becomes an approved partner (KYC approved, admin adds or activates it, directory gym activated) | Opened at once |
| Already an approved partner, never opened (the backfill) | Opened by `loyaltyAutoEnableJob`, hourly at :40 |
| Opened before | Left exactly as it is |
| Turned off by an admin | Stays off, also after it is suspended and approved again |
| Directory listing, being set up, suspended, closed, merged, no owner, or a former listing whose owner's KYC is not approved | Not opened; the next hourly run looks again |

- It opens the module only. No campaign is created, submitted or approved. The owner sets up the first campaign and FitFlex
  approves it, as before.
- It allows gym members, and FitFlex Pass visitors while `LOYALTY_PLATFORM_MEMBERS` is on. A campaign that includes Pass
  visitors still needs FitFlex's review of that exposure. Sponsored members stay an admin's choice.
- Each opening is written to the Rewards history and the audit log with actor `system:loyalty-auto-enable`.
- See first how many it will open: `node scripts/loyalty-rollout.mjs` (read only), under "Ready to open".

**Going back.** `LOYALTY_AUTO_ENABLE=false` stops further openings at once and changes no gym. One gym: turn it off on its
admin Rewards page, or `--close=<gymId>`; it is not reopened. Every gym opened this way has `updatedBy =
'system:loyalty-auto-enable'`. All of Rewards: `LOYALTY=false`.
