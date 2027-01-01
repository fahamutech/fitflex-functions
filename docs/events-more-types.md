# Events beyond running races

Switch: `EVENTS_MORE_TYPES` (off by default; needs `EVENTS_MODULE`). Plan and the owner's open decisions: the Claude Doc "Plan ya aina mpya za events kwenye FitFlex".

## Types

| Type | Distance | Results | Notes |
|---|---|---|---|
| `road`, `trail`, `fun`, `charity`, `virtual` | required | finish time | unchanged |
| `meetup` | none | none | |
| `indoor_cycling` | none | none | a category is a session; its limit is the number of bikes |
| `group_workout` | none | none | bootcamp, aerobics, Zumba, yoga |
| `jog_walk` | optional | none | jogging clubs, walks, bonanza |
| `cycling` | required | finish time | |
| `hiking` | optional | none | |

`src/shared/events-types.mjs` holds one profile per type. The validator, the views, the desk and the results service read the profile, so a new type is a row there, a value in the `event_type_check` CHECK (a migration), and its words in the portal and the app.

## While the switch is off

- `GET /events/options` has no `moreTypes`; an organizer cannot choose an added type (422 on `type`, as for any unknown value); `POST /organizer/events/:id/copy` is 404 `feature_disabled`.
- No public list returns an added type. An event that already has one stays readable by its link and editable by its organizer.

## While it is on

- **Old apps.** `types` in the options probe stays the five running types; the added ones are in `moreTypes`. `GET /events` returns them only to a caller that sends `moreTypes=1`.
- **Free events.** An added type with no paid ticket needs no payout schedule and no refund rule. Once it is out of draft it stays free (`approvedAsFree`), because the payout schedule is locked from submission.
- **Changing the type.** Free in a draft (moving to a type without a distance clears the distances). After submission only between types that ask for the same things (`frozen` otherwise).
- **Copy.** `POST /organizer/events/:id/copy { startsAt? }` makes a draft with the same content and every date moved by the same amount; by default the same weekday and time in the first week at least two days away.
- **Door check-in** (`EVENTS_KIT_OPS`). For an added type without a kit, the scan that hands out a kit at a race means "this person is here". It uses the same route, row and one-scan rule (`EventKitCollection`), without a bib or a collection point; the ticket carries `doorCheckIn: true`, and the notice says "You're checked in". An added type WITH a kit keeps the kit handover; two scans for one place are phase 2.
- **Results.** Types without results answer 409 `results_not_applicable` to imports, entries and releases. A ride is never a personal best or an achievement of a run. Runs recorded in the app can be linked only to running events.

## Not behind the switch: the category limit

`EventCategory.capacity` was shown by the portal as a limit but nothing enforced it: two ticket types of 20 in a category of 20 could sell 40. It now holds for every event, races included. The check is over the sum of the category's ticket types, under a lock on the category row (`src/infra/event-category-capacity.mjs`), in the checkout, in the late-payment rehold, in the quote, in the waitlist, and in what the apps show (`sold_out`, `remaining`). An event that has already sold more than its category limit keeps those places and sells no more.

Lock order everywhere: categories by id, then ticket types by id.

## Still to decide or write

- The consent text people accept (`events-participants.mjs`) still says race category, bib and race kit. It is legal text with a version, so it changes with the new terms, not here.
- Who may host free events without a second verification, the ticket commission and the permit rule: see the plan.
