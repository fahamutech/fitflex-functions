# Partner provider payments API (P5c, AzamPay SANDBOX)

Partner monetisation P5c. Gym owners, trainers and vendors pay their own **existing** partner invoice through AzamPay
mobile-money push in the **sandbox**. A verified payment is set against the invoice by the existing P4 allocation engine.
No new commercial model is added. **Every switch is off by default.** Every row is a TEST row: the database refuses
anything else.

Owner decisions (P5c replacement instructions, 2026-12-23):

| | Rule |
|---|---|
| P5C-1 | Only a signed, verified provider transaction is settled automatically. Manual payments keep the P4 maker-checker. Reconciliation runs daily. |
| P5C-2 | The whole balance is charged. The server sets the amount and never accepts one from the client. Underpayment or a mismatch is held; nothing is activated early. |
| P5C-3 | Only the billing-account owner may pay. Staff, employees, payout owners and admins may not. Delegated payment is deferred. |
| P5C-4 | Overpayment becomes non-cash account credit, exactly once. No automatic refund. Nothing is applied to unrelated invoices. |
| P5C-5 | Sandbox only. A live AzamPay configuration is refused (`provider_environment_not_sandbox`). |

## Switches

Each switch also needs `PARTNER_BILLING` and `PARTNER_BILLING_PROVIDER`.

| Variable | What it allows |
|---|---|
| `PARTNER_BILLING_PROVIDER_INITIATION` | Sending a checkout to AzamPay at all. This is the kill switch for provider calls. |
| `PARTNER_BILLING_PROVIDER_CHECKOUT` | The partner checkout and attempt routes. |
| `PARTNER_BILLING_PROVIDER_ADMIN` | The Revenue Centre provider views and actions. |
| `PARTNER_BILLING_PROVIDER_RECONCILE` | The scheduled reconciliation job (every 15 minutes, idempotent, one instance at a time). |
| `PARTNER_BILLING_PROVIDER_AMOUNT_ATTESTED` | **P5c.1.** Automatic allocation of a signed success. **Off by default.** While off, every signed success is held as an `amount_not_attested` case for two people with AzamPay portal evidence. Turn on only after AzamPay confirms in writing that a signed success is for exactly the requested amount and currency (or starts signing the amount). |

**Secret and limits (P5c.1):**

| Variable | Meaning |
|---|---|
| `PARTNER_PAYMENT_FINGERPRINT_KEYS` | **Secret.** `<version>:<secret>[,<older version>:<older secret>]`; version 1–16 of `a-z 0-9`, secret at least 32 characters; the first entry is current. Without it, checkout answers **503 `payment_fingerprint_key_missing`**. Set only in the backend secret store; never in source, logs or reports. |
| `PARTNER_CHECKOUT_LIMIT_ACCOUNT_PER_HOUR` | Default 5. |
| `PARTNER_CHECKOUT_LIMIT_INVOICE_PER_HOUR` | Default 3. |
| `PARTNER_CHECKOUT_LIMIT_DESTINATION_PER_HOUR` | Default 5 (per keyed destination, across accounts). |
| `PARTNER_CHECKOUT_LIMIT_ACCOUNT_PER_DAY` | Default 20. |
| `PARTNER_CHECKOUT_LIMIT_FAILURE_COOLDOWN_SECONDS` | Default 60, after a **definitive** failure of the invoice's last attempt (initiation refused or signed failure). Two people confirming "no funds" starts no cooldown. |

Limits accept positive integers only; anything else keeps the default. AzamPay documents no rate limit for MNO checkout (developer docs read 2026-12-23), so these are FitFlex's own. They count attempt rows in the database under transaction-scoped advisory locks (account, then destination), so they hold across instances and under concurrency. An idempotent replay returns before counting. Reads are never limited.

**Fingerprint key rotation:** add the new key first (`v2:new,v1:old`) and keep the old key at least 24 hours, then remove it. Old replays stay verifiable while the old key is listed. After removal, a replay of an old key version is refused with **409 `idempotency_fingerprint_unverifiable`**, never accepted. Destination windows restart under the new key (at most one hour of looser destination limits).

Turning a switch off stops new work only. Callbacks for attempts that already exist are still recorded and settled.

## Partner routes

These routes use the partner's own sign-in. The billing account always comes from the signed-in owner, never from the request.

| Method and path | Body / query | Answers |
|---|---|---|
| `POST /partner/billing/invoices/:id/checkout` | Header `Idempotency-Key` (8–100 of `A-Z a-z 0-9 _ - : .`; or body `idempotencyKey`); body `{ phone, operator? }` | **201** `{ attempt }`.<br>**200** `{ replayed: true, attempt }` for the same key and the same request.<br>**409**: `idempotency_key_conflict`, `idempotency_fingerprint_unverifiable`, `attempt_in_progress`, `previous_payment_unresolved` (an earlier attempt's outcome is unknown; `{ attemptId }`), `manual_payment_pending`, `provider_payment_under_review` (an open held case for the invoice), `invoice_not_payable`, `currency_not_supported`, `account_not_active`, `nothing_to_pay`, `amount_above_provider_limit` (over TZS 5,000,000), `provider_environment_not_sandbox`, `provider_initiation_disabled`.<br>**400**: `invalid_field`.<br>**403** `acl_forbidden`: not the billed partner themself (staff, employees, admins).<br>**404**: not their invoice.<br>**429**: `checkout_rate_limited` `{ limit: invoice_per_hour \| account_per_hour \| destination_per_hour \| account_per_day, max, retryAfterSeconds }`, `checkout_cooldown` `{ limit: failure_cooldown, retryAfterSeconds }`; header `Retry-After`.<br>**503**: `provider_not_configured`, `payment_fingerprint_key_missing`. |
| `GET /partner/billing/invoices/:id/payment-attempts` | | `{ attempts }` for their own invoice |
| `GET /partner/billing/payment-attempts/:id` | | `{ attempt }`; **404** for anyone else's |
| `GET /partner/billing/payment-methods` | | **P5c.1.** `{ methods: [{ method: 'mobile_money_push', provider, environment, available, operators, wholeBalanceOnly, maxAmountTzs, unavailableReason }, { method: 'manual_notice', available, verifiedBy: 'two_people' }] }` |
| `GET /partner/billing/payments` | `limit` (≤200), `offset` | **P5c.1.** `{ outstandingTzs, outstanding: [{ invoiceId, invoiceNumber, balanceTzs, dueAt }], accountCreditTzs, paidNotApplied: [{ invoiceId, paidTzs, since }], attempts }`. Account credit is non-cash and applied only by a person on request (P5C-4). |
| `GET /partner/billing/payment-attempts/:id/receipt` | | **P5c.1.** `{ fiscalReceipt: false, receipt: { attemptId, reference, invoiceId, invoiceNumber, currency, operator, phoneLast3, paidTzs, appliedToInvoiceTzs, accountCreditTzs, benefits: applied \| not_yet_applied \| reversed, verifiedAt, allocatedAt, reversed } }` once allocated; **409 `receipt_not_available`** `{ stage }` before; **404** for anyone else's. TEST; not a fiscal receipt. |

Partner-visible reconciliation status on every attempt (P5c.1): `reconciliation` = `none`, `under_review` (money held for two people) or `outcome_unknown` (no definitive answer yet: do not pay again).

The partner invoice list, detail, PDF and manual "I have paid" stay on the P4 routes (`/partner/billing/invoices*`, `/partner/billing/payment-notices/:id/withdraw`).

What a partner sees of an attempt:
- `id`, `reference`, `invoiceId`, `invoiceNumber`, `amountTzs`, `currency`, `operator`, `phoneLast3`
- `status` and `stage`
- `failureReason`, `createdAt`, `expiresAt`, `verifiedAt`, `allocatedAt`

The partner never sees provider internals: no transaction id, verification record, signature or event.

**Stages** (for P6 UX):

| Stage | Statuses |
|---|---|
| `accepted` | created, initiating |
| `pending` | pending_provider |
| `success_reported` | verification_pending |
| `verified` | verified |
| `fulfilled` | allocated |
| `paid_not_applied` | paid_unapplied |
| `failed` | failed |
| `cancelled` | cancelled |
| `expired` | expired |
| `under_review` | reconciliation_required |
| `reversed` | reversed |

## AzamPay callback

`POST /webhooks/azampay` (existing route).
- After the existing signature and client check, a reference that starts with `pbk` is handled by partner billing only. It never reaches the member flow.
- An unsigned callback is recorded and never acted on.
- A callback that is unknown, malformed or for the wrong environment is recorded with no effect.
- A success is verified automatically only if all of these hold:
  - it is signed;
  - it carries our client, our reference and the same environment;
  - it reports success;
  - its amount equals the amount we asked for;
  - **and** `PARTNER_BILLING_PROVIDER_AMOUNT_ATTESTED` is on (P5c.1). Off (the default): the success is held as `amount_not_attested`.
- **Unknown outcomes (P5c.1):** an attempt still `initiating` or `pending_provider` at its deadline (process stopped, push outcome unknown, no callback) becomes `expired` **and** gets an open `outcome_unknown` case. That case blocks new checkout (`previous_payment_unresolved`) and the partner's own manual notice (`provider_payment_pending`). It ends only by:
  - a **signed** success, which the system records (`superseded`) and then verifies or holds as usual;
  - a **signed** failure (the attempt becomes `failed`; the case is `superseded`);
  - two people with evidence: `allocate` (transaction ID from the AzamPay portal; never more than the amount asked) or `no_funds` (the attempt becomes `failed`; no cooldown).
- Any other success is held as a **case**: amount mismatch, second success, transaction already used, success after failure, or a closed attempt.
  - A late success for an expired or cancelled attempt is held (`success_for_closed_attempt`) when a newer attempt for the same invoice is live. It never re-enters a live status.
  - A **signed** success whose amount is not whole shillings, or whose transaction ID cannot be a single-use reference, is held as `unreadable_success`. It is never dropped with a 400. Only a missing or unknown status is refused with 400.
- If handling fails unexpectedly, nothing is committed and the route answers **500**, so AzamPay sends the callback again. Only a short error code is logged.

AzamPay sends no currency (TZS is ours). It does not sign the amount, and it offers no documented checkout status query and no statement API (see the provider contract in the parent docs, `p5c1-azampay-contract-2026-12-23.md`).

## Revenue Centre routes (`/admin/partner-billing/provider`)

| Method and path | Scope | What |
|---|---|---|
| `GET attempts` | read | Query: `status`, `billingAccountId`, `invoiceId`, `from`, `to`, `limit` (≤200), `offset`. |
| `GET attempts/:id` | read | The attempt with its verification record, events (allowlisted fields) and cases. |
| `GET cases` | read | `status=open` (default), `resolved` or `all`. |
| `GET events/unmatched` | read | Callbacks that changed nothing. |
| `GET summary` | read | Figures kept apart: `initiated` (not revenue), `pending`, `verified`, `allocatedToInvoices`, `credited` (non-cash, not revenue), `paidNotApplied`, `held`, `failed`, `expired`. |
| `GET health` | read | Switches, provider environment (never a credential), last reconciliation run and last success, stale counts, `collectionStatusQuery: false`, `statementApi: false`. |
| `POST cases/:id/resolve` | `partner_billing_reconcile` | Body `{ resolution: allocate \| no_funds, amountTzs (allocate), providerTransactionId (allocate, only when the case has none: from the AzamPay portal, single-use), evidenceRef (≥5), reason (≥5) }`. Opens a `provider_payment_resolve` request. 409 `amount_above_reported` when the amount is more than AzamPay reported. At decision time, 409 `case_not_open` or `case_changed` if a signed callback changed the case after the proposal (P5c.1). The request kind is refused (`feature_disabled`) on every route while `PARTNER_BILLING_PROVIDER_ADMIN` is off. |
| `POST reconcile` | `partner_billing_reconcile` | Runs the reconciliation once now. |

**read** means any of: `partner_finance_view`, `partner_billing`, `partner_billing_verify`, `partner_billing_approve`, `partner_finance_adjust`, `partner_finance_approve`, `partner_billing_reconcile`.

**Resolving a held case takes two people.**
1. A person with `partner_billing_reconcile` proposes the resolution.
2. A **different** person with `partner_finance_approve` decides it at `POST /admin/partner-billing/requests/:id/decide`.

`allocate` writes a `mobile_money` notice:
- submitted by the payer, verified by the proposer, decided by the approver;
- reference: the provider transaction, which is single-use;
- allocated through P4: the invoice first, any excess to non-cash credit.

`no_funds` closes the attempt as failed. Nothing moves until the decision.

The generic P4 payment, refund and held-payment routes keep refusing partner requests. A reversal uses the existing two-person `payment_reversal` request.

## Data

New tables, from migration `20270430091500-partner-provider-payments`:

| Table | Holds | Protection |
|---|---|---|
| `PartnerPaymentAttempt` | One row per checkout. P5c.1: `fingerprintKeyVersion`, `destinationKey` (keyed HMAC of the number). | A DB guard allows forward transitions only (P5c.1 adds `expired → failed` for a signed failure or two-person "no funds"); the fixed fields (including the fingerprint, its key version and the destination key) cannot change; the transaction and the notice are set once. A CHECK accepts only `<version>.<64 hex>` fingerprints. One live attempt per invoice; the idempotency key is unique per account. |
| `PartnerProviderEvent` | Allowlisted callback fields only. | Append-only. A dedupe key prevents duplicates. Never stores the phone number, signature or raw payload. |
| `PartnerProviderCase` | Held payments and unknown outcomes (P5c.1 kinds `amount_not_attested`, `outcome_unknown`). | At most one open case per attempt and transaction. A DB guard keeps what was reported fixed, allows closing only by a `provider_payment_resolve` request decided by someone other than the proposer, never changes a resolved case, and refuses deletes outside CI. The one exception: an `outcome_unknown` case is closed as `superseded` by `system:azampay-verifier`, and only when a signed callback for its attempt has been recorded. Foreign keys to the account and invoice. |

The migration also adds the request kind `provider_payment_resolve`. The `down` step refuses while any row or request exists.

**P4 changes:**
- The allocation body of `writePaymentDecision` was extracted unchanged into `allocateNotice(trx, notice, actor, at)`, and the provider flow reuses it.
- `POST /partner/billing/invoices/:id/payment-notices` (a partner's own "I have paid") now answers **409 `provider_payment_pending`** while an AzamPay attempt for that invoice is waiting, verifying or held. Staff can still record money that really arrived.

**Privacy (P5c.1 §7):** the checkout fingerprint is a keyed HMAC-SHA256 over `{ purpose, billingAccountId, invoiceId, network, destination }`, where `destination` is itself a keyed HMAC of the number. Two numbers that share their last digits are different requests. Without the secret neither value can be reversed by trying numbers. The full number is never stored; only `phoneLast3` is shown.

**Figures (P5c.1 §8):** `GET …/summary` counts each provider transaction once, through its own payment notice (PaymentRequest provider `azampay`): `verifiedTzs` (automated + two-person), `allocatedToInvoicesTzs`, `creditedTzs` (non-cash; not revenue), `reversedTzs`, `booksBalanced` (verified = allocated + credited + reversed), `paidNotAppliedTzs` (part of allocated), `heldTzs` (signed, waiting in a case), `outcomeUnknownTzs`, `unverifiedReportedTzs` (unsigned; ignored), `consumedCreditAfterReversalTzs`, `outstandingInvoiceTzs`, `initiatedTzs` (not revenue), `verifiedNotAllocatedTzs` (verified, allocation pending or retrying), `referenceConflictTzs` (a transaction already counted for another attempt; kept out of held). The reconciliation job's book check now requires `booksBalanced`.

## Not covered

- **Real AzamPay sandbox call.** No sandbox credentials are configured locally, so it was not run. The specs use a local fake AzamPay and a test RSA key. The configuration checklist is in the parent docs (`p5c1-sandbox-and-operations-2026-12-23.md`).
- **Live payments.** Refused by design.
- **Bank and hosted-page channels.** Deferred.
- **Partner-facing checkout UI.** Comes in P6.

## P6 additions (P5c.1 follow-ups, 23 Dec 2026)

- **F-1 lock order.** Every path that changes an attempt or opens/closes a case (callback failure, verification, unreadable success, allocation, allocation-to-case, expiry, two-person resolution) locks the attempt's invoice first, as checkout does. Order: invoice → case → attempt. A checkout and a late case for the same invoice serialise: either the case exists and checkout answers `409 provider_payment_under_review` / `previous_payment_unresolved`, or the new attempt exists and the late money is held.
- **F-2 emergency pause.** `PARTNER_BILLING_PROVIDER_ALLOCATION_PAUSED` (off = not paused; independent of the other switches). While on, callbacks are still checked and recorded, but neither the callback nor the job allocates; a pause is not a failed try. `GET …/provider/health` shows `switches.allocationPaused`. Turning it off lets the next run allocate the backlog once. Two-person resolutions are unaffected.
- **F-3 key rotation.** The destination limit counts attempts under every configured `PARTNER_PAYMENT_FINGERPRINT_KEYS` version, so adding a new current key does not reset a number's window (removing an old version does drop its attempts from the window).
- **F-4 verified, not allocated.** Each reconciliation run reports `verifiedNotAllocated { count, tzs, stale, paused }`; a stale one raises the daily alert. It is never counted inside verified/allocated totals.
- **F-5.** The default held path is covered for every product category (subscription, upgrade, recurring add-on, one-time pack, usage pack, usage charges, service, debit adjustment, consolidated invoice).
