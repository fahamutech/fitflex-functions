// Flexi AI-3B.2 (brief §3, §9, §10, §12) · the sanitised trial collection, the trial runner, the six configurations.
// No network, no credential, no database: every provider here is a fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { currentDrafts } from '../src/assistant/planning/knowledge-draft-source.mjs';
import { trialCollection, withinTrialCollection, standIns, sentContent, hashOf, TRIAL_WIRE } from '../src/assistant/evaluation/sanitised-trial-collection.mjs';
import { runTrial, FIXTURE_TRANSPORT, DRY_RUN_ENV } from '../src/assistant/evaluation/run-provider-trial.mjs';
import { PROPOSED } from '../src/assistant/evaluation/six-configurations.mjs';
import { syntheticCollection } from '../src/assistant/evaluation/synthetic-evaluation-collection.mjs';
import { createModelConnector, createMemoryLedger, readConnectorConfig, fetchTransport } from '../src/assistant/llm/model-connector.mjs';
import { guardPayload } from '../src/assistant/llm/selection-contract.mjs';
import * as openai from '../src/assistant/llm/providers/openai.mjs';
import * as anthropic from '../src/assistant/llm/providers/anthropic.mjs';
import { decide } from '../src/assistant/knowledge/retrieval-rules.mjs';
import { runEvaluation } from '../src/assistant/evaluation/real-draft-evaluation.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const node = (...args) => execFileSync('node', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
const drafts = currentDrafts(); const collection = trialCollection();
const norm = s => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** A runner over fixtures with its own clock and ledger. */
function fixture({ transport = FIXTURE_TRANSPORT, env = {}, ledger = null } = {}) {
  const clock = { t: 0 }; const sent = []; const book = ledger ?? createMemoryLedger({ now: () => clock.t });
  const sleep = async (ms) => { clock.t += ms; };
  const wrapped = async (r) => { sent.push(r); return transport(r); };
  const e = { ...DRY_RUN_ENV, FLEXI_MODEL_PAYLOAD_SHA256: collection.sha256, ...env };
  const connectorFor = provider => createModelConnector({ config: readConnectorConfig({ ...e, FLEXI_MODEL_PROVIDER: provider }), env: e, ledger: book, transport: wrapped, sleep, now: () => clock.t });
  return { connectorFor, sleep, sent, book };
}

test('§12 the collection holds no draft wording, article key, answer, name, price or number that identifies anyone', () => {
  assert.equal(collection.candidates.length + collection.withheld.length, drafts.length, 'every draft has a stand-in or a reason');
  assert.deepEqual(collection.withheld, [{ articleKey: 'partner-vs-listed-gym', why: 'product_not_live' }]);
  const wording = new Set(drafts.flatMap(d => [d.en, d.sw].filter(Boolean).flatMap(l => [l.title, l.question, l.answer, ...(l.alternatives ?? [])])).filter(Boolean).map(norm));
  for (const c of collection.candidates) {
    assert.deepEqual(Object.keys(c), ['key', 'title', 'question']);
    assert.match(c.key, /^k\d{2}$/);
    assert.ok(!wording.has(norm(c.title)) && !wording.has(norm(c.question)), `${c.key}: not a draft's wording`);
    assert.equal(guardPayload({ question: 'How do I find a gym?', candidates: [c] }).ok, true, c.key);
  }
  const sent = JSON.stringify(sentContent(collection.questions));
  for (const d of drafts.filter(x => x.articleKey.includes('-'))) assert.ok(!sent.includes(d.articleKey), d.articleKey);
  assert.doesNotMatch(sent, /@|\+?255\d|TZS|Tsh|Beem|AzamPay|Selcom|https?:/i);
  for (const q of collection.questions) assert.equal(guardPayload({ question: q.text, candidates: collection.candidates.slice(0, 2) }).ok, true, q.text);
});

test('§12 the hash covers everything that would be sent: one changed letter is another collection', () => {
  assert.equal(hashOf(collection.questions), collection.sha256);
  assert.notEqual(hashOf([{ ...collection.questions[0], text: `${collection.questions[0].text}?` }, ...collection.questions.slice(1)]), collection.sha256);
  assert.equal(JSON.parse(read('src/assistant/evaluation/trial-collection-v1.json')).sha256, collection.sha256);
  const c = collection.candidates[0]; const question = collection.questions[0].text;
  assert.equal(withinTrialCollection(collection, { question, candidates: [c] }), true);
  for (const bad of [{ question: 'Another question', candidates: [c] }, { question, candidates: [] }, { question, candidates: [{ ...c, title: 'x' }] }, { question, candidates: [{ ...c, note: 'x' }] }, { question, candidates: [{ key: 'find-gym', title: 'x', question: 'y' }] }]) assert.equal(withinTrialCollection(collection, bad), false);
  assert.equal(TRIAL_WIRE.back('k99'), null, 'a code that was never given out leads nowhere');
  assert.equal(TRIAL_WIRE.out({ articleKey: 'partner-vs-listed-gym' }), null);
});

test('§9 the generated files are current and the 272-question benchmark is the one AI-3B.1 froze', () => {
  node('src/assistant/evaluation/build-trial-collection.mjs', '--check');
  node('src/assistant/evaluation/build-ai3b2-comparison.mjs', '--check');
  node('src/assistant/evaluation/build-evaluation-version.mjs', 'ai3b2-v1', '--check');
  assert.equal(syntheticCollection(drafts).sha256, 'f0e784cc4bb1fcb99a0ee1ca7ae6092df34345f6f18171317f3d719c4ab504b3');
  const r = JSON.parse(read('src/assistant/evaluation/ai3b2-comparison.json'));
  assert.deepEqual([r.realProviderRequests, r.actualExpenditureUsd, r.questions.benchmark], [0, 0, 272]);
  for (const k of ['C', 'D', 'E', 'F']) assert.deepEqual([r.configurations[k].ran, r.configurations[k].accuracy, r.configurations[k].actualCostUsd], [false, null, 0], `${k} claims no result`);
  for (const k of ['B', 'E', 'F']) assert.equal(r.configurations[k].simulation, true, `${k} is labelled a simulation`);
  assert.equal(r.notConsulted28.questions.length, 28);
  assert.equal(r.configurations.B.benchmark.all.directIncorrect, 0, 'no wrong direct answer in the proposed-language simulation');
  assert.ok(r.oneFullRun.mostRequestsWithOneRetryEach < 1000 && r.oneFullRun.projectedCostUsd < 10);
});

test('§12 the runner sends each question once per configuration, stand-ins only, and a repeated run sends nothing twice', async () => {
  const f = fixture(); const kept = [];
  const out = await runTrial({ ...f, onResult: r => kept.push(r) });
  assert.equal(out.ended, null);
  assert.equal(out.results.length, collection.questions.reduce((n, q) => n + q.configurations.length, 0));
  assert.equal(f.sent.length, out.results.length);
  assert.ok(out.results.every(r => r.consulted && r.attempts === 1 && r.requestId === 'req_fixture'));
  const wire = f.sent.map(s => (typeof s.body === 'string' ? s.body : JSON.stringify(s.body))).join('\n');
  for (const d of drafts.filter(x => x.articleKey.includes('-'))) assert.ok(!wire.includes(d.articleKey), d.articleKey);
  for (const d of drafts) assert.ok(!wire.includes(d.en.answer.slice(0, 50)));
  const again = fixture(); const second = await runTrial({ ...again, done: new Set(kept.map(r => `${r.configuration}|${r.id}`)) });
  assert.deepEqual([second.results.length, second.skipped, again.sent.length], [0, kept.length, 0]);
});

test('§12 a limit, the cap, the emergency stop or the provider\'s own spending cap ends the run at once', async () => {
  const limited = fixture({ env: { FLEXI_MODEL_TRIAL_REQUEST_LIMIT: '10' } });
  assert.equal((await runTrial(limited)).ended, 'trial_request_limit_reached');
  assert.ok(limited.sent.length <= 10 && limited.sent.length >= 9, `${limited.sent.length} sent`);
  const capped = fixture({ env: { FLEXI_MODEL_SPEND_CAP_USD: '0.002' } });
  assert.equal((await runTrial(capped)).ended, 'spending_cap_reached');
  assert.ok((await capped.book.totals()).spentUsd <= 0.002);
  const book = createMemoryLedger(); let n = 0;
  const stopping = fixture({ ledger: { ...book, stopped: async () => n >= 5 }, transport: async (r) => { n += 1; return FIXTURE_TRANSPORT(r); } });
  assert.equal((await runTrial(stopping)).ended, 'emergency_stop');
  assert.equal(stopping.sent.length, 5);
  assert.equal((await runTrial(fixture({ env: { FLEXI_MODEL_KILL_SWITCH: 'true' } }))).ended, 'kill_switch');
});

test('§13 without approval the connected run does not start, whatever is asked', () => {
  const env = { PATH: process.env.PATH };
  for (const args of [[], ['--connected', '--provider=anthropic', '--out=/dev/null']]) {
    assert.throws(() => execFileSync('node', ['src/assistant/evaluation/run-provider-trial.mjs', ...args], { cwd: root, env, encoding: 'utf8', stdio: 'pipe' }), e => e.status > 0 && /Not started: connector_off. Nothing was sent|Say --dry-run/.test(e.stderr));
  }
});

test('§12 provider errors: an exhausted balance or spend limit is final, a plain rate limit is retried, and "do not retry" is obeyed', async () => {
  const o = (status, error, headers = {}) => openai.readResponse({ status, headers, json: { error } });
  assert.equal(o(429, { code: 'rate_limit_exceeded' }, { 'retry-after-ms': '700' }).retryable, true);
  assert.equal(o(429, { code: 'rate_limit_exceeded' }, { 'retry-after-ms': '700' }).retryAfterMs, 700);
  for (const code of ['credit_balance_exhausted', 'organization_usage_limit_exceeded', 'insufficient_quota']) assert.equal(o(429, { code }).retryable, false, code);
  assert.equal(o(503, {}, { 'x-should-retry': 'false' }).retryable, false);
  const a = (status, headers = {}) => anthropic.readResponse({ status, headers, json: { type: 'error', error: { type: 'overloaded_error' } } });
  assert.equal(a(529).retryable, true);
  assert.equal(a(529, { 'x-should-retry': 'false' }).retryable, false);
  // The transport passes on those headers and no others.
  const headers = new Headers({ 'retry-after': '1', 'retry-after-ms': '700', 'x-should-retry': 'false', 'set-cookie': 'a=b', 'request-id': 'r' });
  const reply = await fetchTransport(async () => ({ status: 429, headers, json: async () => ({}), text: async () => '{}' }))({ url: 'https://api.anthropic.com/v1/messages', method: 'POST', headers: {}, body: '{}', timeoutMs: 1000 });
  assert.equal(reply.headers['x-should-retry'], 'false'); assert.equal(reply.headers['retry-after-ms'], '700'); assert.equal(reply.headers['set-cookie'], undefined);
});

test('§3 looking for something is not deleting it; deleting still stops a consultation', () => {
  const c = [collection.candidates[0]];
  for (const q of ['Natafuta gym karibu na nyumbani', 'Natafutaje gym?', 'Tunatafuta trainer', 'Unatafuta nini?']) assert.equal(guardPayload({ question: q, candidates: c }).ok, true, q);
  for (const q of ['Nataka kufuta akaunti yangu', 'Nitafuta akaunti yangu', 'Futa akaunti', 'Naomba kusitisha pass yangu']) assert.equal(guardPayload({ question: q, candidates: c }).reason, 'sensitive_subject_in_question', q);
});

test('§3 registering "as a member" is the member journey in the proposed-language simulation, never the gym owner\'s', () => {
  const ask = (text) => { let r = null; runEvaluation((a) => { r = decide({ ...a, lexicon: PROPOSED }); return r; }, drafts, [{ id: 'x', text, language: 'sw', role: null, expect: 'answer', accept: [] }]); return r.customer; };
  for (const q of ['Nataka kujisajili kama mwanachama wa gym', 'Nataka kujiunga kama mwanachama']) {
    const r = ask(q); assert.equal(r.article?.articleKey, 'create-account', q);
  }
  assert.equal(ask('Nataka kujisajili').article ?? null, null, 'a plain request still asks which journey');
});
