# A gym's own payment QR also checks members in (`GYM_PAYMENT_QR`)

Most gyms already have a payment QR on the counter. FitFlex staff link it to the gym once, during a visit; a member then scans it in the app to check in. A gym with no payment QR uses the FitFlex entrance QR, which keeps working everywhere. Owner's decision, 1 January 2027.

**Off by default.** With the switch off the staff routes answer `404 feature_disabled` and a scanned payment QR is refused as before (`invalid_gym_qr`).

## How it works

1. **Staff** scan the QR in the portal (Gyms, "Payment QR"). One QR points at one gym; a gym can have up to 10.
2. **The member** picks "Payment QR" or "FitFlex QR" on the scan screen and scans. The app asks "Check in at <gym>?" before anything is recorded.
3. **The check-in** then runs under exactly the same rules as the FitFlex QR (pass, gym level, one visit a day, opening hours, suspended gyms). No money moves.
4. **Not linked**, or the payment company has replaced the gym's QR: `payment_qr_unknown`. The app offers the FitFlex QR instead, and staff link the new one on their next visit.

## What is read and kept

- Only QRs that follow the TANQR standard (Bank of Tanzania, 2022; EMVCo merchant-presented QR) with a correct checksum.
- Whose QR it is comes from the merchant accounts in it plus the store label. A new amount, reference or printed name does not need a new link. A new merchant number does.
- A code made for one payment (on a card machine or a phone) cannot be linked: it may carry the payment company's own account, shared by many shops.
- Kept: a one-way key, the merchant name, the last 4 digits, and whose QR it is. The scanned text is never stored or logged.
- **Whose QR it is** (M-Pesa, Mixx by Yas, CRDB Bank): staff pick it, so a gym with several QRs can tell them apart. The QR itself carries only a code for the bank or company, and no public list of those codes was found. So the first QR of each is named by staff, and later ones with the same code get the same name by themselves; staff can change it. It is for staff only and plays no part in a check-in.
- Two branches with exactly the same QR cannot be told apart: the second link is refused, and that branch uses the FitFlex QR.

## What it does not solve

A printed QR, FitFlex's or a payment one, can be photographed and scanned from somewhere else. The app warns when the phone is far from the gym, if the member already allowed location, but the member can still go on; the server does not know where they are. Each visit made this way carries `clientMeta.code = 'payment_qr'` and which link was used.

A phone's own camera shows only text for a payment QR, never a FitFlex page. Only the FitFlex QR opens one.

## Routes

| Who | Route |
|---|---|
| Staff with `gyms` | `GET` and `POST /admin/gyms/:gymId/payment-qrs`, `PATCH` (`provider`) and `DELETE /admin/gyms/:gymId/payment-qrs/:id` |
| Member, trainer | `POST /me/checkins/scan` with `{ gymQr, preview: true }`, then `{ gymQr, confirmGymId }` |

## Turning it on

Deploy (the migrations add one table), set `GYM_PAYMENT_QR=true` in BFast and `NEXT_PUBLIC_GYM_PAYMENT_QR=true` in the portal, link the gyms, then send members an app built with `PAYMENT_QR_CHECKIN=true`. Before that: check with the payment companies, or a lawyer, that their terms allow the QR to be read this way.
