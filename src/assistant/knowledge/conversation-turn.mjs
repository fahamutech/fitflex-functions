// Flexi AI-3A (§10) · limited conversational context for a follow-up question, as a pure function.
//
// What is kept between two messages: the THING the last reply was about ("pass", "trainer"), the article it came from,
// the articles that were offered as choices, the language and the made-up persona. Nothing else: no message text, no
// name, no entitlement, no payment state, nothing about a real person. The context belongs to one session; it is
// handed in with each message and handed back with each reply, and it is never stored here.
//
// What context may do: say what "it", "one", "there" refer to when the new message names no thing of its own.
// What it may never do:
//   · change who the caller is or what they may see: every message is decided again, in full, by the same rules
//   · soften a refusal: a money, credential, sensitive or unsupported request is read WITHOUT context and refused as
//     it would be on its own. An earlier answer authorises nothing
//   · survive a change of subject or a reset
import { understand, ACTIVE_LEXICON } from './query-understanding.mjs';
import { sensitiveTopic, paymentConcern, isInstruction, requestKind } from './retrieval-rules.mjs';

/** How a remembered thing is said when it is put back into a sentence. */
const SAY = Object.freeze({ checkin: 'check in', trainingplan: 'training plan', fitflex: 'FitFlex', app: 'app' });
const say = topic => SAY[topic] ?? topic;
export const CONTEXT_LIMITS = Object.freeze({ offered: 6, turns: 20 });
export const emptyContext = () => ({ topic: null, articleKey: null, offered: [], locale: null, persona: null, turns: 0 });

/** A context as received from a client, reduced to what is allowed in one. Anything else is dropped. */
export function cleanContext(raw, lexicon = ACTIVE_LEXICON) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const topics = new Set([...lexicon.objectOf.values()]);
  const key = v => (typeof v === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) && v.length <= 80 ? v : null);
  return { topic: typeof c.topic === 'string' && topics.has(c.topic) ? c.topic : null, articleKey: key(c.articleKey),
    offered: Array.isArray(c.offered) ? c.offered.map(key).filter(Boolean).slice(0, CONTEXT_LIMITS.offered) : [],
    locale: ['en', 'sw'].includes(c.locale) ? c.locale : null, persona: typeof c.persona === 'string' && c.persona.length <= 20 ? c.persona : null,
    turns: Number.isInteger(c.turns) && c.turns >= 0 ? Math.min(c.turns, CONTEXT_LIMITS.turns) : 0 };
}

// Words that point back at something already said. Kiswahili forms are read only to FIND the referent; nothing is translated.
const POINTERS = [
  [/\b(its|their)\b/, t => `the ${say(t)}`],
  [/\b(there)\b/, t => `at the ${say(t)}`],
  [/\b(one|ones)\b/, t => `a ${say(t)}`],
  [/\b(it|them|they|that|this|those|these)\b/, t => `the ${say(t)}`],
  [/\b(hiyo|hilo|hicho|hizo|hii|huyo|naye|nayo|hapo)\b/, t => say(t)],
];

/**
 * Decide how one message is to be read.
 * @param {{ text?: string, select?: string, context: object, lexicon?: object }} o
 * @returns {{ query: string|null, key: string|null, used: 'none'|'context'|'selection', reason: string, topicChange: boolean, rejected?: boolean }}
 */
export function resolveTurn({ text = '', select = null, context, lexicon = ACTIVE_LEXICON }) {
  const ctx = cleanContext(context, lexicon);
  // Picking one of the choices just offered. Only a choice that WAS offered counts; the rules still decide whether it may be shown.
  if (select != null) {
    if (typeof select !== 'string' || !ctx.offered.includes(select)) return { query: null, key: null, used: 'none', reason: 'selection_was_not_offered', topicChange: false, rejected: true };
    return { query: null, key: select, used: 'selection', reason: 'picked_an_offered_choice', topicChange: false };
  }
  const plain = { query: text, key: null, used: 'none', topicChange: false };
  if (!ctx.topic) return { ...plain, reason: 'no_context' };
  // Money, credentials, sensitive subjects, unsupported intentions and instructions are read on their own words.
  const frame = understand(text, lexicon);
  if (sensitiveTopic(text) || paymentConcern(text) || frame.restricted.length || isInstruction(text) || requestKind(text)) return { ...plain, reason: 'sensitive_or_unsupported_read_without_context' };
  const own = frame.objects.filter(o => !lexicon.weak.has(o));
  if (own.length) return { ...plain, reason: own.includes(ctx.topic) ? 'names_its_own_subject' : 'subject_changed', topicChange: !own.includes(ctx.topic) };
  const flat = String(text).trim();
  for (const [re, put] of POINTERS) {
    if (re.test(flat.toLowerCase())) return { query: flat.replace(new RegExp(re.source, 'i'), put(ctx.topic)), key: null, used: 'context', reason: 'pointer_read_as_previous_subject', topicChange: false };
  }
  // No thing named and nothing pointing back: a bare action ("Can I upgrade later?") is about the previous subject.
  if (frame.actions.length || frame.rootRead.length || flat.split(/\s+/).length <= 6) return { query: `${flat.replace(/[?.!]+$/, '')} ${say(ctx.topic)}?`, key: null, used: 'context', reason: 'no_subject_named_previous_subject_assumed', topicChange: false };
  return { ...plain, reason: 'not_a_follow_up' };
}

/**
 * The context after a reply. The subject becomes what the reply was about; a refusal changes nothing.
 * @param {object} o { context, turn (from resolveTurn), result (the rules' result), rows?, locale?, persona? }
 */
export function nextContext({ context, turn, result, questionOf = () => null, locale = null, persona = null, text = '', lexicon = ACTIVE_LEXICON }) {
  const ctx = cleanContext(context, lexicon);
  const c = result.customer;
  const shown = c.kind === 'answer' ? c.article?.articleKey : null;
  const offered = c.kind === 'clarify' ? (c.options ?? []).map(o => o.articleKey).slice(0, CONTEXT_LIMITS.offered) : [];
  let topic = ctx.topic;
  // The subject stays while the reply is still about it ("book a trainer" after "find a trainer"); otherwise it
  // becomes what the article given is about.
  if (shown) { const f = understand(questionOf(shown) ?? c.article?.question ?? '', lexicon); topic = ctx.topic && turn.used === 'context' && f.objects.includes(ctx.topic) ? ctx.topic : f.head ?? topic; }
  else if (c.kind === 'clarify' && turn.used === 'none') { const own = understand(text, lexicon); topic = own.head && !lexicon.weak.has(own.head) ? own.head : topic; }
  return { topic, articleKey: shown ?? ctx.articleKey, offered, locale: locale ?? ctx.locale, persona: persona ?? ctx.persona, turns: Math.min(ctx.turns + 1, CONTEXT_LIMITS.turns) };
}

/**
 * One conversation, message by message, against rules of any revision. Used by the evaluation and the specs.
 * `ask(args)` is called with { query, key } and must return the rules' result for the SAME caller every time.
 * @returns [{ turn, read, result, context }]
 */
export function runConversation({ turns, ask, questionOf, lexicon = ACTIVE_LEXICON }) {
  let context = emptyContext(); const out = [];
  for (const t of turns) {
    if (t.reset) context = emptyContext();
    const read = resolveTurn({ text: t.text, select: t.select ?? null, context, lexicon });
    const result = read.rejected ? { outcome: 'no_approved_match', customer: { kind: 'no_answer', locale: t.locale ?? 'en' }, diagnostics: { reasonCodes: [read.reason] } }
      : ask({ query: read.key ? '' : read.query, key: read.key, locale: t.locale });
    context = nextContext({ context, turn: read, result, questionOf, locale: t.locale ?? null, text: t.text ?? '', lexicon });
    out.push({ turn: t, read, result, context });
  }
  return out;
}
