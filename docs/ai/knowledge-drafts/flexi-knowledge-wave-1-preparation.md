# Flexi · Wave 1 knowledge preparation (24 questions)

Prepared 2026-12-27. **All 24 questions stay blocked.** Wording below is prepared so that a decision can be turned into a draft quickly; it is not a draft article, it is not in the knowledge base, and it is not approved. Where more than one realistic decision exists, wording is given for each and none is treated as policy.

| Evidence | Questions |
|---|---:|
| Evidence sufficient for a proposed draft | 0 |
| Partly evidenced: factual part drafted, the rest waits | 13 |
| Evidence not sufficient: option wording only | 11 |
| Moved from blocked to ready | 0 |

**Coverage.** 31 of 100 questions have a proposed draft. If every Wave 1 decision were made, up to 24 more could be drafted (55 of 100). That is a ceiling, not a target: 11 of the 24 have no sufficient evidence today and depend entirely on a decision or a real gym run. No question was moved to ready because wording exists.

No Kiswahili is written here. Translation waits for approved English and a human translator.


## KD-14 · What is the approved public description of FitFlex: where it operates, how it differs from a single gym membership, what the company offer is, and where to get the app?


### 2 · `where-fitflex-operates` · Where does FitFlex operate?

KB-01 · audience: public · **Status: blocked** · Evidence not sufficient: option wording only

**If the owner names Tanzania only**

> FitFlex operates in Tanzania. The app shows the gyms available near you.

**If the owner approves a city list**

> FitFlex is available in [approved list]. The app shows the gyms available near you.

**Evidence**: Project context: Tanzania. No approved city list exists.

**Still missing**: The approved list of places (KD-14).


### 4 · `how-fitflex-differs-from-membership` · How is FitFlex different from a gym membership?

KB-01 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed**

> A gym membership is for one gym. A FitFlex pass lets you visit the partner gyms that accept it, without joining each one. Nothing renews by itself: you pay again when you are ready.

**Evidence**: passGyms.sheetTitle, pass.state.endingSoon; drafted article what-is-a-pass.

**Still missing**: The founder's approval of this as the public comparison (KD-14). It makes no price comparison.


### 5 · `fitflex-app-download` · Where can I get the FitFlex app?

KB-01 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**If iPhone is not mentioned before release (recommended)**

> FitFlex is on Google Play for Android phones.

**If the owner wants iPhone mentioned**

> FitFlex is on Google Play for Android phones. The iPhone app is not released yet.

**Evidence**: Play release 1.0.5 live 7 Dec 2026; iOS on TestFlight only.

**Still missing**: Whether to mention iPhone; the public store link to use (KD-14).


### 81 · `corporate-what` · What is FitFlex for companies?

KB-14 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed**

> Organisations such as employers, insurers and clubs can give their people wellness benefits through FitFlex, for example gym visits and trainer sessions. People use a benefit automatically when they check in or finish a session.

**Evidence**: benefits.empty.body, benefits.intro; B2B programmes live.

**Still missing**: Approved public B2B wording and who a company should contact (KD-14). No price is stated.


## KD-15 · Which sign-in and recovery methods do customers have today, and how do they change a phone number or email?


### 7 · `reset-pin` · How do I reset my PIN?

KB-02 · audience: public · **Status: blocked** · Evidence not sufficient: option wording only

**If PIN sign-in is switched off in production**

> FitFlex does not use a PIN for your account today. Sign in with your email address or with Google.

**If PIN sign-in is switched on**

> On the sign-in screen tap Forgot PIN? Reset and follow the steps. Your PIN must be 4 digits.

**Evidence**: auth.forgotPin, auth.pinExactlyFour exist in the app; Identity V2 is deployed switched off.

**Still missing**: Which flow is live (KD-15). The two options contradict each other, so nothing can be drafted as one answer.


### 8 · `change-phone-number` · How do I change my phone number?

KB-02 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed**

> Open the verification screen in your profile, tap Use a different number and verify the new number with the code we send you. Your number changes only after you verify it.

**Evidence**: verify.changePhone, verify.intro; profile phone is read-only (member-profile merge).

**Still missing**: Confirmation that this is the only approved route, and what support may do if the old number is lost (KD-15).


### 9 · `change-email` · How do I change my email address?

KB-02 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed**

> Open the verification screen in your profile, tap Use a different email and verify the new address. Your email changes only after you verify it.

**Evidence**: verify.changeEmail, verify.intro.

**Still missing**: As for the phone number (KD-15).


## KD-16 · How should Flexi explain the difference between a partner gym and a listed gym, gym badges, and what to do when a gym is not listed?


### 25 · `partner-vs-listed-gym` · What is the difference between a partner gym and a listed gym?

KB-04 · audience: public · **Status: blocked** · Evidence not sufficient: option wording only

**When the directory is switched on**

> A partner gym accepts FitFlex passes and check-in. A listed gym is shown for information only: you cannot use a FitFlex pass or check in there.

**Evidence**: Register note: "Directory-only gyms are not partners: no pass use, no check-in". Directory is switched off.

**Still missing**: Directory business acceptance (KD-16). Not applicable to customers today.


### 26 · `gym-not-listed` · A gym I use is not on FitFlex. Can it be added?

KB-04 · audience: public · **Status: blocked** · Evidence not sufficient: option wording only

**If suggestions are accepted**

> Tell us through Contact support in the app, with the gym's name and area. We cannot promise that a gym will join.

**If not**

> Not at the moment. The app shows every gym you can visit with FitFlex.

**Evidence**: None.

**Still missing**: Whether FitFlex takes suggestions and who follows them up (KD-16).


### 27 · `gym-badges` · What do the badges on a gym mean?

KB-04 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed (Verified only)**

> A Verified label shows that FitFlex has verified the gym.

**Evidence**: gym.verified, gym.unverified.

**Still missing**: The meaning of any other badge, and what "verified" covers, in Partnerships' words (KD-16).


### 50 · `owner-own-passes` · How do I create my gym's own passes?

KB-07 · audience: gym owner · **Status: blocked** · Evidence not sufficient: option wording only

**Outline only**

> Create your gym's own passes from your gym's tools. [Steps to be supplied by Partnerships.]

**Evidence**: Gym custom passes are live; the owner-side steps were not verified in this work.

**Still missing**: The steps, who may create a pass, and whether FitFlex reviews it (KD-16).


## KD-18 · How do customers reach support, and when?


### 90 · `app-not-opening` · The app will not open. What should I do?

KB-17 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed**

> Check your internet connection and try again. If the app says it can't reach FitFlex, it could not load your account: connect to the internet and tap Try again. If it still does not open, tap Contact support.

**Evidence**: startup.offline.title, startup.offline.body, error.network.

**Still missing**: The first plan lists no approved source for this question. Operations to confirm the steps and whether "update the app" should be added (KD-18).


### 93 · `contact-support` · How do I contact FitFlex support?

KB-18 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Until channels are approved**

> Tap Contact support in the app.

**When Operations supplies them**

> Tap Contact support in the app, or reach us on [approved channels].

**Evidence**: member.contactSupport; support is the only confirmed product area.

**Still missing**: The approved channel list (KD-18).


### 94 · `support-hours` · When is support available?

KB-18 · audience: public · **Status: blocked** · Evidence not sufficient: option wording only

**If hours are approved**

> Support is available [approved hours]. You can send a message at any time.

**If no hours are stated**

> You can send a message through Contact support in the app at any time.

**Evidence**: None: no hours exist in writing.

**Still missing**: Support hours and whether a response time is promised (KD-18).


### 95 · `report-problem-gym` · How do I report a problem with a gym?

KB-18 · audience: member · **Status: blocked** · Evidence not sufficient: option wording only

**Outline**

> Tell us through Contact support in the app. Include the gym's name and the date of your visit.

**Evidence**: member.contactSupport only.

**Still missing**: The approved reporting route and what the member is told happens next (KD-18).


## KD-03 · What may Flexi tell a gym, trainer or vendor about joining: the steps, the checks (KYC) and the terms?


### 44 · `owner-join` · How does my gym join FitFlex?

KB-07 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed (steps only)**

> Register as a gym owner in the FitFlex app, add your gym's details, then complete verification. FitFlex approves partners once their verification is complete.

**Evidence**: ownerReg.title, kyc.title, kyc.pending.hint.

**Still missing**: Counsel-approved partner terms; whether to state any commercial terms (KD-03). None are stated.


### 45 · `owner-kyc` · What documents does my gym need to provide?

KB-07 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed**

> The verification screen in the app lists the documents your gym needs. Add each one as a clear photo or PDF, up to 10 MB, with all corners visible. If FitFlex cannot accept a document, the app asks you to add it again.

**Evidence**: kyc.doc.fileHint, kyc.doc.rejected, kyc.pending.cta.

**Still missing**: Whether Flexi may list the documents by name, and the KYC purpose text (counsel) (KD-03).


### 56 · `become-trainer` · How do I become a trainer on FitFlex?

KB-08 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed (steps only)**

> Register as a personal trainer in the FitFlex app, complete your profile and verification, including your personal trainer certificate. FitFlex approves trainers once their verification is complete.

**Evidence**: trainerReg.title, kyc.doc.intro.certification, kyc.pending.hint.

**Still missing**: Trainer terms (counsel) (KD-03).


### 59 · `become-vendor` · How do I sell on FitFlex?

KB-09 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed (steps only)**

> Register as a fitness vendor in the FitFlex app and complete verification. FitFlex approves vendors once their verification is complete. You can then add your products.

**Evidence**: role.vendorBody, kyc.pending.hint, vendor.addProduct.

**Still missing**: Vendor terms and commission wording (counsel, Commercial) (KD-03).


## KD-17 · What should a member be told when check-in does not work: QR problems, no internet, browser check-in, a refusal, or a visit that was not recorded?


### 30 · `checkin-qr-fails` · The QR code will not scan. What should I do?

KB-05 · audience: public · **Status: blocked** · Partly evidenced: factual part drafted, the rest waits

**Proposed (factual part)**

> Hold the code steady and raise your screen brightness. Your QR code refreshes every 60 seconds, so reopen Show my QR if it has been open for a while. If you are scanning the gym's code, allow the camera for FitFlex in your settings. If it still does not work, ask reception to check you in.

**Evidence**: home.qr.refreshes, error.reason.qrExpired, memberScan.camera.denied, ownerScan.camera.error ("check members in from the Members list").

**Still missing**: A real gym run to confirm the steps in practice (KD-17).


### 31 · `checkin-no-internet` · Can I check in without internet?

KB-05 · audience: public · **Status: blocked** · Evidence not sufficient: option wording only

**If check-in always needs a connection**

> No. Check-in needs an internet connection on your phone or at reception.

**If reception can check a member in while the member is offline**

> Your phone does not need internet if reception scans your code, but [to be confirmed].

**Evidence**: error.network; the QR code refreshes from the server. Offline behaviour was not tested on a device.

**Still missing**: Confirmed behaviour (KD-17).


### 32 · `checkin-browser` · Can I check in without the app?

KB-05 · audience: public · **Status: blocked** · Evidence not sufficient: option wording only

**When confirmed by a gym run**

> Yes. Scan the gym's QR code with your phone's camera to open the gym's page, sign in and check in from the browser.

**Evidence**: Browser check-in is switched on in production; a real gym QR run has not been done.

**Still missing**: The gym run, and whether this is promoted to members (KD-17).


### 33 · `checkin-visit-not-counted` · My visit was not recorded. What should I do?

KB-05 · audience: member · **Status: blocked** · Evidence not sufficient: option wording only

**If the gym corrects it**

> Ask reception to check you in before you leave. A visit cannot be added later from the app.

**If FitFlex support corrects it**

> Tap Contact support in the app and give the gym's name and the date and time of your visit.

**Evidence**: A member cannot add a missing check-in; the 48-hour window is for logging activity on a recorded visit.

**Still missing**: Who corrects a missing visit, what the member shows, any time limit (KD-17). Finance to review: it changes what a gym is paid.


### 34 · `checkin-refused` · Why was my check-in refused?

KB-05 · audience: member · **Status: blocked** · Evidence not sufficient: option wording only

**Outline**

> The app shows the reason. [One approved sentence per reason to be supplied.] If you think it is a mistake, ask reception or tap Contact support.

**Evidence**: Refusal reasons exist in code; a suspended account is refused at the gate.

**Still missing**: Approved customer wording per reason (KD-17). Some reasons (suspension) are sensitive and must not be explained by Flexi.
