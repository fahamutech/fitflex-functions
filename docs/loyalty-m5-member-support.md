# FitFlex Rewards (Loyalty) · M5 support for the member app

Small additions the member screens need. Same flags as the other member routes (`LOYALTY` + `LOYALTY_ENROLMENT`, both off). No migration, no new flag, no write to a check-in or the stamp ledger.

| Route | Purpose |
|---|---|
| `GET /me/loyalty/visits` | My check-ins of the last 90 days at gyms where I have a card, each with what it did |
| `GET /me/loyalty/visits/:checkinId` | One visit and its card. The app polls this after a check-in |
| `POST /me/loyalty/visits/:checkinId/report` | Ask FitFlex to check a missing stamp → `{ reference, status }` |

- **Status:** `stamped`, `reversed`, `under_review`, `pending`, `not_counted` (with a member-safe reason). An unstamped visit is judged by the stamp processor's own dry run, so there is no second set of rules.
- **Reinstated but not yet restored**, or stamp processing switched off: `pending`. Visits that could never count are still explained, so nothing is promised falsely.
- **Internal reasons stay internal:** stamp history says `visit_not_valid`, `visit_confirmed` or `corrected`, never why a visit was disputed or flagged.
- **A request** opens one `missing_stamp` item per visit in the existing queue (audited, 10 requests a minute shared with joining and leaving). It is refused for a visit that is stamped, not eligible, or under an hour old. An open request blocks finalisation until an admin resolves it, like every other item.
- **A request and its campaign.** A request always names the campaign the visit belongs to (the one whose rules it met at the time), including when availability that day is uncertain. It holds up only that campaign. It takes the campaign's row lock, so it cannot slip in between the finaliser's last check and the release of rewards. If the campaign has already closed, the request becomes a `post_final_correction` for a person.
- **Answered by the stamp.** When the visit gets its stamp, the request is resolved as `stamp_allocated` by the system and audited. Nothing else is ever closed this way: investigations and reward reviews stay for a person.
- **Cleared members.** Resolving an investigation as `dismissed` lets the member join other campaigns, but not the one they were removed from: their old place and reservation are kept as they are. Putting them back (reinstating the enrolment, or releasing the place so they can rejoin) needs an admin route in **M8**.
- **Cards** now also carry `gymName`, reward and terms details, `campaignStartsAt` and `lastQualifyingVisitAt`.
- **Privacy fix:** a card of a member FitFlex removed says `removed_by_fitflex`. It used to say `removed_suspected_fraud`.

## Local demo for UAT

`scripts/uat/rewards-demo.mjs <output.json>` seeds two gyms, two campaigns and four synthetic members through the real services. It refuses any database that is not an isolated `fitflex_ci_*` or `fitflex_uat_*` one. The output holds local test sessions; keep it out of git.

## Refinements (2026-12-20)

- **Cards** carry `gymImage` (the gym's first public photo, the one members already see on the gym page, only when under 200 KB) and, for a card in progress, `eligibility` (for example `membership_expired`). So the app no longer asks for the campaign again.
  - Partner logos are **not** used: gyms uploaded them for their own home screen only, and member-facing use needs a founder decision.
- **Visits** carry `reportableFrom` (one hour after the visit, while it is pending) and `request`, the member's latest request about it: `open` or `answered`, with an outcome of `stamp_added`, `claim_upheld`, `no_stamp` or `closed`. The reviewer's note is never sent.
- **Paging:** cards and visits return `next`. Pass it back as `?cursor=` to get the next page, newest first, with no gaps or repeats. Cards default to 50 (at most 100); visits default to 30 (at most 50, within 90 days).
