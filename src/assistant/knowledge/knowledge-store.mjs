// Flexi (AI-2A) · the knowledge base in Postgres: create, version, translate, and move through the lifecycle.
// DORMANT: nothing imports this at start-up (it is not in src/bootstrap/services.mjs) and no route reaches it.
// AI-2B adds retrieval and the review workflow's API on top; AI-2C adds the portal. Rules: knowledge-rules.mjs.
import { randomUUID } from 'node:crypto';
import {
  KB_PERMISSIONS as P, STATUS, OPEN_STATUSES, EDITABLE_STATUSES, LIVE_STATUSES, planTransition, servableContent,
  validateArticleControls, validateTranslation, displayState, versionInForce, approvalPolicyFor, textHash,
} from './knowledge-rules.mjs';

const fail = (error, status = 400, extra = {}) => ({ ok: false, error, status, ...extra });
const json = v => JSON.stringify(v ?? []);
const SERVED = [STATUS.PUBLISHED, STATUS.SUSPENDED];
const CONTROL_FIELDS = ['audience', 'authorisedRoles', 'productKey', 'requiredFlags', 'sensitivity', 'capability', 'sourceRef', 'sourceVersion', 'sourceVerifiedAt', 'effectiveAt', 'expiresAt'];
const V = 'AssistantArticleVersion'; const T = 'AssistantArticleTranslation'; const A = 'AssistantArticle';

/**
 * @param {{ db: import('knex').Knex, now?: () => Date, knownProducts?: string[], knownControls?: string[] }} deps
 *   `knownProducts` / `knownControls`: when given, an article may only name a product in the register and runtime
 *   controls that exist, so a typing mistake is caught when it is written, not when a customer asks.
 * Every method takes `actor = { id, permissions: string[] }` from the caller's verified session.
 *
 * Concurrency: every change takes the ARTICLE row lock first and the version row second, always in that order, so two
 * changes to one article run one after the other and cannot deadlock. A change may also say which `revision` of the
 * version it was made against (`expectedRevision`): if someone else changed the version in between, it is refused
 * with `stale_revision` instead of overwriting their work. The database's own rules (one version served, one in
 * preparation, maker-checker) hold whatever this code does.
 */
export function createKnowledgeStore({ db, now = () => new Date(), knownProducts = null, knownControls = null }) {
  const can = (actor, permission) => Boolean(actor && typeof actor.id === 'string' && actor.id && Array.isArray(actor.permissions) && actor.permissions.includes(permission));
  const event = (trx, row) => trx('AssistantArticleEvent').insert({ id: randomUUID(), ...row });
  const versionRow = (controls, extra) => ({
    audience: controls.audience, authorisedRoles: json(controls.authorisedRoles), productKey: controls.productKey,
    requiredFlags: json(controls.requiredFlags), sensitivity: controls.sensitivity ?? 'public', capability: controls.capability ?? 'explain',
    sourceRef: String(controls.sourceRef).trim(), sourceVersion: controls.sourceVersion ?? null,
    sourceVerifiedAt: controls.sourceVerifiedAt ?? null, effectiveAt: controls.effectiveAt ?? null, expiresAt: controls.expiresAt ?? null, ...extra,
  });
  const translationRow = (t, extra) => ({
    locale: t.locale, title: t.title.trim(), question: t.question.trim(), answer: t.answer.trim(),
    alternativeQuestions: json(t.alternativeQuestions), keywords: json(t.keywords), ...extra,
  });
  const stale = (version, expected) => expected != null && Number(expected) !== version.revision;
  const staleRevision = version => fail('stale_revision', 409, { revision: version.revision });

  /** The article lock, then the version lock. → the locked version row, or null. */
  async function lockVersion(trx, versionId) {
    const found = typeof versionId === 'string' ? await trx(V).where({ id: versionId }).first() : null;
    if (!found) return null;
    await trx(A).where({ id: found.articleId }).forUpdate().first();
    return trx(V).where({ id: versionId }).forUpdate().first();
  }
  const touch = (trx, version, at, patch = {}) => trx(V).where({ id: version.id }).update({ ...patch, revision: version.revision + 1, updatedAt: at });

  /**
   * Brings the stored rows in line with the dates: a scheduled version whose start has arrived becomes the published
   * one and the version it replaces is archived, in one step. Reads never wait for this (they work the same answer
   * out from the dates); it runs at the start of every change to the article so the lifecycle continues from the truth.
   * The caller holds the article lock.
   */
  async function settle(trx, articleId, at) {
    const live = await trx(V).where({ articleId }).whereIn('status', LIVE_STATUSES).forUpdate();
    const { version, replaced } = versionInForce(live, at);
    if (!version || version.status !== STATUS.SCHEDULED) return false;
    for (const old of replaced) {
      const out = planTransition(old, 'supersede', { now: at, system: true });
      if (!out.ok) throw new Error(`cannot supersede version ${old.version}`);
      await touch(trx, old, at, { status: out.patch.status, supersededByVersionId: version.id });
      await event(trx, { articleId, versionId: old.id, at, actorId: 'system', action: 'supersede', fromStatus: old.status, toStatus: out.patch.status, reason: `by version ${version.version}` });
    }
    await touch(trx, version, at, { status: STATUS.PUBLISHED });
    await event(trx, { articleId, versionId: version.id, at, actorId: 'system', action: 'activate', fromStatus: STATUS.SCHEDULED, toStatus: STATUS.PUBLISHED, reason: 'start date reached' });
    return true;
  }

  /** A new article with its first version (a draft) and the words supplied. */
  async function createArticle(input, actor) {
    if (!can(actor, P.AUTHOR)) return fail('permission_denied', 403, { needs: P.AUTHOR });
    const problems = validateArticleControls(input, { knownProducts, knownControls });
    const translations = Array.isArray(input?.translations) ? input.translations : [];
    translations.forEach(t => problems.push(...validateTranslation(t).map(p => `${t?.locale ?? '?'}.${p}`)));
    if (new Set(translations.map(t => t?.locale)).size !== translations.length) problems.push('translations_duplicate_locale');
    const english = translations.find(t => t?.locale === 'en');
    // Every other language is a translation OF the English text, so it cannot exist without it.
    if (translations.length && !english) problems.push('english_text_required');
    if (problems.length) return fail('invalid_article', 400, { problems });
    const at = now();
    const articleId = randomUUID(); const versionId = randomUUID();
    try {
      await db.transaction(async (trx) => {
        await trx(A).insert({ id: articleId, articleKey: input.articleKey, categoryKey: input.categoryKey, createdBy: actor.id, createdAt: at, updatedAt: at });
        await trx(V).insert(versionRow(input, {
          id: versionId, articleId, version: 1, status: STATUS.DRAFT, authorId: actor.id, createdAt: at, updatedAt: at,
          approvalPolicy: approvalPolicyFor({ categoryKey: input.categoryKey, sensitivity: input.sensitivity ?? 'public' }),
        }));
        for (const t of translations) {
          await trx(T).insert(translationRow(t, { id: randomUUID(), versionId, reviewStatus: 'draft', translatedBy: actor.id, sourceHash: textHash(english), createdAt: at, updatedAt: at }));
        }
        await event(trx, { articleId, versionId, at, actorId: actor.id, action: 'created', toStatus: STATUS.DRAFT });
      });
    } catch (e) {
      if (e?.code === '23505' && /articlekey/i.test(String(e.constraint))) return fail('duplicate_article_key', 409);
      throw e;
    }
    return { ok: true, articleId, versionId, version: 1, revision: 1 };
  }

  /**
   * A new draft version of an existing article, copied from `fromVersionId` (default: the latest). This is how
   * published words are changed, and how a withdrawn or archived version is restored: the copy is a draft and goes
   * through review again. The version being served stays as it is until the new one is published and in force.
   */
  async function createVersion(articleId, { fromVersionId = null } = {}, actor) {
    if (!can(actor, P.AUTHOR)) return fail('permission_denied', 403, { needs: P.AUTHOR });
    const at = now();
    try {
      return await db.transaction(async (trx) => {
        const article = await trx(A).where({ id: articleId }).forUpdate().first();
        if (!article) return fail('not_found', 404);
        await settle(trx, articleId, at);
        const versions = await trx(V).where({ articleId }).orderBy('version', 'desc');
        if (versions.some(v => OPEN_STATUSES.includes(v.status))) return fail('open_version_exists', 409);
        const source = fromVersionId ? versions.find(v => v.id === fromVersionId) : versions[0];
        if (!source) return fail('source_version_not_found', 404);
        const versionId = randomUUID(); const version = versions[0].version + 1;
        await trx(V).insert(versionRow(source, {
          id: versionId, articleId, version, status: STATUS.DRAFT, authorId: actor.id, createdAt: at, updatedAt: at,
          approvalPolicy: approvalPolicyFor({ categoryKey: article.categoryKey, sensitivity: source.sensitivity }),
        }));
        const words = await trx(T).where({ versionId: source.id });
        for (const t of words) {
          // Approved words stay approved while they are unchanged. Changing the English (saveTranslation) withdraws
          // the approval of every other language in this version, because they no longer say the same thing.
          await trx(T).insert(translationRow(t, {
            id: randomUUID(), versionId, reviewStatus: t.reviewStatus, translatedBy: t.translatedBy, reviewedBy: t.reviewedBy, reviewedAt: t.reviewedAt,
            sourceHash: t.sourceHash, createdAt: at, updatedAt: at,
          }));
        }
        await trx(A).where({ id: articleId }).update({ updatedAt: at });
        await event(trx, { articleId, versionId, at, actorId: actor.id, action: source.id === versions[0].id ? 'version_created' : 'version_restored', toStatus: STATUS.DRAFT, reason: `from version ${source.version}` });
        return { ok: true, versionId, version, revision: 1 };
      });
    } catch (e) {
      if (e?.code === '23505') return fail('open_version_exists', 409);
      throw e;
    }
  }

  /** Change who may see a draft, what it depends on, its source or its dates. Only a draft can be changed. */
  async function updateControls(versionId, patch, actor, { expectedRevision = null } = {}) {
    if (!can(actor, P.AUTHOR)) return fail('permission_denied', 403, { needs: P.AUTHOR });
    return db.transaction(async (trx) => {
      const version = await lockVersion(trx, versionId);
      if (!version) return fail('not_found', 404);
      if (stale(version, expectedRevision)) return staleRevision(version);
      if (!EDITABLE_STATUSES.includes(version.status)) return fail('not_editable', 409, { status: version.status });
      const article = await trx(A).where({ id: version.articleId }).first();
      const merged = { ...version, ...Object.fromEntries(CONTROL_FIELDS.filter(f => Object.hasOwn(patch ?? {}, f)).map(f => [f, patch[f]])), articleKey: article.articleKey, categoryKey: article.categoryKey };
      const problems = validateArticleControls(merged, { knownProducts, knownControls });
      if (problems.length) return fail('invalid_article', 400, { problems });
      const at = now();
      await touch(trx, version, at, versionRow(merged, { approvalPolicy: approvalPolicyFor({ categoryKey: article.categoryKey, sensitivity: merged.sensitivity ?? 'public' }) }));
      await event(trx, { articleId: version.articleId, versionId, at, actorId: actor.id, action: 'controls_updated' });
      return { ok: true, revision: version.revision + 1 };
    });
  }

  /**
   * Write or replace one language's words.
   * English is the source text: it can only change on a draft, and changing it withdraws the approval of every other
   * language in the version (they were written from the old English). Another language can be written at any time
   * before the version is withdrawn or archived (a Kiswahili text often arrives after the English is live), and
   * records the English it was written from; approved words can only be replaced on a draft.
   */
  async function saveTranslation(versionId, input, actor, { forNativeReview = false, expectedRevision = null } = {}) {
    // English is the source text and belongs to authors; every other language belongs to translators (AI-2B: a
    // translator could previously rewrite the English of a draft, and an author could write a translation).
    const needs = input?.locale === 'en' ? P.AUTHOR : P.TRANSLATE;
    if (!can(actor, needs)) return fail('permission_denied', 403, { needs });
    const problems = validateTranslation(input);
    if (problems.length) return fail('invalid_translation', 400, { problems });
    return db.transaction(async (trx) => {
      const version = await lockVersion(trx, versionId);
      if (!version) return fail('not_found', 404);
      if (stale(version, expectedRevision)) return staleRevision(version);
      if ([STATUS.WITHDRAWN, STATUS.ARCHIVED].includes(version.status)) return fail('not_editable', 409, { status: version.status });
      const all = await trx(T).where({ versionId }).forUpdate();
      const existing = all.find(t => t.locale === input.locale);
      const english = all.find(t => t.locale === 'en');
      if (existing?.reviewStatus === 'approved' && !EDITABLE_STATUSES.includes(version.status)) return fail('approved_text_is_locked', 409);
      // English is what the version's reviewer read, so it cannot change under them either.
      if (input.locale === 'en' && !EDITABLE_STATUSES.includes(version.status)) return fail('not_editable', 409, { status: version.status });
      if (input.locale !== 'en' && !english) return fail('english_text_required', 409);
      const at = now();
      const sourceHash = input.locale === 'en' ? textHash(input) : textHash(english);
      const row = translationRow(input, { reviewStatus: forNativeReview ? 'pending_native_review' : 'draft', translatedBy: actor.id, reviewedBy: null, reviewedAt: null, sourceHash, updatedAt: at });
      if (existing) await trx(T).where({ id: existing.id }).update(row);
      else await trx(T).insert({ ...row, id: randomUUID(), versionId, createdAt: at });
      await event(trx, { articleId: version.articleId, versionId, at, actorId: actor.id, action: 'translation_saved', locale: input.locale });
      const invalidated = [];
      if (input.locale === 'en' && english && english.sourceHash !== sourceHash) {
        for (const other of all.filter(t => t.locale !== 'en' && t.reviewStatus !== 'draft')) {
          await trx(T).where({ id: other.id }).update({ reviewStatus: 'draft', reviewedBy: null, reviewedAt: null, updatedAt: at });
          await event(trx, { articleId: version.articleId, versionId, at, actorId: 'system', action: 'translation_invalidated', locale: other.locale, reason: 'the English text changed' });
          invalidated.push(other.locale);
        }
      }
      await touch(trx, version, at);
      return { ok: true, revision: version.revision + 1, invalidated };
    });
  }

  /** Approve one language's words. Never by the person who wrote them, and never against an English text that has moved on. */
  async function approveTranslation(versionId, locale, actor, { expectedRevision = null } = {}) {
    if (!can(actor, P.TRANSLATION_REVIEW)) return fail('permission_denied', 403, { needs: P.TRANSLATION_REVIEW });
    return db.transaction(async (trx) => {
      const version = await lockVersion(trx, versionId);
      if (!version) return fail('not_found', 404);
      if (stale(version, expectedRevision)) return staleRevision(version);
      if ([STATUS.WITHDRAWN, STATUS.ARCHIVED].includes(version.status)) return fail('not_editable', 409, { status: version.status });
      const all = await trx(T).where({ versionId }).forUpdate();
      const t = all.find(x => x.locale === locale);
      if (!t) return fail('translation_missing', 404);
      if (t.reviewStatus === 'approved') return fail('already_approved', 409);
      if (t.translatedBy === actor.id) return fail('translator_cannot_approve_own_text', 403);
      const english = all.find(x => x.locale === 'en');
      if (locale !== 'en' && (!english || t.sourceHash !== textHash(english))) return fail('translation_out_of_date', 409);
      const at = now();
      await trx(T).where({ id: t.id }).update({ reviewStatus: 'approved', reviewedBy: actor.id, reviewedAt: at, updatedAt: at });
      await event(trx, { articleId: version.articleId, versionId, at, actorId: actor.id, action: 'translation_approved', locale });
      await touch(trx, version, at);
      return { ok: true, revision: version.revision + 1 };
    });
  }

  /**
   * One lifecycle step (submit, approve, publish, suspend, withdraw, …).
   * Publishing a version that starts now replaces the version being served, in the same step. Publishing one that
   * starts later schedules it: the version being served stays until that date (`acknowledgeGap` is needed when the
   * served version ends before the new one starts).
   */
  async function act(versionId, action, { actor, reason = null, expectedRevision = null, acknowledgeGap = false } = {}) {
    if (action === 'supersede' || action === 'activate') return fail('system_only', 403);
    try {
      return await db.transaction(async (trx) => {
        const found = await lockVersion(trx, versionId);
        if (!found) return fail('not_found', 404);
        const at = now();
        // Catch up with the dates first; this version may itself be the one that has just come into force.
        const settled = await settle(trx, found.articleId, at);
        const version = settled ? await trx(V).where({ id: versionId }).forUpdate().first() : found;
        if (stale(found, expectedRevision)) return staleRevision(version);
        const translations = await trx(T).where({ versionId });
        const live = await trx(V).where({ articleId: version.articleId }).whereIn('status', LIVE_STATUSES).forUpdate();
        const current = versionInForce(live.filter(v => v.id !== version.id), at).version;
        const plan = planTransition(version, action, { actor, now: at, reason, translations, current, acknowledgeGap });
        if (!plan.ok) return plan;
        if (action === 'publish' && plan.patch.status === STATUS.PUBLISHED) {
          for (const old of live.filter(v => v.id !== version.id && v.status !== STATUS.SCHEDULED)) {
            const out = planTransition(old, 'supersede', { now: at, system: true });
            if (!out.ok) return out;
            await touch(trx, old, at, { status: out.patch.status, supersededByVersionId: version.id });
            await event(trx, { articleId: old.articleId, versionId: old.id, at, actorId: actor.id, action: 'supersede', fromStatus: old.status, toStatus: out.patch.status, reason: `by version ${version.version}` });
          }
        }
        await touch(trx, version, at, plan.patch);
        await trx(A).where({ id: version.articleId }).update({ updatedAt: at });
        await event(trx, { articleId: version.articleId, versionId, at, actorId: plan.event.actorId, action, fromStatus: plan.event.fromStatus, toStatus: plan.event.toStatus, reason: plan.event.reason });
        return { ok: true, status: plan.patch.status, revision: version.revision + 1 };
      });
    } catch (e) {
      // The database's own maker-checker / state rules, should code above ever be wrong.
      if (e?.code === '23514' || e?.code === '23505') return fail('rejected_by_database_rule', 409, { constraint: e.constraint });
      throw e;
    }
  }

  /** Tidy one article's stored rows after a start date has passed (see `settle`). Safe to call at any time. */
  async function settleArticle(articleId) {
    return db.transaction(async (trx) => {
      const article = await trx(A).where({ id: articleId }).forUpdate().first();
      if (!article) return fail('not_found', 404);
      return { ok: true, changed: await settle(trx, articleId, now()) };
    });
  }

  /** Everything about one article for a reviewer: versions (newest first) with their display state and words, and the history. */
  async function inspect(articleId) {
    const article = await db(A).where({ id: articleId }).first();
    if (!article) return null;
    const versions = await db(V).where({ articleId }).orderBy('version', 'desc');
    const words = versions.length ? await db(T).whereIn('versionId', versions.map(v => v.id)) : [];
    const events = await db('AssistantArticleEvent').where({ articleId }).orderBy('seq', 'asc');
    const at = now();
    const inForce = versionInForce(versions, at);
    return {
      article, inForceVersionId: inForce.version?.id ?? null,
      versions: versions.map(v => ({
        ...v, translations: words.filter(w => w.versionId === v.id),
        // A version a newer one has taken over from is shown as archived from that moment, tidied or not.
        displayState: inForce.replaced.some(r => r.id === v.id) ? STATUS.ARCHIVED : displayState(v, at),
      })),
      events,
    };
  }

  /**
   * The words of one article for one caller and language, or the reasons they may not be shown. Content rules only:
   * the caller must still ask product-availability.mjs about the product (`productKey`, `requiredFlags`).
   */
  async function readForCaller(articleKey, { locale, session = null } = {}) {
    const at = now();
    const rows = typeof articleKey === 'string'
      ? await db(V).join(A, `${A}.id`, `${V}.articleId`).where(`${A}.articleKey`, articleKey).whereIn(`${V}.status`, LIVE_STATUSES).select(`${V}.*`)
      : [];
    const { version } = versionInForce(rows, at);
    if (!version) {
      const waiting = rows.find(v => v.status === STATUS.SCHEDULED) ?? null;
      if (waiting) return servableContent({ version: waiting, locale, session, now: at });
      // An article that exists but has nothing published is "not published"; a key nobody wrote is "not found".
      const exists = typeof articleKey === 'string' && Boolean(await db(A).where({ articleKey }).first('id'));
      return servableContent({ version: exists ? { status: STATUS.DRAFT } : null, locale, session, now: at });
    }
    const translations = await db(T).where({ versionId: version.id });
    const out = servableContent({ version, translations, locale, session, now: at });
    if (!out.servable) return out;
    const { title, question, answer } = out.translation;
    return {
      servable: true, articleKey, version: version.version, productKey: out.productKey, requiredFlags: out.requiredFlags,
      sensitivity: out.sensitivity, capability: out.capability, locale, title, question, answer,
    };
  }

  return { createArticle, createVersion, updateControls, saveTranslation, approveTranslation, act, settleArticle, inspect, readForCaller };
}
