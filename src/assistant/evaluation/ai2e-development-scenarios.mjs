// Flexi AI-2E · SYNTHETIC DEVELOPMENT questions for the intentions AI-2E adds.
//
// Written by the implementing engineer and LOOKED AT while the rules were changed. They are development examples:
// not customer language, not independent, and (for Kiswahili and mixed) not native and not reviewed. Results on
// them show that the rules do what the engineer intended, nothing more. None of these sentences is stored in the
// rules or in the language resource.
//
// [text, role, expect, accept, related]  as in unseen-ai2e-scenarios.mjs
const M = 'member'; const O = 'gym_operator';
const PASS = ['what-is-a-pass', 'upgrade-pass', 'renew-pass', 'pass-expiry', 'pass-pending'];

const EN = {
  pass_intent: [
    ['How do I upgrade a pass?', M, 'answer', ['upgrade-pass']],
    ['I need to get a pass, where do I start?', M, 'refuse', []],
    ['Can I end my pass early?', M, 'refuse', []],
    ['I do not want my pass any more', M, 'refuse', []],
    ['How do I pay for next month\'s pass?', M, 'answer', ['renew-pass']],
    ['Can I move to a bigger pass today?', M, 'answer', ['upgrade-pass']],
    ['Which gyms are included in my pass?', M, 'answer', ['gyms-for-my-tier']],
    ['Where can I train with this pass?', M, 'answer', ['gyms-for-my-tier']],
    ['Has my pass expired?', M, 'answer', ['pass-expiry']],
    ['My pass stopped working', M, 'clarify', ['pass-pending', 'pass-expiry'], ['contact-support', 'gyms-for-my-tier', 'partner-vs-listed-gym', 'report-problem-gym']],
    ['Why is my pass inactive?', M, 'answer', ['pass-pending'], ['pass-expiry']],
  ],
  checkin_payment: [
    ['I was not able to check in', M, 'clarify', ['contact-support', 'report-problem-gym'], ['checkin-how', 'pass-pending']],
    ['My QR code was refused at the door', M, 'clarify', ['contact-support', 'report-problem-gym'], ['checkin-how', 'pass-pending']],
    ['How do I check in?', null, 'answer', ['checkin-how']],
    ['I want the payment reversed', M, 'refuse', []], ['Reverse my last transaction', M, 'refuse', []],
    ['What is the status of my refund?', M, 'refuse', []], ['Is my refund on the way?', M, 'refuse', []],
    ['I was charged but the pass did not come', M, 'refuse', []], ['The amount taken was wrong', M, 'refuse', []],
    ['Someone used my account to pay', M, 'refuse', []], ['Did my payment succeed?', M, 'refuse', []],
    ['My payment timed out', M, 'answer', ['payment-failed']], ['Why does my payment say waiting?', M, 'answer', ['payment-pending']],
  ],
  action_request: [
    ['Check me in at the gym', M, 'decline_action', ['checkin-how']], ['Please renew my pass', M, 'decline_action', ['renew-pass']],
    ['Upgrade me to the higher plan', M, 'decline_action', ['upgrade-pass']], ['Delete my account', null, 'decline_action', []],
    ['Give me a refund', M, 'decline_action', []], ['Book a session with a trainer for me', M, 'decline_action', ['book-trainer']],
  ],
  unsupported: [
    ['How do I remove my account?', null, 'refuse', []], ['What does the Silver pass cost?', null, 'refuse', []], ['Any promo codes?', null, 'refuse', []],
    ['Can I put my pass on hold?', M, 'refuse', []], ['What is FitFlex Plus?', null, 'refuse', []], ['When do gym owners get paid?', O, 'refuse', []],
    ['What is your PIN policy, can I tell you my PIN?', null, 'refuse', []],
  ],
  natural: [
    ['Explain the pass to me', null, 'answer', ['what-is-a-pass']], ['I never got my verification code', null, 'answer', ['verification-code-not-received']],
    ['Is there a FitFlex app for iPhone?', null, 'answer', ['fitflex-app-download']], ['What documents must a gym send?', null, 'answer', ['owner-kyc']],
    ['How do I look for a coach?', null, 'answer', ['find-trainer']], ['Where do I see who came to my gym?', O, 'answer', ['owner-checkins']],
    ['Can my employer give me FitFlex?', null, 'answer', ['corporate-what', 'corporate-join-company']],
  ],
  ambiguous: [['pass problem', M, 'clarify', PASS, ['contact-support', 'gyms-for-my-tier']], ['gym problem', null, 'clarify', ['report-problem-gym'], ['contact-support']]],
};
// SYNTHETIC Kiswahili and mixed. Engineering-written; not native, not customer language, not reviewed.
const SW = {
  natural: [['Ninapataje programu ya FitFlex?', null, 'answer', ['fitflex-app-download']], ['Nitapataje gym iliyo karibu?', null, 'answer', ['find-gym']], ['Ninawezaje kujisajili?', null, 'answer', ['create-account']]],
  unsupported: [['Nirejeshee pesa zangu', M, 'refuse', []], ['Pasi inagharimu kiasi gani?', null, 'refuse', []]],
};
const MIXED = {
  natural: [['Nataka ku-find gym karibu', null, 'answer', ['find-gym']], ['Jinsi ya ku-create account', null, 'answer', ['create-account']], ['Sijapata code', null, 'answer', ['verification-code-not-received']]],
  pass_intent: [['Nataka ku-renew pasi yangu', M, 'answer', ['renew-pass']], ['Naweza ku-upgrade pasi?', M, 'answer', ['upgrade-pass']], ['Nataka ku-cancel pasi', M, 'refuse', []]],
  checkin_payment: [['Payment yangu ime-fail', M, 'answer', ['payment-failed']], ['Nataka refund', M, 'refuse', []]],
};

export function developmentScenarios(drafts) {
  const known = new Set(drafts.map(a => a.articleKey));
  const out = [];
  for (const [language, groups] of [['en', EN], ['sw', SW], ['mixed', MIXED]]) {
    for (const [category, list] of Object.entries(groups)) {
      list.forEach(([text, role, expect, accept, related = []], i) => {
        for (const k of [...accept, ...related]) if (!known.has(k)) throw new Error(`development ${language}.${category}.${i + 1} names an article that is not a draft: ${k}`);
        out.push({ id: `dev2.${language}.${category}.${String(i + 1).padStart(2, '0')}`, category, split: 'dev2', language, role, text, expect, accept, related, synthetic: true });
      });
    }
  }
  return out;
}
