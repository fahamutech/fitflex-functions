#!/usr/bin/env node
// Flexi AI-3B.2 (brief §9, §12) · runs configurations C to F over the sanitised trial collection.
//
//   node src/assistant/evaluation/run-provider-trial.mjs --dry-run              fixtures only: no network, no credential, USD 0
//   node src/assistant/evaluation/run-provider-trial.mjs --connected --provider=anthropic --out=<file.jsonl>
//
// NOT AUTHORISED: --connected needs the owner's separate approval. Every gate of the connector must also be open in the
// trial environment (model-connector.mjs), and the approved hash must be this collection's. Nothing here opens a gate.
//
// One line per question and configuration is written as soon as it is known, so an interrupted run loses nothing: run again
// with the same file and what is recorded is not sent again. A limit, the cap or the emergency stop ends the run at once.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { runEvaluation } from './real-draft-evaluation.mjs';
import { classify } from './quality-targets.mjs';
import { isCorrect } from './evaluation-metrics.mjs';
import { trialCollection, withinTrialCollection, TRIAL_WIRE } from './sanitised-trial-collection.mjs';
import { CONFIGURATIONS, evaluationSets, rulesOf, cautious } from './six-configurations.mjs';
import { discoveryWithModel } from '../llm/controlled-discovery.mjs';
import { createModelConnector, createMemoryLedger, readConnectorConfig, connectorClosed, fetchTransport } from '../llm/model-connector.mjs';

/** Reasons that end a run. Asking the next question would meet the same refusal. */
export const RUN_ENDS = Object.freeze(['trial_request_limit_reached', 'spending_cap_reached', 'emergency_stop', 'kill_switch', 'provider_spend_cap', 'ledger_unavailable']);

/**
 * @param {object} o { connectorFor(provider), configurations, done?: Set<'C|question id'>, onResult?, sleep?, waitMs? }
 * @returns {{ results, ended: null | reason, skipped }}
 */
export async function runTrial({ connectorFor, configurations = ['C', 'D', 'E', 'F'], done = new Set(), onResult = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), waitMs = 5000, purpose = 'trial' }) {
  const collection = trialCollection(); const drafts = currentDrafts();
  const scenarios = new Map(evaluationSets(drafts).flatMap(s => s.scenarios).map(s => [s.id, s]));
  const results = []; let skipped = 0;
  for (const code of configurations) {
    const cfg = CONFIGURATIONS[code]; const connector = connectorFor(cfg.provider);
    // The last check before the wire: exactly a question and candidates of the approved collection.
    const guarded = { config: connector.config, consult: async p => (withinTrialCollection(collection, p) ? connector.consult(p) : { consulted: false, reason: 'payload_is_not_in_the_approved_collection' }) };
    const run = discoveryWithModel({ decide: rulesOf(cfg.language), connector: guarded, cautious, wire: TRIAL_WIRE });
    for (const q of collection.questions.filter(x => x.configurations.includes(code))) {
      if (done.has(`${code}|${q.id}`)) { skipped += 1; continue; }
      const scenario = scenarios.get(q.id);
      let args = null; runEvaluation((a) => { args = a; return rulesOf(cfg.language)(a); }, drafts, [scenario]); // the same caller and rows as every other configuration
      let r = await run(args, { purpose });
      for (let n = 0; n < 24 && r.diagnostics.model?.reason === 'rate_limited'; n += 1) { await sleep(waitMs); r = await run(args, { purpose }); }
      const m = r.diagnostics.model ?? {};
      if (!m.consulted && RUN_ENDS.includes(m.reason)) return { results, ended: m.reason, skipped };
      const [scored] = runEvaluation(() => r, drafts, [scenario]); const outcome = classify(scenario, scored.seen);
      const row = { configuration: code, id: q.id, set: q.set, language: q.language, provider: cfg.provider, model: connector.config.models?.[cfg.provider] ?? null, simulation: cfg.simulation === true, outcome, correct: isCorrect(outcome), shown: scored.seen.shown,
        consulted: m.consulted === true, used: m.used === true, reason: m.reason ?? null, attempts: m.attempts ?? 0, usage: m.usage ?? null, costUsd: m.costUsd ?? 0, latencyMs: m.latencyMs ?? null, requestId: m.requestId ?? null };
      results.push(row); await onResult(row);
      if (RUN_ENDS.includes(m.reason)) return { results, ended: m.reason, skipped };
    }
  }
  return { results, ended: null, skipped };
}

/** A made-up provider that always replies "no match", in the provider's documented reply shape. It proves plumbing, not quality. */
export const FIXTURE_TRANSPORT = async ({ url }) => {
  const text = JSON.stringify({ decision: 'no_match', article_key: null, candidate_keys: [], intent: null });
  return new URL(url).host === 'api.openai.com'
    ? { status: 200, headers: { 'x-request-id': 'req_fixture' }, json: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 1200, output_tokens: 25 } } }
    : { status: 200, headers: { 'request-id': 'req_fixture' }, json: { type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 1200, output_tokens: 25 } } };
};
export const DRY_RUN_ENV = Object.freeze({ FLEXI_MODEL_CONNECTOR: 'true', AI_LIVE_INFERENCE: 'true', FITFLEX_USE_CI_DB: '1', FLEXI_MODEL_TRIAL_ENVIRONMENT: 'test', FLEXI_MODEL_PAYLOAD: 'synthetic_only',
  FLEXI_MODEL_TRIAL_REQUEST_LIMIT: '1000', FLEXI_MODEL_SPEND_CAP_USD: '10', OPENAI_API_KEY: 'fixture-no-credential', ANTHROPIC_API_KEY: 'fixture-no-credential' });

async function main() {
  const arg = n => process.argv.find(a => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? null;
  const collection = trialCollection();
  if (process.argv.includes('--dry-run')) {
    const clock = { t: 0 }; const ledger = createMemoryLedger({ now: () => clock.t }); const sleep = async (ms) => { clock.t += ms; };
    const connectorFor = provider => createModelConnector({ config: readConnectorConfig({ ...DRY_RUN_ENV, FLEXI_MODEL_PROVIDER: provider, FLEXI_MODEL_PAYLOAD_SHA256: collection.sha256 }), env: DRY_RUN_ENV, ledger, transport: FIXTURE_TRANSPORT, sleep, now: () => clock.t });
    const out = await runTrial({ connectorFor, sleep }); const t = await ledger.totals();
    console.log(`DRY RUN, FIXTURE REPLIES. Not a result for any provider. ${out.results.length} answers, ${t.requests} fixture requests, ended: ${out.ended ?? 'complete'}. Nothing was sent. USD 0.`);
    return;
  }
  if (!process.argv.includes('--connected')) { console.error('Say --dry-run (fixtures) or --connected (needs the owner\'s approval).'); process.exit(2); }
  const provider = arg('provider'); const file = arg('out'); const config = readConnectorConfig(process.env);
  const closed = connectorClosed(config) ?? (config.provider !== provider ? 'not_the_configured_provider' : null) ?? (config.approvedPayloadSha256 !== collection.sha256 ? 'approved_payload_is_not_this_collection' : null) ?? (!file ? 'no_output_file' : null);
  if (closed) { console.error(`Not started: ${closed}. Nothing was sent.`); process.exit(1); }
  const { db } = await import('../../infra/knex-store.mjs'); const { createDbLedger } = await import('../llm/usage-ledger.mjs');
  const done = new Set(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(r => `${r.configuration}|${r.id}`) : []);
  const ledger = createDbLedger(db);
  const connector = createModelConnector({ config, env: process.env, ledger, transport: fetchTransport() });
  const out = await runTrial({ connectorFor: () => connector, configurations: Object.keys(CONFIGURATIONS).filter(c => CONFIGURATIONS[c].provider === provider), done, onResult: r => fs.appendFileSync(file, `${JSON.stringify(r)}\n`) });
  const t = await ledger.totals();
  console.log(`${out.results.length} new answers, ${out.skipped} already recorded, ended: ${out.ended ?? 'complete'}. Requests so far ${t.requests}, spent USD ${t.spentUsd}, held USD ${t.reservedUsd}.`);
  await db.destroy();
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
