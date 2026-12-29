// Flexi AI-2D1 · the first batch of proposed article drafts, their local import through the staff API, the draft
// preview, and the saved evaluation scenarios. Over real HTTP against the isolated CI database, with synthetic staff
// accounts; every row this file creates is removed afterwards. Nothing here approves or publishes a proposed draft.
import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';
import { PRODUCT_REGISTER } from '../src/assistant/product-availability.mjs';
import { RUNTIME_CONTROL_NAMES } from '../src/assistant/runtime-controls.mjs';
import { validateArticleControls, validateTranslation, KB_LOCALES } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { isSynthetic } from '../src/assistant/knowledge/knowledge-admin-service.mjs';
import { importDrafts, draftBody } from '../scripts/assistant/import-knowledge-drafts.mjs';
import { evaluateScenario, runEvaluation, validateScenario, TARGET_300 } from '../src/assistant/evaluation/knowledge-evaluation.mjs';
import { ENQUIRIES as BENCHMARK_QUESTIONS } from './support/assistant-ai2b-benchmark.mjs';
import { assertIsolatedDatabase, wipe } from './support/assistant-ai2b-kb.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = rel => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const EXPORT = read('docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1.json');
const SAVED = read('src/assistant/evaluation/saved-scenarios-batch-1.json');
const INVENTORY = (() => { const d = read('src/assistant/planning/faq-inventory.json'); return Array.isArray(d) ? d : (d.items ?? d.inventory); })();
const DRAFTS = EXPORT.articles;
const KEYS = DRAFTS.map(a => a.articleKey);
const express = createRequire(path.join(root, 'package.json'))('express');
const BASE = '/admin/assistant/knowledge';
const run = `d${Date.now().toString(36)}`;
let server; let base;
const S = {}; const madeUsers = [];
const calls = [];

async function staff(name, permissions) {
  const id = `usr_${run}_${name}`;
  await db('User').insert({ id, userType: 'admin', displayName: `Synthetic ${name}`, accountStatus: 'active', updatedAt: new Date(), portalUser: true, aclPermissions: permissions });
  madeUsers.push(id);
  S[name] = { id, claims: { sub: id, userType: 'admin', portalUser: true, aclPermissions: permissions } };
}
async function call(method, url, { as, body } = {}) {
  const res = await fetch(`${base}${url}`, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(as ? { authorization: `Bearer ${sign(S[as].claims)}` } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}
const get = (url, as) => call('GET', `${BASE}${url}`, { as });
const post = (url, as, body = {}) => call('POST', `${BASE}${url}`, { as, body });
const put = (url, as, body = {}) => call('PUT', `${BASE}${url}`, { as, body });
const okay = (r, what = '') => { assert.equal(r.status, 200, `${what} ${r.status} ${r.text.slice(0, 300)}`); return r.body; };
/** The importer's one way to the server: a staff API call as `as`, recorded. */
const requestAs = as => async (method, url, body) => { calls.push(`${method} ${url.split('?')[0]}`); const r = await call(method, url, { as, body }); return { status: r.status, body: r.body }; };
const simulate = (b, as = 'viewer') => post('/simulate', as, { ...b, assume: { environment: 'test', ...(b.assume ?? {}) } });
/** Removes articles by exact key (the proposed drafts use the planned keys, not a per-run prefix). */
async function removeKeys(keys) {
  const ids = (await db('AssistantArticle').whereIn('articleKey', keys).select('id')).map(r => r.id);
  if (!ids.length) return;
  const versions = (await db('AssistantArticleVersion').whereIn('articleId', ids).select('id')).map(r => r.id);
  await db('AssistantArticleEvent').whereIn('articleId', ids).del();
  await db('AssistantArticleTranslation').whereIn('versionId', versions).del();
  await db('AssistantArticleVersion').update({ supersededByVersionId: null }).whereIn('articleId', ids);
  await db('AssistantArticleVersion').whereIn('articleId', ids).del();
  await db('AssistantArticle').whereIn('id', ids).del();
}
const stored = async key => {
  const a = await db('AssistantArticle').where({ articleKey: key }).first();
  if (!a) return null;
  const versions = await db('AssistantArticleVersion').where({ articleId: a.id }).orderBy('version', 'desc');
  const words = await db('AssistantArticleTranslation').whereIn('versionId', versions.map(v => v.id));
  return { article: a, versions, words };
};
const snapshot = async () => ({
  articles: Number((await db('AssistantArticle').count({ c: '*' }))[0].c), versions: Number((await db('AssistantArticleVersion').count({ c: '*' }))[0].c),
  words: Number((await db('AssistantArticleTranslation').count({ c: '*' }))[0].c), events: Number((await db('AssistantArticleEvent').count({ c: '*' }))[0].c),
  revisions: (await db('AssistantArticleVersion').sum({ s: 'revision' }))[0].s,
});

before(async () => {
  await assertIsolatedDatabase(db);
  for (const name of ['AI_ASSISTANT', 'AI_PUBLIC_ASSISTANT', 'AI_MEMBER_ASSISTANT', 'AI_LIVE_INFERENCE', 'AI_ACTIONS', 'AI_KNOWLEDGE_ADMIN']) delete process.env[name];
  assert.equal(await db('AssistantArticle').whereIn('articleKey', KEYS).first(), undefined, 'the isolated database already holds a proposed draft key: this spec will not touch it');
  const functions = {};
  const dir = path.join(root, 'functions');
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.mjs') && f !== 'index.mjs').sort()) {
    const mod = await import(path.join(dir, file));
    for (const [name, d] of Object.entries(mod)) if (d && typeof d === 'object' && (d.onRequest || d.onGuard)) functions[name] = d;
  }
  const app = express();
  app.use(express.json());
  mountGuards(Object.keys(functions).filter(k => functions[k].onGuard), functions, app);
  mountHttpRoutes(Object.keys(functions).filter(k => functions[k].onRequest), functions, app);
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await staff('viewer', ['knowledge_view']);
  await staff('author', ['knowledge_author']);
  await staff('author2', ['knowledge_author']);
  await staff('translator', ['knowledge_translate']);
  await staff('reviewer', ['knowledge_review', 'knowledge_translation_review']);
  await staff('publisher', ['knowledge_publish']);
  await staff('other', ['gyms', 'payments']);
});
beforeEach(() => { process.env.AI_KNOWLEDGE_ADMIN = 'true'; });
after(async () => {
  delete process.env.AI_KNOWLEDGE_ADMIN;
  await removeKeys(KEYS);
  await wipe(db, run);
  await db('User').whereIn('id', madeUsers).del();
  await new Promise(resolve => server.close(resolve));
});

// ── the export itself ────────────────────────────────────────────────────────

test('the export: 36 questions revalidated, each either drafted or returned to blocked with what is missing; it matches its source table', () => {
  execFileSync('python3', ['scripts/assistant/build-knowledge-drafts.py', '--check'], { cwd: root });
  assert.deepEqual(EXPORT.counts, { revalidated: 36, drafted: DRAFTS.length, returnedToBlocked: EXPORT.notDrafted.length });
  assert.equal(DRAFTS.length + EXPORT.notDrafted.length, 36);
  // The first plan's 36 (AI-2D2 keeps that history on each item as `originalReadiness`).
  const ready = INVENTORY.filter(i => (i.originalReadiness ?? i.readiness) === 'ready_to_draft');
  assert.equal(ready.length, 36, 'the first plan still lists 36 ready questions');
  assert.deepEqual(INVENTORY.filter(i => i.statusHistory?.[0]?.to === 'blocked').map(i => i.articleKey).sort(), EXPORT.notDrafted.map(n => n.articleKey).sort(), 'the five returned questions are blocked in the planning data, with their history');
  assert.deepEqual([...KEYS, ...EXPORT.notDrafted.map(n => n.articleKey)].sort(), ready.map(i => i.articleKey).sort(), 'exactly the 36 ready questions, each once');
  for (const a of DRAFTS) {
    const planned = ready.find(i => i.articleKey === a.articleKey);
    assert.deepEqual([a.number, a.categoryKey, a.en.question], [planned.number, planned.categoryKey, planned.question], a.articleKey);
  }
  for (const n of EXPORT.notDrafted) for (const f of ['reason', 'missing', 'owner', 'question']) assert.ok(String(n[f] ?? '').length > (f === 'owner' ? 3 : 10), `${n.articleKey}.${f}`);
  assert.match(EXPORT.status, /not approved, not published, not translated/);
});

test('content standards: every draft carries the required fields, is valid for the knowledge base, and promises nothing it may not', () => {
  const known = { knownProducts: Object.keys(PRODUCT_REGISTER), knownControls: RUNTIME_CONTROL_NAMES };
  for (const a of DRAFTS) {
    const at = a.articleKey;
    for (const f of ['articleKey', 'categoryKey', 'productKey', 'audience', 'sensitivity', 'capability', 'requiredCommercialStatus', 'sourceRef', 'sourceVersion', 'sourceCheckedOn', 'businessOwner', 'review']) assert.ok(typeof a[f] === 'string' && a[f].length > 1, `${at}.${f}`);
    for (const f of ['authorisedRoles', 'requiredFlags', 'evidence', 'openPoints']) assert.ok(Array.isArray(a[f]), `${at}.${f}`);
    assert.ok(a.evidence.length >= 2, `${at} names its evidence`);
    assert.deepEqual(validateArticleControls(draftBody(a), known), [], at);
    assert.deepEqual(validateTranslation(draftBody(a).translations[0]), [], at);
    assert.ok(a.en.alternativeQuestions.length >= 2 && a.en.keywords.length >= 3, `${at} has other ways of asking and keywords`);
    // Proposed content is not a synthetic fixture, and is marked as proposed.
    assert.equal(isSynthetic({ articleKey: a.articleKey, sourceRef: a.sourceRef }), false, at);
    assert.match(a.sourceRef, /^Proposed draft AI-2D1 · /, at);
    // Nobody has verified a source or approved a translation by writing this file.
    assert.equal(a.sourceVerifiedAt, null, at);
    assert.deepEqual(Object.keys(a).filter(k => KB_LOCALES.includes(k)), ['en'], `${at}: English only; no Kiswahili was written`);
    assert.match(a.translationStatus.sw, /^not supplied/, at);
    const words = [a.en.title, a.en.question, a.en.answer, ...a.en.alternativeQuestions].join('\n');
    // No prices, amounts, percentages or periods of time.
    assert.doesNotMatch(words, /\b(TZS|TSh|Tsh|shillings?|USD)\b|[%$]|\b\d+\s*(hours?|days?|weeks?|minutes?|months?)\b|\b\d{3,}\b/i, `${at} states an amount or a time limit`);
    // No switch names, internal system names or provider names.
    assert.doesNotMatch(words, /\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\b|\b(flag|feature switch|backend|API|database|AzamPay|Selcom|Beem|Firebase|sandbox)\b/i, `${at} uses an internal name`);
    // No marketing language.
    assert.doesNotMatch(words, /\b(best|amazing|world-class|seamless|revolutionary|cheapest|guaranteed?)\b/i, `${at} reads as marketing`);
    // Live values are not knowledge.
    assert.doesNotMatch(a.en.answer, /\b(your balance is|expires on \d|in stock)\b/i, at);
    // Sensitive money content goes through the enhanced approval.
    if (a.categoryKey === 'KB-06' || a.sensitivity !== 'public') assert.match(a.review, /^Enhanced/, at);
    if (a.sensitivity === 'commercial') assert.match(a.review, /sign-off/, at);
  }
  // Role names are the ones the knowledge base knows.
  assert.deepEqual([...new Set(DRAFTS.flatMap(a => a.authorisedRoles))].sort(), ['gym_operator', 'member', 'vendor']);
});

// ── local import through the staff API ───────────────────────────────────────

test('import: a dry run creates nothing; someone without the author permission creates nothing', async () => {
  const before = await snapshot();
  const dry = await importDrafts({ request: requestAs('author'), articles: DRAFTS, dryRun: true });
  assert.deepEqual([dry.created.length, dry.existing.length, dry.failed.length], [DRAFTS.length, 0, 0]);
  const viewer = await importDrafts({ request: requestAs('viewer'), articles: DRAFTS });
  assert.deepEqual([viewer.created.length, viewer.failed.length], [0, DRAFTS.length]);
  assert.ok(viewer.failed.every(f => f.status === 403));
  await assert.rejects(importDrafts({ request: requestAs('other'), articles: DRAFTS }), /could not read the existing articles \(403/);
  await assert.rejects(importDrafts({ request: requestAs(null), articles: DRAFTS }), /401/);
  assert.deepEqual(await snapshot(), before);
  await assert.rejects(importDrafts({ request: requestAs('author'), articles: [...DRAFTS, DRAFTS[0]] }), /twice/);
  await assert.rejects(importDrafts({ request: requestAs('author'), articles: [{ ...DRAFTS[0], articleKey: 'demo-x' }] }), /synthetic key/);
});

test('import: an article that already exists under a planned key is left exactly as it is, published or not', async () => {
  const key = DRAFTS[0].articleKey;
  const own = { ...draftBody(DRAFTS[0]), sourceRef: 'synthetic AI-2D1 spec source', sourceVerifiedAt: '2026-12-20T00:00:00Z', translations: [{ locale: 'en', title: `Synthetic ${run} title`, question: `What is qzx${run}wv?`, answer: `Synthetic ${run} answer that is already published.`, alternativeQuestions: [], keywords: [] }] };
  const made = okay(await post('/articles', 'author2', own), 'create');
  okay(await post(`/versions/${made.versionId}/translations/en/approve`, 'reviewer'), 'approve en');
  okay(await post(`/versions/${made.versionId}/submit`, 'author2'), 'submit');
  okay(await post(`/versions/${made.versionId}/approve`, 'reviewer'), 'approve');
  okay(await post(`/versions/${made.versionId}/publish`, 'publisher'), 'publish');
  const before = await stored(key);
  const out = await importDrafts({ request: requestAs('author'), articles: [DRAFTS[0]] });
  assert.deepEqual(out, { created: [], existing: [key], failed: [], dryRun: false });
  assert.deepEqual(await stored(key), before, 'the published article, its version and its words are untouched');
  assert.equal(before.versions[0].status, 'published');
  await removeKeys([key]);
});

test('import: creates every proposed draft once, as a draft by the signed-in author, and only ever reads the list and creates', async () => {
  calls.length = 0;
  const first = await importDrafts({ request: requestAs('author'), articles: DRAFTS });
  assert.deepEqual([first.created.length, first.existing.length, first.failed], [DRAFTS.length, 0, []]);
  assert.deepEqual([...new Set(calls)].sort(), [`GET ${BASE}/articles`, `POST ${BASE}/articles`], 'no other route is ever called: nothing is submitted, approved, published or translated');
  for (const a of DRAFTS) {
    const s = await stored(a.articleKey);
    assert.equal(s.versions.length, 1, a.articleKey);
    const v = s.versions[0];
    assert.deepEqual([v.status, v.version, v.authorId, v.productKey, v.sensitivity, v.sourceVerifiedAt, v.effectiveAt], ['draft', 1, S.author.id, a.productKey, a.sensitivity, null, null], a.articleKey);
    assert.equal(v.sourceRef, a.sourceRef, 'the source reference is kept');
    assert.deepEqual(s.words.map(w => [w.locale, w.reviewStatus, w.answer]), [['en', 'draft', a.en.answer]], `${a.articleKey}: English draft only, not approved; no Kiswahili row`);
    assert.equal(v.approvalPolicy, /^Enhanced/.test(a.review) ? 'enhanced' : 'standard', `${a.articleKey}: the review the export states is the one the knowledge base applies`);
  }
  // Only "created" events exist, each by the importing author.
  const ids = (await db('AssistantArticle').whereIn('articleKey', KEYS).select('id')).map(r => r.id);
  const events = await db('AssistantArticleEvent').whereIn('articleId', ids);
  assert.deepEqual([...new Set(events.map(e => `${e.action}:${e.actorId}`))], [`created:${S.author.id}`]);
  assert.equal(events.length, DRAFTS.length);
});

test('import again: no duplicates, and a draft someone has edited since is preserved', async () => {
  const key = DRAFTS[1].articleKey;
  const mine = await stored(key);
  const edited = { title: mine.words[0].title, question: mine.words[0].question, answer: `${mine.words[0].answer} (edited by a reviewer ${run})`, alternativeQuestions: [], keywords: [] };
  okay(await put(`/versions/${mine.versions[0].id}/translations/en`, 'author2', edited), 'edit');
  const before = await snapshot();
  const again = await importDrafts({ request: requestAs('author'), articles: DRAFTS });
  assert.deepEqual([again.created, again.existing.length, again.failed], [[], DRAFTS.length, []]);
  assert.deepEqual(await snapshot(), before, 'a second import writes nothing');
  assert.equal((await stored(key)).words[0].answer, edited.answer, 'the edited draft is kept');
  assert.equal(Number((await db('AssistantArticle').whereIn('articleKey', KEYS).count({ c: '*' }))[0].c), DRAFTS.length);
});

test('the dashboard counts the proposed drafts as written real articles, none of them published, and synthetic records separately', async () => {
  const o = okay(await get('/overview', 'viewer'));
  assert.equal(o.planning.written, DRAFTS.length);
  // AI-2D2 §3: the batch reconciles from the stored records and the planning data, with nothing counted twice.
  assert.deepEqual([o.planning.planned, o.planning.drafted, o.planning.awaitingDrafting, o.planning.blocked], [100, 31, 12, 57]); // the 12 Wave 1 questions released in AI-2D3 are not in this batch-1 file
  assert.deepEqual([o.pipeline.written, o.pipeline.approved, o.pipeline.publicationReady, o.pipeline.published, o.pipeline.customerEligible, o.pipeline.awaitingBusinessDecisions], [31, 0, 0, 0, 0, 57]);
  assert.deepEqual(o.pipeline.translation, { english: 0, kiswahili: 0, of: 31 });
  assert.equal(o.planning.inForce, 0, 'nothing proposed is in force');
  const list = okay(await get('/articles?synthetic=false&limit=200', 'viewer'));
  assert.ok(KEYS.every(k => list.articles.some(a => a.articleKey === k && a.synthetic === false)));
});

// ── draft preview ────────────────────────────────────────────────────────────

test('draft preview: the people who write and decide can read a draft as a customer would see it; it is marked as a preview and writes nothing', async () => {
  const a = DRAFTS[2]; const s = await stored(a.articleKey); const v = s.versions[0];
  const before = await snapshot();
  for (const as of ['author', 'author2', 'reviewer', 'publisher', 'translator']) {
    const p = okay(await post(`/versions/${v.id}/preview`, as, { locale: 'en' }), as);
    assert.deepEqual([p.preview, p.mode, p.customerEligible, p.synthetic], [true, 'draft_preview', false, false]);
    assert.deepEqual(p.response, { kind: 'answer', locale: 'en', title: a.en.title, question: a.en.question, text: a.en.answer, notice: null, options: [], actions: [] });
    assert.deepEqual(p.outstanding, ['language_not_approved', 'version_not_approved', 'version_not_published', 'not_in_force']);
    assert.deepEqual([p.version.status, p.version.productKey, p.article.articleKey, p.languageStatus], ['draft', a.productKey, a.articleKey, 'draft']);
  }
  // Kiswahili has not been supplied: shown as missing, never filled in from English.
  const sw = okay(await post(`/versions/${v.id}/preview`, 'translator', { locale: 'sw' }));
  assert.deepEqual([sw.response, sw.languageStatus, sw.customerEligible], [null, 'missing', false]);
  assert.ok(sw.outstanding.includes('language_text_missing'));
  // View-only staff, other administrators and signed-out callers are refused.
  const refused = await post(`/versions/${v.id}/preview`, 'viewer', { locale: 'en' });
  assert.deepEqual([refused.status, refused.body.error], [403, 'knowledge_permission_required']);
  assert.ok(!refused.text.includes(a.en.answer));
  assert.equal((await post(`/versions/${v.id}/preview`, 'other')).status, 403);
  assert.equal((await post(`/versions/${v.id}/preview`, null)).status, 401);
  assert.equal((await post('/versions/no-such-version/preview', 'author')).status, 404);
  assert.equal((await post(`/versions/${v.id}/preview`, 'author', { locale: 'fr' })).status, 400);
  process.env.AI_KNOWLEDGE_ADMIN = 'false';
  assert.equal((await post(`/versions/${v.id}/preview`, 'author')).status, 404, 'off with the staff switch');
  process.env.AI_KNOWLEDGE_ADMIN = 'true';
  assert.deepEqual(await snapshot(), before, 'previewing wrote nothing: no event, no revision, no status change');
});

test('draft preview never makes a draft retrievable: after previewing every draft, no customer question is answered from one', async () => {
  for (const a of DRAFTS) {
    const v = (await stored(a.articleKey)).versions[0];
    okay(await post(`/versions/${v.id}/preview`, 'author', { locale: 'en' }));
    const role = { member: 'member', gym_operator: 'gym_owner', vendor: 'vendor' }[a.authorisedRoles[0]] ?? 'guest';
    for (const body of [{ query: a.en.question }, { key: a.articleKey }, { query: a.en.title }]) {
      const r = okay(await simulate({ ...body, as: role, locale: 'en' }));
      assert.equal(r.customerDisplay.eligible, false, `${a.articleKey} ${JSON.stringify(body)}`);
      assert.notEqual(r.proposedCustomerResponse.kind, 'answer');
      assert.ok(!JSON.stringify(r.proposedCustomerResponse).includes(a.en.answer), `${a.articleKey}: draft words in a customer reply`);
      assert.equal(r.matched, null);
    }
  }
});

test('the three views stay apart: a published synthetic article is "in force" in preview and served in simulation, and is never customer-eligible; its newer draft is a draft preview only', async () => {
  const word = `qzk${run}pv`;
  const body = { articleKey: `${run}-pub`, categoryKey: 'KB-01', audience: 'public', productKey: 'support', sourceRef: 'synthetic AI-2D1 spec source', sourceVerifiedAt: '2026-12-20T00:00:00Z',
    translations: [{ locale: 'en', title: `Synthetic ${word}`, question: `What is ${word}?`, answer: `Synthetic approved answer about ${word}.`, alternativeQuestions: [], keywords: [] }] };
  const made = okay(await post('/articles', 'author', body), 'create');
  okay(await post(`/versions/${made.versionId}/translations/en/approve`, 'reviewer'));
  okay(await post(`/versions/${made.versionId}/submit`, 'author'));
  okay(await post(`/versions/${made.versionId}/approve`, 'reviewer'));
  okay(await post(`/versions/${made.versionId}/publish`, 'publisher'));
  const live = okay(await post(`/versions/${made.versionId}/preview`, 'author', { locale: 'en' }));
  assert.deepEqual([live.mode, live.customerEligible, live.classification, live.outstanding, live.synthetic], ['in_force', false, 'simulation_only', [], true]);
  const sim = okay(await simulate({ query: `What is ${word}?` }));
  assert.deepEqual([sim.customerDisplay.eligible, sim.customerDisplay.classification, sim.customerDisplay.actualCustomerEligible, sim.proposedCustomerResponse.kind, sim.proposedCustomerResponse.article.articleKey], [true, 'simulation_only', false, 'answer', body.articleKey]);
  // A newer draft of the same article: previewable, not served. The published words keep answering.
  const v2 = okay(await post(`/articles/${made.articleId}/versions`, 'author2'), 'new version');
  okay(await put(`/versions/${v2.versionId}/translations/en`, 'author2', { title: `Synthetic ${word}`, question: `What is ${word}?`, answer: `UNPUBLISHED rewrite about ${word}.`, alternativeQuestions: [], keywords: [] }), 'rewrite');
  const draft = okay(await post(`/versions/${v2.versionId}/preview`, 'author2', { locale: 'en' }));
  assert.deepEqual([draft.mode, draft.customerEligible, draft.classification, draft.response.text], ['draft_preview', false, 'draft_preview_only', `UNPUBLISHED rewrite about ${word}.`]);
  const after = okay(await simulate({ query: `What is ${word}?` }));
  assert.equal(after.proposedCustomerResponse.text, `Synthetic approved answer about ${word}.`);
  // The evaluation agrees: the published article passes an "answer" scenario; the draft cannot.
  const scenario = { id: 'syn.published', set: 'published', language: 'en', query: `What is ${word}?`, expect: { kind: 'answer', articleKey: body.articleKey, servedLanguage: 'en' } };
  assert.deepEqual(evaluateScenario(scenario, after).failures, []);
  assert.deepEqual(evaluateScenario(scenario, draft).failures, ['published_scenario_needs_a_simulation_result'], 'a preview result can never pass a customer scenario');
});

// ── saved evaluation scenarios ───────────────────────────────────────────────

test('saved scenarios: every one runs and passes; drafts and customer results are counted apart; an incomplete language set is never reported as passing', async () => {
  assert.equal(SAVED.scenarios.length, DRAFTS.length * 2);
  for (const s of SAVED.scenarios) assert.deepEqual(validateScenario(s), [], s.id);
  const preview = async (s) => {
    const v = (await stored(s.articleKey))?.versions[0];
    return v ? okay(await post(`/versions/${v.id}/preview`, 'author', { locale: s.locale ?? 'en' })) : { error: 'article_not_found' };
  };
  const out = await runEvaluation({ scenarios: SAVED.scenarios, simulate: async b => okay(await simulate(b)), preview });
  assert.deepEqual(out.results.filter(r => !r.pass).map(r => [r.id, r.failures]), []);
  assert.deepEqual(out.summary.published, { total: DRAFTS.length, passed: DRAFTS.length, failed: 0 });
  assert.deepEqual(out.summary.draftPreview, { total: DRAFTS.length, passed: DRAFTS.length, failed: 0 });
  assert.deepEqual(out.summary.languages.en, { total: DRAFTS.length, passed: DRAFTS.length, failed: 0, target: 100, status: 'incomplete' });
  assert.deepEqual(out.summary.languages.sw, { total: 0, passed: 0, failed: 0, target: 100, status: 'incomplete' }, 'no Kiswahili question was written, and none is reported as passing');
  assert.deepEqual(out.summary.languages.mixed.status, 'incomplete');
  assert.equal(out.summary.overall, 'incomplete');
  assert.deepEqual(TARGET_300, { en: 100, sw: 100, mixed: 100 });
  assert.deepEqual([SAVED.future300.status, SAVED.future300.held.sw, SAVED.future300.held.mixed, SAVED.future300.independentReviewer], ['incomplete', 0, 0, null]);
  // AI-2D2: what those passes are evidence of. 31 draft isolation + 31 draft preview, and NO customer-answer accuracy.
  assert.deepEqual([out.summary.evidence.draft_isolation.passed, out.summary.evidence.draft_preview.passed, out.summary.evidence.synthetic_approved.total, out.summary.evidence.actual_approved.total, out.summary.evidence.independent.total, out.summary.evidence.unclassified.total], [DRAFTS.length, DRAFTS.length, 0, 0, 0, 0]);
  assert.deepEqual(out.summary.customerAnswerAccuracy, { total: 0, passed: 0, failed: 0, status: 'no_evidence', basis: 'answer scenarios over actual approved knowledge only' });
  assert.deepEqual(Object.values(out.summary.independent).map(l => [l.total, l.status]), [[0, 'incomplete'], [0, 'incomplete'], [0, 'incomplete']]);
  assert.deepEqual(SAVED.future300.held, { en: 0, sw: 0, mixed: 0 }, 'draft isolation scenarios are not counted towards the 300');
});

test('evaluation rules: a draft can never pass a test that needs publication, and a wrong expectation fails with its reason', async () => {
  const a = DRAFTS[3];
  const wantsAnswer = { id: 'neg.answer-from-draft', set: 'published', language: 'en', query: a.en.question, as: 'guest', expect: { kind: 'answer', articleKey: a.articleKey } };
  const sim = okay(await simulate({ query: a.en.question }));
  const r = evaluateScenario(wantsAnswer, sim);
  assert.equal(r.pass, false);
  assert.ok(r.failures.includes('answer_is_not_customer_eligible') && r.failures.some(f => f.startsWith('kind: expected answer')), JSON.stringify(r.failures));
  // Even a result doctored to look like an answer fails without customer eligibility.
  const doctored = { ...sim, proposedCustomerResponse: { kind: 'answer', article: { articleKey: a.articleKey, locale: 'en' }, options: [] } };
  assert.deepEqual(evaluateScenario(wantsAnswer, doctored).failures, ['answer_is_not_customer_eligible']);
  // A draft-preview scenario cannot be written to claim a customer outcome.
  assert.deepEqual(validateScenario({ id: 'neg.p1', set: 'draft_preview', language: 'en', articleKey: a.articleKey, expect: { customerEligible: true } }), ['expect.customerEligible_true_is_not_a_draft_preview']);
  assert.deepEqual(validateScenario({ id: 'neg.p2', set: 'draft_preview', language: 'en', articleKey: a.articleKey, expect: { kind: 'answer' } }), ['expect.kind_is_for_published']);
  assert.deepEqual(validateScenario({ id: 'neg.p3', set: 'published', language: 'sw', query: 'x', key: 'y', expect: { kind: 'maybe' } }), ['query_or_key', 'expect.kind']);
  // Failing scenarios are counted as failing, with the explanation kept; a full but failing set is "failing".
  const out = await runEvaluation({ scenarios: [wantsAnswer, { id: 'neg.ok', set: 'published', language: 'en', query: a.en.question, expect: { kind: 'no_answer', notArticleKey: a.articleKey } }], simulate: async b => okay(await simulate(b)), preview: async () => null, targets: { en: 2, sw: 0, mixed: 0 } });
  assert.deepEqual(out.summary.published, { total: 2, passed: 1, failed: 1 });
  assert.deepEqual([out.summary.languages.en.status, out.summary.overall], ['failing', 'failing']);
  await assert.rejects(runEvaluation({ scenarios: [wantsAnswer, wantsAnswer], simulate: async () => sim, preview: async () => null }), /share an id/);
});

test('the original 120-question benchmark is still there, unchanged in size', () => {
  assert.equal(BENCHMARK_QUESTIONS.length, 120);
});

// ── AI-2D3 §8: the proposed educational pilot is a set of conditions a simulation may assume, and nothing more ──
test('the proposed educational pilot: offered to the Playground, assumed for one request, and it confirms nothing', async () => {
  const before = JSON.stringify(PRODUCT_REGISTER);
  const options = okay(await get('/categories', 'viewer'));
  const p = options.pilotProposal;
  assert.deepEqual([p.status, p.level, p.simulationOnly, p.areas.length], ['proposed', 'educational', true, 13]);
  assert.deepEqual(p.areas.map(a => a.area), ['Company information', 'Customer support', 'Registration', 'Membership education', 'Gym discovery education', 'Gym eligibility education', 'Check-in guidance',
    'Trainer discovery education', 'Trainer onboarding', 'Gym owner onboarding', 'Vendor onboarding', 'Activity education', 'Corporate wellness enquiries']);
  const assumed = Object.keys(p.assume.products);
  assert.deepEqual(assumed.sort(), ['activities', 'check_in', 'company_info', 'corporate_wellness', 'gym_access', 'gym_discovery', 'gym_owner_tools', 'platform_pass', 'registration', 'trainers', 'vendor_tools']);
  assert.ok(Object.values(p.assume.products).every(c => c.confirmationLevel === 'educational' && Object.keys(c).length === 1), 'education only: nothing personalised or transactional');
  // Every product is either in the pilot (or already confirmed) or named as kept restricted, once.
  const kept = p.keptRestricted.map(r => r.productKey);
  assert.deepEqual([...assumed, 'support', ...kept].sort(), Object.keys(PRODUCT_REGISTER).sort());
  for (const key of ['payments', 'refunds', 'rewards', 'gym_custom_passes', 'partner_plans', 'marketplace', 'events']) assert.ok(kept.includes(key), `${key} stays restricted`);

  // Synthetic approved articles. A general explanation of a live product needs no confirmation under the existing
  // model; a COMMERCIALLY SENSITIVE one does. So the pilot is shown on commercially sensitive articles: one in a pilot
  // area (the pass), one in an area kept restricted (events), beside a plain public one (registration).
  const publish = async (suffix, categoryKey, productKey, word, sensitivity = 'public') => {
    const body = { articleKey: `${run}-${suffix}`, categoryKey, audience: 'public', productKey, sensitivity, sourceRef: 'synthetic AI-2D3 pilot spec source', sourceVerifiedAt: '2026-12-20T00:00:00Z',
      translations: [{ locale: 'en', title: `Synthetic ${word}`, question: `What is ${word}?`, answer: `Synthetic approved answer about ${word}.`, alternativeQuestions: [], keywords: [] }] };
    const made = okay(await post('/articles', 'author', body), 'create');
    okay(await post(`/versions/${made.versionId}/translations/en/approve`, 'reviewer'));
    okay(await post(`/versions/${made.versionId}/submit`, 'author'));
    okay(await post(`/versions/${made.versionId}/approve`, 'reviewer'));
    okay(await post(`/versions/${made.versionId}/publish`, 'publisher'));
    return body.articleKey;
  };
  const inPilot = `qzk${run}pas`; const outside = `qzk${run}evt`; const plain = `qzk${run}reg`;
  await publish('pilot-in', 'KB-03', 'platform_pass', inPilot, 'commercial');
  await publish('pilot-out', 'KB-13', 'events', outside, 'commercial');
  await publish('pilot-plain', 'KB-02', 'registration', plain);
  // Under production rules, as things really are: neither commercially sensitive article is answered.
  const prod = { environment: 'production' }; const pilot = { ...prod, ...p.assume };
  assert.equal(okay(await simulate({ query: `What is ${plain}?`, assume: prod })).proposedCustomerResponse.kind, 'answer', 'a public explanation of a live product is not held by the register');
  for (const word of [inPilot, outside]) assert.equal(okay(await simulate({ query: `What is ${word}?`, assume: prod })).proposedCustomerResponse.kind, 'not_available', word);
  // AI-2D4 (owner brief §7): assuming the proposal does NOT release a commercially sensitive article. A general
  // educational confirmation is not a commercial go-ahead, even for an article that is approved and published.
  const held = okay(await simulate({ query: `What is ${inPilot}?`, assume: pilot }));
  assert.deepEqual([held.proposedCustomerResponse.kind, held.customerDisplay.actualCustomerEligible], ['not_available', false]);
  assert.ok(held.restrictions.some(r => r.reasons.includes('business_unconfirmed')), 'the reason is the missing commercial confirmation');
  assert.deepEqual(held.assumptions.productsAssumed.sort(), assumed.sort());
  // It takes the separate commercial confirmation as well (assumed here, for one request) before it is answered.
  const commercial = { ...pilot, products: { ...pilot.products, platform_pass: { confirmationLevel: 'educational', commercialContent: true } } };
  const yes = okay(await simulate({ query: `What is ${inPilot}?`, assume: commercial }));
  assert.deepEqual([yes.proposedCustomerResponse.kind, yes.customerDisplay.actualCustomerEligible, yes.customerDisplay.classification], ['answer', false, 'simulation_only']);
  // The commercial confirmation cannot be assumed alone, and never for an area the proposal keeps restricted.
  assert.equal((await simulate({ query: 'x y z', assume: { ...prod, products: { platform_pass: { commercialContent: true } } } })).status, 400);
  // A public explanation in a pilot area is unaffected by all of this.
  assert.equal(okay(await simulate({ query: `What is ${plain}?`, assume: pilot })).proposedCustomerResponse.kind, 'answer');
  const no = okay(await simulate({ query: `What is ${outside}?`, assume: pilot }));
  assert.deepEqual([no.proposedCustomerResponse.kind, no.customerDisplay.actualCustomerEligible], ['not_available', false]);
  // A payment concern keeps its conservative wording inside the pilot.
  const pay = okay(await simulate({ query: 'I paid twice, where is my refund?', assume: pilot }));
  assert.notEqual(pay.proposedCustomerResponse.kind, 'answer');
  assert.match(pay.proposedCustomerResponse.text, /do not pay again|don't pay again/i);
  // Reversible and isolated: the next request is as before, and the register never changed.
  assert.equal(okay(await simulate({ query: `What is ${inPilot}?`, assume: prod })).proposedCustomerResponse.kind, 'not_available');
  assert.equal(JSON.stringify(PRODUCT_REGISTER), before);
  assert.equal(Object.values(PRODUCT_REGISTER).filter(x => x.confirmation?.status === 'confirmed').length, 1, 'support is still the only confirmed product');
});
