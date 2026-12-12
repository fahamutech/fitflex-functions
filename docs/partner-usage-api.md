# Partner usage (P4c Usage-Based Monetisation): API and design

Owner instructions P4c 1 to 4 (2026-12-12). Owner decisions P4C-D1..D3 (2026-12-12). **TEST ONLY. Switched off.**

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
re-rates or voids uninvoiced ratings (history kept as a billing event), and turns invoiced usage into **one** account
credit (`PartnerCreditEntry` source `usage_correction`, unique per dispute). Never a cash refund. The original event is
never changed or deleted.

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

- Each usage transaction may take one extra pooled connection to resolve the plan (pool max 10). Specs run at most 8
  usage transactions at once; the adapters run sequentially.
- Warnings are recorded, not sent. No live blocking. No partner screens (P6). Adapters are off; the Meta WhatsApp
  connection is not set up; impressions and clicks are not verifiable.
- Budgets compare gross (tax-inclusive) amounts by default (`includesTax`).
