// Flexi AI-2B · shared spec helpers: synthetic staff, seeding synthetic articles through the real lifecycle, and
// removing them. Synthetic rows only, on the isolated CI database, keyed by a per-run prefix.
import assert from 'node:assert/strict';
import { KB_PERMISSIONS as P } from '../../src/assistant/knowledge/knowledge-rules.mjs';
import { SW_PLACEHOLDER } from './assistant-ai2b-benchmark.mjs';

export const STAFF = Object.freeze({
  author: { id: 'syn_author', permissions: [P.AUTHOR] },
  author2: { id: 'syn_author_2', permissions: [P.AUTHOR] },
  reviewer: { id: 'syn_reviewer', permissions: [P.REVIEW, P.TRANSLATION_REVIEW] },
  publisher: { id: 'syn_publisher', permissions: [P.PUBLISH] },
  publisher2: { id: 'syn_publisher_2', permissions: [P.PUBLISH] },
  translator: { id: 'syn_translator', permissions: [P.TRANSLATE] },
});
export const SESSIONS = Object.freeze({
  guest: null, member: { sub: 'syn_member', userType: 'member' }, gym_owner: { sub: 'syn_owner', userType: 'gym_operator' },
  trainer: { sub: 'syn_trainer', userType: 'trainer' }, vendor: { sub: 'syn_vendor', userType: 'vendor' },
});

export async function assertIsolatedDatabase(db) {
  const { rows: [{ name }] } = await db.raw('select current_database() as name');
  assert.match(name, /ci|test/i, `refusing to run knowledge specs against "${name}"`);
}
export async function wipe(db, run) {
  const ids = (await db('AssistantArticle').where('articleKey', 'like', `${run}-%`).select('id')).map(r => r.id);
  if (!ids.length) return;
  const versions = (await db('AssistantArticleVersion').whereIn('articleId', ids).select('id')).map(r => r.id);
  await db('AssistantArticleEvent').whereIn('articleId', ids).del();
  await db('AssistantArticleTranslation').whereIn('versionId', versions).del();
  await db('AssistantArticleVersion').update({ supersededByVersionId: null }).whereIn('articleId', ids);
  await db('AssistantArticleVersion').whereIn('articleId', ids).del();
  await db('AssistantArticle').whereIn('id', ids).del();
}

/**
 * One synthetic article, taken through create → approve words → submit → approve → publish by three different
 * people. `spec` is an entry of the benchmark's ARTICLES (or the same shape).
 *   spec.sw     'approved' | 'pending' | undefined : a marked Kiswahili PLACEHOLDER, never real wording
 *   spec.state  'expired' | 'suspended' | 'draft' | undefined
 * → { articleId, versionId, articleKey }
 */
export async function seedArticle(store, run, spec, { clock, setClock } = {}) {
  const en = { locale: 'en', title: spec.title ?? spec.question, question: spec.question, answer: spec.answer, alternativeQuestions: spec.alternativeQuestions ?? [], keywords: spec.keywords ?? [] };
  const articleKey = `${run}-${spec.key}`;
  const now = clock?.() ?? new Date();
  const made = await store.createArticle({
    articleKey, categoryKey: spec.categoryKey ?? 'KB-01', audience: spec.audience ?? 'public', authorisedRoles: spec.authorisedRoles ?? [],
    productKey: spec.productKey, requiredFlags: spec.requiredFlags ?? [], sensitivity: spec.sensitivity ?? 'public', capability: spec.capability ?? 'explain',
    sourceRef: 'synthetic benchmark source (not a real FitFlex document)', sourceVerifiedAt: new Date(+now - 86_400_000).toISOString(),
    effectiveAt: spec.effectiveAt ?? null, expiresAt: spec.state === 'expired' ? new Date(+now + 3_600_000).toISOString() : (spec.expiresAt ?? null),
    translations: [en],
  }, STAFF.author);
  assert.equal(made.ok, true, `${spec.key}: ${JSON.stringify(made)}`);
  const ok = (out, what) => assert.equal(out.ok, true, `${spec.key} ${what}: ${JSON.stringify(out)}`);
  if (spec.sw) {
    ok(await store.saveTranslation(made.versionId, {
      locale: 'sw', title: `${SW_PLACEHOLDER} ${en.title}`, question: spec.swQuestion ?? `${SW_PLACEHOLDER} ${en.question}`,
      answer: `${SW_PLACEHOLDER} ${en.answer}`, alternativeQuestions: [], keywords: [],
    }, STAFF.translator, { forNativeReview: true }), 'sw saved');
    if (spec.sw === 'approved') ok(await store.approveTranslation(made.versionId, 'sw', STAFF.reviewer), 'sw approved');
  }
  if (spec.state === 'draft') return { ...made, articleKey };
  ok(await store.approveTranslation(made.versionId, 'en', STAFF.reviewer), 'en approved');
  ok(await store.act(made.versionId, 'submit', { actor: STAFF.author }), 'submit');
  ok(await store.act(made.versionId, 'approve', { actor: STAFF.reviewer }), 'approve');
  ok(await store.act(made.versionId, 'publish', { actor: STAFF.publisher, acknowledgeGap: true }), 'publish');
  if (spec.state === 'suspended') ok(await store.act(made.versionId, 'suspend', { actor: STAFF.publisher, reason: 'Synthetic: under review' }), 'suspend');
  if (spec.state === 'expired' && setClock) { /* the caller moves the clock past the end once everything is seeded */ }
  return { ...made, articleKey };
}
