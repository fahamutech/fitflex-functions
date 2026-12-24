// Flexi (AI-1) · the only way the assistant touches business data. A tool is a named, read-only function with a
// capability and a strict parameter list. A model never runs a tool: it proposes a name and parameters, and
// `execute` here decides, using the session the backend verified. A tool gets the caller's identity from that
// session and from nowhere else.
import { evaluateCapability, CAPABILITIES } from './capability-policy.mjs';
import { LIMITS } from './contracts.mjs';

const PARAM_TYPES = { string: v => typeof v === 'string' && v.length <= LIMITS.paramStringMaxChars };

/**
 * tools: [{ name, description, capability, params: { key: 'string' }, run({ params, session }) }]
 * A tool with an unknown capability or a duplicate name stops the service from being built.
 */
export function createToolRegistry(tools) {
  const byName = new Map();
  for (const tool of tools) {
    if (!tool?.name || typeof tool.run !== 'function' || !Object.hasOwn(CAPABILITIES, tool.capability)) throw new Error(`assistant tool is not valid: ${tool?.name}`);
    if (CAPABILITIES[tool.capability].access !== 'read') throw new Error(`assistant tool ${tool.name}: write tools are not allowed in AI-1`);
    if (byName.has(tool.name)) throw new Error(`assistant tool registered twice: ${tool.name}`);
    byName.set(tool.name, Object.freeze({ ...tool, params: Object.freeze({ ...(tool.params ?? {}) }) }));
  }

  return Object.freeze({
    names: () => [...byName.keys()],
    capabilityOf: name => byName.get(name)?.capability ?? null,
    /** What a provider is told about: only the tools this caller may use right now. */
    offered(ctx) {
      return [...byName.values()]
        .filter(tool => evaluateCapability(tool.capability, ctx).allowed)
        .map(tool => ({ name: tool.name, description: tool.description, params: tool.params }));
    },
    /** → { ok: true, data } | { ok: false, reason }. Authorises again, whatever was offered earlier. */
    async execute(name, params, ctx) {
      const tool = byName.get(name);
      if (!tool) return { ok: false, reason: 'unknown_tool' };
      const decision = evaluateCapability(tool.capability, ctx);
      if (!decision.allowed) return { ok: false, reason: decision.reason };
      const given = params ?? {};
      if (typeof given !== 'object' || Array.isArray(given)) return { ok: false, reason: 'invalid_params' };
      for (const [key, value] of Object.entries(given)) {
        const type = tool.params[key];
        if (!type || !PARAM_TYPES[type]?.(value)) return { ok: false, reason: 'invalid_params' };
      }
      try {
        // The tool receives a copy of the allowed parameters and the trusted session; nothing else.
        return { ok: true, data: await tool.run({ params: { ...given }, session: ctx.session ?? null }) };
      } catch {
        return { ok: false, reason: 'tool_failed' };
      }
    },
  });
}
