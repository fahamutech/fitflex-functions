// Flexi AI-2B · the staff knowledge API over real HTTP. Every route file in functions/ is mounted on an Express app
// with the BFast mounting code the server itself uses, and each of the 39 knowledge routes (23 from AI-2B, 4 added in AI-2C, the draft preview in AI-2D1, 11 review-workspace routes in AI-2E) is called through a socket
// with real signed sessions and accounts stored in the isolated CI database. Synthetic rows only, removed afterwards.
// (specs/assistant-ai2b-admin.specs.mjs covers the service and the guards in process; this file is the HTTP layer.)
import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign, signSession, signPurpose, invalidateAccountStatus } from '../src/auth/jwt.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';
import { aiAssistantFlags } from '../src/shared/feature-flags.mjs';
import { PRODUCT_REGISTER } from '../src/assistant/product-availability.mjs';
import { readRuntimeControls } from '../src/assistant/runtime-controls.mjs';
import { assertIsolatedDatabase, wipe } from './support/assistant-ai2b-kb.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const BASE = '/admin/assistant/knowledge';
const run = `h${Date.now().toString(36)}`;
const SW = '[SW PENDING NATIVE REVIEW]';
const AI_SWITCHES = ['AI_ASSISTANT', 'AI_PUBLIC_ASSISTANT', 'AI_MEMBER_ASSISTANT', 'AI_LIVE_INFERENCE', 'AI_ACTIONS'];
const ALL = ['knowledge_view', 'knowledge_author', 'knowledge_translate', 'knowledge_translation_review', 'knowledge_review', 'knowledge_publish'];
let server; let base; let functions = {};
const madeUsers = [];
const S = {};   // name → { id, claims }

async function staff(name, permissions, extra = {}) {
  const id = `usr_${run}_${name}`;
  await db('User').insert({ id, userType: 'admin', displayName: `Synthetic ${name}`, accountStatus: 'active', updatedAt: new Date(), portalUser: true, aclPermissions: permissions, ...extra });
  madeUsers.push(id);
  S[name] = { id, claims: { sub: id, userType: 'admin', portalUser: extra.portalUser ?? true, aclPermissions: permissions } };
  return S[name];
}
/** One HTTP call. `as`: a staff name, a raw token ({ token }), or nothing for no session. */
async function call(method, url, { as, body, raw } = {}) {
  const token = as == null ? null : (typeof as === 'object' ? as.token : sign(S[as].claims));
  const res = await fetch(`${base}${url}`, {
    method, headers: { ...(body !== undefined || raw !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: raw !== undefined ? raw : (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text, type: res.headers.get('content-type') };
}
const get = (url, as) => call('GET', `${BASE}${url}`, { as });
const post = (url, as, body = {}) => call('POST', `${BASE}${url}`, { as, body });
const put = (url, as, body = {}) => call('PUT', `${BASE}${url}`, { as, body });
const okay = (r, what = '') => { assert.equal(r.status, 200, `${what} ${r.status} ${r.text.slice(0, 300)}`); return r.body; };
let seq = 0;
/** A made-up word no other article contains, so each article's question finds only that article. */
const words = new Map();
const word = (n) => { if (!words.has(n)) words.set(n, randomUUID().replace(/-/g, '').replace(/[0-9]/g, d => 'ghijklmnop'[d]).slice(0, 14)); return words.get(n); };
const questionOf = n => `What is ${word(n)}?`;
const article = (over = {}) => ({
  articleKey: `${run}-a${++seq}`, categoryKey: 'KB-01', audience: 'public', productKey: 'company_info', sourceRef: 'synthetic HTTP spec source', sourceVerifiedAt: '2026-12-20T00:00:00Z',
  translations: [{ locale: 'en', title: `Synthetic HTTP title ${seq}`, question: questionOf(seq), answer: `Synthetic HTTP answer ${seq}.`, alternativeQuestions: [], keywords: ['synthetic'] }], ...over,
});
/** create → approve English → submit → approve → publish, each by the account allowed to. */
async function published(over = {}, publisher = 'publisher') {
  const made = okay(await post('/articles', 'author', article(over)), 'create');
  okay(await post(`/versions/${made.versionId}/translations/en/approve`, 'reviewer'), 'approve en');
  okay(await post(`/versions/${made.versionId}/submit`, 'author'), 'submit');
  okay(await post(`/versions/${made.versionId}/approve`, 'reviewer'), 'approve');
  okay(await post(`/versions/${made.versionId}/publish`, publisher), 'publish');
  return made;
}
const simulate = (b, as = 'viewer') => post('/simulate', as, { ...b, assume: { environment: 'test', ...(b.assume ?? {}) } });

before(async () => {
  await assertIsolatedDatabase(db);
  for (const name of [...AI_SWITCHES, 'AI_KNOWLEDGE_ADMIN']) delete process.env[name];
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
  await staff('publisher2', ['knowledge_publish']);
  await staff('both', ['knowledge_review', 'knowledge_translation_review', 'knowledge_publish']);
  await staff('other', ['gyms', 'payments', 'users']);          // a restricted administrator: other work, no knowledge permission
  await staff('superadmin', [], { portalUser: false });          // unrestricted staff account, nothing granted
  await staff('suspended', ALL, { accountStatus: 'suspended' });
});
beforeEach(() => { process.env.AI_KNOWLEDGE_ADMIN = 'true'; });
after(async () => {
  delete process.env.AI_KNOWLEDGE_ADMIN;
  await wipe(db, run);
  await db('User').whereIn('id', madeUsers).del();
  await new Promise(resolve => server.close(resolve));
});

/** Every knowledge route with a callable URL (ids that do not exist) and the weakest account its guard lets through. */
const ROUTES = [
  ['GET', '/categories'], ['GET', '/articles'], ['GET', '/articles/x'], ['GET', '/articles/x/history'], ['POST', '/articles'], ['POST', '/articles/x/versions'],
  ['PUT', '/versions/x'], ['PUT', '/versions/x/translations/en'], ['POST', '/versions/x/translations/en/approve'],
  ...['submit', 'request-changes', 'approve', 'reopen', 'publish', 'unschedule', 'suspend', 'resume', 'withdraw', 'discard', 'archive', 'schedule'].map(s => ['POST', `/versions/x/${s}`]),
  ['GET', '/products'], ['POST', '/simulate'], ['POST', '/versions/x/preview'], ['GET', '/overview'], ['GET', '/readiness'], ['GET', '/me'], ['GET', '/activity'],
  // AI-2E: the review workspace
  ['GET', '/review/items'], ['GET', '/review/items/x'], ['POST', '/review/items/x/decisions'], ['GET', '/review/translation-status'], ['GET', '/review/language'], ['POST', '/review/language'],
  ['POST', '/review/language/x/review'], ['GET', '/playground/options'], ['POST', '/playground'], ['POST', '/playground/feedback'], ['GET', '/playground/feedback'],
  // AI-3A: Customer Preview, comparison lab, Kiswahili draft states, assignment, comments, UAT summary
  ['GET', '/preview/customer'], ['GET', '/review/translation-dashboard'], ['GET', '/review/kiswahili-engineering-review'], ['GET', '/model/status'], ['GET', '/model/questions'], ['POST', '/model/compare'],
  ['GET', '/preview/options'], ['POST', '/preview/messages'], ['POST', '/preview/compare'], ['GET', '/review/translations'], ['GET', '/review/translations/en/history'], ['PUT', '/review/translations/en'],
  ['POST', '/review/translations/en/submit'], ['POST', '/review/translations/en/review'], ['GET', '/review/queue'], ['POST', '/review/items/x/assignment'], ['POST', '/review/items/x/comments'],
  ['GET', '/review/items/x/notes'], ['GET', '/review/uat-summary'],
  // AI-3B.2: usage and cost, UAT defects, the emergency stop; then the tester's own nine
  ['POST', '/usage/events'], ['GET', '/usage/report'], ['GET', '/usage/rates'], ['POST', '/usage/rates'], ['GET', '/review/uat-defects'], ['POST', '/model/emergency-stop'],
  ['GET', '/tester/me'], ['GET', '/tester/preview'], ['POST', '/tester/messages'], ['POST', '/tester/events'], ['POST', '/tester/feedback'], ['GET', '/tester/scenarios'], ['GET', '/tester/scenarios/x'],
  ['POST', '/tester/scenarios/x/results'], ['POST', '/tester/defects'], ['GET', '/tester/mine'],
];
const isTester = r => r[1].startsWith('/tester/');
/** The tester routes exist only on a backend that runs as UAT; this makes it one for the length of a test. */
async function asUat(work) { const was = process.env.FITFLEX_ENV; process.env.FITFLEX_ENV = 'uat'; try { await work(); } finally { if (was === undefined) delete process.env.FITFLEX_ENV; else process.env.FITFLEX_ENV = was; } }
const hit = ([method, url], as) => call(method, `${BASE}${url}`, { as, ...(method === 'GET' ? {} : { body: {} }) });

test('route discovery: exactly 74 knowledge routes are mounted, all under /admin, and no customer assistant route exists', async () => {
  const mounted = Object.values(functions).filter(f => f.onRequest && typeof f.path === 'string');
  const knowledge = mounted.filter(f => f.path.startsWith(BASE));
  assert.equal(knowledge.length, 74);   // 39 to AI-2E + 13 in AI-3A + 6 in AI-3B.1 + 6 staff and 9 tester routes in AI-3B.2 + 1 tester route in AI-3B.3
  assert.equal(ROUTES.length, 74, 'this spec calls every one of them');
  assert.deepEqual(knowledge.map(f => `${f.method.toUpperCase()} ${f.path.replace(BASE, '').replace(/:[A-Za-z]+/g, 'x').replace('translations/x', 'translations/en')}`).sort(), ROUTES.map(r => r.join(' ')).sort());
  for (const f of knowledge) assert.ok(f.onGuard, `${f.path} has a guard`);
  // No route anywhere in the backend is a customer-facing assistant, chat or AI endpoint.
  const suspicious = mounted.filter(f => !f.path.startsWith(BASE) && /assistant|flexi|chatbot|\/ai(\/|$)|\/chat(\/|$)/i.test(f.path));
  assert.deepEqual(suspicious.map(f => f.path), []);
  for (const url of ['/assistant', '/assistant/chat', '/flexi', '/ai/chat', '/assistant/knowledge', '/assistant/knowledge/articles', '/m/assistant']) {
    for (const method of ['GET', 'POST']) assert.equal((await call(method, url, { as: 'viewer', ...(method === 'POST' ? { body: { message: 'What is FitFlex?' } } : {}) })).status, 404, `${method} ${url}`);
  }
  // A path under the base that is not a route is not found, and a wrong method on a real one is not served.
  assert.equal((await get('/nothing-here', 'viewer')).status, 404);
  assert.equal((await call('DELETE', `${BASE}/articles/x`, { as: 'viewer' })).status, 404);
  assert.equal((await call('GET', `${BASE}/simulate`, { as: 'viewer' })).status, 404);
});

test('switch off (the default): every route answers 404 feature_disabled to everyone, before sign-in is looked at', async () => {
  for (const value of [undefined, 'false', '0', 'off', '']) {
    if (value === undefined) delete process.env.AI_KNOWLEDGE_ADMIN; else process.env.AI_KNOWLEDGE_ADMIN = value;
    for (const r of ROUTES) {
      for (const as of [null, 'viewer', 'superadmin', { token: 'garbage' }]) {
        const out = await hit(r, as);
        assert.deepEqual([out.status, out.body], [404, { error: 'feature_disabled' }], `${r.join(' ')} as ${JSON.stringify(as)} with ${value}`);
      }
    }
  }
  // Every customer-assistant switch on does not open it either, and writes nothing.
  for (const name of AI_SWITCHES) process.env[name] = 'true';
  delete process.env.AI_KNOWLEDGE_ADMIN;
  try {
    assert.equal((await post('/articles', 'author', article())).status, 404);
    assert.equal(await db('AssistantArticle').where('articleKey', 'like', `${run}-%`).first(), undefined);
  } finally { for (const name of AI_SWITCHES) delete process.env[name]; }
});

test('the tester routes let nobody through on a backend that is not UAT, whoever asks', async () => {
  // The permission is checked first (the rule for every /admin route), then the backend. A super admin holds every
  // permission, so theirs is the case that proves the UAT check itself.
  const refused = [[null, 401, 'unauthenticated'], ['viewer', 403, 'acl_forbidden'], ['superadmin', 404, 'not_found']];
  for (const r of ROUTES.filter(isTester)) for (const [as, status, error] of refused) { const out = await hit(r, as); assert.deepEqual([out.status, out.body.error], [status, error], `${r.join(' ')} as ${as}`); }
});

test('the staff API works with every customer-facing AI switch off, and turns none on', async () => {
  assert.ok(AI_SWITCHES.every(name => process.env[name] === undefined));
  okay(await get('/categories', 'viewer'));
  okay(await simulate({ query: 'What is FitFlex?' }));
  assert.ok(Object.values(aiAssistantFlags()).every(v => v === false));
  assert.ok(AI_SWITCHES.every(name => process.env[name] === undefined));
});

test('authentication: no session, a broken one, an expired one, a one-step token, the wrong kind of account and a suspended account are all refused', () => asUat(async () => {
  const expired = signSession(S.viewer.claims, 1);
  await new Promise(resolve => setTimeout(resolve, 1500));
  const member = sign({ sub: `usr_${run}_member`, userType: 'member' });
  const owner = sign({ sub: `usr_${run}_owner`, userType: 'gym_operator' });
  const tampered = `${sign(S.viewer.claims).slice(0, -6)}abcdef`;
  for (const r of ROUTES) {
    assert.deepEqual([(await hit(r, null)).status, (await hit(r, null)).body], [401, { error: 'unauthenticated' }], `${r.join(' ')} without a session`);
    for (const token of ['garbage', tampered, expired, signPurpose('pin_reset', S.viewer.claims)]) assert.equal((await hit(r, { token })).status, 401, `${r.join(' ')} with a bad session`);
    for (const token of [member, owner]) {
      const out = await hit(r, { token });
      assert.deepEqual([out.status, out.body.error], [403, 'forbidden'], `${r.join(' ')} as a non-staff account`);
    }
    const sus = await hit(r, 'suspended');
    assert.deepEqual([sus.status, sus.body.error], [403, 'account_suspended'], r.join(' '));
  }
  // A member's session forged to claim the admin permissions still is not an admin session.
  assert.equal((await hit(ROUTES[0], { token: sign({ sub: `usr_${run}_member`, userType: 'member', aclPermissions: ALL, portalUser: false }) })).status, 403);
}));

test('permission enforcement: staff without a knowledge permission, super-admins included, are refused on every route', () => asUat(async () => {
  for (const r of ROUTES) {
    if (isTester(r)) {   // held to one made-up account that has ONLY knowledge_test: a claimed permission or a super-admin does not open them
      for (const [as, error] of [['other', 'acl_forbidden'], ['viewer', 'acl_forbidden'], ['superadmin', 'knowledge_tester_required'], [{ token: sign({ ...S.other.claims, aclPermissions: ['knowledge_test'] }) }, 'knowledge_tester_required']]) {
        const out = await hit(r, as); assert.deepEqual([out.status, out.body.error], [403, error], `${r.join(' ')} as ${JSON.stringify(as).slice(0, 30)}`);
      }
      continue;
    }
    const restricted = await hit(r, 'other');
    assert.deepEqual([restricted.status, restricted.body.error], [403, 'acl_forbidden'], `${r.join(' ')} as a restricted administrator`);
    const sup = await hit(r, 'superadmin');
    assert.deepEqual([sup.status, sup.body.error], [403, 'knowledge_permission_required'], `${r.join(' ')} as a super-admin with no grant`);
    assert.ok(Array.isArray(sup.body.required) && sup.body.required.length > 0);
    // A session that CLAIMS the permissions for an account that does not hold them.
    const lying = await hit(r, { token: sign({ ...S.other.claims, aclPermissions: ALL }) });
    assert.deepEqual([lying.status, lying.body.error], [403, 'knowledge_permission_required'], `${r.join(' ')} with claimed permissions`);
  }
  // Each write needs its own permission; the viewer can read everything and change nothing.
  const made = okay(await post('/articles', 'author', article()));
  const v = made.versionId;
  const denied = async (as, method, url, body = {}) => { const out = await call(method, `${BASE}${url}`, { as, body }); assert.deepEqual([out.status, out.body.error], [403, 'knowledge_permission_required'], `${as} ${method} ${url}`); return out.body.required; };
  for (const as of ['viewer', 'translator', 'reviewer', 'publisher']) {
    assert.deepEqual(await denied(as, 'POST', '/articles', article()), ['knowledge_author']);
    assert.deepEqual(await denied(as, 'PUT', `/versions/${v}`, { sourceRef: 'changed' }), ['knowledge_author']);
    assert.deepEqual(await denied(as, 'POST', `/versions/${v}/submit`), ['knowledge_author']);
    assert.deepEqual(await denied(as, 'PUT', `/versions/${v}/translations/en`, {}), ['knowledge_author']);
  }
  for (const as of ['viewer', 'author', 'reviewer', 'publisher']) assert.deepEqual(await denied(as, 'PUT', `/versions/${v}/translations/sw`, {}), ['knowledge_translate']);
  for (const as of ['viewer', 'author', 'translator', 'publisher']) {
    assert.deepEqual(await denied(as, 'POST', `/versions/${v}/approve`), ['knowledge_review']);
    assert.deepEqual(await denied(as, 'POST', `/versions/${v}/request-changes`, { reason: 'Synthetic' }), ['knowledge_review']);
    assert.deepEqual(await denied(as, 'POST', `/versions/${v}/translations/en/approve`), ['knowledge_translation_review']);
  }
  for (const as of ['viewer', 'author', 'translator', 'reviewer']) {
    for (const s of ['publish', 'schedule', 'unschedule', 'suspend', 'resume', 'withdraw', 'archive']) assert.deepEqual(await denied(as, 'POST', `/versions/${v}/${s}`, { reason: 'Synthetic', effectiveAt: '2030-01-01T00:00:00Z' }), ['knowledge_publish']);
  }
  for (const as of ['viewer', 'author', 'translator', 'reviewer', 'publisher']) for (const url of ['/categories', '/articles', `/articles/${made.articleId}`, `/articles/${made.articleId}/history`, '/products', '/overview', '/readiness', '/me', '/activity?limit=5']) okay(await get(url, as), `${as} ${url}`);
  const unchanged = okay(await get(`/articles/${made.articleId}`, 'viewer'));
  assert.deepEqual([unchanged.versions.length, unchanged.versions[0].status, unchanged.events.length], [1, 'draft', 1], 'none of the refused calls changed anything');
}));

test('a revoked permission stops working on the very next request, with the same session', async () => {
  await staff('temp', ['knowledge_author', 'knowledge_view']);
  const token = { token: sign(S.temp.claims) };
  const made = okay(await call('POST', `${BASE}/articles`, { as: token, body: article() }));
  await db('User').where({ id: S.temp.id }).update({ aclPermissions: ['knowledge_view'] });
  const write = await call('PUT', `${BASE}/versions/${made.versionId}`, { as: token, body: { sourceRef: 'after revocation' } });
  assert.deepEqual([write.status, write.body.error], [403, 'knowledge_permission_required']);
  okay(await call('GET', `${BASE}/articles/${made.articleId}`, { as: token }), 'still a viewer');
  await db('User').where({ id: S.temp.id }).update({ aclPermissions: [] });
  assert.equal((await call('GET', `${BASE}/articles/${made.articleId}`, { as: token })).status, 403);
  // Suspending the account ends it at the sign-in guard; deleting the account leaves no permission.
  await db('User').where({ id: S.temp.id }).update({ aclPermissions: ALL, accountStatus: 'suspended' });
  invalidateAccountStatus(S.temp.id);   // as the real suspend flow does; the sign-in guard caches account status briefly
  assert.equal((await call('GET', `${BASE}/categories`, { as: token })).status, 403);
  await db('User').where({ id: S.temp.id }).del();
  invalidateAccountStatus(S.temp.id);
  const gone = await call('GET', `${BASE}/categories`, { as: token });
  assert.ok([401, 403].includes(gone.status), `a deleted account: ${gone.status}`);
});

test('request validation and error handling: bad input is 400 with the field named, unknown ids are 404, nothing answers 500', async () => {
  const bad = async (r, error) => { assert.equal(r.status, 400, r.text.slice(0, 200)); if (error) assert.equal(r.body.error, error); assert.match(r.type, /json/); return r.body; };
  await bad(await post('/articles', 'author', {}), 'invalid_article');
  const problems = (await bad(await post('/articles', 'author', { articleKey: 'Bad Key!', categoryKey: 'KB-99', audience: 'everyone', productKey: 'not_a_product', translations: [] }), 'invalid_article')).problems;
  for (const field of ['articleKey', 'categoryKey', 'audience', 'productKey']) assert.ok(problems.some(p => p.includes(field)), `${field} in ${JSON.stringify(problems)}`);
  await bad(await post('/articles', 'author', article({ requiredFlags: ['NOT_A_SWITCH'] })), 'invalid_article');
  await bad(await post('/articles', 'author', article({ sensitivity: 'top_secret' })), 'invalid_article');
  await bad(await post('/articles', 'author', article({ effectiveAt: '2027-05-01T00:00:00Z', expiresAt: '2027-04-01T00:00:00Z' })), 'invalid_article');
  const made = okay(await post('/articles', 'author', article()));
  assert.equal((await post('/articles', 'author', article({ articleKey: made.articleKey ?? `${run}-a${seq}` }))).status, 409, 'a key is used once');
  await bad(await put(`/versions/${made.versionId}/translations/en`, 'author', { title: 'x' }), 'invalid_translation');
  await bad(await put(`/versions/${made.versionId}/translations/fr`, 'translator', { title: 'Synthetique', question: 'Synthetique ?', answer: 'Synthetique.' }));
  await bad(await put(`/versions/${made.versionId}/translations/en`, 'author', { title: 'A title', question: 'A question?', answer: '<script>alert(1)</script>'.repeat(2000) }), 'invalid_translation');
  await bad(await get('/articles?categoryKey=KB-99', 'viewer'));
  await bad(await get('/articles?status=live', 'viewer'));
  for (const b of [{ as: 'admin' }, { locale: 'fr' }, { query: 'x'.repeat(1001) }, { assume: { controls: { NOPE: true } } }, { assume: { products: { nope: {} } } }, { assume: { environment: 'staging' } }]) await bad(await post('/simulate', 'viewer', { query: 'What?', ...b }));
  assert.equal((await post(`/versions/${made.versionId}/request-changes`, 'reviewer', {})).body.error, 'invalid_transition');
  okay(await post(`/versions/${made.versionId}/submit`, 'author'));
  await bad(await post(`/versions/${made.versionId}/request-changes`, 'reviewer', {}), 'reason_required');
  await bad(await post(`/versions/${made.versionId}/request-changes`, 'reviewer', { reason: '  ' }), 'reason_required');
  // Unknown ids.
  for (const r of [await get('/articles/no-such-article', 'viewer'), await get('/articles/no-such-article/history', 'viewer'), await post('/articles/no-such-article/versions', 'author'),
    await put('/versions/no-such-version', 'author', { sourceRef: 'x' }), await post('/versions/no-such-version/publish', 'publisher'), await post('/versions/no-such-version/translations/en/approve', 'reviewer'),
    await put('/versions/no-such-version/translations/en', 'author', { title: 'A title', question: 'A question?', answer: 'An answer.' })]) {
    assert.equal(r.status, 404, r.text.slice(0, 200));
    assert.ok(r.body.error);
  }
  // Text that looks like SQL or a path is data.
  for (const q of ["' OR 1=1 --", '%', '_', '../../etc/passwd', '\u0000', 'a'.repeat(500)]) okay(await get(`/articles?q=${encodeURIComponent(q)}`, 'viewer'), q);
  for (const id of ["' OR 1=1 --", '%25', '..%2F..']) assert.equal((await get(`/articles/${encodeURIComponent(id)}`, 'viewer')).status, 404);
  // A body that is not JSON, and a JSON body that is not an object, are refused without a server error.
  const broken = await call('POST', `${BASE}/articles`, { as: 'author', raw: '{"articleKey": ' });
  assert.equal(broken.status, 400);
  for (const raw of ['[]', '"text"', '42', 'null']) assert.ok([400].includes((await call('POST', `${BASE}/articles`, { as: 'author', raw })).status), raw);
  for (const raw of ['[]', 'null']) assert.equal((await call('POST', `${BASE}/simulate`, { as: 'viewer', raw })).status < 500, true, raw);
});

test('response contracts: the shape of every read', async () => {
  const made = await published();
  const keys = o => Object.keys(o).sort();
  const cats = okay(await get('/categories', 'viewer'));
  assert.equal(cats.categories.length, 20);
  assert.deepEqual(keys(cats.categories[0]), ['key', 'name', 'sensitive']);
  assert.deepEqual(cats.locales, ['en', 'sw']);
  assert.ok(Array.isArray(cats.statuses) && cats.statuses.includes('scheduled'));
  const list = okay(await get(`/articles?q=${run}-&limit=5`, 'viewer'));
  assert.deepEqual(keys(list), ['articles', 'limit', 'offset', 'total']);
  const row = list.articles.find(a => a.id === made.articleId) ?? okay(await get(`/articles?q=${made.articleKey}`, 'viewer')).articles[0];
  for (const k of ['id', 'articleKey', 'categoryKey', 'versions']) assert.ok(k in row, k);
  for (const k of ['id', 'version', 'status', 'languages']) assert.ok(k in row.versions[0], k);
  const one = okay(await get(`/articles/${made.articleId}`, 'viewer'));
  for (const k of ['article', 'versions', 'events', 'inForceVersionId']) assert.ok(k in one, k);
  assert.equal(one.inForceVersionId, made.versionId);
  const v = one.versions[0];
  for (const k of ['id', 'version', 'status', 'displayState', 'revision', 'audience', 'authorisedRoles', 'productKey', 'requiredFlags', 'sensitivity', 'capability', 'approvalPolicy', 'sourceRef', 'authorId', 'reviewerId', 'publishedBy', 'publishedAt', 'effectiveAt', 'expiresAt', 'translations']) assert.ok(k in v, k);
  for (const k of ['locale', 'title', 'question', 'answer', 'alternativeQuestions', 'keywords', 'reviewStatus', 'translatedBy', 'reviewedBy']) assert.ok(k in v.translations[0], k);
  const history = okay(await get(`/articles/${made.articleId}/history`, 'viewer'));
  assert.deepEqual(keys(history), ['actors', 'articleId', 'events']);
  for (const k of ['action', 'actorId', 'at', 'versionId', 'fromStatus', 'toStatus', 'reason']) assert.ok(k in history.events[0], k);
  const products = okay(await get('/products', 'viewer'));
  assert.equal(products.products.length, 25);
  for (const k of ['productKey', 'classification', 'confirmation', 'controls', 'permissions', 'guestDecisions']) assert.ok(k in products.products[0], k);
  const sim = okay(await simulate({ key: made.articleKey ?? one.article.articleKey }));
  for (const k of ['simulated', 'outcome', 'caller', 'matched', 'restrictions', 'availability', 'reasonCodes', 'proposedCustomerResponse', 'customerDisplay', 'assumptions', 'matchPointsAreNotProbabilities']) assert.ok(k in sim, k);
  assert.deepEqual(keys(sim.proposedCustomerResponse), ['actions', 'article', 'kind', 'locale', 'notice', 'options', 'text']);
  // No response carries a secret, a password hash, a session or another person's contact details.
  for (const body of [cats, list, one, history, products, sim]) assert.doesNotMatch(JSON.stringify(body), /password|passwordHash|pinHash|"token"|bearer|phoneNumber|"email"/i);
});

test('knowledge publication over HTTP, with its audit history: draft → changes requested → approved → published → new version scheduled → suspended → resumed → withdrawn → archived → restored as a draft', async () => {
  const a = article();
  const question = a.translations[0].question;
  const made = okay(await post('/articles', 'author', a));
  const v = made.versionId;
  const answerNow = async () => { const s = okay(await simulate({ query: question })); return s.proposedCustomerResponse.kind === 'answer' ? `${s.matched.version}:${s.proposedCustomerResponse.text}` : s.proposedCustomerResponse.kind; };
  okay(await put(`/versions/${v}`, 'author', { sourceRef: 'synthetic HTTP spec source, 2nd edition', expectedRevision: 1 }));
  okay(await post(`/versions/${v}/submit`, 'author'));
  okay(await post(`/versions/${v}/request-changes`, 'reviewer', { reason: 'Synthetic: say more' }));
  okay(await put(`/versions/${v}/translations/en`, 'author', { ...a.translations[0], answer: 'Synthetic HTTP answer, corrected.' }));
  okay(await post(`/versions/${v}/submit`, 'author'));
  okay(await post(`/versions/${v}/translations/en/approve`, 'reviewer'));
  okay(await post(`/versions/${v}/approve`, 'reviewer'));
  assert.equal(await answerNow(), 'no_answer', 'approved is not published');
  assert.equal(okay(await post(`/versions/${v}/publish`, 'publisher')).status, 'published');
  assert.equal(await answerNow(), '1:Synthetic HTTP answer, corrected.');
  // A newer version, scheduled: the one in force keeps answering.
  const v2 = okay(await post(`/articles/${made.articleId}/versions`, 'author2')).versionId;
  const future = new Date(Date.now() + 30 * 86_400_000).toISOString();
  okay(await put(`/versions/${v2}`, 'author2', { effectiveAt: future }));
  okay(await put(`/versions/${v2}/translations/en`, 'author2', { ...a.translations[0], answer: 'Synthetic HTTP answer, version two.' }));
  okay(await post(`/versions/${v2}/translations/en/approve`, 'reviewer'));
  okay(await post(`/versions/${v2}/submit`, 'author2'));
  okay(await post(`/versions/${v2}/approve`, 'reviewer'));
  assert.equal((await post(`/versions/${v2}/schedule`, 'publisher', { effectiveAt: new Date(Date.now() + 60 * 86_400_000).toISOString() })).body.error, 'effectiveAt_differs_from_reviewed_version');
  assert.equal(okay(await post(`/versions/${v2}/schedule`, 'publisher', { effectiveAt: future })).status, 'scheduled');
  assert.equal(await answerNow(), '1:Synthetic HTTP answer, corrected.', 'the previous version remains available');
  const during = okay(await get(`/articles/${made.articleId}`, 'viewer'));
  assert.deepEqual([during.inForceVersionId, during.versions.map(x => x.displayState)], [v, ['scheduled', 'published']]);
  okay(await post(`/versions/${v2}/unschedule`, 'publisher', { reason: 'Synthetic: date under discussion' }));
  // Suspend, resume, withdraw, archive.
  okay(await post(`/versions/${v}/suspend`, 'publisher', { reason: 'Synthetic: checking a fact' }));
  assert.equal(await answerNow(), 'unavailable_now');
  okay(await post(`/versions/${v}/resume`, 'publisher'));
  assert.equal(await answerNow(), '1:Synthetic HTTP answer, corrected.');
  assert.equal((await post(`/versions/${v}/withdraw`, 'publisher', {})).body.error, 'reason_required');
  okay(await post(`/versions/${v}/withdraw`, 'publisher', { reason: 'Synthetic: no longer true' }));
  assert.equal(await answerNow(), 'no_answer');
  okay(await post(`/versions/${v}/archive`, 'publisher'));
  okay(await post(`/versions/${v2}/reopen`, 'author2', { reason: 'Synthetic: rework' }));
  okay(await post(`/versions/${v2}/discard`, 'author2', { reason: 'Synthetic: not needed' }));
  // Restore: a NEW draft from the archived version, which must go through review again.
  const restored = okay(await post(`/articles/${made.articleId}/versions`, 'author2', { fromVersionId: v }));
  assert.equal(restored.version, 3);
  assert.equal(await answerNow(), 'no_answer', 'restoring publishes nothing');
  assert.equal((await post(`/versions/${restored.versionId}/publish`, 'publisher')).body.error, 'invalid_transition');
  // The audit history has every step, in order, with who and why.
  const events = okay(await get(`/articles/${made.articleId}/history`, 'viewer')).events;
  const steps = events.filter(e => e.toStatus).map(e => e.action);
  for (const action of ['created', 'submit', 'request_changes', 'approve', 'publish', 'suspend', 'resume', 'withdraw', 'archive', 'unschedule', 'reopen', 'discard']) assert.ok(steps.includes(action), `${action} in ${steps}`);
  assert.ok(events.every(e => e.actorId && e.at));
  assert.deepEqual(events.filter(e => e.action === 'withdraw').map(e => [e.actorId, e.reason]), [[S.publisher.id, 'Synthetic: no longer true']]);
  assert.ok(events.some(e => /translation/.test(e.action) && e.actorId === S.reviewer.id), 'translation approval is recorded');
  const times = events.map(e => +new Date(e.at));
  assert.deepEqual(times, [...times].sort((x, y) => x - y), 'oldest first');
  // History cannot be written or removed through the API.
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await call(method, `${BASE}/articles/${made.articleId}/history`, { as: 'publisher', body: {} })).status, 404);
});

test('approval independence and sensitive content over HTTP', async () => {
  await staff('everything', ALL);
  // Holding every permission does not let one person do it all.
  const own = okay(await post('/articles', 'everything', article()));
  assert.equal((await post(`/versions/${own.versionId}/translations/en/approve`, 'everything')).body.error, 'translator_cannot_approve_own_text');
  okay(await post(`/versions/${own.versionId}/submit`, 'everything'));
  for (const s of ['approve', 'request-changes']) { const r = await post(`/versions/${own.versionId}/${s}`, 'everything', { reason: 'Synthetic' }); assert.deepEqual([r.status, r.body.error], [403, 'author_cannot_review_own_article']); }
  // A translator cannot approve their own translation.
  await staff('translatorReviewer', ['knowledge_translate', 'knowledge_translation_review']);
  const made = okay(await post('/articles', 'author', article()));
  const en = made.versionId;
  okay(await put(`/versions/${en}/translations/sw`, 'translatorReviewer', { title: `${SW} title`, question: `${SW} question?`, answer: `${SW} answer.`, forNativeReview: true }));
  const self = await post(`/versions/${en}/translations/sw/approve`, 'translatorReviewer');
  assert.deepEqual([self.status, self.body.error], [403, 'translator_cannot_approve_own_text']);
  assert.equal(okay(await get(`/articles/${made.articleId}`, 'viewer')).versions[0].translations.find(t => t.locale === 'sw').reviewStatus, 'pending_native_review');
  // Kiswahili cannot be approved before the English it was written from is approved, by someone else.
  okay(await post(`/versions/${en}/translations/en/approve`, 'reviewer'));
  okay(await post(`/versions/${en}/translations/sw/approve`, 'reviewer'));
  // Standard content: a reviewer who was also given publish may publish what they reviewed.
  const std = okay(await post('/articles', 'author', article()));
  okay(await post(`/versions/${std.versionId}/translations/en/approve`, 'both'));
  okay(await post(`/versions/${std.versionId}/submit`, 'author'));
  okay(await post(`/versions/${std.versionId}/approve`, 'both'));
  okay(await post(`/versions/${std.versionId}/publish`, 'both'));
  // Sensitive content (payments): a verified source and a third person to publish.
  const pay = okay(await post('/articles', 'author', article({ categoryKey: 'KB-06', productKey: 'payments', sensitivity: 'commercial', sourceVerifiedAt: null })));
  const p = pay.versionId;
  okay(await post(`/versions/${p}/translations/en/approve`, 'both'));
  okay(await post(`/versions/${p}/submit`, 'author'));
  assert.equal((await post(`/versions/${p}/approve`, 'both')).body.error, 'source_verification_required');
  okay(await post(`/versions/${p}/request-changes`, 'both', { reason: 'Synthetic: verify the source' }));
  okay(await put(`/versions/${p}`, 'author', { sourceVerifiedAt: '2026-12-22T00:00:00Z' }));
  okay(await post(`/versions/${p}/submit`, 'author'));
  okay(await post(`/versions/${p}/approve`, 'both'));
  const sameReviewer = await post(`/versions/${p}/publish`, 'both');
  assert.deepEqual([sameReviewer.status, sameReviewer.body.error], [403, 'independent_publisher_required']);
  await staff('authorPublisher', ['knowledge_author', 'knowledge_publish']);
  assert.equal(okay(await post(`/versions/${p}/publish`, 'publisher')).status, 'published');
  const seen = okay(await get(`/articles/${pay.articleId}`, 'viewer')).versions[0];
  assert.deepEqual([seen.approvalPolicy, new Set([seen.authorId, seen.reviewerId, seen.publishedBy]).size], ['enhanced', 3]);
  // …and it is still not served: payments is unconfirmed and collection is not live.
  const sim = okay(await simulate({ key: pay.articleKey ?? okay(await get(`/articles/${pay.articleId}`, 'viewer')).article.articleKey }));
  assert.equal(sim.proposedCustomerResponse.kind, 'not_available');
  // The author of a sensitive article cannot be its publisher either.
  const pay2 = okay(await post('/articles', 'authorPublisher', article({ categoryKey: 'KB-20', productKey: 'terms' })));
  okay(await post(`/versions/${pay2.versionId}/translations/en/approve`, 'reviewer'));
  okay(await post(`/versions/${pay2.versionId}/submit`, 'authorPublisher'));
  okay(await post(`/versions/${pay2.versionId}/approve`, 'reviewer'));
  assert.equal((await post(`/versions/${pay2.versionId}/publish`, 'authorPublisher')).body.error, 'independent_publisher_required');
});

test('concurrent updates over HTTP: one of two simultaneous publishes wins; a stale edit is refused with the current revision', async () => {
  for (let i = 0; i < 3; i += 1) {
    const made = okay(await post('/articles', 'author', article()));
    okay(await post(`/versions/${made.versionId}/translations/en/approve`, 'reviewer'));
    okay(await post(`/versions/${made.versionId}/submit`, 'author'));
    okay(await post(`/versions/${made.versionId}/approve`, 'reviewer'));
    const results = await Promise.all([post(`/versions/${made.versionId}/publish`, 'publisher'), post(`/versions/${made.versionId}/publish`, 'publisher2')]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409], `run ${i}: ${results.map(r => r.text).join(' | ')}`);
    assert.equal(okay(await get(`/articles/${made.articleId}/history`, 'viewer')).events.filter(e => e.action === 'publish').length, 1);
  }
  const made = okay(await post('/articles', 'author', article()));
  const edits = await Promise.all([put(`/versions/${made.versionId}`, 'author', { sourceRef: 'edit A', expectedRevision: 1 }), put(`/versions/${made.versionId}`, 'author2', { sourceRef: 'edit B', expectedRevision: 1 })]);
  assert.deepEqual(edits.map(r => r.status).sort(), [200, 409]);
  const lost = edits.find(r => r.status === 409);
  assert.deepEqual([lost.body.error, lost.body.revision], ['stale_revision', 2]);
  const words = { title: 'Synthetic title', question: 'Synthetic question, concurrently?', answer: 'Synthetic answer.' };
  const saves = await Promise.all([put(`/versions/${made.versionId}/translations/en`, 'author', { ...words, expectedRevision: 2 }), put(`/versions/${made.versionId}/translations/en`, 'author2', { ...words, answer: 'Another.', expectedRevision: 2 })]);
  assert.deepEqual(saves.map(r => r.status).sort(), [200, 409]);
  // Two new versions at once: one open version per article.
  const pub = await published();
  const versions = await Promise.all([post(`/articles/${pub.articleId}/versions`, 'author'), post(`/articles/${pub.articleId}/versions`, 'author2')]);
  assert.deepEqual(versions.map(r => r.status).sort(), [200, 409]);
  assert.equal(versions.find(r => r.status === 409).body.error, 'open_version_exists');
});

test('pagination and filtering', async () => {
  const tag = `${run}-page`;
  for (let i = 0; i < 5; i += 1) okay(await post('/articles', 'author', article({ articleKey: `${tag}-${i}`, categoryKey: i < 3 ? 'KB-05' : 'KB-13', productKey: i < 3 ? 'check_in' : 'events' })));
  const pub = await published({ articleKey: `${tag}-pub`, categoryKey: 'KB-05', productKey: 'check_in' });
  const keysOf = async query => okay(await get(`/articles?${query}`, 'viewer')).articles.map(a => a.articleKey);
  const all = okay(await get(`/articles?q=${tag}&limit=200`, 'viewer'));
  assert.deepEqual([all.total, all.articles.length], [6, 6]);
  // Pages do not overlap and together are the whole list, in a stable order.
  const pages = [];
  for (const offset of [0, 2, 4, 6]) { const page = okay(await get(`/articles?q=${tag}&limit=2&offset=${offset}`, 'viewer')); assert.deepEqual([page.total, page.limit, page.offset], [6, 2, offset]); pages.push(...page.articles.map(a => a.articleKey)); }
  assert.deepEqual(pages, all.articles.map(a => a.articleKey));
  assert.equal(new Set(pages).size, 6);
  assert.deepEqual(pages, okay(await get(`/articles?q=${tag}&limit=200`, 'viewer')).articles.map(a => a.articleKey), 'the same order every time');
  // Limits are clamped; nonsense paging is not an error and not a way to read everything.
  assert.equal(okay(await get(`/articles?q=${tag}&limit=100000`, 'viewer')).limit, 200);
  for (const query of ['limit=0', 'limit=-5', 'limit=abc', 'offset=-1', 'offset=abc']) { const page = okay(await get(`/articles?q=${tag}&${query}`, 'viewer'), query); assert.ok(page.limit >= 1 && page.limit <= 200 && page.offset >= 0, query); }
  assert.deepEqual(okay(await get(`/articles?q=${tag}&offset=999`, 'viewer')).articles, []);
  // Filters, alone and together.
  assert.equal((await keysOf(`q=${tag}&categoryKey=KB-05`)).length, 4);
  assert.equal((await keysOf(`q=${tag}&categoryKey=KB-13`)).length, 2);
  assert.equal((await keysOf(`q=${tag}&productKey=events`)).length, 2);
  assert.deepEqual(await keysOf(`q=${tag}&status=published`), [`${tag}-pub`]);
  assert.equal((await keysOf(`q=${tag}&status=draft`)).length, 5);
  assert.deepEqual(await keysOf(`q=${tag}&status=published&categoryKey=KB-13`), []);
  assert.deepEqual(await keysOf(`q=${encodeURIComponent(`${tag}-pub`)}`), [`${tag}-pub`]);
  assert.ok(pub.articleId);
});

test('restricted knowledge cannot be inferred from a customer reply: not by its text, its choices, its counts or a difference in the fallback', async () => {
  const topic = n => `Where is the synthetic ${run} ${n} lighthouse?`;
  const make = async (name, over, then = async () => {}) => { const made = await published({ articleKey: `${run}-hid-${name}`, translations: [{ locale: 'en', title: `Synthetic ${name} lighthouse`, question: topic(name), answer: `SECRET-${name}-${run}`, keywords: [`${name}word${run}`] }], ...over }); await then(made); return made; };
  await make('confidential', { categoryKey: 'KB-16', productKey: 'partner_plans', sensitivity: 'partner_confidential' });
  await make('internal', { sensitivity: 'internal' });
  await make('withdrawn', {}, m => post(`/versions/${m.versionId}/withdraw`, 'publisher', { reason: 'Synthetic' }));
  await make('archived', {}, async m => { await post(`/versions/${m.versionId}/withdraw`, 'publisher', { reason: 'Synthetic' }); await post(`/versions/${m.versionId}/archive`, 'publisher'); });
  const draft = okay(await post('/articles', 'author', article({ articleKey: `${run}-hid-draft`, translations: [{ locale: 'en', title: 'Synthetic draft lighthouse', question: topic('draft'), answer: `SECRET-draft-${run}`, keywords: [`draftword${run}`] }] })));
  await make('owner', { categoryKey: 'KB-07', productKey: 'gym_owner_tools', audience: 'roles', authorisedRoles: ['gym_operator'] });
  await make('rewards', { categoryKey: 'KB-11', productKey: 'rewards' });
  await make('payments', { categoryKey: 'KB-06', productKey: 'payments', sensitivity: 'commercial' }, async () => {}).catch(() => null);
  await make('visible', {});
  const customer = async (query, as = 'guest') => okay(await simulate({ query, as })).proposedCustomerResponse;
  // Hidden for good (confidential, internal, withdrawn, archived, never published): byte-for-byte what a customer gets
  // for a subject that does not exist, for every kind of caller, whether asked by question, by key or by keyword.
  for (const name of ['confidential', 'internal', 'withdrawn', 'archived', 'draft']) {
    for (const as of ['guest', 'member', 'gym_owner', 'trainer', 'vendor']) {
      assert.deepEqual(await customer(topic(name), as), await customer(`Where is the synthetic ${run} nonexistent lighthouse?`, as), `${name} as ${as}`);
    }
    const byKey = okay(await simulate({ key: `${run}-hid-${name}` })).proposedCustomerResponse;
    assert.deepEqual(byKey, okay(await simulate({ key: `${run}-hid-does-not-exist` })).proposedCustomerResponse, `${name} by key`);
    assert.deepEqual(await customer(`${name}word${run}`), await customer(`nonexistentword${run}`), `${name} by keyword`);
  }
  // Restricted by role, switch or confirmation: the fixed sentence for that case and nothing of the article. These
  // sentences differ from "no information" on purpose (owner brief for AI-2B §9 lists them as separate outcomes).
  const expected = { owner: 'sign_in_required', rewards: 'not_available', payments: 'not_available' };
  for (const [name, kind] of Object.entries(expected)) {
    const reply = await customer(topic(name));
    assert.deepEqual([reply.kind, reply.article, reply.options], [kind, null, []], name);
    assert.doesNotMatch(JSON.stringify(reply), new RegExp(`SECRET|hid-${name}|${name} lighthouse|${name}word|rewards|payments|gym_owner|KB-|runtime|unconfirmed|score`, 'i'), name);
  }
  // A broad question that touches all of them: only the showable article is offered or answered; nothing else is
  // named or counted, whatever the caller.
  for (const as of ['guest', 'member', 'trainer', 'vendor']) {
    for (const query of [`synthetic ${run} lighthouse`, `lighthouse ${run}`, `Where is the synthetic ${run} lighthouse?`]) {
      const reply = await customer(query, as);
      const sent = JSON.stringify(reply);
      assert.doesNotMatch(sent, /SECRET-(confidential|internal|withdrawn|archived|draft|owner|rewards|payments)/, `${query} as ${as}`);
      for (const name of ['confidential', 'internal', 'withdrawn', 'archived', 'draft', 'owner', 'rewards', 'payments']) assert.ok(!sent.includes(`hid-${name}`) && !sent.toLowerCase().includes(`${name} lighthouse`), `${query} as ${as}: ${name} in ${sent}`);
      assert.ok(reply.options.length <= 3);
      assert.ok([...reply.options.map(o => o.articleKey), ...(reply.article ? [reply.article.articleKey] : [])].every(k => k === `${run}-hid-visible`), sent);
      assert.doesNotMatch(reply.text, /\d+\s+(more|other|articles|results)/i, 'no count of what was held back');
    }
  }
  // The clarification list for the right role adds the owner article and still nothing hidden.
  const owner = await customer(`synthetic ${run} lighthouse`, 'gym_owner');
  assert.deepEqual([...owner.options.map(o => o.articleKey)].sort(), [`${run}-hid-owner`, `${run}-hid-visible`]);
  // The staff list is a staff tool: it shows drafts to staff and nothing to anyone else (covered by the auth tests).
  assert.ok(okay(await get(`/articles?q=${run}-hid-draft`, 'viewer')).articles.some(a => a.id === draft.articleId));
});

test('simulation isolation over HTTP: nothing outside the request changes', async () => {
  const controls = Object.keys(readRuntimeControls());
  const env = JSON.stringify(process.env);
  const register = JSON.stringify(PRODUCT_REGISTER);
  const switches = JSON.stringify(readRuntimeControls());
  const count = async () => JSON.stringify(await Promise.all(['AssistantArticle', 'AssistantArticleVersion', 'AssistantArticleTranslation', 'AssistantArticleEvent', 'User', 'Subscription', 'Checkin'].map(t => db(t).count({ c: '*' }).first())));
  const rows = await count();
  const made = await published({ categoryKey: 'KB-04', productKey: 'gym_directory', articleKey: `${run}-iso` });
  const rowsAfterSeed = await count();
  const question = questionOf(seq);
  assert.equal(okay(await simulate({ query: question })).proposedCustomerResponse.kind, 'not_available');
  for (const as of ['guest', 'member', 'gym_owner', 'trainer', 'vendor']) {
    const out = okay(await simulate({ query: question, as, locale: 'sw', assume: { environment: 'production', controls: Object.fromEntries(controls.map(n => [n, true])), products: { gym_directory: { classification: 'LIVE', confirmation: 'confirmed' } }, pilotMember: true, eligible: true, commerciallyAvailable: true } }));
    assert.equal(out.simulated, true);
    assert.equal(out.proposedCustomerResponse.kind, 'answer', 'inside the request the assumption applies');
    assert.doesNotMatch(JSON.stringify(out), /"token"|bearer|"sub"/i);
    assert.ok(!JSON.stringify(out).includes(S.viewer.id), 'the caller is invented, not the staff member');
  }
  // The very next request, without the assumption, is refused as before: nothing was remembered.
  assert.equal(okay(await simulate({ query: question })).proposedCustomerResponse.kind, 'not_available');
  assert.equal(JSON.stringify(process.env), env);
  assert.equal(JSON.stringify(PRODUCT_REGISTER), register);
  assert.equal(JSON.stringify(readRuntimeControls()), switches);
  assert.equal(await count(), rowsAfterSeed, 'no row written by any simulation');
  assert.notEqual(rows, rowsAfterSeed);
  // Simulating a role gives the staff member none of it, and cannot publish.
  assert.equal((await post(`/versions/${made.versionId}/withdraw`, 'viewer', { reason: 'Synthetic' })).status, 403);
  assert.equal(okay(await get(`/articles/${made.articleId}`, 'viewer')).versions[0].status, 'published');
  // An identity in the request is ignored: there is no way to name a real account.
  const named = okay(await post('/simulate', 'viewer', { query: question, as: 'member', sub: S.publisher.id, userId: S.publisher.id, session: { sub: S.publisher.id, userType: 'admin' }, assume: { environment: 'test' } }));
  assert.deepEqual(named.caller, { as: 'member', role: 'member', signedIn: true, locale: 'en' });
});
