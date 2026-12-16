// Reusable request idempotency and business-duplicate helpers (owner decision 2026-12-16 §5, R-14).
//
// - canonical(): stable JSON (object keys sorted, undefined dropped), so the same request always hashes the same.
// - requestHash(): what the client asked (used with an idempotency key: same key + same hash = the original result).
// - businessHash(): what the request would DO (kind + account + normalised payload), used to spot the same business
//   transaction sent twice with different keys. A match is a warning for a person, never an automatic refusal: a repeated
//   transaction can be legitimate.
// - validKey(): 8–100 characters of A–Z a–z 0–9 _ - : .
import { createHash } from 'node:crypto';

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(v => (v === undefined ? 'null' : canonical(v))).join(',')}]`;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value instanceof Date ? value.toISOString() : value ?? null);
}
const sha = s => createHash('sha256').update(s).digest('hex');
export const requestHash = (kind, payload) => sha(canonical({ kind, payload }));
export const businessHash = (kind, accountId, preparedPayload) => sha(canonical({ kind, accountId: accountId ?? null, payload: preparedPayload }));
export const validKey = k => typeof k === 'string' && /^[A-Za-z0-9_\-:.]{8,100}$/.test(k);
/** Advisory-lock key text for one person's idempotency key. */
export const keyLock = (scope, actor, key) => `idem:${scope}:${actor}:${key}`;
