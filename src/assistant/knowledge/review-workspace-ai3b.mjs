// Flexi AI-3B.1 · what the staff review workspace gains: the customer-facing copy of the preview in both languages,
// the reconciled translation dashboard, the engineering review of the Kiswahili drafts, and the status and the
// comparison lab of the model connector.
// Reached only through functions/assistant-knowledge-admin.mjs, behind AI_KNOWLEDGE_ADMIN (off by default), the admin
// sign-in and the existing knowledge permissions. No customer route reaches it and it reads no customer's record.
//
// THE MODEL CONNECTOR IS SHUT BY DEFAULT and AI-3B.1 sends nothing to any provider. `modelCompare` would consult a
// provider only when every switch of model-connector.mjs is set in an approved NON-production trial environment, and
// then only with a question and candidates of the one synthetic collection whose hash the owner approved. A typed
// question is never sent anywhere: the lab takes the id of a frozen engineering question, not text.
//
// WHAT NOTHING HERE DOES: approve or publish an article, a translation or a language expression; write a customer
// answer (a model can only point at an article the rules then serve with its stored wording); keep a conversation.
import { createRequire } from 'node:module';
import { KB_PERMISSIONS as P } from './knowledge-rules.mjs';
import { KNOWLEDGE_SCOPES, SIMULATED_CALLERS } from './knowledge-admin-service.mjs';
import { PRODUCT_REGISTER } from '../product-availability.mjs';
import { RUNTIME_CONTROL_NAMES } from '../runtime-controls.mjs';
import { compileLexicon } from './query-understanding.mjs';
import { decide } from './retrieval-rules.mjs';
import { customerReply } from './knowledge-copy.mjs';
import { JOURNEY_SETS } from './registration-intent.mjs';
import { customerUiCopy, WORDING_CATEGORIES, categoryOfKey } from '../planning/ai3b-customer-wording.mjs';
import { customerUiCopyAi3b2, PERSONA_STARTERS } from '../planning/ai3b2-customer-wording.mjs';
import { customerUiCopyAi3b3 } from '../planning/ai3b3-customer-wording.mjs';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { fixtureRow } from '../evaluation/real-draft-evaluation.mjs';
import { syntheticCollection } from '../evaluation/synthetic-evaluation-collection.mjs';
import { TRIAL_WIRE } from '../evaluation/sanitised-trial-collection.mjs';
import { trialManifest, payloadProblem } from '../evaluation/trial-manifest.mjs';
import { classify } from '../evaluation/quality-targets.mjs';
import { isCorrect } from '../evaluation/evaluation-metrics.mjs';
import { readConnectorConfig, connectorClosed, createModelConnector, PROVIDERS } from '../llm/model-connector.mjs';
import { createDbLedger } from '../llm/usage-ledger.mjs';
import { discoveryWithModel } from '../llm/controlled-discovery.mjs';
import { CONTRACT_VERSION, LIMITS } from '../llm/selection-contract.mjs';

const load = createRequire(import.meta.url);
const RESOURCE = load('./language-resource.json');
const REVIEW = load('../planning/kiswahili-review-ai3b.json');
const L = 'AssistantLanguageEntry';

const fail = (error, status = 400, extra = {}) => ({ error, status, ...extra });
const PROVIDER_NAMES = Object.freeze({ openai: 'OpenAI', anthropic: 'Anthropic' });
/** How the 409 proposed expressions divide into the separately-approved categories of AI-3B §7. */
export const EXPRESSION_CATEGORIES = Object.freeze({ phrase: 'customer_expressions', synonym: 'synonyms', root: 'intent_mappings', negator: 'intent_mappings' });
export const EXPRESSION_CATEGORY_NAMES = Object.freeze({ customer_expressions: 'Customer expressions (phrases people use)', synonyms: 'Synonyms (one word for another)', intent_mappings: 'Intent mappings (word roots and negators)' });
/** Every switch that must be set before a request could leave, in the order they are checked. Names only. */
/** The configured limits, as numbers, for the usage report. The model layer itself stays behind this file. */
export const connectorBudget = (env = process.env) => { const c = readConnectorConfig(env); return { capUsd: c.spendCapUsd, requestLimit: c.trialRequestLimit }; };
export const CONNECTOR_GATES = Object.freeze([
  ['connector_off', 'FLEXI_MODEL_CONNECTOR', 'The connector itself.'], ['kill_switch', 'FLEXI_MODEL_KILL_SWITCH', 'Emergency stop: any value but empty or "false" shuts the connector at once.'],
  ['live_inference_off', 'AI_LIVE_INFERENCE', 'The programme-wide switch for any real model call.'], ['environment_unknown', '(the deployment environment)', 'The environment must be known.'],
  ['production_is_never_a_trial_environment', '(the deployment environment)', 'Production can never be the trial environment.'], ['not_the_approved_trial_environment', 'FLEXI_MODEL_TRIAL_ENVIRONMENT', 'Must name the environment this process runs in.'],
  ['payload_not_declared_synthetic_only', 'FLEXI_MODEL_PAYLOAD', 'Must be "synthetic_only".'], ['no_approved_payload', 'FLEXI_MODEL_PAYLOAD_SHA256', 'The hash of the synthetic collection the owner approved.'],
  ['no_provider_chosen', 'FLEXI_MODEL_PROVIDER', 'openai or anthropic.'], ['no_credential', 'OPENAI_API_KEY / ANTHROPIC_API_KEY', 'Set in the trial environment\'s secret store only. Never in chat, a file or the repository.'],
  ['trial_request_limit_is_zero', 'FLEXI_MODEL_TRIAL_REQUEST_LIMIT', 'The most requests the whole trial may send.'], ['spending_cap_is_zero', 'FLEXI_MODEL_SPEND_CAP_USD', 'The combined cap in US dollars, across both providers.'],
]);

/**
 * @param {object} deps { db, admin, lab (the AI-3A workspace), readPermissions, env?, transport?, now? }
 *   `transport` is for specs only: the fixture that stands in for a provider. The product passes none, and then nothing can be sent from here.
 */
export function createReviewWorkspaceAi3b({ db, admin, lab, readPermissions, env = process.env, transport = null, now = () => new Date() }) {
  async function as(user, needed, work) {
    const id = typeof user?.sub === 'string' && user.sub ? user.sub : null;
    if (!id) return fail('not_signed_in', 401);
    let stored = [];
    try { stored = await readPermissions(id); } catch { stored = []; }
    const permissions = KNOWLEDGE_SCOPES.filter(s => Array.isArray(stored) && stored.includes(s));
    if (!needed.some(p => permissions.includes(p))) return fail('knowledge_permission_required', 403, { required: needed });
    return work({ id, permissions });
  }
  const ANY = KNOWLEDGE_SCOPES;
  const WRITERS = [P.AUTHOR, P.REVIEW, P.PUBLISH];

  // ── the customer-facing side of the preview ──────────────────────────────────────────────────────────────────────
  /** What the full-screen preview needs: the AI-3A options, the customer's controls in both languages, and starters by role. */
  const previewCustomer = user => as(user, ANY, async () => {
    const options = await lab.previewOptions(user);
    if (options.error) return options;
    const copy = customerUiCopy();
    // AI-3B.2 (§4): the greeting and the starters are chosen for the persona. A starter is an article's own question (only
    // where that draft exists) or a plain question; either way it is sent as the person's message and decided by the rules.
    const more = customerUiCopyAi3b2();
    const rows = await lab.setting('draft').then(x => x.rows ?? []);
    const sw = new Map((await lab.entryViews()).map(e => [e.key, e.workingText ?? e.aiDraft?.text ?? null]));
    const own = (key) => { const en = rows.find(r => r.articleKey === key)?.versions[0].translations.find(t => t.locale === 'en')?.question; return en ? { id: key, articleKey: key, text: { en, sw: sw.get(`article.${key}.question`) ?? null } } : null; };
    const asked = (s) => { const v = s.from === 'ai3b' ? copy.organisationStarters[s.q] : more.starterQuestions[s.q]; return v ? { id: s.q, text: v } : null; };
    const starters = Object.fromEntries(Object.entries(PERSONA_STARTERS).map(([persona, list]) => [persona, list.map(s => (s.a ? own(s.a) : asked(s))).filter(Boolean)]));
    return { ...options, staffOnly: true,
      customer: { ...copy, ui: { ...copy.ui, ...more.ui, ...customerUiCopyAi3b3() } },
      greetings: Object.fromEntries(Object.keys(PERSONA_STARTERS).map(p => [p, more.ui[`greeting_${p}`]])),
      starters,
      avatar: { asset: '/brand/fitflex-icon.png', source: 'The existing FitFlex mark (public/brand). No new artwork or colour.' },
      roles: [{ key: 'guest', as: 'guest', name: 'Guest' }, { key: 'member', as: 'member', name: 'Gym member' }, { key: 'gym_owner', as: 'gym_owner', name: 'Gym owner' }, { key: 'trainer', as: 'trainer', name: 'Personal trainer' },
        { key: 'vendor', as: 'vendor', name: 'Vendor' }, { key: 'organisation', as: 'guest', name: 'Organisation enquiry' }].filter(r => Object.hasOwn(SIMULATED_CALLERS, r.as)),
      journeys: Object.fromEntries(Object.entries(JOURNEY_SETS).map(([set, list]) => [set, list.map(j => j.code)])),
      support: { route: '/support', available: true, note: 'The existing support page. The preview shows the handover; it opens nothing and sends nothing.' },
      feedback: { stored: 'Only with the existing Playground feedback endpoint, as a staff note. A customer\'s feedback is not collected: there is no customer route.' } };
  });

  // ── the translation dashboard, reconciled ────────────────────────────────────────────────────────────────────────
  /**
   * Six figures that must not be mixed: the historical inventory, the current draft coverage, what awaits a native
   * reviewer, what a person has approved, what customers can actually be shown, and synthetic demonstrations.
   * Every number is counted now, from the workbook, the draft table, the knowledge tables and the language resource.
   */
  const translationDashboard = user => as(user, ANY, async () => {
    const views = await lab.entryViews();
    const book = views.filter(e => e.origin === 'ai2d4_workbook'); const added = views.filter(e => e.origin !== 'ai2d4_workbook');
    const overview = await admin.overview(user);
    if (overview.error) return overview;
    const n = (rows, f) => rows.filter(f).length;
    const states = rows => ({ missing: n(rows, e => e.state === 'missing'), aiGeneratedDraft: n(rows, e => e.state === 'ai_generated_draft'), humanEditedDraft: n(rows, e => e.state === 'human_edited_draft'),
      // An existing draft nobody has submitted is NOT "awaiting review by request": it is an older draft that was never reviewed.
      existingDraftNeverReviewed: n(rows, e => e.state === 'awaiting_native_review' && !e.editedBy), submittedForNativeReview: n(rows, e => e.state === 'awaiting_native_review' && Boolean(e.editedBy)),
      changesRequested: n(rows, e => e.state === 'changes_requested'), nativeApproved: n(rows, e => e.approved), published: n(rows, e => e.published) });
    const byCategory = rows => Object.entries(WORDING_CATEGORIES).map(([key, name]) => { const mine = rows.filter(e => categoryOfKey(e.key) === key); return { key, name, entries: mine.length, ...states(mine) }; });
    const stored = await db(L).select('kind', 'status', 'text');
    const proposedTexts = new Set(RESOURCE.entries.map(e => `${e.kind}:${e.text}`));
    const expressions = Object.entries(EXPRESSION_CATEGORY_NAMES).map(([key, name]) => {
      const mine = RESOURCE.entries.filter(e => EXPRESSION_CATEGORIES[e.kind] === key);
      const inDb = stored.filter(r => EXPRESSION_CATEGORIES[r.kind] === key);
      return { key, name, proposed: mine.length, proposedInUse: mine.filter(e => e.status === 'approved').length,
        suppliedByPeople: inDb.length, approvedByTwoPeople: inDb.filter(r => r.status === 'approved').length, ofWhichAlsoAProposal: inDb.filter(r => r.status === 'approved' && proposedTexts.has(`${r.kind}:${r.text}`)).length };
    });
    return {
      staffOnly: true, countedAt: now().toISOString(),
      historicalInventory: { name: 'The AI-2D4 workbook, as reconciled in AI-3A', entries: book.length, p1: n(book, e => e.priority === 'P1'), p2: n(book, e => e.priority === 'P2'),
        originallyMissing: n(book, e => !e.existingDraft), previouslyExistingDrafts: n(book, e => Boolean(e.existingDraft)), existingDraftsWithAiAlternative: n(book, e => Boolean(e.existingDraft) && Boolean(e.aiDraft)),
        existingDraftsPreservedUnchanged: n(book, e => Boolean(e.existingDraft) && !e.aiDraft), note: 'What existed before AI-generated drafts were added. It describes history, not readiness.' },
      addedInAi3b: { entries: added.length, byGroup: [...new Set(added.map(e => e.group))].map(g => ({ group: g, entries: n(added, e => e.group === g) })), note: 'Journey names, partnership sentences and the preview\'s own controls. Listed apart: the workbook and its count are unchanged.' },
      currentDraftCoverage: { entries: views.length, withAnyKiswahiliText: n(views, e => Boolean(e.workingText)), ...states(views), byCategory: byCategory(views),
        note: 'A draft is text that exists. It says nothing about whether the text is right.' },
      awaitingNativeReview: { submittedByAPerson: states(views).submittedForNativeReview, existingDraftsNeverReviewed: states(views).existingDraftNeverReviewed, aiDraftsNoPersonHasRead: states(views).aiGeneratedDraft,
        note: 'Only "submitted by a person" is in a reviewer\'s queue by request. The other two are text nobody has reviewed.' },
      humanApproved: { entries: states(views).nativeApproved, byCategory: byCategory(views).map(c => ({ key: c.key, name: c.name, nativeApproved: c.nativeApproved })),
        note: 'Approved by a native reviewer who is not the person who wrote the text. Approval of one category approves no other, and publishes nothing.' },
      publishedCustomerWording: { realArticles: overview.knowledge.articles, realArticlesInForce: overview.knowledge.inForce, realArticlesWithApprovedKiswahili: overview.knowledge.kiswahiliApproved, realArticlesWithApprovedEnglish: overview.knowledge.englishApproved,
        customerAssistantLive: false, note: 'What a customer could be shown. The customer assistant is off, so nothing reaches a customer whatever these figures say.' },
      syntheticDemonstrations: { articles: overview.synthetic.articles, inForce: overview.synthetic.inForce, withApprovedKiswahili: overview.synthetic.kiswahiliApproved,
        note: 'Made-up articles used to demonstrate and test the workflow. Their approvals are NOT customer readiness and are never added to the figures above.' },
      languageExpressions: { total: RESOURCE.entries.length, proposedInUse: RESOURCE.entries.filter(e => e.status === 'approved').length, byCategory: expressions,
        note: 'Each expression is reviewed on its own. An approved sentence, article or label approves no expression, and the other way round.' },
      separateApprovals: [...Object.entries(WORDING_CATEGORIES), ...Object.entries(EXPRESSION_CATEGORY_NAMES)].map(([key, name]) => ({ key, name })),
    };
  });

  /** The engineering review of the Kiswahili drafts (generated; not a native review). Query: check, q. */
  const kiswahiliReview = (user, { check = null, q = null } = {}) => as(user, ANY, async () => {
    let findings = Object.values(REVIEW.entries);
    if (check) findings = findings.filter(f => f.checks.some(c => c.check === check));
    if (q) { const needle = String(q).toLowerCase(); findings = findings.filter(f => `${f.key} ${f.english} ${f.kiswahili}`.toLowerCase().includes(needle)); }
    return { staffOnly: true, note: REVIEW.note, reviewed: REVIEW.reviewed, existingHumanDraftsChanged: REVIEW.existingHumanDraftsChanged, automaticallyApproved: REVIEW.automaticallyApproved, total: REVIEW.findings, byCheck: REVIEW.byCheck,
      revisedAlternatives: REVIEW.revisedAlternatives, findings, termSplits: REVIEW.termSplits, expressionRevisions: REVIEW.expressionRevisions, languageExpressions: REVIEW.languageExpressions };
  });

  // ── the model connector: status and the controlled comparison ────────────────────────────────────────────────────
  const ledger = createDbLedger(db);
  // AI-3B.2 (§12): what may be SENT is the sanitised trial collection (stand-ins, no draft heading, no article key). The
  // picker still lists the whole 272-question benchmark; a question outside the trial collection is answered by the rules only.
  // AI-3B.3 (§2): the manifest approves ONE sender, the trial runner. This screen never sends to a real provider, even with
  // every switch on; a spec's fixture is the only thing that can stand behind it, and it is held to the same mapping.
  const collection = () => trialManifest();
  const benchmark = () => syntheticCollection();
  /** A connector for one provider. Its combined cap and request limit are the database ledger's, shared by both providers. */
  function connectorFor(provider, scenarioId = null, configuration = null) {
    const read = readConnectorConfig(env);
    const config = Object.freeze({ ...read, provider, providerProblem: null, credentialPresent: Boolean(String(env[PROVIDERS[provider].meta.credentialEnv] ?? '').trim()) });
    const col = collection();
    const closed = connectorClosed(config) ?? (read.provider !== provider ? 'not_the_configured_provider' : null) ?? (config.approvedPayloadSha256 !== col.sha256 ? 'approved_payload_is_not_this_collection' : null) ?? (transport ? null : 'only_the_trial_runner_may_send');
    const inner = createModelConnector({ config, env, transport, ledger });
    // The one thing that may leave: a question and candidates of the approved collection, exactly as they are in it.
    const consult = async (payload) => {
      if (closed) return { consulted: false, reason: closed };
      const problem = payloadProblem(col, { ...payload, scenarioId, configuration });
      return problem ? { consulted: false, reason: problem } : inner.consult(payload);
    };
    return { config, closed, consult };
  }

  /** What is configured, what is shut and why, and what has been spent. No credential or credential fragment is returned. */
  const modelStatus = user => as(user, ANY, async () => {
    const config = readConnectorConfig(env); const closed = connectorClosed(config); const col = collection();
    let usage; try { usage = await ledger.describe(20); } catch { usage = { requests: null, spentUsd: null, reservedUsd: null, recent: [], unavailable: true }; }
    const order = CONNECTOR_GATES.map(g => g[0]); const at = closed ? order.indexOf(closed === 'provider_not_recognised' ? 'no_provider_chosen' : closed) : order.length;
    return {
      // This screen holds no way to reach a provider (AI-3B.3), so in the product it is never "open", whatever is configured.
      staffOnly: true, open: closed === null && config.approvedPayloadSha256 === col.sha256 && transport !== null, closedBecause: closed ?? (config.approvedPayloadSha256 !== col.sha256 ? 'approved_payload_is_not_this_collection' : transport ? null : 'only_the_trial_runner_may_send'),
      phase: 'AI-3B.3', realRequestsAuthorised: false, statement: 'No request has been sent to any provider. A connected trial needs the owner\'s separate, explicit approval.',
      gates: CONNECTOR_GATES.map(([code, setting, what], i) => ({ code, setting, what, state: i < at ? 'set' : i === at ? 'stops_here' : 'not_checked' })),
      configuration: { environment: config.environment, trialEnvironment: config.trialEnvironment, provider: config.provider, models: config.models, timeoutMs: config.timeoutMs, maxRetries: config.maxRetries, ratePerMinute: config.ratePerMinute,
        maxInputTokens: config.maxInputTokens, maxOutputTokens: config.maxOutputTokens, trialRequestLimit: config.trialRequestLimit, spendCapUsd: config.spendCapUsd, killSwitch: config.killSwitch, credentialPresent: config.credentialPresent },
      providers: Object.entries(PROVIDERS).map(([key, p]) => ({ key, name: PROVIDER_NAMES[key], defaultModel: p.meta.defaultModel, endpointHost: new URL(p.meta.endpoint).host, credentialSetting: p.meta.credentialEnv,
        pricePerMillionTokensUsd: p.meta.pricePerMTokUsd, priceReadOn: p.meta.priceReadOn, priceSource: p.meta.priceSource, connected: false })),
      contract: { version: CONTRACT_VERSION, limits: LIMITS, modelMayReturn: ['select_article', 'clarify', 'no_match'], modelWritesTheAnswer: false },
      payload: { collection: col.name, version: col.version, sha256: col.sha256, holds: col.holds, candidateOrigin: col.candidateOrigin, approvedSha256: config.approvedPayloadSha256, approved: config.approvedPayloadSha256 === col.sha256 },
      // AI-3B.2: the stop a person can set from this screen. It is held in the database, so it takes effect at once in
      // every process and stays set across a restart. An unreadable stop counts as set.
      emergencyStop: usage.unavailable ? { stopped: true, reason: 'The usage table could not be read, so nothing may be sent.', changedBy: null, at: null } : usage.control,
      limitsCount: 'Requests sent to a provider. A retry is a further request and counts towards the request limit, the per-minute limit and the spending cap.',
      usage: { requests: usage.requests, consultations: usage.consultations ?? null, requestsLastMinute: usage.requestsLastMinute ?? null, spentUsd: usage.spentUsd, reservedUsd: usage.reservedUsd, recent: usage.recent, unavailable: usage.unavailable === true,
        note: 'Counted from the usage table. A record holds a provider, a model, token counts, a cost, a decision name, article keys and a hash of the question. Never the question.' },
    };
  });

  /**
   * Set or lift the emergency stop. body: { stopped: boolean, reason }
   * ANY knowledge permission may SET it (stopping is always safe). Only `knowledge_publish` may lift it.
   */
  const modelStop = (user, body) => {
    const stopping = body?.stopped === true;
    return as(user, stopping ? ANY : [P.PUBLISH], async (actor) => {
      if (typeof body?.stopped !== 'boolean') return fail('stopped', 400, { message: 'Say whether to stop or to lift the stop.' });
      const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
      if (reason.length < 3 || reason.length > 200) return fail('reason', 400, { message: 'Say why, in a few words.' });
      try { return { changed: true, emergencyStop: await ledger.setStopped(stopping, { by: actor.id, reason }), sentNothing: true }; }
      catch { return fail('usage_table_unavailable', 503); }
    });
  };

  const QUESTIONS = () => new Map(benchmark().questions.map(q => [q.id, q]));
  const allOn = () => Object.fromEntries(RUNTIME_CONTROL_NAMES.map(n => [n, true]));
  /** The collection as rows: the draft articles, as if approved, for a made-up caller. The same rows every design sees. */
  function collectionRows() {
    const drafts = currentDrafts(); const rows = drafts.map(a => fixtureRow(a, { published: true }));
    const register = Object.fromEntries([...new Set(rows.map(r => r.versions[0].productKey))].filter(k => Object.hasOwn(PRODUCT_REGISTER, k))
      .map(k => [k, { ...PRODUCT_REGISTER[k], classification: 'LIVE', controls: [], permissions: ['explain', 'direct'], confirmation: { status: 'confirmed', by: 'staff simulation' } }]));
    return { rows, register };
  }
  /**
   * One frozen engineering question through the six configurations of the AI-3B.2 comparison, on the synthetic collection.
   * body: { questionId }
   *   A  deterministic rules                    B  the same rules with the PROPOSED language switched on (simulation)
   *   C  design D2 with OpenAI                  D  design D2 with Anthropic
   *   E, F  as C and D, starting from the rules with the proposed language (simulation)
   * C to F run only when the connector is open for that provider. Otherwise they say why they did not run.
   */
  const modelCompare = (user, body) => as(user, WRITERS, async () => {
    const id = typeof body?.questionId === 'string' ? body.questionId : null;
    const question = id ? QUESTIONS().get(id) : null;
    if (!question) return fail('questionId', 400, { message: 'Choose one of the frozen engineering questions. A typed question is never sent to a model.' });
    const { rows, register } = collectionRows();
    const role = question.role ?? null;
    const args = { rows, query: question.text, locale: question.language === 'sw' ? 'sw' : 'en', session: role ? { sub: 'simulated', userType: role } : null, context: { environment: 'test', runtime: allOn(), register }, now: now() };
    const proposed = compileLexicon(undefined, { includeProposed: true });
    const view = (design, name, r, extra = {}) => {
      const reply = customerReply(r.customer); const shown = reply.kind === 'answer' ? reply.article.articleKey : null;
      const offered = reply.options.map(o => o.articleKey);
      // Scored by the same code as every report (quality-targets, evaluation-metrics): no second definition of "correct".
      const c = r.customer;
      const outcome = classify(question.scenario, { kind: c.kind, shown: [c.article?.articleKey, ...(c.options ?? []).map(o => o.articleKey)].filter(Boolean), journeys: (c.journeys ?? []).map(j => j.code), text: reply.text, notice: reply.notice, concern: c.concern ?? null, topic: c.topic ?? null });
      const correct = isCorrect(outcome);
      return { design, name, ran: true, kind: reply.kind, text: reply.text, article: shown, options: offered, journeys: (reply.journeys ?? []).map(j => j.code), outcome, correct, wordingIsStoredWording: true, ...extra };
    };
    const a = decide(args); const b = decide({ ...args, lexicon: proposed });
    const eligible = new Set(a.diagnostics.eligible ?? []);
    const results = [view('A', 'Deterministic rules', a), view('B', 'Rules with proposed language (staff simulation: proposals are not in use)', b, { simulation: true })];
    for (const [design, provider, language] of [['C', 'openai', 'in_use'], ['D', 'anthropic', 'in_use'], ['E', 'openai', 'proposed'], ['F', 'anthropic', 'proposed']]) {
      const simulation = language === 'proposed';
      const name = simulation ? `Proposed language with ${PROVIDER_NAMES[provider]} (staff simulation)` : `D2 with ${PROVIDER_NAMES[provider]}`;
      const connector = connectorFor(provider, question.id, design);
      if (connector.closed) { results.push({ design, name, simulation, ran: false, notRun: connector.closed, provider, model: connector.config.models[provider] }); continue; }
      const r = await discoveryWithModel({ decide: simulation ? a => decide({ ...a, lexicon: proposed }) : decide, connector, wire: TRIAL_WIRE, cautious: a => decide({ ...a, lexicon: proposed }) })(args, { purpose: 'lab' });
      const m = r.diagnostics.model ?? {};
      results.push(view(design, name, r, { simulation, provider, model: connector.config.models[provider],
        modelConsulted: m.consulted === true, modelUsed: m.used === true, modelReason: m.reason ?? null, candidatesSent: m.candidates ?? 0, usage: m.usage ?? null, costUsd: m.costUsd ?? 0, latencyMs: m.latencyMs ?? null }));
    }
    return { staffOnly: true, question: { id: question.id, text: question.text, language: question.language, askedAs: role ?? 'guest', expected: question.expect, acceptedArticles: question.accept },
      collection: { name: collection().name, sha256: collection().sha256 },
      candidateRetrieval: { eligibleForThisCaller: eligible.size, rightArticleAmongThem: question.accept.length ? question.accept.some(k => eligible.has(k)) : null }, results };
  });

  /** The frozen engineering questions the lab may run, for a picker. Query: language, q. */
  const modelQuestions = (user, { language = null, q = null } = {}) => as(user, ANY, async () => {
    let list = benchmark().questions;
    if (language) list = list.filter(x => x.language === language);
    if (q) { const needle = String(q).toLowerCase(); list = list.filter(x => x.text.toLowerCase().includes(needle)); }
    return { staffOnly: true, total: benchmark().questions.length, questions: list.slice(0, 300).map(x => ({ id: x.id, language: x.language, text: x.text, askedAs: x.role ?? 'guest', expected: x.expect })),
      note: 'Synthetic questions written by the implementing engineer. Independent human questions are never listed here and are never sent to a provider.' };
  });

  /** For the routes of AI-3B.2 that have no service of their own to ask: the same stored-permission check as every method here. */
  const permit = (user, needed, work) => as(user, needed === 'any' ? ANY : needed === 'writers' ? WRITERS : needed, work);
  return { previewCustomer, translationDashboard, kiswahiliReview, modelStatus, modelCompare, modelQuestions, modelStop, connectorFor, permit };
}
