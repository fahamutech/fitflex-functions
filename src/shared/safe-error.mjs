// What may be kept about an error in operational records and logs (P4c slice 0).
// Error MESSAGES can carry SQL values, e-mail addresses, phone numbers, tokens or request content. Only a short code is
// kept: a database or system code (23505, 57014, ECONNREFUSED, ETIMEDOUT…) or the error's class name. Never the message.
const CODE = /^[A-Z0-9_]{2,40}$/;
const NAMES = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError', 'KnexTimeoutError', 'AggregateError']);

/** A safe code for any thrown value: `pg_23505`, `sys_ECONNREFUSED`, `TypeError` or `unknown`. */
export function safeErrorCode(err) {
  const code = typeof err?.code === 'string' || typeof err?.code === 'number' ? String(err.code) : '';
  if (CODE.test(code)) return /^[0-9A-Z]{5}$/.test(code) && /\d/.test(code) ? `pg_${code}` : `sys_${code}`;
  const name = typeof err?.name === 'string' ? err.name : '';
  return NAMES.has(name) ? name : 'unknown';
}
/** The pattern every stored code matches (also enforced by a database check). */
export const SAFE_ERROR_CODE = /^[A-Za-z0-9_]{1,60}$/;
