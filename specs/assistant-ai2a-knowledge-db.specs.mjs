// Flexi AI-2A · the knowledge tables and store against the CI database: records, versions, maker-checker in code AND
// in the database, what a caller may read, and migration up / down. Synthetic rows only, removed afterwards.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/infra/knex-store.mjs';
import { createKnowledgeStore } from '../src/assistant/knowledge/knowledge-store.mjs';
import { KB_PERMISSIONS as P, NOT_SERVABLE as N } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { evaluateAvailability, REASONS as R } from '../src/assistant/product-availability.mjs';
import migration from '../db/migrations/20270503100000-assistant-knowledge.cjs';

const TABLES = ['AssistantArticle', 'AssistantArticleVersion', 'AssistantArticleTranslation', 'AssistantArticleEvent'];
const run = `syn${Date.now().toString(36)}`;
let seq = 0;
const key = () => `${run}-article-${++seq}`;
async function wipe() {
  const ids = (await db('AssistantArticle').where('articleKey', 'like', `${run}-%`).select('id')).map(r => r.id);
  if (!ids.length) return;
  const versions = (await db('AssistantArticleVersion').whereIn('articleId', ids).select('id')).map(r => r.id);
  await db('AssistantArticleEvent').whereIn('articleId', ids).del();
  await db('AssistantArticleTranslation').whereIn('versionId', versions).del();
  await db('AssistantArticleVersion').whereIn('articleId', ids).del();
  await db('AssistantArticle').whereIn('id', ids).del();
}
after(wipe);

let clock = new Date('2027-01-10T09:00:00Z');
const store = createKnowledgeStore({ db, now: () => clock, knownProducts: ['syn_live', 'syn_disabled'], knownControls: ['SYN_SWITCH'] });
const author = { id: 'syn_author', permissions: [P.AUTHOR] };
const author2 = { id: 'syn_author_2', permissions: [P.AUTHOR] };
const reviewer = { id: 'syn_reviewer', permissions: [P.REVIEW, P.TRANSLATION_REVIEW] };
const publisher = { id: 'syn_publisher', permissions: [P.PUBLISH] };
const translator = { id: 'syn_translator', permissions: [P.TRANSLATE] };
const words = (locale, answer = `Synthetic ${locale} answer.`) => ({
  locale, title: `Synthetic ${locale} title`, question: `Synthetic ${locale} question?`, answer,
  alternativeQuestions: [`Another ${locale} way to ask?`], keywords: ['synthetic', locale],
});
const input = (over = {}) => ({
  articleKey: key(), categoryKey: 'KB-05', audience: 'public', productKey: 'syn_live', requiredFlags: [],
  sourceRef: 'specs/assistant-ai2a-knowledge-db.specs.mjs (synthetic)', sourceVersion: 'v1', sourceVerifiedAt: '2027-01-05T00:00:00Z',
  translations: [words('en')], ...over,
});
/** A published article with approved English. → { articleId, versionId, articleKey } */
async function publishedArticle(over = {}) {
  const data = input(over);
  const made = await store.createArticle(data, author);
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal((await store.approveTranslation(made.versionId, 'en', reviewer)).ok, true);
  for (const [action, actor] of [['submit', author], ['approve', reviewer], ['publish', publisher]]) {
    const out = await store.act(made.versionId, action, { actor });
    assert.equal(out.ok, true, `${action}: ${JSON.stringify(out)}`);
  }
  return { ...made, articleKey: data.articleKey };
}

test('the database on this connection is an isolated CI database', async () => {
  const { rows: [{ name }] } = await db.raw('select current_database() as name');
  assert.match(name, /ci|test/i, `refusing to run knowledge specs against "${name}"`);
});

test('create: a valid article is stored with every field of the brief, as version 1 in draft, with its history', async () => {
  const data = input({ audience: 'roles', authorisedRoles: ['gym_operator'], requiredFlags: ['SYN_SWITCH'], effectiveAt: '2027-02-01T00:00:00Z', expiresAt: '2027-12-31T00:00:00Z', translations: [words('en'), words('sw', '[SW PENDING NATIVE REVIEW] synthetic')] });
  const made = await store.createArticle(data, author);
  assert.deepEqual([made.ok, made.version], [true, 1]);
  const seen = await store.inspect(made.articleId);
  assert.deepEqual([seen.article.articleKey, seen.article.categoryKey, seen.article.createdBy], [data.articleKey, 'KB-05', author.id]);
  const v = seen.versions[0];
  assert.deepEqual([v.version, v.status, v.displayState, v.audience, v.productKey, v.authorId, v.sourceRef, v.sourceVersion], [1, 'draft', 'draft', 'roles', 'syn_live', author.id, data.sourceRef, 'v1']);
  assert.deepEqual([v.authorisedRoles, v.requiredFlags], [['gym_operator'], ['SYN_SWITCH']]);
  assert.deepEqual([v.reviewerId, v.publishedAt, v.withdrawalReason], [null, null, null]);
  assert.ok(v.createdAt instanceof Date && v.updatedAt instanceof Date && v.sourceVerifiedAt instanceof Date && v.effectiveAt instanceof Date && v.expiresAt instanceof Date);
  assert.deepEqual(v.translations.map(t => [t.locale, t.reviewStatus, t.translatedBy]).sort(), [['en', 'draft', author.id], ['sw', 'draft', author.id]]);
  const enRow = v.translations.find(t => t.locale === 'en');
  assert.deepEqual([enRow.title, enRow.alternativeQuestions, enRow.keywords], ['Synthetic en title', ['Another en way to ask?'], ['synthetic', 'en']]);
  assert.deepEqual(seen.events.map(e => [e.action, e.actorId, e.toStatus]), [['created', author.id, 'draft']]);
});

test('create: required fields, unknown products and controls, and permissions are enforced', async () => {
  assert.deepEqual(await store.createArticle(input(), reviewer), { ok: false, error: 'permission_denied', status: 403, needs: P.AUTHOR });
  const bad = await store.createArticle({ translations: [{ locale: 'en' }] }, author);
  assert.equal(bad.error, 'invalid_article');
  assert.deepEqual(bad.problems, ['articleKey', 'categoryKey', 'audience', 'productKey', 'sourceRef', 'en.title', 'en.question', 'en.answer']);
  assert.deepEqual((await store.createArticle(input({ productKey: 'syn_not_in_register' }), author)).problems, ['productKey_unknown']);
  assert.deepEqual((await store.createArticle(input({ requiredFlags: ['SYN_TYPO'] }), author)).problems, ['requiredFlags_unknown']);
  assert.deepEqual((await store.createArticle(input({ translations: [words('en'), words('en')] }), author)).problems, ['translations_duplicate_locale']);
  assert.equal(await db('AssistantArticle').where('articleKey', 'like', `${run}-%`).whereNotIn('articleKey', (await db('AssistantArticleVersion').join('AssistantArticle', 'AssistantArticle.id', 'articleId').select('articleKey')).map(r => r.articleKey)).first(), undefined, 'a refused article leaves nothing behind');
});

test('create: an article key is unique', async () => {
  const data = input();
  assert.equal((await store.createArticle(data, author)).ok, true);
  assert.deepEqual(await store.createArticle({ ...data }, author2), { ok: false, error: 'duplicate_article_key', status: 409 });
  assert.equal((await db('AssistantArticle').where({ articleKey: data.articleKey })).length, 1);
});

test('maker-checker: in the store, and again in the database if code were ever wrong', async () => {
  const made = await store.createArticle(input(), author);
  await store.act(made.versionId, 'submit', { actor: author });
  const greedy = { id: author.id, permissions: Object.values(P) };
  assert.equal((await store.act(made.versionId, 'approve', { actor: greedy })).error, 'author_cannot_review_own_article');
  assert.equal((await store.approveTranslation(made.versionId, 'en', greedy)).error, 'translator_cannot_approve_own_text');
  assert.equal((await store.approveTranslation(made.versionId, 'en', author2)).error, 'permission_denied');
  // Straight at the tables, bypassing the code.
  const at = new Date();
  await assert.rejects(db('AssistantArticleVersion').where({ id: made.versionId }).update({ status: 'approved', reviewerId: author.id, reviewedAt: at }), /assistant_article_version_ck/);
  await assert.rejects(db('AssistantArticleVersion').where({ id: made.versionId }).update({ status: 'approved' }), /assistant_article_version_ck/, 'approved needs a reviewer');
  await assert.rejects(db('AssistantArticleVersion').where({ id: made.versionId }).update({ status: 'published', reviewerId: reviewer.id, reviewedAt: at }), /assistant_article_version_ck/, 'published needs a publisher');
  await assert.rejects(db('AssistantArticleVersion').where({ id: made.versionId }).update({ status: 'withdrawn', withdrawnBy: 'x', withdrawnAt: at, withdrawalReason: '  ' }), /assistant_article_version_ck/, 'withdrawn needs a reason');
  await assert.rejects(db('AssistantArticleVersion').where({ id: made.versionId }).update({ status: 'live' }), /assistant_article_version_ck/);
  await assert.rejects(db('AssistantArticleTranslation').where({ versionId: made.versionId, locale: 'en' }).update({ reviewStatus: 'approved', reviewedBy: author.id, reviewedAt: at }), /assistant_article_translation_ck/);
  await assert.rejects(db('AssistantArticleTranslation').where({ versionId: made.versionId, locale: 'en' }).update({ reviewStatus: 'approved' }), /assistant_article_translation_ck/);
  await assert.rejects(db('AssistantArticleTranslation').where({ versionId: made.versionId, locale: 'en' }).update({ locale: 'fr' }), /assistant_article_translation_ck/);
  // The proper way still works.
  assert.equal((await store.act(made.versionId, 'approve', { actor: reviewer })).status, 'approved');
});

test('lifecycle in the store: invalid steps are refused and change nothing; approval is not publication', async () => {
  const made = await store.createArticle(input(), author);
  const status = async () => (await db('AssistantArticleVersion').where({ id: made.versionId }).first()).status;
  assert.equal((await store.act(made.versionId, 'publish', { actor: publisher })).error, 'invalid_transition');
  assert.equal((await store.act(made.versionId, 'approve', { actor: reviewer })).error, 'invalid_transition');
  assert.equal((await store.act(made.versionId, 'supersede', { actor: publisher })).error, 'system_only');
  assert.equal((await store.act('no-such-version', 'submit', { actor: author })).error, 'not_found');
  assert.equal(await status(), 'draft');
  await store.act(made.versionId, 'submit', { actor: author });
  assert.equal((await store.updateControls(made.versionId, { audience: 'signed_in' }, author)).error, 'not_editable', 'a text under review cannot change');
  assert.equal((await store.saveTranslation(made.versionId, words('en', 'Changed under review'), author)).error, 'not_editable');
  await store.act(made.versionId, 'approve', { actor: reviewer });
  const key1 = (await db('AssistantArticle').where({ id: made.articleId }).first()).articleKey;
  assert.deepEqual((await store.readForCaller(key1, { locale: 'en' })).reasons, [N.NOT_PUBLISHED], 'approved is not visible');
  assert.equal((await store.act(made.versionId, 'publish', { actor: publisher })).error, 'no_approved_language');
  await store.approveTranslation(made.versionId, 'en', reviewer);
  assert.equal((await store.act(made.versionId, 'publish', { actor: publisher })).status, 'published');
  assert.equal((await store.readForCaller(key1, { locale: 'en' })).answer, 'Synthetic en answer.');
  const history = (await store.inspect(made.articleId)).events.map(e => `${e.action}:${e.fromStatus ?? ''}>${e.toStatus ?? ''}`);
  assert.deepEqual(history, ['created:>draft', 'submit:draft>pending_review', 'approve:pending_review>approved', 'translation_approved:>', 'publish:approved>published']);
});

test('versions: published words are never overwritten; a new version supersedes on publication, and only then', async () => {
  const a = await publishedArticle();
  assert.equal((await store.saveTranslation(a.versionId, words('en', 'Silently changed'), author)).error, 'approved_text_is_locked');
  assert.equal((await store.updateControls(a.versionId, { productKey: 'syn_disabled' }, author)).error, 'not_editable');
  const v2 = await store.createVersion(a.articleId, {}, author2);
  assert.deepEqual([v2.ok, v2.version], [true, 2]);
  assert.equal((await store.createVersion(a.articleId, {}, author)).error, 'open_version_exists', 'one version in preparation at a time');
  assert.equal((await store.saveTranslation(v2.versionId, words('en', 'Second synthetic answer.'), author2)).ok, true);
  // Version 1 is still what a caller gets while version 2 goes through review.
  assert.deepEqual([(await store.readForCaller(a.articleKey, { locale: 'en' })).version, (await store.readForCaller(a.articleKey, { locale: 'en' })).answer], [1, 'Synthetic en answer.']);
  await store.act(v2.versionId, 'submit', { actor: author2 });
  await store.act(v2.versionId, 'approve', { actor: reviewer });
  assert.equal((await store.act(v2.versionId, 'publish', { actor: publisher })).error, 'no_approved_language', 'the changed words lost their approval');
  await store.approveTranslation(v2.versionId, 'en', reviewer);
  assert.equal((await store.act(v2.versionId, 'publish', { actor: publisher })).status, 'published');
  const seen = await store.inspect(a.articleId);
  assert.deepEqual(seen.versions.map(v => [v.version, v.status]), [[2, 'published'], [1, 'archived']]);
  assert.equal(seen.versions[1].supersededByVersionId, v2.versionId);
  assert.equal(seen.versions[1].translations[0].answer, 'Synthetic en answer.', 'the old words are kept');
  assert.deepEqual([(await store.readForCaller(a.articleKey, { locale: 'en' })).version, (await store.readForCaller(a.articleKey, { locale: 'en' })).answer], [2, 'Second synthetic answer.']);
  // The database allows one served version per article.
  await assert.rejects(db('AssistantArticleVersion').where({ id: a.versionId }).update({ status: 'published' }), /assistant_article_version_one_served/);
  const { translations: _t, displayState: _d, ...copy } = seen.versions[0];
  await assert.rejects(db('AssistantArticleVersion').insert({ ...copy, id: `${run}-dup`, status: 'archived', authorisedRoles: '[]', requiredFlags: '[]' }), /articleid_version_unique/i, 'a version number is unique per article');
});

test('withdraw, suspend, restore: a withdrawn article is not served, keeps its reason, and comes back only as a new reviewed version', async () => {
  const a = await publishedArticle();
  assert.equal((await store.act(a.versionId, 'withdraw', { actor: publisher })).error, 'reason_required');
  assert.equal((await store.act(a.versionId, 'suspend', { actor: publisher, reason: 'Synthetic price check' })).status, 'suspended');
  assert.deepEqual((await store.readForCaller(a.articleKey, { locale: 'en' })).reasons, [N.NOT_PUBLISHED]);
  assert.equal((await store.act(a.versionId, 'resume', { actor: publisher })).status, 'published');
  assert.equal((await store.act(a.versionId, 'withdraw', { actor: publisher, reason: 'Synthetic policy changed' })).status, 'withdrawn');
  assert.deepEqual((await store.readForCaller(a.articleKey, { locale: 'en' })).reasons, [N.NOT_PUBLISHED]);
  const row = await db('AssistantArticleVersion').where({ id: a.versionId }).first();
  assert.deepEqual([row.withdrawalReason, row.withdrawnBy], ['Synthetic policy changed', publisher.id]);
  assert.equal((await store.act(a.versionId, 'publish', { actor: publisher })).error, 'invalid_transition');
  assert.equal((await store.act(a.versionId, 'resume', { actor: publisher })).error, 'invalid_transition');
  const restored = await store.createVersion(a.articleId, { fromVersionId: a.versionId }, author);
  assert.deepEqual([restored.ok, restored.version], [true, 2]);
  assert.deepEqual((await store.readForCaller(a.articleKey, { locale: 'en' })).reasons, [N.NOT_PUBLISHED], 'restoring does not publish');
  const seen = await store.inspect(a.articleId);
  assert.deepEqual(seen.versions.map(v => [v.version, v.status]), [[2, 'draft'], [1, 'withdrawn']]);
  assert.equal(seen.events.at(-1).action, 'version_created');
});

test('dates: a future-dated article is not served before its start, an expired one not after its end, with no job running', async () => {
  const a = await publishedArticle({ effectiveAt: '2027-02-01T00:00:00Z', expiresAt: '2027-03-01T00:00:00Z' });
  const read = () => store.readForCaller(a.articleKey, { locale: 'en' });
  assert.deepEqual((await read()).reasons, [N.SCHEDULED]);
  assert.equal((await store.inspect(a.articleId)).versions[0].displayState, 'scheduled');
  clock = new Date('2027-02-15T00:00:00Z');
  assert.equal((await read()).servable, true);
  clock = new Date('2027-03-01T00:00:00Z');
  assert.deepEqual((await read()).reasons, [N.EXPIRED]);
  assert.equal((await store.inspect(a.articleId)).versions[0].displayState, 'expired');
  assert.equal((await db('AssistantArticleVersion').where({ id: a.versionId }).first()).status, 'published', 'nothing had to be written for it to expire');
  clock = new Date('2027-01-10T09:00:00Z');
  await assert.rejects(db('AssistantArticleVersion').where({ id: a.versionId }).update({ expiresAt: '2027-01-01T00:00:00Z' }), /assistant_article_version_ck/, 'an end before the start is refused');
});

test('translations: Kiswahili is served only once a second person approved it; until then the answer is a reason, not English', async () => {
  const a = await publishedArticle();
  const sw = () => store.readForCaller(a.articleKey, { locale: 'sw' });
  assert.deepEqual(await sw(), { servable: false, reasons: [N.TRANSLATION_MISSING] });
  // The Kiswahili arrives after the English is live, as a placeholder pending native review.
  assert.equal((await store.saveTranslation(a.versionId, words('sw', '[SW PENDING NATIVE REVIEW] synthetic placeholder'), translator, { forNativeReview: true })).ok, true);
  assert.deepEqual(await sw(), { servable: false, reasons: [N.TRANSLATION_UNAPPROVED] });
  assert.equal((await store.approveTranslation(a.versionId, 'sw', { id: translator.id, permissions: [P.TRANSLATE, P.TRANSLATION_REVIEW] })).error, 'translator_cannot_approve_own_text');
  assert.equal((await store.readForCaller(a.articleKey, { locale: 'en' })).servable, true, 'English is unaffected');
  assert.equal((await store.approveTranslation(a.versionId, 'sw', reviewer)).ok, true);
  const out = await sw();
  assert.deepEqual([out.servable, out.locale, out.answer], [true, 'sw', '[SW PENDING NATIVE REVIEW] synthetic placeholder']);
  assert.equal((await store.approveTranslation(a.versionId, 'sw', reviewer)).error, 'already_approved');
  assert.equal((await store.saveTranslation(a.versionId, words('sw', 'changed'), translator)).error, 'approved_text_is_locked');
  assert.deepEqual((await store.readForCaller(a.articleKey, { locale: 'fr' })).reasons, [N.LOCALE_UNKNOWN]);
  assert.deepEqual((await store.readForCaller(`${run}-no-such-article`, { locale: 'en' })).reasons, [N.NOT_FOUND]);
  assert.deepEqual((await store.readForCaller({ $ne: null }, { locale: 'en' })).reasons, [N.NOT_FOUND]);
});

test('audience: a restricted article is not readable by a guest or the wrong role', async () => {
  const a = await publishedArticle({ audience: 'roles', authorisedRoles: ['gym_operator'] });
  const read = session => store.readForCaller(a.articleKey, { locale: 'en', session });
  assert.deepEqual((await read(null)).reasons, [N.SIGN_IN_REQUIRED]);
  assert.deepEqual((await read({ sub: 'syn_mem', userType: 'member' })).reasons, [N.ROLE_NOT_ALLOWED]);
  assert.equal((await read({ sub: 'syn_owner', userType: 'gym_operator' })).servable, true);
});

test('a published article about a disabled product is readable as content and still refused as an answer', async () => {
  const a = await publishedArticle({ productKey: 'syn_disabled', requiredFlags: ['SYN_SWITCH'] });
  const content = await store.readForCaller(a.articleKey, { locale: 'en' });
  assert.deepEqual([content.servable, content.productKey, content.requiredFlags], [true, 'syn_disabled', ['SYN_SWITCH']]);
  const register = {
    syn_disabled: { classification: 'DISABLED', controls: ['SYN_SWITCH'], permissions: ['explain'] },
    syn_live: { classification: 'LIVE', controls: [], permissions: ['explain'] },
  };
  const decide = (reg, runtime) => evaluateAvailability({ productKey: content.productKey, permission: 'explain', register: reg, environment: 'test', runtime, knowledge: content });
  assert.deepEqual(decide(register, { SYN_SWITCH: true }).reasons, [R.PRODUCT_NOT_LIVE]);
  // Even if Product classified it LIVE, the runtime switch still decides.
  const live = { ...register, syn_disabled: { ...register.syn_disabled, classification: 'LIVE' } };
  assert.deepEqual(decide(live, { SYN_SWITCH: false }).reasons, [R.RUNTIME_CONTROL_OFF]);
  assert.equal(decide(live, { SYN_SWITCH: true }).allowed, true);
});

test('migration: down refuses while knowledge exists, then removes exactly its four tables; up restores them; nothing else changes', async () => {
  const others = async () => (await db.raw(`select table_name from information_schema.tables where table_schema = 'public' and table_name not like 'AssistantArticle%' order by 1`)).rows.map(r => r.table_name).join(',');
  const mine = async () => (await db.raw(`select table_name from information_schema.tables where table_schema = 'public' and table_name like 'AssistantArticle%' order by 1`)).rows.map(r => r.table_name);
  const before = await others();
  assert.deepEqual(await mine(), [...TABLES].sort());
  assert.ok((await db('AssistantArticle').where('articleKey', 'like', `${run}-%`)).length > 0);
  await assert.rejects(migration.down(db), /has rows: refusing to roll back/);
  assert.deepEqual(await mine(), [...TABLES].sort(), 'a refused rollback drops nothing');
  await wipe();
  const left = await Promise.all(TABLES.map(async t => Number((await db(t).count('* as c').first()).c)));
  if (left.some(c => c > 0)) return;   // rows that are not this run's: never drop someone else's knowledge
  try {
    await migration.down(db);
    assert.deepEqual(await mine(), []);
    await migration.down(db);   // down twice is safe
  } finally {
    if ((await mine()).length === 0) await migration.up(db);
  }
  assert.deepEqual(await mine(), [...TABLES].sort());
  assert.equal(await others(), before);
  // The rebuilt tables carry the rules again.
  const made = await store.createArticle(input(), author);
  assert.equal(made.ok, true);
  await assert.rejects(db('AssistantArticleVersion').where({ id: made.versionId }).update({ status: 'approved', reviewerId: author.id, reviewedAt: new Date() }), /assistant_article_version_ck/);
  await assert.rejects(migration.up(db), /already exists/, 'up does not run over existing tables');
});
