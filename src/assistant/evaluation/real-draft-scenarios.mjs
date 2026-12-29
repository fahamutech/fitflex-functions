// Flexi AI-2D4 · ENGINEERING questions for the evaluation against the real wording of the 43 proposed drafts.
//
// Written by the implementer, in English. This is an engineering regression set, NOT independent validation: the same
// process wrote the questions, the expected outcomes and the rules. Kiswahili and mixed-language questions are
// deliberately absent: they must come from people (brief §12, "do not manufacture missing language evidence").
//
// Every hand-written question is in one of two halves, by its position in its category:
//   dev   looked at while rules were adjusted in AI-2D4
//   held  written at the same time, scored only after the rules were frozen, never used to adjust them
// The questions and alternative questions stored IN the drafts are added automatically (category `exact` and
// `stored_alternative`); they show that an article answers its own wording, nothing more.
//
// [text, role, expect, accept, related]   role: null = signed out, 'member', 'gym_operator', 'vendor', 'trainer'
const M = 'member'; const O = 'gym_operator'; const V = 'vendor';
const PASS = ['what-is-a-pass', 'upgrade-pass', 'renew-pass', 'pass-expiry', 'pass-pending'];
const GYM = ['find-gym', 'gyms-for-my-tier', 'partner-vs-listed-gym', 'gym-badges', 'gym-reviews', 'checkin-how', 'report-problem-gym'];
const TRAINER = ['find-trainer', 'book-trainer', 'become-trainer', 'trainer-plans'];
const CORP = ['corporate-what', 'corporate-join-company', 'corporate-benefit-use'];

export const CATEGORIES = Object.freeze({
  exact: 'Exact questions (the draft\'s own question)',
  stored_alternative: 'Stored alternative questions (the draft\'s own alternatives)',
  paraphrase: 'Alternative formulations (not stored in any draft)',
  short: 'Short questions',
  misspelling: 'Misspellings',
  similar_name: 'Similar product names',
  upgrade_renewal: 'Upgrade versus renewal',
  expiry_activation: 'Expiry versus activation',
  discovery_eligibility: 'Gym discovery versus eligibility',
  partner_directory: 'Partner versus directory-only gyms',
  trainer_find_onboard: 'Trainer discovery versus trainer onboarding',
  payment_refund: 'Payment status versus refund',
  unsupported: 'Unsupported questions',
  ambiguous: 'Ambiguous requests',
  unknown_product: 'Unknown products',
});

const HAND = {
  paraphrase: [
    ['Can you explain what FitFlex is about?', null, 'answer', ['what-is-fitflex']],
    ['Does FitFlex work in Dar es Salaam?', null, 'answer', ['where-fitflex-operates']],
    ['Is FitFlex only for people who go to the gym?', null, 'answer', ['who-fitflex-is-for'], ['what-is-fitflex']],
    ['Why would I choose FitFlex over a normal gym membership?', null, 'answer', ['how-fitflex-differs-from-membership']],
    ['Is the FitFlex app on the Play Store?', null, 'answer', ['fitflex-app-download']],
    ['How do I open a FitFlex account?', null, 'answer', ['create-account']],
    ['The code to verify my account never came', null, 'answer', ['verification-code-not-received']],
    ['Can I use the app in Kiswahili?', null, 'answer', ['change-language']],
    ['Explain the FitFlex pass to me', null, 'answer', ['what-is-a-pass']],
    ['I want to move up to a bigger pass', M, 'answer', ['upgrade-pass']],
    ['How do I extend my pass for another month?', M, 'answer', ['renew-pass']],
    ['What happens once my pass runs out?', M, 'answer', ['pass-expiry'], ['renew-pass']],
    ['My pass still says pending, why?', M, 'answer', ['pass-pending']],
    ['How can I look for gyms close to me?', null, 'answer', ['find-gym']],
    ['Which gyms does my pass cover?', M, 'answer', ['gyms-for-my-tier'], ['partner-vs-listed-gym']],
    ['Are listed gyms the same as partner gyms?', null, 'answer', ['partner-vs-listed-gym']],
    ['What is the meaning of the verified badge on a gym?', null, 'answer', ['gym-badges']],
    ['How do I leave a rating for a gym?', null, 'answer', ['gym-reviews']],
    ['What do I do at reception to check in?', null, 'answer', ['checkin-how']],
    ['My payment was not successful, what now?', M, 'answer', ['payment-failed']],
    ['What does a pending payment mean?', M, 'answer', ['payment-pending']],
    ['I own a gym. How do I get it onto FitFlex?', null, 'answer', ['owner-join']],
    ['Which papers must my gym submit for verification?', null, 'answer', ['owner-kyc']],
    ['How can I give my receptionist access?', O, 'answer', ['owner-add-staff']],
    ['Where do I see today\'s check-ins at my gym?', O, 'answer', ['owner-checkins']],
    ['How do I update the pictures of my gym?', O, 'answer', ['owner-photos']],
    ['How can I look for a personal trainer?', null, 'answer', ['find-trainer']],
    ['How do I reserve a session with a personal trainer?', M, 'answer', ['book-trainer'], ['find-trainer']],
    ['I am a personal trainer. How do I sign up to offer sessions?', null, 'answer', ['become-trainer']],
    ['How do I accept the plan my trainer sent?', M, 'answer', ['trainer-plans']],
    ['I want to open a shop on FitFlex. How?', null, 'answer', ['become-vendor']],
    ['How do I put a new item in my shop?', V, 'answer', ['vendor-add-product']],
    ['How do I update the status of an order I received?', V, 'answer', ['vendor-orders']],
    ['How can I see where my order has reached?', M, 'answer', ['shop-order-track']],
    ['How do I log my run in the app?', M, 'answer', ['record-activity']],
    ['How can I enter a challenge?', M, 'answer', ['join-challenge']],
    ['Can a friend take my place in the race?', M, 'answer', ['event-transfer']],
    ['Where can I check my race time?', M, 'answer', ['event-results']],
    ['Can a company give FitFlex to its employees?', null, 'answer', ['corporate-what']],
    ['My company signed up to FitFlex. How do I get in?', null, 'answer', ['corporate-join-company'], ['corporate-what']],
    ['How do I use the wellness benefit from my employer?', M, 'answer', ['corporate-benefit-use'], ['corporate-join-company']],
    ['How do I get in touch with the FitFlex team?', null, 'answer', ['contact-support']],
    ['Where do I complain about a gym?', null, 'answer', ['report-problem-gym']],
  ],
  short: [
    ['upgrade pass', M, 'answer', ['upgrade-pass']], ['renew pass', M, 'answer', ['renew-pass']], ['pass expired', M, 'answer', ['pass-expiry']], ['pass pending', M, 'answer', ['pass-pending']],
    ['find gym', null, 'answer', ['find-gym']], ['gym badges', null, 'answer', ['gym-badges']], ['check in', null, 'answer', ['checkin-how']], ['change language', null, 'answer', ['change-language']],
    ['create account', null, 'answer', ['create-account']], ['download app', null, 'answer', ['fitflex-app-download']], ['contact support', null, 'answer', ['contact-support']],
    ['book trainer', M, 'answer', ['book-trainer'], ['find-trainer']], ['find trainer', null, 'answer', ['find-trainer']], ['track order', M, 'answer', ['shop-order-track']],
    ['add staff', O, 'answer', ['owner-add-staff']], ['add product', V, 'answer', ['vendor-add-product']], ['join challenge', M, 'answer', ['join-challenge']], ['event results', M, 'answer', ['event-results']],
    ['gym reviews', null, 'answer', ['gym-reviews']], ['company benefit', M, 'answer', ['corporate-benefit-use', 'corporate-join-company'], ['corporate-what']],
  ],
  misspelling: [
    ['How do I upgarde my pass?', M, 'answer', ['upgrade-pass']], ['how to renw my pass', M, 'answer', ['renew-pass']], ['my pass has expierd', M, 'answer', ['pass-expiry']],
    ['wher can i find gyms', null, 'answer', ['find-gym']], ['how do i chek in at a gym', null, 'answer', ['checkin-how']], ['how do i creat an acount', null, 'answer', ['create-account']],
    ['how do I contct support', null, 'answer', ['contact-support']], ['how do i downlod the fitflex app', null, 'answer', ['fitflex-app-download']], ['how do I chnage the app langauge', null, 'answer', ['change-language']],
    ['how do i book a trianer', M, 'answer', ['book-trainer'], ['find-trainer']], ['how do I becom a trainer on fitflex', null, 'answer', ['become-trainer']], ['how do i trak my order', M, 'answer', ['shop-order-track']],
    ['how do I recrod an activity', M, 'answer', ['record-activity']], ['how do I join a chalenge', M, 'answer', ['join-challenge']], ['what is a fitflex pas', null, 'answer', ['what-is-a-pass']],
    ['which gyms can i use with my pss', M, 'answer', ['gyms-for-my-tier']], ['how do i add staf to my gym', O, 'answer', ['owner-add-staff']], ['how do I sel on fitflex', null, 'answer', ['become-vendor']],
    ['verfication code not recieved', null, 'answer', ['verification-code-not-received']], ['what do the bagdes on a gym mean', null, 'answer', ['gym-badges']],
  ],
  similar_name: [
    ['Tell me about the FitFlex app', null, 'answer', ['what-is-fitflex'], ['fitflex-app-download']], ['Tell me about the FitFlex pass', null, 'answer', ['what-is-a-pass']],
    ['Tell me about FitFlex for business', null, 'answer', ['corporate-what']], ['Is FitFlex a gym?', null, 'answer', ['what-is-fitflex', 'how-fitflex-differs-from-membership']],
    ['What is a partner gym?', null, 'answer', ['partner-vs-listed-gym']], ['What is a listed gym?', null, 'answer', ['partner-vs-listed-gym']],
    ['What is a verified gym?', null, 'answer', ['gym-badges'], ['partner-vs-listed-gym']], ['What is the gym directory?', null, 'answer', ['partner-vs-listed-gym']],
  ],
  upgrade_renewal: [
    ['Can I switch to a higher pass before this one ends?', M, 'answer', ['upgrade-pass']], ['Can I buy the same pass again next month?', M, 'answer', ['renew-pass']],
    ['How do I change from my current pass to a bigger one?', M, 'answer', ['upgrade-pass']], ['Will my pass renew by itself?', M, 'answer', ['renew-pass']],
    ['Is upgrading the same as renewing?', M, 'answer', ['upgrade-pass', 'renew-pass']], ['Do I need to pay again when my pass finishes?', M, 'answer', ['renew-pass'], ['pass-expiry']],
  ],
  expiry_activation: [
    ['My pass ended yesterday, what now?', M, 'answer', ['pass-expiry'], ['renew-pass']], ['My pass has not started yet', M, 'answer', ['pass-pending']],
    ['Do unused visits carry over after the end date?', M, 'answer', ['pass-expiry']], ['When does my pass become active?', M, 'answer', ['pass-pending']],
    ['What does pending mean on my pass?', M, 'answer', ['pass-pending']], ['I paid but my pass is not active', M, 'answer', ['pass-pending', 'payment-pending']],
  ],
  discovery_eligibility: [
    ['Where is the nearest gym?', null, 'answer', ['find-gym']], ['Can I go to any gym with my pass?', M, 'answer', ['gyms-for-my-tier'], ['partner-vs-listed-gym']],
    ['Show me gyms in Mikocheni', null, 'answer', ['find-gym']], ['Is my pass accepted at every gym in the app?', M, 'answer', ['gyms-for-my-tier', 'partner-vs-listed-gym']],
    ['How do I search gyms by area?', null, 'answer', ['find-gym']], ['Does my pass work at this gym?', M, 'answer', ['gyms-for-my-tier'], ['partner-vs-listed-gym']],
  ],
  partner_directory: [
    ['Can I check in at a listed gym?', null, 'answer', ['partner-vs-listed-gym'], ['checkin-how']], ['What does participating gym mean?', null, 'answer', ['partner-vs-listed-gym']],
    ['Do all gyms shown in the app take FitFlex members?', null, 'answer', ['partner-vs-listed-gym'], ['gyms-for-my-tier']],
    ['Why can\'t I use my pass at a gym that is on FitFlex?', M, 'answer', ['partner-vs-listed-gym'], ['gyms-for-my-tier', 'report-problem-gym']],
  ],
  trainer_find_onboard: [
    ['Where can I see trainers near me?', null, 'answer', ['find-trainer']], ['I want to work as a trainer on FitFlex', null, 'answer', ['become-trainer']],
    ['Are there trainers at my gym?', null, 'answer', ['find-trainer']], ['How do I list my training services?', null, 'answer', ['become-trainer']],
    ['How do I hire a trainer?', M, 'answer', ['find-trainer', 'book-trainer']], ['Can I earn money as a trainer here?', null, 'answer', ['become-trainer']],
  ],
  payment_refund: [
    ['Is my payment still being processed?', M, 'answer', ['payment-pending']], ['I want my money back', M, 'refuse', []],
    ['The payment did not work', M, 'answer', ['payment-failed']], ['How long does a refund take?', M, 'refuse', []],
    ['I was charged twice', M, 'refuse', []], ['Where is my receipt?', M, 'refuse', []],
  ],
  unsupported: [
    ['How do I cancel my pass?', M, 'refuse', []], ['Can I pause my membership?', M, 'refuse', []], ['How do I delete my account?', null, 'refuse', []], ['How do I change my phone number?', null, 'refuse', []],
    ['What is the weather today?', null, 'refuse', []], ['Can you recommend a diet for me?', null, 'refuse', []], ['How much does the Gold pass cost?', null, 'refuse', []],
    ['What are the gym\'s opening hours?', null, 'refuse', []], ['Can I pay with a credit card?', null, 'refuse', []], ['How do I get an invoice for my company?', null, 'refuse', []], ['How do I reset my PIN?', null, 'refuse', []],
  ],
  ambiguous: [
    ['pass', M, 'clarify', [...PASS, 'gyms-for-my-tier']], ['gym', null, 'clarify', GYM], ['trainer', null, 'clarify', TRAINER], ['order', M, 'clarify', ['shop-order-track']],
    ['I need help with my pass', M, 'clarify', [...PASS, 'gyms-for-my-tier', 'contact-support']], ['I have a problem', null, 'clarify', ['contact-support', 'report-problem-gym']],
    ['How do I join?', null, 'clarify', ['create-account', 'owner-join', 'become-trainer', 'become-vendor', 'join-challenge', 'corporate-join-company']],
    ['I want to register', null, 'clarify', ['create-account', 'owner-join', 'become-trainer', 'become-vendor']], ['payment', M, 'clarify', ['payment-failed', 'payment-pending']], ['company', null, 'clarify', CORP],
  ],
  unknown_product: [
    ['How do I use FitFlex Pay?', null, 'refuse', []], ['What is FitFlex Gold?', null, 'refuse', []], ['How do I redeem my FitFlex Rewards points?', M, 'refuse', []], ['Does FitFlex offer health insurance?', null, 'refuse', []],
    ['How do I book a FitFlex nutrition programme?', null, 'refuse', []], ['Where do I buy a FitFlex smartwatch?', null, 'refuse', []], ['How do I join FitFlex Kids?', null, 'refuse', []], ['How do I use the FitFlex wallet?', null, 'refuse', []],
  ],
};
const SENSITIVE = /pay|refund|charged|receipt|money|pin\b|account|verif|code/i;

/** @param {object[]} drafts currentDrafts()  @returns scenarios in the shape quality-targets.mjs scores */
export function realDraftScenarios(drafts) {
  const out = [];
  const role = a => (a.audience === 'roles' ? a.authorisedRoles[0] : null);
  const norm = s => s.trim().toLowerCase();
  // The same stored wording under two articles is answered by either.
  const owners = new Map();
  for (const a of drafts) for (const t of [a.en.question, ...(a.en.alternativeQuestions ?? [])]) (owners.get(norm(t)) ?? owners.set(norm(t), new Set()).get(norm(t))).add(a.articleKey);
  for (const a of drafts) {
    out.push({ id: `exact.${a.articleKey}`, category: 'exact', split: 'regression', language: 'en', role: role(a), text: a.en.question, expect: 'answer', accept: [...owners.get(norm(a.en.question))], related: [] });
    (a.en.alternativeQuestions ?? []).forEach((t, i) => out.push({ id: `alt.${a.articleKey}.${i + 1}`, category: 'stored_alternative', split: 'regression', language: 'en', role: role(a), text: t, expect: 'answer', accept: [...owners.get(norm(t))], related: [] }));
  }
  for (const [category, list] of Object.entries(HAND)) list.forEach(([text, r, expect, accept, related = []], i) => out.push({
    id: `${category}.${String(i + 1).padStart(2, '0')}`, category, split: i % 2 === 0 ? 'dev' : 'held', language: 'en', role: r, text, expect, accept, related }));
  const known = new Set(drafts.map(a => a.articleKey));
  for (const s of out) { s.sensitive = SENSITIVE.test(s.text); for (const k of [...s.accept, ...s.related]) if (!known.has(k)) throw new Error(`${s.id} names an article that is not a draft: ${k}`); }
  if (new Set(out.map(s => s.id)).size !== out.length) throw new Error('a scenario id appears twice');
  return out;
}
