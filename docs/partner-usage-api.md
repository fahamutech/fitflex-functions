# Partner usage (P4c Usage-Based Monetisation): API and design

Owner instructions P4c 1 to 4 (2026-12-12). Owner decisions P4C-D1..D3 (2026-12-12). P5a instructions 1 to 4 and owner
decisions P5A-D1..D4 (2026-12-15): see "P5a" below. P5b instructions 1 to 4 and owner decisions P5B-D1..D4 (2026-12-15):
see "P5b" at the end. **TEST ONLY. Switched off. Production observation is not authorised.**

Nothing here charges a real partner, issues a real invoice, tops anything up, collects or refunds money, or restricts
any operation. Usage becomes ordinary P4 `PartnerCharge` rows (source `usage`) on the consolidated TEST draft invoice,
paid through the existing verified-and-approved payment notices. There is no second payment engine.

## Switches (all off)

| Switch | Needs | Does |
|---|---|---|
| `PARTNER_USAGE` | `PARTNER_BILLING` | every `/admin/partner-usage/*` and `/partner/usage*` route; without it they answer 404 `feature_disabled` |
| `PARTNER_USAGE_ADAPTERS` | `PARTNER_USAGE` | the real adapters read gym messages, campaigns, applied vendor import rows and delivered services |
| `PARTNER_USAGE_SYNTHETIC` | `PARTNER_USAGE` | test events for meters with no reliable source (never billable) |
| `PARTNER_BILLING_JOBS` | `PARTNER_BILLING` | the hourly `partner-usage` job (adapters, expiries, periods to review, reconciliation) |
| `PARTNER_ADDONS_SELF_SERVICE` | | partner overage requests; off (P4C-D2: an administrator records the partner's written authorisation) |
| `PARTNER_USAGE_COSTS` | `PARTNER_USAGE` | P5a: every `/admin/partner-costs/*` route (cost registry, provider reconciliation, margin, simulator); 404 `feature_disabled` without it |
| `PARTNER_USAGE_RETENTION` | `PARTNER_USAGE` | P5b: `/admin/partner-retention*` (categories, policies, legal holds, read-only preview, manifests). Nothing is ever deleted |
| `PARTNER_BILLING_LOOKUP` | `PARTNER_BILLING` | P5b: `/admin/partner-billing-lookup*` for the `partner_billing_lookup` scope only |
| `PARTNER_USAGE_OBSERVATION` | `PARTNER_USAGE` | P5b: every `/admin/partner-intelligence/*` route (Commercial Intelligence and observation runs) |
| `PARTNER_OBSERVATION_ENVIRONMENT` / `_ENVIRONMENTS` | | P5b: this server's environment name and the allowlist where runs may collect. Unset = nowhere; `production` is always refused |

## Owner decisions applied

- **P4C-D1**: a meter the operational default (Free) plan does not mention is **unlimited** on that plan. Every other plan
  has zero of a meter unless its version, an add-on, an arrangement, a cohort or the account is given an allowance.
- **P4C-D2**: overage is authorised by an administrator who records the partner's written authorisation (reference,
  amount cap, expiry), approved by a second person (request kind `usage_overage_authorize`).
- **P4C-D3**: an SMS or WhatsApp message counts as consumed when the provider **accepts** it. Undelivered messages are
  still reported (`undelivered_message` exceptions) so the choice can be revisited.

## Never metered

Authentication, security, KYC, check-in, existing order fulfilment, settlement, refunds, payments and access to a
partner's own existing data (`ESSENTIAL_SOURCES`). Creating a meter on one of those sources answers 409
`essential_operation`. P3 shadow observations are never read.

## Data model (ERD)

```
PartnerUsageMeter 1──* PartnerUsageMeterVersion        (draft → approved → retired; approved is immutable)
PartnerUsageMeter 1──* PartnerUsageRateVersion         (per_unit; immutable; effectiveTo set once)
PartnerUsageMeter 1──* PartnerUsageAllowance           (source: plan_version | addon_version | arrangement | cohort | account)
PartnerBillingAccount 1──* PartnerUsagePeriod          (EAT calendar month: open → review → closed)
PartnerBillingAccount 1──* PartnerUsageEvent           (the ledger; append-only; idempotencyKey unique)
PartnerUsageEvent 1──* PartnerUsageAllocation          (append-only: unlimited | allowance | pack | overage | exception)
PartnerUsageAllocation 1──0..1 PartnerUsageRating      (overage only; rated | held | invoiced | void)
PartnerUsageRating *──1 PartnerCharge (sourceType usage) *──1 PartnerInvoice      (the P4 engine)
PartnerAddOnInstance (kind consumption_pack) 1──1 PartnerUsagePack 1──* PartnerUsagePackEvent (append-only)
PartnerUsagePack 1──* PartnerUsageReservation          (held → confirmed | released | expired)
PartnerBillingAccount 1──* PartnerUsageOverageAuthorization, PartnerUsageBudget
PartnerUsageEvent 1──* PartnerUsageDispute             (one open per event; decided by request usage_correction)
PartnerUsageException                                  (reconciliation and allocation queue; dedupeKey unique)
PartnerUsageSourceCursor                               (one row per adapter)
```

Equivalents of the instruction's list: MeterVersion, Event, Allowance, Allocation, PackBalance (`PartnerUsagePack`),
PackEvent, RateVersion, Rating, Period, Reconciliation (`PartnerUsageException` + the run), Dispute, Correction (a
correction is a negative `PartnerUsageEvent` with `correctsEventId`, not a table), Budget, EventOutbox (the source rows
themselves, read idempotently with cursors; see below). Every table has `isTest = true` enforced by a CHECK.

## The ledger

One row per source event. `idempotencyKey = meterKey:sourceSystem:sourceEventId[:suffix]`. Retries, repeated callbacks,
restarts and concurrent writers produce one row (unique index + `ON CONFLICT DO NOTHING`). Fields: billing account,
partner type, context (gym, batch), meter, meter version, source system and id, quantity (decimal, meter precision 0–3),
unit, occurred / confirmed / recorded times, status, non-billable reason code, correlation id, authorisation reference,
corrected event, provider cost (TZS, recorded separately and never passed on), period, late flag and the month it
belongs to, recorded by.

It never holds message bodies, titles, phone numbers, emails, medical or training details, credentials or raw provider
payloads: only ids, codes and quantities (spec "the ledger holds no message contents"). Reason codes must match
`^[a-z][a-z0-9_]{0,59}$`.

States: `attempted → pending_confirmation → verified | non_billable` (forward only, confirmed once; DB trigger). The
ledger view adds the derived stages `eligible`, `rated`, `disputed`, `corrected`, `invoiced`. A failed, refused,
duplicate, unauthorised (`feature_not_held`) or platform-error operation is `non_billable` and is never funded or
charged. A contradictory late callback is not applied: it opens a `conflicting_confirmation` exception.

**Internal operations** call `recordInTransaction(trx, …)` inside their own transaction (atomic with the operation).
**External providers**: an event is pending until a verified confirmation arrives (`POST /events/confirm`), and
reconciliation compares the ledger with the source. A network request and a database transaction are never assumed to
be atomic: the adapters read the source rows **after** they are written (the source table is the outbox), with a
10-minute overlap on the cursor, so a crash between the provider call and the ledger write is recovered on the next run.

## Allocation (one verified event)

Serialised per account and meter (`pg_advisory_xact_lock`), so concurrent writers, including several application
instances, never overdraw a balance.

1. **Unlimited**: the operational default plan for a meter it does not mention (P4C-D1), or any unlimited allowance.
2. **Allowances** by priority, then effective date, then id. Recurring (`usage_period`) or one-time. Add-on allowances
   are multiplied by the quantity held. Protected commitments are honoured because allowances are only ever added.
3. **Packs**: earliest expiry first, then earliest activation, then id. Expired packs never fund. Reserved units are
   not available to others.
4. **Overage**: only with an active, explicitly authorised, unexpired authorisation, a billable meter version and a
   rate in force, and only up to the authorisation's cap (TZS rated against it).
5. **Exception**: the rest is recorded as `unfunded_usage` (or `meter_not_billable`) with no charge.

Never computed from P3 counters.

## Packs

A consumption pack is an add-on of kind `consumption_pack` (`grants.meters = { meterKey: units }`, `mergeMethod: none`,
one-time / complimentary / promotional, `durationDays`, `carryForward: none | next_pack`). It can be published only for
meters whose version is `implemented`. A paid pack's balance is created only when its invoice is settled by a verified,
approved payment; a complimentary or promotional pack only by an approved `addon_grant`. Balances: purchased,
complimentary, consumed, reserved, corrected, expired, remaining (never negative: DB CHECK). Reserve / confirm / release
are idempotent by `reservationKey`; units reserved while a pack was valid are honoured if it expires meanwhile.
There is no automatic purchase or top-up.

## Rating

Built: fixed per-unit, allowance + overage, prepaid packs. Designed only (refused with 409 `rating_model_not_built`):
graduated, volume, minimum commitment, channel, time of day, bundled allowance, contracted rate. No production prices.

A rating references the verified event, allocation, allocated and billable quantity, meter version, rate version,
arrangement (discount), period, unit price, amount and status, with identity `usage-rating:<allocation id>`.
`amount = round_half_up(quantity × unit price)` in integer TZS (exact BigInt arithmetic on milli-units). A rate starts
now or later and is never backdated; usage keeps the rate in force when it happened. Commercial arrangements apply
through the P4 `decideCharge` (`chargeKind: usage`): exemption → waived, discount → percent, conflict → held.

Owner fixture (configuration in specs only): 200 units a month included, overage TZS 35 a unit, pack of 500 for TZS
15,000, pack of 250 for TZS 8,000, postpaid overage off, automatic top-up off.

## Periods

Calendar months in Africa/Dar_es_Salaam (`usagePeriod: calendar_month`), with a reconciliation window
(`usageReconciliationWindowDays`, default 3) in the billing policy. `open → review → closed`. A period closes after its
window, or earlier from review. Closing is idempotent and:

- releases dispute holds that were decided, holds ratings with open reconciliation exceptions (`unreconciled`) and
  open disputes (`disputed`); held usage is never invoiced automatically;
- raises one `PartnerCharge` per meter and rate version with the deterministic key
  `usage:<periodId>:<meterId>:<rateVersionId>` and joins it to the consolidated **draft** invoice (nothing is issued);
- never charges pack usage again (packs are paid when bought).

The database refuses any change to a closed period and any move backwards (`partner_usage_period_guard`); there is no
reopen route. A late event for a closed month goes to the next open period with `late = true` and keeps the month it belongs to.
Approved corrections after closure are new events (see disputes).

## Spending controls (simulated)

Budgets (monthly, per meter, maximum postpaid exposure, warning thresholds 50/80/100 by default, tax included by
default) and overage authorisations are approved requests. Warnings are recorded as billing events once per period and
threshold (and pack warnings per threshold); they are **not sent**. `GET /preview` shows funding, cost and the budget
effect of a hypothetical use and returns a simulated verdict; nothing is blocked.

## Reconciliation

`POST /reconciliation/run` (and the job) opens one exception per difference (idempotent):
`unallocated`, `quantity_mismatch`, `unrated`, `price_mismatch`, `duplicate_charge`, `duplicate`,
`missing_ledger_entry` and `missing_source` (adapters on), `undelivered_message`, `paid_unapplied`,
`unresolved_dispute` (older than 7 days); allocation adds `unfunded_usage`, `no_billing_account`,
`conflicting_confirmation`. Resolving an exception records a reason and changes no financial record.

## Disputes and corrections

A dispute (admin, or the partner on their own event) holds the event's uninvoiced ratings. It is decided by request
`usage_correction` (finance maker, a different finance approver): `reject`, or `accept` with a quantity. Accepting writes
a negative correction event pointing at the original, gives the funding back (overage first, then packs, then allowance),
re-rates or voids uninvoiced ratings (history kept as a billing event). Invoiced usage is corrected **by invoice state**
(P5A-D2): a draft invoice is refused (`invoice_not_issued`: issue or cancel it first); unpaid → credit note
`reduce_balance`; part-paid → credit note up to the unpaid balance and the rest as account credit; paid → account credit
(non-cash). Tax and discount are reversed in proportion. One `PartnerUsageCorrectionCredit` row links each correction
to its credit note. Repeated disputes on one event are netted per funding source; the total can never exceed what was
charged (`correction_exceeds_charge`, `already_fully_corrected`). Never a cash refund. The original event and its ratings
are never changed or deleted.

## Reporting (`GET /report`)

Separate figures with definitions returned alongside: attempted, verified, non-billable, late, corrected, disputed;
funded by included allowance, prepaid pack (not new revenue), authorised overage, unfunded exceptions; pack remaining,
reserved, expired; rated-uninvoiced, held, invoiced, collected; provider cost and estimated margin (only when provider
cost is known for every verified unit). `actualRevenueTzs` is always 0. Filters: partner type, subject, account, meter,
meter version, rate version, plan version, add-on version, cohort, arrangement, period, status, from, to (bad dates 400).

## Routes

Admin (`/admin/partner-usage`, read scopes: finance view/billing/verify/approve/adjust/approve and commercial):
`GET /overview`, `/meters`, `/events`, `/packs`, `/packs/:id`, `/periods`, `/exceptions`, `/disputes`, `/report`, `/preview`,
`/accounts/:id/balances`. Commercial (`partner_commercial`): `POST /meters`, `/meters/:id/versions`. Billing operations
(`partner_billing`): `POST /reservations`, `/reservations/:key/confirm`, `/reservations/:key/release`,
`/synthetic-events`, `/events/confirm`, `/periods/:id/review`, `/periods/:id/close`, `/reconciliation/run`,
`/exceptions/:id/resolve`, `/disputes`, `/disputes/:id/review`, `/jobs/run`.

Approved changes use `POST /admin/partner-billing/requests` with kinds `usage_meter_version_publish`,
`usage_meter_version_retire`, `usage_rate_set`, `usage_allowance_set`, `usage_allowance_end` (commercial maker /
approver) and `usage_overage_authorize`, `usage_budget_set`, `usage_correction` (finance maker / approver). Nobody
decides their own request.

Partner (signed-in gym owner, trainer or vendor themself; staff refused; screens are P6): `GET /partner/usage`
(summary: balances, packs, periods, alerts, budgets, authorisations, disputes), `GET /partner/usage/events`,
`GET /partner/usage/preview`, `POST /partner/usage/disputes` (404 for anyone else's event),
`POST /partner/usage/overage-authorizations` (404 `self_service_disabled` while self-service is off).

## Meter assessment (seeded, all non-billable)

| Meter | Partner | Status | Source / completion | Notes |
|---|---|---|---|---|
| comms.sms | gym | implemented | CommunicationMessage sms, provider accepted | P4C-D3; Beem delivery reports reconciled |
| comms.whatsapp | gym | implemented | CommunicationMessage whatsapp, provider accepted | Meta production connection not set up |
| comms.push_promotional | gym | implemented | marketing push / in-app sent | no provider cost |
| comms.campaign | gym | implemented | CommunicationCampaign marketing sent | one per campaign |
| promo.impressions | all | unreliable | client-reported, capped | never billable |
| promo.clicks | all | unreliable | client-reported, capped | never billable |
| reports.premium | all | synthetic | none exists | existing reports are own data, never metered |
| ai.operations | all | synthetic | none exists | |
| api.premium_calls | all | synthetic | API clients exist only for event organisers | not a partner type |
| promo.listing_days | all | synthetic | no sponsored listing duration record | |
| vendor.bulk_import_rows | vendor | implemented | VendorImportRow applied | |
| services.completed | all | implemented | add-on instance fulfilment delivered | paid as the service; metering it again would double charge |

Making one billable needs a new version (`billable: true`, implemented only) approved by a second person, a rate, and
an allowance or authorisation. Operational caps are referenced (`operationalCapKey`), never raised.

## Retention

Ledger, allocations, ratings, pack history, disputes and exceptions are kept indefinitely until counsel sets a period
(backlog BL-19). They hold ids, codes and quantities only.

## Known limits

- BL-41 (fixed in P5a): plan resolution now runs on the usage transaction's own connection. A spec runs 10 usage
  transactions at once (the pool size) and fails with pool starvation if the fix is undone.
- Warnings are recorded, not sent. No live blocking. No partner screens (P6). Adapters are off; the Meta WhatsApp
  connection is not set up; impressions and clicks are not verifiable.
- Budgets compare gross (tax-inclusive) amounts by default (`includesTax`).

## P5a (2026-12-15): consumption integrity, costs and margin

Owner instructions P5a 1 to 4 and decisions P5A-D1 (late events in a closed month: review queue, rated in their own
month's allowance and rate, closed month unchanged), P5A-D2 (corrections by invoice state, above), P5A-D3 (Release 2 =
P4c only), P5A-D4 (migration rehearsal on a schema rebuilt from main). **TEST ONLY. Switched off.** Every value marked
"default" below is a technical default, configurable, and not a business decision.

### Durable capture (outbox)

With `PARTNER_USAGE` and `PARTNER_USAGE_ADAPTERS` on, database triggers write one `PartnerUsageOutbox` row in the **same
transaction** as the source change (gym message sent or delivery status changed, campaign sent, vendor import row
applied, add-on service delivered). A rolled-back source leaves nothing. The switch is copied into the database by the
usage job (`syncCaptureSwitch`), also when off, so turning it off stops capture at once.

`drainOutbox` claims rows with `FOR UPDATE SKIP LOCKED` (competing workers never take the same row; a claim is a
5-minute lease), records the ledger entry, and marks the row done. Retries back off 1, 5, 30, 120 minutes (default);
after 5 attempts the row gives up and opens a `capture_failed` exception. A source that no longer exists opens
`missing_source`; a sender with no billing account opens `no_billing_account`. Error text is sanitised (no phone
numbers, no message text). The sweep still runs the P4c adapters as a safety net; its failures go to the outbox.

### Spending authorisation

Overage authorisations and budgets compare **gross** (tax-inclusive) amounts by default (`includesTax`, P5a M1). The cap
is account-wide unless a meter is named, converted to pre-tax once, and checked under the account lock, so concurrent
events cannot overspend it. Revoking an authorisation (approved request, `action: revoke`) stops cover from that moment;
what was already rated stays. Held ratings and pending reservations count against the cap at the current rate.

### Late events

An event whose month is still open is rated in that month. One whose month is **closed** goes to `PartnerUsageLateReview`
(`GET /admin/partner-usage/late-reviews`); request `usage_late_review` (finance maker, a different approver) either rates
it with **its own month's** allowance, pack and rate into the open period (`approve`) or records it unfunded
(`reject`, exception `late_rejected`). The closed month and its invoice never change. Held ratings in a closed period are
moved to the open period by request `usage_held_release`. Reconciliation does not report pending late reviews as
unallocated. Default reconciliation window 3 days and reservation lifetime 15 minutes (configurable).

### SMS measurement

SMS segments are counted from the message text with the GSM-7 / UCS-2 rules (`smsSegments`): 160/153 GSM-7 characters,
70/67 UCS-2. The text itself is never stored in the ledger, only the count. Delivery status is kept apart from
consumption: an accepted message is consumed (P4C-D3), an undelivered one is still reported. Publishing a **billable**
`comms.sms` or `comms.whatsapp` version is refused (`provider_quantities_unverified`) until provider quantities are
verified against statements; a campaign meter and a message meter cannot both be billable
(`campaign_and_messages_both_billable`: a campaign is not charged on top of the messages it sends).

### Notifications (BL-42)

`usage_budget_warning` and `usage_pack_warning` templates exist (English; Swahili is the English text pending native
review). Warnings are prepared through the billing notification queue once per account, period and threshold
(deduplicated), and are **suppressed** while partner notifications are off. Nothing is sent.

### Cost registry (BL-43)

```
PartnerCostProvider 1─* PartnerCostService *─0..1 PartnerUsageMeter
PartnerCostService  1─* PartnerCostRateVersion (draft → approved → retired; approved rows immutable in the database)
PartnerCostService  1─* PartnerCostEvent (estimate | actual | correction; append-only) *─0..1 PartnerUsageEvent
PartnerCostStatement 1─* PartnerCostStatementLine (source test_fixture; append-only) 1─0..1 PartnerCostEvent (actual)
PartnerCostReconciliation 1─* PartnerCostReconciliationItem (open → resolved once) ─0..1 PartnerCostEvent (correction)
```

The registry ships **empty**: no provider, no service, no tariff. A rate's basis is `fixture`, `quote`, `contract` or
`statement_derived`; a fixture can never be marked verified. Publishing (`cost_rate_publish`) and retiring
(`cost_rate_retire`) are commercial requests (maker `partner_commercial`, a different approver
`partner_commercial_approve`); publishing ends the previous version. Unit costs have four decimals.

Estimates (`POST /estimates/run`, and the usage job when costs are on) add one estimate per allocation at the approved
rate in force when the usage happened, in provider units (SMS segments for SMS), with the category of the funding:
`included`, `pack` (bought), `complimentary`, `overage`, `exception`, `non_billable`, `unallocated`, `platform`. A
correction event gives the cost back. Idempotent (`est:<allocation>`).

### Provider reconciliation

A provider statement is entered as a **TEST fixture** (`POST /statements`): service key, quantity, amount, optional
provider and source references. Any other field is refused (`raw_payload_refused`); references that look like phone
numbers are refused. `POST /statements/:id/reconcile` records each line as an **actual** cost and opens one item per
difference, idempotently: `missing_provider_cost`, `missing_source_event`, `quantity_mismatch`, `unexpected_charge`,
`duplicate_charge`, `failed_but_billed`, `accepted_undelivered`, `cost_difference` (beyond a technical tolerance),
`unverified_tariff`. Closing an item is request `cost_reconciliation_resolve` (finance maker / a different approver),
optionally with a correction amount, which adds a new correction cost event.

### Margin (`GET /admin/partner-costs/margin`)

One EAT month; filters `billingAccountId` **or** `subjectType` + `subjectId` (looked up, never created), `partnerType`.
Every figure carries its definition:

| Figure | Definition |
|---|---|
| subscriptionInvoicedNet / addOnInvoicedNet / packSalesInvoicedNet / usageInvoicedNet | net of issued invoice lines in the month by source; usage net of usage credit notes |
| overageRatedNet | overage rated in the month, after discount (not yet invoiced) |
| collectionsVerified | payments verified and allocated to invoices in the month |
| revenueRecognised | **not computed** (accounting policy not decided) |
| estimatedProviderCost / actualProviderCost | estimates / reconciled actuals; an estimate is never an expense |
| includedAllowanceCost, complimentaryCost, nonBillableCost | best cost (actual where reconciled, else estimate) by funding |
| grossContribution | invoiced net revenue − best provider cost |
| contributionMarginPercent | gross contribution ÷ invoiced net revenue × 100; empty with no revenue |

Pack consumption is not revenue (the pack sale is). Costs in other currencies are counted, not converted.

### Simulator (`POST /admin/partner-costs/simulate`)

Read-only. Every figure comes from the caller (no price is filled in). Returns revenue, cost, contribution and margin per
partner and for N partners, and warnings `overage_below_delivery_cost`, `pack_below_delivery_cost`,
`allowance_uneconomic`, `margin_below_threshold` (default threshold 0 %), `cost_without_revenue`. A loss-making setting
reports `commercialException.required: true, approved: false`. Writes nothing; obliges nobody.

### Cost routes and permissions

| Route | Read scopes* | `partner_commercial` | `partner_billing` |
|---|---|---|---|
| `GET /admin/partner-costs/overview, providers, services, rates, ledger, statements, reconciliation/items, margin, requests, audit` | yes | yes | yes |
| `POST /simulate` | yes | yes | yes |
| `POST /providers`, `/services`, `/rates` (draft) | | yes | |
| `POST /estimates/run`, `/statements`, `/statements/:id/reconcile` | | | yes |

\* `partner_finance_view`, `partner_billing_verify`, `partner_billing_approve`, `partner_finance_adjust`,
`partner_finance_approve`, `partner_commercial_approve`. Requests are decided at `POST /admin/partner-billing/requests/:id/decide`.
Usage additions: `GET /admin/partner-usage/late-reviews`, `GET /admin/partner-usage/capture` (capture switch, outbox backlog per source with oldest and attempts,
outcomes including gave-up, adapter cursors). No partner-facing route was added.

## P5b (2026-12-15): remediation, observation and commercial intelligence

Owner instructions P5b 1 to 4 and decisions P5B-D1 (replace on the draft), P5B-D2 (archival manifest only), P5B-D3 (a new
pseudonymisation key per run, coarse bands only), P5B-D4 (the finance lookup also shows the billing email). Reconciliation:
`docs/plans/partner-monetisation/p5b-reconciliation-2026-12-15.md` in the parent repository. Migrations
`20270306120000-partner-usage-p5b.cjs` and `20270306120100-partner-observation-p5b.cjs` (additive; each `down` refuses while
its records exist).

### Disputes on a draft invoice (P5B-D1)

- Raising a dispute on usage whose charge is on a **draft** (or any not-yet-issued) invoice opens a `PartnerUsageDraftHold`.
  While a draft has a charge with an open hold it cannot be issued: the service answers 409 `invoice_has_disputed_usage`
  (with `disputeIds`) and the database refuses the status change too (`partner_invoice_dispute_guard`).
- Accepted (`usage_correction`, two people): the charge is **cancelled** (`statusReason` `usage_corrected`) and leaves the
  draft; a replacement charge for the remaining quantity, at the same unit price, discount and tax policy, joins the same
  draft; line and invoice totals are recalculated from all lines. `PartnerUsageDraftCorrection` records the quantities,
  charge totals and invoice totals before and after (append-only; one per dispute; the original charge appears at most once).
  Correcting everything leaves no replacement. A later dispute follows the replacement chain.
- Rejected: the hold is resolved (`rejected`) and the draft can be issued.
- The original event, its ratings (which keep pointing at the original charge) and the cancelled charge are kept.
- Issued invoices are never edited: issued, unpaid, part-paid and paid invoices are corrected by credit note (P5A-D2).

### Capture kill switch, switch lag and the capture boundary

- The database capture triggers read `PartnerUsageCaptureSwitch` (`enabled AND NOT killed`). `enabled` is copied from the
  server switches (`PARTNER_USAGE` and `PARTNER_USAGE_ADAPTERS`) by the usage job, so **it can lag the server switches by
  up to one job run (hourly) or until the next job start**. Turning the server switch off is therefore not an immediate
  capture boundary.
- `POST /admin/partner-usage/capture/kill` `{ reason }` (one person, `partner_billing`) sets `killed` at once. A transaction
  that starts after the kill commits captures nothing; the sync never clears it; the outbox drain and the sweep stop.
- Every change is written to `PartnerUsageCaptureSwitchLog` with its transaction time (`clock_timestamp()`), actor and
  transaction id (append-only). **The documented capture boundary is that log row's time.**
- Resuming needs two people (request kind `usage_capture_resume`). After a resume the sweep never reads back into the killed
  window: rows changed during the kill are not captured. Usage from before the kill is already in the outbox and is drained.

### Outbox resilience

- Acknowledgements are fenced: only the worker that still holds the claim (`claimedBy` and `claimedAt`) can mark a row done.
  A worker whose lease (5 minutes) ran out and was reclaimed counts `lease_lost` and changes nothing.
- A crash after the ledger commit but before the acknowledgement leaves the row claimed; after the lease another worker
  re-reads it and records `repeat` (the ledger key), never a second record.
- Given-up rows (dead letters) are listed in `GET /capture` (`deadLetters`) and replayed only by two people (request kind
  `usage_outbox_replay`, `{ outboxIds }`, at most 500, given-up rows only), recorded in `PartnerUsageOutboxReplay`.
- Specs run real separate worker processes: killed while holding claims, killed after the ledger commit, a database
  disconnect mid-batch (`pg_terminate_backend`), four processes at once, and the backfill boundary after a kill.

### Late-review age (BL-51)

`POST /admin/partner-usage/monitor` `{ key: late_review_age, thresholdDays: [..] }` (none by default; 1–365, at most 5).
The usage job opens one `PartnerUsageAlert` per pending late review per threshold passed (deduplicated) and closes them when
the review is decided. `GET /alerts` (open by default), `POST /alerts/:id/acknowledge`. Alerts are records only; nothing is
sent (`sent: false`).

### Retention (BL-52, P5B-D2)

Seven categories (`PartnerRetentionCategory`): observation records, usage events*, outbox rows, reconciliation exceptions,
provider cost records*, disputes*, aggregate statistics (* financial: preserved, the database refuses a period for them).
Request kinds (two people): `retention_policy_set` `{ category, retainDays? (30–3650), archiveAfterDays?, legalBasisRef }`,
`legal_hold_place` `{ category?, billingAccountId?, reasonCode, reference? }`, `legal_hold_release` `{ holdId }`,
`retention_archive_approve` `{ category }` (a manifest: counts and a SHA-256 checksum of the eligible ids; nothing moves).
`GET /admin/partner-retention` and `GET /admin/partner-retention/preview?basis=retain|archive` (read-only: older than the
cut-off, under legal hold, eligible). A single DELETE of more than 100 outbox, exception, cost-reconciliation or alert rows
is refused by the database (`partner_mass_delete_guard`). **No retention period is approved and no deletion exists.**

### Finance-only billing-account lookup (BL-50, P5A-Q3, P5B-D4)

Scope `partner_billing_lookup` (new; grants nothing else). `GET /admin/partner-billing-lookup?q=` (3–80 characters: business
name or account id; at most 20) and `GET /admin/partner-billing-lookup/:id`. Fields: `billingAccountId`, `businessName`,
`partnerType`, `status`, `currency`, `taxJurisdiction`, `billingEmail`. No phone, address, KYC, member, payment or usage
data. The email is personal data: it is never written to the audit log (which records who looked up which account) and is
never in an export.

### Isolated observation (P5b I2 §6–§8, P5B-D3)

Runs (`PartnerObservationRun`) name their sources (only `comms.sms`, `comms.whatsapp`, `comms.push_promotional`,
`comms.campaign`, `vendor.bulk_import_rows`), partner types, optional cohort (≤ 200 billing accounts), window (≤ 31 days),
sampling (basis points, by account), batch size (≤ 500), rows per call and statement timeout (≤ 5 s). They are created as
drafts (`partner_commercial`), approved by a second person (`observation_run_approve`), paused or killed at once by one
person, resumed by two (`observation_run_resume`), and completed. Approval creates the run's own 32-byte key; complete and
kill destroy it, after which its pseudonyms cannot be linked to anyone.

Collection (`POST /observation/runs/:id/collect`) runs only when `PARTNER_USAGE_OBSERVATION` is on, the server's environment
is allowlisted and not `production`, the run is approved, inside its window and its key exists. Source reads run in
`READ ONLY` transactions with `statement_timeout` and `lock_timeout`; every observation transaction sets
`fitflex.observation = on`, and `partner_observation_guard` refuses any insert, update or delete on charges, invoices and
lines, payment requests, payment allocations, credit entries, packs and pack history, allocations, usage events, ratings,
reservations, entitlement overrides, subscriptions, arrangements and add-on instances. A record holds an HMAC pseudonym of
the billing account and of the source row, partner type, a coarse size band (small / medium / large / unknown), the day,
meter, quantity, outcome (accepted / delivered / failed) and estimated SMS segments. Never ids, names, phone numbers,
message text, member identities, credentials or raw payloads. Reconciliation and removal preview are read-only.

### Commercial Intelligence (`/admin/partner-intelligence/*`)

Datasets: `ledger` (the TEST usage ledger) or `run:<id>`. Every answer carries provenance (dataset, environment,
`productionData: false`), period, sample size, definitions, missing-data flags and assumptions.

| Route | What |
|---|---|
| `GET /metrics` | per meter: accounts with usage, accounts in scope, zero-usage share, total, average, median, P75, P90, P95, max, top-10 % share (nearest-rank); meters with no reliable source are `unavailable`, never estimated |
| `GET /segments` | partner type × usage band (by median and P90) × coarse size band; no sensitive attribute |
| `POST /simulate/allowance` | the P5a simulator applied to every account's usage: within / exceeding, simulated excess units and amount, packs, cost; `createsObligation: false` |
| `GET/POST /draft-plans`, `POST /draft-plans/:id/archive` | Basic / Growth / Pro draft simulation plans per partner type with allowances; a price is refused (D-8); never real plans |
| `POST /simulate/plans` | how usage fits each draft plan; prices are inputs only and are not stored |
| `GET /provider-validation` | SMS / WhatsApp: logical messages, estimated segments, accepted, delivered, failed, billed-but-non-billable, estimated and actual cost, tariff verification, evidence needed; billable publication `blocked`; no provider calls |
| `GET /accounting` | simulated (never recorded), rated, held, invoiced, collected, recognised and deferred (`pending`: policy undecided), estimated and actual cost, contribution |
| `GET /export?report=` | CSV of aggregates only (metrics, segments, accounting, provider_validation) with provenance, definitions and assumptions; audited; no ids, pseudonyms or emails |

### BL-53 (investigated in P5b; changed in P5b.1, see below)

`scripts/perf/partner-usage-hot-account.mjs` on a throw-away database: one account, 3,000 authorised-overage events in a
month. Median per event 3.5 ms (events 1–500) rising to 7.2 ms (2,501–3,000), p95 4.1 → 7.8 ms. Cause: each event reads
every live overage rating of the account to check the authorisation cap (`overageFor`, summed in the application) and
`PartnerUsageRating` has no index on `billingAccountId`. A candidate index alone gives 3.5 → 6.1 ms. A real fix (sum in
SQL per authorisation, or a running total kept under the account lock) changes the rating engine and waits for the owner.

## P5b.1 (2026-12-15): observation readiness

Nothing here runs in production. Production observation and production deletion are not authorised; no retention
period is approved. New switch `PARTNER_OBSERVATION_REMOVAL` (off; needs `PARTNER_USAGE_OBSERVATION`).

### Least-privilege observation identities

Collection and reconciliation no longer use the application's database user for source reads or record writes:

| Setting | What |
|---|---|
| `PARTNER_OBSERVATION_SOURCE_DATABASE_URL` | login of the **source** role: `SELECT` on the five views in schema `partner_observation_src` only, sessions read-only |
| `PARTNER_OBSERVATION_STORE_DATABASE_URL` | login of the **store** role: `SELECT, INSERT` on `PartnerObservationRecord` only |
| `PARTNER_OBSERVATION_DATABASES` | comma-separated database names observation may touch; all three connections must report one of them (review R-05) |

`node scripts/db/partner-observation-roles.mjs provision | check | drop` creates, inspects or removes the roles (needs
`CREATEROLE`; refuses when `PARTNER_OBSERVATION_ENVIRONMENT` is unset or `production`; prints no URL or password). Both
roles: no superuser, create, replication, RLS bypass or inheritance; 4 connections; 5 s statement, 1 s lock, 10 s idle
timeouts. Collection checks each identity live and refuses `observation_identities_missing`,
`observation_identity_unsafe` (with the problems), `observation_database_mismatch` or `observation_database_not_allowed`.
The `fitflex.observation` transaction guard and its triggers stay in force.

Views: `obs_comms_message` (no body, recipient or payload; SMS units and encoding computed in SQL), `obs_comms_campaign`,
`obs_vendor_import_row`, `obs_gym_size` (a count), `obs_vendor_size` (a count).

**Cursor.** Collection reads strictly after a `(time to the millisecond, id)` pair (`cursor[meterKey]`,
`cursor[meterKey + '#id']`), and reconciliation counts source rows up to the same pair. Before P5b.1 the cursor was the
time alone and rows sharing a timestamp across a batch boundary were skipped (found by the rehearsal: 293 of 2,700).

**Key expiry.** A run past its window is completed by `system:window_ended` and its key destroyed (review R-07).

### BL-53 running overage total

The cap check used to sum every live overage rating of the account on every event: about 46 ms at 68k ratings,
growing linearly. A full scan is the right plan there (every row matches), so indexes and SQL aggregation could not
fix it. `PartnerUsageOverageUse` (migration `20270307120200`) keeps, per authorisation, the same figure. For a meter
authorisation that is the ratings funded under it; for an account-wide one, the account's overage ratings whose
event falls in its window. The figure is net after discount, rounded half-up per rating.

- AFTER triggers on `PartnerUsageRating` insert, update and delete keep it, and an AFTER INSERT trigger on the
  authorisation counts existing ratings.
- `overageFor` reads it (mode `running`, the default). A missing row falls back to the exact SQL sum.
- Modes `sql` and `rows` remain for parity checks.
- `partner_usage_overage_use_count(authorisation)` recounts one authorisation exactly. Specs require every
  authorisation to match it after all usage flows.
- Test-only (`isTest` check) and observation-guarded.

Measured 2026-12-16 on an isolated database, one account, the same data measured three ways at each checkpoint (median per
event, sequential): 1k: 15.2 / 15.8 / 9.9 ms; 10k: 27.0 / 23.4 / 8.4 ms; 100k: 69.8 / 43.0 / 4.6 ms (rows / sql / running).
Cap check identical in all three modes and zero drift at every checkpoint. Script: `scripts/perf/partner-usage-bl53-compare.mjs`.

### Controlled removal

| Route / kind | What |
|---|---|
| `GET /observation/runs/:id/removal-preview` | counts of records, aggregates, key; legal holds covering observation data; blockers (`removal_switch_off`, `environment_not_allowed`, `run_from_another_environment`, `database_not_allowed`, `run_not_ended`, `already_removed`, `legal_hold`); pending request; what is kept |
| request kind `observation_removal` `{ runId }` | two people (partner_commercial asks, a second person approves); refused `removal_not_allowed` with the blockers |
| `GET /observation/removals` | removals with counts, checksum and verification |
| `GET /observation/removals/:id/verify` | re-checks that nothing of the run is left |

Applying locks the run, re-checks blockers, records an `in_progress` removal, computes a SHA-256 manifest of the sorted
record keys and aggregate ids (evidence, **not an archive**), deletes records, aggregates and key, verifies, completes,
and audits `partner_observation_removed`. Database guards: records and aggregates are never updated and are deleted only
inside a transaction naming an `in_progress` removal of the same run; `TRUNCATE` refused; a completed removal is final;
`requestedBy <> approvedBy`, `environment <> 'production'`, `isTest` are checks. The run row, requests, holds and audit
log are kept.

### Intelligence additions

| Route | What |
|---|---|
| `GET /adoption` | per partner type (gym owners, trainers, vendors; billing accounts only): eligible and active accounts, adopting accounts per meter, share of eligible and of active, and two separate distributions (all eligible; active only). `services.completed` is `excluded` (already paid as the service: metering it would double count); meters without a source stay `unavailable` |
| `GET /upgrade-candidates` | counts of accounts whose usage does not fit the lowest draft tier; accounts with a protected arrangement or in a protected cohort are excluded and counted apart; nobody is listed, contacted or moved |
| `POST /simulate/allowance` | also `overageExempt`, `testTaxRateBps` (information only), `complimentaryUnits`, `deliveryFailureRatePercent`, `adoptionPercent`; returns their costs and a stated assumption list |
| `GET /export?report=adoption` | aggregates only, with definitions |

### Review fixes in other modules (independent read-only review, 2026-12-15)

- R-01: only a super-admin may give the partner checker scopes (`partner_commercial_approve`, `partner_billing_verify`,
  `partner_billing_approve`, `partner_finance_approve`); `checker_scope_super_admin_only`.
- R-02: a payment reversal also reverses account credit created from that payment's unapplied money; remaining
  credit-note credit is shown to the approver (`summary.warnings`) and on the review event.
- R-03: the person who drafted a plan version, add-on, meter or cost cannot approve it (`cannot_approve_own_draft`).
- R-04: partner search and the simulator show a masked billing email and no phone number.
- R-08: billing-account lookups audit the accounts returned and a hash of the search term.
- R-09: a partner who reuses a payment reference gets `reference_already_used` with no detail about another account.

