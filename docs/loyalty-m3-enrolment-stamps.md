# FitFlex Rewards (Loyalty) · M3 — member enrolment, automatic stamps, reversals and availability history

Status: built on `feat/loyalty-m3-enrolment-stamps-1218` (from `release-candidate` 41b94af, which has M2 merged as 94a8338).
Not merged. It is dormant: every new route and the stamp processor are off unless their flags are set (§10). No
schedule or job is registered. Founder decisions applied: D-R01..D-R25. D-R21..D-R25 were received on 2026-12-18.

Reconciliation, replay, finalisation freshness and monitoring are **M4**, on a separate branch stacked on this one.

## 1. What changed

| Area | Change |
|---|---|
| Migration `20270320090000-loyalty-enrolment-stamps.cjs` | New tables `LoyaltyAvailabilityPeriod`, `LoyaltyCompletion` and `LoyaltyReconcileItem`. Enrolment periods, consent and removal fields. Ledger `via`/`runId`. Completed-card protection in the reward release guard. |
| `src/shared/loyalty-rules.mjs` | Pure rules for availability, member eligibility, withdrawal effect, completion change and ledger action. |
| `src/shared/feature-flags.mjs` | New `LOYALTY_ENROLMENT` flag, plus `requireLoyaltyEnrolment`. |
| `src/services/loyalty-stamp-service.mjs` | `syncCheckin`: earns, reverses and restores stamps, records completion, and handles review and investigation effects. Also the hooks. |
| `src/services/loyalty-enrolment-service.mjs` | Member discovery, eligibility, join, withdraw, cards and stamp history. Admin availability, removal and items. |
| `src/services/loyalty-items.mjs` | Opens one reconciliation item per dedupe key. |
| `functions/loyalty-member.mjs` | 8 member routes under `/me/loyalty`. |
| `functions/loyalty-admin-enrolment.mjs` | 7 admin routes: availability, enrolment removal, items. |
| `src/services/checkin-status-service.mjs` | **Check-in logic touch (called out):** optional `onStatusChanged` hook after every status change. Additive; it runs after the change and its errors are caught. |
| `src/bootstrap/services.mjs` | **Check-in logic touch (called out):** `loyaltyStampService.onCheckin` is added to the existing `Promise.allSettled` check-in hook list. `onStatusChanged` is wired to the stamp service. |
| `src/services/loyalty-lifecycle-service.mjs` | M2 finalisation no longer releases the reservation of a completed card. The database refuses this too. |

No endpoint signature changed. No pricing, payout, settlement, payment, subscription or `src/auth/*` code changed.

## 2. Database changes and rollback

- **`LoyaltyAvailabilityPeriod`** is the authoritative business-availability history (D-R23). It holds a scope (`programme` | `gym`), a kind, and an effect derived from the kind (a CHECK keeps them in step). It records start, end and `recordedAt`, so a period can be backdated with the recording time kept. It also holds opener, closer, reason, void fields and requestId. Only one period per scope, gym and kind can be open. Guard: never deleted. Kind and start are fixed. An end, once set, is fixed. A voided row never changes.
- **`LoyaltyEnrolment`** gains these fields:
  - `periodNo`, assigned by a trigger as max+1 per member and campaign, plus a unique (campaign, member, periodNo) index. Existing rows are backfilled.
  - `previousEnrolmentId` and a unique `idempotencyKey`.
  - `termsAcceptedAt`, `consentAcceptedAt` and `withdrawalAcknowledgedAt`.
  - `removalKind` (`administrative` | `suspected_fraud`, only with status `removed`) and `removedBy`.

  The M1 rule "one active enrolment per member and campaign" is unchanged. Rows are never deleted, so withdrawal and rejoining keep the full history (D-R22).
- **`LoyaltyStampEntry`** gains `via` (`realtime` | `reconcile` | `admin_replay`) and `runId`.
- **`LoyaltyCompletion`** has one row per enrolment that reached the target. It is the durable handoff to M6. A row starts `pending_issuance` and can move to `revoked`, back to `pending_issuance` (reinstated), or to `issued` (M6). Identity fields are fixed, `stampsAtCompletion` is at least `stampsRequired`, and rows are never deleted.
- **`LoyaltyReconcileItem`** holds unresolved cases for investigation, with one open item per dedupe key. An item starts open; once resolved it is final. Never deleted.
- **`loyalty_reward_release_guard`** is replaced. It keeps the M2 rules and adds one: a reservation whose enrolment has a `pending_issuance` completion is never released.
- **Rollback (`down`)** fails closed while any M3 row or field is in use. Otherwise it drops the M3 tables and fields and restores the M2 guard definitions. Verified on the isolated database with up → down → up, and by spec inside a rolled-back transaction.

## 3. Member endpoints (M3A, M3B)

All require `LOYALTY` + `LOYALTY_ENROLMENT` and a signed-in member. Members see only their own participation. No partner cost, inventory total, committed count or funding is ever returned; there is only a `full` boolean. Answers carry codes; the app (M5) owns the English and Swahili copy.

| Method | Path | Purpose |
|---|---|---|
| GET | `/me/loyalty/campaigns` (`?gymId=`) | Running campaigns at the gyms where I hold a gym membership, each with my eligibility |
| GET | `/me/loyalty/campaigns/:id` | Reward, conditions, the terms I would join under, my eligibility, my cards |
| GET | `/me/loyalty/campaigns/:id/eligibility` | `{ eligibility, eligible, termsId, consentVersion }` |
| POST | `/me/loyalty/campaigns/:id/enrol` | Join: `{ termsId, acceptTerms: true, consentVersion, idempotencyKey }` |
| GET | `/me/loyalty/campaigns/:id/withdrawal` | What leaving would do (shown before confirming) |
| POST | `/me/loyalty/campaigns/:id/withdraw` | Leave: `{ acknowledged: true }` |
| GET | `/me/loyalty/cards` (`?all=true`) | Active cards plus completed cards awaiting their reward; with `all`, every participation |
| GET | `/me/loyalty/cards/:enrolmentId/stamps` | Stamp history of one of my cards (another member's card → 404) |

### Eligibility matrix (checked in this order; the first that applies is answered)

| # | Reason | When |
|---|---|---|
| 1 | `programme_unavailable` | `LOYALTY` off, or a programme or gym availability period that disqualifies now |
| 2 | `gym_unavailable` | Gym not enabled, stamps off for the gym, or the gym cannot take check-ins (gym gate) |
| 3 | `campaign_unavailable` | Draft, pending, cancelled, no approved terms |
| 4 | `campaign_expired` | Closing or completed, or past `endsAt` |
| 5 | `campaign_paused` | Paused by the owner |
| 5 | `administrative_restriction` | Paused by FitFlex or the system (commercial, admin, fraud, safety or closure hold) |
| 6 | `administrative_restriction` | The member's account is suspended |
| 7 | `membership_required` | No gym membership (direct subscription) at this gym |
| 7 | `category_excluded` | Only a non-direct membership (platform pass, sponsored, trainer) |
| 8 | `category_excluded` | Direct members not allowed by the gym enablement or the campaign terms |
| 9 | `membership_expired` | A gym membership here, but none active now (or not started) |
| 10 | `already_enrolled` | An active enrolment exists |
| 11 | `already_rewarded` | A reward was ever issued (also issued-then-expired or voided), or a completed card is waiting (D-R08, D-R22) |
| 12 | `campaign_full` | No inventory left |
| 13 | `eligible` | — |

### Joining (one transaction)

1. Lock the campaign row. This serialises joins on that campaign and keeps capacity checks race-free.
2. Re-check eligibility inside the transaction.
3. Check that `termsId` is the campaign's current approved terms. If not, answer `409 terms_changed` with the new `termsId`/`termsVersion`, so the app shows them and asks again. Terms that change between viewing and accepting are never silently accepted.
4. Insert the enrolment. The database assigns `periodNo`; `previousEnrolmentId` points to the member's last period.
5. Insert one `reserved` reward. The M2 `committedCount` trigger and its CHECK refuse an overcommit, even under concurrency.
6. Write the attempt (`enrolled`), the history events (enrolment, reward) and `AuditLog loyalty.enrolment_joined`.

A refusal writes only an attempt record with its outcome, including `capacity_full`. There is never a partial enrolment or a duplicate reservation. A repeated request with the same `idempotencyKey` returns the same enrolment (`idempotent: true`). A key reused by another member or for another campaign is answered `409 idempotency_key_reused`. The consent version is `loyalty-consent-draft-1`: **draft, pending Tanzanian counsel**.

## 4. Withdrawal, re-enrolment and removal (D-R22)

- **Preview first.** It shows stamps kept in history, `progressResumes: false`, whether the reservation is released, and that rejoining needs capacity and fresh acceptance and starts at 0.
- **Withdraw** requires `acknowledged: true`. The enrolment moves to `left` with `withdrawalAcknowledgedAt`. An unused reservation is released (`member_left`). Stamps and every row are kept.
- **A completed card cannot be withdrawn** (`409 card_completed`). Its reward is protected until M6 issues it.
- **Re-enrolment** is a new period (`periodNo + 1`) at 0 stamps. It needs capacity and fresh acceptance of the current terms and consent. Earlier stamps never carry over: the stamp processor only counts visits inside an enrolment's own period. The one-reward rule is enforced on every period, so withdrawing and rejoining cannot produce a second reward.
- **Admin removal** (`POST /admin/loyalty/enrolments/:id/remove`, `{ kind, reason }`):
  - `administrative` releases an unused reservation (`member_removed`). It is refused for a completed card.
  - `suspected_fraud` keeps the reservation and every record as evidence, and opens a `fraud_investigation` item (stamp count, check-in ids, reward and completion status). The reservation is released only when an admin resolves the item with `release_reservation`.

## 5. Automatic stamps (M3C)

### Where stamps come from

- **New visits:** the existing check-in hook list (`Promise.allSettled` in `services.mjs`). No separate attendance mechanism.
- **Status changes:** the new `onStatusChanged` hook of the check-in status service (disputed, flagged, reinstated, voided).
- **Later:** the M4 reconciler.

All three call the same function, `syncCheckin(checkinId)`. It reads the check-in row itself (the payload is never trusted) and brings the ledger in line with that row's current status. It runs in one transaction with:

- an advisory lock per check-in, so concurrent callers queue;
- the check-in row and the campaigns `FOR SHARE`, and the enrolment `FOR UPDATE`;
- savepoints around ledger inserts, so a unique violation is handled without failing the transaction.

### What qualifies (all judged at the visit, D-R21/D-R23)

1. **Source:** `member_qr_by_staff`, `gym_qr_by_member` or `web_gym_qr_by_member`, as allowed by the campaign terms. Owner manual and admin backfill are excluded.
2. **Category:** taken from the check-in row (`subscriptionType`), meaning the membership the visit actually used. It must be allowed by the gym enablement and the terms. Trainer visits are always excluded. Platform-pass and sponsored (B2B) visits are excluded by default.
3. **Gym enabled** at the visit (LoyaltyEvent enablement history).
4. **Campaign active** at the visit (LoyaltyEvent campaign history). Paused at the visit means no stamp, even after a later resume.
5. **Enrolment period** covers the visit (joined ≤ visit < ended).
6. **Business availability** at the visit (§7).
7. **Daily limit:** one live stamp per member, gym and EAT day, across all campaigns (the M2 day claim, D-R25).
8. **Membership validity** is not re-checked later. The check-in service already accepted the visit with a valid membership. A membership that has expired since does not invalidate a legitimate past visit (D-R21). Progress is kept while a membership is expired and resumes after renewal; there is no campaign extension and no subscription or payment is created.

A member enrolled in more than one campaign at the gym (for example a closing one and a new one) earns on the **earliest-joined enrolment that qualifies**, and never on two.

### Threshold completion

On the stamp that reaches `stampsRequired`, one `LoyaltyCompletion` (`pending_issuance`) is written with the timestamp and the qualifying visit time. The reservation stays reserved and cannot be released: the database guard refuses it, and the M2 finalisation skips it. Later visits on a completed card earn nothing (`card_complete`), so no unneeded stamps are written. M6 moves the completion to `issued`. The completion's primary key (enrolment) and unique `rewardId` stop M6 from issuing twice.

### Results

Each call returns per-campaign results with an `action` (`earn` | `reverse` | `restore` | null) and a `reason` (for example `daily_cap`, `not_enrolled_at_visit`, `source_not_qualifying`, `category_not_eligible`, `campaign_not_active_at_visit`, `gym_disabled_at_visit`, `programme_disabled_at_visit`, `availability_uncertain`, `card_complete`, `campaign_finalised`, `already_stamped`).

### Failure isolation

A Loyalty failure never blocks or changes a check-in. The check-in is recorded before the hook runs, the hook catches everything, and the reaction counts the failure. With `LOYALTY_STAMPS` off nothing is processed (`processing_paused`), and nothing is lost: M4 processes the visit later, judged at the visit time.

## 6. Reversals and reinstatement (M3D)

| Check-in status now | Ledger has | Action |
|---|---|---|
| disputed / flagged / voided | a standing earn or restore | `reverse` (−1, reason `checkin_disputed` / `checkin_flagged` / `checkin_voided`) |
| valid | a reversal not yet restored | `restore` (+1, `checkin_reinstated`) |
| valid | nothing | `earn` (if it qualifies) |
| anything | already in line | nothing |

- The ledger is append-only; corrections are compensating entries. Unique keys make each reversal and restoration happen once, whatever the number of calls.
- Repeated changes (dispute → reinstate → flag → reinstate → void) give `earn, reverse, restore, reverse, restore, reverse`. This sequence is tested.
- **Below target after a reversal:**
  - A pending completion becomes `revoked`, and is reinstated if the target is reached again.
  - An **issued** reward becomes `under_review` with a `stamp_reversed_before_redemption` review (14-day deadline, D-R06).
  - A **redeemed** reward is kept as evidence. A `stamp_reversed_after_redemption` review and a `redeemed_reward_reversal` item are opened.
  - Reviews are never resolved automatically when a stamp is restored; an admin decides.
- **Day claim (D-R25):** a reversal frees the member's day. If another visit stamped that day before the reinstatement, the restore is refused by the day-claim unique index. No duplicate stamp is written, and a `reinstate_conflict` item is opened.
- **After finalisation:** no stamp is earned or restored on a finalised campaign. A disputed or voided visit is still reversed in the ledger, as evidence. Either way inventory never moves again, and it opens a `post_final_correction` item (an auditable exception and route for member claims).

## 7. Availability architecture (D-R23)

FitFlex records what happened in `LoyaltyAvailabilityPeriod` (admin routes below). This record is the authoritative history. Environment variables are not observed to decide eligibility.

| Kind | Scope | Effect on visits inside it |
|---|---|---|
| `programme_disabled` | programme | never qualify (intentional) |
| `gym_disabled` | gym | never qualify (intentional) |
| `technical_outage` | programme / gym | still qualify if everything else held at the visit |
| `processing_interruption` | programme / gym | still qualify |
| `operational_recovery` | programme / gym | still qualify |
| `availability_unknown` | programme / gym | **uncertain** → `uncertain_availability` item, no stamp, never auto-awarded |

- A disqualifying period wins over an uncertain one, and an uncertain one wins over an eligible one. Voided periods are ignored. No period means available.
- Campaign pauses, partner suspension (system hold), gym enablement and category restrictions already have their own history (LoyaltyEvent) and are judged at the visit too.
- The processor being off (`LOYALTY_STAMPS`, or `LOYALTY` itself) is a processing pause, not a business decision. Visits are processed later, judged at the visit time. If FitFlex intends to switch the programme off for members, it records a `programme_disabled` period. A `LOYALTY` switch-off without a recorded period is treated as technical, so members do not lose stamps (confirmed, D-R26; see §12).

Admin routes (`LOYALTY` + `LOYALTY_ENROLMENT`, ACL `loyalty`):

| Method | Path |
|---|---|
| GET | `/admin/loyalty/availability` |
| POST | `/admin/loyalty/availability` |
| POST | `/admin/loyalty/availability/:periodId/close` |
| POST | `/admin/loyalty/availability/:periodId/void` |
| POST | `/admin/loyalty/enrolments/:enrolmentId/remove` |
| GET | `/admin/loyalty/items` |
| POST | `/admin/loyalty/items/:itemId/resolve` |

Every change writes LoyaltyEvent and AuditLog with the admin, reason, time and requestId. Resolving an item never writes a stamp: stamps come only from the processor or the M4 reconciler, which re-check eligibility.

## 8. Inventory evidence

- A reservation is created only inside the join transaction. The M2 counter trigger and CHECK refuse an overcommit. Tested: 5 concurrent joins for the last unit give exactly 1 success and 4 `campaign_full` attempts, with `committedCount` = `inventoryTotal`.
- Withdrawal and administrative removal release exactly one reservation each. Fraud removal holds it until the investigation is resolved.
- A completed card's reservation cannot be released by anything: the database guard and the finalisation filter both prevent it. This is tested through an M2 finalisation.

## 9. Financial and check-in isolation (E5)

- M3 code writes only `Loyalty*` tables and `AuditLog`. This is checked statically by spec over every insert, update and delete in the M3 services.
- Spec E5 counts every subscription, payment, payout, settlement, invoice, benefit-consumption, pass-purchase, wallet, clawback and statement table before and after a full flow (join, stamps, dispute, reinstate, dispute, withdraw): no change. The check-in rows are unchanged except for the status fields the spec itself set.
- No M3 table has a foreign key to or from a check-in, subscription, payment, settlement or payout table; only Loyalty, Gym and User.
- A throwing Loyalty hook leaves both the check-in and the status change successful. This is tested with a broken database and a throwing hook.

## 10. Flags

| Flag | Default | Needs | Turns on |
|---|---|---|---|
| `LOYALTY` | off | — | umbrella |
| `LOYALTY_ENROLMENT` (new) | off | `LOYALTY` | member routes, admin availability/removal/items routes |
| `LOYALTY_STAMPS` (M1) | off | `LOYALTY` | stamp processor (hooks and `syncCheckin`) |
| `LOYALTY_CAMPAIGNS`, `LOYALTY_LIFECYCLE` (M2) | off | `LOYALTY` | unchanged |

All flags are checked in the backend. Turning any flag off never deletes or changes progress, reservations, completions or rewards; it only stops new actions.

## 11. Tests (isolated database `fitflex_ci_loyalty_m3_1218`)

- `specs/loyalty-m3-enrolment-stamps.specs.mjs`: 17 tests (E1 enrolment, capacity race, withdrawal/rejoin; E2 stamps, D-R21, availability, pause, completion and finalisation; E3 reversals through the real status service, D-R06, D-R25; admin removal and items; member isolation; E5 financial and failure isolation).
- `specs/loyalty-m3-rules-schema.specs.mjs`: 9 tests (rules, eligibility matrix, schema guards, rollback, FK isolation).
- M1/M2 specs updated for the new flag key and the M3 migration ordering. All Loyalty specs pass (§ PR body for counts).

## 12. Founder decisions D-R26..D-R30 (2026-12-20)

| Decision | How it works |
|---|---|
| **D-R26** shutdowns and first activation | Availability routes are reachable with `LOYALTY` off when `LOYALTY_AVAILABILITY_CONTROL` is on (new, off by default, opens nothing else). `POST /admin/loyalty/availability/activation` records the first official activation (audited; a correction is a new record, the latest applies). Visits before it get `before_programme_activation`. Without an official record, the first switch-on the lifecycle saw is used. With neither, the visit becomes an `uncertain_availability` item. An unrecorded switch-off after activation is a processing interruption. |
| **D-R27** re-enrolment | Unlimited after a voluntary withdrawal. A member FitFlex removed from a campaign cannot rejoin that campaign. A member with an open fraud investigation cannot join any campaign. Both see only `administrative_restriction`. Joining and leaving share 10 requests a minute per member (per server). |
| **D-R28** investigations | Targets (configurable in the service): start within 48 h, escalate after 3 days, resolve within 7 days, senior review after 14 days. `POST /admin/loyalty/items/:itemId/steps` records `investigation_started`, `escalated` and `senior_reviewed`, once each. The item list returns due dates and what is overdue. Passing a target changes nothing by itself. |
| **D-R29** restored stamps and reviews | A reinstated visit restores its stamp. A reward under review stays there until an admin decides. `expiryAfterReview` keeps the remaining validity with a 7-day minimum; the resolving route comes with M6/M8. |
| **D-R30** several campaigns | Validity at the visit is checked before joining order, so a closing campaign never takes a visit that belongs to the newer one, and a delayed visit still goes to the old one. Earliest enrolment is only the tie-breaker. |

Also fixed: a card that reaches its target only after the member left (its reservation already released) opens a `completion_without_reservation` item instead of recording a completion with nothing behind it.

## 13. Known limitations

1. Letting a cleared member back into the same campaign after a removal has no route yet (M8).
2. Request limits are kept in memory per server, like every other limiter in this backend.
3. The consent version is a draft pending Tanzanian counsel. Member copy (M5) needs native Swahili review.
4. Recovery of visits missed while the processor was off is M4.
