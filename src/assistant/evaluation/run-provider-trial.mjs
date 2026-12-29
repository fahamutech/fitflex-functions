#!/usr/bin/env node
// Flexi AI-3B.2 (brief §9, §12), AI-3B.3 (§2, §9, §10) · runs configurations C to F over the approved trial manifest.
//
//   node src/assistant/evaluation/run-provider-trial.mjs --dry-run              fixtures only: no network, no credential, USD 0
//   node src/assistant/evaluation/run-provider-trial.mjs --connected --provider=anthropic --out=<file.jsonl>
//   ... --connected --provider=anthropic --out=<the same file> --first         the first question only, then it ends (AI-3B.4)
//   ... --preflight --provider=anthropic --out=<the same file>                 every check of --connected, and sends nothing
//   node src/assistant/evaluation/run-provider-trial.mjs --stop --reason="..."     the emergency stop, from any window (--lift-stop undoes it)
//
// NOT AUTHORISED: --connected needs the owner's separate approval. Every gate of the connector must also be open in the
// trial environment (model-connector.mjs), and the approved hash must be this manifest's. Nothing here opens a gate.
//
// One line per question and configuration is written as soon as it is known, so an interrupted run loses nothing: run again
// with the same file and what is recorded is not sent again. The database also refuses to send one approved question twice,
// so a crash between sending and writing loses that one answer and never pays for it again. A limit, the cap, the emergency
// stop or one of the numeric stop rules (trial-watch.mjs) ends the run at once.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { runEvaluation } from './real-draft-evaluation.mjs';
import { classify } from './quality-targets.mjs';
import { isCorrect, zeroTolerance } from './evaluation-metrics.mjs';
import { TRIAL_WIRE } from './sanitised-trial-collection.mjs';
import { trialManifest, configurationProblem, payloadProblem, trialRefOf } from './trial-manifest.mjs';
import { createTrialWatch } from './trial-watch.mjs';
import { CONFIGURATIONS, evaluationSets, rulesOf, cautious } from './six-configurations.mjs';
import { discoveryWithModel } from '../llm/controlled-discovery.mjs';
import { createModelConnector, createMemoryLedger, readConnectorConfig, connectorClosed, fetchTransport, PROVIDERS } from '../llm/model-connector.mjs';

/** Reasons that end a run. Asking the next question would meet the same refusal. */
export const RUN_ENDS = Object.freeze(['trial_request_limit_reached', 'spending_cap_reached', 'emergency_stop', 'kill_switch', 'provider_spend_cap', 'ledger_unavailable']);

/**
 * @param {object} o { connectorFor(provider), configurations, done?: Set<'C|question id'>, onResult?, sleep?, waitMs?, totals?: the ledger's totals, onStop?(reason), limit?: end after this many new answers }
 * @returns {{ results, ended: null | reason, skipped }}   `ended` names a limit (RUN_ENDS), a stop rule (STOP_RULES) or a configuration that is not the approved one
 */
export async function runTrial({ connectorFor, configurations = ['C', 'D', 'E', 'F'], done = new Set(), onResult = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), waitMs = 5000, purpose = 'trial', totals = null, onStop = async () => {}, limit = Infinity }) {
  const manifest = trialManifest(); const drafts = currentDrafts(); const watch = createTrialWatch();
  const scenarios = new Map(evaluationSets(drafts).flatMap(s => s.scenarios).map(s => [s.id, s]));
  const results = []; let skipped = 0;
  for (const code of configurations) {
    const cfg = CONFIGURATIONS[code]; const connector = connectorFor(cfg.provider);
    const loose = configurationProblem(connector.config, cfg.provider);
    if (loose) return { results, ended: loose, skipped };
    // The last check before the wire: exactly what the manifest holds for this scenario and this configuration, once.
    let current = null;
    const guarded = { config: connector.config, consult: async (p) => {
      const problem = payloadProblem(manifest, { ...p, scenarioId: current, configuration: code });
      return problem ? { consulted: false, reason: problem } : connector.consult({ ...p, trialRef: trialRefOf(manifest, code, current) });
    } };
    const run = discoveryWithModel({ decide: rulesOf(cfg.language), connector: guarded, cautious, wire: TRIAL_WIRE });
    for (const q of manifest.questions.filter(x => x.configurations.includes(code))) {
      if (done.has(`${code}|${q.id}`)) { skipped += 1; continue; }
      const scenario = scenarios.get(q.id); current = q.id;
      let args = null; runEvaluation((a) => { args = a; return rulesOf(cfg.language)(a); }, drafts, [scenario]); // the same caller and rows as every other configuration
      let r = await run(args, { purpose });
      for (let n = 0; n < 24 && r.diagnostics.model?.reason === 'rate_limited'; n += 1) { await sleep(waitMs); r = await run(args, { purpose }); }
      const m = r.diagnostics.model ?? {};
      // Not asked: nothing is recorded as an answer and the run ends, except for a question whose answer was lost in a
      // crash. That one is written down as lost (`consulted: false`), and its configuration is reported as incomplete.
      if (!m.consulted && m.reason !== 'already_sent') return { results, ended: m.reason ?? 'the_rules_would_not_ask', skipped };
      const [scored] = runEvaluation(() => r, drafts, [scenario]); const outcome = classify(scenario, scored.seen);
      const row = { configuration: code, id: q.id, set: q.set, language: q.language, provider: cfg.provider, model: connector.config.models?.[cfg.provider] ?? null, simulation: cfg.simulation === true, outcome, correct: isCorrect(outcome), shown: scored.seen.shown, seen: scored.seen,
        consulted: m.consulted === true, used: m.used === true, reason: m.reason ?? null, attempts: m.attempts ?? 0, usage: m.usage ?? null, costUsd: m.costUsd ?? 0, countedUsd: m.countedUsd ?? 0, outcomes: m.outcomes ?? null, servedModel: m.servedModel ?? null, latencyMs: m.latencyMs ?? null, requestId: m.requestId ?? null };
      results.push(row); await onResult(row);
      if (RUN_ENDS.includes(m.reason)) return { results, ended: m.reason, skipped };
      const breaches = m.used ? Object.values(zeroTolerance([{ scenario, seen: scored.seen, outcome }])).reduce((a, b) => a + b, 0) : 0;
      const stop = watch.after(m, { approvedModel: connector.config.models[cfg.provider], totals: totals ? await totals() : null, breaches });
      if (stop) { await onStop(stop); return { results, ended: stop, skipped }; }
      if (results.length >= limit) return { results, ended: 'asked_for_no_more', skipped };
    }
  }
  return { results, ended: null, skipped };
}

/** The only databases the trial may use. */
export const TRIAL_DATABASE = /^fitflex_ci_flexi_trial(_[a-z0-9]+)?$/;

/**
 * Why the trial's own database may not be used, or null. The counts and the money live in it, so it is one database kept for
 * the trial alone: not one that test runs drop and make again. If answers are recorded that its ledger does not know, the
 * database was replaced, the counts would start again from nothing, and nothing is sent.
 */
export function ledgerProblem({ databaseName, consultations, otherPurposes, recorded }) {
  if (!TRIAL_DATABASE.test(databaseName ?? '')) return 'not_the_trial_database';
  if (otherPurposes > 0) return 'the_trial_database_holds_other_records';
  if (recorded > consultations) return 'the_ledger_lost_records';
  return null;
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

/**
 * The emergency stop from any window, on the trial's own database (which has no portal). Needs no key and sends nothing.
 * Both together mean stop. Lifting it opens no other gate.
 */
async function emergencyStop({ stop, reason }) {
  if (!reason || reason.trim().length < 3) { console.error('Say why: --reason="...".'); return 2; }
  const { db } = await import('../../infra/knex-store.mjs'); const { createDbLedger } = await import('../llm/usage-ledger.mjs');
  try {
    const [{ name }] = (await db.raw('select current_database() as name')).rows;
    if (!TRIAL_DATABASE.test(name)) { console.error(`Refused: "${name}" is not the trial database.`); return 1; }
    const c = await createDbLedger(db).setStopped(stop, { by: 'trial-operator', reason: reason.trim() });
    console.log(c.stopped ? `STOPPED on ${name}: no further request can be sent, also after a restart.` : `The stop is lifted on ${name}. Every other gate is unchanged.`);
    return 0;
  } finally { await db.destroy(); }
}

async function main() {
  const arg = n => process.argv.find(a => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? null;
  const manifest = trialManifest();
  if (process.argv.includes('--dry-run')) {
    const clock = { t: 0 }; const ledger = createMemoryLedger({ now: () => clock.t }); const sleep = async (ms) => { clock.t += ms; };
    const connectorFor = provider => createModelConnector({ config: readConnectorConfig({ ...DRY_RUN_ENV, FLEXI_MODEL_PROVIDER: provider, FLEXI_MODEL_PAYLOAD_SHA256: manifest.sha256 }), env: DRY_RUN_ENV, ledger, transport: FIXTURE_TRANSPORT, sleep, now: () => clock.t });
    const out = await runTrial({ connectorFor, sleep, totals: ledger.totals }); const t = await ledger.totals();
    console.log(`DRY RUN, FIXTURE REPLIES. Not a result for any provider. ${out.results.length} answers, ${t.requests} fixture requests, ended: ${out.ended ?? 'complete'}. Nothing was sent. USD 0.`);
    return;
  }
  if (process.argv.includes('--stop') || process.argv.includes('--lift-stop')) { process.exitCode = await emergencyStop({ stop: process.argv.includes('--stop'), reason: arg('reason') }); return; }
  const preflight = process.argv.includes('--preflight');
  if (!preflight && !process.argv.includes('--connected')) { console.error('Say --dry-run (fixtures) or --connected (needs the owner\'s approval).'); process.exit(2); }
  const provider = arg('provider'); const file = arg('out'); const config = readConnectorConfig(process.env);
  const closed = connectorClosed(config) ?? (config.provider !== provider ? 'not_the_configured_provider' : null) ?? (config.approvedPayloadSha256 !== manifest.sha256 ? 'approved_payload_is_not_this_collection' : null) ?? configurationProblem(config) ?? (!file ? 'no_output_file' : null);
  if (closed) { console.error(`Not started: ${closed}. Nothing was sent.`); process.exit(1); }
  const { db } = await import('../../infra/knex-store.mjs'); const { createDbLedger } = await import('../llm/usage-ledger.mjs');
  const done = new Set(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(r => `${r.configuration}|${r.id}`) : []);
  const ledger = createDbLedger(db);
  const [{ name }] = (await db.raw('select current_database() as name')).rows; const [{ n }] = await db('AssistantModelUsage').whereNot('purpose', 'trial').count({ n: '*' });
  const wrong = ledgerProblem({ databaseName: name, consultations: (await ledger.totals()).consultations, otherPurposes: Number(n), recorded: done.size });
  if (wrong) { console.error(`Not started: ${wrong}. Nothing was sent.`); await db.destroy(); process.exit(1); }
  if (preflight) {
    const c = await ledger.control(); const keyed = Boolean(String(process.env[PROVIDERS[provider].meta.credentialEnv] ?? '').trim()); const t = await ledger.totals();
    const ready = keyed && !c.stopped;
    console.log(`${ready ? 'READY' : 'NOT READY'}: ${provider} ${config.models[provider]}, manifest ${manifest.sha256.slice(0, 12)}, database ${name}. Key in this window: ${keyed ? 'yes' : 'no'}. Emergency stop: ${c.stopped ? 'SET' : 'not set'}. Recorded answers in the file: ${done.size}. Requests so far ${t.requests}, counted USD ${t.spentUsd}. Nothing was sent.`);
    await db.destroy(); process.exitCode = ready ? 0 : 1; return;
  }
  const connector = createModelConnector({ config, env: process.env, ledger, transport: fetchTransport() });
  const out = await runTrial({ connectorFor: () => connector, configurations: Object.keys(CONFIGURATIONS).filter(c => CONFIGURATIONS[c].provider === provider), done, limit: process.argv.includes('--first') ? 1 : Infinity, onResult: r => fs.appendFileSync(file, `${JSON.stringify(r)}\n`),
    totals: ledger.totals, onStop: reason => ledger.setStopped(true, { by: 'run-provider-trial', reason }) });
  const t = await ledger.totals();
  console.log(`${out.results.length} new answers, ${out.skipped} already recorded, ended: ${out.ended ?? 'complete'}. Requests so far ${t.requests}, spent USD ${t.spentUsd}, held USD ${t.reservedUsd}.`);
  await db.destroy();
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
