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
- **Welcome credits (D-R41).** At joining, up to `welcomeCredits` of the member's own earlier visits since the campaign started are credited, newest first. Each is judged by the normal stamp rules as if the member had been enrolled since the start.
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
