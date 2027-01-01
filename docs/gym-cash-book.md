# A gym owner's book of money in and out (`GYM_CASH_BOOK`)

The owner sees one month of the gym's money on one page: what came in, what went out and what is left. FitFlex already knows part of it. The owner writes down the rest. Owner's decision, 1 January 2027. This is Phase 1, for gym owners only.

**Off by default.** With the switch off every route answers `404 feature_disabled` and nothing else reads or writes the book.

## Where each amount comes from

| Amount | From | In the totals |
|---|---|---|
| Paid by FitFlex | `GymSettlement` (live, `paid`) and `Invoice` (`paid`), by the day it was paid | yes |
| Memberships at the desk | approved `PaymentRequest` with provider `admin_manual` for a `direct_sub` of this gym | yes |
| Written by the owner | `GymCashEntry` | yes |
| `waitingTzs` | statements approved or payable, and unpaid invoices | **no**: the gym does not have it yet |
| `appSales` | plans and passes members bought in the app, as the members paid | **no**: FitFlex received it, and no record yet says when or how much of it reached the gym |

What FitFlex knows is read where it is kept and never copied into the book, so a payment that is reversed leaves the month by itself.

## A pass sold at the desk

The owner picks any pass the gym sells: **daily, weekly, monthly, or one of its own custom passes**. The name and price come from the gym's rate card. They choose how many were sold, and can change the total (a discount). A pass that is on no list is written by name with its price.

- The entry keeps the name and price of that day. Changing the rate card never changes an old entry.
- Custom passes are offered while `GYM_CUSTOM_PASSES` is on. A gym that sells only its own passes is not offered the three standard plans (`standardPlanRates`, the same rule as everywhere that sells them).
- This is for buyers **who are not added as members in the app**. Adding or renewing a member already records what they paid, so writing it here too would count it twice. The app says so on the screen.

## Rules

- Whole TZS, 1 to 1,000,000,000. The day is an East Africa Time calendar day, never in the future.
- `clientRef` makes a repeated tap one entry.
- Every addition, correction and removal is kept in `GymCashEntryChange` with who and when. A removed entry leaves the totals and stays in `removed`.
- **Missing days**: days with no income written down, from the day the book was started to yesterday. The owner can say there was none that day.
- "Left" is money in minus money out. It is not profit: unpaid bills, stock and tax are not in it, so no text may call it profit.
- FitFlex pays none of these bills and sends no reminder in Phase 1.

## Who can read it

Only the gym's owners (`requireGymOwner`, their own gyms). Gym staff cannot, and no FitFlex page or report reads it. Changes are kept in the book's own table and not in `AuditLog`, which FitFlex staff read. Amounts, notes and categories are never logged. Salaries are one total: the app asks owners not to write a person's name.

## Routes

| Route | |
|---|---|
| `GET /owner/gyms/:gymId/cash-book?month=YYYY-MM` | the month, the passes to choose from, and the entries |
| `POST /owner/gyms/:gymId/cash-book/entries` | write down an amount |
| `GET`, `PUT`, `DELETE /owner/gyms/:gymId/cash-book/entries/:id` | its history, correct it, remove it |
| `PUT`, `DELETE /owner/gyms/:gymId/cash-book/none-days/:date` | no income that day, and take it back |

## Turning it on

Deploy (the migration adds three tables), set `GYM_CASH_BOOK=true` in BFast, then send an app built with `GYM_CASH_BOOK=true`. Before that: the Privacy Policy and the gym owner terms should say that FitFlex keeps what owners write here, and a lawyer should read that text.

Not in Phase 1: receipts, bills that repeat, staff access, export, the portal, and vendors, trainers and companies.
