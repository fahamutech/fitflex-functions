// Flexi AI-3B.1 · adapter: OpenAI Responses API, GPT-6 Luna. Request building and response reading only; pure
// functions, exercised against recorded-shape fixtures. No request has been sent to this provider.
//
// Raw HTTPS on purpose: the repository rule is "no new dependency without approval", so no provider SDK is added.
// Facts below were read from the official documentation on 2026-12-28 (developers.openai.com/api/docs):
//   model id            gpt-6-luna (the only listed snapshot); Responses, Chat Completions and Batch are supported
//   endpoint            POST https://api.openai.com/v1/responses, Authorization: Bearer <key>
//   structured output   text.format = { type: "json_schema", name, schema, strict: true }; supported by this model
//   reasoning           reasoning.effort: none | low | medium | high | xhigh | max (default medium). "none" is used here.
//   answer              output[] item of type "message" → content[] item of type "output_text" (.text) or "refusal"
//   incomplete          status "incomplete" with incomplete_details.reason
//   usage               usage.input_tokens, usage.input_tokens_details.cached_tokens, usage.output_tokens, usage.total_tokens
//   price               USD 0.10 per million input tokens, USD 0.01 cached input, USD 0.50 output (prompts up to 272K tokens)
// Re-read on 2026-12-29 (error codes, API overview, reasoning and your-data pages), which settles what AI-3B.1 left open:
//   request id          x-request-id response header
//   retry               Retry-After-Ms, then Retry-After; `x-should-retry: false` means do not retry; billing, spend and quota 429s are not retried
//   reasoning tokens    billed as output and counted in max_output_tokens. With effort "none" there are none; the default ("medium") would
//                       spend the 300-token cap on reasoning, so the setting must stay.
//   store: false        no application state is kept. Abuse-monitoring logs are kept up to 30 days all the same.
// Still to confirm on the first approved request: the exact error body ({ error: { type, code } }), read defensively here.
export const OPENAI = Object.freeze({
  name: 'openai', defaultModel: 'gpt-6-luna', endpoint: 'https://api.openai.com/v1/responses',
  credentialEnv: 'OPENAI_API_KEY', pricePerMTokUsd: Object.freeze({ input: 0.10, cachedInput: 0.01, output: 0.50 }), priceReadOn: '2026-12-28',
  priceSource: 'https://developers.openai.com/api/docs/models/gpt-6-luna',
});

/** → { url, headers, body }. `credential` goes into a header and nowhere else. */
export function buildRequest({ request, model = OPENAI.defaultModel, maxOutputTokens, credential }) {
  return {
    url: OPENAI.endpoint,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${credential}` },
    body: {
      model, store: false, max_output_tokens: maxOutputTokens, reasoning: { effort: 'none' },
      input: [{ role: 'system', content: request.system }, { role: 'user', content: request.user }],
      text: { format: { type: 'json_schema', name: 'flexi_selection', strict: true, schema: request.schema } },
    },
  };
}

const num = v => (Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** → { ok: true, text, usage, requestId } | { ok: false, reason, retryable, retryAfterMs, usage, requestId } */
export function readResponse({ status, json, headers = {} }) {
  const rid = headers['x-request-id'] ?? headers['request-id'];
  const requestId = typeof rid === 'string' ? rid.slice(0, 80) : null;
  const u = json?.usage ?? {};
  const cached = num(u.input_tokens_details?.cached_tokens);
  // The model that really answered, by the provider's own word. A trial stops when it is not the approved one.
  const servedModel = typeof json?.model === 'string' ? json.model.slice(0, 80) : null;
  const usage = { inputTokens: Math.max(num(u.input_tokens) - cached, 0), cachedInputTokens: cached, outputTokens: num(u.output_tokens) };
  if (status !== 200) {
    const type = typeof json?.error?.type === 'string' ? json.error.type : typeof json?.error?.code === 'string' ? json.error.code : 'unknown_error';
    const quota = [json?.error?.code, json?.error?.type].some(c => typeof c === 'string' && /insufficient_quota|credit_balance|usage_limit|spend|billing/.test(c));
    const retryAfterMs = Number(headers['retry-after-ms'] ?? Number(headers['retry-after']) * 1000);
    const told = String(headers['x-should-retry'] ?? '').toLowerCase();
    const retryable = !quota && told !== 'false' && (status === 429 || status === 500 || status === 502 || status === 503 || status === 504);
    return { ok: false, reason: quota ? 'provider_spend_cap' : `http_${status}_${type}`.slice(0, 60), retryable, retryAfterMs: Number.isFinite(retryAfterMs) ? Math.min(retryAfterMs, 10000) : null, usage, requestId, servedModel };
  }
  if (json?.status !== 'completed') return { ok: false, reason: `status_${String(json?.status ?? 'unknown').slice(0, 30)}_${String(json?.incomplete_details?.reason ?? '').slice(0, 30)}`, retryable: false, retryAfterMs: null, usage, requestId, servedModel };
  const parts = (Array.isArray(json.output) ? json.output : []).filter(o => o?.type === 'message').flatMap(o => (Array.isArray(o.content) ? o.content : []));
  if (parts.some(p => p?.type === 'refusal')) return { ok: false, reason: 'refusal', retryable: false, retryAfterMs: null, usage, requestId, servedModel };
  const texts = parts.filter(p => p?.type === 'output_text' && typeof p.text === 'string');
  if (texts.length !== 1) return { ok: false, reason: 'no_single_text_block', retryable: false, retryAfterMs: null, usage, requestId, servedModel };
  return { ok: true, text: texts[0].text, usage, requestId, servedModel };
}
