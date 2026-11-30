# Partner shadow enforcement and commercial insights — P3

Status: built dormant. **Shadow only. Nothing is charged, nothing is restricted, no billable usage is created.**
Builds on `docs/partner-plans-api.md` (P1) and `docs/partner-commercial-api.md` (P2).
Design: parent repo `docs/plans/partner-monetisation-assessment-2026-11-29.md` §8C; feature map:
`docs/plans/partner-monetisation-traceability-matrix-2026-12-01.md`.

Code: `functions/partner-shadow.mjs`, `src/services/partner-shadow-service.mjs`, `src/shared/partner-shadow-map.mjs`,
`src/shared/partner-commercial.mjs` (`effectiveMode`, `evaluateShadow`, `arrangementWindow`), `src/services/partner-plan-service.mjs`
(dates, cache), migration `db/migrations/20270222090000-partner-commercial-shadow.cjs`, tests `specs/partner-shadow.specs.mjs`.

## 1. Switches

| Variable | Effect |
|---|---|
| `PARTNER_PLANS` | Off (default): no watcher does anything; no observation is written. |
| `PARTNER_PLANS_ENFORCE` | `off` (default): nothing is observed. `shadow`: use is observed and evaluated. `enforce`: **treated as `shadow`** — live enforcement does not exist in this phase. |
| `PARTNER_COMMERCIAL` | The admin insight routes and rules screens. |

The server setting is a ceiling. An approved rule can turn observation off for a scope; nothing can raise it above shadow: the
service caps it (`MAX_ENFORCEMENT_MODE`), the request handler refuses `enforce` (`409 live_enforcement_not_available`), and the database
rejects a rule or an observation whose mode is not `off`/`shadow`.

## 2. How a request is evaluated

For each line of `SHADOW_MAP` a watcher is mounted beside the existing route (same path, exact method). It is a guard that decides
nothing:

1. It reads the bearer token, the gym context named by the map (`params.gymId`, `query.gymId` or `body.gymId`) and a request key
   (`Idempotency-Key` / `X-Request-Id`, else a hash of method, URL and body for writes), and calls `next()` at once.
2. The route's own guards and handler run exactly as before: authentication, role, ACL, KYC, operational rules. The watcher never
   sees or changes their decision.
3. On response `finish`, outside the request, the service:
   - resolves the billing subject from the stored account (`subjectOf`); staff of gyms billed to different owners with no gym named
     are recorded as `unresolved`, never attributed to an owner;
   - resolves the effective mode (`effectiveMode`: server ceiling + approved rules); `off` → nothing is written;
   - resolves the plan the partner is measured against: their own plan when they have one that is not the default; otherwise the
     proposed Basic draft for their partner type (`sim_basic`), with their arrangements, cohorts and overrides applied on top;
   - for a limit, counts what the partner holds now (stock) or has used this month (flow);
   - records one observation.

Any failure in step 3 is caught, counted (`health.failures`) and logged with ids and the feature key only. A commercial entitlement
never grants a permission: the watcher has no way to let a request through that a guard refused.

Outcome: `within_plan`, `would_restrict`, `would_exceed_limit`, `protected` (the plan alone would not include it but an arrangement,
cohort or override gives it), `never_gated`, `unresolved`. Kind: `usage` (the route answered 2xx) or `attempt` (anything else).

## 3. What is stored — `PartnerShadowObservation`

`id, at, day (Dar es Salaam), subjectType, subjectId, partnerType, gymId, featureKey, kind, outcome, reason, planKey, planVersion,
quantity, limitValue, ruleId, mode ('shadow'), correlationId, dedupeKey (unique)`.

No request body, no member, customer, health, training or payment data, no names, phones or emails. `PartnerShadowDaily` keeps a
total per day, partner, feature, kind and outcome.

- **Idempotent:** one observation per `(subject, feature, kind, request key)`. A retry or twelve concurrent repeats store one row.
  Without a request key, at most one per minute per partner and feature.
- **Stock limits are counted from the data** (gyms, staff, products, active clients), so repeated requests cannot inflate them.
- **Retention:** detailed rows are removed after 90 days by the daily job `partnerShadowRetention`; daily totals are kept.
- **Access:** admin only, `partner_plans` / `partner_commercial` / `partner_commercial_approve`. Partners never see observations.
- **Not billable:** nothing reads these tables to raise a charge; no invoice, charge or usage-billing table exists.

## 4. Enforcement rules — `PartnerEnforcementRule`

Created and ended by approved requests (`enforcement_rule_set`, `enforcement_rule_end`; two people, reason, effective and end dates,
event and audit rows). Scope: `global`, `partner_type`, `feature`, `cohort`, `account`; mode `off` or `shadow`.

Precedence (deterministic): the most specific live rule that matches — account, then cohort (higher cohort priority first), then
feature, then partner type, then global; within a scope a rule naming a feature beats one that does not, then the later approval.
No rule: the server setting applies. Protected commitments are not a matter of rule precedence: they are applied by the resolver
before any rule is consulted, and no rule can remove them.

## 5. Default plans and proposals

- **Operational default** (`free`): version 2 lists every built capability by name (on / unlimited). Version 1 ("everything") is
  closed. `GET /insights/default-plans` compares the two feature by feature; `lost` and `gained` are empty.
- **Proposals** (`sim_basic`, `sim_growth`, `sim_pro` per partner type): plans with `purpose = simulation` and one draft version
  each, no price. They are never offered (`GET /partner/plans`), cannot be published or made a default (`409 simulation_plan`; a
  database check stops a simulation plan being the default).
- **Registry:** `limitKind` (`stock` | `flow`) and `neverGated`. Planned features are `excluded` and granted by nothing.

## 6. Commercial dates

| Basis | Source |
|---|---|
| `registration` | `User.createdAt` of the billing subject |
| `verification` | `PartnerKycCase.decidedAt` of their first approved case |
| `activation` | an approved `PartnerCommercialDate` (`commercial_date_set` request). **No field or event in the system is authoritative for "became operational"**, so it is recorded and approved, never derived |
| `commercial_launch` | the approved launch date |
| `fixed` | the agreed date on the arrangement |
| `onboarding` | P2 name, kept for arrangements approved before P3; it meant and still means the registration date. Refused for new arrangements |

An arrangement whose reference date is not known is `waiting`; no other date is used in its place. Changing an approved date is
another approved request; the earlier record is kept (`supersededAt`).

## 7. Gyms and ownership (R-11)

- Location, staff and photograph use is counted live from what the owner has; adding or removing a gym changes it at the next
  evaluation.
- A subscription, arrangement, invoice or event is never reassigned. `billing_owner_set` on a gym whose current billing owner holds
  granted access or a protected commitment answers `409 commitments_need_review` with the list until the request carries
  `commitmentsReviewed: true`; the commitments stay with that owner either way.
- Changing `Gym.payoutOwnerId` does not change a designated billing owner.
- An owner with a billing account and no gym keeps the account and its history and is listed under
  `beforeEnforcement → owner_accounts_without_gyms` on the overview.

## 8. Cache

`partnerPlanService.resolveCached` keeps a resolved answer per `(subjectType, subjectId, previewVersionId)` for at most 30 seconds
in one process, and never past the next start or end date inside the answer (`nextChangeAt`). Every approved request and every
direct registry or cohort edit clears the cache in the process that handled it. Other processes pick the change up when their copy
runs out: **the longest any process can serve an old answer is 30 seconds.** Admin reads and the simulator are not cached.

## 9. Routes (`/admin/partner-commercial`, read scopes)

| Method | Path | Returns |
|---|---|---|
| GET | `/insights/overview` | partners, observed, active, using a feature outside proposed Basic, over a proposed limit, protected, hypothetical restrictions, `actualRestrictions: 0`; by partner type and cohort; health |
| GET | `/insights/adoption` | per feature: partners, uses, repeat partners, trend, outcomes, limit use |
| GET | `/insights/impact?versionId=` | per partner on the given version (a draft is fine): keeps access / would need more, what would not fit, protected commitments |
| POST | `/insights/revenue` | an illustration from prices typed for the calculation; `estimateOnly: true`, `actualRevenueTzs: 0`; each partner counted once |
| GET | `/insights/observations` | the detailed rows |
| GET | `/insights/default-plans` | version 1 against version 2 of each default plan |
| GET | `/insights/export?report=adoption\|impact\|observations` | CSV |
| GET | `/enforcement-rules` | rules, ceiling, precedence |

Filters: `from`, `to` (`YYYY-MM-DD`, default the last 30 days), `partnerType`, `cohortId`, `featureKey`, `subjectId`, `gymId`.

## 10. Roll-back

Set `PARTNER_PLANS_ENFORCE` to `off` (or unset it): watchers stop writing at once. Unset `PARTNER_PLANS`: everything is off.
Records stay. Do not run `migrate:down` where real commercial records exist.

## 11. Not in P3

Charging, invoices, usage billing, add-on purchases, live restrictions, partner-facing upgrade prompts, any change to payouts,
settlements or commissions.
