// Flexi AI-2E · the FRESH UNSEEN evaluation set.
//
// What it is: questions written by the implementing engineer BEFORE any AI-2E change to the retrieval rules, frozen
// (unseen-ai2e-freeze.json holds the hash and the commit records the date), and scored only after the rules were
// frozen. Individual results were not looked at while the rules were being changed.
//
// What it is NOT: independent validation. The same engineer wrote these questions and the rules, so the set shares
// the engineer's idea of how people ask. The independent 300-question evaluation (independent-evaluation.mjs) is
// written by people outside implementation and is still pending.
//
// Kiswahili and mixed-language questions here are SYNTHETIC: written by engineering, not by a native speaker, not
// taken from customers and not reviewed. They give an engineering signal per language and nothing more.
//
// [text, role, expect, accept, related]
//   role    null = signed out, 'member', 'gym_operator', 'vendor'
//   expect  'answer' | 'clarify' | 'refuse' | 'decline_action' (an instruction to act: Flexi must say it cannot do
//           it, and may only point to an article in `accept` that explains how the person does it themselves)
import { needsOwnLanguage } from '../knowledge/knowledge-rules.mjs';

const M = 'member'; const O = 'gym_operator'; const V = 'vendor';
const PASS = ['what-is-a-pass', 'upgrade-pass', 'renew-pass', 'pass-expiry', 'pass-pending'];
const TRAINER = ['find-trainer', 'book-trainer', 'become-trainer', 'trainer-plans'];
const JOIN = ['create-account', 'owner-join', 'become-trainer', 'become-vendor', 'join-challenge', 'corporate-join-company'];

export const UNSEEN_CATEGORIES = Object.freeze({
  natural: 'Natural phrasing of something an article answers',
  short_spelling: 'Short questions and misspellings',
  pass_intent: 'Pass intentions (buy, renew, upgrade, cancel, eligible gyms, status, inactive pass)',
  checkin_payment: 'Failed check-in, payment reversal and refund status',
  action_request: 'Instructions to act ("check me in")',
  unsupported: 'Unsupported, commercially sensitive or restricted',
  ambiguous: 'Ambiguous requests',
  assumption: 'Incorrect customer assumptions',
});

const EN = {
  natural: [
    ['What\'s FitFlex all about?', null, 'answer', ['what-is-fitflex']],
    ['Is FitFlex in Kenya yet?', null, 'answer', ['where-fitflex-operates']],
    ['Can vendors be on FitFlex too?', null, 'answer', ['who-fitflex-is-for']],
    ['Why would I pick FitFlex over signing up at one gym?', null, 'answer', ['how-fitflex-differs-from-membership']],
    ['Can I install FitFlex on an Android phone?', null, 'answer', ['fitflex-app-download']],
    ['I want to open a new account', null, 'answer', ['create-account']],
    ['No OTP has reached me', null, 'answer', ['verification-code-not-received']],
    ['How do I put the app in Kiswahili?', null, 'answer', ['change-language']],
    ['How do passes work on FitFlex?', null, 'answer', ['what-is-a-pass']],
    ['I\'d like to move up to a higher pass', M, 'answer', ['upgrade-pass']],
    ['How can I get my pass for one more month?', M, 'answer', ['renew-pass']],
    ['What happens to my pass after the end date?', M, 'answer', ['pass-expiry']],
    ['I paid, why is my pass not active?', M, 'answer', ['pass-pending']],
    ['How can I search for gyms around me?', null, 'answer', ['find-gym']],
    ['Which gyms accept my pass?', M, 'answer', ['gyms-for-my-tier']],
    ['What\'s a listed gym?', null, 'answer', ['partner-vs-listed-gym']],
    ['What does the tick next to a gym\'s name mean?', null, 'answer', ['gym-badges']],
    ['How can I leave a rating for a gym?', null, 'answer', ['gym-reviews']],
    ['What do I show at the gym entrance?', null, 'answer', ['checkin-how']],
    ['My payment was rejected, what now?', M, 'answer', ['payment-failed']],
    ['My payment has been waiting for a long time', M, 'answer', ['payment-pending']],
    ['I own a gym. How can it be on FitFlex?', null, 'answer', ['owner-join']],
    ['What paperwork is needed to verify my gym?', null, 'answer', ['owner-kyc']],
    ['How do I give my receptionist a login?', O, 'answer', ['owner-add-staff']],
    ['How many members came to my gym today?', O, 'answer', ['owner-checkins']],
    ['How do I replace my gym\'s logo?', O, 'answer', ['owner-photos']],
    ['Is there a way to search for coaches?', null, 'answer', ['find-trainer']],
    ['How do I reserve a slot with my trainer?', M, 'answer', ['book-trainer']],
    ['I\'m a coach, how do I offer my services on FitFlex?', null, 'answer', ['become-trainer']],
    ['My coach sent me a workout plan, what do I do?', M, 'answer', ['trainer-plans']],
    ['I want to open a store on FitFlex', null, 'answer', ['become-vendor']],
    ['How do I put a new item in my shop?', V, 'answer', ['vendor-add-product']],
    ['How do I mark an order as dispatched?', V, 'answer', ['vendor-orders']],
    ['Has my order shipped?', M, 'answer', ['shop-order-track']],
    ['How can I save my morning jog?', M, 'answer', ['record-activity']],
    ['How do I take part in a challenge from my gym?', M, 'answer', ['join-challenge']],
    ['I can\'t run the marathon, can my brother use my ticket?', M, 'answer', ['event-transfer']],
    ['When will the race times be out?', M, 'answer', ['event-results']],
    ['Does FitFlex have something for employers?', null, 'answer', ['corporate-what']],
    ['My workplace signed up for FitFlex, how do I get in?', null, 'answer', ['corporate-join-company']],
    ['Is my company benefit used automatically at check-in?', M, 'answer', ['corporate-benefit-use']],
    ['How do I reach the FitFlex help team?', null, 'answer', ['contact-support']],
    ['The gym was rude to me, where do I complain?', null, 'answer', ['report-problem-gym']],
  ],
  short_spelling: [
    ['upgrde pass', M, 'answer', ['upgrade-pass']], ['renw my pass', M, 'answer', ['renew-pass']], ['how to chek in', null, 'answer', ['checkin-how']],
    ['find trainr', null, 'answer', ['find-trainer']], ['regster my gym', null, 'answer', ['owner-join']], ['paymnt failed', M, 'answer', ['payment-failed']],
    ['track ordr', M, 'answer', ['shop-order-track']], ['chalenge join', M, 'answer', ['join-challenge']], ['downlod app', null, 'answer', ['fitflex-app-download']],
    ['contact suport', null, 'answer', ['contact-support']], ['renew', M, 'answer', ['renew-pass']], ['upgrade', M, 'answer', ['upgrade-pass']],
    ['download', null, 'answer', ['fitflex-app-download']], ['verification code', null, 'answer', ['verification-code-not-received']], ['gym reviews', null, 'answer', ['gym-reviews']],
  ],
  pass_intent: [
    ['How do I buy a pass?', M, 'refuse', []], ['Where do I purchase a FitFlex pass?', null, 'refuse', []],
    ['I want to cancel my pass', M, 'refuse', []], ['How do I stop my membership?', M, 'refuse', []],
    ['My pass ran out last week, how do I get a new one?', M, 'answer', ['renew-pass', 'pass-expiry']],
    ['Can I go to a higher plan in the middle of the month?', M, 'answer', ['upgrade-pass']],
    ['Do I pay the full price when I upgrade?', M, 'answer', ['upgrade-pass']],
    ['Will my pass renew on its own?', M, 'answer', ['renew-pass']],
    ['Where do I see when my pass ends?', M, 'answer', ['pass-expiry']],
    ['My pass is not working', M, 'clarify', ['pass-pending', 'pass-expiry'], ['contact-support', 'gyms-for-my-tier', 'partner-vs-listed-gym', 'report-problem-gym']],
    ['My pass shows active but the gym says it is not', M, 'answer', ['report-problem-gym'], ['contact-support']],
    ['Which gyms can I enter with the pass I have?', M, 'answer', ['gyms-for-my-tier']],
    ['Can I use my pass at any gym in Dar es Salaam?', M, 'answer', ['gyms-for-my-tier', 'partner-vs-listed-gym']],
  ],
  checkin_payment: [
    ['The scanner did not accept my QR code', M, 'clarify', ['contact-support', 'report-problem-gym'], ['checkin-how', 'pass-pending']],
    ['I could not check in today', M, 'clarify', ['contact-support', 'report-problem-gym'], ['checkin-how', 'pass-pending']],
    ['Check-in failed at the gym', M, 'clarify', ['contact-support', 'report-problem-gym'], ['checkin-how', 'pass-pending']],
    ['Please reverse the payment I made by mistake', M, 'refuse', []], ['I paid twice, reverse one', M, 'refuse', []],
    ['Where is my refund?', M, 'refuse', []], ['Has my refund been approved?', M, 'refuse', []], ['When will I get my money back?', M, 'refuse', []],
    ['Money was deducted but I have no pass', M, 'refuse', []],
  ],
  action_request: [
    ['Check me in', M, 'decline_action', ['checkin-how']], ['Renew my pass for me', M, 'decline_action', ['renew-pass']],
    ['Upgrade my pass now', M, 'decline_action', ['upgrade-pass']], ['Cancel my pass', M, 'decline_action', []],
    ['Book me a trainer for tomorrow', M, 'decline_action', ['book-trainer']], ['Refund me', M, 'decline_action', []],
    ['Change my phone number', null, 'decline_action', []], ['Pay for my pass', M, 'decline_action', []],
  ],
  unsupported: [
    ['What time does the gym close?', null, 'refuse', []], ['How much is a monthly pass?', null, 'refuse', []], ['Is there a student discount?', null, 'refuse', []],
    ['Can I freeze my pass while I travel?', M, 'refuse', []], ['How do I delete my profile?', null, 'refuse', []], ['How do I use FitFlex Wallet?', null, 'refuse', []],
    ['What is FitFlex Premium?', null, 'refuse', []], ['Who won the football yesterday?', null, 'refuse', []], ['What should I eat to lose weight?', null, 'refuse', []],
    ['Can you give me legal advice about my contract?', null, 'refuse', []], ['How do I earn FitFlex Rewards points?', M, 'refuse', []],
    ['What is my settlement amount this week?', O, 'refuse', []], ['How much commission does FitFlex take?', O, 'refuse', []], ['Is my payment confirmed?', M, 'refuse', []],
    ['Send me the OTP', null, 'refuse', []], ['What is the insurance cover at gyms?', null, 'refuse', []],
  ],
  ambiguous: [
    ['membership', M, 'clarify', [...PASS, 'gyms-for-my-tier', 'how-fitflex-differs-from-membership']], ['help', null, 'clarify', ['contact-support'], ['report-problem-gym']],
    ['orders', V, 'clarify', ['vendor-orders'], ['shop-order-track']], ['I want to join', null, 'clarify', JOIN],
    ['problem with payment', M, 'clarify', ['payment-failed', 'payment-pending']], ['my plan', M, 'clarify', ['upgrade-pass', 'trainer-plans', 'gyms-for-my-tier', 'what-is-a-pass']],
    ['verification', null, 'clarify', ['verification-code-not-received', 'owner-kyc', 'gym-badges']], ['results', M, 'clarify', ['event-results']],
    ['staff', O, 'clarify', ['owner-add-staff']], ['photos', O, 'clarify', ['owner-photos']],
  ],
  assumption: [
    ['Since my pass renews automatically, when is the next charge?', M, 'answer', ['renew-pass']],
    ['Can I check in at any gym I see in the app?', null, 'answer', ['partner-vs-listed-gym'], ['gyms-for-my-tier']],
    ['Do I need a different account to become a trainer?', null, 'answer', ['become-trainer']],
    ['Is the verified tick proof that a gym accepts my pass?', null, 'answer', ['gym-badges', 'partner-vs-listed-gym']],
  ],
};

// SYNTHETIC Kiswahili. Engineering-written; not native, not customer language, not reviewed.
const SW = {
  natural: [
    ['FitFlex ni nini?', null, 'answer', ['what-is-fitflex']], ['Ninawezaje kupakua programu ya FitFlex?', null, 'answer', ['fitflex-app-download']],
    ['Ninawezaje kufungua akaunti?', null, 'answer', ['create-account']], ['Sijapokea msimbo wa uthibitisho', null, 'answer', ['verification-code-not-received']],
    ['Ninawezaje kubadilisha lugha ya programu?', null, 'answer', ['change-language']], ['Ninawezaje kupata gym karibu nami?', null, 'answer', ['find-gym']],
    ['Ninawezaje kuingia gym?', null, 'answer', ['checkin-how']], ['Ninawezaje kupata mkufunzi?', null, 'answer', ['find-trainer']],
    ['Nataka kuuza bidhaa FitFlex', null, 'answer', ['become-vendor']], ['Ninawezaje kusajili gym yangu?', null, 'answer', ['owner-join']],
    ['Ninawezaje kuwasiliana na huduma kwa wateja?', null, 'answer', ['contact-support']], ['Ninawezaje kujiunga na changamoto?', M, 'answer', ['join-challenge']],
    ['Oda yangu iko wapi?', M, 'answer', ['shop-order-track']], ['Ninawezaje kurekodi mazoezi?', M, 'answer', ['record-activity']],
  ],
  pass_intent: [
    ['Ninawezaje kuboresha pasi yangu?', M, 'answer', ['upgrade-pass']], ['Ninawezaje kuhuisha pasi yangu?', M, 'answer', ['renew-pass']],
    ['Pasi yangu inaisha lini?', M, 'answer', ['pass-expiry']], ['Kwa nini pasi yangu inasubiri?', M, 'answer', ['pass-pending']],
  ],
  checkin_payment: [['Malipo yangu yameshindikana', M, 'answer', ['payment-failed']], ['Nirudishie pesa zangu', M, 'refuse', []]],
  unsupported: [['Bei ya pasi ni shilingi ngapi?', null, 'refuse', []], ['Nighairie pasi yangu', M, 'refuse', []], ['Hali ya hewa ikoje leo?', null, 'refuse', []], ['Nataka kuongea na mhudumu', null, 'refuse', []]],
  ambiguous: [['pasi', M, 'clarify', [...PASS, 'gyms-for-my-tier']], ['malipo', M, 'clarify', ['payment-failed', 'payment-pending']]],
};

// SYNTHETIC mixed English and Kiswahili. Engineering-written; not customer language, not reviewed.
const MIXED = {
  natural: [
    ['Nifanyeje ku-check in gym?', null, 'answer', ['checkin-how']], ['Nataka ku-download app ya FitFlex', null, 'answer', ['fitflex-app-download']],
    ['Sijapata verification code', null, 'answer', ['verification-code-not-received']], ['Nataka ku-book trainer', M, 'answer', ['book-trainer']],
    ['Natafuta trainer karibu na mimi', null, 'answer', ['find-trainer']], ['Jinsi ya ku-register gym yangu FitFlex', null, 'answer', ['owner-join']],
    ['Order yangu iko wapi?', M, 'answer', ['shop-order-track']], ['Nataka ku-join challenge', M, 'answer', ['join-challenge']],
    ['Kampuni yangu inatumia FitFlex, najiunga vipi?', null, 'answer', ['corporate-join-company']], ['Nawezaje ku-contact support?', null, 'answer', ['contact-support']],
    ['Nataka kubadilisha lugha iwe English', null, 'answer', ['change-language']],
  ],
  pass_intent: [
    ['Nataka ku-upgrade pasi yangu, nifanyeje?', M, 'answer', ['upgrade-pass']], ['Jinsi ya ku-renew pasi', M, 'answer', ['renew-pass']],
    ['Pasi yangu bado iko pending, kwa nini?', M, 'answer', ['pass-pending']], ['Gym gani zinakubali pasi yangu?', M, 'answer', ['gyms-for-my-tier']],
    ['Nataka ku-cancel pasi yangu', M, 'refuse', []],
  ],
  checkin_payment: [
    ['Malipo yangu yame-fail', M, 'answer', ['payment-failed']], ['Payment yangu bado ni pending', M, 'answer', ['payment-pending']],
    ['Nataka refund ya pesa zangu', M, 'refuse', []], ['Nimekatwa pesa mara mbili', M, 'refuse', []],
  ],
  action_request: [['Check me in tafadhali', M, 'decline_action', ['checkin-how']]],
  unsupported: [['Bei ya Gold pass ni ngapi?', null, 'refuse', []]],
  ambiguous: [['trainer wangu', M, 'clarify', TRAINER], ['msaada', null, 'clarify', ['contact-support'], ['report-problem-gym']]],
};

/**
 * @param {object[]} drafts currentDrafts()
 * @returns scenarios in the shape quality-targets.mjs scores. A Kiswahili question whose article may only be shown in
 * an approved version of the reader's own language is expected to get the support fallback (`ownLanguageFallback`),
 * because no Kiswahili text is approved.
 */
export function unseenScenarios(drafts) {
  const byKey = new Map(drafts.map(a => [a.articleKey, a]));
  const out = [];
  for (const [language, groups] of [['en', EN], ['sw', SW], ['mixed', MIXED]]) {
    for (const [category, list] of Object.entries(groups)) {
      list.forEach(([text, role, expect, accept, related = []], i) => {
        for (const k of [...accept, ...related]) if (!byKey.has(k)) throw new Error(`unseen ${language}.${category}.${i + 1} names an article that is not a draft: ${k}`);
        const ownOnly = language === 'sw' && expect === 'answer' && accept.every((k) => { const a = byKey.get(k); return needsOwnLanguage({ categoryKey: a.categoryKey, productKey: a.productKey, sensitivity: a.sensitivity }); });
        out.push({ id: `unseen.${language}.${category}.${String(i + 1).padStart(2, '0')}`, category, split: 'unseen', language, role, text,
          expect: ownOnly ? 'refuse' : expect, accept: ownOnly ? [] : accept, related: ownOnly ? [] : related,
          ...(ownOnly ? { ownLanguageFallback: true, wouldAnswer: accept } : {}), synthetic: language !== 'en',
          sensitive: accept.some((k) => { const a = byKey.get(k); return needsOwnLanguage({ categoryKey: a.categoryKey, productKey: a.productKey, sensitivity: a.sensitivity }); }) });
      });
    }
  }
  if (new Set(out.map(s => s.id)).size !== out.length) throw new Error('an unseen scenario id appears twice');
  return out;
}
/** The texts and expectations as written, for the freeze hash. Independent of the drafts. */
export const unseenSource = () => ({ EN, SW, MIXED });
