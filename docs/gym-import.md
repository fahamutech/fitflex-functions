# Many gyms from one file (gym directory Phase 8)

A directory supervisor adds many listings from a CSV file. Plan: `docs/gym-directory/04-implementation-roadmap.md` (Phase 8) in the parent repository.

**Off by default.** Every route answers `404 feature_disabled` until `GYM_DIRECTORY` and `GYM_IMPORT` are both on. `directory_manage` only.

## How it goes

1. **Check.** The file is read and each line gets an answer: ready, may be a gym FitFlex already has, or has a mistake (with the column). No gym is touched.
2. **Add.** The ready lines become **drafts**, 25 at a time. They go through the same create as a gym typed by hand, so the same rules hold. Nothing is published, and no owner's permission is recorded: both stay one gym at a time.
3. **Undo.** Archives the drafts this file made that nobody has touched since. A gym that was edited, checked, given a photo or an owner's answer, published or claimed stays, and is counted as kept.

- A line that may be a gym FitFlex already has is never added. It shows the gym it looks like (or the earlier line of the same file), to be settled by hand. The same name counts as well when either gym has no region.
- The same file is not added twice (`409 already_imported`), unless it was undone. A changed file with the same gyms finds them as duplicates, so it adds nothing new either.
- A cut-off run can be called again: a line that already made its draft answers with that draft.

## The file

CSV, UTF-8, comma, semicolon or tab. At most 1,000 rows and 2 MB. Excel files are refused: save as CSV first (no Excel reader is installed). Only `name` is required; other columns may be left out and the order is free.

`name, region, district, ward, neighbourhood, address, phone, email, website, latitude, longitude, opens, closes, amenities, description, source, notes`

- `region`, `district` and `ward` (or shehia) are matched by name with the directory's own areas, in English or Swahili. A ward needs its district.
- `opens` and `closes` (24-hour, `05:30`) are for every day; days that differ are set on the gym.
- `amenities` are separated with `;`. `source` says where the details came from; when it is empty, what was typed at upload is used. `notes` never leave the directory.
- Columns with other names are ignored and named in the answer.

## Turning it on

Merge and deploy (the migration adds two tables), then set `GYM_IMPORT=true` in BFast. To turn it off, remove it: the gyms and the import history stay.
