# FBS-1.0b — authorisation hardening (implemented, dormant)

Owner approval 2026-12-17: items A, B (option B1), C and D. Plan: parent repo `docs/branded-solutions/18-fbs-1-0b-hardening-plan.md`.
Spec: `specs/fbs-1-0b-hardening.specs.mjs`. Both flags are **off by default**; with them off, behaviour is exactly as before.

## Flags

| Flag | Covers |
|---|---|
| `STAFF_SESSION_REVOCATION` | A (sessions end on revocation) and B1 (ownership transfer) |
| `STRICT_GYM_SCOPE` | C (strict gym scope, defects FBS10-D1, FBS10-D2, FBS11-D1) and D (shared staff, FBS11-D2/D3) |

Neither flag is set in any shared environment by this change. Turning them on is the owner's call per environment (decision D-FBS-26).

## What changes when the flags are on

### A — `STAFF_SESSION_REVOCATION`

| Event | Result |
|---|---|
| Owner removes a staff member | Their existing tokens get **401 `session_ended`**. The account-status lookup treats a deleted id with a `gym_staff_removed` audit row as missing, and `requireAuth` ends `gym_staff` sessions for a missing account |
| Owner removes a scope, removes a gym, or suspends the account | `User.sessionsValidAfter` is set to now and the status cache entry is dropped. Tokens issued before then get 401 `session_ended`; the next PIN sign-in carries the current ACL and gyms |
| Owner adds a scope or a gym, or renames | No session ends |

The status cache is per process (30 s). The process that made the change refuses at once; other instances within 30 s. This is the same window as account suspension today.

### B1 — ownership transfer (`STAFF_SESSION_REVOCATION`)

A gym "changes hands" when:
- an owner leaves it (admin reassignment, admin owner deletion, or the owner removing the gym from their account) while another owner holds it; or
- an owner is given a gym no other owner held.

Every `gym_staff` row at that gym is then:
- taken off the gym;
- suspended if they have no gym left;
- signed out (A);
- audited as `gym_staff_unassigned_on_transfer`.

The new owner adds back the people they want. Until 2026-12-20 this did not work: adding the email answered 409
`email_already_in_use`, and accepting an invitation answered 409 `already_staff_elsewhere`. Fixed behind the same flag:

| Way back | Result |
|---|---|
| `POST /owner/staff` with the same email | The existing account works again at the gyms given, with only the permissions given now. The row carries `reinstated: true`. The PIN in the request is ignored; the staff member signs in with their own |
| Staff invitation (`V2_INVITES`), accepted by the same Person | The same, with the invitation's permissions |

Both are audited as `gym_staff_reinstated`. Sessions from before the change of owner stay ended. It applies only to an
account left with no gym by a change of owner that was active before it. Still refused, as before:
- someone an owner had suspended before the gym changed hands (no screen or route lifts that today);
- someone who still works at another owner's gym, because one account has one permission list (per-gym permissions: FBS-1.4).

A released person whose only profile is the staff one cannot sign in to accept an invitation (`account_suspended`). They
first sign up as a member with the same account. Sign-in itself is not changed here.

Limits:
- The last owner leaving a gym does not unassign staff. That gym is already suspended pending admin review (R-03), and a later new owner triggers B1.
- Who appointed which staff member is not recorded. B1 therefore covers every staff member at the gym, including any appointed by a co-owner who stays. This is the fail-closed choice approved with B1.
- Gym-directory claim approval links owners through the same admin owner path, so it is covered.

### C — `STRICT_GYM_SCOPE`

| Defect | Site | Result |
|---|---|---|
| FBS10-D2 | `POST /owner/members` (`gymId`), `GET /owner/members?gymId=`, `POST /owner/members/:id/checkin` (`gymId`), `GET /owner/earnings?gymId=`, `GET /owner/trainers?gymId=` | **403 `not_your_gym`** when the `gymId` is not the caller's. No `gymId` keeps "all my gyms" |
| FBS10-D1 | `GET /operator/dashboard` | The settlement block is decided from the account row as it is now, not from the token's `aclPermissions` |
| FBS11-D1 | `POST /owner/trainers/:trainerId/remove` | **403 `trainer_not_at_your_gym`** when the trainer is at none of the caller's gyms (it answered `200 {ok:true}` and changed nothing) |

The manual check-in change touches check-in logic only to refuse a foreign `gymId`. Valid check-ins are unchanged.

### D — shared staff (`STRICT_GYM_SCOPE`)

A staff member is "shared" when they also work at a gym the caller does not own.

| Action by one owner | Result |
|---|---|
| Edit `gymIds` | Only the caller's part of the list is replaced; the other owners' gyms stay |
| Change the ACL or account status | **409 `staff_shared_with_other_owner`**. Both are one per account, so they would apply at the other owner's gyms. Per-gym permissions come with FBS-1.4 |
| Remove | Only the caller's gyms are unlinked (audit `gym_staff_unlinked`) and the session ends (with A on). The account is deleted only when no other owner's gym remains |

## Client impact

- Portal and app treat any 401 as "signed out" (`fitflex-portal/src/lib/api.ts`, `fitflexmobile/lib/shared/api_client.dart`). No client change is needed for A or B.
- New error codes `not_your_gym`, `trainer_not_at_your_gym` and `staff_shared_with_other_owner` show as the clients' generic error message.
  - No new English or Swahili strings were added.
  - Friendly bilingual messages are a follow-up for the portal and app, needing native Swahili review.
- Portal and app send `gymId`s from the caller's own gym list. A refusal should only appear for a stale selection. A contract check is still owed before the flag goes on anywhere shared.

## Tests

`specs/fbs-1-0b-hardening.specs.mjs` has 12 tests. Each flag-gated behaviour is checked both with the flag off (today's result, asserted) and with it on.

- The existing FBS-1.0, FBS-1.1 and route-guard lockout specs are unchanged and still pass. They run with the flags off and assert the legacy behaviour.
- Against the code before this change, 11 of the 12 tests fail. The one that passes is the B1 flag-off case.
