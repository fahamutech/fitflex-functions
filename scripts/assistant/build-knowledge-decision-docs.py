#!/usr/bin/env python3
"""Flexi AI-2D1 · writes three review documents from the planning data and the draft export:
  docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-review-pack.md   the proposed articles, for people to read
  docs/ai/flexi-knowledge-decision-backlog-2026-12-27.md                   the business decisions blocked questions wait for
  docs/ai/flexi-product-confirmation-request-2026-12-27.md                 one confirmation sheet per registered product area
Nothing here records a decision: every recommendation is a proposal and every status is "open"."""
import json, os, subprocess
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
def load(rel): return json.load(open(os.path.join(ROOT, rel)))
def write(rel, text):
    open(os.path.join(ROOT, rel), 'w').write(text.rstrip() + '\n'); print(rel)
E = load('docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1.json')
INV = load('src/assistant/planning/faq-inventory.json'); INV = INV if isinstance(INV, list) else (INV.get('items') or INV.get('inventory'))
BY = {i['number']: i for i in INV}
NOTES = {p['productKey']: p for p in load('src/assistant/planning/product-register-notes.json')['products']}
REG = json.loads(subprocess.check_output(['node', '-e', "import('./src/assistant/product-availability.mjs').then(m=>console.log(JSON.stringify(m.registerSummary())))"], cwd=ROOT))
CATS = {'KB-01': 'Company information', 'KB-02': 'Registration and accounts', 'KB-03': 'Memberships and passes', 'KB-04': 'Gym discovery and eligibility', 'KB-05': 'Check-in', 'KB-06': 'Payments and refunds', 'KB-07': 'Gym owner operations', 'KB-08': 'Trainers and bookings', 'KB-09': 'Vendors', 'KB-10': 'Marketplace', 'KB-12': 'Activities', 'KB-13': 'Events', 'KB-14': 'Corporate wellness'}

# ── 1. review pack ───────────────────────────────────────────────────────────
o = [f"# Flexi · proposed knowledge articles, batch 1 (review pack)\n",
     f"Prepared {E['preparedOn']}. **{E['status']}.**\n",
     f"The 36 questions marked ready to draft were checked again against the wording the released app shows ({E['sourceBaseline']['app']}). **{E['counts']['drafted']} are drafted below; {E['counts']['returnedToBlocked']} are returned to blocked** because the evidence did not support an answer (listed at the end, with what is missing).\n",
     "How to read this: each answer was written only from what the app itself says. That proves what the app does. It does not prove that a commercial promise is approved, so every article lists its open points and who should decide. No price, visit number, time limit, payout timing or refund term appears in any answer. No Kiswahili has been written: translation waits for approved English and a human translator.\n",
     "The same content is in `flexi-knowledge-drafts-batch-1.json` for a later authorised import.\n",
     "| # | Key | Question | Audience | Sensitivity | Review | Open points |\n|---:|---|---|---|---|---|---:|"]
aud = lambda a: 'Everyone' if a['audience'] == 'public' else ('Signed-in' if a['audience'] == 'signed_in' else ', '.join(a['authorisedRoles']))
for a in E['articles']: o.append(f"| {a['number']} | `{a['articleKey']}` | {a['en']['question']} | {aud(a)} | {a['sensitivity']} | {a['review'].split(':')[0]} | {len(a['openPoints'])} |")
for a in E['articles']:
    o += [f"\n---\n\n## {a['number']}. {a['en']['title']}\n",
          f"| | |\n|---|---|\n| Stable key | `{a['articleKey']}` |\n| Category | {a['categoryKey']} {CATS.get(a['categoryKey'], '')} |\n| Primary question | {a['en']['question']} |\n| Product | `{a['productKey']}` |\n| Audience | {aud(a)} |\n| Required role | {', '.join(a['authorisedRoles']) or 'None'} |\n| Required commercial status | {a['requiredCommercialStatus']} |\n| Runtime controls | {', '.join(a['requiredFlags']) or 'None beyond the product’s own'} |\n| Sensitivity | {a['sensitivity']} |\n| Proposed business owner | {a['businessOwner']} |\n| Review required | {a['review']} |\n| Source | {a['sourceRef']} |\n| Source version | {a['sourceVersion']} |\n| Source checked on | {a['sourceCheckedOn']} (by the drafter; not yet verified by FitFlex staff) |\n| Translation | English: draft. Kiswahili: {a['translationStatus']['sw']} |\n",
          "**Answer (English, draft)**\n", '\n'.join('> ' + line for line in a['en']['answer'].split('\n')), '',
          "**Other ways of asking:** " + '; '.join(a['en']['alternativeQuestions']), '',
          "**Keywords:** " + ', '.join(a['en']['keywords']), '']
    o.append("**Open points for the reviewer**\n\n" + ('\n'.join(f"- {p}" for p in a['openPoints']) if a['openPoints'] else '- None noted.'))
o += ["\n---\n\n## Returned to blocked\n", "| # | Key | Question | Why it was not drafted | What is missing | Owner |\n|---:|---|---|---|---|---|"]
for n in E['notDrafted']: o.append(f"| {n['number']} | `{n['articleKey']}` | {n['question']} | {n['reason']} | {n['missing']} | {n['owner']} |")
write('docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-review-pack.md', '\n'.join(o))

# ── 2. decision backlog ──────────────────────────────────────────────────────
# id, question, FAQ numbers, extra numbers returned from the ready set, evidence, conflicts, options, recommended, owner, sensitivity, legal/finance, priority
D = [
 ('KD-01', 'What may Flexi say about privacy: what data FitFlex collects, who it is shared with, what an employer or sponsor sees, a person’s rights, location and activity sharing, and deleting an account?', [11, 76, 84, 92, 96, 97, 98], [],
  'Privacy texts exist as drafts in the legal pack (not sent to counsel). The app shows "What your sponsor can see" and sharing settings. Activity sharing is on by default (owner decision 19 Oct 2026).',
  'The A-02 ruling (an organisation sees individuals) is recorded as pending; sharing-on-by-default reverses the earlier private-by-default design, and the draft legal text may predate it.',
  ['A. Wait for counsel, then write articles from the signed-off policy.', 'B. Publish a short "see the privacy policy in the app" pointer now, and nothing else.', 'C. Publish drafts now.'],
  'B now, A when counsel signs off. A pointer makes no statement of law; C would have Flexi state legal positions nobody has approved.', 'Legal / Founder', 'Legal', 'Legal: yes. Finance: no', 'High'),
 ('KD-02', 'What may Flexi say about the terms of service: where they are and how changes are announced?', [99, 100], [],
  'Terms are shown in the app at sign-up. The texts are drafts pending Tanzanian counsel.', 'None found.',
  ['A. Pointer only ("the terms are in the app under …").', 'B. Wait for counsel for anything more.'], 'A for "where"; B for "how changes are announced", which is a commitment.', 'Legal', 'Legal', 'Legal: yes. Finance: no', 'Medium'),
 ('KD-03', 'What may Flexi tell a gym, trainer or vendor about joining: the steps, the checks (KYC) and the terms?', [44, 45, 56, 59], [],
  'Registration and KYC flows are live in the app and portal. Partner terms and KYC texts are drafts pending counsel.', 'None found.',
  ['A. Describe the steps only (what to prepare, where to apply), with no terms.', 'B. Wait for counsel-approved terms before saying anything.'],
  'A. The steps are how the product works; the terms stay out until counsel signs them off.', 'Partnerships / Commercial', 'Legal', 'Legal: yes. Finance: no', 'High'),
 ('KD-04', 'What is the refund and cancellation policy for passes and payments: who is eligible, how to ask, how long it takes, and what happens when someone is charged twice?', [19, 38, 40, 41, 42], [],
  'The app lets a member ask for a pass refund for a payment taken twice or a pass that never activated, and shows the request status. Refunds are paid by hand today.',
  'The app wording says an approved refund goes "to the account you paid from"; no time is stated anywhere, and there is no approved written policy.',
  ['A. Approve a written policy (eligibility, how to ask, target time), then write articles.', 'B. Describe only how to ask, with no eligibility or timing.', 'C. Keep refusing and hand over to support.'],
  'A, with B as a stop-gap once Finance agrees the wording. Timing must come from Finance, not from the code.', 'Founder / Finance', 'Commercial', 'Legal: yes. Finance: yes', 'High'),
 ('KD-05', 'What are the rules when a trainer session is cancelled or someone does not show up?', [54, 55], [],
  'The app refunds a member in full when a session is cancelled, and pays a session "as booked" when the trainer marks a client as a no-show.', 'A 24-hour rule is recorded as "to confirm"; nothing in the app wording states it.',
  ['A. Confirm the rule as the app behaves today.', 'B. Decide a cancellation window and change the product first.'], 'A, confirmed in writing by Product and Partnerships, before any article.', 'Product / Partnerships', 'Commercial', 'Legal: advisable. Finance: yes', 'Medium'),
 ('KD-06', 'Is the marketplace open to customers, and what are its delivery, returns and cancellation policies?', [64, 66, 67, 68], [],
  'Ordering, pickup at a gym, home delivery and order tracking exist in the app. Readiness was recorded as conditional (manual payments).', 'No delivery promise or returns policy exists in writing; returns need counsel.',
  ['A. Confirm the marketplace as open and approve the three policies.', 'B. Confirm it as open for "how it works" only; policies later.', 'C. Not open: Flexi says nothing.'],
  'B. Tracking and ordering can be explained now; delivery time, returns and cancellation wait for approved policies.', 'Commercial', 'Commercial', 'Legal: yes (returns). Finance: yes', 'Medium'),
 ('KD-07', 'Are events open for public registration, and what is the event refund policy?', [77, 78], [],
  'Events and registration are switched on; event payments run in the provider’s test environment.', 'An event is run by an organizer, so the refund policy may differ by event.',
  ['A. Confirm events as open; refunds are "ask the organizer / as shown on the event".', 'B. Approve one FitFlex-wide event refund policy.'], 'A, unless FitFlex wants to own the refund promise.', 'Events lead', 'Commercial', 'Legal: advisable. Finance: yes', 'Medium'),
 ('KD-08', 'Are the pass tiers, prices and visit numbers final, and how should the FitFlex pass be described next to a gym’s own pass?', [14, 15, 16, 21, 87], [],
  'The app shows pass names, a visit count and gym access levels, and separates a gym’s own passes from the FitFlex pass. Prices and visit numbers are stored settings, not fixed text.', 'The glossary marks several pass figures as assumptions; the pitch brief still says pricing is "to confirm".',
  ['A. Confirm tiers and describe them without numbers; live prices come later from the service (AI-3).', 'B. Confirm tiers and numbers and write them into articles.', 'C. Keep everything about tiers blocked.'],
  'A. A price in an article goes stale; the knowledge rules already forbid storing live prices.', 'Founder / Commercial', 'Commercial', 'Legal: no. Finance: yes', 'High'),
 ('KD-09', 'Which payment methods are really available to customers, what may Flexi say about payment security, and what document counts as a receipt?', [35, 43], [39],
  'One payment provider is integrated; the first test-environment payments completed in November and December 2026. Shop orders have a receipt to copy or download.', 'Collection is not live: Flexi’s own check reads "not a live payment service" today. Fiscal-receipt questions Q-37 to Q-49 are with counsel.',
  ['A. Say nothing until live collection is switched on, then list the enabled methods.', 'B. Describe the methods now as "coming".'], 'A. Describing a method that cannot take money is a false promise.', 'Founder / Finance', 'Commercial', 'Legal: yes (receipts). Finance: yes', 'High'),
 ('KD-10', 'When and how are gyms, trainers and vendors paid, and how should a statement be read?', [48, 49, 57, 63], [62],
  'Weekly statements exist for trainers and vendors and monthly statements for gyms. The app wording says "FitFlex pays you each week".', 'Payouts are made by hand; the gym settlement job is still in shadow mode. The app wording is ahead of the operation.',
  ['A. Confirm the cycle Finance can actually keep, then write it.', 'B. Explain how to read a statement, with no payment date.', 'C. Keep blocked until automatic payouts exist.'],
  'B now, A when Finance commits to a cycle. Also consider softening the in-app wording until then.', 'Founder / Finance / Partnerships', 'Partner-facing', 'Legal: advisable. Finance: yes', 'High'),
 ('KD-11', 'May Flexi say anything about partner fees and commission, in general or for one partner?', [88, 89], [],
  'Commission rates are stored per agreement. The knowledge rules never serve partner-confidential content.', 'None found.',
  ['A. Never: refer the partner to their agreement or account manager.', 'B. One approved general sentence, never a figure.'], 'A for anything specific; B only if Commercial writes the sentence.', 'Founder / Finance', 'Confidential', 'Legal: yes. Finance: yes', 'Low'),
 ('KD-12', 'When does Rewards launch, and what may Flexi say before then?', [69, 70, 71, 72], [],
  'Rewards is built and switched off everywhere. Flexi classifies it as disabled; the read-only availability check approved on 24 Dec 2026 lets Flexi see the master switch and changes nothing else.', 'None found.',
  ['A. Say nothing until launch (today’s behaviour).', 'B. A single "not available yet" sentence.'], 'A. Flexi already answers "Rewards are not available right now".', 'Product', 'Commercial', 'Legal: advisable (terms). Finance: yes', 'Low'),
 ('KD-13', 'Is insurance planned, and may Flexi mention it?', [85, 86], [],
  'Owner decision 2.5: insurance and wellness partnerships are being explored; planned and commercially unconfirmed.', 'None found.',
  ['A. Flexi says nothing about insurance (today’s behaviour).', 'B. An approved "being explored" sentence.'], 'A. Anything else risks describing a regulated product that does not exist.', 'Founder', 'Commercial', 'Legal: yes. Finance: yes', 'Low'),
 ('KD-14', 'What is the approved public description of FitFlex: where it operates, how it differs from a single gym membership, what the company offer is, and where to get the app?', [2, 4, 5, 81], [],
  'Canon documents describe positioning for internal use. The Android app is on Google Play (1.0.5, 7 Dec 2026); the iOS build is on TestFlight, not publicly released.', 'Canon value-proposition text is internal positioning ("premium lifestyle utility"), not customer wording.',
  ['A. Marketing writes four short approved statements.', 'B. Use the website text as it is.'], 'A. Four sentences unblock four articles and the two company articles already drafted.', 'Founder / Marketing', 'Public', 'Legal: no. Finance: no', 'High'),
 ('KD-15', 'Which sign-in and recovery methods do customers have today, and how do they change a phone number or email?', [7, 8, 9], [],
  'The app contains email and Google sign-up, plus a PIN and SMS-code identity that was deployed switched off. Phone and email are read-only in the profile and changed only through verification.', 'The app holds wording for both the old and the new sign-in; which one a customer sees depends on switches not confirmed here.',
  ['A. Product states which methods are on in production; articles follow.', 'B. Write for the new identity only, once it is switched on.'], 'A. It also settles the open point on the drafted "create an account" article.', 'Product', 'Public', 'Legal: no. Finance: no', 'High'),
 ('KD-16', 'How should Flexi explain the difference between a partner gym and a listed gym, gym badges, and what to do when a gym is not listed?', [25, 26, 27], [50],
  'The gym directory and claiming are on main with their switches off; business acceptance testing has not started. "Verified" appears in the app today.', 'Directory wording has not been through business review.',
  ['A. Wait for the directory’s business acceptance.', 'B. Explain "Verified" now; the rest after acceptance.'], 'B. Also supply the owner-side steps for a gym’s own passes (question 50).', 'Partnerships', 'Public', 'Legal: no. Finance: no', 'Medium'),
 ('KD-17', 'What should a member be told when check-in does not work: QR problems, no internet, browser check-in, a refusal, or a visit that was not recorded?', [30, 31, 32, 34], [33],
  'QR and browser check-in are live; a real gym run has not been done. The app has refusal reasons in code.', 'No approved customer wording per refusal reason; no procedure for a missing visit.',
  ['A. Run one real gym session, then approve wording per situation.', 'B. Publish a general "ask reception, then contact support" answer.'], 'A. Check-in answers are the ones members will ask at the door; they should be checked at a door.', 'Operations', 'Public', 'Legal: no. Finance: no', 'High'),
 ('KD-18', 'How do customers reach support, and when?', [90, 93, 94], [95],
  'The app has a Contact support action and a WhatsApp contact on the account-deletion screen. Support is the only product area confirmed for Flexi.', 'No approved channel list or hours exist in writing.',
  ['A. Operations supplies channels and hours.', 'B. "Use Contact support in the app", with no hours.'], 'A. Nearly every drafted answer ends by sending people to support; this is the most reused missing fact.', 'Operations', 'Public', 'Legal: no. Finance: no', 'High'),
 ('KD-19', 'What should Flexi say when steps are not counted or notifications do not arrive?', [74, 91], [],
  'Step counting and push are built; iOS push is not confirmed and neither has had a real-device check.', 'None found.',
  ['A. Real-device checks on Android and iPhone, then write.', 'B. Generic "check permissions" answers.'], 'A.', 'Product / Operations', 'Public', 'Legal: no. Finance: no', 'Low'),
]
covered = sorted(n for d in D for n in d[2]); blocked = sorted(i['number'] for i in INV if (i.get('originalReadiness') or i['readiness']) != 'ready_to_draft')  # the first plan's 64 (AI-2D2 keeps that on each item)
assert covered == blocked, (set(blocked) - set(covered), set(covered) - set(blocked))
assert sorted(n for d in D for n in d[3]) == sorted(n['number'] for n in E['notDrafted'])
o = ["# Flexi · knowledge decision backlog\n", "Prepared 2026-12-27 for product owner review. **Every decision below is open. Nothing is accepted by this document, and every recommendation is a proposal.**\n",
     f"The first-100 FAQ inventory holds {len(blocked)} blocked questions. They wait for {len(D)} underlying decisions. Five more questions were returned to blocked when the 36 ready ones were re-checked for batch 1; they are shown against the decision they belong to, so {len(blocked) + len(E['notDrafted'])} questions are covered in all.\n",
     "| ID | Decision | Blocked | Owner | Legal / finance review | Priority | Status |\n|---|---|---:|---|---|---|---|"]
for d in D: o.append(f"| {d[0]} | {d[1]} | {len(d[2]) + len(d[3])} | {d[8]} | {d[10]} | {d[11]} | Open |")
o.append(f"\nOrder suggested by how much each one unblocks and how often members will ask: " + ', '.join(d[0] for d in sorted(D, key=lambda d: ({'High': 0, 'Medium': 1, 'Low': 2}[d[11]], -(len(d[2]) + len(d[3]))))) + '.')
for d in D:
    keys = ', '.join(f"{n} `{BY[n]['articleKey']}`" for n in d[2]) + (''.join(f", {n} `{BY[n]['articleKey']}` (returned from the ready set)" for n in d[3]))
    o += [f"\n## {d[0]} · {d[1]}\n", f"| | |\n|---|---|\n| Decision ID | {d[0]} |\n| Business question | {d[1]} |\n| Affected FAQ keys | {keys} |\n| Articles blocked | {len(d[2]) + len(d[3])} |\n| Existing evidence | {d[4]} |\n| Conflicting information | {d[5]} |\n| Proposed options | {'<br>'.join(d[6])} |\n| Recommended option and why | {d[7]} |\n| Proposed decision owner | {d[8]} |\n| Business sensitivity | {d[9]} |\n| Legal or finance review | {d[10]} |\n| Priority | {d[11]} |\n| Decision status | **Open** |\n| Decision (owner to complete) | |"]
write('docs/ai/flexi-knowledge-decision-backlog-2026-12-27.md', '\n'.join(o))

# ── 3. product confirmation request ──────────────────────────────────────────
drafts_by = {}
for a in E['articles']: drafts_by.setdefault(a['productKey'], []).append(a['articleKey'])
LEVELS = 'restricted (nothing) · educational (explain, point to the right screen) · discovery (also show and recommend) · personalised (also a person’s own records) · transactional (also start an action)'
o = ["# Flexi · product confirmation request (25 product areas)\n", "Prepared 2026-12-27. **A request, not a record: no product is confirmed by this document.** The register in the code is unchanged: `support` is the only confirmed area.\n",
     "Two different things are shown for each area, and they are not the same. **Technical status** is whether the feature is built and switched on. **Commercial confirmation** is the business saying customers may be told about it. A feature can be built and switched on and still not be on commercial offer; Flexi treats it as unconfirmed until the business says otherwise.\n",
     f"Confirmation levels the owner can choose from: {LEVELS}.\n",
     "| # | Product area | Technical status | Controls | Commercial confirmation | Batch-1 drafts waiting on it | Proposed owner |\n|---:|---|---|---|---|---:|---|"]
for i, r in enumerate(REG, 1):
    n = NOTES.get(r['productKey'], {})
    o.append(f"| {i} | {n.get('name', r['productKey'])} (`{r['productKey']}`) | {r['classification']} | {', '.join(r['controls']) or 'none'} | {r['confirmation']} | {len(drafts_by.get(r['productKey'], []))} | {n.get('proposedOwner', '')} |")
for i, r in enumerate(REG, 1):
    n = NOTES.get(r['productKey'], {})
    o += [f"\n## {i}. {n.get('name', r['productKey'])}\n",
          f"| | |\n|---|---|\n| Key | `{r['productKey']}` |\n| Technical status (in the code) | {r['classification']} |\n| Switches that must be on | {', '.join(r['controls']) or 'None'} |\n| What Flexi could do if confirmed | {', '.join(r['permissions']) or 'Nothing'} |\n| Personal answers limited to | {', '.join(r['personalRoles']) or 'Not applicable'} |\n| Needs a per-person or per-gym check | {'Yes' if r['eligibility'] or r['commercial'] else 'No'} |\n| Commercial confirmation today | **{r['confirmation']}**{' (the only confirmed area)' if r['confirmation'] == 'confirmed' else ''} |\n| Source of truth | {n.get('authoritativeService', '')} |\n| Evidence held | {n.get('evidence', '')} |\n| Commercial restrictions noted | {n.get('commercialRestrictions') or 'None noted'} |\n| Decision asked for | {n.get('decisionRequired', '')} |\n| Batch-1 drafts for this area | {', '.join('`' + k + '`' for k in drafts_by.get(r['productKey'], [])) or 'None'} |\n| Proposed owner | {n.get('proposedOwner', '')} |\n| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |\n| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |\n| Confirmed by, date, evidence | |"]
assert len(REG) == 25
write('docs/ai/flexi-product-confirmation-request-2026-12-27.md', '\n'.join(o))
