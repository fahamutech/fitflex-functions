# Flexi · Wave 1 knowledge preparation results (AI-2D3)

Prepared 2026-12-27 by `scripts/assistant/build-ai2d3-knowledge.py` from the owner's drafting directions (brief §5). **Drafting directions are not approvals.** Nothing here is approved or published.

| | Questions |
|---|---:|
| Wave 1 questions | 24 |
| English drafts created (class: Draftable with verified evidence) | 12 |
| Kept blocked, with reviewable wording | 12 |
| Approved | 0 |
| Published | 0 |

A wording alternative below is **not** an article and is not counted as one. The 55-article target was not forced: 43 of 100 questions now have an English draft.

## All 24 questions

| # | Key | Decision | Class | Draft created | What still stands |
|---:|---|---|---|---|---|
| 44 | `owner-join` | KD-03 | Draftable with verified evidence | Yes | Partnerships sign-off, and legal review of the partner terms before approval. |
| 45 | `owner-kyc` | KD-03 | Draftable with verified evidence | Yes | Partnerships sign-off, and legal review of the verification wording. |
| 56 | `become-trainer` | KD-03 | Draftable with verified evidence | Yes | Product / Partnerships sign-off, and legal review of the trainer terms. |
| 59 | `become-vendor` | KD-03 | Draftable with verified evidence | Yes | Commercial sign-off, and legal review of the vendor terms. |
| 2 | `where-fitflex-operates` | KD-14 | Draftable with verified evidence | Yes | Founder / Marketing sign-off of the sentence. |
| 4 | `how-fitflex-differs-from-membership` | KD-14 | Draftable with verified evidence | Yes | Enhanced approval: commercial approver as well as the business owner. |
| 5 | `fitflex-app-download` | KD-14 | Draftable with verified evidence | Yes | Founder / Marketing sign-off. Re-check both stores on the day of approval. |
| 81 | `corporate-what` | KD-14 | Draftable with verified evidence | Yes | Founder / B2B sign-off. |
| 7 | `reset-pin` | KD-15 | Awaiting operational confirmation | No | Whether PIN sign-in (Identity V2) is switched on in production. It is not assumed to be. |
| 8 | `change-phone-number` | KD-15 | Awaiting operational confirmation | No | Whether the verification screen that changes a number is switched on for customers, and what support may do when the old number is lost. |
| 9 | `change-email` | KD-15 | Awaiting operational confirmation | No | As for the phone number. |
| 25 | `partner-vs-listed-gym` | KD-16 | Draftable with verified evidence | Yes | Partnerships sign-off; the gym directory confirmed in the product register. |
| 26 | `gym-not-listed` | KD-16 | Awaiting operational confirmation | No | Operations to approve taking gym suggestions through support, and to say who follows them up. |
| 27 | `gym-badges` | KD-16 | Draftable with verified evidence | Yes | Partnerships sign-off. |
| 50 | `owner-own-passes` | KD-16 | Awaiting commercial approval | No | The commercial terms of a gym's own passes, and the owner-side steps. Kept blocked by the owner's direction. |
| 30 | `checkin-qr-fails` | KD-17 | Awaiting physical UAT | No | A run at a real gym: screen brightness, distance, the member-side camera message, and what reception does when a code will not scan. |
| 31 | `checkin-no-internet` | KD-17 | Awaiting physical UAT | No | Whether any part of check-in works without a connection. No offline capability is assumed. |
| 32 | `checkin-browser` | KD-17 | Awaiting physical UAT | No | Browser check-in is switched on in production but has not been run at a real gym, and whether it is promoted to members is undecided. |
| 33 | `checkin-visit-not-counted` | KD-17 | Awaiting operational confirmation | No | Who corrects a missing visit, what the member shows, and whether there is a time limit. Finance to review, because it changes what a gym is paid. |
| 34 | `checkin-refused` | KD-17 | Partially draftable | No | One approved sentence per refusal reason. Account suspension must not be explained by Flexi. |
| 90 | `app-not-opening` | KD-18 | Partially draftable | No | The first plan lists no approved source. Operations to confirm the steps, including whether "update the app" belongs. |
| 93 | `contact-support` | KD-18 | Draftable with verified evidence | Yes | Operations sign-off. |
| 94 | `support-hours` | KD-18 | Awaiting operational confirmation | No | Support hours and any response time. None is verified, so none is stated. |
| 95 | `report-problem-gym` | KD-18 | Draftable with verified evidence | Yes | Operations sign-off. |

## By class

| Class | Questions |
|---|---:|
| Draftable with verified evidence | 12 |
| Partially draftable | 2 |
| Awaiting operational confirmation | 6 |
| Awaiting commercial approval | 1 |
| Awaiting legal review | 0 |
| Awaiting physical UAT | 3 |
| Insufficient evidence | 0 |

## Kept blocked: reviewable wording (not articles)

### 7 · How do I reset my PIN? (`reset-pin`, KD-15)

**Class:** Awaiting operational confirmation. **Missing:** Whether PIN sign-in (Identity V2) is switched on in production. It is not assumed to be.

- *If accounts use email or Google sign-in only:* "FitFlex accounts sign in with an email address or with Google, not with a PIN. Use the sign-in screen of the app."
- *If PIN sign-in is switched on:* "On the sign-in screen tap Forgot PIN? and follow the steps."

### 8 · How do I change my phone number? (`change-phone-number`, KD-15)

**Class:** Awaiting operational confirmation. **Missing:** Whether the verification screen that changes a number is switched on for customers, and what support may do when the old number is lost.

- *If the verification screen is available:* "Open the verification screen in your profile, tap Use a different number and verify the new number with the code we send you. Your number changes only after you verify it."
- *If it is not:* "You cannot change your phone number in the app yet. Tap Contact support."

### 9 · How do I change my email address? (`change-email`, KD-15)

**Class:** Awaiting operational confirmation. **Missing:** As for the phone number.

- *If the verification screen is available:* "Open the verification screen in your profile, tap Use a different email and verify the new address. Your email changes only after you verify it."
- *If it is not:* "You cannot change your email address in the app yet. Tap Contact support."

### 26 · A gym I use is not on FitFlex. Can it be added? (`gym-not-listed`, KD-16)

**Class:** Awaiting operational confirmation. **Missing:** Operations to approve taking gym suggestions through support, and to say who follows them up.

- *Proposed, subject to Operations approval:* "FitFlex does not list every gym. You can tell us about a gym you would like to see through Contact support in the app: give the gym's name and area. We cannot promise that a gym will join."

### 50 · How do I create my gym's own passes? (`owner-own-passes`, KD-16)

**Class:** Awaiting commercial approval. **Missing:** The commercial terms of a gym's own passes, and the owner-side steps. Kept blocked by the owner's direction.

- *Outline only:* "Create your gym's own passes from your gym's tools. [Steps and terms to be supplied by Partnerships.]"

### 30 · The QR code will not scan. What should I do? (`checkin-qr-fails`, KD-17)

**Class:** Awaiting physical UAT. **Missing:** A run at a real gym: screen brightness, distance, the member-side camera message, and what reception does when a code will not scan.

- *Supported by the app (general guidance):* "Your QR code refreshes every 60 seconds, so open it again if it has been showing for a while. If you are scanning the gym's code, point your camera at the FitFlex QR code at the gym entrance. If it still does not work, ask reception to check you in."
- *Needs the gym run before it can be said:* "Raise your screen brightness and hold the phone steady. If FitFlex cannot use your camera, allow the camera for FitFlex in your phone's settings."

### 31 · Can I check in without internet? (`checkin-no-internet`, KD-17)

**Class:** Awaiting physical UAT. **Missing:** Whether any part of check-in works without a connection. No offline capability is assumed.

- *If check-in always needs a connection:* "Check-in needs an internet connection. If your phone has no connection, ask reception for help."

### 32 · Can I check in without the app? (`checkin-browser`, KD-17)

**Class:** Awaiting physical UAT. **Missing:** Browser check-in is switched on in production but has not been run at a real gym, and whether it is promoted to members is undecided.

- *When confirmed by a gym run:* "Yes. Scan the gym's QR code with your phone's camera to open the gym's page, sign in and check in from the browser."

### 33 · My visit was not recorded. What should I do? (`checkin-visit-not-counted`, KD-17)

**Class:** Awaiting operational confirmation. **Missing:** Who corrects a missing visit, what the member shows, and whether there is a time limit. Finance to review, because it changes what a gym is paid.

- *Proposed, promising nothing:* "If your visit does not show, tell reception before you leave. If it still does not show, tap Contact support and give the gym's name and the date and time of your visit. We cannot promise that a visit will be added."

### 34 · Why was my check-in refused? (`checkin-refused`, KD-17)

**Class:** Partially draftable. **Missing:** One approved sentence per refusal reason. Account suspension must not be explained by Flexi.

- *Proposed (general):* "The app shows why a check-in was refused. It can be about your pass, for example it has ended or is not accepted at that gym, or about the gym's own access rules. If you think it is a mistake, ask reception or tap Contact support."

### 90 · The app will not open. What should I do? (`app-not-opening`, KD-18)

**Class:** Partially draftable. **Missing:** The first plan lists no approved source. Operations to confirm the steps, including whether "update the app" belongs.

- *Proposed (verified part):* "Check your internet connection and try again. If the app says it can't reach FitFlex, connect to the internet and tap Try again. If it still does not open, contact FitFlex through the support page."

### 94 · When is support available? (`support-hours`, KD-18)

**Class:** Awaiting operational confirmation. **Missing:** Support hours and any response time. None is verified, so none is stated.

- *Proposed, with no hours stated:* "You can send a message through Contact support in the app at any time. Support hours and reply times are not published here."
- *If Operations approves hours:* "Support is available [approved hours]. You can send a message at any time."

## Needs a run at a real gym before approval (KD-17)

- Whether a member's QR code scans reliably at reception distance and brightness, and what helps when it does not.
- The message a member sees when FitFlex cannot use the camera, and the steps to allow it on Android and iPhone.
- Whether any part of check-in works without a connection (none is assumed).
- Browser check-in from the gym's QR code, start to finish.
- What reception does when a code will not scan (the owner app offers checking a member in from the Members list).
- What a member and reception see when a visit is not recorded. No manual restoration is promised and no override was built.
