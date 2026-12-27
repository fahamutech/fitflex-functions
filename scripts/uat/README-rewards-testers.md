# Signing in as the made-up Rewards people (UAT app and UAT portal)

The Rewards seeds ([README-rewards-demo.md](README-rewards-demo.md)) make people without a phone number or a PIN, so nobody could sign in as them on a phone. `rewards-testers.mjs` gives each of them a made-up number and, when a session starts, one shared test PIN.

It works only on a UAT backend (`FITFLEX_ENV=uat`, a `fitflex_uat_*` database, the restricted UAT account). Production has none of these people, numbers or commands.

## Before

In `~/.fitflex-uat/uat.env`:

```
UAT_REWARDS=true
UAT_LOYALTY_CODE_HMAC_KEYS=uat1:<output of: openssl rand -hex 32>
UAT_REWARDS_CAMPAIGNS=true
```

The database must be migrated to this checkout (`scripts/migrate.mjs`). The people are added **beside** the data already there; do not use `reset` to get them, it wipes everything.

## Commands

| Command | What it does |
|---|---|
| `node scripts/uat/uat.mjs rewards-setup` | stops the backend, makes the gyms, campaigns and people, gives each a number. No PIN yet. Run `start` afterwards. Running it twice changes nothing. |
| `node scripts/uat/uat.mjs rewards-pins --session-starting` | one new random PIN for everyone, printed once with the list of who is who. Ends older sessions. |
| `node scripts/uat/uat.mjs rewards-tick` | starts approved campaigns whose start date has come, and closes ended ones. No schedule does this, so run it after a reviewer approves a campaign. |
| `node scripts/uat/uat.mjs links --session-starting --only=rewards --testers=t1,t2` | one-time portal links for FitFlex campaign reviewers (`loyalty`). They are portal staff, and portal staff never sign in with a PIN. |
| `node scripts/uat/uat.mjs rewards-list` | who they are and whether they can sign in now |
| `node scripts/uat/uat.mjs rewards-revoke` | removes the PIN and ends their sessions. Use it with `revoke --all` when testing ends. |
| `node scripts/uat/uat.mjs rewards-setup --again` | a fresh set of people for another round (rewards are used once). The numbers move to the new people. |

## Who

Numbers are `07000000` plus the two digits. `TESTERS` in `rewards-testers.mjs` is the full list.

- **01 to 08** members of Zanzibar Fitness Centre and Stone Town Strength: five with a reward ready, one lapsed, one who used theirs, one with nothing yet.
- **11 to 18** members for the FitFlex Pass cases (eligible, Pass ended, too few visits, welcome credits, rejoin, moved, direct only).
- **21, 22** owners. **23** manager. **24, 25, 26** reception. **27** staff without a Rewards permission.

A new campaign is tested at Stone Town Strength: manager 23 makes it, owner 21 sends it, a reviewer approves it on the portal, `rewards-tick` starts it, member 08 joins, reception 26 scans.

## Safety

- One random PIN for all of them: they are made up, and the backend is reachable only on the testers' own Wi-Fi. It is stored only as the usual PIN hash and never written to a file.
- UAT has no SMS sender, so nothing is ever sent to these numbers.
- The script stops if a tester number belongs to anyone not named "Demo …".
- Known limit: signing out of the portal as `uat_gd_rewards…` clears the browser only. The server session ends after 8 hours, or at once with `revoke`.

The path is covered by `specs/uat-rewards-testers.specs.mjs`, which signs in every person on a throw-away database.
