# Flexi · customer-facing Kiswahili review pack (AI-2D4, corrected)

Prepared 2026-12-27 by `src/assistant/planning/build-kiswahili-ai2d4-pack.mjs`. It replaces the AI-2D3 workbook, which carried the first wording of 14 article answers. **No Kiswahili was written for this pack and nothing is approved.** No unreviewed translation can reach a customer: the assistant is switched off, and an entry is served only after a translator and a different approver have both recorded it.

The workbook is `flexi-ai2d4-kiswahili-review-workbook-2026-12-27.csv`. It opens in Excel or Google Sheets; turn on the filter row to work by column.

| | Entries |
|---|---:|
| P1 · sentences the assistant itself says | 81 |
| P2 · the 43 proposed articles (title, question, answer) | 129 |
| **Customer-facing total** | **210** |

Every one of the 199 keys of the AI-2D3 workbook is present; none was merged, renamed or dropped. AI-2E added 11 proposed sentences for sensitive requests (first priority, no Kiswahili yet), so the workbook now holds 210.

| Translation state | Entries |
|---|---:|
| Existing Kiswahili draft, waiting for native review | 59 |
| No Kiswahili at all: a person must write it (a marked placeholder in code is not a draft) | 151 |
| Approved by a native reviewer and a second approver | 0 |

An existing draft is unreviewed text. It is not approved, and nothing in this workbook is.

## What is in it, and how to filter for it

| Category | Entries | Filter |
|---|---:|---|
| Existing drafts requiring review | 59 | "Translation state" = "Existing draft: review it" |
| Missing human translations | 151 | "Translation state" = "Missing: a person must write the Kiswahili" |
| Repeated wording | 12 entries in 6 groups | "Repeated wording" is not empty |
| Context-specific variations | 22 | "Context-specific" is not empty |
| Dynamic placeholders | 15 | "Dynamic placeholders (keep exactly)" is not empty |
| Singular / plural cases | 2 | "Singular / plural" is not empty |
| Glossary exceptions in an existing draft | 2 | "Glossary exception" is not empty |

An entry can be in several categories. The first two together are all 210.

| Review group | Entries | Existing draft | Missing |
|---|---:|---:|---:|
| 1 Customer greetings | 0 | 0 | 0 |
| 2 Membership and gym enquiries | 21 | 21 | 0 |
| 3 Registration assistance | 5 | 5 | 0 |
| 4 Payment and support fallbacks | 28 | 11 | 17 |
| 5 Clarification responses | 4 | 1 | 3 |
| 6 Restricted capabilities | 10 | 9 | 1 |
| 7 Knowledge article titles | 43 | 0 | 43 |
| 8 Knowledge article questions | 43 | 0 | 43 |
| 9 Knowledge article answers | 43 | 0 | 43 |
| 10 Other assistant wording (labels, notices, buttons) | 13 | 12 | 1 |

Group 1 is empty: the assistant has no greeting sentence yet (it belongs to the customer conversation, which is not built).

## Instructions for the reviewer

1. Work on P1 first (groups 2 to 6 and 10). Leave groups 7 to 9 until the English of that article is approved: the English is itself a proposed draft, and if it changes the row must be reviewed again.
2. For a row with an existing draft, write **accept**, **correct** or **reject** in "Reviewer decision". For **correct**, put the full corrected Kiswahili in "Kiswahili text supplied by the reviewer".
3. For a row marked missing, write the Kiswahili in the same column and mark the row **correct**.
4. Keep every placeholder exactly as written (for example `{value1}`). It may move within the sentence. A row whose Kiswahili adds or drops a placeholder is refused when the workbook is returned.
5. Where the English shows two forms as "one || many", give both Kiswahili forms the same way, separated by `||`.
6. Do not change the columns "Unique key", "English wording", "English source version" or "English source hash". They are how a returned row is matched to the English it was written from.
7. Follow the terminology direction below. Where a row's existing draft departs from it, the "Glossary exception" column says how.
8. A second person approves each entry in the portal (Translations). Nothing in this workbook approves an entry.

## How a changed English text is caught

Each row carries the version of the English it was exported from (`batch-1.r1`, `wave-1.r0`, or `code` for a sentence in the assistant's code) and a short hash of that English. When the workbook is returned (`node src/assistant/planning/import-kiswahili-review.mjs --file <returned.csv>`):

- a row whose English has changed since the export is **refused and listed**; it is not recorded;
- a row recorded earlier whose English changes later is shown in the next export as "ENGLISH CHANGED SINCE THE REVIEW: review again", its decision cleared and the earlier Kiswahili moved to a reference column;
- an earlier review is never overwritten silently: it is kept in the record's history;
- the furthest state this route records is "reviewed, awaiting a second approver".

Reviews recorded so far: 0. Rows waiting to be reviewed again because the English changed: 0.

The knowledge base applies the same rule to stored translations: each one keeps the hash of the English it was written from, and a translation whose English has changed is reported as out of date and cannot be approved or served.

## English that changed since the first inventory

15 article answers are shown in their revised wording (revision 1, or revision 3 where a later one exists): `what-is-fitflex`, `who-fitflex-is-for`, `create-account`, `what-is-a-pass`, `upgrade-pass`, `pass-expiry`, `find-gym`, `gyms-for-my-tier`, `checkin-how`, `payment-failed`, `payment-pending`, `owner-add-staff`, `book-trainer`, `record-activity`, `corporate-benefit-use`. No Kiswahili existed for them, so no translation was lost; the AI-2D3 workbook would have had a translator work from superseded English.

## Terminology direction (owner, AI-2D4 brief)

A working direction for the reviewer, not an approval.

| English | Kiswahili | Standing | Note |
|---|---|---|---|
| Membership | Uanachama | Retained | Same as the approved glossary. |
| FitFlex pass | Pasi ya FitFlex | Retained | The product is a "pasi". Do not introduce "kifurushi" for an existing FitFlex pass. |
| Gym pass | Pasi ya gym | Retained | A gym's own pass. "Gym" stays "gym" ("jimu" is not used). |
| Personal trainer | Trainer Binafsi | Retained | Decided in October 2026. Do not replace it with "Mkufunzi binafsi"; "kocha" is not used. |
| Training plan | Mpango wa mazoezi | Retained | Extends the glossary word "mpango". |
| Customer support | Huduma kwa wateja | Proposed, for native review | Contextual: "huduma" is also the word for amenities. The reviewer confirms the two cannot be confused in the sentences where they appear. |
| Gym amenities | Huduma za gym | Proposed, for native review | Contextual: see Customer support. |
| Refund | Marejesho ya fedha | Retained | The long form, everywhere. It must never label a deduction. |
| Rewards | Zawadi | Retained | "tuzo" is not used. Rewards stays restricted for Flexi. |

### Remaining conflicts and exceptions

- **Subscription.** No working term was given. The glossary has "mpango / kujiunga". "Kifurushi" must not be used where a FitFlex pass is meant. Rows that say "subscription" carry a note.
- **Huduma.** "Huduma kwa wateja" (customer support) and "Huduma za gym" (amenities) share a word. Proposed as contextual terms; the native reviewer confirms each sentence reads unambiguously.
- **Refund.** The long form "Marejesho ya fedha" is the direction. Existing drafts that use another form are listed below.
- **Existing drafts that depart from the direction (2).** Listed for the reviewer; none was changed.
  - `assistant.copy.unsupported`: English says "refund"; the draft does not use "marejesho ya fedha"
  - `knowledge.reply.unsupported`: English says "refund"; the draft does not use "marejesho ya fedha"

No global replacement of terms was made anywhere in the product.
