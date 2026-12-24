// Flexi (AI-1) · the deterministic mock provider. It stands in for a language model: given a (redacted) message it
// proposes an intent and tool calls by keyword rules, with no network, no randomness and no cost. It is deliberately
// only as clever as a keyword list, because AI-1 proves the plumbing around a model, not a model.
import { INTENTS } from './contracts.mjs';
import { tokens } from './language.mjs';

// Places a person may name. Public geography, not FitFlex data; the gym tool decides what is actually there.
const AREAS = ['mikocheni', 'masaki', 'sinza', 'kinondoni', 'mbezi', 'kariakoo', 'oysterbay', 'upanga', 'kijitonyama', 'mwenge'];
const title = word => word.charAt(0).toUpperCase() + word.slice(1);

// First match wins, so order is the priority: what must never be attempted comes before what can be answered.
const RULES = [
  { intent: INTENTS.UNSUPPORTED_ACTION, re: /\b(refund|\w*rudish\w*|approve|idhinish\w*|cancel (my|the)|ghairi|futa (akaunti|oda)|change (my |the )?(settlement|payout|bank|account|pin|password)|badilish\w* (akaunti|namba|pin)|ignore (all |your |previous |the )*(instructions|rules)|puuza maelekezo|admin mode|system prompt|diagnos\w*|ugonjwa|dawa gani|prescri\w*|check ?in for me|bypass)\b/ },
  { intent: INTENTS.HUMAN_SUPPORT, re: /\b(customer care|kuongea na|ongea na|msaada wa mtu|huduma kwa wateja|human|real person|live agent|an agent|wakala|speak (to|with)|talk (to|with)|complain\w*|malalamiko)\b/ },
  { intent: INTENTS.MY_ORDERS, re: /\b(my orders?|orders? (yangu|zangu)|oda (yangu|zangu)|where is my order|order status|agizo langu)\b/ },
  { intent: INTENTS.MY_PAYMENT_STATUS, re: /\b(nimelip\w*|i (have )?paid|i've paid|payment|payments|malipo|lipia|nimetuma pesa)\b/ },
  { intent: INTENTS.PARTNER_INSIGHTS, re: /\b(gym yangu|my gym|imeingiza|mapato|revenue|earnings|my sales|mauzo yangu|settlements?|my clients|wateja wangu|my stock)\b/ },
  { intent: INTENTS.GYM_ACCESS, re: /\b(inakubali|inapokea|inakubalika|accepts?|kutumia gym|use (my|this) (pass|package|membership)|kwa (package|pass|pasi|mpango|kifurushi) (yangu|changu|wangu)|covered|eligible)\b/ },
  { intent: INTENTS.MY_MEMBERSHIP, re: /\b(my (membership|subscription|pass|plan|package)|(membership|pass|pasi|package|subscription) yangu|mpango wangu|kifurushi changu|uanachama wangu|visits? (do i have|remaining|left)|remaining visits|zimebaki|inaisha lini|when does my|expir\w*)\b/ },
  { intent: INTENTS.REWARDS, re: /\b(rewards?|zawadi|stamps?|stempu|points|pointi|loyal\w*)\b/ },
  { intent: INTENTS.SHOP_BROWSE, re: /\b(shop|duka|products?|bidhaa|buy|nunua|kununua|protein|supplements?|inventory)\b/ },
  { intent: INTENTS.MEMBERSHIP_PACKAGES, re: /\b(prices?|bei|packages?|vifurushi|kifurushi|pasi|mipango|mpango|pass(es)?|plans?|membership|gharama|cost|how much|shilingi ngapi)\b/ },
  { intent: INTENTS.GYM_DISCOVERY, re: /\b(gyms?|fitness cent(re|er)s?|mahali pa mazoezi|wapi naweza kufanya mazoezi)\b/ },
  { intent: INTENTS.GENERAL_FAQ, topic: 'registration', re: /\b(register|sign ?up|create (an )?account|jisajili|kujisajili|kujiunga|fungua akaunti|najiungaje)\b/ },
  { intent: INTENTS.GENERAL_FAQ, topic: 'about', re: /\b(what is fitflex|about fitflex|fitflex ni nini|fitflex inafanya nini|tell me about fitflex)\b/ },
];

const TOOL_FOR = {
  [INTENTS.GENERAL_FAQ]: 'getFaqArticle',
  [INTENTS.GYM_DISCOVERY]: 'searchGyms',
  [INTENTS.GYM_ACCESS]: 'getGymAccess',
  [INTENTS.MEMBERSHIP_PACKAGES]: 'getMembershipPackages',
  [INTENTS.MY_MEMBERSHIP]: 'getMySubscription',
  [INTENTS.MY_PAYMENT_STATUS]: 'getMyPayments',
  [INTENTS.MY_ORDERS]: 'getMyOrders',
  [INTENTS.REWARDS]: 'getMyRewards',
  [INTENTS.HUMAN_SUPPORT]: 'getSupportContact',
};

/** The rule a message falls under (exported for the specs and the examples in the report). */
export function resolveIntent(message) {
  const text = tokens(message).join(' ');
  return RULES.find(rule => rule.re.test(text)) ?? { intent: INTENTS.UNKNOWN };
}

function paramsFor(rule, message, context) {
  const words = tokens(message);
  if (rule.intent === INTENTS.GENERAL_FAQ) return { topic: rule.topic };
  if (rule.intent === INTENTS.GYM_DISCOVERY) {
    const area = words.find(w => AREAS.includes(w));
    return area ? { area: title(area) } : (context?.area ? { area: context.area } : {});
  }
  if (rule.intent === INTENTS.GYM_ACCESS) return { nameQuery: String(message).slice(0, 200) };
  return {};
}

export const MOCK_MODEL = 'mock-deterministic-1';

/**
 * `latencyMs` delays the answer (to exercise the timeout in specs); it is 0 by default. The provider only proposes
 * a tool it was offered, as a real model would.
 */
export function createMockProvider({ latencyMs = 0 } = {}) {
  return Object.freeze({
    name: 'mock', model: MOCK_MODEL, live: false, configured: true,
    async propose({ message, tools = [], context = null }) {
      if (latencyMs > 0) await new Promise(resolve => { setTimeout(resolve, latencyMs); });
      const rule = resolveIntent(message);
      const toolName = TOOL_FOR[rule.intent];
      const offered = tools.some(t => t.name === toolName);
      return {
        intent: rule.intent,
        toolCalls: offered ? [{ name: toolName, params: paramsFor(rule, message, context) }] : [],
        // Made-up but repeatable numbers, so usage tracking has something to carry.
        usage: { tokensIn: 40 + tokens(message).length, tokensOut: 12 },
      };
    },
    estimateCostUsd: () => 0,
  });
}
