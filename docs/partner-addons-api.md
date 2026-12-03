# Partner add-ons API (Partner monetisation · P4b and P4b.1)

Modular add-ons for gym owners, trainers and vendors: a capability a partner can buy, be given or be assigned on top of whatever plan they are on. **A partner on the free default plan can hold any add-on they are eligible for, with no paid subscription.**

**Test-only and non-enforcing.** Off by default. Every add-on record is a test record (database checks). An add-on can only *add* to what a partner is entitled to; nothing here restricts a partner, and nothing is metered. Commissions, settlements, payouts and AzamPay are not read or written.

Built on P4 (`docs/partner-billing-api.md`). **There is no second payment engine**: buying an add-on is a charge on an invoice, paid by a payment notice that one person verifies and another approves.

## 1. Switch

| Variable | Gates | Needs |
|---|---|---|
| `PARTNER_ADDONS` | Every route below (404 `feature_disabled` when off), the add-on request kinds, add-ons in the entitlement resolver, add-ons in the lifecycle run | `PARTNER_BILLING` (and so `PARTNER_PLANS`, `PARTNER_COMMERCIAL`) |

With the switch off the resolver returns exactly what it did before, whatever add-on rows exist.

## 2. Data model

| Table | Holds | Notes |
|---|---|---|
| `PartnerAddOn` | The product: stable `key` (never reused), name, description, family, partner types | |
| `PartnerAddOnVersion` | What a version grants and how it is sold (table below) | Immutable once approved (trigger). A change is a new version |
| `PartnerAddOnPrice` | Price per unit for `monthly`, `quarterly`, `annual` or `one_time`; effective dates | One open price per version and period; approved by a second person |
| `PartnerAddOnEligibility` | Who may hold a version: `plan`, `min_plan_rank`, `max_plan_rank`, `cohort`; `allow` or `deny` | Fixed with the version |
| `PartnerAddOnDependency` | `requires` or `incompatible` with another add-on product | Fixed with the version |
| `PartnerAddOnOrder` | A purchase intent: who ordered (partner or staff), quantity, period, unit price, status | `pending` → `fulfilled` / `cancelled` / `expired` |
| `PartnerAddOnInstance` | An add-on a billing account holds: source (`purchase`, `complimentary`, `promotional`), quantity, period, status | A free add-on always names the approval that gave it |
| `PartnerAddOnEvent` | Add-on history | Append-only |

Changed: `PartnerCharge.addOnInstanceId`; five request kinds added to `PartnerFinancialRequest`.

### What a version carries

| Asked for | Field |
|---|---|
| Stable product key, display name, description, product family, partner types | on `PartnerAddOn` |
| Implementation status | `implementationStatus`: `implemented` or `planned` (derived from the feature registry; a planned add-on cannot be published) |
| Commercial publication status | `status`: `draft`, `approved`, `retired` |
| Entitlement grants | `grants { features: { key: true }, limits: { key: amount } }`, checked against the registry |
| Entitlement merge method | `mergeMethod`: `grant`, `add`, `max`, `none` |
| Billing model, billing period | `billingModel`: `recurring`, `one_time`, `complimentary`, `promotional`; `billingPeriod` |
| Activation policy | `activationPolicy`: `on_payment` (sold) or `immediate` (given) |
| Expiry policy | `expiryPolicy`: `with_billing_period`, `after_days` (+ `durationDays`), `never` |
| Renewal policy | `renewalPolicy`: `renews` or `none` |
| Quantity rules, maximum purchase quantity | `minQuantity`, `maxQuantity` (the most one account may hold at once) |
| Applicable plans | eligibility rows of kind `plan` / `min_plan_rank` / `max_plan_rank` |
| Dependencies, incompatible products | dependency rows |
| Price version | `PartnerAddOnPrice` rows (versioned by effective date) |
| Tax policy reference | `taxPolicyRef` (a reference; tax itself comes from the account's approved tax configuration, as for every charge) |
| Commercial agreement reference | `agreementRef` |
| Effective dates, approval history | `effectiveFrom`, `effectiveTo`, `createdBy`, `approvedBy`, `approvedAt`, `requestId` |

## 3. Add-on kinds

| # | Type asked for | Built as | Notes |
|---|---|---|---|
| 1 | Boolean feature entitlement | `boolean_feature`, merge `grant` | A feature is on |
| 2 | Additive capacity | `additive_capacity`, merge `add` | Limit + amount × quantity |
| 3 | Maximum-value grant | `max_value`, merge `max` | Limit raised to at least the amount; quantity does not multiply |
| 4 | Fixed-quantity pack | `fixed_pack`, merge `add`, one-time, `after_days` | Extra capacity while the pack is held. **What is used from a pack is not counted**: there is no consumption record in this phase |
| 5 | Time-limited entitlement | `time_limited`, `after_days` | Ends on its date |
| 6 | Recurring add-on | `billingModel: recurring` | Own period and anchor day, independent of any subscription |
| 7 | One-time add-on | `billingModel: one_time` | Charged once; never renewed |
| 8 | Complimentary add-on | `source: complimentary` (an approved `addon_grant`) | No charge, no invoice; may be open-ended |
| 9 | Promotional add-on | `source: promotional` (an approved `addon_grant`) | No charge; must have an end date |
| 10 | Non-entitlement professional service | `professional_service`, merge `none` | Charged once; grants nothing |
| 11 | Future metered add-on | `metered` | Can be drafted for design. **Cannot be approved** (service and database). Metering, rating and consumption reconciliation are P4c |

Usage-based charging is not built. `usage` is not a charge source, and no consumption, usage or meter table exists.

## 4. How add-ons change entitlements

Resolution order (P2, extended): plan → commercial arrangements (grants) → **add-ons** → approved overrides.

Add-ons are merged in three passes, so the result never depends on the order they were bought in:

1. `grant`: the feature is on.
2. `max`: the limit is raised to at least the amount.
3. `add`: capacity is added on top, amount × quantity.

An unlimited limit stays unlimited. Nothing is ever lowered. Example: a plan with 5 clients, a "raise to 40" add-on and 3 packs of 10 → 40 + 30 = 70.

An add-on counts while it is `active` or in `grace` and its dates include the moment asked about. The resolver's answer names the add-on as the source of each value it changed, and lists the add-ons held.

**Nothing reads these entitlements to refuse a request.** Enforcement is `PARTNER_PLANS_ENFORCE`, capped at shadow.

## 5. Eligibility

Checked when an add-on is ordered and when one is granted:

- The add-on is for the partner's type, its version is approved and in force.
- `deny` rules win. If there are `allow` rules, at least one must match. With no rule, everyone is allowed, **a partner on the free default plan included**.
- Every `requires` add-on is held (or awaiting payment); no `incompatible` one is.
- Quantity is within `minQuantity`–`maxQuantity`, and what is already held plus the order does not exceed `maxQuantity`.

Refusals: `addon_not_for_partner_type`, `addon_not_available`, `addon_not_eligible`, `addon_dependency_missing`, `addon_incompatible`, `invalid_quantity`, `addon_quantity_exceeded`.

## 6. Buying, giving, ending

```mermaid
stateDiagram-v2
  [*] --> payment_pending: ordered (charge + draft invoice)
  [*] --> active: granted by approval; or nothing to pay (exemption)
  payment_pending --> active: verified, approved payment
  payment_pending --> cancelled: order withdrawn, charge cancelled, invoice voided
  payment_pending --> expired: invoice lapsed unpaid
  active --> active: renewal paid (period extended)
  active --> grace: period ended, renewal unpaid
  active --> cancelled: cancellation at period end; ended by approval
  active --> expired: duration ended; nothing to renew
  grace --> active: renewal paid
  grace --> expired: grace ended unpaid
```

- **Order** (`POST /orders`, or the partner's own route): eligibility → the add-on as `payment_pending` → a charge with source `addon_recurring` or `addon_one_time` and key `addon:<instanceId>:activation` → a draft invoice. Commercial arrangements are weighed as for every charge; add-on charges are charge kind `addon` for exemptions and discounts.
- **Payment**: the ordinary invoice and payment notice of P4. When the invoice is settled the add-on starts, exactly once, inside the payment's transaction. A failed activation keeps the money records and can be retried (`retry-activation`).
- **Period**: recurring → from activation for the billing period, with an anchor day; one-time with `after_days` → that many days; one-time `never` → no end.
- **Renewal** (recurring): the lifecycle run raises one renewal charge (`addon:<instanceId>:renewal:<period start>`) and invoice `renewalLeadDays` before the end. Paid early, the running period is untouched and the next is added to its end. Unpaid at the end → `grace` for `graceDays` (the add-on still counts) → `expired`.
- **Given, not sold**: an `addon_grant` request (complimentary or promotional), approved by a second person. No charge and no invoice.
- **Cancel**: an unpaid order while its invoice is a draft; or book the end of a recurring add-on for its period end (`resume` withdraws it).
- **End now**: an `addon_end` request approved by a second person. Paid time that is left raises an `unused_prepaid_review`; nothing is credited or dropped automatically.
- **Retired version**: no new orders and no renewals. Holders keep what they paid for until it ends.
- **Reversed payment**: the add-on is not switched off; the reversal guide lists it (`docs/partner-billing-api.md`).

The run is the P4 lifecycle run (`PARTNER_BILLING_JOBS`), with the same idempotency: per-add-on transaction under a row lock, keyed charges and events.

## 7. Requests (the P4 two-person engine)

Made and decided on `/admin/partner-billing/requests`.

| Kind | Payload | Asked by | Decided by |
|---|---|---|---|
| `addon_version_publish` | `{ versionId, effectiveFrom? }` | `partner_commercial` | `partner_commercial_approve` — never the requester, never the person who drafted the version |
| `addon_version_retire` | `{ versionId }` | `partner_commercial` | `partner_commercial_approve` |
| `addon_price_set` | `{ addOnVersionId, billingPeriod, priceTzs, effectiveFrom? }` | `partner_commercial` | `partner_commercial_approve` |
| `addon_grant` | `{ subjectType, subjectId \| billingAccountId, addOnVersionId, source: complimentary \| promotional, quantity?, endsAt?, agreementRef? }` | `partner_commercial` | `partner_commercial_approve` |
| `addon_end` | `{ instanceId }` | `partner_finance_adjust` | `partner_finance_approve` |

## 8. Routes

Admin, under `/admin/partner-addons` (all `PARTNER_ADDONS`):

| Method and path | Scope | What |
|---|---|---|
| `GET /overview` | read | Products, published versions, add-ons held by source, awaiting payment, in grace, pending orders. `enforcement` is always `false` |
| `GET /catalogue` | read | Add-ons with versions, grants, rules, prices; allowed values; state transitions |
| `GET /instances` · `/orders` · `/events` | read | Lists. Filters: `billingAccountId`, `addOnId`, `status`, `kind`, `limit` |
| `GET /available/:subjectType/:subjectId` | read | What one partner could hold now, with prices, eligibility and the reason when not eligible |
| `POST /catalogue` | `partner_commercial` | New add-on product |
| `POST /catalogue/:addOnId/versions` · `/versions/:versionId` | `partner_commercial` | Create or replace a draft version |
| `POST /orders` | `partner_billing` | Order an add-on for a partner |
| `POST /instances/:id/cancel` · `/resume` | `partner_billing` | Withdraw an unpaid order or book / withdraw the end of a recurring add-on |

Read: any revenue scope, or `partner_plans`, `partner_commercial`, `partner_commercial_approve`.

Partner (the signed-in gym owner, trainer or vendor only; staff 403; the screens are P6):

| Method and path | What |
|---|---|
| `GET /partner/addons` | Add-ons for the caller's partner type, prices, eligibility, what they hold |
| `POST /partner/addons/orders` | Order one for the caller's own account (whatever the body names) |

Paying an add-on invoice uses the P4 partner routes (`/partner/billing/invoices/...`).

## 9. Changes to existing code

| File | Change |
|---|---|
| `src/shared/partner-commercial.mjs` | `resolveCommercial` takes `addOns` and merges them after grants, before overrides; the answer lists them |
| `src/services/partner-plan-service.mjs` | Loads the account's live add-ons when `PARTNER_ADDONS` is on |
| `src/shared/partner-billing.mjs` | `addon_recurring` and `addon_one_time` are charge sources (charge kind `addon`); five request kinds. `usage` stays unbuilt |
| `src/services/partner-billing-service.mjs` | A charge can name an add-on; a settled add-on charge is applied through the add-on service; voiding or cancelling an unpaid add-on charge ends its order; other modules can register request kinds |
| `src/services/partner-billing-lifecycle.mjs` | The run also advances add-ons; the reversal guide lists them |
| `src/bootstrap/services.mjs`, `src/shared/feature-flags.mjs` | Wiring; `PARTNER_ADDONS` |

**No file of the shared payment path is changed in P4b** (`admin-payment-service`, `payment-product`, AzamPay, refunds, settlements, payouts).

## 10. Roll-back

Unset `PARTNER_ADDONS`: routes are 404, the resolver ignores add-ons, the run leaves them alone. Records stay. Never run the migration's `down` where real commercial records exist.

---

# P4b.1 additions (owner instructions 1 to 4, 2026-12-03)

Still TEST ONLY and non-enforcing. Nothing below charges a real partner, issues a real invoice, collects a payment, meters usage, restricts a feature, or touches commissions, settlements, payouts or AzamPay.

## 11. A purchase must deliver what it promises

Before an order, before a free grant, and again when a paid add-on is about to start, two checks run. The first is eligibility (section 5). The second is the benefit check:

| Refusal | When |
|---|---|
| `addon_not_deliverable` `{ key, why }` | A capability the version gives is `feature_not_built` (planned), `feature_partly_built` (partial), `feature_switched_off` (its release switch is off on this server) or `feature_unknown`. |
| `addon_already_included` `{ keys, includedBy }` | Every capability it switches on is already on for this partner (from the plan, a commitment, a free grant or another add-on), or a "raise to" add-on would raise nothing. `includedBy` names the source. |
| `addon_already_unlimited` `{ key }` | The limit it adds to is already unlimited. |
| `addon_overlaps_pending` `{ keys }` | An unpaid order for the same benefit is already waiting. |
| `addon_exceeds_operational_cap` `{ key, cap, wouldBe, roomFor }` | The plan's value, plus everything held or on order, plus this order would pass what the system itself can hold (`PartnerFeature.operationalCap`). The cap is never raised here. A version that could never fit is refused when it is drafted. |
| `addon_feature_required` `{ requiresFeatures }` | A `requires_feature` rule names a capability the partner does not have. |

Incremental capacity is not a duplicate: more units of an additive add-on are sold until the version's maximum quantity or the cap is reached.

**The free default plan.** It is unchanged: it gives everything that is built and included by default, without limit. So a partner on it can buy only what adds something: a service, or a capability the default plan does not already give in full. No partner is moved to another plan.

**Limits are summed the way the resolver does it.** Raise first, then add: the plan's value is raised to the highest "raise to" add-on, then every additive unit is added. Unlimited stays unlimited. The order of purchase never matters.

**Sources.** The resolved answer names the source of every effective entitlement (`features[].source`) and, for a limit changed by add-ons, each step (`addOnSteps`).

An add-on gives entitlements only. It never grants a role, an ACL scope, KYC standing or any operational permission, and the add-on code never writes to a user account.

## 12. Product families, several grants, rules

- `PartnerAddOnFamily` (`key`, `name`, `sortOrder`, `status`): classifications an administrator manages (`POST /families`). `PartnerAddOn.familyKey` points at one. They sell nothing and are not in code.
- One version may give several capabilities of the same kind (`grants.features` or `grants.limits` with several keys).
- Eligibility kinds: `plan`, `min_plan_rank`, `max_plan_rank`, `cohort`, `account` (one partner; `refId` is a billing account id or `subjectType:subjectId`), `requires_feature` (allow only). Dependencies: `requires` / `incompatible` another add-on. Every reference is checked against the registry, plans, cohorts, accounts and catalogue when the draft is saved.
- `decisionRef` (text) can be kept with a version and with its publication request.

## 13. Billing periods

| Version setting | Meaning |
|---|---|
| `billingAlignment: independent` (default) | Its own period, anchored on its start day (Africa/Dar_es_Salaam calendar). A partner with no subscription can hold it. |
| `billingAlignment: subscription` | Recurring add-ons only. It renews with the base subscription, on the same invoice. Needs a live paid subscription: `409 subscription_required` otherwise. |
| `firstPeriodPolicy: future_activation` | Ordered mid-period: nothing is charged today. The add-on is `scheduled` and is charged with the subscription's next renewal; it starts with that period. |
| `firstPeriodPolicy: initial_price` | It starts when paid, until the subscription period ends, at the approved `initial_period` price (`addon_price_set` with `billingPeriod: initial_period`). |

No period is shortened and nothing is prorated. Proration is not built.

`startsAt` on an order of an independent add-on: paid now, counted from that day, and its period runs from that day.

After an upgrade the partner has a new subscription; add-ons that follow the subscription move to it (`addon_realigned`), keep running to the new period end and renew with it.

## 14. Consolidated invoices

- A new charge joins an open **draft** invoice of the same billing account, currency and tax configuration (`invoice_consolidated`); totals are recalculated from every line by the invoice's own tax rule.
- An issued invoice is immutable and is never added to. A charge that cannot join gets its own draft with `separateReason`: `earlier_invoice_already_issued` or `different_tax_configuration`.
- A subscription renewal and the add-ons that follow that subscription are raised together and put on one invoice.
- Every charge keeps its own `sourceKey` (`subscription:<id>:renewal:<iso>`, `addon:<instance>:activation`, `addon:<instance>:renewal:<iso>`), so nothing is invoiced or applied twice.
- Nothing on an invoice takes effect until the invoice is settled in full. A part payment is recorded and activates nothing. On full settlement each line is applied exactly once.

## 15. Changes during the life of an add-on

| Change | How |
|---|---|
| More capacity | A new order (checked against eligibility, caps and price). |
| Less capacity | `POST /instances/:id/quantity { quantity }`: booked for the next renewal (`pendingQuantity`). What was paid stays until that period begins. |
| Early renewal | `POST /instances/:id/renew`: the one renewal charge the run would raise later. Asking twice returns the same charge. |
| Cancel / resume | As P4b (booked for the period end; `resume` withdraws it). A `scheduled` order is withdrawn at once. |
| Extension | Request `addon_extend { instanceId, days }` (commercial maker, commercial approver). Not for a recurring purchase, which is renewed. No charge. |
| End now | Request `addon_end` (finance). Paid time left raises an unused-value review. |
| Covered by a plan after an upgrade | `reviewRedundancy` runs when a payment is approved. A bought add-on the base plan now covers is marked (`redundantSince`), kept to the end of the paid period, and under the billing policy rule `redundantAddOnRenewal: stop_at_period_end` (default; `keep` is the alternative) its next renewal is not raised. An unused-value review is raised for a person. Complimentary, promotional and protected benefits are marked and never stopped or cancelled. |
| Service delivery | `fulfilmentStatus` (`pending` → `in_progress` → `delivered` \| `cancelled`) on a professional service, set with `POST /instances/:id/fulfilment`. It is separate from payment: an unpaid order cannot be delivered. |

Packs raise a limit for their days. Nothing is counted against a pack: consumption is P4c, and packs are not described or sold as consumable.

## 16. Simulator

`POST /admin/partner-addons/simulate { subjectType, subjectId, planVersionId?, items: [{ addOnVersionId, quantity?, billingPeriod? }], at?, billingPeriod? }`

Returns the current and simulated plan, every entitlement before and after with its source and steps, added capacity, system caps, each item's eligibility, dependency, cap or redundancy problem, add-ons the simulated plan would make unnecessary, protected commitments, recurring and one-time price, the test tax and an estimated consolidated invoice. **It writes nothing** (no account, charge, invoice, order, event or audit row) and `createsObligation` is always `false`. Any reader may use it. `POST /partner/addons/preview` is the same calculation for the caller's own account.

## 17. Revenue and adoption report

`GET /admin/partner-addons/report`. Filters: `partnerType`, `subjectType` + `subjectId`, `billingAccountId`, `planVersionId`, `addOnVersionId`, `cohortId`, `arrangementId`, `billingPeriod`, `status` (invoice), `from`, `to`.

| Figure | Definition |
|---|---|
| Invoiced, by source | Net, tax, gross and discount of the lines of issued, non-void test invoices: base subscription (`subscription_activation`, `subscription_renewal`), recurring add-on (`addon_recurring`), one-time add-on (`addon_one_time`), other (`one_time`, `adjustment`). |
| Collected, by source | Lines of invoices settled in full. Money against a part-paid invoice is shown once (`partPaidCollectedTzs`) and not split by product. |
| Add-on monthly recurring | For each live bought recurring add-on: its latest paid net ÷ months in its period. |
| Complimentary, promotional | Counts of live add-ons by source. Never revenue. |
| Discounted | Count and discount amount of add-on charges with a discount. |
| Receivables, credit | Balance of issued, unpaid, non-lapsed invoices; sum of account-credit entries. |
| Renewals, cancellations | Renewal charges applied in the range (subscriptions and add-ons separately); add-ons cancelled in the range. |
| Adoption | Billing accounts holding at least one live add-on of the product ÷ active partner accounts of its partner types. |
| Attachment rate | Accounts with a live paid subscription that also hold a live bought add-on ÷ accounts with a live paid subscription. Free-plan accounts holding one are reported beside it. |

`actualRevenueTzs` is always 0. Shadow observations and Insights estimates are not in this report.

## 18. Partner contract (screens are P6)

All routes are for the billed partner themself (staff: 403) and resolve the billing account from the session, never from the request.

| Route | |
|---|---|
| `GET /partner/addons` | Available add-ons with prices, eligibility and the reason when not eligible. |
| `POST /partner/addons/preview` | Price and entitlement preview. Writes nothing. |
| `GET /partner/addons/mine` | Own add-ons: status, period, renewal, booked changes, delivery status. |
| `POST /partner/addons/orders` | Purchase intent. **`409 self_service_disabled`** unless `PARTNER_ADDONS_SELF_SERVICE` is on. It is off and must stay off outside tests: live partner purchases are not authorised. |
| `POST /partner/addons/:id/cancel` · `/resume` | Cancellation request for the period end, and its withdrawal. Another account's add-on: 404. |
| `POST /partner/addons/:id/renew` | Early renewal. `409 self_service_disabled` likewise. |
| Invoices, PDF, "I have paid" | The P4 partner billing routes. |

## 19. Switches, permissions, data

- `PARTNER_ADDONS_SELF_SERVICE` (new, off): partner-placed orders and renewals. Needs `PARTNER_ADDONS`.
- `PARTNER_SHADOW_FAILURE_ALERT` (optional number, default 20): failed observations a day at which Insights shows an alert.
- New admin routes and who may use them: `families`, `catalogue/:addOnId` → `partner_commercial`; `instances/:id/quantity`, `renew`, `fulfilment` → `partner_billing`; `simulate`, `report` → any reader.
- Migration `20270225090000-partner-addons-p4b1.cjs` (additive): `PartnerFeature.operationalCap` and availability `partial`; `PartnerAddOnFamily`; `PartnerAddOn.familyKey`; version `billingAlignment`, `firstPeriodPolicy`, `decisionRef` (covered by the immutability trigger); price period `initial_period`; eligibility kinds `account`, `requires_feature`; instance `scheduled`, `startsAt`, `pendingQuantity`, `alignedSubscriptionId`, fulfilment fields, `redundantSince`, `renewalStopped`; `PartnerInvoice.separateReason`; request kind `addon_extend`; `PartnerShadowFailureDaily`. Every test-only check stays. Down removes only what it added.
- Failed shadow observations are counted per day and feature (`PartnerShadowFailureDaily`, never request content) and returned in Insights `health.observationFailures`.

## 20. Test catalogue

`specs/fixtures/partner-addons-test-catalogue.mjs` holds the 27 proposed products with illustrative test prices and their classification. `scripts/partner-addons-test-catalogue.mjs` loads them into an isolated CI database, repeatably; it refuses any other database. It is not a migration. Built products are published by a second fixture account; planned, partial and undecided products stay drafts.

## 21. Corrections to P4 and P4b made here

- A renewal with nothing to pay (waived) no longer moves the period start into the future, for subscriptions and add-ons. Only the end moves; the start turns over when the period begins. Before, the plan or add-on would have been hidden for the renewal lead days.
- Withdrawing an unpaid add-on order removes only its line from a draft invoice shared with other charges.
