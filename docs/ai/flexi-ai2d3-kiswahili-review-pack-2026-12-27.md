# Flexi · customer-facing Kiswahili review pack (AI-2D3)

Prepared 2026-12-27 by `src/assistant/planning/build-kiswahili-ai2d3-pack.mjs`. **No Kiswahili was written for this pack and nothing is approved.** No unreviewed translation can reach a customer: the assistant is switched off, and an entry is served only after a translator and a different approver have both recorded it.

The workbook is `flexi-ai2d3-kiswahili-review-workbook-2026-12-27.csv` (opens in Excel or Google Sheets): 199 rows, one per customer-facing entry.

## The inventory, reconciled

| | Entries |
|---|---:|
| First inventory (AI-2D1) | 850 |
| Of those, still in the product | 838 |
| Of those, kept but retired (staff portal labels whose text was later removed; no translation needed) | 12 |
| Of those, English changed since: review again | 4 |
| New since the first inventory | 105 |
| **Inventory now** | **955** |

All 850 original keys are present; none was merged or renamed. The 105 new entries are 7 payment sentences (P1), the 36 fields of the 12 Wave 1 drafts (P2) and 62 staff portal labels (P3).

| Priority | First inventory | Now |
|---|---:|---:|
| P1 · sentences the assistant itself says | 63 | 70 |
| P2 · proposed articles (title, question, answer) | 93 | 129 |
| P3 · staff portal labels (internal, not in this pack) | 694 | 756 |
| Customer-facing (P1 + P2) | 156 | 199 |

## Review groups

| Group | Entries | Have a draft to check | Need new human-written Kiswahili |
|---|---:|---:|---:|
| 1 Customer greetings | 0 | 0 | 0 |
| 2 Membership and gym enquiries | 21 | 21 | 0 |
| 3 Registration assistance | 5 | 5 | 0 |
| 4 Payment and support fallbacks | 18 | 11 | 7 |
| 5 Clarification responses | 4 | 1 | 3 |
| 6 Restricted capabilities | 9 | 9 | 0 |
| 7 Knowledge article titles | 43 | 0 | 43 |
| 8 Knowledge article questions | 43 | 0 | 43 |
| 9 Knowledge article answers | 43 | 0 | 43 |
| 10 Other assistant wording (labels, notices, buttons) | 13 | 12 | 1 |
| **Total** | **199** | **59** | **140** |

Group 1 is empty: the assistant has no greeting sentence yet. A greeting belongs to the customer conversation, which is not built (AI-3); it will need human-written Kiswahili when it is.

Suggested order: groups 2 to 6 and 10 first (the assistant's own sentences: 70 entries). Groups 7 to 9 only after the English article is approved, because the English is itself a draft.

## Entries that need new human-supplied Kiswahili (140)

- **11 assistant sentences** with no Kiswahili at all:
  - `knowledge.reply.paymentCare`: "I can't check a payment from here. If money has already left your account, do not pay again: contact FitFlex support."
  - `knowledge.reply.paymentDuplicate`: "It sounds like you are asking about being charged more than once. I can't see or check payments from here, and I can't confirm what was charged. Pleas…"
  - `knowledge.reply.paymentFailed`: "It sounds like you are asking about a payment that did not go through. I can't see or check payments from here, so I can't tell you what happened to i…"
  - `knowledge.reply.paymentNoConfirmation`: "It sounds like you paid and have not seen a confirmation. I can't see or check payments from here. Please don't pay again for the same thing. You can …"
  - `knowledge.reply.paymentPending`: "It sounds like you are asking about a payment that shows as pending. I can't see or check payments from here. Please don't pay again for the same thin…"
  - `knowledge.reply.paymentReceipt`: "It sounds like you are asking about a receipt. I can't see payments or send receipts from here. You can reach the FitFlex team through the support pag…"
  - `knowledge.reply.paymentRefund`: "It sounds like you are asking about a refund. I can't see payments or decide refunds from here, and I can't tell you whether or when a refund would be…"
  - `knowledge.reply.clarifyMany`: "I found more than one article that may help. Which of these do you mean?"
  - `knowledge.reply.clarifyOne`: "I found one article that may be what you mean. Is this it?"
  - `knowledge.reply.sayMore`: "Could you tell me a little more about what you need help with?"
  - `knowledge.reply.englishOnly`: "This answer is available in English only for now."
- **129 article fields** (title, question and answer of the 43 drafts). They are listed row by row in the workbook, filter "What the reviewer does" = "NEW TEXT NEEDED: no Kiswahili exists; a person must write it". Do not translate one until its English is approved.

New this phase among the assistant sentences: `paymentCare`, `paymentDuplicate`, `paymentFailed`, `paymentNoConfirmation`, `paymentPending`, `paymentReceipt`, `paymentRefund` (the payment fallbacks; their English is itself proposed wording awaiting the owner).

## Proposed glossary against the approved glossary

The approved glossary is `docs/localization/fitflex-terminology-glossary.md` in the parent repository. The proposals below are from the owner's brief; this pack applies none of them.

| English | Proposed | Approved glossary today | Result | What is needed |
|---|---|---|---|---|
| Membership | Uanachama | uanachama (Recommended) | Agrees | None. |
| Membership package | Kifurushi cha uanachama | The product is "pasi" (Pass, Recommended); "kifurushi" is listed there as a word NOT to use for a pass | CONFLICT | Owner to decide: is a "membership package" the FitFlex pass (then "pasi"), or a new term beside it? If "kifurushi" is adopted, the glossary entry for Pass must change too. |
| Training plan | Mpango wa mazoezi | Plan: mpango / mipango (Recommended) | Agrees | None: it extends "mpango". |
| Gym pass | Pasi ya gym | Pass: pasi; Gym: gym (Decided; "jimu" must not appear) | Agrees | None. |
| Customer support | Huduma kwa wateja | No entry for "support". "huduma" is the approved word for Amenities | NEEDS A DECISION | Native reviewer to confirm that "Huduma kwa wateja" cannot be misread beside "huduma" (amenities), then add it to the glossary. |
| Personal trainer | Mkufunzi binafsi | Decided by the owner (Oct 2026): "Trainer Binafsi"; "kocha" and "mkufunzi" must not appear | CONFLICT | Owner to decide whether this reverses the October decision. If it does, every existing "Trainer" string in the app and portal changes with it. |
| Gym owner | Mmiliki wa gym | mmiliki wa gym (Recommended) | Agrees | None. |
| Refund | Marejesho ya fedha | marejesho (Recommended; must never label a deduction) | Close | Native reviewer to choose the short or the long form and use one everywhere. |
| Rewards | Zawadi | Reward: zawadi (Recommended; avoid "tuzo") | Agrees | None. Rewards stays restricted for Flexi. |

Two proposals conflict with terms already decided (**Personal trainer**, **Membership package**). Until the owner decides, reviewers should follow the approved glossary, and flag rows where the proposed term would change the wording.

## Rules for the reviewer

- Keep every variable exactly as written (for example `{value1}`, `{n}`); the workbook's "Variables" column lists them. An entry whose Kiswahili drops or adds a variable is refused by the portal.
- Where "Singular / plural" is filled in, give the wording for one and for many.
- For each row: accept, correct or reject. A second person then approves it in the portal (Translations). Until both are recorded the entry stays pending and is not served.
- Sensitive subjects (payments, refunds, account access) are answered in English with a notice until their Kiswahili is approved; that restriction is unchanged.
