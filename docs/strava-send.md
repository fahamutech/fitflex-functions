# Send a run to Strava (`STRAVA_SEND`)

A member who recorded a run in FitFlex can send it to their own Strava, with its route, one run at a time.

**Off by default.** With the switch off, or any of the four settings missing, every route answers `404 feature_disabled` and nothing is ever sent to Strava.

## How it works

1. **Connect.** The app asks for a link (`POST /me/strava/connect`) and opens it. Strava asks the member whether FitFlex may upload, then sends their browser to `GET /strava/callback`, which says to go back to the app.
2. **Send.** On a recorded run the member taps "Send to Strava". The server turns the saved track into a GPX file, uploads it, and asks Strava for about four seconds whether it has read it. Later the app can ask again.
3. **Once.** A run is sent once, also with two taps together. A run Strava already has counts as sent.
4. **Stop.** In the app under Privacy & data, or in Strava. FitFlex deletes the tokens and tells Strava. Runs already on Strava stay there.

Only runs FitFlex recorded itself can be sent: not a run typed in by hand, and not one from a watch, which may have come from Strava.

## One way only

Strava's API policy (June 1, 2026) lets an app show a member's Strava data only to that member, keep it for 7 days at most, and not use it in a product that competes with Strava. So FitFlex asks only for `activity:write` and reads no activities. Nothing from Strava feeds a challenge, a leaderboard, a feed or Flexi AI.

Kept: the two tokens (sealed with `STRAVA_TOKEN_KEY`, bound to the member), and that a run was sent and when. Not kept: anything about the person's Strava profile, or the number Strava gives the activity. The link to it is passed on once and not stored.

Never logged: a token, a code, a place, a run's name.

## Settings (BFast)

| Name | What |
|---|---|
| `STRAVA_SEND` | `true` turns it on |
| `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET` | from the Strava developer page |
| `STRAVA_REDIRECT_URL` | `https://<this server>/strava/callback`; its domain is the "callback domain" on the Strava page |
| `STRAVA_TOKEN_KEY` | 32 random bytes in base64 (`openssl rand -base64 32`). Changing it makes everybody connect again |

## Before turning it on

- [ ] A FitFlex account on Strava with a paid subscription, which Strava asks for before it gives an app its keys. Opening it and accepting Strava's API agreement is the owner's to do.
- [ ] Read section 5.2 of Strava's API policy (no use that competes with Strava) with the lawyer: FitFlex records runs too, and Strava may refuse.
- [ ] Privacy Policy: a run's route, times and name go to Strava when the member asks for it.
- [ ] Strava's own "Connect with Strava" button picture and brand rules. The draft uses plain words and no Strava logo.
- [ ] A real run sent from a phone, with a real Strava account.
- [ ] A new Strava app serves 1 person, then 10 once it is raised on the Strava page. More than that needs Strava's review. Until then the next person sees "cannot connect more people right now".
- [ ] Deploy (the migration adds two tables), set the settings, then send an app built with `STRAVA_SEND=true`.

## To know

- Strava changes its API address on June 1, 2027 (`API` in `src/services/strava-service.mjs`).
- The state in the link says which member is connecting. Somebody who is sent another member's link and agrees on Strava's page would connect their Strava to that member, who could then put runs on it until the permission is ended. Opening the app by link after Strava would close this; worth doing before a wide release.
- Turning the switch off stops everything but leaves the tokens in the table.
