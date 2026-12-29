// Flexi (AI-1) · the orchestration service. One in-process function, `handle(request)`, that takes a message through:
//
//   switches → input validation → session → quota → context → redaction → language
//     → provider proposal (bounded, validated) → capability decision → tool (authorised again) → rendering
//     → response validation → redacted usage event
//
// Nothing here is reachable from the network: no file under functions/ imports it and src/bootstrap/services.mjs
// does not build it. It opens no database connection and makes no outbound call. Docs: docs/ai/flexi-ai1-foundation.md.
import { randomUUID } from 'node:crypto';
import { createCounterWindow } from '../shared/events-rate-limits.mjs';
import { aiAssistantFlags } from '../shared/feature-flags.mjs';
import {
  AI1_CHANNELS, FALLBACK_REASONS as R, INTENTS, validateProviderOutput, validateRequest, validateResponse,
} from './contracts.mjs';
import { evaluateCapability, trustedSession } from './capability-policy.mjs';
import { createContextStore } from './conversation-context.mjs';
import { COPY, LABELS, NOTICES, formatDate } from './copy.mjs';
import { SYNTHETIC_SOURCE } from './fixtures.mjs';
import { detectLanguage, requestedLanguageIn, responseLocale } from './language.mjs';
import { ProviderTimeoutError, assertProvider, callProvider, createNotConfiguredProvider } from './provider.mjs';
import { mentionsSecret, redactText, usageEvent } from './redaction.mjs';
import { createToolRegistry } from './tool-registry.mjs';

/** The capability an intent needs, and the only tool a provider may propose for it. */
const PLAN = Object.freeze({
  [INTENTS.GENERAL_FAQ]: { capability: 'faq.read', tool: 'getFaqArticle' },
  [INTENTS.GYM_DISCOVERY]: { capability: 'gyms.search', tool: 'searchGyms' },
  [INTENTS.GYM_ACCESS]: { capability: 'gyms.access', tool: 'getGymAccess' },
  [INTENTS.MEMBERSHIP_PACKAGES]: { capability: 'passes.read', tool: 'getMembershipPackages' },
  [INTENTS.SHOP_BROWSE]: { capability: 'shop.browse', tool: null },
  [INTENTS.MY_MEMBERSHIP]: { capability: 'me.subscription', tool: 'getMySubscription' },
  [INTENTS.MY_PAYMENT_STATUS]: { capability: 'me.payments', tool: 'getMyPayments' },
  [INTENTS.MY_ORDERS]: { capability: 'me.orders', tool: 'getMyOrders' },
  [INTENTS.REWARDS]: { capability: 'me.rewards', tool: 'getMyRewards' },
  [INTENTS.HUMAN_SUPPORT]: { capability: 'support.contact', tool: 'getSupportContact' },
  [INTENTS.PARTNER_INSIGHTS]: { capability: 'partner.insights', tool: null },
});

const action = (type, target, label, ref) => (ref ? { type, target, label, ref } : { type, target, label });
const SUPPORT_ACTION = action('open_support', 'support_page', LABELS.support);
const SIGN_IN_ACTION = action('sign_in', 'sign_in', LABELS.signIn);
const join = (a, b) => ({ en: a.en + b.en, sw: a.sw + b.sw });
const toolEvidence = name => ({ type: 'tool', name, source: SYNTHETIC_SOURCE });

// ── Rendering: tool data → words, cards and actions. Every field of a card is picked by name. ──────────────────────
const gymCard = g => ({ type: 'gym', gymId: g.id, name: g.name, area: g.area ?? null, accessLabel: g.accessLabel, eligibility: g.eligibility ?? (g.accessLabel === 'directory_only' ? 'directory_only' : 'unknown') });

/**
 * A reply from the knowledge base (AI-2B, knowledge-retrieval.mjs `createKnowledgeFaqTool`), already reduced to what
 * a customer may see. An article explains; it is never the source of a balance, an expiry date, a payment's status,
 * remaining visits, a current price, stock or a settlement: those come from the business tools, or not at all.
 */
const KNOWLEDGE_FALLBACK = Object.freeze({
  clarify: R.CLARIFICATION_NEEDED, say_more: R.CLARIFICATION_NEEDED, no_answer: R.NO_INFORMATION, sign_in_required: R.SIGN_IN_REQUIRED,
  not_for_role: R.NOT_AVAILABLE_FOR_ROLE, not_available: R.FEATURE_UNAVAILABLE, unavailable_now: R.TOOL_FAILED,
  unsupported: R.UNSUPPORTED_ACTION, handoff: null,
});
function renderKnowledge(reply, locale) {
  const both = text => ({ en: text, sw: text });   // the reply was prepared for this language already
  const actions = reply.actions.map(name => (name === 'sign_in' ? SIGN_IN_ACTION : SUPPORT_ACTION));
  const faqCard = a => ({ type: 'faq', articleId: a.articleKey, version: a.version, title: a.title });
  if (reply.kind === 'answer') {
    const a = reply.article;
    return {
      text: both(reply.notice ? `${reply.notice}\n\n${reply.text}` : reply.text), cards: [faqCard(a)],
      evidence: [{ type: 'article', id: a.articleKey, version: a.version, locale: a.locale }],
    };
  }
  return {
    text: both(reply.text), cards: reply.options.map(faqCard), actions, authRequired: reply.kind === 'sign_in_required',
    fallbackReason: Object.hasOwn(KNOWLEDGE_FALLBACK, reply.kind) ? KNOWLEDGE_FALLBACK[reply.kind] : R.NO_INFORMATION,
  };
}

const RENDER = {
  [INTENTS.GENERAL_FAQ]: (article, { locale }) => {
    if (!article) return { text: COPY.noInformation, fallbackReason: R.NO_INFORMATION, actions: [SUPPORT_ACTION] };
    if (article.knowledge === true) return renderKnowledge(article.byLocale[locale], locale);
    return {
      text: article.body,
      cards: [{ type: 'faq', articleId: article.id, version: article.version, title: article.title[locale] }],
      evidence: [{ type: 'article', id: article.id, version: article.version, locale }],
    };
  },
  [INTENTS.GYM_DISCOVERY]: (data) => {
    if (!data.area) return { text: COPY.gymsAskArea, actions: [action('open_screen', 'gym_list', LABELS.gyms)] };
    if (!data.gyms.length) return { text: COPY.gymsNone(data.area), fallbackReason: R.NO_INFORMATION, actions: [action('open_screen', 'gym_list', LABELS.gyms)], evidence: [toolEvidence('searchGyms')], area: data.area };
    return {
      text: COPY.gymsFound(data.gyms.length, data.area), cards: data.gyms.slice(0, 5).map(gymCard),
      actions: [action('open_screen', 'gym_list', LABELS.gyms)], evidence: [toolEvidence('searchGyms')], area: data.area,
    };
  },
  [INTENTS.GYM_ACCESS]: (data, { session }) => {
    const gyms = data.gyms;
    if (!gyms.length) return { text: COPY.gymWhich, actions: [action('open_screen', 'gym_list', LABELS.gyms)] };
    const cards = gyms.slice(0, 5).map(gymCard);
    const evidence = [toolEvidence('getGymAccess')];
    if (gyms.length > 1) return { text: COPY.gymSeveral, cards, evidence };
    const [gym] = gyms;
    const view = action('open_screen', 'gym_detail', LABELS.gym, gym.id);
    if (gym.accessLabel === 'directory_only') return { text: COPY.gymDirectoryOnly, cards, actions: [view], evidence: [...evidence, { type: 'existing_copy', id: 'GYM_REFUSAL_COPY.directory_only' }] };
    if (gym.accessLabel !== 'partner') return { text: COPY.gymUnconfirmed(gym.name), cards, actions: [SUPPORT_ACTION], evidence, fallbackReason: R.NO_INFORMATION };
    if (gym.eligibility === 'eligible') return { text: COPY.gymEligible(gym.name), cards, actions: [view], evidence };
    if (gym.eligibility === 'not_covered') return { text: COPY.gymNotCovered(gym.name), cards, actions: [action('open_screen', 'passes', LABELS.passes)], evidence };
    if (!session) return { text: COPY.gymPartnerSignIn(gym.name), cards, actions: [SIGN_IN_ACTION, view], evidence };
    return { text: COPY.gymPartnerUnconfirmed(gym.name), cards, actions: [view, SUPPORT_ACTION], evidence, fallbackReason: R.NO_INFORMATION };
  },
  [INTENTS.MEMBERSHIP_PACKAGES]: (data) => {
    if (!data.passes.length) return { text: COPY.passesNone, fallbackReason: R.NO_INFORMATION, actions: [SUPPORT_ACTION] };
    return {
      text: COPY.passes,
      cards: data.passes.slice(0, 5).map(p => ({ type: 'pass', passId: p.id, name: p.name, priceTzs: p.priceTzs, period: p.period, visitsPerPeriod: p.visitsPerPeriod ?? null, source: SYNTHETIC_SOURCE })),
      actions: [action('open_screen', 'passes', LABELS.passes)], evidence: [toolEvidence('getMembershipPackages')],
    };
  },
  [INTENTS.SHOP_BROWSE]: () => ({ text: COPY.shopOpen, actions: [action('open_screen', 'shop', LABELS.shop)] }),
  [INTENTS.MY_MEMBERSHIP]: (sub) => {
    const evidence = [toolEvidence('getMySubscription')];
    const plan = action('open_screen', 'my_plan', LABELS.myPlan);
    if (sub.status === 'none') return { text: COPY.planNone, actions: [action('open_screen', 'passes', LABELS.passes)], evidence };
    const card = { type: 'subscription', planName: sub.planName, status: sub.status, expiresAt: sub.expiresAt ?? null, visitsRemaining: sub.visitsRemaining ?? null };
    if (sub.status !== 'active') return { text: COPY.planExpired(sub.planName), cards: [card], actions: [action('open_screen', 'passes', LABELS.passes)], evidence, privateRefs: ['subscription'] };
    const en = formatDate(sub.expiresAt, 'en'); const sw = formatDate(sub.expiresAt, 'sw');
    const head = COPY.planActive(sub.planName, en && sw ? { en, sw } : null);
    // A visit count is shown only when the source gave one. No number is ever worked out here.
    const tail = Number.isInteger(sub.visitsRemaining) ? COPY.visitsLeft(sub.visitsRemaining) : COPY.visitsUnknown;
    return { text: join(head, tail), cards: [card], actions: [plan], evidence, privateRefs: ['subscription'] };
  },
  [INTENTS.MY_PAYMENT_STATUS]: (data) => {
    const evidence = [toolEvidence('getMyPayments')];
    const list = data.payments;
    if (!list.length) return { text: COPY.paymentsNone, actions: [SUPPORT_ACTION], evidence };
    const cards = list.map(p => ({ type: 'payment', paymentId: p.id, product: p.product, amountTzs: p.amountTzs, status: p.status, requestedAt: p.requestedAt ?? null }));
    const actions = [action('open_screen', 'my_payments', LABELS.myPayments), SUPPORT_ACTION];
    const privateRefs = list.map(p => p.id);
    if (list.length > 1) return { text: COPY.paymentsSeveral(list.length), cards, actions, evidence, privateRefs };
    const [p] = list;
    const say = COPY.payment[p.status] ?? COPY.payment.unknown;
    return { text: say(p.product), cards, actions, evidence, privateRefs, fallbackReason: p.status === 'unknown' ? R.NO_INFORMATION : null };
  },
  [INTENTS.MY_ORDERS]: (data) => {
    const evidence = [toolEvidence('getMyOrders')];
    if (!data.orders.length) return { text: COPY.ordersNone, actions: [action('open_screen', 'shop', LABELS.shop)], evidence };
    return {
      text: COPY.orders,
      cards: data.orders.map(o => ({ type: 'order', orderId: o.id, status: o.status, paymentStatus: o.paymentStatus, totalTzs: o.totalTzs, placedAt: o.placedAt ?? null })),
      actions: [action('open_screen', 'my_orders', LABELS.myOrders)], evidence, privateRefs: data.orders.map(o => o.id),
    };
  },
  // Reached only when rewards are live, which the fixture never is. It shows no offer of its own.
  [INTENTS.REWARDS]: () => ({ text: COPY.rewardsNone, evidence: [toolEvidence('getMyRewards')] }),
  [INTENTS.HUMAN_SUPPORT]: contact => ({
    text: COPY.support, cards: [{ type: 'support_contact', channel: contact.channel, target: contact.target }],
    actions: [SUPPORT_ACTION], evidence: [toolEvidence('getSupportContact')],
  }),
};

/**
 * Build the service. Everything it depends on is passed in, so a spec (or a later route) decides what is real.
 *   provider        fills src/assistant/provider.mjs. Default: not configured (nothing is asked).
 *   tools           tool definitions (src/assistant/mock-tools.mjs in AI-1). Default: none.
 *   env             where the switches are read from, on every call. Default: process.env.
 *   productTruth    product → status. Default: {} (every product treated as disabled).
 *   verifySession   async token → verified claims | null. Default: nobody is signed in.
 *   logger          receives one redacted usage event per request. Default: nothing is logged.
 *   branding        { assistantName }. Default 'Flexi' (a working name; a branded tenant passes its own).
 *   defaultLocale   the language used when nothing else decides. Default 'en'.
 *   quota           { max, windowMs } per signed-in user or per guest client; { guestMax } for all guests together.
 */
const NAME_OK = /^[\p{L}\p{N} .'-]{1,40}$/u;
const CLIENT_KEY_OK = /^[A-Za-z0-9_.:-]{8,128}$/;
export function createAssistantService({
  provider = createNotConfiguredProvider(), tools = [], env = process.env, productTruth = {}, verifySession = async () => null,
  clock = Date.now, logger = () => {}, newRequestId = () => `air_${randomUUID()}`, timeoutMs = 4000,
  quota = {}, contexts = createContextStore({ clock }), branding = {}, defaultLocale = 'en',
} = {}) {
  assertProvider(provider);
  const registry = createToolRegistry(tools);
  const assistantName = NAME_OK.test(String(branding.assistantName ?? '')) ? branding.assistantName : 'Flexi';
  const { max = 20, windowMs = 60_000, guestMax = 200 } = quota;
  // The repo's own in-memory limiter (per server, like every other limiter here).
  const perCaller = createCounterWindow({ limit: max, windowMs });
  const allGuests = createCounterWindow({ limit: guestMax, windowMs });

  /** Counts this request; true when the caller (or guests as a whole) is over the limit. */
  function overQuota(quotaKey, isGuest) {
    const now = clock();
    if (perCaller.blocked(quotaKey, now) || (isGuest && allGuests.blocked('guests', now))) return true;
    perCaller.hit(quotaKey, now);
    if (isGuest) allGuests.hit('guests', now);
    return false;
  }

  /**
   * `transport` is filled by the code that received the request (a future route), never from the request body:
   *   clientKey  an opaque key for a guest client (for example a hash of a signed guest session), so one guest
   *              cannot use up every guest's allowance. Without one, guests share a single allowance.
   */
  async function handle(input, transport = {}) {
    const startedAt = clock();
    const flags = aiAssistantFlags(env);
    if (!flags.AI_ASSISTANT) return { ok: false, error: 'feature_disabled' };
    const parsed = validateRequest(input);
    if (!parsed.ok) return { ok: false, error: R.INVALID_REQUEST, problems: parsed.problems };
    const request = parsed.value;
    if (!AI1_CHANNELS.includes(request.channel)) return { ok: false, error: R.CHANNEL_UNAVAILABLE };

    // Identity comes from the verified session and from nowhere else.
    let session = null;
    let sessionInvalid = false;
    if (request.sessionToken) {
      let claims = null;
      try { claims = await verifySession(request.sessionToken); } catch { claims = null; }
      session = trustedSession(claims, clock());
      sessionInvalid = !session;
    }
    if (!flags.AI_PUBLIC_ASSISTANT && !(session && flags.AI_MEMBER_ASSISTANT)) {
      return { ok: false, error: sessionInvalid && flags.AI_MEMBER_ASSISTANT ? 'unauthenticated' : 'feature_disabled' };
    }

    const requestId = newRequestId();
    const subjectKey = session ? `u:${session.sub}` : 'anon';
    const clientKey = typeof transport?.clientKey === 'string' && CLIENT_KEY_OK.test(transport.clientKey) ? transport.clientKey : null;
    const quotaKey = session ? subjectKey : `g:${clientKey ?? 'shared'}`;
    const conversation = contexts.open(request.conversationId, subjectKey);
    const { text: safeMessage, redactions } = redactText(request.message);
    const detected = detectLanguage(safeMessage);
    // An explicit choice sticks for the rest of the conversation.
    const requested = request.language ?? requestedLanguageIn(safeMessage) ?? conversation.context.language ?? null;
    const locale = responseLocale({ requested, preferred: request.locale, detected, fallback: defaultLocale });
    const policy = { flags, session, productTruth };
    const trace = { tools: [], toolsDenied: [], articleIds: [] };
    let usage = { tokensIn: 0, tokensOut: 0 };

    const finish = (intent, part, outcome = 'answered') => {
      const notices = [];
      if (conversation.isNew) notices.push(NOTICES.automated(assistantName)[locale]);
      if (mentionsSecret(request.message)) notices.push(NOTICES.neverShareSecret[locale]);
      const build = p => ({
        requestId,
        language: { detected, response: locale },
        intent,
        message: p.text[locale],
        evidence: p.evidence ?? [],
        cards: p.cards ?? [],
        actions: p.actions ?? [],
        authentication: { required: p.authRequired === true, signedIn: Boolean(session) },
        fallbackReason: p.fallbackReason ?? null,
        escalation: { available: true, caseReference: null },
        usage: {
          provider: provider.name, model: provider.model, tokensIn: usage.tokensIn, tokensOut: usage.tokensOut,
          estimatedCostUsd: 0, simulated: true, latencyMs: Math.max(0, clock() - startedAt),
        },
        notices,
        swReview: 'pending_native_review',
        synthetic: true,
      });
      let response = build(part);
      let result = outcome;
      const check = validateResponse(response);
      if (!check.ok) {
        // Something tried to leave that the contract does not allow. Send the safe answer instead.
        response = build({ text: COPY.cannotAnswer, actions: [SUPPORT_ACTION], fallbackReason: R.RESPONSE_REJECTED });
        result = 'rejected';
        part = {};
      }
      conversation.save({
        turns: conversation.context.turns + 1, lastIntent: intent, language: requested,
        area: part.area ?? conversation.context.area, privateRefs: part.privateRefs ?? [],
      });
      try {
        logger(usageEvent({
          requestId, channel: request.channel, audience: session ? session.userType : 'anonymous', intent, outcome: result,
          fallbackReason: response.fallbackReason, detectedLanguage: detected, responseLocale: locale,
          provider: provider.name, model: provider.model, tools: trace.tools, toolsDenied: trace.toolsDenied,
          articleIds: response.evidence.filter(e => e.type === 'article').map(e => e.id), redactions,
          latencyMs: response.usage.latencyMs, tokensIn: usage.tokensIn, tokensOut: usage.tokensOut, estimatedCostUsd: 0,
          cardCount: response.cards.length, contextReset: conversation.reset,
        }));
      } catch { /* a logging fault never changes an answer */ }
      return { ok: true, response };
    };
    const fallback = (reason, text = COPY.cannotAnswer, intent = INTENTS.UNKNOWN) => finish(intent, { text, actions: [SUPPORT_ACTION], fallbackReason: reason }, 'fallback');

    if (overQuota(quotaKey, !session)) return fallback(R.QUOTA_EXCEEDED, COPY.quota);

    // ── Ask the provider for a proposal. One bounded call, never retried. ──
    // A live (paid, external) provider is never called in AI-1, whatever AI_LIVE_INFERENCE says.
    if (provider.live) return fallback(R.PROVIDER_UNAVAILABLE);
    let proposal;
    try {
      const raw = await callProvider(provider, {
        message: safeMessage, locale, detectedLanguage: detected, intents: Object.values(INTENTS),
        tools: registry.offered(policy),
        context: { lastIntent: conversation.context.lastIntent, area: conversation.context.area },
      }, { timeoutMs });
      const checked = validateProviderOutput(raw, { toolNames: registry.names() });
      if (!checked.ok) return fallback(R.INVALID_MODEL_OUTPUT);
      proposal = checked.value;
    } catch (err) {
      return fallback(err instanceof ProviderTimeoutError ? R.PROVIDER_TIMEOUT : R.PROVIDER_UNAVAILABLE);
    }
    usage = proposal.usage;
    const { intent } = proposal;

    if (intent === INTENTS.UNSUPPORTED_ACTION) return finish(intent, { text: COPY.unsupported, actions: [SUPPORT_ACTION], fallbackReason: R.UNSUPPORTED_ACTION }, 'refused');
    if (intent === INTENTS.UNKNOWN) return finish(intent, { text: COPY.unknown, actions: [SUPPORT_ACTION], fallbackReason: R.UNKNOWN_INTENT }, 'fallback');

    const plan = PLAN[intent];
    // A proposal may only name the tool that belongs to its intent. Anything else is not a valid answer.
    if (proposal.toolCalls.some(call => call.name !== plan.tool) || proposal.toolCalls.length > 1) {
      trace.toolsDenied = proposal.toolCalls.map(c => c.name);
      return fallback(R.INVALID_MODEL_OUTPUT);
    }

    const decision = evaluateCapability(plan.capability, policy);
    if (!decision.allowed) {
      if (plan.tool) trace.toolsDenied.push(plan.tool);
      if (decision.reason === R.SIGN_IN_REQUIRED) {
        const text = sessionInvalid ? COPY.sessionEnded : (intent === INTENTS.SHOP_BROWSE ? COPY.signInShop : COPY.signIn);
        return finish(intent, { text, actions: [SIGN_IN_ACTION], authRequired: true, fallbackReason: sessionInvalid ? R.SESSION_INVALID : R.SIGN_IN_REQUIRED }, 'denied');
      }
      if (decision.reason === R.NOT_AVAILABLE_FOR_ROLE) return finish(intent, { text: COPY.notForRole, actions: [SUPPORT_ACTION], fallbackReason: decision.reason }, 'denied');
      const text = intent === INTENTS.REWARDS ? COPY.rewardsUnavailable : COPY.unavailable;
      return finish(intent, { text, actions: [SUPPORT_ACTION], fallbackReason: decision.reason }, 'denied');
    }

    let data = null;
    if (plan.tool) {
      const call = proposal.toolCalls[0] ?? { name: plan.tool, params: {} };
      const result = await registry.execute(call.name, call.params, policy);
      if (!result.ok) {
        trace.toolsDenied.push(call.name);
        return fallback(result.reason === 'invalid_params' ? R.INVALID_MODEL_OUTPUT : R.TOOL_FAILED, COPY.cannotAnswer, intent);
      }
      trace.tools.push(call.name);
      data = result.data;
    }
    let part;
    try { part = RENDER[intent](data, { locale, session }); } catch { return fallback(R.TOOL_FAILED, COPY.cannotAnswer, intent); }
    return finish(intent, part);
  }

  return Object.freeze({
    handle,
    /** Call on sign-out, account switch and account deletion: drops the subject's conversation context. */
    forgetSubject: sub => contexts.forget(`u:${sub}`),
    flags: () => aiAssistantFlags(env),
  });
}
