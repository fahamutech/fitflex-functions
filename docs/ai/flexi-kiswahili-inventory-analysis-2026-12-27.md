# Flexi · Kiswahili inventory: validation and review guide

Prepared 2026-12-27 from `docs/ai/flexi-kiswahili-review-inventory-2026-12-27.csv` by `src/assistant/planning/build-kiswahili-review-pack.mjs`.

**No Kiswahili was written, corrected or approved in this work.** Project rule 11 keeps translation with people: every draft shown is copied from the code as it stands, and an entry with no draft is left empty for a human translator. Nothing unreviewed can reach a customer: the customer assistant is off, and a Kiswahili text is served only after a second person approves it.

## 1. The inventory is intact

| | Entries |
|---|---:|
| Total | 955 |
| P1 · sentences the assistant itself says | 70 |
| P2 · the 43 proposed articles: 31 from batch 1 and 12 from Wave 1 (title, question, answer) | 129 |
| P3 · staff portal labels (internal) | 756 |
| Unique keys | 955 |
| Marked approved | 0 |

## 2. Review pack for P1 and P2 (199 entries)

`docs/ai/flexi-kiswahili-p1-p2-review-pack-2026-12-27.csv` opens in Excel or Google Sheets. One row per entry: unique key, English wording, existing Kiswahili draft, context, variables, singular/plural, terminology, then three columns for the reviewer (decision, corrected text, approval status).

| | Entries |
|---|---:|
| With an existing Kiswahili draft to check (P1) | 59 |
| With no draft: to be supplied by a human translator (P2) | 140 |
| P2 answers shown in their revision 1 wording (the first wording is superseded; translate only after the English is approved) | 14 |
| With variables | 15 |
| With a singular and a plural form in English | 2 |

Order of work suggested: P1 first (short, already drafted, reused in every reply), then P2 once the English of each article is approved.

## 3. Variables

A variable such as `{value1}` is replaced by a name, a number or a date when the sentence is shown. It must appear in the Kiswahili exactly as written, and may move within the sentence.

- `assistant.copy.gymsNone`: {value1}
- `assistant.copy.gymsFound`: {value2}
- `assistant.copy.gymEligible`: {value1}
- `assistant.copy.gymNotCovered`: {value1}
- `assistant.copy.gymPartnerSignIn`: {value1}
- `assistant.copy.gymPartnerUnconfirmed`: {value1}
- `assistant.copy.gymUnconfirmed`: {value1}
- `assistant.copy.planExpired`: {value1}
- `assistant.copy.planActive`: {value1}
- `assistant.copy.paymentsSeveral`: {value1}
- `assistant.copy.payment.pending`: {value1}
- `assistant.copy.payment.approved`: {value1}
- `assistant.copy.payment.rejected`: {value1}
- `assistant.copy.payment.expired`: {value1}
- `assistant.copy.payment.unknown`: {value1}

Sentences built in code were read from the code with their placeholders so the reviewer sees the full sentence. Not resolved automatically (see the source file): `assistant.notices.automated`.

No entry has a variable in one language and not in the other.

## 4. Singular and plural

- `assistant.copy.gymsFound`
- `assistant.copy.visitsLeft`

For each of these the pack shows the English for one and for many, and says whether the Kiswahili draft has one form or two. The reviewer decides whether one Kiswahili form is right for both.

## 5. Repeated text (keys are kept, nothing is merged)

77 English wordings are used under more than one key (185 keys in all). They are listed in `docs/ai/flexi-kiswahili-reusable-text-2026-12-27.csv` so one reviewed translation can be reused. Every key stays in the inventory.

| Finding | Groups |
|---|---:|
| Same English with different Kiswahili drafts (a conflict to settle) | 0 |
| Same English in different places (customer reply and staff screen, for example) | 10 |
| Straightforward reuse | 67 |



## 6. Terminology

Terms already decided in the glossary are noted on the entries that use them:

- Pass: pasi (never "kifurushi"): 28 entries
- Plan: mpango: 13 entries
- Rewards: Zawadi (never "tuzo"): 1 entries
- Customer support: Huduma kwa wateja (proposed, contextual: native review): 26 entries
- Refund: Marejesho ya fedha: 3 entries
- Personal trainer: Trainer Binafsi (never "mkufunzi" or "kocha"): 21 entries
- Membership: Uanachama: 4 entries
- FitFlex pass: Pasi ya FitFlex (never "kifurushi"): 7 entries
- Training plan: Mpango wa mazoezi: 2 entries

Open terminology points for the reviewer (no wording is proposed here):

- "Gym" is kept as "gym" in the existing drafts. Confirm.
- A FitFlex pass and a gym's own pass need to stay distinguishable in Kiswahili; "Pasi ya gym" is a proposal on the entries concerned, not a decision.
- "Plan" and "pass" are both used in English for a member's entitlement. Confirm that the Kiswahili keeps them apart in the same way.

## 7. Context differences

378 entries are one or two words long (labels and buttons). A short label can need a different Kiswahili word from the same English inside a sentence, so the Context column says where each one is shown. P3 (staff portal) is internal and can follow after P1 and P2.

## 8. What a reviewer returns

For each row: accept, correct or reject; the corrected text where needed. A second person then approves it in the portal. Until both steps are recorded the entry stays "pending native review" and is not served.
