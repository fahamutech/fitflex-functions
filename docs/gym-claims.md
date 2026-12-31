# Gym claims (gym directory Phase 4)

A gym owner finds the listing of their gym, says it is theirs and sends papers. A FitFlex supervisor checks it and decides. Plan: `docs/gym-directory/04-implementation-roadmap.md` (Phase 4) in the parent repository.

**Off by default.** Every route answers `404 feature_disabled` until `GYM_DIRECTORY` and `GYM_CLAIMS` are both on. The migration only adds tables and one trigger; nothing uses them while the switch is off.

## What a claim does and does not do

- A claim is its own record (`GymClaim`) pointing at the gym. No gym is ever created or copied.
- While it is open, only the gym's `ownershipStatus` changes: one open claim = `claim_pending`, two or more = `disputed`, none = `unclaimed`. A database trigger keeps this in step.
- Approval links the claimant's account to the gym (`User.gymIds`) and sets `claimed`. The other open claims on that gym are refused with `another_owner_approved`.
- **Approval never makes a gym a partner.** The gym stays a listing: no sales, passes or check-ins. Becoming a partner is Phase 5.
- **After approval the owner can get the partner profile ready** with their own gym edit (`PUT /owner/gyms/:gymId`): photos, equipment, classes, trainer pass and their day, week and month prices. None of it is shown on the public listing. The details the public sees (name, place, pin, hours, amenities, description) stay FitFlex's until set-up starts: a changed one is not saved and is named in `notSaved`. Tier, commission and what FitFlex pays per pass visit are never the owner's.
- It does not touch the recorded permission to publish, either way.

## Who can claim what

- A signed-in gym owner (`gym_operator`) with a verified phone or email. Someone with another FitFlex account (member, trainer, vendor, event organizer) opens a gym owner role first with `POST /me/gym-owner`. That role has no gym until a claim is approved. Registering as a gym owner in the app always adds a new gym, so it is not the way to claim a listed one.
- Only listings the public can already see: published, with the owner's recorded permission, not merged or archived, and with nobody running them.
- One open claim per person and gym, 5 open claims per person, and 7 days before claiming again after a refusal.
- A person is never told that someone else has claimed the same gym.

## Checks needed to approve

Either a **site visit**, or both an **accepted document** and a **call to the phone number on the listing**. The service refuses anything less.

## Routes

| Who | Route | What |
|---|---|---|
| Anyone signed in | `POST /me/gym-owner` | open a gym owner role with no gym |
| Owner | `GET /owner/claimable-gyms?q=` | find my gym |
| Owner | `GET /owner/gym-claims` | my claims |
| Owner | `POST /owner/gym-claims` | claim a gym |
| Owner | `POST /owner/gym-claims/:id/evidence` | add a document (PDF or photo, 10 MB, 5 at most) |
| Owner | `POST /owner/gym-claims/:id/reply` | "I sent what you asked for" |
| Owner | `POST /owner/gym-claims/:id/withdraw` | take it back |
| Supervisor (`directory_manage`) | `GET /admin/gym-claims`, `GET /admin/gym-claims/:id` | the queue, and one claim |
| Supervisor | `GET /admin/gym-claims/:id/evidence/:evidenceId/file` | open a document (recorded in the audit log) |
| Supervisor | `POST /admin/gym-claims/:id/evidence/:evidenceId/review` | accept or reject a document |
| Supervisor | `POST /admin/gym-claims/:id/decision` | approve, reject or ask for more |

## Personal data

Documents are kept in this database (`GymClaimEvidenceFile`), not in the shared file storage, so a paper is saved with its record or not at all and can be deleted. Only a reviewer can open one, and each look is recorded. When an account is deleted, its open claims are withdrawn and its contact details and message are cleared. The files are kept, as verification papers are, until a retention rule is decided.

## Assumptions to confirm

These follow the recommendations in `docs/gym-directory/06` and `07`; the owner has not confirmed them one by one.

1. One supervisor can approve (no second person).
2. A gym has one main owner. Former partner gyms without an owner are linked by an admin, not claimed here.
3. A code sent to the listed phone is not built. A reviewer calls the number instead, so no messages are paid for.

## Turning it on

1. Run the migration (it runs with the deploy).
2. Give reviewers `directory_manage`.
3. Set `GYM_CLAIMS=true` with `GYM_DIRECTORY` on. To stop, unset it: claims stay stored, and linked owners stay linked.

The Swahili of the three messages to claimants is a draft that needs a native review.
