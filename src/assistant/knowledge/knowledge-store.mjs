// Flexi (AI-2A) · the knowledge base in Postgres: create, version, translate, and move through the lifecycle.
// DORMANT: nothing imports this at start-up (it is not in src/bootstrap/services.mjs) and no route reaches it.
// AI-2B adds retrieval and the review workflow's API on top; AI-2C adds the portal. Rules: knowledge-rules.mjs.
import { randomUUID } from 'node:crypto';
import {
  KB_PERMISSIONS as P, STATUS, OPEN_STATUSES, EDITABLE_STATUSES, planTransition, servableContent,
  validateArticleControls, validateTranslation, displayState,
} from './knowledge-rules.mjs';

const fail = (error, status = 400, extra = {}) => ({ ok: false, error, status, ...extra });
const json = v => JSON.stringify(v ?? []);
const SERVED = [STATUS.PUBLISHED, STATUS.SUSPENDED];
const CONTROL_FIELDS = ['audience', 'authorisedRoles', 'productKey', 'requiredFlags', 'sourceRef', 'sourceVersion', 'sourceVerifiedAt', 'effectiveAt', 'expiresAt'];

/**
 * @param {{ db: import('knex').Knex, now?: () => Date, knownProducts?: string[], knownControls?: string[] }} deps
 *   `knownProducts` / `knownControls`: when given, an article may only name a product in the register and runtime
 *   controls that exist, so a typing mistake is caught when it is written, not when a customer asks.
 * Every method takes `actor = { id, permissions: string[] }` from the caller's verified session.
 */
export function createKnowledgeStore({ db, now = () => new Date(), knownProducts = null, knownControls = null }) {
  const can = (actor, permission) => Boolean(actor && typeof actor.id === 'string' && actor.id && Array.isArray(actor.permissions) && actor.permissions.includes(permission));
  const event = (trx, row) => trx('AssistantArticleEvent').insert({ id: randomUUID(), ...row });
  const versionRow = (controls, extra) => ({
    audience: controls.audience, authorisedRoles: json(controls.authorisedRoles), productKey: controls.productKey,
    requiredFlags: json(controls.requiredFlags), sourceRef: String(controls.sourceRef).trim(), sourceVersion: controls.sourceVersion ?? null,
    sourceVerifiedAt: controls.sourceVerifiedAt ?? null, effectiveAt: controls.effectiveAt ?? null, expiresAt: controls.expiresAt ?? null, ...extra,
  });
  const translationRow = (t, extra) => ({
    locale: t.locale, title: t.title.trim(), question: t.question.trim(), answer: t.answer.trim(),
    alternativeQuestions: json(t.alternativeQuestions), keywords: json(t.keywords), ...extra,
  });

  /** A new article with its first version (a draft) and the words supplied. */
  async function createArticle(input, actor) {
    if (!can(actor, P.AUTHOR)) return fail('permission_denied', 403, { needs: P.AUTHOR });
    const problems = validateArticleControls(input, { knownProducts, knownControls });
    const translations = Array.isArray(input?.translations) ? input.translations : [];
    translations.forEach(t => problems.push(...validateTranslation(t).map(p => `${t?.locale ?? '?'}.${p}`)));
    if (new Set(translations.map(t => t?.locale)).size !== translations.length) problems.push('translations_duplicate_locale');
    if (problems.length) return fail('invalid_article', 400, { problems });
    const at = now();
    const articleId = randomUUID(); const versionId = randomUUID();
    try {
      await db.transaction(async (trx) => {
        await trx('AssistantArticle').insert({ id: articleId, articleKey: input.articleKey, categoryKey: input.categoryKey, createdBy: actor.id, createdAt: at, updatedAt: at });
        await trx('AssistantArticleVersion').insert(versionRow(input, { id: versionId, articleId, version: 1, status: STATUS.DRAFT, authorId: actor.id, createdAt: at, updatedAt: at }));
        for (const t of translations) {
          await trx('AssistantArticleTranslation').insert(translationRow(t, { id: randomUUID(), versionId, reviewStatus: 'draft', translatedBy: actor.id, createdAt: at, updatedAt: at }));
        }
        await event(trx, { articleId, versionId, at, actorId: actor.id, action: 'created', toStatus: STATUS.DRAFT });
      });
    } catch (e) {
      if (e?.code === '23505' && /articlekey/i.test(String(e.constraint))) return fail('duplicate_article_key', 409);
      throw e;
    }
    return { ok: true, articleId, versionId, version: 1 };
  }

  /**
   * A new draft version of an existing article, copied from `fromVersionId` (default: the latest). This is how
   * published words are changed, and how a withdrawn or archived version is restored: the copy is a draft and goes
   * through review again. The version being served stays as it is until the new one is published.
   */
  async function createVersion(articleId, { fromVersionId = null } = {}, actor) {
    if (!can(actor, P.AUTHOR)) return fail('permission_denied', 403, { needs: P.AUTHOR });
    const at = now();
    try {
      return await db.transaction(async (trx) => {
        const article = await trx('AssistantArticle').where({ id: articleId }).forUpdate().first();
        if (!article) return fail('not_found', 404);
        const versions = await trx('AssistantArticleVersion').where({ articleId }).orderBy('version', 'desc');
        if (versions.some(v => OPEN_STATUSES.includes(v.status))) return fail('open_version_exists', 409);
        const source = fromVersionId ? versions.find(v => v.id === fromVersionId) : versions[0];
        if (!source) return fail('source_version_not_found', 404);
        const versionId = randomUUID(); const version = versions[0].version + 1;
        await trx('AssistantArticleVersion').insert(versionRow(source, { id: versionId, articleId, version, status: STATUS.DRAFT, authorId: actor.id, createdAt: at, updatedAt: at }));
        const words = await trx('AssistantArticleTranslation').where({ versionId: source.id });
        for (const t of words) {
          // Approved words stay approved while they are unchanged; editing them (saveTranslation) resets that.
          await trx('AssistantArticleTranslation').insert(translationRow(t, {
            id: randomUUID(), versionId, reviewStatus: t.reviewStatus, translatedBy: t.translatedBy, reviewedBy: t.reviewedBy, reviewedAt: t.reviewedAt, createdAt: at, updatedAt: at,
          }));
        }
        await trx('AssistantArticle').where({ id: articleId }).update({ updatedAt: at });
        await event(trx, { articleId, versionId, at, actorId: actor.id, action: source.id === versions[0].id ? 'version_created' : 'version_restored', toStatus: STATUS.DRAFT, reason: `from version ${source.version}` });
        return { ok: true, versionId, version };
      });
    } catch (e) {
      if (e?.code === '23505') return fail('open_version_exists', 409);
      throw e;
    }
  }

  /** Change who may see a draft, what it depends on, its source or its dates. Only a draft can be changed. */
  async function updateControls(versionId, patch, actor) {
    if (!can(actor, P.AUTHOR)) return fail('permission_denied', 403, { needs: P.AUTHOR });
    return db.transaction(async (trx) => {
      const version = await trx('AssistantArticleVersion').where({ id: versionId }).forUpdate().first();
      if (!version) return fail('not_found', 404);
      if (!EDITABLE_STATUSES.includes(version.status)) return fail('not_editable', 409, { status: version.status });
      const article = await trx('AssistantArticle').where({ id: version.articleId }).first();
      const merged = { ...version, ...Object.fromEntries(CONTROL_FIELDS.filter(f => Object.hasOwn(patch ?? {}, f)).map(f => [f, patch[f]])), articleKey: article.articleKey, categoryKey: article.categoryKey };
      const problems = validateArticleControls(merged, { knownProducts, knownControls });
      if (problems.length) return fail('invalid_article', 400, { problems });
      const at = now();
      await trx('AssistantArticleVersion').where({ id: versionId }).update(versionRow(merged, { updatedAt: at }));
      await event(trx, { articleId: version.articleId, versionId, at, actorId: actor.id, action: 'controls_updated' });
      return { ok: true };
    });
  }

  /**
   * Write or replace one language's words. Words that are not yet approved can be written at any time before the
   * version is withdrawn or archived (a Kiswahili text often arrives after the English is live); approved words
   * can only be replaced on a draft, and replacing them clears their approval.
   */
  async function saveTranslation(versionId, input, actor, { forNativeReview = false } = {}) {
    if (!can(actor, P.TRANSLATE) && !can(actor, P.AUTHOR)) return fail('permission_denied', 403, { needs: P.TRANSLATE });
    const problems = validateTranslation(input);
    if (problems.length) return fail('invalid_translation', 400, { problems });
    return db.transaction(async (trx) => {
      const version = await trx('AssistantArticleVersion').where({ id: versionId }).forUpdate().first();
      if (!version) return fail('not_found', 404);
      if ([STATUS.WITHDRAWN, STATUS.ARCHIVED].includes(version.status)) return fail('not_editable', 409, { status: version.status });
      const existing = await trx('AssistantArticleTranslation').where({ versionId, locale: input.locale }).first();
      if (existing?.reviewStatus === 'approved' && !EDITABLE_STATUSES.includes(version.status)) return fail('approved_text_is_locked', 409);
      // English is what the version's reviewer read, so it cannot change under them either.
      if (input.locale === 'en' && !EDITABLE_STATUSES.includes(version.status)) return fail('not_editable', 409, { status: version.status });
      const at = now();
      const row = translationRow(input, { reviewStatus: forNativeReview ? 'pending_native_review' : 'draft', translatedBy: actor.id, reviewedBy: null, reviewedAt: null, updatedAt: at });
      if (existing) await trx('AssistantArticleTranslation').where({ id: existing.id }).update(row);
      else await trx('AssistantArticleTranslation').insert({ ...row, id: randomUUID(), versionId, createdAt: at });
      await event(trx, { articleId: version.articleId, versionId, at, actorId: actor.id, action: 'translation_saved', locale: input.locale });
      return { ok: true };
    });
  }

  /** Approve one language's words. Never by the person who wrote them. */
  async function approveTranslation(versionId, locale, actor) {
    if (!can(actor, P.TRANSLATION_REVIEW)) return fail('permission_denied', 403, { needs: P.TRANSLATION_REVIEW });
    return db.transaction(async (trx) => {
      const version = await trx('AssistantArticleVersion').where({ id: versionId }).forUpdate().first();
      if (!version) return fail('not_found', 404);
      if ([STATUS.WITHDRAWN, STATUS.ARCHIVED].includes(version.status)) return fail('not_editable', 409, { status: version.status });
      const t = await trx('AssistantArticleTranslation').where({ versionId, locale }).first();
      if (!t) return fail('translation_missing', 404);
      if (t.reviewStatus === 'approved') return fail('already_approved', 409);
      if (t.translatedBy === actor.id) return fail('translator_cannot_approve_own_text', 403);
      const at = now();
      await trx('AssistantArticleTranslation').where({ id: t.id }).update({ reviewStatus: 'approved', reviewedBy: actor.id, reviewedAt: at, updatedAt: at });
      await event(trx, { articleId: version.articleId, versionId, at, actorId: actor.id, action: 'translation_approved', locale });
      return { ok: true };
    });
  }

  /** One lifecycle step (submit, approve, publish, suspend, withdraw, …). Publishing replaces the version being served. */
  async function act(versionId, action, { actor, reason = null } = {}) {
    if (action === 'supersede') return fail('system_only', 403);
    try {
      return await db.transaction(async (trx) => {
        const found = await trx('AssistantArticleVersion').where({ id: versionId }).first();
        if (!found) return fail('not_found', 404);
        await trx('AssistantArticle').where({ id: found.articleId }).forUpdate().first();   // one lifecycle step per article at a time
        const version = await trx('AssistantArticleVersion').where({ id: versionId }).forUpdate().first();
        const translations = await trx('AssistantArticleTranslation').where({ versionId });
        const at = now();
        const plan = planTransition(version, action, { actor, now: at, reason, translations });
        if (!plan.ok) return plan;
        if (action === 'publish') {
          const served = await trx('AssistantArticleVersion').where({ articleId: version.articleId }).whereIn('status', SERVED).forUpdate();
          for (const old of served) {
            const out = planTransition(old, 'supersede', { now: at, system: true });
            if (!out.ok) return out;
            await trx('AssistantArticleVersion').where({ id: old.id }).update({ ...out.patch, supersededByVersionId: version.id });
            await event(trx, { articleId: old.articleId, versionId: old.id, at, actorId: actor.id, action: 'supersede', fromStatus: old.status, toStatus: out.patch.status, reason: `by version ${version.version}` });
          }
        }
        await trx('AssistantArticleVersion').where({ id: versionId }).update(plan.patch);
        await trx('AssistantArticle').where({ id: version.articleId }).update({ updatedAt: at });
        await event(trx, { articleId: version.articleId, versionId, at, actorId: plan.event.actorId, action, fromStatus: plan.event.fromStatus, toStatus: plan.event.toStatus, reason: plan.event.reason });
        return { ok: true, status: plan.patch.status };
      });
    } catch (e) {
      // The database's own maker-checker / state rules, should code above ever be wrong.
      if (e?.code === '23514' || e?.code === '23505') return fail('rejected_by_database_rule', 409, { constraint: e.constraint });
      throw e;
    }
  }

  /** Everything about one article for a reviewer: versions (newest first) with their display state and words, and the history. */
  async function inspect(articleId) {
    const article = await db('AssistantArticle').where({ id: articleId }).first();
    if (!article) return null;
    const versions = await db('AssistantArticleVersion').where({ articleId }).orderBy('version', 'desc');
    const words = versions.length ? await db('AssistantArticleTranslation').whereIn('versionId', versions.map(v => v.id)) : [];
    const events = await db('AssistantArticleEvent').where({ articleId }).orderBy('seq', 'asc');
    const at = now();
    return { article, versions: versions.map(v => ({ ...v, displayState: displayState(v, at), translations: words.filter(w => w.versionId === v.id) })), events };
  }

  /**
   * The words of one article for one caller and language, or the reasons they may not be shown. Content rules only:
   * the caller must still ask product-availability.mjs about the product (`productKey`, `requiredFlags`).
   */
  async function readForCaller(articleKey, { locale, session = null } = {}) {
    const article = typeof articleKey === 'string' ? await db('AssistantArticle').where({ articleKey }).first() : null;
    if (!article) return servableContent({ version: null, locale, session, now: now() });
    const version = await db('AssistantArticleVersion').where({ articleId: article.id, status: STATUS.PUBLISHED }).first();
    const translations = version ? await db('AssistantArticleTranslation').where({ versionId: version.id }) : [];
    const out = servableContent({ version: version ?? { status: STATUS.DRAFT }, translations, locale, session, now: now() });
    if (!out.servable) return out;
    const { title, question, answer } = out.translation;
    return { servable: true, articleKey, version: version.version, productKey: out.productKey, requiredFlags: out.requiredFlags, locale, title, question, answer };
  }

  return { createArticle, createVersion, updateControls, saveTranslation, approveTranslation, act, inspect, readForCaller };
}
