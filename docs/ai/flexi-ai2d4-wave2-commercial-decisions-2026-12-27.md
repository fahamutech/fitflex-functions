# Flexi · Wave 2 business decisions: membership products, payments, refunds, settlements, fees (AI-2D4)

Prepared 2026-12-27. **Decision material. Nothing here is approved, no article was written from it, and all five subjects stay blocked.** No price, visit cap, pass validity, refund time, commission percentage, settlement schedule, payment channel or receipt classification is stated as fact anywhere in this document: where one is needed, the owner supplies it.

## How to read each sheet

Six things are kept apart, because they are easy to mistake for one another:

| Term used here | Meaning |
|---|---|
| Verified functionality | What the code and the app wording were seen to do. Evidence that something exists, not that it is offered |
| Commercial policy | What FitFlex has decided to offer, written down and owned by someone. Only the business can supply it |
| Configured capability | A setting or switch that makes the functionality behave one way or another. A setting is not a decision |
| Actual live availability | Whether a real customer can use it today, with real money where money is involved |
| Customer-facing commitment | A sentence FitFlex is prepared to be held to. Flexi may only repeat these |
| Pending Finance or legal approval | What must be signed off before a commitment may be made |

"General educational wording" at the foot of a sheet is wording that could be reviewed now because it promises nothing. It is offered for review, not approved, and it is not in the knowledge base.

Order suggested: KD-08, KD-09, KD-04, KD-10, KD-11.

---

## KD-08 · Membership products

**Articles blocked (5):** `pass-tiers`, `pass-prices`, `pass-visits`, `pass-vs-gym-own-pass`, `public-pricing-overview`.

| | |
|---|---|
| Verified functionality | The app shows pass names, a number of visits, an end date and the gyms each pass can be used at. A higher pass includes the gyms of the passes below it. A member can upgrade by paying the difference; nothing renews by itself. A gym's own passes are shown apart from the FitFlex pass |
| Commercial policy | **Not written down.** The glossary marks several pass figures as assumptions and the pitch brief says pricing is "to confirm" |
| Configured capability | Prices and visit numbers are stored settings that staff can change; a gym sets its own passes |
| Actual live availability | A pass can be bought in the app, but payment collection runs in the provider's test environment. No real money is taken today |
| Customer-facing commitment | None approved. The proposed pass articles (`what-is-a-pass` and four others) wait for RD-03 in the review pack |
| Pending Finance or legal approval | Finance: the price list and what is said about tax in a price. Legal: not required for the description; required for any terms attached to a pass |

**Decisions required**

1. Are the pass names and the number of tiers final? (yes / no / these are final: ______)
2. May Flexi describe the tiers without any figure, leaving prices and visit numbers to the app screen? (recommended: yes)
3. If figures are to be stated: who owns them, and who tells the knowledge owner when one changes? (recommended: do not state them; a figure in an article goes stale)
4. How is a gym's own pass to be described next to the FitFlex pass, in one sentence the business will stand behind?

**Recommended:** option A of the backlog. Confirm the tiers; describe them without numbers; the price a customer sees is the one on the app screen.

**General educational wording, for review:** "A FitFlex pass has a number of visits and an end date. Before you pay, the app shows the price of each pass and the gyms you can visit with it. A gym may also sell its own pass, which is for that gym only."

**Status: blocked** until decisions 1, 2 and 4 are recorded.

---

## KD-09 · Payments and receipts

**Articles blocked (3):** `payment-methods`, `payment-security`, `payment-receipt`.

| | |
|---|---|
| Verified functionality | One payment provider is integrated. Test-environment payments for a pass, a trainer booking, a shop order and an event completed in November and December 2026. A shop order has a receipt the buyer can copy or download |
| Commercial policy | **Not written down:** which payment methods FitFlex offers, and what FitFlex calls a receipt |
| Configured capability | Payments have their own switch and a separate switch for live collection. Flexi's own availability check reads the second one |
| Actual live availability | **Not live.** Collection is in the provider's test environment; Flexi's check reports "not a live payment service" |
| Customer-facing commitment | None. Until live collection is on, describing a method is a promise that cannot be kept |
| Pending Finance or legal approval | Finance: the list of methods at go-live; who answers a payment query. Legal: whether the document a customer gets is a receipt in the fiscal sense (questions Q-37 to Q-49, prepared for Tanzanian counsel, not yet answered) |

**Decisions required**

1. Confirm that nothing is said about payment methods until live collection is switched on. (recommended: yes)
2. At go-live, who supplies the list of enabled methods, and in what words?
3. May Flexi say anything about payment security? If so, Finance supplies the sentence; engineering will not write one.
4. What may the document a customer receives be called before counsel answers the fiscal questions? (recommended: "confirmation of payment", not "receipt", until then; counsel to confirm)

**Recommended:** option A of the backlog.

**General educational wording, for review:** none is proposed. Every sentence about how to pay is a statement about a service that is not live. The seven fixed payment replies (see the payment wording document) are what a customer is told meanwhile.

**Status: blocked.** Also blocked by the product register: payments are not confirmed for Flexi.

---

## KD-04 · Refunds and cancellations

**Articles blocked (5):** `cancel-pass`, `payment-charged-twice`, `refund-eligibility`, `refund-time`, `refund-how`.

| | |
|---|---|
| Verified functionality | In the app a member can ask for a refund of a pass payment in two cases the app names (a payment taken twice; a pass that never activated) and can see the status of the request. Staff decide requests in the portal |
| Commercial policy | **No approved written policy.** Eligibility beyond those two cases, time limits and the cancellation rule are not decided. A time rule for cancelling trainer sessions was recorded as "to confirm" |
| Configured capability | Refund approval scopes exist for staff. A second-approver control for money exists and is switched off |
| Actual live availability | Requests can be made and decided. **Refunds are paid by hand**; nothing is paid automatically |
| Customer-facing commitment | None approved. The app says an approved refund goes "to the account you paid from"; no time is stated anywhere |
| Pending Finance or legal approval | Finance: who is eligible, the target time, the route for a double charge. Legal: the refund and cancellation terms are draft, pending Tanzanian counsel |

**Decisions required**

1. Approve a written refund policy (who is eligible, how to ask, what happens to a double charge), or decide that Flexi describes only how to ask.
2. May any time be stated? If so, Finance supplies it and commits to it. (recommended: no time until Finance has kept it for a period)
3. Is there a cancellation rule for a pass at all, in words a customer may be told?
4. Confirm that counsel reviews the wording before any of it is published.

**Recommended:** option B now (how to ask, nothing on eligibility or time), option A when Finance and counsel have a policy.

**General educational wording, for review, only if decision 1 allows "how to ask":** "To ask about a refund, open the payment in the app or contact FitFlex support. FitFlex reviews each request. This chat cannot start, check or decide a refund."

**Status: blocked.**

---

## KD-10 · Partner settlements

**Articles blocked (5):** `owner-statement`, `owner-payout-timing`, `trainer-payout-timing`, `vendor-payout-timing`, `vendor-statement`.

| | |
|---|---|
| Verified functionality | Statements are produced: weekly for trainers and vendors, monthly for gyms. Partners can open them in the app and the portal |
| Commercial policy | **The payment cycle FitFlex can actually keep is not decided.** The app wording says "FitFlex pays you each week" |
| Configured capability | The gym settlement job runs in shadow mode: it calculates and pays nothing |
| Actual live availability | **Payouts to gyms, trainers and vendors are made by hand.** No automatic payout exists |
| Customer-facing commitment | None approved for Flexi. The in-app sentence is ahead of the operation |
| Pending Finance or legal approval | Finance: the cycle, the cut-off, who answers a payout query. Legal: advisable, because a stated date becomes a term of the partner relationship. Tax treatment of statements (VAT) is an open decision |

**Decisions required**

1. May Flexi explain how to READ a statement, with no payment date? (recommended: yes)
2. What cycle will Finance commit to, per partner type, and from when? Until answered, no date is stated.
3. Should the in-app sentence "FitFlex pays you each week" be softened until payouts are automatic? (a product decision; outside this programme)
4. Confirm that settlement information about a named partner is never given by Flexi. (recommended: yes; it is restricted today)

**Recommended:** option B now, option A when Finance commits to a cycle.

**General educational wording, for review:** "Your statement lists what you earned in the period and what FitFlex has deducted. Open it under Statements. For a question about a payment to you, contact FitFlex support."

**Status: blocked.** Partner settlement information is outside the educational pilot.

---

## KD-11 · Fees and commissions

**Articles blocked (2):** `partner-fees-general`, `partner-commission-terms`.

| | |
|---|---|
| Verified functionality | Commission is held per agreement. Partner plans exist in the code and are switched off |
| Commercial policy | Set per partner, in the partner's agreement. **No general public statement exists** |
| Configured capability | Rates are stored settings. The knowledge rules never serve partner-confidential content |
| Actual live availability | Agreements are made by people; nothing about fees is shown by Flexi |
| Customer-facing commitment | None, and none recommended |
| Pending Finance or legal approval | Both, for any sentence at all |

**Decisions required**

1. Confirm that Flexi never states a fee or a commission, in general or for one partner. (recommended: yes)
2. If one general sentence is wanted, Commercial writes it and counsel reviews it; it carries no figure.
3. Who is the partner told to ask? (their agreement, their account manager, or support)

**Recommended:** option A of the backlog: refer the partner to their agreement.

**General educational wording, for review, pending decision 3:** "Fees are set out in your agreement with FitFlex. For a question about them, contact FitFlex support."

**Status: blocked.** Lowest priority of the five.

---

## What these decisions would and would not unblock

| Decision | Articles it could release for drafting | Still needed afterwards |
|---|---:|---|
| KD-08 | 5 | Enhanced approval per article; the pass confirmed for Flexi with a separate commercial confirmation; Kiswahili |
| KD-09 | 3 | Live collection switched on; counsel on receipts; payments confirmed for Flexi |
| KD-04 | 5 | Counsel; Finance sign-off; refunds confirmed for Flexi |
| KD-10 | 5 | Finance commitment to a cycle; partner-facing review |
| KD-11 | 2 | Nothing is expected to be released |

A recorded decision lets an article be DRAFTED. It does not approve the article, publish it, or confirm the product.
