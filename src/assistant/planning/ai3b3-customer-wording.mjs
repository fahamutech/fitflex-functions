// Flexi AI-3B.3 (brief §5) · the ten payment replies, with their Kiswahili drafts. Kept apart from the AI-2D4 inventory
// (210 entries) and the AI-3B / AI-3B.2 additions, so no baseline is silently changed.
//
// PROPOSED, NOT APPROVED. Finance, Operations and a native Kiswahili reviewer decide every sentence.
// THE KISWAHILI HERE IS AI-GENERATED (owner authorisation: AI-3B.3 brief §5; project rule 11 otherwise forbids generated
// translations). It was written by the AI assistant in the engineering session: no translation service, model API or
// account was used. It is shown to staff and restricted UAT testers only, labelled, and goes through the same
// person-writes, different-native-reviewer-approves steps as every other entry. No customer route serves it.
import { createHash } from 'node:crypto';
import { KNOWLEDGE_COPY_AI3B3, PAYMENT_INTENTION_COPY } from '../knowledge/knowledge-copy.mjs';

const hash = text => createHash('sha256').update(String(text)).digest('hex').slice(0, 12);

// `payStatus` is the owner's example sentence of AI-3B.3 §5, given "for review", with the support page named.
// `payRefundRequest` is the owner's proposal of AI-3B.4 §2, with the support page named; `payReversal` follows it.
const SW = Object.freeze({
  payStatus: 'Kwa sasa siwezi kuthibitisha hali ya malipo yako kupitia mazungumzo haya. Kama pesa imekatwa lakini hujapata uthibitisho, tafadhali usilipe tena. Wasiliana na huduma kwa wateja wa FitFlex kupitia ukurasa wa msaada.',
  payDeducted: 'Siwezi kuona kupitia mazungumzo haya kama pesa imekatwa. Angalia ujumbe au taarifa kutoka kwa mtandao wako wa simu au benki. Kama inaonyesha makato, tafadhali usilipe tena, na uwasiliane na huduma kwa wateja wa FitFlex kupitia ukurasa wa msaada.',
  payFailed: 'Siwezi kuona kupitia mazungumzo haya kwa nini malipo hayakufanikiwa. Kabla ya kujaribu tena, hakikisha hakuna pesa iliyokatwa. Kama imekatwa, tafadhali usilipe tena, na uwasiliane na huduma kwa wateja wa FitFlex kupitia ukurasa wa msaada.',
  payPending: 'Siwezi kuona hali ya malipo kupitia mazungumzo haya. Wakati malipo bado yanasubiri, tafadhali usilipe tena kwa kitu hicho hicho. Yakiendelea kusubiri, wasiliana na huduma kwa wateja wa FitFlex kupitia ukurasa wa msaada.',
  payNotActivated: 'Siwezi kuona pasi yako wala malipo yako kupitia mazungumzo haya. Kama pesa imekatwa lakini pasi yako haijaanza kufanya kazi, tafadhali usilipe tena. Wasiliana na huduma kwa wateja wa FitFlex kupitia ukurasa wa msaada.',
  payDuplicate: 'Siwezi kuona kupitia mazungumzo haya kiasi kilichokatwa. Kama ujumbe wako unaonyesha makato zaidi ya mara moja, tafadhali usilipe tena. Tunza ujumbe kutoka kwa mtandao wako wa simu au benki, na uwasiliane na huduma kwa wateja wa FitFlex kupitia ukurasa wa msaada.',
  payRefundRequest: 'Siwezi kuanzisha au kuidhinisha ombi la kurejeshewa pesa kupitia mazungumzo haya. Kuomba kurejeshewa pesa au kufuatilia ombi lako la awali, tafadhali wasiliana na huduma kwa wateja wa FitFlex kupitia ukurasa wa msaada.',
  payRefundStatus: 'Siwezi kuona marejesho ya pesa kupitia mazungumzo haya, kwa hiyo siwezi kusema yako yamefikia wapi au yatafika lini. Tafadhali wasiliana na huduma kwa wateja wa FitFlex kupitia ukurasa wa msaada.',
  payReversal: 'Siwezi kuanzisha au kuidhinisha ombi la kutengua malipo, wala kuhamisha malipo, kupitia mazungumzo haya. Kuomba malipo yatenguliwe au kufuatilia ombi lako la awali, tafadhali wasiliana na huduma kwa wateja wa FitFlex kupitia ukurasa wa msaada. Mtandao wako wa simu au benki pia wanaweza kukueleza wanachoweza kufanya.',
  payUnauthorised: 'Siwezi kuona wala kuzuia malipo kupitia mazungumzo haya. Kama kuna malipo ambayo hukuyafanya, wasiliana mara moja na mtandao wako wa simu au benki, kisha uwajulishe huduma kwa wateja wa FitFlex kupitia ukurasa wa msaada. Usimpe mtu yeyote PIN yako au namba ya uthibitisho.',
});

/** Asked once in a conversation, after the person has rated a reply (§4). Only this answer counts as "resolved". */
export const CUSTOMER_UI_AI3B3 = Object.freeze({ didThisSolveIt: 'Did this solve your question?', solvedYes: 'Yes', solvedNo: 'Not yet' });
const SW_UI = Object.freeze({ didThisSolveIt: 'Je, umepata jibu ulilohitaji?', solvedYes: 'Ndiyo', solvedNo: 'Bado' });
/** For the preview only: each line in English and as its UNREVIEWED Kiswahili draft. */
export const customerUiCopyAi3b3 = () => Object.fromEntries(Object.entries(CUSTOMER_UI_AI3B3).map(([k, en]) => [k, { en, sw: SW_UI[k] ?? null }]));

const INTENTION_OF = Object.freeze(Object.fromEntries(Object.entries(PAYMENT_INTENTION_COPY).map(([intention, key]) => [key, intention])));

/** The ten replies and the three interface lines in the shape of a workbook entry, each with its AI-generated draft. */
export function ai3b3WordingEntries() {
  const ui = Object.entries(CUSTOMER_UI_AI3B3).map(([k, english]) => {
    const sourceHash = hash(english);
    return { key: `preview.ui3.${k}`, priority: 'P1', group: 'Conversation controls (AI-3B.3)', english, sourceHash, sourceVersion: 'code', existing: null, placeholders: [], terminology: null,
      context: 'A question under a reply, asked after the person has rated it, and its two buttons.', origin: 'ai3b3_addition', ai: { text: SW_UI[k], kind: 'proposal', sourceHash, priority: 'P1', sourceVersion: 'code' } };
  });
  const replies = Object.entries(KNOWLEDGE_COPY_AI3B3).map(([k, v]) => {
    const sourceHash = hash(v.en);
    return { key: `knowledge.reply.ai3b3.${k}`, priority: 'P1', group: 'Payment replies (AI-3B.3)', english: v.en, sourceHash, sourceVersion: 'code', existing: null, placeholders: [], terminology: null,
      context: `Said by Flexi when a person's question is read as "${INTENTION_OF[k].replaceAll('_', ' ')}". It must not state a status, promise a refund or a time, or ask for a code. Finance and Operations review it as well as a native reviewer.`,
      origin: 'ai3b3_addition', ai: SW[k] ? { text: SW[k], kind: 'proposal', sourceHash, priority: 'P1', sourceVersion: 'code' } : null };
  });
  return [...replies, ...ui];
}
