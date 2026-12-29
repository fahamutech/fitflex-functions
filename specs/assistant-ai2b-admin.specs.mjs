// Flexi AI-2B · the staff knowledge API: the default-off switch, the six permissions (granted to nobody by default),
// the lifecycle through the service, maker-checker and sensitive approval, concurrent publication, and the retrieval
// simulator's isolation. Synthetic rows only, on the isolated CI database, removed afterwards.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/infra/knex-store.mjs';
import { createKnowledgeStore } from '../src/assistant/knowledge/knowledge-store.mjs';
import { createKnowledgeRetrieval } from '../src/assistant/knowledge/knowledge-retrieval.mjs';
import { createKnowledgeAdminService, KNOWLEDGE_SCOPES, SIMULATED_CALLERS, STAFF_ACTIONS } from '../src/assistant/knowledge/knowledge-admin-service.mjs';
import { KB_PERMISSIONS as P } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { PRODUCT_REGISTER } from '../src/assistant/product-availability.mjs';
import { RUNTIME_CONTROL_NAMES, readRuntimeControls } from '../src/assistant/runtime-controls.mjs';
import { PORTAL_ACL_SCOPES, SUPER_ADMIN_GRANT_ONLY_SCOPES } from '../src/services/portal-user-service.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { aiAssistantFlags } from '../src/shared/feature-flags.mjs';
import { SW_PLACEHOLDER } from './support/assistant-ai2b-benchmark.mjs';
import { assertIsolatedDatabase, wipe, seedArticle, STAFF } from './support/assistant-ai2b-kb.mjs';

const run = `a${Date.now().toString(36)}`;
let clock = new Date('2027-01-10T09:00:00Z');
const store = createKnowledgeStore({ db, now: () => clock, knownProducts: Object.keys(PRODUCT_REGISTER), knownControls: RUNTIME_CONTROL_NAMES });
const mine = row => row.articleKey.startsWith(`${run}-`);
const retrieval = createKnowledgeRetrieval({ db, now: () => clock, only: mine });
// What each synthetic staff account has been GRANTED. Nobody is here by default.
const grants = new Map([
  ['syn_viewer', [P.VIEW]], ['syn_author', [P.AUTHOR]], ['syn_author_2', [P.AUTHOR]], ['syn_reviewer', [P.REVIEW, P.TRANSLATION_REVIEW]],
  ['syn_publisher', [P.PUBLISH]], ['syn_publisher_2', [P.PUBLISH]], ['syn_translator', [P.TRANSLATE]],
  ['syn_all_but_knowledge', ['gyms', 'payments', 'users', 'settings', 'approvals']],
  ['syn_both', [P.REVIEW, P.TRANSLATION_REVIEW, P.PUBLISH]], ['syn_everything', [...Object.values(P)]],
]);
let permissionReads = 0;
const svc = createKnowledgeAdminService({ store, retrieval, db, now: () => clock, readPermissions: async id => { permissionReads += 1; return grants.get(id) ?? []; } });
const u = sub => ({ sub, userType: 'admin' });
const viewer = u('syn_viewer'); const author = u('syn_author'); const author2 = u('syn_author_2'); const reviewer = u('syn_reviewer');
const publisher = u('syn_publisher'); const publisher2 = u('syn_publisher_2'); const translator = u('syn_translator');
let seq = 0;
const body = (over = {}) => ({
  articleKey: `${run}-article-${++seq}`, categoryKey: 'KB-01', audience: 'public', productKey: 'company_info', sourceRef: 'synthetic admin spec source',
  sourceVerifiedAt: '2027-01-05T00:00:00Z',
  translations: [{ locale: 'en', title: `Synthetic title ${seq}`, question: `What is synthetic admin article ${seq}?`, answer: `Synthetic answer ${seq}.`, alternativeQuestions: [], keywords: ['synthetic'] }], ...over,
});
const ok = (out, what = '') => { assert.equal(out.error, undefined, `${what} ${JSON.stringify(out)}`); return out; };
after(() => wipe(db, run));
before(() => assertIsolatedDatabase(db));

/** create → approve English → submit → approve → publish, each step by the account allowed to do it. */
async function published(over = {}) {
  const made = ok(await svc.create(author, body(over)), 'create');
  ok(await svc.approveWords(reviewer, made.versionId, 'en'), 'approve en');
  ok(await svc.act(author, made.versionId, 'submit'), 'submit');
  ok(await svc.act(reviewer, made.versionId, 'approve'), 'approve');
  ok(await svc.act(publisher, made.versionId, 'publish'), 'publish');
  return made;
}

// ── the switch and the route guards ──────────────────────────────────────────

test('the routes: all under /admin/assistant/knowledge, off by default, behind the admin sign-in when on, and separate from the customer assistant', async () => {
  const saved = { ...process.env };
  const routes = Object.entries(await import('../functions/assistant-knowledge-admin.mjs'));
  assert.equal(routes.length, 64);   // 23 from AI-2B + overview, readiness, me, activity (AI-2C) + draft preview (AI-2D1) + 11 review-workspace routes (AI-2E) + 13 (AI-3A) + 6 (AI-3B.1) + 6 (AI-3B.2)
  const runGuards = async (ep) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    const req = { method: String(ep.method).toUpperCase(), headers: {}, params: {}, query: {}, body: {} };
    for (const guard of guardList(ep.onGuard)) {
      let advanced = false;
      await guard(req, res, () => { advanced = true; });
      if (!advanced) return { status: res.statusCode, body: res.body };
    }
    return { status: 200, reached: true };
  };
  try {
    for (const value of [undefined, '', '0', 'false', 'off', 'enabled', 'maybe']) {
      if (value === undefined) delete process.env.AI_KNOWLEDGE_ADMIN; else process.env.AI_KNOWLEDGE_ADMIN = value;
      for (const [name, ep] of routes) {
        assert.ok(ep.path.startsWith('/admin/assistant/knowledge/'), name);
        assert.deepEqual(await runGuards(ep), { status: 404, body: { error: 'feature_disabled' } }, `${name} with AI_KNOWLEDGE_ADMIN=${value}`);
      }
    }
    // Every customer-assistant switch on, this one off: still nothing.
    Object.assign(process.env, { AI_ASSISTANT: 'true', AI_PUBLIC_ASSISTANT: 'true', AI_MEMBER_ASSISTANT: 'true', AI_LIVE_INFERENCE: 'true', AI_ACTIONS: 'true' });
    delete process.env.AI_KNOWLEDGE_ADMIN;
    for (const [name, ep] of routes) assert.equal((await runGuards(ep)).status, 404, name);
    // On, with every customer-assistant switch off: the route exists for staff, and a caller with no sign-in is refused.
    for (const name of ['AI_ASSISTANT', 'AI_PUBLIC_ASSISTANT', 'AI_MEMBER_ASSISTANT', 'AI_LIVE_INFERENCE', 'AI_ACTIONS']) delete process.env[name];
    process.env.AI_KNOWLEDGE_ADMIN = 'true';
    for (const [name, ep] of routes) {
      const out = await runGuards(ep);
      assert.equal(out.status, 401, `${name}: ${JSON.stringify(out)}`);
    }
    // Turning the staff API on turns no customer-facing switch on.
    assert.ok(Object.values(aiAssistantFlags()).every(v => v === false));
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
  // Methods and paths are what the report lists; none is a customer path.
  const listed = routes.map(([, ep]) => `${ep.method.toUpperCase()} ${ep.path.replace('/admin/assistant/knowledge', '')}`).sort();
  assert.deepEqual(listed, [
    'GET /activity', 'GET /articles', 'GET /articles/:articleId', 'GET /articles/:articleId/history', 'GET /categories', 'GET /me', 'GET /overview', 'GET /products', 'GET /readiness',
    'POST /articles', 'POST /articles/:articleId/versions', 'POST /simulate',
    'POST /versions/:versionId/approve', 'POST /versions/:versionId/archive', 'POST /versions/:versionId/discard', 'POST /versions/:versionId/preview', 'POST /versions/:versionId/publish',
    'POST /versions/:versionId/reopen', 'POST /versions/:versionId/request-changes', 'POST /versions/:versionId/resume', 'POST /versions/:versionId/schedule',
    'POST /versions/:versionId/submit', 'POST /versions/:versionId/suspend', 'POST /versions/:versionId/translations/:locale/approve',
    'POST /versions/:versionId/unschedule', 'POST /versions/:versionId/withdraw',
    'PUT /versions/:versionId', 'PUT /versions/:versionId/translations/:locale',
    // AI-2E: the review workspace (decisions, language resource, Playground). All staff-only, same switch and guard.
    'GET /review/items', 'GET /review/items/:itemId', 'POST /review/items/:itemId/decisions', 'GET /review/translation-status', 'GET /review/language', 'POST /review/language',
    'POST /review/language/:entryId/review', 'GET /playground/options', 'POST /playground', 'POST /playground/feedback', 'GET /playground/feedback',
    // AI-3B.1: customer-facing preview copy, translation dashboard, Kiswahili engineering review, model connector status and lab. Staff-only, same switch and guard.
    'GET /preview/customer', 'GET /review/translation-dashboard', 'GET /review/kiswahili-engineering-review', 'GET /model/status', 'GET /model/questions', 'POST /model/compare',
    // AI-3A: Customer Preview, comparison lab, Kiswahili draft states, assignment, comments, UAT summary. Staff-only, same switch and guard.
    'GET /preview/options', 'POST /preview/messages', 'POST /preview/compare', 'GET /review/translations', 'GET /review/translations/:key/history', 'PUT /review/translations/:key',
    'POST /review/translations/:key/submit', 'POST /review/translations/:key/review', 'GET /review/queue', 'POST /review/items/:itemId/assignment', 'POST /review/items/:itemId/comments',
    'GET /review/items/:itemId/notes', 'GET /review/uat-summary',
    // AI-3B.2: usage and cost, UAT defects, the emergency stop. Staff-only, same switch and guard.
    'POST /usage/events', 'GET /usage/report', 'GET /usage/rates', 'POST /usage/rates', 'GET /review/uat-defects', 'POST /model/emergency-stop',
  ].sort());
});

test('the six permissions exist in the portal catalogue, and the three that approve or publish can only be given by a super-admin', () => {
  assert.deepEqual([...KNOWLEDGE_SCOPES].sort(), ['knowledge_author', 'knowledge_publish', 'knowledge_review', 'knowledge_translate', 'knowledge_translation_review', 'knowledge_view']);
  for (const scope of KNOWLEDGE_SCOPES) assert.ok(PORTAL_ACL_SCOPES.includes(scope), scope);
  for (const scope of ['knowledge_review', 'knowledge_translation_review', 'knowledge_publish']) assert.ok(SUPER_ADMIN_GRANT_ONLY_SCOPES.includes(scope), scope);
  assert.ok(!STAFF_ACTIONS.includes('activate') && !STAFF_ACTIONS.includes('supersede'), 'the system\'s own steps cannot be asked for');
});

// ── who may do what ──────────────────────────────────────────────────────────

test('nobody has a knowledge permission until it is granted: not existing administrators, not super-admins, not an unknown account', async () => {
  const everyCall = user => [
    svc.categories(user), svc.list(user), svc.get(user, 'x'), svc.history(user, 'x'), svc.create(user, body()), svc.newVersion(user, 'x', {}),
    svc.editControls(user, 'x', {}), svc.saveWords(user, 'x', 'en', {}), svc.approveWords(user, 'x', 'en', {}), svc.schedule(user, 'x', {}),
    svc.products(user), svc.simulate(user, { query: 'What is FitFlex?' }), ...STAFF_ACTIONS.map(a => svc.act(user, 'x', a, { reason: 'Synthetic' })),
  ];
  const before = await db('AssistantArticle').count({ c: '*' }).first();
  // An administrator holding every other kind of permission; a super-admin (no portal-user restriction at all, so the
  // route's ACL guard lets them through); an account nobody has heard of.
  for (const user of [u('syn_all_but_knowledge'), { sub: 'syn_super_admin', userType: 'admin', portalUser: false }, u('syn_unknown')]) {
    for (const out of await Promise.all(everyCall(user))) {
      assert.deepEqual([out.error, out.status], ['knowledge_permission_required', 403], `${user.sub}: ${JSON.stringify(out)}`);
      assert.ok(Array.isArray(out.required) && out.required.length > 0);
    }
  }
  for (const out of await Promise.all(everyCall({}))) assert.deepEqual([out.error, out.status], ['not_signed_in', 401]);
  for (const out of await Promise.all(everyCall(null))) assert.equal(out.status, 401);
  assert.deepEqual(await db('AssistantArticle').count({ c: '*' }).first(), before, 'nothing was written');
  // What the token CLAIMS is not what is used: the stored grant is.
  const claims = { sub: 'syn_all_but_knowledge', userType: 'admin', aclPermissions: [...KNOWLEDGE_SCOPES], permissions: [...KNOWLEDGE_SCOPES] };
  assert.equal((await svc.create(claims, body())).error, 'knowledge_permission_required');
  assert.deepEqual(await svc.actorOf(claims), { id: 'syn_all_but_knowledge', permissions: [] });
  // Read fresh on every request, so removing a grant takes effect on the next call.
  grants.set('syn_temp', [P.VIEW]);
  assert.equal((await svc.categories(u('syn_temp'))).error, undefined);
  grants.set('syn_temp', []);
  assert.equal((await svc.categories(u('syn_temp'))).error, 'knowledge_permission_required');
  const reads = permissionReads;
  await svc.categories(viewer); await svc.categories(viewer);
  assert.equal(permissionReads, reads + 2, 'no permission is cached');
  // A fault reading the account is "no permission", never "all permissions".
  const broken = createKnowledgeAdminService({ store, retrieval, db, readPermissions: async () => { throw new Error('synthetic'); } });
  assert.equal((await broken.categories(viewer)).error, 'knowledge_permission_required');
});

test('each permission opens only its own steps', async () => {
  const made = ok(await svc.create(author, body()));
  const cannot = async (user, call, required) => { const out = await call(user); assert.deepEqual([out.error, out.required], ['knowledge_permission_required', required], `${user.sub}`); };
  // Seeing is not writing.
  ok(await svc.categories(viewer)); ok(await svc.list(viewer)); ok(await svc.get(viewer, made.articleId)); ok(await svc.history(viewer, made.articleId)); ok(await svc.products(viewer));
  for (const user of [viewer, reviewer, publisher, translator]) await cannot(user, x => svc.create(x, body()), [P.AUTHOR]);
  for (const user of [viewer, reviewer, publisher, translator]) await cannot(user, x => svc.editControls(x, made.versionId, { sourceRef: 'changed' }), [P.AUTHOR]);
  for (const user of [viewer, publisher, translator, author]) await cannot(user, x => svc.act(x, made.versionId, 'approve'), [P.REVIEW]);
  for (const user of [viewer, reviewer, translator, author]) await cannot(user, x => svc.act(x, made.versionId, 'publish'), [P.PUBLISH]);
  for (const user of [viewer, reviewer, translator, author]) await cannot(user, x => svc.schedule(x, made.versionId, { effectiveAt: '2027-06-01T00:00:00Z' }), [P.PUBLISH]);
  for (const user of [viewer, reviewer, publisher, author]) await cannot(user, x => svc.saveWords(x, made.versionId, 'sw', {}), [P.TRANSLATE]);
  for (const user of [viewer, reviewer, publisher, translator]) await cannot(user, x => svc.saveWords(x, made.versionId, 'en', {}), [P.AUTHOR]);
  for (const user of [viewer, author, publisher, translator]) await cannot(user, x => svc.approveWords(x, made.versionId, 'en'), [P.TRANSLATION_REVIEW]);
  // The author writes English; a translator writes Kiswahili and may not touch the English.
  const swWords = { title: `${SW_PLACEHOLDER} title`, question: `${SW_PLACEHOLDER} question?`, answer: `${SW_PLACEHOLDER} answer.` };
  ok(await svc.saveWords(translator, made.versionId, 'sw', { ...swWords, forNativeReview: true }));
  // Every step is refused by name when it is not a step.
  assert.deepEqual((await svc.act(publisher, made.versionId, 'activate')).error, 'unknown_action');
  assert.deepEqual((await svc.act(publisher, made.versionId, 'supersede')).error, 'unknown_action');
  assert.deepEqual((await svc.act(publisher, made.versionId, 'delete_everything')).error, 'unknown_action');
  // Any knowledge permission lets its holder see; none lets a holder see more than the knowledge base.
  for (const user of [author, reviewer, publisher, translator]) ok(await svc.get(user, made.articleId));
});

test('maker-checker through the API: nobody approves their own article or their own translation; sensitive content needs a third person', async () => {
  const everything = u('syn_everything');
  // Holding every permission does not let one person do it all.
  const own = ok(await svc.create(everything, body()));
  assert.equal((await svc.approveWords(everything, own.versionId, 'en')).error, 'translator_cannot_approve_own_text');
  ok(await svc.approveWords(reviewer, own.versionId, 'en'));
  ok(await svc.act(everything, own.versionId, 'submit'));
  assert.equal((await svc.act(everything, own.versionId, 'approve')).error, 'author_cannot_review_own_article');
  assert.equal((await svc.act(everything, own.versionId, 'request_changes', { reason: 'Synthetic' })).error, 'author_cannot_review_own_article');
  // A translator does not approve their own translation, whatever else they hold.
  grants.set('syn_translator_reviewer', [P.TRANSLATE, P.TRANSLATION_REVIEW]);
  const both = u('syn_translator_reviewer');
  const made = ok(await svc.create(author, body()));
  ok(await svc.saveWords(both, made.versionId, 'sw', { title: `${SW_PLACEHOLDER} title`, question: `${SW_PLACEHOLDER} question?`, answer: `${SW_PLACEHOLDER} answer.`, forNativeReview: true }));
  ok(await svc.approveWords(reviewer, made.versionId, 'en'));
  assert.equal((await svc.approveWords(both, made.versionId, 'sw')).error, 'translator_cannot_approve_own_text');
  ok(await svc.approveWords(reviewer, made.versionId, 'sw'));
  // Standard content: a reviewer explicitly given publish as well may publish what they reviewed.
  const std = ok(await svc.create(author, body()));
  ok(await svc.approveWords(u('syn_both'), std.versionId, 'en'));
  ok(await svc.act(author, std.versionId, 'submit'));
  ok(await svc.act(u('syn_both'), std.versionId, 'approve'));
  assert.equal(ok(await svc.act(u('syn_both'), std.versionId, 'publish')).status, 'published');
  // Payments (KB-06): a verified source, and a publisher who neither wrote nor reviewed it.
  const pay = ok(await svc.create(author, body({ categoryKey: 'KB-06', productKey: 'payments', sensitivity: 'commercial', sourceVerifiedAt: null })));
  ok(await svc.approveWords(u('syn_both'), pay.versionId, 'en'));
  ok(await svc.act(author, pay.versionId, 'submit'));
  assert.equal((await svc.act(u('syn_both'), pay.versionId, 'approve')).error, 'source_verification_required');
  ok(await svc.act(u('syn_both'), pay.versionId, 'request_changes', { reason: 'Synthetic: verify the source' }));
  ok(await svc.editControls(author, pay.versionId, { sourceVerifiedAt: '2027-01-08T00:00:00Z' }));
  ok(await svc.act(author, pay.versionId, 'submit'));
  ok(await svc.act(u('syn_both'), pay.versionId, 'approve'));
  assert.equal((await svc.act(u('syn_both'), pay.versionId, 'publish')).error, 'independent_publisher_required');
  assert.equal((await svc.act(everything, pay.versionId, 'publish')).status, 'published', 'a third person');
  const seen = ok(await svc.get(viewer, pay.articleId)).versions[0];
  assert.equal(new Set([seen.authorId, seen.reviewerId, seen.publishedBy]).size, 3);
  assert.equal(seen.approvalPolicy, 'enhanced');
});

// ── the lifecycle through the API ────────────────────────────────────────────

test('lifecycle: draft, edit, review, changes, approve, publish, suspend, resume, withdraw, archive, restore; all in the history', async () => {
  const made = ok(await svc.create(author, body({ articleKey: `${run}-lifecycle` })));
  assert.deepEqual([made.version, made.revision], [1, 1]);
  // Editing a draft, with the revision it was read at.
  const edited = ok(await svc.editControls(author, made.versionId, { sourceRef: 'synthetic source, second edition', expectedRevision: 1 }));
  assert.equal(edited.revision, 2);
  assert.deepEqual([(await svc.editControls(author2, made.versionId, { sourceRef: 'a late edit', expectedRevision: 1 })).error], ['stale_revision']);
  ok(await svc.saveWords(author, made.versionId, 'en', { title: 'Synthetic lifecycle', question: 'How does the synthetic lifecycle work?', answer: 'Synthetic: like this.', alternativeQuestions: ['Explain the synthetic lifecycle'], keywords: ['lifecycle'] }));
  assert.equal((await svc.saveWords(author, made.versionId, 'en', { title: 'x' })).status, 400, 'invalid words are refused');
  assert.equal((await svc.saveWords(translator, made.versionId, 'fr', { title: 'Synthetique', question: 'Synthetique?', answer: 'Synthetique.' })).status, 400, 'only the supported languages');
  ok(await svc.act(author, made.versionId, 'submit'));
  assert.deepEqual((({ error, status, versionStatus }) => [error, status, versionStatus])(await svc.editControls(author, made.versionId, { sourceRef: 'edit while in review' })), ['not_editable', 409, 'pending_review'], 'a version in review is not edited');
  assert.equal((await svc.act(reviewer, made.versionId, 'request_changes')).error, 'reason_required');
  ok(await svc.act(reviewer, made.versionId, 'request_changes', { reason: 'Synthetic: say more' }));
  ok(await svc.act(author, made.versionId, 'submit'));
  ok(await svc.act(reviewer, made.versionId, 'approve'));
  assert.equal((await svc.act(publisher, made.versionId, 'publish')).error, 'no_approved_language', 'nothing is published until a language\'s words are approved');
  ok(await svc.approveWords(reviewer, made.versionId, 'en'));
  assert.equal((await svc.act(publisher, made.versionId, 'suspend', { reason: 'Synthetic' })).error, 'invalid_transition');
  const sim = async () => (await svc.simulate(viewer, { query: 'How does the synthetic lifecycle work?', assume: { environment: 'test' } })).proposedCustomerResponse.kind;
  assert.equal(await sim(), 'no_answer', 'approved is not published');
  assert.equal(ok(await svc.act(publisher, made.versionId, 'publish')).status, 'published');
  assert.equal(await sim(), 'answer');
  ok(await svc.act(publisher, made.versionId, 'suspend', { reason: 'Synthetic: checking a fact' }));
  assert.equal(await sim(), 'unavailable_now');
  ok(await svc.act(publisher, made.versionId, 'resume'));
  assert.equal(await sim(), 'answer');
  assert.equal((await svc.act(publisher, made.versionId, 'withdraw')).error, 'reason_required');
  ok(await svc.act(publisher, made.versionId, 'withdraw', { reason: 'Synthetic: no longer true' }));
  assert.equal(await sim(), 'no_answer');
  ok(await svc.act(publisher, made.versionId, 'archive'));
  // Restoring archived content makes a NEW draft that goes through review again; it does not bring the old one back to life.
  const restored = ok(await svc.newVersion(author2, made.articleId, { fromVersionId: made.versionId }));
  assert.equal(restored.version, 2);
  assert.equal(await sim(), 'no_answer');
  assert.equal((await svc.newVersion(author, made.articleId, {})).error, 'open_version_exists');
  ok(await svc.act(author2, restored.versionId, 'discard', { reason: 'Synthetic: not needed after all' }));
  // History: who, what, in order.
  const history = ok(await svc.history(viewer, made.articleId)).events;
  assert.deepEqual(history.filter(e => e.toStatus).map(e => e.action), ['created', 'submit', 'request_changes', 'submit', 'approve', 'publish', 'suspend', 'resume', 'withdraw', 'archive', history.filter(e => e.toStatus).at(-2).action, 'discard']);
  assert.ok(history.every(e => e.actorId && e.at));
  assert.deepEqual(history.filter(e => ['withdraw', 'suspend', 'request_changes', 'discard'].includes(e.action)).map(e => e.reason), ['Synthetic: say more', 'Synthetic: checking a fact', 'Synthetic: no longer true', 'Synthetic: not needed after all']);
  // Not found is 404, not a crash.
  assert.equal((await svc.get(viewer, 'no-such-article')).status, 404);
  assert.equal((await svc.history(viewer, 'no-such-article')).status, 404);
  assert.equal((await svc.act(publisher, 'no-such-version', 'publish')).status, 404);
});

test('scheduling through the API: the reviewed date is published as it stands; the version in force keeps answering until then', async () => {
  const made = await published({ articleKey: `${run}-scheduled` });
  const q = 'What is synthetic admin article';
  const v2 = ok(await svc.newVersion(author2, made.articleId, {}));
  ok(await svc.editControls(author2, v2.versionId, { effectiveAt: '2027-02-01T00:00:00Z' }));
  ok(await svc.act(author2, v2.versionId, 'submit'));
  ok(await svc.act(reviewer, v2.versionId, 'approve'));
  assert.equal((await svc.schedule(publisher, v2.versionId, {})).error, 'effectiveAt_must_be_in_the_future');
  assert.equal((await svc.schedule(publisher, v2.versionId, { effectiveAt: '2026-01-01T00:00:00Z' })).error, 'effectiveAt_must_be_in_the_future');
  assert.equal((await svc.schedule(publisher, v2.versionId, { effectiveAt: '2027-03-01T00:00:00Z' })).error, 'effectiveAt_differs_from_reviewed_version', 'a publisher cannot move a reviewed date');
  assert.equal(ok(await svc.schedule(publisher, v2.versionId, { effectiveAt: '2027-02-01T00:00:00Z' })).status, 'scheduled');
  const seen = ok(await svc.get(viewer, made.articleId));
  assert.deepEqual([seen.inForceVersionId, seen.versions.map(v => v.displayState)], [made.versionId, ['scheduled', 'published']]);
  ok(await svc.act(publisher, v2.versionId, 'unschedule', { reason: 'Synthetic: date under discussion' }));
  assert.equal(ok(await svc.act(publisher, v2.versionId, 'publish')).status, 'scheduled', 'plain publish schedules too when the start is in the future');
  assert.ok(q);
});

test('concurrent publication through the API: two publishers at once, one publication; the second is told', async () => {
  for (let i = 0; i < 4; i += 1) {
    const made = ok(await svc.create(author, body()));
    ok(await svc.approveWords(reviewer, made.versionId, 'en'));
    ok(await svc.act(author, made.versionId, 'submit'));
    ok(await svc.act(reviewer, made.versionId, 'approve'));
    const results = await Promise.all([svc.act(publisher, made.versionId, 'publish'), svc.act(publisher2, made.versionId, 'publish')]);
    assert.deepEqual(results.map(r => r.error ?? 'ok').sort(), ['invalid_transition', 'ok'], `run ${i}`);
    const seen = ok(await svc.get(viewer, made.articleId));
    assert.equal(seen.versions[0].publishedBy, results[0].error ? 'syn_publisher_2' : 'syn_publisher');
    assert.equal(seen.events.filter(e => e.action === 'publish').length, 1);
  }
});

test('listing and searching: by key, title or question, category, status and product; paged; every version and language summarised', async () => {
  const a = await published({ articleKey: `${run}-list-zebra`, categoryKey: 'KB-05', productKey: 'check_in', translations: [{ locale: 'en', title: 'Zebra crossing rules', question: 'Where do synthetic zebras cross?', answer: 'Synthetic: at the crossing.' }] });
  ok(await svc.create(author, body({ articleKey: `${run}-list-draft`, categoryKey: 'KB-05', productKey: 'check_in' })));
  const find = async query => ok(await svc.list(viewer, query)).articles.filter(x => x.articleKey.startsWith(run)).map(x => x.articleKey.slice(run.length + 1));
  assert.deepEqual(await find({ q: 'zebra' }), ['list-zebra']);
  assert.deepEqual(await find({ q: 'ZEBRAS CROSS' }), ['list-zebra'], 'the question is searched, whatever the case');
  assert.deepEqual(await find({ q: `${run}-list-` , status: 'draft' }), ['list-draft']);
  assert.deepEqual((await find({ q: `${run}-list-`, categoryKey: 'KB-05', productKey: 'check_in' })).sort(), ['list-draft', 'list-zebra']);
  assert.deepEqual(await find({ q: `${run}-list-`, status: 'published' }), ['list-zebra']);
  assert.deepEqual(await find({ q: '100%_\\' }), [], 'search characters are taken literally');
  assert.equal((await svc.list(viewer, { categoryKey: 'KB-99' })).status, 400);
  assert.equal((await svc.list(viewer, { status: 'live' })).status, 400);
  const page = ok(await svc.list(viewer, { q: `${run}-`, limit: 2, offset: 1 }));
  assert.deepEqual([page.limit, page.offset, page.articles.length], [2, 1, 2]);
  assert.ok(page.total >= 3);
  assert.equal(ok(await svc.list(viewer, { limit: 100000 })).limit, 200);
  const row = ok(await svc.list(viewer, { q: 'zebra' })).articles[0];
  assert.deepEqual([row.id, row.versions.length, row.versions[0].status, row.versions[0].languages], [a.articleId, 1, 'published', [{ locale: 'en', title: 'Zebra crossing rules', reviewStatus: 'approved' }]]);
  const categories = ok(await svc.categories(viewer));
  assert.equal(categories.categories.length, 20);
  assert.deepEqual(categories.categories.filter(c => c.sensitive).map(c => c.key), ['KB-06', 'KB-15', 'KB-16', 'KB-19', 'KB-20']);
});

test('product availability inspection: the register as recorded, with today\'s decisions; it reads and changes nothing', async () => {
  const before = JSON.stringify(PRODUCT_REGISTER);
  const out = ok(await svc.products(viewer));
  assert.equal(out.products.length, Object.keys(PRODUCT_REGISTER).length);
  assert.deepEqual(Object.keys(out.runtimeControls).sort(), [...RUNTIME_CONTROL_NAMES].sort());
  const by = Object.fromEntries(out.products.map(p => [p.productKey, p]));
  assert.deepEqual([by.support.confirmation, by.payments.confirmation, by.insurance.classification, by.rewards.classification], ['confirmed', 'unconfirmed', 'PLANNED', 'DISABLED']);
  assert.equal(out.products.filter(p => p.confirmation === 'confirmed').length, 1, 'only the support destination is business-confirmed');
  // Unconfirmed products are never recommended, shown as offers or acted on.
  for (const p of out.products.filter(x => x.confirmation !== 'confirmed')) {
    for (const permission of ['recommend', 'show', 'initiate_action']) assert.equal(p.guestDecisions[permission].allowed, false, `${p.productKey} ${permission}`);
  }
  assert.equal(by.insurance.guestDecisions.explain.allowed, false);
  assert.equal(by.rewards.guestDecisions.explain.allowed, false, 'Rewards availability is unknown to Flexi, so it is unavailable');
  assert.equal(JSON.stringify(PRODUCT_REGISTER), before);
});

// ── the simulator ────────────────────────────────────────────────────────────

test('simulation: roles, languages, product availability, pilot and feature assumptions; with the match, the reasons and the proposed reply', async () => {
  await published({ articleKey: `${run}-sim-public`, translations: [{ locale: 'en', title: 'Simulated public topic', question: 'What is the simulated public topic?', answer: 'Synthetic: public.', alternativeQuestions: ['Tell me the simulated public topic'], keywords: ['simulated'] }] });
  await published({ articleKey: `${run}-sim-owner`, categoryKey: 'KB-07', productKey: 'gym_owner_tools', audience: 'roles', authorisedRoles: ['gym_operator'], translations: [{ locale: 'en', title: 'Simulated owner topic', question: 'What is the simulated owner topic?', answer: 'Synthetic: owners only.' }] });
  await published({ articleKey: `${run}-sim-events`, categoryKey: 'KB-13', productKey: 'events', translations: [{ locale: 'en', title: 'Simulated events topic', question: 'What is the simulated events topic?', answer: 'Synthetic: events.' }] });
  await published({ articleKey: `${run}-sim-gym`, categoryKey: 'KB-04', productKey: 'gym_access', translations: [{ locale: 'en', title: 'Simulated gym topic', question: 'What is the simulated gym topic?', answer: 'Synthetic: gym access.' }] });
  const sim = (b) => svc.simulate(viewer, { assume: { environment: 'test' }, ...b, ...(b.assume ? { assume: { environment: 'test', ...b.assume } } : {}) });

  const hit = ok(await sim({ query: 'What is the simulated public topic?' }));
  assert.equal(hit.simulated, true);
  assert.deepEqual([hit.outcome, hit.caller, hit.matched.articleKey, hit.matched.version, hit.matched.language, hit.matched.matchReason, hit.matched.matchPoints],
    ['high_confidence', { as: 'guest', role: null, signedIn: false, locale: 'en' }, `${run}-sim-public`, 1, 'en', 'exact_question', 96]);
  assert.deepEqual([hit.availability.allowed, hit.availability.classification, hit.availability.reasons, hit.reasonCodes, hit.restrictions], [true, 'LIVE', [], [], []]);
  assert.deepEqual([hit.proposedCustomerResponse.kind, hit.proposedCustomerResponse.text, hit.customerDisplay], ['answer', 'Synthetic: public.', {
    // AI-2D2 §4.1: the rules served it for this made-up request, and it is still NOT customer-eligible: the record is synthetic and no customer channel exists.
    eligible: true, kind: 'answer', classification: 'simulation_only', actualCustomerEligible: false,
    checks: { servedByKnowledgeRules: true, actualRecord: false, realConditions: hit.customerDisplay.checks.realConditions, customerChannel: false },
    channel: { available: false, reason: 'no_customer_channel' },
  }]);
  assert.equal(hit.matchPointsAreNotProbabilities, true);
  assert.deepEqual(Object.keys(hit.productPermissions).sort(), ['direct', 'explain', 'initiate_action', 'recommend', 'retrieve_personal', 'show']);
  // By stable key, and in Kiswahili (no Kiswahili written: English with the notice).
  assert.equal(ok(await sim({ key: `${run}-sim-public` })).matched.matchReason, 'stable_key');
  const sw = ok(await sim({ query: 'What is the simulated public topic?', locale: 'sw' }));
  assert.deepEqual([sw.matched.language, sw.reasonCodes, Boolean(sw.proposedCustomerResponse.notice)], ['en', ['translation_missing'], true]);
  // Each role.
  const owner = { guest: 'sign_in_required', member: 'not_for_role', trainer: 'not_for_role', vendor: 'not_for_role', gym_owner: 'answer' };
  for (const [as, kind] of Object.entries(owner)) {
    const out = ok(await sim({ query: 'What is the simulated owner topic?', as }));
    assert.deepEqual([out.proposedCustomerResponse.kind, out.caller.role, out.customerDisplay.eligible], [kind, SIMULATED_CALLERS[as], kind === 'answer'], as);
    if (kind !== 'answer') {
      assert.equal(out.matched, null);
      assert.deepEqual([out.restrictions[0].articleKey, out.restrictions[0].reasons], [`${run}-sim-owner`, [as === 'guest' ? 'sign_in_required' : 'role_not_allowed']], 'staff see why; the customer reply does not');
      assert.ok(!JSON.stringify(out.proposedCustomerResponse).includes('sim-owner') && !JSON.stringify(out.proposedCustomerResponse).includes('owner topic'));
    }
  }
  // A runtime switch assumed off, then on. The real switch is not touched.
  const real = readRuntimeControls().EVENTS_MODULE;
  const offEvents = ok(await sim({ query: 'What is the simulated events topic?', assume: { controls: { EVENTS_MODULE: false } } }));
  assert.deepEqual([offEvents.proposedCustomerResponse.kind, offEvents.reasonCodes, offEvents.availability.allowed, offEvents.assumptions.controlsAssumed], ['not_available', ['runtime_control_off'], false, { EVENTS_MODULE: false }]);
  assert.equal(ok(await sim({ query: 'What is the simulated events topic?', assume: { controls: { EVENTS_MODULE: true } } })).proposedCustomerResponse.kind, 'answer');
  assert.equal(readRuntimeControls().EVENTS_MODULE, real);
  assert.equal(process.env.EVENTS_MODULE, undefined);
  // Product classification and business confirmation assumed.
  const as = (products, more = {}) => sim({ query: 'What is the simulated public topic?', assume: { products, ...more } });
  assert.deepEqual([(ok(await as({ company_info: { classification: 'DISABLED' } }))).reasonCodes, ok(await as({ company_info: { classification: 'PLANNED' } })).proposedCustomerResponse.kind], [['product_not_live'], 'not_available']);
  assert.deepEqual(ok(await as({ company_info: { confirmation: 'declined' } })).reasonCodes, ['business_declined']);
  const pilot = ok(await as({ company_info: { classification: 'PILOT' } }));
  assert.deepEqual([pilot.reasonCodes, pilot.availability.classification], [['pilot_not_eligible'], 'PILOT']);
  assert.equal(ok(await as({ company_info: { classification: 'PILOT' } }, { pilotMember: true })).proposedCustomerResponse.kind, 'answer');
  assert.equal(ok(await as({ company_info: { classification: 'PILOT' } }, { pilotMember: false })).proposedCustomerResponse.kind, 'not_available');
  // A gym with no commercial agreement (directory-only), and a member who is not entitled.
  const gym = more => sim({ query: 'What is the simulated gym topic?', as: 'member', assume: more });
  assert.equal(ok(await gym({})).proposedCustomerResponse.kind, 'answer');
  assert.deepEqual(ok(await gym({ commerciallyAvailable: false })).reasonCodes, ['commercially_unavailable']);
  assert.deepEqual(ok(await gym({ commerciallyAvailable: true, eligible: false })).reasonCodes, ['eligibility_refused']);
  assert.equal(ok(await gym({ commerciallyAvailable: true, eligible: true })).proposedCustomerResponse.kind, 'answer');
  // An environment nobody can name.
  assert.equal((await svc.simulate(viewer, { query: 'x', assume: { environment: 'staging' } })).status, 400);
  // Bad input is refused, not guessed.
  for (const bad of [{ as: 'admin' }, { as: 'syn_member' }, { locale: 'fr' }, { query: 'x'.repeat(1001) }, { assume: { controls: { NOT_A_CONTROL: true } } }, { assume: { controls: { EVENTS_MODULE: 'yes' } } },
    { assume: { products: { not_a_product: {} } } }, { assume: { products: { company_info: { classification: 'SUPER_LIVE' } } } }, { assume: { products: { company_info: { confirmation: 'sure' } } } }]) {
    assert.equal((await svc.simulate(viewer, { query: 'What is the simulated public topic?', ...bad })).status, 400, JSON.stringify(bad));
  }
});

test('simulation isolation: no customer record is read, no privilege is real, and nothing outside the call changes', async () => {
  const touched = new Set();
  const spy = new Proxy(db, {
    apply(target, thisArg, args) { touched.add(String(args[0])); return Reflect.apply(target, thisArg, args); },
    get(target, prop) {
      if (prop === 'raw') return (sql, ...rest) => { for (const m of String(sql).matchAll(/(?:from|join)\s+"([A-Za-z]+)"/g)) touched.add(m[1]); return target.raw(sql, ...rest); };
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  let asked = 0;
  const isolated = createKnowledgeAdminService({
    store, retrieval: createKnowledgeRetrieval({ db: spy, now: () => clock, only: mine }), db: spy, now: () => clock,
    readPermissions: async id => { asked += 1; return grants.get(id) ?? []; },
  });
  const envBefore = JSON.stringify(process.env);
  const registerBefore = JSON.stringify(PRODUCT_REGISTER);
  const controlsBefore = JSON.stringify(readRuntimeControls());
  const counts = async () => JSON.stringify(await Promise.all(['AssistantArticle', 'AssistantArticleVersion', 'AssistantArticleTranslation', 'AssistantArticleEvent', 'User'].map(t => db(t).count({ c: '*' }).first())));
  const rowsBefore = await counts();
  for (const as of Object.keys(SIMULATED_CALLERS)) {
    const out = ok(await isolated.simulate(viewer, {
      query: 'What is the simulated owner topic?', as, locale: 'sw',
      assume: { environment: 'production', controls: Object.fromEntries(RUNTIME_CONTROL_NAMES.map(n => [n, true])), products: { rewards: { classification: 'LIVE', confirmation: 'confirmed' }, payments: { confirmation: 'confirmed' } }, pilotMember: true, eligible: true, commerciallyAvailable: true },
    }));
    assert.equal(out.simulated, true);
    // The caller is invented: never the staff member, never an account.
    assert.ok(!JSON.stringify(out).includes('syn_viewer'));
    assert.deepEqual(out.caller.signedIn, as !== 'guest');
  }
  assert.deepEqual([...touched].sort(), ['AssistantArticle', 'AssistantArticleTranslation', 'AssistantArticleVersion'], 'only the knowledge tables were read');
  assert.equal(asked, Object.keys(SIMULATED_CALLERS).length, 'the only account looked up is the staff member\'s own grant');
  assert.equal(JSON.stringify(process.env), envBefore, 'no setting changed');
  assert.equal(JSON.stringify(PRODUCT_REGISTER), registerBefore, 'the register is unchanged');
  assert.ok(Object.isFrozen(PRODUCT_REGISTER));
  assert.equal(JSON.stringify(readRuntimeControls()), controlsBefore, 'no switch changed');
  assert.equal(await counts(), rowsBefore, 'nothing was written');
  // Assuming Rewards is live in a simulation does not make it live: the next real question is still refused.
  const real = await retrieval.retrieve({ query: 'What is the simulated owner topic?', locale: 'en', session: null, assume: null });
  assert.equal(real.customer.kind, 'sign_in_required');
  // A simulated owner is not an owner: the staff member's own calls are still bound by their real grant.
  assert.equal((await isolated.create(viewer, body())).error, 'knowledge_permission_required');
  // The viewer holds no customer role, and simulating one gives no session, token or id that could be used elsewhere.
  const out = ok(await isolated.simulate(viewer, { query: 'What is the simulated owner topic?', as: 'gym_owner', assume: { environment: 'test' } }));
  assert.doesNotMatch(JSON.stringify(out), /token|jwt|bearer|"sub"/i);
});

test('the wired service (start-up code) uses the stored account: an id with no stored grant is refused', async () => {
  const { assistantKnowledgeAdminService: wired } = await import('../src/bootstrap/services.mjs');
  for (const call of [x => wired.categories(x), x => wired.list(x), x => wired.simulate(x, { query: 'What is FitFlex?' }), x => wired.create(x, body())]) {
    const out = await call({ sub: `syn_nobody_${run}`, userType: 'admin', aclPermissions: [...KNOWLEDGE_SCOPES] });
    assert.deepEqual([out.error, out.status], ['knowledge_permission_required', 403]);
  }
});
