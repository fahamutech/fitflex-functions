# Organisation authorisation: migration to OrgMembership (Identity V2 · I5)

Organisation authorisation is moving from structures embedded on the `User` row and in the JWT to `OrgMembership`. It moves **route group by route group**, behind a compatibility layer (`src/auth/org-authz.mjs`). Legacy authorisation is not removed.

## What decides access

| | Legacy (default) | Membership |
|---|---|---|
| **Who** | Persona in the JWT (`sub`, `userType`) | The same persona; its `Person` through `User.personId` |
| **Which gyms** | `gymIds` / `gymId` on the operator's own `User` row | Gyms where the persona has an **active** `OrgMembership` |
| **What staff may do** | `aclPermissions` **in the JWT** (stale until the token expires, up to 7 days) | `aclPermissions` on **that gym's** membership, read on each request |
| **Role** | `userType` (`gym_operator` = everything, `gym_staff` = ACL) | Membership `role` (`owner` = every scope at that gym, `staff` = that membership's scopes) |
| **Status** | Only `User.accountStatus` | Membership `status`: only `active` grants anything; `suspended`, `requested`, `removed`, `left` grant nothing |

A decision under the membership model therefore considers Person + persona + organisation + membership + role + membership status.

## Modes (`V2_ORG_AUTHZ`, under the `IDENTITY_V2` umbrella)

| Value | Behaviour on migrated routes |
|---|---|
| unset / `false` (**default**) | Legacy rules only. No membership read. |
| `shadow` | **Legacy rules decide.** The membership decision is computed alongside. Every disagreement is logged (`[org-authz] mismatch …`, ids only) and counted. |
| `true` | **Membership rules decide.** Disagreements with legacy are still logged. |

- `GET /admin/identity/org-authz` (admin, `settings` scope) returns the mode and the comparison counts per route since the process started.
- If the membership read itself fails, the legacy decision is used.
- Routes that have not been migrated ignore the mode entirely.

## How a route is migrated

1. Replace `requireGymAcl('<scope>')` with `requireGymAccess('<scope>', '<METHOD path>')`. Owner-only routes add `requireGymOwner('<METHOD path>')`.
2. Wrap the operator row: `effectiveOperator(req, await resolveRequestUser(req))`. In `enforce`, its `gymIds` become the gyms the persona's active memberships grant for that scope. Services that scope by `owner.gymIds` are then limited to them without being rewritten.
3. Add the route to the table below and to `specs/identity-i5-membership-authz.specs.mjs`.
4. Run in `shadow` on production until the route shows no unexplained mismatches, then enforce.

## Migrated endpoints

**MIGRATION STATUS** is the same for every row in the two tables below: on the compatibility layer; enforced by membership only when `V2_ORG_AUTHZ=true`.

### Staff administration (`functions/owner-staff.mjs`): grants and removes authority

| Endpoint | OLD AUTHORIZATION | NEW AUTHORIZATION |
|---|---|---|
| `GET /owner/staff` | `requireAuth('gym_operator')`; staff listed for the gyms in the owner row's `gymIds` | Persona is `gym_operator`; gyms = active `owner` memberships |
| `POST /owner/staff` | Same; new staff may only be assigned to the row's `gymIds` | Same; assignable gyms = active `owner` memberships |
| `PUT /owner/staff/:id` | Same; target must share a gym in the row's `gymIds` | Same; target must be at a gym the caller actively owns |
| `POST /owner/staff/:id/remove` | Same | Same |

### Member management (`functions/owner-members.mjs`)

| Endpoint | OLD AUTHORIZATION | NEW AUTHORIZATION |
|---|---|---|
| `POST /owner/members` | `requireAuth('gym_operator','gym_staff')` + `requireGymAcl('members')` (JWT ACL); gyms from the row's `gymIds` | Owner, or staff with an **active** membership whose ACL has `members`; gyms = those memberships' gyms |
| `GET /owner/members` | Same | Same |
| `GET /owner/members/:memberId` | Same | Same |
| `GET /owner/members/:memberId/checkin-summary` | Same | Same |
| `GET /owner/members/:memberId/checkins` | Same | Same |
| `GET /owner/members/:memberId/payments` | Same | Same |
| `POST /owner/members/:memberId/checkin` | Same, with scope `checkins` | Same, with scope `checkins` |
| `POST /owner/members/:memberId/renew` | Same | Same |
| `PATCH /owner/members/:memberId` | Same | Same |
| `POST /owner/members/:memberId/suspend` | Same | Same |

**What changes for these routes under `enforce`:**
- A staff member whose ACL was reduced, or who was suspended or removed at a gym, loses access **on the next request** instead of when their token expires.
- Staff with different permissions at different gyms act only at the gyms where the scope is granted.
- An owner acts only on gyms they actively own.

### Gym operations (FBS-1.0, 2026-12-17)

Every route below was `requireAuth('gym_operator','gym_staff')` + `requireGymAcl('<scope>')` (JWT ACL) with gyms from the row's `gymIds`. It is now `requireGymAccess('<scope>', '<label>')`, and the handler's operator is `effectiveOperator(...)` unless noted. With `V2_ORG_AUTHZ` unset the decision, status and body are exactly as before (`specs/fbs-1-0-authz-coverage.specs.mjs` checks all 105 owner/operator routes against 12 token kinds). Under `enforce`: owner, or staff with an **active** membership whose ACL has the scope; gyms = those memberships' gyms.

| Module | Endpoints | Scope | Org-authz label | Notes |
|---|---|---|---|---|
| `checkins.mjs` | `GET /operator/gyms/:gymId/entrance-qr`, `POST /operator/verify-qr`, `POST /operator/checkins`, `GET /operator/checkins` | `checkins` | `<METHOD path>` | |
| `owner-gyms.mjs` | `GET /owner/invoices`, `GET /owner/earnings` | `payments` | `<METHOD path>` | |
| `owner-gyms.mjs` | `GET /owner/gyms/:gymId/checkins` | `checkins` | `<METHOD path>` | |
| `owner-gyms.mjs` | `PUT /owner/gyms/:gymId` | `gyms` | `<METHOD path>` | |
| `owner-gyms.mjs` | `POST /owner/gyms` | `gyms` | `<METHOD path>` | Handler keeps the **stored** row: `createGym` saves `owner.gymIds` + the new gym, and a membership-scoped copy would drop the owner's other links. Creating a gym acts on no existing gym. |
| `owner-gyms.mjs` | `POST /owner/gyms/:gymId/delete` | `gyms` | `<METHOD path>` | Handler keeps the stored row (same reason). Under `enforce` an owner must also hold an active membership at `:gymId` (else 403 `not_your_gym`); staff still get `owner_only`. |
| `owner-gyms.mjs` | `POST /owner/trainers`, `POST /owner/trainers/:trainerId`, `POST /owner/trainers/:trainerId/remove`, `GET /owner/trainers`, `GET /owner/trainers/pending`, `POST /owner/trainers/:trainerId/decision` | `trainers` | `<METHOD path>` | |
| `owner-settlements.mjs` | `GET /owner/settlements`, `GET /owner/settlements/:id` | `payments` | `<METHOD path>` | |
| `gym-reviews.mjs` | `GET /operator/gym-reviews` | `gyms` | `<METHOD path>` | |
| `gym-sharing.mjs` | `GET /owner/engagement` | `members` | `<METHOD path>` | |
| `social.mjs` | the six `/owner/groups…` routes | `members` | `ANY /owner/groups*` | One shared guard; `gymOwner` resolves through `effectiveOperator`. |
| `challenges.mjs` | the eleven `/owner/challenges…` routes | `members` | `ANY /owner/challenges*` | One shared guard; `gymCreator` resolves through `effectiveOperator`. |
| `communications.mjs` | the 35 `/owner/communications…` routes (segments, audience preview, campaigns, templates, history, automations, analytics) | `communications` | `ANY /owner/communications*` | `gymSender` keeps its fresh account checks; under `enforce` its gyms are **intersected** with the gyms the `communications` memberships grant (never widened). |

## Still on legacy rules

| Group | Routes | Current authorization | Why |
|---|---|---|---|
| `GET /operator/dashboard` (`checkins.mjs`) | 1 | `requireAuth('gym_operator','gym_staff')`; settlement block from the JWT `aclPermissions` (`payments`) | Scope-less by design: any staff member sees the basic dashboard. A scope-less `requireGymAccess` would refuse all staff with org-authz off. See the FBS-1.0 matrix. |
| `GET /owner/gyms` (`owner-gyms.mjs`) | 1 | `requireAuth('gym_operator','gym_staff')` + row `gymIds` | Same. |
| Vendor (`functions/shop.mjs`) | all | `requireVendorPermission` (JWT) and `req.user.vendorId \|\| req.user.sub` | Not gym tenancy. |
| Vendor invitations (`functions/invitations.mjs`, I6 slice C) | 5 | `requireAuth('vendor')` and `:vendorId` = the caller's own id | Not gym tenancy. |
| Corporate / B2B | all | The B2B module's own organisation-user rules (not `OrgMembership`) | Not gym tenancy. |
| Platform admin | all | `requireAcl` (portal staff ACL in the JWT) | Not gym tenancy. |

Two migrated routes keep their legacy guard **as well as** `requireGymAccess`, so under `enforce` they need the scope in the token **and** an active membership with it (their handler's gym set is still the row's `gymIds`):
- `GET /owner/members/:memberId/activity` (gym sharing): `requireGymAcl('members')` + `requireGymAccess('members', …)`.
- `GET /owner/members/:memberId/communications` (communications): `requireGymAcl('communications')` + `requireGymAccess('communications', …)`.

Before the route-guard fix (#199) both got a membership check (with `members`) from `GET /owner/members/:memberId`'s guard, which ran on the sub-paths. Declaring it on the routes keeps them membership-checked under `enforce`. FBS-1.0 left both exactly as they were.

Turn `enforce` on only after every label above has run clean in `shadow` (`GET /admin/identity/org-authz`).
