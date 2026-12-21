# FitFlex Rewards · M6b — redemption correction requests, member disputes, FitFlex decisions and appeals

Status: built on `release-candidate`, **dormant** (`LOYALTY_REDEMPTION_CORRECTIONS` off). Not on main, not deployed.
Founder decisions: D-R52 … D-R58 (2026-12-21), building on D-R34, D-R47, D-R49 and F-M6-5/F-M6-6.
Member app screens are M6c; notification delivery is M9; partner fulfilment dashboards are M8.

## 1. What M6b does

| Part | What it adds |
|---|---|
| M6B.1 | The issuing gym (owner, or staff with `loyalty_redeem` at that gym) asks FitFlex to correct a redemption inside the expedited window (15 minutes by default, `LOYALTY_CORRECTION_WINDOW_MINUTES` from M6a). Never a reversal, never an extra reward. |
| M6B.2 | The member reports a problem with their own redemption: standard within 30 days, escalated (never refused) after that. They follow it, answer information requests and appeal once. |
| M6B.3 | FitFlex case work: queue, search, filters, details and evidence, assignment, internal notes, information requests, escalation, decisions, appeals, overdue tracking (API here; portal screens in fitflex-portal). |
| M6B.4 | Outcomes: approved and restored, rejected, upheld, appeal approved and appeal rejected. "More information required", "escalated" and "duplicate linked" are case states, not outcomes. |
| M6B.5 | Full evidence and audit trail in the database. Evidence is text references only (at most 5 per submission); there is no file storage. |

Nothing in M6b creates or changes a payment, refund, payout, settlement, subscription, gym access or check-in, and nothing
assumes a FitFlex financial liability. Restoring a reward does not reverse a physical handover: it gives the member the
entitlement back, on the same reward row.

## 2. Switches and settings

| Switch | Needs | Effect when off |
|---|---|---|
| `LOYALTY_REDEMPTION_CORRECTIONS` | `LOYALTY` only (A3), **not** `LOYALTY_REDEEM` | all 21 case routes answer 404 `feature_disabled` before sign-in |

When `LOYALTY_REDEEM` is off and corrections are on, cases can still be filed and decided, and a restored reward is
shown with `redemption.unavailableReason = redemption_paused`. Restoring never bypasses a redemption restriction.

Settings (environment; out-of-range values fall back to the default):

| Variable | Default | Decision |
|---|---|---|
| `LOYALTY_DISPUTE_WINDOW_DAYS` | 30 | D-R52 |
| `LOYALTY_APPEAL_WINDOW_DAYS` | 7 | D-R55 |
| `LOYALTY_CASE_FIRST_REVIEW_HOURS` | 24 | D-R57 |
| `LOYALTY_CASE_RESOLUTION_HOURS` | 72 | D-R57 |
| `LOYALTY_CASE_ESCALATION_DAYS` | 3 | D-R57 |
| `LOYALTY_CASE_COMPLEX_DAYS` | 7 | D-R57 |
| `LOYALTY_CASE_SENIOR_REVIEW_DAYS` | 14 | D-R57 |

No schedule is registered. `POST /admin/loyalty/redemption-cases/sla-run` flags overdue cases when FitFlex runs it.

## 3. Database (migration `20270411090000-loyalty-redemption-cases.cjs`)

| Table | Purpose | Protection |
|---|---|---|
| `LoyaltyRedemptionCase` | one case per redemption problem; `kind` standard \| appeal (`appealOfCaseId`, unique: one appeal per case); `origin` partner \| member \| fitflex; status, outcome, fault, late, exceptional, assignment, information request, SLA due times, escalation, `version` | partial unique index: **one active case per redemption**; trigger: resolved is final, redemption/parties/opening time never change, every change moves `version` by exactly 1, no delete or truncate; CHECKs tie outcome ↔ resolved ↔ decider, restoring outcome ↔ `correctionId` |
| `LoyaltyRedemptionCaseSubmission` | each party's request, dispute, appeal, more information or FitFlex report: source, role, reason, explanation (3–2000), evidence references (≤ 5), within window, idempotency key | immutable; one request/dispute/appeal per party per case |
| `LoyaltyRedemptionCaseNote` | FitFlex internal notes | immutable; never shown to members or partners |
| `LoyaltyRedemptionCaseAction` | the case history: opened, submission linked, assigned, note added, information requested/received, escalated, senior review required, decided, appeal opened | immutable; decision idempotency key unique |
| `LoyaltyRedemptionCorrection.caseId` | links the M6a correction row to the case that decided it | — |
| `LoyaltyEvent` entity `case` | state changes and prepared notifications | append-only (M1) |

**Rollback.** `down` fails closed while any case, submission, note or action exists, or while a correction row
names a case. On empty tables it drops the four tables and the column and restores the M6a event entity list (tested
inside a rolled-back transaction). The M6a migration test now rolls M6b back first.

## 4. API (21 routes; all 404 unless LOYALTY + LOYALTY_REDEMPTION_CORRECTIONS)

**Endpoint signatures are new (CONTRIBUTING: call out).** No existing endpoint changed.

Partner — gym owner, or staff with `loyalty_redeem` at that gym, re-read from the database on every call:

| Method | Path | Notes |
|---|---|---|
| POST | `/owner/loyalty/gyms/:gymId/redemptions/:reference/correction-request` | 201 `{ case }`; 200 + `linked` when it joins the member's open case; 409 `correction_window_closed` \| `duplicate_submission` \| `already_corrected` \| `already_decided` |
| GET | `/owner/loyalty/gyms/:gymId/redemption-cases` | cases the gym is a party to (or was asked about) |
| GET | `/owner/loyalty/gyms/:gymId/redemption-cases/:caseId` | |
| POST | `…/redemption-cases/:caseId/information` | 409 `information_not_requested` |
| POST | `…/redemption-cases/:caseId/appeal` | one appeal in 7 days; 409 `appeal_exists` \| `appeal_window_closed` \| `appeal_not_allowed` |

Member — own records only (another member's answers 404):

| Method | Path |
|---|---|
| POST | `/me/loyalty/redemptions/:reference/dispute` |
| GET | `/me/loyalty/redemption-cases` |
| GET | `/me/loyalty/redemption-cases/:caseId` |
| POST | `/me/loyalty/redemption-cases/:caseId/information` |
| POST | `/me/loyalty/redemption-cases/:caseId/appeal` |

Member reasons: `reward_not_received`, `incorrect_reward`, `partial_fulfilment`, `unrecognised_redemption`,
`partner_refusal_after_confirmation`, `other_fulfilment_problem`. Partner reasons: `confirmed_by_mistake`,
`wrong_member`, `reward_not_handed_over`, `duplicate_confirmation`, `technical_problem`, `other`.

FitFlex — admin with ACL `loyalty` (or `loyalty_redemption_admin`):

| Method | Path | Notes |
|---|---|---|
| GET | `/admin/loyalty/redemption-cases` | `?status active\|open\|in_review\|awaiting_information\|escalated\|resolved`, `kind`, `origin`, `gymId`, `assigned me\|none`, `overdue true\|senior`, `late`, `q` (reference or case id), `sort`, `page`, `limit ≤ 100` |
| POST | `/admin/loyalty/redemption-cases` | log a case for a member/partner who contacted support, or a FitFlex finding |
| GET | `/admin/loyalty/redemption-cases/:caseId` | evidence: redemption, validation, credential status (no hashes or codes), reward terms, inventory, submissions, notes, history, corrections, expiry adjustments, appeals, SLA, `can.decide` |
| POST | `…/:caseId/assign` · `…/notes` · `…/request-information` · `…/escalate` | `version` required where the state changes (409 `version_conflict`) |
| POST | `…/:caseId/decide` | see §6 |
| POST | `…/:caseId/appeal` | exceptional appeal (outside the window or for a non-appealing party) |
| POST | `/admin/loyalty/redemption-cases/sla-run` | flags; never decides |
| GET | `/admin/loyalty/redemption-case-summary?gymId&from&to` | D-R58 data for M8; no penalties |

## 5. Case lifecycle

```mermaid
stateDiagram-v2
  [*] --> open: partner request / member dispute (in window) / FitFlex log
  [*] --> escalated: member dispute after 30 days, or FitFlex log outside a window
  open --> in_review: assigned, note, first review
  open --> awaiting_information
  in_review --> awaiting_information: FitFlex asks member or partner
  awaiting_information --> in_review: that party answers
  open --> escalated
  in_review --> escalated: manual, or SLA after 3 days
  awaiting_information --> escalated: SLA
  escalated --> awaiting_information
  open --> resolved: decide
  in_review --> resolved: decide
  escalated --> resolved: decide
  awaiting_information --> resolved: decide
  resolved --> [*]
  note right of resolved
    correction_approved → reward restored
    correction_rejected / redemption_upheld → redemption stands;
    one appeal (new linked case, kind = appeal) within 7 days
  end note
```

Members and partners see only `received`, `in_review`, `information_needed`, `resolved` and the outcome as
`reward_restored` or `redemption_stands`.

## 6. Decision (D-R53) — all or nothing

In one transaction:

1. lock the case, the redemption and the reward; check the case is not resolved and `version` matches;
2. check the outcome fits the case kind;
3. re-read the decider from the database and apply separation of duties (§7);
4. for a restoring outcome, check the redemption is still `effective` and the reward still `redeemed`;
5. write the M6a correction row (`approved`, `caseId`, requested by the first submitter), then `restoreInTx`: redemption → `corrected`, reward → `issued` on the **same row** (same inventory slot, `committedCount` unchanged), the old credential stays `consumed`, a protected expiry adjustment gives at least 7 days, the correction → `applied`;
6. resolve the case (outcome, fault, decider, time), write the `decided` action with inventory before/after, the restore figures and the party messages;
7. write the audit row `loyalty.redemption_case_decided` and prepared `case_decided` notices (not delivered: M9).

Any error rolls back everything; there is no approved-but-unapplied state. The decision key is idempotent: the same key
from the same person returns the same answer, and from someone else answers 409 `idempotency_conflict`. Two reviewers
deciding at once: one wins, the other gets `case_already_decided` or `version_conflict`.

## 7. Permissions and separation of duties (D-R54)

| Action | Member | Partner owner | Partner staff (`loyalty_redeem`) | FitFlex `loyalty` | FitFlex `loyalty_redemption_admin` | Super-admin without the scope |
|---|---|---|---|---|---|---|
| Dispute own redemption | ✓ | — | — | log for member | log for member | log for member |
| Correction request (window) | — | ✓ | ✓ | log for partner | log for partner | log for partner |
| See own cases / answer / appeal | own | own gym | own gym | — | — | — |
| Queue, evidence, assign, notes, ask for info, escalate, SLA run, exceptional appeal | — | — | — | ✓ | ✓ | ✓ |
| **Decide** | — | — | — | ✗ | ✓ unless blocked below | ✗ (never granted automatically) |

A decision is refused (403 `separation_of_duties`, with `rule`) when the decider:

| rule | meaning |
|---|---|
| `requester` | submitted on this case (or on the original case of an appeal), including logging it for someone |
| `gym_linked` | has the issuing gym in `gymId`/`gymIds`, or is the gym's `payoutOwnerId` |
| `partner_role` | holds any gym or vendor link (conflicting partner role) |
| `fulfilment` | confirmed the redemption or validated its code |
| `independent_reviewer` | decided the original case of this appeal |

`acl_forbidden` with `missing_scope` or `not_an_active_admin` when the record lacks the scope or is not an active admin.
The scope in a token is not enough: the record is read at decision time. M6b grants nobody this scope.

## 8. Privacy

- Members never see partner submissions, FitFlex notes, the internal decision reason, staff identities or other members.
- Partners see the member as first name + initial and never see the member's submissions.
- FitFlex evidence never includes code hashes, tokens, secrets, phone numbers or e-mail addresses.
- Party messages on a decision (`memberMessage`, `partnerMessage`) are the only decision text a party sees.

## 9. Known limits

- No member screens (M6c) and no delivered notifications (M9); notices are prepared events only.
- Evidence is text references; no uploads by design (M6B.5).
- SLA checks run on demand; no schedule is registered.
- Partner fulfilment summary is a data endpoint; dashboards and any consequences are M8 and need founder decisions.
- Swahili copy for the portal screens is placeholder text pending native review.
- Legal text for the rewards programme is still draft pending Tanzanian counsel.

## Amendments A4 and A5 (founder, 2026-12-21)

### A4 — escalation never clears an information request
- `infoRequestedFrom`, `infoRequestedAt` and the new `infoRequestedBy` describe an **outstanding request**. They are independent of `status` and of the escalation attributes (`escalatedAt`, `escalationLevel`, `seniorReviewRequiredAt`).
- Manual escalation, SLA escalation and senior-review marking keep the request. The asked party still sees `information_needed` and can answer.
- Asking during escalation keeps the case `escalated`.
- An answer clears the request. It moves `awaiting_information` → `in_review`; an escalated case stays escalated.
- One party is asked at a time (`409 information_request_open`). Asking the same party again replaces the question.
- A decision ends an unanswered request. The decision record names it (`closedInformationRequest`).
- The admin filter `status=awaiting_information` lists every unresolved case with an outstanding request, escalated ones included.

### A5 — appeals when both parties filed (refines D-R55)
- Each party that filed on the original case may appeal **once**, within **7 days of the original decision**.
- **One active appeal investigation per decision.** While an appeal is open, the other party's appeal **joins** it as its own submission. Each party's evidence is kept separately and never shown to the other.
- **An extra submission after the first appeal is decided:**
  - If that appeal restored the reward, nothing is left to appeal (`already_restored`), so there is no duplicate restoration.
  - If it was rejected, a party that has not yet appealed may still appeal inside its 7-day window. This opens a new appeal case. The reviewer must have decided neither the original case nor any earlier appeal.
- The original decision and every appeal stay as history.
- FitFlex's exceptional appeal is unchanged:
  - refused while an appeal is open;
  - refused once a reward has been restored;
  - otherwise one more appeal case.
- **Schema:** the unique index on `appealOfCaseId` is now a plain index. The one-active-case index and the per-case, per-party submission index still hold.

## Founder decisions D-R59 to D-R61 (2026-12-21)

### D-R59: designated decision-makers
- Live disputes need at least **two independent decision-makers**: active FitFlex admins who hold `loyalty_redemption_admin` and have no gym or vendor role.
- `GET /admin/loyalty/redemption-cases` returns `deciders: { count, required, ready }`. It never returns names or IDs, and the portal warns while `ready` is false.
- `LOYALTY_CASE_MIN_DECIDERS` sets the minimum. It defaults to 2, and values below 2 are ignored.
- Nobody is hardcoded or assigned. Only a super-admin grants or revokes the scope (A1, functions#473).

### D-R60: automated SLA monitoring (prepared, not registered)
`slaRun({ checks })` runs any of three independent checks. Each is idempotent and safe to overlap.

| Check | Job (`src/jobs/loyalty-case-sla-jobs-core.mjs`) | Proposed schedule | Switch (default off) | Schedule override |
|---|---|---|---|---|
| `escalation` | `loyaltyCaseEscalationMonitor` | every 30 min | `LOYALTY_CASE_SLA_ESCALATION_JOB` | `LOYALTY_CASE_SLA_ESCALATION_RULE` |
| `infoFollowUp` | `loyaltyCaseInfoFollowUp` | daily 09:00 EAT | `LOYALTY_CASE_SLA_INFO_FOLLOWUP_JOB` | `LOYALTY_CASE_SLA_INFO_FOLLOWUP_RULE` |
| `seniorReview` | `loyaltyCaseSeniorReviewMonitor` | daily 08:30 EAT | `LOYALTY_CASE_SLA_SENIOR_REVIEW_JOB` | `LOYALTY_CASE_SLA_SENIOR_REVIEW_RULE` |

- **Information follow-up:** after `LOYALTY_CASE_INFO_FOLLOWUP_HOURS` (default 24), it records `information_reminded` and prepares a `case_information_reminder` notice. This happens once per outstanding request per EAT day. The request itself is untouched.
- **No check ever** approves, rejects, reverses or restores anything.
- **The jobs live outside `functions/`, so nothing is registered.** Going live takes three steps:
  1. The owner approves in chat.
  2. A reviewed PR re-exports the jobs from `functions/jobs.mjs`.
  3. The owner sets each switch.
- The manual `POST …/sla-run` accepts `{ checks }`.

### D-R61: customer messages
- `src/shared/loyalty-case-messages.mjs` holds English and Swahili-draft wording for these situations:
  - acknowledgement
  - information request, and its reminder
  - escalation
  - resolution
  - correction approval
  - reward restoration
  - rejection
  - appeal availability
  - appeal received
  - appeal resolution
- **Placeholders:** only `{reference}`, `{gym}`, `{reward}` and `{date}`. There are no notes, reasons, fault or decider. A missing value renders as "—".
- **Escalation notices:** escalation now prepares a `case_escalated` notice for each party that filed.
- **Delivery and sign-off:** delivery is M9, so nothing is sent. The Swahili awaits native review, and the legal wording awaits counsel before launch.
