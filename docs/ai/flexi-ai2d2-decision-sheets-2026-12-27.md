# Flexi · AI-2D2 owner decision sheets

Prepared 2026-12-27. **Every decision below is open. This document approves nothing: each recommendation and each line of wording is a proposal for the owner.**

The 69 blocked questions wait for 19 decisions. They are grouped into three waves by what kind of decision they need.

| Wave | Decisions | Blocked questions | Why this order |
|---|---|---:|---|
| 1 | KD-14, KD-15, KD-16, KD-18, KD-03, KD-17 | 24 | Public and operational answers that need no money or legal ruling to settle most of them. Largest effect on partner and customer acquisition. |
| 2 | KD-08, KD-09, KD-04, KD-10, KD-11 | 20 | Commercial and finance decisions: passes, payment methods, refunds, partner payouts, fees. |
| 3 | KD-01, KD-02, KD-05, KD-06, KD-07, KD-12, KD-13, KD-19 | 25 | Legal and privacy texts (counsel), and products that are not on offer or not device-checked. |

Each sheet separates **what inspection of the product has already established** from **what only the owner can decide**. Questions that existing documentation already answers are not asked again.

## Privacy and legal dependencies (started alongside Wave 1)

| Dependency | Decision | Wave | Status |
|---|---|---|---|
| Counsel sign-off of partner terms and KYC texts | KD-03 | Wave 1 | Blocks anything beyond "the steps". Legal pack prepared 18 Oct 2026, not yet sent to counsel. |
| Member's permission when a place or a contact is given for someone else | KD-16, drafted `event-transfer` | Wave 1 / batch 1 | Consent wording should be seen by privacy/legal before approval. |
| Camera permission wording at check-in | KD-17 | Wave 1 | Low risk: the app's own permission text is reused. |
| What a support conversation records, and the WhatsApp channel | KD-18 | Wave 1 | Naming WhatsApp as a support channel sends personal data to a third party; privacy text must cover it. |
| Changing a phone number or email (identity verification) | KD-15 | Wave 1 | Account-takeover risk: wording must not suggest support can change contact details on request. |
| Fiscal receipts (Q-37 to Q-49) | KD-09 | Wave 2 | With counsel. |
| Refund policy | KD-04 | Wave 2 | Consumer-law review before any eligibility or timing is stated. |
| Privacy policy, employer visibility (A-02), rights, deletion | KD-01 | Wave 3 | Draft, pending Tanzanian counsel. No compliance claim is made by this work. |
| Terms of service | KD-02 | Wave 3 | Draft, pending counsel. |
| Location and activity data in drafted `record-activity` | batch 1 | batch 1 | Marked for enhanced privacy approval in the revised review pack. |

Legal texts are drafts pending Tanzanian counsel. Nothing in this document is a statement of legal compliance.


# Wave 1


## KD-14 · What is the approved public description of FitFlex: where it operates, how it differs from a single gym membership, what the company offer is, and where to get the app?

| | |
|---|---|
| Decision ID | KD-14 (Wave 1) |
| Business question | What is the approved public description of FitFlex: where it operates, how it differs from a single gym membership, what the company offer is, and where to get the app? |
| Current verified evidence | Canon documents describe positioning for internal use. The Android app is on Google Play (1.0.5, 7 Dec 2026); the iOS build is on TestFlight, not publicly released. |
| Established by inspection (not asked again) | Android app is on Google Play (1.0.5, 7 Dec 2026); the iPhone app is on TestFlight only. The app serves members, gym owners, trainers, vendors and sponsoring organisations. |
| Needs an owner decision | The list of places FitFlex names publicly; the one-sentence difference from a gym membership; the company (B2B) offer sentence; whether to mention iPhone before public release. |
| Relevant application behaviour | Sign-up is open to anyone with the app. Gyms are listed by name and area; there is no city selector. |
| Conflicting information | Canon value-proposition text is internal positioning ("premium lifestyle utility"), not customer wording. |
| Available options | A. Marketing writes four short approved statements.<br>B. Use the website text as it is. |
| Recommended option | A. Four sentences unblock four articles and the two company articles already drafted. |
| Commercial consequences | A public city list is a market commitment and is read by partners and investors. Saying "iPhone" before App Store release sends people to a store page that does not exist. |
| Customer experience consequences | Without these four sentences Flexi cannot answer the first questions a new visitor asks, and answers "I don't have that information". |
| Proposed customer-facing wording | A (recommended), for Marketing to write and the founder to approve. Starting points, none approved: (2) "FitFlex operates in Tanzania. The app shows the gyms available near you." (4) "A gym membership is for one gym. A FitFlex pass lets you visit the partner gyms that accept it, and nothing renews by itself." (5) "FitFlex is on Google Play for Android." (81) "Organisations can give their people wellness benefits through FitFlex, such as gym visits and trainer sessions." |
| Affected FAQ keys (4) | 2 `where-fitflex-operates`, 4 `how-fitflex-differs-from-membership`, 5 `fitflex-app-download`, 81 `corporate-what` |
| Required approval | Founder approves wording; Marketing owns it. No legal or finance review. |
| Business sensitivity | Public · legal/finance: Legal: no. Finance: no |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-15 · Which sign-in and recovery methods do customers have today, and how do they change a phone number or email?

| | |
|---|---|
| Decision ID | KD-15 (Wave 1) |
| Business question | Which sign-in and recovery methods do customers have today, and how do they change a phone number or email? |
| Current verified evidence | The app contains email and Google sign-up, plus a PIN and SMS-code identity that was deployed switched off. Phone and email are read-only in the profile and changed only through verification. |
| Established by inspection (not asked again) | The app has email and Google sign-up. A PIN and SMS-code identity (Identity V2) is deployed with its switches off. Profile phone and email are read-only and change only through a verification step ("Use a different number / email"). |
| Needs an owner decision | Which sign-in and recovery methods are switched on for customers in production, and when Identity V2 goes live. |
| Relevant application behaviour | The app holds both sets of screens; a customer sees one depending on production switches that were not read in this work (no production access is used). |
| Conflicting information | The app holds wording for both the old and the new sign-in; which one a customer sees depends on switches not confirmed here. |
| Available options | A. Product states which methods are on in production; articles follow.<br>B. Write for the new identity only, once it is switched on. |
| Recommended option | A. It also settles the open point on the drafted "create an account" article. |
| Commercial consequences | None directly. A wrong recovery answer creates support load and locked-out customers. |
| Customer experience consequences | Recovery questions are urgent for the person asking; a wrong step loses them. |
| Proposed customer-facing wording | A (recommended): Product states the live methods. Wording then follows the live flow. If Identity V2 is OFF: (7) "FitFlex does not use a PIN for your account today. Sign in with your email or with Google." (8)/(9) "Open your profile, tap Use a different number (or email) and verify the new one." If ON: wording from the PIN reset screens, to be drafted then. |
| Affected FAQ keys (3) | 7 `reset-pin`, 8 `change-phone-number`, 9 `change-email` |
| Required approval | Product owner confirms the production switches in writing. No legal or finance review. |
| Business sensitivity | Public · legal/finance: Legal: no. Finance: no |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-16 · How should Flexi explain the difference between a partner gym and a listed gym, gym badges, and what to do when a gym is not listed?

| | |
|---|---|
| Decision ID | KD-16 (Wave 1) |
| Business question | How should Flexi explain the difference between a partner gym and a listed gym, gym badges, and what to do when a gym is not listed? |
| Current verified evidence | The gym directory and claiming are on main with their switches off; business acceptance testing has not started. "Verified" appears in the app today. |
| Established by inspection (not asked again) | "Verified" is shown in the app today. The gym directory and claiming are built with their switches off; business acceptance has not started. A gym's own passes are live (portal switch on since 23 Nov 2026). |
| Needs an owner decision | When the directory opens; the public meaning of each badge; whether members may suggest a gym and what happens to a suggestion; who creates and who reviews a gym's own pass. |
| Relevant application behaviour | Today every gym a member sees is a FitFlex gym; no listed-only gym is shown. Owners create their own passes in the portal. |
| Conflicting information | Directory wording has not been through business review. |
| Available options | A. Wait for the directory’s business acceptance.<br>B. Explain "Verified" now; the rest after acceptance. |
| Recommended option | B. Also supply the owner-side steps for a gym’s own passes (question 50). |
| Commercial consequences | A "listed" gym that looks like a partner makes members expect their pass to work there. A public "suggest a gym" promise creates a sales follow-up duty. |
| Customer experience consequences | Clear labels prevent a wasted trip to a gym that does not accept the pass. |
| Proposed customer-facing wording | B (recommended). (27) "A Verified label shows that FitFlex has verified the gym." can be written now. (25) only when the directory is on: "A partner gym accepts FitFlex passes and check-in. A listed gym is shown for information only." (26) option 1 "Tell us through Contact support in the app." / option 2 "Not at the moment." (50) needs the owner-side steps from Partnerships. |
| Affected FAQ keys (4) | 25 `partner-vs-listed-gym`, 26 `gym-not-listed`, 27 `gym-badges`, 50 `owner-own-passes` (returned to blocked) |
| Required approval | Partnerships approves; the directory wording waits for its business acceptance. No legal or finance review. |
| Business sensitivity | Public · legal/finance: Legal: no. Finance: no |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-18 · How do customers reach support, and when?

| | |
|---|---|
| Decision ID | KD-18 (Wave 1) |
| Business question | How do customers reach support, and when? |
| Current verified evidence | The app has a Contact support action and a WhatsApp contact on the account-deletion screen. Support is the only product area confirmed for Flexi. |
| Established by inspection (not asked again) | The app has a Contact support action and a WhatsApp contact on the account-deletion screen. Support is the only product area confirmed for Flexi. Flexi's own reply already says it has not opened a case. |
| Needs an owner decision | The official channel list, the hours, whether a response time is promised, and how a member reports a gym. |
| Relevant application behaviour | Contact support opens the support destination; there is no in-app ticket status. |
| Conflicting information | No approved channel list or hours exist in writing. |
| Available options | A. Operations supplies channels and hours.<br>B. "Use Contact support in the app", with no hours. |
| Recommended option | A. Nearly every drafted answer ends by sending people to support; this is the most reused missing fact. |
| Commercial consequences | Stated hours and response times are a service commitment the operation must keep. |
| Customer experience consequences | Nearly every drafted answer ends at support. A vague destination is the weakest point of the whole knowledge base. |
| Proposed customer-facing wording | A (recommended): Operations supplies channels and hours. Until then, B: (93) "Tap Contact support in the app." (94) no hours stated: "Send your message at any time through Contact support in the app." (95) "Tell us through Contact support in the app and include the gym's name and the date of your visit." (90) "Check your internet connection and try again. If the app still does not open, update it from your app store." None of these is approved. |
| Affected FAQ keys (4) | 90 `app-not-opening`, 93 `contact-support`, 94 `support-hours`, 95 `report-problem-gym` (returned to blocked) |
| Required approval | Operations lead approves. If a response time is stated, the founder approves it. |
| Business sensitivity | Public · legal/finance: Legal: no. Finance: no |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-03 · What may Flexi tell a gym, trainer or vendor about joining: the steps, the checks (KYC) and the terms?

| | |
|---|---|
| Decision ID | KD-03 (Wave 1) |
| Business question | What may Flexi tell a gym, trainer or vendor about joining: the steps, the checks (KYC) and the terms? |
| Current verified evidence | Registration and KYC flows are live in the app and portal. Partner terms and KYC texts are drafts pending counsel. |
| Established by inspection (not asked again) | Registration and verification (KYC) for gyms, trainers and vendors are live in the app and portal. The app says "FitFlex approves partners once their verification is complete". Partner terms and KYC texts are drafts not yet sent to counsel. |
| Needs an owner decision | Whether Flexi may describe the joining steps before the terms are signed off, and how much of the document list to state. |
| Relevant application behaviour | A partner registers, completes verification by uploading documents (a clear photo or PDF, up to 10 MB), and is approved by FitFlex staff. Self-service gym-owner and trainer registration are open. |
| Conflicting information | None found. |
| Available options | A. Describe the steps only (what to prepare, where to apply), with no terms.<br>B. Wait for counsel-approved terms before saying anything. |
| Recommended option | A. The steps are how the product works; the terms stay out until counsel signs them off. |
| Commercial consequences | This is the partner-acquisition path: every blocked answer here is a gym, trainer or vendor who asked how to join and was not told. Stating document requirements wrongly delays onboarding. |
| Customer experience consequences | A prospective partner gets a clear first step instead of "I don't have that information". |
| Proposed customer-facing wording | A (recommended): steps only, no terms. (44) "Register as a gym owner in the FitFlex app or partner portal, then complete verification. FitFlex approves partners once their verification is complete." (45) "The verification screen lists the documents your gym needs. Each one is a clear photo or PDF." (56)/(59) the same pattern for trainers and vendors. No fee, commission, payout or approval time is mentioned. |
| Affected FAQ keys (4) | 44 `owner-join`, 45 `owner-kyc`, 56 `become-trainer`, 59 `become-vendor` |
| Required approval | Partnerships approves the steps. Counsel must sign off anything that describes terms, KYC purpose or data use. |
| Business sensitivity | Legal · legal/finance: Legal: yes. Finance: no |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-17 · What should a member be told when check-in does not work: QR problems, no internet, browser check-in, a refusal, or a visit that was not recorded?

| | |
|---|---|
| Decision ID | KD-17 (Wave 1) |
| Business question | What should a member be told when check-in does not work: QR problems, no internet, browser check-in, a refusal, or a visit that was not recorded? |
| Current verified evidence | QR and browser check-in are live; a real gym run has not been done. The app has refusal reasons in code. |
| Established by inspection (not asked again) | A member's QR code refreshes every 60 seconds. An expired code is refused. Scanning needs the camera permission. Browser check-in is switched on in production (since 14 Nov 2026). The app needs a connection to reach FitFlex. No real gym run has been done. |
| Needs an owner decision | The approved wording per refusal reason, and the procedure when a visit is missing: who corrects it, what the member shows, any time limit. |
| Relevant application behaviour | Check-in is confirmed by the server; a suspended account is refused at the gate; a logged visit can have activity added within 48 hours, but a missing check-in cannot be added by a member. |
| Conflicting information | No approved customer wording per refusal reason; no procedure for a missing visit. |
| Available options | A. Run one real gym session, then approve wording per situation.<br>B. Publish a general "ask reception, then contact support" answer. |
| Recommended option | A. Check-in answers are the ones members will ask at the door; they should be checked at a door. |
| Commercial consequences | A wrongly counted or uncounted visit changes what a gym is paid. Any remedy wording touches settlement. |
| Customer experience consequences | These are asked at the gym door, with a queue behind. A wrong answer is visible to the gym's staff. |
| Proposed customer-facing wording | A (recommended): one real gym session, then approve wording. Factual parts that can be drafted now and stay unapproved: (30) "Raise your screen brightness and hold the code steady. Your code refreshes every 60 seconds, so reopen Show my QR if it has been open for a while. If scanning needs your camera, allow the camera for FitFlex in your settings." (31) "No. Check-in needs an internet connection." (pending confirmation of offline behaviour) (32)/(34)/(33) wait for the gym run and the missing-visit procedure. |
| Affected FAQ keys (5) | 30 `checkin-qr-fails`, 31 `checkin-no-internet`, 32 `checkin-browser`, 33 `checkin-visit-not-counted` (returned to blocked), 34 `checkin-refused` |
| Required approval | Operations approves after the gym run. Finance reviews anything about correcting a visit. |
| Business sensitivity | Public · legal/finance: Legal: no. Finance: no |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

# Wave 2


## KD-08 · Are the pass tiers, prices and visit numbers final, and how should the FitFlex pass be described next to a gym’s own pass?

| | |
|---|---|
| Decision ID | KD-08 (Wave 2) |
| Business question | Are the pass tiers, prices and visit numbers final, and how should the FitFlex pass be described next to a gym’s own pass? |
| Current verified evidence | The app shows pass names, a visit count and gym access levels, and separates a gym’s own passes from the FitFlex pass. Prices and visit numbers are stored settings, not fixed text. |
| Established by inspection (not asked again) | Pass tiers, visit counts and prices are stored settings shown in the app. A gym's own pass is shown separately from the FitFlex pass. |
| Needs an owner decision | Whether tiers, prices and visit numbers are final; whether Flexi describes tiers without numbers. |
| Relevant application behaviour | The app shows the current price and gyms for each pass before payment. |
| Conflicting information | The glossary marks several pass figures as assumptions; the pitch brief still says pricing is "to confirm". |
| Available options | A. Confirm tiers and describe them without numbers; live prices come later from the service (AI-3).<br>B. Confirm tiers and numbers and write them into articles.<br>C. Keep everything about tiers blocked. |
| Recommended option | A. A price in an article goes stale; the knowledge rules already forbid storing live prices. |
| Commercial consequences | A number written into an article goes stale at the next price change and becomes a claim a customer can hold FitFlex to. |
| Customer experience consequences | Members want a price. Sending them to the pass screen is correct but less satisfying than a number. |
| Proposed customer-facing wording | A (recommended): "FitFlex has several passes. The app shows the price, the number of visits and the gyms for each one before you pay." |
| Affected FAQ keys (5) | 14 `pass-tiers`, 15 `pass-prices`, 16 `pass-visits`, 21 `pass-vs-gym-own-pass`, 87 `public-pricing-overview` |
| Required approval | Founder and Commercial. Finance confirms the figures are final before any number is ever written. |
| Business sensitivity | Commercial · legal/finance: Legal: no. Finance: yes |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-09 · Which payment methods are really available to customers, what may Flexi say about payment security, and what document counts as a receipt?

| | |
|---|---|
| Decision ID | KD-09 (Wave 2) |
| Business question | Which payment methods are really available to customers, what may Flexi say about payment security, and what document counts as a receipt? |
| Current verified evidence | One payment provider is integrated; the first test-environment payments completed in November and December 2026. Shop orders have a receipt to copy or download. |
| Established by inspection (not asked again) | One payment provider (AzamPay) is integrated and is in its test environment. Flexi's own check reports "not a live payment service". Shop orders have a receipt to copy or download. |
| Needs an owner decision | When live collection starts; which methods Flexi may name; what counts as a receipt. |
| Relevant application behaviour | Payments in the released app run against the provider's sandbox. No instrument is named to customers by Flexi. |
| Conflicting information | Collection is not live: Flexi’s own check reads "not a live payment service" today. Fiscal-receipt questions Q-37 to Q-49 are with counsel. |
| Available options | A. Say nothing until live collection is switched on, then list the enabled methods.<br>B. Describe the methods now as "coming". |
| Recommended option | A. Describing a method that cannot take money is a false promise. |
| Commercial consequences | Naming a payment method that cannot take money is a false promise and a reputational risk with the provider. |
| Customer experience consequences | Members cannot be told how to pay until this is live. |
| Proposed customer-facing wording | A (recommended): say nothing until live collection is on. Then: "You can pay with the methods shown on the payment screen." |
| Affected FAQ keys (3) | 35 `payment-methods`, 39 `payment-receipt` (returned to blocked), 43 `payment-security` |
| Required approval | Founder and Finance; counsel for receipts (fiscal questions Q-37 to Q-49 are with counsel). |
| Business sensitivity | Commercial · legal/finance: Legal: yes (receipts). Finance: yes |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-04 · What is the refund and cancellation policy for passes and payments: who is eligible, how to ask, how long it takes, and what happens when someone is charged twice?

| | |
|---|---|
| Decision ID | KD-04 (Wave 2) |
| Business question | What is the refund and cancellation policy for passes and payments: who is eligible, how to ask, how long it takes, and what happens when someone is charged twice? |
| Current verified evidence | The app lets a member ask for a pass refund for a payment taken twice or a pass that never activated, and shows the request status. Refunds are paid by hand today. |
| Established by inspection (not asked again) | A member can ask for a pass refund for a double payment or a pass that never activated, and sees the request status. Refunds are paid by hand. No time is stated anywhere. |
| Needs an owner decision | The written policy: eligibility, how to ask, a target time, the double-charge procedure. |
| Relevant application behaviour | The app says an approved refund goes to the account the member paid from. |
| Conflicting information | The app wording says an approved refund goes "to the account you paid from"; no time is stated anywhere, and there is no approved written policy. |
| Available options | A. Approve a written policy (eligibility, how to ask, target time), then write articles.<br>B. Describe only how to ask, with no eligibility or timing.<br>C. Keep refusing and hand over to support. |
| Recommended option | A, with B as a stop-gap once Finance agrees the wording. Timing must come from Finance, not from the code. |
| Commercial consequences | A refund promise is a liability. A stated time that Finance cannot keep by hand becomes a complaint. |
| Customer experience consequences | A member who was charged twice needs one clear instruction: do not pay again, and how to ask. |
| Proposed customer-facing wording | B as a stop-gap (recommended until A exists): "If you were charged twice, or paid and your pass did not start, open the payment in the app and ask for a refund. Do not pay again." No time and no eligibility list. |
| Affected FAQ keys (5) | 19 `cancel-pass`, 38 `payment-charged-twice`, 40 `refund-eligibility`, 41 `refund-time`, 42 `refund-how` |
| Required approval | Founder and Finance; legal review of the policy. |
| Business sensitivity | Commercial · legal/finance: Legal: yes. Finance: yes |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-10 · When and how are gyms, trainers and vendors paid, and how should a statement be read?

| | |
|---|---|
| Decision ID | KD-10 (Wave 2) |
| Business question | When and how are gyms, trainers and vendors paid, and how should a statement be read? |
| Current verified evidence | Weekly statements exist for trainers and vendors and monthly statements for gyms. The app wording says "FitFlex pays you each week". |
| Established by inspection (not asked again) | Weekly statements exist for trainers and vendors, monthly for gyms. Payouts are made by hand. The gym settlement job is in shadow mode. |
| Needs an owner decision | The payout cycle Finance can keep; how a statement is explained. |
| Relevant application behaviour | The app wording says "FitFlex pays you each week", which is ahead of the manual operation. |
| Conflicting information | Payouts are made by hand; the gym settlement job is still in shadow mode. The app wording is ahead of the operation. |
| Available options | A. Confirm the cycle Finance can actually keep, then write it.<br>B. Explain how to read a statement, with no payment date.<br>C. Keep blocked until automatic payouts exist. |
| Recommended option | B now, A when Finance commits to a cycle. Also consider softening the in-app wording until then. |
| Commercial consequences | A payout date said by an assistant will be quoted back by partners. Partner trust depends on it being kept. |
| Customer experience consequences | Partners ask this first. "Read your statement" is a weak answer but a true one. |
| Proposed customer-facing wording | B (recommended): "Your statement shows what you earned in the period and how it was calculated. Open it from your dashboard." No payment date. |
| Affected FAQ keys (5) | 48 `owner-statement`, 49 `owner-payout-timing`, 57 `trainer-payout-timing`, 62 `vendor-statement` (returned to blocked), 63 `vendor-payout-timing` |
| Required approval | Founder, Finance and Partnerships. Consider softening the in-app "each week" wording. |
| Business sensitivity | Partner-facing · legal/finance: Legal: advisable. Finance: yes |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-11 · May Flexi say anything about partner fees and commission, in general or for one partner?

| | |
|---|---|
| Decision ID | KD-11 (Wave 2) |
| Business question | May Flexi say anything about partner fees and commission, in general or for one partner? |
| Current verified evidence | Commission rates are stored per agreement. The knowledge rules never serve partner-confidential content. |
| Established by inspection (not asked again) | Commission rates are stored per agreement. The knowledge rules never serve partner-confidential content. |
| Needs an owner decision | Whether any general sentence about fees may be said. |
| Relevant application behaviour | Not shown to anyone but the partner concerned. |
| Conflicting information | None found. |
| Available options | A. Never: refer the partner to their agreement or account manager.<br>B. One approved general sentence, never a figure. |
| Recommended option | A for anything specific; B only if Commercial writes the sentence. |
| Commercial consequences | Any figure leaks a negotiated position. |
| Customer experience consequences | A partner is referred to their agreement; no confirmation that a rate exists for anyone else. |
| Proposed customer-facing wording | A (recommended): "Your agreement sets out your terms. Please speak to your FitFlex contact." |
| Affected FAQ keys (2) | 88 `partner-fees-general`, 89 `partner-commission-terms` |
| Required approval | Founder and Finance; legal review. |
| Business sensitivity | Confidential · legal/finance: Legal: yes. Finance: yes |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

# Wave 3


## KD-01 · What may Flexi say about privacy: what data FitFlex collects, who it is shared with, what an employer or sponsor sees, a person’s rights, location and activity sharing, and deleting an account?

| | |
|---|---|
| Decision ID | KD-01 (Wave 3) |
| Business question | What may Flexi say about privacy: what data FitFlex collects, who it is shared with, what an employer or sponsor sees, a person’s rights, location and activity sharing, and deleting an account? |
| Current verified evidence | Privacy texts exist as drafts in the legal pack (not sent to counsel). The app shows "What your sponsor can see" and sharing settings. Activity sharing is on by default (owner decision 19 Oct 2026). |
| Established by inspection (not asked again) | Privacy texts are drafts not yet sent to counsel. The app has "What your sponsor can see" and sharing settings. Sharing is on by default (owner decision, 19 Oct 2026). |
| Needs an owner decision | Everything Flexi says about data: collection, sharing, employer visibility (ruling A-02), rights, deletion. |
| Relevant application behaviour | The sponsor-visibility page lists what an organisation sees and does not see. |
| Conflicting information | The A-02 ruling (an organisation sees individuals) is recorded as pending; sharing-on-by-default reverses the earlier private-by-default design, and the draft legal text may predate it. |
| Available options | A. Wait for counsel, then write articles from the signed-off policy.<br>B. Publish a short "see the privacy policy in the app" pointer now, and nothing else.<br>C. Publish drafts now. |
| Recommended option | B now, A when counsel signs off. A pointer makes no statement of law; C would have Flexi state legal positions nobody has approved. |
| Commercial consequences | A privacy statement by an assistant is a representation to a data subject. |
| Customer experience consequences | People asking about privacy need a precise pointer, not a summary. |
| Proposed customer-facing wording | B (recommended): "You can read how FitFlex uses your information in the privacy policy in the app." |
| Affected FAQ keys (7) | 11 `delete-account`, 76 `activity-sharing`, 84 `corporate-what-employer-sees`, 92 `location-permission`, 96 `privacy-data-collected`, 97 `privacy-sharing`, 98 `privacy-my-rights` |
| Required approval | Counsel and the founder. Enhanced approval for every privacy article. |
| Business sensitivity | Legal · legal/finance: Legal: yes. Finance: no |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-02 · What may Flexi say about the terms of service: where they are and how changes are announced?

| | |
|---|---|
| Decision ID | KD-02 (Wave 3) |
| Business question | What may Flexi say about the terms of service: where they are and how changes are announced? |
| Current verified evidence | Terms are shown in the app at sign-up. The texts are drafts pending Tanzanian counsel. |
| Established by inspection (not asked again) | Terms are shown at sign-up; the texts are drafts pending counsel. |
| Needs an owner decision | How changes to the terms are announced (a commitment). |
| Relevant application behaviour | Terms are accepted in the app. |
| Conflicting information | None found. |
| Available options | A. Pointer only ("the terms are in the app under …").<br>B. Wait for counsel for anything more. |
| Recommended option | A for "where"; B for "how changes are announced", which is a commitment. |
| Commercial consequences | A stated notice method binds the company. |
| Customer experience consequences | A pointer is enough for almost everyone. |
| Proposed customer-facing wording | A (recommended): "The terms are in the app." |
| Affected FAQ keys (2) | 99 `terms-where`, 100 `terms-changes` |
| Required approval | Counsel. |
| Business sensitivity | Legal · legal/finance: Legal: yes. Finance: no |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-05 · What are the rules when a trainer session is cancelled or someone does not show up?

| | |
|---|---|
| Decision ID | KD-05 (Wave 3) |
| Business question | What are the rules when a trainer session is cancelled or someone does not show up? |
| Current verified evidence | The app refunds a member in full when a session is cancelled, and pays a session "as booked" when the trainer marks a client as a no-show. |
| Established by inspection (not asked again) | A cancelled session refunds the member in full; a no-show marked by the trainer is paid as booked. |
| Needs an owner decision | The cancellation window (a 24-hour rule is recorded as "to confirm"). |
| Relevant application behaviour | As in the first column; no window is stated in the app. |
| Conflicting information | A 24-hour rule is recorded as "to confirm"; nothing in the app wording states it. |
| Available options | A. Confirm the rule as the app behaves today.<br>B. Decide a cancellation window and change the product first. |
| Recommended option | A, confirmed in writing by Product and Partnerships, before any article. |
| Commercial consequences | A window changes trainer income and member refunds. |
| Customer experience consequences | Members and trainers both need the same rule. |
| Proposed customer-facing wording | A (recommended), once confirmed in writing: wording follows the confirmed rule. |
| Affected FAQ keys (2) | 54 `cancel-session`, 55 `trainer-no-show` |
| Required approval | Product and Partnerships; Finance. |
| Business sensitivity | Commercial · legal/finance: Legal: advisable. Finance: yes |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-06 · Is the marketplace open to customers, and what are its delivery, returns and cancellation policies?

| | |
|---|---|
| Decision ID | KD-06 (Wave 3) |
| Business question | Is the marketplace open to customers, and what are its delivery, returns and cancellation policies? |
| Current verified evidence | Ordering, pickup at a gym, home delivery and order tracking exist in the app. Readiness was recorded as conditional (manual payments). |
| Established by inspection (not asked again) | Ordering, pickup, home delivery and tracking exist. Readiness is recorded as conditional (manual payments). |
| Needs an owner decision | Whether the shop is open to customers; delivery, returns and cancellation policies. |
| Relevant application behaviour | Orders reach a vendor once payment is confirmed. |
| Conflicting information | No delivery promise or returns policy exists in writing; returns need counsel. |
| Available options | A. Confirm the marketplace as open and approve the three policies.<br>B. Confirm it as open for "how it works" only; policies later.<br>C. Not open: Flexi says nothing. |
| Recommended option | B. Tracking and ordering can be explained now; delivery time, returns and cancellation wait for approved policies. |
| Commercial consequences | Returns are a legal and cash matter. |
| Customer experience consequences | Order tracking is already drafted; policy questions go to support. |
| Proposed customer-facing wording | B (recommended): how-it-works only; policy questions get the support reply. |
| Affected FAQ keys (4) | 64 `shop-how`, 66 `shop-delivery`, 67 `shop-return`, 68 `shop-cancel-order` |
| Required approval | Commercial; counsel for returns. |
| Business sensitivity | Commercial · legal/finance: Legal: yes (returns). Finance: yes |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-07 · Are events open for public registration, and what is the event refund policy?

| | |
|---|---|
| Decision ID | KD-07 (Wave 3) |
| Business question | Are events open for public registration, and what is the event refund policy? |
| Current verified evidence | Events and registration are switched on; event payments run in the provider’s test environment. |
| Established by inspection (not asked again) | Events and registration are switched on; event payments run in the provider's test environment. |
| Needs an owner decision | Whether events are open to the public; who owns the refund promise. |
| Relevant application behaviour | Each event is run by an organizer. |
| Conflicting information | An event is run by an organizer, so the refund policy may differ by event. |
| Available options | A. Confirm events as open; refunds are "ask the organizer / as shown on the event".<br>B. Approve one FitFlex-wide event refund policy. |
| Recommended option | A, unless FitFlex wants to own the refund promise. |
| Commercial consequences | Owning event refunds puts the cost on FitFlex. |
| Customer experience consequences | Runners ask about refunds before they register. |
| Proposed customer-facing wording | A (recommended): "Refund terms are set by the event organizer and shown on the event." |
| Affected FAQ keys (2) | 77 `event-register`, 78 `event-refund` |
| Required approval | Events lead; Finance. |
| Business sensitivity | Commercial · legal/finance: Legal: advisable. Finance: yes |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-12 · When does Rewards launch, and what may Flexi say before then?

| | |
|---|---|
| Decision ID | KD-12 (Wave 3) |
| Business question | When does Rewards launch, and what may Flexi say before then? |
| Current verified evidence | Rewards is built and switched off everywhere. Flexi classifies it as disabled; the read-only availability check approved on 24 Dec 2026 lets Flexi see the master switch and changes nothing else. |
| Established by inspection (not asked again) | Rewards is built and switched off everywhere. Flexi classifies it as disabled. |
| Needs an owner decision | Launch date; what may be said before. |
| Relevant application behaviour | Nothing is shown to customers. |
| Conflicting information | None found. |
| Available options | A. Say nothing until launch (today’s behaviour).<br>B. A single "not available yet" sentence. |
| Recommended option | A. Flexi already answers "Rewards are not available right now". |
| Commercial consequences | Pre-announcing creates expectation. |
| Customer experience consequences | Flexi already answers that it is not available. |
| Proposed customer-facing wording | A (recommended): no change. |
| Affected FAQ keys (4) | 69 `rewards-what`, 70 `rewards-stamps`, 71 `rewards-redeem`, 72 `rewards-missing-stamp` |
| Required approval | Product; Finance; counsel for the terms. |
| Business sensitivity | Commercial · legal/finance: Legal: advisable (terms). Finance: yes |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-13 · Is insurance planned, and may Flexi mention it?

| | |
|---|---|
| Decision ID | KD-13 (Wave 3) |
| Business question | Is insurance planned, and may Flexi mention it? |
| Current verified evidence | Owner decision 2.5: insurance and wellness partnerships are being explored; planned and commercially unconfirmed. |
| Established by inspection (not asked again) | Insurance is being explored; nothing is built for customers. |
| Needs an owner decision | Whether it may be mentioned at all. |
| Relevant application behaviour | None. |
| Conflicting information | None found. |
| Available options | A. Flexi says nothing about insurance (today’s behaviour).<br>B. An approved "being explored" sentence. |
| Recommended option | A. Anything else risks describing a regulated product that does not exist. |
| Commercial consequences | Describing a regulated product that does not exist. |
| Customer experience consequences | None today. |
| Proposed customer-facing wording | A (recommended): Flexi says nothing. |
| Affected FAQ keys (2) | 85 `insurance-status`, 86 `insurance-with-pass` |
| Required approval | Founder; counsel. |
| Business sensitivity | Commercial · legal/finance: Legal: yes. Finance: yes |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |

## KD-19 · What should Flexi say when steps are not counted or notifications do not arrive?

| | |
|---|---|
| Decision ID | KD-19 (Wave 3) |
| Business question | What should Flexi say when steps are not counted or notifications do not arrive? |
| Current verified evidence | Step counting and push are built; iOS push is not confirmed and neither has had a real-device check. |
| Established by inspection (not asked again) | Step counting reads the phone's own counter once switched on. Push is on in production for Android; iPhone push is not confirmed. Neither has had a real-device check. |
| Needs an owner decision | Nothing commercial: this needs device checks, then wording. |
| Relevant application behaviour | As in the first column. |
| Conflicting information | None found. |
| Available options | A. Real-device checks on Android and iPhone, then write.<br>B. Generic "check permissions" answers. |
| Recommended option | A. |
| Commercial consequences | None. |
| Customer experience consequences | Generic "check permissions" answers help some people and frustrate others. |
| Proposed customer-facing wording | A (recommended): device checks first. |
| Affected FAQ keys (2) | 74 `steps-not-counting`, 91 `notifications-missing` |
| Required approval | Product and Operations. |
| Business sensitivity | Public · legal/finance: Legal: no. Finance: no |
| Decision status | **Open** |
| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |
