// Flexi AI-3B (owner decisions §3, §4) · reading a request to register, to join as a business, or to partner.
// Pure; no model, no network. It decides WHICH QUESTION this is. It never writes an answer: the rules then give the
// stored wording of an article this caller may see, ask which journey is meant, or say that there is no approved
// information and point to support.
//
//   joining_unclear     "I want to register", "How do I join?": nothing says as what. Ask which journey.
//   business_unclear    "I want to register my business", "we want to partner": a business, of no stated kind.
//                       Ask which kind. A business is NOT assumed to be a corporate wellness client.
//   journey             the message says who is joining: member, gym_owner, trainer, vendor, corporate.
//                       The existing verified route for that journey is given; no redundant question.
//   unconfirmed         a kind of partnership with no approved FitFlex information (hotel or other accommodation,
//                       insurance, event organisers). No article; the way to support.
//   no_commitment       the enquiry asks for a price, a fee, a discount, terms, or whether an application will be
//                       accepted. Never answered from an article.
//   no_route            who to write to or call about a partnership. There is no approved contact route beyond the
//                       support page, and none is invented.
//
// What is read: the action (register, join, partner), the subject (a gym, a shop, a business), who is speaking,
// negation ("I am NOT a gym owner", "not myself"), and what is asked for (how to join / a price / a promise / a person).
// A reported failure or a restricted intention is never read here.

/** The journeys a clarification offers, in the owner's order. `article` names the journey whose approved article is its route. */
export const JOURNEY_SETS = Object.freeze({
  joining: Object.freeze([
    { code: 'member', article: 'member' }, { code: 'gym_owner', article: 'gym_owner' }, { code: 'trainer', article: 'trainer' },
    { code: 'vendor', article: 'vendor' }, { code: 'organisation', next: 'business' },
  ]),
  business: Object.freeze([
    { code: 'gym', article: 'gym_owner' }, { code: 'vendor', article: 'vendor' }, { code: 'trainer_business', article: 'trainer' },
    { code: 'corporate', article: 'corporate' }, { code: 'hospitality', article: null }, { code: 'other_partnership', article: null },
  ]),
});
export const JOURNEY_CODES = Object.freeze([...new Set(Object.values(JOURNEY_SETS).flat().map(j => j.code))]);
export const journeyByCode = code => Object.values(JOURNEY_SETS).flat().find(j => j.code === code) ?? null;

const norm = text => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** What a registration or partnership sentence may be about. Any other subject makes it a different question. */
const SUBJECTS = new Set(['fitflex', 'app', 'account', 'gym', 'trainer', 'shop', 'product', 'company', 'staff', 'benefit', 'hotel', 'event', 'session']);
const SELF = /\b(i|we|my|our|me|us|im)\b/;
const ORG = '(business|businesses|company|companies|organisation|organisations|organization|organizations|firm|enterprise)';
const ORG_RE = new RegExp(`\\b${ORG}\\b`);
const ORG_SELF = new RegExp(`\\b(my|our) (own |small |new |family )?${ORG}\\b|\\b(we are|i am|im|i represent|we represent|i work for|i run|we run|i have|we have|i own|we own) (a |an |the )?(small |local |new |family )?${ORG}\\b`);
const ORG_ASKS = /\b(what can|what does|what could|how can|how does|how could|how would)\b.{0,40}\b(for|with|to) (us|our|my|a business|businesses|companies|a company)\b/;
// "A partner gym" names a kind of gym; it is not a request to partner.
const PARTNER = /\b(partnership|partnerships|partnering|partner with|partner up|become (a |an )?partner(?! gym)|be (a |an )?partner(?! gym)|as (a |an )?partner(?! gym)|collaborate|collaboration|team up|cooperate|cooperation|work with fitflex|work together)\b/;
const HOSPITALITY = /\b(hotel|hotels|lodge|lodges|resort|resorts|guest ?house|guest ?houses|hostel|hostels|serviced apartments?|hospitality)\b/;
const GUESTS = /\b(our|my) (hotel )?guests\b/;
const INSURER = /\b(insurance (company|firm|provider|business)|insurer|insurers|underwriter)\b/;
// AI-3B.2 (§6): a business that SUPPLIES gyms or the trade (equipment, machines, flooring) is not a gym and not a shop vendor.
// Whether it is a vendor or a partnership is a business decision; until it is taken, it is a partnership enquiry.
const SUPPLIER = /\b(supply|supplies|supplying|supplier|suppliers|distribute|distributes|distributor|distributors|manufacture|manufactures|manufacturer|manufacturers|wholesale|wholesaler|wholesalers|import|importer|importers)\b.{0,40}\b(equipment|machines|machinery|treadmills?|weights|flooring|gear|kit)\b|\b(equipment|machine) (supplier|suppliers|distributor|distributors|manufacturer|manufacturers|company|business)\b/;
const EVENTS = /\b(organi[sz]e|organi[sz]es|organi[sz]ing|organi[sz]er|organi[sz]ers|host|hosts|hosting|put on|stage)\b.{0,30}\b(event|events|marathon|marathons|race|races|run|runs|tournament|tournaments|competition|competitions)\b/;
const SIGN_UP = /\bsign (me|us|him|her|them|(my|our|the|a|an) [a-z]+( [a-z]+)?) up\b|\bget (started|on board|onboard|onboarded)\b|\bonboard(ing)?\b/;
const SUPPLY = /\b(supply|supplies|supplier|suppliers|distribute|distributor|distributors|manufacture|manufacturer|manufacturers|wholesale|wholesaler|import|importer)\b/;
const STAFF = /\b(staff|employee|employees|workers|workforce|colleagues|team members|our people|our team|my team)\b/;
const GIVES = /\b(give|gives|offer|offers|provide|provides|get|buy|pay for|cover|sponsor|access|benefit|benefits|wellness)\b/;
const CORPORATE = /\b(corporate wellness|employee (benefit|benefits|wellness)|staff (benefit|benefits|wellness)|wellness (programme|program|benefit|benefits))\b/;
// An employee speaking of their employer's arrangement is a member's question, not a business registering.
const EMPLOYEE = /\b(my|our) (employer|company|organisation|organization|work|workplace|boss|office|job)\b.{0,30}\b(uses|use|has|have|is on|are on|works with|signed up|registered|joined|pays for)\b.{0,14}\bfitflex\b|\b(my|our) (employer|company|organisation|organization|work|workplace|boss|office|job)\b.{0,30}\b(gave|gives|give|offered|offers|invited|added|enrolled|sent|signed) (me|us)\b|\b(through|via|from|by|under) (my|our) (employer|company|organisation|organization|work|workplace|boss|office|job)\b/;
const OWNS_GYM = /\b(run|runs|own|owns|manage|manages|operate|operates|opened|opening) (a |an |my |our |the )?(small |new |local |own )?(gym|fitness (studio|centre|center|club)|studio|health club)\b|\b(i|we) have (a |an |my own |our own )(small |new |local )?(gym|fitness (studio|centre|center|club)|studio|health club)\b|\b(register|list|add|put|sign up|onboard|get) (my|our) (own |new |small )?(gym|fitness (studio|centre|center|club)|studio|health club)\b|\b(for|with) (my|our) (own )?(gym|fitness (studio|centre|center|club)|studio|health club)$|\b(as|become|am|are) (a |an )?gym (owner|operator|manager)\b|\bgym (owner|operator)\b/;
// "Register my business as a gym": the business IS a gym. ("As a gym member" is a member.)
const AS_A_GYM = /\bas (a |an )?(gym|fitness (studio|centre|center|club)|health club)\b(?! (member|goer|user|customer|owner|operator|manager))/;
const VERIFYING = /\b(get|getting|got|be|being|become|becoming) (verified|approved|vetted)\b|\b(verified|approved) (as|trainer|coach|vendor|seller)\b|\bverification (process|screen|step|steps)\b/;
const SIGNED_IN_JOURNEY = Object.freeze({ trainer: 'trainer', gym_operator: 'gym_owner', vendor: 'vendor' });
const IS_TRAINER = /\b(as|become|am|are|im|being) (a |an )?(personal |fitness |certified |freelance )?(trainer|coach|instructor)\b|\bpersonal training (business|company|studio|service|services)\b|\b(i|we) (train|coach) (clients|people|members)\b/;
const IS_VENDOR = /\b(my|our) (own |small |new |online )?(shop|store)\b|\b(sell|sells|selling)\b|\b(as|become|am|are) (a |an )?(fitness )?(vendor|seller|retailer)\b/;
const IS_MEMBER = /\b(as|become|be) (a |an )?(gym |fitflex |new |regular )?(member|user|customer)\b|\bnew member\b|\bjust (want|need|wanna|wish|like) to (use|go to|visit|train|work ?out|exercise|attend)\b|\b(i|we) (only |just )?(want|need|wish|would like) to (train|work ?out|exercise|go to (a |the )?gyms?|use (a |the )?gyms?)\b|\bfor myself\b/;
const NOT_ROLE = /\b(not|am not|im not|i m not|are not|arent|aint) (a |an |the )?(gym owner|gym operator|owner|personal trainer|trainer|coach|vendor|seller|member|business|company)\b/g;
const NOT_SELF = /\bnot (myself|me|for me|for myself|as a member|a member)\b/;
const PROMISE = /\b(will|would|do|does|can|could) (you|fitflex) (accept|approve|take|guarantee|promise)\b|\b(guarantee|guaranteed|chances of (approval|being accepted|acceptance)|sure to be (accepted|approved))\b/;
const PRICE = /\b(free|cost|costs|fee|fees|price|prices|pricing|how much|charge|charges|rate|rates|discount|discounts|commission|percentage|revenue share)\b/;
const CONTACT = /\b(who|whom) (do|can|should|would|could) (i|we) (email|call|contact|speak|talk|write|reach|message)\b|\b(email|e mail|phone number|telephone|whatsapp number|contact (person|details|number|email))\b|\b(who (is|are)|which (person|team|department)) (in charge|responsible|handles|the contact)\b/;

/**
 * @param {{ query: string, frame: object, understood?: string|null }} o  `frame` from understand(); `understood` is the
 *   message as the lexicon read it, when it was read from another language (never translated for display).
 * @returns {null | { kind, journey?: string }}
 */
export function readRegistration({ query, frame, understood = null, role = null }) {
  if (!frame || frame.problem) return null;
  const t = [norm(query), understood ? norm(understood) : '', norm(frame.text)].filter(Boolean).join(' | ');
  const self = SELF.test(t);
  if (EMPLOYEE.test(t)) return null;
  // AI-3B.2 (§3) · "How do I get verified as a trainer?" asks how that journey is completed: the same route as joining it.
  const verifying = VERIFYING.test(t);
  const wantsOn = (frame.open ?? []).length > 0 || PARTNER.test(t) || SIGN_UP.test(t) || verifying;
  const orgBenefit = (ORG_SELF.test(t) || /\b(we|our)\b/.test(t)) && STAFF.test(t) && GIVES.test(t) && self;
  const hospitality = frame.speaker === 'hotel' || (HOSPITALITY.test(t) && self) || GUESTS.test(t);
  const insurer = frame.speaker === 'insurance' || (INSURER.test(t) && self);
  const events = EVENTS.test(t) && self;
  const supplier = SUPPLIER.test(t) && self;
  const orgAsks = ORG_SELF.test(t) && ORG_ASKS.test(t);
  // AI-3B.2: a corporate wellness term names the corporate product whoever asks ("Is FitFlex available as a staff wellness benefit?").
  if (!(wantsOn || orgBenefit || hospitality || insurer || events || supplier || orgAsks || CORPORATE.test(t))) return null;
  // A price, a fee, a discount, a promise of acceptance, or any intention Flexi has no approved knowledge for by design.
  if (PROMISE.test(t) || PRICE.test(t) || (frame.restricted ?? []).length) return { kind: 'no_commitment' };
  if (CONTACT.test(t)) return { kind: 'no_route' };
  if (hospitality) return { kind: 'unconfirmed', journey: 'hospitality' };
  if (insurer) return { kind: 'unconfirmed', journey: 'insurance' };
  if (events) return { kind: 'unconfirmed', journey: 'events' };
  // Vendor (sells in the shop) or partnership (supplies gyms)? The business has not decided, and the sentence does not say:
  // the person is asked which describes the business, and both choices are among the six.
  if (supplier) return { kind: 'business_unclear' };

  const things = (frame.objects ?? []).filter(o => !SUBJECTS.has(o) && !(verifying && o === 'badge'));
  if (things.length) return null; // about something else (a pass, a challenge, an order): the general rules read it
  const denied = new Set([...t.matchAll(NOT_ROLE)].map(m => (/(owner|operator)/.test(m[3]) ? 'gym_owner' : /(trainer|coach)/.test(m[3]) ? 'trainer' : /(vendor|seller)/.test(m[3]) ? 'vendor' : /member/.test(m[3]) ? 'member' : 'business')));
  if (NOT_SELF.test(t)) denied.add('member');
  const without = t.replace(NOT_ROLE, ' ');
  const roles = new Set();
  const member = IS_MEMBER.test(without);
  if (member) roles.add('member');
  if (OWNS_GYM.test(without) || AS_A_GYM.test(without) || (!member && frame.journey === 'gym_owner')) roles.add('gym_owner');
  if (IS_TRAINER.test(without) || (!member && frame.journey === 'trainer')) roles.add('trainer');
  if (IS_VENDOR.test(without) || (!member && frame.journey === 'vendor')) roles.add('vendor');
  if (orgBenefit || CORPORATE.test(without) || (STAFF.test(without) && ORG_RE.test(without))) roles.add('corporate');
  for (const d of denied) roles.delete(d);
  // AI-3B.2: getting verified, asked by someone signed in as a trainer, a gym owner or a vendor, is about their own journey.
  if (verifying && !roles.size && SIGNED_IN_JOURNEY[role]) roles.add(SIGNED_IN_JOURNEY[role]);
  // Getting verified with nothing saying as what is not a request to join: the general rules read it.
  if (verifying && !roles.size && !(frame.open ?? []).length && !PARTNER.test(t) && !SIGN_UP.test(t)) return null;
  // "I am not a gym owner, I just want to train": what is denied leaves the member's journey when nothing else is claimed.
  if (!roles.size && denied.size && !denied.has('member') && !ORG_RE.test(without) && !PARTNER.test(without) && wantsOn) roles.add('member');
  if (roles.size === 1) return { kind: 'journey', journey: [...roles][0] };
  if (roles.size > 1) return null; // two journeys named: the general rules weigh the sentence
  if (SUPPLY.test(t) || ORG_RE.test(t) || PARTNER.test(t)) return { kind: 'business_unclear' };
  // Nothing says as what. Only when the message is about joining and names nothing else to ask about.
  if (wantsOn && frame.actions.every(a => frame.open.includes(a) || a === 'signup') && !(frame.objects ?? []).some(o => !['fitflex', 'app'].includes(o)) && !frame.speaker) return { kind: 'joining_unclear' };
  return null;
}

/**
 * Which approved article is the route for each journey, found by what each article ITSELF asks (never by a key).
 * @param {object[]} showable  articles this caller may be shown, each with words.question
 * @param {function} read      text → frame (understand bound to the lexicon in use)
 * @returns {{ member?, gym_owner?, trainer?, vendor?, corporate? }}
 */
export function journeyArticles(showable, read) {
  const out = {};
  for (const a of [...showable].sort((x, y) => (x.articleKey < y.articleKey ? -1 : 1))) {
    const f = read(a.words.question); const opens = (f.open ?? []).length > 0;
    if (opens && f.head === 'account' && !f.journey) out.member ??= a;
    else if (opens && ['gym_owner', 'trainer', 'vendor'].includes(f.journey)) out[f.journey] ??= a;
    else if (f.journey === 'corporate' && f.actions.includes('explain') && !opens) out.corporate ??= a;
  }
  return out;
}
