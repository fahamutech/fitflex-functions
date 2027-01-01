# Paying FitFlex's Lipa Namba by hand (`LIPA_NAMBA_PAYMENTS`)

Until AzamPay is live, a member pays FitFlex's own Lipa Namba from their phone and sends a proof. Staff find the money on the Lipa Namba's statement and approve. Owner's decision, 1 January 2027; it replaces, for that time, "AzamPay is the only payment method" (17 November 2026).

**Off by default.** With the switch off, or no Lipa Namba in Settings, `GET /payments/options` has no `lipaNamba` block and the member's routes answer `404 feature_disabled`.

## How it works

1. The member chooses a FitFlex Pass, an upgrade, or a gym's own plan or pass. The payment request is made as always.
2. The app shows the amount, the Lipa Namba with a copy button, the account name, the network and the QR.
3. After paying, the member sends **one** of these, and can replace it until staff verify or decide:
   - the confirmation **SMS**, pasted as it came (`POST /me/payments/:id/proof`, `kind: "sms"`);
   - a **receipt**: a photo, a screenshot or a PDF (`POST /me/payments/:id/proof/receipt`);
   - the **transaction ID**, typed (`kind: "transaction_id"`).
4. Staff open the payment in the portal, look for the transaction on the Lipa Namba statement, and approve or reject. Nothing is active before that.

## What protects the money

- **A proof is only a claim.** An SMS can be typed and a screenshot edited. Approve only what is on the statement.
- One transaction pays one request. An ID, an SMS or a file already on another pending or approved payment is refused (`payment_proof_used`), also when two people send it at the same moment.
- A receipt, or an SMS with no ID in it, can be approved only with the transaction ID staff found (`reference_required`).
- After a proof the phone is not asked to pay again through AzamPay (`manual_payment_submitted`), and a proof is not taken while a prompt is out (`payment_in_progress`).
- Five refused duplicates, or ten proofs, in an hour: `429 too_many_attempts`.

## What is read and kept

- The transaction ID and the amount are looked for in the SMS without depending on one network's wording. The samples in the spec are made up: check with a real message from each network before switching on. When nothing is found the message is still taken if it names an amount, and staff do the rest.
- The member's **balance is removed** before the SMS is kept. The SMS, the receipt and the ID are never logged or audited.
- The receipt is re-saved without place and camera details and kept in this database (`PaymentProof`), readable by staff with `payments` only. When an account is erased its proofs go; the payment and its transaction ID stay.

## Switching it on (each step is the owner's)

1. Portal, Settings: save the Lipa Namba, the name on it, the network and its QR. A number saved in 2026 may still be there: check it.
2. `AZAMPAY_PAYMENTS` off. In the sandbox a test payment opens a real pass.
3. `LIPA_NAMBA_PAYMENTS=true`. It also reaches testers and the web app, if their build has the screen.
4. Pay a small real amount from each network and follow it to the approval.

When AzamPay is live: `LIPA_NAMBA_PAYMENTS` off. No new app is needed. Proofs already sent stay readable, so open ones can be finished.

## Not covered

Shop orders, event tickets, trainer sessions and trainers' own passes. Trainers and owners do not see it.
