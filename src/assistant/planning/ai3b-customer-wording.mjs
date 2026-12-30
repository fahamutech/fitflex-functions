// Flexi AI-3B · the customer wording ADDED in AI-3B, with its Kiswahili drafts, kept apart from the AI-2D4 inventory
// of 210 entries so that baseline is not silently changed.
//
//   knowledge.reply.ai3b.*   sentences and choice names the rules say for registration journeys and partnership
//                            enquiries (the English lives in knowledge-copy.mjs, KNOWLEDGE_COPY_AI3B)
//   preview.ui.*             the customer-facing controls of the staff-only Customer Preview (Start again, Send, …)
//   preview.starter.*        starter questions for an organisation enquiry, which has no article of its own
//
// THE KISWAHILI HERE IS AI-GENERATED (owner authorisation: Phase AI-3B brief, section 7; project rule 11 otherwise
// forbids generated translations). Every text is UNREVIEWED, UNAPPROVED and unpublished. It was written by the AI
// assistant in the engineering session: no translation service, model API or account was used. It is shown to staff
// only, in the labelled preview, and each entry goes through the same person-writes, different-native-reviewer-approves
// steps as every other entry. Nothing here is read to answer a customer.
import { createHash } from 'node:crypto';
import { KNOWLEDGE_COPY_AI3B } from '../knowledge/knowledge-copy.mjs';

const hash = text => createHash('sha256').update(String(text)).digest('hex').slice(0, 12);

/** The customer-facing controls of the preview. English is engineering wording for the owner to accept. */
export const CUSTOMER_UI = Object.freeze({
  assistantDescription: 'FitFlex assistant',
  intro: 'Hi, I\'m Flexi, the FitFlex assistant. I can explain how FitFlex works. I can\'t see your account or your payments.',
  emptyState: 'Ask a question to begin, or pick one below.',
  tryAsking: 'Try asking',
  typeYourQuestion: 'Type your question',
  send: 'Send',
  startAgain: 'Start again',
  youCouldAlsoAsk: 'You could also ask',
  chooseOne: 'Choose one',
  readMore: 'Read more',
  showLess: 'Show less',
  wasThisHelpful: 'Was this helpful?',
  helpful: 'Helpful',
  notHelpful: 'Not helpful',
  thanksForFeedback: 'Thank you for your feedback.',
  contactSupport: 'Contact support',
  contactSupportHint: 'Opens the FitFlex support page.',
  loading: 'Flexi is looking for an answer…',
  errorState: 'Something went wrong. Please try again.',
  conversation: 'Conversation',
  you: 'You',
  language: 'Language',
});

/** Starter questions for an organisation or business enquiry (asked signed out). They are questions, not articles. */
export const ORGANISATION_STARTERS = Object.freeze({
  registerBusiness: 'I want to register my business',
  staffGymAccess: 'Our company wants to give our staff gym access',
  partner: 'How can we partner with FitFlex?',
});

// AI-generated Kiswahili drafts. Unreviewed. Terms follow the decided glossary: "gym" stays "gym", a personal trainer
// is "trainer" (owner decision, 30 December 2026; the account type keeps its app name, "Trainer Binafsi"), customer support is "huduma kwa wateja", the support page is "ukurasa wa msaada".
const SW = Object.freeze({
  'knowledge.reply.ai3b.clarifyJoining': 'Nitafurahi kukusaidia kuanza. Ni ipi inakuhusu kati ya hizi?',
  'knowledge.reply.ai3b.clarifyBusiness': 'Ni ipi kati ya hizi inaelezea vizuri biashara yako?',
  'knowledge.reply.ai3b.journey_joining_member': 'Mwanachama wa gym',
  'knowledge.reply.ai3b.journey_joining_gym_owner': 'Mmiliki wa gym',
  'knowledge.reply.ai3b.journey_joining_trainer': 'Trainer Binafsi',
  'knowledge.reply.ai3b.journey_joining_vendor': 'Muuzaji wa bidhaa za mazoezi',
  'knowledge.reply.ai3b.journey_joining_organisation': 'Maulizo ya shirika au biashara',
  'knowledge.reply.ai3b.journey_business_gym': 'Gym au kituo cha mazoezi',
  'knowledge.reply.ai3b.journey_business_vendor': 'Muuzaji wa bidhaa au vifaa vya mazoezi',
  'knowledge.reply.ai3b.journey_business_trainer_business': 'Biashara ya trainer',
  'knowledge.reply.ai3b.journey_business_corporate': 'Kampuni au shirika',
  'knowledge.reply.ai3b.journey_business_hospitality': 'Ushirikiano na hoteli au hospitality',
  'knowledge.reply.ai3b.journey_business_other_partnership': 'Maulizo mengine ya ushirikiano',
  'knowledge.reply.ai3b.partnershipNoInfo': 'Bado sina taarifa zilizoidhinishwa kuhusu aina hii ya ushirikiano. Tafadhali wasiliana na FitFlex kupitia ukurasa wa msaada na utueleze unachofikiria.',
  'knowledge.reply.ai3b.partnershipTerms': 'Siwezi kutoa bei, ada au masharti hapa, wala kusema kama ombi litakubaliwa. Tafadhali wasiliana na FitFlex kupitia ukurasa wa msaada.',
  'knowledge.reply.ai3b.partnershipContact': 'Njia ya kuwasiliana na FitFlex kuhusu ushirikiano ni ukurasa wa msaada. Sina mawasiliano mengine ya kukupa.',
  'preview.ui.assistantDescription': 'Msaidizi wa FitFlex',
  'preview.ui.intro': 'Habari, mimi ni Flexi, msaidizi wa FitFlex. Naweza kukueleza jinsi FitFlex inavyofanya kazi. Siwezi kuona akaunti yako wala malipo yako.',
  'preview.ui.emptyState': 'Uliza swali ili kuanza, au chagua mojawapo hapa chini.',
  'preview.ui.tryAsking': 'Jaribu kuuliza',
  'preview.ui.typeYourQuestion': 'Andika swali lako',
  'preview.ui.send': 'Tuma',
  'preview.ui.startAgain': 'Anza upya',
  'preview.ui.youCouldAlsoAsk': 'Unaweza pia kuuliza',
  'preview.ui.chooseOne': 'Chagua mojawapo',
  'preview.ui.readMore': 'Soma zaidi',
  'preview.ui.showLess': 'Ficha maelezo',
  'preview.ui.wasThisHelpful': 'Je, jibu hili limekusaidia?',
  'preview.ui.helpful': 'Limenisaidia',
  'preview.ui.notHelpful': 'Halijanisaidia',
  'preview.ui.thanksForFeedback': 'Asante kwa maoni yako.',
  'preview.ui.contactSupport': 'Wasiliana na msaada',
  'preview.ui.contactSupportHint': 'Inafungua ukurasa wa msaada wa FitFlex.',
  'preview.ui.loading': 'Flexi anatafuta jibu…',
  'preview.ui.errorState': 'Hitilafu imetokea. Tafadhali jaribu tena.',
  'preview.ui.conversation': 'Mazungumzo',
  'preview.ui.you': 'Wewe',
  'preview.ui.language': 'Lugha',
  'preview.starter.registerBusiness': 'Nataka kusajili biashara yangu',
  'preview.starter.staffGymAccess': 'Kampuni yetu inataka wafanyakazi wetu waweze kwenda gym',
  'preview.starter.partner': 'Tunawezaje kushirikiana na FitFlex?',
});

const CONTEXT = Object.freeze({
  'knowledge.reply.ai3b': 'Said by Flexi when a person asks to register or about a partnership. A choice name is a button.',
  'preview.ui': 'A control or line of the assistant\'s own interface. Buttons must stay short.',
  'preview.starter': 'A starter question a person may tap. It is sent as their own message.',
});

/** Which separately-approved category an entry belongs to (AI-3B §7). Approving one approves no other. */
export const WORDING_CATEGORIES = Object.freeze({
  response_wording: 'Response wording (what Flexi says around an article)',
  article_translation: 'Article translations (title, question, answer)',
  customer_interface: 'Customer interface (buttons, labels, starter questions)',
});
export const categoryOfKey = key => (key.startsWith('article.') ? 'article_translation' : key.startsWith('preview.') || key.startsWith('assistant.labels.') ? 'customer_interface' : 'response_wording');

/**
 * The AI-3B additions in the shape of a workbook entry, each with its AI-generated draft.
 * @returns {{ key, priority, group, english, sourceHash, sourceVersion, existing, placeholders, terminology, context, origin, ai }[]}
 */
export function ai3bWordingEntries() {
  const rows = [
    ...Object.entries(KNOWLEDGE_COPY_AI3B).map(([k, v]) => [`knowledge.reply.ai3b.${k}`, v.en, 'Customer knowledge reply (AI-3B)', 'knowledge.reply.ai3b']),
    ...Object.entries(CUSTOMER_UI).map(([k, en]) => [`preview.ui.${k}`, en, 'Customer interface (AI-3B preview)', 'preview.ui']),
    ...Object.entries(ORGANISATION_STARTERS).map(([k, en]) => [`preview.starter.${k}`, en, 'Starter questions (AI-3B preview)', 'preview.starter']),
  ];
  return rows.map(([key, english, group, ctx]) => {
    const sourceHash = hash(english);
    return { key, priority: 'P1', group, english, sourceHash, sourceVersion: 'code', existing: null, placeholders: [], terminology: null, context: CONTEXT[ctx], origin: 'ai3b_addition',
      ai: SW[key] ? { text: SW[key], kind: 'proposal', sourceHash, priority: 'P1', sourceVersion: 'code' } : null };
  });
}

/** For the preview only: each control in English and as its UNREVIEWED Kiswahili draft. */
export function customerUiCopy() {
  const pair = (prefix, table) => Object.fromEntries(Object.entries(table).map(([k, en]) => [k, { en, sw: SW[`${prefix}.${k}`] ?? null }]));
  return { ui: pair('preview.ui', CUSTOMER_UI), organisationStarters: pair('preview.starter', ORGANISATION_STARTERS),
    kiswahiliStatus: 'ai_generated_draft', kiswahiliNote: 'AI-generated. Not reviewed by a native speaker. Not approved. Shown to staff only.' };
}
