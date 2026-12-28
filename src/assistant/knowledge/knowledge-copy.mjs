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

/** payment concern (retrieval-rules.mjs `paymentConcern`) → the sentence set for it. */
export const PAYMENT_COPY = Object.freeze({
  payment_pending: 'paymentPending', payment_failed: 'paymentFailed', duplicate_deduction: 'paymentDuplicate', missing_payment_confirmation: 'paymentNoConfirmation',
  refund_enquiry: 'paymentRefund', missing_receipt: 'paymentReceipt', unknown_payment_status: 'paymentCare',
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
  const say = key => KNOWLEDGE_COPY[key][locale];
  if (customer.kind === 'answer') {
    const a = customer.article;
    const notice = customer.notice === 'english_only' ? say('englishOnly') : null;
    return {
      kind: 'answer', locale, text: a.answer, notice,
      article: { articleKey: a.articleKey, version: a.version, locale: a.locale, title: a.title, question: a.question },
      options: [], actions: [],
    };
  }
  if (customer.kind === 'clarify') {
    const options = customer.options.map(o => ({ articleKey: o.articleKey, version: o.version, locale: o.locale, title: o.title }));
    return { kind: 'clarify', locale, text: say(options.length === 1 ? 'clarifyOne' : 'clarifyMany'), notice: null, article: null, options, actions: ['support'] };
  }
  const plan = PLAN[customer.kind] ?? PLAN.no_answer;
  // A payment question Flexi cannot answer: the conservative wording for that kind of concern, with the support
  // destination. An unrecognised concern gets the general payment sentence.
  if (customer.topic === 'payment' && ['no_answer', 'not_available', 'unavailable_now'].includes(customer.kind)) {
    return { kind: customer.kind, locale, text: say(PAYMENT_COPY[customer.concern] ?? 'paymentCare'), notice: null, article: null, options: [], actions: ['support'] };
  }
  return { kind: Object.hasOwn(PLAN, customer.kind) ? customer.kind : 'no_answer', locale, text: say(plan.message), notice: null, article: null, options: [], actions: [...plan.actions] };
}

/** Every string still waiting for a native speaker, as [{ key, en }]. */
export const pendingKiswahili = () => Object.entries(KNOWLEDGE_COPY).filter(([, v]) => v.sw.startsWith(SW_PENDING)).map(([key, v]) => ({ key, en: v.en }));
