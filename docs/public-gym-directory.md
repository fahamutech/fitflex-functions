# Public gym directory read (gym directory Phase 3)

One read of the gyms FitFlex lists for information only, for the member app and the website. Built once, used by both.

**Off by default.** Every route answers `404 feature_disabled` until `GYM_DIRECTORY` and `GYM_DIRECTORY_PUBLIC` are both on. No migration.

| Route | Answers |
| --- | --- |
| `GET /directory/gyms` | `{ gyms: [listing] }`, by name |
| `GET /directory/gyms/:id` | `{ gym: listing }`; `{ movedTo: { id, kind: "listing" \| "partner" } }` for a record merged into another; `404 not_found` when it is not shown |
| `GET /directory/gyms/:id/photos/:photoId?size=small\|large` | WebP. `404 not_found` when the gym is not shown; `410 photo_withdrawn` once that photo's permission is withdrawn |

No sign-in. Limits per address and server: 300 reads and 1,500 photos a minute (`429 rate_limited`). Everything is sent with `Cache-Control: no-store`, so a "no" takes effect at once.

## A listing

```json
{
  "id": "gym_…", "kind": "listing", "name": "Example Gym", "description": "Free weights and a small cardio room",
  "area": { "region": "Arusha", "district": "Arusha City", "ward": null, "neighbourhood": "Njiro" },
  "address": "Njiro Road", "coordinates": { "lat": -3.4, "lng": 36.7 },
  "phone": "+255712000111", "email": null, "website": null, "socialLinks": { "instagram": "https://www.instagram.com/examplegym" },
  "operatingHours": { "mon": { "open": "06:00", "close": "22:00" } }, "amenities": ["Showers"], "temporarilyClosed": false,
  "photos": [{ "id": "…", "description": "Front door", "width": 1600, "height": 1200, "small": "/directory/gyms/…/photos/…?size=small", "large": "/directory/gyms/…/photos/…?size=large" }]
}
```

A missing value is `null` (`{}` for `socialLinks`, `[]` for `amenities` and `photos`). A day left out of `operatingHours` is closed; `operatingHours: null` means the hours are not known. `small` and `large` are paths: put the API base in front.

## Rules

- **Who is shown.** A published listing whose owner's recorded answer, counting records merged into it, is yes. The database already takes a listing down on a "no"; the answer is read again here. Never shown: drafts, unpublished, archived, merged, closed for good, and gyms hidden in moderation.
- **Partner gyms are not here.** They stay on `GET /gyms`, which never includes a listing. App builds that do not know about listings are unaffected.
- **Only named fields go out** (`src/shared/public-gym-directory.mjs`). Never sent: internal notes, the source of the details, who added or checked them, the owner's answer and who gave it, who allowed a photo, prices, tier, payout details, state fields.

## For each client

- Say on the card and the page that the gym is not on FitFlex yet. Show no price, plan, pass, booking or check-in. The backend refuses all of them at a listing whatever a client does.
- Treat `404 feature_disabled` as "no listed gyms", not as an error.
- The website is built ahead of time and keeps copies of photos, so a gym that is taken down stays on it until the next build. It needs a build soon after a takedown.

## Switching it on

1. Archive every test listing: once on, anyone can read all published ones.
2. Set `GYM_DIRECTORY_PUBLIC=true` with `GYM_DIRECTORY` on. To hide everything again, unset it: no data changes.
