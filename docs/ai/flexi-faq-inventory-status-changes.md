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
| 2 | `where-fitflex-operates` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-14 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Founder / Marketing sign-off of the sentence. |
| 4 | `how-fitflex-differs-from-membership` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-14 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Enhanced approval: commercial approver as well as the business owner. |
| 5 | `fitflex-app-download` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-14 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Founder / Marketing sign-off. Re-check both stores on the day of approval. |
| 25 | `partner-vs-listed-gym` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-16 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Partnerships sign-off; the gym directory confirmed in the product register. |
| 27 | `gym-badges` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-16 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Partnerships sign-off. |
| 44 | `owner-join` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-03 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Partnerships sign-off, and legal review of the partner terms before approval. |
| 45 | `owner-kyc` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-03 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Partnerships sign-off, and legal review of the verification wording. |
| 56 | `become-trainer` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-03 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Product / Partnerships sign-off, and legal review of the trainer terms. |
| 59 | `become-vendor` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-03 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Commercial sign-off, and legal review of the vendor terms. |
| 81 | `corporate-what` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-14 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Founder / B2B sign-off. |
| 93 | `contact-support` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-18 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Operations sign-off. |
| 95 | `report-problem-gym` | Blocked → Ready to draft | 2026-12-27 | Product owner | Drafting direction for KD-18 in the authorisation "AI-2D1 Final Closure, AI-2D2 Conditional Acceptance and AI-2D3", §5. A direction to draft, not an approval. | | Operations sign-off. |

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

## Wave 1 (AI-2D3)

The twelve rows dated 2026-12-27 marked "Blocked → Ready to draft" follow the owner's Wave 1 drafting directions
(KD-14, KD-16, KD-18, KD-03). Each was drafted in English the same day
(`knowledge-drafts/flexi-knowledge-drafts-wave-1.json`). Each keeps its decision: the decision still governs approval.
The other twelve Wave 1 questions stay blocked (`knowledge-drafts/flexi-ai2d3-wave-1-results.md`).

| | Count |
|---|---:|
| Planned questions | 100 |
| English business drafts, batch 1 | 31 |
| English business drafts, Wave 1 | 12 |
| English business drafts in all | 43 |
| Blocked | 57 |
| Approved | 0 |
| Published | 0 |
| Customer eligible | 0 |

The batch 1 reconciliation above is unchanged: 31 drafted, 69 blocked, none left ready to draft. A local knowledge
base that holds only the batch 1 drafts shows the twelve as "ready, not yet drafted" until the Wave 1 file is imported.
