// FitFlex Rewards (Loyalty) · M6a — reward-code settings and the server-held hashing keys (F-M6-7, D-R31/D-R32).
//
// Only HMAC hashes of a reward code are stored. The keys come from LOYALTY_CODE_HMAC_KEYS ("keyId:secret,keyId:secret")
// and LOYALTY_CODE_KEY_ID names the key new codes use (default: the first). Old keys stay listed while codes made with
// them can still be live (5 minutes), then can be removed: rotation never needs a database change.
// Production keys are provisioned by the owner in the BFast secret store; nothing here ever prints a secret.
import { createHmac } from 'node:crypto';

const MIN_SECRET = 32;
const KEY_ID = /^[A-Za-z0-9_-]{1,16}$/;
const int = (v, def, lo, hi) => {
  const n = Number.parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : def;
};

/** Platform settings (never partner-editable). Out-of-range values fall back to the defaults. */
export function redemptionSettings(env = process.env) {
  return {
    codeTtlMinutes: int(env.LOYALTY_CODE_TTL_MINUTES, 5, 1, 15),
    maxCodeAttempts: int(env.LOYALTY_CODE_MAX_ATTEMPTS, 5, 1, 10),
    correctionWindowMinutes: int(env.LOYALTY_CORRECTION_WINDOW_MINUTES, 15, 1, 120),
    validationTtlSeconds: 120,
    staffFailureLimit: 10,     // invalid tries by one person at one gym …
    gymFailureLimit: 30,       // … or by everyone at one gym …
    failureWindowMinutes: 15,  // … within this window block validation until the window clears
    credentialsPerHour: 20,    // new codes a member may make for one reward per hour
  };
}

/** Parse the key list. → { keys: Map<id, secret>, currentId, problems: [code] } (problems never include a secret). */
export function parseCodeKeys(env = process.env) {
  const problems = [];
  const keys = new Map();
  const raw = String(env.LOYALTY_CODE_HMAC_KEYS ?? '').trim();
  if (!raw) problems.push('LOYALTY_CODE_HMAC_KEYS missing');
  for (const part of raw ? raw.split(',') : []) {
    const at = part.indexOf(':');
    const id = at > 0 ? part.slice(0, at).trim() : '';
    const secret = at > 0 ? part.slice(at + 1).trim() : '';
    if (!KEY_ID.test(id)) { problems.push('LOYALTY_CODE_HMAC_KEYS has an entry without a valid key id'); continue; }
    if (secret.length < MIN_SECRET) { problems.push(`LOYALTY_CODE_HMAC_KEYS key ${id} is shorter than ${MIN_SECRET} characters`); continue; }
    if (keys.has(id)) { problems.push(`LOYALTY_CODE_HMAC_KEYS lists key ${id} twice`); continue; }
    keys.set(id, secret);
  }
  const wanted = String(env.LOYALTY_CODE_KEY_ID ?? '').trim();
  const currentId = wanted || keys.keys().next().value || null;
  if (wanted && !keys.has(wanted)) problems.push(`LOYALTY_CODE_KEY_ID ${wanted} is not in LOYALTY_CODE_HMAC_KEYS`);
  return { keys, currentId: keys.has(currentId) ? currentId : null, problems };
}

/** Start-up check: { ok, problems }. Redemption answers 503 redemption_not_configured until ok. */
export function checkRedemptionConfig(env = process.env) {
  const { currentId, problems } = parseCodeKeys(env);
  return { ok: problems.length === 0 && !!currentId, problems };
}

/** Log (once) whether redemption can work; called at start when LOYALTY_REDEEM is on. Never prints a secret. */
export function reportRedemptionConfig(env = process.env, log = console) {
  const r = checkRedemptionConfig(env);
  if (!r.ok) log.error?.(`[loyalty] LOYALTY_REDEEM is on but reward codes are not configured: ${r.problems.join('; ')}`);
  return r;
}

export function codeHasher(env = process.env) {
  const { keys, currentId } = parseCodeKeys(env);
  const mac = (keyId, text) => createHmac('sha256', keys.get(keyId)).update(text).digest('hex');
  return {
    currentId,
    tokenHash: (keyId, token) => mac(keyId, `token:${token}`),
    codeHash: (keyId, gymId, code) => mac(keyId, `code:${gymId}:${code}`),
    /** Every hash this token/code could have under a configured key (looked up with whereIn). */
    allTokenHashes: token => [...keys.keys()].map(id => mac(id, `token:${token}`)),
    allCodeHashes: (gymId, code) => [...keys.keys()].map(id => mac(id, `code:${gymId}:${code}`)),
  };
}
