# A gym owner's book of money in and out (`GYM_CASH_BOOK`)

The owner sees one month of the gym's money on one page: what came in, what went out and what is left. FitFlex already knows part of it. The owner writes down the rest. Owner's decision, 1 January 2027. This is Phase 1, for gym owners only.

**Off by default.** With the switch off every route answers `404 feature_disabled` and nothing else reads or writes the book.

## Where each amount comes from

| Amount | From | In the totals |
|---|---|---|
| Paid by FitFlex | `GymSettlement` (live, `paid`) and `Invoice` (`paid`), by the day it was paid | yes |
| App sales of the gym's own plans, `plansPaid` | `GymPlanStatement` (`paid`), by the day it was paid: what the gym really got, after commission and refunds (docs/gym-plan-statements.md) | yes |
| Memberships at the desk | approved `PaymentRequest` with provider `admin_manual` for a `direct_sub` of this gym, except the payments of passes sold in the book | yes |
| Written by the owner | `GymCashEntry` | yes |
| `waitingTzs` | statements approved or payable, and unpaid invoices | **no**: the gym does not have it yet |
| `appSales` | plans and passes members bought in the app, as the members paid | **no**: FitFlex received it. It counts when FitFlex pays the gym |
| `appSales.gymToComeTzs` | the gym's share of those sales that it has not been paid, whatever month they were bought in. Only while `GYM_PLAN_STATEMENTS` is on | **no**. Below zero when refunds took back more than the gym is owed |

What FitFlex knows is read where it is kept and never copied into the book, so a payment that is reversed leaves the month by itself. An app sale is never counted twice: what the member paid is never in a total, and a pass the owner sold at the desk is never on a statement.

## A pass sold at the desk

The owner picks any pass the gym sells: **daily, weekly, monthly, or one of its own custom passes**. The name, price and length come from the gym's rate card, and the owner can change what was paid (a discount). A pass that is on no list is written by name, with its price and how long it runs.

**Every pass is sold to somebody** (owner's decision, 1 January 2027), so that they can scan at the door and be reminded before it ends. The owner finds the person among the gym's members, or adds someone new. The sale then does what adding or renewing a member does, with the same records (`gym-pass-sale-service.mjs`):

| Sold to | What happens |
|---|---|
| A member whose membership is running | the pass is added to the end of it: no day is lost |
| A member whose membership ended or is paused | it starts again on the day of the sale |
| A member on a pass bought in the app | that pass is not touched; a new membership is `scheduled` for when it ends |
| Someone who came with FitFlex Pass | a membership of this gym starts |
| Someone new, `V2_INVITES` off | an account and a membership, at once |
| Someone new, `V2_INVITES` on | an invitation with a link; the membership starts when they accept, from the day it was paid |
| New to this gym, on FitFlex already | the app says so, with their first name and last initial, "Neema S." (`409 on_fitflex`), and the owner confirms it is them. The pass then goes to the account they have: at once, or when they accept the invitation, which is also in their app. Nobody gets a second account |

- The payment's id is made from the sale (`paymentRequestId` on the entry). That is how one sale sent twice is one payment, and how the month counts it once: under passes, and not again as a desk payment. An invited person's payment gets that id when they accept.
- A gym pass for several people is recorded for the person who paid. The others are added under Members, with no amount.
- **Correcting** a sale changes the amount, the method and the note, and the amount on the payment. The pass, the person and the day cannot change: remove it and record it again.
- **Removing** a sale cancels its payment and puts the membership back as it was. If something changed the membership since, it stays as it is and the app says so. An open invitation is withdrawn.
- The entry keeps the name and price of that day. Custom passes are offered while `GYM_CUSTOM_PASSES` is on, and a gym that sells only its own passes is not offered the three standard plans (`standardPlanRates`).
- FitFlex's own Book Keeping already counts desk payments as FitFlex income. These payments are desk payments too, so that report needs its fix before this is turned on.

## Rules

- Whole TZS, 1 to 1,000,000,000. The day is an East Africa Time calendar day, never in the future.
- `clientRef` makes a repeated tap one entry.
- Every addition, correction and removal is kept in `GymCashEntryChange` with who and when. A removed entry leaves the totals and stays in `removed`.
- **Missing days**: days with no income written down, from the day the book was started to yesterday. The owner can say there was none that day.
- "Left" is money in minus money out. It is not profit: unpaid bills, stock and tax are not in it, so no text may call it profit.
- FitFlex pays none of these bills and reminds nobody of a bill in Phase 1.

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

Deploy (the migrations add three tables), set `GYM_CASH_BOOK=true` in BFast, then send an app built with `GYM_CASH_BOOK=true`. Before that: the Privacy Policy and the gym owner terms should say that FitFlex keeps what owners write here, and a lawyer should read that text.

Not in Phase 1: receipts, bills that repeat, staff access, export, the portal, and vendors, trainers and companies.
