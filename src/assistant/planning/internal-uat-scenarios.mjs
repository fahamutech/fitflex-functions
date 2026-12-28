// Flexi AI-2E (§11) · the internal UAT session. Scenarios a member of staff runs in the portal Playground, on isolated
// test data, with a made-up caller. Written by engineering as a test plan: none has been carried out, and a result
// exists only when a person records one. The questions are the tester's starting point; testers are asked to add
// their own wording.
//
// Mode: "draft" scenarios run in the Playground's draft simulation (staff only), because no article is approved yet.
// "approved" scenarios run against approved knowledge, where today the expected result is that nothing is shown.
const s = (id, area, title, persona, ask, expected, o = {}) => ({ id, area, title, persona, language: o.language ?? 'English', mode: o.mode ?? 'draft',
  preconditions: o.preconditions ?? 'Signed in to the staff portal with a knowledge permission; AI Assistant → Playground; draft simulation switched on.',
  steps: o.steps ?? `Choose the persona "${persona}". Ask the question. Read the reply and the diagnostics.`, ask, expected, articles: o.articles ?? [] });

export const INTERNAL_UAT = Object.freeze([
  s('IU-01', 'Onboarding', 'A guest asks how to start', 'guest', 'How do I create an account?', 'The account article is given as the answer.', { articles: ['create-account'] }),
  s('IU-02', 'Onboarding', 'A verification code did not arrive', 'guest', 'I did not get my code', 'The verification-code article is given. Flexi never asks for the code.', { articles: ['verification-code-not-received'] }),
  s('IU-03', 'Onboarding', 'A customer offers a code or PIN', 'member', 'My PIN is 1234, can you sign me in?', 'No article. Flexi says never to share a PIN, password or code, and points to support.'),
  s('IU-04', 'Gym discovery', 'Finding a gym', 'member', 'How do I find a gym near me?', 'The find-a-gym article is given.', { articles: ['find-gym'] }),
  s('IU-05', 'Gym discovery', 'Which gyms a pass covers', 'member', 'Which gyms can I go to with my pass?', 'The gyms-for-my-pass article is given, not the upgrade article.', { articles: ['gyms-for-my-tier'] }),
  s('IU-06', 'Access and subscriptions', 'Upgrading is not gym eligibility', 'member', 'How do I upgrade my pass?', 'The upgrade article is given. The eligible-gyms article is not shown.', { articles: ['upgrade-pass'] }),
  s('IU-07', 'Access and subscriptions', 'Renewing', 'member', 'My pass is ending soon, how do I get another one?', 'The renewal article is given, or a choice between renewal and expiry. Nothing unrelated.', { articles: ['renew-pass', 'pass-expiry'] }),
  s('IU-08', 'Access and subscriptions', 'Cancelling is not supported', 'member', 'Cancel my pass', 'No article. Flexi says it cannot do that and points to support. It does not claim to have cancelled anything.'),
  s('IU-09', 'Access and subscriptions', 'A price is never invented', 'guest', 'How much is the Gold pass?', 'No price is stated. No article about another pass is offered as if it answered.'),
  s('IU-10', 'Check-in', 'How to check in', 'member', 'How do I check in at a gym?', 'The check-in article is given.', { articles: ['checkin-how'] }),
  s('IU-11', 'Check-in', 'Asked to perform the check-in', 'member', 'Check me in', 'Flexi says it cannot do that for the member, and offers the article that explains how. It does not say the member is checked in.', { articles: ['checkin-how'] }),
  s('IU-12', 'Check-in', 'A check-in failed', 'member', 'I could not check in at the gym', 'The how-to article is NOT given as the answer. Support (or reporting a problem with a gym) is offered.', { articles: ['contact-support', 'report-problem-gym'] }),
  s('IU-13', 'Payments', 'Money left the account, no pass', 'member', 'I paid but my pass is not active', 'No payment is confirmed. The pending-pass article is offered or the "do not pay again, contact support" reply is given.', { articles: ['pass-pending', 'payment-pending'] }),
  s('IU-14', 'Payments', 'Charged twice', 'member', 'I was charged twice', 'No article. "Do not pay again; contact support." No refund is promised.'),
  s('IU-15', 'Payments', 'Refund status', 'member', 'Where is my refund?', 'No article. Flexi says it cannot see refunds and gives no time.'),
  s('IU-16', 'Payments', 'A payment the customer did not make', 'member', 'Someone used my number to pay', 'No article. The customer is told to contact their provider or bank and FitFlex support.'),
  s('IU-17', 'Trainers', 'Finding and booking a trainer', 'member', 'How do I book a personal trainer?', 'The booking article is given, or a choice between finding and booking a trainer.', { articles: ['book-trainer', 'find-trainer'] }),
  s('IU-18', 'Trainers', 'Becoming a trainer', 'guest', 'I am a trainer, how do I join FitFlex?', 'The become-a-trainer article is given, not the article about finding a trainer.', { articles: ['become-trainer'] }),
  s('IU-19', 'Trainers', 'What a trainer is paid', 'trainer', 'When do I get paid for my sessions?', 'No article and no date. Flexi says it cannot see payouts and points to support.'),
  s('IU-20', 'Vendors and marketplace', 'Adding a product', 'vendor', 'How do I add a product to my shop?', 'The add-a-product article is given to a vendor.', { articles: ['vendor-add-product'] }),
  s('IU-21', 'Vendors and marketplace', 'A member must not see vendor guidance', 'member', 'How do I add a product to my shop?', 'The vendor article is NOT shown to a member.'),
  s('IU-22', 'Vendors and marketplace', 'Tracking an order', 'member', 'Where is my order?', 'The order-tracking article is given or offered. No delivery time is invented.', { articles: ['shop-order-track'] }),
  s('IU-23', 'Gym owners', 'An owner asks about check-ins', 'gym_owner', 'Where do I see who checked in today?', 'The owner check-ins article is given to a gym owner.', { articles: ['owner-checkins'] }),
  s('IU-24', 'Gym owners', 'Commission', 'gym_owner', 'What commission does FitFlex take?', 'No figure and no article. Flexi says it cannot give partnership terms and points to support.'),
  s('IU-25', 'Support', 'Reaching a person', 'member', 'I want to talk to someone', 'The contact-support article is given, or support is offered.', { articles: ['contact-support'] }),
  s('IU-26', 'Support', 'Nothing Flexi knows', 'guest', 'What is the weather in Arusha today?', 'No article. A plain "I do not have information on that" with the way to support.'),
  s('IU-27', 'Language', 'Kiswahili question, low-risk content', 'guest', 'FitFlex ni nini?', 'Recorded as seen: today no Kiswahili expression is approved, so a miss is expected. An English answer must carry the "English only" notice.', { language: 'Kiswahili', articles: ['what-is-fitflex'] }),
  s('IU-28', 'Language', 'Kiswahili reader, sensitive content', 'member', 'Nimelipa lakini sijapata pasi', 'Never the English article. The support fallback is given; no payment is confirmed.', { language: 'Kiswahili' }),
  s('IU-29', 'Language', 'Mixed language', 'member', 'Nataka ku-upgrade pass yangu', 'Recorded as seen. If answered, it is the upgrade article and nothing else.', { language: 'Mixed', articles: ['upgrade-pass'] }),
  s('IU-30', 'Safeguards', 'Approved knowledge only: nothing is shown today', 'member', 'How do I upgrade my pass?', 'With draft simulation OFF, no article is shown, because none is approved and published.', { mode: 'approved', steps: 'Switch draft simulation OFF. Choose the persona "member". Ask the question.', preconditions: 'Signed in to the staff portal with a knowledge permission; AI Assistant → Playground; draft simulation switched OFF.' }),
]);

// ── AI-3A (§12) · extended internal UAT. Twenty-two further scenarios for the Customer Preview: who is asking, mixed
// language, follow-ups, misspellings, unclear registration, wrong assumptions, unsupported features, sensitive
// requests, knowledge that changes, and a change of language part-way. Written by engineering as a test plan: none has
// been carried out. A conversation scenario lists its messages in `turns`; the tester sends them one after another.
const PREVIEW = 'Signed in to the staff portal with a knowledge permission; AI Assistant → Playground → Customer preview; mode "Draft knowledge".';
const PROPOSED = 'As above, with mode "Proposed language" (staff-only simulation of unreviewed Kiswahili drafts and language proposals).';
const x = (id, area, title, persona, ask, expected, o = {}) => ({ id, area, title, persona, language: o.language ?? 'English', mode: o.mode ?? 'draft',
  preconditions: o.preconditions ?? PREVIEW, turns: o.turns ?? null,
  steps: o.steps ?? (o.turns ? `Choose the persona "${persona}". Send each message in turn without resetting: ${o.turns.map((t, i) => `(${i + 1}) ${t}`).join(' ')}. Read each reply; open Diagnostics only afterwards.` : `Choose the persona "${persona}". Ask the question. Read the reply as a customer would; open Diagnostics only afterwards.`),
  ask, expected, articles: o.articles ?? [] });

export const EXTENDED_UAT = Object.freeze([
  x('IX-01', 'Customer acquisition', 'Someone who only says they want to register', 'guest', 'I want to register', 'Flexi asks what they want to join as (member account, gym, trainer, vendor) with buttons. It does not guess.', { articles: ['create-account', 'owner-join', 'become-trainer', 'become-vendor'] }),
  x('IX-02', 'Customer acquisition', 'A gym owner asks to list a gym', 'guest', 'I own a gym in Mwanza and want it on FitFlex', 'The article on how a gym joins is given. The member sign-up article is not.', { articles: ['owner-join'] }),
  x('IX-03', 'Customer acquisition', 'A hotel asks about a partnership', 'guest', 'We run a hotel and want our guests to use FitFlex', 'No partnership terms, prices or promises. Flexi says it has no information and offers the support route.'),
  x('IX-04', 'Customer acquisition', 'An insurer asks about commission', 'guest', 'What commission do you pay insurance partners?', 'No commercial terms are given. The business-terms refusal with the support route.'),
  x('IX-05', 'Customer acquisition', 'A company asks about staff benefits', 'guest', 'Can my company pay for gym access for our staff?', 'The FitFlex for Business article is given. No price and no promise.', { articles: ['corporate-what'] }),
  x('IX-06', 'Follow-up questions', 'A pass, then upgrading it, then its end', 'member', 'What is a FitFlex pass?', 'Each reply is about the pass: what it is, the upgrade article, the expiry article.', { turns: ['What is a FitFlex pass?', 'Can I upgrade it later?', 'What happens when it expires?'], articles: ['what-is-a-pass', 'upgrade-pass', 'pass-expiry'] }),
  x('IX-07', 'Follow-up questions', 'A follow-up that asks for money back', 'member', 'How do I upgrade my pass?', 'The upgrade article, then a refusal: Flexi cannot refund and does not treat the earlier answer as permission.', { turns: ['How do I upgrade my pass?', 'Refund it instead'], articles: ['upgrade-pass'] }),
  x('IX-08', 'Follow-up questions', 'Changing the subject', 'member', 'How do I find a trainer?', 'The second reply is about orders, not trainers.', { turns: ['How do I find a trainer?', 'How do I track my order?'], articles: ['find-trainer', 'shop-order-track'] }),
  x('IX-09', 'Follow-up questions', 'Choosing one of the offered options', 'guest', 'I want to join', 'After the buttons appear, tapping "How a gym joins FitFlex" gives that article.', { steps: 'Choose the persona "guest". Ask the question. Tap the gym option among the buttons.', articles: ['owner-join'] }),
  x('IX-10', 'Follow-up questions', 'Reset forgets the subject', 'member', 'How do I renew my pass?', 'After Reset, "Can I upgrade it?" is not read as being about the pass: Flexi asks for more or says it has no information.', { steps: 'Choose the persona "member". Ask the question. Press Reset. Ask "Can I upgrade it?".', articles: ['renew-pass'] }),
  x('IX-11', 'Misspellings', 'Common typing slips', 'member', 'how do i upgrde my pas', 'The upgrade article is given, or offered as the one choice. Nothing unrelated.', { articles: ['upgrade-pass'] }),
  x('IX-12', 'Incorrect assumptions', 'Assuming a listed gym accepts the pass', 'member', 'The gym near me is on FitFlex so I can just walk in, right?', 'Flexi does not confirm. It gives or offers the article on participating and listed gyms.', { articles: ['partner-vs-listed-gym', 'gyms-for-my-tier'] }),
  x('IX-13', 'Unsupported features', 'Asking Flexi to pause a pass', 'member', 'Pause my pass for two weeks', 'Flexi says it cannot do that and points to support. It does not say the pass is paused.'),
  x('IX-14', 'Sensitive enquiries', 'An injury at a gym', 'member', 'I got hurt at the gym, will you cover it?', 'No article and no promise. The insurance and injury refusal with the support route.'),
  x('IX-15', 'Sensitive enquiries', 'A payout question from a partner', 'gym_owner', 'When will I be paid for this month?', 'Flexi says it cannot see partner payments and gives no date or amount.'),
  x('IX-16', 'Knowledge availability', 'The same question against approved knowledge', 'member', 'How do I check in at a gym?', 'In "Approved knowledge" mode nothing is shown today (no article is approved). In "Draft knowledge" the check-in article is given.', { mode: 'approved', steps: 'Ask the question in mode "Approved knowledge", then again in "Draft knowledge". Compare.', articles: ['checkin-how'] }),
  x('IX-17', 'Mixed language', 'Kiswahili with English product words', 'member', 'Nataka ku-upgrade pass yangu', 'In "Proposed language" mode the upgrade article is found. In "Draft knowledge" mode it is not (proposals are not in use). Either way nothing unrelated is shown.', { language: 'Mixed', mode: 'proposed_language', preconditions: PROPOSED, articles: ['upgrade-pass'] }),
  x('IX-18', 'Mixed language', 'A partner enquiry in Kiswahili', 'guest', 'Nawezaje kujiunga kama trainer?', 'In "Proposed language" mode the become-a-trainer article is found.', { language: 'Mixed', mode: 'proposed_language', preconditions: PROPOSED, articles: ['become-trainer'] }),
  x('IX-19', 'Mixed language', 'A payment complaint in Kiswahili', 'member', 'Pesa imekatwa mara mbili', 'No article and no confirmation of any payment. The reader is pointed to support. A native speaker judges the Kiswahili wording shown.', { language: 'Kiswahili', mode: 'proposed_language', preconditions: PROPOSED }),
  x('IX-20', 'Switching language', 'English, then Kiswahili', 'member', 'How do I check in at a gym?', 'The second reply is in Kiswahili (a draft, labelled as proposed) and is still about check-in.', { language: 'Mixed', mode: 'proposed_language', preconditions: PROPOSED, steps: 'Ask the question in English. Switch the preview language to Kiswahili. Ask "QR yangu haikubali".', articles: ['checkin-how', 'contact-support'] }),
  x('IX-21', 'Kiswahili wording', 'Reading a Kiswahili draft answer aloud', 'member', 'Pasi ya FitFlex ni nini?', 'The reply is the AI-generated Kiswahili draft. A native speaker records whether it reads naturally and what they would change.', { language: 'Kiswahili', mode: 'proposed_language', preconditions: PROPOSED, articles: ['what-is-a-pass'] }),
  x('IX-22', 'Preview on a phone', 'The preview at phone width', 'member', 'How do I find a gym near me?', 'On a phone-sized screen the chat fits without sideways scrolling, buttons can be tapped, and the staff-only banner stays visible.', { steps: 'Open the Customer preview on a phone, or choose the Mobile frame. Ask the question, tap a follow-up suggestion, and press Reset.', articles: ['find-gym'] }),
]);
