# FitFlex Rewards (Loyalty) · M6a — issuance and redemption (backend, dormant)

Status: built on `feat/loyalty-m6a-issuance-redemption-1221`, PR into `release-candidate`. **Not merged. Every switch off.**
Inputs: the M6 blueprint (parent `docs/plans/rewards-m6-blueprint-2026-12-20.md`), D-R31..D-R36, D-R44..D-R51, F-M6-1..F-M6-7.

M6a is backend only. App screens (member "Show reward", partner "Give a reward") are M6c/M6d; corrections and disputes
(the decision interfaces) are M6b. This milestone fixes the data model those need, so no later migration has to rework it.

## 1. What it reuses (nothing is recreated)

| Existing object | Role in M6a |
|---|---|
| `LoyaltyReward` (M1) | The entitlement and the **only** inventory unit. Issuing, redeeming, expiring and correcting all move this one row. |
| `LoyaltyCompletion` (M3) | A completed card waiting for its reward (`pending_issuance`). Issuance moves it to `issued`. |
| `LoyaltyCampaign.committedCount` + M1 inventory trigger | Counts `reserved/issued/under_review/redeemed`. Expiry moves a reward out of the set, so the slot is freed by the existing trigger (F-M6-1). |
| `LoyaltyRedemptionInterruption` (M2) | Global, gym, campaign and reward periods when redemption was impossible. |
| `LoyaltyRewardExpiryAdjustment` (M2) | Append-only history of every expiry change; unique per reward and basis, so nothing is extended twice. |
| `R.protectedExpiry` / `R.mergeInterruptions` (M2) | The D-R17 calculation, now fed with reviews, items and corrected redemptions as well (D-R50). |
| `LoyaltyRedemptionAttempt` (M1) | Every validation and confirmation attempt, with outcome. |
| `LoyaltyRewardReview`, `LoyaltyReconcileItem` (M1/M3) | Holds. |

## 2. New schema (`db/migrations/20270404090000-loyalty-redemption.cjs`)

| Object | Purpose | Integrity |
|---|---|---|
| `LoyaltyRedemptionCredential` | One QR token + 6-digit code per reward at a time | HMAC hashes only; `codeKeyId`; partial unique **one active per reward**; partial unique **(gymId, codeHash) among active**; unique `tokenHash`; immutable secrets and times; `active` is the only non-final status; never deleted |
| `LoyaltyRedemptionValidation` | A staff check of a credential; consumes nothing | short-lived (120 s); role owner/staff |
| `LoyaltyRedemption` | Evidence of a fulfilment | unique `reference` (`^FFR-[0-9A-HJ-NP-Z]{6}$`), unique `idempotencyKey`, unique `validationId`; **partial unique: one `effective` row per reward** (D-R47, no permanent unique on `rewardId`); everything except `status/correctedAt/correctionId/updatedAt` is immutable; `corrected` is final; never deleted or truncated |
| `LoyaltyRedemptionCorrection` | M6b shape: partner request, member dispute or admin case | statuses requested → approved/rejected, approved → applied; mandatory reason (≥ 3 chars); decision needs decider + time + reason; **`decidedBy <> requestedBy`** (F-M6-6); one open correction per redemption; request fields immutable; never deleted |
| `LoyaltyReward` graph | + `redeemed → issued` | allowed only while an **approved** correction exists (trigger), and a deferred constraint trigger requires: `redeemed` ⇔ exactly one `effective` redemption at commit |
| Wider checks | attempt outcomes (+ validated, invalid_code, not_a_reward_code, held, paused, locked, not_allowed, validation_expired, replayed); review kinds (+ member_redemption_dispute, redemption_correction); event entities (+ redemption, credential, correction) | |

**Rollback.** `down` refuses (fails closed) while any M6a row or any M6a-only value exists — redemption history is
never dropped. On empty data it restores the M1 reward graph and the old check lists and drops the four tables.
Verified by `specs/loyalty-m6a-redemption.specs.mjs` (fails closed; then down → up inside a rolled-back transaction)
and by the M1 schema spec (whole Loyalty stack down → up).

## 3. State diagrams

Reward (one row, one inventory slot throughout):

```
reserved ──(card completed + LOYALTY_ISSUANCE, no hold)──> issued ──(staff confirm)──> redeemed
   │                                                         │  ▲                         │
   └─(left / campaign finalised)──> released                 │  └──(approved correction applied, M6b)──┘
                                                             ├──(hold: review / fraud)──> under_review ──> issued | voided
                                                             ├──(protected expiry passed, nothing open)──> expired   [slot freed]
                                                             └──(admin)──> voided
committed = reserved | issued | under_review | redeemed
```

Credential: `active → consumed | superseded | expired | locked` (all final).
Redemption: `effective → corrected` (final). Correction: `requested → approved → applied`, `requested → rejected`.

Journey (D-R51): **validate** (read-only, logs an attempt, returns a 120 s `validationId`) → explicit **confirm**
(one transaction: lock validation, reward, credential `FOR UPDATE`; re-read the person's account, role, permission and gym;
re-check credential, reward status, holds, interruptions and protected expiry; write redemption + reference, reward
`redeemed`, credential `consumed`, attempt, events, audit, notification record) → reference shown to staff and member.

## 4. Endpoints (all dormant; guards composed with `chain()`/`routeGuard()`, never literal arrays)

| Method & path | Who | Switches | Answer |
|---|---|---|---|
| `GET /me/loyalty/rewards` | member (own) | LOYALTY + LOYALTY_REDEEM | rewards with `state` (issued, being_checked, paused, expired, redeemed, voided), protected expiry, FFR references, history |
| `GET /me/loyalty/rewards/:rewardId` | member (own) | same | one reward; 404 `reward_not_found` |
| `POST /me/loyalty/rewards/:rewardId/code` | member (own) | same | 201 `{ credential: { id, token, code, expiresAt, ttlSeconds } }` (plain values only here); 409 `already_redeemed` · `reward_held` · `reward_expired` · `redemption_paused` · `reward_not_available`; 429 `rate_limited`; 503 `redemption_not_configured` |
| `POST /owner/loyalty/gyms/:gymId/redemptions/validate` | owner; staff with `loyalty_redeem` at the gym | same | `{ validation: { id, expiresAt, reward, member: { displayName } } }`; 422 `invalid_code` · `not_a_reward_code`; 409 `code_expired` · `code_locked` · `already_redeemed` (+ reference) · `reward_held` · `redemption_paused` · `reward_expired`; 429 `rate_limited` |
| `POST /owner/loyalty/gyms/:gymId/redemptions/confirm` | the same person who validated | same | 201 `{ redemption: { reference, confirmedAt, … } }`; retry with the same key or validation → 200 same answer + `idempotent: true`; 409 `idempotency_conflict` · `validation_expired` · `code_expired` · …; 403 `not_allowed` |
| `GET /owner/loyalty/gyms/:gymId/redemptions` | owner; `loyalty_redeem` staff | same | recent (≤ 100): reference, time, reward, member first name + initial, who gave it, status, correction window end; keyset paging `?before`; `?status`; **D-R72 (M6e closure):** `?reference` exact FFR, `?from` / `?to` EAT days inclusive (≤ 366 days), over the whole gym history; 422 `validation_failed { fields }` |
| `GET /owner/loyalty/gyms/:gymId/redemptions/validations/:validationId/status` | the person who validated, or the owner | LOYALTY (read-only, like history) | **D-R75 (M6e closure), new:** read-only `{ outcome: confirmed (+ redemption) · processing · not_recorded · validation_expired · refused (+ reason), checkedAt }`; never creates or changes anything; 404 `validation_not_found` for anyone else; 403 `not_allowed` once permission is gone |
| `POST /admin/loyalty/rewards/issue-run` | admin `loyalty` | LOYALTY + LOYALTY_ISSUANCE | `{ runId, issued, held, skipped }` |
| `POST /admin/loyalty/rewards/expiry-run` | admin `loyalty` | LOYALTY | `{ runId, extended, expired, protected }` |
| `GET /admin/loyalty/redemptions` | admin `loyalty` | LOYALTY | list (?gymId, ?status) |
| `GET /admin/loyalty/rewards/:rewardId/redemption-history` | admin `loyalty` | LOYALTY | full evidence (credentials **without hashes**, validations, redemptions, corrections, adjustments, attempts, events, protection) |

Endpoint-signature note (CONTRIBUTING): all routes are new; no existing signature changes. `src/auth/*` is untouched.
M6e closure (2026-12-22): the history route gains optional query parameters (`reference`, `from`, `to`; old calls answer the same) and one new read-only route (status). Called out in the PR.
`portal-user-service` gains one admin scope (`loyalty_redemption_admin`, never granted automatically).

## 5. Permission matrix

| Action | Member | Owner | Staff `loyalty_redeem` | Staff `loyalty_manage` only | Admin `loyalty` | Admin `loyalty_redemption_admin` |
|---|---|---|---|---|---|---|
| See own rewards, make a code | ✓ (own) | — | — | — | — | — |
| Validate / confirm at own gym | — | ✓ | ✓ | ✗ | ✗ | ✗ |
| Recent redemptions at own gym | — | ✓ | ✓ | ✗ | — | — |
| Issuance run, expiry run, evidence | — | — | — | — | ✓ | — |
| Apply an approved correction (M6b route) | — | — | — | — | ✗ | ✓, unless requester or linked to the issuing gym |

Confirmation requires the **same person** who validated, re-read from the database at confirm time (a removed
permission, gym or suspended account counts at once). Staff see only F-M6-3 fields: first name + last initial, reward
name/description/approved image, validity, issuing gym, status. Never photo, phone, email, price, attendance or health data.

## 6. Switches and dependencies (D-R49)

| Switch | Needs | Off means |
|---|---|---|
| `LOYALTY_ISSUANCE` | LOYALTY | completed cards wait (`pending_issuance`); nothing is lost; issuance later starts validity then |
| `LOYALTY_REDEEM` | LOYALTY | member code creation and partner routes 404; the member's reward history stays readable (A4) with `redemption.unavailableReason = redemption_temporarily_unavailable`; issued rewards keep their protected expiry; nothing redeemed |
| `LOYALTY_REDEMPTION_CORRECTIONS` | LOYALTY (A3) | M6b case intake and decisions; not blocked by a redemption interruption. A restored reward is still redeemable only while `LOYALTY_REDEEM` is on |
| `LOYALTY_NOTIFICATIONS` | LOYALTY | M9 delivery; M6a only writes `notification_prepared` events (`delivered: false`), never SMS |

**Issuance on, redemption off.** Rewards are issued and their validity starts, but the first issuance (and every expiry
run) opens a global `redeem_switch_off` interruption while redemption is off. Nothing expires while it is open; when
redemption returns the member gets the time they had left, and never less than 7 days (§8). Completed cards and
entitlements are preserved in every combination.

## 7. Settings, secret and start-up validation (F-M6-7)

| Name | Default | Range | Editable by partners |
|---|---|---|---|
| `LOYALTY_CODE_TTL_MINUTES` | 5 | 1–15 | no |
| `LOYALTY_CODE_MAX_ATTEMPTS` | 5 | 1–10 | no |
| `LOYALTY_CORRECTION_WINDOW_MINUTES` | 15 | 1–120 | no (recorded on each redemption for M6b) |
| validation lifetime | 120 s | fixed | no |
| invalid tries | 10 per person per gym, or 30 per gym, within 15 min → `rate_limited` until the window clears | fixed | no |
| new codes | 20 per reward per hour | fixed | no |

Secret: `LOYALTY_CODE_HMAC_KEYS="keyId:secret[,keyId:secret]"` (each secret ≥ 32 characters) and optional
`LOYALTY_CODE_KEY_ID` (current key; default the first). Rotation: add the new key, set it current, keep the old one
listed for at least the code lifetime, then remove it. At start, when `LOYALTY_REDEEM` is on, the server logs which
problems exist (never the values); every redemption call answers 503 `redemption_not_configured` until it is valid.

**Production provisioning is the owner's action in the BFast secret store.** Specs use a throw-away random key created
in the test process. No live credential was created, read or exposed in this work.

## 8. Expiry and interruption protection (D-R50, F-M6-1)

Protected expiry = `protectedExpiry(originalExpiresAt, issuedAt, periods)` where periods are: global/gym/campaign/reward
interruptions, reviews of the reward, investigation items on its card, and redeemed-then-corrected spans. Overlapping
periods merge (no double counting); periods before issuance count from issuance; a period starting after the reward had
already expired is ignored (no revival); after each period the member has `max(time left when it started, 7 days)`; while
any period or hold is open the reward cannot expire. The calculation always starts from the original expiry, so reruns
are deterministic; each stored change writes one `LoyaltyRewardExpiryAdjustment` keyed by its basis (unique).

Examples (validity 30 days, issued day 0, expiry day 30):

| Situation | Result |
|---|---|
| Gym restriction day 24–27 overlapping a campaign hold day 26–29 | one period 24–29; 6 days were left → max(6, 7) = **day 36** |
| Redemption off from day 1 (issued while off) until day 45 | **day 45 + 30** (full remaining time) |
| Issued during an open gym restriction that ends day 20 | **day 20 + 30** |
| Review opened day 10, still open on day 120 | never expires while open |
| Interruption starting day 40 on a reward that expired day 30 | stays expired |

Inventory (F-M6-1): the expiry run moves `issued → expired` only when the protected expiry has passed, no period or hold is
open, and nothing was handed over (status `issued`, no effective redemption). The M1 trigger then frees the slot. An open
campaign can give it to a new member; an ended campaign never reopens (joining is refused by campaign status), so the
freed count is only bookkeeping there. `issued`, `under_review` and `redeemed` are never freed.

## 9. Issuance (D-R35)

`issueEnrolment` locks the completion and the reward, refuses if not `pending_issuance`/`reserved`, holds while an open
investigation item or review touches the card (or the campaign is held for suspected fraud), then sets `issuedAt = now`,
`expiresAt = now + rewardValidityDays` from the **approved terms version the member joined under**, stores the terms
snapshot, and marks the completion issued, with events and a notification record. Concurrency and retries: row locks +
status- and version-guarded updates → exactly one issuance. Paths: immediate (stamp-processor hook after commit, never
throws, only when `LOYALTY_ISSUANCE` is on), admin issuance run, and any later reconciliation. Pass-visitor and direct
members are treated identically; membership/Pass state is not consulted (F-M6-2). Cards completed after the campaign
closed its doors (attendance before the cut-off) are still issued.

## 10. Operations

- **No job is registered.** Issuance and expiry run only through the admin routes (or the stamp hook). A schedule
  (e.g. expiry hourly, issuance every 10 minutes) is a later, owner-approved step.
- Monitoring: `GET /admin/loyalty/redemptions`, the evidence route, `LoyaltyRedemptionAttempt` outcomes
  (`rate_limited`, `wrong_gym`, `locked` spikes), and `completedAwaitingIssuance` in the M4 monitor.
- Notification records: `LoyaltyEvent` rows with `reason = 'notification_prepared'` (kinds `reward_issued`,
  `reward_redeemed`, `reward_expired`), for M9 to deliver.

## 11. Financial isolation

No code path reads or writes payments, payouts, subscriptions, gym access, check-ins, settlement or corporate benefits.
The spec snapshots every such table (row counts + content hash) before and after issuance, code, validation,
confirmation, expiry and correction: unchanged. Pricing constants, payout engine and check-in logic are untouched; the
stamp processor gains only an after-commit hook that cannot affect the stamp or the check-in.

## 12. M6b readiness (built in M6a, no route yet)

`applyApprovedCorrection` (service only): admin with `loyalty_redemption_admin`, not the requester, not linked to the
issuing gym; corrected redemption kept as evidence; reward back to `issued` on the same row and slot; validity recomputed
with the redeemed span protected; adjustment keyed `correction:<id>`. Proven by the spec: issued → redeemed → requested →
approved → restored → redeemed again, two redemption rows (`corrected`, `effective`), one slot throughout.

## 12a. Review amendments (founder review of a4c7c0d, 2026-12-21)

**A1 — batches never starve.** `issuePending()` and `runExpiry()` no longer stop at the first 500 rows. Both walk every
candidate in a stable keyset order — completions by (`completedAt`, `enrolmentId`), due rewards by (`expiresAt`, `id`) —
in pages of `limit` (500), up to `maxRecords` (5000) per run. The position after each page is saved in
`LoyaltyProcessorCursor` (one row per processor), so a run stopped by its budget, a crash or a deploy continues where it
stopped, and the next pass wraps round to the start. Held, paused or protected rows keep their place but never block the
rows behind them. Each record is still its own transaction with row locks and status-guarded updates (idempotent under
retries and concurrent runs; inventory moves only through the M1 trigger). A failure on one record is counted
(`failed`) and the run carries on; the next run retries it. Runs return `counts` { examined, issued | expired, extended,
protected, held, paused, skipped, failed } and `complete`.

**A2 — interruptions between runs.** The redemption switch is recorded authoritatively, not only by background runs:
- at server start (`recordSwitchAtStart`, `src/bootstrap/services.mjs`): an environment change only takes effect through
  a restart or redeploy, so each flip is recorded at the moment it becomes effective even if no job runs for days;
- by every issuance, expiry and lifecycle run and every issuance;
- each observed change is a `redeem_switch` event (`off`/`on`, source); one advisory lock serialises observers.
FitFlex can also record an intentional interruption directly, including a past one (`POST
/admin/loyalty/redemption-interruptions`, scope global | gym | campaign, backdated start/end, reason; audited; close
route). Overlapping periods merge (counted once), the 7-day minimum applies, adjustments are idempotent (`basisKey`),
rewards issued during an interruption keep their full validity, open investigations still hold, and a reward that had
already expired before a record is made is not brought back (D-R50). Example: off Monday, on Thursday, no run between,
reward due Wednesday → closed period Monday–Thursday, reward valid until Thursday + 7 days.
*Operational requirement:* switching `LOYALTY` itself off while rewards are outstanding stops all Loyalty writes; record
that outage with the admin route before the next expiry run.

**A3** — `LOYALTY_REDEMPTION_CORRECTIONS` needs `LOYALTY` only. **A4** — `GET /me/loyalty/rewards[/:id]` need `LOYALTY`
only; code creation, validation and confirmation still need `LOYALTY_REDEEM`.

**Clock skew (found by the M6b portal e2e, 2026-12-21).** Closing the global `redeem_switch_off` period runs inside
issuance. A server whose clock is slightly behind the one that opened it used to break issuance on the period's
`endedAt ≥ startedAt` check. It now ends the period at `GREATEST(now, startedAt)`. The same applies to the two older automatic closes that had
the same weakness: the lifecycle run (global switch and gym restriction) and lifting a campaign hold. Regression test:
"A2: a server whose clock is slightly behind…" (fails without the fix for both issuance and the lifecycle run).

## 13. Known limits

- Backend only: no app or portal screen yet (M6c/M6d); no physical-device test.
- No schedule registered; production secret not provisioned (owner action); all switches off.
- Rate limits are per process for the HTTP limiter and database-backed for invalid tries.
- The reference alphabet has a small modulo bias (references are identifiers, not secrets; uniqueness is enforced).
- Swahili copy for these codes is owned by the apps (M6c/M6d) and needs native review.
