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
  // new in AI-2D3 (§4): one conservative sentence set per KIND of payment concern. Proposed wording for owner review.
  // Each names the kind of concern as the person described it ("It sounds like…"), never a transaction or its status;
  // none promises a refund, a time or a case; none asks for a PIN, a password or card details.
  paymentPending: pending(`It sounds like you are asking about a payment that shows as pending. I can't see or check payments from here. Please don't pay again for the same thing while it shows as pending. ${COPY.support.en}`),
  paymentFailed: pending(`It sounds like you are asking about a payment that did not go through. I can't see or check payments from here, so I can't tell you what happened to it. Before you try again, check whether money left your account; if it did, please don't pay again. ${COPY.support.en}`),
  paymentDuplicate: pending(`It sounds like you are asking about being charged more than once. I can't see or check payments from here, and I can't confirm what was charged. Please don't pay again. ${COPY.support.en}`),
  paymentNoConfirmation: pending(`It sounds like you paid and have not seen a confirmation. I can't see or check payments from here. Please don't pay again for the same thing. ${COPY.support.en}`),
  paymentRefund: pending(`It sounds like you are asking about a refund. I can't see payments or decide refunds from here, and I can't tell you whether or when a refund would be made. ${COPY.support.en}`),
  paymentReceipt: pending(`It sounds like you are asking about a receipt. I can't see payments or send receipts from here. ${COPY.support.en}`),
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
