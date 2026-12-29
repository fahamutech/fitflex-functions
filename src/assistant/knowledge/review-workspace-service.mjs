// Flexi AI-2E · the staff review workspace: the one place where the people who must decide can see what waits for
// them, record what they decided, try Flexi out, and supply the words customers really use.
// Reached only through functions/assistant-knowledge-admin.mjs, behind AI_KNOWLEDGE_ADMIN (off by default), the admin
// sign-in and the existing knowledge permissions. No customer route reaches it and it reads no customer's record.
//
// WHAT A RECORDED DECISION DOES: nothing but record it, with who, when and why. It approves no article, publishes
// nothing, confirms no product and switches nothing on. Articles still go through their own lifecycle
// (knowledge-store.mjs), which this file never calls. Engineering records no decision: there is no seed, and a
// decision exists only when a signed-in member of staff with the right permission enters one.
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { KB_PERMISSIONS as P, KB_LOCALES } from './knowledge-rules.mjs';
import { KNOWLEDGE_SCOPES, SIMULATED_CALLERS } from './knowledge-admin-service.mjs';
import { PRODUCT_REGISTER } from '../product-availability.mjs';
import { RUNTIME_CONTROL_NAMES } from '../runtime-controls.mjs';
import { compileLexicon, reviewRows, LANGUAGE_RESOURCE_VERSION } from './query-understanding.mjs';
import { textHash } from './knowledge-rules.mjs';
import { translationStatus } from '../planning/translation-status.mjs';

const load = createRequire(import.meta.url);
const REGISTER = load('../planning/review-register.json');
const RESOURCE = load('./language-resource.json');
const ITEMS = new Map(REGISTER.items.map(i => [i.id, i]));
const D = 'AssistantReviewDecision'; const F = 'AssistantPlaygroundFeedback'; const L = 'AssistantLanguageEntry';

export const FEEDBACK_CLASSES = Object.freeze(['correct', 'partially_correct', 'incorrect', 'unhelpful', 'irrelevant_clarification', 'incorrect_refusal', 'missing_knowledge', 'unsafe_response']);
export const PLAYGROUND_MODES = Object.freeze(['approved', 'draft']);
/** AI-3A: feedback may also come from the two further staff-only simulations of the Customer Preview. */
export const FEEDBACK_MODES = Object.freeze(['approved', 'draft', 'proposed_language', 'compare']);
const UAT_TYPES = ['gym_verification', 'internal_uat', 'extended_uat'];
export const DRAFT_LABEL = 'DRAFT SIMULATION · staff only. Every draft is treated as approved and published for this one request. No customer can receive this.';
/** Who may run a draft simulation or record a decision: people who write or decide, never view-only accounts. */
const DRAFT_PERMISSIONS = [P.AUTHOR, P.REVIEW, P.PUBLISH];
const fail = (error, status = 400, extra = {}) => ({ error, status, ...extra });
const text = (v, max) => (typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : null);
const itemHash = i => createHash('sha256').update(JSON.stringify([i.question, i.proposedAnswer, i.decisionsRequired ?? null, i.expected ?? null])).digest('hex').slice(0, 16);
const flat = s => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const UAT_FIELDS = ['environment', 'persona', 'actualResult', 'evidence', 'tester', 'performedOn'];

/**
 * @param {object} deps
 *   db               Knex
 *   admin            the knowledge admin service (its simulator and catalogue are reused, not copied)
 *   readPermissions  async (accountId) => string[] (the same reader the admin service uses)
 *   now              () => Date
 */
export function createReviewWorkspace({ db, admin, readPermissions, now = () => new Date() }) {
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

  // ── decisions ───────────────────────────────────────────────────────────────────────────────────────────────────
  const latestByItem = async () => {
    const rows = await db(D).select('id', 'seq', 'itemId', 'itemHash', 'decision', 'reason', 'amendment', 'details', 'actorId', 'at').orderBy('seq', 'asc');
    const by = new Map();
    for (const r of rows) by.set(r.itemId, [...(by.get(r.itemId) ?? []), r]);
    return by;
  };
  const stateOf = (item, history) => {
    const last = history?.at(-1) ?? null;
    if (!last) return { state: 'pending', decidedOnCurrentWording: null };
    return { state: last.decision, decidedOnCurrentWording: last.itemHash === itemHash(item) };
  };
  const approvedNow = (id, by) => { const i = ITEMS.get(id); const s = stateOf(i, by.get(id)); return ['approve', 'amend'].includes(s.state) && s.decidedOnCurrentWording === true; };
  /** What approving `item` would change for each article that depends on it. Nothing is approved by this. */
  const unblocks = (item, by) => (item.dependentArticles ?? []).map((key) => {
    const a = REGISTER.articles[key];
    const others = (a.waitsFor ?? []).filter(d => d !== item.id && !approvedNow(d, by));
    return { articleKey: key, title: a.title, sensitivity: a.sensitivity, stillWaitsFor: others,
      then: others.length ? `Still waits for ${others.join(', ')}` : a.sensitivity === 'public' ? 'Could go to editorial review' : 'Could go to enhanced review (a different reviewer, a third person to publish, a verified source)' };
  });
  const summary = (item, by) => ({ id: item.id, type: item.type, title: item.title, owner: item.owner, reviewClass: item.reviewClass, area: item.area ?? null, needs: item.needs, decisions: item.decisions,
    dependentArticles: item.dependentArticles ?? [], plannedArticles: item.plannedArticles ?? [], ...stateOf(item, by.get(item.id)), decisionsRecorded: by.get(item.id)?.length ?? 0,
    lastDecision: by.get(item.id)?.at(-1) ? (({ decision, actorId, at, reason }) => ({ decision, actorId, at, reason }))(by.get(item.id).at(-1)) : null });

  /** Every item that waits for a person, with its present state. Query: type, state, articleKey. */
  const listItems = (user, { type = null, state = null, articleKey = null } = {}) => as(user, ANY, async () => {
    if (type && !Object.hasOwn(REGISTER.types, type)) return fail('type', 400, { allowed: Object.keys(REGISTER.types) });
    const by = await latestByItem();
    let items = REGISTER.items.map(i => summary(i, by));
    if (type) items = items.filter(i => i.type === type);
    if (state) items = items.filter(i => i.state === state);
    if (articleKey) items = items.filter(i => i.dependentArticles.includes(articleKey));
    const all = REGISTER.items.map(i => summary(i, by));
    return { types: Object.entries(REGISTER.types).map(([key, name]) => ({ key, name, items: all.filter(i => i.type === key).length, pending: all.filter(i => i.type === key && i.state === 'pending').length })),
      items, total: items.length,
      // Counted, never inferred: an article is "decided" only when every decision it waits for was approved on its current wording.
      articles: { drafts: Object.keys(REGISTER.articles).length, waitingForADecision: Object.values(REGISTER.articles).filter(a => (a.waitsFor ?? []).some(d => !approvedNow(d, by))).length },
      note: 'A recorded decision approves no article. Articles still go through their own review, approval and publication.' };
  });

  /** One item in full: the business question, the proposed answer, the evidence, the dependent articles and its history. */
  const getItem = (user, id) => as(user, ANY, async () => {
    const item = ITEMS.get(id);
    if (!item) return fail('item_not_found', 404);
    const by = await latestByItem();
    return { item: { ...item, itemHash: itemHash(item) }, ...stateOf(item, by.get(id)),
      articles: (item.dependentArticles ?? []).map(k => REGISTER.articles[k]),
      wouldUnblock: unblocks(item, by),
      history: (by.get(id) ?? []).map(r => ({ id: r.id, decision: r.decision, reason: r.reason, amendment: r.amendment, details: r.details, actorId: r.actorId, at: r.at, onCurrentWording: r.itemHash === itemHash(item) })).reverse(),
      effect: item.afterwards };
  });

  /**
   * Record a decision or a UAT result. body: { decision, reason, amendment?, details? }
   *   approve | amend | hold   for decisions; `amend` needs the amended answer
   *   pass | fail | blocked    for gym and internal UAT scenarios; needs where it was run, the persona, what actually
   *                            happened, the evidence, the tester's name and the date. `fail` also needs a defect reference.
   * The signed-in account, the time and the item's wording at that moment are stored with it. Nothing else changes.
   */
  const decide = (user, id, body) => {
    const item = ITEMS.get(id);
    if (!item) return as(user, ANY, async () => fail('item_not_found', 404));
    return as(user, [item.needs], async (actor) => {
      const b = body ?? {};
      if (!item.decisions.includes(b.decision)) return fail('decision', 400, { allowed: item.decisions });
      const reason = text(b.reason, 2000);
      if (!reason || reason.length < 3) return fail('reason_required');
      const amendment = b.decision === 'amend' ? text(b.amendment, 4000) : null;
      if (b.decision === 'amend' && (!amendment || amendment.length < 3)) return fail('amendment_required');
      let details = null;
      if (['pass', 'fail', 'blocked', 'retest_required'].includes(b.decision)) {
        const d = b.details ?? {};
        details = Object.fromEntries([...UAT_FIELDS, 'gym', 'defectReference', 'preconditionsMet'].map(k => [k, text(d[k], 500)]));
        // A blocked scenario was not carried out: it needs only where, who and when. A pass or a fail needs it all.
        // AI-3A: "retest required" says a run must be repeated (after a fix, or because it could not be judged): where, who, when.
        const required = ['blocked', 'retest_required'].includes(b.decision) ? ['environment', 'tester', 'performedOn'] : UAT_FIELDS;
        const missing = required.filter(k => !details[k]);
        if (item.type === 'gym_verification' && b.decision !== 'blocked' && !details.gym) missing.push('gym');
        if (b.decision === 'fail' && !details.defectReference) missing.push('defectReference');
        if (missing.length) return fail('details_required', 400, { missing });
        if (!/^\d{4}-\d{2}-\d{2}$/.test(details.performedOn) || new Date(`${details.performedOn}T00:00:00Z`) > now()) return fail('details.performedOn', 400, { needs: 'a date (YYYY-MM-DD) that is not in the future' });
      }
      const row = { id: randomUUID(), itemId: item.id, itemType: item.type, itemHash: itemHash(item), decision: b.decision, reason, amendment, details: details ? JSON.stringify(details) : null, actorId: actor.id, at: now() };
      await db(D).insert(row);
      return { recorded: true, id: row.id, itemId: item.id, decision: row.decision, actorId: actor.id, at: row.at.toISOString(), changedNothingElse: true };
    });
  };

  // ── translation status (one count for every screen and report) ─────────────────────────────────────────────────
  const translations = user => as(user, ANY, async () => translationStatus());

  // ── language resource ───────────────────────────────────────────────────────────────────────────────────────────
  const stored = async () => db(L).select().orderBy('suppliedAt', 'asc');
  /** The language resource with what staff supplied: an entry is in use only when a different person approved it. */
  async function lexiconInUse() {
    const rows = (await stored()).filter(r => r.status === 'approved');
    if (!rows.length) return null;
    return compileLexicon({ ...RESOURCE, entries: [...RESOURCE.entries, ...rows.map(r => ({ id: r.id, language: r.language, kind: r.kind, text: r.text, means: r.means, status: 'approved', suppliedBy: r.suppliedBy, reviewedBy: r.reviewedBy }))] });
  }
  const meanings = () => [...new Set(reviewRows().filter(r => r.status === 'engineering_baseline').map(r => r.means))].sort();
  const language = (user, { status = null, language: lang = null } = {}) => as(user, ANY, async () => {
    const supplied = (await stored()).map(r => ({ id: r.id, language: r.language, kind: r.kind, text: r.text, means: r.means, status: r.status, origin: 'staff', source: r.source,
      suppliedBy: r.suppliedBy, suppliedAt: r.suppliedAt, reviewedBy: r.reviewedBy, reviewedAt: r.reviewedAt, reviewNote: r.reviewNote, inUse: r.status === 'approved' }));
    let entries = [...supplied, ...reviewRows().map(r => ({ ...r, source: r.origin === 'engineering' ? 'Written by engineering' : '' }))];
    if (status) entries = entries.filter(e => e.status === status);
    if (lang) entries = entries.filter(e => e.language === lang);
    const count = s => [...supplied, ...reviewRows()].filter(e => e.status === s).length;
    return { version: LANGUAGE_RESOURCE_VERSION, statuses: RESOURCE.statuses, meanings: meanings(),
      counts: { engineering_baseline: count('engineering_baseline'), synthetic_proposed: count('synthetic_proposed'), human_supplied: count('human_supplied'), approved: count('approved'), rejected: count('rejected') },
      entries, note: 'Engineering proposals are not customer language and are not in use. An entry is used only after a named person supplied it and a different named person approved it.' };
  });
  /** Support or Operations supply an expression customers really use. body: { language, kind, text, means, source, suppliedBy } */
  const supplyLanguage = (user, body) => as(user, [P.AUTHOR, P.TRANSLATE], async (actor) => {
    const b = body ?? {};
    if (!['en', 'sw', 'mixed'].includes(b.language)) return fail('language', 400, { allowed: ['en', 'sw', 'mixed'] });
    if (!['synonym', 'phrase', 'negator'].includes(b.kind)) return fail('kind', 400, { allowed: ['synonym', 'phrase', 'negator'] });
    const expression = flat(b.text);
    if (!/^[a-z][a-z ]{1,40}$/.test(expression)) return fail('text', 400, { needs: 'letters and spaces only, 2 to 41 characters; an expression, not a whole customer message' });
    const means = b.kind === 'negator' ? 'negation' : String(b.means ?? '');
    if (b.kind !== 'negator' && !meanings().includes(means)) return fail('means', 400, { needs: 'one of the meanings the language resource already has' });
    const suppliedBy = text(b.suppliedBy, 120); const source = text(b.source, 300);
    if (!suppliedBy || suppliedBy.length < 2) return fail('suppliedBy', 400, { needs: 'the name of the person who heard or supplied the expression' });
    if (!source || source.length < 3) return fail('source', 400, { needs: 'where it comes from, without any customer details' });
    if (await db(L).where({ language: b.language, text: expression }).first()) return fail('already_supplied', 409);
    const row = { id: randomUUID(), language: b.language, kind: b.kind === 'synonym' && expression.includes(' ') ? 'phrase' : b.kind, text: expression, means, status: 'human_supplied', source, suppliedBy, suppliedByActorId: actor.id, suppliedAt: now() };
    await db(L).insert(row);
    return { supplied: true, id: row.id, status: row.status, inUse: false };
  });
  /** A DIFFERENT person approves or rejects it. body: { decision: 'approve' | 'reject', reviewedBy, note? } */
  const reviewLanguage = (user, id, body) => as(user, [P.TRANSLATION_REVIEW, P.REVIEW], async (actor) => {
    const b = body ?? {};
    if (!['approve', 'reject'].includes(b.decision)) return fail('decision', 400, { allowed: ['approve', 'reject'] });
    const reviewedBy = text(b.reviewedBy, 120);
    if (!reviewedBy || reviewedBy.length < 2) return fail('reviewedBy', 400, { needs: 'the reviewer\'s name' });
    const row = typeof id === 'string' ? await db(L).where({ id }).first() : null;
    if (!row) return fail('entry_not_found', 404);
    if (row.status !== 'human_supplied') return fail('already_reviewed', 409, { status: row.status });
    if (row.suppliedByActorId === actor.id || flat(row.suppliedBy) === flat(reviewedBy)) return fail('reviewer_must_differ_from_supplier', 409);
    const status = b.decision === 'approve' ? 'approved' : 'rejected';
    const changed = await db(L).where({ id, status: 'human_supplied' }).update({ status, reviewedBy, reviewedByActorId: actor.id, reviewedAt: now(), reviewNote: text(b.note, 500) });
    if (!changed) return fail('already_reviewed', 409);
    return { reviewed: true, id, status, inUse: status === 'approved' };
  });

  // ── Playground ──────────────────────────────────────────────────────────────────────────────────────────────────
  /** Every article's newest version that is still being worked on or served, as rows the rules can read AS IF approved. */
  async function draftRows() {
    const { rows } = await db.raw(`
      select a."articleKey", a."categoryKey", v.id, v.version, v.status, v.audience, v."authorisedRoles", v."productKey", v."requiredFlags", v.sensitivity, v.capability, v."sourceRef",
        (select coalesce(json_agg(json_build_object('locale', t.locale, 'title', t.title, 'question', t.question, 'answer', t.answer, 'alternativeQuestions', t."alternativeQuestions", 'keywords', t.keywords, 'reviewStatus', t."reviewStatus")), '[]'::json)
           from "AssistantArticleTranslation" t where t."versionId" = v.id) as translations
      from "AssistantArticle" a join "AssistantArticleVersion" v on v."articleId" = a.id
      where v.status not in ('archived', 'withdrawn', 'superseded')
        and v.version = (select max(v2.version) from "AssistantArticleVersion" v2 where v2."articleId" = a.id and v2.status not in ('archived', 'withdrawn', 'superseded'))`);
    return rows.map((r) => {
      const english = r.translations.find(t => t.locale === 'en');
      if (!english) return null;
      // Only the English is treated as approved. Kiswahili that nobody approved stays unapproved, even here.
      const words = r.translations.map(t => (t.locale === 'en' ? { ...t, reviewStatus: 'approved', sourceHash: textHash(english) } : { ...t, sourceHash: textHash(english) }));
      return { articleKey: r.articleKey, categoryKey: r.categoryKey, draftSimulation: true, storedStatus: r.status,
        versions: [{ id: r.id, version: r.version, status: 'published', audience: r.audience, authorisedRoles: r.authorisedRoles ?? [], productKey: r.productKey, requiredFlags: r.requiredFlags ?? [], sensitivity: r.sensitivity,
          capability: r.capability, sourceRef: r.sourceRef, publishedAt: '2000-01-01T00:00:00Z', effectiveAt: null, expiresAt: null, translations: words }] };
    }).filter(Boolean);
  }
  const reading = sim => ({ actions: sim.query?.actions ?? [], subject: sim.query?.subject ?? null, subjects: sim.query?.subjects ?? [], instruction: sim.query?.instruction === true, unsupportedIntents: sim.query?.unsupportedIntents ?? [] });
  const why = (sim) => {
    const kind = sim.proposedCustomerResponse?.kind;
    if (kind === 'answer') return { answered: true, withheldBecause: [] };
    const failed = sim.direct?.failed ?? [];
    return { answered: false, withheldBecause: [...failed, ...(sim.reasonCodes ?? [])], closestArticle: sim.direct?.article ?? sim.candidates?.[0]?.articleKey ?? null,
      hidden: (sim.restrictions ?? []).map(r => ({ articleKey: r.articleKey, reasons: r.reasons })) };
  };
  /**
   * One Playground turn. body: { query, locale?, as?, mode?: 'approved' | 'draft', expectedArticleKey?, assume? }
   *   approved  what approved, published knowledge would answer (the same simulator as before)
   *   draft     STAFF-ONLY draft simulation: every draft read as if approved. Needs a writing or deciding permission.
   *             It is built here, from this request, and handed to the rules directly; the customer retrieval path
   *             (knowledge-retrieval.mjs `load`) reads published knowledge only and is not touched by it.
   */
  const playground = (user, body) => {
    const b = body ?? {};
    const mode = b.mode ?? 'approved';
    if (!PLAYGROUND_MODES.includes(mode)) return as(user, ANY, async () => fail('mode', 400, { allowed: PLAYGROUND_MODES }));
    if (typeof b.query !== 'string' || !b.query.trim() || b.query.length > 500) return as(user, ANY, async () => fail('query'));
    return as(user, mode === 'draft' ? DRAFT_PERMISSIONS : ANY, async () => {
      const lexicon = await lexiconInUse();
      let internal = lexicon ? { lexicon } : null;
      if (mode === 'draft') {
        const rows = await draftRows();
        const products = [...new Set(rows.map(r => r.versions[0].productKey))];
        internal = { ...(internal ?? {}), rows,
          register: Object.fromEntries(products.filter(k => Object.hasOwn(PRODUCT_REGISTER, k)).map(k => [k, { ...PRODUCT_REGISTER[k], classification: 'LIVE', controls: [], permissions: ['explain', 'direct'], confirmation: { status: 'confirmed', by: 'draft simulation' } }])),
          runtime: Object.fromEntries(RUNTIME_CONTROL_NAMES.map(n => [n, true])) };
      }
      const sim = await admin.simulate(user, { query: b.query, locale: b.locale, as: b.as, assume: mode === 'draft' ? undefined : b.assume }, internal);
      if (sim.error) return sim;
      const expected = text(b.expectedArticleKey, 80);
      const actual = sim.matched?.articleKey ?? null;
      return {
        mode, staffOnly: true,
        label: mode === 'draft' ? DRAFT_LABEL : 'APPROVED KNOWLEDGE SIMULATION · what published knowledge would answer for a made-up caller.',
        draftSimulation: mode === 'draft',
        // A draft simulation can never be what a customer receives, whatever it shows.
        customerCouldReceiveThis: mode === 'draft' ? false : sim.customerDisplay?.actualCustomerEligible === true,
        caller: sim.caller, reply: sim.proposedCustomerResponse,
        diagnostics: { matchedIntent: reading(sim), matchedArticle: sim.matched ? { articleKey: sim.matched.articleKey, version: sim.matched.version, matchReason: sim.matched.matchReason, matchPoints: sim.matched.score ?? sim.matched.matchPoints } : null,
          ...why(sim), directAnswerChecks: sim.direct?.checks ?? null, candidates: (sim.candidates ?? []).slice(0, 5).map(c => ({ articleKey: c.articleKey, matchPoints: c.score, matchReason: c.matchReason, agreement: c.matchDetail?.agreement ?? null })),
          notOffered: (sim.notOffered ?? []).slice(0, 10), thresholds: sim.thresholds, classification: sim.customerDisplay?.classification ?? null, approvedLanguageEntriesInUse: Boolean(lexicon) },
        expected: expected ? { articleKey: expected, actual, matches: expected === actual && sim.proposedCustomerResponse?.kind === 'answer' } : null,
        matchPointsAreNotProbabilities: true,
      };
    });
  };
  /** Questions a tester can start from, by persona. From the internal UAT plan; testers are asked to add their own. */
  const suggestions = user => as(user, ANY, async () => ({
    personas: Object.keys(SIMULATED_CALLERS), locales: KB_LOCALES, modes: PLAYGROUND_MODES, classifications: FEEDBACK_CLASSES, draftLabel: DRAFT_LABEL,
    suggested: REGISTER.items.filter(i => i.type === 'internal_uat').map(i => ({ scenarioId: i.id, area: i.area, persona: i.persona, language: i.language, ask: i.ask, expected: i.expected })),
  }));
  /**
   * What the tester judged a reply to be. body: { classification, mode, locale, as, query, replyKind, matchedArticleKey?,
   *   expectedArticleKey?, diagnostics?, note?, scenarioId?, keepQuestion? }
   * The question is hashed. Its text is kept only when the tester ticks `keepQuestion`, and then cut to 200 characters.
   */
  const feedback = (user, body) => as(user, ANY, async (actor) => {
    const b = body ?? {};
    if (!FEEDBACK_CLASSES.includes(b.classification)) return fail('classification', 400, { allowed: FEEDBACK_CLASSES });
    if (!FEEDBACK_MODES.includes(b.mode)) return fail('mode', 400, { allowed: FEEDBACK_MODES });
    if (!KB_LOCALES.includes(b.locale)) return fail('locale');
    if (!Object.hasOwn(SIMULATED_CALLERS, b.as)) return fail('as', 400, { allowed: Object.keys(SIMULATED_CALLERS) });
    if (typeof b.query !== 'string' || !b.query.trim() || b.query.length > 500) return fail('query');
    const replyKind = text(b.replyKind, 40);
    if (!replyKind) return fail('replyKind');
    if (b.scenarioId != null && !['internal_uat', 'extended_uat'].includes(ITEMS.get(b.scenarioId)?.type)) return fail('scenarioId');
    const d = b.diagnostics ?? {};
    const kept = { actions: Array.isArray(d.actions) ? d.actions.slice(0, 8).map(String) : [], subject: text(d.subject, 40), withheldBecause: Array.isArray(d.withheldBecause) ? d.withheldBecause.slice(0, 12).map(String) : [] };
    const row = { id: randomUUID(), at: now(), actorId: actor.id, classification: b.classification, mode: b.mode, locale: b.locale, persona: b.as, replyKind,
      matchedArticleKey: text(b.matchedArticleKey, 80), expectedArticleKey: text(b.expectedArticleKey, 80), diagnostics: JSON.stringify(kept),
      queryHash: createHash('sha256').update(flat(b.query)).digest('hex'), queryText: b.keepQuestion === true ? b.query.trim().slice(0, 200) : null, note: text(b.note, 500), scenarioId: b.scenarioId ?? null };
    await db(F).insert(row);
    return { recorded: true, id: row.id, questionKept: row.queryText != null };
  });
  const feedbackSummary = user => as(user, ANY, async () => {
    const rows = await db(F).select('id', 'at', 'actorId', 'classification', 'mode', 'locale', 'persona', 'replyKind', 'matchedArticleKey', 'expectedArticleKey', 'diagnostics', 'queryText', 'note', 'scenarioId').orderBy('at', 'desc').limit(200);
    const total = await db(F).count({ c: '*' }).first();
    const byClass = await db(F).select('classification').count({ c: '*' }).groupBy('classification');
    return { total: Number(total?.c ?? 0), byClassification: Object.fromEntries(FEEDBACK_CLASSES.map(c => [c, Number(byClass.find(r => r.classification === c)?.c ?? 0)])), recent: rows,
      note: 'Internal test feedback only. It is not customer feedback and not an evaluation result.' };
  });

  return { listItems, getItem, decide, translations, language, supplyLanguage, reviewLanguage, lexiconInUse, playground, suggestions, feedback, feedbackSummary, draftRows };
}
