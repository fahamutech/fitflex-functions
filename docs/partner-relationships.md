# Partner relationships (P1)

FitFlex staff keep one record per business they want to work with: who it is, who to talk to, what was said, what comes next, and where its gyms really stand. Design and founder decisions: `docs/partner-growth/` in the parent repository.

**Off by default.** Every route answers `404 feature_disabled` until `PARTNER_RELATIONSHIPS` is on. No other flag is needed or changed.

- It **reads** gyms, claims, KYC, visits, payments and settlements. It **changes none** of them.
- It **sends nothing**. An activity records what a person did.
- Nothing is created automatically. There is no job.

## Who

| | `partner_relations` | `partner_relations_manage` or super-admin |
|---|---|---|
| Sees | Own and unassigned | All |
| Contacts and notes | Own | All |
| Changes | Own; may take an unassigned one | All; also assigns, reopens, undoes "converted", links accounts and organisations, erases |

A colleague's relationship answers `404 relationship_not_found`, the same as one that does not exist.

## Routes

Base `/admin/partner-relationships`. Writes answer `{ relationship }`, the fresh detail.

| Route | Body or query |
|---|---|
| `GET /records` | `q, partnerType, stage, disposition, priority, responseStatus, officer, region, district, page` |
| `POST /records` | `requestId, partnerType, source`, `name` or `gymId`, and optional details. `409 possible_duplicate` until `notDuplicate: true` |
| `GET /board` | The same filters; one column per stage, 20 cards each |
| `GET /records/:id` | `page` for older history |
| `PATCH /records/:id` | `version` and any of `name, areaText, adminRegionId, adminDistrictId, knownBranches, priority, priorityReason` |
| `POST /records/:id/stage` | `version, stage, reason` |
| `POST /records/:id/disposition` | `version, disposition`, with `reviewOn`, `closeReason` or `closeNote` |
| `POST /records/:id/assign` | `version, officerId` |
| `POST /records/:id/activities` | `requestId, kind, channel, at, contactId, responseStatus, note, followUpId` |
| `POST /records/:id/activities/:childId/correct` | `requestId, note`, and what else changes |
| `POST /records/:id/activities/:childId/erase-note` | Manager |
| `POST /records/:id/contacts` · `PATCH …/contacts/:childId` | `requestId` · the contact's `version` |
| `POST /records/:id/contacts/:childId/erase` | Manager |
| `POST /records/:id/follow-ups` · `…/:childId/close` | `requestId, kind, dueOn, note` · `status` |
| `POST /records/:id/links` · `…/:childId/end` | One of `gymId, userId, organizationId` · `reason` |
| `GET /my-follow-ups` | `when, who, page` |
| `GET /inbox` · `GET /inbox/:id` | `kind, q, region, district, page` |
| `GET /officers` · `GET /areas` | |

## Milestones

Each gym in `relationship.gyms` has `milestones`: `{ key, applies, now, reached, reachedAt, note, basis }`. `now` and `reached` are separate on purpose: a suspended gym is not activated now, and was. `reachedAt: null` with `reached: true` means the date was never recorded. Rules: `src/services/partner-lifecycle-service.mjs`.

**First revenue** is a working definition: a confirmed payment by a member for the gym's own plan or pass, or an approved live settlement of pass visits. FitFlex has no accounting definition yet.

## Data protection

- `AuditLog`, error answers and server logs carry ids, codes and field names only.
- There is no export.
- Contacts and note texts can be erased for good by a manager. The fact that something happened stays.
- **Before real contacts are entered:** the retention period and privacy wording must be settled.

## Turning it on

Not before the founder approves. Merge and deploy (the migration adds five tables), give the two permissions to the right people, set `PARTNER_RELATIONSHIPS=true` in BFast. To turn it off, remove it: the records stay.
