# Flexi · Rewards availability: minimum read-only integration (proposal, not implemented)

Prepared 24 December 2026 for owner decision 2.3. **Nothing in this proposal has been built.** AI-2B changed no Rewards file, did not widen the Rewards isolation allow-list and did not touch its guard tests.

## Where things stand

- The Rewards module is isolated: a guard test (`specs/loyalty-admin-enablement.specs.mjs`) fails if a file outside an allow-list refers to it.
- No Flexi file refers to Rewards code or switches. The product register has a `rewards` entry, classified DISABLED, whose runtime control is a name that no probe answers. An unanswered control is treated as unknown, and unknown is unavailable. So Flexi says "not available" for anything about Rewards, whatever the real switches are. This is tested.
- This satisfies "until appropriately integrated, unknown Rewards availability must remain unavailable to Flexi".

## The minimum change to make Rewards availability known

One fact is needed: is the Rewards programme on for customers, yes or no. Per-gym enablement, balances, stamps and redemptions are not needed for general explanations and are out of scope.

| # | Change | File | Size |
|---:|---|---|---|
| 1 | In the start-up file, pass one more probe to the assistant: `rewardsOn: () => loyaltyOn()` (a function the start-up file already imports for other purposes). | `src/bootstrap/services.mjs`, already on the Rewards allow-list | One line |
| 2 | In the assistant's runtime controls, accept the injected `rewardsOn` probe and report it under the control name the register already uses. The assistant still imports nothing from Rewards. | `src/assistant/runtime-controls.mjs` | About five lines |
| 3 | Nothing in the Rewards module. Nothing in its allow-list. Nothing in its guard tests. | None | None |

Because the only file that would mention a Rewards function is one already allowed to, **the allow-list would not need to grow**. If review finds that it would, this proposal stops and returns to the owner.

## Isolation tests to add with it

1. The assistant folder still contains no reference to Rewards code (the existing AI-1 import test already enforces this; add an explicit assertion).
2. With no probe wired, Rewards is unavailable (exists today).
3. With the probe returning false, an article about Rewards is withheld; with it returning true and the product still unconfirmed, a general explanation is allowed and a commercial or recommending article is still withheld.
4. If the probe throws, the control is unknown and Rewards is unavailable.
5. The Rewards guard test passes unchanged, and its allow-list file is byte-for-byte the same.
6. The probe is read-only: calling it writes nothing and changes no Rewards state.

## What stays out of scope

Reading a member's stamps or rewards, per-gym enablement, redemptions and anything that writes. Those belong to the personal-data tools of a later phase and would need their own approval.

## Decision requested

Approve or decline changes 1 and 2 with tests 1 to 6, to be done in a later phase.
