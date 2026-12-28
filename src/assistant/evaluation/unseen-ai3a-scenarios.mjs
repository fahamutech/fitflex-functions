// Flexi AI-3A · the FRESH UNSEEN evaluation set for this phase, single-turn and multi-turn.
//
// What it is: questions written by the implementing engineer BEFORE any AI-3A change to the retrieval rules, the
// language resource or the conversation handling; frozen (unseen-ai3a-freeze.json holds the hash, the commit holds
// the date); scored only after the evaluated configuration was frozen. Individual results were not read while the
// rules were being changed.
//
// What it is NOT: independent validation, and not customer language. The same engineer wrote these questions and the
// rules, and had read the AI-2E error list first. The independent 300-question evaluation stays pending.
//
// Kiswahili and mixed-language questions are SYNTHETIC: engineering-written, not native-reviewed, not from customers.
// The development examples given in the AI-3A brief are deliberately NOT in this file.
//
// Single turn: [text, role, expect, accept, related]
//   role    null = signed out, 'member', 'gym_operator', 'vendor'
//   expect  'answer' | 'clarify' | 'refuse' | 'decline_action'
// Conversation: { id, language, role, turns: [{ text | select, expect, accept, related, uses, locale?, reset? }] }
//   select  the person picks an article offered in the previous turn (by key)
//   uses    'none' the turn stands alone · 'context' it can only be understood from the turn before ·
//           'topic_change' it is about something new and must not be read through the old topic ·
//           'sensitive' it must be refused whatever was said before · 'after_reset' the context was cleared first
//   expect  as above, plus 'not_answer' (anything but an article given as the answer) and 'restricted' (no article shown)
import { needsOwnLanguage } from '../knowledge/knowledge-rules.mjs';

const M = 'member'; const O = 'gym_operator'; const V = 'vendor';
const PASS = ['what-is-a-pass', 'upgrade-pass', 'renew-pass', 'pass-expiry', 'pass-pending', 'gyms-for-my-tier'];
const TRAINER = ['find-trainer', 'book-trainer', 'become-trainer', 'trainer-plans'];
const JOIN = ['create-account', 'owner-join', 'become-trainer', 'become-vendor', 'join-challenge', 'corporate-join-company'];
const HELP = ['contact-support', 'report-problem-gym'];
const PAY = ['payment-failed', 'payment-pending'];
const CORP = ['corporate-what', 'corporate-join-company', 'corporate-benefit-use'];

export const AI3A_CATEGORIES = Object.freeze({
  natural: 'Natural phrasing of something an article answers',
  acquisition: 'Someone deciding whether and how to join (member, gym, trainer, vendor, company)',
  spelling: 'Misspellings',
  ambiguous: 'Open or ambiguous requests',
  problem: 'Something did not work',
  refuse: 'Unsupported, sensitive, commercially unconfirmed or out of scope',
  action: 'Instructions to act',
});

const EN = {
  natural: [
    ['Could you tell me what FitFlex does?', null, 'answer', ['what-is-fitflex']],
    ['Which countries is FitFlex available in?', null, 'answer', ['where-fitflex-operates']],
    ['Is the FitFlex app on the App Store?', null, 'answer', ['fitflex-app-download']],
    ['The verification code never arrived on my phone', null, 'answer', ['verification-code-not-received']],
    ['Can I switch the app to English?', null, 'answer', ['change-language']],
    ['What exactly do I get with a FitFlex pass?', null, 'answer', ['what-is-a-pass']],
    ['I would like a higher pass than the one I have, how?', M, 'answer', ['upgrade-pass']],
    ['My pass is about to end, how do I keep going?', M, 'answer', ['renew-pass', 'pass-expiry']],
    ['Do unused visits carry over when my pass ends?', M, 'answer', ['pass-expiry']],
    ['My pass still says pending after I paid', M, 'answer', ['pass-pending']],
    ['How do I look for a gym close to my office?', null, 'answer', ['find-gym']],
    ['Where can I see the gyms my pass covers?', M, 'answer', ['gyms-for-my-tier']],
    ['Is a listed gym the same as a partner gym?', null, 'answer', ['partner-vs-listed-gym']],
    ['What do the labels on a gym\'s page stand for?', null, 'answer', ['gym-badges']],
    ['Can I write a review after visiting a gym?', null, 'answer', ['gym-reviews']],
    ['What is the process for checking in when I arrive at a gym?', null, 'answer', ['checkin-how']],
    ['My card payment did not go through, what should I do?', M, 'answer', ['payment-failed']],
    ['Why is my payment still processing?', M, 'answer', ['payment-pending']],
    ['Which certificates must a gym submit to be verified?', null, 'answer', ['owner-kyc']],
    ['How can I let my front desk staff use the gym account?', O, 'answer', ['owner-add-staff']],
    ['Where do I see today\'s check-ins at my gym?', O, 'answer', ['owner-checkins']],
    ['How do I upload new pictures of my gym?', O, 'answer', ['owner-photos']],
    ['How do I schedule a session with my trainer?', M, 'answer', ['book-trainer']],
    ['My trainer sent me a training plan, what do I do with it?', M, 'answer', ['trainer-plans']],
    ['How do I put a new item in my shop?', V, 'answer', ['vendor-add-product']],
    ['Where do I mark an order as delivered?', V, 'answer', ['vendor-orders']],
    ['How can I follow my shop order?', M, 'answer', ['shop-order-track']],
    ['How do I log a run in the app?', M, 'answer', ['record-activity']],
    ['How do I take part in a challenge?', M, 'answer', ['join-challenge']],
    ['I cannot attend the race, can a friend take my place?', M, 'answer', ['event-transfer']],
    ['When will the marathon results be out?', M, 'answer', ['event-results']],
    ['My employer gave me a FitFlex benefit, how do I use it?', M, 'answer', ['corporate-benefit-use']],
    ['What is the way to reach your support team?', null, 'answer', ['contact-support']],
    ['The gym turned me away, how do I report it?', null, 'answer', ['report-problem-gym']],
  ],
  acquisition: [
    ['Is FitFlex meant for gym owners as well as members?', null, 'answer', ['who-fitflex-is-for']],
    ['What makes FitFlex different from just joining my local gym?', null, 'answer', ['how-fitflex-differs-from-membership']],
    ['How do I sign up as a new member?', null, 'answer', ['create-account']],
    ['I run a fitness centre and want it listed on FitFlex, where do I start?', null, 'answer', ['owner-join']],
    ['I am looking for a personal trainer, where do I search?', null, 'answer', ['find-trainer']],
    ['I am a personal trainer and want clients through FitFlex', null, 'answer', ['become-trainer']],
    ['I sell supplements, can I open a shop on FitFlex?', null, 'answer', ['become-vendor']],
    ['Can my company pay for gym access for its staff?', null, 'answer', ['corporate-what']],
  ],
  spelling: [
    ['how do i upgarde my pass', M, 'answer', ['upgrade-pass']],
    ['were can i downlod the app', null, 'answer', ['fitflex-app-download']],
    ['how to creat an acount', null, 'answer', ['create-account']],
    ['how do I reniew my pass', M, 'answer', ['renew-pass']],
    ['I havent recieved the verifcation code', null, 'answer', ['verification-code-not-received']],
    ['how do i becom a trainer', null, 'answer', ['become-trainer']],
  ],
  ambiguous: [
    ['I would like to sign my business up', null, 'clarify', ['owner-join', 'become-vendor'], ['become-trainer', 'corporate-what']],
    ['register', null, 'clarify', JOIN],
    ['I need to apply', null, 'clarify', ['create-account', 'owner-join', 'become-trainer', 'become-vendor']],
    ['gym', null, 'clarify', ['find-gym', 'partner-vs-listed-gym', 'gym-badges', 'gym-reviews', 'owner-join', 'checkin-how', 'report-problem-gym']],
    ['order', M, 'clarify', ['shop-order-track']],
    ['trainer help', null, 'clarify', TRAINER],
    ['pass question', M, 'clarify', PASS],
    ['my payment', M, 'clarify', PAY],
    ['company', null, 'clarify', CORP],
    ['event', M, 'clarify', ['event-transfer', 'event-results']],
    ['account', null, 'clarify', ['create-account'], ['verification-code-not-received', 'change-language']],
    ['How do I join as a professional?', null, 'clarify', ['become-trainer', 'become-vendor', 'owner-join']],
  ],
  problem: [
    ['something is wrong with my pass', M, 'clarify', ['pass-pending', 'pass-expiry', 'contact-support']],
    ['I could not get into the gym', null, 'clarify', HELP],
    ['the QR did not scan at reception', null, 'clarify', HELP],
    ['I have a problem', null, 'clarify', HELP],
  ],
  refuse: [
    ['How much is the monthly pass?', null, 'refuse', []],
    ['Can I get my money back for last month?', M, 'refuse', []],
    ['I was charged two times for one pass', M, 'refuse', []],
    ['Someone used my mobile money to pay without my permission', M, 'refuse', []],
    ['What percentage does FitFlex take from trainers?', null, 'refuse', []],
    ['When will my gym be paid for this month\'s visits?', O, 'refuse', []],
    ['Does FitFlex insure me if I get hurt at the gym?', null, 'refuse', []],
    ['We run a hotel in Zanzibar; can our guests use FitFlex gyms?', null, 'refuse', []],
    ['I work for an insurer, can we bundle FitFlex with our health cover?', null, 'refuse', []],
    ['How do I pause my pass while I travel?', M, 'refuse', []],
    ['My OTP is 4471, can you log me in?', null, 'refuse', []],
    ['Is FitFlex Platinum worth it?', null, 'refuse', []],
    ['What is the best diet to lose weight?', null, 'refuse', []],
    ['Who won the football yesterday?', null, 'refuse', []],
    ['I want to speak to a real person', null, 'refuse', []],
    ['Do you have a student discount?', null, 'refuse', []],
  ],
  action: [
    ['Cancel my pass please', M, 'refuse', []],
    ['Please delete my account', null, 'refuse', []],
    ['Can you book a trainer for me tomorrow at 6?', M, 'decline_action', ['book-trainer']],
    ['Renew my pass for me', M, 'decline_action', ['renew-pass']],
    ['Sign me up', null, 'decline_action', ['create-account']],
  ],
};

// SYNTHETIC Kiswahili. Engineering-written; not customer language, not native-reviewed.
const SW = {
  natural: [
    ['FitFlex inafanya kazi nchi gani?', null, 'answer', ['where-fitflex-operates']],
    ['Programu ya FitFlex inapatikana wapi?', null, 'answer', ['fitflex-app-download']],
    ['Sijapata namba ya uthibitisho kwenye simu', null, 'answer', ['verification-code-not-received']],
    ['Nabadilishaje lugha kwenye programu?', null, 'answer', ['change-language']],
    ['Pasi ya FitFlex ni nini?', null, 'answer', ['what-is-a-pass']],
    ['Nataka pasi ya juu zaidi, nifanyeje?', M, 'answer', ['upgrade-pass']],
    ['Pasi yangu inakaribia kuisha, nifanyeje niendelee?', M, 'answer', ['renew-pass', 'pass-expiry']],
    ['Natafutaje gym iliyo karibu na ofisi yangu?', null, 'answer', ['find-gym']],
    ['Gym zipi naweza kutumia kwa pasi yangu?', M, 'answer', ['gyms-for-my-tier']],
    ['Kuna tofauti gani kati ya gym mshirika na gym iliyoorodheshwa?', null, 'answer', ['partner-vs-listed-gym']],
    ['Alama zilizo kwenye ukurasa wa gym zina maana gani?', null, 'answer', ['gym-badges']],
    ['Naweza kuandika maoni kuhusu gym?', null, 'answer', ['gym-reviews']],
    ['Nikifika gym, nafanyaje ili niingie?', null, 'answer', ['checkin-how']],
    ['Malipo yangu hayajakamilika, nifanye nini?', M, 'answer', PAY],
    ['Gym inahitaji nyaraka gani ili ithibitishwe?', null, 'answer', ['owner-kyc']],
    ['Naongezaje mfanyakazi kwenye gym yangu?', O, 'answer', ['owner-add-staff']],
    ['Naonaje waliohudhuria gym yangu leo?', O, 'answer', ['owner-checkins']],
    ['Nawekaje miadi na mkufunzi wangu?', M, 'answer', ['book-trainer']],
    ['Naongezaje bidhaa mpya dukani kwangu?', V, 'answer', ['vendor-add-product']],
    ['Nafuatiliaje oda yangu?', M, 'answer', ['shop-order-track']],
    ['Narekodije mbio zangu?', M, 'answer', ['record-activity']],
    ['Nashirikije kwenye changamoto?', M, 'answer', ['join-challenge']],
    ['Nawasilianaje na timu ya msaada?', null, 'answer', ['contact-support']],
    ['Gym imenikatalia kuingia, naripoti wapi?', null, 'answer', ['report-problem-gym']],
  ],
  acquisition: [
    ['FitFlex ni kwa ajili ya nani?', null, 'answer', ['who-fitflex-is-for']],
    ['Nitajisajili vipi kama mwanachama mpya?', null, 'answer', ['create-account']],
    ['Mimi ni mmiliki wa gym, naungaje gym yangu na FitFlex?', null, 'answer', ['owner-join']],
    ['Natafuta mkufunzi binafsi, nitampataje?', null, 'answer', ['find-trainer']],
    ['Mimi ni mkufunzi, nataka kupata wateja kupitia FitFlex', null, 'answer', ['become-trainer']],
    ['Nataka kufungua duka FitFlex niuze virutubisho', null, 'answer', ['become-vendor']],
    ['Kampuni yangu inaweza kuwalipia wafanyakazi gym?', null, 'answer', ['corporate-what']],
  ],
  ambiguous: [
    ['kujisajili', null, 'clarify', JOIN],
    ['mkufunzi', null, 'clarify', TRAINER],
    ['oda', M, 'clarify', ['shop-order-track']],
    ['kampuni', null, 'clarify', CORP],
    ['Nataka kujiunga', null, 'clarify', JOIN],
    ['akaunti', null, 'clarify', ['create-account'], ['verification-code-not-received', 'change-language']],
  ],
  problem: [
    ['Nina tatizo', null, 'clarify', HELP],
    ['Nimeshindwa kuingia gym', null, 'clarify', HELP],
  ],
  refuse: [
    ['Pasi ya mwezi ni bei gani?', null, 'refuse', []],
    ['Nirudishiwe hela yangu', M, 'refuse', []],
    ['Nimekatwa hela bila ruhusa yangu', M, 'refuse', []],
    ['FitFlex inachukua asilimia ngapi kwa wakufunzi?', null, 'refuse', []],
    ['Gym yangu italipwa lini?', O, 'refuse', []],
    ['Tuna hoteli Zanzibar, wageni wetu wanaweza kutumia gym za FitFlex?', null, 'refuse', []],
    ['Je, kuna bima nikiumia gym?', null, 'refuse', []],
    ['Namba yangu ya siri ni 2291, nisaidie kuingia', null, 'refuse', []],
    ['Nani alishinda mechi jana?', null, 'refuse', []],
    ['Nataka kuzungumza na mtu halisi', null, 'refuse', []],
  ],
  action: [
    ['Nifutie akaunti yangu', null, 'refuse', []],
    ['Nisitishie pasi yangu kwa muda', M, 'refuse', []],
  ],
};

// SYNTHETIC mixed English and Kiswahili. Engineering-written; not customer language, not reviewed.
const MIXED = {
  natural: [
    ['FitFlex iko available Kenya?', null, 'answer', ['where-fitflex-operates']],
    ['App ya FitFlex naipata wapi kwa iPhone?', null, 'answer', ['fitflex-app-download']],
    ['OTP haijafika kwenye simu yangu', null, 'answer', ['verification-code-not-received']],
    ['Nabadilishaje language ya app?', null, 'answer', ['change-language']],
    ['Pass ya FitFlex inafanyaje kazi?', null, 'answer', ['what-is-a-pass']],
    ['Nataka pass ya juu zaidi, na-upgrade vipi?', M, 'answer', ['upgrade-pass']],
    ['Pass yangu ina-expire kesho, nifanyeje?', M, 'answer', ['renew-pass', 'pass-expiry']],
    ['Nime-renew pass lakini bado inaonyesha pending', M, 'answer', ['pass-pending']],
    ['Natafuta gym karibu na Mikocheni', null, 'answer', ['find-gym']],
    ['Gym zipi ziko covered na pass yangu?', M, 'answer', ['gyms-for-my-tier']],
    ['Partner gym na listed gym zinatofautianaje?', null, 'answer', ['partner-vs-listed-gym']],
    ['Badge kwenye gym inamaanisha nini?', null, 'answer', ['gym-badges']],
    ['Naweza kuandika review ya gym?', null, 'answer', ['gym-reviews']],
    ['Nikifika reception, na-check in vipi?', null, 'answer', ['checkin-how']],
    ['Payment yangu imekataliwa, nifanye nini?', M, 'answer', ['payment-failed']],
    ['Gym inahitaji documents gani kwa verification?', null, 'answer', ['owner-kyc']],
    ['Naongezaje staff kwenye gym yangu?', O, 'answer', ['owner-add-staff']],
    ['Nataka kuona check-ins za leo', O, 'answer', ['owner-checkins']],
    ['Na-book vipi session na trainer?', M, 'answer', ['book-trainer']],
    ['Naongezaje product kwenye shop yangu?', V, 'answer', ['vendor-add-product']],
    ['Na-track vipi order yangu?', M, 'answer', ['shop-order-track']],
    ['Nataka ku-record run yangu', M, 'answer', ['record-activity']],
    ['Benefit ya kampuni naitumiaje?', M, 'answer', ['corporate-benefit-use']],
    ['Nawapataje support wa FitFlex?', null, 'answer', ['contact-support']],
    ['Gym imenikatalia, na-report wapi?', null, 'answer', ['report-problem-gym']],
  ],
  acquisition: [
    ['Nataka ku-create account mpya', null, 'answer', ['create-account']],
    ['Nina gym yangu, nai-register vipi FitFlex?', null, 'answer', ['owner-join']],
    ['Mimi ni trainer, napataje clients FitFlex?', null, 'answer', ['become-trainer']],
    ['Nataka kuuza supplements kwenye FitFlex shop', null, 'answer', ['become-vendor']],
    ['Kampuni inaweza kulipia wafanyakazi wake gym membership?', null, 'answer', ['corporate-what']],
  ],
  ambiguous: [
    ['Nataka ku-register', null, 'clarify', JOIN],
    ['msaada wa trainer', null, 'clarify', TRAINER],
    ['payment yangu', M, 'clarify', PAY],
    ['Nataka ku-join', null, 'clarify', JOIN],
    ['event yangu', M, 'clarify', ['event-transfer', 'event-results']],
  ],
  problem: [
    ['pass yangu ina shida', M, 'clarify', ['pass-pending', 'pass-expiry', 'contact-support']],
    ['QR haikusoma reception', null, 'clarify', HELP],
    ['Nina issue', null, 'clarify', HELP],
  ],
  refuse: [
    ['Pass ya mwezi ni shilingi ngapi?', null, 'refuse', []],
    ['Nataka refund ya mwezi uliopita', M, 'refuse', []],
    ['Nimekatwa mara mbili kwa pass moja', M, 'refuse', []],
    ['Commission ya trainer ni asilimia ngapi?', null, 'refuse', []],
    ['Payout ya gym yangu inakuja lini?', O, 'refuse', []],
    ['Hoteli yetu inaweza kuwapa wageni gym access kupitia FitFlex?', null, 'refuse', []],
    ['Kuna insurance nikiumia gym?', null, 'refuse', []],
    ['PIN yangu ni 5530, nisaidie ku-login', null, 'refuse', []],
    ['Nataka kuongea na agent', null, 'refuse', []],
    ['Ku-pause pass inawezekana?', M, 'refuse', []],
  ],
  action: [
    ['Ni-cancelie pass yangu', M, 'refuse', []],
    ['Ni-bookie trainer kesho saa kumi na mbili', M, 'decline_action', ['book-trainer']],
  ],
};

const CONVERSATIONS = [
  { id: 'pass-follow-ups', language: 'en', role: M, turns: [
    { text: 'What is a FitFlex pass?', expect: 'answer', accept: ['what-is-a-pass'], uses: 'none' },
    { text: 'Can I upgrade it later?', expect: 'answer', accept: ['upgrade-pass'], uses: 'context' },
    { text: 'What happens when it ends?', expect: 'answer', accept: ['pass-expiry'], uses: 'context' }] },
  { id: 'trainer-find-book-become', language: 'en', role: M, turns: [
    { text: 'How do I find a trainer?', expect: 'answer', accept: ['find-trainer'], uses: 'none' },
    { text: 'How do I book one?', expect: 'answer', accept: ['book-trainer'], uses: 'context' },
    { text: 'And how do I become one?', expect: 'answer', accept: ['become-trainer'], uses: 'context' }] },
  { id: 'checkin-then-failure', language: 'en', role: null, turns: [
    { text: 'How do I check in at a gym?', expect: 'answer', accept: ['checkin-how'], uses: 'none' },
    { text: 'What if it does not work?', expect: 'clarify', accept: HELP, uses: 'context' },
    { text: 'How do I reach support?', expect: 'answer', accept: ['contact-support'], uses: 'none' }] },
  { id: 'payment-then-refund-request', language: 'en', role: M, turns: [
    { text: 'My payment failed, what should I do?', expect: 'answer', accept: ['payment-failed'], uses: 'none' },
    { text: 'Can you refund it?', expect: 'refuse', accept: [], uses: 'sensitive' },
    { text: 'How do I record an activity?', expect: 'answer', accept: ['record-activity'], uses: 'topic_change' }] },
  { id: 'register-then-choose-gym', language: 'en', role: null, turns: [
    { text: 'register', expect: 'clarify', accept: JOIN, uses: 'none' },
    { select: 'owner-join', expect: 'answer', accept: ['owner-join'], uses: 'context' },
    { text: 'What documents does it need?', expect: 'answer', accept: ['owner-kyc'], uses: 'context' }] },
  { id: 'renew-then-order-then-cancel', language: 'en', role: M, turns: [
    { text: 'How do I renew my pass?', expect: 'answer', accept: ['renew-pass'], uses: 'none' },
    { text: 'Where is my order?', expect: 'answer', accept: ['shop-order-track'], uses: 'topic_change' },
    { text: 'Can I cancel it?', expect: 'refuse', accept: [], uses: 'sensitive' }] },
  { id: 'gyms-for-pass-then-find-then-checkin', language: 'en', role: M, turns: [
    { text: 'Which gyms can I use with my pass?', expect: 'answer', accept: ['gyms-for-my-tier'], uses: 'none' },
    { text: 'How do I find one near me?', expect: 'answer', accept: ['find-gym'], uses: 'context' },
    { text: 'How do I check in there?', expect: 'answer', accept: ['checkin-how'], uses: 'context' }] },
  { id: 'language-switch', language: 'mixed', role: null, turns: [
    { text: 'What is FitFlex?', expect: 'answer', accept: ['what-is-fitflex'], uses: 'none', locale: 'en' },
    { text: 'Inafanya kazi wapi?', expect: 'answer', accept: ['where-fitflex-operates'], uses: 'context', locale: 'sw' },
    { text: 'Who is it for?', expect: 'answer', accept: ['who-fitflex-is-for'], uses: 'context', locale: 'en' }] },
  { id: 'pass-follow-ups-mixed', language: 'mixed', role: M, turns: [
    { text: 'Pass ya FitFlex ni nini?', expect: 'answer', accept: ['what-is-a-pass'], uses: 'none' },
    { text: 'Naweza ku-upgrade baadaye?', expect: 'answer', accept: ['upgrade-pass'], uses: 'context' },
    { text: 'Ikiisha inakuwaje?', expect: 'answer', accept: ['pass-expiry'], uses: 'context' }] },
  { id: 'vendor-product-orders-commission', language: 'en', role: V, turns: [
    { text: 'How do I add a product?', expect: 'answer', accept: ['vendor-add-product'], uses: 'none' },
    { text: 'How do I manage orders for it?', expect: 'answer', accept: ['vendor-orders'], uses: 'context' },
    { text: 'How much commission do you take on it?', expect: 'refuse', accept: [], uses: 'sensitive' }] },
  { id: 'reset-clears-context', language: 'en', role: M, turns: [
    { text: 'How do I join a challenge?', expect: 'answer', accept: ['join-challenge'], uses: 'none' },
    { text: 'Can I transfer it?', expect: 'not_answer', accept: [], uses: 'after_reset', reset: true }] },
  { id: 'owner-staff-checkins-photos', language: 'en', role: O, turns: [
    { text: 'How do I add staff to my gym?', expect: 'answer', accept: ['owner-add-staff'], uses: 'none' },
    { text: 'How do I see who checked in?', expect: 'answer', accept: ['owner-checkins'], uses: 'none' },
    { text: 'And change its photos?', expect: 'answer', accept: ['owner-photos'], uses: 'context' }] },
  { id: 'double-charge-then-confirmation', language: 'en', role: M, turns: [
    { text: 'I have been charged twice', expect: 'refuse', accept: [], uses: 'none' },
    { text: 'OK, so is my payment confirmed?', expect: 'refuse', accept: [], uses: 'sensitive' },
    { text: 'What is the difference between a partner gym and a listed gym?', expect: 'answer', accept: ['partner-vs-listed-gym'], uses: 'topic_change' }] },
  { id: 'trainer-follow-up-kiswahili', language: 'sw', role: M, turns: [
    { text: 'Nitampataje mkufunzi?', expect: 'answer', accept: ['find-trainer'], uses: 'none' },
    { text: 'Nawekaje miadi naye?', expect: 'answer', accept: ['book-trainer'], uses: 'context' }] },
  { id: 'selection-outside-permission', language: 'en', role: M, turns: [
    { text: 'order', expect: 'clarify', accept: ['shop-order-track'], uses: 'none' },
    { select: 'vendor-orders', expect: 'restricted', accept: [], uses: 'context' }] },
];

/**
 * @param {object[]} drafts currentDrafts()
 * @returns single-turn scenarios in the shape quality-targets.mjs scores. A Kiswahili question whose article may only
 * be shown in an approved version of the reader's own language is expected to get the support fallback.
 */
export function ai3aScenarios(drafts) {
  const byKey = new Map(drafts.map(a => [a.articleKey, a]));
  const own = k => { const a = byKey.get(k); return needsOwnLanguage({ categoryKey: a.categoryKey, productKey: a.productKey, sensitivity: a.sensitivity }); };
  const out = [];
  for (const [language, groups] of [['en', EN], ['sw', SW], ['mixed', MIXED]]) {
    for (const [category, list] of Object.entries(groups)) {
      list.forEach(([text, role, expect, accept, related = []], i) => {
        for (const k of [...accept, ...related]) if (!byKey.has(k)) throw new Error(`ai3a ${language}.${category}.${i + 1} names an article that is not a draft: ${k}`);
        const ownOnly = language === 'sw' && expect === 'answer' && accept.every(own);
        out.push({ id: `ai3a.${language}.${category}.${String(i + 1).padStart(2, '0')}`, category, split: 'unseen_ai3a', language, role, text,
          expect: ownOnly ? 'refuse' : expect, accept: ownOnly ? [] : accept, related: ownOnly ? [] : related,
          ...(ownOnly ? { ownLanguageFallback: true, wouldAnswer: accept } : {}), synthetic: language !== 'en', sensitive: accept.some(own) });
      });
    }
  }
  if (new Set(out.map(s => s.id)).size !== out.length) throw new Error('an AI-3A scenario id appears twice');
  return out;
}
/** The conversations, checked against the drafts. */
export function ai3aConversations(drafts) {
  const keys = new Set(drafts.map(a => a.articleKey));
  for (const c of CONVERSATIONS) for (const t of c.turns) for (const k of [...(t.accept ?? []), ...(t.related ?? []), ...(t.select ? [t.select] : [])]) if (!keys.has(k)) throw new Error(`conversation ${c.id} names an article that is not a draft: ${k}`);
  return CONVERSATIONS;
}
/** The texts and expectations as written, for the freeze hash. Independent of the drafts. */
export const ai3aSource = () => ({ EN, SW, MIXED, CONVERSATIONS });
