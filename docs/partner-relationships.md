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

**First qualifying commercial transaction** (`first_transaction`; founder, 30 December 2026). The first confirmed payment by a member for the gym's own plan or pass, or the first live settlement FitFlex approved for the gym. **Neither is FitFlex revenue:** one is what a member paid for the gym, the other is what FitFlex owes the gym. The milestone gives `basis` (`member_payment`, `partner_settlement`), `transactionType` (`gym_plan`, `gym_pass`, `pass_visits`), the date, and `evidence` with four facts kept apart:

| `kind` | Read from | Can say |
|---|---|---|
| `successful_payment` | `PaymentRequest` | `recorded` (with `at`, `type`, `refunded`) or `none` |
| `monetized_transaction` | Nothing yet: no gym payment records what FitFlex earned on it | Always `not_recorded` |
| `approved_settlement` | `GymSettlement`, live only | `recorded` or `none` |
| `recognized_revenue` | Nothing: FitFlex keeps no revenue recognition record | Always `not_recorded` |

No amount is returned and nothing is calculated.

## Data protection

- `AuditLog`, error answers and server logs carry ids, codes and field names only.
- There is no export.
- Contacts and note texts can be erased for good by a manager. The fact that something happened stays.
- A contact needs a `source` (`the_person`, `colleague`, `public_information`, `referral`, `fitflex_account`, `other`). It cannot be changed, and stays when the details are corrected or erased.
- **Do not contact.** "Asked us to stop" sets `mayContact: no`. Only a `yes` with its basis lifts it (`invalid_field`, `mayContact`, `asked_to_stop`). The same phone or email cannot be added elsewhere as "not known". When nobody on a relationship may be contacted, a follow-up that reaches out answers `409 do_not_contact`. Erased details can no longer be matched.
- **Before real contacts are entered:** the retention period and privacy wording must be settled.

## Turning it on

Not before the founder approves. Merge and deploy (the migration adds five tables), give the two permissions to the right people, set `PARTNER_RELATIONSHIPS=true` in BFast. To turn it off, remove it: the records stay.
