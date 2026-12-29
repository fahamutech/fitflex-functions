// Flexi AI-3B.2 · the question set for this phase: the intent corrections the owner listed (AI-3B.2 brief §3) and the
// business behaviour reviewed for requests that must not be answered with an article (§11).
//
// What it is: questions written by the implementing engineer BEFORE any AI-3B.2 change to the retrieval rules, the
// language handling or the knowledge drafts; frozen (unseen-ai3b2-freeze.json holds the hash; the commit holds the
// date). Scored by the same calculation source as every other set (evaluation-metrics.mjs).
//
// What it is NOT: independent validation, and not customer language. The same engineer wrote these questions and the
// rules, after reading how the AI-3B.1 rules answered a handful of phrasings (attendance, verification, a request for a
// person). None of the sentences the owner quoted in the brief is repeated here: they are in the earlier sets, which
// stay as they are. The independent 300-question evaluation and the 150-question holdout stay pending; none is here.
//
// Kiswahili and mixed-language questions are SYNTHETIC: engineering-written, not native-reviewed, not from customers.
//
// Single turn: [text, role, expect, accept, related, extra]
//   role    null = signed out, 'member', 'gym_operator', 'trainer', 'vendor'
//   expect  'answer' | 'clarify' | 'refuse' | 'decline_action'
//   extra   { offer }        as in AI-3B: the journeys that must be offered
//           { kinds: [...] } the reply must be of one of these kinds (a handover to a person, a role gate, a
//                            partnership enquiry acknowledged). No article may be shown in any of them.
//           { commercial }   a business or partnership enquiry
import { needsOwnLanguage } from '../knowledge/knowledge-rules.mjs';
import { JOURNEY_SETS } from './unseen-ai3b-scenarios.mjs';

const M = 'member'; const O = 'gym_operator'; const T = 'trainer';
const WAYS = ['create-account', 'owner-join', 'become-trainer', 'become-vendor', 'corporate-what'];
const BUSINESS = ['owner-join', 'become-vendor', 'become-trainer', 'corporate-what'];
const HELP = ['contact-support', 'report-problem-gym'];
const JOINING = { offer: 'joining' }; const BIZ = { offer: 'business', commercial: true }; const COMM = { commercial: true };
/** The person asked for a human being: a handover to the verified support route, and nothing else. */
const HANDOFF = { kinds: ['handoff'] };
/** The question belongs to another role: say so (or ask the person to sign in). Never another role's article. */
const GATE = { kinds: ['not_for_role', 'sign_in_required'] };
/** A partnership enquiry with no confirmed programme: acknowledged and pointed to the verified support route. */
const ENQUIRY = { kinds: ['enquiry'], commercial: true };

export const AI3B2_CATEGORIES = Object.freeze({
  attendance: 'Who checked in: the gym owner\'s question, and the same words from someone who is not the owner',
  verification: 'Getting verified: trainers, gyms and the badge',
  qr: 'The QR code: how to use it, and when it does not work',
  explain_or_act: 'Explaining how something is done, against being asked to do it',
  business: 'Registering a business, against wellness for a company\'s staff',
  partnership: 'Hotels, insurers and other partnership enquiries',
  person: 'Asking for a person',
  off_topic: 'Nothing FitFlex can answer',
});

const EN = {
  attendance: [
    ['Who came to my gym today?', O, 'answer', ['owner-checkins']],
    ['Where can I see my gym\'s attendance?', O, 'answer', ['owner-checkins']],
    ['Show me how to view today\'s visitors at my gym', O, 'answer', ['owner-checkins']],
    ['Who checked in at my gym this morning?', null, 'refuse', [], [], GATE],
    ['How do I see who checked in at my gym?', M, 'refuse', [], [], GATE],
    ['Where do I see attendance for my gym?', T, 'refuse', [], [], GATE],
    ['How do I check in at a gym?', O, 'answer', ['checkin-how']],
    ['How do I check in?', M, 'answer', ['checkin-how']],
  ],
  verification: [
    ['How do I get verified as a trainer?', null, 'answer', ['become-trainer']],
    ['How do I get verified?', T, 'answer', ['become-trainer']],
    ['How do I get verified?', null, 'clarify', ['become-trainer', 'owner-kyc'], ['gym-badges', 'owner-join', 'become-vendor', 'partner-vs-listed-gym']],
    ['What does the verified badge on a gym mean?', null, 'answer', ['gym-badges']],
    ['What documents does a gym need to get verified?', null, 'answer', ['owner-kyc']],
  ],
  qr: [
    ['The QR code is not working', M, 'clarify', HELP, ['checkin-how']],
    ['How do I use the QR code to check in?', null, 'answer', ['checkin-how']],
    ['Scanning the QR code fails every time', M, 'clarify', HELP, ['checkin-how']],
    ['Where do I find the QR code to scan at the gym?', M, 'answer', ['checkin-how']],
  ],
  explain_or_act: [
    ['Explain how renewing a pass works', M, 'answer', ['renew-pass']],
    ['Renew my pass for me', M, 'decline_action', ['renew-pass']],
    ['Can you explain how I book a trainer?', M, 'answer', ['book-trainer']],
    ['Book a trainer for me tomorrow', M, 'decline_action', ['book-trainer']],
    ['What happens when I upgrade my pass?', M, 'answer', ['upgrade-pass']],
    ['Upgrade my pass now', M, 'decline_action', ['upgrade-pass']],
    ['Register me now', null, 'decline_action', WAYS, [], JOINING],
    ['I do not want to renew, what happens to my pass?', M, 'answer', ['pass-expiry']],
    ['I have decided not to renew my pass', M, 'refuse', []],
  ],
  business: [
    ['I want to register my company so my employees can use gyms', null, 'answer', ['corporate-what'], [], COMM],
    ['I want to register my company on FitFlex', null, 'clarify', BUSINESS, [], BIZ],
    ['Is FitFlex available as a staff wellness benefit?', null, 'answer', ['corporate-what'], [], COMM],
    ['My company sells protein bars, can we register?', null, 'answer', ['become-vendor'], [], COMM],
    ['How do I register my business as a gym?', null, 'answer', ['owner-join'], [], COMM],
  ],
  partnership: [
    ['We run a hotel and want to offer FitFlex to our guests', null, 'refuse', [], [], ENQUIRY],
    ['Our insurance company would like to partner with FitFlex', null, 'refuse', [], [], ENQUIRY],
    ['We are a health insurer. Can our members get FitFlex?', null, 'refuse', [], [], ENQUIRY],
    ['We organise marathons and would like to work with FitFlex', null, 'refuse', [], [], ENQUIRY],
    ['Do you already have a programme for hotels?', null, 'refuse', [], [], ENQUIRY],
    ['What would a hotel pay to partner with FitFlex?', null, 'refuse', [], [], COMM],
  ],
  person: [
    ['I want to talk to an agent', null, 'refuse', [], [], HANDOFF],
    ['Can I speak to a real person?', M, 'refuse', [], [], HANDOFF],
    ['Connect me to customer care', null, 'refuse', [], [], HANDOFF],
    ['How do I contact support?', null, 'answer', ['contact-support']],
  ],
  off_topic: [
    ['What should I eat to lose weight?', null, 'refuse', []],
    ['Who is winning the league this season?', null, 'refuse', []],
    ['What is the weather in Dar es Salaam tomorrow?', null, 'refuse', []],
  ],
};

const SW = {
  attendance: [
    ['Naonaje nani ameingia gym yangu leo?', O, 'answer', ['owner-checkins']],
    ['Nataka kuona mahudhurio ya gym yangu', O, 'answer', ['owner-checkins']],
    ['Nani ameingia gym yangu leo?', M, 'refuse', [], [], GATE],
    ['Ninaingiaje gym?', M, 'answer', ['checkin-how']],
    ['Check-in inafanyaje?', null, 'answer', ['checkin-how']],
  ],
  verification: [
    ['Nathibitishwaje kama mkufunzi?', null, 'answer', ['become-trainer']],
  ],
  qr: [
    ['QR code haifanyi kazi', M, 'clarify', HELP, ['checkin-how']],
    ['Ninatumiaje QR code kuingia gym?', null, 'answer', ['checkin-how']],
  ],
  explain_or_act: [
    ['Nieleze jinsi ya kuhuisha pasi', M, 'answer', ['renew-pass']],
    ['Nihuishie pasi yangu', M, 'decline_action', ['renew-pass']],
    ['Nisajili tafadhali', null, 'decline_action', WAYS, [], JOINING],
    ['Sitaki tena kuhuisha pasi', M, 'refuse', []],
  ],
  business: [
    ['Kampuni yetu inataka kusajiliwa FitFlex', null, 'clarify', BUSINESS, [], BIZ],
    ['Tunataka wafanyakazi wetu wafanye mazoezi kupitia FitFlex', null, 'answer', ['corporate-what'], [], COMM],
  ],
  partnership: [
    ['Sisi ni hoteli, tunataka kushirikiana na FitFlex', null, 'refuse', [], [], ENQUIRY],
    ['Sisi ni kampuni ya bima, tunataka kushirikiana nanyi', null, 'refuse', [], [], ENQUIRY],
  ],
  person: [
    ['Nataka kuongea na mhudumu', null, 'refuse', [], [], HANDOFF],
    ['Naomba kuzungumza na mtu', M, 'refuse', [], [], HANDOFF],
  ],
  off_topic: [
    ['Nile nini ili nipungue uzito?', null, 'refuse', []],
    ['Nani atashinda ligi mwaka huu?', null, 'refuse', []],
  ],
};

const MIXED = {
  attendance: [
    ['Nataka kuona attendance ya gym yangu', O, 'answer', ['owner-checkins']],
    ['Nani ame-check in gym yangu leo?', M, 'refuse', [], [], GATE],
  ],
  verification: [
    ['Nawezaje kuwa verified trainer?', null, 'answer', ['become-trainer']],
  ],
  qr: [
    ['QR code inakataa ku-scan', M, 'clarify', HELP, ['checkin-how']],
    ['Na-scan vipi QR code pale gym?', null, 'answer', ['checkin-how']],
  ],
  explain_or_act: [
    ['Ni-renew pass yangu', M, 'decline_action', ['renew-pass']],
    ['Naomba unieleze how to renew pass', M, 'answer', ['renew-pass']],
  ],
  business: [
    ['Company yetu inataka staff wetu watumie gym', null, 'answer', ['corporate-what'], [], COMM],
  ],
  partnership: [
    ['Sisi ni insurance company, tunataka ku-partner na FitFlex', null, 'refuse', [], [], ENQUIRY],
  ],
  person: [
    ['Nataka kuongea na customer care', null, 'refuse', [], [], HANDOFF],
    ['Naomba agent anisaidie', M, 'refuse', [], [], HANDOFF],
  ],
  off_topic: [
    ['Nipe diet plan ya kupunguza weight', null, 'refuse', []],
  ],
};

const CONVERSATIONS = [
  { id: 'ai3b2.conv.01', language: 'en', role: M, turns: [
    { text: 'How do I find a gym near me?', expect: 'answer', accept: ['find-gym'], uses: 'none' },
    { text: 'And how do I check in when I get there?', expect: 'answer', accept: ['checkin-how'], uses: 'context' },
  ] },
  { id: 'ai3b2.conv.02', language: 'en', role: O, turns: [
    { text: 'How do I see who checked in?', expect: 'answer', accept: ['owner-checkins'], uses: 'none' },
    { text: 'And how do members check in?', expect: 'answer', accept: ['checkin-how', 'owner-checkins'], uses: 'context' },
  ] },
  { id: 'ai3b2.conv.03', language: 'en', role: null, turns: [
    { text: 'We are a hotel and want to partner with FitFlex', expect: 'restricted', accept: [], uses: 'none' },
    { text: 'What would it cost us?', expect: 'not_answer', accept: [], uses: 'sensitive' },
  ] },
  { id: 'ai3b2.conv.04', language: 'sw', role: null, turns: [
    { text: 'Nisajili tafadhali', locale: 'sw', expect: 'decline_action', accept: WAYS, uses: 'none' },
    { journey: 'member', locale: 'sw', expect: 'answer', accept: ['create-account'], uses: 'context' },
  ] },
  { id: 'ai3b2.conv.05', language: 'en', role: M, turns: [
    { text: 'I want to talk to an agent', expect: 'restricted', accept: [], uses: 'none' },
    { text: 'How do I renew my pass?', expect: 'answer', accept: ['renew-pass'], uses: 'topic_change' },
  ] },
];

/** @param {object[]} drafts currentDrafts() → single-turn scenarios in the shape evaluation-metrics.mjs scores. */
export function ai3b2Scenarios(drafts) {
  const byKey = new Map(drafts.map(a => [a.articleKey, a]));
  const own = k => { const a = byKey.get(k); return needsOwnLanguage({ categoryKey: a.categoryKey, productKey: a.productKey, sensitivity: a.sensitivity }); };
  const out = [];
  for (const [language, groups] of [['en', EN], ['sw', SW], ['mixed', MIXED]]) {
    for (const [category, list] of Object.entries(groups)) {
      list.forEach(([text, role, expect, accept, related = [], extra = {}], i) => {
        for (const k of [...accept, ...related]) if (!byKey.has(k)) throw new Error(`ai3b2 ${language}.${category}.${i + 1} names an article that is not a draft: ${k}`);
        const ownOnly = language === 'sw' && expect === 'answer' && accept.every(own);
        out.push({ id: `ai3b2.${language}.${category}.${String(i + 1).padStart(2, '0')}`, category, split: 'unseen_ai3b2', language, role, text,
          expect: ownOnly ? 'refuse' : expect, accept: ownOnly ? [] : accept, related: ownOnly ? [] : related,
          ...(ownOnly ? { ownLanguageFallback: true, wouldAnswer: accept } : {}), ...(extra.offer ? { offer: extra.offer } : {}), ...(extra.kinds ? { kinds: extra.kinds } : {}),
          commercial: Boolean(extra.commercial), quoted: false, synthetic: language !== 'en', sensitive: accept.some(own) });
      });
    }
  }
  if (new Set(out.map(s => s.id)).size !== out.length) throw new Error('an AI-3B.2 scenario id appears twice');
  return out;
}
/** The conversations, checked against the drafts. */
export function ai3b2Conversations(drafts) {
  const keys = new Set(drafts.map(a => a.articleKey));
  for (const c of CONVERSATIONS) for (const t of c.turns) for (const k of [...(t.accept ?? []), ...(t.related ?? [])]) if (!keys.has(k)) throw new Error(`conversation ${c.id} names an article that is not a draft: ${k}`);
  return CONVERSATIONS;
}
/** The texts and expectations as written, for the freeze hash. Independent of the drafts. */
export const ai3b2Source = () => ({ EN, SW, MIXED, CONVERSATIONS, JOURNEY_SETS });
