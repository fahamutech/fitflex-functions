// Flexi (AI-1) · the contracts every part of the assistant agrees on: what a request may carry, what a provider may
// propose, and what a response may contain. Pure, no I/O. Anything that is not on a list here is refused: the
// validators fail closed, so a new intent, card or action has to be added on purpose.

export const LOCALES = Object.freeze(['en', 'sw']);
export const DETECTED_LANGUAGES = Object.freeze(['en', 'sw', 'mixed', 'unknown']);
/** Where a request may come from. Only these two are served in AI-1; the rest are named so they can be refused. */
export const CHANNELS = Object.freeze(['mobile', 'web', 'portal', 'whatsapp']);
export const AI1_CHANNELS = Object.freeze(['mobile', 'web']);

export const INTENTS = Object.freeze({
  GENERAL_FAQ: 'general_faq',
  GYM_DISCOVERY: 'gym_discovery',
  GYM_ACCESS: 'gym_access',                 // "does this gym take my pass?"
  MEMBERSHIP_PACKAGES: 'membership_packages',
  SHOP_BROWSE: 'shop_browse',
  MY_MEMBERSHIP: 'my_membership',
  MY_PAYMENT_STATUS: 'my_payment_status',
  MY_ORDERS: 'my_orders',
  REWARDS: 'rewards',
  PARTNER_INSIGHTS: 'partner_insights',     // a partner asking about their own business (AI-7; planned)
  HUMAN_SUPPORT: 'human_support',
  UNSUPPORTED_ACTION: 'unsupported_action', // refunds, approvals, account changes, medical advice …
  UNKNOWN: 'unknown',
});
export const ALL_INTENTS = Object.freeze(Object.values(INTENTS));

export const FALLBACK_REASONS = Object.freeze({
  INVALID_REQUEST: 'invalid_request',
  CHANNEL_UNAVAILABLE: 'channel_unavailable',
  AUDIENCE_DISABLED: 'audience_disabled',
  SIGN_IN_REQUIRED: 'sign_in_required',
  SESSION_INVALID: 'session_invalid',
  NOT_AVAILABLE_FOR_ROLE: 'not_available_for_role',
  FEATURE_UNAVAILABLE: 'feature_unavailable',
  UNSUPPORTED_ACTION: 'unsupported_action',
  UNKNOWN_INTENT: 'unknown_intent',
  NO_INFORMATION: 'no_information',
  CLARIFICATION_NEEDED: 'clarification_needed',
  PROVIDER_UNAVAILABLE: 'provider_unavailable',
  PROVIDER_TIMEOUT: 'provider_timeout',
  INVALID_MODEL_OUTPUT: 'invalid_model_output',
  TOOL_FAILED: 'tool_failed',
  RESPONSE_REJECTED: 'response_rejected',
  QUOTA_EXCEEDED: 'quota_exceeded',
});
const ALL_FALLBACKS = new Set(Object.values(FALLBACK_REASONS));

/** Actions a response may offer. `target` is a key the client maps to a screen; never a URL from a model. */
export const ACTIONS = Object.freeze({
  sign_in: { targets: ['sign_in'] },
  open_support: { targets: ['support_page'] },
  open_screen: { targets: ['gym_list', 'gym_detail', 'passes', 'my_plan', 'my_payments', 'my_orders', 'shop'] },
});

export const LIMITS = Object.freeze({
  messageMaxChars: 1000,
  conversationIdMaxChars: 64,
  maxToolCalls: 2,
  maxCards: 5,
  maxActions: 3,
  paramStringMaxChars: 200,
});

const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const isStr = (v, max = 400) => typeof v === 'string' && v.length > 0 && v.length <= max;
const optStr = (v, max = 400) => v === null || v === undefined || isStr(v, max);
const isInt = v => Number.isInteger(v) && v >= 0;
const oneOf = (...list) => v => list.includes(v);
const bilingual = v => isPlain(v) && isStr(v.en, 600) && isStr(v.sw, 600) && Object.keys(v).every(k => k === 'en' || k === 'sw');

// ── Request ────────────────────────────────────────────────────────────────────────────────────────────────────────
// `sessionToken` is the only identity input. A request has no userId, role or gym field: whatever a caller types in
// such a field is an unknown key and the whole request is refused.
// `locale` is the language saved in the caller's app settings; `language` is one they explicitly asked for just now.
const REQUEST_KEYS = new Set(['channel', 'message', 'locale', 'language', 'conversationId', 'sessionToken']);

/** → { ok: true, value } | { ok: false, problems: [..] }. */
export function validateRequest(input) {
  const problems = [];
  if (!isPlain(input)) return { ok: false, problems: ['request_not_object'] };
  for (const key of Object.keys(input)) if (!REQUEST_KEYS.has(key)) problems.push(`unknown_field:${key}`);
  if (!CHANNELS.includes(input.channel)) problems.push('channel');
  if (typeof input.message !== 'string' || !input.message.trim()) problems.push('message_empty');
  else if (input.message.length > LIMITS.messageMaxChars) problems.push('message_too_long');
  if (input.locale !== undefined && input.locale !== null && !LOCALES.includes(input.locale)) problems.push('locale');
  if (input.language !== undefined && input.language !== null && !LOCALES.includes(input.language)) problems.push('language');
  if (input.conversationId !== undefined && input.conversationId !== null
    && !(typeof input.conversationId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(input.conversationId))) problems.push('conversationId');
  if (input.sessionToken !== undefined && input.sessionToken !== null && !isStr(input.sessionToken, 4096)) problems.push('sessionToken');
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    value: {
      channel: input.channel, message: input.message.trim(), locale: input.locale ?? null, language: input.language ?? null,
      conversationId: input.conversationId ?? null, sessionToken: input.sessionToken ?? null,
    },
  };
}

// ── Provider output ────────────────────────────────────────────────────────────────────────────────────────────────
// What a model may hand back: an intent from the list, and at most LIMITS.maxToolCalls proposed tool calls. A proposal
// is a request, not a decision; the tool registry authorises each one again against the real session.
// Names a model might use to smuggle an identity or an entitlement. They are refused at any depth of the params.
const IDENTITY_KEY = /^(sub|user_?id|member_?id|person_?id|account_?id|owner_?id|vendor_?id|trainer_?id|org(anisation|anization)?_?id|tenant_?id|role|user_?type|acl(_?permissions)?|scope|entitlements?|session(_?token)?|token|phone|email)$/i;
const USAGE_KEYS = ['tokensIn', 'tokensOut'];

function paramProblems(params, path = 'params') {
  if (!isPlain(params)) return [`${path}_not_object`];
  const problems = [];
  for (const [key, value] of Object.entries(params)) {
    if (IDENTITY_KEY.test(key)) problems.push(`identity_param:${key}`);
    else if (typeof value === 'string') { if (value.length > LIMITS.paramStringMaxChars) problems.push(`${path}.${key}_too_long`); }
    else if (typeof value === 'number') { if (!Number.isFinite(value)) problems.push(`${path}.${key}_not_finite`); }
    else if (typeof value !== 'boolean' && value !== null) problems.push(`${path}.${key}_type`);
  }
  return problems;
}

/** → { ok: true, value: { intent, toolCalls, usage } } | { ok: false, problems }. `toolNames`: the allowlist. */
export function validateProviderOutput(output, { toolNames = [] } = {}) {
  if (!isPlain(output)) return { ok: false, problems: ['output_not_object'] };
  const problems = [];
  const allowed = new Set(['intent', 'toolCalls', 'usage', 'text']);
  for (const key of Object.keys(output)) if (!allowed.has(key)) problems.push(`unknown_field:${key}`);
  if (!ALL_INTENTS.includes(output.intent)) problems.push('intent');
  const calls = output.toolCalls ?? [];
  if (!Array.isArray(calls)) problems.push('toolCalls_not_array');
  else {
    if (calls.length > LIMITS.maxToolCalls) problems.push('too_many_tool_calls');
    calls.forEach((call, i) => {
      if (!isPlain(call) || Object.keys(call).some(k => k !== 'name' && k !== 'params')) return problems.push(`toolCalls[${i}]_shape`);
      if (!toolNames.includes(call.name)) problems.push(`unknown_tool:${String(call.name).slice(0, 40)}`);
      problems.push(...paramProblems(call.params ?? {}, `toolCalls[${i}].params`));
      return undefined;
    });
  }
  const usage = output.usage ?? {};
  if (!isPlain(usage) || USAGE_KEYS.some(k => usage[k] !== undefined && !isInt(usage[k]))) problems.push('usage');
  // `text` is accepted so a live provider can return one later, but AI-1 never shows it: every word a caller reads is
  // rendered by the backend from approved copy and tool results.
  if (output.text !== undefined && output.text !== null && typeof output.text !== 'string') problems.push('text');
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    value: {
      intent: output.intent,
      toolCalls: calls.map(c => ({ name: c.name, params: { ...(c.params ?? {}) } })),
      usage: { tokensIn: usage.tokensIn ?? 0, tokensOut: usage.tokensOut ?? 0 },
    },
  };
}

// ── Cards ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// One schema per card type: every key listed, nothing else allowed. A field that is not here cannot leave the
// service, which is how "permitted response fields" is enforced.
/**
 * Ways to reach a person. Only the existing /support page is approved (owner decision, AI-1C §1.6). The others are
 * named so configuration can enable them later, each with a destination Operations has approved; until then a card
 * naming one is rejected, so no phone number, address or ticket reference can be made up.
 */
export const SUPPORT_CHANNELS = Object.freeze({
  enabled: Object.freeze(['support_page']),
  planned: Object.freeze(['whatsapp', 'telephone', 'email', 'support_ticket', 'live_agent']),
});
const GYM_ACCESS_LABELS = ['partner', 'directory_only', 'unknown'];
const ELIGIBILITY = ['eligible', 'not_covered', 'directory_only', 'unknown'];
export const PAYMENT_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'expired', 'unknown']);
export const ORDER_STATUSES = Object.freeze(['pending', 'accepted', 'processing', 'packed', 'dispatched', 'ready_for_pickup', 'delivered', 'cancelled', 'unknown']);

export const CARD_SCHEMAS = Object.freeze({
  faq: { articleId: isStr, version: isInt, title: v => isStr(v, 200) },
  gym: { gymId: isStr, name: v => isStr(v, 120), area: v => optStr(v, 80), accessLabel: oneOf(...GYM_ACCESS_LABELS), eligibility: oneOf(...ELIGIBILITY) },
  pass: { passId: isStr, name: v => isStr(v, 80), priceTzs: isInt, period: oneOf('day', 'week', 'month'), visitsPerPeriod: v => v === null || isInt(v), source: isStr },
  subscription: { planName: v => isStr(v, 80), status: oneOf('active', 'expired', 'none'), expiresAt: v => optStr(v, 40), visitsRemaining: v => v === null || isInt(v) },
  payment: { paymentId: isStr, product: v => isStr(v, 80), amountTzs: isInt, status: oneOf(...PAYMENT_STATUSES), requestedAt: v => optStr(v, 40) },
  order: { orderId: isStr, status: oneOf(...ORDER_STATUSES), paymentStatus: oneOf('paid', 'unpaid', 'unknown'), totalTzs: isInt, placedAt: v => optStr(v, 40) },
  // Only the channels in SUPPORT_CHANNELS.enabled may be shown. A new channel is added there, with an approved destination.
  support_contact: { channel: oneOf(...SUPPORT_CHANNELS.enabled), target: oneOf('support_page') },
});

function cardProblems(card, i) {
  if (!isPlain(card) || !Object.hasOwn(CARD_SCHEMAS, card.type)) return [`cards[${i}]_type`];
  const schema = CARD_SCHEMAS[card.type];
  const problems = [];
  for (const key of Object.keys(card)) if (key !== 'type' && !Object.hasOwn(schema, key)) problems.push(`cards[${i}].${key}_not_allowed`);
  for (const [key, check] of Object.entries(schema)) if (!check(card[key])) problems.push(`cards[${i}].${key}`);
  return problems;
}

function actionProblems(action, i) {
  if (!isPlain(action) || !Object.hasOwn(ACTIONS, action.type)) return [`actions[${i}]_type`];
  const problems = [];
  if (!ACTIONS[action.type].targets.includes(action.target)) problems.push(`actions[${i}].target`);
  if (!bilingual(action.label)) problems.push(`actions[${i}].label`);
  if (action.ref !== undefined && !isStr(action.ref, 80)) problems.push(`actions[${i}].ref`);
  for (const key of Object.keys(action)) if (!['type', 'target', 'label', 'ref'].includes(key)) problems.push(`actions[${i}].${key}_not_allowed`);
  return problems;
}

const EVIDENCE = {
  article: { id: isStr, version: isInt, locale: oneOf(...LOCALES) },
  tool: { name: isStr, source: isStr },
  existing_copy: { id: isStr },
};
function evidenceProblems(ref, i) {
  if (!isPlain(ref) || !Object.hasOwn(EVIDENCE, ref.type)) return [`evidence[${i}]_type`];
  const schema = EVIDENCE[ref.type];
  const problems = [];
  for (const key of Object.keys(ref)) if (key !== 'type' && !Object.hasOwn(schema, key)) problems.push(`evidence[${i}].${key}_not_allowed`);
  for (const [key, check] of Object.entries(schema)) if (!check(ref[key])) problems.push(`evidence[${i}].${key}`);
  return problems;
}

// Words that would tell a member a payment went through. A response may use them only when every payment card it
// carries is `approved`; with a pending, rejected, expired or unknown card (or none) the response is rejected.
const PAYMENT_SUCCESS_CLAIM = /\b(payment (was |is |has been )?(successful|confirmed|received|approved|complete[d]?)|successfully paid|malipo (yako )?(yamefanikiwa|yamethibitishwa|yamepokelewa|yamekamilika))\b/i;

const RESPONSE_KEYS = ['requestId', 'language', 'intent', 'message', 'evidence', 'cards', 'actions', 'authentication',
  'fallbackReason', 'escalation', 'usage', 'notices', 'swReview', 'synthetic'];

/** The final gate: → { ok: true } | { ok: false, problems }. Nothing leaves the service without passing it. */
export function validateResponse(response) {
  if (!isPlain(response)) return { ok: false, problems: ['response_not_object'] };
  const problems = [];
  for (const key of Object.keys(response)) if (!RESPONSE_KEYS.includes(key)) problems.push(`unknown_field:${key}`);
  for (const key of RESPONSE_KEYS) if (!Object.hasOwn(response, key)) problems.push(`missing:${key}`);
  if (problems.length) return { ok: false, problems };

  if (!isStr(response.requestId, 80)) problems.push('requestId');
  const lang = response.language;
  if (!isPlain(lang) || !DETECTED_LANGUAGES.includes(lang.detected) || !LOCALES.includes(lang.response)) problems.push('language');
  if (!ALL_INTENTS.includes(response.intent)) problems.push('intent');
  if (!isStr(response.message, 1200)) problems.push('message');
  if (!Array.isArray(response.evidence)) problems.push('evidence');
  else response.evidence.forEach((e, i) => problems.push(...evidenceProblems(e, i)));
  if (!Array.isArray(response.cards) || response.cards.length > LIMITS.maxCards) problems.push('cards');
  else response.cards.forEach((c, i) => problems.push(...cardProblems(c, i)));
  if (!Array.isArray(response.actions) || response.actions.length > LIMITS.maxActions) problems.push('actions');
  else response.actions.forEach((a, i) => problems.push(...actionProblems(a, i)));
  const auth = response.authentication;
  if (!isPlain(auth) || typeof auth.required !== 'boolean' || typeof auth.signedIn !== 'boolean') problems.push('authentication');
  if (response.fallbackReason !== null && !ALL_FALLBACKS.has(response.fallbackReason)) problems.push('fallbackReason');
  const esc = response.escalation;
  // A case reference can only come from a real support system. None exists, so the field must be null.
  if (!isPlain(esc) || typeof esc.available !== 'boolean' || esc.caseReference !== null) problems.push('escalation');
  const usage = response.usage;
  if (!isPlain(usage) || !isStr(usage.provider, 40) || !isStr(usage.model, 80) || !isInt(usage.tokensIn) || !isInt(usage.tokensOut)
    || usage.estimatedCostUsd !== 0 || usage.simulated !== true || !isInt(usage.latencyMs)) problems.push('usage');
  if (!Array.isArray(response.notices) || response.notices.some(n => !isStr(n, 600))) problems.push('notices');
  if (response.swReview !== 'pending_native_review') problems.push('swReview');
  if (response.synthetic !== true) problems.push('synthetic');

  // Cross-field truth rules.
  if (Array.isArray(response.cards) && typeof response.message === 'string') {
    const payments = response.cards.filter(c => c?.type === 'payment');
    const allApproved = payments.length > 0 && payments.every(c => c.status === 'approved');
    const said = [response.message, ...(Array.isArray(response.notices) ? response.notices : [])].join(' ');
    if (PAYMENT_SUCCESS_CLAIM.test(said) && !allApproved) problems.push('payment_success_claim_without_approved_payment');
    // A private card may only ride on a signed-in response.
    const privateCard = response.cards.some(c => ['subscription', 'payment', 'order'].includes(c?.type));
    if (privateCard && auth?.signedIn !== true) problems.push('private_card_without_session');
  }
  return problems.length ? { ok: false, problems } : { ok: true };
}
