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
| `IOS_APP_STORE_ID` | The App Store app id the App Store address must name (6 to 12 digits). Default `6828055385`, FitFlex's App Store Connect app id (`fitflex-mobile/docs/ios-testflight-ci.md`). A value that is not an app id is ignored and the default is used. |

**The website pins both app ids as literals** (`com.fitflexafrica.mobile` and `6828055385`, in `fitflex-website`
`store-links.mjs` and `src/assets/js/join.js`) and checks every address again before sending anyone to it. So
`ANDROID_APP_ID` and `IOS_APP_STORE_ID` must not be set to other values without changing the website too: this
backend would then accept and serve an address the `/join` page refuses, and that platform would show as not available.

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
- `iosAppStoreUrl`: exactly `https://apps.apple.com`, then an optional `/<cc>` (two lower-case letters), then `/app/`,
  then an optional `<name>/` (lower-case letters, digits and hyphens only: `[a-z0-9-]+`), then
  `id<IOS_APP_STORE_ID>` — **the FitFlex app's page only**: the id must equal `IOS_APP_STORE_ID`. No query string at
  all and no fragment. Examples: `https://apps.apple.com/app/id6828055385`,
  `https://apps.apple.com/tz/app/fitflex-africa/id6828055385`. Upper case, `. _ ~`, percent-escapes and any other
  character in the name are refused. This is the same rule the website applies (`store-links.mjs`, `join.js`), so an
  address saved here is never one the `/join` page would refuse; `specs/acquisition-rules.specs.mjs` compares the two.

**TestFlight is not pinned to the app, and cannot be.** A public TestFlight link is
`https://testflight.apple.com/join/<code>`, where the code is made up by Apple and says nothing about which app it
opens; FitFlex's public link does not exist yet, so there is no value to compare with. The host and the shape of the
path are checked, nothing more: an admin holding `growth` could save another app's TestFlight link. Every change is
audited with its reason, and once the App Store listing is live the channel moves to the pinned App Store address.

An address must also fit in 300 characters **as it is saved** (a pasted non-Latin name grows when it is
percent-encoded): too long is `400 invalid_url`, as any other address that does not pass.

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
- `visitId`: 16 to 40 of `A-Z a-z 0-9 _ -`, random for each page load, made in the browser, never kept in a cookie
  (the page sends 32 hex characters). One made **only of digits** is not random but a number someone chose: the event
  is dropped.
- `platform`: `android`, `ios`, `desktop`, `other` (anything else is counted as `other`). `lang`: `en`, `sw`
  (anything else is `en`).
- `page`: kept only when, with its query string and fragment removed, it is exactly one of the paths the website
  builds for the page: `/join`, `/join/`, `/sw/join`, `/sw/join/`. Anything else is stored as the empty string (the
  column is `NOT NULL DEFAULT ''`; empty means "not recorded"). No report reads `page`; it only tells the English and
  Swahili pages apart in the raw rows, and it can hold nothing else.
- Attribution values are trimmed and lower-cased and must match `^[a-z0-9][a-z0-9._-]{0,63}$`; a value that does not
  is stored as null and the event is still counted.
- A link can be written by anyone, so a value that fits that pattern but **looks like a phone number or a mailbox**
  is stored as null too: 9 to 15 digits once `. _ -` are removed (`0712345678`, `255-712-345-678`), or a value ending
  in a mailbox domain with the `@` written as a separator (`asha.gmail.com`, `asha-yahoo.co.tz`; gmail, googlemail,
  yahoo, ymail, hotmail, outlook, icloud, protonmail). Shorter numbers, dates (`2027-01-15`) and ad ids of 16 digits
  or more are kept. **Do not use a 9 to 15 digit number as a campaign, partner or ref code**: it will not be counted
  under that code. The same rule applies to `POST /me/acquisition-source`.
- One row per `(visitId, event)`; a repeat is ignored.
- Dropped quietly (still `204`): an unknown event, a malformed `visitId`, an origin not in `ACQUISITION_ORIGINS`,
  no `Origin` header in production, a body over 2 000 characters, anything past 60 events a minute from one address,
  and anything past **3 000 accepted events a minute on one server** whoever sends them (`EVENT_GLOBAL_PER_MINUTE`;
  in memory, so with several servers the real ceiling is servers × 3 000).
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
- **Partner rows** (`partners[]`, at most 200) cover every event and answer where `partner` or `ref` is set. Each
  one is counted in exactly one row, under **one key, the same on both sides: the code (`ref`) when it carries one,
  else the partner name**. The reason: the /join page sends both the name and the code of a link
  (`?partner=gym-msasani&ref=tr-42`), while the app sends only the code the member typed
  (`{ method: "self_reported", heardVia, ref }`). Keyed on the code, the visits and the registrations of one link
  are one row; keyed on the pair (as it was before) they were two rows that never met.
  - `ref` is the row's key when at least one event or answer behind the row carried it as a code, else `null`
    (a row that is only a partner name).
  - `partner` is a **label**, not part of the key: the partner name when every event and answer behind the row that
    names a partner names the same one; `null` when none names one, or when they disagree (two links with the same
    code and different names). Nothing picks a winner.
  - A link with a partner name and no code is keyed on the name. The page shows that name as the code to type
    (it shows `ref`, else `partner`), so a member who types it lands in the same row (`partner` and `ref` then both
    hold the name).
  - **No name is ever mapped to a code or a code to a name.** There is no such table. A visit with only
    `?partner=gym-solo` and an answer with only `ref: "gs-1"` are two rows; so are an answer that names
    `partner: "gym-kino"` with no code and the row of the code `kn-7`. To have one row per link, give every partner
    link a `ref` and print the same code for people to type.
  - The fields of a row are unchanged: `{ partner, ref, visits, storeClicks, registered, checkedIn, paid }`.
- **`web.leads` is 0 today.** `lead_submitted` is in the event list and `POST /public/acquisition/events` stores it
  like any other event, but no client sends it: the /join page (`fitflex-website` `src/assets/js/join.js`) sends
  the other seven only. The one form on /join is the "send me the link by SMS" form (`data-lead="sms_link"`, handled
  in `src/assets/js/site.js`, posted to `/website/leads`); the page would send `lead_submitted` with the same
  `visitId` once that form has been accepted. Until it does, read the figure as "not measured", not as "no leads".
- **Small groups.** In `campaigns[]` and `partners[]`, `checkedIn` and `paid` are `null` when the row's `registered`
  is below 5 (`smallGroupMin` in the answer): with one member behind a unique ref, those two numbers would be that
  person's own check-in and payment status. `registered`, `visits` and `storeClicks` are always numbers, and the
  totals in `attributedFunnel` are not suppressed. Clients must treat `null` as "not shown", not as zero.
- **Trust.** The answer carries `attributionTrust: "client_asserted"`: everything about accounts in it
  (`registrations.attributed`, `attributedFunnel`, `campaigns[].registered/checkedIn/paid`, `partners[]…`) rests on
  what each client said about itself. See "A person's own answer" below.

Web numbers and account numbers are put side by side **only by the campaign key (`source`, `medium`, `campaign`) or
the partner key (`ref`, else `partner`) they carry**. A visit is
never joined to a person, so the report cannot say which visitor became which member. Limits to keep in mind: a visit
with no campaign key in the link cannot be attributed; a person who installs later or on another device is counted
only if the app passes the key on or they answer the question; TestFlight and the stores pass nothing back.

### A person's own answer is client-asserted

`POST /me/acquisition-source` saves what the app sends: `method` (`self_reported` or `link`), `heardVia`, `source`,
`medium`, `campaign`, `partner`, `ref`. **Nothing proves any of it.** `method: "link"` means the app says the person
came by a link, not that the server saw them do so, and anyone with a session can send any partner or ref code once.

So these values are for **marketing counts only**. They must **never** be used to credit a partner, to pay or
calculate a referral reward or commission, or as an input to a payout or settlement. Anything that pays needs its own
server-verified record. The code says the same where the values are checked and saved
(`validateUserSource` in `src/shared/acquisition.mjs`, `saveUserSource` in the service).

### Retention

Job `acquisition-event-purge` (daily, 02:40 UTC; cron export `acquisitionEventPurge` in `functions/jobs.mjs`). While
the gateway is on it deletes `AcquisitionEvent` rows whose day is more than **400 days** ago
(`EVENT_RETENTION_DAYS` in `src/shared/acquisition.mjs`: a year-on-year comparison plus a month). 400 is a default
the owner may change; it is a constant in code, not a setting. The report's longest range is 92 days, so nothing it
shows depends on older rows. With the flag off the job does nothing and rows are kept as they are.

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

- `AppDistributionConfig`: one row (`id = 'default'`). The migration creates it with **Android available** at
  `https://play.google.com/store/apps/details?id=com.fitflexafrica.mobile` (the FitFlex page on Google Play, the link
  the website already uses) and **iPhone not available**: `iosChannel = 'none'`, no TestFlight or App Store address.
  No Apple address is ever seeded. `version` starts at 1 and goes up by one on every change. If the row is ever
  missing, the service recreates it the same way.
- `AcquisitionEvent`: `id, at, day (EAT date), event, platform, lang, page, source, medium, campaign, content,
  partner, ref, visitId`. Indexes on `(day)`, `(day, campaign)`, `(day, partner)`; unique `(visitId, event)`.
- `UserAcquisition`: `userId` (primary key, `ON DELETE CASCADE` to `User`), `method`, `heardVia`, `source`, `medium`,
  `campaign`, `partner`, `ref`, `createdAt`.

Migration: `db/migrations/20270505090000-acquisition-gateway.cjs` (additive; `down` drops the three tables).

## Privacy

- An event row holds **no IP address, no user agent and no hash of either**, and no account. The client address is
  used in memory for the rate limit only.
- Free text cannot get into an event row: `page` is one of four fixed paths or empty, and a campaign value that
  looks like a phone number or a mailbox is not stored.
- Event rows are deleted after 400 days.
- The report does not show check-in or payment counts for a campaign or partner key with fewer than 5 members.
- **No cookies** and no local storage are needed: `visitId` lasts one page load.
- `UserAcquisition` is the only personal row. It holds what the person chose to say, is written once, is never
  returned by the API (only `{ set }`), and is **removed with the account** (cascade; covered in
  `specs/account-deletion-anonymise.specs.mjs`).
- No Apple ID, password or one-time code is collected anywhere.

## Switching on (each step on the owner's go-ahead)

1. Deploy with `ACQUISITION_GATEWAY` unset; the migration adds the three tables and the starting row. Nothing changes.
2. Set `ACQUISITION_ORIGINS` if the website has preview addresses. Leave `ANDROID_APP_ID` and `IOS_APP_STORE_ID`
   unset (see Settings: the website pins both ids).
3. Set `ACQUISITION_GATEWAY=true` and restart. Give `growth` to the staff who manage it.
4. **Check the Android link is served** before the website is pointed here: `GET <API>/public/app-distribution` must
   answer `enabled: true`, `android: { available: true, url: "https://play.google.com/store/apps/details?id=com.fitflexafrica.mobile" }`
   and `ios: { available: false, channel: "none", url: null, beta: false }`. That is the starting row: the `/join`
   page keeps a working Google Play link from the first moment, with no admin save needed.
5. Point the website's `/join` page at `GET <API>/public/app-distribution` and `POST <API>/public/acquisition/events`.
6. **When an iPhone link exists**, an admin with `growth` enters it in the portal: the TestFlight public link with the
   build label and its expiry date (`iosChannel` `testflight`), or the App Store address (`iosChannel` `app_store`),
   then switches iPhone on. Until then the public config reports iPhone as not available.
7. When the App Store listing is approved: save `iosAppStoreUrl`, set `iosChannel` to `app_store`. The link people
   already have keeps working.

To switch off: unset `ACQUISITION_GATEWAY` and restart. The public config answers `{ enabled: false }` again and the
`/join` page should fall back to its built-in links.
