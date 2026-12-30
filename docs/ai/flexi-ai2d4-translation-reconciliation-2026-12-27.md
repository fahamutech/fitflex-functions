# Flexi · translation source reconciliation (AI-2D4)

Prepared 2026-12-27 by `src/assistant/planning/build-kiswahili-ai2d4-pack.mjs`. It runs again in the test suite (`specs/assistant-ai2d4.specs.mjs`) and fails the suite if any figure below is not zero where it must be.

## What went wrong in AI-2D3

The Kiswahili inventory generator opened the first-batch draft file (`flexi-knowledge-drafts-batch-1.json`) directly. Revision 1 lives in a second file, so the 14 answers it changed reached the translation workbook in their first wording. The business review pack was built by a different script that did read revision 1, which is why the two disagreed. The local import tool had the same default and would also have loaded the first wording unless told otherwise.

## What was changed

- One module, `src/assistant/planning/knowledge-draft-source.mjs`, now answers "what is the latest English of each article". It reads every draft file and returns the highest revision of each article. No generator opens a draft file itself.
- The inventory, the review pack and the workbook are generated from it. The local import reads a generated file, `flexi-knowledge-drafts-current.json`.
- Each workbook row carries its English source version and a hash of the English. A returned row whose hash no longer matches is refused.
- The first-batch file and revision 1 are unchanged: the history of every article is kept.

## Before the correction (the AI-2D3 workbook)

| | |
|---|---:|
| Article fields compared | 129 |
| Matching the latest English | 115 |
| Changed (older English) | 14 |
| Missing | 0 |
| Duplicate keys | 0 |

Changed: `what-is-fitflex.answer`, `who-fitflex-is-for.answer`, `what-is-a-pass.answer`, `upgrade-pass.answer`, `pass-expiry.answer`, `find-gym.answer`, `gyms-for-my-tier.answer`, `checkin-how.answer`, `payment-failed.answer`, `payment-pending.answer`, `owner-add-staff.answer`, `book-trainer.answer`, `record-activity.answer`, `corporate-benefit-use.answer`.

## After the correction

| Export | Fields per article | Records compared | Matching | Changed | Missing | Duplicate keys | Unresolved |
|---|---|---:|---:|---:|---:|---:|---:|
| Local knowledge import source (flexi-knowledge-drafts-current.json) | title, question, answer | 129 of 129 | 129 | 0 | 0 | 0 | 0 |
| What the local import would send (import-knowledge-drafts.mjs) | title, question, answer | 129 of 129 | 129 | 0 | 0 | 0 | 0 |
| Kiswahili review inventory (article rows) | title, question, answer | 129 of 129 | 129 | 0 | 0 | 0 | 0 |
| P1 + P2 review pack (article rows) | title, question, answer | 129 of 129 | 129 | 0 | 0 | 0 | 0 |
| Translation review workbook (article rows) | title, question, answer | 129 of 129 | 129 | 0 | 0 | 0 | 0 |
| Structured article export (flexi-ai2d3-knowledge-review-pack-2026-12-27.csv) | question, answer | 86 of 86 | 86 | 0 | 0 | 0 | 0 |
| Business review pack (flexi-ai2d3-knowledge-review-pack-2026-12-27.md) | question, answer | 86 of 86 | 86 | 0 | 0 | 0 | 0 |
| Structured article export (flexi-ai2d4-knowledge-review-pack-2026-12-27.csv) | question, answer | 86 of 86 | 86 | 0 | 0 | 0 | 0 |
| Business review pack (flexi-ai2d4-knowledge-review-pack-2026-12-27.md) | question, answer | 86 of 86 | 86 | 0 | 0 | 0 | 0 |
| **Total** | | **989 of 989** | **989** | **0** | **0** | **0** | **0** |

43 articles. The business review pack and its spreadsheet hold the question and the answer but not the title, so they are compared on two fields.

Unresolved discrepancies: none.

## The customer-facing keys (199 at AI-2D4, 210 now)

| | |
|---|---:|
| Keys in the AI-2D3 workbook | 199 |
| Of those, present now | 199 |
| Keys now | 210 |
| Existing Kiswahili drafts carried over unchanged | 59 of 59 |
| Review decisions recorded before / now | 0 / 0 |
| Entries marked approved | 0 |

Placeholders and the two singular/plural entries are checked row by row in the test suite against the AI-2D3 workbook.

## Final source version of every article

| FAQ | Article key | Source version | File | Source hash | Replaces |
|---:|---|---|---|---|---|
| 1 | `what-is-fitflex` | batch-1.r1 | batch-1-revision-1.json | `dccdb76ec033` | batch-1.r0 (answer changed) |
| 2 | `where-fitflex-operates` | wave-1.r0 | wave-1.json | `c0e0f78bdbc0` | nothing |
| 3 | `who-fitflex-is-for` | batch-1.r1 | batch-1-revision-1.json | `84eec91ea129` | batch-1.r0 (answer changed) |
| 4 | `how-fitflex-differs-from-membership` | wave-1.r0 | wave-1.json | `d9c3d7c8e559` | nothing |
| 5 | `fitflex-app-download` | wave-1.r0 | wave-1.json | `719093f14f20` | nothing |
| 6 | `create-account` | batch-1.r3 | batch-1-revision-3.json | `89721b0caa06` | batch-1.r0 (answer changed); batch-1.r1 (answer changed); batch-1.r2 (answer changed) |
| 10 | `verification-code-not-received` | batch-1.r1 | batch-1-revision-1.json | `c232f93547a7` | batch-1.r0 (same wording) |
| 12 | `change-language` | batch-1.r1 | batch-1-revision-1.json | `842d90198ee4` | batch-1.r0 (same wording) |
| 13 | `what-is-a-pass` | batch-1.r1 | batch-1-revision-1.json | `097aa9c92da7` | batch-1.r0 (answer changed) |
| 17 | `upgrade-pass` | batch-1.r1 | batch-1-revision-1.json | `dfc77ea74cc0` | batch-1.r0 (answer changed) |
| 18 | `renew-pass` | batch-1.r1 | batch-1-revision-1.json | `b59ce06e2f93` | batch-1.r0 (same wording) |
| 20 | `pass-expiry` | batch-1.r1 | batch-1-revision-1.json | `a8d86d6a169e` | batch-1.r0 (answer changed) |
| 22 | `pass-pending` | batch-1.r1 | batch-1-revision-1.json | `95020b12364c` | batch-1.r0 (same wording) |
| 23 | `find-gym` | batch-1.r1 | batch-1-revision-1.json | `ce61b424e70b` | batch-1.r0 (answer changed) |
| 24 | `gyms-for-my-tier` | batch-1.r1 | batch-1-revision-1.json | `d1f694ff4779` | batch-1.r0 (answer changed) |
| 25 | `partner-vs-listed-gym` | wave-1.r0 | wave-1.json | `418b374daabf` | nothing |
| 27 | `gym-badges` | wave-1.r0 | wave-1.json | `708918a32604` | nothing |
| 28 | `gym-reviews` | batch-1.r1 | batch-1-revision-1.json | `c122e241b2d8` | batch-1.r0 (same wording) |
| 29 | `checkin-how` | batch-1.r1 | batch-1-revision-1.json | `98ce7b17d28d` | batch-1.r0 (answer changed) |
| 36 | `payment-failed` | batch-1.r1 | batch-1-revision-1.json | `0c1acb19d389` | batch-1.r0 (answer changed) |
| 37 | `payment-pending` | batch-1.r1 | batch-1-revision-1.json | `fc3fa5d7cd1a` | batch-1.r0 (answer changed) |
| 44 | `owner-join` | wave-1.r0 | wave-1.json | `419b6f770460` | nothing |
| 45 | `owner-kyc` | wave-1.r0 | wave-1.json | `551697290874` | nothing |
| 46 | `owner-add-staff` | batch-1.r3 | batch-1-revision-3.json | `822044bfbf2e` | batch-1.r0 (answer changed); batch-1.r1 (answer changed) |
| 47 | `owner-checkins` | batch-1.r1 | batch-1-revision-1.json | `d70ac04fd17f` | batch-1.r0 (same wording) |
| 51 | `owner-photos` | batch-1.r1 | batch-1-revision-1.json | `dbb19ca8cb11` | batch-1.r0 (same wording) |
| 52 | `find-trainer` | batch-1.r1 | batch-1-revision-1.json | `4af1b400060c` | batch-1.r0 (same wording) |
| 53 | `book-trainer` | batch-1.r1 | batch-1-revision-1.json | `a32fec8434be` | batch-1.r0 (answer changed) |
| 56 | `become-trainer` | wave-1.r0 | wave-1.json | `4536ef77d4e5` | nothing |
| 58 | `trainer-plans` | batch-1.r1 | batch-1-revision-1.json | `9324318b7b1c` | batch-1.r0 (same wording) |
| 59 | `become-vendor` | wave-1.r0 | wave-1.json | `66eea3d6947c` | nothing |
| 60 | `vendor-add-product` | batch-1.r1 | batch-1-revision-1.json | `cdf994b22342` | batch-1.r0 (same wording) |
| 61 | `vendor-orders` | batch-1.r1 | batch-1-revision-1.json | `a187ee30a502` | batch-1.r0 (same wording) |
| 65 | `shop-order-track` | batch-1.r1 | batch-1-revision-1.json | `bb3430642e9a` | batch-1.r0 (same wording) |
| 73 | `record-activity` | batch-1.r1 | batch-1-revision-1.json | `5740c9ebd0d8` | batch-1.r0 (answer changed) |
| 75 | `join-challenge` | batch-1.r1 | batch-1-revision-1.json | `bb6c5ec8f74e` | batch-1.r0 (same wording) |
| 79 | `event-transfer` | batch-1.r1 | batch-1-revision-1.json | `16b12e1d84d7` | batch-1.r0 (same wording) |
| 80 | `event-results` | batch-1.r1 | batch-1-revision-1.json | `e9eb155ca69b` | batch-1.r0 (same wording) |
| 81 | `corporate-what` | wave-1.r0 | wave-1.json | `257b59263f74` | nothing |
| 82 | `corporate-join-company` | batch-1.r1 | batch-1-revision-1.json | `9389db334188` | batch-1.r0 (same wording) |
| 83 | `corporate-benefit-use` | batch-1.r1 | batch-1-revision-1.json | `308c1fc6c3ac` | batch-1.r0 (answer changed) |
| 93 | `contact-support` | wave-1.r0 | wave-1.json | `1c77669557c3` | nothing |
| 95 | `report-problem-gym` | wave-1.r0 | wave-1.json | `d3f2d9d29af2` | nothing |

The source hash is the one the knowledge base stores on a translation (`textHash` in `knowledge-rules.mjs`), so a translation written from any other English is recognisable by this value.

Draft files read, oldest first: `flexi-knowledge-drafts-batch-1.json`, `flexi-knowledge-drafts-batch-1-revision-1.json`, `flexi-knowledge-drafts-batch-1-revision-2.json`, `flexi-knowledge-drafts-batch-1-revision-3.json`, `flexi-knowledge-drafts-wave-1.json`.
