# Flexi · FAQ inventory: status changes since the first plan

The first plan is `flexi-faq-inventory-first-100.md`. **That document is not edited**: it is the planning history.
Each later change to a question's readiness is one row here, with who decided it and why. The generated planning data
(`src/assistant/planning/faq-inventory.json`) is the first plan with these rows applied in order; every changed
question keeps its original readiness and its history.

Regenerate after adding a row: `node src/assistant/planning/build-planning-data.mjs`

## Changes

| # | Key | Change | Date | Decided by | Reason | Missing decision | Decision |
|---:|---|---|---|---|---|---|---|
| 33 | `checkin-visit-not-counted` | Ready to draft → Blocked | 2026-12-27 | Product owner | No verified remedy. The 48-hour window in the app is for logging what you did during a visit that WAS recorded; nothing lets a member add a missing check-in. | The approved procedure when a check-in is missing: who corrects it (the gym or FitFlex support), what the member must show, and any time limit. | KD-17 |
| 39 | `payment-receipt` | Ready to draft → Blocked | 2026-12-27 | Product owner | Only a shop-order receipt (copy or download) was verified. For passes and sessions the app shows the payment, not a receipt. | Which document FitFlex issues as a receipt for each kind of payment, and its fiscal status (the fiscal-receipt questions Q-37 to Q-49 are with counsel). | KD-09 |
| 50 | `owner-own-passes` | Ready to draft → Blocked | 2026-12-27 | Product owner | The member side (buying a gym's own pass) was verified in the app wording; the owner's steps for creating one were not verified in this round. | The owner-facing steps (portal or app), who may create a pass, and whether FitFlex reviews it before members see it. | KD-16 |
| 62 | `vendor-statement` | Ready to draft → Blocked | 2026-12-27 | Product owner | The app says FitFlex pays vendors each week after its commission. That is a payout-timing and commission promise, and payouts are made by hand today. | The confirmed vendor payout cycle, how commission is shown on a statement, and approved wording for both. | KD-10 |
| 95 | `report-problem-gym` | Ready to draft → Blocked | 2026-12-27 | Product owner | No member flow for reporting a gym was found in the released app (reporting exists for posts and for a check-in that was not yours). | The approved way to report a gym, the support destination and hours, and what the member is told happens next. | KD-18 |

The five rows above were proposed in the AI-2D1 report (evidence did not support a customer promise) and accepted by
the product owner in the authorisation "AI-2C Final Closure, AI-2D1 Conditional Acceptance and AI-2D2", §3.

## Reconciliation of batch 1

| | Count |
|---|---:|
| Planned questions | 100 |
| Ready to draft in the first plan | 36 |
| Returned to blocked (rows above) | 5 |
| English business drafts written (batch 1) | 31 |
| Ready and not yet drafted | 0 |
| Blocked | 69 (64 in the first plan + 5 returned) |
| Approved business articles | 0 |
| Published business articles | 0 |

"Drafts written", "approved" and "published" are properties of stored article records, not of this plan: the staff
dashboard counts them from the records in the database it is looking at. On an empty database it shows 0 drafted and
31 awaiting drafting; after the batch-1 import it shows 31 drafted and 0 awaiting drafting. A question is never
counted in two places.
