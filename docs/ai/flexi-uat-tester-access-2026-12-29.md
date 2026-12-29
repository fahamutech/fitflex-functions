# Flexi · UAT tester access (AI-3B.2 §7 and §14)

Prepared 2026-12-29. **No invitation has been sent.** No tester account exists outside the automated specs. Creating
accounts for real people and sending them links needs the owner's approval first.

## 1. What a tester account is

A made-up account (`uat_kb_tester_<tag>`, one per person, address ending `@example.test`) with one permission,
`knowledge_test`. It works only on a backend that runs as UAT, on a database named `fitflex_uat_*`.

| A tester can | A tester cannot (the server refuses, not only the screen) |
|---|---|
| Open the test workspace assigned to them | Approve or publish knowledge |
| Open the customer preview | Approve or edit translations |
| Choose a made-up persona | Change product availability or any configuration |
| Ask test questions and rate the replies | See a real customer's record |
| Run the scenarios assigned to them | See provider credentials or the connector's settings |
| Record a result with evidence | Switch the AI connector on or start a provider request |
| Report a defect | Open any other part of the admin portal |

The tester's name on a result is the test account's name. The team keeps the list of who has which tag; it is not
stored in the system.

## 2. Setting it up (operator, after the owner approves)

On the UAT machine, with `FITFLEX_ENV=uat`, `AI_KNOWLEDGE_ADMIN=true` and `DATABASE_URL` naming the UAT database:

```
node scripts/uat-staff.mjs accounts --expect-db=fitflex_uat_flexi --only=kb_tester --testers=t1,t2
node scripts/uat-staff.mjs links --expect-db=fitflex_uat_flexi --only=kb_tester --testers=t1 --portal=https://<the UAT portal address>
```

- `accounts` makes the accounts and assigns the 52 chat scenarios to each. Add `--scenarios=IU-01,IX-03` to assign only some.
- `links` prints a one-time link for each person. It works once, within 15 minutes. The session lasts at most 8 hours.
- Give a link only to the person it is for, by a private message, when they are ready to start. Never post it in a group.
- A phone must be able to reach the UAT portal: the same Wi-Fi as the UAT machine, over https.
- When testing ends: `node scripts/uat-staff.mjs revoke --expect-db=fitflex_uat_flexi --all`

The 13 gym visits stay with staff. They need a person at a gym and are not assigned to testers.

## 3. For the tester, on a phone

1. Open the link you were sent, in Chrome (Android) or Safari (iPhone). It works one time, so do not preview or forward it.
2. You arrive at **Test Flexi**. Everything there is made-up test data.
3. Open **My scenarios** and tap one. It tells you who to ask as, what to ask and what should happen.
4. Open **Try Flexi**. Tap **Settings** to choose who you are and the language, then ask the question. Read the reply as a customer would.
5. Take a screenshot (Android: power + volume down; iPhone: side button + volume up).
6. If something is wrong, tap **Report a problem** under the reply. You get a reference such as FLX-UAT-0001.
7. Go back to **My scenarios** and record **Passed**, **Failed**, **Blocked** or **Test again**. Say what happened and name the screenshot. A failure needs the reference from step 6. Some scenarios mention "diagnostics": those are for staff. Judge the reply you see.
8. When you finish, tap **Sign out**. For another day, ask for a new link.

Do not type a real name, phone number, email address, payment detail or password into the chat.

If the link says it was used or has expired, ask for a new one. That is normal after 15 minutes.

## 4. DRAFT invitation (not sent; for the owner to approve)

> **English (DRAFT)**
> Hello [name]. We are testing Flexi, the FitFlex assistant, before anyone can use it. Would you spend about 45 minutes
> asking it questions on your phone and telling us what went right and wrong? It uses made-up data. Please do not type
> real personal or payment details. If you agree, we will send you a private link when you are ready to start; it works
> once and for 15 minutes.

> **Kiswahili (DRAFT)**
> [SW pending native writer: to be written by a person, not translated by the system]

Before sending: the owner approves the names, the wording and any payment or thanks offered to testers.

## 5. Not verified yet

- No person has used a tester account. All 65 UAT scenarios remain not carried out.
- No real phone has opened the tester workspace. The screens were checked at phone width (390 px) in a desktop browser only.
