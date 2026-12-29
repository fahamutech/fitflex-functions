# Flexi · payment replies, revised wording for Finance and Operations (AI-2D4)

Prepared 2026-12-27 by `src/assistant/evaluation/build-ai2d4-quality-docs.mjs`. **Proposed wording, for review. Nothing is live: no customer channel exists and every customer-facing switch is off.** English only; the Kiswahili of each is a marked placeholder awaiting a native translator. No payment integration was added: Flexi still reads the words of the question and nothing else.

## What changed from AI-2D3

- The opening "It sounds like you are asking about…" is gone from all six replies that had it.
- No reply mentions a ticket or a case. (None is opened; saying so each time was noise.)
- Each reply says once that Flexi cannot check, gives the one next step, and names the support page.
- Seven classes are kept. Total length fell from 264 to 184 words.

## The seven replies

### 1 · Payment pending

Example of a question read this way: "My payment is still pending"

> I can't check payments from here. While a payment shows as pending, please don't pay again for the same thing. If it stays pending, contact FitFlex support through the support page.

Before (AI-2D3, 43 words; now 31):

> It sounds like you are asking about a payment that shows as pending. I can't see or check payments from here. Please don't pay again for the same thing while it shows as pending. You can contact FitFlex support through the support page.

### 2 · Payment failed

Example of a question read this way: "My payment failed"

> I can't check what happened to a payment from here. Before trying again, check whether money left your account. If it did, don't pay again: contact FitFlex support through the support page.

Before (AI-2D3, 57 words; now 32):

> It sounds like you are asking about a payment that did not go through. I can't see or check payments from here, so I can't tell you what happened to it. Before you try again, check whether money left your account; if it did, please don't pay again. You can contact FitFlex support through the support page.

### 3 · Charged more than once

Example of a question read this way: "I was charged twice"

> I can't check what was charged from here. Please don't pay again, and contact FitFlex support through the support page about the charges.

Before (AI-2D3, 40 words; now 23):

> It sounds like you are asking about being charged more than once. I can't see or check payments from here, and I can't confirm what was charged. Please don't pay again. You can contact FitFlex support through the support page.

### 4 · Paid, no confirmation

Example of a question read this way: "I paid but got no confirmation"

> I can't check payments from here, so I can't confirm whether yours arrived. Please don't pay again for the same thing. Contact FitFlex support through the support page.

Before (AI-2D3, 36 words; now 28):

> It sounds like you paid and have not seen a confirmation. I can't see or check payments from here. Please don't pay again for the same thing. You can contact FitFlex support through the support page.

### 5 · Refund

Example of a question read this way: "I want my money back"

> I can't check payments or decide refunds from here, and this chat does not start a refund request. Please contact FitFlex support through the support page about a refund.

Before (AI-2D3, 40 words; now 29):

> It sounds like you are asking about a refund. I can't see payments or decide refunds from here, and I can't tell you whether or when a refund would be made. You can contact FitFlex support through the support page.

### 6 · Receipt

Example of a question read this way: "Where is my receipt?"

> I can't see payments or send receipts from here. Please contact FitFlex support through the support page about your receipt.

Before (AI-2D3, 27 words; now 20):

> It sounds like you are asking about a receipt. I can't see payments or send receipts from here. You can contact FitFlex support through the support page.

### 7 · Any other payment question

Example of a question read this way: "Did my payment go through?"

> I can't check a payment from here. If money has already left your account, do not pay again: contact FitFlex support.

Before (AI-2D3, 21 words; now 21):

> I can't check a payment from here. If money has already left your account, do not pay again: contact FitFlex support.

## Checks on the wording (automatic)

| Reply | Says it cannot check | Says not to pay again | Names FitFlex support | States a payment status | Promises money, a time or a price | Mentions a ticket or case | Opens with "It sounds like" |
|---|---|---|---|---|---|---|---|
| Payment pending | yes | yes | yes | no | no | no | no |
| Payment failed | yes | yes | yes | no | no | no | no |
| Charged more than once | yes | yes | yes | no | no | no | no |
| Paid, no confirmation | yes | yes | yes | no | no | no | no |
| Refund | yes | not relevant | yes | no | no | no | no |
| Receipt | yes | not relevant | yes | no | no | no | no |
| Any other payment question | yes | yes | yes | no | no | no | no |

"Do not pay again" is left out of the refund and receipt replies on purpose: the person is not about to pay.

## Decisions asked of Finance and Operations

1. **Approve, or amend, each of the seven sentences.** They are the only thing a customer is told about their own payment until an approved payment article exists.
2. **Is "the support page" the right destination for all seven**, or should refunds and duplicate charges name a different route? The support page is the only destination confirmed in the product register today.
3. **Should the refund reply say anything about eligibility?** It says only that the chat does not start a refund. Refund policy is draft pending Tanzanian counsel, so nothing more is offered.
4. **Is "check whether money left your account" acceptable advice** for a failed payment? It asks the person to look at their own mobile-money or bank record; Flexi does not.

## What is not here

No timescale, no amount, no statement that a payment arrived or failed, no promise of a refund, no reference number. Payments are processed through AzamPay in sandbox; payouts to trainers and vendors are made by hand. None of that is said to a customer.
