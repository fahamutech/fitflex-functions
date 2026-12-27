# Flexi · proposed knowledge articles, batch 1 (review pack)

Prepared 2026-12-27. **PROPOSED DRAFTS: not approved, not published, not translated.**

The 36 questions marked ready to draft were checked again against the wording the released app shows (fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English)). **31 are drafted below; 5 are returned to blocked** because the evidence did not support an answer (listed at the end, with what is missing).

How to read this: each answer was written only from what the app itself says. That proves what the app does. It does not prove that a commercial promise is approved, so every article lists its open points and who should decide. No price, visit number, time limit, payout timing or refund term appears in any answer. No Kiswahili has been written: translation waits for approved English and a human translator.

The same content is in `flexi-knowledge-drafts-batch-1.json` for a later authorised import.

| # | Key | Question | Audience | Sensitivity | Review | Open points |
|---:|---|---|---|---|---|---:|
| 1 | `what-is-fitflex` | What is FitFlex? | Everyone | public | Standard | 1 |
| 3 | `who-fitflex-is-for` | Who is FitFlex for? | Everyone | public | Standard | 1 |
| 6 | `create-account` | How do I create an account? | Everyone | public | Standard | 2 |
| 10 | `verification-code-not-received` | I did not receive my verification code. What should I do? | Everyone | public | Standard | 1 |
| 12 | `change-language` | How do I change the app language? | Everyone | public | Standard | 1 |
| 13 | `what-is-a-pass` | What is a FitFlex pass? | Everyone | commercial | Enhanced | 1 |
| 17 | `upgrade-pass` | How do I upgrade my pass? | member | commercial | Enhanced | 1 |
| 18 | `renew-pass` | How do I renew my pass? | member | commercial | Enhanced | 1 |
| 20 | `pass-expiry` | What happens when my pass ends? | member | commercial | Enhanced | 1 |
| 22 | `pass-pending` | Why does my pass show as pending? | member | commercial | Enhanced | 1 |
| 23 | `find-gym` | How do I find a gym near me? | Everyone | public | Standard | 2 |
| 24 | `gyms-for-my-tier` | Which gyms can I use with my pass? | member | public | Standard | 0 |
| 28 | `gym-reviews` | How do gym reviews work? | Everyone | public | Standard | 0 |
| 29 | `checkin-how` | How do I check in at a gym? | Everyone | public | Standard | 1 |
| 36 | `payment-failed` | My payment failed. What should I do? | member | commercial | Enhanced | 2 |
| 37 | `payment-pending` | My payment says pending. What does that mean? | member | commercial | Enhanced | 2 |
| 46 | `owner-add-staff` | How do I add staff to my gym? | gym_operator | public | Standard | 1 |
| 47 | `owner-checkins` | How do I see who checked in? | gym_operator | public | Standard | 1 |
| 51 | `owner-photos` | How do I change my gym's photos? | gym_operator | public | Standard | 1 |
| 52 | `find-trainer` | How do I find a trainer? | Everyone | public | Standard | 0 |
| 53 | `book-trainer` | How do I book a session with a trainer? | member | public | Standard | 1 |
| 58 | `trainer-plans` | How do training plans from a trainer work? | member | public | Standard | 0 |
| 60 | `vendor-add-product` | How do I add a product? | vendor | public | Standard | 1 |
| 61 | `vendor-orders` | How do I manage my orders? | vendor | public | Standard | 1 |
| 65 | `shop-order-track` | How do I track my order? | member | public | Standard | 1 |
| 73 | `record-activity` | How do I record an activity? | member | public | Standard | 0 |
| 75 | `join-challenge` | How do I join a challenge? | member | public | Standard | 0 |
| 79 | `event-transfer` | Can I give my place to someone else? | member | public | Standard | 1 |
| 80 | `event-results` | Where do I see my event results? | member | public | Standard | 0 |
| 82 | `corporate-join-company` | My employer uses FitFlex. How do I join? | Everyone | public | Standard | 1 |
| 83 | `corporate-benefit-use` | How do I use a benefit my company pays for? | member | public | Standard | 1 |

---

## 1. What FitFlex is

| | |
|---|---|
| Stable key | `what-is-fitflex` |
| Category | KB-01 Company information |
| Primary question | What is FitFlex? |
| Product | `company_info` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Founder / Marketing |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: role.memberBody, role.ownerBody, role.trainerBody, role.vendorBody · canon/00-master-brain/vision-mission.md (internal) |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> FitFlex is an app for fitness in Tanzania. Members use it to find gyms, check in with a QR code, book personal trainers, buy fitness products and record their activity. Gym owners, personal trainers and fitness vendors use it to offer their services and manage their work.

**Other ways of asking:** What does FitFlex do?; Tell me about FitFlex; What is the FitFlex app?

**Keywords:** fitflex, about, app, what is

**Open points for the reviewer**

- Marketing to confirm this is the approved public description; the public website text was not compared in this round.

---

## 3. Who FitFlex is for

| | |
|---|---|
| Stable key | `who-fitflex-is-for` |
| Category | KB-01 Company information |
| Primary question | Who is FitFlex for? |
| Product | `company_info` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Founder / Marketing |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: role.member, role.owner, role.trainer, role.vendor, benefits.empty.body |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> FitFlex is for four kinds of people. Gym members find gyms, book trainers and shop for gear. Gym owners manage their gym and connect with members. Personal trainers offer their services and manage their clients. Fitness vendors sell health gear and supplements. An employer or another organisation can also give its people benefits through FitFlex.

**Other ways of asking:** Who can use FitFlex?; Is FitFlex for gym owners?; Can trainers use FitFlex?

**Keywords:** who, members, gym owners, trainers, vendors

**Open points for the reviewer**

- Marketing to confirm the wording about organisations.

---

## 6. Create a FitFlex account

| | |
|---|---|
| Stable key | `create-account` |
| Category | KB-02 Registration and accounts |
| Primary question | How do I create an account? |
| Product | `registration` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Product |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: lang.title, role.welcomeSubtitle, auth.signUp, auth.continueWithGoogle, auth.verifyEmailBody, auth.phoneSignUpUnavailable, onboarding.title |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open the FitFlex app and sign up with your email address or with Google.
> 1. Choose your language.
> 2. Tell us who you are: gym member, gym owner, personal trainer or fitness vendor.
> 3. Tap Sign up, then enter your email address or tap Continue with Google.
> 4. If you signed up with email, open the verification link we send you, then come back to the app and continue.
> 5. Complete your profile.
> Signing up with only a mobile number is not available yet.

**Other ways of asking:** How do I sign up?; How do I register?; How do I join FitFlex?; Can I sign up with my phone number?

**Keywords:** sign up, register, create account, join

**Open points for the reviewer**

- Product to confirm the sign-up methods offered to customers today: the app also contains a PIN and SMS-code sign-up that may not be switched on.
- Gym owners, trainers and vendors may need approval before they can use their account; not covered here.

---

## 10. No verification code or link

| | |
|---|---|
| Stable key | `verification-code-not-received` |
| Category | KB-02 Registration and accounts |
| Primary question | I did not receive my verification code. What should I do? |
| Product | `registration` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Product |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: auth.verifyEmailSent, auth.verifyEmailResend, verify.resend, verify.errExpired, verify.errTooMany, verify.errWait, member.contactSupport |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Check that the email address or mobile number is correct, then ask for a new one.
> 1. For email, look in your inbox and your spam folder.
> 2. Tap Resend the link, or Send a new code. You may have to wait a short moment before you can ask again.
> 3. Enter the newest code. An older code may have expired.
> 4. If the app says too many codes were requested, try again later.
> If it still does not arrive, tap Contact support in the app.

**Other ways of asking:** I did not get the code; The verification email did not arrive; My code has expired; Resend my code

**Keywords:** verification, code, otp, link, not received, resend

**Open points for the reviewer**

- Waiting times and limits are deliberately not stated. Operations to confirm the approved support destination.

---

## 12. Change the app language

| | |
|---|---|
| Stable key | `change-language` |
| Category | KB-02 Registration and accounts |
| Primary question | How do I change the app language? |
| Product | `registration` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Product |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: lang.switchToSwahili, lang.switchToEnglish, lang.title |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Tap the language button in the app. It reads Switch to Swahili or Switch to English, and the app changes straight away. You also choose a language the first time you open the app. Your choice is kept on your device.

**Other ways of asking:** How do I switch to Swahili?; How do I switch to English?; Change language

**Keywords:** language, swahili, kiswahili, english, switch

**Open points for the reviewer**

- Product to confirm where the language button appears on each screen so the answer can say exactly where to tap.

---

## 13. What a FitFlex pass is

| | |
|---|---|
| Stable key | `what-is-a-pass` |
| Category | KB-03 Memberships and passes |
| Primary question | What is a FitFlex pass? |
| Product | `platform_pass` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | Product confirmed by the business at the level this answer needs |
| Runtime controls | None beyond the product’s own |
| Sensitivity | commercial |
| Proposed business owner | Founder / Commercial |
| Review required | Enhanced: author, a different reviewer, a third person to publish, and a verified source; commercial wording needs Founder / Commercial sign-off |
| Source | Proposed draft AI-2D1 · app wording: pass.state.none, passGyms.note, pass.state.usedOf, pass.state.endsOn, pass.state.endingSoon |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> A FitFlex pass lets you visit gyms in the FitFlex network without joining each gym separately. There are several passes. A higher pass includes the gyms of the passes below it. Your pass shows how many visits you have left and the date it ends. Nothing renews by itself: you pay again when you are ready. The app shows the price and the gyms for each pass before you pay.

**Other ways of asking:** How does the FitFlex pass work?; What do I get with a pass?; What passes are there?

**Keywords:** pass, fitflex pass, visits, plan

**Open points for the reviewer**

- Commercial to confirm the pass names and that the pass is on sale. No price, visit number or gym count is stated, on purpose.

---

## 17. Upgrade your pass

| | |
|---|---|
| Stable key | `upgrade-pass` |
| Category | KB-03 Memberships and passes |
| Primary question | How do I upgrade my pass? |
| Product | `platform_pass` |
| Audience | member |
| Required role | member |
| Required commercial status | Product confirmed by the business at the level this answer needs |
| Runtime controls | None beyond the product’s own |
| Sensitivity | commercial |
| Proposed business owner | Founder / Commercial |
| Review required | Enhanced: author, a different reviewer, a third person to publish, and a verified source; commercial wording needs Founder / Commercial sign-off |
| Source | Proposed draft AI-2D1 · app wording: upgrade.choose, upgrade.explain, upgrade.late, upgrade.submitted |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open your pass in the app, choose a higher plan and pay the difference shown.
> You pay only the difference. Your new plan ends on the same date as your current plan, and the visits you have already used still count. The upgrade starts once your payment is confirmed.
> If your plan ends soon, you can also wait and choose the higher plan when you pay again.

**Other ways of asking:** Can I change to a higher pass?; How do I move to a bigger plan?; Upgrade my plan

**Keywords:** upgrade, higher plan, change pass

**Open points for the reviewer**

- Commercial to confirm the upgrade rule as a customer promise.

---

## 18. Renew your pass

| | |
|---|---|
| Stable key | `renew-pass` |
| Category | KB-03 Memberships and passes |
| Primary question | How do I renew my pass? |
| Product | `platform_pass` |
| Audience | member |
| Required role | member |
| Required commercial status | Product confirmed by the business at the level this answer needs |
| Runtime controls | None beyond the product’s own |
| Sensitivity | commercial |
| Proposed business owner | Founder / Commercial |
| Review required | Enhanced: author, a different reviewer, a third person to publish, and a verified source; commercial wording needs Founder / Commercial sign-off |
| Source | Proposed draft AI-2D1 · app wording: pass.state.endingSoon, pass.state.payAgain, renewal.nextPass |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Choose a pass in the app and pay again. Nothing renews by itself and no payment is taken automatically.
> When your pass is ending or has ended, the app shows this on your pass with a Pay again button. If you pay for the next pass before the current one ends, the app shows the date the next pass starts.

**Other ways of asking:** How do I pay for another month?; Does my pass renew automatically?; My pass is ending

**Keywords:** renew, pay again, next pass, automatic

**Open points for the reviewer**

- Commercial to confirm the renewal rule as a customer promise.

---

## 20. When your pass ends

| | |
|---|---|
| Stable key | `pass-expiry` |
| Category | KB-03 Memberships and passes |
| Primary question | What happens when my pass ends? |
| Product | `platform_pass` |
| Audience | member |
| Required role | member |
| Required commercial status | Product confirmed by the business at the level this answer needs |
| Runtime controls | None beyond the product’s own |
| Sensitivity | commercial |
| Proposed business owner | Founder / Commercial |
| Review required | Enhanced: author, a different reviewer, a third person to publish, and a verified source; commercial wording needs Founder / Commercial sign-off |
| Source | Proposed draft AI-2D1 · app wording: pass.state.ended, pass.state.endingSoon, pass.state.payAgain |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Your pass stops on the end date shown on it. Nothing renews by itself and no payment is taken automatically. To keep visiting gyms with FitFlex, choose a pass and pay again.

**Other ways of asking:** My pass has expired; What happens after my pass finishes?; Does my pass expire?

**Keywords:** expired, ends, end date, finished

**Open points for the reviewer**

- Commercial to decide what to say about visits that were not used by the end date; the draft says nothing about them.

---

## 22. A pass that shows as pending

| | |
|---|---|
| Stable key | `pass-pending` |
| Category | KB-03 Memberships and passes |
| Primary question | Why does my pass show as pending? |
| Product | `platform_pass` |
| Audience | member |
| Required role | member |
| Required commercial status | Product confirmed by the business at the level this answer needs |
| Runtime controls | None beyond the product’s own |
| Sensitivity | commercial |
| Proposed business owner | Founder / Commercial |
| Review required | Enhanced: author, a different reviewer, a third person to publish, and a verified source; commercial wording needs Founder / Commercial sign-off |
| Source | Proposed draft AI-2D1 · app wording: pass.state.pending, pass.state.viewPayment, member.paymentPendingBody, momo.endedBody, member.contactSupport |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> It means we are still confirming your payment. Your check-in QR unlocks as soon as the payment is confirmed.
> While a payment is being checked you cannot buy another pass. You can open View payment on your pass to see it. If money has already left your account, do not pay again: tap Contact support in the app.

**Other ways of asking:** My pass is not active yet; I paid but my pass is pending; Payment pending approval

**Keywords:** pending, not active, waiting, approval

**Open points for the reviewer**

- No waiting time is stated. Finance to confirm how payments are confirmed today and the support destination.

---

## 23. Find a gym

| | |
|---|---|
| Stable key | `find-gym` |
| Category | KB-04 Gym discovery and eligibility |
| Primary question | How do I find a gym near me? |
| Product | `gym_discovery` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Partnerships |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: member.searchGyms, gym.verified, gym.unverified |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open the gyms list in the app and search by the name of the gym or the area you are in. Open a gym to see its details. A Verified label shows that FitFlex has verified the gym.

**Other ways of asking:** Where can I find gyms?; Search for a gym; Gyms in my area

**Keywords:** find gym, search, near me, area, gyms

**Open points for the reviewer**

- The draft does not promise a search by your location: only search by name or area was verified.
- Partnerships to confirm what Verified means in customer words.

---

## 24. Gyms you can use with your pass

| | |
|---|---|
| Stable key | `gyms-for-my-tier` |
| Category | KB-04 Gym discovery and eligibility |
| Primary question | Which gyms can I use with my pass? |
| Product | `gym_discovery` |
| Audience | member |
| Required role | member |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Partnerships |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: passGyms.view, passGyms.sheetTitle, passGyms.note |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open your pass, or a pass you are thinking of buying, and tap View gyms. The list shows the gyms you can visit with that pass. Only active gyms are listed, and a higher pass includes the gyms of the passes below it.

**Other ways of asking:** Where can I go with my pass?; Which gyms are in my plan?; Can I use any gym?

**Keywords:** which gyms, my pass, view gyms, any gym

**Open points for the reviewer**

- None noted.

---

## 28. How gym reviews work

| | |
|---|---|
| Stable key | `gym-reviews` |
| Category | KB-04 Gym discovery and eligibility |
| Primary question | How do gym reviews work? |
| Product | `gym_discovery` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Partnerships |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: reviews.gymHint, reviews.write, reviews.deleteConfirmBody, username.visibility |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Members who have checked in at a gym can rate it and write a short review. Check in at the gym first, then open the gym and tap Write a review. You can delete your review later; your rating is then removed from the average. If you have chosen a username, other people see it instead of your name.

**Other ways of asking:** How do I review a gym?; Can I rate a gym?; Who can write reviews?

**Keywords:** review, rating, rate, stars

**Open points for the reviewer**

- None noted.

---

## 29. Check in at a gym

| | |
|---|---|
| Stable key | `checkin-how` |
| Category | KB-05 Check-in |
| Primary question | How do I check in at a gym? |
| Product | `check_in` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Operations |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: checkin.body, checkin.showQr, checkin.scan, checkin.done, memberScan.camera.denied |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Show your FitFlex QR code at reception, or scan the QR code at the gym entrance.
> 1. Open Gym check-in in the app.
> 2. Tap Show my QR and let reception scan it, or tap Scan gym QR and point your camera at the code at the entrance.
> 3. The app confirms that you are checked in.
> To scan, the app needs permission to use your camera.

**Other ways of asking:** How do I enter a gym?; How do I use my QR code?; Scan to check in

**Keywords:** check in, qr, scan, reception, entrance

**Open points for the reviewer**

- Operations to confirm what a member needs before checking in (a pass, a gym plan or a benefit), so the answer can say it.

---

## 36. A payment that did not go through

| | |
|---|---|
| Stable key | `payment-failed` |
| Category | KB-06 Payments and refunds |
| Primary question | My payment failed. What should I do? |
| Product | `payments` |
| Audience | member |
| Required role | member |
| Required commercial status | Product confirmed by the business at the level this answer needs |
| Runtime controls | None beyond the product’s own |
| Sensitivity | commercial |
| Proposed business owner | Founder / Finance |
| Review required | Enhanced: author, a different reviewer, a third person to publish, and a verified source; commercial wording needs Founder / Finance sign-off |
| Source | Proposed draft AI-2D1 · app wording: momo.failedTitle, momo.failedBody, momo.endedBody, member.contactSupport |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> If the app says the payment did not go through, you can try again.
> If the payment request ended or timed out before you approved it on your phone, send the request again. If money has already left your account, do not pay again: tap Contact support in the app.

**Other ways of asking:** Payment did not go through; My payment was declined; The payment timed out

**Keywords:** payment failed, declined, timed out, did not go through

**Open points for the reviewer**

- The app also says "No money was taken" for a failed payment. That is a statement about money, so it is left out until Finance confirms it holds for every payment method.
- Payments are not confirmed as a live commercial service; this answer must not be served until they are.

---

## 37. A payment that says pending

| | |
|---|---|
| Stable key | `payment-pending` |
| Category | KB-06 Payments and refunds |
| Primary question | My payment says pending. What does that mean? |
| Product | `payments` |
| Audience | member |
| Required role | member |
| Required commercial status | Product confirmed by the business at the level this answer needs |
| Runtime controls | None beyond the product’s own |
| Sensitivity | commercial |
| Proposed business owner | Founder / Finance |
| Review required | Enhanced: author, a different reviewer, a third person to publish, and a verified source; commercial wording needs Founder / Finance sign-off |
| Source | Proposed draft AI-2D1 · app wording: momo.waitingBody, momo.heldBody, momo.slowBody, payment.status.pending, momo.endedBody |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> It means the payment has not been confirmed yet.
> If you were asked to approve the payment on your phone, approve it there; the page in the app updates by itself. If the app says we received your payment and it needs a check by our team, you do not need to pay again. If money has left your account and nothing changes, do not pay again: tap Contact support in the app.

**Other ways of asking:** Why is my payment pending?; Payment awaiting approval; I approved but it still says waiting

**Keywords:** payment pending, waiting, awaiting payment, under review

**Open points for the reviewer**

- No waiting time is stated. Finance to confirm the review step and timing before any time is promised.
- Payments are not confirmed as a live commercial service; this answer must not be served until they are.

---

## 46. Add staff to your gym

| | |
|---|---|
| Stable key | `owner-add-staff` |
| Category | KB-07 Gym owner operations |
| Primary question | How do I add staff to my gym? |
| Product | `gym_owner_tools` |
| Audience | gym_operator |
| Required role | gym_operator |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Partnerships |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: staff.title, staff.addStaff, staff.noStaffBody, staff.editStaff, staff.removeStaff |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open Manage staff and tap Add staff. Enter the person's details and choose exactly what they can access, for example reception tasks. You can change what they can access, or remove them, at any time from the same screen.

**Other ways of asking:** How do I add a receptionist?; Give my staff access; Manage staff

**Keywords:** staff, receptionist, add staff, permissions

**Open points for the reviewer**

- Product to confirm how a new staff member signs in today (an invitation they accept, or a starting PIN given by the owner): the app contains both.

---

## 47. See who checked in

| | |
|---|---|
| Stable key | `owner-checkins` |
| Category | KB-07 Gym owner operations |
| Primary question | How do I see who checked in? |
| Product | `gym_owner_tools` |
| Audience | gym_operator |
| Required role | gym_operator |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Partnerships |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: owner.checkins, owner.todayCheckins, owner.monthCheckins, owner.recentCheckins, owner.directVisits, owner.fitflexVisits, ownerScan.title |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open Check-ins in your gym's dashboard. It shows today's check-ins, this month's, and the most recent ones, and separates visits from your own members from visits through FitFlex. To check a member in yourself, tap Scan Member QR and point the camera at their code.

**Other ways of asking:** Where are my check-ins?; How many people visited today?; How do I scan a member?

**Keywords:** check-ins, visits, today, scan member

**Open points for the reviewer**

- Whether each check-in shows the member's name depends on a setting that was not verified; the draft does not promise names.

---

## 51. Change your gym's photo and logo

| | |
|---|---|
| Stable key | `owner-photos` |
| Category | KB-07 Gym owner operations |
| Primary question | How do I change my gym's photos? |
| Product | `gym_owner_tools` |
| Audience | gym_operator |
| Required role | gym_operator |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Partnerships |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: partnerMedia.title, partnerMedia.reviewNote |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open Home photo and logo in your settings and add or replace the photo. It shows on your home straight away. FitFlex checks new photos and may take one down if it breaks the photo rules shown on that screen; we tell you why.

**Other ways of asking:** How do I add a photo of my gym?; Change my logo; Upload gym pictures

**Keywords:** photo, logo, picture, image

**Open points for the reviewer**

- Partnerships to confirm where members see the photo, and whether this is available to every gym.

---

## 52. Find a trainer

| | |
|---|---|
| Stable key | `find-trainer` |
| Category | KB-08 Trainers and bookings |
| Primary question | How do I find a trainer? |
| Product | `trainers` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Product / Partnerships |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: member.findTrainer, member.searchTrainers, member.trainersAtGym, member.featuredTrainers |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Tap Find a trainer in the app. You can search the list of trainers, and a gym's page also shows the trainers at that gym. Open a trainer to see their profile.

**Other ways of asking:** Where can I find a personal trainer?; Search for a trainer; Trainers at my gym

**Keywords:** trainer, personal trainer, coach, find

**Open points for the reviewer**

- None noted.

---

## 53. Book a session with a trainer

| | |
|---|---|
| Stable key | `book-trainer` |
| Category | KB-08 Trainers and bookings |
| Primary question | How do I book a session with a trainer? |
| Product | `trainers` |
| Audience | member |
| Required role | member |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Product / Partnerships |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: member.bookSession, member.bookSlots, member.bookingSummary, member.confirmBooking, member.bookingRequested, member.slotAlreadyBooked, member.trainerRateNotSet |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open the trainer and tap Book a session.
> 1. Pick the time slots you want.
> 2. Check the booking summary and confirm.
> 3. Pay.
> Your sessions are confirmed once your payment is confirmed, and you and the trainer are told. If a slot was just taken by someone else, pick another one. A trainer who has not set a session price yet cannot be booked.

**Other ways of asking:** How do I book a personal trainer?; Book a training session; Reserve a trainer

**Keywords:** book, session, trainer, slot

**Open points for the reviewer**

- Cancelling and refunds are left out on purpose: refund terms are a separate, blocked question.

---

## 58. Training plans from your trainer

| | |
|---|---|
| Stable key | `trainer-plans` |
| Category | KB-08 Trainers and bookings |
| Primary question | How do training plans from a trainer work? |
| Product | `trainers` |
| Audience | member |
| Required role | member |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Product / Partnerships |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: training.offerFrom, training.offerView, training.offerNote, training.offerAccept, training.offerDecline, training.offerGoneBody |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Your trainer can make a plan for you and send it to you in the app. Nothing changes until you accept it.
> When a plan arrives, tap Take a look, then Accept plan or No thanks. If you accept, it becomes your plan and its sessions become your workouts. Your trainer may take a plan back or send you a newer one before you answer.

**Other ways of asking:** My trainer sent me a plan; How do I accept a training plan?; Can my trainer set my workouts?

**Keywords:** training plan, trainer plan, accept plan, workouts

**Open points for the reviewer**

- None noted.

---

## 60. Add a product

| | |
|---|---|
| Stable key | `vendor-add-product` |
| Category | KB-09 Vendors |
| Primary question | How do I add a product? |
| Product | `vendor_tools` |
| Audience | vendor |
| Required role | vendor |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Commercial |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: vendor.addProduct, vendor.productSaved |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> In your vendor tools, tap Add product, fill in the product's details and save it.

**Other ways of asking:** How do I list a product?; Sell a new item; Add an item to my shop

**Keywords:** add product, list, sell, new product

**Open points for the reviewer**

- Thin evidence: only the action itself was verified. Commercial to supply the details a vendor must enter, and whether FitFlex checks a product before members can see it.

---

## 61. Manage your orders

| | |
|---|---|
| Stable key | `vendor-orders` |
| Category | KB-09 Vendors |
| Primary question | How do I manage my orders? |
| Product | `vendor_tools` |
| Audience | vendor |
| Required role | vendor |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Commercial |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: vendor.awaitingPayment, shop.orderStatus.accepted, shop.orderStatus.processing, shop.orderStatus.packed, shop.orderStatus.dispatched, shop.orderStatus.ready_for_pickup, shop.orderStatus.delivered |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open your orders in your vendor tools. An order reaches you once the member's payment is confirmed; until then it shows as awaiting payment confirmation. Then move the order through its steps as you work on it: Accepted, Being prepared, Packed, then On the way or Ready for pickup, and Delivered. The member sees each step.

**Other ways of asking:** Where are my orders?; How do I mark an order as delivered?; Update an order status

**Keywords:** orders, order status, dispatch, delivered, pickup

**Open points for the reviewer**

- Commercial to confirm the order steps a vendor is expected to follow.

---

## 65. Track your order

| | |
|---|---|
| Stable key | `shop-order-track` |
| Category | KB-10 Marketplace |
| Primary question | How do I track my order? |
| Product | `marketplace` |
| Audience | member |
| Required role | member |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Commercial |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: shop.myOrders, shop.orderProgress, shop.orderStatus.pending, shop.orderStatus.dispatched, shop.orderStatus.ready_for_pickup, shop.orderPlaced |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open My orders in the shop and tap the order. Order progress shows where it is: Pending, Accepted, Being prepared, Packed, then On the way or Ready for pickup, and Delivered. Your order goes to the vendor once your payment is confirmed.

**Other ways of asking:** Where is my order?; Has my order been sent?; Order status

**Keywords:** track, order, my orders, delivery, where is

**Open points for the reviewer**

- No delivery time is stated.

---

## 73. Record an activity

| | |
|---|---|
| Stable key | `record-activity` |
| Category | KB-12 Activities |
| Primary question | How do I record an activity? |
| Product | `activities` |
| Audience | member |
| Required role | member |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Product |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: logActivity.title, run.startHint, run.finishBody, run.permissionBody, visit.prompt |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open Activity in the app and tap Log activity, then say what you did and save it.
> To record a run as you go, open Run and press Start. You can lock your screen; the run keeps recording. Press Finish, review it, then save or discard it. Recording a run needs permission to use your location.
> After a gym visit you can also log what you did during that visit.

**Other ways of asking:** How do I log a workout?; How do I record a run?; Add an activity

**Keywords:** activity, log, workout, run, record

**Open points for the reviewer**

- None noted.

---

## 75. Join a challenge

| | |
|---|---|
| Stable key | `join-challenge` |
| Category | KB-12 Activities |
| Primary question | How do I join a challenge? |
| Product | `activities` |
| Audience | member |
| Required role | member |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Product |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: challenge.join, challenge.noneBody, challenge.pausedNoJoin, challenge.joinedToast |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open the challenge in the app and tap Join challenge. Challenges from FitFlex, your trainer, your gym or your company appear in your challenges list. A challenge that is paused is not taking new people for now.

**Other ways of asking:** How do I take part in a challenge?; Where are the challenges?; I cannot join a challenge

**Keywords:** challenge, join, take part

**Open points for the reviewer**

- None noted.

---

## 79. Give your event place to someone else

| | |
|---|---|
| Stable key | `event-transfer` |
| Category | KB-13 Events |
| Primary question | Can I give my place to someone else? |
| Product | `events` |
| Audience | member |
| Required role | member |
| Required commercial status | None beyond the product being available |
| Runtime controls | EVENTS_MODULE, EVENTS_REGISTRATION |
| Sensitivity | public |
| Proposed business owner | Events lead |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: events.handover.action, events.handover.intro, events.handover.effects, events.handover.left, events.handover.unavailable.body, events.handover.consentNeeded |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Yes, if you bought the place and it has not been claimed yet.
> 1. Open the place in your event registration and tap Change runner.
> 2. Enter the new runner's details and confirm that you have their permission.
> 3. Save.
> The old link and ticket QR stop working, and the new runner gets a new link by SMS. You can change the runner a limited number of times, shown in the app, and only until registration closes. A place cannot be changed once it has been claimed or its kit has been collected.

**Other ways of asking:** Can someone else run in my place?; Change the runner; Transfer my ticket

**Keywords:** transfer, change runner, give my place, ticket

**Open points for the reviewer**

- Events lead to confirm this is offered for every event. The switch for changing a runner is separate from the two listed controls and is not one the knowledge base can name yet, so this answer needs that control added before it is served.

---

## 80. See your event result

| | |
|---|---|
| Stable key | `event-results` |
| Category | KB-13 Events |
| Primary question | Where do I see my event results? |
| Product | `events` |
| Audience | member |
| Required role | member |
| Required commercial status | None beyond the product being available |
| Runtime controls | EVENTS_MODULE |
| Sensitivity | public |
| Proposed business owner | Events lead |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: events.result.title, events.result.empty.mine, events.result.empty.noneForYou |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Open the event in the app and look at Your result. Results appear once the organizer publishes them. If you finished and there is no result for you, ask the organizer.

**Other ways of asking:** Where is my race result?; When are results published?; My result is missing

**Keywords:** results, race, finish time, event

**Open points for the reviewer**

- None noted.

---

## 82. Join through your employer

| | |
|---|---|
| Stable key | `corporate-join-company` |
| Category | KB-14 Corporate wellness |
| Primary question | My employer uses FitFlex. How do I join? |
| Product | `corporate_wellness` |
| Audience | Everyone |
| Required role | None |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Founder / B2B |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: benefits.confirmContact.body, benefits.title, benefits.empty.body, invite.inboxTitle, verify.intro |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> Create a FitFlex account, or sign in, then confirm the email address or mobile number your organisation has for you. Your benefits are added once you confirm it, and they show under My wellness benefits. If your organisation sent you an invitation, you can also accept it under Invitations in the app.

**Other ways of asking:** How do I get my company benefit?; My company gave me FitFlex; Join my employer's programme

**Keywords:** employer, company, corporate, benefit, join

**Open points for the reviewer**

- B2B to confirm the steps an employer's people are told to follow.

---

## 83. Use a benefit your company pays for

| | |
|---|---|
| Stable key | `corporate-benefit-use` |
| Category | KB-14 Corporate wellness |
| Primary question | How do I use a benefit my company pays for? |
| Product | `corporate_wellness` |
| Audience | member |
| Required role | member |
| Required commercial status | None beyond the product being available |
| Runtime controls | None beyond the product’s own |
| Sensitivity | public |
| Proposed business owner | Founder / B2B |
| Review required | Standard: author and a different reviewer |
| Source | Proposed draft AI-2D1 · app wording: benefits.intro, benefits.used, benefits.visibility.title, benefits.pass.unlockBody |
| Source version | fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English) |
| Source checked on | 2026-12-27 (by the drafter; not yet verified by FitFlex staff) |
| Translation | English: draft. Kiswahili: not supplied: awaiting a human translation and native review |

**Answer (English, draft)**

> You do not need to do anything special. A benefit is used automatically when you check in at a gym or finish a trainer session. When a benefit runs out, your own pass is used. You can see what you have used under My wellness benefits, where What your sponsor can see explains what is shared with your organisation. For some sponsored passes you pay your own share once before you can use the pass for the month.

**Other ways of asking:** How do I use my company pass?; Does my employer benefit apply automatically?; What can my employer see?

**Keywords:** benefit, sponsored, company pays, wellness

**Open points for the reviewer**

- B2B to confirm; what a sponsor can see is a privacy statement and should be checked against the privacy decision before publication.

---

## Returned to blocked

| # | Key | Question | Why it was not drafted | What is missing | Owner |
|---:|---|---|---|---|---|
| 33 | `checkin-visit-not-counted` | My visit was not recorded. What should I do? | No verified remedy. The 48-hour window in the app is for logging what you did during a visit that WAS recorded; nothing lets a member add a missing check-in. | The approved procedure when a check-in is missing: who corrects it (the gym or FitFlex support), what the member must show, and any time limit. | Operations |
| 39 | `payment-receipt` | Where do I find my receipt? | Only a shop-order receipt (copy or download) was verified. For passes and sessions the app shows the payment, not a receipt. | Which document FitFlex issues as a receipt for each kind of payment, and its fiscal status (the fiscal-receipt questions Q-37 to Q-49 are with counsel). | Founder / Finance |
| 50 | `owner-own-passes` | How do I create my gym's own passes? | The member side (buying a gym's own pass) was verified in the app wording; the owner's steps for creating one were not verified in this round. | The owner-facing steps (portal or app), who may create a pass, and whether FitFlex reviews it before members see it. | Partnerships |
| 62 | `vendor-statement` | How do I read my vendor statement? | The app says FitFlex pays vendors each week after its commission. That is a payout-timing and commission promise, and payouts are made by hand today. | The confirmed vendor payout cycle, how commission is shown on a statement, and approved wording for both. | Commercial / Finance |
| 95 | `report-problem-gym` | How do I report a problem with a gym? | No member flow for reporting a gym was found in the released app (reporting exists for posts and for a check-in that was not yours). | The approved way to report a gym, the support destination and hours, and what the member is told happens next. | Operations |
