// Flexi AI-3B.2 (§7) · the knowledge tester: a restricted account for the isolated, non-production UAT.
//
// A tester signs in with the existing UAT test sign-in (src/services/uat-sign-in-service.mjs: a one-time link, a
// session of at most 8 hours, only on a backend that runs as UAT). The account is made up (uat_kb_tester[_tag],
// a reserved @example.test address) and holds exactly ONE permission, `knowledge_test`.
//
// `knowledge_test` is deliberately NOT one of the knowledge permissions (KNOWLEDGE_SCOPES). So for a tester:
//   - every staff route of the knowledge base, the review workspace, the translation workspace, the model status and
//     the model lab answers 403 at the route guard, and again 403 inside each service (which asks for a stored
//     knowledge permission the tester does not hold);
//   - the portal cannot grant it: it is not in the portal's permission catalogue. Only the UAT operator script does.
// What a tester CAN do is only what this file offers, through its own routes (functions/assistant-knowledge-tester.mjs):
//   see the workspace · open the customer preview · choose a synthetic persona · ask a question · leave feedback ·
//   list and open the scenarios assigned to them · record a result with evidence · report a defect · see their own work.
//
// How it reaches the preview without holding a staff permission: the three workspace services are built a second
// time for this file alone (bootstrap/services.mjs, "tester-scoped"), with a permission reader that answers only for
// a verified tester account. Nothing else holds those instances, and this file calls seven of their methods.
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { uatSignInAvailable } from '../../services/uat-sign-in-service.mjs';
import { SIMULATED_CALLERS } from './knowledge-admin-service.mjs';
import { KB_LOCALES } from './knowledge-rules.mjs';

const load = createRequire(import.meta.url);
const REGISTER = load('../planning/review-register.json');
const ITEMS = new Map(REGISTER.items.map(i => [i.id, i]));

export const KNOWLEDGE_TEST_SCOPE = 'knowledge_test';
/** uat_kb_tester, or one per person: uat_kb_tester_t1. */
export const KB_TESTER_ACCOUNT = /^uat_kb_tester(_[a-z0-9]{1,12})?$/;
export const TESTER_SCENARIO_TYPES = Object.freeze(['internal_uat', 'extended_uat']);
export const TESTER_MODES = Object.freeze(['draft', 'proposed_language', 'approved']);
export const TESTER_RESULTS = Object.freeze(['pass', 'fail', 'blocked', 'retest_required']);
export const DEFECT_SEVERITIES = Object.freeze(['blocker', 'major', 'minor', 'wording']);
/** What the inner, tester-scoped services are told a verified tester holds. Never stored, never in a session. */
export const TESTER_DELEGATION = Object.freeze({ preview: Object.freeze(['knowledge_author']), results: Object.freeze(['knowledge_author', 'knowledge_review']) });
export const TESTER_MAY = Object.freeze(['open_test_workspace', 'open_customer_preview', 'choose_synthetic_persona', 'ask_test_questions', 'submit_response_feedback', 'run_assigned_scenarios', 'record_results_and_evidence', 'report_defects']);
export const TESTER_MAY_NOT = Object.freeze(['approve_or_publish_knowledge', 'approve_translations', 'change_product_availability', 'change_system_configuration', 'access_real_customer_records', 'view_provider_credentials',
  'activate_the_ai_connector', 'start_paid_provider_requests', 'view_other_administrative_modules']);

const N = 'AssistantReviewNote'; const D = 'AssistantReviewDecision'; const X = 'AssistantUatDefect';
const fail = (error, status = 400, extra = {}) => ({ error, status, ...extra });
const text = (v, max) => (typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : null);

/** A made-up tester account, active, holding `knowledge_test` and NOTHING else. */
export const isKnowledgeTester = u => !!u && KB_TESTER_ACCOUNT.test(u.id) && u.userType === 'admin' && u.portalUser === true && u.accountStatus === 'active'
  && String(u.email ?? '').endsWith('@example.test') && Array.isArray(u.aclPermissions) && u.aclPermissions.length === 1 && u.aclPermissions[0] === KNOWLEDGE_TEST_SCOPE;

/** The permission reader of the tester-scoped services: answers only for a verified tester account. */
export const delegatedReader = (readAccount, granted) => async (id) => { try { return isKnowledgeTester(await readAccount(id)) ? [...granted] : []; } catch { return []; } };

/**
 * @param {object} deps
 *   db           Knex
 *   readAccount  async (id) => the stored User row
 *   work, lab, ai3b   the TESTER-SCOPED workspace services (see the note at the top)
 *   usage        the usage analytics service (optional): a tester's questions are counted in the class "uat_tester"
 */
export function createKnowledgeTesterService({ db, readAccount, work, lab, ai3b, usage = null, env = process.env, now = () => new Date() }) {
  async function asTester(user, fn) {
    if (!uatSignInAvailable(env)) return fail('not_found', 404);
    const id = typeof user?.sub === 'string' && user.sub ? user.sub : null;
    if (!id) return fail('not_signed_in', 401);
    let account = null;
    try { account = await readAccount(id); } catch { account = null; }
    if (!isKnowledgeTester(account)) return fail('knowledge_tester_required', 403);
    return fn({ id, name: account.displayName ?? id });
  }
  /** The scenarios assigned to this tester: the latest assignment of each UAT scenario names this account. */
  async function assignedIds(actor) {
    const rows = await db(N).where({ kind: 'assignment' }).orderBy('seq', 'asc').select('itemId', 'assigneeActorId');
    const last = new Map(rows.map(r => [r.itemId, r.assigneeActorId]));
    return new Set([...last].filter(([itemId, who]) => who === actor.id && TESTER_SCENARIO_TYPES.includes(ITEMS.get(itemId)?.type)).map(([itemId]) => itemId));
  }
  const scenarioView = i => ({ id: i.id, type: i.type, title: i.title, area: i.area ?? null, persona: i.persona ?? null, language: i.language ?? null, mode: i.mode ?? 'draft',
    ask: i.ask ?? null, turns: i.turns ?? null, steps: i.steps ?? null, expected: i.expected ?? null, evidenceRequired: i.evidenceRequired ?? null });
  const environmentName = () => { try { return `uat:${decodeURIComponent(new URL(env.DATABASE_URL ?? '').pathname.replace(/^\//, '')) || 'unknown'}`; } catch { return 'uat'; } };

  const me = user => asTester(user, async actor => ({
    role: 'knowledge_tester', account: actor.id, name: actor.name, environment: 'uat', data: 'synthetic', may: TESTER_MAY, mayNot: TESTER_MAY_NOT,
    personas: Object.keys(SIMULATED_CALLERS), modes: TESTER_MODES, locales: KB_LOCALES, assignedScenarios: (await assignedIds(actor)).size,
    note: 'Test workspace on made-up data. Nothing here reaches a customer, approves knowledge or contacts a model provider.',
  }));

  const preview = user => asTester(user, async () => {
    const out = await ai3b.previewCustomer(user);
    if (out?.error) return out;
    const { lab: _lab, ...rest } = out; // the comparison lab's settings are not a tester's business
    return { ...rest, modes: TESTER_MODES, labels: Object.fromEntries(TESTER_MODES.map(m => [m, out.labels?.[m] ?? m])), tester: true };
  });

  /** body: what the staff preview takes ({ query | select | journey, context, locale, as, mode }) plus usage: { session, turn }. */
  const message = (user, body) => asTester(user, async (actor) => {
    const b = body ?? {};
    const mode = b.mode ?? 'draft';
    if (!TESTER_MODES.includes(mode)) return fail('mode', 400, { allowed: TESTER_MODES });
    if (b.as != null && !Object.hasOwn(SIMULATED_CALLERS, b.as)) return fail('as', 400, { allowed: Object.keys(SIMULATED_CALLERS) });
    const run = async () => {
      const out = await lab.converse(user, { query: b.query, select: b.select, journey: b.journey, context: b.context, reset: b.reset, locale: b.locale, as: b.as, mode });
      if (out?.error) return out;
      const d = out.diagnostics ?? {};
      // A tester sees what a customer would, and just enough to describe a result: which article, which reason.
      return { mode: out.mode, label: out.label, staffOnly: true, preview: out.preview, context: out.context,
        diagnostics: { matchedArticle: d.matchedArticle ? { articleKey: d.matchedArticle.articleKey } : null, reasonCodes: d.reasonCodes ?? [], intent: { actions: d.intent?.actions ?? [], subject: d.intent?.subject ?? null }, withheldBecause: d.withheldBecause ?? [], responseMs: d.responseMs ?? null } };
    };
    return usage ? usage.tracked({ trafficClass: 'uat_tester', userId: actor.id, body: b }, run) : run();
  });

  /** What the preview reports on its own (opened, reset, support pressed, "Did this solve it?"). Always the class "uat_tester". */
  const event = (user, body) => asTester(user, async actor => (usage ? usage.clientEvent({ trafficClass: 'uat_tester', userId: actor.id, body: body ?? {} }) : { recorded: false, reason: 'usage_not_available' }));

  const feedback = (user, body) => asTester(user, async (actor) => {
    const b = body ?? {};
    if (!TESTER_MODES.includes(b.mode)) return fail('mode', 400, { allowed: TESTER_MODES });
    if (b.scenarioId != null && !(await assignedIds(actor)).has(b.scenarioId)) return fail('scenario_not_assigned', 403);
    const out = await work.feedback(user, { ...b, keepQuestion: b.keepQuestion === true });
    if (!out?.error && usage) await usage.feedbackFor({ trafficClass: 'uat_tester', body: b });
    return out;
  });

  const scenarios = user => asTester(user, async (actor) => {
    const mine = await assignedIds(actor);
    const listed = await work.listItems(user, {});
    if (listed?.error) return listed;
    const state = new Map(listed.items.map(i => [i.id, i]));
    const items = [...mine].sort().map((id) => { const s = state.get(id); return { ...scenarioView(ITEMS.get(id)), state: s?.state ?? 'pending', lastResultAt: s?.lastDecision?.at ?? null }; });
    return { items, total: items.length, notTested: items.filter(i => i.state === 'pending').length, passed: items.filter(i => i.state === 'pass').length, failed: items.filter(i => i.state === 'fail').length,
      blocked: items.filter(i => i.state === 'blocked').length, retestRequired: items.filter(i => i.state === 'retest_required').length,
      note: 'A scenario counts as tested only when a person has run it and recorded what happened.' };
  });

  const scenario = (user, id) => asTester(user, async (actor) => {
    if (!(await assignedIds(actor)).has(id)) return fail('scenario_not_assigned', ITEMS.has(id) ? 403 : 404);
    const rows = await db(D).where({ itemId: id, actorId: actor.id }).orderBy('seq', 'desc').select('id', 'decision', 'reason', 'details', 'at');
    return { scenario: scenarioView(ITEMS.get(id)), myResults: rows.map(r => ({ ...r, details: typeof r.details === 'string' ? JSON.parse(r.details) : r.details })) };
  });

  /** body: { result: pass|fail|blocked|retest_required, whatHappened, evidence?, persona?, device?, defectReference? } */
  const record = (user, id, body) => asTester(user, async (actor) => {
    if (!(await assignedIds(actor)).has(id)) return fail('scenario_not_assigned', ITEMS.has(id) ? 403 : 404);
    const b = body ?? {};
    if (!TESTER_RESULTS.includes(b.result)) return fail('result', 400, { allowed: TESTER_RESULTS });
    const item = ITEMS.get(id);
    // Who, where and when are taken from the session and the clock, never from what the tester typed.
    const details = { environment: environmentName(), tester: actor.name, performedOn: now().toISOString().slice(0, 10), persona: text(b.persona, 80) ?? item.persona ?? null,
      actualResult: text(b.whatHappened, 500), evidence: [text(b.evidence, 400), text(b.device, 80) ? `Device: ${text(b.device, 80)}` : null].filter(Boolean).join(' · ') || null, defectReference: text(b.defectReference, 40) };
    if (b.result === 'fail' && details.defectReference && !(await db(X).where({ reference: details.defectReference, reportedBy: actor.id }).first())) return fail('defectReference', 400, { message: 'Report the defect first, then give its reference.' });
    const out = await work.decide(user, id, { decision: b.result, reason: text(b.whatHappened, 2000) ?? '', details });
    return out?.error ? out : { recorded: true, id: out.id, scenarioId: id, result: b.result, at: out.at, approvedNothing: true };
  });

  /** body: { summary, severity, scenarioId?, steps?, expected?, actual?, evidence?, locale?, persona?, mode?, replyKind?, matchedArticleKey?, device? } */
  const reportDefect = (user, body) => asTester(user, async (actor) => {
    const b = body ?? {};
    const summary = text(b.summary, 300);
    if (!summary || summary.length < 5) return fail('summary', 400, { message: 'Say in a sentence what went wrong.' });
    if (!DEFECT_SEVERITIES.includes(b.severity)) return fail('severity', 400, { allowed: DEFECT_SEVERITIES });
    if (b.scenarioId != null && !(await assignedIds(actor)).has(b.scenarioId)) return fail('scenario_not_assigned', 403);
    if (b.locale != null && !KB_LOCALES.includes(b.locale)) return fail('locale');
    return db.transaction(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(\'flexi_uat_defect_reference\'))');
      const [{ n }] = await trx(X).count({ n: '*' });
      const row = { id: `uatd_${randomUUID()}`, reference: `FLX-UAT-${String(Number(n) + 1).padStart(4, '0')}`, at: now(), reportedBy: actor.id, reporterKind: 'tester', scenarioId: b.scenarioId ?? null, severity: b.severity, summary,
        steps: text(b.steps, 2000), expected: text(b.expected, 1000), actual: text(b.actual, 1000), evidence: text(b.evidence, 400), locale: b.locale ?? null, persona: text(b.persona, 40), mode: TESTER_MODES.includes(b.mode) ? b.mode : null,
        replyKind: text(b.replyKind, 40), matchedArticleKey: text(b.matchedArticleKey, 80), device: text(b.device, 80), status: 'open' };
      await trx(X).insert(row);
      return { reported: true, reference: row.reference, status: 'open' };
    });
  });

  const mine = user => asTester(user, async (actor) => {
    const results = await db(D).where({ actorId: actor.id }).orderBy('seq', 'desc').limit(200).select('itemId', 'decision', 'at');
    const defects = await db(X).where({ reportedBy: actor.id }).orderBy('seq', 'desc').limit(200).select('reference', 'scenarioId', 'severity', 'summary', 'status', 'at');
    return { results: results.map(r => ({ scenarioId: r.itemId, result: r.decision, at: r.at })), defects };
  });

  /** For staff (the route checks a knowledge permission first): every reported defect. Codes and the reporter's words only. */
  const allDefects = async () => ({ defects: await db(X).orderBy('seq', 'desc').limit(500).select('reference', 'at', 'reportedBy', 'reporterKind', 'scenarioId', 'severity', 'summary', 'steps', 'expected', 'actual', 'evidence', 'locale', 'persona', 'mode', 'replyKind', 'matchedArticleKey', 'device', 'status') });

  return { me, preview, message, event, feedback, scenarios, scenario, record, reportDefect, mine, allDefects };
}

/** The assignment rows the operator script writes: each UAT scenario to one tester. `only`: scenario ids, or null for all. */
export function assignmentRows({ testerId, testerName, only = null, at = new Date(), by = 'uat_operator_script' }) {
  const ids = REGISTER.items.filter(i => TESTER_SCENARIO_TYPES.includes(i.type)).map(i => i.id).filter(id => !only || only.includes(id));
  return ids.map(itemId => ({ id: randomUUID(), itemId, kind: 'assignment', assignee: testerName, assigneeActorId: testerId, targetDate: null, priority: 'normal', actorId: by, at }));
}
export const TESTER_SCENARIO_IDS = Object.freeze(REGISTER.items.filter(i => TESTER_SCENARIO_TYPES.includes(i.type)).map(i => i.id));
export const scenarioSetHash = () => createHash('sha256').update(JSON.stringify(TESTER_SCENARIO_IDS)).digest('hex').slice(0, 16);
