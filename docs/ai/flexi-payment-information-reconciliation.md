# Flexi · payment information reconciliation

Prepared 24 December 2026 for owner decision 2.4. It compares what different FitFlex sources say about paying, so that the owner can decide what Flexi may tell customers. **Until that decision, Flexi names no payment channel, states no refund timeline and never says a payment has been confirmed.** All payment and refund articles are held as unconfirmed.

## Three different things

| Term | Meaning | Example |
|---|---|---|
| Payment aggregator | The company FitFlex's backend connects to | AzamPay |
| Payment instrument | What the customer pays with | A mobile-money wallet; a bank account |
| Enabled collection channel | An instrument that is switched on for FitFlex's merchant account in production | Not known for production |

A sandbox integration with an aggregator shows the code works. It does not show which channels are enabled for production, and it is not evidence that production payments are active.

## What each source says

| Source | What it says about how to pay | Status of the source |
|---|---|---|
| Backend code (`src/integrations/payments/azampay.mjs`) | AzamPay is the only provider. The code accepts mobile-money providers Airtel, Tigo, Halopesa, Azampesa and Mpesa, and bank checkout through CRDB and NMB. | Authoritative for what is built. Says nothing about what is commercially enabled. |
| Backend configuration | AzamPay environment is sandbox. Sandbox payments completed on 25 November and 14 December 2026. | No production collection has happened. |
| Project working agreement (`CLAUDE.md`) | "AzamPay is the only payment provider." | Current. |
| Canon: market and compliance | Support M-Pesa (Vodacom), Tigo Pesa and Airtel Money; cards secondary. | A strategy statement, not a statement of what is enabled. |
| Canon: value proposition, design system, product scope | "Pay by M-Pesa/Airtel"; "East African options including M-Pesa". | Marketing intent. |
| Older business and technical documents in the parent repository (backlog, platform overview, technical onboarding brief, RFP, earlier "implemented as of" snapshots) | Refer to Selcom. | Out of date: Selcom was replaced by AzamPay. |
| Public website and store listings | Recorded in the AI-0 review as naming M-Pesa, Airtel Money and Selcom. Not re-read for this document. | To be checked and corrected by the business. |
| Mobile app and portal | Send the customer to the AzamPay flow; some manual-payment instructions exist behind a switch that is off. | Follows the backend. |

## Conflicts

| # | Conflict | Risk if Flexi repeated it |
|---:|---|---|
| 1 | Selcom is named in older documents and, per the AI-0 review, on the public website; the backend has no Selcom integration in use. | Telling customers to pay by a route that does not exist. |
| 2 | Marketing names M-Pesa and Airtel as if available now; production channels are not confirmed. | Promising a channel the merchant account may not have. |
| 3 | The backend supports Halopesa, Azampesa and bank checkout; no customer-facing document mentions them. | Under- or over-stating the options. |
| 4 | "Tigo" in code; the brand customers know may differ today. | Naming a brand incorrectly. |
| 5 | No source states how long a refund takes. Refunds and payouts are processed by hand. | Inventing a timeline. |
| 6 | Card payments: "secondary" in canon; not built. | Implying cards are accepted. |

## What Flexi does today

- The `payments` product needs two runtime answers, both true: AzamPay payments on, and AzamPay collection live. The second is false on sandbox, so any article that depends on payments is withheld and the customer gets "not available".
- `payments` and `refunds` are unconfirmed, so no commercial article about them is served even if the switches were on.
- KB-06 articles need a verified source and an independent publisher.
- Payment status, amounts and receipts are never taken from an article.

## Decisions needed from the owner

1. Which instruments are enabled for production collection, by name as customers should see them.
2. Whether bank checkout (CRDB, NMB) is offered to customers.
3. The date production collection starts; until then, what Flexi should say when asked how to pay.
4. The refund policy and the time a refund takes, after Tanzanian counsel has reviewed the legal text.
5. Who corrects the public website and store listings where they mention Selcom.
6. Whether manual payment instructions are to be described at all.
