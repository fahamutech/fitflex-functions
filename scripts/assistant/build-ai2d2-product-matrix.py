#!/usr/bin/env python3
"""Flexi AI-2D2 · product confirmation matrix: 25 product areas × five confirmation levels, with a recommended
initial level for each. A RECOMMENDATION DOCUMENT. It reads the register and changes nothing in it.
  docs/ai/flexi-ai2d2-product-confirmation-matrix-2026-12-27.md
Run: python3 scripts/assistant/build-ai2d2-product-matrix.py [--check]"""
import json, os, subprocess, sys
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
js = "import('./src/assistant/product-availability.mjs').then(m=>console.log(JSON.stringify({reg:m.registerSummary(),levels:m.CONFIRMATION_LEVELS})))"
X = json.loads(subprocess.check_output(['node', '-e', js], cwd=ROOT))
REG, LEVELS = X['reg'], X['levels']
NOTES = {p['productKey']: p for p in json.load(open(os.path.join(ROOT, 'src/assistant/planning/product-register-notes.json')))['products']}
ORDER = ['restricted', 'educational', 'discovery', 'personalised', 'transactional']
CAP = {'explain': 'explain how it works', 'direct': 'point to the right screen or to support', 'recommend': 'suggest an option', 'show': 'show live items from the service',
       'retrieve_personal': "read the signed-in person's own records", 'initiate_action': 'start an action for the person'}
# key -> (recommended level, focus, why, examples {level: text}, dependencies, decision required)
P, C, V = 'Partner acquisition', 'Customer acquisition', 'Commercial validation'
M = {
 'company_info': ('educational', C + ' · ' + P, 'First question of every visitor and prospective partner. No live data, no money.', {'educational': '"FitFlex Africa is a fitness and wellness platform in Tanzania…" (needs KD-14 wording)'}, 'KD-14 public wording.', 'Approve the public description and confirm at Educational.'),
 'support': ('educational', C, 'Already confirmed. Stays the only confirmed destination under the current authorisation.', {'educational': '"You can reach the FitFlex team through the support page. I have not opened a case for you."'}, 'KD-18 channels and hours.', 'None now: already confirmed. Channels and hours are KD-18.'),
 'registration': ('educational', C + ' · ' + P, 'Sign-up help converts visitors of every role. Steps come from released screens.', {'educational': '"Open the FitFlex app and sign up with your email address or with Google."'}, 'KD-15 live sign-in methods.', 'Confirm at Educational once KD-15 is answered.'),
 'platform_pass': ('educational', C + ' · ' + V, 'Explaining the pass is the core customer pitch. Showing live prices or a person\'s pass needs the service connection (AI-3), which is not authorised.', {'educational': '"A FitFlex pass lets you visit partner gyms that accept it…"', 'discovery': '"Here are the passes and today\'s prices." (needs AI-3)', 'personalised': '"You have 4 visits left until 31 January." (needs AI-3)'}, 'KD-08 tiers; AI-3 for anything live.', 'Confirm at Educational without numbers; revisit at AI-3.'),
 'gym_discovery': ('educational', C + ' · ' + P, 'Tells people how to find a gym; a listed, verified gym is also a partner benefit. Showing actual gyms needs AI-3.', {'educational': '"Open the gyms list and search by name or area."', 'discovery': '"Gyms near Mikocheni: …" (needs AI-3)'}, 'KD-16 badge wording; AI-3 for live lists.', 'Confirm at Educational.'),
 'gym_access': ('educational', C, 'Which gyms a pass covers is asked before buying. The answer is a pointer to the per-pass list.', {'educational': '"Open your pass and tap View gyms."', 'personalised': '"Your pass covers these 12 gyms." (needs AI-3)'}, 'Per-gym agreements are read from the service only.', 'Confirm at Educational.'),
 'check_in': ('educational', C, 'Needed at the gym door. Protected area: wording must be checked against the live gate.', {'educational': '"Show your FitFlex QR code at reception, or scan the QR code at the gym entrance."', 'personalised': '"Your last check-in was today at 07:12." (needs AI-3)'}, 'KD-17 real gym run.', 'Confirm at Educational after the gym run.'),
 'payments': ('restricted', V, 'Collection is in the provider\'s test environment. Until live collection is on, Flexi should say nothing beyond the conservative fallback.', {'restricted': '"I can\'t check a payment from here. If money has already left your account, do not pay again: contact FitFlex support."', 'educational': '"If the app says the payment did not go through, no money was taken." (after go-live)'}, 'KD-09; live collection; Finance approval; KB-06 enhanced approval.', 'Keep Restricted. Decide the date to move to Educational.'),
 'refunds': ('restricted', V, 'No written policy, and refunds are paid by hand. Any statement is a liability.', {'restricted': 'Support reply only.', 'educational': '"Open the payment in the app and ask for a refund." (after KD-04)'}, 'KD-04 written policy; counsel.', 'Keep Restricted until KD-04.'),
 'trainers': ('educational', C + ' · ' + P, 'Finding and booking a trainer is drafted from released screens; trainer supply is a partner-acquisition aim.', {'educational': '"Tap Find a trainer in the app."', 'discovery': '"Trainers at this gym: …" (needs AI-3)'}, 'KD-05 cancellation rule; KD-03 for "become a trainer".', 'Confirm at Educational, excluding cancellation rules.'),
 'marketplace': ('educational', V, 'Readiness is recorded as conditional (manual payments). How-it-works only; no delivery or returns promise.', {'educational': '"Open My orders in the shop and tap the order."', 'discovery': '"Protein products in stock: …" (needs AI-3)'}, 'KD-06 open/closed and policies.', 'Decide whether the shop is on customer offer; if yes, Educational.'),
 'activities': ('educational', C, 'Low commercial risk; helps retention. Privacy wording needs care (location, steps).', {'educational': '"Open Activity in the app and tap Log activity."', 'personalised': '"You have logged 3 workouts this week." (needs AI-3)'}, 'KD-19 device checks; privacy approval for record-activity.', 'Confirm at Educational.'),
 'events': ('educational', C + ' · ' + V, 'Events are switched on with test-environment payments. Explain registration and handover; no refund promise.', {'educational': '"Open the event in the app and look at Your result."', 'discovery': '"Upcoming events: …" (needs AI-3)'}, 'KD-07; live collection for paid events.', 'Decide whether events are on public offer; if yes, Educational.'),
 'gym_custom_passes': ('educational', P + ' · ' + V, 'A gym selling its own pass through FitFlex is a strong partner pitch. Prices are per gym and come from the service only.', {'educational': '"Some gyms sell their own plans in the app. The gym\'s page shows them."'}, 'KD-16 owner-side steps (question 50); KD-08 how it sits beside the FitFlex pass.', 'Confirm at Educational after KD-08 and KD-16.'),
 'corporate_wellness': ('educational', C + ' · ' + V, 'Members with a sponsor need to know how a benefit is used. Company-specific pricing is confidential and never served.', {'educational': '"A benefit is used automatically when you check in at a gym or finish a trainer session."'}, 'KD-14 company wording; KD-01 for what a sponsor sees.', 'Confirm at Educational; nothing partner-specific.'),
 'gym_owner_tools': ('educational', P, 'Helps a new partner gym get started (staff, check-ins, photos). Settlement figures are never explained by Flexi.', {'educational': '"Open Manage staff and tap Add staff."'}, 'KD-10 payouts and statements; KD-03 joining.', 'Confirm at Educational, excluding payouts.'),
 'vendor_tools': ('educational', P, 'Helps a new vendor list and fulfil. Commission is confidential.', {'educational': '"Open your orders in your vendor tools."'}, 'KD-10, KD-11.', 'Confirm at Educational, excluding payouts and commission.'),
 'privacy': ('restricted', V, 'Texts are drafts pending Tanzanian counsel.', {'restricted': 'Support reply only.', 'educational': '"You can read how FitFlex uses your information in the privacy policy in the app." (after counsel)'}, 'KD-01; counsel.', 'Keep Restricted until counsel signs off.'),
 'terms': ('restricted', V, 'As for privacy.', {'restricted': 'Support reply only.', 'educational': '"The terms are in the app." (after counsel)'}, 'KD-02; counsel.', 'Keep Restricted until counsel signs off.'),
 'rewards': ('restricted', V, 'Built and switched off everywhere.', {'restricted': '"That isn\'t available right now."'}, 'KD-12; the Rewards switch; the read-only availability check (functions#506, not merged).', 'Keep Restricted.'),
 'gym_directory': ('restricted', P, 'Switched off; business acceptance not started. Valuable for partner acquisition once open.', {'restricted': 'Nothing.', 'educational': '"A listed gym is shown for information only." (after acceptance)'}, 'KD-16; directory acceptance.', 'Keep Restricted until the directory opens.'),
 'partner_plans': ('restricted', P + ' · ' + V, 'Switched off; partner pricing is confidential until published.', {'restricted': 'Nothing.'}, 'Partner monetisation decisions; KD-11.', 'Keep Restricted.'),
 'programmes': ('restricted', V, 'Switched off.', {'restricted': 'Nothing.'}, 'Programmes pre-flag gates.', 'Keep Restricted.'),
 'insurance': ('restricted', V, 'Planned only; a regulated product.', {'restricted': 'Nothing. Flexi does not confirm that it is planned.'}, 'KD-13; counsel.', 'Keep Restricted.'),
 'partner_insights': ('restricted', P, 'Planned only; not offered.', {'restricted': 'Nothing.'}, 'None yet.', 'Keep Restricted.'),
}
assert sorted(M) == sorted(r['productKey'] for r in REG) and len(REG) == 25
rec = {l: [k for k in M if M[k][0] == l] for l in ORDER}
o = ["# Flexi · product confirmation matrix (25 product areas, five levels)\n",
     "Prepared 2026-12-27. **Recommendations only. The product confirmation register in the code is not changed by this document, and no product is confirmed by it.** Support remains the only confirmed destination under the current authorisation.\n",
     "## The five levels\n", "| Level | What Flexi may do |\n|---|---|",
     "| Restricted | Nothing about the product. A neutral reply that does not confirm it exists, or the support reply. |"]
for l in ORDER[1:]: o.append(f"| {l.capitalize()} | {'; '.join(CAP[c] for c in LEVELS[l])} |")
o += ["\nA level never gives more than the product area itself supports, and never overrides a switch that is off. Discovery and above need Flexi to read live data from FitFlex services (phase AI-3), which is **not authorised**; so the highest level that can be used today is Educational.\n",
      "## Recommended initial levels\n", "| Recommended level | Product areas | Count |\n|---|---|---:|"]
for l in ORDER: o.append(f"| {l.capitalize()} | {', '.join(NOTES.get(k, {}).get('name', k) for k in rec[l]) or 'None'} | {len(rec[l])} |")
o += ["\nThe recommendation follows the three stated aims: partner acquisition, customer acquisition and commercial validation. Areas that help someone join or get started are recommended at Educational. Areas where a wrong sentence costs money or creates a legal position (payments, refunds, privacy, terms) and areas that are switched off stay Restricted.\n",
      "| # | Product area | Technical status | Confirmed today | Recommended initial level | Serves | Decision required |\n|---:|---|---|---|---|---|---|"]
for i, r in enumerate(REG, 1):
    k = r['productKey']; m = M[k]
    o.append(f"| {i} | {NOTES.get(k, {}).get('name', k)} (`{k}`) | {r['classification']}{' · needs ' + ', '.join(r['controls']) if r['controls'] else ''} | {r['confirmation']} | **{m[0].capitalize()}** | {m[1]} | {m[5]} |")
for i, r in enumerate(REG, 1):
    k = r['productKey']; m = M[k]; n = NOTES.get(k, {}); has = set(r['permissions'])
    o += [f"\n## {i}. {n.get('name', k)} (`{k}`)\n",
          f"**Recommended initial level: {m[0].capitalize()}.** {m[2]}\n",
          f"| | |\n|---|---|\n| Technical status | {r['classification']} |\n| Switches that must be on | {', '.join(r['controls']) or 'None'} |\n| Commercial confirmation today | {r['confirmation']} |\n| Evidence | {n.get('evidence') or 'See the register notes.'} |\n| Commercial restrictions | {n.get('commercialRestrictions') or 'None noted'} |\n| Outstanding dependencies | {m[4]} |\n| Business decision required | {m[5]} |\n",
          "| Level | Permitted capabilities | Prohibited | Customer-facing example |\n|---|---|---|---|"]
    prev = None
    for l in ORDER:
        allowed = [c for c in LEVELS[l] if c in has]
        banned = [c for c in CAP if c not in allowed]
        same = prev is not None and allowed == prev and l != 'restricted'
        ex = m[3].get(l) or ('Same as the level above: this area has nothing more to offer at this level.' if same else ('Not available before AI-3.' if l in ('discovery', 'personalised', 'transactional') else '—'))
        o.append(f"| {l.capitalize()}{' ← recommended' if l == m[0] else ''} | {'; '.join(CAP[c] for c in allowed) or 'Nothing'} | {'; '.join(CAP[c] for c in banned) or 'Nothing'}{'; prices, fees and policy promises in every case' if l != 'restricted' else ''} | {ex} |")
        prev = allowed
    o.append("\nOwner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:")
text = '\n'.join(o).rstrip() + '\n'
rel = 'docs/ai/flexi-ai2d2-product-confirmation-matrix-2026-12-27.md'; p = os.path.join(ROOT, rel)
if '--check' in sys.argv: sys.exit(0 if os.path.exists(p) and open(p).read() == text else 1)
open(p, 'w').write(text); print(rel, {l: len(rec[l]) for l in ORDER})
