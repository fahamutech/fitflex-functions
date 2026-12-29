# Flexi · proposed educational pilot configuration (AI-2D3)

Prepared 2026-12-27. **A proposal for the owner's review. Nothing is switched on, no product is confirmed, and there is no customer channel.** The commercial confirmation register is unchanged: Support is still the only confirmed area.

## What it is

A list of the areas in which Flexi would be allowed to **explain and point to the right place**, and nothing more. It uses the existing capability model: each area would be confirmed at the existing level "educational" (explain, direct). No new level, rule or switch was added.

The proposal lives in one planning file, `src/assistant/planning/educational-pilot-proposal.json`. The only thing that reads it is the staff Playground, which can **assume** it for one simulated request. It is never read when deciding what a customer may be told.

## What the pilot would change, precisely

Under the existing model a general, public explanation of a live product does not need the product confirmed; it needs an approved, published article. Two things do need confirmation: a **commercially sensitive** article, and anything that **recommends or shows** something. So confirming an area at the educational level does two things:

1. Commercially sensitive *education* articles in that area (for example "what a pass is", "how an upgrade works") may be served, once approved and published.
2. Flexi is held to explaining and pointing in that area: no recommendation, no personal record, no action.

It does not make any draft servable. Every article still needs its reviewer's approval and publication, and a customer channel must exist.

## Areas in the proposed pilot

| Area | Product area in the register | In the pilot | Note |
|---|---|---|---|
| Company information | Company information | Educational | |
| Customer support | Support | Already confirmed | The pilot changes nothing here |
| Registration | Registration and accounts | Educational | Methods actually enabled only (KD-15) |
| Membership education | FitFlex pass | Educational | Explanation only. No price; nothing about a person's own pass. Articles need enhanced approval |
| Gym discovery education | Gym discovery | Educational | How to find a gym. Flexi does not search or recommend at this level |
| Gym eligibility education | Gym access | Educational | How pass and gym eligibility work in general. Flexi does not check a person's eligibility |
| Check-in guidance | Check-in | Educational | Detailed troubleshooting waits for a run at a real gym (KD-17) |
| Trainer discovery education | Trainers | Educational | |
| Trainer onboarding | Trainers | Educational | Steps only; no fees, commissions or timings |
| Gym owner onboarding | Gym owner tools | Educational | Steps only |
| Vendor onboarding | Vendor tools | Educational | Steps only |
| Activity education | Activities | Educational | |
| Corporate wellness enquiries | Corporate wellness | Educational | Explains the proposition and points to support. No price or package |

Thirteen areas over twelve product areas (trainer discovery and trainer onboarding are one product area).

## Kept restricted

| Product area | Why |
|---|---|
| Payments | Commercially sensitive; no payment status is ever stated |
| Refunds | Commercially sensitive; policy pending counsel |
| Marketplace | Orders and sales are transactional |
| Events | Tickets and payments are transactional |
| Gym's own passes | Owner-specific commercial terms (KD-08, KD-16) |
| Privacy, Terms | Legal text is draft pending Tanzanian counsel |
| Rewards | Switched off; not activated |
| Gym directory | Switched off in production |
| Partner plans, Programmes | Switched off |
| Insurance, Partner insights | Planned, not built |

Every one of the 25 product areas is in exactly one of the two lists.

## Isolated and reversible

- **Isolated.** The proposal is a file of planning data. The Playground sends it as "assumptions for this request only"; the reply is always marked as a simulation and can never be classed customer eligible.
- **Reversible.** Untick it and the next request is as before. To withdraw the proposal altogether, empty the file's list: nothing else depends on it.
- **Tested.** With the proposal assumed, a commercially sensitive synthetic article about the pass is answered and marked "Simulation only"; the same kind of article about events is still withheld; a payment concern still gets its conservative wording; the next request without the tick is withheld again; and the register is byte-for-byte unchanged (`specs/assistant-ai2d1.specs.mjs`, the last test).

## See it in the Playground (synthetic conditions)

1. Open the Playground, Advanced.
2. Ask "How do I upgrade my pass?" as a member. Reply: "That isn't available right now…" The synthetic demo article exists and is published, but the pass is not confirmed and the article is commercially sensitive.
3. Tick **Assume the proposed educational pilot (simulation only)** and ask again. The synthetic upgrade article answers, classed **Simulation only**.
4. With the tick still on, ask "What happens if my payment is pending?". Payments is kept restricted: the reply is the conservative payment wording, not the article.
5. Untick and ask the first question again: withheld, as in step 2.

## What adopting it would take (not done, not authorised)

Each area would be confirmed in the product register by its business owner, at the educational level, one entry at a time, through the existing register change with its own review. That is a commercial decision for the owner and is outside this phase.
