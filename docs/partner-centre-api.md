# Partner Commercial Centre API (P6, 23 Dec 2026)

**Status:** dormant. Owner instructions P6 1–4 (23 Dec 2026); design and traceability are in the parent repo at `docs/plans/partner-monetisation/p6-0-discovery-and-architecture-2026-12-23.md`.

Every response is TEST data. Nothing on this page restricts any partner capability (`restrictionsApplied: false`). Nothing charges anyone, and nothing is sent by SMS, e-mail or push.

## 1. Switches (all off by default)

| Switch | Needs | Effect |
|---|---|---|
| `PARTNER_COMMERCIAL_CENTRE` | `PARTNER_PLANS` (+ `PARTNER_COMMERCIAL`) | Turns on every `/partner/centre/*` route and the admin enquiry routes. While off, they answer 404 `feature_disabled` before sign-in is checked. |
| `PARTNER_SUBSCRIPTION_SELF_SERVICE` | the centre switch + `PARTNER_BILLING` | Turns on the subscription actions. While off, they answer 409 `self_service_disabled`. |

The client switches only show the entry point. They grant nothing:
- portal: `NEXT_PUBLIC_PARTNER_COMMERCIAL_CENTRE`
- mobile: `--dart-define=PARTNER_COMMERCIAL_CENTRE=true`

**Turning the switches off:**
- Turning `PARTNER_COMMERCIAL_CENTRE` off removes the screens' data.
- Turning `PARTNER_SUBSCRIPTION_SELF_SERVICE` off stops new partner requests. Requests already made continue through finance as usual.
- Neither change touches any subscription, invoice, payment or entitlement.

## 2. Who may do what

| | Billing-account owner (gym owner, trainer, vendor) | Gym staff / vendor staff | Another partner |
|---|---|---|---|
| Overview | full | plan and entitlement counts only | own only |
| Entitlements | yes | yes (workplace plan), no commercial terms | own only |
| Plans, preview, actions, notices, enquiries | yes | 403 `acl_forbidden` | own only (foreign ids read as 404) |

- Staff never get billing or purchasing authority from employment, affiliation, gym ownership or payout relationships.
- The billing owner is resolved by the existing `subjectOf`.

## 3. Reads

- **`GET /partner/centre`** returns the overview. For the billing owner, `money` contains:
  - `payableNowTzs`
  - `openInvoices`
  - `overdueInvoices`
  - `nextDueAt`
  - `accountCreditTzs`, with `creditIsCash: false`
  - `underReview { count, tzs }`
  - `outcomeUnknown`
  - `paidNotApplied { count, tzs }`
  - `nextRenewalAt`

  The response also includes `subscription`:
  - plan;
  - dates;
  - `scheduledPlan`;
  - `invoice` (`awaiting_issue` while the invoice is a draft; its id is shown only once issued).

  `sections` lists which areas the server has switched on.
- **`GET /partner/centre/entitlements`** returns `features[]`. Each feature has:
  - `status`: `included`, `limited`, `unlimited`, `not_included` or `planned`.
  - `origin`: `plan`, `add_on`, `arrangement`, `adjusted`, `default` or `none`. An arrangement origin carries only `protected` and `endsAt`.
- **`GET /partner/centre/plans`** (owner only) returns the active plans with an approved current version:
  - Prices per period, with the TEST tax and total.
  - Features by status.
  - `trialDays`.
  - `action`: `current`, `subscribe`, `schedule_downgrade`, `cancel_to_default` or `none`.
  - `reason`: `not_priced`, `not_offered` or `request_pending`.

  Simulation plans and plans without a price are never sold.
- **`GET /partner/centre/notifications`** (owner) returns the prepared `PartnerBillingNotification` rows. It shows only a per-template allow-list of fields, with `delivery: 'off'`.
- **`GET /partner/centre/terms`** returns:
  - the billing policy in force;
  - the credit policy: non-cash, not withdrawable, applied by finance;
  - how payments are verified;
  - how disputes are handled;
  - document classes;
  - `legalStatus: 'draft_pending_counsel'` and `acceptanceRequired: false`.

## 4. Preview: `POST /partner/centre/subscription/preview`

Body: `{ action, planVersionId?, billingPeriod? }`. The preview writes nothing (`createsObligation: false`).

**Fields in the response:**
- the effective date: `after_verified_payment`, `period_end` or `now`;
- `changes[]`: each benefit before and after, with `keptBy` when an add-on or arrangement keeps it;
- `pricing`: price, discount, TEST tax, total, existing non-cash credit, and the estimated payable amount;
- `addOnOverlap`;
- `reviewNeeded`;
- `rules`: no proration, no refund, no benefits before a verified payment, no immediate cancellation, and the invoice is issued by FitFlex finance.

## 5. Actions: `POST /partner/centre/subscription/{subscribe|trial|schedule-change|clear-scheduled-change|cancel|resume|withdraw}`

These actions are for the owner only, and need self-service to be switched on.

**How they run:**
- They call the existing P4 lifecycle (`subscribe`, `startTrial`, `scheduleChange`, `cancel`, `resume`) with the partner as the actor and `source = 'self'`.
- All existing locks, rules, events, audit and refusal codes apply unchanged.

**What the partner can and cannot do:**
- **Subscribe or upgrade** creates a `payment_pending` subscription and a **draft** invoice. FitFlex finance issues it, which is the existing maker-checker step; nothing is active before a verified payment.
- **Withdraw** works only while the invoice is still a draft (`invoice_already_issued` otherwise).
- **Downgrade and cancel** take effect at the period end. There is no proration and no refund.

## 6. Billing enquiries (P6f)

New tables: `PartnerBillingEnquiry` and `PartnerBillingEnquiryMessage`, added by migration `20270501090000`. The migration refuses rollback while rows exist. Every row is TEST.

**Categories:**
- `unrecognised_payment`
- `payment_not_confirmed`
- `invoice_discrepancy`
- `usage_dispute`
- `missing_benefit`
- `account_credit`
- `subscription_change`
- `cancellation`

**Partner routes (owner only):**
- `GET /partner/centre/enquiries`, `POST /partner/centre/enquiries`, `GET /partner/centre/enquiries/:id`, `POST /partner/centre/enquiries/:id/messages`.
- An enquiry may reference a related record of type `invoice`, `payment_attempt`, `payment_notice`, `addon`, `subscription` or `usage_event`.
- The related record must be the caller's own; any other reads as 404.
- At most 5 enquiries may be open at once.
- FitFlex replies show as `fitflex`, never as a staff name.

**Admin routes:**
- `GET /admin/partner-billing/enquiries[/:id]` needs `partner_billing` or `partner_finance_view`.
- `POST …/:id/reply` and `POST …/:id/close` need `partner_billing`.

An enquiry changes no invoice, payment, credit, case, subscription or add-on. Finance acts through the existing two-person requests. Usage disputes keep their own P4c route, `POST /partner/usage/disputes`.

## 7. Endpoint signatures (CONTRIBUTING rule 6)

- New routes: as listed above.
- Changed internal signature: `lifecycle.subscribe` and `lifecycle.startTrial` accept an optional `source` (`'self'`). The default is unchanged (`'admin'`), so admin routes behave exactly as before.
