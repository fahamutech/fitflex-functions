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
