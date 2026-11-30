# Partner commercial management — P2

Status: built dormant. **Nothing is charged and nothing is refused.** No invoice, no `PaymentRequest`, no change to payouts,
settlements, commissions or the payout owner. Builds on P1 (`docs/partner-plans-api.md`).
Design and decisions: parent repo `docs/plans/partner-monetisation-assessment-2026-11-29.md` §8B (owner authorisation 2026-11-30).

Code: `functions/partner-commercial.mjs`, `src/services/partner-commercial-service.mjs`, `src/shared/partner-commercial.mjs`,
`src/services/partner-plan-service.mjs` (resolver), migration `db/migrations/20270221090000-partner-commercial-management.cjs`,
tests `specs/partner-commercial.specs.mjs`.

## 1. Switches

| Variable | Default | Effect |
|---|---|---|
| `PARTNER_PLANS` | off | P1 read routes. Required by everything below. |
| `PARTNER_COMMERCIAL` | off | With `PARTNER_PLANS`: the `/admin/partner-commercial/*` routes answer. Off: `404 feature_disabled` before sign-in. |
| `PARTNER_PLANS_ENFORCE` | off | Reported only. No route consults a plan in any mode. |

## 2. Permissions

| Scope | May |
|---|---|
| `partner_plans` | Read everything here (and the P1 admin routes). |
| `partner_commercial` | Prepare: registry entries, plan shells, draft versions, cohort definitions, and **requests** for changes. Withdraw own requests. Also reads. |
| `partner_commercial_approve` | Approve or reject requests. Also reads. |
| `audit` | Read `GET …/events` (and the audit log, as before). Nothing else here. |

Rules enforced by the server, whatever the client does:

- Nobody decides their own request: `403 own_request`, **super-admins included**, and the attempt is audited. The database
  refuses it too (`decidedBy <> requestedBy`).
- Holding both commercial scopes does not help: the rule is about the person, not the scope.
- Every guard is route-exact (`routeGuard`).
- Partners and members get `403` on every route.

## 3. Maker-checker requests

Every change with a commercial effect is a `PartnerCommercialRequest`: `POST /requests { kind, payload, reason, effectiveFrom? }`,
then `POST /requests/:id/decision { decision: approve|reject, note }` by someone else.

| Kind | Payload | What approval does |
|---|---|---|
| `plan_version_publish` | `versionId` | Draft → approved from `effectiveFrom` (or now); the version in force is closed at that instant. |
| `plan_version_retire` | `versionId` | Approved → retired. Subscribers on it keep it. |
| `plan_retire` | `planId` | Plan → retired (never a default plan). |
| `subscription_grant` | `subjectType, subjectId, planVersionId, source: comp\|promo\|grandfathered, startsAt?, endsAt?, agreementRef?` | Creates the billing account if needed and an active subscription for those dates. `promo` needs `endsAt`. |
| `subscription_extend` | `subscriptionId, endsAt` | Later end date. |
| `subscription_cancel` | `subscriptionId, endsAt?` | Ends now, or on `endsAt`. |
| `arrangement_create` | `scope: account\|cohort, subject or cohortId, kind, title, terms, startBasis, startsAt, startOffsetDays, durationDays, endsAt, agreementRef, protected` | Records the arrangement. |
| `arrangement_end` | `arrangementId, endsAt?` | Ends it. |
| `override_grant` | `subjectType, subjectId, key: feature:<k>\|limit:<k>, value, startsAt?, expiresAt?` | Creates the override. |
| `override_revoke` | `overrideId` | Revokes it. |
| `cohort_member_add` | `cohortId, subjectType, subjectId, startsAt?, endsAt?, evidenceRef?` | Adds the member. |
| `cohort_member_remove` | `memberId` | Ends the membership (kept as history). |
| `billing_owner_set` | `gymId, ownerUserId` | Designates who is billed for a gym. |
| `launch_date_set` | `date` (or null) | Sets the commercial launch date arrangements can refer to. |
| `feature_change` | `key, changes: { defaultAccess, defaultLimit, availability, status, partnerTypes, dependsOn }` | Changes what a registry entry grants. Refused while an in-force plan version names a feature being withdrawn (`409 feature_in_use`). |
| `default_plan_set` | `planId` | Makes another plan the default for its partner type. The plan must have an approved, open-ended version in force. |
| `arrangement_amend` | `arrangementId, changes (terms, title, endsAt, durationDays), documentRef` + `effectiveFrom` | Ends the arrangement at the effective date and starts an amended one in its place (`supersedesId`). The earlier terms are kept. |

**Protected commitments.** An override below what a live protected arrangement promises is refused: `409 protected_commitment`
with `committed`, `requested`, `arrangementId` and `arrangementTitle`. Approval cannot waive it. To change a promise: `arrangement_amend`
(or `arrangement_end`) with a `documentRef` and a date (`409 supporting_document_required` without one), approved by a second person.
Leaving a protected cohort needs a `documentRef` too.

**Feature registry.** A new entry is always `excluded` and `planned`. Names, description, category, unit and release flag are edited
directly (audited). Everything that decides what partners get goes through `feature_change` (`409 feature_change_needs_approval` + `fields`
on a direct attempt).

- A request is validated when made **and again inside the approval transaction**. If it can no longer be made the answer is
  `409 { error, stillPending: true }`, nothing changed, and the request is still pending.
- The change, the decided request, a `PartnerSubscriptionEvent` and an `AuditLog` row are **one transaction**.
- `warnings` on a request tell the approver what to look at: `price_change`, `wildcard_in_use`, `default_plan_change`,
  `no_end_date`, `no_agreement_reference`, `no_supporting_record`, `reduces_current_access`, `below_protected_commitment`,
  `ends_protected_commitment`, `leaves_protected_cohort`, `subscribers_keep_this_version`, `subscriptions_do_not_move`,
  `differs_from_payout_owner`, `waits_for_commercial_launch_date`.
- Two approvers at once: exactly one decision is made (row lock); the other gets `409 request_not_pending`.
- A decided request is immutable; what was asked for cannot be edited after submission (database triggers).

Drafted directly (no partner is affected until a request is approved), each audited: registry entries, plan shells, draft versions,
cohort definitions.

## 4. Feature registry — `PartnerFeature`

`key` (stable, e.g. `vendor.reports`), `partnerTypes`, `category`, `entitlementType` (`boolean` | `limit`), `unit`, `nameEn`, `nameSw`,
`description`, `defaultAccess` (`included` | `excluded`), `defaultLimit`, `dependsOn`, `availability` (`implemented` | `planned`),
`releaseFlag`, `status`.

- Seeded with 25 capabilities that exist in the code today, all `implemented` and `included`. Swahili names are `[SW-PENDING]` placeholders.
- A new entry is `excluded` and `planned` unless stated otherwise.
- `availableNow` = implemented and its own release switch (if any) is on for this server.
- A `planned` feature may sit in a draft but **cannot be published, granted or overridden on**: nothing unavailable is sold.

**Wildcard rule.** A plan's `"*"` covers only features whose `defaultAccess` is `included` (what partners could already do).
A feature registered `excluded` must be named to be granted, so a new premium feature never arrives through `"*"`.
The default plans still use `"*"`; `GET /overview` lists that under `beforeEnforcement` as a check to clear before P3.

## 5. Plans

- Any key matching `^[a-z0-9_]{2,40}$`; nothing in the code names a plan.
- Draft fields: `priceTzs` (≥ 0), `billingPeriod` (required when the price is above 0), `trialDays`, `graceDays`, `entitlements`.
  No price, limit or trial length is built in.
- Entitlements are checked against the registry: unknown key, wrong type, wrong partner type, retired feature, missing dependency.
- Approved versions are immutable (API `409 plan_version_immutable`; database trigger). A change is a new version.
- Approved versions of one plan never overlap (database trigger; publishing closes the previous one at the same instant;
  `409 later_version_exists` if an approved version already starts later).
- Every supported partner type always has an active default plan with an approved version in force and an open-ended one
  (deferred database constraint). A default plan cannot be retired or deleted.
- `GET /plan-versions/compare?a=&b=` gives the differences.

## 6. How a partner's access is resolved

`src/shared/partner-commercial.mjs` → `resolveCommercial`. Deterministic: the same inputs always give the same answer.

1. **Plan.** Candidates: the account's own subscription when it applies, and every live `plan_grant` / `grandfather` arrangement
   (account-level, or through a cohort the account is a live member of). Highest plan `rank` wins, so a commitment is never undercut
   by a lesser grant. Ties: own subscription → account arrangement → cohort arrangements by cohort `priority` (higher first) →
   earliest approval → id. No candidate: the default plan. More than one candidate is reported as a conflict (`several_plans_apply`).
2. **Feature grants** add to the plan: a feature is on if any grant gives it; a limit is the larger value (unlimited wins).
3. **Overrides** replace the value of their key. A second override for a key that is in force or scheduled is refused
   (`409 override_conflict`); if two were ever live, the latest approval wins and `several_overrides_for_key` is reported.
   An override below a **protected** commitment is allowed only through approval, with a warning, and stays flagged
   (`override_below_protected_commitment`).

Dates decide, not jobs:

- A subscription applies only in a live status, **not before** `currentPeriodStart`, and a granted one (`comp`, `promo`,
  `grandfathered`) **not after** `currentPeriodEnd`. Access never outlives its approved end although no lifecycle job exists.
- An arrangement runs from its start basis — `fixed` (`startsAt`), `onboarding` (the partner account's creation date + offset),
  `commercial_launch` (the approved launch date + offset; **waiting** while no date is set) — to the earlier of `endsAt` and
  start + `durationDays`.
- Cohort membership and overrides are dated the same way; expired and revoked ones are never applied.

`fee_exemption` and `discount` arrangements do not affect entitlements. They are returned as `commercialTerms` for the billing
engine that does not exist yet.

## 7. Gyms

**Billing owner ≠ payout owner.** `PartnerGymBillingOwner` holds who is billed for a gym, with start/end dates, reason, requester
and approver. The designated owner must be an open owner account of that gym. Resolution: designated (while still an owner) →
else, as a temporary fallback, `Gym.payoutOwnerId` if an owner → else the oldest owner account. `Gym.payoutOwnerId` is never
written here. A subscription belongs to an owner's billing account, so **no transfer moves a subscription or anything owed**;
the designation only decides whose plan the gym's staff inherit.

**Staff context.** Gym staff whose gyms are billed to different owners must pass `?gymId=`; otherwise
`409 { error: "gym_context_required", gymIds: [...] }`. A gym that is not theirs is `404 not_found`. `entitlementsFor(claims)`
gives future guards the same refusal.

## 8. Routes (`/admin/partner-commercial`)

| Method | Path | Scope |
|---|---|---|
| GET | `/overview` | read |
| GET | `/features` | read |
| POST | `/features` · PUT `/features/:key` | `partner_commercial` |
| GET | `/plans` · `/plan-versions/compare` | read |
| POST | `/plans` · PUT `/plans/:id` · POST `/plans/:id/versions` · PUT `/plan-versions/:id` | `partner_commercial` |
| GET | `/requests` | read |
| POST | `/requests` · `/requests/:id/withdraw` | `partner_commercial` |
| POST | `/requests/:id/decision` | `partner_commercial_approve` |
| GET | `/cohorts` · `/cohorts/:id` | read |
| POST | `/cohorts` · PUT `/cohorts/:id` | `partner_commercial` |
| GET | `/arrangements` · `/overrides` | read |
| GET | `/events` | read or `audit` |
| GET | `/partners` · `/partners/:subjectType/:subjectId` (simulator; `?at=`, `?previewVersionId=`) | read |
| GET | `/gyms/:gymId/billing-owner` | read |

The simulator returns the billing subject, plan and version with its source, cohorts, arrangements with their dates and state,
overrides with their state, every registered feature with value and source (`default_plan` / `subscription` / `arrangement` /
`override` / `preview`, `via: listed | wildcard`, or `not_included`), `commercialTerms`, `conflicts`, subscription history and
pending requests. It always carries `charging: false` and `restrictionsApplied: false`.

## 9. Tables added

`PartnerFeature`, `PartnerCommercialRequest`, `PartnerSubscriptionEvent` (append-only), `PartnerCohort`, `PartnerCohortMember`,
`PartnerCommercialArrangement`, `PartnerGymBillingOwner`, `PartnerCommercialSetting`. Columns added: `PartnerPlanVersion.retiredAt`,
`.retiredBy`; `PartnerSubscription.requestId`; `PartnerEntitlementOverride.requestId`. No existing non-partner table is touched.

## 10. Roll-back and keeping records

1. Unset `PARTNER_COMMERCIAL` (and `PARTNER_PLANS` if wanted) and restart: the routes are 404 and nothing reads the tables.
2. Revert the application change if needed.
3. **Do not run `migrate:down` on any database that holds real commercial records**: it drops the tables, including approvals and
   history. `down` exists for isolated databases only. Preserve the records and leave the module off instead.

## 11. Not in P2

Charging, invoices, payment notices, AzamPay for plans, renewals and lifecycle jobs, add-on purchases, usage metering, any feature
lock, partner-facing upgrade or payment screens, changing which plan is a partner type's default.
