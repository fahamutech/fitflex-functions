# Acquisition gateway

Initiative **IOS**. FitFlex has one permanent install link, `www.fitflex.africa/join`. It sends Android visitors to
Google Play and iPhone visitors to a public TestFlight link now and to the App Store later, so a printed link or QR
code never has to change. This module is the backend of that link:

- the centrally managed store addresses (one row, changed by an admin, audited);
- cookie-less events from the `/join` page;
- a signed-in person's own "how did you hear of us", saved once;
- a funnel report for admins;
- a daily check that warns operations before the TestFlight build expires.

It ships **dormant**. Everything is behind one switch, `ACQUISITION_GATEWAY`, off by default. While it is off the
public config answers `200 { "enabled": false }`, every other route answers `404 feature_disabled` (before sign-in is
checked), the job does nothing, and nothing reads or writes the new tables.

Rules: `src/shared/acquisition.mjs`. Service: `src/services/acquisition-service.mjs`. Routes: `functions/acquisition.mjs`.

## Settings

| Variable | Meaning |
| --- | --- |
| `ACQUISITION_GATEWAY` | `true` to open the module. Off by default. |
| `ACQUISITION_ORIGINS` | Comma-separated origins allowed to send events. Default `https://www.fitflex.africa,https://fitflex.africa`. An entry `https://*.example.pages.dev` allows every preview address under it. |
| `ANDROID_APP_ID` | The Android package the Google Play address must name. Default `com.fitflexafrica.mobile`. |

Already existing and used here: `NODE_ENV` (a request with no `Origin` header is counted only when it is not
`production`), `PUBLIC_DOCS_TRUSTED_PROXY_HOPS` (how the client address is read for the rate limit), `OPS_ALERT_EMAILS`
(who is emailed about a high-severity operations exception).

New portal permission: `growth` (super-admins pass every scope).

## Routes

| Route | Who | What |
| --- | --- | --- |
| `GET /public/app-distribution` | Anyone | Flag off: `{ enabled: false }`. On: `{ enabled: true, version, android: { available, url }, ios: { available, channel, url, beta }, maintenance: { en, sw }, iosInstructions: { en, sw }, verifiedAt }`. `ETag`, `Cache-Control: public, max-age=300`, `304` on `If-None-Match`. |
| `POST /public/acquisition/events` | Anyone, from the website's origins | One event. Always `204`. |
| `GET /me/acquisition-source` | Any signed-in account | `{ set: boolean }` |
| `POST /me/acquisition-source` | Any signed-in account | Saved once: `{ saved: true }` or `{ saved: false, reason: "already_set" }`. |
| `GET /admin/app-distribution` | Admin with `growth` | The whole row, `expiry: { daysLeft, state }`, and `history` (last 20 changes). |
| `PUT /admin/app-distribution` | Admin with `growth` | Change it. Needs `reason` and `expectedVersion`. |
| `GET /admin/acquisition/overview?from=&to=` | Admin with `growth` | The funnel, East Africa Time days, at most 92. |

Browsers on other origins can read the public routes: the server (bfast-function) answers every request with
`Access-Control-Allow-Origin: *` and handles preflight itself; no credentials are involved.

### Store addresses

The `/join` page sends people wherever this backend says, so an address is accepted **only** when it is:

- `androidUrl`: `https://play.google.com/store/apps/details?id=<ANDROID_APP_ID>` (also allowed: `hl`, `gl`, `referrer`);
- `iosTestflightUrl`: `https://testflight.apple.com/join/<6 to 16 letters or digits>`, nothing after it;
- `iosAppStoreUrl`: `https://apps.apple.com/[cc/]app/[name/]id<6 to 12 digits>`.

https only, no `user@`, no port, no other host. The check runs when an admin saves **and again on every public read**:
a stored address that no longer passes is not served and its platform is reported as not available. `""` or `null`
clears an address. A platform cannot be switched on without the address of its channel
(`400 channel_url_missing { field }`); the table has the same rule as a constraint.

The public answer never includes the build expiry, who changed the row, or the iOS address that is not in use.

`PUT` errors: `400 reason_required`, `400 expected_version_required`, `400 nothing_to_change`,
`400 invalid_url { field }`, `400 invalid_date { field }` (an unparseable `lastVerifiedAt` or
`testflightBuildExpiresAt`), `400 invalid_field { field }`, `400 channel_url_missing { field }`,
`409 version_conflict { currentVersion }`. The change and its `AuditLog` row (action `app_distribution.update`,
target `AppDistributionConfig:default`, the changed fields before and after) are saved in one transaction.

Each server keeps the public answer for 30 seconds (dropped at once on the server that saves a change), and clients
may keep it for 5 minutes. A change therefore reaches every visitor within about 6 minutes.

### Events

`{ event, visitId, platform, lang, page, attribution: { source, medium, campaign, content, partner, ref } }`

- `event`: `page_view`, `platform_detected`, `platform_selected`, `android_click`, `ios_testflight_click`,
  `ios_app_store_click`, `partner_click`, `lead_submitted`. The list lives in `src/shared/acquisition.mjs`
  (`ACQUISITION_EVENTS`); the column is plain text, so adding an event needs no migration.
- `visitId`: 16 to 40 of `A-Z a-z 0-9 _ -`, random for each page load, made in the browser, never kept in a cookie.
- `platform`: `android`, `ios`, `desktop`, `other` (anything else is counted as `other`). `lang`: `en`, `sw`
  (anything else is `en`). `page`: a path; the query string is removed.
- Attribution values are trimmed and lower-cased and must match `^[a-z0-9][a-z0-9._-]{0,63}$`; a value that does not
  is stored as null and the event is still counted.
- One row per `(visitId, event)`; a repeat is ignored.
- Dropped quietly (still `204`): an unknown event, a malformed `visitId`, an origin not in `ACQUISITION_ORIGINS`,
  no `Origin` header in production, a body over 2 000 characters, and anything past 60 events a minute from one address.
- The page sends the JSON as `text/plain` with `navigator.sendBeacon` (a "simple" request, so no CORS preflight),
  exactly as it does for `/website/events`; `application/json` is accepted too.

### Report

- **visits**: distinct `visitId` with a `page_view` in the range.
- **storeClicks**: distinct `visitId` with `android_click`, `ios_testflight_click` or `ios_app_store_click`.
- **registrations.total**: `User` rows with `userType = 'member'` whose `createdAt` is in the range.
- **attributed**: such a member with a `UserAcquisition` row whose `method` is `link` or that names a campaign,
  partner or ref. **selfReported**: a member with a row that is not attributed. **unattributed**: no row.
- **checkedIn**: at least one `Checkin` row (`memberId`) whose `status` is not `voided`.
- **paid**: at least one `PaymentRequest` row (`memberId`) with `status = 'approved'` that is a member product
  (`partnerNoticeId` is null: a partner paying a partner invoice does not count).
- `campaigns` is the top 100 by visits; the row with null keys is traffic and answers that carry no campaign.
  `partners` lists rows where `partner` or `ref` is set.

Web numbers and account numbers are put side by side **only by the campaign or partner key they carry**. A visit is
never joined to a person, so the report cannot say which visitor became which member. Limits to keep in mind: a visit
with no campaign key in the link cannot be attributed; a person who installs later or on another device is counted
only if the app passes the key on or they answer the question; TestFlight and the stores pass nothing back.

### TestFlight expiry

Job `testflight-expiry-check` (daily, 05:10 UTC; cron export `testflightExpiryCheck` in `functions/jobs.mjs`). While
TestFlight is the channel in use and switched on:

- a **high** operations exception when the recorded expiry is 30, 14 and 7 days away and when it has passed
  (`dedupeKey testflight-expiry:<build label, or the expiry time when there is no label>:<30|14|7|expired>`), which the
  existing staff alert job emails to `OPS_ALERT_EMAILS`;
- a **medium** one when no expiry date is recorded (`testflight-expiry:<build label or "unlabelled">:missing`).

Each build and threshold alerts once: an alert a person resolved or ignored is not raised again, and alerts that no
longer apply (a newer build, a later threshold, another channel) are closed by the job. Apple does not tell this
backend when a build expires: an admin records `testflightBuildLabel` and `testflightBuildExpiresAt` with each build.

## Data

- `AppDistributionConfig`: one row (`id = 'default'`). The migration creates it **empty**: no addresses, both
  platforms unavailable. `version` goes up by one on every change.
- `AcquisitionEvent`: `id, at, day (EAT date), event, platform, lang, page, source, medium, campaign, content,
  partner, ref, visitId`. Indexes on `(day)`, `(day, campaign)`, `(day, partner)`; unique `(visitId, event)`.
- `UserAcquisition`: `userId` (primary key, `ON DELETE CASCADE` to `User`), `method`, `heardVia`, `source`, `medium`,
  `campaign`, `partner`, `ref`, `createdAt`.

Migration: `db/migrations/20270505090000-acquisition-gateway.cjs` (additive; `down` drops the three tables).

## Privacy

- An event row holds **no IP address, no user agent and no hash of either**, and no account. The client address is
  used in memory for the rate limit only.
- **No cookies** and no local storage are needed: `visitId` lasts one page load.
- `UserAcquisition` is the only personal row. It holds what the person chose to say, is written once, is never
  returned by the API (only `{ set }`), and is **removed with the account** (cascade; covered in
  `specs/account-deletion-anonymise.specs.mjs`).
- No Apple ID, password or one-time code is collected anywhere.

## Turning it on (each step on the owner's go-ahead)

1. Deploy with `ACQUISITION_GATEWAY` unset; the migration adds the three tables and the empty row. Nothing changes.
2. Set `ACQUISITION_ORIGINS` if the website has preview addresses; confirm `ANDROID_APP_ID` if the package differs.
3. Set `ACQUISITION_GATEWAY=true` and restart. Give `growth` to the staff who manage it.
4. In the portal, enter the real Google Play and TestFlight addresses, the build label and its expiry date, then
   switch each platform on. Until then the public config reports both platforms as not available.
5. Point the website's `/join` page at `GET <API>/public/app-distribution` and `POST <API>/public/acquisition/events`.
6. When the App Store listing is approved: save `iosAppStoreUrl`, set `iosChannel` to `app_store`. The link people
   already have keeps working.

To switch off: unset `ACQUISITION_GATEWAY` and restart. The public config answers `{ enabled: false }` again and the
`/join` page should fall back to its built-in links.
