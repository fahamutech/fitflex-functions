// Flexi (AI-2B) · what a customer is told for each retrieval result. One sentence per situation, the same every
// time, with no reason code, product name or technical word in it.
//
// Wording already written for AI-1 (src/assistant/copy.mjs) is reused. NEW Kiswahili is not written here: project
// rule 11 forbids generating translations, so each new string carries a marked placeholder until a native speaker
// supplies it (inventory: docs/ai/flexi-kiswahili-inventory.md). A placeholder must never reach a customer;
// `pendingKiswahili()` lists them so a spec, and any later release gate, can refuse to go live with one.
import { COPY } from '../copy.mjs';

export const SW_PENDING = '[SW PENDING NATIVE REVIEW]';
const pending = en => ({ en, sw: `${SW_PENDING} ${en}` });

export const KNOWLEDGE_COPY = Object.freeze({
  // new in AI-2B (English approved by nobody yet either: engineering drafts for the owner to accept)
  clarifyOne: pending('I found one article that may be what you mean. Is this it?'),
  clarifyMany: pending('I found more than one article that may help. Which of these do you mean?'),
  sayMore: pending('Could you tell me a little more about what you need help with?'),
  englishOnly: pending('This answer is available in English only for now.'),
  // new in AI-2D2 (§4.3). The second sentence is the released app's own wording (momo.endedBody): no status is stated,
  // no time is promised, and nobody is told to pay again.
  paymentCare: pending('I can\'t check a payment from here. If money has already left your account, do not pay again: contact FitFlex support.'),
  // AI-2D3 (§4) introduced one conservative sentence set per KIND of payment concern; AI-2D4 (§8) shortened them.
  // Proposed wording for Finance and Operations review. Each opens with what Flexi cannot do (it cannot check a
  // transaction), then the next step. None states a status, promises a refund, gives a time or asks for a PIN,
  // a password or card details. The "It sounds like…" opening and the repeated "I have not opened a case" were
  // removed; only the refund sentence says that the chat starts no request, because there a person could assume it had.
  paymentPending: pending('I can\'t check payments from here. While a payment shows as pending, please don\'t pay again for the same thing. If it stays pending, contact FitFlex support through the support page.'),
  paymentFailed: pending('I can\'t check what happened to a payment from here. Before trying again, check whether money left your account. If it did, don\'t pay again: contact FitFlex support through the support page.'),
  paymentDuplicate: pending('I can\'t check what was charged from here. Please don\'t pay again, and contact FitFlex support through the support page about the charges.'),
  paymentNoConfirmation: pending('I can\'t check payments from here, so I can\'t confirm whether yours arrived. Please don\'t pay again for the same thing. Contact FitFlex support through the support page.'),
  paymentRefund: pending('I can\'t check payments or decide refunds from here, and this chat does not start a refund request. Please contact FitFlex support through the support page about a refund.'),
  paymentReceipt: pending('I can\'t see payments or send receipts from here. Please contact FitFlex support through the support page about your receipt.'),
  // new in AI-2E (§8). PROPOSED wording for Finance, Operations, Legal and Support review: none is approved. Each says
  // what Flexi cannot do and gives the one next step. None confirms a payment, promises a refund, gives a time, states
  // a price or a share, or asks for a PIN, a password, a code or card details.
  moneyUnauthorised: pending('I can\'t see or stop payments from here. If a payment was made that you did not make, contact your mobile money provider or bank straight away, and tell FitFlex support through the support page.'),
  moneyReversal: pending('I can\'t reverse or move a payment from here, and this chat does not start a reversal. Please contact FitFlex support through the support page; your mobile money provider or bank can also advise you.'),
  moneyAmount: pending('I can\'t see what was charged from here. Please don\'t pay again, and contact FitFlex support through the support page about the amount.'),
  moneyRefundStatus: pending('I can\'t see refunds from here, so I can\'t tell you where one stands or when it will arrive. Please contact FitFlex support through the support page.'),
  neverShareCode: pending('Please don\'t share a PIN, password or one-time code here or with anyone. FitFlex will never ask you for one in a chat. If you shared one by mistake, change it and contact FitFlex support through the support page.'),
  partnerMoney: pending('I can\'t see partner statements or payouts from here, and I can\'t say when or how much a partner is paid. Please contact FitFlex support through the support page.'),
  commissionTerms: pending('I can\'t give partnership or business terms here. Please contact FitFlex support through the support page.'),
  insuranceQuestion: pending('I can\'t answer questions about insurance or injuries here. Please contact FitFlex support through the support page.'),
  privacyLegal: pending('I can\'t answer privacy or legal questions here. Please contact FitFlex support through the support page.'),
  // Explaining is not doing: Flexi performs no action. With one approved article that explains how the person does it.
  cannotActHowTo: pending('I can\'t do that for you from here. This article explains how you can do it yourself:'),
  problemSupport: pending('I\'m sorry that did not work. I can\'t look into it from here. This may help:'),
  // reused from AI-1
  noAnswer: COPY.noInformation,
  signIn: COPY.signIn,
  notForRole: COPY.notForRole,
  // AI-2D2 (§4.3): a known service that is not on offer now also gets a next step. Both sentences already exist
  // (AI-1), in both languages, so no new Kiswahili is written by joining them.
  notAvailable: Object.freeze({ en: `${COPY.unavailable.en} ${COPY.support.en}`, sw: `${COPY.unavailable.sw} ${COPY.support.sw}` }),
  unavailableNow: COPY.cannotAnswer,
  unsupported: COPY.unsupported,
  handoff: COPY.support,
});

// AI-3B · the sentences and choice names added for registration journeys and partnership enquiries. Kept apart
// from KNOWLEDGE_COPY so the AI-2D4 Kiswahili inventory (210 entries, the reconciled baseline) is not silently changed:
// these are listed, drafted and reviewed as their own AI-3B additions (src/assistant/planning/ai3b-customer-wording.mjs).
export const KNOWLEDGE_COPY_AI3B = Object.freeze({
  // Owner decisions §3 and §4. PROPOSED wording, approved by nobody yet. The journey names are the owner's
  // own, from the brief. Nothing here states a price, a term, a discount, a commission, cover or acceptance.
  clarifyJoining: pending('Happy to help you get started. Which of these describes you?'),
  clarifyBusiness: pending('Which of these best describes your business?'),
  journey_joining_member: pending('Gym member'),
  journey_joining_gym_owner: pending('Gym owner'),
  journey_joining_trainer: pending('Personal trainer'),
  journey_joining_vendor: pending('Fitness vendor'),
  journey_joining_organisation: pending('Organisation or business enquiry'),
  journey_business_gym: pending('Gym or fitness centre'),
  journey_business_vendor: pending('Fitness products or equipment vendor'),
  journey_business_trainer_business: pending('Personal training business'),
  journey_business_corporate: pending('Corporate organisation'),
  journey_business_hospitality: pending('Hotel or hospitality partnership'),
  journey_business_other_partnership: pending('Other partnership enquiry'),
  partnershipNoInfo: pending('I don\'t have approved information about this kind of partnership yet. Please contact FitFlex through the support page and tell us what you have in mind.'),
  partnershipTerms: pending('I can\'t give prices, fees or terms here, or say whether an application will be accepted. Please contact FitFlex through the support page.'),
  partnershipContact: pending('The way to reach FitFlex about a partnership is the support page. I don\'t have another contact to give you.'),
});

// AI-3B.2 (§6, §11) · PROPOSED wording, approved by nobody. Kept apart for the same reason as the AI-3B set above.
// None of it says that a partnership programme exists, or gives a price, a term, a contact or an approval.
export const KNOWLEDGE_COPY_AI3B2 = Object.freeze({
  partnershipWelcome: pending('Thank you for your interest in working with FitFlex. I can\'t confirm a partnership of this kind or give terms here. To take it further, please contact FitFlex through the support page and tell us about your organisation and what you have in mind.'),
  partnershipWelcomeContact: pending('Thank you for your interest in working with FitFlex. The way to reach FitFlex about a partnership is the support page. I don\'t have another contact to give you.'),
  registerNotPerformed: pending('I can\'t register you from here, and nothing has been registered. You register yourself in the FitFlex app. Which of these describes you?'),
});

// AI-3B.3 (§5) · one sentence set for each of the ten payment intentions (payment-intention.mjs). PROPOSED wording:
// Finance, Operations and a native reviewer decide it; nobody has approved a word. It replaces, for these ten, the
// AI-2D3 / AI-2E sentences above, which stay as the record of what was proposed before. Refunds are mentioned only where
// the person asked about one. None says whether a request exists or a payment was reversed: the person may have asked
// through another channel, and Flexi cannot see it (AI-3B.4 §2). None states a status, promises anything, gives a time, or asks for a code or card details.
export const KNOWLEDGE_COPY_AI3B3 = Object.freeze({
  payStatus: pending('I can\'t confirm a payment from this chat. If money has left your account but you have no confirmation, please don\'t pay again. Contact FitFlex support through the support page.'),
  payDeducted: pending('I can\'t see from this chat whether money left your account. Check the message or statement from your mobile money provider or bank. If it shows a deduction, please don\'t pay again, and contact FitFlex support through the support page.'),
  payFailed: pending('I can\'t see from this chat why a payment did not go through. Before you try again, check that no money left your account. If it did, please don\'t pay again, and contact FitFlex support through the support page.'),
  payPending: pending('I can\'t see the state of a payment from this chat. While it shows as pending, please don\'t pay again for the same thing. If it stays pending, contact FitFlex support through the support page.'),
  payNotActivated: pending('I can\'t see your pass or your payment from this chat. If money has left your account but your pass is not active, please don\'t pay again. Contact FitFlex support through the support page.'),
  payDuplicate: pending('I can\'t see from this chat what was charged. If your messages show more than one deduction, please don\'t pay again. Keep the messages from your mobile money provider or bank, and contact FitFlex support through the support page.'),
  payRefundRequest: pending('I can\'t start or approve a refund through this chat. To request a refund or follow up on an existing request, please contact FitFlex support through the support page.'),
  payRefundStatus: pending('I can\'t see refunds from this chat, so I can\'t say where yours stands or when it will arrive. Please contact FitFlex support through the support page.'),
  payReversal: pending('I can\'t start or approve a reversal, or move a payment, through this chat. To request a reversal or follow up on an existing request, please contact FitFlex support through the support page. Your mobile money provider or bank can also tell you what they can do.'),
  payUnauthorised: pending('I can\'t see or stop payments from this chat. If a payment was made that you did not make, contact your mobile money provider or bank straight away, then tell FitFlex support through the support page. Never share your PIN or a one-time code.'),
});
export const PAYMENT_INTENTION_COPY = Object.freeze({
  payment_status: 'payStatus', money_deducted: 'payDeducted', failed_payment: 'payFailed', pending_payment: 'payPending', missing_activation: 'payNotActivated', duplicate_deduction: 'payDuplicate',
  refund_request: 'payRefundRequest', refund_status: 'payRefundStatus', reversal_request: 'payReversal', unauthorised_transaction: 'payUnauthorised',
});

/** payment concern (retrieval-rules.mjs `paymentConcern`) → the sentence set for it. */
export const PAYMENT_COPY = Object.freeze({
  payment_pending: 'paymentPending', payment_failed: 'paymentFailed', duplicate_deduction: 'paymentDuplicate', missing_payment_confirmation: 'paymentNoConfirmation',
  refund_enquiry: 'paymentRefund', missing_receipt: 'paymentReceipt', unknown_payment_status: 'paymentCare',
});

/** sensitive subject (retrieval-rules.mjs `sensitiveTopic`) → the sentence for it. Proposed wording, not approved. */
export const SENSITIVE_COPY = Object.freeze({
  credential: 'neverShareCode', unauthorised_transaction: 'moneyUnauthorised', reversal_request: 'moneyReversal', incorrect_amount: 'moneyAmount', refund_status: 'moneyRefundStatus',
  partner_settlement: 'partnerMoney', commission: 'commissionTerms', insurance: 'insuranceQuestion', privacy_legal: 'privacyLegal',
});

/** customer kind → { message, actions } (actions by name; the caller turns them into its own action objects). */
const PLAN = Object.freeze({
  say_more: { message: 'sayMore', actions: [] },
  no_answer: { message: 'noAnswer', actions: ['support'] },
  sign_in_required: { message: 'signIn', actions: ['sign_in'] },
  not_for_role: { message: 'notForRole', actions: ['support'] },
  not_available: { message: 'notAvailable', actions: ['support'] },
  unavailable_now: { message: 'unavailableNow', actions: ['support'] },
  unsupported: { message: 'unsupported', actions: ['support'] },
  handoff: { message: 'handoff', actions: ['support'] },
});

/**
 * The customer-facing reply for a `customer` object from retrieval-rules.mjs `decide`. Built field by field from the
 * allowed list, so nothing else (a reason code, a blocked article, a product name) can ride along.
 * @returns {{ kind, locale, text, notice, article, options, actions }}
 */
export function customerReply(customer) {
  const locale = customer.locale === 'sw' ? 'sw' : 'en';
  const say = key => (KNOWLEDGE_COPY[key] ?? KNOWLEDGE_COPY_AI3B[key] ?? KNOWLEDGE_COPY_AI3B2[key] ?? KNOWLEDGE_COPY_AI3B3[key])[locale];
  if (customer.kind === 'answer') {
    const a = customer.article;
    const notice = customer.notice === 'english_only' ? say('englishOnly') : null;
    return {
      kind: 'answer', locale, text: a.answer, notice,
      article: { articleKey: a.articleKey, version: a.version, locale: a.locale, title: a.title, question: a.question },
      options: [], actions: [],
    };
  }
  // AI-3B · which journey is meant. Every choice is named by the owner's wording; a choice with no approved article
  // still appears, and choosing it leads to the support page, never to a guess.
  if (customer.kind === 'clarify' && Array.isArray(customer.journeys) && ['joining', 'business'].includes(customer.about)) {
    const options = customer.options.map(o => ({ articleKey: o.articleKey, version: o.version, locale: o.locale, title: o.title }));
    const journeys = customer.journeys.map(j => ({ code: j.code, label: say(`journey_${customer.about}_${j.code}`), articleKey: j.articleKey ?? null }));
    return { kind: 'clarify', locale, about: customer.about, text: say(customer.about === 'business' ? 'clarifyBusiness' : 'clarifyJoining'), notice: null, article: null, options, journeys, actions: ['support'] };
  }
  // AI-3B.2 · "Register me now": declined, with the same journeys to choose from. Nothing is said to have been done.
  if (customer.kind === 'unsupported' && Array.isArray(customer.journeys) && customer.about === 'joining') {
    const options = customer.options.map(o => ({ articleKey: o.articleKey, version: o.version, locale: o.locale, title: o.title }));
    const journeys = customer.journeys.map(j => ({ code: j.code, label: say(`journey_joining_${j.code}`), articleKey: j.articleKey ?? null }));
    return { kind: 'unsupported', locale, about: 'joining', text: say('registerNotPerformed'), notice: null, article: null, options, journeys, actions: ['support'] };
  }
  // AI-3B.2 · a partnership enquiry: acknowledged, and pointed to the verified support route.
  if (customer.kind === 'enquiry') {
    return { kind: 'enquiry', locale, text: say(customer.concern === 'contact' ? 'partnershipWelcomeContact' : 'partnershipWelcome'), notice: null, article: null, options: [], actions: ['support'] };
  }
  if (customer.kind === 'clarify') {
    const options = customer.options.map(o => ({ articleKey: o.articleKey, version: o.version, locale: o.locale, title: o.title }));
    return { kind: 'clarify', locale, text: say(customer.offer === 'support' ? 'problemSupport' : options.length === 1 ? 'clarifyOne' : 'clarifyMany'), notice: null, article: null, options, actions: ['support'] };
  }
  const plan = PLAN[customer.kind] ?? PLAN.no_answer;
  // AI-3B.3 · a payment question whose intention was read: the sentence for that intention, always with the support page.
  if (Object.hasOwn(PAYMENT_INTENTION_COPY, customer.intention ?? '') && ['no_answer', 'unsupported', 'not_available', 'unavailable_now'].includes(customer.kind)) {
    return { kind: customer.kind, locale, text: say(PAYMENT_INTENTION_COPY[customer.intention]), notice: null, article: null, options: [], actions: ['support'] };
  }
  // A payment question Flexi cannot answer: the conservative wording for that kind of concern, with the support
  // destination. An unrecognised concern gets the general payment sentence.
  if (customer.topic === 'payment' && ['no_answer', 'not_available', 'unavailable_now'].includes(customer.kind)) {
    return { kind: customer.kind, locale, text: say(PAYMENT_COPY[customer.concern] ?? 'paymentCare'), notice: null, article: null, options: [], actions: ['support'] };
  }
  // AI-3B · a partnership or commercial enquiry with no approved information, a request for terms, or for a contact.
  if (customer.topic === 'partnership' && customer.kind === 'no_answer') {
    return { kind: 'no_answer', locale, text: say(customer.concern === 'terms' ? 'partnershipTerms' : customer.concern === 'contact' ? 'partnershipContact' : 'partnershipNoInfo'), notice: null, article: null, options: [], actions: ['support'] };
  }
  // A subject Flexi never improvises on, with no approved article for it.
  if (customer.topic === 'sensitive' && ['no_answer', 'unsupported'].includes(customer.kind) && SENSITIVE_COPY[customer.concern]) {
    return { kind: customer.kind, locale, text: say(SENSITIVE_COPY[customer.concern]), notice: null, article: null, options: [], actions: ['support'] };
  }
  // An instruction Flexi cannot carry out, with the one article that explains how the person does it themselves.
  if (customer.kind === 'unsupported' && customer.options?.length === 1) {
    const [o] = customer.options;
    return { kind: 'unsupported', locale, text: say('cannotActHowTo'), notice: null, article: null, options: [{ articleKey: o.articleKey, version: o.version, locale: o.locale, title: o.title }], actions: ['support'] };
  }
  return { kind: Object.hasOwn(PLAN, customer.kind) ? customer.kind : 'no_answer', locale, text: say(plan.message), notice: null, article: null, options: [], actions: [...plan.actions] };
}

/** Every string still waiting for a native speaker, as [{ key, en }]. */
export const pendingKiswahili = () => Object.entries(KNOWLEDGE_COPY).filter(([, v]) => v.sw.startsWith(SW_PENDING)).map(([key, v]) => ({ key, en: v.en }));
