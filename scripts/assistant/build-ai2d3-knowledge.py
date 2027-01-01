#!/usr/bin/env python3
"""Flexi AI-2D3 · Wave 1 knowledge preparation and the consolidated business review pack.

Writes (all under docs/ai):
  knowledge-drafts/flexi-knowledge-drafts-wave-1.json        the Wave 1 questions that could be drafted, in the importer's format
  knowledge-drafts/flexi-ai2d3-wave-1-results.md             all 24 Wave 1 questions: class, and wording alternatives for those not drafted
  flexi-ai2d3-knowledge-review-pack-2026-12-27.md / .csv     every draft (31 revised + Wave 1), one block per article, for business review

Everything here is a PROPOSED DRAFT. Nothing is approved, nothing is published, no source is marked verified, and no
Kiswahili is written. The owner's directions of 27 Dec 2026 (AI-2D3 brief §5) are drafting directions only.

  python3 scripts/assistant/build-ai2d3-knowledge.py [--check]
"""
import csv, io, json, os, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
P = lambda *a: os.path.join(ROOT, *a)
INV = {i['number']: i for i in json.load(open(P('src/assistant/planning/faq-inventory.json')))['items']}
DECISIONS = json.load(open(P('src/assistant/planning/knowledge-decisions.json')))['decisions']
DEC_OF = {n: d['id'] for d in DECISIONS for n in d['questions']}
REV = json.load(open(P('docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1.json')))
# Answers changed after revision 1 (owner decisions of 30 Dec 2026). The pack must show the latest English of every article.
REV3 = {a['articleKey']: a for a in json.load(open(P('docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-3.json')))['articles']}
CHECKED = '2026-12-27'
APP = 'fitflexmobile main 5e3dda5 (lib/shared/i18n.dart, English)'
DIRECTION = 'Owner drafting direction, AI-2D3 brief §5 (27 Dec 2026)'

CLASSES = ['Draftable with verified evidence', 'Partially draftable', 'Awaiting operational confirmation', 'Awaiting commercial approval',
           'Awaiting legal review', 'Awaiting physical UAT', 'Insufficient evidence']
D, PART, OPS, COMM, LEGAL, UAT, NONE = CLASSES

# ── the Wave 1 questions that could be drafted ───────────────────────────────────────────────────────────────────────
# number: (product, sensitivity, title, answer, alternative questions, keywords, evidence, evidence note, open points, before approval)
DRAFTS = {
 2: ('company_info', 'public', 'Where FitFlex operates',
     'FitFlex Africa is starting in Tanzania.\nWhat you can use depends on where you are, on the gyms and other partners taking part near you, and on which FitFlex services are open. The app shows the gyms and services available to you.',
     ['Is FitFlex available in my city?', 'Which countries is FitFlex in?', 'Is FitFlex in Tanzania?'], ['where', 'country', 'tanzania', 'city', 'available'],
     ['member.nearGyms'], f'{DIRECTION}: "FitFlex Africa is starting in Tanzania. Actual service availability depends on location, participating partners and approved product availability."',
     ['No city or region list is stated, because none is approved. No claim of nationwide coverage is made.'], 'Founder / Marketing sign-off of the sentence.'),
 4: ('company_info', 'commercial', 'FitFlex and a gym membership',
     'A traditional gym membership is for one gym. A FitFlex pass is for a network: it lets you visit the participating gyms that accept your pass, without joining each one.\nNot every gym accepts every pass. The app shows which gyms you can visit with yours.\nA FitFlex pass does not renew by itself: you pay again when you are ready.',
     ['What is the difference between FitFlex and a gym membership?', 'Why use FitFlex instead of joining a gym?', 'Is FitFlex a gym membership?'], ['difference', 'gym membership', 'network', 'pass'],
     ['pass.state.endingSoon', 'passGyms.sheetTitle'], f'{DIRECTION} (single-gym membership against an eligible FitFlex network pass). App wording pass.state.endingSoon: "Nothing renews by itself; pay when you are ready."',
     ['No price comparison is made. A gym\'s own pass, bought through FitFlex, is for that gym only and is not described here (KD-08).'], 'Enhanced approval: commercial approver as well as the business owner.'),
 5: ('company_info', 'public', 'Getting the FitFlex app',
     'Android: FitFlex is on Google Play. Search for "Fitflex Af" in the Play Store on your phone and install it.\niPhone: the FitFlex app is not on the App Store yet. It is being tested, and only invited testers can install the test version.',
     ['How do I download FitFlex?', 'Is FitFlex on iPhone?', 'Is FitFlex on Google Play?', 'Is there an iOS app?'], ['download', 'install', 'android', 'iphone', 'ios', 'google play', 'app store'],
     [], 'Re-checked 27 Dec 2026: the public Google Play listing for com.fitflexafrica.mobile exists, titled "Fitflex Af", version 1.0.5, updated 7 Dec 2026. The App Store address for the iPhone app returns "not found"; release records show iPhone builds on TestFlight only.',
     ['Marketing to confirm the name customers should search for (the store listing is titled "Fitflex Af").', 'No link and no iPhone release date is given. Update this article on the day the iPhone app is public.'], 'Founder / Marketing sign-off. Re-check both stores on the day of approval.'),
 81: ('corporate_wellness', 'public', 'FitFlex for Business',
     'FitFlex for Business lets an organisation, such as an employer, give its people wellness benefits through FitFlex, for example gym visits and sessions with a trainer.\nIt is set up through an arrangement between the organisation and FitFlex, and what is included depends on that arrangement.\nIf your organisation already works with FitFlex, the app shows your benefits under "From your employer, insurer or club".\nTo ask about an arrangement for your organisation, contact FitFlex through the support page.',
     ['Does FitFlex work with employers?', 'Can my company offer FitFlex to staff?', 'What is corporate wellness on FitFlex?'], ['company', 'corporate', 'employer', 'business', 'organisation', 'wellness'],
     ['benefits.tile'], f'{DIRECTION} ("an organisational wellness proposition available subject to approved arrangements"). App wording benefits.tile.',
     ['No price, package or minimum size is stated.', 'B2B to confirm that the support page is the route for a new organisation, or supply the sales contact.'], 'Founder / B2B sign-off.'),
 25: ('gym_directory', 'public', 'Participating gyms and listed gyms',
     'A participating FitFlex gym takes part in FitFlex: you can check in there with a FitFlex pass that the gym accepts.\nA listed gym is shown for information only. A listing does not mean that you can use a FitFlex pass or check in there.\nEven at a participating gym, not every pass is accepted. The app shows which gyms you can visit with your pass.\nA Verified label shows that FitFlex has verified the gym. On its own it does not tell you that the gym takes part or that your pass is accepted there.',
     ['Can I use my pass at a listed gym?', 'What is a directory gym?', 'Does every gym on FitFlex accept my pass?'], ['partner gym', 'listed gym', 'directory', 'participating', 'verified'],
     ['gym.verified', 'passGyms.sheetTitle'], f'{DIRECTION} (participating gyms, directory-only gyms, verified status and membership eligibility are four different things).',
     ['The gym directory is switched off in production, so customers see no listed gyms today. This article cannot be served until the directory is confirmed and switched on.', 'Partnerships to confirm the customer-facing names ("participating gym", "listed gym").'], 'Partnerships sign-off; the gym directory confirmed in the product register.'),
 27: ('gym_discovery', 'public', 'The Verified label on a gym',
     'A Verified label shows that FitFlex has verified the gym.\nOn its own it does not tell you that the gym accepts FitFlex passes, or that your pass can be used there. To see where you can use your pass, open the list of gyms for your pass in the app.',
     ['What does Verified mean on a gym?', 'What does the tick on a gym mean?', 'Is a verified gym a FitFlex partner?'], ['verified', 'badge', 'label', 'tick'],
     ['gym.verified', 'gym.unverified', 'passGyms.sheetTitle'], f'{DIRECTION} ("A verified gym does not automatically establish commercial participation or member eligibility"). App wording gym.verified.',
     ['Only the Verified label is described. Partnerships to say, in their words, what verification covers, and whether any other badge is shown to members.'], 'Partnerships sign-off.'),
 93: ('support', 'public', 'Contacting FitFlex support',
     'Tap Contact support in the FitFlex app.\nTell us what happened and, where it helps, when it happened and at which gym.\nPlease do not send your PIN, your password or your card details.',
     ['How can I get help?', 'How do I reach customer support?', 'Who do I contact about a problem?'], ['support', 'help', 'contact', 'customer service'],
     ['member.contactSupport'], f'{DIRECTION} ("Use the existing Contact Support destination"; no hours, service levels or resolution times are stated).',
     ['No phone number, hours or response time is given, because none is approved.', 'Operations to confirm the sentence asking people not to send a PIN, password or card details.'], 'Operations sign-off.'),
 95: ('support', 'public', 'Reporting a problem with a gym',
     'Tap Contact support in the FitFlex app and tell us about it.\nIt helps to include:\n- the gym\'s name and where it is\n- the date of your visit\n- a short description of what happened\nPlease do not include your PIN, your password or your card details.',
     ['How do I complain about a gym?', 'A gym refused my pass. Who do I tell?', 'I had a bad experience at a gym'], ['report', 'problem', 'complaint', 'gym', 'issue'],
     ['member.contactSupport'], f'{DIRECTION} (gym name, location, visit date and a brief description; no credentials or unnecessary personal data).',
     ['What happens after a report, and how long it takes, is not stated: Operations has not supplied it.'], 'Operations sign-off.'),
 44: ('gym_owner_tools', 'public', 'How a gym joins FitFlex',
     'Register in the FitFlex app and choose Gym Owner. Add your gym\'s details, complete each item on the Verification screen, then submit it for review.\nFitFlex checks your details and documents and lets you know the outcome. Approval is not automatic, and the app tells you while your gym is not approved yet.',
     ['How do I list my gym on FitFlex?', 'How do I register my gym?', 'How do I become a partner gym?'], ['join', 'register', 'gym owner', 'partner', 'list my gym'],
     ['role.owner', 'kyc.title', 'kyc.status.draft', 'kyc.submit.body', 'kyc.submit.done', 'owner.notApprovedYet'], 'App wording for the owner role and the Verification screen (kyc.*).',
     ['No fee, commission, timescale or commercial term is stated, and no number of customers is promised.', 'Registration is described in the mobile app, where it was verified. Whether a gym owner can also register on the web was not established.'], 'Partnerships sign-off, and legal review of the partner terms before approval.'),
 45: ('gym_owner_tools', 'public', 'Documents a gym provides',
     'The Verification screen in the app lists what your gym needs to provide. Add each document as a clear photo or PDF, up to 10 MB, with all corners visible and nothing covered.\nWhen every item is complete, submit it for review. If FitFlex needs more information, the app asks you to update the items and submit again.',
     ['What documents do I need to register my gym?', 'What is gym verification?', 'What does FitFlex need to verify my gym?'], ['documents', 'verification', 'kyc', 'certificate', 'upload'],
     ['kyc.title', 'kyc.doc.fileHint', 'kyc.error.fileTooLarge', 'kyc.status.draft', 'kyc.status.infoRequested'], 'App wording on the Verification screen (kyc.*).',
     ['The documents are not listed by name: Partnerships and counsel to decide whether Flexi may name them and say why each is needed.'], 'Partnerships sign-off, and legal review of the verification wording.'),
 56: ('trainers', 'public', 'Becoming a trainer on FitFlex',
     'Register in the FitFlex app and choose Personal Trainer. If you already have a FitFlex account, use Become a trainer.\nComplete your profile and each item on the Verification screen, then submit it for review. FitFlex checks your details and documents and lets you know the outcome. Approval is not automatic.',
     ['How do I register as a personal trainer?', 'Can I offer training sessions on FitFlex?', 'How do I join FitFlex as a trainer?'], ['trainer', 'personal trainer', 'register', 'become', 'join'],
     ['role.trainer', 'persona.addTrainer', 'kyc.title', 'kyc.submit.body', 'kyc.submit.done'], 'App wording for the trainer role and the Verification screen.',
     ['No fee, commission, payout timing or number of clients is stated.', 'A web registration page for trainers exists in the portal; whether it is switched on for the public was not established, so only the app is described.'], 'Product / Partnerships sign-off, and legal review of the trainer terms.'),
 59: ('vendor_tools', 'public', 'Selling on FitFlex',
     'Register in the FitFlex app and choose Fitness Vendor. If you already have a FitFlex account, use Open a store.\nComplete each item on the Verification screen and submit it for review. FitFlex checks your details and documents and lets you know the outcome. Approval is not automatic.\nYou can add your products while you wait. They appear in the shop once your verification is approved.',
     ['How do I become a vendor?', 'How do I open a shop on FitFlex?', 'Can I sell fitness products on FitFlex?'], ['sell', 'vendor', 'shop', 'store', 'products'],
     ['role.vendor', 'persona.addVendor', 'vendor.pendingBanner', 'kyc.submit.body', 'kyc.submit.done'], 'App wording for the vendor role, the vendor banner and the Verification screen.',
     ['No fee, commission, payout timing or sales volume is stated.'], 'Commercial sign-off, and legal review of the vendor terms.'),
}

# ── the Wave 1 questions that stay blocked: class, what is missing, and reviewable wording that is NOT an article ─────
BLOCKED = {
 7: (OPS, 'Whether PIN sign-in (Identity V2) is switched on in production. It is not assumed to be.',
     [('If accounts use email or Google sign-in only', 'FitFlex accounts sign in with an email address or with Google, not with a PIN. Use the sign-in screen of the app.'),
      ('If PIN sign-in is switched on', 'On the sign-in screen tap Forgot PIN? and follow the steps.')]),
 8: (OPS, 'Whether the verification screen that changes a number is switched on for customers, and what support may do when the old number is lost.',
     [('If the verification screen is available', 'Open the verification screen in your profile, tap Use a different number and verify the new number with the code we send you. Your number changes only after you verify it.'),
      ('If it is not', 'You cannot change your phone number in the app yet. Tap Contact support.')]),
 9: (OPS, 'As for the phone number.',
     [('If the verification screen is available', 'Open the verification screen in your profile, tap Use a different email and verify the new address. Your email changes only after you verify it.'),
      ('If it is not', 'You cannot change your email address in the app yet. Tap Contact support.')]),
 26: (OPS, 'Operations to approve taking gym suggestions through support, and to say who follows them up.',
      [('Proposed, subject to Operations approval', 'FitFlex does not list every gym. You can tell us about a gym you would like to see through Contact support in the app: give the gym\'s name and area. We cannot promise that a gym will join.')]),
 50: (COMM, 'The commercial terms of a gym\'s own passes, and the owner-side steps. Kept blocked by the owner\'s direction.', [('Outline only', 'Create your gym\'s own passes from your gym\'s tools. [Steps and terms to be supplied by Partnerships.]')]),
 90: (PART, 'The first plan lists no approved source. Operations to confirm the steps, including whether "update the app" belongs.',
      [('Proposed (verified part)', 'Check your internet connection and try again. If the app says it can\'t reach FitFlex, connect to the internet and tap Try again. If it still does not open, contact FitFlex through the support page.')]),
 94: (OPS, 'Support hours and any response time. None is verified, so none is stated.',
      [('Proposed, with no hours stated', 'You can send a message through Contact support in the app at any time. Support hours and reply times are not published here.'),
       ('If Operations approves hours', 'Support is available [approved hours]. You can send a message at any time.')]),
 30: (UAT, 'A run at a real gym: screen brightness, distance, the member-side camera message, and what reception does when a code will not scan.',
      [('Supported by the app (general guidance)', 'Your QR code refreshes every 60 seconds, so open it again if it has been showing for a while. If you are scanning the gym\'s code, point your camera at the FitFlex QR code at the gym entrance. If it still does not work, ask reception to check you in.'),
       ('Needs the gym run before it can be said', 'Raise your screen brightness and hold the phone steady. If FitFlex cannot use your camera, allow the camera for FitFlex in your phone\'s settings.')]),
 31: (UAT, 'Whether any part of check-in works without a connection. No offline capability is assumed.',
      [('If check-in always needs a connection', 'Check-in needs an internet connection. If your phone has no connection, ask reception for help.')]),
 32: (UAT, 'Browser check-in is switched on in production but has not been run at a real gym, and whether it is promoted to members is undecided.',
      [('When confirmed by a gym run', 'Yes. Scan the gym\'s QR code with your phone\'s camera to open the gym\'s page, sign in and check in from the browser.')]),
 33: (OPS, 'Who corrects a missing visit, what the member shows, and whether there is a time limit. Finance to review, because it changes what a gym is paid.',
      [('Proposed, promising nothing', 'If your visit does not show, tell reception before you leave. If it still does not show, tap Contact support and give the gym\'s name and the date and time of your visit. We cannot promise that a visit will be added.')]),
 34: (PART, 'One approved sentence per refusal reason. Account suspension must not be explained by Flexi.',
      [('Proposed (general)', 'The app shows why a check-in was refused. It can be about your pass, for example it has ended or is not accepted at that gym, or about the gym\'s own access rules. If you think it is a mistake, ask reception or tap Contact support.')]),
}
WAVE1 = [n for d in DECISIONS if d['wave'] == 1 for n in d['questions']]
assert sorted(WAVE1) == sorted(list(DRAFTS) + list(BLOCKED)) and len(WAVE1) == 24, 'every Wave 1 question is either drafted or kept blocked, once'

FORBIDDEN = ['guarantee', 'nationwide', 'TSh', 'TZS', '%', 'within 24', 'working days', 'business days', 'http', 'www.']
def article(n):
    product, sensitivity, title, answer, alts, keywords, evidence, note, open_points, before = DRAFTS[n]
    i = INV[n]
    for bad in FORBIDDEN: assert bad.lower() not in answer.lower(), (n, bad)
    assert 20 <= len(answer) <= 1200 and len(alts) >= 3
    enhanced = sensitivity != 'public'
    return {
        'number': n, 'articleKey': i['articleKey'], 'categoryKey': i['categoryKey'], 'productKey': product, 'audience': 'public', 'authorisedRoles': [],
        'sensitivity': sensitivity, 'capability': 'explain', 'requiredFlags': [], 'requiredCommercialStatus': 'None beyond the product being available',
        'sourceRef': f'Proposed draft AI-2D3 (Wave 1) · {note}'[:480], 'sourceVersion': APP, 'sourceCheckedOn': CHECKED, 'sourceVerifiedAt': None,
        'businessOwner': i['businessOwner'], 'review': 'ENHANCED: business owner plus a named commercial approver' if enhanced else 'Standard: author and a different reviewer',
        'translationStatus': {'en': 'draft', 'sw': 'not supplied: awaiting a human translation and native review'},
        'evidence': evidence, 'evidenceNote': note, 'openPoints': open_points, 'beforeApproval': before, 'decisionId': DEC_OF[n], 'wave': 1, 'class': D,
        'en': {'locale': 'en', 'title': title, 'question': i['question'], 'answer': answer, 'alternativeQuestions': alts, 'keywords': keywords},
    }
WAVE1_ARTICLES = [article(n) for n in sorted(DRAFTS)]

def wave1_json():
    return json.dumps({
        'note': 'PROPOSED DRAFTS (Wave 1), prepared from the owner\'s drafting directions of 27 Dec 2026. Not approved, not published, no Kiswahili. Import with scripts/assistant/import-knowledge-drafts.mjs --file; they are created as drafts and stay drafts.',
        'source': 'scripts/assistant/build-ai2d3-knowledge.py', 'wave': 1,
        'counts': {'wave1Questions': 24, 'drafted': len(DRAFTS), 'keptBlocked': len(BLOCKED), 'approved': 0, 'published': 0},
        'articles': WAVE1_ARTICLES}, indent=1, ensure_ascii=False) + '\n'

def results_md():
    o = [f'''# Flexi · Wave 1 knowledge preparation results (AI-2D3)

Prepared {CHECKED} by `scripts/assistant/build-ai2d3-knowledge.py` from the owner's drafting directions (brief §5). **Drafting directions are not approvals.** Nothing here is approved or published.

| | Questions |
|---|---:|
| Wave 1 questions | 24 |
| English drafts created (class: {D}) | {len(DRAFTS)} |
| Kept blocked, with reviewable wording | {len(BLOCKED)} |
| Approved | 0 |
| Published | 0 |

A wording alternative below is **not** an article and is not counted as one. The 55-article target was not forced: {31 + len(DRAFTS)} of 100 questions now have an English draft.

## All 24 questions

| # | Key | Decision | Class | Draft created | What still stands |
|---:|---|---|---|---|---|''']
    for n in sorted(WAVE1, key=lambda x: (DEC_OF[x], x)):
        i = INV[n]
        if n in DRAFTS: o.append(f"| {n} | `{i['articleKey']}` | {DEC_OF[n]} | {D} | Yes | {DRAFTS[n][9]} |")
        else: o.append(f"| {n} | `{i['articleKey']}` | {DEC_OF[n]} | {BLOCKED[n][0]} | No | {BLOCKED[n][1]} |")
    o.append('\n## By class\n\n| Class | Questions |\n|---|---:|')
    for c in CLASSES:
        k = (len(DRAFTS) if c == D else 0) + sum(1 for b in BLOCKED.values() if b[0] == c)
        o.append(f'| {c} | {k} |')
    o.append('\n## Kept blocked: reviewable wording (not articles)\n')
    for n in sorted(BLOCKED, key=lambda x: (DEC_OF[x], x)):
        cls, missing, options = BLOCKED[n]; i = INV[n]
        o.append(f"### {n} · {i['question']} (`{i['articleKey']}`, {DEC_OF[n]})\n\n**Class:** {cls}. **Missing:** {missing}\n")
        for label, wording in options: o.append(f'- *{label}:* "{wording}"')
        o.append('')
    o.append('''## Needs a run at a real gym before approval (KD-17)

- Whether a member's QR code scans reliably at reception distance and brightness, and what helps when it does not.
- The message a member sees when FitFlex cannot use the camera, and the steps to allow it on Android and iPhone.
- Whether any part of check-in works without a connection (none is assumed).
- Browser check-in from the gym's QR code, start to finish.
- What reception does when a code will not scan (the owner app offers checking a member in from the Members list).
- What a member and reception see when a visit is not recorded. No manual restoration is promised and no override was built.
''')
    return '\n'.join(o)

# ── the consolidated review pack ─────────────────────────────────────────────────────────────────────────────────────
PRODUCT_NAME = {'company_info': 'Company information', 'registration': 'Registration and accounts', 'platform_pass': 'FitFlex pass', 'gym_discovery': 'Gym discovery', 'check_in': 'Check-in',
    'payments': 'Payments', 'gym_owner_tools': 'Gym owner tools', 'trainers': 'Trainers', 'vendor_tools': 'Vendor tools', 'marketplace': 'Marketplace', 'activities': 'Activities',
    'events': 'Events', 'corporate_wellness': 'Corporate wellness', 'support': 'Support', 'gym_directory': 'Gym directory'}
DISABLED = {'gym_directory': 'The gym directory is switched off in production'}
def restriction(a):
    p = a['productKey']; name = PRODUCT_NAME.get(p, p)
    if p in DISABLED: base = f"{DISABLED[p]}, so this cannot be served."
    elif a['sensitivity'] != 'public': base = f"Commercially sensitive: cannot be served until {name} is confirmed for Flexi, and needs enhanced approval."
    else: base = "None from the product register: a general explanation of a live product does not need the product confirmed."
    who = '' if a['audience'] == 'public' else f" Shown only to: {', '.join(a.get('authorisedRoles') or []) or 'signed-in people'}."
    return base + who + " Like every article: not servable until approved and published, and there is no customer channel."
def rows():
    out = []
    for a in (REV3.get(x['articleKey'], x) for x in REV['articles']):
        r = a.get('revision', {}); later = a['articleKey'] in REV3
        out.append({'FAQ ID': a['number'], 'Article key': a['articleKey'], 'Batch': f"Batch 1 (revision {3 if later else 1})", 'Product': PRODUCT_NAME.get(a['productKey'], a['productKey']),
            'Audience': a['audience'] if a['audience'] == 'public' else f"{a['audience']}: {', '.join(a.get('authorisedRoles') or [])}".rstrip(': '),
            'Primary question': a['en']['question'], 'Proposed final English answer': a['en']['answer'], 'Alternative questions': a['en']['alternativeQuestions'],
            'Evidence source': a['sourceRef'], 'Evidence verification date': a['sourceCheckedOn'] if later else f"{CHECKED} (re-checked: every cited app string is still present; the wording file is unchanged since {a['sourceVersion'].split(' (')[0]})",
            'Commercial sensitivity': a['sensitivity'], 'Existing restriction': restriction(a),
            'Business decision required': '; '.join(a.get('openPoints') or []) or 'None beyond approval.',
            'Proposed reviewer': a['businessOwner'] + ('' if a['sensitivity'] == 'public' else ' + a named commercial approver'),
            'Translation readiness': 'English draft. Kiswahili not supplied: needs a human translation and native review.',
            'Approval status': 'Draft. Not approved. Not published.', 'needsInput': bool(a.get('openPoints')), 'remaining': r.get('remainingApproval', '')})
    for a in WAVE1_ARTICLES:
        out.append({'FAQ ID': a['number'], 'Article key': a['articleKey'], 'Batch': f"Wave 1 ({a['decisionId']})", 'Product': PRODUCT_NAME.get(a['productKey'], a['productKey']), 'Audience': 'public',
            'Primary question': a['en']['question'], 'Proposed final English answer': a['en']['answer'], 'Alternative questions': a['en']['alternativeQuestions'],
            'Evidence source': a['evidenceNote'] + (f" App strings: {', '.join(a['evidence'])}." if a['evidence'] else ''), 'Evidence verification date': CHECKED,
            'Commercial sensitivity': a['sensitivity'], 'Existing restriction': restriction(a), 'Business decision required': '; '.join(a['openPoints']),
            'Proposed reviewer': a['businessOwner'] + ('' if a['sensitivity'] == 'public' else ' + a named commercial approver'),
            'Translation readiness': 'English draft. Kiswahili not supplied: needs a human translation and native review.',
            'Approval status': 'Draft. Not approved. Not published.', 'needsInput': True, 'remaining': a['beforeApproval']})
    return sorted(out, key=lambda r: r['FAQ ID'])
FIELDS = ['FAQ ID', 'Article key', 'Batch', 'Product', 'Audience', 'Primary question', 'Proposed final English answer', 'Alternative questions', 'Evidence source', 'Evidence verification date',
          'Commercial sensitivity', 'Existing restriction', 'Business decision required', 'Proposed reviewer', 'Translation readiness', 'Approval status']
def pack_md():
    R = rows(); need = [r for r in R if r['needsInput']]
    o = [f'''# Flexi · knowledge review pack for business review (AI-2D3)

Prepared {CHECKED}. {len(R)} English drafts: 31 from batch 1 (revision 1, two answers in revision 3) and {len(WAVE1_ARTICLES)} from Wave 1. **None is approved or published, and none can reach a customer.** No Kiswahili has been written.

How to use it: read the question and the proposed answer; where "Your input" is shown, that is the only thing we need from you for that article. A spreadsheet version with the same columns is beside this file.

## Articles that need your input ({len(need)})

| FAQ | Question | Your input |
|---:|---|---|''']
    for r in need: o.append(f"| {r['FAQ ID']} | {r['Primary question']} | {r['Business decision required']} |")
    o.append(f"\nThe other {len(R) - len(need)} need only a reviewer's approval of the wording.\n\n## The articles\n")
    for r in R:
        ans = r['Proposed final English answer'].replace('\n', '\n> ')
        o.append(f"### {r['FAQ ID']} · {r['Primary question']}\n\n> {ans}\n")
        o.append('| | |\n|---|---|')
        for f in ['Article key', 'Batch', 'Product', 'Audience']: o.append(f"| {f} | {('`%s`' % r[f]) if f == 'Article key' else r[f]} |")
        o.append(f"| Alternative questions | {' · '.join(r['Alternative questions'])} |")
        for f in ['Evidence source', 'Evidence verification date', 'Commercial sensitivity', 'Existing restriction']: o.append(f"| {f} | {str(r[f]).replace('|', '/')} |")
        o.append(f"| **Your input** | {r['Business decision required'] if r['needsInput'] else 'None beyond approval.'} |")
        if r['remaining']: o.append(f"| Before approval | {r['remaining'].replace('|', '/')} |")
        for f in ['Proposed reviewer', 'Translation readiness', 'Approval status']: o.append(f"| {f} | {r[f]} |")
        o.append('')
    return '\n'.join(o)
def pack_csv():
    buf = io.StringIO(); w = csv.writer(buf, lineterminator='\n'); w.writerow(FIELDS + ['Reviewer decision', 'Reviewer comment'])
    for r in rows(): w.writerow([(' | '.join(r[f]) if isinstance(r[f], list) else r[f]) for f in FIELDS] + ['', ''])
    return buf.getvalue()

OUT = {
    'docs/ai/knowledge-drafts/flexi-knowledge-drafts-wave-1.json': wave1_json(),
    'docs/ai/knowledge-drafts/flexi-ai2d3-wave-1-results.md': results_md(),
    'docs/ai/flexi-ai2d3-knowledge-review-pack-2026-12-27.md': pack_md(),
    'docs/ai/flexi-ai2d3-knowledge-review-pack-2026-12-27.csv': pack_csv(),
}
if __name__ == '__main__':
    stale = 0
    for rel, text in OUT.items():
        if '--check' in sys.argv:
            if not os.path.exists(P(rel)) or open(P(rel)).read() != text: stale += 1; print('stale:', rel, file=sys.stderr)
        else:
            open(P(rel), 'w').write(text); print(rel)
    if '--check' not in sys.argv:
        print(json.dumps({'drafted': len(DRAFTS), 'blocked': len(BLOCKED), 'pack': len(rows()), 'classes': {c: (len(DRAFTS) if c == D else 0) + sum(1 for b in BLOCKED.values() if b[0] == c) for c in CLASSES}}))
    sys.exit(1 if stale else 0)
