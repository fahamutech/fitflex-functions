# Partner plans — P1 foundation

Status: built dormant. Nothing is charged, and no route refuses anything because of a plan.
Design and decisions: parent repo `docs/plans/partner-monetisation-assessment-2026-11-29.md` (owner authorisation 2026-11-29).

Code: `functions/partner-plans.mjs`, `src/services/partner-plan-service.mjs`, `src/shared/partner-plans.mjs`,
migration `db/migrations/20270220090000-partner-plans-foundation.cjs`, tests `specs/partner-plans.specs.mjs`.

## 1. Switches

| Variable | Values | Effect |
|---|---|---|
| `PARTNER_PLANS` | unset (default) / `on` | Unset: all five routes answer `404 feature_disabled` before sign-in is checked. On: the routes read and answer. |
| `PARTNER_PLANS_ENFORCE` | unset or `off` (default) / `shadow` / `enforce` | Needs `PARTNER_PLANS`. **P1 only reports this value** on the admin routes. No route consults a plan in any mode. Later phases use it. |

Both are off on every server. Turning `PARTNER_PLANS` on changes nothing for partners except that the read routes answer.

## 2. Who is billed

| Signed-in as | Partner type | Billing subject |
|---|---|---|
| `gym_operator` | gym | the owner's own account (`gym_owner`, their `User.id`) — one plan for all their gyms |
| `gym_staff` | gym | the **billing owner** of their gym |
| `trainer` | trainer | the trainer (`User.id`) |
| `vendor` | vendor | the vendor (`User.id` = `Vendor.id`) |
| `vendor_staff` | vendor | their vendor |

- A gym's billing owner: the owner designated through the Commercial Management Centre (P2, `docs/partner-commercial-api.md` §7) while still an owner of the gym; otherwise, as a temporary fallback, `Gym.payoutOwnerId` when it names one of the gym's open owner accounts, otherwise the gym's oldest open owner account (by `createdAt`, then id).
- Gyms of a gym account: the stored `gymIds` when `V2_ORG_AUTHZ` is off or `shadow`; ACTIVE `OrgMembership` rows when it is `enforce` (the same rule as `requireGymAccess`).
- The stored account is re-read on every request. A token for a role the account no longer holds is `403 acl_forbidden`.
- Staff inherit the plan; they gain no permission from it. Every other route keeps its own role and ACL guard.
- Entitlements are never put in the session token.

## 3. Entitlements

A plan version stores `{ "features": { "<key>": true|false }, "limits": { "<key>": n } }`.

- `"*"` is the fallback for any key not listed. `-1` means unlimited.
- A feature not listed and with no `"*"` is **off**; a limit not listed and with no `"*"` is **0** (fail closed).
- The seeded default plans are `{ "features": { "*": true }, "limits": { "*": -1 } }`: everything partners can do today.
- A live override (approved by a second person, started, not expired, not revoked) **replaces** the value of one key for one billing account.
- Add-ons will merge between the plan and the overrides (assessment §8A.3). Not in P1.

Helpers for later phases: `hasFeature(entitlements, key)`, `limitOf(entitlements, key)` and
`partnerPlanService.entitlementsFor(claims)`. Nothing calls them from a route yet.

## 4. Routes (all `GET`, all read-only)

### `GET /partner/plans` — partner roles
The active plans for my partner type that have an approved version in force, lowest `rank` first.

```json
{ "partnerType": "gym",
  "plans": [ { "key": "free", "partnerType": "gym", "name": "Free", "nameSw": "[SW-PENDING] Free", "rank": 0, "isDefault": true,
               "version": 1, "priceTzs": 0, "currency": "TZS", "billingPeriod": null, "trialDays": 0, "graceDays": 0,
               "entitlements": { "features": { "*": true }, "limits": { "*": -1 } } } ] }
```

### `GET /me/partner-plan` — partner roles
My organisation's plan. Query `gymId` for gym staff: required when their gyms are billed to different owners (`409 gym_context_required` + `gymIds` without it); no gym is ever picked for them.

```json
{ "partnerType": "gym",
  "billingSubject": { "type": "gym_owner", "self": false, "gymId": "gym_…" },
  "plan": { "key": "free", "partnerType": "gym", "name": "Free", "nameSw": "[SW-PENDING] Free", "rank": 0, "isDefault": true },
  "version": { "version": 1, "priceTzs": 0, "currency": "TZS", "billingPeriod": null, "trialDays": 0, "graceDays": 0 },
  "isDefaultPlan": true, "subscription": null,
  "entitlements": { "features": { "*": true }, "limits": { "*": -1 } },
  "restrictionsApplied": false }
```

| Status | Body | When |
|---|---|---|
| 401 | `unauthenticated` | no session |
| 403 | `forbidden` | not a partner role (members, organizers, admins) |
| 403 | `acl_forbidden` | the stored account no longer holds the role, or vendor staff no longer attached |
| 404 | `not_found` | `gymId` is not one of the staff member's gyms (same answer if it does not exist) |
| 404 | `subject_not_found` | vendor staff whose vendor account is closed |
| 409 | `gym_context_required` | gym staff whose gyms have different billing owners and no `gymId` |
| 409 | `no_gym` / `billing_owner_not_found` | gym staff with no gym / a gym with no open owner account |
| 503 | `plan_catalogue_unavailable` | no default plan with an approved version (should never happen after the migration) |

The answer never contains another person's account id. No request parameter selects a subject.

### `GET /admin/partner-plans` — admin, scope `partner_plans`
Every plan with every version, plus `enforcement` (the mode as set) and `partnerTypes`.

### `GET /admin/partner-subscriptions` — admin, scope `partner_plans`
Subscriptions, newest first. Query: `status`, `partnerType`, `limit` (default 50, max 200), `cursor`.
`{ items, nextCursor }`. Partners on their default plan have no subscription and are not listed. `400 invalid_filter` + `field`.

### `GET /admin/partner-subscriptions/resolve` — admin, scope `partner_plans`
Query: `subjectType` (`gym_owner | trainer | vendor`), `subjectId` (that account's user id). What the partner resolves to, with
`billingAccountId`, `sources` (which keys came from an override) and `enforcement`. `404 not_found` when the account does not exist or
is not that kind of partner.

Super-admins pass the scope check, as everywhere. The scope `partner_plans` is in `PORTAL_ACL_SCOPES`; the portal's Users page does
not offer it until the portal is updated.

## 5. Tables

| Table | Purpose | Key rules |
|---|---|---|
| `PartnerPlan` | A plan for one partner type. Any `key`. | unique `(partnerType, key)`; one `isDefault` per partner type; a default cannot be retired |
| `PartnerPlanVersion` | Price, period, trial, grace and entitlements from a date | unique `(planId, version)`; price ≥ 0; an approved version has approver, time and start date |
| `PartnerBillingAccount` | Who is billed: `(subjectType, subjectId)` | unique pair; no foreign key to `User`/`Gym` (records outlive accounts; new subject kinds later) |
| `PartnerSubscription` | An account on a plan version | one live (`trialing`, `active`, `past_due`, `grace`) per account |
| `PartnerEntitlementOverride` | A dated exception for one account and key | key is `feature:<key>` or `limit:<key>`; approver ≠ requester |

Seed: one default plan `free` per partner type (`pplan_gym_free`, `pplan_trainer_free`, `pplan_vendor_free`), version 1, price 0,
all features, no limits. No billing account, subscription or override is created by the migration or by any route in P1.

No existing table is altered. `PaymentRequest`, the AzamPay callback, settlement and commission code are untouched.

## 6. Roll-back

1. Runtime: unset `PARTNER_PLANS` (and `PARTNER_PLANS_ENFORCE`) and restart. The routes are 404 again. Nothing else depends on the module.
2. Code: revert the PR. No other module imports the new files except the wiring line in `src/bootstrap/services.mjs`.
3. Schema: `knex migrate:down` for `20270220090000-partner-plans-foundation.cjs` drops the five new tables only. Leaving them in place is also safe: nothing reads them with the flag off.

## 7. Not in P1

Charging, invoices, payment notices, AzamPay for plans, renewals and lifecycle jobs, admin write paths (creating plans, approving
versions, granting overrides), add-ons, usage metering, any feature lock, portal and mobile screens.
