# Every FitFlex Pass opens every gym level (`PASS_ALL_GYMS`)

**Off by default.** With the switch off, or for a tier whose Settings row has no `allGyms`, nothing changes: a pass
opens the levels its `gymAccess` covers and every visit counts once.

## The rule

Every pass opens Standard, Mid-tier, Premium and Luxury/Executive gyms. A visit to a higher level uses up more of the
pass: 1, 2, 4 and 8, the same for every pass. A pass has a **budget** of these and a **highest number of visits** a
cycle, and may have a **highest number of Luxury visits** (`maxLuxury`), so that Luxury alone never uses up the pass. They
live in the tier's Settings row: `allGyms: { "budget": 16, "maxVisits": 30, "maxLuxury": 1 }`.

Proposed values, and what a member can do with them when all visits are at one level:

| Pass | budget | maxVisits | maxLuxury | Standard | Mid-tier | Premium | Luxury |
|---|---|---|---|---|---|---|---|
| Basic | 16 | 30 | 1 | 16 | 8 | 4 | 1 |
| Pro | 40 | 30 | 3 | 30 | 20 | 10 | 3 |
| Premium | 96 | 30 | 6 | 30 | 30 | 24 | 6 |
| Executive | 224 | 30 | - | 30 | 30 | 30 | 28 |

With all its Luxury visits used, a pass still gives, at Standard, Mid-tier or Premium: Basic 8, 4 or 2; Pro 16, 8 or 4;
Premium 24, 24 or 12.

Basic keeps its rule of one gym a day.

**Members and gyms never see a budget or a weight.** They see how many times the pass still opens each level. The API
returns only that, and `publicCheckin` removes `passVisit` from a check-in.

A gym whose day price is above its level (over 5,000 at Standard, 10,000 at Mid-tier, 20,000 at Premium, 40,000 at
Luxury) counts as the level its price belongs to: `passLevel` on the public gym says which. Above 40,000 it is
`above_luxury` (16), which is never listed as a level and counts towards `maxLuxury`.

## What the API adds while it is on

- `GET /passes`, `GET /subscription-tiers`, `GET /me/upgrade-options`: `visitsByLevel: [{ level, visits }]`. `visits`,
  `visitCap` and `gymAccess` stay for older apps (the most visits the pass can give; every gym).
- `GET /me`: `passVisits: { visitsMade, levels: [{ level, listed, left, max, after }] }`. `after` is what each level is
  left with once one visit is made at that level. `visitCap - visitsUsed` stays right for older apps.
- `GET /gyms`, `GET /gyms/:id`: `passLevel`.
- `POST /operator/verify-qr`, the browser check-in preview and `POST /me/checkins/scan` with `{ preview: true }`
  (records nothing): `passVisits`, `passLevel` and `drops`
  (`[{ level, from, to }]`: higher levels that lose a visit if this one is made). `visitCap - visitsUsed` (and
  `visitsLeft`) is the visits left **at this gym**.
- A recorded check-in and a `visits_exhausted` refusal: `passVisits`.

## Switching over

Set `allGyms` on the tiers first, then the switch. A pass already held keeps its dates; its past visits this cycle count
by the level of the gym they were made at (`Checkin.gymTier`). With the values above nobody has fewer visits left than
the day before. Turning the switch off returns to the older rule at once.

Do not open a higher `gymAccess` for a tier instead: it would let every visit count once at a Luxury gym.

## Settlement

`Checkin.passVisit` freezes the level a visit counted as and the limits it was accepted under. Settlement holds such a
visit to those limits instead of `PassTierVersion.visitAllowance`, so a gym is paid for every visit the door accepted.
Visits from before the switch-over stay on the older allowance. For a member cycle with such visits a gym is never paid
more than its visits at its daily wholesale rate. The network limit (75% of what the member paid) is unchanged.
