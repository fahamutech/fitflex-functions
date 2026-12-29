// Flexi AI-3B.1 · adapter: Anthropic Messages API, Claude Haiku 5.5. Request building and response reading only;
// pure functions, exercised against recorded-shape fixtures. No request has been sent to this provider.
//
// Raw HTTPS on purpose: the repository rule is "no new dependency without approval", so no provider SDK is added.
// Facts below were read from the official documentation on 2026-12-28 (platform.claude.com/docs):
//   model id            claude-haiku-5-5 (no date suffix)
//   endpoint            POST https://api.anthropic.com/v1/messages
//   headers             x-api-key, anthropic-version: 2026-10-21, content-type: application/json
//   structured output   output_config.format = { type: "json_schema", schema } (GA, no beta header; listed for this model)
//   thinking            adaptive and on by default; { type: "disabled" } is accepted at effort "high" or below;
//                       temperature / top_p / top_k must not be sent (non-default values are rejected)
//   stop reasons        only "end_turn" carries a usable answer here; refusal, max_tokens, schema_enforcement_failed do not
//   usage               usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens
//   errors              { type: "error", error: { type, message } }; 429 rate_limit_error (a spend-cap 429 has no retry-after
//                       and is not retried), 529 overloaded_error; request id in the `request-id` header
//   retry               `x-should-retry: false` means do not retry (re-read 2026-12-29)
//   price               USD 0.10 per million input tokens, USD 0.50 per million output tokens (prompts up to 100K tokens)
export const ANTHROPIC = Object.freeze({
  name: 'anthropic', defaultModel: 'claude-haiku-5-5', endpoint: 'https://api.anthropic.com/v1/messages', apiVersion: '2026-10-21',
  credentialEnv: 'ANTHROPIC_API_KEY', pricePerMTokUsd: Object.freeze({ input: 0.10, cachedInput: 0.01, output: 0.50 }), priceReadOn: '2026-12-28',
  priceSource: 'https://platform.claude.com/docs/en/about-claude/pricing',
});

/** → { url, headers, body }. `credential` goes into a header and nowhere else. */
export function buildRequest({ request, model = ANTHROPIC.defaultModel, maxOutputTokens, credential }) {
  return {
    url: ANTHROPIC.endpoint,
    headers: { 'content-type': 'application/json', 'x-api-key': credential, 'anthropic-version': ANTHROPIC.apiVersion },
    body: {
      model, max_tokens: maxOutputTokens, system: request.system,
      messages: [{ role: 'user', content: request.user }],
      thinking: { type: 'disabled' },
      output_config: { effort: 'low', format: { type: 'json_schema', schema: request.schema } },
    },
  };
}

const num = v => (Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/**
 * → { ok: true, text, usage, requestId } | { ok: false, reason, retryable, retryAfterMs, usage, requestId }
 * The provider's own error message is never passed on: it can echo request content.
 */
export function readResponse({ status, json, headers = {} }) {
  const requestId = typeof headers['request-id'] === 'string' ? headers['request-id'].slice(0, 80) : null;
  const u = json?.usage ?? {};
  // The model that really answered, by the provider's own word. A trial stops when it is not the approved one.
  const servedModel = typeof json?.model === 'string' ? json.model.slice(0, 80) : null;
  const usage = { inputTokens: num(u.input_tokens) + num(u.cache_creation_input_tokens), cachedInputTokens: num(u.cache_read_input_tokens), outputTokens: num(u.output_tokens) };
  if (status !== 200) {
    const type = typeof json?.error?.type === 'string' ? json.error.type : 'unknown_error';
    const spendCap = json?.error?.details?.error_code === 'enforced_spend_limit_reached';
    const retryAfter = Number(headers['retry-after']);
    const told = String(headers['x-should-retry'] ?? '').toLowerCase(); // the provider's own instruction, followed when it says no
    const retryable = !spendCap && told !== 'false' && (status === 429 || status === 529 || status === 500 || status === 503 || status === 504) && !(status === 429 && !Number.isFinite(retryAfter));
    return { ok: false, reason: spendCap ? 'provider_spend_cap' : `http_${status}_${type}`.slice(0, 60), retryable, retryAfterMs: Number.isFinite(retryAfter) ? Math.min(retryAfter * 1000, 10000) : null, usage, requestId, servedModel };
  }
  if (json?.stop_reason !== 'end_turn') return { ok: false, reason: `stopped_${String(json?.stop_reason ?? 'unknown').slice(0, 40)}`, retryable: false, retryAfterMs: null, usage, requestId, servedModel };
  const texts = (Array.isArray(json.content) ? json.content : []).filter(b => b?.type === 'text' && typeof b.text === 'string');
  if (texts.length !== 1) return { ok: false, reason: 'no_single_text_block', retryable: false, retryAfterMs: null, usage, requestId, servedModel };
  return { ok: true, text: texts[0].text, usage, requestId, servedModel };
}
