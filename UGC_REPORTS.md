# Reporting reviews and enquiry threads

Slice **R8-A** (App Store guideline 1.2, user-generated content). People could already report a person, an activity,
a comment or a group (`POST /social/reports`), and moderators act on those in the admin queue. This slice lets the
same mechanism take **reviews** (gym, trainer, product) and **enquiry threads** (member ↔ trainer, buyer ↔ vendor),
and lets a moderator take them down from the same queue.

It ships **dormant** behind `UGC_REPORTS_EXTENDED`, off by default. While it is off, the five new target types are
unknown types (`400 invalid_report`, as any made-up type), the route is member-only as before, and nothing new is
written.

One thing applies whatever the flag says: a product review now has a `status`, and only `published` product reviews
are shown or counted. Every existing review is `published`, so nothing moves until a moderator hides one.

Rules: `src/services/social-report-targets.mjs`. Queue: `src/services/social-service.mjs` (`report`, `listReports`,
`resolveReport`). Routes: `functions/social.mjs`. Specs: `specs/social-report-targets.specs.mjs`.

## Settings

| Variable | Meaning |
| --- | --- |
| `UGC_REPORTS_EXTENDED` | `true` to accept the new target types and admit the extra roles. Off by default. |

## Migration

`20270506090000-product-review-moderation.cjs` (additive): `ProductReview` gains `status` (`published` default |
`hidden`, checked), `moderatedBy`, `moderatedAt`. Down drops the three columns.

## Filing a report

`POST /social/reports` — body `{ targetType, targetId, reason? }` (`reason` is cut at 500 characters).

| `targetType` | `targetId` | Who may report (flag on) |
| --- | --- | --- |
| `user`, `activity`, `comment`, `group` | as before | `member` only — unchanged, flag on or off |
| `gym_review` | `GymReview.id` | any admitted role |
| `trainer_review` | `TrainerReview.id` | any admitted role |
| `product_review` | `ProductReview.id` | any admitted role |
| `trainer_enquiry` | `TrainerEngagement.id` | the member who wrote, or the trainer it was sent to |
| `shop_enquiry` | `MarketplaceEnquiry.id` | the buyer, the vendor account, or that vendor's staff holding `customers` |

Admitted roles for the five new types: `member`, `trainer`, `vendor`, `vendor_staff`, `gym_operator`, `gym_staff`.
Vendor staff must be active staff of the vendor named in their token.

Answers:

| Status | Body | When |
| --- | --- | --- |
| `201` | `{ report: { id, status: "open" } }` | a new report |
| `200` | `{ report: { id, status: "open" } }` | new types only: the caller already has an open report on this target; that report is returned and no row is added |
| `400` | `{ error: "invalid_report" }` | unknown `targetType` (including the new types while the flag is off), or `targetId` missing / not a string |
| `401` | `{ error: "unauthenticated" }` | no session |
| `403` | `{ error: "forbidden", requiredRoles }` | a role that is not admitted for this target type (`requiredRoles` is `["member"]` for the old types and for everything while the flag is off) |
| `403` | `{ error: "vendor_staff_inactive" }` | new types: vendor staff who are disabled or not staff of the vendor in their token |
| `429` | `{ error: "rate_limited", retryAfterSeconds }` + `Retry-After` | new types: more than 10 reports a minute by one reporter (counted per server, in memory, like the other limiters; repeats and 404s count) |
| `404` | `{ error: "not_found" }` | new types: the review does not exist or is already hidden; or the thread does not exist **or the caller is not one of its two parties** — the same answer, so a thread's existence is never revealed |

Errors are codes only (as on the rest of `/social/*`); the apps show the bilingual text. No server-written message was
added.

The old types keep their behaviour exactly: member-only, no existence check, no de-duplication.

## What a moderator sees

`GET /admin/social/reports?status=open|actioned|dismissed` (admin, scope `social`) — unchanged shape; each report
carries `target`, `null` when the reported thing no longer exists. For the new types:

- `gym_review`, `trainer_review`, `product_review`:
  `{ text, rating, author, subjectId, subjectName, status }` — `author` is the short public name ("Aisha M.", or the
  deleted-member label), `subjectName` the gym, trainer or product, `status` `published | flagged | hidden`
  (`published | hidden` for a product review).
- `trainer_enquiry`:
  `{ status, parties: [{ role: "member", name }, { role: "trainer", name }], messages: [{ from: "member" | "trainer", text, at }] }`
- `shop_enquiry`:
  `{ status, subject, parties: [{ role: "customer", name }, { role: "vendor", name }], messages: [{ from: "customer" | "vendor", text, at }] }`

A thread shows its last 50 messages. No account ids, phone numbers or emails of the people are included. Note that a
reported thread is a private conversation: it becomes readable by admins holding `social` only once one of its two
parties has reported it.

Reports filed while the flag was on stay listed and can be resolved after it is turned off.

## Acting on a report

`POST /admin/social/reports/:id/resolve` (admin, scope `social`) — body `{ action }`.

| Target | `remove` does | Other actions |
| --- | --- | --- |
| `gym_review`, `trainer_review` | the existing moderation hide (`moderate({ action: 'hide' })`): status `hidden`, `moderatedBy/At`, the gym's or trainer's rating and review count worked out again | `dismiss` |
| `product_review` | status `hidden`, `moderatedBy/At`; `Product.rating` / `reviewCount` worked out again from the published reviews (none left → 0 / 0); it leaves the product page and the store page | `dismiss` |
| `trainer_enquiry` | thread status → `closed` (the state a trainer's own "close" sets) | `dismiss` |
| `shop_enquiry` | thread status → `resolved` (the state a vendor's own "resolve" sets) | `dismiss` |

`clear_username` stays for `user` reports only (`400 invalid_action` otherwise). A target that has already gone
(for example the member deleted the review) is still resolved. Answers: `200 { resolved: true }`,
`404 not_found` (no such open report), `400 invalid_action`.

Audit: `social_report.remove | dismiss` as before, plus the moderation row of the path used
(`gym_review_hide`, `trainer_review_hide`, `product_review_hide`).

## Known limits

- **Closing a thread does not remove its messages or stop the conversation.** Neither thread table has a hidden,
  blocked or archived state. A member's follow-up reopens a closed trainer thread, and a vendor's reply reopens a
  resolved shop thread, exactly as before this slice. Hiding messages or blocking a party needs a schema decision.
- A hidden gym or trainer review can be restored on the existing review moderation routes. A hidden product review
  has no restore route yet (`shopService.moderateProductReview({ action: 'restore' })` exists; no endpoint calls it).
- Two simultaneous first reports by one person on one target can both be saved (there is no unique index).
- The admin `shop:recompute-stats` repair counts published product reviews only, as the live path does.
