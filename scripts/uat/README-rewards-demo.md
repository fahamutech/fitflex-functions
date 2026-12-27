# FitFlex Rewards — local UAT demo data (M6c member, M6d partner)

`rewards-m6c-demo.mjs` puts a **synthetic** Rewards world into an **isolated local database**, using the real services. It is for browser UAT on this machine only.

## Safety

The script refuses to run unless all of these hold:

- `FITFLEX_USE_CI_DB=1` and `DATABASE_URL_CI` point to a server on this machine (`localhost`, `127.0.0.1` or `::1`).
- The database is named `fitflex_ci_*` or `fitflex_uat_*`.
- `NODE_ENV` is not `production`.
- The Rewards flags listed below are `true`, and `LOYALTY_CODE_HMAC_KEYS` holds a throw-away local key.

Other guarantees:

- It never reads `DATABASE_URL` and never prints a connection string.
- Every person, gym, campaign and visit is synthetic (names start with "Demo").
- The permissions it creates (staff `loyalty_redeem` and `loyalty_manage`, the case decision-maker scope) exist only in this throw-away database. No live permission, account or credential is touched.
- The output file holds local test sessions signed with this machine's `JWT_SECRET`. It is written with mode 600. Keep it out of git and delete it after UAT.

## Seed

```bash
createdb fitflex_ci_rewards_uat   # or any fitflex_ci_* / fitflex_uat_* name; then run the migrations (npm run db:setup:ci)
export FITFLEX_USE_CI_DB=1 DATABASE_URL_CI=<local URL to that database>
export LOYALTY=true LOYALTY_CAMPAIGNS=true LOYALTY_ENROLMENT=true LOYALTY_STAMPS=true \
  LOYALTY_ISSUANCE=true LOYALTY_REDEEM=true LOYALTY_REDEMPTION_CORRECTIONS=true \
  LOYALTY_CODE_HMAC_KEYS="uat1:$(openssl rand -hex 32)"
node scripts/uat/rewards-m6c-demo.mjs /path/outside/the/repo/rewards-demo.json
```

The script is safe to run again on the same database. Each run adds its own gyms, campaign and people.

## What it makes

| Key in the output file | Who | Use |
|---|---|---|
| `ready` (Demo Esther) | member, reward ready | M6c member journey |
| `lapsed` (Demo Faraji) | member whose membership ended after earning | reward still usable (D-R46) |
| `older` (Demo Grace) | member who used a reward 35 days ago (`references.older`) | late report path |
| `other` (Demo Hamisi) | another member | isolation between members |
| `spare` (Demo Imani) | member with an untouched reward | Home and an expired code |
| `juma` … `rehema` (8) | members with a reward ready | one per M6d partner scenario (confirm, unavailable, cancel, expiry, new code, wrong gym, two staff, …) |
| `owner` | owner of **both** demo gyms | gym picker, gym change during validation (D-R64) |
| `staff` / `staff2` | receptionists with `loyalty_redeem` at the main gym | confirm; two staff confirming at once |
| `manager` | staff with `loyalty_manage` only, at both gyms | must be refused at redemption (M6D.1); makes a new campaign at the second gym |
| `fresh` (Demo Salma Ali) | direct member of the second gym, no card | joins the campaign made there during the test |
| `ordinary` | staff with no Rewards permission | must be refused |
| `secondStaff` | `loyalty_redeem` at the second gym only | refused at the main gym (wrong gym) |
| `admin` | FitFlex support (`loyalty`) | information requests |
| `deciderA/B/C` | `loyalty` + `loyalty_redemption_admin` | independent decisions and appeals (D-R59) |

The output file also includes `gyms.main`, `gyms.second`, `campaigns.smoothie`, `rewards.<key>` and `made` (the list used by cleanup).

## M5B audiences and welcome credits (`rewards-m5b-demo.mjs`)

Run it after `rewards-m6c-demo.mjs`, in the same database, with `LOYALTY_PLATFORM_MEMBERS=true` and `LOYALTY_WELCOME_CREDITS=true` added for this process:

```bash
node scripts/uat/rewards-m5b-demo.mjs /path/outside/the/repo/rewards-demo.json /path/outside/the/repo/rewards-m5b.json
node scripts/uat/rewards-m5b-demo.mjs --cleanup /path/outside/the/repo/rewards-m5b.json
```

It adds four demo gyms, each with one 3-stamp campaign: combined (direct + FitFlex Pass, 2 welcome credits), direct-only, Pass-only, and Pass-only after three visits. It also adds these members:

| Session | Who | Used for |
|---|---|---|
| `passNew` | active Pass, recent visits to all three gyms, not joined | Pass visitor discovery; direct-only shown but not joinable |
| `passExpired` | Pass ended 2 days ago, visited 5 days ago | still offered inside the look-back window |
| `directM` | direct member at the direct-only gym, also visits the Pass-only studio | sees direct-only; Pass-only not joinable |
| `creditsOff` | 2 qualifying Pass visits, not joined | join with `LOYALTY_WELCOME_CREDITS` off → 0 of 3 |
| `credits` | 2 qualifying Pass visits, not joined | first join with welcome credits on → 2 of 3 |
| `rejoin` | joined with 2 welcome credits | leave and rejoin → 0 of 3 |
| `moved` | joined on a Pass, then took a direct membership | progress kept (2 of 3) |
| `outside` | visits 35–45 days ago plus one 3 days ago | only the in-window visit is credited (1 of 3) |
| `fewVisits` | 1 Pass visit at a gym whose campaign asks for 3 | sees why it cannot be joined yet (`visits_required`) |
| `owner3` | owner of the four gyms | |

The shared checks and cleanup live in `rewards-demo-common.mjs` and are used by both seeds.

## Clean up

```bash
node scripts/uat/rewards-m6c-demo.mjs --cleanup /path/outside/the/repo/rewards-demo.json
```

Cleanup removes exactly what that run made: its gyms, people, visits, memberships and every Rewards row attached to them. It also works after a run that stopped half-way, because the file is written as the run goes. It refuses if the file was seeded in a different database. To bypass the append-only guards it uses `session_replication_role = replica` inside one transaction, which is allowed only on the isolated local database checked above. The programme activation row stays, because later runs reuse it.

## Browser and phone

To sign in as these people in the UAT app on a phone, see [README-rewards-testers.md](README-rewards-testers.md).

This data drives **browser** UAT: Flutter web against a local backend, with a fake camera for QR. Camera scanning on a real phone, push notifications and app background/resume on iOS and Android still need a **real device** and are reported separately.

## Optional: campaign-management UAT profile (M7, D-R122)

The device UAT environment (`scripts/uat/uat.mjs`, settings in `~/.fitflex-uat/uat.env`) has two Rewards profiles. Both use the same isolated database, fake providers and synthetic accounts; neither is read by any production or release build.

| Profile | `uat.env` | Backend switches added | Portal build | App build |
|---|---|---|---|---|
| M6f baseline (unchanged) | `UAT_REWARDS=true` + UAT code key | the nine in `REWARDS_UAT_FLAGS` | `NEXT_PUBLIC_LOYALTY_PARTNER_REDEMPTION` | `LOYALTY_REWARDS`, `LOYALTY_REDEMPTION`, `LOYALTY_PARTNER_REDEMPTION` |
| Campaign management | the baseline **plus** `UAT_REWARDS_CAMPAIGNS=true` | also `LOYALTY_LIFECYCLE` (starts and ends campaigns on their dates) | also `NEXT_PUBLIC_LOYALTY_CAMPAIGNS` | also `--dart-define=LOYALTY_PARTNER_CAMPAIGNS=true` |

- `UAT_REWARDS_CAMPAIGNS=true` without `UAT_REWARDS=true` is refused with a plain message.
- Leaving `UAT_REWARDS_CAMPAIGNS` out gives exactly the M6f baseline; a spec checks that the only difference between the two profiles is the campaign switch.
- The app switch is a build argument. A local simulator or web build passes it by hand; the UAT APK workflow is not changed by this profile.
- Rebuild the UAT portal after changing the profile (`uat.mjs` builds it with the profile's switches); `uat.mjs status` then reports the campaign profile as its own line.
