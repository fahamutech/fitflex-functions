// R-07 (owner 2026-12-16 §7): per-run observation keys are stored WRAPPED, never in clear, in the database.
//
// The key-encryption key (KEK) comes only from the server's secret store, as PARTNER_OBSERVATION_KEY_ENCRYPTION_KEY
// (32 random bytes, base64). It is never written to the database, a log or an audit row. Each run still gets its own
// random 32-byte key (per-run pseudonyms; no cross-run identifier): the KEK only protects it at rest. Deleting the wrapped
// row destroys the run key for good: the KEK cannot recreate it.
//
// Format (bytea): 0x01 | kekId (8 bytes: first bytes of SHA-256 of the KEK) | iv (12) | tag (16) | ciphertext (32).
// Without a valid KEK nothing is wrapped or unwrapped: approving or collecting a run refuses (fail closed).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const VERSION = 1;
export function kekFromEnv(env = process.env) {
  const raw = env.PARTNER_OBSERVATION_KEY_ENCRYPTION_KEY;
  if (!raw) return null;
  const k = Buffer.from(String(raw), 'base64');
  return k.length === 32 ? k : null;
}
const kekId = kek => createHash('sha256').update(kek).digest().subarray(0, 8);

export function wrapRunKey(runKey, kek) {
  if (!kek) throw Object.assign(new Error('key store unavailable'), { code: 'key_store_unavailable' });
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', kek, iv);
  const ct = Buffer.concat([c.update(runKey), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), kekId(kek), iv, c.getAuthTag(), ct]);
}
/** → { key } or { error: 'key_store_unavailable' | 'key_store_mismatch' | 'key_unwrapped_legacy' | 'key_corrupt' }. */
export function unwrapRunKey(stored, kek) {
  const b = Buffer.from(stored);
  if (b.length === 32) return { error: 'key_unwrapped_legacy' };
  if (b.length !== 1 + 8 + 12 + 16 + 32 || b[0] !== VERSION) return { error: 'key_corrupt' };
  if (!kek) return { error: 'key_store_unavailable' };
  if (!b.subarray(1, 9).equals(kekId(kek))) return { error: 'key_store_mismatch' };
  try {
    const d = createDecipheriv('aes-256-gcm', kek, b.subarray(9, 21));
    d.setAuthTag(b.subarray(21, 37));
    return { key: Buffer.concat([d.update(b.subarray(37)), d.final()]) };
  } catch { return { error: 'key_corrupt' }; }
}
