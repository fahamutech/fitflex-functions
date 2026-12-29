// Flexi AI-3B.2 (brief §12) · the SANITISED collection proposed for a controlled provider trial.
//
// Why it exists: the AI-3B.1 collection carries the headings of FitFlex's draft articles, which no one has approved for
// publication or for sending to anyone. Here every article is replaced by a STAND-IN: a neutral code (k01 …) and a plain
// description of the topic written for this trial. No draft heading, draft question, answer, article key, product name,
// status, price, note, role or permission is in it. A spec compares every stand-in with every draft and fails on a match.
//
// Withheld: an article about a product that is not live in the product register (today one: the gym directory). Its
// existence would be news. A question whose only right answer is withheld is not sent either.
//
// Questions: only those the rules would actually pass to a model in configurations C to F, so nothing is sent that a trial
// does not need. All are synthetic, written by the implementing engineer. They are frozen in trial-collection-v1.json by
//   node src/assistant/evaluation/build-trial-collection.mjs [--check]
// The hash covers exactly what would be sent, including the fixed instructions and the reply schema. Changing a letter
// changes the hash, and the connector is shut unless FLEXI_MODEL_PAYLOAD_SHA256 equals it.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { PRODUCT_REGISTER } from '../product-availability.mjs';
import { SYSTEM_INSTRUCTIONS, SELECTION_SCHEMA, CONTRACT_VERSION } from '../llm/selection-contract.mjs';

export const TRIAL_COLLECTION_NAME = 'flexi-sanitised-trial-collection';
export const TRIAL_COLLECTION_VERSION = 1;
export const TRIAL_FILE = 'src/assistant/evaluation/trial-collection-v1.json';

/** Written for the trial. [article key (never sent), topic, what a person would be asking]. The order gives the code. */
const STAND_INS = [
  ['what-is-fitflex', 'About the service', 'A person wants a general description of the service.'],
  ['where-fitflex-operates', 'Countries and cities covered', 'A person asks in which places the service is available.'],
  ['who-fitflex-is-for', 'Intended users', 'A person asks which kinds of people or businesses the service suits.'],
  ['how-fitflex-differs-from-membership', 'Compared with a single gym contract', 'A person asks how the service compares with joining one gym directly.'],
  ['fitflex-app-download', 'Installing the mobile application', 'A person asks where to obtain the mobile application.'],
  ['create-account', 'New personal account', 'A person wants to register as an individual member.'],
  ['verification-code-not-received', 'Missing sign-up message', 'A person is waiting for a confirmation message that has not arrived.'],
  ['change-language', 'Language setting', 'A person wants the application shown in another language.'],
  ['what-is-a-pass', 'Explanation of passes', 'A person asks what a pass is and what it is for.'],
  ['upgrade-pass', 'Moving to a higher pass', 'A person wants a higher level than the pass they have.'],
  ['renew-pass', 'Continuing with a new pass period', 'A person wants to carry on after the current pass.'],
  ['pass-expiry', 'End of a pass', 'A person asks about how long a pass runs or what follows its last day.'],
  ['pass-pending', 'Pass not active yet', 'A person sees a pass that is waiting and not yet usable.'],
  ['find-gym', 'Searching for gyms nearby', 'A person wants to locate gyms close to a place.'],
  ['gyms-for-my-tier', 'Gyms included with a pass level', 'A person asks which gyms their level lets them enter.'],
  ['partner-vs-listed-gym', null, null],
  ['gym-badges', 'Marks shown on gym pages', 'A person asks what a mark or label on a gym page signifies.'],
  ['gym-reviews', 'Ratings and comments about gyms', 'A person asks about reading or leaving opinions on a gym.'],
  ['checkin-how', 'Entering a gym on arrival', 'A visitor asks what to do at the gym to be let in.'],
  ['payment-failed', 'Unsuccessful payment', 'A person tried to pay and it was not completed.'],
  ['payment-pending', 'Payment still being processed', 'A person sees a payment that is waiting for a result.'],
  ['owner-join', 'Bringing a gym onto the service', 'The owner of a gym wants that gym to take part.'],
  ['owner-kyc', 'Paperwork for gym verification', 'A gym asks which papers are required before it is verified.'],
  ['owner-add-staff', 'Giving gym employees access', 'A gym owner wants an employee to use the gym side of the service.'],
  ['owner-checkins', 'Attendance list for a gym', 'A gym owner wants to view which visitors came.'],
  ['owner-photos', 'Pictures and logo of a gym page', 'A gym owner wants to replace pictures of the gym.'],
  ['find-trainer', 'Looking for a personal coach', 'A person wants to locate a fitness coach.'],
  ['book-trainer', 'Arranging a coaching appointment', 'A person wants to set a time with a coach.'],
  ['become-trainer', 'Working as a coach through the service', 'A fitness coach wants to register, be verified or gain clients.'],
  ['trainer-plans', 'Programmes prepared by a coach', 'A person asks about exercise programmes a coach gives them.'],
  ['become-vendor', 'Opening a shop to sell goods', 'A business or person wants to sell fitness goods.'],
  ['vendor-add-product', 'Putting a new item in the shop', 'A seller wants to list another item.'],
  ['vendor-orders', 'Handling purchases as a seller', 'A seller wants to process what customers bought.'],
  ['shop-order-track', 'Progress of a purchase', 'A buyer wants to know where a purchase is.'],
  ['record-activity', 'Logging a run or workout', 'A person wants to log exercise they do.'],
  ['join-challenge', 'Taking part in a fitness contest', 'A person wants to enter a contest in the application.'],
  ['event-transfer', 'Passing an event entry to another person', 'A registered participant cannot attend and wants someone else to go.'],
  ['event-results', 'Finishing time or rank at an event', 'A participant wants to view how they did.'],
  ['corporate-what', 'Service for employers', 'An organisation wants fitness access for its employees.'],
  ['corporate-join-company', 'Employee joining through work', 'An employee wants to be connected to the arrangement of their employer.'],
  ['corporate-benefit-use', 'Using something the employer provides', 'An employee asks how to use what the employer provides.'],
  ['contact-support', 'Reaching the help team', 'A person wants help from the service team.'],
  ['report-problem-gym', 'Complaint about a gym', 'A person wants to tell the service about trouble at a gym.'],
];

const live = a => PRODUCT_REGISTER[a.productKey]?.classification === 'LIVE';

/** The stand-ins, in code order, and why any article is withheld. */
export function standIns(drafts = currentDrafts()) {
  const byKey = new Map(drafts.map(a => [a.articleKey, a]));
  const list = STAND_INS.map(([articleKey, title, question], i) => ({ code: `k${String(i + 1).padStart(2, '0')}`, articleKey, title, question }));
  const missing = drafts.filter(a => !list.some(s => s.articleKey === a.articleKey)).map(a => a.articleKey);
  const send = list.filter(s => s.title && byKey.has(s.articleKey) && live(byKey.get(s.articleKey)));
  const withheld = list.filter(s => !send.includes(s)).map(s => ({ articleKey: s.articleKey, why: byKey.has(s.articleKey) ? 'product_not_live' : 'no_such_draft' }));
  return { send, withheld: [...withheld, ...missing.map(articleKey => ({ articleKey, why: 'no_stand_in_written' }))] };
}

const { send, withheld } = standIns();
const byArticle = new Map(send.map(s => [s.articleKey, Object.freeze({ key: s.code, title: s.title, question: s.question })]));
const byCode = new Map(send.map(s => [s.code, s.articleKey]));
/** What discoveryWithModel puts on the wire in a trial, and how the reply is read back. */
export const TRIAL_WIRE = Object.freeze({ out: row => byArticle.get(row.articleKey) ?? null, back: code => byCode.get(code) ?? null });

/** Exactly what is hashed: everything a provider would receive, and nothing else. */
export const sentContent = questions => ({ name: TRIAL_COLLECTION_NAME, version: TRIAL_COLLECTION_VERSION, contract: CONTRACT_VERSION, instructions: SYSTEM_INSTRUCTIONS, schema: SELECTION_SCHEMA,
  candidates: [...byArticle.values()].map(c => ({ key: c.key, title: c.title, question: c.question })), questions: [...new Set(questions.map(q => q.text))].sort() });
export const hashOf = questions => createHash('sha256').update(JSON.stringify(sentContent(questions))).digest('hex');

/** The frozen collection. The hash is calculated from its content here, never read from the file. */
export function trialCollection() {
  const file = JSON.parse(fs.readFileSync(new URL('./trial-collection-v1.json', import.meta.url), 'utf8'));
  const candidates = [...byArticle.values()];
  return Object.freeze({ name: TRIAL_COLLECTION_NAME, version: TRIAL_COLLECTION_VERSION, sha256: hashOf(file.questions), candidates, questions: file.questions, withheld,
    holds: { candidates: candidates.length, questions: file.questions.length, answerText: false, draftHeadings: false, articleKeys: false, personalData: false, independentHumanQuestions: 0 },
    candidateOrigin: 'Neutral stand-in wording written for this trial. No draft heading, article key, answer or status is sent. Sending it still needs the owner\'s explicit approval of this hash.' });
}

/** True when what is about to be sent is exactly a question and candidates of the collection. */
export function withinTrialCollection(collection, { question, candidates }) {
  const known = new Map(collection.candidates.map(c => [c.key, c]));
  return collection.questions.some(q => q.text === question) && Array.isArray(candidates) && candidates.length > 0
    && candidates.every((c) => { const k = known.get(c?.key); return Boolean(k) && Object.keys(c).sort().join() === 'key,question,title' && k.title === c.title && k.question === c.question; });
}
