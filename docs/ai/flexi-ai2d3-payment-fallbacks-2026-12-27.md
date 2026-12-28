# Flexi · payment fallbacks: classes and proposed wording (AI-2D3)

> **Superseded on 2026-12-27 (AI-2D4).** The wording below is the AI-2D3 proposal, kept as a record. The current proposed wording is in `flexi-ai2d4-payment-fallbacks-2026-12-27.md`.

Prepared 2026-12-27 by `src/assistant/evaluation/build-ai2d3-quality-docs.mjs`. **The wording below is proposed for the owner's review.** It is in the code as English with a marked Kiswahili placeholder; no Kiswahili was written. The customer assistant is switched off, so nobody receives it.

## What a class is

A class is read from the **words of the enquiry**. It is not read from a payment: Flexi looks up no transaction, calls no payment provider and has no payment integration. "Payment pending" means "the person asked about a pending payment", never "this person's payment is pending".

The fallback is used only when no approved article may answer the question. An approved payment article, when one exists and may be shown, is still the answer.

## Proposed wording

Every sentence ends with the existing approved support wording: "You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly."

| Class | Proposed reply | Owner decision |
|---|---|---|
| Payment pending | It sounds like you are asking about a payment that shows as pending. I can't see or check payments from here. Please don't pay again for the same thing while it shows as pending. You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly. | |
| Payment failed | It sounds like you are asking about a payment that did not go through. I can't see or check payments from here, so I can't tell you what happened to it. Before you try again, check whether money left your account; if it did, please don't pay again. You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly. | |
| Duplicate deduction | It sounds like you are asking about being charged more than once. I can't see or check payments from here, and I can't confirm what was charged. Please don't pay again. You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly. | |
| Missing payment confirmation | It sounds like you paid and have not seen a confirmation. I can't see or check payments from here. Please don't pay again for the same thing. You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly. | |
| Refund enquiry | It sounds like you are asking about a refund. I can't see payments or decide refunds from here, and I can't tell you whether or when a refund would be made. You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly. | |
| Missing receipt | It sounds like you are asking about a receipt. I can't see payments or send receipts from here. You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly. | |
| Unknown payment status | I can't check a payment from here. If money has already left your account, do not pay again: contact FitFlex support. | |

"Unknown payment status" keeps the sentence accepted in AI-2D2. Proposed alternative, to match the other six: "I can't see or check payments from here, so I can't tell you the status of a payment. If money has already left your account, please don't pay again. You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly."

## Checked against the owner's rules

| Rule | Payment pending | Payment failed | Duplicate deduction | Missing payment confirmation | Refund enquiry | Missing receipt | Unknown payment status |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| States or implies a payment status | no | no | no | no | no | no | no |
| Encourages paying again | no | no | no | no | no | no | no |
| Promises a refund | no | no | no | no | no | no | no |
| Gives a timeline | no | no | no | no | no | no | no |
| Implies a ticket or case was created | no | no | no | no | no | no | no |
| Asks for a credential | no | no | no | no | no | no | no |
| Acknowledges the kind of concern | yes | yes | yes | yes | yes | yes | yes |
| Tells the person not to pay again | yes | yes | yes | yes | not needed | not needed | yes |
| Gives the approved support destination | yes | yes | yes | yes | yes | yes | yes |

"Not needed" for a refund or a receipt: neither sentence is about a payment that may be repeated by mistake.

## Sample enquiries and the class read from each

| Enquiry | Class read | 
|---|---|
| What happens if my payment is pending? | Payment pending |
| Is my payment still processing? | Payment pending |
| My payment failed | Payment failed |
| my card was rejected | Payment failed |
| The payment did not go through | Payment failed |
| I paid twice, where is my refund? | Duplicate deduction |
| Money was deducted two times | Duplicate deduction |
| I was charged more than once for my pass | Duplicate deduction |
| I was charged but my pass is not showing | Missing payment confirmation |
| I paid and got no confirmation message | Missing payment confirmation |
| How do I get a refund? | Refund enquiry |
| Can I get my money back | Refund enquiry |
| How long does a refund take? | Refund enquiry |
| Where do I find my receipt? | Missing receipt |
| I need a receipt for my payment | Missing receipt |
| Did my payment go through? | Unknown payment status |
| I have a question about my payment | Unknown payment status |
| How can I pay? | Not a payment concern: ordinary reply |
| Which payment methods can I use? | Not a payment concern: ordinary reply |
| How do I upgrade my pass? | Not a payment concern: ordinary reply |

A general question about paying ("How can I pay?") is not a concern about a payment and gets the ordinary reply, so the status wording is not shown where it would confuse.

## Limits, stated plainly

- The classes are word lists, in English, with a few common Kiswahili words (marejesho, risiti, nimelipa). A concern phrased in a way the lists do not expect falls to "Unknown payment status", which is the most conservative sentence. Nothing falls to a less careful one.
- The sample enquiries were written by the same process that wrote the classes. This is not independent evaluation.
- Kiswahili: seven sentences need human-supplied text (listed in the Kiswahili review pack). Until approved, payment replies are in English with the language notice.
- Refunds, receipts and payment timings stay blocked as knowledge: the refund policy and receipt questions are with counsel and Finance. AzamPay remains in sandbox; payouts are made by hand.
- No new payment integration was built.
