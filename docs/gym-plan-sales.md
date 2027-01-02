# A gym's own plans sold in the app, as its owner sees them (`GYM_PLAN_SALES`)

Members and trainers buy a gym's own plans in the app and pay FitFlex the full price. Until now the gym's owner could not see those sales. This page lists each one with FitFlex's commission and what is left for the gym. It is step 1 of 4 of the plan for paying gyms their app sales: **it shows, and pays nobody**.

**Off by default.** The route answers `404 feature_disabled` until both are set:

| Setting | |
|---|---|
| `GYM_PLAN_SALES` | `true` |
| `GYM_PLAN_SALES_FROM` | the first East Africa Time day that counts, `YYYY-MM-DD`. Sales before it were tests and are never shown |

## What counts as a sale

An approved `PaymentRequest` that FitFlex received for this gym's

- daily, weekly or monthly plan (`direct_sub`),
- own custom pass (`GymPassPurchase`), one sale however many people it covers,
- trainer pass (`trainer_pass`).

Not a sale here: a membership paid at the gym's desk (`admin_manual`, also a pass sold in the cash book), because the gym has that money already; FitFlex Pass, which has its own statements; anything unpaid, and a payment that was later rejected.

The day and month of a sale are those of `decidedAt`, in East Africa Time.

## Commission

- The rate is in `GymPlanCommission`: 17% for every gym (owner's decision, 30 December 2026), or the rate agreed with one gym when it has its own row.
- **A sale keeps the rate of the moment it was paid.** To change a rate, add a row that starts now or later. The database refuses a rate that starts in the past and an edit of a saved one, so no change can reach a sale already made.
- `Gym.commissionRate` is not read. Most gyms carry the 12 it was filled with by default, which nobody agreed.
- Whole TZS: the commission is rounded, and the gym gets the rest, so the two always add up to the price.
- A refund FitFlex agreed to (`Refund` `approved` or `paid`) comes off the price first: a full refund earns neither side anything. A refund that is only asked for changes nothing.

`soldTzs - refundedTzs = commissionTzs + gymTzs`, for each sale and for the month.

## Who can read it

The gym's owners only (`requireGymOwner`, their own gyms). Gym staff cannot. It shows the buyer's name, the plan, the day and the amounts, and no phone, email or payment reference. Amounts are never logged.

## Route

`GET /owner/gyms/:gymId/plan-sales?month=YYYY-MM`, newest first, at most 500 sales listed; the totals count them all. The state of each sale is `waiting`, `part_refunded` or `refunded`. With `GYM_PLAN_STATEMENTS` on, each sale also says where its money is (docs/gym-plan-statements.md).

## Before it is turned on

- The gym partner terms still say 10 to 15%. They need the new version before an owner is shown 17%. A gym that keeps an older agreed rate gets its own row first.
- There is no staff page for rates yet.
