// Partner monetisation · P5c.1: keyed fingerprints for partner invoice checkout (owner P5c.1 §6, §7).
//
// The payment destination (a mobile-money number) is never stored, hashed in the clear, or used raw for rate limits.
// Instead, a keyed HMAC-SHA256 under a server secret gives:
//   destinationKey(msisdn)   a pseudonymous, stable identifier of the destination (rate limit "per destination per hour");
//   requestFingerprint(...)  the idempotency fingerprint over the material canonical request fields, so two different
//                            numbers that share their last digits are different requests.
// Without the secret, neither value can be reversed by trying every number (a plain hash could).
//
// Secret configuration (never in source, logs, fixtures or reports):
//   PARTNER_PAYMENT_FINGERPRINT_KEYS = "<version>:<secret>[,<older version>:<older secret>...]"
//   version: 1–16 of a-z 0-9; secret: at least 32 characters. The FIRST entry is current; older entries are kept only so an
//   idempotent replay made before a rotation can still be checked.
// Rotation: add the new key first, keep the old one for at least the idempotency window (24 h is ample; attempts are
// short-lived), then remove it. Effects: destination rate-limit windows restart for new keys (at most one hour of looser
// limits); a replay whose key version has been removed is refused (idempotency_fingerprint_unverifiable), never accepted.
import { createHmac } from 'node:crypto';
import { canonical } from './request-idempotency.mjs';

const VERSION = /^[a-z0-9]{1,16}$/;
const MIN_SECRET = 32;

/** Parses the configured keys. → { current, keys: Map(version → secret) } or null when missing or malformed. */
export function fingerprintKeys(env = process.env) {
  const raw = String(env.PARTNER_PAYMENT_FINGERPRINT_KEYS ?? '').trim();
  if (!raw) return null;
  const keys = new Map();
  let current = null;
  for (const part of raw.split(',')) {
    const i = part.indexOf(':');
    if (i < 1) return null;
    const version = part.slice(0, i).trim();
    const secret = part.slice(i + 1).trim();
    if (!VERSION.test(version) || secret.length < MIN_SECRET || keys.has(version)) return null;
    keys.set(version, secret);
    current ??= version;
  }
  return current ? { current, keys } : null;
}

const hmac = (secret, domain, text) => createHmac('sha256', secret).update(`${domain}\u0000${text}`).digest('hex');

/** Pseudonymous destination identifier under one key version ("<version>.<hex>"). */
export function destinationKey(keys, msisdn, version = keys.current) {
  const secret = keys.keys.get(version);
  if (!secret) return null;
  return `${version}.${hmac(secret, 'fitflex:partner-payment:destination', String(msisdn))}`;
}

/**
 * Idempotency fingerprint over the material request fields: purpose, account, invoice, network and the keyed destination.
 * The amount is not a request field (the server sets it from the invoice), so it is not part of what the client asked.
 */
export function requestFingerprint(keys, { billingAccountId, invoiceId, network, msisdn }, version = keys.current) {
  const secret = keys.keys.get(version);
  if (!secret) return null;
  const payload = { purpose: 'partner_invoice_checkout', billingAccountId: String(billingAccountId), invoiceId: String(invoiceId), network: String(network), destination: destinationKey(keys, msisdn, version) };
  return `${version}.${hmac(secret, 'fitflex:partner-payment:request', canonical(payload))}`;
}
/** The key version a stored fingerprint was made with. */
export const fingerprintVersion = fp => (typeof fp === 'string' && fp.includes('.') ? fp.slice(0, fp.indexOf('.')) : null);
