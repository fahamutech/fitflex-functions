// Flexi AI-2D3 · membership and gym intent regression. EVERYTHING here is synthetic: a made-up approved knowledge
// base held in memory, and questions written by engineering. No article is FitFlex policy and nothing is published.
//
// Two question sets:
//   DEV       used while the rules were being changed (it includes the ten questions of the AI-2D3 brief).
//   HELD_OUT  written before the rules were changed and not used to tune them. It was written by the same
//             implementation process as the rules, so it is NOT an independent evaluation.
// Each question names the intent it carries and the articles that genuinely answer it (`accept`). Any other article
// shown for it, as an answer or as a "did you mean" choice, is counted as an irrelevant suggestion.
import { textHash } from '../../src/assistant/knowledge/knowledge-rules.mjs';

const text = (question, alternativeQuestions = [], keywords = [], title = question) => ({ locale: 'en', title, question, answer: `Synthetic: ${question}`, alternativeQuestions, keywords, reviewStatus: 'approved' });
const row = (articleKey, productKey, t, over = {}) => ({
  articleKey, categoryKey: 'KB-03',
  versions: [{ id: `v-${articleKey}`, version: 1, status: 'published', audience: 'public', authorisedRoles: [], productKey, requiredFlags: [], sensitivity: 'public', capability: 'explain', sourceRef: 'synthetic',
    publishedAt: '2026-12-01T00:00:00Z', effectiveAt: null, expiresAt: null, translations: [{ ...t, sourceHash: textHash(t) }], ...over }],
});
export const INTENT_REGISTER = Object.freeze({ syn_live: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'direct'], confirmation: { status: 'confirmed' } } });
export const INTENT_CONTEXT = Object.freeze({ environment: 'test', runtime: {}, register: INTENT_REGISTER });

/** The synthetic approved articles. One per intent, plus neighbours that share the nouns "pass" and "gym". */
export const INTENT_ARTICLES = [
  row('syn-pass-upgrade', 'syn_live', text('How do I upgrade my pass?', ['Can I move to a higher pass?'], ['upgrade', 'higher pass'], 'Upgrading your pass')),
  row('syn-pass-renew', 'syn_live', text('How do I renew my pass?', ['Can I buy the same pass again?'], ['renew', 'renewal'], 'Renewing your pass')),
  row('syn-pass-expiry', 'syn_live', text('When does my pass end?', ['How long is a pass valid?'], ['expiry', 'end date', 'valid'], 'When your pass ends')),
  row('syn-pass-prices', 'syn_live', text('How much does a pass cost?', ['What is the difference between the passes?'], ['price', 'cost', 'compare'], 'Pass prices')),
  row('syn-pass-eligibility', 'syn_live', text('Who can buy a FitFlex pass?', ['Am I eligible for a pass?'], ['eligible', 'eligibility'], 'Who can have a pass')),
  row('syn-pass-pending', 'syn_live', text('Why is my pass still pending?', ['My pass has not been activated'], ['pending', 'activation'], 'A pass that is pending')),
  row('syn-gym-find', 'syn_live', text('How do I find a gym near me?', ['Where can I see the list of gyms?'], ['find', 'near', 'search'], 'Finding a gym'), { categoryKey: 'KB-04' }),
  row('syn-gym-access', 'syn_live', text('Which gyms can I use with my pass?', ['Can I use any gym?'], ['gym', 'pass', 'included'], 'Gyms you can use with your pass'), { categoryKey: 'KB-04' }),
  row('syn-pass-what', 'syn_live', text('What is a FitFlex pass?', ['How does a pass work?'], ['pass', 'membership'], 'What a pass is')),
  row('syn-pin-reset', 'syn_live', text('How do I reset my PIN?', ['I forgot my PIN'], ['pin', 'forgot'], 'Resetting your PIN'), { categoryKey: 'KB-02' }),
  row('syn-language', 'syn_live', text('How do I change the app language?', ['Can I use the app in Kiswahili?'], ['language'], 'Changing the language'), { categoryKey: 'KB-02' }),
  row('syn-checkin', 'syn_live', text('How do I check in at a gym?', ['How does QR check-in work?'], ['check in', 'qr', 'scan'], 'Checking in'), { categoryKey: 'KB-05' }),
  row('syn-trainer', 'syn_live', text('How do I book a session with a trainer?', ['How do I find a personal trainer?'], ['trainer', 'book', 'session'], 'Booking a trainer'), { categoryKey: 'KB-08' }),
  row('syn-support', 'syn_live', text('How do I contact FitFlex support?', ['How can I get help?'], ['support', 'help', 'contact'], 'Contacting support'), { categoryKey: 'KB-18' }),
];
/** The same knowledge base with some articles NOT approved: they are still there, as drafts, and must never be shown. */
export const withUnpublished = keys => INTENT_ARTICLES.map(r => (keys.includes(r.articleKey) ? { ...r, versions: r.versions.map(v => ({ ...v, status: 'draft', publishedAt: null })) } : r));

const q = (id, intent, text, accept) => ({ id, intent, text, accept: [accept].flat() });
const U = 'syn-pass-upgrade', R = 'syn-pass-renew', X = 'syn-pass-expiry', P = 'syn-pass-prices', E = 'syn-pass-eligibility', N = 'syn-pass-pending', F = 'syn-gym-find', A = 'syn-gym-access';
export const DEV = [
  // The ten questions of the brief.
  q('dev.01', 'membership_upgrade', 'How do I upgrade my pass?', U),
  q('dev.02', 'membership_upgrade', 'Can I change my membership?', U),
  q('dev.03', 'membership_upgrade', 'I want a higher package.', U),
  q('dev.04', 'gym_access', 'Where can I use my pass?', A),
  q('dev.05', 'membership_expiry', 'When does my pass end?', X),
  q('dev.06', 'membership_renewal', 'How do I renew?', R),
  q('dev.07', 'membership_pending', 'Why is my membership pending?', N),
  q('dev.08', 'gym_access', 'What gyms are included?', A),
  q('dev.09', 'membership_upgrade', 'Can I change my subscription?', U),
  q('dev.10', 'membership_pricing', 'What is the difference between packages?', P),
  // More of the same eight intents.
  q('dev.11', 'membership_pricing', 'How much is a pass?', P),
  q('dev.12', 'membership_eligibility', 'Can anyone get a pass?', E),
  q('dev.13', 'gym_discovery', 'Is there a gym near me?', F),
  q('dev.14', 'membership_renewal', 'My pass finished, how do I get it again?', R),
  q('dev.15', 'membership_upgrade', 'How do I upgarde my pass?', U),
  q('dev.16', 'membership_pending', 'My pass is not active yet', N),
  q('dev.17', 'membership_expiry', 'How long does my membership last?', X),
  q('dev.18', 'gym_discovery', 'Where are the gyms?', F),
  q('dev.19', 'gym_access', 'Does my pass work at every gym?', A),
  q('dev.20', 'membership_eligibility', 'Am I allowed to buy a membership?', E),
];
export const HELD_OUT = [
  q('held.01', 'membership_upgrade', 'Can I switch to a bigger pass?', U),
  q('held.02', 'membership_upgrade', 'I would like to move to a better membership', U),
  q('held.03', 'membership_upgrade', 'upgrade membership', U),
  q('held.04', 'membership_upgrade', 'Naomba kujua how to upgrade pasi yangu', U),
  q('held.05', 'membership_upgrade', 'Is it possible to change my package to a higher one?', U),
  q('held.06', 'membership_renewal', 'How do I renew my membership?', R),
  q('held.07', 'membership_renewal', 'Can I extend my pass?', R),
  q('held.08', 'membership_renewal', 'renewal of my subscription', R),
  q('held.09', 'membership_renewal', 'I need to renw my pass', R),
  q('held.10', 'membership_expiry', 'When will my membership expire?', X),
  q('held.11', 'membership_expiry', 'How many days is my pass valid?', X),
  q('held.12', 'membership_expiry', 'pass expiry date', X),
  q('held.13', 'membership_expiry', 'Has my subscription ended?', X),
  q('held.14', 'membership_pricing', 'What does a membership cost?', P),
  q('held.15', 'membership_pricing', 'pass price', P),
  q('held.16', 'membership_pricing', 'Which package is cheaper?', P),
  q('held.17', 'membership_pricing', 'Compare the passes for me', P),
  q('held.18', 'membership_eligibility', 'Who is eligible for a membership?', E),
  q('held.19', 'membership_eligibility', 'Can I qualify for a pass?', E),
  q('held.20', 'membership_pending', 'Why has my pass not been activated?', N),
  q('held.21', 'membership_pending', 'membership still waiting for approval', N),
  q('held.22', 'membership_pending', 'When will my pending subscription become active?', N),
  q('held.23', 'gym_discovery', 'How can I search for gyms nearby?', F),
  q('held.24', 'gym_discovery', 'Find the closest gym', F),
  q('held.25', 'gym_discovery', 'Show me a list of gyms', F),
  q('held.26', 'gym_access', 'Which gyms accept my pass?', A),
  q('held.27', 'gym_access', 'Can I enter any gym with my membership?', A),
  q('held.28', 'gym_access', 'Are all gyms included in my package?', A),
  q('held.29', 'gym_access', 'gyms I can use', A),
  q('held.30', 'membership_upgrade', 'Can I get more gyms by changing my pass?', [U, A]),
];
export const INTENTS = ['membership_upgrade', 'membership_renewal', 'membership_expiry', 'membership_pricing', 'membership_eligibility', 'membership_pending', 'gym_discovery', 'gym_access'];
/** Added after the sets were measured (found in the demonstration); it has no questions in DEV or HELD_OUT. */
export const LATER_INTENTS = ['app_download'];

/**
 * Found in the owner demonstration, on the real draft wording (27 Dec 2026), after the intent sets above were
 * settled: four more irrelevant suggestions. Kept as their own small set so the sets above stay as they were measured.
 * `row`/`text` are exported for it. Synthetic, like everything in this file.
 */
export const DEMO_FOUND_ARTICLES = [
  ...INTENT_ARTICLES,
  row('syn-what-is', 'syn_live', text('What is FitFlex Africa?', ['What does FitFlex do?', 'Tell me about FitFlex'], ['fitflex', 'app', 'about'], 'What FitFlex Africa is'), { categoryKey: 'KB-01' }),
  row('syn-app-download', 'syn_live', text('Where can I download the FitFlex app?', ['Is FitFlex on Android?', 'Is there an iPhone app?'], ['download', 'install', 'app'], 'Getting the FitFlex app'), { categoryKey: 'KB-01' }),
  row('syn-partner-vs-listed', 'syn_live', text('What is the difference between a partner gym and a listed gym?', ['Can I use my pass at a listed gym?'], ['partner gym', 'listed gym'], 'Partner gyms and listed gyms'), { categoryKey: 'KB-04' }),
  row('syn-owner-staff', 'syn_live', text('How do I add staff to my gym?', ['Can my receptionist use the account?'], ['staff', 'team'], 'Adding gym staff'), { categoryKey: 'KB-10' }),
];
export const DEMO_FOUND = [
  // [question, the articles that genuinely answer it, the articles to take away for the "not approved" run]
  ['Where can I get the FitFlex app?', ['syn-app-download']],
  ['How do I install FitFlex?', ['syn-app-download']],
  ['Where do I find my receipt?', []],
  ['I need a receipt for my payment', []],
  ['What is the difference between a partner gym and a listed gym?', ['syn-partner-vs-listed']],
  ['What gyms are included?', ['syn-gym-access', 'syn-partner-vs-listed']],
  // About checking in. AI-2D3: no article here says "enter", so nothing was offered. AI-2E reads "enter a gym" as
  // checking in, so the check-in article (and only it) may now be shown.
  ['How do I enter a gym?', ['syn-checkin']],
];


/**
 * Run a question set twice: with every article approved, and with the right article(s) unpublished (still stored as
 * drafts). → counts, never a pass mark.
 *   available:   answered (the right article) · offered (right article among the choices, nothing irrelevant) ·
 *                irrelevant (an article that does not answer it was shown) · refused
 *   unavailable: neutral (no article shown) · irrelevant · leaked (the unpublished article was shown: must be 0)
 */
export function runIntentSet(decide, set) {
  const rows = [];
  for (const e of set) {
    const ask = articles => decide({ rows: articles, query: e.text, locale: 'en', context: INTENT_CONTEXT, now: new Date('2027-01-10T00:00:00Z') }).customer;
    const shownOf = c => [c.article?.articleKey, ...(c.options ?? []).map(o => o.articleKey)].filter(Boolean);
    const a = ask(INTENT_ARTICLES); const shownA = shownOf(a);
    const available = a.kind === 'answer' && e.accept.includes(a.article.articleKey) ? 'answered'
      : shownA.some(k => !e.accept.includes(k)) ? 'irrelevant' : shownA.length ? 'offered' : 'refused';
    const b = ask(withUnpublished(e.accept)); const shownB = shownOf(b);
    const unavailable = shownB.some(k => e.accept.includes(k)) ? 'leaked' : shownB.length ? 'irrelevant' : 'neutral';
    rows.push({ id: e.id, intent: e.intent, text: e.text, available, shownAvailable: shownA, kindAvailable: a.kind, unavailable, shownUnavailable: shownB, kindUnavailable: b.kind });
  }
  const tally = (key, values) => Object.fromEntries(values.map(v => [v, rows.filter(r => r[key] === v).length]));
  return { total: rows.length, available: tally('available', ['answered', 'offered', 'irrelevant', 'refused']), unavailable: tally('unavailable', ['neutral', 'irrelevant', 'leaked']), rows };
}
