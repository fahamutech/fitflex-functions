// Flexi AI-2A · the knowledge tables and store against the CI database: records, versions, maker-checker in code AND
// in the database, what a caller may read, and migration up / down. Synthetic rows only, removed afterwards.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/infra/knex-store.mjs';
import { createKnowledgeStore } from '../src/assistant/knowledge/knowledge-store.mjs';
import { KB_PERMISSIONS as P, NOT_SERVABLE as N, textHash } from '../src/assistant/knowledge/knowledge-rules.mjs';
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
const START = new Date('2027-01-10T09:00:00Z');
const publisher2 = { id: 'syn_publisher_2', permissions: [P.PUBLISH] };
const reviewer2 = { id: 'syn_reviewer_2', permissions: [P.REVIEW, P.TRANSLATION_REVIEW] };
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
  assert.deepEqual((await store.readForCaller(a.articleKey, { locale: 'en' })).reasons, [N.SUSPENDED]);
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
  assert.equal((await db('AssistantArticleVersion').where({ id: a.versionId }).first()).status, 'scheduled', 'published with a future start: it waits');
  clock = new Date('2027-01-31T23:59:59.999Z');
  assert.deepEqual((await read()).reasons, [N.SCHEDULED], 'one millisecond before the start');
  clock = new Date('2027-02-01T00:00:00Z');
  assert.equal((await read()).servable, true, 'the start instant itself');
  assert.equal((await store.inspect(a.articleId)).versions[0].displayState, 'published');
  clock = new Date('2027-02-28T23:59:59.999Z');
  assert.equal((await read()).servable, true, 'one millisecond before the end');
  clock = new Date('2027-03-01T00:00:00Z');
  assert.deepEqual((await read()).reasons, [N.EXPIRED], 'the end instant itself');
  assert.equal((await store.inspect(a.articleId)).versions[0].displayState, 'expired');
  assert.equal((await db('AssistantArticleVersion').where({ id: a.versionId }).first()).status, 'scheduled', 'nothing had to be written for it to start or to expire');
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

// ── AI-2A hardening (owner's AI-2B authorisation §3) ─────────────────────────

/** A second, approved version of a published article, ready to publish. → versionId */
async function approvedNextVersion(a, { answer = 'Second synthetic answer.', controls = null } = {}) {
  const v2 = await store.createVersion(a.articleId, {}, author2);
  assert.equal(v2.ok, true, JSON.stringify(v2));
  if (controls) assert.equal((await store.updateControls(v2.versionId, controls, author2)).ok, true);
  assert.equal((await store.saveTranslation(v2.versionId, words('en', answer), author2)).ok, true);
  assert.equal((await store.approveTranslation(v2.versionId, 'en', reviewer)).ok, true);
  for (const [action, actor] of [['submit', author2], ['approve', reviewer]]) assert.equal((await store.act(v2.versionId, action, { actor })).ok, true, action);
  return v2.versionId;
}
const served = articleId => db('AssistantArticleVersion').where({ articleId }).whereIn('status', ['published', 'suspended']);

test('scheduled replacement: version 1 keeps answering until version 2 starts, then version 2 answers alone', async () => {
  clock = new Date(START);
  const a = await publishedArticle();
  const v2 = await approvedNextVersion(a, { controls: { effectiveAt: '2027-02-01T00:00:00Z' } });
  const out = await store.act(v2, 'publish', { actor: publisher });
  assert.deepEqual([out.ok, out.status], [true, 'scheduled']);
  const read = async () => { const r = await store.readForCaller(a.articleKey, { locale: 'en' }); return [r.servable, r.version, r.answer]; };
  const stored = async () => (await db('AssistantArticleVersion').where({ articleId: a.articleId }).orderBy('version')).map(v => v.status);
  // Nothing was taken away early.
  assert.deepEqual(await stored(), ['published', 'scheduled']);
  assert.deepEqual(await read(), [true, 1, 'Synthetic en answer.']);
  clock = new Date('2027-01-31T23:59:59.999Z');
  assert.deepEqual(await read(), [true, 1, 'Synthetic en answer.'], 'one millisecond before the start, version 1');
  let seen = await store.inspect(a.articleId);
  assert.deepEqual([seen.inForceVersionId, seen.versions.map(v => v.displayState)], [a.versionId, ['scheduled', 'published']]);
  // The start arrives. No job runs and nothing is written, yet the answer changes and is never both or neither.
  clock = new Date('2027-02-01T00:00:00Z');
  assert.deepEqual(await read(), [true, 2, 'Second synthetic answer.'], 'at the start instant, version 2');
  assert.deepEqual(await stored(), ['published', 'scheduled'], 'the rows are untouched; the dates decide');
  seen = await store.inspect(a.articleId);
  assert.deepEqual([seen.inForceVersionId, seen.versions.map(v => v.displayState)], [v2, ['published', 'archived']]);
  // The stored rows catch up at the next change, in one step, and say who did it.
  assert.deepEqual(await store.settleArticle(a.articleId), { ok: true, changed: true });
  assert.deepEqual(await stored(), ['archived', 'published']);
  assert.equal((await db('AssistantArticleVersion').where({ id: a.versionId }).first()).supersededByVersionId, v2);
  assert.deepEqual((await store.inspect(a.articleId)).events.slice(-2).map(e => [e.action, e.actorId, e.fromStatus, e.toStatus]), [['supersede', 'system', 'published', 'archived'], ['activate', 'system', 'scheduled', 'published']]);
  assert.deepEqual(await store.settleArticle(a.articleId), { ok: true, changed: false }, 'tidying twice changes nothing');
  assert.deepEqual(await read(), [true, 2, 'Second synthetic answer.']);
  assert.equal((await served(a.articleId)).length, 1);
  clock = new Date(START);
});

test('scheduled replacement: no accidental gap, no second waiting version, and a scheduled version can be stopped', async () => {
  clock = new Date(START);
  const a = await publishedArticle({ expiresAt: '2027-01-20T00:00:00Z' });
  const v2 = await approvedNextVersion(a, { controls: { effectiveAt: '2027-02-01T00:00:00Z', expiresAt: null } });
  const gap = await store.act(v2, 'publish', { actor: publisher });
  assert.deepEqual([gap.ok, gap.error, gap.currentExpiresAt, gap.effectiveAt], [false, 'schedule_leaves_gap', '2027-01-20T00:00:00.000Z', '2027-02-01T00:00:00.000Z']);
  assert.equal((await db('AssistantArticleVersion').where({ id: v2 }).first()).status, 'approved', 'a refused step changes nothing');
  assert.equal((await store.act(v2, 'publish', { actor: publisher, acknowledgeGap: true })).status, 'scheduled');
  // One waiting version per article: another draft cannot be stacked behind it (in code, and in the database).
  assert.equal((await store.createVersion(a.articleId, {}, author)).error, 'open_version_exists');
  const { id: _i, ...row } = await db('AssistantArticleVersion').where({ id: v2 }).first();
  await assert.rejects(db('AssistantArticleVersion').insert({ ...row, id: `${run}-second-waiting`, version: 9, status: 'draft', authorisedRoles: '[]', requiredFlags: '[]' }), /assistant_article_version_one_open/);
  await assert.rejects(db('AssistantArticleVersion').where({ id: v2 }).update({ effectiveAt: null }), /assistant_article_version_ck/, 'a scheduled version always has a start date');
  // The acknowledged gap is real: nothing answers between the end of one and the start of the other.
  clock = new Date('2027-01-25T00:00:00Z');
  assert.deepEqual((await store.readForCaller(a.articleKey, { locale: 'en' })).reasons, [N.EXPIRED]);
  // Stopping it: back to approved (publication is undone, the review stands), and version 1 is as it was.
  assert.equal((await store.act(v2, 'unschedule', { actor: publisher })).error, 'reason_required');
  assert.equal((await store.act(v2, 'unschedule', { actor: publisher, reason: 'Synthetic date moved' })).status, 'approved');
  const back = await db('AssistantArticleVersion').where({ id: v2 }).first();
  assert.deepEqual([back.status, back.publishedBy, back.publishedAt, back.reviewerId], ['approved', null, null, reviewer.id]);
  assert.equal((await db('AssistantArticleVersion').where({ id: a.versionId }).first()).status, 'published');
  // Withdrawing a scheduled version needs a reason and leaves the served one alone.
  assert.equal((await store.act(v2, 'publish', { actor: publisher, acknowledgeGap: true })).status, 'scheduled');
  assert.equal((await store.act(v2, 'withdraw', { actor: publisher, reason: 'Synthetic wrong text' })).status, 'withdrawn');
  clock = new Date('2027-01-15T00:00:00Z');
  assert.equal((await store.readForCaller(a.articleKey, { locale: 'en' })).version, 1);
  clock = new Date(START);
});

test('translation versioning: changing the English withdraws the Kiswahili approval; old Kiswahili is never shown for new English', async () => {
  clock = new Date(START);
  const a = await publishedArticle();
  const placeholder = '[SW PENDING NATIVE REVIEW] synthetic placeholder for version 1';
  assert.equal((await store.saveTranslation(a.versionId, words('sw', placeholder), translator, { forNativeReview: true })).ok, true);
  assert.equal((await store.approveTranslation(a.versionId, 'sw', reviewer)).ok, true);
  const sw = () => store.readForCaller(a.articleKey, { locale: 'sw' });
  assert.deepEqual([(await sw()).version, (await sw()).answer], [1, placeholder]);
  // Version 2 starts as a copy: both languages still approved, because nothing has changed yet.
  const v2 = await store.createVersion(a.articleId, {}, author2);
  let rows = (await store.inspect(a.articleId)).versions[0].translations;
  assert.deepEqual(rows.map(t => [t.locale, t.reviewStatus]).sort(), [['en', 'approved'], ['sw', 'approved']]);
  // The English changes (a different commercial fact). The Kiswahili in this version no longer says the same thing.
  const saved = await store.saveTranslation(v2.versionId, words('en', 'Second synthetic answer: the price has changed.'), author2);
  assert.deepEqual([saved.ok, saved.invalidated], [true, ['sw']]);
  rows = (await store.inspect(a.articleId)).versions[0].translations;
  assert.deepEqual(rows.map(t => [t.locale, t.reviewStatus, t.reviewedBy]).sort(), [['en', 'draft', null], ['sw', 'draft', null]]);
  assert.equal((await store.inspect(a.articleId)).events.at(-1).action, 'translation_invalidated');
  // It cannot simply be approved again: it was written from the old English.
  assert.equal((await store.approveTranslation(v2.versionId, 'sw', reviewer2)).error, 'translation_out_of_date');
  // Saving the same English again invalidates nothing.
  assert.deepEqual((await store.saveTranslation(v2.versionId, words('en', 'Second synthetic answer: the price has changed.'), author2)).invalidated, []);
  // Until version 2 is in force, version 1 answers in both languages, each consistent with its own English.
  assert.deepEqual([(await sw()).version, (await sw()).answer], [1, placeholder]);
  // Version 2 goes live with English only.
  assert.equal((await store.approveTranslation(v2.versionId, 'en', reviewer)).ok, true);
  for (const [action, actor] of [['submit', author2], ['approve', reviewer], ['publish', publisher]]) assert.equal((await store.act(v2.versionId, action, { actor })).ok, true, action);
  assert.equal((await store.readForCaller(a.articleKey, { locale: 'en' })).answer, 'Second synthetic answer: the price has changed.');
  // Kiswahili: a reason, not version 1's words and not English.
  const refused = await sw();
  assert.deepEqual(refused, { servable: false, reasons: [N.TRANSLATION_UNAPPROVED] });
  assert.ok(!JSON.stringify(refused).includes('synthetic placeholder'));
  // Even if a row were forced to "approved" in the database, words written from other English are not served.
  const swRow = await db('AssistantArticleTranslation').where({ versionId: v2.versionId, locale: 'sw' }).first();
  await db('AssistantArticleTranslation').where({ id: swRow.id }).update({ reviewStatus: 'approved', reviewedBy: 'syn_forced', reviewedAt: new Date() });
  assert.deepEqual(await sw(), { servable: false, reasons: [N.TRANSLATION_OUTDATED] });
  await db('AssistantArticleTranslation').where({ id: swRow.id }).update({ reviewStatus: 'draft', reviewedBy: null, reviewedAt: null });
  // Redone from the new English by a translator and approved by someone else: served again.
  const redone = '[SW PENDING NATIVE REVIEW] synthetic placeholder for version 2';
  assert.equal((await store.saveTranslation(v2.versionId, words('sw', redone), translator, { forNativeReview: true })).ok, true);
  const enNow = await db('AssistantArticleTranslation').where({ versionId: v2.versionId, locale: 'en' }).first();
  assert.equal((await db('AssistantArticleTranslation').where({ versionId: v2.versionId, locale: 'sw' }).first()).sourceHash, textHash(enNow));
  assert.equal((await store.approveTranslation(v2.versionId, 'sw', reviewer2)).ok, true);
  assert.deepEqual([(await sw()).version, (await sw()).answer], [2, redone]);
  // The archived version keeps its own words, untouched.
  const old = (await store.inspect(a.articleId)).versions[1].translations.find(t => t.locale === 'sw');
  assert.deepEqual([old.answer, old.reviewStatus], [placeholder, 'approved']);
  // A translation cannot exist without the English it translates.
  assert.equal((await store.createArticle(input({ translations: [words('sw', '[SW PENDING NATIVE REVIEW] alone')] }), author)).problems.includes('english_text_required'), true);
});

test('sensitive content: enhanced approval is held in code and in the database', async () => {
  clock = new Date(START);
  const both = { id: reviewer.id, permissions: [P.REVIEW, P.TRANSLATION_REVIEW, P.PUBLISH] };
  // Standard content: the reviewer, explicitly given the publish permission too, may publish.
  const plain = await store.createArticle(input(), author);
  await store.approveTranslation(plain.versionId, 'en', reviewer);
  await store.act(plain.versionId, 'submit', { actor: author });
  assert.equal((await store.act(plain.versionId, 'approve', { actor: both })).ok, true);
  assert.equal((await store.act(plain.versionId, 'publish', { actor: both })).status, 'published');
  assert.equal((await db('AssistantArticleVersion').where({ id: plain.versionId }).first()).approvalPolicy, 'standard');
  // A payments article (KB-06) and a commercially sensitive one in an ordinary category are both "enhanced".
  for (const over of [{ categoryKey: 'KB-06' }, { categoryKey: 'KB-05', sensitivity: 'commercial' }, { categoryKey: 'KB-16', sensitivity: 'partner_confidential' }]) {
    const made = await store.createArticle(input({ ...over, sourceVerifiedAt: null }), author);
    const row = () => db('AssistantArticleVersion').where({ id: made.versionId }).first();
    assert.equal((await row()).approvalPolicy, 'enhanced', JSON.stringify(over));
    await store.approveTranslation(made.versionId, 'en', reviewer);
    await store.act(made.versionId, 'submit', { actor: author });
    // Not approved against an unverified source.
    assert.equal((await store.act(made.versionId, 'approve', { actor: both })).error, 'source_verification_required');
    await assert.rejects(db('AssistantArticleVersion').where({ id: made.versionId }).update({ status: 'approved', reviewerId: reviewer.id, reviewedAt: new Date() }), /assistant_article_version_ck/, 'the database refuses it too');
    await store.act(made.versionId, 'request_changes', { actor: both, reason: 'Synthetic: verify the source' });
    assert.equal((await store.updateControls(made.versionId, { sourceVerifiedAt: '2027-01-08T00:00:00Z' }, author)).ok, true);
    await store.act(made.versionId, 'submit', { actor: author });
    assert.equal((await store.act(made.versionId, 'approve', { actor: both })).ok, true);
    // Not published by the author or by the reviewer, whatever permissions they hold.
    assert.equal((await store.act(made.versionId, 'publish', { actor: both })).error, 'independent_publisher_required');
    assert.equal((await store.act(made.versionId, 'publish', { actor: { id: author.id, permissions: Object.values(P) } })).error, 'independent_publisher_required');
    for (const publishedBy of [author.id, reviewer.id]) {
      await assert.rejects(db('AssistantArticleVersion').where({ id: made.versionId }).update({ status: 'published', publishedBy, publishedAt: new Date() }), /assistant_article_version_ck/, `the database refuses ${publishedBy}`);
    }
    assert.equal((await store.act(made.versionId, 'publish', { actor: publisher })).status, 'published');
    const done = await row();
    assert.equal(new Set([done.authorId, done.reviewerId, done.publishedBy]).size, 3, 'three different people');
  }
  // Making a draft sensitive raises its policy; it cannot be lowered by leaving the category sensitive.
  const draft = await store.createArticle(input(), author);
  await store.updateControls(draft.versionId, { sensitivity: 'commercial' }, author);
  assert.equal((await db('AssistantArticleVersion').where({ id: draft.versionId }).first()).approvalPolicy, 'enhanced');
  const kb19 = await store.createArticle(input({ categoryKey: 'KB-19' }), author);
  await store.updateControls(kb19.versionId, { sensitivity: 'public' }, author);
  assert.equal((await db('AssistantArticleVersion').where({ id: kb19.versionId }).first()).approvalPolicy, 'enhanced');
  await assert.rejects(db('AssistantArticleVersion').where({ id: draft.versionId }).update({ sensitivity: 'secret' }), /assistant_article_version_ck/);
  await assert.rejects(db('AssistantArticleVersion').where({ id: draft.versionId }).update({ capability: 'initiate_action' }), /assistant_article_version_ck/);
});

// Two requests arriving together. Each race is run several times; every time exactly one side may win, the loser
// gets a clear refusal, and the rows and the history agree with what was answered.
const RACES = 6;
const together = (...jobs) => Promise.all(jobs.map(job => job()));
const outcomes = results => results.map(r => (r.ok ? 'ok' : r.error)).sort();
async function consistent(articleId, label) {
  const rows = await db('AssistantArticleVersion').where({ articleId });
  assert.ok(rows.filter(v => ['published', 'suspended'].includes(v.status)).length <= 1, `${label}: at most one served version`);
  assert.ok(rows.filter(v => ['draft', 'pending_review', 'changes_requested', 'approved', 'scheduled'].includes(v.status)).length <= 1, `${label}: at most one version in preparation`);
  const events = await db('AssistantArticleEvent').where({ articleId }).orderBy('seq');
  // Each version's history is a chain: every step starts from the state the one before it ended in.
  for (const v of rows) {
    const chain = events.filter(e => e.versionId === v.id && e.toStatus);
    for (let i = 1; i < chain.length; i += 1) assert.equal(chain[i].fromStatus, chain[i - 1].toStatus, `${label}: version ${v.version} history is unbroken at "${chain[i].action}"`);
    assert.equal(chain.at(-1).toStatus, v.status, `${label}: version ${v.version} history ends where the row is`);
  }
  return { rows, events };
}

test('concurrency: two people editing the same draft at once; the second is told, never silently overwritten', async () => {
  clock = new Date(START);
  for (let i = 0; i < RACES; i += 1) {
    const made = await store.createArticle(input(), author);
    const edit = (sourceRef, who) => () => store.updateControls(made.versionId, { sourceRef }, who, { expectedRevision: 1 });
    const results = await together(edit(`synthetic source A ${i}`, author), edit(`synthetic source B ${i}`, author2));
    assert.deepEqual(outcomes(results), ['ok', 'stale_revision'], `run ${i}`);
    const row = await db('AssistantArticleVersion').where({ id: made.versionId }).first();
    assert.equal(row.revision, 2);
    const winner = results.findIndex(r => r.ok);
    assert.equal(row.sourceRef, `synthetic source ${winner === 0 ? 'A' : 'B'} ${i}`, 'the stored value is the winner\'s, whole');
    assert.equal(results.find(r => !r.ok).revision, 2, 'the loser is told the revision to reload');
    // Words and controls share the one revision, so an edit of the words also notices an edit of the controls.
    const words2 = await together(
      () => store.saveTranslation(made.versionId, words('en', `Synthetic answer A ${i}`), author, { expectedRevision: 2 }),
      () => store.saveTranslation(made.versionId, words('en', `Synthetic answer B ${i}`), author2, { expectedRevision: 2 }),
    );
    assert.deepEqual(outcomes(words2), ['ok', 'stale_revision']);
    assert.equal((await db('AssistantArticleEvent').where({ versionId: made.versionId, action: 'translation_saved' })).length, 1, 'one saved edit, one history line');
    // A lifecycle step made against an old revision is refused as well.
    assert.equal((await store.act(made.versionId, 'submit', { actor: author, expectedRevision: 1 })).error, 'stale_revision');
    assert.equal((await store.act(made.versionId, 'submit', { actor: author, expectedRevision: 3 })).ok, true);
    await consistent(made.articleId, `edit ${i}`);
  }
});

test('concurrency: two approvals, two publications, two translation approvals; each happens once', async () => {
  clock = new Date(START);
  for (let i = 0; i < RACES; i += 1) {
    const made = await store.createArticle(input({ translations: [words('en'), words('sw', '[SW PENDING NATIVE REVIEW] synthetic')] }), author);
    const tr = await together(() => store.approveTranslation(made.versionId, 'en', reviewer), () => store.approveTranslation(made.versionId, 'en', reviewer2));
    assert.deepEqual(outcomes(tr), ['already_approved', 'ok'], `translation ${i}`);
    assert.equal((await db('AssistantArticleEvent').where({ versionId: made.versionId, action: 'translation_approved' })).length, 1);
    // Different languages at once do not block each other and both are kept.
    const made2 = await store.createArticle(input({ translations: [words('en'), words('sw', '[SW PENDING NATIVE REVIEW] synthetic')] }), author);
    assert.deepEqual(outcomes(await together(() => store.approveTranslation(made2.versionId, 'en', reviewer), () => store.approveTranslation(made2.versionId, 'sw', reviewer2))), ['ok', 'ok']);
    assert.deepEqual((await db('AssistantArticleTranslation').where({ versionId: made2.versionId })).map(t => t.reviewStatus), ['approved', 'approved']);
    assert.equal((await db('AssistantArticleVersion').where({ id: made2.versionId }).first()).revision, 3, 'neither update was lost');

    await store.act(made.versionId, 'submit', { actor: author });
    const approvals = await together(() => store.act(made.versionId, 'approve', { actor: reviewer }), () => store.act(made.versionId, 'approve', { actor: reviewer2 }));
    assert.deepEqual(outcomes(approvals), ['invalid_transition', 'ok'], `approval ${i}`);
    const row = await db('AssistantArticleVersion').where({ id: made.versionId }).first();
    assert.equal(row.reviewerId, approvals[0].ok ? reviewer.id : reviewer2.id, 'the reviewer on record is the one who was told yes');
    const publications = await together(() => store.act(made.versionId, 'publish', { actor: publisher }), () => store.act(made.versionId, 'publish', { actor: publisher2 }));
    assert.deepEqual(outcomes(publications), ['invalid_transition', 'ok'], `publication ${i}`);
    assert.equal((await db('AssistantArticleVersion').where({ id: made.versionId }).first()).publishedBy, publications[0].ok ? publisher.id : publisher2.id);
    const { events } = await consistent(made.articleId, `approve/publish ${i}`);
    assert.deepEqual(events.filter(e => e.toStatus).map(e => e.action), ['created', 'submit', 'approve', 'publish']);
  }
});

test('concurrency: publication against withdrawal, suspension and another publication; one served version, an unbroken history', async () => {
  clock = new Date(START);
  for (let i = 0; i < RACES; i += 1) {
    // Publishing version 2 while version 1 is being withdrawn: both are valid in either order.
    const a = await publishedArticle();
    const v2 = await approvedNextVersion(a);
    const race = await together(() => store.act(v2, 'publish', { actor: publisher }), () => store.act(a.versionId, 'withdraw', { actor: publisher2, reason: 'Synthetic concurrent withdrawal' }));
    const { rows } = await consistent(a.articleId, `publish/withdraw ${i}`);
    const byVersion = Object.fromEntries(rows.map(v => [v.version, v.status]));
    assert.equal(byVersion[2], 'published', 'the new version is live either way');
    // Withdrawal first: version 1 is withdrawn. Publication first: version 1 was superseded, so the withdrawal found nothing to withdraw.
    assert.ok((byVersion[1] === 'withdrawn' && race[1].ok) || (byVersion[1] === 'archived' && race[1].error === 'invalid_transition'), `run ${i}: ${byVersion[1]} / ${JSON.stringify(race[1])}`);
    assert.equal(race[0].ok, true);
    assert.equal((await store.readForCaller(a.articleKey, { locale: 'en' })).version, 2);

    // Publishing version 2 while version 1 is being suspended.
    const b = await publishedArticle();
    const b2 = await approvedNextVersion(b);
    const race2 = await together(() => store.act(b2, 'publish', { actor: publisher }), () => store.act(b.versionId, 'suspend', { actor: publisher2, reason: 'Synthetic concurrent suspension' }));
    const after = await consistent(b.articleId, `publish/suspend ${i}`);
    assert.equal(race2[0].ok, true);
    assert.deepEqual(after.rows.sort((x, y) => x.version - y.version).map(v => v.status), ['archived', 'published'], 'suspended or not, version 1 is superseded and only version 2 is served');
    assert.equal((await served(b.articleId)).length, 1);

    // Publication against withdrawal of the SAME version: it is either live or withdrawn, never both, never lost.
    const c = await store.createArticle(input(), author);
    await store.approveTranslation(c.versionId, 'en', reviewer);
    await store.act(c.versionId, 'submit', { actor: author });
    await store.act(c.versionId, 'approve', { actor: reviewer });
    const race3 = await together(() => store.act(c.versionId, 'publish', { actor: publisher }), () => store.act(c.versionId, 'withdraw', { actor: publisher2, reason: 'Synthetic concurrent withdrawal' }));
    const final = (await consistent(c.articleId, `publish/withdraw same ${i}`)).rows[0].status;
    assert.equal(race3[0].ok, true, 'the publication is valid in either order');
    assert.equal(final, race3[1].ok ? 'withdrawn' : 'published');
    if (!race3[1].ok) assert.equal(race3[1].error, 'invalid_transition', 'a withdrawal that arrived first found nothing published');
  }
});

test('concurrency: restoring archived content twice at once, and the database as the last line of defence', async () => {
  clock = new Date(START);
  for (let i = 0; i < RACES; i += 1) {
    const a = await publishedArticle();
    await store.act(a.versionId, 'withdraw', { actor: publisher, reason: 'Synthetic withdrawal' });
    await store.act(a.versionId, 'archive', { actor: publisher });
    const restore = who => () => store.createVersion(a.articleId, { fromVersionId: a.versionId }, who);
    const results = await together(restore(author), restore(author2));
    assert.deepEqual(outcomes(results), ['ok', 'open_version_exists'], `run ${i}`);
    const { rows, events } = await consistent(a.articleId, `restore ${i}`);
    assert.deepEqual(rows.map(v => [v.version, v.status]).sort(), [[1, 'archived'], [2, 'draft']]);
    assert.equal(events.filter(e => e.action === 'version_created' || e.action === 'version_restored').length, 1);
    assert.deepEqual((await store.readForCaller(a.articleKey, { locale: 'en' })).reasons, [N.NOT_PUBLISHED], 'a restored version is a draft: it goes through review again');
  }
  // History order is the order things happened in, with no two entries sharing a place.
  const seqs = (await db('AssistantArticleEvent').join('AssistantArticle', 'AssistantArticle.id', 'AssistantArticleEvent.articleId').where('articleKey', 'like', `${run}-%`).orderBy('seq').pluck('seq')).map(Number);
  assert.equal(new Set(seqs).size, seqs.length);
  assert.ok(seqs.every((n, k) => k === 0 || n > seqs[k - 1]));
  // Should code ever be wrong, the database still refuses a second served version and a second one in preparation.
  const a = await publishedArticle();
  const v2 = await approvedNextVersion(a);
  await assert.rejects(db('AssistantArticleVersion').where({ id: v2 }).update({ status: 'published', publishedBy: publisher.id, publishedAt: new Date() }), /assistant_article_version_one_served/);
  await assert.rejects(db('AssistantArticleVersion').where({ id: a.versionId }).update({ revision: 0 }), /assistant_article_version_ck/);
  await assert.rejects(db('AssistantArticleTranslation').where({ versionId: v2 }).update({ sourceHash: 'not-a-hash' }), /assistant_article_translation_ck/);
});

test('migration: down refuses while knowledge exists, then removes exactly its four tables; up restores them; nothing else changes', async () => {
  const others = async () => (await db.raw(`select table_name from information_schema.tables where table_schema = 'public' and table_name not like 'AssistantArticle%' order by 1`)).rows.map(r => r.table_name).join(',');
  const mine = async () => (await db.raw(`select table_name from information_schema.tables where table_schema = 'public' and table_name like 'AssistantArticle%' order by 1`)).rows.map(r => r.table_name);
  const before = await others();
  // Everything about every OTHER table: columns, types, defaults, constraints, indexes, and how many rows each holds.
  const fingerprint = async () => {
    const q = async sql => JSON.stringify((await db.raw(sql)).rows);
    const tables = (await db.raw(`select table_name from information_schema.tables where table_schema = 'public' and table_name not like 'AssistantArticle%' order by 1`)).rows.map(r => r.table_name);
    const counts = [];
    for (const t of tables) counts.push(`${t}=${(await db.raw('select count(*)::int as c from ??', [t])).rows[0].c}`);
    return [
      await q(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name not like 'AssistantArticle%' order by 1, 2`),
      await q(`select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as def from pg_constraint where connamespace = 'public'::regnamespace and conrelid::regclass::text not like '%AssistantArticle%' order by 1, 2`),
      await q(`select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' and tablename not like 'AssistantArticle%' order by 1, 2`),
      counts.join(','),
    ];
  };
  const fingerprintBefore = await fingerprint();
  assert.ok(fingerprintBefore[0].length > 10_000, 'the fingerprint really covers the existing schema');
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
  assert.deepEqual(await fingerprint(), fingerprintBefore, 'no existing table, column, constraint, index or row changed');
  const fk = (await db.raw(`select count(*)::int as c from pg_constraint where contype = 'f' and (conrelid::regclass::text like '%AssistantArticle%') <> (confrelid::regclass::text like '%AssistantArticle%')`)).rows[0].c;
  assert.equal(fk, 0, 'no foreign key joins the knowledge tables to any existing table');
  // The rebuilt tables carry the rules again.
  const made = await store.createArticle(input(), author);
  assert.equal(made.ok, true);
  await assert.rejects(db('AssistantArticleVersion').where({ id: made.versionId }).update({ status: 'approved', reviewerId: author.id, reviewedAt: new Date() }), /assistant_article_version_ck/);
  await assert.rejects(migration.up(db), /already exists/, 'up does not run over existing tables');
});
