# Flexi · the 43 proposed articles, consolidated for business review (AI-2D4)

Prepared 2026-12-27 by `src/assistant/planning/build-knowledge-review-pack.mjs`. **Every article is a draft. None is approved or published, and none can reach a customer: there is no customer channel.** This pack replaces the AI-2D3 review pack. The wording is the latest revision of each draft, checked against every other export by the translation reconciliation.

## How to use this pack

1. Take the eleven decisions in section 2. Each names its owner, the articles that wait for it, the wording recommended, and exactly what is asked.
2. For the seven articles in section 3, read the finding before treating them as ready.
3. Section 4 holds every article in full, for the reviewer's decision.

Kiswahili: none of these articles has a Kiswahili text. Each needs a human translation and a native review, whatever is decided here.

## 1. The 43 by the main review each needs

| Class | Articles | Which |
|---|---:|---|
| A · Standard editorial review only | 11 | `what-is-fitflex`, `where-fitflex-operates`, `who-fitflex-is-for`, `fitflex-app-download`, `gyms-for-my-tier`, `gym-reviews`, `find-trainer`, `trainer-plans`, `record-activity`, `join-challenge`, `event-results` |
| B · Product confirmation | 8 | `create-account`, `change-language`, `find-gym`, `partner-vs-listed-gym`, `gym-badges`, `owner-add-staff`, `event-transfer`, `corporate-join-company` |
| C · Commercial confirmation | 9 | `how-fitflex-differs-from-membership`, `what-is-a-pass`, `upgrade-pass`, `renew-pass`, `pass-expiry`, `owner-join`, `become-trainer`, `become-vendor`, `corporate-what` |
| D · Operational verification | 7 | `verification-code-not-received`, `owner-photos`, `vendor-add-product`, `vendor-orders`, `shop-order-track`, `contact-support`, `report-problem-gym` |
| E · Finance or legal review | 6 | `pass-pending`, `payment-failed`, `payment-pending`, `owner-kyc`, `book-trainer`, `corporate-benefit-use` |
| F · Physical gym UAT | 2 | `checkin-how`, `owner-checkins` |
| **Total** | **43** | |

An article can need more than one kind of review; the table counts each once, under its main one. Section 4 and the dependency matrix (`flexi-ai2d4-article-dependency-matrix-2026-12-27.csv`) show all of them. Further review an article also needs, beyond its main class: A 0, B 3, C 3, D 5, E 0, F 2.

## 2. Eleven decisions cover the 36 articles that have an open question

### RD-01 · The public description of FitFlex

| | |
|---|---|
| Owner | Founder / Marketing |
| Kind | A · Standard editorial review only |
| Articles waiting (4) | `what-is-fitflex`, `where-fitflex-operates`, `who-fitflex-is-for`, `fitflex-app-download` |
| **Decision required** | Confirm that these four answers are the approved public description: what FitFlex is, who it is for (including the sentence about organisations), that no city or region list is given, and that customers search the Play Store for "Fitflex Af". |
| Recommended | Approve as drafted. Keep "starting in Tanzania" with no list of places until Marketing has an approved one. Keep the iPhone sentence ("not on the App Store yet") and change it on the day the iPhone app is public. |
| If the answer is no | Supply the approved description or store name; the four answers are re-drafted from it. |
| Decision | ______ · by ______ · on ______ |

### RD-02 · Which sign-up and sign-in routes customers and partners have today

| | |
|---|---|
| Owner | Product |
| Kind | B · Product confirmation |
| Articles waiting (6) | `create-account`, `verification-code-not-received`, `change-language`, `owner-join`, `owner-add-staff`, `become-trainer` |
| **Decision required** | State which routes are switched on today: (a) member sign-up by email and Google only, or also PIN and SMS code; (b) whether a gym owner or a trainer can register on the web as well as in the app; (c) whether a new staff member signs in with a PIN the owner creates or by accepting an invitation; (d) where the language button is on each screen. |
| Recommended | Keep the drafts as they are: they describe only the routes that were verified in the app (email and Google; registration in the app; a 4-digit PIN created by the owner). Add a route only when Product confirms it is on for everyone. |
| If the answer is no | If a described route is not on for everyone, the sentence is removed before review. |
| Decision | ______ · by ______ · on ______ |

### RD-03 · The FitFlex pass as a customer promise

| | |
|---|---|
| Owner | Founder / Commercial |
| Kind | C · Commercial confirmation |
| Articles waiting (5) | `how-fitflex-differs-from-membership`, `what-is-a-pass`, `upgrade-pass`, `renew-pass`, `pass-expiry` |
| **Decision required** | Confirm, as statements FitFlex stands behind: (1) the pass is on sale and what the passes are called; (2) a higher pass includes the gyms of the passes below it; (3) upgrading costs only the difference, keeps the same end date and counts visits already used; (4) nothing renews by itself; (5) what, if anything, is said about visits not used by the end date. |
| Recommended | Approve rules 1 to 4 as drafted: each is taken from the app's own wording. For rule 5, say nothing (as drafted) unless Commercial wants a sentence; no price, visit number or gym count is quoted anywhere. |
| If the answer is no | Any rule Commercial will not stand behind is removed from every article that states it. These articles also need the pass confirmed for Flexi in the product register and the enhanced approval; this decision is neither. |
| Decision | ______ · by ______ · on ______ |

### RD-04 · What may be said about a payment that is pending or has failed

| | |
|---|---|
| Owner | Founder / Finance |
| Kind | E · Finance or legal review |
| Articles waiting (4) | `pass-pending`, `payment-failed`, `payment-pending`, `book-trainer` |
| **Decision required** | Confirm: (1) how a payment is confirmed today, in words a customer may be told; (2) whether "no money was taken" is true of a failed payment for every payment method; (3) that no waiting time is promised; (4) whether payments are a confirmed live service for Flexi to explain at all. |
| Recommended | Keep the drafts free of any time and of "no money was taken" until Finance confirms it. Keep "do not pay again; contact support" in every one. Do not serve any of them while payments run in the AzamPay sandbox. |
| If the answer is no | They stay blocked. The seven fixed payment replies (reviewed separately) are what a customer is told meanwhile. |
| Decision | ______ · by ______ · on ______ |

### RD-05 · Gym labels in customer words: Verified, participating, listed

| | |
|---|---|
| Owner | Partnerships |
| Kind | B · Product confirmation |
| Articles waiting (3) | `find-gym`, `partner-vs-listed-gym`, `gym-badges` |
| **Decision required** | Say in Partnerships' own words what "Verified" covers and whether any other badge is shown to members; confirm the names "participating gym" and "listed gym"; and confirm whether gym search is by name and area only. |
| Recommended | Keep "A Verified label shows that FitFlex has verified the gym" and the warning that it does not mean a pass is accepted there. Keep `partner-vs-listed-gym` unserved until the gym directory is switched on. |
| If the answer is no | Without a meaning for Verified, the sentence about it is removed from `find-gym` and `gym-badges` is held. |
| Decision | ______ · by ______ · on ______ |

### RD-06 · Check-in as it happens at a gym

| | |
|---|---|
| Owner | Operations |
| Kind | F · Physical gym UAT |
| Articles waiting (4) | `pass-pending`, `checkin-how`, `owner-checkins`, `corporate-benefit-use` |
| **Decision required** | Confirm by a visit to a gym: what a member needs before checking in (a pass, a gym plan or a benefit); that both ways (reception scans the member, the member scans the gym) work as described; that the QR unlocks when a payment is confirmed; and whether the owner's check-in list shows member names. |
| Recommended | Run the physical gym UAT checklist (scenarios 1 to 6), then approve the wording that matches what was seen. The drafts promise neither names nor a waiting time. |
| If the answer is no | The articles are held; nothing about check-in is served on the strength of app wording alone. |
| Decision | ______ · by ______ · on ______ |

### RD-07 · The support route and what happens after someone uses it

| | |
|---|---|
| Owner | Operations |
| Kind | D · Operational verification |
| Articles waiting (4) | `verification-code-not-received`, `corporate-what`, `contact-support`, `report-problem-gym` |
| **Decision required** | Confirm that "Contact support in the app" is the one approved route for members, for a gym complaint and for a new organisation (or supply the sales contact); confirm the sentence asking people not to send a PIN, password or card details; and say whether anything may be told about what happens next. |
| Recommended | Approve the route and the safety sentence as drafted. Give no phone number, hours or response time until Operations supplies approved ones. |
| If the answer is no | Supply the approved route; four articles change one sentence each. |
| Decision | ______ · by ______ · on ______ |

### RD-08 · Becoming a partner: what is said, and what is deliberately left out

| | |
|---|---|
| Owner | Partnerships / Commercial, with counsel for documents |
| Kind | C · Commercial confirmation |
| Articles waiting (4) | `owner-join`, `owner-kyc`, `become-trainer`, `become-vendor` |
| **Decision required** | Confirm that the three "how to join" answers should say nothing of fees, commission, payout timing or expected business; confirm "approval is not automatic"; and decide with counsel whether Flexi may name the documents a gym must provide. |
| Recommended | Approve as drafted: register in the app, complete Verification, wait for the outcome. Leave documents unnamed ("the Verification screen lists what your gym needs") until counsel agrees a list. |
| If the answer is no | If commercial terms are to be stated, they come from the Wave 2 decisions (KD-10, KD-11), not from this pack. |
| Decision | ______ · by ______ · on ______ |

### RD-09 · Partner tools: what every partner has today

| | |
|---|---|
| Owner | Commercial / Partnerships |
| Kind | D · Operational verification |
| Articles waiting (4) | `owner-photos`, `vendor-add-product`, `vendor-orders`, `shop-order-track` |
| **Decision required** | Confirm: the details a vendor enters for a product and whether FitFlex checks a product before members see it; the order steps a vendor follows; that no delivery time is given; where members see a gym's photo and whether every gym has the photo setting. |
| Recommended | Approve the order steps as drafted (they are the app's own). Hold `vendor-add-product` until its details are supplied: its evidence is thin. State `owner-photos` only for the places the photo is confirmed to show. |
| If the answer is no | An article describing a tool that is not on for every partner is held. |
| Decision | ______ · by ______ · on ______ |

### RD-10 · Changing the runner on an event place

| | |
|---|---|
| Owner | Events lead |
| Kind | B · Product confirmation |
| Articles waiting (1) | `event-transfer` |
| **Decision required** | Confirm that changing the runner is offered for every event, or say for which. |
| Recommended | Hold `event-transfer` until the switch that turns runner changes on can be named by the knowledge base (a small engineering change, not yet authorised), then approve as drafted. |
| If the answer is no | The article stays a draft. |
| Decision | ______ · by ______ · on ______ |

### RD-11 · FitFlex for Business: joining, using a benefit, and what a sponsor sees

| | |
|---|---|
| Owner | Founder / B2B, with the privacy decision |
| Kind | E · Finance or legal review |
| Articles waiting (3) | `corporate-what`, `corporate-join-company`, `corporate-benefit-use` |
| **Decision required** | Confirm the steps an employer's people are told to follow; confirm no price, package or minimum size is stated; and check the sentence on what a sponsor can see against the privacy decision before it is published. |
| Recommended | Approve the joining steps as drafted. Keep the sponsor sentence out of the published answer until the privacy position is settled with counsel. |
| If the answer is no | The benefit article is published without the sponsor sentence, or held. |
| Decision | ______ · by ______ · on ______ |

### Order suggested

RD-03 and RD-04 first: they hold the commercially sensitive articles and take the longest. RD-06 needs a visit to a gym (see the physical gym UAT checklist). RD-01, RD-02, RD-05 and RD-07 are short confirmations that between them release the largest number of general articles.

## 3. The seven articles with no open business question

They were reviewed again for whether their evidence is really enough. **This is a finding for the reviewer, not an approval.** All seven share one limit: their evidence is the app's own English wording at fitflexmobile main 5e3dda5, re-read on 2026-12-27. Nobody has yet verified a source for them in the knowledge base (the verified-source field is empty), and none has been checked on a device for this purpose.

| Article | Evidence enough for editorial review? | Finding | What it still needs |
|---|---|---|---|
| `gyms-for-my-tier` | **No** | Not free of a business question after all. It states "a higher pass includes the gyms of the passes below it", which is one of the commercial rules in RD-03, and it is only useful once the pass is on sale. | Treat as waiting for RD-03 (rule 2). Otherwise editorial review. |
| `gym-reviews` | Yes | Four app texts support every sentence, including that a member must have checked in first and that deleting a review removes the rating from the average. | Editorial review. A reviewer should see the Write a review button on a device once. |
| `find-trainer` | Yes | Three navigation statements, each an app text. No rule, price or promise. | Editorial review. |
| `trainer-plans` | Yes | Six app texts cover offer, accept, decline and a withdrawn plan. The behaviour matches the decisions recorded for trainer-made plans (client accepts first). | Editorial review. |
| `record-activity` | **No** | The text is supported, but it describes behaviour that depends on the phone: recording with the screen locked, the notification, location permission and step counting. None of it has been checked on a real device for this article, and iPhone run recording has never been tested on a real iPhone. | Operational verification on a real Android phone before approval; say nothing of iPhone until the iPhone app is public. |
| `join-challenge` | Yes | Four app texts; the paused-challenge sentence matches the recorded rule (a paused challenge takes no new people). | Editorial review. |
| `event-results` | Yes | Three app texts. Sends the person to the organizer, which is the app's own wording. Served only while the events switch is on. | Editorial review. |

Result: 5 of the seven can go to standard editorial review as they are; 2 cannot (`gyms-for-my-tier`, `record-activity`).

## 4. Every article

### 1 · What is FitFlex?

> FitFlex Africa is a fitness and wellness platform in Tanzania that brings gyms, personal trainers, fitness shops, challenges and workplace wellness together in one app.
> Members use it to find gyms, check in with a QR code, book personal trainers, buy fitness products and record their activity. Gym owners, personal trainers and fitness vendors use it to offer their services and manage their work. Employers and other organisations can give their people wellness benefits through it.
> The app shows what is available to you.

| | |
|---|---|
| Article key | `what-is-fitflex` |
| Product, audience | Company information · Anyone |
| Review needed | A Standard editorial review only |
| Waits for | RD-01 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 2 · Where does FitFlex operate?

> FitFlex Africa is starting in Tanzania.
> What you can use depends on where you are, on the gyms and other partners taking part near you, and on which FitFlex services are open. The app shows the gyms and services available to you.

| | |
|---|---|
| Article key | `where-fitflex-operates` |
| Product, audience | Company information · Anyone |
| Review needed | A Standard editorial review only |
| Waits for | RD-01 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 3 · Who is FitFlex for?

> FitFlex is for gym members, gym owners, personal trainers and fitness vendors, and for organisations that give their people wellness benefits.
> Gym members find gyms, book trainers and shop for gear. Gym owners manage their gym and connect with members. Personal trainers offer their services and manage their clients. Fitness vendors sell health gear and supplements. An employer, insurer or club can give its people benefits through FitFlex.

| | |
|---|---|
| Article key | `who-fitflex-is-for` |
| Product, audience | Company information · Anyone |
| Review needed | A Standard editorial review only |
| Waits for | RD-01 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 4 · How is FitFlex different from a gym membership?

> A traditional gym membership is for one gym. A FitFlex pass is for a network: it lets you visit the participating gyms that accept your pass, without joining each one.
> Not every gym accepts every pass. The app shows which gyms you can visit with yours.
> A FitFlex pass does not renew by itself: you pay again when you are ready.

| | |
|---|---|
| Article key | `how-fitflex-differs-from-membership` |
| Product, audience | Company information · Anyone |
| Review needed | C Commercial confirmation |
| Waits for | RD-03 |
| Approval route | Enhanced: verified source, a publisher who is not the author, a named commercial approver |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 5 · Where can I get the FitFlex app?

> Android: FitFlex is on Google Play. Search for "Fitflex Af" in the Play Store on your phone and install it.
> iPhone: the FitFlex app is not on the App Store yet. It is being tested, and only invited testers can install the test version.

| | |
|---|---|
| Article key | `fitflex-app-download` |
| Product, audience | Company information · Anyone |
| Review needed | A Standard editorial review only · D Operational verification |
| Waits for | RD-01 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 6 · How do I create an account?

> Open the FitFlex app and sign up with your email address or with Google.
> 1. Choose your language.
> 2. Tell us who you are: gym member, gym owner, personal trainer or fitness vendor.
> 3. Tap Sign up, then enter your email address or tap Continue with Google.
> 4. If you signed up with email, we email you a 6-digit code. Go back to FitFlex where you started signing up, enter the code there, then choose your PIN.
> 5. Complete your profile.
> Signing up with only a mobile number is not available yet.

| | |
|---|---|
| Article key | `create-account` |
| Product, audience | Registration · Anyone |
| Review needed | B Product confirmation |
| Waits for | RD-02 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r3 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 10 · I did not receive my verification code. What should I do?

> Check that the email address or mobile number is correct, then ask for a new one.
> 1. For email, look in your inbox and your spam folder.
> 2. Tap Resend the link, or Send a new code. You may have to wait a short moment before you can ask again.
> 3. Enter the newest code. An older code may have expired.
> 4. If the app says too many codes were requested, try again later.
> If it still does not arrive, tap Contact support in the app.

| | |
|---|---|
| Article key | `verification-code-not-received` |
| Product, audience | Registration · Anyone |
| Review needed | D Operational verification · B Product confirmation |
| Waits for | RD-07, RD-02 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 12 · How do I change the app language?

> Tap the language button in the app. It reads Switch to Swahili or Switch to English, and the app changes straight away. You also choose a language the first time you open the app. Your choice is kept on your device.

| | |
|---|---|
| Article key | `change-language` |
| Product, audience | Registration · Anyone |
| Review needed | B Product confirmation |
| Waits for | RD-02 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 13 · What is a FitFlex pass?

> A FitFlex pass lets you visit partner gyms that accept it without joining each gym separately.
> A pass has a number of visits and an end date; your pass shows how many visits you have left and the date it ends. There are several passes, and a higher pass includes the gyms of the passes below it. Nothing renews by itself: you pay again when you are ready.
> Before you pay, the app shows the price of each pass and the gyms you can visit with it.

| | |
|---|---|
| Article key | `what-is-a-pass` |
| Product, audience | FitFlex pass · Anyone |
| Review needed | C Commercial confirmation |
| Waits for | RD-03 |
| Approval route | Enhanced: verified source, a publisher who is not the author, a named commercial approver |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 17 · How do I upgrade my pass?

> Open your pass in the app, choose a higher plan and pay the difference shown.
> You pay only the difference. Your new plan ends on the same date as your current plan, and the visits you have already used still count. The upgrade starts once your payment is confirmed.
> You can upgrade only while your current plan is running. If it ends soon, you can also wait and choose the higher plan when you pay again. If you are already on the highest plan, there is nothing to upgrade to.

| | |
|---|---|
| Article key | `upgrade-pass` |
| Product, audience | FitFlex pass · Signed in as member |
| Review needed | C Commercial confirmation |
| Waits for | RD-03 |
| Approval route | Enhanced: verified source, a publisher who is not the author, a named commercial approver |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 18 · How do I renew my pass?

> Choose a pass in the app and pay again. Nothing renews by itself and no payment is taken automatically.
> When your pass is ending or has ended, the app shows this on your pass with a Pay again button. If you pay for the next pass before the current one ends, the app shows the date the next pass starts.

| | |
|---|---|
| Article key | `renew-pass` |
| Product, audience | FitFlex pass · Signed in as member |
| Review needed | C Commercial confirmation |
| Waits for | RD-03 |
| Approval route | Enhanced: verified source, a publisher who is not the author, a named commercial approver |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 20 · What happens when my pass ends?

> Your pass stops on the end date shown on it. Nothing renews by itself and no payment is taken automatically.
> If you use all the visits on your pass before that date, the app shows that no visits are left. To keep visiting gyms with FitFlex, choose a pass and pay again.

| | |
|---|---|
| Article key | `pass-expiry` |
| Product, audience | FitFlex pass · Signed in as member |
| Review needed | C Commercial confirmation |
| Waits for | RD-03 |
| Approval route | Enhanced: verified source, a publisher who is not the author, a named commercial approver |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 22 · Why does my pass show as pending?

> It means we are still confirming your payment. Your check-in QR unlocks as soon as the payment is confirmed.
> While a payment is being checked you cannot buy another pass. You can open View payment on your pass to see it. If money has already left your account, do not pay again: tap Contact support in the app.

| | |
|---|---|
| Article key | `pass-pending` |
| Product, audience | FitFlex pass · Signed in as member |
| Review needed | E Finance or legal review · C Commercial confirmation · F Physical gym UAT |
| Waits for | RD-04, RD-06 |
| Approval route | Enhanced: verified source, a publisher who is not the author, a named commercial approver |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 23 · How do I find a gym near me?

> Open the gyms list in the app and search by the name of the gym or the area you are in. Open a gym to see its details. A Verified label shows that FitFlex has verified the gym.
> To see which gyms you can visit with a FitFlex pass, open a pass and tap View gyms.

| | |
|---|---|
| Article key | `find-gym` |
| Product, audience | Gym discovery · Anyone |
| Review needed | B Product confirmation |
| Waits for | RD-05 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 24 · Which gyms can I use with my pass?

> Open your pass, or a pass you are thinking of buying, and tap View gyms. The list shows the gyms you can visit with that pass. Only active gyms are listed, and a higher pass includes the gyms of the passes below it. If the list is empty, there are no active gyms for that pass yet.

| | |
|---|---|
| Article key | `gyms-for-my-tier` |
| Product, audience | Gym discovery · Signed in as member |
| Review needed | A Standard editorial review only |
| Waits for | No decision. Treat as waiting for RD-03 (rule 2). Otherwise editorial review. |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 25 · What is the difference between a partner gym and a listed gym?

> A participating FitFlex gym takes part in FitFlex: you can check in there with a FitFlex pass that the gym accepts.
> A listed gym is shown for information only. A listing does not mean that you can use a FitFlex pass or check in there.
> Even at a participating gym, not every pass is accepted. The app shows which gyms you can visit with your pass.
> A Verified label shows that FitFlex has verified the gym. On its own it does not tell you that the gym takes part or that your pass is accepted there.

| | |
|---|---|
| Article key | `partner-vs-listed-gym` |
| Product, audience | Gym directory · Anyone |
| Review needed | B Product confirmation · D Operational verification |
| Waits for | RD-05 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 27 · What do the badges on a gym mean?

> A Verified label shows that FitFlex has verified the gym.
> On its own it does not tell you that the gym accepts FitFlex passes, or that your pass can be used there. To see where you can use your pass, open the list of gyms for your pass in the app.

| | |
|---|---|
| Article key | `gym-badges` |
| Product, audience | Gym discovery · Anyone |
| Review needed | B Product confirmation |
| Waits for | RD-05 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 28 · How do gym reviews work?

> Members who have checked in at a gym can rate it and write a short review. Check in at the gym first, then open the gym and tap Write a review. You can delete your review later; your rating is then removed from the average. If you have chosen a username, other people see it instead of your name.

| | |
|---|---|
| Article key | `gym-reviews` |
| Product, audience | Gym discovery · Anyone |
| Review needed | A Standard editorial review only |
| Waits for | No decision. Editorial review. A reviewer should see the Write a review button on a device once. |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 29 · How do I check in at a gym?

> Show your FitFlex QR code at reception, or scan the QR code at the gym entrance.
> 1. Open Gym check-in in the app.
> 2. Tap Show my QR and let reception scan it, or tap Scan gym QR and point your camera at the code at the entrance.
> 3. The app confirms that you are checked in.
> If you have just paid for a pass, your QR code unlocks as soon as the payment is confirmed. To scan, the app needs permission to use your camera.

| | |
|---|---|
| Article key | `checkin-how` |
| Product, audience | Check-in · Anyone |
| Review needed | F Physical gym UAT · D Operational verification |
| Waits for | RD-06 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 36 · My payment failed. What should I do?

> What to do depends on what the app shows.
> - Payment did not go through: the app tells you no money was taken. You can try again.
> - The payment request has ended: it was not approved on your phone, or it timed out. You can send the request again.
> - Still waiting: do not start a second payment. If you approved it, your plan updates shortly.
> - We received your payment: it needs a check by our team. You do not need to pay again.
> If money has already left your account and the app does not show the payment, do not pay again: tap Contact support in the app.

| | |
|---|---|
| Article key | `payment-failed` |
| Product, audience | Payments · Signed in as member |
| Review needed | E Finance or legal review · C Commercial confirmation |
| Waits for | RD-04 |
| Approval route | Enhanced: verified source, a publisher who is not the author, a named commercial approver |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 37 · My payment says pending. What does that mean?

> It means the payment has not been confirmed yet. Do not start a second payment.
> - If you were asked to approve the payment on your phone, approve it there; the page in the app updates by itself.
> - If the app says it is still waiting and you have approved the payment, your plan updates shortly. You can close the page.
> - If the app says we received your payment and it needs a check by our team, you do not need to pay again.
> If money has left your account and nothing changes, do not pay again: tap Contact support in the app.

| | |
|---|---|
| Article key | `payment-pending` |
| Product, audience | Payments · Signed in as member |
| Review needed | E Finance or legal review · C Commercial confirmation |
| Waits for | RD-04 |
| Approval route | Enhanced: verified source, a publisher who is not the author, a named commercial approver |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 44 · How does my gym join FitFlex?

> Register in the FitFlex app and choose Gym Owner. Add your gym's details, complete each item on the Verification screen, then submit it for review.
> FitFlex checks your details and documents and lets you know the outcome. Approval is not automatic, and the app tells you while your gym is not approved yet.

| | |
|---|---|
| Article key | `owner-join` |
| Product, audience | Gym owner tools · Anyone |
| Review needed | C Commercial confirmation · B Product confirmation |
| Waits for | RD-08, RD-02 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 45 · What documents does my gym need to provide?

> The Verification screen in the app lists what your gym needs to provide. Add each document as a clear photo or PDF, up to 10 MB, with all corners visible and nothing covered.
> When every item is complete, submit it for review. If FitFlex needs more information, the app asks you to update the items and submit again.

| | |
|---|---|
| Article key | `owner-kyc` |
| Product, audience | Gym owner tools · Anyone |
| Review needed | E Finance or legal review |
| Waits for | RD-08 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 46 · How do I add staff to my gym?

> Open Manage staff and tap Add staff. Enter the person's phone number or email, choose which owner features they can access, then tap Send invitation.
> They open FitFlex from the invitation link and join with their own account; you never set a PIN for them. A staff member can use only the features you choose. You can change what they can access, or remove them, at any time from the same screen.

| | |
|---|---|
| Article key | `owner-add-staff` |
| Product, audience | Gym owner tools · Signed in as gym operator |
| Review needed | B Product confirmation |
| Waits for | RD-02 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r3 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 47 · How do I see who checked in?

> Open Check-ins in your gym's dashboard. It shows today's check-ins, this month's, and the most recent ones, and separates visits from your own members from visits through FitFlex. To check a member in yourself, tap Scan Member QR and point the camera at their code.

| | |
|---|---|
| Article key | `owner-checkins` |
| Product, audience | Gym owner tools · Signed in as gym operator |
| Review needed | F Physical gym UAT · D Operational verification |
| Waits for | RD-06 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 51 · How do I change my gym's photos?

> Open Home photo and logo in your settings and add or replace the photo. It shows on your home straight away. FitFlex checks new photos and may take one down if it breaks the photo rules shown on that screen; we tell you why.

| | |
|---|---|
| Article key | `owner-photos` |
| Product, audience | Gym owner tools · Signed in as gym operator |
| Review needed | D Operational verification |
| Waits for | RD-09 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 52 · How do I find a trainer?

> Tap Find a trainer in the app. You can search the list of trainers, and a gym's page also shows the trainers at that gym. Open a trainer to see their profile.

| | |
|---|---|
| Article key | `find-trainer` |
| Product, audience | Trainers · Anyone |
| Review needed | A Standard editorial review only |
| Waits for | No decision. Editorial review. |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 53 · How do I book a session with a trainer?

> Open the trainer and tap Book a session.
> 1. Pick the time slots you want.
> 2. Check the booking summary and confirm.
> 3. Pay.
> Until your payment is confirmed the booking shows as requested; your sessions are confirmed once the payment is confirmed. If a slot was just taken by someone else, pick another one. A trainer who has not set a session price yet cannot be booked.

| | |
|---|---|
| Article key | `book-trainer` |
| Product, audience | Trainers · Signed in as member |
| Review needed | E Finance or legal review |
| Waits for | RD-04 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 56 · How do I become a trainer on FitFlex?

> Register in the FitFlex app and choose Personal Trainer. If you already have a FitFlex account, use Become a trainer.
> Complete your profile and each item on the Verification screen, then submit it for review. FitFlex checks your details and documents and lets you know the outcome. Approval is not automatic.

| | |
|---|---|
| Article key | `become-trainer` |
| Product, audience | Trainers · Anyone |
| Review needed | C Commercial confirmation · B Product confirmation |
| Waits for | RD-08, RD-02 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 58 · How do training plans from a trainer work?

> Your trainer can make a plan for you and send it to you in the app. Nothing changes until you accept it.
> When a plan arrives, tap Take a look, then Accept plan or No thanks. If you accept, it becomes your plan and its sessions become your workouts. Your trainer may take a plan back or send you a newer one before you answer.

| | |
|---|---|
| Article key | `trainer-plans` |
| Product, audience | Trainers · Signed in as member |
| Review needed | A Standard editorial review only |
| Waits for | No decision. Editorial review. |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 59 · How do I sell on FitFlex?

> Register in the FitFlex app and choose Fitness Vendor. If you already have a FitFlex account, use Open a store.
> Complete each item on the Verification screen and submit it for review. FitFlex checks your details and documents and lets you know the outcome. Approval is not automatic.
> You can add your products while you wait. They appear in the shop once your verification is approved.

| | |
|---|---|
| Article key | `become-vendor` |
| Product, audience | Vendor tools · Anyone |
| Review needed | C Commercial confirmation |
| Waits for | RD-08 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 60 · How do I add a product?

> In your vendor tools, tap Add product, fill in the product's details and save it.

| | |
|---|---|
| Article key | `vendor-add-product` |
| Product, audience | Vendor tools · Signed in as vendor |
| Review needed | D Operational verification |
| Waits for | RD-09 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 61 · How do I manage my orders?

> Open your orders in your vendor tools. An order reaches you once the member's payment is confirmed; until then it shows as awaiting payment confirmation. Then move the order through its steps as you work on it: Accepted, Being prepared, Packed, then On the way or Ready for pickup, and Delivered. The member sees each step.

| | |
|---|---|
| Article key | `vendor-orders` |
| Product, audience | Vendor tools · Signed in as vendor |
| Review needed | D Operational verification |
| Waits for | RD-09 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 65 · How do I track my order?

> Open My orders in the shop and tap the order. Order progress shows where it is: Pending, Accepted, Being prepared, Packed, then On the way or Ready for pickup, and Delivered. Your order goes to the vendor once your payment is confirmed.

| | |
|---|---|
| Article key | `shop-order-track` |
| Product, audience | Shop · Signed in as member |
| Review needed | D Operational verification |
| Waits for | RD-09 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 73 · How do I record an activity?

> Open Activity in the app and tap Log activity, then say what you did and save it.
> To record a run as you go, open Run and press Start. You can lock your screen; the run keeps recording, and your phone shows a notification while it does. Press Finish, review it, then save or discard it. Recording a run needs permission to use your location.
> You can also turn on step counting. FitFlex then reads your phone's own step counter and adds each day's steps to your activity; turning it off stops the counting.
> After a gym visit you can also log what you did during that visit.

| | |
|---|---|
| Article key | `record-activity` |
| Product, audience | Activities · Signed in as member |
| Review needed | A Standard editorial review only |
| Waits for | No decision. Operational verification on a real Android phone before approval; say nothing of iPhone until the iPhone app is public. |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 75 · How do I join a challenge?

> Open the challenge in the app and tap Join challenge. Challenges from FitFlex, your trainer, your gym or your company appear in your challenges list. A challenge that is paused is not taking new people for now.

| | |
|---|---|
| Article key | `join-challenge` |
| Product, audience | Activities · Signed in as member |
| Review needed | A Standard editorial review only |
| Waits for | No decision. Editorial review. |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 79 · Can I give my place to someone else?

> Yes, if you bought the place and it has not been claimed yet.
> 1. Open the place in your event registration and tap Change runner.
> 2. Enter the new runner's details and confirm that you have their permission.
> 3. Save.
> The old link and ticket QR stop working, and the new runner gets a new link by SMS. You can change the runner a limited number of times, shown in the app, and only until registration closes. A place cannot be changed once it has been claimed or its kit has been collected.

| | |
|---|---|
| Article key | `event-transfer` |
| Product, audience | Events · Signed in as member |
| Review needed | B Product confirmation |
| Waits for | RD-10 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 80 · Where do I see my event results?

> Open the event in the app and look at Your result. Results appear once the organizer publishes them. If you finished and there is no result for you, ask the organizer.

| | |
|---|---|
| Article key | `event-results` |
| Product, audience | Events · Signed in as member |
| Review needed | A Standard editorial review only |
| Waits for | No decision. Editorial review. |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 81 · What is FitFlex for companies?

> FitFlex for Business lets an organisation, such as an employer, give its people wellness benefits through FitFlex, for example gym visits and sessions with a trainer.
> It is set up through an arrangement between the organisation and FitFlex, and what is included depends on that arrangement.
> If your organisation already works with FitFlex, the app shows your benefits under "From your employer, insurer or club".
> To ask about an arrangement for your organisation, contact FitFlex through the support page.

| | |
|---|---|
| Article key | `corporate-what` |
| Product, audience | FitFlex for Business · Anyone |
| Review needed | C Commercial confirmation · D Operational verification |
| Waits for | RD-11, RD-07 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 82 · My employer uses FitFlex. How do I join?

> Create a FitFlex account, or sign in, then confirm the email address or mobile number your organisation has for you. Your benefits are added once you confirm it, and they show under My wellness benefits. If your organisation sent you an invitation, you can also accept it under Invitations in the app.

| | |
|---|---|
| Article key | `corporate-join-company` |
| Product, audience | FitFlex for Business · Anyone |
| Review needed | B Product confirmation |
| Waits for | RD-11 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 83 · How do I use a benefit my company pays for?

> You do not need to do anything special: a benefit is used automatically when you check in at a gym or finish a trainer session. When a benefit runs out, your own pass is used.
> For some sponsored passes you pay your own share once before you can use the pass for the month; the app shows the amount.
> You can see what you have used under My wellness benefits. The same page has What your sponsor can see, which explains what is shared with your organisation.

| | |
|---|---|
| Article key | `corporate-benefit-use` |
| Product, audience | FitFlex for Business · Signed in as member |
| Review needed | E Finance or legal review · F Physical gym UAT |
| Waits for | RD-11, RD-06 |
| Approval route | Standard: author and a different reviewer |
| Wording version | batch-1.r1 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 93 · How do I contact FitFlex support?

> Tap Contact support in the FitFlex app.
> Tell us what happened and, where it helps, when it happened and at which gym.
> Please do not send your PIN, your password or your card details.

| | |
|---|---|
| Article key | `contact-support` |
| Product, audience | Support · Anyone |
| Review needed | D Operational verification |
| Waits for | RD-07 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |

### 95 · How do I report a problem with a gym?

> Tap Contact support in the FitFlex app and tell us about it.
> It helps to include:
> - the gym's name and where it is
> - the date of your visit
> - a short description of what happened
> Please do not include your PIN, your password or your card details.

| | |
|---|---|
| Article key | `report-problem-gym` |
| Product, audience | Support · Anyone |
| Review needed | D Operational verification |
| Waits for | RD-07 |
| Approval route | Standard: author and a different reviewer |
| Wording version | wave-1.r0 |
| Reviewer decision | Approve / Amend / Hold: ______ |
