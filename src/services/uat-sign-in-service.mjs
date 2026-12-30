// UAT test sign-in (owner approval 2026-12-16; docs/gym-directory/40-uat-environment-plan.md).
//
// Directory staff are portal accounts, and portal accounts sign in only through Firebase, which UAT must not reach.
// For the made-up UAT staff only, an operator prints a sign-in link (scripts/uat-staff.mjs):
//   - the link carries a random code, never a session; only its SHA-256 is stored (VerificationCode, purpose uat_sign_in);
//   - it works ONCE, for 15 minutes; a newer link for the same person revokes every unused older one at once;
//   - redeeming it gives an ordinary staff session that lasts at most 8 hours;
//   - signing out ends every session of that test person on the server (sessionsValidAfter), not only in the browser;
//   - only accounts named uat_gd_<role>[_<tester>] or uat_kb_tester[_<tester>] (the Flexi knowledge tester, AI-3B.2:
//     one permission, knowledge_test, and nothing else) or uat_kb_lead (AI-3B.3: the person running a Flexi session;
//     views and drafts, never reviews, approves, publishes or translates) or uat_pr_<role> (partner relationships P1) can use any of this, and only while the backend runs as UAT
//     (FITFLEX_ENV=uat, never NODE_ENV=production). Elsewhere the routes answer 404.
// Nothing here logs the code or the session. The code reaches the server in a POST body, never in an address.
import { createHash, randomBytes, randomUUID } from 'node:crypto';

export const UAT_PURPOSE = 'uat_sign_in';
export const LINK_MINUTES = 15;
export const SESSION_HOURS = 8;
/** uat_gd_rep, uat_gd_supervisor, uat_gd_gyms, each optionally with a tester tag: uat_gd_rep_t2. AI-3B.2: uat_kb_tester[_t2]. */
export const UAT_ACCOUNT = /^uat_(gd_(rep|supervisor|gyms)|kb_tester|kb_lead|pr_(officer_a|officer_b|manager|kyc))(_[a-z0-9]{1,12})?$/;
export const ROLE_PERMISSIONS = Object.freeze({ rep: ['directory'], supervisor: ['directory_manage'], gyms: ['gyms'] });
/** The Flexi knowledge tester (AI-3B.2 §7). Not one of the default roles: it is made only when asked for by name. */
export const KB_TESTER_ROLE = 'kb_tester';
export const KB_TESTER_PERMISSIONS = Object.freeze(['knowledge_test']);
/**
 * The person running a Flexi test session (AI-3B.3 §7): sees Usage and Cost, tries draft articles in the preview and
 * may SET the emergency stop (any knowledge permission can). It cannot lift the stop, review, approve or publish.
 * Made only when asked for by name.
 */
export const KB_LEAD_ROLE = 'kb_lead';
export const KB_LEAD_PERMISSIONS = Object.freeze(['knowledge_view', 'knowledge_author']);

/** Partner relationships P1: two officers, their manager, and a verification reviewer. Made only when asked for by name. */
export const PR_PERMISSIONS = Object.freeze({
  pr_officer_a: Object.freeze(['partner_relations']), pr_officer_b: Object.freeze(['partner_relations']),
  pr_manager: Object.freeze(['partner_relations_manage']), pr_kyc: Object.freeze(['kyc']),
});

const sha256 = v => createHash('sha256').update(String(v)).digest('hex');

/** Test sign-in is possible only in a UAT backend. */
export const uatSignInAvailable = (env = process.env) => env.FITFLEX_ENV === 'uat' && env.NODE_ENV !== 'production';

/** The session a UAT staff account gets: the same claims as a portal staff sign-in (auth-service sessionClaims). */
export function staffClaims(user) {
  return {
    sub: user.id, userType: 'admin', email: user.email ?? null, portalUser: true,
    aclPermissions: Array.isArray(user.aclPermissions) ? user.aclPermissions : [], vendorPermissions: [],
    ...(user.personId ? { pid: user.personId, ver: 2 } : {}),
  };
}

/** May this row use test sign-in? A made-up UAT staff account, active, portal staff. */
export const isUatStaff = u => !!u && UAT_ACCOUNT.test(u.id) && u.userType === 'admin' && u.portalUser === true
  && u.accountStatus === 'active' && String(u.email ?? '').endsWith('@example.test');

/**
 * @param {{ db: import('knex').Knex, signSession: (claims: object, ttlSeconds: number) => string,
 *           invalidateAccountStatus?: (userId: string) => void, now?: () => Date, env?: Record<string, string|undefined> }} deps
 */
export function createUatSignInService({ db, signSession, invalidateAccountStatus = () => {}, now = () => new Date(), env = process.env }) {
  const available = () => uatSignInAvailable(env);

  /** Revoke every unused link of a person. Returns how many. */
  async function revokeLinks(userId, trx = db) {
    return trx('VerificationCode')
      .where({ purpose: UAT_PURPOSE, requestedBy: userId, outcome: 'sent' }).whereNull('consumedAt')
      .update({ outcome: 'refused', consumedAt: now() });
  }

  /**
   * A new one-time link code for a UAT staff account. Unused older links of that person stop working at once.
   * Used by the operator script only (no route issues links).
   */
  async function issueLink(userId) {
    if (!available()) throw new Error('UAT test sign-in is not available (FITFLEX_ENV is not uat).');
    const user = await db('User').where({ id: userId }).first();
    if (!isUatStaff(user)) throw new Error(`${userId} is not a UAT staff account.`);
    const code = randomBytes(32).toString('base64url');
    const at = now();
    const expiresAt = new Date(+at + LINK_MINUTES * 60_000);
    await db.transaction(async trx => {
      await revokeLinks(userId, trx);
      await trx('VerificationCode').insert({
        id: randomUUID(), purpose: UAT_PURPOSE, personId: user.personId ?? null, requestedBy: userId,
        identifierType: 'email', identifierValue: user.email, channel: 'email', codeHash: sha256(code),
        outcome: 'sent', attempts: 0, expiresAt, createdAt: at,
      });
    });
    return { code, expiresAt };
  }

  /** Redeem a link code: once, before it expires. Returns a session, or { error, status }. */
  async function redeem(code) {
    if (!available()) return { error: 'not_found', status: 404 };
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) return { error: 'link_invalid', status: 400 };
    const at = now();
    // One statement: two devices opening the same link cannot both win.
    const [row] = await db('VerificationCode')
      .where({ purpose: UAT_PURPOSE, codeHash: sha256(code), outcome: 'sent' }).whereNull('consumedAt').where('expiresAt', '>', at)
      .update({ consumedAt: at, attempts: db.raw('attempts + 1') }, ['requestedBy']);
    if (!row) return { error: 'link_used_expired_or_replaced', status: 401 };
    const user = await db('User').where({ id: row.requestedBy }).first();
    if (!isUatStaff(user)) return { error: 'link_used_expired_or_replaced', status: 401 };
    const token = signSession({ ...staffClaims(user), iat: Math.floor(+at / 1000) }, SESSION_HOURS * 3600);
    return {
      token, expiresInSeconds: SESSION_HOURS * 3600,
      user: { id: user.id, userType: 'admin', email: user.email, displayName: user.displayName ?? null, portalUser: true, aclPermissions: staffClaims(user).aclPermissions },
    };
  }

  /** End every session of a UAT staff account on the server (sign-out, or the operator's revoke). */
  async function endSessions(userId) {
    if (!available()) return { error: 'not_found', status: 404 };
    const user = await db('User').where({ id: userId }).first();
    if (!user || !UAT_ACCOUNT.test(user.id)) return { error: 'not_a_uat_account', status: 403 };
    // Sessions carry whole seconds (iat). The cut-off is the START of the next second, so every session issued up to
    // and including this second ends: fail-safe (a link redeemed in the same second as the sign-out ends too).
    const cutOff = new Date((Math.floor(+now() / 1000) + 1) * 1000);
    await db('User').where({ id: userId }).update({ sessionsValidAfter: cutOff, updatedAt: now() });
    invalidateAccountStatus(userId);
    return { ended: true };
  }

  return { available, issueLink, redeem, endSessions, revokeLinks };
}
