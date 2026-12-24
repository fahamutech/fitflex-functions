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
import { KB_PERMISSIONS as P, KB_CATEGORIES, KB_LOCALES, STORED_STATUSES, TRANSITIONS, SENSITIVE_CATEGORIES } from './knowledge-rules.mjs';
import { OUTCOMES } from './retrieval-rules.mjs';
import { customerReply } from './knowledge-copy.mjs';
import { PRODUCT_REGISTER, CLASSIFICATIONS, CONFIRMATION_STATES, ENVIRONMENTS, PERMISSIONS, availabilityMatrix, registerSummary } from '../product-availability.mjs';
import { RUNTIME_CONTROL_NAMES, readRuntimeControls, resolveEnvironment } from '../runtime-controls.mjs';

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
  }));

  /** Articles, newest change first. `q` looks in the key and in titles and questions of any language. */
  const list = (user, { q = null, categoryKey = null, status = null, productKey = null, limit = 50, offset = 0 } = {}) => as(user, ANY, async () => {
    const take = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
    const skip = Math.max(Number.parseInt(offset, 10) || 0, 0);
    // Control characters cannot be stored in text and are never part of a search; a NUL would make the database refuse the query.
    // eslint-disable-next-line no-control-regex
    if (typeof q === 'string') q = q.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) || null;
    else if (q != null) q = null;
    if (categoryKey && !Object.hasOwn(KB_CATEGORIES, categoryKey)) return fail('categoryKey');
    if (status && !STORED_STATUSES.includes(status)) return fail('status');
    const query = db(A).select(`${A}.id`, `${A}.articleKey`, `${A}.categoryKey`, `${A}.updatedAt`);
    if (categoryKey) query.where(`${A}.categoryKey`, categoryKey);
    if (status || productKey) {
      query.whereExists(function versions() {
        this.select(1).from(V).whereRaw('??.?? = ??.??', [V, 'articleId', A, 'id']);
        if (status) this.where(`${V}.status`, status);
        if (productKey) this.where(`${V}.productKey`, String(productKey));
      });
    }
    if (typeof q === 'string' && q.trim()) {
      const like = `%${q.trim().slice(0, 100).replace(/[\\%_]/g, m => `\\${m}`)}%`;
      query.where(function text() {
        this.where(`${A}.articleKey`, 'ilike', like).orWhereExists(function words() {
          this.select(1).from(T).join(V, `${V}.id`, `${T}.versionId`).whereRaw('??.?? = ??.??', [V, 'articleId', A, 'id'])
            .where(function either() { this.where(`${T}.title`, 'ilike', like).orWhere(`${T}.question`, 'ilike', like); });
        });
      });
    }
    const total = Number((await query.clone().clearSelect().count({ c: '*' }).first()).c);
    const rows = await query.orderBy(`${A}.updatedAt`, 'desc').orderBy(`${A}.articleKey`).limit(take).offset(skip);
    const ids = rows.map(r => r.id);
    const versions = ids.length ? await db(V).whereIn('articleId', ids).select('id', 'articleId', 'version', 'status', 'productKey', 'audience', 'sensitivity', 'approvalPolicy', 'effectiveAt', 'expiresAt', 'revision') : [];
    const titles = versions.length ? await db(T).whereIn('versionId', versions.map(v => v.id)).select('versionId', 'locale', 'title', 'reviewStatus') : [];
    return {
      total, limit: take, offset: skip,
      articles: rows.map(r => ({
        ...r,
        versions: versions.filter(v => v.articleId === r.id).sort((a, b) => b.version - a.version)
          .map(v => ({ ...v, languages: titles.filter(t => t.versionId === v.id).map(t => ({ locale: t.locale, title: t.title, reviewStatus: t.reviewStatus })) })),
      })),
    };
  });

  const get = (user, articleId) => as(user, ANY, async () => {
    const found = await store.inspect(String(articleId));
    return found?.article ? found : fail('article_not_found', 404);
  });
  const history = (user, articleId) => as(user, ANY, async () => {
    const found = await store.inspect(String(articleId));
    return found?.article ? { articleId: found.article.id, events: found.events } : fail('article_not_found', 404);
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
      products: registerSummary().map(p => ({
        ...p,
        guestDecisions: Object.fromEntries(Object.entries(availabilityMatrix({ productKey: p.productKey, environment: env.environment, runtime, session: null }))
          .map(([permission, d]) => [permission, { allowed: d.allowed, reasons: d.reasons }])),
      })),
    };
  });

  /**
   * What would Flexi say? A dry run of retrieval for a made-up caller under stated assumptions.
   *   body: { query?, key?, locale?, as?: 'guest' | 'member' | 'gym_owner' | 'trainer' | 'vendor', filters?,
   *           assume?: { environment?, controls?: { NAME: boolean }, products?: { key: { classification?, confirmation? } },
   *                      pilotMember?: boolean, eligible?: boolean, commerciallyAvailable?: boolean } }
   * The caller is invented here ({ sub: 'simulated' }): no account is looked up, no customer table is read, and the
   * signed-in staff member's own privileges are not used. Assumptions live for this one call; no switch, setting or
   * register entry is changed.
   */
  const simulate = (user, body) => as(user, ANY, async () => {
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
    const register = { ...PRODUCT_REGISTER };
    for (const [key, change] of Object.entries(assume.products ?? {})) {
      if (!Object.hasOwn(PRODUCT_REGISTER, key)) return fail('assume.products', 400, { unknown: key });
      if (change?.classification != null && !CLASSIFICATIONS.includes(change.classification)) return fail('assume.products.classification', 400, { allowed: CLASSIFICATIONS });
      if (change?.confirmation != null && !CONFIRMATION_STATES.includes(change.confirmation)) return fail('assume.products.confirmation', 400, { allowed: CONFIRMATION_STATES });
      register[key] = {
        ...PRODUCT_REGISTER[key],
        ...(change?.classification ? { classification: change.classification } : {}),
        ...(change?.confirmation ? { confirmation: { status: change.confirmation, by: 'simulation' } } : {}),
      };
    }
    const realEnvironment = resolveEnvironment().environment;
    const used = { environment: assume.environment ?? realEnvironment, runtime: { ...realRuntime, ...controls }, register };
    const role = SIMULATED_CALLERS[who];
    const result = await retrieval.retrieve({
      query: b.query ?? '', key: b.key ?? null, locale, filters: b.filters ?? {},
      session: role ? { sub: 'simulated', userType: role } : null,
      pilot: typeof assume.pilotMember === 'boolean' ? { member: assume.pilotMember } : null,
      eligibility: typeof assume.eligible === 'boolean' ? { allowed: assume.eligible } : null,
      commercial: typeof assume.commerciallyAvailable === 'boolean' ? { available: assume.commerciallyAvailable } : null,
      assume: used,
    });
    const d = result.diagnostics;
    const reply = customerReply(result.customer);
    const subject = d.matched ?? d.blocked?.[0] ?? null;
    return {
      simulated: true,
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
      candidates: d.candidates ?? [],
      query: d.query ?? null, thresholds: d.thresholds ?? null, considered: d.considered ?? 0, showable: d.showable ?? 0,
      proposedCustomerResponse: reply,
      customerDisplay: { eligible: result.outcome === OUTCOMES.HIGH_CONFIDENCE, kind: reply.kind },
      matchPointsAreNotProbabilities: true,
    };
  });

  return { actorOf, categories, list, get, history, create, newVersion, editControls, saveWords, approveWords, act, schedule, products, simulate };
}
