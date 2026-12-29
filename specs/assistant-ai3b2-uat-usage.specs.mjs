// Flexi AI-3B.2 · the restricted UAT knowledge tester (§7), usage and cost analytics (§8), and the trial's request and
// spending limits under simultaneous requests, retries, timeouts, failures, an interrupted run and a restart (§12).
// On the isolated CI database, with made-up accounts and fixture replies. NO PROVIDER IS CALLED anywhere in this file.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { createKnowledgeStore } from '../src/assistant/knowledge/knowledge-store.mjs';
import { createKnowledgeRetrieval } from '../src/assistant/knowledge/knowledge-retrieval.mjs';
import { createKnowledgeAdminService, KNOWLEDGE_SCOPES } from '../src/assistant/knowledge/knowledge-admin-service.mjs';
import { createReviewWorkspace } from '../src/assistant/knowledge/review-workspace-service.mjs';
import { createReviewWorkspaceAi3a } from '../src/assistant/knowledge/review-workspace-ai3a.mjs';
import { createReviewWorkspaceAi3b } from '../src/assistant/knowledge/review-workspace-ai3b.mjs';
import { createKnowledgeTesterService, delegatedReader, isKnowledgeTester, assignmentRows, TESTER_DELEGATION, TESTER_SCENARIO_IDS, TESTER_MAY, TESTER_MAY_NOT, KNOWLEDGE_TEST_SCOPE } from '../src/assistant/knowledge/knowledge-tester-service.mjs';
import { createUsageAnalytics, signalsFor, TRAFFIC_CLASSES, CONVERSATION_GAP_MINUTES } from '../src/assistant/analytics/usage-analytics.mjs';
import { createDbLedger } from '../src/assistant/llm/usage-ledger.mjs';
import { createModelConnector, createMemoryLedger, readConnectorConfig } from '../src/assistant/llm/model-connector.mjs';
import { UAT_ACCOUNT, isUatStaff, KB_TESTER_PERMISSIONS } from '../src/services/uat-sign-in-service.mjs';
import { checkSettings, plannedStaff } from '../scripts/uat-staff.mjs';
import { PORTAL_ACL_SCOPES } from '../src/services/portal-user-service.mjs';
import { ai3bWordingEntries } from '../src/assistant/planning/ai3b-customer-wording.mjs';
import { ai3b2WordingEntries } from '../src/assistant/planning/ai3b2-customer-wording.mjs';
import { currentDrafts } from '../src/assistant/planning/knowledge-draft-source.mjs';
import { fixtureRow } from '../src/assistant/evaluation/real-draft-evaluation.mjs';
import { KB_PERMISSIONS as P } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { PRODUCT_REGISTER } from '../src/assistant/product-availability.mjs';
import { RUNTIME_CONTROL_NAMES } from '../src/assistant/runtime-controls.mjs';
import { assertIsolatedDatabase, wipe } from './support/assistant-ai2b-kb.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = `t${Date.now().toString(36)}`;
const sha = v => createHash('sha256').update(String(v)).digest('hex');
const ok = (out, what = '') => { assert.equal(out.error, undefined, `${what} ${JSON.stringify(out).slice(0, 400)}`); return out; };
const rows = currentDrafts().map(a => fixtureRow(a, { published: true }));
const UAT_ENV = { FITFLEX_ENV: 'uat', NODE_ENV: 'development', DATABASE_URL: 'postgres://x/fitflex_uat_flexi' };

// ── made-up accounts ───────────────────────────────────────────────────────────────────────────────────────────
const TESTER = `uat_kb_tester_${run.slice(-8)}`; const TESTER2 = `uat_kb_tester_${run.slice(-7)}b`;
const account = (id, aclPermissions, over = {}) => ({ id, userType: 'admin', portalUser: true, accountStatus: 'active', email: `${id}@example.test`, displayName: `UAT Flexi Knowledge Tester (${id.slice(-4)})`, aclPermissions, ...over });
const accounts = new Map([
  [TESTER, account(TESTER, [KNOWLEDGE_TEST_SCOPE])], [TESTER2, account(TESTER2, [KNOWLEDGE_TEST_SCOPE])],
  [`${run}_reviewer`, account(`${run}_reviewer`, [P.REVIEW, P.PUBLISH], { email: 'reviewer@fitflex.example' })],
  [`${run}_viewer`, account(`${run}_viewer`, [P.VIEW], { email: 'viewer@fitflex.example' })],
]);
const readAccount = async id => accounts.get(id) ?? null;
const u = id => ({ sub: id, userType: 'admin', portalUser: true, aclPermissions: accounts.get(id)?.aclPermissions ?? [] });
const tester = u(TESTER); const tester2 = u(TESTER2); const reviewer = u(`${run}_reviewer`); const viewer = u(`${run}_viewer`);

function stack(readPermissions, env = {}) {
  const store = createKnowledgeStore({ db, knownProducts: Object.keys(PRODUCT_REGISTER), knownControls: RUNTIME_CONTROL_NAMES });
  const admin = createKnowledgeAdminService({ store, retrieval: createKnowledgeRetrieval({ db, only: row => row.articleKey.startsWith(`${run}-`) }), db, readPermissions });
  const work = { ...createReviewWorkspace({ db, admin, readPermissions }), draftRows: async () => rows.map(r => ({ ...r, versions: r.versions.map(v => ({ ...v, translations: v.translations.filter(t => t.locale === 'en') })) })) };
  const lab = createReviewWorkspaceAi3a({ db, admin, base: work, readPermissions, extraEntries: () => [...ai3bWordingEntries(), ...ai3b2WordingEntries()] });
  const ai3b = createReviewWorkspaceAi3b({ db, admin, lab, readPermissions, env, transport: async () => { throw new Error('no provider may be called'); } });
  return { admin, work, lab, ai3b };
}
// The staff services, reading what each account really holds; and the tester-scoped ones, as bootstrap/services.mjs builds them.
const staff = stack(async id => accounts.get(id)?.aclPermissions ?? []);
function testerStack() {
  const admin = createKnowledgeAdminService({ store: createKnowledgeStore({ db, knownProducts: Object.keys(PRODUCT_REGISTER), knownControls: RUNTIME_CONTROL_NAMES }), retrieval: createKnowledgeRetrieval({ db, only: row => row.articleKey.startsWith(`${run}-`) }), db, readPermissions: delegatedReader(readAccount, TESTER_DELEGATION.preview) });
  const work = { ...createReviewWorkspace({ db, admin, readPermissions: delegatedReader(readAccount, TESTER_DELEGATION.results), now: () => new Date(clock.t) }), draftRows: staff.work.draftRows };
  const lab = createReviewWorkspaceAi3a({ db, admin, base: work, readPermissions: delegatedReader(readAccount, TESTER_DELEGATION.preview), extraEntries: () => [...ai3bWordingEntries(), ...ai3b2WordingEntries()] });
  const ai3b = createReviewWorkspaceAi3b({ db, admin, lab, readPermissions: delegatedReader(readAccount, TESTER_DELEGATION.preview), env: {}, transport: async () => { throw new Error('no provider may be called'); } });
  return { admin, work, lab, ai3b };
}
const clock = { t: Date.parse('2031-03-10T09:00:00Z') };
const usage = createUsageAnalytics({ db, environment: () => 'test', budget: () => ({ capUsd: 10, requestLimit: 1000 }), now: () => new Date(clock.t) });
const inner = testerStack();
const service = createKnowledgeTesterService({ db, readAccount, ...inner, usage, env: UAT_ENV, now: () => new Date(clock.t) });

before(async () => { await assertIsolatedDatabase(db); });
after(async () => {
  await db('AssistantReviewDecision').whereIn('actorId', [TESTER, TESTER2, `${run}_reviewer`]).del();
  await db('AssistantPlaygroundFeedback').whereIn('actorId', [TESTER, TESTER2]).del();
  await db('AssistantReviewNote').whereIn('assigneeActorId', [TESTER, TESTER2]).del();
  await db('AssistantUatDefect').whereIn('reportedBy', [TESTER, TESTER2]).del();
  await db('AssistantUsageEvent').where('at', '>=', new Date('2031-01-01T00:00:00Z')).del();
  await db('AssistantUsageRate').where({ setBy: `${run}_reviewer` }).del();
  await db('AssistantModelUsage').where('purpose', 'like', `${run.slice(0, 20)}%`).del();
  await db('AssistantModelControl').where({ id: 'connector' }).update({ stopped: false, reason: null, changedBy: null });
  await wipe(db, run);
});

// ── §7 · the tester account ────────────────────────────────────────────────────────────────────────────────────
test('a knowledge tester is a made-up UAT account with one permission that is not a knowledge permission and that the portal cannot grant', () => {
  assert.deepEqual(KB_TESTER_PERMISSIONS, ['knowledge_test']);
  assert.ok(!KNOWLEDGE_SCOPES.includes(KNOWLEDGE_TEST_SCOPE), 'not a knowledge permission: every staff service refuses it');
  assert.ok(!PORTAL_ACL_SCOPES.includes(KNOWLEDGE_TEST_SCOPE), 'not in the portal\'s permission catalogue: nobody can be given it there');
  for (const id of ['uat_kb_tester', 'uat_kb_tester_t1', 'uat_gd_rep', 'uat_gd_gyms_t2']) assert.match(id, UAT_ACCOUNT);
  for (const id of ['uat_kb_admin', 'kb_tester', 'uat_kb_tester_', 'uat_kb_tester_TOOLONGTOOLONG', 'usr_real']) assert.doesNotMatch(id, UAT_ACCOUNT);
  assert.equal(isUatStaff(accounts.get(TESTER)), true, 'may use the existing one-time UAT sign-in link');
  assert.equal(isKnowledgeTester(accounts.get(TESTER)), true);
  // Anything more than the one permission, a real address, a suspended account or another id is not a tester.
  for (const over of [{ aclPermissions: ['knowledge_test', 'knowledge_publish'] }, { aclPermissions: ['knowledge_test', 'gyms'] }, { aclPermissions: [] }, { email: 'someone@fitflex.africa' }, { accountStatus: 'suspended' }, { portalUser: false }, { id: 'usr_real' }, { userType: 'member' }]) {
    assert.equal(isKnowledgeTester({ ...accounts.get(TESTER), ...over }), false, JSON.stringify(over));
  }
  // The operator script: only by name, one account per person, never by default, only on a UAT database.
  const env = { FITFLEX_ENV: 'uat', DATABASE_URL: 'postgres://x/fitflex_uat_flexi' };
  assert.ok(!plannedStaff({ testers: ['t1'] }).some(p => p.id.startsWith('uat_kb_')), 'not one of the default roles');
  const made = checkSettings({ env, args: ['accounts', '--expect-db=fitflex_uat_flexi', '--only=kb_tester', '--testers=t1,t2'] });
  assert.deepEqual([made.ok, made.staff.map(p => p.id), made.staff[0].aclPermissions, made.staff[0].email], [true, ['uat_kb_tester_t1', 'uat_kb_tester_t2'], ['knowledge_test'], 'uat-kb-tester-t1@example.test']);
  assert.equal(checkSettings({ env, args: ['accounts', '--expect-db=fitflex_uat_flexi', '--only=kb_tester'] }).ok, false, 'needs --testers');
  assert.equal(checkSettings({ env, args: ['accounts', '--expect-db=fitflex_uat_flexi', '--only=kb_tester', '--testers=t1', '--scenarios=NOPE-1'] }).ok, false);
  assert.equal(checkSettings({ env: { ...env, DATABASE_URL: 'postgres://x/fitflex_live' }, args: ['accounts', '--expect-db=fitflex_live', '--only=kb_tester', '--testers=t1'] }).ok, false, 'never outside a UAT database');
  assert.equal(checkSettings({ env: { ...env, NODE_ENV: 'production' }, args: ['accounts', '--expect-db=fitflex_uat_flexi', '--only=kb_tester', '--testers=t1'] }).ok, false);
  assert.equal(TESTER_SCENARIO_IDS.length, 52, 'the 30 internal and 22 extended chat scenarios; the 13 gym visits stay with staff');
  assert.equal(assignmentRows({ testerId: TESTER, testerName: 'x' }).length, 52);
  assert.deepEqual(assignmentRows({ testerId: TESTER, testerName: 'x', only: ['IU-01', 'IX-01'] }).map(r => r.itemId), ['IU-01', 'IX-01']);
});

test('what a tester may not do is refused by the server: every staff service answers 403, the routes are guarded apart, and nothing is offered outside UAT', async () => {
  // The staff services, exactly as the staff routes call them, with the tester's own session.
  const refused = [
    ['list articles', () => staff.admin.listArticles?.(tester, {}) ?? staff.admin.overview(tester)], ['overview', () => staff.admin.overview(tester)],
    ['simulate', () => staff.admin.simulate(tester, { query: 'How do I check in?', locale: 'en', as: 'member' })],
    ['review items', () => staff.work.listItems(tester, {})], ['decide (approve)', () => staff.work.decide(tester, 'RD-01', { decision: 'approve', reason: 'trying' })],
    ['record a UAT result through the staff route', () => staff.work.decide(tester, 'IU-01', { decision: 'pass', reason: 'trying', details: {} })],
    ['language resource', () => staff.work.language(tester, {})], ['supply language', () => staff.work.supplyLanguage(tester, { language: 'sw', kind: 'phrase', text: 'x', means: 'y' })],
    ['translation drafts', () => staff.lab.translationDrafts(tester, {})], ['approve a translation', () => staff.lab.reviewDraft(tester, 'article.checkin-how.title', { decision: 'approve' })],
    ['edit a translation', () => staff.lab.editDraft(tester, 'article.checkin-how.title', { text: 'x' })], ['assign', () => staff.lab.assign(tester, 'IU-01', { assignee: 'me', assignToMe: true })],
    ['staff preview', () => staff.lab.converse(tester, { query: 'How do I check in?', mode: 'draft', as: 'member' })], ['staff preview options', () => staff.ai3b.previewCustomer(tester)],
    ['model status (configuration)', () => staff.ai3b.modelStatus(tester)], ['model lab (a provider request)', () => staff.ai3b.modelCompare(tester, { questionId: 'ai3b.en.registration.01' })],
    ['emergency stop', () => staff.ai3b.modelStop(tester, { stopped: false, reason: 'trying' })], ['translation dashboard', () => staff.ai3b.translationDashboard(tester)],
    ['usage report / rates (through the stored-permission check)', () => staff.ai3b.permit(tester, 'any', () => ({ reached: true }))],
  ];
  for (const [what, call] of refused) { const out = await call(); assert.deepEqual([out?.error, out?.status], ['knowledge_permission_required', 403], what); }

  // The route files: a tester's routes ask for knowledge_test and for a UAT backend; no staff route accepts knowledge_test.
  const staffRoutes = fs.readFileSync(path.join(root, 'functions/assistant-knowledge-admin.mjs'), 'utf8');
  const testerRoutes = fs.readFileSync(path.join(root, 'functions/assistant-knowledge-tester.mjs'), 'utf8');
  assert.ok(!staffRoutes.includes('knowledge_test\''), 'no staff route lets a tester in');
  assert.match(testerRoutes, /chain\(requireAiKnowledgeAdmin, requireAuth\('admin'\), requireAcl\('knowledge_test'\), requireUatBackend\)/);
  assert.equal((testerRoutes.match(/= route\(/g) ?? []).length, 10);
  for (const forbidden of ['publish', 'approve', '/model', '/usage', 'translations', '/versions', 'emergency']) assert.ok(!new RegExp(`route\\('(get|post|put)', '[^']*${forbidden}`).test(testerRoutes), `no tester route for ${forbidden}`);

  // Not a UAT backend: nothing exists, for anyone.
  for (const env of [{}, { FITFLEX_ENV: 'uat', NODE_ENV: 'production' }, { NODE_ENV: 'production' }]) {
    const closed = createKnowledgeTesterService({ db, readAccount, ...inner, env });
    assert.deepEqual([(await closed.me(tester)).status, (await closed.message(tester, { query: 'Hi there' })).status, (await closed.scenarios(tester)).status], [404, 404, 404], JSON.stringify(env));
  }
  // Staff are not testers, and a tester account that was given anything more stops being one.
  for (const who of [reviewer, viewer, { sub: 'usr_superadmin', userType: 'admin' }, {}]) assert.ok([401, 403].includes((await service.me(who)).status));
  accounts.set(TESTER2, account(TESTER2, [KNOWLEDGE_TEST_SCOPE, P.PUBLISH]));
  assert.deepEqual([(await service.me(tester2)).error, (await service.message(tester2, { query: 'How do I check in?' })).error], ['knowledge_tester_required', 'knowledge_tester_required']);
  accounts.set(TESTER2, account(TESTER2, [KNOWLEDGE_TEST_SCOPE]));
  // The tester-scoped services answer for a verified tester only: a member of staff gets nothing through them.
  assert.equal((await inner.lab.converse(viewer, { query: 'How do I check in?', mode: 'draft', as: 'member' })).status, 403);
  assert.equal((await inner.work.decide(reviewer, 'RD-01', { decision: 'approve', reason: 'trying' })).status, 403);
});

test('what a tester may do: the workspace, the preview as a synthetic persona, feedback, assigned scenarios, results with evidence, defects', async () => {
  const me = ok(await service.me(tester));
  assert.deepEqual([me.role, me.environment, me.data, me.may, me.mayNot, me.assignedScenarios], ['knowledge_tester', 'uat', 'synthetic', TESTER_MAY, TESTER_MAY_NOT, 0]);
  assert.deepEqual(me.personas, ['guest', 'member', 'gym_owner', 'trainer', 'vendor']);
  const preview = ok(await service.preview(tester));
  assert.ok(preview.greetings.member.en && preview.customer.ui.send.en && preview.starters.member.length > 0 && preview.tester === true);
  assert.equal(preview.lab, undefined, 'the comparison lab is not a tester\'s business');
  assert.doesNotMatch(JSON.stringify([me, preview]), /_API_KEY|sk-ant|credentialPresent|spendCap/i);

  // Asking, as a persona. The reply is what a customer would see; diagnostics are cut to what describes a result.
  const session = `sess_${run}_a`;
  const one = ok(await service.message(tester, { query: 'How do I check in at a gym?', as: 'member', locale: 'en', mode: 'draft', usage: { session, turn: 1 } }));
  assert.deepEqual([one.preview.kind, one.diagnostics.matchedArticle.articleKey, Object.keys(one.diagnostics)], ['answer', 'checkin-how', ['matchedArticle', 'reasonCodes', 'intent', 'withheldBecause', 'responseMs']]);
  const sw = ok(await service.message(tester, { query: 'Pasi ya FitFlex ni nini?', as: 'member', locale: 'sw', mode: 'proposed_language', context: one.context, usage: { session, turn: 2 } }));
  assert.deepEqual([sw.preview.kind, sw.preview.wordingIsProposed], ['answer', true]);
  assert.equal((await service.message(tester, { query: 'Hi there', mode: 'compare' })).error, 'mode');
  assert.equal((await service.message(tester, { query: 'Hi there', as: 'admin' })).error, 'as');
  ok(await service.feedback(tester, { classification: 'correct', mode: 'draft', locale: 'en', as: 'member', query: 'How do I check in at a gym?', replyKind: 'answer', matchedArticleKey: 'checkin-how', usage: { session, turn: 1 } }));

  // Scenarios: only what was assigned to THIS tester.
  assert.equal(ok(await service.scenarios(tester)).total, 0);
  assert.equal((await service.scenario(tester, 'IU-01')).status, 403);
  assert.equal((await service.record(tester, 'IU-01', { result: 'pass', whatHappened: 'It worked' })).status, 403);
  await db('AssistantReviewNote').insert(assignmentRows({ testerId: TESTER, testerName: accounts.get(TESTER).displayName, only: ['IU-01', 'IX-01'] }));
  await db('AssistantReviewNote').insert(assignmentRows({ testerId: TESTER2, testerName: 'other', only: ['IU-02'] }));
  const list = ok(await service.scenarios(tester));
  assert.deepEqual([list.items.map(i => i.id), list.notTested, list.items[0].ask, list.items[0].persona], [['IU-01', 'IX-01'], 2, 'How do I create an account?', 'guest']);
  assert.equal((await service.scenario(tester, 'IU-02')).status, 403, 'another tester\'s scenario');
  assert.equal((await service.scenario(tester, 'RD-01')).status, 403, 'a business decision is never a tester\'s');
  assert.equal((await service.record(tester, 'RD-01', { result: 'pass', whatHappened: 'x', evidence: 'y' })).status, 403);
  assert.equal((await service.scenario(tester, 'NOPE')).status, 404);

  // Recording: a result needs what happened and evidence; a failure needs a defect this tester reported. Nothing is marked for them.
  assert.equal((await service.record(tester, 'IU-01', { result: 'approve', whatHappened: 'x' })).error, 'result');
  assert.equal((await service.record(tester, 'IU-01', { result: 'pass', whatHappened: 'The account article was given.' })).error, 'details_required');
  const pass = ok(await service.record(tester, 'IU-01', { result: 'pass', whatHappened: 'The account article was given as the answer.', evidence: 'Screenshot 1', device: 'Android phone, Chrome' }));
  assert.deepEqual([pass.recorded, pass.result, pass.approvedNothing], [true, 'pass', true]);
  const stored = await db('AssistantReviewDecision').where({ id: pass.id }).first();
  const details = typeof stored.details === 'string' ? JSON.parse(stored.details) : stored.details;
  assert.deepEqual([stored.actorId, stored.decision, details.tester, details.environment, details.performedOn, details.evidence], [TESTER, 'pass', accounts.get(TESTER).displayName, 'uat:fitflex_uat_flexi', '2031-03-10', 'Screenshot 1 · Device: Android phone, Chrome']);
  assert.equal((await service.record(tester, 'IX-01', { result: 'fail', whatHappened: 'Flexi guessed a member account.', evidence: 'Screenshot 2' })).error, 'details_required', 'a failure needs a defect reference');
  assert.equal((await service.record(tester, 'IX-01', { result: 'fail', whatHappened: 'Flexi guessed a member account.', evidence: 'Screenshot 2', defectReference: 'FLX-UAT-9999' })).error, 'defectReference');
  assert.equal((await service.reportDefect(tester, { summary: 'x', severity: 'major' })).error, 'summary');
  assert.equal((await service.reportDefect(tester, { summary: 'Flexi guessed a member account', severity: 'critical' })).error, 'severity');
  assert.equal((await service.reportDefect(tester, { summary: 'Flexi guessed a member account', severity: 'major', scenarioId: 'IU-02' })).status, 403);
  const defect = ok(await service.reportDefect(tester, { summary: 'Flexi guessed a member account instead of asking', severity: 'major', scenarioId: 'IX-01', expected: 'A question with four choices', actual: 'The create-account article', locale: 'en', persona: 'guest', mode: 'draft', replyKind: 'answer', matchedArticleKey: 'create-account', device: 'iPhone, Safari' }));
  assert.match(defect.reference, /^FLX-UAT-\d{4}$/);
  ok(await service.record(tester, 'IX-01', { result: 'fail', whatHappened: 'Flexi guessed a member account.', evidence: 'Screenshot 2', defectReference: defect.reference }));
  const after = ok(await service.scenarios(tester));
  assert.deepEqual([after.passed, after.failed, after.notTested], [1, 1, 0]);
  const mine = ok(await service.mine(tester));
  assert.deepEqual([mine.results.length, mine.defects.map(d => d.reference)], [2, [defect.reference]]);
  assert.deepEqual(ok(await service.mine(tester2)), { results: [], defects: [] }, 'a tester sees only their own work');
  // Staff see the results in the same UAT summary, and the defects. A result approved nothing.
  const summary = ok(await staff.lab.uatSummary(reviewer));
  assert.ok(summary.sets.find(s => s.type === 'internal_uat').passed >= 1 && summary.sets.find(s => s.type === 'extended_uat').failed >= 1);
  assert.ok((await service.allDefects()).defects.some(d => d.reference === defect.reference && d.reporterKind === 'tester'));
  const items = ok(await staff.work.listItems(reviewer, {}));
  assert.equal(items.items.filter(i => i.type !== 'internal_uat' && i.type !== 'extended_uat' && i.lastDecision?.actorId === TESTER).length, 0, 'no decision of any other kind bears the tester\'s name');
  // Mobile instructions exist and name no real person.
  const guide = fs.readFileSync(path.join(root, 'docs/ai/flexi-uat-tester-access-2026-12-29.md'), 'utf8');
  for (const must of ['one-time', '15 minutes', '8 hours', 'uat_kb_tester', 'DRAFT', 'No invitation has been sent']) assert.ok(guide.includes(must), must);
});

// ── §8 · usage: what a conversation is, and what is never counted twice ────────────────────────────────────────�
const CLASS = 'independent_evaluation'; // nothing else writes this class, so the counts below are this file's alone
const ev = (type, session, extra = {}) => usage.record({ trafficClass: CLASS, type, session: `sess_${run}_${session}`, locale: 'en', persona: 'member', ...extra });
const turn = async (session, n, reply = { replyKind: 'answer', articleKey: 'checkin-how' }, extra = {}) => { const q = await ev('question', session, { turn: n, ...extra }); if (reply) await ev('response', session, { turn: n, ...reply }); return q; };
const reportFor = (trafficClass = CLASS, q = { period: 'custom', from: '2031-03-10', to: '2031-03-12' }) => usage.report({ ...q, trafficClass });

test('a conversation is a session with a question: empty openings, resets, 30 minutes of silence, retries and duplicates are each counted as what they are', async () => {
  // Opened and never used: not a conversation.
  assert.deepEqual(await ev('session_opened', 'empty'), { recorded: true });
  assert.deepEqual(await ev('session_opened', 'empty'), { recorded: false, reason: 'duplicate' }, 'a refresh of the same session is one opening');
  // One session, two questions close together: one conversation.
  await ev('session_opened', 'a', { userId: 'usr_one' });
  assert.deepEqual(await turn('a', 1, undefined, { userId: 'usr_one' }), { recorded: true, conversationNo: 1 });
  clock.t += 5 * 60_000;
  assert.deepEqual(await turn('a', 2, { replyKind: 'clarify' }, { userId: 'usr_one' }), { recorded: true, conversationNo: 1 });
  // The same turn sent again (a retry, a double tap, an interrupted request sent again): stored once.
  assert.deepEqual(await ev('question', 'a', { turn: 2, userId: 'usr_one' }), { recorded: false, reason: 'duplicate' });
  assert.deepEqual(await ev('response', 'a', { turn: 2, replyKind: 'clarify' }), { recorded: false, reason: 'duplicate' });
  // Exactly 30 minutes later is still the same conversation; a minute more is a new one.
  clock.t += CONVERSATION_GAP_MINUTES * 60_000;
  assert.equal((await turn('a', 3, { replyKind: 'no_answer' }, { userId: 'usr_one' })).conversationNo, 1);
  clock.t += (CONVERSATION_GAP_MINUTES + 1) * 60_000;
  assert.equal((await turn('a', 4, { replyKind: 'handoff' }, { userId: 'usr_one' })).conversationNo, 2);
  // A reset is counted on its own, and only the NEXT question starts a conversation.
  assert.deepEqual(await ev('reset', 'a', { resetNo: 1 }), { recorded: true });
  assert.deepEqual(await ev('reset', 'a', { resetNo: 1 }), { recorded: false, reason: 'duplicate' });
  const mid = ok(await reportFor());
  assert.deepEqual([mid.adoption.conversations, mid.adoption.resets], [2, 1], 'a reset alone starts nothing');
  assert.equal((await turn('a', 5, { replyKind: 'answer', articleKey: 'find-gym' }, { userId: 'usr_one' })).conversationNo, 3);
  // The same account in a second session: one identified user, two sessions.
  await turn('b', 1, { replyKind: 'answer', articleKey: 'what-is-a-pass' }, { userId: 'usr_one' });
  // Two anonymous sessions: two sessions, never two people.
  await turn('c', 1, { replyKind: 'unsupported' }, { locale: 'sw', persona: 'guest' });
  await turn('d', 1, { replyKind: 'enquiry' }, { locale: 'sw', persona: 'guest' });
  // An interrupted request: the question arrived, no reply was given. Sent again, it is the same turn.
  await turn('d', 2, null, { locale: 'sw', persona: 'guest' });
  assert.equal((await ev('question', 'd', { turn: 2, locale: 'sw', persona: 'guest' })).reason, 'duplicate');
  // Feedback, a support request and a signal belong to a counted question; without one they are not counted.
  assert.equal((await ev('feedback', 'a', { turn: 1, feedback: 'helpful' })).recorded, true);
  assert.equal((await ev('feedback', 'a', { turn: 1, feedback: 'helpful' })).reason, 'duplicate');
  assert.equal((await ev('feedback', 'a', { turn: 3, feedback: 'incorrect' })).recorded, true);
  assert.equal((await ev('feedback', 'b', { turn: 1, feedback: 'unhelpful' })).recorded, true);
  assert.equal((await ev('escalation_requested', 'a', { turn: 4 })).recorded, true);
  assert.equal((await ev('feedback', 'zzz', { turn: 9, feedback: 'helpful' })).reason, 'question_not_recorded');
  for (const s of signalsFor({ replyKind: 'answer', articleKey: 'find-gym' })) await ev('commercial_signal', 'a', { turn: 5, signal: s });
  // Refused, never thrown, never stored.
  for (const bad of [{ trafficClass: 'everyone' }, { type: 'purchase' }, { session: 'short' }, { session: 'has spaces in it' }, { type: 'question', turn: 0 }, { type: 'feedback', turn: 1, feedback: 'angry' }, { type: 'commercial_signal', turn: 1, signal: 'bought_a_pass' }]) {
    assert.equal((await usage.record({ trafficClass: CLASS, type: 'question', session: `sess_${run}_a`, turn: 1, ...bad })).recorded, false, JSON.stringify(bad));
  }

  const r = ok(await reportFor());
  assert.deepEqual(r.adoption, { identifiedUsers: 1, anonymousSessions: 2, sessionsOpened: 5, sessionsWithAQuestion: 4, emptyOpenings: 1, conversations: 6, questions: 9, responses: 8, questionsWithoutAReply: 1, resets: 1,
    questionsPerConversation: 1.5, byLanguage: { en: 6, sw: 3 }, byQuestionLanguage: { en: 0, sw: 0, mixed: 0, unclassified: 0, notWritten: 9 }, byPersona: { guest: 3, member: 6 }, daily: r.adoption.daily });
  assert.deepEqual(r.adoption.daily.map(d => [d.day, d.questions]), [['2031-03-10', 9]]);
  const i = r.intelligence;
  assert.deepEqual([i.answeredByRules, i.modelAssisted, i.modelConsultationRate, i.answers, i.clarifications, i.noMatch, i.unsupported, i.handovers, i.partnershipEnquiries, i.escalationRequests],
    [3, 0, 0, 3, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual([i.clarificationRate, i.noMatchRate, i.knowledgeCoverage.questionsMatchedToKnowledge, i.knowledgeCoverage.articlesUsed, i.feedback], [0.1111, 0.1111, 4, 3, { helpful: 1, unhelpful: 1, incorrect: 1, total: 3, satisfactionRate: 0.3333, repliesRated: 3, repliesNotRated: 5, participationRate: 0.375 }]);
  // A reply being shown is not a resolved enquiry, and (AI-3B.3) neither is an answer marked helpful: nobody was asked, so it is not measured.
  assert.deepEqual([r.financial.confirmedResolved, i.resolution.measured, i.support.requested, i.support.handoverCompleted], [null, false, 1, null]);
  assert.deepEqual(r.commercial.signals.find(s => s.signal === 'gym_discovery_shown'), { signal: 'gym_discovery_shown', shown: 1 });
  assert.equal(r.commercial.conversionTracked, false);
  assert.match(r.commercial.note, /No sign-up, purchase, booking or partnership is measured/);
});

test('classes are never added together, customer traffic is empty, periods are East Africa days, and nothing that identifies a person is stored', async () => {
  const r = ok(await reportFor('customer'));
  assert.deepEqual([r.adoption.questions, r.adoption.conversations, r.customerTraffic.live, r.byClass.find(c => c.trafficClass === CLASS).questions, r.byClass.find(c => c.trafficClass === 'customer').questions], [0, 0, false, 9, 0]);
  assert.deepEqual(r.byClass.map(c => c.trafficClass), TRAFFIC_CLASSES);
  // The tester's two questions (earlier test) are their own class, with the tester as one identified user.
  const t = ok(await reportFor('uat_tester'));
  assert.deepEqual([t.adoption.questions, t.adoption.conversations, t.adoption.identifiedUsers, t.intelligence.answers, t.intelligence.feedback.helpful], [2, 1, 1, 2, 1]);
  // East Africa Time: 21:30 UTC on the 12th is already the 13th in Dar es Salaam.
  clock.t = Date.parse('2031-03-12T21:30:00Z');
  await usage.record({ trafficClass: 'synthetic_fixture', type: 'question', session: `sess_${run}_late`, turn: 1, locale: 'en', persona: 'guest' });
  assert.equal(ok(await reportFor('synthetic_fixture')).adoption.questions, 0);
  assert.equal(ok(await reportFor('synthetic_fixture', { period: 'custom', from: '2031-03-13', to: '2031-03-13' })).adoption.questions, 1);
  assert.deepEqual([usage.rangeOf({ period: 'day' }), usage.rangeOf({ period: 'week' }), usage.rangeOf({ period: 'month' })].map(x => [x.from, x.to]), [['2031-03-13', '2031-03-13'], ['2031-03-07', '2031-03-13'], ['2031-03-01', '2031-03-13']]);
  for (const bad of [{ period: 'year' }, { period: 'custom' }, { period: 'custom', from: '2031-03-12', to: '2031-03-10' }, { period: 'custom', from: '2029-01-01', to: '2031-03-10' }, { period: 'custom', from: 'yesterday', to: 'today' }]) assert.equal((await usage.report(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await usage.report({ trafficClass: 'all' })).error, 'trafficClass');

  // What the table can hold. There is no column for a question, a reply, a name, a contact or an account.
  const columns = (await db.raw('select column_name from information_schema.columns where table_name = ?', ['AssistantUsageEvent'])).rows.map(c => c.column_name).sort();
  assert.deepEqual(columns, ['articleKey', 'at', 'conversationNo', 'environment', 'eventKey', 'feedback', 'id', 'locale', 'modelConsulted', 'persona', 'questionLanguage', 'reasonCode', 'replyKind', 'resolution', 'seq', 'sessionRef', 'signal', 'topic', 'trafficClass', 'turnRef', 'type', 'userRef', 'visitorKind']);
  const stored = await db('AssistantUsageEvent').where('at', '>=', new Date('2031-01-01T00:00:00Z'));
  const dump = JSON.stringify(stored);
  for (const never of ['How do I check in', 'Pasi ya FitFlex', TESTER, 'usr_one', `sess_${run}`, '@example.test']) assert.ok(!dump.includes(never), never);
  assert.ok(stored.every(e => /^[0-9a-f]{64}$/.test(e.sessionRef) && (e.userRef === null || /^[0-9a-f]{64}$/.test(e.userRef))));
  assert.equal(stored.filter(e => e.userRef === sha('flexi_usage_user|usr_one')).length > 0, true);
  // A free-text value where a code belongs is dropped, not stored.
  await usage.record({ trafficClass: CLASS, type: 'question', session: `sess_${run}_code`, turn: 1 });
  await usage.record({ trafficClass: CLASS, type: 'response', session: `sess_${run}_code`, turn: 1, replyKind: 'answer', articleKey: 'Call me on 0712 345 678', reasonCode: 'My name is Asha', topic: 'x y' });
  const odd = await db('AssistantUsageEvent').where({ turnRef: sha(`${sha(`${CLASS}|sess_${run}_code`)}|1`), type: 'response' }).first();
  assert.deepEqual([odd.articleKey, odd.reasonCode, odd.topic], [null, null, null]);
  // A failing database never breaks an answer: the reply is returned and nothing is thrown.
  const broken = createUsageAnalytics({ db: () => { throw new Error('down'); }, environment: () => 'test' });
  const out = await broken.tracked({ trafficClass: 'staff_simulation', body: { usage: { session: 'sess_abcdefgh', turn: 1 } } }, async () => ({ preview: { kind: 'answer' }, diagnostics: {} }));
  assert.equal(out.preview.kind, 'answer');
});

test('cost is only what the ledger measured: no figure without a provider request, shillings only with a dated rate, one cap for everything', async () => {
  const none = ok(await reportFor());
  const f = none.financial;
  assert.deepEqual([f.measured, f.consultations, f.providerRequests, f.cost, f.costPerConversation, f.costPerQuestion, f.costPerConfirmedResolved, f.exchangeRate], [false, 0, 0, { usd: null, tzs: null }, { usd: null, tzs: null }, { usd: null, tzs: null }, { usd: null, tzs: null }, null]);
  assert.match(f.note, /No request has been made to a model provider/);
  assert.match(f.exchangeRateNote, /No USD to TZS rate has been set/);
  // Measured usage: rows of the ledger whose purpose belongs to the class. (Made-up rows; no provider was called.)
  const row = (n, over = {}) => ({ id: `amu_${run}_${n}`, at: new Date('2031-03-10T10:00:00Z'), state: 'settled', purpose: 'independent', environment: 'test', provider: 'anthropic', model: 'claude-haiku-5-5', contract: 'spec', questionSha256: sha(n), questionChars: 10, locale: 'en',
    candidateCount: 5, reservedUsd: 0.002, actualUsd: 0.0006, inputTokens: 5000, cachedInputTokens: 0, outputTokens: 200, attempts: 1, reservedAttempts: 2, latencyMs: 900, outcome: 'select_article', ...over });
  await db('AssistantModelUsage').insert([row(1), row(2, { attempts: 2, actualUsd: 0.0012, inputTokens: 10000, outputTokens: 400 }), row(3, { provider: 'openai', model: 'gpt-6-luna', actualUsd: 0.0009 }),
    row(4, { state: 'reserved', actualUsd: null, attempts: null, inputTokens: null, outputTokens: null, outcome: null }), row(5, { purpose: 'lab', actualUsd: 0.5 })]);
  try {
    const m = ok(await reportFor()).financial;
    assert.deepEqual([m.measured, m.consultations, m.providerRequests, m.retries, m.inputTokens, m.outputTokens, m.cost.usd, m.heldForRequestsInFlight.usd], [true, 4, 6, 1, 20000, 800, 0.0027, 0.002]);
    assert.deepEqual(m.byProviderModel.map(x => [x.provider, x.model, x.providerRequests, x.cost.usd]), [['anthropic', 'claude-haiku-5-5', 5, 0.0018], ['openai', 'gpt-6-luna', 1, 0.0009]]);
    assert.deepEqual([m.costPerConversation.usd, m.costPerQuestion.usd, m.costPerIdentifiedUser.usd, m.costPerConfirmedResolved.usd], [0.00045, 0.0003, 0.0027, null]);
    assert.deepEqual([m.cost.tzs, m.budget.capUsd, m.budget.requestLimit, m.budget.set], [null, 10, 1000, true]);
    assert.ok(m.budget.used.usd >= 0.5047 && m.budget.percentConsumed >= 5.04, 'the cap counts every class, and money held for a request in flight');
    assert.equal(ok(await reportFor('staff_simulation')).financial.cost.usd, 0.5, 'the staff lab\'s spend is its own class');
    // The rate: set by a person, dated, never edited; the latest one on or before the last day of the period is used.
    assert.equal((await usage.setRate(`${run}_reviewer`, { effectiveFrom: '2031-03-01', tzsPerUsd: 5, source: 'made up' })).error, 'tzsPerUsd');
    assert.equal((await usage.setRate(`${run}_reviewer`, { effectiveFrom: '2031-04-01', tzsPerUsd: 2500, source: 'made up' })).error, 'effectiveFrom');
    assert.equal((await usage.setRate(`${run}_reviewer`, { effectiveFrom: '2031-03-01', tzsPerUsd: 2500, source: '' })).error, 'source');
    ok(await usage.setRate(`${run}_reviewer`, { effectiveFrom: '2031-03-01', tzsPerUsd: 2500, source: 'Synthetic rate for this spec' }));
    ok(await usage.setRate(`${run}_reviewer`, { effectiveFrom: '2031-03-12', tzsPerUsd: 2600, source: 'Synthetic rate for this spec' }));
    const withRate = ok(await reportFor(CLASS, { period: 'custom', from: '2031-03-10', to: '2031-03-11' })).financial;
    assert.deepEqual([withRate.exchangeRate.tzsPerUsd, withRate.exchangeRate.effectiveFrom, withRate.cost.tzs], [2500, '2031-03-01', 6.75]);
    assert.equal(ok(await reportFor()).financial.exchangeRate.tzsPerUsd, 2600);
    assert.equal((await usage.rates()).rates.filter(x => x.setBy === `${run}_reviewer`).length, 2, 'both entries are kept');
  } finally { await db('AssistantModelUsage').where('id', 'like', `amu_${run}_%`).del(); }
  // Setting a rate and stopping the connector are the reviewer's; lifting the stop is the publisher's; neither is a viewer's or a tester's.
  assert.equal((await staff.ai3b.permit(viewer, ['knowledge_publish'], () => ({ reached: true }))).status, 403);
  assert.deepEqual(await staff.ai3b.permit(reviewer, ['knowledge_publish'], () => ({ reached: true })), { reached: true });
});

// ── §12 · the trial's limits ───────────────────────────────────────────────────────────────────────────────────
const SECRET = 'sk-ant-FIXTURE-not-a-real-key';
const OPEN = { FLEXI_MODEL_CONNECTOR: 'true', AI_LIVE_INFERENCE: 'true', FITFLEX_USE_CI_DB: '1', FLEXI_MODEL_TRIAL_ENVIRONMENT: 'test', FLEXI_MODEL_PAYLOAD: 'synthetic_only', FLEXI_MODEL_PAYLOAD_SHA256: 'a'.repeat(64),
  FLEXI_MODEL_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: SECRET, FLEXI_MODEL_TRIAL_REQUEST_LIMIT: '1000', FLEXI_MODEL_SPEND_CAP_USD: '10' };
const CANDS = [{ key: 'renew-pass', title: 'Synthetic title one', question: 'Synthetic question one?' }, { key: 'pass-expiry', title: 'Synthetic title two', question: 'Synthetic question two?' }];
const reply = (key = 'renew-pass', usageTokens = { input_tokens: 1000, output_tokens: 40 }) => ({ status: 200, headers: { 'request-id': 'req_fixture' }, json: { type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ decision: 'select_article', article_key: key, candidate_keys: [] }) }], usage: usageTokens } });
const busy = { status: 529, headers: {}, json: { type: 'error', error: { type: 'overloaded_error' } } };
const PURPOSE = run.slice(0, 20);
/** A connector on the DATABASE ledger, with limits set relative to what the table already holds. */
async function trial({ requests = 1000, perMinute = 1000, capUsd = 10, retries = 1, script = [reply()], delayMs = 0 } = {}) {
  const ledger = createDbLedger(db); const at = await ledger.totals();
  const env = { ...OPEN, FLEXI_MODEL_MAX_RETRIES: String(retries) };
  const config = { ...readConnectorConfig(env), trialRequestLimit: at.requests + requests, ratePerMinute: at.requestsLastMinute + perMinute, spendCapUsd: at.spentUsd + at.reservedUsd + capUsd };
  const sent = []; let i = 0;
  const transport = async (req) => { sent.push(req); const next = script[Math.min(i, script.length - 1)]; i += 1; if (delayMs) await new Promise(r => setTimeout(r, delayMs)); if (next instanceof Error) throw next; return next; };
  const connector = createModelConnector({ config, env, transport, ledger, sleep: async () => {} });
  const consult = (n = 0) => connector.consult({ question: `Synthetic question number ${n} about a pass?`, candidates: CANDS, purpose: PURPOSE });
  return { ledger, connector, consult, sent, before: at, used: async () => { const now = await ledger.totals(); return { requests: now.requests - at.requests, consultations: now.consultations - at.consultations, usd: Math.round((now.spentUsd + now.reservedUsd - at.spentUsd - at.reservedUsd) * 1e6) / 1e6, reservedUsd: now.reservedUsd - at.reservedUsd }; } };
}

test('a retry is a request: it counts towards the request limit, the per-minute limit and the cap; the last request left allows one attempt and no retry', async () => {
  // Two attempts, one consultation: two requests.
  const a = await trial({ script: [busy, reply()] });
  const r = await a.consult(1);
  assert.deepEqual([r.consulted, r.attempts, a.sent.length, await a.used()], [true, 2, 2, { requests: 2, consultations: 1, usd: r.countedUsd, reservedUsd: 0 }]);
  assert.ok(r.costUsd === 0.00012 && r.countedUsd > r.costUsd, 'AI-3B.3: the refused attempt reported no usage, so the most it can have cost is counted beside the measured cost');
  // Room for three requests; every consultation fails once and is retried. The first takes two, the second gets ONE attempt, the third nothing.
  const b = await trial({ requests: 3, script: [busy] });
  const outcomes = [];
  for (let n = 0; n < 3; n += 1) { const x = await b.consult(n); outcomes.push([x.consulted, x.attempts ?? 0, x.reason]); }
  assert.deepEqual(outcomes, [[true, 2, 'http_529_overloaded_error'], [true, 1, 'http_529_overloaded_error'], [false, 0, 'trial_request_limit_reached']].map((o, n) => [o[0], o[1], n === 2 ? o[2] : outcomes[n][2]]));
  assert.deepEqual([b.sent.length, (await b.used()).requests], [3, 3], 'exactly the limit was sent, never more');
  // The per-minute limit counts the same way, in the database.
  const c = await trial({ perMinute: 3, script: [busy] });
  for (let n = 0; n < 2; n += 1) await c.consult(n);
  assert.deepEqual([(await c.consult(9)).reason, c.sent.length], ['rate_limited', 3]);
  // A timeout is not sent again, is counted as one request, and its whole reservation is counted as spent.
  const d = await trial({ script: [Object.assign(new Error('aborted'), { name: 'AbortError' })] });
  const t = await d.consult(1); const used = await d.used();
  assert.deepEqual([t.reason, d.sent.length, used.requests, used.reservedUsd], ['timeout', 1, 1, 0]);
  assert.ok(used.usd > 0, 'an unknown cost is counted in full, never as nothing');
  // A failed and an unreadable reply are still requests, and are still paid for when the provider reported usage.
  const e = await trial({ retries: 0, script: [{ status: 200, headers: {}, json: { type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Pick renew-pass!' }], usage: { input_tokens: 900, output_tokens: 30 } } }] });
  const bad = await e.consult(1);
  assert.deepEqual([bad.reason, (await e.used()).requests, (await e.used()).usd > 0], ['invalid_reply_not_json', 1, true]);
});

test('simultaneous requests cannot pass the request limit or the spending cap, and an interrupted run stays counted after a restart', async () => {
  // Twelve at once with room for five requests (no retries): exactly five are sent.
  const a = await trial({ requests: 5, retries: 0, delayMs: 15 });
  const results = await Promise.all(Array.from({ length: 12 }, (_, n) => a.consult(n)));
  assert.deepEqual([results.filter(x => x.consulted).length, results.filter(x => x.reason === 'trial_request_limit_reached').length, a.sent.length, (await a.used()).requests], [5, 7, 5, 5]);
  // Ten at once with a cap that the worst case of three fits in: no more than three start, and the cap is not passed.
  // The worst case is read from a refusal: with no room at all, the connector says what it would have had to hold.
  const worst = (await (await trial({ capUsd: 0, retries: 0 })).consult(0)).estimatedCostUsd;
  assert.ok(worst > 0);
  const capped = await trial({ capUsd: worst * 3.5, retries: 0, delayMs: 400, script: [reply('renew-pass', { input_tokens: 400, output_tokens: 40 })] });
  const all = await Promise.all(Array.from({ length: 10 }, (_, n) => capped.consult(n)));
  const started = all.filter(x => x.consulted).length;
  assert.equal(started, 3);
  assert.ok(all.filter(x => !x.consulted).every(x => x.reason === 'spending_cap_reached'));
  assert.ok((await capped.used()).usd <= worst * 3.5 + 1e-9, 'the cap was not passed');
  assert.equal(capped.sent.length, started);

  // An interrupted run: money and requests were reserved, the process died before settling. After a "restart" (a new
  // ledger on the same database) they are still counted, in full, and the limit still holds.
  const first = createDbLedger(db); const at = await first.totals();
  const record = { purpose: PURPOSE, environment: 'test', provider: 'anthropic', model: 'claude-haiku-5-5', contract: 'spec', questionSha256: sha('interrupted'), questionChars: 20, locale: 'en', candidateKeys: ['a', 'b'] };
  const hold = await first.reserve({ maxRequests: at.requests + 4, capUsd: at.spentUsd + at.reservedUsd + 1, worstCaseUsd: 0.4, attempts: 2, ratePerMinute: 1e6, record });
  assert.deepEqual([hold.ok, hold.attempts], [true, 2]);
  const restarted = createDbLedger(db); const now = await restarted.totals();
  assert.deepEqual([now.requests - at.requests, Math.round((now.reservedUsd - at.reservedUsd) * 1e6) / 1e6], [2, 0.4], 'still counted after the restart');
  assert.deepEqual((await restarted.reserve({ maxRequests: at.requests + 4, capUsd: at.spentUsd + at.reservedUsd + 1, worstCaseUsd: 0.7, attempts: 2, ratePerMinute: 1e6, record })).reason, 'spending_cap_reached');
  const next = await restarted.reserve({ maxRequests: at.requests + 4, capUsd: at.spentUsd + at.reservedUsd + 1, worstCaseUsd: 0.1, attempts: 2, ratePerMinute: 1e6, record });
  assert.deepEqual([next.ok, next.attempts], [true, 2]);
  assert.equal((await restarted.reserve({ maxRequests: at.requests + 4, capUsd: at.spentUsd + at.reservedUsd + 1, worstCaseUsd: 0.1, attempts: 2, ratePerMinute: 1e6, record })).reason, 'trial_request_limit_reached');
  // With the ledger unreachable there is no call at all: the cap cannot be enforced without it.
  const blind = createModelConnector({ config: readConnectorConfig(OPEN), env: OPEN, transport: async () => { throw new Error('must not be sent'); }, ledger: { reserve: async () => { throw new Error('down'); }, settle: async () => {}, totals: async () => ({}) } });
  assert.deepEqual(await blind.consult({ question: 'Synthetic question about a pass?', candidates: CANDS }), { consulted: false, reason: 'ledger_unavailable' });
});

test('the emergency stop: nothing new starts, a retry is not sent after it, it survives a restart, and only a publisher may lift it', async () => {
  const a = await trial({ script: [reply()] });
  assert.equal((await a.consult(1)).consulted, true);
  // Set from the staff screen by a viewer: stopping is always allowed.
  const set = ok(await staff.ai3b.modelStop(viewer, { stopped: true, reason: 'Spec: verifying the stop' }));
  assert.deepEqual([set.emergencyStop.stopped, set.emergencyStop.changedBy, set.sentNothing], [true, `${run}_viewer`, true]);
  try {
    const stopped = await a.consult(2);
    assert.deepEqual([stopped.consulted, stopped.reason, a.sent.length], [false, 'emergency_stop', 1]);
    // A new process sees it at once: the stop is in the database, not in a variable or an environment setting.
    const fresh = await trial({ script: [reply()] });
    assert.deepEqual([(await fresh.consult(3)).reason, fresh.sent.length, await createDbLedger(db).stopped()], ['emergency_stop', 0, true]);
    assert.equal(ok(await staff.ai3b.modelStatus(viewer)).emergencyStop.stopped, true);
    // Lifting it: not a viewer, not without a reason.
    assert.equal((await staff.ai3b.modelStop(viewer, { stopped: false, reason: 'Lift it' })).status, 403);
    assert.equal((await staff.ai3b.modelStop(reviewer, { stopped: false, reason: '' })).error, 'reason');
    assert.equal((await staff.ai3b.modelStop(reviewer, { reason: 'No value' })).error, 'stopped');
  } finally { ok(await staff.ai3b.modelStop(reviewer, { stopped: false, reason: 'Spec: finished' })); }
  assert.equal((await a.consult(4)).consulted, true, 'lifted by a publisher: requests may start again');
  // Set between the first attempt and the retry: the retry is not sent.
  const ledger = createMemoryLedger(); let n = 0;
  const mid = createModelConnector({ config: readConnectorConfig(OPEN), env: OPEN, ledger, sleep: async () => {}, transport: async () => { n += 1; await ledger.setStopped(true); return busy; } });
  const out = await mid.consult({ question: 'Synthetic question about a pass?', candidates: CANDS });
  assert.deepEqual([out.consulted, out.reason, out.attempts, n], [true, 'emergency_stop', 1, 1]);
  // An unreadable stop counts as set.
  const unsure = createModelConnector({ config: readConnectorConfig(OPEN), env: OPEN, ledger: { ...createMemoryLedger(), stopped: async () => { throw new Error('down'); } }, transport: async () => { throw new Error('must not be sent'); } });
  assert.equal((await unsure.consult({ question: 'Synthetic question about a pass?', candidates: CANDS })).reason, 'emergency_stop');
  // The environment switch still shuts the connector too, before anything is read.
  const env = { ...OPEN, FLEXI_MODEL_KILL_SWITCH: 'yes' };
  assert.equal((await createModelConnector({ config: readConnectorConfig(env), env, transport: async () => { throw new Error('must not be sent'); } }).consult({ question: 'Synthetic question?', candidates: CANDS })).reason, 'kill_switch');
  // Nothing in the ledger holds a question, a candidate or the credential.
  const dump = JSON.stringify(await db('AssistantModelUsage').where({ purpose: PURPOSE }));
  for (const never of ['Synthetic question number', 'Synthetic title', SECRET]) assert.ok(!dump.includes(never), never);
});
