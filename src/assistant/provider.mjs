// Flexi (AI-1) · the provider seam. Everything that would ask a language model for something goes through this
// contract, so choosing Gemini, OpenAI, Anthropic or anything else later is one adapter and configuration, the same
// way src/integrations/whatsapp/provider.mjs works. AI-1 has exactly one provider: the deterministic mock.
//
// ── The contract ─────────────────────────────────────────────────────────────────────────────────────────────────────
// A provider is an object with:
//   name: string                 'mock' | later 'gemini' | 'openai' | 'anthropic' …
//   model: string                the model alias in use (configuration, never a caller's choice)
//   live: boolean                true = calls a paid external service. A live provider is refused unless
//                                AI_LIVE_INFERENCE is on; none exists in AI-1.
//   configured: boolean          false: nothing can be asked (missing credentials, suspended budget)
//   propose({ message, locale, detectedLanguage, intents, tools, context, signal })
//                                → Promise<{ intent, toolCalls?: [{ name, params }], usage?: { tokensIn, tokensOut }, text? }>
//                                `message` is already redacted. `tools` is [{ name, description, params }] for the
//                                tools this caller may use right now. `context` holds no private record. The answer
//                                is a PROPOSAL: validateProviderOutput and the tool registry decide what happens.
//                                `signal` aborts the call at the timeout.
//   estimateCostUsd({ tokensIn, tokensOut }) → number      0 for the mock
//
// Structured output, tool calling, language, token usage, timeouts, errors, model selection, availability, output
// validation and cost estimation all sit on this one method plus the wrapper below, which is the whole surface a
// future adapter has to fill.

export class ProviderTimeoutError extends Error {
  constructor(ms) { super(`provider timed out after ${ms} ms`); this.name = 'ProviderTimeoutError'; this.code = 'provider_timeout'; }
}
export class ProviderUnavailableError extends Error {
  constructor(reason = 'provider_unavailable') { super(reason); this.name = 'ProviderUnavailableError'; this.code = 'provider_unavailable'; }
}

/** Throws unless `provider` fills the contract. Called once, when the service is built. */
export function assertProvider(provider) {
  const ok = provider && typeof provider === 'object'
    && typeof provider.name === 'string' && provider.name
    && typeof provider.model === 'string' && provider.model
    && typeof provider.live === 'boolean'
    && typeof provider.configured === 'boolean'
    && typeof provider.propose === 'function'
    && typeof provider.estimateCostUsd === 'function';
  if (!ok) throw new Error('assistant provider does not fill the contract (see src/assistant/provider.mjs)');
  return provider;
}

/**
 * One bounded call: no retry, a hard timeout, and any failure becomes one of two typed errors. The provider's own
 * error text is never passed on (it can carry request content or credentials).
 */
export async function callProvider(provider, input, { timeoutMs = 4000 } = {}) {
  if (!provider.configured) throw new ProviderUnavailableError('provider_not_configured');
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new ProviderTimeoutError(timeoutMs)); }, timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => provider.propose({ ...input, signal: controller.signal })), timeout]);
  } catch (err) {
    if (err instanceof ProviderTimeoutError) throw err;
    throw new ProviderUnavailableError();
  } finally {
    clearTimeout(timer);
  }
}

/** The default when nothing is configured: nothing is asked, the service falls back to approved answers. */
export function createNotConfiguredProvider() {
  return Object.freeze({
    name: 'not_configured', model: 'none', live: false, configured: false,
    propose: async () => { throw new ProviderUnavailableError('provider_not_configured'); },
    estimateCostUsd: () => 0,
  });
}
