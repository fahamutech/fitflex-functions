# FBS-1.1 — tenant isolation suite: test matrix

FitFlex Branded Solutions, slice FBS-1.1. Branch `feat/fbs-1-1-isolation-suite-1217`, stacked on `feat/fbs-1-0-authz-coverage-1217`; merge FBS-1.0 first.

Specs:
- `specs/fbs-1-1-tenant-isolation.specs.mjs` (19 tests)
- `specs/fbs-1-1-staff-revocation.specs.mjs` (8 tests; findings in `fbs-1-1-revocation-findings.md`)

Both run on the isolated CI database (`FITFLEX_USE_CI_DB=1`) with synthetic rows only. Each test runs with `V2_ORG_AUTHZ` **off** (production today), **shadow** and **enforce** by setting the variable inside the test process. No shared or production setting is touched.

## Fixtures

Organisations are **logical groupings**: no organisation table exists until FBS-1.2, and no schema was added.

| Fixture | Built as |
|---|---|
| Org A | Owner A (`gym_operator`) with gyms **A1**, **A2** |
| Org B | Owner B with gym **B1** and a **suspended** gym (status and commercialStatus `suspended`) |
| Independent gym C | Owner C with gym **C** |
| Directory-only gym | `commercialStatus: none`, `ownershipStatus: unclaimed`, `origin: directory`, no owner |
| Branch manager A1 | `gym_staff` at A1: members, checkins, payments, trainers, gyms, communications |
| Receptionist A1 / B1 | `gym_staff` with `checkins` only |
| Trainer A1 / B1 | Trainer accounts and profiles linked to A1 / B1 |
| Multi-gym staff | `gym_staff` at A1 + A2; membership ACL `members, checkins` at A1, `checkins` only at A2 |
| Revoked staff | Built per test in the revocation spec: removed, permissions reduced, suspended |
| Direct members | Direct plan at A1, A2, B1 and at the suspended gym, each with a visit |
| Member with several memberships | Direct plans at A1 **and** B1, a visit at each |
| FitFlex network visitor | A `platform_pass` visit at A1, no direct plan |
| Platform admin | `admin` account |

## Results by capability

Status labels: **Passing** (asserted and green in all three modes unless a mode is named), **Not yet implemented** (no such capability exists in the product), **Not tested** (exists, not covered by this suite).

| # | Capability | Verification points covered | Off (legacy) | Shadow | Enforce | Status |
|---|---|---|---|---|---|---|
| 1 | Member directory | same-org success; cross-org denial; `?gymId=` of another org never widens; network visitor listed as `fitflex`, never `direct` | Isolated | Isolated | Isolated | Passing |
| 2 | Member details, visits, payments | cross-org 403 `not_your_member` for owner and staff; a shared member shows only this org's visits | Isolated | Isolated | Isolated | Passing |
| 3 | Memberships and renewals, edit, suspend | cross-org renew / edit / suspend / manual check-in refused; **no rows written** (subscriptions, visits, account) | Isolated | Isolated | Isolated | Passing |
| 4 | Direct vs network visitor | manual (direct) check-in of a network visitor → 409 `direct_membership_required` | Same | Same | Same | Passing |
| 5 | Check-in and QR validation | invalid token 401; a **valid** member QR for another org's gym → 403 `not_your_gym` on verify and desk check-in, no visit written; desk list and gym visit history stay in the org | Isolated | Isolated | Isolated | Passing |
| 6 | Trainers | list never includes another org's trainer; removing another org's trainer changes nothing | Isolated (see FBS11-D1) | Same | Same | Passing, with a known defect |
| 7 | Activity / progress and consent | activity view shows only the org's own gyms; the member's per-gym sharing switch (gym workouts off at A1) is honoured; a stranger is 404 | Isolated | Isolated | Isolated | Passing |
| 8 | Communications and push audiences | foreign `gymId` refused; the org's audience never contains another org's member; receptionist without `communications` refused | Isolated | Isolated | Isolated | Passing |
| 9 | Gym profile | editing another org's gym or a directory-only gym → 403 `not_your_gym`, no change; "my gyms" lists only the org's gyms; nobody holds a role at a directory-only gym | Isolated | Isolated | Isolated | Passing |
| 10 | Transactions, earnings, statements | invoices and earnings only for the org's gyms; statements for another org's gym are empty; staff without `payments` refused | Isolated | Isolated | Isolated | Passing |
| 11 | Engagement, reviews, groups, challenges | foreign `gymId` → 403 `not_your_gym`; a challenge for another org's gym is refused and not created; two gyms and no `gymId` → 400 `gymId_required` | Isolated | Isolated | Isolated | Passing |
| 12 | Staff administration | staff (any scope) cannot administer staff; an owner neither lists nor edits another org's staff (no change written) | Isolated | Isolated | Isolated | Passing |
| 13 | Branch staff restriction | receptionist (checkins only) is refused members, payments, trainers, communications, engagement, reviews, statements; desk list works | Same | Same | Same | Passing |
| 14 | Multi-gym staff keep only assigned permissions | `members` at A1 only | **LEGACY GAP**: the token's `members` applies at A2 too | = legacy | **Intended**: A2 members hidden | Passing (gap documented) |
| 15 | Missing / invalid tenant context | unknown gym → 403; staff account with no gym | Empty list (guard passes) | Same | 403 (no membership) | Passing |
| 16 | Suspended gym | no new manual visit; owner still reads its history; no visit written | Same | Same | Same | Passing |
| 17 | Suspended staff account | 403 `account_suspended` everywhere | Same | Same | Same | Passing |
| 18 | Admin rules | admin, member and trainer tokens refused on gym operator routes; a gym owner refused on an admin route | Same | Same | Same | Passing |
| 19 | No side effects on denial | asserted inside 3, 5, 6, 9, 11, 12, 16 (row counts and values before and after) | — | — | — | Passing |

**Passing in every mode** means today's production behaviour (off) already isolates these paths. This suite now protects that behaviour against regressions. Where enforce differs (14, 15 and the revocation cases) the difference is the intended secure behaviour that `V2_ORG_AUTHZ=true` would bring. It is **not** switched on anywhere.

## Defects found by the suite (asserted as they are; not fixed)

| Id | Behaviour | Risk | Proposed fix (needs approval) |
|---|---|---|---|
| FBS11-D1 | `POST /owner/trainers/:id/remove` for another org's trainer answers `200 {ok:true}` and changes nothing | Misleading success; reveals that the trainer id exists | 403 `trainer_not_at_your_gym` when the trainer shares no gym with the caller |
| FBS11-D2 | `PUT /owner/staff/:id` by one owner **replaces** a shared staff member's whole `gymIds` and `aclPermissions`, including another owner's gym | Cross-owner write on a shared staff account | Edit only the caller's gyms; keep per-gym ACL on the membership (FBS-1.4) |
| FBS11-D3 | `POST /owner/staff/:id/remove` deletes the staff **account**, including for the other owner | Cross-owner deletion | End only the caller's gym link; delete the account only when no gym is left |
| FBS10-D1 | `GET /operator/dashboard` settlement block decided by the JWT ACL | Stale `payments` shows settlement figures for up to 7 days | Read scope from the row or the membership |
| FBS10-D2 | A foreign `gymId` is silently replaced by the caller's own gyms in several services | No leak; a misleading answer; a manual check-in can land on a different branch | Refuse with 403 `not_your_gym` |

## Not yet testable, or not tested here

| Area | Why | Label |
|---|---|---|
| Organisation-level roles (org admin over several gyms), branch manager as its own role | No organisation entity or role model yet (FBS-1.2 / FBS-1.4). A "branch manager" is modelled as a broadly scoped staff member | Not yet implemented |
| Multiple brands per organisation (D-FBS-02) | No brand model | Not yet implemented |
| Gym-to-organisation backfill and participation model | FBS-1.3 / FBS-1.7; no backfill authorised | Not yet implemented |
| Products / gym custom passes | Already on org-authz since I6, with their own specs (`gym-passes*.specs.mjs`); not re-run cross-org here | Not tested (in this suite) |
| Reports / exports (CSV) | No owner export route on the migrated set was exercised | Not tested |
| Partner media (`/partner/media*`) | Own service checks, outside the inventory | Not tested |
| Commercial arrangements, partner plans | Admin-only management; the gym side is read-only | Not tested (admin rule checked on one route only) |
| Marketing consent and quiet hours in communications | Belong to the communications module's own specs | Not tested (in this suite) |
| Real push delivery, camera QR, device sessions | Need a real device | Not tested |
| Firebase / PIN-login token issue and expiry in production (7 days) | Tokens are minted in-process here | Not tested |
| Multi-instance behaviour of the 30-second account-status cache | Single process in tests | Not tested |
| Performance of membership lookups under enforce | Not a correctness test | Not tested |

**Guard migration is not tenant isolation.** FBS-1.0 puts every gym operator route on the compatibility layer, and this suite shows today's paths keep organisations apart. Enforce, organisation entities, org roles, the fixes for FBS11-D1..D3 and FBS10-D1..D2, and the items above are still open.
