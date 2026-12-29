# Flexi · testing from Dar es Salaam and Zanzibar: recommendation

2026-12-29. **A recommendation only.** Nothing was deployed, opened to the internet, bought or sent.

## What exists

- One live backend service (BFast) and one Firebase project (`fitflex-af-pilot`) that serves the live portal. **There is no hosted test environment.**
- The test host on the owner's Mac. It works on one Wi-Fi network only.
- Already built and reusable: restricted tester accounts, one-time links (15 minutes), 8-hour sessions, revocation on the server, assigned
  scenarios, the made-up data check and the refusal of production settings.

## Options

| Option | Meets the requirements? | Cost | What it depends on |
|---|---|---|---|
| **1. A small hosted test copy (recommended)** | Yes, with two small code changes | A second BFast service and a small Postgres database: **price not known; ask BFast**. Firebase preview address: expected to fit the current plan; confirm in the console | Your approval of a deployment and the price |
| 2. Private network app on each phone, to the Mac | Partly. Nothing is public, but every tester installs an app and a certificate, and the Mac must stay awake | Depends on the product and number of people | A new outside service, and trust from each tester |
| 3. A public tunnel to the Mac | **No.** It exposes this computer | – | Not recommended |
| 4. Someone carries out the sessions in person, on local Wi-Fi | Yes, no change at all | Travel only | A laptop set up as the test host |

## Recommendation: option 1, kept minimal

1. **Backend:** a second BFast service, `FITFLEX_ENV=uat`, with its own secret and no Firebase, SMS, email, payment or AI provider setting.
2. **Database:** its own Postgres, named `fitflex_uat_*`, holding made-up data only. It shares no server account with production.
3. **Portal:** a Firebase Hosting **preview channel** with an expiry date, built for the test backend. The address is HTTPS and hard to guess, but
   **not secret**: the one-time link and the server are what keep people out.
4. **People:** one account per tester (`uat_kb_tester_<tag>`), only their scenarios, revoked when they finish. No lead account outside the Mac.

| Requirement | How |
|---|---|
| Private HTTPS | Firebase certificate; no certificate to install on phones |
| Isolated database, no production data | Own database; the start-up check refuses real-looking addresses |
| Individual, expiring, revocable access | Exists |
| Assigned scenarios only, no admin permission | Exists; enforced by the server |
| No spending by testers | No provider key on the service; testers have no route to the connector |
| Not customer-facing | The customer switches stay off |

**Code changes needed first** (not made; each needs your approval):

- The test database check accepts a database **on the same computer only**. It must learn to accept one named, approved remote test database over an encrypted connection. This is a safety control, so it needs a careful review.
- The links script must run against that database, and the test backend must accept the preview address.

**One environment for every module, not only Flexi.** The rewards and partner modules already use the same test host tools (`scripts/uat/`), so one hosted copy can serve all of them.

| To ask BFast for a price | Smallest size (an engineering estimate, not measured under load) |
|---|---|
| Backend service | 1 instance, Node 22, 1 shared vCPU, 1 GB memory |
| Postgres | 1 shared vCPU, 1 GB memory, 10 GB disk, daily backup not needed. The Flexi test database is 35 MB today |
| Traffic | Fewer than 20 people at a time |
| Questions | Monthly price; can it be paused between sessions; can the database refuse connections from outside; encrypted connections |

| Already owned | Can it be used again? |
|---|---|
| Firebase project `fitflex-af-pilot` | Yes, for the preview address only. Not its sign-in or its data |
| BFast account | Yes, for a second service. **Never the live service or the live database** |
| The test host tools and tester accounts | Yes |

**Suggested order:** you and one colleague finish the local session first. Host a copy only if its results are worth repeating with more people.

**Decisions:** R-1 host or travel. R-2 the BFast price and who pays. R-3 names, and whether testers are thanked or paid. R-4 the Kiswahili invitation, written by a person.
