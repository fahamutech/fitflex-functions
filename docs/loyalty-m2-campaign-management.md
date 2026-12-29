# FitFlex Rewards (Loyalty) · M2 — campaign management, approval and lifecycle

Owner instructions of 2026-12-17 (M2, founder decisions D-R17 to D-R20, plus D-R01 to D-R16 from M1).
Backend only. Everything is **dormant**: the routes answer `404 feature_disabled` unless `LOYALTY` and `LOYALTY_CAMPAIGNS` are on. The processor runs only when `LOYALTY_LIFECYCLE` is also on, and only when called. Since 2026-12-27 an hourly job calls it, only while `LOYALTY_LIFECYCLE_JOB` is on (off by default): `docs/loyalty-rollout.md`.

M1 is described in `docs/loyalty-m1-foundation.md`. Where the two differ, this document wins. The campaign state machine changed (§5).

## 1. What changed

| Area | Change |
|---|---|
| Migration | `db/migrations/20270317090000-loyalty-campaign-management.cjs` (details in §3) |
| Rules | `src/shared/loyalty-rules.mjs`: new campaign graph (`closing`); hold kinds and the redemption policy (D-R18); `protectedExpiry` (D-R17); `finalisationReady` (D-R19); `enrolmentActivity` (D-R20); `platformAt` and visit-time eligibility; `CHANGE_POLICY`; stricter `validateTerms` |
| Services | `src/services/loyalty-campaign-service.mjs` handles partner and admin operations. `src/services/loyalty-lifecycle-service.mjs` is the processor |
| Routes | `functions/loyalty-campaigns.mjs` holds the partner routes (14). `functions/loyalty-admin.mjs` gains the admin routes (9) and the processor run |
| Flags | `LOYALTY_CAMPAIGNS` and `LOYALTY_LIFECYCLE` are both off by default and both need `LOYALTY` |
| Wiring | `src/bootstrap/services.mjs` creates the two services |
| Specs | `specs/loyalty-m2-rules`, `loyalty-m2-schema` and `loyalty-m2-campaigns` (`.specs.mjs`). Three M1 specs were updated where M2 changed what they assert (§13) |

Nothing outside Loyalty calls into it. No check-in, subscription, payment, payout, settlement, B2B or invoice code was changed. `src/auth/*` was not changed: the routes reuse `requireAuth`, `requireAcl`, `requireGymAccess` and `effectiveOperator` as they are.

## 2. M1 follow-ups

**Daily stamp integrity.** Loyalty enforces one live stamp per member, gym and EAT business date on its own, without relying on `checkin_one_visit_per_day_uq`. It is also safe under concurrency.

- `LoyaltyStampDayClaim` is kept by an `AFTER INSERT` trigger on the stamp ledger:
  - an `earn` writes an active claim;
  - a `reverse` deactivates the claim of the earn it follows;
  - a `restore` reactivates it.
- A partial unique index on `(userId, gymId, businessDate) WHERE active` makes the second concurrent earn, or a restore onto a day that is already taken, fail inside the same statement. The ledger row is then not written either.
- Claims cannot be written directly.
- Specs prove this with six concurrent inserts, with reverse/restore, and with the check-in index dropped (inside a rolled-back transaction).

**Historical eligibility.** `stampDecision` now accepts `platformEvents` and judges eligibility at the visit time. It keeps these cases apart:

| Reason | Meaning | Later? |
|---|---|---|
| `processing_paused` | `LOYALTY_STAMPS` is off **now** | retried when processing resumes |
| `programme_off_at_visit` | `LOYALTY` was off at the visit | never |
| `stamps_paused_at_visit` | the gym's stamping was off (admin enablement) | never |
| `campaign_not_active_at_visit` | the partner paused, or the visit fell outside the window or after the cut-off | never |
| `gym_restricted_at_visit` | a FitFlex or system hold on the campaign (partner restricted or suspended) | never |
| `category_not_eligible` | the member's category was not allowed then (env switch at the visit, gym allowance or terms) | never |

- Pausing stamp processing alone never disqualifies a visit; only the processing time differs.
- Suspended or closed gyms take no check-in at all (check-in service, R-05), so there is no visit to judge.
- Platform history is written by the processor as `platform` LoyaltyEvents whenever it sees the switches change.
- **Deferred to M3/M4:** while `LOYALTY` itself is off, the processor does not run, so an off-period is not recorded automatically. M3 must add an operator-recorded platform-state entry or equivalent (§16).

## 3. Database changes and rollback

`20270317090000-loyalty-campaign-management.cjs`:

- **`LoyaltyCampaign`**
  - adds `holdKind`, `attendanceCutoffAt`, `finalisedAt`, `finaliseRunId` and the status `closing`;
  - CHECKs:
    - a pause always has a kind;
    - `voluntary` is the owner's kind;
    - a closing campaign has a cut-off and an end reason;
    - finalised means completed or cancelled with a run.
  - `loyalty_campaign_guard`:
    - the gym never changes;
    - `startsAt` is fixed once submitted;
    - `endsAt` only rises, and not after the campaign ends;
    - inventory only rises once submitted;
    - the cut-off is fixed once set;
    - a scheduled campaign with reservations is cancelled only through closing;
    - **closing → completed/cancelled needs a finished, finalisable `LoyaltyReconcileRun` of that campaign, covering `[startsAt, attendanceCutoffAt]` and started after the cut-off**;
    - completed/cancelled must match the end reason.
  - It also defaults `holdKind` from `holdBy` for M1-style writers.
- **`LoyaltyCampaignTerms`** adds `submittedBy` and `proposedEndsAt`, plus CHECK `self_approval`: the decider is neither the creator nor the submitter.
- **`LoyaltyReward`** adds `originalExpiresAt`, set from the first expiry and never changed after. A reservation released with a `campaign_*` reason needs the campaign to be finalised.
- **`LoyaltyReconcileRun`** adds `finalisable` and `openItems`. `finalisable` requires `finished` and no open items.
- **`LoyaltyEvent`** adds `termsId`, `requestId` and an index on `(campaignId, at)`. New entity types: `interruption`, `platform`, `lifecycle`.
- **New tables:**
  - `LoyaltyStampDayClaim`
  - `LoyaltyRedemptionInterruption`: periods by scope (global / gym / campaign / reward) and cause. One open period per scope and cause. A closed period never changes and none is ever deleted.
  - `LoyaltyRewardExpiryAdjustment`: append-only, unique per (reward, basisKey).
  - `LoyaltyEnrolmentAttempt`: append-only, records outcomes including `capacity_full`.

**Backward compatibility.** M1 code paths keep working:

- an M1 pause gets a default kind;
- the first expiry fills `originalExpiresAt`;
- `stampDecision` without `platformEvents` behaves as before.

**Rollback.**

- `down` **fails closed** while any campaign-level Loyalty row, or any M2-only event, exists.
- On an empty schema it drops the four tables and the new columns, constraints, triggers and functions, and restores the M1 campaign graph and terms guard exactly.
- Verified in a rolled-back transaction (spec) and with `knex migrate:rollback` / `migrate:latest` on the isolated DB.

## 4. API endpoint inventory

Partner routes: `/owner/loyalty/gyms/:gymId/campaigns`. Guards: `requireLoyalty` → `requireLoyaltyCampaigns` → `requireAuth(gym_operator, gym_staff)` → `requireGymAccess('loyalty_manage')`. The service then checks that the gym is in the caller's gym list. Another gym's campaign answers 404.

| Method | Path | Operation |
|---|---|---|
| GET | `…/campaigns` | list (`?status=`) |
| POST | `…/campaigns` | create draft (201) |
| GET | `…/campaigns/:id` | detail, all terms versions, inventory |
| PUT | `…/campaigns/:id/draft` | edit the open draft (new campaign or revision) |
| POST | `…/campaigns/:id/validate` | dry-run validation |
| POST | `…/campaigns/:id/submit` | submit for approval |
| POST | `…/campaigns/:id/withdraw` | withdraw pending terms |
| POST | `…/campaigns/:id/revisions` | create revised terms (201) |
| POST | `…/campaigns/:id/pause` | voluntary pause |
| POST | `…/campaigns/:id/resume` | resume own pause |
| POST | `…/campaigns/:id/inventory` | increase inventory |
| POST | `…/campaigns/:id/cancel` | cancel (owner only) |
| GET | `…/campaigns/:id/history` | full history |
| GET | `…/campaigns/:id/inventory` | inventory breakdown and D-R20 figures |

Admin routes: `requireLoyalty` → `requireLoyaltyCampaigns` → `requireAuth(admin)` → `requireAcl('loyalty')`.

| Method | Path | Operation |
|---|---|---|
| GET | `/admin/loyalty/campaigns` | queue (`?queue=true`), search (`?q=`), filter (`status`, `gymId`), pagination |
| GET | `/admin/loyalty/campaigns/:id` | detail with historical terms |
| POST | `…/:id/approve` | approve (self-approval refused) |
| POST | `…/:id/reject` | reject (reason required) |
| POST | `…/:id/suspend` | FitFlex hold with `holdKind` |
| POST | `…/:id/lift-suspension` | lift FitFlex or system hold |
| POST | `…/:id/cancel` | cancel |
| GET | `…/:id/history` | history |
| GET | `/admin/loyalty/commitments` | outstanding commitments |
| POST | `/admin/loyalty/lifecycle/run` | run the processor once (needs `LOYALTY_LIFECYCLE`; only `LOYALTY` is checked before sign-in) |

Every write takes `version` (optimistic lock; `409 version_conflict`). An `x-request-id` header, when given, is stored on the event and the audit row. Errors are `{ error, …details }`. Unexpected failures answer `503 loyalty_unavailable`.

## 5. Status transitions

```
draft ──submit──▶ pending_approval ──approve (admin)──▶ scheduled ──start (system)──▶ active
  ▲   ◀─withdraw / reject (terms rejected; shown "rejected")─┘           │  ▲            │  ▲
  │                                                                       pause│  │resume      pause│  │resume / lift
  ├─cancel▶ cancelled ◀─cancel (nothing committed)── scheduled           ▼  │            ▼  │
  │                                                                        paused ◀────────┘
pending_approval ─cancel▶ cancelled
scheduled | active | paused ──end reached (system) / cancel with commitments (owner, admin)──▶ closing
closing ──(system, finished + finalisable reconciliation run covering the window)──▶ completed | cancelled
```

- **Rejected** is `draft` with the latest decided terms `rejected` (`displayStatus: "rejected"`). It is not a new campaign status, because the terms table already records the decision.
- **Closing** is the pending-finalisation state (D-R19). It is not "live": the gym may start a new campaign while an old one closes.

## 6. Approval and reapproval matrix

Every revision needs FitFlex approval. "Material" changes are flagged to the reviewer. Members who already joined keep the terms version they joined under (`LoyaltyEnrolment.termsId`), so no change ever applies backwards. Revisions apply to future enrolments.

| Change | Treatment | Material |
|---|---|---|
| Reward type | never (in_kind only, D-R15) | — |
| Reward name or description | revision | yes |
| Reward image | revision | no |
| Campaign name or description | revision | no |
| Required visits | revision | yes |
| Start date | never once submitted | — |
| End date | revision; extend only, applied on approval; never shortened (cancel instead) | yes |
| Eligible categories | revision, within the gym's allowance | yes |
| Verification sources | revision; manual is refused | yes |
| Reward validity | revision | yes |
| Terms and conditions | revision | yes |
| Estimated partner cost | revision | yes |
| Visibility | revision | no |
| Inventory | direct operation, increase only, never below committed | — |
| Gym | never (one gym per campaign) | — |

A pending revision never changes the running campaign. A rejected revision leaves it exactly as it was.

## 7. Actor permission matrix

| Operation | Owner | Manager (`loyalty_manage`) | Staff (`loyalty_redeem`) | Other staff | Admin (`loyalty`) | System |
|---|---|---|---|---|---|---|
| List, detail, history, inventory | ✓ own gyms | ✓ own gym | ✗ 403 | ✗ 403 | ✓ (admin routes) | — |
| Create, edit draft, validate, submit, withdraw, revise | ✓ | ✓ | ✗ | ✗ | — | — |
| Pause, resume own pause | ✓ | ✓ | ✗ | ✗ | — | — |
| Increase inventory | ✓ | ✓ | ✗ | ✗ | — | — |
| Cancel | ✓ | ✗ 403 | ✗ | ✗ | ✓ | — |
| Approve or reject | ✗ | ✗ | ✗ | ✗ | ✓ (not if connected to the gym or author) | — |
| Suspend or lift FitFlex hold | ✗ | ✗ | ✗ | ✗ | ✓ | — |
| Activate, close, finalise, restrict | — | — | — | — | — | ✓ |

**Self-approval.** The approver is refused if they, or any account of the same person (`User.personId`), created or submitted the terms, holds the gym in `gymId` or `gymIds`, or has an active `OrgMembership` at the gym. The database CHECK backs up the author part.

## 8. Inventory rules

- Inventory is campaign-wide, with no monthly reset.
- `committed` = reserved + issued + under review + redeemed. It is maintained by the M1 trigger and serialised on the campaign row lock.
- `available` = total − committed.
- Inventory can only be increased, and never below `committed` (service and database).
- Issued rewards survive completion and cancellation. Under-review rewards are protected. A redeemed reward is never available again.
- Only finalisation releases unused reservations (`campaign_ended` or `campaign_cancelled`), and only after reconciliation (§9).
- The breakdown reports total, available, reserved, issued, under review, redeemed, released, expired, voided and utilisation. It also reports these D-R20 figures:
  - enrolment attempts
  - capacity refusals
  - zero-stamp enrolments
  - average days to first stamp
  - inactive enrolments
  - `inactivityForfeiture: "none"`
- Concurrent increases: one wins, the other gets `version_conflict`.

## 9. Finalisation safeguards (D-R19)

1. When the end date passes, the processor moves the campaign to `closing` with **cut-off = `endsAt`**, even if it runs days late. A cancellation sets cut-off = the moment of cancelling.
2. Attendance after the cut-off never counts (`campaignActiveAt`). Attendance before it still counts when processed later. Example: the 10th visit at 23:55 EAT, campaign ends at midnight, processed at 00:15 — the visit counts (spec).
3. Reservations stay in place while closing.
4. Finalisation needs a `LoyaltyReconcileRun` of the campaign that is `finished`, `finalisable` (no open items), covers `[startsAt, cut-off]` and **started after the cut-off**. The database enforces this, not only the service.
5. Only then is the campaign completed or cancelled, unused reservations released, and active enrolments ended, all in one transaction.
6. Repeated and concurrent runs finalise once (row lock, status re-check, spec).
7. After long downtime one run does everything due, in order: close, activate, restrict, finalise. A campaign whose whole window passed during downtime closes without being activated.
8. **Until M3/M4 builds the reconciliation processor, no run can be finalisable, so no campaign is finalised and no reservation is released.**

## 10. Redemption interruptions and expiry protection (D-R17, D-R18)

**Hold kinds and redemption of already-issued rewards** (`HOLD_REDEMPTION`):

| Kind | Who | Redemption |
|---|---|---|
| `voluntary` | partner | allowed |
| `commercial_restriction` | FitFlex or system (gym fails the gate or is disabled) | blocked * |
| `admin_suspension` | FitFlex | blocked * |
| `suspected_fraud` | FitFlex | blocked |
| `safety_compliance` | FitFlex | blocked |
| `permanent_closure` | FitFlex; cannot be lifted (cancel instead) | blocked |

\* The instructions do not say. The safer reading is used; see §17.

**Interruption periods.**

- A blocking hold opens an interruption (scope `campaign`). Lifting the hold closes it.
- The redeem switch turning off opens a `global` interruption, recorded by the processor.

**Expiry rule.** `protectedExpiry` is a pure, deterministic function of the reward's **original** expiry and the merged interruption periods:

- Overlaps are merged, so the same period never extends a reward twice.
- After each period the member gets the time they had left when it began, and **at least 7 days**.
- A reward that had already expired before a period began is not restored.
- Time before issue does not count.
- While a period is open the reward cannot expire.
- Each applied change is recorded in `LoyaltyRewardExpiryAdjustment` with its basis. The table is unique per (reward, basisKey) and append-only. `originalExpiresAt` is kept.

Blocking never moves the cost of a reward to FitFlex (no FitFlex liability is created anywhere). Applying expiry adjustments to live rewards is M6.

## 11. Flags

| Flag | Default | Effect |
|---|---|---|
| `LOYALTY` | off | umbrella |
| `LOYALTY_CAMPAIGNS` | off | M2 partner and admin campaign routes |
| `LOYALTY_LIFECYCLE` | off | processor run route; the hourly job also needs `LOYALTY_LIFECYCLE_JOB` |
| `LOYALTY_STAMPS`, `LOYALTY_REDEEM`, `LOYALTY_NOTIFICATIONS`, `LOYALTY_PLATFORM_MEMBERS`, `LOYALTY_SPONSORED_MEMBERS` | off | as in M1 |

No flag was turned on anywhere. No production configuration was touched.

## 12. Financial isolation

- M2 writes only `Loyalty*` tables and `AuditLog`. It reads `Gym`, `User` and `OrgMembership` (spec scans the source).
- M2 imports no check-in, payment, payout, settlement, subscription, B2B or invoice module (spec).
- No M2 table has a foreign key to or from a money or check-in table (spec).
- A full flow (create, submit, approve, pause, suspend, cancel) leaves every check-in, subscription, payment, payout, settlement and invoice table count unchanged (spec).

## 13. Tests

- `specs/loyalty-m2-rules.specs.mjs` (15, pure): expiry protection, holds, graph, finalisation readiness, the 23:55 example, cancellation cut-off, visit-time eligibility, D-R20, terms guards, limits, change policy, EAT windows.
- `specs/loyalty-m2-schema.specs.mjs` (14, database): daily stamps (incl. concurrency and without the check-in index), finalisation guard, commitment immutability, holds, self-approval, interruptions, expiry history, enrolment attempts, migration down/up, foreign-key isolation.
- `specs/loyalty-m2-campaigns.specs.mjs` (21, HTTP and services): flags, create and validation, gym eligibility, permissions (owner, manager, redeem-only, other staff, member, admin, cross-gym), submission and concurrency, approval and concurrency, self-approval, rejection and resubmission, withdraw and conflicts, versioning, pause and suspension, inventory, cancellation, lifecycle (EAT start, concurrency, downtime, closing, reconciliation gate, finalisation, restriction), financial isolation.
- M1 specs updated:
  - `loyalty-rules`: graph parity against the M2 migration; flag objects gained two keys.
  - `loyalty-schema`: the M1 migration test takes M2 off first; the campaign test ends through closing; teardown includes day claims.

## 14. Out of scope (not built)

Member enrolment endpoints, automatic stamps, check-in integration, the reconciliation processor, redemption, mobile, portal and admin UI, notifications, payments, and corporate, trainer and marketplace rewards, shared points and paid Rewards subscriptions.

## 15. M3/M4 plan (proposed)

- **M3 — enrolment and stamps.**
  - Member enrolment (consent, capacity, `LoyaltyEnrolmentAttempt`).
  - Stamp processor fed by valid verified check-ins (read-only hook, behind `LOYALTY_STAMPS`), writing `earn` entries (the day claim enforces the cap).
  - Reverse and restore on check-in void and reinstate.
  - Operator-recorded platform state.
- **M4 — reconciliation.**
  - Replay of check-ins against the ledger for a window.
  - Writes `LoyaltyReconcileRun` with `finalisable` / `openItems`, which unlocks finalisation.
  - Admin replay.
  - Under-review deadlines.
- **M6 — redemption.** Applies `protectedExpiry` to live rewards and enforces `HOLD_REDEMPTION`.

## 16. Known limitations

- Programme-off periods (`LOYALTY` off) are not recorded automatically, because the processor stops too (§2).
- The hourly job is off until `LOYALTY_LIFECYCLE_JOB` is set. Until then someone with the `loyalty` ACL must call the run route.
- Swahili for partner-entered terms is the partner's input. No new Swahili copy was written. Error codes are not user-facing text.
