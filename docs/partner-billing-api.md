# Partner billing API (Partner monetisation · P4)

Billing, invoicing and the subscription lifecycle for gym owners, trainers and vendors.

**Development and isolated testing only.** Every switch is off by default. Every document is a TEST document: the database refuses to store anything else (`"isTest" = true` checks). Nothing here restricts a partner, and nothing here reads or writes commissions, settlements, payouts or AzamPay.

Built on P1 (`docs/partner-plans-api.md`), P2 (`docs/partner-commercial-api.md`) and P3 (`docs/partner-shadow-api.md`).

## 1. Switches

All off unless set. Each one gates only its own part.

| Variable | Gates | Needs |
|---|---|---|
| `PARTNER_BILLING` | The billing engine and every route in this file (404 `feature_disabled` when off) | `PARTNER_PLANS`, `PARTNER_COMMERCIAL` |
| `PARTNER_BILLING_INVOICING` | Issuing an invoice (giving it a number). Off: invoices stay drafts (409 `invoice_issuance_disabled`) | `PARTNER_BILLING` |
| `PARTNER_BILLING_PAYMENTS` | Payment notices, verification and approval (409 `payment_verification_disabled`) | `PARTNER_BILLING` |
| `PARTNER_BILLING_JOBS` | The scheduled lifecycle run and `POST /lifecycle/run` | `PARTNER_BILLING` |
| `PARTNER_BILLING_NOTIFICATIONS` | Preparing notification rows. **Nothing is sent in P4.** Off: rows are stored as `suppressed` | `PARTNER_BILLING` |
| `PARTNER_BILLING_PROVIDER` | Reserved for a payment provider. Read and reported; does nothing | `PARTNER_BILLING` |
| `PARTNER_PLANS_ENFORCE` | Feature enforcement (P3). Unchanged: capped at `shadow` | `PARTNER_PLANS` |

A paid subscription can be active while enforcement is off: the two are independent. There is no switch for live charging: it does not exist in this phase.

## 2. Who may do what

| Scope | Role | May |
|---|---|---|
| `partner_finance_view` | Read-only finance | Read everything under `/admin/partner-billing` |
| `partner_billing` | Billing administrator | Subscriptions, tax area of an account, draft / issue / discard invoices, apply credit, retry activation, run the lifecycle |
| `partner_billing_verify` | Payment verification maker | Record a payment notice for a partner; verify a notice |
| `partner_billing_approve` | Payment verification checker | Approve or reject a notice |
| `partner_finance_adjust` | Financial adjustment maker | Ask for: one-time charge, debit adjustment, charge release / cancel, invoice void, credit note, account credit, credit for unused time or a duplicate payment, refund request, payment reversal, period correction |
| `partner_finance_approve` | Financial adjustment approver | Decide those requests |
| `partner_commercial` | Commercial configuration maker (P2) | Ask for: billing policy, tax configuration, plan price, trial extension |
| `partner_commercial_approve` | Commercial approver (P2) | Decide those requests |
| `audit` | Audit | Read `/events` |

Rules that no scope overrides, super-admins included:

- Nobody decides their own financial request (`403 cannot_decide_own_request`; database check `partner_fin_request_other_person_ck`).
- The person who recorded a payment notice cannot verify it; the person who verified it, or recorded it, cannot approve it (database check `partner_notice_people_ck`).
- Every request needs a reason of at least five characters; decided requests, issued invoices, allocations, credit entries, credit notes, adjustments and events cannot be edited (triggers).
- Partners, staff and members never reach an admin route. A partner reaches only `/partner/billing/*`, for their own account.

## 3. Data model

```mermaid
erDiagram
  PartnerBillingAccount ||--o{ PartnerSubscription : has
  PartnerBillingAccount ||--o{ PartnerCharge : owes
  PartnerBillingAccount ||--o{ PartnerInvoice : billed
  PartnerBillingAccount ||--o{ PartnerCreditEntry : "credit ledger"
  PartnerPlanVersion ||--o{ PartnerPlanPrice : "price per period"
  PartnerPlanVersion ||--o{ PartnerSubscription : on
  PartnerSubscription ||--o{ PartnerCharge : "activation, renewals"
  PartnerSubscription ||--o{ PartnerSubscriptionAgreement : "accepted under"
  PartnerCharge ||--o| PartnerInvoiceLine : "invoiced once"
  PartnerInvoice ||--|{ PartnerInvoiceLine : lines
  PartnerInvoice ||--o{ PartnerPaymentNotice : "I have paid"
  PartnerInvoice ||--o{ PartnerCreditNote : corrected_by
  PartnerPaymentNotice ||--|| PaymentRequest : "decided as PARTNER_BILLING"
  PartnerPaymentNotice ||--o{ PartnerPaymentAllocation : applied_as
  PartnerPaymentAllocation }o--o| PartnerInvoice : to
  PartnerFinancialRequest ||--o{ PartnerFinancialAdjustment : approves
  PartnerFinancialRequest ||--o{ PartnerCreditNote : approves
  PartnerTaxPolicyVersion ||--o{ PartnerCharge : "tax treatment"
  PartnerBillingPolicyVersion ||--o{ PartnerInvoice : "due-date rules"
  PartnerInvoiceNumberCounter ||--o{ PartnerInvoice : numbers
```

| Table | Holds | Unique | Kept |
|---|---|---|---|
| `PartnerFinancialRequest` | Maker-checker request: kind, payload, readable summary, reason, who asked, who decided, result | — | Forever; never deleted; frozen once decided |
| `PartnerBillingPolicyVersion` | Trial, grace, past-due, renewal lead, due days, reminders, fixed policy choices; effective dates | `version` | Forever (history of every policy) |
| `PartnerTaxPolicyVersion` | Jurisdiction, treatment (`standard`, `exempt`, `zero_rated`, `not_registered`), rate in basis points, inclusive / exclusive, line or invoice level, rounding, registration details, fiscal-receipt flag | `(jurisdiction, version)` | Forever |
| `PartnerPlanPrice` | Price of a plan version for one billing period; effective dates | one open price per `(planVersionId, billingPeriod)` | Forever |
| `PartnerCharge` | The ledger: account, source, plan and price version, period, quantity, unit price, discount, tax treatment and rate, net, tax, gross, currency, status, every arrangement that was weighed, the approving request | `sourceKey` | Forever |
| `PartnerInvoiceNumberCounter` | Last number of each series | `series` | Forever |
| `PartnerInvoice` | Number, account, amounts, paid, credited, dates, bill-to and tax snapshots, policy versions, fiscal receipt reference (empty) | `number` | Forever; immutable once issued |
| `PartnerInvoiceLine` | One line per charge | `chargeId` | With its invoice |
| `PartnerPaymentNotice` | Invoice, amount, method, reference, date paid, evidence reference, who recorded / verified / decided, rejection reason, activation result | live `referenceKey` | Forever |
| `PartnerPaymentAllocation` | What an approved payment was applied to; reversals are negative rows | — | Forever; append-only |
| `PartnerCreditEntry` | Account-credit ledger (+ adds, − uses) | `(sourceType, sourceId)` | Forever; append-only |
| `PartnerCreditNote` | Numbered correction of an issued invoice: net, tax, total, effect | `number` | Forever; append-only |
| `PartnerFinancialAdjustment` | Approved credits, debits, refund requests (never disbursed), reversals | — | Forever; append-only |
| `PartnerBillingEvent` | Financial history | `dedupeKey` (steps that happen once) | Forever; append-only |
| `PartnerBillingNotification` | Prepared notifications | `dedupeKey` | Operational; may be pruned later |
| `PartnerSubscriptionAgreement` | Agreement version, terms reference, plan version, refund-policy reference, tax configuration, accepted when and by whom | `(subscriptionId, agreementVersion)` | Forever |

Changed: `PartnerSubscription` (+ `payment_pending`, `billingPeriod`, `anchorDay`, `graceEndsAt`, `pastDueSince`, `policyVersionId`, `replacesSubscriptionId`, `endReason`; one `payment_pending` per account), `PartnerBillingAccount` (+ `trialUsedAt`, `taxJurisdiction`), `PaymentRequest` (+ `partnerNoticeId`).

Retention above is the technical default. The legal retention period for financial records is a question for the accountant and counsel.

### Money

Whole Tanzanian shillings as integers (`bigint` columns), calculated in `BigInt`. No floating-point value becomes an amount. A percentage discount is rounded down. Tax is rounded by the rule on the tax configuration (`half_up`, `half_even`, `down`, `up`). Every charge and line satisfies `net + tax = gross` (database check).

## 4. Charges

`sourceType`: `subscription_activation`, `subscription_renewal`, `one_time`, `adjustment`. The table also accepts `addon_recurring`, `addon_one_time` and `usage` for later phases; the service refuses them (`charge_source_not_supported`). Shadow observations are never a source.

`sourceKey` is the identity of the obligation and is unique:

| Source | Key |
|---|---|
| Activation | `subscription:<subscriptionId>:activation` |
| Renewal | `subscription:<subscriptionId>:renewal:<period start ISO>` |
| One-time | `one_time:<financial request id>` |
| Adjustment | `adjustment:<financial request id>` |

Creating a charge with a key that exists returns the existing charge.

Before a charge is made the partner's commercial position is resolved (P2) and weighed, always in this order:

1. A live arrangement already gives this plan or a higher one → **nothing is charged** (`waived`, reason `commitment`). A new paid subscription for it is refused: `409 covered_by_commercial_arrangement`.
2. A fee exemption covers this kind of charge → `waived`, reason `exemption`. An exemption beats any discount.
3. Discounts that cover it → the single highest percentage applies. Discounts never add together.
4. The account has unresolved commercial conflicts → the charge is `held` until a `charge_release` request is approved.

Plan charges count as charge kind `plan`; one-time charges and debit adjustments as `one_time`. Every arrangement weighed, and the one that decided, is stored on the charge (`commercialSource`).

```mermaid
stateDiagram-v2
  [*] --> pending: created
  [*] --> waived: exemption, commitment, full discount, free plan
  [*] --> held: commercial conflict
  held --> pending: charge_release approved
  held --> cancelled: charge_cancel approved
  pending --> invoiced: put on a draft invoice
  invoiced --> pending: draft discarded
  pending --> cancelled: charge_cancel approved
  invoiced --> cancelled: invoice voided
```

## 5. Invoices

```mermaid
stateDiagram-v2
  [*] --> draft: from pending charges
  draft --> [*]: discarded (charges return to pending)
  draft --> issued: issue (number assigned under a lock)
  issued --> partially_paid: part payment or part credit
  issued --> paid: settled in full
  partially_paid --> paid: settled in full
  issued --> void: invoice_void approved (nothing settled)
  paid --> issued: payment_reversal approved
  paid --> partially_paid: payment_reversal approved (part remains)
```

- A draft is the preview (`GET /invoices/:id`, `/pdf`).
- Issuing takes the next number of the series `TEST-INV-<year>` under a row lock: concurrent issues queue; none shares or skips a number. Credit notes use `TEST-CN-<year>`.
- Once issued, the number, amounts, dates, bill-to and tax snapshots cannot change (trigger). Only settlement fields move (`paidTzs`, `creditedTzs`, `status`, `lapsedAt`, void fields, `fiscalReceiptRef`).
- A charge is on one invoice only (`PartnerInvoiceLine.chargeId` is unique).
- Corrections: a **void** (only when nothing is settled against it), a **credit note** (reduces the balance, or goes to account credit for a paid invoice) or an **adjustment**. Each needs a second person.
- An unpaid invoice whose subscription expired is marked `lapsedAt`: kept as issued, no longer payable.
- `isFiscalReceipt` is always `false`. The PDF carries the test notice, a TEST watermark and "not a valid fiscal receipt".

### Tax

No rate, registration status or fiscal obligation is assumed. A partner account has a `taxJurisdiction` (set by a billing administrator); a charge needs an approved tax configuration for it (`409 tax_configuration_missing` otherwise). Supported: jurisdiction codes (for example a mainland and a Zanzibar configuration), tax-inclusive and tax-exclusive prices, a rate in basis points, exempt / zero-rated / not-registered treatment, effective dates, four rounding rules, line-level or invoice-level calculation, a fiscal receipt reference, and tax on credit notes in proportion. All configurations in this phase are marked test.

## 6. Payment notices, allocation, activation

```mermaid
stateDiagram-v2
  [*] --> submitted: partner or staff records it (activates nothing)
  submitted --> withdrawn: sender withdraws
  submitted --> verified: finance verifies (not the sender)
  submitted --> rejected: checker rejects, with a reason
  verified --> rejected: checker rejects, with a reason
  verified --> approved: a different person approves
  approved --> reversed: payment_reversal approved
```

**The decision path.** A notice opens a pending `PaymentRequest` carrying `partnerNoticeId` (product type `PARTNER_BILLING`, provider `admin_approved`). Approval and rejection go through `adminPaymentService.decide({ channel: 'partner_billing' })`:

- `checkConfirmation` → `beforePartnerPayment`: the notice must be verified; the approver is neither the verifier nor the sender; the amount is the amount on the notice.
- `writeDecision` → `writePartnerDecision`: **one transaction** for the payment request, the notice, the allocation, the invoice, the account credit, the events and the audit rows.
- The generic `/admin/payment-requests/*` routes answer `409 use_partner_billing` for these requests: decision, edit, verify, change request, confirmation. A provider (`automated`) can never decide one.

**Allocation** (`allocatePayment`):

| Case | Result |
|---|---|
| Exact | All to the invoice → `paid` |
| Partial / underpayment | To the invoice → `partially_paid`; nothing activates |
| Overpayment | Invoice takes its balance; the rest becomes account credit |
| Invoice void, lapsed or already paid | The whole amount becomes account credit and is flagged for review (staff may record it; a partner cannot pay such an invoice) |
| Duplicate reference | Refused at submission: `409 reference_already_used` (letters and digits compared, case ignored) |
| Failed verification | Rejected with a reason; nothing changes; the reference is free again |
| Reversal | Opposite allocation rows; the invoice's paid amount goes back; credit from it is removed; **the subscription is not switched off**: flagged for a person |

An approved amount is allocated once (`already_allocated`), and the parts always add up to the payment.

**Activation** happens when an invoice becomes `paid`, inside the same transaction, in a savepoint. Each subscription charge is applied once (`appliedAt` under a lock). If activation fails, the payment, allocation and invoice stay as recorded; the notice shows `activationStatus: failed` with the error, the event `activation_failed` is written, and `POST /invoices/:id/retry-activation` finishes it. Retrying is safe.

Refunds: a `refund_request` is approved and set aside from the account credit (`approved_not_disbursed`). **Nothing is transferred or paid out by this system.**

### Guided reconciliation after a reversal

A reversal never removes a partner's access. `GET /reconciliation/reversals` lists reversed payments that still need a decision; `GET /reconciliation/reversals/:noticeId` puts on one page: the reversed payment, the affected invoice and what is outstanding again, the subscription and add-ons it paid for (`accessRemoved` is always `false`), commercial commitments in force, account credit available, and the actions to consider. `POST …/resolve { decision, note }` records what was decided (`await_new_payment`, `apply_account_credit`, `cancel_at_period_end`, `keep_under_commitment`, `period_correction_requested`, `no_action_needed`). Recording a decision changes no financial record and no subscription: the correction itself is made with the existing approved workflows (a new payment notice, account credit, cancellation at the period end, an approved `subscription_period_correction`). History is never rewritten.

### What needs a second person (owner decision 2026-12-03)

Routine invoices raised from independently approved prices, policies and accepted agreements are issued by the billing administrator without a separate approval. A second person is required for: discretionary one-time charges, exceptional prices and non-standard discounts (both are commercial arrangements or price versions, approved in P2 or as `plan_price_set`), debit adjustments, credit notes, invoice voids, refund requests, release of held charges, payment reversals, credits, period corrections and trial extensions.

## 7. Subscription lifecycle

States: `trialing`, `payment_pending`, `active`, `past_due`, `grace`, `cancelled`, `expired`. `scheduled_change` is what the API shows (`displayState`) for an `active` or `trialing` subscription with a cancellation or a lower plan booked for the period end.

| From | To | When |
|---|---|---|
| `trialing` | `active` | (a paid plan replaces the trial on verified payment; the trial itself becomes `cancelled`, reason `replaced`) |
| `trialing` | `expired` | Trial ended unpaid |
| `trialing` | `cancelled` | Cancelled at trial end, or replaced by a paid plan |
| `payment_pending` | `active` | Verified, approved payment settles its invoice |
| `payment_pending` | `cancelled` | Request withdrawn, its charge cancelled or its invoice voided |
| `payment_pending` | `expired` | Its invoice lapsed (due date plus grace) |
| `active` | `active` | Renewal paid: the period is extended |
| `active` | `past_due` | Period ended, renewal unpaid, policy has a past-due window |
| `active` | `grace` | Period ended, renewal unpaid, no past-due window (the proposed policy) |
| `active` | `cancelled` | Period ended with a cancellation booked; a booked move to a plan with nothing to pay; replaced by an upgrade |
| `active` | `expired` | Period ended with nothing to renew |
| `past_due` | `active` / `grace` | Renewal paid / past-due window ended |
| `grace` | `active` / `expired` | Renewal paid / grace ended unpaid |
| `cancelled`, `expired` | — | Final. A new subscription is a new row |

Anything not listed is refused (`canTransition`).

Rules (policy version, configurable where the policy allows):

- **Trial:** one per billing account (`trialUsedAt`), `trialDays` long, no charge. A promotional extension is an approved `trial_extension` request.
- **Paid activation:** `POST /subscriptions` → `payment_pending` + activation charge + draft invoice. Active only after a verified, approved payment. The period starts at activation.
- **Upgrade:** a higher plan is a new `payment_pending` subscription that replaces the live one when paid. No proration is calculated. Unused prepaid time on the replaced plan raises an `unused_prepaid_review` with a suggested value; a credit for it is an approved `unused_prepaid_credit`, capped at what was paid.
- **Downgrade:** booked for the period end (`pendingPlanVersionId`). The renewal is raised at the lower plan's price and the plan switches when the new period starts.
- **Cancellation:** at the period end; `resume` withdraws it before then.
- **Renewal:** `renewalLeadDays` before the period ends the run raises one renewal charge and invoice for exactly the next period.
- **Early renewal:** the running period carries on untouched; the next period is added to its end. No day is lost and none is given away.
- **Late renewal (in grace):** the new period still starts where the old one ended.
- **Expiry:** the resolver ignores a subscription that is not live, so the partner is on the default plan. No record is deleted and nothing else is touched.
- **Existing commitments take precedence** (section 4).

Calendar: Africa/Dar_es_Salaam. Monthly, quarterly and annual periods are calendar months from the activation instant. The day of the month is kept as an anchor: a subscription that starts on the 31st renews on 28 or 29 February and on 31 March; one that starts on the 29th or 30th likewise returns to its own day.

### The scheduled run

`partnerBillingLifecycleJob` (hourly) and `POST /lifecycle/run` call the same `runLifecycle`. It does nothing unless `PARTNER_BILLING` and `PARTNER_BILLING_JOBS` are on and a billing policy is approved. It issues invoices only while `PARTNER_BILLING_INVOICING` is on; otherwise renewals wait as drafts.

Each subscription is handled in its own transaction under a row lock (`FOR UPDATE SKIP LOCKED`). Every step is decided from the subscription's own dates, so a run after a missed schedule or a restart catches up in one pass, and every write is keyed (charge `sourceKey`, event and notification `dedupeKey`, state guards), so a repeated or concurrent run changes nothing twice.

Steps: period turnover and booked plan change · trial-ending reminders · trial end · renewal charge and invoice · period end (cancel / past due / grace / nothing to renew) · past-due window end · grace-ending reminder · grace end and invoice lapse · unpaid first invoice lapse · payment-due reminders.

## 8. Notifications

Templates: `trial_ending`, `renewal_approaching`, `invoice_issued`, `payment_notice_received`, `payment_verified`, `payment_rejected`, `payment_due`, `grace_ending`, `subscription_expired`, `subscription_changed`.

Rows are written to `PartnerBillingNotification`, one per dedupe key. **P4 sends none of them**: no push, SMS, email or WhatsApp is triggered. Wording is not written yet; text will be externalised with Swahili marked for native review when sending is built.

## 9. Routes

Admin, under `/admin/partner-billing` (all `PARTNER_BILLING`):

| Method and path | Scope | What |
|---|---|---|
| `GET /overview` | read | Invoiced, verified collections, outstanding, credit notes, account credit, refund requests, recurring revenue (monthly and annualised), ageing, queues, switches. `actualRevenueTzs` is always 0 |
| `GET /configuration` | read | Switches, policy versions, tax configurations, prices, the proposed test policy, allowed values, state transitions |
| `GET /charges` · `/invoices` · `/payment-notices` · `/allocations` · `/subscriptions` · `/credits` · `/requests` · `/notifications` | read | Lists. Filters: `partnerType`, `subjectType`, `subjectId`, `billingAccountId`, `cohortId`, `status`, `from`, `to`, `limit`; plus `sourceType`, `planVersionId`, `overdue`, `invoiceId`, `kind` where they apply |
| `GET /receivables` | read | Ageing per partner and per invoice |
| `GET /reconciliation/reversals` · `/reconciliation/reversals/:noticeId` | read | Reversed payments to reconcile; the guided case |
| `POST /reconciliation/reversals/:noticeId/resolve` | `partner_billing` | Record the decision (changes no record) |
| `GET /reconciliation` | read | Failed activations, payments needing review, unused prepaid reviews, invoices whose paid amount differs from their allocations, account credits |
| `GET /events` | read or `audit` | Financial history |
| `GET /accounts/:subjectType/:subjectId` | read | One partner's billing account |
| `GET /invoices/:id` · `/invoices/:id/pdf` | read | Detail / PDF (a draft is the preview) |
| `GET /export?report=invoices\|charges\|collections\|receivables` | read | CSV; every row marked TEST |
| `POST /accounts/tax-jurisdiction` | `partner_billing` | Set the account's tax area |
| `POST /subscriptions/trial` · `/subscriptions` | `partner_billing` | Start the trial / request a paid subscription |
| `POST /subscriptions/:id/cancel` · `/resume` · `/scheduled-change` · `/agreement` | `partner_billing` | Lifecycle actions; record the agreement reference |
| `POST /invoices` · `/invoices/:id/issue` · `/discard` · `/apply-credit` · `/retry-activation` | `partner_billing` | Invoice actions |
| `POST /lifecycle/run` | `partner_billing` | Run the lifecycle now |
| `POST /invoices/:id/payment-notices` · `/payment-notices/:id/verify` | `partner_billing_verify` | Record / verify a notice |
| `POST /payment-notices/:id/decide` | `partner_billing_approve` | Approve or reject |
| `POST /requests` · `/requests/:id/withdraw` | by kind | Ask for a financial or configuration change |
| `POST /requests/:id/decide` | by kind | Approve or reject it |

Partner (portal and app; the screens are P6), `PARTNER_BILLING`, signed-in gym owner, trainer or vendor only (staff: 403):

| Method and path | What |
|---|---|
| `GET /partner/billing/invoices` | Own issued invoices and account credit |
| `GET /partner/billing/invoices/:id` · `/pdf` | Own invoice (anyone else's, or a draft: 404) |
| `POST /partner/billing/invoices/:id/payment-notices` | "I have paid" (`PARTNER_BILLING_PAYMENTS`) |
| `POST /partner/billing/payment-notices/:id/withdraw` | Withdraw an unverified notice |

One backend model serves the portal and the app; no route needs a particular channel.

### Financial request kinds and payloads

| Kind | Payload |
|---|---|
| `billing_policy_publish` | `{ rules, effectiveFrom? }` |
| `tax_policy_publish` | `{ jurisdiction, treatment, rateBps?, pricesIncludeTax?, level?, rounding?, registration?, fiscalReceiptRequired?, effectiveFrom? }` |
| `plan_price_set` | `{ planVersionId, billingPeriod, priceTzs, effectiveFrom? }` (operational plans only: `409 simulation_plan`) |
| `trial_extension` | `{ subscriptionId, days }` |
| `one_time_charge` | `{ subjectType, subjectId \| billingAccountId, description, unitPriceTzs, quantity? }` |
| `debit_adjustment` | `{ …account, description, amountTzs }` |
| `charge_release` · `charge_cancel` | `{ chargeId }` |
| `invoice_void` | `{ invoiceId }` (`409 invoice_has_payments` when anything is settled) |
| `credit_note` | `{ invoiceId, amountTzs, disposition: reduce_balance \| account_credit }` |
| `account_credit` | `{ …account, amountTzs }` |
| `unused_prepaid_credit` | `{ subscriptionId, amountTzs }` (at most what was paid, less earlier credits) |
| `duplicate_payment_credit` | `{ noticeId, amountTzs }` |
| `refund_request` | `{ …account, amountTzs }` (at most the credit held; recorded, never disbursed) |
| `payment_reversal` | `{ noticeId }` |
| `subscription_period_correction` | `{ subscriptionId, currentPeriodEnd }` |

What was asked is checked when it is made and again, against locked rows, when it is approved.

## 10. Changes to the existing payment path (rule 6)

**One place decides.** `src/shared/payment-product.mjs` exports `isPartnerBillingPayment`, `isMemberPayment`, `memberPaymentsOnly` and `whereMemberPayment`. Every reader that lists, counts, sums or acts on payments by member, or over all payments, uses them; no other file reads `partnerNoticeId`. `specs/payment-reader-isolation.specs.mjs` lists every file that touches `PaymentRequest` with how it treats non-member products, and fails when a new reader appears unclassified.

| File | Change |
|---|---|
| `src/shared/payment-product.mjs` | New product type `PARTNER_BILLING`, identified before every member product; the four helpers above |
| `src/services/admin-payment-service.mjs` | Two new dependencies (`beforePartnerPayment`, `writePartnerDecision`), each reached only by a request with `partnerNoticeId`; `decide` takes `channel`; the generic decide, update, verify, change-request and confirm paths answer `use_partner_billing` for such a request; nothing is applied to a member subscription for it; the Payments list shows member products, and partner billing only when `productType=PARTNER_BILLING` is asked for |
| `src/infra/knex-store.mjs` | `partnerNoticeId` added to the known `PaymentRequest` columns |
| `src/services/finance-service.mjs` | Partner billing requests are left out of member income |
| `src/services/subscription-service.mjs`, `src/services/admin-member-service.mjs` | Pending payments, trainer passes, the member payment history and the admin's view of a member's payments leave out partner billing requests |
| `src/services/refund-service.mjs`, `src/services/held-payments-service.mjs` | A member refund, an admin-raised refund and a held-payment refund refuse a partner billing request (`payment_not_found` to the member; `use_partner_billing` to staff). One guard line each; no other refund behaviour changes |
| `src/services/account-recovery-service.mjs` | "Recent payments" shown during account recovery leave them out |
| `src/bootstrap/services.mjs` | Wiring |

Deliberately unchanged readers: the reference stores (`payment-reference-store.mjs`, `manual-payment.mjs`) see every product, so one transaction reference confirms one payment whatever it pays for; account erasure clears the payer's phone on every request of the account.

Not changed: AzamPay (`mobile-money-service.mjs`, `functions/mobile-money.mjs`), `payerGuard`, refund decisions and payouts, settlement and payout code, check-in, `src/auth/*`, every existing endpoint's signature. AzamPay does not offer `PARTNER_BILLING` (it is not among the payable products of any role).

## 11. Roll-back

1. Unset `PARTNER_BILLING_JOBS`, then the other billing switches, then `PARTNER_BILLING`: nothing runs and every route is 404. Records stay.
2. Revert application code if needed. The tables are additive and unread.
3. Never run this migration's `down` where real financial records exist: it drops them. In this phase only test records can exist.
