# FitFlex Rewards (internal name: Loyalty) — M1 foundation

Status: **built on `feat/loyalty-m1-foundation-1216`, dormant.** Nothing is enabled. No gym is enabled, and no real gym or customer data was used.
Sources: the parent repo `docs/plans/rewards-m0-assessment-2026-12-16.md` (M0 blueprint) and the owner's M0 approval with decisions D-R01..D-R16 (2026-12-16).

The customer-facing name is **FitFlex Rewards / Zawadi**. "Loyalty" is the internal name, used for code, tables, flags and routes.

M1 is backend only. It contains:

- the schema, with its database guarantees
- the pure business rules
- the flags and their middleware
- the ACL scopes
- one admin feature: deciding which gyms may run a loyalty programme

The following are **not** in M1: campaign management, enrolment, stamping, redemption, notifications, UI, and the reconciliation job.

---

## 1. What M1 changes

| Area | Change |
|---|---|
| Migration | `db/migrations/20270309090000-loyalty-foundation.cjs`: 10 new tables plus triggers. Existing tables are not altered. |
| Rules | `src/shared/loyalty-rules.mjs`: pure functions with no I/O. |
| Flags | `src/shared/feature-flags.mjs`: `LOYALTY`, `LOYALTY_STAMPS`, `LOYALTY_REDEEM`, `LOYALTY_NOTIFICATIONS`, `LOYALTY_PLATFORM_MEMBERS`, `LOYALTY_SPONSORED_MEMBERS`, plus `requireLoyalty`. All are off. |
| Service | `src/services/loyalty-enablement-service.mjs`, wired in `src/bootstrap/services.mjs`. |
| Routes | `functions/loyalty-admin.mjs`: `GET` and `PUT /admin/loyalty/gyms/:gymId/enablement`. |
| Admin ACL | New grantable scope `loyalty` in `PORTAL_ACL_SCOPES`. |
| Gym staff ACL | New scopes `loyalty_redeem` and `loyalty_manage` in `GYM_STAFF_ACL_SCOPES`. They are appended at the end and nobody is given them. |
| Specs | `specs/loyalty-rules.specs.mjs` (41), `specs/loyalty-schema.specs.mjs` (20), `specs/loyalty-admin-enablement.specs.mjs` (15). |

Nothing in check-in processing, settlement, payouts, payments, subscriptions, passes or B2B was changed. See §11.

---

## 2. Owner decisions applied

| Decision | Where it lives |
|---|---|
| D-R01: pilot is direct_sub only; other categories need platform enablement; a gym can never widen them | `effectiveCategories` = env ∩ admin per-gym allowance ∩ campaign terms. `LOYALTY_PLATFORM_MEMBERS` and `LOYALTY_SPONSORED_MEMBERS` are separate switches. The PUT refuses a category whose switch is off (422 `category_not_available`). |
| D-R02: trainer pass and trainer home are excluded | The category `trainer` is refused by the DB CHECK on enablement and terms, by the rules (`trainer_excluded`) and by the PUT validation. |
| D-R03: walk-ins use short-term direct membership, and Loyalty creates nothing | There is no Loyalty write path to Subscription, Checkin or Payment (§11). |
| D-R04: only verified QR and browser visits count by default | `DEFAULT_QUALIFYING_SOURCES` = `member_qr_by_staff`, `gym_qr_by_member`, `web_gym_qr_by_member`. `owner_manual` counts only when FitFlex sets `allowManual`. `admin_backfill` never counts (not even allowed by the DB CHECK). |
| D-R05: no retroactive stamps; judged at visit time; late processing allowed | `stampDecision` judges the enrolment period, the campaign state and the gym enablement **at `checkin.timestamp`**, from history (§10). |
| D-R06: void and reinstate handling, under_review | Reward status `under_review` with a review case table (deadline, resolution, reason). Each stamp is reversed at most once and restored at most once (DB unique). Expiry is protected while under review. A redeemed reward stays redeemed, and only an investigation is opened. |
| D-R07: one gym per campaign; one live campaign per gym | `LoyaltyCampaign.gymId` NOT NULL plus a partial unique index on live statuses. Tested under concurrency. |
| D-R08: inventory reservations | §4. |
| D-R09/D-R10: notifications, privacy, data minimisation | Only a flag in M1 (`LOYALTY_NOTIFICATIONS`). Enrolment stores `consentVersion` and holds no health or activity data. The privacy review is still open (§14). |
| D-R11: owners and managers manage; staff only redeem | `loyalty_manage` and `loyalty_redeem` scopes plus the `CAPABILITIES` map (§9). |
| D-R12: contribution margin deferred | Not modelled. `estimatedCostTzs` is a partner's estimate for reporting only, never a payable. |
| D-R13: FitFlex approval before activation; material changes re-approved; members keep their terms | Only `admin` may move `pending_approval → scheduled`. Terms are versioned and frozen once submitted. Each enrolment records its `termsId`. `materialChanges` lists the fields that need re-approval. |
| D-R14: legal, privacy and consent issues documented and resolved before a live pilot | §14. |
| D-R15: partner-funded in-kind rewards only | `fundedBy = 'partner'` CHECK and `rewardType = 'in_kind'` CHECK. The rules refuse cash, guest passes and anything else. |
| D-R16: technical pilot 1–3 gyms | No gym is enabled. Enabling is an admin act with a reason, recorded in history and the audit log. |

---

## 3. Tables, and the six versus seven count

The M0 blueprint's summary said "six tables" while its entity list named seven. **The final design has ten.** Each addition traces to a specific approval point:

| Table | Why | Kind |
|---|---|---|
| `LoyaltyGymEnablement` | FitFlex's switch and category ceiling per gym (D-R01, D-R16) | current state |
| `LoyaltyCampaign` | one programme at one gym; status, window, inventory, committed counter | current state |
| `LoyaltyCampaignTerms` | **added.** Versioned terms, frozen once submitted. Approval and re-approval of material changes; members keep the version they joined under (D-R13) | versioned |
| `LoyaltyEnrolment` | one row per participation **period**. Rejoining makes a new row, so "enrolled at time T" is answerable (§3.2) | periods |
| `LoyaltyReward` | one row per enrolment. It is the inventory **reservation**, and later becomes the reward (D-R08) | current state |
| `LoyaltyRewardReview` | **added.** Review cases with a deadline and a resolution (D-R06.8) | case |
| `LoyaltyStampEntry` | stamp ledger: earn, reverse, restore, adjust | append-only |
| `LoyaltyRedemptionAttempt` | every code check, successful or not (fraud evidence, rate limits) | append-only |
| `LoyaltyEvent` | **added.** Every state change of enablement, campaign, terms, enrolment, reward and review: the source for "what was true at time T" (§3.2) | append-only |
| `LoyaltyReconcileRun` | **added.** A record of each reconciliation or replay run (§3.3). The job itself is not built in M1 | log |

Relationships:

- Campaign → Gym (RESTRICT).
- Terms, Enrolment, Reward and StampEntry → Campaign (RESTRICT).
- Enrolment → Terms.
- Reward → Enrolment (unique, so one reservation per enrolment).
- Review and RedemptionAttempt → Reward.
- StampEntry → Enrolment and Terms, and self-references for reverse and restore.
- `userId` → User uses SET NULL, so account deletion anonymises the row (the only update the append-only ledger accepts).
- `checkinId` is deliberately **not** a foreign key. The ledger must never block check-in maintenance; it stores the check-in status it saw (`checkinStatusSeen`).

Every Loyalty foreign key points only to Gym, User or another Loyalty table. A spec asserts this.

---

## 4. Inventory model (D-R08)

**The reward row is the reservation.** Enrolling inserts a `LoyaltyReward` row in status `reserved` in the same transaction, M2 onward. A database trigger keeps `LoyaltyCampaign.committedCount` equal to the number of rewards in `reserved`, `issued`, `under_review` or `redeemed`. A CHECK enforces `0 ≤ committedCount ≤ inventoryTotal`.

- **Concurrency.** Every reservation updates the campaign row, so concurrent reservations serialise on that row lock. The one that would exceed the total fails the CHECK and is refused. Tested: 12 members racing for 5 places gives exactly 5.
- **Capacity full.** New enrolments are refused. Existing participants keep their reservation.
- **Raising inventory** is always allowed, up to 100,000.
- **Lowering inventory** is allowed down to exactly the committed count, never below it (CHECK; rules `checkInventoryChange`). Existing commitments always stand.
- **Release.** `reserved → released` happens on withdrawal, removal, campaign end or cancellation (`RELEASE_REASONS`) and frees the place.
- **Expired and voided** rewards also free their place.
- **Redeemed** stays committed forever. Its place never comes back.
- **Monthly limits.** Not used. The simpler campaign-wide model was chosen, as the owner preferred. The rules expose EAT month boundaries if a later milestone adds a monthly view.
- **Direct writes** to `committedCount` are refused by trigger, and new campaigns must start at 0.
- **Reporting buckets** (`inventoryBreakdown`): total, available, committed, reserved (still collecting), issued and outstanding, under review, redeemed, released, expired, voided. The result also reports whether the invariant holds and whether the counter matches a recount.

Invariants:

1. `committedCount = |rewards in COMMITTED|` (trigger).
2. `committedCount ≤ inventoryTotal` (CHECK).
3. At most one reward per enrolment (unique).
4. At most one committed reward per member per campaign (partial unique).
5. Once a reward reaches `redeemed` it cannot leave it (graph).

---

## 5. State machines

> **Changed in M2 (2026-12-17):** a campaign that ran now ends through `closing` and is finalised only after reconciliation. See `docs/loyalty-m2-campaign-management.md` §5 and §9. The campaign graph below is the M1 version.

Each one is enforced by a trigger and mirrored in `loyalty-rules.mjs`. A spec asserts the two are identical. New rows must start in the first status.

**Campaign.** Who may make each move:

```
draft ──submit (owner/manager)──▶ pending_approval ──approve (ADMIN only)──▶ scheduled ──start (system)──▶ active
  │                                 │  └─withdraw/reject─▶ draft                     │                      │
  └─cancel                          └─cancel                                         ├─pause                ├─pause ─▶ paused ─resume─▶ active
                                                                                     └─cancel               ├─complete (system) ─▶ completed
                                                                                                             └─cancel ─▶ cancelled
paused ─complete (system)─▶ completed;  paused ─cancel─▶ cancelled
```

- Paused requires `holdBy` (owner, admin or system), and only paused carries it (CHECK).
- An **admin hold** is lifted only by an admin.
- A **system hold** (gym became ineligible, programme disabled) is lifted by the system or an admin.
- The partner lifts only their own pause.
- `completed` and `cancelled` are final.

**Terms:** `draft → pending_approval → approved | rejected`. `draft | pending_approval → withdrawn`. `approved → superseded`. The content is frozen after draft. Only a draft can be deleted. There is at most one open version (draft or pending) and one approved version per campaign. Approved and rejected need a decider and a time.

**Enrolment:** `active → left (member) | removed (admin) | ended (system)`. None of these can be undone. Rejoining creates a new row.

**Reward:**

```
reserved ─issue (system)──▶ issued ─redeem (owner/manager/staff)──▶ redeemed   (final)
   │                          ├─stamp reversed, short (system) or admin──▶ under_review ─resolve (admin)─▶ issued | voided
   └─release──▶ released      ├─expire (system)──▶ expired
                              └─void (admin)──▶ voided
```

`under_review` cannot be redeemed, expired or released.

**Review:** `open → resolved` (admin), never reopened. At most one open review per reward. Resolution needs a resolution, a person, a time and a reason of at least 3 characters.

**Redemption attempts** are append-only evidence. Outcomes: redeemed, wrong_gym, expired_code, expired_reward, already_redeemed, under_review, not_issued, not_found, rate_limited, disabled.

---

## 6. Admin gym enablement API

Both routes answer **404 `feature_disabled` before sign-in while `LOYALTY` is off.** They need an admin with ACL `loyalty`; super-admins pass. Gym owners, gym staff (even with `loyalty_manage`) and members get 403.

### `GET /admin/loyalty/gyms/:gymId/enablement`

```json
{ "gymId": "...", "gymName": "...", "enabled": false, "stampsEnabled": false, "allowedCategories": [],
  "version": 0, "updatedAt": null, "updatedBy": null, "reason": null,
  "platformCategories": ["direct"],
  "history": [{ "at": "...", "from": null, "to": "enabled", "actorId": "...", "reason": "...", "data": { "enabled": true, "stampsEnabled": true, "allowedCategories": ["direct"] } }] }
```

A gym with no record is off, at version 0. `platformCategories` is what the env switches let FitFlex allow right now. `history` holds the latest 20 changes. Unknown gym: 404 `gym_not_found`.

### `PUT /admin/loyalty/gyms/:gymId/enablement`

Body: `{ enabled: boolean, stampsEnabled?: boolean (default true), allowedCategories?: ["direct"|"platform_pass"|"sponsored"] (default ["direct"]), reason: 3–500 chars, expectedVersion?: integer }`

| Answer | When |
|---|---|
| 200 + the view | changed; `version` +1; one `LoyaltyEvent` and one `AuditLog` row (`loyalty.gym_enablement_changed`, with before and after) written in the same transaction |
| 200 + `unchanged: true` | an identical request; nothing is written |
| 422 `validation_failed` + `fields` | bad `enabled`, `stampsEnabled`, categories, `trainer` (`trainer_excluded`), reason or expectedVersion |
| 422 `category_not_available` + `categories` | `platform_pass` or `sponsored` while its env switch is off |
| 409 `gym_not_eligible` + `code` | **turning on** a gym the gym gate refuses for check-ins (directory-only, suspended, closed, KYC). Turning off is always allowed. |
| 409 `version_conflict` (+ `version`) | `expectedVersion` is stale, or two first-time enables raced |
| 404 `gym_not_found`; 503 `loyalty_unavailable` | |

Unknown body fields are ignored. No client value can turn a flag or a category on.

Turning a gym off or pausing its stamps touches no campaign, enrolment, stamp or reward. None exist before M2, and later milestones follow §8.

---

## 7. Flags and precedence

All flags are **off unless set** in the server environment. Clients and partners cannot set them.

| Flag | Needs | Off means |
|---|---|---|
| `LOYALTY` | – | every Loyalty route answers 404 `feature_disabled` before sign-in; nothing reads or writes Loyalty tables |
| `LOYALTY_STAMPS` | LOYALTY | **processing paused.** No stamp is written. Visits are judged later as of their own time (`processing_paused`, `retry: true`). Earned stamps and rewards are untouched. |
| `LOYALTY_REDEEM` | LOYALTY | no redemption. Rewards stay listed and keep their expiry. |
| `LOYALTY_NOTIFICATIONS` | LOYALTY | no Loyalty notices |
| `LOYALTY_PLATFORM_MEMBERS` | LOYALTY | FitFlex cannot allow `platform_pass` at any gym |
| `LOYALTY_SPONSORED_MEMBERS` | LOYALTY | FitFlex cannot allow `sponsored` (company or insurer, b2b_benefit) at any gym |

**Sponsored has its own flag.** Platform-pass visits and sponsored visits have different funders and different settlement paths (`platform_pass`, `roaming_topup` versus `b2b_benefit`). Enabling one must not silently enable the other.

Precedence for a category: **env switch AND admin's per-gym `allowedCategories` AND the campaign terms' `eligibleCategories`.** `direct` has no env switch beyond `LOYALTY`. `trainer` is never allowed.

Precedence for stamping a visit: the `LOYALTY` and `LOYALTY_STAMPS` flags (processing), then at the visit time the gym being enabled with `stampsEnabled`, then the campaign being active, then the member being enrolled, then the source, the category and the daily cap.

The env `LOYALTY_STAMPS` (processing paused, catch up later) is **different** from the admin's per-gym `stampsEnabled: false` (the programme collected nothing in that period, which is never backfilled).

---

## 8. Existing rewards under each switch (§3.4)

No switch deletes or silently invalidates an earned entitlement.

| Situation | Earned stamps | Issued reward | Reserved place | New stamps | Redemption |
|---|---|---|---|---|---|
| Campaign paused (owner, admin or system) | kept | kept; its expiry clock runs | kept | none for visits during the pause | allowed (if `LOYALTY_REDEEM`) |
| Campaign completed (end date) | kept | kept until its own `expiresAt` | released (`campaign_ended`) | none | allowed until expiry |
| Campaign cancelled | kept | kept until its own `expiresAt` | released (`campaign_cancelled`) | none | allowed until expiry |
| Partner suspended (admin hold on campaigns; gym gate refuses) | kept | kept | kept | none (gym not eligible) | **policy for M6**: proposed allowed, because the partner owes members what they earned; owner to confirm (§14) |
| Gym's `stampsEnabled` turned off by admin | kept | kept | kept | none for visits in that period, ever | allowed |
| Gym disabled by admin | kept | kept | kept | none | allowed (proposed; owner to confirm with the row above) |
| `LOYALTY_STAMPS` off | kept | kept | kept | paused; caught up later as of the visit time | unaffected |
| `LOYALTY_REDEEM` off | kept | kept; **expiry still runs** (proposed: the M6 expiry job skips while redemption is off; owner to confirm) | kept | unaffected | refused (`redemption_disabled`) |
| `LOYALTY` off | kept (no reads) | kept | kept | none | none |
| Reward under review | – | blocked; cannot expire | – | – | refused (`under_review`) |

**Expiry protection during a review.** When a review returns the reward to `issued`, it keeps the time it had left when the review opened, counted from the resolution. The minimum is 7 days (`expiryAfterReview`). The review deadline defaults to 14 days (`reviewDeadline`).

---

## 9. Permissions (D-R11)

| Role | How | May |
|---|---|---|
| FitFlex admin | ACL `loyalty` (super-admins pass) | enable gyms (M1); approve campaigns, suspend, adjust stamps, resolve reviews (later) |
| Gym owner | `gym_operator` | manage campaigns and inventory, view reports and minimal participant data, redeem, cancel |
| Programme manager | `gym_staff` + `loyalty_manage` | as the owner, except cancel |
| Front-desk staff | `gym_staff` + `loyalty_redeem` | redeem only, seeing only what fulfilment needs |
| Member | `member` | join, leave, view their own card |

**Backward compatible.** The two staff scopes are appended to `GYM_STAFF_ACL_SCOPES`. No existing staff member, invitation or owner record is changed. Existing staff therefore have **no** Loyalty access until an owner grants it, and every existing scope works exactly as before (spec). `loyalty_redeem` does not imply `loyalty_manage`. The admin scope is `loyalty`, separate from the existing `rewards` (the challenge-reward queue).

---

## 10. Historical eligibility and reconciliation (§3.2, §3.3)

A single mutable `joinedAt` cannot answer "was this member enrolled, under which terms, with the campaign active and the gym enabled, **when they visited**?". M1 stores what is needed:

- **Enrolment periods.** One `LoyaltyEnrolment` row per period, with `joinedAt` and `endedAt` (`enrolmentAt`).
- **Campaign activation and pause history.** `LoyaltyEvent` rows for the campaign (`campaignActiveAt` = in window AND state `active` at T).
- **Gym enablement periods.** `LoyaltyEvent` rows with the full snapshot (`enablementAt` = enabled, stampsEnabled and categories at T).
- **Terms in force for a member.** `LoyaltyEnrolment.termsId`, immutable once submitted.
- **Category at the visit.** Derived from the **check-in row's** `subscriptionType`, which belongs to the visit, not from the member's current pass.

**Reconciliation design** (the job is a later milestone; the schema is in M1):

- It rebuilds **per campaign over the whole campaign window**, not a 48-hour lookback.
- It is keyed idempotently by check-in. Each earn is unique per (campaign, check-in), each reverse per earn, each restore per reverse.
- It compares each check-in's current status with the last status the ledger saw (`checkinStatusSeen`). That handles:
  - late voids
  - disputes resolved weeks later
  - reinstatements
  - downtime
  - replays
  - enablement changes recorded in history
- Every run (scheduled or admin replay) is recorded in `LoyaltyReconcileRun` with its window, counts and outcome.

**Daily cap.** One stamp per enrolment per EAT day. It is enforced by the rules (`liveEarnDaysOf`, `stampDecision`) on top of the check-in index `checkin_one_visit_per_day_uq`. The migration warns if that index is missing. A database-level daily unique was rejected on purpose: a voided visit must free its day.

**EAT.** Every day and month boundary is Africa/Dar_es_Salaam (UTC+3, no DST): `eatDay`, `eatMonth`, `eatDayBounds`, `eatMonthBounds`. Check-ins already carry `businessDate` in EAT.

---

## 11. Financial isolation (§3.5)

Loyalty never:

- creates a subscription
- grants access
- creates or changes a check-in
- creates a payable visit
- triggers a payout
- changes settlement
- creates a payment or charge
- changes an entitlement

Evidence:

- **Schema.** Every Loyalty foreign key points only to `Gym`, `User` or Loyalty tables. No Loyalty trigger sits on a non-Loyalty table. Both are asserted by spec.
- **Behaviour.** A spec writes every kind of Loyalty row, including a redeemed reward, and asserts the row counts of `Checkin`, `Subscription`, `GymSettlement`, `GymSettlementLine`, `SettlementVisit`, `GymPayout`, `B2BBenefitConsumption` and `PartnerInvoice` are unchanged.
- **Code.**
  - A spec asserts that Loyalty source files write only `Loyalty*` tables and `AuditLog`, name no check-in, money or settlement table, and import no check-in, payment or settlement module.
  - It also asserts the only non-Loyalty files mentioning Loyalty are the four registration points: flags, services wiring, and the two ACL lists.
  - **No check-in hook is wired in M1.**
- **Settlement.** `SETTLEABLE_SUBSCRIPTION_TYPES` is still exactly `platform_pass` and `b2b_benefit`, and the pilot category (`direct_sub`) is never settleable (spec).
- **Reuse.** The Events reward ledger (`RewardLedgerEntry` and related tables) is not reused and not touched. Only its patterns are copied.

---

## 12. Migration and rollback

- **Up.** Creates 10 tables, their CHECKs, partial unique indexes and triggers. It alters no existing table. It warns, without failing, if `checkin_one_visit_per_day_uq` is missing.
- **Down.** **Fails closed** if any Loyalty table has a row (`loyalty-foundation down fails closed: …`), so a rollback never drops history. When all tables are empty, it drops the tables and every `loyalty_*` function.
- **Verified.**
  - On a fresh isolated CI database: up → down → up.
  - Inside a rolled-back transaction in spec: drop, then recreate.
  - With a row present: down is refused.

---

## 13. Tests

| Spec | Tests | Covers |
|---|---|---|
| `loyalty-rules.specs.mjs` | 41 | flags and precedence, `requireLoyalty`, category derivation, platform and sponsored exclusion, sources (manual and backfill excluded), graph parity with the migration, actor rules and holds, `redeemable` / `expirable` under each switch, history (`stateAt`, `enablementAt`, enrolment periods), stamp eligibility (verified sources, trainer, check-in status, wrong gym, no retroactive stamps, window boundaries, pause history, enablement at visit time, processing paused, daily cap), ledger views, reversal → review, resolutions, expiry protection, terms validation, material changes, inventory buckets and changes, EAT day, month and year boundaries, roles and capabilities, staff scopes, settlement types |
| `loyalty-schema.specs.mjs` | 20 | migration down/up and fail-closed, append-only plus anonymisation, ledger uniqueness and shape, one live campaign per gym (and under concurrency), campaign, terms, enrolment, reward and review graphs, enrolment under concurrency, inventory counting, capacity, release, redeemed never returns, direct counter writes refused, 12 members racing for 5 places, one reward per member, reward cannot change campaign, gym enablement CHECKs, cross-gym isolation, financial isolation |
| `loyalty-admin-enablement.specs.mjs` | 15 | flag off (404 before sign-in), sub-flags without the umbrella, 401 and 403 for member, owner, staff and scopeless admin, super-admin, GET default, enable plus history plus audit, change, pause, disable, identical request, category switches, trainer, validation, gym gate (suspended), optimistic concurrency and a first-enable race, cross-gym, client config ignored, staff scope backward compatibility, code-level financial boundary |

---

## 14. Open items before any live pilot (D-R14)

None of these block dormant backend work. All of them block a live pilot.

1. **Legal and consent.**
   - Programme terms template.
   - Enrolment disclosure of what is shared with the gym (D-R10).
   - Partner agreement clause: the partner funds and fulfils in-kind rewards, and FitFlex is not liable for fulfilment.
   - Consumer-protection wording for expiry.
   - Tanzanian counsel review, which is still pending for all FitFlex legal texts.
   - `consentVersion` is stored per enrolment, and its value is to be fixed once the text exists.
2. **Privacy review.**
   - Which participant fields owners, managers and staff see.
   - Retention of the ledger after account deletion (it is anonymised, not deleted).
   - Notification content.
3. **Policy confirmations proposed above (§8).**
   - Redemption while a partner is suspended or a gym is disabled.
   - Whether reward expiry pauses while `LOYALTY_REDEEM` is off.
4. **Swahili.** All member- and partner-facing strings arrive with the M2+ UI. Placeholders are marked `[SW-PENDING]` for native review. No Swahili was generated.
5. **Contribution margin** (D-R12) is deferred. 25% is a hypothesis, not a constant anywhere.
6. **Daily-cap index.** `checkin_one_visit_per_day_uq` was skipped on databases that had duplicate visits. The rules enforce the cap anyway, but the live index state should be checked before stamping goes live.

---

## 15. Proposed M2 scope (needs approval)

**Campaign management, backend only, dormant.**

- **Owner and manager.** Create, edit and submit a draft campaign and its terms (with `validateTerms`); withdraw; pause and resume their own pause; raise inventory; cancel (owner).
- **Admin.**
  - The approval queue: approve, which schedules the campaign, or reject with a reason.
  - Suspend and lift.
  - Material-change re-approval through new terms versions.
- **System.** A lifecycle job: scheduled → active at `startsAt`, active or paused → completed at `endsAt` with reservation release, as LoyaltyEvent history.
- **Records and limits.** Every change gets LoyaltyEvent and AuditLog rows, with the same flag, ACL and gym gate pattern as M1.

Enrolment, the stamp processor and its check-in hook, redemption, notifications and UI remain later milestones.
