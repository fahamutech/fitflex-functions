#!/usr/bin/env python3
"""Flexi AI-2D2 · owner decision sheets, in three waves, and the Wave 1 knowledge preparation.

  docs/ai/flexi-ai2d2-decision-sheets-2026-12-27.md        one sheet per decision KD-01..KD-19, with the privacy and legal dependencies
  docs/ai/knowledge-drafts/flexi-knowledge-wave-1-preparation.md   the 24 Wave 1 questions: proposed wording per option; every one stays blocked
  docs/ai/knowledge-drafts/flexi-knowledge-wave-1-preparation.json the same, machine-readable (NOT importable: no article is created from it)

The decisions themselves (question, evidence, conflicts, options, recommendation) are read from
build-knowledge-decision-docs.py so there is one copy. This file adds what the owner asked for in AI-2D2.
Nothing here records a decision or approves wording. Run: python3 scripts/assistant/build-ai2d2-decision-sheets.py [--check]"""
import ast, json, os, sys
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
src = open(os.path.join(ROOT, 'scripts/assistant/build-knowledge-decision-docs.py')).read()
D = ast.literal_eval('[' + src.split('\nD = [', 1)[1].split('\n]\n', 1)[0] + ']')
INV = {i['number']: i for i in json.load(open(os.path.join(ROOT, 'src/assistant/planning/faq-inventory.json')))['items']}

WAVES = {1: ['KD-14', 'KD-15', 'KD-16', 'KD-18', 'KD-03', 'KD-17'], 2: ['KD-08', 'KD-09', 'KD-04', 'KD-10', 'KD-11'], 3: ['KD-01', 'KD-02', 'KD-05', 'KD-06', 'KD-07', 'KD-12', 'KD-13', 'KD-19']}
WAVE_WHY = {1: 'Public and operational answers that need no money or legal ruling to settle most of them. Largest effect on partner and customer acquisition.',
            2: 'Commercial and finance decisions: passes, payment methods, refunds, partner payouts, fees.',
            3: 'Legal and privacy texts (counsel), and products that are not on offer or not device-checked.'}
# id -> (facts established by inspection, what only the owner can decide, app behaviour, commercial consequences, customer-experience consequences, proposed customer wording, required approval)
S = {
 'KD-14': ('Android app is on Google Play (1.0.5, 7 Dec 2026); the iPhone app is on TestFlight only. The app serves members, gym owners, trainers, vendors and sponsoring organisations.',
           'The list of places FitFlex names publicly; the one-sentence difference from a gym membership; the company (B2B) offer sentence; whether to mention iPhone before public release.',
           'Sign-up is open to anyone with the app. Gyms are listed by name and area; there is no city selector.',
           'A public city list is a market commitment and is read by partners and investors. Saying "iPhone" before App Store release sends people to a store page that does not exist.',
           'Without these four sentences Flexi cannot answer the first questions a new visitor asks, and answers "I don\'t have that information".',
           'A (recommended), for Marketing to write and the founder to approve. Starting points, none approved: (2) "FitFlex operates in Tanzania. The app shows the gyms available near you." (4) "A gym membership is for one gym. A FitFlex pass lets you visit the partner gyms that accept it, and nothing renews by itself." (5) "FitFlex is on Google Play for Android." (81) "Organisations can give their people wellness benefits through FitFlex, such as gym visits and trainer sessions."',
           'Founder approves wording; Marketing owns it. No legal or finance review.'),
 'KD-15': ('The app has email and Google sign-up. A PIN and SMS-code identity (Identity V2) is deployed with its switches off. Profile phone and email are read-only and change only through a verification step ("Use a different number / email").',
           'Which sign-in and recovery methods are switched on for customers in production, and when Identity V2 goes live.',
           'The app holds both sets of screens; a customer sees one depending on production switches that were not read in this work (no production access is used).',
           'None directly. A wrong recovery answer creates support load and locked-out customers.',
           'Recovery questions are urgent for the person asking; a wrong step loses them.',
           'A (recommended): Product states the live methods. Wording then follows the live flow. If Identity V2 is OFF: (7) "FitFlex does not use a PIN for your account today. Sign in with your email or with Google." (8)/(9) "Open your profile, tap Use a different number (or email) and verify the new one." If ON: wording from the PIN reset screens, to be drafted then.',
           'Product owner confirms the production switches in writing. No legal or finance review.'),
 'KD-16': ('"Verified" is shown in the app today. The gym directory and claiming are built with their switches off; business acceptance has not started. A gym\'s own passes are live (portal switch on since 23 Nov 2026).',
           'When the directory opens; the public meaning of each badge; whether members may suggest a gym and what happens to a suggestion; who creates and who reviews a gym\'s own pass.',
           'Today every gym a member sees is a FitFlex gym; no listed-only gym is shown. Owners create their own passes in the portal.',
           'A "listed" gym that looks like a partner makes members expect their pass to work there. A public "suggest a gym" promise creates a sales follow-up duty.',
           'Clear labels prevent a wasted trip to a gym that does not accept the pass.',
           'B (recommended). (27) "A Verified label shows that FitFlex has verified the gym." can be written now. (25) only when the directory is on: "A partner gym accepts FitFlex passes and check-in. A listed gym is shown for information only." (26) option 1 "Tell us through Contact support in the app." / option 2 "Not at the moment." (50) needs the owner-side steps from Partnerships.',
           'Partnerships approves; the directory wording waits for its business acceptance. No legal or finance review.'),
 'KD-18': ('The app has a Contact support action and a WhatsApp contact on the account-deletion screen. Support is the only product area confirmed for Flexi. Flexi\'s own reply already says it has not opened a case.',
           'The official channel list, the hours, whether a response time is promised, and how a member reports a gym.',
           'Contact support opens the support destination; there is no in-app ticket status.',
           'Stated hours and response times are a service commitment the operation must keep.',
           'Nearly every drafted answer ends at support. A vague destination is the weakest point of the whole knowledge base.',
           'A (recommended): Operations supplies channels and hours. Until then, B: (93) "Tap Contact support in the app." (94) no hours stated: "Send your message at any time through Contact support in the app." (95) "Tell us through Contact support in the app and include the gym\'s name and the date of your visit." (90) "Check your internet connection and try again. If the app still does not open, update it from your app store." None of these is approved.',
           'Operations lead approves. If a response time is stated, the founder approves it.'),
 'KD-03': ('Registration and verification (KYC) for gyms, trainers and vendors are live in the app and portal. The app says "FitFlex approves partners once their verification is complete". Partner terms and KYC texts are drafts not yet sent to counsel.',
           'Whether Flexi may describe the joining steps before the terms are signed off, and how much of the document list to state.',
           'A partner registers, completes verification by uploading documents (a clear photo or PDF, up to 10 MB), and is approved by FitFlex staff. Self-service gym-owner and trainer registration are open.',
           'This is the partner-acquisition path: every blocked answer here is a gym, trainer or vendor who asked how to join and was not told. Stating document requirements wrongly delays onboarding.',
           'A prospective partner gets a clear first step instead of "I don\'t have that information".',
           'A (recommended): steps only, no terms. (44) "Register as a gym owner in the FitFlex app or partner portal, then complete verification. FitFlex approves partners once their verification is complete." (45) "The verification screen lists the documents your gym needs. Each one is a clear photo or PDF." (56)/(59) the same pattern for trainers and vendors. No fee, commission, payout or approval time is mentioned.',
           'Partnerships approves the steps. Counsel must sign off anything that describes terms, KYC purpose or data use.'),
 'KD-17': ('A member\'s QR code refreshes every 60 seconds. An expired code is refused. Scanning needs the camera permission. Browser check-in is switched on in production (since 14 Nov 2026). The app needs a connection to reach FitFlex. No real gym run has been done.',
           'The approved wording per refusal reason, and the procedure when a visit is missing: who corrects it, what the member shows, any time limit.',
           'Check-in is confirmed by the server; a suspended account is refused at the gate; a logged visit can have activity added within 48 hours, but a missing check-in cannot be added by a member.',
           'A wrongly counted or uncounted visit changes what a gym is paid. Any remedy wording touches settlement.',
           'These are asked at the gym door, with a queue behind. A wrong answer is visible to the gym\'s staff.',
           'A (recommended): one real gym session, then approve wording. Factual parts that can be drafted now and stay unapproved: (30) "Raise your screen brightness and hold the code steady. Your code refreshes every 60 seconds, so reopen Show my QR if it has been open for a while. If scanning needs your camera, allow the camera for FitFlex in your settings." (31) "No. Check-in needs an internet connection." (pending confirmation of offline behaviour) (32)/(34)/(33) wait for the gym run and the missing-visit procedure.',
           'Operations approves after the gym run. Finance reviews anything about correcting a visit.'),
 'KD-08': ('Pass tiers, visit counts and prices are stored settings shown in the app. A gym\'s own pass is shown separately from the FitFlex pass.',
           'Whether tiers, prices and visit numbers are final; whether Flexi describes tiers without numbers.',
           'The app shows the current price and gyms for each pass before payment.',
           'A number written into an article goes stale at the next price change and becomes a claim a customer can hold FitFlex to.',
           'Members want a price. Sending them to the pass screen is correct but less satisfying than a number.',
           'A (recommended): "FitFlex has several passes. The app shows the price, the number of visits and the gyms for each one before you pay."',
           'Founder and Commercial. Finance confirms the figures are final before any number is ever written.'),
 'KD-09': ('One payment provider (AzamPay) is integrated and is in its test environment. Flexi\'s own check reports "not a live payment service". Shop orders have a receipt to copy or download.',
           'When live collection starts; which methods Flexi may name; what counts as a receipt.',
           'Payments in the released app run against the provider\'s sandbox. No instrument is named to customers by Flexi.',
           'Naming a payment method that cannot take money is a false promise and a reputational risk with the provider.',
           'Members cannot be told how to pay until this is live.',
           'A (recommended): say nothing until live collection is on. Then: "You can pay with the methods shown on the payment screen."',
           'Founder and Finance; counsel for receipts (fiscal questions Q-37 to Q-49 are with counsel).'),
 'KD-04': ('A member can ask for a pass refund for a double payment or a pass that never activated, and sees the request status. Refunds are paid by hand. No time is stated anywhere.',
           'The written policy: eligibility, how to ask, a target time, the double-charge procedure.',
           'The app says an approved refund goes to the account the member paid from.',
           'A refund promise is a liability. A stated time that Finance cannot keep by hand becomes a complaint.',
           'A member who was charged twice needs one clear instruction: do not pay again, and how to ask.',
           'B as a stop-gap (recommended until A exists): "If you were charged twice, or paid and your pass did not start, open the payment in the app and ask for a refund. Do not pay again." No time and no eligibility list.',
           'Founder and Finance; legal review of the policy.'),
 'KD-10': ('Weekly statements exist for trainers and vendors, monthly for gyms. Payouts are made by hand. The gym settlement job is in shadow mode.',
           'The payout cycle Finance can keep; how a statement is explained.',
           'The app wording says "FitFlex pays you each week", which is ahead of the manual operation.',
           'A payout date said by an assistant will be quoted back by partners. Partner trust depends on it being kept.',
           'Partners ask this first. "Read your statement" is a weak answer but a true one.',
           'B (recommended): "Your statement shows what you earned in the period and how it was calculated. Open it from your dashboard." No payment date.',
           'Founder, Finance and Partnerships. Consider softening the in-app "each week" wording.'),
 'KD-11': ('Commission rates are stored per agreement. The knowledge rules never serve partner-confidential content.',
           'Whether any general sentence about fees may be said.',
           'Not shown to anyone but the partner concerned.',
           'Any figure leaks a negotiated position.',
           'A partner is referred to their agreement; no confirmation that a rate exists for anyone else.',
           'A (recommended): "Your agreement sets out your terms. Please speak to your FitFlex contact."',
           'Founder and Finance; legal review.'),
 'KD-01': ('Privacy texts are drafts not yet sent to counsel. The app has "What your sponsor can see" and sharing settings. Sharing is on by default (owner decision, 19 Oct 2026).',
           'Everything Flexi says about data: collection, sharing, employer visibility (ruling A-02), rights, deletion.',
           'The sponsor-visibility page lists what an organisation sees and does not see.',
           'A privacy statement by an assistant is a representation to a data subject.',
           'People asking about privacy need a precise pointer, not a summary.',
           'B (recommended): "You can read how FitFlex uses your information in the privacy policy in the app."',
           'Counsel and the founder. Enhanced approval for every privacy article.'),
 'KD-02': ('Terms are shown at sign-up; the texts are drafts pending counsel.', 'How changes to the terms are announced (a commitment).', 'Terms are accepted in the app.', 'A stated notice method binds the company.', 'A pointer is enough for almost everyone.',
           'A (recommended): "The terms are in the app."', 'Counsel.'),
 'KD-05': ('A cancelled session refunds the member in full; a no-show marked by the trainer is paid as booked.', 'The cancellation window (a 24-hour rule is recorded as "to confirm").', 'As in the first column; no window is stated in the app.', 'A window changes trainer income and member refunds.', 'Members and trainers both need the same rule.',
           'A (recommended), once confirmed in writing: wording follows the confirmed rule.', 'Product and Partnerships; Finance.'),
 'KD-06': ('Ordering, pickup, home delivery and tracking exist. Readiness is recorded as conditional (manual payments).', 'Whether the shop is open to customers; delivery, returns and cancellation policies.', 'Orders reach a vendor once payment is confirmed.', 'Returns are a legal and cash matter.', 'Order tracking is already drafted; policy questions go to support.',
           'B (recommended): how-it-works only; policy questions get the support reply.', 'Commercial; counsel for returns.'),
 'KD-07': ('Events and registration are switched on; event payments run in the provider\'s test environment.', 'Whether events are open to the public; who owns the refund promise.', 'Each event is run by an organizer.', 'Owning event refunds puts the cost on FitFlex.', 'Runners ask about refunds before they register.',
           'A (recommended): "Refund terms are set by the event organizer and shown on the event."', 'Events lead; Finance.'),
 'KD-12': ('Rewards is built and switched off everywhere. Flexi classifies it as disabled.', 'Launch date; what may be said before.', 'Nothing is shown to customers.', 'Pre-announcing creates expectation.', 'Flexi already answers that it is not available.',
           'A (recommended): no change.', 'Product; Finance; counsel for the terms.'),
 'KD-13': ('Insurance is being explored; nothing is built for customers.', 'Whether it may be mentioned at all.', 'None.', 'Describing a regulated product that does not exist.', 'None today.', 'A (recommended): Flexi says nothing.', 'Founder; counsel.'),
 'KD-19': ('Step counting reads the phone\'s own counter once switched on. Push is on in production for Android; iPhone push is not confirmed. Neither has had a real-device check.', 'Nothing commercial: this needs device checks, then wording.', 'As in the first column.', 'None.', 'Generic "check permissions" answers help some people and frustrate others.',
           'A (recommended): device checks first.', 'Product and Operations.'),
}
DEPS = [
 ('Counsel sign-off of partner terms and KYC texts', 'KD-03', 'Wave 1', 'Blocks anything beyond "the steps". Legal pack prepared 18 Oct 2026, not yet sent to counsel.'),
 ('Member\'s permission when a place or a contact is given for someone else', 'KD-16, drafted `event-transfer`', 'Wave 1 / batch 1', 'Consent wording should be seen by privacy/legal before approval.'),
 ('Camera permission wording at check-in', 'KD-17', 'Wave 1', 'Low risk: the app\'s own permission text is reused.'),
 ('What a support conversation records, and the WhatsApp channel', 'KD-18', 'Wave 1', 'Naming WhatsApp as a support channel sends personal data to a third party; privacy text must cover it.'),
 ('Changing a phone number or email (identity verification)', 'KD-15', 'Wave 1', 'Account-takeover risk: wording must not suggest support can change contact details on request.'),
 ('Fiscal receipts (Q-37 to Q-49)', 'KD-09', 'Wave 2', 'With counsel.'),
 ('Refund policy', 'KD-04', 'Wave 2', 'Consumer-law review before any eligibility or timing is stated.'),
 ('Privacy policy, employer visibility (A-02), rights, deletion', 'KD-01', 'Wave 3', 'Draft, pending Tanzanian counsel. No compliance claim is made by this work.'),
 ('Terms of service', 'KD-02', 'Wave 3', 'Draft, pending counsel.'),
 ('Location and activity data in drafted `record-activity`', 'batch 1', 'batch 1', 'Marked for enhanced privacy approval in the revised review pack.'),
]
def keys(d): return [(n, INV[n]['articleKey'], n in d[3]) for n in sorted(d[2] + d[3])]
BYID = {d[0]: d for d in D}
assert sorted(sum(WAVES.values(), [])) == sorted(BYID) == sorted(S)
count = lambda w: sum(len(BYID[k][2]) + len(BYID[k][3]) for k in WAVES[w])
assert [count(1), count(2), count(3)] == [24, 20, 25], [count(1), count(2), count(3)]

o = ["# Flexi · AI-2D2 owner decision sheets\n",
     "Prepared 2026-12-27. **Every decision below is open. This document approves nothing: each recommendation and each line of wording is a proposal for the owner.**\n",
     "The 69 blocked questions wait for 19 decisions. They are grouped into three waves by what kind of decision they need.\n",
     "| Wave | Decisions | Blocked questions | Why this order |\n|---|---|---:|---|"]
for w in (1, 2, 3): o.append(f"| {w} | {', '.join(WAVES[w])} | {count(w)} | {WAVE_WHY[w]} |")
o += ["\nEach sheet separates **what inspection of the product has already established** from **what only the owner can decide**. Questions that existing documentation already answers are not asked again.\n",
      "## Privacy and legal dependencies (started alongside Wave 1)\n", "| Dependency | Decision | Wave | Status |\n|---|---|---|---|"]
o += [f"| {a} | {b} | {c} | {e} |" for a, b, c, e in DEPS]
o.append("\nLegal texts are drafts pending Tanzanian counsel. Nothing in this document is a statement of legal compliance.\n")
for w in (1, 2, 3):
    o.append(f"\n# Wave {w}\n")
    for k in WAVES[w]:
        d, s = BYID[k], S[k]
        ks = ', '.join(f"{n} `{key}`" + (' (returned to blocked)' if ret else '') for n, key, ret in keys(d))
        o += [f"\n## {k} · {d[1]}\n",
              f"| | |\n|---|---|\n| Decision ID | {k} (Wave {w}) |\n| Business question | {d[1]} |\n| Current verified evidence | {d[4]} |\n| Established by inspection (not asked again) | {s[0]} |\n| Needs an owner decision | {s[1]} |\n| Relevant application behaviour | {s[2]} |\n| Conflicting information | {d[5]} |\n| Available options | {'<br>'.join(d[6])} |\n| Recommended option | {d[7]} |\n| Commercial consequences | {s[3]} |\n| Customer experience consequences | {s[4]} |\n| Proposed customer-facing wording | {s[5]} |\n| Affected FAQ keys ({len(d[2]) + len(d[3])}) | {ks} |\n| Required approval | {s[6]} |\n| Business sensitivity | {d[9]} · legal/finance: {d[10]} |\n| Decision status | **Open** |\n| Decision (owner to complete) | ☐ A ☐ B ☐ C ☐ Other: |"]
OUT = {'docs/ai/flexi-ai2d2-decision-sheets-2026-12-27.md': '\n'.join(o).rstrip() + '\n'}

# ── Wave 1 knowledge preparation ─────────────────────────────────────────────
# number -> (evidence level, proposed wording by option [(label, text)], evidence, what is still missing)
SUFF, PART, NONE = 'Evidence sufficient for a proposed draft', 'Partly evidenced: factual part drafted, the rest waits', 'Evidence not sufficient: option wording only'
W1 = {
 2: (NONE, [('If the owner names Tanzania only', 'FitFlex operates in Tanzania. The app shows the gyms available near you.'), ('If the owner approves a city list', 'FitFlex is available in [approved list]. The app shows the gyms available near you.')], 'Project context: Tanzania. No approved city list exists.', 'The approved list of places (KD-14).'),
 4: (PART, [('Proposed', 'A gym membership is for one gym. A FitFlex pass lets you visit the partner gyms that accept it, without joining each one. Nothing renews by itself: you pay again when you are ready.')], 'passGyms.sheetTitle, pass.state.endingSoon; drafted article what-is-a-pass.', 'The founder\'s approval of this as the public comparison (KD-14). It makes no price comparison.'),
 5: (PART, [('If iPhone is not mentioned before release (recommended)', 'FitFlex is on Google Play for Android phones.'), ('If the owner wants iPhone mentioned', 'FitFlex is on Google Play for Android phones. The iPhone app is not released yet.')], 'Play release 1.0.5 live 7 Dec 2026; iOS on TestFlight only.', 'Whether to mention iPhone; the public store link to use (KD-14).'),
 81: (PART, [('Proposed', 'Organisations such as employers, insurers and clubs can give their people wellness benefits through FitFlex, for example gym visits and trainer sessions. People use a benefit automatically when they check in or finish a session.')], 'benefits.empty.body, benefits.intro; B2B programmes live.', 'Approved public B2B wording and who a company should contact (KD-14). No price is stated.'),
 7: (NONE, [('If PIN sign-in is switched off in production', 'FitFlex does not use a PIN for your account today. Sign in with your email address or with Google.'), ('If PIN sign-in is switched on', 'On the sign-in screen tap Forgot PIN? Reset and follow the steps. Your PIN must be 4 digits.')], 'auth.forgotPin, auth.pinExactlyFour exist in the app; Identity V2 is deployed switched off.', 'Which flow is live (KD-15). The two options contradict each other, so nothing can be drafted as one answer.'),
 8: (PART, [('Proposed', 'Open the verification screen in your profile, tap Use a different number and verify the new number with the code we send you. Your number changes only after you verify it.')], 'verify.changePhone, verify.intro; profile phone is read-only (member-profile merge).', 'Confirmation that this is the only approved route, and what support may do if the old number is lost (KD-15).'),
 9: (PART, [('Proposed', 'Open the verification screen in your profile, tap Use a different email and verify the new address. Your email changes only after you verify it.')], 'verify.changeEmail, verify.intro.', 'As for the phone number (KD-15).'),
 25: (NONE, [('When the directory is switched on', 'A partner gym accepts FitFlex passes and check-in. A listed gym is shown for information only: you cannot use a FitFlex pass or check in there.')], 'Register note: "Directory-only gyms are not partners: no pass use, no check-in". Directory is switched off.', 'Directory business acceptance (KD-16). Not applicable to customers today.'),
 26: (NONE, [('If suggestions are accepted', 'Tell us through Contact support in the app, with the gym\'s name and area. We cannot promise that a gym will join.'), ('If not', 'Not at the moment. The app shows every gym you can visit with FitFlex.')], 'None.', 'Whether FitFlex takes suggestions and who follows them up (KD-16).'),
 27: (PART, [('Proposed (Verified only)', 'A Verified label shows that FitFlex has verified the gym.')], 'gym.verified, gym.unverified.', 'The meaning of any other badge, and what "verified" covers, in Partnerships\' words (KD-16).'),
 50: (NONE, [('Outline only', 'Create your gym\'s own passes from your gym\'s tools. [Steps to be supplied by Partnerships.]')], 'Gym custom passes are live; the owner-side steps were not verified in this work.', 'The steps, who may create a pass, and whether FitFlex reviews it (KD-16).'),
 90: (PART, [('Proposed', 'Check your internet connection and try again. If the app says it can\'t reach FitFlex, it could not load your account: connect to the internet and tap Try again. If it still does not open, tap Contact support.')], 'startup.offline.title, startup.offline.body, error.network.', 'The first plan lists no approved source for this question. Operations to confirm the steps and whether "update the app" should be added (KD-18).'),
 93: (PART, [('Until channels are approved', 'Tap Contact support in the app.'), ('When Operations supplies them', 'Tap Contact support in the app, or reach us on [approved channels].')], 'member.contactSupport; support is the only confirmed product area.', 'The approved channel list (KD-18).'),
 94: (NONE, [('If hours are approved', 'Support is available [approved hours]. You can send a message at any time.'), ('If no hours are stated', 'You can send a message through Contact support in the app at any time.')], 'None: no hours exist in writing.', 'Support hours and whether a response time is promised (KD-18).'),
 95: (NONE, [('Outline', 'Tell us through Contact support in the app. Include the gym\'s name and the date of your visit.')], 'member.contactSupport only.', 'The approved reporting route and what the member is told happens next (KD-18).'),
 44: (PART, [('Proposed (steps only)', 'Register as a gym owner in the FitFlex app, add your gym\'s details, then complete verification. FitFlex approves partners once their verification is complete.')], 'ownerReg.title, kyc.title, kyc.pending.hint.', 'Counsel-approved partner terms; whether to state any commercial terms (KD-03). None are stated.'),
 45: (PART, [('Proposed', 'The verification screen in the app lists the documents your gym needs. Add each one as a clear photo or PDF, up to 10 MB, with all corners visible. If FitFlex cannot accept a document, the app asks you to add it again.')], 'kyc.doc.fileHint, kyc.doc.rejected, kyc.pending.cta.', 'Whether Flexi may list the documents by name, and the KYC purpose text (counsel) (KD-03).'),
 56: (PART, [('Proposed (steps only)', 'Register as a personal trainer in the FitFlex app, complete your profile and verification, including your personal trainer certificate. FitFlex approves trainers once their verification is complete.')], 'trainerReg.title, kyc.doc.intro.certification, kyc.pending.hint.', 'Trainer terms (counsel) (KD-03).'),
 59: (PART, [('Proposed (steps only)', 'Register as a fitness vendor in the FitFlex app and complete verification. FitFlex approves vendors once their verification is complete. You can then add your products.')], 'role.vendorBody, kyc.pending.hint, vendor.addProduct.', 'Vendor terms and commission wording (counsel, Commercial) (KD-03).'),
 30: (PART, [('Proposed (factual part)', 'Hold the code steady and raise your screen brightness. Your QR code refreshes every 60 seconds, so reopen Show my QR if it has been open for a while. If you are scanning the gym\'s code, allow the camera for FitFlex in your settings. If it still does not work, ask reception to check you in.')], 'home.qr.refreshes, error.reason.qrExpired, memberScan.camera.denied, ownerScan.camera.error ("check members in from the Members list").', 'A real gym run to confirm the steps in practice (KD-17).'),
 31: (NONE, [('If check-in always needs a connection', 'No. Check-in needs an internet connection on your phone or at reception.'), ('If reception can check a member in while the member is offline', 'Your phone does not need internet if reception scans your code, but [to be confirmed].')], 'error.network; the QR code refreshes from the server. Offline behaviour was not tested on a device.', 'Confirmed behaviour (KD-17).'),
 32: (NONE, [('When confirmed by a gym run', 'Yes. Scan the gym\'s QR code with your phone\'s camera to open the gym\'s page, sign in and check in from the browser.')], 'Browser check-in is switched on in production; a real gym QR run has not been done.', 'The gym run, and whether this is promoted to members (KD-17).'),
 34: (NONE, [('Outline', 'The app shows the reason. [One approved sentence per reason to be supplied.] If you think it is a mistake, ask reception or tap Contact support.')], 'Refusal reasons exist in code; a suspended account is refused at the gate.', 'Approved customer wording per reason (KD-17). Some reasons (suspension) are sensitive and must not be explained by Flexi.'),
 33: (NONE, [('If the gym corrects it', 'Ask reception to check you in before you leave. A visit cannot be added later from the app.'), ('If FitFlex support corrects it', 'Tap Contact support in the app and give the gym\'s name and the date and time of your visit.')], 'A member cannot add a missing check-in; the 48-hour window is for logging activity on a recorded visit.', 'Who corrects a missing visit, what the member shows, any time limit (KD-17). Finance to review: it changes what a gym is paid.'),
}
w1_numbers = sorted(n for k in WAVES[1] for n in BYID[k][2] + BYID[k][3])
assert sorted(W1) == w1_numbers and len(W1) == 24
kd_of = {n: k for k in WAVES[1] for n in BYID[k][2] + BYID[k][3]}
tally = {lvl: sum(1 for v in W1.values() if v[0] == lvl) for lvl in (SUFF, PART, NONE)}
m = ["# Flexi · Wave 1 knowledge preparation (24 questions)\n",
     "Prepared 2026-12-27. **All 24 questions stay blocked.** Wording below is prepared so that a decision can be turned into a draft quickly; it is not a draft article, it is not in the knowledge base, and it is not approved. Where more than one realistic decision exists, wording is given for each and none is treated as policy.\n",
     "| Evidence | Questions |\n|---|---:|", f"| {SUFF} | {tally[SUFF]} |", f"| {PART} | {tally[PART]} |", f"| {NONE} | {tally[NONE]} |", "| Moved from blocked to ready | 0 |\n",
     f"**Coverage.** 31 of 100 questions have a proposed draft. If every Wave 1 decision were made, up to 24 more could be drafted (55 of 100). That is a ceiling, not a target: {tally[NONE]} of the 24 have no sufficient evidence today and depend entirely on a decision or a real gym run. No question was moved to ready because wording exists.\n",
     "No Kiswahili is written here. Translation waits for approved English and a human translator.\n"]
recs = []
for k in WAVES[1]:
    m.append(f"\n## {k} · {BYID[k][1]}\n")
    for n in sorted(BYID[k][2] + BYID[k][3]):
        i, (lvl, opts, ev, miss) = INV[n], W1[n]
        m += [f"\n### {n} · `{i['articleKey']}` · {i['question']}\n", f"{i['categoryKey']} · audience: {i['audience']} · **Status: blocked** · {lvl}\n"]
        for label, text in opts: m.append(f"**{label}**\n\n> {text}\n")
        m += [f"**Evidence**: {ev}\n", f"**Still missing**: {miss}\n"]
        recs.append({'number': n, 'articleKey': i['articleKey'], 'decision': k, 'status': 'blocked', 'evidence': lvl, 'options': [{'label': a, 'wording': b} for a, b in opts], 'evidenceRefs': ev, 'missing': miss, 'approved': False})
OUT['docs/ai/knowledge-drafts/flexi-knowledge-wave-1-preparation.md'] = '\n'.join(m).rstrip() + '\n'
OUT['docs/ai/knowledge-drafts/flexi-knowledge-wave-1-preparation.json'] = json.dumps({'note': 'Generated by scripts/assistant/build-ai2d2-decision-sheets.py. Preparation only: every question is blocked and no wording is approved. Not an import file.', 'counts': {'questions': 24, 'blocked': 24, 'movedToReady': 0, 'evidenceSufficient': tally[SUFF], 'partlyEvidenced': tally[PART], 'optionWordingOnly': tally[NONE]}, 'questions': recs}, indent=1, ensure_ascii=False) + '\n'

stale = 0
for rel, text in OUT.items():
    p = os.path.join(ROOT, rel)
    if '--check' in sys.argv:
        if not os.path.exists(p) or open(p).read() != text: stale += 1; print('stale:', rel, file=sys.stderr)
    else: open(p, 'w').write(text); print(rel)
sys.exit(1 if stale else 0)
