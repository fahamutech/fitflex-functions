# FitFlex Rewards (Loyalty) · M4: reconciliation, recovery, finalisation freshness and monitoring

Status: built on `feat/loyalty-m4-reconciliation-recovery-1218`, **stacked on M3** (`feat/loyalty-m3-enrolment-stamps-1218`, PR fahamutech/fitflex-functions#463). It needs M3's tables (`LoyaltyCompletion`, `LoyaltyReconcileItem`, `LoyaltyAvailabilityPeriod`) and M3's stamp processor (`syncCheckin`).

It is not merged, and it is dormant. **No job or schedule is registered.** Founder decision D-R24 (freshness) applies throughout.

## 1. What changed

| Area | Change |
|---|---|
| Migration `20270324090000-loyalty-reconciliation.cjs` | `LoyaltyReconcileRun` gains scope, dry run, reason, request id, heartbeat (lease), passes, fingerprint and watermark. Adds `loyalty_campaign_fingerprint()`. The M2 finalisation guard is replaced with a version that also requires freshness and no open items. |
| `src/services/loyalty-reconcile-service.mjs` | Reconciler (campaign and gym scope, preview), run history, finalisation blockers, missing-stamp investigation, monitoring, and a prepared but **unregistered** job definition. |
| `functions/loyalty-admin-reconcile.mjs` | 7 admin routes (§5). |
| `src/services/loyalty-lifecycle-service.mjs` | Closing campaigns are reconciled first (with `LOYALTY_RECONCILIATION` on). Finalisation re-checks freshness and open items under the campaign lock. Run selection is deterministic. |
| `src/shared/feature-flags.mjs` | New flags `LOYALTY_RECONCILIATION` and `LOYALTY_ADMIN_REPLAY`. |
| `src/bootstrap/services.mjs` | `loyaltyReconcileService` is created; the lifecycle gets a lazy reference to it. |

No check-in, payment, subscription, settlement, payout, pricing or `src/auth/*` code changed. No endpoint signature changed.

## 2. Database and rollback

- **`LoyaltyReconcileRun`** gains these fields:
  - `scopeType` (`campaign` | `gym`) and `gymId`
  - `dryRun`, `reason`, `requestId`
  - `heartbeatAt` (lease), `passes`
  - `sourceFingerprint` and `watermarkAt`

  Triggers are now `schedule | admin_replay | admin_preview | lifecycle`, and a preview always has `dryRun` set. These constraints apply:
  - At most one running, non-preview run per campaign, and one per gym (partial unique indexes).
  - A finalisable run must have a fingerprint, must not be a preview, and must not be a gym run.
- **`loyalty_campaign_fingerprint(campaignId)`** is an md5 over everything a finalisation depends on:
  - the gym's check-ins in the attendance window (id, status, category, source)
  - the campaign's ledger size
  - enrolments (id, status) and completions (enrolment, status)
  - the campaign's items (total and open)
  - programme and gym availability records (count, last update, voids)
  - campaign and gym-enablement history

  Any late attendance, void, dispute, reinstatement, stamp, enrolment change, availability record or item changes it.
- **`loyalty_campaign_guard`** keeps every M2 rule. It also refuses `closing → completed/cancelled` unless:
  - the run's fingerprint equals the campaign's fingerprint **at that moment, inside the finalising transaction**, and
  - there is no open item for the campaign.
- **Down** fails closed while any M4-only run exists. Otherwise it restores the M2 guard, drops the function, indexes and constraints, and restores the M2 trigger list. It is verified down → up inside a rolled-back transaction, and by the migration specs, which now take M4 off first.

## 3. Reconciliation architecture (M4A)

`reconcileCampaign({ campaignId, trigger, actor, reason, windowFrom?, windowTo? })`:

1. Lapsed leases are expired first: a run with no heartbeat for 10 minutes is marked `failed` (`lease_expired`). Then a `running` row is inserted. A second concurrent run gets `409 run_in_progress`.
2. The window is the campaign's attendance window: start up to the cut-off (closing or finalised campaigns), or up to now (active ones). There is **no fixed lookback**. A narrower replay window is allowed but never finalisable.
3. **Passes.** Every check-in at the gym in the window, in any status, is read in keyset pages of `(timestamp, id)`. Each goes through M3's `syncCheckin`, the same processor the check-in hooks use. So a replay re-checks eligibility at each visit and nothing can be stamped by hand. One pass:
   - allocates missing stamps
   - applies missed reversals and reinstatements
   - turns uncertain cases into items
   - heartbeats after every page

   Passes repeat (at most 4) until one pass writes nothing and the fingerprint at its start and end are equal.
4. **Checks:**
   - inventory: committed rewards must equal `committedCount` and stay within `inventoryTotal`, otherwise an `inventory_mismatch` item is opened
   - completed cards awaiting issuance are counted
   - open items are counted
5. **Finalisable** only when all of these hold:
   - not a preview
   - settled, and the fingerprint is unchanged since the last pass
   - the campaign is `closing`
   - the run covers the whole window and started after the cut-off
   - no open items, no failures, and inventory is consistent

   The run records `sourceFingerprint` and `watermarkAt`, and `counts.blockers` says why a run is not finalisable.
6. A run records: id, trigger, scope, window, start and end, examined, allocated, reversed, restored, duplicates ignored, unresolved, failures, passes, inventory, finalisation eligibility, open items, fingerprint and watermark.

**Failure safety:**
- Each check-in is its own transaction. Retries are idempotent through the ledger's unique keys.
- An interrupted run leaves a `running` row that the next run fails after its lease lapses.
- A check-in that throws becomes a `processing_failure` item and the run continues.
- If stamp processing is off, the run fails with `processing_paused` and writes nothing.

`reconcileGym({ gymId, from, to, dryRun })` replays every campaign at a gym over a period, for outage recovery. It is never finalisable.

## 4. Finalisation guarantees (M4C)

A closing campaign is finalised (completed or cancelled) only when all of these hold:
1. The attendance window has ended. The cut-off is fixed at `endsAt` (00:00 EAT after the last day).
2. A finished, finalisable run covers the whole window and started after the cut-off. Partial, failed, running and preview runs never qualify.
3. The run's fingerprint equals the campaign's fingerprint **now**. This is checked by the lifecycle under the campaign's row lock, and again by the database guard on the status update, in the same transaction as the release.
4. No reconciliation item is open for the campaign.

**No gap between the freshness check and release:**
- The stamp processor takes the campaign row `FOR SHARE`, and finalisation takes it `FOR UPDATE`. A stamp in progress therefore finishes first and changes the fingerprint, so finalisation then waits. A stamp attempted afterwards sees a finalised campaign and becomes a `post_final_correction` item.
- The check and the release are in one transaction.

**Protected through finalisation:**
- Completed cards awaiting M6 keep their reservation (M3 guard plus filter).
- Issued, under-review and redeemed rewards are never touched.

**With `LOYALTY_RECONCILIATION` on,** the lifecycle reconciles each closing campaign right before trying to finalise it. Late attendance and status changes are processed first, then the fresh run is used.

**After finalisation,** any change becomes an auditable `post_final_correction` item. The ledger still records the reversal as evidence, but inventory is never released again. Member claims go through the item queue.

**Tested scenarios:**

| Scenario | Result |
|---|---|
| 23:55 EAT visit on the last day | stamped |
| 00:15 the next day | never in the window |
| Finalisation | only after a fresh covering run |
| A late 23:50 visit arrives after a successful run, before finalisation | the finaliser reports `stale_reconciliation`, the database refuses a direct finalisation, nothing is released |
| The same, with reconciliation on | the lifecycle reconciles: the late visit is stamped and completes the card, then it finalises with that reservation protected |
| Open items, partial windows, previews, availability changes | each blocks finalisation until resolved and re-run |
| Inventory counter mismatch | detected and blocks finalisation |

## 5. Admin endpoints (M4B)

Reads need `LOYALTY + LOYALTY_STAMPS + LOYALTY_RECONCILIATION`. Starting runs also needs `LOYALTY_ADMIN_REPLAY`. All need admin ACL `loyalty`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/admin/loyalty/reconcile/runs` | History (`?campaignId`, `?gymId`, `?status`, paging) |
| GET | `/admin/loyalty/reconcile/runs/:runId` | One run with the items it opened |
| POST | `/admin/loyalty/campaigns/:campaignId/reconcile` | Run now. `{ reason, dryRun?, windowFrom?, windowTo? }` gives a preview or a replay. |
| POST | `/admin/loyalty/gyms/:gymId/reconcile` | Replay a gym over a period. `{ reason, from, to, dryRun? }` |
| GET | `/admin/loyalty/campaigns/:campaignId/finalisation-blockers` | What blocks finalisation now |
| GET | `/admin/loyalty/investigations/missing-stamps` | A member's visits at a gym, with ledger entries and the processor's current decision (dry run). `?userId&gymId&from&to` |
| GET | `/admin/loyalty/monitoring` | Operational counts (§6) |

- Item list and resolution are M3's `/admin/loyalty/items` routes.
- Every started run is audited (`loyalty.reconcile_run` or `loyalty.reconcile_previewed`) with the admin, reason, scope, window, time, request id and results.
- Investigation output is minimised: check-in id, time, status, source and category, ledger entries and the decision. It contains no names, payments or membership details.
- There is **no manual stamping endpoint**.

## 6. Monitoring (M4D)

`GET /admin/loyalty/monitoring` reports:
- open items by kind (missing stamps recovered are counted in runs; uncertain availability, reinstate conflicts, processing failures, fraud, post-final corrections, inventory)
- overdue items (open longer than 7 days)
- reaction failures (open `processing_failure` items, plus this process's counter)
- uncertain availability (items and open unknown periods)
- runs: running, lease expired, failed in the last 7 days
- pending finalisation: closing campaigns, oldest cut-off, campaigns whose latest finalisable run is stale
- visits under dispute or flag that carry stamps
- duplicate live stamps for one member, gym and day (must be 0)
- inventory mismatches
- overdue reward reviews
- completed cards awaiting issuance

**Automated execution (prepared, not live).** `reconcileJobDefinition({ reconciler, lifecycle, minutes })` returns a hidden `every N minutes` job. Each run sweeps active, paused and closing campaigns (whole window each), then runs the lifecycle. It is retry-safe: idempotent and leased. **It is not registered anywhere.** Registering it in `services.mjs` jobs is a separate production step that needs the owner's approval.

It also reports open fraud investigations against their targets (D-R28: 48 h, 3, 7 and 14 days; configurable) and members who joined one campaign 3 or more times (D-R27). These are reminders only: a missed target never releases a reservation or closes a case.

**For the M8 dashboards:** investigation queue with due dates and steps (`GET /admin/loyalty/items?kind=fraud_investigation` already returns them), owner per case, ageing chart, senior-review sign-off, repeated-joining list by member, reward-review queue, and a route to let a cleared member back in.

## 7. Operations runbook

1. **Member says a stamp is missing:** call `GET …/investigations/missing-stamps`.
   - `decision.action = earn`: the stamp was missed. Run `POST …/campaigns/:id/reconcile` with a reason; the reconciler allocates it.
   - Otherwise the `reason` says why: source, category, not enrolled at the visit, paused, disabled, daily cap, card already complete.
2. **Outage or processing interruption:**
   - Record it: `POST /admin/loyalty/availability` with kind `technical_outage` or `processing_interruption` and the real start and end, backdated if needed.
   - If the programme itself was stopped on purpose, record `programme_disabled` instead. This works with `LOYALTY` off when `LOYALTY_AVAILABILITY_CONTROL` is on (D-R26).
   - Then replay the gym or campaign over the period. Run it as a preview (`dryRun: true`) first.
3. **We don't know whether the programme was available:** record `availability_unknown`. Affected visits become `uncertain_availability` items. Once the facts are known, void the unknown period, record the right kind, resolve the items, and re-run.
4. **A campaign is stuck in closing:** call `GET …/finalisation-blockers`.
   - `stale_reconciliation`: re-run.
   - `open_items`: resolve them, then re-run.
   - `inventory_inconsistent`: escalate to engineering; never edit counters by hand.
   - `run_in_progress` that does not move: it fails after the 10-minute lease, then re-run.
5. **A correction after finalisation:** handle the `post_final_correction` item. If the member's claim stands, resolve it `member_claim_upheld` and handle redress outside the ledger (M6 / founder decision).
6. **Never** edit Loyalty tables by hand in production. Every repair goes through the reconciler or the admin routes, which audit it.

## 8. Flag matrix

| Flag | Needs | Enables | Off means |
|---|---|---|---|
| `LOYALTY` | none | umbrella | everything Loyalty answers 404 or no-ops |
| `LOYALTY_STAMPS` | `LOYALTY` | stamp processor (M3 hooks) | visits wait; nothing lost |
| `LOYALTY_ENROLMENT` | `LOYALTY` | member routes, M3 admin routes | routes 404 |
| `LOYALTY_RECONCILIATION` | `LOYALTY`, `LOYALTY_STAMPS` | reconciler, reads, lifecycle reconciles before finalising | no runs; a closing campaign waits (no finalisable run) |
| `LOYALTY_ADMIN_REPLAY` | `LOYALTY_RECONCILIATION` | admin runs, previews, replays | reads only |
| `LOYALTY_CAMPAIGNS`, `LOYALTY_LIFECYCLE` | `LOYALTY` | M2 | unchanged |

All default off and are enforced in the backend. Turning any of them off never deletes or changes progress, reservations, completions, rewards or runs.

## 9. Known limitations

1. **The fingerprint lists every check-in in the window.** That is fine for gym-sized campaigns. A very large or long campaign might later want a ledger watermark instead; the column (`watermarkAt`) is ready.
2. **Stamps can't be lost between the freshness check and the release**, because stamping takes the campaign row lock. A check-in row *inserted* with a timestamp inside a finalised window (only possible for late or backdated writes) becomes a `post_final_correction` item. It never silently changes the ledger.
3. **Any open item blocks finalisation,** including a fraud investigation. This is deliberate and safe; resolve the item to proceed.
4. **The sweep reconciles whole windows** (no lookback cap), which costs more for long campaigns. The batch size and the number of campaigns per sweep are configurable.
5. **The in-process failure counter resets on restart.** Durable failures are items.
