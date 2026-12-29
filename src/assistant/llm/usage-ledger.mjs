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
    // AI-3B.2 (§12): a request is one ATTEMPT sent to a provider. A retry is a further request. Before a consultation is
    // settled, every attempt it may make is counted; afterwards, the attempts it really made.
    const [row] = await q('AssistantModelUsage').select(knex.raw('count(*)::int AS consultations'), knex.raw('coalesce(sum(coalesce(attempts, "reservedAttempts")), 0)::int AS requests'),
      knex.raw('coalesce(sum(coalesce(attempts, "reservedAttempts")) FILTER (WHERE at > now() - interval \'60 seconds\'), 0)::int AS "lastMinute"'),
      knex.raw('coalesce(sum(CASE WHEN state = \'settled\' THEN "actualUsd" ELSE 0 END), 0)::float8 AS spent'),
      knex.raw('coalesce(sum(CASE WHEN state = \'reserved\' THEN "reservedUsd" ELSE 0 END), 0)::float8 AS reserved'));
    return { consultations: Number(row.consultations), requests: Number(row.requests), requestsLastMinute: Number(row.lastMinute), spentUsd: round6(row.spent), reservedUsd: round6(row.reserved) };
  };
  return {
    async reserve({ maxRequests, capUsd, worstCaseUsd, attempts = 1, ratePerMinute = Infinity, record = {} }) {
      const mayMake = Math.min(Math.max(Math.trunc(attempts) || 1, 1), 3);
      return knex.transaction(async (trx) => {
        await trx.raw(`SELECT pg_advisory_xact_lock(${LOCK})`);
        // The emergency stop is read under the same lock as the budget: once it is set, nothing new starts.
        if ((await trx('AssistantModelControl').where({ id: 'connector' }).first('stopped'))?.stopped !== false) return { ok: false, reason: 'emergency_stop' };
        const now = await sum(trx);
        // What may still be sent. With room for one request only, the consultation is allowed ONE attempt and no retry.
        if (maxRequests - now.requests < 1) return { ok: false, reason: 'trial_request_limit_reached' };
        if (ratePerMinute - now.requestsLastMinute < 1) return { ok: false, reason: 'rate_limited' };
        const granted = Math.min(mayMake, maxRequests - now.requests, ratePerMinute - now.requestsLastMinute);
        if (now.spentUsd + now.reservedUsd + worstCaseUsd > capUsd + 1e-9) return { ok: false, reason: 'spending_cap_reached' };
        const id = `amu_${randomUUID()}`;
        // AI-3B.3 (§2): one approved question, once. Checked under the lock, and held by a unique index as well.
        if (record.trialRef && await trx('AssistantModelUsage').where({ trialRef: record.trialRef }).first('id')) return { ok: false, reason: 'already_sent' };
        await trx('AssistantModelUsage').insert({ id, state: 'reserved', trialRef: record.trialRef ?? null, purpose: SAFE.test(record.purpose ?? '') ? record.purpose : 'lab', environment: record.environment, provider: record.provider, model: record.model,
          contract: record.contract, questionSha256: record.questionSha256, questionChars: record.questionChars, locale: record.locale === 'sw' ? 'sw' : 'en',
          candidateCount: (record.candidateKeys ?? []).length, reservedUsd: round6(worstCaseUsd), reservedAttempts: granted });
        return { ok: true, id, attempts: granted };
      });
    },
    // A reservation that is never settled (a crash between sending and settling) stays counted, in full, against the cap.
    async settle(id, { actualUsd, record = {} }) {
      const outcome = record.decision ?? record.reason ?? null; const counted = round6(Math.max(actualUsd, 0));
      await knex('AssistantModelUsage').where({ id, state: 'reserved' }).update({ state: 'settled', actualUsd: counted,
        // AI-3B.4: the part of it the provider never reported (the most those requests can have cost). Null when not told.
        unreportedUsd: Number.isFinite(record.unreportedUsd) ? Math.min(round6(Math.max(record.unreportedUsd, 0)), counted) : null,
        inputTokens: record.inputTokens ?? null, cachedInputTokens: record.cachedInputTokens ?? null, outputTokens: record.outputTokens ?? null, attempts: record.attempts ?? null,
        ...(record.outcomes ? { succeededAttempts: record.outcomes.succeeded, failedAttempts: record.outcomes.failed, timedOutAttempts: record.outcomes.timedOut, unresolvedAttempts: record.outcomes.unresolved } : {}),
        latencyMs: record.latencyMs ?? null, outcome: typeof outcome === 'string' && SAFE.test(outcome) ? outcome : null, articleKey: record.articleKey ?? null,
        offeredKeys: record.offeredKeys?.length ? JSON.stringify(record.offeredKeys) : null, requestId: typeof record.requestId === 'string' ? record.requestId.slice(0, 80) : null });
    },
    totals: () => sum(knex),
    /** Is the emergency stop set? Read before every attempt, so a retry is not sent after it. Unreadable counts as set. */
    async stopped() { try { return (await knex('AssistantModelControl').where({ id: 'connector' }).first('stopped'))?.stopped !== false; } catch { return true; } },
    /** Set or lift the emergency stop. Takes effect at once in every process, and stays set across a restart. */
    async setStopped(stopped, { by = null, reason = null } = {}) {
      await knex('AssistantModelControl').where({ id: 'connector' }).update({ stopped: stopped === true, changedBy: by, reason: typeof reason === 'string' ? reason.slice(0, 200) : null, at: knex.fn.now() });
      return this.control();
    },
    async control() { const r = await knex('AssistantModelControl').where({ id: 'connector' }).first(); return { stopped: r?.stopped !== false, reason: r?.reason ?? null, changedBy: r?.changedBy ?? null, at: r?.at ?? null }; },
    /** For the staff status view: totals and the last few records. Codes and numbers only. */
    async describe(limit = 20) {
      const rows = await knex('AssistantModelUsage').orderBy('seq', 'desc').limit(Math.min(Math.max(limit, 1), 100))
        .select('at', 'state', 'purpose', 'provider', 'model', 'outcome', 'articleKey', 'inputTokens', 'outputTokens', 'actualUsd', 'reservedUsd', 'latencyMs', 'attempts');
      return { ...(await sum(knex)), control: await this.control(), recent: rows.map(r => ({ ...r, actualUsd: r.actualUsd == null ? null : Number(r.actualUsd), reservedUsd: Number(r.reservedUsd) })) };
    },
  };
}
