// Flexi AI-3B.2 · the customer wording ADDED in AI-3B.2, with its Kiswahili drafts. Kept apart from the AI-2D4 inventory
// (210 entries) and from the AI-3B additions, so neither baseline is silently changed.
//
//   knowledge.reply.ai3b2.*  what the rules say to a partnership enquiry and to "register me" (English in
//                            knowledge-copy.mjs, KNOWLEDGE_COPY_AI3B2)
//   preview.ui2.*            the greeting by persona, the language-change line, the English-only line, empty states
//   preview.starter2.*       starter questions that are not an article's own question
//
// THE KISWAHILI HERE IS AI-GENERATED (owner authorisation: AI-3B brief §7 and AI-3B.2 brief §5; project rule 11
// otherwise forbids generated translations). Every text is UNREVIEWED, UNAPPROVED and unpublished. It was written by
// the AI assistant in the engineering session: no translation service, model API or account was used. It is shown to
// staff only, in the labelled preview, and each entry goes through the same person-writes, different-native-reviewer-
// approves steps as every other entry. Nothing here is read to answer a customer, and no customer route serves it.
import { createHash } from 'node:crypto';
import { KNOWLEDGE_COPY_AI3B2 } from '../knowledge/knowledge-copy.mjs';

const hash = text => createHash('sha256').update(String(text)).digest('hex').slice(0, 12);

const CANNOT = 'I explain how things work. I can\'t see your account or your payments, and I can\'t book, pay or change anything for you.';

/**
 * The greeting says what Flexi is useful for to THIS person, and what it cannot do. English is engineering wording for
 * the owner to accept. Nothing in it names a price, a partner, a programme or a promise.
 */
export const CUSTOMER_UI_AI3B2 = Object.freeze({
  greeting_guest: `Hi, I'm Flexi, the FitFlex assistant. Ask me what FitFlex is, how a pass works, how to find a gym or how to get started. ${CANNOT}`,
  greeting_member: `Hi, I'm Flexi, the FitFlex assistant. I can help you find gyms you can use, understand your pass, check in, find a trainer, or reach support. ${CANNOT}`,
  greeting_gym_owner: `Hi, I'm Flexi, the FitFlex assistant. I can explain how a gym joins FitFlex, how to keep your gym's details up to date and how to see who checked in. ${CANNOT}`,
  greeting_trainer: `Hi, I'm Flexi, the FitFlex assistant. I can explain how to become a trainer on FitFlex and how members find and book trainers. ${CANNOT}`,
  greeting_vendor: `Hi, I'm Flexi, the FitFlex assistant. I can explain how to sell on FitFlex, how to add products and how to manage orders. ${CANNOT}`,
  greeting_organisation: `Hi, I'm Flexi, the FitFlex assistant. I can explain FitFlex for companies and point a business or partnership enquiry to the right place. I can't quote prices or agree terms.`,
  languageChangedTo_en: 'Language changed to English. New replies will be in English.',
  languageChangedTo_sw: 'Language changed to Kiswahili. New replies will be in Kiswahili.',
  earlierMessagesKept: 'Earlier messages stay as they were written.',
  englishOnlyAnswer: 'This answer is not available in Kiswahili yet, so it is shown in English.',
  englishOnlySuggestion: 'In English',
  noSuggestions: 'Ask another question whenever you are ready.',
  feedbackNotSaved: 'Your feedback could not be saved. Please try again.',
  whoAreYou: 'Which of these describes you?',
});

/** Starter questions that are not an article's own question. Each is sent as the person's own message and decided by the rules. */
export const STARTER_QUESTIONS_AI3B2 = Object.freeze({
  trainerVerified: 'How do I get verified as a trainer?',
  ownerAttendance: 'How do I see attendance at my gym?',
  partnerEnquiry: 'How can we partner with FitFlex?',
});

/**
 * Starters by persona (brief §4). `a` is an article: its own question is the starter, shown only if that draft exists.
 * `q` is one of the questions above. Settlement guidance for gym owners is not listed: no approved knowledge exists for it.
 */
export const PERSONA_STARTERS = Object.freeze({
  guest: [{ a: 'what-is-fitflex' }, { a: 'what-is-a-pass' }, { a: 'find-gym' }, { a: 'create-account' }, { a: 'contact-support' }],
  member: [{ a: 'gyms-for-my-tier' }, { a: 'what-is-a-pass' }, { a: 'checkin-how' }, { a: 'find-trainer' }, { a: 'payment-failed' }, { a: 'contact-support' }],
  gym_owner: [{ a: 'owner-join' }, { a: 'owner-photos' }, { q: 'ownerAttendance' }, { a: 'partner-vs-listed-gym' }, { a: 'contact-support' }],
  trainer: [{ a: 'become-trainer' }, { q: 'trainerVerified' }, { a: 'find-trainer' }, { a: 'contact-support' }],
  vendor: [{ a: 'become-vendor' }, { a: 'vendor-add-product' }, { a: 'vendor-orders' }, { a: 'contact-support' }],
  organisation: [{ a: 'corporate-what' }, { q: 'staffGymAccess', from: 'ai3b' }, { q: 'registerBusiness', from: 'ai3b' }, { q: 'partnerEnquiry' }],
});

// AI-generated Kiswahili drafts. Unreviewed. Terms follow the decided glossary: "gym" stays "gym", a pass is "pasi",
// a personal trainer is "Trainer Binafsi", customer support is "huduma kwa wateja", the support page is "ukurasa wa msaada".
const SW_CANNOT = 'Ninaeleza jinsi mambo yanavyofanya kazi. Siwezi kuona akaunti yako wala malipo yako, na siwezi kuweka nafasi, kulipa au kubadilisha chochote kwa niaba yako.';
const SW = Object.freeze({
  'knowledge.reply.ai3b2.partnershipWelcome': 'Asante kwa nia yako ya kufanya kazi na FitFlex. Siwezi kuthibitisha ushirikiano wa aina hii wala kutoa masharti hapa. Ili kuendelea, tafadhali wasiliana na FitFlex kupitia ukurasa wa msaada na utueleze kuhusu shirika lako na unachofikiria.',
  'knowledge.reply.ai3b2.partnershipWelcomeContact': 'Asante kwa nia yako ya kufanya kazi na FitFlex. Njia ya kuwasiliana na FitFlex kuhusu ushirikiano ni ukurasa wa msaada. Sina mawasiliano mengine ya kukupa.',
  'knowledge.reply.ai3b2.registerNotPerformed': 'Siwezi kukusajili kutoka hapa, na hakuna usajili uliofanyika. Unajisajili mwenyewe kwenye programu ya FitFlex. Ni ipi kati ya hizi inakuelezea?',
  'preview.ui2.greeting_guest': `Habari, mimi ni Flexi, msaidizi wa FitFlex. Niulize FitFlex ni nini, pasi inavyofanya kazi, jinsi ya kupata gym au jinsi ya kuanza. ${SW_CANNOT}`,
  'preview.ui2.greeting_member': `Habari, mimi ni Flexi, msaidizi wa FitFlex. Naweza kukusaidia kupata gym unazoweza kutumia, kuelewa pasi yako, kuingia gym, kupata Trainer Binafsi, au kuwasiliana na huduma kwa wateja. ${SW_CANNOT}`,
  'preview.ui2.greeting_gym_owner': `Habari, mimi ni Flexi, msaidizi wa FitFlex. Naweza kueleza jinsi gym inavyojiunga na FitFlex, jinsi ya kusasisha taarifa za gym yako na jinsi ya kuona walioingia. ${SW_CANNOT}`,
  'preview.ui2.greeting_trainer': `Habari, mimi ni Flexi, msaidizi wa FitFlex. Naweza kueleza jinsi ya kuwa Trainer Binafsi kwenye FitFlex na jinsi wanachama wanavyopata na kuweka nafasi kwa Trainer Binafsi. ${SW_CANNOT}`,
  'preview.ui2.greeting_vendor': `Habari, mimi ni Flexi, msaidizi wa FitFlex. Naweza kueleza jinsi ya kuuza kwenye FitFlex, jinsi ya kuongeza bidhaa na jinsi ya kusimamia oda. ${SW_CANNOT}`,
  'preview.ui2.greeting_organisation': 'Habari, mimi ni Flexi, msaidizi wa FitFlex. Naweza kueleza FitFlex kwa makampuni na kuelekeza maulizo ya biashara au ushirikiano mahali sahihi. Siwezi kutoa bei wala kukubali masharti.',
  'preview.ui2.languageChangedTo_en': 'Lugha imebadilishwa kuwa Kiingereza. Majibu mapya yatakuwa kwa Kiingereza.',
  'preview.ui2.languageChangedTo_sw': 'Lugha imebadilishwa kuwa Kiswahili. Majibu mapya yatakuwa kwa Kiswahili.',
  'preview.ui2.earlierMessagesKept': 'Ujumbe wa awali unabaki kama ulivyoandikwa.',
  'preview.ui2.englishOnlyAnswer': 'Jibu hili bado halipatikani kwa Kiswahili, kwa hiyo linaonyeshwa kwa Kiingereza.',
  'preview.ui2.englishOnlySuggestion': 'Kwa Kiingereza',
  'preview.ui2.noSuggestions': 'Uliza swali lingine ukiwa tayari.',
  'preview.ui2.feedbackNotSaved': 'Maoni yako hayakuhifadhiwa. Tafadhali jaribu tena.',
  'preview.ui2.whoAreYou': 'Ni ipi kati ya hizi inakuelezea?',
  'preview.starter2.trainerVerified': 'Ninathibitishwaje kama Trainer Binafsi?',
  'preview.starter2.ownerAttendance': 'Ninaonaje mahudhurio ya gym yangu?',
  'preview.starter2.partnerEnquiry': 'Tunawezaje kushirikiana na FitFlex?',
});

const CONTEXT = Object.freeze({
  'knowledge.reply.ai3b2': 'Said by Flexi to a partnership enquiry, or when a person asks Flexi to register them. It must not promise a programme, a price or an approval.',
  'preview.ui2': 'A line of the assistant\'s own interface: the first greeting, the note shown when the language is changed, or a short label.',
  'preview.starter2': 'A starter question a person may tap. It is sent as their own message.',
});

/** The AI-3B.2 additions in the shape of a workbook entry, each with its AI-generated draft. */
export function ai3b2WordingEntries() {
  const rows = [
    ...Object.entries(KNOWLEDGE_COPY_AI3B2).map(([k, v]) => [`knowledge.reply.ai3b2.${k}`, v.en, 'Customer knowledge reply (AI-3B.2)', 'knowledge.reply.ai3b2']),
    ...Object.entries(CUSTOMER_UI_AI3B2).map(([k, en]) => [`preview.ui2.${k}`, en, 'Customer interface (AI-3B.2 preview)', 'preview.ui2']),
    ...Object.entries(STARTER_QUESTIONS_AI3B2).map(([k, en]) => [`preview.starter2.${k}`, en, 'Starter questions (AI-3B.2 preview)', 'preview.starter2']),
  ];
  return rows.map(([key, english, group, ctx]) => {
    const sourceHash = hash(english);
    return { key, priority: 'P1', group, english, sourceHash, sourceVersion: 'code', existing: null, placeholders: [], terminology: null, context: CONTEXT[ctx], origin: 'ai3b2_addition',
      ai: SW[key] ? { text: SW[key], kind: 'proposal', sourceHash, priority: 'P1', sourceVersion: 'code' } : null };
  });
}

/** For the preview only: each added line in English and as its UNREVIEWED Kiswahili draft. */
export function customerUiCopyAi3b2() {
  const pair = (prefix, table) => Object.fromEntries(Object.entries(table).map(([k, en]) => [k, { en, sw: SW[`${prefix}.${k}`] ?? null }]));
  return { ui: pair('preview.ui2', CUSTOMER_UI_AI3B2), starterQuestions: pair('preview.starter2', STARTER_QUESTIONS_AI3B2), reply: pair('knowledge.reply.ai3b2', Object.fromEntries(Object.entries(KNOWLEDGE_COPY_AI3B2).map(([k, v]) => [k, v.en]))) };
}
