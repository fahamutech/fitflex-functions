# Gym activation (gym directory Phase 5)

A gym that is listed in the directory, and whose owner has been confirmed (`docs/gym-claims.md`), becomes a FitFlex partner gym. The gym keeps its id. Plan: `docs/gym-directory/04-implementation-roadmap.md` (Phase 5) in the parent repository.

**Off by default.** Every route answers `404 feature_disabled` until `GYM_DIRECTORY` and `GYM_ACTIVATION` are both on, and nothing else changes while it is off. There is no migration.

## Steps

| Stage | `commercialStatus` | What it means |
|---|---|---|
| claimed | `none` | An owner is linked. The gym is still only information. |
| setup | `onboarding` | FitFlex has set the terms. The owner completes the profile and their verification. Nothing can be sold. |
| live | `active` | A partner gym: shown in the app, open for visits and sales. |
| paused | `suspended` | Stopped with `POST /admin/gyms/:id/state`. Starting again asks for a reason and the whole checklist. |

## The checklist

Activation is refused with `409 not_ready { missing }` until all of these are true:

1. `owner`: the gym is claimed and linked to an open owner account.
2. `open`: it is not marked closed.
3. `profile`: name, place, map pin, photos, amenities and equipment.
4. `prices`: commission and a day rate.
5. `site_visit`: a passed visit on the owner's verification case.
6. `tier`: the gym's tier is the one the visit found.
7. `agreements`: the current partner agreements are accepted.
8. `kyc`: the owner's verification is approved. Accounts from before the KYC start date are **not** excused here.

## With the switch on, two older paths follow the same checklist

- `POST /admin/gyms/:id/state` cannot make such a gym active past the checklist.
- Approving the owner's verification no longer opens such a gym by itself; somebody activates it.

Both apply only to gyms that began as directory listings, and to partner gyms suspended because their last owner left.

## Good to know

- While a gym is being set up it is not in the public directory: that list only holds gyms that are not partners. It comes back as a partner gym when it is activated.
- The directory's photos stay on the listing. The owner adds the partner profile's photos, from the moment their claim is approved.
- Prices the owner saved before set-up come to staff as `ownerPrices`. They are a starting point: the terms staff save replace them.
- Terms are changed later where every partner gym's are, in the admin gym form.

## Turning it on

1. Merge and deploy. 2. Turn on `GYM_CLAIMS` first, so there are claimed gyms. 3. Set `GYM_ACTIVATION=true` in BFast. To turn it off, remove it: gyms already live stay live.
