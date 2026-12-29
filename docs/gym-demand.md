# Gym demand and reports (gym directory Phase 6)

Members say which listed gyms they want on FitFlex, and tell FitFlex when something on a listing is wrong. Plan: `docs/gym-directory/04-implementation-roadmap.md` (Phase 6) in the parent repository.

**Off by default.** Every route answers `404 feature_disabled` until `GYM_DIRECTORY`, `GYM_DIRECTORY_PUBLIC` and `GYM_DEMAND` are all on.

## Requests

- One per member and gym. It can be changed or taken back at any time.
- Directory staff see how many asked, how many want to know when it opens and what they are interested in. They can open the list of **who** asked for a gym: names and wishes, no contact details. Each look is recorded in the audit log (`gym_requests_people_viewed`). Owner's decision, 29 December 2026; before that nobody could see names.
- The gym's **owner** sees how many asked and what they want, never who, from the approved claim until the gym opens (then members can pay, and nobody can ask any more). Below 5 requests (`OWNER_MIN_REQUESTS`) they are only told that there are few, because one or two could point at a person.
- The app doesn't say who sees a request (owner's decision, 29 December 2026). So no text may say that a request is anonymous or only counted.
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
| Gym owner | `GET /owner/gym-demand` |
| Directory staff | `GET /admin/gym-demand`, `GET /admin/gym-demand/:id/people`, `GET /admin/gym-reports`, `POST /admin/gym-reports/:id/decision` |

## Turning it on

Merge and deploy (the migration adds two tables), then set `GYM_DEMAND=true` in BFast. To turn it off, remove it: the rows stay.
