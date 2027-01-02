# Partner Commercial Centre API (P6, 23 Dec 2026)

**Status:** dormant. Owner instructions P6 1–4 (23 Dec 2026); design and traceability are in the parent repo at `docs/plans/partner-monetisation/p6-0-discovery-and-architecture-2026-12-23.md`.

Every response is TEST data. Nothing on this page restricts any partner capability (`restrictionsApplied: false`). Nothing charges anyone, and nothing is sent by SMS, e-mail or push.

## 1. Switches (all off by default)

| Switch | Needs | Effect |
|---|---|---|
| `PARTNER_COMMERCIAL_CENTRE` | `PARTNER_PLANS` (+ `PARTNER_COMMERCIAL`) | Turns on every `/partner/centre/*` route and the admin enquiry routes. While off, they answer 404 `feature_disabled` before sign-in is checked. |
| `PARTNER_SUBSCRIPTION_SELF_SERVICE` | the centre switch + `PARTNER_BILLING` | Turns on the subscription actions. While off, they answer 409 `self_service_disabled`. |
| `PARTNER_BILLING_STANDARD_AUTO_ISSUE` (P6.1 §5) | `PARTNER_BILLING_INVOICING` | A partner's own STANDARD plan or add-on request is issued at once (numbered, taxed, due date) through the existing issue path. Anything discretionary stays a draft for finance. Off: every request waits for a person, as before. |

Support limits (P6.1 §7) are configuration, not switches. Approved TEST defaults (23 Dec 2026); an unset or invalid value (not an integer from 1 to 1000) uses the default:

| Setting | Default | Meaning |
|---|---|---|
| `PARTNER_ENQUIRY_MAX_CONSECUTIVE` | 3 | partner messages in a row before FitFlex replies |
| `PARTNER_ENQUIRY_MAX_MESSAGES` | 50 | messages in one enquiry |
| `PARTNER_ENQUIRY_MAX_OPEN` | 5 | open ordinary enquiries per account |
| `PARTNER_ENQUIRY_MAX_OPEN_FINANCIAL` | 10 | open payment/invoice enquiries per account (a separate, higher safeguard) |
| `PARTNER_PLAN_REQUESTS_PER_DAY` | 10 | self-service subscribe/trial requests per account in 24 h |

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

### 2a. Explicit billing authority (P6.1 §3, owner decision 23 Dec 2026)

Billing authority is explicitly designated and independent of payout authority.

| Role | Can buy / change plans, add-ons, overage | Reads |
|---|---|---|
| Trainer, vendor | yes: their own account | own account |
| Gym owner designated as the gym's billing owner (`PartnerGymBillingOwner`, two-person `billing_owner_set`) | yes | own account |
| Gym owner not designated (co-owner, payout owner, oldest owner, no designation yet) | **no**: 409 `billed_to_another_owner` (someone else is designated) or `billing_owner_not_designated` (nobody is) | own account read-only: invoices, payments of their own issued invoices, enquiries, usage disputes, billing details |
| Gym staff, vendor staff | never (403) | plan and what it allows |

- A designation counts only while that person is still an open owner of the gym.
- **OD-1 (owner decision, 24 Dec 2026): authority at the affected scope.** Plans and add-ons that grant features or limits belong to the whole owner account (one `PartnerBillingAccount`, no location scope; the owner acts at every one of their gyms with it). So an owner with several gyms still cannot buy or change those while any of their open gyms has no billing owner decided: `billing_owner_not_designated` (conservative, as in M-3). Usage is scoped by gym (below), so the same owner, if designated at one or more gyms, **may** order a prepaid usage pack that grants no feature or limit (`kind = consumption_pack`) and ask for postpaid overage cover. `commercialAuthorityOf` then returns `authorised: false` with `scope: { usageOnly: true, gymIds }`; the overview shows `viewer.usagePurchasingOnly: true` and `sections.usagePackOrdering`.
- **Usage funding follows designation (P7.0 §4).** A gym's usage (`contextType = gym`) is funded by a gym-owner account only while that gym is designated to that account. Usage attributed through the payout-owner or oldest-owner fallback, or a gym designated to another owner, is still recorded (operational visibility) but funded by nothing (no allowance, pack or overage): allocation `exception` with reason `billing_owner_not_designated`, plus an `unfunded_usage` exception (`obligation: none`, `attribution`, `gymId`) for finance to resolve. No rating, no charge.
- `billingOwnerOfGym` (designated → payout owner → oldest owner) is unchanged and is used only for **attribution**: whose existing plan the gym's staff read, and whose account usage is recorded against. It is never authority, and (P7.0 §4) a fallback attribution never funds usage, so it can create no charge or obligation. Its other consumers are read-only: commercial observation and shadow measurement, admin billing-owner views.
- Nothing is moved when a designation is set or changed: subscriptions, invoices, credits, add-ons, usage obligations, arrangements and history stay with the account that holds them.
- Operational access and existing benefits are unaffected by a missing designation.
- Resolution workflow: Admin → Commercial → billing owner (`GET /admin/partner-commercial/gyms/:gymId/billing-owner`, request kind `billing_owner_set`, maker + checker).
- Overview `viewer.billingAuthority`: `own_account` | `designated` | `billed_to_another_owner` | `billing_owner_not_designated`.
- Impact assessment before any production enablement: `node scripts/partner-billing-ownership-impact.mjs` (READ ONLY; refuses non-test databases without the owner's approval flag).

### 2b. Partner response contracts (P6.1 §4)

Every partner answer from the centre, plans, billing, add-on, usage and provider-payment routes passes `src/shared/partner-response-contract.mjs`:
- a deny-list removes, at any depth: staff and approver ids, request/decision/arrangement/case/charge/price ids, tax policy references, evidence, review/verification/fulfilment/internal/finance/decision notes, billing-account and subject ids, provider references and transaction ids, raw payloads, callbacks, signatures, phone numbers and fingerprints;
- add-on answers are built from allow-lists (`partnerAddOnOffers`, `partnerAddOnHeld`, `partnerAddOnPreview`);
- (P7.0 §4) an entitlement source (`includedBy`, `sources`) whose `source` is `arrangement`, `override` or `cohort` loses its `id`; `overrideId` and `cohortId` are deny-listed. An add-on source keeps the partner's own instance ids.
Admin routes are unchanged and keep their audit detail.

### 2c. Explicit allow-lists (P7.0 closure §5)

`src/shared/partner-response-allowlist.mjs` names the fields each family may return: `centre`, `billing`, `addons`, `usage`, `plans`, `provider`. The deny-list applies first; then any key not named for that family is withheld. Entitlement keys (`gym.photos`, `trainer.clients`, …) and `*` are data, not field names, and pass.
- The lists started from the 271-key inventory of every partner read (18 UAT personas) and were completed by recording every key the partner specs return; each key was reviewed for internal data (§7 lists what the review removed).
- CI contract check: under the test runner on the isolated CI database an unlisted key is an error (`partner_contract_unlisted_key`), so every partner spec fails if a service adds an unreviewed field. `specs/partner-response-contract.specs.mjs` checks the lists and the mechanism. Outside tests an unlisted key is withheld and only its name is logged once.
- To add a field: review it, add it to the family's list (sorted), and say so in the PR (rule 6).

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
- Limits (P6.1 §7, configurable, see §1): 5 open ordinary enquiries, 50 messages per enquiry, 3 partner messages in a row.
- Payment and invoice problems (`unrecognised_payment`, `payment_not_confirmed`, `invoice_discrepancy`) are never stopped by the ordinary limit: they have their own cap (10, 409 `too_many_open_financial_enquiries`). The ordinary refusal lists them in `financialCategoriesStillOpen`.
- **Escalation at the financial cap (P7.0 §5).** A new discrepancy that names one of the partner's own records (`relatedType` + `relatedId`: invoice, payment attempt, payment notice, add-on, subscription, usage event) with no open case is accepted past the cap: 201 with `escalated: true`, queue `finance`, event data `escalatedOverLimit: true`. One open case per record (duplicates are pointed to it), so the partner's own records bound it. A financial enquiry naming no record at the cap is refused with `openFinancialEnquiries: [{ enquiryId, reference }]` and `escalation: 'name_the_invoice_or_payment'`. Existing cases stay readable and open to follow-ups (3 in a row, 50 per case).
- The same category about the same record (or with no record) while one is open: 409 `duplicate_enquiry` with `enquiryId` and `reference` of the existing case, so history is never hidden.
- Each enquiry carries `queue`: `finance` (payment/invoice) or `support`. The admin list shows open `finance` enquiries first.
- FitFlex replies show as `fitflex`, never as a staff name.

**Admin routes:**
- `GET /admin/partner-billing/enquiries[/:id]` needs `partner_billing` or `partner_finance_view`.
- `POST …/:id/reply` and `POST …/:id/close` need `partner_billing`.

An enquiry changes no invoice, payment, credit, case, subscription or add-on. Finance acts through the existing two-person requests. Usage disputes keep their own P4c route, `POST /partner/usage/disputes`.

## 6a. Billing details (setup) (P6.1 §6)

New table `PartnerBillingSetup` (migration `20270501091000`; refuses rollback while rows exist; `isTest = true`, country `TZ`; one open submission per account).

States: `not_started` → `pending_review` → `correction_required` → (resubmit) `pending_review` → `approved`. A resubmission marks the earlier row `superseded`; nothing is deleted.

**Partner (account owner; a gym owner without a designation may submit, it is information, not a purchase):**
- `GET /partner/centre/billing-setup` → `{ state, current, approved, taxConfigured, jurisdictions, operationalAccess: 'unchanged', canSubmit }`.
- `POST /partner/centre/billing-setup` `{ legalName, tradingName?, tin? (9 digits), vrn?, addressLine, region, requestedJurisdiction? }`. `requestedJurisdiction` must be an approved tax configuration or omitted ("not sure"). Refusals: 400 `invalid_field`, 409 `setup_under_review`, 409 `billing_not_available`.

**Finance:**
- `GET /admin/partner-billing/setups?status=submitted|correction_required|approved|superseded|all` (`partner_billing` or `partner_finance_view`).
- `POST /admin/partner-billing/setups/:id/correction` `{ reason }` (`partner_billing`; the reason is shown to the partner).
- (P7.0 L-1) Approval needs explicit billing authority: a gym owner with no designation at any gym gets 409 `billing_authority_required` and the details stay `submitted` (collection stays allowed; invoices, obligations and enquiries are untouched).
- (P7.0 L-3) `POST /admin/partner-billing/setups/:id/file-jurisdiction` files the tax configuration an approved setup asked for, once: an existing pending/approved request is returned (`alreadyFiled`), a pending one for the same account and configuration is linked (`linked`), and concurrent presses file one request. `GET /admin/partner-billing/setups?status=needs_filing` lists approved setups with nothing filed. Issued invoices keep their tax.
- (P7.0 final acceptance, independent re-review) A NEW tax request is filed only if a gym owner's account has billing authority now (`reason: billing_authority_required`); filings for one account are serialised; a filing whose request was rejected or cancelled is listed under `needs_filing` again; a filing error after approval answers `jurisdiction: { filed: false, reason: 'filing_failed' }` (the approval stands). Partner refusals lose internal keys at any depth (`partnerErrorBody`); `providerCostTzs` and `paymentRequestId` never reach a partner; `POST /partner/usage/overage-authorizations` answers `{ request: { status, summary } }` only.
- `POST /admin/partner-billing/setups/:id/approve` (`partner_billing`). The reviewer must differ from the submitter (409 `reviewer_must_differ`). If a requested tax configuration differs from the account's and the reviewer also holds `partner_commercial`, approval FILES the existing two-person `tax_jurisdiction_change` request (this reviewer is its maker); without `partner_commercial` the answer says `jurisdiction: { filed: false, reason: 'commercial_maker_required' }` and a commercial maker files it the usual way (security re-review M-1); the first-jurisdiction and later-change controls are unchanged. Nothing is inferred from location; no new rate is introduced.

The overview carries `billingSetup: { state, taxConfigured }`. Operational access never depends on it.

## 6b. Standard invoice issuance (P6.1 §5)

Why self-service requests were drafts until P6.1: in P4 only the scheduled renewal run issued invoices automatically (`issueIn` under `PARTNER_BILLING_INVOICING`); a first request from the centre or an add-on order made a draft and waited for finance's `POST /admin/partner-billing/invoices/:id/issue`.

With `PARTNER_BILLING_STANDARD_AUTO_ISSUE` (off), `issueIfStandard` issues the draft of a partner's own request at once only when that request created the draft (never a draft it joined; security re-review H-1), every charge on it is a plan or add-on purchase made by the same person, and **every** charge on it is standard: decided `charge` with reason `standard`, no discount, no request reference, not a replacement, pending. The same numbering series, tax, due date, event, audit and notice as a manual issue are used. Discounts, exemptions, commitments, held charges, admin-made subscriptions and negotiated arrangements stay drafts for a person (maker-checker unchanged). Renewals already issue this way under `PARTNER_BILLING_INVOICING`. Approved packs follow the add-on order path. The partner answer then says `awaiting: 'payment'` with the issued invoice's number, total, balance and due date; otherwise `awaiting: 'invoice_issue'`.

## 7. Endpoint signatures (CONTRIBUTING rule 6)

**P7.0 closure (24 Dec 2026):**
- New route: `POST /admin/partner-billing/setups/:id/file-jurisdiction` (L-3; `partner_billing`, filing needs `partner_commercial`). New filter `GET /admin/partner-billing/setups?status=needs_filing`.
- New refusal: `POST /admin/partner-billing/setups/:id/approve` answers 409 `billing_authority_required` (with `reason`) for a gym owner with no designation (L-1). Submission is unchanged.
- Behaviour change (L-2): partner plan actions, add-on order/cancel/resume/quantity/renew and the second approval of a gym owner's overage authorisation read billing authority again inside their transaction, under per-gym advisory locks that `billing_owner_set` takes exclusively. New optional internal parameter `authorize` on `lifecycle.{startTrial,subscribe,cancel,resume,scheduleChange}` and `addOns.{order,cancel,resume,changeQuantity,renewNow}`; admin callers pass none and are unchanged.
- Changed partner responses (§5, fields removed): `submittedBy` (payment notices), `raisedBy` (usage disputes), `correlationId`, `idempotencyKey`, `authorizationRef` (usage events). No portal or mobile partner screen read them. Every other partner field is now on an explicit allow-list (§2c).
- Changed partner responses (fields added, §3 OD-1 parity): `GET /partner/centre` `viewer.usageScope { eligibleGyms[{id,name}], excludedGyms[{id,name,reason}] }` for a partly designated owner (reason `billing_owner_not_designated` | `billed_to_another_owner`); `GET /partner/addons` offers carry `usageOnly` (a prepaid usage pack that grants nothing account-wide). Server-decided; the apps only show them.
- No change to pricing constants, payout engine, settlement, check-in logic or `src/auth/*`.

**P7.0 (24 Dec 2026):** no new route and no route removed.
- `POST /partner/addons/orders`: a usage-only owner (OD-1) may order a `consumption_pack` version that grants no feature or limit; every other version is still refused `billing_owner_not_designated`.
- `POST /partner/usage/overage-authorizations`: accepted for a usage-only owner (still needs `PARTNER_ADDONS_SELF_SERVICE`, and only files a request for a second person).
- `POST /partner/centre/enquiries`: at the financial cap, a named-record discrepancy returns 201 `escalated: true`; the 409 at the cap adds `openFinancialEnquiries` and `escalation`.
- `GET /partner/centre`: adds `viewer.usagePurchasingOnly` and `sections.usagePackOrdering`.
- Usage allocation (no route): gym usage attributed by fallback is held (`exception`, reason `billing_owner_not_designated`). Payout routing, settlement and pricing constants are unchanged.

**P6.1 (23 Dec 2026):**
- New routes: `GET|POST /partner/centre/billing-setup`, `GET /admin/partner-billing/setups`, `POST /admin/partner-billing/setups/:id/correction`, `POST /admin/partner-billing/setups/:id/approve`.
- New refusals: `billing_owner_not_designated` (409) on plan self-service, add-on order/cancel/resume/renew and overage requests; `duplicate_enquiry`, `too_many_open_financial_enquiries` (409); `setup_under_review`, `setup_not_under_review`, `reviewer_must_differ` (409).
- Changed partner responses (fields removed, P6.1 §4): add-on offers/mine/order/preview/cancel/resume/renew no longer carry `billingAccountId`, `implementationStatus`, request/approver ids, charge rows or the simulator's internal steps; payment-methods no longer carries `verifiedBy`; usage events no longer carry `billingAccountId`; payment notices no longer carry `billingAccountId`. No portal or mobile screen read these.
- Changed partner response (fields added): centre `viewer.billingAuthority`, `viewer.billingOwnerNotDesignated`, `billingSetup`; subscribe answer `autoIssue` and, when issued, `invoice`; enquiry `queue`.
- Behaviour change: a gym owner needs an explicit designation to buy (see §2a). Trainers and vendors are unchanged.
- Preview `rules.standardInvoicesIssuedAutomatically` (true only while the auto-issue switch is on).
- Overage request (`POST /partner/usage/overage-authorizations`): only `capTzs`, `expiresAt`, `meterId` are read; the account is always the caller's (security re-review H-2).
- No change to pricing constants, payout engine, settlement, check-in logic or `src/auth/*`.

**P6:**

- New routes: as listed above.
- Changed internal signature: `lifecycle.subscribe` and `lifecycle.startTrial` accept an optional `source` (`'self'`). The default is unchanged (`'admin'`), so admin routes behave exactly as before.

### P7.0 closure §6: internal enquiry priority and targets (24 Dec 2026)

- New admin route `POST /admin/partner-billing/enquiries/:id/priority` (`partner_billing`), body `{ priority, reason }`,
  priority one of `standard | duplicate_charge | unauthorised_charge | paid_not_applied`; reason at least 5 characters.
  400 `invalid_priority` / `reason_required`, 404, 409 `enquiry_closed`. Writes event `billing_enquiry_priority_set`
  `{ from, fromSource, to, reason }`. Changes no financial record; sends nothing.
- Admin enquiry views (`GET /admin/partner-billing/enquiries[/:id]`) gain `internal: { priority, source (staff | category | default),
  target { amount, unit (working_days | hours), configured }, dueAt, respondedAt, state (due | overdue | met | missed |
  closed_without_reply), internalOnly: true, prioritySetBy, prioritySetAt }`. Partner views do not change.
- Suggested class when staff have not set one: `unrecognised_payment` → `unauthorised_charge`; `payment_not_confirmed` →
  `paid_not_applied`; anything else `standard`. `duplicate_charge` is only set by staff.
- Queue order: open priority cases, then open finance cases, then the rest (each by last activity), as before otherwise.
- Configuration: `PARTNER_ENQUIRY_TARGET_STANDARD` (default `1d`, the owner's one working day), `PARTNER_ENQUIRY_TARGET_DUPLICATE_CHARGE`,
  `PARTNER_ENQUIRY_TARGET_UNAUTHORISED_CHARGE`, `PARTNER_ENQUIRY_TARGET_PAID_NOT_APPLIED` (each `<n>d` working days or `<n>h`
  hours; unset = the standard target; no faster figure is assumed), `PARTNER_SUPPORT_HOLIDAYS` (YYYY-MM-DD list; working
  days are Monday to Friday in Africa/Dar_es_Salaam). Migration `20270516090000-partner-enquiry-priority` (additive).
- Rule 6: new admin endpoint; no pricing, payout, settlement, check-in or auth change.

### P7.0 final integration §2: admin actions follow the partner's billing authority (30 Dec 2026)

An admin action that creates or increases a partner's commercial commitment is held to the same billing authority the
partner would need (`plans.commitmentAuthority`), read inside the transaction under the gym billing-owner locks (L-2).
The partner_billing, partner_commercial and finance permissions are not commercial ownership. No endpoint signature
changes; a refused action answers `409 billing_owner_not_designated` (or `billed_to_another_owner`).

| Admin action | Rule for a gym owner |
|---|---|
| `POST /admin/partner-billing/subscriptions`, `/subscriptions/trial` | full authority (every gym designated, or billed to another owner; none undecided) |
| `POST /admin/partner-addons/orders`, `/instances/:id/renew` | full authority; a usage-only pack accepts usage-scoped authority (OD-1) |
| financial requests `one_time_charge`, `trial_extension` | full authority, at filing and again at approval |
| financial requests `addon_grant`, `addon_extend` | as add-on orders (usage-only packs: usage-scoped authority) |
| commercial requests `subscription_grant` (comp, promo, grandfathered), `subscription_extend`, `override_grant` (a grant; switching off or 0 is not), `arrangement_create` (plan_grant, grandfather, feature_grant; a cohort grant checks every gym-owner member), `arrangement_amend` (changed terms or a longer period), `cohort_member_add` (a cohort that carries such a grant) | full authority, at filing and again at approval |

Unchanged: existing subscriptions, arrangements, overrides and add-ons; cancelling, ending, shortening and reducing;
discounts and fee exemptions; invoices, payment notices, verification and approval; credit notes, voids, refunds,
reversals and reconciliation; debit adjustments and period corrections of existing obligations; usage-overage
authorisation (already usage-scoped since L-2); billing-owner designation itself; payout ownership. Trainers and vendors
are their own account and are unaffected.
