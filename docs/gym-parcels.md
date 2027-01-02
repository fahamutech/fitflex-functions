# Shop orders collected at a gym

Off by default (`GYM_PARCELS`). Off: nothing changes. The seller marks a pickup order ready and delivered, and the gym is not part of it.

## On

1. **The member chooses a gym.** Any active gym (`GET /shop/pickup-gyms`): `yes` holds parcels already, `ask` has not been asked, `no` is not possible now and is refused with `409 gym_no_parcels`.
2. **The order is paid.** Each seller's part becomes a parcel. At a gym that holds parcels, it is under Coming.
   At a gym that was not asked yet, **its owner is asked now** (below).
3. **The seller sends it** ("on the way"). The gym's owner and the staff who check members in are told.
4. **The gym takes it in.** The order becomes ready for pickup. The buyer is sent six digits, and the seller is told.
5. **The buyer comes.** Staff type the code, see "Neema S.", the order number and what is in the parcel, and open it together.
6. **The gym hands it over.** The order is delivered. Kept: who handed it over, when, how it was proved, and who collected it. The buyer and the seller are told.

The seller can no longer say "ready" or "delivered" for such an order (`409 gym_confirms_pickup`; their order carries `gymConfirms: true` and leaves the two out of `nextStatuses`). FitFlex still can. **A seller is paid for delivered orders, so this also decides when an order enters their weekly statement.** The payout rules themselves are unchanged.

## Asking a gym

The owner can also agree without being asked ("We hold parcels"). Otherwise, once the order is paid:

- The owner is told what was ordered, not who by. Their answer is the same switch (`PUT …/parcels/settings`), so **one yes is for every member**, and it answers every order that waits for that gym.
- Until then the seller may accept and pack, but not send (`409 gym_not_accepted`; the order carries `gymWaiting: true`).
- **Yes:** the buyer and the seller are told, and it goes on as above.
- **No:** the buyer is told, and chooses another gym or a home address (`POST /me/shop-orders/:id/delivery`). The gym is `no` for 30 days, unless its owner changes their mind; then members may ask again.
- **No answer:** the buyer may choose again at any time, and is told so once after 48 hours.

Choosing again changes the place only: not the price, and not the payment. There is no delivery fee on an order, so home delivery costs the same. The buyer can also cancel, as with any order that was not sent.

## When something is not ordinary

| | |
|---|---|
| Someone else collects | the buyer gives them the code; staff write the person's name |
| No phone, or it is off | the order number and the buyer's phone number, which the system compares and never shows. Only the buyer, with a reason. The owner sees each one on the desk |
| Wrong code or number | 8 in 15 minutes, then that person waits |
| Wrong, damaged or missing item | "There is a problem": it stays at the gym, and the seller is told |
| Cancelled or refunded while at the gym | `handOver: false`: it goes back to the seller |
| Two sellers in one order | a parcel each, one code. The buyer sees which has arrived |
| An answer is lost | every step can be repeated: it is done once, and told once |

## Not in this version

- No internet at the desk: nothing can be handed over in the system until it is back.
- A reminder, or a limit in days, for a parcel nobody collects.
- Returns and refunds after delivery.
- SMS: messages go to the app's inbox and as a push.
- A fee for the gym.
- FitFlex's own page of all parcels.

## The code

Six digits, worked out from the server's secret, the order and the gym. It is the same for as long as the parcel waits and is not kept in these tables. It is in the message sent to the buyer and in `GET /me/shop-orders`, and nowhere else: not on the desk, not in the seller's order, not in a log.

## Turning it on

1. Deploy (the migrations add three tables) and set `GYM_PARCELS=true` in BFast.
2. The portal with `NEXT_PUBLIC_GYM_PARCELS=true`, so that owners can agree and staff have the desk.
3. An app built with `GYM_PARCELS=true`, for the buyer's code and the desk on a phone.

Before that: the gym's terms on holding orders (whose loss it is, any fee, how many days) are with the lawyer, and the Privacy Policy should say that gym staff see a buyer's first name, initial and items. Pickup orders paid before it is on keep going the old way.
