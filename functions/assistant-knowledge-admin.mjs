// Flexi knowledge base · staff API (AI-2B). What the assistant may say is written, translated, reviewed, published
// and withdrawn here, and the retrieval simulator shows what it would answer. Backend only: the portal screens are
// AI-2C, and there is NO customer-facing assistant endpoint.
//
// DORMANT unless AI_KNOWLEDGE_ADMIN is set: every route answers 404 feature_disabled before sign-in is checked. The
// switch is separate from the customer assistant's switches, and turning it on shows nothing to any customer.
// Guard: admin sign-in, then the admin ACL (any knowledge_* scope opens the route for portal staff), then the service
// asks for the exact stored permission the step needs. That last check applies to super-admins too: nobody may write or
// publish assistant knowledge until the permission is granted to their account.
// Design: docs/ai/flexi-ai2b-retrieval-and-admin-api.md.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { assistantKnowledgeAdminService as svc, assistantReviewWorkspace as work, assistantReviewWorkspaceAi3a as lab, assistantReviewWorkspaceAi3b as ai3b, assistantUsageAnalytics as usage, assistantKnowledgeTester as tester } from '../src/bootstrap/services.mjs';
import { requireAiKnowledgeAdmin } from '../src/shared/feature-flags.mjs';
import { chain, routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const BASE = '/admin/assistant/knowledge';
// One composed function per route (never a literal array: the BFast runtime of 2026-12-10 500s on array guards).
// eslint-disable-next-line max-len
const guard = method => routeGuard(method, chain(requireAiKnowledgeAdmin, requireAuth('admin'), requireAcl('knowledge_view', 'knowledge_author', 'knowledge_translate', 'knowledge_translation_review', 'knowledge_review', 'knowledge_publish')));
const OFF = '404 feature_disabled unless AI_KNOWLEDGE_ADMIN is on.';

function send(res, out) {
  if (out?.error) {
    const { error, status, ...rest } = out;
    return res.status(status ?? 400).json({ error, ...rest });
  }
  return res.json(out);
}
async function answer(res, work) {
  try {
    return send(res, await work());
  } catch (err) {
    console.error('[assistant-knowledge-admin] failed:', err?.message);
    return res.status(503).json({ error: 'knowledge_unavailable' });
  }
}
const route = (method, path, description, call, requestSample) => ({
  created, method, path: `${BASE}${path}`, description: `${description} ${OFF}`, ...(requestSample ? { requestSample } : {}),
  onGuard: guard(method),
  onRequest: (req, res) => answer(res, () => call(req)),
});
const step = (action, needs, what, sample) => route('post', `/versions/:versionId/${action.replace(/_/g, '-')}`,
  `Staff (\`${needs}\`): ${what}`, req => svc.act(req.user, req.params.versionId, action, req.body || {}), sample);

export const adminKnowledgeCategories = route('get', '/categories',
  'Staff (any knowledge permission): the knowledge categories KB-01 … KB-20, the languages and the lifecycle states.',
  req => svc.categories(req.user));
export const adminKnowledgeArticles = route('get', '/articles',
  'Staff (any knowledge permission): list and search articles. Query: q (key, title or question), categoryKey, status, productKey, state, audience, sensitivity, sensitive, synthetic, locale, translation, expiringWithinDays, limit (≤200), offset.',
  req => svc.list(req.user, req.query || {}));
export const adminKnowledgeOverview = route('get', '/overview',
  'Staff (any knowledge permission): dashboard counts read from the knowledge tables (by state, translation, category, recent activity, coming expiry), with synthetic demonstration records counted apart. No usage figures exist while the customer assistant is off.',
  req => svc.overview(req.user));
export const adminKnowledgeActivity = route('get', '/activity',
  'Staff (any knowledge permission): every recorded knowledge step, newest first. Query: limit (≤200, default 50), offset. Read-only.',
  req => svc.activity(req.user, req.query || {}));
export const adminKnowledgeReadiness = route('get', '/readiness',
  'Staff (any knowledge permission): the planned FAQ inventory (planning data, not knowledge) with readiness, missing decisions and what has been written since.',
  req => svc.readiness(req.user));
export const adminKnowledgeMe = route('get', '/me',
  'Staff (any knowledge permission): the caller\'s own knowledge permissions as stored on the account.',
  req => svc.me(req.user));
export const adminKnowledgeArticle = route('get', '/articles/:articleId',
  'Staff (any knowledge permission): one article with every version, every language and its history.',
  req => svc.get(req.user, req.params.articleId));
export const adminKnowledgeArticleHistory = route('get', '/articles/:articleId/history',
  'Staff (any knowledge permission): who did what to this article, in order.',
  req => svc.history(req.user, req.params.articleId));
export const adminKnowledgeArticleCreate = route('post', '/articles',
  'Staff (`knowledge_author`): create an article as a draft. Body: { articleKey, categoryKey, audience, authorisedRoles?, productKey, requiredFlags?, sensitivity?, capability?, sourceRef, sourceVersion?, sourceVerifiedAt?, effectiveAt?, expiresAt?, translations: [{ locale, title, question, answer, alternativeQuestions?, keywords? }] }. English is required.',
  req => svc.create(req.user, req.body || {}),
  { articleKey: 'synthetic-example', categoryKey: 'KB-01', audience: 'public', productKey: 'company_info', sourceRef: 'synthetic source', translations: [{ locale: 'en', title: 'Synthetic title', question: 'Synthetic question?', answer: 'Synthetic answer.' }] });
export const adminKnowledgeVersionCreate = route('post', '/articles/:articleId/versions',
  'Staff (`knowledge_author`): start a new draft version from the latest one, or restore archived content by passing { fromVersionId }. A restored version is a draft and is reviewed again.',
  req => svc.newVersion(req.user, req.params.articleId, req.body || {}));
export const adminKnowledgeVersionEdit = route('put', '/versions/:versionId',
  'Staff (`knowledge_author`): edit a draft\'s controls (audience, product, dates, source, sensitivity, capability). Body may carry expectedRevision; 409 stale_revision if someone else changed it first.',
  req => svc.editControls(req.user, req.params.versionId, req.body || {}));
export const adminKnowledgeTranslationSave = route('put', '/versions/:versionId/translations/:locale',
  'Staff (`knowledge_author` for English, `knowledge_translate` for other languages): write one language\'s words. Changing the English withdraws the approval of every other language. Body: { title, question, answer, alternativeQuestions?, keywords?, forNativeReview?, expectedRevision? }. Translations are written by people; nothing is machine-translated.',
  req => svc.saveWords(req.user, req.params.versionId, req.params.locale, req.body || {}));
export const adminKnowledgeTranslationApprove = route('post', '/versions/:versionId/translations/:locale/approve',
  'Staff (`knowledge_translation_review`): approve one language\'s words, English included. Never by the person who wrote them; 409 translation_out_of_date if the English has changed since.',
  req => svc.approveWords(req.user, req.params.versionId, req.params.locale, req.body || {}));

export const adminKnowledgeSubmit = step('submit', 'knowledge_author', 'send a draft for review.');
export const adminKnowledgeRequestChanges = step('request_changes', 'knowledge_review', 'send it back to the author. Body: { reason }. Not by the author.', { reason: 'Synthetic: check the source' });
export const adminKnowledgeApprove = step('approve', 'knowledge_review', 'approve it. Not by the author. Sensitive content needs a verified source.');
export const adminKnowledgeReopen = step('reopen', 'knowledge_author', 'take an approved version back to draft to change it. Body: { reason }.', { reason: 'Synthetic: wording change' });
export const adminKnowledgePublish = step('publish', 'knowledge_publish', 'publish an approved version. With a start date in the future it is stored as scheduled and the version in force keeps answering until then. Sensitive content: not by its author or its reviewer. 409 schedule_leaves_gap unless { acknowledgeGap: true }.');
export const adminKnowledgeSchedule = route('post', '/versions/:versionId/schedule',
  'Staff (`knowledge_publish`): publish for a later date. Body: { effectiveAt } must be in the future and equal the reviewed start date; the dates are not changed here.',
  req => svc.schedule(req.user, req.params.versionId, req.body || {}), { effectiveAt: '2027-02-01T00:00:00Z' });
export const adminKnowledgeUnschedule = step('unschedule', 'knowledge_publish', 'stop a scheduled version before it starts; it returns to approved. Body: { reason }.', { reason: 'Synthetic: date moved' });
export const adminKnowledgeSuspend = step('suspend', 'knowledge_publish', 'stop serving a published version at once, keeping it. Body: { reason }.', { reason: 'Synthetic: under review' });
export const adminKnowledgeResume = step('resume', 'knowledge_publish', 'serve a suspended version again.');
export const adminKnowledgeWithdraw = step('withdraw', 'knowledge_publish', 'withdraw a published, suspended or scheduled version. Body: { reason }.', { reason: 'Synthetic: no longer correct' });
export const adminKnowledgeDiscard = step('discard', 'knowledge_author', 'archive a version that was never published. Body: { reason }.', { reason: 'Synthetic: not needed' });
export const adminKnowledgeArchive = step('archive', 'knowledge_publish', 'archive a withdrawn version.');

export const adminKnowledgeDraftPreview = route('post', '/versions/:versionId/preview',
  'Staff (`knowledge_author`, `knowledge_review`, `knowledge_publish`, `knowledge_translate` or `knowledge_translation_review`; not view-only): how ONE version would read to a customer. Body: { locale? }. Built from that version\'s stored words only: retrieval is not called and nothing is written, so a preview never makes unpublished words answer a customer. The result is marked `draft_preview` with `customerEligible: false` unless this exact version is the one in force.',
  req => svc.previewDraft(req.user, req.params.versionId, req.body || {}), { locale: 'en' });
export const adminKnowledgeProducts = route('get', '/products',
  'Staff (any knowledge permission): the product register (classification, business confirmation, runtime controls) and what Flexi may do about each product for a guest right now. Reads only.',
  req => svc.products(req.user));
export const adminKnowledgeSimulate = route('post', '/simulate',
  'Staff (any knowledge permission): what would Flexi answer? A dry run for a made-up caller. Body: { query?, key?, locale?, as?: guest | member | gym_owner | trainer | vendor, filters?, assume?: { environment?, controls?, products?, pilotMember?, eligible?, commerciallyAvailable? } }. Returns the matched article, version, language, match reason and points, restrictions, availability decision, reason codes and the proposed customer reply. No account is looked up, no customer record is read and no setting is changed.',
  req => svc.simulate(req.user, req.body || {}), { query: 'What is FitFlex?', locale: 'en', as: 'guest' });

// ── AI-2E · the review workspace. Same switch, sign-in and permissions as everything above. Recording a decision
// approves no article and publishes nothing; a draft simulation is staff-only and never reaches customer retrieval.
export const adminKnowledgeReviewItems = route('get', '/review/items',
  'Staff (any knowledge permission): everything that waits for a person: business decisions RD-01 to RD-11, the seven articles with no open question, the six commercially sensitive pass articles, Wave 2 decisions, payment and sensitive-request wording, native translation, physical gym scenarios and the internal UAT session. Query: type, state (pending | approve | amend | hold | pass | fail | blocked), articleKey.',
  req => work.listItems(req.user, req.query || {}));
export const adminKnowledgeReviewItem = route('get', '/review/items/:itemId',
  'Staff (any knowledge permission): one item in full: the business question, the proposed answer, the evidence, the articles that depend on it, what a decision would unblock, and every decision recorded with who, when and why.',
  req => work.getItem(req.user, req.params.itemId));
export const adminKnowledgeReviewDecide = route('post', '/review/items/:itemId/decisions',
  'Staff (`knowledge_review`; `knowledge_translation_review` for translation items): record a decision. Body: { decision: approve | amend | hold, reason, amendment? } or, for a gym or internal UAT scenario, { decision: pass | fail | blocked, reason, details: { environment, persona, actualResult, evidence, tester, performedOn, gym?, defectReference? } }. Stored with the signed-in account and the time. It changes nothing else: no article is approved or published.',
  req => work.decide(req.user, req.params.itemId, req.body || {}), { decision: 'hold', reason: 'Synthetic: waiting for Finance' });
export const adminKnowledgeTranslationStatus = route('get', '/review/translation-status',
  'Staff (any knowledge permission): the one count of customer-facing Kiswahili work: entries, existing drafts (unreviewed), missing, approved; as accepted at AI-2D4 and now. Read from the exports.',
  req => work.translations(req.user));
export const adminKnowledgeLanguage = route('get', '/review/language',
  'Staff (any knowledge permission): the language resource: engineering baseline, engineering proposals (not in use) and expressions supplied by staff, each with its status, supplier and reviewer. Query: status, language.',
  req => work.language(req.user, req.query || {}));
export const adminKnowledgeLanguageSupply = route('post', '/review/language',
  'Staff (`knowledge_author` or `knowledge_translate`): supply an expression customers really use. Body: { language: en | sw | mixed, kind: synonym | phrase | negator, text, means, source, suppliedBy }. Stored as supplied; not in use until a different person approves it. Never a whole customer message.',
  req => work.supplyLanguage(req.user, req.body || {}), { language: 'sw', kind: 'synonym', text: 'synthetic', means: 'upgrade', source: 'Synthetic', suppliedBy: 'Synthetic supplier' });
export const adminKnowledgeLanguageReview = route('post', '/review/language/:entryId/review',
  'Staff (`knowledge_translation_review` or `knowledge_review`): approve or reject a supplied expression. Body: { decision: approve | reject, reviewedBy, note? }. Not by the account or the person who supplied it.',
  req => work.reviewLanguage(req.user, req.params.entryId, req.body || {}), { decision: 'approve', reviewedBy: 'Synthetic reviewer' });
export const adminKnowledgePlaygroundOptions = route('get', '/playground/options',
  'Staff (any knowledge permission): personas, languages, modes, the tester classifications and suggested questions for the Playground.',
  req => work.suggestions(req.user));
export const adminKnowledgePlayground = route('post', '/playground',
  'Staff: one Playground turn. Body: { query, locale?, as?, mode?: approved | draft, expectedArticleKey? }. mode approved (any knowledge permission): what published knowledge would answer. mode draft (`knowledge_author`, `knowledge_review` or `knowledge_publish`): a STAFF-ONLY draft simulation, labelled as such in the result; drafts never enter customer retrieval. Returns the reply, the intent read, the matched article and why an answer was withheld.',
  req => work.playground(req.user, req.body || {}), { query: 'How do I upgrade my pass?', as: 'member', mode: 'approved' });
export const adminKnowledgePlaygroundFeedback = route('post', '/playground/feedback',
  'Staff (any knowledge permission): record what a tester judged a reply to be. Body: { classification, mode, locale, as, query, replyKind, matchedArticleKey?, expectedArticleKey?, diagnostics?, note?, scenarioId?, keepQuestion? }. The question is stored as a hash; its text only when keepQuestion is true, cut to 200 characters. Internal test storage.',
  async (req) => {
    const out = await work.feedback(req.user, req.body || {});
    // AI-3B.2: when the turn was counted (body.usage = { session, turn }), the judgement is counted with it. Codes only.
    if (!out?.error) await usage.feedbackFor({ trafficClass: 'staff_simulation', body: req.body || {} });
    return out;
  }, { classification: 'correct', mode: 'approved', locale: 'en', as: 'member', query: 'Synthetic', replyKind: 'no_answer' });
export const adminKnowledgePlaygroundFeedbackSummary = route('get', '/playground/feedback',
  'Staff (any knowledge permission): internal tester feedback, counted by classification, with the most recent 200.',
  req => work.feedbackSummary(req.user));

// ── AI-3A · Customer Preview, proposed-language simulation, comparison lab, Kiswahili draft states, assignment and
// the UAT summary. Same switch, sign-in and permissions. Staff only: nothing here is a customer route, nothing is
// published or approved by it, no model is called and no conversation is stored.
export const adminKnowledgePreviewOptions = route('get', '/preview/options',
  'Staff (any knowledge permission): what the Customer Preview needs: modes and their staff-only labels, personas, languages, starter questions and the comparison designs.',
  req => lab.previewOptions(req.user));
export const adminKnowledgePreviewMessage = route('post', '/preview/messages',
  'Staff: one message of a Customer Preview conversation. Body: { query?, select?, journey? (AI-3B: one of the registration journeys the previous reply offered), context?, reset?, locale?, as?, mode?: approved | draft | proposed_language }. `context` is what the previous reply returned; the server stores no conversation and decides every message again in full. mode approved: any knowledge permission. draft and proposed_language (`knowledge_author`, `knowledge_review` or `knowledge_publish`): staff-only simulations that no customer route can reach.',
  // AI-3B.2: with body.usage = { session, turn } the turn is counted in the class "staff_simulation" (codes only, never
  // the question or the reply). Without it nothing is counted. Counting can never change or fail the reply.
  req => usage.tracked({ trafficClass: 'staff_simulation', userId: req.user?.sub ?? null, body: req.body || {} }, () => lab.converse(req.user, req.body || {})), { query: 'How do I upgrade my pass?', as: 'member', mode: 'draft' });
export const adminKnowledgePreviewCompare = route('post', '/preview/compare',
  'Staff (`knowledge_author`, `knowledge_review` or `knowledge_publish`): the same question through each retrieval design on draft knowledge: deterministic rules, the local offline component alone, hybrid tie-breaking, hybrid eligible discovery. The LLM design is listed as not run: no model is connected. Body: { query, locale?, as?, proposedLanguage?, expectedArticleKey? }.',
  req => lab.compare(req.user, req.body || {}), { query: 'How do I upgrade my pass?', as: 'member' });
export const adminKnowledgeTranslationDrafts = route('get', '/review/translations',
  'Staff (any knowledge permission): every customer-facing Kiswahili entry with its state (missing, AI-generated draft, human-edited draft, awaiting native review, changes requested, native approved, published), the existing draft, the AI-generated draft and the working text. Query: state, priority, group, q.',
  req => lab.translationDrafts(req.user, req.query || {}));
export const adminKnowledgeTranslationDraftHistory = route('get', '/review/translations/:key/history',
  'Staff (any knowledge permission): every edit, submission and review of one Kiswahili entry, newest first.',
  req => lab.translationHistory(req.user, req.params.key));
export const adminKnowledgeTranslationDraftEdit = route('put', '/review/translations/:key',
  'Staff (`knowledge_translate` or `knowledge_author`): write or correct the Kiswahili of one entry. Body: { text, editedBy, basedOn?: ai_draft | existing_draft | written }. Placeholders must be kept. The result is a human-edited draft: not approved, not published.',
  req => lab.editDraft(req.user, req.params.key, req.body || {}), { text: 'Synthetic', editedBy: 'Synthetic translator' });
export const adminKnowledgeTranslationDraftSubmit = route('post', '/review/translations/:key/submit',
  'Staff (`knowledge_translate` or `knowledge_author`): send a human-edited draft to the native reviewer.',
  req => lab.submitDraft(req.user, req.params.key));
export const adminKnowledgeTranslationDraftReview = route('post', '/review/translations/:key/review',
  'Staff (`knowledge_translation_review`): the native reviewer approves the text or asks for changes. Body: { decision: approve | request_changes, reviewedBy, note? }. Not by the account or the person who wrote it. Approval publishes nothing.',
  req => lab.reviewDraft(req.user, req.params.key, req.body || {}), { decision: 'request_changes', reviewedBy: 'Synthetic reviewer', note: 'Synthetic' });
export const adminKnowledgeReviewQueue = route('get', '/review/queue',
  'Staff (any knowledge permission): the review items grouped as business decisions, wording reviews, translation reviews and UAT, each with its reviewer, target date, overdue flag, priority, comment count, dependent articles and how many articles a decision could move on. Query: group, state, mine, overdue, priority.',
  req => lab.queue(req.user, req.query || {}));
export const adminKnowledgeReviewAssign = route('post', '/review/items/:itemId/assignment',
  'Staff (`knowledge_author`, `knowledge_review`, `knowledge_publish` or `knowledge_translation_review`): set the reviewer, target date and priority of a review item. Body: { assignee?, assignToMe?, targetDate?, priority? }. Decides nothing; every change is kept.',
  req => lab.assign(req.user, req.params.itemId, req.body || {}), { assignee: 'Synthetic reviewer', priority: 'normal' });
export const adminKnowledgeReviewComment = route('post', '/review/items/:itemId/comments',
  'Staff (any knowledge permission): add a comment and an optional evidence reference to a review item. Body: { comment, evidenceRef? }. Decides nothing.',
  req => lab.comment(req.user, req.params.itemId, req.body || {}), { comment: 'Synthetic comment' });
export const adminKnowledgeReviewNotes = route('get', '/review/items/:itemId/notes',
  'Staff (any knowledge permission): the assignment, its history and the comments of one review item.',
  req => lab.notes(req.user, req.params.itemId));
export const adminKnowledgeUatSummary = route('get', '/review/uat-summary',
  'Staff (any knowledge permission): UAT execution counted from recorded results: not tested, passed, failed, blocked, retest required, evidence provided and defect references, for the gym scenarios, the internal session and the extended session.',
  req => lab.uatSummary(req.user));

// ── AI-3B.1 · the customer-facing preview copy, the reconciled translation dashboard, the Kiswahili engineering review
// and the model connector. Same switch, sign-in and permissions. Staff only: none is a customer route. NO REQUEST IS
// SENT TO ANY PROVIDER unless every switch of the connector is set in an approved non-production trial environment
// (all off or unset by default), and then only questions and candidates of the owner-approved synthetic collection.
export const adminKnowledgePreviewCustomer = route('get', '/preview/customer',
  'Staff (any knowledge permission): what the full-screen Customer Preview needs: the AI-3A options, the customer-facing controls in English and as unreviewed AI-generated Kiswahili drafts, starter questions by role (including an organisation enquiry), the journey choices and the support handover.',
  req => ai3b.previewCustomer(req.user));
export const adminKnowledgeTranslationDashboard = route('get', '/review/translation-dashboard',
  'Staff (any knowledge permission): the translation figures kept apart: historical inventory, entries added in AI-3B, current draft coverage, awaiting native review, human-approved, published customer wording, synthetic demonstrations, and the language expressions by separately-approved category. Counted now; nothing is estimated.',
  req => ai3b.translationDashboard(req.user));
export const adminKnowledgeKiswahiliReview = route('get', '/review/kiswahili-engineering-review',
  'Staff (any knowledge permission): the generated engineering review of the Kiswahili drafts: mechanical findings, terms used in more than one way and suggested alternatives. Query: check, q. Not a native review; it changes no draft and approves nothing.',
  req => ai3b.kiswahiliReview(req.user, req.query || {}));
export const adminKnowledgeModelStatus = route('get', '/model/status',
  'Staff (any knowledge permission): the model connector: whether it is open, the first switch that shuts it, the configured limits, the providers and their published prices, the synthetic collection and its hash, and usage counted from the usage table. Returns no credential.',
  req => ai3b.modelStatus(req.user));
export const adminKnowledgeModelQuestions = route('get', '/model/questions',
  'Staff (any knowledge permission): the frozen synthetic engineering questions the comparison lab may run. Query: language, q.',
  req => ai3b.modelQuestions(req.user, req.query || {}));
export const adminKnowledgeModelCompare = route('post', '/model/compare',
  'Staff (`knowledge_author`, `knowledge_review` or `knowledge_publish`): one frozen engineering question through the six configurations: A deterministic rules, B rules with proposed language (simulation), C design D2 with OpenAI, D design D2 with Anthropic. Body: { questionId }. A typed question is refused: only the synthetic collection can be sent. C and D do not run while the connector is shut and say why.',
  req => ai3b.modelCompare(req.user, req.body || {}), { questionId: 'ai3b.en.registration.01' });


// ── AI-3B.2 · usage and cost, UAT defects, the emergency stop ────────────────────────────────────────────────────
export const adminKnowledgeUsageEvent = route('post', '/usage/events',
  'Staff (any knowledge permission): what the Customer Preview reports on its own, counted in the class "staff_simulation". Body: { type: session_opened | reset | escalation_requested | resolution, session, turn? (escalation_requested, resolution), resetNo? (reset), resolution?: solved | not_solved, locale?, as? }. `session` is a random reference made by the screen (8 to 80 letters, digits, - or _). Stores codes only: no question, no reply, no account.',
  req => ai3b.permit(req.user, 'any', actor => usage.clientEvent({ trafficClass: 'staff_simulation', userId: actor.id, body: req.body || {} })), { type: 'session_opened', session: 'a1b2c3d4e5f6' });
export const adminKnowledgeUsageReport = route('get', '/usage/report',
  'Staff (any knowledge permission): the Usage and Cost report. Query: period = day | week | month | custom (custom needs from and to, YYYY-MM-DD, a year at most), trafficClass = customer | staff_simulation | uat_tester | automated_test | provider_evaluation | independent_evaluation | synthetic_fixture (default customer; one class at a time, never added together). Days are East Africa Time. Returns adoption, intelligence, financial (measured provider usage from the ledger only; USD, and TZS when a dated rate has been set) and commercial signals, with the definitions used. No conversion figure: none is measured.',
  req => ai3b.permit(req.user, 'any', () => usage.report(req.query || {})));
export const adminKnowledgeUsageRates = route('get', '/usage/rates',
  'Staff (any knowledge permission): the USD to TZS rates that have been set, newest first. None is supplied by the system.',
  req => ai3b.permit(req.user, 'any', () => usage.rates()));
export const adminKnowledgeUsageRateSet = route('post', '/usage/rates',
  'Staff (`knowledge_publish`): set the USD to TZS rate used to show cost in shillings. Body: { effectiveFrom: YYYY-MM-DD (not in the future), tzsPerUsd, source }. A rate is never edited: a correction is a new entry. Changes no cost in dollars.',
  req => ai3b.permit(req.user, ['knowledge_publish'], actor => usage.setRate(actor.id, req.body || {})), { effectiveFrom: '2026-12-01', tzsPerUsd: 2500, source: 'Synthetic example' });
export const adminKnowledgeUatDefects = route('get', '/review/uat-defects',
  'Staff (any knowledge permission): the defects reported while running UAT scenarios, by testers and staff, newest first.',
  req => ai3b.permit(req.user, 'any', () => tester.allDefects()));
export const adminKnowledgeModelEmergencyStop = route('post', '/model/emergency-stop',
  'Staff: set or lift the emergency stop of the model connector. Body: { stopped: boolean, reason }. Setting it: any knowledge permission. Lifting it: `knowledge_publish` only. Held in the database: effective at once in every process, checked before every attempt (a retry is not sent after it), and still set after a restart. Sends nothing to any provider.',
  req => ai3b.modelStop(req.user, req.body || {}), { stopped: true, reason: 'Stopping the trial' });
