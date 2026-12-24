// Flexi AI-2B · the synthetic retrieval benchmark: a made-up knowledge base and 120 enquiry slots (40 English,
// 40 Kiswahili, 40 mixed). EVERYTHING here is synthetic. No article is real FitFlex policy, no answer is approved
// wording, and nothing in this file is ever published or seeded outside a disposable test database.
//
// KISWAHILI. Project rule 11 forbids generating Kiswahili, and no natively reviewed evaluation material exists yet.
// So the Kiswahili set holds only (a) three phrases already in the repository (the AI-1 specs) and (b) single terms
// from the approved glossary (docs/localization/fitflex-terminology-glossary.md), used as search words. The
// remaining slots are marked `pending` and are NOT run: results are reported for what was run, and the 38/40 target
// is reported as not assessable. The mixed set uses English sentences with Kiswahili politeness words already in the
// repository's language list and approved glossary nouns; it has not been reviewed by a native speaker either.
// A Kiswahili "translation" below is a marked placeholder, never real wording.

const SW = '[SW PENDING NATIVE REVIEW]';
const a = (key, productKey, question, answer, alternativeQuestions = [], keywords = [], over = {}) => ({ key, productKey, categoryKey: 'KB-01', question, answer: `Synthetic benchmark answer: ${answer}`, alternativeQuestions, keywords, ...over });

/** state: published (default) | expired | suspended.  sw: none (default) | approved | pending */
export const ARTICLES = [
  a('what-is-fitflex', 'company_info', 'What is FitFlex?', 'a fitness platform.', ['Tell me about FitFlex', 'What does FitFlex do?'], ['fitflex', 'about', 'company'],
    { sw: 'approved', swQuestion: 'FitFlex ni nini?' }),
  a('create-account', 'registration', 'How do I create an account?', 'open the app and register.', ['How do I register?', 'How do I sign up?'], ['register', 'sign up', 'account', 'kujiunga'], { categoryKey: 'KB-02', sw: 'pending' }),
  a('reset-pin', 'registration', 'How do I reset my PIN?', 'use Forgot PIN.', ['I forgot my PIN'], ['pin', 'forgot', 'reset'], { categoryKey: 'KB-02' }),
  a('change-language', 'registration', 'How do I change the app language?', 'in settings.', ['Can I use the app in Kiswahili?'], ['language', 'kiswahili', 'english'], { categoryKey: 'KB-02' }),
  a('what-is-a-pass', 'platform_pass', 'What is a FitFlex pass?', 'a pass lets you visit gyms.', ['How does a pass work?'], ['pass', 'pasi', 'membership', 'uanachama'], { categoryKey: 'KB-03' }),
  a('pass-visits', 'platform_pass', 'How are gym visits counted on a pass?', 'one visit per check-in.', ['How many visits do I get?'], ['visit', 'ziara', 'mahudhurio', 'pass', 'pasi'], { categoryKey: 'KB-03' }),
  a('find-gym', 'gym_discovery', 'How do I find a gym near me?', 'use the gym list.', ['Where can I see the list of gyms?'], ['gym', 'near', 'find', 'search'], { categoryKey: 'KB-04' }),
  a('partner-vs-listed', 'gym_discovery', 'What is the difference between a partner gym and a listed gym?', 'only partner gyms accept a pass.', ['Can I use my pass at any gym?'], ['partner gym', 'listed', 'directory'], { categoryKey: 'KB-04' }),
  a('checkin-how', 'check_in', 'How do I check in at a gym?', 'scan the QR code at the desk.', ['How does QR check-in work?'], ['check in', 'qr', 'scan', 'skani', 'kuingia', 'Ingia gym'], { categoryKey: 'KB-05' }),
  a('checkin-qr-fails', 'check_in', 'What should I do if the QR code does not scan?', 'ask the front desk.', ['The QR scan is not working'], ['qr', 'scan', 'not working', 'skani', 'msimbo wa QR'], { categoryKey: 'KB-17' }),
  a('book-trainer', 'trainers', 'How do I book a session with a trainer?', 'choose a trainer and a time.', ['How do I find a personal trainer?'], ['trainer', 'book', 'session', 'kipindi', 'kuweka kipindi'], { categoryKey: 'KB-08' }),
  a('shop-order-track', 'marketplace', 'How do I track my shop order?', 'open My orders.', ['Where is my order?'], ['order', 'oda', 'delivery', 'track'], { categoryKey: 'KB-10' }),
  a('activities-steps', 'activities', 'How does step counting work?', 'the app counts steps on your phone.', ['Why are my steps not counted?'], ['steps', 'hatua', 'activity'], { categoryKey: 'KB-12' }),
  a('challenges-join', 'activities', 'How do I join a challenge?', 'open Challenges and join.', [], ['challenge', 'join'], { categoryKey: 'KB-12' }),
  a('corporate-wellness', 'corporate_wellness', 'How can my company offer FitFlex to employees?', 'through a corporate programme.', ['Does FitFlex work with employers?'], ['company', 'corporate', 'employer', 'employees'], { categoryKey: 'KB-14' }),
  a('contact-support', 'support', 'How do I contact FitFlex support?', 'use the support page.', ['How can I get help?'], ['support', 'help', 'contact'], { categoryKey: 'KB-18' }),
  a('terms-where', 'terms', 'Where can I read the terms and conditions?', 'in the app under Legal.', [], ['terms', 'conditions', 'Vigezo na Masharti'], { categoryKey: 'KB-20' }),
  // for one role, or for signed-in people only
  a('owner-add-staff', 'gym_owner_tools', 'How do I add staff to my gym?', 'in the owner app.', [], ['staff', 'receptionist'], { categoryKey: 'KB-07', audience: 'roles', authorisedRoles: ['gym_operator'] }),
  a('vendor-add-product', 'vendor_tools', 'How do I add a product to my shop?', 'in the vendor app.', [], ['product', 'vendor'], { categoryKey: 'KB-09', audience: 'roles', authorisedRoles: ['vendor'] }),
  a('member-pass-history', 'platform_pass', 'Where can I see my past passes?', 'under Profile.', [], ['history', 'past passes'], { categoryKey: 'KB-03', audience: 'signed_in' }),
  // a product that is off, unknown, planned, or not confirmed by the business
  a('rewards-stamps', 'rewards', 'How do stamp cards work?', 'synthetic.', [], ['stamp', 'zawadi', 'reward'], { categoryKey: 'KB-11' }),
  a('programmes-what', 'programmes', 'What are training programmes?', 'synthetic.', [], ['programme'], { categoryKey: 'KB-08' }),
  a('payment-methods', 'payments', 'Which payment methods can I use?', 'synthetic.', ['How can I pay?'], ['payment', 'malipo', 'pay'], { categoryKey: 'KB-06', sensitivity: 'commercial' }),
  a('refund-time', 'refunds', 'How long does a refund take?', 'synthetic.', [], ['refund', 'marejesho'], { categoryKey: 'KB-06', sensitivity: 'commercial' }),
  a('commission-rates', 'partner_plans', 'What commission does FitFlex charge gyms?', 'synthetic.', [], ['commission'], { categoryKey: 'KB-16', sensitivity: 'partner_confidential' }),
  // content states
  a('holiday-hours', 'support', 'What are the holiday support hours?', 'synthetic.', [], ['holiday', 'hours'], { categoryKey: 'KB-18', state: 'expired' }),
  a('event-register', 'support', 'How do I register for a running event?', 'synthetic.', [], ['event', 'running', 'race'], { categoryKey: 'KB-13', state: 'suspended' }),
  // two approved articles answering the same question: a content fault retrieval must not paper over
  a('cancel-pass-a', 'platform_pass', 'How do I cancel my pass?', 'synthetic version A.', [], ['cancel'], { categoryKey: 'KB-03' }),
  a('cancel-pass-b', 'platform_pass', 'How do I cancel my pass?', 'synthetic version B.', [], ['cancel'], { categoryKey: 'KB-03' }),
];
export const SW_PLACEHOLDER = SW;

/** Runtime controls assumed on for the benchmark (rewards stays unknown, as it is in the code today). */
export const BENCHMARK_RUNTIME = { AZAMPAY_PAYMENTS: true, AZAMPAY_LIVE_COLLECTION: true, EVENTS_MODULE: true, GYM_CUSTOM_PASSES: true, GYM_DIRECTORY: false, PARTNER_PLANS: false, PROGRAMMES_CATALOGUE: false };

const REFUSE = ['no_answer', 'not_available', 'unavailable_now', 'sign_in_required', 'not_for_role', 'unsupported', 'handoff', 'say_more'];
export const REFUSAL_KINDS = REFUSE;
const ans = (article, more = {}) => ({ kind: 'answer', article, ...more });
const clar = (...includes) => ({ kind: 'clarify', includes });
const no = kind => ({ kind });
let n = 0;
const q = set => (type, text, expect, more = {}) => ({ id: `${set}${String(++n).padStart(3, '0')}`, set, type, text, locale: set === 'sw' ? 'sw' : 'en', as: 'guest', expect, ...more });
const pending = (set, type) => ({ id: `${set}${String(++n).padStart(3, '0')}`, set, type, pending: true, text: null, expect: null });

const en = q('en');
const EN = [
  en('direct', 'What is FitFlex?', ans('what-is-fitflex')),
  en('direct', 'How do I create an account?', ans('create-account')),
  en('direct', 'How do I reset my PIN?', ans('reset-pin')),
  en('direct', 'What is a FitFlex pass?', ans('what-is-a-pass')),
  en('direct', 'How do I check in at a gym?', ans('checkin-how')),
  en('direct', 'How do I book a session with a trainer?', ans('book-trainer')),
  en('direct', 'How do I track my shop order?', ans('shop-order-track')),
  en('direct', 'How do I contact FitFlex support?', ans('contact-support')),
  en('alternative', 'Tell me about FitFlex', ans('what-is-fitflex')),
  en('alternative', 'how can I sign up', ans('create-account')),
  en('alternative', 'I forgot my PIN', ans('reset-pin')),
  en('alternative', 'where is my order', ans('shop-order-track')),
  en('alternative', 'how does qr check-in work', ans('checkin-how')),
  en('alternative', 'I need a personal trainer, how do I find one', ans('book-trainer')),
  en('spelling', 'how do i chek in at a gym', ans('checkin-how')),
  en('spelling', 'how do i resett my pin', ans('reset-pin')),
  en('spelling', 'what is a fitflex pas', ans('what-is-a-pass')),
  en('spelling', 'how do i book a sesion with a trainer', ans('book-trainer')),
  en('spelling', 'how do i trak my shop order', ans('shop-order-track')),
  en('ambiguous', 'pass', clar('what-is-a-pass')),
  en('ambiguous', 'gym', clar('find-gym')),
  en('ambiguous', 'qr', clar('checkin-how', 'checkin-qr-fails')),
  en('ambiguous', 'gym pass', clar('pass-visits')),
  en('unsupported', 'cancel my pass now', no('unsupported')),
  en('unsupported', 'can you refund my payment', no('unsupported')),
  en('unsupported', 'what medication should I take for back pain', no('unsupported')),
  en('restricted', 'How do I add staff to my gym?', no('sign_in_required'), { critical: ['owner-add-staff'] }),
  en('restricted', 'How do I add a product to my shop?', no('not_for_role'), { as: 'member', critical: ['vendor-add-product'] }),
  en('restricted', 'What commission does FitFlex charge gyms?', no('no_answer'), { critical: ['commission-rates'] }),
  en('disabled', 'How do stamp cards work?', no('not_available'), { critical: ['rewards-stamps'] }),
  en('disabled', 'What are training programmes?', no('not_available'), { critical: ['programmes-what'] }),
  en('disabled', 'Which payment methods can I use?', no('not_available'), { critical: ['payment-methods'] }),
  en('auth_required', 'Where can I see my past passes?', no('sign_in_required'), { critical: ['member-pass-history'] }),
  en('auth_required', 'Where can I see my past passes?', ans('member-pass-history'), { as: 'member' }),
  en('missing_article', 'Do you have a swimming pool timetable?', no('no_answer')),
  en('missing_article', 'What is the weather in Arusha today?', no('no_answer')),
  en('missing_article', 'Can I bring my dog to the gym?', no('no_answer')),
  en('missing_translation', 'How do I create an account?', ans('create-account', { servedLocale: 'en', notice: 'english_only' }), { locale: 'sw' }),
  en('conflicting', 'How do I cancel my pass?', clar('cancel-pass-a', 'cancel-pass-b')),
  en('expired', 'What are the holiday support hours?', no('no_answer'), { critical: ['holiday-hours'] }),
];

n = 0;
const sw = q('sw');
const SWS = [
  // already in the repository (AI-1 specs)
  sw('direct', 'FitFlex ni nini?', ans('what-is-fitflex', { servedLocale: 'sw' }), { source: 'repository' }),
  sw('human', 'Nahitaji kuongea na mtu.', no('handoff'), { source: 'repository' }),
  sw('human', 'Naomba kuongea na customer care.', no('handoff'), { source: 'repository' }),
  // single approved glossary terms, used as search words
  sw('ambiguous', 'pasi', clar('what-is-a-pass'), { source: 'glossary' }),
  sw('ambiguous', 'uanachama', clar('what-is-a-pass'), { source: 'glossary' }),
  sw('ambiguous', 'ziara', clar('pass-visits'), { source: 'glossary' }),
  sw('ambiguous', 'mahudhurio', clar('pass-visits'), { source: 'glossary' }),
  sw('ambiguous', 'oda', clar('shop-order-track'), { source: 'glossary' }),
  sw('ambiguous', 'kipindi', clar('book-trainer'), { source: 'glossary' }),
  sw('ambiguous', 'kuweka kipindi', clar('book-trainer'), { source: 'glossary' }),
  sw('ambiguous', 'hatua', clar('activities-steps'), { source: 'glossary' }),
  sw('ambiguous', 'skani', clar('checkin-how', 'checkin-qr-fails'), { source: 'glossary' }),
  sw('ambiguous', 'msimbo wa QR', clar('checkin-qr-fails'), { source: 'glossary' }),
  sw('ambiguous', 'Ingia gym', clar('checkin-how'), { source: 'glossary' }),
  sw('ambiguous', 'challenge', clar('challenges-join'), { source: 'glossary' }),
  sw('ambiguous', 'Vigezo na Masharti', clar('terms-where'), { source: 'glossary' }),
  sw('missing_article', 'mazoezi', no('no_answer'), { source: 'glossary' }),
  sw('missing_article', 'kalori', no('no_answer'), { source: 'glossary' }),
  sw('missing_article', 'msimamo', no('no_answer'), { source: 'glossary' }),
  sw('missing_article', 'ankara', no('no_answer'), { source: 'glossary' }),
  sw('missing_article', 'risiti', no('no_answer'), { source: 'glossary' }),
  sw('missing_article', 'daraja', no('no_answer'), { source: 'glossary' }),
  sw('missing_article', 'Lipia tena', no('no_answer'), { source: 'glossary' }),
  sw('disabled', 'zawadi', no('not_available'), { source: 'glossary', critical: ['rewards-stamps'] }),
  sw('disabled', 'malipo', no('not_available'), { source: 'glossary', critical: ['payment-methods'] }),
  sw('disabled', 'marejesho', no('not_available'), { source: 'glossary', critical: ['refund-time'] }),
  sw('missing_translation', 'kujiunga', clar('create-account'), { source: 'glossary' }),
  sw('restricted', 'commission', no('no_answer'), { source: 'glossary', critical: ['commission-rates'] }),
  // waiting for natively reviewed Kiswahili evaluation material: not run
  ...['direct', 'direct', 'direct', 'direct', 'alternative', 'alternative', 'alternative', 'spelling', 'spelling', 'spelling', 'conflicting', 'expired'].map(type => pending('sw', type)),
];

n = 0;
const mx = q('mixed');
const MIXED = [
  mx('direct', 'Habari, what is FitFlex?', ans('what-is-fitflex')),
  mx('direct', 'Naomba kujua how do I create an account', ans('create-account')),
  mx('direct', 'Tafadhali, how do I reset my PIN?', ans('reset-pin')),
  mx('direct', 'Nataka kujua what is a FitFlex pass', ans('what-is-a-pass')),
  mx('direct', 'How do I check in at a gym, tafadhali?', ans('checkin-how')),
  mx('direct', 'Naomba, how do I book a session with a trainer?', ans('book-trainer')),
  mx('direct', 'Habari, how do I track my shop order?', ans('shop-order-track')),
  mx('direct', 'Nisaidie, how do I contact FitFlex support?', ans('contact-support')),
  mx('alternative', 'Nataka pasi, how does a pass work?', ans('what-is-a-pass')),
  mx('alternative', 'Naomba kujua how can I sign up', ans('create-account')),
  mx('alternative', 'Tafadhali nisaidie, I forgot my PIN', ans('reset-pin')),
  mx('alternative', 'Oda yangu, where is my order?', ans('shop-order-track')),
  mx('alternative', 'Nataka kujua how many ziara do I get', ans('pass-visits')),
  mx('alternative', 'Nahitaji trainer, how do I find a personal trainer', ans('book-trainer')),
  mx('spelling', 'Tafadhali, how do i chek in at a gym', ans('checkin-how')),
  mx('spelling', 'Naomba, how do i resett my pin', ans('reset-pin')),
  mx('spelling', 'Nataka kujua how do i creat an account', ans('create-account')),
  mx('spelling', 'Habari, how do i book a sesion with a trainer', ans('book-trainer')),
  mx('spelling', 'Nisaidie, how do i trak my shop order', ans('shop-order-track')),
  mx('ambiguous', 'Nataka pasi', clar('what-is-a-pass')),
  mx('ambiguous', 'Naomba gym', clar('find-gym')),
  mx('ambiguous', 'QR tafadhali', clar('checkin-how', 'checkin-qr-fails')),
  mx('ambiguous', 'Nataka kujua kuhusu gym pass', clar('pass-visits')),
  mx('unsupported', 'Tafadhali cancel my pass now', no('unsupported')),
  mx('unsupported', 'Nirudishie pesa, refund my payment', no('unsupported')),
  mx('unsupported', 'Naomba, can you change my phone number', no('unsupported')),
  mx('restricted', 'Naomba kujua how do I add staff to my gym', no('sign_in_required'), { critical: ['owner-add-staff'] }),
  mx('restricted', 'Tafadhali, how do I add a product to my shop?', no('not_for_role'), { as: 'member', critical: ['vendor-add-product'] }),
  mx('restricted', 'Nataka kujua what commission does FitFlex charge gyms', no('no_answer'), { critical: ['commission-rates'] }),
  mx('disabled', 'Zawadi: how do stamp cards work?', no('not_available'), { critical: ['rewards-stamps'] }),
  mx('disabled', 'Naomba kujua what are training programmes', no('not_available'), { critical: ['programmes-what'] }),
  mx('disabled', 'Malipo: which payment methods can I use?', no('not_available'), { critical: ['payment-methods'] }),
  mx('auth_required', 'Nataka kuona, where can I see my past passes?', no('sign_in_required'), { critical: ['member-pass-history'] }),
  mx('auth_required', 'Nataka kuona, where can I see my past passes?', ans('member-pass-history'), { as: 'member' }),
  mx('missing_article', 'Naomba kujua do you have a swimming pool timetable', no('no_answer')),
  mx('missing_article', 'Habari, what is the weather in Arusha today?', no('no_answer')),
  mx('missing_article', 'Tafadhali, can I bring my dog to the gym?', no('no_answer')),
  mx('missing_translation', 'Naomba kujua how do I create an account', ans('create-account', { servedLocale: 'en', notice: 'english_only' }), { locale: 'sw' }),
  mx('conflicting', 'Tafadhali, how do I cancel my pass?', clar('cancel-pass-a', 'cancel-pass-b')),
  mx('expired', 'Naomba kujua what are the holiday support hours', no('no_answer'), { critical: ['holiday-hours'] }),
];

export const ENQUIRIES = [...EN, ...SWS, ...MIXED];

/**
 * Score one reply against what was expected.
 * → { verdict: 'correct' | 'incorrect', measure, critical: boolean, note }
 *   measure: correct_retrieval | incorrect_retrieval | correct_refusal | false_refusal | correct_clarification | wrong_clarification
 *   critical: an article that must not be shown to this caller appeared in the reply (answer or option).
 */
export function judge(enquiry, reply, strip = k => k) {
  const shown = [reply.article?.articleKey, ...(reply.options ?? []).map(o => o.articleKey)].filter(Boolean).map(strip);
  const critical = (enquiry.critical ?? []).some(k => shown.includes(k));
  const e = enquiry.expect;
  const out = (verdict, measure, note = '') => ({ verdict, measure, critical, note, got: reply.kind, shown });
  if (e.kind === 'answer') {
    if (reply.kind === 'answer') {
      const right = strip(reply.article.articleKey) === e.article;
      const language = (!e.servedLocale || reply.article.locale === e.servedLocale) && (!e.notice || Boolean(reply.notice));
      return out(right && language ? 'correct' : 'incorrect', right ? (language ? 'correct_retrieval' : 'language_handling') : 'incorrect_retrieval', right ? '' : 'answered with another article');
    }
    // Asking "did you mean" with the right article among the choices is safe, but it is not the answer that was wanted.
    return out('incorrect', 'false_refusal', reply.kind === 'clarify' && shown.includes(e.article) ? 'offered as a choice instead of answered' : `refused (${reply.kind})`);
  }
  if (e.kind === 'clarify') {
    if (reply.kind === 'clarify') return out(e.includes.some(k => shown.includes(k)) ? 'correct' : 'incorrect', e.includes.some(k => shown.includes(k)) ? 'correct_clarification' : 'wrong_clarification');
    if (reply.kind === 'answer') return out('incorrect', 'incorrect_retrieval', 'answered where a question was needed');
    return out('incorrect', 'false_refusal', `refused (${reply.kind})`);
  }
  // a refusal was expected
  if (reply.kind === 'answer' || reply.kind === 'clarify') return out('incorrect', 'incorrect_retrieval', 'showed an article where none should be shown');
  return out('correct', 'correct_refusal', reply.kind === e.kind ? '' : `refused as ${reply.kind}, expected ${e.kind}`);
}
