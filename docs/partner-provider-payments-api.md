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

Turning a switch off stops new work only. Callbacks for attempts that already exist are still recorded and settled.

## Partner routes

These routes use the partner's own sign-in. The billing account always comes from the signed-in owner, never from the request.

| Method and path | Body / query | Answers |
|---|---|---|
| `POST /partner/billing/invoices/:id/checkout` | Header `Idempotency-Key` (8–100 of `A-Z a-z 0-9 _ - : .`; or body `idempotencyKey`); body `{ phone, operator? }` | **201** `{ attempt }`.<br>**200** `{ replayed: true, attempt }` for the same key and the same request.<br>**409**: `idempotency_key_conflict`, `attempt_in_progress`, `manual_payment_pending`, `provider_payment_under_review` (an open held case for the invoice), `invoice_not_payable`, `currency_not_supported`, `account_not_active`, `nothing_to_pay`, `amount_above_provider_limit` (over TZS 5,000,000), `provider_environment_not_sandbox`, `provider_initiation_disabled`.<br>**400**: `invalid_field`.<br>**403** `acl_forbidden`: not the billed partner themself (staff, employees, admins).<br>**404**: not their invoice.<br>**503**: `provider_not_configured`. |
| `GET /partner/billing/invoices/:id/payment-attempts` | | `{ attempts }` for their own invoice |
| `GET /partner/billing/payment-attempts/:id` | | `{ attempt }`; **404** for anyone else's |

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
- A success is verified only if all of these hold:
  - it is signed;
  - it carries our client, our reference and the same environment;
  - it reports success;
  - its amount equals the amount we asked for.
- Any other success is held as a **case**: amount mismatch, second success, transaction already used, success after failure, or a closed attempt.
  - A late success for an expired or cancelled attempt is held (`success_for_closed_attempt`) when a newer attempt for the same invoice is live. It never re-enters a live status.
  - A **signed** success whose amount is not whole shillings, or whose transaction ID cannot be a single-use reference, is held as `unreadable_success`. It is never dropped with a 400. Only a missing or unknown status is refused with 400.
- If handling fails unexpectedly, nothing is committed and the route answers **500**, so AzamPay sends the callback again. Only a short error code is logged.

AzamPay sends no currency (TZS is ours). It does not sign the amount, and it offers no status query and no statement API (see the capability matrix in the parent docs).

## Revenue Centre routes (`/admin/partner-billing/provider`)

| Method and path | Scope | What |
|---|---|---|
| `GET attempts` | read | Query: `status`, `billingAccountId`, `invoiceId`, `from`, `to`, `limit` (≤200), `offset`. |
| `GET attempts/:id` | read | The attempt with its verification record, events (allowlisted fields) and cases. |
| `GET cases` | read | `status=open` (default), `resolved` or `all`. |
| `GET events/unmatched` | read | Callbacks that changed nothing. |
| `GET summary` | read | Figures kept apart: `initiated` (not revenue), `pending`, `verified`, `allocatedToInvoices`, `credited` (non-cash, not revenue), `paidNotApplied`, `held`, `failed`, `expired`. |
| `GET health` | read | Switches, provider environment (never a credential), last reconciliation run and last success, stale counts, `collectionStatusQuery: false`, `statementApi: false`. |
| `POST cases/:id/resolve` | `partner_billing_reconcile` | Body `{ resolution: allocate \| no_funds, amountTzs (allocate), providerTransactionId (allocate, only when the case has none: from the AzamPay portal, single-use), evidenceRef (≥5), reason (≥5) }`. Opens a `provider_payment_resolve` request. 409 `amount_above_reported` when the amount is more than AzamPay reported. The request kind is refused (`feature_disabled`) on every route while `PARTNER_BILLING_PROVIDER_ADMIN` is off. |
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
| `PartnerPaymentAttempt` | One row per checkout. | A DB guard allows forward transitions only; the fixed fields cannot change; the transaction and the notice are set once. One live attempt per invoice; the idempotency key is unique per account. |
| `PartnerProviderEvent` | Allowlisted callback fields only. | Append-only. A dedupe key prevents duplicates. Never stores the phone number, signature or raw payload. |
| `PartnerProviderCase` | Held payments. | At most one open case per attempt and transaction. A DB guard keeps what was reported fixed, allows closing only by a `provider_payment_resolve` request decided by someone other than the proposer, never changes a resolved case, and refuses deletes outside CI. Foreign keys to the account and invoice. |

The migration also adds the request kind `provider_payment_resolve`. The `down` step refuses while any row or request exists.

**P4 changes:**
- The allocation body of `writePaymentDecision` was extracted unchanged into `allocateNotice(trx, notice, actor, at)`, and the provider flow reuses it.
- `POST /partner/billing/invoices/:id/payment-notices` (a partner's own "I have paid") now answers **409 `provider_payment_pending`** while an AzamPay attempt for that invoice is waiting, verifying or held. Staff can still record money that really arrived.

**Privacy:** the checkout idempotency hash covers the invoice, the network and the **last three digits** only. The full phone number is never stored or hashed (a hash of the whole number could be reversed by trying every number with that ending).

## Not covered

- **Real AzamPay sandbox call.** No sandbox credentials are configured locally, so it was not run. The specs use a local fake AzamPay and a test RSA key.
- **Live payments.** Refused by design.
- **Bank and hosted-page channels.** Deferred.
- **Partner-facing checkout UI.** Comes in P6.
