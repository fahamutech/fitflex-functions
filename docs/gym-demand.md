# Gym demand and reports (gym directory Phase 6)

Members say which listed gyms they want on FitFlex, and tell FitFlex when something on a listing is wrong. Plan: `docs/gym-directory/04-implementation-roadmap.md` (Phase 6) in the parent repository.

**Off by default.** Every route answers `404 feature_disabled` until `GYM_DIRECTORY`, `GYM_DIRECTORY_PUBLIC` and `GYM_DEMAND` are all on.

## Requests

- One per member and gym. It can be changed or taken back at any time.
- Staff see **numbers only**: how many asked, how many want to know when it opens, and what they are interested in. There is no list of who asked, for staff or for the gym's owner.
- A member who ticked "tell me" gets one message when the gym opens as a partner (`docs/gym-activation.md`). Nobody else is messaged.
- When two listings are merged, their requests count together and each member once.
- Deleting an account deletes its requests.

## Reports

- Kinds: wrong details, closed, moved, duplicate, other. The same thing said twice by one member is one report while it is open.
- A report never changes a listing by itself. Staff correct the listing in the directory, then close the report as done or dismissed.
- Staff do not see who sent it. When the member's account goes, their words go too.

## Routes

| Who | Route |
|---|---|
| Member | `GET /me/gym-requests`, `PUT` and `DELETE /directory/gyms/:id/request`, `POST /directory/gyms/:id/report` |
| Directory staff | `GET /admin/gym-demand`, `GET /admin/gym-reports`, `POST /admin/gym-reports/:id/decision` |

## Turning it on

Merge and deploy (the migration adds two tables), then set `GYM_DEMAND=true` in BFast. To turn it off, remove it: the rows stay.
