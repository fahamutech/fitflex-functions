// Flexi AI-3B.1 · the model connector: ONE door to an external language model, shut by default.
//
// Nothing here is reachable from a customer route. It sits behind the staff retrieval lab and the offline evaluation.
// In AI-3B.1 it is exercised only with mocked transports: no request leaves this machine and nothing is spent.
//
// A call is made only when EVERY one of these holds, checked in this order, each refusal named in the audit record:
//   1  the connector is switched on                      FLEXI_MODEL_CONNECTOR=true            (default: off)
//   2  the emergency switch is not set                   FLEXI_MODEL_KILL_SWITCH               (anything but unset/false stops it)
//   3  live inference is allowed                         AI_LIVE_INFERENCE=true                (the AI-1 switch; default: off)
//   4  the environment is the approved trial one         FLEXI_MODEL_TRIAL_ENVIRONMENT equals the resolved environment, and is never "production"
//   5  only synthetic payloads are declared              FLEXI_MODEL_PAYLOAD=synthetic_only
//   6  a provider is chosen and it has a credential      FLEXI_MODEL_PROVIDER=openai|anthropic; the key is read from the environment at call time
//   7  the payload holds nothing that may not be sent    guardPayload (contact details, identifiers, references, credentials)
//   8  the request fits the input limit                  FLEXI_MODEL_MAX_INPUT_TOKENS
//   9  the rate limit has room                           FLEXI_MODEL_RATE_PER_MINUTE
//  10  the trial request limit has room                  FLEXI_MODEL_TRIAL_REQUEST_LIMIT       (default 0: no request is allowed)
//      AI-3B.2: 9 and 10 count REQUESTS SENT TO A PROVIDER, so a retry counts. Every attempt a consultation may make is
//      reserved in the ledger before the first one is sent, and both limits are kept in the ledger (the database in the
//      staff lab and the trial), so they hold across processes, simultaneous requests and restarts.
//  12  the emergency stop in the ledger is not set       (AssistantModelControl; set from the staff screen, effective at once)
//  11  the combined spending cap has room for the WORST case of this call
//                                                        FLEXI_MODEL_SPEND_CAP_USD             (default 0: nothing may be spent)
// The cap is combined: one ledger for every provider. Money is reserved before the call and settled after it, so two
// calls cannot both spend the last cent. A refusal, a timeout, a failure or an unusable reply all return "no decision";
// the caller then keeps the deterministic outcome. Nothing is thrown at the caller.
import { createHash } from 'node:crypto';
import { resolveEnvironment } from '../runtime-controls.mjs';
import { buildSelectionRequest, guardPayload, validateSelection, estimateTokens, CONTRACT_VERSION } from './selection-contract.mjs';
import * as openai from './providers/openai.mjs';
import * as anthropic from './providers/anthropic.mjs';

export const PROVIDERS = Object.freeze({ openai: { meta: openai.OPENAI, buildRequest: openai.buildRequest, readResponse: openai.readResponse }, anthropic: { meta: anthropic.ANTHROPIC, buildRequest: anthropic.buildRequest, readResponse: anthropic.readResponse } });

const on = v => String(v ?? '').trim().toLowerCase() === 'true';
const within = (v, fallback, min, max) => { const n = Number(v); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? Math.min(Math.max(n, min), max) : fallback; };

/** Configuration from the environment. Credentials are NOT read here: only whether one is present. Safe to show to staff. */
export function readConnectorConfig(env = process.env) {
  const provider = String(env.FLEXI_MODEL_PROVIDER ?? '').trim().toLowerCase();
  const known = Object.hasOwn(PROVIDERS, provider) ? provider : null;
  const kill = !['', 'false'].includes(String(env.FLEXI_MODEL_KILL_SWITCH ?? '').trim().toLowerCase());
  const resolved = resolveEnvironment(env);
  return Object.freeze({
    enabled: on(env.FLEXI_MODEL_CONNECTOR), killSwitch: kill, liveInference: on(env.AI_LIVE_INFERENCE),
    environment: resolved.environment, trialEnvironment: String(env.FLEXI_MODEL_TRIAL_ENVIRONMENT ?? '').trim() || null,
    payload: String(env.FLEXI_MODEL_PAYLOAD ?? '').trim() || null,
    // The SHA-256 of the one synthetic collection the owner approved for sending. The staff lab sends nothing else.
    approvedPayloadSha256: /^[0-9a-f]{64}$/.test(String(env.FLEXI_MODEL_PAYLOAD_SHA256 ?? '').trim()) ? String(env.FLEXI_MODEL_PAYLOAD_SHA256).trim() : null,
    provider: known, providerProblem: provider && !known ? 'provider_not_recognised' : null,
    models: Object.freeze({ openai: String(env.FLEXI_MODEL_OPENAI_MODEL ?? '').trim() || openai.OPENAI.defaultModel, anthropic: String(env.FLEXI_MODEL_ANTHROPIC_MODEL ?? '').trim() || anthropic.ANTHROPIC.defaultModel }),
    credentialPresent: known ? Boolean(String(env[PROVIDERS[known].meta.credentialEnv] ?? '').trim()) : false,
    timeoutMs: within(env.FLEXI_MODEL_TIMEOUT_MS, 4000, 500, 15000), maxRetries: within(env.FLEXI_MODEL_MAX_RETRIES, 1, 0, 2),
    ratePerMinute: within(env.FLEXI_MODEL_RATE_PER_MINUTE, 20, 1, 120),
    maxInputTokens: within(env.FLEXI_MODEL_MAX_INPUT_TOKENS, 6000, 100, 12000), maxOutputTokens: within(env.FLEXI_MODEL_MAX_OUTPUT_TOKENS, 300, 50, 1000),
    trialRequestLimit: within(env.FLEXI_MODEL_TRIAL_REQUEST_LIMIT, 0, 0, 100000), spendCapUsd: within(env.FLEXI_MODEL_SPEND_CAP_USD, 0, 0, 1000),
  });
}

/** Why the connector may not be used at all, or null. Does not look at a particular request. */
export function connectorClosed(config) {
  if (!config.enabled) return 'connector_off';
  if (config.killSwitch) return 'kill_switch';
  if (!config.liveInference) return 'live_inference_off';
  if (!config.environment) return 'environment_unknown';
  if (config.environment === 'production' || config.trialEnvironment === 'production') return 'production_is_never_a_trial_environment';
  if (config.trialEnvironment !== config.environment) return 'not_the_approved_trial_environment';
  if (config.payload !== 'synthetic_only') return 'payload_not_declared_synthetic_only';
  if (!config.approvedPayloadSha256) return 'no_approved_payload';
  if (!config.provider) return config.providerProblem ?? 'no_provider_chosen';
  if (!config.credentialPresent) return 'no_credential';
  if (config.trialRequestLimit <= 0) return 'trial_request_limit_is_zero';
  if (config.spendCapUsd <= 0) return 'spending_cap_is_zero';
  return null;
}

export const costUsd = (price, usage) => ((usage.inputTokens ?? 0) * price.input + (usage.cachedInputTokens ?? 0) * price.cachedInput + (usage.outputTokens ?? 0) * price.output) / 1e6;
const round6 = n => Math.round(n * 1e6) / 1e6;

/**
 * A ledger keeps the combined totals. This one lives in memory (tests, the offline evaluation); the staff lab uses the
 * database ledger with the same three methods, so the cap holds across processes.
 *   reserve({ maxRequests, capUsd, worstCaseUsd, record }) → { ok: true, id } | { ok: false, reason }
 *   settle(id, { actualUsd, record })                      releases the reservation and records what was really spent
 * `record` is the audit record (codes and numbers only); the database ledger stores it, this one ignores it.
 *   totals()                                       → { requests, spentUsd, reservedUsd }
 */
export function createMemoryLedger({ now = () => Date.now() } = {}) {
  let spent = 0; const held = new Map(); const rows = []; let seq = 0; let stop = false; const sent = new Set();
  const reserved = () => [...held.values()].reduce((a, b) => a + b, 0);
  const requests = () => rows.reduce((a, r) => a + r.attempts, 0);
  const lastMinute = () => rows.filter(r => now() - r.at < 60000).reduce((a, r) => a + r.attempts, 0);
  return {
    // `attempts`: every request this consultation may send (the first try and each retry). All are counted before the
    // first is sent; `settle` replaces them with the attempts really made.
    async reserve({ maxRequests, capUsd, worstCaseUsd, attempts = 1, ratePerMinute = Infinity, record = {} }) {
      if (stop) return { ok: false, reason: 'emergency_stop' };
      if (record.trialRef && sent.has(record.trialRef)) return { ok: false, reason: 'already_sent' };
      if (maxRequests - requests() < 1) return { ok: false, reason: 'trial_request_limit_reached' };
      if (ratePerMinute - lastMinute() < 1) return { ok: false, reason: 'rate_limited' };
      if (spent + reserved() + worstCaseUsd > capUsd + 1e-12) return { ok: false, reason: 'spending_cap_reached' };
      // With room for one request only, the consultation is allowed ONE attempt and no retry.
      const granted = Math.min(attempts, maxRequests - requests(), ratePerMinute - lastMinute());
      seq += 1; held.set(seq, worstCaseUsd); if (record.trialRef) sent.add(record.trialRef); rows.push({ id: seq, at: now(), attempts: granted }); return { ok: true, id: seq, attempts: granted };
    },
    async settle(id, { actualUsd, record = {} }) {
      if (!held.has(id)) return;
      held.delete(id); spent += Math.max(actualUsd, 0);
      const row = rows.find(r => r.id === id); if (row && Number.isInteger(record.attempts)) row.attempts = record.attempts;
    },
    async totals() { return { consultations: rows.length, requests: requests(), requestsLastMinute: lastMinute(), spentUsd: round6(spent), reservedUsd: round6(reserved()) }; },
    async stopped() { return stop; },
    async setStopped(v) { stop = v === true; return { stopped: stop }; },
  };
}

/** The only fields an audit record may hold. No question text, no candidate text, no reply text, no credential. */
const AUDIT_FIELDS = ['at', 'contract', 'purpose', 'provider', 'model', 'consulted', 'reason', 'questionSha256', 'questionChars', 'locale', 'candidateKeys', 'decision', 'articleKey', 'offeredKeys', 'attempts',
  'inputTokens', 'cachedInputTokens', 'outputTokens', 'estimatedInputTokens', 'estimatedCostUsd', 'actualCostUsd', 'latencyMs', 'requestId', 'environment'];
export const auditRecord = fields => Object.fromEntries(AUDIT_FIELDS.filter(k => fields[k] !== undefined).map(k => [k, fields[k]]));

/**
 * @param {object} deps { config, env, transport, ledger, audit, now, sleep }
 *   transport({ url, headers, body, timeoutMs }) → Promise<{ status, json, headers }>   the ONLY thing that touches a network.
 *   audit(record)                                                                      receives auditRecord(...) and nothing else.
 */
export function createModelConnector({ config, env = process.env, transport, ledger = createMemoryLedger(), audit = () => {}, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const status = async () => ({ ...config, closed: connectorClosed(config), ...(await ledger.totals()) });

  /** → { consulted: boolean, reason?, decision?, usage?, costUsd?, latencyMs?, attempts? }. Never throws. */
  async function consult({ question, locale = 'en', candidates, purpose = 'lab', trialRef = null }) {
    const started = now();
    const base = { at: new Date(started).toISOString(), contract: CONTRACT_VERSION, purpose: String(purpose).slice(0, 40), provider: config.provider, model: config.provider ? config.models[config.provider] : null,
      questionSha256: createHash('sha256').update(String(question ?? '')).digest('hex'), questionChars: String(question ?? '').length, locale, candidateKeys: (candidates ?? []).map(c => c?.key).filter(k => typeof k === 'string').slice(0, 20), environment: config.environment };
    const record = async (fields) => { try { await audit(auditRecord({ ...base, ...fields })); } catch { /* an audit failure never becomes an answer */ } };
    const no = async (reason, extra = {}) => { await record({ consulted: false, reason, ...extra }); return { consulted: false, reason, ...extra }; };

    const closed = connectorClosed(config);
    if (closed) return no(closed);
    // "fixture" marks made-up rows loaded to show a screen. A real consultation may never hide under that name.
    if (purpose === 'fixture') return no('fixture_is_not_a_purpose_for_a_request');
    const guard = guardPayload({ question, candidates });
    if (!guard.ok) return no(guard.reason);
    const adapter = PROVIDERS[config.provider]; const price = adapter.meta.pricePerMTokUsd; const model = config.models[config.provider];
    const request = buildSelectionRequest({ question, locale, candidates });
    const estimatedInputTokens = estimateTokens(request.system) + estimateTokens(request.user) + estimateTokens(JSON.stringify(request.schema));
    if (estimatedInputTokens > config.maxInputTokens) return no('input_too_large', { estimatedInputTokens });
    // The worst case of ONE attempt, times every attempt that may be made.
    const oneAttemptUsd = costUsd(price, { inputTokens: estimatedInputTokens, outputTokens: config.maxOutputTokens });
    const worstCaseUsd = oneAttemptUsd * (config.maxRetries + 1);
    let hold;
    try { hold = await ledger.reserve({ maxRequests: config.trialRequestLimit, capUsd: config.spendCapUsd, worstCaseUsd, attempts: config.maxRetries + 1, ratePerMinute: config.ratePerMinute, record: trialRef ? { ...base, trialRef } : base }); }
    catch { return no('ledger_unavailable'); } // no ledger, no call: the cap cannot be enforced without it
    if (!hold.ok) return no(hold.reason, { estimatedInputTokens, estimatedCostUsd: round6(worstCaseUsd) });

    const credential = String(env[adapter.meta.credentialEnv] ?? '').trim();
    const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
    let attempts = 0; let outcome = { ok: false, reason: 'not_attempted' }; let requestId = null; let checked = null; let servedModel = null; let unknownUsd = 0;
    const outcomes = { succeeded: 0, failed: 0, timedOut: 0, unresolved: 0 };
    try {
      const allowed = Math.min(Number.isInteger(hold.attempts) ? hold.attempts : config.maxRetries + 1, config.maxRetries + 1);
      while (attempts < allowed) {
        // The emergency stop is read again before every attempt: a retry is never sent after it was set.
        let halted = true; try { halted = (await ledger.stopped?.()) === true; } catch { halted = true; }
        if (halted) { outcome = { ok: false, reason: 'emergency_stop', retryable: false }; break; }
        attempts += 1;
        let reply;
        try { reply = await transport({ ...adapter.buildRequest({ request, model, maxOutputTokens: config.maxOutputTokens, credential }), timeoutMs: config.timeoutMs }); }
        catch (err) {
          outcome = { ok: false, reason: err?.name === 'AbortError' || err?.code === 'provider_timeout' ? 'timeout' : 'transport_failed', retryable: false };
          outcomes[outcome.reason === 'timeout' ? 'timedOut' : 'failed'] += 1; outcomes.unresolved += 1; unknownUsd += oneAttemptUsd; break;
        } // a timed-out request may still be billed: it is not sent again
        let read;
        try { read = adapter.readResponse(reply ?? {}); } catch { read = { ok: false, reason: 'unreadable_reply', retryable: false, usage: {} }; }
        for (const k of Object.keys(usage)) usage[k] += read.usage?.[k] ?? 0;
        requestId = read.requestId ?? requestId; servedModel = read.servedModel ?? servedModel; outcome = read;
        outcomes[read.ok ? 'succeeded' : 'failed'] += 1;
        // Settled attempt by attempt (AI-3B.3 §9): what the provider reported as measured, and an attempt it reported
        // nothing for at the most ONE attempt can cost. A refused first attempt cannot hide behind a paid retry.
        if (!Object.values(read.usage ?? {}).some(n => n > 0)) { outcomes.unresolved += 1; unknownUsd += oneAttemptUsd; }
        if (read.ok || !read.retryable || attempts >= allowed) break;
        await sleep(Math.min(read.retryAfterMs ?? 250 * attempts, 2000));
      }
      if (outcome.ok) checked = validateSelection(outcome.text, request.keys);
    } catch { outcome = { ok: false, reason: 'connector_error' }; }
    const reason = !outcome.ok ? outcome.reason : !checked.ok ? `invalid_reply_${checked.reason}` : null;
    const decision = !reason ? checked.decision : null;
    // Settle what was really used, plus the most each attempt without reported usage can have cost: the cap must never be
    // understated. Nothing was sent (a stop before the first attempt) settles at nothing. If settling itself fails, the
    // reservation stays held in full.
    const settledUsd = costUsd(price, usage) + unknownUsd;
    const actualCostUsd = round6(costUsd(price, usage)); const latencyMs = now() - started;
    const common = { attempts, outcomes, servedModel, ...usage, estimatedInputTokens, estimatedCostUsd: round6(worstCaseUsd), actualCostUsd, latencyMs, requestId };
    const outcomeFields = decision ? { reason: null, decision: decision.decision, articleKey: decision.articleKey, offeredKeys: decision.candidateKeys } : { reason };
    try { await ledger.settle(hold.id, { actualUsd: settledUsd, record: { ...common, unreportedUsd: unknownUsd, ...outcomeFields } }); } catch { /* stays reserved */ }
    await record({ consulted: true, ...common, ...outcomeFields });
    const seen = { usage, costUsd: actualCostUsd, countedUsd: round6(settledUsd), latencyMs, attempts, outcomes, servedModel, requestId };
    return decision ? { consulted: true, decision, ...seen } : { consulted: true, reason, ...seen };
  }
  return { consult, status, config };
}

/** The real transport: Node's own fetch, a hard timeout, no logging. Used only once a trial is approved; never in tests. */
export function fetchTransport(fetchImpl = globalThis.fetch) {
  return async ({ url, headers, body, timeoutMs }) => {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal, redirect: 'error' });
      let json = null; try { json = await res.json(); } catch { json = null; }
      // The limit ran out while the reply was still arriving: a timeout like any other, so it is never sent again.
      if (json === null && controller.signal.aborted) throw Object.assign(new Error('timed out'), { name: 'AbortError' });
      return { status: res.status, json, headers: Object.fromEntries(['request-id', 'x-request-id', 'retry-after', 'retry-after-ms', 'x-should-retry'].map(h => [h, res.headers.get(h)]).filter(([, v]) => v != null)) };
    } finally { clearTimeout(timer); }
  };
}
