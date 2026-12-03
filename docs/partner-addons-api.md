# Partner add-ons API (Partner monetisation · P4b)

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
