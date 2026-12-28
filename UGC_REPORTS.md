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

Two more things apply whatever the flag says, because they are how a hidden product review is seen and put back:
`POST /admin/product-reviews/:id/moderate` (new, below), and `mine` on the product reviews a signed-in person is
shown (below).

Rules: `src/services/social-report-targets.mjs`. Queue: `src/services/social-service.mjs` (`report`, `listReports`,
`resolveReport`). Account deletion: `src/services/social-report-erasure.mjs`. Routes: `functions/social.mjs`,
`functions/shop.mjs`. Specs: `specs/social-report-targets.specs.mjs`, `specs/account-deletion-anonymise.specs.mjs`.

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
| `gym_review` | `GymReview.id` | any admitted role, except the review's own author |
| `trainer_review` | `TrainerReview.id` | any admitted role, except the review's own author |
| `product_review` | `ProductReview.id` | any admitted role, except the review's own author |
| `trainer_enquiry` | `TrainerEngagement.id` | the member who wrote, or the trainer it was sent to |
| `shop_enquiry` | `MarketplaceEnquiry.id` | the buyer (**any signed-in role**), the vendor account, or that vendor's staff holding `customers` |

Admitted roles for the reviews and `trainer_enquiry`: `member`, `trainer`, `vendor`, `vendor_staff`, `gym_operator`,
`gym_staff`. Vendor staff must be active staff of the vendor named in their token.

`shop_enquiry` admits **every signed-in role** (`corporate_hr`, `event_organizer`, `organizer_staff` and `admin`
as well): `POST /me/marketplace-enquiries` asks for a session and no particular role, so an account of any role can
be the buyer of a thread, and a buyer must be able to report it. Being let in decides nothing: the caller still has
to be the thread's buyer, its vendor, or that vendor's staff, and everyone else gets `404 not_found`. A trainer
enquiry needs no such widening: only `member` sessions can open one and only `trainer` sessions answer it.

Answers:

| Status | Body | When |
| --- | --- | --- |
| `201` | `{ report: { id, status: "open" } }` | a new report |
| `200` | `{ report: { id, status: "open" } }` | new types only: the caller already has an open report on this target; that report is returned and no row is added |
| `400` | `{ error: "invalid_report" }` | unknown `targetType` (including the new types while the flag is off), or `targetId` missing / not a string |
| `401` | `{ error: "unauthenticated" }` | no session |
| `403` | `{ error: "forbidden", requiredRoles }` | a role that is not admitted for this target type (`requiredRoles` is `["member"]` for the old types and for everything while the flag is off) |
| `400` | `{ error: "own_content" }` | new types: the review is the caller's own (they can edit or delete it instead) |
| `403` | `{ error: "vendor_staff_inactive" }` | new types: vendor staff who are disabled or not staff of the vendor in their token |
| `403` | `{ error: "reporter_account_required" }` | new types: the session has no account row to file the report under (only the built-in super-admin; it can be the buyer of a shop thread) |
| `429` | `{ error: "too_many_open_reports", limit: 20 }` | new types: the caller already has 20 **open** reports on the new types. A repeat of one of them still answers `200` |
| `429` | `{ error: "rate_limited", retryAfterSeconds }` + `Retry-After` | new types: more than 10 reports a minute by one reporter (counted per server, in memory, like the other limiters; repeats and 404s count) |
| `404` | `{ error: "not_found" }` | new types: the review does not exist or is already hidden; or the thread does not exist **or the caller is not one of its two parties** — the same answer, so a thread's existence is never revealed |

Errors are codes only (as on the rest of `/social/*`); the apps show the bilingual text. No server-written message was
added.

Order of the checks on a new type: role → 10 a minute → target exists / caller is a party (`404`) → own review
(`400`) → account row (`403`) → repeat (`200`) → 20 open (`429`).

The old types keep their behaviour exactly: member-only, no existence check, no de-duplication, no rate limit and no
ceiling on open reports.

### `mine` on product reviews

So that the app offers "Report" on other people's reviews only, the reviews in `GET /shop/products/:id` and
`GET /shop/vendors/:id` are now `{ id, productId, rating, comment, createdAt, mine }`: `mine` is `true` on a review
the signed-in caller wrote and `false` on the others. The author's id is still never returned. Flag on or off.

## What a moderator sees

`GET /admin/social/reports?status=open|actioned|dismissed&limit=&cursor=` (admin, scope `social`) →
`{ reports: [...], nextCursor }`.

- **Order.** `open` reports come **oldest first**, so a burst of new reports can never push an older one out of
  reach. `actioned` and `dismissed` come newest first. (Before this change every status was newest first and only the
  newest 200 could be seen.)
- **Pages.** `limit` is the page size (default 200, at most 200). `nextCursor` is `null` on the last page; otherwise
  send it back as `cursor` for the next page (the convention of `GET /admin/audit-log`). A cursor that cannot be read
  is `400 { error: "invalid_filter", field: "cursor" }`.

Each report carries `target`, `null` when the reported thing no longer exists. For the new types:

- `gym_review`, `trainer_review`, `product_review`:
  `{ text, rating, author, subjectId, subjectName, status }` — `author` is the short public name ("Aisha M.", or the
  deleted-member label), `subjectName` the gym, trainer or product, `status` `published | flagged | hidden`
  (`published | hidden` for a product review).
- `trainer_enquiry`, **while the report is open**:
  `{ status, parties: [{ role: "member", name }, { role: "trainer", name }], messages: [{ from: "member" | "trainer", text, at }] }`
- `shop_enquiry`, **while the report is open**:
  `{ status, subject, parties: [{ role: "customer", name }, { role: "vendor", name }], messages: [{ from: "customer" | "vendor", text, at }] }`
- `trainer_enquiry` and `shop_enquiry`, **once the report is actioned or dismissed**: `{ status, parties }` only. There
  is no `messages` key and no `subject` key.

A review text and each message text are cut at 1 000 characters; `subject` is always a string or `null`, cut at 200.
A thread shows its last 50 messages. No account ids, phone numbers or emails of the people are included.

### When an admin can read a thread

A reported thread is a private conversation between two people. An admin holding `social` can read it (its last 50
messages and its subject) **only while there is an open report on it by one of its two parties**, and only through
that report's row in this list:

- before either party reports it: never;
- from the moment a party reports it until that report is resolved (`remove` or `dismiss`): yes;
- after that report is resolved: no. The row stays in the `actioned` / `dismissed` list with the parties' names and
  the thread's status, and nothing that was written;
- if a party reports the thread again, it is readable again until that report is resolved.

There is no other admin route that returns either kind of thread.

### Who filed it

A report on one of the new types also carries (the four original types do not):

| Field | Value |
| --- | --- |
| `reporterRole` | the reporter's role (`member`, `trainer`, `vendor`, `vendor_staff`, `gym_operator`, `gym_staff`, …); `null` if the account is gone |
| `reporterIsSubjectOwner` | reviews: `true` when the reporter is the reviewed business itself — the vendor of the product or that vendor's staff, the trainer reviewed, or an operator or staff of the gym (the gyms on their account row); `false` otherwise. `null` for a thread and when the review is gone |
| `reporterParty` | threads: which side reported it — `member` \| `trainer` (trainer enquiry), `customer` \| `vendor` (shop enquiry). `null` for a review and when the thread is gone |

A `true` in `reporterIsSubjectOwner` is not a reason to dismiss: it tells the moderator the report comes from the
party with an interest in the review disappearing.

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
(`gym_review_hide`, `trainer_review_hide`, `product_review_hide`). When `remove` closes a thread, the
`social_report.remove` row also records the state the thread was in: `before: { status: "open", threadStatus }` and
`after: { targetType, targetId, threadStatus: "closed" | "resolved" }` (no `threadStatus` when the thread was already
gone).

## Putting a hidden product review back

`POST /admin/product-reviews/:id/moderate` (admin, scope `social`; **new endpoint**, not behind the flag) — body
`{ action: "hide" | "restore" }`, the same pattern and scope as `POST /admin/gym-reviews/:id/moderate` (a product
review has no `flag` state).

- `200 { ok: true, reviewId, status: "hidden" | "published" }`; `Product.rating` / `reviewCount` are worked out again
  from the published reviews; `moderatedBy` / `moderatedAt` are set.
- `400 invalid_action`, `404 review_not_found`, `401`, `403` (not an admin, or no `social` scope).
- Audit: `product_review_hide` / `product_review_restore`, `before` / `after: { status }`.

## Account deletion

`SocialReport.reason` is one person's words about another. When an account is deleted
(`src/services/social-report-erasure.mjs`, one of the erasure steps, in the same transaction):

- reports **filed by** the account go with it (foreign key, as before);
- reports **about** the account — the account itself (`user`), a review the person wrote, a thread the person was a
  party to (their threads are deleted with the account; a deleted vendor's remaining threads are matched by id), and
  the reviews of a deleted trainer:
  - **open** → the report row is deleted. Nobody is left to moderate and the thread or text it pointed at is gone
    or emptied;
  - **actioned / dismissed** → the row stays **without its `reason`**. Who decided what, and when, is the moderation
    record (the `social_report.*` audit rows point at it); only the free text goes.

Thread reports whose thread no longer exists, and trainer-review reports whose review no longer exists, are treated
the same way whenever any account is deleted (the deleted rows cannot be told apart afterwards; a trainer review
its author deleted is caught as well). Not covered: reports
on a deleted person's **activity**, **comment** or **group** (the four original types): the target goes with the
account, the report row and its `reason` stay.

## Known limits

- **Closing a thread does not remove its messages or stop the conversation.** Neither thread table has a hidden,
  blocked or archived state. A member's follow-up reopens a closed trainer thread, and a vendor's reply reopens a
  resolved shop thread, exactly as before this slice. Hiding messages or blocking a party needs a schema decision.
- The four original types (`user`, `activity`, `comment`, `group`) are live today and were left as they are: no rate
  limit, no ceiling on open reports, no de-duplication, no existence check. One member can still file any number of
  them; listing open reports oldest first and paging means that can no longer hide older reports, but it can still
  make the queue long.
- The ceiling of 20 open reports is counted in the service, not by a constraint: two simultaneous requests can pass it
  by one.
- `reporterIsSubjectOwner` for a gym reads the gyms on the reporter's account row; a staff member whose access comes
  only from an organisation membership (and not the row) shows `false`.
- Two simultaneous first reports by one person on one target can both be saved (there is no unique index).
- The admin `shop:recompute-stats` repair counts published product reviews only, as the live path does.
