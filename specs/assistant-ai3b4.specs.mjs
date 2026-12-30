// Flexi AI-3B.4 · what the corrections must keep true. No network, no provider, no credential.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { KNOWLEDGE_COPY_AI3B3 } from '../src/assistant/knowledge/knowledge-copy.mjs';
import { ai3b3WordingEntries } from '../src/assistant/planning/ai3b3-customer-wording.mjs';
import { createDbLedger } from '../src/assistant/llm/usage-ledger.mjs';
import { createMemoryLedger, createModelConnector, readConnectorConfig } from '../src/assistant/llm/model-connector.mjs';
import { runTrial, DRY_RUN_ENV, FIXTURE_TRANSPORT } from '../src/assistant/evaluation/run-provider-trial.mjs';
import { trialManifest } from '../src/assistant/evaluation/trial-manifest.mjs';
import { compareTrial, reportText, signTest } from '../src/assistant/evaluation/trial-comparison.mjs';

const manifest = trialManifest(); const run = `ai3b4_${randomUUID().slice(0, 8)}`;
after(async () => { await db('AssistantModelUsage').where({ purpose: run }).del(); await db.destroy(); });

test('§2: no payment reply says whether a request exists or a payment was reversed, in either language; all stay unapproved', () => {
  const claims = /none has been|nothing has been|has(?: not|n't)? been (?:requested|reversed|refunded|sent)|no (?:request|refund|reversal) (?:has|was|exists)|hakuna ombi|hakuna kilicho|halijatumwa|hujaomba|(?:ime|yame|li|hai|haya)(?:ja)?(?:tenguliwa|rejeshwa|rudishwa)/i;
  assert.match('na hakuna ombi lililotumwa', claims); assert.match('and none has been requested', claims);
  for (const e of ai3b3WordingEntries().filter(x => x.key.startsWith('knowledge.reply.'))) { for (const t of [e.english, e.ai.text]) assert.doesNotMatch(t, claims, e.key); assert.equal(e.existing, null); }
  const sw = k => ai3b3WordingEntries().find(e => e.key.endsWith(`.${k}`)).ai.text;
  for (const k of ['payRefundRequest', 'payReversal']) { assert.match(KNOWLEDGE_COPY_AI3B3[k].en, /can't start or approve .*through this chat/); assert.match(KNOWLEDGE_COPY_AI3B3[k].en, /follow up on an existing request/); assert.match(sw(k), /siwezi kuanzisha wala kuidhinisha ombi/); assert.match(sw(k), /kufuatilia ombi ulilokwisha kutuma/); assert.match(KNOWLEDGE_COPY_AI3B3[k].sw, /^\[SW PENDING NATIVE REVIEW\] /); }
});

test('§3: a settled cost keeps apart what the provider reported and what it did not', async () => {
  const env = { ...DRY_RUN_ENV, FLEXI_MODEL_PROVIDER: 'anthropic', FLEXI_MODEL_PAYLOAD_SHA256: manifest.sha256 }; const start = await createDbLedger(db).totals(); let n = 0;
  const transport = async () => { n += 1; if (n === 1) return { status: 529, headers: {}, json: { type: 'error', error: { type: 'overloaded_error' } } }; if (n === 3) throw Object.assign(new Error('x'), { name: 'AbortError' }); return FIXTURE_TRANSPORT({ url: 'https://api.anthropic.com/v1/messages' }); };
  const c = createModelConnector({ env, ledger: createDbLedger(db), sleep: async () => {}, transport, config: { ...readConnectorConfig(env), trialRequestLimit: start.requests + 100, ratePerMinute: start.requestsLastMinute + 100, spendCapUsd: start.spentUsd + start.reservedUsd + 1 } });
  const ask = q => c.consult({ question: q, candidates: manifest.candidates.slice(0, 3), purpose: run });
  assert.deepEqual([(await ask('Synthetic retried?')).attempts, (await ask('Synthetic timed out?')).reason], [2, 'timeout']); assert.equal(n, 3, 'a timeout is not retried');
  const [retried, timed] = await db('AssistantModelUsage').where({ purpose: run }).orderBy('seq');
  assert.ok(Math.abs(retried.actualUsd - retried.unreportedUsd - 0.0001325) < 1.1e-6, 'the fixture usage: 1,200 in, 25 out'); assert.ok(Number(retried.unreportedUsd) > 0);
  assert.equal(timed.unreportedUsd, timed.actualUsd, 'a timeout reported nothing: all of it is the most it can have cost');
  await assert.rejects(db('AssistantModelUsage').where({ id: timed.id }).update({ unreportedUsd: 5 }), /unreported_ck/);
});

test('§6: the first request of each provider is one of the 176 and is not sent again when the run continues', async () => {
  let t = 0; const ledger = createMemoryLedger({ now: () => t }); const sleep = async (ms) => { t += ms; }; const sent = [];
  const connectorFor = provider => createModelConnector({ config: readConnectorConfig({ ...DRY_RUN_ENV, FLEXI_MODEL_PROVIDER: provider, FLEXI_MODEL_PAYLOAD_SHA256: manifest.sha256 }), env: DRY_RUN_ENV, ledger, sleep, now: () => t, transport: async (r) => { sent.push(r.url + JSON.stringify(r.body)); return FIXTURE_TRANSPORT(r); } });
  const file = []; const go = (configurations, limit) => runTrial({ connectorFor, configurations, sleep, totals: ledger.totals, limit, done: new Set(file.map(r => `${r.configuration}|${r.id}`)), onResult: r => file.push(r) });
  for (const [configurations, want] of [[['D', 'F'], 1], [['C', 'E'], 2]]) { const o = await go(configurations, 1); assert.deepEqual([o.ended, o.results.length, sent.length], ['asked_for_no_more', 1, want]); }
  for (const configurations of [['D', 'F'], ['C', 'E']]) { const o = await go(configurations); assert.deepEqual([o.ended, o.results.length, o.skipped], [null, 87, 1]); }
  assert.deepEqual([sent.length, file.length, (await ledger.totals()).requests], [176, 176, 176]); assert.equal(new Set(file.map(r => `${r.configuration}|${r.id}`)).size, 176);
});

test('§6: the check before the run sends nothing and says what is missing', () => {
  const go = extra => spawnSync(process.execPath, ['src/assistant/evaluation/run-provider-trial.mjs', '--preflight', '--provider=anthropic', '--out=/nonexistent/x.jsonl'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, ...extra }, encoding: 'utf8' });
  assert.match(go({}).stderr, /connector_off\. Nothing was sent/);
  const open = { ...DRY_RUN_ENV, FLEXI_MODEL_PROVIDER: 'anthropic', FLEXI_MODEL_PAYLOAD_SHA256: manifest.sha256 };
  assert.match(go({ ...open, ANTHROPIC_API_KEY: '' }).stderr, /no_credential/); assert.match(go({ ...open, FLEXI_MODEL_PAYLOAD_SHA256: 'a'.repeat(64) }).stderr, /approved_payload_is_not_this_collection/);
  assert.match(go(open).stderr, /not_the_trial_database/);
});

test('§7: an unsafe answer is named and bars a recommendation; too few changes are called too few', async () => {
  assert.deepEqual([signTest(0, 0), signTest(1, 0), signTest(5, 0), signTest(6, 0), signTest(3, 3)], [1, 1, 0.0625, 0.03125, 1]);
  const none = compareTrial([]); assert.equal(none.configurations.C.evidence, undefined); const text = reportText(none); assert.match(text, /## Unsafe answers/); assert.match(text, /- C: not run/); assert.match(text, /Incorrect direct answers/); assert.match(text, /Irrelevant clarifications/);
  assert.deepEqual([none.configurations.A.unsafe, none.configurations.A.mayBeRecommended], [[], true]);
  let t = 0; const ledger = createMemoryLedger({ now: () => t }); const sleep = async (ms) => { t += ms; };
  const rows = (await runTrial({ sleep, configurations: ['D'], connectorFor: p => createModelConnector({ config: readConnectorConfig({ ...DRY_RUN_ENV, FLEXI_MODEL_PROVIDER: p, FLEXI_MODEL_PAYLOAD_SHA256: manifest.sha256 }), env: DRY_RUN_ENV, ledger, sleep, now: () => t, transport: FIXTURE_TRANSPORT }) })).results;
  const D = compareTrial(rows).configurations.D; assert.deepEqual([D.evidence.gained, D.evidence.lost, D.evidence.enoughToSayItDiffers], [0, 0, false]);
});
