# FitFlex Rewards (Loyalty) · M5B: eligibility expansion

Founder decisions D-R37 to D-R43 (2026-12-20). **Dormant:** pass visitors need FitFlex's existing `LOYALTY_PLATFORM_MEMBERS` switch, the gym's FitFlex ceiling, and a campaign that includes them. Welcome credits need the new `LOYALTY_WELCOME_CREDITS` switch. Both are off.

## How it fits what exists

| Decision | Built on | Added |
|---|---|---|
| D-R39 audiences | The campaign's existing `eligibleCategories`: `['direct']`, `['platform_pass']` or both, always within the gym's FitFlex ceiling and the platform switch | Nothing new; existing campaigns stay `['direct']` |
| D-R37/38 joining on visits | The existing eligibility check and the check-in table | `passVisitsRequired` (1–10, default 1) and `passWindowDays` (7/14/30/60/90, default 30) on the approved terms. A new eligibility answer, `visits_required` |
| D-R40 continuity | Stamps already follow the category each visit used; one enrolment and one reservation per member and campaign | Nothing new, now tested |
| D-R41 welcome credits | The normal stamp rules and ledger keys | `welcomeCredits` (0–3, below the target) on the terms; ledger `via = 'welcome_credit'`; switch off |
| D-R42/43 measurement | Read-only queries | `joinedVia` and `joinEvidence` recorded on each enrolment; `GET /admin/loyalty/campaigns/:id/attribution` |

## Rules

- **What counts as a pass visit:** a valid check-in at that gym, made with a FitFlex Pass (`platform_pass` or a roaming top-up), from a source the terms accept, within the window. At most one counts per East Africa day. Voided, disputed, flagged, hand-entered, sponsored and trainer visits never count. The pass may have expired since.
- **Two ways in.** An active direct membership here, or the visits above. A direct membership wins when both apply. Joining never grants gym access and never creates a subscription.
- **Answers to the member:**
  - a member of the gym with an expired membership, on a direct-only campaign: `membership_expired`
  - a pass holder or recent pass visitor who isn't there yet: `visits_required`
  - neither: `membership_required` or `category_excluded`
  - when the platform or gym ceiling excludes pass visitors: `category_excluded`, whatever the partner set
- **Already in:** a member who joined keeps their place and progress when their visits age out of the window (D-R38). Future stamps follow the visit's own category and the campaign's audience (D-R40).
- **Welcome credits (D-R41, amended by D-R44/D-R45; see below).** At joining, up to `welcomeCredits` of the member's own earlier visits since the campaign started are credited, newest first. Each is judged by the normal stamp rules as if the member had been enrolled since the start.
  - Never twice: the same ledger keys and one stamp per day apply, and a visit credited in an earlier period isn't credited again.
  - Never completes a card.
  - Reversed like any other stamp.
  - A partner can only propose it on terms that FitFlex approves, and only while the switch is on.
- **After a visit (member side):** `GET /me/loyalty/visits/:checkinId` returns an `invitation` when the member isn't taking part at that gym but could join now. Nothing joins them automatically.

## Attribution (read-only, aggregates only)

For one campaign, by how members joined:
- participants
- visits in the 7 to 90 days before and after joining
- pass visitors who later took a direct membership at the gym, with the median days to convert and whether they are still members
- completions
- the partner's estimated reward cost (estimated cost × issued)
- how many participants' visits after joining the settlement engine recorded (count only)

It never reads, computes or changes a payout amount, payment, subscription or settlement figure. Dashboards are M8.

## Migration `20270327090000`

Adds the three terms columns, `joinedVia` and `joinEvidence`, the `welcome_credit` ledger source, and a check that a member's missing-stamp request always names its campaign. Rollback fails closed while any M5B value is in use.

## Not done

- Member-app screens for this are in the M5B app PR.
- Partner screens to set the audience and window are M7.
- Payout amounts per visit are not attributed (only counts).

## Welcome credits: one time only (D-R44, 2026-12-21)
- **When credits apply:** only at the member's **first** enrolment in a campaign (no earlier enrolment of any status). Every rejoin starts at zero, however often. Visits that weren't credited the first time can never be credited later.
- **No retrospective credits:** credits are worked out only at the moment of joining. Switching `LOYALTY_WELCOME_CREDITS` on, or approving terms with credits, gives nothing to members already enrolled or to later rejoins.
- **History stays:** stamps and enrolment history are never deleted. A credited visit disputed later is reversed by an appended entry. A membership change during an enrolment keeps progress (direct and pass stamps sit on one card). Administrative restoration is separate (M8).
- **Concurrency:** simultaneous first enrolments make one enrolment, one reservation and one set of credits (tested).

## Welcome credits: which visits (D-R45)
A visit is credited only if it falls inside **all** of the following:
- `passWindowDays` before joining, and the campaign's own dates (never before it started)
- times the campaign was live (not paused or restricted) and the gym was enabled, from their event history
- the programme's recorded availability: no `programme_disabled` or `gym_disabled` period
- on or after the programme's official first activation
- the campaign's categories and accepted verification sources, with valid status only (voided, disputed, flagged and hand-entered visits never count)
- not already credited or stamped on this campaign (ledger keys)

Platform switches are **not** forced on. The visit is judged on the history of its time, exactly as a live stamp is. When that history can't settle it (an `availability_unknown` period, or no activation on record), the visit is not credited and an `uncertain_availability` item is opened (`detail.purpose = welcome_credit`), following the M4 investigation policy. Credits are capped at three and at one below the target, so they never complete a card.

## Reporting completeness (D-R46)
The attribution report is the starting point. **Actual attributable payout exposure is an outstanding M8 requirement.** The report counts settlement visit rows but never computes amounts, and no payment or settlement calculation was changed.

Kept for M8, never overwritten:
- how and why each member joined (`joinedVia`, `joinEvidence` with the qualifying check-in IDs)
- every stamp's category, source (`via`, including `welcome_credit`) and check-in
- enrolment periods and rejoins
- completion and reward history
- the existing settlement visit rows, which M8 can join to check-ins to cost attributable visits

From these M8 can derive actual attributable payout cost, incremental visits, direct-membership conversion, retention, campaign contribution and welcome-credit use.

## O-1: the card says when the FitFlex Pass has ended (2026-12-21)

Every stamp card still in progress now carries `membershipNotice` in `GET /me/loyalty/cards` (and on each card wherever
cards are returned). It is `'pass_ended'` when all of these hold:
- the campaign takes FitFlex Pass members;
- the member held a FitFlex Pass or top-up at some point;
- none is active now;
- they have no active direct membership at this gym that the campaign also takes.

Otherwise it is `null`. A direct-only card keeps saying `membership_expired` through `eligibility`, as before.

- What does not change:
  - Progress is kept.
  - Earned and issued rewards, and their redemption, are unaffected; the field is information only, and no route reads it.
  - Eligibility verdicts, stamping and check-in are unchanged.
- A completed card never shows it.
- The rule is `membershipNoticeOf` in `src/shared/loyalty-rules.mjs` (pure).
- The response shape is additive: older apps ignore the field.

### A3 amendment (founder, 2026-12-21): what the notice says
`membershipNotice` now names the situation. The app words each one so that it never implies a direct membership counts where only Pass visits qualify, and never suggests an ended Pass affects earned rewards.

| Value | When | Meaning for the member |
|---|---|---|
| `pass_ended_pass_only` | The campaign counts Pass visits only | Only visits with an active FitFlex Pass add stamps. Renew to continue. Stamps are kept. |
| `pass_ended` | Combined campaign; no active Pass and no active membership at this gym | Visits count again with an active Pass or a membership at this gym. Stamps are kept. |
| `pass_ended_membership_counts` | Combined campaign; an active membership at this gym | Visits with that membership keep adding stamps. |
| `pass_ended_reward_kept` | A completed card whose reward is issued | The reward stays valid until its own expiry and can still be redeemed. |

- An in-progress card with a notice also carries `heldRewards`: the member's issued, unexpired rewards at this gym. The app adds "rewards you have already earned stay valid".
- A completed card whose reward is still being prepared shows no notice.
