#!/usr/bin/env python3
"""Flexi AI-2D2 · revision 1 of the batch-1 proposed drafts.

Reads the batch-1 export (the ORIGINAL wording, never edited here) and writes:
  docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1.json   same shape as the export; importable with --file
  docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1-review-pack.md   original / proposed / reason / source / approval
Every revised answer is a PROPOSAL. Nothing here approves, publishes or translates anything.
Run: python3 scripts/assistant/build-knowledge-revision.py   (--check compares only)
"""
import json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = 'docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1.json'
OUT_JSON = 'docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1.json'
OUT_MD = 'docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1-review-pack.md'

STD = 'Business owner approval by a second person; Kiswahili from a native speaker.'
COMM = 'ENHANCED · commercial: business owner plus a named commercial approver; product must be confirmed in the register; Kiswahili from a native speaker.'
PAY = 'ENHANCED · payments (KB-06): Finance plus a second approver; payment product must be confirmed; Kiswahili from a native speaker.'
PRIV = 'ENHANCED · privacy: business owner plus privacy/legal sign-off (texts are draft pending Tanzanian counsel); Kiswahili from a native speaker.'

# key -> (new answer or None, reason, supporting source, remaining approval, extra note or None)
R = {
 'what-is-fitflex': (
  "FitFlex Africa is a fitness and wellness platform in Tanzania that brings gyms, personal trainers, fitness shops, challenges and workplace wellness together in one app.\nMembers use it to find gyms, check in with a QR code, book personal trainers, buy fitness products and record their activity. Gym owners, personal trainers and fitness vendors use it to offer their services and manage their work. Employers and other organisations can give their people wellness benefits through it.\nThe app shows what is available to you.",
  'Brief §5.1: describe FitFlex Africa as one connected fitness and wellness ecosystem, not a list of features. The last sentence avoids an unconditional claim: 24 of 25 product areas are not yet confirmed for Flexi.',
  'canon/00-master-brain/vision-mission.md (Vision: "digital fitness ecosystem … connecting members, gym owners, trainers, vendors, and employers"); app wording role.memberBody, role.ownerBody, role.trainerBody, role.vendorBody, benefits.empty.body, challenge.join.',
  COMM, 'Company positioning statement: the founder should approve the first sentence word for word.'),
 'who-fitflex-is-for': (
  "FitFlex is for gym members, gym owners, personal trainers and fitness vendors, and for organisations that give their people wellness benefits.\nGym members find gyms, book trainers and shop for gear. Gym owners manage their gym and connect with members. Personal trainers offer their services and manage their clients. Fitness vendors sell health gear and supplements. An employer, insurer or club can give its people benefits through FitFlex.",
  'The original said "four kinds of people" and then named a fifth. The direct answer now comes first and counts nothing.',
  'App wording role.member, role.owner, role.trainer, role.vendor and their body lines; benefits.empty.body ("your employer, insurer or club").',
  STD, None),
 'create-account': (None, 'No change. The answer is direct, follows the released sign-up screens and already says that mobile-number-only sign-up is not available.', 'auth.signUp, auth.continueWithGoogle, auth.verifyEmailBody, auth.phoneSignUpUnavailable.', STD, None),
 'verification-code-not-received': (None, 'No change. It promises no delivery time and ends with the support step.', 'auth.verifyEmailResend, verify.resend, verify.errExpired, verify.errTooMany, verify.errWait.', STD, None),
 'change-language': (None, 'No change.', 'lang.switchToSwahili, lang.switchToEnglish, lang.title.', STD, None),
 'what-is-a-pass': (
  "A FitFlex pass lets you visit partner gyms that accept it without joining each gym separately.\nA pass has a number of visits and an end date; your pass shows how many visits you have left and the date it ends. There are several passes, and a higher pass includes the gyms of the passes below it. Nothing renews by itself: you pay again when you are ready.\nBefore you pay, the app shows the price of each pass and the gyms you can visit with it.",
  'Brief §5.2 and §5.4: "gyms in the FitFlex network" read as every gym in the app. Only gyms that accept the pass are included, and the app lists them per pass. Validity (visits and end date) is stated plainly. No price or visit number is quoted.',
  'passGyms.sheetTitle ("gyms you can visit"), passGyms.note, pass.state.usedOf, pass.state.endsOn, pass.state.endingSoon ("Nothing renews by itself; pay when you are ready").',
  COMM, 'Gyms can also sell their own plans in the app (renewal.nextGymPlan). That is a separate product and is deliberately not described here.'),
 'upgrade-pass': (
  "Open your pass in the app, choose a higher plan and pay the difference shown.\nYou pay only the difference. Your new plan ends on the same date as your current plan, and the visits you have already used still count. The upgrade starts once your payment is confirmed.\nYou can upgrade only while your current plan is running. If it ends soon, you can also wait and choose the higher plan when you pay again. If you are already on the highest plan, there is nothing to upgrade to.",
  'Brief §5.5 (verify pass upgrades). Two verified limits were missing: an ended plan cannot be upgraded, and the highest plan has no upgrade.',
  'upgrade.explain, upgrade.late, upgrade.highest, upgrade.submitted; backend: pass upgrade in place (functions#148) and refusal of an upgrade on an ended plan (functions#384).',
  COMM, None),
 'renew-pass': (None, 'No change. Automatic renewal was checked (§5.5): there is none. The app says "Nothing renews by itself" and no recurring payment exists in the payment code.', 'pass.state.endingSoon, pass.state.payAgain, renewal.nextPass.', COMM, None),
 'pass-expiry': (
  "Your pass stops on the end date shown on it. Nothing renews by itself and no payment is taken automatically.\nIf you use all the visits on your pass before that date, the app shows that no visits are left. To keep visiting gyms with FitFlex, choose a pass and pay again.",
  'Brief §5.5 (validity): a pass can also run out of visits before its end date; the original mentioned only the date.',
  'pass.state.ended, pass.state.noVisits ("No visits left on this pass"), pass.state.lowVisitsHint, pass.state.payAgain.',
  COMM, None),
 'pass-pending': (None, 'No change. It already separates "being confirmed" from "money has left your account" and tells nobody to pay twice.', 'pass.state.pending, pass.state.viewPayment, member.paymentPendingBody, momo.endedBody.', PAY, None),
 'find-gym': (
  "Open the gyms list in the app and search by the name of the gym or the area you are in. Open a gym to see its details. A Verified label shows that FitFlex has verified the gym.\nTo see which gyms you can visit with a FitFlex pass, open a pass and tap View gyms.",
  'Brief §5.2: finding a gym in the list is not the same as being able to use a pass there. The added sentence points to the per-pass list, which is the verified source for participating gyms.',
  'member.searchGyms, gym.verified, gym.unverified, passGyms.view.',
  STD, 'Directory-only gyms: the gym directory is built and switched off (flag off, business UAT not started), so the app does not show listed-only gyms today and this article does not mention them. Wording to add when the directory is switched on, for the owner to decide then: "Some gyms are listed for information only and do not accept FitFlex passes yet; the gym page says so."'),
 'gyms-for-my-tier': (
  "Open your pass, or a pass you are thinking of buying, and tap View gyms. The list shows the gyms you can visit with that pass. Only active gyms are listed, and a higher pass includes the gyms of the passes below it. If the list is empty, there are no active gyms for that pass yet.",
  'Adds the empty case the app itself shows, so nobody is told a pass has gyms when its list is empty.',
  'passGyms.view, passGyms.sheetTitle, passGyms.note, passGyms.none.',
  STD, None),
 'gym-reviews': (None, 'No change.', 'reviews.gymHint, reviews.write, reviews.deleteConfirmBody, username.visibility.', STD, None),
 'checkin-how': (
  "Show your FitFlex QR code at reception, or scan the QR code at the gym entrance.\n1. Open Gym check-in in the app.\n2. Tap Show my QR and let reception scan it, or tap Scan gym QR and point your camera at the code at the entrance.\n3. The app confirms that you are checked in.\nIf you have just paid for a pass, your QR code unlocks as soon as the payment is confirmed. To scan, the app needs permission to use your camera.",
  'A common first-visit case was missing: the QR code is locked while a pass payment is still being confirmed.',
  'checkin.body, checkin.showQr, checkin.scan, checkin.done, pass.state.pending, memberScan.camera.denied.',
  STD, 'Check-in rules are a protected area (CONTRIBUTING.md): Operations should confirm this wording against the live check-in gate.'),
 'payment-failed': (
  "What to do depends on what the app shows.\n- Payment did not go through: the app tells you no money was taken. You can try again.\n- The payment request has ended: it was not approved on your phone, or it timed out. You can send the request again.\n- Still waiting: do not start a second payment. If you approved it, your plan updates shortly.\n- We received your payment: it needs a check by our team. You do not need to pay again.\nIf money has already left your account and the app does not show the payment, do not pay again: tap Contact support in the app.",
  'Brief §5.7: the original mixed a failed payment with one that is pending, unknown or already deducted. Each state now has its own line, in the app\'s own words, and only the two states where the app itself offers a retry say so.',
  'momo.failedTitle + momo.failedBody ("No money was taken"), momo.endedTitle + momo.endedBody, momo.slowTitle + momo.slowBody, momo.heldTitle + momo.heldBody, member.contactSupport.',
  PAY, 'AzamPay is still in sandbox and payouts are by hand; no refund time is stated anywhere in this article, on purpose.'),
 'payment-pending': (
  "It means the payment has not been confirmed yet. Do not start a second payment.\n- If you were asked to approve the payment on your phone, approve it there; the page in the app updates by itself.\n- If the app says it is still waiting and you have approved the payment, your plan updates shortly. You can close the page.\n- If the app says we received your payment and it needs a check by our team, you do not need to pay again.\nIf money has left your account and nothing changes, do not pay again: tap Contact support in the app.",
  'Brief §5.7 and §4.3: the instruction not to pay twice now comes straight after the direct answer, and the "still waiting" state the app shows is covered. No time is promised.',
  'momo.waitingBody, momo.slowBody, momo.heldBody, payment.status.pending, momo.endedBody.',
  PAY, None),
 'owner-add-staff': (
  "Open Manage staff and tap Add staff. Enter the person's details, create a 4-digit login PIN for them, and choose which owner features they can access.\nA staff member can use only the features you choose. You can change what they can access, or remove them, at any time from the same screen.",
  'Brief §5.8: the answer now says that access is limited to what the owner grants, and names the PIN step the screen requires. It does not list individual permissions, which change with the product.',
  'staff.title, staff.addStaff, staff.pin, staff.pinRequired, staff.permissions, staff.permissionsHint ("Choose which owner features this staff member can access"), staff.editStaff, staff.removeStaff.',
  STD, 'Audience is gym owners only. Staff members asking what they may do should be told to ask the gym owner, not given a list.'),
 'owner-checkins': (None, 'No change. Member names on check-ins are behind a flag that is not released, and the draft correctly does not promise them.', 'owner.checkins, owner.todayCheckins, owner.monthCheckins, owner.recentCheckins, owner.directVisits, owner.fitflexVisits, ownerScan.title.', STD, None),
 'owner-photos': (None, 'No change. The wording is the screen\'s own note.', 'partnerMedia.title, partnerMedia.reviewNote.', STD, 'The photo shows on the partner\'s own home only; it is not shown to members yet. The draft says "your home" and nothing wider.'),
 'find-trainer': (None, 'No change.', 'member.findTrainer, member.searchTrainers, member.trainersAtGym.', STD, None),
 'book-trainer': (
  "Open the trainer and tap Book a session.\n1. Pick the time slots you want.\n2. Check the booking summary and confirm.\n3. Pay.\nUntil your payment is confirmed the booking shows as requested; your sessions are confirmed once the payment is confirmed. If a slot was just taken by someone else, pick another one. A trainer who has not set a session price yet cannot be booked.",
  'Brief §5.5 (booking confirmation): the original said "you and the trainer are told", which the cited wording does not support. The verified two-step state (requested, then confirmed on payment) is stated instead.',
  'member.bookSession, member.bookSlots, member.bookingSummary, member.confirmBooking, member.bookingRequested ("Booking requested. Your sessions are confirmed once the payment is approved."), member.bookingConfirmed, member.slotAlreadyBooked, member.trainerRateNotSet.',
  COMM, 'Cancellation, no-show and refund rules for trainer sessions are not in this article: they are open decisions (Wave 2).'),
 'trainer-plans': (None, 'No change.', 'training.offerFrom, training.offerView, training.offerNote, training.offerAccept, training.offerDecline, training.offerGoneBody.', STD, None),
 'vendor-add-product': (None, 'No change to the wording, but flagged as thin: it names the button and nothing else. The product form\'s fields, photo limits and any review before a product goes on sale were not verified in this pass.', 'vendor.addProduct, vendor.productSaved.', STD, 'Recommend Operations supply the product-listing rules before this is approved; until then it should stay a draft.'),
 'vendor-orders': (None, 'No change.', 'vendor.awaitingPayment, shop.orderStatus.*', STD, None),
 'shop-order-track': (None, 'No change.', 'shop.myOrders, shop.orderProgress, shop.orderStatus.*, shop.orderPlaced.', STD, None),
 'record-activity': (
  "Open Activity in the app and tap Log activity, then say what you did and save it.\nTo record a run as you go, open Run and press Start. You can lock your screen; the run keeps recording, and your phone shows a notification while it does. Press Finish, review it, then save or discard it. Recording a run needs permission to use your location.\nYou can also turn on step counting. FitFlex then reads your phone's own step counter and adds each day's steps to your activity; turning it off stops the counting.\nAfter a gym visit you can also log what you did during that visit.",
  'Brief §5.6: background behaviour is now stated exactly as built. A run keeps recording with the screen locked and the phone shows a notification while it does; step counting is a separate switch the member turns on. The article makes no wider statement about when location is used, because the app also uses location to show gyms near you.',
  'run.startHint, run.notificationTitle ("Recording your run"), run.permissionBody ("FitFlex needs your location while you record a run"), run.finishBody, phoneSteps.body, phoneSteps.switchBody, logActivity.title, visit.prompt.',
  PRIV, 'Verified on Android. iPhone run recording is released to TestFlight and has not been tested on a real iPhone; step counting and location are "needs a real device" in UAT.'),
 'join-challenge': (None, 'No change.', 'challenge.join, challenge.noneBody, challenge.pausedNoJoin.', STD, None),
 'event-transfer': (None, 'No change. The limits (bought by you, not yet claimed, before registration closes, limited number of changes) match the released handover screens.', 'events.handover.action, .intro, .effects, .left, .unavailable.body, .consentNeeded.', COMM, 'It asks the member to confirm they have the new runner\'s permission: privacy/legal should see this sentence.'),
 'event-results': (None, 'No change.', 'events.result.title, events.result.empty.mine, events.result.empty.noneForYou.', STD, None),
 'corporate-join-company': (None, 'No change.', 'benefits.confirmContact.body, benefits.title, benefits.empty.body, invite.inboxTitle.', STD, None),
 'corporate-benefit-use': (
  "You do not need to do anything special: a benefit is used automatically when you check in at a gym or finish a trainer session. When a benefit runs out, your own pass is used.\nFor some sponsored passes you pay your own share once before you can use the pass for the month; the app shows the amount.\nYou can see what you have used under My wellness benefits. The same page has What your sponsor can see, which explains what is shared with your organisation.",
  'Brief §5.5 (corporate benefit rules): rules verified against the benefits screens and reordered so the money step is not buried. The privacy pointer stays a pointer; the article states no privacy rule itself.',
  'benefits.intro, benefits.used, benefits.pass.unlockBody ("Pay your share once to use this pass for the month"), benefits.pass.unlock, benefits.visibility.title.',
  PRIV, 'What an organisation sees about a member (ruling A-02) is still an open decision (KD-01). This article must not be approved with more privacy detail than the pointer.'),
}

def build():
    src = json.load(open(os.path.join(ROOT, SRC)))
    arts = src['articles']
    assert sorted(R) == sorted(a['articleKey'] for a in arts), 'a revision entry for each of the 31 drafts, and no other'
    out, rows, changed = [], [], 0
    for a in arts:
        new, reason, source, approval, note = R[a['articleKey']]
        b = json.loads(json.dumps(a))
        if new is not None and new != a['en']['answer']:
            changed += 1
            b['en']['answer'] = new
            b['revision'] = {'number': 1, 'changed': True, 'reason': reason, 'supportingSource': source}
        else:
            b['revision'] = {'number': 1, 'changed': False, 'reason': reason, 'supportingSource': source}
        b['revision']['remainingApproval'] = approval
        b['revision']['enhancedApproval'] = approval.startswith('ENHANCED')
        if note: b['revision']['note'] = note
        b['review'] = dict(a.get('review') or {}, status='proposed_draft_not_approved') if isinstance(a.get('review'), dict) else a.get('review')
        out.append(b)
        q = lambda t: '\n'.join('> ' + l for l in t.split('\n'))
        rows.append(f"## {a['number']} · `{a['articleKey']}` · {a['en']['question']}\n\n"
                    f"{a['categoryKey']} · audience: {a['audience']} · product: `{a['productKey']}` · **{'REVISED' if b['revision']['changed'] else 'No change proposed'}**\n\n"
                    f"**Original wording**\n\n{q(a['en']['answer'])}\n\n"
                    + (f"**Proposed wording**\n\n{q(new)}\n\n" if b['revision']['changed'] else "**Proposed wording**\n\nSame as the original.\n\n")
                    + f"**Reason for change**: {reason}\n\n**Supporting source**: {source}\n\n**Remaining approval requirement**: {approval}\n"
                    + (f"\n**Note**: {note}\n" if note else ''))
    enhanced = [b for b in out if b['revision']['enhancedApproval']]
    data = {'note': 'Generated by scripts/assistant/build-knowledge-revision.py. Revision 1 of the batch-1 PROPOSED drafts. Not approved, not published, not translated.',
            'source': SRC, 'revision': 1, 'counts': {'articles': len(out), 'revised': changed, 'unchanged': len(out) - changed, 'enhancedApproval': len(enhanced), 'approved': 0, 'published': 0},
            'articles': out}
    md = (f"# Flexi · batch 1 · revised review pack (revision 1)\n\n"
          f"Generated by `scripts/assistant/build-knowledge-revision.py` from `{SRC}`. Do not edit by hand.\n\n"
          f"**Status of every article below: proposed draft. None is approved, published or translated.** The original export is unchanged; "
          f"the revised wording is in `{OUT_JSON}` and becomes a stored draft only when a person with the author permission imports or types it.\n\n"
          f"| | Count |\n|---|---:|\n| Drafts reviewed | {len(out)} |\n| Wording revised | {changed} |\n| No change proposed | {len(out) - changed} |\n"
          f"| Need enhanced approval (commercial, payments or privacy) | {len(enhanced)} |\n| Approved | 0 |\n| Published | 0 |\n\n"
          f"## Articles needing enhanced approval\n\n| # | Key | Requirement |\n|---:|---|---|\n"
          + '\n'.join(f"| {b['number']} | `{b['articleKey']}` | {b['revision']['remainingApproval']} |" for b in enhanced)
          + "\n\n## What was checked across all 31 (brief §5)\n\n"
            "| Check | Result |\n|---|---|\n"
            "| Direct answer before instructions | 31 of 31 open with the answer; `payment-failed` opens with the one sentence that tells the reader the answer depends on what the app shows. |\n"
            "| Unconditional claims about commercial services | No price, visit number, fee, payout or refund time appears in any article. `what-is-fitflex` now ends by saying the app shows what is available. |\n"
            "| Automatic renewal | Verified: there is none. The app says \"Nothing renews by itself\". |\n"
            "| Pass upgrades | Verified: pay the difference, same end date, used visits still count; not on an ended plan; not from the highest plan. |\n"
            "| Validity | A pass ends on its date or when its visits are used. |\n"
            "| Booking confirmation | Requested, then confirmed when the payment is confirmed. The unsupported \"you and the trainer are told\" was removed. |\n"
            "| Corporate benefit rules | Verified against the benefits screens. |\n"
            "| Activity and background tracking | A run records with the screen locked, with a notification; step counting is a separate switch. No statement is made about other uses of location. iPhone not device-tested. |\n"
            "| Payment troubleshooting | Failed, request ended, still waiting, received-and-held, and money-left-but-not-shown are separate lines. |\n"
            "| Staff management | Access is what the owner grants; no permission list is promised. |\n"
            "| Traceability | Every article keeps its source reference and evidence keys from the export; this pack adds the source for each change. |\n"
            "| Directory-only gyms | Not applicable today: the gym directory is switched off. Wording is held under `find-gym` for when it is switched on. |\n\n"
          + '\n\n'.join(rows) + '\n')
    return {OUT_JSON: json.dumps(data, indent=1, ensure_ascii=False) + '\n', OUT_MD: md}

if __name__ == '__main__':
    stale = 0
    for rel, text in build().items():
        p = os.path.join(ROOT, rel)
        if '--check' in sys.argv:
            if not os.path.exists(p) or open(p).read() != text: stale += 1; print('stale:', rel, file=sys.stderr)
        else:
            open(p, 'w').write(text); print(rel)
    sys.exit(1 if stale else 0)
