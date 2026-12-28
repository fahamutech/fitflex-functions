// Flexi AI-2C · backend additions for the staff portal: confirmation levels (a name for a set of the six capability
// permissions, not a second authorisation system), the own-language rule for sensitive knowledge, the dashboard,
// library filters, readiness inventory and own-permission reads. Synthetic rows only, on the isolated CI database.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../src/infra/knex-store.mjs';
import { createKnowledgeStore } from '../src/assistant/knowledge/knowledge-store.mjs';
import { createKnowledgeRetrieval } from '../src/assistant/knowledge/knowledge-retrieval.mjs';
import { createKnowledgeAdminService, isSynthetic, TRANSLATION_VIEWS } from '../src/assistant/knowledge/knowledge-admin-service.mjs';
import { KB_PERMISSIONS as P, needsOwnLanguage, SENSITIVE_PRODUCTS } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { PRODUCT_REGISTER, PERMISSIONS, CONFIRMATION_LEVELS, CONFIRMATION_LEVEL_NAMES, REASONS, confirmationOf, confirmationLevelOf, evaluateAvailability, registerSummary } from '../src/assistant/product-availability.mjs';
import { RUNTIME_CONTROL_NAMES } from '../src/assistant/runtime-controls.mjs';
import { assertIsolatedDatabase, wipe } from './support/assistant-ai2b-kb.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = `c${Date.now().toString(36)}`;
const SW = '[SW PENDING NATIVE REVIEW]';
let clock = new Date('2027-01-10T09:00:00Z');
const store = createKnowledgeStore({ db, now: () => clock, knownProducts: Object.keys(PRODUCT_REGISTER), knownControls: RUNTIME_CONTROL_NAMES });
const retrieval = createKnowledgeRetrieval({ db, now: () => clock, only: row => row.articleKey.startsWith(`${run}-`) || row.articleKey.startsWith(`demo-${run}-`) });
const grants = new Map([['syn_c_viewer', [P.VIEW]], ['syn_c_author', [P.AUTHOR]], ['syn_c_translator', [P.TRANSLATE]], ['syn_c_reviewer', [P.REVIEW, P.TRANSLATION_REVIEW]], ['syn_c_reviewer_2', [P.REVIEW, P.TRANSLATION_REVIEW]], ['syn_c_publisher', [P.PUBLISH]], ['syn_c_none', ['gyms', 'users']]]);
const svc = createKnowledgeAdminService({ store, retrieval, db, now: () => clock, readPermissions: async id => grants.get(id) ?? [] });
const u = sub => ({ sub, userType: 'admin' });
const viewer = u('syn_c_viewer'); const author = u('syn_c_author'); const translator = u('syn_c_translator'); const reviewer = u('syn_c_reviewer'); const publisher = u('syn_c_publisher');
const ok = (out, what = '') => { assert.equal(out.error, undefined, `${what} ${JSON.stringify(out)}`); return out; };
let seq = 0;
const word = n => `qz${run}${String(n).replace(/[0-9]/g, d => 'ghijklmnop'[d])}xw`;
const body = (over = {}) => ({
  articleKey: `${run}-a${++seq}`, categoryKey: 'KB-01', audience: 'public', productKey: 'company_info', sourceRef: 'synthetic AI-2C spec source', sourceVerifiedAt: '2027-01-05T00:00:00Z',
  translations: [{ locale: 'en', title: `Synthetic title ${word(seq)}`, question: `What is ${word(seq)}?`, answer: `Synthetic answer ${seq}.`, alternativeQuestions: [], keywords: [] }], ...over,
});
async function published(over = {}, { sw = null } = {}) {
  const b = body(over); const n = seq;
  const made = ok(await svc.create(author, b), 'create');
  ok(await svc.approveWords(reviewer, made.versionId, 'en'), 'approve en');
  if (sw) {
    ok(await svc.saveWords(translator, made.versionId, 'sw', { title: `${SW} title ${word(n)}`, question: `${SW} ${word(n)}?`, answer: `${SW} answer ${n}.`, forNativeReview: true }), 'save sw');
    if (sw === 'approved') ok(await svc.approveWords(reviewer, made.versionId, 'sw'), 'approve sw');
  }
  ok(await svc.act(author, made.versionId, 'submit'), 'submit');
  ok(await svc.act(reviewer, made.versionId, 'approve'), 'approve');
  ok(await svc.act(publisher, made.versionId, 'publish'), 'publish');
  return { ...made, question: `What is ${word(n)}?`, key: b.articleKey };
}
const ask = (b) => svc.simulate(viewer, { ...b, assume: { environment: 'test', ...(b.assume ?? {}) } });
before(() => assertIsolatedDatabase(db));
after(async () => { await wipe(db, run); await wipe(db, `demo-${run}`); });

// ── confirmation levels ──────────────────────────────────────────────────────

test('confirmation levels are names for sets of the six capability permissions, each containing the one before', () => {
  assert.deepEqual(CONFIRMATION_LEVEL_NAMES, ['restricted', 'educational', 'discovery', 'personalised', 'transactional']);
  assert.deepEqual(CONFIRMATION_LEVELS.restricted, []);
  assert.deepEqual(CONFIRMATION_LEVELS.educational, ['explain', 'direct']);
  assert.deepEqual([...CONFIRMATION_LEVELS.transactional].sort(), [...PERMISSIONS].sort());
  for (let i = 1; i < CONFIRMATION_LEVEL_NAMES.length; i += 1) {
    const [lower, higher] = [CONFIRMATION_LEVELS[CONFIRMATION_LEVEL_NAMES[i - 1]], CONFIRMATION_LEVELS[CONFIRMATION_LEVEL_NAMES[i]]];
    assert.ok(lower.every(p => higher.includes(p)) && higher.length > lower.length);
    assert.ok(higher.every(p => PERMISSIONS.includes(p)), 'no permission outside the existing six');
  }
});

test('the shipped register is unchanged: no entry records a level, support is still the only confirmed product, and every decision is what it was', () => {
  const summary = registerSummary();
  assert.equal(summary.length, 25);
  assert.deepEqual(summary.filter(p => p.confirmation === 'confirmed').map(p => p.productKey), ['support']);
  for (const [key, p] of Object.entries(PRODUCT_REGISTER)) {
    assert.equal(p.confirmation?.level, undefined, `${key} records no level`);
    assert.equal(confirmationOf(p).level, null);
  }
  // What an entry amounts to today, for display.
  const level = key => confirmationLevelOf(PRODUCT_REGISTER[key]);
  assert.deepEqual(level('support'), { recorded: null, effective: 'educational', confirmedPermissions: ['explain', 'direct'] });
  assert.equal(level('platform_pass').effective, 'educational', 'unconfirmed: general explanation and directions only');
  assert.deepEqual(level('platform_pass').confirmedPermissions, []);
  assert.equal(level('insurance').effective, 'restricted', 'offers nothing');
});

test('a recorded level limits every permission; it never widens, and everything else can still refuse', () => {
  const all = { classification: 'LIVE', controls: [], permissions: [...PERMISSIONS], personalRoles: ['member'] };
  const member = { sub: 'syn_m', userType: 'member' };
  const at = (level, extra = {}) => ({ syn: { ...all, confirmation: { status: 'confirmed', level, ...extra } } });
  const allowed = (register, session = member, more = {}) => Object.fromEntries(PERMISSIONS.map(p => [p, evaluateAvailability({ productKey: 'syn', permission: p, register, environment: 'test', runtime: {}, session, actionsOn: true, ...more }).allowed]));
  const set = level => Object.entries(allowed(at(level))).filter(([, v]) => v).map(([k]) => k).sort();
  for (const name of CONFIRMATION_LEVEL_NAMES) assert.deepEqual(set(name), [...CONFIRMATION_LEVELS[name]].sort(), name);
  assert.deepEqual(evaluateAvailability({ productKey: 'syn', permission: 'explain', register: at('restricted'), environment: 'test', runtime: {}, session: member }).reasons, [REASONS.BUSINESS_UNCONFIRMED]);
  // An unreadable level is the lowest; a level on an unconfirmed or declined entry grants nothing.
  assert.deepEqual(set('platinum'), []);
  assert.equal(allowed({ syn: { ...all, confirmation: { status: 'unconfirmed', level: 'transactional' } } }).recommend, false);
  assert.ok(Object.values(allowed({ syn: { ...all, confirmation: { status: 'declined', level: 'transactional' } } })).every(v => v === false));
  // It cannot add what the product does not offer, switch on what is off, or stand in for sign-in, role or the actions switch.
  assert.equal(allowed({ syn: { ...all, permissions: ['explain'], confirmation: { status: 'confirmed', level: 'transactional' } } }).recommend, false);
  assert.ok(Object.values(allowed({ syn: { ...all, controls: ['EVENTS_MODULE'], confirmation: { status: 'confirmed', level: 'transactional' } } }, member, { runtime: { EVENTS_MODULE: false } })).every(v => v === false));
  assert.ok(Object.values(allowed({ syn: { ...all, classification: 'DISABLED', confirmation: { status: 'confirmed', level: 'transactional' } } })).every(v => v === false));
  assert.deepEqual([allowed(at('transactional'), null).retrieve_personal, allowed(at('transactional'), { sub: 'v', userType: 'vendor' }).retrieve_personal], [false, false]);
  assert.equal(allowed(at('transactional'), member, { actionsOn: false }).initiate_action, false);
  // With `confirmedFor` as well, both must agree.
  assert.deepEqual(Object.entries(allowed(at('discovery', { confirmedFor: ['explain', 'show', 'initiate_action'] }))).filter(([, v]) => v).map(([k]) => k).sort(), ['explain', 'show']);
  // An entry without a level behaves exactly as before AI-2C.
  assert.deepEqual(allowed({ syn: { ...all } }), { explain: true, recommend: false, show: false, direct: true, retrieve_personal: true, initiate_action: false });
  assert.deepEqual(allowed({ syn: { ...all, confirmation: { status: 'confirmed' } } }), { explain: true, recommend: true, show: true, direct: true, retrieve_personal: true, initiate_action: true });
});

test('a simulation may assume a level for one request, and the register is untouched', async () => {
  const made = await published({ categoryKey: 'KB-04', productKey: 'gym_directory' });
  const before = JSON.stringify(PRODUCT_REGISTER);
  const on = { controls: { GYM_DIRECTORY: true }, products: { gym_directory: { classification: 'LIVE', confirmationLevel: 'educational' } } };
  assert.equal(ok(await ask({ query: made.question })).proposedCustomerResponse.kind, 'not_available');
  assert.equal(ok(await ask({ query: made.question, assume: on })).proposedCustomerResponse.kind, 'answer');
  const restricted = ok(await ask({ query: made.question, assume: { ...on, products: { gym_directory: { classification: 'LIVE', confirmationLevel: 'restricted' } } } }));
  assert.deepEqual([restricted.proposedCustomerResponse.kind, restricted.reasonCodes], ['not_available', [REASONS.BUSINESS_UNCONFIRMED]]);
  assert.equal((await ask({ query: made.question, assume: { products: { gym_directory: { confirmationLevel: 'platinum' } } } })).status, 400);
  assert.equal(JSON.stringify(PRODUCT_REGISTER), before);
  assert.equal(ok(await ask({ query: made.question })).proposedCustomerResponse.kind, 'not_available', 'nothing was remembered');
  // What staff see about the article in question: its source, the product's standing under the assumptions, and each language's progress.
  const assumed = ok(await ask({ query: made.question, assume: on })).subject;
  assert.deepEqual([assumed.articleKey, assumed.productKey, assumed.capability, assumed.sourceRef], [made.key, 'gym_directory', 'explain', 'synthetic AI-2C spec source']);
  assert.deepEqual([assumed.classification, assumed.confirmation, assumed.confirmationLevel, assumed.controls.GYM_DIRECTORY], ['LIVE', 'confirmed', 'educational', true]);
  assert.deepEqual(assumed.languageStatus, { en: 'approved', sw: 'missing' });
  const real = ok(await ask({ query: made.question })).subject;
  assert.deepEqual([real.articleKey, real.confirmation, real.controls.GYM_DIRECTORY], [made.key, 'unconfirmed', false], 'a withheld article is described to staff as it really stands');
  // ... and none of it is in what the customer would be sent.
  assert.doesNotMatch(JSON.stringify(ok(await ask({ query: made.question })).proposedCustomerResponse), /synthetic AI-2C spec source|gym_directory|unconfirmed/);
  assert.equal(ok(await ask({ query: `nothing ${word(987)} matches` })).subject, null);
});

// ── language ─────────────────────────────────────────────────────────────────

test('which knowledge must be shown in the reader\'s own language', () => {
  assert.deepEqual(SENSITIVE_PRODUCTS, ['payments', 'refunds', 'insurance', 'privacy', 'terms', 'partner_plans']);
  for (const categoryKey of ['KB-06', 'KB-15', 'KB-16', 'KB-19', 'KB-20']) assert.equal(needsOwnLanguage({ categoryKey, productKey: 'company_info' }), true, categoryKey);
  for (const productKey of SENSITIVE_PRODUCTS) assert.equal(needsOwnLanguage({ categoryKey: 'KB-01', productKey }), true, productKey);
  assert.equal(needsOwnLanguage({ categoryKey: 'KB-01', productKey: 'company_info', sensitivity: 'commercial' }), true);
  assert.equal(needsOwnLanguage({ categoryKey: 'KB-01', productKey: 'company_info' }), false);
  assert.equal(needsOwnLanguage({ categoryKey: 'KB-18', productKey: 'support', sensitivity: 'public' }), false);
});

test('low-risk knowledge without approved Kiswahili: approved English with a notice. Sensitive knowledge: support, never the English', async () => {
  const low = await published();
  const lowReply = ok(await ask({ query: low.question, locale: 'sw' }));
  assert.deepEqual([lowReply.proposedCustomerResponse.kind, lowReply.proposedCustomerResponse.article.locale, Boolean(lowReply.proposedCustomerResponse.notice)], ['answer', 'en', true]);
  // Sensitive by category (terms), on a product that is otherwise shown: confirmed for this request only.
  const assume = { products: { terms: { classification: 'LIVE', confirmation: 'confirmed' } } };
  const terms = await published({ categoryKey: 'KB-20', productKey: 'terms' });
  assert.equal(ok(await ask({ query: terms.question, locale: 'en', assume })).proposedCustomerResponse.kind, 'answer', 'English reader: the approved English');
  const sw = ok(await ask({ query: terms.question, locale: 'sw', assume }));
  assert.deepEqual([sw.proposedCustomerResponse.kind, sw.proposedCustomerResponse.article, sw.proposedCustomerResponse.options, sw.proposedCustomerResponse.actions], ['handoff', null, [], ['support']]);
  assert.ok(!JSON.stringify(sw.proposedCustomerResponse).includes('Synthetic answer'), 'none of the English text');
  assert.ok(sw.reasonCodes.includes('approved_language_version_required'));
  assert.equal(sw.customerDisplay.eligible, false);
  // By key as well.
  assert.equal(ok(await ask({ key: terms.key, locale: 'sw', assume })).proposedCustomerResponse.kind, 'handoff');
  // Kiswahili written but not yet approved by a native reviewer is not served either.
  const pending = await published({ categoryKey: 'KB-19', productKey: 'privacy' }, { sw: 'pending' });
  const privacy = { products: { privacy: { classification: 'LIVE', confirmation: 'confirmed' } } };
  assert.equal(ok(await ask({ query: pending.question, locale: 'sw', assume: privacy })).proposedCustomerResponse.kind, 'handoff');
  // An approved Kiswahili version is served in Kiswahili.
  const both = await published({ categoryKey: 'KB-19', productKey: 'privacy' }, { sw: 'approved' });
  const served = ok(await ask({ query: both.question, locale: 'sw', assume: privacy }));
  assert.deepEqual([served.proposedCustomerResponse.kind, served.proposedCustomerResponse.article.locale, served.proposedCustomerResponse.notice], ['answer', 'sw', null]);
  // A sensitive article whose product is not on offer keeps its ordinary refusal: the language rule adds no way in.
  const pay = await published({ categoryKey: 'KB-06', productKey: 'payments', sensitivity: 'commercial' });
  for (const locale of ['en', 'sw']) assert.equal(ok(await ask({ query: pay.question, locale })).proposedCustomerResponse.kind, 'not_available', locale);
});

test('an obsolete translation is never served: changing the English of a new version makes the old Kiswahili out of date', async () => {
  const made = await published({}, { sw: 'approved' });
  assert.equal(ok(await ask({ query: made.question, locale: 'sw' })).proposedCustomerResponse.article.locale, 'sw');
  const v2 = ok(await svc.newVersion(author, made.articleId, {}));
  const english = ok(await svc.get(viewer, made.articleId)).versions.find(v => v.id === v2.versionId).translations.find(t => t.locale === 'en');
  ok(await svc.saveWords(author, v2.versionId, 'en', { title: english.title, question: english.question, answer: 'Synthetic answer, changed.', alternativeQuestions: [], keywords: [] }));
  ok(await svc.approveWords(reviewer, v2.versionId, 'en'));
  ok(await svc.act(author, v2.versionId, 'submit')); ok(await svc.act(reviewer, v2.versionId, 'approve')); ok(await svc.act(publisher, v2.versionId, 'publish'));
  const reply = ok(await ask({ query: made.question, locale: 'sw' })).proposedCustomerResponse;
  assert.deepEqual([reply.kind, reply.article.locale, reply.text], ['answer', 'en', 'Synthetic answer, changed.']);
  const listed = ok(await svc.list(viewer, { q: made.key })).articles[0];
  assert.ok(['outdated', 'draft', 'missing'].includes(listed.versions[0].languageStatus.sw), listed.versions[0].languageStatus.sw);
});

// ── the portal's reads ───────────────────────────────────────────────────────

test('own permissions: read from the stored account; nobody has any by default', async () => {
  assert.deepEqual(ok(await svc.me(viewer)).permissions, [P.VIEW]);
  assert.deepEqual(ok(await svc.me(reviewer)).permissions.sort(), [P.REVIEW, P.TRANSLATION_REVIEW].sort());
  for (const who of ['syn_c_none', 'syn_c_unknown']) assert.deepEqual([(await svc.me(u(who))).status, (await svc.me(u(who))).error], [403, 'knowledge_permission_required']);
  assert.equal((await svc.me({})).status, 401);
  for (const call of [svc.overview, svc.readiness]) assert.deepEqual([(await call(u('syn_c_none'))).status, (await call(u('syn_c_none'))).error], [403, 'knowledge_permission_required']);
});

test('library filters are applied on the server', async () => {
  const tag = `${run}-f`;
  const mk = (n, over, opts) => published({ articleKey: `${tag}-${n}`, ...over }, opts);
  await mk('plain', {});
  await mk('swpending', {}, { sw: 'pending' });
  await mk('swapproved', {}, { sw: 'approved' });
  await mk('roles', { audience: 'roles', authorisedRoles: ['gym_operator'], categoryKey: 'KB-07', productKey: 'gym_owner_tools' });
  await mk('commercial', { sensitivity: 'commercial', categoryKey: 'KB-03', productKey: 'platform_pass' });
  await mk('expiring', { expiresAt: new Date(+clock + 10 * 86_400_000).toISOString() });
  ok(await svc.create(author, body({ articleKey: `${tag}-draft` })));
  const keys = async query => ok(await svc.list(viewer, { q: tag, limit: 200, ...query })).articles.map(a => a.articleKey.replace(`${tag}-`, '')).sort();
  assert.equal((await keys({})).length, 7);
  assert.deepEqual(await keys({ state: 'draft' }), ['draft']);
  assert.equal((await keys({ state: 'published' })).length, 6);
  assert.deepEqual(await keys({ locale: 'sw', translation: 'pending_native_review' }), ['swpending']);
  assert.deepEqual(await keys({ locale: 'sw', translation: 'approved' }), ['swapproved']);
  assert.equal((await keys({ locale: 'sw', translation: 'missing' })).length, 5);
  assert.deepEqual(await keys({ locale: 'en', translation: 'draft' }), ['draft']);
  assert.deepEqual(await keys({ translation: 'pending_native_review' }), ['swpending'], 'any language');
  assert.deepEqual(await keys({ audience: 'roles' }), ['roles']);
  assert.deepEqual(await keys({ sensitivity: 'commercial' }), ['commercial']);
  assert.deepEqual(await keys({ sensitive: 'true' }), ['commercial']);
  assert.equal((await keys({ sensitive: 'false' })).length, 6);
  assert.deepEqual(await keys({ expiringWithinDays: 30 }), ['expiring']);
  assert.deepEqual(await keys({ expiringWithinDays: 5 }), []);
  assert.deepEqual(await keys({ synthetic: 'false' }), []);
  for (const bad of [{ state: 'live' }, { audience: 'everyone' }, { sensitivity: 'secret' }, { locale: 'fr' }, { translation: 'done' }, { expiringWithinDays: 'soon' }, { expiringWithinDays: -1 }, { sensitive: 'maybe' }]) {
    assert.equal((await svc.list(viewer, bad)).status, 400, JSON.stringify(bad));
  }
  const row = ok(await svc.list(viewer, { q: `${tag}-swapproved` })).articles[0];
  assert.deepEqual([row.state, row.synthetic, row.ownLanguageOnly, row.versions[0].languageStatus], ['published', true, false, { en: 'approved', sw: 'approved' }]);
  assert.ok(row.inForceVersionId && row.title.startsWith('Synthetic title'));
  assert.equal(row.versions[0].searchText, undefined, 'the search text is not sent');
  assert.deepEqual(TRANSLATION_VIEWS, ['missing', 'draft', 'pending_native_review', 'approved', 'outdated']);
});

test('the dashboard counts what is stored, keeps synthetic records apart, and invents nothing', async () => {
  assert.equal(isSynthetic({ articleKey: 'demo-what-is-fitflex' }), true);
  assert.equal(isSynthetic({ articleKey: 'what-is-fitflex', sourceRef: 'Synthetic demonstration' }), true);
  assert.equal(isSynthetic({ articleKey: 'what-is-fitflex', sourceRef: 'canon/00-master-brain' }), false);
  const before = ok(await svc.overview(viewer));
  const made = ok(await svc.create(author, body({ articleKey: `demo-${run}-one`, expiresAt: null })));
  const real = ok(await svc.create(author, body({ articleKey: `${run}-real-one`, sourceRef: 'Operations handbook (spec stand-in)' })));
  const after = ok(await svc.overview(viewer));
  assert.equal(after.synthetic.articles, before.synthetic.articles + 1);
  assert.equal(after.knowledge.articles, before.knowledge.articles + 1);
  assert.equal(after.knowledge.byState.draft, before.knowledge.byState.draft + 1);
  assert.deepEqual(Object.keys(after.knowledge.byState).sort(), ['approved', 'archived', 'changes_requested', 'draft', 'expired', 'pending_review', 'published', 'scheduled', 'suspended', 'withdrawn']);
  assert.equal(after.byCategory.length, 20);
  assert.equal(after.byCategory.reduce((n, c) => n + c.planned, 0), 100);
  assert.deepEqual(after.products, { total: 25, confirmed: 1, awaitingConfirmation: 24, declined: 0 });
  // AI-2D2 §3: five of the first plan's 36 ready questions were returned to blocked by the owner. With no real article
  // stored, the other 31 are awaiting drafting; each planned question is in exactly one place. AI-2D3: the owner's
  // Wave 1 directions released 12 more for drafting, so 43 await drafting here and 57 stay blocked.
  assert.deepEqual(after.planning, { planned: 100, drafted: 0, awaitingDrafting: 43, blocked: 57, originallyReady: 36, returnedToBlocked: 5, releasedForDrafting: 12, written: 0, readyToDraft: 43, inForce: 0 }, 'synthetic records never count as written planned questions');
  assert.equal(after.planning.drafted + after.planning.awaitingDrafting + after.planning.blocked, after.planning.planned);
  assert.equal(typeof after.knowledge.englishApproved, 'number'); assert.equal(typeof after.knowledge.kiswahiliApproved, 'number');
  assert.ok(after.knowledge.englishApproved <= after.knowledge.articles && after.synthetic.englishApproved <= after.synthetic.articles);
  // The full activity list: paged, newest first, refused without a knowledge permission, and it writes nothing.
  const eventsBefore = Number((await db('AssistantArticleEvent').count({ c: '*' }))[0].c);
  const page = ok(await svc.activity(viewer, { limit: 2, offset: 0 }));
  assert.equal(page.total, eventsBefore); assert.ok(page.events.length <= 2); assert.equal(page.limit, 2);
  if (page.events.length === 2) assert.ok(+new Date(page.events[0].at) >= +new Date(page.events[1].at));
  const next = ok(await svc.activity(viewer, { limit: 2, offset: 2 }));
  assert.ok(next.events.every(e => !page.events.some(x => x.at === e.at && x.action === e.action && x.versionId === e.versionId && x.articleId === e.articleId) || eventsBefore < 3));
  assert.equal(ok(await svc.activity(viewer, { limit: 9999 })).limit, 200);
  assert.deepEqual([(await svc.activity(u('syn_c_none'))).status, (await svc.activity(u('syn_c_none'))).error], [403, 'knowledge_permission_required']);
  assert.equal(Number((await db('AssistantArticleEvent').count({ c: '*' }))[0].c), eventsBefore);
  assert.deepEqual(after.usage, { available: false, reason: 'not_collected_customer_assistant_is_off' });
  assert.ok(after.recentActivity.length > 0 && after.recentActivity.length <= 15);
  assert.ok(after.recentActivity.some(e => e.articleKey === `${run}-real-one` && e.action === 'created'));
  assert.ok(after.upcomingExpirations.every(e => +new Date(e.expiresAt) >= +clock));
  assert.doesNotMatch(JSON.stringify(after), /password|"token"|phoneNumber|"email"/i);
  assert.ok(made.articleId && real.articleId);
});

test('readiness: the planning inventory, generated from the document, separate from knowledge records', async () => {
  const r = ok(await svc.readiness(viewer));
  assert.equal(r.isPlanningData, true);
  assert.deepEqual([r.totals.planned, r.totals.drafted, r.totals.awaitingDrafting, r.totals.blocked, r.totals.originallyReady, r.totals.returnedToBlocked], [100, 0, 43, 57, 36, 5]);
  assert.equal(r.items.length, 100);
  assert.equal(new Set(r.items.map(i => i.articleKey)).size, 100);
  assert.equal(r.totals.missingDecision, r.items.filter(i => i.missingDecision).length);
  assert.ok(r.totals.missingSource > 0 && r.totals.missingSource < 100);
  assert.equal(Object.values(r.byCategory).reduce((a, b) => a + b, 0), 100);
  assert.equal(Object.values(r.byOwner).reduce((a, b) => a + b, 0), 100);
  for (const i of r.items) { assert.ok(i.question && i.categoryName && i.businessOwner && ['ready_to_draft', 'blocked'].includes(i.readiness), i.articleKey); assert.equal(i.answer, undefined, 'no answers in planning data'); }
  // Reading it creates no article.
  const none = await db('AssistantArticle').whereIn('articleKey', r.items.map(i => i.articleKey)).count({ c: '*' }).first();
  assert.equal(Number(none.c), r.totals.written);
  // The generated files match the documents they come from.
  execFileSync('node', [path.join(root, 'src', 'assistant', 'planning', 'build-planning-data.mjs'), '--check'], { stdio: 'pipe' });
});

test('the product view: 25 areas, read-only, with level, owner and outstanding decision, and nothing that changes a setting', async () => {
  const out = ok(await svc.products(viewer));
  assert.equal(out.readOnly, true);
  assert.equal(out.products.length, 25);
  for (const p of out.products) {
    for (const k of ['productKey', 'name', 'classification', 'confirmation', 'confirmationLevel', 'controls', 'controlsNow', 'permissions', 'guestDecisions', 'authoritativeService', 'proposedOwner', 'decisionRequired']) assert.ok(k in p, `${p.productKey}.${k}`);
    assert.ok(p.name && p.proposedOwner, p.productKey);
    assert.ok(CONFIRMATION_LEVEL_NAMES.includes(p.confirmationLevel.effective));
  }
  assert.deepEqual(out.products.find(p => p.productKey === 'payments').controlsNow, { AZAMPAY_PAYMENTS: false, AZAMPAY_LIVE_COLLECTION: false });
  const names = Object.keys(svc);
  assert.ok(!names.some(n => /confirm|setProduct|updateProduct|setControl|setFlag|activate/i.test(n)), names.join(','));
  const history = ok(await svc.history(viewer, (await published()).articleId));
  assert.ok(history.actors && typeof history.actors === 'object');
});
