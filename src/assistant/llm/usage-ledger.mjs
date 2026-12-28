// Flexi AI-3B.1 · the combined spending ledger and audit record in the database (table AssistantModelUsage).
// The same three methods as the in-memory ledger in model-connector.mjs, so the cap holds across processes and
// restarts. Reserving takes a transaction-scoped advisory lock, so two requests cannot both take the last of the budget.
// A row never holds a question, candidate text, reply text or a credential: there is no column for them.
import { randomUUID } from 'node:crypto';

const LOCK = 'hashtext(\'flexi_model_usage_ledger\')';
const round6 = n => Math.round(Number(n) * 1e6) / 1e6;
const SAFE = /^[a-z0-9_]{1,80}$/;

/**
 * @param {import('knex').Knex} knex
 * @returns {{ reserve, settle, totals, describe }}
 *   reserve({ maxRequests, capUsd, worstCaseUsd, record })  record = the audit fields known before sending
 *   settle(id, { actualUsd, record })                       record = the audit fields known after the reply
 */
export function createDbLedger(knex) {
  const sum = async (q) => {
    const [row] = await q('AssistantModelUsage').select(knex.raw('count(*)::int AS requests'),
      knex.raw('coalesce(sum(CASE WHEN state = \'settled\' THEN "actualUsd" ELSE 0 END), 0)::float8 AS spent'),
      knex.raw('coalesce(sum(CASE WHEN state = \'reserved\' THEN "reservedUsd" ELSE 0 END), 0)::float8 AS reserved'));
    return { requests: Number(row.requests), spentUsd: round6(row.spent), reservedUsd: round6(row.reserved) };
  };
  return {
    async reserve({ maxRequests, capUsd, worstCaseUsd, record = {} }) {
      return knex.transaction(async (trx) => {
        await trx.raw(`SELECT pg_advisory_xact_lock(${LOCK})`);
        const now = await sum(trx);
        if (now.requests >= maxRequests) return { ok: false, reason: 'trial_request_limit_reached' };
        if (now.spentUsd + now.reservedUsd + worstCaseUsd > capUsd + 1e-9) return { ok: false, reason: 'spending_cap_reached' };
        const id = `amu_${randomUUID()}`;
        await trx('AssistantModelUsage').insert({ id, state: 'reserved', purpose: SAFE.test(record.purpose ?? '') ? record.purpose : 'lab', environment: record.environment, provider: record.provider, model: record.model,
          contract: record.contract, questionSha256: record.questionSha256, questionChars: record.questionChars, locale: record.locale === 'sw' ? 'sw' : 'en',
          candidateCount: (record.candidateKeys ?? []).length, reservedUsd: round6(worstCaseUsd) });
        return { ok: true, id };
      });
    },
    // A reservation that is never settled (a crash between sending and settling) stays counted, in full, against the cap.
    async settle(id, { actualUsd, record = {} }) {
      const outcome = record.decision ?? record.reason ?? null;
      await knex('AssistantModelUsage').where({ id, state: 'reserved' }).update({ state: 'settled', actualUsd: round6(Math.max(actualUsd, 0)),
        inputTokens: record.inputTokens ?? null, cachedInputTokens: record.cachedInputTokens ?? null, outputTokens: record.outputTokens ?? null, attempts: record.attempts ?? null,
        latencyMs: record.latencyMs ?? null, outcome: typeof outcome === 'string' && SAFE.test(outcome) ? outcome : null, articleKey: record.articleKey ?? null,
        offeredKeys: record.offeredKeys?.length ? JSON.stringify(record.offeredKeys) : null, requestId: typeof record.requestId === 'string' ? record.requestId.slice(0, 80) : null });
    },
    totals: () => sum(knex),
    /** For the staff status view: totals and the last few records. Codes and numbers only. */
    async describe(limit = 20) {
      const rows = await knex('AssistantModelUsage').orderBy('seq', 'desc').limit(Math.min(Math.max(limit, 1), 100))
        .select('at', 'state', 'purpose', 'provider', 'model', 'outcome', 'articleKey', 'inputTokens', 'outputTokens', 'actualUsd', 'reservedUsd', 'latencyMs', 'attempts');
      return { ...(await sum(knex)), recent: rows.map(r => ({ ...r, actualUsd: r.actualUsd == null ? null : Number(r.actualUsd), reservedUsd: Number(r.reservedUsd) })) };
    },
  };
}
