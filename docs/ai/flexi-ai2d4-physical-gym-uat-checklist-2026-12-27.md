# Flexi · physical gym UAT checklist for check-in knowledge (AI-2D4)

Prepared 2026-12-27 for the owner to carry out at a gym. **This UAT has not been carried out. Nobody working on Flexi has visited a gym, opened a gym's system or used a customer's account for it.** Its purpose is to see with your own eyes what the check-in articles say, so that Operations can confirm their wording (review decision RD-06).

## Before you go

| You need | Why |
|---|---|
| One participating gym whose owner has agreed to the test, and a member of its reception staff | Reception scans and verifies |
| Two TEST member accounts created for this purpose (not real customers): one with a pass that is running, one without | Eligibility scenarios |
| One test account whose pass has ended, and one whose payment is still pending, if they can be arranged | Scenarios 10 and 6 |
| An Android phone with the current FitFlex app; a second phone if available | Camera and connection scenarios |
| The gym's printed entrance QR code, and one printed before the gym last renewed it if the gym has one | Scenarios 4 and 9 |
| This checklist, and a way to take screenshots and photos | Evidence |

Use test accounts only. Do not look up, open or photograph any real member's record. Photograph screens, not people. Write down the date, the gym, the app version (Settings) and who took part.

For every scenario record: **Pass / Fail / Could not test**, what you saw in one line, and the evidence. Where the expected outcome says "observe", there is no agreed rule yet: what you see is the finding.

## Scenarios

### 1 · Member arrival

| | |
|---|---|
| Preconditions | Test member with a running pass; signed in; phone online |
| Steps | 1. Arrive at reception. 2. Open the app. 3. Open Gym check-in |
| Expected outcome | The check-in screen offers two ways: Show my QR and Scan gym QR |
| Evidence required | Screenshot of the check-in screen |
| Knowledge article affected | `checkin-how` |
| Business decision supported | RD-06: the two ways are described correctly |

### 2 · Membership eligibility

| | |
|---|---|
| Preconditions | The same member; the gym is one the member's pass can be used at. Then repeat at (or for) a gym the pass does not cover, if one is available |
| Steps | 1. Open the pass and tap View gyms. 2. Find this gym in the list. 3. Check in |
| Expected outcome | The gym is in the list and the check-in is accepted. For a gym not in the list: observe what the member is told |
| Evidence required | Screenshot of the list showing the gym; screenshot of the result |
| Knowledge article affected | `gyms-for-my-tier`, `checkin-how`, `partner-vs-listed-gym` |
| Business decision supported | RD-06 (what a member needs before checking in); RD-03 rule 2; RD-05 |

### 3 · QR presentation (reception scans the member)

| | |
|---|---|
| Preconditions | Member with a running pass; reception signed in to the gym's FitFlex account |
| Steps | 1. Member taps Show my QR. 2. Reception taps Scan Member QR and scans it |
| Expected outcome | Both screens confirm the check-in. The member's app says they are checked in |
| Evidence required | Screenshots of the member's confirmation and of reception's screen |
| Knowledge article affected | `checkin-how`, `owner-checkins` |
| Business decision supported | RD-06 |

### 4 · Member scanning the gym QR

| | |
|---|---|
| Preconditions | The gym's entrance QR code is displayed; member with a running pass |
| Steps | 1. Member taps Scan gym QR. 2. Points the camera at the entrance code |
| Expected outcome | The app confirms the check-in without reception doing anything |
| Evidence required | Screenshot of the confirmation; photo of where the code is displayed |
| Knowledge article affected | `checkin-how` |
| Business decision supported | RD-06 |

### 5 · Reception verification

| | |
|---|---|
| Preconditions | Scenario 3 or 4 just completed |
| Steps | 1. Reception opens Check-ins on the gym dashboard. 2. Finds the check-in just made |
| Expected outcome | The check-in appears under today, marked as a visit through FitFlex or as the gym's own member. **Observe whether the member's name is shown** |
| Evidence required | Screenshot of the list (test account only) |
| Knowledge article affected | `owner-checkins` |
| Business decision supported | RD-06: whether the article may say names are shown |

### 6 · Duplicate check-in

| | |
|---|---|
| Preconditions | The member checked in a few minutes ago |
| Steps | 1. Check in again the same way. 2. Check in again the other way |
| Expected outcome | Observe: what the member is told, whether a second visit is counted on the pass, and what reception sees |
| Evidence required | Screenshots of each message; the visits-left figure before and after |
| Knowledge article affected | `checkin-how` (says nothing about this today) |
| Business decision supported | Whether an article on a repeated check-in is needed; RD-06 |

### 7 · Connectivity interruption

| | |
|---|---|
| Preconditions | Member with a running pass |
| Steps | 1. Turn on aeroplane mode. 2. Try Show my QR, then Scan gym QR. 3. Turn the connection back on and try again |
| Expected outcome | Observe: whether the QR is shown without a connection, what message appears, and whether the check-in completes once the connection returns without a second visit being counted |
| Evidence required | Screenshots with the connection off and after it returns |
| Knowledge article affected | `checkin-how` (says nothing about this today) |
| Business decision supported | Whether Flexi may give any advice about a weak connection |

### 8 · Camera permission denied

| | |
|---|---|
| Preconditions | In the phone's settings, remove the app's camera permission |
| Steps | 1. Tap Scan gym QR. 2. Refuse the permission if asked. 3. Then use Show my QR instead |
| Expected outcome | The app explains that it needs the camera. Show my QR still works, because it does not use the camera |
| Evidence required | Screenshot of the permission message |
| Knowledge article affected | `checkin-how` |
| Business decision supported | Whether the article should say "if your camera is not available, show your QR at reception" |

### 9 · Expired QR

| | |
|---|---|
| Preconditions | A member QR left open on screen for several minutes, or a screenshot of it taken earlier; an old printed gym code if the gym has one |
| Steps | 1. Reception scans the old member QR. 2. The member scans the old gym code |
| Expected outcome | Observe: whether each is refused, and what each person is told to do next |
| Evidence required | Screenshots of the messages |
| Knowledge article affected | `checkin-how` |
| Business decision supported | Whether an article on "my QR does not work" is needed |

### 10 · Ineligible membership

| | |
|---|---|
| Preconditions | Test accounts with: no pass; a pass that has ended; a pass with no visits left; a payment still pending |
| Steps | For each account, try both ways of checking in |
| Expected outcome | The check-in is not accepted. With a pending payment the QR stays locked until the payment is confirmed. For the others: observe the exact message |
| Evidence required | One screenshot per account |
| Knowledge article affected | `pass-expiry`, `pass-pending`, `checkin-how`, `renew-pass` |
| Business decision supported | RD-06 (what is needed before checking in); RD-04 (the QR unlocks when the payment is confirmed) |

### 11 · Missing visit

| | |
|---|---|
| Preconditions | The member was at the gym and no check-in was recorded (do scenario 7 without completing it, or simply do not check in) |
| Steps | 1. Open Recent activity. 2. Look for a way to add the visit. 3. Ask reception what they would do |
| Expected outcome | Observe: whether the member can log the visit afterwards, for how long, and whether it counts as a gym visit on the pass |
| Evidence required | Screenshots of the screens found; reception's answer in one line |
| Knowledge article affected | None yet (a "my visit is missing" article is blocked) |
| Business decision supported | Operations' rule for a missed check-in |

### 12 · Check-in refusal

| | |
|---|---|
| Preconditions | Any refusal seen in scenarios 2, 9 or 10; and, if the owner can arrange it, a test account that has been suspended |
| Steps | 1. Read the message to the member. 2. Read what reception sees |
| Expected outcome | The member is told plainly that the check-in was not accepted, without another person's details. Reception sees enough to help. Observe both wordings |
| Evidence required | Screenshots of both screens |
| Knowledge article affected | `checkin-how`, `report-problem-gym` |
| Business decision supported | RD-06; what Flexi may say when someone writes "the gym refused me" |

### 13 · Human support escalation

| | |
|---|---|
| Preconditions | Any problem from the scenarios above |
| Steps | 1. From the screen where it went wrong, find Contact support. 2. Start a message (do not send personal details). 3. Ask reception who they contact at FitFlex |
| Expected outcome | Contact support can be reached from the app. Observe what the member is told will happen next, and whether reception has a different route |
| Evidence required | Screenshot of the support screen; reception's answer in one line |
| Knowledge article affected | `contact-support`, `report-problem-gym` |
| Business decision supported | RD-07: the one approved support route and what may be said about what happens next |

## After the visit

| Step | Who |
|---|---|
| Send the completed checklist and the evidence to the knowledge owner | Owner |
| Record RD-06 and RD-07 in the review pack, in Operations' words | Operations |
| Update the drafts to match what was seen; anything only "observed" becomes a decision, not a sentence | Knowledge owner, then reviewer |
| Remove the test accounts, or mark them clearly as test | Owner |

## What this checklist cannot tell you

It covers one gym, one phone and one day. It does not test an iPhone (the iPhone app is not public), browser check-in, or a gym with its own access system. It does not approve any article.
