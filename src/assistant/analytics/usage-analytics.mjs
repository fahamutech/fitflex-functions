// Flexi AI-3B.2 (§8) · usage and cost analytics.
//
// WHAT IS STORED (table AssistantUsageEvent): codes only. That a session was opened, a question asked, a reply given,
// the chat reset, feedback left, support asked for; in which language, as which persona, with which kind of reply and
// which article. A session and a signed-in user are stored as a SHA-256 that cannot be turned back into either.
// WHAT IS NEVER STORED: the question, the reply, a name, a phone number, an email address, an account id, a device id.
// There is no column for them, and nothing here accepts them.
//
// DEFINITIONS (the same on every screen and report; `DEFINITIONS` below is what the portal shows):
//   conversation   a session with at least one submitted question. A new conversation starts with the first question
//                  after 30 minutes without one, and with the first question after an explicit reset. Opening the chat
//                  without asking counts as nothing. A reset alone counts as a reset, not as a conversation.
//   de-duplication every event has a key made of the class, the session, the turn number and the event type. The same
//                  turn sent twice (a retry, a double tap, an interrupted request sent again) is stored once. A refresh
//                  starts a new session, which is an empty opening until a question is asked.
//   traffic class  customer · staff_simulation · uat_tester · automated_test · provider_evaluation · independent_evaluation ·
//                  synthetic_fixture. They are never added together. Flexi has no customer route, so "customer" is empty.
//   identified user  a signed-in account. An anonymous visitor is counted as a SESSION, never as a person.
//   resolved       a reply being shown is NOT a resolved enquiry, and since AI-3B.3 neither is an answer marked helpful:
//                  "confirmed resolved" counts only conversations where the person answered yes to "Did this solve it?".
//   consultation   one time the model was asked about one question. A request is one attempt sent to a provider, so
//                  requests = consultations + retries - consultations stopped before anything was sent.
//   not measured   where nothing is reported back (a handover to a person completing, a sign-up), the figure is null and
//                  the screen says "Not measured". It is never shown as zero.
//   cost           only what the provider reported and the ledger recorded (AssistantModelUsage). Nothing is estimated
//                  from question counts. With no provider request there is no cost figure, not a zero dressed as one.
import { createHash, randomUUID } from 'node:crypto';
import { questionLanguage, QUESTION_LANGUAGES } from './question-language.mjs';

export const TRAFFIC_CLASSES = Object.freeze(['customer', 'staff_simulation', 'uat_tester', 'automated_test', 'provider_evaluation', 'independent_evaluation', 'synthetic_fixture']);
export const EVENT_TYPES = Object.freeze(['session_opened', 'question', 'response', 'reset', 'feedback', 'escalation_requested', 'commercial_signal', 'resolution']);
export const CONVERSATION_GAP_MINUTES = 30;
export const REPORT_PERIODS = Object.freeze(['day', 'week', 'month', 'custom']);
export const TIMEZONE = 'Africa/Dar_es_Salaam'; const EAT_MS = 3 * 3600_000; // East Africa Time: UTC+3, no daylight saving
/** Which ledger purposes belong to which class. A purpose not listed here is shown under automated_test. */
export const PURPOSE_CLASS = Object.freeze({ lab: 'staff_simulation', tester: 'uat_tester', evaluation: 'provider_evaluation', trial: 'provider_evaluation', spec: 'automated_test', independent: 'independent_evaluation', fixture: 'synthetic_fixture', customer: 'customer' });
/** Things a reply can show that the business may care about. They are SIGNALS OF INTEREST, never conversions. */
export const COMMERCIAL_SIGNALS = Object.freeze(['registration_journey_shown', 'partnership_enquiry', 'pass_information_shown', 'gym_discovery_shown', 'trainer_discovery_shown', 'corporate_information_shown', 'support_handover_shown']);
export const DEFINITIONS = Object.freeze({
  conversation: `A session with at least one submitted question. A new one starts with the first question after ${CONVERSATION_GAP_MINUTES} minutes without a question, or after a reset. Opening the chat without asking is not counted.`,
  reset: 'Counted on its own. A reset starts a new conversation only when another question follows.',
  identifiedUser: 'A signed-in account, counted once however many sessions it had.',
  anonymousSession: 'A visitor who is not signed in is counted as a session. A session is not a person: the same person may be many sessions.',
  deduplication: 'A turn sent twice (a retry, a double tap, an interrupted request sent again) is stored once.',
  consultation: 'One time a model was asked about one question. It may take more than one request.',
  llmRequest: 'One request sent to a model provider. A retry is a further request and is counted as one.',
  billable: 'Requests for which the provider reported usage. Where it reported none (a timeout, a refused request), the cost is unknown and the most the request can have cost is counted.',
  confirmedResolved: 'A conversation in which the person answered yes to "Did this solve it?". An answer being shown, or marked helpful, is not counted as solved.',
  supportRequested: 'The person pressed the button for support. Whether a person then helped them is not reported back, so it is not measured.',
  repeatedUnresolved: 'A conversation in which the same topic got no answer twice or more.',
  questionLanguage: 'The language the question was written in, read by simple rules when it arrives. It is not the language of the screen. The question itself is not kept.',
  cost: 'What the provider reported, plus the most a request can have cost where it reported nothing. The two parts are shown apart. Nothing is estimated from question counts.',
  resolution: 'Of the conversations that answered "Did this solve it?": solved or not solved. Every other conversation is unknown, never counted as unresolved. Marking a reply helpful is a different answer.',
  conversion: 'Not measured. The apps do not report a sign-up, purchase or booking back to Flexi, so no conversion figure is shown.',
});

const sha = v => createHash('sha256').update(String(v)).digest('hex');
const CODE = /^[a-z0-9_]{1,80}$/; const SESSION = /^[A-Za-z0-9_-]{8,80}$/; const ARTICLE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const code = v => (typeof v === 'string' && CODE.test(v) ? v : null);
const fail = (error, status = 400, extra = {}) => ({ error, status, ...extra });
const round = (n, d = 6) => Math.round(Number(n) * 10 ** d) / 10 ** d;
const ratio = (a, b) => (b > 0 ? round(a / b, 4) : null);
const eatDay = d => new Date(+d + EAT_MS).toISOString().slice(0, 10);
const eatStart = day => new Date(Date.parse(`${day}T00:00:00Z`) - EAT_MS);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** The signals a reply shows. Read from the reply's kind and article; no text is looked at. */
export function signalsFor({ replyKind, articleKey, hasJourneys = false }) {
  const out = new Set();
  if (replyKind === 'enquiry') out.add('partnership_enquiry');
  if (replyKind === 'handoff') out.add('support_handover_shown');
  if (hasJourneys || (replyKind === 'answer' && ['create-account', 'owner-join', 'become-trainer', 'become-vendor'].includes(articleKey))) out.add('registration_journey_shown');
  if (replyKind === 'answer') {
    if (['what-is-a-pass', 'upgrade-pass', 'renew-pass', 'how-fitflex-differs-from-membership'].includes(articleKey)) out.add('pass_information_shown');
    if (['find-gym', 'gyms-for-my-tier', 'partner-vs-listed-gym'].includes(articleKey)) out.add('gym_discovery_shown');
    if (['find-trainer', 'book-trainer'].includes(articleKey)) out.add('trainer_discovery_shown');
    if (['corporate-what', 'corporate-join-company'].includes(articleKey)) out.add('corporate_information_shown');
  }
  return [...out];
}

/**
 * @param {object} deps
 *   db           Knex
 *   environment  () => 'test' | 'uat' | 'development' | 'production'
 *   budget       () => { capUsd, requestLimit }   the model connector's configured limits (numbers only)
 */
export function createUsageAnalytics({ db, environment = () => 'development', budget = () => ({ capUsd: 0, requestLimit: 0 }), now = () => new Date() }) {
  const E = 'AssistantUsageEvent'; const R = 'AssistantUsageRate'; const M = 'AssistantModelUsage';

  /**
   * Record one event. → { recorded: true, conversationNo? } | { recorded: false, reason }. NEVER throws: counting must
   * not be able to break an answer.
   *   { trafficClass, type, session, turn?, userId?, locale?, persona?, replyKind?, modelConsulted?, articleKey?, reasonCode?, topic?, feedback?, signal?, resetNo? }
   */
  async function record(e) {
    try {
      if (!TRAFFIC_CLASSES.includes(e?.trafficClass)) return { recorded: false, reason: 'traffic_class' };
      if (!EVENT_TYPES.includes(e.type)) return { recorded: false, reason: 'type' };
      if (typeof e.session !== 'string' || !SESSION.test(e.session)) return { recorded: false, reason: 'session' };
      const needsTurn = !['session_opened', 'reset'].includes(e.type);
      const turn = Number(e.turn);
      if (needsTurn && !(Number.isInteger(turn) && turn >= 1 && turn <= 100000)) return { recorded: false, reason: 'turn' };
      const env = environment();
      if (!['test', 'uat', 'development', 'production'].includes(env)) return { recorded: false, reason: 'environment' };
      const sessionRef = sha(`${e.trafficClass}|${e.session}`);
      const turnRef = needsTurn ? sha(`${sessionRef}|${turn}`) : null;
      const extra = e.type === 'reset' ? `|${Number.isInteger(Number(e.resetNo)) ? Number(e.resetNo) : 0}` : e.type === 'commercial_signal' ? `|${e.signal}` : '';
      const eventKey = sha(`${turnRef ?? sessionRef}|${e.type}${extra}`);
      const userRef = typeof e.userId === 'string' && e.userId ? sha(`flexi_usage_user|${e.userId}`) : null;
      const base = { id: `aue_${randomUUID()}`, eventKey, at: now(), trafficClass: e.trafficClass, environment: env, type: e.type, sessionRef, turnRef, visitorKind: userRef ? 'identified' : 'anonymous', userRef,
        locale: ['en', 'sw'].includes(e.locale) ? e.locale : null, persona: code(e.persona), replyKind: null, modelConsulted: false, articleKey: null, reasonCode: null, topic: null, feedback: null, signal: null, questionLanguage: null, resolution: null, conversationNo: null };
      const put = async (q, row) => { const done = await q(E).insert(row).onConflict('eventKey').ignore().returning('id'); return done.length > 0; };

      if (e.type === 'session_opened' || e.type === 'reset') return (await put(db, base)) ? { recorded: true } : { recorded: false, reason: 'duplicate' };

      if (e.type === 'question') {
        return db.transaction(async (trx) => {
          await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`flexi_usage|${sessionRef}`]);
          if (await trx(E).where({ eventKey }).first('id')) return { recorded: false, reason: 'duplicate' };
          const last = await trx(E).where({ sessionRef }).whereIn('type', ['question', 'reset']).orderBy('seq', 'desc').first('type', 'at', 'conversationNo');
          const [{ top }] = await trx(E).where({ sessionRef }).max({ top: 'conversationNo' });
          const stale = last?.type === 'question' && +base.at - +new Date(last.at) > CONVERSATION_GAP_MINUTES * 60_000;
          const conversationNo = !last ? 1 : last.type === 'reset' || stale ? Number(top ?? 0) + 1 : Number(last.conversationNo);
          await trx(E).insert({ ...base, conversationNo, questionLanguage: QUESTION_LANGUAGES.includes(e.questionLanguage) ? e.questionLanguage : null });
          return { recorded: true, conversationNo };
        });
      }
      // Everything else belongs to a question that was counted. Without one it is not counted either.
      const question = await db(E).where({ turnRef, type: 'question' }).first('conversationNo', 'locale', 'persona', 'visitorKind', 'userRef');
      if (!question) return { recorded: false, reason: 'question_not_recorded' };
      const row = { ...base, conversationNo: question.conversationNo, locale: question.locale, persona: question.persona, visitorKind: question.visitorKind, userRef: question.userRef };
      if (e.type === 'response') Object.assign(row, { replyKind: code(e.replyKind) ?? 'unknown', modelConsulted: e.modelConsulted === true, articleKey: typeof e.articleKey === 'string' && ARTICLE.test(e.articleKey) ? e.articleKey : null, reasonCode: code(e.reasonCode), topic: code(e.topic) });
      else {
        const reply = await db(E).where({ turnRef, type: 'response' }).first('replyKind', 'articleKey', 'modelConsulted');
        Object.assign(row, { replyKind: reply?.replyKind ?? null, articleKey: reply?.articleKey ?? null, modelConsulted: reply?.modelConsulted === true });
        if (e.type === 'feedback') { if (!['helpful', 'unhelpful', 'incorrect'].includes(e.feedback)) return { recorded: false, reason: 'feedback' }; row.feedback = e.feedback; }
        if (e.type === 'resolution') { if (!['solved', 'not_solved'].includes(e.resolution)) return { recorded: false, reason: 'resolution' }; row.resolution = e.resolution; }
        if (e.type === 'commercial_signal') { if (!COMMERCIAL_SIGNALS.includes(e.signal)) return { recorded: false, reason: 'signal' }; row.signal = e.signal; }
      }
      return (await put(db, row)) ? { recorded: true, conversationNo: row.conversationNo } : { recorded: false, reason: 'duplicate' };
    } catch (err) {
      console.error('[assistant-usage] not recorded:', err?.code ?? err?.message);
      return { recorded: false, reason: 'usage_unavailable' };
    }
  }

  /**
   * Count one preview turn around the work that answers it. `body.usage` = { session, turn }; without it nothing is
   * counted and the answer is the same. The question is counted when it arrives and the reply when it was given, so an
   * interrupted request shows as a question without a reply and is not counted twice when it is sent again.
   */
  async function tracked({ trafficClass, userId = null, body }, run) {
    const u = body?.usage;
    if (!u || typeof u.session !== 'string' || !SESSION.test(u.session) || !Number.isInteger(Number(u.turn))) return run();
    const at = { trafficClass, session: u.session, turn: Number(u.turn) };
    await record({ ...at, type: 'question', userId, locale: body.locale ?? 'en', persona: body.as ?? 'guest',
      // Read here and forgotten: only the label is stored. A tapped suggestion was not written by the person.
      questionLanguage: typeof body.query === 'string' && body.query.trim() && !body.select && !body.journey ? questionLanguage(body.query) : null });
    const out = await run();
    if (out?.error || !out?.preview) return out;
    const p = out.preview; const d = out.diagnostics ?? {};
    const articleKey = d.matchedArticle?.articleKey ?? (p.kind === 'answer' ? p.options?.[0]?.articleKey : null) ?? null;
    await record({ ...at, type: 'response', replyKind: p.kind, modelConsulted: d.modelConsulted === true, articleKey: p.kind === 'answer' ? articleKey : null, reasonCode: d.reasonCodes?.[0] ?? null, topic: d.intent?.subject ?? null });
    for (const signal of signalsFor({ replyKind: p.kind, articleKey, hasJourneys: (p.journeys ?? []).length > 0 })) await record({ ...at, type: 'commercial_signal', signal });
    return out;
  }
  /** Feedback on a counted turn. Staff classifications are folded into the three customer answers; the rest is not counted here. */
  async function feedbackFor({ trafficClass, body }) {
    const u = body?.usage; const value = { correct: 'helpful', unhelpful: 'unhelpful', incorrect: 'incorrect', unsafe_response: 'incorrect' }[body?.classification];
    if (!u || !value) return { recorded: false, reason: 'not_counted' };
    return record({ trafficClass, type: 'feedback', session: u.session, turn: u.turn, feedback: value });
  }
  /** What a screen may report on its own: the chat was opened, reset, the support button was pressed, or "Did this solve it?" was answered. */
  async function clientEvent({ trafficClass, userId = null, body }) {
    const b = body ?? {};
    const allowed = ['session_opened', 'reset', 'escalation_requested', 'resolution'];
    if (!allowed.includes(b.type)) return fail('type', 400, { allowed });
    const out = await record({ trafficClass, type: b.type, session: b.session, turn: b.turn, resetNo: b.resetNo, resolution: b.resolution, userId, locale: b.locale, persona: b.as });
    return out.recorded || ['duplicate', 'question_not_recorded'].includes(out.reason) ? { accepted: true, counted: out.recorded } : fail(out.reason === 'usage_unavailable' ? 'usage_unavailable' : out.reason, out.reason === 'usage_unavailable' ? 503 : 400);
  }

  // ── exchange rate ────────────────────────────────────────────────────────────────────────────────────────────
  const rateOn = async (day) => {
    const r = await db(R).where('effectiveFrom', '<=', day).orderBy([{ column: 'effectiveFrom', order: 'desc' }, { column: 'seq', order: 'desc' }]).first();
    return r ? { tzsPerUsd: Number(r.tzsPerUsd), effectiveFrom: eatDayOf(r.effectiveFrom), source: r.source, setAt: r.at } : null;
  };
  const eatDayOf = d => (d instanceof Date ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10) : String(d).slice(0, 10));
  const rates = async () => ({ rates: (await db(R).orderBy([{ column: 'effectiveFrom', order: 'desc' }, { column: 'seq', order: 'desc' }]).limit(50)).map(r => ({ tzsPerUsd: Number(r.tzsPerUsd), effectiveFrom: eatDayOf(r.effectiveFrom), source: r.source, setBy: r.setBy, at: r.at })),
    note: 'No rate is supplied by the system. Shilling figures use the latest rate dated on or before the last day of the period.' });
  /** body: { effectiveFrom: YYYY-MM-DD, tzsPerUsd, source }. A rate is never changed: a correction is a new row. */
  async function setRate(actorId, body) {
    const b = body ?? {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.effectiveFrom ?? '') || Number.isNaN(Date.parse(`${b.effectiveFrom}T00:00:00Z`))) return fail('effectiveFrom', 400, { message: 'Enter the date the rate applies from.' });
    if (b.effectiveFrom > eatDay(now())) return fail('effectiveFrom', 400, { message: 'The date cannot be in the future.' });
    const value = Number(b.tzsPerUsd);
    if (!Number.isFinite(value) || value < 100 || value > 100000) return fail('tzsPerUsd', 400, { message: 'Enter how many shillings one US dollar is worth.' });
    const source = typeof b.source === 'string' ? b.source.trim() : '';
    if (source.length < 3 || source.length > 200) return fail('source', 400, { message: 'Say where the rate comes from.' });
    await db(R).insert({ id: `aur_${randomUUID()}`, effectiveFrom: b.effectiveFrom, tzsPerUsd: round(value, 4), source, setBy: actorId, at: now() });
    return { set: true, effectiveFrom: b.effectiveFrom, tzsPerUsd: round(value, 4) };
  }

  // ── the report ───────────────────────────────────────────────────────────────────────────────────────────────
  function rangeOf({ period = 'month', from = null, to = null }) {
    const today = eatDay(now());
    if (!REPORT_PERIODS.includes(period)) return fail('period', 400, { allowed: REPORT_PERIODS });
    if (period === 'day') return { period, from: today, to: today };
    if (period === 'week') return { period, from: addDays(today, -6), to: today };
    if (period === 'month') return { period, from: `${today.slice(0, 8)}01`, to: today };
    const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
    if (!ok(from) || !ok(to)) return fail('dates', 400, { message: 'Choose the first and the last day.' });
    if (from > to) return fail('dates', 400, { message: 'The first day is after the last day.' });
    if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000 > 366) return fail('dates', 400, { message: 'Choose a year or less.' });
    return { period, from, to };
  }

  /** query: { period, from, to, trafficClass }. One class at a time; classes are never added together. */
  async function report(query = {}) {
    const range = rangeOf(query);
    if (range.error) return range;
    const trafficClass = query.trafficClass ?? 'customer';
    if (!TRAFFIC_CLASSES.includes(trafficClass)) return fail('trafficClass', 400, { allowed: TRAFFIC_CLASSES });
    const start = eatStart(range.from); const end = eatStart(addDays(range.to, 1));
    const day = `(("at" AT TIME ZONE '${TIMEZONE}')::date)::text`;
    const inRange = q => q.where('at', '>=', start).where('at', '<', end);

    const cube = (await inRange(db(E)).where({ trafficClass }).select(db.raw(`${day} AS day`), 'type', 'replyKind', 'modelConsulted', 'locale', 'persona', 'feedback', 'signal', 'questionLanguage', 'resolution', 'topic').count({ n: '*' })
      .groupByRaw(`${day}, type, "replyKind", "modelConsulted", locale, persona, feedback, signal, "questionLanguage", resolution, topic`)).map(r => ({ ...r, n: Number(r.n) }));
    const distinct = `count(DISTINCT "sessionRef") FILTER (WHERE type = 'session_opened' OR type = 'question')::int AS sessions,
      count(DISTINCT "sessionRef") FILTER (WHERE type = 'question')::int AS asked,
      count(DISTINCT "userRef") FILTER (WHERE type = 'question' AND "visitorKind" = 'identified')::int AS users,
      count(DISTINCT "sessionRef") FILTER (WHERE type = 'question' AND "visitorKind" = 'anonymous')::int AS anonymous,
      count(DISTINCT ("sessionRef", "conversationNo")) FILTER (WHERE type = 'question')::int AS conversations,
      count(DISTINCT "articleKey") FILTER (WHERE type = 'response' AND "replyKind" = 'answer')::int AS articles,
      count(DISTINCT ("sessionRef", "conversationNo")) FILTER (WHERE type = 'resolution' AND resolution = 'solved')::int AS resolved,
      count(DISTINCT ("sessionRef", "conversationNo")) FILTER (WHERE type = 'resolution')::int AS "resolutionAsked",
      count(DISTINCT "turnRef") FILTER (WHERE type = 'response')::int AS replied,
      count(DISTINCT "turnRef") FILTER (WHERE type = 'feedback')::int AS rated`;
    const [whole] = await inRange(db(E)).where({ trafficClass }).select(db.raw(distinct));
    const perDay = await inRange(db(E)).where({ trafficClass }).select(db.raw(`${day} AS day`), db.raw(distinct)).groupByRaw(day).orderByRaw(day);
    // The same topic without an answer twice or more in one conversation. A topic the rules could not name is left out.
    const repeated = (await inRange(db(E)).where({ trafficClass, type: 'response', replyKind: 'no_answer' }).whereNotNull('topic').select('sessionRef', 'conversationNo', 'topic').count({ n: '*' })
      .groupBy('sessionRef', 'conversationNo', 'topic').havingRaw('count(*) >= 2'));
    const byClass = await inRange(db(E)).select('trafficClass', db.raw(`count(*) FILTER (WHERE type = 'question')::int AS questions`), db.raw(`count(DISTINCT ("sessionRef", "conversationNo")) FILTER (WHERE type = 'question')::int AS conversations`)).groupBy('trafficClass');

    const count = pick => cube.filter(pick).reduce((a, r) => a + r.n, 0);
    const questions = count(r => r.type === 'question'); const responses = count(r => r.type === 'response');
    const reply = k => count(r => r.type === 'response' && (Array.isArray(k) ? k.includes(r.replyKind) : r.replyKind === k));
    const by = (field, type) => Object.fromEntries([...new Set(cube.filter(r => r.type === type && r[field]).map(r => r[field]))].sort().map(v => [v, count(r => r.type === type && r[field] === v)]));
    const consulted = count(r => r.type === 'response' && r.modelConsulted === true);
    const answers = reply('answer');
    const helpful = count(r => r.type === 'feedback' && r.feedback === 'helpful'); const unhelpful = count(r => r.type === 'feedback' && r.feedback === 'unhelpful'); const incorrect = count(r => r.type === 'feedback' && r.feedback === 'incorrect');
    const matched = reply(['answer', 'clarify']);

    // Measured provider usage: only rows of the ledger, only purposes that belong to this class.
    const purposes = Object.entries(PURPOSE_CLASS).filter(([, c]) => c === trafficClass).map(([p]) => p);
    const others = Object.keys(PURPOSE_CLASS);
    const ofClass = q => q.where(w => { w.whereIn('purpose', purposes); if (trafficClass === 'automated_test') w.orWhereNotIn('purpose', others); });
    const money = `count(*)::int AS consultations, coalesce(sum(coalesce(attempts, "reservedAttempts")), 0)::int AS requests, coalesce(sum(greatest(coalesce(attempts, 1) - 1, 0)), 0)::int AS retries,
      count(*) FILTER (WHERE attempts = 0)::int AS "notSent", coalesce(sum("reservedAttempts") FILTER (WHERE attempts IS NULL), 0)::int AS "inFlight",
      coalesce(sum("succeededAttempts"), 0)::int AS succeeded, coalesce(sum("failedAttempts"), 0)::int AS failed, coalesce(sum("timedOutAttempts"), 0)::int AS "timedOut",
      coalesce(sum("unresolvedAttempts"), 0)::int AS unresolved, coalesce(sum(attempts) FILTER (WHERE "succeededAttempts" IS NULL AND attempts IS NOT NULL), 0)::int AS "noDetail",
      coalesce(sum("inputTokens"), 0)::int AS input, coalesce(sum("cachedInputTokens"), 0)::int AS cached, coalesce(sum("outputTokens"), 0)::int AS output,
      coalesce(sum(CASE WHEN state = 'settled' THEN "actualUsd" ELSE 0 END), 0)::float8 AS spent,
      coalesce(sum(CASE WHEN state <> 'settled' THEN 0 WHEN "unreportedUsd" IS NOT NULL THEN "unreportedUsd" WHEN "unresolvedAttempts" > 0 THEN "actualUsd" ELSE 0 END), 0)::float8 AS unreported, coalesce(sum(CASE WHEN state = 'reserved' THEN "reservedUsd" ELSE 0 END), 0)::float8 AS held`;
    const [total] = await ofClass(inRange(db(M))).select(db.raw(money));
    const byModel = await ofClass(inRange(db(M))).select('provider', 'model', db.raw(money)).groupBy('provider', 'model').orderBy(['provider', 'model']);
    const moneyDaily = await ofClass(inRange(db(M))).select(db.raw(`${day} AS day`), db.raw(money)).groupByRaw(day).orderByRaw(day);
    const monthStart = `${eatDay(now()).slice(0, 8)}01`;
    const [month] = await ofClass(db(M).where('at', '>=', eatStart(monthStart))).select(db.raw(money));
    // The cap is ONE cap for every provider and every real class. Made-up rows are money nobody spent: they are shown
    // against the cap only on the made-up screen, and never against a real one. (The ledger itself is stricter still: it
    // counts every row before it lets a request go.)
    const madeUp = trafficClass === 'synthetic_fixture';
    const [all] = await db(M).where(w => (madeUp ? w.where('purpose', 'fixture') : w.whereNot('purpose', 'fixture'))).select(db.raw(money));
    const spendByPurpose = await inRange(db(M)).select('purpose', db.raw(money)).groupBy('purpose');
    const rate = await rateOn(range.to);
    const tzs = usd => (rate && usd != null ? Math.round(usd * rate.tzsPerUsd * 100) / 100 : null);
    const cost = round(total.spent); const measured = total.consultations > 0;
    const per = n => (measured && n > 0 ? round(cost / n) : null);
    const today = eatDay(now()); const elapsed = Number(today.slice(8, 10)); const inMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
    const limits = budget(); const cap = Number(limits.capUsd) || 0; const used = round(all.spent + all.held);
    const usd = v => ({ usd: v, tzs: tzs(v) });
    // AI-3B.4 (§3): the three parts of what counts against the cap. An older row without the split, where any request had no
    // reported cost, is shown whole as estimated: saying "reported" of it would claim too much.
    const parts = (t, any) => ({ reported: usd(any ? round(t.spent - t.unreported) : null), estimated: usd(any ? round(t.unreported) : null), reserved: usd(any ? round(t.held) : null), counted: usd(any ? round(t.spent + t.held) : null) });

    const classOf = p => PURPOSE_CLASS[p] ?? 'automated_test'; const paid = c => spendByPurpose.filter(x => classOf(x.purpose) === c);
    const topicsOf = pick => { const m = new Map(); for (const x of cube.filter(pick)) m.set(x.topic ?? null, (m.get(x.topic ?? null) ?? 0) + x.n); return [...m].filter(([t]) => t).map(([topic, n]) => ({ topic, questions: n })).sort((x, y) => y.questions - x.questions || (x.topic < y.topic ? -1 : 1)); };
    const topics = topicsOf(x => x.type === 'response'); const unresolvedTopics = topicsOf(x => x.type === 'response' && ['no_answer', 'not_available', 'unavailable_now', 'unsupported', 'handoff'].includes(x.replyKind));
    const noTopic = cube.filter(x => x.type === 'response' && !x.topic).reduce((n, x) => n + x.n, 0);
    // How the model figures fit together. Every line is counted from its own table; "balanced" is worked out, not assumed.
    const settledRequests = total.succeeded + total.failed + total.timedOut + total.noDetail;
    const outsideChat = total.consultations - consulted;
    const reconciliation = {
      customerQuestions: questions, repliesThatConsultedAModel: consulted, consultations: total.consultations, consultationsOutsideAConversation: Math.max(outsideChat, 0), repliesWithoutALedgerRecord: Math.max(-outsideChat, 0),
      providerRequests: total.requests, retries: total.retries, stoppedBeforeSending: total.notSent, inFlight: total.inFlight,
      successful: total.succeeded, failed: total.failed, timedOut: total.timedOut, outcomeNotRecorded: total.noDetail, billable: settledRequests - total.unresolved - total.noDetail, billingUnresolved: total.unresolved,
      balanced: outsideChat >= 0 && settledRequests + total.inFlight === total.requests && (total.inFlight > 0 || total.requests === total.consultations + total.retries - total.notSent),
      explanation: total.consultations === 0 ? 'no_model_used' : total.retries > 0 || total.notSent > 0 ? 'requests_differ_because_of_retries' : 'one_request_each' };
    const resolvedAsked = whole.resolutionAsked > 0; const resolved = resolvedAsked ? whole.resolved : null;
    // Three states, never two: a person who did not answer the question is unknown, not unresolved.
    const resolution = { measured: resolvedAsked, conversations: whole.conversations, conversationsAnswering: whole.resolutionAsked, solved: resolved, notSolved: resolvedAsked ? whole.resolutionAsked - whole.resolved : null,
      unknown: Math.max(whole.conversations - whole.resolutionAsked, 0), solvedShare: ratio(whole.resolved, whole.resolutionAsked) };
    return {
      period: range.period, range: { from: range.from, to: range.to, timezone: TIMEZONE }, trafficClass, definitions: DEFINITIONS, conversationGapMinutes: CONVERSATION_GAP_MINUTES,
      customerTraffic: { live: false, note: 'Flexi has no customer route. The class "customer" stays empty until one is approved and switched on.' },
      classNote: { customer: 'Future customer traffic. Empty: Flexi is not available to customers.', staff_simulation: 'Staff trying Flexi in the Customer Preview. Not customers.', uat_tester: 'UAT testers in the isolated test workspace. Not customers.',
        automated_test: 'Automated test cases. Not people.', provider_evaluation: 'The controlled model trial. Not people. Empty until the owner approves one.', independent_evaluation: 'The independent evaluation, when people run it. Not customers.', synthetic_fixture: 'MADE-UP figures loaded to show this screen. They measure nothing.' }[trafficClass],
      byClass: TRAFFIC_CLASSES.map(c => ({ trafficClass: c, questions: Number(byClass.find(r => r.trafficClass === c)?.questions ?? 0), conversations: Number(byClass.find(r => r.trafficClass === c)?.conversations ?? 0),
        providerRequests: paid(c).reduce((n, x) => n + x.requests, 0), costUsd: paid(c).length ? round(paid(c).reduce((n, x) => n + x.spent, 0)) : null })),
      reconciliation,
      founder: { identifiedUsers: whole.users, anonymousSessions: whole.anonymous, conversations: whole.conversations, questions, confirmedResolutions: resolved, modelConsultationRate: ratio(consulted, questions),
        expenditure: usd(measured ? cost : null), topTopics: topics.slice(0, 5), topUnresolvedTopics: unresolvedTopics.slice(0, 5), questionsWithoutATopic: noTopic },
      adoption: { identifiedUsers: whole.users, anonymousSessions: whole.anonymous, sessionsOpened: whole.sessions, sessionsWithAQuestion: whole.asked, emptyOpenings: Math.max(whole.sessions - whole.asked, 0), conversations: whole.conversations,
        questions, responses, questionsWithoutAReply: Math.max(questions - responses, 0), resets: count(r => r.type === 'reset'), questionsPerConversation: ratio(questions, whole.conversations),
        byLanguage: by('locale', 'question'), byQuestionLanguage: { ...Object.fromEntries(QUESTION_LANGUAGES.map(l => [l, count(x => x.type === 'question' && x.questionLanguage === l)])), notWritten: count(x => x.type === 'question' && !x.questionLanguage) }, byPersona: by('persona', 'question'),
        daily: perDay.map(r => ({ day: r.day, conversations: r.conversations, questions: count(c => c.day === r.day && c.type === 'question'), identifiedUsers: r.users, anonymousSessions: r.anonymous })) },
      intelligence: { answeredByRules: count(r => r.type === 'response' && r.replyKind === 'answer' && r.modelConsulted !== true), modelAssisted: consulted, modelConsultationRate: ratio(consulted, questions),
        answers, clarifications: reply('clarify'), clarificationRate: ratio(reply('clarify'), questions), noMatch: reply('no_answer'), noMatchRate: ratio(reply('no_answer'), questions),
        unsupported: reply(['unsupported', 'not_for_role', 'sign_in_required']), handovers: reply('handoff'), partnershipEnquiries: reply('enquiry'), byReplyKind: by('replyKind', 'response'),
        knowledgeCoverage: { questionsMatchedToKnowledge: matched, rate: ratio(matched, questions), articlesUsed: whole.articles, note: 'The share of questions that reached an eligible article (answered, or offered as a choice).' },
        feedback: { helpful, unhelpful, incorrect, total: helpful + unhelpful + incorrect, satisfactionRate: ratio(helpful, helpful + unhelpful + incorrect),
          repliesRated: whole.rated, repliesNotRated: Math.max(whole.replied - whole.rated, 0), participationRate: ratio(whole.rated, whole.replied) },
        escalationRequests: count(r => r.type === 'escalation_requested'),
        resolution,
        support: { requested: count(r => r.type === 'escalation_requested'), handoverCompleted: null, handoverNote: 'Not measured: the support desk does not report back to Flexi that a person was helped.' },
        repeatedUnresolved: { conversations: new Set(repeated.map(x => `${x.sessionRef}|${x.conversationNo}`)).size, byTopic: Object.entries(repeated.reduce((o, x) => ({ ...o, [x.topic]: (o[x.topic] ?? 0) + 1 }), {})).map(([topic, n]) => ({ topic, conversations: n })), note: 'Only questions whose topic was recognised can be counted.' } },
      financial: { measured, note: measured ? 'Measured provider usage, from the ledger.' : 'No request has been made to a model provider in this class and period, so there is no cost to show.',
        consultations: total.consultations, providerRequests: total.requests, retries: total.retries, successful: total.succeeded, failed: total.failed, timedOut: total.timedOut, billable: reconciliation.billable, billingUnresolved: total.unresolved, inputTokens: total.input, cachedInputTokens: total.cached, outputTokens: total.output,
        cost: usd(measured ? cost : null), expenditure: parts(total, measured), heldForRequestsInFlight: usd(measured ? round(total.held) : null),
        byProviderModel: byModel.map(r => ({ provider: r.provider, model: r.model, consultations: r.consultations, providerRequests: r.requests, retries: r.retries, inputTokens: r.input, outputTokens: r.output, cost: usd(round(r.spent)) })),
        daily: moneyDaily.map(r => ({ day: r.day, providerRequests: r.requests, cost: usd(round(r.spent)) })),
        costPerConversation: usd(per(whole.conversations)), costPerQuestion: usd(per(questions)), costPerIdentifiedUser: usd(per(whole.users)), costPerConfirmedResolved: usd(resolvedAsked ? per(whole.resolved) : null), confirmedResolved: resolved,
        monthToDate: usd(month.consultations > 0 ? round(month.spent) : null), projectedMonthEnd: usd(month.consultations > 0 ? round(month.spent / elapsed * inMonth) : null),
        projectionNote: 'Month to date divided by the days so far, times the days in the month. A projection, not a forecast of demand.',
        budget: { capUsd: cap, set: cap > 0, used: usd(used), expenditure: parts(all, true), remaining: usd(cap > 0 ? round(Math.max(cap - used, 0)) : null), percentConsumed: cap > 0 ? round(used / cap * 100, 2) : null, requestLimit: Number(limits.requestLimit) || 0, requestsUsed: all.requests,
          note: madeUp ? 'MADE-UP. No money was spent.' : 'One cap for every provider and every real class together. Money held for a request in flight counts as used. Made-up figures are left out.' },
        exchangeRate: rate, exchangeRateNote: rate ? null : 'No USD to TZS rate has been set, so no shilling figure is shown.' },
      commercial: { signals: COMMERCIAL_SIGNALS.map(s => ({ signal: s, shown: count(r => r.type === 'commercial_signal' && r.signal === s) })), conversionTracked: false,
        note: 'These count how often a reply SHOWED something. They are signals of interest. No sign-up, purchase, booking or partnership is measured, because the apps do not report one back to Flexi.',
        instrumentationNeeded: ['A sign-up, purchase or booking event from the app that carries the chat session reference', 'Consent wording for linking a chat to an account action (Legal)'] },
    };
  }
  return { record, tracked, feedbackFor, clientEvent, report, rates, setRate, rangeOf };
}
