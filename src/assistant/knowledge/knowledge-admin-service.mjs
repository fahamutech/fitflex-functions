// Flexi (AI-2B) · the knowledge administration API's service: what staff may do to articles, and the retrieval
// simulator. Reached only through functions/assistant-knowledge-admin.mjs, behind AI_KNOWLEDGE_ADMIN (off by default)
// and the admin sign-in. No customer route reaches it, and it never reads a customer's record.
//
// PERMISSIONS. Six, each granted to a named staff account by a super-admin in the existing portal-user screen:
//   knowledge_view  knowledge_author  knowledge_translate  knowledge_translation_review  knowledge_review  knowledge_publish
// Nobody has any of them until they are granted: not existing administrators and not super-admins, who pass every
// other admin check unasked. So the people who may publish what Flexi says are chosen on purpose. The permissions are
// read from the stored account on every request (`readPermissions`), so removing one takes effect at once.
// The lifecycle rules themselves (who may approve whose work, sensitive content) are in knowledge-rules.mjs and are
// repeated by the database.
import { createRequire } from 'node:module';
import { KB_PERMISSIONS as P, KB_CATEGORIES, KB_LOCALES, STORED_STATUSES, DISPLAY_STATES, AUDIENCES, SENSITIVITIES, TRANSITIONS, SENSITIVE_CATEGORIES,
  STATUS, KB_CAPABILITIES, displayState, versionInForce, translationProblem, needsOwnLanguage, NOT_SERVABLE, CUSTOMER_CHANNEL, classifyEligibility } from './knowledge-rules.mjs';
import { OUTCOMES } from './retrieval-rules.mjs';
import { KNOWN_ROLES } from '../capability-policy.mjs';
import { customerReply } from './knowledge-copy.mjs';
import { PRODUCT_REGISTER, CLASSIFICATIONS, CONFIRMATION_STATES, CONFIRMATION_LEVELS, CONFIRMATION_LEVEL_NAMES, ENVIRONMENTS, PERMISSIONS, availabilityMatrix, registerSummary } from '../product-availability.mjs';
import { RUNTIME_CONTROL_NAMES, readRuntimeControls, resolveEnvironment } from '../runtime-controls.mjs';

// Planning data (AI-2C): generated from the planning documents by src/assistant/planning/build-planning-data.mjs. Not knowledge.
const planning = createRequire(import.meta.url);
const FAQ_INVENTORY = Object.freeze(planning('../planning/faq-inventory.json').items);
const KNOWLEDGE_DECISIONS = Object.freeze(planning('../planning/knowledge-decisions.json').decisions);
// AI-2D3: a PROPOSED educational pilot. Planning data only: it is offered to the Playground as a set of conditions to
// assume for one simulated request. Nothing else reads it, and it confirms no product.
const PILOT_PROPOSAL = Object.freeze(planning('../planning/educational-pilot-proposal.json'));
const pilotProposal = () => {
  const assumed = [...new Set(PILOT_PROPOSAL.areas.filter(a => a.assume).map(a => a.productKey))];
  return {
    status: PILOT_PROPOSAL.status, level: PILOT_PROPOSAL.level, levelMeans: PILOT_PROPOSAL.levelMeans, effect: PILOT_PROPOSAL.effect, simulationOnly: true,
    areas: PILOT_PROPOSAL.areas.map(a => ({ area: a.area, productKey: a.productKey, name: PRODUCT_NOTES[a.productKey]?.name ?? a.productKey, assumed: a.assume, note: a.why ?? null })),
    keptRestricted: PILOT_PROPOSAL.keptRestricted.map(r => ({ productKey: r.productKey, name: PRODUCT_NOTES[r.productKey]?.name ?? r.productKey, reason: r.why })),
    // What the Playground sends as `assume.products` when the proposal is ticked.
    assume: { products: Object.fromEntries(assumed.map(key => [key, { confirmationLevel: PILOT_PROPOSAL.level }])) },
  };
};
const PRODUCT_NOTES = Object.freeze(Object.fromEntries(planning('../planning/product-register-notes.json').products.map(n => [n.productKey, n])));
/** How one language of a version stands, for staff: missing | draft | pending_native_review | approved | outdated. */
export const TRANSLATION_VIEWS = Object.freeze(['missing', 'draft', 'pending_native_review', 'approved', 'outdated']);
/** Demonstration and test records are marked by their key or source, and are never counted as operational knowledge. */
export const isSynthetic = ({ articleKey = '', sourceRef = '' } = {}) => /^(demo|synthetic|syn)-/i.test(articleKey) || /^synthetic\b/i.test(sourceRef ?? '');

export const KNOWLEDGE_SCOPES = Object.freeze(Object.values(P));
const fail = (error, status = 400, extra = {}) => ({ error, status, ...extra });
const A = 'AssistantArticle'; const V = 'AssistantArticleVersion'; const T = 'AssistantArticleTranslation';

/** Who a simulation may pretend to be. A made-up caller with no account behind it; never a real person. */
export const SIMULATED_CALLERS = Object.freeze({ guest: null, member: 'member', gym_owner: 'gym_operator', trainer: 'trainer', vendor: 'vendor' });
/** The lifecycle steps staff may ask for by name. `activate` and `supersede` belong to the system alone. */
export const STAFF_ACTIONS = Object.freeze(Object.keys(TRANSITIONS).filter(a => TRANSITIONS[a].permission));

/**
 * @param {object} deps
 *   store            createKnowledgeStore(...)
 *   retrieval        createKnowledgeRetrieval(...)
 *   db               Knex (read-only use here: lists)
 *   readPermissions  async (accountId) => string[] of that account's stored permissions (any names; filtered here)
 *   now              () => Date
 */
export function createKnowledgeAdminService({ store, retrieval, db, readPermissions, now = () => new Date() }) {
  /** → { id, permissions } with only knowledge permissions the stored account holds, or null without an account id. */
  async function actorOf(user) {
    const id = typeof user?.sub === 'string' && user.sub ? user.sub : null;
    if (!id) return null;
    let stored = [];
    try { stored = await readPermissions(id); } catch { stored = []; }
    return { id, permissions: KNOWLEDGE_SCOPES.filter(s => Array.isArray(stored) && stored.includes(s)) };
  }
  /** Runs `work(actor)` when the signed-in account holds one of `needed`; otherwise 403 naming what is needed. */
  async function as(user, needed, work) {
    const actor = await actorOf(user);
    if (!actor) return fail('not_signed_in', 401);
    if (!needed.some(p => actor.permissions.includes(p))) return fail('knowledge_permission_required', 403, { required: needed });
    return work(actor);
  }
  /** A store result as an API result. (A store refusal may carry the VERSION's status under `status`; that is not an HTTP status.) */
  const done = (out) => {
    if (out?.ok !== false) return out;
    const { ok: _ok, error, status, ...rest } = out;
    return typeof status === 'number' ? fail(error, status, rest) : fail(error, 409, { ...rest, versionStatus: status ?? null });
  };
  const ANY = KNOWLEDGE_SCOPES;

  const categories = user => as(user, ANY, async () => ({
    categories: Object.entries(KB_CATEGORIES).map(([key, name]) => ({ key, name, sensitive: SENSITIVE_CATEGORIES.includes(key) })),
    locales: KB_LOCALES, statuses: STORED_STATUSES,
    // Option lists for the editor and the filters (AI-2C). Names only; nothing here is a setting.
    displayStates: DISPLAY_STATES, audiences: AUDIENCES, sensitivities: SENSITIVITIES, capabilities: KB_CAPABILITIES, roles: KNOWN_ROLES,
    translationViews: TRANSLATION_VIEWS, requiredFlags: RUNTIME_CONTROL_NAMES, confirmationLevels: CONFIRMATION_LEVEL_NAMES,
    products: Object.keys(PRODUCT_REGISTER).map(key => ({ key, name: PRODUCT_NOTES[key]?.name ?? key })),
    simulatedCallers: Object.keys(SIMULATED_CALLERS), environments: ENVIRONMENTS, classifications: CLASSIFICATIONS,
    pilotProposal: pilotProposal(),
  }));

  const languageView = (translations, locale) => {
    const words = translations.find(t => t.locale === locale);
    if (!words) return 'missing';
    if (words.reviewStatus === 'approved' && translationProblem(translations, locale) === NOT_SERVABLE.TRANSLATION_OUTDATED) return 'outdated';
    return words.reviewStatus;
  };
  /** Every article with its versions and languages, summarised for staff. Reads the knowledge tables only. */
  async function catalogue() {
    const at = now();
    const [articles, versions, words] = await Promise.all([
      db(A).select('id', 'articleKey', 'categoryKey', 'updatedAt'),
      db(V).select('id', 'articleId', 'version', 'status', 'productKey', 'audience', 'authorisedRoles', 'sensitivity', 'approvalPolicy', 'capability', 'requiredFlags',
        'sourceRef', 'sourceVerifiedAt', 'effectiveAt', 'expiresAt', 'revision', 'authorId', 'updatedAt'),
      db(T).select('versionId', 'locale', 'title', 'question', 'answer', 'alternativeQuestions', 'keywords', 'reviewStatus', 'sourceHash', 'updatedAt'),
    ]);
    const wordsOf = new Map(); for (const w of words) (wordsOf.get(w.versionId) ?? wordsOf.set(w.versionId, []).get(w.versionId)).push(w);
    const versionsOf = new Map(); for (const v of versions) (versionsOf.get(v.articleId) ?? versionsOf.set(v.articleId, []).get(v.articleId)).push(v);
    return articles.map(a => {
      const mine = (versionsOf.get(a.id) ?? []).sort((x, y) => y.version - x.version);
      const inForce = versionInForce(mine, at);
      const all = mine.map(v => {
        const translations = wordsOf.get(v.id) ?? [];
        return {
          id: v.id, articleId: v.articleId, version: v.version, status: v.status, productKey: v.productKey, audience: v.audience, authorisedRoles: v.authorisedRoles ?? [],
          sensitivity: v.sensitivity, approvalPolicy: v.approvalPolicy, capability: v.capability, sourceRef: v.sourceRef ?? null, sourceVerifiedAt: v.sourceVerifiedAt ?? null,
          effectiveAt: v.effectiveAt, expiresAt: v.expiresAt, revision: v.revision, authorId: v.authorId ?? null, updatedAt: v.updatedAt ?? null,
          displayState: inForce.replaced.some(r => r.id === v.id) ? STATUS.ARCHIVED : displayState(v, at),
          languages: translations.map(t => ({ locale: t.locale, title: t.title, reviewStatus: t.reviewStatus })),
          languageStatus: Object.fromEntries(KB_LOCALES.map(l => [l, languageView(translations, l)])),
          searchText: translations.map(t => `${t.title} ${t.question}`).join(' '),
        };
      });
      const newest = all[0] ?? null;
      const title = newest ? (newest.languages.find(l => l.locale === 'en') ?? newest.languages[0])?.title ?? null : null;
      return {
        id: a.id, articleKey: a.articleKey, categoryKey: a.categoryKey, updatedAt: a.updatedAt, title,
        state: newest?.displayState ?? null, inForceVersionId: inForce.version?.id ?? null, inForceVersion: inForce.version?.version ?? null,
        inForceExpiresAt: inForce.version?.expiresAt ?? null,
        ownLanguageOnly: newest ? needsOwnLanguage({ categoryKey: a.categoryKey, productKey: newest.productKey, sensitivity: newest.sensitivity }) : false,
        synthetic: isSynthetic({ articleKey: a.articleKey, sourceRef: newest?.sourceRef }),
        versions: all,
      };
    });
  }
  const strip = article => ({ ...article, versions: article.versions.map(({ searchText: _s, ...v }) => v) });
  const byRecent = (x, y) => +new Date(y.updatedAt) - +new Date(x.updatedAt) || (x.articleKey < y.articleKey ? -1 : x.articleKey > y.articleKey ? 1 : 0);

  /**
   * Articles, newest change first. Filters (all optional, all applied on the server):
   *   q                   in the key and in titles and questions of any language
   *   categoryKey, productKey, status (any version has this stored status)
   *   state               the newest version's state as staff see it (the stored states plus `expired`)
   *   audience, sensitivity, sensitive=true (enhanced approval policy), synthetic=true|false
   *   translation         missing | draft | pending_native_review | approved | outdated, of `locale` (or of any language)
   *   expiringWithinDays  the version in force ends within this many days
   */
  const list = (user, { q = null, categoryKey = null, status = null, productKey = null, state = null, audience = null, sensitivity = null, sensitive = null,
    synthetic = null, locale = null, translation = null, expiringWithinDays = null, limit = 50, offset = 0 } = {}) => as(user, ANY, async () => {
    const take = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
    const skip = Math.max(Number.parseInt(offset, 10) || 0, 0);
    // Control characters cannot be stored in text and are never part of a search.
    // eslint-disable-next-line no-control-regex
    if (typeof q === 'string') q = q.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100).toLowerCase() || null;
    else if (q != null) q = null;
    if (categoryKey && !Object.hasOwn(KB_CATEGORIES, categoryKey)) return fail('categoryKey');
    if (status && !STORED_STATUSES.includes(status)) return fail('status');
    if (state && !DISPLAY_STATES.includes(state)) return fail('state');
    if (audience && !AUDIENCES.includes(audience)) return fail('audience');
    if (sensitivity && !SENSITIVITIES.includes(sensitivity)) return fail('sensitivity');
    if (locale && !KB_LOCALES.includes(locale)) return fail('locale');
    if (translation && !TRANSLATION_VIEWS.includes(translation)) return fail('translation', 400, { allowed: TRANSLATION_VIEWS });
    for (const [name, value] of [['sensitive', sensitive], ['synthetic', synthetic]]) if (value != null && !['true', 'false', true, false].includes(value)) return fail(name);
    let days = null;
    if (expiringWithinDays != null && expiringWithinDays !== '') {
      days = Number.parseInt(expiringWithinDays, 10);
      if (!Number.isInteger(days) || days < 0 || days > 3650) return fail('expiringWithinDays');
    }
    const truth = value => value === true || value === 'true';
    const at = +now();
    const rows = (await catalogue()).filter(a => {
      const newest = a.versions[0];
      if (categoryKey && a.categoryKey !== categoryKey) return false;
      if (status && !a.versions.some(v => v.status === status)) return false;
      if (productKey && !a.versions.some(v => v.productKey === String(productKey))) return false;
      if (state && a.state !== state) return false;
      if (audience && newest?.audience !== audience) return false;
      if (sensitivity && newest?.sensitivity !== sensitivity) return false;
      if (sensitive != null && (newest?.approvalPolicy === 'enhanced') !== truth(sensitive)) return false;
      if (synthetic != null && a.synthetic !== truth(synthetic)) return false;
      if (translation) {
        if (!newest || newest.displayState === STATUS.ARCHIVED) return false;
        if (!(locale ? [locale] : KB_LOCALES).some(l => newest.languageStatus[l] === translation)) return false;
      }
      if (days != null) {
        const end = a.inForceExpiresAt ? +new Date(a.inForceExpiresAt) : null;
        if (end == null || end < at || end > at + days * 86_400_000) return false;
      }
      if (q && !(a.articleKey.toLowerCase().includes(q) || a.versions.some(v => v.searchText.toLowerCase().includes(q)))) return false;
      return true;
    }).sort(byRecent);
    return { total: rows.length, limit: take, offset: skip, articles: rows.slice(skip, skip + take).map(strip) };
  });

  /** Names of the staff accounts behind a list of events, so history reads as people. Staff accounts only. */
  async function actorsOf(events) {
    const ids = [...new Set(events.map(e => e.actorId).filter(id => typeof id === 'string' && id))];
    if (!ids.length) return {};
    let rows = [];
    try { rows = await db('User').whereIn('id', ids).where({ userType: 'admin' }).select('id', 'displayName'); } catch { rows = []; }
    return Object.fromEntries(rows.map(r => [r.id, r.displayName ?? null]));
  }

  /**
   * The dashboard: counts read from the knowledge tables now. Nothing is estimated. Usage figures (questions asked,
   * answers given) do not exist while the customer assistant is off, and are reported as not collected.
   */
  const overview = user => as(user, ANY, async () => {
    const all = await catalogue();
    const real = all.filter(a => !a.synthetic);
    const count = (rows, test) => rows.filter(test).length;
    const open = a => a.versions[0] && a.versions[0].displayState !== STATUS.ARCHIVED && a.versions[0].displayState !== STATUS.WITHDRAWN;
    const summary = rows => ({
      articles: rows.length,
      byState: Object.fromEntries(DISPLAY_STATES.map(st => [st, count(rows, a => a.state === st)])),
      inForce: count(rows, a => a.inForceVersionId != null),
      awaitingTranslation: count(rows, a => open(a) && ['missing', 'draft', 'outdated'].includes(a.versions[0].languageStatus.sw)),
      awaitingNativeReview: count(rows, a => open(a) && a.versions[0].languageStatus.sw === 'pending_native_review'),
      englishAwaitingApproval: count(rows, a => open(a) && a.versions[0].languageStatus.en !== 'approved'),
      sensitive: count(rows, a => a.versions[0]?.approvalPolicy === 'enhanced'),
      // Language coverage of what is written: the newest version's text in that language is approved and current.
      englishApproved: count(rows, a => a.versions[0]?.languageStatus.en === 'approved'),
      kiswahiliApproved: count(rows, a => a.versions[0]?.languageStatus.sw === 'approved'),
    });
    const at = +now();
    const events = await db('AssistantArticleEvent').orderBy('at', 'desc').orderBy('seq', 'desc').limit(15)
      .select('articleId', 'versionId', 'action', 'actorId', 'at', 'fromStatus', 'toStatus', 'reason');
    const keyOf = Object.fromEntries(all.map(a => [a.id, a]));
    const register = registerSummary();
    return {
      generatedAt: new Date(at).toISOString(),
      knowledge: summary(real),
      synthetic: summary(all.filter(a => a.synthetic)),
      byCategory: Object.entries(KB_CATEGORIES).map(([key, name]) => ({
        key, name, sensitive: SENSITIVE_CATEGORIES.includes(key),
        articles: count(real, a => a.categoryKey === key), inForce: count(real, a => a.categoryKey === key && a.inForceVersionId != null),
        planned: count(FAQ_INVENTORY, i => i.categoryKey === key),
      })),
      recentActivity: events.map(e => ({ ...e, articleKey: keyOf[e.articleId]?.articleKey ?? null, synthetic: keyOf[e.articleId]?.synthetic ?? false })),
      actors: await actorsOf(events),
      upcomingExpirations: all.filter(a => a.inForceExpiresAt && +new Date(a.inForceExpiresAt) >= at && +new Date(a.inForceExpiresAt) <= at + 60 * 86_400_000)
        .sort((x, y) => +new Date(x.inForceExpiresAt) - +new Date(y.inForceExpiresAt)).slice(0, 20)
        .map(a => ({ articleId: a.id, articleKey: a.articleKey, title: a.title, expiresAt: a.inForceExpiresAt, synthetic: a.synthetic })),
      products: { total: register.length, confirmed: count(register, p => p.confirmation === 'confirmed'), awaitingConfirmation: count(register, p => p.confirmation === 'unconfirmed'), declined: count(register, p => p.confirmation === 'declined') },
      // Where real articles stand, each counted from the stored records (AI-2D2 §4.2). Nothing is a percentage.
      pipeline: pipelineOf(real),
      customerChannel: CUSTOMER_CHANNEL,
      planning: planningTotals(real),
      usage: { available: false, reason: 'not_collected_customer_assistant_is_off' },
    };
  });

  /**
   * A planned question is in exactly ONE place: drafted (a real article exists under its key), awaiting drafting
   * (planned as ready, nothing written yet) or blocked. So nothing is ever counted as both drafted and still to draft.
   */
  const planningStateOf = (item, realKeys) => (realKeys.has(item.articleKey) ? 'drafted' : item.readiness === 'ready_to_draft' ? 'awaiting_drafting' : 'blocked');
  function planningTotals(real) {
    const keys = new Set(real.map(a => a.articleKey));
    const inForce = new Set(real.filter(a => a.inForceVersionId != null).map(a => a.articleKey));
    const n = test => FAQ_INVENTORY.filter(test).length;
    const drafted = n(i => planningStateOf(i, keys) === 'drafted');
    const awaitingDrafting = n(i => planningStateOf(i, keys) === 'awaiting_drafting');
    return {
      planned: FAQ_INVENTORY.length, drafted, awaitingDrafting, blocked: n(i => planningStateOf(i, keys) === 'blocked'),
      // The planning record itself: what the first plan called ready, and what the owner has since returned to blocked.
      originallyReady: n(i => (i.originalReadiness ?? i.readiness) === 'ready_to_draft'), returnedToBlocked: n(i => (i.statusHistory ?? []).some(h => h.to === 'blocked')),
      // AI-2D3: questions the owner has since released for drafting by a drafting direction. Their decision still governs approval.
      releasedForDrafting: n(i => (i.statusHistory ?? []).some(h => h.to === 'ready_to_draft')),
      // Earlier names, kept for callers written against AI-2C: `written` is `drafted`, `readyToDraft` is `awaitingDrafting`.
      written: drafted, readyToDraft: awaitingDrafting,
      inForce: n(i => inForce.has(i.articleKey)),
    };
  }
  function pipelineOf(real) {
    const n = test => real.filter(test).length;
    const newest = a => a.versions[0] ?? null;
    const publishedReal = real.filter(a => a.inForceVersionId != null);
    return {
      written: real.length,
      awaitingReview: n(a => a.state === STATUS.PENDING_REVIEW),
      changesRequested: n(a => a.state === STATUS.CHANGES_REQUESTED),
      awaitingBusinessDecisions: FAQ_INVENTORY.filter(i => planningStateOf(i, new Set(real.map(a => a.articleKey))) === 'blocked').length,
      approved: n(a => a.state === STATUS.APPROVED),
      // Approved, English approved and the source checked: nothing but the publish step is left.
      publicationReady: n(a => a.state === STATUS.APPROVED && newest(a)?.languageStatus.en === 'approved' && newest(a)?.sourceVerifiedAt != null),
      published: publishedReal.length,
      // Published AND a customer channel exists. There is no channel, so this is 0 whatever is published.
      customerEligible: CUSTOMER_CHANNEL.available ? publishedReal.length : 0,
      translation: { english: n(a => newest(a)?.languageStatus.en === 'approved'), kiswahili: n(a => newest(a)?.languageStatus.sw === 'approved'), of: real.length },
    };
  }

  /** Every recorded step, newest first, a page at a time (the dashboard's "View all activity"). Read-only. */
  const activity = (user, query = {}) => as(user, ANY, async () => {
    const limit = Math.min(200, Math.max(1, Number.parseInt(query.limit, 10) || 50));
    const offset = Math.max(0, Number.parseInt(query.offset, 10) || 0);
    const [{ count: total }] = await db('AssistantArticleEvent').count({ count: '*' });
    const events = await db('AssistantArticleEvent').orderBy('at', 'desc').orderBy('seq', 'desc').limit(limit).offset(offset)
      .select('articleId', 'versionId', 'action', 'actorId', 'at', 'fromStatus', 'toStatus', 'reason');
    const keyOf = Object.fromEntries((await catalogue()).map(a => [a.id, a]));
    return {
      events: events.map(e => ({ ...e, articleKey: keyOf[e.articleId]?.articleKey ?? null, synthetic: keyOf[e.articleId]?.synthetic ?? false })),
      actors: await actorsOf(events), total: Number(total), limit, offset,
    };
  });

  /** The planned FAQ inventory (a planning document, not knowledge) with what has since been written. */
  const readiness = user => as(user, ANY, async () => {
    const all = await catalogue();
    const written = Object.fromEntries(all.map(a => [a.articleKey, a]));
    const realKeys = new Set(all.filter(a => !a.synthetic).map(a => a.articleKey));
    const items = FAQ_INVENTORY.map(i => ({ ...i, planningState: planningStateOf(i, realKeys), categoryName: KB_CATEGORIES[i.categoryKey] ?? null, article: written[i.articleKey] ? { id: written[i.articleKey].id, state: written[i.articleKey].state, inForce: written[i.articleKey].inForceVersionId != null } : null }));
    const tally = (pick) => { const out = {}; for (const i of items) { const k = pick(i) ?? 'none'; out[k] = (out[k] ?? 0) + 1; } return out; };
    return {
      source: 'docs/ai/flexi-faq-inventory-first-100.md', isPlanningData: true,
      totals: {
        ...planningTotals(all.filter(a => !a.synthetic)),
        missingDecision: items.filter(i => i.missingDecision).length, missingSource: items.filter(i => !i.hasSource).length,
        needsEnglish: items.filter(i => !i.article).length, needsKiswahili: items.length - items.filter(i => i.article && written[i.articleKey].versions[0]?.languageStatus.sw === 'approved').length,
      },
      bySensitivity: tally(i => i.sensitivity), byOwner: tally(i => i.businessOwner), byCategory: tally(i => i.categoryKey), byAudience: tally(i => i.audience),
      // AI-2D3: the open business decisions, each with the questions it holds, most blocking first. `owners` are the
      // PROPOSED owners from the planning document; nobody is assigned by this list.
      decisions: KNOWLEDGE_DECISIONS.map((d) => {
        const held = items.filter(i => i.decisionId === d.id);
        return { id: d.id, wave: d.wave, question: d.question, owners: [...new Set(held.map(i => i.businessOwner).filter(Boolean))].sort(),
          questions: held.length, blocked: held.filter(i => i.planningState === 'blocked').length, drafted: held.filter(i => i.planningState === 'drafted').length,
          articleKeys: held.map(i => i.articleKey) };
      }).sort((x, y) => y.blocked - x.blocked || (x.id < y.id ? -1 : 1)),
      items,
    };
  });

  /** The signed-in staff member's own knowledge permissions, read from the stored account. */
  const me = user => as(user, ANY, async actor => {
    return { userId: actor.id, permissions: actor.permissions, all: KNOWLEDGE_SCOPES };
  });

  const get = (user, articleId) => as(user, ANY, async () => {
    const found = await store.inspect(String(articleId));
    return found?.article ? { ...found, synthetic: isSynthetic({ articleKey: found.article.articleKey, sourceRef: found.versions[0]?.sourceRef }), actors: await actorsOf(found.events) } : fail('article_not_found', 404);
  });
  const history = (user, articleId) => as(user, ANY, async () => {
    const found = await store.inspect(String(articleId));
    return found?.article ? { articleId: found.article.id, events: found.events, actors: await actorsOf(found.events) } : fail('article_not_found', 404);
  });

  const create = (user, body) => as(user, [P.AUTHOR], async actor => done(await store.createArticle(body ?? {}, actor)));
  const newVersion = (user, articleId, body) => as(user, [P.AUTHOR], async actor => done(await store.createVersion(String(articleId), { fromVersionId: body?.fromVersionId ?? null }, actor)));
  const editControls = (user, versionId, body) => as(user, [P.AUTHOR], async actor => {
    const { expectedRevision = null, ...patch } = body ?? {};
    return done(await store.updateControls(String(versionId), patch, actor, { expectedRevision }));
  });
  /** English is the author's; every other language is a translator's. */
  const saveWords = (user, versionId, locale, body) => as(user, [locale === 'en' ? P.AUTHOR : P.TRANSLATE], async actor => {
    const { expectedRevision = null, forNativeReview = false, ...words } = body ?? {};
    return done(await store.saveTranslation(String(versionId), { ...words, locale }, actor, { expectedRevision, forNativeReview: forNativeReview === true }));
  });
  const approveWords = (user, versionId, locale, body) => as(user, [P.TRANSLATION_REVIEW], async actor =>
    done(await store.approveTranslation(String(versionId), locale, actor, { expectedRevision: body?.expectedRevision ?? null })));

  /** One lifecycle step. The permission each needs is in TRANSITIONS; the store refuses the rest. */
  const act = (user, versionId, action, body) => {
    if (!STAFF_ACTIONS.includes(action)) return fail('unknown_action', 404);
    return as(user, [TRANSITIONS[action].permission], async actor => done(await store.act(String(versionId), action, {
      actor, reason: body?.reason ?? null, expectedRevision: body?.expectedRevision ?? null, acknowledgeGap: body?.acknowledgeGap === true,
    })));
  };
  /** Publish for a later date: sets the start (and optional end) and publishes, which the lifecycle stores as "scheduled". */
  const schedule = (user, versionId, body) => as(user, [P.PUBLISH], async actor => {
    const at = new Date(body?.effectiveAt ?? NaN);
    if (Number.isNaN(+at) || at <= now()) return fail('effectiveAt_must_be_in_the_future');
    const found = await db(V).where({ id: String(versionId) }).first('effectiveAt', 'expiresAt', 'status');
    if (!found) return fail('version_not_found', 404);
    // The dates are part of what was reviewed. Publishing never changes them; a different date goes back through review.
    if (!found.effectiveAt || +new Date(found.effectiveAt) !== +at) return fail('effectiveAt_differs_from_reviewed_version', 409, { reviewedEffectiveAt: found.effectiveAt ?? null });
    return done(await store.act(String(versionId), 'publish', { actor, expectedRevision: body?.expectedRevision ?? null, acknowledgeGap: body?.acknowledgeGap === true }));
  });

  /** The product register with today's decisions for a guest. Reads only; changes nothing. */
  const products = user => as(user, ANY, async () => {
    const runtime = readRuntimeControls();
    const env = resolveEnvironment();
    return {
      environment: env.environment, environmentProblem: env.problem ?? null, runtimeControls: runtime,
      confirmationLevels: CONFIRMATION_LEVELS, readOnly: true,
      products: registerSummary().map(p => ({
        ...p,
        // Planning notes from docs/ai/flexi-product-confirmation-register.md: proposals, not decisions.
        name: PRODUCT_NOTES[p.productKey]?.name ?? p.productKey, authoritativeService: PRODUCT_NOTES[p.productKey]?.authoritativeService ?? null,
        audienceNote: PRODUCT_NOTES[p.productKey]?.audience ?? null, commercialRestrictions: PRODUCT_NOTES[p.productKey]?.commercialRestrictions ?? null,
        proposedOwner: PRODUCT_NOTES[p.productKey]?.proposedOwner ?? null, decisionRequired: PRODUCT_NOTES[p.productKey]?.decisionRequired ?? null,
        controlsNow: Object.fromEntries(p.controls.map(name => [name, Object.hasOwn(runtime, name) ? runtime[name] : null])),
        guestDecisions: Object.fromEntries(Object.entries(availabilityMatrix({ productKey: p.productKey, environment: env.environment, runtime, session: null }))
          .map(([permission, d]) => [permission, { allowed: d.allowed, reasons: d.reasons }])),
      })),
    };
  });

  /**
   * What would Flexi say? A dry run of retrieval for a made-up caller under stated assumptions.
   *   body: { query?, key?, locale?, as?: 'guest' | 'member' | 'gym_owner' | 'trainer' | 'vendor', filters?,
   *           assume?: { environment?, controls?: { NAME: boolean }, products?: { key: { classification?, confirmation?, confirmationLevel?, commercialContent? } },
   *                      pilotMember?: boolean, eligible?: boolean, commerciallyAvailable?: boolean } }
   * The caller is invented here ({ sub: 'simulated' }): no account is looked up, no customer table is read, and the
   * signed-in staff member's own privileges are not used. Assumptions live for this one call; no switch, setting or
   * register entry is changed.
   */
  // `internal` is never taken from a request: only the review workspace passes it, for its staff-only draft simulation
  // (rows built from drafts, an opened register) and for language entries a second person has approved.
  const simulate = (user, body, internal = null) => as(user, ANY, async () => {
    const b = body ?? {};
    const who = b.as ?? 'guest';
    if (!Object.hasOwn(SIMULATED_CALLERS, who)) return fail('as', 400, { allowed: Object.keys(SIMULATED_CALLERS) });
    const locale = b.locale ?? 'en';
    if (!KB_LOCALES.includes(locale)) return fail('locale');
    if (b.query != null && (typeof b.query !== 'string' || b.query.length > 1000)) return fail('query');
    if (b.key != null && (typeof b.key !== 'string' || b.key.length > 80)) return fail('key');
    const assume = b.assume ?? {};
    if (assume.environment != null && !ENVIRONMENTS.includes(assume.environment)) return fail('assume.environment', 400, { allowed: ENVIRONMENTS });
    const realRuntime = readRuntimeControls();
    const controls = {};
    for (const [name, value] of Object.entries(assume.controls ?? {})) {
      if (!RUNTIME_CONTROL_NAMES.includes(name) || typeof value !== 'boolean') return fail('assume.controls', 400, { allowed: RUNTIME_CONTROL_NAMES });
      controls[name] = value;
    }
    const register = { ...PRODUCT_REGISTER, ...(internal?.register ?? {}) };
    for (const [key, change] of Object.entries(assume.products ?? {})) {
      if (!Object.hasOwn(PRODUCT_REGISTER, key)) return fail('assume.products', 400, { unknown: key });
      if (change?.classification != null && !CLASSIFICATIONS.includes(change.classification)) return fail('assume.products.classification', 400, { allowed: CLASSIFICATIONS });
      if (change?.confirmation != null && !CONFIRMATION_STATES.includes(change.confirmation)) return fail('assume.products.confirmation', 400, { allowed: CONFIRMATION_STATES });
      if (change?.confirmationLevel != null && !CONFIRMATION_LEVEL_NAMES.includes(change.confirmationLevel)) return fail('assume.products.confirmationLevel', 400, { allowed: CONFIRMATION_LEVEL_NAMES });
      if (change?.commercialContent != null && (typeof change.commercialContent !== 'boolean' || change.confirmationLevel == null)) return fail('assume.products.commercialContent', 400, { needs: 'a boolean, together with confirmationLevel' });
      register[key] = {
        ...PRODUCT_REGISTER[key],
        ...(change?.classification ? { classification: change.classification } : {}),
        ...(change?.confirmation ? { confirmation: { status: change.confirmation, by: 'simulation' } } : {}),
        // A level is a confirmation at that level, for this one request.
        // AI-2D4: `commercialContent` stands for the SEPARATE commercial confirmation an educational-level entry
        // needs before commercially sensitive content may be served. Assumed for this one request, like the level.
        ...(change?.confirmationLevel ? { confirmation: { status: 'confirmed', level: change.confirmationLevel, by: 'simulation', ...(change.commercialContent === true ? { commercialContent: true } : {}) } } : {}),
      };
    }
    const realEnvironment = resolveEnvironment().environment;
    const used = { environment: assume.environment ?? realEnvironment, runtime: { ...realRuntime, ...(internal?.runtime ?? {}), ...controls }, register };
    const role = SIMULATED_CALLERS[who];
    const result = await retrieval.retrieve({
      query: b.query ?? '', key: b.key ?? null, journey: typeof internal?.journey === 'string' ? internal.journey : null, locale, filters: b.filters ?? {},
      session: role ? { sub: 'simulated', userType: role } : null,
      pilot: typeof assume.pilotMember === 'boolean' ? { member: assume.pilotMember } : null,
      eligibility: typeof assume.eligible === 'boolean' ? { allowed: assume.eligible } : null,
      commercial: typeof assume.commerciallyAvailable === 'boolean' ? { available: assume.commerciallyAvailable } : null,
      assume: used,
      ...(internal?.rows ? { rows: internal.rows } : {}), ...(internal?.lexicon ? { lexicon: internal.lexicon } : {}),
    });
    const d = result.diagnostics;
    const reply = customerReply(result.customer);
    const subject = d.matched ?? d.blocked?.[0] ?? null;
    // What staff need to judge the result: where the answer comes from, what the product's standing is under this request's assumptions, and
    // how far each language has got. Read for staff only; none of it is in the customer reply.
    let about = null;
    let subjectSynthetic = false;
    const anyAssumed = (assume.environment != null && assume.environment !== realEnvironment) || Object.keys(controls).length > 0 || Object.keys(assume.products ?? {}).length > 0
      || typeof assume.pilotMember === 'boolean' || typeof assume.eligible === 'boolean' || typeof assume.commerciallyAvailable === 'boolean';
    if (subject) {
      subjectSynthetic = (await catalogue()).find(a => a.articleKey === subject.articleKey)?.synthetic === true;
      const stored = (await catalogue()).find(a => a.articleKey === subject.articleKey)?.versions.find(v => v.version === subject.version) ?? null;
      const product = registerSummary(register).find(x => x.productKey === subject.productKey) ?? null;
      about = {
        articleKey: subject.articleKey, version: subject.version, productKey: subject.productKey, capability: stored?.capability ?? null,
        sourceRef: stored?.sourceRef ?? null, sourceVerifiedAt: stored?.sourceVerifiedAt ?? null, sensitivity: stored?.sensitivity ?? null,
        languageStatus: stored?.languageStatus ?? null,
        classification: product?.classification ?? null, confirmation: product?.confirmation ?? null, confirmationLevel: product?.confirmationLevel?.effective ?? null,
        controls: Object.fromEntries((product?.controls ?? []).map(name => [name, used.runtime[name] === true])),
      };
    }
    return {
      simulated: true, subject: about,
      caller: { as: who, role, signedIn: Boolean(role), locale },
      assumptions: {
        environment: used.environment, environmentIsAssumed: assume.environment != null,
        controlsAssumed: controls, productsAssumed: Object.keys(assume.products ?? {}),
        pilotMember: assume.pilotMember ?? null, eligible: assume.eligible ?? null, commerciallyAvailable: assume.commerciallyAvailable ?? null,
      },
      outcome: result.outcome,
      matched: d.matched ? { articleKey: d.matched.articleKey, version: d.matched.version, language: d.matched.servedLocale, matchedInLanguage: d.matched.matchedLocale, matchReason: d.matched.matchReason, matchPoints: d.matched.score, matchDetail: d.matched.matchDetail } : null,
      restrictions: (d.blocked ?? []).map(c => ({ articleKey: c.articleKey, version: c.version, productKey: c.productKey, matchPoints: c.score, reasons: c.reasons, classification: c.classification })),
      availability: d.availability ? { productKey: subject?.productKey ?? null, allowed: d.availability.allowed, classification: d.availability.classification, reasons: d.availability.reasons } : null,
      productPermissions: subject?.productKey ? Object.fromEntries(Object.entries(availabilityMatrix({
        productKey: subject.productKey, register, environment: used.environment, runtime: used.runtime,
        session: role ? { sub: 'simulated', userType: role } : null,
        pilot: typeof assume.pilotMember === 'boolean' ? { member: assume.pilotMember } : null,
      })).filter(([p]) => PERMISSIONS.includes(p)).map(([p, v]) => [p, { allowed: v.allowed, reasons: v.reasons }])) : null,
      reasonCodes: d.reasonCodes ?? [],
      // AI-2E: why a single matching article was or was not given as a direct answer (staff diagnostics only).
      direct: d.direct ?? null, notOffered: d.notOffered ?? [],
      candidates: d.candidates ?? [],
      // AI-3A (staff diagnostics): the articles this made-up caller may be shown at all, by key.
      eligible: d.eligible ?? [],
      query: d.query ?? null, thresholds: d.thresholds ?? null, considered: d.considered ?? 0, showable: d.showable ?? 0,
      proposedCustomerResponse: reply,
      // `eligible` is the knowledge rules' verdict for THIS request (made-up caller, any assumptions included). It is not
      // a statement about real customers: that is `actualCustomerEligible`, with the classification and the checks behind it.
      customerDisplay: {
        eligible: result.outcome === OUTCOMES.HIGH_CONFIDENCE, kind: reply.kind,
        ...classifyEligibility({ answered: result.outcome === OUTCOMES.HIGH_CONFIDENCE, hasSubject: Boolean(subject), synthetic: subjectSynthetic, assumed: anyAssumed || Boolean(internal?.rows), channelAvailable: CUSTOMER_CHANNEL.available }),
        channel: CUSTOMER_CHANNEL,
      },
      matchPointsAreNotProbabilities: true,
    };
  });

  /**
   * Draft preview (AI-2D1). How ONE version's words would read to a customer, for the staff who write and check them.
   *   body: { locale? }
   * It is built from that version's stored words and nothing else: retrieval is not called, no question is matched,
   * nothing is written, and the version's status, approvals and dates are not touched. So a preview can never make an
   * unpublished article answer a customer question: the only way into customer retrieval is still approval,
   * publication and the in-force date (knowledge-retrieval.mjs). The result says so in `mode` and `customerEligible`,
   * and lists what still stands between this version and publication.
   * People who only hold the view permission are refused: the preview is for those who write, translate or decide.
   */
  const PREVIEW_PERMISSIONS = [P.AUTHOR, P.REVIEW, P.PUBLISH, P.TRANSLATE, P.TRANSLATION_REVIEW];
  const previewDraft = (user, versionId, body) => as(user, PREVIEW_PERMISSIONS, async () => {
    const locale = body?.locale ?? 'en';
    if (!KB_LOCALES.includes(locale)) return fail('locale');
    const row = typeof versionId === 'string' ? await db('AssistantArticleVersion').where({ id: versionId }).first() : null;
    if (!row) return fail('version_not_found', 404);
    const found = await store.inspect(row.articleId);
    const version = found?.versions.find(v => v.id === versionId);
    if (!version) return fail('version_not_found', 404);
    const words = version.translations.find(t => t.locale === locale) ?? null;
    const english = version.translations.find(t => t.locale === 'en') ?? null;
    const inForce = found.inForceVersionId === version.id;
    const synthetic = isSynthetic({ articleKey: found.article.articleKey, sourceRef: version.sourceRef });
    // What still stands between these words and a customer. Read-only facts about this version; nothing is decided here.
    const outstanding = [];
    if (!english) outstanding.push('english_text_missing');
    if (!words) outstanding.push('language_text_missing');
    else if (words.reviewStatus !== 'approved') outstanding.push('language_not_approved');
    if (!['approved', 'scheduled', 'published'].includes(version.status)) outstanding.push('version_not_approved');
    if (!['scheduled', 'published'].includes(version.status)) outstanding.push('version_not_published');
    if (version.approvalPolicy === 'enhanced' && !version.sourceVerifiedAt) outstanding.push('source_not_verified');
    if (!inForce) outstanding.push('not_in_force');
    return {
      preview: true,
      // 'draft_preview' for anything a customer cannot be served; 'in_force' when this exact version is the one being served.
      mode: inForce && !outstanding.length ? 'in_force' : 'draft_preview',
      // In force is the version's own state. Whether a real customer could receive it also needs an actual (not
      // synthetic) record and a customer channel: see `classification`.
      customerEligible: inForce && !outstanding.length && !synthetic && CUSTOMER_CHANNEL.available,
      classification: !(inForce && !outstanding.length) ? 'draft_preview_only' : synthetic ? 'simulation_only' : CUSTOMER_CHANNEL.available ? 'customer_eligible' : 'approved_but_restricted',
      channel: CUSTOMER_CHANNEL,
      synthetic,
      article: { articleId: found.article.id, articleKey: found.article.articleKey, categoryKey: found.article.categoryKey },
      version: { versionId: version.id, version: version.version, status: version.status, displayState: version.displayState, revision: version.revision,
        productKey: version.productKey, audience: version.audience, authorisedRoles: version.authorisedRoles ?? [], sensitivity: version.sensitivity,
        capability: version.capability, requiredFlags: version.requiredFlags ?? [], sourceRef: version.sourceRef, sourceVerifiedAt: version.sourceVerifiedAt ?? null },
      locale,
      languageStatus: words?.reviewStatus ?? 'missing',
      // The words exactly as stored, in the shape a customer reply has. No fallback to another language: a missing
      // language is shown as missing, never filled in.
      response: words ? { kind: 'answer', locale, title: words.title, question: words.question, text: words.answer, notice: null, options: [], actions: [] } : null,
      outstanding,
    };
  });

  return { actorOf, categories, list, overview, activity, readiness, me, get, history, create, newVersion, editControls, saveWords, approveWords, act, schedule, products, simulate, previewDraft };
}
