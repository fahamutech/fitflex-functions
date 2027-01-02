# The weekly statement for a gym's own plans sold in the app (`GYM_PLAN_STATEMENTS`)

Members and trainers buy a gym's own plans in the app and pay FitFlex. Once a week this adds up each gym's sales, takes FitFlex's commission and any refunds off, and shows what FitFlex owes the gym. Staff check it, a second person approves it, and the payment is made by hand and recorded here. It is step 2 of 4 of the plan for paying gyms their app sales. **Nothing here moves money.**

**Off by default.** Every route answers `404 feature_disabled` and the weekly job does nothing until all three are set:

| Setting | |
|---|---|
| `GYM_PLAN_STATEMENTS` | `true` |
| `GYM_PLAN_SALES` | `true` (docs/gym-plan-sales.md: what counts as a sale, and the commission) |
| `GYM_PLAN_SALES_FROM` | the first East Africa Time day that counts |

## What is on a statement

One statement per gym and Monday to Sunday week (EAT). For each sale it holds

> all that is owed for the sale by the end of that week, minus what the gym's live statements already hold for it.

That one rule covers every case, and no run can pay a sale twice:

| Line | When |
|---|---|
| `sale` | the sale's first time on a statement |
| `part` | the next month of a pass longer than three months |
| `refund` | a refund FitFlex agreed to after the sale was on a statement; takes money off |
| `cancelled` | the payment itself was undone; takes back what was paid for it |
| `correction` | gives back what an earlier line took off, after that statement was voided |

`soldTzs - refundedTzs - commissionTzs = payoutTzs` on every line and on the statement.

- **Long passes.** The gym gets a pass longer than 3 months (13 weeks, 92 days) in equal monthly parts: the first on the day of the sale, then one each month. Parts are rounded down and the last one takes the rest.
- **Refunds after the gym was paid** come off its next statement. A gym that owes more than it earned gets no statement that week. Nothing is written for it, so the debt is simply still there the next week. Preparing a week lists those gyms under `carried`.
- **Mobile money costs** (what AzamPay takes) are FitFlex's. They are not on the statement.
- A sale keeps the gym, the rate and the day it was first put on a statement with.

These are the suggestions in the plan. The ones the owner has not decided yet are refunds after payment, long passes, who bears the mobile money cost and the first day; each is one rule in `src/shared/gym-plan-statement.mjs` or one setting.

## The path

`draft → submitted → approved → payable → paid`, or `voided`: the same path, code and permissions as vendor and trainer statements (`partner-statement-workflow.mjs`).

- Whoever submits a statement cannot approve it. A void needs one person to ask and another to confirm.
- `payable` and `paid` check the gym's payout account each time (`payout-eligibility.mjs`).
- Voiding frees its sales for the next statement. Only a statement that was not paid can be voided.
- The owners are told when it is approved and when it was paid, in Swahili unless they chose English.
- The weekly job prepares drafts every Monday at 6:10 AM EAT. Running it again makes drafts again and leaves a statement that was sent on alone. A week cannot be prepared again for a gym that has a statement for a later one.

The database holds the same rules whatever the code does: figures add up and are above zero, they and the lines are fixed once a statement leaves draft, a paid or voided one never changes, and a sale's live lines never add up to more than the buyer paid.

## Who can use it

| Route | Who |
|---|---|
| `POST /admin/gym-plan-statements/prepare`, `/:id/submit`, `/:id/hold` | staff with `settlements_prepare` |
| `POST /:id/approve`, `/reject`, `/release`, `/void` | staff with `settlements_approve` |
| `POST /:id/void-request`, `/void-request/cancel` | either of the two |
| `POST /:id/payable`, `/pay` | staff with `settlements_pay` |
| `GET /admin/gym-plan-statements`, `/:id` | staff with `payments` |
| `GET /owner/gyms/:gymId/plan-statements`, `/:id` | the gym's owners, their own gyms only. Not gym staff |

An owner sees a statement from the moment it is sent for approval, without staff names, hold or void reasons. While this is on, each sale on the owner's page of sales also says where its money is: `payout` (`waiting`, `in_statement`, `part_paid`, `paid`), `paidTzs`, `inStatementTzs` and `parts`.

In the owner's book of money in and out (docs/gym-cash-book.md) a statement counts as money in on the day it was paid. What is still to come is shown there and not counted. This is step 3 of the plan.

## Before it is turned on

- The gym partner terms need the 17% commission, the weekly payment and the monthly payment of long passes.
- A gym that keeps an older agreed rate needs its own row in `GymPlanCommission` first. There is no staff page for rates.
- Paying through AzamPay instead of by hand is step 4.
