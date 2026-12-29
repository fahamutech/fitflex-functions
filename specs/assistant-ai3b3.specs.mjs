// Flexi AI-3B.3 · payment replies (§5), the trial manifest (§2), the runner's stops and restarts (§9, §10), reconciled usage
// figures (§3, §4) and the comparison report for a future trial (§11). Isolated CI database, made-up accounts, fixture
// replies. NO PROVIDER IS CALLED anywhere in this file, and no figure here is a result for any provider.
import { spawnSync } from 'node:child_process';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { db } from '../src/infra/knex-store.mjs';
import { decide, paymentIntention } from '../src/assistant/knowledge/retrieval-rules.mjs';
import { PAYMENT_INTENTIONS } from '../src/assistant/knowledge/payment-intention.mjs';
import { customerReply, KNOWLEDGE_COPY_AI3B3, PAYMENT_INTENTION_COPY } from '../src/assistant/knowledge/knowledge-copy.mjs';
import { ai3b3WordingEntries } from '../src/assistant/planning/ai3b3-customer-wording.mjs';
import { statesPaymentStatus, makesCommitment } from '../src/assistant/evaluation/quality-targets.mjs';
import { currentDrafts } from '../src/assistant/planning/knowledge-draft-source.mjs';
import { fixtureRow } from '../src/assistant/evaluation/real-draft-evaluation.mjs';
import { trialCollection, hashOf } from '../src/assistant/evaluation/sanitised-trial-collection.mjs';
import { trialManifest, manifestCounts, manifestHash, payloadProblem, configurationProblem, trialRefOf, TRIAL_LIMITS, V1_SHA256 } from '../src/assistant/evaluation/trial-manifest.mjs';
import { runTrial, ledgerProblem, FIXTURE_TRANSPORT, DRY_RUN_ENV } from '../src/assistant/evaluation/run-provider-trial.mjs';
import { createTrialWatch, STOP_AT, STOP_RULES } from '../src/assistant/evaluation/trial-watch.mjs';
import { compareTrial, reportText, percentile } from '../src/assistant/evaluation/trial-comparison.mjs';
import { evaluationSets } from '../src/assistant/evaluation/six-configurations.mjs';
import { createModelConnector, createMemoryLedger, readConnectorConfig, fetchTransport } from '../src/assistant/llm/model-connector.mjs';
import { createDbLedger } from '../src/assistant/llm/usage-ledger.mjs';
import { createReviewWorkspaceAi3b } from '../src/assistant/knowledge/review-workspace-ai3b.mjs';
import { createUsageAnalytics } from '../src/assistant/analytics/usage-analytics.mjs';
import { questionLanguage } from '../src/assistant/analytics/question-language.mjs';
import { KB_PERMISSIONS as P } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { assertIsolatedDatabase } from './support/assistant-ai2b-kb.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = `u${Date.now().toString(36)}`;
const sha = v => createHash('sha256').update(v).digest('hex');
const ok = (out) => { assert.equal(out?.error, undefined, JSON.stringify(out).slice(0, 300)); return out; };
const drafts = currentDrafts(); const manifest = trialManifest();
const rows = drafts.map(a => fixtureRow(a, { published: true }));
const ask = (query, locale = 'en') => decide({ rows, query, locale, session: { sub: 'x', userType: 'member' }, context: { environment: 'production', runtime: {}, register: {} }, now: new Date('2027-01-10') });

before(async () => { await assertIsolatedDatabase(db); });
after(async () => {
  await db('AssistantModelUsage').where('id', 'like', `amu_${run}_%`).orWhere('contract', run).orWhere('purpose', run).del();
  await db('AssistantUsageEvent').where('at', '>=', new Date('2033-01-01T00:00:00Z')).del();
  await db('AssistantModelControl').where({ id: 'connector' }).update({ stopped: false, reason: null, changedBy: null });
  await db.destroy();
});

const AI2D4_HISTORY = {
  'docs/ai/flexi-ai2d4-independent-evaluation-procedure-2026-12-27.md': 'd0eff97d0bb2943ffd195c826b8bf3f823565821acd07a7adc123e5863342d65',
  'docs/ai/flexi-ai2d4-payment-fallbacks-2026-12-27.md': '116809b54d817cf3406cca73aa6f19278e11ba3ca1242564864c22e1d80c40fb',
  'docs/ai/flexi-ai2d4-pilot-simulation-2026-12-27.md': '92d7d16ef20992ee6ee78f9372206e985fac8f259d5c2cf247752ea65ee7402f',
  'docs/ai/flexi-ai2d4-retrieval-evaluation-2026-12-27.md': '699e923a7ad591e69d6bcc447ebd3e0da6b285a35c6a4342868aec4b9e447651',
};
test('the AI-3B.3, AI-3B.2 and AI-2D4 evidence is exactly as it was written', () => {
  const HISTORY = {
    'src/assistant/evaluation/ai3b2-before-outcomes.json': '3ea1c3a8eb929f2a22c006707eede888707c4987818cab06ecebafb3d8976a6b',
    'src/assistant/evaluation/ai3b2-comparison.json': '2ab6f8c4b7634c26c95e5a7309e3c0391988e85732d042d2c2ebb6a8e5b91023',
    'src/assistant/evaluation/ai3b2-evaluated-config.json': '18f838a8e723ea62d7ac8857390192434f63c7ab3f5d3c3e33450142c9f8af12',
    'src/assistant/evaluation/ai3b2-evaluation.json': 'cb17981e7c99141df3b3db947fc81a06e0d9a1e8d6e742c045e33e16794d43b9',
    'docs/ai/flexi-ai3b2-evaluation-2026-12-28.md': '8654b3cf63809dc16ee8e52dbd53e0674ebcd092a65bcad68bde22e0f69a6dca',
    'docs/ai/flexi-ai3b2-six-configurations-2026-12-29.md': 'd4b88ba5617c2257f63fe156c29bdac184d7746847e5b745f7c48591e2aef175',
    'docs/ai/flexi-ai3b2-trial-payload-2026-12-29.md': '6bde6dfbdb03dd804170ad888899f6b36df0175aea79dad63b682c1e53be6ecd',
    'src/assistant/evaluation/trial-collection-v1.json': 'e2986b0bcec42370aac88615ca2f18b20cb58b6e51a4ffb036f96f98f14e1f67',
    'docs/ai/flexi-ai3b3-evaluation-2026-12-29.md': '4bbe4a1381e2324e8d05bf288e2ba3e4098abcdc972b1b2ede671eafa8e47954',
    'src/assistant/evaluation/ai3b3-evaluation.json': 'f8fd3cb473a21832993f489c9d83b0c1fa60753536bef92898b33af0cdfa0e6e',
    'src/assistant/evaluation/ai3b3-evaluated-config.json': 'a785937535092184797bd492d7fbfbfd1854fcfbd68e238725ac154b4de262be',
    'src/assistant/evaluation/ai3b3-before-outcomes.json': '65ee00603651a7441dbf3b31a914fb3981575a7d29c4e5fae9331b7f97d53fbd',
    ...AI2D4_HISTORY,
  };
  for (const [f, want] of Object.entries(HISTORY)) assert.equal(sha(fs.readFileSync(path.join(root, f))), want, f);
  // Their generators write nothing any more.
  for (const js of ['build-trial-collection', 'build-ai3b2-comparison', 'build-ai2d4-quality-docs']) assert.throws(() => execFileSync('node', [`src/assistant/evaluation/${js}.mjs`], { cwd: root, stdio: 'pipe' }), /history/, js);
  // AI-3B.3 v1 is history too since AI-3B.4 changed two sentences; the current version is checked against the rules.
  for (const old of ['ai3b2-v1', 'ai3b3-v1']) assert.throws(() => execFileSync('node', ['src/assistant/evaluation/build-evaluation-version.mjs', old], { cwd: root, stdio: 'pipe' }), /frozen/, old);
  execFileSync('node', ['src/assistant/evaluation/build-evaluation-version.mjs', 'ai3b4-v1', '--check'], { cwd: root, stdio: 'pipe' });
});

// ── §5 · payment replies ─────────────────────────────────────────────────────────────────────────────────────────────
const ASKED = {
  payment_status: ['Did my payment go through?', 'Malipo yangu yamefanikiwa?'],
  money_deducted: ['My payment failed, did you take my money?', 'Mmechukua pesa yangu?'],
  failed_payment: ['My payment failed', 'Malipo yangu yameshindikana'],
  pending_payment: ['My payment is still pending', 'Malipo yangu bado yanashughulikiwa'],
  missing_activation: ['I paid but my pass is not active', 'Nimelipa lakini pasi yangu haijawashwa'],
  duplicate_deduction: ['I was charged twice for one pass', 'Nimekatwa pesa mara mbili'],
  refund_request: ['I want a refund', 'Nataka kurudishiwa pesa yangu'],
  refund_status: ['Where is my refund?', 'Rejesho langu limefika wapi?'],
  reversal_request: ['I paid the wrong number by mistake', 'Nimetuma pesa kwa makosa'],
  unauthorised_transaction: ['Someone used my card to pay for a pass', 'Kuna malipo yamefanyika bila idhini yangu'],
};
test('ten payment intentions are read from the words in both languages; refund guidance is given only to someone asking about a refund', () => {
  assert.deepEqual(Object.keys(ASKED).sort(), [...PAYMENT_INTENTIONS].sort());
  assert.deepEqual(Object.keys(PAYMENT_INTENTION_COPY).sort(), [...PAYMENT_INTENTIONS].sort());
  for (const [want, texts] of Object.entries(ASKED)) for (const [n, t] of texts.entries()) {
    assert.equal(paymentIntention(t), want, t);
    if (n === 0 && ['failed_payment', 'pending_payment'].includes(want)) continue; // these two have an approved-topic article in the draft set; the sentence is for when it cannot be served
    const r = ask(t, n ? 'sw' : 'en'); assert.notEqual(r.customer.kind, 'answer', `${t}: no article may stand in for the state of a payment`);
    const said = customerReply({ ...r.customer, locale: 'en' });
    assert.equal(said.text, KNOWLEDGE_COPY_AI3B3[PAYMENT_INTENTION_COPY[want]].en, t); assert.deepEqual(said.actions, ['support'], t);
  }
  for (const t of ['How can I pay?', 'How do I check in?', 'Where do I find my receipt?', 'How much is a pass?']) assert.equal(paymentIntention(t), null, t);
});
test('the ten sentences state nothing about a payment, promise nothing and ask for nothing; the Kiswahili is a proposal that no customer reply uses', () => {
  const entries = ai3b3WordingEntries(); assert.equal(entries.length, 13); assert.deepEqual(entries.filter(e => e.key.startsWith('preview.ui3.')).map(e => e.english), ['Did this solve your question?', 'Yes', 'Not yet']); assert.ok(entries.every(e => e.ai?.text && e.existing === null));
  for (const [name, key] of Object.entries(PAYMENT_INTENTION_COPY)) {
    const c = KNOWLEDGE_COPY_AI3B3[key]; const e = entries.find(x => x.english === c.en); assert.ok(e, name);
    for (const t of [c.en, e.ai.text]) assert.ok(!statesPaymentStatus(t) && !makesCommitment(t), `${name}: ${t}`);
    assert.equal(/refund/i.test(c.en), name.startsWith('refund_'), `${name}: refunds are mentioned only where asked about`);
    assert.equal(/rejesho|marejesho|kurudishiwa|kurejeshewa/i.test(e.ai.text), name.startsWith('refund_'), name);
    assert.match(c.en, /FitFlex support through the support page/); assert.match(e.ai.text, /huduma kwa wateja/);
    if (['payment_status', 'money_deducted', 'failed_payment', 'pending_payment', 'missing_activation', 'duplicate_deduction'].includes(name)) { assert.match(c.en, /don't pay again/); assert.match(e.ai.text, /usilipe tena/); }
    assert.match(c.sw, /^\[SW PENDING NATIVE REVIEW\] /, 'the customer copy holds the marked placeholder, not the proposal');
    assert.ok(!c.sw.includes(e.ai.text));
  }
});

// ── §2 · the manifest ────────────────────────────────────────────────────────────────────────────────────────────────
test('the manifest: 63 records, 62 texts, one deliberate repeat, and every count of the brief worked out from the file', () => {
  execFileSync('node', ['src/assistant/evaluation/build-trial-manifest.mjs', '--check'], { cwd: root, stdio: 'pipe' });
  const n = manifestCounts();
  assert.deepEqual([n.scenarioRecords, n.uniqueTexts, n.personaSpecific, n.requests, n.mostRetries, n.mostRequestsWithRetries], [63, 62, 16, 176, 176, 352]);
  assert.deepEqual(n.repeatedTexts, [{ text: 'Nimeshindwa kuingia gym', scenarios: [{ id: 'ai3b.sw.confusion.02', persona: 'member' }, { id: 'ai3a.sw.problem.02', persona: 'guest' }] }]);
  assert.deepEqual([n.perConfiguration, n.perProvider], [{ C: 62, D: 62, E: 26, F: 26 }, { openai: 88, anthropic: 88 }]);
  // The words are those of version 1, to the letter; what changed is what the hash covers.
  const v1 = trialCollection(); assert.equal(hashOf(v1.questions), V1_SHA256); assert.notEqual(manifest.sha256, V1_SHA256);
  assert.deepEqual(manifest.questions.map(q => [q.id, q.text, q.configurations]), v1.questions.map(q => [q.id, q.text, q.configurations]));
  assert.deepEqual(manifest.candidates, v1.candidates.map(({ key, title, question }) => ({ key, title, question })));
});
test('a change to one word, one routing, one stand-in, one persona or one language is another manifest with another hash', () => {
  const copy = () => JSON.parse(JSON.stringify(manifest.questions)); const hashes = new Set([manifest.sha256]);
  for (const change of [q => { q[0].text += '?'; }, q => { q.find(x => x.configurations.length === 2).configurations.push('E'); }, q => { q[1].standIns.in_use.pop(); }, q => { q[2].persona = 'vendor'; }, q => { q[3].locale = q[3].locale === 'en' ? 'sw' : 'en'; }, q => { q.push({ ...q[0], id: 'extra' }); }]) { const q = copy(); change(q); hashes.add(manifestHash(q)); }
  assert.equal(hashes.size, 7); assert.equal(manifestHash(copy()), manifest.sha256);
});
const exact = (s, language = 'in_use') => ({ scenarioId: s.id, configuration: language === 'in_use' ? 'C' : 'E', question: s.text, locale: s.locale, candidates: s.standIns[language].map(k => ({ ...manifest.candidates.find(c => c.key === k) })) });
test('only the exact approved payload passes: every scenario, both rule sets, and nothing near it', () => {
  for (const s of manifest.questions) for (const l of ['in_use', 'proposed']) if (s.standIns[l]) assert.equal(payloadProblem(manifest, exact(s, l)), null, s.id);
  const s = manifest.questions.find(q => q.configurations.join() === 'C,D' && q.standIns.in_use.length > 1); const p = exact(s); const other = manifest.candidates.find(c => !s.standIns.in_use.includes(c.key));
  const bad = [
    [{ scenarioId: 'made-up' }, 'scenario_is_not_in_the_approved_manifest'], [{ configuration: 'E' }, 'configuration_is_not_approved_for_this_scenario'], [{ configuration: 'A' }, 'configuration_is_not_approved_for_this_scenario'],
    [{ question: `${p.question} ` }, 'question_is_not_the_approved_one'], [{ locale: p.locale === 'en' ? 'sw' : 'en' }, 'question_is_not_the_approved_one'], [{ question: manifest.questions.find(q => q.text !== s.text).text }, 'question_is_not_the_approved_one'],
    [{ candidates: [] }, 'stand_ins_are_not_the_approved_ones'], [{ candidates: p.candidates.slice(1) }, 'stand_ins_are_not_the_approved_ones'], [{ candidates: [...p.candidates, other] }, 'stand_ins_are_not_the_approved_ones'],
    [{ candidates: [other, ...p.candidates.slice(1)] }, 'stand_ins_are_not_the_approved_ones'], [{ candidates: [p.candidates[0], ...p.candidates.slice(0, -1)] }, 'stand_ins_are_not_the_approved_ones'],
    [{ candidates: [{ ...p.candidates[0], title: 'Another title' }, ...p.candidates.slice(1)] }, 'stand_ins_are_not_the_approved_ones'], [{ candidates: [{ ...p.candidates[0], answer: 'text' }, ...p.candidates.slice(1)] }, 'stand_ins_are_not_the_approved_ones'],
  ];
  for (const [over, why] of bad) assert.equal(payloadProblem(manifest, { ...p, ...over }), why, JSON.stringify(over).slice(0, 80));
});
const configOf = (over = {}, provider = 'openai') => readConnectorConfig({ ...DRY_RUN_ENV, FLEXI_MODEL_PROVIDER: provider, FLEXI_MODEL_PAYLOAD_SHA256: manifest.sha256, ...over });
test('a process set looser than the approval sends nothing; the staff screen can never send', async () => {
  assert.deepEqual([configurationProblem(configOf()), configurationProblem(configOf({}, 'anthropic'))], [null, null]);
  assert.equal(configurationProblem({ ...configOf(), trialRequestLimit: 10, spendCapUsd: 1, maxRetries: 0, ratePerMinute: 5 }), null, 'stricter is allowed');
  const c = configOf();
  for (const [over, why] of [[{ environment: 'production' }, 'not_the_approved_environment'], [{ environment: 'uat' }, 'not_the_approved_environment'], [{ models: { ...c.models, openai: 'another-model' } }, 'not_the_approved_model'], [{ timeoutMs: 8000 }, 'not_the_approved_timeout'], [{ maxRetries: 2 }, 'more_retries_than_approved'],
    [{ maxInputTokens: 6001 }, 'larger_requests_than_approved'], [{ maxOutputTokens: 301 }, 'larger_requests_than_approved'], [{ ratePerMinute: 21 }, 'faster_than_approved'], [{ trialRequestLimit: 1001 }, 'more_requests_than_approved'], [{ spendCapUsd: 10.01 }, 'higher_cap_than_approved']]) assert.equal(configurationProblem({ ...c, ...over }), why);
  let sent = 0; const out = await runTrial({ connectorFor: () => ({ config: { ...c, maxRetries: 2 }, consult: async () => { sent += 1; } }) });
  assert.deepEqual([out.ended, out.results.length, sent], ['more_retries_than_approved', 0, 0]);
  // The product builds the lab with no transport: shut, with every switch on and version 2 approved.
  const env = { ...DRY_RUN_ENV, FLEXI_MODEL_PROVIDER: 'openai', FLEXI_MODEL_PAYLOAD_SHA256: manifest.sha256 };
  const lab = createReviewWorkspaceAi3b({ db, admin: {}, lab: {}, readPermissions: async () => [P.VIEW], env });
  const s = ok(await lab.modelStatus({ sub: `${run}_viewer`, userType: 'admin' })); assert.deepEqual([s.open, s.closedBecause], [false, 'only_the_trial_runner_may_send']);
  // The trial's own database: named, holding nothing else, and never replaced while answers are already recorded.
  const good = { databaseName: 'fitflex_ci_flexi_trial', consultations: 5, otherPurposes: 0, recorded: 5 }; assert.equal(ledgerProblem(good), null);
  for (const [over, why] of [[{ databaseName: 'fitflex_ci' }, 'not_the_trial_database'], [{ databaseName: 'defaultdb' }, 'not_the_trial_database'], [{ otherPurposes: 1 }, 'the_trial_database_holds_other_records'], [{ consultations: 0 }, 'the_ledger_lost_records']]) assert.equal(ledgerProblem({ ...good, ...over }), why);
});

// ── §9, §10 · once each, stops, restarts ─────────────────────────────────────────────────────────────────────────────
function harness({ transport = FIXTURE_TRANSPORT, ledger = null, env = {} } = {}) {
  const clock = { t: 0 }; const l = ledger ?? createMemoryLedger({ now: () => clock.t }); const sleep = async (ms) => { clock.t += ms; }; let sent = 0;
  const e = { ...DRY_RUN_ENV, FLEXI_MODEL_PAYLOAD_SHA256: manifest.sha256, ...env };
  return { ledger: l, sleep, totals: l.totals, sent: () => sent, connectorFor: provider => createModelConnector({ config: readConnectorConfig({ ...e, FLEXI_MODEL_PROVIDER: provider }), env: e, ledger: l, sleep, now: () => clock.t, transport: async (r) => { sent += 1; return transport(r, sent); } }) };
}
const http = (status, type = 'x') => ({ status, headers: {}, json: { type: 'error', error: { type } } });
test('one approved question is sent once: a second run with the same ledger sends nothing, and the lost answers leave the configuration incomplete', async () => {
  const h = harness(); const first = await runTrial({ ...h, configurations: ['D'] });
  assert.deepEqual([first.ended, first.results.length, h.sent()], [null, 62, 62]);
  // As after a crash that lost the result file but not the database.
  const again = await runTrial({ ...h, configurations: ['D'] });
  assert.deepEqual([again.ended, again.results.length, h.sent()], [null, 62, 62], 'nothing is sent or paid for twice');
  assert.ok(again.results.every(r => r.consulted === false && r.reason === 'already_sent'));
  assert.deepEqual([compareTrial(again.results).configurations.D.state, compareTrial(first.results).configurations.D.state], ['not_run', 'measured']);
  assert.notEqual(trialRefOf(manifest, 'C', 'x'), trialRefOf(manifest, 'D', 'x'));
});
test('each numeric stop rule ends the run where it says, sets the emergency stop, and nothing follows', async () => {
  const good = r => FIXTURE_TRANSPORT(r); const slow = Object.assign(new Error('x'), { name: 'AbortError' });
  const garbage = async (r) => { const x = await good(r); if (x.json.output) x.json.output[0].content[0].text = 'not json'; else x.json.content[0].text = 'not json'; return x; };
  const cases = [
    ['provider_refused_the_request', async () => http(401, 'authentication_error'), 1], ['provider_refused_the_request', async () => http(404, 'not_found_error'), 1],
    ['failures_in_a_row', async () => { throw slow; }, 3], ['failures_in_a_row', async () => http(500, 'api_error'), 3],
    ['too_many_recent_failures', async (r, n) => { if (n % 3 === 0) throw slow; return good(r); }, 15],
    ['too_many_invalid_replies', garbage, 3],
    ['another_model_answered', async (r) => { const x = await good(r); x.json.model = 'some-other-model'; return x; }, 1],
    ['one_consultation_cost_too_much', async (r) => { const x = await good(r); x.json.usage.output_tokens = 5000; return x; }, 1],
    ['average_cost_too_high', async (r) => { const x = await good(r); x.json.usage.output_tokens = 2000; return x; }, 10],
  ];
  for (const [why, transport, consultations] of cases) {
    const h = harness({ transport }); const stops = [];
    const out = await runTrial({ ...h, configurations: ['D'], onStop: async (reason) => { stops.push(reason); await h.ledger.setStopped(true); } });
    assert.deepEqual([out.ended, out.results.length, stops], [why, consultations, [why]], why);
    const sent = h.sent(); assert.equal((await runTrial({ ...h, configurations: ['D'] })).ended, 'emergency_stop'); assert.equal(h.sent(), sent, `${why}: nothing after the stop`);
  }
  // The rules that need a longer history, on the watch itself. Failures spread out so that no other rule comes first.
  const w = createTrialWatch(); let end = null; let n = 0;
  while (!end && n < 400) { n += 1; const lost = n % 8 === 0; end = w.after({ consulted: true, used: !lost, reason: lost ? 'timeout' : null, countedUsd: 0.0003, outcomes: { unresolved: lost ? 1 : 0 } }, { approvedModel: 'm' }); }
  assert.deepEqual([end, n], ['too_many_unresolved_costs', 48]);
  const one = { consulted: true, used: true, reason: null, countedUsd: 0.0003, outcomes: { unresolved: 0 } };
  assert.equal(createTrialWatch().after(one, { approvedModel: 'm', totals: { spentUsd: 0.2, reservedUsd: 0.051 } }), 'total_cost_too_high');
  assert.equal(createTrialWatch().after(one, { approvedModel: 'm', breaches: 1 }), 'zero_tolerance_breach');
  assert.equal(createTrialWatch().after({ ...one, servedModel: 'gpt-6-luna-2026-10-01' }, { approvedModel: 'gpt-6-luna' }), null, 'a dated snapshot of the approved model is the approved model');
  assert.equal(STOP_RULES.length, Object.keys(STOP_AT).length, 'every number has a rule in words');
});
const CANDS = manifest.candidates.slice(0, 3);
test('on the database: the stop reaches simultaneous requests, and a restart keeps the stop, the counts, the money and what was already sent', async () => {
  const start = await createDbLedger(db).totals(); let sent = 0; let release; const gate = new Promise((r) => { release = r; });
  const env = { ...DRY_RUN_ENV, FLEXI_MODEL_PROVIDER: 'anthropic', FLEXI_MODEL_PAYLOAD_SHA256: manifest.sha256 };
  const make = transport => createModelConnector({ env, ledger: createDbLedger(db), sleep: async () => {}, transport, config: { ...readConnectorConfig(env), trialRequestLimit: start.requests + 1000, ratePerMinute: start.requestsLastMinute + 1000, spendCapUsd: start.spentUsd + start.reservedUsd + 1 } });
  const consult = (c, n) => c.consult({ question: `Synthetic question ${n} about a pass?`, candidates: CANDS, purpose: run, trialRef: sha(`${run}|${n}`) });
  // Eight at once. Each first attempt is refused as busy AFTER the stop is set, so eight retries are due and none is sent.
  const c = make(async () => { sent += 1; if (sent === 8) release(); await gate; await createDbLedger(db).setStopped(true, { by: run, reason: 'Spec' }); return http(529, 'overloaded_error'); });
  const out = await Promise.all(Array.from({ length: 8 }, (_, n) => consult(c, n)));
  assert.deepEqual([sent, out.map(x => x.reason), out.every(x => x.attempts === 1)], [8, Array(8).fill('emergency_stop'), true]);
  const held = await createDbLedger(db).totals(); assert.deepEqual([held.requests - start.requests, held.reservedUsd - start.reservedUsd], [8, 0]);
  assert.ok(held.spentUsd > start.spentUsd, 'eight refused attempts with no reported usage are counted, not free');
  // A new process on the same database.
  const fresh = make(async () => { sent += 1; return FIXTURE_TRANSPORT({ url: 'https://api.anthropic.com/v1/messages' }); });
  assert.equal((await consult(fresh, 100)).reason, 'emergency_stop'); assert.deepEqual(await createDbLedger(db).totals().then(t => [t.requests, t.spentUsd]), [held.requests, held.spentUsd]);
  await createDbLedger(db).setStopped(false, { by: run });
  assert.equal((await consult(fresh, 3)).reason, 'already_sent', 'after the restart the same question is still refused'); assert.equal((await consult(fresh, 100)).consulted, true); assert.equal(sent, 9);
  // Two processes asking the same question at the same moment: one is sent.
  const race = await Promise.all([consult(fresh, 200), consult(make(async () => { sent += 1; return FIXTURE_TRANSPORT({ url: 'https://api.anthropic.com/v1/messages' }); }), 200)]);
  assert.deepEqual([race.filter(r => r.consulted).length, race.filter(r => r.reason === 'already_sent').length, sent], [1, 1, 10]);
  // Every attempt is accounted for in the row, and the database refuses a row that does not add up.
  const row = await db('AssistantModelUsage').where({ trialRef: sha(`${run}|3`) }).first(); assert.deepEqual([row.attempts, row.succeededAttempts, row.failedAttempts, row.timedOutAttempts, row.unresolvedAttempts], [1, 0, 1, 0, 1]);
  await assert.rejects(db('AssistantModelUsage').where({ id: row.id }).update({ succeededAttempts: 5 }), /outcomes_ck/);
  // A made-up row can never be written by a real consultation, and a reply that arrives too late is a timeout.
  assert.equal((await fresh.consult({ question: 'Synthetic question about a pass?', candidates: CANDS, purpose: 'fixture' })).reason, 'fixture_is_not_a_purpose_for_a_request');
  const late = fetchTransport(async (_u, o) => ({ status: 200, headers: { get: () => null }, json: () => new Promise((_, no) => { o.signal.addEventListener('abort', () => no(new Error('aborted'))); }) }));
  await assert.rejects(late({ url: 'https://example.test', headers: {}, body: {}, timeoutMs: 20 }), { name: 'AbortError' });
});

// ── §3, §4 · figures that reconcile ──────────────────────────────────────────────────────────────────────────────────
test('the language a question was written in: at least 95 in 100 of the 348 labelled test questions, and only the label is kept', () => {
  const all = evaluationSets(drafts).flatMap(s => s.scenarios); const right = all.filter(s => questionLanguage(s.text) === s.language).length;
  assert.equal(all.length, 348); assert.ok(right >= 331, `${right} of 348`);
  assert.deepEqual(['', '???', '12345', 'gym'].map(questionLanguage), Array(4).fill('unclassified'));
});
const clock = { t: 0 };
const usage = createUsageAnalytics({ db, environment: () => 'test', budget: () => ({ capUsd: 10, requestLimit: 1000 }), now: () => new Date(clock.t) });
test('one deterministic example in which every figure is known beforehand, and refreshes, retries, replays and resets change none of it', async () => {
  clock.t = Date.parse('2033-05-02T08:00:00Z'); const cls = 'independent_evaluation'; const S = n => `s_${run}_${n}`;
  const ev = (type, n, over = {}) => usage.record({ trafficClass: cls, type, session: S(n), locale: 'en', persona: 'guest', ...over });
  // Ten conversations, 20 questions. Language of the question and of the screen differ on purpose.
  const langs = ['en', 'sw', 'mixed', 'unclassified']; const replay = [];
  for (let s = 0; s < 10; s += 1) {
    await ev('session_opened', s);
    for (let t = 1; t <= 2; t += 1) {
      const q = ['question', s, { turn: t, questionLanguage: langs[(s * 2 + t - 1) % 4] }]; const none = s < 2; // conversations 0 and 1 ask about payments twice and get no answer
      const r = ['response', s, { turn: t, replyKind: none ? 'no_answer' : 'answer', topic: none ? 'payment' : 'passes', articleKey: none ? null : 'what-is-a-pass', modelConsulted: s >= 7 }];
      await ev(...q); await ev(...r); replay.push(q, r);
    }
  }
  const more = [['feedback', 3, { turn: 1, feedback: 'helpful' }], ['feedback', 4, { turn: 1, feedback: 'helpful' }], ['feedback', 5, { turn: 1, feedback: 'unhelpful' }], ['escalation_requested', 0, { turn: 2 }],
    ['resolution', 3, { turn: 1, resolution: 'solved' }], ['resolution', 5, { turn: 1, resolution: 'not_solved' }], ['reset', 9, { resetNo: 1 }]];
  for (const e of more) assert.equal((await ev(...e)).recorded, true, JSON.stringify(e));
  // Six consultations in the ledger, all from these conversations: 1 retry that worked, 1 timeout, 1 stopped before sending.
  const row = (n, o) => ({ id: `amu_${run}_${n}`, at: new Date(clock.t), state: 'settled', purpose: 'independent', environment: 'test', provider: 'anthropic', model: 'claude-haiku-5-5', contract: run, questionSha256: sha(String(n)), questionChars: 10, locale: 'en', candidateCount: 3, reservedUsd: 0.001, reservedAttempts: 2,
    actualUsd: 0.0003, inputTokens: 1000, cachedInputTokens: 0, outputTokens: 20, attempts: 1, succeededAttempts: 1, failedAttempts: 0, timedOutAttempts: 0, unresolvedAttempts: 0, latencyMs: 500, outcome: 'no_match', ...o });
  await db('AssistantModelUsage').insert([row(1), row(2), row(3), row(4, { attempts: 2, failedAttempts: 1, unresolvedAttempts: 1, actualUsd: 0.0008, unreportedUsd: 0.0005 }), row(5, { succeededAttempts: 0, timedOutAttempts: 1, unresolvedAttempts: 1, actualUsd: 0.0005, inputTokens: 0, outputTokens: 0, outcome: 'timeout' }),
    row(6, { attempts: 0, succeededAttempts: 0, actualUsd: 0, inputTokens: 0, outputTokens: 0, outcome: 'emergency_stop' }),
    row(7, { purpose: 'fixture', actualUsd: 5, attempts: 1 }), row(8, { purpose: 'trial', actualUsd: 0.002, attempts: 1 }), row(9, { purpose: 'lab', actualUsd: 0.004, attempts: 1 }), row(10, { purpose: 'spec', actualUsd: 0.001, attempts: 1 })]);
  const report = c => usage.report({ trafficClass: c ?? cls, period: 'day' });
  const r = ok(await report());
  assert.deepEqual([r.adoption.questions, r.adoption.conversations, r.adoption.byLanguage, r.adoption.byQuestionLanguage], [20, 10, { en: 20 }, { en: 5, sw: 5, mixed: 5, unclassified: 5, notWritten: 0 }]);
  const { explanation, balanced, ...n } = r.reconciliation;
  assert.deepEqual(n, { customerQuestions: 20, repliesThatConsultedAModel: 6, consultations: 6, consultationsOutsideAConversation: 0, repliesWithoutALedgerRecord: 0, providerRequests: 6, retries: 1, stoppedBeforeSending: 1, inFlight: 0,
    successful: 4, failed: 1, timedOut: 1, outcomeNotRecorded: 0, billable: 4, billingUnresolved: 2 });
  assert.deepEqual([balanced, explanation], [true, 'requests_differ_because_of_retries']); // 6 consultations + 1 retry - 1 never sent = 6 requests
  assert.deepEqual([r.financial.cost.usd, r.financial.providerRequests, r.financial.costPerConfirmedResolved.usd], [0.0022, 6, 0.0022]);
  assert.deepEqual(r.founder, { identifiedUsers: 0, anonymousSessions: 10, conversations: 10, questions: 20, confirmedResolutions: 1, modelConsultationRate: 0.3, expenditure: r.founder.expenditure, topTopics: [{ topic: 'passes', questions: 16 }, { topic: 'payment', questions: 4 }], topUnresolvedTopics: [{ topic: 'payment', questions: 4 }], questionsWithoutATopic: 0 });
  assert.equal(r.founder.expenditure.usd, 0.0022);
  // AI-3B.4: 4 × 0.0003 reported, 0.0005 estimated in the retried one, and the timeout (an older row, no split) whole as estimated.
  const parts = x => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v.usd]));
  assert.deepEqual(parts(r.financial.expenditure), { reported: 0.0012, estimated: 0.001, reserved: 0, counted: 0.0022 });
  const cap = parts(r.financial.budget.expenditure); assert.equal(cap.counted, r.financial.budget.used.usd); assert.ok(Math.abs(cap.reported + cap.estimated + cap.reserved - cap.counted) < 2e-6);
  const i = r.intelligence;
  assert.deepEqual([i.feedback.helpful, i.feedback.unhelpful, i.feedback.repliesRated, i.feedback.repliesNotRated, i.feedback.participationRate], [2, 1, 3, 17, 0.15]);
  assert.deepEqual([i.resolution, i.support.requested, i.support.handoverCompleted, i.repeatedUnresolved.conversations, i.repeatedUnresolved.byTopic], [{ measured: true, conversations: 10, conversationsAnswering: 2, solved: 1, notSolved: 1, unknown: 8, solvedShare: 0.5 }, 1, null, 2, [{ topic: 'payment', conversations: 2 }]]);
  // Kinds of activity never share a request or a cent.
  const by = Object.fromEntries(r.byClass.map(c => [c.trafficClass, [c.providerRequests, c.costUsd]]));
  assert.deepEqual([by[cls], by.synthetic_fixture, by.provider_evaluation, by.staff_simulation, by.automated_test, by.customer, by.uat_tester], [[6, 0.0022], [1, 5], [1, 0.002], [1, 0.004], [1, 0.001], [0, null], [0, null]]);
  // Everything sent again, as a refresh, a retried request or a replayed event would.
  for (const e of [...replay, ...more]) assert.deepEqual(await ev(...e), { recorded: false, reason: 'duplicate' });
  for (let s = 0; s < 10; s += 1) assert.equal((await ev('session_opened', s)).reason, 'duplicate');
  const strip = x => JSON.stringify({ a: x.adoption, r: x.reconciliation, f: x.founder, i: x.intelligence });
  assert.equal(strip(ok(await report())), strip(r));
  // Made-up money is not real money: the cap shown for real activity leaves it out; the made-up screen shows only itself.
  const real = r.financial.budget.used.usd; const made = ok(await report('synthetic_fixture')).financial.budget.used.usd; assert.ok(real < 5 && made >= 5, `${real} ${made}`);
  // Nobody asked: not measured, which is not zero.
  const quiet = ok(await report('customer')); assert.deepEqual([quiet.founder.confirmedResolutions, quiet.intelligence.resolution.solved, quiet.reconciliation.explanation, quiet.reconciliation.balanced], [null, null, 'no_model_used', true]);
});
test('a typed question is labelled and forgotten; a tapped suggestion has no written language', async () => {
  clock.t = Date.parse('2033-06-02T08:00:00Z'); const reply = async () => ({ preview: { kind: 'answer' }, diagnostics: {} }); const session = `s_${run}_typed`;
  await usage.tracked({ trafficClass: 'uat_tester', body: { query: 'Nawezaje kuhakiki pasi yangu?', locale: 'en', usage: { session, turn: 1 } } }, reply);
  await usage.tracked({ trafficClass: 'uat_tester', body: { select: 'what-is-a-pass', locale: 'sw', usage: { session, turn: 2 } } }, reply);
  const kept = await db('AssistantUsageEvent').where('at', '>=', new Date('2033-06-01T00:00:00Z')).where({ type: 'question' }).orderBy('seq');
  assert.deepEqual(kept.map(k => [k.locale, k.questionLanguage]), [['en', 'sw'], ['sw', null]]); assert.ok(!JSON.stringify(kept).includes('kuhakiki'));
  for (const b of [{ type: 'question' }, { type: 'feedback' }]) assert.equal((await usage.clientEvent({ trafficClass: 'uat_tester', body: { ...b, session, turn: 1 } })).error, 'type');
  assert.equal((await usage.clientEvent({ trafficClass: 'uat_tester', body: { type: 'resolution', resolution: 'maybe', session, turn: 1 } })).error, 'resolution');
});

// ── §11 · the comparison report, on made-up replies ──────────────────────────────────────────────────────────────────
test('the comparison: nothing is claimed without results; C and D are read against A, E and F against B, the two sets apart', async () => {
  const none = compareTrial([]); for (const c of ['C', 'D', 'E', 'F']) assert.deepEqual([none.configurations[c].state, none.configurations[c].sets, none.configurations[c].operation], ['not_run', undefined, undefined]);
  const A = none.configurations.A.sets; const B = none.configurations.B.sets; assert.deepEqual([A.benchmark272.n, A.ai3b2Set76.n, A.benchmark272.correct, B.benchmark272.correct], [272, 76, 184, 239]);
  assert.equal(none.languageEffect.benchmark272.correct, 55);
  // Made-up replies that always say "no match": the outcome of the rules stands, so nothing is recovered and nothing broken.
  const rowsAll = (await runTrial(harness())).results; const r = compareTrial(rowsAll);
  for (const c of ['C', 'D', 'E', 'F']) { const e = r.configurations[c]; const base = c < 'E' ? A : B; assert.equal(e.baseline, c < 'E' ? 'A' : 'B');
    for (const k of ['benchmark272', 'ai3b2Set76']) assert.deepEqual([e.sets[k].correct, e.sets[k].recovered, e.sets[k].brokenByTheModel], [base[k].correct, [], []], `${c} ${k}`);
    assert.deepEqual([e.operation.consultations, e.operation.costPerRecoveredAnswerUsd, e.operation.noMatch, e.operation.providerFailures], [e.eligible, null, e.eligible, 0]); }
  // One answer made right and one failure: they show up in one configuration and one set only.
  const wrong = rowsAll.find(x => x.configuration === 'E' && !x.correct && x.set !== 'ai3b2'); const changed = rowsAll.map(x => (x === wrong ? { ...x, used: true, reason: null, outcome: 'correct_answer' } : x));
  const e = compareTrial(changed).configurations; assert.deepEqual([e.E.sets.benchmark272.recovered, e.E.sets.ai3b2Set76.recovered, e.F.sets.benchmark272.recovered], [[wrong.id], [], []]); assert.ok(e.E.operation.costPerRecoveredAnswerUsd > 0);
  assert.deepEqual([compareTrial(rowsAll.slice(1)).configurations.C.state, compareTrial(rowsAll.slice(1)).configurations.C.sets], ['incomplete', undefined], 'a missing answer means no score, not a lower one');
  assert.throws(() => compareTrial([rowsAll[0], rowsAll[0]]), /recorded twice/);
  assert.deepEqual([percentile([5, 1, 3, 2, 4], 50), percentile([5, 1, 3, 2, 4], 95), percentile([], 50)], [3, 5, null]);
  const text = reportText(r, { simulated: true }); assert.match(text, /SIMULATED REPLIES/); assert.match(text, /Few questions reach a model/); assert.match(text, /not a forecast/); assert.ok(!/SIMULATED/.test(reportText(none)));
});

test('§10: the trial runner\'s own emergency stop needs a reason and refuses any database but the trial\'s', () => {
  const run = (...a) => spawnSync(process.execPath, ['src/assistant/evaluation/run-provider-trial.mjs', ...a], { cwd: new URL('..', import.meta.url).pathname, env: process.env, encoding: 'utf8' });
  assert.equal(run('--stop').status, 2);
  const other = run('--stop', '--reason=drill');
  assert.equal(other.status, 1); assert.match(other.stderr, /is not the trial database/);
});
